/** The MCP provider switch and the provider/participation rules (spec 002, slice 02, D02-10). */
import { describe, test, expect } from 'bun:test';

import {
  computeParticipation,
  computeProviderState,
  MockMcpAggregationService,
  RealMcpAggregationService,
  resolveMcpGatewayContainer,
  resolveMcpProvider,
} from '../../services/core/mcp-aggregation';

describe('resolveMcpProvider (HOLA_MCP_ENABLED)', () => {
  const table: Array<[string | undefined, boolean, boolean]> = [
    [undefined, false, false],
    ['', false, false],
    ['  ', false, false],
    ['false', false, false],
    ['FALSE', false, false],
    ['true', true, false],
    ['TRUE', true, false],
    ['True', true, false],
    ['1', false, true],
    ['yes', false, true],
    ['on', false, true],
    ['enabled', false, true],
  ];
  for (const [raw, enabled, warns] of table) {
    test(`${JSON.stringify(raw)} → ${enabled ? 'on' : 'off'}${warns ? ' with a warning' : ''}`, () => {
      const r = resolveMcpProvider(raw);
      expect(r.enabled).toBe(enabled);
      expect(r.warning !== undefined).toBe(warns);
    });
  }

  test('the warning names the variable, the bad value and the fail-closed result', () => {
    expect(resolveMcpProvider('1').warning).toBe("HOLA_MCP_ENABLED='1' is not 'true' or 'false'; MCP aggregation stays off.");
  });

  test('the gateway container defaults to hola-mcp-gateway and honours its override', () => {
    expect(resolveMcpGatewayContainer(undefined)).toBe('hola-mcp-gateway');
    expect(resolveMcpGatewayContainer('  ')).toBe('hola-mcp-gateway');
    expect(resolveMcpGatewayContainer('gw-dev')).toBe('gw-dev');
  });
});

describe('provider state', () => {
  test('available when off, enabled when on, denied under legacy whatever the switch says', () => {
    expect(computeProviderState({ provider: false, isolation: 'enforce' })).toEqual({ state: 'available' });
    expect(computeProviderState({ provider: true, isolation: 'enforce' })).toEqual({ state: 'enabled' });
    expect(computeProviderState({ provider: true, isolation: 'legacy' })).toEqual({ state: 'denied', reason: 'legacy-isolation' });
    expect(computeProviderState({ provider: false, isolation: 'legacy' })).toEqual({ state: 'denied', reason: 'legacy-isolation' });
  });

  test('Real reads the environment on every call; Mock is settable', () => {
    const env: Record<string, string | undefined> = {};
    const real = new RealMcpAggregationService(env);
    expect(real.providerStatus()).toEqual({ state: 'available' });
    env.HOLA_MCP_ENABLED = 'true';
    expect(real.providerStatus()).toEqual({ state: 'enabled' });
    env.HOLA_APP_NETWORK_ISOLATION = 'legacy';
    expect(real.providerStatus()).toEqual({ state: 'denied', reason: 'legacy-isolation' });
    const mock = new MockMcpAggregationService();
    expect(mock.providerStatus()).toEqual({ state: 'available' });
    mock.provider = true;
    expect(mock.providerStatus()).toEqual({ state: 'enabled' });
  });

  test('the shipped slice never reports healthy, degraded or active', () => {
    const states = new Set<string>();
    for (const provider of [true, false]) for (const isolation of ['enforce', 'legacy'] as const) states.add(computeProviderState({ provider, isolation }).state);
    expect([...states].sort()).toEqual(['available', 'denied', 'enabled']);
  });
});

describe('participation precedence', () => {
  const snapshot = { service: 'api', port: 3000, path: '/mcp/', authMode: 'none' as const };
  const endpoint = { id: 'a', transport: 'streamable-http' as const, service: 'api', port: 3000, path: '/mcp/', auth: { mode: 'none' as const } };
  const consent = { endpointId: 'a', releaseId: 'r', targetId: 'abcdefghij', snapshot, consentedAt: '2026-12-17T00:00:00Z' };
  const input = (over: Record<string, unknown> = {}) => ({
    deploymentId: 'd',
    endpoints: [endpoint],
    resolution: { a: { status: 'ok' as const, path: '/mcp/' } },
    mcpEnabled: true,
    consents: [consent],
    ...over,
  });
  const on: { provider: boolean; isolation: 'enforce' | 'legacy'; gatewayContainer: string } = { provider: true, isolation: 'enforce', gatewayContainer: 'hola-mcp-gateway' };
  const state = (i = input(), c = on, o?: Parameters<typeof computeParticipation>[2]) => computeParticipation(i, c, o)[0];

  test('invalid beats everything, declared beats consent, pending needs an equal snapshot', () => {
    expect(state(input({ resolution: { a: { status: 'invalid', reason: 'service-missing' } } }))).toEqual({ endpointId: 'a', state: 'invalid', reason: 'service-missing' });
    expect(state(input({ resolution: undefined }))).toEqual({ endpointId: 'a', state: 'invalid' });
    expect(state(input({ mcpEnabled: false }))).toEqual({ endpointId: 'a', state: 'declared' });
    expect(state(input({ consents: [] }))).toEqual({ endpointId: 'a', state: 'pending-consent' });
    expect(state(input({ resolution: { a: { status: 'ok', path: '/other/' } } }))).toEqual({ endpointId: 'a', state: 'pending-consent' });
  });

  test('denied reasons in order: legacy, provider off, gateway missing, refused, not running, multi-replica, unreadable', () => {
    expect(state(input(), { ...on, isolation: 'legacy', provider: false })).toMatchObject({ state: 'denied', reason: 'legacy-isolation' });
    expect(state(input(), { ...on, provider: false })).toMatchObject({ state: 'denied', reason: 'provider-disabled' });
    expect(state(input(), on, { gatewayPresent: false, refused: 'x', services: {} })).toMatchObject({ state: 'denied', reason: 'attachment-refused', detail: expect.stringContaining('hola-mcp-gateway') });
    expect(state(input(), on, { refused: 'a name collision', services: { api: 'not-running' } })).toMatchObject({ reason: 'attachment-refused', detail: 'a name collision' });
    expect(state(input(), on, { services: { api: 'not-running' } })).toMatchObject({ state: 'denied', reason: 'not-running' });
    expect(state(input(), on, { services: { api: 'multi-replica' } })).toMatchObject({ state: 'denied', reason: 'multi-replica' });
    expect(state(input(), on, { services: { api: 'unreadable' } })).toMatchObject({ state: 'denied', reason: 'attachment-refused' });
    expect(state(input(), on, { gatewayPresent: true, services: { api: 'ok' } })).toEqual({ endpointId: 'a', state: 'consented' });
  });
});
