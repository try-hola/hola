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
    expect(resolveMcpProvider('1').warning).toBe(
      "HOLA_MCP_ENABLED='1' is not 'true' or 'false'; MCP aggregation stays off.",
    );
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
    expect(computeProviderState({ provider: true, isolation: 'legacy' })).toEqual({
      state: 'denied',
      reason: 'legacy-isolation',
    });
    expect(computeProviderState({ provider: false, isolation: 'legacy' })).toEqual({
      state: 'denied',
      reason: 'legacy-isolation',
    });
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
    for (const provider of [true, false])
      for (const isolation of ['enforce', 'legacy'] as const)
        states.add(computeProviderState({ provider, isolation }).state);
    expect([...states].sort()).toEqual(['available', 'denied', 'enabled']);
  });
});

describe('participation precedence', () => {
  const snapshot = { service: 'api', port: 3000, path: '/mcp/', authMode: 'none' as const };
  const endpoint = {
    id: 'a',
    transport: 'streamable-http' as const,
    service: 'api',
    port: 3000,
    path: '/mcp/',
    auth: { mode: 'none' as const },
  };
  const consent = {
    endpointId: 'a',
    releaseId: 'r',
    targetId: 'abcdefghij',
    snapshot,
    consentedAt: '2026-12-17T00:00:00Z',
  };
  const input = (over: Record<string, unknown> = {}) => ({
    deploymentId: 'd',
    endpoints: [endpoint],
    resolution: { a: { status: 'ok' as const, path: '/mcp/' } },
    mcpEnabled: true,
    consents: [consent],
    ...over,
  });
  const on: { provider: boolean; isolation: 'enforce' | 'legacy'; gatewayContainer: string } = {
    provider: true,
    isolation: 'enforce',
    gatewayContainer: 'hola-mcp-gateway',
  };
  const state = (i = input(), c = on, o?: Parameters<typeof computeParticipation>[2]) =>
    computeParticipation(i, c, o)[0];

  test('invalid beats everything, declared beats consent, pending needs an equal snapshot', () => {
    expect(state(input({ resolution: { a: { status: 'invalid', reason: 'service-missing' } } }))).toEqual({
      endpointId: 'a',
      state: 'invalid',
      reason: 'service-missing',
    });
    expect(state(input({ resolution: undefined }))).toEqual({ endpointId: 'a', state: 'invalid' });
    expect(state(input({ mcpEnabled: false }))).toEqual({ endpointId: 'a', state: 'declared' });
    expect(state(input({ consents: [] }))).toEqual({ endpointId: 'a', state: 'pending-consent' });
    expect(state(input({ resolution: { a: { status: 'ok', path: '/other/' } } }))).toEqual({
      endpointId: 'a',
      state: 'pending-consent',
    });
  });

  test('an unused endpoint (#767) is neutral whatever the deployment, consent or platform state: never pending, never denied', () => {
    const unused = { a: { status: 'unused' as const, setting: 'APP_BANK' } };
    for (const over of [{}, { mcpEnabled: false }, { consents: [] }]) {
      expect(state(input({ resolution: unused, ...over }))).toEqual({ endpointId: 'a', state: 'unused' });
      expect(state(input({ resolution: unused, ...over }), { ...on, provider: false })).toEqual({
        endpointId: 'a',
        state: 'unused',
      });
    }
  });

  test('denied reasons in order: legacy, provider off, gateway missing, refused, not running, multi-replica, unreadable', () => {
    expect(state(input(), { ...on, isolation: 'legacy', provider: false })).toMatchObject({
      state: 'denied',
      reason: 'legacy-isolation',
    });
    expect(state(input(), { ...on, provider: false })).toMatchObject({ state: 'denied', reason: 'provider-disabled' });
    expect(state(input(), on, { gatewayPresent: false, refused: 'x', services: {} })).toMatchObject({
      state: 'denied',
      reason: 'attachment-refused',
      detail: expect.stringContaining('hola-mcp-gateway'),
    });
    expect(state(input(), on, { refused: 'a name collision', services: { api: 'not-running' } })).toMatchObject({
      reason: 'attachment-refused',
      detail: 'a name collision',
    });
    expect(state(input(), on, { services: { api: 'not-running' } })).toMatchObject({
      state: 'denied',
      reason: 'not-running',
    });
    expect(state(input(), on, { services: { api: 'multi-replica' } })).toMatchObject({
      state: 'denied',
      reason: 'multi-replica',
    });
    expect(state(input(), on, { services: { api: 'unreadable' } })).toMatchObject({
      state: 'denied',
      reason: 'attachment-refused',
    });
    expect(state(input(), on, { gatewayPresent: true, services: { api: 'ok' } })).toEqual({
      endpointId: 'a',
      state: 'consented',
    });
  });
});

// ---------------------------------------------------------------------------
// Slice 03 (T154): provider and participation derive from the gateway's status.
// ---------------------------------------------------------------------------
import type { McpGatewayStatus, McpParticipationState } from '@hola/shared';

const gatewayStatus = (over: Partial<McpGatewayStatus> = {}): McpGatewayStatus => ({
  state: 'healthy',
  desiredGeneration: 2,
  appliedGeneration: 2,
  barrier: { profiles: 0 },
  route: 'withheld',
  limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
  concurrencyBound: 'ingress',
  toolNames: 'not-observed',
  targets: [],
  ...over,
});
const built = (over: Partial<McpGatewayStatus> = {}): McpGatewayStatus => gatewayStatus(over);

