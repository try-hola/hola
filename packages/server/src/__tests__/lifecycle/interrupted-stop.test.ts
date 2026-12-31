/**
 * A lifecycle job cut short by a server switch can leave a stop running (#849).
 *
 * `docker stop` is carried out by the daemon: when the server that asked for it
 * is replaced, the stop still runs to the end of the container's grace period
 * and then kills it. The new server used to settle such an app at once —
 * "containers are running, so the app is marked running" — and its next job
 * could finish `completed` before the container went down. Now:
 *  - startup reconciliation settles an interrupted deployment only once any
 *    stop still in progress has finished (bounded by the container's own
 *    grace period), and every lifecycle job of it waits for that too;
 *  - an interrupted start-like job that leaves no container running reads
 *    `error`, not `stopped`: nobody stopped the app;
 *  - a job that brings an app up is `completed` only if its containers run.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { decideReconciledStatus } from '../../services/core/startup-reconcile';
import { parseStopSignalEvents, type ComposeHealthContainer } from '../../services/core/docker';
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
const up = (id = 'c0ffee000001'): ComposeHealthContainer => ({
  name: 'fixture',
  id,
  state: 'running',
  status: 'Up 2 minutes',
});
const killed = (id = 'c0ffee000001'): ComposeHealthContainer => ({
  name: 'fixture',
  id,
  state: 'exited',
  status: 'Exited (137) 1 second ago',
  exitCode: 137,
});

describe('reading a stop in progress off the Docker event log (pure)', () => {
  const ev = (Action: string, id: string, timeNano: number, attrs: Record<string, string> = {}) =>
    JSON.stringify({ Type: 'container', Action, Actor: { ID: id, Attributes: attrs }, timeNano });

  it('a signal with no exit after it is a stop in progress, timed from its first signal', () => {
    const out = parseStopSignalEvents(
      [
        ev('start', 'a', 1e9),
        ev('kill', 'a', 5e9, { signal: '15', 'com.docker.compose.service': 'web' }),
        ev('kill', 'a', 6e9, { signal: '15' }),
        ev('kill', 'b', 7e9, { signal: '15', name: 'proj-db-1' }),
        ev('die', 'b', 8e9),
        ev('kill', 'c', 2e9, { signal: '15' }),
        ev('start', 'c', 3e9),
        'not json',
      ].join('\n'),
    );
    expect([...out.entries()]).toEqual([['a', { service: 'web', signalledAt: 5000 }]]);
  });
});

describe('an interrupted start-like job that leaves nothing running (pure)', () => {
  const record = { activeReleaseId: 'r1', isOwnRelease: () => true };

  it.each(['restart', 'start', 'deploy', 'rollback', 'profiles'])('%s -> error, not stopped', (interruptedAction) => {
    const d = decideReconciledStatus(
      'installing',
      { kind: 'containers', containers: [killed()] },
      { ...record, interruptedAction },
    );
    expect(d).toMatchObject({ status: 'error', lifecycleState: 'failed' });
    expect(d.reason).toContain(interruptedAction);
    expect(d.reason).toContain('Exited (137)');
  });

  it('an interrupted stop, or no job at all, still reads stopped', () => {
    for (const r of [{ ...record, interruptedAction: 'stop' }, record]) {
      expect(decideReconciledStatus('installing', { kind: 'containers', containers: [killed()] }, r)).toMatchObject({
        status: 'stopped',
        lifecycleState: 'stopped',
      });
    }
  });
});

describe('a server switch during a restart (#849)', () => {
  let dataRoot: string;
  let sys: LifecycleSystem;
  let upGate: ReturnType<typeof deferred<void>>;
  let parked: boolean;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-interrupted-stop-'));
    sys = makeLifecycleSystem(dataRoot, { versions });
    upGate = deferred();
    parked = false;
  });
  afterEach(async () => {
    upGate.resolve();
    await rm(dataRoot, { recursive: true, force: true });
  });

  /** Install, then start a restart that the "old server" never finishes: it dies inside `compose up`. */
  async function restartCutShort(): Promise<{ deploymentId: string; jobId: string }> {
    const { deploymentId } = await installApp(sys, '1.0.0');
    sys.docker.composeUp = async () => {
      parked = true;
      await upGate.promise;
      return { success: false, output: 'the old server is gone' };
    };
    const { jobId } = await sys.deployments.executeAction(deploymentId, { action: 'restart' });
    await waitUntil(() => parked);
    return { deploymentId, jobId: jobId! };
  }

  /** The new server, with Docker still stopping the app's only container. */
  function nextServer(deploymentId: string, opts: { failEventLog?: boolean } = {}) {
    const docker = new ControlledDocker();
    const project = `hola-${deploymentId}`;
    docker.healthByProject.set(project, [up()]);
    if (opts.failEventLog) docker.failStoppingQuery = true;
    else
      docker.stoppingByProject.set(project, [
        { id: 'c0ffee000001aaaa', service: 'fixture', signalledAt: Date.now(), graceMs: 30_000 },
      ]);
    const next = makeLifecycleSystem(dataRoot, { versions, docker });
    next.deployments.bootHealScheduler = (fn, ms) => {
      void fn;
      void ms;
      const t = setTimeout(() => {}, 1 << 30);
      clearTimeout(t);
      return t;
    };
    // The stop finishes when the test says so: Docker kills the container then.
    const stopDone = deferred<void>();
    const sleeps: number[] = [];
    next.deployments.stopSettleSleep = async (ms) => {
      sleeps.push(ms);
      await stopDone.promise;
    };
    const finishStop = () => {
      docker.healthByProject.set(project, [killed()]);
      stopDone.resolve();
    };
    return { next, docker, sleeps, finishStop };
  }

  async function persisted(on: LifecycleSystem, id: string): Promise<{ status: string; lifecycleState: string }> {
    return JSON.parse(await on.storage.readFileAsString(`deployments/${id}/metadata.json`));
  }

  it('reconciliation does not report running for a container that is still stopping; it settles once the stop ends', async () => {
    const { deploymentId, jobId } = await restartCutShort();
    const { next, docker, sleeps, finishStop } = nextServer(deploymentId);
    await next.deployments.warmUp();

    // The stop is still in progress: nothing is decided yet.
    await waitUntil(() => sleeps.length > 0);
    expect(docker.stoppingQueries[0]?.projectName).toBe(`hola-${deploymentId}`);
    expect((await persisted(next, deploymentId)).status).toBe('installing');
    expect((await next.deployments.getDeployment(deploymentId)).status).not.toBe('running');

    finishStop();
    await waitUntil(async () => (await persisted(next, deploymentId)).status !== 'installing');
    const record = await persisted(next, deploymentId);
    expect(record).toMatchObject({ status: 'error', lifecycleState: 'failed' });
    const log = next.logging.recentLogs({ kind: 'deployment', id: deploymentId }).map((l) => l.message);
    expect(
      log.some((m) => m.startsWith('Startup: the restart the server restart interrupted had started stopping fixture')),
    ).toBe(true);
    expect(
      log.some(
        (m) => m.startsWith('Startup reconciliation:') && m.includes('restart job the server restart cut short'),
      ),
    ).toBe(true);
    expect((await next.jobs.getJob(jobId))?.status).toBe('failed');
  });

  it('a job queued while the stop runs waits for it, and then really brings the app up', async () => {
    const { deploymentId } = await restartCutShort();
    const { next, docker, sleeps, finishStop } = nextServer(deploymentId);
    await next.deployments.warmUp();
    await waitUntil(() => sleeps.length > 0);

    const { jobId } = await next.deployments.executeAction(deploymentId, { action: 'start' });
    await new Promise((r) => setTimeout(r, 100));
    // Nothing touched the containers while Docker was still stopping one.
    expect(docker.composeCalls.filter((c) => c.command === 'up' || c.command === 'pull')).toEqual([]);

    // The stop ends with the container killed; the start then starts it again.
    finishStop();
    docker.composeUp = async (...args) => {
      docker.healthByProject.set(`hola-${deploymentId}`, [up('c0ffee000002')]);
      return ControlledDocker.prototype.composeUp.apply(docker, args);
    };
    const job = await waitForJob(next.jobs, jobId!);
    expect(job.status).toBe('completed');
    expect((await next.deployments.getDeployment(deploymentId)).status).toBe('running');
  });

  it('an unreadable event log is treated as a stop that may be in progress, not as none', async () => {
    const { deploymentId } = await restartCutShort();
    const { next, sleeps, finishStop } = nextServer(deploymentId, { failEventLog: true });
    await next.deployments.warmUp();
    await waitUntil(() => sleeps.length > 0);
    expect((await persisted(next, deploymentId)).status).toBe('installing');
    finishStop();
    await waitUntil(async () => (await persisted(next, deploymentId)).status !== 'installing');
    expect((await persisted(next, deploymentId)).status).toBe('error');
  });

  it('the wait is bounded: a container still running past its grace period is reported as it is', async () => {
    const { deploymentId } = await restartCutShort();
    const { next, docker } = nextServer(deploymentId);
    let now = Date.now();
    next.deployments.stopSettleNow = () => now;
    next.deployments.stopSettleSleep = async (ms) => {
      now += ms;
    };
    await next.deployments.warmUp();
    await waitUntil(async () => (await persisted(next, deploymentId)).status !== 'installing');
    expect((await persisted(next, deploymentId)).status).toBe('running');
    // It looked until the grace period (30 s) plus the margin had passed, and no longer.
    expect(now - docker.stoppingByProject.get(`hola-${deploymentId}`)![0].signalledAt).toBeGreaterThanOrEqual(35_000);
    expect(now - docker.stoppingByProject.get(`hola-${deploymentId}`)![0].signalledAt).toBeLessThan(37_000);
  });

  it('legacy: an app settled running after the stop still gets its restart that rejoins hola', async () => {
    const { deploymentId } = await restartCutShort();
    const prev = process.env.HOLA_APP_NETWORK_ISOLATION;
    process.env.HOLA_APP_NETWORK_ISOLATION = 'legacy';
    try {
      const { next, docker, sleeps } = nextServer(deploymentId);
      docker.existingNetworks.set('hola', []); // the app is on its own network only
      const stopDone = deferred<void>();
      next.deployments.stopSettleSleep = async (ms) => {
        sleeps.push(ms);
        await stopDone.promise;
      };
      await next.deployments.warmUp();
      await waitUntil(() => sleeps.length > 0);
      // The boot-time isolation pass ran while the stop was still in progress.
      await next.deployments.networkIsolationStarted();
      const jobsBefore = (await next.jobs.listJobs({ deploymentId })).length;
      // A `compose restart` the old server started: the daemon ends the stop and starts the container again.
      docker.healthByProject.set(`hola-${deploymentId}`, [up('c0ffee000002')]);
      stopDone.resolve();
      await waitUntil(async () => (await persisted(next, deploymentId)).status !== 'installing');
      // The restart that rejoins hola, queued once the status is known.
      await waitUntil(async () => (await next.jobs.listJobs({ deploymentId })).length === jobsBefore + 1);
    } finally {
      if (prev === undefined) delete process.env.HOLA_APP_NETWORK_ISOLATION;
      else process.env.HOLA_APP_NETWORK_ISOLATION = prev;
    }
  });

  it('with no stop in progress, reconciliation decides at once, as before', async () => {
    const { deploymentId } = await restartCutShort();
    const docker = new ControlledDocker();
    docker.healthByProject.set(`hola-${deploymentId}`, [up()]);
    const next = makeLifecycleSystem(dataRoot, { versions, docker });
    let slept = false;
    next.deployments.stopSettleSleep = async () => {
      slept = true;
    };
    await next.deployments.warmUp();
    expect((await persisted(next, deploymentId)).status).toBe('running');
    expect(slept).toBe(false);
  });
});

