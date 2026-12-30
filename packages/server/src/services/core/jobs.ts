/**
 * Job Service - Phase 5
 *
 * Persistent background job queue with bounded concurrency, progress updates,
 * retries/backoff, cancellation, and integration with LoggingService.
 */

import { getLogger } from '../../lib/logger';
import type { HealthCheckable, ServiceHealth } from './types';
import type { DatabaseService } from './database';
import { DatabaseJobRepository, type JobRepository, type JobEntity } from './repositories';
import type { LoggingService } from './logging';
import type { EventBus } from './event-bus';
import type { Job as SharedJob, JobStatus as SharedJobStatus, JobType as SharedJobType } from '@hola/shared';

// Simple in-process pub-sub for job updates
type Listener<T> = (event: T) => void;
class Bus<TopicKey, Payload> {
  private listeners = new Map<string, Set<Listener<Payload>>>();
  private key(topic: TopicKey): string {
    return String(topic);
  }
  emit(topic: TopicKey, payload: Payload) {
    this.listeners.get(this.key(topic))?.forEach((fn) => fn(payload));
  }
  on(topic: TopicKey, listener: Listener<Payload>) {
    const k = this.key(topic);
    if (!this.listeners.has(k)) this.listeners.set(k, new Set());
    this.listeners.get(k)!.add(listener);
    return {
      unsubscribe: () => {
        const s = this.listeners.get(k);
        if (!s) return;
        s.delete(listener);
        if (s.size === 0) this.listeners.delete(k);
      },
    };
  }
}

export type JobUpdate = { id: string; status: SharedJobStatus; progress?: number; finishedAt?: string };

/**
 * A mutex keyed by deployment id (F10).
 *
 * Lifecycle work for ONE deployment must never overlap — start/stop/restart/
 * promote/rollback/delete all act on the same Compose project, release pointer,
 * auth objects, routing entry and data root. Work for DIFFERENT deployments
 * must still run in parallel, which is why this is keyed rather than global: a
 * single lock would serialize a host's entire fleet behind one slow image pull.
 *
 * Two acquisition modes, deliberately:
 *   - `tryAcquire` — non-blocking, used by the job dispatcher, which skips a
 *     busy deployment and dispatches a different one instead (so a queued job
 *     for a busy deployment never consumes a concurrency slot).
 *   - `acquire` — blocking + FIFO, used by work that runs OUTSIDE the queue
 *     (`deleteDeployment`'s in-line teardown, `promote`'s pre-upgrade capture).
 *     That is the gap the finding names: "limiting global concurrency is not
 *     enough when delete also performs work directly".
 *
 * Release hands the key straight to the next FIFO waiter without clearing
 * `held`, so a waiter can never be overtaken by the dispatcher.
 */
export class DeploymentLocks {
  private held = new Set<string>();
  private waiters = new Map<string, Array<() => void>>();

  isHeld(key: string): boolean {
    return this.held.has(key);
  }

  /** True if the key was free and is now held by the caller. */
  tryAcquire(key: string): boolean {
    if (this.held.has(key)) return false;
    this.held.add(key);
    return true;
  }

  acquire(key: string): Promise<void> {
    if (this.tryAcquire(key)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const queue = this.waiters.get(key) ?? [];
      queue.push(resolve);
      this.waiters.set(key, queue);
    });
  }

  release(key: string): void {
    const queue = this.waiters.get(key);
    const next = queue?.shift();
    if (queue && queue.length === 0) this.waiters.delete(key);
    if (next) {
      next(); // direct hand-off: `held` stays set for the waiter
      return;
    }
    this.held.delete(key);
  }

  async runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    await this.acquire(key);
    try {
      return await fn();
    } finally {
      this.release(key);
    }
  }

  /**
   * Acquire `key` waiting at most `waitMs` (spec 014, FR-010/FR-012). `0` never
   * waits. On timeout the waiter is REMOVED from the FIFO before resolving
   * `false`, so a later `release` can never hand the key to a caller that has
   * already given up — that would leak the lock for good.
   */
  acquireWithin(key: string, waitMs: number): Promise<boolean> {
    if (this.tryAcquire(key)) return Promise.resolve(true);
    if (waitMs <= 0) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const queue = this.waiters.get(key) ?? [];
      const waiter = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        const current = this.waiters.get(key);
        const index = current?.indexOf(waiter) ?? -1;
        if (current && index !== -1) {
          current.splice(index, 1);
          if (current.length === 0) this.waiters.delete(key);
        }
        resolve(false);
      }, waitMs);
      queue.push(waiter);
      this.waiters.set(key, queue);
    });
  }

  /** {@link runExclusive} with a bounded wait; `{ ran: false }` when the key could not be had in time. */
  async tryRunExclusive<T>(key: string, waitMs: number, fn: () => Promise<T>): Promise<TryRunResult<T>> {
    if (!(await this.acquireWithin(key, waitMs))) return { ran: false };
    try {
      return { ran: true, value: await fn() };
    } finally {
      this.release(key);
    }
  }
}

const DEADLINE_EXCEEDED: unique symbol = Symbol('deadline-exceeded');

/** Outcome of {@link JobService.tryRunExclusive}. */
export type TryRunResult<T> = { ran: true; value: T } | { ran: false };

/**
 * Per-job wall-clock deadline (spec 014, FR-040, #573). A job whose executor
 * never settles — the observed case is a pull that filled the disk and whose
 * `await` never returned — used to hold one of `HOLA_JOBS_CONCURRENCY` (default
 * 2) slots until the process restarted, and two of them stalled the whole host.
 * `0` disables. Two hours is well past the longest legitimate job (a 30-minute
 * pull, a 15-minute `up`, a restore).
 */
export const DEFAULT_JOB_DEADLINE_MS = 2 * 60 * 60 * 1000;

