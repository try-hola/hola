// Shared types and utilities for web and server

// The capability-contract vocabulary (ADR 0004) lives in its own module because
// the CLI and the install wizard consume it without the rest of this file; the
// rollup response types below are API shapes, so they belong here and reference
// it. Type-only, so nothing is pulled in at runtime.
import type { ContractProviderKind, ContractShape, ProviderGrantKind } from './contracts';

// ------------------------------------------------------
// API route constants to prevent drift between client/server
// ------------------------------------------------------
export const API = {
  base: '/api',
  health: '/api/health',
  hello: '/api/hello',

  me: '/api/me',
  summary: '/api/summary',

  // Restore-on-install: sources for `appId` on this host — live sibling
  // deployments (spec 007) and, since spec 008, captures a consented
  // `restore@1` provider holds.
  //
  // `?version=` is OPTIONAL but you almost always want it: skew and the
  // acknowledgements derived from it are computed AGAINST it, so omitting it
  // yields `skew: 'unknown'` for every candidate and therefore reports
  // `restore-version-unknown` as required — an acknowledgement the install
  // itself will NOT demand once the version resolves. It over-reports rather
  // than under-reports (a client asking for needless consent, never a restore
  // slipping past a guard), but a caller that omits it and renders
  // `requiredAcknowledgements` verbatim will ask the operator for consent that
  // is not actually needed. Verified on a VM, spec 008.
  //
  // Still an ordinary authenticated platform read, NOT a broker endpoint —
  // unchanged by spec 008 promoting `restore@1` to a brokered contract, whose
  // broker routes live under `/api/contracts/restore/` (contracts/api.md §0).
  // (Spec 007 cited its own FR-047 here; that requirement is superseded by
  // spec 008 FR-001/FR-004, but this route's character is the same.)
  restoreCandidates: (appId: string) => `/api/apps/${encodeURIComponent(appId)}/restore-candidates`,

  catalog: {
    apps: '/api/catalog/apps', // list, query via ?query=&category=&page=&limit=
    refresh: '/api/catalog/refresh',
    appById: (appId: string) => `/api/catalog/apps/${appId}`,
    versions: (appId: string) => `/api/catalog/apps/${appId}/versions`,
    versionDetail: (appId: string, version: string) =>
      `/api/catalog/apps/${appId}/versions/${encodeURIComponent(version)}`,
    versionSbom: (appId: string, version: string) =>
      `/api/catalog/apps/${appId}/versions/${encodeURIComponent(version)}/sbom`,
  },

  // Registry credentials for private OCI pulls (GHCR PAT etc.). Instance-level,
  // admin-gated. Secrets are stored server-side and never returned to clients.
  registryCredentials: {
    base: '/api/registry-credentials',
    byId: (id: string) => `/api/registry-credentials/${id}`,
  },

  // Install a package directly by OCI reference (the escape hatch for one-offs,
  // and the shared primitive every catalog install builds on).
  installFromRef: '/api/install-from-ref',

  // Managed list of catalog sources (Homebrew-tap model). Instance-level,
  // admin-gated. The built-in public catalog is the seeded `hola` source.
  catalogSources: {
    base: '/api/catalog-sources',
    byId: (id: string) => `/api/catalog-sources/${id}`,
    // Probe a catalog.json before adding it: reports the registries its apps
    // actually publish from, so the operator grants consent from real data
    // rather than guessing a glob. Reserved id — `byId('preview')` can't collide
    // because preview is POST-only and matched first.
    preview: '/api/catalog-sources/preview',
  },

  drafts: {
    create: '/api/drafts',
    byId: (draftId: string) => `/api/drafts/${draftId}`,
    uploads: (draftId: string) => `/api/drafts/${draftId}/uploads`,
    uploadById: (draftId: string, uploadId: string) => `/api/drafts/${draftId}/uploads/${uploadId}`,
    validate: (draftId: string) => `/api/drafts/${draftId}/validate`,
    preflight: (draftId: string) => `/api/drafts/${draftId}/preflight`,
    finalize: (draftId: string) => `/api/drafts/${draftId}/finalize`,
  },

  deployments: {
    base: '/api/deployments', // list and POST create-from-draft at /api/deployments
    // Check whether a candidate subdomain is free (#246). GET with `?subdomain=` (a
    // raw label or a name to slugify); powers the install wizard's live availability
    // indicator. Returns GetSubdomainAvailabilityResponse.
    subdomainAvailable: '/api/deployments/subdomain-available',
    byId: (deploymentId: string) => `/api/deployments/${deploymentId}`,
    sbom: (deploymentId: string) => `/api/deployments/${deploymentId}/sbom`,
    history: (deploymentId: string) => `/api/deployments/${deploymentId}/history`,
    logs: (deploymentId: string) => `/api/deployments/${deploymentId}/logs`,
    logsStream: (deploymentId: string) => `/api/deployments/${deploymentId}/logs/stream`,
    actions: (deploymentId: string) => `/api/deployments/${deploymentId}/actions`,
    rollback: (deploymentId: string) => `/api/deployments/${deploymentId}/rollback`,
    promote: (deploymentId: string) => `/api/deployments/${deploymentId}/promote`,
    // Grant changes on a running deployment (spec 012).
    grants: (deploymentId: string) => `/api/deployments/${deploymentId}/grants`,
    grant: (deploymentId: string, grantId: string) =>
      `/api/deployments/${deploymentId}/grants/${encodeURIComponent(grantId)}`,
    // Active release's full config (typed appEnv rows + system overrides), for the
    // DeploymentDetail Configuration tab.
    config: (deploymentId: string) => `/api/deployments/${deploymentId}/config`,
    // On-demand richer update check for one deployment (#299): pulls the target
    // bundle to answer safe-bump vs. guided-upgrade. Returns
    // GetDeploymentUpdateCheckResponse. The list keeps the cheap #284 badge.
    updateCheck: (deploymentId: string) => `/api/deployments/${deploymentId}/update-check`,
    // Manifest-declared push targets for this deployment (#409), each resolved to
    // an absolute, containment-checked host path the CLI can rsync into. Returns
    // GetDeploymentPushTargetsResponse.
    pushTargets: (deploymentId: string) => `/api/deployments/${deploymentId}/push-targets`,
    // Run a push target's manifest-declared postHook after the bytes have landed
    // (#409). Returns PostDeploymentPushHookResponse.
    pushHook: (deploymentId: string) => `/api/deployments/${deploymentId}/push-hooks`,
    // Opt-in private Tailscale ingress for one deployment (spec 010). GET reads
    // setting + status + guidance; PUT replaces the setting; DELETE disables.
    tailscaleIngress: (deploymentId: string) => `/api/deployments/${deploymentId}/tailscale-ingress`,
    // Optional Compose profiles of an installed app (#702). GET reads the
    // declared set + selection; PUT replaces the selection and applies it.
    profiles: (deploymentId: string) => `/api/deployments/${deploymentId}/profiles`,
  },

  jobs: {
    base: '/api/jobs', // list jobs with ?deploymentId=&status=&page=&limit=
    byId: (jobId: string) => `/api/jobs/${jobId}`,
    logs: (jobId: string) => `/api/jobs/${jobId}/logs`,
    logsStream: (jobId: string) => `/api/jobs/${jobId}/logs/stream`,
  },

  backups: {
    base: '/api/backups',
    byId: (backupId: string) => `/api/backups/${backupId}`,
  },

  // Capability contracts (ADR 0004). The `backup*` routes are the broker: called
  // by a provider app's own container with its contract-scoped token, not by the
  // dashboard or the CLI. `base` is the read side, for the dashboard.
  contracts: {
    // The one dashboard-facing route in this block: who fills which contract
    // role across the whole install (ADR 0004 Phase 4).
    base: '/api/contracts',
    backupPrepare: '/api/contracts/backup/prepare',
    backupFinalize: '/api/contracts/backup/finalize',
    // Status of a prepare job, so a provider's hook script polls inside the
    // contract surface rather than reaching into the platform's job API.
    backupStatus: (jobId: string) => `/api/contracts/backup/status/${jobId}`,
    // restore@1 provider half (spec 008) — four broker routes, all reached by
    // the provider's own contract-scoped token, never by the dashboard/CLI.
    restoreIndex: '/api/contracts/restore/index',
    restoreRequests: '/api/contracts/restore/requests',
    restoreRequestClaim: (id: string) => `/api/contracts/restore/requests/${encodeURIComponent(id)}/claim`,
    restoreRequestComplete: (id: string) => `/api/contracts/restore/requests/${encodeURIComponent(id)}/complete`,
  },

  notifications: {
    base: '/api/notifications',
    byId: (id: string) => `/api/notifications/${id}`,
    actions: '/api/notifications/actions',
  },

  settings: {
    base: '/api/settings',
    backup: '/api/settings/backup',
  },

  // Global SSE event stream (#291): job_update + deployment_update transitions,
  // multiplexed so list views stay live from one connection.
  events: '/api/events',

  // MCP aggregation control plane (spec 002, slice 05). Control-plane credentials only: a Hola MCP
  // token or an MCP-provider access token is refused (401) on every route here.
  mcp: {
    status: '/api/mcp/status',
    targets: '/api/mcp/targets',
    provider: '/api/mcp/provider',
    reconcile: '/api/mcp/reconcile',
    profiles: '/api/mcp/profiles',
    profile: (id: string) => `/api/mcp/profiles/${encodeURIComponent(id)}`,
    profileGrants: (id: string) => `/api/mcp/profiles/${encodeURIComponent(id)}/grants`,
    bindings: '/api/mcp/bindings',
    binding: (userUuid: string) => `/api/mcp/bindings/${encodeURIComponent(userUuid)}`,
    tokens: '/api/mcp/tokens',
    token: (id: string) => `/api/mcp/tokens/${encodeURIComponent(id)}`,
    tokenRotate: (id: string) => `/api/mcp/tokens/${encodeURIComponent(id)}/rotate`,
    toolListings: '/api/mcp/tool-listings',
    audit: '/api/mcp/audit',
    clientSetup: '/api/mcp/client-setup',
  },

  system: {
    status: '/api/system/status',
    health: '/api/system/health',
    updateCheck: '/api/system/update-check',
    /** Admin-only measured diagnostics (spec 016); see `./diagnostics`. */
    diagnostics: '/api/system/diagnostics',
    healthz: '/healthz',
    readyz: '/readyz',
    metrics: '/metrics',
  },
} as const;

// ------------------------------------------------------
// Version comparison (shared by the server update-check and the CLI)
// ------------------------------------------------------

/**
 * Compare two semver-ish version strings (e.g. `0.6.23`, `0.6.23-rc.1`). Returns
 * a negative number if `a < b`, positive if `a > b`, and 0 if equal. Tolerant of
 * a leading `v`/`cli-v` and of differing segment counts; a release ranks above a
 * prerelease of the same numeric version (`1.2.0` > `1.2.0-rc.1`). Prerelease
 * tags are compared per semver §11.4 — dot-separated identifier by identifier,
 * with all-numeric identifiers compared NUMERICALLY, so `1.3.0-rc.10` correctly
 * outranks `1.3.0-rc.9` (a plain string compare gets that backwards, which
 * matters now that release channels make long rc sequences first-class, #428).
 * Non-numeric release segments fall back to a string compare so it never throws.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const cleaned = v
      .trim()
      .replace(/^cli-v/, '')
      .replace(/^v/, '');
    // Split at the FIRST hyphen only: a prerelease may itself contain hyphens
    // (`1.0.0-rc-2`), and `split('-', 2)` would truncate it to `rc`, making
    // rc-1 and rc-2 compare equal (a platform floor of 0.12.0-rc-2 would then
    // pass on a 0.12.0-rc-1 host).
    const dash = cleaned.indexOf('-');
    const core = dash < 0 ? cleaned : cleaned.slice(0, dash);
    const pre = dash < 0 ? '' : cleaned.slice(dash + 1);
    const nums = core.split('.').map((n) => parseInt(n, 10) || 0);
    return { nums, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0);
    if (diff !== 0) return diff;
  }
  // Same numeric core: a release (no prerelease tag) outranks a prerelease.
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  if (pa.pre === pb.pre) return 0;
  // Semver §11.4: compare prerelease identifiers left to right. Numeric
  // identifiers compare as numbers (rc.10 > rc.9) and rank below alphanumeric
  // ones; a shorter identifier list ranks below an otherwise-equal longer one.
  const ia = pa.pre.split('.');
  const ib = pb.pre.split('.');
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) {
    const sa = ia[i];
    const sb = ib[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    const na = /^\d+$/.test(sa);
    const nb = /^\d+$/.test(sb);
    if (na && nb) {
      const diff = parseInt(sa, 10) - parseInt(sb, 10);
      if (diff !== 0) return diff;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (sa !== sb) {
      return sa < sb ? -1 : 1;
    }
  }
  return 0;
}

/** True when `candidate` is a strictly newer version than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

// ------------------------------------------------------
// Release channels (#428): a catalog version entry and a deployment each
// follow a channel (default `stable`), which decides which versions a
// deployment is offered on upgrade. See specs/003-release-channels and
// docs/adr/0005-release-channels.md.
// ------------------------------------------------------

/** The default channel every deployment and version entry falls back to. It is also the
 * floor every other channel includes: a `stable` version is eligible on every channel. */
export const STABLE_CHANNEL = 'stable';

/** Grammar for a well-formed channel name: lowercase, starts with a letter, 1-32 chars. */
export const CHANNEL_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;

/** True when `s` is a string matching the channel-name grammar. */
export function isValidChannelName(s: unknown): s is string {
  return typeof s === 'string' && CHANNEL_NAME_RE.test(s);
}

/**
 * The one `INVALID_CHANNEL` message text, so the catalog, draft and deployment
 * raise sites can't drift apart (they were four hand-copied duplicates).
 */
export function invalidChannelMessage(channel: string): string {
  return (
    `Channel '${channel}' is not a valid channel name. Channel names are lowercase, ` +
    'start with a letter, and contain only letters, digits and hyphens (1-32 characters).'
  );
}

/**
 * A version tagged with `versionChannel` is eligible for a deployment following
 * `channel` when they match, or when the version is on `stable` (the floor every
 * channel includes). There is no ordering between non-stable channels.
 */
export function isEligibleOnChannel(versionChannel: string, channel: string): boolean {
  return versionChannel === channel || versionChannel === STABLE_CHANNEL;
}

/** A deployment's reason for being a permitted second copy of a single-instance app. */
export type InstanceReason = 'channel' | 'operator-override';

/**
 * The newest entry eligible on `channel` (own channel or `stable`), by version
 * precedence (`compareVersions`). An entry without a `channel` is treated as
 * `stable`. Returns `undefined` when nothing is eligible.
 *
 * Ties fall back to LIST POSITION (the last eligible entry wins), preserving
 * the pre-#428 `pickLatestVersion` behaviour for catalogs whose version strings
 * aren't numeric semver at all (e.g. `main`/`edge` tags, which `compareVersions`
 * rates equal): those are listed oldest-first, so the last one is the newest.
 */
export function newestEligibleVersion<T extends { version: string; channel?: string }>(
  entries: T[],
  channel: string = STABLE_CHANNEL,
): T | undefined {
  let best: T | undefined;
  for (const entry of entries) {
    const entryChannel = entry.channel ?? STABLE_CHANNEL;
    if (!isEligibleOnChannel(entryChannel, channel)) continue;
    if (!best || compareVersions(entry.version, best.version) >= 0) best = entry;
  }
  return best;
}

/**
 * Upgrade-safety metadata for a catalog app version (#284 Phase 0), declared in
 * the bundle manifest's `upgrade` block. Lets the server enforce a safe upgrade
 * path on `promote` and lets the dashboard warn before a breaking upgrade. Our
 * semver describes impact on the Hola user, so a breaking/migrating release
 * carries `breaking: true` plus any version-skip guard rails.
 */
export type AppUpgradeMeta = {
  /** This release migrates/breaks — the UI should force an explicit acknowledgement before promoting. */
  breaking?: boolean;
  /** Floor: a deployment must already be at/above this version to promote to this one (H2). */
  minFromVersion?: string;
  /** Versions a deployment MUST be promoted through one-at-a-time to reach this one (H2). */
  waypoints?: string[];
  /** Link to upgrade notes, shown in the promote dialog. */
  upgradeNotesUrl?: string;
  /** Whether a pre-upgrade backup is required/recommended before promoting (H7). */
  preUpgradeBackup?: 'required' | 'recommended' | 'none';
};

/**
 * A backup hook command run inside one of the app's own compose services (#121).
 * `command` is exec-form (argv), run via `docker compose exec <service> …`.
 */
export type AppBackupHook = {
  service: string;
  command: string[];
};

/**
 * Per-app pre/post-backup hooks (#121), declared in the bundle manifest's
 * `backup` block. A file-level snapshot of a running DB-backed app is only
 * crash-consistent; the `preHook` quiesces/dumps (e.g. `pg_dump` into a path the
 * snapshot captures) before the file capture, and the `postHook` cleans up after.
 * The Hola server runs them around the snapshot (it owns the deploy lifecycle and
 * the post-deploy command mechanism — ADR 0002). Shared by the pre-upgrade
 * snapshot (#284) and, later, scheduled Backrest backups.
 */
export type AppBackupConfig = {
  preHook?: AppBackupHook;
  postHook?: AppBackupHook;
};

/**
 * One unit of an acceptor's involvement in `backup@1` (spec 004). An app with
 * more than one stateful service (e.g. its own database plus a workflow
 * engine's database) declares one participation per thing that needs
 * quiescing, each with a stable `id` unique within the app. The singular
 * `AppBackupConfig` form is normalised to a one-element list whose id is
 * `default` — see `backupParticipations()` in `@hola/shared/contracts`, the
 * only reader of either shape.
 */
export type AppBackupParticipation = {
  id: string;
  preHook?: AppBackupHook;
  postHook?: AppBackupHook;
};

/**
 * What a bundle manifest's `backup` block may hold: the original singular
 * object, or the plural participation list (spec 004). Always read through
 * `backupParticipations()`, never destructured directly — a value read from
 * disk (or a test stub) may still be the singular legacy shape.
 */
export type AppBackupDeclaration = AppBackupConfig | AppBackupParticipation[];

// ------------------------------------------------------
// Restore-on-install (spec 007)
// ------------------------------------------------------

/**
 * Per-participation restore declaration in a bundle manifest's `restore` array,
 * keyed by the **backup** participation id it restores. Reuses `AppBackupHook`
 * verbatim for `hook` — a restore hook is a command run in a named service,
 * exactly what a backup hook already is; a second hook shape would be a second
 * thing to validate and get wrong for no expressive gain.
 *
 * Three declaration states, driven by `accepts`/`restore` together:
 * - no `restore@1` in `accepts` → not offered as restorable at all.
 * - `restore@1`, no matching entry here → plain file copy: nothing discarded,
 *   no hook runs. True for every SQLite/flat-file acceptor.
 * - `restore@1` + an entry → `discard` paths are removed after extraction and
 *   before any container starts, then `hook` runs against the started,
 *   healthy service.
 *
 * `restore@1` here names a participation an app declares, not a capability
 * contract the platform brokers — `CONTRACTS` (`contracts.ts`) gains no entry.
 */
export type AppRestoreDeclaration = {
  /** The backup participation id this restores (`default` for the legacy singular form). */
  id: string;
  /** Data-root-relative paths removed after extraction, before any container starts. */
  discard?: string[];
  /** Run after discards, against the started-and-healthy service. */
  hook?: AppBackupHook;
  /** `true` turns the missing-environment-record warning into a refusal. Default `false`. */
  requiresEnv?: boolean;
};

// ------------------------------------------------------
// MCP aggregation (spec 002, slice 02): the `mcp@1` contract's vocabulary
// ------------------------------------------------------

/** How an endpoint's upstream credential is presented (`none` or one bearer secret, by key name). */
export type AppMcpAuth = { mode: 'none' } | { mode: 'bearer'; secretEnv: string };

/**
 * One entry of a bundle manifest's plural `mcp` block: an internal MCP endpoint
 * the app offers to the platform's aggregate endpoint. Declaring it exposes
 * nothing; the operator enables MCP per deployment and consents per endpoint.
 * Read through `mcpEndpoints()` (`@hola/shared/contracts`), the only reader.
 */
export type AppMcpEndpoint = {
  id: string;
  transport: 'streamable-http';
  service: string;
  port: number;
  /** Canonical path, possibly with `{name}` whole-segment placeholders bound by `params`. */
  path: string;
  params?: Record<string, { env: string }>;
  auth: AppMcpAuth;
};

/** Why a declared endpoint cannot be consented to (decided at finalize, never at install). */
export type McpInvalidReason =
  | 'service-missing'
  | 'multi-replica'
  | 'network-mode'
  | 'not-on-default-network'
  | 'secret-not-declared'
  | 'secret-empty'
  | 'param-not-declared'
  | 'param-value-invalid';

/**
 * Finalize-time result for one endpoint; `path` is concrete (placeholders substituted). `unused`
 * (#767): an optional setting a `params` entry binds is empty, so the endpoint is simply not in
 * use; it is not a fault, is never offered for consent, and `setting` names the key to fill in.
 */
export type McpEndpointResolution =
  | { status: 'ok'; path: string }
  | { status: 'invalid'; reason: McpInvalidReason }
  | { status: 'unused'; setting: string };

/** What a consent freezes. Names and numbers only: `secretEnv` is a key, never a value. */
export type McpSnapshot = {
  service: string;
  port: number;
  path: string;
  authMode: 'none' | 'bearer';
  secretEnv?: string;
};

/** One per-endpoint consent held on a deployment record. */
export type McpEndpointConsent = {
  endpointId: string;
  releaseId: string;
  /** `[a-z2-7]{10,12}`, persisted at first consent so it never changes. */
  targetId: string;
  snapshot: McpSnapshot;
  consentedAt: string;
  consentedBy?: string;
};

/** Why a consented endpoint is blocked by a platform condition. */
export type McpDeniedReason =
  'legacy-isolation' | 'provider-disabled' | 'attachment-refused' | 'not-running' | 'multi-replica';

