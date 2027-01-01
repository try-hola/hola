/**
 * MCP aggregation: the types, constants and interfaces slices 03 (gateway) and
 * 04 (auth adapter, access) agree on (spec 002; plan.md § Shared foundation).
 *
 * Everything here is data or an interface. The shapes follow
 * `specs/002-mcp-aggregation/contracts/` exactly: `gateway-config.md` (renderer
 * input), `adapter-store.md` (the adapter's files and the writer protocol) and
 * `mcp-access-service.md` (the access service). A change to a shape is a
 * change to that contract, made in the same commit.
 *
 * Nothing here holds a secret value.
 */

import { join } from 'node:path';

import type {
  McpAuditEvent,
  McpExposure,
  McpGatewayStatus,
  McpProfile,
  McpProfileGrant,
  McpProviderUpdate,
  McpStatusResponse,
  McpSubjectBinding,
  McpTokenCreated,
  McpTokenMetadata,
  McpToolCoverage,
  McpToolObservations,
} from '@hola/shared';

import type { HealthCheckable } from '../types';
import type { McpTargetLedger } from './target-ledger';
import type { McpToolListingService } from './tool-listing';
import type { DeploymentService } from '../deployment';
import type { DockerService } from '../docker';

// ---------------------------------------------------------------------------
// Identities, ports and volumes (contracts/gateway-config.md § Secret file layout)
// ---------------------------------------------------------------------------

/** The gateway container's uid and primary gid. */
export const MCP_GATEWAY_UID = 65532;
export const MCP_GATEWAY_GID = 65532;
/** The auth adapter's uid and primary gid. */
export const MCP_ADAPTER_UID = 65533;
export const MCP_ADAPTER_GID = 65533;
/** Supplementary group `hola-mcp-gw`: the gateway reads its credential files through it. */
export const MCP_GATEWAY_GROUP_GID = 64990;
/** Supplementary group `hola-mcp-auth`: the adapter reads its store files through it. */
export const MCP_ADAPTER_GROUP_GID = 64991;

export const MCP_GATEWAY_PORT = 3000;
export const MCP_ADAPTER_PORT = 9001;

/** The five named volumes, with the fixed names the server passes to `--validate-only` runs. */
export const MCP_VOLUMES = {
  gateway: 'hola-mcp-gateway',
  secrets: 'hola-mcp-secrets',
  adapter: 'hola-mcp-adapter',
  usage: 'hola-mcp-usage',
  sockets: 'hola-mcp-sockets',
} as const;

/** Directory and file modes of the per-consumer-group layout (layout B). */
export const MCP_GROUP_DIR_MODE = 0o2750;
export const MCP_GROUP_FILE_MODE = 0o440;
export const MCP_PRIVATE_FILE_MODE = 0o600;

/** The Compose project and network the platform's own services live on. */
export const MCP_PLATFORM_NETWORK = 'hola';
export const MCP_PLATFORM_PROJECT = 'hola';

/** The auth adapter's container name (`HOLA_MCP_AUTH_CONTAINER`, default `hola-mcp-auth`). */
export function resolveMcpAuthContainer(raw: string | undefined = process.env.HOLA_MCP_AUTH_CONTAINER): string {
  return raw?.trim() || 'hola-mcp-auth';
}

/** Absolute server-side paths of everything MCP keeps, derived from the data directory. */
export interface McpPaths {
  /** `<data>/runtime/mcp`, `root 0700`. */
  root: string;
  gatewayDir: string;
  /** The rendered configuration the gateway reads. */
  gatewayConfig: string;
  secretsDir: string;
  adapterDir: string;
  adapterStore: string;
  adapterConfig: string;
  adapterIntrospectionSecret: string;
  usageDir: string;
  usageFile: string;
  socketsDir: string;
  adminSocket: string;
  /** `<data>/config/mcp`: Hola's own state (never mounted into a container). */
  stateDir: string;
  access: string;
  /** The persisted Authentik cleanup queue (FR-057, hola#747). */
  oauthCleanup: string;
  targetLedger: string;
  gatewayState: string;
  /** Slice 05: the operator switch (`provider.json`, D05-1). */
  providerSwitch: string;
  /** Slice 05: the control-plane audit ring (`audit.jsonl`, D05-11). */
  audit: string;
  /** Slice 05: the latest tool listings and all-tools reviews (D05-7). */
  toolObservations: string;
}

