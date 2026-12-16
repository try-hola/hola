/**
 * Changing an installed app's optional Compose profiles (#702).
 *
 * The pure halves (`planProfileChange`, `servicesLeavingProfiles`) are tested
 * directly; the lifecycle is driven end-to-end in-process through
 * `RealDeploymentService` with the success-simulating `MockDockerService`, the
 * same harness `lifecycle.test.ts` uses, so the job, the per-deployment lock,
 * the persisted record and the deployment log are all real.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { exec } from 'child_process';
import { promisify } from 'util';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse } from 'yaml';

import { RealDeploymentService } from '../../services/core/deployment';
import { MockProvisionerService } from '../../services/core/provisioner';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService, RealDockerService, selectedProfilesOf, type ComposeProfiles } from '../../services/core/docker';
import { planProfileChange, servicesLeavingProfiles } from '../../services/core/profile-change';
import { ValidationError } from '../../middleware/error-mapping';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const PROFILES = [
  { key: 'elasticsearch', label: 'Elasticsearch', description: 'Advanced visibility' },
  { key: 'metrics', label: 'Metrics', default: true },
];

// `search` runs only under elasticsearch; `exporter` under either profile.
const COMPOSE = [
  'services:',
  '  gitea:',
  '    image: gitea/gitea:1.22.0',
  '  search:',
  '    image: elasticsearch:8.15.0',
  '    profiles: [elasticsearch]',
  '  exporter:',
  '    image: prom/exporter:1.0.0',
  '    profiles: [elasticsearch, metrics]',
  '',
].join('\n');

function makeCatalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'Gitea', icon: '🍵' }),
    getVersionDetail: async () => ({
      defaultEnv: [],
      defaults: { ports: [{ host: 3000, container: 3000, protocol: 'tcp' as const }], volumes: [] },
      profiles: PROFILES,
    }),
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
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last status: ${job?.status})`);
    await new Promise(r => setTimeout(r, 10));
  }
}

function catchError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected a throw');
}

describe('planProfileChange', () => {
  test('reports what the new selection turns on and off, in declared order', () => {
    expect(planProfileChange(PROFILES, ['elasticsearch'], { profiles: ['metrics', 'elasticsearch'] })).toEqual({
      selected: ['elasticsearch', 'metrics'],
      enabled: ['metrics'],
      disabled: [],
      changed: true,
    });
    expect(planProfileChange(PROFILES, ['elasticsearch', 'metrics'], { profiles: [] })).toEqual({
      selected: [],
      enabled: [],
      disabled: ['elasticsearch', 'metrics'],
      changed: true,
    });
  });

  test('the same set (in any order, with duplicates) is no change', () => {
    expect(planProfileChange(PROFILES, ['elasticsearch', 'metrics'], { profiles: ['metrics', 'elasticsearch', 'metrics'] }).changed).toBe(false);
    expect(planProfileChange(PROFILES, [], { profiles: [] }).changed).toBe(false);
  });

  test('a key the active release does not declare is refused, naming it and the declared keys', () => {
    const err = catchError(() => planProfileChange(PROFILES, [], { profiles: ['metrics', 'ollama'] }));
    expect(err).toBeInstanceOf(ValidationError);
    const v = err as ValidationError;
    expect(v.status).toBe(400);
    expect(v.code).toBe('UNKNOWN_PROFILE');
    expect(v.message).toContain("'ollama'");
    expect(v.message).toContain('elasticsearch, metrics');
    expect(v.details).toEqual({ code: 'UNKNOWN_PROFILE', unknown: ['ollama'], declared: ['elasticsearch', 'metrics'] });
  });

  test('an app with no profiles refuses any key', () => {
    const err = catchError(() => planProfileChange([], [], { profiles: ['x'] })) as ValidationError;
    expect(err.code).toBe('UNKNOWN_PROFILE');
    expect(err.message).toContain('declares no optional profiles');
  });

  test('a body that is not { profiles: string[] } is refused', () => {
    for (const body of [undefined, null, [], {}, { profiles: 'metrics' }, { profiles: [1] }]) {
      const err = catchError(() => planProfileChange(PROFILES, [], body)) as ValidationError;
      expect(err.code).toBe('INVALID_PROFILES');
    }
  });

  test('a selected key a newer release dropped is reported as disabled', () => {
    expect(planProfileChange(PROFILES, ['legacy', 'metrics'], { profiles: ['metrics'] })).toEqual({
      selected: ['metrics'],
      enabled: [],
      disabled: ['legacy'],
      changed: true,
    });
  });
});

/**
 * What `docker compose config --format json` renders for `yaml` under the
 * selected profiles: a service with a non-empty `profiles:` list is present
 * when ANY of its profiles is selected, one without is always present. Stands
 * in for Compose in the hermetic tests; the real renderer is exercised below.
 */