/** Per-endpoint participation, computed and never stored (`active`/`degraded` come from slice 03). */
export type McpParticipationState = {
  endpointId: string;
  state: 'declared' | 'unused' | 'invalid' | 'pending-consent' | 'consented' | 'active' | 'degraded' | 'denied';
  /** Present for `invalid` (an {@link McpInvalidReason}) and `denied` (a {@link McpDeniedReason}). */
  reason?: McpInvalidReason | McpDeniedReason;
  /** Operator-facing detail for a `denied: attachment-refused` (never a secret). */
  detail?: string;
};

/** The rollup's provider state for `mcp@1` (`healthy`/`degraded` come from slice 03). */
export type McpProviderState = {
  state: 'available' | 'enabled' | 'healthy' | 'degraded' | 'denied';
  reason?:
    | 'legacy-isolation'
    | 'gateway-absent'
    | 'adapter-absent'
    | 'validate-failed'
    | 'apply-unconfirmed'
    | 'stopped-fail-closed'
    | 'gateway-stopped'
    | 'access-store-unavailable'
    // Slice 05: the operator switch (D05-1). `not-installed` is reported by the status view only.
    | 'not-installed'
    | 'operator-disabled'
    | 'operator-switch-unreadable';
};

/**
 * One target as the gateway sees it (spec 002, slices 03 and 04; data-model.md §13).
 * Names, numbers and ids only: never an address, a credential or a path.
 */
export type McpTargetStatus = {
  targetId: string;
  deploymentId: string;
  endpointId: string;
  state: 'active' | 'pending' | 'degraded' | 'withdrawn';
  reason?:
    | 'not-running'
    | 'multi-replica'
    | 'unreadable'
    | 'credential-unavailable'
    | 'attachment-refused'
    | 'apply-unconfirmed'
    | 'excluded';
};

/** How much of the active target set a tool listing has covered. */
export type McpToolCoverage = 'not-observed' | 'partial' | 'complete';

/** The gateway's state as the operator sees it (data-model.md §13). `lastError` is sanitized. */
export type McpGatewayStatus = {
  state: 'disabled' | 'starting' | 'healthy' | 'degraded';
  reason?: NonNullable<McpProviderState['reason']>;
  desiredGeneration: number;
  appliedGeneration: number;
  /** RFC 3339 UTC of the last confirmed apply. */
  lastGood?: string;
  lastError?: string;
  barrier: { profiles: number; since?: string };
  route: 'emitted' | 'withheld';
  routeReason?: string;
  /** `maxInFlightRequests` bounds the whole MCP route at the ingress (`HOLA_MCP_MAX_IN_FLIGHT`). */
  limits: { rateLimitPerMinute: number; responseIdleTimeoutSeconds: number; maxInFlightRequests: number };
  /** `ingress`: the MCP route carries the in-flight cap above. `none`: no cap on concurrent requests. */
  concurrencyBound: 'none' | 'ingress';
  /** Coverage of the operator's tool listings over the active targets (slice 05, D05-7). */
  toolNames: McpToolCoverage;
  targets: McpTargetStatus[];
};

/** What a profile may call on one target (contracts/mcp-access-service.md). */
export type McpToolScope =
  { kind: 'all'; acknowledgedAt: string; acknowledgedBy?: string } | { kind: 'tools'; names: string[] };

export interface McpProfileGrant {
  deploymentId: string;
  endpointId: string;
  /** The target id the grant was made for; a re-minted id leaves the grant `stale` (#737 item 3). */
  targetId: string;
  tools: McpToolScope;
}

export interface McpProfile {
  id: string;
  name: string;
  grants: (McpProfileGrant & { state: 'current' | 'stale' })[];
  tokenCount: number;
  bindingCount: number;
}

export interface McpTokenMetadata {
  id: string;
  name: string;
  profile: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string;
  state: 'active' | 'expired' | 'revoked';
  revokedReason?: string;
}

export interface McpTokenCreated extends McpTokenMetadata {
  /** Returned once, by create and rotate only. */
  token: string;
}

export interface McpSubjectBinding {
  userUuid: string;
  username?: string;
  profile: string;
  boundAt: string;
}

// ------------------------------------------------------
// MCP control plane (spec 002, slice 05; contracts/mcp-control-api.md)
// ------------------------------------------------------

export type McpExposure = 'private' | 'public';

export interface McpProviderUpdate {
  enabled?: boolean;
  exposure?: McpExposure;
  /** Required, and must be true, when `exposure` becomes 'public'. */
  acknowledgePublicExposure?: boolean;
}

export interface McpStatusResponse {
  hostGate: { enabled: boolean; warning?: string };
  operatorSwitch:
    | { state: 'absent' }
    | { state: 'on' | 'off'; reason: 'operator' | 'restore'; changedAt: string; changedBy?: string }
    | { state: 'unreadable' };
  effective: 'on' | 'off';
  provider: McpProviderState;
  exposure: { mode: McpExposure; source: 'operator' | 'environment' | 'default'; publicAcknowledgedAt?: string };
  endpoint: { url?: string; route: 'emitted' | 'withheld'; routeReason?: string };
  /** Setting names from `resolveMcpSettings`, never values. */
  settingsProblems: string[];
  auth: {
    holaTokens: boolean;
    oauth: { state: 'ready' | 'unavailable' | 'not-offered'; issuer?: string; clientId?: string };
  };
  /** Absent while the host gate is off. */
  gateway?: McpGatewayStatus;
  access?: { state: 'starting' | 'ready' | 'unavailable'; reason?: string };
  counts: {
    targets: { active: number; pending: number; degraded: number; withdrawn: number };
    /** Endpoints declared or changed and not consented. */
    pendingConsent: number;
    profiles: number;
    activeTokens: number;
    bindings: number;
  };
  tools: {
    observed: McpToolCoverage;
    lastListingAt?: string;
    /** Names whose public form exceeds 64 characters (FR-055). */
    longNames: number;
    /** All-tools targets with names added since the acknowledgement. */
    reviewsPending: number;
  };
  checkedAt: string;
}

/**
 * The answer to `PUT /api/mcp/provider`: the status after the request, plus what a request carrying
 * `enabled` did (#820). Both fields are absent when the request carried no `enabled`.
 *
 * - `changed`: the effective state changed (off → on, or on → off).
 * - `recorded`: the operator switch (`config/mcp/provider.json`) was written and audited.
 *
 * Enabling where the host gate is on and no switch is recorded leaves MCP on as it was and records
 * the choice: `changed: false, recorded: true`. Enabling what the switch already says is on, or
 * disabling what is already off, writes nothing: `changed: false, recorded: false`.
 */
export interface McpProviderUpdateResponse extends McpStatusResponse {
  changed?: boolean;
  recorded?: boolean;
}

/**
 * The one sentence the CLI and Settings → MCP print for an enable or disable, from the answer's
 * `changed` and `recorded` (#820). An answer without them (an older server) reads as a change.
 */
export function describeMcpEnabledResult(
  enabled: boolean,
  res: Pick<McpProviderUpdateResponse, 'changed' | 'recorded'>,
): string {
  if (res.changed !== false) return enabled ? 'MCP aggregation is on.' : 'MCP aggregation is off.';
  // Only an enable records without a change: a disable that changes nothing writes nothing.
  if (enabled && res.recorded) return 'MCP was already on (host gate on); recorded your choice as the operator switch.';
  return enabled
    ? 'MCP aggregation was already on. Nothing changed.'
    : 'MCP aggregation was already off. Nothing changed.';
}

export interface McpTargetRow {
  deploymentId: string;
  deploymentName?: string;
  app: string;
  endpointId: string;
  /** Once consented. */
  targetId?: string;
  participation: McpParticipationState;
  /** From the gateway, when built. */
  target?: McpTargetStatus;
  /** The app's own status, kept separate from the target's. */
  appState: DeploymentStatus;
  tools?: { count: number; longNames: number; listed: boolean; observedAt: string };
  /** A count; profile ids are admin-only. */
  grantedProfiles: number;
}

/**
 * The MCP tool-name grammar (`contracts/mcp-access-service.md`): what a grant's
 * `tools.names` accepts. One definition for the server (which embeds names in
 * CEL string literals, so the grammar must exclude quotes, backslashes and
 * newlines), the CLI and the dashboard, so the three can never disagree (#763).
 */
export const MCP_TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

export interface McpToolListing {
  listedAt: string;
  /** Resolved label; absent when unknown. */
  profile?: string;
  generation: number;
  protocolVersion: string;
  targets: {
    targetId: string;
    deploymentId: string;
    endpointId: string;
    tools: { name: string; publicName: string; long: boolean }[];
  }[];
  /** Names with no known target prefix (counted only). */
  unmatched: number;
  /** Active target ids this listing did not see. */
  notCovered: string[];
  /** A bound was reached. */
  truncated: boolean;
  reviews: { profile: string; targetId: string; added: string[] }[];
}

export interface McpToolObservations {
  targets: { targetId: string; names: string[]; observedAt: string; profile?: string; generation: number }[];
  reviews: { profile: string; targetId: string; acknowledgedAt: string; acknowledgedBy?: string; added: string[] }[];
}

export type McpAuditAction =
  | 'provider.enable'
  | 'provider.disable'
  | 'exposure.set'
  | 'reconcile.request'
  | 'gateway.apply'
  | 'profile.create'
  | 'profile.rename'
  | 'profile.grants'
  | 'profile.delete'
  | 'binding.create'
  | 'binding.delete'
  | 'token.create'
  | 'token.rotate'
  | 'token.revoke'
  | 'restore.quarantine'
  | 'grant.mcp-consent'
  | 'grant.mcp-revoke'
  | 'grant.mcp-disable'
  | 'params.reconsent'
  | 'tools.list';

export interface McpAuditEvent {
  at: string;
  action: McpAuditAction;
  by?: string;
  /** Profile id, token id, `oauth:<12 hex>`, or `<deploymentId>/<endpointId>`. */
  target?: string;
  outcome?: 'ok' | 'refused' | 'failed' | 'confirmed' | 'validate-failed' | 'apply-unconfirmed' | 'stopped-fail-closed';
  /** A closed code. */
  reason?: string;
  generation?: number;
  counts?: { targets?: number; tools?: number };
}

/** The adapter's whitelisted decision fields only (`mcp-auth/log.ts`). */
export interface McpDecisionEntry {
  time: string;
  correlationId: string;
  status: number;
  reason?: string;
  profile?: string;
  principal?: string;
  tokenId?: string;
  via?: string;
  revision?: number;
  latencyMs: number;
}

export type McpAuditPage =
  | { source: 'control'; events: McpAuditEvent[]; truncated: boolean }
  | {
      source: 'decisions';
      entries: McpDecisionEntry[];
      truncated: boolean;
      adapter: 'read' | 'absent' | 'unreadable';
      /** Lines of the adapter's log that were not a readable decision and were left out (a count, never their text). */
      dropped: number;
    };

export interface McpClientSetup {
  /** `https://<HOLA_MCP_DOMAIN>/mcp` */
  endpoint: string;
  exposure: McpExposure;
  configurations: {
    id: 'streamable-http-bearer' | 'streamable-http-x-api-key' | 'typescript-sdk-token';
    label: string;
    /** What proved it; named clients are never `harness`. */
    proof: 'harness';
    /** The harness row that ran this form (e.g. `J1` of the joint suite), so the citation is machine-checkable (#763). */
    proofRow: string;
    /** Contains the literal placeholder `<HOLA_MCP_TOKEN>`, never a token. */
    snippet: string;
  }[];
  oauth?: { issuer: string; clientId: string; redirectUris: string[]; scope: 'hola:mcp'; proof: 'harness' };
  /** Qualified in slice 07. */
  namedClients: { name: string; status: 'NOT RUN'; note: string }[];
  /** Fixed strings. */
  notes: string[];
}

export type SSEMcpUpdateEvent = {
  type: 'mcp_update';
  data: {
    effective: 'on' | 'off';
    gatewayState?: McpGatewayStatus['state'];
    reason?: string;
    desiredGeneration?: number;
    appliedGeneration?: number;
    at: string;
  };
};

/** `PUT /api/mcp/profiles/:id/grants` body. */
export interface McpSetGrantsRequest {
  grants: McpProfileGrant[];
}

/** `POST /api/mcp/tokens` body. */
export interface McpCreateTokenRequest {
  name: string;
  profile: string;
  expiresInDays?: number;
}

/** `POST /api/mcp/reconcile` answer (202). */
export interface McpReconcileResponse {
  requestedAt: string;
  desiredGeneration: number;
}

/** The operator's restore decision at draft creation. Created once, consumed once. */
export type RestoreChoice = {
  /**
   * The candidate's own id, from `RestoreCandidate.candidateId` — not a lineage
   * id, and since spec 008 not necessarily a deployment id: a provider-held
   * capture has no deployment on this host (FR-043a).
   */
  candidateId: string;
  /** Explicit, never defaulted from candidate state — declining is a decision. */
  carryEnv: boolean;
  /** Acknowledgement codes (see {@link RestoreAcknowledgementCode}), modelled on `grants`. */
  acknowledge?: string[];
};

/**
 * Closed union of acknowledgement codes a restore choice may need to supply,
 * computed server-side from the chosen candidate and refused when required and
 * absent — the same enforcement `grants` already gets.
 */
export type RestoreAcknowledgementCode =
  | 'restore-version-unknown'
  | 'restore-env-not-carried'
  // Spec 008: required whenever a candidate's identity is `confidence: 'path'`
  // — inferred from where a provider-held capture sits, not read from a record
  // inside it. Selecting such a candidate without this acknowledgement is
  // refused `RESTORE_ACK_REQUIRED` naming this code specifically (FR-051).
  | 'restore-inferred-identity';

/** Closed union of refusal codes a restore can fail with, carried in `details.code`. */
export type RestoreRefusalCode =
  | 'RESTORE_SOURCE_NEWER'
  | 'RESTORE_UPGRADE_PATH'
  | 'RESTORE_ENV_REQUIRED'
  | 'RESTORE_CANDIDATE_GONE'
  | 'RESTORE_CANDIDATE_BUSY'
  | 'RESTORE_TARGET_NOT_EMPTY'
  // Distinct from RESTORE_TARGET_NOT_EMPTY on purpose (#489). That one means
  // "something ELSE put data in this root" — an operator pre-seeded it, or an
  // uninstall left it behind — and the data is not ours. This one means "THIS
  // install's own restore already wrote here and then failed": the data IS the
  // half-landed payload, and the recovery differs (uninstall + reinstall, or
  // clear the data root, then retry). One code for both would hand every
  // surface a recovery that is wrong for half the cases it fires on.
  | 'RESTORE_INCOMPLETE'
  | 'RESTORE_PAYLOAD_EMPTY'
  | 'RESTORE_HOOK_FAILED'
  // FR-035's address default resolved onto an address the chosen candidate
  // still owns (#490). Refused here, naming the candidate, rather than left to
  // fall through to the routing layer's bare host conflict, which says nothing
  // about restore and gives a non-interactive caller nothing to act on.
  | 'RESTORE_ADDRESS_REQUIRED'
  | 'RESTORE_NOT_SUPPORTED'
  // Distinct from RESTORE_NOT_SUPPORTED on purpose: that one means "this
  // INSTALL PATH cannot restore" (install-by-ref, no catalog index), and its
  // remedy is "use the catalog path". This one means "this APP has not
  // declared it can be restored" (no `restore@1` in `accepts`) on a path that
  // otherwise could. One code for both would hand every surface a hint that
  // is wrong for half the cases it fires on.
  | 'RESTORE_NOT_ACCEPTED'
  | 'RESTORE_ACK_REQUIRED';

/**
 * The version relationship between a candidate and the version being installed.
 * Only the `refused` rows guarded by `checkUpgradePath` come from it — a candidate
 * newer than the target, and an unknown version, are this feature's own rules,
 * because `checkUpgradePath` returns `ok` for both (see `checkUpgradePath` above).
 */
export type RestoreSkewVerdict =
  | { kind: 'ok' }
  | { kind: 'unknown' }
  | { kind: 'refused'; code: RestoreRefusalCode; message: string; suggestedVersion?: string };

/**
 * A proceedable, named, non-fatal risk surfaced with a restore candidate.
 *
 * `no-identity-record` carries `source` (spec 008, #503) because the same
 * missing record means two different things: a LOCAL candidate falls back to
 * its deployment record, while a PROVIDER capture has no deployment on this
 * host to fall back to and is described from the provider's index entry alone.
 * The field is optional so the code itself stays stable — a client that does
 * not read it renders the local sentence, rather than dropping a warning it
 * does not recognise.
 */
export type RestoreWarning =
  | { code: 'env-not-carried'; keys: string[] }
  | { code: 'host-divergence'; from: string; to: string }
  | { code: 'no-identity-record'; source?: 'deployment' | 'provider' };

/**
 * A source the operator can pick as a restore-on-install source. Derived on
 * demand from deployments + identity records + catalog upgrade metadata —
 * never stored. Returned by `GET /api/apps/:appId/restore-candidates`.
 *
 * Spec 008 adds `candidateId` (origin-independent identifier), `source` and
 * `confidence` — a provider-held capture has no deployment on this host, so
 * identifying candidates by local deployment id (spec 007's original shape)
 * cannot express one. `deploymentId` survives as a back-compat alias, present
 * only for a local candidate, so a stale client comparing against it simply
 * never matches a provider-origin candidate rather than mis-rendering it as a
 * local deployment (FR-045).
 */
export type RestoreCandidate = {
  /** Origin-independent identifier (spec 008). The field every caller should key on. */
  candidateId: string;
  /** @deprecated back-compat alias for `candidateId`, present only when `source === 'deployment'`. */
  deploymentId?: string;
  /** Whether this candidate is a live deployment on this host or a capture held by a provider (spec 008). */
  source: 'deployment' | 'provider';
  /** Whether the app identity was read from a record inside the capture, or inferred from its location (spec 008). */
  confidence: 'marker' | 'path';
  lineageId: string;
  app: string;
  name: string;
  subdomain: string | null;
  host: string | null;
  appVersion: string | null;
  channel: string | null;
  carriesEnv: boolean;
  capturedAt: string | null;
  hasIdentityRecord: boolean;
  skew: RestoreSkewVerdict;
  requiredAcknowledgements: string[];
  warnings: RestoreWarning[];
};

/** One family of candidates sharing a `lineageId`, newest-first within it. */
export type RestoreCandidateLineage = {
  lineageId: string;
  candidates: RestoreCandidate[];
};

export type ListRestoreCandidatesResponse = {
  appId: string;
  lineages: RestoreCandidateLineage[];
  // `null` / `true` whenever two or more distinct lineages match — no default
  // is offered and the operator must pick explicitly.
  defaultCandidateId: string | null;
  requiresExplicitChoice: boolean;
};

// ---------------------------------------------------------------------------
// restore@1 provider half (spec 008): snapshot index + request queue.
// ---------------------------------------------------------------------------

/**
 * What a restore provider knows about the app inside one capture, read from a
 * `.hola/instance.json`-shaped identity record when present. Every field is
 * optional: `app` is present only when an identity record was actually found
 * (FR-048); `installName` is the installation's own directory-derived name
 * when the record is absent but a plausible path shape is (FR-049/FR-050) —
 * NEVER an app id, and never treated as one.
 */
export type RestoreCaptureIdentity = {
  app?: string;
  installName?: string;
  lineageId?: string;
  appVersion?: string | null;
  channel?: string | null;
  subdomain?: string | null;
  host?: string | null;
  writtenAt?: string | null;
};

/** One capture a restore provider holds (spec 008). Metadata only — no captured bytes ever travel here. */
export type RestoreIndexEntry = {
  /** Provider-assigned, unique within its own index. */
  captureId: string;
  /** ISO 8601 — when the capture was taken. */
  takenAt: string;
  sizeBytes: number;
  /**
   * Where the capture sits in the provider's own repository — the provider's
   * statement, never a path on this host. The server reads it for exactly two
   * things and writes it nowhere: inferring an installation name when the
   * capture carries no identity record (FR-049), and locating the app data
   * root inside a delivered tree when no `.hola` marker is present to find
   * (FR-041 — a capture predating spec 006 has none). Both uses resolve it
   * under the request's own destination and prove strict containment, so a
   * `..`-carrying or absolute-escaping value is refused, not followed.
   */
  location: string;
  /** `null` when no identity record was found inside the capture at all (FR-048). */
  identity: RestoreCaptureIdentity | null;
};

/** Body of `POST /api/contracts/restore/index` (spec 008). Replaces the provider's index wholesale. */
export type PublishRestoreIndexRequest = { entries: RestoreIndexEntry[] };

/** Lifecycle of one restore request (spec 008, data-model.md §4b). */
export type RestoreRequestStatus = 'pending' | 'claimed' | 'completed' | 'failed' | 'expired';

/**
 * What the poll response hands the provider for one pending request —
 * deliberately minimal: the provider is never told which app or which install
 * it's serving (data-model.md §4c).
 */
export type RestoreRequestForProvider = {
  id: string;
  captureId: string;
  destination: string;
  deadlineAt: string;
};

/** Body of `POST /api/contracts/restore/requests/:id/complete` (spec 008). */
export type CompleteRestoreRequestRequest = { outcome: 'completed' | 'failed'; reason?: string };

/**
 * How a push overwrites the target directory (#409). `mirror` is rsync
 * `--delete` — the local tree becomes the server tree, so files only on the
 * server are removed. `additive` (the default) copies in without deleting.
 * Declared per target rather than as a CLI flag: mirror semantics are a property
 * of what the directory *is*, and a stray `--delete` against an additive target
 * would silently destroy data.
 */
export type AppPushMode = 'mirror' | 'additive';

/**
 * Whether the app is stopped for the duration of a push (#409). `stop` for apps
 * that hold open handles on the data being replaced (Calibre-Web and
 * `metadata.db`); `none` (the default) leaves it running.
 */
export type AppPushQuiesce = 'stop' | 'none';

/**
 * A directory an app declares as pushable in its bundle manifest's `push` block
 * (#409), so `hola app data push` can bulk-load data (an ebook library, a media
 * tree, a document archive) that's too big or too structured for the app's own
 * web upload.
 *
 * `path` is **relative to the app's data root** — never a container path and
 * never absolute. The server resolves it against `<HOLA_APPS_BIND_ROOT>/<id>/`
 * and verifies containment before handing it out, so a manifest can't declare
 * its way into another app's data (see `resolveContainedDir`).
 */
