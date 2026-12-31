/**
 * An isolation-migration restart cut short by the next server switch.
 *
 * Switching `HOLA_APP_NETWORK_ISOLATION` restarts the server, and the new
 * server queues one restart per app on the wrong side of the mode. Switching
 * again before those restarts have finished (the qualification's
 * legacy -> enforce round trip does it within seconds) cuts short the ones in
 * flight. An app whose shutdown is slow (a server that drains for 25 s, an init
 * service to re-run) is the one caught mid-recreate: the daemon finishes the
 * stop, and nothing starts the replacement.
 *
 * Startup reconciliation then settles it `error` (#849: nobody stopped it).
 * That is the right reading for an operator's restart, which the operator
 * re-runs. But this restart was the platform's own, queued to apply the mode,
 * and the switch that cut it short was the platform's too: it must be queued
 * again, under the mode now in force, or the app stays down after a switch
 * that only meant to move it, with nothing left to restart it (the next boot's
 * migration pass moves only apps it finds on the wrong network, and boot heal
 * only apps recorded running).
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ComposeHealthContainer } from '../../services/core/docker';
import {
  ControlledDocker,
  deferred,
  installApp,
  makeLifecycleSystem,
  waitForJob,
  waitUntil,
  type LifecycleSystem,
} from './harness';

const versions = { '1.0.0': {} };

/** The app's server and its one-shot init, as a two-service catalog app runs them. */
const running = (id = 'c0ffee000001'): ComposeHealthContainer[] => [
  { name: 'server', id, state: 'running', status: 'Up 5 minutes' },
  { name: 'server-init', id: 'c0ffee0000ff', state: 'exited', status: 'Exited (0) 5 minutes ago', exitCode: 0 },
];
/** The server drained and exited when the daemon finished the stop; its replacement was never started. */
const drained = (): ComposeHealthContainer[] => [
  { name: 'server', id: 'c0ffee000001', state: 'exited', status: 'Exited (0) 1 second ago', exitCode: 0 },
  { name: 'server-init', id: 'c0ffee0000ff', state: 'exited', status: 'Exited (0) 5 minutes ago', exitCode: 0 },
];

const noHeal = (fn: () => void, ms: number) => {
  void fn;
  void ms;
  const t = setTimeout(() => {}, 1 << 30);
  clearTimeout(t);
  return t;
};

async function withIsolation<T>(mode: 'legacy' | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.HOLA_APP_NETWORK_ISOLATION;
  if (mode === undefined) delete process.env.HOLA_APP_NETWORK_ISOLATION;
  else process.env.HOLA_APP_NETWORK_ISOLATION = mode;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.HOLA_APP_NETWORK_ISOLATION;
    else process.env.HOLA_APP_NETWORK_ISOLATION = prev;
  }
}

