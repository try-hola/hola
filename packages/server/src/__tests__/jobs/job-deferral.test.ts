/**
 * RealJobService deferral (#774): an executor that throws JobDeferredError puts
 * its job back to `pending` and re-enqueues it after a delay, with its slot and
 * deployment lock free in between.
 *
 * These pin the window between the executor's throw and the deferral being
 * armed: the deployment lock is released first, then the `pending` row and the
 * job log are written (two awaits), and only then is the return timer armed. A
 * cancel or a discard landing inside that window must end the job cancelled —
 * not see it come back and run — and the deployment must read busy throughout.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RealStorageService } from '../../services/core/storage';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService, JobDeferredError } from '../../services/core/jobs';

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((r) => {
    open = r;
  });
  return { promise, open };
}

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('timeout waiting for condition');
}

/** The job row's own status (`cancelled` included, which the shared view reports as `failed`). */
async function rawStatus(jobs: RealJobService, id: string): Promise<string | undefined> {
  const repo = (jobs as unknown as { repo: { findById: (id: string) => Promise<{ status: string } | null> } }).repo;
  return (await repo.findById(id))?.status;
}

const DEFER_MESSAGE = 'SSO is not answering; retrying later';

describe('RealJobService deferral (#774)', () => {
  let dataRoot: string;
  let database: RealDatabaseService;
  let logging: RealLoggingService;

  beforeEach(async () => {
    dataRoot = mkdtempSync(join(tmpdir(), 'hola-jobs-defer-'));
    const storage = new RealStorageService({ holaDir: dataRoot });
    database = new RealDatabaseService(storage);
    await database.initialize();
    logging = new RealLoggingService(storage);
  });

  afterEach(() => {
    rmSync(dataRoot, { recursive: true, force: true });
  });

  /** A job service whose executor defers every run, with the return timer captured. */
  function deferringService() {
    const jobs = new RealJobService(database, logging);
    let runs = 0;
    jobs.setExecutor(async () => {
      runs++;
      throw new JobDeferredError(DEFER_MESSAGE, 60_000);
    });
    const armed: Array<() => void> = [];
    jobs.deferScheduler = (fn) => {
      armed.push(fn);
      return setTimeout(() => undefined, 0);
    };
    return { jobs, armed, runs: () => runs };
  }

  it('a deferred job returns to pending, keeps its deployment busy, and runs again when its timer fires', async () => {
    const { jobs, armed, runs } = deferringService();
    const job = await jobs.createJob({ type: 'restart', deploymentId: 'dep-a' });
    await waitFor(() => armed.length === 1);
    expect((await jobs.getJob(job.id))?.status).toBe('queued');
    expect(jobs.isDeploymentBusy('dep-a')).toBe(true);

    armed.shift()!();
    await waitFor(() => armed.length === 1);
    expect(runs()).toBe(2);
  });

  it('the deployment reads busy while the deferral is being recorded', async () => {
    const { jobs, armed } = deferringService();
    const hold = gate();
    const reached = gate();
    const logJob = logging.logJob.bind(logging);
    logging.logJob = async (id, level, message, metadata) => {
      if (message === DEFER_MESSAGE) {
        reached.open();
        await hold.promise;
      }
      return logJob(id, level, message, metadata);
    };

    await jobs.createJob({ type: 'restart', deploymentId: 'dep-b' });
    await reached.promise;
    // The lock is free and the job is in neither the queue nor (yet) armed, but
    // it has not finished: a promote or rollback decided now would run under it.
    expect(jobs.isDeploymentBusy('dep-b')).toBe(true);
    hold.open();
    await waitFor(() => armed.length === 1);
    expect(jobs.isDeploymentBusy('dep-b')).toBe(true);
  });

  it('a job cancelled (read pending) while its deferral is recorded ends cancelled and never runs again', async () => {
    const { jobs, armed, runs } = deferringService();
    const hold = gate();
    const reached = gate();
    const logJob = logging.logJob.bind(logging);
    logging.logJob = async (id, level, message, metadata) => {
      if (message === DEFER_MESSAGE) {
        reached.open();
        await hold.promise;
      }
      return logJob(id, level, message, metadata);
    };

    const job = await jobs.createJob({ type: 'restart', deploymentId: 'dep-c' });
    await reached.promise; // the row already reads `pending`
    await jobs.cancelJob(job.id);
    hold.open();

    await waitFor(async () => (await rawStatus(jobs, job.id)) === 'cancelled');
    for (const fire of armed.splice(0)) fire();
    await new Promise((r) => setTimeout(r, 50));
    expect(runs()).toBe(1);
    expect(await rawStatus(jobs, job.id)).toBe('cancelled');
    expect(jobs.isDeploymentBusy('dep-c')).toBe(false);
  });

  it('a job cancelled (read running) before its pending row is written ends cancelled and never runs again', async () => {
    const { jobs, armed, runs } = deferringService();
    const hold = gate();
    const reached = gate();
    const repo = (jobs as unknown as { repo: { update: (id: string, u: { status?: string }) => Promise<unknown> } })
      .repo;
    const update = repo.update.bind(repo);
    repo.update = async (id, u) => {
      if (u.status === 'pending') {
        reached.open();
        await hold.promise;
      }
      return update(id, u);
    };

    const job = await jobs.createJob({ type: 'restart', deploymentId: 'dep-d' });
    await reached.promise; // the row still reads `running`: cancel only raises the flag
    await jobs.cancelJob(job.id);
    hold.open();

    await waitFor(async () => (await rawStatus(jobs, job.id)) === 'cancelled');
    for (const fire of armed.splice(0)) fire();
    await new Promise((r) => setTimeout(r, 50));
    expect(runs()).toBe(1);
    expect(await rawStatus(jobs, job.id)).toBe('cancelled');
    expect(jobs.isDeploymentBusy('dep-d')).toBe(false);
  });

  it('a discard (forced delete) while the deferral is recorded ends it cancelled and never runs again', async () => {
    const { jobs, armed, runs } = deferringService();
    const hold = gate();
    const reached = gate();
    const logJob = logging.logJob.bind(logging);
    logging.logJob = async (id, level, message, metadata) => {
      if (message === DEFER_MESSAGE) {
        reached.open();
        await hold.promise;
      }
      return logJob(id, level, message, metadata);
    };

    const job = await jobs.createJob({ type: 'restart', deploymentId: 'dep-e' });
    await reached.promise;
    await jobs.discardDeploymentJobs('dep-e');
    hold.open();

    await waitFor(async () => (await rawStatus(jobs, job.id)) === 'cancelled');
    for (const fire of armed.splice(0)) fire();
    await new Promise((r) => setTimeout(r, 50));
    expect(runs()).toBe(1);
    expect(await rawStatus(jobs, job.id)).toBe('cancelled');
    expect(jobs.isDeploymentBusy('dep-e')).toBe(false);
  });
});