function render(yaml: string, selected: readonly string[]): { services: Record<string, unknown> } {
  const doc = parse(yaml) as { services: Record<string, { profiles?: string[] } | null> };
  const on = new Set(selected);
  const services: Record<string, unknown> = {};
  for (const [name, svc] of Object.entries(doc.services)) {
    const profiles = svc?.profiles ?? [];
    if (profiles.length === 0 || profiles.some((p) => on.has(p))) services[name] = svc ?? {};
  }
  return { services };
}

describe('servicesLeavingProfiles', () => {
  const ALL = render(COMPOSE, ['elasticsearch', 'metrics']);
  const RUNNING = ['gitea', 'search', 'exporter'];

  test('returns only services no longer active under the new selection', () => {
    expect(servicesLeavingProfiles(ALL, render(COMPOSE, []), RUNNING)).toEqual(['search', 'exporter']);
    // `exporter` also belongs to metrics, which stays on.
    expect(servicesLeavingProfiles(ALL, render(COMPOSE, ['metrics']), RUNNING)).toEqual(['search']);
    expect(servicesLeavingProfiles(ALL, render(COMPOSE, ['elasticsearch']), RUNNING)).toEqual([]);
  });

  test('a service with no profiles is never removed, and one with no container is not either', () => {
    expect(servicesLeavingProfiles(ALL, render(COMPOSE, []), ['gitea'])).toEqual([]);
    expect(servicesLeavingProfiles(ALL, render(COMPOSE, []), ['gitea', 'exporter'])).toEqual(['exporter']);
  });

  test('a document with no services map is refused, never read as "remove nothing" or "remove everything"', () => {
    expect(() => servicesLeavingProfiles({}, render(COMPOSE, []), RUNNING)).toThrow('no services map');
    expect(() => servicesLeavingProfiles(ALL, undefined, RUNNING)).toThrow('no services map');
  });
});

const execAsync = promisify(exec);
const composeCliOk = await (async () => {
  try {
    const { stdout } = await execAsync('docker compose version --short', { timeout: 15_000 });
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
})();
if (!composeCliOk) {
  console.warn('[#702] `docker compose` CLI unavailable; skipping the real-render check');
}

describe.skipIf(!composeCliOk)('servicesLeavingProfiles over what real `docker compose config` renders', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hola-profile-render-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test('a profile reached through a `<<:` merge key is found (a raw YAML parse misses it)', async () => {
    await writeFile(join(root, 'docker-compose.yml'), [
      'x-ollama: &ollama',
      '  profiles: [ollama]',
      'services:',
      '  web:',
      '    image: busybox:1.36',
      '  ollama:',
      '    <<: *ollama',
      '    image: busybox:1.36',
      '  multi:',
      '    image: busybox:1.36',
      '    profiles: [ollama, gpu]',
      '',
    ].join('\n'));
    const docker = new RealDockerService();
    const declared = ['ollama', 'gpu'];
    const widest = await docker.composeConfig(root, 'hola-702-render', { selected: declared, declared });
    const off = await docker.composeConfig(root, 'hola-702-render', { selected: [], declared });
    const gpuOnly = await docker.composeConfig(root, 'hola-702-render', { selected: ['gpu'], declared });
    expect(widest.success && off.success && gpuOnly.success).toBe(true);
    const running = ['web', 'ollama', 'multi'];
    expect(servicesLeavingProfiles(widest.config, off.config, running).sort()).toEqual(['multi', 'ollama']);
    expect(servicesLeavingProfiles(widest.config, gpuOnly.config, running)).toEqual(['ollama']);
  });
});

