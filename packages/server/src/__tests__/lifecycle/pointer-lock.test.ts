/**
 * Spec 014 FR-019 (#538): promote and rollback move the active release pointer
 * and enqueue their job while holding the deployment's lifecycle lock, so no
 * job of that deployment can run while the pointer moves.
 *
 * Observed directly: the pointer write and the job creation are each recorded
 * with whether the deployment's lock was held at that instant.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  makeLifecycleSystem,
  finalizedDraft,
  installApp,
  waitForJob,
  deferred,
  waitUntil,
  type LifecycleSystem,
} from './harness';

function instrument(sys: LifecycleSystem, deploymentId: string) {
  const seen: Array<{ what: 'pointer' | 'job'; locked: boolean }> = [];
  const svc = sys.deployments as unknown as { promoteRelease: (id: string, rel: string) => Promise<void> };
  const promoteRelease = svc.promoteRelease.bind(sys.deployments);
  svc.promoteRelease = async (id, rel) => {
    if (id === deploymentId) seen.push({ what: 'pointer', locked: sys.jobs.isDeploymentBusy(id) });
    return promoteRelease(id, rel);
  };
  const createJob = sys.jobs.createJob.bind(sys.jobs);
  sys.jobs.createJob = async (p) => {
    if (p.deploymentId === deploymentId) seen.push({ what: 'job', locked: sys.jobs.isDeploymentBusy(deploymentId) });
    return createJob(p);
  };
  return seen;
}

describe('US2: pointer moves under the deployment lock', () => {
  let dataRoot: string;
  let sys: LifecycleSystem;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-pointer-'));
    sys = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {}, '1.1.0': {} } });
  });
  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  it('promote moves the pointer and creates its job while holding the lock', async () => {
    const { deploymentId } = await installApp(sys, '1.0.0');
    const seen = instrument(sys, deploymentId);
    const draftId = await finalizedDraft(sys, '1.1.0');
    const promoted = await sys.deployments.promote(deploymentId, { draftId });
    // The job comes first since #672: it is the durable record of the promote.
    expect(seen).toEqual([
      { what: 'job', locked: true },
      { what: 'pointer', locked: true },
    ]);
    expect((await waitForJob(sys.jobs, promoted.jobId!)).status).toBe('completed');
  });

  it('rollback moves the pointer and creates its job while holding the lock', async () => {
    const { deploymentId } = await installApp(sys, '1.0.0');
    const draftId = await finalizedDraft(sys, '1.1.0');
    const promoted = await sys.deployments.promote(deploymentId, { draftId });
    await waitForJob(sys.jobs, promoted.jobId!);
    const seen = instrument(sys, deploymentId);
    const rb = await sys.deployments.rollback(deploymentId, {});
    // The job comes first since #792, as a promote's: it is the durable record of the rollback.
    expect(seen).toEqual([
      { what: 'job', locked: true },
      { what: 'pointer', locked: true },
    ]);
    expect((await waitForJob(sys.jobs, rb.jobId)).status).toBe('completed');
  });

  it('a job that takes the lock first runs entirely on the release it started with', async () => {
    const { deploymentId } = await installApp(sys, '1.0.0');
    const before = (await sys.deployments.getDeployment(deploymentId)).version;
    // Something holds the deployment (a job mid-flight): the promote's pointer
    // move must wait for it, never interleave.
    const hold = deferred();
    const observed: Array<string | undefined> = [];
    const holding = sys.jobs.runExclusive(deploymentId, async () => {
      observed.push((await sys.deployments.getDeployment(deploymentId)).version);
      await hold.promise;
      observed.push((await sys.deployments.getDeployment(deploymentId)).version);
    });
    await waitUntil(() => observed.length === 1);
    const draftId = await finalizedDraft(sys, '1.1.0');
    // Bypass the advisory 409 to model the race it cannot close: the promote
    // decided before the holder took the lock.
    const svc = sys.deployments as unknown as { assertNotBusy: () => void };
    svc.assertNotBusy = () => undefined;
    const promoting = sys.deployments.promote(deploymentId, { draftId });
    await new Promise((r) => setTimeout(r, 30));
    hold.resolve();
    await holding;
    const promoted = await promoting;
    expect(observed).toEqual([before, before]); // constant for the whole hold
    expect((await waitForJob(sys.jobs, promoted.jobId!)).status).toBe('completed');
    expect((await sys.deployments.getDeployment(deploymentId)).version).toBe('1.1.0');
  });
});
