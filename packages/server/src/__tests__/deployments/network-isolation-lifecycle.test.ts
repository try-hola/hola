/**
 * App network isolation through the deployment lifecycle (spec 012, ADR 0008).
 *
 * Under `enforce` (the default) a materialized app is never on the shared
 * `hola` network; the platform attaches Traefik to the app's own network after
 * `compose up`, detaches it before `compose down`, and at start-up moves any app
 * still on `hola` with one restart. `legacy` keeps the pre-feature topology.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { parse, stringify } from 'yaml';
import { mkdtemp, rm } from 'fs/promises';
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

const COMPOSE = 'services:\n  web:\n    image: nginx:1.27\n  db:\n    image: postgres:16\n';

const catalog = {
  getApp: async (appId: string) => ({ id: appId, name: 'App', icon: '📦' }),
  getVersionDetail: async () => ({ defaultEnv: [], defaults: { ports: [], volumes: [] }, ingressService: 'web' }),
} as unknown as CatalogArg;
const validation = {
  validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
  preflightCheck: async () => ({ ok: true, checks: [] }),
} as unknown as ValidationArg;

async function waitForJob(jobs: RealJobService, id: string, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (!job) throw new Error(`job ${id} not found`);
    if (job.status === 'completed' || job.status === 'failed') return job;
    if (Date.now() - start > timeoutMs) throw new Error(`job ${id} did not finish: ${job.status}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('network isolation lifecycle', () => {
  let dataRoot: string;
  const prevMode = process.env.HOLA_APP_NETWORK_ISOLATION;
  const prevInterval = process.env.HOLA_PLATFORM_ATTACH_INTERVAL_MS;
  const systems: RealDeploymentService[] = [];

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-isolation-'));
    delete process.env.HOLA_APP_NETWORK_ISOLATION;
    process.env.HOLA_PLATFORM_ATTACH_INTERVAL_MS = '0';
  });

  afterEach(async () => {
    for (const s of systems.splice(0)) s.stopPlatformAttachments();
    await rm(dataRoot, { recursive: true, force: true });
    if (prevMode === undefined) delete process.env.HOLA_APP_NETWORK_ISOLATION;
    else process.env.HOLA_APP_NETWORK_ISOLATION = prevMode;
    if (prevInterval === undefined) delete process.env.HOLA_PLATFORM_ATTACH_INTERVAL_MS;
    else process.env.HOLA_PLATFORM_ATTACH_INTERVAL_MS = prevInterval;
  });

  function makeSystem(docker = new MockDockerService()) {
    for (const c of ['traefik', 'hola-server', 'authentik-ldap', 'authentik-server']) {
      if (!docker.containerAttachments.has(c)) docker.containerAttachments.set(c, new Set(['hola']));
    }
    const storage = new RealStorageService({ holaDir: dataRoot });
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(new RealDatabaseService(storage), logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    const drafts = new RealDraftService(storage, catalog, validation);
    const deployments = new RealDeploymentService(storage, jobs, docker, drafts, routing, logging, new MockProvisionerService());
    systems.push(deployments);
    return { storage, jobs, drafts, deployments, docker };
  }

  async function install(sys: ReturnType<typeof makeSystem>, appId = 'myapp', compose = COMPOSE) {
    const { draftId } = await sys.drafts.createDraft({ appId, version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: compose });
    await sys.drafts.finalizeDraft(draftId);
    const created = await sys.deployments.createFromDraft({ draftId, name: appId });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
    return created.deploymentId;
  }

  test('enforce (default): the app is never declared on hola; the alias is on its own network', async () => {
    const sys = makeSystem();
    const id = await install(sys);
    const raw = await sys.storage.readFileAsString(`deployments/${id}/runtime/docker-compose.yml`);
    const doc = parse(raw) as {
      networks: Record<string, { name?: string; external?: boolean }>;
      services: Record<string, { networks?: Record<string, { aliases?: string[] }> }>;
    };
    expect(doc.networks.hola).toBeUndefined();
    expect(doc.services.web.networks?.hola).toBeUndefined();
    expect(doc.services.web.networks?.default?.aliases).toEqual([id]);
    expect(doc.services.db.networks).toBeUndefined();
    expect(doc.networks.default.name).toBe(`app-${id}`);
    expect(raw).not.toContain('external: true');
    expect(sys.deployments.networkIsolationMode()).toBe('enforce');
    // FR-010: the deployment detail carries the mode.
    expect((await sys.deployments.getDeployment(id)).networkIsolation).toEqual({ mode: 'enforce' });
  });

  test('enforce: Traefik — and only Traefik — is attached to the app network after compose up', async () => {
    const sys = makeSystem();
    const id = await install(sys);
    expect(sys.docker.containerAttachments.get('traefik')!.has(`app-${id}`)).toBe(true);
    for (const c of ['hola-server', 'authentik-ldap', 'authentik-server']) {
      expect(sys.docker.containerAttachments.get(c)!.has(`app-${id}`)).toBe(false);
    }
  });

  test('legacy: the pre-feature shared-network attach, and no platform attachment', async () => {
    process.env.HOLA_APP_NETWORK_ISOLATION = 'legacy';
    const sys = makeSystem();
    const id = await install(sys);
    const doc = parse(await sys.storage.readFileAsString(`deployments/${id}/runtime/docker-compose.yml`)) as {
      networks: Record<string, { external?: boolean }>;
      services: Record<string, { networks?: Record<string, { aliases?: string[] }> }>;
    };
    expect(doc.networks.hola).toEqual({ external: true });
    expect(doc.services.web.networks?.hola?.aliases).toEqual([id]);
    expect(sys.docker.containerAttachments.get('traefik')!.has(`app-${id}`)).toBe(false);
    expect(sys.deployments.networkIsolationMode()).toBe('legacy');
    // FR-010: the deployment detail says isolation is off.
    expect((await sys.deployments.getDeployment(id)).networkIsolation).toEqual({ mode: 'legacy' });
  });

  test('stop detaches Traefik BEFORE compose down, so the network can be removed', async () => {
    const sys = makeSystem();
    const id = await install(sys);
    let attachedAtDown: boolean | undefined;
    const down = sys.docker.composeDown.bind(sys.docker);
    sys.docker.composeDown = async (...args: Parameters<typeof down>) => {
      attachedAtDown = sys.docker.containerAttachments.get('traefik')!.has(`app-${id}`);
      return down(...args);
    };
    const { jobId } = await sys.deployments.executeAction(id, { action: 'stop' });
    expect((await waitForJob(sys.jobs, jobId!)).status).toBe('completed');
    expect(attachedAtDown).toBe(false);
  });

  // Review finding: a pre-012 install could name its default network `hola`;
  // its `down` then detached Traefik, the API and SSO from the platform network.
  test('stopping a pre-012 app whose default network IS hola leaves the platform on hola', async () => {
    const sys = makeSystem();
    const id = await install(sys);
    const path = `deployments/${id}/runtime/docker-compose.yml`;
    const doc = parse(await sys.storage.readFileAsString(path)) as { networks: Record<string, unknown> };
    doc.networks.default = { name: 'hola', external: true };
    await sys.storage.writeFile(path, stringify(doc));
    const { jobId } = await sys.deployments.executeAction(id, { action: 'stop' });
    expect((await waitForJob(sys.jobs, jobId!)).status).toBe('completed');
    for (const c of ['traefik', 'hola-server', 'authentik-ldap', 'authentik-server']) {
      expect(sys.docker.containerAttachments.get(c)!.has('hola')).toBe(true);
    }
    expect(sys.docker.networkAttachCalls.some((c) => c.network === 'hola')).toBe(false);
  });

  // Review finding: the periodic / boot pass targeted stopped apps too, whose
  // network `compose down` removed — a failed attach (and a warning) per pass.
  test('the boot pass does not try to attach the platform to a stopped app', async () => {
    const first = makeSystem();
    const id = await install(first);
    const { jobId } = await first.deployments.executeAction(id, { action: 'stop' });
    expect((await waitForJob(first.jobs, jobId!)).status).toBe('completed');
    const docker = new MockDockerService();
    docker.existingNetworks.set('hola', []);
    const second = makeSystem(docker);
    await second.deployments.listDeployments({});
    await second.deployments.networkIsolationStarted();
    expect(docker.networkAttachCalls.filter((c) => c.op === 'connect')).toEqual([]);
  });

  test('a restart re-attaches a Traefik that lost the attachment', async () => {
    const sys = makeSystem();
    const id = await install(sys);
    sys.docker.containerAttachments.set('traefik', new Set(['hola'])); // Traefik recreated
    const { jobId } = await sys.deployments.executeAction(id, { action: 'restart' });
    expect((await waitForJob(sys.jobs, jobId!)).status).toBe('completed');
    expect(sys.docker.containerAttachments.get('traefik')!.has(`app-${id}`)).toBe(true);
  });

  test('start-up under enforce queues one restart for an app still on hola, and none for a moved app', async () => {
    const first = makeSystem();
    const onHola = await install(first);
    const moved = await install(first, 'otherapp');

    const docker = new MockDockerService();
    docker.existingNetworks.set('hola', [
      { id: 'c1', name: `hola-${onHola}-web-1`, project: `hola-${onHola}`, service: 'web', state: 'running' },
      { id: 'p1', name: 'traefik', project: 'hola', service: 'traefik', state: 'running' },
    ]);
    const second = makeSystem(docker);
    await second.deployments.listDeployments({}); // boot: rehydrate...
    await second.deployments.networkIsolationStarted(); // ...then the isolation pass
    // One job each from the install; the migration adds exactly one restart.
    const jobCount = async (id: string) => (await second.jobs.listJobs({ deploymentId: id })).length;
    expect(await jobCount(onHola)).toBe(2);
    expect(await jobCount(moved)).toBe(1);
    // Boot also attached Traefik to every routed app's own network.
    expect(docker.containerAttachments.get('traefik')!.has(`app-${moved}`)).toBe(true);
  });

  test('a stop accepted while the start-up migration restart waits for the lock wins: the restart starts nothing (#712)', async () => {
    const first = makeSystem();
    const onHola = await install(first);

    const docker = new MockDockerService();
    docker.existingNetworks.set('hola', [
      { id: 'c1', name: `hola-${onHola}-web-1`, project: `hola-${onHola}`, service: 'web', state: 'running' },
    ]);
    const second = makeSystem(docker);
    // Held from before the boot pass, which runs as the records load.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const held = second.jobs.runExclusive(onHola, () => gate);
    await second.deployments.listDeployments({});
    await second.deployments.networkIsolationStarted();
    const migration = (await second.jobs.listJobs({ deploymentId: onHola })).find((j) => j.status === 'queued' || j.status === 'running');
    expect(migration).toBeDefined();
    const stop = await second.deployments.executeAction(onHola, { action: 'stop' });
    release();
    await held;

    expect((await waitForJob(second.jobs, migration!.id)).status).toBe('completed');
    expect((await waitForJob(second.jobs, stop.jobId!)).status).toBe('completed');
    expect(docker.composeCalls.map((c) => c.command)).toEqual(['down']);
    expect((await second.deployments.getDeployment(onHola)).status).toBe('stopped');
    const logging = (second.deployments as unknown as { loggingService: RealLoggingService }).loggingService;
    expect(logging.recentLogs({ kind: 'deployment', id: onHola }).map((l) => l.message)).toContain(
      'The network isolation move was not run: the app was stopped after it was queued. It applies the next time the app starts.',
    );
  });

  // #667: a pre-012 package that joins `hola` through its own compose stays
  // there after any render, so the boot pass found it on `hola` and queued a
  // restart on EVERY boot. Only what a restart actually moves counts.
  test('start-up under enforce does not restart an app the package itself keeps on hola', async () => {
    const OWN_HOLA = 'services:\n  web:\n    image: nginx:1.27\n  db:\n    image: postgres:16\nnetworks:\n  default:\n    name: hola\n    external: true\n';
    const first = makeSystem();
    const id = await install(first, 'myapp', OWN_HOLA);

    for (let boot = 0; boot < 2; boot++) {
      const docker = new MockDockerService();
      docker.existingNetworks.set('hola', [
        { id: 'c1', name: `hola-${id}-web-1`, project: `hola-${id}`, service: 'web', state: 'running' },
        { id: 'c2', name: `hola-${id}-db-1`, project: `hola-${id}`, service: 'db', state: 'running' },
      ]);
      const next = makeSystem(docker);
      await next.deployments.listDeployments({});
      await next.deployments.networkIsolationStarted();
      expect((await next.jobs.listJobs({ deploymentId: id })).length).toBe(1); // the install's own
    }
  });

  test('start-up under enforce restarts once for a service an older render put on hola, not for the package\'s own', async () => {
    const WORKER_ON_HOLA = 'services:\n  web:\n    image: nginx:1.27\n  worker:\n    image: busybox:1.36\n    networks: [hola]\nnetworks:\n  hola:\n    external: true\n';
    const first = makeSystem();
    const id = await install(first, 'myapp', WORKER_ON_HOLA);
    const worker = { id: 'c2', name: `hola-${id}-worker-1`, project: `hola-${id}`, service: 'worker', state: 'running' };

    // Before the restart: the ingress service is on hola too (the old render's attach).
    let docker = new MockDockerService();
    docker.existingNetworks.set('hola', [{ id: 'c1', name: `hola-${id}-web-1`, project: `hola-${id}`, service: 'web', state: 'running' }, worker]);
    let next = makeSystem(docker);
    await next.deployments.listDeployments({});
    await next.deployments.networkIsolationStarted();
    expect((await next.jobs.listJobs({ deploymentId: id })).length).toBe(2);

    // After it: only the package's own service is left there; the next boot queues nothing more.
    docker = new MockDockerService();
    docker.existingNetworks.set('hola', [worker]);
    next = makeSystem(docker);
    await next.deployments.listDeployments({});
    await next.deployments.networkIsolationStarted();
    expect((await next.jobs.listJobs({ deploymentId: id })).length).toBe(2);
  });

  test('start-up with Docker unreachable queues nothing and still boots', async () => {
    const first = makeSystem();
    const id = await install(first);
    const docker = new MockDockerService();
    docker.failNetworkChecks = true;
    const second = makeSystem(docker);
    const list = await second.deployments.listDeployments({});
    await second.deployments.networkIsolationStarted();
    expect(list.items.map((d) => d.id)).toContain(id);
    expect((await second.jobs.listJobs({ deploymentId: id })).length).toBe(1); // the install's own
  });

  test('start-up under legacy queues a restart for a routed app that is NOT on hola (rollback)', async () => {
    const first = makeSystem();
    const id = await install(first);
    process.env.HOLA_APP_NETWORK_ISOLATION = 'legacy';
    const docker = new MockDockerService();
    docker.existingNetworks.set('hola', []);
    docker.containerAttachments.set('traefik', new Set(['hola', `app-${id}`]));
    const second = makeSystem(docker);
    await second.deployments.listDeployments({});
    await second.deployments.networkIsolationStarted();
    expect((await second.jobs.listJobs({ deploymentId: id })).length).toBe(2); // install + migration restart
    // ...and the platform is detached from the app network it no longer reaches the app through.
    expect(docker.containerAttachments.get('traefik')!.has(`app-${id}`)).toBe(false);
  });
});
