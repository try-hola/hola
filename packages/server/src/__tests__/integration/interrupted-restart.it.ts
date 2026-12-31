/**
 * A restart cut short by a server switch, against a REAL Docker daemon (#849).
 *
 * `interrupted-stop.test.ts` drives the decision hermetically. This file shows
 * the thing only a daemon can: `docker stop` is carried out by the daemon, so
 * when the process that asked for it dies, the stop still runs to the end of
 * the container's grace period and then kills it.
 *
 * The fixture ignores SIGTERM and declares a 20 s `stop_grace_period`. Server
 * A installs it, then restarts it; its `docker compose restart` is SIGKILLed
 * once the daemon has signalled the container, and A never finishes the job,
 * as a server replaced mid-job does not. Server B then boots on the same data
 * directory. The container is still `running` for the rest of its grace
 * period; it then exits 137. B must never report the app `running` in that
 * window (it used to, at once), must settle it as failed once the stop has
 * finished, and must bring it up again on the first `start`, which it then
 * checks (#854: a first `up` that starts nothing is run once more).
 *
 * The enforce case does the same under a switch from `legacy` to `enforce`:
 * the isolation migration's restart, not an operator, brings the app back,
 * off the shared `hola` network.
 *
 * Gated like the other `*.it.ts` files: skipped, visibly, when no daemon answers.
 */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import { exec, spawn } from 'child_process';
import { promisify } from 'util';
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
import { RealDockerService, appComposeEnv, type ComposeProfiles } from '../../services/core/docker';
import { PlatformStandIns } from '../helpers/platform-stand-ins';

const execAsync = promisify(exec);
type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

async function sh(cmd: string): Promise<{ stdout: string; stderr: string; ok: boolean }> {
  try {
    const { stdout, stderr } = await execAsync(cmd, { timeout: 120_000 });
    return { stdout, stderr, ok: true };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message?: string };
    return { stdout: e.stdout ?? '', stderr: e.stderr ?? e.message ?? '', ok: false };
  }
}

const dockerOk = await (async () => {
  const r = await sh('docker version --format "{{.Server.Version}}"');
  return r.ok && r.stdout.trim().length > 0;
})();
if (!dockerOk) console.warn('[#849] Docker unavailable: skipping the interrupted-restart test');

const IMAGE = 'busybox:1.36';
const GRACE_S = 20;

/** A service that ignores SIGTERM: only the daemon's SIGKILL at the end of the grace period stops it. */
const COMPOSE = `services:
  fixture:
    image: ${IMAGE}
    command: ["sh", "-c", "trap 'echo term' TERM; while true; do sleep 1; done"]
    stop_grace_period: ${GRACE_S}s
`;

