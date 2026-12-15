/**
 * Backup-broker fixture for the spec 014 lock/ownership tests: real services,
 * a catalog where every app accepts `backup@1` with the given participations,
 * a lazily installed consented provider, and an exec spy whose hooks a test can
 * hold mid-flight or fail.
 */
import { RealDeploymentService } from '../../services/core/deployment';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService } from '../../services/core/docker';
import { NoneProvisionerService } from '../../services/core/provisioner';
import type { AppBackupDeclaration } from '@hola/shared';
import { waitForJob } from './harness';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

export const COMPOSE = 'services:\n  app:\n    image: nginx:1.27\n';
export const PROVIDER_APP = 'broker-provider';

export const PG_BACKUP: AppBackupDeclaration = {
  preHook: { service: 'db', command: ['sh', '-c', 'pg_dump -U app app > /backups/app.sql'] },
  postHook: { service: 'db', command: ['rm', '-f', '/backups/app.sql'] },
};

export class HookSpy extends MockDockerService {
  readonly hookExecs: Array<{ projectName: string; phase: 'pre' | 'post'; service: string }> = [];
  failPreFor = new Set<string>();
  failServices = new Set<string>();
  /** Awaited inside every matching exec, to hold a hook mid-flight. */
  gate?: { phase: 'pre' | 'post'; project?: string; until: Promise<void>; entered: () => void };

  override async composeExec(
    projectPath: string,
    projectName: string,
    service: string,
    command: string[],
  ): Promise<{ success: boolean; output: string }> {
    void projectPath;
    const phase: 'pre' | 'post' = command.join(' ').includes('pg_dump') ? 'pre' : 'post';
    this.hookExecs.push({ projectName, phase, service });
    const g = this.gate;
    if (g && g.phase === phase && (!g.project || projectName.includes(g.project))) {
      g.entered();
      await g.until;
    }
    if ((phase === 'pre' && [...this.failPreFor].some((f) => projectName.includes(f))) || this.failServices.has(service)) {
      return { success: false, output: 'FATAL: simulated dump failure' };
    }
    return { success: true, output: `[spy] ${phase} ${service}` };
  }

  ran(phase: 'pre' | 'post', deploymentId?: string): number {
    return this.hookExecs.filter((e) => e.phase === phase && (!deploymentId || e.projectName.includes(deploymentId))).length;
  }
}

function makeCatalog(backup: AppBackupDeclaration): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: appId, icon: '📦' }),
    getVersionDetail: async (appId: string) =>
      appId === PROVIDER_APP
        ? { defaultEnv: [], defaults: { ports: [], volumes: [] }, provides: ['backup@1'], composeOverride: COMPOSE }
        : { defaultEnv: [], defaults: { ports: [], volumes: [] }, accepts: ['backup@1'], backup, composeOverride: COMPOSE },
  } as unknown as CatalogArg;
}

const validation = {
  validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
  preflightCheck: async () => ({ ok: true, checks: [] }),
} as unknown as ValidationArg;

export function makeBrokerSystem(dataRoot: string, docker: HookSpy, backup: AppBackupDeclaration = PG_BACKUP) {
  const storage = new RealStorageService({ holaDir: dataRoot });
  const database = new RealDatabaseService(storage);
  const logging = new RealLoggingService(storage);
  const jobs = new RealJobService(database, logging);
  const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
  const drafts = new RealDraftService(storage, makeCatalog(backup), validation);
  const deployments = new RealDeploymentService(storage, jobs, docker, drafts, routing, logging, new NoneProvisionerService());

  let providerId: Promise<string> | undefined;
  const provider = () => {
    providerId ??= (async () => {
      const { draftId } = await drafts.createDraft({ appId: PROVIDER_APP, version: '1.0.0' });
      await drafts.finalizeDraft(draftId);
      const created = await deployments.createFromDraft({ draftId, name: PROVIDER_APP, grants: ['backup@1'] });
      await waitForJob(jobs, created.jobId!);
      return created.deploymentId;
    })();
    return providerId;
  };

  const install = async (appId: string) => {
    const { draftId } = await drafts.createDraft({ appId, version: '1.0.0' });
    await drafts.finalizeDraft(draftId);
    const created = await deployments.createFromDraft({ draftId, name: appId });
    await waitForJob(jobs, created.jobId!);
    return created.deploymentId;
  };

  return {
    storage, jobs, logging, drafts, deployments, install, provider,
    prepare: async () => deployments.prepareContractBackup(await provider()),
    finalize: async () => deployments.finalizeContractBackup(await provider()),
    brokerState: async (): Promise<Record<string, unknown>> =>
      (await storage.fileExists('config/backup-broker.json'))
        ? (JSON.parse(await storage.readFileAsString('config/backup-broker.json')) as Record<string, unknown>)
        : {},
  };
}

/** Replace the prepare-expiry timer with a capture the test fires by hand. */
export function captureExpiry(deployments: RealDeploymentService): Array<{ fn: () => void; ms: number }> {
  const captured: Array<{ fn: () => void; ms: number }> = [];
  deployments.prepareExpiryScheduler = (fn, ms) => {
    captured.push({ fn, ms });
    const handle = setTimeout(() => {}, 2 ** 30);
    handle.unref?.();
    return handle;
  };
  return captured;
}
