/**
 * Spec 014 US4 (#542, apps#134): after a killed server or a host reboot,
 * rehydration leaves no deployment in a transient status, decided from what
 * Docker reports — and a deployment that came back unhealthy gets ONE restart.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  decideReconciledStatus,
  releaseEvidence,
  selectBootHealTargets,
  needsBootRestart,
} from '../../services/core/startup-reconcile';
import { parseComposeHealthLines, type ComposeHealthContainer } from '../../services/core/docker';
import { parse as parseYaml } from 'yaml';
import {
  ControlledDocker,
  deferred,
  finalizedDraft,
  makeLifecycleSystem,
  installApp,
  waitForJob,
  waitUntil,
  type LifecycleSystem,
} from './harness';

const running: ComposeHealthContainer = { name: 'web', state: 'running', status: 'Up 2 minutes' };
const exitedOk: ComposeHealthContainer = {
  name: 'migrate',
  state: 'exited',
  status: 'Exited (0) 1 minute ago',
  exitCode: 0,
};
const crashed: ComposeHealthContainer = {
  name: 'web',
  state: 'exited',
  status: 'Exited (1) 1 minute ago',
  exitCode: 1,
};
const unhealthy: ComposeHealthContainer = {
  name: 'web',
  state: 'running',
  status: 'Up 3 minutes (unhealthy)',
  health: 'unhealthy',
};

describe('decideReconciledStatus (pure)', () => {
  it.each([
    ['running containers', { kind: 'containers' as const, containers: [running, exitedOk] }, 'running', 'active'],
    ['containers, none running', { kind: 'containers' as const, containers: [exitedOk] }, 'stopped', 'stopped'],
    ['no containers', { kind: 'containers' as const, containers: [] }, 'error', 'failed'],
    ['Docker unreachable', { kind: 'unreachable' as const, error: 'connection refused' }, 'error', 'failed'],
  ])('%s', (_label, observed, status, lifecycle) => {
    const d = decideReconciledStatus('installing', observed);
    expect(d.status).toBe(status as typeof d.status);
    expect(d.lifecycleState).toBe(lifecycle as typeof d.lifecycleState);
    expect(d.reason).toContain("'installing'");
  });

  it('an unreachable Docker gives an actionable retry instruction, not a guess', () => {
    expect(decideReconciledStatus('updating', { kind: 'unreachable', error: 'x' }).reason).toMatch(
      /once Docker is available/,
    );
  });
});

describe('release labels decide which release is running (#655, pure)', () => {
  const own = new Set(['A', 'B']);
  const record = { activeReleaseId: 'B', isOwnRelease: (id: string) => own.has(id) };
  const from = (release: string, state: ComposeHealthContainer['state'] = 'running'): ComposeHealthContainer => ({
    name: 'web',
    state,
    status: state === 'running' ? 'Up' : 'Exited (0)',
    release,
  });

  it('releaseEvidence: agrees / unlabelled / other', () => {
    expect(releaseEvidence([from('A'), from('B', 'exited')], 'B')).toEqual({ kind: 'agrees' });
    expect(releaseEvidence([running], 'B')).toEqual({ kind: 'unlabelled' });
    expect(releaseEvidence([], 'B')).toEqual({ kind: 'unlabelled' });
    expect(releaseEvidence([from('C'), from('A')], 'B')).toEqual({ kind: 'other', releaseIds: ['A', 'C'] });
  });

  it('containers from the release the pointer left: revert to it, status from the containers', () => {
    const d = decideReconciledStatus('deploy', { kind: 'containers', containers: [from('A')] }, record);
    expect(d).toMatchObject({ status: 'running', lifecycleState: 'active', revertToReleaseId: 'A' });
    expect(d.reason).toContain('release A');
    const stopped = decideReconciledStatus('deploy', { kind: 'containers', containers: [from('A', 'exited')] }, record);
    expect(stopped).toMatchObject({ status: 'stopped', lifecycleState: 'stopped', revertToReleaseId: 'A' });
  });

  it('a container from the active release means `up` reached it: no revert (FR-030 as before)', () => {
    const d = decideReconciledStatus('deploy', { kind: 'containers', containers: [from('A'), from('B')] }, record);
    expect(d).toMatchObject({ status: 'running', lifecycleState: 'active' });
    expect(d.revertToReleaseId).toBeUndefined();
  });

  it('unlabelled containers (created before the label existed) keep the FR-030 rule', () => {
    const d = decideReconciledStatus('installing', { kind: 'containers', containers: [running] }, record);
    expect(d).toMatchObject({ status: 'running', lifecycleState: 'active' });
    expect(d.revertToReleaseId).toBeUndefined();
  });

  it('a release this deployment does not have, or several, is an error — never a guess', () => {
    expect(decideReconciledStatus('deploy', { kind: 'containers', containers: [from('Z')] }, record)).toMatchObject({
      status: 'error',
      lifecycleState: 'failed',
    });
    const several = decideReconciledStatus(
      'deploy',
      { kind: 'containers', containers: [from('A'), from('Z')] },
      record,
    );
    expect(several).toMatchObject({ status: 'error', lifecycleState: 'failed' });
    expect(several.revertToReleaseId).toBeUndefined();
  });
});

describe('boot heal target selection (pure)', () => {
  it('restarts only running, idle deployments with an unhealthy, restarting or crashed service', () => {
    expect(needsBootRestart([running, exitedOk])).toBe(false); // a finished one-shot is not a crash
    expect(needsBootRestart([crashed])).toBe(true);
    expect(needsBootRestart([unhealthy])).toBe(true);
    expect(needsBootRestart([{ name: 'w', state: 'restarting', status: 'Restarting (1) 3 seconds ago' }])).toBe(true);
    const targets = selectBootHealTargets([
      {
        deploymentId: 'sick',
        status: 'running',
        busy: false,
        observed: { kind: 'containers', containers: [unhealthy] },
      },
      {
        deploymentId: 'healthy',
        status: 'running',
        busy: false,
        observed: { kind: 'containers', containers: [running] },
      },
      {
        deploymentId: 'stopped',
        status: 'stopped',
        busy: false,
        observed: { kind: 'containers', containers: [crashed] },
      },
      { deploymentId: 'busy', status: 'running', busy: true, observed: { kind: 'containers', containers: [crashed] } },
      { deploymentId: 'unknown', status: 'running', busy: false, observed: { kind: 'unreachable', error: 'x' } },
    ]);
    expect(targets).toEqual(['sick']);
  });

  it('parses docker ps JSON lines into health records', () => {
    const lines = [
      JSON.stringify({
        Names: 'hola-x-web-1',
        State: 'running',
        Status: 'Up 5 minutes (unhealthy)',
        Labels: 'a=b,com.docker.compose.service=web',
      }),
      JSON.stringify({
        Names: 'hola-x-db-1',
        State: 'exited',
        Status: 'Exited (137) 2 minutes ago',
        Labels: 'com.docker.compose.service=db',
      }),
    ].join('\n');
    expect(parseComposeHealthLines(lines)).toEqual([
      { name: 'web', state: 'running', status: 'Up 5 minutes (unhealthy)', health: 'unhealthy' },
      { name: 'db', state: 'exited', status: 'Exited (137) 2 minutes ago', exitCode: 137 },
    ]);
  });

  it('reads the release a container was created from off its sh.hola.release label (#655)', () => {
    const line = JSON.stringify({
      Names: 'hola-x-web-1',
      State: 'running',
      Status: 'Up 1 minute',
      Labels: 'com.docker.compose.service=web,sh.hola.release=rel-1,sh.hola.app=x',
    });
    expect(parseComposeHealthLines(line)).toEqual([
      { name: 'web', state: 'running', status: 'Up 1 minute', release: 'rel-1' },
    ]);
  });
});

describe('rehydration reconciles interrupted deployments (killed server)', () => {
  let dataRoot: string;
  let sys: LifecycleSystem;
  const prevHeal = process.env.HOLA_BOOT_HEAL;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-reconcile-'));
    sys = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} } });
  });
  afterEach(async () => {
    if (prevHeal === undefined) delete process.env.HOLA_BOOT_HEAL;
    else process.env.HOLA_BOOT_HEAL = prevHeal;
    await rm(dataRoot, { recursive: true, force: true });
  });

  async function crashMidOperation(deploymentId: string, status: 'installing' | 'updating') {
    const path = `deployments/${deploymentId}/metadata.json`;
    const record = JSON.parse(await sys.storage.readFileAsString(path)) as Record<string, unknown>;
    record.status = status;
    record.lifecycleState = 'releasing';
    await sys.storage.writeFile(path, JSON.stringify(record));
  }

  function restart(docker: ControlledDocker) {
    const next = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} }, docker });
    next.deployments.bootHealScheduler = (fn, ms) => {
      void fn;
      void ms;
      const t = setTimeout(() => {}, 1 << 30);
      clearTimeout(t);
      return t;
    };
    return next;
  }

  it.each([
    ['no containers', [] as ComposeHealthContainer[], 'error'],
    ['containers running', [running], 'running'],
    ['containers present, none running', [exitedOk], 'stopped'],
  ])('installing + %s -> %s, persisted, with a deployment-log line', async (_label, containers, expected) => {
    const { deploymentId } = await installApp(sys, '1.0.0');
    await crashMidOperation(deploymentId, 'installing');

    const docker = new ControlledDocker();
    docker.healthByProject.set(`hola-${deploymentId}`, containers);
    const next = restart(docker);
    await next.deployments.warmUp();

    expect((await next.deployments.getDeployment(deploymentId)).status).toBe(expected as 'running');
    const onDisk = JSON.parse(await next.storage.readFileAsString(`deployments/${deploymentId}/metadata.json`));
    expect(onDisk.status).toBe(expected);
    const lines = next.logging.recentLogs({ kind: 'deployment', id: deploymentId }).map((l) => JSON.stringify(l));
    expect(lines.some((l) => l.includes('Startup reconciliation'))).toBe(true);
  });

  it('an `autoStart: false` app never started is not an interrupted install: it stays stopped across a restart (#723)', async () => {
    const draftId = await finalizedDraft(sys, '1.0.0');
    const created = await sys.deployments.createFromDraft({ draftId, name: 'fixture', options: { autoStart: false } });
    expect(created.jobId).toBeUndefined();
    const { deploymentId } = created;

    const docker = new ControlledDocker();
    docker.healthByProject.set(`hola-${deploymentId}`, []);
    const next = restart(docker);
    await next.deployments.warmUp();

    expect((await next.deployments.getDeployment(deploymentId)).status).toBe('stopped');
    const lines = next.logging.recentLogs({ kind: 'deployment', id: deploymentId }).map((l) => JSON.stringify(l));
    expect(lines.some((l) => l.includes('Startup reconciliation'))).toBe(false);
  });

  it('Docker unreachable at startup -> error with a retry instruction (never left installing)', async () => {
    const { deploymentId } = await installApp(sys, '1.0.0');
    await crashMidOperation(deploymentId, 'updating');
    const docker = new ControlledDocker();
    docker.failHealthChecks = true;
    const next = restart(docker);
    await next.deployments.warmUp();
    expect((await next.deployments.getDeployment(deploymentId)).status).toBe('error');
  });

  it('a deployment whose job is still queued is left for the job to settle', async () => {
    const { deploymentId } = await installApp(sys, '1.0.0');
    await crashMidOperation(deploymentId, 'installing');

    const docker = new ControlledDocker();
    docker.healthByProject.set(`hola-${deploymentId}`, []);
    const next = restart(docker);
    // A job that survived the restart, held queued behind the deployment lock.
    const release = deferred();
    const hold = next.jobs.runExclusive(deploymentId, () => release.promise);
    const queued = await next.jobs.createJob({ type: 'start', deploymentId, payload: { action: 'start' } });
    expect((await next.jobs.getJob(queued.id))?.status).toBe('queued');

    await next.deployments.warmUp();
    // Not reconciled from the empty container list: the queued job owns the outcome (FR-032).
    const onDisk = JSON.parse(await next.storage.readFileAsString(`deployments/${deploymentId}/metadata.json`));
    expect(onDisk.status).toBe('installing');

    release.resolve();
    await hold;
    await waitForJob(next.jobs, queued.id);
  });
});

describe('a crash between a pointer move and `up` (#655)', () => {
  let dataRoot: string;
  let sys: LifecycleSystem;
  let pullGate: ReturnType<typeof deferred<void>>;
  let pulling: boolean;
  const versions = { '1.0.0': {}, '2.0.0': {} };

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-crash-promote-'));
    sys = makeLifecycleSystem(dataRoot, { versions });
    pullGate = deferred();
    pulling = false;
  });
  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  /** From now on, every pull of `sys` parks until `pullGate` resolves, then fails — the job never reaches `up`. */
  function holdPulls() {
    sys.docker.composePull = async () => {
      pulling = true;
      await pullGate.promise;
      return { success: false, output: 'aborted' };
    };
  }

  /** "Restart" the server on the same data dir; Docker reports `containers` for the project. */
  async function restartWith(deploymentId: string, containers: ComposeHealthContainer[]) {
    const docker = new ControlledDocker();
    docker.healthByProject.set(`hola-${deploymentId}`, containers);
    const next = makeLifecycleSystem(dataRoot, { versions, docker });
    next.deployments.bootHealScheduler = (fn, ms) => {
      void fn;
      void ms;
      const t = setTimeout(() => {}, 1 << 30);
      clearTimeout(t);
      return t;
    };
    await next.deployments.warmUp();
    return next;
  }

  /** The active-release pointer as persisted. */
  async function pointer(on: LifecycleSystem, deploymentId: string): Promise<string | undefined> {
    return JSON.parse(await on.storage.readFileAsString(`deployments/${deploymentId}/metadata.json`)).currentReleaseId;
  }

  /** Let the "dead" process's job finish, so nothing writes to the data dir after the test. */
  async function reapOldProcess(jobId: string) {
    pullGate.resolve();
    await waitForJob(sys.jobs, jobId);
  }

  it('materialized containers carry the release they were created from', async () => {
    const installed = await installApp(sys, '1.0.0');
    const raw = await sys.storage.readFileAsString(`deployments/${installed.deploymentId}/runtime/docker-compose.yml`);
    const doc = parseYaml(raw) as { services: Record<string, { labels?: Record<string, string> }> };
    expect(doc.services.fixture.labels?.['sh.hola.release']).toBe(installed.releaseId);
  });

  it("promote: the old release's containers are running -> the pointer goes back, the record says the old version", async () => {
    const installed = await installApp(sys, '1.0.0');
    holdPulls();
    const promoted = await sys.deployments.promote(installed.deploymentId, {
      draftId: await finalizedDraft(sys, '2.0.0'),
    });
    await waitUntil(() => pulling);
    // The pointer has moved to the release no container was created from.
    expect(await pointer(sys, installed.deploymentId)).toBe(promoted.releaseId);

    const next = await restartWith(installed.deploymentId, [
      { name: 'fixture', state: 'running', status: 'Up 1 hour', release: installed.releaseId },
    ]);
    expect(await next.deployments.getDeployment(installed.deploymentId)).toMatchObject({
      version: '1.0.0',
      status: 'running',
    });
    expect(await pointer(next, installed.deploymentId)).toBe(installed.releaseId);
    const releases = await next.deployments.getReleases(installed.deploymentId);
    expect(releases.find((r) => r.id === promoted.releaseId)?.status).toBe('failed');
    const lines = next.logging
      .recentLogs({ kind: 'deployment', id: installed.deploymentId })
      .map((l) => JSON.stringify(l));
    expect(lines.some((l) => l.includes('Startup reconciliation') && l.includes(installed.releaseId!))).toBe(true);
    // The runtime compose describes the release that is running again.
    const raw = await next.storage.readFileAsString(`deployments/${installed.deploymentId}/runtime/docker-compose.yml`);
    expect(raw).toContain(`sh.hola.release: ${installed.releaseId}`);

    await reapOldProcess(promoted.jobId!);
  });

  it('promote: containers from the NEW release mean `up` reached it -> the pointer stays', async () => {
    const installed = await installApp(sys, '1.0.0');
    holdPulls();
    const promoted = await sys.deployments.promote(installed.deploymentId, {
      draftId: await finalizedDraft(sys, '2.0.0'),
    });
    await waitUntil(() => pulling);

    const next = await restartWith(installed.deploymentId, [
      { name: 'fixture', state: 'running', status: 'Up 1 second', release: promoted.releaseId },
    ]);
    expect(await next.deployments.getDeployment(installed.deploymentId)).toMatchObject({
      version: '2.0.0',
      status: 'running',
    });
    expect(await pointer(next, installed.deploymentId)).toBe(promoted.releaseId);

    await reapOldProcess(promoted.jobId!);
  });

  it("rollback: the rolled-from release's containers are running -> the pointer goes back to it", async () => {
    const installed = await installApp(sys, '1.0.0');
    const promoted = await sys.deployments.promote(installed.deploymentId, {
      draftId: await finalizedDraft(sys, '2.0.0'),
    });
    expect((await waitForJob(sys.jobs, promoted.jobId!)).status).toBe('completed');
    holdPulls();
    const rolled = await sys.deployments.rollback(installed.deploymentId, { targetReleaseId: installed.releaseId });
    await waitUntil(() => pulling);
    expect(await pointer(sys, installed.deploymentId)).toBe(installed.releaseId);

    const next = await restartWith(installed.deploymentId, [
      { name: 'fixture', state: 'running', status: 'Up 1 hour', release: promoted.releaseId },
    ]);
    expect(await next.deployments.getDeployment(installed.deploymentId)).toMatchObject({
      version: '2.0.0',
      status: 'running',
    });
    expect(await pointer(next, installed.deploymentId)).toBe(promoted.releaseId);

    await reapOldProcess(rolled.jobId);
  });
});