export function mcpPaths(dataDir: string): McpPaths {
  const root = join(dataDir, 'runtime', 'mcp');
  const stateDir = join(dataDir, 'config', 'mcp');
  const adapterDir = join(root, 'adapter');
  const socketsDir = join(root, 'sockets');
  return {
    root,
    gatewayDir: join(root, 'gateway'),
    gatewayConfig: join(root, 'gateway', 'config.yaml'),
    secretsDir: join(root, 'secrets'),
    adapterDir,
    adapterStore: join(adapterDir, 'store.json'),
    adapterConfig: join(adapterDir, 'config.json'),
    adapterIntrospectionSecret: join(adapterDir, 'introspection.secret'),
    usageDir: join(root, 'usage'),
    usageFile: join(root, 'usage', 'usage.json'),
    socketsDir,
    adminSocket: join(socketsDir, 'admin.sock'),
    stateDir,
    access: join(stateDir, 'access.json'),
    oauthCleanup: join(stateDir, 'oauth-cleanup.json'),
    targetLedger: join(stateDir, 'target-ledger.json'),
    gatewayState: join(stateDir, 'gateway-state.json'),
    providerSwitch: join(stateDir, 'provider.json'),
    audit: join(stateDir, 'audit.jsonl'),
    toolObservations: join(stateDir, 'tool-observations.json'),
  };
}

// ---------------------------------------------------------------------------
// Grammars (contracts/adapter-store.md § Types, mcp-access-service.md)
// ---------------------------------------------------------------------------

export const MCP_RESERVED_PROFILE_NONE = 'none';
/** `none` and `hola-*` are reserved on top of this grammar. */
export const MCP_PROFILE_ID = /^[a-z][a-z0-9-]{0,31}$/;
export const MCP_TOKEN_ID = /^[a-z2-7]{12}$/;
export const MCP_TOKEN = /^hola_mcp_([a-z2-7]{12})_([A-Za-z0-9_-]{43})$/;
/**
 * The MCP tool-name grammar; the renderer embeds names in CEL string literals. The CLI and the dashboard
 * use `MCP_TOOL_NAME_PATTERN` from `@hola/shared`. This module cannot load that package at runtime (the
 * adapter's import boundary), so it keeps the same literal, and `mcp/tool-name-grammar.test.ts` fails if
 * the two ever differ (#763).
 */
export const MCP_TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

/** `sha256:` + 64 lowercase hex. */
export type Sha256Ref = `sha256:${string}`;

// ---------------------------------------------------------------------------
// Renderer input (contracts/gateway-config.md § Renderer input)
// ---------------------------------------------------------------------------

export interface McpRenderInput {
  /** Monotonic; rendered as the `mcp` route's name `hola-mcp-g<generation>` (the confirmation marker). */
  generation: number;
  /** IPv4 subnets of the `hola` network, read from Docker at render time; empty → no render. */
  frontCidrs: string[];
  /** The adapter's IPv4 address on `hola`, read at render time (FR-059); never a name. */
  adapter: { ip: string; port: typeof MCP_ADAPTER_PORT };
  /** RFC 9728 document; absent (HOLA_AUTH_MODE=none, or OAuth not provisioned) → no PRM route. */
  prm?: { resource: string; authorizationServers: string[]; scopesSupported: ['hola:mcp'] };
  limits: { rateLimitPerMinute: number; responseIdleTimeoutSeconds: number };
  /** Desired targets whose address (and, for bearer, credential file) is in hand this pass. */
  targets: McpRenderTarget[];
  /** From McpProfileSource (slice 04). Grants naming a target absent from `targets` are not rendered. */
  profiles: McpRenderProfile[];
}

