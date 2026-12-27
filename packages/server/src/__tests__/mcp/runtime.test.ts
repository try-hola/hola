/**
 * `McpRuntime` (spec 002 foundation): the composition point and the boot order
 * both slices rely on. Both slots are always built (T246); only an enabled runtime starts them.
 */
import { describe, test, expect } from 'bun:test';

import type { McpGatewayStatus } from '@hola/shared';

import { MockDockerService } from '../../services/core/docker';
import { MockMcpAdapterStoreWriter } from '../../services/core/mcp/adapter-store-writer';
import { createMcpRuntime, createMockMcpRuntime } from '../../services/core/mcp/runtime';
import { MockMcpToolObservations } from '../../services/core/mcp/tool-observations';
import type { McpAccessControl, McpAdapterStoreV1, McpGatewayControl } from '../../services/core/mcp/types';

const loadedStore: McpAdapterStoreV1 = {
  version: 1,
  revision: 3,
  source: { epoch: 'e'.repeat(32), revision: 2 },
  tokens: [],
  subjects: [],
  profiles: [],
  barred: [],
};

const HEALTHY: McpGatewayStatus = {
  state: 'healthy',
  desiredGeneration: 1,
  appliedGeneration: 1,
  barrier: { profiles: 0 },
  route: 'withheld',
  limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 300, maxInFlightRequests: 64 },
  concurrencyBound: 'ingress',
  toolNames: 'not-observed',
  targets: [],
};

function recorder() {
  const log: string[] = [];
  const gateway = {
    beginBoot: async () => void log.push('gateway.beginBoot'),
    start: async () => void log.push('gateway.start'),
    stop: async () => void log.push('gateway.stop'),
    requestApply: () => void log.push('gateway.requestApply'),
    withdrawDeployment: async () => void log.push('gateway.withdraw'),
    include: () => void log.push('gateway.include'),
    status: () => HEALTHY,
  } satisfies McpGatewayControl;
  const access = {
    start: async (loaded: McpAdapterStoreV1 | undefined) =>
      void log.push(`access.start:${loaded ? loaded.revision : 'none'}`),
    status: () => ({ state: 'ready' as const }),
  } as unknown as McpAccessControl;
  return { log, gateway, access };
}

describe('createMockMcpRuntime', () => {
  test('both slots are always present: status() reports each slot itself', () => {
    const rt = createMockMcpRuntime();
    expect(rt.gateway).toBeDefined();
    expect(rt.access).toBeDefined();
    expect(rt.credentials).toBeDefined();
    expect(rt.status()).toEqual({ gateway: rt.gateway.status(), access: rt.access.status() });
  });

  test('a disabled runtime (the default) calls writer.load() and starts neither slot', async () => {
    const { log, gateway, access } = recorder();
    const writer = new MockMcpAdapterStoreWriter(loadedStore);
    const rt = createMockMcpRuntime({ adapterStore: writer });
    rt.gateway = gateway;
    rt.access = access;
    await rt.start();
    expect(writer.calls.map((c) => c.method)).toEqual(['load']);
    expect(log).toEqual([]);
  });

  test('boot order with Mock slots: load → gateway.beginBoot → access.start(loaded) → gateway.start', async () => {
    const { log, gateway, access } = recorder();
    const writer = new MockMcpAdapterStoreWriter(loadedStore);
    const original = writer.load.bind(writer);
    writer.load = async () => {
      log.push('writer.load');
      return original();
    };
    const rt = createMockMcpRuntime({ adapterStore: writer, enabled: true });
    rt.gateway = gateway;
    rt.access = access;
    await rt.start();
    expect(log).toEqual(['writer.load', 'gateway.beginBoot', 'access.start:3', 'gateway.start']);
  });

  test('status() reports each slot from the slot itself', () => {
    const { gateway, access } = recorder();
    const rt = createMockMcpRuntime();
    rt.gateway = gateway;
    rt.access = access;
    expect(rt.status().gateway).toEqual(HEALTHY);
    expect(rt.status().access).toEqual({ state: 'ready' });
  });

  test('a failing step stops the boot: a failed beginBoot never reaches access.start or gateway.start', async () => {
    const { log, gateway, access } = recorder();
    gateway.beginBoot = async () => {
      throw new Error('ledger unreadable');
    };
    const rt = createMockMcpRuntime({ enabled: true });
    rt.gateway = gateway;
    rt.access = access;
    await expect(rt.start()).rejects.toThrow('ledger unreadable');
    expect(log).toEqual([]);
  });

  test('start() runs once: a second call does not boot again', async () => {
    const { log, gateway, access } = recorder();
    const rt = createMockMcpRuntime({ enabled: true });
    rt.gateway = gateway;
    rt.access = access;
    await rt.start();
    await rt.start();
    expect(log).toEqual(['gateway.beginBoot', 'access.start:none', 'gateway.start']);
  });

  test('deployments are bound after construction', () => {
    const rt = createMockMcpRuntime();
    expect(rt.deployments()).toBeUndefined();
    const fake = {} as never;
    rt.bindDeployments(fake);
    expect(rt.deployments()).toBe(fake);
  });
});

