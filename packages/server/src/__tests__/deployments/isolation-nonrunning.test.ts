/**
 * Under `enforce`, no app with containers on the shared `hola` network is
 * skipped silently (#848).
 *
 * The boot-time isolation migration used to look only at deployments recorded
 * `running`. An isolation restart that failed on a slow dependency (SSO
 * provisioning timing out against Authentik) left its app in `error` with its
 * old containers still serving on `hola`; the next boots skipped it, and
 * nothing said isolation was not in force for it. Now:
 *  - an app in `error` with a container RUNNING on `hola` is restarted too;
 *  - a failed isolation restart is retried, with a bound, then reported;
 *  - a stopped app is never started, but a container of it running on `hola`
 *    is reported;
 *  - `legacy` is unchanged.
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { RealDeploymentService } from '../../services/core/deployment';
import { MockProvisionerService, type ProvisionInput, type ProvisionResult } from '../../services/core/provisioner';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService, type NetworkContainer } from '../../services/core/docker';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const COMPOSE = 'services:\n  web:\n    image: nginx:1.27\n';
const catalog = {
  getApp: async (appId: string) => ({ id: appId, name: 'App', icon: '📦' }),
  getVersionDetail: async () => ({
    defaultEnv: [],
    defaults: { ports: [], volumes: [] },
    ingressService: 'web',
    auth: { mode: 'forward-auth' },
  }),
} as unknown as CatalogArg;
const validation = {
  validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
  preflightCheck: async () => ({ ok: true, checks: [] }),
} as unknown as ValidationArg;

/** SSO provisioning that times out the way a slow Authentik does, `failures` times, then works. */
class SlowSsoProvisioner extends MockProvisionerService {
  calls = 0;
  constructor(private failures: number) {
    super();
  }
  override async provision(input: ProvisionInput): Promise<ProvisionResult> {
    this.calls++;
    if (this.failures > 0) {
      this.failures--;
      throw new Error('SSO permission assignment timed out after 5000 ms (4 attempts)');
    }
    return super.provision(input);
  }
}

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

