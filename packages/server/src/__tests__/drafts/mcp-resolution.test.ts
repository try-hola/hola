/** `resolveMcpEndpoints` (spec 002, slice 02): one case per invalid reason, and the ok path. */
import { describe, test, expect } from 'bun:test';

import type { AppEnvVar, AppMcpEndpoint, McpEndpointResolution, McpInvalidReason } from '@hola/shared';

import { mcpSnapshot, resolveMcpEndpoints, sameMcpSnapshot } from '../../services/core/manifest-mcp';

const env = (token = 'tok-value', bank = 'default', required?: boolean): AppEnvVar[] => [
  { key: 'APP_MCP_TOKEN', value: token, isSecret: true } as AppEnvVar,
  { key: 'APP_BANK', value: bank, isSecret: false, ...(required === undefined ? {} : { required }) } as AppEnvVar,
];
const compose = (body = '') => `services:\n  api:\n    image: nginx:1.27\n${body}`;
const ep = (over: Partial<AppMcpEndpoint> = {}): AppMcpEndpoint =>
  ({
    id: 'a',
    transport: 'streamable-http',
    service: 'api',
    port: 3000,
    path: '/mcp/',
    auth: { mode: 'none' },
    ...over,
  }) as AppMcpEndpoint;
const one = (e: AppMcpEndpoint, c: string | undefined, appEnv = env()) => resolveMcpEndpoints([e], c, appEnv)[e.id];