async function waitForJob(jobs: RealJobService, id: string, timeoutMs = 240_000) {
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (job && (job.status === 'completed' || job.status === 'failed')) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** `<state> <exit code>` of every container of the project, sorted. */
async function fixtureStates(project: string): Promise<string[]> {
  const r = await sh(
    `docker ps -aq --filter "label=com.docker.compose.project=${project}" | xargs -r docker inspect --format '{{.State.Status}} {{.State.ExitCode}}'`,
  );
  expect(r.ok).toBe(true);
  return r.stdout.trim().split('\n').filter(Boolean).sort();
}

/** Whether the daemon has sent the project's container a signal since `since` (seconds). */
async function signalled(project: string, since: number): Promise<boolean> {
  const r = await sh(
    `docker events --since ${since} --until "$(date +%s.%N)" --filter type=container --filter event=kill --filter "label=com.docker.compose.project=${project}" --format '{{.Action}}'`,
  );
  return r.stdout.includes('kill');
}

/** Which containers of the project are attached to the shared `hola` network, as `<state>`. */
async function onHola(project: string): Promise<string[]> {
  const r = await sh(
    `docker ps -a --filter network=hola --filter "label=com.docker.compose.project=${project}" --format '{{.State}}'`,
  );
  expect(r.ok).toBe(true);
  return r.stdout.trim().split('\n').filter(Boolean).sort();
}

/**
 * Whether the job ran `compose up` a second time (#854) depends on the
 * Compose version, so it is reported rather than asserted: the guarantee is
 * the job's outcome.
 */
function reportSecondUp(b: { logging: RealLoggingService }, id: string): void {
  const again = b.logging
    .recentLogs({ kind: 'deployment', id })
    .filter((l) => l.message.includes('Running `compose up` once more'));
  console.info(`[#854] second \`compose up\` runs: ${again.length}${again.length ? ` (${again[0]!.message})` : ''}`);
}

describe.skipIf(!dockerOk)('a restart cut short by a server switch (real daemon, #849)', () => {
  let dataRoot: string;
  let createdHola = false;
  let projects: string[] = [];
  const allProjects: string[] = [];
  const services: RealDeploymentService[] = [];
  const platform = new PlatformStandIns(`it849${Date.now().toString(36)}`);

  beforeAll(async () => {
    if (!(await sh('docker network inspect hola')).ok) createdHola = (await sh('docker network create hola')).ok;
    await platform.start();
  }, 120_000);

  afterAll(async () => {
    await platform.stop();
    if (createdHola) await sh('docker network rm hola');
    for (const project of allProjects) {
      expect((await sh(`docker ps -aq --filter "label=com.docker.compose.project=${project}"`)).stdout.trim()).toBe('');
      expect(
        (await sh(`docker network ls -q --filter "label=com.docker.compose.project=${project}"`)).stdout.trim(),
      ).toBe('');
    }
  }, 120_000);

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-it849-'));
    projects = [];
  });

  afterEach(async () => {
    for (const s of services.splice(0)) s.stopPlatformAttachments();
    await platform.detachFromApps();
    for (const project of projects) {
      const ids = (await sh(`docker ps -aq --filter "label=com.docker.compose.project=${project}"`)).stdout
        .trim()
        .split('\n')
        .filter(Boolean);
      if (ids.length) await sh(`docker rm -fv ${ids.join(' ')}`);
      const nets = (await sh(`docker network ls -q --filter "label=com.docker.compose.project=${project}"`)).stdout
        .trim()
        .split('\n')
        .filter(Boolean);
      if (nets.length) await sh(`docker network rm ${nets.join(' ')}`);
    }
    await rm(dataRoot, { recursive: true, force: true });
  }, 120_000);

  function stack(docker = new RealDockerService()) {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(new RealDatabaseService(storage), logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    const catalog = {
      getApp: async (appId: string) => ({ id: appId, name: 'Stop fixture', icon: '🧪' }),
      getVersionDetail: async () => ({ defaultEnv: [], defaults: { ports: [], volumes: [] } }),
    } as unknown as CatalogArg;
    const validation = {
      validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
      preflightCheck: async () => ({ ok: true, checks: [] }),
    } as unknown as ValidationArg;
    const drafts = new RealDraftService(storage, catalog, validation);
    const deployments = new RealDeploymentService(
      storage,
      jobs,
      docker,
      drafts,
      routing,
      logging,
      new MockProvisionerService(),
    );
    services.push(deployments);
    return { storage, jobs, drafts, deployments, logging };
  }

  /**
   * Server A installs the fixture, then restarts it and dies inside the
   * restart: the Compose command `run` builds is SIGKILLed once the daemon has
   * signalled the container, and the job never finishes on A. Returns the
   * deployment and the job A left running.
   */
  async function restartCutShort(cut: 'restart' | 'recreate', trigger: 'operator' | 'migration' = 'operator') {
    const dockerA = new RealDockerService();
    let killed = false;
    let installed = false;
    const run = (projectPath: string, projectName: string, args: string[], profiles: ComposeProfiles | undefined) => {
      const since = Math.floor(Date.now() / 1000) - 1;
      const child = spawn(
        'docker',
        ['compose', '-f', join(projectPath, 'docker-compose.yml'), '-p', projectName, ...args],
        {
          cwd: projectPath,
          env: appComposeEnv({ profiles }),
          stdio: 'ignore',
        },
      );
      return (async () => {
        for (let i = 0; i < 100 && !(await signalled(projectName, since)); i++)
          await new Promise((r) => setTimeout(r, 100));
        child.kill('SIGKILL');
        killed = true;
        // The server is gone: the job never finishes here.
        return new Promise<never>(() => {});
      })();
    };
    if (cut === 'restart') {
      dockerA.composeRestart = async (projectPath, projectName, serviceName, profiles) =>
        run(projectPath, projectName, ['restart', ...(serviceName ? [serviceName] : [])], profiles);
    } else {
      const realUp = dockerA.composeUp.bind(dockerA);
      dockerA.composeUp = async (projectPath, projectName, auth, profiles, options) =>
        installed
          ? run(projectPath, projectName, ['up', '-d', '--force-recreate'], profiles)
          : realUp(projectPath, projectName, auth, profiles, options);
    }
    // A migration's restart is queued by a server booting under the other isolation mode, so the
    // install runs on a server of its own (under the mode in force now) and the restart on the next.
    const installer = trigger === 'migration' ? stack() : stack(dockerA);
    await installer.deployments.listDeployments({});
    await installer.deployments.networkIsolationStarted();

    const { draftId } = await installer.drafts.createDraft({ appId: 'stopfixture', version: '1.0.0' });
    await installer.drafts.updateDraft(draftId, { composeOverride: COMPOSE });
    await installer.drafts.finalizeDraft(draftId);
    const created = await installer.deployments.createFromDraft({ draftId, name: 'stopfixture' });
    const id = created.deploymentId;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const project: string = (installer.deployments as any).projectName(id);
    projects.push(project);
    allProjects.push(project);
    const install = await waitForJob(installer.jobs, created.jobId!);
    expect(install.error ?? '').toBe('');
    expect(install.status).toBe('completed');
    expect(await fixtureStates(project)).toEqual(['running 0']);
    installed = true;

    let jobId: string;
    let a = installer;
    if (trigger === 'migration') {
      installer.deployments.stopPlatformAttachments();
      process.env.HOLA_APP_NETWORK_ISOLATION = 'legacy';
      a = stack(dockerA);
      await a.deployments.warmUp();
      await a.deployments.networkIsolationStarted();
      const [queued] = (await a.jobs.listJobs({ deploymentId: id })).filter((j) => j.id !== created.jobId);
      expect(queued).toBeDefined();
      jobId = queued!.id;
    } else {
      jobId = (await a.deployments.executeAction(id, { action: 'restart' })).jobId!;
    }
    const signalledAt = Date.now();
    for (let i = 0; i < 200 && !killed; i++) await new Promise((r) => setTimeout(r, 100));
    expect(killed).toBe(true);
    a.deployments.stopPlatformAttachments();
    // The daemon is still waiting out the grace period: the container runs.
    expect(await fixtureStates(project)).toContain('running 0');
    return { id, project, jobId, installJobId: created.jobId!, signalledAt };
  }

  /**
   * Boot B and watch it for as long as the stop A started is certainly still
   * in progress (A asked for it after `signalledAt`, and the daemon waits out
   * the whole grace period): B must not call the app running in that window.
   * Then wait for B to settle it.
   */
  async function bootWhileStopping(project: string, id: string, signalledAt: number) {
    const b = stack();
    await b.deployments.warmUp();
    let polls = 0;
    while (Date.now() < signalledAt + (GRACE_S - 2) * 1000) {
      expect(await fixtureStates(project)).toContain('running 0');
      expect((await b.deployments.getDeployment(id)).status).not.toBe('running');
      polls++;
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(polls).toBeGreaterThan(3);
    const deadline = Date.now() + 30_000;
    while ((await b.deployments.getDeployment(id)).status === 'installing' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250));
    }
    const log = b.logging.recentLogs({ kind: 'deployment', id }).map((l) => l.message);
    expect(log.some((m) => m.includes('had started stopping fixture'))).toBe(true);
    return b;
  }

  test('a recreate cut short: B never reports running while the stop runs out its grace period, settles it failed, and a start is completed only once the app runs', async () => {
    const { id, project, jobId, signalledAt } = await restartCutShort('recreate');
    const b = await bootWhileStopping(project, id, signalledAt);
    // The old container was killed at the end of its grace period; its replacement was never started.
    expect((await fixtureStates(project)).filter((s) => s.startsWith('running'))).toEqual([]);
    expect(await fixtureStates(project)).toContain('exited 137');
    // Failed, not stopped: nobody stopped the app.
    expect((await b.deployments.getDeployment(id)).status).toBe('error');
    expect((await b.jobs.getJob(jobId))?.status).toBe('failed');

    // The first `up` after an interrupted recreate can exit 0 with nothing
    // running: Docker Compose v5.7.1 leaves the replacement the cut-short
    // recreate created in `created`. The start then runs the same `up` once
    // more (#854), so the FIRST start is completed with the app running, on
    // every Compose version.
    const first = await b.deployments.executeAction(id, { action: 'start' });
    const firstJob = await waitForJob(b.jobs, first.jobId!);
    expect(firstJob.error ?? '').toBe('');
    expect(firstJob.status).toBe('completed');
    expect(await fixtureStates(project)).toEqual(['running 0']);
    expect((await b.deployments.getDeployment(id)).status).toBe('running');
    reportSecondUp(b, id);
  }, 180_000);

  test('an enforce boot after a recreate cut short under legacy: the isolation migration brings the app up, off hola', async () => {
    const prev = process.env.HOLA_APP_NETWORK_ISOLATION;
    try {
      // Server A runs `legacy`, so the app joins the shared `hola` network,
      // and its recreate is cut short once the daemon has signalled the
      // container. The daemon finishes that stop: the container still runs on
      // `hola` for the rest of its grace period, then exits 137.
      process.env.HOLA_APP_NETWORK_ISOLATION = 'legacy';
      const { id, project, jobId, installJobId } = await restartCutShort('recreate');
      expect(await onHola(project)).toContain('running');

      // Server B boots under `enforce`. Its event-log read misses the signal,
      // as a bounded event buffer on a busy host can (#854's first item): B
      // takes the app for running, on `hola`, and queues the restart that
      // moves it off. That restart gets to the app's containers only once the
      // daemon has ended the old one (137), as a job held back (by the SSO
      // gate, say) does; its first look at them waits for that here. Its
      // `up -d` then exits 0 with nothing running (Docker Compose v5.7.1), as
      // on the rc.25 qualification host, where the app stayed down until an
      // operator started it (#854). The same `up` run once more starts it.
      delete process.env.HOLA_APP_NETWORK_ISOLATION;
      const dockerB = new RealDockerService();
      dockerB.stoppingContainers = async () => [];
      const realPs = dockerB.composePs.bind(dockerB);
      dockerB.composePs = async (projectPath, projectName) => {
        for (let i = 0; i < 4 * (GRACE_S + 10); i++) {
          if (!(await fixtureStates(project)).some((st) => st.startsWith('running'))) break;
          await new Promise((r) => setTimeout(r, 250));
        }
        return realPs(projectPath, projectName);
      };
      const b = stack(dockerB);
      await b.deployments.warmUp();
      await b.deployments.networkIsolationStarted();
      expect((await b.deployments.getDeployment(id)).status).not.toBe('error');
      // The only job B queues by itself is the isolation migration's restart.
      const jobs = async () =>
        (await b.jobs.listJobs({ deploymentId: id })).filter((j) => j.id !== jobId && j.id !== installJobId);
      const deadline = Date.now() + 60_000;
      while ((await jobs()).length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));
      const queued = await jobs();
      expect(queued.length).toBe(1);
      const done = await waitForJob(b.jobs, queued[0]!.id);
      const log = b.logging.recentLogs({ kind: 'deployment', id }).map((l) => `${l.level}: ${l.message}`);
      expect(log).toContain(
        "warn: Startup reconciliation: Interrupted while 'installing'; containers are running, so the app is marked running.",
      );
      expect(done.error ?? '').toBe('');
      expect(done.status).toBe('completed');
      reportSecondUp(b, id);
      // Up, and off `hola`: isolation is in force for it.
      expect(await fixtureStates(project)).toEqual(['running 0']);
      expect(await onHola(project)).toEqual([]);
      const after = await b.deployments.getDeployment(id);
      expect(after.status).toBe('running');
      expect(after.networkIsolation?.notInForce).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env.HOLA_APP_NETWORK_ISOLATION;
      else process.env.HOLA_APP_NETWORK_ISOLATION = prev;
    }
  }, 240_000);

  test('an enforce boot after an isolation-migration recreate cut short under legacy, the stop seen: the migration is queued again and brings the app up, off hola', async () => {
    const prev = process.env.HOLA_APP_NETWORK_ISOLATION;
    try {
      // Server A boots under `legacy` and queues the restart that moves the
      // app onto `hola`; Server B, booted under `enforce` within the app's
      // grace period, cuts it short (the qualification's isolation round trip).
      // B sees the stop, waits it out and settles the app failed: nobody
      // stopped it. The restart was the platform's own, so B queues it again.
      delete process.env.HOLA_APP_NETWORK_ISOLATION;
      const { id, project, jobId, installJobId, signalledAt } = await restartCutShort('recreate', 'migration');
      delete process.env.HOLA_APP_NETWORK_ISOLATION;
      const b = await bootWhileStopping(project, id, signalledAt);
      await b.deployments.networkIsolationStarted();
      expect((await b.jobs.getJob(jobId))?.status).toBe('failed');
      const jobs = async () =>
        (await b.jobs.listJobs({ deploymentId: id })).filter((j) => j.id !== jobId && j.id !== installJobId);
      const deadline = Date.now() + 60_000;
      while ((await jobs()).length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));
      const queued = await jobs();
      expect(queued.length).toBe(1);
      const done = await waitForJob(b.jobs, queued[0]!.id);
      const log = b.logging.recentLogs({ kind: 'deployment', id }).map((l) => l.message);
      expect(
        log.some((m) => m.includes('The isolation migration restart the server restart interrupted left the app down')),
      ).toBe(true);
      expect(done.error ?? '').toBe('');
      expect(done.status).toBe('completed');
      reportSecondUp(b, id);
      expect(await fixtureStates(project)).toEqual(['running 0']);
      expect(await onHola(project)).toEqual([]);
      expect((await b.deployments.getDeployment(id)).status).toBe('running');
    } finally {
      if (prev === undefined) delete process.env.HOLA_APP_NETWORK_ISOLATION;
      else process.env.HOLA_APP_NETWORK_ISOLATION = prev;
    }
  }, 240_000);

  test('a `compose restart` cut short: the daemon finishes the restart itself, and B reports running only once it has', async () => {
    const { id, project, signalledAt } = await restartCutShort('restart');
    const b = await bootWhileStopping(project, id, signalledAt);
    // The restart API is carried out by the daemon whole: stop, then start again.
    expect(await fixtureStates(project)).toEqual(['running 0']);
    expect((await b.deployments.getDeployment(id)).status).toBe('running');
  }, 180_000);
});
