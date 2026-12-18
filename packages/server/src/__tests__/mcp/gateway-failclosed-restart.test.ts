/**
 * A gateway that Hola stopped for safety is remembered across a Hola restart (#745; the owner decision
 * of 2026-12-18 on option (a); contracts/gateway-config.md § Apply protocol step 8). Docker, the admin
 * socket, the files and the adapter store are Mocks; the same behaviour on the real gateway is proven by
 * `mcp-gateway.it.ts`.
 *
 * A "restart" is a second `World.build()`: a new service over the same files, Docker and adapter store.
 */
import { describe, test, expect, beforeEach } from 'bun:test';

import type { RealMcpGatewayService } from '../../services/core/mcp/gateway';
import { GATEWAY, T1, T2, World, target } from './gateway-world';

let w: World;
beforeEach(() => {
  w = new World();
});

const stopOps = () => w.docker.containerOps.filter((o) => o.op === 'stop').length;
const startOps = () => w.docker.containerOps.filter((o) => o.op === 'start').length;

/**
 * Drive the first process into the fail-closed stop: a narrowing whose barrier cannot be written and
 * whose configuration is never confirmed. The process is left stopped, as a crash would leave it.
 */
async function stopForSafety(): Promise<RealMcpGatewayService> {
  w.targets = [target(T1), target(T2)];
  w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }, { targetId: T2, tools: { kind: 'all' } }] }];
  const gw = w.build();
  await gw.beginBoot();
  await gw.start();
  w.targets = [target(T1)];
  w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];
  w.store.failNext = new Error('disk full');
  w.confirm = false;
  w.onSleep = () => {
    if (stopOps() > 0) gw.stop();
  };
  gw.requestApply('attachment');
  await gw.whenSettled();
  w.onSleep = undefined;
  expect(w.docker.stoppedContainers.has(GATEWAY)).toBe(true);
  return gw;
}

/** The second process: bars every profile, then makes its first apply. */
async function restart(onSleep?: (delay: number, n: number) => void): Promise<RealMcpGatewayService> {
  w.onSleep = onSleep;
  const gw = w.build();
  await gw.beginBoot();
  await gw.start();
  await gw.whenSettled();
  return gw;
}

describe('the stop is recorded before it is attempted', () => {
  test('gateway-state.json carries the record when the container is stopped, and the record is written first', async () => {
    let atStop: unknown;
    const original = w.docker.stopContainer.bind(w.docker);
    w.docker.stopContainer = async (container) => {
      atStop = w.state?.stoppedForSafety;
      return original(container);
    };
    await stopForSafety();
    expect(atStop).toMatchObject({ generation: 2 });
    expect(typeof (atStop as { at: unknown }).at).toBe('string');
    expect(Number.isNaN(Date.parse((atStop as { at: string }).at))).toBe(false);
    expect(w.state).toMatchObject({ version: 1, desiredGeneration: 2, stoppedForSafety: { generation: 2 } });
    expect(w.log.indexOf('stop')).toBeGreaterThan(-1);
    // The write that carries the record lands before the stop in the order of events.
    const recordWriteAt = w.log.findIndex((e, i) => e === 'state' && w.stateWrites[w.log.slice(0, i + 1).filter((x) => x === 'state').length - 1]?.stoppedForSafety !== undefined);
    expect(recordWriteAt).toBeGreaterThan(-1);
    expect(recordWriteAt).toBeLessThan(w.log.indexOf('stop'));
  });

  test('the record is written atomically through the private file store (0600), like the rest of the state', async () => {
    await stopForSafety();
    expect(w.state).toHaveProperty('stoppedForSafety');
    expect(w.stateWrites.some((s) => s.stoppedForSafety !== undefined)).toBe(true);
    expect(w.files.files.get('/data/config/mcp/gateway-state.json')!.mode).toBe(0o600);
  });

  test('a record that cannot be written does not keep the gateway running: it is still stopped', async () => {
    w.targets = [target(T1), target(T2)];
    w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }, { targetId: T2, tools: { kind: 'all' } }] }];
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    w.files.failWrites = (path) => path.endsWith('gateway-state.json');
    w.targets = [target(T1)];
    w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];
    w.store.failNext = new Error('disk full');
    w.confirm = false;
    w.onSleep = () => {
      if (stopOps() > 0) gw.stop();
    };
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(w.docker.stoppedContainers.has(GATEWAY)).toBe(true);
    expect(gw.status()).toMatchObject({ state: 'degraded', reason: 'stopped-fail-closed' });
  });
});

