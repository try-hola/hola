/**
 * System status probes are cached and the SSE subscribers share one loop
 * (#892). Every probe is stubbed, so "no spawn" is observed directly: `exec`
 * is the only way the service starts a process other than the Docker check.
 */
import { afterEach, beforeAll, afterAll, describe, expect, jest, test } from 'bun:test';

import type { SystemStatus } from '@hola/shared';
import {
  RealSystemMonitoringService,
  SYSTEM_PROBE_TTL_MS,
  type SystemProbes,
} from '../../services/core/system-monitoring';
import { featureFlags } from '../../config/features';
import { getServices } from '../../services/simple-factory';
import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';

const MEMINFO = [
  'MemTotal:       16384000 kB',
  'MemFree:         4096000 kB',
  'Buffers:          512000 kB',
  'Cached:          1536000 kB',
  '',
].join('\n');

/** Let the stubbed (already-resolved) probes' promise chains run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function stubbedService(overrides: Partial<SystemProbes> = {}) {
  let clock = 1_000_000;
  const calls = { exec: [] as string[], readFile: 0, statfs: 0, dockerInfo: 0 };
  const probes: SystemProbes = {
    exec: async (command) => {
      calls.exec.push(command);
      if (command === 'oras version') return { stdout: 'Version: 1.2.0\noras 1.2.0\n' };
      if (command === 'docker compose version --short') return { stdout: '2.40.1\n' };
      throw new Error(`unexpected command: ${command}`);
    },
    readFile: async () => {
      calls.readFile++;
      return MEMINFO;
    },
    statfs: async () => {
      calls.statfs++;
      return { blocks: 1000, bfree: 400, bavail: 300, bsize: 4096 };
    },
    dockerInfo: async () => {
      calls.dockerInfo++;
      return { available: true, version: '28.0.0', serverVersion: '28.0.1' };
    },
    fetch: async () => ({ status: 200 }),
    now: () => clock,
    ...overrides,
  };
  const service = new RealSystemMonitoringService('/data', { probes });
  return {
    service,
    calls,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('probe caching', () => {
  test('a cache hit runs no probe at all', async () => {
    const { service, calls } = stubbedService();
    const first = await service.getSystemStatus();
    expect(calls.readFile).toBe(1);
    expect(calls.statfs).toBe(1);
    expect(calls.dockerInfo).toBe(1);
    expect([...calls.exec].sort()).toEqual(['docker compose version --short', 'oras version']);

    const second = await service.getSystemStatus();
    expect(second).toEqual(first);
    expect(calls.exec).toHaveLength(2);
    expect(calls.readFile).toBe(1);
    expect(calls.statfs).toBe(1);
    expect(calls.dockerInfo).toBe(1);
  });

  test('reads disk and memory without a shell, as df and /proc/meminfo would report them', async () => {
    const { service, calls } = stubbedService();
    const status = await service.getSystemStatus();
    expect(status.disk).toEqual({ totalBytes: 1000 * 4096, freeBytes: 300 * 4096 });
    expect(await service.getDiskUsage()).toEqual({
      totalBytes: 1000 * 4096,
      usedBytes: 600 * 4096,
      freeBytes: 300 * 4096,
      percentUsed: 60,
    });
    expect(await service.getMemoryUsage()).toEqual({
      totalBytes: 16384000 * 1024,
      freeBytes: 4096000 * 1024,
      buffersCacheBytes: 2048000 * 1024,
      usedBytes: (16384000 - 4096000 - 2048000) * 1024,
      percentUsed: 63,
    });
    expect(calls.exec.some((c) => c.startsWith('df') || c.startsWith('cat'))).toBe(false);
  });

  test('disk, memory and Docker are read again after the TTL; versions are not', async () => {
    const { service, calls, advance } = stubbedService();
    await service.getSystemStatus();
    advance(SYSTEM_PROBE_TTL_MS - 1);
    await service.getSystemStatus();
    expect(calls.statfs).toBe(1);

    advance(2);
    await service.getSystemStatus();
    expect(calls.statfs).toBe(2);
    expect(calls.readFile).toBe(2);
    expect(calls.dockerInfo).toBe(2);
    expect(calls.exec).toHaveLength(2);

    advance(24 * 60 * 60 * 1000);
    await service.getSystemStatus();
    expect(calls.exec).toHaveLength(2);
  });

  test('a version that could not be read is retried after the TTL, and kept once found', async () => {
    let orasInstalled = false;
    const execCalls: string[] = [];
    const { service, advance } = stubbedService({
      exec: async (command) => {
        execCalls.push(command);
        if (command === 'oras version' && orasInstalled) return { stdout: 'oras 1.2.0\n' };
        if (command === 'docker compose version --short') return { stdout: '2.40.1\n' };
        throw new Error('not found');
      },
    });
    expect((await service.getSystemStatus()).oras).toEqual({ ok: false, version: undefined });
    orasInstalled = true;
    expect((await service.getSystemStatus()).oras?.ok).toBe(false);
    advance(SYSTEM_PROBE_TTL_MS + 1);
    expect((await service.getSystemStatus()).oras).toEqual({ ok: true, version: '1.2.0' });
    const orasCalls = () => execCalls.filter((c) => c === 'oras version').length;
    expect(orasCalls()).toBe(2);
    advance(SYSTEM_PROBE_TTL_MS + 1);
    await service.getSystemStatus();
    expect(orasCalls()).toBe(2);
  });

  test('concurrent calls share one probe', async () => {
    const { service, calls } = stubbedService();
    await Promise.all(Array.from({ length: 20 }, () => service.getSystemStatus()));
    expect(calls.exec).toHaveLength(2);
    expect(calls.statfs).toBe(1);
    expect(calls.readFile).toBe(1);
    expect(calls.dockerInfo).toBe(1);
  });
});

describe('shared monitoring loop', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test('N subscribers share one loop, which stops when the last leaves', async () => {
    jest.useFakeTimers();
    const realSetInterval = globalThis.setInterval;
    let intervalsStarted = 0;
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      intervalsStarted++;
      return realSetInterval(...args);
    }) as typeof setInterval;
    try {
      const { service, calls, advance } = stubbedService();
      const received: number[] = [0, 0, 0, 0, 0];
      const subs = received.map((_, i) => service.startMonitoring(() => received[i]++, 5_000));
      expect(intervalsStarted).toBe(1);
      expect(service.monitoringLoopCount()).toBe(1);

      // Each subscriber gets its immediate reading, from one probe run.
      await flush();
      expect(received).toEqual([1, 1, 1, 1, 1]);
      expect(calls.statfs).toBe(1);

      // One tick: one reading, delivered to all five.
      advance(SYSTEM_PROBE_TTL_MS + 1);
      jest.advanceTimersByTime(5_000);
      await flush();
      expect(received).toEqual([2, 2, 2, 2, 2]);
      expect(calls.statfs).toBe(2);

      subs.slice(0, 4).forEach((s) => s.stop());
      expect(service.monitoringLoopCount()).toBe(1);
      subs[3].stop(); // stopping twice is harmless
      subs[4].stop();
      expect(service.monitoringLoopCount()).toBe(0);

      jest.advanceTimersByTime(60_000);
      await flush();
      expect(received).toEqual([2, 2, 2, 2, 2]);

      // A new subscriber starts a new loop.
      const again = service.startMonitoring(() => {}, 5_000);
      expect(intervalsStarted).toBe(2);
      again.stop();
      expect(service.monitoringLoopCount()).toBe(0);
    } finally {
      globalThis.setInterval = realSetInterval;
    }
  });

  test('a failing subscriber does not stop the others', async () => {
    jest.useFakeTimers();
    const { service, advance } = stubbedService();
    const statuses: SystemStatus[] = [];
    const bad = service.startMonitoring(() => {
      throw new Error('subscriber failed');
    }, 5_000);
    const good = service.startMonitoring((s) => statuses.push(s), 5_000);
    await flush();
    advance(SYSTEM_PROBE_TTL_MS + 1);
    jest.advanceTimersByTime(5_000);
    await flush();
    expect(statuses).toHaveLength(2);
    bad.stop();
    good.stop();
  });
});

describe('GET /api/system/status', () => {
  const prevUseAuth = featureFlags.useAuth;
  beforeAll(async () => {
    await setupTestServer();
  });
  afterEach(() => {
    featureFlags.useAuth = prevUseAuth;
  });
  afterAll(async () => {
    await teardownTestServer();
  });

  test('answers a caller that is not signed in with reachability only, running no probe', async () => {
    featureFlags.useAuth = true;
    const monitoring = getServices().systemMonitoring;
    const original = monitoring.getSystemStatus;
    // The test graph's auth accepts any token; make this one invalid.
    const auth = getServices().auth as unknown as Record<string, unknown>;
    const authenticate = auth.authenticate;
    auth.authenticate = async () => ({ success: false, error: 'invalid' });
    let probed = 0;
    monitoring.getSystemStatus = async () => {
      probed++;
      return original.call(monitoring);
    };
    try {
      const res = await fetch(`${TEST_BASE_URL}/api/system/status`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });

      const bad = await fetch(`${TEST_BASE_URL}/api/system/status`, {
        headers: { authorization: 'Bearer not-a-valid-token' },
      });
      expect(bad.status).toBe(200);
      expect(await bad.json()).toEqual({ ok: true });
      expect(probed).toBe(0);
    } finally {
      monitoring.getSystemStatus = original;
      auth.authenticate = authenticate;
    }
  });

  test('answers a signed-in caller with the full status', async () => {
    featureFlags.useAuth = true;
    const auth = getServices().auth as unknown as Record<string, unknown>;
    const original = auth.authenticate;
    auth.authenticate = async () => ({
      success: true,
      principal: { id: 'admin', type: 'user', name: 'Admin', roles: ['admin'], capabilities: ['*'] },
    });
    try {
      const res = await fetch(`${TEST_BASE_URL}/api/system/status`, { headers: { authorization: 'Bearer admin-key' } });
      expect(res.status).toBe(200);
      const body = (await res.json()) as SystemStatus;
      expect(body.docker).toBeDefined();
      expect(body.disk).toBeDefined();
      expect(body.version).toBeDefined();
    } finally {
      auth.authenticate = original;
    }
  });

  test('a contract token gets reachability only', async () => {
    featureFlags.useAuth = true;
    const auth = getServices().auth as unknown as Record<string, unknown>;
    const original = auth.authenticate;
    auth.authenticate = async () => ({
      success: true,
      principal: { id: 'svc', type: 'service', name: 'Provider', roles: [], capabilities: ['contract:backup'] },
    });
    try {
      const res = await fetch(`${TEST_BASE_URL}/api/system/status`, { headers: { authorization: 'Bearer hct_x' } });
      expect(await res.json()).toEqual({ ok: true });
    } finally {
      auth.authenticate = original;
    }
  });

  test('with auth off, every caller gets the full status', async () => {
    featureFlags.useAuth = false;
    const body = (await (await fetch(`${TEST_BASE_URL}/api/system/status`)).json()) as SystemStatus;
    expect(body.docker).toBeDefined();
    expect(body.disk).toBeDefined();
  });
});
