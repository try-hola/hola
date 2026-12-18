/**
 * `McpRuntime` (spec 002 foundation): the composition point and the boot order
 * both slices rely on. While a slice has not built its slot, the runtime reports
 * `not-built` and serves nothing.
 */
import { describe, test, expect } from 'bun:test';

import type { McpGatewayStatus } from '@hola/shared';

import { MockDockerService } from '../../services/core/docker';
import { MockMcpAdapterStoreWriter } from '../../services/core/mcp/adapter-store-writer';
import { createMcpRuntime, createMockMcpRuntime } from '../../services/core/mcp/runtime';
import type { McpAccessControl, McpAdapterStoreV1, McpGatewayControl } from '../../services/core/mcp/types';

const loadedStore: McpAdapterStoreV1 = { version: 1, revision: 3, source: { epoch: 'e'.repeat(32), revision: 2 }, tokens: [], subjects: [], profiles: [], barred: [] };

const HEALTHY: McpGatewayStatus = {
  state: 'healthy',
  desiredGeneration: 1,
  appliedGeneration: 1,
  barrier: { profiles: 0 },
  route: 'withheld',
  limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 300 },
  concurrencyBound: 'none',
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
    start: async (loaded: McpAdapterStoreV1 | undefined) => void log.push(`access.start:${loaded ? loaded.revision : 'none'}`),
    status: () => ({ state: 'ready' as const }),
  } as unknown as McpAccessControl;
  return { log, gateway, access };
}

describe('createMockMcpRuntime', () => {
  test('both slots absent: status() reports not-built for each', () => {
    const rt = createMockMcpRuntime();
    expect(rt.gateway).toBeUndefined();
    expect(rt.access).toBeUndefined();
    expect(rt.status()).toEqual({ gateway: { built: false, reason: 'not-built' }, access: { built: false, reason: 'not-built' } });
  });

  test('start() with both slots absent calls writer.load() and nothing else', async () => {
    const writer = new MockMcpAdapterStoreWriter(loadedStore);
    const rt = createMockMcpRuntime({ adapterStore: writer });
    await rt.start();
    expect(writer.calls.map((c) => c.method)).toEqual(['load']);
    expect(rt.status().gateway).toEqual({ built: false, reason: 'not-built' });
  });

  test('boot order with Mock slots: load → gateway.beginBoot → access.start(loaded) → gateway.start', async () => {
    const { log, gateway, access } = recorder();
    const writer = new MockMcpAdapterStoreWriter(loadedStore);
    const original = writer.load.bind(writer);
    writer.load = async () => {
      log.push('writer.load');
      return original();
    };
    const rt = createMockMcpRuntime({ adapterStore: writer });
    rt.gateway = gateway;
    rt.access = access;
    await rt.start();
    expect(log).toEqual(['writer.load', 'gateway.beginBoot', 'access.start:3', 'gateway.start']);
  });

  test('an access slot alone still boots: load → access.start; a gateway slot alone: load → beginBoot → start', async () => {
    const a = recorder();
    const rtA = createMockMcpRuntime({ adapterStore: new MockMcpAdapterStoreWriter() });
    rtA.access = a.access;
    await rtA.start();
    expect(a.log).toEqual(['access.start:none']);

    const g = recorder();
    const rtG = createMockMcpRuntime();
    rtG.gateway = g.gateway;
    await rtG.start();
    expect(g.log).toEqual(['gateway.beginBoot', 'gateway.start']);
  });

  test('status() reports each built slot from the slot itself', () => {
    const { gateway, access } = recorder();
    const rt = createMockMcpRuntime();
    rt.gateway = gateway;
    expect(rt.status().gateway).toEqual({ built: true, status: HEALTHY });
    expect(rt.status().access).toEqual({ built: false, reason: 'not-built' });
    rt.access = access;
    expect(rt.status().access).toEqual({ built: true, status: { state: 'ready' } });
  });

  test('a failing step stops the boot: a failed beginBoot never reaches access.start or gateway.start', async () => {
    const { log, gateway, access } = recorder();
    gateway.beginBoot = async () => {
      throw new Error('ledger unreadable');
    };
    const rt = createMockMcpRuntime();
    rt.gateway = gateway;
    rt.access = access;
    await expect(rt.start()).rejects.toThrow('ledger unreadable');
    expect(log).toEqual([]);
  });

  test('start() runs once: a second call does not boot again', async () => {
    const { log, gateway } = recorder();
    const rt = createMockMcpRuntime();
    rt.gateway = gateway;
    await rt.start();
    await rt.start();
    expect(log).toEqual(['gateway.beginBoot', 'gateway.start']);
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
  test('builds the real file store, adapter-store writer and paths from the data directory; slots stay absent', () => {
    const rt = createMcpRuntime({ dataDir: '/data', docker: new MockDockerService() });
    expect(rt.paths.adapterStore).toBe('/data/runtime/mcp/adapter/store.json');
    expect(rt.paths.targetLedger).toBe('/data/config/mcp/target-ledger.json');
    expect(rt.files).toBeDefined();
    expect(rt.adapterStore).toBeDefined();
    expect(rt.status()).toEqual({ gateway: { built: false, reason: 'not-built' }, access: { built: false, reason: 'not-built' } });
  });
});

describe('createMcpRuntime with the gateway wiring (slice 03)', () => {
  const dataDir = '/tmp/hola-mcp-runtime-wiring-unused';
  const build = (env: Record<string, string>) => createMcpRuntime({ dataDir, docker: new MockDockerService(), env: env as NodeJS.ProcessEnv });

  test('provider off (the default): neither the gateway nor the ledger is built, and the runtime reports not-built', () => {
    const rt = build({});
    expect(rt.gateway).toBeUndefined();
    expect(rt.targetLedger).toBeUndefined();
    expect(rt.status().gateway).toEqual({ built: false, reason: 'not-built' });
  });

  test('a value other than true leaves it off', () => {
    expect(build({ HOLA_MCP_ENABLED: 'yes' }).gateway).toBeUndefined();
  });

  test('provider on: the gateway slot is built and reports starting; the ledger exists but refuses consents until it is read', () => {
    const rt = build({ HOLA_MCP_ENABLED: 'true' });
    expect(rt.gateway).toBeDefined();
    expect(rt.status().gateway).toMatchObject({ built: true, status: { state: 'starting', appliedGeneration: 0, limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120 } } });
    expect(rt.targetLedger?.available).toBe(false);
  });

  test('settings reach the gateway limits', () => {
    const rt = build({ HOLA_MCP_ENABLED: 'true', HOLA_MCP_RATE_LIMIT_PER_MINUTE: '60', HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS: '30' });
    expect(rt.status().gateway).toMatchObject({ built: true, status: { limits: { rateLimitPerMinute: 60, responseIdleTimeoutSeconds: 30 } } });
  });
});