describe('provider state from the gateway status (slice 03)', () => {
  test('a healthy gateway is healthy; a starting one is still enabled', () => {
    expect(computeProviderState({ provider: true, isolation: 'enforce', gateway: built() })).toEqual({
      state: 'healthy',
    });
    expect(
      computeProviderState({
        provider: true,
        isolation: 'enforce',
        gateway: built({ state: 'starting', appliedGeneration: 0 }),
      }),
    ).toEqual({ state: 'enabled' });
  });

  test.each([
    'gateway-absent',
    'adapter-absent',
    'validate-failed',
    'apply-unconfirmed',
    'stopped-fail-closed',
    'gateway-stopped',
    'access-store-unavailable',
  ] as const)('a degraded gateway with reason %s is degraded with that reason', (reason) => {
    expect(
      computeProviderState({ provider: true, isolation: 'enforce', gateway: built({ state: 'degraded', reason }) }),
    ).toEqual({ state: 'degraded', reason });
  });

  test('off and legacy win over whatever the gateway says', () => {
    expect(computeProviderState({ provider: false, isolation: 'enforce', gateway: built() })).toEqual({
      state: 'available',
    });
    expect(computeProviderState({ provider: true, isolation: 'legacy', gateway: built() })).toEqual({
      state: 'denied',
      reason: 'legacy-isolation',
    });
  });

  test('Real and Mock read the gateway source on every call', () => {
    const env: Record<string, string | undefined> = { HOLA_MCP_ENABLED: 'true' };
    let current = built();
    const real = new RealMcpAggregationService(env);
    real.setGatewaySource(() => current);
    expect(real.providerStatus()).toEqual({ state: 'healthy' });
    current = built({ state: 'degraded', reason: 'validate-failed' });
    expect(real.providerStatus()).toEqual({ state: 'degraded', reason: 'validate-failed' });
    const mock = new MockMcpAggregationService();
    mock.provider = true;
    mock.setGatewaySource(() => built({ state: 'degraded', reason: 'apply-unconfirmed' }));
    expect(mock.providerStatus()).toEqual({ state: 'degraded', reason: 'apply-unconfirmed' });
  });

  test('without a source the slice 02 states are unchanged', () => {
    const real = new RealMcpAggregationService({ HOLA_MCP_ENABLED: 'true' });
    expect(real.providerStatus()).toEqual({ state: 'enabled' });
  });
});

describe('participation from the gateway status (slice 03)', () => {
  const endpoint = {
    id: 'notes',
    transport: 'streamable-http',
    service: 'api',
    port: 3000,
    path: '/mcp/',
    auth: { mode: 'none' },
  } as never;
  const snapshot = { service: 'api', port: 3000, path: '/mcp/', authMode: 'none' as const };
  const input = {
    deploymentId: 'd1',
    endpoints: [endpoint],
    resolution: { notes: { status: 'ok' as const, path: '/mcp/' } },
    mcpEnabled: true,
    consents: [
      { endpointId: 'notes', releaseId: 'r1', targetId: 'aaaaaaaaaa', snapshot, consentedAt: '2026-12-17T00:00:00Z' },
    ],
  };
  const c = { provider: true, isolation: 'enforce' as const, gatewayContainer: 'hola-mcp-gateway' };
  const target = (state: 'active' | 'pending' | 'degraded' | 'withdrawn', reason?: 'apply-unconfirmed') => ({
    targetId: 'aaaaaaaaaa',
    deploymentId: 'd1',
    endpointId: 'notes',
    state,
    ...(reason ? { reason } : {}),
  });
  const part = (gateway: McpGatewayStatus | undefined): McpParticipationState =>
    computeParticipation(input as never, { ...c, gateway }, undefined)[0]!;

  test('an active target is active', () => {
    expect(part(built({ targets: [target('active')] }))).toEqual({ endpointId: 'notes', state: 'active' });
  });

  test('a degraded target is degraded, naming why', () => {
    expect(
      part(
        built({ state: 'degraded', reason: 'apply-unconfirmed', targets: [target('degraded', 'apply-unconfirmed')] }),
      ),
    ).toMatchObject({ endpointId: 'notes', state: 'degraded', detail: 'apply-unconfirmed' });
  });

  test('a pending or withdrawn target, or none at all, stays consented', () => {
    expect(part(built({ targets: [target('pending')] })).state).toBe('consented');
    expect(part(built({ targets: [target('withdrawn')] })).state).toBe('consented');
    expect(part(built()).state).toBe('consented');
    expect(part(undefined).state).toBe('consented');
  });

  test('a denied endpoint stays denied whatever the gateway says (a platform condition outranks it)', () => {
    const denied = computeParticipation(
      input as never,
      { ...c, gateway: built({ targets: [target('active')] }) },
      { services: { api: 'not-running' } },
    )[0]!;
    expect(denied).toMatchObject({ state: 'denied', reason: 'not-running' });
  });

  test('one target with another deployment id does not count', () => {
    expect(part(built({ targets: [{ ...target('active'), deploymentId: 'other' }] })).state).toBe('consented');
  });
});

describe('readiness never reads the gateway status (D03-12)', () => {
  test('/readyz answers from the shutdown flag alone: nothing in its body names MCP or the gateway', async () => {
    const { createHealthMiddleware } = await import('../../middleware/request');
    const readiness = createHealthMiddleware().readinessCheck;
    expect(readiness.toString()).not.toMatch(/mcp|gateway/i);
    const response = readiness();
    expect(response.status).toBe(200);
    expect(JSON.stringify(await response.json())).not.toMatch(/mcp|gateway/i);
  });
});
