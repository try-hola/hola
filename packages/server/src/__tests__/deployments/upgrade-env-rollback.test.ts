/**
 * hola#770: an operator's value for a key survives a rollback (or an upgrade)
 * to a release that does not declare the key, and comes back on the next
 * upgrade that declares it again — instead of the key's `upgradeValue` or its
 * fresh-install default.
 *
 * The scenario that motivated it: an operator on the MCP pilot release sets
 * `*_MCP_DIRECT_ROUTE=gateway-only`, rolls back to the pre-pilot release (which
 * does not declare the key), then upgrades again. Before the fix the key was
 * "new" to the running release, so it got `upgradeValue` (`direct`) and the
 * operator's closed route opened.
 *
 * Exercised through the same `RealDeploymentService` + `RealDraftService` seam
 * the promote route (server.ts, POST /api/deployments/:id/promote) calls; the
 * `upgrade` helper below follows that route's carry-forward step for step.
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, readFile, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import type { AppEnvVar, PatchDraftRequest } from '@hola/shared';
import { RealDeploymentService } from '../../services/core/deployment';
import { MockProvisionerService } from '../../services/core/provisioner';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService } from '../../services/core/docker';
import { mergeUpgradeAppEnv } from '../../services/core/upgrade-env';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const KEY = 'OMNIGRAPH_MCP_DIRECT_ROUTE';
const TZ: AppEnvVar = { key: 'TZ', value: 'UTC', isSecret: false };
const MODE: AppEnvVar = {
  key: KEY,
  value: 'gateway-only',
  isSecret: false,
  type: 'enum',
  options: [{ value: 'gateway-only' }, { value: 'direct' }],
  upgradeValue: 'direct',
};
const TOKEN: AppEnvVar = {
  key: 'OMNIGRAPH_MCP_TOKEN',
  value: '',
  isSecret: true,
  generate: { kind: 'hex', length: 16 },
};

/** Which settings each catalog version declares: 1.x and 2.5.0 predate (or drop) the pilot keys. */
const ENV_BY_VERSION: Record<string, AppEnvVar[]> = {
  '1.0.0': [TZ],
  '1.0.1': [TZ],
  '2.0.0': [TZ, MODE, TOKEN],
  '2.5.0': [TZ],
  '3.0.0': [TZ, MODE, TOKEN],
  '3.1.0': [TZ, MODE, TOKEN],
};

function makeCatalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'Omnigraph', icon: '🕸️' }),
    getVersionDetail: async (_appId: string, version: string) => ({
      version,
      defaultEnv: (ENV_BY_VERSION[version] ?? []).map((e) => ({ ...e })),
      defaults: { ports: [{ host: 3000, container: 3000, protocol: 'tcp' as const }], volumes: [] },
    }),
  } as unknown as CatalogArg;
}

function makeValidation(): ValidationArg {
  return {
    validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
    preflightCheck: async () => ({ ok: true, checks: [] }),
  } as unknown as ValidationArg;
}

const COMPOSE = 'services:\n  omnigraph:\n    image: example/omnigraph:1.0.0\n';

