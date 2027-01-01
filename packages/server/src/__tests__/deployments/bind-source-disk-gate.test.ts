/**
 * The on-disk bind-source check runs before every container start the server
 * issues: the deploy `compose up`, the restart `compose up`, the follow-up
 * `compose restart` of services `up -d` left alone, and the restart a boot
 * health pass queues. A symbolic link placed in an app data root AFTER the
 * compose was materialised (while images pulled, or while the app ran) refuses
 * the start with nothing started.
 *
 * Real storage and a real apps root on disk, so the links are real; Docker is
 * a stub that records the order of the lifecycle calls.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, mkdir, rm, symlink, readdir } from 'fs/promises';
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
import { MockDockerService, type ComposeProject, type DockerService } from '../../services/core/docker';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const COMPOSE =
  'services:\n  app:\n    image: nginx:1.27\n    volumes:\n' +
  '      - ${HOLA_APP_DATA}/d:/d\n      - ${HOLA_APP_DATA}/d/x:/x\n';

function makeCatalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'App', icon: '📦' }),
    getVersionDetail: async () => ({ defaultEnv: [], defaults: { ports: [], volumes: [] } }),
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
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

type Hook = ((appRoot: string) => Promise<void>) | undefined;

/**
 * Docker stub answering `config` with the two nested binds the compose
 * declares, resolved the way materialisation resolves them. `onPull` and
 * `onUp` run inside the stubbed calls, which is how a test places a link at
 * the moment it wants to. `ps` reports one running container with a fixed id,
 * so `up -d` counts as having left it alone and a restart follows.
 */
function makeDocker(appsRoot: string) {
  const base = new MockDockerService();
  const calls: string[] = [];
  const stub = Object.create(base) as DockerService & {
    calls: string[];
    onPull: Hook;
    onUp: Hook;
  };
  stub.calls = calls;
  stub.onPull = undefined;
  stub.onUp = undefined;
  const rootOf = (projectName: string) => `${appsRoot}/${projectName.replace(/^hola-/, '')}`;
  stub.composeConfig = async (_p: string, projectName: string) => {
    calls.push('config');
    const appRoot = rootOf(projectName);
    return {
      success: true,
      output: 'resolved',
      config: {
        services: {
          app: {
            volumes: [
              { type: 'bind', source: `${appRoot}/d`, target: '/d' },
              { type: 'bind', source: `${appRoot}/d/x`, target: '/x' },
            ],
          },
        },
      },
    };
  };
  stub.composePull = async (_p: string, projectName: string) => {
    calls.push('pull');
    await stub.onPull?.(rootOf(projectName));
    return { success: true, output: 'pulled' };
  };
  stub.composeUp = async (_p: string, projectName: string) => {
    calls.push('up');
    await stub.onUp?.(rootOf(projectName));
    return { success: true, output: 'up' };
  };
  stub.composeRestart = async () => {
    calls.push('restart');
    return { success: true, output: 'restarted' };
  };
  stub.composePs = async (_p: string, projectName: string): Promise<ComposeProject> => ({
    name: projectName,
    services: [{ name: 'app', id: 'c1', state: 'running', status: 'running', image: 'nginx:1.27', ports: [] }],
    configFiles: [],
  });
  return stub;
}