export type AppPushTarget = {
  /** Stable identifier the CLI takes as an argument. */
  id: string;
  /** Human-friendly name shown by `--list`. */
  label: string;
  /** Help text — what the operator should point at it. */
  description?: string;
  /** Directory relative to the app's data root. */
  path: string;
  /** Defaults to `additive`. */
  mode?: AppPushMode;
  /** Defaults to `none`. */
  quiesce?: AppPushQuiesce;
  /**
   * Run inside one of the app's own compose services after the bytes land — for
   * apps that want a reindex/reconnect instead of a `quiesce: stop` bounce. Same
   * exec-form shape as a backup hook.
   */
  postHook?: AppBackupHook;
};

/**
 * An optional Docker Compose profile an app declares in its bundle manifest
 * (#162). A profiled compose service (`profiles: [<key>]`) is NOT started unless
 * its profile is active, so this is how an app offers an *optional* heavy
 * dependency (e.g. Postiz's Elasticsearch visibility store) that the operator can
 * turn on at install time, and turn on or off later on the installed app
 * (`PUT /api/deployments/:id/profiles`, #702). `key` is the compose profile name (the activation
 * token); `label`/`description` drive the wizard checkbox; `default` pre-selects
 * it when the caller doesn't specify a set.
 */
export type AppProfileConfig = {
  key: string;
  label: string;
  description?: string;
  default?: boolean;
};

/** Result of {@link checkUpgradePath}: ok, or a rejection with an actionable next step. */
export type UpgradePathResult =
  | { ok: true }
  | {
      ok: false;
      code: 'min-from-version' | 'waypoint-required';
      message: string;
      /** The version the caller should promote to first, before retrying the target. */
      suggestedVersion: string;
    }
  | {
      ok: false;
      /**
       * The target declares a `minFromVersion`/`waypoints` constraint but a version
       * involved has no numeric order (missing, `latest`, a branch name), so the
       * path cannot be proven safe (spec 014 FR-004). There is no next step to
       * suggest; the operator pins concrete versions.
       */
      code: 'upgrade-path-unverifiable';
      message: string;
      suggestedVersion?: undefined;
    };

/** Whether a version string has a numeric order to judge (`latest`, `main` do not). */
function isOrderableVersion(v: string | undefined): v is string {
  return !!v && /^(?:cli-)?v?\d/.test(v.trim());
}

/**
 * Validate a catalog-app upgrade against the target version's upgrade metadata
 * (#284 Phase 0). Rejects an illegal jump — below the `minFromVersion` floor, or
 * skipping past a required `waypoint` — with an actionable next version.
 *
 * Only enforced for an actual forward upgrade (`toVersion` newer than
 * `fromVersion`). Same-version re-promotes and downgrades/rollbacks pass
 * through — those paths are the caller's concern, not a skip-guard's.
 *
 * Fails CLOSED (spec 014 FR-004, #284): when the target declares a
 * `minFromVersion` or `waypoints` constraint and the current version, the
 * target version or a constraint version has no numeric order, the path cannot
 * be proven safe and is refused (`upgrade-path-unverifiable`). It used to pass
 * through, which let exactly the jump the constraint exists to stop proceed
 * whenever a version string was unusual. Targets with no such constraint are
 * unaffected.
 */
export function checkUpgradePath(
  fromVersion: string | undefined,
  toVersion: string | undefined,
  meta?: AppUpgradeMeta,
): UpgradePathResult {
  const waypoints = meta?.waypoints ?? [];
  const constrained = Boolean(meta?.minFromVersion) || waypoints.length > 0;
  if (!meta || !constrained) return { ok: true };
  // A same-version re-promote crosses no constraint, whatever the version string.
  if (fromVersion !== undefined && fromVersion === toVersion) return { ok: true };
  const unorderable = [fromVersion, toVersion, meta.minFromVersion, ...waypoints]
    .filter((v, i) => i < 2 || v !== undefined)
    .filter((v) => !isOrderableVersion(v));
  if (unorderable.length > 0) {
    const shown = unorderable.map((v) => (v ? `'${v}'` : '(none)')).join(', ');
    return {
      ok: false,
      code: 'upgrade-path-unverifiable',
      message:
        `This version declares an upgrade path (minimum starting version or required waypoints), ` +
        `but ${shown} has no comparable version number, so the path from ${fromVersion ?? '(unknown)'} ` +
        `to ${toVersion ?? '(unknown)'} cannot be checked. Pin concrete versions and try again.`,
    };
  }
  // Narrowed by the orderability check above.
  if (!fromVersion || !toVersion) return { ok: true };
  if (!isNewerVersion(toVersion, fromVersion)) return { ok: true };

  // Floor (H2): the deployment must already be at/above minFromVersion.
  if (meta.minFromVersion && isNewerVersion(meta.minFromVersion, fromVersion)) {
    return {
      ok: false,
      code: 'min-from-version',
      message:
        `This version requires upgrading from at least ${meta.minFromVersion}, but the deployment ` +
        `is on ${fromVersion}. Upgrade to ${meta.minFromVersion} first, then continue.`,
      suggestedVersion: meta.minFromVersion,
    };
  }

  // Waypoints (H2): can't skip past one. The next required stop is the lowest
  // waypoint strictly between the current and target versions.
  const next = waypoints
    .filter((w) => isNewerVersion(w, fromVersion) && isNewerVersion(toVersion, w))
    .sort(compareVersions)[0];
  if (next) {
    return {
      ok: false,
      code: 'waypoint-required',
      message:
        `Upgrading ${fromVersion} → ${toVersion} must pass through ${next} first. ` +
        `Promote to ${next}, let it settle, then continue.`,
      suggestedVersion: next,
    };
  }

  return { ok: true };
}

// ------------------------------------------------------
// Platform compatibility (spec 015, hola#417)
// ------------------------------------------------------

/**
 * A Hola version string a bundle may name as its floor, and a running version
 * the server may compare against: `MAJOR.MINOR.PATCH[-PRERELEASE]`, optionally
 * with a leading `v`. Anything else (`latest`, `main`, `1.2`, `unknown`) is not a
 * version. The try-hola/apps validator (`checkMinHolaVersion` in
 * bin/validate-manifest.mjs) applies this same pattern — keep them in step.
 */
export const HOLA_VERSION_PATTERN = /^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export function isValidHolaVersion(v: unknown): v is string {
  return typeof v === 'string' && HOLA_VERSION_PATTERN.test(v.trim());
}

/** Result of {@link checkPlatformCompat}. */
export type PlatformCompatResult =
  | { ok: true }
  | {
      ok: false;
      code: 'hola-version-too-old' | 'min-hola-version-malformed' | 'hola-version-unknown';
      message: string;
      /** The floor as declared (verbatim, even when malformed). */
      required: string;
      /** The running Hola version, or `unknown`. */
      running: string;
    };

/**
 * Judge a bundle version's declared platform floor (`minHolaVersion`) against
 * the running Hola version. Mirrors {@link checkUpgradePath}'s typed style.
 *
 * Fails CLOSED in both directions a requirement can be unreadable:
 * - a malformed floor is refused, not treated as "no floor" — the author
 *   declared a requirement this host cannot read, and ignoring it is exactly the
 *   fail-open behaviour the field exists to end;
 * - an unknown/unparseable running version is refused for any floored bundle —
 *   "could not check" is never "compatible".
 *
 * No floor (absent/empty) is always compatible: existing bundles are untouched.
 * Ordering is {@link compareVersions}: `0.11.0-rc.18` is OLDER than `0.11.0`.
 */
export function checkPlatformCompat(
  running: string | undefined,
  minHolaVersion: string | undefined,
): PlatformCompatResult {
  if (minHolaVersion === undefined || minHolaVersion === null || minHolaVersion === '') return { ok: true };
  const required = String(minHolaVersion);
  const run = running && running.trim() ? running.trim() : 'unknown';
  if (!isValidHolaVersion(required)) {
    return {
      ok: false,
      code: 'min-hola-version-malformed',
      message: `This app version declares an unreadable minimum Hola version ('${required}'), so this host cannot tell whether it can run it. The package must declare a version like 0.11.0.`,
      required,
      running: run,
    };
  }
  if (!isValidHolaVersion(run)) {
    return {
      ok: false,
      code: 'hola-version-unknown',
      message: `This app version requires Hola ${required} or newer, but this host cannot determine its own Hola version ('${run}').`,
      required,
      running: run,
    };
  }
  if (compareVersions(run, required) < 0) {
    return {
      ok: false,
      code: 'hola-version-too-old',
      message: `This app version requires Hola ${required} or newer; this host runs ${run}. Update Hola, or install an earlier version of the app.`,
      required,
      running: run,
    };
  }
  return { ok: true };
}

// ------------------------------------------------------
// Common helpers
// ------------------------------------------------------
export type PageRequest = {
  page?: number;
  limit?: number;
  q?: string;
};

export type PageResponse<T> = {
  items: T[];
  page: number;
  limit: number;
  total: number;
};

export type ErrorResponse = {
  error: {
    code: string;
    message: string;
    details?: unknown;
    /** What the operator can do next (MCP control plane and others that name one). */
    action?: string;
    /** A closed code qualifying `code`. */
    reason?: string;
    requestId?: string;
  };
};

// ------------------------------------------------------
// Health / Hello (existing)
// ------------------------------------------------------
export type HealthResponse = {
  ok: boolean;
  ts: string; // ISO timestamp
};

export type HelloResponse = {
  message: string;
};

// ------------------------------------------------------
// Identity and Authentication (Phase 3)
// ------------------------------------------------------
export type PrincipalType = 'user' | 'service' | 'system';

export type Principal = {
  id: string;
  type: PrincipalType;
  name: string;
  email?: string;
  roles: string[];
  capabilities: string[];
  metadata?: Record<string, unknown>;
};

export type AuthContext = {
  isAuthenticated: boolean;
  principal?: Principal;
  error?: string;
};

// Standard application capabilities
export const CAPABILITIES = {
  // Read operations
  READ_SYSTEM: 'read:system',
  READ_DEPLOYMENTS: 'read:deployments',
  READ_LOGS: 'read:logs',
  READ_BACKUPS: 'read:backups',
  READ_CATALOG: 'read:catalog',
  // Reading an app's *secret* env values, separately from reading its
  // configuration (F03). Held by `*`/admin; deliberately absent from the
  // read-only set an authenticated non-admin dashboard user receives, who
  // would otherwise retrieve every app's database password from a routine
  // configuration read. Enforced where the response is shaped rather than as a
  // route capability: the route stays readable, the credentials do not.
  READ_SECRETS: 'read:secrets',

  // Write operations
  WRITE_DEPLOYMENTS: 'write:deployments',
  WRITE_SETTINGS: 'write:settings',
  WRITE_BACKUPS: 'write:backups',

  // Management operations
  MANAGE_SYSTEM: 'manage:system',
  MANAGE_USERS: 'manage:users',
  // Granting, declining and revoking privileges on a deployment (spec 012).
  // Held only by `*`/admin; read-only principals can see grants but not change them.
  MANAGE_GRANTS: 'manage:grants',

  // Special capabilities
  ADMIN: 'admin',
  ALL: '*',
} as const;

export type Capability = (typeof CAPABILITIES)[keyof typeof CAPABILITIES];

// Auth API endpoints.
// `me` returns the current principal. `config` is an UNAUTHENTICATED endpoint the
// web dashboard reads at boot to learn how to log in (OIDC vs admin-key). `login`/
// `logout` back the admin-key session fallback (sets/clears an HttpOnly cookie);
// the OIDC path exchanges codes in the browser and sends a Bearer JWT instead.
export const AUTH_API = {
  me: '/api/auth/me',
  config: '/api/auth/config',
  login: '/api/auth/login',
  logout: '/api/auth/logout',
  // Admin-key browser sessions (spec 012): list / revoke all, and revoke one.
  sessions: '/api/auth/sessions',
  session: (id: string) => `/api/auth/sessions/${encodeURIComponent(id)}`,
} as const;

export type GetAuthMeResponse = Principal;

/**
 * GET /api/auth/config — tells the dashboard how to authenticate. Served without
 * auth so the SPA can fetch it before it has a credential.
 *  - `mode: 'none'`   — auth disabled (HOLA_USE_AUTH=false); the SPA loads directly.
 *  - `mode: 'oidc'`   — run the Authorization Code + PKCE flow against `oidc`.
 *  - `mode: 'apikey'` — auth on but no OIDC; the SPA shows an admin-key login.
 */
export type AuthConfigResponse = {
  authRequired: boolean;
  mode: 'none' | 'oidc' | 'apikey';
  oidc?: {
    issuer: string;
    clientId: string;
    redirectUri: string;
    audience: string;
    scopes: string[];
  };
};

// POST /api/auth/login — admin-key session fallback.
export type AuthLoginRequest = { key: string };
export type AuthLoginResponse = { ok: true; principal: Principal };

// GET /api/me
export type GetMeResponse = Principal;

// ------------------------------------------------------
// Dashboard Summary
// ------------------------------------------------------
export type JobType = 'install' | 'update' | 'backup' | 'restore' | 'start' | 'stop' | 'restart';
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed';

export type SummaryJob = {
  id: string;
  deploymentId: string;
  type: JobType;
  app: string;
  status: JobStatus;
  progress?: number;
  timestamp: string; // human or ISO, UI can render either
};

export type SystemStatus = {
  docker: { ok: boolean; version?: string };
  disk: { freeBytes: number; totalBytes: number };
  version: { hola: string; compose: string };
  oras?: { ok: boolean; version?: string };
  authentik?: { ok: boolean };
  /**
   * App network isolation (spec 012): `enforce` keeps every app on its own
   * network; `legacy` is the operator's rollback to the shared network.
   */
  networkIsolation?: { mode: NetworkIsolationMode };
};

export type NetworkIsolationMode = 'enforce' | 'legacy';

/**
 * Under `enforce`, one app is not isolated yet (#848): containers of its
 * services are still on the shared `hola` network, where a restart would take
 * them off. Says why they are still there and what happens next.
 */
export type NetworkIsolationNotInForce = {
  /** The services with a running container on `hola`. */
  services: string[];
  /** When this was first noticed (ISO 8601). */
  since: string;
  /** Operator-facing explanation: the cause, and whether a retry is coming. */
  message: string;
};

/** Grant changes on a running deployment (spec 012). */
export type AddDeploymentGrantsRequest = {
  grants?: string[];
  elevatedConsents?: string[];
  /** Endpoint ids (`mcp[].id`) to enable MCP aggregation for and consent to (spec 002, slice 02). */
  mcpConsents?: string[];
};
/**
 * What a grant change did to the deployment (#780). The answer the CLI and the dashboard
 * report, so a missing `jobId` is never read as "the app is not running":
 *  - `restart-queued`: a restart job re-applies it (`jobId` is set);
 *  - `applied`: it takes effect without a restart (an MCP-only change: the gateway's
 *    channel is reconciled, the app's containers do not change);
 *  - `next-start`: the deployment is stopped or has never started; it applies when it next starts;
 *  - `unchanged`: everything named was already held, so nothing changed.
 */
export type DeploymentGrantChangeOutcome = 'restart-queued' | 'applied' | 'next-start' | 'unchanged';
export type DeploymentGrantChangeResponse = {
  deploymentId: string;
  jobId?: string;
  /** Absent only from a server older than #780; a client then falls back to the deployment's status. */
  outcome?: DeploymentGrantChangeOutcome;
};

/** One browser session, as listed to an administrator (spec 012). Never carries the session secret. */
export type BrowserSessionSummary = {
  id: string;
  principalId: string;
  principalName?: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  userAgent?: string;
  ip?: string;
  /** Set on the listing: this is the session the request was made with. */
  current?: boolean;
};
export type ListSessionsResponse = { items: BrowserSessionSummary[] };

export type GetSummaryResponse = {
  deploymentsCount: number;
  activeJobsCount: number;
  alertsCount: number;
  recentJobs: SummaryJob[];
  system: SystemStatus;
};

// ------------------------------------------------------
// Catalog
// ------------------------------------------------------
/**
 * Where a catalog came from: `verified` is the built-in first-party source,
 * `custom` is one an operator added.
 *
 * **This says nothing about signatures** (F05). The value predates any
 * signature work and is a provenance label, not a cryptographic claim — no
 * bundle in the shipped catalog is signed. The dashboard therefore renders
 * `verified` as "first-party"; the wire value is kept for compatibility.
 */
export type CatalogSourceTrust = 'verified' | 'custom';

/**
 * Which trust root judged a bundle's signature (spec 013):
 *   - `official`  the built-in root of the official `hola` catalog — the
 *                 try-hola/apps publishing workflow's keyless identity.
 *   - `operator`  the operator's `HOLA_SIGNATURE_TRUST_*` configuration.
 *   - `none`      no trust root applies to this source; nothing was checked.
 */
export type TrustSource = 'official' | 'operator' | 'none';

/** Whether a signature policy is HOLA_SIGNATURE_POLICY's unset default or the operator's explicit value. */
export type SignaturePolicySource = 'default' | 'operator';

/** F05 three-state verdict. `verified` is the ONLY state that means "signed by a trusted identity". */
export type BundleSignatureStatus = 'verified' | 'unsigned' | 'unverifiable';

/**
 * A bundle's signature verdict plus its provenance (spec 013), carried from the
 * bundle pull through the draft onto the deployment's release record.
 */
export type BundleSignatureRecord = {
  status: BundleSignatureStatus;
  /** Why — always present, plain language (never claims more than `status`). */
  reason: string;
  /** Pinned digest the verdict is about (`sha256:…`), when known. */
  digest?: string;
  trustSource: TrustSource;
  /** Fingerprint of the trust root that judged it; server-internal, never served by the API. */
  trustFingerprint?: string;
  /** Human description of that trust root (identity/issuer or key path). */
  trustDescription?: string;
  /**
   * The EFFECTIVE policy this bundle was judged under (`none` means verification
   * was not attempted). Per source: with HOLA_SIGNATURE_POLICY unset the official
   * catalog is `required` and everything else `optional`.
   */
  policy: 'none' | 'optional' | 'required';
  /**
   * Where `policy` came from: `default` (HOLA_SIGNATURE_POLICY unset) or
   * `operator` (set explicitly; applies to every source). Absent on records
   * written before this was recorded.
   */
  policySource?: SignaturePolicySource;
  /** True when a persisted verified verdict was reused for an unchanged digest + trust root. */
  fromCache: boolean;
  checkedAt: string;
};

/**
 * The verdict as served on a deployment (spec 013): the record of the ACTIVE
 * release minus the internal fingerprint, plus `trustChanged` when the trust
 * root that would apply now differs from the one recorded. `not-recorded` is a
 * release created before verdicts were recorded.
 */
export type DeploymentSignature =
  (Omit<BundleSignatureRecord, 'trustFingerprint'> & { trustChanged: boolean }) | { status: 'not-recorded' };

/** Trust root that applies to a catalog source's bundles (spec 013). */
export type CatalogSourceSignatureTrust = {
  source: TrustSource;
  description: string;
  /** Effective signature policy for this source's bundles (official: refs in the official namespace). */
  policy?: 'none' | 'optional' | 'required';
  /** `default` when HOLA_SIGNATURE_POLICY is unset, `operator` when it is set. */
  policySource?: SignaturePolicySource;
};

export type CatalogApp = {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  rating: number;
  downloads: string | number;
  tags: string[];
  featured: boolean;
  // Which catalog source this app comes from (defaults to `hola`, the built-in
  // public catalog) and its trust level, so the UI can badge custom sources.
  source: string;
  trust: CatalogSourceTrust;
  // Newest **stable** version (resolved the same way "latest" resolves at
  // install time on the stable channel — #428), so the browse listing can show
  // it without a drill-down request. Omitted if the source has no stable
  // version (an app that only publishes to a non-stable channel is still
  // listed, via `channels`, with no version shown).
  version?: string;
  // Distinct well-formed channels this app has at least one version on (#428),
  // `stable` first when present then alphabetical. Lets a client decide whether
  // to offer a channel choice without a versions drill-down. The server always
  // emits this; optional in the type only so pre-existing typed fixtures compile.
  channels?: string[];
  // Official catalog only (source `hola`, spec 017): how well the app is known
  // to work. Display-only — no install, upgrade or policy decision reads it.
  qualification?: CatalogQualification;
};

export type GetCatalogAppsRequest = PageRequest & {
  query?: string;
  category?: string;
  // Restrict the listing to a single catalog source id (Slice 2). Omitted =>
  // merge across all enabled sources. The built-in public catalog is `hola`.
  source?: string;
  // Leave out apps that publish no stable version (only pre-release channels).
  // The dashboard sets it for an operator not enrolled in pre-releases (ADR 0005
  // §7): such an app has no version to show, and its Install routes to its only,
  // pre-release, channel. Filtered before paging, so `total` and pages stay
  // right. Omitted => listed, as before (the CLI and SDK default).
  hidePrereleaseOnly?: boolean;
};

// ------------------------------------------------------
// Registry credentials (private OCI pulls)
// ------------------------------------------------------

/**
 * A stored registry credential, as returned to clients. The password/token is
 * NEVER serialized — only the metadata needed to pick a credential is exposed.
 * `registry` is the host (optionally host/path) the credential authorizes, e.g.
 * `ghcr.io` or `ghcr.io/acme`.
 */
export type RegistryCredentialRecord = {
  id: string;
  registry: string;
  username: string;
};

export type AddRegistryCredentialRequest = {
  registry: string;
  username: string;
  /** The secret token (e.g. a GHCR PAT with read:packages). Write-only. */
  password: string;
  /** Optional stable id; the server generates one when omitted. */
  id?: string;
};

export type ListRegistryCredentialsResponse = {
  items: RegistryCredentialRecord[];
};

/**
 * Install a package straight from an OCI reference (e.g.
 * `ghcr.io/acme/hola-cms:0.1.0`), bypassing the catalog index. `credentialRef`
 * names a stored RegistryCredentialRecord used for both the `oras pull` and the
 * runtime image pull when the ref points at a private registry.
 */
export type InstallFromRefRequest = {
  ociRef: string;
  credentialRef?: string;
  name?: string;
  version?: string;
};

