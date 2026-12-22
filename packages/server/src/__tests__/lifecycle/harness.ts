/**
 * Shared wiring for the spec 014 lifecycle fault-injection suite.
 *
 * REAL services (deployment, draft, job queue, storage, routing, validation)
 * on an isolated temp data dir, a catalog stub that lists only the versions a
 * test declares (so "a version the catalog does not list" is a real refusal
 * path, not a stub's choice), and a `MockDockerService` subclass whose exec,
 * pull and up outcomes the test controls. No Docker, no network.
 */

import { BundleUnavailableError } from '../../middleware/error-mapping';
import { RealDeploymentService } from '../../services/core/deployment';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { RealValidationService } from '../../services/core/validation';
import { MockDockerService, type ComposeHealthContainer } from '../../services/core/docker';
import { MockSystemMonitoringService } from '../../services/core/system-monitoring';
import { MockProvisionerService } from '../../services/core/provisioner';
import type { AppUpgradeMeta } from '@hola/shared';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];

export const FIXTURE_COMPOSE =
  'services:\n  fixture:\n    image: busybox:1.36\n    command: ["sh", "-c", "sleep 3600"]\n';

export interface CatalogVersion {
  /** The bundle's compose; `''` models a listed version whose bundle carries none. */
  compose?: string;
  upgrade?: AppUpgradeMeta;
}

/** Catalog stub listing exactly `versions`; anything else is VERSION_NOT_FOUND, as the real catalog says. */
export function makeVersionedCatalog(versions: Record<string, CatalogVersion>): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'Fixture', icon: '🧪' }),
    getVersionDetail: async (appId: string, version: string) => {
      const v = versions[version];
      if (!v) throw new BundleUnavailableError(`VERSION_NOT_FOUND: ${appId}@${version}`, 'VERSION_NOT_FOUND');
      return {
        version,
        channel: 'stable',
        channels: ['stable'],
        defaultEnv: [],
        defaults: { ports: [{ container: 8080, protocol: 'tcp' as const }], volumes: [] },
        composeOverride: v.compose ?? FIXTURE_COMPOSE,
        ...(v.upgrade ? { upgrade: v.upgrade } : {}),
      };
    },
  } as unknown as CatalogArg;
}

/**
 * A Docker engine whose exec/pull/up outcomes a test drives.
 * `execGate` (when set) is awaited by every exec, to hold a hook mid-flight.
 */
export class ControlledDocker extends MockDockerService {
  readonly execs: Array<{ projectName: string; service: string; command: string[] }> = [];
  failExecFor = new Set<string>();
  execGate?: Promise<void>;
  onExec?: (projectName: string) => void;
  pullResult: { success: boolean; output: string } = { success: true, output: 'pulled' };
  upResult: { success: boolean; output: string } = { success: true, output: 'up' };

  override async composeExec(
    projectPath: string,
    projectName: string,
    service: string,
    command: string[],
  ): Promise<{ success: boolean; output: string }> {
    void projectPath;
    this.execs.push({ projectName, service, command });
    this.onExec?.(projectName);
    if (this.execGate) await this.execGate;
    if (this.failExecFor.has(projectName)) return { success: false, output: 'simulated hook failure' };
    return { success: true, output: 'ok' };
  }

  override async composePull(projectPath: string, projectName: string): Promise<{ success: boolean; output: string }> {
    this.composeCalls.push({ command: 'pull', projectPath, projectName });
    return this.pullResult;
  }

  override async composeUp(
    ...args: Parameters<MockDockerService['composeUp']>
  ): Promise<{ success: boolean; output: string }> {
    if (!this.upResult.success) return this.upResult;
    return super.composeUp(...args);
  }
}

export interface LifecycleSystem {
  storage: RealStorageService;
  jobs: RealJobService;
  logging: RealLoggingService;
  docker: ControlledDocker;
  drafts: RealDraftService;
  deployments: RealDeploymentService;
}

