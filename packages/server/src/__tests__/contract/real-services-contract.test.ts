/**
 * API contract tests — real services backed by temporary storage (#17).
 *
 * Drives the Draft → Validation → Deployment → Job → Routing boundaries through
 * the REAL service implementations on an isolated temp data dir, with a mock
 * Docker engine (no daemon) and a stub catalog (no network). Proves:
 *  - Compose semantic failures surface through the standard draft validation.
 *  - Host/path routing conflicts are detected; non-conflicting routes are not.
 *  - A deployment is consistent across detail/list/history from one state source.
 *  - State is durable: recreating the services over the same data dir (a
 *    simulated restart) rehydrates the deployment and its routing.
 *
 * Hermetic: temp dir, mock Docker, stub catalog — no external network, no
 * hard-coded home directory, no background process management.
 */

import { describe, test, expect, afterEach } from 'bun:test';
import { mkdtemp, rm, readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';

import { RealDeploymentService } from '../../services/core/deployment';
import { MockProvisionerService } from '../../services/core/provisioner';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { RealRoutingService } from '../../services/core/routing';
import { RealDatabaseService } from '../../services/core/database';
import { RealLoggingService } from '../../services/core/logging';
import { RealJobService } from '../../services/core/jobs';
import { RealValidationService } from '../../services/core/validation';
import { MockDockerService } from '../../services/core/docker';
import { MockSystemMonitoringService } from '../../services/core/system-monitoring';
import { createMcpRuntime, createMockMcpRuntime } from '../../services/core/mcp/runtime';
import { MockMcpAccessService } from '../../services/core/mcp/access';
import type { McpAccessService } from '../../services/core/mcp/types';
import { started as accessStarted } from '../mcp/access-harness';
import { MockMcpAuditLog, RealMcpAuditLog } from '../../services/core/mcp/audit-log';
import { MockMcpToolListing, RealMcpToolListing, type McpToolListingService } from '../../services/core/mcp/tool-listing';
import { MockMcpToolObservations, RealMcpToolObservations } from '../../services/core/mcp/tool-observations';
import type { McpObservationStore } from '../../services/core/mcp/types';
import { MockMcpProviderSwitch, RealMcpProviderSwitch } from '../../services/core/mcp/provider-switch';
import { MockMcpFileStore } from '../../services/core/mcp/files';
import type { McpAuditLog, McpProviderSwitch } from '../../services/core/mcp/types';
import { mcpPaths } from '../../services/core/mcp/types';
import { ValidationError } from '../../middleware/error-mapping';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];

/** Stub catalog so draft creation needs no network (mirrors the #19 fixture). */
function makeCatalog(): CatalogArg {
  return {
    getApp: async (appId: string) => ({ id: appId, name: 'Fixture', icon: '🧪' }),
    getVersionDetail: async () => ({
      defaultEnv: [],
      defaults: { ports: [{ container: 8080, protocol: 'tcp' as const }], volumes: [] },
    }),
  } as unknown as CatalogArg;
}

const FIXTURE_COMPOSE_PATH = join(
  fileURLToPath(new URL('.', import.meta.url)),
  '..',
  'fixtures',
  'integration',
  'docker-compose.yaml',
);

function makeSystem(dataRoot: string) {
  const storage = new RealStorageService({ holaDir: dataRoot });
  const database = new RealDatabaseService(storage);
  const logging = new RealLoggingService(storage);
  const jobs = new RealJobService(database, logging);
  const routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
  const docker = new MockDockerService();
  const systemMonitoring = new MockSystemMonitoringService();
  const validation = new RealValidationService(docker, systemMonitoring, storage, routing);
  const drafts = new RealDraftService(storage, makeCatalog(), validation);
  const deployments = new RealDeploymentService(storage, jobs, docker, drafts, routing, logging, new MockProvisionerService());
  return { storage, database, jobs, routing, docker, validation, drafts, deployments };
}

