/**
 * hola#781: an upgrade gives a compose-harvested (`autoDetected`) setting the
 * NEW bundle's value when nobody changed it, so `hola config` and the
 * dashboard's Configuration tab (both `GET /api/deployments/:id/config`, which
 * reads the active release's manifest) show the running release's
 * configuration, and the stored record cannot hand the old value back to a
 * container on the next render.
 *
 * The motivating case: Omnigraph 0.1.1 → 0.2.0. The bundle's compose sets
 * `OMNIGRAPH_SERVER_BEARER_TOKENS_JSON` to a template naming one actor in 0.1.1
 * and two in 0.2.0. The draft harvests that text into an `autoDetected` row; the
 * promote carry-forward treated it as the operator's value, so the 0.2.0
 * release kept 0.1.1's template while the container (reading the compose
 * literal) ran 0.2.0's.
 *
 * Exercised through the same `RealDeploymentService` + `RealDraftService` seam
 * the promote route (server.ts, POST /api/deployments/:id/promote) calls; the
 * `upgrade` helper follows that route's carry-forward step for step, as in
 * upgrade-env-rollback.test.ts.
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { redactSecretEnvValues, withOperatorSet, type AppEnvVar, type PatchDraftRequest } from '@hola/shared';
import { RealDeploymentService } from '../../services/core/deployment';
import { MockProvisionerService } from '../../services/core/provisioner';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService } from '../../services/core/docker';
import { mergeDefaults, parseComposeDefaultsFromText } from '../../services/core/compose-parser';
import { mergeUpgradeAppEnv } from '../../services/core/upgrade-env';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const TOKENS_KEY = 'OMNIGRAPH_SERVER_BEARER_TOKENS_JSON';
const TOKENS_011 = '{"hola-admin":"${OMNIGRAPH_TOKEN}"}';
const TOKENS_020 = '{"hola-admin":"${OMNIGRAPH_TOKEN}","hola-mcp":"${OMNIGRAPH_MCP_TOKEN}"}';
const TOKENS_021 =
  '{"hola-admin":"${OMNIGRAPH_TOKEN}","hola-mcp":"${OMNIGRAPH_MCP_TOKEN}","hola-ro":"${OMNIGRAPH_TOKEN}"}';

/**
 * One compose per catalog version; the environment block is what the draft harvests.
 * `LOG_LEVEL` is also interpolated into the command, so it reaches the app through `.env` and stays an
 * operator-editable harvested setting (hola#788: a literal the compose never interpolates is fixed).
 */
function compose(version: string, env: Record<string, string>): string {
  const lines = Object.entries(env).map(([k, v]) => `      ${k}: '${v}'`);
  return [
    'services:',
    '  omnigraph:',
    `    image: example/omnigraph:${version}`,
    ...('LOG_LEVEL' in env ? ["    command: ['omnigraph', '--log-level', '${LOG_LEVEL}']"] : []),
    '    environment:',
    ...lines,
    '',
  ].join('\n');
}

const COMPOSE_BY_VERSION: Record<string, string> = {
  '0.1.1': compose('0.1.1', {
    [TOKENS_KEY]: TOKENS_011,
    LOG_LEVEL: 'info',
    RUST_BACKTRACE: '1',
    FEATURE_FLAG: 'a',
    PUBLIC_URL: 'https://files.${HOLA_BASE_DOMAIN}/v1',
  }),
  '0.2.0': compose('0.2.0', {
    [TOKENS_KEY]: TOKENS_020,
    LOG_LEVEL: 'warn',
    RUST_BACKTRACE: '1',
    // The new bundle makes the setting interpolate itself with a new default:
    // a carried `a` in `runtime/.env` would beat that default in the container.
    FEATURE_FLAG: '${FEATURE_FLAG:-b}',
    PUBLIC_URL: 'https://files.${HOLA_BASE_DOMAIN}/v2',
  }),
  '0.2.1': compose('0.2.1', {
    [TOKENS_KEY]: TOKENS_021,
    LOG_LEVEL: 'warn',
    RUST_BACKTRACE: '1',
    FEATURE_FLAG: '${FEATURE_FLAG:-b}',
    PUBLIC_URL: 'https://files.${HOLA_BASE_DOMAIN}/v2',
  }),
  // A later release that moves the log level again.
  '0.3.0': compose('0.3.0', {
    [TOKENS_KEY]: TOKENS_021,
    LOG_LEVEL: 'error',
    RUST_BACKTRACE: '1',
    FEATURE_FLAG: '${FEATURE_FLAG:-b}',
    PUBLIC_URL: 'https://files.${HOLA_BASE_DOMAIN}/v2',
  }),
  // A bundle that hard-coded a database password and an admin address in its compose…
  '1.0.0': compose('1.0.0', {
    [TOKENS_KEY]: TOKENS_011,
    DB_PASSWORD: 'changeme',
    ADMIN_EMAIL: 'admin@example.com',
  }),
  // …and its next release, which turns both into declared settings the compose interpolates.
  '1.1.0': compose('1.1.0', {
    [TOKENS_KEY]: TOKENS_020,
    DB_PASSWORD: '${DB_PASSWORD}',
    ADMIN_EMAIL: '${ADMIN_EMAIL}',
  }),
};

