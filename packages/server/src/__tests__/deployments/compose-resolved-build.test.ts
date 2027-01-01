/**
 * App services run published images only.
 *
 * The validator refuses `build` in the compose an app declares
 * (`validation/compose-validate.test.ts`). These pin the two later layers: the
 * resolved-configuration gate refuses a `build` section in what Compose
 * actually resolved, before `compose pull`, and every app `compose up` passes
 * `--no-build` so Compose cannot build an image for an app in any case.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { resolvedBuildServices } from '../../services/core/compose-resolved-guard';
import { RealDeploymentService } from '../../services/core/deployment';
import { MockProvisionerService } from '../../services/core/provisioner';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService, RealDockerService, type DockerService } from '../../services/core/docker';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

describe('resolvedBuildServices', () => {
  test('reports every service with a build section, in either form', () => {
    const config = {
      services: {
        web: { image: 'nginx:1.27' },
        ctx: { image: 'app:1', build: { context: '/srv/app', dockerfile: 'Dockerfile' } },
        str: { build: '.' },
        empty: { build: {} },
      },
    };
    expect(resolvedBuildServices(config)).toEqual(['ctx', 'str', 'empty']);
  });

  test('absent or null build is not a refusal', () => {
    expect(
      resolvedBuildServices({ services: { a: { image: 'nginx:1.27' }, b: { image: 'x:1', build: null } } }),
    ).toEqual([]);
  });

  test('a document with no usable services yields nothing', () => {
    expect(resolvedBuildServices(null)).toEqual([]);
    expect(resolvedBuildServices({})).toEqual([]);
    expect(resolvedBuildServices({ services: [] })).toEqual([]);
    expect(resolvedBuildServices({ services: { a: null, b: 'x' } })).toEqual([]);
  });
});

const COMPOSE = 'services:\n  app:\n    image: nginx:1.27\n';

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

function makeDocker(config: unknown) {
  const base = new MockDockerService();
  const calls: string[] = [];
  const stub = Object.create(base) as DockerService & { calls: string[] };
  stub.calls = calls;
  stub.composeConfig = async () => {
    calls.push('config');
    return { success: true, output: 'resolved', config };
  };
  stub.composePull = async (_p: string, projectName: string) => {
    calls.push('pull');
    return { success: true, output: `[stub] ${projectName} pulled` };
  };
  stub.composeUp = async (_p: string, projectName: string) => {
    calls.push('up');
    return { success: true, output: `[stub] ${projectName} up` };
  };
  return stub;
}

describe('resolved-configuration gate refuses a build section', () => {
  let dataRoot: string;
  let appsRoot: string;
  let prevAppsBindRoot: string | undefined;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-nobuild-'));
    appsRoot = await mkdtemp(join(tmpdir(), 'hola-nobuild-apps-'));
    prevAppsBindRoot = process.env.HOLA_APPS_BIND_ROOT;
    process.env.HOLA_APPS_BIND_ROOT = appsRoot;
  });
  afterEach(async () => {
    if (prevAppsBindRoot === undefined) delete process.env.HOLA_APPS_BIND_ROOT;
    else process.env.HOLA_APPS_BIND_ROOT = prevAppsBindRoot;
    await rm(dataRoot, { recursive: true, force: true });
    await rm(appsRoot, { recursive: true, force: true });
  });

  async function deploy(docker: DockerService) {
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
    const { draftId } = await drafts.createDraft({ appId: 'app', version: '1.0.0' });
    await drafts.updateDraft(draftId, { composeOverride: COMPOSE });
    await drafts.finalizeDraft(draftId);
    const created = await deployments.createFromDraft({ draftId, name: 'app' });
    return waitForJob(jobs, created.jobId!);
  }

  test('a resolved build section fails the deploy before the pull', async () => {
    const docker = makeDocker({ services: { app: { image: 'nginx:1.27', build: { context: '/' } } } });
    const job = await deploy(docker);

    expect(job.status).toBe('failed');
    expect(job.error ?? '').toContain("'build' section (app)");
    expect(job.error ?? '').toContain('must use a published image');
    expect(docker.calls).toEqual(['config']);
  });

  test('a resolved configuration with images only still deploys', async () => {
    const docker = makeDocker({ services: { app: { image: 'nginx:1.27' } } });
    const job = await deploy(docker);

    expect(job.status).toBe('completed');
    expect(docker.calls).toContain('pull');
    expect(docker.calls).toContain('up');
  });
});

describe('RealDockerService.composeUp never builds', () => {
  let root: string;
  let project: string;
  let argvPath: string;
  let savedPath: string | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hola-nobuild-argv-'));
    project = join(root, 'p');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'docker-compose.yml'), 'services:\n  a:\n    image: busybox:1.36\n');
    const bin = join(root, 'bin');
    mkdirSync(bin);
    argvPath = join(root, 'argv');
    writeFileSync(join(bin, 'docker'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${argvPath}'\n`, { mode: 0o755 });
    savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath ?? ''}`;
  });
  afterEach(async () => {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
    await rm(root, { recursive: true, force: true });
  });

  const argv = () => readFileSync(argvPath, 'utf8').trimEnd().split('\n');

  test('a plain up passes --no-build', async () => {
    const r = await new RealDockerService().composeUp(project, 'proj');
    expect(r.success).toBe(true);
    const a = argv();
    expect(a.slice(a.indexOf('up'))).toEqual(['up', '-d', '--no-build']);
  });

  test('--no-build precedes the service names when options are set', async () => {
    await new RealDockerService().composeUp(project, 'proj', undefined, undefined, {
      services: ['a'],
      wait: true,
      forceRecreate: true,
    });
    const a = argv();
    expect(a).toContain('--no-build');
    expect(a.indexOf('--no-build')).toBeLessThan(a.indexOf('a', a.indexOf('up')));
    expect(a[a.length - 1]).toBe('a');
  });
});