export function jobDeadlineMs(): number {
  const raw = process.env.HOLA_JOB_DEADLINE_MS?.trim();
  if (!raw) return DEFAULT_JOB_DEADLINE_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_JOB_DEADLINE_MS;
}

/**
 * Thrown by an executor (or a cooperative checkpoint) to signal that a job was
 * cancelled mid-flight, as opposed to failing. The job service records it as
 * `cancelled` rather than `failed`.
 */
export class JobCancelledError extends Error {
  constructor() {
    super('Job cancelled');
    this.name = 'JobCancelledError';
  }
}

/** A job an executor deferred, waiting to re-enter the queue; `timer` once its return is armed. */
type DeferredEntry = { deploymentId?: string; timer?: ReturnType<typeof setTimeout> };

/**
 * Thrown by an executor whose job cannot run YET (#774): a dependency it needs
 * (the SSO backend) is not answering, and nothing has been touched. The job
 * service puts the job back in the queue, `queued` again, and dispatches it after
 * `delayMs`, with its concurrency slot and deployment lock free in between, so the
 * wait holds up nothing else. The message is written to the job log.
 */
export class JobDeferredError extends Error {
  constructor(
    message: string,
    readonly delayMs: number,
  ) {
    super(message);
    this.name = 'JobDeferredError';
  }
}

export interface CreateJobParams {
  type: SharedJobType;
  payload?: Record<string, unknown>;
  deploymentId?: string;
}

/** Context handed to a job executor for logging, progress, and cancellation. */
export interface JobContext {
  job: SharedJob;
  payload: Record<string, unknown>;
  log(level: 'info' | 'warn' | 'error' | 'debug', message: string, metadata?: Record<string, unknown>): Promise<void>;
  setProgress(percent: number): Promise<void>;
  isCancelled(): boolean;
}

/**
 * Performs the real work for a job. Returns `true` if it handled the job (so the
 * service skips the simulated fallback), `false`/`undefined` to fall back.
 * Throwing marks the job failed.
 */
export type JobExecutor = (ctx: JobContext) => Promise<boolean | void>;

export interface JobService extends HealthCheckable {
  createJob(params: CreateJobParams): Promise<SharedJob>;
  cancelJob(id: string): Promise<void>;
  getJob(id: string): Promise<SharedJob | null>;
  listJobs(filter?: { deploymentId?: string; status?: SharedJobStatus }): Promise<SharedJob[]>;
  /** Remove finished (completed/failed/cancelled) jobs, optionally scoped to one
   *  deployment and/or a single terminal status. Never removes running/queued
   *  jobs. Returns the number of jobs removed. */
  clearJobs(filter?: { deploymentId?: string; status?: SharedJobStatus }): Promise<number>;
  onJobUpdate(jobId: string, listener: Listener<JobUpdate>): { unsubscribe(): void };
  /** Register the executor that performs real work for jobs (e.g. Compose lifecycle). */
  setExecutor(executor: JobExecutor): void;
  /**
   * True while this deployment has lifecycle work queued or running (F10) — the
   * signal `executeAction`/`promote`/`rollback`/`deleteDeployment` use to refuse
   * a second, state-carrying operation rather than let it queue behind one that
   * will change the state it was decided against.
   *
   * Point-in-time and therefore advisory: it exists for the OPERATOR (a clear
   * 409 instead of a surprise), never as the safety property. The guarantee is
   * {@link runExclusive} + the dispatcher's own per-deployment partitioning.
   */
  isDeploymentBusy(deploymentId: string): boolean;
  /**
   * Run `fn` holding this deployment's lifecycle lock — for work that does NOT
   * go through the queue (delete's in-line teardown, promote's pre-upgrade
   * capture). Serializes against dispatched jobs for the same deployment and
   * against other callers; work for other deployments is unaffected.
   */
  runExclusive<T>(deploymentId: string, fn: () => Promise<T>): Promise<T>;
  /**
   * {@link runExclusive}, but giving up after `waitMs` (`0`: never wait) and
   * reporting `{ ran: false }` instead of running `fn` (spec 014, FR-010). For
   * work that must not hold anything while it waits — the backup broker takes
   * one participant's lock at a time with this, so it can never be part of a
   * lock-order cycle.
   */
  tryRunExclusive<T>(deploymentId: string, waitMs: number, fn: () => Promise<T>): Promise<TryRunResult<T>>;
  /**
   * Drop every still-queued job for a deployment and flag any running one for
   * cancellation. Called when the deployment is being removed: a job that
   * outlives its deployment finds no record, falls through to the simulated
   * executor and reports `completed` having done nothing.
   */
  discardDeploymentJobs(deploymentId: string): Promise<void>;
  /**
   * The jobs THIS process failed at startup because the previous one died
   * while they were running (F11), with their payloads — what the deployment
   * service needs to settle a deployment whose operation was cut short
   * (spec 014, #655). Empty for a clean start.
   */
  interruptedAtStartup(): Promise<readonly InterruptedJob[]>;
  /**
   * Replace the payload of a job that has not started (#672). For a caller
   * that creates a job BEFORE the state change it describes, so the job is the
   * durable record of that change, and completes the payload once the change
   * is made. Refused (returns false) once the job has left `queued`: a running
   * executor has already read its payload. Both real services implement it; a
   * test double that keeps no payloads may leave it out.
   */
  replacePendingPayload?(id: string, payload: Record<string, unknown>): Promise<boolean>;
  /**
   * The payload of a job that has not started, or undefined once it has left
   * `queued` (#792): what a restart reads to pin, before anything else can
   * change the record, what a job left incomplete by the previous process will
   * settle against. A test double that keeps no payloads may leave it out.
   */
  pendingPayload?(id: string): Promise<Record<string, unknown> | undefined>;
  /**
   * Called once a job has been failed by its deadline (#573), after the failure
   * is recorded, so the owner of what the job was changing can say so too: the
   * job service cannot reach a deployment record. Best effort; never awaited by
   * the queue. The job's executor may still be running.
   */
  setDeadlineListener?(listener: (job: InterruptedJob) => void | Promise<void>): void;
}

