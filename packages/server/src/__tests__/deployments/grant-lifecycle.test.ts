/**
 * Grant lifecycle end to end (spec 012, US2 + US3; #522, #531, #500).
 *
 * Drives RealDeploymentService over a temp data root with a versioned catalog
 * stub, so each release's declaration comes out of its own finalized manifest:
 *
 *  - a privileged service is refused unless declared AND consented (install,
 *    deploy-time gate, revocation on a running app);
 *  - an upgrade that adds a grant is refused until every addition is answered,
 *    and the answers — and what the upgrade drops — land in the history;
 *  - grants can be added and revoked on a running deployment;
 *  - a pre-012 privileged install is migrated once, fenced, and decays.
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
import { NoneProvisionerService } from '../../services/core/provisioner';
import type { AppSecurityConfig, CreateDeploymentFromDraftRequest, PromoteDeploymentRequest } from '@hola/shared';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

type VersionShape = { provides?: string[]; security?: AppSecurityConfig; compose?: string };

const PLAIN = 'services:\n  app:\n    image: nginx:1.27\n';
const RUNNER = 'services:\n  app:\n    image: nginx:1.27\n  runner:\n    image: docker:27-dind\n    privileged: true\n';
const PRIVILEGED_RUNNER: AppSecurityConfig = {
  elevated: [{ type: 'privileged', reason: 'Runs CI jobs in Docker-in-Docker.', services: ['runner'] }],
};

function makeCatalog(versions: Record<string, VersionShape>): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: appId, icon: '📦' }),
    getVersionDetail: async (appId: string, version: string) => {
      const shape = versions[`${appId}@${version}`] ?? {};
      return { defaultEnv: [], defaults: { ports: [], volumes: [] }, provides: shape.provides, security: shape.security };
    },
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
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** The error code a service error carries, wherever the error class keeps it. */
function codeOf(err: unknown): string | undefined {
  const e = err as { code?: string; details?: { code?: string } };
  return e.details?.code ?? e.code;
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

describe('grant lifecycle (spec 012)', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-grants-'));
  });

  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  function makeSystem(versions: Record<string, VersionShape>) {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const database = new RealDatabaseService(storage);
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(database, logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    const drafts = new RealDraftService(storage, makeCatalog(versions), makeValidation());
    const docker = new MockDockerService();
    const deployments = new RealDeploymentService(storage, jobs, docker, drafts, routing, logging, new NoneProvisionerService());
    return { storage, jobs, drafts, docker, deployments, versions };
  }
  type System = ReturnType<typeof makeSystem>;

  async function finalizedDraft(sys: System, appId: string, version: string): Promise<string> {
    const { draftId } = await sys.drafts.createDraft({ appId, version });
    await sys.drafts.updateDraft(draftId, { composeOverride: sys.versions[`${appId}@${version}`]?.compose ?? PLAIN });
    await sys.drafts.finalizeDraft(draftId);
    return draftId;
  }

  async function install(sys: System, appId: string, answers: Partial<CreateDeploymentFromDraftRequest> = {}) {
    const draftId = await finalizedDraft(sys, appId, '1.0.0');
    return sys.deployments.createFromDraft({ draftId, name: appId, ...answers });
  }

  async function promote(sys: System, id: string, appId: string, version: string, answers: PromoteDeploymentRequest = {}) {
    const draftId = await finalizedDraft(sys, appId, version);
    return sys.deployments.promote(id, { draftId, ...answers, principal: 'admin@example.test' });
  }

  // ---- US2: privileged as a declared, consented grant ----------------------

  test('install refuses a declared privileged service until it is consented, and records the consent', async () => {
    const sys = makeSystem({ 'gitea@1.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER } });

    expect(codeOf(await rejection(install(sys, 'gitea')))).toBe('ELEVATED_CONSENT_REQUIRED');
    expect(codeOf(await rejection(install(sys, 'gitea', { elevatedConsents: ['privileged:app'] })))).toBe('ELEVATED_CONSENT_UNKNOWN');

    const created = await install(sys, 'gitea', { elevatedConsents: ['privileged:runner'] });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    const detail = await sys.deployments.getDeployment(created.deploymentId);
    expect(detail.contracts?.elevated?.map((g) => g.id)).toEqual(['privileged:runner']);
    expect(detail.contracts?.declaredNotGranted).toBeUndefined();
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}`)).toEqual(['consented:privileged:runner']);
  });

  test('a privileged service the manifest does not declare never starts', async () => {
    const sys = makeSystem({ 'sneaky@1.0.0': { compose: RUNNER } });
    const created = await install(sys, 'sneaky');
    const job = await waitForJob(sys.jobs, created.jobId!);
    expect(job.status).toBe('failed');
    expect(JSON.stringify(job)).toContain('privileged:runner');
    expect(sys.docker.composeCalls.some((c) => c.command === 'up')).toBe(false);
  });

  test('revoking a privileged grant on a running app takes it down; re-granting brings it back', async () => {
    const sys = makeSystem({ 'gitea@1.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER } });
    const created = await install(sys, 'gitea', { elevatedConsents: ['privileged:runner'] });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
    const id = created.deploymentId;

    const revoked = await sys.deployments.revokeGrant(id, 'privileged:runner', 'admin@example.test');
    expect(revoked.jobId).toBeDefined();
    const downsBefore = sys.docker.composeCalls.filter((c) => c.command === 'down').length;
    const failed = await waitForJob(sys.jobs, revoked.jobId!);
    expect(failed.status).toBe('failed');
    // Fails visibly AND leaves nothing running with the revoked privilege.
    expect(sys.docker.composeCalls.filter((c) => c.command === 'down').length).toBe(downsBefore + 1);

    let detail = await sys.deployments.getDeployment(id);
    expect(detail.contracts?.elevated).toBeUndefined();
    expect(detail.contracts?.declaredNotGranted).toEqual(['privileged:runner']);

    // Start it again under the new state, then re-grant on the running app.
    await sys.deployments.executeAction(id, { action: 'start' });
    const regranted = await sys.deployments.addGrants(id, { elevatedConsents: ['privileged:runner'] }, 'admin@example.test');
    if (regranted.jobId) expect((await waitForJob(sys.jobs, regranted.jobId)).status).toBe('completed');

    detail = await sys.deployments.getDeployment(id);
    expect(detail.contracts?.elevated?.map((g) => g.id)).toEqual(['privileged:runner']);
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}:${h.principal ?? ''}`)).toEqual([
      'consented:privileged:runner:',
      'revoked:privileged:runner:admin@example.test',
      'consented:privileged:runner:admin@example.test',
    ]);
  });

  test('only declared grants can be added; only held grants can be revoked', async () => {
    const sys = makeSystem({ 'plain@1.0.0': {} });
    const created = await install(sys, 'plain');
    await waitForJob(sys.jobs, created.jobId!);

    const notDeclared = await rejection(sys.deployments.addGrants(created.deploymentId, { grants: ['backup@1'] }));
    expect(codeOf(notDeclared)).toBe('GRANT_NOT_DECLARED');
    const notHeld = await rejection(sys.deployments.revokeGrant(created.deploymentId, 'backup@1'));
    expect(codeOf(notHeld)).toBe('GRANT_NOT_HELD');
    expect((notHeld as { status?: number }).status).toBe(404);
  });

  test('a provider grant can be revoked and re-granted on a running deployment', async () => {
    const sys = makeSystem({ 'backrest@1.0.0': { provides: ['backup@1'] } });
    const created = await install(sys, 'backrest', { grants: ['backup@1'] });
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;

    const revoked = await sys.deployments.revokeGrant(id, 'backup@1', 'admin@example.test');
    expect((await waitForJob(sys.jobs, revoked.jobId!)).status).toBe('completed');
    let detail = await sys.deployments.getDeployment(id);
    expect(detail.contracts?.granted).toBeUndefined();
    expect(detail.contracts?.declaredNotGranted).toEqual(['backup@1']);

    const added = await sys.deployments.addGrants(id, { grants: ['backup@1'] }, 'admin@example.test');
    expect((await waitForJob(sys.jobs, added.jobId!)).status).toBe('completed');
    detail = await sys.deployments.getDeployment(id);
    expect(detail.contracts?.granted).toEqual(['backup@1']);
    expect(detail.grantHistory?.map((h) => h.action)).toEqual(['consented', 'revoked', 'consented']);
    expect(detail.grantHistory?.[1].kinds).toEqual(['apps-data']);
  });

  // Review finding: a grant change on a deployment mid-job (status `installing`)
  // used to queue no restart, so the job in flight — already materialized WITH
  // the privilege — left it running indefinitely after the revocation.
  test('revoking while a job is in flight still queues the restart that removes the privilege', async () => {
    const sys = makeSystem({ 'gitea@1.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER } });
    const created = await install(sys, 'gitea', { elevatedConsents: ['privileged:runner'] });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
    const id = created.deploymentId;

    // Hold the next `compose up` so the restart job is genuinely in flight.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const up = sys.docker.composeUp.bind(sys.docker);
    let held = false;
    sys.docker.composeUp = (async (...args: Parameters<typeof up>) => {
      if (!held) {
        held = true;
        await gate;
      }
      return up(...args);
    }) as typeof sys.docker.composeUp;
    const inFlight = await sys.deployments.executeAction(id, { action: 'restart' });
    for (let i = 0; i < 200 && !held; i++) await new Promise((r) => setTimeout(r, 5));
    expect(held).toBe(true);
    expect((await sys.deployments.getDeployment(id)).status).toBe('installing');

    const revoked = await sys.deployments.revokeGrant(id, 'privileged:runner', 'admin@example.test');
    expect(revoked.jobId).toBeDefined();
    const downsBefore = sys.docker.composeCalls.filter((c) => c.command === 'down').length;
    release();
    expect((await waitForJob(sys.jobs, inFlight.jobId!)).status).toBe('completed');
    // The queued restart refuses the ungranted privilege and takes the app down.
    expect((await waitForJob(sys.jobs, revoked.jobId!)).status).toBe('failed');
    expect(sys.docker.composeCalls.filter((c) => c.command === 'down').length).toBe(downsBefore + 1);
  });

  test('a grant change on a stopped deployment queues nothing; it applies at the next start', async () => {
    const sys = makeSystem({ 'gitea@1.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER } });
    const created = await install(sys, 'gitea', { elevatedConsents: ['privileged:runner'] });
    await waitForJob(sys.jobs, created.jobId!);
    const stop = await sys.deployments.executeAction(created.deploymentId, { action: 'stop' });
    await waitForJob(sys.jobs, stop.jobId!);
    const revoked = await sys.deployments.revokeGrant(created.deploymentId, 'privileged:runner');
    expect(revoked.jobId).toBeUndefined();
  });

  // ---- US3: upgrade delta ---------------------------------------------------

  test('an upgrade that adds a provider role is refused until answered, then records the answer', async () => {
    const sys = makeSystem({ 'backrest@1.0.0': {}, 'backrest@2.0.0': { provides: ['backup@1'] } });
    const created = await install(sys, 'backrest');
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;
    const before = (await sys.deployments.getDeployment(id)).version;

    const refused = await rejection(promote(sys, id, 'backrest', '2.0.0'));
    expect(codeOf(refused)).toBe('GRANT_CONSENT_REQUIRED');
    expect((refused as { details: { unanswered: Array<{ id: string }> } }).details.unanswered.map((g) => g.id)).toEqual(['backup@1']);
    expect((await sys.deployments.getDeployment(id)).version).toBe(before);

    expect(codeOf(await rejection(promote(sys, id, 'backrest', '2.0.0', { grants: ['restore@1'] })))).toBe('GRANT_ANSWER_UNKNOWN');

    const ok = await promote(sys, id, 'backrest', '2.0.0', { grants: ['backup@1'] });
    expect((await waitForJob(sys.jobs, ok.jobId!)).status).toBe('completed');
    const detail = await sys.deployments.getDeployment(id);
    expect(detail.version).toBe('2.0.0');
    expect(detail.contracts?.granted).toEqual(['backup@1']);
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}:${h.principal}`)).toEqual(['consented:backup@1:admin@example.test']);
  });

  test('a declined addition is not granted and stays visible as declared-not-granted', async () => {
    const sys = makeSystem({ 'gitea@1.0.0': {}, 'gitea@2.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER } });
    const created = await install(sys, 'gitea');
    await waitForJob(sys.jobs, created.jobId!);

    const res = await promote(sys, created.deploymentId, 'gitea', '2.0.0', { declinedElevated: ['privileged:runner'] });
    // The new release needs the declined privilege, so it cannot start — visibly.
    expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('failed');
    const detail = await sys.deployments.getDeployment(created.deploymentId);
    expect(detail.contracts?.elevated).toBeUndefined();
    expect(detail.contracts?.declaredNotGranted).toEqual(['privileged:runner']);
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}`)).toEqual(['declined:privileged:runner']);
  });

  test('a role the upgrade drops is removed and the drop is recorded; carried grants are recorded too', async () => {
    const sys = makeSystem({
      'backrest@1.0.0': { provides: ['backup@1', 'restore@1'] },
      'backrest@2.0.0': { provides: ['backup@1'] },
    });
    const created = await install(sys, 'backrest', { grants: ['backup@1', 'restore@1'] });
    await waitForJob(sys.jobs, created.jobId!);

    const res = await promote(sys, created.deploymentId, 'backrest', '2.0.0');
    await waitForJob(sys.jobs, res.jobId!);
    const detail = await sys.deployments.getDeployment(created.deploymentId);
    expect(detail.contracts?.granted).toEqual(['backup@1']);
    expect(detail.grantHistory?.slice(2).map((h) => `${h.action}:${h.grant}`)).toEqual(['carried:backup@1', 'dropped:restore@1']);
  });

  // ---- Legacy migration -----------------------------------------------------

  test('a pre-012 privileged install is migrated once, fenced, and runs until its release changes', async () => {
    const versions = { 'gitea@1.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER } };
    const sys = makeSystem(versions);
    const created = await install(sys, 'gitea', { elevatedConsents: ['privileged:runner'] });
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;

    // Rewrite the record into its pre-012 shape and forget the migration ran.
    const path = `deployments/${id}/metadata.json`;
    const record = JSON.parse((await sys.storage.readFile(path)).toString('utf-8'));
    delete record.grantedElevated;
    delete record.grantHistory;
    await sys.storage.writeFile(path, JSON.stringify(record));
    await sys.storage.deleteFile('config/legacy-elevated-migration.json');

    const after = makeSystem(versions);
    let detail = await after.deployments.getDeployment(id);
    expect(detail.contracts?.legacyElevated).toEqual([{ type: 'privileged', service: 'runner' }]);
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}`)).toEqual(['legacy-migrated:privileged:runner']);
    const restart = await after.deployments.executeAction(id, { action: 'restart' });
    expect((await waitForJob(after.jobs, restart.jobId!)).status).toBe('completed');

    // Revoke the legacy record; a later boot must not re-stamp it (the marker fences the migration).
    await after.deployments.revokeGrant(id, 'legacy:privileged:runner', 'admin@example.test');
    const third = makeSystem(versions);
    detail = await third.deployments.getDeployment(id);
    expect(detail.contracts?.legacyElevated).toBeUndefined();
    expect(detail.contracts?.declaredNotGranted).toEqual(['privileged:runner']);
  });

  // Review finding: the legacy record was keyed only on its release id and was
  // never removed by an upgrade, so rolling back to that release revived it —
  // and with it a privilege the operator had just DECLINED on the upgrade.
  test('a legacy elevated grant ends at the first upgrade: a rollback to its release does not revive it', async () => {
    const versions = {
      'gitea@1.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER },
      'gitea@2.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER },
    };
    const sys = makeSystem(versions);
    const created = await install(sys, 'gitea', { elevatedConsents: ['privileged:runner'] });
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;
    const path = `deployments/${id}/metadata.json`;
    const record = JSON.parse((await sys.storage.readFile(path)).toString('utf-8'));
    delete record.grantedElevated;
    delete record.grantHistory;
    await sys.storage.writeFile(path, JSON.stringify(record));
    await sys.storage.deleteFile('config/legacy-elevated-migration.json');

    const after = makeSystem(versions);
    expect((await after.deployments.getDeployment(id)).contracts?.legacyElevated).toEqual([{ type: 'privileged', service: 'runner' }]);

    const up = await promote(after, id, 'gitea', '2.0.0', { declinedElevated: ['privileged:runner'] });
    expect((await waitForJob(after.jobs, up.jobId!)).status).toBe('failed');

    const back = await after.deployments.rollback(id, {});
    expect((await waitForJob(after.jobs, back.jobId!)).status).toBe('failed');
    const detail = await after.deployments.getDeployment(id);
    expect(detail.version).toBe('1.0.0');
    expect(detail.contracts?.legacyElevated).toBeUndefined();
    expect(detail.contracts?.elevated).toBeUndefined();
  });
});
