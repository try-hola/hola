/**
 * Spec 014 US2 (#539): brokered backups never dump an app mid-change.
 *
 * Prepare runs each preHook under that app's lifecycle lock, taken without
 * waiting; a busy app is skipped and the run reported incomplete. Finalize
 * reports every participation that was skipped, removed, disturbed or not
 * reachable — no run that left any app unquiesced reports `ok: true`.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppBackupParticipation } from '@hola/shared';
import { HookSpy, makeBrokerSystem } from './broker-harness';
import { deferred, waitForJob, waitUntil } from './harness';

describe('US2: broker hooks under per-participant locks', () => {
  let dataRoot: string;
  let docker: HookSpy;
  const prevWait = process.env.HOLA_BACKUP_HOOK_LOCK_WAIT_MS;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-broker-locks-'));
    docker = new HookSpy();
  });
  afterEach(async () => {
    if (prevWait === undefined) delete process.env.HOLA_BACKUP_HOOK_LOCK_WAIT_MS; else process.env.HOLA_BACKUP_HOOK_LOCK_WAIT_MS = prevWait;
    await rm(dataRoot, { recursive: true, force: true });
  });

  it('backup during upgrade: a busy app is skipped at prepare, never dumped, and finalize reports it', async () => {
    const sys = makeBrokerSystem(dataRoot, docker);
    const a = await sys.install('alpha');
    const b = await sys.install('bravo');
    await sys.provider();

    // A lifecycle operation holds alpha (an upgrade mid-flight).
    const upgrade = deferred();
    const holding = sys.jobs.runExclusive(a, () => upgrade.promise);

    const prepared = await sys.prepare();
    const job = await waitForJob(sys.jobs, prepared.jobId!);
    expect(job.status).toBe('completed');
    expect(docker.ran('pre', a)).toBe(0); // never exec'd into an app being replaced
    expect(docker.ran('pre', b)).toBe(1);
    const logs = sys.logging.recentLogs({ kind: 'job', id: prepared.jobId! });
    expect(JSON.stringify(logs)).toContain(`backup preHook skipped: ${a}`);

    upgrade.resolve();
    await holding;

    const finalized = await sys.finalize();
    expect(finalized.ok).toBe(false);
    expect(finalized.results).toContainEqual(expect.objectContaining({ deploymentId: a, ok: false, reason: 'skipped-at-prepare' }));
    expect(finalized.results).toContainEqual(expect.objectContaining({ deploymentId: b, ok: true }));
    // Its postHook is not run: no dump was taken for it.
    expect(docker.ran('post', a)).toBe(0);
    expect(docker.ran('post', b)).toBe(1);
  });

  it('a prepare whose every participant is busy completes, and finalize reports ok: false', async () => {
    const sys = makeBrokerSystem(dataRoot, docker);
    const a = await sys.install('alpha');
    await sys.provider();
    const hold = deferred();
    const holding = sys.jobs.runExclusive(a, () => hold.promise);
    const prepared = await sys.prepare();
    expect((await waitForJob(sys.jobs, prepared.jobId!)).status).toBe('completed');
    hold.resolve();
    await holding;
    const finalized = await sys.finalize();
    expect(finalized.ok).toBe(false);
    expect(finalized.results).toEqual([expect.objectContaining({ deploymentId: a, reason: 'skipped-at-prepare' })]);
  });

  it('uninstall during backup: refused while the app\'s preHook runs; finalize then reports it removed', async () => {
    const sys = makeBrokerSystem(dataRoot, docker);
    const a = await sys.install('alpha');
    await sys.provider();

    const entered = deferred();
    const release = deferred();
    docker.gate = { phase: 'pre', project: a, until: release.promise, entered: entered.resolve };

    const prepared = await sys.prepare();
    await entered.promise; // alpha's pg_dump is running, under alpha's lock
    await expect(sys.deployments.deleteDeployment(a)).rejects.toMatchObject({ details: { code: 'DEPLOYMENT_BUSY' } });

    release.resolve();
    docker.gate = undefined;
    expect((await waitForJob(sys.jobs, prepared.jobId!)).status).toBe('completed');
    await sys.deployments.deleteDeployment(a);

    const finalized = await sys.finalize();
    expect(finalized.ok).toBe(false);
    expect(finalized.results).toContainEqual(expect.objectContaining({ deploymentId: a, ok: false, reason: 'removed' }));
  });

  it('failed dump: the run fails, only started participations are cleaned up, and nothing is left open', async () => {
    const triple: AppBackupParticipation[] = ['one', 'two', 'three'].map((id) => ({
      id,
      preHook: { service: `${id}-db`, command: ['sh', '-c', `pg_dump > /backups/${id}.sql`] },
      postHook: { service: `${id}-db`, command: ['rm', '-f', `/backups/${id}.sql`] },
    }));
    const sys = makeBrokerSystem(dataRoot, docker, triple);
    await sys.install('alpha');
    await sys.provider();
    docker.failServices.add('two-db');

    const prepared = await sys.prepare();
    const job = await waitForJob(sys.jobs, prepared.jobId!);
    expect(job.status).toBe('failed');
    const pre = docker.hookExecs.filter((e) => e.phase === 'pre').map((e) => e.service);
    const post = docker.hookExecs.filter((e) => e.phase === 'post').map((e) => e.service);
    expect(pre).toEqual(['one-db', 'two-db']); // the third never starts
    expect(post).toEqual(['one-db', 'two-db']); // cleanup only for started ones
    expect((await sys.brokerState()).openSince).toBeUndefined();
  });

  it('disturbed: a lifecycle job on a participant while the prepare is open makes the run ok: false', async () => {
    const sys = makeBrokerSystem(dataRoot, docker);
    const a = await sys.install('alpha');
    const b = await sys.install('bravo');
    await sys.provider();

    const prepared = await sys.prepare();
    expect((await waitForJob(sys.jobs, prepared.jobId!)).status).toBe('completed');
    // The operator restarts bravo while the provider is still capturing.
    await new Promise((r) => setTimeout(r, 5));
    const restart = await sys.deployments.executeAction(b, { action: 'restart' });
    await waitForJob(sys.jobs, restart.jobId!);

    const finalized = await sys.finalize();
    expect(finalized.ok).toBe(false);
    expect(finalized.results).toContainEqual(expect.objectContaining({ deploymentId: b, ok: false, reason: 'disturbed' }));
    expect(finalized.results).toContainEqual(expect.objectContaining({ deploymentId: a, ok: true }));
  });

  it('finalize reports a participant whose lock it could not get within the bound as busy, and releases the others', async () => {
    process.env.HOLA_BACKUP_HOOK_LOCK_WAIT_MS = '50';
    const sys = makeBrokerSystem(dataRoot, docker);
    const a = await sys.install('alpha');
    const b = await sys.install('bravo');
    await sys.provider();
    const prepared = await sys.prepare();
    expect((await waitForJob(sys.jobs, prepared.jobId!)).status).toBe('completed');

    const hold = deferred();
    const holding = sys.jobs.runExclusive(a, () => hold.promise);
    await waitUntil(() => sys.jobs.isDeploymentBusy(a));
    const finalized = await sys.finalize();
    hold.resolve();
    await holding;

    expect(finalized.ok).toBe(false);
    expect(finalized.results).toContainEqual(expect.objectContaining({ deploymentId: a, ok: false, reason: 'busy' }));
    expect(finalized.results).toContainEqual(expect.objectContaining({ deploymentId: b, ok: true }));
    expect(docker.ran('post', a)).toBe(0);
  });
});