describe('isolation of apps that are not running (#848)', () => {
  let dataRoot: string;
  const prevMode = process.env.HOLA_APP_NETWORK_ISOLATION;
  const prevInterval = process.env.HOLA_PLATFORM_ATTACH_INTERVAL_MS;
  const systems: RealDeploymentService[] = [];

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-isolation-848-'));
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

  function makeSystem(opts: { docker?: MockDockerService; provisioner?: MockProvisionerService } = {}) {
    const docker = opts.docker ?? new MockDockerService();
    for (const c of ['traefik', 'hola-server', 'authentik-ldap', 'authentik-server']) {
      if (!docker.containerAttachments.has(c)) docker.containerAttachments.set(c, new Set(['hola']));
    }
    const storage = new RealStorageService({ holaDir: dataRoot });
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(new RealDatabaseService(storage), logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    const drafts = new RealDraftService(storage, catalog, validation);
    const deployments = new RealDeploymentService(
      storage,
      jobs,
      docker,
      drafts,
      routing,
      logging,
      opts.provisioner ?? new MockProvisionerService(),
    );
    // Retries are fired by the test, never by a wall clock.
    const retries: Array<{ fn: () => void; ms: number }> = [];
    deployments.isolationRetryScheduler = (fn, ms) => {
      retries.push({ fn, ms });
      const t = setTimeout(() => {}, 1 << 30);
      clearTimeout(t);
      return t;
    };
    systems.push(deployments);
    return { storage, jobs, drafts, deployments, docker, logging, retries };
  }
  type System = ReturnType<typeof makeSystem>;

  async function install(sys: System, appId = 'myapp') {
    const { draftId } = await sys.drafts.createDraft({ appId, version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: COMPOSE });
    await sys.drafts.finalizeDraft(draftId);
    const created = await sys.deployments.createFromDraft({ draftId, name: appId });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
    return created.deploymentId;
  }

  /** What the previous process left in the record, as a crash or a failed job would. */
  async function setStatus(sys: System, id: string, status: string, lifecycleState: string) {
    const path = `deployments/${id}/metadata.json`;
    const record = JSON.parse(await sys.storage.readFileAsString(path)) as Record<string, unknown>;
    await sys.storage.writeFile(path, JSON.stringify({ ...record, status, lifecycleState }));
  }

  /** A host where the app's `web` container is on `hola`, in `state`. */
  function onHola(id: string, state = 'running'): MockDockerService {
    const docker = new MockDockerService();
    const c: NetworkContainer = { id: 'c1', name: `hola-${id}-web-1`, project: `hola-${id}`, service: 'web', state };
    docker.existingNetworks.set('hola', [c]);
    return docker;
  }

  async function boot(sys: System) {
    await sys.deployments.listDeployments({});
    await sys.deployments.networkIsolationStarted();
  }

  const restarts = async (sys: System, id: string) =>
    (await sys.jobs.listJobs({ deploymentId: id })).filter((j) => j.type === 'start').length;
  const deploymentLog = (sys: System, id: string) =>
    sys.logging.recentLogs({ kind: 'deployment', id }).map((l) => l.message);

  /** Run every queued job of `id` to its end. */
  async function settle(sys: System, id: string) {
    for (const j of await sys.jobs.listJobs({ deploymentId: id })) await waitForJob(sys.jobs, j.id);
  }

  test('an app in error whose containers still run on hola is restarted at start-up, and ends isolated', async () => {
    const first = makeSystem();
    const id = await install(first);
    // A previous isolation restart failed on SSO: the record reads error, the old container still serves on hola.
    await setStatus(first, id, 'error', 'releasing');

    const second = makeSystem({ docker: onHola(id) });
    await boot(second);
    expect(await restarts(second, id)).toBe(2); // the install's + the migration's
    const queued = await second.deployments.getDeployment(id);
    expect(queued.networkIsolation?.notInForce?.services).toEqual(['web']);
    expect(queued.networkIsolation?.notInForce?.message).toContain('in error');
    await settle(second, id);
    const detail = await second.deployments.getDeployment(id);
    expect(detail.status).toBe('running');
    expect(detail.networkIsolation).toEqual({ mode: 'enforce' });
    const raw = await second.storage.readFileAsString(`deployments/${id}/runtime/docker-compose.yml`);
    expect(raw).not.toContain('external: true'); // re-materialized off hola
  });

  test('a migration restart that finishes before its queueing returns leaves no stale notice', async () => {
    const first = makeSystem();
    const id = await install(first);
    await setStatus(first, id, 'error', 'releasing');

    const second = makeSystem({ docker: onHola(id) });
    // The worst case of the race: the queued restart runs to its end before
    // `queueAction` returns to the code that queued it.
    type Queue = (...a: unknown[]) => Promise<{ jobId?: string }>;
    const svc = second.deployments as unknown as { queueAction: Queue };
    const queue = svc.queueAction.bind(svc);
    svc.queueAction = async (...a: unknown[]) => {
      const res = await queue(...a);
      if (res?.jobId) await waitForJob(second.jobs, res.jobId);
      return res;
    };
    await boot(second);
    await settle(second, id);
    const detail = await second.deployments.getDeployment(id);
    expect(detail.status).toBe('running');
    expect(detail.networkIsolation).toEqual({ mode: 'enforce' });
  });

  test('a failed isolation restart (SSO provisioning times out) is retried with a bound, then reported', async () => {
    const first = makeSystem();
    const id = await install(first);

    const sso = new SlowSsoProvisioner(Infinity);
    const second = makeSystem({ docker: onHola(id), provisioner: sso });
    await boot(second);
    await settle(second, id);

    // Attempt 1 failed: the app is in error, still on hola, and a retry is armed.
    let detail = await second.deployments.getDeployment(id);
    expect(detail.status).toBe('error');
    expect(detail.networkIsolation?.notInForce?.message).toContain('attempt 1 of 3');
    expect(detail.networkIsolation?.notInForce?.message).toContain('SSO permission assignment timed out');
    expect(second.retries.map((r) => r.ms)).toEqual([60_000]);

    for (const delays of [
      [60_000, 120_000],
      [60_000, 120_000],
    ]) {
      const retry = second.retries.at(-1)!;
      retry.fn();
      await new Promise((r) => setTimeout(r, 20));
      await settle(second, id);
      expect(second.retries.map((r) => r.ms)).toEqual(delays);
    }

    // Three attempts in all, then no more: the record says so and names the cause.
    expect(await restarts(second, id)).toBe(1 + 3);
    expect(sso.calls).toBe(3);
    detail = await second.deployments.getDeployment(id);
    expect(detail.status).toBe('error');
    expect(detail.networkIsolation?.notInForce?.message).toContain('failed 3 times');
    expect(detail.networkIsolation?.notInForce?.message).toContain('not retried');
    expect(deploymentLog(second, id).some((m) => m.includes('failed 3 times'))).toBe(true);
  });

  test('a retry that succeeds clears the report', async () => {
    const first = makeSystem();
    const id = await install(first);
    const second = makeSystem({ docker: onHola(id), provisioner: new SlowSsoProvisioner(1) });
    await boot(second);
    await settle(second, id);
    expect((await second.deployments.getDeployment(id)).status).toBe('error');

    second.retries[0].fn();
    await new Promise((r) => setTimeout(r, 20));
    await settle(second, id);
    const detail = await second.deployments.getDeployment(id);
    expect(detail.status).toBe('running');
    expect(detail.networkIsolation).toEqual({ mode: 'enforce' });
    expect(second.retries).toHaveLength(1);
  });

  test('a stopped app is never started, but a container of it running on hola is reported', async () => {
    const first = makeSystem();
    const id = await install(first);
    const stop = await first.deployments.executeAction(id, { action: 'stop' });
    expect((await waitForJob(first.jobs, stop.jobId!)).status).toBe('completed');

    const second = makeSystem({ docker: onHola(id) });
    await boot(second);
    expect(await restarts(second, id)).toBe(1); // the install's own
    const detail = await second.deployments.getDeployment(id);
    expect(detail.status).toBe('stopped');
    expect(detail.networkIsolation?.notInForce?.services).toEqual(['web']);
    expect(detail.networkIsolation?.notInForce?.message).toContain('stopped');
    expect(deploymentLog(second, id).some((m) => m.includes('network isolation is not in force'))).toBe(true);
  });

  test('an app whose stop failed is never started at start-up, but its containers on hola are reported', async () => {
    const first = makeSystem();
    const id = await install(first);
    // The operator stopped it and `compose down` failed: the record reads
    // `error`, the stop intent (`lifecycleState: stopped`) stays, and the
    // containers keep running on hola.
    first.docker.composeDown = async () => ({ success: false, output: 'timed out stopping containers' });
    const stop = await first.deployments.executeAction(id, { action: 'stop' });
    expect((await waitForJob(first.jobs, stop.jobId!)).status).toBe('failed');
    const failed = JSON.parse(await first.storage.readFileAsString(`deployments/${id}/metadata.json`));
    expect(failed.status).toBe('error');
    expect(failed.lifecycleState).toBe('stopped');

    const second = makeSystem({ docker: onHola(id) });
    await boot(second);
    expect(await restarts(second, id)).toBe(1); // the install's own: a restart would undo the stop
    const detail = await second.deployments.getDeployment(id);
    expect(detail.status).toBe('error');
    expect(detail.networkIsolation?.notInForce?.services).toEqual(['web']);
    expect(detail.networkIsolation?.notInForce?.message).toContain('stop');
    expect(deploymentLog(second, id).some((m) => m.includes('network isolation is not in force'))).toBe(true);
  });

  test('under enforce, a stop that fails with the containers still on hola is reported, not retried', async () => {
    const first = makeSystem();
    const id = await install(first);
    const second = makeSystem({ docker: onHola(id) });
    await boot(second);
    await settle(second, id); // the migration restart (the mock leaves the container listed on hola)
    second.docker.composeDown = async () => ({ success: false, output: 'timed out stopping containers' });
    const stop = await second.deployments.executeAction(id, { action: 'stop' });
    expect((await waitForJob(second.jobs, stop.jobId!)).status).toBe('failed');
    const detail = await second.deployments.getDeployment(id);
    expect(detail.networkIsolation?.notInForce?.services).toEqual(['web']);
    expect(detail.networkIsolation?.notInForce?.message).toContain('stop failed');
    expect(second.retries).toHaveLength(0);
  });

  test('an exited container on hola exposes nothing: an app in error or stopped is left alone and not reported', async () => {
    const first = makeSystem();
    const failed = await install(first, 'failed');
    const stopped = await install(first, 'stopped');
    await setStatus(first, failed, 'error', 'failed');
    await setStatus(first, stopped, 'stopped', 'stopped');

    const docker = new MockDockerService();
    docker.existingNetworks.set(
      'hola',
      [failed, stopped].map((id) => ({
        id,
        name: `hola-${id}-web-1`,
        project: `hola-${id}`,
        service: 'web',
        state: 'exited',
      })),
    );
    const second = makeSystem({ docker });
    await boot(second);
    for (const id of [failed, stopped]) {
      expect(await restarts(second, id)).toBe(1);
      expect((await second.deployments.getDeployment(id)).networkIsolation).toEqual({ mode: 'enforce' });
    }
  });

  test('legacy is unchanged: an app in error is not restarted at start-up', async () => {
    const first = makeSystem();
    const id = await install(first);
    await setStatus(first, id, 'error', 'failed');
    process.env.HOLA_APP_NETWORK_ISOLATION = 'legacy';
    const docker = new MockDockerService();
    docker.existingNetworks.set('hola', []);
    const second = makeSystem({ docker });
    await boot(second);
    expect(await restarts(second, id)).toBe(1);
    expect((await second.deployments.getDeployment(id)).networkIsolation).toEqual({ mode: 'legacy' });
  });
});