/** A job the previous process left `running`, failed by startup recovery. */
export interface InterruptedJob {
  id: string;
  deploymentId?: string;
  payload: Record<string, unknown>;
  /**
   * When the job started running (its creation time when no start was
   * recorded): anything it asked Docker to do happened after this (#849).
   */
  startedAt?: string;
}

// Job states that are safe to clear — never a queued/running job.
const TERMINAL_JOB_STATUSES: JobEntity['status'][] = ['completed', 'failed', 'cancelled'];

function toShared(job: JobEntity): SharedJob {
  return {
    id: job.id,
    type: job.type as SharedJobType,
    status: (job.status === 'pending' ? 'queued' : job.status) as SharedJobStatus,
    startedAt: (job.startedAt ?? job.createdAt).toISOString(),
    finishedAt: job.completedAt?.toISOString(),
    progress: job.progress,
    deploymentId: (job.payload?.deploymentId as string | undefined) || undefined,
    // Carry the failure reason out. It was always recorded on the entity and
    // then dropped here, leaving the UI with a failed job and no explanation.
    ...(job.error ? { error: job.error } : {}),
  };
}

export class RealJobService implements JobService {
  private logger = getLogger().child({ service: 'RealJobService' });
  private db: DatabaseService;
  private repo: JobRepository;
  private logging: LoggingService;
  private queue: Array<{ id: string; deploymentId?: string }> = [];
  private locks = new DeploymentLocks();
  private running = 0;
  private maxConcurrency = Number(process.env.HOLA_JOBS_CONCURRENCY || 2);
  private bus = new Bus<string, JobUpdate>();
  private started = false;
  /** Filled once, by `recoverAndStart`; see `interruptedAtStartup`. */
  private readonly interrupted: InterruptedJob[] = [];
  /** In-flight startup recovery, shared by concurrent callers (F11). */
  private startup?: Promise<void>;
  private cancelled = new Set<string>();
  private maxRetries = Number(process.env.HOLA_JOBS_MAX_RETRIES || 0);
  private baseBackoffMs = Number(process.env.HOLA_JOBS_BACKOFF_MS || 500);
  private executor?: JobExecutor;
  private deadlineListener?: (job: InterruptedJob) => void | Promise<void>;

  constructor(
    db: DatabaseService,
    logging: LoggingService,
    private eventBus?: EventBus,
  ) {
    this.db = db;
    this.repo = new DatabaseJobRepository(this.db);
    this.logging = logging;
  }

  setDeadlineListener(listener: (job: InterruptedJob) => void | Promise<void>): void {
    this.deadlineListener = listener;
  }

  setExecutor(executor: JobExecutor): void {
    this.executor = executor;
  }

  /**
   * Emit a job state change to the per-job bus (existing per-id subscribers, e.g.
   * the job log stream) AND, when wired, to the global event bus that backs the
   * dashboard-wide `/api/events` stream (#291) — so list views see the transition
   * without polling.
   */
  private notify(id: string, update: JobUpdate): void {
    this.bus.emit(id, update);
    this.eventBus?.emit({
      type: 'job_update',
      data: { jobId: id, status: update.status, progress: update.progress, finishedAt: update.finishedAt },
    });
  }

  private enqueue(id: string, deploymentId?: string) {
    this.queue.push({ id, ...(deploymentId ? { deploymentId } : {}) });
    this.tick();
  }

  /**
   * Dispatch the next runnable job (F10).
   *
   * "Runnable" is no longer simply "first in the queue": a job whose deployment
   * already has work in flight is SKIPPED, not waited on, so it neither runs
   * concurrently with its sibling nor blocks an unrelated deployment behind it.
   * That is the whole partition — per-deployment serialization with
   * cross-deployment parallelism preserved up to `maxConcurrency`. Jobs with no
   * deployment (the contract broker's fleet-wide prepare) are never partitioned.
   *
   * A deployment whose previous job is still {@link settling} is skipped the
   * same way: its lock is already free, but the predecessor's row does not yet
   * read terminal, and the successor must not start ahead of that write.
   */
  private tick() {
    while (this.running < this.maxConcurrency) {
      const index = this.queue.findIndex(
        (e) => !e.deploymentId || (!this.locks.isHeld(e.deploymentId) && !this.settling.has(e.deploymentId)),
      );
      if (index === -1) return;
      const [entry] = this.queue.splice(index, 1);
      if (entry.deploymentId) this.locks.tryAcquire(entry.deploymentId);
      this.runJob(entry.id, entry.deploymentId).catch((err) => {
        this.logger.error('Job execution crashed', err as Error, { jobId: entry.id });
      });
    }
  }

  isDeploymentBusy(deploymentId: string): boolean {
    return (
      this.locks.isHeld(deploymentId) ||
      this.queue.some((e) => e.deploymentId === deploymentId) ||
      [...this.deferred.values()].some((d) => d.deploymentId === deploymentId)
    );
  }

  /**
   * Schedules a deferred job's return to the queue. A field so tests can
   * capture and fire it deterministically, like {@link deadlineScheduler}.
   */
  deferScheduler = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(fn, ms);
  /** Jobs an executor deferred (#774), waiting to re-enter the queue. Still `pending` in the table. */
  private deferred = new Map<string, DeferredEntry>();

