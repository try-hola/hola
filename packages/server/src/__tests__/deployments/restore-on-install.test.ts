/**
 * Restore-on-install from a live deployment (spec 007).
 *
 * Two groups:
 *  - "Pure resolver": `restore-candidates.ts`'s exported functions, exercised
 *    directly with fabricated data — no filesystem, no server. Covers the
 *    scenarios quickstart.md marks mode "U".
 *  - "Real filesystem harness": `RealDeploymentService` + `RealDraftService`
 *    over `RealStorageService` in two `mkdtemp` roots, `MockDockerService`
 *    (records `composeUp` calls — plan.md's "Known trap") and
 *    `MockProvisionerService`. Copied from `install-markers.test.ts:116-142`
 *    / `snapshot.test.ts:99-125`. `MockStorageService` cannot be used here —
 *    it discards file modes (#475) — and `MockDockerService` starts no real
 *    containers, so anything asserting on real files or real ordering needs
 *    this harness. Covers the scenarios marked "U-fs".
 */
import { describe, test, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { mkdtemp, rm, mkdir, writeFile, readFile, readlink, symlink } from 'fs/promises';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import type {
  AppEnvVar,
  AppBackupDeclaration,
  AppRestoreDeclaration,
  AppAuthConfig,
  AppUpgradeMeta,
  RestoreCandidate,
  RestoreChoice,
} from '@hola/shared';
import { checkUpgradePath, redactSecretEnvValues, slugifySubdomain } from '@hola/shared';

import { RealDeploymentService } from '../../services/core/deployment';
import { MockProvisionerService } from '../../services/core/provisioner';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService } from '../../services/core/docker';
import { dirHasContents } from '../../services/core/snapshot-fs';
import { coerceManifestRestore } from '../../services/core/manifest-restore';
import {
  isEligibleCandidate,
  describeCandidate,
  groupIntoLineages,
  computeSkewVerdict,
  deriveEnvNotCarriedKeys,
  deriveRequiredAcknowledgements,
  resolveListedCandidate,
  validateRestoreChoice,
  checkCandidateStillEligible,
  judgeRestoreChoice,
  resolveRestoreNameDefaults,
  classifyNonEmptyTarget,
  type CandidateSource,
} from '../../services/core/restore-candidates';

// ---------------------------------------------------------------------------
// Pure resolver — no filesystem, no server (quickstart.md scenarios marked "U")
// ---------------------------------------------------------------------------

/** A settled, well-formed deployment record, only the fields the resolver reads. */
function fakeDeployment(overrides: Partial<CandidateSource['deployment']> = {}): CandidateSource['deployment'] {
  return {
    id: 'demoapp-aaaaaaaa',
    name: 'Demo',
    app: 'demoapp',
    icon: '📦',
    status: 'running',
    resources: { cpu: '0%', memory: '0MB' },
    ports: [],
    lastUpdated: new Date().toISOString(),
    lifecycleState: 'active',
    rollbackAvailable: false,
    metadata: { createdAt: new Date().toISOString(), owner: 'system', tags: [] },
    ...overrides,
  } as CandidateSource['deployment'];
}

function fakeSource(overrides: Partial<CandidateSource> = {}): CandidateSource {
  return {
    deployment: fakeDeployment(),
    identity: null,
    hasData: true,
    carriesEnv: false,
    ...overrides,
  };
}

