/**
 * A release's `manifest.json` carries the resolved app settings, generated and
 * provider-supplied secrets included, so it is written `0600` like the runtime
 * `.env` (#735). Releases written before that are re-moded when the server
 * loads them.
 *
 * `RealStorageService` over a `mkdtemp` dir: `MockStorageService` keeps
 * content in a Map and only logs the mode, so a mode assertion against it
 * would assert nothing (see `install-markers.test.ts`).
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm, chmod, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { RealDeploymentService } from '../../services/core/deployment';
import { MockProvisionerService } from '../../services/core/provisioner';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService } from '../../services/core/docker';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const APP_ID = 'demoapp';
const COMPOSE = 'services:\n  demoapp:\n    image: demoapp:1.0.0\n';

const catalog = {
  getApp: async (appId: string) => ({ id: appId, name: 'Demo App', icon: '🧪' }),
  getVersionDetail: async () => ({
    defaultEnv: [{ key: 'DB_PASSWORD', value: 'seeded-secret-value', isSecret: true }],
    defaults: { ports: [], volumes: [] },
  }),
} as unknown as CatalogArg;

const validation = {
  validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
  preflightCheck: async () => ({ ok: true, checks: [] }),
} as unknown as ValidationArg;

async function waitForJob(jobs: RealJobService, id: string, timeoutMs = 10_000) {
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (job && (job.status === 'completed' || job.status === 'failed')) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last status: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function modeOf(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}

describe('release manifest.json mode (#735)', () => {
  let dataRoot: string;
  let appsRoot: string;
  let prevAppsBindRoot: string | undefined;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-rm-data-'));
    appsRoot = await mkdtemp(join(tmpdir(), 'hola-rm-apps-'));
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
    const drafts = new RealDraftService(storage, catalog, validation);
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

  async function install() {
    const system = makeSystem();
    const { draftId } = await system.drafts.createDraft({ appId: APP_ID, version: '1.0.0' });
    await system.drafts.updateDraft(draftId, { composeOverride: COMPOSE });
    await system.drafts.finalizeDraft(draftId);
    const created = await system.deployments.createFromDraft({ draftId, name: APP_ID, options: { autoStart: true } });
    await waitForJob(system.jobs, created.jobId!);
    expect(created.releaseId).toBeTruthy();
    const manifestPath = join(
      dataRoot,
      'deployments',
      created.deploymentId,
      'releases',
      created.releaseId!,
      'manifest.json',
    );
    return { ...system, deploymentId: created.deploymentId, manifestPath };
  }

  test('a new release writes manifest.json 0600, and it holds the secret it protects', async () => {
    const { manifestPath } = await install();
    const manifest = JSON.parse(await Bun.file(manifestPath).text()) as {
      appEnv?: Array<{ key: string; value: string }>;
    };
    expect(manifest.appEnv?.find((e) => e.key === 'DB_PASSWORD')?.value).toBe('seeded-secret-value');
    expect(await modeOf(manifestPath)).toBe(0o600);
  });

  test('a settings update rewrites manifest.json 0600 rather than inheriting its mode', async () => {
    const { deployments, jobs, deploymentId, manifestPath } = await install();
    await chmod(manifestPath, 0o644);
    const res = await deployments.updateDeployment(deploymentId, {
      env: [{ key: 'DB_PASSWORD', value: 'rotated-value-123', isSecret: true }],
    });
    if (res.jobId) await waitForJob(jobs, res.jobId);
    expect(await Bun.file(manifestPath).text()).toContain('rotated-value-123');
    expect(await modeOf(manifestPath)).toBe(0o600);
  });

  test('loading an existing install re-modes an older release manifest to 0600', async () => {
    const { deploymentId, manifestPath } = await install();
    await chmod(manifestPath, 0o644);
    // A fresh server over the same data root: the boot path rehydrates it.
    const rebooted = makeSystem();
    await rebooted.deployments.getDeployment(deploymentId);
    expect(await modeOf(manifestPath)).toBe(0o600);
  });
});
