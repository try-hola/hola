/**
 * Spec 014 US5 (#413): opt-in image retention never removes an image the
 * active release, the rollback target, or another deployment still names
 * (FR-043).
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeImages, imageKeepReleases, planImageRetention } from '../../services/core/image-retention';
import { makeLifecycleSystem, finalizedDraft, installApp, waitForJob, type LifecycleSystem } from './harness';

const rel = (releaseId: string, createdAt: string, images: string[]) => ({ releaseId, createdAt, images });

describe('planImageRetention (pure)', () => {
  const releases = [
    rel('r1', '2026-01-01T00:00:00.000Z', ['app:1', 'db:15']),
    rel('r2', '2026-02-01T00:00:00.000Z', ['app:2', 'db:15']),
    rel('r3', '2026-03-01T00:00:00.000Z', ['app:3', 'db:16']),
    rel('r4', '2026-04-01T00:00:00.000Z', ['app:4', 'db:16']),
  ];

  it('proposes only images referenced solely by releases older than the newest N', () => {
    expect(planImageRetention({ releases, activeReleaseId: 'r4', rollbackReleaseId: 'r3', otherDeploymentImages: [], keep: 2 })).toEqual(['app:1', 'app:2', 'db:15']);
  });

  it('protectedReleaseIds are kept like the rollback target', () => {
    expect(planImageRetention({ releases, activeReleaseId: 'r4', rollbackReleaseId: 'r3', protectedReleaseIds: ['r1'], otherDeploymentImages: [], keep: 2 })).toEqual(['app:2']);
  });

  it('never proposes the active release, the rollback target, or another deployment\'s image', () => {
    // A rollback put r1 back as active; r2 is the rollback target; another deployment uses db:15.
    const plan = planImageRetention({ releases, activeReleaseId: 'r1', rollbackReleaseId: 'r2', otherDeploymentImages: ['db:15'], keep: 2 });
    expect(plan).toEqual([]);
  });

  it('keep is never below 2, whatever is asked', () => {
    expect(planImageRetention({ releases, activeReleaseId: 'r4', otherDeploymentImages: [], keep: 1 })).toEqual(['app:1', 'app:2', 'db:15']);
  });

  it('composeImages names only literal images; an interpolated one is never proposed', () => {
    expect(composeImages('services:\n  a:\n    image: app:1\n  b:\n    image: ${REG}/db:15\n  c:\n    build: .\n')).toEqual(['app:1']);
    expect(composeImages('{not yaml')).toEqual([]);
  });

  it('HOLA_IMAGE_KEEP_RELEASES: unset disables; values below 2 are raised to 2', () => {
    const prev = process.env.HOLA_IMAGE_KEEP_RELEASES;
    try {
      delete process.env.HOLA_IMAGE_KEEP_RELEASES;
      expect(imageKeepReleases()).toBeUndefined();
      process.env.HOLA_IMAGE_KEEP_RELEASES = '1';
      expect(imageKeepReleases()).toBe(2);
      process.env.HOLA_IMAGE_KEEP_RELEASES = '5';
      expect(imageKeepReleases()).toBe(5);
      process.env.HOLA_IMAGE_KEEP_RELEASES = 'many';
      expect(imageKeepReleases()).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env.HOLA_IMAGE_KEEP_RELEASES; else process.env.HOLA_IMAGE_KEEP_RELEASES = prev;
    }
  });
});

describe('retention after a successful upgrade', () => {
  let dataRoot: string;
  let sys: LifecycleSystem;
  const prev = process.env.HOLA_IMAGE_KEEP_RELEASES;
  const compose = (image: string) => `services:\n  fixture:\n    image: ${image}\n`;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-retention-'));
    sys = makeLifecycleSystem(dataRoot, {
      versions: {
        '1.0.0': { compose: compose('fixture:1.0') },
        '1.1.0': { compose: compose('fixture:1.1') },
        '1.2.0': { compose: compose('fixture:1.2') },
        '1.3.0': { compose: compose('fixture:1.3') },
      },
    });
  });
  afterEach(async () => {
    if (prev === undefined) delete process.env.HOLA_IMAGE_KEEP_RELEASES; else process.env.HOLA_IMAGE_KEEP_RELEASES = prev;
    await rm(dataRoot, { recursive: true, force: true });
  });

  async function upgrade(deploymentId: string, version: string) {
    await new Promise((r) => setTimeout(r, 5)); // distinct release timestamps
    const draftId = await finalizedDraft(sys, version);
    const promoted = await sys.deployments.promote(deploymentId, { draftId });
    expect((await waitForJob(sys.jobs, promoted.jobId!)).status).toBe('completed');
  }

  it('disabled by default: nothing is removed', async () => {
    delete process.env.HOLA_IMAGE_KEEP_RELEASES;
    const { deploymentId } = await installApp(sys, '1.0.0');
    for (const v of ['1.1.0', '1.2.0', '1.3.0']) await upgrade(deploymentId, v);
    expect(sys.docker.removedImages).toEqual([]);
  });

  it('never removes the DEFAULT rollback target\'s image, even when it is not the previous pointer (same-version re-promote)', async () => {
    process.env.HOLA_IMAGE_KEEP_RELEASES = '2';
    const { deploymentId } = await installApp(sys, '1.0.0');
    await upgrade(deploymentId, '1.1.0');
    await upgrade(deploymentId, '1.1.0'); // re-promote: previous pointer is the 1.1.0 release
    // `hola rollback` with no target goes to 1.0.0, the newest release on a different version…
    const detail = await sys.deployments.getDeployment(deploymentId);
    expect(detail.rollbackTarget?.version).toBe('1.0.0');
    // …so its image must still be there to start it.
    expect(sys.docker.removedImages).not.toContain('fixture:1.0');
  });

  it('removes only an old release\'s image no other deployment uses', async () => {
    process.env.HOLA_IMAGE_KEEP_RELEASES = '2';
    const { deploymentId } = await installApp(sys, '1.0.0');
    await installApp(sys, '1.0.0', { appId: 'other' }); // another deployment still names fixture:1.0
    for (const v of ['1.1.0', '1.2.0', '1.3.0']) await upgrade(deploymentId, v);
    expect(sys.docker.removedImages).toEqual(['fixture:1.1']);
  });
});