  /** Drop a deferred job's pending return to the queue; true if it was deferred. */
  private dropDeferred(id: string): boolean {
    const entry = this.deferred.get(id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.deferred.delete(id);
    return true;
  }

  runExclusive<T>(deploymentId: string, fn: () => Promise<T>): Promise<T> {
    return this.locks.runExclusive(deploymentId, fn).finally(() => this.tick());
  }

  tryRunExclusive<T>(deploymentId: string, waitMs: number, fn: () => Promise<T>): Promise<TryRunResult<T>> {
    return this.locks.tryRunExclusive(deploymentId, waitMs, fn).finally(() => this.tick());
  }

  /**
   * Arms a job's deadline. A field so tests can capture and fire it
   * deterministically instead of waiting on a wall clock (FR-040).
   */
  deadlineScheduler = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(fn, ms);
  /** Jobs failed by the deadline whose executor has not settled yet. */
  private expired = new Set<string>();
  /**
   * Jobs whose concurrency slot the deadline already released. Separate from
   * `expired` because the executor may settle (clearing `expired`) before
   * `runJob`'s `finally` runs; that `finally` must still not release twice.
   */
  private slotReleased = new Set<string>();
  /**
   * Deployments whose job has released the deployment lock but is still
   * writing its terminal status and log (#687). Never part of
   * {@link isDeploymentBusy} — that is the point of releasing early — but the
   * dispatcher holds the deployment's next queued job back until it clears.
   */
  private settling = new Set<string>();

  async discardDeploymentJobs(deploymentId: string): Promise<void> {
    const queued = this.queue.filter((e) => e.deploymentId === deploymentId);
    this.queue = this.queue.filter((e) => e.deploymentId !== deploymentId);
    for (const [id, entry] of [...this.deferred]) {
      if (entry.deploymentId !== deploymentId) continue;
      this.dropDeferred(id);
      queued.push({ id, deploymentId });
    }
    for (const entry of queued) {
      this.cancelled.add(entry.id);
      await this.repo.updateStatus(entry.id, 'cancelled').catch(() => undefined);
      this.cancelled.delete(entry.id);
      this.notify(entry.id, { id: entry.id, status: 'failed', finishedAt: new Date().toISOString() });
    }
    // A job already running for this deployment is flagged for its next
    // cooperative checkpoint; a single long Compose call still can't be
    // interrupted, which is precisely why the non-forced delete path refuses to
    // run at all while one is in flight.
    const running = await this.repo.findByStatus('running').catch(() => []);
    for (const job of running) {
      if ((job.payload?.deploymentId as string | undefined) === deploymentId) this.cancelled.add(job.id);
    }
  }

  /**
   * Run one dispatched job to a terminal state.
   *
   * Release order (#687): every terminal path calls `releaseDeployment()`
   * BEFORE it writes the terminal status. The moment a reader can see
   * `completed`/`failed`/`cancelled` — a client polling the job, then issuing a
   * rollback or a stop — the deployment must already be free, or that client
   * gets a spurious DEPLOYMENT_BUSY for work that has finished. The lock used
   * to be released only in `finally`, after the status write, the notification
   * and an awaited job-log write, and that whole stretch was a 409 window.
   *
   * Releasing first opens the opposite, harmless window: the lock is free while
   * the row still reads `running`. The executor has settled by then, so nothing
   * acts on the Compose project any more; out-of-queue work (`runExclusive`)
   * may take the lock, and `finally` will not release it from under that new
   * holder because the release is idempotent per job. A QUEUED job for the same
   * deployment is held back by {@link settling} until this job's terminal
   * status and log are written, so a successor never starts — and never writes
   * its own `running` row or log — before its predecessor reads finished.
   *
   * The deadline path is exempt: there the lock belongs to the still-running
   * executor and is released by `raceDeadline` when it settles (F10).
   */
  private async runJob(id: string, deploymentId?: string) {
    this.running++;
    let ownsDeployment = Boolean(deploymentId);
    let settlingFor: string | undefined;
    const releaseDeployment = () => {
      if (!ownsDeployment || !deploymentId) return;
      ownsDeployment = false;
      // The deadline handed the lock to the executor's own settlement.
      if (this.slotReleased.has(id)) return;
      settlingFor = deploymentId;
      this.settling.add(deploymentId);
      this.locks.release(deploymentId);
    };
    try {
      if (this.cancelled.has(id)) {
        // If cancelled before start, mark and exit
        releaseDeployment();
        await this.repo.updateStatus(id, 'cancelled');
        this.cancelled.delete(id);
        this.notify(id, { id, status: 'failed', finishedAt: new Date().toISOString() });
        await this.logging.logJob(id, 'warn', 'Job cancelled before start');
        return;
      }
      // Transition to running
      await this.repo.updateStatus(id, 'running');
      this.notify(id, { id, status: 'running' });
      await this.logging.logJob(id, 'info', 'Job started');

      // Prefer the registered executor (real work, e.g. Compose lifecycle).
      if (this.executor) {
        const entity = await this.repo.findById(id);
        const ctx: JobContext = {
          job: toShared(entity!),
          payload: entity?.payload ?? {},
          log: (level, message, metadata) => this.logging.logJob(id, level, message, metadata),
          setProgress: async (percent) => {
            // A job failed by its deadline must not be reported `running` again.
            if (this.expired.has(id)) return;
            const p = Math.max(0, Math.min(100, Math.round(percent)));
            await this.repo.updateProgress(id, p);
            this.notify(id, { id, status: 'running', progress: p });
          },
          isCancelled: () => this.cancelled.has(id),
        };
        const handled = await this.raceDeadline(id, deploymentId, this.executor(ctx));
        if (handled === DEADLINE_EXCEEDED) return;
        if (handled) {
          releaseDeployment();
          await this.markCompleted(id);
          this.cancelled.delete(id);
          const finishedAt = new Date().toISOString();
          this.notify(id, { id, status: 'completed', progress: 100, finishedAt });
          await this.logging.logJob(id, 'info', 'Job completed');
          return;
        }
      }

      // Simulated steps with logs and progress (fallback for unhandled job types)
      const steps = ['Initializing task', 'Preparing environment', 'Executing operation', 'Finalizing'];

      for (let i = 0; i < steps.length; i++) {
        // Cooperative cancellation before each step
        if (this.cancelled.has(id)) {
          releaseDeployment();
          await this.repo.updateStatus(id, 'cancelled');
          this.cancelled.delete(id);
          const finishedAt = new Date().toISOString();
          this.notify(id, { id, status: 'failed', finishedAt });
          await this.logging.logJob(id, 'warn', 'Job cancelled', { step: i });
          return;
        }

        // Execute step with retry/backoff
        let attempt = 0;
        for (;;) {
          try {
            await this.sleep(1000 + Math.random() * 1000);
            // In a real system, the step operation could throw here
            break; // success
          } catch (stepErr) {
            attempt++;
            if (attempt > this.maxRetries) {
              throw stepErr;
            }
            await this.logging.logJob(id, 'warn', 'Step failed, retrying', { step: i, attempt });
            await this.backoff(attempt);
          }
        }

        const progress = Math.min(100, Math.floor(((i + 1) / steps.length) * 100));
        await this.repo.updateProgress(id, progress);
        this.notify(id, { id, status: 'running', progress });
        await this.logging.logJob(id, 'info', steps[i]);
      }

      releaseDeployment();
      await this.markCompleted(id);
      const finishedAt = new Date().toISOString();
      this.notify(id, { id, status: 'completed', progress: 100, finishedAt });
      await this.logging.logJob(id, 'info', 'Job completed');
    } catch (error) {
      releaseDeployment();
      if (error instanceof JobDeferredError && !this.cancelled.has(id)) {
        await this.deferJob(id, deploymentId, error);
        return;
      }
      const finishedAt = new Date().toISOString();
      // A deferral of a job cancelled while it ran ends it as cancelled: nothing ran.
      if (error instanceof JobCancelledError || error instanceof JobDeferredError) {
        await this.repo.updateStatus(id, 'cancelled');
        this.cancelled.delete(id);
        this.notify(id, { id, status: 'failed', finishedAt });
        await this.logging.logJob(id, 'warn', 'Job cancelled');
      } else {
        await this.repo.update(id, { status: 'failed', error: error instanceof Error ? error.message : String(error) });
        this.notify(id, { id, status: 'failed', finishedAt });
        await this.logging.logJob(id, 'error', 'Job failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      if (this.slotReleased.delete(id)) {
        // The deadline already failed this job and released its slot; its
        // deployment lock is released by `raceDeadline` once the executor
        // actually settles. Nothing to do here.
      } else {
        this.running--;
        // A no-op on every path that already released; covers a throw before
        // any terminal write was reached.
        releaseDeployment();
        // Executor settled: a late `cancelJob`/`discardDeploymentJobs` flag
        // (the row still read `running`) has nothing left to stop.
        this.cancelled.delete(id);
      }
      if (settlingFor) this.settling.delete(settlingFor);
      this.tick();
    }
  }

  /**
   * Put a job an executor deferred back to `pending` and re-enqueue it after its
   * delay (#774). Its slot and deployment lock are already free (the caller
   * released the lock; `finally` frees the slot), so other work runs meanwhile.
   * It stays visible to {@link isDeploymentBusy} and cancellable while it waits,
   * and a restart resumes it like any other pending job.
   */
  private async deferJob(id: string, deploymentId: string | undefined, error: JobDeferredError): Promise<void> {
    // Registered BEFORE the first await: the deployment lock is already free, so
    // from this instant the job must read busy, and a cancel or discard arriving
    // while the writes below are in flight must find it (and drop it) here.
    const entry: DeferredEntry = deploymentId ? { deploymentId } : {};
    this.deferred.set(id, entry);
    try {
      await this.repo.update(id, { status: 'pending', progress: 0 });
      this.notify(id, { id, status: 'queued', progress: 0 });
      await this.logging.logJob(id, 'warn', error.message, { retryInMs: error.delayMs });
    } catch (err) {
      if (this.deferred.get(id) === entry) this.deferred.delete(id);
      throw err;
    }
    // Cancelled while the deferral was recorded: either `cancelJob` read the row
    // `running` and only raised the flag (which `runJob`'s `finally` would clear),
    // or it/`discardDeploymentJobs` read `pending`, dropped the entry and wrote
    // `cancelled`, which the `pending` write above may have overwritten. Either
    // way nothing ran, and the job must end cancelled rather than come back.
    if (this.deferred.get(id) !== entry || this.cancelled.has(id)) {
      if (this.deferred.get(id) === entry) this.deferred.delete(id);
      await this.repo.updateStatus(id, 'cancelled');
      this.notify(id, { id, status: 'failed', finishedAt: new Date().toISOString() });
      await this.logging.logJob(id, 'warn', 'Job cancelled');
      return;
    }
    entry.timer = this.deferScheduler(
      () => {
        if (this.deferred.get(id) !== entry) return;
        this.deferred.delete(id);
        this.enqueue(id, deploymentId);
      },
      Math.max(0, error.delayMs),
    );
    // A pending retry is no reason to hold the process open (like the deadline timer).
    entry.timer?.unref?.();
  }

  /**
   * Race an executor against the job deadline (spec 014, FR-040, #573).
   *
   * On expiry the job is failed and its CONCURRENCY SLOT is released at once,
   * so other deployments' work proceeds — but its DEPLOYMENT LOCK is kept until
   * the executor really settles (see `runJob`'s `finally`). Releasing the lock
   * early would let a second job act on a Compose project the first may still
   * be touching, which is the F10 defect in a new place. A wedged deployment's
   * own later jobs therefore wait; force removal is the operator's way out.
   */
  private async raceDeadline<T>(
    id: string,
    deploymentId: string | undefined,
    work: Promise<T>,
  ): Promise<T | typeof DEADLINE_EXCEEDED> {
    const limit = jobDeadlineMs();
    if (limit <= 0) return work;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<typeof DEADLINE_EXCEEDED>((resolve) => {
      timer = this.deadlineScheduler(() => resolve(DEADLINE_EXCEEDED), limit);
      timer?.unref?.();
    });
    try {
      const winner = await Promise.race([work, deadline]);
      if (winner !== DEADLINE_EXCEEDED) return winner;
    } finally {
      clearTimeout(timer);
    }
    const minutes = Math.round(limit / 60000);
    const message = `Job exceeded its deadline of ${minutes} minute(s); its slot was released.`;
    // Bookkeeping first and synchronously: a failing status write below must
    // not leave the slot or the deployment lock held forever.
    this.expired.add(id);
    this.slotReleased.add(id);
    this.cancelled.add(id);
    this.running--;
    // The executor keeps running. When it settles, release the deployment lock
    // it was holding. Its late outcome goes to the job log only — never over the
    // failure the operator was already shown.
    const settle = (outcome: string) => {
      this.expired.delete(id);
      this.cancelled.delete(id);
      void this.logging
        .logJob(id, 'warn', `The executor settled after its deadline (${outcome}); its outcome was not recorded.`)
        .catch(() => undefined);
      if (deploymentId) this.locks.release(deploymentId);
      this.tick();
    };
    work.then(
      () => settle('success'),
      (err: unknown) => settle(err instanceof Error ? err.message : String(err)),
    );
    try {
      await this.repo.update(id, { status: 'failed', error: message });
      this.notify(id, { id, status: 'failed', finishedAt: new Date().toISOString() });
      await this.logging.logJob(id, 'error', message, deploymentId ? { deploymentId } : undefined);
    } catch (err) {
      this.logger.warn('Could not record a job deadline failure', {
        id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    if (this.deadlineListener) {
      const listener = this.deadlineListener;
      void (async () => {
        const entity = await this.repo.findById(id);
        await listener({ id, ...(deploymentId ? { deploymentId } : {}), payload: { ...(entity?.payload ?? {}) } });
      })().catch((err: unknown) => {
        this.logger.warn('Job deadline listener failed', {
          id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
    this.tick();
    return DEADLINE_EXCEEDED;
  }

  private async backoff(attempt: number) {
    const jitter = Math.random() * this.baseBackoffMs * 0.2;
    const ms = Math.min(30000, Math.round(this.baseBackoffMs * 2 ** (attempt - 1) + jitter));
    await this.sleep(ms);
  }

  /**
   * Run startup recovery exactly once, however many callers race for it (F11).
   *
   * Every public entry point opens with this, so on a cold service several can
   * be in flight at the same instant. The boolean alone was set only AFTER the
   * awaits, so each concurrent caller passed the guard and ran recovery again —
   * resuming the same pending jobs once per caller.
   *
   * The in-flight promise is NOT cached past settlement: it is cleared either
   * way, so a startup that failed before reaching `started` (only
   * `db.initialize()` can — recovery itself warns and continues, see
   * {@link recoverAndStart}) is retried by the next caller rather than
   * inherited as a permanently rejected promise. A transient DB error at boot
   * must not wedge the queue for the life of the process.
   */
  private ensureStarted(): Promise<void> {
    if (this.started) return Promise.resolve();
    if (!this.startup) {
      this.startup = this.recoverAndStart().finally(() => {
        this.startup = undefined;
      });
    }
    return this.startup;
  }

  /**
   * Reconcile the previous process's job table, then open scheduling (F11).
   *
   * Order is the correctness property, not a style choice. Resuming a pending
   * job dispatches it — `enqueue` calls `tick()` synchronously — and a
   * dispatched job's first act is to write itself `running`. So a recovery
   * that resumed first and then asked for "everything still `running`" got
   * back the very jobs it had just resumed, and failed them as restart orphans
   * while their executors were live: the deployment saw `Interrupted by server
   * restart` for work that was in fact proceeding, and the error survived onto
   * the row when it later completed.
   *
   * Both sets are therefore read BEFORE anything is scheduled, which is what
   * makes "still `running`" mean "left running by the process that died". The
   * `started` flag is raised in the same synchronous step as the first
   * `enqueue`, with no await between them, so no other caller can dispatch
   * into a half-reconciled table — and a job resumed here that re-enters
   * `ensureStarted` (an executor creating a follow-up job) short-circuits on
   * the flag instead of awaiting the promise it is running inside of.
   *
   * Resumed jobs go through the same `enqueue(id, deploymentId)` as fresh ones,
   * so F10's per-deployment partition applies to them unchanged: two resumed
   * jobs for one deployment serialize, jobs for different deployments resume in
   * parallel, and a deployment whose lock is held by out-of-queue work
   * (`runExclusive`) is skipped until that work releases it.
   *
   * Scope: this reconciles the JOB table only. A deployment the orphaned job was
   * midway through still reads `installing` in its own record, because only
   * `runLifecycleJob` ever clears that — the job service sits below the
   * deployment service and has no way to reach a deployment record. That half
   * belongs in `RealDeploymentService.loadFromStorage` and is tracked in #542.
   */
  private async recoverAndStart(): Promise<void> {
    await this.db.initialize();
    let pending: JobEntity[] = [];
    try {
      // Snapshots of the table as the previous process left it. Disjoint by
      // status, and both taken before the first dispatch.
      const orphaned = await this.repo.findByStatus('running');
      pending = await this.repo.findByStatus('pending');
      // Any job left 'running' was orphaned by a crash/restart — no executor is
      // driving it anymore — so fail it rather than leave the deployment wedged
      // showing an in-progress job that never resolves.
      for (const j of orphaned) {
        await this.repo.update(j.id, { status: 'failed', error: 'Interrupted by server restart' });
        const startedAt = j.startedAt ?? j.createdAt;
        this.interrupted.push({
          id: j.id,
          deploymentId: (j.payload?.deploymentId as string | undefined) || undefined,
          payload: { ...(j.payload ?? {}) },
          ...(startedAt ? { startedAt: new Date(startedAt).toISOString() } : {}),
        });
        this.notify(j.id, { id: j.id, status: 'failed', finishedAt: new Date().toISOString() });
        await this.logging.logJob(j.id, 'error', 'Job failed: interrupted by server restart');
      }
    } catch (e) {
      // Recovery is housekeeping: a failure here must not make the service
      // unusable for new work. `pending` is read before the orphan loop so a
      // mid-loop failure still resumes what it can.
      this.logger.warn('Failed to recover jobs on startup', { error: e instanceof Error ? e.message : String(e) });
    }
    // Scheduling opens here — nothing above this line may dispatch.
    this.started = true;
    for (const j of pending) {
      this.enqueue(j.id, (j.payload?.deploymentId as string | undefined) || undefined);
    }
  }

  /**
   * Finalize a job that succeeded, clearing any error the row carries (F11).
   *
   * A completed job that still reports a failure reason is a contradiction the
   * reader has no way to resolve — and it is exactly what a wrongly-recorded
   * failure leaves behind, since the success path only ever wrote `status`. The
   * clear is unconditional and rides the same write as the status, so it costs
   * no extra round trip and states the invariant rather than patching the one
   * case that produced it.
   */
  private async markCompleted(id: string): Promise<void> {
    await this.repo.update(id, { status: 'completed', completedAt: new Date(), error: '' });
  }

  async createJob(params: CreateJobParams): Promise<SharedJob> {
    await this.ensureStarted();
    const entity: Omit<JobEntity, 'id' | 'createdAt' | 'updatedAt'> = {
      type: params.type,
      status: 'pending',
      payload: { ...(params.payload || {}), deploymentId: params.deploymentId },
      progress: 0,
    };
    const created = await this.repo.create(entity);
    this.enqueue(created.id, params.deploymentId);
    return toShared(created);
  }

  async cancelJob(id: string): Promise<void> {
    const entity = await this.repo.findById(id);
    // Never overwrite a job that already reached a terminal state — doing so would
    // corrupt its recorded outcome (e.g. rewriting a 'completed' job to 'cancelled').
    if (!entity || entity.status === 'completed' || entity.status === 'failed' || entity.status === 'cancelled') {
      return;
    }
    // Flag for cooperative cancellation and drop it from the queue if still waiting.
    this.cancelled.add(id);
    this.queue = this.queue.filter((j) => j.id !== id);
    this.dropDeferred(id);
    if (entity.status === 'running') {
      // A running job is finalized by runJob once a cooperative checkpoint observes
      // the flag (it throws JobCancelledError) — writing a terminal status here would
      // be clobbered by the executor's own completion write. Best-effort: a single
      // long-running Compose call can't be interrupted, so cancellation only takes
      // effect at the next checkpoint.
      return;
    }
    // Not yet running: finalize now so a dequeued job doesn't sit pending forever.
    await this.repo.updateStatus(id, 'cancelled');
    this.cancelled.delete(id);
    this.notify(id, { id, status: 'failed', finishedAt: new Date().toISOString() });
  }

  async getJob(id: string): Promise<SharedJob | null> {
    await this.ensureStarted();
    const entity = await this.repo.findById(id);
    return entity ? toShared(entity) : null;
  }

  async replacePendingPayload(id: string, payload: Record<string, unknown>): Promise<boolean> {
    await this.ensureStarted();
    const entity = await this.repo.findById(id);
    if (!entity || entity.status !== 'pending') return false;
    // The deployment id rides in the payload (see `createJob`); it is not the caller's to change.
    await this.repo.update(id, { payload: { ...payload, deploymentId: entity.payload?.deploymentId } });
    return true;
  }

  async pendingPayload(id: string): Promise<Record<string, unknown> | undefined> {
    await this.ensureStarted();
    const entity = await this.repo.findById(id);
    if (!entity || entity.status !== 'pending') return undefined;
    return { ...(entity.payload ?? {}) };
  }

  async listJobs(filter?: { deploymentId?: string; status?: SharedJobStatus }): Promise<SharedJob[]> {
    await this.ensureStarted();
    let items: JobEntity[];
    if (filter?.status) {
      const statusMap: Record<SharedJobStatus, JobEntity['status']> = {
        queued: 'pending',
        running: 'running',
        completed: 'completed',
        failed: 'failed',
      } as const;
      items = await this.repo.findByStatus(statusMap[filter.status]);
    } else {
      items = await this.repo.findAll();
    }
    const mapped = items.map(toShared);
    return filter?.deploymentId ? mapped.filter((j) => j.deploymentId === filter.deploymentId) : mapped;
  }

  async interruptedAtStartup(): Promise<readonly InterruptedJob[]> {
    await this.ensureStarted();
    return [...this.interrupted];
  }

  async clearJobs(filter?: { deploymentId?: string; status?: SharedJobStatus }): Promise<number> {
    await this.ensureStarted();
    let statuses = TERMINAL_JOB_STATUSES;
    if (filter?.status) {
      const statusMap: Record<SharedJobStatus, JobEntity['status']> = {
        queued: 'pending',
        running: 'running',
        completed: 'completed',
        failed: 'failed',
      } as const;
      const mapped = statusMap[filter.status];
      // Only terminal statuses are clearable; a queued/running filter clears nothing.
      statuses = TERMINAL_JOB_STATUSES.includes(mapped) ? [mapped] : [];
    }
    let removed = 0;
    for (const status of statuses) {
      const jobs = await this.repo.findByStatus(status);
      for (const job of jobs) {
        if (filter?.deploymentId && (job.payload?.deploymentId as string | undefined) !== filter.deploymentId) {
          continue;
        }
        await this.repo.delete(job.id);
        removed++;
      }
    }
    if (removed > 0) this.logger.info('Cleared finished jobs', { removed, ...filter });
    return removed;
  }

  onJobUpdate(jobId: string, listener: Listener<JobUpdate>): { unsubscribe(): void } {
    return this.bus.on(jobId, listener);
  }

  async healthCheck(): Promise<ServiceHealth> {
    try {
      await this.ensureStarted();
      return { healthy: true, lastCheck: new Date() };
    } catch (e) {
      return { healthy: false, lastCheck: new Date(), error: e instanceof Error ? e.message : String(e) };
    }
  }

  private sleep(ms: number) {
    return new Promise((res) => setTimeout(res, ms));
  }
}

export class MockJobService implements JobService {
  private logger = getLogger().child({ service: 'MockJobService' });
  private bus = new Bus<string, JobUpdate>();
  private jobs = new Map<string, SharedJob>();
  private timers = new Map<string, NodeJS.Timeout>();

  constructor(private eventBus?: EventBus) {}

  /** Mirror of RealJobService.notify: per-job bus + the global event bus (#291). */
  private notify(id: string, update: JobUpdate): void {
    this.bus.emit(id, update);
    this.eventBus?.emit({
      type: 'job_update',
      data: { jobId: id, status: update.status, progress: update.progress, finishedAt: update.finishedAt },
    });
  }

  async createJob(params: CreateJobParams): Promise<SharedJob> {
    const id = crypto.randomUUID();
    const job: SharedJob = {
      id,
      type: params.type,
      status: 'queued',
      startedAt: new Date().toISOString(),
      progress: 0,
      deploymentId: params.deploymentId,
    };
    this.jobs.set(id, job);
    // Simulate progress
    let p = 0;
    if (process.env.NODE_ENV === 'test') {
      return job;
    }

    const timer = setInterval(() => {
      const j = this.jobs.get(id);
      if (!j) return clearInterval(timer);
      if (j.status !== 'running' && j.status !== 'queued') return clearInterval(timer);
      j.status = 'running';
      p = Math.min(100, p + 20);
      j.progress = p;
      this.notify(id, { id, status: 'running', progress: p });
      if (p >= 100) {
        j.status = 'completed';
        j.finishedAt = new Date().toISOString();
        this.notify(id, { id, status: 'completed', progress: 100, finishedAt: j.finishedAt });
        clearInterval(timer);
        this.timers.delete(id);
      }
    }, 1000);
    this.timers.set(id, timer);
    return job;
  }

  async cancelJob(id: string): Promise<void> {
    const j = this.jobs.get(id);
    if (j) {
      j.status = 'failed';
      j.finishedAt = new Date().toISOString();
      this.notify(id, { id, status: 'failed', finishedAt: j.finishedAt });
    }
    const timer = this.timers.get(id);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(id);
    }
  }

  async getJob(id: string): Promise<SharedJob | null> {
    return this.jobs.get(id) || null;
  }

  async listJobs(filter?: { deploymentId?: string; status?: SharedJobStatus }): Promise<SharedJob[]> {
    let items = Array.from(this.jobs.values());
    if (filter?.status) items = items.filter((j) => j.status === filter.status);
    if (filter?.deploymentId) items = items.filter((j) => j.deploymentId === filter.deploymentId);
    // Sort newest first
    return items.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  }

  async clearJobs(filter?: { deploymentId?: string; status?: SharedJobStatus }): Promise<number> {
    let removed = 0;
    for (const [id, j] of this.jobs) {
      // Only finished jobs are clearable (the mock models completed/failed).
      if (j.status !== 'completed' && j.status !== 'failed') continue;
      if (filter?.status && j.status !== filter.status) continue;
      if (filter?.deploymentId && j.deploymentId !== filter.deploymentId) continue;
      const timer = this.timers.get(id);
      if (timer) {
        clearInterval(timer);
        this.timers.delete(id);
      }
      this.jobs.delete(id);
      removed++;
    }
    return removed;
  }

  onJobUpdate(jobId: string, listener: Listener<JobUpdate>): { unsubscribe(): void } {
    return this.bus.on(jobId, listener);
  }

  setExecutor(): void {
    // Mock jobs do not run an executor (test mode resolves jobs synthetically).
  }

  /**
   * Always idle. The mock never dispatches anything — in `NODE_ENV=test` a
   * created job stays `queued` forever by design — so reporting "busy" off the
   * recorded status would make every second operation in a mock-backed test a
   * 409 for a job that was never going to run. The real service is the one that
   * knows what is in flight, and it is the one that enforces this (F10).
   */
  isDeploymentBusy(): boolean {
    return false;
  }

  async runExclusive<T>(_deploymentId: string, fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  /** Always free, like {@link isDeploymentBusy}: the mock never holds a lock. */
  async tryRunExclusive<T>(_deploymentId: string, _waitMs: number, fn: () => Promise<T>): Promise<TryRunResult<T>> {
    return { ran: true, value: await fn() };
  }

  async discardDeploymentJobs(deploymentId: string): Promise<void> {
    for (const [id, job] of this.jobs) {
      if (job.deploymentId !== deploymentId) continue;
      if (job.status === 'completed' || job.status === 'failed') continue;
      await this.cancelJob(id);
    }
  }

  /** The mock keeps nothing across processes, so nothing was ever interrupted. */
  async interruptedAtStartup(): Promise<readonly InterruptedJob[]> {
    return [];
  }

  /** The mock has no deadlines. */
  setDeadlineListener(listener: (job: InterruptedJob) => void | Promise<void>): void {
    void listener;
  }

  /** The mock keeps no payloads; a still-queued job accepts the call. */
  async replacePendingPayload(id: string, payload: Record<string, unknown>): Promise<boolean> {
    void payload;
    return this.jobs.get(id)?.status === 'queued';
  }

  async healthCheck(): Promise<ServiceHealth> {
    return { healthy: true, lastCheck: new Date() };
  }

  emitTestUpdate(jobId: string, update: JobUpdate): void {
    const job = this.jobs.get(jobId);
    if (job) {
      job.status = update.status;
      if (typeof update.progress === 'number') {
        job.progress = update.progress;
      }
      if (update.finishedAt) {
        job.finishedAt = update.finishedAt;
      }
    }
    this.notify(jobId, update);
  }

  clearTimers(): void {
    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }
    this.timers.clear();
  }
}
