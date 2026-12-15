/**
 * Spec 014 FR-015..FR-017 (hola#637): exactly one owner runs an open prepare's
 * post-hooks, and the open marker survives until they have run.
 *
 * Builds on spec 011's `prepareExpiryScheduler` seam: the expiry timer is
 * captured and fired by hand, so no assertion races a wall clock.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HookSpy, makeBrokerSystem, captureExpiry } from './broker-harness';
import { deferred, waitForJob, waitUntil } from './harness';

describe('US2: single owner of an open prepare', () => {
  let dataRoot: string;
  let docker: HookSpy;
  const prevTimeout = process.env.HOLA_BACKUP_PREPARE_TIMEOUT_MS;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-broker-owner-'));
    docker = new HookSpy();
  });
  afterEach(async () => {
    if (prevTimeout === undefined) delete process.env.HOLA_BACKUP_PREPARE_TIMEOUT_MS; else process.env.HOLA_BACKUP_PREPARE_TIMEOUT_MS = prevTimeout;
    await rm(dataRoot, { recursive: true, force: true });
  });

  it('an expiry that owns the cleanup makes a concurrent finalize wait and return the expiry\'s results', async () => {
    process.env.HOLA_BACKUP_PREPARE_TIMEOUT_MS = '1';
    const sys = makeBrokerSystem(dataRoot, docker);
    const expiries = captureExpiry(sys.deployments);
    const a = await sys.install('alpha');
    await sys.provider();
    const prepared = await sys.prepare();
    expect((await waitForJob(sys.jobs, prepared.jobId!)).status).toBe('completed');
    expect(expiries).toHaveLength(1);

    const entered = deferred();
    const release = deferred();
    docker.gate = { phase: 'post', until: release.promise, entered: entered.resolve };
    await new Promise((r) => setTimeout(r, 5)); // past the 1 ms window
    expiries[0]!.fn(); // expiry starts and takes ownership
    await entered.promise;

    let finalizeDone = false;
    const finalizing = sys.finalize().then((r) => { finalizeDone = true; return r; });
    await new Promise((r) => setTimeout(r, 30));
    expect(finalizeDone).toBe(false); // it waits for the owner rather than running hooks itself

    release.resolve();
    const result = await finalizing;
    expect(docker.ran('post', a)).toBe(1); // exactly once
    expect(result.results).toContainEqual(expect.objectContaining({ deploymentId: a, ok: true }));
    const state = await sys.brokerState();
    expect(state.openSince).toBeUndefined();
    expect(state.lastFinalizeWasExpiry).toBe(true);
  });

  it('the open marker is cleared only after the post-hooks, and a restart mid-cleanup re-arms the expiry (crash safety)', async () => {
    const sys = makeBrokerSystem(dataRoot, docker);
    captureExpiry(sys.deployments);
    const a = await sys.install('alpha');
    await sys.provider();
    const prepared = await sys.prepare();
    expect((await waitForJob(sys.jobs, prepared.jobId!)).status).toBe('completed');

    const entered = deferred();
    const release = deferred();
    docker.gate = { phase: 'post', until: release.promise, entered: entered.resolve };
    const finalizing = sys.finalize();
    await entered.promise;
    // Mid-cleanup: the record must still say the prepare is open (FR-016).
    expect((await sys.brokerState()).openSince).toBeTruthy();

    // The server "dies" here. A fresh process over the same data dir.
    process.env.HOLA_BACKUP_PREPARE_TIMEOUT_MS = '1';
    docker.gate = undefined;
    const restarted = makeBrokerSystem(dataRoot, docker);
    const rearmed = captureExpiry(restarted.deployments);
    await restarted.deployments.warmUp();
    expect(rearmed).toHaveLength(1); // FR-017
    expect(rearmed[0]!.ms).toBe(0); // already past its window: fire at once

    rearmed[0]!.fn();
    await waitUntil(async () => (await restarted.brokerState()).openSince === undefined);
    expect(docker.ran('post', a)).toBe(2); // the interrupted run's cleanup was redone by the new process

    release.resolve();
    await finalizing;
  });

  it('a restart with no open prepare arms nothing', async () => {
    const sys = makeBrokerSystem(dataRoot, docker);
    const armed = captureExpiry(sys.deployments);
    await sys.deployments.warmUp();
    expect(armed).toHaveLength(0);
  });
});
