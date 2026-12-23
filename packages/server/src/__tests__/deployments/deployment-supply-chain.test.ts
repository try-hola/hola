/**
 * Spec 023: the supply-chain record flows catalog -> draft -> finalized manifest
 * -> release record; deployment surfaces serve the ACTIVE release's, without the
 * trust fingerprint, marking images the verified attestations do not cover. A
 * draft PATCH cannot forge one.
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { BundleSupplyChainRecord, DeploymentSupplyChain } from '@hola/shared';

import { RealDeploymentService } from '../../services/core/deployment';
import { MockProvisionerService } from '../../services/core/provisioner';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService } from '../../services/core/docker';
import { servedBundleSupplyChain, toDeploymentSupplyChain } from '../../services/core/signature-surface';
import { trustFingerprint } from '../../services/core/bundle-signature';
import { verdict } from '../../services/core/bundle-supply-chain';
import { OFFICIAL_ISSUER, OFFICIAL_STABLE_IDENTITY, OFFICIAL_TRUST } from '../../config/official-trust';
import { APP_REF, hexDigest, scanSummary } from '../bundles/fixtures/supply-chain';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const OFFICIAL_FP = trustFingerprint({ identity: OFFICIAL_STABLE_IDENTITY, issuer: OFFICIAL_ISSUER });
const DIGEST = hexDigest('a');

function record(over: Partial<BundleSupplyChainRecord> = {}): BundleSupplyChainRecord {
  const { scanner, db, scannedAt, images, waivers } = scanSummary(DIGEST);
  const summary = { scanner, db, scannedAt, images, waivers };
  return {
    sbom: verdict('sbom', 'verified', 'attestation verified'),
    scan: verdict('scan', 'verified', 'attestation verified'),
    grandfathered: false,
    required: true,
    digest: DIGEST,
    trustSource: 'official',
    trustFingerprint: OFFICIAL_FP,
    images: [
      {
        service: 'gitea',
        ref: APP_REF,
        digest: hexDigest('1'),
        platforms: ['linux/amd64'],
        coverage: { sbom: ['linux/amd64'], scan: true },
        sbomAvailable: true,
      },
    ],
    summary: summary as BundleSupplyChainRecord['summary'],
    policy: 'required',
    policySource: 'default',
    fromCache: false,
    checkedAt: '2026-12-22T00:00:00.000Z',
    ...over,
  };
}

let nextRecord: BundleSupplyChainRecord | undefined;
function makeCatalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'Gitea', icon: 'g' }),
    getVersionDetail: async () => ({
      defaultEnv: [],
      defaults: { ports: [{ host: 3000, container: 3000, protocol: 'tcp' as const }], volumes: [] },
      ...(nextRecord ? { bundleSupplyChain: nextRecord } : {}),
    }),
  } as unknown as CatalogArg;
}

const EXTRA = `docker.io/library/redis:7@${hexDigest('7')}`;
const COMPOSE = `services:\n  gitea:\n    image: ${APP_REF}\n`;
const EDITED = COMPOSE + `  extra:\n    image: ${EXTRA}\n`;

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
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('deployment supply-chain surface (spec 023)', () => {
  let dataRoot: string;
  let appsRoot: string;
  let prevAppsBindRoot: string | undefined;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-sc-dep-data-'));
    appsRoot = await mkdtemp(join(tmpdir(), 'hola-sc-dep-apps-'));
    prevAppsBindRoot = process.env.HOLA_APPS_BIND_ROOT;
    process.env.HOLA_APPS_BIND_ROOT = appsRoot;
    nextRecord = undefined;
  });

  afterEach(async () => {
    if (prevAppsBindRoot === undefined) delete process.env.HOLA_APPS_BIND_ROOT;
    else process.env.HOLA_APPS_BIND_ROOT = prevAppsBindRoot;
    await rm(dataRoot, { recursive: true, force: true });
    await rm(appsRoot, { recursive: true, force: true });
  });

  function makeSystem() {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const database = new RealDatabaseService(storage);
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(database, logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    const drafts = new RealDraftService(storage, makeCatalog(), makeValidation());
    const deployments = new RealDeploymentService(
      storage,
      jobs,
      new MockDockerService(),
      drafts,
      routing,
      logging,
      new MockProvisionerService(),
    );
    return { jobs, drafts, deployments };
  }

  async function finalizedDraft(drafts: RealDraftService, version: string, compose = COMPOSE): Promise<string> {
    const { draftId } = await drafts.createDraft({ appId: 'gitea', version });
    await drafts.updateDraft(draftId, { composeOverride: compose });
    await drafts.finalizeDraft(draftId);
    return draftId;
  }

  type Recorded = Exclude<DeploymentSupplyChain, { status: 'not-recorded' }>;
  const served = async (d: RealDeploymentService, id: string) => (await d.getDeployment(id)).supplyChain as Recorded;

  test('install records it; the detail serves it without the fingerprint, unchanged trust, nothing uncovered', async () => {
    const { drafts, deployments } = makeSystem();
    nextRecord = record();
    const dep = await deployments.createFromDraft({
      draftId: await finalizedDraft(drafts, '1.0.0'),
      name: 'gitea',
      options: { autoStart: false },
    });
    const detail = await served(deployments, dep.deploymentId);
    expect(detail).toMatchObject({ trustChanged: false, uncoveredImages: [], required: true });
    expect(detail.sbom.status).toBe('verified');
    expect(detail.summary?.images.length).toBeGreaterThan(0);
    expect(JSON.stringify(detail)).not.toContain('trustFingerprint');
    expect(JSON.stringify(detail)).not.toContain(OFFICIAL_FP);
    // Server-internal reads still have it, for the SBOM download.
    expect((await deployments.getSupplyChainRecord(dep.deploymentId))?.trustFingerprint).toBe(OFFICIAL_FP);
  });

  test('an image the operator added is marked, never refused', async () => {
    const { drafts, deployments } = makeSystem();
    nextRecord = record();
    const dep = await deployments.createFromDraft({
      draftId: await finalizedDraft(drafts, '1.0.0', EDITED),
      name: 'gitea',
      options: { autoStart: false },
    });
    expect((await served(deployments, dep.deploymentId)).uncoveredImages).toEqual([EXTRA]);
  });

  test('promote serves the new release record; rollback serves the target release record', async () => {
    const { jobs, drafts, deployments } = makeSystem();
    nextRecord = record();
    const dep = await deployments.createFromDraft({
      draftId: await finalizedDraft(drafts, '1.0.0'),
      name: 'gitea',
      options: { autoStart: false },
    });
    nextRecord = record({ scan: verdict('scan', 'unsigned', 'missing'), summary: undefined });
    await deployments.promote(dep.deploymentId, {
      draftId: await finalizedDraft(drafts, '1.1.0'),
      options: { autoStart: false },
    });
    const promoted = await served(deployments, dep.deploymentId);
    expect(promoted.scan.status).toBe('unsigned');
    expect(promoted.summary).toBeUndefined();

    const rb = await deployments.rollback(dep.deploymentId, { targetReleaseId: dep.releaseId });
    await waitForJob(jobs, rb.jobId);
    expect((await served(deployments, dep.deploymentId)).scan.status).toBe('verified');
  });

  test('a release without a record is not-recorded, and a draft PATCH cannot forge one', async () => {
    const { drafts, deployments } = makeSystem();
    const { draftId } = await drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    const forged = { composeOverride: COMPOSE, bundleSupplyChain: record() } as unknown as Parameters<
      RealDraftService['updateDraft']
    >[1];
    await drafts.updateDraft(draftId, forged);
    await drafts.finalizeDraft(draftId);
    const dep = await deployments.createFromDraft({ draftId, name: 'gitea', options: { autoStart: false } });
    expect((await deployments.getDeployment(dep.deploymentId)).supplyChain).toEqual({ status: 'not-recorded' });
  });
});

describe('served form', () => {
  const now = { envTrust: {}, official: OFFICIAL_TRUST };

  test('counts and SBOM availability are never served from a non-verified verdict', () => {
    const served = servedBundleSupplyChain(
      record({ sbom: verdict('sbom', 'unverifiable', 'x'), scan: verdict('scan', 'unsigned', 'y') }),
    );
    expect(served.summary).toBeUndefined();
    expect(served.images.every((i) => !i.sbomAvailable)).toBe(true);
  });

  test('trustChanged follows the signature rule', () => {
    expect(toDeploymentSupplyChain(record({ trustFingerprint: 'sha256:old' }), now)).toMatchObject({
      trustChanged: true,
    });
    expect(toDeploymentSupplyChain(undefined, now)).toEqual({ status: 'not-recorded' });
  });

  test('nothing verified: no image is marked uncovered (the verdicts already say so)', () => {
    const r = record({ sbom: verdict('sbom', 'unsigned', 'x'), scan: verdict('scan', 'unsigned', 'y'), images: [] });
    expect(toDeploymentSupplyChain(r, now, EDITED)).toMatchObject({ uncoveredImages: [] });
  });
});
