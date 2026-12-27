/**
 * The gateway status and the apply audit line (spec 002, slice 03, T155, D03-12): bounded, redacted,
 * and free of secrets, addresses and header values. Reuses the Mock world of the apply tests.
 */
import { describe, test, expect, beforeEach, afterEach, spyOn } from 'bun:test';

import type { McpDesiredTargets } from '../../services/core/mcp/desired';
import { redactKnownSecrets } from '../../services/core/secret-redaction';
import { MockDockerService } from '../../services/core/docker';
import { MockMcpAdapterStoreWriter } from '../../services/core/mcp/adapter-store-writer';
import { MockMcpFileStore } from '../../services/core/mcp/files';
import { RealMcpGatewayService, sanitizeGatewayError } from '../../services/core/mcp/gateway';
import { createMockMcpRuntime } from '../../services/core/mcp/runtime';
import type { DeploymentService } from '../../services/core/deployment';

const SECRET = 'synthetic-upstream-secret-7c1d0e9a42b6';
const TOKEN = `hola_mcp_aaaaaaaaaaaa_${'B'.repeat(43)}`;

function build(opts: { lastLine?: string; admin?: { synchronized: boolean; lastError?: string } } = {}) {
  const files = new MockMcpFileStore();
  const store = new MockMcpAdapterStoreWriter();
  const docker = new MockDockerService();
  docker.networkSubnetList.set('hola', ['172.20.0.0/16']);
  docker.existingNetworks.set('hola', [
    {
      id: 'a',
      name: 'hola-mcp-auth',
      project: 'hola',
      service: 'mcp-auth',
      state: 'running',
      ipv4Address: '172.20.0.9',
    },
  ] as never);
  if (opts.lastLine !== undefined) docker.ephemeralResult = { exitCode: 1, lastLine: opts.lastLine };
  const rt = createMockMcpRuntime({ files, adapterStore: store });
  (rt as { deps: { docker: unknown } }).deps.docker = docker;
  rt.bindDeployments({
    mcpDesiredTargets: async (): Promise<McpDesiredTargets> => ({
      targets: [
        {
          targetId: 'aaaaaaaaaa',
          ip: '172.30.0.10',
          port: 3000,
          path: '/mcp/',
          auth: 'bearer',
          deploymentId: 'd1',
          endpointId: 'notes',
        },
      ],
      statuses: [{ targetId: 'aaaaaaaaaa', deploymentId: 'd1', endpointId: 'notes', state: 'active' }],
      deploymentIds: ['d1'],
      redact: (text) => redactKnownSecrets(text, [SECRET]),
    }),
    networkIsolationMode: () => 'enforce',
  } as unknown as DeploymentService);
  rt.credentials = { prepare: async () => ({ ok: true }), retain: async () => {} };
  const gateway: RealMcpGatewayService = new RealMcpGatewayService(
    rt,
    {
      runtime: async () => ({ synchronized: opts.admin?.synchronized ?? true, lastError: opts.admin?.lastError }),
      hasMarker: async () => opts.admin?.synchronized ?? true,
    },
    {
      image: 'agentgateway:test',
      volumes: { gateway: 'g', secrets: 's' },
      container: 'hola-mcp-gateway',
      network: 'hola',
      adapter: { container: 'hola-mcp-auth', service: 'mcp-auth' },
      limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
      timings: { confirmBoundMs: 200, confirmPollMs: 100 },
      // A retry (any delay but the confirmation poll) ends the loop: these tests look at one apply.
      sleep: async (ms) => {
        if (ms !== 100) void gateway.stop();
      },
    },
  );
  return { gateway, store, files, docker };
}

let lines: string[];
let spy: ReturnType<typeof spyOn>;
beforeEach(() => {
  lines = [];
  spy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')));
});
afterEach(() => spy.mockRestore());

describe('lastError', () => {
  test('is at most 500 characters and has the planted upstream secret masked', async () => {
    const { gateway } = build({ lastLine: `error: ${SECRET} ${'x'.repeat(1200)}` });
    await gateway.beginBoot();
    await gateway.start();
    await gateway.whenSettled();
    const { lastError } = gateway.status();
    expect(lastError!.length).toBeLessThanOrEqual(500);
    expect(lastError).not.toContain(SECRET);
    expect(lastError).toContain('error:');
  });

  test('a secret that sits before the truncation point is masked, not cut in half', async () => {
    const { gateway } = build({ lastLine: `bad key file: ${SECRET}` });
    await gateway.beginBoot();
    await gateway.start();
    await gateway.whenSettled();
    expect(gateway.status().lastError).not.toContain(SECRET.slice(0, 12));
  });

  test('a reload error from the gateway is sanitized the same way', async () => {
    const { gateway } = build({
      admin: { synchronized: false, lastError: `invalid ${SECRET} at 172.30.0.10 with ${TOKEN}` },
    });
    await gateway.beginBoot();
    await gateway.start();
    await gateway.whenSettled();
    const error = gateway.status().lastError!;
    expect(error).not.toContain(SECRET);
    expect(error).not.toContain('172.30.0.10');
    expect(error).not.toContain(TOKEN);
  });

  test('sanitizeGatewayError strips control characters, tokens and addresses and truncates', () => {
    const out = sanitizeGatewayError(`a\u0000b\nc ${TOKEN} 10.1.2.3 ${'z'.repeat(900)}`);
    expect([...out].some((c) => c.charCodeAt(0) < 32)).toBe(false);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain('10.1.2.3');
    expect(out.length).toBe(500);
  });
});