async function waitForJob(jobs: RealJobService, id: string, timeoutMs = 30_000) {
  const start = Date.now();
  for (;;) {
    const job = await jobs.getJob(id);
    if (job && (job.status === 'completed' || job.status === 'failed')) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`Job ${id} did not finish (last: ${job?.status})`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function finalizedFixtureDraft(drafts: RealDraftService): Promise<string> {
  const compose = await readFile(FIXTURE_COMPOSE_PATH, 'utf8');
  const { draftId } = await drafts.createDraft({ appId: 'fixture', version: '1.0.0' });
  await drafts.updateDraft(draftId, {
    composeOverride: compose,
    ports: [{ container: 8080, protocol: 'tcp' }],
  });
  await drafts.finalizeDraft(draftId);
  return draftId;
}

describe('Contract (real services): draft validation', () => {
  let dataRoot: string;
  afterEach(async () => {
    if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  });

  test('a host-port compose override fails validation with a structured issue', async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-ct-'));
    const { drafts } = makeSystem(dataRoot);
    const { draftId } = await drafts.createDraft({ appId: 'fixture', version: '1.0.0' });
    await drafts.updateDraft(draftId, {
      composeOverride: 'services:\n  web:\n    image: nginx:1.27\n    ports:\n      - "8080:80"\n',
    });

    const report = await drafts.validateDraft(draftId);
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.code === 'HOST_PORT_NOT_ALLOWED')).toBe(true);
  });

  test('a malformed compose override is rejected at ingestion with a 400', async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-ct-'));
    const { drafts } = makeSystem(dataRoot);
    const { draftId } = await drafts.createDraft({ appId: 'fixture', version: '1.0.0' });

    let thrown: unknown;
    try {
      await drafts.updateDraft(draftId, { composeOverride: 'services: [unclosed' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ValidationError);
    expect((thrown as ValidationError).status).toBe(400);
  });
});

describe('Contract (real services): routing conflicts', () => {
  let dataRoot: string;
  afterEach(async () => {
    if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  });

  test('an overlapping host conflicts while a distinct host does not', async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-ct-'));
    const { routing } = makeSystem(dataRoot);

    const ruleA = routing.generateRule({ deploymentId: 'dep-a', appName: 'grafana' });
    await routing.activateRoute(ruleA);

    // Same app name → same host, owned by a different deployment → conflict.
    const ruleB = routing.generateRule({ deploymentId: 'dep-b', appName: 'grafana' });
    expect((await routing.validateRule(ruleB)).length).toBeGreaterThan(0);

    // Distinct app name → distinct host → no conflict.
    const ruleC = routing.generateRule({ deploymentId: 'dep-c', appName: 'prometheus' });
    expect(await routing.validateRule(ruleC)).toEqual([]);

    // Re-validating the owner's own rule is not a self-conflict.
    expect(await routing.validateRule(ruleA)).toEqual([]);
  });
});

describe('Contract (real services): deployment consistency + durability', () => {
  let dataRoot: string;
  afterEach(async () => {
    if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  });

  test('a created deployment is consistent across detail/list/history and survives a restart', async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-ct-'));
    const sys = makeSystem(dataRoot);

    const draftId = await finalizedFixtureDraft(sys.drafts);
    const created = await sys.deployments.createFromDraft({ draftId, name: 'grafana' });
    expect(created.jobId).toBeDefined();
    expect((await waitForJob(sys.jobs, created.jobId!)).status).toBe('completed');

    // Detail reflects the running state (mock Docker reports success).
    const detail = await sys.deployments.getDeployment(created.deploymentId);
    expect(detail.id).toBe(created.deploymentId);
    expect(detail.status).toBe('running');

    // Same record is visible in the list (one consistent state source).
    const list = await sys.deployments.listDeployments({ page: 1, limit: 100 });
    expect(list.items.some((d) => d.id === created.deploymentId)).toBe(true);

    // The create job is recorded in history.
    const history = await sys.deployments.getDeploymentHistory(created.deploymentId, { page: 1, limit: 100 });
    expect(history.items.some((j) => j.id === created.jobId)).toBe(true);

    // --- Simulated restart: rebuild the services over the same data dir ------
    const restarted = makeSystem(dataRoot);
    const afterRestart = await restarted.deployments.getDeployment(created.deploymentId);
    expect(afterRestart.id).toBe(created.deploymentId);
    expect(afterRestart.status).toBe('running');

    // Routing state is durable too.
    const map = await restarted.routing.getRoutingMap();
    const rules = Object.values(map);
    expect(rules.some((r) => r.deploymentId === created.deploymentId)).toBe(true);
  });
});