export interface McpRenderTarget {
  /** `[a-z2-7]{10,12}`; rendered as the target name and the tool prefix. */
  targetId: string;
  /** IPv4 read from the service's own endpoint this pass (D02-7, FR-059). */
  ip: string;
  port: number;
  /** Concrete path from the consented snapshot. */
  path: string;
  /** `bearer` → `backendAuth.key.file /run/secrets/hola-mcp/<targetId>.token`. */
  auth: 'none' | 'bearer';
  /** Status and audit only; never rendered. */
  deploymentId: string;
  /** Status and audit only; never rendered. */
  endpointId: string;
}

export type McpRenderToolScope = { kind: 'all' } | { kind: 'tools'; names: string[] };

export interface McpRenderProfile {
  id: string;
  grants: { targetId: string; tools: McpRenderToolScope }[];
}

// ---------------------------------------------------------------------------
// Adapter files (contracts/adapter-store.md § Types)
// ---------------------------------------------------------------------------

export interface McpAdapterStoreV1 {
  version: 1;
  /** Monotonic per write; the adapter logs it with each decision. */
  revision: number;
  /**
   * The canonical store this projection was made from: `access.json`'s `epoch` and `revision`.
   * Ignored by the adapter; read by Hola at start-up to detect a restored `access.json`.
   */
  source: { epoch: string; revision: number };
  /** Sorted by id. */
  tokens: McpStoreToken[];
  /** Sorted by subject. */
  subjects: McpStoreSubject[];
  /** Every existing profile id, sorted. A token or subject naming another id resolves to `none`. */
  profiles: string[];
  /** The withdrawal barrier (FR-052): sorted by profile, at most one entry per profile. */
  barred: McpStoreBar[];
}

export interface McpStoreToken {
  /** `MCP_TOKEN_ID`. */
  id: string;
  /** sha256 of the `<secret>` part as presented (43 ASCII chars), never of the id. */
  verifier: Sha256Ref;
  /** `MCP_PROFILE_ID`. */
  profile: string;
  /** RFC 3339 UTC, always present. */
  expiresAt: string;
  revoked: boolean;
}

export interface McpStoreSubject {
  /** sha256 of the OAuth `sub` (the Authentik user UUID). */
  subject: Sha256Ref;
  profile: string;
}

export interface McpStoreBar {
  profile: string;
  /** The candidate generation whose confirmation lifts this bar. */
  generation: number;
  /** RFC 3339 UTC. */
  since: string;
}

export interface McpAdapterConfigV1 {
  version: 1;
  /** `https://<HOLA_MCP_DOMAIN>/.well-known/oauth-protected-resource/mcp`; absent → no `resource_metadata` in challenges. */
  resourceMetadataUrl?: string;
  /** Absent under `HOLA_AUTH_MODE=none` or before provisioning: every JWT gets `401 oauth-unavailable`. */
  oauth?: {
    /** Exact `iss` (per-provider issuer). */
    issuer: string;
    /** `https://<HOLA_MCP_DOMAIN>/mcp`. */
    audience: string;
    scope: 'hola:mcp';
    /** Built from Authentik's IP on `hola`, read by Hola (FR-059 applied to the adapter too). */
    jwksUrl: string;
    introspectionUrl: string;
    /** The public MCP client id (what MCP clients sign in with). */
    clientId: string;
    /**
     * The client introspection requests authenticate as; absent → `clientId`. From Authentik
     * 2025.12 a confidential provider the MCP provider federates with, since Authentik
     * answers a public client's introspection with `active: false`.
     */
    introspectionClientId?: string;
    /** 0–2000. */
    introspectionCacheMs: number;
    /** 500–3000. */
    introspectionTimeoutMs: number;
  };
}

