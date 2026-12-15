/**
 * Spec 014 US4 (#542, apps#134): after a killed server or a host reboot,
 * rehydration leaves no deployment in a transient status, decided from what
 * Docker reports — and a deployment that came back unhealthy gets ONE restart.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideReconciledStatus, selectBootHealTargets, needsBootRestart } from '../../services/core/startup-reconcile';
import { parseComposeHealthLines, type ComposeHealthContainer } from '../../services/core/docker';
import { ControlledDocker, deferred, makeLifecycleSystem, installApp, waitForJob, type LifecycleSystem } from './harness';

const running: ComposeHealthContainer = { name: 'web', state: 'running', status: 'Up 2 minutes' };
const exitedOk: ComposeHealthContainer = { name: 'migrate', state: 'exited', status: 'Exited (0) 1 minute ago', exitCode: 0 };
const crashed: ComposeHealthContainer = { name: 'web', state: 'exited', status: 'Exited (1) 1 minute ago', exitCode: 1 };
const unhealthy: ComposeHealthContainer = { name: 'web', state: 'running', status: 'Up 3 minutes (unhealthy)', health: 'unhealthy' };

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
    expect(decideReconciledStatus('updating', { kind: 'unreachable', error: 'x' }).reason).toMatch(/once Docker is available/);
  });
});

describe('boot heal target selection (pure)', () => {
  it('restarts only running, idle deployments with an unhealthy, restarting or crashed service', () => {
    expect(needsBootRestart([running, exitedOk])).toBe(false); // a finished one-shot is not a crash
    expect(needsBootRestart([crashed])).toBe(true);
    expect(needsBootRestart([unhealthy])).toBe(true);
    expect(needsBootRestart([{ name: 'w', state: 'restarting', status: 'Restarting (1) 3 seconds ago' }])).toBe(true);
    const targets = selectBootHealTargets([
      { deploymentId: 'sick', status: 'running', busy: false, observed: { kind: 'containers', containers: [unhealthy] } },
      { deploymentId: 'healthy', status: 'running', busy: false, observed: { kind: 'containers', containers: [running] } },
      { deploymentId: 'stopped', status: 'stopped', busy: false, observed: { kind: 'containers', containers: [crashed] } },
      { deploymentId: 'busy', status: 'running', busy: true, observed: { kind: 'containers', containers: [crashed] } },
      { deploymentId: 'unknown', status: 'running', busy: false, observed: { kind: 'unreachable', error: 'x' } },
    ]);
    expect(targets).toEqual(['sick']);
  });

  it('parses docker ps JSON lines into health records', () => {
    const lines = [
      JSON.stringify({ Names: 'hola-x-web-1', State: 'running', Status: 'Up 5 minutes (unhealthy)', Labels: 'a=b,com.docker.compose.service=web' }),
      JSON.stringify({ Names: 'hola-x-db-1', State: 'exited', Status: 'Exited (137) 2 minutes ago', Labels: 'com.docker.compose.service=db' }),
    ].join('\n');
    expect(parseComposeHealthLines(lines)).toEqual([
      { name: 'web', state: 'running', status: 'Up 5 minutes (unhealthy)', health: 'unhealthy' },
      { name: 'db', state: 'exited', status: 'Exited (137) 2 minutes ago', exitCode: 137 },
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
    if (prevHeal === undefined) delete process.env.HOLA_BOOT_HEAL; else process.env.HOLA_BOOT_HEAL = prevHeal;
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
    next.deployments.bootHealScheduler = (fn, ms) => { void fn; void ms; const t = setTimeout(() => {}, 1 << 30); clearTimeout(t); return t; };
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

describe('boot health pass (host reboot)', () => {
  let dataRoot: string;
  const prevHeal = process.env.HOLA_BOOT_HEAL;
  beforeEach(async () => { dataRoot = await mkdtemp(join(tmpdir(), 'hola-bootheal-')); });
  afterEach(async () => {
    if (prevHeal === undefined) delete process.env.HOLA_BOOT_HEAL; else process.env.HOLA_BOOT_HEAL = prevHeal;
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

  it('is scheduled once per process, after the grace delay, and not at all when HOLA_BOOT_HEAL=off', async () => {
    await installApp(makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} } }), '1.0.0');
    const capture = (sys: LifecycleSystem) => {
      const armed: number[] = [];
      sys.deployments.bootHealScheduler = (fn, ms) => { void fn; armed.push(ms); const t = setTimeout(() => {}, 1 << 30); clearTimeout(t); return t; };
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
