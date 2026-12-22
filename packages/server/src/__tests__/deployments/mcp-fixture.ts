/**
 * Shared harness for the spec 002 slice 02 deployment tests: Real draft and
 * deployment services over a temp data root, Mock Docker, and a catalog stub
 * whose one app declares MCP endpoints. Not a test file (no `.test.`), so
 * `bun test` never collects it.
 */
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { RealDeploymentService } from '../../services/core/deployment';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { MockDockerService } from '../../services/core/docker';
import { NoneProvisionerService } from '../../services/core/provisioner';
import { MockMcpAggregationService } from '../../services/core/mcp-aggregation';
import { RealValidationService } from '../../services/core/validation';
import { MockSystemMonitoringService } from '../../services/core/system-monitoring';
import { projectNetworkName } from '../../services/core/compose-network';
import type { McpRuntime } from '../../services/core/mcp/types';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

/** A value no log, record or payload may ever contain. */
export const MCP_SECRET_VALUE = 'tok-9f3c1d7a-do-not-leak-0b52e6a1';
/** The gateway's address on `hola` in the Mock Docker (`platformUp`). */
export const MCP_GATEWAY_HOLA_IP = '172.18.0.40';

export interface McpAppDef {
  /** Per-version overrides of this definition (a release that moves, drops or adds an endpoint). */
  versions?: Record<string, Partial<Omit<McpAppDef, 'versions'>>>;
  compose: string;
  mcp?: unknown;
  accepts?: string[];
  defaultEnv?: unknown[];
}

const endpoint = (over: Record<string, unknown> = {}) => ({
  id: 'notes',
  transport: 'streamable-http',
  service: 'api',
  port: 3000,
  path: '/mcp/{bank}/',
  params: { bank: { env: 'APP_BANK' } },
  auth: { mode: 'bearer', secretEnv: 'APP_MCP_TOKEN' },
  ...over,
});

export const ENV = (token = MCP_SECRET_VALUE, bank = 'default') => [
  { key: 'APP_MCP_TOKEN', value: token, isSecret: true, type: 'string' },
  { key: 'APP_BANK', value: bank, isSecret: false, type: 'string' },
];

const COMPOSE = ['services:', '  web:', '    image: nginx:1.27', '  api:', '    image: nginx:1.27', ''].join('\n');

export const MCP_APPS: Record<string, McpAppDef> = {
  // One valid endpoint (`notes`) and one the compose cannot honour (`broken`).
  'mcp-app': {
    compose: COMPOSE,
    accepts: ['mcp@1'],
    defaultEnv: ENV(),
    mcp: [
      endpoint(),
      endpoint({ id: 'broken', service: 'missing', path: '/x/', params: undefined, auth: { mode: 'none' } }),
    ],
    versions: {
      // The endpoint's path moves: any change to what a consent froze is a widening.
      '2.0.0': { mcp: [endpoint({ path: '/v2/mcp/{bank}/' })] },
      // The endpoint is gone and another appears.
      '3.0.0': { mcp: [endpoint({ id: 'other', path: '/other/', params: undefined, auth: { mode: 'none' } })] },
      // A second endpoint is added next to the unchanged first.
      '4.0.0': {
        mcp: [endpoint(), endpoint({ id: 'tools', path: '/tools/', params: undefined, auth: { mode: 'none' } })],
      },
      // No longer accepts mcp@1 at all.
      '5.0.0': { accepts: [], mcp: undefined },
      // The endpoint moves to another service of the same compose.
      '6.0.0': { mcp: [endpoint({ service: 'web' })] },
    },
  },
  // Declares the block but not `mcp@1`: nothing registers.
  'mcp-no-accepts': { compose: COMPOSE, defaultEnv: ENV(), mcp: [endpoint()] },
  // Two valid endpoints.
  'mcp-two': {
    compose: COMPOSE,
    accepts: ['mcp@1'],
    defaultEnv: ENV(),
    mcp: [endpoint(), endpoint({ id: 'tools', path: '/tools/', params: undefined, auth: { mode: 'none' } })],
  },
  // A pilot-shaped bundle (slice 06): the bearer secret is `required` and `generate`d, so it is empty until
  // the install wizard (or CLI) fills it, and the endpoint can resolve only after that.
  'mcp-generated': {
    compose: COMPOSE,
    accepts: ['mcp@1'],
    defaultEnv: [
      { key: 'APP_MCP_TOKEN', value: '', isSecret: true, required: true, generate: { kind: 'hex', length: 32 } },
      { key: 'APP_BANK', value: 'default', isSecret: false, type: 'string', required: true },
    ],
    mcp: [endpoint()],
  },
  // No MCP at all.
  'plain-app': { compose: COMPOSE },
};