export type InstallFromRefResponse = {
  draftId: string;
};

// ------------------------------------------------------
// Catalog sources (managed list of catalog.json indexes)
// ------------------------------------------------------

/**
 * A registered catalog source. `type: 'index-url'` points at a catalog.json (the
 * SAME schema as the public catalog, hosted elsewhere). `auth` names a stored
 * registry credential used to pull the source's private packages. `trust` badges
 * the source in the UI; the built-in `hola` source is `verified`, user-added
 * sources are `custom`.
 */
export type CatalogSourceRecord = {
  id: string;
  name: string;
  type: 'index-url';
  url: string;
  auth?: { registry: string; credentialRef: string };
  /**
   * Registry glob patterns this source's bundles are permitted to pull from
   * (e.g. `ghcr.io/pofallon/*`). Adds to the server's baseline
   * `HOLA_REGISTRY_ALLOWLIST` for any pull sourced from this catalog — the
   * operator's explicit consent to trust a first-party registry without
   * registering a credential (which is only needed for *private* packages).
   * Default empty: behaviour matches the pre-existing baseline allowlist only.
   */
  allowRegistries?: string[];
  trust: CatalogSourceTrust;
  enabled: boolean;
  /** Which signature trust root applies to this source's bundles (spec 013); derived, read-only. */
  signatureTrust?: CatalogSourceSignatureTrust;
};

export type AddCatalogSourceRequest = {
  id: string;
  name: string;
  url: string;
  auth?: { registry: string; credentialRef: string };
  /** Optional registry globs (e.g. `ghcr.io/pofallon/*`) — see CatalogSourceRecord. */
  allowRegistries?: string[];
  enabled?: boolean;
};

/**
 * Patch an existing custom catalog source. Every field is optional; only the
 * ones supplied change. `id`, `type` and `trust` are not patchable — the id is
 * the key, and the other two are derived.
 *
 * Chiefly exists so `allowRegistries` can be added to a source after the fact
 * (the usual fix for a `REF_NOT_ALLOWED` pull) without deleting and re-adding it.
 * Pass `allowRegistries: []` to clear it.
 */
export type UpdateCatalogSourceRequest = {
  name?: string;
  url?: string;
  auth?: { registry: string; credentialRef: string } | null;
  allowRegistries?: string[];
  enabled?: boolean;
};

/**
 * `details` on a `REF_NOT_ALLOWED` (403) error. The pull was blocked because the
 * bundle's registry isn't covered by the effective allowlist.
 *
 * Carried as structured data so a client can OFFER the fix — PATCH
 * `suggestedGlob` into the owning source's `allowRegistries` — instead of asking
 * the operator to re-read the prose message and retype it. Clients must read
 * these fields rather than regex the message, which is free to change.
 */
export type RefNotAllowedDetails = {
  /** The blocked OCI reference, e.g. `ghcr.io/acme/hola-cms:0.1.13`. */
  ref: string;
  /**
   * The narrowest glob that would permit `ref` — the registry host plus the
   * publishing namespace (e.g. `ghcr.io/acme/*`). Valid input for a source's
   * `allowRegistries` or the `HOLA_REGISTRY_ALLOWLIST` baseline.
   */
  suggestedGlob: string;
  /** The effective allowlist that rejected the ref (baseline + any consents). */
  allowed: string[];
};

/**
 * Narrowest allowlist glob covering an OCI ref: the host plus the publishing
 * namespace, so allowing one app doesn't silently allow an unrelated org on the
 * same registry. `ghcr.io/acme/hola-cms:0.1.13` → `ghcr.io/acme/*`; a
 * namespace-less ref (`registry.example.com/app:1`) → `registry.example.com/*`.
 *
 * Output is deliberately restricted to the `host/…/*` shape the server's glob
 * validator accepts, so a suggestion is always directly submittable.
 */
export function suggestRegistryGlob(ociRef: string): string {
  // Drop any digest/tag before splitting: a tag can't contain `/`, but a digest
  // (`@sha256:…`) must not be mistaken for a path segment.
  const withoutDigest = ociRef.split('@')[0];
  const segments = withoutDigest.split('/').filter(Boolean);
  const host = segments[0] ?? '';
  // host + namespace when the ref has one (host/ns/name), else just the host.
  const namespace = segments.length >= 3 ? segments[1] : undefined;
  return namespace ? `${host}/${namespace}/*` : `${host}/*`;
}

/**
 * Probe a catalog.json before adding it as a source. Read-only: nothing is
 * stored, so this is safe to call on every keystroke-settled URL.
 */
export type PreviewCatalogSourceRequest = {
  url: string;
};

/** One registry namespace a previewed catalog's apps publish bundles from. */
export type CatalogSourcePreviewRegistry = {
  /** The glob that would permit it — see `suggestRegistryGlob`. */
  glob: string;
  /** How many of the catalog's apps publish under it (for "12 apps" context). */
  appCount: number;
  /**
   * True when the server's baseline `HOLA_REGISTRY_ALLOWLIST` already covers it,
   * so no per-source consent is needed. The UI shows these as already-allowed
   * rather than asking for a grant that would be a no-op.
   */
  covered: boolean;
};

/**
 * What a catalog.json turned out to contain. Doubles as URL validation: a
 * catalog that can't be fetched or parsed fails the request outright rather than
 * being discovered later as a silently empty source.
 */
export type PreviewCatalogSourceResponse = {
  /** Apps listed in the catalog. */
  appCount: number;
  /** Distinct publishing registries, most-used first. */
  registries: CatalogSourcePreviewRegistry[];
  /**
   * Apps whose versions carry no OCI ref at all. They can't be installed from a
   * bundle, so no registry consent would help them — surfaced so a catalog that
   * previews as "0 registries" isn't mistaken for a broken probe.
   */
  appsWithoutRefs: number;
};

export type ListCatalogSourcesResponse = {
  items: CatalogSourceRecord[];
};

/**
 * Result of re-pulling every enabled catalog source. `sources` reports each
 * source's outcome individually so one bad source (unreachable URL, bad JSON)
 * doesn't silently mask the others succeeding.
 */
export type RefreshCatalogResponse = {
  success: boolean;
  timestamp: string;
  sources: Array<{ id: string; name: string; ok: boolean; error?: string }>;
};

export type GetCatalogAppsResponse = PageResponse<CatalogApp>;

export type GetCatalogAppResponse = CatalogApp & {
  versions: string[];
};

export type CatalogAppVersion = {
  version: string;
  createdAt: string;
  // Release channel this version entry is listed on (#428); absent on a
  // catalog entry means `stable`. The server always emits it (resolved);
  // optional in the type only so pre-existing typed fixtures compile.
  channel?: string;
  // Platform floor the catalog index advertises for this version (spec 015,
  // `gatedVersions[]`), and whether the running host satisfies it. Both are
  // present only for a floored entry; an unfloored entry is always compatible.
  minHolaVersion?: string;
  compatible?: boolean;
};

export type GetCatalogAppVersionsResponse = {
  items: CatalogAppVersion[];
  total: number;
};

/**
 * Data type a catalog manifest can declare for an env var, driving both
 * typed input rendering (install wizard) and validation (`param-validate.ts`).
 * Absent `type` behaves as `'string'` with no extra constraints. Adding a new
 * value here is additive: an older server/web build that doesn't recognize it
 * degrades to untyped (free-text) rather than failing — see ADR 0003.
 */
export type ParamType = 'string' | 'integer' | 'port' | 'boolean' | 'enum' | 'url' | 'email' | 'timezone';

/**
 * Recipe for the install wizard's "generate" wand and non-interactive CLI
 * installs to mint a secret value. Only meaningful when `AppEnvVar.isSecret`
 * is true (`validateParamSpec` flags it otherwise).
 */
export type ParamGenerate = {
  /**
   * `hex`: lowercase hex. `base64`: urlsafe base64 WITHOUT padding (base64url).
   * `base64-standard`: standard base64 (`+`, `/`) WITH `=` padding, e.g. the part
   * after `base64:` in a Laravel `APP_KEY` (#707). `fernet`: a Fernet key
   * (urlsafe, padded, always 32 bytes).
   */
  kind: 'hex' | 'base64' | 'base64-standard' | 'fernet';
  /** Byte length fed to the generator (not output string length). Default 32. */
  length?: number;
};

/** One selectable choice for a `type: 'enum'` param. */
export type ParamEnumOption = {
  value: string;
  label?: string;
  description?: string;
};

export type AppEnvVar = {
  key: string;
  value: string;
  isSecret: boolean;
  description?: string;
  /** Human-facing label; falls back to `key` when absent. */
  label?: string;
  /** Data type for input rendering + validation. Default `'string'`. */
  type?: ParamType;
  /**
   * Whether an empty value is an error. Tri-state — this is back-compat
   * critical, do not collapse it to a boolean:
   * - `true`  → empty value is an error, even if `isSecret` is false.
   * - `false` → empty value is OK, **even for secrets**. This is the escape
   *             hatch for optional secrets (e.g. an app whose admin password
   *             is auto-generated by the upstream image when left blank) —
   *             fixes the historical bug where *any* empty secret was forced
   *             required regardless of manifest intent.
   * - `undefined` → legacy rule: `isSecret` implies required, everything else
   *             is optional. Preserves the behavior of every manifest written
   *             before this field existed, so this whole extension is additive.
   */
  required?: boolean;
  /** Hide behind a collapsed "Advanced" section in the install wizard. */
  advanced?: boolean;
  /**
   * True for a row discovered by scanning the bundle's compose.yaml
   * `environment:` blocks rather than declared in the manifest's `defaultEnv`
   * — internal/hardcoded config the packager never curated a label or type
   * for (DB passwords shared between two containers, fixed ports, etc). The
   * UI treats these like `advanced: true` (collapsed by default) since they
   * lack packager-provided labels; never set on a manifest-declared row.
   */
  autoDetected?: boolean;
  /**
   * Server-owned (hola#788): this `autoDetected` row's Compose `environment:`
   * entry is a LITERAL (`KEY: "25"`), not `${KEY...}` interpolation, and the
   * compose never interpolates the key anywhere else. The literal in the
   * rendered compose wins over `.env`, so no value Hola stores can reach the
   * container: the row is read-only, its `value` is the literal, and an
   * operator write of any other value is refused (`ENV_FIXED_BY_BUNDLE`). A
   * bundle makes such a setting editable with `KEY: ${KEY:-25}`. Derived from
   * the release's compose on every write and read; a client cannot set it.
   */
  composeLiteral?: true;
  placeholder?: string;
  // --- string ---
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  // --- integer / port ---
  // (port implies a 1-65535 bound; if set, min/max may only narrow that
  // range, never widen it — see `validateParamValue`)
  min?: number;
  max?: number;
  // --- enum ---
  options?: ParamEnumOption[];
  // --- boolean ---
  // The literal string values stored in .env; default 'true'/'false'.
  trueValue?: string;
  falseValue?: string;
  // --- url ---
  httpsOnly?: boolean;
  // --- secret generation ---
  /** Generation recipe for the wand/CLI auto-fill. Only meaningful when `isSecret` is true. */
  generate?: ParamGenerate;
  // --- upgrade ---
  /**
   * The value an UPGRADE gives this key when the running release did not declare it (spec 002,
   * slice 06; Owner Decisions Pending 12). `value` stays the default a fresh install gets. It lets a
   * bundle add a setting whose new-install default would change what an existing install does, and
   * keep the existing behavior on upgrade, visibly. Must be a valid value of the key (checked by
   * `validateParamSpec`); never on a secret. A key the running release declared keeps its own value,
   * and a valid value remembered from an earlier release of the install (a rollback dropped the key,
   * hola#770) comes before this one.
   */
  upgradeValue?: string;
  // --- provenance ---
  /**
   * Edit provenance (hola#781): `true` once an operator has given this row a
   * value — changed it in the install wizard or the Configuration tab, set it
   * with `hola config --set`, or added the key. Absent on everything Hola writes
   * itself (a harvested or declared default, a generated secret, an
   * `upgradeValue`) and on rows stored before Hola recorded provenance.
   *
   * Server-owned: the write path derives it from what changed and ignores any
   * value a client sends, so a client cannot set or clear it. Once set it
   * stays on the row through upgrades, rollbacks and restore-on-install. An
   * upgrade always carries a marked row's value; an unmarked compose-harvested
   * (`autoDetected`) row still at the value its release's own bundle harvested
   * is the bundle's, and takes the new bundle's value instead
   * (`isUntouchedAutoDetected` in the server's `upgrade-env.ts`).
   *
   * Carries no value, so it is returned as-is when a secret is redacted.
   */
  operatorSet?: true;
  /**
   * RESPONSE-ONLY marker (F03): this row's `value` was withheld, because the
   * reading principal does not hold `read:secrets`. `value` is `''` — which is
   * indistinguishable from a genuinely empty secret without this flag, so a
   * client MUST NOT render `(empty)` for a row carrying it.
   *
   * It is also a WRITE-SIDE instruction, and the reason redaction is safe to
   * apply to an editable surface: a client may echo a redacted row back
   * verbatim, and the server reads the flag as "no new value supplied for this
   * key" and keeps the stored secret (`hardenAppEnv`/`mergeAppEnv` in
   * `services/core/draft.ts`). Clearing a secret is therefore an explicit act —
   * send the row with `value: ''` and no flag.
   *
   * Never persisted: the write path strips it before anything reaches a
   * manifest, so a forged flag cannot make a stored row read as redacted.
   */
  valueRedacted?: true;
};

/**
 * Withhold every secret value in a set of env rows, for a principal that may
 * read an app's configuration but not its credentials (F03).
 *
 * Applied at the response boundary, not in the service layer: the services that
 * assemble these rows have no request context, and the same rows are the
 * carry-forward source for upgrades and the restore-on-install env merge, which
 * run as the platform and must keep real values. Redaction is therefore a
 * property of one *answer to one caller*, never of the stored record.
 *
 * `isSecret` is the whole test. Nothing is inferred from a key's name: a row's
 * secrecy is declared by the packager in the bundle manifest and re-imposed by
 * the server on every write (`hardenAppEnv`), so it is already the platform's
 * own fact rather than the client's.
 */
export function redactSecretEnvValues(rows: AppEnvVar[]): AppEnvVar[] {
  return rows.map((row) => (row.isSecret ? { ...row, value: '', valueRedacted: true as const } : row));
}

/**
 * Drop the response-only redaction marker from a row a client sent back (F03).
 * Used on the write path after the flag has been consumed as "keep the stored
 * value" — see {@link AppEnvVar.valueRedacted}.
 */
export function withoutRedactionMarker(row: AppEnvVar): AppEnvVar {
  if (!row.valueRedacted) return row;
  const { valueRedacted: _redacted, ...rest } = row;
  void _redacted;
  return rest;
}

/**
 * `row` with its edit provenance ({@link AppEnvVar.operatorSet}) set to
 * `operatorSet`: marked when true, the marker removed when false, so an
 * unmarked row never carries `operatorSet: false` into a stored record.
 */
export function withOperatorSet(row: AppEnvVar, operatorSet: boolean): AppEnvVar {
  const { operatorSet: _mark, ...rest } = row;
  void _mark;
  return operatorSet ? { ...rest, operatorSet: true } : rest;
}

/**
 * The write-side counterpart of {@link redactSecretEnvValues}, for a surface
 * whose PATCH REPLACES the whole row set rather than merging by key (F03).
 *
 * Every incoming row flagged `valueRedacted` has its value taken from the
 * stored row of the same key — the client was never shown that value, so it
 * cannot be supplying one, and a full replace would otherwise blank it. The
 * marker is stripped from every row either way, so it never persists.
 *
 * Deployment/draft env has its own merge (`hardenAppEnv`/`mergeAppEnv` in the
 * server's `services/core/draft.ts`) which also re-imposes the typed spec; this
 * is for row sets with no spec to protect, where the operator owns the whole
 * row — host `systemEnv`, notably.
 */
export function restoreWithheldEnvValues(storedEnv: AppEnvVar[], incomingEnv: AppEnvVar[]): AppEnvVar[] {
  const stored = new Map(storedEnv.map((e) => [e.key, e]));
  return incomingEnv.map((incoming) => {
    if (!incoming.valueRedacted) return incoming;
    return { ...withoutRedactionMarker(incoming), value: stored.get(incoming.key)?.value ?? '' };
  });
}

export type DraftDefaults = {
  ports: Array<{ host?: number; container: number; protocol: 'tcp' | 'udp' }>;
  volumes: Array<{ hostPath?: string; containerPath: string; readOnly?: boolean }>;
};

export type GetCatalogAppVersionDetailResponse = {
  // The concrete catalog version this detail resolves to. When the caller asks
  // for "latest" (the CLI/web default), the server resolves it to the newest
  // pinned release (e.g. "1.4.1") and reports it here so a draft/deployment can
  // persist a real version rather than an unknown one — which is what drives the
  // installed-version display and per-app update detection.
  version: string;
  // Signature verdict of the pulled bundle (spec 013), carried into the draft.
  bundleSignature?: BundleSignatureRecord;
  // Supply-chain attestation verdicts of the pulled bundle (spec 023).
  bundleSupplyChain?: BundleSupplyChainRecord;
  defaultEnv: AppEnvVar[];
  defaults: DraftDefaults;
  // The bundle's compose.yaml, used to seed a catalog-created draft's
  // composeOverride so it can be deployed without the user pasting compose.
  // Optional: clients that only need env/port defaults can ignore it.
  composeOverride?: string;
  // How the app integrates with auth/SSO, declared in its bundle manifest.
  // Drives provisioning at deploy time (see AppAuthConfig). Optional: apps
  // that don't declare it behave as `none` (no auth wiring).
  auth?: AppAuthConfig;
  // Cross-app capabilities the app consumes, declared in its bundle manifest
  // (e.g. `app-registry`). The server writes the corresponding feed into the
  // app's data root on app-set change; rendering is a bundle bolt-on (ADR 0002).
  consumes?: string[];
  // Capability contracts the app fills a role in, declared in its bundle
  // manifest (ADR 0004). `provides` is the performing side (backrest performs
  // `backup@1`); `accepts` is the subject side (a database-backed app accepts
  // `backup@1`, exposing its pre/post hooks in the `backup` block). Both are
  // canonical `id@version` refs against the server's closed contract table;
  // unknown refs are dropped at coercion time. Absent ⇒ fills no role, which is
  // reported as "not covered" rather than assumed fine.
  provides?: string[];
  accepts?: string[];
  // The plural `mcp` block (spec 002, slice 02): internal MCP endpoints the app
  // offers to the platform's aggregate endpoint (`mcp@1`), coerced at catalog
  // time. Declaring exposes nothing; the operator enables MCP per deployment and
  // consents per endpoint. Absent when the bundle declares none.
  mcp?: AppMcpEndpoint[];
  // Whether the app may be installed more than once, declared in its bundle
  // manifest (#246). Absent/false ⇒ singleton (the default): the server rejects a
  // second install unless the operator opts in per-install. `true` (e.g. a browser
  // desktop) lets a user run N independent instances at distinct subdomains.
  multiInstance?: boolean;
  // Oldest Hola release this bundle version runs on (spec 015, hola#417), read
  // from the bundle manifest — the authoritative copy. `platformCompat` is the
  // running host's verdict against it; both are absent when no floor is declared.
  minHolaVersion?: string;
  platformCompat?: PlatformCompatResult;
  // The app accepts large, slow uploads (spec 015, hola#623): on a host whose
  // stack advertises the upload lane its host gets the long request window.
  // Optional/degradable. Only a literal `true` in the manifest sets it.
  largeUploads?: true;
  // The compose service Traefik should route to and that receives injected auth
  // env, for multi-service apps whose web/ingress service isn't named after the
  // app id (the default heuristic). Sourced from the bundle manifest's
  // `ingress.service`.
  ingressService?: string;
  // Upgrade-safety metadata declared in the bundle manifest's `upgrade` block
  // (#284 Phase 0). Drives the server-side skip-guard on `promote` and the
  // dashboard's pre-upgrade warning. Optional: apps that don't declare it have
  // no upgrade restrictions.
  upgrade?: AppUpgradeMeta;
  // Per-app pre/post-backup hooks (#121) for transaction-consistent snapshots
  // (e.g. pg_dump before a file-level capture). Optional: most apps (and SQLite)
  // are fine with crash-consistent file snapshots and omit it. Plural participations
  // (spec 004) are accepted from the manifest and normalised on read.
  backup?: AppBackupDeclaration;
  // Data-root-relative paths `backup@1` should not capture (#705): re-creatable
  // trees such as caches or downloadable models. Literal paths only (see
  // `BACKUP_EXCLUDE_PATH_PATTERN` in `@hola/shared/contracts`); the provider learns
  // them from the prepare response. Exclusions only shrink new captures; a restore
  // restores whatever the capture holds. Optional:
  // an app that omits it is captured whole, as before.
  backupExclude?: string[];
  // Directories the app declares as pushable (#409), each a data-root-relative
  // path `hola app data push` can bulk-load into. Optional: most apps take their
  // data through their own UI and omit it.
  push?: AppPushTarget[];
  // Per-backup-participation restore declarations (spec 007), each naming
  // `discard` paths and an optional restore `hook`. Optional: an app that
  // accepts `restore@1` with no entry here restores by plain file copy; an app
  // that doesn't accept `restore@1` at all isn't offered as restorable.
  restore?: AppRestoreDeclaration[];
  // Elevated container permissions the app requests (e.g. a browser desktop that
  // needs `sudo`). Each entry is surfaced for explicit operator consent in the
  // install wizard and relaxes the corresponding platform hardening at deploy
  // time. Optional: apps that don't declare it run fully hardened.
  security?: AppSecurityConfig;
  // Optional Compose profiles the app declares (#162), each gating an optional
  // service (e.g. an opt-in heavy dependency). The install wizard renders one
  // checkbox per profile; the enabled set is threaded into the compose lifecycle
  // as `COMPOSE_PROFILES`. Absent when the app has no optional services.
  profiles?: AppProfileConfig[];
  // Release channel of the resolved version (#428) — `stable` unless a
  // non-default channel was requested/pinned. The server always emits it.
  channel?: string;
  // The channels the catalog lists at least one well-formed version of this app
  // on (#431), `stable` first then alphabetical — the app's PUBLISHED channels.
  // A channel absent from this list exists only as a label the operator typed:
  // it receives the stable floor, but it does not differentiate a second copy of
  // a single-instance app. Absent on the install-by-ref path (no catalog index
  // to read), which the single-instance guard reads as "not published".
  channels?: string[];
};