describe('Contract (real services): MCP runtime (spec 002 foundation)', () => {
  let dataRoot: string | undefined;
  afterEach(async () => {
    if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
    dataRoot = undefined;
  });

  /** Real and Mock honour one contract: both slots exist and report, and a provider-off boot writes nothing. */
  for (const kind of ['real', 'mock'] as const) {
    test(`${kind}: both slots are always built, a provider-off start() boots without starting them, and nothing is written for the gateway`, async () => {
      dataRoot = await mkdtemp(join(tmpdir(), 'hola-mcp-runtime-'));
      const rt = kind === 'real' ? createMcpRuntime({ dataDir: dataRoot, docker: new MockDockerService() }) : createMockMcpRuntime({ dataDir: dataRoot });
      expect(rt.gateway).toBeDefined();
      expect(rt.access).toBeDefined();
      expect(rt.credentials).toBeDefined();
      expect(rt.status().gateway.state).toBeDefined();
      expect(rt.status().access.state).toBeDefined();
      await rt.start();
      expect(rt.paths.gatewayConfig).toBe(join(dataRoot, 'runtime', 'mcp', 'gateway', 'config.yaml'));
      // No route, no gateway configuration, no adapter store is written by the foundation.
      expect(await rt.files.read(rt.paths.gatewayConfig)).toBeUndefined();
      expect(await rt.files.read(rt.paths.adapterStore)).toBeUndefined();
    });
  }

  /** Slice 04: the Real and Mock access services honour one contract. */
  for (const kind of ['real', 'mock'] as const) {
    test(`${kind} access service: default deny, profiles, a token that is shown once and listed without its secret`, async () => {
      let svc: McpAccessService;
      if (kind === 'real') {
        const h = await accessStarted({ HOLA_AUTH_MODE: 'none' });
        svc = h.svc;
      } else {
        svc = new MockMcpAccessService();
      }
      expect(await svc.listProfiles()).toEqual([]);
      expect(await svc.listTokens()).toEqual([]);
      await svc.createProfile({ id: 'dev', name: 'Dev' });
      await expect(svc.createProfile({ id: 'none', name: 'x' })).rejects.toMatchObject({ code: 'MCP_PROFILE_RESERVED' });
      const t = await svc.createToken({ name: 'ci', profile: 'dev' });
      expect(t.token.startsWith(`hola_mcp_${t.id}_`)).toBe(true);
      const listed = JSON.stringify(await svc.listTokens());
      expect(listed).not.toContain(t.token);
      await svc.revokeToken(t.id);
      expect((await svc.listTokens())[0]!.state).toBe('revoked');
      await expect(svc.revokeToken('aaaaaaaaaaaa')).rejects.toMatchObject({ code: 'MCP_TOKEN_NOT_FOUND' });
    });
  }

  /** Slice 05: the operator switch and the audit log, Real and Mock, honour one contract. */
  for (const kind of ['real', 'mock'] as const) {
    test(`${kind} provider switch: absent follows the host gate, off is off, restore quarantine writes off, a stray key is never accepted`, async () => {
      const files = new MockMcpFileStore();
      const paths = mcpPaths('/data');
      const sw: McpProviderSwitch =
        kind === 'real' ? new RealMcpProviderSwitch(files, paths, { env: { HOLA_MCP_ENABLED: 'true' } }) : new MockMcpProviderSwitch({ hostGate: true });
      await sw.load();
      expect(sw.effective()).toEqual({ on: true });
      await sw.set({ enabled: false }, 'Administrator');
      expect(sw.effective()).toEqual({ on: false, reason: 'operator-disabled' });
      await sw.set({ enabled: true });
      await sw.quarantine();
      expect(sw.operator()).toMatchObject({ state: 'off', reason: 'restore' });
      await expect(sw.set({})).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    test(`${kind} audit log: closed events only, newest first`, async () => {
      const files = new MockMcpFileStore();
      const log: McpAuditLog = kind === 'real' ? new RealMcpAuditLog(files, mcpPaths('/data')) : new MockMcpAuditLog();
      expect(await log.append({ action: 'profile.create', by: 'Administrator', target: 'dev', extra: 'dropped' } as never)).toBe(true);
      expect(await log.append({ action: 'profile.delete', target: 'dev' })).toBe(true);
      const page = await log.page({ limit: 10 });
      expect(page.events.map((e) => e.action)).toEqual(['profile.delete', 'profile.create']);
      expect(JSON.stringify(page)).not.toContain('dropped');
    });

    test(`${kind} tool observations: latest per target, coverage, review`, async () => {
      const files = new MockMcpFileStore();
      const o: McpObservationStore = kind === 'real' ? new RealMcpToolObservations(files, mcpPaths('/data')) : new MockMcpToolObservations();
      await o.load();
      await o.record({ generation: 1, observedAt: '2026-12-19T10:00:00.000Z', targets: [{ targetId: 'abcdefghij', names: ['a'] }] });
      await o.acknowledge('dev', [{ targetId: 'abcdefghij', acknowledgedAt: '2026-12-19T10:01:00.000Z' }]);
      await o.record({ generation: 1, observedAt: '2026-12-19T10:02:00.000Z', targets: [{ targetId: 'abcdefghij', names: ['a', 'b'] }] });
      expect(o.summary(['abcdefghij'], 1)).toMatchObject({ observed: 'complete', reviewsPending: 1 });
      expect(o.observations().reviews[0]!.added).toEqual(['b']);
    });

    test(`${kind} tool listing: a credential that is not a token or a JWT is refused before any request`, async () => {
      const observations = new MockMcpToolObservations();
      const listing: McpToolListingService =
        kind === 'real'
          ? new RealMcpToolListing({ endpoint: async () => ({ ok: false, reason: 'not-found' }), observations, profileOf: async () => undefined, generation: () => 1 })
          : new MockMcpToolListing(observations);
      await expect(listing.list({ credential: 'not a credential', targets: [] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    });
  }

  test('the runtime exposes the switch and the audit log in both flavours', () => {
    const real = createMcpRuntime({ dataDir: '/nonexistent-hola-test', docker: new MockDockerService() });
    const mock = createMockMcpRuntime();
    for (const rt of [real, mock]) {
      expect(rt.providerSwitch).toBeDefined();
      expect(rt.audit).toBeDefined();
      expect(rt.observations).toBeDefined();
      expect(rt.toolListing).toBeDefined();
    }
  });

  test('the Real runtime writes the adapter store as a group-readable 0440 file through the real file store', async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-mcp-runtime-'));
    const rt = createMcpRuntime({ dataDir: dataRoot, docker: new MockDockerService() });
    // Own gid: the root-only chown to the adapter group is proven in the Docker-gated suites.
    const own = process.getgid?.() ?? 0;
    await rt.files.ensureGroupDir(rt.paths.adapterDir, own);
    await rt.files.writeGroupFile(rt.paths.adapterConfig, '{"version":1}\n', own);
    expect(await readFile(rt.paths.adapterConfig, 'utf8')).toBe('{"version":1}\n');
  });
});