describe('boot health pass (host reboot)', () => {
  let dataRoot: string;
  const prevHeal = process.env.HOLA_BOOT_HEAL;
  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-bootheal-'));
  });
  afterEach(async () => {
    if (prevHeal === undefined) delete process.env.HOLA_BOOT_HEAL;
    else process.env.HOLA_BOOT_HEAL = prevHeal;
    await rm(dataRoot, { recursive: true, force: true });
  });

  it('restarts an app that came back unhealthy exactly once, and leaves healthy ones alone', async () => {
    const docker = new ControlledDocker();
    const sys = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} }, docker });
    const sick = await installApp(sys, '1.0.0', { appId: 'postiz', name: 'postiz' });
    const well = await installApp(sys, '1.0.0', { appId: 'wiki', name: 'wiki' });

    docker.healthByProject.set(`hola-${sick.deploymentId}`, [unhealthy]);
    docker.healthByProject.set(`hola-${well.deploymentId}`, [running]);
    const count = async (id: string) => (await sys.jobs.listJobs({ deploymentId: id })).length;
    const before = { sick: await count(sick.deploymentId), well: await count(well.deploymentId) };

    const restarted = await sys.deployments.bootHealthPass();
    expect(restarted).toEqual([sick.deploymentId]);
    const sickJobs = await sys.jobs.listJobs({ deploymentId: sick.deploymentId });
    expect(sickJobs.length).toBe(before.sick + 1); // exactly one restart
    const restartJob = sickJobs.find((j) => j.status === 'queued' || j.status === 'running') ?? sickJobs[0];
    await waitForJob(sys.jobs, restartJob.id);
    expect(await count(well.deploymentId)).toBe(before.well);
    const lines = sys.logging.recentLogs({ kind: 'deployment', id: sick.deploymentId }).map((l) => JSON.stringify(l));
    expect(lines.some((l) => l.includes('Boot health check'))).toBe(true);
  });

  it('an app that crashed across the reboot is still restarted: the status refresh leaves it to the pass (#789)', async () => {
    const first = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} } });
    const { deploymentId } = await installApp(first, '1.0.0');
    // The server restarts; the app's only container crashed while the host came back.
    const docker = new ControlledDocker();
    docker.healthByProject.set(`hola-${deploymentId}`, [crashed]);
    const next = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} }, docker });
    next.deployments.bootHealScheduler = (fn, ms) => {
      void fn;
      void ms;
      const t = setTimeout(() => {}, 1 << 30);
      clearTimeout(t);
      return t;
    };
    // Detail reads and reconcile passes run before the pass's grace delay is over.
    expect((await next.deployments.getDeployment(deploymentId)).status).toBe('running');
    await next.deployments.requestMcpReconcile();

    // Identify the pass's restart by job id, not by status: on a loaded runner
    // the job can already have finished by the time the list is read.
    const before = new Set((await next.jobs.listJobs({ deploymentId })).map((j) => j.id));
    expect(await next.deployments.bootHealthPass()).toEqual([deploymentId]);
    const added = (await next.jobs.listJobs({ deploymentId })).filter((j) => !before.has(j.id));
    expect(added).toHaveLength(1); // exactly one restart
    await waitForJob(next.jobs, added[0].id);
  });

  it('after the boot pass, a crashed app the pass did not restart reads as stopped (#789)', async () => {
    const first = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} } });
    const { deploymentId } = await installApp(first, '1.0.0');
    const docker = new ControlledDocker();
    const next = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} }, docker });
    next.deployments.bootHealScheduler = (fn, ms) => {
      void fn;
      void ms;
      const t = setTimeout(() => {}, 1 << 30);
      clearTimeout(t);
      return t;
    };
    await next.deployments.warmUp();
    // Healthy at the pass; killed afterwards.
    expect(await next.deployments.bootHealthPass()).toEqual([]);
    docker.healthByProject.set(`hola-${deploymentId}`, [crashed]);
    expect((await next.deployments.getObservedDeployment(deploymentId)).status).toBe('stopped');
  });

  it('a stop accepted while the heal restart waits for the lock wins: the restart starts nothing (#712)', async () => {
    const docker = new ControlledDocker();
    const sys = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} }, docker });
    const sick = await installApp(sys, '1.0.0', { appId: 'postiz', name: 'postiz' });
    const id = sick.deploymentId;
    docker.healthByProject.set(`hola-${id}`, [unhealthy]);

    const gate = deferred<void>();
    const held = sys.jobs.runExclusive(id, () => gate.promise);
    // The pass skips a busy deployment; this one looked idle when it was checked.
    const busy = sys.jobs.isDeploymentBusy.bind(sys.jobs);
    sys.jobs.isDeploymentBusy = (d: string) => (d === id ? false : busy(d));
    expect(await sys.deployments.bootHealthPass()).toEqual([id]);
    sys.jobs.isDeploymentBusy = busy;
    const heal = (await sys.jobs.listJobs({ deploymentId: id })).find(
      (j) => j.status === 'queued' || j.status === 'running',
    );
    expect(heal).toBeDefined();
    const stop = await sys.deployments.executeAction(id, { action: 'stop' });
    const upsBefore = docker.composeCalls.filter((c) => c.command === 'up').length;
    gate.resolve();
    await held;

    expect((await waitForJob(sys.jobs, heal!.id)).status).toBe('completed');
    expect((await waitForJob(sys.jobs, stop.jobId!)).status).toBe('completed');
    expect(docker.composeCalls.filter((c) => c.command === 'up').length).toBe(upsBefore);
    expect((await sys.deployments.getDeployment(id)).status).toBe('stopped');
    const lines = sys.logging.recentLogs({ kind: 'deployment', id }).map((l) => l.message);
    expect(lines).toContain('The boot health restart was not run: the app was stopped after it was queued.');
  });

  it('is scheduled once per process, after the grace delay, and not at all when HOLA_BOOT_HEAL=off', async () => {
    await installApp(makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} } }), '1.0.0');
    const capture = (sys: LifecycleSystem) => {
      const armed: number[] = [];
      sys.deployments.bootHealScheduler = (fn, ms) => {
        void fn;
        armed.push(ms);
        const t = setTimeout(() => {}, 1 << 30);
        clearTimeout(t);
        return t;
      };
      return armed;
    };
    const on = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} } });
    const armed = capture(on);
    await on.deployments.warmUp();
    await on.deployments.warmUp();
    expect(armed).toEqual([180_000]);

    process.env.HOLA_BOOT_HEAL = 'off';
    const off = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} } });
    const offArmed = capture(off);
    await off.deployments.warmUp();
    expect(offArmed).toEqual([]);
    expect(await off.deployments.bootHealthPass()).toEqual([]);
  });
});