// ------------------------------------------------------
// Auth / SSO
// ------------------------------------------------------
// How a catalog app integrates with the operator's auth platform. The platform
// (Authentik today; Authelia+LLDAP tracked in try-hola/hola#88) is chosen by the
// operator; this declares only the app's *capability* so Hola can resolve
// capability × platform at deploy time.
export type AuthMode = 'none' | 'native-oidc' | 'native-ldap' | 'forward-auth';

// A command run inside an app's container after deploy to finish OIDC wiring for
// apps that can't be configured by env alone (e.g. Gitea stores its OAuth2 login
// source in the DB and needs `gitea admin auth add-oauth`). Placeholders
// {{clientId}} {{clientSecret}} {{issuer}} {{redirectUri}} {{host}} are substituted
// with the provisioned values. `check`/`checkMatch` make it idempotent: if `check`
// exits 0 and its stdout contains `checkMatch`, `command` is skipped.
export type OidcSetupCommand = {
  /** Compose service to exec in (defaults to the ingress service). */
  service?: string;
  /** Exec as this user (e.g. `git` for Gitea). */
  user?: string;
  /** Idempotency probe argv; if it succeeds and its output contains checkMatch, skip command. */
  check?: string[];
  checkMatch?: string;
  /** The argv that configures the OIDC source (placeholders substituted). */
  command: string[];
};

/** The JSON type an OIDC `roleClaim` is emitted as (#704). */
export type OidcRoleClaimShape = 'string' | 'array';

export const OIDC_ROLE_CLAIM_SHAPES: readonly OidcRoleClaimShape[] = ['string', 'array'];

export type AppAuthConfig = {
  mode: AuthMode;
  // For `native-oidc`: how Hola wires the provisioned OIDC client into the app.
  // `env` maps the issuer/client id/secret/redirect into the app's expected env-var
  // NAMES (for env-configurable apps like Grafana). `setup` runs an in-container
  // command for apps configured via CLI/DB (like Gitea). At least one is expected;
  // an app may use both. `redirectPath` + `scopes` are always required.
  oidc?: {
    redirectPath: string;
    scopes: string[];
    // `redirectUri` is optional: many apps derive their own redirect URI from
    // their base URL and have no env var for the literal callback URL (e.g.
    // Actual Budget uses ACTUAL_OPENID_SERVER_HOSTNAME). issuer/clientId/
    // clientSecret are always required when an env map is present.
    //
    // `authUrl`/`tokenUrl`/`userinfoUrl` are for apps that DON'T do OIDC
    // discovery from the issuer and need the IdP's explicit endpoints (e.g.
    // Postiz's POSTIZ_OAUTH_AUTH_URL/TOKEN_URL/USERINFO_URL). Hola fills them
    // from the provider's well-known Authentik endpoints.
    env?: {
      issuer: string;
      clientId: string;
      clientSecret: string;
      redirectUri?: string;
      authUrl?: string;
      tokenUrl?: string;
      userinfoUrl?: string;
    };
    // Literal env to set ONLY when this app's OIDC is actually provisioned —
    // e.g. an enable flag and the SSO button label (POSTIZ_GENERIC_OAUTH=true,
    // NEXT_PUBLIC_POSTIZ_OAUTH_DISPLAY_NAME=Authentik). Kept out of the app's
    // always-on defaultEnv so a non-SSO install doesn't show a dead SSO button.
    staticEnv?: Record<string, string>;
    setup?: OidcSetupCommand;
    // Extra redirect URIs to register on the OIDC client, beyond the one derived
    // from `redirectPath`. Each entry may contain the `${HOLA_APP_HOST}` token
    // (expanded to the app's public host) OR a non-http scheme. For apps whose
    // OIDC client needs several callbacks across web + mobile — e.g. Immich uses
    // `/auth/login`, `/user-settings`, and the mobile `app.immich:///oauth-callback`.
    extraRedirectUris?: string[];
    // For apps that ingest OIDC ONLY from a config FILE written before first boot
    // (e.g. Immich: the admin UI is locked when a config file is present, there
    // are no OIDC env vars, and `${ENV}` is not expanded inside the file). When set,
    // the server writes the provisioned OIDC values as a GENERIC JSON creds file —
    // `{ issuer, clientId, clientSecret, redirectUri }` — to `path` (relative to the
    // app's `${HOLA_APP_DATA}` root) before the stack starts. Rendering those creds
    // into the app's own config format is the BUNDLE's job: a sidecar/init container
    // (see Homepage's registry renderer + ADR 0002) reads this file and writes the
    // app config, so the server stays out of per-app config formats.
    credentialsFile?: { path: string };
    // Admin-by-group for apps that derive their role from a SCALAR OIDC claim
    // (e.g. Immich's `immich_role` = "admin"/"user"), rather than reading the raw
    // `groups` list like Gitea. The provisioner creates an Authentik scope mapping
    // that emits `claim` = `adminValue` for members of `adminGroup` (default the
    // platform admin group), else `memberValue`, and rides it on the `scope` the
    // client already requests (default `profile`). Lets the first SSO login land a
    // member of the admin group as an app admin with no manual promotion.
    //
    // `shape` (#704) picks the claim's JSON type: `string` (the default) emits the
    // value itself, `array` emits a one-element list (`["admin"]` / `["user"]`) for
    // apps that read roles from a groups-style list claim (e.g. Audiobookshelf).
    // Any other `shape` drops the whole directive, so no user is promoted on a
    // value the app would misread.
    roleClaim?: {
      claim: string;
      adminGroup?: string;
      adminValue?: string;
      memberValue?: string;
      scope?: string;
      shape?: OidcRoleClaimShape;
    };
  };
  // For `native-ldap`: the env-var NAMES this app expects its LDAP bind settings in.
  ldap?: {
    env: { host: string; port: string; bindDn: string; bindPassword: string; baseDn: string };
  };
  // For `forward-auth`: optional access restriction by group, and optional URL
  // path prefixes to EXEMPT from the forward-auth gate.
  //
  // `bypassPaths` lets a non-browser client (a CLI, a webhook) reach a specific
  // app API path that the app protects with its OWN credential, without being
  // bounced to the interactive Authentik login. Each prefix routes straight to
  // the app with NO forward-auth middleware, so the app MUST enforce its own auth
  // there (e.g. remo's `/api/v1/setup/` requires REMO_WEB_API_TOKEN). The prefix
  // is publicly reachable — declare it narrowly. Must start with `/` and never be
  // `/` (you cannot exempt the whole app). See the `connect` block, which surfaces
  // the code/key an operator uses against such a path.
  //
  // `protectedBypassPaths` is the same idea for a non-browser client whose app
  // does NOT protect the path with its own credential (e.g. an e-reader's OPDS/Kobo
  // sync endpoint) — rather than exempting it with NO auth, Traefik enforces HTTP
  // Basic auth on it using a single shared credential covering every declared
  // prefix. Same start-with-`/`, never-exactly-`/` validation as `bypassPaths`.
  // Traefik STRIPS the verified `Authorization` header before the app sees it, so
  // the platform credential never reaches (and is never rejected by) an app that
  // does its own per-request auth on the same path.
  //
  // `bypassAuthPasswordEnv` names the env-var KEY (from this app's own
  // `defaultEnv`) whose resolved value is that shared password. The app package
  // author declares the key here AND adds it to `defaultEnv` with `isSecret: true`
  // plus a `generate` recipe (see ParamGenerate), so Hola auto-fills a random value
  // at deploy time like any other generated secret — there's no platform-generated
  // file behind this, it's an ordinary app secret the platform happens to also read
  // for Traefik-side enforcement. See ForwardAuthMiddleware for how the resolved
  // value is hashed/rendered.
  forwardAuth?: {
    allowedGroups?: string[];
    bypassPaths?: string[];
    protectedBypassPaths?: string[];
    bypassAuthPasswordEnv?: string;
    // The env-var KEY (from this app's own defaultEnv, `isSecret` + `generate`)
    // whose value Traefik sends as `HOLA_IDENTITY_SECRET_HEADER` on the gated
    // route ONLY — so an app trusting `X-authentik-username` can tell a request
    // Authentik vouched for from one that merely carries the header.
    identitySecretEnv?: string;
  };
  // Optionally gate a `native-oidc`/no-auth app behind proxy login too.
  fallback?: 'forward-auth';
};

// Elevated container permissions an app may request in its bundle manifest.
// These relax the platform's default container hardening for a specific,
// declared reason, so the install wizard can surface each one for explicit
// operator consent before install. Kept as a discriminated list (not a single
// boolean) so each grant is named, individually explained, and individually
// acknowledged — and so it can grow (e.g. Linux capabilities) without redesign.
//
// - `allow-privilege-escalation`: drop the `no-new-privileges:true` hardening on
//   the app's ingress service so setuid escalation (i.e. `sudo`) works inside the
//   container. Needed by browser-desktop apps (e.g. webtop) whose whole purpose is
//   an interactive shell with admin access. This is the ONLY type today; the
//   underlying `no_new_privs` flag is a single kernel boolean and is not further
//   subdivisible (granular grants would be Linux capabilities — a future type).
//
// - `privileged` (spec 012, #522): run the named services with Docker's
//   `privileged: true` — every capability, every host device, the ability to
//   mount host filesystems. Host-equivalent. Declared PER SERVICE (`services`
//   is required) and consented per service; a compose service that runs
//   privileged without a matching declaration is a validation error, and one
//   without a recorded consent never starts.
export type ElevatedPermissionType = 'allow-privilege-escalation' | 'privileged';

export type ElevatedPermission = {
  type: ElevatedPermissionType;
  // Human-readable justification shown next to the consent checkbox. Required —
  // an app must say WHY it needs the grant so the operator can make an informed
  // decision. Coercion drops any entry missing a non-empty reason.
  reason: string;
  // The compose services the grant applies to (spec 012). Required and
  // non-empty for `privileged`; for `allow-privilege-escalation` it defaults to
  // the ingress service when absent (the pre-012 behaviour).
  services?: string[];
};

/**
 * What each elevated permission means for the HOST, in one place, so the API,
 * the install wizard and the CLI show the operator the same words before they
 * consent (spec 012 FR-025).
 */
export const ELEVATED_IMPACT: Record<ElevatedPermissionType, string> = {
  privileged:
    'Runs with every Linux capability and all host devices, and can mount host filesystems. A process in this container can take over the host. Grant it only to apps you trust as much as the host itself.',
  'allow-privilege-escalation':
    'Lets processes inside the container gain more privileges (for example with sudo or setuid programs). Inside the container that is root.',
};

/** The id one (type, service) elevated grant is consented, recorded and revoked by: `<type>:<service>`. */
export function elevatedGrantId(type: ElevatedPermissionType, service: string): string {
  return `${type}:${service}`;
}

/** One (type, service) grant a manifest declares, with what it means for the host. */
export type DeclaredElevatedGrant = {
  id: string;
  type: ElevatedPermissionType;
  service: string;
  reason: string;
  impact: string;
};

/**
 * Every (type, service) grant a manifest's `security` block declares — the
 * list the server checks consent against and the wizard asks about, so both
 * name the same ids. Escalation with no services applies to the ingress
 * service (the pre-012 meaning); `privileged` applies only to the services it
 * names.
 */
export function declaredElevatedGrants(
  security: AppSecurityConfig | undefined,
  ingressService: string,
): DeclaredElevatedGrant[] {
  const out: DeclaredElevatedGrant[] = [];
  const seen = new Set<string>();
  for (const e of security?.elevated ?? []) {
    const services = e.services?.length ? e.services : e.type === 'allow-privilege-escalation' ? [ingressService] : [];
    for (const service of services) {
      const id = elevatedGrantId(e.type, service);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, type: e.type, service, reason: e.reason, impact: ELEVATED_IMPACT[e.type] });
    }
  }
  return out;
}

/** An elevated permission the operator consented to for one service (spec 012). */
export type ElevatedGrantRecord = {
  id: string;
  type: ElevatedPermissionType;
  service: string;
  reason: string;
  consentedAt: string;
  consentedBy?: string;
  releaseId?: string;
};

/**
 * Elevated use recorded once for an install that predates spec 012 — never
 * consented by anyone. Honoured only while the deployment still runs
 * `releaseId`; the next upgrade asks for consent instead.
 */
export type LegacyElevatedGrants = {
  releaseId: string;
  grants: Array<{ type: ElevatedPermissionType; service: string }>;
  migratedAt: string;
};

/**
 * One append-only entry in a deployment's consent history (spec 012 FR-035).
 *
 * `reverted` (spec 014 FR-003 × spec 012): an upgrade whose deploy job failed
 * before any container was touched never happened, for grants too — the grants
 * held before it were put back. The upgrade's own answers stay in the history;
 * this entry records that they no longer apply.
 */
export type GrantHistoryAction =
  'consented' | 'declined' | 'revoked' | 'carried' | 'dropped' | 'legacy-migrated' | 'reverted';
/** The `grant` of a `reverted` entry: it covers every grant change of the upgrade on `releaseId`, not one grant. */
export const GRANT_HISTORY_ALL_GRANTS = '*';
export type GrantHistoryEntry = {
  at: string;
  action: GrantHistoryAction;
  /**
   * A contract ref (`backup@1`), an elevated id (`privileged:svc`) or a legacy
   * id (`legacy:apps-data`); `*` ({@link GRANT_HISTORY_ALL_GRANTS}) on a
   * `reverted` entry.
   */
  grant: string;
  kinds?: string[];
  principal?: string;
  releaseId?: string;
  note?: string;
};

/** One grant in an upgrade's delta (spec 012 FR-030). */
export type GrantRef = {
  id: string;
  kind: 'contract' | 'elevated' | 'legacy' | 'mcp';
  /** What holding it means for the host or the other apps. */
  impact: string;
  privileges?: string[];
};

export type GrantDelta = {
  carried: GrantRef[];
  added: GrantRef[];
  removed: GrantRef[];
};

export type AppSecurityConfig = {
  // Elevated permissions the app requests. Every entry becomes a red, must-check
  // consent row in the install wizard; the server grants ONLY what's declared.
  elevated: ElevatedPermission[];
};

// Opaque handle to the auth artifacts provisioned for a deployment, persisted on
// its metadata so they can be reused (idempotent re-deploy) and torn down on delete.
// Keyed on deploymentId (stable across releases), never releaseId.
export type ProvisionedAuthRef = {
  mode: AuthMode;
  clientId?: string;
  providerPk?: number;
  applicationSlug?: string;
  outpostPk?: number;
  bindAccountPk?: number;
};

// ------------------------------------------------------
// Drafts (Install Wizard)
// ------------------------------------------------------
export type Draft = {
  draftId: string;
  appId: string;
  version?: string;
  // Signature verdict of the bundle this draft was created from (spec 013);
  // finalize copies it onto the manifest, and the release records it.
  bundleSignature?: BundleSignatureRecord;
  // Supply-chain attestation record of that bundle (spec 023); server-derived.
  bundleSupplyChain?: BundleSupplyChainRecord;
  // Superseded-version assessment (spec 024), computed at draft creation from
  // verified scan summaries; server-derived, never settable by a patch.
  supersession?: SupersessionAssessment;
  // Catalog source id this draft's app came from (defaults to `hola`). Carried
  // through finalize so the deployment record knows which source to check for
  // updates and, with `credentialRef`, how to authenticate the runtime image pull.
  source?: string;
  // Stored registry credential id used to pull this app's bundle + runtime image
  // from a private registry. Seeded from the install request; carried through
  // finalize (read-only; not user-editable). Never contains the secret itself.
  credentialRef?: string;
  // App icon (emoji or image URL) and product display name seeded from the
  // catalog and carried through finalize, so the deployment can persist both
  // without a live catalog lookup at render time.
  icon?: string;
  displayName?: string;
  systemOverrides: Record<string, string>;
  appEnv: AppEnvVar[];
  ports: Array<{ host?: number; container: number; protocol: 'tcp' | 'udp' }>;
  composeOverride?: string;
  // App auth capability seeded from the catalog bundle manifest (read-only; not
  // user-editable). Carried through finalize so the deploy lifecycle can provision.
  auth?: AppAuthConfig;
  // Cross-app capabilities consumed (e.g. `app-registry`), seeded from the bundle
  // manifest and carried through finalize (ADR 0002).
  consumes?: string[];
  // Capability contract roles (ADR 0004) seeded from the bundle manifest and
  // carried through finalize (read-only; not user-editable), so the deploy
  // lifecycle can grant a provider's privilege and broker acceptors' hooks
  // without re-reading the bundle.
  provides?: string[];
  accepts?: string[];
  // Whether the app may be installed more than once (#246), seeded from the bundle
  // manifest and carried through finalize (read-only; not user-editable). Drives
  // the server's singleton-by-default guard at create time.
  multiInstance?: boolean;
  // Platform floor and large-upload declaration (spec 015), seeded from the
  // bundle manifest and carried through finalize (read-only). The floor is
  // enforced at preflight, finalize, create and promote.
  minHolaVersion?: string;
  largeUploads?: boolean;
  // Elevated container permissions the app requests, seeded from the bundle
  // manifest and carried through finalize (read-only; not user-editable). The
  // install wizard surfaces each for consent; the deploy lifecycle relaxes the
  // matching hardening.
  security?: AppSecurityConfig;
  // The compose service to route to / inject auth env into, for multi-service
  // apps whose ingress service isn't named after the app id. Seeded from the
  // bundle manifest and carried through finalize (read-only; not user-editable).
  ingressService?: string;
  // Upgrade-safety metadata seeded from the bundle manifest (#284 Phase 0) and
  // carried through finalize so `promote` can enforce the skip-guard against the
  // target version (read-only; not user-editable).
  upgrade?: AppUpgradeMeta;
  // Per-app pre/post-backup hooks (#121) seeded from the bundle manifest and
  // carried through finalize so the snapshot path can quiesce/dump around the
  // file capture (read-only; not user-editable). Plural participations (spec 004)
  // are accepted and normalised on read.
  backup?: AppBackupDeclaration;
  // Data-root-relative paths excluded from `backup@1` (#705), seeded from the
  // bundle manifest and carried through finalize so the broker reads them without
  // re-reading the bundle (read-only; not user-editable). Restore does not read
  // them: it restores whatever the capture holds.
  backupExclude?: string[];
  // Pushable directories seeded from the bundle manifest (#409) and carried
  // through finalize so `push-targets` can resolve them against the deployment's
  // data root (read-only; not user-editable).
  push?: AppPushTarget[];
  // Per-backup-participation restore declarations (spec 007) seeded from the
  // bundle manifest and carried through finalize (read-only; not user-editable)
  // so the restore sequence can apply discards/hooks without re-reading the bundle.
  restore?: AppRestoreDeclaration[];
  // The bundle's `mcp` block (spec 002, slice 02), seeded from the manifest and
  // carried through finalize (read-only; never in an update request).
  mcp?: AppMcpEndpoint[];
  // Finalize-time verdict per endpoint id (`ok` with the concrete path, or
  // `invalid` with a reason); computed server-side, read-only.
  mcpResolution?: Record<string, McpEndpointResolution>;
  // Optional Compose profiles the app declares (#162), seeded from the bundle
  // manifest so the install wizard can render a checkbox per profile. The
  // selected keys are sent on create; the declared list itself is read-only.
  profiles?: AppProfileConfig[];
  files: Array<{
    uploadId: string;
    name: string;
    size: number;
    kind: 'composeOverride' | 'additionalFile' | 'env' | 'secret';
  }>;
  // Release channel this draft resolves the version against (#428): the
  // request's explicit channel, else the pinned version's own channel, else
  // `stable`. Carried through finalize onto the deployment record (read-only;
  // not user-editable). The server always writes it.
  channel?: string;
  // Whether the catalog lists at least one well-formed version of this app on
  // `channel` (#431), decided once here, at draft-create time, from the same
  // catalog read that resolved the version. Only a PUBLISHED channel
  // differentiates a second copy of a single-instance app, so an invented
  // channel name can't be used as an unlimited `--allow-multiple`. Fail-closed:
  // absent/false whenever it could not be established (catalog unavailable,
  // install-by-ref, a pre-#431 draft).
  channelPublished?: boolean;
  // The restore-on-install choice (spec 007), seeded at draft creation and
  // carried through finalize outside `canonicalSpec` (beside `channel`), never
  // patchable and never re-derived. Absent means no restore.
  restoreFrom?: RestoreChoice;
};

export type CreateDraftRequest = {
  // Catalog install path: the app id (bare, e.g. `uptime-kuma`). Optional only
  // because the install-by-ref path supplies `ociRef` instead.
  appId?: string;
  version?: string;
  // Catalog source id the app comes from (Slice 2). Defaults to `hola` (the
  // built-in public catalog) so existing bare-appId callers are unaffected.
  source?: string;
  // Install-by-ref path (Slice 1): a full OCI package reference. When present,
  // the draft is seeded directly from the pulled bundle rather than the index.
  ociRef?: string;
  // Stored registry credential id used to pull `ociRef` / the source's packages.
  credentialRef?: string;
  // Release channel to follow (#428). Validated server-side; when absent the
  // channel is implied by a pinned `version`'s own channel, else `stable`.
  // Install-by-ref drafts ignore this (always `stable`).
  channel?: string;
  // Restore-on-install choice (spec 007): pick an existing deployment of this
  // app as a restore source. Accepted on the catalog path only — the
  // install-by-ref path has no catalog upgrade metadata to judge version skew
  // against and refuses it with `RESTORE_NOT_SUPPORTED` rather than silently
  // ignoring it.
  restoreFrom?: RestoreChoice;
};
export type CreateDraftResponse = {
  draftId: string;
  // Superseded-version assessment (spec 024); absent when no rule applies.
  supersession?: SupersessionAssessment;
  app: { id: string; name: string; icon: string };
  systemEnv: AppEnvVar[];
  appEnv: AppEnvVar[];
  defaults: DraftDefaults;
  // Elevated container permissions the app requests (seeded from the bundle
  // manifest), so the install wizard can surface each for explicit operator
  // consent. Absent when the app requests none (the fully-hardened default).
  security?: AppSecurityConfig;
  // The compose service an escalation grant with no named services applies to
  // (spec 012), so the wizard names the same grant ids the server checks.
  ingressService?: string;
  // Optional Compose profiles the app declares (#162), so the install wizard can
  // render one opt-in checkbox per profile. Absent when the app has none.
  profiles?: AppProfileConfig[];
  // Capability contract roles the app performs (ADR 0004), so the wizard can
  // render a consent row for each privileged grant a role carries — the consent
  // the server then requires as `grants` on create. Absent for the overwhelming
  // majority of apps, which perform no capability for other apps.
  provides?: string[];
  // The bundle's declared MCP endpoints (spec 002), the same block the stored
  // draft carries, so the wizard can render its optional MCP consent without a
  // second draft read (#763). Absent when the app declares none.
  mcp?: AppMcpEndpoint[];
};

