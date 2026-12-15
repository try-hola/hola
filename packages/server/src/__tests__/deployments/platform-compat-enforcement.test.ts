/**
 * Platform floor enforcement (spec 015, hola#417).
 *
 * A bundle version that declares `minHolaVersion` above the running host is
 * refused at finalize (advisory), at create (authoritative, before ANY
 * deployment state exists) and at promote (before anything moves) — with a
 * 400 carrying `{code, required, running}`. An already-installed deployment is
 * never refused on start/restart because the host changed (FR-004): the floor
 * gates activating a bundle, not running one.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { RealDeploymentService } from '../../services/core/deployment';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService } from '../../services/core/docker';
import { MockProvisionerService } from '../../services/core/provisioner';
import { setRunningHolaVersionForTests } from '../../services/core/platform-compat';
import { ValidationError } from '../../middleware/error-mapping';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const COMPOSE = 'services:\n  app:\n    image: busybox:1.36\n';

/** Version 1.0.0 has no floor; 2.0.0 requires Hola 0.12.0. */
function makeCatalog(): CatalogArg {
  const detail = (version: string) => ({
    version,
    defaultEnv: [],
    defaults: { ports: [{ container: 80, protocol: 'tcp' }], volumes: [] },
    ...(version === '2.0.0' ? { minHolaVersion: '0.12.0' } : {}),
  });
  return {
    getApp: async (appId: string) => ({ id: appId, name: appId, icon: 'x' }),
    getVersionDetail: async (_appId: string, version: string) => detail(version),
  } as unknown as CatalogArg;
}

function makeValidation(): ValidationArg {
  return {
    validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
    preflightCheck: async () => ({ ok: true, checks: [] }),
  } as unknown as ValidationArg;
}