describe('a restart that finds the record', () => {
  test('starts the gateway, confirms, and clears the record only after the confirmation', async () => {
    await stopForSafety();
    w.confirm = true;
    const writesBefore = w.stateWrites.length;
    let atStart: unknown;
    const original = w.docker.startContainer.bind(w.docker);
    w.docker.startContainer = async (container) => {
      atStart = w.state?.stoppedForSafety;
      return original(container);
    };
    const gw = await restart();
    expect(startOps()).toBe(1);
    expect(w.docker.stoppedContainers.has(GATEWAY)).toBe(false);
    // Still on disk when the container is started: a crash right there is recovered again.
    expect(atStart).toMatchObject({ generation: 2 });
    expect(gw.status().state).toBe('healthy');
    expect(w.state).not.toHaveProperty('stoppedForSafety');
    // Exactly one write after the restart began, and it is the one that clears the record, after the bars were lowered.
    expect(w.stateWrites.length - writesBefore).toBe(1);
    expect(w.log.lastIndexOf('lowerBarrier(3)')).toBeGreaterThan(w.log.lastIndexOf('start'));
    expect(w.log.lastIndexOf('state')).toBeGreaterThan(w.log.lastIndexOf('lowerBarrier(3)'));
  });

  test('keeps the boot bar in force until the confirmation, and applies the current desired configuration', async () => {
    await stopForSafety();
    w.confirm = true;
    w.targets = [target(T1), target(T2)];
    w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }, { targetId: T2, tools: { kind: 'all' } }] }];
    w.log.length = 0;
    let barredAtStart: string[] | undefined;
    const original = w.docker.startContainer.bind(w.docker);
    w.docker.startContainer = async (container) => {
      barredAtStart = w.store.current().barred.map((b) => b.profile);
      return original(container);
    };
    const gw = await restart();
    expect(barredAtStart).toContain('p1');
    expect(w.log[0]).toBe('barAll(3)');
    expect(w.log.indexOf('start')).toBeGreaterThan(w.log.indexOf('validate'));
    expect(w.log.indexOf('start')).toBeGreaterThan(w.log.indexOf('rename'));
    expect(w.log.indexOf('start')).toBeLessThan(w.log.indexOf('lowerBarrier(3)'));
    expect(w.config!.content).toContain(T2);
    expect(gw.status().state).toBe('healthy');
    expect(w.store.current().barred).toEqual([]);
  });

  test('reports stopped-fail-closed from the first moment, before anything is retried', async () => {
    await stopForSafety();
    const gw = w.build();
    await gw.beginBoot();
    expect(gw.status()).toMatchObject({ state: 'degraded', reason: 'stopped-fail-closed' });
  });

  test('when the recovery cannot be confirmed the gateway stays stopped, the record stays, and the bars stay up', async () => {
    await stopForSafety();
    const opsBefore = w.docker.containerOps.length;
    w.log.length = 0;
    w.confirm = false;
    const gw = await restart((delay) => {
      if (delay === 1000) void w.gateway.stop();
    });
    const ops = w.docker.containerOps.slice(opsBefore).map((o) => o.op);
    // Started to be confirmed, then stopped again.
    expect(ops).toEqual(['start', 'stop']);
    expect(w.docker.stoppedContainers.has(GATEWAY)).toBe(true);
    expect(w.state).toMatchObject({ stoppedForSafety: { generation: 2 } });
    expect(gw.status()).toMatchObject({ state: 'degraded', reason: 'stopped-fail-closed' });
    expect(w.log.some((e) => e.startsWith('lowerBarrier'))).toBe(false);
    expect(w.store.current().barred.length).toBeGreaterThan(0);
  });

  test('a start that fails leaves the record and the status in place, and the retry starts it', async () => {
    await stopForSafety();
    w.confirm = true;
    let failing = true;
    w.docker.failContainerOp = (op) => op === 'start' && failing;
    let between: { record: unknown; status: unknown; confirmed: boolean } | undefined;
    w.log.length = 0;
    const gw = await restart((delay) => {
      if (delay !== 1000) return;
      // After the failed start, before the retry: the record and the status are still those of the stop.
      between = { record: w.state?.stoppedForSafety, status: w.gateway.status(), confirmed: w.log.some((e) => e.startsWith('lowerBarrier')) };
      failing = false;
    });
    expect(between?.record).toMatchObject({ generation: 2 });
    expect(between?.status).toMatchObject({ state: 'degraded', reason: 'stopped-fail-closed' });
    expect(between?.confirmed).toBe(false);
    expect(w.state).not.toHaveProperty('stoppedForSafety');
    expect(startOps()).toBe(2);
    expect(gw.status().state).toBe('healthy');
  });

  test('a record whose stop never took effect (the container is running) recovers by confirming, and clears the record', async () => {
    w.targets = [target(T1), target(T2)];
    w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }, { targetId: T2, tools: { kind: 'all' } }] }];
    const first = w.build();
    await first.beginBoot();
    await first.start();
    first.stop();
    // The process died between the record and the stop: the record is there, the container still runs.
    w.files.files.set('/data/config/mcp/gateway-state.json', {
      content: JSON.stringify({ version: 1, desiredGeneration: 1, appliedGeneration: 1, appliedHash: `sha256:${'0'.repeat(64)}`, stoppedForSafety: { at: '2026-12-18T00:00:00.000Z', generation: 1 } }),
      gid: undefined,
      mode: 0o600,
    });
    const gw = await restart();
    expect(w.docker.stoppedContainers.has(GATEWAY)).toBe(false);
    expect(gw.status().state).toBe('healthy');
    expect(w.state).not.toHaveProperty('stoppedForSafety');
  });

  test('a record that is not shaped like one is ignored, so nothing is started on its word', async () => {
    const first = w.build();
    await first.beginBoot();
    await first.start();
    first.stop();
    w.docker.stoppedContainers.add(GATEWAY);
    w.files.files.set('/data/config/mcp/gateway-state.json', {
      content: JSON.stringify({ version: 1, desiredGeneration: 1, appliedGeneration: 1, stoppedForSafety: true }),
      gid: undefined,
      mode: 0o600,
    });
    w.confirm = false;
    await restart((delay) => {
      if (delay === 1000) w.gateway.stop();
    });
    expect(startOps()).toBe(0);
  });
});