describe('resolveMcpEndpoints', () => {
  test('ok: the path is concrete once placeholders are substituted', () => {
    const e = ep({ path: '/mcp/{bank}/', params: { bank: { env: 'APP_BANK' } } });
    expect(one(e, compose(), env('t', 'sales'))).toEqual({ status: 'ok', path: '/mcp/sales/' });
    expect(one(ep(), compose())).toEqual({ status: 'ok', path: '/mcp/' });
  });

  const invalid = (reason: McpInvalidReason): McpEndpointResolution => ({ status: 'invalid', reason });
  test('service-missing: not in the compose, or no compose at all', () => {
    expect(one(ep({ service: 'other' }), compose())).toEqual(invalid('service-missing'));
    expect(one(ep(), undefined)).toEqual(invalid('service-missing'));
    expect(one(ep(), 'not: [valid')).toEqual(invalid('service-missing'));
  });
  test('multi-replica: deploy.replicas, scale, or a count that cannot be proven single', () => {
    expect(one(ep(), compose('    deploy:\n      replicas: 2\n'))).toEqual(invalid('multi-replica'));
    expect(one(ep(), compose('    scale: 3\n'))).toEqual(invalid('multi-replica'));
    expect(one(ep(), compose('    deploy:\n      replicas: ${N}\n'))).toEqual(invalid('multi-replica'));
    expect(one(ep(), compose('    deploy:\n      replicas: 1\n'))).toEqual({ status: 'ok', path: '/mcp/' });
  });
  // Compose resolves YAML merge keys (`<<: *base`), so a fact inherited through one is a fact:
  // read without them a scaled, host-networked or off-network service judged `ok` (consentable).
  test('facts inherited through a YAML merge key count', () => {
    const merged = (base: string) => `x-base: &base\n${base}services:\n  api:\n    <<: *base\n    image: nginx:1.27\n`;
    expect(one(ep(), merged('  deploy:\n    replicas: 3\n'))).toEqual(invalid('multi-replica'));
    expect(one(ep(), merged('  scale: 2\n'))).toEqual(invalid('multi-replica'));
    expect(one(ep(), merged('  network_mode: host\n'))).toEqual(invalid('network-mode'));
    expect(one(ep(), merged('  networks: [other]\n'))).toEqual(invalid('not-on-default-network'));
    expect(one(ep(), merged('  restart: always\n'))).toEqual({ status: 'ok', path: '/mcp/' });
  });
  test('network-mode', () => {
    expect(one(ep(), compose('    network_mode: host\n'))).toEqual(invalid('network-mode'));
  });
  test('not-on-default-network', () => {
    expect(one(ep(), compose('    networks: [other]\n'))).toEqual(invalid('not-on-default-network'));
    expect(one(ep(), compose('    networks:\n      other: {}\n'))).toEqual(invalid('not-on-default-network'));
    expect(one(ep(), compose('    networks: [default, other]\n'))).toEqual({ status: 'ok', path: '/mcp/' });
  });
  const bearer = ep({ auth: { mode: 'bearer', secretEnv: 'APP_MCP_TOKEN' } });
  test('secret-not-declared and secret-empty', () => {
    expect(one(ep({ auth: { mode: 'bearer', secretEnv: 'NOPE' } }), compose())).toEqual(invalid('secret-not-declared'));
    expect(one(ep({ auth: { mode: 'bearer', secretEnv: 'APP_BANK' } }), compose())).toEqual(
      invalid('secret-not-declared'),
    );
    expect(one(bearer, compose(), env(''))).toEqual(invalid('secret-empty'));
    expect(one(bearer, compose(), env('   '))).toEqual(invalid('secret-empty'));
    expect(one(bearer, compose())).toEqual({ status: 'ok', path: '/mcp/' });
  });
  test('param-not-declared (including a secret entry) and param-value-invalid', () => {
    const p = (key: string) => ep({ path: '/m/{bank}/', params: { bank: { env: key } } });
    expect(one(p('NOPE'), compose())).toEqual(invalid('param-not-declared'));
    expect(one(p('APP_MCP_TOKEN'), compose())).toEqual(invalid('param-not-declared'));
    for (const bad of ['a/b', '..', 'a b', 'é', '%2e', 'x'.repeat(65), ' '])
      expect(one(p('APP_BANK'), compose(), env('t', bad))).toEqual(invalid('param-value-invalid'));
    // A required setting left empty is a fault, not an unused slot (#767).
    expect(one(p('APP_BANK'), compose(), env('t', '', true))).toEqual(invalid('param-value-invalid'));
  });

  test('unused: an optional bound setting left empty is neither ok nor invalid, and names the setting (#767)', () => {
    const p = ep({ path: '/m/{bank}/', params: { bank: { env: 'APP_BANK' } } });
    expect(one(p, compose(), env('t', ''))).toEqual({ status: 'unused', setting: 'APP_BANK' });
    expect(one(p, compose(), env('t', '', false))).toEqual({ status: 'unused', setting: 'APP_BANK' });
    // Any real fault wins over unused: the service, the credential, or another param.
    expect(one({ ...p, service: 'other' }, compose(), env('t', ''))).toEqual(invalid('service-missing'));
    expect(one({ ...p, auth: { mode: 'bearer', secretEnv: 'APP_MCP_TOKEN' } }, compose(), env('', ''))).toEqual(
      invalid('secret-empty'),
    );
    const two = ep({ path: '/m/{bank}/{other}/', params: { bank: { env: 'APP_BANK' }, other: { env: 'APP_OTHER' } } });
    const withOther = (v: string) => [...env('t', ''), { key: 'APP_OTHER', value: v, isSecret: false } as AppEnvVar];
    expect(one(two, compose(), withOther('a/b'))).toEqual(invalid('param-value-invalid'));
    expect(one(two, compose(), withOther('x'))).toEqual({ status: 'unused', setting: 'APP_BANK' });
    expect(mcpSnapshot(p, one(p, compose(), env('t', '')))).toBeUndefined();
  });

  test('the resolution never contains the secret value', () => {
    const out = JSON.stringify(resolveMcpEndpoints([bearer], compose(), env('tok-9f3c1d7a-do-not-leak')));
    expect(out).not.toContain('tok-9f3c1d7a');
  });
});

describe('snapshots', () => {
  test('only an ok resolution has one; equality is field-wise and any change is a difference', () => {
    const e = ep({ auth: { mode: 'bearer', secretEnv: 'APP_MCP_TOKEN' } });
    const a = mcpSnapshot(e, { status: 'ok', path: '/mcp/' })!;
    expect(mcpSnapshot(e, { status: 'invalid', reason: 'service-missing' })).toBeUndefined();
    expect(mcpSnapshot(e, undefined)).toBeUndefined();
    expect(a).toEqual({ service: 'api', port: 3000, path: '/mcp/', authMode: 'bearer', secretEnv: 'APP_MCP_TOKEN' });
    expect(sameMcpSnapshot(a, { ...a })).toBe(true);
    for (const change of [
      { service: 'x' },
      { port: 1 },
      { path: '/o/' },
      { authMode: 'none' as const },
      { secretEnv: 'OTHER' },
    ]) {
      expect(sameMcpSnapshot(a, { ...a, ...change })).toBe(false);
    }
    expect(sameMcpSnapshot(undefined, a)).toBe(false);
  });
});
