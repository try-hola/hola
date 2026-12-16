/**
 * #687: a job that reads as finished must already have released its deployment.
 *
 * A client polls a job until it reads terminal, then issues the next operation
 * on the same deployment (a rollback after a failed promote, a stop after a
 * start). If the deployment lock is still held at that moment the client gets a
 * spurious DEPLOYMENT_BUSY for work that has finished. The job service used to
 * release the lock only after the terminal status write, the notification AND
 * an awaited job-log write.
 *
 * Each test holds the job at a known step — the terminal job-log write, which
 * runs after the status write — behind a gate the test controls, so nothing
 * here depends on how fast that write is.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RealStorageService } from '../../services/core/storage';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService, JobCancelledError, type JobExecutor } from '../../services/core/jobs';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** Holds the job-log write whose message is `message` until `open()`; `entered` resolves when it is reached. */
class GatedLogging extends RealLoggingService {
  private gates = new Map<string, { entered: ReturnType<typeof deferred<void>>; gate: ReturnType<typeof deferred<void>> }>();

  hold(message: string) {
    const entry = { entered: deferred(), gate: deferred() };
    this.gates.set(message, entry);
    return { entered: entry.entered.promise, open: () => entry.gate.resolve() };
  }

  openAll(): void {
    for (const entry of this.gates.values()) entry.gate.resolve();
  }

  override async logJob(...args: Parameters<RealLoggingService['logJob']>): Promise<void> {
    const entry = this.gates.get(args[2]);
    if (entry) {
      this.gates.delete(args[2]);
      entry.entered.resolve();
      await entry.gate.promise;
    }
    return super.logJob(...args);
  }
}

describe('RealJobService releases the deployment before a job reads as finished (#687)', () => {
  let dataRoot: string;
  let database: RealDatabaseService;
  let logging: GatedLogging;
  let jobs: RealJobService;
  const prevConcurrency = process.env.HOLA_JOBS_CONCURRENCY;

  beforeEach(async () => {
    process.env.HOLA_JOBS_CONCURRENCY = '1'; // one slot: the next dispatch proves the previous job's `finally` ran
    dataRoot = mkdtempSync(join(tmpdir(), 'hola-release-order-'));
    const storage = new RealStorageService({ holaDir: dataRoot });
    database = new RealDatabaseService(storage);
    await database.initialize();
    logging = new GatedLogging(storage);
    jobs = new RealJobService(database, logging);
  });

  afterEach(() => {
    logging.openAll();
    if (prevConcurrency === undefined) delete process.env.HOLA_JOBS_CONCURRENCY; else process.env.HOLA_JOBS_CONCURRENCY = prevConcurrency;
    rmSync(dataRoot, { recursive: true, force: true });
  });

  /** Whether the deployment lock is free right now: a zero-wait exclusive run either gets it or not. */
  async function lockIsFree(deploymentId: string): Promise<boolean> {
    return (await jobs.tryRunExclusive(deploymentId, 0, async () => undefined)).ran;
  }

  const outcomes: Array<{ name: string; executor: JobExecutor; status: string; message: string }> = [
    { name: 'failed', executor: async () => { throw new Error('pull failed: no space left on device'); }, status: 'failed', message: 'Job failed' },
    { name: 'completed', executor: async () => true, status: 'completed', message: 'Job completed' },
    { name: 'cancelled', executor: async () => { throw new JobCancelledError(); }, status: 'cancelled', message: 'Job cancelled' },
  ];

  for (const outcome of outcomes) {
    it(`a ${outcome.name} job is not busy once it reads ${outcome.status}, while its job log is still being written`, async () => {
      jobs.setExecutor(outcome.executor);
      const terminalLog = logging.hold(outcome.message);

      const job = await jobs.createJob({ type: 'update', deploymentId: 'dep-a' });
      // The terminal log write follows the status write, so the row is terminal now
      // and the job's own bookkeeping is parked.
      await terminalLog.entered;

      expect((await jobs.getJob(job.id))?.status as string).toBe(outcome.status);
      expect(jobs.isDeploymentBusy('dep-a')).toBe(false);
      expect(await lockIsFree('dep-a')).toBe(true);

      terminalLog.open();
    });
  }

  it('a queued successor for the same deployment waits until its predecessor reads finished', async () => {
    // A free slot, so only the per-deployment partition can hold the successor back.
    process.env.HOLA_JOBS_CONCURRENCY = '2';
    jobs = new RealJobService(database, logging);
    const started: string[] = [];
    jobs.setExecutor(async (ctx) => {
      started.push(ctx.job.id);
      return true;
    });
    const terminalLog = logging.hold('Job completed');

    const first = await jobs.createJob({ type: 'update', deploymentId: 'dep-a' });
    await terminalLog.entered;
    const second = await jobs.createJob({ type: 'restart', deploymentId: 'dep-a' });

    // `createJob` dispatches synchronously when it can, and a dispatched job holds
    // the lock from that moment — so a free lock here means `second` was held back.
    expect(await lockIsFree('dep-a')).toBe(true);
    expect((await jobs.getJob(second.id))?.status).toBe('queued');
    expect(jobs.isDeploymentBusy('dep-a')).toBe(true); // queued work is busy, as before

    terminalLog.open();
    const secondDone = deferred();
    const sub = jobs.onJobUpdate(second.id, (u) => { if (u.status === 'completed') secondDone.resolve(); });
    await secondDone.promise;
    sub.unsubscribe();
    expect(started).toEqual([first.id, second.id]);
  });

  it('a holder that took the lock during the early-release window keeps it when the old job finishes its bookkeeping', async () => {
    const other = deferred();
    jobs.setExecutor(async (ctx) => {
      if (ctx.payload.deploymentId === 'dep-other') {
        other.resolve();
        return true;
      }
      throw new Error('pull failed');
    });
    const terminalLog = logging.hold('Job failed');

    await jobs.createJob({ type: 'update', deploymentId: 'dep-a' });
    await terminalLog.entered;
    expect(jobs.isDeploymentBusy('dep-a')).toBe(false);

    // Out-of-queue work takes the freed lock while the old job is still parked.
    const holderIn = deferred();
    const holderGate = deferred();
    const holder = jobs.runExclusive('dep-a', async () => {
      holderIn.resolve();
      await holderGate.promise;
    });
    await holderIn.promise;
    expect(jobs.isDeploymentBusy('dep-a')).toBe(true);

    // One concurrency slot, still counted for the parked job: `dep-other` can only
    // start from that job's `finally`, after it would have released the lock.
    await jobs.createJob({ type: 'install', deploymentId: 'dep-other' });
    terminalLog.open();
    await other.promise;

    expect(jobs.isDeploymentBusy('dep-a')).toBe(true);
    expect(await lockIsFree('dep-a')).toBe(false);

    holderGate.resolve();
    await holder;
    expect(jobs.isDeploymentBusy('dep-a')).toBe(false);
    expect(await lockIsFree('dep-a')).toBe(true);
  });
});