export function makeLifecycleSystem(
  dataRoot: string,
  opts: { versions: Record<string, CatalogVersion>; docker?: ControlledDocker; catalog?: CatalogArg },
): LifecycleSystem {
  const docker = opts.docker ?? new ControlledDocker();
  const storage = new RealStorageService({ holaDir: dataRoot });
  const database = new RealDatabaseService(storage);
  const logging = new RealLoggingService(storage);
  const jobs = new RealJobService(database, logging);
  const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
  const validation = new RealValidationService(docker, new MockSystemMonitoringService(), storage, routing);
  const drafts = new RealDraftService(storage, opts.catalog ?? makeVersionedCatalog(opts.versions), validation);
  const deployments = new RealDeploymentService(
    storage,
    jobs,
    docker,
    drafts,
    routing,
    logging,
    new MockProvisionerService(),
  );
  return { storage, jobs, logging, docker, drafts, deployments };
}

/** Poll a job to a terminal state. */
export async function waitForJob(jobs: RealJobService, id: string, timeoutMs = 15_000) {
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (job && (job.status === 'completed' || job.status === 'failed')) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

export async function waitUntil(predicate: () => Promise<boolean> | boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timeout waiting for condition');
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Draft → finalize for `appId@version`; `compose` overrides the bundle's (use `''` to clear it). */
export async function finalizedDraft(
  sys: LifecycleSystem,
  version: string,
  opts?: { appId?: string; compose?: string },
): Promise<string> {
  const { draftId } = await sys.drafts.createDraft({ appId: opts?.appId ?? 'fixture', version });
  if (opts?.compose !== undefined) await sys.drafts.updateDraft(draftId, { composeOverride: opts.compose });
  await sys.drafts.finalizeDraft(draftId);
  return draftId;
}

/** Install `appId@version` and wait for its deploy job. */
export async function installApp(sys: LifecycleSystem, version: string, opts?: { appId?: string; name?: string }) {
  const draftId = await finalizedDraft(sys, version, { appId: opts?.appId });
  const created = await sys.deployments.createFromDraft({ draftId, name: opts?.name ?? opts?.appId ?? 'fixture' });
  if (created.jobId) await waitForJob(sys.jobs, created.jobId);
  return created;
}

/**
 * Crash injection (#672, #792): from now on `method` never returns for this
 * deployment, so the operation stops there with whatever locks it holds, as a
 * server killed at that line would leave the data dir. Nothing of it runs
 * again. Returns whether the line was reached.
 */
export function crashAt(
  sys: LifecycleSystem,
  method: 'promoteRelease' | 'syncReleaseDisplayFields',
  deploymentId: string,
): () => boolean {
  const svc = sys.deployments as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = svc[method].bind(sys.deployments);
  let reached = false;
  svc[method] = (...args: unknown[]) => {
    if (args[0] !== deploymentId) return original(...args);
    reached = true;
    return new Promise(() => undefined);
  };
  return () => reached;
}

/** "Restart" the server on the same data dir; Docker reports `containers` for the deployment's project. */
export async function restartWith(
  dataRoot: string,
  versions: Record<string, CatalogVersion>,
  deploymentId: string,
  containers: ComposeHealthContainer[],
): Promise<LifecycleSystem> {
  const docker = new ControlledDocker();
  docker.healthByProject.set(`hola-${deploymentId}`, containers);
  const next = makeLifecycleSystem(dataRoot, { versions, docker });
  next.deployments.bootHealScheduler = (fn, ms) => {
    void fn;
    void ms;
    const t = setTimeout(() => {}, 1 << 30);
    clearTimeout(t);
    return t;
  };
  await next.deployments.warmUp();
  return next;
}

/** The active-release pointer as persisted. */
export async function persistedPointer(on: LifecycleSystem, deploymentId: string): Promise<string | undefined> {
  return JSON.parse(await on.storage.readFileAsString(`deployments/${deploymentId}/metadata.json`)).currentReleaseId;
}