describe('Restore-on-install (spec 007) — pure resolver', () => {
  // ---- Scenario 5: lineage grouping/ordering, default/explicit choice ----
  test('scenario 5: candidates group by lineage, newest-first; two lineages need an explicit pick', () => {
    const c = (id: string, lineageId: string, capturedAt: string | null): RestoreCandidate => ({
      candidateId: id,
      deploymentId: id,
      source: 'deployment',
      confidence: 'marker',
      lineageId,
      app: 'demoapp',
      name: id,
      subdomain: null,
      host: null,
      appVersion: '1.0.0',
      channel: 'stable',
      carriesEnv: false,
      capturedAt,
      hasIdentityRecord: true,
      skew: { kind: 'ok' },
      requiredAcknowledgements: [],
      warnings: [],
    });

    // Two lineages: no default, explicit choice required.
    const twoLineages = groupIntoLineages([
      c('a1', 'lineage-a', '2026-01-01T00:00:00.000Z'),
      c('a2', 'lineage-a', '2026-01-02T00:00:00.000Z'),
      c('b1', 'lineage-b', '2026-01-01T00:00:00.000Z'),
    ]);
    expect(twoLineages.lineages).toHaveLength(2);
    expect(twoLineages.requiresExplicitChoice).toBe(true);
    expect(twoLineages.defaultCandidateId).toBeNull();
    // Newest-first within the lineage.
    expect(
      twoLineages.lineages.find((l) => l.lineageId === 'lineage-a')!.candidates.map((x) => x.deploymentId),
    ).toEqual(['a2', 'a1']);

    // One lineage: newest supplies the default.
    const oneLineage = groupIntoLineages([
      c('x1', 'lineage-x', '2026-01-01T00:00:00.000Z'),
      c('x2', 'lineage-x', '2026-01-03T00:00:00.000Z'),
    ]);
    expect(oneLineage.requiresExplicitChoice).toBe(false);
    expect(oneLineage.defaultCandidateId).toBe('x2');
  });

  // ---- Scenario 7: empty list is 200, not 404 (answered by the shape, not a status code here) ----
  test('scenario 7: no candidates yields an empty-but-valid grouping, not an error', () => {
    const result = groupIntoLineages([]);
    expect(result.lineages).toEqual([]);
    expect(result.defaultCandidateId).toBeNull();
    expect(result.requiresExplicitChoice).toBe(false);
  });

  // ---- Scenario 34 (HIGHEST VALUE): checkUpgradePath cannot express "refuse a newer source" ----
  test('scenario 34 (highest value): checkUpgradePath(newer, older, meta) returns ok — the rule this feature adds independently', () => {
    const meta: AppUpgradeMeta = { minFromVersion: '1.0.0' };
    // Documents WHY FR-029 is a rule of this feature's own, not delegated:
    // checkUpgradePath treats a "from" newer than "to" as a downgrade, which
    // it deliberately allows through for the promote path it was built for.
    expect(checkUpgradePath('2.0.0', '1.0.0', meta)).toEqual({ ok: true });

    // computeSkewVerdict evaluates the newer-than-target rule FIRST and
    // therefore refuses exactly the case checkUpgradePath alone would miss.
    const verdict = computeSkewVerdict('2.0.0', '1.0.0', meta);
    expect(verdict).toMatchObject({ kind: 'refused', code: 'RESTORE_SOURCE_NEWER' });
  });

  // ---- Scenario 35: a guarded older→target hop refuses with suggestedVersion ----
  test('scenario 35: a guarded upgrade path refuses with RESTORE_UPGRADE_PATH and a suggestedVersion', () => {
    const meta: AppUpgradeMeta = { waypoints: ['1.5.0'] };
    const verdict = computeSkewVerdict('1.0.0', '2.0.0', meta);
    expect(verdict).toMatchObject({ kind: 'refused', code: 'RESTORE_UPGRADE_PATH', suggestedVersion: '1.5.0' });
  });

  // ---- Scenario 36: equal versions, and a clean older path, both proceed ----
  test('scenario 36: equal versions and a clean older-than-target path both verdict ok', () => {
    const meta: AppUpgradeMeta = {};
    expect(computeSkewVerdict('1.0.0', '1.0.0', meta)).toEqual({ kind: 'ok' });
    expect(computeSkewVerdict('1.0.0', '2.0.0', meta)).toEqual({ kind: 'ok' });
  });

  // ---- Scenario 37: unknown candidate version proceeds only with the acknowledgement ----
  test('scenario 37: an unknown version verdicts "unknown"; proceeding needs restore-version-unknown', () => {
    expect(computeSkewVerdict(null, '1.0.0', {})).toEqual({ kind: 'unknown' });
    expect(computeSkewVerdict('1.0.0', undefined, {})).toEqual({ kind: 'unknown' });
    expect(computeSkewVerdict('1.0.0', '1.0.0', undefined)).toEqual({ kind: 'unknown' });

    const required = deriveRequiredAcknowledgements({ skew: { kind: 'unknown' }, carryEnv: true, carriesEnv: true });
    expect(required).toEqual(['restore-version-unknown']);

    const candidate: RestoreCandidate = {
      candidateId: 'x',
      deploymentId: 'x',
      source: 'deployment',
      confidence: 'marker',
      lineageId: 'x',
      app: 'demoapp',
      name: 'x',
      subdomain: null,
      host: null,
      appVersion: null,
      channel: null,
      carriesEnv: true,
      capturedAt: null,
      hasIdentityRecord: true,
      skew: { kind: 'unknown' },
      requiredAcknowledgements: [],
      warnings: [],
    };
    const withoutAck = validateRestoreChoice({
      candidate,
      choice: { candidateId: 'x', carryEnv: true },
      requiresEnv: false,
      envNotCarriedKeys: [],
    });
    expect(withoutAck).toMatchObject({
      ok: false,
      code: 'RESTORE_ACK_REQUIRED',
      details: { required: ['restore-version-unknown'] },
    });

    const withAck = validateRestoreChoice({
      candidate,
      choice: { candidateId: 'x', carryEnv: true, acknowledge: ['restore-version-unknown'] },
      requiresEnv: false,
      envNotCarriedKeys: [],
    });
    expect(withAck).toEqual({ ok: true, requiredAcknowledgements: ['restore-version-unknown'] });
  });

  // ---- Scenario 39: requiresEnv refuses rather than warns ----
  test('scenario 39: requiresEnv + no environment record refuses (RESTORE_ENV_REQUIRED), never just warns', () => {
    const candidate: RestoreCandidate = {
      candidateId: 'x',
      deploymentId: 'x',
      source: 'deployment',
      confidence: 'marker',
      lineageId: 'x',
      app: 'demoapp',
      name: 'x',
      subdomain: null,
      host: null,
      appVersion: '1.0.0',
      channel: null,
      carriesEnv: false,
      capturedAt: null,
      hasIdentityRecord: true,
      skew: { kind: 'ok' },
      requiredAcknowledgements: [],
      warnings: [],
    };
    const result = validateRestoreChoice({
      candidate,
      choice: { candidateId: 'x', carryEnv: true },
      requiresEnv: true,
      envNotCarriedKeys: ['DB_PASSWORD'],
    });
    expect(result).toMatchObject({
      ok: false,
      code: 'RESTORE_ENV_REQUIRED',
      details: { missingKeys: ['DB_PASSWORD'] },
    });
    // Not acknowledgeable — no `acknowledge` array satisfies it.
    const withAckAnyway = validateRestoreChoice({
      candidate,
      choice: { candidateId: 'x', carryEnv: true, acknowledge: ['restore-env-not-carried', 'restore-version-unknown'] },
      requiresEnv: true,
      envNotCarriedKeys: ['DB_PASSWORD'],
    });
    expect(withAckAnyway).toMatchObject({ ok: false, code: 'RESTORE_ENV_REQUIRED' });
  });

  // ---- Scenario 41: every refusal carries details.code (+ suggestedVersion where applicable) ----
  test('scenario 41: every refusal path carries details.code, in the same shape', () => {
    const base: RestoreCandidate = {
      candidateId: 'x',
      deploymentId: 'x',
      source: 'deployment',
      confidence: 'marker',
      lineageId: 'x',
      app: 'demoapp',
      name: 'x',
      subdomain: null,
      host: null,
      appVersion: '2.0.0',
      channel: null,
      carriesEnv: true,
      capturedAt: null,
      hasIdentityRecord: true,
      skew: { kind: 'refused', code: 'RESTORE_SOURCE_NEWER', message: 'newer' },
      requiredAcknowledgements: [],
      warnings: [],
    };
    const r1 = validateRestoreChoice({
      candidate: base,
      choice: { candidateId: 'x', carryEnv: true },
      requiresEnv: false,
      envNotCarriedKeys: [],
      targetVersion: '1.0.0',
    });
    expect(r1).toMatchObject({ ok: false, code: 'RESTORE_SOURCE_NEWER' });

    const guarded: RestoreCandidate = {
      ...base,
      skew: { kind: 'refused', code: 'RESTORE_UPGRADE_PATH', message: 'guarded', suggestedVersion: '1.5.0' },
    };
    const r2 = validateRestoreChoice({
      candidate: guarded,
      choice: { candidateId: 'x', carryEnv: true },
      requiresEnv: false,
      envNotCarriedKeys: [],
    });
    expect(r2).toMatchObject({ ok: false, code: 'RESTORE_UPGRADE_PATH', details: { suggestedVersion: '1.5.0' } });

    // Candidate gone / busy.
    expect(checkCandidateStillEligible(undefined, 'demoapp', 'target-id')).toEqual({
      ok: false,
      code: 'RESTORE_CANDIDATE_GONE',
    });
    expect(
      checkCandidateStillEligible(
        fakeSource({ deployment: fakeDeployment({ status: 'installing' }) }),
        'demoapp',
        'target-id',
      ),
    ).toEqual({ ok: false, code: 'RESTORE_CANDIDATE_BUSY' });
  });

  // ---- Scenario 23 (HIGHEST VALUE): MockDockerService records services/wait ----
  test('scenario 23 (highest value): MockDockerService.composeUp records services + wait; a scoped call starts nothing else', async () => {
    const docker = new MockDockerService();
    await docker.composeUp('/tmp/proj', 'proj', undefined, undefined, {
      services: ['db'],
      wait: true,
      timeoutMs: 900_000,
    });
    expect(docker.composeUpCalls).toHaveLength(1);
    expect(docker.composeUpCalls[0]).toEqual({ projectName: 'proj', services: ['db'], wait: true, timeoutMs: 900_000 });

    // A full (unscoped) call — no services filter, no wait — is recorded distinctly.
    await docker.composeUp('/tmp/proj', 'proj', undefined, undefined);
    expect(docker.composeUpCalls).toHaveLength(2);
    expect(docker.composeUpCalls[1].services).toBeUndefined();
    expect(docker.composeUpCalls[1].wait).toBeUndefined();
  });

  // ---- Scenario 31: the restore hook shape is AppBackupHook verbatim; manifest-restore coercion is additive ----
  test('scenario 31: coerceManifestRestore accepts AppBackupHook-shaped hooks and drops malformed entries', () => {
    const good = coerceManifestRestore([
      {
        id: 'default',
        discard: ['postgres'],
        hook: { service: 'db', command: ['sh', '-c', 'psql -f /backups/x.sql'] },
        requiresEnv: true,
      },
    ]);
    expect(good).toEqual([
      {
        id: 'default',
        discard: ['postgres'],
        hook: { service: 'db', command: ['sh', '-c', 'psql -f /backups/x.sql'] },
        requiresEnv: true,
      },
    ]);

    // No `id` -> dropped. Malformed hook (no command) -> hook dropped, declaration survives.
    const mixed = coerceManifestRestore([{ discard: ['x'] }, { id: 'ok', hook: { service: 'db' } }]);
    expect(mixed).toEqual([{ id: 'ok' }]);

    // Not an array at all -> undefined (no legacy singular form for `restore`).
    expect(coerceManifestRestore({ id: 'default' })).toBeUndefined();
    expect(coerceManifestRestore(undefined)).toBeUndefined();
  });

  // ---- Scenario 4 (partial, pure half): settled-status filtering ----
  test('scenario 4 (pure half): only running/stopped deployments are eligible, never installing/updating/error', () => {
    for (const status of ['installing', 'updating', 'error'] as const) {
      expect(isEligibleCandidate(fakeSource({ deployment: fakeDeployment({ status }) }), 'demoapp')).toBe(false);
    }
    for (const status of ['running', 'stopped'] as const) {
      expect(isEligibleCandidate(fakeSource({ deployment: fakeDeployment({ status }) }), 'demoapp')).toBe(true);
    }
  });

  // ---- Scenarios 54, 55 (spec 007) — superseded by spec 008 ----
  // Spec 007's scenario 54 asserted `restore@1` was NOT in CONTRACTS (it was a
  // participation marker). Spec 008 (FR-001-FR-003) deliberately supersedes
  // that: `restore@1` is now a real, brokered CONTRACTS entry — see
  // `packages/shared/src/__tests__/contracts.test.ts` and
  // `bundles/contracts.test.ts` scenario 1 (FR-003's carve-out regression
  // guard) for the replacement coverage.
  test('scenario 54 (superseded by spec 008): CONTRACTS now includes restore@1, promoted from a marker to a brokered contract', async () => {
    const { CONTRACTS } = await import('@hola/shared/contracts');
    expect(CONTRACTS.map((c) => `${c.id}@${c.version}`).sort()).toEqual(
      ['auth@1', 'backup@1', 'container-logs@1', 'mcp@1', 'push@1', 'restore@1'].sort(),
    );
  });

  // Spec 007's scenario 55 asserted the dead #484 stub's types were not
  // imported by this feature's modules. Spec 008 deletes those types entirely
  // (FR-056), so the meaningful assertion becomes "importing them is a
  // compile-time error" rather than a runtime string search.
  test('scenario 55 (superseded by spec 008): RestoreBackupRequest/RestoreBackupResponse no longer exist as exports', async () => {
    // Runtime half: types are erased, so this only proves the module doesn't
    // export a same-named VALUE — the load-bearing half is the type-only
    // check below, verified by `bun run typecheck` (a stray `@ts-expect-error`
    // that stops erroring, because the type came back, fails typecheck).
    const shared = await import('@hola/shared');
    expect('RestoreBackupRequest' in shared).toBe(false);
    expect('RestoreBackupResponse' in shared).toBe(false);

    // @ts-expect-error RestoreBackupRequest no longer exists (FR-056, #484).
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    type _CheckRequestGone = import('@hola/shared').RestoreBackupRequest;
    // @ts-expect-error RestoreBackupResponse no longer exists (FR-056, #484).
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    type _CheckResponseGone = import('@hola/shared').RestoreBackupResponse;
  });

  // ---- Description fallback (research R5, FR-003): identity record wins, deployment record falls back ----
  test('describeCandidate: identity record fields win; absence falls back to the deployment record', () => {
    const withIdentity = describeCandidate(
      fakeSource({
        identity: {
          lineageId: 'lineage-1',
          app: 'demoapp',
          appVersion: '2.0.0',
          channel: 'stable',
          subdomain: 'demo',
          host: 'demo.example.com',
          writtenAt: '2026-01-01T00:00:00.000Z',
        },
      }),
    );
    expect(withIdentity).toMatchObject({
      lineageId: 'lineage-1',
      appVersion: '2.0.0',
      subdomain: 'demo',
      host: 'demo.example.com',
      hasIdentityRecord: true,
    });

    const withoutIdentity = describeCandidate(
      fakeSource({ identity: null, deployment: fakeDeployment({ version: '1.2.3' }) }),
    );
    expect(withoutIdentity).toMatchObject({
      lineageId: 'demoapp-aaaaaaaa',
      appVersion: '1.2.3',
      host: null,
      hasIdentityRecord: false,
    });
  });

  // ---- env-not-carried keys: exactly isSecret && generate ----
  test('scenario 38 (pure half): env-not-carried names exactly isSecret+generate keys, nothing else', () => {
    const appEnv: AppEnvVar[] = [
      { key: 'PLAIN', value: '', isSecret: false },
      { key: 'SECRET_NO_GEN', value: 'x', isSecret: true },
      { key: 'GENERATED_SECRET', value: '', isSecret: true, generate: { kind: 'hex' } },
    ];
    expect(deriveEnvNotCarriedKeys(appEnv)).toEqual(['GENERATED_SECRET']);
  });

  // #503 added a `source` discriminator to `no-identity-record` for the
  // provider origin. The LOCAL candidate's listing shape must be untouched by
  // that: same codes, same fields, no new ones.
  test('resolveListedCandidate (local origin) is unchanged by the provider-origin warning work (#503)', () => {
    const appEnv: AppEnvVar[] = [
      { key: 'PLAIN', value: '', isSecret: false },
      { key: 'GENERATED_SECRET', value: '', isSecret: true, generate: { kind: 'hex' } },
    ];

    // No identity record and no carried env: both warnings fire, and the
    // identity one carries NO `source` — a local candidate really is described
    // from its deployment record, which is what the existing wording says.
    const bare = resolveListedCandidate(fakeSource({ identity: null, carriesEnv: false }), '1.0.0', {}, appEnv);
    expect(bare.warnings).toEqual([
      { code: 'env-not-carried', keys: ['GENERATED_SECRET'] },
      { code: 'no-identity-record' },
    ]);
    // No identity record also means no version to compare, hence the skew ack.
    expect(bare.requiredAcknowledgements).toEqual(['restore-version-unknown', 'restore-env-not-carried']);

    // An identity record plus a carried env: still the defaults-accepted shape.
    const full = resolveListedCandidate(
      fakeSource({ identity: { app: 'demoapp', appVersion: '1.0.0' }, carriesEnv: true }),
      '1.0.0',
      {},
      appEnv,
    );
    expect(full.warnings).toEqual([]);
    expect(full.requiredAcknowledgements).toEqual([]);
  });

  // ---- Scenario 54: scope boundary — judgeRestoreChoice composes the whole judgement from already-fetched state ----
  test('judgeRestoreChoice composes eligibility + skew + acknowledgement into one verdict', () => {
    const source = fakeSource({ identity: { appVersion: '1.0.0' }, carriesEnv: true });
    const okResult = judgeRestoreChoice({
      source,
      appId: 'demoapp',
      excludeDeploymentId: 'target-1',
      choice: { candidateId: source.deployment.id, carryEnv: true },
      targetVersion: '1.0.0',
      meta: {},
      requiresEnv: false,
      envNotCarriedKeys: [],
    });
    expect(okResult.ok).toBe(true);

    const goneResult = judgeRestoreChoice({
      source: undefined,
      appId: 'demoapp',
      excludeDeploymentId: 'target-1',
      choice: { candidateId: 'nope', carryEnv: true },
      targetVersion: '1.0.0',
      meta: {},
      requiresEnv: false,
      envNotCarriedKeys: [],
    });
    expect(goneResult).toMatchObject({ ok: false, code: 'RESTORE_CANDIDATE_GONE' });
  });
});