describe('createMcpRuntime', () => {
  test('builds the real file store, adapter-store writer and paths from the data directory, and both slots', () => {
    const rt = createMcpRuntime({ dataDir: '/data', docker: new MockDockerService() });
    expect(rt.paths.adapterStore).toBe('/data/runtime/mcp/adapter/store.json');
    expect(rt.paths.targetLedger).toBe('/data/config/mcp/target-ledger.json');
    expect(rt.files).toBeDefined();
    expect(rt.adapterStore).toBeDefined();
    expect(rt.gateway).toBeDefined();
    expect(rt.access).toBeDefined();
    expect(rt.credentials).toBeDefined();
  });
});

describe('createMcpRuntime with the gateway wiring (slice 03)', () => {
  const dataDir = '/tmp/hola-mcp-runtime-wiring-unused';
  const build = (env: Record<string, string>) =>
    createMcpRuntime({ dataDir, docker: new MockDockerService(), env: env as NodeJS.ProcessEnv });

  test('provider off (the default): the gateway is built but not started, and the ledger is not built', () => {
    const rt = build({});
    expect(rt.gateway).toBeDefined();
    expect(rt.targetLedger).toBeUndefined();
    expect(rt.status().gateway.state).toBe('starting');
  });

  test('a value other than true leaves the ledger unbuilt', () => {
    expect(build({ HOLA_MCP_ENABLED: 'yes' }).targetLedger).toBeUndefined();
  });

  test('provider off: start() reads the adapter store and starts nothing (no barrier, no file)', async () => {
    const rt = createMcpRuntime({
      dataDir: '/tmp/hola-mcp-runtime-off-unused',
      docker: new MockDockerService(),
      env: {},
    });
    const calls: string[] = [];
    rt.gateway = {
      ...rt.gateway,
      beginBoot: async () => void calls.push('beginBoot'),
      start: async () => void calls.push('start'),
    } as McpGatewayControl;
    await rt.start();
    expect(calls).toEqual([]);
  });

  test('provider on: the gateway slot is built and reports starting; the ledger exists but refuses consents until it is read', () => {
    const rt = build({ HOLA_MCP_ENABLED: 'true' });
    expect(rt.gateway).toBeDefined();
    expect(rt.status().gateway).toMatchObject({
      state: 'starting',
      appliedGeneration: 0,
      limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
    });
    expect(rt.targetLedger?.available).toBe(false);
  });

  test('a gateway change while the ledger is unread or unreadable retires no tool observation or review', async () => {
    const rt = build({ HOLA_MCP_ENABLED: 'true' });
    const observations = new MockMcpToolObservations();
    rt.observations = observations;
    const A = 'abcdefghij';
    await observations.record({
      generation: 1,
      observedAt: '2026-12-19T10:00:00.000Z',
      targets: [{ targetId: A, names: ['search'] }],
    });
    await observations.acknowledge('dev', [{ targetId: A, acknowledgedAt: '2026-12-19T10:01:00.000Z' }]);
    expect(rt.targetLedger?.available).toBe(false);
    await rt.gateway.stop(); // the gateway's change signal
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(observations.observations().targets.map((t) => t.targetId)).toEqual([A]);
    expect(observations.observations().reviews).toHaveLength(1);
  });

  test('settings reach the gateway limits', () => {
    const rt = build({
      HOLA_MCP_ENABLED: 'true',
      HOLA_MCP_RATE_LIMIT_PER_MINUTE: '60',
      HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS: '30',
    });
    expect(rt.status().gateway).toMatchObject({
      limits: { rateLimitPerMinute: 60, responseIdleTimeoutSeconds: 30, maxInFlightRequests: 64 },
    });
  });
});
