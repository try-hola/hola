/**
 * Changing an installed app's optional Compose profiles (#702, #710), proved
 * against a REAL Docker daemon.
 *
 * `profile-change.test.ts` drives the same job hermetically, with a mock that
 * answers like Compose. This file runs the real thing: `RealDeploymentService`
 * with `RealDockerService`, through install with a profile on, then disable,
 * then re-enable, then `stop`. What only a daemon can show:
 *
 *  - the removal step finds a service whose `profiles:` arrives through a YAML
 *    `<<:` merge key, because it decides from what Compose RENDERS (a raw YAML
 *    parse misses it), and `compose rm -s -f` really takes the container away;
 *  - the disabled services' bind-mounted data stays on the host, and the
 *    re-enabled services find it again;
 *  - an always-on service that does not read `HOLA_PROFILE_*` keeps its
 *    container (same id) across both changes, while one that does is recreated
 *    with the new value;
 *  - `stop` (`compose down` with the active profiles) leaves no container and
 *    no network of the project behind.
 *
 * Gated like the other `*.it.ts` files: skipped, visibly, when no daemon answers.
 */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import { exec } from 'child_process';
import { promisify } from 'util';
import { mkdtemp, rm, readFile } from 'fs/promises';
import { existsSync } from 'fs';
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
import { RealDockerService } from '../../services/core/docker';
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
if (!dockerOk) console.warn('[#710] Docker unavailable: skipping the real-daemon profile-change test');

const IMAGE = 'busybox:1.36';

const PROFILES = [{ key: 'ollama', label: 'Ollama', description: 'Local model server' }];

/**
 * One profile, `ollama`, gating two services: `ollama` names it directly and
 * `ollama-ui` receives it through the `<<: *ollama-profile` merge key. `app`
 * is always on and reads `HOLA_PROFILE_OLLAMA` (so it is recreated when the
 * selection changes); `plain` is always on and reads nothing.
 *
 * Every profiled service appends a line to a bind-mounted log each time it
 * starts, so the log's length counts the starts that reached the same data.
 */