describe('a gateway an operator stopped is never started', () => {
  const operatorStops = async (): Promise<void> => {
    const first = w.build();
    await first.beginBoot();
    await first.start();
    first.stop();
    expect(w.state).not.toHaveProperty('stoppedForSafety');
    w.docker.stoppedContainers.add(GATEWAY);
    w.docker.containerOps.length = 0;
    w.confirm = false;
  };

  test('a stopped container with no record stays stopped, and the status says it was not stopped by Hola', async () => {
    await operatorStops();
    const gw = await restart((delay) => {
      if (delay === 1000) void w.gateway.stop();
    });
    expect(w.docker.containerOps).toEqual([]);
    expect(w.docker.stoppedContainers.has(GATEWAY)).toBe(true);
    expect(w.state).not.toHaveProperty('stoppedForSafety');
    expect(gw.status()).toMatchObject({ state: 'degraded', reason: 'gateway-stopped' });
  });

  test('it keeps retrying without starting it, and recovers by itself when the operator starts it again', async () => {
    await operatorStops();
    const gw = await restart((delay) => {
      if (delay === 4000) {
        w.docker.stoppedContainers.delete(GATEWAY);
        w.confirm = true;
      }
    });
    expect(startOps()).toBe(0);
    expect(gw.status().state).toBe('healthy');
  });

  test('a running gateway that does not confirm is apply-unconfirmed, not stopped', async () => {
    const first = w.build();
    await first.beginBoot();
    await first.start();
    first.stop();
    w.confirm = false;
    const gw = await restart((delay) => {
      if (delay === 1000) void w.gateway.stop();
    });
    expect(gw.status()).toMatchObject({ state: 'degraded', reason: 'apply-unconfirmed' });
  });
});

