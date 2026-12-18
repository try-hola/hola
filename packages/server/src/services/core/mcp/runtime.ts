/**
 * The MCP runtime: the composition point slices 03 (gateway) and 04 (access)
 * plug into (spec 002 foundation).
 *
 * `createMcpRuntime(deps)` builds the file store and the adapter-store writer,
 * then builds the gateway slot (`buildGatewayParts`, slice 03) and the access
 * and credential slots (`buildAccessParts`, slice 04). All three are always
 * present. With the provider off (`HOLA_MCP_ENABLED` not `true`) the runtime
 * never starts them: boot reads the adapter store and stops, so no file is
 * written, no barrier is raised and no route is published.
 *
 * Boot order (contracts/adapter-store.md § Writer protocol):
 *   writer.load() → gateway.beginBoot() → access.start(loaded) → gateway.start()
 */

import type { DeploymentService } from '../deployment';
import { resolveMcpProvider } from '../mcp-aggregation';
import { MockDockerService } from '../docker';
import { RealMcpAdapterStoreWriter } from './adapter-store-writer';
import { MockMcpFileStore, RealMcpFileStore } from './files';
import { MockMcpAccessService } from './access';
import { MockMcpGatewayService } from './gateway';
import { buildAccessParts } from './runtime-access';
import { buildGatewayParts } from './runtime-gateway';
import { MockMcpUpstreamCredentials } from './upstream-credentials';
import {
  mcpPaths,
  type McpAccessControl,
  type McpAdapterStoreWriter,
  type McpFileStore,
  type McpGatewayControl,
  type McpPaths,
  type McpRuntime,
  type McpRuntimeDeps,
  type McpRuntimeStatus,
  type McpUpstreamCredentialWriter,
} from './types';

class Runtime implements McpRuntime {
  gateway!: McpGatewayControl;
  access!: McpAccessControl;
  credentials!: McpUpstreamCredentialWriter;
  private boundDeployments?: DeploymentService;
  private booted?: Promise<void>;

  constructor(
    readonly files: McpFileStore,
    readonly adapterStore: McpAdapterStoreWriter,
    readonly paths: McpPaths,
    readonly deps: McpRuntimeDeps,
    /** Whether boot starts the slots (the provider switch; the Mock runtime says it itself). */
    private readonly enabled: boolean,
  ) {}

  bindDeployments(deployments: DeploymentService): void {
    this.boundDeployments = deployments;
  }

  deployments(): DeploymentService | undefined {
    return this.boundDeployments;
  }

  /** Once per server lifetime; a failed boot may be retried. */
  start(): Promise<void> {
    if (!this.booted) {
      this.booted = this.boot().catch((error) => {
        this.booted = undefined;
        throw error;
      });
    }
    return this.booted;
  }

  status(): McpRuntimeStatus {
    return {
      gateway: this.gateway.status(),
      access: this.access.status(),
    };
  }

  private async boot(): Promise<void> {
    const loaded = await this.adapterStore.load();
    if (!this.enabled) return;
    await this.gateway.beginBoot();
    await this.access.start(loaded);
    await this.gateway.start();
  }
}

/** The production runtime: real files under `deps.dataDir`, the real adapter-store writer. */
export function createMcpRuntime(deps: McpRuntimeDeps): McpRuntime {
  const paths = mcpPaths(deps.dataDir);
  const files = new RealMcpFileStore();
  const rt = new Runtime(files, new RealMcpAdapterStoreWriter(files, paths), paths, deps, resolveMcpProvider((deps.env ?? process.env).HOLA_MCP_ENABLED).enabled);
  buildGatewayParts(rt, deps);
  buildAccessParts(rt, deps);
  return rt;
}

/**
 * The Mock runtime for tests and the Mock service graph: in-memory files, no Docker, and Mock
 * slots (recording gateway, in-memory access, no-op credentials) that a test replaces when it
 * needs the real ones. Boot starts the slots only with `enabled: true`.
 */
export function createMockMcpRuntime(overrides: { files?: McpFileStore; adapterStore?: McpAdapterStoreWriter; dataDir?: string; enabled?: boolean } = {}): McpRuntime {
  const dataDir = overrides.dataDir ?? '/data';
  const paths = mcpPaths(dataDir);
  const files = overrides.files ?? new MockMcpFileStore();
  const adapterStore = overrides.adapterStore ?? new RealMcpAdapterStoreWriter(files, paths);
  const rt = new Runtime(files, adapterStore, paths, { dataDir, docker: new MockDockerService() }, overrides.enabled ?? false);
  rt.gateway = new MockMcpGatewayService();
  rt.access = new MockMcpAccessService();
  rt.credentials = new MockMcpUpstreamCredentials();
  return rt;
}
