/**
 * Spec 014 FR-040 / SC-005 (#573): a job whose executor never settles must not
 * occupy its concurrency slot forever.
 *
 * The deadline timer is captured through `deadlineScheduler` and fired by the
 * test, so nothing here waits on a wall clock.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RealStorageService } from '../../services/core/storage';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService, type JobContext } from '../../services/core/jobs';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timeout waiting for condition');
}

describe('RealJobService per-job deadline', () => {
  let dataRoot: string;
  let jobs: RealJobService;
  let fireDeadline: Map<string, () => void>;
  const prevConcurrency = process.env.HOLA_JOBS_CONCURRENCY;
  const prevDeadline = process.env.HOLA_JOB_DEADLINE_MS;

  beforeEach(async () => {
    process.env.HOLA_JOBS_CONCURRENCY = '1'; // one slot: a stuck job would block everything
    delete process.env.HOLA_JOB_DEADLINE_MS;
    dataRoot = mkdtempSync(join(tmpdir(), 'hola-deadline-'));
    const storage = new RealStorageService({ holaDir: dataRoot });
    const database = new RealDatabaseService(storage);
    await database.initialize();
    jobs = new RealJobService(database, new RealLoggingService(storage));
    fireDeadline = new Map();
    let current = '';
    jobs.deadlineScheduler = (fn) => {
      fireDeadline.set(current, fn);
      return setTimeout(() => undefined, 1 << 30);
    };
    // Tag each armed deadline with the job that armed it.
    const original = jobs.setExecutor.bind(jobs);
    jobs.setExecutor = (exec) => original(async (ctx: JobContext) => { current = ctx.job.id; return exec(ctx); });
  });

  afterEach(() => {
    if (prevConcurrency === undefined) delete process.env.HOLA_JOBS_CONCURRENCY; else process.env.HOLA_JOBS_CONCURRENCY = prevConcurrency;
    if (prevDeadline === undefined) delete process.env.HOLA_JOB_DEADLINE_MS; else process.env.HOLA_JOB_DEADLINE_MS = prevDeadline;
    rmSync(dataRoot, { recursive: true, force: true });
  });

  it('fails a never-settling job, frees its slot for another deployment, and keeps the same deployment serialized', async () => {
    const stuck = deferred<boolean>();
    const started: string[] = [];
    jobs.setExecutor(async (ctx) => {
      started.push(String(ctx.payload.deploymentId));
      if (ctx.payload.deploymentId === 'dep-stuck' && !started.slice(0, -1).includes('dep-stuck')) return stuck.promise;
      return true;
    });

    const a = await jobs.createJob({ type: 'install', deploymentId: 'dep-stuck' });
    await waitFor(() => fireDeadline.has(a.id));
    const b = await jobs.createJob({ type: 'install', deploymentId: 'dep-other' });
    const a2 = await jobs.createJob({ type: 'update', deploymentId: 'dep-stuck' });

    // One slot, held by the stuck job: nothing else may run yet.
    await new Promise((r) => setTimeout(r, 50));
    expect(started).toEqual(['dep-stuck']);

    fireDeadline.get(a.id)!();
    await waitFor(async () => (await jobs.getJob(a.id))?.status === 'failed');
    expect((await jobs.getJob(a.id))?.error).toMatch(/deadline/);

    // The slot is free: the other deployment's job runs to completion.
    await waitFor(async () => (await jobs.getJob(b.id))?.status === 'completed');
    // The stuck deployment's next job must still wait: its executor may still be touching the project.
    expect((await jobs.getJob(a2.id))?.status).toBe('queued');
    expect(jobs.isDeploymentBusy('dep-stuck')).toBe(true);

    // When the stuck executor finally settles — even successfully — the
    // recorded failure stands and the deployment's queue drains.
    stuck.resolve(true);
    await waitFor(async () => (await jobs.getJob(a2.id))?.status === 'completed');
    expect((await jobs.getJob(a.id))?.status).toBe('failed');
  });

  it('a job that finishes before its deadline is unaffected', async () => {
    jobs.setExecutor(async () => true);
    const j = await jobs.createJob({ type: 'install', deploymentId: 'dep-fast' });
    await waitFor(async () => (await jobs.getJob(j.id))?.status === 'completed');
    // Firing a stale deadline after completion changes nothing.
    fireDeadline.get(j.id)?.();
    await new Promise((r) => setTimeout(r, 30));
    expect((await jobs.getJob(j.id))?.status).toBe('completed');
  });

  it('HOLA_JOB_DEADLINE_MS=0 disables the deadline', async () => {
    process.env.HOLA_JOB_DEADLINE_MS = '0';
    jobs.setExecutor(async () => true);
    const j = await jobs.createJob({ type: 'install', deploymentId: 'dep-x' });
    await waitFor(async () => (await jobs.getJob(j.id))?.status === 'completed');
    expect(fireDeadline.has(j.id)).toBe(false);
  });
});