describe('an unconfirmed apply whose container is absent', () => {
  test('reports gateway-absent, not apply-unconfirmed', async () => {
    const { gateway, docker } = build({ admin: { synchronized: false } });
    docker.containerRunState = async () => 'absent';
    await gateway.beginBoot();
    await gateway.start();
    await gateway.whenSettled();
    expect(gateway.status()).toMatchObject({ state: 'degraded', reason: 'gateway-absent' });
  });

  test('a container that is present but unconfirmed stays apply-unconfirmed, and an unanswerable Docker does too', async () => {
    const present = build({ admin: { synchronized: false } });
    await present.gateway.beginBoot();
    await present.gateway.start();
    await present.gateway.whenSettled();
    expect(present.gateway.status()).toMatchObject({ state: 'degraded', reason: 'apply-unconfirmed' });
    const silent = build({ admin: { synchronized: false } });
    silent.docker.containerRunState = async () => {
      throw new Error('Cannot connect to the Docker daemon');
    };
    await silent.gateway.beginBoot();
    await silent.gateway.start();
    await silent.gateway.whenSettled();
    expect(silent.gateway.status()).toMatchObject({ state: 'degraded', reason: 'apply-unconfirmed' });
  });
});

describe('status fields', () => {
  test('toolNames is not-observed; the concurrency bound is the ingress cap, with its value', async () => {
    const { gateway } = build();
    expect(gateway.status()).toMatchObject({
      toolNames: 'not-observed',
      concurrencyBound: 'ingress',
      limits: { maxInFlightRequests: 64 },
    });
  });

  test('the barrier count and since come from the adapter store', async () => {
    const { gateway, store } = build();
    await store.barAll(1);
    await store.raiseBarrier(['p1', 'p2'], 3);
    const status = gateway.status();
    expect(status.barrier.profiles).toBe(2);
    expect(status.barrier.since).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test('the route state and reason are reported as the routing side set them', () => {
    const { gateway } = build();
    expect(gateway.status()).toMatchObject({ route: 'withheld' });
    gateway.setRoute({ state: 'withheld', reason: 'domain-unset' });
    expect(gateway.status()).toMatchObject({ route: 'withheld', routeReason: 'domain-unset' });
    gateway.setRoute({ state: 'emitted' });
    const status = gateway.status();
    expect(status.route).toBe('emitted');
    expect(status.routeReason).toBeUndefined();
  });

  test('per-target state follows the desired targets, and after a confirmed apply the generations match', async () => {
    const { gateway } = build();
    await gateway.beginBoot();
    await gateway.start();
    const status = gateway.status();
    expect(status.targets).toEqual([
      { targetId: 'aaaaaaaaaa', deploymentId: 'd1', endpointId: 'notes', state: 'active' },
    ]);
    expect(status).toMatchObject({ state: 'healthy', desiredGeneration: 1, appliedGeneration: 1 });
    expect(status.lastGood).toMatch(/^\d{4}-/);
  });
});

describe('the apply audit line', () => {
  const auditLines = () =>
    lines
      .filter((l) => l.includes('MCP gateway apply'))
      .map((l) => JSON.parse(l) as { message: string; context: Record<string, unknown> });

  test('one structured line per apply: generation, hash prefix, counts, outcome, duration', async () => {
    const { gateway } = build();
    await gateway.beginBoot();
    await gateway.start();
    const [line, ...rest] = auditLines();
    expect(rest).toEqual([]);
    expect(line!.context).toMatchObject({ generation: 1, targets: 1, profiles: 0, outcome: 'applied' });
    expect(line!.context.hash).toMatch(/^sha256:[0-9a-f]{12}$/);
    expect(typeof line!.context.durationMs).toBe('number');
  });

  test('a failed apply is one line with its reason as the outcome', async () => {
    const { gateway } = build({ lastLine: 'error' });
    await gateway.beginBoot();
    await gateway.start();
    await gateway.whenSettled();
    expect(auditLines().map((l) => l.context.outcome)).toEqual(['validate-failed']);
  });

  test('an unchanged pass writes no audit line', async () => {
    const { gateway } = build();
    await gateway.beginBoot();
    await gateway.start();
    gateway.requestApply('periodic');
    await gateway.whenSettled();
    expect(auditLines()).toHaveLength(1);
  });

  test('no line anywhere carries a secret, a token, an address or a header value', async () => {
    const { gateway } = build({ lastLine: `error ${SECRET} ${TOKEN} 172.30.0.10` });
    await gateway.beginBoot();
    await gateway.start();
    await gateway.whenSettled();
    const everything = lines.join('\n');
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain('172.30.0.10');
  });
});
