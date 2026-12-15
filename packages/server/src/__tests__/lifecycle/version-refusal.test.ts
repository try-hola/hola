/**
 * Spec 014 US1 (#562, #284): a version the catalog does not list, or a
 * finalized release with no compose file, is refused BEFORE anything is staged
 * or activated; the active release, recorded version, release list and job
 * list are unchanged (FR-001..FR-003). Also the "rollback after migration"
 * regression (FR-005).
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RealDraftService } from '../../services/core/draft';
import { BundleUnavailableError } from '../../middleware/error-mapping';
import { makeLifecycleSystem, finalizedDraft, installApp, waitForJob, type LifecycleSystem } from './harness';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];

async function snapshotState(sys: LifecycleSystem, deploymentId: string) {
  const d = await sys.deployments.getDeployment(deploymentId);
  const releases = await sys.deployments.getReleases(deploymentId);
  const jobs = await sys.jobs.listJobs({ deploymentId });
  return {
    version: d.version,
    status: d.status,
    releases: releases.map((r) => `${r.id}:${r.status}`).sort(),
    jobIds: jobs.map((j) => j.id).sort(),
  };
}

describe('US1: refuse missing versions and incomplete releases', () => {
  let dataRoot: string;
  let sys: LifecycleSystem;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-refusal-'));
    sys = makeLifecycleSystem(dataRoot, {
      versions: {
        '1.0.0': {},
        '2.0.0': { upgrade: { preUpgradeBackup: 'required' } },
        '3.0.0': { compose: '' }, // listed, but its bundle carries no compose
      },
    });
  });
  afterEach(async () => { await rm(dataRoot, { recursive: true, force: true }); });

  it('createDraft refuses a version the catalog does not list (VERSION_NOT_FOUND), for install and upgrade', async () => {
    await expect(sys.drafts.createDraft({ appId: 'fixture', version: '9.9.9' })).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' });
    const installed = await installApp(sys, '1.0.0');
    const before = await snapshotState(sys, installed.deploymentId);
    // An upgrade draft goes through the same path: refused, and the deployment is untouched.
    await expect(sys.drafts.createDraft({ appId: 'fixture', version: '9.9.9' })).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' });
    expect(await snapshotState(sys, installed.deploymentId)).toEqual(before);
  });

  it('NO_OCI_REF (listed, no bundle) still falls back to generic defaults', async () => {
    const catalog = {
      getApp: async (appId: string) => ({ id: appId, name: 'Fixture', icon: '🧪' }),
      getVersionDetail: async () => { throw new BundleUnavailableError('NO_OCI_REF: fixture@1.0.0', 'NO_OCI_REF'); },
    } as unknown as CatalogArg;
    const soft = makeLifecycleSystem(dataRoot, { versions: {}, catalog });
    const { draftId } = await soft.drafts.createDraft({ appId: 'fixture', version: '1.0.0' });
    expect(draftId).toBeTruthy();
  });

  it('promote of a finalized draft with no compose is refused (RELEASE_INCOMPLETE) and nothing moves', async () => {
    const installed = await installApp(sys, '1.0.0');
    const before = await snapshotState(sys, installed.deploymentId);
    const draftId = await finalizedDraft(sys, '3.0.0');
    await expect(sys.deployments.promote(installed.deploymentId, { draftId })).rejects.toMatchObject({
      details: { code: 'RELEASE_INCOMPLETE' },
    });
    expect(await snapshotState(sys, installed.deploymentId)).toEqual(before);
    // No snapshot was taken either (the refusal precedes capture).
    expect(sys.docker.execs).toHaveLength(0);
  });

  it('createFromDraft of a finalized draft with no compose is refused and creates no deployment', async () => {
    const draftId = await finalizedDraft(sys, '3.0.0');
    await expect(sys.deployments.createFromDraft({ draftId, name: 'empty' })).rejects.toMatchObject({
      details: { code: 'RELEASE_INCOMPLETE' },
    });
    const list = await sys.deployments.listDeployments({});
    expect(list.items).toHaveLength(0);
    expect(await sys.jobs.listJobs({})).toHaveLength(0);
  });

  it('rollback after migration: crossing a preUpgradeBackup: required boundary without restoreData/imageOnly is refused and nothing moves', async () => {
    const installed = await installApp(sys, '1.0.0');
    const draftId = await finalizedDraft(sys, '2.0.0');
    const promoted = await sys.deployments.promote(installed.deploymentId, { draftId });
    if (promoted.jobId) await waitForJob(sys.jobs, promoted.jobId);
    const before = await snapshotState(sys, installed.deploymentId);
    expect(before.version).toBe('2.0.0');

    await expect(sys.deployments.rollback(installed.deploymentId, {})).rejects.toMatchObject({
      details: { code: 'ROLLBACK_REQUIRES_DATA_RESTORE' },
    });
    expect(await snapshotState(sys, installed.deploymentId)).toEqual(before);
  });

  it('rollback after migration: a data-aware rollback with no snapshot for the target fails its job', async () => {
    const installed = await installApp(sys, '1.0.0');
    // Upgrade to a version WITHOUT a required backup, so no snapshot exists for the 1.0.0 release.
    const plain = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {}, '1.5.0': {} }, docker: sys.docker });
    const draftId = await finalizedDraft(plain, '1.5.0');
    const promoted = await plain.deployments.promote(installed.deploymentId, { draftId });
    if (promoted.jobId) await waitForJob(plain.jobs, promoted.jobId);

    const rb = await plain.deployments.rollback(installed.deploymentId, { restoreData: true });
    const job = await waitForJob(plain.jobs, rb.jobId!);
    expect(job.status).toBe('failed');
  });
});
