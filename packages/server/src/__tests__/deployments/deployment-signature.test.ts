/**
 * Spec 013 — the bundle signature verdict flows catalog → draft → finalized
 * manifest → release record, and the deployment surfaces serve the ACTIVE
 * release's verdict: after a promote the new one, after a rollback the target's.
 * A verdict can never be forged through a draft PATCH, and the internal trust
 * fingerprint is never served.
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { BundleSignatureRecord } from '@hola/shared';

import { RealDeploymentService } from '../../services/core/deployment';
import { MockProvisionerService } from '../../services/core/provisioner';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService } from '../../services/core/docker';
import { toDeploymentSignature, sourceSignatureTrust, trustChangedSince } from '../../services/core/signature-surface';
import { trustFingerprint } from '../../services/core/bundle-signature';
import { OFFICIAL_ISSUER, OFFICIAL_STABLE_IDENTITY, OFFICIAL_TRUST } from '../../config/official-trust';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const OFFICIAL_FP = trustFingerprint({ identity: OFFICIAL_STABLE_IDENTITY, issuer: OFFICIAL_ISSUER });

function verdict(over: Partial<BundleSignatureRecord> = {}): BundleSignatureRecord {
  return {
    status: 'verified',
    reason: 'signature verified',
    digest: 'sha256:' + 'a'.repeat(64),
    trustSource: 'official',
    trustFingerprint: OFFICIAL_FP,
    trustDescription: `identity ${OFFICIAL_STABLE_IDENTITY} issued by ${OFFICIAL_ISSUER}`,
    policy: 'optional',
    fromCache: false,
    checkedAt: '2026-12-15T00:00:00.000Z',
    ...over,
  };
}

// The verdict the catalog reports for the NEXT draft created.
let nextSignature: BundleSignatureRecord | undefined;

function makeCatalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'Gitea', icon: '🍵' }),
    getVersionDetail: async () => ({
      defaultEnv: [],
      defaults: { ports: [{ host: 3000, container: 3000, protocol: 'tcp' as const }], volumes: [] },
      ...(nextSignature ? { bundleSignature: nextSignature } : {}),
    }),
  } as unknown as CatalogArg;
}

function makeValidation(): ValidationArg {
  return {
    validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
    preflightCheck: async () => ({ ok: true, checks: [] }),
  } as unknown as ValidationArg;
}

const COMPOSE = 'services:\n  gitea:\n    image: gitea/gitea:1.27.3\n';

async function waitForJob(jobs: RealJobService, id: string, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (job && (job.status === 'completed' || job.status === 'failed')) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('deployment signature surface (spec 013)', () => {
  let dataRoot: string;
  let appsRoot: string;
  let prevAppsBindRoot: string | undefined;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-sig-dep-data-'));
    appsRoot = await mkdtemp(join(tmpdir(), 'hola-sig-dep-apps-'));
    prevAppsBindRoot = process.env.HOLA_APPS_BIND_ROOT;
    process.env.HOLA_APPS_BIND_ROOT = appsRoot;
    nextSignature = undefined;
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

  async function finalizedDraft(drafts: RealDraftService, version: string): Promise<string> {
    const { draftId } = await drafts.createDraft({ appId: 'gitea', version });
    await drafts.updateDraft(draftId, { composeOverride: COMPOSE });
    await drafts.finalizeDraft(draftId);
    return draftId;
  }

  test('install records the verdict; detail and list serve it without the fingerprint', async () => {
    const { drafts, deployments } = makeSystem();
    nextSignature = verdict();
    const dep = await deployments.createFromDraft({
      draftId: await finalizedDraft(drafts, '1.0.0'),
      name: 'gitea',
      options: { autoStart: false },
    });

    const detail = await deployments.getDeployment(dep.deploymentId);
    expect(detail.signature).toMatchObject({
      status: 'verified',
      trustSource: 'official',
      fromCache: false,
      trustChanged: false,
    });
    expect(JSON.stringify(detail.signature)).not.toContain('trustFingerprint');
    const listed = (await deployments.listDeployments({})).items.find((d) => d.id === dep.deploymentId);
    expect(listed?.signature).toEqual(detail.signature);
  });

  test('promote serves the new release verdict; rollback serves the target release verdict', async () => {
    const { jobs, drafts, deployments } = makeSystem();
    nextSignature = verdict();
    const dep = await deployments.createFromDraft({
      draftId: await finalizedDraft(drafts, '1.0.0'),
      name: 'gitea',
      options: { autoStart: false },
    });
    const release1 = dep.releaseId;

    nextSignature = verdict({ status: 'unsigned', reason: 'no signature', trustSource: 'official', fromCache: true });
    await deployments.promote(dep.deploymentId, {
      draftId: await finalizedDraft(drafts, '1.1.0'),
      options: { autoStart: false },
    });
    expect((await deployments.getDeployment(dep.deploymentId)).signature).toMatchObject({
      status: 'unsigned',
      fromCache: true,
    });

    const rb = await deployments.rollback(dep.deploymentId, { targetReleaseId: release1 });
    await waitForJob(jobs, rb.jobId);
    expect((await deployments.getDeployment(dep.deploymentId)).signature).toMatchObject({ status: 'verified' });
  });

  test('a release created without a recorded verdict reads as not-recorded', async () => {
    const { drafts, deployments } = makeSystem();
    const dep = await deployments.createFromDraft({
      draftId: await finalizedDraft(drafts, '1.0.0'),
      name: 'gitea',
      options: { autoStart: false },
    });
    expect((await deployments.getDeployment(dep.deploymentId)).signature).toEqual({ status: 'not-recorded' });
  });

  test('a draft PATCH cannot forge a verdict', async () => {
    const { drafts, deployments } = makeSystem();
    const { draftId } = await drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    const forged = { composeOverride: COMPOSE, bundleSignature: verdict() } as unknown as Parameters<
      RealDraftService['updateDraft']
    >[1];
    await drafts.updateDraft(draftId, forged);
    await drafts.finalizeDraft(draftId);
    const dep = await deployments.createFromDraft({ draftId, name: 'gitea', options: { autoStart: false } });
    expect((await deployments.getDeployment(dep.deploymentId)).signature).toEqual({ status: 'not-recorded' });
  });
});

describe('trustChanged', () => {
  const now = { envTrust: {}, official: OFFICIAL_TRUST };
  const op = { identity: 'https://github.com/acme/x/.github/workflows/p.yml@refs/heads/main', issuer: OFFICIAL_ISSUER };

  test('official verdict is unchanged while the official root is the same', () => {
    expect(trustChangedSince(verdict(), now)).toBe(false);
    expect(trustChangedSince(verdict({ trustFingerprint: 'sha256:other' }), now)).toBe(true);
    expect(trustChangedSince(verdict(), { envTrust: {} })).toBe(true);
  });

  test('operator verdict changes when the operator rotates or removes trust', () => {
    const rec = verdict({ trustSource: 'operator', trustFingerprint: trustFingerprint(op) });
    expect(trustChangedSince(rec, { envTrust: op })).toBe(false);
    expect(trustChangedSince(rec, { envTrust: { ...op, identity: op.identity + 'x' } })).toBe(true);
    expect(trustChangedSince(rec, { envTrust: {} })).toBe(true);
  });

  test('a verdict judged by no trust root changes once operator trust exists (unless policy was none)', () => {
    const rec = verdict({ status: 'unverifiable', trustSource: 'none', trustFingerprint: undefined });
    expect(trustChangedSince(rec, { envTrust: {} })).toBe(false);
    expect(trustChangedSince(rec, { envTrust: op })).toBe(true);
    expect(trustChangedSince({ ...rec, policy: 'none' }, { envTrust: op })).toBe(false);
  });

  test('toDeploymentSignature strips the fingerprint and reports not-recorded', () => {
    expect(toDeploymentSignature(undefined, now)).toEqual({ status: 'not-recorded' });
    const served = toDeploymentSignature(verdict(), now);
    expect('trustFingerprint' in served).toBe(false);
  });
});

describe('sourceSignatureTrust reports the effective policy per source', () => {
  test('unset policy: official required by default, custom optional', () => {
    const now = {
      envTrust: {},
      official: OFFICIAL_TRUST,
      policy: 'optional' as const,
      policySource: 'default' as const,
    };
    expect(sourceSignatureTrust('hola', now)).toMatchObject({ policy: 'required', policySource: 'default' });
    expect(sourceSignatureTrust('hola', now).description).toContain(
      'Signature policy: required (the server default, HOLA_SIGNATURE_POLICY is unset).',
    );
    expect(sourceSignatureTrust('acme', now)).toMatchObject({ policy: 'optional', policySource: 'default' });
  });

  test('explicit policy applies to every source', () => {
    const now = {
      envTrust: {},
      official: OFFICIAL_TRUST,
      policy: 'optional' as const,
      policySource: 'operator' as const,
    };
    expect(sourceSignatureTrust('hola', now)).toMatchObject({ policy: 'optional', policySource: 'operator' });
    expect(sourceSignatureTrust('acme', { ...now, policy: 'required' })).toMatchObject({
      policy: 'required',
      policySource: 'operator',
    });
  });
});

describe('sourceSignatureTrust', () => {
  test('official for the built-in source, operator or none otherwise', () => {
    expect(sourceSignatureTrust('hola', { envTrust: {}, official: OFFICIAL_TRUST }).source).toBe('official');
    expect(sourceSignatureTrust('hola', { envTrust: {}, official: OFFICIAL_TRUST }).description).toContain(
      OFFICIAL_STABLE_IDENTITY,
    );
    expect(sourceSignatureTrust('acme', { envTrust: {}, official: OFFICIAL_TRUST }).source).toBe('none');
    expect(sourceSignatureTrust('acme', { envTrust: { keyPath: '/k.pub' }, official: OFFICIAL_TRUST }).source).toBe(
      'operator',
    );
  });
});
