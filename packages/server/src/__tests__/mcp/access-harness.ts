/** Shared fixtures for the slice 04 access-service tests (synthetic data only). */
import { RealMcpAdapterStoreWriter } from '../../services/core/mcp/adapter-store-writer';
import { RealMcpAccessService, type McpAccessAuditEvent, type McpAccessDeps } from '../../services/core/mcp/access';
import { MockMcpFileStore } from '../../services/core/mcp/files';
import { MockMcpProviderSwitch } from '../../services/core/mcp/provider-switch';
import { mcpPaths, type McpApplyReason, type McpOAuthProvisioner } from '../../services/core/mcp/types';
import { MockDockerService } from '../../services/core/docker';
import type { DeploymentService } from '../../services/core/deployment';
import { NotFoundError } from '../../middleware/error-mapping';

export const USER_A = '11111111-2222-4333-8444-555555555555';
export const USER_B = '66666666-7777-4888-8999-aaaaaaaaaaaa';
export const TARGET = 'abcdefghij';
export const TARGET2 = 'klmnopqrst';

export interface Harness {
  files: MockMcpFileStore;
  paths: ReturnType<typeof mcpPaths>;
  writer: RealMcpAdapterStoreWriter;
  svc: RealMcpAccessService;
  docker: MockDockerService;
  events: string[];
  audits: McpAccessAuditEvent[];
  applies: McpApplyReason[];
  consents: Map<string, { endpointId: string; targetId: string }[]>;
  clock: { now: Date };
  prov: FakeProvisioner;
  /** Slice 05: the operator switch the access service's restore quarantine writes off. */
  providerSwitch: MockMcpProviderSwitch;
  env: NodeJS.ProcessEnv;
  rebuild(): RealMcpAccessService;
}

export class FakeProvisioner implements McpOAuthProvisioner {
  calls: string[] = [];
  failSetAccess = false;
  failDelete = false;
  async ensureMcpResource(input: { resource: string; redirectUris: string[] }) {
    this.calls.push(`ensure:${input.resource}`);
    return {
      issuer: 'https://auth.example.test/application/o/hola-mcp/',
      applicationSlug: 'hola-mcp',
      clientId: 'hola-mcp-client',
      introspectionClientId: 'hola-mcp-introspection-client',
      introspectionClientSecret: 'synthetic-introspection-secret',
    };
  }
  async setMcpAccess(userUuid: string, member: boolean) {
    this.calls.push(`group:${member ? 'add' : 'remove'}:${userUuid}`);
    if (this.failSetAccess) throw new Error('authentik down');
    return { username: 'alice' };
  }
  async deleteMcpAccessTokens(userUuid: string) {
    this.calls.push(`tokens:delete:${userUuid}`);
    if (this.failDelete) throw new Error('authentik down');
  }
}

export function harness(
  env: NodeJS.ProcessEnv = { HOLA_AUTH_MODE: 'authentik', HOLA_MCP_DOMAIN: 'mcp.example.test' },
): Harness {
  const files = new MockMcpFileStore();
  const paths = mcpPaths('/data');
  const writer = new RealMcpAdapterStoreWriter(files, paths);
  const docker = new MockDockerService();
  docker.existingNetworks.set('hola', [
    {
      id: 'f'.repeat(64),
      name: 'authentik-server',
      project: 'hola',
      service: 'authentik-server',
      state: 'running',
      ipv4Address: '172.20.0.7',
    } as never,
  ]);
  const events: string[] = [];
  const audits: McpAccessAuditEvent[] = [];
  const applies: McpApplyReason[] = [];
  const consents = new Map<string, { endpointId: string; targetId: string }[]>([
    ['dep1', [{ endpointId: 'api', targetId: TARGET }]],
  ]);
  const clock = { now: new Date('2026-06-01T12:00:00Z') };
  const prov = new FakeProvisioner();
  const providerSwitch = new MockMcpProviderSwitch({ hostGate: true });
  const deployments = {
    async getDeployment(id: string) {
      const c = consents.get(id);
      if (!c) throw new NotFoundError(`no ${id}`);
      return { id, mcpConsents: c };
    },
  } as unknown as DeploymentService;
  const origSet = writer.setAccess.bind(writer);
  writer.setAccess = async (a) => {
    events.push('setAccess');
    return origSet(a);
  };
  const build = (): RealMcpAccessService => {
    const deps: McpAccessDeps = {
      files,
      paths,
      adapterStore: writer,
      docker,
      env,
      deployments: () => deployments,
      apply: () => ({
        requestApply: (r) => {
          events.push('requestApply');
          applies.push(r);
        },
      }),
      audit: (e) => {
        events.push('audit');
        audits.push(e);
      },
      onQuarantine: () => providerSwitch.quarantine(),
      now: () => clock.now,
      timerMs: 0,
    };
    const s = new RealMcpAccessService(deps);
    s.attachProvisioner(prov);
    return s;
  };
  const h: Harness = {
    files,
    paths,
    writer,
    svc: build(),
    docker,
    events,
    audits,
    applies,
    consents,
    clock,
    prov,
    providerSwitch,
    env,
    rebuild: () => (h.svc = build()),
  };
  return h;
}

export async function started(env?: NodeJS.ProcessEnv): Promise<Harness> {
  const h = harness(env);
  const loaded = await h.writer.load();
  await h.svc.start(loaded);
  h.events.length = 0;
  h.applies.length = 0;
  return h;
}

export const grantAll = {
  deploymentId: 'dep1',
  endpointId: 'api',
  targetId: TARGET,
  tools: { kind: 'tools' as const, names: ['search'] },
};