export type GetDraftResponse = Draft;

export type PatchDraftRequest = Partial<Pick<Draft, 'systemOverrides' | 'appEnv' | 'ports' | 'composeOverride'>>;
export type PatchDraftResponse = { ok: true; draft: Draft };

export type UploadDraftFileResponse = {
  uploadId: string;
  name: string;
  size: number;
  kind: 'composeOverride' | 'additionalFile' | 'env' | 'secret';
};
export type DeleteDraftFileResponse = { ok: true };

export type ValidateDraftResponse = {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
};

export type PreflightCheck = { name: string; status: 'pass' | 'warn' | 'fail'; detail?: string };
export type PreflightResponse = { ok: boolean; checks: PreflightCheck[] };

export type FinalizeDraftResponse = { spec: unknown; checksum: string };

// ------------------------------------------------------
// Deployments
// ------------------------------------------------------
export type DeploymentStatus = 'running' | 'stopped' | 'installing' | 'updating' | 'error';

/**
 * Lifecycle work for a deployment is waiting on a platform dependency before it
 * runs (#774) — today only the SSO backend (Authentik), which an upgrade restarts
 * next to the server. Says why the status has not moved; absent otherwise.
 */
export type DeploymentWaitingOn = {
  dependency: 'sso';
  /** When the wait started (ISO 8601). */
  since: string;
  /** Operator-facing explanation, e.g. that the restart stays queued and retries. */
  message: string;
};

export type DeploymentListItem = {
  id: string;
  // Rule 3 (spec 024): the update check found that `latestVersion` fixes a
  // waived vulnerability of `version`. Shown only while both still match.
  updateFixNotice?: SupersessionAssessment;
  name: string;
  app: string;
  icon: string;
  status: DeploymentStatus;
  uptime?: string;
  version?: string;
  // Newest catalog version for this app **eligible on this deployment's
  // channel** (own channel or `stable` — #428), and whether it's newer than the
  // installed `version` (per-app update notifications, #284). Derived
  // server-side from the catalog; absent when the catalog is unavailable.
  latestVersion?: string;
  updateAvailable?: boolean;
  // Release channel this deployment follows (#428). Optional in the type so
  // pre-existing typed fixtures compile; the server always emits it and a
  // record written before this feature reads as `stable`.
  channel?: string;
  // Channel of `latestVersion`, when present (#428) — lets a client render
  // `1.3.0-rc.2 (rc)` without a further lookup.
  latestVersionChannel?: string;
  // Catalog channel of the version this deployment is currently RUNNING
  // (spec 005), distinct from `channel` (the followed track). Derived on read
  // from the catalog's per-app version list; absent when that version isn't
  // listed or the catalog is unreachable.
  versionChannel?: string;
  // Whether this app's manifest declares itself multi-instance (spec 005),
  // projected from the record written at create time. Absent means
  // single-instance.
  multiInstance?: boolean;
  // Signature verdict of the active release (spec 013).
  signature?: DeploymentSignature;
  /** Queued work is waiting on a platform dependency (#774); absent otherwise. */
  waitingOn?: DeploymentWaitingOn;
  resources?: { cpu: string; memory: string };
  ports: string[];
  lastUpdated: string;
  url?: string;
};

export type GetDeploymentsRequest = PageRequest & {
  status?: DeploymentStatus | 'all';
  // Keep only deployments whose followed channel or running-build channel is
  // non-stable (spec 005); applied server-side before pagination.
  prerelease?: boolean;
};
export type GetDeploymentsResponse = PageResponse<DeploymentListItem>;

export type DeploymentDetail = {
  id: string;
  // Rule 3 (spec 024), as on the list item.
  updateFixNotice?: SupersessionAssessment;
  name: string;
  app: string;
  icon: string;
  status: DeploymentStatus;
  uptime?: string;
  version?: string;
  // Newest catalog version eligible on this deployment's channel + whether an
  // update is available (per-app update notifications, #284; channel-filtered
  // #428). Derived server-side; absent when the catalog is unavailable.
  latestVersion?: string;
  updateAvailable?: boolean;
  url?: string;
  resources: { cpu: string; memory: string; disk?: string };
  ports: string[];
  lastUpdated: string;
  /** Queued work is waiting on a platform dependency (#774); absent otherwise. */
  waitingOn?: DeploymentWaitingOn;
  // Capability contract roles this install fills (ADR 0004). Absent when the
  // active release declares none, which is the overwhelming majority of apps.
  contracts?: DeploymentContracts;
  /** Append-only grant consent history (spec 012, FR-035); absent when empty. */
  grantHistory?: GrantHistoryEntry[];
  /** MCP aggregation is enabled for this deployment (spec 002, slice 02); absent = disabled. */
  mcpEnabled?: true;
  /** Per-endpoint MCP consents (names and numbers only, never a secret value); absent = none. */
  mcpConsents?: McpEndpointConsent[];
  /**
   * App network isolation in force (spec 012, FR-010). The mode is host-wide,
   * never per app; carried on the detail so it can say when isolation is off
   * (`legacy`). `notInForce` (#848): under `enforce`, this app still has
   * containers on the shared `hola` network, and why; absent otherwise.
   */
  networkIsolation?: { mode: NetworkIsolationMode; notInForce?: NetworkIsolationNotInForce };
  // Release channel this deployment follows (#428); a record written before
  // this feature reads as `stable`. The server always emits it.
  channel?: string;
  // Channel of `latestVersion`, when present (#428).
  latestVersionChannel?: string;
  // Why this is a permitted second copy of a single-instance app (#428):
  // `channel` when it follows a PUBLISHED channel no existing copy did at
  // install time (#431), `operator-override` when the allow-multiple override
  // was needed instead. Absent for a first copy or a multi-instance app.
  // An install-time AUDIT fact: it is recorded on whichever copy was installed
  // second and never recomputed. Clients that want to describe *this* copy's
  // place among the app's copies should read `siblings` instead (#433).
  instanceReason?: InstanceReason;
  // The app's other live deployments — `app` equal, `id` different — each with
  // the channel it follows (#433). Derived at read time from the current
  // deployment set, never persisted, so both copies of an app can be labelled
  // accurately whichever order they were installed in. Absent when this is the
  // only copy of the app.
  siblings?: Array<{ id: string; name: string; channel: string }>;
  // Catalog channel of the version this deployment is currently RUNNING
  // (spec 005), distinct from `channel` (the followed track). Derived on read
  // from the catalog's per-app version list; absent when that version isn't
  // listed or the catalog is unreachable.
  versionChannel?: string;
  // Whether this app's manifest declares itself multi-instance (spec 005),
  // projected from the record written at create time. Absent means
  // single-instance.
  multiInstance?: boolean;
  // Signature verdict of the active release (spec 013).
  signature?: DeploymentSignature;
  // Supply-chain attestation record of the active release (spec 023).
  supplyChain?: DeploymentSupplyChain;
  // Restore-on-install (spec 007), projected from the stored record — see
  // EnhancedDeploymentDetail below for the full field-by-field description.
  // All optional; a record written before this feature reads them as
  // `undefined`.
  lineageId?: string;
  restoreFrom?: RestoreChoice;
  restoredAt?: string;
  // Opt-in private Tailscale ingress (spec 010), summary only: no live status
  // here (detail and list reads must not run an exec).
  tailscaleIngress?: TailscaleIngressSummary;
  // The release a default rollback would move to, with whether a data-aware
  // rollback is possible and whether an image-only one crosses a one-way
  // upgrade boundary (#584). Detail only, derived on read; absent when there
  // is no other release to roll back to.
  rollbackTarget?: RollbackTarget;
};

export type GetDeploymentResponse = DeploymentDetail;

/**
 * Richer, on-demand update check for a single deployment (#299). The cheap
 * `latestVersion`/`updateAvailable` signal that rides on every list/detail row
 * (#284) says only *that* a newer version exists; this says *what kind* of update
 * it is — a safe one-click bump vs. a guided multi-step upgrade — by pulling the
 * target bundle's manifest and reading its `upgrade` metadata + `checkUpgradePath`.
 * That bundle pull is why it's a separate endpoint the detail page calls, not a
 * field on the list. Everything beyond the cheap signal is absent (fail-safe) when
 * the catalog/bundle is unavailable or the app declares no upgrade metadata.
 */
export type GetDeploymentUpdateCheckResponse = {
  /** The deployment's current version (absent for a `latest`-pinned install). */
  installedVersion?: string;
  /** Newest catalog version for this app (the update target). */
  latestVersion?: string;
  updateAvailable: boolean;
  /** Target release migrates/breaks — surface a "review notes" acknowledgement. */
  breaking?: boolean;
  /** Whether the jump is a legal one-shot, or must pass a floor/waypoint first
   *  (carries the next safe version + message when not). Present only when an
   *  update is available and the target's upgrade metadata was resolved. */
  path?: UpgradePathResult;
  preUpgradeBackup?: 'required' | 'recommended' | 'none';
  upgradeNotesUrl?: string;
  /** The deployment's channel the offer was computed for (#428). The server always emits it. */
  channel?: string;
  /** Channel of `latestVersion`, when present (#428). */
  latestVersionChannel?: string;
  /** Catalog channel of the RUNNING version (spec 005), distinct from `channel`
   *  (the followed track). Absent when that version isn't listed or the
   *  catalog is unreachable. */
  versionChannel?: string;
  /** Spec 024 rule 3: the update fixes a waived vulnerability of the installed release,
   *  or (`unverified`) whether it does could not be checked. */
  fixesWaivedFindings?: SupersessionAssessment;
};

/**
 * The deployment's manifest-declared push targets (#409), resolved for the CLI.
 *
 * Every `destPath` is absolute on the Hola host and has been verified to sit
 * inside the deployment's data root — the CLI never joins host paths itself,
 * because only the server knows the real `HOLA_APPS_BIND_ROOT`. A target whose
 * declared path escapes containment is **omitted** from this list (and logged),
 * so a bad manifest degrades one target rather than the whole listing.
 *
 * `mode`/`quiesce` are echoed with their defaults already applied, and
 * `hasPostHook` says whether the CLI should call `push-hooks` afterwards — one
 * GET is everything a push needs.
 */
export type GetDeploymentPushTargetsResponse = {
  targets: Array<{
    id: string;
    label: string;
    description?: string;
    /** Absolute host path, containment-checked against the app's data root. */
    destPath: string;
    mode: AppPushMode;
    quiesce: AppPushQuiesce;
    hasPostHook: boolean;
  }>;
};

export type PostDeploymentPushHookRequest = {
  /** The `push[].id` whose postHook to run. */
  targetId: string;
};

/**
 * `ok: false` means the hook ran and failed (or timed out) — the bytes are
 * already on disk, so this is reported rather than rolled back. A target with no
 * declared postHook is a no-op `{ ok: true }`.
 */
export type PostDeploymentPushHookResponse = {
  ok: boolean;
  /** Combined stdout/stderr from the hook, when it produced any. */
  output?: string;
};

export type PatchDeploymentRequest = {
  /**
   * Env vars to add or update, keyed by `key` (issue #332). This PATCH has
   * **merge-by-key** semantics: a var listed here is upserted (its `value` is
   * set; the manifest-declared spec is preserved server-side), and any stored
   * var NOT listed is left untouched — a partial request never wipes the vars it
   * omits. To remove a var, list its key in `removeEnvKeys`.
   */
  env?: AppEnvVar[];
  /** Keys to delete from the deployment's env. Idempotent (unknown keys are ignored). */
  removeEnvKeys?: string[];
  systemOverrides?: Record<string, string>;
  /**
   * Change the channel this deployment follows (#428). Validated
   * (`INVALID_CHANNEL` when malformed). A channel change never alters the
   * running version and never enqueues a job — it is a metadata write only.
   * May be combined with `env`/`removeEnvKeys`/`systemOverrides` in one request.
   */
  channel?: string;
};
// `jobId` is present when the update triggered a real redeploy (a restart job
// that re-materializes Compose from the freshly-rewritten manifest); absent
// when the PATCH touched nothing that needs a redeploy, and absent when the app
// is stopped: the change is saved and applies the next time the app starts.
export type PatchDeploymentResponse = {
  ok: true;
  jobId?: string;
  /**
   * Non-fatal notices about the change — e.g. a channel change that makes two
   * single-instance copies of the app share a channel (#428), or a
   * configuration change saved on a stopped app, which applies at its next
   * start. The change still applies; this is informational.
   */
  warnings?: string[];
  /**
   * MCP endpoints whose consent no longer matches what the app now declares (spec 002, slice 05, D05-8):
   * a changed setting moved a concrete path, so the endpoint waits for the operator's consent again.
   * `warnings` carries the same news as a sentence.
   */
  mcpWarnings?: { code: 'MCP_RECONSENT_REQUIRED'; endpointId: string }[];
};

/**
 * `GET /api/deployments/:id/profiles` (#702): the optional Compose profiles the
 * ACTIVE release's manifest declares, and which of them this install runs.
 * `declared` is empty for an app with no optional services.
 */
export type GetDeploymentProfilesResponse = {
  declared: AppProfileConfig[];
  /** Selected keys, in declared order. */
  selected: string[];
};

/**
 * `PUT /api/deployments/:id/profiles` (#702): the COMPLETE set of profiles to
 * run, replacing the current one. Every key must be one the active release
 * declares (400 `UNKNOWN_PROFILE` otherwise). An empty array turns every
 * optional profile off.
 */
export type SetDeploymentProfilesRequest = {
  profiles: string[];
};

export type SetDeploymentProfilesResponse = {
  ok: true;
  /**
   * False when the requested set equals the current one: nothing was saved. On
   * an app in `error` (a failed earlier change) that same set re-runs the job
   * that applies it, so `jobId` is present; anywhere else nothing runs.
   */
  changed: boolean;
  /** The selection now in force, in declared order. */
  selected: string[];
  /** Keys turned on by this request. */
  enabled: string[];
  /** Keys turned off by this request; their services are stopped and removed, their data kept. */
  disabled: string[];
  /** The job that applies the change; absent when nothing runs (no change on a healthy app, or the app is stopped). */
  jobId?: string;
  warnings?: string[];
};

// The active release's full config for the DeploymentDetail Configuration tab —
// unlike `getActiveConfig`'s value-only maps (used internally for promote's
// carry-forward merge), this carries the full typed `AppEnvVar` rows (spec
// intact: label/type/required/pattern/etc.) so the UI can render them via
// `ParamField` instead of plain text boxes.
export type GetDeploymentConfigResponse = {
  appEnv: AppEnvVar[];
  systemOverrides: Record<string, string>;
};

export type DeploymentHistoryItem = {
  id: string;
  type: JobType;
  status: JobStatus;
  startedAt: string;
  finishedAt?: string;
};
export type GetDeploymentHistoryResponse = PageResponse<DeploymentHistoryItem>;

export type PostDeploymentActionRequest = { action: 'start' | 'stop' | 'restart' | 'delete' };
export type PostDeploymentActionResponse = { ok?: boolean; jobId?: string };

// ------------------------------------------------------
// Jobs
// ------------------------------------------------------
export type Job = {
  id: string;
  type: JobType;
  status: JobStatus;
  startedAt: string;
  finishedAt?: string;
  progress?: number;
  deploymentId?: string;
  // The owning deployment's display name + app id, joined server-side when jobs
  // are listed so the UI can label a job by what it's acting on (not just its
  // type). Absent for jobs with no/deleted deployment.
  deploymentName?: string;
  app?: string;
  /**
   * Why a failed job failed. Recorded on the job record all along but dropped on
   * the way out, so a failed deploy surfaced as a red status with no reason —
   * exactly the dead end that made a swallowed bundle-pull failure so hard to
   * diagnose. Only set for `failed` jobs.
   */
  error?: string;
};

export type GetJobsRequest = PageRequest & {
  deploymentId?: string;
  status?: JobStatus;
};

export type GetJobsResponse = PageResponse<Job>;

export type GetJobResponse = Job;

// Bulk-clear finished jobs (DELETE /api/jobs). Only terminal jobs (completed,
// failed, cancelled) are ever removed — running/queued jobs are never touched.
// `deploymentId` scopes the clear to one deployment's jobs; `status` narrows it
// to a specific terminal status (default: all terminal jobs).
export type DeleteJobsRequest = {
  deploymentId?: string;
  status?: JobStatus;
};

export type DeleteJobsResponse = { cleared: number };

// ------------------------------------------------------
// Logs (SSE or polling fallback)
// ------------------------------------------------------
export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export type LogEntry = {
  timestamp: string; // ISO
  service: string;
  level: LogLevel;
  message: string;
};

// Polling fallback
export type GetLogsResponse = {
  items: LogEntry[];
  nextSince?: string;
  /**
   * Deployment logs only (spec 016, #618): whether the compose project has any
   * container output. `none` means no containers exist (never started, or
   * removed), so `items` holds lifecycle events instead.
   */
  containers?: 'none' | 'present';
  /** The newest failed lifecycle job for the deployment, when there are no containers. */
  lastJobError?: { jobId: string; type?: string; error: string; at?: string };
};

// SSE Events for real-time logs
export type SSELogEvent = {
  type: 'log';
  data: LogEntry;
};

export type SSEJobUpdateEvent = {
  type: 'job_update';
  data: {
    jobId: string;
    status: JobStatus;
    progress?: number;
    finishedAt?: string;
  };
};

export type SSESystemUpdateEvent = {
  type: 'system_update';
  data: Partial<SystemStatus>;
};

export type SSEDeploymentUpdateEvent = {
  type: 'deployment_update';
  data: {
    deploymentId: string;
    status: DeploymentStatus;
    uptime?: string;
    lastUpdated: string;
  };
};

export type SSEDeploymentDeletedEvent = {
  type: 'deployment_deleted';
  data: { deploymentId: string };
};

export type SSEEvent =
  | SSELogEvent
  | SSEJobUpdateEvent
  | SSESystemUpdateEvent
  | SSEDeploymentUpdateEvent
  | SSEDeploymentDeletedEvent
  | SSEMcpUpdateEvent;

// Connection status for SSE
export type SSEConnectionState = 'connecting' | 'connected' | 'disconnected' | 'error';

// ------------------------------------------------------
// Backups
// ------------------------------------------------------
export type BackupStatus = 'completed' | 'failed' | 'running';
export type BackupType = 'automatic' | 'manual';

export type BackupItem = {
  id: string;
  app: string;
  appId?: string;
  icon?: string;
  timestamp: string;
  sizeBytes: number;
  status: BackupStatus;
  type: BackupType;
};

// Reads only. `CreateBackupRequest`/`CreateBackupResponse`/`DeleteBackupResponse`
// were deleted with the routes that returned them (F12): both mutations answered
// success without calling a service, and there is no platform backup engine for
// them to have called — `backup@1` is provider-initiated (ADR 0004), so the
// server has no way to command a capture and never will in this shape. A typed
// client method that cannot work is the affordance that made the lie reachable,
// so the types went with the routes, as spec 008 did for the backup-restore
// pair it deleted (#504). Surfacing the provider's snapshots is #160.
export type GetBackupsRequest = PageRequest & { appId?: string; status?: BackupStatus };
export type GetBackupsResponse = PageResponse<BackupItem>;

export type GetBackupResponse = BackupItem & {
  files?: Array<{ path: string; sizeBytes: number }>;
};

// ------------------------------------------------------
// Notifications
// ------------------------------------------------------
export type NotificationType = 'error' | 'success' | 'warning' | 'info' | 'update';
export type NotificationPriority = 'low' | 'medium' | 'high';

export type NotificationItem = {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  timestamp: string;
  read: boolean;
  priority: NotificationPriority;
};

export type GetNotificationsRequest = PageRequest & {
  filter?: 'all' | 'unread' | `type:${NotificationType}`;
};
export type GetNotificationsResponse = PageResponse<NotificationItem> & { unreadCount: number };

export type PatchNotificationRequest = { read?: boolean; dismiss?: true };
export type PatchNotificationResponse = { id: string; read: boolean };

export type PostNotificationsActionRequest = { action: 'markAllRead' | 'dismissAll' };
export type PostNotificationsActionResponse = { ok: true };

// ------------------------------------------------------
// Settings
// ------------------------------------------------------
export type SystemEnvVar = AppEnvVar;

export type GetSettingsResponse = {
  systemEnv: SystemEnvVar[];
  docker?: { host?: string };
  tls?: { email?: string };
  notifications?: { smtpHost?: string; smtpUser?: string; smtpPassword?: string }; // password redacted in GET
  // Dashboard discovery gating for pre-release catalog channels (spec 005).
  // Default `showPrerelease: false`. Gates catalog/wizard/list discovery
  // chrome ONLY — it never changes what channel an installed copy follows.
  channels?: { showPrerelease?: boolean };
};

export type PatchSettingsRequest = Partial<GetSettingsResponse>;
export type PatchSettingsResponse = GetSettingsResponse;

// Backup schedule
export type GetBackupSettingsResponse = {
  scheduleEnabled: boolean;
  scheduleTime: string; // "HH:mm"
  retentionDays: number;
};

export type PatchBackupSettingsRequest = Partial<GetBackupSettingsResponse>;
export type PatchBackupSettingsResponse = GetBackupSettingsResponse;