// ---------------------------------------------------------------------------
// Real filesystem harness (quickstart.md scenarios marked "U-fs")
// ---------------------------------------------------------------------------

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const APP_ID = 'demoapp';
const COMPOSE_WITH_DATA =
  'services:\n  demoapp:\n    image: demoapp:latest\n    volumes:\n      - ${HOLA_APP_DATA}:/data\n';

let defaultEnv: AppEnvVar[];
let acceptsConfig: string[] | undefined;
let backupConfig: AppBackupDeclaration | undefined;
let restoreConfig: AppRestoreDeclaration[] | undefined;
let backupExcludeConfig: string[] | undefined;
let authConfig: AppAuthConfig | undefined;
// Present-but-empty by default (`{}`, not `undefined`): every install in this
// suite requests the SAME version as the source it restores from, so with
// upgrade metadata PRESENT, `computeSkewVerdict` reads an equal-version hop as
// `ok` rather than `unknown` — matching what a real catalog entry (which
// always has SOME upgrade block, even an empty one) would report. Tests that
// specifically exercise the unknown-version path set this to `undefined`.
let upgradeConfig: AppUpgradeMeta | undefined = {};
// True by default so every restore test can install a second copy freely. The
// #493 tests flip it off: a single-instance app is the case where the restore
// path and spec 005's guard actually collide, which is most of the catalog.
let multiInstanceConfig = true;

function makeCatalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'Demo App', icon: '🧪' }),
    getVersionDetail: async () => ({
      defaultEnv,
      defaults: { ports: [], volumes: [] },
      accepts: acceptsConfig,
      backup: backupConfig,
      backupExclude: backupExcludeConfig,
      restore: restoreConfig,
      auth: authConfig,
      upgrade: upgradeConfig,
      multiInstance: multiInstanceConfig, // lets these tests install a second copy of the same app freely
    }),
  } as unknown as CatalogArg;
}

function makeValidation(): ValidationArg {
  return {
    validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
    preflightCheck: async () => ({ ok: true, checks: [] }),
  } as unknown as ValidationArg;
}

