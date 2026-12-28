import { describe, expect, it } from 'bun:test';
import type { McpStatusResponse, SystemStatus } from '@hola/shared';
import { RealDiagnosticsService, type DiagnosticsDeps } from '../../services/core/diagnostics';
import type { McpAdapterRead } from '../../services/core/mcp/diagnostics';

const NOW = new Date('2026-12-15T12:00:00Z');
const SECRET = 'hola_mcp_AbCdEfGhIjKlMnOpQrStUv';

function on(over: Partial<McpStatusResponse> = {}): McpStatusResponse {
  return {
    hostGate: { enabled: true },
    operatorSwitch: { state: 'on', reason: 'operator', changedAt: NOW.toISOString() },
    effective: 'on',
    provider: { state: 'healthy' },
    exposure: { mode: 'private', source: 'default' },
    endpoint: { url: 'https://mcp.example.com/mcp', route: 'emitted' },
    settingsProblems: [],
    auth: { holaTokens: true, oauth: { state: 'ready' } },
    gateway: {
      state: 'healthy',
      desiredGeneration: 2,
      appliedGeneration: 2,
      barrier: { profiles: 0 },
      route: 'emitted',
      limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 300, maxInFlightRequests: 64 },
      concurrencyBound: 'ingress',
      toolNames: 'complete',
      targets: [],
    },
    access: { state: 'ready' },
    counts: {
      targets: { active: 1, pending: 0, degraded: 0, withdrawn: 0 },
      pendingConsent: 0,
      profiles: 1,
      activeTokens: 1,
      bindings: 0,
    },
    tools: { observed: 'complete', longNames: 0, reviewsPending: 0 },
    checkedAt: NOW.toISOString(),
    ...over,
  } as McpStatusResponse;
}

function deps(mcp?: DiagnosticsDeps['mcp']): DiagnosticsDeps {
  return {
    systemStatus: async () =>
      ({
        docker: { ok: true, version: '27' },
        disk: { freeBytes: 1e11, totalBytes: 2e11 },
        version: { hola: '0.9.0' },
      }) as SystemStatus,
    authMode: 'none',
    tlsHosts: [],
    probeCert: async () => ({ ok: true, daysLeft: 60 }),
    refreshCatalog: async () => [],
    listJobs: async () => [],
    listDeployments: async () => [],
    now: () => NOW,
    mcp,
  };
}

async function run(status: McpStatusResponse | Error, adapter: McpAdapterRead = 'read') {
  const r = await new RealDiagnosticsService(
    deps(async () => {
      if (status instanceof Error) throw status;
      return { status, adapter };
    }),
  ).run();
  const mcp = r.checks.filter((c) => c.area === 'mcp');
  return { r, mcp, by: (id: string) => mcp.find((c) => c.id === id) };
}

