/**
 * Settings a bundle's Compose file fixes to a literal (hola#788).
 *
 * Hola harvests a bundle's compose `environment:` entries as `autoDetected`
 * settings. When an entry is a literal (`KEY: "25"`), the literal in the
 * rendered compose wins over `runtime/.env`, so a value Hola stores for it never
 * reaches the container. Such a row is marked `composeLiteral`, shown with the
 * literal, and an operator's edit of it is refused (`ENV_FIXED_BY_BUNDLE`) on
 * both write paths: the draft PATCH (install wizard / `hola install --set`) and
 * the deployment config PATCH (Configuration tab / `hola config --set`). Hola's
 * own writes are pinned to the literal rather than refused, and a value stored
 * before this rule is corrected to what runs.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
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
import {
  composeLiteralEnv,
  hasComposeInterpolation,
  parseComposeDefaultsFromText,
  pinComposeLiteralEnv,
} from '../../services/core/compose-parser';
import type { ApiError } from '../../middleware/error-mapping';
import type { AppEnvVar } from '@hola/shared';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const COMPOSE = [
  'services:',
  '  omnigraph:',
  '    image: example/omnigraph:0.2.0',
  '    environment:',
  '      OMNIGRAPH_SHUTDOWN_GRACE_SECONDS: "25"',
  '      LOG_LEVEL: ${LOG_LEVEL:-info}',
  '',
].join('\n');

function makeCatalog(compose = COMPOSE): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'App', icon: '📦' }),
    getVersionDetail: async () => ({
      version: '1.0.0',
      defaultEnv: parseComposeDefaultsFromText(compose).environment,
      defaults: { ports: [], volumes: [] },
      composeOverride: compose,
    }),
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

async function caught(fn: () => Promise<unknown>): Promise<ApiError> {
  try {
    await fn();
  } catch (err) {
    return err as ApiError;
  }
  throw new Error('expected a refusal');
}

describe('harvesting marks a literal compose setting', () => {
  const rows = (compose: string) =>
    Object.fromEntries(parseComposeDefaultsFromText(compose).environment.map((r) => [r.key, r.composeLiteral]));

  test('a literal is marked; interpolation and pass-through are not', () => {
    const marks = rows(
      [
        'services:',
        '  app:',
        '    image: x:1',
        '    environment:',
        '      FIXED: "25"',
        '      NUMBER: 7',
        '      ESCAPED: "cost $$5"',
        '      EDITABLE: ${EDITABLE:-25}',
        '      OTHER_VAR: "${SOMETHING}"',
        '      PASSTHROUGH:',
        '  worker:',
        '    image: y:1',
        '    environment:',
        '      - LISTED=on',
        '      - LISTED_PASS',
        '',
      ].join('\n'),
    );
    expect(marks).toEqual({
      FIXED: true,
      NUMBER: true,
      ESCAPED: true,
      EDITABLE: undefined,
      OTHER_VAR: undefined,
      PASSTHROUGH: undefined,
      LISTED: true,
      LISTED_PASS: undefined,
    });
  });

  test('a key the compose interpolates anywhere else stays editable', () => {
    const marks = rows(
      [
        'services:',
        '  app:',
        '    image: x:1',
        '    environment:',
        '      SHARED: "1"',
        '      USED: "2"',
        '    command: ["serve", "--grace", "$USED"]',
        '  worker:',
        '    image: y:1',
        '    environment:',
        '      SHARED: ${SHARED:-1}',
        '',
      ].join('\n'),
    );
    expect(marks.SHARED).toBeUndefined();
    expect(marks.USED).toBeUndefined();
  });

  test('hasComposeInterpolation follows Compose syntax', () => {
    expect(hasComposeInterpolation('25')).toBe(false);
    expect(hasComposeInterpolation('$$HOME')).toBe(false);
    expect(hasComposeInterpolation('${A}')).toBe(true);
    expect(hasComposeInterpolation('x$A')).toBe(true);
    expect(composeLiteralEnv(COMPOSE)).toEqual(new Map([['OMNIGRAPH_SHUTDOWN_GRACE_SECONDS', '25']]));
  });

  test('pinning gives a fixed row the literal and drops operator provenance; others lose a stale mark', () => {
    const stored: AppEnvVar[] = [
      { key: 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS', value: '30', isSecret: false, autoDetected: true, operatorSet: true },
      {
        key: 'LOG_LEVEL',
        value: 'debug',
        isSecret: false,
        autoDetected: true,
        operatorSet: true,
        composeLiteral: true,
      },
    ];
    expect(pinComposeLiteralEnv(stored, COMPOSE)).toEqual([
      {
        key: 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS',
        value: '25',
        isSecret: false,
        autoDetected: true,
        composeLiteral: true,
      },
      { key: 'LOG_LEVEL', value: 'debug', isSecret: false, autoDetected: true, operatorSet: true },
    ]);
  });
});

describe('editing a setting the compose fixes (hola#788)', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-compose-literal-'));
  });

  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  function makeSystem() {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const database = new RealDatabaseService(storage);
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(database, logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'example.com' });
    const drafts = new RealDraftService(storage, makeCatalog(), makeValidation());
    const docker = new MockDockerService();
    const deployments = new RealDeploymentService(
      storage,
      jobs,
      docker,
      drafts,
      routing,
      logging,
      new MockProvisionerService(),
    );
    return { storage, jobs, drafts, deployments };
  }

  async function install(sys: ReturnType<typeof makeSystem>) {
    const { draftId } = await sys.drafts.createDraft({ appId: 'omnigraph', version: '1.0.0' });
    await sys.drafts.finalizeDraft(draftId);
    const created = await sys.deployments.createFromDraft({ draftId, name: 'omnigraph' });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
    return created;
  }

  const row = (env: AppEnvVar[], key: string) => env.find((e) => e.key === key);

  test('the install wizard / `hola install --set` refuses a new value, naming the key', async () => {
    const sys = makeSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'omnigraph', version: '1.0.0' });
    const draft = await sys.drafts.getDraft(draftId);
    expect(row(draft.appEnv, 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS')).toMatchObject({ value: '25', composeLiteral: true });

    const edited = draft.appEnv.map((e) => (e.key === 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS' ? { ...e, value: '30' } : e));
    const err = await caught(() => sys.drafts.updateDraft(draftId, { appEnv: edited }));
    expect(err.status).toBe(400);
    expect(err.code).toBe('ENV_FIXED_BY_BUNDLE');
    expect(err.message).toContain('OMNIGRAPH_SHUTDOWN_GRACE_SECONDS');
    expect(err.message).toContain('${OMNIGRAPH_SHUTDOWN_GRACE_SECONDS:-<default>}');
    expect(err.details).toEqual({ keys: ['OMNIGRAPH_SHUTDOWN_GRACE_SECONDS'] });
    // Nothing was stored.
    expect(row((await sys.drafts.getDraft(draftId)).appEnv, 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS')?.value).toBe('25');

    // Saving every row unchanged (what the wizard does) and editing an interpolated setting still work.
    const ok = draft.appEnv.map((e) => (e.key === 'LOG_LEVEL' ? { ...e, value: 'debug' } : e));
    const saved = await sys.drafts.updateDraft(draftId, { appEnv: ok });
    expect(row(saved.draft.appEnv, 'LOG_LEVEL')?.value).toBe('debug');
    expect(row(saved.draft.appEnv, 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS')?.value).toBe('25');
  });

  test('a value Hola carries (upgrade / restore) is pinned to the literal, not refused', async () => {
    const sys = makeSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'omnigraph', version: '1.0.0' });
    const draft = await sys.drafts.getDraft(draftId);
    const carried = draft.appEnv.map((e) =>
      e.key === 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS' ? { ...e, value: '30', operatorSet: true as const } : e,
    );
    const res = await sys.drafts.updateDraft(draftId, { appEnv: carried }, { envProvenance: 'carried' });
    const pinned = row(res.draft.appEnv, 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS');
    expect(pinned?.value).toBe('25');
    expect(pinned?.operatorSet).toBeUndefined();
  });

  test('the Configuration tab / `hola config --set` refuses a new value and stores nothing', async () => {
    const sys = makeSystem();
    const { deploymentId } = await install(sys);
    const config = await sys.deployments.getConfig(deploymentId);
    expect(row(config.appEnv, 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS')).toMatchObject({ value: '25', composeLiteral: true });

    const err = await caught(() =>
      sys.deployments.updateDeployment(deploymentId, {
        env: [{ key: 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS', value: '30', isSecret: false }],
      }),
    );
    expect(err.status).toBe(400);
    expect(err.code).toBe('ENV_FIXED_BY_BUNDLE');
    expect(err.message).toContain('OMNIGRAPH_SHUTDOWN_GRACE_SECONDS');
    expect(row((await sys.deployments.getConfig(deploymentId)).appEnv, 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS')?.value).toBe(
      '25',
    );

    // The literal written back, and an interpolated setting, are accepted.
    await sys.deployments.updateDeployment(deploymentId, {
      env: [
        { key: 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS', value: '25', isSecret: false },
        { key: 'LOG_LEVEL', value: 'debug', isSecret: false },
      ],
    });
    const after = await sys.deployments.getConfig(deploymentId);
    expect(row(after.appEnv, 'LOG_LEVEL')?.value).toBe('debug');
    expect(row(after.appEnv, 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS')?.operatorSet).toBeUndefined();
  });

  test('a value stored before the rule is shown as what runs, and corrected on the next write', async () => {
    const sys = makeSystem();
    const { deploymentId, releaseId } = await install(sys);
    const manifestPath = join(dataRoot, 'deployments', deploymentId, 'releases', releaseId!, 'manifest.json');
    // What rc.20 stored after `hola config --set OMNIGRAPH_SHUTDOWN_GRACE_SECONDS=30`.
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { appEnv: AppEnvVar[] };
    manifest.appEnv = manifest.appEnv.map((e) => {
      if (e.key !== 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS') return e;
      const { composeLiteral: _c, ...rest } = e;
      void _c;
      return { ...rest, value: '30', operatorSet: true as const };
    });
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2));

    const shown = row((await sys.deployments.getConfig(deploymentId)).appEnv, 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS');
    expect(shown).toMatchObject({ value: '25', composeLiteral: true });
    expect(shown?.operatorSet).toBeUndefined();

    await sys.deployments.updateDeployment(deploymentId, {
      env: [{ key: 'LOG_LEVEL', value: 'debug', isSecret: false }],
    });
    const stored = (JSON.parse(await readFile(manifestPath, 'utf8')) as { appEnv: AppEnvVar[] }).appEnv;
    expect(row(stored, 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS')).toMatchObject({ value: '25', composeLiteral: true });
    expect(row(stored, 'OMNIGRAPH_SHUTDOWN_GRACE_SECONDS')?.operatorSet).toBeUndefined();
  });
});
