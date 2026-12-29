/**
 * Status, targets and reconcile over HTTP (spec 002, slice 05, D05-5, D05-16; O3, O9): states, counts
 * and closed reasons only; an unreadable part is reported, never healthy.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import type { McpGatewayStatus, McpTargetStatus } from '@hola/shared';

import { authorizeRequest, getRequiredCapability, principalHasCapability } from '../../middleware/auth';
import { getServices } from '../../services/simple-factory';
import { READONLY_CAPABILITIES } from '../../services/auth/oidc-provider';
import { MockMcpProviderSwitch } from '../../services/core/mcp/provider-switch';
import { controlWorld, type ControlWorld } from './control-harness';

let world: ControlWorld | undefined;
afterEach(async () => {
  await world?.restore();
  world = undefined;
});

const gatewayStatus = (over: Partial<McpGatewayStatus> = {}): McpGatewayStatus => ({
  state: 'healthy',
  desiredGeneration: 4,
  appliedGeneration: 4,
  lastGood: '2026-12-19T10:00:00Z',
  barrier: { profiles: 0 },
  route: 'emitted',
  limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
  concurrencyBound: 'ingress',
  toolNames: 'not-observed',
  targets: [],
  ...over,
});
const target = (over: Partial<McpTargetStatus> = {}): McpTargetStatus => ({
  targetId: 'abcdefghij',
  deploymentId: 'dep1',
  endpointId: 'notes',
  state: 'active',
  ...over,
});

describe('GET /api/mcp/status', () => {
  test('host gate off: not installed, no gateway, never healthy', async () => {
    world = await controlWorld({ enabled: false });
    const { status, body } = await world.call('GET', '/api/mcp/status');
    expect(status).toBe(200);
    expect(body.hostGate).toEqual({ enabled: false });
    expect(body.effective).toBe('off');
    expect(body.provider).toEqual({ state: 'available', reason: 'not-installed' });
    expect(body.gateway).toBeUndefined();
    expect(body.access).toBeUndefined();
    expect(body.endpoint.route).toBe('withheld');
    expect(typeof body.checkedAt).toBe('string');
  });

  test('switch off: operator-disabled with who and when, effective off', async () => {
    world = await controlWorld();
    await world.rt.providerSwitch.set({ enabled: false }, 'Administrator');
    const { body } = await world.call('GET', '/api/mcp/status');
    expect(body.effective).toBe('off');
    expect(body.operatorSwitch).toMatchObject({ state: 'off', reason: 'operator', changedBy: 'Administrator' });
    expect(body.provider).toEqual({ state: 'available', reason: 'operator-disabled' });
    expect(body.endpoint).toMatchObject({ route: 'withheld', routeReason: 'provider-disabled' });
  });

  test('unreadable switch: off, reported as unreadable', async () => {
    world = await controlWorld();
    const sw = new MockMcpProviderSwitch({ hostGate: true });
    Object.defineProperty(sw, 'operatorAllows', {
      value: () => ({ allows: false, reason: 'operator-switch-unreadable' }),
    });
    Object.defineProperty(sw, 'operator', { value: () => ({ state: 'unreadable' }) });
    (world.rt as { providerSwitch: unknown }).providerSwitch = sw;
    world.mcp.setOperatorSource(() => sw);
    const { body } = await world.call('GET', '/api/mcp/status');
    expect(body.operatorSwitch).toEqual({ state: 'unreadable' });
    expect(body.effective).toBe('off');
    expect(body.provider).toEqual({ state: 'available', reason: 'operator-switch-unreadable' });
  });

  test('starting, healthy and each degraded reason are passed through as the gateway reports them', async () => {
    world = await controlWorld();
    world.gateway.setStatus(
      gatewayStatus({ state: 'starting', appliedGeneration: 0, route: 'withheld', routeReason: 'not-evaluated' }),
    );
    expect((await world.call('GET', '/api/mcp/status')).body.gateway.state).toBe('starting');
    world.gateway.setStatus(
      gatewayStatus({ targets: [target(), target({ targetId: 'bcdefghijk', endpointId: 'b', state: 'pending' })] }),
    );
    const healthy = (await world.call('GET', '/api/mcp/status')).body;
    expect(healthy.provider.state).toBe('healthy');
    expect(healthy.counts.targets).toEqual({ active: 1, pending: 1, degraded: 0, withdrawn: 0 });
    for (const reason of [
      'gateway-absent',
      'adapter-absent',
      'validate-failed',
      'apply-unconfirmed',
      'stopped-fail-closed',
      'gateway-stopped',
      'access-store-unavailable',
    ] as const) {
      world.gateway.setStatus(gatewayStatus({ state: 'degraded', reason }));
      const { body } = await world.call('GET', '/api/mcp/status');
      expect(body.provider).toEqual({ state: 'degraded', reason });
      expect(body.gateway.reason).toBe(reason);
    }
  });

  test('access unavailable and OAuth unavailable are reported, never as zero-means-healthy', async () => {
    world = await controlWorld({ env: { HOLA_AUTH_MODE: 'authentik', HOLA_MCP_DOMAIN: 'mcp.example.test' } });
    world.rt.access.status = () => ({ state: 'unavailable', reason: 'access-store-unavailable' });
    world.rt.access.listProfiles = async () => {
      throw new Error('unreadable');
    };
    const { body } = await world.call('GET', '/api/mcp/status');
    expect(body.access).toEqual({ state: 'unavailable', reason: 'access-store-unavailable' });
    expect(body.auth.holaTokens).toBe(false);
    expect(body.auth.oauth).toEqual({ state: 'unavailable' });
  });

  test('a readable-but-failing access store is unavailable even when the runtime thinks it is ready', async () => {
    world = await controlWorld();
    world.rt.access.status = () => ({ state: 'ready' });
    world.rt.access.listTokens = async () => {
      throw new Error('boom');
    };
    const { body } = await world.call('GET', '/api/mcp/status');
    expect(body.access.state).toBe('unavailable');
  });

  test('none mode offers Hola tokens only; Authentik with a provisioned resource reports issuer and client', async () => {
    world = await controlWorld();
    world.rt.access.status = () => ({ state: 'ready' });
    const none = (await world.call('GET', '/api/mcp/status')).body;
    expect(none.auth).toEqual({ holaTokens: true, oauth: { state: 'not-offered' } });
    await world.restore();
    world = await controlWorld({ env: { HOLA_AUTH_MODE: 'authentik', HOLA_MCP_DOMAIN: 'mcp.example.test' } });
    world.rt.access.status = () => ({ state: 'ready' });
    world.rt.access.attachProvisioner(world.provisioner);
    const ready = (await world.call('GET', '/api/mcp/status')).body;
    expect(ready.auth.oauth).toEqual({
      state: 'ready',
      issuer: 'https://auth.example.test/application/o/hola-mcp/',
      clientId: 'hola-mcp-client',
    });
  });

  test('settings problems name the setting and never its value', async () => {
    world = await controlWorld({
      env: {
        HOLA_AUTH_MODE: 'none',
        HOLA_MCP_RATE_LIMIT_PER_MINUTE: 'abc-secret-looking',
        HOLA_MCP_DOMAIN: 'mcp.example.test',
      },
    });
    const { text, body } = await world.call('GET', '/api/mcp/status');
    expect(body.settingsProblems).toEqual(['HOLA_MCP_RATE_LIMIT_PER_MINUTE']);
    expect(text).not.toContain('abc-secret-looking');
    expect(body.endpoint.url).toBe('https://mcp.example.test/mcp');
  });

  test('no tool name, token name, username or subject hash appears anywhere in the body', async () => {
    world = await controlWorld({ realAccess: true });
    await world.rt.access.createProfile({ id: 'dev', name: 'Developers' });
    const created = await world.rt.access.createToken({ name: 'laptop-token-name', profile: 'dev' });
    const { text, body } = await world.call('GET', '/api/mcp/status');
    expect(body.counts).toMatchObject({ profiles: 1, activeTokens: 1, bindings: 0 });
    for (const forbidden of ['laptop-token-name', 'Developers', created.token, created.id, 'alice', 'sha256:'])
      expect(text).not.toContain(forbidden);
    expect(text).not.toMatch(/"tools":\s*\[/);
  });

  test('readable by every signed-in principal: no capability row', () => {
    const readonly = {
      id: 'u',
      type: 'user' as const,
      name: 'Viewer',
      roles: ['user'],
      capabilities: [...READONLY_CAPABILITIES],
    };
    for (const path of ['/api/mcp/status', '/api/mcp/targets']) {
      expect(
        authorizeRequest(readonly, getRequiredCapability(path, 'GET'), (p, c) => principalHasCapability(p, c)),
      ).toBe('allow');
    }
  });
});

describe('GET /api/mcp/targets', () => {
  test('a degraded target next to a running app reads as both (O9)', async () => {
    world = await controlWorld();
    world.gateway.setStatus(
      gatewayStatus({
        state: 'degraded',
        reason: 'apply-unconfirmed',
        targets: [target({ state: 'degraded', reason: 'credential-unavailable' })],
      }),
    );
    const deployments = getServices().deployments as unknown as { mcpEndpointRows?: () => Promise<unknown[]> };
    const original = deployments.mcpEndpointRows;
    deployments.mcpEndpointRows = async () => [
      {
        deploymentId: 'dep1',
        deploymentName: 'Notes (work)',
        app: 'notes',
        appState: 'running',
        endpointId: 'notes',
        targetId: 'abcdefghij',
        participation: { endpointId: 'notes', state: 'degraded', detail: 'credential-unavailable' },
      },
      {
        deploymentId: 'dep2',
        app: 'notes',
        appState: 'running',
        endpointId: 'notes',
        participation: { endpointId: 'notes', state: 'pending-consent' },
      },
    ];
    try {
      const { status, body } = await world.call('GET', '/api/mcp/targets');
      expect(status).toBe(200);
      expect(body).toHaveLength(2);
      expect(body[0]).toMatchObject({
        deploymentId: 'dep1',
        deploymentName: 'Notes (work)',
        appState: 'running',
        targetId: 'abcdefghij',
        target: { state: 'degraded', reason: 'credential-unavailable' },
        grantedProfiles: 0,
      });
      expect(body[1]).toMatchObject({ deploymentId: 'dep2', participation: { state: 'pending-consent' } });
      expect(body[1].target).toBeUndefined();
      const counts = (await world.call('GET', '/api/mcp/status')).body.counts;
      expect(counts.pendingConsent).toBe(1);
      expect(counts.targets.degraded).toBe(1);
    } finally {
      deployments.mcpEndpointRows = original;
    }
  });

  test('grantedProfiles counts profiles holding the target, not their ids', async () => {
    world = await controlWorld({ realAccess: true });
    const access = world.rt.access;
    await access.createProfile({ id: 'dev', name: 'Dev' });
    // The Real access service validates a grant against the deployment's consents.
    world.rt.bindDeployments({
      getDeployment: async () => ({ id: 'dep1', mcpConsents: [{ endpointId: 'notes', targetId: 'abcdefghij' }] }),
    } as never);
    await access.setGrants('dev', [
      {
        deploymentId: 'dep1',
        endpointId: 'notes',
        targetId: 'abcdefghij',
        tools: { kind: 'tools', names: ['search'] },
      },
    ]);
    const deployments = getServices().deployments as unknown as { mcpEndpointRows?: () => Promise<unknown[]> };
    deployments.mcpEndpointRows = async () => [
      {
        deploymentId: 'dep1',
        app: 'notes',
        appState: 'running',
        endpointId: 'notes',
        targetId: 'abcdefghij',
        participation: { endpointId: 'notes', state: 'active' },
      },
    ];
    try {
      const { body, text } = await world.call('GET', '/api/mcp/targets');
      expect(body[0].grantedProfiles).toBe(1);
      expect(text).not.toContain('"dev"');
    } finally {
      delete deployments.mcpEndpointRows;
    }
  });
});

describe('POST /api/mcp/reconcile', () => {
  test('202 with the desired generation; the request is audited and the gateway asked for a pass', async () => {
    world = await controlWorld();
    const { status, body } = await world.call('POST', '/api/mcp/reconcile');
    expect(status).toBe(202);
    expect(body.desiredGeneration).toBe(1);
    expect(Number.isNaN(Date.parse(body.requestedAt))).toBe(false);
    expect(world.gateway.calls).toContain('requestApply:operator');
    expect(world.audit().at(-1)).toMatchObject({ action: 'reconcile.request', generation: 1 });
  });

  test('MCP_DISABLED (409) with an action while effective is off, and nothing is requested', async () => {
    world = await controlWorld();
    await world.rt.providerSwitch.set({ enabled: false });
    const { status, body } = await world.call('POST', '/api/mcp/reconcile');
    expect(status).toBe(409);
    expect(body.error).toMatchObject({ code: 'MCP_DISABLED', action: 'Enable MCP first' });
    expect(world.gateway.calls).not.toContain('requestApply:operator');
  });

  test('a read-only principal is refused (403 by capability)', () => {
    const readonly = {
      id: 'u',
      type: 'user' as const,
      name: 'Viewer',
      roles: ['user'],
      capabilities: [...READONLY_CAPABILITIES],
    };
    expect(
      authorizeRequest(readonly, getRequiredCapability('/api/mcp/reconcile', 'POST'), (p, c) =>
        principalHasCapability(p, c),
      ),
    ).toBe('missing-capability');
  });
});

describe('PUT /api/mcp/provider', () => {
  test('disable then enable: the status in the answer follows, and each act is audited once', async () => {
    world = await controlWorld();
    const off = await world.call('PUT', '/api/mcp/provider', { enabled: false });
    expect(off.status).toBe(200);
    expect(off.body.effective).toBe('off');
    const on = await world.call('PUT', '/api/mcp/provider', { enabled: true });
    expect(on.body.effective).toBe('on');
    const actions = world.audit().map((e) => e.action);
    expect(actions).toEqual(['provider.disable', 'provider.enable']);
  });

  test('the answer to a disable then an enable says each changed the effective state and was recorded', async () => {
    world = await controlWorld();
    const off = await world.call('PUT', '/api/mcp/provider', { enabled: false });
    expect(off.body).toMatchObject({ effective: 'off', changed: true, recorded: true });
    const on = await world.call('PUT', '/api/mcp/provider', { enabled: true });
    expect(on.body).toMatchObject({ effective: 'on', changed: true, recorded: true });
  });

  test('host gate on, no switch recorded: enable records it (one provider.enable), status reads on (operator), the gateway is not restarted (#820)', async () => {
    world = await controlWorld();
    const sw = world.rt.providerSwitch as MockMcpProviderSwitch;
    const before = await world.call('GET', '/api/mcp/status');
    expect(before.body).toMatchObject({ effective: 'on', operatorSwitch: { state: 'absent' } });
    const res = await world.call('PUT', '/api/mcp/provider', { enabled: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      effective: 'on',
      changed: false,
      recorded: true,
      operatorSwitch: { state: 'on', reason: 'operator' },
    });
    expect(sw.writes).toEqual([expect.objectContaining({ version: 1, enabled: true, reason: 'operator' })]);
    expect(world.audit().map((e) => `${e.action}:${e.outcome}`)).toEqual(['provider.enable:ok']);
    expect(world.gateway.calls).toEqual([]);
    const after = await world.call('GET', '/api/mcp/status');
    expect(after.body.operatorSwitch).toMatchObject({ state: 'on', reason: 'operator' });
  });

  test('enabling what the switch already says is on writes, audits and restarts nothing, and says so', async () => {
    world = await controlWorld();
    const sw = world.rt.providerSwitch as MockMcpProviderSwitch;
    await world.call('PUT', '/api/mcp/provider', { enabled: true });
    const again = await world.call('PUT', '/api/mcp/provider', { enabled: true });
    expect(again.body).toMatchObject({ effective: 'on', changed: false, recorded: false });
    expect(sw.writes).toHaveLength(1);
    expect(world.audit()).toHaveLength(1);
    expect(world.gateway.calls).toEqual([]);
  });

  test('host gate on, no switch recorded: disable writes the switch off and records one provider.disable', async () => {
    world = await controlWorld();
    const sw = world.rt.providerSwitch as MockMcpProviderSwitch;
    const res = await world.call('PUT', '/api/mcp/provider', { enabled: false });
    expect(res.body).toMatchObject({
      effective: 'off',
      changed: true,
      recorded: true,
      operatorSwitch: { state: 'off', reason: 'operator' },
    });
    expect(sw.writes).toEqual([expect.objectContaining({ enabled: false, reason: 'operator' })]);
    expect(world.audit().map((e) => `${e.action}:${e.outcome}`)).toEqual(['provider.disable:ok']);
  });

  test('disabling what is already off writes and audits nothing, and says so', async () => {
    world = await controlWorld();
    await world.call('PUT', '/api/mcp/provider', { enabled: false });
    const again = await world.call('PUT', '/api/mcp/provider', { enabled: false });
    expect(again.body).toMatchObject({ effective: 'off', changed: false, recorded: false });
    expect((world.rt.providerSwitch as MockMcpProviderSwitch).writes).toHaveLength(1);
    expect(world.audit()).toHaveLength(1);
  });

  test('host gate on, no switch recorded: an enable with an exposure change still records and audits the enable', async () => {
    world = await controlWorld();
    const sw = world.rt.providerSwitch as MockMcpProviderSwitch;
    const res = await world.call('PUT', '/api/mcp/provider', { enabled: true, exposure: 'private' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      effective: 'on',
      changed: false,
      recorded: true,
      operatorSwitch: { state: 'on', reason: 'operator' },
      exposure: { mode: 'private', source: 'operator' },
    });
    expect(sw.writes.map((w) => ({ enabled: w.enabled, exposure: w.exposure }))).toEqual([
      { enabled: true, exposure: undefined },
      { enabled: true, exposure: 'private' },
    ]);
    expect(world.audit().map((e) => `${e.action}:${e.outcome}`)).toEqual(['provider.enable:ok', 'exposure.set:ok']);
    expect(world.gateway.calls).toEqual([]);
  });

  test('host gate on, no switch recorded: a record that cannot be written is the 503, audited once as failed', async () => {
    world = await controlWorld();
    const sw = world.rt.providerSwitch as MockMcpProviderSwitch;
    sw.failWrites = true;
    const res = await world.call('PUT', '/api/mcp/provider', { enabled: true });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'MCP_OPERATOR_SWITCH_UNAVAILABLE' });
    expect(world.audit().map((e) => `${e.action}:${e.outcome}`)).toEqual(['provider.enable:failed']);
    expect(sw.operator()).toEqual({ state: 'absent' });
    expect(world.gateway.calls).toEqual([]);
  });

  test('an exposure-only answer carries neither changed nor recorded', async () => {
    world = await controlWorld();
    const res = await world.call('PUT', '/api/mcp/provider', { exposure: 'private' });
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('changed');
    expect(res.body).not.toHaveProperty('recorded');
  });

  test('errors carry code, action and request id; a refusal is audited as refused', async () => {
    world = await controlWorld({ enabled: false });
    const res = await world.call('PUT', '/api/mcp/provider', { enabled: true });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'MCP_NOT_INSTALLED' });
    expect(res.body.error.action).toContain('HOLA_MCP_ENABLED=true');
    expect(res.body.error.requestId).toBeTruthy();
    expect(world.audit().map((e) => `${e.action}:${e.outcome}`)).toEqual(['provider.enable:refused']);
    expect((world.rt.providerSwitch as MockMcpProviderSwitch).writes).toEqual([]);
  });

  test('exposure: public needs the acknowledgement; the answer reports the operator source', async () => {
    world = await controlWorld({ env: { HOLA_AUTH_MODE: 'authentik', HOLA_MCP_DOMAIN: 'mcp.example.test' } });
    const refused = await world.call('PUT', '/api/mcp/provider', { exposure: 'public' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('MCP_PUBLIC_UNACKNOWLEDGED');
    const ok = await world.call('PUT', '/api/mcp/provider', { exposure: 'public', acknowledgePublicExposure: true });
    expect(ok.body.exposure).toMatchObject({ mode: 'public', source: 'operator' });
    expect(world.audit().map((e) => `${e.action}:${e.outcome}`)).toEqual(['exposure.set:refused', 'exposure.set:ok']);
  });

  test('bodies that are not the shape are a validation error naming the field, never echoing it', async () => {
    world = await controlWorld();
    for (const body of [
      {},
      { enabled: 'yes-secret-value' },
      { exposure: 'world-readable-secret' },
      { enabled: true, surprise: 'x' },
      'not json at all',
    ]) {
      const res = await world.call('PUT', '/api/mcp/provider', body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.text).not.toContain('secret-value');
      expect(res.text).not.toContain('world-readable-secret');
    }
  });
});