async function waitForJob(jobs: RealJobService, id: string, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (job && (job.status === 'completed' || job.status === 'failed')) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('an operator value survives rollback → upgrade (#770)', () => {
  let dataRoot: string;
  let appsRoot: string;
  let prevAppsBindRoot: string | undefined;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-uv770-data-'));
    appsRoot = await mkdtemp(join(tmpdir(), 'hola-uv770-apps-'));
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
  type System = ReturnType<typeof makeSystem>;

  async function install(sys: System, version: string) {
    const { draftId } = await sys.drafts.createDraft({ appId: 'omnigraph', version });
    const detail = await sys.drafts.getDraft(draftId);
    // The wizard fills generated secrets before finalize; do the same here.
    const appEnv = (detail.appEnv ?? []).map((e) => (e.generate && !e.value ? { ...e, value: 'f'.repeat(32) } : e));
    await sys.drafts.updateDraft(draftId, { composeOverride: COMPOSE, appEnv });
    await sys.drafts.finalizeDraft(draftId);
    return sys.deployments.createFromDraft({ draftId, name: 'omnigraph', options: { autoStart: false } });
  }

  /** The promote route's carry-forward (server.ts), then the promote itself. */
  async function upgrade(sys: System, deploymentId: string, version: string) {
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
    const patch: PatchDraftRequest = { composeOverride: COMPOSE };
    if (mergedAppEnv.length > 0) patch.appEnv = mergedAppEnv;
    await sys.drafts.updateDraft(draft.draftId, patch, { envProvenance: 'carried' });
    await sys.drafts.finalizeDraft(draft.draftId);
    return sys.deployments.promote(deploymentId, { draftId: draft.draftId, options: { autoStart: false } });
  }

  async function rollback(sys: System, deploymentId: string, targetReleaseId: string) {
    const rb = await sys.deployments.rollback(deploymentId, { targetReleaseId });
    const job = await waitForJob(sys.jobs, rb.jobId);
    expect(job.status).toBe('completed');
  }

  /** The operator changes the setting on the running release (Configuration tab / PATCH). */
  async function setMode(sys: System, deploymentId: string, value: string) {
    const res = await sys.deployments.updateDeployment(deploymentId, { env: [{ key: KEY, value, isSecret: false }] });
    // A running app restarts to apply it; wait, so the next lifecycle operation is not refused as busy.
    if (res.jobId) expect((await waitForJob(sys.jobs, res.jobId)).status).toBe('completed');
  }

  async function activeValue(sys: System, deploymentId: string, key: string): Promise<string | undefined> {
    return (await sys.deployments.getActiveConfig(deploymentId)).appEnv[key];
  }

  async function renderedEnvFile(deploymentId: string): Promise<string> {
    return readFile(join(dataRoot, 'deployments', deploymentId, 'runtime', '.env'), 'utf8').catch(() => '');
  }

  test('a fresh install of the release that declares the key gets the default (gateway-only)', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '2.0.0');
    expect(await activeValue(sys, dep.deploymentId, KEY)).toBe('gateway-only');
  });

  test('an upgrade from a release that never declared the key gets upgradeValue (direct)', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '1.0.0');
    await upgrade(sys, dep.deploymentId, '2.0.0');
    expect(await activeValue(sys, dep.deploymentId, KEY)).toBe('direct');
  });

  test('gateway-only set by the operator survives a rollback to a release without the key and the next upgrade', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '1.0.0');
    const preRelease = dep.releaseId;
    await upgrade(sys, dep.deploymentId, '2.0.0');
    expect(await activeValue(sys, dep.deploymentId, KEY)).toBe('direct');

    // The operator closes the direct route.
    await setMode(sys, dep.deploymentId, 'gateway-only');
    expect(await activeValue(sys, dep.deploymentId, KEY)).toBe('gateway-only');

    await rollback(sys, dep.deploymentId, preRelease);
    // The release rolled back to does not declare the key: it carries none, and renders none.
    expect(await activeValue(sys, dep.deploymentId, KEY)).toBeUndefined();
    expect(await renderedEnvFile(dep.deploymentId)).not.toContain(KEY);

    await upgrade(sys, dep.deploymentId, '3.0.0');
    expect(await activeValue(sys, dep.deploymentId, KEY)).toBe('gateway-only');
  });

  test('the remembered value is a release pointer: no setting value is written into the deployment record', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '1.0.0');
    const preRelease = dep.releaseId;
    const pilot = await upgrade(sys, dep.deploymentId, '2.0.0');
    const token = await activeValue(sys, dep.deploymentId, TOKEN.key);
    expect(token).toMatch(/^[0-9a-f]{32}$/);

    await rollback(sys, dep.deploymentId, preRelease);
    const metadata = await readFile(join(dataRoot, 'deployments', dep.deploymentId, 'metadata.json'), 'utf8');
    expect(metadata).not.toContain(token as string);
    const record = JSON.parse(metadata) as { retainedAppEnv?: Record<string, string> };
    expect(record.retainedAppEnv).toEqual({ [KEY]: pilot.releaseId, [TOKEN.key]: pilot.releaseId });
    // The release manifest that holds the values keeps its owner-only mode.
    const manifest = await stat(
      join(dataRoot, 'deployments', dep.deploymentId, 'releases', pilot.releaseId, 'manifest.json'),
    );
    expect(manifest.mode & 0o777).toBe(0o600);

    // A generated secret comes back too, instead of being re-minted.
    await upgrade(sys, dep.deploymentId, '3.0.0');
    expect(await activeValue(sys, dep.deploymentId, TOKEN.key)).toBe(token);
  });

  test('an upgrade that drops the key remembers it for the next upgrade that declares it again', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '2.0.0');
    expect(await activeValue(sys, dep.deploymentId, KEY)).toBe('gateway-only');
    await upgrade(sys, dep.deploymentId, '2.5.0');
    expect(await activeValue(sys, dep.deploymentId, KEY)).toBeUndefined();
    await upgrade(sys, dep.deploymentId, '3.0.0');
    expect(await activeValue(sys, dep.deploymentId, KEY)).toBe('gateway-only');
  });

  test('a second hop through releases without the key keeps the remembered value', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '1.0.0');
    const first = dep.releaseId;
    const second = await upgrade(sys, dep.deploymentId, '1.0.1');
    await upgrade(sys, dep.deploymentId, '2.0.0');
    await setMode(sys, dep.deploymentId, 'gateway-only');
    await rollback(sys, dep.deploymentId, second.releaseId);
    await rollback(sys, dep.deploymentId, first);
    await upgrade(sys, dep.deploymentId, '3.0.0');
    expect(await activeValue(sys, dep.deploymentId, KEY)).toBe('gateway-only');
  });

  test('once a release declares the key again, the newest value is the one remembered next time', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '1.0.0');
    const preRelease = dep.releaseId;
    await upgrade(sys, dep.deploymentId, '2.0.0');
    await setMode(sys, dep.deploymentId, 'gateway-only');
    await rollback(sys, dep.deploymentId, preRelease);
    await upgrade(sys, dep.deploymentId, '3.0.0');
    expect(await activeValue(sys, dep.deploymentId, KEY)).toBe('gateway-only');
    const afterRedeclare = JSON.parse(
      await readFile(join(dataRoot, 'deployments', dep.deploymentId, 'metadata.json'), 'utf8'),
    ) as { retainedAppEnv?: Record<string, string> };
    expect(afterRedeclare.retainedAppEnv).toBeUndefined();

    // The operator reopens it on 3.0.0, rolls back again, and upgrades: their newest choice wins.
    await setMode(sys, dep.deploymentId, 'direct');
    await rollback(sys, dep.deploymentId, preRelease);
    await upgrade(sys, dep.deploymentId, '3.1.0');
    expect(await activeValue(sys, dep.deploymentId, KEY)).toBe('direct');
  });

  test('the remembered value survives a server restart (rehydrated from disk)', async () => {
    const sys = makeSystem();
    const dep = await install(sys, '1.0.0');
    const preRelease = dep.releaseId;
    await upgrade(sys, dep.deploymentId, '2.0.0');
    await setMode(sys, dep.deploymentId, 'gateway-only');
    await rollback(sys, dep.deploymentId, preRelease);

    const restarted = makeSystem();
    await restarted.deployments.getDeployment(dep.deploymentId);
    await upgrade(restarted, dep.deploymentId, '3.0.0');
    expect(await activeValue(restarted, dep.deploymentId, KEY)).toBe('gateway-only');
  });
});
