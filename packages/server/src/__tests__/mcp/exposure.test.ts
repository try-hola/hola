/**
 * Exposure rules (spec 002, slice 05, D05-4): public needs an acknowledgement, Authentik mode and a
 * domain; the persisted choice wins over the environment seed; the core route follows the effective
 * exposure.
 */
import { describe, expect, test } from 'bun:test';

import { MockMcpFileStore } from '../../services/core/mcp/files';
import { RealMcpProviderSwitch } from '../../services/core/mcp/provider-switch';
import { mcpPaths } from '../../services/core/mcp/types';
import { mcpRouteDecision } from '../../services/core/routing';

const paths = mcpPaths('/data');
const make = async (env: NodeJS.ProcessEnv) => {
  const sw = new RealMcpProviderSwitch(new MockMcpFileStore(), paths, { env: { HOLA_MCP_ENABLED: 'true', ...env } });
  await sw.load();
  return sw;
};

describe('public exposure', () => {
  test('without acknowledgePublicExposure → MCP_PUBLIC_UNACKNOWLEDGED (400)', async () => {
    const sw = await make({ HOLA_AUTH_MODE: 'authentik', HOLA_MCP_DOMAIN: 'mcp.example.test' });
    const err = await sw.set({ exposure: 'public' }).catch((e) => e);
    expect(err).toMatchObject({ code: 'MCP_PUBLIC_UNACKNOWLEDGED', status: 400 });
    expect(err.action).toBeTruthy();
    await expect(sw.set({ exposure: 'public', acknowledgePublicExposure: false })).rejects.toMatchObject({
      code: 'MCP_PUBLIC_UNACKNOWLEDGED',
    });
    expect(sw.exposure().mode).toBe('private');
  });

  test('under HOLA_AUTH_MODE=none → MCP_PUBLIC_REFUSED (409), blank mode included', async () => {
    for (const mode of ['none', '', undefined]) {
      const sw = await make({
        HOLA_MCP_DOMAIN: 'mcp.example.test',
        ...(mode === undefined ? {} : { HOLA_AUTH_MODE: mode }),
      });
      await expect(sw.set({ exposure: 'public', acknowledgePublicExposure: true })).rejects.toMatchObject({
        code: 'MCP_PUBLIC_REFUSED',
        status: 409,
      });
    }
  });

  test('with HOLA_MCP_DOMAIN unset or blank → MCP_DOMAIN_UNSET (409) naming the setting', async () => {
    for (const domain of [undefined, '', '  ']) {
      const sw = await make({
        HOLA_AUTH_MODE: 'authentik',
        ...(domain === undefined ? {} : { HOLA_MCP_DOMAIN: domain }),
      });
      const err = await sw.set({ exposure: 'public', acknowledgePublicExposure: true }).catch((e) => e);
      expect(err).toMatchObject({ code: 'MCP_DOMAIN_UNSET', status: 409 });
      expect(err.action).toContain('HOLA_MCP_DOMAIN');
    }
  });

  test('acknowledged under Authentik with a domain → public; public → private needs no acknowledgement', async () => {
    const sw = await make({ HOLA_AUTH_MODE: 'authentik', HOLA_MCP_DOMAIN: 'mcp.example.test' });
    await sw.set({ exposure: 'public', acknowledgePublicExposure: true });
    expect(sw.exposure().mode).toBe('public');
    await sw.set({ exposure: 'private' });
    expect(sw.exposure()).toMatchObject({ mode: 'private', source: 'operator' });
  });

  test('an invalid exposure value is a validation error', async () => {
    const sw = await make({});
    await expect(sw.set({ exposure: 'world' as never })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('the MCP core route follows the effective exposure', () => {
  const ctx = {
    providerEnabled: true,
    gatewayContainer: true,
    adapterContainer: true,
    gatewayUrl: 'http://172.18.0.5:3000',
  };
  const env = { HOLA_MCP_DOMAIN: 'mcp.example.test', HOLA_AUTH_MODE: 'authentik', HOLA_MCP_EXPOSURE: 'public' };

  test('the operator value overrides the environment seed in both directions', () => {
    const priv = mcpRouteDecision(env, { ...ctx, exposure: 'private' });
    expect(priv.state).toBe('emitted');
    if (priv.state === 'emitted') expect(priv.route.sourceRange?.length).toBeGreaterThan(0);
    const pub = mcpRouteDecision({ ...env, HOLA_MCP_EXPOSURE: 'private' }, { ...ctx, exposure: 'public' });
    expect(pub.state).toBe('emitted');
    if (pub.state === 'emitted') expect(pub.route.sourceRange).toBeUndefined();
  });

  test('without an operator value the environment seed still decides', () => {
    const d = mcpRouteDecision(env, ctx);
    expect(d.state === 'emitted' && d.route.sourceRange).toBeFalsy();
  });

  test('an invalid environment exposure does not withhold the route once the operator chose', () => {
    const bad = { ...env, HOLA_MCP_EXPOSURE: 'world' };
    expect(mcpRouteDecision(bad, ctx)).toEqual({ state: 'withheld', reason: 'exposure-unsupported' });
    expect(mcpRouteDecision(bad, { ...ctx, exposure: 'private' }).state).toBe('emitted');
  });

  test('public under none stays withheld whatever chose it', () => {
    expect(mcpRouteDecision({ ...env, HOLA_AUTH_MODE: 'none' }, { ...ctx, exposure: 'public' })).toEqual({
      state: 'withheld',
      reason: 'exposure-public-needs-auth',
    });
  });
});