// ------------------------------------------------------
// System status
// ------------------------------------------------------
export type GetSystemStatusResponse = SystemStatus;

/**
 * What `GET /api/system/status` answers a caller that is not signed in: that
 * the server is reachable, and nothing else. A signed-in caller, or any caller
 * when auth is off, gets {@link GetSystemStatusResponse}.
 */
export type PublicSystemStatusResponse = { ok: true };

/**
 * Result of the update-available check shared by the web dashboard and the CLI.
 * The server computes this from its own pinned version vs. the newest published
 * `cli-v*` release, caching the outbound GitHub call so many clients share one
 * lookup. `latest`/`releaseUrl` are null when the check could not be performed
 * (offline, rate-limited) — in that case `updateAvailable` is false (fail-safe).
 */
export type UpdateCheckResult = {
  /** The version this server is running (its pinned image tag). */
  current: string;
  /** The newest published release version, or null if the check failed. */
  latest: string | null;
  /** True only when `latest` is a strictly newer version than `current`. */
  updateAvailable: boolean;
  /** Link to the latest release's notes, or null if unknown. */
  releaseUrl: string | null;
};

export type GetUpdateCheckResponse = UpdateCheckResult;

export type SystemHealthResponse = {
  healthStatus: Record<
    string,
    {
      healthy: boolean;
      lastCheck: string;
    }
  >;
  activatedServices: string[];
};

export type SystemConfigResponse = {
  phase: string;
  featureFlags: Record<string, boolean>;
  config: Record<string, unknown>;
  services: Record<string, boolean>;
};

export type HealthzResponse = {
  status: 'healthy' | 'unhealthy';
  timestamp: string;
  uptime: number;
  memory: {
    rss: number;
    heapTotal: number;
    heapUsed: number;
    external: number;
    arrayBuffers: number;
  };
};

// readyz returns a simple success response (200 OK with minimal/no body)
export type ReadyzResponse = Record<string, never>; // Empty object or simple success

export type MetricsResponse = {
  http_requests: Record<string, number>;
  service_activations: Record<string, number>;
  http_request_duration: Record<
    string,
    {
      count: number;
      sum: number;
      avg: number;
    }
  >;
  memory_usage: Record<string, number>;
};

// The API documentation tooling (OpenAPI/Swagger/ReDoc generators, examples,
// type browser, changelog) is server-side and lives at the `@hola/shared/docs`
// subpath. It is deliberately NOT re-exported here: this barrel is the
// dashboard's import graph, and server tooling must not be reachable from it.
export * from './tailscale-ingress';
export * from './diagnostics';
export * from './redact';
export * from './catalog-qualification';
export * from './supply-chain';
export * from './supply-chain-grandfathered';
export * from './supersession';
import type { BundleSupplyChainRecord, DeploymentSupplyChain } from './supply-chain';
import type { SupersessionAcknowledgement, SupersessionAssessment, UpdateFixNotice } from './supersession';
import type { TailscaleIngressSetting, TailscaleIngressSummary } from './tailscale-ingress';
import type { CatalogQualification } from './catalog-qualification';

// ------------------------------------------------------
// Phase 7 core types - simplified for production use
// ------------------------------------------------------

// Validation report for internal use
export type ValidationSeverity = 'error' | 'warning';

/**
 * Stable, machine-readable codes emitted by Compose schema/semantic validation.
 * These are part of the API contract; clients may branch on them.
 */
export type ComposeIssueCode =
  | 'INVALID_YAML'
  | 'NO_SERVICES'
  | 'UNSUPPORTED_KEY'
  | 'INVALID_SERVICE'
  | 'INVALID_SERVICE_NAME'
  | 'IMAGE_AND_BUILD_CONFLICT'
  | 'MISSING_IMAGE_OR_BUILD'
  // App services run published images only; Compose `build` is refused.
  | 'BUILD_NOT_ALLOWED'
  | 'INVALID_IMAGE_REF'
  | 'IMAGE_MISSING_TAG'
  | 'IMAGE_MUTABLE_TAG'
  | 'INVALID_ENV_FORM'
  | 'DUPLICATE_ENV_KEY'
  | 'UNDEFINED_VOLUME'
  | 'UNDEFINED_NETWORK'
  | 'UNDEFINED_SECRET'
  | 'HOST_PORT_NOT_ALLOWED'
  | 'HOST_NETWORK_MODE_NOT_ALLOWED'
  | 'FOREIGN_NETWORK_MODE_NOT_ALLOWED'
  // App network isolation (spec 012).
  | 'NETWORK_MODE_NOT_ALLOWED'
  | 'NETWORK_EXTERNAL_NOT_ALLOWED'
  | 'NETWORK_NAME_NOT_ALLOWED'
  // Privileged services are a declared, consented grant (spec 012).
  | 'PRIVILEGED_UNDECLARED'
  | 'NAMED_VOLUME_NOT_ALLOWED'
  | 'VOLUME_NOT_UNDER_APP_DATA'
  | 'VOLUME_ESCAPES_APP_DATA'
  | 'VOLUME_SOURCE_INTERPOLATED'
  // One bind source inside another, in one service or across services.
  | 'NESTED_BIND_SOURCE'
  | 'PRIVILEGED_KEY_NOT_ALLOWED'
  | 'SECURITY_OPT_NOT_ALLOWED'
  | 'PRIVILEGED_SERVICE'
  | 'FILE_SOURCE_NOT_ALLOWED'
  | 'UNKNOWN_PLATFORM_TOKEN'
  | 'RESERVED_SERVICE_NAME'
  | 'RESERVED_NETWORK_NAME'
  // DNS names an app may hold on a network a platform container joins.
  | 'DNS_NAME_NOT_ALLOWED'
  | 'HOSTNAME_NOT_ALLOWED'
  | 'DOMAINNAME_NOT_ALLOWED'
  // Top-level `include`: services from a file the validator never sees.
  | 'INCLUDE_NOT_ALLOWED'
  // Key allowlists (#887): service keys, lifecycle-hook keys, network definitions.
  | 'UNKNOWN_SERVICE_KEY'
  | 'INVALID_HOOK'
  | 'HOOK_KEY_NOT_ALLOWED'
  | 'UNKNOWN_NETWORK_KEY'
  | 'NETWORK_DRIVER_NOT_ALLOWED'
  | 'NETWORK_DRIVER_OPT_NOT_ALLOWED';

/**
 * Stable, machine-readable codes emitted by typed app-parameter validation
 * (`param-validate.ts`). Part of the API contract; clients may branch on them.
 */
export type ParamIssueCode =
  | 'PARAM_REQUIRED_MISSING'
  | 'PARAM_INVALID_INTEGER'
  | 'PARAM_INTEGER_OUT_OF_RANGE'
  | 'PARAM_INVALID_PORT'
  | 'PARAM_INVALID_BOOLEAN'
  | 'PARAM_INVALID_ENUM_VALUE'
  | 'PARAM_INVALID_URL'
  | 'PARAM_URL_NOT_HTTPS'
  | 'PARAM_INVALID_EMAIL'
  | 'PARAM_INVALID_TIMEZONE'
  | 'PARAM_PATTERN_MISMATCH'
  | 'PARAM_TOO_SHORT'
  | 'PARAM_TOO_LONG'
  | 'PARAM_INVALID_SPEC';

/**
 * Codes emitted by the broader ValidationService (drafts, env, resources).
 * The trailing `(string & {})` keeps the type open for codes produced by
 * other validators while preserving autocompletion for the known set.
 */
export type ValidationIssueCode =
  | ComposeIssueCode
  | ParamIssueCode
  | 'MISSING_APP_ID'
  | 'INVALID_PORT_RANGE'
  | 'INVALID_ENV_KEY'
  | 'MISSING_SECRET_VALUE'
  | 'LOW_MEMORY'
  | 'LOW_CPU'
  | 'VALIDATION_FAILED'
  | (string & {});

export type ValidationIssue = {
  /** Stable machine-readable code (e.g. 'HOST_PORT_NOT_ALLOWED'). */
  code: ValidationIssueCode;
  /** Whether this issue blocks (`error`) or is advisory (`warning`). */
  severity: ValidationSeverity;
  /** Human-readable description of the problem. */
  message: string;
  /** Precise dotted/bracketed path to the offending node, e.g. `services.web.ports[0]`. */
  path?: string;
  /** @deprecated Human-facing field label; prefer `path`. Retained for back-compat. */
  field?: string;
};
export type ValidationReport = {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  // Optional richer details when available
  ports?: Array<{ host?: number; container: number; protocol?: 'tcp' | 'udp' }>;
  images?: Array<{ name: string; tag?: string; digest?: string; pullable?: boolean }>;
};

// ------------------------------------------------------
// Phase 7 Core Types - Deployment Lifecycle
// ------------------------------------------------------

// Release types
export type ReleaseStatus = 'creating' | 'ready' | 'failed' | 'deploying' | 'active' | 'stopped';

export type Release = {
  id: string;
  deploymentId: string;
  draftId: string;
  status: ReleaseStatus;
  createdAt: string;
  deployedAt?: string;
  failedAt?: string;
  images: Array<{ name: string; tag: string; digest?: string }>;
  ports: Array<{ host?: number; container: number; protocol: 'tcp' | 'udp'; purpose?: string }>;
  filesChecksums: Record<string, string>; // path -> sha256
  // Bundle signature verdict recorded when this release was created (spec 013).
  // Absent on releases created before verdicts were recorded.
  signature?: BundleSignatureRecord;
  // Supply-chain attestation record of that bundle (spec 023).
  supplyChain?: BundleSupplyChainRecord;
  // Spec 024: the confirmation or operator override this release was installed with.
  supersession?: SupersessionAcknowledgement;
  healthCheck?: {
    type: 'http' | 'tcp' | 'none';
    endpoint?: string;
    port?: number;
    timeoutMs?: number;
  };
  metadata?: Record<string, unknown>;
};

// Draft updates - extending the existing Draft type
export type DraftFile = {
  uploadId: string;
  name: string;
  size: number;
  kind: 'composeOverride' | 'additionalFile' | 'env' | 'secret';
  path?: string; // target path in deployment
};

// Enhanced validation responses
export type PreflightCheckType =
  'env' | 'docker' | 'disk' | 'ports' | 'images' | 'network' | 'permissions' | 'routing' | 'platform' | 'instance';

/**
 * Optional body of `POST /api/drafts/:id/preflight` (spec 015, hola#453): the
 * install the operator intends, so preflight judges the host and the
 * single-instance guard the way `createFromDraft` will. Absent ⇒ the default
 * name (the app id), exactly as before.
 */
export type PreflightDraftRequest = {
  name?: string;
  allowMultiple?: boolean;
};

/**
 * The single-instance guard's verdict for an intended install, computed
 * without creating anything (spec 015): the same rule `createFromDraft`
 * enforces, so preflight and create cannot disagree. `details` is the
 * `ALREADY_INSTALLED` conflict shape create would return.
 */
export type InstanceCheckVerdict =
  { ok: true; reason?: InstanceReason } | { ok: false; message: string; details?: unknown };
export type PreflightCheckStatus = 'pass' | 'warn' | 'fail';

export type EnhancedPreflightCheck = {
  name: string;
  type: PreflightCheckType;
  status: PreflightCheckStatus;
  detail?: string;
  code?: string;
  remediation?: string;
};

export type EnhancedPreflightResponse = {
  ok: boolean;
  checks: EnhancedPreflightCheck[];
  reservationToken?: string; // For port reservations
};

// Deployment lifecycle
export type DeploymentAction = 'start' | 'stop' | 'restart' | 'delete' | 'rollback';

export type DeploymentLifecycleState =
  'draft' | 'validated' | 'finalized' | 'releasing' | 'active' | 'stopped' | 'failed' | 'rolled_back';

// Enhanced deployment details
export type EnhancedDeploymentDetail = DeploymentDetail & {
  lifecycleState: DeploymentLifecycleState;
  // Spec 024: the last update check's rule 3 result, with the versions it was
  // computed for. Projected as `updateFixNotice` only while both still match.
  updateFixCheck?: UpdateFixNotice;
  currentReleaseId?: string;
  previousReleaseId?: string;
  draftId?: string;
  rollbackAvailable: boolean;
  // The DNS label this deployment is routed under: the app is reachable at
  // `<subdomain>.<HOLA_BASE_DOMAIN>`. Derived from the user-supplied name at
  // create time (slug, defaulting to the app id) and then STABLE for the
  // install's life — routing reconciles from this stored value, never recomputing
  // from the name. Absent on deployments created before multi-instance (#246); the
  // routing layer falls back to the app id, so their host is unchanged.
  subdomain?: string;
  // Compose profiles active for this install (#162): the resolved subset of the
  // app's declared `profiles` keys that the operator enabled at create time, or
  // last set on the installed app (`PUT /api/deployments/:id/profiles`, #702).
  // Threaded into every compose lifecycle command as `COMPOSE_PROFILES` so the
  // profiled services `up` starts are the same ones `down` tears down. Absent
  // when no optional profile is enabled (the default).
  selectedProfiles?: string[];
  // Capability contract grants the operator consented to at install (ADR 0004
  // §4), as `id@version` refs. Persisted rather than re-derived so the privilege
  // a running app holds is an auditable fact about THIS install, and so a later
  // release of the same app can't quietly widen it — a new grant in an upgraded
  // manifest is not covered by an old consent. Absent for the overwhelming
  // majority of apps, which request no cross-app privilege at all.
  grantedContracts?: string[];
  // The privileges those consented refs implied AT CONSENT TIME (#496), as
  // `ProviderGrantKind`s. `grantedContracts` freezes the *ref*; this freezes the
  // *privilege*, which is the part that actually reaches a container. Without it,
  // the kind was resolved live from the `CONTRACTS` table on every
  // materialisation — so attaching a new/wider `providerGrant` to an
  // already-shipped contract would hand that privilege to every install which
  // consented to its ref months ago, with no new consent event at all.
  // Enforcement is `resolveGrantKinds`: live-kind-for-consented-ref ∩ this set,
  // which fails closed in both directions.
  //
  // Written together with `grantedContracts` and only when non-empty, so
  // "`grantedContracts` non-empty, this absent" identifies a pre-#496 record
  // exactly — which is what the one-time backfill in `RealDeploymentService`
  // keys on. With no consented refs the intersection is empty either way, so
  // absence is not a gap there.
  grantedPrivileges?: ProviderGrantKind[];
  // Privileges this install holds through the RETIRED ADR 0002 self-declaration
  // route (`consumes: apps-data`), recorded once by the F06 migration and never
  // again (see `migrateLegacyAppsDataGrants`). Before F06, materialisation read
  // the manifest's `consumes` line directly on every deploy, so ANY bundle —
  // including one installed today — could take the apps-root mount by writing
  // one manifest line the operator never sees. That branch is gone; the only way
  // to hold a legacy privilege now is to have been stamped here, which only a
  // pre-existing install can be.
  //
  // This is deliberately NOT `grantedPrivileges`: nothing was consented to, no
  // contract ref was involved, and conflating the two would make a legacy
  // privilege indistinguishable from one the operator was actually asked about.
  // It also decays on its own — the grant applies only while the active release
  // still declares the legacy `consumes`, so the moment the app upgrades to a
  // release that declares `provides` instead, this stamp stops granting anything
  // and the normal consent path takes over.
  legacyGrantedPrivileges?: ProviderGrantKind[];
  // Elevated permissions (privileged / privilege escalation) the operator
  // consented to, per service (spec 012). The deploy-time gate refuses any
  // elevated service not held here or in `legacyElevated`.
  grantedElevated?: ElevatedGrantRecord[];
  // Elevated use migrated once from a pre-012 install (never consented).
  legacyElevated?: LegacyElevatedGrants;
  // Append-only consent history (spec 012 FR-035).
  grantHistory?: GrantHistoryEntry[];
  // App settings the ACTIVE release does not declare but an earlier one did
  // (hola#770): key → id of the release whose manifest holds the key's last
  // effective value. Recorded when a rollback or an upgrade activates a release
  // that drops the key, cleared when a release that declares it becomes active,
  // and read by the next upgrade, which gives the key that value back (if it
  // still validates) instead of `upgradeValue` or the new default. A pointer,
  // never the value: values, secrets included, stay in the `0600` release
  // manifest, and nothing here is rendered into a release's env. Internal: not
  // projected onto any API response. Absent when nothing is remembered.
  retainedAppEnv?: Record<string, string>;
  // Release channel this deployment follows (#428): set from the finalized
  // manifest at create time, changed only via PATCH `{ channel }` (sticky
  // across promote/rollback). Optional in the type so pre-existing typed
  // fixtures compile — the server always writes it for new records, and a
  // record persisted before this feature is read as `stable`, matching the
  // `subdomain` (#246) precedent.
  channel?: string;
  // Why this is a permitted second copy of a single-instance app (#428): set
  // once at create time from `assertInstanceAllowed`'s return value, never
  // changed afterward (a later channel change that causes overlap only
  // returns a PATCH warning). Absent for a first copy or a multi-instance app.
  instanceReason?: InstanceReason;
  // Restore-on-install fields (spec 007). All optional — every record written
  // before this feature stays valid, reading them as `undefined`.
  //
  // `lineageId` identifies the family of installs a chain of restores belongs
  // to: a candidate's lineage on a restore, else the deployment's own id.
  // Absence means "equals this deployment's id", which is what
  // `writeInstanceMarkers` falls back to (`deployment.lineageId ?? deployment.id`)
  // so a pre-spec-007 record needs no migration.
  lineageId?: string;
  // The restore choice that was applied to this install's first deploy, carried
  // from the finalized manifest. Absent when this install was not restored.
  restoreFrom?: RestoreChoice;
  // ISO time the restore began WRITING — persisted immediately before the
  // extraction that `rm -rf`s the target data root (#489). It is purely a
  // diagnostic: it never changes which path a later job takes (the gate stays
  // `restoreFrom && !restoredAt && !previousReleaseId`), it only lets the
  // refusal that a retry hits say WHICH non-empty-target case it is — this
  // install's own half-landed payload (`RESTORE_INCOMPLETE`) rather than data
  // something else put there (`RESTORE_TARGET_NOT_EMPTY`). Server-side only:
  // not projected onto `DeploymentDetail`.
  restoreStartedAt?: string;
  // ISO time the restore completed successfully. Its presence is the
  // consumption marker: a restart/promote/rollback finds it set and skips the
  // restore sequence — a restore applies to the first deploy only.
  restoredAt?: string;
  // Opt-in private Tailscale ingress (spec 010): the full persisted setting.
  // Never contains the joining credential. Absent = off.
  tailscaleIngress?: TailscaleIngressSetting;
  metadata: {
    createdAt: string;
    owner?: string;
    tags?: string[];
    notes?: string;
    // The dashboard user who created this deployment, captured from the
    // authenticated principal at create time (the async deploy job has no request
    // context). `email` seeds the `${HOLA_USER_EMAIL}` compose token. Only present
    // for OIDC-authenticated dashboard users, or — for admin-key / CLI installs —
    // the host's named admin (`via: 'named-admin'`); absent when neither applies.
    // `username` seeds `${HOLA_USER_USERNAME}`.
    installedBy?: { email?: string; name?: string; username?: string; via?: 'principal' | 'named-admin' };
    // The catalog source this app was installed from (defaults to `hola`). Used to
    // check the right source for available updates. `(ref)` for install-by-ref.
    source?: string;
    // Auth artifacts provisioned for this deployment (if any), so they can be
    // reused on re-deploy and torn down on delete. Keyed on deploymentId.
    // `middleware` is set for forward-auth apps so the route can be re-emitted
    // with the gate on restart without re-provisioning.
    // `ref` is the primary mode's artifact; `fallbackRef` is the extra forward-auth
    // provider when `auth.fallback: forward-auth` gates a native-oidc/none app too.
    auth?: {
      mode: AuthMode;
      ref: ProvisionedAuthRef;
      middleware?: ForwardAuthMiddleware;
      fallbackRef?: ProvisionedAuthRef;
    };
  };
};

/**
 * Capability contract broker (ADR 0004 §6). A provider app announces the start
 * and end of its work so the server can run every accepting app's hooks — the
 * provider never touches another app itself.
 *
 * `prepare` is job-backed: a `pg_dump` of a large database can take minutes, and
 * bounding that by one HTTP request would leave the provider unable to tell a
 * slow dump from a dead server. The provider polls `/api/jobs/:jobId` and starts
 * its capture only once the job completes.
 */
export type ContractBackupPrepareResponse = {
  /** Job running the acceptors' preHooks. Absent when no app needs one. */
  jobId?: string;
  /** Deployment ids whose preHook will run, so the provider can log/report them. */
  apps: string[];
  /**
   * Every participation that will run, in execution order (spec 004: ascending
   * deployment id, then declaration order within the app). Superset of `apps`
   * at the participation grain — an app with two participations appears twice.
   */
  participations: Array<{ deploymentId: string; participationId: string }>;
  /**
   * Absolute paths the provider should leave out of this capture (#705): each
   * accepting app's `backupExclude` entries, resolved against its data root and
   * proven to stay inside it. The apps root is mounted at the same path in the
   * provider, so each is usable as-is. These are literal paths, never patterns:
   * providers must match them literally and never resolve symlinks in them.
   * Absent when no accepting app excludes anything (a provider that ignores the
   * field captures everything, as before).
   */
  exclude?: string[];
};

/**
 * Result of running the acceptors' postHooks (cleanup — e.g. removing the dump
 * the preHook wrote). Synchronous: cleanup is fast, and the provider is finished
 * with the files by the time it calls this.
 *
 * `ok: false` never throws — the capture already happened, so a failed cleanup is
 * something to report, not a reason to fail the caller.
 */
export type ContractBackupFinalizeResponse = {
  ok: boolean;
  /** One entry per participation (spec 004) — an app with two participations gets two entries. */
  results: Array<{
    deploymentId: string;
    participationId: string;
    ok: boolean;
    output?: string;
    /**
     * Why a participation is `ok: false` (spec 014 FR-013): its postHook failed
     * (`hook-failed`), its lock could not be had within the bound (`busy`), it
     * was uninstalled or stopped since the prepare (`removed`), a lifecycle job
     * ran on it while the prepare was open (`disturbed`), or its preHook never
     * ran because it was busy at prepare (`skipped-at-prepare`).
     */
    reason?: 'hook-failed' | 'busy' | 'removed' | 'disturbed' | 'skipped-at-prepare';
  }>;
};

