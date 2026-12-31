/**
 * A promote or rollback re-resolves the install's selected Compose profiles
 * against the release it switches to (#711).
 *
 * The pure halves (`resolveProfilesForRelease`, `composeServiceProfiles`,
 * `servicesDepartedWithRelease`) are tested directly; promote and rollback are
 * driven end-to-end in-process through `RealDeploymentService` with the
 * success-simulating `MockDockerService`, as in `profile-change.test.ts`. Here
 * the mock renders the compose file the job actually materialized into the
 * runtime directory, so each release's own services are what `config`, `up`
 * and `ps` see.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse } from 'yaml';
import type { AppProfileConfig } from '@hola/shared';

import { RealDeploymentService } from '../../services/core/deployment';
import { MockProvisionerService } from '../../services/core/provisioner';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService, selectedProfilesOf, type ComposeProfiles } from '../../services/core/docker';
import {
  composeServiceProfiles,
  resolveProfilesForRelease,
  servicesDepartedWithRelease,
} from '../../services/core/profile-change';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const ES: AppProfileConfig = { key: 'elasticsearch', label: 'Elasticsearch' };
const METRICS: AppProfileConfig = { key: 'metrics', label: 'Metrics', default: true };
const OLLAMA: AppProfileConfig = { key: 'ollama', label: 'Ollama', default: true };
const CACHE: AppProfileConfig = { key: 'cache', label: 'Cache' };

const map = (entries: Record<string, string[]>) => new Map(Object.entries(entries));

describe('resolveProfilesForRelease', () => {
  test('keeps declared keys, drops the ones the release no longer declares, and leaves a new default profile off', () => {
    expect(
      resolveProfilesForRelease({
        previousSelected: ['elasticsearch', 'metrics'],
        previousDeclared: ['elasticsearch', 'metrics'],
        nextDeclared: [METRICS, OLLAMA],
      }),
    ).toEqual({ selected: ['metrics'], dropped: ['elasticsearch'], carried: [], offered: ['ollama'] });
  });

  test("the selection follows the new release's declared order", () => {
    expect(
      resolveProfilesForRelease({
        previousSelected: ['metrics', 'elasticsearch'],
        previousDeclared: ['metrics', 'elasticsearch'],
        nextDeclared: [ES, METRICS],
      }).selected,
    ).toEqual(['elasticsearch', 'metrics']);
  });

  test('a declared profile that was not selected stays off and is not offered as new', () => {
    expect(
      resolveProfilesForRelease({
        previousSelected: [],
        previousDeclared: ['elasticsearch', 'metrics'],
        nextDeclared: [ES, METRICS],
      }),
    ).toEqual({ selected: [], dropped: [], carried: [], offered: [] });
  });

  test('an unknown previous manifest offers nothing: no profile can be called new', () => {
    expect(
      resolveProfilesForRelease({
        previousSelected: ['metrics'],
        previousDeclared: undefined,
        nextDeclared: [METRICS, OLLAMA],
      }),
    ).toEqual({ selected: ['metrics'], dropped: [], carried: [], offered: [] });
  });

  test('a new profile that now gates a service the previous release ran is turned on', () => {
    // `redis` ran unprofiled; the new release moved it behind `cache`.
    expect(
      resolveProfilesForRelease({
        previousSelected: [],
        previousDeclared: [],
        nextDeclared: [CACHE, OLLAMA],
        previousCompose: map({ web: [], redis: [] }),
        nextCompose: map({ web: [], redis: ['cache'], ollama: ['ollama'] }),
      }),
    ).toEqual({ selected: ['cache'], dropped: [], carried: ['cache'], offered: ['ollama'] });
  });

  test('a renamed profile is carried: its service ran under the old, selected key', () => {
    expect(
      resolveProfilesForRelease({
        previousSelected: ['ai'],
        previousDeclared: ['ai'],
        nextDeclared: [OLLAMA],
        previousCompose: map({ web: [], ollama: ['ai'] }),
        nextCompose: map({ web: [], ollama: ['ollama'] }),
      }),
    ).toEqual({ selected: ['ollama'], dropped: ['ai'], carried: ['ollama'], offered: [] });
  });

  test('nothing is carried for a service that did not run, or that a kept profile still runs', () => {
    // `search` sat behind an unselected profile; `exporter` stays under `metrics`.
    expect(
      resolveProfilesForRelease({
        previousSelected: ['metrics'],
        previousDeclared: ['elasticsearch', 'metrics'],
        nextDeclared: [METRICS, OLLAMA],
        previousCompose: map({ search: ['elasticsearch'], exporter: ['metrics'] }),
        nextCompose: map({ search: ['ollama'], exporter: ['metrics', 'ollama'] }),
      }),
    ).toEqual({ selected: ['metrics'], dropped: [], carried: [], offered: ['ollama'] });
  });
});

describe('composeServiceProfiles', () => {
  test("reads each service's profiles, through a merge key", () => {
    const yaml = [
      'x-opt: &opt',
      '  profiles: [ollama]',
      'services:',
      '  web:',
      '    image: busybox:1.36',
      '  ollama:',
      '    <<: *opt',
      '    image: busybox:1.36',
      '',
    ].join('\n');
    expect(composeServiceProfiles(yaml)).toEqual(map({ web: [], ollama: ['ollama'] }));
  });

  test('absent, unparsable or service-less text is unknown, not empty', () => {
    expect(composeServiceProfiles(undefined)).toBeUndefined();
    expect(composeServiceProfiles('services: [unclosed')).toBeUndefined();
    expect(composeServiceProfiles('version: "3"\n')).toBeUndefined();
  });
});

describe('servicesDepartedWithRelease', () => {
  const previous = map({ web: [], search: ['elasticsearch'], old: [], exporter: ['metrics'] });
  const widest = { services: { web: {}, exporter: {} } };

  test('returns the profiled services the previous release ran that the new release no longer has and that exist', () => {
    expect(
      servicesDepartedWithRelease(previous, ['elasticsearch', 'metrics'], widest, ['web', 'search', 'old', 'exporter']),
    ).toEqual(['search']);
  });

  test('an unprofiled orphan, a service behind an unselected profile, and an absent container are left alone', () => {
    expect(servicesDepartedWithRelease(previous, ['metrics'], widest, ['web', 'search', 'old'])).toEqual([]);
    expect(servicesDepartedWithRelease(previous, ['elasticsearch'], widest, ['web'])).toEqual([]);
    expect(servicesDepartedWithRelease(undefined, ['elasticsearch'], widest, ['search'])).toEqual([]);
  });

  test('a new document with no services map is refused', () => {
    expect(() => servicesDepartedWithRelease(previous, ['elasticsearch'], {}, ['search'])).toThrow('no services map');
  });
});

// ── Promote and rollback, end-to-end ─────────────────────────────────────────

interface Release {
  profiles: AppProfileConfig[];
  compose: string;
}

const V1: Release = {
  profiles: [ES, METRICS],
  compose: [
    'services:',
    '  gitea:',
    '    image: gitea/gitea:1.22.0',
    '  worker:',
    '    image: gitea/worker:1.0.0',
    '  redis:',
    '    image: redis:7.2.0',
    '  search:',
    '    image: elasticsearch:8.15.0',
    '    profiles: [elasticsearch]',
    '  exporter:',
    '    image: prom/exporter:1.0.0',
    '    profiles: [metrics]',
    '',
  ].join('\n'),
};

// Drops `elasticsearch` (and `search` with it), adds `ollama` (default: true),
// moves `redis` behind a new `cache` profile and `worker` behind `metrics`.
const V2: Release = {
  profiles: [METRICS, OLLAMA, CACHE],
  compose: [
    'services:',
    '  gitea:',
    '    image: gitea/gitea:1.23.0',
    '  worker:',
    '    image: gitea/worker:1.1.0',
    '    profiles: [metrics]',
    '  redis:',
    '    image: redis:7.4.0',
    '    profiles: [cache]',
    '  exporter:',
    '    image: prom/exporter:1.1.0',
    '    profiles: [metrics]',
    '  ollama:',
    '    image: ollama/ollama:0.5.0',
    '    profiles: [ollama]',
    '',
  ].join('\n'),
};

const RELEASES: Record<string, Release> = { '1.0.0': V1, '2.0.0': V2 };

function makeCatalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'Gitea', icon: '🍵' }),
    getVersionDetail: async (_appId: string, version: string) => ({
      defaultEnv: [],
      defaults: { ports: [{ host: 3000, container: 3000, protocol: 'tcp' as const }], volumes: [] },
      profiles: RELEASES[version].profiles,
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
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** What `docker compose config` renders for the runtime file under the selected profiles. */
function renderRuntime(projectPath: string, selected: readonly string[]): { services: Record<string, unknown> } {
  const doc = parse(readFileSync(join(projectPath, 'docker-compose.yml'), 'utf8')) as {
    services: Record<string, { profiles?: string[] } | null>;
  };
  const on = new Set(selected);
  const services: Record<string, unknown> = {};
  for (const [name, svc] of Object.entries(doc.services)) {
    const profiles = svc?.profiles ?? [];
    if (profiles.length === 0 || profiles.some((p) => on.has(p))) services[name] = svc ?? {};
  }
  return { services };
}