describe('within one process lifetime', () => {
  test('a later validated candidate starts the gateway again, confirms, and clears the record just as a restart does', async () => {
    w.targets = [target(T1), target(T2)];
    w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }, { targetId: T2, tools: { kind: 'all' } }] }];
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    w.targets = [target(T1)];
    w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];
    w.store.failNext = new Error('disk full');
    w.confirm = false;
    w.onSleep = () => {
      if (stopOps() > 0) {
        w.onSleep = undefined;
        w.confirm = true;
      }
    };
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(w.docker.containerOps.map((o) => o.op)).toEqual(['stop', 'start']);
    expect(gw.status().state).toBe('healthy');
    expect(w.stateWrites.some((s) => s.stoppedForSafety !== undefined)).toBe(true);
    expect(w.state).not.toHaveProperty('stoppedForSafety');
  });
});

describe('review of #745: an operator stop is never adopted, and the record on disk follows memory', () => {
  /** A healthy gateway with two targets, whose container the operator then stops by hand. */
  const healthyThenOperatorStops = async (): Promise<RealMcpGatewayService> => {
    w.targets = [target(T1), target(T2)];
    w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }, { targetId: T2, tools: { kind: 'all' } }] }];
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    expect(gw.status().state).toBe('healthy');
    w.docker.stoppedContainers.add(GATEWAY);
    return gw;
  };

  test('a fail-closed stop of a container the operator already stopped writes no record, so nothing later starts it', async () => {
    const gw = await healthyThenOperatorStops();
    // A narrowing whose barrier cannot be written and that the stopped gateway cannot confirm.
    w.targets = [target(T1)];
    w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];
    w.store.failNext = new Error('disk full');
    w.confirm = false;
    w.onSleep = (delay) => {
      if (delay === 1000) void gw.stop();
    };
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(w.stateWrites.some((s) => s.stoppedForSafety !== undefined)).toBe(false);
    expect(w.state).not.toHaveProperty('stoppedForSafety');
    expect(gw.status()).toMatchObject({ state: 'degraded', reason: 'gateway-stopped' });
    // A restart whose candidate validates and would confirm still leaves the operator's stop alone.
    w.confirm = true;
    w.docker.containerOps.length = 0;
    await restart((delay) => {
      if (delay === 1000) void w.gateway.stop();
    });
    expect(startOps()).toBe(0);
    expect(w.docker.stoppedContainers.has(GATEWAY)).toBe(true);
  });

  test('the same holds when the narrowing fails validation: the operator stop is not adopted', async () => {
    const gw = await healthyThenOperatorStops();
    w.targets = [target(T1)];
    w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];
    w.docker.ephemeralResult = { exitCode: 1, lastLine: 'error: rejected' };
    w.store.failNext = new Error('disk full');
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(w.state).not.toHaveProperty('stoppedForSafety');
    w.docker.ephemeralResult = { exitCode: 0, lastLine: 'Configuration is valid!' };
    w.confirm = false;
    w.onSleep = (delay) => {
      if (delay === 1000) void gw.stop();
    };
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(startOps()).toBe(0);
    expect(w.docker.stoppedContainers.has(GATEWAY)).toBe(true);
  });

  test('a running gateway with no record is still stopped for safety and recorded (the check does not weaken the fail-closed stop)', async () => {
    let runState: unknown;
    const original = w.docker.stopContainer.bind(w.docker);
    w.docker.stopContainer = async (container) => {
      runState = await w.docker.containerRunState(container);
      return original(container);
    };
    await stopForSafety();
    expect(runState).toBe('running');
    expect(w.state).toMatchObject({ stoppedForSafety: { generation: 2 } });
  });

  test('when Docker cannot say whether the container runs, the stop still happens and is recorded', async () => {
    w.docker.containerRunState = async () => {
      throw new Error('Cannot connect to the Docker daemon');
    };
    await stopForSafety();
    expect(stopOps()).toBe(1);
    expect(w.state).toMatchObject({ stoppedForSafety: { generation: 2 } });
  });

  test('an operator stop of a healthy gateway with nothing to apply is reported gateway-stopped, never started, and clears when it runs again', async () => {
    const gw = await healthyThenOperatorStops();
    gw.requestApply('periodic');
    await gw.whenSettled();
    expect(gw.status()).toMatchObject({ state: 'degraded', reason: 'gateway-stopped' });
    expect(w.docker.containerOps).toEqual([]);
    w.docker.stoppedContainers.delete(GATEWAY);
    gw.requestApply('periodic');
    await gw.whenSettled();
    expect(gw.status().state).toBe('healthy');
    expect(gw.status()).not.toHaveProperty('reason');
  });

  test('a confirmation whose clearing write fails does not leave the record on disk: it is written again', async () => {
    await stopForSafety();
    w.confirm = true;
    let failing = true;
    w.files.failWrites = (path) => failing && path.endsWith('gateway-state.json');
    const gw = await restart((delay) => {
      if (delay === 1000) failing = false;
    });
    expect(gw.status().state).toBe('healthy');
    expect(w.state).not.toHaveProperty('stoppedForSafety');
  });

  test('a record whose first write failed is written by a later pass once the disk accepts it', async () => {
    w.targets = [target(T1), target(T2)];
    w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }, { targetId: T2, tools: { kind: 'all' } }] }];
    const gw = w.build();
    await gw.beginBoot();
    await gw.start();
    // A narrowing that does not validate, with no barrier and no state file: stopped, but not recorded.
    w.targets = [target(T1)];
    w.profiles = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];
    w.docker.ephemeralResult = { exitCode: 1, lastLine: 'error: rejected' };
    w.store.failNext = new Error('disk full');
    w.files.failWrites = (path) => path.endsWith('gateway-state.json');
    gw.requestApply('attachment');
    await gw.whenSettled();
    expect(w.docker.stoppedContainers.has(GATEWAY)).toBe(true);
    expect(w.state).not.toHaveProperty('stoppedForSafety');
    // The disk recovers; the next pass (still not validating) records the stop so a restart can recover it.
    w.files.failWrites = undefined;
    gw.requestApply('periodic');
    await gw.whenSettled();
    expect(w.state).toMatchObject({ stoppedForSafety: { generation: 2 } });
    expect(startOps()).toBe(0);
  });

  test.each([
    ['an `at` that is not a time', { at: 'not a time', generation: 1 }],
    ['a negative generation', { at: '2026-12-18T00:00:00.000Z', generation: -1 }],
    ['an unsafe generation', { at: '2026-12-18T00:00:00.000Z', generation: 2 ** 60 }],
  ])('a record with %s is ignored, so nothing is started on its word', async (_label, record) => {
    const first = w.build();
    await first.beginBoot();
    await first.start();
    first.stop();
    w.docker.stoppedContainers.add(GATEWAY);
    w.files.files.set('/data/config/mcp/gateway-state.json', {
      content: JSON.stringify({ version: 1, desiredGeneration: 1, appliedGeneration: 1, stoppedForSafety: record }),
      gid: undefined,
      mode: 0o600,
    });
    w.confirm = false;
    await restart((delay) => {
      if (delay === 1000) w.gateway.stop();
    });
    expect(startOps()).toBe(0);
  });
});