const validation = {
  validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
  preflightCheck: async () => ({ ok: true, checks: [] }),
} as unknown as ValidationArg;

function catalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: appId, icon: '📦' }),
    getVersionDetail: async (appId: string, version?: string) => {
      const base = MCP_APPS[appId];
      const def = base && version && base.versions?.[version] ? { ...base, ...base.versions[version] } : base;
      return {
        defaultEnv: def?.defaultEnv ?? [],
        defaults: { ports: [], volumes: [] },
        ingressService: 'web',
        ...(def?.accepts ? { accepts: def.accepts } : {}),
        ...(def?.mcp ? { mcp: def.mcp } : {}),
      };
    },
  } as unknown as CatalogArg;
}

export async function waitForJob(jobs: RealJobService, id: string | undefined, timeoutMs = 5000) {
  if (!id) return undefined;
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (job && (job.status === 'completed' || job.status === 'failed')) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

export interface McpSystem {
  dataRoot: string;
  storage: RealStorageService;
  jobs: RealJobService;
  drafts: RealDraftService;
  deployments: RealDeploymentService;
  docker: MockDockerService;
  logging: RealLoggingService;
  mcp: MockMcpAggregationService;
  cleanup(): Promise<void>;
  /** A second service over the same storage, Docker and provider (a server restart): its start-up pass runs. */
  restart(): Promise<RealDeploymentService>;
  /**
   * A new server process over the same data dir, Docker and provider, with its OWN job queue (the
   * old process's queue may still hold a deployment lock it will never release): its start-up pass runs.
   */
  restartProcess(): Promise<{ deployments: RealDeploymentService; jobs: RealJobService }>;
  /** A second service over the same storage, Docker and provider that has NOT loaded anything yet (a server that just started). */
  unloaded(): RealDeploymentService;
  /** The platform containers exist on this host (Traefik and the MCP gateway). */
  platformUp(): void;
  /** One running container of `service` is on the deployment's default network. */
  serviceRunning(deploymentId: string, service?: string, over?: Record<string, unknown>): void;
  /** Draft + finalize one app (no deployment yet). */
  finalized(appId: string, version?: string): Promise<string>;
  /** Install an app; resolves once its deploy job has finished. */
  install(appId: string, request?: Record<string, unknown>): Promise<{ deploymentId: string; jobId?: string }>;
  /** Draft + finalize `appId` and promote it onto `deploymentId`. */
  promote(deploymentId: string, appId: string, version: string, request?: Record<string, unknown>): Promise<unknown>;
}

/**
 * `validation: 'real'` runs finalize through the REAL validation service (required params, enum, pattern,
 * strict compose), so a test can prove what finalize refuses; the default stub accepts every draft.
 */
export async function makeMcpSystem(
  env: {
    isolation?: 'enforce' | 'legacy';
    provider?: boolean;
    runtime?: McpRuntime;
    validation?: 'stub' | 'real';
  } = {},
): Promise<McpSystem> {
  const dataRoot = await mkdtemp(join(tmpdir(), 'hola-mcp-'));
  const previous = process.env.HOLA_APP_NETWORK_ISOLATION;
  if (env.isolation) process.env.HOLA_APP_NETWORK_ISOLATION = env.isolation;
  const storage = new RealStorageService({ holaDir: dataRoot });
  const database = new RealDatabaseService(storage);
  const logging = new RealLoggingService(storage);
  const jobs = new RealJobService(database, logging);
  const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
  const docker = new MockDockerService();
  const drafts = new RealDraftService(
    storage,
    catalog(),
    env.validation === 'real'
      ? new RealValidationService(docker, new MockSystemMonitoringService(), storage, routing)
      : validation,
  );
  const mcp = new MockMcpAggregationService();
  mcp.provider = env.provider ?? false;
  mcp.isolation = env.isolation ?? 'enforce';
  const deployments = new RealDeploymentService(
    storage,
    jobs,
    docker,
    drafts,
    routing,
    logging,
    new NoneProvisionerService(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    mcp,
    env.runtime,
  );
  // The constructor resolved the isolation mode; the env var is no longer needed.
  if (previous === undefined) delete process.env.HOLA_APP_NETWORK_ISOLATION;
  else process.env.HOLA_APP_NETWORK_ISOLATION = previous;

  const finalized = async (appId: string, version = '1.0.0') => {
    const { draftId } = await drafts.createDraft({ appId, version });
    await drafts.updateDraft(draftId, { composeOverride: MCP_APPS[appId]!.compose });
    await drafts.finalizeDraft(draftId);
    return draftId;
  };
  return {
    dataRoot,
    storage,
    jobs,
    drafts,
    deployments,
    docker,
    logging,
    mcp,
    cleanup: () => rm(dataRoot, { recursive: true, force: true }),
    finalized,
    async restart() {
      const next = new RealDeploymentService(
        storage,
        jobs,
        docker,
        drafts,
        routing,
        logging,
        new NoneProvisionerService(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mcp,
        env.runtime,
      );
      await next.listDeployments({});
      await next.networkIsolationStarted();
      return next;
    },
    async restartProcess() {
      const nextJobs = new RealJobService(new RealDatabaseService(storage), logging);
      const next = new RealDeploymentService(
        storage,
        nextJobs,
        docker,
        drafts,
        new RealRoutingService(storage, { baseDomain: 'local.hola' }),
        logging,
        new NoneProvisionerService(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mcp,
        env.runtime,
      );
      await next.listDeployments({});
      await next.networkIsolationStarted();
      return { deployments: next, jobs: nextJobs };
    },
    unloaded() {
      return new RealDeploymentService(
        storage,
        jobs,
        docker,
        drafts,
        routing,
        logging,
        new NoneProvisionerService(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mcp,
        env.runtime,
      );
    },
    platformUp() {
      for (const name of ['traefik', 'hola-mcp-gateway'])
        if (!docker.containerAttachments.has(name)) docker.containerAttachments.set(name, new Set());
      // The gateway's own endpoint on `hola`: the MCP route addresses it by this IP (#779).
      const hola = docker.existingNetworks.get('hola') ?? [];
      if (!hola.some((c) => c.name === 'hola-mcp-gateway'))
        hola.push({
          id: 'hola-mcp-gateway-id',
          name: 'hola-mcp-gateway',
          project: 'hola',
          service: 'mcp-gateway',
          state: 'running',
          ipv4Address: MCP_GATEWAY_HOLA_IP,
        });
      docker.existingNetworks.set('hola', hola);
    },
    serviceRunning(deploymentId, service = 'api', over = {}) {
      const network = projectNetworkName(deploymentId, 'default');
      const held = docker.existingNetworks.get(network) ?? [];
      held.push({
        id: `${service}-${deploymentId}-id`,
        name: `hola-${deploymentId}-${service}-1`,
        project: `hola-${deploymentId}`,
        service,
        state: 'running',
        ipv4Address: '172.30.0.10',
        deploymentLabel: deploymentId,
        ...over,
      });
      docker.existingNetworks.set(network, held);
    },
    async install(appId, request = {}) {
      const draftId = await finalized(appId);
      const created = await deployments.createFromDraft({ draftId, name: appId, ...request });
      await waitForJob(jobs, created.jobId);
      await deployments.settleMcpReconciles();
      return created;
    },
    async promote(deploymentId, appId, version, request = {}) {
      const draftId = await finalized(appId, version);
      return deployments.promote(deploymentId, { draftId, ...request });
    },
  };
}