describe('Changing profiles on an installed app (#702)', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-profiles-'));
  });

  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  /**
   * Make the mock answer like Compose for {@link COMPOSE}: `config` renders the
   * selected profiles, and `ps` (composeHealth) lists the services `up`
   * created and neither `rm` nor `down` removed since.
   */
  function simulateCompose(docker: MockDockerService): void {
    const present = new Map<string, Set<string>>();
    const projectSet = (n: string) => present.get(n) ?? present.set(n, new Set()).get(n)!;
    docker.composeConfig = async (_p: string, _n: string, profiles?: ComposeProfiles) =>
      ({ success: true, output: '', config: render(COMPOSE, selectedProfilesOf(profiles) ?? []) });
    const up = docker.composeUp.bind(docker);
    docker.composeUp = async (...args: Parameters<MockDockerService['composeUp']>) => {
      const res = await up(...args);
      if (res.success) for (const name of Object.keys(render(COMPOSE, selectedProfilesOf(args[3]) ?? []).services)) projectSet(args[1]).add(name);
      return res;
    };
    const rmService = docker.composeRemoveService.bind(docker);
    docker.composeRemoveService = async (...args: Parameters<MockDockerService['composeRemoveService']>) => {
      const res = await rmService(...args);
      if (res.success) projectSet(args[1]).delete(args[2]);
      return res;
    };
    const down = docker.composeDown.bind(docker);
    docker.composeDown = async (...args: Parameters<MockDockerService['composeDown']>) => {
      const res = await down(...args);
      if (res.success) projectSet(args[1]).clear();
      return res;
    };
    docker.composeHealth = async (n: string) => [...projectSet(n)].map((name) => ({ name, state: 'running' as const, status: 'Up' }));
  }

  function makeSystem(docker = new MockDockerService()) {
    simulateCompose(docker);
    const storage = new RealStorageService({ holaDir: dataRoot });
    const database = new RealDatabaseService(storage);
    const logging = new RealLoggingService(storage);
    const jobs = new RealJobService(database, logging);
    const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    const drafts = new RealDraftService(storage, makeCatalog(), makeValidation());
    const deployments = new RealDeploymentService(storage, jobs, docker, drafts, routing, logging, new MockProvisionerService());
    return { storage, jobs, logging, drafts, deployments, docker };
  }

  async function install(sys: ReturnType<typeof makeSystem>, profiles: string[]) {
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: COMPOSE });
    await sys.drafts.finalizeDraft(draftId);
    const created = await sys.deployments.createFromDraft({ draftId, name: 'gitea', profiles });
    const job = await waitForJob(sys.jobs, created.jobId!);
    expect(job.status).toBe('completed');
    return created.deploymentId;
  }

  function deploymentLog(sys: ReturnType<typeof makeSystem>, id: string): string[] {
    return sys.logging.recentLogs({ kind: 'deployment', id }).map((e) => e.message);
  }

  test('GET reports the declared profiles and the current selection', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    expect(await sys.deployments.getProfiles(id)).toEqual({ declared: PROFILES, selected: ['elasticsearch'] });
  });

  test('disabling a profile removes only its services, then ups the new set; data is not touched', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch', 'metrics']);
    sys.docker.composeCalls.length = 0;
    sys.docker.removalCalls.length = 0;

    const res = await sys.deployments.setProfiles(id, { profiles: ['metrics'] });
    expect(res).toMatchObject({ ok: true, changed: true, selected: ['metrics'], enabled: [], disabled: ['elasticsearch'] });
    expect(res.jobId).toBeDefined();
    const job = await waitForJob(sys.jobs, res.jobId!);
    expect(job.status).toBe('completed');

    // `exporter` also runs under metrics, so only `search` goes.
    expect(sys.docker.removalCalls).toEqual([{ kind: 'service', name: 'search', projectName: expect.any(String) }]);
    // No volume or network removal: a disabled profile's data stays.
    expect(sys.docker.removalCalls.filter((c) => c.kind !== 'service')).toEqual([]);
    expect(sys.docker.composeCalls.filter((c) => c.command === 'down')).toEqual([]);

    const up = sys.docker.composeCalls.filter((c) => c.command === 'up');
    expect(up).toHaveLength(1);
    expect(up[0].profiles).toEqual(['metrics']);
    expect(up[0].declaredProfiles).toEqual(['elasticsearch', 'metrics']);
    // The newly selected set is pulled before `up`.
    expect(sys.docker.composeCalls.map((c) => c.command)).toEqual(['pull', 'up']);

    const detail = await sys.deployments.getDeployment(id);
    expect(detail.status).toBe('running');
    const stored = JSON.parse(await sys.storage.readFileAsString(`deployments/${id}/metadata.json`));
    expect(stored.selectedProfiles).toEqual(['metrics']);

    const log = deploymentLog(sys, id);
    expect(log).toContain('Compose profiles changed: disabled elasticsearch (now: metrics).');
    expect(log).toContain('Stopping and removing search (profile turned off). Its data is kept.');
    expect(log).toContain(`Deployment action 'profiles' completed`);
  });

  test('enabling a profile removes nothing and ups with it selected', async () => {
    const sys = makeSystem();
    const id = await install(sys, []);
    sys.docker.composeCalls.length = 0;

    const res = await sys.deployments.setProfiles(id, { profiles: ['elasticsearch'] });
    expect(res).toMatchObject({ changed: true, enabled: ['elasticsearch'], disabled: [] });
    await waitForJob(sys.jobs, res.jobId!);

    expect(sys.docker.removalCalls).toEqual([]);
    const up = sys.docker.composeCalls.filter((c) => c.command === 'up');
    expect(up.map((c) => c.profiles)).toEqual([['elasticsearch']]);
  });

  test('turning every profile off drops the persisted field and removes both profiled services', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    const res = await sys.deployments.setProfiles(id, { profiles: [] });
    await waitForJob(sys.jobs, res.jobId!);
    expect(sys.docker.removalCalls.map((c) => c.name)).toEqual(['search', 'exporter']);
    const stored = JSON.parse(await sys.storage.readFileAsString(`deployments/${id}/metadata.json`));
    expect(stored.selectedProfiles).toBeUndefined();
  });

  test('an unchanged set does nothing: no job, no write, no compose call', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    sys.docker.composeCalls.length = 0;
    const before = await sys.storage.readFileAsString(`deployments/${id}/metadata.json`);

    const res = await sys.deployments.setProfiles(id, { profiles: ['elasticsearch'] });
    expect(res).toEqual({ ok: true, changed: false, selected: ['elasticsearch'], enabled: [], disabled: [] });
    expect(sys.docker.composeCalls).toEqual([]);
    expect(await sys.storage.readFileAsString(`deployments/${id}/metadata.json`)).toBe(before);
  });

  test('an unknown key is refused before anything is saved', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    await expect(sys.deployments.setProfiles(id, { profiles: ['ollama'] })).rejects.toMatchObject({ code: 'UNKNOWN_PROFILE', status: 400 });
    expect((await sys.deployments.getProfiles(id)).selected).toEqual(['elasticsearch']);
  });

  test('a stopped app saves the change and runs nothing', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    const stop = await sys.deployments.executeAction(id, { action: 'stop' });
    await waitForJob(sys.jobs, stop.jobId!);
    sys.docker.composeCalls.length = 0;

    const res = await sys.deployments.setProfiles(id, { profiles: ['metrics'] });
    expect(res.jobId).toBeUndefined();
    expect(res.warnings).toEqual(['The app is stopped; the new profiles take effect the next time it starts.']);
    expect(sys.docker.composeCalls).toEqual([]);
    expect((await sys.deployments.getDeployment(id)).status).toBe('stopped');

    // The next start brings up the new set.
    const start = await sys.deployments.executeAction(id, { action: 'start' });
    await waitForJob(sys.jobs, start.jobId!);
    expect(sys.docker.composeCalls.filter((c) => c.command === 'up').map((c) => c.profiles)).toEqual([['metrics']]);
  });

  test('an `autoStart: false` app never started saves the change and runs nothing; `start` then brings up the new set (#723)', async () => {
    const sys = makeSystem();
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version: '1.0.0' });
    await sys.drafts.updateDraft(draftId, { composeOverride: COMPOSE });
    await sys.drafts.finalizeDraft(draftId);
    const created = await sys.deployments.createFromDraft({ draftId, name: 'gitea', profiles: ['elasticsearch'], options: { autoStart: false } });
    expect(created.jobId).toBeUndefined();
    const id = created.deploymentId;

    const res = await sys.deployments.setProfiles(id, { profiles: ['metrics'] });
    expect(res.jobId).toBeUndefined();
    expect(res.warnings).toEqual(['The app is stopped; the new profiles take effect the next time it starts.']);
    expect(await sys.jobs.listJobs({ deploymentId: id })).toEqual([]);
    expect(sys.docker.composeCalls).toEqual([]);
    expect((await sys.deployments.getDeployment(id)).status).toBe('stopped');

    const start = await sys.deployments.executeAction(id, { action: 'start' });
    expect((await waitForJob(sys.jobs, start.jobId!)).status).toBe('completed');
    expect(sys.docker.composeCalls.filter((c) => c.command === 'up').map((c) => c.profiles)).toEqual([['metrics']]);
    expect((await sys.deployments.getDeployment(id)).status).toBe('running');
  });

  test('a removal that fails fails the job and marks the deployment errored, in the log', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    sys.docker.failRemoval = (kind, name) => kind === 'service' && name === 'search';
    sys.docker.composeCalls.length = 0;

    const res = await sys.deployments.setProfiles(id, { profiles: [] });
    const job = await waitForJob(sys.jobs, res.jobId!);
    expect(job.status).toBe('failed');
    expect((await sys.deployments.getDeployment(id)).status).toBe('error');
    // `up` never ran with the half-applied change.
    expect(sys.docker.composeCalls.filter((c) => c.command === 'up')).toEqual([]);
    expect(deploymentLog(sys, id).some((m) => m.startsWith(`Deployment action 'profiles' failed: Could not stop and remove search`))).toBe(true);
  });

  test('after a failed removal, sending the same set again re-applies it and converges', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    let failing = true;
    sys.docker.failRemoval = (kind, name) => failing && kind === 'service' && name === 'exporter';

    const first = await sys.deployments.setProfiles(id, { profiles: [] });
    expect((await waitForJob(sys.jobs, first.jobId!)).status).toBe('failed');
    expect((await sys.deployments.getDeployment(id)).status).toBe('error');
    // A plain restart is not a retry of the change: it never removes anything.
    // The same set, sent again, is.
    failing = false;
    sys.docker.removalCalls.length = 0;
    sys.docker.composeCalls.length = 0;
    const retry = await sys.deployments.setProfiles(id, { profiles: [] });
    expect(retry).toMatchObject({ ok: true, changed: false, selected: [], enabled: [], disabled: [] });
    expect(retry.jobId).toBeDefined();
    expect((await waitForJob(sys.jobs, retry.jobId!)).status).toBe('completed');
    // `search` went on the first attempt; `exporter` is what was left running.
    expect(sys.docker.removalCalls.map((c) => c.name)).toEqual(['exporter']);
    expect(sys.docker.composeCalls.filter((c) => c.command === 'up').map((c) => c.profiles)).toEqual([[]]);
    expect((await sys.deployments.getDeployment(id)).status).toBe('running');
    expect(deploymentLog(sys, id)).toContain('Re-applying Compose profiles after a failed change (now: none).');

    // On a healthy app the same set stays a no-op.
    const again = await sys.deployments.setProfiles(id, { profiles: [] });
    expect(again.jobId).toBeUndefined();
  });

  test('a refused pull tears nothing down: removal happens only once the new images are present', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    sys.docker.composePull = async () => ({ success: false, output: 'manifest unknown' });
    sys.docker.removalCalls.length = 0;

    const res = await sys.deployments.setProfiles(id, { profiles: ['metrics'] });
    expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('failed');
    expect(sys.docker.removalCalls).toEqual([]);
    expect((await sys.deployments.getDeployment(id)).status).toBe('error');
  });

  test('a Compose document that cannot be rendered fails the change before anything is removed', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    const real = sys.docker.composeConfig.bind(sys.docker);
    sys.docker.composeConfig = async (p: string, n: string, profiles?: ComposeProfiles) => {
      const sel = selectedProfilesOf(profiles) ?? [];
      // Only the "every profile on" render fails (as `depends_on` on an
      // undefined service would): the containment guard's render still passes.
      if (sel.includes('elasticsearch') && sel.includes('metrics')) return { success: false, output: 'invalid compose project' };
      return real(p, n, profiles);
    };
    sys.docker.removalCalls.length = 0;
    const res = await sys.deployments.setProfiles(id, { profiles: [] });
    expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('failed');
    expect(sys.docker.removalCalls).toEqual([]);
    expect(deploymentLog(sys, id).some((m) => m.includes('Could not resolve the Compose configuration with every profile on'))).toBe(true);
  });

  test('refused with DEPLOYMENT_BUSY while another job holds the deployment', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const docker = new MockDockerService();
    const sys = makeSystem(docker);
    const id = await install(sys, ['elasticsearch']);

    const realUp = docker.composeUp.bind(docker);
    docker.composeUp = async (...args: Parameters<MockDockerService['composeUp']>) => {
      await gate;
      return realUp(...args);
    };
    const restart = await sys.deployments.executeAction(id, { action: 'restart' });
    const busySince = Date.now();
    while (!sys.jobs.isDeploymentBusy(id)) {
      if (Date.now() - busySince > 5000) throw new Error('restart job never started');
      await new Promise((r) => setTimeout(r, 5));
    }
    await expect(sys.deployments.setProfiles(id, { profiles: [] })).rejects.toMatchObject({
      details: { code: 'DEPLOYMENT_BUSY', operation: 'profiles' },
    });
    release();
    await waitForJob(sys.jobs, restart.jobId!);
    expect((await sys.deployments.getProfiles(id)).selected).toEqual(['elasticsearch']);
  });

  /**
   * Hold the deployment's lifecycle lock, as another job would, and let ONE
   * advisory busy check through: the race #712 is about, where the request
   * sees an idle deployment and its job then waits for the lock.
   */
  function holdLockPastBusyCheck(sys: ReturnType<typeof makeSystem>, id: string) {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const held = sys.jobs.runExclusive(id, () => gate);
    const busy = sys.jobs.isDeploymentBusy.bind(sys.jobs);
    sys.jobs.isDeploymentBusy = (d: string) => {
      sys.jobs.isDeploymentBusy = busy;
      return d === id ? false : busy(d);
    };
    return async () => {
      release();
      await held;
    };
  }

  const SAVED_ON_STOP = 'The Compose profile change is saved; the app was stopped after it was queued, so it applies the next time the app starts.';

  test('a stop accepted while the change waits for the lock: the job saves it, starts nothing, and completes (#712)', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    const releaseLock = holdLockPastBusyCheck(sys, id);

    const res = await sys.deployments.setProfiles(id, { profiles: ['metrics'] });
    expect(res.jobId).toBeDefined();
    const stop = await sys.deployments.executeAction(id, { action: 'stop' });
    sys.docker.composeCalls.length = 0;
    sys.docker.removalCalls.length = 0;
    await releaseLock();

    expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('completed');
    expect((await waitForJob(sys.jobs, stop.jobId!)).status).toBe('completed');
    // The profile job ran no pull, no removal and no `up`; only the stop's `down` ran.
    expect(sys.docker.composeCalls.map((c) => c.command)).toEqual(['down']);
    expect(sys.docker.removalCalls).toEqual([]);
    expect((await sys.deployments.getDeployment(id)).status).toBe('stopped');
    const stored = JSON.parse(await sys.storage.readFileAsString(`deployments/${id}/metadata.json`));
    expect(stored.selectedProfiles).toEqual(['metrics']);
    const log = deploymentLog(sys, id);
    expect(log).toContain(SAVED_ON_STOP);
    expect(log).not.toContain('Applying Compose profiles: metrics.');

    // The next start brings up the saved set.
    const start = await sys.deployments.executeAction(id, { action: 'start' });
    expect((await waitForJob(sys.jobs, start.jobId!)).status).toBe('completed');
    expect(sys.docker.composeCalls.filter((c) => c.command === 'up').map((c) => c.profiles)).toEqual([['metrics']]);
  });

  test('a stop accepted and run before the change job is even created: the job still does not restart the app (#712)', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    // The stop lands after the request's checks and before its job exists.
    const createJob = sys.jobs.createJob.bind(sys.jobs);
    let stopJobId: string | undefined;
    sys.jobs.createJob = async (params) => {
      if (params.payload?.action === 'profiles' && !stopJobId) {
        const stop = await sys.deployments.executeAction(id, { action: 'stop' });
        stopJobId = stop.jobId;
        expect((await waitForJob(sys.jobs, stop.jobId!)).status).toBe('completed');
        sys.docker.composeCalls.length = 0;
        sys.docker.removalCalls.length = 0;
      }
      return createJob(params);
    };

    const res = await sys.deployments.setProfiles(id, { profiles: ['metrics'] });
    expect(stopJobId).toBeDefined();
    expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('completed');

    expect(sys.docker.composeCalls).toEqual([]);
    expect(sys.docker.removalCalls).toEqual([]);
    expect((await sys.deployments.getDeployment(id)).status).toBe('stopped');
    expect((await sys.deployments.getProfiles(id)).selected).toEqual(['metrics']);
    expect(deploymentLog(sys, id)).toContain(SAVED_ON_STOP);
  });

  test('a start accepted after that stop: the change applies, since the app is starting again (#712)', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    const releaseLock = holdLockPastBusyCheck(sys, id);

    const res = await sys.deployments.setProfiles(id, { profiles: ['metrics'] });
    const stop = await sys.deployments.executeAction(id, { action: 'stop' });
    const start = await sys.deployments.executeAction(id, { action: 'start' });
    sys.docker.composeCalls.length = 0;
    await releaseLock();

    expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('completed');
    expect((await waitForJob(sys.jobs, stop.jobId!)).status).toBe('completed');
    expect((await waitForJob(sys.jobs, start.jobId!)).status).toBe('completed');
    expect(sys.docker.composeCalls.map((c) => c.command)).toEqual(['pull', 'up', 'down', 'pull', 'up']);
    expect((await sys.deployments.getDeployment(id)).status).toBe('running');
    expect(deploymentLog(sys, id)).not.toContain(SAVED_ON_STOP);
  });

  test('every compose call of an install carries the declared profiles for HOLA_PROFILE_*', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['metrics']);
    const stop = await sys.deployments.executeAction(id, { action: 'stop' });
    await waitForJob(sys.jobs, stop.jobId!);
    const calls = sys.docker.composeCalls.filter((c) => ['pull', 'up', 'down'].includes(c.command));
    expect(calls.map((c) => c.command)).toEqual(['pull', 'up', 'down']);
    for (const c of calls) {
      expect(c.profiles).toEqual(['metrics']);
      expect(c.declaredProfiles).toEqual(['elasticsearch', 'metrics']);
    }
  });
});