export interface McpAdapterUsageV1 {
  version: 1;
  /** token id → last use, truncated to the minute (RFC 3339 UTC). */
  lastUsed: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Slice 05: the operator switch and the audit log
// ---------------------------------------------------------------------------

/** Why MCP is not effectively on. */
export type McpOffReason = 'not-installed' | 'operator-disabled' | 'operator-switch-unreadable';

/** What `McpRuntime.setEnabled` did (#820). */
export interface McpSetEnabledResult {
  /** The effective state changed. */
  changed: boolean;
  /** The operator switch was written (and the route audits it). */
  recorded: boolean;
}

/**
 * The operator's switch over the host gate (`config/mcp/provider.json`, D05-1). Reads are
 * synchronous over what `load()` and the last `set()` established, so "is MCP on" is one cheap
 * answer for every reader. Unreadable means off, never on.
 */
export interface McpProviderSwitch {
  /** Read the file once at start-up (and again on demand); never throws. */
  load(): Promise<void>;
  hostGate(): McpStatusResponse['hostGate'];
  operator(): McpStatusResponse['operatorSwitch'];
  /** `hostGate && operator switch is not off or unreadable`. */
  effective(): { on: boolean; reason?: McpOffReason };
  /** Whether the OPERATOR half allows MCP (the host gate is read live by the aggregation service). */
  operatorAllows(): { allows: boolean; reason?: Exclude<McpOffReason, 'not-installed'> };
  exposure(): McpStatusResponse['exposure'];
  /** `enabled` and `exposure` are validated here; throws coded errors (`MCP_NOT_INSTALLED`, `MCP_PUBLIC_*`, …). */
  set(update: McpProviderUpdate, by?: string): Promise<void>;
  /**
   * Write the switch on (reason `operator`) only if the host gate is on and no switch is recorded,
   * decided in the same queue as every other write and the load, so it never overwrites a switch
   * written meanwhile (#820). Resolves whether it wrote; `MCP_OPERATOR_SWITCH_UNAVAILABLE` when the
   * write fails.
   */
  recordOnIfAbsent(by?: string): Promise<boolean>;
  /** Write the switch off with reason `restore`. Off in memory even if the write fails. */
  quarantine(by?: string): Promise<void>;
}

/** What an audit caller supplies; the log adds `at` and keeps only the closed fields. */
export type McpAuditInput = Omit<McpAuditEvent, 'at'>;

export interface McpAuditLog {
  /** Append one event. Resolves `true` when it was written; never throws (a failure is logged and reported as `false`). */
  append(event: McpAuditInput): Promise<boolean>;
  /** Newest first. Throws `MCP_AUDIT_UNAVAILABLE` (503) when the file cannot be read. */
  page(query: { before?: string; limit: number }): Promise<{ events: McpAuditEvent[]; truncated: boolean }>;
}

/** One target's names as the latest operator listing saw them (data-model.md § 17). */
export interface McpObservedTarget {
  names: string[];
  observedAt: string;
  profile?: string;
  generation: number;
}

/** What the tool observations say about the active targets (slice 05, D05-7). */
export interface McpToolSummary {
  observed: McpToolCoverage;
  lastListingAt?: string;
  longNames: number;
  reviewsPending: number;
  perTarget: Record<string, { count: number; longNames: number; listed: boolean; observedAt: string }>;
}

export interface McpObservationStore {
  /** Read `tool-observations.json` once at start-up; an unreadable file reads as no observations. Never throws. */
  load(): Promise<void>;
  /**
   * A target's names are replaced only by a `complete` view (or when none is held); otherwise they are added to,
   * and a name in `granted` (the exact tools the listing profile holds there) that the listing did not see is
   * removed: that profile would have seen it had the app still offered it (#763).
   */
  record(listing: {
    generation: number;
    profile?: string;
    observedAt: string;
    targets: { targetId: string; names: string[]; complete?: boolean; granted?: string[] }[];
  }): Promise<void>;
  /** An all-tools grant was (re)acknowledged: snapshot the names observed now as the review baseline. */
  acknowledge(
    profile: string,
    entries: { targetId: string; acknowledgedAt: string; acknowledgedBy?: string }[],
  ): Promise<void>;
  /** A profile's all-tools grants went away: drop its reviews, every one or those outside `keepTargetIds`. */
  forget(profile: string, keepTargetIds?: ReadonlySet<string>): Promise<void>;
  /** Drop the entries of target ids the ledger no longer holds. */
  retire(liveTargetIds: ReadonlySet<string>): Promise<void>;
  /** Coverage, long names, `listed` and pending reviews over the active targets. */
  summary(activeTargetIds: string[], generation?: number): McpToolSummary;
  /** The names and open reviews, for `GET /api/mcp/tool-listings`. */
  observations(): McpToolObservations;
}

export type { McpExposure };

// ---------------------------------------------------------------------------
// Foundation interfaces
// ---------------------------------------------------------------------------

/** Produced by slice 04's access service, consumed by slice 03's renderer input builder. */
export interface McpProfileSource {
  renderProfiles(): Promise<McpRenderProfile[]>;
}

/** Why a gateway pass was requested; coalesced by the gateway, never a payload. */
export type McpApplyReason = 'start' | 'attachment' | 'access' | 'periodic' | 'operator';

/** What slice 04 (and the lifecycle hooks) call to ask the gateway for a pass. Never throws, never waits. */
export interface McpApplyTrigger {
  requestApply(reason: McpApplyReason): void;
}

/** The verdict of preparing one upstream credential file. */
export type McpCredentialVerdict = { ok: true } | { ok: false; reason: 'credential-unavailable' };

/**
 * Slice 04 implements, slice 03 calls. `prepare` writes `secrets/<targetId>.token`
 * when the bytes differ (or reports `credential-unavailable` for no value);
 * `retain` deletes every other `*.token`, and is called only after a
 * confirmed apply. The value is never returned, logged or stored.
 */
export interface McpUpstreamCredentialWriter {
  prepare(targetId: string, value: string | undefined): Promise<McpCredentialVerdict>;
  retain(targetIds: string[]): Promise<void>;
}

/** The one primitive every MCP file is written through. */
export interface McpFileStore {
  /** Create `dir` (and parents) if absent, then set its group and mode (default `2750`). */
  ensureGroupDir(dir: string, gid: number, mode?: number): Promise<void>;
  /**
   * Atomic: temp in the same directory, group and mode applied to the open temp,
   * `fsync`, `rename`. A failure leaves no temp behind and the old file intact.
   */
  writeGroupFile(path: string, bytes: Uint8Array | string, gid: number, mode?: number): Promise<void>;
  /** `0600`, atomic the same way; creates missing parent directories. */
  writePrivateFile(path: string, bytes: Uint8Array | string): Promise<void>;
  /** The file's text, or `undefined` when it does not exist. Any other failure throws. */
  read(path: string): Promise<string | undefined>;
  /** Removes a file; an absent file is not an error. */
  remove(path: string): Promise<void>;
  /** File names (not paths) in `dir`, sorted; `[]` when the directory does not exist. */
  list(dir: string): Promise<string[]>;
}

/** The adapter store's writer protocol (contracts/adapter-store.md § Writer protocol). */
export interface McpAdapterStoreWriter {
  /**
   * Read the `store.json` already on disk once, at start-up, before any write: seeds `revision`
   * (so it stays monotonic across restarts) and returns the document, or `undefined` when it is
   * absent or unreadable (slice 04's restore detection reads `source` from it).
   */
  load(): Promise<McpAdapterStoreV1 | undefined>;
  /** Replace the sections slice 04 owns, and `source`; the barrier is kept as is. */
  setAccess(access: {
    tokens: McpStoreToken[];
    subjects: McpStoreSubject[];
    profiles: string[];
    source: { epoch: string; revision: number };
  }): Promise<void>;
  /** Add bars (slice 03). Resolves only after the file carrying them is renamed into place. */
  raiseBarrier(profiles: string[], generation: number): Promise<void>;
  /** Remove every bar whose generation is ≤ `confirmed` (slice 03). */
  lowerBarrier(confirmed: number): Promise<void>;
  /** Bar every profile until `generation` confirms (start-up). */
  barAll(generation: number): Promise<void>;
  current(): McpAdapterStoreV1;
}

/** Slice 03's side of the runtime. */
export interface McpGatewayControl extends McpApplyTrigger {
  /** Boot step 2: load the ledger and bar every profile at the next generation. */
  beginBoot(): Promise<void>;
  /** Boot step 4: the first apply, which lowers the bars once confirmed. */
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Exclude the deployment, apply, wait for confirmation (bounded by the implementation); never throws. */
  withdrawDeployment(deploymentId: string): Promise<void>;
  /** Re-include a deployment `withdrawDeployment` excluded. */
  include(deploymentId: string): void;
  status(): McpGatewayStatus;
}

/** The access service's surface (contracts/mcp-access-service.md § Service interface). */
export interface McpAccessService extends HealthCheckable, McpProfileSource {
  listProfiles(): Promise<McpProfile[]>;
  createProfile(input: { id: string; name: string }, by?: string): Promise<McpProfile>;
  renameProfile(id: string, name: string, by?: string): Promise<McpProfile>;
  /** Replaces the grant list. Narrowing is legal at any time; the gateway pass bars the profile first. */
  setGrants(id: string, grants: McpProfileGrant[], by?: string): Promise<McpProfile>;
  /** Revokes its tokens (reason `profile-deleted`) and drops its bindings in the same store write. */
  deleteProfile(id: string, by?: string): Promise<void>;