async function waitForJob(jobs: RealJobService, id: string, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (job && (job.status === 'completed' || job.status === 'failed')) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last status: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function refusal(p: Promise<unknown>): Promise<ValidationError> {
  try {
    await p;
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    return error as ValidationError;
  }
  throw new Error('expected a refusal');
}

describe('minHolaVersion enforcement', () => {
  let dataRoot: string;
  let storage: RealStorageService;
  let jobs: RealJobService;
  let drafts: RealDraftService;
  let deployments: RealDeploymentService;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-platform-compat-'));
    storage = new RealStorageService({ holaDir: dataRoot });
    const database = new RealDatabaseService(storage);
    const logging = new RealLoggingService(storage);
    jobs = new RealJobService(database, logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'example.com' });
    drafts = new RealDraftService(storage, makeCatalog(), makeValidation(), undefined, routing);
    deployments = new RealDeploymentService(storage, jobs, new MockDockerService(), drafts, routing, logging, new MockProvisionerService());
    drafts.setDeploymentsService(deployments);
  });

  afterEach(async () => {
    setRunningHolaVersionForTests(undefined);
    await rm(dataRoot, { recursive: true, force: true });
  });

  async function draftFor(version: string): Promise<string> {
    const { draftId } = await drafts.createDraft({ appId: 'demo', version });
    await drafts.updateDraft(draftId, { composeOverride: COMPOSE });
    return draftId;
  }

  test('the floor is carried from the version detail onto the draft', async () => {
    setRunningHolaVersionForTests('0.12.0');
    const draft = await drafts.getDraft(await draftFor('2.0.0'));
    expect(draft.minHolaVersion).toBe('0.12.0');
  });

  test('finalize refuses a version whose floor is above the host', async () => {
    setRunningHolaVersionForTests('0.11.0-rc.18');
    const draftId = await draftFor('2.0.0');
    const err = await refusal(drafts.finalizeDraft(draftId));
    expect(err.details).toMatchObject({ code: 'HOLA_VERSION_TOO_OLD', required: '0.12.0', running: '0.11.0-rc.18' });
  });

  test('a PATCH cannot strip the floor (or forge the other bundle-seeded spec 015 fields)', async () => {
    setRunningHolaVersionForTests('0.11.0');
    const draftId = await draftFor('2.0.0');
    // The route casts the raw body, so anything a client sends arrives here.
    const forged = { minHolaVersion: null, largeUploads: true, multiInstance: true } as unknown as Parameters<RealDraftService['updateDraft']>[1];
    const patched = await drafts.updateDraft(draftId, forged);
    expect(patched.draft.minHolaVersion).toBe('0.12.0');
    expect(patched.draft.largeUploads).toBeUndefined();
    expect(patched.draft.multiInstance).toBeUndefined();

    const err = await refusal(drafts.finalizeDraft(draftId));
    expect(err.details).toMatchObject({ code: 'HOLA_VERSION_TOO_OLD', required: '0.12.0' });
  });

  test('a prerelease of the floor is still too old (semver ordering)', async () => {
    setRunningHolaVersionForTests('0.12.0-rc.1');
    const err = await refusal(drafts.finalizeDraft(await draftFor('2.0.0')));
    expect(err.details).toMatchObject({ code: 'HOLA_VERSION_TOO_OLD' });
  });

  test('create refuses authoritatively and leaves no deployment behind', async () => {
    // Finalized on a qualifying host, created on one that is not (e.g. a
    // downgrade between the two calls): create is the gate that counts.
    setRunningHolaVersionForTests('0.12.0');
    const draftId = await draftFor('2.0.0');
    await drafts.finalizeDraft(draftId);

    setRunningHolaVersionForTests('0.11.0');
    const err = await refusal(deployments.createFromDraft({ draftId, name: 'demo' }));
    expect(err.details).toMatchObject({ code: 'HOLA_VERSION_TOO_OLD', required: '0.12.0', running: '0.11.0' });
    expect((await deployments.listDeployments({})).items).toHaveLength(0);
  });

  test('an unknown running version fails closed only for a floored bundle', async () => {
    setRunningHolaVersionForTests('unknown');
    const floored = await draftFor('2.0.0');
    const err = await refusal(drafts.finalizeDraft(floored));
    expect(err.details).toMatchObject({ code: 'HOLA_VERSION_UNKNOWN' });

    // No floor ⇒ no check: the unknown version does not matter.
    const plain = await draftFor('1.0.0');
    await drafts.finalizeDraft(plain);
    const created = await deployments.createFromDraft({ draftId: plain, name: 'demo' });
    expect((await waitForJob(jobs, created.jobId!)).status).toBe('completed');
  });

  test('promote refuses before anything moves; start/restart of the running install are never refused (FR-004)', async () => {
    setRunningHolaVersionForTests('0.11.0');
    const plain = await draftFor('1.0.0');
    await drafts.finalizeDraft(plain);
    const created = await deployments.createFromDraft({ draftId: plain, name: 'demo' });
    expect((await waitForJob(jobs, created.jobId!)).status).toBe('completed');
    const before = await deployments.getDeployment(created.deploymentId);

    // A newer bundle finalized on a qualifying host, promoted on this one.
    setRunningHolaVersionForTests('0.12.0');
    const gated = await draftFor('2.0.0');
    await drafts.finalizeDraft(gated);
    setRunningHolaVersionForTests('0.11.0');
    const err = await refusal(deployments.promote(created.deploymentId, { draftId: gated, options: { autoStart: false } }));
    expect(err.details).toMatchObject({ code: 'HOLA_VERSION_TOO_OLD' });
    const after = await deployments.getDeployment(created.deploymentId);
    expect(after.version).toBe(before.version);
    expect(after.version).toBe('1.0.0');
    expect(after.status).toBe(before.status);

    // The installed (floor-free) release keeps running whatever the host is.
    setRunningHolaVersionForTests('unknown');
    const restart = await deployments.executeAction(created.deploymentId, { action: 'restart' });
    expect((await waitForJob(jobs, restart.jobId!)).status).toBe('completed');
  });
});