const ADMIN_TOKEN: AppEnvVar = {
  key: 'OMNIGRAPH_TOKEN',
  value: '',
  isSecret: true,
  required: true,
  generate: { kind: 'hex', length: 32 },
};
const MCP_TOKEN: AppEnvVar = { ...ADMIN_TOKEN, key: 'OMNIGRAPH_MCP_TOKEN' };
const MODE: AppEnvVar = {
  key: 'OMNIGRAPH_MCP_DIRECT_ROUTE',
  value: 'gateway-only',
  isSecret: false,
  type: 'enum',
  options: [{ value: 'gateway-only' }, { value: 'direct' }],
  upgradeValue: 'direct',
};

/** The manifest's declared `defaultEnv` per version, as in the published bundles. */
const MANIFEST_ENV_BY_VERSION: Record<string, AppEnvVar[]> = {
  '0.1.1': [ADMIN_TOKEN],
  '0.2.0': [ADMIN_TOKEN, MCP_TOKEN, MODE],
  '0.2.1': [ADMIN_TOKEN, MCP_TOKEN, MODE],
  '0.3.0': [ADMIN_TOKEN, MCP_TOKEN, MODE],
  '1.0.0': [ADMIN_TOKEN],
  '1.1.0': [
    ADMIN_TOKEN,
    { key: 'DB_PASSWORD', value: '', isSecret: true, required: true, generate: { kind: 'hex', length: 32 } },
    { key: 'ADMIN_EMAIL', value: '', isSecret: false, required: true },
  ],
};