describe('Promote and rollback re-resolve the selected profiles (#711)', () => {
  let dataRoot: string;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-release-profiles-'));
  });

  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  /** Containers per project: what `up` created and neither `rm`, `docker rm` nor `down` removed since. */
  const present = new Map<string, Set<string>>();
  const projectSet = (n: string) => present.get(n) ?? present.set(n, new Set()).get(n)!;

  function simulateCompose(docker: MockDockerService): void {
    present.clear();
    docker.composeConfig = async (p: string, _n: string, profiles?: ComposeProfiles) => ({
      success: true,
      output: '',
      config: renderRuntime(p, selectedProfilesOf(profiles) ?? []),
    });
    const up = docker.composeUp.bind(docker);
    docker.composeUp = async (...args: Parameters<MockDockerService['composeUp']>) => {
      const res = await up(...args);
      if (res.success)
        for (const name of Object.keys(renderRuntime(args[0], selectedProfilesOf(args[3]) ?? []).services))
          projectSet(args[1]).add(name);
      return res;
    };
    const rmService = docker.composeRemoveService.bind(docker);
    docker.composeRemoveService = async (...args: Parameters<MockDockerService['composeRemoveService']>) => {
      // `compose rm` can only name a service the file declares.
      const declared = Object.keys(
        (parse(readFileSync(join(args[0], 'docker-compose.yml'), 'utf8')) as { services: object }).services,
      );
      if (!declared.includes(args[2])) {
        return { success: false, output: `no such service: ${args[2]}` };
      }
      const res = await rmService(...args);
      if (res.success) projectSet(args[1]).delete(args[2]);
      return res;
    };
    const rmContainers = docker.removeServiceContainers.bind(docker);
    docker.removeServiceContainers = async (...args: Parameters<MockDockerService['removeServiceContainers']>) => {
      const res = await rmContainers(...args);
      if (res.success) projectSet(args[0]).delete(args[1]);
      return res;
    };
    const down = docker.composeDown.bind(docker);
    docker.composeDown = async (...args: Parameters<MockDockerService['composeDown']>) => {
      const res = await down(...args);
      // `down` removes only the services the selection activates.
      if (res.success)
        for (const name of Object.keys(renderRuntime(args[0], selectedProfilesOf(args[2]) ?? []).services))
          projectSet(args[1]).delete(name);
      return res;
    };
    docker.composeHealth = async (n: string) =>
      [...projectSet(n)].map((name) => ({ name, state: 'running' as const, status: 'Up' }));
  }

  function makeSystem(docker = new MockDockerService()) {
    simulateCompose(docker);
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
    return { storage, jobs, logging, drafts, deployments, docker };
  }
  type System = ReturnType<typeof makeSystem>;

  async function draftFor(sys: System, version: string): Promise<string> {
    const { draftId } = await sys.drafts.createDraft({ appId: 'gitea', version });
    await sys.drafts.updateDraft(draftId, { composeOverride: RELEASES[version].compose });
    await sys.drafts.finalizeDraft(draftId);
    return draftId;
  }

  async function install(sys: System, profiles: string[]): Promise<string> {
    const created = await sys.deployments.createFromDraft({
      draftId: await draftFor(sys, '1.0.0'),
      name: 'gitea',
      profiles,
    });
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
    return created.deploymentId;
  }

  async function promoteTo2(sys: System, id: string) {
    const res = await sys.deployments.promote(id, { draftId: await draftFor(sys, '2.0.0') });
    return { res, job: await waitForJob(sys.jobs, res.jobId!) };
  }

  const log = (sys: System, id: string) => sys.logging.recentLogs({ kind: 'deployment', id }).map((e) => e.message);
  const stored = async (sys: System, id: string) =>
    JSON.parse(await sys.storage.readFileAsString(`deployments/${id}/metadata.json`)).selectedProfiles as
      string[] | undefined;
  const running = (id: string) => [...projectSet(`hola-${id}`)].sort();

  test('promote drops a removed key, removes its service, and leaves a new default profile off', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch', 'metrics']);
    expect(running(id)).toEqual(['exporter', 'gitea', 'redis', 'search', 'worker']);
    sys.docker.composeCalls.length = 0;
    sys.docker.removalCalls.length = 0;

    const { job } = await promoteTo2(sys, id);
    expect(job.status).toBe('completed');

    // `cache` now gates `redis`, which 1.0.0 ran unprofiled: carried on.
    // `ollama` is new and `default: true`, and stays off.
    expect(await stored(sys, id)).toEqual(['metrics', 'cache']);
    expect(await sys.deployments.getProfiles(id)).toEqual({ declared: V2.profiles, selected: ['metrics', 'cache'] });

    // `search` is gone from 2.0.0's compose: removed by container, never by `compose rm`.
    expect(sys.docker.removalCalls).toEqual([{ kind: 'container', name: 'search', projectName: `hola-${id}` }]);
    expect(running(id)).toEqual(['exporter', 'gitea', 'redis', 'worker']);
    expect(running(id)).not.toContain('ollama');

    // Every compose call carries the new selection and 2.0.0's declared profiles.
    const calls = sys.docker.composeCalls.filter((c) => c.command === 'pull' || c.command === 'up');
    expect(calls.map((c) => c.command)).toEqual(['pull', 'up']);
    for (const c of calls) {
      expect(c.profiles).toEqual(['metrics', 'cache']);
      expect(c.declaredProfiles).toEqual(['metrics', 'ollama', 'cache']);
    }

    const lines = log(sys, id);
    expect(lines).toContain(
      "Compose profile 'elasticsearch' is not declared by version 2.0.0; it was turned off. Its containers are removed when the release is deployed; its data is kept.",
    );
    expect(lines).toContain(
      "Compose profile 'cache' is new in version 2.0.0 and was turned on: it runs a service the previous release ran, which would otherwise stop.",
    );
    expect(lines).toContain(
      `New optional profile in version 2.0.0, left off: ollama (Ollama). Turn one on with: hola profiles ${id} --enable <key>`,
    );
    expect(lines).toContain(
      'Stopping and removing search (the previous release ran it for a selected profile; this release no longer has it). Its data is kept.',
    );
    expect((await sys.deployments.getDeployment(id)).status).toBe('running');
  });

  test('promote removes a service the new release moved behind a profile that is not selected', async () => {
    const sys = makeSystem();
    const id = await install(sys, []);
    expect(running(id)).toEqual(['gitea', 'redis', 'worker']);
    sys.docker.removalCalls.length = 0;

    const { job } = await promoteTo2(sys, id);
    expect(job.status).toBe('completed');

    // `worker` is behind `metrics` in 2.0.0, which this install never selected:
    // the #709 check finds it in the rendered documents and `compose rm`s it.
    expect(await stored(sys, id)).toEqual(['cache']);
    expect(sys.docker.removalCalls).toEqual([{ kind: 'service', name: 'worker', projectName: `hola-${id}` }]);
    expect(running(id)).toEqual(['gitea', 'redis']);
    expect(log(sys, id)).toContain(
      'Stopping and removing worker (no selected profile runs it in this release). Its data is kept.',
    );
    expect(log(sys, id)).toContain(
      `New optional profile in version 2.0.0, left off: ollama (Ollama). Turn one on with: hola profiles ${id} --enable <key>`,
    );
  });

  test('a promote whose pull is refused tears nothing down and puts the selection back', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch', 'metrics']);
    sys.docker.composePull = async () => ({ success: false, output: 'manifest unknown' });
    sys.docker.removalCalls.length = 0;

    const { job } = await promoteTo2(sys, id);
    expect(job.status).toBe('failed');
    expect(sys.docker.removalCalls).toEqual([]);
    expect(running(id)).toEqual(['exporter', 'gitea', 'redis', 'search', 'worker']);
    // The promote is reverted (spec 014 FR-003), its profile selection with it.
    const detail = await sys.deployments.getDeployment(id);
    expect(detail.version).toBe('1.0.0');
    expect(await stored(sys, id)).toEqual(['elasticsearch', 'metrics']);
    expect((await sys.deployments.getProfiles(id)).selected).toEqual(['elasticsearch', 'metrics']);
  });

  test('a removal that fails fails the promote before `up`, with the cause in the log', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch']);
    sys.docker.failRemoval = (kind, name) => kind === 'container' && name === 'search';
    sys.docker.composeCalls.length = 0;

    const { job } = await promoteTo2(sys, id);
    expect(job.status).toBe('failed');
    expect(sys.docker.composeCalls.filter((c) => c.command === 'up')).toEqual([]);
    expect((await sys.deployments.getDeployment(id)).status).toBe('error');
    expect(
      log(sys, id).some((m) =>
        m.startsWith(
          `Deployment action 'deploy' failed: Could not stop and remove search, which this release no longer has`,
        ),
      ),
    ).toBe(true);
  });

  test('rollback re-resolves against the release rolled back to: drops what it lacks, leaves what it adds off', async () => {
    const sys = makeSystem();
    const id = await install(sys, ['elasticsearch', 'metrics']);
    expect((await promoteTo2(sys, id)).job.status).toBe('completed');
    const on = await sys.deployments.setProfiles(id, { profiles: ['metrics', 'ollama', 'cache'] });
    expect((await waitForJob(sys.jobs, on.jobId!)).status).toBe('completed');
    expect(running(id)).toEqual(['exporter', 'gitea', 'ollama', 'redis', 'worker']);
    sys.docker.composeCalls.length = 0;
    sys.docker.removalCalls.length = 0;

    const rb = await sys.deployments.rollback(id, {});
    expect((await waitForJob(sys.jobs, rb.jobId)).status).toBe('completed');

    // 1.0.0 declares neither `ollama` nor `cache`; `elasticsearch` is new
    // relative to 2.0.0 and stays off, even though this install once ran it.
    expect(await stored(sys, id)).toEqual(['metrics']);
    expect((await sys.deployments.getDeployment(id)).version).toBe('1.0.0');
    expect(sys.docker.removalCalls).toEqual([{ kind: 'container', name: 'ollama', projectName: `hola-${id}` }]);
    expect(running(id)).toEqual(['exporter', 'gitea', 'redis', 'worker']);
    expect(
      sys.docker.composeCalls.filter((c) => c.command === 'up').map((c) => [c.profiles, c.declaredProfiles]),
    ).toEqual([[['metrics'], ['elasticsearch', 'metrics']]]);

    const lines = log(sys, id);
    for (const key of ['ollama', 'cache']) {
      expect(lines).toContain(
        `Compose profile '${key}' is not declared by version 1.0.0; it was turned off. Its containers are removed when the release is deployed; its data is kept.`,
      );
    }
    expect(lines).toContain(
      `New optional profile in version 1.0.0, left off: elasticsearch (Elasticsearch). Turn one on with: hola profiles ${id} --enable <key>`,
    );
  });

  test('an app without profiles on either side asks Docker nothing extra on promote', async () => {
    const sys = makeSystem();
    const plain: Release = { profiles: [], compose: 'services:\n  gitea:\n    image: gitea/gitea:1.22.0\n' };
    RELEASES['3.0.0'] = plain;
    RELEASES['3.1.0'] = { ...plain, compose: 'services:\n  gitea:\n    image: gitea/gitea:1.23.0\n' };
    try {
      const created = await sys.deployments.createFromDraft({ draftId: await draftFor(sys, '3.0.0'), name: 'gitea' });
      expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');
      let healthCalls = 0;
      const health = sys.docker.composeHealth.bind(sys.docker);
      sys.docker.composeHealth = async (n: string) => {
        healthCalls += 1;
        return health(n);
      };

      const res = await sys.deployments.promote(created.deploymentId, { draftId: await draftFor(sys, '3.1.0') });
      expect((await waitForJob(sys.jobs, res.jobId!)).status).toBe('completed');
      // Exactly two: the checks every job that brings an app up makes, right after `up` (#854) and at its
      // end (#849). Nothing for profiles.
      expect(healthCalls).toBe(2);
      expect(sys.docker.removalCalls).toEqual([]);
      expect(await stored(sys, created.deploymentId)).toBeUndefined();
      expect(
        log(sys, created.deploymentId).some((m) => m.includes('Compose profile') || m.includes('optional profile')),
      ).toBe(false);
    } finally {
      delete RELEASES['3.0.0'];
      delete RELEASES['3.1.0'];
    }
  });
});
