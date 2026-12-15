/**
 * Spec 014 US5 (#573): a full disk is refused up front, before a pull or a
 * pre-upgrade snapshot writes anything, and an upgrade that fails before any
 * container is touched (preflight, pull) leaves the previous release active
 * and running (FR-003, FR-042, SC-002).
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFreeSpace, type StatfsFn } from '../../services/core/disk-preflight';
import { makeLifecycleSystem, finalizedDraft, installApp, waitForJob, type LifecycleSystem } from './harness';

const MB = 1024 * 1024;
const freeMb = (mb: number): StatfsFn => async () => ({ bavail: (mb * MB) / 4096, bsize: 4096 });

describe('checkFreeSpace (pure)', () => {
  it('refuses below the minimum and names the path, the free space and the knob', async () => {
    const r = await checkFreeSpace(['/data', '/apps'], { minMb: 2048, statfs: async (p) => (p === '/apps' ? freeMb(100)(p) : freeMb(10_000)(p)) });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r).toMatchObject({ path: '/apps', freeMb: 100, minMb: 2048 });
    expect(r.message).toContain('HOLA_MIN_FREE_DISK_MB');
  });

  it('passes at or above the minimum; 0 disables the check', async () => {
    expect((await checkFreeSpace(['/data'], { minMb: 2048, statfs: freeMb(2048) })).ok).toBe(true);
    expect((await checkFreeSpace(['/data'], { minMb: 0, statfs: freeMb(1) })).ok).toBe(true);
  });

  it('measures a not-yet-created path on its nearest existing ancestor', async () => {
    const asked: string[] = [];
    const statfs: StatfsFn = async (p) => {
      asked.push(p);
      if (p !== '/srv') throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return freeMb(10)(p);
    };
    const r = await checkFreeSpace(['/srv/hola/apps'], { minMb: 2048, statfs });
    expect(asked).toEqual(['/srv/hola/apps', '/srv/hola', '/srv']);
    expect(r.ok).toBe(false);
  });

  it('an unmeasurable path is reported as unverifiable and does not block', async () => {
    const r = await checkFreeSpace(['/data'], { minMb: 2048, statfs: async () => { throw Object.assign(new Error('nope'), { code: 'ENOSYS' }); } });
    expect(r).toEqual({ ok: true, unverifiable: [{ path: '/data', error: 'nope' }] });
  });
});

describe('full disk and pull failure during an upgrade', () => {
  let dataRoot: string;
  let sys: LifecycleSystem;
  const prevMin = process.env.HOLA_MIN_FREE_DISK_MB;

  beforeEach(async () => {
    delete process.env.HOLA_MIN_FREE_DISK_MB;
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-disk-'));
    sys = makeLifecycleSystem(dataRoot, {
      versions: {
        '1.0.0': { compose: 'services:\n  fixture:\n    image: fixture:1.0\n' },
        '1.1.0': { compose: 'services:\n  fixture:\n    image: fixture:1.1\n' },
      },
    });
    sys.deployments.diskStatfs = freeMb(50_000);
  });
  afterEach(async () => {
    if (prevMin === undefined) delete process.env.HOLA_MIN_FREE_DISK_MB; else process.env.HOLA_MIN_FREE_DISK_MB = prevMin;
    await rm(dataRoot, { recursive: true, force: true });
  });

  async function state(deploymentId: string) {
    const d = await sys.deployments.getDeployment(deploymentId);
    const pointer = (await sys.storage.readFileAsString(`deployments/${deploymentId}/current`)).trim();
    return { version: d.version, status: d.status, pointer };
  }

  it('a deploy job on a full disk fails INSUFFICIENT_DISK before any pull, and the previous release stays active', async () => {
    const { deploymentId } = await installApp(sys, '1.0.0');
    const before = await state(deploymentId);
    const pullsBefore = sys.docker.composeCalls.filter((c) => c.command === 'pull').length;

    sys.deployments.diskStatfs = freeMb(100);
    const draftId = await finalizedDraft(sys, '1.1.0');
    const promoted = await sys.deployments.promote(deploymentId, { draftId });
    const job = await waitForJob(sys.jobs, promoted.jobId!);

    expect(job.status).toBe('failed');
    expect(String(job.error)).toContain('INSUFFICIENT_DISK');
    expect(sys.docker.composeCalls.filter((c) => c.command === 'pull').length).toBe(pullsBefore);
    expect(await state(deploymentId)).toEqual(before);
  });

  it('a requested pre-upgrade snapshot on a full disk is refused before capture; nothing moves', async () => {
    const { deploymentId } = await installApp(sys, '1.0.0');
    const before = await state(deploymentId);
    const jobsBefore = (await sys.jobs.listJobs({ deploymentId })).length;

    sys.deployments.diskStatfs = freeMb(100);
    const draftId = await finalizedDraft(sys, '1.1.0');
    await expect(sys.deployments.promote(deploymentId, { draftId, snapshot: true })).rejects.toMatchObject({
      details: { code: 'INSUFFICIENT_DISK' },
    });
    expect(await state(deploymentId)).toEqual(before);
    expect((await sys.jobs.listJobs({ deploymentId })).length).toBe(jobsBefore);
    expect(sys.docker.execs).toHaveLength(0); // no backup hook ran
  });

  it('a failed pull fails the job and restores the previous release as active and running', async () => {
    const { deploymentId } = await installApp(sys, '1.0.0');
    const before = await state(deploymentId);

    sys.docker.pullResult = { success: false, output: 'no space left on device' };
    const draftId = await finalizedDraft(sys, '1.1.0');
    const promoted = await sys.deployments.promote(deploymentId, { draftId });
    const job = await waitForJob(sys.jobs, promoted.jobId!);

    expect(job.status).toBe('failed');
    expect(await state(deploymentId)).toEqual(before);
    const lines = sys.logging.recentLogs({ kind: 'deployment', id: deploymentId }).map((l) => JSON.stringify(l));
    expect(lines.some((l) => l.includes('is active again'))).toBe(true);
    // The runtime project is the restored release again, so a later stop or uninstall acts on what runs.
    const runtime = await sys.storage.readFileAsString(`deployments/${deploymentId}/runtime/docker-compose.yml`);
    expect(runtime).toContain('fixture:1.0');
    expect(runtime).not.toContain('fixture:1.1');
  });

  it('a failure AFTER up began is not reverted (containers were touched): the record says error, truthfully', async () => {
    const { deploymentId } = await installApp(sys, '1.0.0');
    const before = await state(deploymentId);

    sys.docker.upResult = { success: false, output: 'container exited' };
    const draftId = await finalizedDraft(sys, '1.1.0');
    const promoted = await sys.deployments.promote(deploymentId, { draftId });
    const job = await waitForJob(sys.jobs, promoted.jobId!);

    expect(job.status).toBe('failed');
    const after = await state(deploymentId);
    expect(after.pointer).not.toBe(before.pointer);
    expect(after.status).toBe('error');
  });
});