async function waitForJob(jobs: RealJobService, id: string, timeoutMs = 10_000) {
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (job && (job.status === 'completed' || job.status === 'failed')) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last status: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('Restore-on-install (spec 007) — real filesystem harness', () => {
  let dataRoot: string;
  let appsRoot: string;
  let prevAppsBindRoot: string | undefined;
  let docker: MockDockerService;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-restore-data-'));
    appsRoot = await mkdtemp(join(tmpdir(), 'hola-restore-apps-'));
    prevAppsBindRoot = process.env.HOLA_APPS_BIND_ROOT;
    process.env.HOLA_APPS_BIND_ROOT = appsRoot;
    defaultEnv = [];
    // Every app in this suite is restorable by default (declares `restore@1`)
    // — the one scenario that needs "not declared" overrides this itself.
    acceptsConfig = ['restore@1'];
    backupConfig = undefined;
    restoreConfig = undefined;
    backupExcludeConfig = undefined;
    authConfig = undefined;
    upgradeConfig = {};
    multiInstanceConfig = true;
    docker = new MockDockerService();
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
      docker,
      drafts,
      routing,
      logging,
      new MockProvisionerService(),
    );
    // Restore-on-install (spec 007): the same post-construction wiring
    // simple-factory.ts does — drafts needs deployments to resolve/validate a
    // restoreFrom choice, and deployments takes drafts as a constructor arg,
    // so this can't be threaded through either constructor.
    drafts.setDeploymentsService(deployments);
    return { storage, jobs, drafts, deployments };
  }

  async function install(
    system: ReturnType<typeof makeSystem>,
    opts: { name: string; version?: string; restoreFrom?: RestoreChoice; allowMultiple?: boolean; compose?: string },
  ) {
    const { drafts, deployments, jobs } = system;
    const { draftId } = await drafts.createDraft({
      appId: APP_ID,
      version: opts.version ?? '1.0.0',
      ...(opts.restoreFrom ? { restoreFrom: opts.restoreFrom } : {}),
    });
    await drafts.updateDraft(draftId, { composeOverride: opts.compose ?? COMPOSE_WITH_DATA });
    await drafts.finalizeDraft(draftId);
    const created = await deployments.createFromDraft({
      draftId,
      name: opts.name,
      options: { autoStart: true },
      allowMultiple: opts.allowMultiple ?? true,
    });
    const job = created.jobId ? await waitForJob(jobs, created.jobId) : undefined;
    return { ...created, job, draftId };
  }

  /** Write an extra file into a deployment's data root — the thing that makes
   *  it eligible as a restore candidate (data root holding more than `.hola`). */
  async function writeExtraData(deploymentId: string, name: string, content: string) {
    const dir = join(appsRoot, deploymentId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, name), content);
  }
  async function readExtraData(deploymentId: string, name: string): Promise<string> {
    return readFile(join(appsRoot, deploymentId, name), 'utf8');
  }
  async function readInstanceRecord(deploymentId: string): Promise<Record<string, unknown>> {
    const raw = await readFile(join(appsRoot, deploymentId, '.hola', 'instance.json'), 'utf8');
    return JSON.parse(raw) as Record<string, unknown>;
  }

  // =========================================================================
  // 1. Candidate discovery (scenarios 1-4, 6)
  // =========================================================================

  test('scenario 1: one installed copy holding data lists as exactly one candidate, fully described', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    const sources = await system.deployments.listRestoreSources(APP_ID);
    expect(sources).toHaveLength(1);
    expect(sources[0]!.deployment.id).toBe(source.deploymentId);
    expect(sources[0]!.hasData).toBe(true);
  });

  test('scenario 2: with the identity record deleted, the candidate is still listed, described from the deployment record', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    await rm(join(appsRoot, source.deploymentId, '.hola', 'instance.json'), { force: true });

    const sources = await system.deployments.listRestoreSources(APP_ID);
    expect(sources).toHaveLength(1);
    expect(sources[0]!.identity).toBeNull();
    const described = describeCandidate(sources[0]!);
    expect(described.hasIdentityRecord).toBe(false);
    expect(described.lineageId).toBe(source.deploymentId); // degrades to the deployment id
  });

  test('scenario 3: a data root holding only .hola is not listed (the ignore-list rule)', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    // No writeExtraData — the data root holds only what materializeCompose wrote.

    const sources = await system.deployments.listRestoreSources(APP_ID);
    expect(sources.map((s) => s.deployment.id)).not.toContain(source.deploymentId);
  });

  test('scenario 4: an in-flight or error-state deployment is excluded; running/stopped are included', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    expect((await system.deployments.listRestoreSources(APP_ID)).map((s) => s.deployment.id)).toContain(
      source.deploymentId,
    );

    await system.deployments.executeAction(source.deploymentId, { action: 'stop' });
    expect((await system.deployments.listRestoreSources(APP_ID)).map((s) => s.deployment.id)).toContain(
      source.deploymentId,
    );
  });

  test('scenario 6: the candidates route answers with no backup provider installed anywhere on the host', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    // No backupConfig/acceptsConfig set — no backup@1 anywhere on the host.
    const sources = await system.deployments.listRestoreSources(APP_ID);
    expect(sources).toHaveLength(1);
  });

  // =========================================================================
  // 2. Entering the choice (scenarios 8, 9, 11, 12, 13, 14)
  // =========================================================================

  test('scenario 8: restoreFrom is accepted on the catalog path and refused on install-by-ref with RESTORE_NOT_SUPPORTED', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    // Catalog path: accepted (does not throw).
    const { draftId } = await system.drafts.createDraft({
      appId: APP_ID,
      version: '1.0.0',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(draftId).toBeTruthy();

    // Install-by-ref refuses — createDraftFromRef is exercised via ociRef.
    await expect(
      system.drafts.createDraft({
        appId: undefined,
        ociRef: 'ghcr.io/acme/demoapp:1.0.0',
        restoreFrom: { candidateId: source.deploymentId, carryEnv: false },
      } as never),
    ).rejects.toMatchObject({ code: 'CONFLICT', details: { code: 'RESTORE_NOT_SUPPORTED' } });
  });

  // ---- data-model.md §7: "no restore@1 in accepts" is NOT the same as "restore@1 with no block" ----
  test('an app that has not declared restore@1 at all refuses restoreFrom, distinct from a plain-copy declaration', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    acceptsConfig = ['backup@1']; // declares backup, but never considered restore
    await expect(
      system.drafts.createDraft({
        appId: APP_ID,
        version: '1.0.0',
        restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', details: { code: 'RESTORE_NOT_ACCEPTED' } });
  });

  test('scenario 11: two finalizes differing only in restoreFrom produce the SAME checksum', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    const plain = await system.drafts.createDraft({ appId: APP_ID, version: '1.0.0' });
    await system.drafts.updateDraft(plain.draftId, { composeOverride: COMPOSE_WITH_DATA });
    const plainFinal = await system.drafts.finalizeDraft(plain.draftId);

    const restoring = await system.drafts.createDraft({
      appId: APP_ID,
      version: '1.0.0',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    await system.drafts.updateDraft(restoring.draftId, { composeOverride: COMPOSE_WITH_DATA });
    const restoringFinal = await system.drafts.finalizeDraft(restoring.draftId);

    // `spec` (the finalized manifest) already includes `draftId` —
    // pre-existing, unrelated to this feature — so two DIFFERENT drafts can
    // never hash equal regardless of `restoreFrom`. `restoreFrom` itself DOES
    // appear on the returned manifest (it rides outside canonicalSpec,
    // alongside `channel`) but must NOT be part of what got HASHED. Prove
    // that narrower, stronger claim directly: with `draftId`, `checksum`,
    // `finalizedAt` and `restoreFrom` itself stripped (the fields that
    // legitimately/expectedly differ), everything else — the actual
    // canonicalSpec content the checksum was computed over — matches exactly.
    const strip = (spec: unknown) => {
      const rest = { ...(spec as Record<string, unknown>) };
      delete rest.draftId;
      delete rest.checksum;
      delete rest.finalizedAt;
      delete rest.restoreFrom;
      return rest;
    };
    expect(strip(restoringFinal.spec)).toEqual(strip(plainFinal.spec));
    expect((restoringFinal.spec as { restoreFrom?: unknown }).restoreFrom).toBeTruthy();
    expect((plainFinal.spec as { restoreFrom?: unknown }).restoreFrom).toBeUndefined();
  });

  test("scenario 12, 13: the record carries restoreFrom + lineageId; a fresh install's lineageId is its own id, a restored one is the candidate's", async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    const fresh = await install(system, { name: 'fresh' });
    const freshDetail = await system.deployments.getDeployment(fresh.deploymentId);
    expect(freshDetail.lineageId).toBe(fresh.deploymentId);
    expect(freshDetail.restoreFrom).toBeUndefined();

    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(restored.job?.status).toBe('completed');
    const restoredDetail = await system.deployments.getDeployment(restored.deploymentId);
    expect(restoredDetail.lineageId).toBe(source.deploymentId);
    expect(restoredDetail.restoreFrom).toMatchObject({ candidateId: source.deploymentId });

    // Confirm by reading .hola/instance.json too (FR-011, SC-007).
    const identity = await readInstanceRecord(restored.deploymentId);
    expect(identity.lineageId).toBe(source.deploymentId);
  });

  test('scenario 14: a restored deployment sets restoredAt; a later restart leaves it unchanged and quiesces nothing', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    const detail1 = await system.deployments.getDeployment(restored.deploymentId);
    expect(detail1.restoredAt).toBeTruthy();

    const { jobId } = await system.deployments.executeAction(restored.deploymentId, { action: 'restart' });
    await waitForJob(system.jobs, jobId!);
    const detail2 = await system.deployments.getDeployment(restored.deploymentId);
    expect(detail2.restoredAt).toBe(detail1.restoredAt); // unchanged — restart never re-enters the restore sequence

    // The source's data is untouched by the restart.
    expect(await readExtraData(source.deploymentId, 'note.txt')).toBe('hello');
  });

  // =========================================================================
  // 3. Executing the restore (scenarios 15, 16, 16a, 18, 19, 20, 21, 22, 25, 26, 27)
  // =========================================================================

  test('scenario 15: the restore runs between composePull and the final composeUp (Mock call ordering)', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    acceptsConfig = ['restore@1'];
    restoreConfig = undefined; // plain-file-copy: no hook, so composeUp is called exactly once (the final one)

    // The SOURCE's own install already issued one composeUp on this shared
    // Mock — only count calls made by the RESTORE install itself.
    const before = docker.composeUpCalls.length;
    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(restored.job?.status).toBe('completed');
    // Exactly one composeUp — the restore's own extraction step runs
    // between composePull and this call, never issuing its own composeUp
    // when there's no hook to start.
    const calls = docker.composeUpCalls.slice(before);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.services).toBeUndefined();
  });

  test('scenario 16: a non-empty target refuses RESTORE_TARGET_NOT_EMPTY; a marker-only root proceeds', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    // A marker-only target (freshly materialized, no extra data) proceeds —
    // proven by every other restore test in this suite succeeding. The
    // REFUSAL half is driven end-to-end below rather than by asserting the
    // guard primitive: `autoStart: false` hands back the deployment id with
    // NO job queued, which is the only window in which the target's data root
    // can be seeded before `performRestoreOnInstall` looks at it. The deploy
    // job is then enqueued by hand in exactly the shape `maybeStartJob`
    // builds (`type: 'start'`, `action: 'deploy'`), so this is the real
    // lifecycle path, not a re-implementation of it.
    const { draftId } = await system.drafts.createDraft({
      appId: APP_ID,
      version: '1.0.0',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    await system.drafts.updateDraft(draftId, { composeOverride: COMPOSE_WITH_DATA });
    await system.drafts.finalizeDraft(draftId);
    const created = await system.deployments.createFromDraft({
      draftId,
      name: 'target',
      options: { autoStart: false },
      allowMultiple: true,
    });
    expect(created.jobId).toBeUndefined();

    // Pre-existing app data in the target's own root — the thing FR-014
    // exists to protect. `restoreTarGzInto` would `rm -rf` this whole tree.
    await mkdir(join(appsRoot, created.deploymentId), { recursive: true });
    await writeFile(join(appsRoot, created.deploymentId, 'pre-existing.txt'), 'do not clobber me');

    const job = await system.jobs.createJob({
      type: 'start',
      deploymentId: created.deploymentId,
      payload: { releaseId: created.releaseId, action: 'deploy' },
    });
    const finished = await waitForJob(system.jobs, job.id);
    expect(finished.status).toBe('failed');
    expect(finished.error).toMatch(/already holds app data/i);

    // The refusal happened BEFORE extraction: the operator's data is intact
    // and the source was never captured into the target.
    expect(await readExtraData(created.deploymentId, 'pre-existing.txt')).toBe('do not clobber me');
    expect(existsSync(join(appsRoot, created.deploymentId, 'note.txt'))).toBe(false);
    const detail = await system.deployments.getDeployment(created.deploymentId);
    expect(detail.status).toBe('error');
    expect(detail.restoredAt).toBeUndefined();

    const emptyRoot = join(appsRoot, 'marker-only');
    await mkdir(join(emptyRoot, '.hola'), { recursive: true });
    expect(await dirHasContents(emptyRoot, ['.hola'])).toBe(false);
  });

  test('scenario 16b: a restore that fails AFTER extraction refuses the retry with RESTORE_INCOMPLETE, never a silent start (#489)', async () => {
    // Pure half: the discriminator is `restoreStartedAt`, nothing else. Both
    // rows REFUSE — the difference is which state they name and which recovery
    // they hand the operator.
    expect(
      classifyNonEmptyTarget({ deploymentId: 'd1', deploymentName: 'Target', restoreStartedAt: undefined }),
    ).toMatchObject({ code: 'RESTORE_TARGET_NOT_EMPTY', details: { deploymentId: 'd1' } });
    const incomplete = classifyNonEmptyTarget({
      deploymentId: 'd1',
      deploymentName: 'Target',
      restoreStartedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(incomplete).toMatchObject({
      code: 'RESTORE_INCOMPLETE',
      details: { deploymentId: 'd1', restoreStartedAt: '2026-01-01T00:00:00.000Z' },
    });
    // The message has to carry the recovery: this code is job-time only, so it
    // never reaches a client as `details` it could build a hint from.
    expect(incomplete.message).toMatch(/uninstall and reinstall/i);
    expect(incomplete.message).toMatch(/clear its data root/i);

    // End-to-end half: an escaping discard path fails the restore AFTER
    // extraction (step 6), which is exactly the #489 shape — the payload is on
    // disk, `restoredAt` was never set.
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    acceptsConfig = ['restore@1', 'backup@1'];
    restoreConfig = [{ id: 'default', discard: ['../escape'] }];

    const failed = await install(system, {
      name: 'half-restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(failed.job?.status).toBe('failed');
    // The payload really did land, and really was left in place (FR-022a).
    expect(await readExtraData(failed.deploymentId, 'note.txt')).toBe('hello');
    const afterFailure = await system.deployments.getDeployment(failed.deploymentId);
    expect(afterFailure.restoredAt).toBeUndefined();

    // Retrying the deploy re-enters the restore sequence (the gate is
    // unchanged) and refuses at step 1 — now naming the half-landed state and
    // the way out, instead of the generic "already holds app data".
    const { jobId } = await system.deployments.executeAction(failed.deploymentId, { action: 'start' });
    const retried = await waitForJob(system.jobs, jobId!);
    expect(retried.status).toBe('failed');
    expect(retried.error).toMatch(/already wrote data here/i);
    expect(retried.error).toMatch(/uninstall and reinstall/i);
    // Still a REFUSAL, not a proceed: nothing started, the data is untouched,
    // and the restore was never marked consumed.
    const afterRetry = await system.deployments.getDeployment(failed.deploymentId);
    expect(afterRetry.status).toBe('error');
    expect(afterRetry.restoredAt).toBeUndefined();
    expect(await readExtraData(failed.deploymentId, 'note.txt')).toBe('hello');
  });

  // =========================================================================
  // Restore hook service names are APP-SUPPLIED (review, spec 007 target A)
  // =========================================================================

  test('a hostile restore hook service name never reaches a shell: coercion drops it, composeUp is argv-only', async () => {
    // Source half: `coerceManifestRestore` refuses anything that could not
    // name a real Compose service, so a manifest carrying a metacharacter
    // degrades to "no hook" rather than an executable payload.
    for (const hostile of ['db"; touch /tmp/pwned; echo "', 'db$(id)', 'db`id`', 'db; rm -rf /', 'db && id', 'db|id']) {
      const coerced = coerceManifestRestore([{ id: 'default', hook: { service: hostile, command: ['true'] } }]);
      expect(coerced?.[0]?.hook).toBeUndefined();
    }
    // A legitimate name still survives.
    expect(
      coerceManifestRestore([{ id: 'default', hook: { service: 'db-1.primary_x', command: ['true'] } }])?.[0]?.hook,
    ).toEqual({ service: 'db-1.primary_x', command: ['true'] });

    // Sink half: even handed a name the coercion would have dropped,
    // `composeUp` passes it as ONE argv element — never a shell string.
    // `RealDockerService` is exercised here (the Mock cannot prove argv-ness);
    // `docker` is absent in CI, so only the failure shape is asserted — what
    // matters is that no side effect of the metacharacters is possible.
    const { RealDockerService } = await import('../../services/core/docker');
    const real = new RealDockerService();
    const composeDir = join(appsRoot, 'argv-probe');
    await mkdir(composeDir, { recursive: true });
    await writeFile(join(composeDir, 'docker-compose.yml'), 'services: {}\n');
    const marker = join(appsRoot, 'argv-probe-pwned');
    const res = await real.composeUp(composeDir, 'probe', undefined, undefined, {
      services: [`x"; touch ${marker}; echo "`],
    });
    expect(res.success).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });

  test('scenario 16a: a candidate deleted between draft and deploy fails the install with RESTORE_CANDIDATE_GONE', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    const { draftId } = await system.drafts.createDraft({
      appId: APP_ID,
      version: '1.0.0',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    await system.drafts.updateDraft(draftId, { composeOverride: COMPOSE_WITH_DATA });
    await system.drafts.finalizeDraft(draftId);

    // Delete the source deployment entirely between draft and deploy.
    await system.deployments.deleteDeployment(source.deploymentId);

    // createFromDraft's OWN re-validation (T018) already re-resolves the
    // candidate before creating any state, so this throws synchronously
    // rather than failing inside the job.
    await expect(
      system.deployments.createFromDraft({
        draftId,
        name: 'target',
        options: { autoStart: true },
        allowMultiple: true,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', details: { code: 'RESTORE_CANDIDATE_GONE' } });
  });

  test('scenario 18 (HIGHEST VALUE): FR-016 is a post-condition — an emptied source archive fails RESTORE_PAYLOAD_EMPTY, not a subtree search', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    // Made eligible, then the extra data is removed — simulating a candidate
    // that looked fine when chosen but whose data root holds only the
    // platform marker by the time the job actually captures it. Neither
    // draft-time nor job-time re-validation re-checks `hasData` (only
    // existence/app/settledness), so this reaches the capture step for real.
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    await rm(join(appsRoot, source.deploymentId, 'note.txt'), { force: true });
    expect(await dirHasContents(join(appsRoot, source.deploymentId), ['.hola'])).toBe(false);

    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(restored.job?.status).toBe('failed');
    expect(restored.job?.error).toMatch(/empty/i);

    const detail = await system.deployments.getDeployment(restored.deploymentId);
    expect(detail.status).toBe('error');
  });

  test('scenario 19: staging lives under the TARGET, not the source, and is gone after success and failure', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(restored.job?.status).toBe('completed');
    // spec 008 R7 renamed this directory `restore-staging` -> `capture-staging`
    // (the provider-facing HOLA_RESTORE_STAGING_ROOT took the old name). Assert
    // the CURRENT path: asserting the old one passed whether or not the
    // cleanup ran, which silently voided this whole test.
    const captureStagingDir = join(dataRoot, 'deployments', restored.deploymentId, 'capture-staging');
    expect(existsSync(join(captureStagingDir, 'data.tar.gz'))).toBe(false);
    // The whole DIRECTORY, not just the archive inside it.
    expect(existsSync(captureStagingDir)).toBe(false);
    // Never appears in the SOURCE's own snapshot listing.
    expect(existsSync(join(dataRoot, 'deployments', source.deploymentId, 'snapshots'))).toBe(false);

    // Failure case too.
    const source2 = await install(system, { name: 'source2' });
    await writeExtraData(source2.deploymentId, 'note.txt', 'hello');
    await rm(join(appsRoot, source2.deploymentId, 'note.txt'), { force: true });
    const failed = await install(system, {
      name: 'restored2',
      restoreFrom: { candidateId: source2.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(failed.job?.status).toBe('failed');
    expect(existsSync(join(dataRoot, 'deployments', failed.deploymentId, 'capture-staging'))).toBe(false);
  });

  test('scenario 20: discard paths are removed before any container starts; an escaping path refuses the restore', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    await mkdir(join(appsRoot, source.deploymentId, 'postgres'), { recursive: true });
    await writeFile(join(appsRoot, source.deploymentId, 'postgres', 'PG_VERSION'), '16');

    acceptsConfig = ['restore@1', 'backup@1'];
    restoreConfig = [{ id: 'default', discard: ['postgres'] }];

    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(restored.job?.status).toBe('completed');
    expect(existsSync(join(appsRoot, restored.deploymentId, 'postgres'))).toBe(false);
    expect(existsSync(join(appsRoot, restored.deploymentId, 'note.txt'))).toBe(true);

    // An escaping discard path refuses the restore.
    const source2 = await install(system, { name: 'source3' });
    await writeExtraData(source2.deploymentId, 'note.txt', 'hello');
    restoreConfig = [{ id: 'default', discard: ['../escape'] }];
    const escaping = await install(system, {
      name: 'restored3',
      restoreFrom: { candidateId: source2.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(escaping.job?.status).toBe('failed');
  });

  test('#705: a restore leaves backupExclude paths exactly as the capture holds them', async () => {
    // Exclusions only shrink NEW captures. A capture that holds an excluded
    // path (an older provider, a capture taken before the manifest listed it)
    // restores it unchanged; an author who needs deletion uses `restore[].discard`.
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    const src = join(appsRoot, source.deploymentId);
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    await mkdir(join(src, 'cache', 'transcodes'), { recursive: true });
    await writeFile(join(src, 'cache', 'transcodes', 'seg-1.ts'), 'video');
    await writeFile(join(src, 'models.bin'), 'weights');
    await mkdir(join(src, 'keep'), { recursive: true });
    await writeFile(join(src, 'keep', 'data.txt'), 'kept');
    await symlink('keep', join(src, 'link'));

    acceptsConfig = ['restore@1', 'backup@1'];
    backupExcludeConfig = ['cache', 'models.bin', 'link', 'not-there'];

    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(restored.job?.status).toBe('completed');
    const dst = join(appsRoot, restored.deploymentId);
    expect(await readFile(join(dst, 'cache', 'transcodes', 'seg-1.ts'), 'utf8')).toBe('video');
    expect(await readFile(join(dst, 'models.bin'), 'utf8')).toBe('weights');
    expect(await readlink(join(dst, 'link'))).toBe('keep');
    expect(await readFile(join(dst, 'keep', 'data.txt'), 'utf8')).toBe('kept');
    expect(await readExtraData(restored.deploymentId, 'note.txt')).toBe('hello');
    expect(existsSync(join(dst, 'not-there'))).toBe(false);
  });

  test("scenario 21: after a restore, .hola/instance.json describes the NEW install while lineageId is the source's", async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    const identity = await readInstanceRecord(restored.deploymentId);
    expect(identity.deploymentId).toBe(restored.deploymentId);
    expect(identity.name).toBe('restored');
    expect(identity.lineageId).toBe(source.deploymentId);
  });

  test('scenario 22 (HIGHEST VALUE): the OIDC ordering trap — oidc.json exists after a restore, written AFTER extraction', async () => {
    authConfig = {
      mode: 'native-oidc',
      oidc: { redirectPath: '/oidc/callback', scopes: ['openid'], credentialsFile: { path: 'oidc.json' } },
    };
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(restored.job?.status).toBe('completed');
    // If the write were still at its original pre-restore position, this
    // file would have been destroyed by the restore's `rm -rf` extraction —
    // it only survives because T022 moved the write to AFTER extraction.
    expect(existsSync(join(appsRoot, restored.deploymentId, 'oidc.json'))).toBe(true);
    const creds = JSON.parse(await readFile(join(appsRoot, restored.deploymentId, 'oidc.json'), 'utf8')) as {
      clientId?: string;
    };
    expect(creds.clientId).toBeTruthy();
    // And the restored payload landed too — proving both writes coexist.
    expect(existsSync(join(appsRoot, restored.deploymentId, 'note.txt'))).toBe(true);
  });

  test('scenario 25, 26: every restore failure leaves a failed install in error state with its data root intact, excluded from candidacy', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    await rm(join(appsRoot, source.deploymentId, 'note.txt'), { force: true }); // forces RESTORE_PAYLOAD_EMPTY

    const failed = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(failed.job?.status).toBe('failed');
    const detail = await system.deployments.getDeployment(failed.deploymentId);
    expect(detail.status).toBe('error');

    // Data root is intact (nothing deleted automatically) — it still exists
    // (holding only `.hola`, since the payload never landed).
    expect(existsSync(join(appsRoot, failed.deploymentId))).toBe(true);

    // Excluded from candidacy thereafter.
    const sources = await system.deployments.listRestoreSources(APP_ID);
    expect(sources.map((s) => s.deployment.id)).not.toContain(failed.deploymentId);
  });

  test('scenario 27 (HIGHEST VALUE, regression guard): with no restoreFrom, the deploy job is byte-for-byte what ran before this feature', async () => {
    authConfig = {
      mode: 'native-oidc',
      oidc: { redirectPath: '/oidc/callback', scopes: ['openid'], credentialsFile: { path: 'oidc.json' } },
    };
    const system = makeSystem();
    const plain = await install(system, { name: 'plain' });
    expect(plain.job?.status).toBe('completed');

    // Exactly ONE composeUp — the full, unscoped start. If the restore
    // sequence had run (it must not, with no restoreFrom), there would be a
    // SECOND, hook-scoped composeUp call before this one.
    expect(docker.composeUpCalls).toHaveLength(1);
    expect(docker.composeUpCalls[0]!.services).toBeUndefined();
    expect(docker.composeUpCalls[0]!.wait).toBeUndefined();

    // writeOidcCredentialsFile ran at its ORIGINAL, unconditional position —
    // unaffected by the restore feature's presence.
    expect(existsSync(join(appsRoot, plain.deploymentId, 'oidc.json'))).toBe(true);

    const detail = await system.deployments.getDeployment(plain.deploymentId);
    expect(detail.restoreFrom).toBeUndefined();
    expect(detail.restoredAt).toBeUndefined();
    expect(detail.lineageId).toBe(plain.deploymentId);
  });

  // =========================================================================
  // 4. App declaration (scenarios 29, 30)
  // =========================================================================

  test('scenario 29: a restore block keyed by participation id drives discards + hook for that participation', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    await mkdir(join(appsRoot, source.deploymentId, 'pgdata'), { recursive: true });
    await writeFile(join(appsRoot, source.deploymentId, 'pgdata', 'PG_VERSION'), '16');

    acceptsConfig = ['restore@1', 'backup@1'];
    restoreConfig = [
      { id: 'default', discard: ['pgdata'], hook: { service: 'demoapp', command: ['echo', 'restored'] } },
    ];

    const before = docker.composeUpCalls.length;
    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(restored.job?.status).toBe('completed');
    expect(existsSync(join(appsRoot, restored.deploymentId, 'pgdata'))).toBe(false);
    // The hook's service was started scoped (services:['demoapp'], wait:true)
    // BEFORE the final full composeUp.
    const calls = docker.composeUpCalls.slice(before);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls[0]).toMatchObject({ services: ['demoapp'], wait: true });
  });

  test('scenario 30: accepts restore@1 with NO block restores by plain file copy — nothing discarded, no hook runs', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    await mkdir(join(appsRoot, source.deploymentId, 'anydir'), { recursive: true });
    await writeFile(join(appsRoot, source.deploymentId, 'anydir', 'x'), 'y');

    acceptsConfig = ['restore@1'];
    restoreConfig = undefined; // no block at all — the meaningful middle state

    const before = docker.composeUpCalls.length;
    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(restored.job?.status).toBe('completed');
    // Nothing discarded — the whole tree landed.
    expect(existsSync(join(appsRoot, restored.deploymentId, 'anydir', 'x'))).toBe(true);
    // No hook-scoped composeUp — exactly one (the final, full) call.
    expect(docker.composeUpCalls.slice(before)).toHaveLength(1);
  });

  test('the on-disk bind-source check runs before the hook-scoped start and before the final start', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    acceptsConfig = ['restore@1', 'backup@1'];
    restoreConfig = [{ id: 'default', hook: { service: 'demoapp', command: ['echo', 'restored'] } }];

    // Record the check and every `up` in one sequence. The check itself is
    // exercised on real links in `bind-source-disk-gate.test.ts`; this pins
    // its place on the restore path, where the tree being bound has just been
    // extracted from an archive.
    const events: string[] = [];
    const target = system.deployments as unknown as {
      assertBindSourcesSafeOnDisk: (...args: unknown[]) => Promise<void>;
    };
    const check = target.assertBindSourcesSafeOnDisk.bind(system.deployments);
    target.assertBindSourcesSafeOnDisk = async (...args: unknown[]) => {
      events.push('check');
      return check(...args);
    };
    const up = docker.composeUp.bind(docker);
    docker.composeUp = async (...args: Parameters<MockDockerService['composeUp']>) => {
      events.push(`up:${args[4]?.services?.join(',') ?? 'all'}`);
      return up(...args);
    };

    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    expect(restored.job?.status).toBe('completed');
    // The final start is checked twice: once before the job records that it
    // reached `up` (so a refused promote reverts), once inside the `up` call.
    expect(events).toEqual(['check', 'up:demoapp', 'check', 'check', 'up:all']);
  });

  // ---- #493: the single-instance refusal names the restore -----------------
  test('#493: restoring from a live source of a single-instance app is refused with the restore named in details', async () => {
    const system = makeSystem();
    multiInstanceConfig = false; // the case the restore path always collides with
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    const restoreFrom: RestoreChoice = {
      candidateId: source.deploymentId,
      carryEnv: false,
      acknowledge: ['restore-env-not-carried'],
    };

    // Without the override: refused — exactly as spec 005 specifies — but the
    // refusal now says a restore was in play, so a client can explain the
    // second live copy rather than talk only about installing.
    let err!: { code?: string; message?: string; details?: Record<string, unknown> };
    try {
      await install(system, { name: 'restored', allowMultiple: false, restoreFrom });
      throw new Error('expected createFromDraft to reject');
    } catch (e) {
      err = e as typeof err;
    }
    expect(err.code).toBe('CONFLICT');
    expect(err.details?.code).toBe('ALREADY_INSTALLED');
    expect(err.details?.existing).toMatchObject({ id: source.deploymentId, name: 'source' });
    expect(err.details?.restore).toEqual({ candidateId: source.deploymentId, candidateIsExisting: true });
    // Messages stay surface-neutral (spec 005 SC-003): the flag lives in the
    // client's hint, built from `details`.
    expect(err.message).not.toContain('--allow-multiple');
    expect(err.message).not.toContain('--restore-from');

    // The verdict itself is unchanged: the override — never the restore choice
    // — is what permits the second live copy.
    const restored = await install(system, { name: 'restored', allowMultiple: true, restoreFrom });
    expect(restored.job?.status).toBe('completed');
    expect((await system.deployments.getDeployment(restored.deploymentId)).instanceReason).toBe('operator-override');
  });

  test('#493 regression: a NON-restore ALREADY_INSTALLED refusal carries exactly the spec 005 details, with no restore key', async () => {
    const system = makeSystem();
    multiInstanceConfig = false;
    const source = await install(system, { name: 'source' });

    let err!: { code?: string; details?: Record<string, unknown> };
    try {
      await install(system, { name: 'second', allowMultiple: false });
      throw new Error('expected createFromDraft to reject');
    } catch (e) {
      err = e as typeof err;
    }
    expect(err.code).toBe('CONFLICT');
    // Byte-identical to what spec 005 shipped — no added key at all.
    expect(err.details).toEqual({
      code: 'ALREADY_INSTALLED',
      existing: { id: source.deploymentId, name: 'source', channel: 'stable' },
      channelPublished: false,
    });
  });

  // ---- #494: the shared hook runner logs the CALLER's vocabulary ----------
  test('#494: the restore hook logs restore vocabulary, while quiescing the source still logs backup', async () => {
    const system = makeSystem();

    // The SOURCE declares a backup participation: quiescing it before the
    // capture genuinely IS a backup preHook, and must keep saying so.
    acceptsConfig = ['restore@1', 'backup@1'];
    backupConfig = [
      {
        id: 'default',
        preHook: { service: 'demoapp', command: ['pg_dump'] },
        postHook: { service: 'demoapp', command: ['rm', 'dump'] },
      },
    ];
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    // The TARGET declares a restore hook — the phase that used to announce
    // itself as "Running backup preHook" on a real host.
    restoreConfig = [{ id: 'default', hook: { service: 'demoapp', command: ['psql', '-f', 'dump'] } }];

    const logger = (system.deployments as unknown as { logger: { info: (...a: unknown[]) => void } }).logger;
    const infoSpy = spyOn(logger, 'info');
    let lines: string[];
    try {
      const restored = await install(system, {
        name: 'restored',
        restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
      });
      expect(restored.job?.status).toBe('completed');
      lines = infoSpy.mock.calls.map(([message]) => String(message));
    } finally {
      infoSpy.mockRestore();
    }

    // The source's quiesce hooks: backup vocabulary, unchanged.
    expect(lines).toContain('Running backup preHook');
    expect(lines).toContain('Running backup postHook');
    expect(lines.some((l) => l.startsWith(`backup preHook ok: ${source.deploymentId}/default`))).toBe(true);

    // The target's restore hook: restore vocabulary, never backup's.
    expect(lines).toContain('Running restore preHook');
    expect(lines.some((l) => l.startsWith('restore preHook ok:'))).toBe(true);

    // The bug itself: exactly ONE "Running backup preHook" ran (the source's).
    // Before #494 the restore hook produced a second, mislabelling the phase
    // an operator reads when a restore has failed their install.
    expect(lines.filter((l) => l === 'Running backup preHook')).toHaveLength(1);
  });

  // =========================================================================
  // 5. Refusals and warnings (scenarios 38, 40, 42, 43)
  // =========================================================================

  test('scenario 38: with no environment record, the warning names exactly the isSecret+generate keys', async () => {
    defaultEnv = [
      { key: 'PLAIN', value: 'x', isSecret: false },
      { key: 'API_TOKEN', value: 'x', isSecret: true },
      { key: 'ADMIN_PASSWORD', value: '', isSecret: true, generate: { kind: 'hex' } },
    ];
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    expect(deriveEnvNotCarriedKeys(defaultEnv)).toEqual(['ADMIN_PASSWORD']);
  });

  test('scenario 40: name/subdomain default from the candidate (pure); a divergent choice warns host-divergence (end-to-end)', async () => {
    // The pure half: defaulting itself, isolated from the routing/collision
    // machinery a real install exercises. `candidateLiveSubdomain: null` is
    // the case where the default is actually reachable — the candidate no
    // longer routes under the address its record remembers.
    const defaults = resolveRestoreNameDefaults({
      requestedName: undefined,
      candidateId: 'demoapp-aaaaaaaa',
      candidateName: 'Recipes',
      candidateSubdomain: 'recipes',
      candidateLiveSubdomain: null,
      appId: 'demoapp',
      deriveSubdomain: (name, appId) => slugifySubdomain(name || appId),
    });
    expect(defaults).toEqual({ ok: true, name: 'Recipes', subdomain: 'recipes', warnings: [] });

    const diverging = resolveRestoreNameDefaults({
      requestedName: 'a-totally-different-name',
      candidateId: 'demoapp-aaaaaaaa',
      candidateName: 'Recipes',
      candidateSubdomain: 'recipes',
      candidateLiveSubdomain: 'recipes',
      appId: 'demoapp',
      deriveSubdomain: (name, appId) => slugifySubdomain(name || appId),
    });
    expect(diverging.ok).toBe(true);
    if (!diverging.ok) throw new Error('unreachable');
    expect(diverging.subdomain).toBe('a-totally-different-name');
    expect(diverging.warnings).toEqual([{ code: 'host-divergence', from: 'recipes', to: 'a-totally-different-name' }]);

    // End-to-end half: an explicit, divergent name against a real install
    // produces the SAME warning on the actual create response.
    const system = makeSystem();
    const source = await install(system, { name: 'source-recipes' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    const { draftId: draftId2 } = await system.drafts.createDraft({
      appId: APP_ID,
      version: '1.0.0',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    await system.drafts.updateDraft(draftId2, { composeOverride: COMPOSE_WITH_DATA });
    await system.drafts.finalizeDraft(draftId2);
    const diverged = await system.deployments.createFromDraft({
      draftId: draftId2,
      name: 'a-totally-different-name',
      options: { autoStart: true },
      allowMultiple: true,
    });
    expect(diverged.warnings).toBeTruthy();
    expect(diverged.warnings?.[0]).toMatchObject({ code: 'host-divergence' });
    await waitForJob(system.jobs, diverged.jobId!);
  });

  test("scenario 40a: with no name, the FR-035 default onto the live candidate's own address refuses RESTORE_ADDRESS_REQUIRED (#490)", async () => {
    // Pure half: the default resolves onto the address the candidate STILL
    // routes under, so it is refused rather than returned — no suffixed slug
    // is invented, because an address is an operator decision.
    const refused = resolveRestoreNameDefaults({
      requestedName: undefined,
      candidateId: 'demoapp-aaaaaaaa',
      candidateName: 'Recipes',
      candidateSubdomain: 'recipes',
      candidateLiveSubdomain: 'recipes',
      appId: 'demoapp',
      deriveSubdomain: (name, appId) => slugifySubdomain(name || appId),
    });
    expect(refused).toMatchObject({
      ok: false,
      code: 'RESTORE_ADDRESS_REQUIRED',
      details: { candidateId: 'demoapp-aaaaaaaa', candidateName: 'Recipes', subdomain: 'recipes' },
    });

    // It fires ONLY on the default. An operator who names the install has made
    // the address decision; a collision there is the routing layer's to report.
    const named = resolveRestoreNameDefaults({
      requestedName: 'recipes-restored',
      candidateId: 'demoapp-aaaaaaaa',
      candidateName: 'Recipes',
      candidateSubdomain: 'recipes',
      candidateLiveSubdomain: 'recipes',
      appId: 'demoapp',
      deriveSubdomain: (name, appId) => slugifySubdomain(name || appId),
    });
    expect(named.ok).toBe(true);

    // A candidate whose recorded subdomain differs from the one it routes
    // under today: the recorded address is free, so the default still stands.
    const stale = resolveRestoreNameDefaults({
      requestedName: undefined,
      candidateId: 'demoapp-aaaaaaaa',
      candidateName: 'Recipes',
      candidateSubdomain: 'old-recipes',
      candidateLiveSubdomain: 'recipes',
      appId: 'demoapp',
      deriveSubdomain: (name, appId) => slugifySubdomain(name || appId),
    });
    expect(stale).toMatchObject({ ok: true, subdomain: 'old-recipes' });

    // End-to-end half: the SDK/API shape an omitted `name` actually produces —
    // a structured CONFLICT naming the candidate, not the routing layer's bare
    // "Host '...' is already in use" (which carries no details.code at all).
    const system = makeSystem();
    const source = await install(system, { name: 'source-recipes' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    const { draftId } = await system.drafts.createDraft({
      appId: APP_ID,
      version: '1.0.0',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    await system.drafts.updateDraft(draftId, { composeOverride: COMPOSE_WITH_DATA });
    await system.drafts.finalizeDraft(draftId);
    await expect(
      system.deployments.createFromDraft({ draftId, options: { autoStart: false }, allowMultiple: true }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { code: 'RESTORE_ADDRESS_REQUIRED', candidateId: source.deploymentId, subdomain: 'source-recipes' },
    });
  });

  test('scenario 42: a required-and-absent acknowledgement fails the create with RESTORE_ACK_REQUIRED', async () => {
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');

    // carryEnv: false with NO acknowledge -> RESTORE_ACK_REQUIRED (restore-env-not-carried required).
    await expect(
      system.drafts.createDraft({
        appId: APP_ID,
        version: '1.0.0',
        restoreFrom: { candidateId: source.deploymentId, carryEnv: false },
      }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { code: 'RESTORE_ACK_REQUIRED', required: ['restore-env-not-carried'] },
    });
  });

  test('scenario 43: declining available configuration still warns and still requires the acknowledgement', async () => {
    defaultEnv = [{ key: 'ADMIN_PASSWORD', value: '', isSecret: true, generate: { kind: 'hex' } }];
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    // Write an env record so the candidate DOES carry configuration.
    await mkdir(join(appsRoot, '.hola', source.deploymentId), { recursive: true, mode: 0o700 });
    await writeFile(
      join(appsRoot, '.hola', source.deploymentId, 'env.json'),
      JSON.stringify({
        schema: 1,
        writtenAt: new Date().toISOString(),
        deploymentId: source.deploymentId,
        env: { ADMIN_PASSWORD: 'carried-value' },
      }),
      { mode: 0o600 },
    );

    // Decline it explicitly (carryEnv: false) despite it being available —
    // still requires the acknowledgement.
    await expect(
      system.drafts.createDraft({
        appId: APP_ID,
        version: '1.0.0',
        restoreFrom: { candidateId: source.deploymentId, carryEnv: false },
      }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { code: 'RESTORE_ACK_REQUIRED', required: ['restore-env-not-carried'] },
    });

    // With the acknowledgement, it proceeds — and the value is NOT carried
    // (the operator's decline is honoured).
    const { draftId } = await system.drafts.createDraft({
      appId: APP_ID,
      version: '1.0.0',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: false, acknowledge: ['restore-env-not-carried'] },
    });
    const draft = await system.drafts.getDraft(draftId);
    expect(draft.appEnv.find((e) => e.key === 'ADMIN_PASSWORD')?.value).not.toBe('carried-value');
  });

  // =========================================================================
  // US2: carrying configuration (scenario 10)
  // =========================================================================

  test('scenario 10: the three-case merge — carried wins, a new generate-recipe key mints, another rides through', async () => {
    defaultEnv = [{ key: 'ADMIN_PASSWORD', value: '', isSecret: true, generate: { kind: 'hex' } }];
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    await mkdir(join(appsRoot, '.hola', source.deploymentId), { recursive: true, mode: 0o700 });
    await writeFile(
      join(appsRoot, '.hola', source.deploymentId, 'env.json'),
      JSON.stringify({
        schema: 1,
        writtenAt: new Date().toISOString(),
        deploymentId: source.deploymentId,
        env: { ADMIN_PASSWORD: 'carried-secret-value' },
      }),
      { mode: 0o600 },
    );

    const { draftId } = await system.drafts.createDraft({
      appId: APP_ID,
      version: '1.0.0',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: true },
    });
    const draft = await system.drafts.getDraft(draftId);
    // Carried value equals the source's exactly (SC-003).
    expect(draft.appEnv.find((e) => e.key === 'ADMIN_PASSWORD')?.value).toBe('carried-secret-value');
    // A record written before Hola recorded provenance marks nothing (hola#781).
    expect(draft.appEnv.find((e) => e.key === 'ADMIN_PASSWORD')).not.toHaveProperty('operatorSet');
  });

  test('hola#781: a value the operator set keeps its edit provenance through restore-on-install', async () => {
    defaultEnv = [
      { key: 'LOG_LEVEL', value: 'info', isSecret: false, autoDetected: true },
      { key: 'TZ', value: 'UTC', isSecret: false },
    ];
    const system = makeSystem();
    const source = await install(system, { name: 'source' });
    await writeExtraData(source.deploymentId, 'note.txt', 'hello');
    // The operator sets the level on the running source; the restart rewrites its environment record.
    const res = await system.deployments.updateDeployment(source.deploymentId, {
      env: [{ key: 'LOG_LEVEL', value: 'debug', isSecret: false }],
    });
    if (res.jobId) expect((await waitForJob(system.jobs, res.jobId)).status).toBe('completed');
    const record = JSON.parse(await readFile(join(appsRoot, '.hola', source.deploymentId, 'env.json'), 'utf8'));
    expect(record.env).toEqual({ LOG_LEVEL: 'debug', TZ: 'UTC' });
    // Keys only: the mark adds no value to the record.
    expect(record.operatorSet).toEqual(['LOG_LEVEL']);

    const restored = await install(system, {
      name: 'restored',
      restoreFrom: { candidateId: source.deploymentId, carryEnv: true },
    });
    expect(restored.job?.status).toBe('completed');
    const config = await system.deployments.getConfig(restored.deploymentId);
    expect(config.appEnv.find((e) => e.key === 'LOG_LEVEL')).toMatchObject({ value: 'debug', operatorSet: true });
    // Carried, but Hola's value, not the operator's: no mark.
    expect(config.appEnv.find((e) => e.key === 'TZ')).not.toHaveProperty('operatorSet');
    // And the restored install's own record keeps it for the next restore.
    const restoredRecord = JSON.parse(
      await readFile(join(appsRoot, '.hola', restored.deploymentId, 'env.json'), 'utf8'),
    );
    expect(restoredRecord.operatorSet).toEqual(['LOG_LEVEL']);
  });

  // =========================================================================
  // hola#784: restore applies the upgrade's rule to harvested defaults
  // =========================================================================

  describe('hola#784: a harvested default nobody changed takes the installed bundle value', () => {
    /**
     * One bundle compose per version; its `environment:` block is what the catalog harvests. Each
     * setting is also interpolated into the command, so the operator can edit it (hola#788: a literal
     * the compose never interpolates is fixed by the bundle).
     */
    function bundleCompose(env: Record<string, string>): string {
      const args = Object.keys(env).map((k) => `'$${k}'`);
      return [
        'services:',
        '  demoapp:',
        '    image: demoapp:latest',
        `    command: ['demoapp', ${args.join(', ')}]`,
        '    volumes:',
        '      - ${HOLA_APP_DATA}:/data',
        '    environment:',
        ...Object.entries(env).map(([k, v]) => `      ${k}: '${v}'`),
        '',
      ].join('\n');
    }
    /** The secret bundle N's install holds (what the wizard minted); bundle N+1 would mint a new one. */
    const SOURCE_PASSWORD = '5e3c1a9f0b7d24e6';
    const ADMIN_PASSWORD: AppEnvVar = { key: 'ADMIN_PASSWORD', value: '', isSecret: true, generate: { kind: 'hex' } };
    /** Bundle N harvests `LOG_LEVEL=info` and `CACHE_MODE=lru`; bundle N+1 changes both defaults. */
    const BUNDLE = {
      '1.0.0': { LOG_LEVEL: 'info', CACHE_MODE: 'lru' },
      '1.1.0': { LOG_LEVEL: 'warn', CACHE_MODE: 'arc' },
    } as const;
    function seedBundle(version: keyof typeof BUNDLE): { version: string; compose: string } {
      defaultEnv = [
        ...Object.entries(BUNDLE[version]).map(([key, value]) => ({ key, value, isSecret: false, autoDetected: true })),
        version === '1.0.0' ? { ...ADMIN_PASSWORD, value: SOURCE_PASSWORD } : ADMIN_PASSWORD,
      ];
      return { version, compose: bundleCompose(BUNDLE[version]) };
    }

    async function installSource(system: ReturnType<typeof makeSystem>) {
      const source = await install(system, { name: 'source', ...seedBundle('1.0.0') });
      expect(source.job?.status).toBe('completed');
      await writeExtraData(source.deploymentId, 'note.txt', 'hello');
      return source;
    }
    function envRecordPath(deploymentId: string): string {
      return join(appsRoot, '.hola', deploymentId, 'env.json');
    }
    async function readEnvRecord(
      deploymentId: string,
    ): Promise<{ env: Record<string, string>; operatorSet?: string[] }> {
      return JSON.parse(await readFile(envRecordPath(deploymentId), 'utf8'));
    }
    async function restoreOntoNextBundle(system: ReturnType<typeof makeSystem>, sourceId: string) {
      const restored = await install(system, {
        name: 'restored',
        ...seedBundle('1.1.0'),
        restoreFrom: { candidateId: sourceId, carryEnv: true },
      });
      expect(restored.job?.status).toBe('completed');
      return restored;
    }
    async function configRow(system: ReturnType<typeof makeSystem>, deploymentId: string, key: string) {
      return (await system.deployments.getConfig(deploymentId)).appEnv.find((e) => e.key === key);
    }

    test('the new default applies, an operator-edited harvested value is kept, and secrets carry redacted', async () => {
      const system = makeSystem();
      const source = await installSource(system);
      // The operator sets the cache mode on the running source; LOG_LEVEL stays the bundle's.
      const res = await system.deployments.updateDeployment(source.deploymentId, {
        env: [{ key: 'CACHE_MODE', value: 'fifo', isSecret: false }],
      });
      if (res.jobId) expect((await waitForJob(system.jobs, res.jobId)).status).toBe('completed');
      const record = await readEnvRecord(source.deploymentId);
      expect(record.env).toMatchObject({ LOG_LEVEL: 'info', CACHE_MODE: 'fifo' });
      expect(record.operatorSet).toEqual(['CACHE_MODE']);
      expect(record.env.ADMIN_PASSWORD).toBe(SOURCE_PASSWORD);

      const restored = await restoreOntoNextBundle(system, source.deploymentId);

      // The installed bundle's harvested default, written by Hola: no mark.
      const logLevel = await configRow(system, restored.deploymentId, 'LOG_LEVEL');
      expect(logLevel?.value).toBe('warn');
      expect(logLevel).not.toHaveProperty('operatorSet');
      // The operator's value and its mark survive.
      expect(await configRow(system, restored.deploymentId, 'CACHE_MODE')).toMatchObject({
        value: 'fifo',
        operatorSet: true,
      });
      // The generated secret is the source's, and served redacted.
      expect((await configRow(system, restored.deploymentId, 'ADMIN_PASSWORD'))?.value).toBe(SOURCE_PASSWORD);
      const redacted = redactSecretEnvValues((await system.deployments.getConfig(restored.deploymentId)).appEnv);
      expect(redacted.find((e) => e.key === 'ADMIN_PASSWORD')).toMatchObject({ value: '', valueRedacted: true });
      // The restored install's own record holds the new default, so the next restore does too.
      expect((await readEnvRecord(restored.deploymentId)).env).toMatchObject({
        LOG_LEVEL: 'warn',
        CACHE_MODE: 'fifo',
        ADMIN_PASSWORD: SOURCE_PASSWORD,
      });
    });

    test('a record written before Hola recorded provenance is judged against the source release bundle', async () => {
      const system = makeSystem();
      const source = await installSource(system);
      // A legacy record: no `operatorSet`. LOG_LEVEL is still bundle N's harvested value; CACHE_MODE
      // differs from it, so it was set by someone and is kept.
      const legacy = await readEnvRecord(source.deploymentId);
      delete legacy.operatorSet;
      legacy.env.CACHE_MODE = 'fifo';
      await writeFile(envRecordPath(source.deploymentId), JSON.stringify(legacy), { mode: 0o600 });

      const { draftId } = await system.drafts.createDraft({
        ...seedBundle('1.1.0'),
        appId: APP_ID,
        restoreFrom: { candidateId: source.deploymentId, carryEnv: true },
      });
      const draft = await system.drafts.getDraft(draftId);
      expect(draft.appEnv.find((e) => e.key === 'LOG_LEVEL')?.value).toBe('warn');
      expect(draft.appEnv.find((e) => e.key === 'CACHE_MODE')?.value).toBe('fifo');
      expect(draft.appEnv.find((e) => e.key === 'ADMIN_PASSWORD')?.value).toBe(SOURCE_PASSWORD);
      // Nothing is marked: the record named no operator setting.
      expect(draft.appEnv.filter((e) => e.operatorSet === true)).toEqual([]);
    });

    test('a value the record marks is kept even when it equals the source bundle default', async () => {
      const system = makeSystem();
      const source = await installSource(system);
      const record = await readEnvRecord(source.deploymentId);
      expect(record.env.LOG_LEVEL).toBe('info');
      await writeFile(envRecordPath(source.deploymentId), JSON.stringify({ ...record, operatorSet: ['LOG_LEVEL'] }), {
        mode: 0o600,
      });

      const { draftId } = await system.drafts.createDraft({
        ...seedBundle('1.1.0'),
        appId: APP_ID,
        restoreFrom: { candidateId: source.deploymentId, carryEnv: true },
      });
      const draft = await system.drafts.getDraft(draftId);
      expect(draft.appEnv.find((e) => e.key === 'LOG_LEVEL')).toMatchObject({ value: 'info', operatorSet: true });
    });

    test('with the source release unreadable, every recorded value is kept and the draft is still created', async () => {
      const system = makeSystem();
      const source = await installSource(system);
      expect(source.releaseId).toBeTruthy();
      await writeFile(
        join(dataRoot, 'deployments', source.deploymentId, 'releases', source.releaseId, 'manifest.json'),
        '{ not json',
      );

      const { draftId } = await system.drafts.createDraft({
        ...seedBundle('1.1.0'),
        appId: APP_ID,
        restoreFrom: { candidateId: source.deploymentId, carryEnv: true },
      });
      const draft = await system.drafts.getDraft(draftId);
      // Nothing can be judged untouched without the bundle that wrote the record: kept.
      expect(draft.appEnv.find((e) => e.key === 'LOG_LEVEL')?.value).toBe('info');
      expect(draft.appEnv.find((e) => e.key === 'CACHE_MODE')?.value).toBe('lru');
    });
  });
});
