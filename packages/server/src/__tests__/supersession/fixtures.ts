/**
 * Spec 024 fixtures: a catalog of one official app whose versions carry
 * verified scan summaries, and a deployment stack wired to it.
 */
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { BundleSupplyChainRecord, CatalogAppVersion, KevRecord, ScanSummaryView, ScanWaiver } from '@hola/shared';
import { RealDeploymentService } from '../../services/core/deployment';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService } from '../../services/core/docker';
import { MockProvisionerService } from '../../services/core/provisioner';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

export const REPO = 'docker.io/example/app';
export const CVE = 'CVE-2026-1000';
export const COMPOSE = 'services:\n  app:\n    image: busybox:1.36\n';

export function summary(o: { fixable?: string[]; waivers?: ScanWaiver[]; kev?: KevRecord } = {}): ScanSummaryView {
  const fixable = o.fixable ?? [];
  return {
    scanner: { name: 'trivy', version: '0.70.0' },
    db: { ref: 'mirror.gcr.io/aquasec/trivy-db@sha256:' + 'd'.repeat(64), updatedAt: '2026-12-22T00:00:00Z' },
    scannedAt: '2026-12-22T00:00:00Z',
    images: [
      {
        service: 'app',
        ref: `${REPO}:1@sha256:${'1'.repeat(64)}`,
        platform: 'linux/amd64',
        counts: { critical: fixable.length, high: 0, medium: 0, low: 0, unknown: 0 },
        fixable: { critical: fixable.length, high: 0 },
        fixableIds: { critical: fixable, high: [] },
        upstreamSignature: 'not-declared',
      },
    ],
    waivers: o.waivers ?? [],
    ...(o.kev ? { kev: o.kev } : {}),
  };
}

export const waived = (over: Partial<ScanWaiver> = {}): ScanWaiver => ({
  id: CVE,
  repository: REPO,
  expires: '2027-01-21',
  reason: 'Present in the pinned image; fixed upstream in the next release.',
  ...over,
});

export const kev = (exploited: string[]): KevRecord => ({
  catalogVersion: '2026.12.20',
  dateReleased: '2026-12-20T00:00:00Z',
  sha256: 'a'.repeat(64),
  exploited,
});

export function record(
  s: ScanSummaryView | undefined,
  over: Partial<BundleSupplyChainRecord> = {},
): BundleSupplyChainRecord {
  return {
    sbom: { kind: 'sbom', status: 'verified', reason: 'verified', predicateType: 'https://spdx.dev/Document' },
    scan: s
      ? {
          kind: 'scan',
          status: 'verified',
          reason: 'verified',
          predicateType: 'https://cosign.sigstore.dev/attestation/vuln/v1',
        }
      : {
          kind: 'scan',
          status: 'unverifiable',
          reason: 'no attestation verified',
          predicateType: 'https://cosign.sigstore.dev/attestation/vuln/v1',
        },
    grandfathered: false,
    required: true,
    digest: 'sha256:' + 'b'.repeat(64),
    trustSource: 'official',
    images: [],
    ...(s ? { summary: s } : {}),
    policy: 'required',
    fromCache: false,
    checkedAt: '2026-12-23T00:00:00Z',
    ...over,
  } as BundleSupplyChainRecord;
}

export type Versions = Record<string, { channel?: string; supplyChain?: BundleSupplyChainRecord; fail?: string }>;

export function makeCatalog(versions: Versions): CatalogArg & { pulls: string[]; officialPulls: string[] } {
  const pulls: string[] = [];
  const catalog = {
    pulls,
    getApp: async (appId: string) => ({ id: appId, name: appId, icon: 'x' }),
    getVersions: async () => ({
      items: Object.entries(versions).map(([version, v]): CatalogAppVersion => ({
        version,
        createdAt: '2026-12-01T00:00:00Z',
        channel: v.channel ?? 'stable',
      })),
      total: Object.keys(versions).length,
    }),
    getVersionDetail: async (_appId: string, version: string) => {
      pulls.push(version);
      const v = versions[version];
      if (!v) throw new Error(`no version ${version}`);
      if (v.fail) throw new Error(v.fail);
      return {
        version,
        resolvedVersion: version,
        defaultEnv: [],
        defaults: { ports: [{ container: 80, protocol: 'tcp' }], volumes: [] },
        ...(v.supplyChain ? { bundleSupplyChain: v.supplyChain } : {}),
      };
    },
    // Install by registry address: the by-ref pull is judged by the operator's root
    // (no official summary); the official re-verification reads the version's record.
    officialPulls: [] as string[],
    getVersionDetailByRef: async (ociRef: string) => {
      const name = ociRef.split('@')[0]!.split('/').pop()!;
      const colon = name.indexOf(':');
      return {
        appId: colon >= 0 ? name.slice(0, colon) : name,
        version: colon >= 0 ? name.slice(colon + 1) : 'latest',
        defaultEnv: [],
        defaults: { ports: [{ container: 80, protocol: 'tcp' }], volumes: [] },
        composeOverride: COMPOSE,
      };
    },
    getOfficialVersionDetailByRef: async (_appId: string, version: string, ociRef: string) => {
      catalog.officialPulls.push(ociRef);
      const v = versions[version];
      if (!v?.supplyChain) throw new Error(`no official record for ${version}`);
      return { version, defaultEnv: [], bundleSupplyChain: v.supplyChain };
    },
  };
  return catalog as unknown as CatalogArg & { pulls: string[]; officialPulls: string[] };
}

function makeValidation(): ValidationArg {
  return {
    validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
    preflightCheck: async () => ({ ok: true, checks: [] }),
  } as unknown as ValidationArg;
}

export type Logged = Array<{ message: string; meta?: Record<string, unknown> }>;

export async function makeStack(versions: Versions) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'hola-024-'));
  const storage = new RealStorageService({ holaDir: dataRoot });
  const database = new RealDatabaseService(storage);
  const logging = new RealLoggingService(storage);
  const jobs = new RealJobService(database, logging);
  const routing = new RealRoutingService(storage, { baseDomain: 'example.com' });
  const catalog = makeCatalog(versions);
  const drafts = new RealDraftService(storage, catalog, makeValidation(), undefined, routing);
  const deployments = new RealDeploymentService(
    storage,
    jobs,
    new MockDockerService(),
    drafts,
    routing,
    logging,
    new MockProvisionerService(),
    catalog as never,
  );
  drafts.setDeploymentsService(deployments);
  // Capture the service's warn lines (the audit trail the spec requires).
  const warned: Logged = [];
  const logger = (deployments as unknown as { logger: { warn: (m: string, meta?: Record<string, unknown>) => void } })
    .logger;
  const original = logger.warn.bind(logger);
  logger.warn = (message: string, meta?: Record<string, unknown>) => {
    warned.push({ message, meta });
    original(message, meta);
  };
  return { dataRoot, storage, jobs, drafts, deployments, catalog, warned };
}

export async function waitForJob(jobs: RealJobService, id: string, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (job && (job.status === 'completed' || job.status === 'failed')) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last status: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