  bind(userUuid: string, profile: string, by?: string): Promise<McpSubjectBinding>;
  /** Projection first, then Authentik: group membership removed, MCP access tokens deleted (FR-057). */
  unbind(userUuid: string, by?: string): Promise<void>;
  listBindings(): Promise<McpSubjectBinding[]>;

  /** `expiresInDays`: 1–365, default 90. */
  createToken(input: { name: string; profile: string; expiresInDays?: number }, by?: string): Promise<McpTokenCreated>;
  rotateToken(id: string, by?: string): Promise<McpTokenCreated>;
  revokeToken(id: string, by?: string): Promise<void>;
  listTokens(): Promise<McpTokenMetadata[]>;

  /** Restore hook (FR-014): revoke every token (reason `restore`), drop every binding. */
  quarantineAfterRestore(): Promise<void>;
}

/** The access side's own state, as the runtime reports it. */
export interface McpAccessStatus {
  state: 'starting' | 'ready' | 'unavailable';
  reason?: 'access-store-unavailable' | 'adapter-absent';
}

/** Slice 04's side of the runtime. */
export interface McpAccessControl extends McpAccessService {
  /** Boot step 3: restore detection against the `store.json` `load()` returned, then the first projection. */
  start(loaded: McpAdapterStoreV1 | undefined): Promise<void>;
  status(): McpAccessStatus;
  /** Slice 04: hand the access service the Authentik provisioner (bound after construction, like `bindDeployments`). */
  attachProvisioner(provisioner: McpOAuthProvisioner): void;
  /** Slice 04: provision the MCP OAuth resource and write the adapter configuration. Never throws; failures leave OAuth unavailable (503). */
  ensureOAuth(): Promise<void>;
  /** Slice 05: the provisioned OAuth resource's issuer and client id, or `undefined` while OAuth is unavailable. */
  oauthInfo(): { issuer: string; clientId: string } | undefined;
  /** Slice 04 → 03: the protected-resource metadata the gateway serves, or `undefined` while OAuth is unavailable or the issuer is not https. */
  protectedResourceMetadata():
    { resource: string; authorizationServers: string[]; scopesSupported: ['hola:mcp'] } | undefined;
}

/** What the access service needs from the Authentik provisioner (slice 04, contracts/mcp-access-service.md § OAuth). */
export interface McpOAuthProvisioner {
  ensureMcpResource(input: { resource: string; redirectUris: string[] }): Promise<{
    issuer: string;
    applicationSlug: string;
    /** The public MCP client id MCP clients sign in with. */
    clientId: string;
    /** The client the adapter introspects as, and its secret (`introspection.secret`). */
    introspectionClientId: string;
    introspectionClientSecret: string;
  }>;
  /** Add or remove the user from the MCP access group; returns the username when known. */
  setMcpAccess(userUuid: string, member: boolean): Promise<{ username?: string }>;
  /** Delete the user's OAuth access tokens issued to the MCP provider (FR-057). */
  deleteMcpAccessTokens(userUuid: string): Promise<void>;
}

export interface McpRuntimeStatus {
  gateway: McpGatewayStatus;
  access: McpAccessStatus;
}

/** What `createMcpRuntime` is built from. */
export interface McpRuntimeDeps {
  /** The Hola data directory (`HOLA_DATA_DIR`, `/data` in the stack). */
  dataDir: string;
  docker: DockerService;
  /** Defaults to `process.env`; read by the wiring hooks. */
  env?: NodeJS.ProcessEnv;
}

/**
 * The composition point. `gateway`, `access` and `credentials` are always present (slices 03 and 04
 * are both built). With the MCP provider off the runtime builds them but never starts them: boot
 * loads the adapter store and stops there, so no file is written and no barrier is raised.
 */
export interface McpRuntime {
  readonly files: McpFileStore;
  readonly adapterStore: McpAdapterStoreWriter;
  readonly paths: McpPaths;
  readonly deps: McpRuntimeDeps;
  gateway: McpGatewayControl;
  access: McpAccessControl;
  /** Slice 04's upstream credential writer, which slice 03's apply calls. */
  credentials: McpUpstreamCredentialWriter;
  /** Slice 05: the operator switch (D05-1). */
  providerSwitch: McpProviderSwitch;
  /** Slice 05: the control-plane audit log (D05-11). */
  audit: McpAuditLog;
  /** Slice 05: the latest tool listings and all-tools reviews (D05-7). */
  observations?: McpObservationStore;
  /** Slice 05: the operator's tool listing (D05-6); absent only where no gateway is built. */
  toolListing?: McpToolListingService;
  /** Slice 03's target-id ledger (`config/mcp/target-ledger.json`); absent when the gateway is not built. */
  targetLedger?: McpTargetLedger;
  /**
   * The deployment service, bound after construction by the service that owns the
   * lifecycle (it is built from this runtime, so it cannot be a dependency of it).
   */
  bindDeployments(deployments: DeploymentService): void;
  deployments(): DeploymentService | undefined;
  /** Boot order: `load()` → `gateway.beginBoot()` → `access.start(loaded)` → `gateway.start()`. */
  start(): Promise<void>;
  status(): McpRuntimeStatus;
  /**
   * Slice 05 (D05-2): switch MCP on or off at run time. Off: write the file, bar every profile,
   * withhold the route, stop the loop, request a reconcile. On: write the file, then the boot
   * order, so the bars lower only after a confirmed apply. Refuses with `MCP_NOT_INSTALLED` while
   * the host gate is off and `MCP_LEGACY_ISOLATION` under legacy isolation.
   *
   * Already on with no switch recorded (the host gate alone decides): writes the switch on and
   * nothing else, so the gateway is not booted again (#820). Already on by the switch, or already
   * off: writes nothing. The result says which.
   *
   * `recordOnly` (an enable only): do that recording if it applies when the call runs, and nothing
   * otherwise; the enable sequence is never run, so a caller can order it before other writes.
   */
  setEnabled(on: boolean, by?: string, options?: { recordOnly?: boolean }): Promise<McpSetEnabledResult>;
  /** Subscribe to state changes of the effective switch, the gateway state or its generations; returns the unsubscribe. */
  onChange(listener: () => void): () => void;
  /** Tell subscribers that something that feeds `mcp_update` may have changed; cheap and idempotent. */
  notifyChange(): void;
}