const COMPOSE = `x-ollama-profile: &ollama-profile
  profiles: [ollama]
services:
  app:
    image: ${IMAGE}
    command: ["sh", "-c", "echo $$OLLAMA_ON > /data/env; sleep 3600"]
    environment:
      OLLAMA_ON: \${HOLA_PROFILE_OLLAMA:-unset}
    volumes:
      - \${HOLA_APP_DATA}/app:/data
  plain:
    image: ${IMAGE}
    command: ["sleep", "3600"]
  ollama:
    image: ${IMAGE}
    profiles: [ollama]
    command: ["sh", "-c", "echo started >> /data/log; sleep 3600"]
    volumes:
      - \${HOLA_APP_DATA}/ollama:/data
  ollama-ui:
    <<: *ollama-profile
    image: ${IMAGE}
    command: ["sh", "-c", "echo started >> /data/log; sleep 3600"]
    volumes:
      - \${HOLA_APP_DATA}/ollama-ui:/data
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

/** service → `<container id> <state>` for every container of the project, running or not. */
async function containers(project: string): Promise<Record<string, { id: string; state: string }>> {
  const r = await sh(
    `docker ps -a --filter "label=com.docker.compose.project=${project}" --format '{{.Label "com.docker.compose.service"}} {{.ID}} {{.State}}'`,
  );
  expect(r.ok).toBe(true);
  const out: Record<string, { id: string; state: string }> = {};
  for (const line of r.stdout.trim().split('\n').filter(Boolean)) {
    const [service, id, state] = line.split(' ');
    out[service] = { id, state };
  }
  return out;
}

/** Poll a file a container writes until it holds `expected` (a container's command runs just after `up` returns). */
async function waitForFile(path: string, expected: string, timeoutMs = 30_000): Promise<string> {
  const start = Date.now();
  for (;;) {
    const content = existsSync(path) ? (await readFile(path, 'utf8')).trim() : '';
    if (content === expected || Date.now() - start > timeoutMs) return content;
    await new Promise((r) => setTimeout(r, 250));
  }
}

describe.skipIf(!dockerOk)('changing Compose profiles on an installed app (real daemon, #710)', () => {
  let dataRoot: string;
  let appsRoot: string;
  let prevApps: string | undefined;
  let createdHola = false;
  /** Compose projects created during the current test, swept in afterEach. */
  let projects: string[] = [];
  /** Every project created across the suite: the afterAll leak guard. */
  const allProjects: string[] = [];
  const platform = new PlatformStandIns(`it710${Date.now().toString(36)}`);

  beforeAll(async () => {
    if (!(await sh('docker network inspect hola')).ok) createdHola = (await sh('docker network create hola')).ok;
    // platform.start() pulls the probe image on a cold cache; see docker-orchestration.it.ts.
    await platform.start();
  }, 120_000);

  afterAll(async () => {
    await platform.stop();
    if (createdHola) await sh('docker network rm hola');
    for (const project of allProjects) {
      expect((await sh(`docker ps -aq --filter "label=com.docker.compose.project=${project}"`)).stdout.trim()).toBe('');
      expect((await sh(`docker network ls -q --filter "label=com.docker.compose.project=${project}"`)).stdout.trim()).toBe('');
    }
  }, 120_000);

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-it710-'));
    appsRoot = await mkdtemp(join(tmpdir(), 'hola-it710-apps-'));
    prevApps = process.env.HOLA_APPS_BIND_ROOT;
    process.env.HOLA_APPS_BIND_ROOT = appsRoot;
    projects = [];
  });

  afterEach(async () => {
    // Traefik first: Docker will not remove a network it is still attached to.
    await platform.detachFromApps();
    for (const project of projects) {
      const ids = (await sh(`docker ps -aq --filter "label=com.docker.compose.project=${project}"`)).stdout.trim().split('\n').filter(Boolean);
      if (ids.length) await sh(`docker rm -fv ${ids.join(' ')}`);
      const nets = (await sh(`docker network ls -q --filter "label=com.docker.compose.project=${project}"`)).stdout.trim().split('\n').filter(Boolean);
      if (nets.length) await sh(`docker network rm ${nets.join(' ')}`);
    }
    // The containers wrote their bind-mounted data as root, and Docker created
    // the missing bind sources as root; remove them from a container so the
    // host-side cleanup below works for an unprivileged runner too.
    await sh(`docker run --rm -v "${appsRoot}:/apps" ${IMAGE} sh -c 'rm -rf /apps/* /apps/.[!.]*'`);
    if (prevApps === undefined) delete process.env.HOLA_APPS_BIND_ROOT;
    else process.env.HOLA_APPS_BIND_ROOT = prevApps;
    await rm(dataRoot, { recursive: true, force: true });
    await rm(appsRoot, { recursive: true, force: true });
  }, 120_000);

  function stack() {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const database = new RealDatabaseService(storage);
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(database, logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    const catalog = {
      getApp: async (appId: string) => ({ id: appId, name: 'Profiles fixture', icon: '🧪' }),
      getVersionDetail: async () => ({
        defaultEnv: [],
        defaults: { ports: [], volumes: [] },
        profiles: PROFILES,
      }),
    } as unknown as CatalogArg;
    const validation = {
      validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
      preflightCheck: async () => ({ ok: true, checks: [] }),
    } as unknown as ValidationArg;
    const drafts = new RealDraftService(storage, catalog, validation);
    const docker = new RealDockerService();
    const deployments = new RealDeploymentService(storage, jobs, docker, drafts, routing, logging, new MockProvisionerService());
    return { storage, jobs, drafts, deployments, logging };
  }

  test('enable → disable → re-enable → stop: containers follow the selection, data and untouched containers survive, down leaves nothing', async () => {
    const { jobs, drafts, deployments, logging } = stack();
    await deployments.listDeployments({});
    await deployments.networkIsolationStarted(); // the boot-time attachment pass (spec 012) has run

    // --- Install with the profile on --------------------------------------
    const { draftId } = await drafts.createDraft({ appId: 'profiles', version: '1.0.0' });
    await drafts.updateDraft(draftId, { composeOverride: COMPOSE });
    await drafts.finalizeDraft(draftId);
    const created = await deployments.createFromDraft({ draftId, name: 'profiles', profiles: ['ollama'] });
    const id = created.deploymentId;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const project: string = (deployments as any).projectName(id);
    projects.push(project);
    allProjects.push(project);
    const installJob = await waitForJob(jobs, created.jobId!);
    expect(installJob.error ?? '').toBe('');
    expect(installJob.status).toBe('completed');
    expect(await deployments.getProfiles(id)).toEqual({ declared: PROFILES, selected: ['ollama'] });

    const appData = join(appsRoot, id);
    const s0 = await containers(project);
    expect(Object.keys(s0).sort()).toEqual(['app', 'ollama', 'ollama-ui', 'plain']);
    for (const service of Object.keys(s0)) expect(s0[service].state).toBe('running');
    expect(await waitForFile(join(appData, 'app', 'env'), 'true')).toBe('true');
    expect(await waitForFile(join(appData, 'ollama', 'log'), 'started')).toBe('started');
    expect(await waitForFile(join(appData, 'ollama-ui', 'log'), 'started')).toBe('started');

    // --- Disable: both services of the profile go, their data stays ---------
    const off = await deployments.setProfiles(id, { profiles: [] });
    expect(off).toMatchObject({ ok: true, changed: true, selected: [], enabled: [], disabled: ['ollama'] });
    const offJob = await waitForJob(jobs, off.jobId!);
    expect(offJob.error ?? '').toBe('');
    expect(offJob.status).toBe('completed');
    expect((await deployments.getDeployment(id)).status).toBe('running');

    const s1 = await containers(project);
    // `ollama-ui` gets its profile only through the merge key; it is gone too.
    expect(Object.keys(s1).sort()).toEqual(['app', 'plain']);
    expect(s1.plain).toEqual(s0.plain);
    // `app` reads HOLA_PROFILE_OLLAMA, so `up` recreated it with the new value.
    expect(s1.app.id).not.toBe(s0.app.id);
    expect(s1.app.state).toBe('running');
    expect(await waitForFile(join(appData, 'app', 'env'), 'false')).toBe('false');
    expect((await readFile(join(appData, 'ollama', 'log'), 'utf8')).trim()).toBe('started');
    expect((await readFile(join(appData, 'ollama-ui', 'log'), 'utf8')).trim()).toBe('started');

    const offLog = logging.recentLogs({ kind: 'deployment', id }).map((e) => e.message);
    expect(offLog).toContain('Stopping and removing ollama (profile turned off). Its data is kept.');
    expect(offLog).toContain('Stopping and removing ollama-ui (profile turned off). Its data is kept.');

    // --- Re-enable: nothing removed, the services return to their data -----
    const on = await deployments.setProfiles(id, { profiles: ['ollama'] });
    expect(on).toMatchObject({ ok: true, changed: true, selected: ['ollama'], enabled: ['ollama'], disabled: [] });
    const onJob = await waitForJob(jobs, on.jobId!);
    expect(onJob.error ?? '').toBe('');
    expect(onJob.status).toBe('completed');

    const s2 = await containers(project);
    expect(Object.keys(s2).sort()).toEqual(['app', 'ollama', 'ollama-ui', 'plain']);
    for (const service of Object.keys(s2)) expect(s2[service].state).toBe('running');
    expect(s2.plain).toEqual(s0.plain);
    expect(s2.app.id).not.toBe(s1.app.id);
    expect(s2.ollama.id).not.toBe(s0.ollama.id);
    expect(await waitForFile(join(appData, 'app', 'env'), 'true')).toBe('true');
    // Two starts, one log: the re-enabled services found the data the first run wrote.
    expect(await waitForFile(join(appData, 'ollama', 'log'), 'started\nstarted')).toBe('started\nstarted');
    expect(await waitForFile(join(appData, 'ollama-ui', 'log'), 'started\nstarted')).toBe('started\nstarted');
    expect(logging.recentLogs({ kind: 'deployment', id }).map((e) => e.message))
      .toContain('No service of a profile turned off is running; nothing to remove.');

    // --- Stop: `down` with the active profiles leaves nothing ---------------
    const stop = await deployments.executeAction(id, { action: 'stop' });
    const stopJob = await waitForJob(jobs, stop.jobId!);
    expect(stopJob.error ?? '').toBe('');
    expect(stopJob.status).toBe('completed');
    expect((await sh(`docker ps -aq --filter "label=com.docker.compose.project=${project}"`)).stdout.trim()).toBe('');
    expect((await sh(`docker network ls -q --filter "label=com.docker.compose.project=${project}"`)).stdout.trim()).toBe('');
    // ...and the data is still on the host.
    expect((await readFile(join(appData, 'ollama', 'log'), 'utf8')).trim()).toBe('started\nstarted');
  }, 600_000);
});