describe('a job that brings an app up is completed only if its containers run (#849)', () => {
  let dataRoot: string;
  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-up-postcondition-'));
  });
  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  it.each(['restart', 'start'] as const)(
    '%s: `up` succeeds but the container is stopped under it -> failed, error',
    async (action) => {
      const sys = makeLifecycleSystem(dataRoot, { versions });
      const { deploymentId } = await installApp(sys, '1.0.0');
      const project = `hola-${deploymentId}`;
      sys.docker.healthByProject.set(project, [up()]);
      // The in-flight stop lands right after `up` returns.
      sys.docker.composeUp = async (...args) => {
        const res = await ControlledDocker.prototype.composeUp.apply(sys.docker, args);
        sys.docker.healthByProject.set(project, [killed()]);
        return res;
      };
      const { jobId } = await sys.deployments.executeAction(deploymentId, { action });
      const job = await waitForJob(sys.jobs, jobId!);
      expect(job.status).toBe('failed');
      // A restart names the service that ran before it; a start has no "before".
      expect(job.error).toContain(
        action === 'restart' ? 'fixture is not running' : "none of the app's containers is running",
      );
      expect(job.error).toContain('Exited (137)');
      expect((await sys.deployments.getDeployment(deploymentId)).status).toBe('error');
    },
  );

  it('restart: a service that ran before and is down after fails the job, naming it', async () => {
    const sys = makeLifecycleSystem(dataRoot, { versions });
    const { deploymentId } = await installApp(sys, '1.0.0');
    const project = `hola-${deploymentId}`;
    sys.docker.composePs = async (_p, name) => ({
      name,
      services: ['web', 'db'].map((s) => ({ name: s, state: 'running' as const, status: 'Up', image: 'x', ports: [] })),
      configFiles: [],
    });
    sys.docker.healthByProject.set(project, [
      { name: 'web', state: 'exited', status: 'Exited (137) 1 second ago', exitCode: 137 },
      { name: 'db', state: 'running', status: 'Up 1 minute' },
    ]);
    const { jobId } = await sys.deployments.executeAction(deploymentId, { action: 'restart' });
    const job = await waitForJob(sys.jobs, jobId!);
    expect(job.status).toBe('failed');
    expect(job.error).toContain('web is not running');
  });

  it('a running app passes, and a Docker that cannot be asked after `up` leaves the job completed', async () => {
    const sys = makeLifecycleSystem(dataRoot, { versions });
    const { deploymentId } = await installApp(sys, '1.0.0');
    sys.docker.healthByProject.set(`hola-${deploymentId}`, [up()]);
    const ok = await sys.deployments.executeAction(deploymentId, { action: 'restart' });
    expect((await waitForJob(sys.jobs, ok.jobId!)).status).toBe('completed');

    sys.docker.failHealthChecks = true;
    const unknown = await sys.deployments.executeAction(deploymentId, { action: 'restart' });
    expect((await waitForJob(sys.jobs, unknown.jobId!)).status).toBe('completed');
    const log = sys.logging.recentLogs({ kind: 'deployment', id: deploymentId }).map((l) => l.message);
    expect(
      log.some((m) => m.startsWith("Could not check that the app's containers are running after the restart")),
    ).toBe(true);
  });
});

