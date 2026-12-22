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
/** RUNNER as a later release ships it: same privilege, a different app image, so a render tells the two apart. */
const RUNNER_V2 =
  'services:\n  app:\n    image: nginx:1.28\n  runner:\n    image: docker:27-dind\n    privileged: true\n';
/** Declares the privilege (see PRIVILEGED_RUNNER) but runs without it: a release a decline can still start. */
const RUNNER_UNPRIVILEGED = 'services:\n  app:\n    image: nginx:1.28\n  runner:\n    image: docker:27-dind\n';
const PRIVILEGED_RUNNER: AppSecurityConfig = {
  elevated: [{ type: 'privileged', reason: 'Runs CI jobs in Docker-in-Docker.', services: ['runner'] }],
};

function makeCatalog(versions: Record<string, VersionShape>): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: appId, icon: '📦' }),
    getVersionDetail: async (appId: string, version: string) => {
      const shape = versions[`${appId}@${version}`] ?? {};
      return {
        defaultEnv: [],
        defaults: { ports: [], volumes: [] },
        provides: shape.provides,
        security: shape.security,
      };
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
    const deployments = new RealDeploymentService(
      storage,
      jobs,
      docker,
      drafts,
      routing,
      logging,
      new NoneProvisionerService(),
    );
    return { storage, jobs, drafts, docker, deployments, logging, versions };
  }
  type System = ReturnType<typeof makeSystem>;

  /** The persisted record: the grant fields and rollback pointers are not all on the public detail. */
  async function record(sys: System, id: string): Promise<Record<string, unknown>> {
    return JSON.parse((await sys.storage.readFile(`deployments/${id}/metadata.json`)).toString('utf-8'));
  }

  /** The grant-bearing fields of a persisted record, absent ones absent. */
  function grantFields(rec: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const k of [
      'grantedContracts',
      'grantedPrivileges',
      'legacyGrantedPrivileges',
      'grantedElevated',
      'legacyElevated',
    ]) {
      if (k in rec) out[k] = rec[k];
    }
    return out;
  }

  function deploymentLog(sys: System, id: string): string {
    return sys.logging
      .recentLogs({ kind: 'deployment', id })
      .map((l) => l.message)
      .join('\n');
  }

  /**
   * Make every `compose pull` fail — the failure a promote's job meets before
   * `up` — optionally holding the first one until `release()` so the test can
   * act while the job is in flight.
   */
  function failPulls(sys: System, opts: { hold?: boolean } = {}) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const state = { held: false, release: () => release() };
    sys.docker.composePull = (async () => {
      if (opts.hold && !state.held) {
        state.held = true;
        await gate;
      }
      return { success: false, output: 'registry unreachable' };
    }) as typeof sys.docker.composePull;
    return state;
  }

  /** Rewrite a privileged install's record into its pre-012 shape and boot a fresh system, which migrates it. */
  async function asLegacyInstall(sys: System, id: string, versions: Record<string, VersionShape>): Promise<System> {
    const path = `deployments/${id}/metadata.json`;
    const rec = await record(sys, id);
    delete rec.grantedElevated;
    delete rec.grantHistory;
    await sys.storage.writeFile(path, JSON.stringify(rec));
    await sys.storage.deleteFile('config/legacy-elevated-migration.json');
    const after = makeSystem(versions);
    expect((await after.deployments.getDeployment(id)).contracts?.legacyElevated).toEqual([
      { type: 'privileged', service: 'runner' },
    ]);
    return after;
  }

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

  async function promote(
    sys: System,
    id: string,
    appId: string,
    version: string,
    answers: PromoteDeploymentRequest = {},
  ) {
    const draftId = await finalizedDraft(sys, appId, version);
    return sys.deployments.promote(id, { draftId, ...answers, principal: 'admin@example.test' });
  }

  // ---- US2: privileged as a declared, consented grant ----------------------

  test('install refuses a declared privileged service until it is consented, and records the consent', async () => {
    const sys = makeSystem({ 'gitea@1.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER } });

    expect(codeOf(await rejection(install(sys, 'gitea')))).toBe('ELEVATED_CONSENT_REQUIRED');
    expect(codeOf(await rejection(install(sys, 'gitea', { elevatedConsents: ['privileged:app'] })))).toBe(
      'ELEVATED_CONSENT_UNKNOWN',
    );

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

    // Count before revoking: the revoke job may run its `down` before revokeGrant returns.
    const downsBefore = sys.docker.composeCalls.filter((c) => c.command === 'down').length;
    const revoked = await sys.deployments.revokeGrant(id, 'privileged:runner', 'admin@example.test');
    expect(revoked.jobId).toBeDefined();
    const failed = await waitForJob(sys.jobs, revoked.jobId!);
    expect(failed.status).toBe('failed');
    // Fails visibly AND leaves nothing running with the revoked privilege.
    expect(sys.docker.composeCalls.filter((c) => c.command === 'down').length).toBe(downsBefore + 1);

    let detail = await sys.deployments.getDeployment(id);
    expect(detail.contracts?.elevated).toBeUndefined();
    expect(detail.contracts?.declaredNotGranted).toEqual(['privileged:runner']);

    // Start it again under the new state, then re-grant on the running app.
    await sys.deployments.executeAction(id, { action: 'start' });
    const regranted = await sys.deployments.addGrants(
      id,
      { elevatedConsents: ['privileged:runner'] },
      'admin@example.test',
    );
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
    expect(added.outcome).toBe('restart-queued');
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
    expect(revoked.outcome).toBe('next-start');
  });

  test('a grant change on an `autoStart: false` deployment never started queues nothing; `start` then runs it (#723)', async () => {
    const sys = makeSystem({ 'backrest@1.0.0': { provides: ['backup@1'] } });
    const created = await install(sys, 'backrest', { grants: ['backup@1'], options: { autoStart: false } });
    expect(created.jobId).toBeUndefined();
    const id = created.deploymentId;
    expect((await sys.deployments.getDeployment(id)).status).toBe('stopped');

    const revoked = await sys.deployments.revokeGrant(id, 'backup@1', 'admin@example.test');
    expect(revoked.jobId).toBeUndefined();
    expect(await sys.jobs.listJobs({ deploymentId: id })).toEqual([]);
    expect(sys.docker.composeCalls).toEqual([]);
    let detail = await sys.deployments.getDeployment(id);
    expect(detail.status).toBe('stopped');
    expect(detail.contracts?.granted).toBeUndefined();
    expect(detail.contracts?.declaredNotGranted).toEqual(['backup@1']);

    // An operator's start runs the first deploy, without the revoked grant.
    const start = await sys.deployments.executeAction(id, { action: 'start' });
    expect((await waitForJob(sys.jobs, start.jobId!)).status).toBe('completed');
    expect(sys.docker.composeCalls.map((c) => c.command)).toContain('up');
    detail = await sys.deployments.getDeployment(id);
    expect(detail.status).toBe('running');
    expect(detail.contracts?.granted).toBeUndefined();
  });

  test('a stop accepted while the grant change waits for the lock: the change is saved, nothing is started (#712)', async () => {
    const sys = makeSystem({ 'backrest@1.0.0': { provides: ['backup@1'] } });
    const created = await install(sys, 'backrest', { grants: ['backup@1'] });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
    const id = created.deploymentId;

    // Hold the lock as another job would, and let ONE advisory busy check through.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const held = sys.jobs.runExclusive(id, () => gate);
    const revoked = await sys.deployments.revokeGrant(id, 'backup@1', 'admin@example.test');
    expect(revoked.jobId).toBeDefined();
    const stop = await sys.deployments.executeAction(id, { action: 'stop' });
    sys.docker.composeCalls.length = 0;
    release();
    await held;

    expect((await waitForJob(sys.jobs, revoked.jobId!)).status).toBe('completed');
    expect((await waitForJob(sys.jobs, stop.jobId!)).status).toBe('completed');
    expect(sys.docker.composeCalls.map((c) => c.command)).toEqual(['down']);
    const detail = await sys.deployments.getDeployment(id);
    expect(detail.status).toBe('stopped');
    expect(detail.contracts?.granted).toBeUndefined();
    expect(detail.contracts?.declaredNotGranted).toEqual(['backup@1']);
    expect(deploymentLog(sys, id)).toContain(
      'The grant change is saved; the app was stopped after it was queued, so it applies the next time the app starts.',
    );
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
    expect((refused as { details: { unanswered: Array<{ id: string }> } }).details.unanswered.map((g) => g.id)).toEqual(
      ['backup@1'],
    );
    expect((await sys.deployments.getDeployment(id)).version).toBe(before);

    expect(codeOf(await rejection(promote(sys, id, 'backrest', '2.0.0', { grants: ['restore@1'] })))).toBe(
      'GRANT_ANSWER_UNKNOWN',
    );

    const ok = await promote(sys, id, 'backrest', '2.0.0', { grants: ['backup@1'] });
    expect((await waitForJob(sys.jobs, ok.jobId!)).status).toBe('completed');
    const detail = await sys.deployments.getDeployment(id);
    expect(detail.version).toBe('2.0.0');
    expect(detail.contracts?.granted).toEqual(['backup@1']);
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}:${h.principal}`)).toEqual([
      'consented:backup@1:admin@example.test',
    ]);
  });

  // Spec 014 × 012: the new release needs the declined privilege, so its job
  // fails before `up` and the promote is reverted. The revert puts the grants
  // back as they were — which here means the decline still grants nothing.
  test('a declined addition is not granted and stays visible as declared-not-granted', async () => {
    const sys = makeSystem({
      'gitea@1.0.0': {},
      'gitea@2.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER },
      'gitea@3.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER_UNPRIVILEGED },
    });
    const created = await install(sys, 'gitea');
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;

    const res = await promote(sys, id, 'gitea', '2.0.0', { declinedElevated: ['privileged:runner'] });
    // The new release needs the declined privilege, so it cannot start — visibly.
    const failed = await waitForJob(sys.jobs, res.jobId!);
    expect(failed.status).toBe('failed');
    expect(JSON.stringify(failed)).toContain('privileged:runner');
    let detail = await sys.deployments.getDeployment(id);
    expect(detail.version).toBe('1.0.0');
    expect(detail.contracts?.elevated).toBeUndefined();
    expect('grantedElevated' in (await record(sys, id))).toBe(false);
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}`)).toEqual([
      'declined:privileged:runner',
      'reverted:*',
    ]);

    // A later run of the restored release holds nothing elevated either.
    const restart = await sys.deployments.executeAction(id, { action: 'restart' });
    expect((await waitForJob(sys.jobs, restart.jobId!)).status).toBe('completed');
    expect((await sys.deployments.getDeployment(id)).contracts?.elevated).toBeUndefined();

    // And a later upgrade asks again: the decline (or its revert) never turned into a grant.
    const unanswered = await rejection(promote(sys, id, 'gitea', '3.0.0'));
    expect(codeOf(unanswered)).toBe('GRANT_CONSENT_REQUIRED');
    expect(
      (unanswered as { details: { unanswered: Array<{ id: string }> } }).details.unanswered.map((g) => g.id),
    ).toEqual(['privileged:runner']);

    // Declined on a release that can run without it: not granted, and visible as declared-not-granted.
    const ok = await promote(sys, id, 'gitea', '3.0.0', { declinedElevated: ['privileged:runner'] });
    expect((await waitForJob(sys.jobs, ok.jobId!)).status).toBe('completed');
    detail = await sys.deployments.getDeployment(id);
    expect(detail.version).toBe('3.0.0');
    expect(detail.contracts?.elevated).toBeUndefined();
    expect(detail.contracts?.declaredNotGranted).toEqual(['privileged:runner']);
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}`)).toEqual([
      'declined:privileged:runner',
      'reverted:*',
      'declined:privileged:runner',
    ]);
  });

  // #668: the refusal came from the gate inside `materializeComposeOrStop`,
  // which stopped the app's containers first — the PREVIOUS release's, which
  // nothing had touched yet. The revert then put the pointer back on a release
  // that was no longer running. The mock's containers survive a `down` unless
  // told otherwise, so this one stops them the way Docker would.
  test('declining a privilege on an upgrade leaves the previous release running', async () => {
    const sys = makeSystem({ 'gitea@1.0.0': {}, 'gitea@2.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER } });
    const created = await install(sys, 'gitea');
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
    const id = created.deploymentId;

    const down = sys.docker.composeDown.bind(sys.docker);
    sys.docker.composeDown = (async (...args: Parameters<typeof down>) => {
      sys.docker.healthByProject.set(args[1], [{ name: 'app', state: 'exited', status: 'Exited (0)' }]);
      return down(...args);
    }) as typeof sys.docker.composeDown;
    const callsBefore = sys.docker.composeCalls.length;

    const res = await promote(sys, id, 'gitea', '2.0.0', { declinedElevated: ['privileged:runner'] });
    const failed = await waitForJob(sys.jobs, res.jobId!);
    expect(failed.status).toBe('failed');
    expect(JSON.stringify(failed)).toContain('privileged:runner');

    // Nothing of the running project was touched: no down, no pull, no up.
    expect(sys.docker.composeCalls.slice(callsBefore)).toEqual([]);
    const detail = await sys.deployments.getDeployment(id);
    expect(detail.version).toBe('1.0.0');
    expect(detail.status).toBe('running');
    const log = deploymentLog(sys, id);
    expect(log).toContain("the running release's containers were not touched");
    expect(log).toContain('is active again and still running');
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
    expect(detail.grantHistory?.slice(2).map((h) => `${h.action}:${h.grant}`)).toEqual([
      'carried:backup@1',
      'dropped:restore@1',
    ]);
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

  // #667: the test above says the legacy grant "runs until its release changes"
  // but never changes the release; only the pure model covered the decay. Here
  // the release changes without an upgrade recording anything (a rollback), and
  // the deploy-time gate stops honouring the record.
  test('a migrated legacy grant is honoured only on its release: after the release changes the gate refuses', async () => {
    const versions = {
      'gitea@1.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER },
      'gitea@2.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER_V2 },
    };
    const sys = makeSystem(versions);
    const created = await install(sys, 'gitea', { elevatedConsents: ['privileged:runner'] });
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;
    const up = await promote(sys, id, 'gitea', '2.0.0');
    expect((await waitForJob(sys.jobs, up.jobId!)).status).toBe('completed');

    // Pre-012 shape on 2.0.0: the privilege is held only through the legacy record for 2.0.0's release.
    const after = await asLegacyInstall(sys, id, versions);
    expect((await record(after, id)).legacyElevated).toMatchObject({ releaseId: up.releaseId });
    const restart = await after.deployments.executeAction(id, { action: 'restart' });
    expect((await waitForJob(after.jobs, restart.jobId!)).status).toBe('completed'); // runs on its release

    const back = await after.deployments.rollback(id, {});
    const job = await waitForJob(after.jobs, back.jobId!);
    expect(job.status).toBe('failed');
    expect(JSON.stringify(job)).toContain('privileged:runner');
    const detail = await after.deployments.getDeployment(id);
    expect(detail.version).toBe('1.0.0');
    expect(detail.contracts?.elevated).toBeUndefined();
    expect(detail.contracts?.declaredNotGranted).toEqual(['privileged:runner']);
  });

  // Review finding: the legacy record was keyed only on its release id and was
  // never removed by an upgrade, so rolling back to that release revived it —
  // and with it a privilege the operator had just DECLINED on the upgrade.
  // The upgrade has to SUCCEED here: one that never starts is reverted with its
  // grants (below), so the legacy record is only gone for good once an upgrade
  // has actually happened.
  for (const [label, v2, answers] of [
    [
      'declines it',
      { security: PRIVILEGED_RUNNER, compose: RUNNER_UNPRIVILEGED },
      { declinedElevated: ['privileged:runner'] },
    ],
    ['no longer declares it', { compose: PLAIN }, {}],
  ] as Array<[string, VersionShape, PromoteDeploymentRequest]>) {
    test(`a legacy elevated grant ends at the first upgrade (the upgrade ${label}): a rollback to its release does not revive it`, async () => {
      const versions = { 'gitea@1.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER }, 'gitea@2.0.0': v2 };
      const sys = makeSystem(versions);
      const created = await install(sys, 'gitea', { elevatedConsents: ['privileged:runner'] });
      await waitForJob(sys.jobs, created.jobId!);
      const id = created.deploymentId;
      const after = await asLegacyInstall(sys, id, versions);

      const up = await promote(after, id, 'gitea', '2.0.0', answers);
      expect((await waitForJob(after.jobs, up.jobId!)).status).toBe('completed');
      let detail = await after.deployments.getDeployment(id);
      expect(detail.version).toBe('2.0.0');
      expect(detail.contracts?.legacyElevated).toBeUndefined();

      const back = await after.deployments.rollback(id, {});
      const job = await waitForJob(after.jobs, back.jobId!);
      expect(job.status).toBe('failed');
      expect(JSON.stringify(job)).toContain('privileged:runner');
      detail = await after.deployments.getDeployment(id);
      expect(detail.version).toBe('1.0.0');
      expect(detail.contracts?.legacyElevated).toBeUndefined();
      expect(detail.contracts?.elevated).toBeUndefined();
      expect('legacyElevated' in (await record(after, id))).toBe(false);
    });
  }

  // ---- A promote reverted before `up` (spec 014 FR-003) reverts its grants ----

  test('an upgrade that never starts gives the legacy elevated grant back, and the restored release renders', async () => {
    const versions = {
      'gitea@1.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER },
      'gitea@2.0.0': { security: PRIVILEGED_RUNNER, compose: RUNNER_V2 },
    };
    const sys = makeSystem(versions);
    const created = await install(sys, 'gitea', { elevatedConsents: ['privileged:runner'] });
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;
    const after = await asLegacyInstall(sys, id, versions);
    const before = grantFields(await record(after, id));
    expect(before.legacyElevated).toBeDefined();

    const up = await promote(after, id, 'gitea', '2.0.0', { declinedElevated: ['privileged:runner'] });
    expect((await waitForJob(after.jobs, up.jobId!)).status).toBe('failed');

    const detail = await after.deployments.getDeployment(id);
    expect(detail.version).toBe('1.0.0');
    expect(detail.contracts?.legacyElevated).toEqual([{ type: 'privileged', service: 'runner' }]);
    expect(grantFields(await record(after, id))).toEqual(before);
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}`)).toEqual([
      'legacy-migrated:privileged:runner',
      'declined:privileged:runner',
      'reverted:*',
    ]);
    expect(detail.grantHistory?.at(-1)).toMatchObject({ action: 'reverted', grant: '*', releaseId: up.releaseId });
    expect(detail.grantHistory?.at(-1)?.note).toContain('2.0.0');

    // The revert re-rendered the restored release: it passed the deploy-time gate.
    const log = deploymentLog(after, id);
    expect(log).toContain('is active again');
    expect(log).not.toContain('Could not restore');
    const runtime = (await after.storage.readFile(`deployments/${id}/runtime/docker-compose.yml`)).toString('utf-8');
    expect(runtime).toContain('nginx:1.27');
    expect(runtime).not.toContain('nginx:1.28');

    // And it keeps running under the restored grant.
    const restart = await after.deployments.executeAction(id, { action: 'restart' });
    expect((await waitForJob(after.jobs, restart.jobId!)).status).toBe('completed');
  });

  test('an upgrade that never starts gives back a role it dropped', async () => {
    const sys = makeSystem({
      'backrest@1.0.0': { provides: ['backup@1', 'restore@1'] },
      'backrest@2.0.0': { provides: ['backup@1'] },
    });
    const created = await install(sys, 'backrest', { grants: ['backup@1', 'restore@1'] });
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;
    const before = grantFields(await record(sys, id));

    failPulls(sys);
    const res = await promote(sys, id, 'backrest', '2.0.0');
    expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('failed');

    const detail = await sys.deployments.getDeployment(id);
    expect(detail.version).toBe('1.0.0');
    expect(detail.contracts?.granted).toEqual(['backup@1', 'restore@1']);
    expect(grantFields(await record(sys, id))).toEqual(before);
    // The upgrade's answers stay on record; the revert is recorded after them.
    expect(detail.grantHistory?.slice(2).map((h) => `${h.action}:${h.grant}`)).toEqual([
      'carried:backup@1',
      'dropped:restore@1',
      'reverted:*',
    ]);
  });

  test('an upgrade that never starts takes back a grant consented for it', async () => {
    const sys = makeSystem({ 'backrest@1.0.0': {}, 'backrest@2.0.0': { provides: ['backup@1'] } });
    const created = await install(sys, 'backrest');
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;

    failPulls(sys);
    const res = await promote(sys, id, 'backrest', '2.0.0', { grants: ['backup@1'] });
    expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('failed');

    const rec = await record(sys, id);
    expect(grantFields(rec)).toEqual({}); // absent before, absent again — not `[]`
    const detail = await sys.deployments.getDeployment(id);
    expect(detail.version).toBe('1.0.0');
    expect(detail.contracts?.granted).toBeUndefined();
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}:${h.principal ?? ''}`)).toEqual([
      'consented:backup@1:admin@example.test',
      'reverted:*:',
    ]);
    expect(deploymentLog(sys, id)).toContain('its grant changes no longer apply');
  });

  test('an upgrade with no grant changes that never starts records no revert in the history', async () => {
    const sys = makeSystem({ 'plain@1.0.0': {}, 'plain@2.0.0': {} });
    const created = await install(sys, 'plain');
    await waitForJob(sys.jobs, created.jobId!);

    failPulls(sys);
    const res = await promote(sys, created.deploymentId, 'plain', '2.0.0');
    expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('failed');
    const detail = await sys.deployments.getDeployment(created.deploymentId);
    expect(detail.version).toBe('1.0.0');
    expect(detail.grantHistory).toBeUndefined();
  });

  // Grant changes take no lifecycle lock, so a revoke can land between the
  // promote and its job's failure. Restoring the pre-promote snapshot blindly
  // would hand back a grant the operator had just taken away.
  test('a grant revoked while the reverted upgrade was in flight stays revoked', async () => {
    const sys = makeSystem({
      'backrest@1.0.0': { provides: ['backup@1'] },
      'backrest@2.0.0': { provides: ['backup@1'] },
    });
    const created = await install(sys, 'backrest', { grants: ['backup@1'] });
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;

    const pulls = failPulls(sys, { hold: true });
    const res = await promote(sys, id, 'backrest', '2.0.0');
    for (let i = 0; i < 200 && !pulls.held; i++) await new Promise((r) => setTimeout(r, 5));
    expect(pulls.held).toBe(true);

    const revoked = await sys.deployments.revokeGrant(id, 'backup@1', 'admin@example.test');
    pulls.release();
    expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('failed');

    const detail = await sys.deployments.getDeployment(id);
    expect(detail.version).toBe('1.0.0');
    expect(detail.contracts?.granted).toBeUndefined();
    expect(detail.contracts?.declaredNotGranted).toEqual(['backup@1']);
    expect(grantFields(await record(sys, id))).toEqual({});
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}`)).toEqual([
      'consented:backup@1',
      'carried:backup@1',
      'revoked:backup@1',
      'reverted:*',
    ]);
    expect(detail.grantHistory?.at(-1)?.note).toContain('revoked after the upgrade was recorded: backup@1');
    if (revoked.jobId) await waitForJob(sys.jobs, revoked.jobId);
    expect((await sys.deployments.getDeployment(id)).contracts?.granted).toBeUndefined();
  });

  test('a grant revoked and granted again while the reverted upgrade was in flight is held', async () => {
    const sys = makeSystem({
      'backrest@1.0.0': { provides: ['backup@1'] },
      'backrest@2.0.0': { provides: ['backup@1'] },
    });
    const created = await install(sys, 'backrest', { grants: ['backup@1'] });
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;
    const before = grantFields(await record(sys, id));

    const pulls = failPulls(sys, { hold: true });
    const res = await promote(sys, id, 'backrest', '2.0.0');
    for (let i = 0; i < 200 && !pulls.held; i++) await new Promise((r) => setTimeout(r, 5));
    expect(pulls.held).toBe(true);

    await sys.deployments.revokeGrant(id, 'backup@1', 'admin@example.test');
    await sys.deployments.addGrants(id, { grants: ['backup@1'] }, 'admin@example.test');
    pulls.release();
    expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('failed');

    const detail = await sys.deployments.getDeployment(id);
    expect(detail.contracts?.granted).toEqual(['backup@1']);
    expect(grantFields(await record(sys, id))).toEqual(before);
    expect(detail.grantHistory?.at(-1)?.note).not.toContain('revoked after');
  });

  // ---- A promote racing a grant change (#669) --------------------------------
  //
  // `promote` computed the delta before taking any lock, and grant changes took
  // none: a revoke landing before the answers were recorded was overwritten by
  // the stale delta, which carried the revoked grant back.

  test('a grant revoked after the upgrade was checked is not carried back: the upgrade asks again', async () => {
    const sys = makeSystem({
      'backrest@1.0.0': { provides: ['backup@1'] },
      'backrest@2.0.0': { provides: ['backup@1'] },
    });
    const created = await install(sys, 'backrest', { grants: ['backup@1'] });
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;

    // The revoke lands after the promote's up-front check, before it records anything.
    const runExclusive = sys.jobs.runExclusive.bind(sys.jobs);
    sys.jobs.runExclusive = (async <T>(key: string, fn: () => Promise<T>) => {
      await sys.deployments.revokeGrant(id, 'backup@1', 'admin@example.test');
      return runExclusive(key, fn);
    }) as typeof sys.jobs.runExclusive;

    const refused = await rejection(promote(sys, id, 'backrest', '2.0.0'));
    expect(codeOf(refused)).toBe('GRANT_CONSENT_REQUIRED');
    expect((refused as Error).message).toContain('changed while this upgrade was being prepared');
    expect((refused as { details: { unanswered: Array<{ id: string }> } }).details.unanswered.map((g) => g.id)).toEqual(
      ['backup@1'],
    );

    const detail = await sys.deployments.getDeployment(id);
    expect(detail.version).toBe('1.0.0');
    expect(detail.contracts?.granted).toBeUndefined();
    expect(grantFields(await record(sys, id))).toEqual({});
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}`)).toEqual([
      'consented:backup@1',
      'revoked:backup@1',
    ]);
  });

  test('a grant revoked while the upgrade records its answers waits, then applies: it stays revoked', async () => {
    const sys = makeSystem({
      'backrest@1.0.0': { provides: ['backup@1'] },
      'backrest@2.0.0': { provides: ['backup@1'] },
    });
    const created = await install(sys, 'backrest', { grants: ['backup@1'] });
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;

    // The revoke is issued while the promote is moving the pointer, after it computed its delta.
    const svc = sys.deployments as unknown as { promoteRelease: (d: string, r: string) => Promise<void> };
    const promoteRelease = svc.promoteRelease.bind(sys.deployments);
    let revoking: Promise<{ jobId?: string }> | undefined;
    svc.promoteRelease = async (d: string, r: string) => {
      if (!revoking) revoking = sys.deployments.revokeGrant(id, 'backup@1', 'admin@example.test');
      await new Promise((res) => setTimeout(res, 20));
      return promoteRelease(d, r);
    };

    const ok = await promote(sys, id, 'backrest', '2.0.0');
    expect(revoking).toBeDefined();
    const revoked = await revoking!;
    expect((await waitForJob(sys.jobs, ok.jobId!)).status).toBe('completed');
    if (revoked.jobId) await waitForJob(sys.jobs, revoked.jobId);

    const detail = await sys.deployments.getDeployment(id);
    expect(detail.version).toBe('2.0.0');
    expect(detail.contracts?.granted).toBeUndefined();
    expect(grantFields(await record(sys, id))).toEqual({});
    expect(detail.grantHistory?.map((h) => `${h.action}:${h.grant}`)).toEqual([
      'consented:backup@1',
      'carried:backup@1',
      'revoked:backup@1',
    ]);
  });

  test('a malformed grant snapshot in the job payload is not restored, and the operator is told', async () => {
    const sys = makeSystem({ 'backrest@1.0.0': {}, 'backrest@2.0.0': { provides: ['backup@1'] } });
    const created = await install(sys, 'backrest');
    await waitForJob(sys.jobs, created.jobId!);
    const id = created.deploymentId;

    const createJob = sys.jobs.createJob.bind(sys.jobs);
    sys.jobs.createJob = (async (params: Parameters<typeof createJob>[0]) => {
      const payload = params.payload as Record<string, unknown> | undefined;
      if (payload?.revertGrants)
        payload.revertGrants = { held: { grantedContracts: 'backup@1' }, historyStart: 0, historyMark: 1 };
      return createJob(params);
    }) as typeof sys.jobs.createJob;
    // The promote's final payload is written after the job is created (#672); it is malformed the same way.
    const replace = sys.jobs.replacePendingPayload.bind(sys.jobs);
    sys.jobs.replacePendingPayload = async (jobId: string, payload: Record<string, unknown>) => {
      if (payload.revertGrants)
        payload.revertGrants = { held: { grantedContracts: 'backup@1' }, historyStart: 0, historyMark: 1 };
      return replace(jobId, payload);
    };
    failPulls(sys);
    const res = await promote(sys, id, 'backrest', '2.0.0', { grants: ['backup@1'] });
    expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('failed');

    // The pointer still goes back (the old release is what runs) ...
    expect((await sys.deployments.getDeployment(id)).version).toBe('1.0.0');
    // ... but nothing from the payload was written: the grants are as the upgrade left them, and no revert is recorded.
    const rec = await record(sys, id);
    expect(grantFields(rec)).toEqual({ grantedContracts: ['backup@1'], grantedPrivileges: ['apps-data'] });
    expect((rec.grantHistory as Array<{ action: string }>).map((h) => h.action)).toEqual(['consented']);
    const log = deploymentLog(sys, id);
    expect(log).toContain(
      'Could not restore the grants held before the upgrade to 2.0.0: grantedContracts is not a list of contract refs',
    );
    expect(log).toContain(`hola grants list ${id}`);
  });
});
