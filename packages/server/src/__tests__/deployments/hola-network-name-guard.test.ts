/**
 * The shared-network name guard (#622), end to end through `createFromDraft`.
 *
 * Two apps whose compose service names collide on the shared `hola` network can
 * answer each other's sibling lookups. A NEW install in either direction is
 * refused before any state is created; an install that is already running is
 * never refused (restart/upgrade only log).
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm, readdir, writeFile } from 'fs/promises';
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
import { ConflictError } from '../../middleware/error-mapping';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

interface AppDef { ingress: string; compose: string }

const compose = (...services: string[]) =>
  ['services:', ...services.flatMap((s) => [`  ${s}:`, '    image: nginx:1.27'])].join('\n') + '\n';

const APPS: Record<string, AppDef> = {
  // Ingress `graph`, internal `omnigraph-db`.
  'catalog-graph': { ingress: 'omnigraph', compose: compose('omnigraph', 'omnigraph-db') },
  // Ingress `web`, internal sibling named like the catalog app's ingress.
  'pkg-uses-omnigraph': { ingress: 'web', compose: compose('web', 'omnigraph') },
  // Ingress `omnigraph`, internal `cache`.
  'pkg-ingress-omnigraph': { ingress: 'omnigraph', compose: compose('omnigraph', 'cache') },
  // Same ingress name `app` as another app, nothing else shared.
  'plain-a': { ingress: 'app', compose: compose('app', 'db') },
  'plain-b': { ingress: 'app', compose: compose('app', 'db') },
  'uses-platform-name': { ingress: 'web', compose: compose('web', 'hola-server') },
  // Same name as the catalog app's ingress, different case: DNS does not care.
  'pkg-uses-omnigraph-cased': { ingress: 'web', compose: compose('web', 'OmniGraph') },
  'uses-generic-platform-name': { ingress: 'web', compose: compose('web', 'server') },
};

function makeCatalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: appId, icon: '📦' }),
    getVersionDetail: async (appId: string) => ({
      defaultEnv: [],
      defaults: { ports: [], volumes: [] },
      ingressService: APPS[appId]?.ingress,
    }),
  } as unknown as CatalogArg;
}

const validation = {
  validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
  preflightCheck: async () => ({ ok: true, checks: [] }),
} as unknown as ValidationArg;

async function waitForJob(jobs: RealJobService, id: string | undefined, timeoutMs = 5000) {
  if (!id) return undefined;
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (job && (job.status === 'completed' || job.status === 'failed')) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('shared-network name guard (#622)', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-name-guard-'));
  });
  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  function makeSystem() {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const database = new RealDatabaseService(storage);
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(database, logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    const drafts = new RealDraftService(storage, makeCatalog(), validation);
    const docker = new MockDockerService();
    const deployments = new RealDeploymentService(
      storage, jobs, docker, drafts, routing, logging, new NoneProvisionerService(),
    );
    return { storage, jobs, drafts, deployments, docker };
  }

  async function install(sys: ReturnType<typeof makeSystem>, appId: string) {
    const { draftId } = await sys.drafts.createDraft({ appId, version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: APPS[appId].compose });
    await sys.drafts.finalizeDraft(draftId);
    const created = await sys.deployments.createFromDraft({ draftId, name: appId });
    await waitForJob(sys.jobs, created.jobId);
    return created;
  }

  async function refusal(sys: ReturnType<typeof makeSystem>, appId: string) {
    const list = async () => (await readdir(join(dataRoot, 'deployments')).catch(() => [] as string[])).sort();
    const before = await list();
    let caught: unknown;
    try {
      await install(sys, appId);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ConflictError);
    // Refused before any state: no new deployment directory.
    expect(await list()).toEqual(before);
    return caught as InstanceType<typeof ConflictError>;
  }

  test('a package whose internal sibling is named like an installed app\'s ingress is refused, naming both', async () => {
    const sys = makeSystem();
    const catalog = await install(sys, 'catalog-graph');
    const err = await refusal(sys, 'pkg-uses-omnigraph');

    const details = err.details as { code?: string; collisions?: Array<{ name: string; kind: string; with: { id?: string } }> };
    expect(details.code).toBe('HOLA_NETWORK_NAME_COLLISION');
    expect(details.collisions?.[0]).toMatchObject({ name: 'omnigraph', kind: 'internal-shadowed', with: { id: catalog.deploymentId } });
    expect(err.message).toContain("'omnigraph'");
    expect(err.message).toContain(catalog.deploymentId);
  });

  test('the reverse order is refused too: a new ingress named like an installed app\'s internal sibling', async () => {
    const sys = makeSystem();
    const pkg = await install(sys, 'pkg-uses-omnigraph');
    const err = await refusal(sys, 'pkg-ingress-omnigraph');

    const details = err.details as { collisions?: Array<{ name: string; kind: string; with: { id?: string } }> };
    expect(details.collisions?.[0]).toMatchObject({ name: 'omnigraph', kind: 'shadows-internal', with: { id: pkg.deploymentId } });
  });

  test('names are compared case-insensitively', async () => {
    const sys = makeSystem();
    await install(sys, 'catalog-graph');
    const err = await refusal(sys, 'pkg-uses-omnigraph-cased');
    expect((err.details as { collisions?: Array<{ name: string }> }).collisions?.[0].name).toBe('omnigraph');
  });

  test("a service named like another deployment's id is refused", async () => {
    const sys = makeSystem();
    const catalog = await install(sys, 'plain-a');
    APPS['named-after-id'] = { ingress: 'web', compose: compose('web', catalog.deploymentId) };
    try {
      const err = await refusal(sys, 'named-after-id');
      expect((err.details as { collisions?: Array<{ kind: string }> }).collisions?.[0].kind).toBe('deployment-id');
    } finally {
      delete APPS['named-after-id'];
    }
  });

  test('once the other app is uninstalled the same install succeeds', async () => {
    const sys = makeSystem();
    const catalog = await install(sys, 'catalog-graph');
    await refusal(sys, 'pkg-uses-omnigraph');
    await sys.deployments.deleteDeployment(catalog.deploymentId);
    expect((await install(sys, 'pkg-uses-omnigraph')).deploymentId).toBeTruthy();
  });

  test('two apps with the same ingress name and no shared internal names both install', async () => {
    const sys = makeSystem();
    await install(sys, 'plain-a');
    expect((await install(sys, 'plain-b')).deploymentId).toBeTruthy();
  });

  test('an app declaring a platform name is refused with no other app installed', async () => {
    const err = await refusal(makeSystem(), 'uses-platform-name');
    expect(err.message).toContain('hola-server');
    expect(err.message).toContain('platform');
  });

  test('an internal service named like a generic platform service (server) installs', async () => {
    const sys = makeSystem();
    expect((await install(sys, 'uses-generic-platform-name')).deploymentId).toBeTruthy();
  });

  test('a collision that already exists never fails a restart of the installed app', async () => {
    const sys = makeSystem();
    const catalog = await install(sys, 'catalog-graph');
    const pkg = await install(sys, 'plain-a');

    // Put a colliding service into the already-installed app's active release
    // (what an upgrade to a release with a new service name would do).
    const path = join(dataRoot, 'deployments', pkg.deploymentId, 'releases', pkg.releaseId, 'compose-override.yml');
    await writeFile(path, compose('app', 'omnigraph'));

    const { jobId } = await sys.deployments.executeAction(pkg.deploymentId, { action: 'restart' });
    const job = await waitForJob(sys.jobs, jobId);
    expect(job?.status).toBe('completed');
    expect(catalog.deploymentId).toBeTruthy();
  });

  test('a start names the app\'s networks ahead of hola and removes the one it used to have (#622)', async () => {
    const sys = makeSystem();
    const app = await install(sys, 'plain-a');
    const runtime = await Bun.file(join(dataRoot, 'deployments', app.deploymentId, 'runtime', 'docker-compose.yml')).text();
    expect(runtime).toContain(`name: app-${app.deploymentId}`);
    // Compose never removes the network an app used before the rename.
    expect(sys.docker.removalCalls).toContainEqual({ kind: 'network', name: `hola-${app.deploymentId}_default` });
  });
});