describe('a job whose `up` leaves nothing running runs the same `up` once more (#854)', () => {
  let dataRoot: string;
  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-up-again-'));
  });
  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  /**
   * An app installed and then left down, as an interrupted recreate leaves it.
   * `after[n]` is what Docker shows after the job's n-th `up` (the last entry
   * repeats); the returned `ups` counts the job's `up` calls.
   */
  async function appWhoseUpsLeave(after: ComposeHealthContainer[][]) {
    const sys = makeLifecycleSystem(dataRoot, { versions });
    const { deploymentId } = await installApp(sys, '1.0.0');
    const project = `hola-${deploymentId}`;
    sys.docker.healthByProject.set(project, [killed()]);
    const counter = { ups: 0 };
    sys.docker.composeUp = async (...args) => {
      const res = await ControlledDocker.prototype.composeUp.apply(sys.docker, args);
      counter.ups++;
      if (res.success) sys.docker.healthByProject.set(project, after[Math.min(counter.ups, after.length) - 1]!);
      return res;
    };
    const log = () => sys.logging.recentLogs({ kind: 'deployment', id: deploymentId });
    return { sys, deploymentId, counter, log };
  }

  it.each(['restart', 'start'] as const)(
    '%s: the first `up` starts nothing, the second does -> completed, with a warning naming the reason',
    async (action) => {
      const { sys, deploymentId, counter, log } = await appWhoseUpsLeave([[], [up('c0ffee000002')]]);
      const { jobId } = await sys.deployments.executeAction(deploymentId, { action });
      const job = await waitForJob(sys.jobs, jobId!);
      expect(job.error ?? '').toBe('');
      expect(job.status).toBe('completed');
      expect(counter.ups).toBe(2);
      expect((await sys.deployments.getDeployment(deploymentId)).status).toBe('running');
      const warning = log().find((l) => l.level === 'warn' && l.message.includes('once more'));
      expect(warning?.message).toContain(`The ${action} finished, but none of the app's containers is running`);
      expect(warning?.message).toContain('interrupted recreate');
    },
  );

  it.each(['restart', 'start'] as const)(
    '%s: neither `up` starts anything -> failed with the message, after exactly two `up` calls',
    async (action) => {
      const { sys, deploymentId, counter } = await appWhoseUpsLeave([[killed('c0ffee000002')]]);
      const { jobId } = await sys.deployments.executeAction(deploymentId, { action });
      const job = await waitForJob(sys.jobs, jobId!);
      expect(job.status).toBe('failed');
      expect(job.error).toContain(`The ${action} finished, but none of the app's containers is running`);
      expect(job.error).toContain('Exited (137)');
      expect(job.error).toContain("Check the app's logs, then start it again.");
      expect(counter.ups).toBe(2);
      expect((await sys.deployments.getDeployment(deploymentId)).status).toBe('error');
    },
  );

  it.each(['restart', 'start'] as const)('%s: a failed `up` is not retried', async (action) => {
    const { sys, deploymentId, counter, log } = await appWhoseUpsLeave([[up('c0ffee000002')]]);
    sys.docker.upResult = { success: false, output: 'simulated up failure' };
    const { jobId } = await sys.deployments.executeAction(deploymentId, { action });
    const job = await waitForJob(sys.jobs, jobId!);
    expect(job.status).toBe('failed');
    expect(job.error).toContain('simulated up failure');
    expect(counter.ups).toBe(1);
    expect(log().some((l) => l.message.includes('once more'))).toBe(false);
  });

  it.each(['restart', 'start'] as const)(
    '%s: an app up after the first `up` but down at the end of the job gets the second `up` there',
    async (action) => {
      // Up right after the first `up`, down at the end of the job (a stop finishing under it):
      // the end check runs the second `up`, which starts it.
      const late = await appWhoseUpsLeave([[up('c0ffee000002')], [up('c0ffee000003')]]);
      const project = `hola-${late.deploymentId}`;
      let checks = 0;
      const health = late.sys.docker.composeHealth.bind(late.sys.docker);
      late.sys.docker.composeHealth = async (n) => {
        checks++;
        if (n === project && checks === 2) return [killed('c0ffee000002')];
        return health(n);
      };
      const ok = await late.sys.deployments.executeAction(late.deploymentId, { action });
      const okJob = await waitForJob(late.sys.jobs, ok.jobId!);
      expect(okJob.error ?? '').toBe('');
      expect(okJob.status).toBe('completed');
      expect(late.counter.ups).toBe(2);
      expect(late.log().filter((l) => l.message.includes('once more'))).toHaveLength(1);
    },
  );

  it.each(['restart', 'start'] as const)(
    '%s: once the check right after `up` has run the second `up`, the end check fails without a third',
    async (action) => {
      // Down right after the first `up`, up after the second, down again at the end.
      const early = await appWhoseUpsLeave([[], [up('c0ffee000002')]]);
      const earlyProject = `hola-${early.deploymentId}`;
      let earlyChecks = 0;
      const earlyHealth = early.sys.docker.composeHealth.bind(early.sys.docker);
      early.sys.docker.composeHealth = async (n) => {
        if (n === earlyProject && early.counter.ups === 2 && ++earlyChecks === 2) return [killed('c0ffee000002')];
        return earlyHealth(n);
      };
      const bad = await early.sys.deployments.executeAction(early.deploymentId, { action });
      const badJob = await waitForJob(early.sys.jobs, bad.jobId!);
      expect(badJob.status).toBe('failed');
      expect(badJob.error).toContain(`The ${action} finished, but none of the app's containers is running`);
      expect(early.counter.ups).toBe(2);
      expect(early.log().filter((l) => l.message.includes('once more'))).toHaveLength(1);
    },
  );

  it.each(['restart', 'start'] as const)(
    '%s: a job cancelled while its first `up` ran is not run again (a force-delete flags it so)',
    async (action) => {
      const { sys, deploymentId, counter, log } = await appWhoseUpsLeave([[], [up('c0ffee000002')]]);
      const firstUp = sys.docker.composeUp;
      sys.docker.composeUp = async (...args) => {
        const res = await firstUp(...args);
        for (const j of await sys.jobs.listJobs({ deploymentId, status: 'running' })) await sys.jobs.cancelJob(j.id);
        return res;
      };
      const { jobId } = await sys.deployments.executeAction(deploymentId, { action });
      // `cancelled` is a status the job record holds, though not one `JobStatus` names.
      const status = async (): Promise<string> => (await sys.jobs.getJob(jobId!))!.status;
      await waitUntil(async () => ['completed', 'failed', 'cancelled'].includes(await status()));
      expect(await status()).toBe('cancelled');
      expect(counter.ups).toBe(1);
      expect(log().some((l) => l.message.includes('once more'))).toBe(false);
    },
  );

  it('a second `up` that fails is logged, and the job fails with the message when nothing runs', async () => {
    const { sys, deploymentId, counter, log } = await appWhoseUpsLeave([[]]);
    const realUp = sys.docker.composeUp;
    sys.docker.composeUp = async (...args) => {
      if (counter.ups === 1) {
        counter.ups++;
        return { success: false, output: 'simulated second up failure' };
      }
      return realUp(...args);
    };
    const { jobId } = await sys.deployments.executeAction(deploymentId, { action: 'start' });
    const job = await waitForJob(sys.jobs, jobId!);
    expect(job.status).toBe('failed');
    expect(job.error).toContain("The start finished, but none of the app's containers is running (no containers)");
    expect(counter.ups).toBe(2);
    expect(log().some((l) => l.level === 'warn' && l.message.includes('simulated second up failure'))).toBe(true);
  });

  it('restart: a service that ran before and is down after the first `up` gets the second `up`, once', async () => {
    const sys = makeLifecycleSystem(dataRoot, { versions });
    const { deploymentId } = await installApp(sys, '1.0.0');
    const project = `hola-${deploymentId}`;
    const running = { name: 'db', state: 'running' as const, status: 'Up 1 minute' };
    const web = (state: 'running' | 'exited') =>
      state === 'running'
        ? { name: 'web', state, status: 'Up 1 second' }
        : { name: 'web', state, status: 'Exited (137) 1 second ago', exitCode: 137 };
    sys.docker.healthByProject.set(project, [web('running'), running]);
    let ups = 0;
    sys.docker.composeUp = async (...args) => {
      const res = await ControlledDocker.prototype.composeUp.apply(sys.docker, args);
      ups++;
      sys.docker.healthByProject.set(project, [web(ups === 1 ? 'exited' : 'running'), running]);
      return res;
    };
    const ok = await sys.deployments.executeAction(deploymentId, { action: 'restart' });
    const okJob = await waitForJob(sys.jobs, ok.jobId!);
    expect(okJob.error ?? '').toBe('');
    expect(okJob.status).toBe('completed');
    expect(ups).toBe(2);
    const log = sys.logging.recentLogs({ kind: 'deployment', id: deploymentId }).map((l) => l.message);
    expect(
      log.some((m) => m.startsWith('The restart finished, but web is not running') && m.includes('once more')),
    ).toBe(true);

    // Still down after the second `up`: failed, naming it, and no third `up`.
    ups = 0;
    sys.docker.composeUp = async (...args) => {
      const res = await ControlledDocker.prototype.composeUp.apply(sys.docker, args);
      ups++;
      sys.docker.healthByProject.set(project, [web('exited'), running]);
      return res;
    };
    const bad = await sys.deployments.executeAction(deploymentId, { action: 'restart' });
    const badJob = await waitForJob(sys.jobs, bad.jobId!);
    expect(badJob.status).toBe('failed');
    expect(badJob.error).toContain('web is not running');
    expect(ups).toBe(2);
  });
});