/**
 * Server-computed coverage judgement for one deployment's `backup@1`
 * acceptance (spec 004, FR-015–019). Computed on read from the manifest's
 * participations and the active release's compose, so every client renders
 * the same verdict without recomputing image-family recognition.
 */
export type BackupCoverageState = 'quiesced' | 'partial' | 'as-is' | 'uncovered';

export type ContractCoverage = {
  state: BackupCoverageState;
  /** Distinct recognised database services named by some participation's preHook. */
  targeted: number;
  /** Recognised database services the deployment actually runs (respecting selected profiles). */
  recognised: number;
  /** Declared participations, each with the service its preHook targets (if any). */
  participations: Array<{ id: string; service?: string }>;
  /** Recognised database service names, for a tooltip/detail listing. */
  databases: string[];
};

/**
 * Server-computed coverage judgement for one deployment's `restore@1`
 * acceptance (spec 008, data-model.md §7a) — deliberately its OWN vocabulary,
 * never `BackupCoverageState`'s: the capture vocabulary describes whether an
 * app is quiesced while being READ, which says nothing about whether it can
 * be put back, and `'as-is'`'s backup meaning (no hooks — a weaker guarantee)
 * would silently invert if reused here, since plain-copy restoration of a
 * non-database app is a COMPLETE answer, not a diminished one (FR-053a).
 */
export type RestoreCoverageState = 'undeclared' | 'copy-back' | 'incomplete' | 'restorable';

export type RestoreCoverage = {
  state: RestoreCoverageState;
  /** Recognised database participations with a matching, hook-bearing restore declaration. */
  targeted: number;
  /** Recognised database participations the deployment actually runs. */
  recognised: number;
  participations: Array<{ id: string; service?: string; declared: boolean }>;
  databases: string[];
};

/**
 * The contract roles ONE install fills (ADR 0004 Phase 4), read from the release
 * it is actually running rather than the app's newest catalog version — what an
 * install does is a property of its active release, and an upgrade that adds a
 * role doesn't apply until it's installed.
 */
export type DeploymentContracts = {
  /** Contracts this app performs for others (`backup@1` → it runs backups). */
  provides?: string[];
  /** Contracts this app opts in to being a subject of. */
  accepts?: string[];
  /**
   * `mcp@1` (spec 002, slice 02): the active release's declared endpoints, their
   * finalize-time resolution and each endpoint's computed participation. Present
   * only when the release declares at least one endpoint.
   */
  mcp?: {
    endpoints: AppMcpEndpoint[];
    resolution: Record<string, McpEndpointResolution>;
    participation: McpParticipationState[];
  };
  /**
   * Accepted contracts whose typed block is filled in (`backup` → pre/post hooks).
   * The difference between "covered by quiescing" and "covered as-is": an app that
   * accepts and declares no hook is safe to copy exactly as it sits, which is a
   * different fact from an app nobody has looked at (ADR 0004 §2).
   *
   * @deprecated superseded by `coverage`, which carries the full judgement
   * (state, counts, per-participation targets) instead of a bare presence flag.
   * Still emitted for one release so an older client keeps working.
   */
  hooks?: string[];
  /**
   * Provider grants this install actually holds — what it declared, intersected
   * with what the operator consented to. Not the same as `provides`: an install
   * whose consent predates a newly declared role performs nothing until the
   * operator consents again.
   */
  granted?: string[];
  /**
   * Privileges this install holds through the retired ADR 0002 `consumes` route
   * and is STILL exercising — the migrated stamp (F06) intersected with what the
   * active release actually declares, so it empties the moment the app upgrades
   * off the legacy manifest.
   *
   * Reported separately from `granted` on purpose: these were never consented to
   * by anyone, and before F06 they were visible only in a server-side `warn`.
   * Surfacing them is the point — an operator can now see that an app holds the
   * "reads every app's data" privilege without ever having been asked.
   */
  legacyGranted?: ProviderGrantKind[];
  /** Elevated permissions this install holds by consent (spec 012). */
  elevated?: ElevatedGrantRecord[];
  /** Elevated use held only through the pre-012 migration, for the running release. */
  legacyElevated?: Array<{ type: ElevatedPermissionType; service: string }>;
  /** Grants the active release declares that this install does not hold (spec 012 FR-036). */
  declaredNotGranted?: string[];
  /**
   * Coverage judgement per accepted, declared contract that quiesces (spec 004).
   * Keyed by ref; only `backup@1` is populated today. Absent when the contract
   * isn't accepted or has no coverage concept (e.g. an implicit contract).
   */
  coverage?: Record<string, ContractCoverage>;
  /**
   * Restore-coverage judgement per accepted, declared contract (spec 008).
   * Keyed by ref; only `restore@1` is populated today. Independent of
   * `coverage` — an app can be `quiesced` for backup and `incomplete` for
   * restore on the same deployment (FR-053).
   */
  restoreCoverage?: Record<string, RestoreCoverage>;
};

/** One install's appearance in a contract rollup, with the role-specific facts. */
export type ContractParticipant = {
  deploymentId: string;
  name: string;
  app: string;
  icon?: string;
  status: DeploymentStatus;
  /**
   * Acceptors: the typed block is filled in, so hooks run around the operation.
   * @deprecated superseded by `coverage` for `backup@1`; kept for compatibility.
   */
  hooks?: boolean;
  /** Providers: the grant this role carries is consented, so the app can do the work. */
  granted?: boolean;
  /** Acceptors of a declared contract with a coverage concept (`backup@1`): the judgement. */
  coverage?: ContractCoverage;
  /** Acceptors of `restore@1`: the restore-coverage judgement (spec 008). */
  restoreCoverage?: RestoreCoverage;
  /** Acceptors of `mcp@1`: each declared endpoint's participation state and why (spec 002). */
  mcp?: McpParticipationState[];
};

/**
 * Who fills which side of one contract, across every install (ADR 0004 Phase 4).
 *
 * Every installed app lands in exactly one of the three buckets, which is the
 * point: the question "which apps are covered?" is only answerable if the apps
 * that are NOT is a list the platform can produce, rather than the absence of a
 * row. For `backup@1`, `unaffiliated` reads as "not covered".
 */
export type ContractRollup = {
  /** Canonical `id@version`. */
  ref: string;
  id: string;
  version: number;
  shape: ContractShape;
  providerKind: ContractProviderKind;
  /**
   * Whether an app opts in to being a subject via `accepts` (`declared`), or is
   * a subject by virtue of running, with nothing to declare (`implicit`; spec
   * 004). Lets a client label `acceptors` correctly without knowing every ref.
   */
  participation: 'declared' | 'implicit';
  summary: string;
  /**
   * Installs performing the capability. Always empty for a platform-provided
   * contract (nothing in the catalog provides `auth@1` — Hola does), which is what
   * `providerKind` tells a client so it can say so rather than render "none".
   */
  providers: ContractParticipant[];
  /**
   * The platform provider's state for a contract the platform itself provides
   * (`mcp@1`, spec 002): why it is or is not participating on this host.
   */
  platformProvider?: McpProviderState;
  acceptors: ContractParticipant[];
  /** Installs filling neither role. Always empty for an `implicit` contract. */
  unaffiliated: ContractParticipant[];
  /**
   * True when more than one live deployment provides this contract (spec 004:
   * one provider per contract per host is enforced at install, but a pair
   * recorded before the rule existed is surfaced here, not auto-removed).
   */
  providerConflict?: true;
  /**
   * Whether the provider has ever actually exercised this contract, for a
   * `brokered` contract that has one (spec 004; try-hola/apps#159).
   *
   * `providers` says an install *declares* it performs the capability, and that
   * declaration alone is what makes every acceptor render as covered. Whether
   * the provider has ever *called* the broker is a different fact, and it is the
   * one that catches the failure this field exists for: a provider whose hooks
   * were never wired up installs cleanly, reports itself as the provider, and
   * never announces a backup — while the dashboard says every database is
   * quiesced. Absent when the contract is not brokered or has no provider.
   */
  activity?: ContractBrokerActivity;
};

/** When a brokered contract's provider last used it. */
export type ContractBrokerActivity = {
  /** ISO time a prepare last completed, absent if the provider never called one. */
  lastPrepareAt?: string;
  /** ISO time a finalize last ran, whether the provider's or the server's expiry. */
  lastFinalizeAt?: string;
  /** Set while acceptors are holding dumps — a prepare that finalize has not closed. */
  openSince?: string;
  /** True when the last finalize was the server expiring a prepare nobody closed. */
  lastFinalizeWasExpiry?: boolean;
};

export type GetContractsResponse = { items: ContractRollup[] };

// Deployment creation request
export type CreateDeploymentFromDraftRequest = {
  draftId: string;
  // Spec 024: confirm installing a superseded version (rule 1), or — the server's
  // operator only (`manage:system`) — override a known-exploited refusal (rule 2).
  // The override implies the confirmation.
  allowSuperseded?: boolean;
  allowExploited?: boolean;
  // Server-set from the authenticated principal; any client value is replaced.
  supersessionActor?: string;
  name?: string;
  options?: {
    // `false` queues no start job: the deployment is recorded `stopped` (not
    // `installing`) and stays so until a `start` action runs it (#723).
    autoStart?: boolean;
    healthCheckTimeoutMs?: number;
    rollbackOnFailure?: boolean;
  };
  // The installing user, filled in by the server from the authenticated principal
  // (not sent by clients). Persisted on the deployment so `${HOLA_USER_EMAIL}` can
  // resolve in the async deploy job, which runs without a request context.
  installedBy?: { email?: string; name?: string; username?: string; via?: 'principal' | 'named-admin' };
  // Install a second instance of an app the catalog marks single-instance (#246).
  // By default the server rejects a duplicate install of an app whose manifest
  // does not set `multiInstance: true`; this per-install override bypasses that
  // singleton guard (it still requires a distinct subdomain). Client-supplied.
  allowMultiple?: boolean;
  // Optional Compose profiles to enable for this install (#162): a subset of the
  // app's manifest-declared profile keys. The server intersects it with the
  // declared set and persists the result as the deployment's active profiles. When
  // omitted, the server falls back to the profiles the manifest marks `default`.
  profiles?: string[];
  // Capability contract grants the operator consents to (ADR 0004 §4), as
  // `id@version` refs — e.g. `["backup@1"]` for a backup app, which is what
  // authorizes the server to hand it a read-only view of every app's data. The
  // server intersects this with what the manifest actually declares in `provides`
  // (consent can't ask for privilege the app didn't request) and REJECTS the
  // install when a declared grant is missing: an app whose job is acting on other
  // apps' data, installed without the access to do it, fails silently at the worst
  // possible moment. Client-supplied — the wizard's consent checkboxes, the CLI's
  // `--grant`.
  grants?: string[];
  // Elevated permissions the operator consents to (spec 012), as
  // `<type>:<service>` ids — e.g. `["privileged:gitea-runner"]`. Every
  // permission the manifest declares must be consented here or the install is
  // refused (`ELEVATED_CONSENT_REQUIRED`). Client-supplied — the wizard's
  // consent rows, the CLI's `--accept-elevated`.
  elevatedConsents?: string[];
  // MCP endpoint ids (`mcp[].id`) to enable aggregation for and consent to
  // (spec 002, slice 02). Each must be declared by the release and `ok` at
  // finalize, and isolation must be `enforce`; otherwise the install is refused
  // before anything is staged. Absent: MCP stays off. Client-supplied.
  mcpConsents?: string[];
};

export type CreateDeploymentFromDraftResponse = {
  deploymentId: string;
  releaseId: string;
  jobId?: string; // If deployment started immediately
  // Release channel the new deployment follows (#428), so a CLI/dashboard
  // client can print/show "Following channel: <c>" without a further lookup.
  // The server always emits it.
  channel?: string;
  // Restore-on-install (spec 007): proceedable, non-fatal warnings resolved
  // at create time — today, only `host-divergence` (FR-035, when the
  // operator's chosen subdomain differs from the restore candidate's).
  // Absent when no restore happened or nothing diverged.
  warnings?: RestoreWarning[];
};

/**
 * Promote (upgrade) an existing deployment to a newer catalog version (#284
 * Phase 2). The server resolves the target, builds a draft from the catalog
 * bundle, carries the deployment's current env/secrets forward, finalizes it,
 * and runs the upgrade skip-guard + pre-upgrade snapshot before switching the
 * active release. Response is the standard create-from-draft result.
 */
export type PromoteDeploymentRequest = {
  /** Target catalog version. Defaults to the deployment's latest available version. */
  version?: string;
  /** Spec 024: as on install, for an explicit superseded target version. */
  allowSuperseded?: boolean;
  allowExploited?: boolean;
  /**
   * Answers to the upgrade's grant delta (spec 012): every grant the target
   * adds must be consented (`grants` for contract refs, `elevatedConsents` for
   * elevated ids) or explicitly declined, or the upgrade is refused with
   * `GRANT_CONSENT_REQUIRED` and the delta in `details`.
   */
  grants?: string[];
  declinedGrants?: string[];
  elevatedConsents?: string[];
  declinedElevated?: string[];
  /**
   * MCP endpoint ids the upgrade adds (new, or changed since consent) that the
   * operator consents to (spec 002, slice 02). Unanswered ones stay
   * `pending-consent` and never block the upgrade.
   */
  mcpConsents?: string[];
  /**
   * Force a pre-upgrade app-data snapshot even when the target doesn't declare
   * `upgrade.preUpgradeBackup: "required"` (which always snapshots).
   */
  snapshot?: boolean;
};

export type PromoteDeploymentResponse = CreateDeploymentFromDraftResponse;

// Network and resource types
export type NetworkMode = 'bridge' | 'host' | 'traefik' | 'none';

export type DeploymentNetworkConfig = {
  mode: NetworkMode;
  networkName?: string; // For traefik mode
  traefikDomain?: string;
  traefikEntrypoints?: string[];
};

export type ResourceLimits = {
  cpuShares?: number;
  memoryBytes?: number;
  diskBytes?: number;
  pidsLimit?: number;
};

// Traefik routing configuration
// Forward-auth middleware attached to a route so Traefik gates the app behind the
// auth platform's outpost. `outpostUrl` is the platform's internal base URL
// (e.g. http://authentik-server:9000); the renderer derives the forwardAuth
// address, the auth-response headers, and the outpost path-prefix router from it.
export type ForwardAuthMiddleware = {
  name: string;
  outpostUrl: string;
  // URL path prefixes to EXEMPT from the forward-auth gate. The renderer emits a
  // higher-priority router per prefix that routes straight to the app service with
  // NO forward-auth middleware, so a non-browser client can reach an app API path
  // the app protects with its own credential. From `auth.forwardAuth.bypassPaths`.
  bypassPaths?: string[];
  // URL path prefixes to ALSO exempt from the forward-auth gate, but — unlike
  // `bypassPaths` — gated behind HTTP Basic auth instead of left wide open: for a
  // non-browser client (an e-reader, a webhook) that needs SOME auth but whose app
  // has no credential of its own to enforce it with. The renderer emits ONE
  // `basicAuth` middleware per deployment (shared across every declared prefix,
  // not one per prefix) hashing `bypassAuthSecret` at render time, with
  // `removeHeader` set so the verified credential is stripped rather than
  // forwarded to the app. From `auth.forwardAuth.protectedBypassPaths`.
  protectedBypassPaths?: string[];
  // Raw plaintext secret backing the HTTP Basic auth on `protectedBypassPaths` —
  // resolved elsewhere (the deployment's own active `appEnv`, via
  // `auth.forwardAuth.bypassAuthPasswordEnv`) and passed straight through here.
  // Bcrypt-hashed at Traefik-render time in routing.ts rather than here, so
  // hashing stays colocated with Traefik-format concerns. Present only when
  // `protectedBypassPaths` is non-empty.
  bypassAuthSecret?: string;
  // Raw plaintext value of `auth.forwardAuth.identitySecretEnv`, resolved from
  // the deployment's active appEnv. The renderer sets it as
  // `HOLA_IDENTITY_SECRET_HEADER` on the forward-auth-gated router and on no
  // other — never a bypass router, never the outpost router.
  identitySecret?: string;
};

/**
 * The request header Traefik sets to an app's `identitySecretEnv` value on its
 * forward-auth-gated route. An app that logs users in from Authentik's identity
 * headers (`X-authentik-username`, …) should require this header to carry its
 * secret: Traefik replaces those identity headers on the gated route, but other
 * containers on the shared ingress network can reach the app directly and set
 * any header they like — they cannot know the secret.
 */
export const HOLA_IDENTITY_SECRET_HEADER = 'X-Hola-Identity-Secret';

export type TraefikRoutingRule = {
  deploymentId: string;
  appName: string;
  host: string; // e.g., "nextcloud.local.hola"
  domain: string; // e.g., "local.hola"
  serviceName: string;
  networkName: string;
  port?: number; // internal container/service port Traefik forwards to
  createdAt: string;
  // Present when the app is protected by forward-auth (auth mode `forward-auth`).
  forwardAuth?: ForwardAuthMiddleware;
  // True when the host is RESERVED for this deployment but no router is emitted
  // (private ingress in `tailscale-only` exposure, #596). The host stays
  // unclaimable by another app; Traefik gets no route for it.
  held?: boolean;
  // The active release declares `ingress.largeUploads` (spec 015): when the
  // stack advertises the upload lane, this host's routers also listen on it.
  largeUploads?: boolean;
};

export type RoutingConflict = {
  conflictingDeploymentId: string;
  conflictingAppName: string;
  conflictingHost: string;
  message: string;
};

export type TraefikRoutingMap = Record<string, TraefikRoutingRule>; // "host" -> routing rule

/**
 * Slugify a user-supplied instance name into a DNS label (#246): lowercase,
 * `[a-z0-9-]` only, collapsed/trimmed hyphens, capped at 63 chars (the DNS label
 * limit) with any trailing hyphen from truncation removed. Returns '' when nothing
 * usable remains (e.g. a name of only punctuation) — the caller then falls back to
 * the app id. Shared by the server (create-time derivation) and the web wizard
 * (live preview) so both agree on the resulting host.
 */
export function slugifySubdomain(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
}

/** Whether a string is already a valid DNS label (the shape slugifySubdomain emits). */
export function isValidSubdomain(label: string): boolean {
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label);
}

/** Response for the subdomain-availability check (#246). */
export type GetSubdomainAvailabilityResponse = {
  // The normalized DNS label the check resolved to (slug of the input).
  subdomain: string;
  // The full host the label would route to (`<subdomain>.<baseDomain>`).
  host: string;
  // False when the label is reserved (a core route), already taken by another
  // deployment, or not a valid DNS label. `reason` explains which.
  available: boolean;
  reason?: 'reserved' | 'taken' | 'invalid';
};

// Directory structure metadata
export type DeploymentDirectoryLayout = {
  deploymentPath: string;
  draftsPath: string;
  releasesPath: string;
  currentReleasePath?: string;
  logsPath: string;
  backupsPath?: string;
};

// Rollback operations
export type RollbackRequest = {
  targetReleaseId?: string; // If not specified, rolls back to previous
  reason?: string;
  /**
   * Data-aware rollback (#284 Phase 1): also restore the pre-upgrade app-data
   * snapshot taken when the target release was last active, reverting data + image
   * together (TrueNAS-style). No snapshot for the target ⇒ the rollback job
   * FAILS (#524) — restoring nothing is a different operation, not a lesser one.
   */
  restoreData?: boolean;
  /**
   * Explicit acknowledgement that an image-only rollback is wanted even though
   * it crosses a one-way upgrade boundary (#584). Without this (or
   * `restoreData`), such a rollback is refused with 409
   * `ROLLBACK_REQUIRES_DATA_RESTORE`: the older image would boot against data
   * the newer release already migrated, which is a crash loop, not a rollback.
   * Mutually exclusive with `restoreData`.
   */
  imageOnly?: boolean;
};

/**
 * Whether rolling back from the active release to a target crosses a one-way
 * upgrade boundary (#584): some release this deployment ran with a version in
 * (target, current] declares `upgrade.preUpgradeBackup: "required"` or
 * `upgrade.breaking: true` — the packager's statement that the upgrade migrates
 * data an older version cannot read — and that declaration is not the target's
 * own (same major, same normalised upgrade block): the catalog copies a
 * major's block onto its patch bumps, and a copy is a migration the data
 * crossed before the target ran.
 *
 *   - `one-way`: such a release exists. An image-only rollback is refused
 *     unless explicitly acknowledged (`imageOnly`).
 *   - `none`: the releases in range declare neither (or the target is not
 *     older than the current version).
 *   - `unknown`: the version of the current or target release cannot be
 *     read (e.g. a record that predates staged manifests). Never refused —
 *     the pre-#584 behaviour is kept, because a refusal needs evidence.
 */
export type RollbackBoundary = 'one-way' | 'none' | 'unknown';

/**
 * The release a default rollback (no `targetReleaseId`) would move to, and
 * what the operator needs to know to choose between an image-only and a
 * data-aware rollback (#584). Carried on the deployment detail
 * (`GetDeploymentResponse.rollbackTarget`) and, minus the ids, in the
 * `ROLLBACK_REQUIRES_DATA_RESTORE` refusal's `details`.
 */
export type RollbackTarget = {
  releaseId: string;
  /** The target release's version, when known. */
  version?: string;
  /** The active release's version (what is being rolled back from), when known. */
  fromVersion?: string;
  /** A pre-upgrade snapshot recorded for the target release exists (including
   *  one recorded as legitimately empty), so `restoreData` can succeed. */
  snapshotAvailable: boolean;
  boundary: RollbackBoundary;
  /** For `one-way`: the version(s) whose upgrade declared the boundary. */
  boundaryVersions?: string[];
  /** Spec 024: the target version is superseded (a warning; rollback is never refused for it). */
  supersession?: SupersessionAssessment;
};

export type RollbackResponse = {
  jobId: string;
  targetReleaseId: string;
  previousReleaseId: string;
  /** Spec 024: the rollback target is superseded — a warning, never a refusal. */
  supersession?: SupersessionAssessment;
};
