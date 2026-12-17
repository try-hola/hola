/**
 * The MCP runtime: the composition point slices 03 (gateway) and 04 (access)
 * plug into (spec 002 foundation).
 *
 * `createMcpRuntime(deps)` builds the file store and the adapter-store writer,
 * then calls the two wiring hooks (`wireGatewayParts`, `wireAccessParts`),
 * which are empty here and owned afterwards by slice 03 and slice 04. A slot
 * a hook leaves absent is reported as `not-built`: nothing is served for it
 * (fail closed, reported, never silent).
 *
 * Boot order (contracts/adapter-store.md § Writer protocol):
 *   writer.load() → gateway.beginBoot() → access.start(loaded) → gateway.start()
 */

import type { DeploymentService } from '../deployment';
import { MockDockerService } from '../docker';
import { RealMcpAdapterStoreWriter } from './adapter-store-writer';
import { MockMcpFileStore, RealMcpFileStore } from './files';
import { wireAccessParts } from './runtime-access';
import { wireGatewayParts } from './runtime-gateway';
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

const NOT_BUILT = { built: false, reason: 'not-built' } as const;

class Runtime implements McpRuntime {
  gateway?: McpGatewayControl;
  access?: McpAccessControl;
  credentials?: McpUpstreamCredentialWriter;
  private boundDeployments?: DeploymentService;
  private booted?: Promise<void>;

  constructor(
    readonly files: McpFileStore,
    readonly adapterStore: McpAdapterStoreWriter,
    readonly paths: McpPaths,
    readonly deps: McpRuntimeDeps,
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
      gateway: this.gateway ? { built: true, status: this.gateway.status() } : NOT_BUILT,
      access: this.access ? { built: true, status: this.access.status() } : NOT_BUILT,
    };
  }

  private async boot(): Promise<void> {
    const loaded = await this.adapterStore.load();
    await this.gateway?.beginBoot();
    await this.access?.start(loaded);
    await this.gateway?.start();
  }
}

/** The production runtime: real files under `deps.dataDir`, the real adapter-store writer. */
export function createMcpRuntime(deps: McpRuntimeDeps): McpRuntime {
  const paths = mcpPaths(deps.dataDir);
  const files = new RealMcpFileStore();
  const rt = new Runtime(files, new RealMcpAdapterStoreWriter(files, paths), paths, deps);
  wireGatewayParts(rt, deps);
  wireAccessParts(rt, deps);
  return rt;
}

/**
 * The Mock runtime for tests and the Mock service graph: in-memory files, no Docker,
 * and no wiring hooks run, so both slots start absent and a test sets the ones it needs.
 */
export function createMockMcpRuntime(overrides: { files?: McpFileStore; adapterStore?: McpAdapterStoreWriter; dataDir?: string } = {}): McpRuntime {
  const dataDir = overrides.dataDir ?? '/data';
  const paths = mcpPaths(dataDir);
  const files = overrides.files ?? new MockMcpFileStore();
  const adapterStore = overrides.adapterStore ?? new RealMcpAdapterStoreWriter(files, paths);
  return new Runtime(files, adapterStore, paths, { dataDir, docker: new MockDockerService() });
}
