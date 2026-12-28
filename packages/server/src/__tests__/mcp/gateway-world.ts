/**
 * A Mock world for the gateway service (spec 002, slice 03): Docker, files, adapter store and the admin
 * socket are Mocks that record the order of the steps that matter. Not a test file.
 */
import type { McpTargetStatus } from '@hola/shared';

import type { DeploymentService } from '../../services/core/deployment';
import { MockDockerService } from '../../services/core/docker';
import type { McpDesiredOptions, McpDesiredTargets } from '../../services/core/mcp/desired';
import { MockMcpAdapterStoreWriter } from '../../services/core/mcp/adapter-store-writer';
import type { McpGatewayAdmin, McpReloadState } from '../../services/core/mcp/admin-client';
import { MockMcpFileStore } from '../../services/core/mcp/files';
import { RealMcpGatewayService, type McpGatewayOptions } from '../../services/core/mcp/gateway';
import { createMockMcpRuntime } from '../../services/core/mcp/runtime';
import type { McpAccessControl, McpRenderProfile, McpRenderTarget } from '../../services/core/mcp/types';

export const T1 = 'aaaaaaaaaa';
export const T2 = 'bbbbbbbbbb';
export const GATEWAY = 'hola-mcp-gateway';

export const target = (targetId: string, ip = '172.30.0.10'): McpRenderTarget => ({
  targetId,
  ip,
  port: 3000,
  path: '/mcp/',
  auth: 'none',
  deploymentId: `dep-${targetId}`,
  endpointId: 'notes',
});
export const status = (targetId: string, state: McpTargetStatus['state'] = 'active'): McpTargetStatus => ({
  targetId,
  deploymentId: `dep-${targetId}`,
  endpointId: 'notes',
  state,
});

/** Records the order of the steps that matter, across every collaborator. */
export class World {
  log: string[] = [];
  files: MockMcpFileStore;
  store = new MockMcpAdapterStoreWriter();
  docker = new MockDockerService();
  targets: McpRenderTarget[] = [target(T1)];
  profiles: McpRenderProfile[] = [{ id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];
  excluded = new Set<string>();
  confirm = true;
  reload: McpReloadState = { synchronized: true, lastError: undefined };
  retained: string[][] = [];
  delays: number[] = [];
  /** Every write of `gateway-state.json`, parsed, in order. */
  stateWrites: Array<Record<string, unknown>> = [];
  onSleep?: (delay: number, n: number) => void;
  gateway!: RealMcpGatewayService;

  constructor() {
    const note = (entry: string) => this.log.push(entry);
    const stateWrites = this.stateWrites;
    this.files = new (class extends MockMcpFileStore {
      override async writeGroupFile(path: string, bytes: Uint8Array | string, gid: number, mode?: number) {
        await super.writeGroupFile(path, bytes, gid, mode);
        if (path.endsWith('/config.yaml')) note('rename');
        if (path.includes('.candidate-')) note('candidate');
      }
      override async writePrivateFile(path: string, bytes: Uint8Array | string) {
        await super.writePrivateFile(path, bytes);
        if (path.endsWith('gateway-state.json')) {
          note('state');
          stateWrites.push(
            JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)) as Record<string, unknown>,
          );
        }
      }
    })();
    const store = this.store;
    for (const m of ['raiseBarrier', 'lowerBarrier', 'barAll'] as const) {
      const original = store[m].bind(store) as (...a: never[]) => Promise<void>;
      (store as unknown as Record<string, unknown>)[m] = async (...args: unknown[]) => {
        note(`${m}(${args.map((a) => JSON.stringify(a)).join(',')})`);
        return (original as (...a: unknown[]) => Promise<void>)(...args);
      };
    }
    for (const op of ['stopContainer', 'startContainer'] as const) {
      const original = this.docker[op].bind(this.docker);
      this.docker[op] = async (container: string) => {
        note(op === 'stopContainer' ? 'stop' : 'start');
        return original(container);
      };
    }
    this.docker.networkSubnetList.set('hola', ['172.20.0.0/16']);
    this.docker.existingNetworks.set('hola', [
      {
        id: 'a',
        name: 'hola-mcp-auth',
        project: 'hola',
        service: 'mcp-auth',
        state: 'running',
        ipv4Address: '172.20.0.9',
        deploymentLabel: undefined,
      },
    ] as never);
    this.docker.onEphemeral = () => {
      this.log.push('validate');
      return undefined;
    };
  }

  build(options: Partial<McpGatewayOptions> = {}): RealMcpGatewayService {
    const rt = createMockMcpRuntime({ files: this.files, adapterStore: this.store });
    (rt as { deps: { docker: unknown } }).deps.docker = this.docker;
    rt.credentials = {
      prepare: async () => ({ ok: true }),
      retain: async (ids) => {
        this.log.push('retain');
        this.retained.push([...ids]);
      },
    };
    rt.access = { renderProfiles: async () => this.profiles } as unknown as McpAccessControl;
    rt.bindDeployments({
      mcpDesiredTargets: async (o?: McpDesiredOptions): Promise<McpDesiredTargets> => ({
        targets: this.targets.filter((t) => !o?.excluded?.has(t.deploymentId)),
        statuses: this.targets.map((t) =>
          o?.excluded?.has(t.deploymentId)
            ? { ...status(t.targetId, 'withdrawn'), reason: 'excluded' as const }
            : status(t.targetId),
        ),
        deploymentIds: this.targets.map((t) => t.deploymentId),
      }),
      networkIsolationMode: () => 'enforce',
    } as unknown as DeploymentService);
    const admin: McpGatewayAdmin = {
      runtime: async () => this.reload,
      hasMarker: async (gen) => {
        if (!this.confirm) return false;
        return (await this.files.read('/data/runtime/mcp/gateway/config.yaml'))?.includes(`hola-mcp-g${gen}`) ?? false;
      },
    };
    this.gateway = new RealMcpGatewayService(rt, admin, {
      image: 'agentgateway:test',
      volumes: { gateway: 'hola-mcp-gateway', secrets: 'hola-mcp-secrets' },
      container: GATEWAY,
      network: 'hola',
      adapter: { container: 'hola-mcp-auth', service: 'mcp-auth' },
      limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
      timings: {
        confirmPollMs: 100,
        confirmBoundMs: 500,
        retryInitialMs: 1000,
        retryMaxMs: 60_000,
        withdrawBoundMs: 60,
      },
      sleep: async (ms) => {
        this.delays.push(ms);
        this.onSleep?.(ms, this.delays.length);
      },
      ...options,
    });
    return this.gateway;
  }

  get config() {
    return this.files.files.get('/data/runtime/mcp/gateway/config.yaml');
  }
  get state() {
    const f = this.files.files.get('/data/config/mcp/gateway-state.json');
    return f ? (JSON.parse(f.content) as Record<string, unknown>) : undefined;
  }
  retryDelays() {
    return this.delays.filter((d) => d !== 100);
  }
}
