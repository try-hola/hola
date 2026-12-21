/**
 * Boot-time queued work waits for SSO (#774).
 *
 * An upgrade restarts Authentik next to the server, and the new server queues a
 * restart per running app at boot (the network-isolation migration). Those
 * restarts used to run straight into the restarting Authentik, fail their first
 * provisioning call and leave every SSO app in `error` while its old containers
 * kept running. Lifecycle jobs that provision SSO now wait (bounded) for
 * Authentik to answer; past the bound a re-apply restart stays queued and says
 * why, and an operator's action fails naming Authentik and the setting.
 *
 * Runs the real deployment, job and Authentik provisioner services against a
 * fake Authentik on an injected clock: no real sleeps.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { RealDeploymentService } from '../../services/core/deployment';
import {
  NoneProvisionerService,
  RealAuthentikProvisionerService,
  type ProvisionerService,
} from '../../services/core/provisioner';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService } from '../../services/core/docker';
import type { AuthConfig } from '../../config/auth';
import type { AppAuthConfig } from '@hola/shared';
import { FakeAuthentik } from '../helpers/fake-authentik';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const COMPOSE = 'services:\n  web:\n    image: nginx:1.27\n';
const FORWARD_AUTH: AppAuthConfig = { mode: 'forward-auth' };
const NATIVE_OIDC: AppAuthConfig = {
  mode: 'native-oidc',
  oidc: { redirectPath: '/oauth/callback', scopes: ['openid'] },
};

const AUTH_CONFIG: AuthConfig = {
  mode: 'authentik',
  authentikUrl: 'http://authentik-server:9000',
  authentikPublicUrl: 'https://auth.example.com',
  authentikApiToken: 'test-token',
  fetchTimeoutMs: 1000,
  readyTimeoutMs: 300_000,
  ldapHost: 'authentik-ldap',
  ldapPort: '3389',
  ldapBaseDn: 'dc=hola,dc=internal',
};

function makeCatalog(auth?: AppAuthConfig): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'App', icon: '📦' }),
    getVersionDetail: async () => ({
      defaultEnv: [],
      defaults: { ports: [], volumes: [] },
      ingressService: 'web',
      auth,
    }),
  } as unknown as CatalogArg;
}
const validation = {
  validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
  preflightCheck: async () => ({ ok: true, checks: [] }),
} as unknown as ValidationArg;

async function waitForJob(
  jobs: RealJobService,
  id: string,
  until: string[] = ['completed', 'failed'],
  timeoutMs = 5000,
) {
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (!job) throw new Error(`job ${id} not found`);
    if (until.includes(job.status)) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`job ${id} did not reach ${until.join('/')}: ${job.status}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('lifecycle work waits for SSO (#774)', () => {
  let dataRoot: string;
  let clock: number;
  let fake: FakeAuthentik;
  const prevInterval = process.env.HOLA_PLATFORM_ATTACH_INTERVAL_MS;
  const prevMode = process.env.HOLA_APP_NETWORK_ISOLATION;
  const systems: RealDeploymentService[] = [];

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-sso-gate-'));
    delete process.env.HOLA_APP_NETWORK_ISOLATION;
    process.env.HOLA_PLATFORM_ATTACH_INTERVAL_MS = '0';
    clock = 0;
    fake = new FakeAuthentik(() => clock);
    fake.install();
  });

  afterEach(async () => {
    fake.restore();
    for (const s of systems.splice(0)) s.stopPlatformAttachments();
    await rm(dataRoot, { recursive: true, force: true });
    if (prevInterval === undefined) delete process.env.HOLA_PLATFORM_ATTACH_INTERVAL_MS;
    else process.env.HOLA_PLATFORM_ATTACH_INTERVAL_MS = prevInterval;
    if (prevMode === undefined) delete process.env.HOLA_APP_NETWORK_ISOLATION;
    else process.env.HOLA_APP_NETWORK_ISOLATION = prevMode;
  });

  function authentik(config: Partial<AuthConfig> = {}) {
    return new RealAuthentikProvisionerService(
      { ...AUTH_CONFIG, ...config },
      {
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
        random: () => 0,
      },
    );
  }

  function makeSystem(
    opts: { auth?: AppAuthConfig; provisioner?: ProvisionerService; docker?: MockDockerService } = {},
  ) {
    const docker = opts.docker ?? new MockDockerService();
    for (const c of ['traefik', 'hola-server', 'authentik-ldap', 'authentik-server']) {
      if (!docker.containerAttachments.has(c)) docker.containerAttachments.set(c, new Set(['hola']));
    }
    const storage = new RealStorageService({ holaDir: dataRoot });
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(new RealDatabaseService(storage), logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    const drafts = new RealDraftService(storage, makeCatalog(opts.auth), validation);
    const deployments = new RealDeploymentService(
      storage,
      jobs,
      docker,
      drafts,
      routing,
      logging,
      opts.provisioner ?? authentik(),
    );
    systems.push(deployments);
    return { storage, jobs, drafts, deployments, docker, logging };
  }

  async function install(sys: ReturnType<typeof makeSystem>, appId: string) {
    const { draftId } = await sys.drafts.createDraft({ appId, version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: COMPOSE });
    await sys.drafts.finalizeDraft(draftId);
    const created = await sys.deployments.createFromDraft({ draftId, name: appId });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
    installJobs.add(created.jobId!);
    return created.deploymentId;
  }
  const installJobs = new Set<string>();

  /** A host on the previous release: every app still has its ingress container on `hola`. */
  function upgradedDocker(ids: string[]) {
    const docker = new MockDockerService();
    docker.existingNetworks.set(
      'hola',
      ids.map((id, i) => ({
        id: `c${i}`,
        name: `hola-${id}-web-1`,
        project: `hola-${id}`,
        service: 'web',
        state: 'running',
      })),
    );
    return docker;
  }

  async function migrationJob(sys: ReturnType<typeof makeSystem>, id: string) {
    const jobs = await sys.jobs.listJobs({ deploymentId: id });
    expect(jobs.length).toBe(2); // the install's own + the boot-time migration restart
    return jobs.find((j) => !installJobs.has(j.id))!;
  }

  function deploymentLog(sys: ReturnType<typeof makeSystem>, id: string): string[] {
    return sys.logging.recentLogs({ kind: 'deployment', id }).map((l) => l.message);
  }

  test('Authentik unavailable for the first 45 s after boot: the isolation restarts wait, then succeed; none ends in error', async () => {
    const first = makeSystem({ auth: FORWARD_AUTH });
    const ids = [await install(first, 'alpha'), await install(first, 'bravo'), await install(first, 'charlie')];

    // The upgrade: the server boots while `hola update` is still restarting Authentik.
    fake.downUntil = clock + 45_000;
    const bootAt = clock;
    fake.calls.length = 0;
    const docker = upgradedDocker(ids);
    const second = makeSystem({ auth: FORWARD_AUTH, docker });
    await second.deployments.listDeployments({});
    await second.deployments.networkIsolationStarted();

    let waited = 0;
    for (const id of ids) {
      const job = await migrationJob(second, id);
      expect((await waitForJob(second.jobs, job.id)).status).toBe('completed');
      const detail = await second.deployments.getDeployment(id);
      expect(detail.status).toBe('running');
      expect(detail.waitingOn).toBeUndefined();
      const log = deploymentLog(second, id);
      if (log.some((m) => m.startsWith('Waiting for SSO (Authentik) to answer before the restart runs'))) waited++;
      expect(log.some((m) => m.includes("Deployment action 'restart' failed"))).toBe(false);
    }
    // The ones dispatched while Authentik was down said so (the rest ran after it answered).
    expect(waited).toBeGreaterThan(0);
    // No provisioning call reached Authentik before it answered, and every app was restarted.
    const api = fake.apiCalls();
    expect(api.length).toBeGreaterThan(0);
    expect(api.every((c) => c.at >= bootAt + 45_000)).toBe(true);
    expect(
      docker.composeCalls
        .filter((c) => c.command === 'up')
        .map((c) => c.projectName)
        .sort(),
    ).toEqual(ids.map((id) => `hola-${id}`).sort());
  });

  test('Authentik still down past the bound: the isolation restart stays queued, the record says why, and it runs once SSO answers', async () => {
    const first = makeSystem({ auth: FORWARD_AUTH });
    const id = await install(first, 'alpha');

    fake.downUntil = Infinity;
    fake.calls.length = 0;
    const docker = upgradedDocker([id]);
    const second = makeSystem({ auth: FORWARD_AUTH, docker, provisioner: authentik({ readyTimeoutMs: 60_000 }) });
    const deferred: Array<{ fn: () => void; ms: number }> = [];
    second.jobs.deferScheduler = (fn, ms) => {
      deferred.push({ fn, ms });
      return setTimeout(() => undefined, 0);
    };
    await second.deployments.listDeployments({});
    await second.deployments.networkIsolationStarted();
    const job = await migrationJob(second, id);

    // Deferred: queued again, not failed, and nothing was touched.
    for (let i = 0; i < 400 && deferred.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(deferred.length).toBe(1);
    expect(deferred[0].ms).toBe(60_000);
    expect((await second.jobs.getJob(job.id))!.status).toBe('queued');
    let detail = await second.deployments.getDeployment(id);
    expect(detail.status).not.toBe('error');
    expect(detail.waitingOn?.dependency).toBe('sso');
    expect(detail.waitingOn?.message).toContain('stays queued until SSO (Authentik) answers');
    expect(detail.waitingOn?.message).toContain('HOLA_AUTHENTIK_READY_TIMEOUT_MS');
    expect((await second.deployments.listDeployments({})).items.find((d) => d.id === id)?.waitingOn?.dependency).toBe(
      'sso',
    );
    expect(deploymentLog(second, id).some((m) => m.includes('stays queued until SSO (Authentik) answers'))).toBe(true);
    expect(docker.composeCalls).toEqual([]);
    expect(fake.apiCalls()).toEqual([]);
    // Visible as in-flight work, so a promote/rollback is not decided under it.
    expect(second.jobs.isDeploymentBusy(id)).toBe(true);

    // A later attempt while it is still down probes once and defers again.
    deferred.shift()!.fn();
    for (let i = 0; i < 400 && deferred.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(deferred.length).toBe(1);
    expect((await second.jobs.getJob(job.id))!.status).toBe('queued');
    // A single probe reports no bound of its own ("within 0 s"); the record still says why.
    detail = await second.deployments.getDeployment(id);
    expect(detail.waitingOn?.message).toContain('stays queued until SSO (Authentik) answers');
    expect(detail.waitingOn?.message).toContain('HOLA_AUTHENTIK_READY_TIMEOUT_MS');
    expect(detail.waitingOn?.message).not.toContain('within 0 s');

    // Authentik answers: the next attempt runs the restart.
    fake.downUntil = 0;
    deferred.shift()!.fn();
    expect((await waitForJob(second.jobs, job.id)).status).toBe('completed');
    detail = await second.deployments.getDeployment(id);
    expect(detail.status).toBe('running');
    expect(detail.waitingOn).toBeUndefined();
    expect(docker.composeCalls.map((c) => c.command)).toContain('up');
  });

  test('an operator restart past the bound fails, naming Authentik and the setting, with no container changed', async () => {
    const sys = makeSystem({ auth: FORWARD_AUTH, provisioner: authentik({ readyTimeoutMs: 60_000 }) });
    const id = await install(sys, 'alpha');
    fake.downUntil = Infinity;
    const callsBefore = sys.docker.composeCalls.length;

    const { jobId } = await sys.deployments.executeAction(id, { action: 'restart' });
    const job = await waitForJob(sys.jobs, jobId!);

    expect(job.status).toBe('failed');
    expect(job.error).toContain('SSO (Authentik) did not answer within 60 s (HOLA_AUTHENTIK_READY_TIMEOUT_MS)');
    expect(job.error).toContain('no container was changed');
    expect(sys.docker.composeCalls.length).toBe(callsBefore);
    expect((await sys.deployments.getDeployment(id)).waitingOn).toBeUndefined();
  });

  test('once one wait has run out its bound, later re-apply restarts probe once instead of each holding a slot for the bound', async () => {
    const prevConcurrency = process.env.HOLA_JOBS_CONCURRENCY;
    process.env.HOLA_JOBS_CONCURRENCY = '1';
    try {
      const first = makeSystem({ auth: FORWARD_AUTH });
      const ids = [await install(first, 'alpha'), await install(first, 'bravo'), await install(first, 'charlie')];

      fake.downUntil = Infinity;
      const docker = upgradedDocker(ids);
      const second = makeSystem({ auth: FORWARD_AUTH, docker, provisioner: authentik({ readyTimeoutMs: 60_000 }) });
      const deferred: Array<{ fn: () => void; ms: number }> = [];
      second.jobs.deferScheduler = (fn, ms) => {
        deferred.push({ fn, ms });
        return setTimeout(() => undefined, 0);
      };
      const bootAt = clock;
      await second.deployments.listDeployments({});
      await second.deployments.networkIsolationStarted();

      for (let i = 0; i < 600 && deferred.length < 3; i++) await new Promise((r) => setTimeout(r, 5));
      expect(deferred.length).toBe(3);
      // One slot, three restarts: only the first waits the 60 s bound. Before, each
      // waited it in turn (3 × 60 s) while every other job sat behind them.
      expect(clock - bootAt).toBeLessThan(120_000);
      for (const id of ids) {
        const detail = await second.deployments.getDeployment(id);
        expect(detail.status).not.toBe('error');
        expect(detail.waitingOn?.message).toContain('stays queued until SSO (Authentik) answers');
        expect(detail.waitingOn?.message).not.toContain('within 0 s');
      }
      expect(docker.composeCalls).toEqual([]);

      // Authentik answers: every deferred restart runs.
      fake.downUntil = 0;
      for (const d of deferred.splice(0)) d.fn();
      for (const id of ids) {
        expect((await waitForJob(second.jobs, (await migrationJob(second, id)).id)).status).toBe('completed');
        expect((await second.deployments.getDeployment(id)).waitingOn).toBeUndefined();
      }
    } finally {
      if (prevConcurrency === undefined) delete process.env.HOLA_JOBS_CONCURRENCY;
      else process.env.HOLA_JOBS_CONCURRENCY = prevConcurrency;
    }
  });

  /** An Authentik backend whose next SSO wait is held open until the test releases it. */
  function heldAuthentik(config: Partial<AuthConfig> = {}) {
    const inner = authentik(config);
    let open!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((r) => (open = r));
    const reached = new Promise<void>((r) => (entered = r));
    let armed = false;
    const provisioner = Object.assign(Object.create(inner) as RealAuthentikProvisionerService, {
      waitUntilReady: async (opts?: Parameters<ProvisionerService['waitUntilReady']>[0]) => {
        if (armed) {
          armed = false;
          entered();
          await held;
        }
        return inner.waitUntilReady(opts);
      },
    });
    return { provisioner, arm: () => (armed = true), reached, release: () => open() };
  }

  for (const outcome of ['answers', 'stays down'] as const) {
    test(`an app force-deleted while its job waits for SSO is not brought back (Authentik ${outcome})`, async () => {
      const held = heldAuthentik({ readyTimeoutMs: 60_000 });
      const sys = makeSystem({ auth: FORWARD_AUTH, provisioner: held.provisioner });
      const id = await install(sys, 'alpha');

      fake.downUntil = Infinity;
      held.arm();
      const { jobId } = await sys.deployments.executeAction(id, { action: 'restart' });
      await held.reached;
      await sys.deployments.deleteDeployment(id, { force: true });
      const callsAfterDelete = sys.docker.composeCalls.length;
      if (outcome === 'answers') fake.downUntil = 0;
      held.release();

      await waitForJob(sys.jobs, jobId!, ['completed', 'failed', 'cancelled']);
      // Nothing ran for the removed app, and its record was not written back.
      expect(sys.docker.composeCalls.slice(callsAfterDelete).filter((c) => c.command === 'up')).toEqual([]);
      expect((await sys.deployments.listDeployments({})).items.map((d) => d.id)).not.toContain(id);
      await expect(sys.deployments.getDeployment(id)).rejects.toThrow();
      expect(await sys.storage.fileExists(`deployments/${id}`)).toBe(false);
    });
  }

  test('an app that provisions no SSO never waits, even while Authentik is down', async () => {
    const sys = makeSystem({ auth: undefined });
    const id = await install(sys, 'alpha');
    fake.downUntil = Infinity;
    fake.calls.length = 0;
    const { jobId } = await sys.deployments.executeAction(id, { action: 'restart' });
    expect((await waitForJob(sys.jobs, jobId!)).status).toBe('completed');
    expect(fake.calls).toEqual([]);
  });

  test('HOLA_AUTH_MODE=none boots are unaffected: the isolation restart runs without probing anything', async () => {
    const first = makeSystem({ auth: NATIVE_OIDC, provisioner: new NoneProvisionerService() });
    const id = await install(first, 'alpha');
    fake.downUntil = Infinity; // nothing should ever ask
    fake.calls.length = 0;

    const docker = upgradedDocker([id]);
    const second = makeSystem({ auth: NATIVE_OIDC, docker, provisioner: new NoneProvisionerService() });
    await second.deployments.listDeployments({});
    await second.deployments.networkIsolationStarted();
    const job = await migrationJob(second, id);
    expect((await waitForJob(second.jobs, job.id)).status).toBe('completed');
    expect((await second.deployments.getDeployment(id)).status).toBe('running');
    expect(fake.calls).toEqual([]);
  });
});