describe('on-disk bind-source check before every start', () => {
  let dataRoot: string;
  let appsRoot: string;
  let outside: string;
  let prevAppsBindRoot: string | undefined;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-bind-gate-'));
    appsRoot = await mkdtemp(join(tmpdir(), 'hola-bind-gate-apps-'));
    outside = await mkdtemp(join(tmpdir(), 'hola-bind-gate-outside-'));
    prevAppsBindRoot = process.env.HOLA_APPS_BIND_ROOT;
    process.env.HOLA_APPS_BIND_ROOT = appsRoot;
  });
  afterEach(async () => {
    if (prevAppsBindRoot === undefined) delete process.env.HOLA_APPS_BIND_ROOT;
    else process.env.HOLA_APPS_BIND_ROOT = prevAppsBindRoot;
    await rm(dataRoot, { recursive: true, force: true });
    await rm(appsRoot, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  function makeSystem(docker: DockerService) {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const database = new RealDatabaseService(storage);
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(database, logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    const drafts = new RealDraftService(storage, makeCatalog(), makeValidation());
    const deployments = new RealDeploymentService(
      storage,
      jobs,
      docker,
      drafts,
      routing,
      logging,
      new MockProvisionerService(),
    );
    return { jobs, drafts, deployments };
  }

  async function deploy(drafts: RealDraftService, deployments: RealDeploymentService, jobs: RealJobService) {
    const { draftId } = await drafts.createDraft({ appId: 'app', version: '1.0.0' });
    await drafts.updateDraft(draftId, { composeOverride: COMPOSE });
    await drafts.finalizeDraft(draftId);
    const created = await deployments.createFromDraft({ draftId, name: 'app' });
    const job = await waitForJob(jobs, created.jobId!);
    return { job, deploymentId: created.deploymentId };
  }

  /** What an app's container can do through its outer mount: replace `d/x` with a link. */
  const plantLink = async (appRoot: string) => {
    await mkdir(join(appRoot, 'd'), { recursive: true });
    await rm(join(appRoot, 'd', 'x'), { recursive: true, force: true });
    await symlink(outside, join(appRoot, 'd', 'x'));
  };

  test('nested binds with ordinary directories deploy and restart as before', async () => {
    const docker = makeDocker(appsRoot);
    docker.onPull = async (appRoot) => {
      await mkdir(join(appRoot, 'd', 'x'), { recursive: true });
    };
    const { jobs, drafts, deployments } = makeSystem(docker);
    const { job, deploymentId } = await deploy(drafts, deployments, jobs);
    expect(job.status).toBe('completed');
    expect(docker.calls).toEqual(['config', 'pull', 'up']);

    docker.calls.length = 0;
    const restart = await waitForJob(
      jobs,
      (await deployments.executeAction(deploymentId, { action: 'restart' })).jobId!,
    );
    expect(restart.status).toBe('completed');
    expect(docker.calls).toEqual(['config', 'up', 'restart']);
  });

  test('deploy: a link placed after materialisation refuses the `up`', async () => {
    const docker = makeDocker(appsRoot);
    docker.onPull = plantLink;
    const { jobs, drafts, deployments } = makeSystem(docker);
    const { job } = await deploy(drafts, deployments, jobs);

    expect(job.status).toBe('failed');
    expect(job.error ?? '').toContain('not safe to bind');
    expect(job.error ?? '').toContain('symbolic link');
    expect(docker.calls).toEqual(['config', 'pull']);
    // Nothing was written through the link.
    expect(await readdir(outside)).toEqual([]);
  });

  test('restart: a link placed while the app ran refuses the `up`', async () => {
    const docker = makeDocker(appsRoot);
    const { jobs, drafts, deployments } = makeSystem(docker);
    const { job, deploymentId } = await deploy(drafts, deployments, jobs);
    expect(job.status).toBe('completed');

    await plantLink(`${appsRoot}/${deploymentId}`);
    docker.calls.length = 0;
    const restart = await waitForJob(
      jobs,
      (await deployments.executeAction(deploymentId, { action: 'restart' })).jobId!,
    );

    expect(restart.status).toBe('failed');
    expect(restart.error ?? '').toContain('not safe to bind');
    expect(docker.calls).toEqual(['config']);
  });

  test('restart: a link placed after the `up` refuses the follow-up `compose restart`', async () => {
    const docker = makeDocker(appsRoot);
    const { jobs, drafts, deployments } = makeSystem(docker);
    const { job, deploymentId } = await deploy(drafts, deployments, jobs);
    expect(job.status).toBe('completed');

    docker.onUp = plantLink;
    docker.calls.length = 0;
    const restart = await waitForJob(
      jobs,
      (await deployments.executeAction(deploymentId, { action: 'restart' })).jobId!,
    );

    expect(restart.status).toBe('failed');
    expect(restart.error ?? '').toContain('not safe to bind');
    expect(docker.calls).toEqual(['config', 'up']);
  });

  test('boot heal: the restart the health pass queues is refused too', async () => {
    const docker = makeDocker(appsRoot);
    const { jobs, drafts, deployments } = makeSystem(docker);
    const { job, deploymentId } = await deploy(drafts, deployments, jobs);
    expect(job.status).toBe('completed');

    await plantLink(`${appsRoot}/${deploymentId}`);
    (docker as unknown as MockDockerService).healthByProject.set(`hola-${deploymentId}`, [
      { name: 'app', id: 'c1', state: 'exited', status: 'Exited (1) 1 minute ago', exitCode: 1 },
    ]);
    const before = new Set((await jobs.listJobs({ deploymentId })).map((j) => j.id));
    docker.calls.length = 0;

    expect(await deployments.bootHealthPass()).toEqual([deploymentId]);
    const added = (await jobs.listJobs({ deploymentId })).filter((j) => !before.has(j.id));
    expect(added).toHaveLength(1);
    const heal = await waitForJob(jobs, added[0].id);

    expect(heal.status).toBe('failed');
    expect(heal.error ?? '').toContain('not safe to bind');
    expect(docker.calls).not.toContain('up');
    expect(docker.calls).not.toContain('restart');
  });

  test('the identity record is not written through a linked `.hola` directory', async () => {
    const docker = makeDocker(appsRoot);
    const { jobs, drafts, deployments } = makeSystem(docker);
    const { job, deploymentId } = await deploy(drafts, deployments, jobs);
    expect(job.status).toBe('completed');

    const appRoot = `${appsRoot}/${deploymentId}`;
    await rm(join(appRoot, '.hola'), { recursive: true, force: true });
    await symlink(outside, join(appRoot, '.hola'));
    docker.calls.length = 0;
    const restart = await waitForJob(
      jobs,
      (await deployments.executeAction(deploymentId, { action: 'restart' })).jobId!,
    );

    // The record write is best-effort (it never fails a job), but it must not
    // land outside the data root.
    expect(restart.status).toBe('completed');
    expect(await readdir(outside)).toEqual([]);
  });
});