describe('an isolation-migration restart cut short by the next switch', () => {
  let dataRoot: string;
  let upGate: ReturnType<typeof deferred<void>>;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-interrupted-migration-'));
    upGate = deferred();
  });
  afterEach(async () => {
    upGate.resolve();
    await rm(dataRoot, { recursive: true, force: true });
  });

  /**
   * Install under `installMode`, then boot a server under `switchMode` whose
   * migration pass queues the restart that moves the app; that server dies
   * inside the restart's `compose up`. Returns the deployment and that job.
   */
  async function migrationCutShort(
    installMode: 'legacy' | undefined,
    switchMode: 'legacy' | undefined,
    onHolaAtSwitch: boolean,
  ): Promise<{ deploymentId: string; jobId: string }> {
    const deploymentId = await withIsolation(installMode, async () => {
      const sys = makeLifecycleSystem(dataRoot, { versions });
      const { deploymentId: id } = await installApp(sys, '1.0.0');
      return id;
    });
    return withIsolation(switchMode, async () => {
      const docker = new ControlledDocker();
      const project = `hola-${deploymentId}`;
      docker.healthByProject.set(project, running());
      docker.existingNetworks.set(
        'hola',
        onHolaAtSwitch
          ? [{ id: 'c0ffee000001', name: `${project}-server-1`, project, service: 'server', state: 'running' }]
          : [],
      );
      let parked = false;
      docker.composeUp = async () => {
        parked = true;
        await upGate.promise;
        return { success: false, output: 'the old server is gone' };
      };
      const a = makeLifecycleSystem(dataRoot, { versions, docker });
      a.deployments.bootHealScheduler = noHeal;
      await a.deployments.warmUp();
      await a.deployments.networkIsolationStarted();
      await waitUntil(() => parked);
      const [job] = await a.jobs.listJobs({ deploymentId, status: 'running' });
      expect(job).toBeDefined();
      return { deploymentId, jobId: job!.id };
    });
  }

  /** The next server, booted while Docker is still stopping the app's server. */
  function nextServer(deploymentId: string, ups: { n: number }) {
    const docker = new ControlledDocker();
    const project = `hola-${deploymentId}`;
    docker.healthByProject.set(project, running());
    docker.existingNetworks.set('hola', []);
    docker.stoppingByProject.set(project, [
      { id: 'c0ffee000001aaaa', service: 'server', signalledAt: Date.now(), graceMs: 40_000 },
    ]);
    // An `up` the new server runs starts the app again.
    docker.composeUp = async (...args) => {
      ups.n++;
      docker.healthByProject.set(project, running('c0ffee000002'));
      return ControlledDocker.prototype.composeUp.apply(docker, args);
    };
    const next = makeLifecycleSystem(dataRoot, { versions, docker });
    next.deployments.bootHealScheduler = noHeal;
    const stopDone = deferred<void>();
    const sleeps: number[] = [];
    next.deployments.stopSettleSleep = async (ms) => {
      sleeps.push(ms);
      await stopDone.promise;
    };
    const finishStop = () => {
      docker.healthByProject.set(project, drained());
      stopDone.resolve();
    };
    return { next, sleeps, finishStop };
  }

  async function newJobs(on: LifecycleSystem, deploymentId: string, before: Set<string>) {
    return (await on.jobs.listJobs({ deploymentId })).filter((j) => !before.has(j.id));
  }

  it.each([
    ['legacy -> enforce', undefined, 'legacy', undefined, false],
    ['enforce -> legacy', 'legacy', undefined, 'legacy', true],
  ] as const)(
    '%s: the restart is queued again and brings the app up',
    async (_name, installMode, switchMode, bootMode, onHola) => {
      const { deploymentId, jobId } = await migrationCutShort(installMode, switchMode, onHola);
      await withIsolation(bootMode, async () => {
        const ups = { n: 0 };
        const { next, sleeps, finishStop } = nextServer(deploymentId, ups);
        await next.deployments.warmUp();
        await waitUntil(() => sleeps.length > 0);
        await next.deployments.networkIsolationStarted();
        const before = new Set((await next.jobs.listJobs({ deploymentId })).map((j) => j.id));
        expect(before.has(jobId)).toBe(true);
        expect((await next.jobs.getJob(jobId))?.status).toBe('failed');

        finishStop();
        await waitUntil(async () => (await newJobs(next, deploymentId, before)).length > 0, 3000);
        const queued = await newJobs(next, deploymentId, before);
        expect(queued).toHaveLength(1);
        expect(queued[0]!.type).toBe('start');
        const done = await waitForJob(next.jobs, queued[0]!.id);
        expect(done.error ?? '').toBe('');
        expect(done.status).toBe('completed');
        expect(ups.n).toBeGreaterThan(0);
        expect((await next.deployments.getDeployment(deploymentId)).status).toBe('running');
        const log = next.logging.recentLogs({ kind: 'deployment', id: deploymentId }).map((l) => l.message);
        expect(log.some((m) => m.includes('restart job the server restart cut short'))).toBe(true);
        expect(
          log.some((m) =>
            m.includes('The isolation migration restart the server restart interrupted left the app down'),
          ),
        ).toBe(true);
        expect(log).toContain('Starting deployment action: restart');
      });
    },
  );

  it("an operator's restart cut short is still left for the operator (#849)", async () => {
    const deploymentId = await withIsolation(undefined, async () => {
      const sys = makeLifecycleSystem(dataRoot, { versions });
      const { deploymentId: id } = await installApp(sys, '1.0.0');
      let parked = false;
      sys.docker.composeUp = async () => {
        parked = true;
        await upGate.promise;
        return { success: false, output: 'the old server is gone' };
      };
      await sys.deployments.executeAction(id, { action: 'restart' });
      await waitUntil(() => parked);
      return id;
    });
    await withIsolation(undefined, async () => {
      const ups = { n: 0 };
      const { next, sleeps, finishStop } = nextServer(deploymentId, ups);
      await next.deployments.warmUp();
      await waitUntil(() => sleeps.length > 0);
      await next.deployments.networkIsolationStarted();
      const before = new Set((await next.jobs.listJobs({ deploymentId })).map((j) => j.id));
      finishStop();
      await waitUntil(async () => (await next.deployments.getDeployment(deploymentId)).status !== 'installing');
      await new Promise((r) => setTimeout(r, 100));
      expect((await next.deployments.getDeployment(deploymentId)).status).toBe('error');
      expect(await newJobs(next, deploymentId, before)).toEqual([]);
      expect(ups.n).toBe(0);
    });
  });
});