describe('MCP diagnostics', () => {
  it('adds nothing when the service has no MCP dependency', async () => {
    const r = await new RealDiagnosticsService(deps()).run();
    expect(r.checks.filter((c) => c.area === 'mcp')).toHaveLength(0);
  });

  it('reports exactly one check when the host gate is off', async () => {
    const { mcp } = await run(on({ hostGate: { enabled: false }, effective: 'off', gateway: undefined }));
    expect(mcp.map((c) => c.id)).toEqual(['mcp-provider']);
    expect(mcp[0]!.status).toBe('pass');
  });

  it('reports one pass check when the operator switched it off, a warning after a restore', async () => {
    const off = await run(
      on({ effective: 'off', operatorSwitch: { state: 'off', reason: 'operator', changedAt: NOW.toISOString() } }),
    );
    expect(off.mcp.map((c) => c.id)).toEqual(['mcp-provider']);
    expect(off.mcp[0]!.status).toBe('pass');
    const restored = await run(
      on({ effective: 'off', operatorSwitch: { state: 'off', reason: 'restore', changedAt: NOW.toISOString() } }),
    );
    expect(restored.by('mcp-provider')!.status).toBe('warn');
    expect(restored.by('mcp-provider')!.action).toBeTruthy();
    const unreadable = await run(on({ effective: 'off', operatorSwitch: { state: 'unreadable' } }));
    expect(unreadable.by('mcp-provider')!.status).toBe('warn');
  });

  it('reports all eight checks, all passing, on a healthy gateway', async () => {
    const { mcp } = await run(on());
    expect(mcp.map((c) => c.id)).toEqual([
      'mcp-provider',
      'mcp-settings',
      'mcp-gateway',
      'mcp-adapter',
      'mcp-route',
      'mcp-oauth',
      'mcp-targets',
      'mcp-tools',
    ]);
    for (const c of mcp) expect(c.status).toBe('pass');
  });

  it('every non-pass check carries an action', async () => {
    const cases = [
      on({
        provider: { state: 'degraded', reason: 'validate-failed' },
        settingsProblems: ['HOLA_MCP_X'],
        endpoint: { route: 'withheld', routeReason: 'provider-degraded' },
        auth: { holaTokens: true, oauth: { state: 'unavailable' } },
        tools: { observed: 'complete', longNames: 2, reviewsPending: 1 },
      }),
      on({
        counts: {
          targets: { active: 0, pending: 0, degraded: 2, withdrawn: 0 },
          pendingConsent: 0,
          profiles: 0,
          activeTokens: 0,
          bindings: 0,
        },
      }),
      on({ provider: { state: 'degraded', reason: 'stopped-fail-closed' } }),
    ];
    for (const s of cases) {
      const { mcp } = await run(s, 'unreadable');
      expect(mcp.some((c) => c.status !== 'pass')).toBe(true);
      for (const c of mcp.filter((x) => x.status !== 'pass')) expect(c.action).toBeTruthy();
    }
  });

  it('a stopped-fail-closed gateway is a fail', async () => {
    const { by } = await run(on({ provider: { state: 'degraded', reason: 'stopped-fail-closed' } }));
    expect(by('mcp-provider')!.status).toBe('fail');
  });

  it('a missing adapter fails and an unread one is unknown, never pass', async () => {
    expect((await run(on(), 'absent')).by('mcp-adapter')!.status).toBe('fail');
    expect((await run(on(), 'unreadable')).by('mcp-adapter')!.status).toBe('unknown');
  });

  it('degraded targets warn and leave deployments-unhealthy at pass', async () => {
    const { r, by } = await run(
      on({
        counts: {
          targets: { active: 1, pending: 0, degraded: 1, withdrawn: 0 },
          pendingConsent: 0,
          profiles: 0,
          activeTokens: 0,
          bindings: 0,
        },
      }),
    );
    expect(by('mcp-targets')!.status).toBe('warn');
    expect(r.checks.find((c) => c.id === 'deployments-unhealthy')!.status).toBe('pass');
  });

  it('unobserved tools are unknown only when targets are active', async () => {
    expect(
      (await run(on({ tools: { observed: 'not-observed', longNames: 0, reviewsPending: 0 } }))).by('mcp-tools')!.status,
    ).toBe('unknown');
    const none = on({
      tools: { observed: 'not-observed', longNames: 0, reviewsPending: 0 },
      counts: {
        targets: { active: 0, pending: 0, degraded: 0, withdrawn: 0 },
        pendingConsent: 0,
        profiles: 0,
        activeTokens: 0,
        bindings: 0,
      },
    });
    expect((await run(none)).by('mcp-tools')!.status).toBe('pass');
  });

  it('a status that cannot be read is one unknown check', async () => {
    const { mcp } = await run(new Error('boom'));
    expect(mcp.map((c) => [c.id, c.status])).toEqual([['mcp-provider', 'unknown']]);
    expect(mcp[0]!.action).toBeTruthy();
  });

  it('redacts a token that appears in a setting problem', async () => {
    const { r } = await run(on({ settingsProblems: [`HOLA_MCP_X=${SECRET}`] }));
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });
});
