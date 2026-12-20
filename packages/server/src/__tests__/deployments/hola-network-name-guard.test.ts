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

interface AppDef {
  ingress: string;
  compose: string;
}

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
  // Internal sibling `omnigraph`, but on a network Hola does not rename (named by the package).
  'pkg-unrenamed-network': {
    ingress: 'web',
    compose: [
      'services:',
      '  web:',
      '    image: nginx:1.27',
      '    networks: [custom]',
      '  omnigraph:',
      '    image: nginx:1.27',
      '    networks: [custom]',
      'networks:',
      '  custom:',
      '    name: fixed-by-the-package',
      '',
    ].join('\n'),
  },
  // MCP aggregation names (spec 002, D02-8): the gateway and its auth adapter.
  'uses-mcp-gateway-name': { ingress: 'web', compose: compose('web', 'hola-mcp-gateway') },
  'uses-mcp-gateway-alias': {
    ingress: 'web',
    compose: `${compose('web')}    networks:\n      default:\n        aliases: ["Hola-MCP-Gateway."]\n`,
  },
  'uses-generic-platform-name': { ingress: 'web', compose: compose('web', 'server') },
  // A sibling whose `hostname` is a platform name: Docker registers it as a DNS name.
  'uses-platform-hostname': { ingress: 'web', compose: `${compose('web', 'side')}    hostname: authentik-server\n` },
  // A dotted alias, refused by the DNS-name rules even with no collision.
  'uses-dotted-alias': {
    ingress: 'web',
    compose: `${compose('web')}    networks:\n      default:\n        aliases: [auth.example.test]\n`,
  },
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
      storage,
      jobs,
      docker,
      drafts,
      routing,
      logging,
      new NoneProvisionerService(),
    );
    return { storage, jobs, drafts, deployments, docker, logging };
  }

  async function install(sys: ReturnType<typeof makeSystem>, appId: string) {
    const { draftId } = await sys.drafts.createDraft({ appId, version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: APPS[appId].compose });
    await sys.drafts.finalizeDraft(draftId);
    const created = await sys.deployments.createFromDraft({ draftId, name: appId });
    await waitForJob(sys.jobs, created.jobId);
    return created;
  }

  /** The deployment still has its pre-rename network (it has not been `up`ed since the upgrade). */
  function onLegacyNetwork(sys: ReturnType<typeof makeSystem>, deploymentId: string, service = 'web'): void {
    sys.docker.existingNetworks.set(`hola-${deploymentId}_default`, [holder(deploymentId, service)]);
  }
  const holder = (
    deploymentId: string,
    service: string,
    over: Partial<{ project: string; name: string; state: string }> = {},
  ) => ({
    id: `${service}-id`,
    name: over.name ?? `hola-${deploymentId}-${service}-1`,
    project: over.project ?? `hola-${deploymentId}`,
    service,
    state: over.state ?? 'running',
  });
  const logLines = (sys: ReturnType<typeof makeSystem>, deploymentId: string) =>
    sys.logging.recentLogs({ kind: 'deployment', id: deploymentId }, 200).map((l) => l.message);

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

  test("a package whose internal sibling is named like an installed app's ingress installs: its own networks sort before hola, so it is a warning", async () => {
    const sys = makeSystem();
    await install(sys, 'catalog-graph');
    expect((await install(sys, 'pkg-uses-omnigraph')).deploymentId).toBeTruthy();
  });

  test('...and is refused, naming both, when the package keeps a network Hola does not rename', async () => {
    const sys = makeSystem();
    const catalog = await install(sys, 'catalog-graph');
    // `omnigraph` is the package's internal sibling AND its service is on a package-named network.
    {
      const err = await refusal(sys, 'pkg-unrenamed-network');
      const details = err.details as {
        code?: string;
        collisions?: Array<{ name: string; kind: string; with: { id?: string } }>;
      };
      expect(details.code).toBe('HOLA_NETWORK_NAME_COLLISION');
      expect(details.collisions?.[0]).toMatchObject({
        name: 'omnigraph',
        kind: 'internal-shadowed',
        with: { id: catalog.deploymentId },
      });
      expect(err.message).toContain("'omnigraph'");
      expect(err.message).toContain(catalog.deploymentId);
    }
  });

  test("a new ingress named like an installed app's internal sibling is refused while that app is still on its legacy network", async () => {
    const sys = makeSystem();
    const pkg = await install(sys, 'pkg-uses-omnigraph');
    onLegacyNetwork(sys, pkg.deploymentId);
    const err = await refusal(sys, 'pkg-ingress-omnigraph');
    const details = err.details as { collisions?: Array<{ name: string; kind: string; with: { id?: string } }> };
    expect(details.collisions?.[0]).toMatchObject({
      name: 'omnigraph',
      kind: 'shadows-internal',
      with: { id: pkg.deploymentId },
    });
  });

  test('...and installs once that app has moved to the renamed networks', async () => {
    const sys = makeSystem();
    await install(sys, 'pkg-uses-omnigraph');
    expect((await install(sys, 'pkg-ingress-omnigraph')).deploymentId).toBeTruthy();
  });

  test('names are compared case-insensitively', async () => {
    const sys = makeSystem();
    const pkg = await install(sys, 'pkg-uses-omnigraph-cased');
    onLegacyNetwork(sys, pkg.deploymentId);
    const err = await refusal(sys, 'pkg-ingress-omnigraph');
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
    const pkg = await install(sys, 'pkg-uses-omnigraph');
    onLegacyNetwork(sys, pkg.deploymentId);
    await refusal(sys, 'pkg-ingress-omnigraph');
    await sys.deployments.deleteDeployment(pkg.deploymentId);
    expect((await install(sys, 'pkg-ingress-omnigraph')).deploymentId).toBeTruthy();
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

  test.each(['uses-mcp-gateway-name', 'uses-mcp-gateway-alias'])(
    'install refuses an app naming itself the MCP gateway (%s)',
    async (appId) => {
      const err = await refusal(makeSystem(), appId);
      expect(err.message.toLowerCase()).toContain('hola-mcp-gateway');
    },
  );

  test('an app whose service hostname is a platform name is refused', async () => {
    const err = await refusal(makeSystem(), 'uses-platform-hostname');
    expect(err.message).toContain('authentik-server');
    expect((err.details as { collisions?: Array<{ with: { type: string } }> }).collisions?.[0].with.type).toBe(
      'platform',
    );
  });

  test('an app with a dotted alias is refused at install even when the draft was not validated', async () => {
    const err = await refusal(makeSystem(), 'uses-dotted-alias');
    expect(err.details as { code?: string; issues?: Array<{ code: string }> }).toMatchObject({
      code: 'HOLA_NETWORK_NAME_COLLISION',
    });
    expect((err.details as { issues?: Array<{ code: string }> }).issues?.[0].code).toBe('DNS_NAME_NOT_ALLOWED');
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

  test("a start names the app's networks ahead of hola (#622)", async () => {
    const sys = makeSystem();
    const app = await install(sys, 'plain-a');
    const runtime = await Bun.file(
      join(dataRoot, 'deployments', app.deploymentId, 'runtime', 'docker-compose.yml'),
    ).text();
    expect(runtime).toContain(`name: app-${app.deploymentId}`);
    // A fresh install has no old network: a plain `up`, nothing removed.
    expect(sys.docker.composeUpCalls.at(-1)?.forceRecreate).toBeFalsy();
    expect(sys.docker.removalCalls.filter((c) => c.kind === 'network')).toEqual([]);
  });

  const restartOf = async (sys: ReturnType<typeof makeSystem>, id: string) =>
    waitForJob(sys.jobs, (await sys.deployments.executeAction(id, { action: 'restart' })).jobId);

  test('the first up after the upgrade recreates every container once, then removes the old network (idempotent)', async () => {
    const sys = makeSystem();
    const app = await install(sys, 'plain-a');
    const legacy = `hola-${app.deploymentId}_default`;
    onLegacyNetwork(sys, app.deploymentId, 'app');

    expect((await restartOf(sys, app.deploymentId))?.status).toBe('completed');
    expect(sys.docker.composeUpCalls.at(-1)?.forceRecreate).toBe(true);
    expect(sys.docker.removalCalls).toContainEqual({ kind: 'network', name: legacy });
    expect(logLines(sys, app.deploymentId).some((m) => m.includes('Moving this app to renamed networks'))).toBe(true);

    expect((await restartOf(sys, app.deploymentId))?.status).toBe('completed');
    expect(sys.docker.composeUpCalls.at(-1)?.forceRecreate).toBeFalsy();
  });

  test('the renamed network is created, with the compose definition and its Compose labels, before the up that moves the app (#741)', async () => {
    const sys = makeSystem();
    const app = await install(sys, 'plain-a');
    const project = `hola-${app.deploymentId}`;
    const renamed = `app-${app.deploymentId}`;
    onLegacyNetwork(sys, app.deploymentId, 'app');
    sys.docker.composeConfig = async () => ({
      success: true,
      output: '',
      config: {
        services: { app: { networks: { default: null } } },
        networks: { default: { name: renamed, internal: true, ipam: {} } },
      },
    });
    let existedAtUp: boolean | undefined;
    const up = sys.docker.composeUp.bind(sys.docker);
    sys.docker.composeUp = async (...args: Parameters<typeof up>) => {
      existedAtUp = sys.docker.existingNetworks.has(renamed);
      return up(...args);
    };

    expect((await restartOf(sys, app.deploymentId))?.status).toBe('completed');
    expect(existedAtUp).toBe(true);
    expect(sys.docker.createdNetworks).toEqual([
      {
        name: renamed,
        spec: {
          internal: true,
          labels: { 'com.docker.compose.project': project, 'com.docker.compose.network': 'default' },
        },
      },
    ]);
    expect(sys.docker.composeUpCalls.at(-1)?.forceRecreate).toBe(true);
    expect(logLines(sys, app.deploymentId).some((m) => m.includes(`Created the renamed networks ${renamed}`))).toBe(
      true,
    );
  });

  test('a renamed network Hola cannot reproduce exactly is left to Compose and named in the job log (#741)', async () => {
    const sys = makeSystem();
    const app = await install(sys, 'plain-a');
    onLegacyNetwork(sys, app.deploymentId, 'app');
    sys.docker.composeConfig = async () => ({
      success: true,
      output: '',
      config: {
        services: { app: { networks: { default: null } } },
        networks: { default: { name: `app-${app.deploymentId}`, ipam: { config: [{ gateway: '10.9.0.1' }] } } },
      },
    });
    expect((await restartOf(sys, app.deploymentId))?.status).toBe('completed');
    expect(sys.docker.createdNetworks).toEqual([]);
    expect(
      logLines(sys, app.deploymentId).some(
        (m) => m.includes('Did not create the renamed network') && m.includes('ipam config'),
      ),
    ).toBe(true);
  });

  test('an orphan or foreign container holding the old network keeps it, is named in the job log, and never forces a recreate', async () => {
    const sys = makeSystem();
    const app = await install(sys, 'plain-a');
    const legacy = `hola-${app.deploymentId}_default`;
    sys.docker.existingNetworks.set(legacy, [
      holder(app.deploymentId, 'removed-service', { state: 'exited' }), // project container of a service the release no longer has
      { id: 'f1', name: 'someone-elses', project: '', service: '', state: 'running' },
    ]);
    for (let i = 0; i < 3; i++) {
      expect((await restartOf(sys, app.deploymentId))?.status).toBe('completed');
      expect(sys.docker.composeUpCalls.at(-1)?.forceRecreate).toBeFalsy(); // not 3 of 3 forced
    }
    expect(sys.docker.removalCalls).not.toContainEqual({ kind: 'network', name: legacy });
    const line = logLines(sys, app.deploymentId).find((m) => m.includes('was kept'));
    expect(line).toContain(`hola-${app.deploymentId}-removed-service-1`);
    expect(line).toContain('someone-elses');
    expect(line).toContain('docker rm');
    // Cleared by the operator: the next restart removes it, still without forcing.
    sys.docker.existingNetworks.set(legacy, []);
    await restartOf(sys, app.deploymentId);
    expect(sys.docker.removalCalls).toContainEqual({ kind: 'network', name: legacy });
  });

  test('a current service still on the old network forces the recreate even beside an orphan; the orphan keeps the network', async () => {
    const sys = makeSystem();
    const app = await install(sys, 'plain-a');
    const legacy = `hola-${app.deploymentId}_default`;
    sys.docker.existingNetworks.set(legacy, [
      holder(app.deploymentId, 'app'),
      holder(app.deploymentId, 'gone', { state: 'exited', name: 'the-orphan' }),
    ]);
    await restartOf(sys, app.deploymentId);
    expect(sys.docker.composeUpCalls.at(-1)?.forceRecreate).toBe(true);
    expect(sys.docker.removalCalls).not.toContainEqual({ kind: 'network', name: legacy });
    expect(logLines(sys, app.deploymentId).find((m) => m.includes('was kept'))).toContain('the-orphan');
    await restartOf(sys, app.deploymentId);
    expect(sys.docker.composeUpCalls.at(-1)?.forceRecreate).toBeFalsy(); // recreated once, not forever
  });

  test('when Docker cannot be asked the state is unknown: recreate to be safe, remove nothing', async () => {
    const sys = makeSystem();
    const app = await install(sys, 'plain-a');
    sys.docker.existingNetworks.set(`hola-${app.deploymentId}_default`, []);
    sys.docker.failNetworkChecks = true;
    expect((await restartOf(sys, app.deploymentId))?.status).toBe('completed');
    expect(sys.docker.composeUpCalls.at(-1)?.forceRecreate).toBe(true);
    expect(sys.docker.removalCalls.filter((c) => c.kind === 'network')).toEqual([]);
    expect(logLines(sys, app.deploymentId).some((m) => m.includes('Could not tell'))).toBe(true);
  });

  // A promote or rollback changes which compose runs on an installed app, and
  // under `enforce` the platform containers attached to its network resolve
  // its names there: a platform or routing name is refused before anything
  // moves, in both isolation modes.
  describe('promote and rollback refuse a DNS name that collides with a platform or routing name', () => {
    const withHostname = (hostname: string) =>
      `services:\n  app:\n    image: nginx:1.27\n  side:\n    image: nginx:1.27\n    hostname: ${hostname}\n`;

    async function finalized(
      sys: ReturnType<typeof makeSystem>,
      appId: string,
      composeYaml: string,
      version = '2.0.0',
    ) {
      const { draftId } = await sys.drafts.createDraft({ appId, version });
      await sys.drafts.updateDraft(draftId, { composeOverride: composeYaml });
      await sys.drafts.finalizeDraft(draftId);
      return draftId;
    }

    async function refusedConflict(fn: () => Promise<unknown>) {
      let caught: unknown;
      try {
        await fn();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ConflictError);
      expect((caught as InstanceType<typeof ConflictError>).details).toMatchObject({
        code: 'HOLA_NETWORK_NAME_COLLISION',
      });
      return caught as InstanceType<typeof ConflictError>;
    }

    /** The release pointer as persisted on the deployment record. */
    const currentRelease = async (deploymentId: string) =>
      (
        JSON.parse(await Bun.file(join(dataRoot, 'deployments', deploymentId, 'metadata.json')).text()) as {
          currentReleaseId?: string;
        }
      ).currentReleaseId;

    const modes = [undefined, 'legacy'] as const;
    for (const mode of modes) {
      describe(`isolation ${mode ?? 'enforce (default)'}`, () => {
        const saved = process.env.HOLA_APP_NETWORK_ISOLATION;
        beforeEach(() => {
          if (mode) process.env.HOLA_APP_NETWORK_ISOLATION = mode;
          else delete process.env.HOLA_APP_NETWORK_ISOLATION;
        });
        afterEach(() => {
          if (saved === undefined) delete process.env.HOLA_APP_NETWORK_ISOLATION;
          else process.env.HOLA_APP_NETWORK_ISOLATION = saved;
        });

        test.each([
          'authentik-server',
          'hola-web',
          'hola-api',
          'authentik-postgres',
          'hola-mcp-gateway',
          'hola-mcp-auth',
        ])('a promote to a release whose service has hostname %s is refused, nothing staged', async (name) => {
          const sys = makeSystem();
          const app = await install(sys, 'plain-a');
          const before = await sys.deployments.getReleases(app.deploymentId);
          const draftId = await finalized(sys, 'plain-a', withHostname(name));
          const err = await refusedConflict(() => sys.deployments.promote(app.deploymentId, { draftId }));
          expect(err.message).toContain(name);
          expect((await sys.deployments.getReleases(app.deploymentId)).length).toBe(before.length);
          expect(await currentRelease(app.deploymentId)).toBe(app.releaseId);
        });

        test("a promote to a release whose hostname is another deployment's id is refused", async () => {
          const sys = makeSystem();
          const victim = await install(sys, 'plain-b');
          const app = await install(sys, 'plain-a');
          const draftId = await finalized(sys, 'plain-a', withHostname(victim.deploymentId));
          const err = await refusedConflict(() => sys.deployments.promote(app.deploymentId, { draftId }));
          expect(
            (err.details as { collisions?: Array<{ kind: string; with: { id?: string } }> }).collisions?.[0],
          ).toMatchObject({
            kind: 'deployment-id',
            with: { id: victim.deploymentId },
          });
        });

        test('a dotted service key naming a qualified platform name is refused on promote', async () => {
          const sys = makeSystem();
          const app = await install(sys, 'plain-a');
          const draftId = await finalized(
            sys,
            'plain-a',
            'services:\n  app:\n    image: nginx:1.27\n  Authentik-Server.hola:\n    image: nginx:1.27\n',
          );
          await refusedConflict(() => sys.deployments.promote(app.deploymentId, { draftId }));
        });

        test('a promote whose hostname only restates the service name proceeds', async () => {
          const sys = makeSystem();
          const app = await install(sys, 'plain-a');
          const draftId = await finalized(sys, 'plain-a', withHostname('Side'));
          const promoted = await sys.deployments.promote(app.deploymentId, { draftId });
          expect(promoted.releaseId).toBeTruthy();
          await waitForJob(sys.jobs, promoted.jobId);
        });

        test('a rollback to a release holding a platform hostname is refused before the pointer moves', async () => {
          const sys = makeSystem();
          const app = await install(sys, 'plain-a');
          const promoted = await sys.deployments.promote(app.deploymentId, {
            draftId: await finalized(sys, 'plain-a', APPS['plain-a'].compose),
          });
          await waitForJob(sys.jobs, promoted.jobId);
          // A release staged before this rule existed.
          await writeFile(
            join(dataRoot, 'deployments', app.deploymentId, 'releases', app.releaseId, 'compose-override.yml'),
            withHostname('authentik-server'),
          );
          await refusedConflict(() =>
            sys.deployments.rollback(app.deploymentId, { targetReleaseId: app.releaseId, imageOnly: true }),
          );
          expect(await currentRelease(app.deploymentId)).toBe(promoted.releaseId);
        });

        test('a rollback to a release naming itself the MCP gateway is refused before the pointer moves', async () => {
          const sys = makeSystem();
          const app = await install(sys, 'plain-a');
          const promoted = await sys.deployments.promote(app.deploymentId, {
            draftId: await finalized(sys, 'plain-a', APPS['plain-a'].compose),
          });
          await waitForJob(sys.jobs, promoted.jobId);
          await writeFile(
            join(dataRoot, 'deployments', app.deploymentId, 'releases', app.releaseId, 'compose-override.yml'),
            withHostname('Hola-MCP-Gateway'),
          );
          await refusedConflict(() =>
            sys.deployments.rollback(app.deploymentId, { targetReleaseId: app.releaseId, imageOnly: true }),
          );
          expect(await currentRelease(app.deploymentId)).toBe(promoted.releaseId);
        });

        test("a rollback to a release holding another deployment's id is refused", async () => {
          const sys = makeSystem();
          const victim = await install(sys, 'plain-b');
          const app = await install(sys, 'plain-a');
          const promoted = await sys.deployments.promote(app.deploymentId, {
            draftId: await finalized(sys, 'plain-a', APPS['plain-a'].compose),
          });
          await waitForJob(sys.jobs, promoted.jobId);
          const victimAlias = `services:\n  app:\n    image: nginx:1.27\n    networks:\n      default:\n        aliases: [${victim.deploymentId.toUpperCase()}]\n`;
          await writeFile(
            join(dataRoot, 'deployments', app.deploymentId, 'releases', app.releaseId, 'compose-override.yml'),
            victimAlias,
          );
          await refusedConflict(() =>
            sys.deployments.rollback(app.deploymentId, { targetReleaseId: app.releaseId, imageOnly: true }),
          );
          expect(await currentRelease(app.deploymentId)).toBe(promoted.releaseId);
        });

        test.each([
          [
            'an interpolated alias',
            'services:\n  app:\n    image: nginx:1.27\n    networks:\n      default:\n        aliases: ["${A:-authentik-server}"]\n',
            'DNS_NAME_NOT_ALLOWED',
          ],
          [
            'a non-ASCII alias Docker folds into a platform name',
            'services:\n  app:\n    image: nginx:1.27\n    networks:\n      default:\n        aliases: ["authent\u0130k-server"]\n',
            'platform',
          ],
          [
            'a top-level include',
            'include:\n  - path: ./other.yml\nservices:\n  app:\n    image: nginx:1.27\n',
            'INCLUDE_NOT_ALLOWED',
          ],
        ])(
          'a rollback to a release holding %s is refused before the pointer moves',
          async (_what, composeYaml, code) => {
            const sys = makeSystem();
            const app = await install(sys, 'plain-a');
            const promoted = await sys.deployments.promote(app.deploymentId, {
              draftId: await finalized(sys, 'plain-a', APPS['plain-a'].compose),
            });
            await waitForJob(sys.jobs, promoted.jobId);
            await writeFile(
              join(dataRoot, 'deployments', app.deploymentId, 'releases', app.releaseId, 'compose-override.yml'),
              composeYaml,
            );
            const err = await refusedConflict(() =>
              sys.deployments.rollback(app.deploymentId, { targetReleaseId: app.releaseId, imageOnly: true }),
            );
            const details = err.details as {
              issues?: Array<{ code: string }>;
              collisions?: Array<{ with: { type: string } }>;
            };
            // A name that folds into a platform name is a platform collision;
            // the others are the validator's DNS-name refusals.
            if (code === 'platform') expect(details.collisions?.[0].with.type).toBe('platform');
            else expect(details.issues?.map((i) => i.code)).toContain(code);
            expect(await currentRelease(app.deploymentId)).toBe(promoted.releaseId);
          },
        );

        test('a rollback to a clean release proceeds', async () => {
          const sys = makeSystem();
          const app = await install(sys, 'plain-a');
          const promoted = await sys.deployments.promote(app.deploymentId, {
            draftId: await finalized(sys, 'plain-a', APPS['plain-a'].compose),
          });
          await waitForJob(sys.jobs, promoted.jobId);
          const back = await sys.deployments.rollback(app.deploymentId, {
            targetReleaseId: app.releaseId,
            imageOnly: true,
          });
          expect(back.targetReleaseId).toBe(app.releaseId);
          await waitForJob(sys.jobs, back.jobId);
        });
      });
    }
  });
});