/** The catalog serves what `RealCatalogService.getVersionDetail` builds: compose harvest + manifest, merged. */
function makeCatalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'Omnigraph', icon: '🕸️' }),
    getVersionDetail: async (_appId: string, version: string) => {
      const composeText = COMPOSE_BY_VERSION[version];
      const merged = mergeDefaults(
        parseComposeDefaultsFromText(composeText),
        { ports: [], volumes: [] },
        (MANIFEST_ENV_BY_VERSION[version] ?? []).map((e) => ({ ...e })),
      );
      return { version, defaultEnv: merged.defaultEnv, defaults: merged.defaults, composeOverride: composeText };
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

describe('an upgrade shows and stores the new bundle’s harvested settings (#781)', () => {
  let dataRoot: string;
  let appsRoot: string;
  let prevAppsBindRoot: string | undefined;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-uv781-data-'));
    appsRoot = await mkdtemp(join(tmpdir(), 'hola-uv781-apps-'));
    prevAppsBindRoot = process.env.HOLA_APPS_BIND_ROOT;
    process.env.HOLA_APPS_BIND_ROOT = appsRoot;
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
    // With routing, as in production: the draft resolves `${HOLA_BASE_DOMAIN}` at seed time.
    const drafts = new RealDraftService(storage, makeCatalog(), makeValidation(), undefined, routing);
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
  type System = ReturnType<typeof makeSystem>;

  async function install(sys: System, version: string) {
    const { draftId } = await sys.drafts.createDraft({ appId: 'omnigraph', version });
    const detail = await sys.drafts.getDraft(draftId);
    // The wizard fills generated secrets before finalize; do the same here.
    const appEnv = (detail.appEnv ?? []).map((e) => (e.generate && !e.value ? { ...e, value: 'a'.repeat(64) } : e));
    await sys.drafts.updateDraft(draftId, { appEnv });
    await sys.drafts.finalizeDraft(draftId);
    return sys.deployments.createFromDraft({ draftId, name: 'omnigraph', options: { autoStart: false } });
  }

  /** The promote route's carry-forward (server.ts), then the promote itself. */
  async function upgrade(sys: System, deploymentId: string, version: string, autoStart = false) {
    const draft = await sys.drafts.createDraft({ appId: 'omnigraph', version });
    const carried = await sys.deployments.getActiveConfig(deploymentId);
    const draftDetail = await sys.drafts.getDraft(draft.draftId);
    const mergedAppEnv = mergeUpgradeAppEnv(
      draftDetail.appEnv ?? [],
      carried.appEnv,
      carried.retainedAppEnv,
      carried.harvestedAppEnv,
      new Set(carried.operatorSet),
    );
    const patch: PatchDraftRequest = {};
    if (mergedAppEnv.length > 0) patch.appEnv = mergedAppEnv;
    if (Object.keys(patch).length > 0) await sys.drafts.updateDraft(draft.draftId, patch, { envProvenance: 'carried' });
    await sys.drafts.finalizeDraft(draft.draftId);
    const res = await sys.deployments.promote(deploymentId, { draftId: draft.draftId, options: { autoStart } });
    if (autoStart) {
      expect(res.jobId).toBeTruthy();
      expect((await waitForJob(sys.jobs, res.jobId as string)).status).toBe('completed');
    }
    return res;
  }

  /** What `hola config` / the Configuration tab are served (before the route's F03 redaction). */
  async function configRow(sys: System, deploymentId: string, key: string): Promise<AppEnvVar | undefined> {
    return (await sys.deployments.getConfig(deploymentId)).appEnv.find((e) => e.key === key);
  }

  function manifestPath(deploymentId: string, releaseId: string): string {
    return join(dataRoot, 'deployments', deploymentId, 'releases', releaseId, 'manifest.json');
  }

  async function storedValue(deploymentId: string, releaseId: string, key: string): Promise<string | undefined> {
    const manifest = JSON.parse(await readFile(manifestPath(deploymentId, releaseId), 'utf8')) as {
      appEnv: AppEnvVar[];
    };
    return manifest.appEnv.find((e) => e.key === key)?.value;
  }

  test('the config view and the stored release show the new release’s templated default after an upgrade', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '0.1.1');
    expect((await configRow(sys, dep.deploymentId, TOKENS_KEY))?.value).toBe(TOKENS_011);

    const up = await upgrade(sys, dep.deploymentId, '0.2.0');

    const row = await configRow(sys, dep.deploymentId, TOKENS_KEY);
    expect(row?.value).toBe(TOKENS_020);
    expect(row?.autoDetected).toBe(true);
    // The record itself, not only the view: this is what the next render reads.
    expect(await storedValue(dep.deploymentId, up.releaseId, TOKENS_KEY)).toBe(TOKENS_020);
    // Every other harvested default that changed moves too; an unchanged one is unchanged.
    expect((await configRow(sys, dep.deploymentId, 'LOG_LEVEL'))?.value).toBe('warn');
    expect((await configRow(sys, dep.deploymentId, 'RUST_BACKTRACE'))?.value).toBe('1');
    expect((await configRow(sys, dep.deploymentId, 'FEATURE_FLAG'))?.value).toBe('${FEATURE_FLAG:-b}');
    // Seeded with the base domain resolved, as a draft seeds it.
    expect((await configRow(sys, dep.deploymentId, 'PUBLIC_URL'))?.value).toBe('https://files.local.hola/v2');
  });

  test('secret values stay redacted for a caller without read:secrets, exactly as before', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '0.1.1');
    await upgrade(sys, dep.deploymentId, '0.2.0');
    const redacted = redactSecretEnvValues((await sys.deployments.getConfig(dep.deploymentId)).appEnv);
    const tokens = redacted.find((e) => e.key === TOKENS_KEY);
    expect(tokens?.isSecret).toBe(true);
    expect(tokens?.value).toBe('');
    expect(tokens?.valueRedacted).toBe(true);
    expect(redacted.find((e) => e.key === ADMIN_TOKEN.key)?.valueRedacted).toBe(true);
    expect(redacted.find((e) => e.key === 'LOG_LEVEL')?.value).toBe('warn');
  });

  test('operator-set values are still carried: a harvested setting they edited, declared keys and upgradeValue', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '0.1.1');
    const adminToken = (await sys.deployments.getActiveConfig(dep.deploymentId)).appEnv[ADMIN_TOKEN.key];
    expect(adminToken).toBe('a'.repeat(64));
    // The operator changes a harvested setting on the running release (Configuration tab / PATCH).
    await sys.deployments.updateDeployment(dep.deploymentId, {
      env: [{ key: 'LOG_LEVEL', value: 'debug', isSecret: false }],
    });

    await upgrade(sys, dep.deploymentId, '0.2.0');

    expect((await configRow(sys, dep.deploymentId, 'LOG_LEVEL'))?.value).toBe('debug');
    expect((await configRow(sys, dep.deploymentId, ADMIN_TOKEN.key))?.value).toBe(adminToken);
    // A key the new release introduces with `upgradeValue` still gets it (spec 002 slice 06)…
    expect((await configRow(sys, dep.deploymentId, MODE.key))?.value).toBe('direct');
    // …and a new generated secret is still minted (#458).
    expect((await configRow(sys, dep.deploymentId, MCP_TOKEN.key))?.value).toMatch(/^[0-9a-f]{32,}$/);
    // The unedited harvested setting beside it moves to the new bundle's value.
    expect((await configRow(sys, dep.deploymentId, TOKENS_KEY))?.value).toBe(TOKENS_020);
  });

  test('the next render does not hand the old bundle’s value to a key the new compose interpolates', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '0.1.1');
    await upgrade(sys, dep.deploymentId, '0.2.0', true);
    const dotenv = await readFile(join(dataRoot, 'deployments', dep.deploymentId, 'runtime', '.env'), 'utf8');
    // `${FEATURE_FLAG:-b}` is the compose's own fallback; a carried `FEATURE_FLAG="a"` would override it.
    expect(dotenv).not.toMatch(/^FEATURE_FLAG=/m);
    expect(dotenv).not.toContain('"a"');
  });

  test('a harvested value the new release DECLARES is carried: no rotated secret, no emptied required key', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '1.0.0');
    const up = await upgrade(sys, dep.deploymentId, '1.1.0');
    // The database was initialised with `changeme`; a freshly generated password would lock the app out of it.
    expect(await storedValue(dep.deploymentId, up.releaseId, 'DB_PASSWORD')).toBe('changeme');
    // A now-required key keeps the value the app ran with instead of an empty one finalize would refuse.
    expect(await storedValue(dep.deploymentId, up.releaseId, 'ADMIN_EMAIL')).toBe('admin@example.com');
    // A key the new release still harvests moves to the new bundle's value, as before.
    expect(await storedValue(dep.deploymentId, up.releaseId, TOKENS_KEY)).toBe(TOKENS_020);
  });

  // Owner-approved change of rule (hola#781, "track edits"): an unmarked row is
  // judged only against its own release's harvested value. A record the
  // pre-#781 rule left at an older bundle's value cannot be told apart from an
  // operator who chose that value, so it is now kept rather than repaired.
  test('a legacy row at only an older bundle’s value is kept; one at the running bundle’s value moves on', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '0.1.1');
    const up = await upgrade(sys, dep.deploymentId, '0.2.0');
    // What an upgrade before this fix wrote: 0.1.1's template on the 0.2.0 release, and no provenance.
    await editStoredRows(dep.deploymentId, up.releaseId, (e) =>
      e.key === TOKENS_KEY ? withOperatorSet({ ...e, value: TOKENS_011 }, false) : withOperatorSet(e, false),
    );
    expect((await configRow(sys, dep.deploymentId, TOKENS_KEY))?.value).toBe(TOKENS_011);
    expect((await configRow(sys, dep.deploymentId, 'LOG_LEVEL'))?.value).toBe('warn');

    await upgrade(sys, dep.deploymentId, '0.3.0');
    // Equal only to an OLDER release's harvested value: carried.
    expect((await configRow(sys, dep.deploymentId, TOKENS_KEY))?.value).toBe(TOKENS_011);
    // Equal to the running (0.2.0) release's own harvested value: the new bundle's value applies.
    expect((await configRow(sys, dep.deploymentId, 'LOG_LEVEL'))?.value).toBe('error');
  });

  /** Rewrite a stored release's rows, as a record written by an earlier Hola would hold them. */
  async function editStoredRows(deploymentId: string, releaseId: string, edit: (e: AppEnvVar) => AppEnvVar) {
    const path = manifestPath(deploymentId, releaseId);
    const manifest = JSON.parse(await readFile(path, 'utf8')) as { appEnv: AppEnvVar[] };
    manifest.appEnv = manifest.appEnv.map(edit);
    await writeFile(path, JSON.stringify(manifest), { mode: 0o600 });
  }

  async function storedRow(deploymentId: string, releaseId: string, key: string): Promise<AppEnvVar | undefined> {
    const manifest = JSON.parse(await readFile(manifestPath(deploymentId, releaseId), 'utf8')) as {
      appEnv: AppEnvVar[];
    };
    return manifest.appEnv.find((e) => e.key === key);
  }

  async function rollback(sys: System, deploymentId: string, targetReleaseId: string) {
    const rb = await sys.deployments.rollback(deploymentId, { targetReleaseId });
    expect((await waitForJob(sys.jobs, rb.jobId)).status).toBe('completed');
  }

  describe('edit provenance', () => {
    test('an operator who pins a harvested setting to an older release’s default keeps it across upgrades', async () => {
      const sys = makeSystem();
      const dep = await install(sys, '0.1.1');
      await upgrade(sys, dep.deploymentId, '0.2.0');
      expect((await configRow(sys, dep.deploymentId, 'LOG_LEVEL'))?.value).toBe('warn');
      // The operator wants 0.1.1's level back (Configuration tab / `hola config --set`).
      await sys.deployments.updateDeployment(dep.deploymentId, {
        env: [{ key: 'LOG_LEVEL', value: 'info', isSecret: false }],
      });

      await upgrade(sys, dep.deploymentId, '0.2.1');
      const up = await upgrade(sys, dep.deploymentId, '0.3.0');

      const row = await configRow(sys, dep.deploymentId, 'LOG_LEVEL');
      expect(row?.value).toBe('info');
      expect(row?.operatorSet).toBe(true);
      expect((await storedRow(dep.deploymentId, up.releaseId, 'LOG_LEVEL'))?.operatorSet).toBe(true);
      // The untouched harvested setting beside it still moves.
      expect((await configRow(sys, dep.deploymentId, TOKENS_KEY))?.value).toBe(TOKENS_021);
    });

    test('a config PATCH marks what it changes or adds, and only that; a client cannot claim or shed the mark', async () => {
      const sys = makeSystem();
      const dep = await install(sys, '0.1.1');
      const tokens = await configRow(sys, dep.deploymentId, TOKENS_KEY);
      await sys.deployments.updateDeployment(dep.deploymentId, {
        env: [
          { key: 'LOG_LEVEL', value: 'debug', isSecret: false },
          // Sent back unchanged, as the Configuration tab sends every row, claiming the mark.
          { ...(tokens as AppEnvVar), operatorSet: true },
          { key: 'EXTRA', value: 'x', isSecret: false },
        ],
      });
      expect((await configRow(sys, dep.deploymentId, 'LOG_LEVEL'))?.operatorSet).toBe(true);
      expect((await configRow(sys, dep.deploymentId, 'EXTRA'))?.operatorSet).toBe(true);
      expect(await configRow(sys, dep.deploymentId, TOKENS_KEY)).not.toHaveProperty('operatorSet');
      expect(await configRow(sys, dep.deploymentId, 'RUST_BACKTRACE')).not.toHaveProperty('operatorSet');

      // Setting a marked row back to the bundle's own value keeps it the operator's.
      await sys.deployments.updateDeployment(dep.deploymentId, {
        env: [{ key: 'LOG_LEVEL', value: 'info', isSecret: false }],
      });
      expect((await configRow(sys, dep.deploymentId, 'LOG_LEVEL'))?.operatorSet).toBe(true);
      await upgrade(sys, dep.deploymentId, '0.2.0');
      expect((await configRow(sys, dep.deploymentId, 'LOG_LEVEL'))?.value).toBe('info');
    });

    test('an install answer the operator typed is marked and kept; a seeded value sent back unchanged is not', async () => {
      const sys = makeSystem();
      const { draftId } = await sys.drafts.createDraft({ appId: 'omnigraph', version: '0.1.1' });
      const detail = await sys.drafts.getDraft(draftId);
      // The wizard sends every row; the operator changed only the log level.
      const appEnv = (detail.appEnv ?? []).map((e) =>
        e.key === 'LOG_LEVEL' ? { ...e, value: 'warn' } : e.generate && !e.value ? { ...e, value: 'a'.repeat(64) } : e,
      );
      const patched = await sys.drafts.updateDraft(draftId, { appEnv });
      expect(patched.draft.appEnv.find((e) => e.key === 'LOG_LEVEL')?.operatorSet).toBe(true);
      expect(patched.draft.appEnv.find((e) => e.key === TOKENS_KEY)).not.toHaveProperty('operatorSet');
      // A later save that leaves it alone keeps the mark.
      await sys.drafts.updateDraft(draftId, { appEnv: patched.draft.appEnv.map((e) => withOperatorSet(e, false)) });
      await sys.drafts.finalizeDraft(draftId);
      const dep = await sys.deployments.createFromDraft({ draftId, name: 'omnigraph', options: { autoStart: false } });
      expect(await storedRow(dep.deploymentId, dep.releaseId, 'LOG_LEVEL')).toMatchObject({
        value: 'warn',
        operatorSet: true,
      });

      // 0.2.0 harvests `warn` too and 0.3.0 `error`: the operator's `warn` is theirs through both.
      await upgrade(sys, dep.deploymentId, '0.2.0');
      await upgrade(sys, dep.deploymentId, '0.3.0');
      expect((await configRow(sys, dep.deploymentId, 'LOG_LEVEL'))?.value).toBe('warn');
    });

    test('rows Hola writes carry no mark: harvested and declared defaults, upgradeValue, minted secrets', async () => {
      const sys = makeSystem();
      const dep = await install(sys, '0.1.1');
      const up = await upgrade(sys, dep.deploymentId, '0.2.0');
      for (const key of [
        TOKENS_KEY,
        'LOG_LEVEL',
        'RUST_BACKTRACE',
        'FEATURE_FLAG',
        'PUBLIC_URL',
        MODE.key,
        MCP_TOKEN.key,
      ]) {
        expect(await storedRow(dep.deploymentId, up.releaseId, key)).not.toHaveProperty('operatorSet');
      }
    });

    test('the running value Hola keeps for a harvested key the new release declares (case 1′) is not marked', async () => {
      const sys = makeSystem();
      const dep = await install(sys, '1.0.0');
      const up = await upgrade(sys, dep.deploymentId, '1.1.0');
      expect(await storedRow(dep.deploymentId, up.releaseId, 'DB_PASSWORD')).toMatchObject({ value: 'changeme' });
      expect(await storedRow(dep.deploymentId, up.releaseId, 'DB_PASSWORD')).not.toHaveProperty('operatorSet');
    });

    test('the mark survives upgrade → rollback → upgrade', async () => {
      const sys = makeSystem();
      const dep = await install(sys, '0.1.1');
      const second = await upgrade(sys, dep.deploymentId, '0.2.0');
      await sys.deployments.updateDeployment(dep.deploymentId, {
        env: [{ key: 'LOG_LEVEL', value: 'info', isSecret: false }],
      });
      await upgrade(sys, dep.deploymentId, '0.2.1');
      expect((await configRow(sys, dep.deploymentId, 'LOG_LEVEL'))?.value).toBe('info');

      await rollback(sys, dep.deploymentId, second.releaseId);
      expect(await configRow(sys, dep.deploymentId, 'LOG_LEVEL')).toMatchObject({ value: 'info', operatorSet: true });

      const last = await upgrade(sys, dep.deploymentId, '0.3.0');
      expect(await storedRow(dep.deploymentId, last.releaseId, 'LOG_LEVEL')).toMatchObject({
        value: 'info',
        operatorSet: true,
      });
    });

    test('the mark is not a value: redaction is unchanged for a marked secret', async () => {
      const sys = makeSystem();
      const dep = await install(sys, '0.1.1');
      await sys.deployments.updateDeployment(dep.deploymentId, {
        env: [{ key: TOKENS_KEY, value: '{"me":"x"}', isSecret: true }],
      });
      const row = redactSecretEnvValues((await sys.deployments.getConfig(dep.deploymentId)).appEnv).find(
        (e) => e.key === TOKENS_KEY,
      );
      expect(row).toMatchObject({ value: '', valueRedacted: true, operatorSet: true });
    });
  });
});
