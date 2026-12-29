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

import { getLogger } from '../../../lib/logger';
import type { DeploymentService } from '../deployment';
import { resolveMcpProvider } from '../mcp-aggregation';
import { MockDockerService } from '../docker';
import { McpAccessError } from './access-store';
import { RealMcpAdapterStoreWriter } from './adapter-store-writer';
import { MockMcpAuditLog, RealMcpAuditLog } from './audit-log';
import { MockMcpFileStore, RealMcpFileStore } from './files';
import { MockMcpAccessService } from './access';
import { MockMcpProviderSwitch, RealMcpProviderSwitch } from './provider-switch';
import { MockMcpGatewayService } from './gateway';
import { buildAccessParts } from './runtime-access';
import { buildGatewayParts } from './runtime-gateway';
import { buildListingParts } from './runtime-listing';
import { MockMcpToolListing, type McpToolListingService } from './tool-listing';
import { MockMcpToolObservations } from './tool-observations';
import { MockMcpUpstreamCredentials } from './upstream-credentials';
import {
  mcpPaths,
  type McpAccessControl,
  type McpAdapterStoreWriter,
  type McpAdapterStoreV1,
  type McpAuditLog,
  type McpFileStore,
  type McpGatewayControl,
  type McpObservationStore,
  type McpPaths,
  type McpProviderSwitch,
  type McpRuntime,
  type McpRuntimeDeps,
  type McpRuntimeStatus,
  type McpSetEnabledResult,
  type McpUpstreamCredentialWriter,
} from './types';

class Runtime implements McpRuntime {
  gateway!: McpGatewayControl;
  access!: McpAccessControl;
  credentials!: McpUpstreamCredentialWriter;
  observations?: McpObservationStore;
  toolListing?: McpToolListingService;
  private boundDeployments?: DeploymentService;
  private booted?: Promise<void>;
  /** What `adapterStore.load()` returned at boot, kept for a start after an operator enable. */
  private loadedStore: McpAdapterStoreV1 | undefined;
  private accessStarted = false;
  private readonly listeners = new Set<() => void>();
  private serial: Promise<unknown> = Promise.resolve();
  private readonly log = getLogger().child({ service: 'McpRuntime' });

  constructor(
    readonly files: McpFileStore,
    readonly adapterStore: McpAdapterStoreWriter,
    readonly paths: McpPaths,
    readonly deps: McpRuntimeDeps,
    /** The host gate: whether the slots exist to start at all (the Mock runtime says it itself). */
    private readonly hostGate: boolean,
    readonly providerSwitch: McpProviderSwitch,
    readonly audit: McpAuditLog,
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

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notifyChange(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        this.log.warn('An MCP change listener failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private async boot(): Promise<void> {
    await this.providerSwitch.load();
    await this.observations?.load();
    this.loadedStore = await this.adapterStore.load();
    if (!this.hostGate) return;
    // With the operator switch off the access service still starts (profiles and tokens stay
    // manageable) and every profile stays barred; only the gateway is not started.
    await this.gateway.beginBoot();
    await this.access.start(this.loadedStore);
    this.accessStarted = true;
    // Off at boot (or quarantined by the restore check just above) is the state the disable sequence
    // leaves: the gateway is stopped, so a periodic, attachment or access `requestApply` runs no pass
    // that would apply a configuration and lower the bars while the operator has MCP off.
    if (this.providerSwitch.effective().on) await this.gateway.start();
    else await this.gateway.stop();
    this.notifyChange();
  }

  /** Disable and enable sequences (D05-2); one at a time. */
  setEnabled(on: boolean, by?: string, options: { recordOnly?: boolean } = {}): Promise<McpSetEnabledResult> {
    const run = this.serial.then(() => (on ? this.enable(by, options.recordOnly === true) : this.disable(by)));
    this.serial = run.catch(() => undefined);
    return run;
  }

  private async disable(by?: string): Promise<McpSetEnabledResult> {
    // Already off (the host gate or the operator): nothing to bar, withhold or stop a second time.
    if (!this.providerSwitch.effective().on) return { changed: false, recorded: false };
    await this.providerSwitch.set({ enabled: false }, by);
    this.notifyChange();
    // Barred before the route is withheld: every credential gets 503 from the adapter whatever the gateway still serves.
    try {
      await this.adapterStore.barAll(this.gateway.status().desiredGeneration + 1);
    } catch (error) {
      this.log.warn('Could not bar every MCP profile while disabling; the gateway is stopped regardless', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    (this.gateway as { setRoute?: (r: { state: 'emitted' | 'withheld'; reason?: string }) => void }).setRoute?.({
      state: 'withheld',
      reason: 'provider-disabled',
    });
    await this.gateway.stop();
    await this.boundDeployments?.requestMcpReconcile?.();
    this.notifyChange();
    return { changed: true, recorded: true };
  }

  /** `MCP_LEGACY_ISOLATION`: neither turning MCP on nor recording it as on is accepted under legacy isolation. */
  private refuseUnderLegacyIsolation(): void {
    const deployments = this.boundDeployments as { networkIsolationMode?: () => string } | undefined;
    if (this.hostGate && deployments?.networkIsolationMode?.() === 'legacy') {
      throw new McpAccessError(
        'MCP_LEGACY_ISOLATION',
        'MCP aggregation cannot be enabled while app network isolation is legacy.',
        409,
        undefined,
        { action: 'Set HOLA_APP_NETWORK_ISOLATION=enforce and run `hola update`' },
      );
    }
  }

  private async enable(by?: string, recordOnly = false): Promise<McpSetEnabledResult> {
    if (this.providerSwitch.effective().on) {
      // Already on: re-running the boot order would bar every profile for nothing. With no switch
      // recorded the host gate alone turned MCP on; record the operator's choice and do nothing else (#820).
      if (this.providerSwitch.operator().state !== 'absent') return { changed: false, recorded: false };
      // The recording is an enable like any other: refused where the full sequence would be.
      this.refuseUnderLegacyIsolation();
      // Conditional and atomic in the switch's queue: a switch written since the check above (a
      // restore quarantine, an exposure change, the boot-time load) is left as it is.
      if (!(await this.providerSwitch.recordOnIfAbsent(by))) return { changed: false, recorded: false };
      this.notifyChange();
      return { changed: false, recorded: true };
    }
    // The state moved since the caller looked: it runs the whole enable itself, in its own order.
    if (recordOnly) return { changed: false, recorded: false };
    this.refuseUnderLegacyIsolation();
    await this.providerSwitch.set({ enabled: true }, by);
    // The boot order again; the bars lower only after a confirmed apply.
    await this.gateway.beginBoot();
    if (!this.accessStarted) {
      await this.access.start(this.loadedStore);
      this.accessStarted = true;
    }
    await this.gateway.start();
    await this.boundDeployments?.requestMcpReconcile?.();
    this.notifyChange();
    return { changed: true, recorded: true };
  }
}

/** The production runtime: real files under `deps.dataDir`, the real adapter-store writer. */
export function createMcpRuntime(deps: McpRuntimeDeps): McpRuntime {
  const paths = mcpPaths(deps.dataDir);
  const files = new RealMcpFileStore();
  const env = deps.env ?? process.env;
  const rt = new Runtime(
    files,
    new RealMcpAdapterStoreWriter(files, paths),
    paths,
    deps,
    resolveMcpProvider(env.HOLA_MCP_ENABLED).enabled,
    new RealMcpProviderSwitch(files, paths, { env }),
    new RealMcpAuditLog(files, paths),
  );
  buildGatewayParts(rt, deps);
  buildAccessParts(rt, deps);
  buildListingParts(rt, deps);
  return rt;
}

/**
 * The Mock runtime for tests and the Mock service graph: in-memory files, no Docker, and Mock
 * slots (recording gateway, in-memory access, no-op credentials) that a test replaces when it
 * needs the real ones. Boot starts the slots only with `enabled: true`.
 */
export function createMockMcpRuntime(
  overrides: {
    files?: McpFileStore;
    adapterStore?: McpAdapterStoreWriter;
    dataDir?: string;
    enabled?: boolean;
    providerSwitch?: McpProviderSwitch;
    audit?: McpAuditLog;
  } = {},
): McpRuntime {
  const dataDir = overrides.dataDir ?? '/data';
  const paths = mcpPaths(dataDir);
  const files = overrides.files ?? new MockMcpFileStore();
  const adapterStore = overrides.adapterStore ?? new RealMcpAdapterStoreWriter(files, paths);
  const enabled = overrides.enabled ?? false;
  const rt = new Runtime(
    files,
    adapterStore,
    paths,
    { dataDir, docker: new MockDockerService() },
    enabled,
    overrides.providerSwitch ?? new MockMcpProviderSwitch({ hostGate: enabled }),
    overrides.audit ?? new MockMcpAuditLog(),
  );
  rt.gateway = new MockMcpGatewayService();
  rt.access = new MockMcpAccessService();
  rt.credentials = new MockMcpUpstreamCredentials();
  const observations = new MockMcpToolObservations();
  rt.observations = observations;
  rt.toolListing = new MockMcpToolListing(observations);
  return rt;
}
