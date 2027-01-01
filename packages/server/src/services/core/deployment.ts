/**
 * Deployment Service - Phase 7
 *
 * Manages the full deployment lifecycle including creation from drafts,
 * release management, and deployment actions (start/stop/restart/delete/rollback).
 *
 * Both the real and mock implementations share a single in-memory store and the
 * same pure helpers so that every deployment API route observes consistent state:
 * a deployment created through `createFromDraft` is always visible to
 * `listDeployments`/`getDeployment`, and unknown deployments fail uniformly with
 * a typed `NotFoundError`. The real service additionally persists records to
 * storage; the mock keeps everything in memory for fast, deterministic tests.
 */

import type {
  BundleSupplyChainRecord,
  CreateDeploymentFromDraftRequest,
  CreateDeploymentFromDraftResponse,
  EnhancedDeploymentDetail,
  GetDeploymentsRequest,
  GetDeploymentsResponse,
  GetDeploymentResponse,
  GetDeploymentUpdateCheckResponse,
  GetDeploymentPushTargetsResponse,
  PostDeploymentPushHookResponse,
  PatchDeploymentRequest,
  PatchDeploymentResponse,
  GetDeploymentHistoryResponse,
  PostDeploymentActionRequest,
  PostDeploymentActionResponse,
  RollbackRequest,
  RollbackResponse,
  Release,
  DeploymentLifecycleState,
  DeploymentAction,
  DeploymentDirectoryLayout,
  Job,
  DeploymentListItem,
  CatalogAppVersion,
  ProvisionedAuthRef,
  AuthMode,
  GetLogsResponse,
  LogEntry,
  GetDeploymentConfigResponse,
  AppSecurityConfig,
  AppProfileConfig,
  ContractBackupPrepareResponse,
  ContractBackupFinalizeResponse,
  DeploymentContracts,
  ContractBrokerActivity,
  GetContractsResponse,
  AppBackupHook,
  AppAuthConfig,
  RestoreWarning,
  AppEnvVar,
  AppUpgradeMeta,
  RestoreCandidate,
  RestoreIndexEntry,
  RestoreRequestForProvider,
  RestoreChoice,
  RollbackTarget,
  ElevatedPermissionType,
  LegacyElevatedGrants,
  GrantDelta,
  GrantHistoryEntry,
  AddDeploymentGrantsRequest,
  DeploymentGrantChangeResponse,
  NetworkIsolationMode,
  NetworkIsolationNotInForce,
  ScanSummaryView,
  SupersessionAssessment,
} from '@hola/shared';
import {
  TAILSCALE_SERVICE,
  TAILSCALE_BACKEND_NETWORK,
  TAILSCALE_EGRESS_NETWORK,
  TAILSCALE_STATE_VOLUME,
  DEFAULT_TAILSCALE_TAG,
  DEFAULT_TAILSCALE_LISTEN_PORT,
  validateTailscaleIngressInput,
  buildTailscaleGuidance,
  hasTraefikRoute,
  tailscaleExposureOf,
  tailnetUrlFor,
  type TailscaleIngressSetting,
  type TailscaleIngressStatus,
  type TailscaleIngressDefaults,
  type TailscaleRemovalReport,
  type GetTailscaleIngressResponse,
  type SetTailscaleIngressResponse,
  type GetDeploymentProfilesResponse,
  type SetDeploymentProfilesResponse,
  type DisableTailscaleIngressResponse,
} from '@hola/shared';
import { injectTailscaleIngress, TailscaleBackendError } from './compose-tailscale';
import { tailscaleImage } from './platform-images';
import {
  RealTailscaleIngressService,
  type TailscaleIngressService,
  type TailscaleObservation,
  type TailscaleSetting,
  type TailscaleTarget,
} from './tailscale-ingress';
import {
  checkUpgradePath,
  compareVersions,
  isNewerVersion,
  slugifySubdomain,
  isEligibleOnChannel,
  newestEligibleVersion,
  STABLE_CHANNEL,
  assessSupersession,
  withCurrentKevStaleness,
  elevatedGrantId,
  GRANT_HISTORY_ALL_GRANTS,
  type InstanceReason,
  type InstanceCheckVerdict,
} from '@hola/shared';
import {
  isEligibleCandidate,
  checkCandidateStillEligible,
  deriveEnvNotCarriedKeys,
  judgeRestoreChoice,
  judgeProviderRestoreChoice,
  resolveRestoreNameDefaults,
  classifyNonEmptyTarget,
  parseCandidateId,
  resolveListedProviderCandidate,
  type CandidateSource,
  type RestoreIdentitySnapshot,
} from './restore-candidates';
import { RestoreBrokerStateStore, restoreRequestTimeoutMs, type RestoreRequestRecord } from './restore-broker-state';
import { RestoreIndexStore } from './restore-index';
import {
  applyUpgradeGrants,
  captureGrantState,
  computeGrantDelta,
  consentableMcpEndpoints,
  GRANT_STATE_FIELDS,
  LEGACY_APPS_DATA_GRANT,
  MCP_ALL_GRANTS,
  mcpGrantId,
  parsePromoteGrantRevert,
  planGrantRevert,
  sameGrantState,
  unansweredAdded,
  unknownAnswers,
  type GrantState,
  type PromoteGrantRevert,
  type TargetDeclaration,
} from './grant-lifecycle';
import {
  declaredElevatedGrants,
  elevatedGrantRecords,
  heldElevated,
  missingElevatedConsents,
  unknownElevatedConsents,
  assertElevatedGranted,
  privilegedServices,
  ElevatedGrantMissingError,
} from './elevated-grants';
import { resolveContainedDir, isStrictlyInside } from './path-containment';
import { getHolaVersion } from './system-monitoring';
import { assertReleaseComplete } from './release-guards';
import { checkFreeSpace, type DiskCheck, type StatfsFn } from './disk-preflight';
import {
  composeImageRefs,
  imageKeepReleases,
  planImageRetention,
  releaseImagesOf,
  type ReleaseImages,
} from './image-retention';
import {
  TRANSIENT_STATUSES,
  decideReconciledStatus,
  decideObservedStatus,
  needsBootRestart,
  selectBootHealTargets,
  bootHealEnabled,
  bootHealDelayMs,
  type ObservedProject,
  type BootHealCandidate,
  type ReconciledStatus,
} from './startup-reconcile';
import { assertPlatformCompat } from './platform-compat';
import { validateParams } from '@hola/shared/param-validate';

import { getLogger } from '../../lib/logger';
import {
  NotFoundError,
  ConflictError,
  ForbiddenError,
  ValidationError,
  DraftValidationError,
  ServiceError,
  assertValidChannelName,
} from '../../middleware/error-mapping';
import {
  isOrderedVersion,
  oneWayBoundaries,
  pickDefaultRollbackTarget,
  type VersionedUpgrade,
} from './rollback-boundary';
import {
  dirHasContents,
  fileSize,
  tarGzipDir,
  restoreTarGzInto,
  locateAppRootInTree,
  landDirInto,
} from './snapshot-fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { rm, chmod } from 'node:fs/promises';
import type { HealthCheckable, ServiceHealth } from './types';
import type { StorageService } from './storage';
import type { JobService, JobContext, InterruptedJob } from './jobs';
import { JobCancelledError, JobDeferredError, DeploymentLocks } from './jobs';
import type {
  ComposeHealthContainer,
  ComposeProfileSet,
  ComposeProfiles,
  DockerService,
  NetworkContainer,
  StoppingContainer,
} from './docker';
import { DEFAULT_STOP_GRACE_MS } from './docker';
import {
  composeServiceProfiles,
  planProfileChange,
  resolveProfilesForRelease,
  servicesDepartedWithRelease,
  servicesLeavingProfiles,
} from './profile-change';
import type { DraftService, FinalizedArtifacts, FinalizedManifest } from './draft';
import { mergeAppEnv } from './draft';
import { assertNoComposeLiteralEdits, pinComposeLiteralEnv } from './compose-parser';
import { autoDetectedSeedValues, isUntouchedAutoDetected } from './upgrade-env';
import type { RegistryCredentialService } from './registry-credentials';
import type { PullCredentials } from './bundles';
import type { DeploymentSignature } from '@hola/shared';
import { toDeploymentSignature, toDeploymentSupplyChain, currentTrust } from './signature-surface';
import { assessCandidate, enforceSupersession, officialVerifiedSummary, whyNoSummary } from './supersession';
import type { CatalogService } from './catalog';
import type { EventBus } from './event-bus';
import { mcpRouteDecision, type RoutingService } from './routing';
import type { LoggingService } from './logging';
import type { ProvisionerService, ProvisionResult } from './provisioner';
import {
  APP_DATA_TOKEN,
  APP_HOST_TOKEN,
  BASE_DOMAIN_TOKEN,
  USER_EMAIL_TOKEN,
  USER_USERNAME_TOKEN,
  validateComposeDocument,
} from '@hola/shared/compose-validate';
import {
  planLegacyNetworks,
  cleanupLegacyNetworks,
  describeKeptNetwork,
  prepareRenamedNetworks,
  type LegacyNetworkPlan,
} from './legacy-networks';
import {
  attachToHolaNetwork,
  attachContractServicesToHolaNetwork,
  attachRoutingAlias,
  defaultNetworkName,
  ensureServicesOnDefault,
  injectEnvironment,
  isolateProjectNetworks,
  projectNetworkName,
  servicesOnHolaByOwnDeclaration,
} from './compose-network';
import {
  DEFAULT_INTERNAL_API_URL,
  PlatformAttachmentReconciler,
  attachIntervalMs,
  desiredAttachments,
  platformContainers,
  resolveIsolationMode,
  type ReconcileTarget,
} from './platform-attachments';
import {
  holaNetworkNames,
  findHolaAliasCollisions,
  describeAliasCollision,
  releaseRefusals,
  type AliasCollision,
  type HolaNetworkNameOptions,
  type HolaNetworkNames,
  type OtherDeploymentNames,
} from './hola-network-names';
import { applyPlatformDefaults } from './compose-defaults';
import { composeDefaultsConfig } from '../../config/compose-defaults';
import {
  APP_REGISTRY_CAPABILITY,
  REGISTRY_DIR,
  REGISTRY_FILENAME,
  buildRegistry,
  type RegistryApp,
} from './app-registry';
import {
  APPS_DATA_CAPABILITY,
  injectReadonlyMount,
  injectContainerLogsSource,
  injectWritableMount,
  injectContractEnvironment,
  CONTAINER_LOGS_PROXY_SERVICE,
} from './compose-mounts';
import { uncontainedBindMounts, describeUncontained, resolvedBuildServices } from './compose-resolved-guard';
import { unsafeBindSources, describeUnsafeBindSources } from './bind-source-disk-guard';
import {
  BACKUP_CONTRACT_REF,
  RESTORE_CONTRACT_REF,
  CONTRACTS,
  grantKindsFor,
  resolveGrantKinds,
  missingGrantConsents,
  providerGrantsFor,
  backupParticipations,
  backupExcludePaths,
  isDatabaseImage,
  judgeBackupCoverage,
  judgeRestoreCoverage,
  parseContractRef,
  PLATFORM_LABEL_APP,
  PLATFORM_LABEL_DEPLOYMENT,
  PLATFORM_LABEL_NAME,
  PLATFORM_LABEL_RELEASE,
} from '@hola/shared/contracts';
import type { ContractDefinition, ProviderGrantKind } from '@hola/shared/contracts';
import { acceptorBlocksPresent, buildContractRollup } from './contracts';
import { McpAccessError } from './mcp/access-store';
import {
  declaredMcpEndpoints,
  invalidMcpParamKeys,
  mcpBoundEnvKeys,
  mcpSnapshot,
  resolveSpecMcp,
  sameMcpResolution,
  sameMcpSnapshot,
} from './manifest-mcp';
import { mcpAddressFromMembers, mcpTargetId, type TakenMcpTarget } from './mcp-identity';
import { redactKnownSecrets } from './secret-redaction';
import {
  mcpProviderIsOn,
  resolveMcpGatewayContainer,
  resolveMcpProvider,
  type McpAggregationService,
} from './mcp-aggregation';
import { resolveMcpAuthContainer } from './mcp/types';
import { readGatewayUrl } from './mcp/platform-address';
import type { McpRuntime } from './mcp/types';
import {
  BackupBrokerStateStore,
  isPrepareExpired,
  prepareTimeoutMs,
  hookLockWaitMs,
  type BrokerParticipationRef,
} from './backup-broker-state';
import { logsLastJobError } from './logs-job-error';
import { parse as parseYaml } from 'yaml';
import type { ContractTokenService } from '../auth/contract-tokens';

/**
 * Payload marker for a contract-broker job. It carries no deploymentId (it spans
 * every accepting app), so `runLifecycleJob` dispatches on this before its
 * deployment lookup.
 */
const CONTRACT_BACKUP_PREPARE_ACTION = 'contract-backup-prepare';

/**
 * Payload action of the job that applies a Compose profile change (#702). It
 * runs the `restart` path (re-materialize, pull, `up -d`), removing the
 * services no selected profile runs between the pull and `up`, and without
 * restarting the services `up -d` left alone: changing which optional services run is not a request to
 * cycle the rest of the app.
 */
const PROFILES_ACTION = 'profiles';

/**
 * Why a lifecycle job that only re-applies something to a RUNNING app was
 * queued (#712). None of these is an operator asking for the app to run:
 *
 *  - `profiles`, `tailscale-ingress`, `grants`, `env-change`: a configuration change, saved
 *    before its job is queued, and saved WITHOUT a job on an app that is
 *    already stopped (it applies at the next start);
 *  - `isolation-migration`: the boot-time restart that moves a running app
 *    onto its own networks, which every start also does (`planLegacyMove`);
 *  - `boot-heal`: the boot-time restart of a running app found unhealthy.
 *
 * So when the app was stopped after such a job was queued, the job must not
 * run `up`: that would undo the operator's stop. A `restart` job carries the
 * reason as `payload.restartFor`; the profile job is told apart by its action.
 */
type DeferrableReason =
  'profiles' | 'tailscale-ingress' | 'grants' | 'env-change' | 'isolation-migration' | 'boot-heal';
type RestartReason = Exclude<DeferrableReason, 'profiles'>;

const RESTART_REASONS: readonly RestartReason[] = [
  'tailscale-ingress',
  'grants',
  'env-change',
  'isolation-migration',
  'boot-heal',
];

/** The deployment-log line of a job that found its app stopped and did not start it. */
const DEFERRED_ON_STOP_MESSAGES: Record<DeferrableReason, string> = {
  profiles:
    'The Compose profile change is saved; the app was stopped after it was queued, so it applies the next time the app starts.',
  'tailscale-ingress':
    'The private ingress change is saved; the app was stopped after it was queued, so it applies the next time the app starts.',
  grants:
    'The grant change is saved; the app was stopped after it was queued, so it applies the next time the app starts.',
  'env-change':
    'The configuration change is saved; the app was stopped after it was queued, so it applies the next time the app starts.',
  'isolation-migration':
    'The network isolation move was not run: the app was stopped after it was queued. It applies the next time the app starts.',
  'boot-heal': 'The boot health restart was not run: the app was stopped after it was queued.',
};

/**
 * Startup settling of a stop the previous server started (#849): the margin
 * past a container's grace period, at which Docker has killed it; how often a
 * container still stopping is looked at; and how far back the event log is
 * read for a job with no recorded start.
 */
const STOP_SETTLE_MARGIN_MS = 5_000;
const STOP_SETTLE_POLL_MS = 1_000;
const STOP_LOOKBACK_MS = 15 * 60_000;

/** How often a re-apply job deferred on SSO probes Authentik again (#774). */
const SSO_RETRY_INTERVAL_MS = 60_000;

/**
 * How many times, in all, this process runs the restart that moves an app off
 * the shared `hola` network under `enforce` before it stops retrying and only
 * reports it (#848).
 */
const ISOLATION_MIGRATION_ATTEMPTS = 3;
/** Delay before the first retry of a failed isolation-migration restart; doubled for each later one (#848). */
const ISOLATION_MIGRATION_RETRY_MS = 60_000;
/** Container states in which a container on a network is reachable through it. */
const LIVE_CONTAINER_STATES: ReadonlySet<string> = new Set(['running', 'restarting', 'paused']);

/** One line of an error, short enough to quote in a status message. */
function shortCause(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).split('\n')[0]?.trim() || 'unknown error';
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
}

/**
 * Spec 024 (FR-012): the longest a rollback waits for the superseded-version
 * check's bundle pull of the fixed version. Past it the rollback proceeds
 * without the warning; a rollback is never delayed or refused by this feature.
 */
const ROLLBACK_SUPERSESSION_BOUND_MS = 5_000;

/**
 * Whether an app's declared auth makes its lifecycle jobs provision SSO objects:
 * any mode but `none`, and `none` when it asks for a forward-auth fallback gate.
 */
function authNeedsProvisioning(auth: FinalizedManifest['auth']): boolean {
  if (!auth) return false;
  const wantsFallback = auth.fallback === 'forward-auth' && auth.mode !== 'forward-auth';
  return auth.mode !== 'none' || wantsFallback;
}

/** The {@link DeferrableReason} of a lifecycle job, if it has one. */
function deferrableReasonOf(action: string, payload: Record<string, unknown>): DeferrableReason | undefined {
  if (action === PROFILES_ACTION) return 'profiles';
  if (action !== 'restart') return undefined;
  return RESTART_REASONS.find((r) => r === payload.restartFor);
}

/**
 * One `backup@1` participation, flattened onto the deployment it belongs to
 * (spec 004). The unit the broker's runner and the pre-upgrade snapshot both
 * operate on — an app with two participations contributes two of these.
 */
type BackupParticipant = {
  deploymentId: string;
  participationId: string;
  preHook?: AppBackupHook;
  postHook?: AppBackupHook;
};

/**
 * Which subsystem a hook run belongs to — the noun its log lines are phrased
 * with (#494).
 *
 * Spec 007 runs restore hooks through `runPreHooksFailClosed`/`runPostHooks`
 * verbatim (research R14), which is right: declaration order, fail-closed and
 * started-only cleanup are the same policy, and two copies of it would drift.
 * What is NOT shareable is the vocabulary. The runner used to hardcode
 * "backup", so a restore hook announced itself as a backup hook in exactly the
 * log an operator reads when a failing restore has just failed their whole
 * install (FR-021) — pointing them at the wrong subsystem at the worst moment.
 *
 * Every caller therefore names what it is running, and there is no default:
 * a future third caller has to say which noun it wants rather than silently
 * inheriting this one's.
 */
type HookVocabulary = 'backup' | 'restore';

/** A participation the pre-hook runner was told not to run, and why (#521). */
type SkippedParticipation = BrokerParticipationRef & { reason: 'busy' | 'removed' };

/**
 * One participant's turn in {@link RealDeploymentService.runPreHooksFailClosed}:
 * either its preHook ran (and `result` says how it went) or the caller declined
 * to run it — the app was busy or gone — which skips it without failing the run.
 */
type PreHookAttempt =
  { ran: true; result: { ok: boolean; output?: string } } | { ran: false; reason: SkippedParticipation['reason'] };

// Where a provider reaches the contract channel (`DEFAULT_INTERNAL_API_URL`) is
// defined beside the gateway attachment that makes it resolve (hola#660).

/** Default host base for per-app data roots when HOLA_APPS_BIND_ROOT is unset. */
const DEFAULT_APPS_BIND_ROOT = '/srv/hola/apps';

/**
 * Default host base for the restore@1 provider's staging root (spec 008) —
 * a SIBLING of the apps root, not a descendant of it, so a provider whose own
 * backup plan targets the apps root does not capture its own restore output
 * (FR-012, research R6). Overridden by `HOLA_RESTORE_STAGING_ROOT`, read
 * exactly as `appsBindRoot()` reads `HOLA_APPS_BIND_ROOT` — see
 * `restoreStagingRoot()` below. Provisioned externally, like the apps root:
 * no `mkdir`/`ensureDir` call in this file targets it (FR-020).
 */
const DEFAULT_RESTORE_STAGING_ROOT = '/srv/hola/restore';

/**
 * `composeUp`'s `--wait` timeout for a restore hook's service (spec 007,
 * research R12) — deliberately larger than `composeUp`'s default 5-minute
 * `execAsync` cap. A freshly-`initdb`'d Postgres under `--wait` can exceed
 * five minutes on a slow disk or a large `shared_buffers`; a restore that is
 * slow-but-correct must not fail the whole install (FR-022) for a timeout the
 * server chose, not the operator.
 */
const RESTORE_HOOK_WAIT_TIMEOUT_MS = 900_000; // 15 minutes

/**
 * `composeUp`'s `execFile` ceiling for a full bring-up (#487). Stated at every
 * call site rather than inherited, because `composeUp`'s own 300000ms default
 * was never a per-call-site decision — it was whatever the one implementation
 * happened to hardcode before spec 007 made it a parameter.
 *
 * Five minutes is too thin for the bring-up this codebase actually issues.
 * `up -d` does not just create containers: Compose blocks on every
 * `depends_on: { condition: service_healthy }` gate before starting the
 * dependent service, so a first install of a large multi-service stack (Postiz
 * is the known worst case) waits out an `initdb` plus each dependency's own
 * healthcheck — the SAME cost research R12 measured for the restore hook's
 * `--wait`, which is why this deliberately agrees with that number rather than
 * inventing a third one. A rollback that just replaced the data directory, and
 * a restore-on-install whose database was handed a large dump moments earlier,
 * start just as cold.
 *
 * This is a ceiling, not a wait: a healthy stack returns as soon as Compose
 * does. The asymmetry decides the number — too low SIGKILLs a slow-but-correct
 * install (the failure `composePull`'s own 30-minute ceiling was raised to
 * stop), while too high only delays reporting a genuinely wedged `up`, and the
 * job queue already tolerates exactly that for the 30-minute `composePull` a
 * deploy runs immediately beforehand.
 */
const COMPOSE_UP_TIMEOUT_MS = 900_000; // 15 minutes

/**
 * The one extra `compose up` a job that brings an app up may run (#854),
 * shared by the job's two running checks so it runs at most once per job
 * (see `assertRunningAfterUp`).
 */
interface SecondComposeUp {
  ran: boolean;
  isCancelled: () => boolean;
  run: () => Promise<{ success: boolean; output: string }>;
}

/** Private-ingress status cache lifetime and the window a not-yet-answering companion reads as "starting" (spec 010). */
const TS_STATUS_TTL_MS = 30_000;
const TS_STARTING_WINDOW_MS = 60_000;

/**
 * Reserved locations for this feature's platform-authored JSON records (spec
 * 006). There are TWO, at two different levels under the apps bind root, and
 * the split is the whole point (#478 item 1):
 *
 *   <HOLA_APPS_BIND_ROOT>/<deploymentId>/.hola/instance.json   (0644, no secret)
 *   <HOLA_APPS_BIND_ROOT>/.hola/<deploymentId>/env.json        (0600, secrets)
 *
 * `${HOLA_APP_DATA}` resolves to `<HOLA_APPS_BIND_ROOT>/<deploymentId>` and is
 * bind-mounted into the app's own containers (overwhelmingly as `/data`), so
 * ANYTHING under it is visible to the app — and, for an app that serves, syncs
 * or browses its own data directory, to that app's end users, who are not the
 * host operator. The identity record carries no secret and stays there. The
 * environment record does carry secrets and therefore lives one level UP, as a
 * sibling of every deployment's data root rather than inside one. See the
 * FR-014 justification above its write site for why that location and not the
 * platform's own data volume.
 *
 * `.hola` is reserved at BOTH levels and is never a deployment id: a deployment
 * id is `<app-slug>-<8 hex>` (`newDeploymentId`) and a slug cannot start with a
 * dot. Nothing enumerates the apps bind root today; anything that starts to
 * MUST skip this name.
 *
 * Distinct from `getHolaDataDir()` (`config/paths.ts:13`), which resolves to
 * `~/.hola` — the SERVER's own home directory, an unrelated location. Path
 * fragments are defined once here rather than as scattered string literals
 * (research R10).
 */
const INSTALL_MARKERS_DIR = '.hola';
/** Same reserved name, one level up: the sibling root holding per-install
 *  environment records, outside every app's `${HOLA_APP_DATA}` mount. */
const INSTALL_ENV_ROOT_DIR = INSTALL_MARKERS_DIR;
/** `0700` on the sibling root and each per-install directory under it: the
 *  files are `0600`, and a traversable parent would otherwise let an
 *  unprivileged local reader at least enumerate which installs exist. */
const INSTALL_ENV_DIR_MODE = 0o700;
/** A release's `manifest.json` holds the resolved app settings, generated and
 *  provider-supplied secrets included, so it is `0600` like `runtime/.env`
 *  (#735). Always, not only when a secret is present: a later settings update
 *  can add one, and the rewrite re-asserts this mode. */
const RELEASE_MANIFEST_MODE = 0o600;
const INSTANCE_RECORD_FILE = 'instance.json';
const ENV_RECORD_FILE = 'env.json';
/** One-shot fence for the spec 012 legacy elevated-permission migration. */
const LEGACY_ELEVATED_MIGRATION_FILE = 'legacy-elevated-migration.json';
const INSTANCE_RECORD_SCHEMA = 1;
const ENV_RECORD_SCHEMA = 1;

/**
 * Install identity record (spec 006, data-model.md §Install Identity Record).
 * Platform-authored, written unconditionally into every app data root on
 * every materialization. Module-local and NOT exported to `@hola/shared`:
 * nothing outside the server reads this record in this feature (FR-018), so
 * exporting the type would create an API surface the feature deliberately
 * does not have.
 */
interface InstallIdentityRecord {
  schema: number;
  writtenBy: string;
  writtenAt: string;
  deploymentId: string;
  lineageId: string;
  app: string;
  appVersion: string | null;
  channel: string | null;
  source: string | null;
  name: string;
  subdomain: string | null;
  host: string;
  accepts: string[];
  /** Backup participation ids keyed by versioned contract ref (research R6),
   *  e.g. `{ "backup@1": ["app-db"] }`. Key absent when the manifest declares
   *  no backup block — never present with an empty array. */
  participations: Record<string, string[]>;
  // ---- Additive (hola#658; no `schema` bump, compatibility rule 2) --------
  /** The release the fields above describe. */
  releaseId: string | null;
  /** Contract refs the release provides (its provider roles), verbatim. */
  provides: string[];
  /** The grants the install holds for that release (hola#658 item 2). */
  grants: InstallIdentityGrants;
  /**
   * When `compose up` last confirmed THIS release started. `null` while the
   * fields above describe a release that has never been confirmed — a first
   * install still in flight or one that failed before it came up.
   */
  startedAt: string | null;
  /**
   * Present while a lifecycle job is bringing up a DIFFERENT release than the
   * one confirmed above, and left in place if that job fails: the previous
   * containers are still the ones running, so the record keeps describing them
   * and names what was attempted beside them (hola#658 item 1).
   */
  attempt?: InstallIdentityAttempt;
}

/** The grants an install holds, split the way the detail view splits them:
 *  consented, and migrated-legacy (never consented, never folded in). */
interface InstallIdentityGrants {
  /** Consented contract refs the release still provides. */
  contracts: string[];
  /** Privilege kinds those refs grant (live kind ∩ recorded at consent, #496). */
  privileges: ProviderGrantKind[];
  /** Consented elevated permissions, per service (spec 012). */
  elevated: Array<{ type: ElevatedPermissionType; service: string }>;
  /** Privileges held through the migrated legacy declaration (F06). */
  legacyPrivileges: ProviderGrantKind[];
  /** Elevated use migrated from a pre-012 install, while it runs that release. */
  legacyElevated: Array<{ type: ElevatedPermissionType; service: string }>;
}

interface InstallIdentityAttempt {
  releaseId: string | null;
  appVersion: string | null;
  channel: string | null;
  source: string | null;
  attemptedAt: string;
}

/**
 * Install environment record (spec 006, data-model.md §Install Environment
 * Record). Carries the install's resolved application environment, secrets
 * included — so it is written `0600` into a `0700` directory OUTSIDE the app's
 * own `${HOLA_APP_DATA}` mount (`<appsBindRoot>/.hola/<id>/env.json`, #478).
 * See the FR-014 justification above its write site. Module-local for the same
 * reason as `InstallIdentityRecord` above. `deploymentId` is what re-attaches
 * it to its data root, which is no longer its parent directory.
 */
interface InstallEnvRecord {
  schema: number;
  writtenAt: string;
  deploymentId: string;
  env: Record<string, string>;
  /** The keys of `env` the operator set (`AppEnvVar.operatorSet`, hola#781), so a restore-on-install
   *  that carries `env` keeps the marks. Keys only. Absent when none is marked, and in a record
   *  written before Hola recorded provenance. */
  operatorSet?: string[];
}

/**
 * Flatten a finalized manifest's `appEnv` rows to the `key -> value` map the
 * runtime `.env` and the install environment record both want. Pure, so a
 * caller holding the manifest already need not read it a second time.
 */
/**
 * Did this job payload move the active-release pointer to `releaseId`? A
 * promote's deploy job names the release it brings up as `releaseId`, a
 * rollback's as `targetReleaseId` (#655).
 */
function movedPointerTo(payload: Record<string, unknown>, releaseId: string | undefined): boolean {
  if (!releaseId) return false;
  if (payload.action === 'deploy') return payload.releaseId === releaseId;
  if (payload.action === 'rollback') return payload.targetReleaseId === releaseId;
  return false;
}

function appEnvOf(manifest: FinalizedManifest | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of manifest?.appEnv ?? []) out[e.key] = e.value ?? '';
  return out;
}

/**
 * Validator codes for a DNS name an app may not hold (see `appDnsNameProblem`),
 * and for a top-level `include`, whose services' names are never seen.
 */
const DNS_NAME_ISSUE_CODES: ReadonlySet<string> = new Set([
  'RESERVED_SERVICE_NAME',
  'DNS_NAME_NOT_ALLOWED',
  'HOSTNAME_NOT_ALLOWED',
  'DOMAINNAME_NOT_ALLOWED',
  'INCLUDE_NOT_ALLOWED',
]);

/** 409 `HOLA_NETWORK_NAME_COLLISION` for refused name collisions, naming the first. */
function nameCollisionError(lead: string, subject: string, refused: AliasCollision[]): ConflictError {
  const first = refused[0];
  const message =
    `${lead}: ${describeAliasCollision(first, subject)} ` +
    (first.with.type === 'platform'
      ? `Rename the service in the package; '${first.name}' is reserved for the platform.`
      : `Uninstall '${first.with.name}' or use a package that names its services differently.`);
  return new ConflictError(message, {
    code: 'HOLA_NETWORK_NAME_COLLISION',
    collisions: refused.map((c) => ({
      name: c.name,
      kind: c.kind,
      with:
        c.with.type === 'platform' ? { type: 'platform' } : { type: 'deployment', id: c.with.id, name: c.with.name },
    })),
  });
}

/**
 * Refuse a compose whose DNS names break the validator's name rules (a
 * platform name, a dotted name, a routing-shaped name, a `hostname` other
 * than the service name, a `domainname`), with the same 409 code as a
 * collision. Other validator findings are not this check's to judge.
 */
function assertComposeDnsNames(compose: string, lead: string): void {
  const issues = validateComposeDocument(compose).filter(
    (i) => i.severity === 'error' && DNS_NAME_ISSUE_CODES.has(i.code),
  );
  if (issues.length === 0) return;
  throw new ConflictError(`${lead}: ${issues[0].message}`, {
    code: 'HOLA_NETWORK_NAME_COLLISION',
    issues: issues.map((i) => ({ code: i.code, path: i.path, message: i.message })),
  });
}

/** The release whose DNS names are judged: finalized artifacts in hand, or a staged release. */
type ReleaseNamesSource =
  | { kind: 'artifacts'; compose: string | undefined; manifest: FinalizedManifest | undefined }
  | { kind: 'staged'; releaseId: string };

/**
 * Build a human-readable, collision-safe deployment id: the app slug plus a
 * short random suffix (e.g. `gitea-3f9a2c7b`). Stable for the install's life
 * (reused across promote/rollback), so it keys the project name, routing, and
 * the per-app data root. The random suffix keeps two installs of the same app
 * distinct.
 */
function makeDeploymentId(appId: string): string {
  const slug =
    appId
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'app';
  const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  return `${slug}-${suffix}`;
}

/**
 * Is this id safe to interpolate into a host path that is about to be deleted
 * RECURSIVELY? `removeAppData` builds two such paths out of a deployment id,
 * and a wrong answer there is unrecoverable, so the id is checked rather than
 * trusted.
 *
 * Every id `makeDeploymentId` mints is a single path segment, and every id
 * `loadFromStorage` rehydrates is a directory name — so nothing reaching here
 * today fails this. That is exactly why it is cheap to assert: it makes
 * "a deployment id is one safe segment" a checked precondition of the delete
 * instead of a property a future reader has to re-derive.
 *
 * `.hola` is rejected explicitly: it is a segment, and it is contained, so a
 * containment check alone would happily let `<appsBindRoot>/.hola` — the shared
 * root holding EVERY install's environment record — be deleted as if it were
 * one install's data root.
 */
function isSafeDeploymentIdSegment(id: string): boolean {
  if (id.length === 0 || id === '.' || id === '..') return false;
  if (id.includes('/') || id.includes('\\') || id.includes('\0')) return false;
  return id !== INSTALL_MARKERS_DIR && id !== INSTALL_ENV_ROOT_DIR;
}

/**
 * Derive the DNS subdomain a deployment routes under (#246) from the user-supplied
 * name, falling back to the app id. Slugified to a valid DNS label. Computed once
 * at create time and then persisted on the deployment (stable for the install's
 * life) — so `<name>` install gets `<name>.<base>` while a first/default install
 * (name == app id, or no name) keeps the historical `<app>.<base>`.
 */
function deriveSubdomain(name: string | undefined, appId: string): string {
  return slugifySubdomain(name || '') || slugifySubdomain(appId) || 'app';
}

/**
 * Resolve the Compose profiles (#162) to activate for an install from the app's
 * declared set and the operator's requested keys. An explicit request (even an
 * empty array, from the wizard's checkboxes) is authoritative but intersected
 * with the declared keys — an unknown key can't smuggle an arbitrary profile into
 * the lifecycle. When no request is given (e.g. a plain CLI install), fall back to
 * the profiles the manifest marks `default`. Declared order is preserved so
 * `COMPOSE_PROFILES` is deterministic.
 */
function resolveSelectedProfiles(declared: AppProfileConfig[] | undefined, requested: string[] | undefined): string[] {
  if (!declared || declared.length === 0) return [];
  if (requested !== undefined) {
    const want = new Set(requested);
    return declared.filter((p) => want.has(p.key)).map((p) => p.key);
  }
  return declared.filter((p) => p.default === true).map((p) => p.key);
}

/**
 * Resolve the capability contract grants (ADR 0004 §4) this install actually
 * holds: what the manifest declares in `provides` intersected with what the
 * operator consented to. Consent can never widen the manifest — it answers a
 * declaration, it doesn't request privilege — so a ref the app never declared is
 * dropped rather than honored.
 */
function resolveGrantedContracts(provides: string[] | undefined, consented: string[] | undefined): string[] {
  if (!provides || provides.length === 0) return [];
  const ok = new Set(consented ?? []);
  return provides.filter((ref) => ok.has(ref));
}

type ProvisionCredentials = NonNullable<ProvisionResult['credentials']>;

/** One run of {@link RealDeploymentService} `closeOpenPrepare`: whether it closed anything, and what it reports. */
interface CloseOutcome {
  closed: boolean;
  response: ContractBackupFinalizeResponse;
}

/**
 * Carried in a promote's deploy-job payload (spec 014 FR-003, #647): what a
 * job that fails before `up` restores. JSON-safe, hence `null` for "none".
 * `revertGrants` is the grant state from before the promote recorded its
 * answers (spec 012): an upgrade that never started never happened, for
 * grants too.
 */
interface PromoteRevert {
  revertToReleaseId: string;
  revertPreviousReleaseId: string | null;
  revertGrants: PromoteGrantRevert;
}

/**
 * Carried in a promote's or rollback's job payload (#711): the release being
 * left and the profile selection it ran with, so the job can find the services
 * the previous release ran through a profile that the new one no longer runs,
 * and a promote that fails before `up` can put the selection back.
 */
interface ReleaseProfileSwitch {
  fromReleaseId: string;
  previousProfiles: string[];
}

/**
 * Set on a promote's deploy job (#672) or a rollback's job (#792) while the
 * operation that created it is still moving the active-release pointer and
 * changing the record; cleared by the final payload. A job that starts with it
 * set was left by a server that stopped part-way through, and is settled by
 * `settleIncompletePointerMove` instead of run. A promote made with
 * `autoStart: false` creates no job, so it writes the same payload as a
 * pointer-move intent record instead (`pointerMoveIntentPath`).
 */
const POINTER_MOVE_INCOMPLETE = 'pointerMoveIncomplete';

/**
 * The grant-history length a restart found when it first read an incomplete
 * pointer-move job (#792), pinned into the job's payload before anything else
 * can change the record. Every entry before it was written while the dead
 * operation held the grant lock, so it is the operation's own; anything after
 * it was an operator's change made while the job waited in the queue, and a
 * settle must not take it for the operation's.
 */
const POINTER_MOVE_HISTORY_MARK = 'pointerMoveHistoryMark';

/** What a crash-interrupted pointer move was: an upgrade (promote) or a rollback. */
type PointerMoveKind = 'upgrade' | 'rollback';

/** The release an incomplete pointer move was moving to, and which kind of move it was. */
function pointerMoveOf(payload: Record<string, unknown>): { kind: PointerMoveKind; releaseId: string } | undefined {
  if (payload.action === 'deploy' && typeof payload.releaseId === 'string')
    return { kind: 'upgrade', releaseId: payload.releaseId };
  if (payload.action === 'rollback' && typeof payload.targetReleaseId === 'string')
    return { kind: 'rollback', releaseId: payload.targetReleaseId };
  return undefined;
}

/** A promote's deploy-job payload: the release it brings up, what a failure before `up` restores, and the profile switch. */
function promoteJobPayload(
  releaseId: string,
  revert: PromoteRevert | undefined,
  profileSwitch: ReleaseProfileSwitch | undefined,
): Record<string, unknown> {
  return { releaseId, action: 'deploy', ...(revert ?? {}), ...(profileSwitch ?? {}) };
}

/**
 * The revert a promote or rollback records before it changes anything: its
 * grant-history mark is where the history stands now, because nothing of its
 * own has been written yet. A settle of an incomplete move recomputes it.
 */
function initialRevert(base: {
  revertToReleaseId: string;
  revertPreviousReleaseId: string | null;
  held: GrantState;
  historyStart: number;
}): PromoteRevert {
  return {
    revertToReleaseId: base.revertToReleaseId,
    revertPreviousReleaseId: base.revertPreviousReleaseId,
    revertGrants: { held: base.held, historyStart: base.historyStart, historyMark: base.historyStart },
  };
}

/** A job payload marked as not yet final (`POINTER_MOVE_INCOMPLETE`). */
function incompletePayload(payload: Record<string, unknown>): Record<string, unknown> {
  return { ...payload, [POINTER_MOVE_INCOMPLETE]: true };
}

/** The {@link ReleaseProfileSwitch} a job payload carries, or undefined. */
function releaseProfileSwitchOf(payload: Record<string, unknown>): ReleaseProfileSwitch | undefined {
  if (typeof payload.fromReleaseId !== 'string' || !Array.isArray(payload.previousProfiles)) return undefined;
  return {
    fromReleaseId: payload.fromReleaseId,
    previousProfiles: (payload.previousProfiles as unknown[]).filter((p): p is string => typeof p === 'string'),
  };
}

/**
 * Put back the selection a promote or rollback replaced (#711) when the
 * pointer goes back to the release it left (`restoredReleaseId`). Returns
 * whether it did; the caller persists.
 */
function restoreSwitchedProfiles(
  deployment: EnhancedDeploymentDetail,
  payload: Record<string, unknown>,
  restoredReleaseId: string,
): boolean {
  const sw = releaseProfileSwitchOf(payload);
  if (!sw || sw.fromReleaseId !== restoredReleaseId) return false;
  if (sw.previousProfiles.length) deployment.selectedProfiles = sw.previousProfiles;
  else delete deployment.selectedProfiles;
  return true;
}

/** Promote a new release built from a finalized draft onto an existing deployment. */
export interface PromoteRequest {
  draftId: string;
  reason?: string;
  options?: { autoStart?: boolean };
  /**
   * Take a pre-upgrade app-data snapshot before switching the release (#284
   * Phase 1). Always taken when the target version declares
   * `upgrade.preUpgradeBackup: "required"`; this opts in otherwise.
   */
  snapshot?: boolean;
  /**
   * Answers to the upgrade's added grants (spec 012, US3): provider refs and
   * elevated ids consented to or declined. Every added grant must be answered.
   */
  grants?: string[];
  declinedGrants?: string[];
  elevatedConsents?: string[];
  declinedElevated?: string[];
  /** Endpoint ids (`mcp[].id`) to consent to, which also enables MCP aggregation (spec 002). */
  mcpConsents?: string[];
  /** Who answered (recorded in the consent history). */
  principal?: string;
  /** Spec 024: confirmation / operator override for an explicit superseded target. */
  allowSuperseded?: boolean;
  allowExploited?: boolean;
}

/** Per-deployment pre-upgrade snapshot record (#284 Phase 1), stored under
 *  `deployments/<id>/snapshots/<snapshotId>/meta.json` alongside `data.tar.gz`. */
interface SnapshotMeta {
  snapshotId: string;
  deploymentId: string;
  /** The release that was active when the snapshot was taken — i.e. the release a
   *  data-aware rollback to it should restore this snapshot for. */
  fromReleaseId: string;
  fromVersion?: string;
  createdAt: string;
  sizeBytes: number;
  /**
   * The outgoing release had no app data to capture, so there is no
   * `data.tar.gz` beside this record (F09/#524).
   *
   * Recorded rather than left implicit because "no snapshot exists" and "the
   * snapshot is legitimately empty" have OPPOSITE correct behaviours at restore
   * time, and the old code could not tell them apart: both looked like an
   * absent directory. A rollback to a release that genuinely held no data has
   * nothing to restore and must proceed; a rollback to a release whose capture
   * never happened must REFUSE, because proceeding leaves the newer release's
   * data in place and reports success. Writing the marker is also what makes
   * `snapshot: true` an honest promise — the operator asked for a snapshot and
   * gets either an archive or a recorded, auditable reason there is none.
   */
  empty?: boolean;
}

/** What an existing release's finalized manifest says about it (#584/#585). */
interface ReleaseFacts {
  version?: string;
  icon?: string;
  upgrade?: AppUpgradeMeta;
}

/** Pre-upgrade snapshots kept per deployment (bounded retention; oldest pruned). */
const SNAPSHOT_RETENTION = 5;

/**
 * Host-level fence for the F06 legacy-grant migration, under the same `config/`
 * tree as `system-settings.json`. Its *existence* is the whole signal — the JSON
 * body is an audit record for a human, never re-read as logic, so a hand-edited
 * or truncated file still fences correctly.
 */
const LEGACY_GRANT_MIGRATION_FILE = 'legacy-apps-data-migration.json';
const LEGACY_GRANT_MIGRATION_ID = 'legacy-apps-data@1';

/**
 * What a migrated pre-existing install is recorded as holding. `apps-data` is
 * the only privilege ADR 0002's `consumes` route ever conferred — `app-registry`
 * (the other capability) publishes a feed into the app's own data root and grants
 * nothing cross-app, so it is not and must not become part of this.
 */
const LEGACY_APPS_DATA_PRIVILEGES: readonly ProviderGrantKind[] = ['apps-data'];

/** What a caller of `resolveUpgradeTarget` has already fetched (#432), so the
 *  resolution reuses it instead of re-reading the deployment and re-fetching the
 *  catalog version list. */
export interface ResolveUpgradeTargetOptions {
  /** The deployment detail the caller just read (`getDeployment`). Its
   *  `latestVersion` is the channel-filtered default target — already resolved
   *  by `enrichUpdateInfo` from the catalog version list — so passing it spares
   *  both a second read and a second version-list fetch. */
  detail?: GetDeploymentResponse;
}

/** What an uninstall may report back beyond success (spec 010: the private-ingress removal message). */
export interface DeleteDeploymentResult {
  warnings?: string[];
}

/** The promote carry-forward source (`getActiveConfig`). Values only, keyed by setting. */
export interface ActiveConfig {
  /** The active release's app env, secrets included — minus each compose-harvested (`autoDetected`)
   *  row the operator never set that is still at the active release's own harvested value, which is
   *  the bundle's, not the operator's, so the new release's own value applies to it (hola#781,
   *  `isUntouchedAutoDetected`). */
  appEnv: Record<string, string>;
  systemOverrides: Record<string, string>;
  /** The last value of each setting the active release does not declare but an earlier release did
   *  (hola#770). Never rendered; `mergeUpgradeAppEnv` uses it only for a key the new release declares. */
  retainedAppEnv: Record<string, string>;
  /** The values left out of `appEnv` and `retainedAppEnv` as a bundle's untouched harvested default
   *  (hola#781), by key. `mergeUpgradeAppEnv` still gives one to a new release that DECLARES the key
   *  in its manifest rather than harvesting it again: a running value is not swapped for a freshly
   *  generated secret, nor left empty for a now-required key. Absent when there are none. */
  harvestedAppEnv?: Record<string, string>;
  /** The keys of `appEnv` and `retainedAppEnv` whose rows the operator set (`AppEnvVar.operatorSet`,
   *  hola#781), so the upgrade keeps the mark on the values it carries. Keys only, never values.
   *  Absent when there are none. */
  operatorSet?: string[];
}

/** What `listDeploymentNames` reports per deployment (#895). */
export interface DeploymentNameEntry {
  id: string;
  name: string;
  app: string;
  status: DeploymentListItem['status'];
}

export interface DeploymentService extends HealthCheckable {
  /**
   * Rehydrate persisted state now rather than on the first request. Startup calls
   * it so derived artifacts (the Traefik dynamic config) are rebuilt by the
   * release that is actually running — otherwise an upgrade's routing changes
   * stay unapplied until something happens to touch the API.
   */
  warmUp(): Promise<void>;

  // Deployment lifecycle
  createFromDraft(request: CreateDeploymentFromDraftRequest): Promise<CreateDeploymentFromDraftResponse>;
  /** Stage a new release from a finalized draft onto an existing deployment and activate it. */
  promote(deploymentId: string, request: PromoteRequest): Promise<CreateDeploymentFromDraftResponse>;
  /** Grant declared-but-not-held provider roles / elevated permissions (spec 012, FR-034); re-applies a running deployment. */
  addGrants(
    deploymentId: string,
    request: AddDeploymentGrantsRequest,
    principal?: string,
  ): Promise<DeploymentGrantChangeResponse>;
  /** Revoke one held grant (spec 012, FR-034); re-applies a running deployment. */
  revokeGrant(deploymentId: string, grantId: string, principal?: string): Promise<DeploymentGrantChangeResponse>;
  /**
   * Disable MCP aggregation for a deployment (spec 002): revoke `mcp:*`, which clears
   * `mcpEnabled` and every endpoint consent (one `revoked` entry each). `GRANT_NOT_HELD`
   * when MCP is not enabled. Records only; the detach is a scheduled reconcile pass.
   */
  disableMcp(deploymentId: string, principal?: string): Promise<DeploymentGrantChangeResponse>;
  /**
   * What the MCP gateway should serve now (spec 002, slice 03): one entry per consented endpoint,
   * with its address read fresh and, for bearer, its credential prepared. Optional: the mock
   * deployment service has none.
   */
  mcpDesiredTargets?(
    options?: import('./mcp/desired').McpDesiredOptions,
  ): Promise<import('./mcp/desired').McpDesiredTargets>;
  /** Slice 05: run one whole platform reconcile now (the operator switch changed, or an operator asked); never throws. */
  requestMcpReconcile?(): Promise<void>;
  /** Slice 05: every declared MCP endpoint of every deployment with its participation (names, ids and states only). Optional: the mock service has none. */
  mcpEndpointRows?(): Promise<import('./mcp/status').McpEndpointRow[]>;
  /** The active release's carry-forward config (app env incl. secrets + system overrides), for an upgrade,
   *  plus `retainedAppEnv`: the last value of each setting the active release does not declare but an
   *  earlier release did (hola#770), which `mergeUpgradeAppEnv` gives back to a release declaring it again. */
  getActiveConfig(deploymentId: string): Promise<ActiveConfig>;
  /** The active release's full config (typed appEnv rows, spec intact, + system
   *  overrides), for the DeploymentDetail Configuration tab. */
  getConfig(deploymentId: string): Promise<GetDeploymentConfigResponse>;
  /** The catalog source this deployment was installed from (defaults to `hola`).
   *  Not surfaced on the public DeploymentDetail; the promote/upgrade flow needs
   *  it to rebuild the draft from the same source the app came from (#340). */
  getDeploymentSource(deploymentId: string): Promise<string>;
  /** The stored registry credential the active release pulls its runtime image
   *  with, if the install named one. The promote/upgrade flow carries it onto
   *  the draft it rebuilds, as it does the source — otherwise the new release
   *  would finalize with no credential and fail at `compose pull`. */
  getDeploymentCredentialRef(deploymentId: string): Promise<string | undefined>;
  /**
   * Resolve the upgrade target version + the deployment's channel (#428).
   * Default target (`requested` omitted) is the channel-filtered
   * `latestVersion` (the same cheap #284 signal every list/detail row
   * carries). `version` is `undefined` when there is nothing to promote to —
   * the promote route keeps owning the `NO_TARGET_VERSION` 400. An explicit
   * `requested` version is validated for channel eligibility when the catalog
   * can identify its channel, throwing `ValidationError` code
   * `VERSION_NOT_ON_CHANNEL` with a hint to change the deployment's channel
   * first; an unrecognized version passes through unchanged so the existing
   * `VERSION_NOT_FOUND` path (draft creation) still reports it.
   *
   * A caller that has already read the deployment passes it as `options.detail`
   * (#432) so the resolution costs no second read and no second catalog
   * version-list fetch.
   */
  resolveUpgradeTarget(
    deploymentId: string,
    requested?: string,
    options?: ResolveUpgradeTargetOptions,
  ): Promise<{ version?: string; channel: string }>;

  // Deployment management
  listDeployments(request: GetDeploymentsRequest): Promise<GetDeploymentsResponse>;
  /**
   * Every deployment's id, name, app and recorded status (#895), for callers
   * that only label or count deployments (`/api/summary`, `/api/jobs`). Unlike
   * `listDeployments` it runs no update-info enrichment, attaches no
   * signatures, and is not paginated.
   */
  listDeploymentNames(): Promise<DeploymentNameEntry[]>;
  getDeployment(deploymentId: string): Promise<GetDeploymentResponse>;
  /** The active release's supply-chain record (spec 023), for SBOM downloads. */
  getSupplyChainRecord(deploymentId: string): Promise<BundleSupplyChainRecord | undefined>;
  /** The detail read with the containers' real state folded in (hola#789); falls back to `getDeployment`. */
  getObservedDeployment?(deploymentId: string): Promise<GetDeploymentResponse>;
  /** On-demand richer update check for one deployment (#299): the cheap #284
   *  signal plus, when an update is available, the target's `upgrade` metadata
   *  (breaking / pre-upgrade backup / notes) and a `checkUpgradePath` verdict —
   *  the expensive part (a target-bundle pull) the list deliberately skips. */
  getUpdateCheck(deploymentId: string): Promise<GetDeploymentUpdateCheckResponse>;
  /** The active release's manifest-declared push targets (#409), each resolved to
   *  an absolute host path and proven to sit inside this deployment's data root.
   *  A target whose declared path escapes containment is omitted, not an error. */
  getPushTargets(deploymentId: string): Promise<GetDeploymentPushTargetsResponse>;
  /** Run a push target's manifest-declared postHook in the app's own containers
   *  (#409), after the CLI has landed the bytes. A target with no hook is a
   *  no-op success; a hook that fails reports `ok: false` rather than throwing —
   *  the data is already on disk. */
  runPushHook(deploymentId: string, targetId: string): Promise<PostDeploymentPushHookResponse>;
  // ---- Brokered-contract calls (#501) -------------------------------------
  //
  // Every one of them starts with `callerDeploymentId`: the deployment the
  // presented `hct_*` contract token was minted for.
  //
  // It is an explicit argument, not something the service reaches for, because
  // the service layer has no request scope and must not acquire one — the route
  // handler reads it off the authenticated principal and passes it in. Each
  // method then verifies THAT deployment is a consented provider of THAT
  // contract and acts as it. Nothing here re-derives "the provider" by scanning
  // the host: a singleton lookup agrees with the calling token only while there
  // is exactly one provider, and the legacy `providerConflict` state (two
  // installs both declaring the role, predating `assertProviderAllowed`) is
  // precisely where it stops agreeing — B's token would reach A's queue.
  //
  // A caller that is not a consented provider of the contract is refused with
  // `FORBIDDEN` / `NOT_CONTRACT_PROVIDER`: the credential is real and already
  // capability-gated by the middleware, so this is "you are not the provider
  // you are claiming to be", not "you lack a capability".
  /** Capability contract broker (ADR 0004 §6, #298): a backup provider announces
   *  its run so every accepting app's `preHook` (e.g. `pg_dump`) executes before
   *  the provider reads the files, and its `postHook` after. Enqueued as a job —
   *  see ContractBackupPrepareResponse for why. */
  prepareContractBackup(callerDeploymentId: string): Promise<ContractBackupPrepareResponse>;
  finalizeContractBackup(callerDeploymentId: string): Promise<ContractBackupFinalizeResponse>;
  /** Verify `callerDeploymentId` is a consented provider of `contractRef` and
   *  nothing more — for a broker route with no state of its own to act on (the
   *  prepare-job status poll), which still must not answer a caller that isn't
   *  the provider. Throws `FORBIDDEN` / `NOT_CONTRACT_PROVIDER` otherwise. */
  assertContractProvider(callerDeploymentId: string, contractRef: string): Promise<void>;
  /**
   * restore@1's request queue, the provider's four broker calls (spec 008,
   * contracts/api.md), each performed AS `callerDeploymentId`.
   */
  publishRestoreIndex(callerDeploymentId: string, entries: RestoreIndexEntry[]): Promise<{ ok: true; count: number }>;
  /** Every `pending` request addressed to the calling provider; `reindex:
   *  true` when the server holds no index for it at all (FR-034). */
  pollRestoreRequests(callerDeploymentId: string): Promise<{ requests: RestoreRequestForProvider[]; reindex: boolean }>;
  /** Exactly-once claim (FR-028). Throws on not-found/already-claimed/expired —
   *  and on a request addressed to a DIFFERENT provider, which is reported as
   *  not-found (a provider has no business learning another's queue exists). */
  claimRestoreRequest(callerDeploymentId: string, requestId: string): Promise<{ ok: true }>;
  /** Provider-reported outcome (FR-029). Throws on not-found/not-claimed/expired,
   *  with the same cross-provider rule as `claimRestoreRequest`. */
  completeRestoreRequest(
    callerDeploymentId: string,
    requestId: string,
    outcome: 'completed' | 'failed',
    reason?: string,
  ): Promise<{ ok: true }>;
  /** Who fills which side of every capability contract, across all installs
   *  (ADR 0004 Phase 4) — the platform-wide answer to "is a backup provider
   *  installed, and which apps does it cover?". */
  getContracts(): Promise<GetContractsResponse>;
  updateDeployment(deploymentId: string, request: PatchDeploymentRequest): Promise<PatchDeploymentResponse>;
  /**
   * Uninstall. Refuses (409 `DEPLOYMENT_BUSY`) while lifecycle work is in
   * flight, and refuses (409 `TEARDOWN_FAILED`) when the containers cannot be
   * confirmed stopped — removing the data root out from under a live database
   * is the F09 failure this closes.
   *
   * `force` is the deliberate, separate escape hatch for a genuinely wedged
   * container: it cancels queued work, does NOT wait for the lifecycle lock (a
   * stuck job would hold it forever, which is the situation force exists for),
   * and removes storage and data regardless of what `docker compose down` said.
   * It can orphan containers. Never a default, never a retry.
   */
  deleteDeployment(deploymentId: string, options?: { force?: boolean }): Promise<void | DeleteDeploymentResult>;

  // Optional Compose profiles of an installed app (#702)
  /** The profiles the active release declares, and the ones this install runs. */
  getProfiles(deploymentId: string): Promise<GetDeploymentProfilesResponse>;
  /**
   * Replace the selection (`body` is `SetDeploymentProfilesRequest`). Unknown
   * keys are refused (400 `UNKNOWN_PROFILE`); an unchanged set does nothing,
   * except on an app in `error`, where it re-runs the job (the retry of a
   * failed change); otherwise the selection is persisted and, unless the app is stopped, a job
   * stops and removes the services only the disabled profiles ran (their data
   * stays) and runs `compose up` with the new set. 409 `DEPLOYMENT_BUSY` while
   * other work is in flight.
   */
  setProfiles(deploymentId: string, body: unknown): Promise<SetDeploymentProfilesResponse>;

  // Opt-in private Tailscale ingress (spec 010)
  getTailscaleIngress(deploymentId: string, options?: { refresh?: boolean }): Promise<GetTailscaleIngressResponse>;
  setTailscaleIngress(deploymentId: string, body: unknown): Promise<SetTailscaleIngressResponse>;
  disableTailscaleIngress(deploymentId: string): Promise<DisableTailscaleIngressResponse>;

  // Deployment actions
  executeAction(deploymentId: string, request: PostDeploymentActionRequest): Promise<PostDeploymentActionResponse>;
  rollback(deploymentId: string, request: RollbackRequest): Promise<RollbackResponse>;

  // History and releases
  getDeploymentHistory(
    deploymentId: string,
    options?: { page?: number; limit?: number },
  ): Promise<GetDeploymentHistoryResponse>;
  getReleases(deploymentId: string): Promise<Release[]>;
  getRelease(deploymentId: string, releaseId: string): Promise<Release>;

  // Container logs (the app's real stdout, distinct from lifecycle/job logs)
  /** Recent container logs for the deployment's compose project (snapshot). */
  getDeploymentLogs(deploymentId: string, options?: { tail?: number }): Promise<GetLogsResponse>;
  /** Live container log stream; returns a stop handle. No-op when unsupported. */
  streamDeploymentLogs(deploymentId: string, callback: (entry: LogEntry) => void): Promise<{ stop: () => void }>;

  // Internal management
  getDirectoryLayout(deploymentId: string): Promise<DeploymentDirectoryLayout>;
  updateLifecycleState(deploymentId: string, state: DeploymentLifecycleState): Promise<void>;

  // Restore-on-install (spec 007)
  /** The raw candidate-source state for ONE deployment id (identity record +
   *  hasData + carriesEnv), NOT filtered by eligibility — the resolve step
   *  both draft creation (`draft.ts`) and the deploy job's job-time
   *  re-resolution (FR-013a) need. `undefined` when the id names no
   *  deployment at all. */
  getRestoreSource(deploymentId: string): Promise<CandidateSource | undefined>;
  /** Every ELIGIBLE restore source for `appId` on this host (data-model.md
   *  §2), excluding `excludeDeploymentId` — used by the candidates route. */
  listRestoreSources(appId: string, excludeDeploymentId?: string): Promise<CandidateSource[]>;

  // restore@1 provider half (spec 008)
  /** Every provider-origin candidate for `appId` from the currently consented
   *  `restore@1` provider's published index, already resolved into candidate
   *  shape (data-model.md §6b) — empty when no provider is installed, or one
   *  is installed without the role/consent (FR-047). Used by the candidates route.
   *  `appEnv` is the target version's declared environment — required, not
   *  defaulted, because it is what names the secrets a provider restore
   *  re-mints (#503) and an omitted one silently withholds them. */
  listProviderRestoreSources(
    appId: string,
    targetVersion: string | undefined,
    meta: AppUpgradeMeta | undefined,
    appEnv: AppEnvVar[],
  ): Promise<RestoreCandidate[]>;
  /** Resolve a provider-origin candidate id's index entry + whether its
   *  publisher is STILL the consented `restore@1` provider right now
   *  (data-model.md §6d) — re-read fresh at draft creation, `createFromDraft`
   *  re-validation, and job-time re-resolution, because both may have
   *  changed since. `entry` is `undefined` when the index no longer names it.
   *  `queriedAppId` is the app being installed: supplying it also refuses the
   *  circular case where the provider would be restoring itself (FR-064). */
  getProviderRestoreSource(
    providerDeploymentId: string,
    captureId: string,
    queriedAppId?: string,
  ): Promise<{ entry: RestoreIndexEntry | undefined; providerStillConsented: boolean }>;
  /** The single-instance guard's verdict for an intended install, without
   *  creating anything (spec 015, hola#453): `assertInstanceAllowed` with the
   *  draft's channel facts, so draft preflight and `createFromDraft` cannot
   *  disagree. Never throws the guard's conflict — it is returned. */
  checkInstance(
    appId: string,
    multiInstance: boolean | undefined,
    allowMultiple: boolean | undefined,
    channel: string,
    channelPublished: boolean | undefined,
  ): Promise<InstanceCheckVerdict>;
}

// ---------------------------------------------------------------------------
// Shared pure helpers (no I/O) used by both the real and mock services.
// ---------------------------------------------------------------------------

/** Project a stored deployment record onto the list-item shape. */
/**
 * The address the dashboard's "Open" and the app-registry feed publish (#596).
 * The stored `url` is the Traefik hostname; while private ingress is enabled
 * `tailscale-only` that name serves nothing, so publish the tailnet address if
 * its name has been observed, and otherwise NO url rather than a dead one.
 * Every other deployment is exactly `d.url`.
 */
function publishedUrl(d: EnhancedDeploymentDetail): string | undefined {
  if (hasTraefikRoute(d.tailscaleIngress)) return d.url;
  return tailnetUrlFor(d.tailscaleIngress);
}

function toListItem(d: EnhancedDeploymentDetail): DeploymentListItem {
  return {
    id: d.id,
    name: d.name,
    app: d.app,
    icon: d.icon,
    status: d.status,
    uptime: d.uptime,
    version: d.version,
    resources: d.resources,
    ports: d.ports,
    lastUpdated: d.lastUpdated,
    url: publishedUrl(d),
    ...(d.waitingOn ? { waitingOn: d.waitingOn } : {}),
    // Release channel this deployment follows (#428); a record written before
    // this feature carries no `channel` and reads as `stable` (no migration).
    channel: d.channel ?? STABLE_CHANNEL,
    // Whether this app's manifest declares itself multi-instance (spec 005);
    // absent (never `false`) means single-instance.
    ...(d.multiInstance ? { multiInstance: true } : {}),
  };
}

/** Project a stored deployment record onto the detail-response shape. */
function toDetailResponse(d: EnhancedDeploymentDetail): GetDeploymentResponse {
  return {
    id: d.id,
    name: d.name,
    app: d.app,
    icon: d.icon,
    status: d.status,
    uptime: d.uptime,
    version: d.version,
    url: publishedUrl(d),
    resources: d.resources,
    ports: d.ports,
    lastUpdated: d.lastUpdated,
    ...(d.waitingOn ? { waitingOn: d.waitingOn } : {}),
    // Release channel (#428); see toListItem.
    channel: d.channel ?? STABLE_CHANNEL,
    ...(d.instanceReason ? { instanceReason: d.instanceReason } : {}),
    // Whether this app's manifest declares itself multi-instance (spec 005);
    // absent (never `false`) means single-instance. See toListItem.
    ...(d.multiInstance ? { multiInstance: true } : {}),
    // Restore-on-install (spec 007, contracts/api.md §4): three additive
    // fields, all optional so a pre-spec-007 record reads them as `undefined`.
    ...(d.lineageId ? { lineageId: d.lineageId } : {}),
    ...(d.restoreFrom ? { restoreFrom: d.restoreFrom } : {}),
    ...(d.restoredAt ? { restoredAt: d.restoredAt } : {}),
    // Append-only grant consent history (spec 012, FR-035).
    ...(d.grantHistory?.length ? { grantHistory: d.grantHistory } : {}),
    // MCP aggregation consent (spec 002): names, numbers and ids only.
    ...(d.mcpEnabled ? { mcpEnabled: true as const } : {}),
    ...(d.mcpConsents?.length ? { mcpConsents: d.mcpConsents } : {}),
    // Private Tailscale ingress (spec 010): summary only, no exec on a detail read.
    ...(d.tailscaleIngress
      ? {
          tailscaleIngress: {
            enabled: d.tailscaleIngress.enabled,
            serviceName: d.tailscaleIngress.serviceName,
            exposure: tailscaleExposureOf(d.tailscaleIngress),
          },
        }
      : {}),
  };
}

/**
 * Status/`q` filter step, shared by both the default and `prerelease` list
 * paths (spec 005, US5) — split out of `filterAndPaginateDeployments` so the
 * prerelease branch can enrich the FULL filtered set before paginating it
 * (research.md R7), while the default path still paginates first (unchanged).
 */
function filterDeployments(
  all: EnhancedDeploymentDetail[],
  request: GetDeploymentsRequest,
): EnhancedDeploymentDetail[] {
  let filtered = all;

  if (request.status && request.status !== 'all') {
    filtered = filtered.filter((d) => d.status === request.status);
  }

  if (request.q) {
    const query = request.q.toLowerCase();
    filtered = filtered.filter((d) => d.name.toLowerCase().includes(query) || d.app.toLowerCase().includes(query));
  }

  return filtered;
}

/** Paginate already-projected list items into a page response. */
function paginateListItems(items: DeploymentListItem[], request: GetDeploymentsRequest): GetDeploymentsResponse {
  const page = request.page || 1;
  const limit = request.limit || 12;
  const startIndex = (page - 1) * limit;
  return { items: items.slice(startIndex, startIndex + limit), page, limit, total: items.length };
}

/**
 * Filter + paginate stored deployments into a list response (default path,
 * no `prerelease` filter): unchanged from before the split — paginate the raw
 * records first, then project only the current page's items.
 */
function filterAndPaginateDeployments(
  all: EnhancedDeploymentDetail[],
  request: GetDeploymentsRequest,
): GetDeploymentsResponse {
  const filtered = filterDeployments(all, request);
  const page = request.page || 1;
  const limit = request.limit || 12;
  const startIndex = (page - 1) * limit;
  const items = filtered.slice(startIndex, startIndex + limit).map(toListItem);

  return { items, page, limit, total: filtered.length };
}

/**
 * Whether a list item counts as "pre-release" for the `prerelease` filter
 * (spec 005, US5, data-model.md "Deployments list request"): the followed
 * channel is non-stable, OR the running build's catalog channel is known and
 * non-stable. Generic — no per-app logic, just channel comparison.
 */
function isPrereleaseItem(item: DeploymentListItem): boolean {
  const channel = item.channel ?? STABLE_CHANNEL;
  return channel !== STABLE_CHANNEL || (!!item.versionChannel && item.versionChannel !== STABLE_CHANNEL);
}

/** Paginate deployment jobs into a history response. */
function paginateHistory(jobs: Job[], options?: { page?: number; limit?: number }): GetDeploymentHistoryResponse {
  const page = options?.page || 1;
  const limit = options?.limit || 10;
  const startIndex = (page - 1) * limit;
  const items = jobs.slice(startIndex, startIndex + limit).map((job) => ({
    id: job.id,
    type: job.type,
    status: job.status,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  }));

  return { items, page, limit, total: jobs.length };
}

/**
 * Whether the record reads `stopped` NOW. A call rather than an inline
 * comparison so a re-read after an `await` is not narrowed away by a check
 * made before it: a stop can be accepted in between (#712).
 */
function isStopped(deployment: EnhancedDeploymentDetail): boolean {
  return deployment.status === 'stopped';
}

/** Apply a lifecycle action's effect to the in-memory deployment record. */
function applyActionStatus(deployment: EnhancedDeploymentDetail, action: DeploymentAction): void {
  switch (action) {
    case 'start':
    case 'restart':
      deployment.status = 'installing';
      deployment.lifecycleState = 'releasing';
      break;
    case 'stop':
    case 'delete':
      deployment.status = 'stopped';
      deployment.lifecycleState = 'stopped';
      break;
  }
  deployment.lastUpdated = new Date().toISOString();
}

/**
 * Render a value for a Compose `.env` line (`KEY=VALUE`). Double-quote and escape
 * so spaces, `#`, and `$` are preserved literally rather than treated as a comment
 * or interpolation; collapse newlines (these are single-line values — passwords,
 * URLs, ids, client secrets). Compose strips the surrounding quotes when loading.
 */
function dotenvValue(v: string): string {
  const s = v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/\r?\n/g, ' ');
  return `"${s}"`;
}

/**
 * Whether `value` is nothing but a Compose interpolation of `key` itself —
 * `${KEY}`, `${KEY:-default}` or `${KEY-default}`.
 *
 * A draft seeds `appEnv` from the bundle's compose `environment` block, so an
 * app that declares its own fallback (`OIDC_AUTH_ENABLED: "${OIDC_AUTH_ENABLED:-false}"`)
 * hands us that template TEXT as the value. Writing it to `runtime/.env` is
 * always wrong, and `dotenvValue` makes it worse by escaping the `$` so Compose
 * cannot even try: Compose interpolates the compose file, looks the key up in
 * `.env`, finds the literal `${OIDC_AUTH_ENABLED:-false}`, and puts THAT in the
 * container. mealie then crash-loops parsing it as a boolean (#506).
 *
 * Omitting the key instead lets Compose fall through to the default the app
 * author declared in its own compose file, which is the value they intended.
 *
 * Deliberately narrow — a SELF-reference and the whole value. `dotenvValue`
 * escapes `$` on purpose so a password containing `${` survives intact, and a
 * value merely *containing* a token (`${OIDC_ISSUER_URL}.well-known/...`) is
 * keyed to a DIFFERENT variable, which Compose resolves correctly from the
 * compose file. Only the self-referential bare token is unconditionally broken,
 * and it can only have come from harvesting the compose file in the first place.
 *
 * Why this hid for so long: under `HOLA_AUTH_MODE=authentik` the provisioner's
 * `injectedEnv` spreads AFTER `appEnv` and overwrites every one of these keys
 * with a real value. Only a `mode=none` host — where nothing overwrites them —
 * ever sees the literal reach a container.
 */
function isSelfReferentialInterpolation(key: string, value: string): boolean {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\$\\{${escaped}(?::?-[^}]*)?\\}$`).test(value.trim());
}

/** Map a deployment action to the job type that performs it. */
function mapActionToJobType(action: DeploymentAction): Job['type'] {
  switch (action) {
    case 'start':
    case 'restart':
    case 'rollback':
      return 'start';
    case 'stop':
      return 'stop';
    case 'delete':
      return 'backup'; // Create backup before delete
    default:
      return 'start';
  }
}

// ---------------------------------------------------------------------------
// Shared in-memory base implementation.
// ---------------------------------------------------------------------------

/**
 * In-memory deployment service shared by the real and mock implementations.
 *
 * Subclasses provide persistence hooks (no-ops by default) and a health check.
 * All authoritative state lives in the `deployments` and `releases` maps so that
 * every route reads and writes the same source of truth.
 */
/**
 * Refuse an upgrade whose grant answers do not match its delta (spec 012, US3):
 * an answer naming a grant the upgrade does not add, or an added grant left
 * unanswered. `changedSinceRequest`: the delta was recomputed under the grant
 * lock (#669) after the record changed under the request, which the message says.
 */
/** Answering an MCP endpoint on a promote enables MCP for the deployment, so the delta is computed as if it were. */
function heldForPromote(deployment: EnhancedDeploymentDetail, request: PromoteRequest): EnhancedDeploymentDetail {
  return (request.mcpConsents?.length ?? 0) > 0 && !deployment.mcpEnabled
    ? { ...deployment, mcpEnabled: true }
    : deployment;
}

function assertUpgradeAnswered(
  deploymentId: string,
  delta: GrantDelta,
  request: PromoteRequest,
  opts: { changedSinceRequest?: boolean } = {},
): void {
  const changed = opts.changedSinceRequest
    ? ` The deployment's grants changed while this upgrade was being prepared; review them and answer again.`
    : '';
  const unknown = unknownAnswers(delta, request);
  if (unknown.length > 0) {
    throw new ValidationError(
      `This upgrade does not add ${unknown.join(', ')}; an answer can only address a grant the upgrade adds.${changed}`,
      {
        code: 'GRANT_ANSWER_UNKNOWN',
        grants: unknown,
        delta,
      },
    );
  }
  const unanswered = unansweredAdded(delta, request);
  if (unanswered.length > 0) {
    throw new ConflictError(
      `Upgrading ${deploymentId} adds privileges that need an answer: ${unanswered.map((g) => g.id).join(', ')}. ` +
        `Consent or decline each one (wizard, or --grant/--decline-grant/--accept-elevated/--decline-elevated on the CLI).${changed}`,
      { code: 'GRANT_CONSENT_REQUIRED', delta, unanswered },
    );
  }
}

abstract class InMemoryDeploymentService implements DeploymentService {
  protected logger = getLogger().child({ service: 'DeploymentService' });
  protected deployments = new Map<string, EnhancedDeploymentDetail>();
  protected releases = new Map<string, Release>();
  /** One-time rehydration guard so persisted state loads at most once. */
  private loadPromise: Promise<void> | null = null;

  /**
   * The capability-contract table grant kinds resolve against (#496): the shipped
   * `CONTRACTS` in production. A field rather than a direct module reference so a
   * test can simulate a maintainer widening a shipped contract's `providerGrant`
   * without mutating a module-level constant shared by every other suite in the
   * process. Never reassigned outside tests.
   */
  contractTable: readonly ContractDefinition[] = CONTRACTS;

  /**
   * Serializes every change to a deployment's grants (#669): `addGrants`,
   * `revokeGrant`, and the part of `promote` that computes the upgrade's grant
   * delta, moves the pointer and records the answers. Without it a revoke that
   * landed between a promote's delta and its record was overwritten — the
   * stale delta re-granted the revoked grant as `carried`.
   *
   * Separate from the lifecycle lock on purpose: that one is held by a running
   * job for as long as a pull or an `up` takes, and an operator's revoke must
   * not wait behind it. Lock order is lifecycle, then grants (`promote`); a
   * grant change never takes the lifecycle lock (it only enqueues a restart),
   * so the two cannot deadlock.
   */
  private readonly grantLocks = new DeploymentLocks();

  constructor(protected jobService: JobService) {}

  /** MCP provider switch and participation (spec 002); absent in a graph that wires none. */
  protected mcpService?: McpAggregationService;
  /** The MCP gateway/access composition point; slice 03 drives it from the lifecycle. */
  protected mcpRuntime?: McpRuntime;

  /** One closed event into the MCP control audit log; never throws into the change that caused it. */
  protected async auditMcp(event: import('./mcp/types').McpAuditInput): Promise<void> {
    await this.mcpRuntime?.audit.append(event).catch(() => false);
  }

  /**
   * Ask for one reconcile pass over a deployment after an MCP change. The
   * request never waits for it and never touches Docker (constitution III);
   * the periodic pass is the backstop. Base: nothing to attach to.
   */
  protected scheduleMcpReconcile(deploymentId: string): void {
    void deploymentId;
  }

  /** Every target id held on this host, with the pair it was derived from (D02-11). */
  private takenMcpTargets(): TakenMcpTarget[] {
    const out: TakenMcpTarget[] = [];
    for (const d of this.deployments.values()) {
      for (const c of d.mcpConsents ?? [])
        out.push({ targetId: c.targetId, deploymentId: d.id, endpointId: c.endpointId });
    }
    return out;
  }

  /**
   * The target id for one consented endpoint. With the ledger (slice 03, D03-8) it is minted
   * there: held ids are kept, a changed service re-mints, a retired id is never reissued, and an
   * unreadable ledger refuses (`MCP_TARGET_LEDGER_UNAVAILABLE`). Without it, the slice 02 rule:
   * a prior id is reused, else a host-unique one is derived.
   */
  private allocateMcpTarget(
    deploymentId: string,
    endpointId: string,
    service: string,
    priorTargetId: string | undefined,
    extraTaken: readonly TakenMcpTarget[] = [],
  ): string {
    const ledger = this.mcpRuntime?.targetLedger;
    if (!ledger)
      return priorTargetId ?? mcpTargetId(deploymentId, endpointId, [...this.takenMcpTargets(), ...extraTaken]);
    if (!ledger.available) {
      throw new ValidationError('The MCP target ledger cannot be read, so new MCP consents are refused until it can.', {
        code: 'MCP_TARGET_LEDGER_UNAVAILABLE',
      });
    }
    ledger.seed(this.ledgerConsents());
    return ledger.mint(deploymentId, endpointId, service, [...this.takenMcpTargets(), ...extraTaken]);
  }

  /** Every consent on this host in the ledger's shape. */
  protected ledgerConsents(): { targetId: string; deploymentId: string; endpointId: string; service: string }[] {
    const out: { targetId: string; deploymentId: string; endpointId: string; service: string }[] = [];
    for (const d of this.deployments.values()) {
      for (const c of d.mcpConsents ?? [])
        out.push({ targetId: c.targetId, deploymentId: d.id, endpointId: c.endpointId, service: c.snapshot.service });
    }
    return out;
  }

  /**
   * Refuse an MCP consent request before anything is staged or persisted.
   * `MCP_LEGACY_ISOLATION` when the host runs `legacy` isolation (no per-app
   * network to isolate a channel on); `GRANT_NOT_DECLARED` for an id the
   * release does not declare (or declares without accepting `mcp@1`);
   * `MCP_ENDPOINT_INVALID` for one finalize resolved `invalid`.
   */
  private assertMcpConsentable(
    app: string,
    declaration: {
      accepts?: string[];
      mcp?: unknown;
      mcpResolution?: Record<string, import('@hola/shared').McpEndpointResolution>;
    },
    ids: readonly string[],
  ): void {
    if (ids.length === 0) return;
    if (this.networkIsolationMode() === 'legacy') {
      throw new ValidationError(
        `MCP aggregation needs per-app network isolation, and this host runs HOLA_APP_NETWORK_ISOLATION=legacy. Switch to enforce to consent to MCP endpoints.`,
        { code: 'MCP_LEGACY_ISOLATION' },
      );
    }
    const declared = new Set(
      declaredMcpEndpoints({ accepts: declaration.accepts, mcp: declaration.mcp }).map((e) => e.id),
    );
    const undeclared = ids.filter((id) => !declared.has(id));
    if (undeclared.length > 0) {
      throw new ValidationError(
        `'${app}' does not declare MCP endpoint ${undeclared.map((i) => `'${i}'`).join(', ')}; consent can only answer what the manifest asks for.`,
        { code: 'GRANT_NOT_DECLARED', grants: undeclared.map(mcpGrantId) },
      );
    }
    this.assertMcpAnswersValid(app, declaration, ids);
  }

  /**
   * `MCP_ENDPOINT_UNUSED` for an answered id whose optional bound setting is empty (#767), and
   * `MCP_ENDPOINT_INVALID` for any other declared id that does not resolve `ok`.
   */
  private assertMcpAnswersValid(
    app: string,
    declaration: Pick<TargetDeclaration, 'accepts' | 'mcp' | 'mcpResolution'>,
    ids: readonly string[],
  ): void {
    if (ids.length === 0) return;
    const declared = new Set(
      declaredMcpEndpoints({ accepts: declaration.accepts, mcp: declaration.mcp }).map((e) => e.id),
    );
    const consentable = new Set(consentableMcpEndpoints(declaration).map((c) => c.endpoint.id));
    const refused = [...new Set(ids)].filter((id) => declared.has(id) && !consentable.has(id));
    const unusedSettings = new Map<string, string>();
    for (const id of refused) {
      const r = declaration.mcpResolution?.[id];
      if (r?.status === 'unused') unusedSettings.set(id, r.setting);
    }
    const invalid = refused.filter((id) => !unusedSettings.has(id));
    if (invalid.length > 0) {
      throw new ValidationError(
        `MCP endpoint ${invalid.map((i) => `'${i}'`).join(', ')} of '${app}' cannot be consented to: it does not resolve against the release's compose. Fix the bundle or read its resolution on the draft.`,
        { code: 'MCP_ENDPOINT_INVALID', endpoints: invalid },
      );
    }
    if (unusedSettings.size > 0) {
      const unused = [...unusedSettings.keys()];
      throw new ValidationError(
        `MCP endpoint ${unused.map((i) => `'${i}'`).join(', ')} of '${app}' is not in use: its setting ${[...new Set(unusedSettings.values())].join(', ')} is empty. Set a value first, then consent.`,
        { code: 'MCP_ENDPOINT_UNUSED', endpoints: unused },
      );
    }
  }

  /** The consent records for `ids` against one declaration: new consents get a host-unique, persisted target id. */
  private buildMcpConsents(
    deploymentId: string,
    declaration: {
      accepts?: string[];
      mcp?: unknown;
      mcpResolution?: Record<string, import('@hola/shared').McpEndpointResolution>;
    },
    ids: readonly string[],
    prior: readonly import('@hola/shared').McpEndpointConsent[],
    meta: { at: string; by?: string; releaseId: string },
  ): import('@hola/shared').McpEndpointConsent[] {
    const consentable = new Map(consentableMcpEndpoints(declaration).map((c) => [c.endpoint.id, c]));
    const out: import('@hola/shared').McpEndpointConsent[] = [];
    for (const id of ids) {
      const c = consentable.get(id);
      if (!c) continue;
      const before = prior.find((p) => p.endpointId === id);
      const targetId = this.allocateMcpTarget(
        deploymentId,
        id,
        c.snapshot.service,
        before?.targetId,
        out.map((o) => ({ targetId: o.targetId, deploymentId, endpointId: o.endpointId })),
      );
      out.push({
        endpointId: id,
        releaseId: meta.releaseId,
        targetId,
        snapshot: c.snapshot,
        consentedAt: meta.at,
        ...(meta.by ? { consentedBy: meta.by } : {}),
      });
    }
    return out;
  }

  abstract healthCheck(): Promise<ServiceHealth>;
  abstract getActiveConfig(deploymentId: string): Promise<ActiveConfig>;
  abstract getConfig(deploymentId: string): Promise<GetDeploymentConfigResponse>;

  // --- persistence hooks (no-ops here; overridden by the real service) ---
  protected async ensureLayout(deploymentId: string): Promise<void> {
    void deploymentId;
  }
  /** `quiet` writes without the `deployment_update` event (see the real override). */
  protected async persistDeployment(
    deployment: EnhancedDeploymentDetail,
    options: { quiet?: boolean } = {},
  ): Promise<void> {
    void deployment;
    void options;
  }
  protected async persistRelease(release: Release): Promise<void> {
    void release;
  }
  protected async removeStorage(deploymentId: string): Promise<void> {
    void deploymentId;
  }
  /**
   * Remove a deployment's host bind-mount data root (`<HOLA_APPS_BIND_ROOT>/<id>`
   * — the app's persistent Postgres/media data). Distinct from {@link removeStorage},
   * which only covers the internal `/data/deployments/<id>` tree. Base is a no-op
   * (mock/in-memory has no host data); the real service overrides it. Called on
   * delete so uninstall doesn't accumulate orphaned data dirs (#341).
   */
  protected async removeAppData(deploymentId: string): Promise<void> {
    void deploymentId;
  }
  /**
   * Tear down a deployment's running containers (`docker compose down`).
   * Base is a no-op; the real service overrides it. Called synchronously during
   * delete BEFORE {@link removeStorage} so the compose file still exists on disk.
   *
   * It THROWS when the stop cannot be confirmed (F09). It used to log the
   * failure and let deletion proceed to remove storage and the data root — an
   * acknowledged, written-down decision to delete a live database's files out
   * from under it. `force` restores the old tolerance, as an explicit operator
   * choice rather than the default.
   *
   * It must still never re-persist the deployment, so it leaves no `error`
   * tombstone for a record being removed.
   */
  protected async teardownContainers(deploymentId: string, options?: { force?: boolean }): Promise<void> {
    void deploymentId;
    void options;
  }

  async warmUp(): Promise<void> {
    await this.ensureLoaded();
  }

  // Optional Compose profiles (#702). The in-memory/mock service keeps no
  // release manifests, so it declares nothing and cannot apply a change; the
  // real service overrides both.
  async getProfiles(deploymentId: string): Promise<GetDeploymentProfilesResponse> {
    await this.ensureLoaded();
    const deployment = this.requireDeployment(deploymentId);
    return { declared: [], selected: [...(deployment.selectedProfiles ?? [])] };
  }
  async setProfiles(deploymentId: string, body: unknown): Promise<SetDeploymentProfilesResponse> {
    void body;
    await this.ensureLoaded();
    this.requireDeployment(deploymentId);
    throw new ServiceError('Changing Compose profiles is not available in this mode.');
  }

  // Private Tailscale ingress (spec 010). The in-memory/mock service has no
  // companion to drive: the real service overrides all of these.
  async getTailscaleIngress(
    deploymentId: string,
    options?: { refresh?: boolean },
  ): Promise<GetTailscaleIngressResponse> {
    void deploymentId;
    void options;
    throw new ServiceError('Private Tailscale ingress is not available in this mode.');
  }
  async setTailscaleIngress(deploymentId: string, body: unknown): Promise<SetTailscaleIngressResponse> {
    void deploymentId;
    void body;
    throw new ServiceError('Private Tailscale ingress is not available in this mode.');
  }
  async disableTailscaleIngress(deploymentId: string): Promise<DisableTailscaleIngressResponse> {
    void deploymentId;
    throw new ServiceError('Private Tailscale ingress is not available in this mode.');
  }
  /** Sign the device out and withdraw its Service before uninstall. Base: nothing to do. */
  protected async tsOffboard(deploymentId: string, setting: TailscaleIngressSetting): Promise<boolean> {
    void deploymentId;
    void setting;
    return false;
  }
  /** Remove the state volume, networks and any credential. Base: nothing to remove. */
  protected async tsRemoveLocalState(deploymentId: string): Promise<void> {
    void deploymentId;
  }
  protected tsRemovalMessage(nodeName: string, signedOut: boolean | null): string {
    void signedOut;
    return `Delete the device record '${nodeName}' in the Tailscale admin console.`;
  }
  protected tsInvalidate(deploymentId: string): void {
    void deploymentId;
  }
  /** Drop every piece of per-deployment private-ingress bookkeeping (uninstall). Base: nothing kept. */
  protected tsForget(deploymentId: string): void {
    void deploymentId;
  }

  /** Rehydrate persisted deployments/releases from storage exactly once. */
  protected async ensureLoaded(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.loadFromStorage();
    }
    return this.loadPromise;
  }

  /** Default: nothing to load (mock keeps its constructor seed). */
  protected async loadFromStorage(): Promise<void> {}

  /**
   * Build the release (and resolved app/version) for a deployment from a draft.
   * Default is a synthetic in-memory release; the real service overrides this to
   * build from the finalized artifacts produced by DraftService (#11).
   */
  protected async buildReleaseFromDraft(
    artifacts: FinalizedArtifacts | null,
    request: { draftId?: string },
    deploymentId: string,
    releaseId: string,
  ): Promise<{ app: string; version?: string; release: Release }> {
    void artifacts;
    const now = new Date().toISOString();
    return {
      app: 'Unknown App',
      version: undefined,
      release: {
        id: releaseId,
        deploymentId,
        draftId: request.draftId ?? '',
        status: 'creating',
        createdAt: now,
        images: [],
        ports: [],
        filesChecksums: {},
      },
    };
  }

  /** Copy immutable release artifacts to durable storage. Default no-op (mock). */
  protected async stageReleaseArtifacts(
    artifacts: FinalizedArtifacts | null,
    deploymentId: string,
    release: Release,
  ): Promise<void> {
    void artifacts;
    void deploymentId;
    void release;
  }

  /** Atomically record the active-release pointer. Default no-op (mock). */
  protected async writeCurrentPointer(deploymentId: string, releaseId: string): Promise<void> {
    void deploymentId;
    void releaseId;
  }

  /** Record which settings an activation drops or restores (hola#770; see the real
   *  service). Mutates `deployment.retainedAppEnv` only; the caller persists. Default no-op. */
  protected async trackRetainedAppEnv(
    deployment: EnhancedDeploymentDetail,
    fromReleaseId: string | undefined,
    toReleaseId: string,
  ): Promise<void> {
    void deployment;
    void fromReleaseId;
    void toReleaseId;
  }

  /** Routing-activation seam for Traefik config (issue #16). Default no-op. */
  protected async onActiveReleaseChanged(deploymentId: string, releaseId: string): Promise<void> {
    void deploymentId;
    void releaseId;
  }

  /** Validate routing (host) availability before creating a deployment. Default no-op. */
  protected async onBeforeCreate(deploymentId: string, app: string, subdomain: string): Promise<void> {
    void deploymentId;
    void app;
    void subdomain;
  }

  /**
   * Capture a pre-upgrade app-data snapshot before a promote switches releases
   * (#284 Phase 1). Default no-op — the in-memory/mock service has no app data on
   * disk; RealDeploymentService tars the data root. May throw (the caller decides
   * fail-closed vs. best-effort based on the target's `preUpgradeBackup`).
   */
  protected async capturePreUpgradeSnapshot(
    deploymentId: string,
    fromReleaseId: string,
    fromVersion: string | undefined,
  ): Promise<void> {
    void deploymentId;
    void fromReleaseId;
    void fromVersion;
  }

  /**
   * Free-space preflight on the filesystems holding Hola's data and the apps'
   * data roots (spec 014 FR-042). Default: always enough — the in-memory
   * service writes nothing to disk. RealDeploymentService measures.
   */
  protected async checkDiskSpace(): Promise<DiskCheck> {
    return { ok: true, unverifiable: [] };
  }

  /**
   * Restore-on-install (spec 007): load the filesystem-derived parts of a
   * candidate description for ONE deployment — its parsed identity record (or
   * `null`), whether its data root holds app data, and whether it carries an
   * environment record. Default is a no-filesystem answer (the mock/in-memory
   * service has no host data); RealDeploymentService overrides this to read
   * `.hola/instance.json` and the sibling env record. Never throws: a
   * corrupt/unparseable identity record degrades to `null` (FR-003 — the
   * candidate is still offered, described from the deployment record alone).
   */
  protected async loadCandidateSource(deployment: EnhancedDeploymentDetail): Promise<CandidateSource> {
    return { deployment, identity: null, hasData: false, carriesEnv: false };
  }

  /** @inheritdoc */
  async getRestoreSource(deploymentId: string): Promise<CandidateSource | undefined> {
    await this.ensureLoaded();
    const deployment = this.deployments.get(deploymentId);
    if (!deployment) return undefined;
    return this.loadCandidateSource(deployment);
  }

  /** @inheritdoc */
  async listRestoreSources(appId: string, excludeDeploymentId?: string): Promise<CandidateSource[]> {
    await this.ensureLoaded();
    const all = Array.from(this.deployments.values()).filter((d) => d.app === appId && d.id !== excludeDeploymentId);
    const sources = await Promise.all(all.map((d) => this.loadCandidateSource(d)));
    return sources.filter((source) => isEligibleCandidate(source, appId, excludeDeploymentId));
  }

  /**
   * restore@1 provider half (spec 008). Default (mock/in-memory): no restore
   * provider or index exists, mirroring `MockCatalogService`'s empty-catalog
   * convention — `RealDeploymentService` overrides both with the real index
   * store and consent check.
   */
  async listProviderRestoreSources(
    appId: string,
    targetVersion: string | undefined,
    meta: AppUpgradeMeta | undefined,
    appEnv: AppEnvVar[],
  ): Promise<RestoreCandidate[]> {
    void appId;
    void targetVersion;
    void meta;
    void appEnv;
    return [];
  }

  async getProviderRestoreSource(
    providerDeploymentId: string,
    captureId: string,
    queriedAppId?: string,
  ): Promise<{ entry: RestoreIndexEntry | undefined; providerStillConsented: boolean }> {
    void providerDeploymentId;
    void captureId;
    void queriedAppId;
    return { entry: undefined, providerStillConsented: false };
  }

  /**
   * Preflight the app's declared auth requirement against the active auth backend
   * before any deployment state is created (RealDeploymentService overrides this
   * to consult the provisioner). Default no-op — the in-memory/mock service has no
   * real backend to gate against.
   */
  protected assertAuthProvisionable(auth: FinalizedManifest['auth'], appName: string): void {
    void auth;
    void appName;
  }

  /** See DeploymentService.checkInstance: the guard's verdict, never its throw. */
  async checkInstance(
    appId: string,
    multiInstance: boolean | undefined,
    allowMultiple: boolean | undefined,
    channel: string,
    channelPublished: boolean | undefined,
  ): Promise<InstanceCheckVerdict> {
    await this.ensureLoaded();
    try {
      return {
        ok: true,
        reason: this.assertInstanceAllowed(appId, multiInstance, allowMultiple, channel, channelPublished),
      };
    } catch (error) {
      if (error instanceof ConflictError) return { ok: false, message: error.message, details: error.details };
      throw error;
    }
  }

  /**
   * Enforce single-instance-by-default (#246) before creating any state. Default
   * no-op — the real service overrides this. (Like the other create-time guards,
   * the mock stays permissive: it resolves every draft to one placeholder app, so
   * enforcing here would spuriously collide unrelated mock-based tests.)
   */
  protected assertInstanceAllowed(
    appId: string,
    multiInstance?: boolean,
    allowMultiple?: boolean,
    channel: string = STABLE_CHANNEL,
    channelPublished?: boolean,
    restoreCandidateId?: string,
  ): InstanceReason | undefined {
    void appId;
    void multiInstance;
    void allowMultiple;
    void channel;
    void channelPublished;
    void restoreCandidateId;
    return undefined;
  }

  /**
   * Enforce one provider per contract per host (spec 004, ADR 0004 §10) before
   * creating any state. Default no-op — like `assertInstanceAllowed`, the
   * mock/in-memory service stays permissive so unrelated mock-based tests never
   * spuriously collide. RealDeploymentService overrides this to scan the live
   * deployment set for an existing provider of any ref in `provides`.
   */
  protected async assertProviderAllowed(provides: string[] | undefined, appId: string): Promise<void> {
    void provides;
    void appId;
  }

  /**
   * Refuse a new install whose service names, once joined to the shared `hola`
   * network, would put its lookups at another app's container or another app's
   * at its own (#622). Default no-op, like `assertProviderAllowed`.
   */
  protected async assertHolaNetworkNamesAvailable(artifacts: FinalizedArtifacts | null, appId: string): Promise<void> {
    void artifacts;
    void appId;
  }

  /**
   * Refuse a release an installed deployment is about to run (a promote's new
   * release, or a rollback's target) when its compose holds a DNS name a
   * platform container could resolve to it: a platform name, a dotted name,
   * or another deployment's routing name. Default no-op, like
   * `assertHolaNetworkNamesAvailable`; the real service reads the release.
   */
  protected async assertReleaseDnsNamesAllowed(deploymentId: string, release: ReleaseNamesSource): Promise<void> {
    void deploymentId;
    void release;
  }

  /** Public URL the app is reachable at; the real service derives it from routing. */
  protected appUrl(deploymentId: string, app: string, subdomain: string): string | undefined {
    void deploymentId;
    void app;
    void subdomain;
    return undefined;
  }

  /** Routing cleanup when a deployment is removed (issue #16). Default no-op. */
  protected async onDeploymentRemoved(deploymentId: string): Promise<void> {
    void deploymentId;
  }

  /**
   * Tear down provisioned auth artifacts when a deployment is deleted. Default
   * no-op (mock). Called with the live deployment record (so its metadata.auth
   * ref is available) before storage is removed.
   */
  protected async onDeprovision(deployment: EnhancedDeploymentDetail): Promise<void> {
    void deployment;
  }

  /** Load the finalized artifacts for a draft. Default null (mock has no draft store). */
  protected async loadFinalizedArtifacts(draftId: string): Promise<FinalizedArtifacts | null> {
    void draftId;
    return null;
  }

  /** Look up a deployment or throw a typed 404. */
  protected requireDeployment(deploymentId: string): EnhancedDeploymentDetail {
    const deployment = this.deployments.get(deploymentId);
    if (!deployment) {
      throw new NotFoundError(`Deployment not found: ${deploymentId}`);
    }
    return deployment;
  }

  /** The catalog source a deployment was installed from, defaulting to `hola`
   *  (matching createDraft's own default). Rehydrates first so a cold server
   *  reads the persisted metadata rather than an empty in-memory map. */
  async getDeploymentSource(deploymentId: string): Promise<string> {
    await this.ensureLoaded();
    return this.requireDeployment(deploymentId).metadata?.source ?? 'hola';
  }

  /** In-memory/mock deployments stage no manifests, so there is no credential. */
  async getDeploymentCredentialRef(deploymentId: string): Promise<string | undefined> {
    void deploymentId;
    return undefined;
  }

  /**
   * Base (#428): the default target is whatever the cheap #284 signal already
   * resolved onto the detail (a no-op in the base/mock service, which has no
   * catalog — so `version` stays `undefined` with no explicit `requested`,
   * matching today's `NO_TARGET_VERSION` behaviour for mock-based tests).
   * RealDeploymentService overrides this to add channel-eligibility validation
   * for an explicit `requested` version. Permissive by design: a caller-supplied
   * `options.detail` is simply used in place of the read (#432).
   */
  async resolveUpgradeTarget(
    deploymentId: string,
    requested?: string,
    options?: ResolveUpgradeTargetOptions,
  ): Promise<{ version?: string; channel: string }> {
    const detail = options?.detail ?? (await this.getDeployment(deploymentId));
    return { version: requested ?? detail.latestVersion, channel: detail.channel ?? STABLE_CHANNEL };
  }

  /**
   * Refuse a state-carrying operation while this deployment already has
   * lifecycle work queued or running (F10).
   *
   * Which operations refuse, and which simply queue, is a deliberate split:
   *
   *   - `promote`, `rollback` and `delete` REFUSE. Each is decided against a
   *     release pointer or a data set that the in-flight job is about to
   *     change, so running it afterwards would apply a decision the operator
   *     made about a state that no longer exists — a rollback to "the previous
   *     release" resolved before a promote landed means something different
   *     after it. Refusing hands the operator the fact ("something is already
   *     running") instead of a silently re-aimed action.
   *   - `start`, `stop` and `restart` QUEUE. They name no release and destroy
   *     nothing; "stop it when the promote finishes" is a coherent and usually
   *     intended request. They are serialized, not rejected.
   *
   * This check is advisory — it races itself, and two simultaneous callers can
   * both see an idle deployment. Correctness comes from the lock the dispatcher
   * and `runExclusive` share; this exists so the common case is a clear 409
   * rather than a surprise.
   */
  protected assertNotBusy(deploymentId: string, operation: string): void {
    if (!this.jobService.isDeploymentBusy(deploymentId)) return;
    throw new ConflictError(
      `Another operation is already running for this deployment; ${operation} was not started. ` +
        `Wait for it to finish (or cancel it) and retry.`,
      { code: 'DEPLOYMENT_BUSY', deploymentId, operation },
    );
  }

  /** Releases a rollback could return to or from — a `failed` one never ran (spec 014). */
  protected countReleases(deploymentId: string): number {
    let n = 0;
    for (const r of this.releases.values()) {
      if (r.deploymentId === deploymentId && r.status !== 'failed') n++;
    }
    return n;
  }

  /**
   * Atomically make `releaseId` the active release of a deployment: demote the
   * previously-active release, activate the target, update the deployment's
   * release pointers, and write the durable `current` pointer last. A failure
   * before the pointer write leaves the previous active release intact.
   */
  protected async promoteRelease(deploymentId: string, releaseId: string): Promise<void> {
    const deployment = this.requireDeployment(deploymentId);
    const release = this.releases.get(releaseId);
    if (!release || release.deploymentId !== deploymentId) {
      throw new NotFoundError(`Release not found: ${releaseId}`);
    }

    const now = new Date().toISOString();
    const previousReleaseId = deployment.currentReleaseId;

    // Demote the previously-active release.
    if (previousReleaseId && previousReleaseId !== releaseId) {
      const prev = this.releases.get(previousReleaseId);
      if (prev) {
        prev.status = 'stopped';
        this.releases.set(prev.id, prev);
        await this.persistRelease(prev);
      }
    }

    // Activate the target release.
    release.status = 'active';
    release.deployedAt = now;
    this.releases.set(releaseId, release);
    await this.persistRelease(release);

    // Update deployment pointers.
    if (previousReleaseId !== releaseId) {
      deployment.previousReleaseId = previousReleaseId;
    }
    // Before the pointer moves, so it lands in the same persist (hola#770).
    await this.trackRetainedAppEnv(deployment, previousReleaseId, releaseId);
    deployment.currentReleaseId = releaseId;
    deployment.rollbackAvailable = this.countReleases(deploymentId) > 1;
    deployment.lastUpdated = now;
    this.deployments.set(deploymentId, deployment);
    await this.persistDeployment(deployment);

    // Durable active-release switch (authoritative on rehydration), then routing.
    await this.writeCurrentPointer(deploymentId, releaseId);
    await this.onActiveReleaseChanged(deploymentId, releaseId);
  }

  /**
   * Bring the deployment's catalog-derived display fields in line with the
   * release that is now active. Shared by `promote` and `rollback` (#585).
   *
   * `promoteRelease` only moves the release pointers (the Release type carries
   * no version); without this the record — and the UI's "update available", and
   * `hola deployments` — kept reporting the version the deployment was moved
   * AWAY from. For `promote` that was the pre-upgrade version; for `rollback` it
   * was the version just rolled back from, so the host claimed the bad release
   * was still running and stopped offering it as an update.
   *
   * Called right after `promoteRelease`, at request time, in both callers —
   * deliberately not on job success. `version` describes the release the
   * `currentReleaseId` pointer names, and that pointer moves at request time
   * (the job materializes whatever it names). A failed job leaves the pointer on
   * the new release with status `error`; syncing only on success would leave the
   * record pairing that release with another release's version, and a later
   * restart would run one while reporting the other.
   *
   * The icon rides along for the same reason: it's persisted at install
   * (createFromDraft) purely as a cache so the launcher needn't hit the catalog,
   * so an app whose package changes its logo would otherwise show the icon it had
   * on install day forever.
   *
   * `name` is deliberately NOT refreshed — a caller-supplied name wins at install
   * and the record can't distinguish one from a manifest-derived default, so
   * rewriting it here would clobber an operator's rename.
   *
   * A field that is absent (unknown) is left as it is, never cleared.
   */
  protected async syncReleaseDisplayFields(
    deploymentId: string,
    fields: { version?: string; icon?: string },
  ): Promise<void> {
    const { version, icon } = fields;
    if (!version && !icon) return;
    const deployment = this.requireDeployment(deploymentId);
    let changed = false;
    if (version && deployment.version !== version) {
      deployment.version = version;
      changed = true;
    }
    if (icon && deployment.icon !== icon) {
      deployment.icon = icon;
      changed = true;
    }
    if (changed) {
      this.deployments.set(deploymentId, deployment);
      await this.persistDeployment(deployment);
    }
  }

  /**
   * Re-resolve the install's selected Compose profiles against the release a
   * promote or rollback just made active (#711), persist the result and log it.
   * Returns the selection from before the switch, which the job needs to find
   * what the previous release ran and a failed promote puts back. Called right
   * after `promoteRelease`, under the same lock, by both callers. Base: the
   * in-memory service keeps no manifests, so the selection is left as it is.
   */
  protected async applyReleaseProfiles(
    deploymentId: string,
    fromReleaseId: string | undefined,
    toReleaseId: string,
  ): Promise<string[]> {
    void fromReleaseId;
    void toReleaseId;
    return [...(this.requireDeployment(deploymentId).selectedProfiles ?? [])];
  }

  /**
   * What an existing release's finalized manifest says about it: its version,
   * icon, and `upgrade` metadata. Undefined when unknown. Base: always unknown —
   * the in-memory service keeps no manifests; RealDeploymentService reads the
   * staged `manifest.json`. Never throws: a caller that needs a corrupt manifest
   * to stop the operation reads it itself (the deploy job does).
   */
  protected async readReleaseFacts(deploymentId: string, releaseId: string): Promise<ReleaseFacts | undefined> {
    void deploymentId;
    void releaseId;
    return undefined;
  }

  /**
   * Whether a pre-upgrade snapshot is recorded for `releaseId` — i.e. whether
   * a data-aware rollback to it has something to restore (an `empty` marker
   * counts: it is an honoured outcome, #524). Base: none, the in-memory service
   * keeps no snapshots. Never throws.
   */
  protected async hasPreUpgradeSnapshot(deploymentId: string, releaseId: string): Promise<boolean> {
    void deploymentId;
    void releaseId;
    return false;
  }

  /**
   * The release a rollback with no `targetReleaseId` moves to — the one
   * function every default-target caller uses (the `rollback` request, and the
   * detail's `rollbackTarget` that the dashboard and CLI show). The most
   * recently created release whose version differs from the active one's; see
   * `pickDefaultRollbackTarget` for why "newest other release" alone is wrong
   * after an upgrade → rollback → upgrade-again cycle.
   */
  protected async defaultRollbackTargetId(
    deploymentId: string,
    currentReleaseId: string | undefined,
  ): Promise<string | undefined> {
    // A `failed` release never ran (spec 014: a promote reverted before `up`),
    // so it is no place to roll back to. An explicit target is still honoured.
    const own = [...this.releases.values()].filter((r) => r.deploymentId === deploymentId && r.status !== 'failed');
    if (!own.some((r) => r.id !== currentReleaseId)) return undefined;
    const activeVersion = currentReleaseId
      ? (await this.readReleaseFacts(deploymentId, currentReleaseId))?.version
      : undefined;
    const candidates = await Promise.all(
      own
        .filter((r) => r.id !== currentReleaseId)
        .map(async (r) => ({
          id: r.id,
          createdAt: r.createdAt,
          version: activeVersion ? (await this.readReleaseFacts(deploymentId, r.id))?.version : undefined,
        })),
    );
    return pickDefaultRollbackTarget(candidates, currentReleaseId, activeVersion);
  }

  /** Catalog the superseded-version check reads (spec 024). Base: none, so no assessment. */
  protected supersessionCatalog(): Pick<CatalogService, 'getVersions' | 'getVersionDetail'> | undefined {
    return undefined;
  }

  /** How long a rollback waits on the superseded-version check's pull (FR-012). */
  protected rollbackSupersessionBoundMs = ROLLBACK_SUPERSESSION_BOUND_MS;

  /**
   * Spec 024 for a release already on this deployment (a rollback target): is its
   * version superseded? Summaries stored on this deployment's own releases are used
   * first (the release being left is usually the fixed version); `allowPull` lets the
   * catalog version-detail pull fill a gap. Never throws — a rollback is never
   * refused or blocked by this — and a failure is logged and ignored.
   */
  protected async assessReleaseSupersession(
    deployment: EnhancedDeploymentDetail,
    releaseId: string,
    options: { allowPull: boolean },
  ): Promise<SupersessionAssessment | undefined> {
    const catalog = this.supersessionCatalog();
    if (!catalog || (deployment.metadata?.source ?? 'hola') !== 'hola') return undefined;
    const release = this.releases.get(releaseId);
    if (!release || release.deploymentId !== deployment.id) return undefined;
    try {
      const facts = await this.readReleaseFacts(deployment.id, releaseId);
      const known = new Map<string, ScanSummaryView>();
      for (const r of this.releases.values()) {
        if (r.deploymentId !== deployment.id || r.id === releaseId) continue;
        const summary = officialVerifiedSummary(r.supplyChain);
        if (!summary) continue;
        const v = (await this.readReleaseFacts(deployment.id, r.id))?.version;
        if (v && !known.has(v)) known.set(v, summary);
      }
      const assessment = assessCandidate(catalog, {
        appId: deployment.app,
        version: facts?.version,
        channel: deployment.channel,
        supplyChain: release.supplyChain,
        known,
        allowPull: options.allowPull,
      });
      if (!options.allowPull) return await assessment;
      // FR-012: a rollback is never delayed by this check. The fixed version's
      // bundle pull is bounded; past the bound the rollback goes ahead without
      // the warning (the pull itself finishes, or fails, in the background).
      let timer: ReturnType<typeof setTimeout> | undefined;
      const bound = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), this.rollbackSupersessionBoundMs);
      });
      try {
        const settled = await Promise.race([assessment, bound]);
        if (settled === 'timeout') {
          assessment.catch(() => undefined);
          this.logger.warn('Superseded-version check of a rollback target timed out; ignored', {
            deploymentId: deployment.id,
            releaseId,
            boundMs: this.rollbackSupersessionBoundMs,
          });
          return undefined;
        }
        return settled;
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch (error) {
      this.logger.warn('Superseded-version check of a rollback target failed; ignored', {
        deploymentId: deployment.id,
        releaseId,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /**
   * Does rolling back from the active release to `targetReleaseId` cross a
   * one-way upgrade boundary (#584)? See `RollbackBoundary` for the three
   * verdicts, and `oneWayBoundaries` for which releases count.
   *
   * The boundary is judged over the RANGE (target, current], not just the
   * active release: rolling 2.0 → 4.0 back to 2.0 crosses 3.0's migration even
   * when 4.0 itself declares nothing, and the data on disk is 3.0's or later.
   * Only releases this deployment actually ran are consulted — they are the
   * ones that can have migrated its data. A release in range counts only when
   * its one-way declaration is not one the TARGET already carries: the catalog
   * copies a major's `upgrade` block onto that major's patch bumps, so
   * uptime-kuma 2.0.3 → 2.0.2 (both `breaking: true, required`) crosses no
   * migration, while gitea 3.0.0 → 2.0.2 does. An intermediate release whose
   * manifest cannot be read is skipped rather than turning the verdict into
   * `unknown`: a refusal needs positive evidence, and the endpoints decide
   * whether there is a range to judge at all.
   *
   * Versions that are not numeric (`latest`) have no order to judge, so they
   * read as `unknown` too.
   */
  protected async assessRollback(
    deployment: EnhancedDeploymentDetail,
    targetReleaseId: string,
  ): Promise<RollbackTarget> {
    const deploymentId = deployment.id;
    const currentReleaseId = deployment.currentReleaseId;
    const [from, to, snapshotAvailable] = await Promise.all([
      currentReleaseId ? this.readReleaseFacts(deploymentId, currentReleaseId) : Promise.resolve(undefined),
      this.readReleaseFacts(deploymentId, targetReleaseId),
      this.hasPreUpgradeSnapshot(deploymentId, targetReleaseId),
    ]);
    const base: RollbackTarget = {
      releaseId: targetReleaseId,
      ...(to?.version ? { version: to.version } : {}),
      ...(from?.version ? { fromVersion: from.version } : {}),
      snapshotAvailable,
      boundary: 'unknown',
    };
    if (!currentReleaseId || !isOrderedVersion(from?.version) || !isOrderedVersion(to?.version)) return base;
    const fromVersion = from.version;
    const toVersion = to.version;
    if (compareVersions(toVersion, fromVersion) >= 0) return { ...base, boundary: 'none' };

    const inRange: VersionedUpgrade[] = [];
    for (const r of this.releases.values()) {
      if (r.deploymentId !== deploymentId || r.id === targetReleaseId) continue;
      const facts = r.id === currentReleaseId ? from : await this.readReleaseFacts(deploymentId, r.id);
      const v = facts?.version;
      if (!isOrderedVersion(v)) continue;
      if (compareVersions(v, toVersion) <= 0 || compareVersions(v, fromVersion) > 0) continue;
      inRange.push({ version: v, upgrade: facts?.upgrade });
    }
    const boundaryVersions = oneWayBoundaries({ version: toVersion, upgrade: to?.upgrade }, inRange);
    if (boundaryVersions.length === 0) return { ...base, boundary: 'none' };
    return { ...base, boundary: 'one-way', boundaryVersions };
  }

  async createFromDraft(request: CreateDeploymentFromDraftRequest): Promise<CreateDeploymentFromDraftResponse> {
    await this.ensureLoaded();
    const releaseId = crypto.randomUUID();
    const now = new Date().toISOString();
    let deploymentId = '';

    try {
      // Build the release from the finalized draft FIRST so an unfinalized draft
      // fails before any deployment directory or record is created (no partial state).
      const artifacts = await this.loadFinalizedArtifacts(request.draftId);
      assertReleaseComplete(artifacts);
      // Mint a human-readable id from the app slug now that we know it.
      deploymentId = makeDeploymentId(artifacts?.manifest.appId ?? 'app');
      this.logger.info('Creating deployment from draft', {
        deploymentId,
        releaseId,
        draftId: request.draftId,
        name: request.name,
      });
      const { app, version, release } = await this.buildReleaseFromDraft(artifacts, request, deploymentId, releaseId);

      // Reject an app whose declared auth needs a backend the active provisioner
      // can't satisfy (e.g. forward-auth under HOLA_AUTH_MODE=none) BEFORE creating
      // any deployment state — the same check the deploy job's provisionAuth would
      // hit, but up front so the user gets the clear error instead of a tombstone.
      this.assertAuthProvisionable(artifacts?.manifest.auth, app);
      // Platform floor (spec 015, hola#417): authoritative refusal before any
      // deployment state exists — finalize and preflight are advisory copies.
      assertPlatformCompat(artifacts?.manifest.minHolaVersion, { appId: app, version });
      // Superseded vulnerable version (spec 024): refused without the confirmation
      // (or, for a known-exploited finding, the operator override) before any
      // deployment state exists; what was given is recorded on the release.
      const supersession = enforceSupersession(
        artifacts?.manifest.supersession,
        {
          allowSuperseded: request.allowSuperseded,
          allowExploited: request.allowExploited,
          actor: request.supersessionActor,
        },
        { appId: app, logger: this.logger },
      );
      if (supersession) release.supersession = supersession;

      // Restore-on-install (spec 007, FR-010): re-validate the choice before
      // any deployment state is created. The candidate may have been deleted
      // or started a lifecycle action since the draft was made (draft.ts
      // already validated it once, at draft-creation time — this is NOT
      // redundant, it's the same check run again against fresher state).
      // `restoreLineageId` carries the resolved candidate's lineage onto the
      // deployment record below (T009/R4); absent a restore, a fresh
      // install's lineage is its own id.
      let restoreLineageId: string | undefined;
      // FR-035: the new install's `name`/`subdomain` default from the
      // candidate when the operator supplied no explicit name.
      let restoreCandidateName: string | undefined;
      let restoreCandidateSubdomain: string | null | undefined;
      // The label the candidate ACTUALLY routes under right now — read from its
      // deployment record, not its identity record (#490). The identity record's
      // `subdomain` is a snapshot and can be stale; only the live one tells us
      // whether FR-035's default would land on an occupied address.
      let restoreCandidateLiveSubdomain: string | null | undefined;
      const restoreFrom = artifacts?.manifest.restoreFrom;
      if (restoreFrom) {
        // spec 008: the candidate id may now name a provider-held capture
        // rather than a local deployment (data-model.md §6c) — the index may
        // have changed and the grant may have been revoked since the draft
        // was created, so this is re-read fresh, exactly as the local path
        // already was (FR-038).
        const parsed = parseCandidateId(restoreFrom.candidateId);
        const requiresEnv = (artifacts?.manifest.restore ?? []).some((d) => d.requiresEnv === true);
        const envNotCarriedKeys = deriveEnvNotCarriedKeys(artifacts?.manifest.appEnv ?? []);
        if (parsed.kind === 'deployment') {
          const source = await this.getRestoreSource(parsed.deploymentId);
          const judged = judgeRestoreChoice({
            source,
            appId: app,
            excludeDeploymentId: deploymentId,
            choice: restoreFrom,
            targetVersion: version,
            meta: artifacts?.manifest.upgrade,
            requiresEnv,
            envNotCarriedKeys,
          });
          if (!judged.ok) {
            throw new ConflictError(judged.message, { code: judged.code, ...judged.details });
          }
          restoreLineageId = judged.candidate.lineageId;
          restoreCandidateName = judged.candidate.name;
          restoreCandidateSubdomain = judged.candidate.subdomain;
          restoreCandidateLiveSubdomain = source?.deployment.subdomain ?? null;
        } else {
          const { entry, providerStillConsented } = await this.getProviderRestoreSource(
            parsed.providerDeploymentId,
            parsed.captureId,
            app,
          );
          const judged = judgeProviderRestoreChoice({
            entry,
            providerDeploymentId: parsed.providerDeploymentId,
            providerStillConsented,
            queriedAppId: app,
            choice: restoreFrom,
            targetVersion: version,
            meta: artifacts?.manifest.upgrade,
            requiresEnv,
            envNotCarriedKeys,
          });
          if (!judged.ok) {
            throw new ConflictError(judged.message, { code: judged.code, ...judged.details });
          }
          restoreLineageId = judged.candidate.lineageId;
          restoreCandidateName = judged.candidate.name;
          restoreCandidateSubdomain = judged.candidate.subdomain;
          // A provider capture has no live deployment on this host to route
          // under, so there is no address it could already occupy (#490 does
          // not apply to this origin).
          restoreCandidateLiveSubdomain = null;
        }
      }

      // Release channel this deployment follows (#428): copied from the
      // finalized manifest, which already resolved it (explicit request,
      // implied by a pinned version, or `stable`) at draft-create time — no
      // second resolution here, so the deployment can never disagree with the
      // version it's actually running.
      const channel = artifacts?.manifest.channel ?? STABLE_CHANNEL;

      // Singleton-by-default (#246), now per app AND channel (#428): reject a
      // second install of an app whose manifest doesn't opt into multiples
      // unless it follows a PUBLISHED channel no existing copy does (#431), or
      // the operator overrides it per install. Checked up front, before any
      // state is created — like the auth and routing guards. The override still
      // requires a distinct subdomain (below). The return value records WHY a
      // second copy was permitted (`channel` takes precedence over
      // `operator-override` — clarification Q1), so the dashboard can explain it.
      // `channelPublished` comes off the finalized manifest for the same reason
      // `channel` does: the catalog was already read once, at draft creation.
      //
      // The chosen restore candidate rides along (#493) so a refusal can say a
      // restore was in play. A restore source is by definition a live
      // deployment (FR-048/FR-004a) or a provider's capture of one, so for a
      // single-instance app this guard is not an edge case on the restore path
      // — it is the normal outcome, and a conflict about *installing* is a
      // confusing answer to a request to *restore*. Naming the candidate is
      // all this does: choosing one deliberately does NOT imply
      // `allowMultiple`, because the source keeps running and a second live
      // copy of the same app (resuming with live credentials, per spec 007's
      // own summary acknowledgement) is precisely what an operator should
      // confirm rather than inherit from a different choice.
      const instanceReason = this.assertInstanceAllowed(
        app,
        artifacts?.manifest.multiInstance,
        request.allowMultiple,
        channel,
        artifacts?.manifest.channelPublished,
        restoreFrom?.candidateId,
      );

      // One provider per contract per host (spec 004, ADR 0004 §10), checked
      // before consent so an operator is never asked to consent to an install
      // that will be refused regardless. Evaluated against exactly the set
      // `assertInstanceAllowed` above just counted (live, non-removed
      // deployments) — the two guards can never disagree about "installed".
      await this.assertProviderAllowed(artifacts?.manifest.provides, app);

      // Service names that would collide on the shared `hola` network (#622),
      // refused before any state exists, like the provider check above.
      await this.assertHolaNetworkNamesAvailable(artifacts, app);

      // The retired ADR 0002 privilege route is refused outright on a new install
      // (F06). `consumes: apps-data` asked the platform for a read-only view of
      // every app's data root — and of the sibling `.hola/<id>/` environment
      // records, which hold app secrets — from a manifest line the operator never
      // sees, with no consent step anywhere. ADR 0004 §4 replaced it with the
      // `backup@1` provider grant, which is disclosed and consented to; the
      // compatibility branch in `materializeCompose` now serves only installs the
      // one-shot migration identified as pre-existing, and this is what makes that
      // set closed for good.
      //
      // REFUSED rather than silently ignored, for the same reason
      // `GRANT_CONSENT_REQUIRED` below refuses rather than installing an
      // unprivileged backup tool: an app that asks for cross-app data and is
      // quietly given none looks healthy and protects nothing, and the operator
      // finds out at restore time. This is also the only surface where a
      // third-party bundle written against the old convention can be told what to
      // change — the alternative is an install that works, does nothing, and
      // explains itself in a server log the operator never reads.
      if ((artifacts?.manifest.consumes ?? []).includes(APPS_DATA_CAPABILITY)) {
        throw new ValidationError(
          `'${app}' requests the retired '${APPS_DATA_CAPABILITY}' capability in its manifest 'consumes'. ` +
            `Access to every app's data is now the provider grant of '${BACKUP_CONTRACT_REF}' (ADR 0004): ` +
            `the bundle must declare 'provides: ["${BACKUP_CONTRACT_REF}"]' so the privilege is disclosed and consented to at install.`,
          { code: 'LEGACY_CAPABILITY_REFUSED', capability: APPS_DATA_CAPABILITY, contract: BACKUP_CONTRACT_REF },
        );
      }

      // Capability contract grants (ADR 0004 §4). A `provides` role can carry
      // privilege — `backup@1`'s provider gets a read-only view of EVERY app's
      // data — and that privilege is granted here, from the role, rather than from
      // a `consumes` line reviewed once at bundle-publish time by someone who
      // isn't the operator. So the operator has to have said yes.
      //
      // Fail closed, up front with the other create-time guards: installing a
      // backup app without the access it needs produces a tool that appears to
      // work and silently protects nothing — a failure discovered at restore time.
      // A clear error naming the flag is strictly kinder.
      const ungranted = missingGrantConsents(artifacts?.manifest.provides, request.grants);
      if (ungranted.length > 0) {
        throw new ValidationError(
          `'${app}' requires consent for privileged access it declares: ${ungranted.join(', ')}. ` +
            `Approve it in the install wizard, or pass --grant ${ungranted.join(' --grant ')} (CLI).`,
          { code: 'GRANT_CONSENT_REQUIRED', contracts: ungranted },
        );
      }
      // Elevated permissions (spec 012, US2): each declared `<type>:<service>`
      // needs its own recorded consent, exactly like a provider grant — the
      // wizard's escalation checkbox used to be the only consent, and it was
      // never sent. Refused up front, before any state exists.
      const declaredElevated = declaredElevatedGrants(
        artifacts?.manifest.security,
        artifacts?.manifest.ingressService ?? app,
      );
      const elevatedConsents = request.elevatedConsents ?? [];
      const unknownElevated = unknownElevatedConsents(declaredElevated, elevatedConsents);
      if (unknownElevated.length > 0) {
        throw new ValidationError(
          `'${app}' does not declare ${unknownElevated.join(', ')}; consent can only answer what the manifest asks for.`,
          { code: 'ELEVATED_CONSENT_UNKNOWN', elevated: unknownElevated },
        );
      }
      const unconsentedElevated = missingElevatedConsents(declaredElevated, elevatedConsents);
      if (unconsentedElevated.length > 0) {
        throw new ValidationError(
          `'${app}' requires consent for elevated container permissions: ${unconsentedElevated.join(', ')}. ` +
            `Review the host impact and approve it in the install wizard, or pass --accept-elevated ${unconsentedElevated.join(' --accept-elevated ')} (CLI).`,
          {
            code: 'ELEVATED_CONSENT_REQUIRED',
            elevated: declaredElevated.filter((d) => unconsentedElevated.includes(d.id)),
          },
        );
      }
      const installer = request.installedBy?.email ?? request.installedBy?.username;
      const grantedElevated = elevatedGrantRecords(declaredElevated, elevatedConsents, {
        at: now,
        by: installer,
        releaseId,
      });

      // MCP endpoint consent (spec 002, D02-3): validated up front like the
      // grants above, so a refusal leaves nothing staged. Consenting to any
      // endpoint is also what enables MCP aggregation for this install.
      const mcpIds = [...new Set(request.mcpConsents ?? [])];
      this.assertMcpConsentable(
        app,
        {
          accepts: artifacts?.manifest.accepts,
          mcp: artifacts?.manifest.mcp,
          mcpResolution: artifacts?.manifest.mcpResolution,
        },
        mcpIds,
      );
      const mcpConsents = this.buildMcpConsents(
        deploymentId,
        {
          accepts: artifacts?.manifest.accepts,
          mcp: artifacts?.manifest.mcp,
          mcpResolution: artifacts?.manifest.mcpResolution,
        },
        mcpIds,
        [],
        { at: now, by: installer, releaseId },
      );

      // What this install actually holds: declared ∩ consented. Consent answers a
      // declaration, so it can never widen what the manifest asked for.
      const grantedContracts = resolveGrantedContracts(artifacts?.manifest.provides, request.grants);
      // Freeze the PRIVILEGE those refs imply, not just the refs (#496). The ref
      // is what the operator was shown; the kind is what actually reaches a
      // container, and resolving it live from `CONTRACTS` on every materialise
      // meant a later change to a shipped contract's `providerGrant` would widen
      // this install's privilege with no new consent event. Recorded here, once,
      // against the table in force at consent time.
      const grantedPrivileges = grantKindsFor(grantedContracts, this.contractTable);

      // The DNS label this deployment routes under; stable for the install's
      // life. Restore-on-install (spec 007, FR-035): with no explicit
      // `request.name`, default straight to the candidate's own subdomain
      // slug rather than re-deriving one from its display name — it's
      // already a valid slug. A `host-divergence` warning names it when the
      // OPERATOR's own choice (an explicit name, or one that derives to a
      // different slug) diverges from the candidate's. `resolveRestoreNameDefaults`
      // is the pure form of this rule (restore-candidates.ts) — unaffected
      // installs skip it entirely and keep today's plain `deriveSubdomain` call.
      // When the default would land on the address the candidate itself still
      // routes under, this REFUSES with `RESTORE_ADDRESS_REQUIRED` (#490)
      // rather than handing `onBeforeCreate` an address it is certain to
      // reject with a bare routing conflict that never mentions restore.
      const restoreNameDefaults = restoreFrom
        ? resolveRestoreNameDefaults({
            requestedName: request.name,
            candidateId: restoreFrom.candidateId,
            candidateName: restoreCandidateName ?? app,
            candidateSubdomain: restoreCandidateSubdomain ?? null,
            candidateLiveSubdomain: restoreCandidateLiveSubdomain ?? null,
            appId: app,
            deriveSubdomain,
          })
        : undefined;
      if (restoreNameDefaults && !restoreNameDefaults.ok) {
        throw new ConflictError(restoreNameDefaults.message, {
          code: restoreNameDefaults.code,
          ...restoreNameDefaults.details,
        });
      }
      const subdomain = restoreNameDefaults?.subdomain ?? deriveSubdomain(request.name, app);
      const restoreWarnings: RestoreWarning[] = restoreNameDefaults?.warnings ?? [];

      // Compose profiles to activate for this install (#162): the operator's
      // requested set intersected with what the manifest declares, or the declared
      // defaults when the caller didn't specify. Persisted on the deployment and
      // threaded into every compose lifecycle command below.
      const selectedProfiles = resolveSelectedProfiles(artifacts?.manifest.profiles, request.profiles);

      // Reject a routing (host) conflict — a taken, reserved, or invalid subdomain
      // — before creating any deployment state.
      await this.onBeforeCreate(deploymentId, app, subdomain);

      await this.ensureLayout(deploymentId);

      // Public URL the app is reachable at (Traefik routes <subdomain>.<base-domain>);
      // the Real service derives it from routing, the mock leaves it unset.
      const url = this.appUrl(deploymentId, app, subdomain);

      const deployment: EnhancedDeploymentDetail = {
        id: deploymentId,
        // A caller-supplied name always wins. Absent one, restore-on-install
        // (spec 007, FR-035) defaults to the CANDIDATE's name — a more useful
        // default than the generic catalog product name for a copy of a
        // specific existing install. Falls back to the catalog product name
        // (e.g. "Uptime Kuma"), then the app slug, so the UI always shows a
        // readable name, never an opaque "deployment-<id>".
        name: request.name || restoreCandidateName || artifacts?.manifest.displayName || app,
        app,
        // The routed DNS label (#246); reconciled from here, never recomputed from
        // the name — so the URL stays put even if the display name later changes.
        subdomain,
        // Active Compose profiles (#162); empty for the common no-optional-service
        // case, so it stays absent in the persisted record rather than `[]`.
        ...(selectedProfiles.length ? { selectedProfiles } : {}),
        // Privileged contract grants consented to for THIS install (ADR 0004 §4),
        // persisted so the grant is an auditable property of the install and a
        // later manifest can't quietly widen it. Absent for apps that ask for none.
        ...(grantedContracts.length ? { grantedContracts } : {}),
        // The privilege kinds those refs implied at consent time (#496). Written
        // with `grantedContracts` and only when non-empty, so a record carrying
        // refs but no privileges is unambiguously pre-#496 and the backfill in
        // `readRecordedGrantPrivileges` can key on exactly that.
        ...(grantedPrivileges.length ? { grantedPrivileges } : {}),
        // Elevated container permissions consented to at install (spec 012),
        // and the append-only record of every consent decision made here.
        ...(grantedElevated.length ? { grantedElevated } : {}),
        ...(mcpConsents.length ? { mcpEnabled: true as const, mcpConsents } : {}),
        ...(grantedContracts.length || grantedElevated.length || mcpConsents.length
          ? {
              grantHistory: [
                ...grantedContracts.map((grant) => ({
                  at: now,
                  action: 'consented' as const,
                  grant,
                  kinds: grantKindsFor([grant], this.contractTable),
                  releaseId,
                  ...(installer ? { principal: installer } : {}),
                })),
                ...grantedElevated.map((g) => ({
                  at: now,
                  action: 'consented' as const,
                  grant: g.id,
                  kinds: [g.type],
                  releaseId,
                  ...(installer ? { principal: installer } : {}),
                })),
                ...mcpConsents.map((c) => ({
                  at: now,
                  action: 'consented' as const,
                  grant: mcpGrantId(c.endpointId),
                  kinds: [c.snapshot.authMode],
                  releaseId,
                  ...(installer ? { principal: installer } : {}),
                })),
              ],
            }
          : {}),
        // Release channel this deployment follows (#428); always written for a
        // new record (read as `stable` for pre-feature records with none).
        channel,
        // Restore-on-install (spec 007, R4): the candidate's lineage on a
        // restore, else this deployment's own id — always written for a new
        // record (never left `undefined`), so `writeInstanceMarkers`' fallback
        // (`deployment.lineageId ?? deployment.id`) is only ever exercised by
        // a record persisted BEFORE this feature.
        lineageId: restoreLineageId ?? deploymentId,
        // The restore choice actually applied (spec 007), re-validated above.
        // Absent for a fresh install.
        ...(restoreFrom ? { restoreFrom } : {}),
        // Why this is a permitted second copy of a single-instance app (#428);
        // absent for a first copy or a multi-instance app.
        ...(instanceReason ? { instanceReason } : {}),
        // Whether this app's manifest declares itself multi-instance (spec
        // 005), copied from the finalized manifest already read above for the
        // guard — no second catalog call. Written ONLY when `true`; absent
        // (never `false`) means single-instance, matching the `instanceReason`
        // precedent.
        ...(artifacts?.manifest.multiInstance === true ? { multiInstance: true } : {}),
        // Persist the catalog icon (emoji or image URL) carried through the
        // finalized manifest, so the launcher and registry feed have a stable
        // icon without a live catalog lookup. Falls back to a generic glyph.
        icon: artifacts?.manifest.icon || '📦',
        // `installing` means a start job is on its way. With `autoStart: false`
        // none is queued (`maybeStartJob`), so the app is recorded `stopped`
        // until someone starts it (#723): every "the operator does not want
        // this running" guard (`isStopped`, an env, grant, ingress or profile
        // change saved without a restart) then applies to it, a later `start`
        // runs the first deploy, and startup reconciliation does not mistake
        // it for an install the restart interrupted.
        ...(request.options?.autoStart === false
          ? { status: 'stopped' as const, lifecycleState: 'stopped' as const }
          : { status: 'installing' as const, lifecycleState: 'releasing' as const }),
        draftId: request.draftId,
        rollbackAvailable: false,
        resources: { cpu: '0%', memory: '0MB' },
        ports: [],
        version,
        url,
        lastUpdated: now,
        metadata: {
          createdAt: now,
          owner: 'system',
          tags: [],
          // Captured from the authenticated principal at create time (the deploy
          // job runs async without a request context). Feeds `${HOLA_USER_EMAIL}` and
          // `${HOLA_USER_USERNAME}`.
          ...(request.installedBy ? { installedBy: request.installedBy } : {}),
          // The catalog source (default `hola`), carried through the finalized
          // manifest, so update detection checks the right source.
          ...(artifacts?.manifest.source ? { source: artifacts.manifest.source } : {}),
        },
      };
      this.deployments.set(deploymentId, deployment);
      this.releases.set(releaseId, release);

      await this.stageReleaseArtifacts(artifacts, deploymentId, release);
      await this.persistRelease(release);
      await this.persistDeployment(deployment);
      for (const c of mcpConsents)
        await this.auditMcp({
          action: 'grant.mcp-consent',
          ...(installer ? { by: installer } : {}),
          target: `${deploymentId}/${c.endpointId}`,
          outcome: 'ok',
        });

      // Atomically activate the first release.
      await this.promoteRelease(deploymentId, releaseId);

      const jobId = await this.maybeStartJob(deploymentId, releaseId, request.options?.autoStart);

      // `channel` (#428) so the CLI can print "Following channel: <c>" without a
      // further lookup — covers both an explicit --channel and one implied by a
      // pinned pre-release version.
      return {
        deploymentId,
        releaseId,
        jobId,
        channel,
        ...(restoreWarnings.length ? { warnings: restoreWarnings } : {}),
      };
    } catch (error) {
      this.logger.error('Failed to create deployment from draft', error as Error, {
        deploymentId,
        draftId: request.draftId,
      });
      throw error;
    }
  }

  async promote(deploymentId: string, request: PromoteRequest): Promise<CreateDeploymentFromDraftResponse> {
    await this.ensureLoaded();
    const deployment = this.requireDeployment(deploymentId);
    // A promote decides which release becomes current and captures the data of
    // the one it replaces; both are meaningless if another job is concurrently
    // moving the same pointer (F10).
    this.assertNotBusy(deploymentId, 'promote');
    const releaseId = crypto.randomUUID();

    this.logger.info('Promoting new release onto deployment', { deploymentId, releaseId, draftId: request.draftId });

    const artifacts = await this.loadFinalizedArtifacts(request.draftId);
    assertReleaseComplete(artifacts);

    // Upgrade skip-guard (#284 Phase 0): reject an illegal version jump — below a
    // `minFromVersion` floor or past a required `waypoint` — BEFORE building or
    // staging the new release, so an unsafe promote fails up front with an
    // actionable next version rather than booting a half-migrated app. Same-version
    // re-promotes, downgrades, and apps with no upgrade metadata pass through.
    const fromVersion = deployment.version;
    const toVersion = artifacts?.manifest.version;
    const guard = checkUpgradePath(fromVersion, toVersion, artifacts?.manifest.upgrade);
    if (!guard.ok) {
      this.logger.warn('Blocked unsafe promote (upgrade skip-guard)', {
        deploymentId,
        fromVersion,
        toVersion,
        code: guard.code,
        suggestedVersion: guard.suggestedVersion,
      });
      throw new ValidationError(guard.message, {
        code: guard.code,
        fromVersion,
        toVersion,
        suggestedVersion: guard.suggestedVersion,
      });
    }

    const { app, version, release } = await this.buildReleaseFromDraft(artifacts, request, deploymentId, releaseId);

    // Reject an unsatisfiable auth requirement before staging the new release, so
    // a promote that switches to a backend-only mode (e.g. forward-auth under
    // HOLA_AUTH_MODE=none) fails up front instead of in the deploy job.
    this.assertAuthProvisionable(artifacts?.manifest.auth, app);
    // Platform floor (spec 015): refuse before the snapshot or anything moves.
    assertPlatformCompat(artifacts?.manifest.minHolaVersion, { appId: app, version });
    // Superseded vulnerable version (spec 024): an explicit older target is a new
    // install of that version, so the same rule applies before anything moves.
    const supersession = enforceSupersession(
      artifacts?.manifest.supersession,
      { allowSuperseded: request.allowSuperseded, allowExploited: request.allowExploited, actor: request.principal },
      { appId: app, logger: this.logger },
    );
    if (supersession) release.supersession = supersession;
    // A DNS name a platform container would resolve to this app: refused
    // before anything is staged, in both isolation modes.
    await this.assertReleaseDnsNamesAllowed(deploymentId, {
      kind: 'artifacts',
      compose: artifacts?.composeOverride,
      manifest: artifacts?.manifest,
    });

    // Grant delta (spec 012, US3, #531): what this upgrade carries, adds and
    // drops. An added grant must be answered — consented or declined — before
    // anything is staged; nothing is silently gained or lost.
    const target: TargetDeclaration = {
      provides: artifacts?.manifest.provides,
      security: artifacts?.manifest.security,
      ingressService: artifacts?.manifest.ingressService ?? app,
      accepts: artifacts?.manifest.accepts,
      mcp: artifacts?.manifest.mcp,
      mcpResolution: artifacts?.manifest.mcpResolution,
    };
    // An MCP answer on a promote is refused up front on a legacy host (D02-3).
    if ((request.mcpConsents ?? []).length > 0 && this.networkIsolationMode() === 'legacy') {
      throw new ValidationError(
        `MCP aggregation needs per-app network isolation, and this host runs HOLA_APP_NETWORK_ISOLATION=legacy. Switch to enforce to consent to MCP endpoints.`,
        { code: 'MCP_LEGACY_ISOLATION' },
      );
    }
    // Consenting to an endpoint the target declares but finalize judged invalid is refused as
    // such (spec, Clarifications 2026-12-17: create, promote or grant → `MCP_ENDPOINT_INVALID`),
    // not as an unknown answer; an id the target does not declare stays `GRANT_ANSWER_UNKNOWN`.
    this.assertMcpAnswersValid(deployment.app, target, request.mcpConsents ?? []);
    // Checked here so the common case fails before anything is staged, and
    // again under the grant lock right before it is recorded (#669).
    assertUpgradeAnswered(deploymentId, computeGrantDelta(heldForPromote(deployment, request), target), request);

    this.releases.set(releaseId, release);

    await this.ensureLayout(deploymentId);
    await this.stageReleaseArtifacts(artifacts, deploymentId, release);
    await this.persistRelease(release);

    // Pre-upgrade snapshot (#284 Phase 1): capture the app data BEFORE switching
    // the release, keyed by the outgoing release so a later data-aware rollback to
    // it restores this exact state.
    //
    // A capture failure now FAILS THE PROMOTE in both cases (#524). It used to
    // fail closed only for `preUpgradeBackup: "required"` and warn otherwise —
    // including when the operator had explicitly passed `snapshot: true`. Those
    // two are not the same requirement expressed twice: `preUpgradeBackup` is
    // the APP PACKAGER's default for everyone who upgrades this app, while
    // `snapshot: true` is THIS operator's instruction for THIS upgrade. An
    // instruction that can be silently declined is not an instruction, and this
    // one composed with the rollback's own silent no-op into the loss the issue
    // describes: ask for a snapshot, get none; later ask for a data-aware
    // rollback, get none, and be told it succeeded. Either half alone still
    // leaves a silent failure, so both are closed.
    //
    // Operator-visible change: an upgrade requested with a snapshot now stops
    // rather than proceeding unprotected. Re-run without the snapshot to accept
    // that risk explicitly.
    //
    // The capture runs under the deployment's lifecycle lock: it executes the
    // app's `backup@1` preHooks in its live containers and tars its data root,
    // which must not interleave with a job doing the same (F10).
    const backupRequired = artifacts?.manifest.upgrade?.preUpgradeBackup === 'required';
    const wantsSnapshot = (backupRequired || request.snapshot === true) && Boolean(deployment.currentReleaseId);

    // Disk preflight (spec 014 FR-042, #573): a snapshot that fills the disk
    // half-way is the worst outcome — refuse before anything is written.
    if (wantsSnapshot) {
      const space = await this.checkDiskSpace();
      if (!space.ok) {
        throw new ValidationError(`${space.message} The upgrade was not started; nothing changed.`, {
          code: 'INSUFFICIENT_DISK',
          path: space.path,
        });
      }
    }

    // Capture, pointer move and job creation happen under ONE hold of the
    // deployment's lifecycle lock (spec 014 FR-019, #538). Before, only the
    // capture was locked: a job dispatched between the capture and the pointer
    // write could start on one release and finish on another. Now no job for
    // this deployment can run while the pointer moves, and the job enqueued
    // here is dispatched only after the lock is released.
    const jobId = await this.jobService.runExclusive(deploymentId, async () => {
      if (wantsSnapshot && deployment.currentReleaseId) {
        const currentReleaseId = deployment.currentReleaseId;
        try {
          await this.capturePreUpgradeSnapshot(deploymentId, currentReleaseId, deployment.version);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new ValidationError(
            backupRequired
              ? `Pre-upgrade snapshot failed and this upgrade requires one (preUpgradeBackup: required): ${msg}`
              : `Pre-upgrade snapshot failed and one was requested (snapshot: true): ${msg}`,
          );
        }
      }

      // Grants are changed by one caller at a time (#669): the delta is
      // computed from the record as it stands NOW, under the grant lock, and
      // recorded before the lock is let go. A grant added or revoked since the
      // check above is part of this delta, and the answers must still cover it
      // (a revoked grant the target needs is asked for again rather than
      // carried back); one that arrives while this runs waits and applies after.
      return this.grantLocks.runExclusive(deploymentId, async () => {
        const grantDelta = computeGrantDelta(heldForPromote(this.requireDeployment(deploymentId), request), target);
        assertUpgradeAnswered(deploymentId, grantDelta, request, { changedSinceRequest: true });

        // What a deploy job that fails before `up` must put back (spec 014
        // FR-003, #647): the release being left, the rollback pointer as it
        // stood before this promote, and the grants held before its answers are
        // recorded (spec 012). Read under the lock, right before the move — and
        // copied, because `before` is the live record the next lines mutate.
        const before = this.requireDeployment(deploymentId);
        const revertBase =
          before.currentReleaseId && before.currentReleaseId !== releaseId
            ? {
                revertToReleaseId: before.currentReleaseId,
                revertPreviousReleaseId: before.previousReleaseId ?? null,
                held: captureGrantState(before),
                historyStart: before.grantHistory?.length ?? 0,
              }
            : undefined;

        const fromReleaseId = before.currentReleaseId !== releaseId ? before.currentReleaseId : undefined;

        // The deploy job is created FIRST, before anything below changes the
        // record (#672), and completed once everything has. It used to be
        // created last, so a server that stopped in between left the pointer
        // on a release no container was created from, with no job to say so:
        // nothing at startup could tell that apart from a promote made with
        // `autoStart: false`. Now the job is the durable record of the
        // promote. It cannot be dispatched while this lock is held; one that
        // a restart finds still marked incomplete is settled by
        // `settleIncompletePointerMove` instead of deploying.
        const profileSwitchBase = fromReleaseId
          ? { fromReleaseId, previousProfiles: [...(before.selectedProfiles ?? [])] }
          : undefined;
        const pending = await this.createPromoteJob(
          deploymentId,
          releaseId,
          request.options?.autoStart,
          revertBase,
          profileSwitchBase,
        );
        // A promote made with `autoStart: false` has no job to be its durable
        // record (#792), so it writes the same incomplete payload as an intent
        // record, settled at startup by `settlePointerMoveIntents` if the
        // server stops before it is cleared below.
        const intent =
          !pending && revertBase
            ? incompletePayload(promoteJobPayload(releaseId, initialRevert(revertBase), profileSwitchBase))
            : undefined;
        if (intent) await this.writePointerMoveIntent(deploymentId, intent);
        try {
          // Atomically switch the active release to the new one, and fit the
          // selected profiles to what it declares (#711).
          await this.promoteRelease(deploymentId, releaseId);
          const previousProfiles = await this.applyReleaseProfiles(deploymentId, fromReleaseId, releaseId);

          // Record the answered delta on the install (spec 012, US3) — after the
          // switch, so a promote that fails earlier leaves the grants untouched.
          // A deploy job that fails before `up` undoes it (`revertUnstartedPromote`).
          const historyMark = await this.recordUpgradeGrants(deploymentId, target, grantDelta, request, releaseId);
          const revert: PromoteRevert | undefined = revertBase && {
            revertToReleaseId: revertBase.revertToReleaseId,
            revertPreviousReleaseId: revertBase.revertPreviousReleaseId,
            revertGrants: { held: revertBase.held, historyStart: revertBase.historyStart, historyMark },
          };

          // Sync the deployment's catalog-derived display fields to the promoted
          // release (see `syncReleaseDisplayFields`).
          await this.syncReleaseDisplayFields(deploymentId, { version, icon: artifacts?.manifest.icon });

          if (pending?.incomplete) {
            await this.completePointerMoveJob(
              pending.id,
              promoteJobPayload(releaseId, revert, fromReleaseId ? { fromReleaseId, previousProfiles } : undefined),
            );
          }
          if (intent) await this.clearPointerMoveIntent(deploymentId);
          return pending?.id;
        } catch (err) {
          // Nothing will complete it: the job must not run a promote that failed here.
          if (pending) await this.jobService.cancelJob(pending.id).catch(() => undefined);
          // Nor may a restart settle it: the same holds for the intent record.
          if (intent) await this.clearPointerMoveIntent(deploymentId).catch(() => undefined);
          throw err;
        }
      });
    });

    return { deploymentId, releaseId, jobId };
  }

  /**
   * Apply an answered upgrade grant delta to the install record and append it
   * to history. Returns the history length right after the append, read before
   * anything is awaited: a grant change that lands while the record is being
   * persisted comes after it, which is what a revert of this promote keys on.
   */
  private async recordUpgradeGrants(
    deploymentId: string,
    target: TargetDeclaration,
    delta: GrantDelta,
    answers: PromoteRequest,
    releaseId: string,
  ): Promise<number> {
    const deployment = this.requireDeployment(deploymentId);
    // The legacy elevated record ends at the first upgrade (FR-026) — for good.
    // Keyed only on its release id, it would otherwise come back to life on a
    // rollback to that release, overriding whatever this upgrade's answers were
    // (a DECLINED privilege would run again). Every such grant is in `delta`
    // as added (answered) or removed (dropped and recorded).
    const hadLegacyElevated = deployment.legacyElevated !== undefined;
    delete deployment.legacyElevated;
    if (!delta.carried.length && !delta.added.length && !delta.removed.length && !answers.mcpConsents?.length) {
      const mark = deployment.grantHistory?.length ?? 0;
      if (hadLegacyElevated) {
        this.deployments.set(deploymentId, deployment);
        await this.persistDeployment(deployment);
      }
      return mark;
    }
    const applied = applyUpgradeGrants(heldForPromote(deployment, answers), target, delta, answers, {
      at: new Date().toISOString(),
      principal: answers.principal,
      releaseId,
      allocateMcpTargetId: (endpointId, service, priorTargetId) =>
        this.allocateMcpTarget(deploymentId, endpointId, service, priorTargetId),
    });
    // An endpoint a release dropped and did not ask for again keeps no id: it is retired for good.
    const ledger = this.mcpRuntime?.targetLedger;
    if (ledger) {
      const kept = new Set(applied.mcpConsents.map((c) => c.endpointId));
      const declared = new Set(declaredMcpEndpoints({ accepts: target.accepts, mcp: target.mcp }).map((e) => e.id));
      for (const g of delta.removed) {
        if (g.kind !== 'mcp') continue;
        const endpointId = g.id.slice('mcp:'.length);
        if (kept.has(endpointId)) continue;
        // A changed endpoint is asked again under the same id (D02-3); only one the release dropped retires.
        if (declared.has(endpointId)) ledger.reserve(deploymentId, endpointId);
        else ledger.retireEndpoint(deploymentId, endpointId, 'endpoint-dropped');
      }
    }
    if (applied.mcpEnabled) deployment.mcpEnabled = true;
    else delete deployment.mcpEnabled;
    if (applied.mcpConsents.length) deployment.mcpConsents = applied.mcpConsents;
    else delete deployment.mcpConsents;
    if (applied.grantedContracts.length) {
      deployment.grantedContracts = applied.grantedContracts;
      deployment.grantedPrivileges = grantKindsFor(applied.grantedContracts, this.contractTable);
    } else {
      delete deployment.grantedContracts;
      delete deployment.grantedPrivileges;
    }
    // The legacy apps-data stamp never survives an upgrade (FR-033): it was
    // either answered as the backup role, declined, or is no longer asked for.
    delete deployment.legacyGrantedPrivileges;
    if (applied.grantedElevated.length) deployment.grantedElevated = applied.grantedElevated;
    else delete deployment.grantedElevated;
    deployment.grantHistory = [...(deployment.grantHistory ?? []), ...applied.history];
    const mark = deployment.grantHistory.length;
    this.deployments.set(deploymentId, deployment);
    await this.persistDeployment(deployment);
    return mark;
  }

  /**
   * The active release's grant-relevant declaration: provider roles, elevated
   * permissions and the ingress service. Base: none (no releases on disk);
   * RealDeploymentService reads the active manifest.
   */
  protected async readActiveDeclaration(deployment: EnhancedDeploymentDetail): Promise<TargetDeclaration | undefined> {
    void deployment;
    return undefined;
  }

  /**
   * Grant provider roles and/or elevated permissions the active release
   * declares but the deployment does not hold (spec 012, FR-034). Each grant is
   * recorded in history; a running deployment is re-applied by a queued restart.
   * Refuses (400 `GRANT_NOT_DECLARED`) anything the release does not declare —
   * consent answers a declaration, it never creates one.
   */
  async addGrants(
    deploymentId: string,
    request: AddDeploymentGrantsRequest,
    principal?: string,
  ): Promise<DeploymentGrantChangeResponse> {
    await this.ensureLoaded();
    this.requireDeployment(deploymentId);
    return this.grantLocks.runExclusive(deploymentId, () => this.addGrantsLocked(deploymentId, request, principal));
  }

  private async addGrantsLocked(
    deploymentId: string,
    request: AddDeploymentGrantsRequest,
    principal?: string,
  ): Promise<DeploymentGrantChangeResponse> {
    const deployment = this.requireDeployment(deploymentId);
    const target = await this.readActiveDeclaration(deployment);
    const grants = [...new Set(request.grants ?? [])];
    const elevated = [...new Set(request.elevatedConsents ?? [])];
    const mcpIds = [...new Set(request.mcpConsents ?? [])];
    if (grants.length === 0 && elevated.length === 0 && mcpIds.length === 0) {
      throw new ValidationError(
        'Name at least one grant (grants), elevated permission (elevatedConsents) or MCP endpoint (mcpConsents) to grant.',
        { code: 'GRANT_NOT_DECLARED' },
      );
    }
    if (!target) {
      throw new ValidationError(`Deployment ${deploymentId} has no readable active release; nothing can be granted.`, {
        code: 'GRANT_NOT_DECLARED',
      });
    }
    const declaredRefs = new Set(providerGrantsFor(target.provides).map((g) => g.ref));
    const declaredElevated = declaredElevatedGrants(target.security, target.ingressService);
    const notDeclared = [
      ...grants.filter((g) => !declaredRefs.has(g)),
      ...unknownElevatedConsents(declaredElevated, elevated),
    ];
    if (notDeclared.length > 0) {
      throw new ValidationError(
        `The active release of ${deploymentId} does not declare ${notDeclared.map((g) => `'${g}'`).join(', ')}; only a declared grant can be granted.`,
        { code: 'GRANT_NOT_DECLARED', grants: notDeclared },
      );
    }

    this.assertMcpConsentable(deployment.app, target, mcpIds);

    const at = new Date().toISOString();
    const releaseId = deployment.currentReleaseId;
    const history: GrantHistoryEntry[] = [];
    const entry = (action: GrantHistoryEntry['action'], grant: string, kinds?: string[]): GrantHistoryEntry => ({
      at,
      action,
      grant,
      ...(kinds?.length ? { kinds } : {}),
      ...(principal ? { principal } : {}),
      ...(releaseId ? { releaseId } : {}),
    });

    const heldContracts = new Set(deployment.grantedContracts ?? []);
    const newContracts = grants.filter((g) => !heldContracts.has(g));
    for (const ref of newContracts) history.push(entry('consented', ref, grantKindsFor([ref], this.contractTable)));
    if (newContracts.length) {
      deployment.grantedContracts = [...heldContracts, ...newContracts];
      deployment.grantedPrivileges = grantKindsFor(deployment.grantedContracts, this.contractTable);
      // A consented backup role supersedes the self-declared legacy access (F06).
      if (deployment.legacyGrantedPrivileges?.length) {
        history.push(entry('dropped', LEGACY_APPS_DATA_GRANT, deployment.legacyGrantedPrivileges));
        delete deployment.legacyGrantedPrivileges;
      }
    }

    const heldIds = new Set((deployment.grantedElevated ?? []).map((g) => g.id));
    const newElevated = elevated.filter((id) => !heldIds.has(id));
    if (newElevated.length) {
      const records = elevatedGrantRecords(declaredElevated, newElevated, { at, by: principal, releaseId });
      deployment.grantedElevated = [...(deployment.grantedElevated ?? []), ...records];
      for (const r of records) history.push(entry('consented', r.id, [r.type]));
      // A consent supersedes the matching legacy record for this release.
      if (deployment.legacyElevated) {
        const remaining = deployment.legacyElevated.grants.filter(
          (g) => !newElevated.includes(elevatedGrantId(g.type, g.service)),
        );
        if (remaining.length) deployment.legacyElevated = { ...deployment.legacyElevated, grants: remaining };
        else delete deployment.legacyElevated;
      }
    }

    // MCP endpoints (spec 002, D02-3): an equal-snapshot consent already held is
    // a no-op; a changed one is a fresh consent that keeps its target id.
    let mcpChanged = false;
    const mcpAudit: import('./mcp/types').McpAuditInput[] = [];
    if (mcpIds.length) {
      const heldMcp = deployment.mcpConsents ?? [];
      const fresh = this.buildMcpConsents(deploymentId, target, mcpIds, heldMcp, {
        at,
        by: principal,
        releaseId: releaseId ?? '',
      });
      const next = [...heldMcp];
      for (const c of fresh) {
        const i = next.findIndex((h) => h.endpointId === c.endpointId);
        if (i >= 0 && sameMcpSnapshot(next[i]!.snapshot, c.snapshot)) continue;
        if (i >= 0) next[i] = c;
        else next.push(c);
        history.push(entry('consented', mcpGrantId(c.endpointId), [c.snapshot.authMode]));
        mcpAudit.push({
          action: 'grant.mcp-consent',
          ...(principal ? { by: principal } : {}),
          target: `${deploymentId}/${c.endpointId}`,
          outcome: 'ok',
        });
        mcpChanged = true;
      }
      if (mcpChanged || !deployment.mcpEnabled) {
        deployment.mcpEnabled = true;
        deployment.mcpConsents = next;
      }
    }

    if (history.length === 0) return { deploymentId, outcome: 'unchanged' };
    deployment.grantHistory = [...(deployment.grantHistory ?? []), ...history];
    // An MCP-only change re-attaches a channel, it never restarts the app.
    if (history.every((h) => h.grant.startsWith('mcp:'))) {
      const committedMcp = await this.commitMcpGrantChange(deployment);
      for (const event of mcpAudit) await this.auditMcp(event);
      return committedMcp;
    }
    const committed = await this.commitGrantChange(deployment);
    for (const event of mcpAudit) await this.auditMcp(event);
    if (mcpChanged) this.scheduleMcpReconcile(deploymentId);
    return committed;
  }

  /**
   * Persist an MCP-only grant change and ask for one reconcile pass. It never
   * queues a restart (the app's containers do not change) and never waits for
   * Docker: the handler only records the decision (constitution III).
   */
  private async commitMcpGrantChange(deployment: EnhancedDeploymentDetail): Promise<DeploymentGrantChangeResponse> {
    deployment.lastUpdated = new Date().toISOString();
    this.deployments.set(deployment.id, deployment);
    await this.persistDeployment(deployment);
    this.scheduleMcpReconcile(deployment.id);
    // A stopped (or never-started) app has no running service for the gateway to reach:
    // the job that starts it attaches the channel after its `up`.
    const outcome = isStopped(deployment) || !deployment.currentReleaseId ? 'next-start' : 'applied';
    return { deploymentId: deployment.id, outcome };
  }

  /**
   * Revoke one held grant (spec 012, FR-034): a provider role (`backup@1`), a
   * consented elevated permission (`privileged:<svc>`), the legacy self-declared
   * data access (`legacy:apps-data`) or a legacy elevated record
   * (`legacy:<type>:<svc>`). Recorded in history; a running deployment is
   * re-applied without it. 404 `GRANT_NOT_HELD` for anything not held.
   */
  async revokeGrant(deploymentId: string, grantId: string, principal?: string): Promise<DeploymentGrantChangeResponse> {
    await this.ensureLoaded();
    this.requireDeployment(deploymentId);
    return this.grantLocks.runExclusive(deploymentId, () => this.revokeGrantLocked(deploymentId, grantId, principal));
  }

  async disableMcp(deploymentId: string, principal?: string): Promise<DeploymentGrantChangeResponse> {
    return this.revokeGrant(deploymentId, MCP_ALL_GRANTS, principal);
  }

  private async revokeGrantLocked(
    deploymentId: string,
    grantId: string,
    principal?: string,
  ): Promise<DeploymentGrantChangeResponse> {
    const deployment = this.requireDeployment(deploymentId);
    const at = new Date().toISOString();
    const releaseId = deployment.currentReleaseId;
    const record = (kinds?: string[]): GrantHistoryEntry => ({
      at,
      action: 'revoked',
      grant: grantId,
      ...(kinds?.length ? { kinds } : {}),
      ...(principal ? { principal } : {}),
      ...(releaseId ? { releaseId } : {}),
    });

    let entry: GrantHistoryEntry | undefined;
    let mcpOnly = false;
    const extraEntries: GrantHistoryEntry[] = [];
    if (grantId === MCP_ALL_GRANTS) {
      // Disable MCP aggregation: one `mcp:*` entry, then one `revoked` per consent.
      if (deployment.mcpEnabled) {
        entry = record();
        for (const c of deployment.mcpConsents ?? [])
          extraEntries.push({ ...record([c.snapshot.authMode]), grant: mcpGrantId(c.endpointId) });
        delete deployment.mcpEnabled;
        delete deployment.mcpConsents;
        mcpOnly = true;
      }
    } else if (grantId.startsWith('mcp:')) {
      const endpointId = grantId.slice('mcp:'.length);
      const held = deployment.mcpConsents?.find((c) => c.endpointId === endpointId);
      if (held) {
        entry = record([held.snapshot.authMode]);
        const remaining = (deployment.mcpConsents ?? []).filter((c) => c !== held);
        if (remaining.length) deployment.mcpConsents = remaining;
        else delete deployment.mcpConsents;
        mcpOnly = true;
      }
    } else if (grantId === LEGACY_APPS_DATA_GRANT) {
      if (deployment.legacyGrantedPrivileges?.length) {
        entry = record(deployment.legacyGrantedPrivileges);
        delete deployment.legacyGrantedPrivileges;
      }
    } else if (grantId.startsWith('legacy:')) {
      const id = grantId.slice('legacy:'.length);
      const legacy = deployment.legacyElevated;
      const match = legacy?.grants.find((g) => elevatedGrantId(g.type, g.service) === id);
      if (legacy && match) {
        entry = record([match.type]);
        const remaining = legacy.grants.filter((g) => g !== match);
        if (remaining.length) deployment.legacyElevated = { ...legacy, grants: remaining };
        else delete deployment.legacyElevated;
      }
    } else if ((deployment.grantedContracts ?? []).includes(grantId)) {
      entry = record(grantKindsFor([grantId], this.contractTable));
      const remaining = (deployment.grantedContracts ?? []).filter((r) => r !== grantId);
      if (remaining.length) {
        deployment.grantedContracts = remaining;
        deployment.grantedPrivileges = grantKindsFor(remaining, this.contractTable);
      } else {
        delete deployment.grantedContracts;
        delete deployment.grantedPrivileges;
      }
    } else {
      const held = deployment.grantedElevated?.find((g) => g.id === grantId);
      if (held) {
        entry = record([held.type]);
        const remaining = (deployment.grantedElevated ?? []).filter((g) => g.id !== grantId);
        if (remaining.length) deployment.grantedElevated = remaining;
        else delete deployment.grantedElevated;
      }
    }
    if (!entry) {
      const notHeld = new NotFoundError(`Deployment ${deploymentId} does not hold '${grantId}'.`);
      notHeld.code = 'GRANT_NOT_HELD';
      throw notHeld;
    }
    deployment.grantHistory = [...(deployment.grantHistory ?? []), entry, ...extraEntries];
    const committed = await (mcpOnly ? this.commitMcpGrantChange(deployment) : this.commitGrantChange(deployment));
    if (grantId === MCP_ALL_GRANTS)
      await this.auditMcp({
        action: 'grant.mcp-disable',
        ...(principal ? { by: principal } : {}),
        target: deploymentId,
        outcome: 'ok',
      });
    else if (grantId.startsWith('mcp:'))
      await this.auditMcp({
        action: 'grant.mcp-revoke',
        ...(principal ? { by: principal } : {}),
        target: `${deploymentId}/${grantId.slice('mcp:'.length)}`,
        outcome: 'ok',
      });
    return committed;
  }

  /** Persist a grant change and, for a running deployment, queue the restart that re-applies it. */
  private async commitGrantChange(deployment: EnhancedDeploymentDetail): Promise<DeploymentGrantChangeResponse> {
    deployment.lastUpdated = new Date().toISOString();
    this.deployments.set(deployment.id, deployment);
    await this.persistDeployment(deployment);
    // Re-apply whenever containers may be up — not only when `running`. A
    // deployment mid-job (`installing`/`updating`) has already materialized
    // with the OLD grants and will start containers holding them, and an
    // `error` one can still have containers running; without a queued restart
    // a revoked privilege would keep running indefinitely. Jobs serialize per
    // deployment, so this restart runs after the one in flight.
    if (deployment.status === 'stopped' || !deployment.currentReleaseId)
      return { deploymentId: deployment.id, outcome: 'next-start' };
    const { jobId } = await this.queueAction(deployment, 'restart', 'grants');
    return { deploymentId: deployment.id, ...(jobId ? { jobId } : {}), outcome: 'restart-queued' };
  }

  /**
   * Create a promote's deploy job before the promote changes anything (#672),
   * unless autoStart was disabled. When there is a release to go back to, the
   * job is created INCOMPLETE: it names what it would restore, with the grant
   * history as it stands now, and `pointerMoveIncomplete` until
   * {@link completePointerMoveJob} replaces the payload with the final one. With
   * nothing to go back to, the payload is final from the start.
   */
  private async createPromoteJob(
    deploymentId: string,
    releaseId: string,
    autoStart: boolean | undefined,
    revertBase:
      | { revertToReleaseId: string; revertPreviousReleaseId: string | null; held: GrantState; historyStart: number }
      | undefined,
    profileSwitch: ReleaseProfileSwitch | undefined,
  ): Promise<{ id: string; incomplete: boolean } | undefined> {
    if (autoStart === false) return undefined;
    const revert = revertBase && initialRevert(revertBase);
    const payload = promoteJobPayload(releaseId, revert, profileSwitch);
    const job = await this.jobService.createJob({
      type: 'start',
      deploymentId,
      payload: revert ? incompletePayload(payload) : payload,
    });
    this.logger.info('Deployment job created', { deploymentId, releaseId, jobId: job.id });
    return { id: job.id, incomplete: Boolean(revert) };
  }

  /**
   * Give a promote's or rollback's job its final payload, which also clears
   * `pointerMoveIncomplete` (#672, #792).
   */
  private async completePointerMoveJob(jobId: string, payload: Record<string, unknown>): Promise<void> {
    // The job is dispatched only once the caller's lock is released, so it is
    // still queued here; anything else means it can no longer be completed.
    if ((await this.jobService.replacePendingPayload?.(jobId, payload)) === false) {
      const what = payload.action === 'rollback' ? 'rollback' : 'promote';
      throw new ServiceError(
        `The job ${jobId} started before its ${what} was recorded; the ${what} was not completed.`,
      );
    }
  }

  /**
   * Durable record of a pointer move that has no job (#792): a promote made
   * with `autoStart: false`. Written before the pointer moves, cleared once the
   * promote is recorded; one a restart finds is settled by
   * `settlePointerMoveIntents`. The in-memory service keeps nothing across a
   * restart, so it has nothing to write.
   */
  protected async writePointerMoveIntent(deploymentId: string, payload: Record<string, unknown>): Promise<void> {
    void deploymentId;
    void payload;
  }
  protected async clearPointerMoveIntent(deploymentId: string): Promise<void> {
    void deploymentId;
  }

  /** Create a start job for a (re)deployment unless autoStart was disabled. */
  private async maybeStartJob(
    deploymentId: string,
    releaseId: string,
    autoStart?: boolean,
    revert?: PromoteRevert,
    profileSwitch?: ReleaseProfileSwitch,
  ): Promise<string | undefined> {
    if (autoStart === false) {
      return undefined;
    }
    const job = await this.jobService.createJob({
      type: 'start',
      deploymentId,
      payload: { releaseId, action: 'deploy', ...(revert ?? {}), ...(profileSwitch ?? {}) },
    });
    this.logger.info('Deployment job created', { deploymentId, releaseId, jobId: job.id });
    return job.id;
  }

  async listDeployments(request: GetDeploymentsRequest): Promise<GetDeploymentsResponse> {
    await this.ensureLoaded();
    this.logger.info('Listing deployments', { request });
    const all = Array.from(this.deployments.values());

    if (request.prerelease) {
      // US5 (spec 005): filter by status/`q` first, then enrich EVERY
      // remaining item (bounded by host-scale deployment count, catalog-cache
      // reads keyed per source::app) so `versionChannel` is known before the
      // prerelease keep, THEN paginate — otherwise a naive filter-after-page
      // would under-fill pages (research.md R7). The default path below is
      // unchanged: paginate first, enrich only the current page.
      const filtered = filterDeployments(all, request);
      const items = filtered.map(toListItem);
      await this.enrichUpdateInfo(items);
      const kept = items.filter(isPrereleaseItem);
      const page = paginateListItems(kept, request);
      this.attachSignatures(page.items);
      return page;
    }

    const page = filterAndPaginateDeployments(all, request);
    await this.enrichUpdateInfo(page.items);
    this.attachSignatures(page.items);
    return page;
  }

  async listDeploymentNames(): Promise<DeploymentNameEntry[]> {
    await this.ensureLoaded();
    return Array.from(this.deployments.values(), (d) => ({ id: d.id, name: d.name, app: d.app, status: d.status }));
  }

  /** Spec 013: each item's verdict is its ACTIVE release's recorded one. */
  private attachSignatures(items: Array<{ id: string; signature?: DeploymentSignature }>): void {
    for (const item of items) {
      const releaseId = this.deployments.get(item.id)?.currentReleaseId;
      item.signature = toDeploymentSignature(releaseId ? this.releases.get(releaseId)?.signature : undefined);
    }
  }

  private activeSupplyChain(deploymentId: string) {
    const releaseId = this.deployments.get(deploymentId)?.currentReleaseId;
    return releaseId ? this.releases.get(releaseId)?.supplyChain : undefined;
  }

  /**
   * The stored record of the active release, trust fingerprint included, for the
   * SBOM download (server-internal; never serialized).
   */
  async getSupplyChainRecord(deploymentId: string): Promise<BundleSupplyChainRecord | undefined> {
    await this.ensureLoaded();
    this.requireDeployment(deploymentId);
    return this.activeSupplyChain(deploymentId);
  }

  /** A release's stored compose text; the base store keeps none. */
  protected async releaseComposeText(deploymentId: string, releaseId: string | undefined): Promise<string | undefined> {
    void deploymentId;
    void releaseId;
    return undefined;
  }

  /** The app network isolation mode in force (spec 012); RealDeploymentService resolves it once at start-up. */
  networkIsolationMode(): NetworkIsolationMode {
    return resolveIsolationMode().mode;
  }

  /** Why isolation is not in force for this app yet (#848); only the real service moves apps. */
  protected isolationNotInForce(deploymentId: string): NetworkIsolationNotInForce | undefined {
    void deploymentId;
    return undefined;
  }

  async getDeployment(deploymentId: string): Promise<GetDeploymentResponse> {
    await this.ensureLoaded();
    this.logger.info('Getting deployment', { deploymentId });
    const deployment = this.requireDeployment(deploymentId);
    const detail = toDetailResponse(deployment);
    this.attachSignatures([detail]);
    // Spec 023: the ACTIVE release's record, marked against what it actually runs.
    detail.supplyChain = toDeploymentSupplyChain(
      this.activeSupplyChain(deploymentId),
      currentTrust(),
      await this.releaseComposeText(deploymentId, deployment.currentReleaseId),
    );
    const contracts = await this.readDeploymentContracts(deployment);
    if (Object.keys(contracts).length > 0) detail.contracts = contracts;
    const siblings = this.deploymentSiblings(deployment);
    if (siblings) detail.siblings = siblings;
    // Spec 012 FR-010: the mode is host-wide, but the detail must say when
    // isolation is off — the operator reading one app is the one who needs to know.
    const notInForce = this.isolationNotInForce(deploymentId);
    detail.networkIsolation = { mode: this.networkIsolationMode(), ...(notInForce ? { notInForce } : {}) };
    await this.enrichUpdateInfo([detail]);
    // What a default rollback would do (#584), for the dashboard's rollback
    // dialog: the same assessment `rollback` refuses on, so the two cannot
    // disagree. Best-effort — a failure here must not fail the detail read.
    const rollbackTargetId = await this.defaultRollbackTargetId(deploymentId, deployment.currentReleaseId);
    if (rollbackTargetId) {
      try {
        detail.rollbackTarget = await this.assessRollback(deployment, rollbackTargetId);
        // Spec 024: from summaries already stored on this deployment — a detail read never pulls.
        const supersession = await this.assessReleaseSupersession(deployment, rollbackTargetId, { allowPull: false });
        if (supersession) detail.rollbackTarget.supersession = supersession;
      } catch (err) {
        this.logger.warn('Could not assess the rollback target', { deploymentId, error: String(err) });
      }
    }
    return detail;
  }

  /**
   * The app's other live copies, for the detail's instance label (#433).
   *
   * Base: none — RealDeploymentService derives them from the loaded deployment
   * set. Derived at read time rather than persisted: `instanceReason` records
   * which install the guard permitted (an install-time audit fact, always on the
   * copy installed second), which mislabels the pair when the channel copy went
   * in first. The siblings are live, so both copies read correctly either way.
   */
  protected deploymentSiblings(deployment: EnhancedDeploymentDetail): GetDeploymentResponse['siblings'] {
    void deployment;
    return undefined;
  }

  /**
   * The contract roles one install fills, read from its active release.
   *
   * Base: none — the in-memory service has no releases on disk. RealDeploymentService
   * overrides it. Kept as a seam (rather than reading the manifest inline) so the
   * rollup below is one implementation both services share.
   */
  protected async readDeploymentContracts(deployment: EnhancedDeploymentDetail): Promise<DeploymentContracts> {
    void deployment;
    return {};
  }

  async getContracts(): Promise<GetContractsResponse> {
    await this.ensureLoaded();
    const entries = [];
    for (const deployment of this.deployments.values()) {
      entries.push({
        deployment: {
          deploymentId: deployment.id,
          name: deployment.name,
          app: deployment.app,
          icon: deployment.icon,
          status: deployment.status,
        },
        contracts: await this.readDeploymentContracts(deployment),
      });
    }
    return { items: buildContractRollup(entries, await this.brokerActivity(), this.mcpService?.providerStatus()) };
  }

  /**
   * Broker bookkeeping to hang off the rollup. Empty in the base/mock service,
   * which runs no broker — a row simply carries no `activity`, rather than one
   * claiming a provider has never announced a backup on a host where announcing
   * isn't a thing.
   */
  protected async brokerActivity(): Promise<Record<string, ContractBrokerActivity | undefined>> {
    return {};
  }

  async getUpdateCheck(deploymentId: string): Promise<GetDeploymentUpdateCheckResponse> {
    await this.ensureLoaded();
    this.logger.info('Update-check for deployment', { deploymentId });
    const detail = toDetailResponse(this.requireDeployment(deploymentId));
    // Reuse the cheap #284 signal for installed/latest/updateAvailable, then let
    // the (real) service layer add the target-bundle richness on top.
    await this.enrichUpdateInfo([detail]);
    return this.buildUpdateCheck(detail);
  }

  /**
   * Assemble the update-check payload from an already-enriched detail. Base:
   * the cheap signal only (no bundle pull, so no breaking/path/backup richness —
   * the mock/in-memory service has no catalog). RealDeploymentService overrides
   * it to pull the target bundle's `upgrade` metadata.
   */
  protected async buildUpdateCheck(detail: GetDeploymentResponse): Promise<GetDeploymentUpdateCheckResponse> {
    return {
      installedVersion: detail.version,
      latestVersion: detail.latestVersion,
      updateAvailable: !!detail.updateAvailable,
      channel: detail.channel,
      latestVersionChannel: detail.latestVersionChannel,
      versionChannel: detail.versionChannel,
    };
  }

  async getPushTargets(deploymentId: string): Promise<GetDeploymentPushTargetsResponse> {
    await this.ensureLoaded();
    this.requireDeployment(deploymentId);
    return this.buildPushTargets(deploymentId);
  }

  /**
   * Resolve the active release's `push` block against the deployment's data
   * root. Base: no targets — the in-memory/mock service has no releases on disk
   * and no app data root. RealDeploymentService overrides it.
   */
  protected async buildPushTargets(deploymentId: string): Promise<GetDeploymentPushTargetsResponse> {
    void deploymentId;
    return { targets: [] };
  }

  async runPushHook(deploymentId: string, targetId: string): Promise<PostDeploymentPushHookResponse> {
    await this.ensureLoaded();
    this.requireDeployment(deploymentId);
    const { targets } = await this.getPushTargets(deploymentId);
    // An unknown target id is a client error, not a failed hook — the CLI
    // resolved it from this same listing, so a mismatch means stale input.
    if (!targets.some((t) => t.id === targetId)) {
      throw new NotFoundError(`Push target '${targetId}' is not declared by deployment ${deploymentId}`);
    }
    return this.executePushHook(deploymentId, targetId);
  }

  /** Base: nothing to exec against. RealDeploymentService overrides it. */
  protected async executePushHook(deploymentId: string, targetId: string): Promise<PostDeploymentPushHookResponse> {
    void deploymentId;
    void targetId;
    return { ok: true };
  }

  /**
   * Base: no containers to exec in, so no app participates. Real overrides.
   *
   * The caller id is accepted and ignored here, exactly as
   * `assertProviderAllowed` is a no-op in this class: the in-memory/mock
   * service reads no manifests, so it cannot tell a provider from anything
   * else, and enforcing a guess would make unrelated mock-based tests fail for
   * reasons that have nothing to do with them. Every enforcing implementation
   * is in RealDeploymentService below.
   */
  async prepareContractBackup(callerDeploymentId: string): Promise<ContractBackupPrepareResponse> {
    void callerDeploymentId;
    return { apps: [], participations: [] };
  }

  /** Base: nothing was prepared, so there is nothing to clean up. Real overrides. */
  async finalizeContractBackup(callerDeploymentId: string): Promise<ContractBackupFinalizeResponse> {
    void callerDeploymentId;
    return { ok: true, results: [] };
  }

  /** Base: no manifests to read a `provides` role from, so permissive. Real overrides. */
  async assertContractProvider(callerDeploymentId: string, contractRef: string): Promise<void> {
    void callerDeploymentId;
    void contractRef;
  }

  /** Base: no restore broker exists (mock/in-memory). Real overrides. */
  async publishRestoreIndex(
    callerDeploymentId: string,
    entries: RestoreIndexEntry[],
  ): Promise<{ ok: true; count: number }> {
    void callerDeploymentId;
    return { ok: true, count: entries.length };
  }

  async pollRestoreRequests(
    callerDeploymentId: string,
  ): Promise<{ requests: RestoreRequestForProvider[]; reindex: boolean }> {
    void callerDeploymentId;
    return { requests: [], reindex: false };
  }

  async claimRestoreRequest(callerDeploymentId: string, requestId: string): Promise<{ ok: true }> {
    void callerDeploymentId;
    throw new NotFoundError(`Restore request not found: ${requestId}`);
  }

  async completeRestoreRequest(
    callerDeploymentId: string,
    requestId: string,
    outcome: 'completed' | 'failed',
    reason?: string,
  ): Promise<{ ok: true }> {
    void callerDeploymentId;
    void outcome;
    void reason;
    throw new NotFoundError(`Restore request not found: ${requestId}`);
  }

  /**
   * Annotate deployment responses with catalog update availability (#284):
   * `latestVersion` + `updateAvailable` from the catalog. Default no-op (the
   * in-memory/mock service has no catalog); RealDeploymentService overrides it.
   */
  protected async enrichUpdateInfo(
    items: Array<{
      id?: string;
      app: string;
      version?: string;
      latestVersion?: string;
      updateAvailable?: boolean;
      channel?: string;
      latestVersionChannel?: string;
      versionChannel?: string;
      multiInstance?: boolean;
    }>,
  ): Promise<void> {
    void items;
  }

  async updateDeployment(deploymentId: string, request: PatchDeploymentRequest): Promise<PatchDeploymentResponse> {
    await this.ensureLoaded();
    const deployment = this.requireDeployment(deploymentId);

    this.logger.info('Updating deployment', { deploymentId, request });

    if (request.env) {
      // In a real implementation, this would trigger a new release
      this.logger.info('Environment variables updated', { deploymentId, envCount: request.env.length });
    }

    if (request.systemOverrides) {
      this.logger.info('System overrides updated', { deploymentId, overrides: request.systemOverrides });
    }

    // #428: change the channel this deployment follows. A metadata write
    // only — never a job (Constitution III) — and the running version is
    // untouched. Warn (don't block) when it makes two copies of the app share
    // a channel; the base/mock service has no manifest to check
    // `multiInstance` against, so it assumes single-instance (permissive: a
    // false-positive warning here never blocks the change).
    let warnings: string[] | undefined;
    if (request.channel !== undefined) {
      assertValidChannelName(request.channel);
      const already = [...this.deployments.values()].some(
        (d) => d.id !== deploymentId && d.app === deployment.app && (d.channel ?? STABLE_CHANNEL) === request.channel,
      );
      if (already) {
        warnings = [
          `Another single-instance copy of '${deployment.app}' already follows channel '${request.channel}'.`,
        ];
      }
      deployment.channel = request.channel;
    }

    deployment.lastUpdated = new Date().toISOString();
    this.deployments.set(deploymentId, deployment);
    await this.persistDeployment(deployment);

    return { ok: true, ...(warnings ? { warnings } : {}) };
  }

  async deleteDeployment(deploymentId: string, options?: { force?: boolean }): Promise<void | DeleteDeploymentResult> {
    await this.ensureLoaded();
    const force = options?.force === true;
    // Capture the live record up front so its provisioned-auth ref is available
    // for teardown before in-memory/storage state is removed.
    this.requireDeployment(deploymentId);

    // Uninstall destroys data, so it is one of the operations that REFUSES to
    // queue behind in-flight work rather than running after it (F10): the
    // operator decided to delete against a state a running promote is about to
    // change. `force` skips the check — a wedged job is exactly what it is for.
    if (!force) this.assertNotBusy(deploymentId, 'delete');

    // Nothing may run for this deployment again: drop queued jobs (one that
    // outlived its record falls through to the simulated executor and reports
    // `completed` having done nothing) and flag any running one.
    await this.jobService.discardDeploymentJobs(deploymentId);

    // The removal itself holds the deployment's lifecycle lock — delete is the
    // work the finding singles out as bypassing the queue, so it takes the same
    // lock the queue's dispatcher does. `force` deliberately does NOT wait for
    // it: a stuck job holds the lock indefinitely, and an operator cannot be
    // left with an unremovable deployment.
    if (force) return this.performDelete(deploymentId, true);
    return this.jobService.runExclusive(deploymentId, () => this.performDelete(deploymentId, false));
  }

  private async performDelete(deploymentId: string, force: boolean): Promise<void | DeleteDeploymentResult> {
    // Re-read under the lock: the record may have gone while we waited.
    const deployment = this.deployments.get(deploymentId);
    if (!deployment) return;
    const tsSetting = deployment.tailscaleIngress;
    const warnings: string[] = [];

    // Private ingress (spec 010): sign the device out BEFORE its container goes
    // (best effort, bounded; skipped under force, which exists for a wedged stack).
    let tsSignedOut = false;
    if (tsSetting && !force) {
      tsSignedOut = await this.tsOffboard(deploymentId, tsSetting);
    }

    this.logger.info('Deleting deployment', { deploymentId, force });

    // Tear down running containers synchronously, in-line, BEFORE we remove the
    // runtime directory below. Previously this enqueued a fire-and-forget `stop`
    // job and returned immediately; the job's `docker compose down` then raced
    // `removeStorage` and frequently ran after the compose file was already
    // deleted. That failure path re-persisted the (already removed) deployment
    // with status `error`, leaving a stuck tombstone after a "successful"
    // uninstall. Running the teardown here guarantees compose-down sees the file
    // and that no late job can resurrect the record.
    //
    // A failure now ABORTS the delete (F09) instead of being logged and stepped
    // over: every line below removes something, and the deployment record is
    // what makes the containers findable again. Retaining it is the
    // "recoverable deployment state on failure" the finding asks for.
    try {
      await this.teardownContainers(deploymentId, { force });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn('Failed to stop deployment before deletion', { deploymentId, error: message });
      if (!force) {
        // Private ingress (spec 010): the sign-out above has to happen while the
        // companion still runs, so it precedes the stop that just failed. The
        // refusal must say so — the deployment is kept, but its tailnet identity
        // is not, and status alone would not explain why.
        const tsNote =
          tsSetting && tsSignedOut
            ? ` Its private Tailscale ingress device '${tsSetting.nodeName}' was already signed out before the stop ` +
              `failed; if you keep this app, supply a new credential (hola tailscale login) to restore private access.`
            : '';
        this.tsInvalidate(deploymentId);
        throw new ConflictError(
          `Refusing to uninstall '${deployment.name}': its containers could not be stopped, and removing its data ` +
            `while they are running risks corrupting it. Stop the app and retry, or uninstall with force to remove ` +
            `the deployment anyway (this can leave orphaned containers). Cause: ${message}${tsNote}`,
          { code: 'TEARDOWN_FAILED', deploymentId },
        );
      }
    }

    // Private ingress: the state volume and networks outlive `compose down` (named
    // volumes are never removed by it); remove them, force or not (spec 010, FR-026).
    if (tsSetting) {
      await this.tsRemoveLocalState(deploymentId);
      warnings.push(this.tsRemovalMessage(tsSetting.nodeName, tsSignedOut));
    }

    // Tear down auth artifacts (OIDC client, etc.). Must never block deletion:
    // a failure leaves an orphan that is logged for manual cleanup.
    try {
      await this.onDeprovision(deployment);
    } catch (error) {
      this.logger.warn('Failed to deprovision auth artifacts; continuing with delete', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    this.deployments.delete(deploymentId);

    for (const [releaseId, release] of this.releases.entries()) {
      if (release.deploymentId === deploymentId) {
        this.releases.delete(releaseId);
      }
    }

    this.mcpService?.forget(deploymentId);
    this.mcpRuntime?.targetLedger?.retireDeployment(deploymentId, 'deployment-deleted');
    try {
      await this.removeStorage(deploymentId);
    } catch (error) {
      this.logger.warn('Failed to delete deployment storage', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    // Reclaim the host bind-mount data root (Postgres/media/etc). Best-effort and
    // non-fatal, mirroring removeStorage: a failure here must never block delete —
    // it leaves reclaimable data on disk, logged for manual cleanup (#341).
    try {
      await this.removeAppData(deploymentId);
    } catch (error) {
      this.logger.warn('Failed to delete deployment app data root', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    await this.onDeploymentRemoved(deploymentId);
    this.tsForget(deploymentId);
    if (warnings.length) return { warnings };
  }

  async executeAction(
    deploymentId: string,
    request: PostDeploymentActionRequest,
  ): Promise<PostDeploymentActionResponse> {
    await this.ensureLoaded();
    const deployment = this.requireDeployment(deploymentId);

    return this.queueAction(deployment, request.action);
  }

  /**
   * Queue a lifecycle job for `action` and apply its effect to the record.
   * `restartFor` marks a `restart` the platform queued to re-apply something
   * to a running app (#712), so the job can tell it from an operator's restart.
   */
  protected async queueAction(
    deployment: EnhancedDeploymentDetail,
    action: PostDeploymentActionRequest['action'],
    restartFor?: RestartReason,
  ): Promise<PostDeploymentActionResponse> {
    const deploymentId = deployment.id;
    this.logger.info('Executing deployment action', { deploymentId, action });

    try {
      const job = await this.jobService.createJob({
        type: mapActionToJobType(action),
        deploymentId,
        payload: { action, ...(restartFor ? { restartFor } : {}) },
      });

      // A stop accepted while this job was being created is not overwritten:
      // the job finds the app stopped and does not start it (#712).
      if (!(restartFor && isStopped(deployment))) applyActionStatus(deployment, action);
      this.deployments.set(deploymentId, deployment);
      await this.persistDeployment(deployment);

      return { ok: true, jobId: job.id };
    } catch (error) {
      this.logger.error('Failed to execute deployment action', error as Error, { deploymentId, action });
      throw error;
    }
  }

  /**
   * Drop the MCP consents the rolled-back-to release does not match (D02-4). The caller holds
   * the grant lock inside rollback's lifecycle lock; runs after the pointer moved, and only records
   * (no Docker): the attachments follow from the job's post-`up` reconcile and the read-time
   * intersection. A rollback only removes; re-enabling is a fresh consent. An unreadable
   * target declares nothing to compare against, so the records are left for the read-time
   * intersection (which opens nothing for it) rather than guessed at.
   *
   * What it drops is recorded in the grant history after the rollback job's `historyStart`,
   * and the consents from before it are in the job's `revertGrants.held`, so a rollback a
   * restart interrupts gets them back (`settleIncompletePointerMove`, #792).
   */
  private async pruneMcpConsentsAfterRollback(deploymentId: string, targetReleaseId: string): Promise<void> {
    const deployment = this.requireDeployment(deploymentId);
    if (!deployment.mcpConsents?.length) return;
    const target = await this.readActiveDeclaration(deployment).catch(() => undefined);
    if (!target) return;
    const live = new Map(consentableMcpEndpoints(target).map((c) => [c.endpoint.id, c.snapshot]));
    const kept = deployment.mcpConsents.filter((c) => {
      const now = live.get(c.endpointId);
      return now !== undefined && sameMcpSnapshot(now, c.snapshot);
    });
    if (kept.length === deployment.mcpConsents.length) return;
    const at = new Date().toISOString();
    const dropped = deployment.mcpConsents.filter((c) => !kept.includes(c));
    deployment.grantHistory = [
      ...(deployment.grantHistory ?? []),
      ...dropped.map((c): GrantHistoryEntry => ({
        at,
        action: 'dropped',
        grant: mcpGrantId(c.endpointId),
        kinds: [c.snapshot.authMode],
        releaseId: targetReleaseId,
      })),
    ];
    if (kept.length) deployment.mcpConsents = kept;
    else delete deployment.mcpConsents;
    this.deployments.set(deploymentId, deployment);
    await this.persistDeployment(deployment);
  }

  async rollback(deploymentId: string, request: RollbackRequest): Promise<RollbackResponse> {
    await this.ensureLoaded();
    const deployment = this.requireDeployment(deploymentId);
    // "The previous release" is resolved below against state a concurrent
    // promote is about to change, and a data-aware rollback then wipes the data
    // root. Neither may be decided against a moving target (F10).
    this.assertNotBusy(deploymentId, 'rollback');

    this.logger.info('Rolling back deployment', { deploymentId, targetReleaseId: request.targetReleaseId });

    if (request.restoreData === true && request.imageOnly === true) {
      throw new ValidationError(
        'restoreData and imageOnly are mutually exclusive: a rollback either restores the pre-upgrade data snapshot or moves the containers only.',
        { code: 'ROLLBACK_OPTIONS_CONFLICT' },
      );
    }

    let targetReleaseId = request.targetReleaseId;
    if (!targetReleaseId) {
      // Default to the most recent release on a different version than the
      // active one (`defaultRollbackTargetId`).
      targetReleaseId = await this.defaultRollbackTargetId(deploymentId, deployment.currentReleaseId);
      if (!targetReleaseId) {
        throw new ConflictError('No previous release available for rollback');
      }
    }

    const targetRelease = this.releases.get(targetReleaseId);
    if (!targetRelease || targetRelease.deploymentId !== deploymentId) {
      throw new NotFoundError(`Target release not found: ${targetReleaseId}`);
    }

    // The target may predate the current DNS-name rules (it was validated when
    // it was installed), so it is judged again before anything moves.
    await this.assertReleaseDnsNamesAllowed(deploymentId, { kind: 'staged', releaseId: targetReleaseId });

    // One-way upgrade boundary (#584). An image-only rollback across an upgrade
    // whose packager declared it migrates data (`preUpgradeBackup: "required"`
    // or `breaking: true`) boots the older image against data it cannot read —
    // observed as a Gitea crash loop on "database is for a newer Gitea". That
    // rollback can never start, so it is refused here, at request time and
    // before anything moves (Constitution III: the job is only enqueued once
    // the decision is made), unless the caller either asks for the data
    // restore or explicitly acknowledges the image-only rollback. Same
    // fail-closed reading as #524: the default must not be the operation that
    // silently cannot work.
    //
    // `unknown` (a record whose versions cannot be read) is NOT refused: the
    // pre-#584 behaviour is preserved, because refusing needs evidence.
    if (request.restoreData !== true && request.imageOnly !== true) {
      const assessment = await this.assessRollback(deployment, targetReleaseId);
      if (assessment.boundary === 'one-way') {
        const crossing = assessment.boundaryVersions?.join(', ') ?? 'a newer release';
        const remedy = assessment.snapshotAvailable
          ? 'Roll back with restoreData (hola rollback --restore-data) to restore the pre-upgrade data snapshot along with the release'
          : 'No pre-upgrade data snapshot exists for the target release, so its data cannot be restored';
        throw new ConflictError(
          `Rolling back to ${assessment.version ?? targetReleaseId} crosses a one-way upgrade (${crossing}): the older ` +
            `release cannot run against the data the upgrade migrated. ${remedy}, or acknowledge an image-only ` +
            `rollback with imageOnly (hola rollback --image-only). Nothing was changed.`,
          {
            code: 'ROLLBACK_REQUIRES_DATA_RESTORE',
            deploymentId,
            targetReleaseId,
            ...(assessment.version ? { targetVersion: assessment.version } : {}),
            ...(assessment.fromVersion ? { fromVersion: assessment.fromVersion } : {}),
            boundaryVersions: assessment.boundaryVersions ?? [],
            snapshotAvailable: assessment.snapshotAvailable,
          },
        );
      }
    } else if (request.imageOnly === true) {
      this.logger.warn('Image-only rollback explicitly acknowledged', { deploymentId, targetReleaseId });
    }

    // Superseded target (spec 024): a warning, never a refusal; recorded on the job
    // and in the response, and logged with the advisory ids.
    const supersession = await this.assessReleaseSupersession(deployment, targetReleaseId, { allowPull: true });
    if (supersession) {
      this.logger.warn('Rollback onto a superseded version', {
        deploymentId,
        targetReleaseId,
        version: supersession.version,
        fixedVersion: supersession.fixedVersion,
        status: supersession.status,
        advisoryIds: supersession.findings.map((f) => f.id),
      });
    }

    const previousReleaseId = deployment.currentReleaseId || '';

    // Activate the target release BEFORE enqueuing the job that materializes it
    // (#524). These two statements used to be the other way round, and the job
    // resolved the release to materialize from `deployment.currentReleaseId` —
    // so the job and this pointer write were in a footrace that the job could
    // win. When it did, the rollback re-materialized and re-marked the release
    // it was rolling AWAY from, and reported `completed`. That is not a
    // hypothetical ordering: it reproduces on demand by delaying this call, and
    // it failed CI on three consecutive PRs, each time looking like a flake.
    //
    // `createFromDraft` and `promote` already promote first; rollback was the
    // one that did not. The guard in `runLifecycleJob` — which refuses to act
    // when the job's recorded target is not the active release — is the second,
    // independent line: if this ordering is ever reverted, that turns the silent
    // wrong-release materialization into a failed job rather than a lie.
    // Pointer move, display sync and job creation under one hold of the
    // deployment's lifecycle lock (spec 014 FR-019, #538), as in `promote` —
    // and under the grant lock, because the MCP consents it prunes are part of
    // what an interrupted rollback must be able to put back (#792).
    const job = await this.jobService.runExclusive(deploymentId, () =>
      this.grantLocks.runExclusive(deploymentId, async () => {
        const before = this.requireDeployment(deploymentId);
        const fromReleaseId = before.currentReleaseId;
        const moves = Boolean(fromReleaseId && fromReleaseId !== targetReleaseId);
        const rollbackPayload = (profileSwitch: ReleaseProfileSwitch | undefined): Record<string, unknown> => ({
          action: 'rollback',
          targetReleaseId,
          reason: request.reason,
          // Data-aware rollback (#284 Phase 1): also restore the pre-upgrade app-data
          // snapshot taken when this target was last active, so the old image isn't
          // booted against a forward-migrated schema. Handled in runLifecycleJob.
          restoreData: request.restoreData === true,
          ...(supersession ? { supersession } : {}),
          ...(profileSwitch ?? {}),
        });

        // The job is created FIRST, before anything below changes the record
        // (#792), exactly as a promote's (#672): it is the durable record of
        // the rollback, and carries what an interrupted one must put back —
        // the release being left, the rollback pointer, the profile selection
        // and the grants (with the MCP consents the prune below may drop). It
        // cannot be dispatched while this lock is held; one a restart finds
        // still marked incomplete is settled by `settleIncompletePointerMove`
        // instead of run.
        const created = await this.jobService.createJob({
          type: 'start',
          deploymentId,
          payload:
            moves && fromReleaseId
              ? incompletePayload({
                  ...rollbackPayload({ fromReleaseId, previousProfiles: [...(before.selectedProfiles ?? [])] }),
                  ...initialRevert({
                    revertToReleaseId: fromReleaseId,
                    revertPreviousReleaseId: before.previousReleaseId ?? null,
                    held: captureGrantState(before),
                    historyStart: before.grantHistory?.length ?? 0,
                  }),
                })
              : rollbackPayload(undefined),
        });
        try {
          await this.promoteRelease(deploymentId, targetReleaseId);
          // The selection follows the release rolled back TO (#711), as on promote.
          const previousProfiles = await this.applyReleaseProfiles(deploymentId, fromReleaseId, targetReleaseId);
          // MCP consent never survives a rollback it does not match (D02-4): a consent whose
          // endpoint the target does not declare with an equal snapshot is dropped; none is added.
          await this.pruneMcpConsentsAfterRollback(deploymentId, targetReleaseId);

          // The record now reports the release rolled back TO (#585), synced at the
          // same point `promote` syncs it — see `syncReleaseDisplayFields` for why
          // that is request time, not job success.
          const targetFacts = await this.readReleaseFacts(deploymentId, targetReleaseId);
          await this.syncReleaseDisplayFields(deploymentId, { version: targetFacts?.version, icon: targetFacts?.icon });

          if (moves && fromReleaseId) {
            await this.completePointerMoveJob(created.id, rollbackPayload({ fromReleaseId, previousProfiles }));
          }
        } catch (err) {
          // Nothing will complete it: the job must not run a rollback that failed here.
          await this.jobService.cancelJob(created.id).catch(() => undefined);
          throw err;
        }

        deployment.status = 'installing';
        deployment.lifecycleState = 'releasing';
        deployment.lastUpdated = new Date().toISOString();
        this.deployments.set(deploymentId, deployment);
        await this.persistDeployment(deployment);
        return created;
      }),
    );

    return {
      jobId: job.id,
      targetReleaseId,
      previousReleaseId,
      ...(supersession ? { supersession } : {}),
    };
  }

  async getDeploymentHistory(
    deploymentId: string,
    options?: { page?: number; limit?: number },
  ): Promise<GetDeploymentHistoryResponse> {
    await this.ensureLoaded();
    this.logger.info('Getting deployment history', { deploymentId, options });
    this.requireDeployment(deploymentId); // 404 for unknown deployments, consistent with other routes
    const jobs = await this.jobService.listJobs({ deploymentId });
    return paginateHistory(jobs, options);
  }

  async getReleases(deploymentId: string): Promise<Release[]> {
    await this.ensureLoaded();
    return Array.from(this.releases.values())
      .filter((r) => r.deploymentId === deploymentId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  async getRelease(deploymentId: string, releaseId: string): Promise<Release> {
    await this.ensureLoaded();
    const release = this.releases.get(releaseId);
    if (!release || release.deploymentId !== deploymentId) {
      throw new NotFoundError(`Release not found: ${releaseId}`);
    }
    return release;
  }

  /**
   * Container-log snapshot. The base store has no Docker engine, so it returns
   * an honest empty snapshot; RealDeploymentService overrides this to read the
   * app's actual compose-project logs.
   */
  async getDeploymentLogs(deploymentId: string, options?: { tail?: number }): Promise<GetLogsResponse> {
    void deploymentId;
    void options;
    return { items: [] };
  }

  /** No-op container stream for the base store; RealDeploymentService overrides. */
  async streamDeploymentLogs(deploymentId: string, callback: (entry: LogEntry) => void): Promise<{ stop: () => void }> {
    void deploymentId;
    void callback;
    return { stop: () => {} };
  }

  async getDirectoryLayout(deploymentId: string): Promise<DeploymentDirectoryLayout> {
    const deploymentPath = `deployments/${deploymentId}`;
    return {
      deploymentPath,
      draftsPath: `${deploymentPath}/drafts`,
      releasesPath: `${deploymentPath}/releases`,
      currentReleasePath: `${deploymentPath}/current`,
      logsPath: `${deploymentPath}/logs`,
      backupsPath: `${deploymentPath}/backups`,
    };
  }

  async updateLifecycleState(deploymentId: string, state: DeploymentLifecycleState): Promise<void> {
    const deployment = this.requireDeployment(deploymentId);
    deployment.lifecycleState = state;
    deployment.lastUpdated = new Date().toISOString();
    this.deployments.set(deploymentId, deployment);
    await this.persistDeployment(deployment);
  }
}

// ---------------------------------------------------------------------------
// Real service: in-memory store backed by storage persistence.
// ---------------------------------------------------------------------------

/**
 * How long a detail read's container check stands for the next one (#895). A
 * job on the deployment, or any change to its record, ends the window early.
 */
export const OBSERVED_STATUS_TTL_MS = 2500;

/** The last detail-read container check of one deployment, and the record it left. */
interface ObservedStatusCheck {
  at: number;
  status: EnhancedDeploymentDetail['status'];
  lastUpdated: string;
  /** Set while Docker is being asked; concurrent reads await it. */
  pending?: Promise<void>;
}

export class RealDeploymentService extends InMemoryDeploymentService {
  constructor(
    private storageService: StorageService,
    jobService: JobService,
    private dockerService: DockerService,
    private draftService: DraftService,
    private routingService: RoutingService,
    private loggingService: LoggingService,
    private provisioner: ProvisionerService,
    // Optional so existing constructions (and tests) need no change; when present,
    // deployment responses are annotated with catalog update availability (#284).
    private catalogService?: CatalogService,
    // Optional global event bus; when wired, status changes emit `deployment_update`
    // for the dashboard-wide `/api/events` stream (#291).
    private eventBus?: EventBus,
    // Optional; resolves a release's credentialRef → registry secret so a private
    // app's runtime image can be pulled at deploy time. Absent ⇒ anonymous pulls.
    private registryCredentials?: RegistryCredentialService,
    // Optional; mints/revokes the contract-scoped token a provider app uses to
    // call its own broker endpoints (ADR 0004 §6). Absent ⇒ no token is injected,
    // so a provider simply can't announce its runs.
    private contractTokens?: ContractTokenService,
    // Optional; drives the opt-in private Tailscale ingress companion (spec 010).
    // Defaults to the real exec-driven implementation over this docker service.
    tailscaleIngress?: TailscaleIngressService,
    // Optional; the MCP provider switch and participation (spec 002). Absent ⇒
    // no participation is computed and no observation is kept.
    mcp?: McpAggregationService,
    // Optional; the MCP gateway/access composition point (spec 002 foundation).
    // Stored for slices 03 and 04; nothing here reads it yet.
    mcpRuntime?: McpRuntime,
  ) {
    super(jobService);
    this.mcpService = mcp;
    this.mcpRuntime = mcpRuntime;
    // The gateway reads what to serve from this service, and the access side reads grants from it.
    mcpRuntime?.bindDeployments(this);
    // The rollup's provider state and each endpoint's participation follow the gateway's own status.
    if (mcp && mcpRuntime) mcp.setGatewaySource(() => mcpRuntime.status().gateway);
    if (mcp && mcpRuntime) mcp.setOperatorSource(() => mcpRuntime.providerSwitch);
    // The route names the gateway's address on `hola` (#779), which Docker releases when the container
    // stops and may hand to another container. A gateway pass (which can stop the gateway for safety, or
    // start it again) or a switch change re-reads it at once rather than at the next periodic pass.
    mcpRuntime?.onChange(() => void this.reconcileMcpRoute());
    this.tailscale = tailscaleIngress ?? new RealTailscaleIngressService(dockerService);
    this.platformAttachments = new PlatformAttachmentReconciler(
      dockerService,
      platformContainers(),
      (id, observation) => {
        if (observation) this.mcpService?.observe(id, observation);
        else this.mcpService?.forget(id);
      },
    );
    // Perform real Compose lifecycle work when a deployment job runs. Whatever
    // the job did, the next detail read asks Docker again (#895).
    this.jobService.setExecutor(async (ctx) => {
      try {
        return await this.runLifecycleJob(ctx);
      } finally {
        if (ctx.job.deploymentId) this.invalidateObservedStatus(ctx.job.deploymentId);
      }
    });
    this.jobService.setDeadlineListener?.((job) => this.onJobDeadline(job));
    this.brokerState = new BackupBrokerStateStore(storageService);
    this.restoreBroker = new RestoreBrokerStateStore(storageService);
    this.restoreIndex = new RestoreIndexStore(storageService);
  }

  /** Private-ingress companion driver (spec 010). */
  private readonly tailscale: TailscaleIngressService;
  private readonly tsStatusCache = new Map<string, { at: number; status: TailscaleIngressStatus }>();
  /** Why the companion was not rendered on the last materialise (missing/unsupported backend). */
  private readonly tsBackendProblems = new Map<string, TailscaleBackendError>();
  private readonly tsHookErrors = new Map<string, string>();
  private readonly tsLastUp = new Map<string, number>();
  private readonly tsRemovalReports = new Map<string, TailscaleRemovalReport>();
  private readonly tsPendingSignedOut = new Map<string, boolean>();
  /**
   * Schedules the backup-prepare expiry callback. Overridable in tests so the expiry can be
   * captured and fired deterministically instead of racing a wall-clock timer (hola#532).
   */
  public prepareExpiryScheduler = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(fn, ms);
  /** Schedules the once-per-boot health pass (spec 014 FR-033); overridable in tests. */
  public bootHealScheduler = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(fn, ms);
  /** Schedules the retry of a failed isolation-migration restart (#848); overridable in tests. */
  public isolationRetryScheduler = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(fn, ms);
  /**
   * Deployments under `enforce` with containers still on the shared `hola`
   * network that a restart would move (#848), and why they are still there.
   * Shown on the deployment detail (`networkIsolation.notInForce`); cleared by
   * the next lifecycle job that succeeds, which re-materializes the app.
   */
  private readonly isolationNotices = new Map<string, NetworkIsolationNotInForce>();
  /** The isolation-migration attempt a deployment is on, this process (#848). */
  private readonly isolationAttempts = new Map<string, number>();
  /**
   * Deployments whose interrupted job left a container stopping (#849): settled
   * once the stop has finished. Every lifecycle job of the deployment waits for it.
   */
  private readonly stopSettles = new Map<string, Promise<void>>();
  /**
   * Deployments whose isolation-migration restart the last server restart cut
   * short: the platform queued it and the platform's own switch interrupted
   * it, so it is queued again once the deployment's status is known
   * ({@link resumeInterruptedMigration}). Filled by startup reconciliation.
   */
  private readonly interruptedMigrations = new Set<string>();
  /** Waits between looks at a container that is still stopping (#849); overridable in tests. */
  public stopSettleSleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      t.unref?.();
    });
  /** The clock the in-flight stop wait measures its bound against (#849); overridable in tests. */
  public stopSettleNow = (): number => Date.now();
  private bootHealScheduled = false;
  /**
   * Deployments recorded `running` when this process loaded, until the boot
   * health pass has run (FR-033). The status refresh (hola#789) leaves one of
   * these alone while its containers look like a pass target: the pass
   * restarts a project that crashed across the reboot, and it only looks at
   * deployments still recorded `running`.
   */
  private readonly bootHealPending = new Set<string>();
  /**
   * The release the lifecycle job in progress acts on (#538): resolved once,
   * when the job starts, and read by {@link actingReleaseId}. `live` is cleared
   * when the job settles, so work the job left running in the background
   * (a reconcile pass it scheduled) goes back to the active pointer.
   */
  private readonly jobRelease = new AsyncLocalStorage<{ deploymentId: string; releaseId: string; live: boolean }>();

  /** After-up hook tuning (overridable in tests to avoid real waits). */
  tsPollIntervalMs = 2000;
  tsHookBudgetMs = 60_000;
  tsOffboardBudgetMs = 20_000;

  /** Broker bookkeeping for `backup@1` — see backup-broker-state.ts. */
  private readonly brokerState: BackupBrokerStateStore;
  /** Request queue for `restore@1`'s provider half — see restore-broker-state.ts (spec 008). */
  private readonly restoreBroker: RestoreBrokerStateStore;
  /** Published snapshot index for `restore@1`'s provider half — see restore-index.ts (spec 008). */
  private readonly restoreIndex: RestoreIndexStore;
  /** Armed when a prepare completes; disarmed by finalize. */
  private prepareExpiryTimer?: ReturnType<typeof setTimeout>;
  /**
   * The one in-process owner of an open prepare's post-hooks — a finalize or an
   * expiry (spec 014 FR-015, hola#637). Claimed synchronously, before any await,
   * so the other path sees it and awaits the owner's result instead of running
   * the same post-hooks a second time.
   */
  private prepareOwner?: Promise<CloseOutcome>;

  /** Post-deploy auth-setup retry tuning (overridable in tests to avoid real waits). */
  authSetupMaxAttempts = 18;
  authSetupIntervalMs = 5000;

  /** How often the deploy job re-reads a provider-sourced restore request's persisted record while waiting (spec 008, R12). Overridable in tests to avoid real waits. */
  restoreRequestPollIntervalMs = 2000;

  /**
   * App network isolation (spec 012, ADR 0008). Resolved once: a mode change
   * takes a server restart, which is also what re-materializes every app.
   */
  private readonly isolation = resolveIsolationMode();
  /** Attaches Traefik and the channel services to each app's own network. */
  private readonly platformAttachments: PlatformAttachmentReconciler;

  /** The isolation mode in force (surfaced on the deployment detail). */
  override networkIsolationMode(): NetworkIsolationMode {
    return this.isolation.mode;
  }

  protected override isolationNotInForce(deploymentId: string): NetworkIsolationNotInForce | undefined {
    return this.isolation.mode === 'enforce' ? this.isolationNotices.get(deploymentId) : undefined;
  }

  /**
   * What the platform must attach to one deployment's default network, from
   * its materialized compose and operator-recorded facts only (route, consented
   * brokered contracts, provisioned auth mode). Undefined when the deployment
   * has no runtime compose yet, or under `legacy`, where apps share `hola`.
   */
  private async platformTarget(deploymentId: string): Promise<ReconcileTarget | undefined> {
    if (this.isolation.mode !== 'enforce') return undefined;
    const deployment = this.deployments.get(deploymentId);
    // A stopped app has no network to attach to (`compose down` removed it):
    // trying would fail, and warn, on every periodic pass.
    if (!deployment || deployment.status === 'stopped') return undefined;
    const compose = await this.readRuntimeCompose(deploymentId);
    if (!compose) return undefined;
    const projectName = this.projectName(deploymentId);
    const network = defaultNetworkName(compose, projectName);
    // An unreadable manifest grants no channel (fail closed).
    const contractChannel = await this.readActiveGrantedContracts(deployment)
      .then((refs) => refs.some((ref) => parseContractRef(ref)?.shape === 'brokered'))
      .catch(() => false);
    const attachments = desiredAttachments(
      {
        network,
        traefikRoute: hasTraefikRoute(deployment.tailscaleIngress),
        contractChannel: contractChannel && Boolean(this.contractTokens),
        authMode: deployment.metadata?.auth?.mode,
        ssoEnabled: process.env.HOLA_AUTH_MODE === 'authentik',
        identityPublicUrlSet: Boolean(process.env.HOLA_AUTHENTIK_PUBLIC_URL?.trim()),
        mcpServices: await this.consentedMcpServices(deployment),
      },
      platformContainers(),
    );
    // Every other deployment's routing name, stopped ones included: a stopped
    // app can be started, and its id is still the name Traefik routes it by.
    const foreignRoutingNames = [...this.deployments.keys()].filter((id) => id !== deploymentId);
    return { deploymentId, projectName, network, attachments, foreignRoutingNames };
  }

  /**
   * The services whose MCP consent still stands: provider on, `enforce`, the
   * deployment's MCP enabled, and each consent's snapshot equal to what the
   * ACTIVE release resolves today (read-time intersection, D02-4) — a consent
   * for a release that dropped or changed the endpoint opens nothing. An
   * unreadable manifest yields none (fail closed). `legacy` never gets here.
   */
  private async consentedMcpServices(deployment: EnhancedDeploymentDetail): Promise<string[]> {
    return [...new Set((await this.admittedMcpConsents(deployment)).map((c) => c.snapshot.service))];
  }

  /** The consents that stand (see `consentedMcpServices`), whole. */
  private async admittedMcpConsents(
    deployment: EnhancedDeploymentDetail,
  ): Promise<import('@hola/shared').McpEndpointConsent[]> {
    if (this.isolation.mode !== 'enforce' || !deployment.mcpEnabled || !deployment.mcpConsents?.length) return [];
    const provider = this.mcpService
      ? mcpProviderIsOn(this.mcpService.providerStatus().state)
      : resolveMcpProvider().enabled;
    if (!provider) return [];
    const manifest = await this.readActiveManifest(deployment).catch(() => undefined);
    if (!manifest) return [];
    const live = new Map(consentableMcpEndpoints(manifest).map((c) => [c.endpoint.id, c.snapshot]));
    return deployment.mcpConsents.filter((c) => {
      const now = live.get(c.endpointId);
      return now !== undefined && sameMcpSnapshot(now, c.snapshot);
    });
  }

  /**
   * The ledger's deployments with positive evidence of deletion (#746): not loaded, and the deployments
   * directory was listed without an entry for them. An unreadable listing is no evidence, and a deployment
   * whose record failed to load still has its directory, so neither retires an id. The delete path retires
   * a deployment's ids itself; this covers a delete that ran while the ledger was unavailable.
   */
  private async deletedLedgerDeployments(ledger: import('./mcp/target-ledger').McpTargetLedger): Promise<Set<string>> {
    const absent = [...ledger.heldDeploymentIds()].filter((id) => !this.deployments.has(id));
    if (absent.length === 0) return new Set();
    let listed: string[];
    try {
      listed = await this.storageService.listDir('deployments');
    } catch {
      return new Set();
    }
    const present = new Set(listed);
    return new Set(absent.filter((id) => !present.has(id) && !this.deployments.has(id)));
  }

  /**
   * What the gateway should serve (spec 002, slice 03, D03-1). Every address is read fresh from the
   * deployment's own network (FR-059); a refusal (FR-060) or an unreadable credential keeps a target
   * out of the render. The bearer value is handed to the credential writer and never kept.
   */
  async mcpDesiredTargets(
    options: import('./mcp/desired').McpDesiredOptions = {},
  ): Promise<import('./mcp/desired').McpDesiredTargets> {
    // The MCP runtime can start before anything asked for the deployments (server start-up runs both in
    // the background). An unloaded map would read as "no deployment exists": the ledger sync below would
    // retire every issued id for good, and the gateway would be handed an empty target set.
    await this.ensureLoaded();
    const secrets: string[] = [];
    const out: import('./mcp/desired').McpDesiredTargets = {
      targets: [],
      statuses: [],
      deploymentIds: [...this.deployments.keys()],
      redact: (text) => redactKnownSecrets(text, secrets),
    };
    const ledger = this.mcpRuntime?.targetLedger;
    if (ledger?.available) {
      const deleted = await this.deletedLedgerDeployments(ledger);
      // No await between reading the deployments and the consents and reconciling: a consent minted
      // meanwhile must not be read as unbacked.
      if (ledger.available) {
        const all = this.ledgerConsents();
        ledger.seed(all);
        ledger.sync(all, new Set(this.deployments.keys()), deleted);
      }
    }
    const credentials = this.mcpRuntime?.credentials;
    for (const deployment of this.deployments.values()) {
      const id = deployment.id;
      const consents = await this.admittedMcpConsents(deployment);
      if (consents.length === 0) continue;
      const row = (
        c: { targetId: string; endpointId: string },
        state: import('@hola/shared').McpTargetStatus['state'],
        reason?: import('@hola/shared').McpTargetStatus['reason'],
      ) =>
        out.statuses.push({
          targetId: c.targetId,
          deploymentId: id,
          endpointId: c.endpointId,
          state,
          ...(reason ? { reason } : {}),
        });
      if (options.excluded?.has(id)) {
        for (const c of consents) row(c, 'withdrawn', 'excluded');
        continue;
      }
      const compose =
        deployment.status === 'stopped' ? undefined : await this.readRuntimeCompose(id).catch(() => undefined);
      if (!compose) {
        for (const c of consents) row(c, 'pending', 'not-running');
        continue;
      }
      const projectName = this.projectName(id);
      const network = defaultNetworkName(compose, projectName);
      let members: Awaited<ReturnType<DockerService['networkEndpoints']>>;
      let refused: string | undefined;
      try {
        members = await this.dockerService.networkEndpoints(network);
        refused = await this.platformAttachments.refusalFor(
          {
            deploymentId: id,
            projectName,
            network,
            attachments: [],
            foreignRoutingNames: [...this.deployments.keys()].filter((o) => o !== id),
          },
          members,
        );
      } catch {
        for (const c of consents) row(c, 'degraded', 'unreadable');
        continue;
      }
      if (refused) {
        for (const c of consents) row(c, 'degraded', 'attachment-refused');
        continue;
      }
      let appEnv: Record<string, string> | undefined;
      for (const c of consents) {
        const at = mcpAddressFromMembers(members, {
          project: projectName,
          deploymentId: id,
          service: c.snapshot.service,
        });
        if (!at.ok) {
          row(c, at.reason === 'not-running' ? 'pending' : 'degraded', at.reason);
          continue;
        }
        if (c.snapshot.authMode === 'bearer') {
          appEnv ??= await this.readActiveAppEnv(deployment).catch(() => ({}) as Record<string, string>);
          const value = c.snapshot.secretEnv ? appEnv[c.snapshot.secretEnv] : undefined;
          if (value) secrets.push(value);
          const verdict = credentials
            ? await credentials.prepare(c.targetId, value)
            : ({ ok: false, reason: 'credential-unavailable' } as const);
          if (!verdict.ok) {
            row(c, 'degraded', 'credential-unavailable');
            continue;
          }
        }
        out.targets.push({
          targetId: c.targetId,
          ip: at.ip,
          port: c.snapshot.port,
          path: c.snapshot.path,
          auth: c.snapshot.authMode,
          deploymentId: id,
          endpointId: c.endpointId,
        });
        row(c, 'active');
      }
    }
    out.targets.sort((a, b) => a.targetId.localeCompare(b.targetId));
    out.statuses.sort((a, b) => a.targetId.localeCompare(b.targetId));
    return out;
  }

  private readonly mcpReconciles = new Map<string, Promise<void>>();
  /** Deployments whose record changed again while their scheduled pass was already queued or running. */
  private readonly mcpReconcileAgain = new Set<string>();

  /**
   * One non-awaited reconcile pass after an MCP change; the 60 s pass is the backstop.
   * A change that arrives while a pass is queued or running may postdate what that
   * pass read, so it is never dropped: the pass runs once more after it. Otherwise a
   * revoke landing mid-pass left the gateway attached until the periodic pass (which
   * an operator can turn off), against the spec's "confirmed within 10 s".
   */
  protected override scheduleMcpReconcile(deploymentId: string): void {
    if (this.mcpReconciles.has(deploymentId)) {
      this.mcpReconcileAgain.add(deploymentId);
      return;
    }
    const run = (async () => {
      try {
        do {
          this.mcpReconcileAgain.delete(deploymentId);
          await new Promise<void>((resolve) => setImmediate(resolve));
          await this.reconcilePlatformAttachments(deploymentId);
        } while (this.mcpReconcileAgain.has(deploymentId));
      } finally {
        // Synchronously after the last check, so no request can slip between them.
        this.mcpReconciles.delete(deploymentId);
      }
    })();
    this.mcpReconciles.set(deploymentId, run);
  }

  /** Resolves when every scheduled MCP reconcile pass has finished (tests and shutdown). */
  async settleMcpReconciles(): Promise<void> {
    while (this.mcpReconciles.size > 0) await Promise.all([...this.mcpReconciles.values()]);
  }

  /**
   * One more attachment pass when a lifecycle job that leaves the app running is done with its containers,
   * for an app with MCP targets only. The job's own pass runs right after `compose up`, and the steps after
   * it (the explicit restart of services `up -d` left alone, auth wiring, the private-ingress hook) can cycle
   * a container: a background pass that lands while one is down finds no running MCP service and takes the
   * gateway off the app's network, and the container may come back at another address. The gateway reaches
   * a target by that address (FR-059), so without this pass it is not served again until the next periodic
   * pass, or at all when that pass is turned off. The pass re-attaches, re-reads the address and requests
   * a gateway apply; an apply with unchanged content is a no-op. Never throws.
   */
  private async reconcileMcpAfterJob(
    deployment: EnhancedDeploymentDetail,
    jobLog: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    const consents = await this.admittedMcpConsents(deployment).catch(() => []);
    if (consents.length === 0) return;
    await this.reconcilePlatformAttachments(deployment.id, jobLog);
  }

  /** The last attachment pass per deployment; the next one waits for it (see `reconcilePlatformAttachments`). */
  private readonly attachmentPasses = new Map<string, Promise<void>>();

  /**
   * Attach (or detach) platform services for one deployment after its containers are up. Never throws.
   * Passes for one deployment run one at a time: each reads the record when it starts, so a pass
   * started after a grant change (the scheduled MCP pass) cannot be overtaken by an older one (a
   * lifecycle job's) that read the record before it and re-attaches what was just withdrawn.
   */
  private reconcilePlatformAttachments(
    deploymentId: string,
    jobLog?: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    const previous = this.attachmentPasses.get(deploymentId) ?? Promise.resolve();
    const pass = previous.then(() => this.reconcilePlatformAttachmentsNow(deploymentId, jobLog));
    this.attachmentPasses.set(deploymentId, pass);
    void pass.finally(() => {
      if (this.attachmentPasses.get(deploymentId) === pass) this.attachmentPasses.delete(deploymentId);
    });
    return pass;
  }

  private async reconcilePlatformAttachmentsNow(
    deploymentId: string,
    jobLog?: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    try {
      const target = await this.platformTarget(deploymentId);
      if (!target) {
        // A stopped app has no network: its consented endpoints are not running.
        const stopped = this.deployments.get(deploymentId);
        if (stopped?.status === 'stopped' && stopped.mcpConsents?.length) {
          this.mcpService?.observe(deploymentId, {
            services: Object.fromEntries(stopped.mcpConsents.map((c) => [c.snapshot.service, 'not-running' as const])),
          });
        } else this.mcpService?.forget(deploymentId);
        this.mcpRuntime?.gateway?.requestApply('attachment');
        return;
      }
      const r = await this.platformAttachments.reconcileDeployment(target);
      // The deployment is up and attached: it may be served again, and the gateway re-reads what to serve.
      // Only the deployment's own lifecycle job (it passes `jobLog`), or a pass while no job holds the
      // deployment, may lift a withdrawal: a background pass landing while a job has withdrawn the app and
      // is taking it down (a data-restoring rollback, an upgrade) would otherwise serve it again (FR-013).
      if (jobLog !== undefined || !this.jobService.isDeploymentBusy(deploymentId))
        this.mcpRuntime?.gateway?.include(deploymentId);
      this.mcpRuntime?.gateway?.requestApply('attachment');
      if (r.refused) {
        const message = `Refused to attach platform services to ${target.network}: ${r.refused}. The app is not routed until this is resolved.`;
        this.logger.warn(message, { deploymentId });
        await jobLog?.('warn', message).catch(() => undefined);
      }
      for (const e of r.errors) {
        this.logger.warn('Platform attachment problem', { deploymentId, error: e });
        await jobLog?.('warn', e).catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn('Could not reconcile platform attachments', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Detach every platform container from this deployment's networks BEFORE
   * `compose down` (FR-005): Docker refuses to remove a network that still has
   * an endpoint, so an attached Traefik would otherwise leak the network.
   * Runs in both modes (an operator who rolled back to `legacy` still has
   * attachments made under `enforce`). Never throws.
   */
  private async detachPlatformAttachments(deploymentId: string): Promise<void> {
    // FR-013: the gateway stops serving this deployment before anything is detached or taken down.
    // Bounded, and never an error here: the gateway is not on the lifecycle's critical path (FR-037).
    await this.withdrawFromMcpGateway(deploymentId);
    try {
      const compose = await this.readRuntimeCompose(deploymentId);
      const networks = new Set([projectNetworkName(deploymentId, 'default')]);
      if (compose) networks.add(defaultNetworkName(compose, this.projectName(deploymentId)));
      const errors = await this.platformAttachments.detachAll([...networks]);
      for (const e of errors)
        this.logger.warn('Could not detach a platform service before compose down', { deploymentId, error: e });
    } catch (error) {
      this.logger.warn('Could not detach platform services', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** How long a lifecycle step waits for the gateway to confirm a withdrawal (FR-013). Overridable in tests. */
  mcpWithdrawBoundMs = 10_000;

  private async withdrawFromMcpGateway(deploymentId: string): Promise<void> {
    const gateway = this.mcpRuntime?.gateway;
    if (!gateway) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        gateway.withdrawDeployment(deploymentId),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.mcpWithdrawBoundMs);
        }),
      ]);
    } catch (error) {
      this.logger.warn('The MCP gateway could not confirm a withdrawal', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private lastMcpRoute: string | undefined;
  private mcpRouteChain: Promise<void> = Promise.resolve();
  private mcpRouteQueued: Promise<void> | undefined;

  /**
   * Publish (or withdraw) the MCP core route (D03-9) and tell the gateway whether it is out. Evaluated
   * at start-up, on every periodic pass and on every MCP runtime change; the file is only rewritten when
   * the decision changes. One evaluation at a time, so an older read never overwrites a newer one; calls
   * that arrive while one is waiting share it (it starts after all of them). Never throws: a route that
   * cannot be written is withheld and said so.
   */
  private reconcileMcpRoute(): Promise<void> {
    if (this.mcpRouteQueued) return this.mcpRouteQueued;
    const queued = this.mcpRouteChain.then(() => {
      this.mcpRouteQueued = undefined;
      return this.reconcileMcpRouteOnce();
    });
    this.mcpRouteQueued = queued;
    this.mcpRouteChain = queued;
    return queued;
  }

  private async reconcileMcpRouteOnce(): Promise<void> {
    const rt = this.mcpRuntime;
    if (!rt) return;
    try {
      const providerOn =
        this.isolation.mode === 'enforce' &&
        (this.mcpService ? mcpProviderIsOn(this.mcpService.providerStatus().state) : resolveMcpProvider().enabled);
      const present = async (name: string) =>
        (await this.dockerService.containerNetworks(name).catch(() => null)) !== null;
      // By its own address on `hola`, re-read every pass, never by name (#779): see `readGatewayUrl`.
      const gateway = providerOn ? await readGatewayUrl(this.dockerService, resolveMcpGatewayContainer()) : undefined;
      const decision = mcpRouteDecision(process.env, {
        providerEnabled: providerOn,
        gatewayContainer: gateway?.ok === true,
        adapterContainer: providerOn ? await present(resolveMcpAuthContainer()) : false,
        ...(gateway?.ok ? { gatewayUrl: gateway.url } : {}),
        // The operator's choice wins over HOLA_MCP_EXPOSURE (slice 05, D05-4).
        ...(rt.providerSwitch.exposure().source === 'operator' ? { exposure: rt.providerSwitch.exposure().mode } : {}),
      });
      const key = JSON.stringify(decision);
      if (key !== this.lastMcpRoute) {
        await this.routingService.emitMcpRoute?.(decision.state === 'emitted' ? decision.route : undefined);
        this.lastMcpRoute = key;
        if (decision.state === 'withheld' && providerOn)
          this.logger.warn('The MCP route is withheld', {
            reason: decision.reason,
            ...(gateway && !gateway.ok ? { gatewayAddress: gateway.reason } : {}),
          });
      }
      (rt.gateway as { setRoute?: (r: { state: 'emitted' | 'withheld'; reason?: string }) => void }).setRoute?.(
        decision.state === 'emitted' ? { state: 'emitted' } : { state: 'withheld', reason: decision.reason },
      );
    } catch (error) {
      this.logger.warn('Could not reconcile the MCP route', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private fullPass: Promise<void> | undefined;

  /**
   * One whole reconcile: every deployment through its own chained pass (each computes its target when
   * that pass starts, so a grant change landing mid-pass is never overtaken by a stale read, #737
   * item 4), then the platform is detached from app networks nothing claims, then the gateway is
   * asked for a pass. Whole passes are serialized: one running is awaited, not doubled. Never throws.
   */
  private reconcileEveryDeployment(): Promise<void> {
    const run = async () => {
      while (this.fullPass) await this.fullPass.catch(() => undefined);
      const pass = (async () => {
        const ids = [...this.deployments.keys()];
        // The recorded status follows the containers (hola#789), before anything reads it below.
        for (const id of ids) await this.refreshObservedStatus(id);
        await Promise.all(ids.map((id) => this.reconcilePlatformAttachments(id)));
        // Claims are read after the passes: under `legacy` there are none, which detaches every app network.
        const claimed = new Set<string>();
        for (const id of [...this.deployments.keys()]) {
          const t = await this.platformTarget(id).catch(() => undefined);
          if (t) claimed.add(t.network);
        }
        await this.platformAttachments.detachUnclaimed(claimed);
        await this.reconcileMcpRoute();
        this.mcpRuntime?.gateway?.requestApply('periodic');
      })();
      this.fullPass = pass.finally(() => {
        this.fullPass = undefined;
      });
      await pass;
    };
    return run().catch((error) => {
      this.logger.warn('Platform attachment reconcile failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  async mcpEndpointRows(): Promise<import('./mcp/status').McpEndpointRow[]> {
    await this.ensureLoaded();
    const rows: import('./mcp/status').McpEndpointRow[] = [];
    for (const deployment of this.deployments.values()) {
      const mcp = (await this.readDeploymentContracts(deployment)).mcp;
      if (!mcp) continue;
      for (const participation of mcp.participation) {
        const consent = (deployment.mcpConsents ?? []).find((c) => c.endpointId === participation.endpointId);
        rows.push({
          deploymentId: deployment.id,
          ...(deployment.name ? { deploymentName: deployment.name } : {}),
          app: deployment.app,
          appState: deployment.status,
          endpointId: participation.endpointId,
          ...(consent ? { targetId: consent.targetId } : {}),
          participation,
        });
      }
    }
    return rows;
  }

  /**
   * Make a settled deployment's recorded status follow its containers (hola#789): a deployment
   * recorded `running` whose containers exited outside Hola reads as `stopped`
   * (`decideObservedStatus`). A deployment a job is moving is left to the job, and an unreachable
   * daemon changes nothing. Never throws.
   */
  private async refreshObservedStatus(deploymentId: string): Promise<void> {
    try {
      const before = this.deployments.get(deploymentId);
      if (!before || before.status !== 'running') return;
      if (this.jobService.isDeploymentBusy(deploymentId)) return;
      let observed: ObservedProject;
      try {
        observed = {
          kind: 'containers',
          containers: await this.dockerService.composeHealth(this.projectName(deploymentId)),
        };
      } catch (err) {
        observed = { kind: 'unreachable', error: err instanceof Error ? err.message : String(err) };
      }
      const deployment = this.deployments.get(deploymentId);
      // A job that started, or a status that moved, while Docker was asked settles it instead.
      if (!deployment || deployment.status !== before.status || this.jobService.isDeploymentBusy(deploymentId)) return;
      // The boot health pass decides what a crash across the reboot needs (FR-033).
      if (
        this.bootHealPending.has(deploymentId) &&
        observed.kind === 'containers' &&
        needsBootRestart(observed.containers)
      ) {
        return;
      }
      const decision = decideObservedStatus(deploymentId, deployment.status, observed);
      if (!decision) return;
      const previous = deployment.status;
      deployment.status = decision.status;
      deployment.lifecycleState = decision.lifecycleState;
      deployment.lastUpdated = new Date().toISOString();
      this.deployments.set(deploymentId, deployment);
      await this.persistDeployment(deployment);
      this.logger.warn('Deployment status follows its containers', { deploymentId, previous, status: decision.status });
      await this.loggingService.logDeployment(deploymentId, 'warn', decision.reason).catch(() => undefined);
    } catch (err) {
      this.logger.warn('Could not refresh a deployment status from its containers', {
        deploymentId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * The operator's detail read (`GET /api/deployments/:id`: `hola show`, the dashboard) reports the
   * containers' real state (hola#789). Internal callers use `getDeployment`, which never asks Docker:
   * some run per granted deployment inside the MCP access lock.
   */
  async getObservedDeployment(deploymentId: string): Promise<GetDeploymentResponse> {
    await this.ensureLoaded();
    await this.refreshObservedStatusThrottled(deploymentId);
    return this.getDeployment(deploymentId);
  }

  /** Clock for the observed-status window; a field so tests can move it. */
  protected observedStatusNow: () => number = Date.now;
  private readonly observedStatusChecks = new Map<string, ObservedStatusCheck>();

  /**
   * `refreshObservedStatus` for the detail read, at most once per
   * {@link OBSERVED_STATUS_TTL_MS} per deployment (#895): the dashboard polls
   * that read, and each refresh is a `docker compose` call. Concurrent reads
   * share one refresh. The window is dropped, so the next read asks Docker
   * again, when a lifecycle job for the deployment ends, while one is queued
   * or running, and when the recorded status or `lastUpdated` moved since the
   * check — the status read never lags a job's outcome.
   */
  private async refreshObservedStatusThrottled(deploymentId: string): Promise<void> {
    if (this.jobService.isDeploymentBusy(deploymentId)) {
      // A job is moving it; `refreshObservedStatus` leaves it to the job.
      this.invalidateObservedStatus(deploymentId);
      return;
    }
    const check = this.observedStatusChecks.get(deploymentId);
    if (check?.pending) return check.pending;
    const deployment = this.deployments.get(deploymentId);
    if (
      check &&
      deployment &&
      this.observedStatusNow() - check.at < OBSERVED_STATUS_TTL_MS &&
      check.status === deployment.status &&
      check.lastUpdated === deployment.lastUpdated
    ) {
      return;
    }
    const started = this.observedStatusNow();
    const entry: ObservedStatusCheck = {
      at: started,
      status: deployment?.status ?? 'stopped',
      lastUpdated: deployment?.lastUpdated ?? '',
    };
    entry.pending = this.refreshObservedStatus(deploymentId).finally(() => {
      entry.pending = undefined;
      // Invalidated (a job ended) while Docker was asked: keep nothing.
      if (this.observedStatusChecks.get(deploymentId) !== entry) return;
      const after = this.deployments.get(deploymentId);
      if (!after) {
        this.observedStatusChecks.delete(deploymentId);
        return;
      }
      entry.status = after.status;
      entry.lastUpdated = after.lastUpdated;
    });
    this.observedStatusChecks.set(deploymentId, entry);
    return entry.pending;
  }

  /** Forget the last observed-status check, so the next detail read asks Docker (#895). */
  private invalidateObservedStatus(deploymentId: string): void {
    this.observedStatusChecks.delete(deploymentId);
  }

  /** One whole reconcile on request (spec 002 slice 05): attachments, the MCP route, then a gateway pass. Never throws. */
  requestMcpReconcile(): Promise<void> {
    return this.reconcileEveryDeployment();
  }

  /** Stop the periodic attachment reconcile (shutdown, tests). */
  stopPlatformAttachments(): void {
    this.platformAttachments.stop();
  }

  /** Public URL the app is reachable at (Traefik routes `<subdomain>.<base-domain>`). */
  protected override appUrl(deploymentId: string, app: string, subdomain: string): string {
    return `https://${this.routingService.generateRule({ deploymentId, appName: app, subdomain }).host}`;
  }

  /** Deterministic Compose project name (aligns with the routing network name). */
  private projectName(deploymentId: string): string {
    return `hola-${deploymentId}`;
  }

  /** Absolute working directory that holds the materialized docker-compose.yml. */
  private runtimeDir(deploymentId: string): string {
    return this.storageService.resolveHolaPath('deployments', deploymentId, 'runtime');
  }

  /**
   * Real container logs for a deployment: read the compose project's recent
   * stdout across every service. Returns an empty snapshot for an unknown
   * deployment (never throws/fabricates); docker errors are absorbed by the
   * docker service.
   */
  override async getDeploymentLogs(deploymentId: string, options?: { tail?: number }): Promise<GetLogsResponse> {
    await this.ensureLoaded();
    if (!this.deployments.has(deploymentId)) return { items: [] };
    const { entries } = await this.dockerService.composeLogs(
      this.runtimeDir(deploymentId),
      this.projectName(deploymentId),
      options,
    );
    if (entries.length > 0) return { items: entries, containers: 'present' };

    // No container logs — the app's containers never started (a deploy that failed
    // BEFORE `compose up`, e.g. an error in provisionAuth/materializeCompose, or a
    // stopped/torn-down deployment). composeLogs returns an honest empty snapshot in
    // that case, which used to hide *why* the deploy failed. Fall back to the
    // deployment's lifecycle event log (the "Starting action…/Pulling…/action 'X'
    // failed: <error>" trail logged via logDeployment), so the failure reason is
    // visible at the endpoint users actually check (`hola logs <id>`).
    const events = this.loggingService
      .recentLogs({ kind: 'deployment', id: deploymentId }, options?.tail)
      .map((e) => ({ timestamp: e.timestamp, service: e.service, level: e.level, message: e.message }));
    // The event log above is in memory, so it is gone after a server restart;
    // the job record is not. Name the latest job's failure too (#618), and say
    // when no compose project exists at all, so the CLI can print "no
    // containers yet" instead of an unexplained empty result.
    const noProject = !(await this.storageService.fileExists(`deployments/${deploymentId}/runtime/docker-compose.yml`));
    const lastJobError = await logsLastJobError(this.jobService, deploymentId);
    return {
      items: events,
      ...(noProject ? { containers: 'none' as const } : {}),
      ...(lastJobError ? { lastJobError } : {}),
    };
  }

  /** Live stream of the deployment's compose-project container stdout. */
  override async streamDeploymentLogs(
    deploymentId: string,
    callback: (entry: LogEntry) => void,
  ): Promise<{ stop: () => void }> {
    await this.ensureLoaded();
    if (!this.deployments.has(deploymentId)) return { stop: () => {} };
    return this.dockerService.streamComposeLogs(
      this.runtimeDir(deploymentId),
      this.projectName(deploymentId),
      callback,
    );
  }

  /**
   * `materializeCompose`, except that a refusal for an elevated grant nobody
   * holds (spec 012) also takes the running containers down: a restart after a
   * revocation must not leave the previous, privileged containers running with
   * a privilege that is no longer granted. The app fails visibly instead.
   */
  private async materializeComposeOrStop(
    deployment: EnhancedDeploymentDetail,
    authEnv: Record<string, string>,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
    projectName: string,
    opts: { stop: boolean } = { stop: true },
  ): Promise<string> {
    try {
      return await this.materializeCompose(deployment, authEnv, logBoth);
    } catch (err) {
      await this.onElevatedRefusal(err, deployment, logBoth, projectName, opts.stop);
      throw err;
    }
  }

  /**
   * The deploy-time elevated gate (spec 012) on its own, run before a job
   * touches any container (#668): a release that needs a privilege nobody
   * holds is refused before a data-aware rollback stops the app, before the
   * private-ingress companion is removed, and before anything is rendered or
   * pulled. `materializeCompose` still runs the same gate on the rendered file;
   * this one only moves the refusal ahead of the teardown. A file that is
   * missing or unreadable is left to `materializeCompose`, which reports it.
   */
  private async preflightElevatedGrantsOrStop(
    deployment: EnhancedDeploymentDetail,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
    projectName: string,
    opts: { stop: boolean },
  ): Promise<void> {
    const releaseId = this.actingReleaseId(deployment);
    if (!releaseId) return;
    const src = `deployments/${deployment.id}/releases/${releaseId}/compose-override.yml`;
    if (!(await this.storageService.fileExists(src))) return;
    try {
      const raw = await this.storageService.readFileAsString(src);
      const ingressService = (await this.readActiveIngressService(deployment)) ?? deployment.app;
      const security = await this.readActiveSecurity(deployment);
      assertElevatedGranted(raw, declaredElevatedGrants(security, ingressService), heldElevated(deployment, releaseId));
    } catch (err) {
      await this.onElevatedRefusal(err, deployment, logBoth, projectName, opts.stop);
      throw err;
    }
  }

  /**
   * What a job does when the elevated gate refuses its release. `stop`: take
   * the running containers down — a restart after a revocation must not leave
   * the previous, privileged containers running with a privilege that is no
   * longer granted. Not for a promote's deploy job (#668): the containers that
   * run are the PREVIOUS release's, under the grants it still holds, and the
   * job's failure reverts the pointer to that release (spec 014 FR-003, "a
   * promote that fails before `up` leaves the previous release running"). A
   * grant revoked meanwhile queued its own restart, which takes them down if
   * they need it.
   */
  private async onElevatedRefusal(
    err: unknown,
    deployment: EnhancedDeploymentDetail,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
    projectName: string,
    stop: boolean,
  ): Promise<void> {
    if (!(err instanceof ElevatedGrantMissingError)) return;
    if (!stop) {
      await logBoth(
        'error',
        `${err.message} The upgrade did not start; the running release's containers were not touched.`,
      );
      return;
    }
    await logBoth('error', `${err.message} Stopping the app's containers so nothing runs with an ungranted privilege.`);
    await this.detachPlatformAttachments(deployment.id);
    await this.dockerService.composeDown(
      this.runtimeDir(deployment.id),
      projectName,
      await this.composeProfiles(deployment.id),
    );
  }

  /** Write the active release's compose file into the deployment runtime dir. */
  private async materializeCompose(
    deployment: EnhancedDeploymentDetail,
    injectedEnv: Record<string, string> = {},
    jobLog?: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<string> {
    const releaseId = this.actingReleaseId(deployment);
    if (!releaseId) {
      throw new Error('No active release to deploy');
    }
    const src = `deployments/${deployment.id}/releases/${releaseId}/compose-override.yml`;
    if (!(await this.storageService.fileExists(src))) {
      throw new Error('Active release has no compose file');
    }
    const raw = await this.storageService.readFileAsString(src);

    // The routing rule gives us the install-specific values apps reference as
    // tokens (public host, base domain) plus the network alias. generateRule is
    // pure, so compute it once up front and reuse it below.
    const rule = this.routingService.generateRule({
      deploymentId: deployment.id,
      appName: deployment.app,
      subdomain: deployment.subdomain,
    });

    // The compose service Traefik routes to and that receives injected auth env.
    // Prefer the manifest-declared ingress service (multi-service apps whose web
    // service isn't named after the app id), falling back to the app id; the
    // compose-network helpers fall back further to the first service if neither
    // names an existing one.
    const ingressService = (await this.readActiveIngressService(deployment)) ?? deployment.app;

    // Attach the ingress service to the Traefik network so the emitted routing
    // config can reach it (the alias must match the routing service name).
    //
    // NOT swallowed, for the same reason as the auth injection below: deploying
    // the compose as-is produces an app that starts, reports success, and is
    // unreachable — Traefik gets a routing rule pointing at a service that was
    // never joined to the network, so every request 502s with nothing but a warn
    // in the log. Failing the deploy surfaces the real problem while the operator
    // is still watching.
    let content: string;
    try {
      // Private ingress `tailscale-only` (#596): no Traefik route, so the
      // ingress service is NOT joined to `hola` under the routing alias — nothing
      // routes to it. Contract-broker reach (`attachContractServicesToHolaNetwork`
      // below, alias-less) is a different path and is untouched.
      // Spec 012 (ADR 0008): under `enforce` the alias goes on the app's OWN
      // default network, which the platform attaches Traefik to; `legacy` keeps
      // the shared-`hola` attach for an operator rolling back.
      content = !hasTraefikRoute(deployment.tailscaleIngress)
        ? raw
        : this.isolation.mode === 'enforce'
          ? attachRoutingAlias(raw, { alias: rule.serviceName, ingressService })
          : attachToHolaNetwork(raw, { alias: rule.serviceName, ingressService });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.error('Could not attach app to the Traefik network', error as Error, {
        deploymentId: deployment.id,
        ingressService,
      });
      throw new ServiceError(
        `Could not attach ${deployment.id} to the Traefik network (ingress service '${ingressService}'): ${detail}. ` +
          `Deploying without it would start the app unreachable behind a 502.`,
      );
    }

    // A provider app needs a credential to call its own contract endpoints
    // (ADR 0004 §6) — brokered contracts run provider→server, so the app has to
    // authenticate. Minted per materialize (so a re-deploy rotates it) and scoped
    // to the contracts this install actually holds; a re-mint invalidates the old
    // token, which is what stops a narrowed grant from leaving a wider credential
    // valid. Merged with the auth env so both land in one injection.
    const contractEnv = await this.mintContractEnv(deployment);

    // Inject provisioned auth env into the ingress service. NOT swallowed: a
    // failure here must fail the deploy rather than silently ship an app whose
    // auth was never wired (a security-relevant bypass).
    // Either kind of injected value can be a secret, so the runtime compose's
    // 0600 mode below is gated on both.
    const hasSecret = Object.keys(injectedEnv).length + Object.keys(contractEnv).length > 0;
    // Auth env stays INGRESS-ONLY: it configures the app's own front door, which
    // is the ingress service by definition.
    if (Object.keys(injectedEnv).length > 0) {
      content = injectEnvironment(content, injectedEnv, { ingressService });
    }
    // Contract credentials go to every service the app declares (#509). A
    // provider whose contract work runs in a separate long-running process —
    // which `restore@1` forces, since Backrest has no restore-triggered hook —
    // otherwise received the grant's elevated mounts with no credential to use
    // them, leaving the provider half inoperable with consent recorded.
    if (Object.keys(contractEnv).length > 0) {
      content = injectContractEnvironment(content, contractEnv);
      // A token with no route to the API is as useless as no token: the same
      // services must also be able to resolve `hola-server` (#509).
      // Under `enforce` (spec 012) the API is attached to the app's default
      // network instead, so the same services must be on that network.
      content =
        this.isolation.mode === 'enforce'
          ? ensureServicesOnDefault(content, { skipServices: [CONTAINER_LOGS_PROXY_SERVICE] })
          : attachContractServicesToHolaNetwork(content, {
              skipServices: [CONTAINER_LOGS_PROXY_SERVICE],
            });
    }

    // Names this deployment now answers to on `hola` against everyone else's
    // (#622). Log-only here: promote and rollback refuse a platform or routing
    // name at request time, and the attachment reconciler refuses to join a
    // platform container to a network where one is live, so a restart is not
    // where it is decided.
    // Under `enforce` (spec 012) the app is not on `hola` at all, so only those
    // two kinds still matter: the platform containers attached to its own
    // network resolve them there.
    await this.warnHolaNameCollisions(
      deployment,
      raw,
      ingressService,
      Object.keys(contractEnv).length > 0,
      jobLog,
      this.isolation.mode === 'enforce',
    );

    // Resolve the per-app data root: apps declare persistent storage under the
    // `${HOLA_APP_DATA}` token (enforced by the compose validator), which we
    // point at one stable per-install host directory so all of an app's data
    // lives in a single backup-friendly folder (`<base>/<deploymentId>/...`).
    // The base must be identity-mounted into the server (same path on host and
    // in-container) so the path the server creates matches what the daemon binds
    // into app containers — see packages/compose.
    if (content.includes(APP_DATA_TOKEN)) {
      const appRoot = this.appRootFor(deployment.id);
      await this.storageService.ensureDir(appRoot);
      // Write this feature's platform-authored records (spec 006) HERE, and
      // only here — pinned by three constraints, none of them movable
      // (research R1):
      //   1. This branch condition IS the "does this app have a data root?"
      //      question FR-015 needs answered. An app with no ${HOLA_APP_DATA}
      //      never enters it, so it gets no records and no directory, with
      //      no second condition that could later drift out of agreement
      //      with this one.
      //   2. `rule.host` — the public host these records name — exists
      //      nowhere else in this method; it lives only in the local `rule`
      //      computed above, for the duration of this call.
      //   3. A data-aware rollback wipes and replaces the WHOLE data root
      //      from a pre-upgrade archive (`restoreAppDataSnapshot`) BEFORE
      //      `materializeCompose` runs — both in `runLifecycleJob`'s
      //      deploy/start/rollback branch, in that order — so writing here
      //      means the records always describe the release actually being
      //      brought up, never the one rolled away from (spec FR-006,
      //      SC-010). Moving this write earlier in the lifecycle job would
      //      silently break that guarantee. (Since hola#658 this is the
      //      ATTEMPT write; `runLifecycleJob` confirms it after `compose up`.)
      // Only the IDENTITY record lands under `appRoot`. The environment
      // record is written to a sibling outside every app's mount — see
      // `writeInstanceMarkers` — but the gating question, and therefore the
      // call site, is the same one (#478).
      await this.writeInstanceMarkers(deployment, appRoot, rule.host);
      content = content.replaceAll(APP_DATA_TOKEN, appRoot);
    }

    // Resolve install-specific tokens apps reference in their env, so the catalog
    // carries no hardcoded per-install values: the app's public host
    // (`<app>.<base-domain>`) and the install base domain. Each app still names
    // its own env key (e.g. `DOMAIN: https://${HOLA_APP_HOST}`); only the value
    // is a token. (${HOLA_APP_DATA} above is the storage equivalent.)
    // The installing user's email (captured at create time), so an app can seed
    // its own admin with the operator's identity (e.g. `ADMIN_EMAIL:
    // "${HOLA_USER_EMAIL}"`). Empty when nobody is attributable (see
    // installer-identity: admin-key/CLI installs fall back to the named admin) — apps that need a
    // value regardless carry a compose fallback (`"${ADMIN_EMAIL:-…}"`).
    const userEmail = deployment.metadata.installedBy?.email ?? '';
    // The installer's identity-provider username, for apps that seed an admin the
    // forward-auth header (`X-authentik-username`) will later log in as.
    const userUsername = deployment.metadata.installedBy?.username ?? '';
    content = content
      .replaceAll(APP_HOST_TOKEN, rule.host)
      .replaceAll(BASE_DOMAIN_TOKEN, rule.domain)
      .replaceAll(USER_EMAIL_TOKEN, userEmail)
      .replaceAll(USER_USERNAME_TOKEN, userUsername);

    // Apply install-wide operational defaults (restart, log rotation,
    // no-new-privileges hardening, optional TZ/limits) to every service. The app
    // wins for fill-if-absent fields; hardening is additive. See compose-defaults.
    // An app that declared (and the operator consented to) privilege escalation
    // gets no-new-privileges dropped on its ingress service so `sudo` works — the
    // grant is scoped to the ingress service, leaving any sidecars hardened.
    // Elevated grants (spec 012, US2): a privileged service runs only when its
    // `privileged:<service>` grant is declared by THIS release AND held by the
    // install (consented, or the one-shot legacy record for this very
    // release). Checked before anything is pulled or started; the escalation
    // services are likewise only those declared and held.
    const security = await this.readActiveSecurity(deployment);
    const declaredElevated = declaredElevatedGrants(security, ingressService);
    const { escalationServices: allowPrivilegeEscalationServices } = assertElevatedGranted(
      content,
      declaredElevated,
      heldElevated(deployment, this.actingReleaseId(deployment)),
    );
    // Platform labels (spec 004, FR-030/031): every app container gets the
    // reserved-namespace labels naming its Hola app id, deployment id and
    // deployment name, so a container-logs collector can group logs by app
    // with no per-app configuration. The release label (spec 014, #655) is
    // what startup reconciliation reads to see which release's containers are
    // actually running after a crash.
    const labels = {
      [PLATFORM_LABEL_APP]: deployment.app,
      [PLATFORM_LABEL_DEPLOYMENT]: deployment.id,
      [PLATFORM_LABEL_NAME]: deployment.name,
      [PLATFORM_LABEL_RELEASE]: releaseId,
    };
    content = applyPlatformDefaults(content, composeDefaultsConfig, { allowPrivilegeEscalationServices, labels });

    // Provider grants (ADR 0004 §4 / spec 004 / #496): the privilege KINDS this
    // install actually holds — the active release's declared `provides`,
    // intersected with the refs the operator consented to, resolved to kinds
    // against the live table, intersected again with the kinds recorded at
    // consent time. Read ONCE and reused by every grant branch below, so a
    // provider holding several never re-derives the set or risks two branches
    // disagreeing; and every branch tests this set rather than the table, so a
    // change to a shipped contract's `providerGrant` cannot widen what an
    // existing install holds.
    const grantedKinds = await this.readActiveGrantKinds(deployment);

    // Host paths the PLATFORM is about to bind into this app's containers, as
    // it grants them. Collected here rather than re-derived later so the
    // containment gate at the end of this method allows exactly what was
    // actually injected — a grant the operator did not consent to leaves its
    // path off this list, and the gate then refuses that mount even if
    // something else in the pipeline produced it (F02a).
    const platformMounts: string[] = [];

    // Grant a trusted app (a backup tool) read-only access to ALL apps' data.
    // Identity-mapped so absolute host paths resolve unchanged inside the
    // container. Read-only, and gated on the operator's consent at install.
    //
    // ADR 0004 §4 moved this from a self-declared capability (`consumes:
    // apps-data`) to the provider grant of `backup@1`: privilege now follows the
    // role the app fills, is disclosed to the operator, and is recorded per
    // install — rather than living in a manifest line the person bearing the risk
    // never sees. The grant must be BOTH declared (manifest `provides`) and
    // consented to (`deployment.grantedContracts`, and its privilege recorded in
    // `deployment.grantedPrivileges`); any one of the three alone grants nothing.
    //
    // The second branch is the MIGRATED legacy route (F06). Until F06 this read
    // the active manifest's `consumes` line directly, so any bundle — including
    // one installed the same day — could take a read-only view of every app's
    // data root (and of the sibling `.hola/<id>/` environment records, which hold
    // app secrets) by writing one manifest line the operator never sees, with
    // nothing to show for it but a server-side `warn`. The shim was written for
    // continuity, but nothing restricted it to the installs it was written for.
    //
    // It is now gated on a per-deployment stamp that ONLY the one-shot migration
    // writes (`migrateLegacyAppsDataGrants`, run once at first rehydration after
    // the upgrade and never again), AND on the active release still declaring the
    // legacy capability. `createFromDraft` refuses a new install that declares it
    // at all, so no record created from here on can ever be a candidate. Held to
    // a MIGRATED install, the shim keeps a working backup working; unheld, it was
    // a self-service grant.
    if (grantedKinds.includes('apps-data')) {
      content = injectReadonlyMount(content, { hostPath: this.appsBindRoot() });
      platformMounts.push(this.appsBindRoot());
    } else if ((await this.activeLegacyPrivileges(deployment)).includes('apps-data')) {
      this.logger.warn(
        'Granting apps-data through the migrated legacy `consumes` declaration (F06); ' +
          'this install was never asked to consent. Upgrade it to a release declaring `provides: backup@1` ' +
          'and re-install to put the privilege under consent, or uninstall it to withdraw the access.',
        { deploymentId: deployment.id, app: deployment.app },
      );
      content = injectReadonlyMount(content, { hostPath: this.appsBindRoot() });
      platformMounts.push(this.appsBindRoot());
    }

    // Container-logs source (spec 004, ADR 0004 §12): on consent, every OTHER
    // service gets `DOCKER_HOST` pointed at an injected redacting proxy sidecar
    // that reads the Docker socket read-only. Re-derived from declared ∩
    // consented on every materialise, like apps-data above, so a manifest that
    // later drops `provides` loses the source immediately.
    if (grantedKinds.includes('container-logs')) {
      const socketPath = process.env.HOLA_DOCKER_SOCKET?.trim() || '/var/run/docker.sock';
      platformMounts.push(socketPath);
      content = injectContainerLogsSource(content, {
        image:
          process.env.HOLA_SERVER_IMAGE?.trim() ||
          `ghcr.io/try-hola/server:${process.env.HOLA_VERSION?.trim() || 'latest'}`,
        socketPath,
        labels,
        logging: composeDefaultsConfig.logMaxSize
          ? {
              driver: 'json-file',
              options: { 'max-size': composeDefaultsConfig.logMaxSize, 'max-file': composeDefaultsConfig.logMaxFile },
            }
          : undefined,
      });
    }

    // restore@1's staging grant (spec 008): a writable mount of ONE
    // platform-owned scratch directory, sibling to the apps root — never any
    // app's data root, never the apps root itself (FR-011). Same `grantedKinds`
    // read as the two branches above, so a declared-but-unconsented provider
    // role (an upgrade the operator hasn't consented to yet) takes NONE of
    // these three branches (FR-014, SC-003).
    if (grantedKinds.includes('restore-staging')) {
      content = injectWritableMount(content, { hostPath: this.restoreStagingRoot() });
      platformMounts.push(this.restoreStagingRoot());
    }

    // Opt-in private Tailscale ingress (spec 010): LAST, after every other
    // platform transform, so the companion receives no contract token, no
    // DOCKER_HOST, no staging/apps-data mount and no `hola` membership (R6).
    // Nothing is added unless the operator enabled it.
    this.tsBackendProblems.delete(deployment.id);
    if (deployment.tailscaleIngress?.enabled === true) {
      const ts = deployment.tailscaleIngress;
      try {
        content = injectTailscaleIngress(content, {
          image: tailscaleImage(),
          backendService: ts.backend.service,
          nodeName: ts.nodeName,
          labels,
          logging: composeDefaultsConfig.logMaxSize
            ? {
                driver: 'json-file',
                options: { 'max-size': composeDefaultsConfig.logMaxSize, 'max-file': composeDefaultsConfig.logMaxFile },
              }
            : undefined,
        });
      } catch (error) {
        if (!(error instanceof TailscaleBackendError)) throw error;
        // FR-028: the app deploys; nothing is forwarded; status names the problem.
        this.tsBackendProblems.set(deployment.id, error);
        this.logger.warn('Private ingress backend unavailable in the active release; rendering without the companion', {
          deploymentId: deployment.id,
          backendService: error.backendService,
          reason: error.reason,
        });
      }
    }

    // Name the app's own networks so they sort BEFORE the shared `hola` network
    // (#622): Docker answers a name from the first network, in lexical order of
    // network name, that has it, so this is what makes an app's lookups of its
    // own siblings land on its own containers rather than on another app's
    // container of the same service name on `hola`. LAST, so it covers the
    // networks every injection above declared (the private-ingress networks are
    // left alone). See `PROJECT_NETWORK_PREFIX`.
    content = isolateProjectNetworks(content, deployment.id, (network, reason) =>
      this.logger.info('Leaving a network under its own name', { deploymentId: deployment.id, network, reason }),
    );

    // The runtime compose may hold a client secret in cleartext; restrict it.
    await this.storageService.writeFile(
      `deployments/${deployment.id}/runtime/docker-compose.yml`,
      content,
      hasSecret ? 0o600 : undefined,
    );

    // Materialize interpolation variables into a sibling `.env` so Compose can
    // resolve `${VAR}` references the app's compose makes — both the app's own env
    // (user/default values from the manifest's `defaultEnv`, e.g. an internal DB
    // password) and the provisioned auth env (an app that DERIVES a value, e.g.
    // mealie's `OIDC_CONFIGURATION_URL: "${OIDC_ISSUER_URL}.well-known/..."`).
    // Without this those `${VAR}` resolve to blank. `docker compose` auto-loads
    // `.env` from the project directory (the runtime dir we run it in). Auth env
    // wins on a key clash; written 0600 since it can hold secrets.
    const appEnv = await this.readActiveAppEnv(deployment);
    // Expose the installing user's email (and username, `HOLA_USER_USERNAME`, the
    // same way) as a Compose interpolation variable, so an
    // app can reference it WITH a fallback — `ADMIN_EMAIL: "${HOLA_USER_EMAIL:-…}"` —
    // and Compose supplies the default when the operator has no email (admin-key/CLI
    // installs). This is the recommended form: it needs no wizard field and never
    // dead-ends. (Bare `${HOLA_USER_EMAIL}`, which has no Compose-level fallback, is
    // additionally text-substituted in the compose/env above.) The `.env` is
    // interpolation-only — Compose won't inject it into a container that doesn't
    // reference it — so this doesn't leak the operator's email into every app.
    const interp: Record<string, string> = {
      HOLA_USER_EMAIL: userEmail,
      HOLA_USER_USERNAME: userUsername,
      ...appEnv,
      ...injectedEnv,
      ...contractEnv,
    };
    const interpKeys = Object.keys(interp);
    if (interpKeys.length > 0) {
      // Also resolve `${HOLA_USER_EMAIL}` inside env VALUES, so an app can set it as a
      // `defaultEnv` default and pair it with a compose fallback. Written verbatim to
      // `.env`, which Compose reads literally (no recursive interpolation of values),
      // so the token must be resolved here rather than left for Compose. Belt-and-
      // braces: also resolve `${HOLA_APP_HOST}`/`${HOLA_BASE_DOMAIN}` here — drafts
      // keep `${HOLA_APP_HOST}` literal on purpose (spec 015: the host is only known
      // now), and a promote's carried-forward value may still carry either token;
      // this is the last chance to resolve it before it leaks into the container's env.
      const dotenv =
        interpKeys
          // #506: drop a key whose value is only a Compose interpolation of
          // itself — see `isSelfReferentialInterpolation`. Writing it would hand
          // the container the literal `${KEY:-default}` instead of `default`.
          .filter((k) => !isSelfReferentialInterpolation(k, interp[k]))
          .map(
            (k) =>
              `${k}=${dotenvValue(
                interp[k]
                  .replaceAll(USER_EMAIL_TOKEN, userEmail)
                  .replaceAll(USER_USERNAME_TOKEN, userUsername)
                  .replaceAll(APP_HOST_TOKEN, rule.host)
                  .replaceAll(BASE_DOMAIN_TOKEN, rule.domain),
              )}`,
          )
          .join('\n') + '\n';
      await this.storageService.writeFile(`deployments/${deployment.id}/runtime/.env`, dotenv, 0o600);
    }

    // LAST, after the `.env` write: prove containment against the configuration
    // Compose will actually execute (F02a). Everything above is text
    // substitution on a document Compose has not yet interpolated, so this is
    // the first moment the real bind sources exist.
    await this.assertResolvedMountsContained(deployment, platformMounts);

    return this.runtimeDir(deployment.id);
  }

  /**
   * Refuse to proceed when the RESOLVED compose configuration binds a host path
   * outside this app's own data root (F02a).
   *
   * The compose validator proves containment on what an app declares, but a
   * bind source is only fully known once Compose has interpolated it — and the
   * app's own environment legitimately reaches Compose through
   * `deployments/<id>/runtime/.env`. So the declared-side rule (no interpolation
   * in a bind source) has a deploy-side twin that asks Compose itself, under the
   * same allowlisted environment `up` uses, what it resolved to.
   *
   * Called from `materializeCompose` rather than from each lifecycle branch, so
   * no future caller can bring a project up without passing through it. That
   * places it before `composePull` and therefore before any container exists: a
   * failure here fails the deploy with nothing created.
   *
   * Fails closed. If Compose cannot resolve the document, containment is
   * unproven and the deploy stops — `up` would have failed on the same document
   * anyway, just after doing work.
   */
  private async assertResolvedMountsContained(
    deployment: EnhancedDeploymentDetail,
    platformMounts: readonly string[],
  ): Promise<void> {
    this.resolvedComposeConfigs.delete(deployment.id);
    const runtimeDir = this.runtimeDir(deployment.id);
    const projectName = this.projectName(deployment.id);
    const resolved = await this.dockerService.composeConfig(
      runtimeDir,
      projectName,
      await this.composeProfiles(deployment.id),
    );
    if (!resolved.success) {
      throw new ServiceError(
        `Could not resolve the Compose configuration for ${deployment.id}: ${resolved.output}. ` +
          `Refusing to start containers whose bind mounts cannot be checked.`,
      );
    }

    // App services run published images only: refuse a resolved `build`, so
    // Compose never builds an image for an app, whatever added the section.
    const building = resolvedBuildServices(resolved.config);
    if (building.length > 0) {
      throw new ServiceError(
        `Deployment ${deployment.id} resolves to services with a 'build' section (${building.join(', ')}). ` +
          `App services must use a published image; refusing to create containers.`,
      );
    }

    const uncontained = uncontainedBindMounts(resolved.config, {
      appRoot: this.appRootFor(deployment.id),
      allowedPaths: platformMounts,
    });
    if (uncontained.length === 0) {
      this.resolvedComposeConfigs.set(deployment.id, resolved.config);
      return;
    }

    this.logger.error('Resolved compose binds host paths outside the app data root', undefined, {
      deploymentId: deployment.id,
      app: deployment.app,
      mounts: uncontained.map((m) => ({ service: m.service, source: m.source, reason: m.reason })),
    });
    throw new ServiceError(
      `Deployment ${deployment.id} resolves to bind mounts outside its own data root: ` +
        `${describeUncontained(uncontained)}. Every app bind source must stay under '${APP_DATA_TOKEN}'; ` +
        `refusing to create containers.`,
    );
  }

  /**
   * The resolved Compose configuration `assertResolvedMountsContained` last
   * accepted for each deployment, reused by `assertBindSourcesSafeOnDisk` so the
   * pre-start check reads the same document without resolving it again. Set
   * only on acceptance and cleared on every new resolution.
   */
  private readonly resolvedComposeConfigs = new Map<string, unknown>();

  /**
   * Refuse to start or restart an app's containers when a bind source inside
   * its data root is not safe to bind ON DISK (`bind-source-disk-guard.ts`): a
   * symbolic link in any existing component below the root, or a real path
   * outside the root.
   *
   * `assertResolvedMountsContained` proves containment on the resolved paths as
   * text, once per materialisation. Docker resolves the same paths on the
   * filesystem at every container start, and the app's own containers can
   * write inside its data root, so this runs immediately before each
   * `compose up` and `compose restart` the server issues, not once per job.
   *
   * Fails closed: with no accepted configuration for the deployment it asks
   * Compose, and refuses when Compose cannot answer.
   */
  private async assertBindSourcesSafeOnDisk(
    deploymentId: string,
    composeDir: string,
    projectName: string,
    profiles: ComposeProfiles | undefined,
  ): Promise<void> {
    let config = this.resolvedComposeConfigs.get(deploymentId);
    if (config === undefined) {
      const resolved = await this.dockerService.composeConfig(composeDir, projectName, profiles);
      if (!resolved.success) {
        throw new ServiceError(
          `Could not resolve the Compose configuration for ${deploymentId}: ${resolved.output}. ` +
            `Refusing to start containers whose bind sources cannot be checked.`,
        );
      }
      config = resolved.config;
    }

    const unsafe = await unsafeBindSources(config, { appRoot: this.appRootFor(deploymentId) });
    if (unsafe.length === 0) return;

    this.logger.error('App bind sources are not safe to bind on disk', undefined, {
      deploymentId,
      mounts: unsafe.map((m) => ({ service: m.service, source: m.source, reason: m.reason })),
    });
    const err = new ServiceError(
      `Deployment ${deploymentId} has bind sources that are not safe to bind: ${describeUnsafeBindSources(unsafe)}. ` +
        `A bind source inside the app data root may not pass through a symbolic link; ` +
        `refusing to start containers. Replace the link with a directory and start the app again.`,
      { mounts: unsafe.map((m) => ({ service: m.service, source: m.source, reason: m.reason })) },
    );
    err.code = 'BIND_SOURCE_UNSAFE';
    throw err;
  }

  /**
   * Read a release's finalized manifest.
   *
   * Returns `undefined` when there is genuinely nothing to read — no active
   * release, or no manifest file. That's a legitimate state and callers treat it
   * as "field absent".
   *
   * THROWS when the file exists but cannot be read or parsed. That distinction is
   * the entire point of this helper. Every caller derives deploy-time behaviour
   * from this file, and the readers used to `catch { return undefined }` — making
   * a CORRUPT manifest indistinguishable from one that simply omits the field. A
   * truncated write therefore silently deployed the app with no auth wiring, no
   * env, or no config carried forward on upgrade, with nothing in the log but the
   * absence of a problem. Corruption must stop the operation, not quietly change
   * what it does.
   */
  private async readReleaseManifest(
    deploymentId: string,
    releaseId: string | undefined,
  ): Promise<FinalizedManifest | undefined> {
    if (!releaseId) return undefined;
    const manifestPath = `deployments/${deploymentId}/releases/${releaseId}/manifest.json`;
    if (!(await this.storageService.fileExists(manifestPath))) return undefined;
    try {
      return JSON.parse(await this.storageService.readFileAsString(manifestPath)) as FinalizedManifest;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.error('Release manifest is unreadable or corrupt', error as Error, {
        deploymentId,
        releaseId,
        manifestPath,
      });
      throw new ServiceError(
        `Release manifest for ${deploymentId} (release ${releaseId}) is unreadable or corrupt: ${detail}. ` +
          `Refusing to operate on this deployment with unknown auth/config — roll back to a good release or repair the file.`,
      );
    }
  }

  /** The active release's manifest, or undefined when there isn't one. Throws on corruption. */
  private async readActiveManifest(deployment: EnhancedDeploymentDetail): Promise<FinalizedManifest | undefined> {
    return this.readReleaseManifest(deployment.id, this.actingReleaseId(deployment));
  }

  /**
   * The release work on this deployment acts on (#538). Inside a lifecycle job
   * for it, the job's own target, fixed when the job started: a job brings up
   * the release it was created for, whatever the pointer says by the time a
   * step reads it. Anywhere else, the active release.
   */
  private actingReleaseId(deployment: EnhancedDeploymentDetail): string | undefined {
    const scope = this.jobRelease.getStore();
    if (scope?.live && scope.deploymentId === deployment.id) return scope.releaseId;
    return deployment.currentReleaseId;
  }

  /** Run `fn` acting on `releaseId` of `deploymentId` (see {@link actingReleaseId}); the scope ends when `fn` settles. */
  private async actingOn<T>(deploymentId: string, releaseId: string | undefined, fn: () => Promise<T>): Promise<T> {
    if (!releaseId) return fn();
    const scope = { deploymentId, releaseId, live: true };
    try {
      return await this.jobRelease.run(scope, fn);
    } finally {
      scope.live = false;
    }
  }

  /**
   * A release's version/icon/upgrade metadata, from its staged manifest. A
   * missing manifest (a record that predates staging) is "unknown"; a corrupt
   * one is logged by `readReleaseManifest` and also read as unknown here —
   * these facts only label the record and inform the rollback boundary check,
   * and the deploy job, which does act on the manifest, still refuses it.
   */
  protected override async readReleaseFacts(
    deploymentId: string,
    releaseId: string,
  ): Promise<ReleaseFacts | undefined> {
    let manifest: FinalizedManifest | undefined;
    try {
      manifest = await this.readReleaseManifest(deploymentId, releaseId);
    } catch {
      return undefined;
    }
    if (!manifest) return undefined;
    return { version: manifest.version, icon: manifest.icon, upgrade: manifest.upgrade };
  }

  /** The same lookup `restoreAppDataSnapshot` restores from, so "available"
   *  here means that restore will find a record (#584). */
  protected override async hasPreUpgradeSnapshot(deploymentId: string, releaseId: string): Promise<boolean> {
    return (await this.listSnapshots(deploymentId)).some((m) => m.fromReleaseId === releaseId);
  }

  /** Read the active release's declared auth config (if any). */
  private async readActiveAuth(deployment: EnhancedDeploymentDetail): Promise<FinalizedManifest['auth']> {
    return (await this.readActiveManifest(deployment))?.auth;
  }

  /**
   * Contract grants this install actually holds: the active release's declared
   * `provides` intersected with what the operator consented to at create time.
   *
   * Re-intersecting on every materialize (rather than trusting the persisted list
   * alone) is what stops an upgrade from widening privilege: a new release that
   * declares a grant the operator never saw gets nothing until they consent, and a
   * release that drops a `provides` role loses the mount immediately.
   */
  private async readActiveGrantedContracts(deployment: EnhancedDeploymentDetail): Promise<string[]> {
    const provides = (await this.readActiveManifest(deployment))?.provides;
    return resolveGrantedContracts(provides, deployment.grantedContracts);
  }

  /**
   * The privilege kinds recorded for this install at consent time (#496).
   *
   * **This also performs a one-time migration, not a live fallback.** A record
   * whose `grantedContracts` is non-empty but which carries no
   * `grantedPrivileges` can only have been written before #496 —
   * `createFromDraft` has written the two together ever since — so the kinds its
   * refs imply under *today's* table are derived once, persisted, and used from
   * then on. That freezes today's mapping for existing installs, which is
   * exactly what their operators effectively consented to. It matters that this
   * is a migration: leaving a permanent "if absent, trust the table" fallback in
   * place would mean every pre-#496 install stayed retroactively wideneable
   * forever, which is the whole hole this closes.
   *
   * A record with no consented refs is left alone: the intersection is empty
   * either way, so there is nothing to freeze and no write worth making.
   */
  private async readRecordedGrantPrivileges(deployment: EnhancedDeploymentDetail): Promise<ProviderGrantKind[]> {
    if (deployment.grantedPrivileges) return deployment.grantedPrivileges;
    if (!deployment.grantedContracts?.length) return [];

    const backfilled = grantKindsFor(deployment.grantedContracts, this.contractTable);
    deployment.grantedPrivileges = backfilled;
    await this.persistDeployment(deployment);
    this.logger.info('Backfilled consented grant privileges for a pre-#496 deployment record', {
      deploymentId: deployment.id,
      app: deployment.app,
      grantedContracts: deployment.grantedContracts,
      grantedPrivileges: backfilled,
    });
    return backfilled;
  }

  /**
   * The grant kinds this install actually holds at materialise time (#496):
   * the live table's kind for each consented ref ∩ the kinds recorded at
   * consent time.
   *
   * A consented ref whose live kind is NOT recorded is **dropped, and warned
   * about** — never honoured. Dropping fails closed without breaking anything
   * that already worked (the install keeps every privilege it was actually
   * granted), and refusing to materialise would instead turn one contract-table
   * edit into a fleet-wide outage of installs that are behaving correctly. The
   * warning is the operator's way in: it is both the answer to "why does my
   * backup tool have no data mount?" and the signal that someone changed a
   * shipped contract's `providerGrant`.
   */
  private async readActiveGrantKinds(deployment: EnhancedDeploymentDetail): Promise<ProviderGrantKind[]> {
    const granted = await this.readActiveGrantedContracts(deployment);
    const recorded = await this.readRecordedGrantPrivileges(deployment);
    const { kinds, widened } = resolveGrantKinds(granted, recorded, this.contractTable);
    for (const { ref, kind } of widened) {
      this.logger.warn(
        `Contract '${ref}' now grants '${kind}', which this install never consented to — dropping it. ` +
          `A shipped contract's providerGrant appears to have changed; re-install or re-consent to grant it.`,
        {
          deploymentId: deployment.id,
          app: deployment.app,
          ref,
          liveKind: kind,
          recordedKinds: recorded,
        },
      );
    }
    return kinds;
  }

  /**
   * Privileges this install holds through the retired ADR 0002 self-declaration
   * route and is STILL exercising (F06): the stamp the one-shot migration wrote
   * ∩ what the ACTIVE release still declares in `consumes`.
   *
   * Both halves matter, and for different reasons.
   *
   * The **stamp** is the security half. It is written in exactly one place —
   * `migrateLegacyAppsDataGrants`, which runs once, against the deployments
   * already on disk when the F06 server first boots, and is then fenced off by a
   * persisted marker. `createFromDraft` refuses the legacy declaration outright,
   * so a new install cannot be a candidate even if the marker were somehow lost.
   * That is what makes "pre-existing install" a fact about the record rather than
   * a claim a manifest line can make about itself.
   *
   * The **live `consumes` read** is the decay half, and it is why this is an
   * intersection rather than a straight read of the stamp. The privilege follows
   * what the running release actually asks for, exactly as `readActiveGrantKinds`
   * does for consented grants: promote the app to a release that declares
   * `provides: backup@1` instead, and the legacy route goes inert the same
   * instant, leaving consent as the only way back in. A stamp alone would be a
   * privilege that outlived the declaration that earned it.
   *
   * "Consent as the only way back in" today means uninstall + re-install:
   * `promote` has no consent step of its own, so the same upgrade that retires
   * the legacy declaration cannot itself grant the contract (#531). The
   * migration's own warning says so; this is the narrower note about why the
   * decay is nonetheless right — an inert stamp is recoverable, a permanent one
   * is not.
   */
  private async activeLegacyPrivileges(deployment: EnhancedDeploymentDetail): Promise<ProviderGrantKind[]> {
    const stamped = deployment.legacyGrantedPrivileges;
    if (!stamped?.length) return [];
    const consumes = await this.readActiveConsumes(deployment);
    return stamped.filter((kind) => kind === 'apps-data' && consumes.includes(APPS_DATA_CAPABILITY));
  }

  /**
   * Mint this install's contract-scoped token and the API base to reach the
   * server, as compose env for the provider app's bolt-on to use.
   *
   * `HOLA_API_URL` is an in-network address, not the public hostname (no TLS, no
   * forward-auth gate, no dependence on DNS resolving from inside the host). In
   * `enforce` mode its host resolves, on the provider's own network, to the
   * contract gateway, which forwards only `/api/contracts/` (hola#660).
   *
   * Returns `{}` for the overwhelming majority of apps — those holding no
   * consented provider grant get no token at all, not an unusable one.
   */
  private async mintContractEnv(deployment: EnhancedDeploymentDetail): Promise<Record<string, string>> {
    // Brokered-only (spec 004, FR-026): a provisioned contract's provider never
    // calls the server about its own work (there is no broker route for it), so
    // a provider of ONLY provisioned contracts (e.g. container-logs@1) gets no
    // token — a credential it has no use for and no route would accept anyway.
    const contracts = (await this.readActiveGrantedContracts(deployment)).filter(
      (ref) => parseContractRef(ref)?.shape === 'brokered',
    );
    if (contracts.length === 0 || !this.contractTokens) return {};

    const token = await this.contractTokens.mint(deployment.id, contracts);
    return {
      HOLA_CONTRACT_TOKEN: token,
      HOLA_API_URL: process.env.HOLA_INTERNAL_API_URL?.trim() || DEFAULT_INTERNAL_API_URL,
    };
  }

  /**
   * The contract roles this install fills, for the API's read side (ADR 0004
   * Phase 4).
   *
   * Degrades to "no roles" on an unreadable manifest instead of throwing, unlike
   * every path that *operates* on a deployment: refusing to act on a corrupt
   * manifest is a safety property, but refusing to render the page that would show
   * the operator something is wrong is just a broken dashboard. The failure is
   * logged, and the acting paths still fail loudly.
   */
  protected override async readDeploymentContracts(deployment: EnhancedDeploymentDetail): Promise<DeploymentContracts> {
    let manifest: FinalizedManifest | undefined;
    try {
      manifest = await this.readActiveManifest(deployment);
    } catch (err) {
      this.logger.warn('Cannot read contract roles; the active release manifest is unreadable', {
        deploymentId: deployment.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return {};
    }
    if (!manifest) return {};

    const accepts = manifest.accepts;
    // Only blocks for contracts the app actually accepts: a leftover block on an
    // app that doesn't accept isn't participation, and reporting it as such would
    // re-introduce the derivation ADR 0004 §2 rejected.
    const hooks = accepts
      ? acceptorBlocksPresent(manifest as unknown as Record<string, unknown>).filter((ref) => accepts.includes(ref))
      : undefined;
    const granted = resolveGrantedContracts(manifest.provides, deployment.grantedContracts);

    // The migrated legacy grant (F06), reported as its own fact. Computed from
    // the manifest already in hand rather than via `activeLegacyPrivileges`,
    // which would re-read it — the condition is identical (stamped ∩ still
    // declared), so a running install and the page describing it can never
    // disagree. Before F06 this privilege had no surface at all: an app could
    // hold a read-only view of every app's data and every stored env record, and
    // the only trace was a `warn` in the server log.
    const legacyGranted = (deployment.legacyGrantedPrivileges ?? []).filter(
      (kind) => kind === 'apps-data' && (manifest.consumes ?? []).includes(APPS_DATA_CAPABILITY),
    );

    // Coverage judgement (spec 004, FR-016/017): computed only for `backup@1`,
    // the one declared contract with a coverage concept today. Degrades to an
    // empty database list on an unreadable/unparsable compose (never throws —
    // this is a read path, like the manifest read above).
    let coverage: DeploymentContracts['coverage'];
    let databaseServices: string[] | undefined;
    if (accepts?.includes(BACKUP_CONTRACT_REF)) {
      databaseServices = await this.databaseServicesFor(deployment);
      coverage = {
        [BACKUP_CONTRACT_REF]: judgeBackupCoverage({
          accepts: true,
          participations: backupParticipations(manifest.backup),
          databaseServices,
        }),
      };
    }

    // restore@1's OWN coverage judgement (spec 008, FR-053, FR-055) — computed
    // only when the app accepts `restore@1`, mirroring `coverage`'s own
    // conditional above (so an app with no contract role at all still carries
    // no `restoreCoverage` field, exactly as it carries no `coverage`).
    // Independent of `coverage`: `accepts` here is
    // `accepts?.includes('restore@1')`, NEVER derived from `backup@1`'s
    // acceptance (R5, FR-006a), so an app can be `quiesced` for backup and
    // `incomplete` for restore on the SAME deployment. Reuses
    // `databaseServices` from the backup judgement above when already read,
    // rather than re-parsing the compose file a second time.
    let restoreCoverage: DeploymentContracts['restoreCoverage'];
    if (accepts?.includes(RESTORE_CONTRACT_REF)) {
      restoreCoverage = {
        [RESTORE_CONTRACT_REF]: judgeRestoreCoverage({
          accepts: true,
          participations: backupParticipations(manifest.backup),
          restoreDeclarations: manifest.restore ?? [],
          databaseServices: databaseServices ?? (await this.databaseServicesFor(deployment)),
        }),
      };
    }

    // `mcp@1` (spec 002): the declared endpoints, their finalize-time resolution
    // and each one's participation, only for a release that accepts it.
    let mcp: DeploymentContracts['mcp'];
    const endpoints = declaredMcpEndpoints({ accepts, mcp: manifest.mcp });
    if (endpoints.length > 0) {
      const resolution = manifest.mcpResolution ?? {};
      mcp = {
        endpoints,
        resolution,
        participation:
          this.mcpService?.participation({
            deploymentId: deployment.id,
            endpoints,
            resolution,
            mcpEnabled: deployment.mcpEnabled === true,
            consents: deployment.mcpConsents ?? [],
          }) ?? [],
      };
    }

    return {
      ...(manifest.provides ? { provides: manifest.provides } : {}),
      ...(accepts ? { accepts } : {}),
      ...(mcp ? { mcp } : {}),
      ...(hooks?.length ? { hooks } : {}),
      ...(granted.length ? { granted } : {}),
      ...(legacyGranted.length ? { legacyGranted } : {}),
      ...(coverage ? { coverage } : {}),
      ...(restoreCoverage ? { restoreCoverage } : {}),
      ...this.elevatedContractView(deployment, manifest),
    };
  }

  protected override async readActiveDeclaration(
    deployment: EnhancedDeploymentDetail,
  ): Promise<TargetDeclaration | undefined> {
    const manifest = await this.readActiveManifest(deployment);
    if (!manifest) return undefined;
    return {
      provides: manifest.provides,
      security: manifest.security,
      ingressService: manifest.ingressService ?? deployment.app,
      accepts: manifest.accepts,
      mcp: manifest.mcp,
      mcpResolution: manifest.mcpResolution,
    };
  }

  /**
   * The elevated-permission half of the grants view (spec 012, US3): what is
   * consented, what is held only as a legacy record for the running release,
   * and what the active release declares but the deployment does not hold. The
   * append-only history is on the detail itself (`grantHistory`). Read-only.
   */
  private elevatedContractView(
    deployment: EnhancedDeploymentDetail,
    manifest: FinalizedManifest,
  ): Pick<DeploymentContracts, 'elevated' | 'legacyElevated' | 'declaredNotGranted'> {
    const declared = declaredElevatedGrants(manifest.security, manifest.ingressService ?? deployment.app);
    const held = heldElevated(deployment, this.actingReleaseId(deployment));
    const legacy =
      deployment.legacyElevated && deployment.legacyElevated.releaseId === this.actingReleaseId(deployment)
        ? deployment.legacyElevated.grants
        : [];
    const heldContracts = new Set(deployment.grantedContracts ?? []);
    const declaredNotGranted = [
      ...providerGrantsFor(manifest.provides)
        .map((g) => g.ref)
        .filter((ref) => !heldContracts.has(ref)),
      ...declared.map((d) => d.id).filter((id) => !held.has(id)),
    ];
    return {
      ...(deployment.grantedElevated?.length ? { elevated: deployment.grantedElevated } : {}),
      ...(legacy.length ? { legacyElevated: legacy } : {}),
      ...(declaredNotGranted.length ? { declaredNotGranted } : {}),
    };
  }

  /**
   * The recognised database image services the deployment actually runs: every
   * service in the active release's compose whose image passes
   * `isDatabaseImage`, and whose `profiles` (if declared) intersects the
   * deployment's selected profiles — a database behind an unselected profile
   * isn't running, so it doesn't count (spec 004 edge case). Degrades to `[]`
   * on a missing/unparsable compose file; never throws (read path).
   */
  private async databaseServicesFor(deployment: EnhancedDeploymentDetail): Promise<string[]> {
    const releaseId = this.actingReleaseId(deployment);
    if (!releaseId) return [];
    const path = `deployments/${deployment.id}/releases/${releaseId}/compose-override.yml`;
    if (!(await this.storageService.fileExists(path))) return [];

    try {
      const raw = await this.storageService.readFileAsString(path);
      const doc = parseYaml(raw) as { services?: Record<string, unknown> } | undefined;
      const services = doc?.services;
      if (!services || typeof services !== 'object') return [];

      const selected = new Set(deployment.selectedProfiles ?? []);
      const out: string[] = [];
      for (const [name, raw] of Object.entries(services)) {
        if (!raw || typeof raw !== 'object') continue;
        const svc = raw as { image?: unknown; profiles?: unknown };
        if (typeof svc.image !== 'string' || !isDatabaseImage(svc.image)) continue;
        const declaredProfiles = Array.isArray(svc.profiles)
          ? svc.profiles.filter((p): p is string => typeof p === 'string')
          : [];
        if (declaredProfiles.length > 0 && !declaredProfiles.some((p) => selected.has(p))) continue;
        out.push(name);
      }
      return out;
    } catch (err) {
      this.logger.warn('Cannot compute backup coverage; the active release compose is unreadable', {
        deploymentId: deployment.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  /**
   * The app's other live copies, each with the channel it follows (#433).
   *
   * Read straight off the loaded deployment map — no catalog call and no job, so
   * this stays a pure projection of state the detail request has already paid for
   * (Constitution III). Absent rather than empty when this is the only copy, so
   * the dashboard can key the whole instance label off its presence.
   */
  protected override deploymentSiblings(deployment: EnhancedDeploymentDetail): GetDeploymentResponse['siblings'] {
    const siblings = Array.from(this.deployments.values())
      .filter((d) => d.app === deployment.app && d.id !== deployment.id)
      .map((d) => ({ id: d.id, name: d.name, channel: d.channel ?? STABLE_CHANNEL }));
    return siblings.length > 0 ? siblings : undefined;
  }

  /** Cross-app capabilities the active release declares it consumes (ADR 0002). */
  private async readActiveConsumes(deployment: EnhancedDeploymentDetail): Promise<string[]> {
    return (await this.readActiveManifest(deployment))?.consumes ?? [];
  }

  /** Elevated container permissions the active release's manifest declares. */
  private async readActiveSecurity(deployment: EnhancedDeploymentDetail): Promise<AppSecurityConfig | undefined> {
    return (await this.readActiveManifest(deployment))?.security;
  }

  /** The active release's app env (manifest `defaultEnv` + any user overrides), as
   *  a flat map — the source for the runtime `.env` Compose interpolates from.
   *  Delegates to the pure `appEnvOf` so a caller that already holds the manifest
   *  (`writeInstanceMarkers`) can flatten it without re-reading the file. */
  private async readActiveAppEnv(deployment: EnhancedDeploymentDetail): Promise<Record<string, string>> {
    return appEnvOf(await this.readActiveManifest(deployment));
  }

  /**
   * Map of compose service name -> { id, running } as the daemon currently sees
   * it. Used either side of an `up -d` to tell which containers it recreated.
   * Best-effort: a `ps` failure yields an empty map, which makes the caller
   * restart nothing rather than guess.
   */
  private async composeStateById(
    composeDir: string,
    projectName: string,
  ): Promise<Map<string, { id?: string; running: boolean }>> {
    try {
      const ps = await this.dockerService.composePs(composeDir, projectName);
      return new Map(ps.services.map((svc) => [svc.name, { id: svc.id, running: svc.state === 'running' }]));
    } catch (error) {
      this.logger.warn('Could not read compose state; skipping the explicit restart pass', {
        projectName,
        error: error instanceof Error ? error.message : String(error),
      });
      return new Map();
    }
  }

  /**
   * Restart the services an `up -d` left untouched (#457) — those that were
   * running beforehand and still have the same container id. Returns the names
   * actually restarted, for the job output. A service compose recreated has
   * already cycled; one that was not running is left alone, so a one-shot init
   * container that exited 0 is not re-run.
   *
   * A failure here is logged, not thrown: `up -d` has already succeeded, so the
   * deployment is up either way, and failing the job would misreport that. The
   * exception is a bind source that is not safe to bind on disk
   * (`assertBindSourcesSafeOnDisk`), which refuses the restart and fails the job.
   */
  private async restartUntouchedServices(
    deploymentId: string,
    composeDir: string,
    projectName: string,
    before: Map<string, { id?: string; running: boolean }>,
    profiles: ComposeProfiles | undefined,
    log: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<string[]> {
    if (before.size === 0) return [];
    const after = await this.composeStateById(composeDir, projectName);
    const restarted: string[] = [];
    for (const [name, prev] of before) {
      if (!prev.running) continue;
      const now = after.get(name);
      // Gone, or recreated by `up -d` (new container id) — nothing to do.
      if (!now || (prev.id && now.id && prev.id !== now.id)) continue;
      // A restart re-binds every source on disk, and the app's containers have
      // been running since the `up` above: check again. Unlike a failed
      // restart, a refusal here fails the job.
      await this.assertBindSourcesSafeOnDisk(deploymentId, composeDir, projectName, profiles);
      const res = await this.dockerService.composeRestart(composeDir, projectName, name, profiles);
      if (res.success) {
        restarted.push(name);
      } else {
        this.logger.warn('Service restart failed after up -d', { projectName, service: name, output: res.output });
        await log('warn', `Could not restart ${name}: ${res.output}`);
      }
    }
    if (restarted.length > 0) await log('info', `Restarted ${restarted.length} service(s): ${restarted.join(', ')}`);
    return restarted;
  }

  /**
   * Resolve the shared HTTP Basic secret for `protectedBypassPaths`, from the
   * app's OWN active appEnv — not a platform-generated value. Returns undefined
   * when the manifest declares no protectedBypassPaths (the common case, where
   * an appEnv read would be pure overhead) or declares them with no
   * `bypassAuthPasswordEnv` pointing at a key.
   *
   * A `bypassAuthPasswordEnv` that names a key missing from (or blank in)
   * defaultEnv is a manifest bug — the app package author declared the pointer
   * without also declaring the secret it points to — so this warns and returns
   * undefined rather than throwing: routing.ts already fails closed on the
   * exemption (no secret → no basicAuth middleware, no protected-bypass router),
   * so the path just falls back under the full SSO gate instead of ever being
   * left open.
   */
  private async resolveBypassAuthSecret(
    deployment: EnhancedDeploymentDetail,
    forwardAuth: AppAuthConfig['forwardAuth'],
  ): Promise<string | undefined> {
    const passwordEnv = forwardAuth?.bypassAuthPasswordEnv;
    if (!forwardAuth?.protectedBypassPaths?.length || !passwordEnv) return undefined;

    const appEnv = await this.readActiveAppEnv(deployment);
    const secret = appEnv[passwordEnv];
    if (!secret) {
      this.logger.warn('protectedBypassPaths declares bypassAuthPasswordEnv, but the key is missing/empty in appEnv', {
        deploymentId: deployment.id,
        bypassAuthPasswordEnv: passwordEnv,
      });
      return undefined;
    }
    return secret;
  }

  /**
   * Resolve the value Traefik sends as HOLA_IDENTITY_SECRET_HEADER on the gated
   * route, from the app's OWN active appEnv (`auth.forwardAuth.identitySecretEnv`).
   * Undefined when the manifest declares none.
   *
   * A pointer at a missing/blank key is a manifest bug, handled like
   * `resolveBypassAuthSecret`'s: warn and return undefined. That fails closed on
   * the app's side too — an app configured to require the header never sees it,
   * so it refuses header logins rather than trusting them unverified.
   */
  private async resolveIdentitySecret(
    deployment: EnhancedDeploymentDetail,
    forwardAuth: AppAuthConfig['forwardAuth'],
  ): Promise<string | undefined> {
    const secretEnv = forwardAuth?.identitySecretEnv;
    if (!secretEnv) return undefined;

    const appEnv = await this.readActiveAppEnv(deployment);
    const secret = appEnv[secretEnv];
    if (!secret) {
      this.logger.warn('forwardAuth declares identitySecretEnv, but the key is missing/empty in appEnv', {
        deploymentId: deployment.id,
        identitySecretEnv: secretEnv,
      });
      return undefined;
    }
    return secret;
  }

  /** Absolute path to the active release's manifest, or undefined if there's no
   *  active release. Shared by `getConfig`/`updateDeployment` so both operate on
   *  the exact same file `materializeCompose` reads at deploy time. */
  private activeManifestPath(deployment: EnhancedDeploymentDetail): string | undefined {
    const releaseId = this.actingReleaseId(deployment);
    if (!releaseId) return undefined;
    return `deployments/${deployment.id}/releases/${releaseId}/manifest.json`;
  }

  /**
   * Resolve the registry credential (if any) recorded on the active release, so
   * the runtime image can be pulled from a private registry. Returns undefined
   * when the app has no credentialRef (the common anonymous case). A credentialRef
   * that no longer resolves (credential deleted after install) throws with a clear
   * message rather than surfacing a raw docker auth error later.
   */
  override async getDeploymentCredentialRef(deploymentId: string): Promise<string | undefined> {
    await this.ensureLoaded();
    return (await this.readActiveManifest(this.requireDeployment(deploymentId)))?.credentialRef;
  }

  private async resolveRegistryAuth(deployment: EnhancedDeploymentDetail): Promise<PullCredentials[] | undefined> {
    const releaseId = this.actingReleaseId(deployment);
    if (!releaseId) return undefined;
    const credentialRef = (await this.readActiveManifest(deployment))?.credentialRef;
    if (!credentialRef) return undefined;
    const creds = await this.registryCredentials?.resolve(credentialRef);
    if (!creds) {
      throw new Error(`Registry credential not found: ${credentialRef}. Re-add it in Settings → Registry Credentials.`);
    }
    return [creds];
  }

  /** Public accessor for the active release's carry-forward config — its app env
   *  (incl. secret values) and system overrides — used by the upgrade flow to carry
   *  the operator's existing config forward onto the new release. (Ports are NOT
   *  carried: the new version's compose defines its own container ports.) */
  async getActiveConfig(deploymentId: string): Promise<ActiveConfig> {
    const deployment = this.requireDeployment(deploymentId);
    const releaseId = deployment.currentReleaseId;
    const empty: ActiveConfig = { appEnv: {}, systemOverrides: {}, retainedAppEnv: {} };
    if (!releaseId) return empty;
    // Corruption throws rather than returning `empty`: this is the promote
    // carry-forward source, so an empty return silently ships the upgraded
    // release with none of the operator's env or secrets.
    const manifest = await this.readReleaseManifest(deployment.id, releaseId);
    if (!manifest) return empty;
    const declared = new Set((manifest.appEnv ?? []).map((e) => e.key));
    const seeded = this.autoDetectedSeedValuesOf(manifest);
    const appEnv: Record<string, string> = {};
    const harvested: Record<string, string> = {};
    const operatorSet = new Set<string>();
    for (const e of manifest.appEnv ?? []) {
      // hola#781: a compose-harvested row the operator never set, still at the
      // value this release's own bundle harvested, is not the operator's
      // configuration; leaving it out lets the new release's own harvested
      // value apply. See `isUntouchedAutoDetected`.
      if (isUntouchedAutoDetected(e, seeded)) harvested[e.key] = e.value ?? '';
      else appEnv[e.key] = e.value ?? '';
      if (e.operatorSet === true) operatorSet.add(e.key);
    }
    const retainedAppEnv = await this.readRetainedAppEnv(deployment, declared, harvested, operatorSet);
    return {
      appEnv,
      systemOverrides: manifest.systemOverrides ?? {},
      retainedAppEnv,
      ...(Object.keys(harvested).length > 0 ? { harvestedAppEnv: harvested } : {}),
      ...(operatorSet.size > 0 ? { operatorSet: [...operatorSet] } : {}),
    };
  }

  /**
   * The values one release's bundle seeded into `autoDetected` rows (hola#781),
   * harvested from the compose that release stored. Only the release holding
   * a row is ever compared against: see `isUntouchedAutoDetected`.
   */
  private autoDetectedSeedValuesOf(manifest: FinalizedManifest): Map<string, Set<string>> {
    return autoDetectedSeedValues(manifest.composeOverride ?? '', this.routingService.baseDomain());
  }

  /**
   * Resolve `deployment.retainedAppEnv` (key → release id, hola#770) to values,
   * read from the release manifests that hold them. A key the active release
   * declares is skipped (its own value, or the new bundle's, is the one used); so is a key whose
   * release or manifest entry is gone, which leaves the upgrade on its existing
   * rule. A corrupt manifest throws, as for the active one: the result decides
   * what the upgrade writes.
   *
   * A remembered row that is its own release's untouched harvested default
   * (hola#781) goes to `harvested` instead, judged against the bundle of the
   * release that holds it, as the active release's rows are against theirs; a
   * remembered row the operator set adds its key to `operatorSet`.
   */
  private async readRetainedAppEnv(
    deployment: EnhancedDeploymentDetail,
    activeKeys: Set<string>,
    /** Receives each remembered value left out as an untouched harvested default. */
    harvested: Record<string, string>,
    /** Receives each remembered key the operator set. */
    operatorSet: Set<string>,
  ): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const manifests = new Map<string, { rows: Map<string, AppEnvVar>; seeded: Map<string, Set<string>> } | undefined>();
    for (const [key, releaseId] of Object.entries(deployment.retainedAppEnv ?? {})) {
      if (activeKeys.has(key)) continue;
      if (!manifests.has(releaseId)) {
        const manifest = await this.readReleaseManifest(deployment.id, releaseId);
        manifests.set(
          releaseId,
          manifest
            ? {
                rows: new Map((manifest.appEnv ?? []).map((e) => [e.key, e])),
                seeded: this.autoDetectedSeedValuesOf(manifest),
              }
            : undefined,
        );
      }
      const held = manifests.get(releaseId);
      const row = held?.rows.get(key);
      if (!held || row === undefined) continue;
      // A bundle's unchanged harvested default is not remembered either (hola#781).
      if (isUntouchedAutoDetected(row, held.seeded)) harvested[key] = row.value ?? '';
      else out[key] = row.value ?? '';
      if (row.operatorSet === true) operatorSet.add(key);
    }
    return out;
  }

  /**
   * Keep `retainedAppEnv` (hola#770) in step with an activation: every key the
   * release being left declares and the target does not now points at the
   * release being left (whose manifest holds its last effective value: only the
   * ACTIVE manifest is ever rewritten, so that value is frozen from here on),
   * and every key the target declares is forgotten (its own manifest holds it
   * now). Keys neither declares keep what they had, so a second hop through
   * releases without the key keeps the first value.
   *
   * Best effort: an unreadable manifest leaves the map as it was and logs,
   * because this record only improves a later upgrade and must not stop the
   * activation; the upgrade then applies its existing rule for that key.
   */
  protected override async trackRetainedAppEnv(
    deployment: EnhancedDeploymentDetail,
    fromReleaseId: string | undefined,
    toReleaseId: string,
  ): Promise<void> {
    try {
      const keysOf = async (releaseId: string | undefined) =>
        new Set(((await this.readReleaseManifest(deployment.id, releaseId))?.appEnv ?? []).map((e) => e.key));
      const target = await keysOf(toReleaseId);
      const leaving = fromReleaseId && fromReleaseId !== toReleaseId ? await keysOf(fromReleaseId) : new Set<string>();
      const next: Record<string, string> = { ...(deployment.retainedAppEnv ?? {}) };
      for (const key of leaving) if (!target.has(key)) next[key] = fromReleaseId as string;
      for (const key of target) delete next[key];
      if (Object.keys(next).length > 0) deployment.retainedAppEnv = next;
      else delete deployment.retainedAppEnv;
    } catch (error) {
      this.logger.warn('Could not record the settings this release does not declare; keeping the earlier record', {
        deploymentId: deployment.id,
        fromReleaseId,
        toReleaseId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Full config for the DeploymentDetail Configuration tab: the active release's
   *  typed `appEnv` rows (spec intact) + system overrides. Unlike `getActiveConfig`
   *  (value-only maps for the internal promote carry-forward merge), this is the
   *  public read-path the web UI renders via `ParamField`. */
  async getConfig(deploymentId: string): Promise<GetDeploymentConfigResponse> {
    // Rehydrate first, like every sibling per-deployment method — otherwise a
    // config read racing the initial detail fetch on a cold server sees the
    // empty in-memory map and 404s a deployment that exists on disk.
    await this.ensureLoaded();
    const deployment = this.requireDeployment(deploymentId);
    const manifestPath = this.activeManifestPath(deployment);
    if (!manifestPath) return { appEnv: [], systemOverrides: {} };
    const manifest = await this.readActiveManifest(deployment);
    if (!manifest) return { appEnv: [], systemOverrides: {} };
    // A release stored before hola#788 may hold an operator value for a setting its compose fixes;
    // what runs is the literal, so that is what is shown.
    return {
      appEnv: pinComposeLiteralEnv(manifest.appEnv ?? [], manifest.composeOverride),
      systemOverrides: manifest.systemOverrides ?? {},
    };
  }

  /**
   * Real env/system-override PATCH (#325 Configuration tab): validates the
   * incoming `appEnv` against its own typed spec (re-imposed from the stored
   * manifest — a client only ever owns `value`, mirroring the draft PATCH
   * hardening in `draft.ts`), rewrites the active release's manifest, and —
   * when the request carries an env or system-override change — queues a real
   * restart so `materializeCompose` regenerates `runtime/.env` from the
   * freshly-rewritten manifest and `docker compose up` applies it. A stopped
   * app is not restarted: the change is saved, the response carries a warning
   * and no `jobId`, and the next start applies it. Previously a logged no-op.
   */
  override async updateDeployment(
    deploymentId: string,
    request: PatchDeploymentRequest,
  ): Promise<PatchDeploymentResponse> {
    await this.ensureLoaded();
    const deployment = this.requireDeployment(deploymentId);

    this.logger.info('Updating deployment configuration', { deploymentId });

    // #428: a channel change is a metadata write only — validated up front,
    // independent of the env/systemOverrides path below (Constitution III:
    // never a job). Warn (don't block) when it makes two single-instance
    // copies of the app share a channel — unlike the create-time guard this is
    // advisory only, the change proceeds either way (it doesn't retroactively
    // violate anything). Degrades to no warning on an unreadable manifest
    // (best-effort UX, not a gate).
    //
    // The record itself is only mutated at each persist site below: the
    // env/systemOverrides path can still reject (validation failure, no active
    // release), and assigning here would leave the in-memory record following a
    // channel that never reached disk — a silent divergence until restart.
    let warnings: string[] | undefined;
    if (request.channel !== undefined) {
      assertValidChannelName(request.channel);
      const manifest = await this.readActiveManifest(deployment).catch(() => undefined);
      if (manifest?.multiInstance !== true) {
        const already = [...this.deployments.values()].some(
          (d) => d.id !== deploymentId && d.app === deployment.app && (d.channel ?? STABLE_CHANNEL) === request.channel,
        );
        if (already) {
          warnings = [
            `Another single-instance copy of '${deployment.app}' already follows channel '${request.channel}'.`,
          ];
        }
      }
    }

    const reconsent: string[] = [];
    const hasEnvChange = request.env !== undefined || (request.removeEnvKeys?.length ?? 0) > 0;
    if (!hasEnvChange && !request.systemOverrides) {
      // Nothing else to do — mirror the base class's cheap no-op path (still
      // bumps lastUpdated) rather than requiring an active release for a
      // channel-only (or otherwise empty) PATCH.
      if (request.channel !== undefined) deployment.channel = request.channel;
      deployment.lastUpdated = new Date().toISOString();
      this.deployments.set(deploymentId, deployment);
      await this.persistDeployment(deployment);
      return { ok: true, ...(warnings ? { warnings } : {}) };
    }

    const manifestPath = this.activeManifestPath(deployment);
    if (!manifestPath || !(await this.storageService.fileExists(manifestPath))) {
      throw new ConflictError('Deployment has no active release to configure');
    }
    const manifest = JSON.parse(await this.storageService.readFileAsString(manifestPath)) as FinalizedManifest;

    if (hasEnvChange) {
      // Merge-by-key (issue #332): `env` rows are upserted (spec re-imposed from
      // the stored manifest — a client only owns `value`, never the spec),
      // `removeEnvKeys` are dropped, and any stored var omitted from the request
      // is left untouched. Then validate the merged result against that spec, so
      // e.g. removing a required var is rejected rather than silently breaking
      // the app.
      //
      // A setting the compose fixes to a literal is refused (hola#788), and the stored rows are pinned
      // to what runs first, so a value stored before that rule is corrected rather than kept.
      assertNoComposeLiteralEdits(manifest.appEnv ?? [], request.env ?? [], manifest.composeOverride);
      const merged = pinComposeLiteralEnv(
        mergeAppEnv(
          pinComposeLiteralEnv(manifest.appEnv ?? [], manifest.composeOverride),
          request.env ?? [],
          request.removeEnvKeys ?? [],
        ),
        manifest.composeOverride,
      );
      // A setting an MCP endpoint's `params` bind is part of a public path (spec 002, slice 05, D05-8):
      // a value outside the placeholder grammar is refused before anything is written.
      const declaredMcp = declaredMcpEndpoints({ accepts: manifest.accepts, mcp: manifest.mcp });
      if (declaredMcp.length > 0) {
        const touched = new Set([...(request.env ?? []).map((e) => e.key), ...(request.removeEnvKeys ?? [])]);
        const bound = mcpBoundEnvKeys(declaredMcp);
        const changedBound = new Set([...touched].filter((k) => bound.has(k)));
        if (changedBound.size > 0) {
          const invalid = invalidMcpParamKeys(declaredMcp, merged, changedBound);
          if (invalid.length > 0) {
            throw new McpAccessError(
              'MCP_PARAM_VALUE_INVALID',
              `The value of ${invalid.join(', ')} is not valid in an MCP path: it must start with a letter, digit, '_', '~' or '-', use only letters, digits, '.', '_', '~' and '-', and be at most 64 characters.`,
              400,
              undefined,
              { action: 'Use a value matching ^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}$' },
            );
          }
          // Re-judged on the active manifest; a consent that no longer matches is a widening.
          const next = resolveSpecMcp({
            accepts: manifest.accepts,
            mcp: manifest.mcp,
            composeOverride: manifest.composeOverride,
            appEnv: merged,
          }).resolution;
          if (!sameMcpResolution(manifest.mcpResolution, next)) {
            manifest.mcpResolution = next;
            for (const consent of deployment.mcpConsents ?? []) {
              const endpoint = declaredMcp.find((e) => e.id === consent.endpointId);
              const snapshot = endpoint ? mcpSnapshot(endpoint, next?.[endpoint.id]) : undefined;
              if (snapshot && !sameMcpSnapshot(snapshot, consent.snapshot)) reconsent.push(consent.endpointId);
            }
          }
        }
      }
      const issues = validateParams(merged);
      const errors = issues.filter((i) => i.severity === 'error');
      if (errors.length > 0) {
        const err = new DraftValidationError('Deployment configuration update failed validation', issues);
        err.code = 'DEPLOYMENT_VALIDATION_FAILED';
        throw err;
      }
      manifest.appEnv = merged;
    }

    if (request.systemOverrides) {
      manifest.systemOverrides = request.systemOverrides;
    }

    await this.storageService.writeFile(manifestPath, JSON.stringify(manifest, null, 2), RELEASE_MANIFEST_MODE);

    // Everything that could reject has passed — now the channel change is safe
    // to apply alongside the env rewrite in the same persist.
    if (request.channel !== undefined) deployment.channel = request.channel;
    deployment.lastUpdated = new Date().toISOString();
    this.deployments.set(deploymentId, deployment);
    await this.persistDeployment(deployment);

    // A path that moved is a widening: the endpoint waits for consent again, and the gateway drops it at once.
    const mcpWarnings = reconsent.map((endpointId) => ({ code: 'MCP_RECONSENT_REQUIRED' as const, endpointId }));
    if (reconsent.length > 0) {
      warnings = [
        ...(warnings ?? []),
        ...reconsent.map(
          (id) =>
            `MCP endpoint '${id}' needs your consent again: this change moved its path, so it is withdrawn until you grant it.`,
        ),
      ];
      for (const endpointId of reconsent)
        await this.auditMcp({ action: 'params.reconsent', target: `${deploymentId}/${endpointId}`, outcome: 'ok' });
      this.scheduleMcpReconcile(deploymentId);
    }
    const mcpExtra = mcpWarnings.length > 0 ? { mcpWarnings } : {};

    // A stopped app stays stopped: the rewrite is saved and the next start
    // materializes Compose from it, the same as a grant or profile change on a
    // stopped app. Restarting it here would undo the operator's stop.
    if (isStopped(deployment)) {
      await this.loggingService.logDeployment(
        deploymentId,
        'info',
        'The configuration change is saved. The app is stopped; the change applies the next time it starts.',
      );
      return {
        ok: true,
        warnings: [...(warnings ?? []), 'The app is stopped; the change takes effect the next time it starts.'],
        ...mcpExtra,
      };
    }

    // Trigger a real redeploy: a `restart` runs the same lifecycle job as an
    // operator-initiated restart, which calls `materializeCompose` — that reads
    // the manifest fresh off disk (see `readActiveAppEnv` above), so it picks up
    // the rewrite just persisted and runs a real `docker compose up` against it.
    // Tagged `env-change` so a stop accepted before the job runs is honoured
    // (#712): the job then keeps the saved change and starts nothing.
    const { jobId } = await this.queueAction(deployment, 'restart', 'env-change');
    return { ok: true, jobId, ...(warnings ? { warnings } : {}), ...mcpExtra };
  }

  /**
   * The Compose profile state every app-directed compose call carries (#162,
   * #702): the selection becomes `COMPOSE_PROFILES`, and every profile the
   * active release declares becomes `HOLA_PROFILE_<KEY>=true|false`. A manifest
   * that cannot be read leaves `declared` empty rather than failing the call: a
   * `down` must still work on a deployment whose manifest is corrupt, and the
   * deploy paths refuse that manifest on their own (`readReleaseManifest`).
   */
  private async composeProfiles(deploymentId: string): Promise<ComposeProfileSet> {
    const deployment = this.deployments.get(deploymentId);
    const selected = deployment?.selectedProfiles ?? [];
    let declared: string[] = [];
    if (deployment) {
      try {
        declared = ((await this.readActiveManifest(deployment))?.profiles ?? []).map((p) => p.key);
      } catch {
        declared = [];
      }
    }
    return { selected, declared };
  }

  override async getProfiles(deploymentId: string): Promise<GetDeploymentProfilesResponse> {
    await this.ensureLoaded();
    const deployment = this.requireDeployment(deploymentId);
    const declared = (await this.readActiveManifest(deployment))?.profiles ?? [];
    const on = new Set(deployment.selectedProfiles ?? []);
    return { declared, selected: declared.filter((p) => on.has(p.key)).map((p) => p.key) };
  }

  protected async releaseComposeText(deploymentId: string, releaseId: string | undefined): Promise<string | undefined> {
    return this.readReleaseCompose(deploymentId, releaseId);
  }

  /** A release's stored compose text, or undefined when there is none or it cannot be read. Never throws. */
  private async readReleaseCompose(deploymentId: string, releaseId: string | undefined): Promise<string | undefined> {
    if (!releaseId) return undefined;
    const path = `deployments/${deploymentId}/releases/${releaseId}/compose-override.yml`;
    try {
      if (!(await this.storageService.fileExists(path))) return undefined;
      return await this.storageService.readFileAsString(path);
    } catch {
      return undefined;
    }
  }

  /**
   * Fit the selection to the release a promote or rollback just made active
   * (#711, {@link resolveProfilesForRelease}): keys it no longer declares are
   * dropped, each with a deployment-log line; profiles it adds stay off and are
   * named in one line with how to enable them; a new profile that now gates a
   * service the previous release ran is turned on and logged. A target manifest
   * that is missing or unreadable leaves the selection alone: the deploy job
   * refuses a corrupt manifest on its own, and this runs after the pointer has
   * moved, where a throw would leave a switched release with no job.
   */
  protected override async applyReleaseProfiles(
    deploymentId: string,
    fromReleaseId: string | undefined,
    toReleaseId: string,
  ): Promise<string[]> {
    const deployment = this.requireDeployment(deploymentId);
    const previous = [...(deployment.selectedProfiles ?? [])];
    const readManifest = async (releaseId: string | undefined) => {
      try {
        return await this.readReleaseManifest(deploymentId, releaseId);
      } catch {
        return undefined;
      }
    };
    const next = await readManifest(toReleaseId);
    if (!next) return previous;
    const before = fromReleaseId ? await readManifest(fromReleaseId) : undefined;
    const declared = next.profiles ?? [];
    const resolution = resolveProfilesForRelease({
      previousSelected: previous,
      previousDeclared: before ? (before.profiles ?? []).map((p) => p.key) : undefined,
      nextDeclared: declared,
      previousCompose: composeServiceProfiles(await this.readReleaseCompose(deploymentId, fromReleaseId)),
      nextCompose: composeServiceProfiles(await this.readReleaseCompose(deploymentId, toReleaseId)),
    });

    const changed =
      resolution.selected.length !== previous.length || resolution.selected.some((k, i) => k !== previous[i]);
    if (changed) {
      if (resolution.selected.length) deployment.selectedProfiles = resolution.selected;
      else delete deployment.selectedProfiles;
      deployment.lastUpdated = new Date().toISOString();
      this.deployments.set(deploymentId, deployment);
      await this.persistDeployment(deployment);
    }

    const version = next.version ? `version ${next.version}` : 'this release';
    const log = (message: string) => this.loggingService.logDeployment(deploymentId, 'info', message);
    for (const key of resolution.dropped) {
      await log(
        `Compose profile '${key}' is not declared by ${version}; it was turned off. Its containers are removed when the release is deployed; its data is kept.`,
      );
    }
    for (const key of resolution.carried) {
      await log(
        `Compose profile '${key}' is new in ${version} and was turned on: it runs a service the previous release ran, which would otherwise stop.`,
      );
    }
    if (resolution.offered.length) {
      const named = resolution.offered.map((key) => {
        const label = declared.find((p) => p.key === key)?.label;
        return label && label !== key ? `${key} (${label})` : key;
      });
      await log(
        `New optional profile${named.length === 1 ? '' : 's'} in ${version}, left off: ${named.join(', ')}. ` +
          `Turn one on with: hola profiles ${deploymentId} --enable <key>`,
      );
    }
    if (resolution.dropped.length || resolution.carried.length || resolution.offered.length) {
      this.logger.info('Compose profiles re-resolved for a release switch', {
        deploymentId,
        toReleaseId,
        ...resolution,
      });
    }
    return previous;
  }

  /**
   * Change which optional Compose profiles an installed app runs (#702). The
   * selection is validated against the ACTIVE release's manifest and persisted
   * first, so it is what every later compose call carries; the change is then
   * applied by a lifecycle job (`PROFILES_ACTION`) under the per-deployment
   * lock. Refused while other work is in flight, like private ingress: which
   * containers to remove is decided against the set running now.
   */
  override async setProfiles(deploymentId: string, body: unknown): Promise<SetDeploymentProfilesResponse> {
    await this.ensureLoaded();
    const deployment = this.requireDeployment(deploymentId);
    const manifest = await this.readActiveManifest(deployment);
    if (!manifest) throw new ConflictError('Deployment has no active release to configure');
    const previous = [...(deployment.selectedProfiles ?? [])];
    const plan = planProfileChange(manifest.profiles ?? [], previous, body);
    // The selection is persisted before the job that applies it, so a job that
    // failed (a refused pull, a removal Docker rejected) leaves the deployment
    // in `error` with the NEW set saved. Sending that same set again is how the
    // operator retries it: on an errored app an unchanged set re-runs the job,
    // which decides what to remove from the containers that exist, not from the
    // previous selection. Anywhere else it is a no-op.
    const reapply = !plan.changed && deployment.status === 'error';
    if (!plan.changed && !reapply) {
      return { ok: true, changed: false, selected: plan.selected, enabled: [], disabled: [] };
    }
    this.assertNotBusy(deploymentId, 'profiles');

    let summary: string;
    if (plan.changed) {
      if (plan.selected.length) deployment.selectedProfiles = plan.selected;
      else delete deployment.selectedProfiles;
      deployment.lastUpdated = new Date().toISOString();
      this.deployments.set(deploymentId, deployment);
      await this.persistDeployment(deployment);

      const parts = [
        plan.enabled.length ? `enabled ${plan.enabled.join(', ')}` : '',
        plan.disabled.length ? `disabled ${plan.disabled.join(', ')}` : '',
      ].filter(Boolean);
      summary = `Compose profiles changed: ${parts.join('; ')} (now: ${plan.selected.length ? plan.selected.join(', ') : 'none'}).`;
      this.logger.info('Compose profiles changed', { deploymentId, enabled: plan.enabled, disabled: plan.disabled });
    } else {
      summary = `Re-applying Compose profiles after a failed change (now: ${plan.selected.length ? plan.selected.join(', ') : 'none'}).`;
      this.logger.info('Compose profiles re-applied', { deploymentId, selected: plan.selected });
    }

    const warnings: string[] = [];
    let jobId: string | undefined;
    if (deployment.status === 'stopped') {
      // `stop` already ran `down` with the previous set, so nothing of a disabled
      // profile is left running; the next start brings up the new set.
      await this.loggingService.logDeployment(
        deploymentId,
        'info',
        `${summary} The app is stopped; the change applies the next time it starts.`,
      );
      warnings.push('The app is stopped; the new profiles take effect the next time it starts.');
    } else {
      await this.loggingService.logDeployment(deploymentId, 'info', summary);
      const job = await this.jobService.createJob({
        type: mapActionToJobType('restart'),
        deploymentId,
        payload: { action: PROFILES_ACTION, previousProfiles: previous, selectedProfiles: plan.selected },
      });
      jobId = job.id;
      // A stop accepted while the job was being created is not overwritten:
      // the job finds the app stopped and only keeps the saved change (#712).
      if (!isStopped(deployment)) applyActionStatus(deployment, 'restart');
      this.deployments.set(deploymentId, deployment);
      await this.persistDeployment(deployment);
    }
    return {
      ok: true,
      changed: plan.changed,
      selected: plan.selected,
      enabled: plan.enabled,
      disabled: plan.disabled,
      ...(jobId ? { jobId } : {}),
      ...(warnings.length ? { warnings } : {}),
    };
  }

  /**
   * The removal step of a profile-change job (#702): stop and remove every
   * service no selected profile runs that still has a container. Decided from
   * the documents Compose renders ({@link servicesLeavingProfiles}): once with
   * every profile on (declared, previous and new) for the services a profile
   * can bring up, once with the new selection for the ones `up` will run, and
   * against the project's actual containers, so a retry after a failed change
   * still finds what a disabled profile left running. `compose rm -s -f` keeps
   * named and anonymous volumes and never touches the bind-mounted data under
   * the app's data root, so turning a profile back on finds its data again.
   * Runs after the pull and right before `up`, so a refused pull tears nothing
   * down. A removal that fails fails the job.
   */
  private async removeDeselectedProfileServices(
    deployment: EnhancedDeploymentDetail,
    previous: readonly string[],
    composeDir: string,
    log: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
    releaseSwitch?: { previousCompose: ReadonlyMap<string, readonly string[]> | undefined; beforeRemoval: () => void },
  ): Promise<void> {
    const projectName = this.projectName(deployment.id);
    const next = await this.composeProfiles(deployment.id);
    // A release switch of an app with no profiles on either side has nothing
    // a profile ran, so it asks Docker nothing (#711).
    if (releaseSwitch && previous.length === 0 && next.declared.length === 0) return;
    const widest: ComposeProfileSet = {
      selected: [...new Set([...next.declared, ...previous, ...next.selected])],
      declared: next.declared,
    };
    const renderedWidest = await this.dockerService.composeConfig(composeDir, projectName, widest);
    if (!renderedWidest.success) {
      throw new Error(`Could not resolve the Compose configuration with every profile on: ${renderedWidest.output}`);
    }
    const renderedNext = await this.dockerService.composeConfig(composeDir, projectName, next);
    if (!renderedNext.success) {
      throw new Error(`Could not resolve the Compose configuration for the selected profiles: ${renderedNext.output}`);
    }
    const existing = (await this.dockerService.composeHealth(projectName)).map((c) => c.name);
    const leaving = servicesLeavingProfiles(renderedWidest.config, renderedNext.config, existing);
    // On a release switch, also the services the previous release ran for a
    // selected profile that the new compose no longer has at all (#711).
    const departed = releaseSwitch
      ? servicesDepartedWithRelease(releaseSwitch.previousCompose, previous, renderedWidest.config, existing)
      : [];
    if (leaving.length === 0 && departed.length === 0) {
      if (!releaseSwitch) await log('info', 'No service of a profile turned off is running; nothing to remove.');
      return;
    }
    releaseSwitch?.beforeRemoval();
    for (const service of leaving) {
      await log(
        'info',
        releaseSwitch
          ? `Stopping and removing ${service} (no selected profile runs it in this release). Its data is kept.`
          : `Stopping and removing ${service} (profile turned off). Its data is kept.`,
      );
      const rm = await this.dockerService.composeRemoveService(composeDir, projectName, service, widest);
      if (!rm.success) {
        throw new Error(`Could not stop and remove ${service} for the disabled profile: ${rm.output}`);
      }
    }
    for (const service of departed) {
      await log(
        'info',
        `Stopping and removing ${service} (the previous release ran it for a selected profile; this release no longer has it). Its data is kept.`,
      );
      const rm = await this.dockerService.removeServiceContainers(projectName, service);
      if (!rm.success) {
        throw new Error(`Could not stop and remove ${service}, which this release no longer has: ${rm.output}`);
      }
    }
  }

  /** The active release's declared ingress/web compose service, if any. */
  private async readActiveIngressService(deployment: EnhancedDeploymentDetail): Promise<string | undefined> {
    return (await this.readActiveManifest(deployment))?.ingressService;
  }

  // ───────────────────────── Private Tailscale ingress (spec 010) ─────────────────────────

  /**
   * Make the routing map agree with the private-ingress setting (#596). Called
   * from the lifecycle job right after `up`, so a switch to or from
   * `tailscale-only`, or a disable, changes the route in the SAME job that
   * applied it. Only deployments that carry a setting are touched; everything
   * else keeps exactly the route activation it had.
   */
  private async tsSyncRoute(deployment: EnhancedDeploymentDetail): Promise<void> {
    if (!deployment.tailscaleIngress) return;
    await this.routingService.activateRoute(this.routingRuleFor(deployment));
  }

  private tsCredentialPath(deploymentId: string): string {
    return `deployments/${deploymentId}/tailscale/credential`;
  }

  private async tsTarget(deploymentId: string): Promise<TailscaleTarget> {
    return {
      projectPath: this.runtimeDir(deploymentId),
      projectName: this.projectName(deploymentId),
      profiles: await this.composeProfiles(deploymentId),
    };
  }

  private tsStateVolume(deploymentId: string): string {
    return `${this.projectName(deploymentId)}_${TAILSCALE_STATE_VOLUME}`;
  }

  private tsNetworks(deploymentId: string): string[] {
    return [TAILSCALE_BACKEND_NETWORK, TAILSCALE_EGRESS_NETWORK].map((n) => `${this.projectName(deploymentId)}_${n}`);
  }

  private async tsCredentialHeld(deploymentId: string): Promise<boolean> {
    return this.storageService.fileExists(this.tsCredentialPath(deploymentId));
  }

  private async tsDeleteCredential(deploymentId: string): Promise<void> {
    try {
      if (await this.tsCredentialHeld(deploymentId))
        await this.storageService.deleteFile(this.tsCredentialPath(deploymentId));
    } catch (error) {
      this.logger.warn('Could not delete the private-ingress credential file', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Services declared by the active release's compose, for backend choice and validation. */
  private async tsDeclaredServices(
    deployment: EnhancedDeploymentDetail,
  ): Promise<Array<{ name: string; hasNetworkMode: boolean }>> {
    const releaseId = this.actingReleaseId(deployment);
    if (!releaseId) return [];
    const src = `deployments/${deployment.id}/releases/${releaseId}/compose-override.yml`;
    try {
      if (!(await this.storageService.fileExists(src))) return [];
      const doc = parseYaml(await this.storageService.readFileAsString(src)) as {
        services?: Record<string, Record<string, unknown> | null>;
      } | null;
      return Object.entries(doc?.services ?? {}).map(([name, svc]) => ({
        name,
        hasNetworkMode: svc?.network_mode !== undefined,
      }));
    } catch {
      return [];
    }
  }

  private async tsDefaults(deployment: EnhancedDeploymentDetail): Promise<TailscaleIngressDefaults> {
    const services = await this.tsDeclaredServices(deployment);
    const ingress = (await this.readActiveIngressService(deployment).catch(() => undefined)) ?? deployment.app;
    const names = services.map((s) => s.name);
    const service = names.includes(ingress) ? ingress : (names[0] ?? ingress);
    const releaseId = this.actingReleaseId(deployment);
    const release = releaseId ? this.releases.get(releaseId) : undefined;
    const port = release?.ports?.[0]?.container ?? null;
    const blockedBy = await this.tsAuthBlockingTailscaleOnly(deployment);
    return {
      backend: { service, port },
      services: names,
      tag: DEFAULT_TAILSCALE_TAG,
      mode: 'https',
      listenPort: DEFAULT_TAILSCALE_LISTEN_PORT,
      requiresForwardAuthAcknowledgement: await this.tsRequiresForwardAuthAck(deployment),
      exposure: 'both',
      tailscaleOnlySupported: !blockedBy,
      ...(blockedBy
        ? {
            tailscaleOnlyUnsupportedReason: `This app signs in with ${blockedBy}, which is tied to its public hostname; Tailscale-only removes that hostname.`,
          }
        : {}),
    };
  }

  /**
   * The active release's auth mode when it needs the Traefik hostname (#596):
   * `native-oidc` (redirect URI) or `forward-auth` (the gate, including a
   * `fallback: forward-auth`). `native-ldap` and no auth do not.
   */
  private async tsAuthBlockingTailscaleOnly(deployment: EnhancedDeploymentDetail): Promise<string | undefined> {
    const declared = await this.readActiveAuth(deployment).catch(() => undefined);
    const mode = declared?.mode ?? deployment.metadata?.auth?.mode;
    if (mode === 'native-oidc' || mode === 'forward-auth') return mode;
    if (declared?.fallback === 'forward-auth') return 'forward-auth';
    return undefined;
  }

  private async tsRequiresForwardAuthAck(deployment: EnhancedDeploymentDetail): Promise<boolean> {
    if (deployment.metadata?.auth?.mode === 'forward-auth') return true;
    if (deployment.metadata?.auth) return false;
    const declared = await this.readActiveAuth(deployment).catch(() => undefined);
    return declared?.mode === 'forward-auth';
  }

  private tsSettingForDriver(setting: TailscaleIngressSetting): TailscaleSetting {
    return {
      serviceName: setting.serviceName,
      tag: setting.tag,
      mode: setting.mode,
      listenPort: setting.listenPort,
      nodeName: setting.nodeName,
      backend: { port: setting.backend.port },
    };
  }

  protected override tsInvalidate(deploymentId: string): void {
    this.tsStatusCache.delete(deploymentId);
  }

  protected override tsForget(deploymentId: string): void {
    this.tsStatusCache.delete(deploymentId);
    this.tsBackendProblems.delete(deploymentId);
    this.tsHookErrors.delete(deploymentId);
    this.tsLastUp.delete(deploymentId);
    this.tsRemovalReports.delete(deploymentId);
    this.tsPendingSignedOut.delete(deploymentId);
  }

  protected override tsRemovalMessage(nodeName: string, signedOut: boolean | null): string {
    const base = `Delete the device record '${nodeName}' in the Tailscale admin console (Machines) so it does not linger.`;
    if (signedOut === true)
      return `The device '${nodeName}' was signed out of the tailnet and no longer serves. ${base}`;
    if (signedOut === false) {
      return `The device '${nodeName}' could NOT be signed out and may still be signed in to your tailnet. Remove it in the Tailscale admin console (Machines > ${nodeName} > Delete) to revoke it. ${base}`;
    }
    return `Disabling: the device '${nodeName}' will be signed out when the app restarts. ${base}`;
  }

  /** Bound a best-effort step so a hung tailnet can never hold a job. */
  private async tsBounded<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<T>((resolve) => {
          timer = setTimeout(() => resolve(fallback), ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  override async getTailscaleIngress(
    deploymentId: string,
    options?: { refresh?: boolean },
  ): Promise<GetTailscaleIngressResponse> {
    await this.ensureLoaded();
    const deployment = this.requireDeployment(deploymentId);
    const setting = deployment.tailscaleIngress ?? null;
    const defaults = await this.tsDefaults(deployment);
    const guidance = buildTailscaleGuidance(
      setting
        ? { serviceName: setting.serviceName, tag: setting.tag, listenPort: setting.listenPort, mode: setting.mode }
        : {
            serviceName: `svc:${slugifySubdomain(deployment.app) || 'app'}`,
            tag: defaults.tag,
            listenPort: defaults.listenPort,
            mode: defaults.mode,
          },
    );
    return {
      setting,
      credentialHeld: await this.tsCredentialHeld(deploymentId),
      defaults,
      status: await this.tsComputeStatus(deployment, options?.refresh === true),
      guidance,
    };
  }

  /**
   * Status, plus the operator-facing consequences that only exist when the
   * deployment has no Traefik route (#596). Decided at READ time from the
   * active release, so it survives a server restart and an upgrade/rollback.
   */
  private async tsComputeStatus(
    deployment: EnhancedDeploymentDetail,
    refresh: boolean,
  ): Promise<TailscaleIngressStatus> {
    const status = await this.tsComputeStatusCore(deployment, refresh);
    const setting = deployment.tailscaleIngress;
    if (!setting?.enabled || hasTraefikRoute(setting)) return status;
    const blockedBy = await this.tsAuthBlockingTailscaleOnly(deployment);
    if (blockedBy) {
      // Kept private on purpose: restoring the route here would widen exposure
      // silently. Say plainly that sign-in cannot work, and how to fix it.
      return {
        ...status,
        message: `${status.message} This release signs in with ${blockedBy}, which needs the app's public hostname; with Tailscale-only exposure sign-in cannot work.`,
        action: 'Edit private ingress and switch exposure to "both" to restore the public address and sign-in.',
      };
    }
    if (status.state === 'error') {
      return {
        ...status,
        action: `${status.action ? `${status.action} ` : ''}This app has no public address (Tailscale-only), so it is unreachable until this is fixed; or switch exposure to "both" to restore the public address.`,
      };
    }
    return status;
  }

  private async tsComputeStatusCore(
    deployment: EnhancedDeploymentDetail,
    refresh: boolean,
  ): Promise<TailscaleIngressStatus> {
    const observedAt = new Date().toISOString();
    const setting = deployment.tailscaleIngress;
    if (!setting || !setting.enabled) {
      const report = this.tsRemovalReports.get(deployment.id);
      return {
        state: 'off',
        message: setting?.removalPending
          ? this.tsRemovalMessage(setting.nodeName, null)
          : (report?.message ?? 'Private Tailscale ingress is off.'),
        observedAt,
      };
    }
    const base = { port: setting.listenPort, nodeName: setting.nodeName, observedAt };

    // Decided from the active release at READ time so it survives a server restart.
    const declared = await this.tsDeclaredServices(deployment);
    const backend = declared.find((s) => s.name === setting.backend.service);
    if (!backend || backend.hasNetworkMode) {
      return {
        ...base,
        state: 'error',
        message: !backend
          ? `The backend service '${setting.backend.service}' is not declared by the active release (an upgrade or rollback removed it), so nothing is forwarded.`
          : `The backend service '${setting.backend.service}' uses network_mode and cannot be attached, so nothing is forwarded.`,
        action: 'Choose a backend service the active release declares (Edit private ingress).',
      };
    }

    if (deployment.status !== 'running') {
      return {
        ...base,
        state: 'disconnected',
        message: 'The app is not running, so the private address is not serving.',
      };
    }

    const cached = this.tsStatusCache.get(deployment.id);
    if (!refresh && cached && Date.now() - cached.at < TS_STATUS_TTL_MS) return cached.status;

    const obs = await this.tailscale.observe(await this.tsTarget(deployment.id), setting.serviceName);
    let status: TailscaleIngressStatus;
    const hookError = this.tsHookErrors.get(deployment.id);
    if (obs.probeFailed) {
      const sinceUp = Date.now() - (this.tsLastUp.get(deployment.id) ?? 0);
      status =
        sinceUp < TS_STARTING_WINDOW_MS
          ? { ...base, state: 'starting', message: 'The companion is starting.' }
          : {
              ...base,
              state: 'error',
              message: 'The companion is not responding.',
              action: 'Restart the app. If this persists, check the app logs for the hola-tailscale container.',
            };
    } else if (hookError && obs.state !== 'connected' && obs.state !== 'needs-sign-in') {
      status = { ...base, state: 'error', message: hookError, action: 'Fix the cause, then restart the app to retry.' };
    } else {
      status = {
        ...base,
        state: obs.state,
        message: obs.message,
        ...(obs.dnsName ? { dnsName: obs.dnsName } : {}),
        ...(obs.addresses ? { addresses: obs.addresses } : {}),
      };
      if (obs.state === 'needs-sign-in') {
        status.action = (await this.tsCredentialHeld(deployment.id))
          ? 'A credential is held but sign-in has not completed. Check it is valid and unexpired, supply a new one if not, then restart the app.'
          : 'Supply a new Tailscale credential (the device identity expired, was revoked, or was never signed in).';
        if (hookError) status.message = hookError;
      } else if (obs.state === 'waiting-for-approval') {
        status.action = `In the Tailscale admin console: define the Service ${setting.serviceName} if you have not, then approve this host (${setting.nodeName}) for it, or add an auto-approver.`;
      } else if (obs.state === 'disconnected') {
        status.action =
          'Check the host can reach the internet and that the device was not expired or removed in the Tailscale admin console.';
      } else if (obs.state === 'error') {
        status.action = 'Restart the app; if it persists, check the hola-tailscale container logs.';
      }
    }
    this.tsStatusCache.set(deployment.id, { at: Date.now(), status });
    if (status.state === 'connected' && status.dnsName) await this.tsRememberDnsName(deployment, status.dnsName);
    return status;
  }

  /** Persist the last observed tailnet name (#596); refresh the registry feed when it changed. */
  private async tsRememberDnsName(deployment: EnhancedDeploymentDetail, dnsName: string): Promise<void> {
    const setting = deployment.tailscaleIngress;
    if (!setting || setting.lastDnsName === dnsName) return;
    setting.lastDnsName = dnsName;
    this.deployments.set(deployment.id, deployment);
    try {
      await this.persistDeployment(deployment);
    } catch (error) {
      this.logger.warn('Could not persist the observed private-ingress name', {
        deploymentId: deployment.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (!hasTraefikRoute(setting)) await this.reconcileAppRegistry();
  }

  override async setTailscaleIngress(deploymentId: string, body: unknown): Promise<SetTailscaleIngressResponse> {
    await this.ensureLoaded();
    const deployment = this.requireDeployment(deploymentId);
    const existing = deployment.tailscaleIngress;

    const services = await this.tsDeclaredServices(deployment);
    const defaults = await this.tsDefaults(deployment);
    const credentialHeld = await this.tsCredentialHeld(deploymentId);
    const result = validateTailscaleIngressInput(body, {
      services,
      defaultBackend: defaults.backend,
      requiresForwardAuthAcknowledgement: defaults.requiresForwardAuthAcknowledgement,
      identityEnrolled: Boolean(existing?.enrolledAt),
      credentialHeld,
      tailscaleOnlyBlockedByAuth: await this.tsAuthBlockingTailscaleOnly(deployment),
    });
    if (!result.ok) {
      // Same shape as INVALID_CHANNEL: the specific code IS the top-level code.
      const err = new ValidationError(result.message, {
        ...(result.field ? { field: result.field } : {}),
        ...(result.details ?? {}),
      });
      err.code = result.code;
      throw err;
    }
    const v = result.value;
    await this.tsAssertCanGoTailscaleOnly(deployment, existing, v);
    // An enrolled device keeps its name across a Service rename (the tailnet
    // already knows it by that name), so the device name is decided here, once.
    const nodeName = existing?.enrolledAt ? existing.nodeName : v.nodeName;

    // One Service name — and one device name — per host, counting settings that
    // still own a device. The device name is checked too: a rename keeps the old
    // one, and `nodeNameFor` truncates, so two settings can derive the same name.
    // Two companions with one hostname get a suffixed second record on the
    // tailnet, and every cleanup message would then name the OTHER deployment's
    // live device as the one to delete.
    for (const other of this.deployments.values()) {
      if (other.id === deploymentId) continue;
      const o = other.tailscaleIngress;
      if (!o || !(o.enabled || o.removalPending)) continue;
      if (o.serviceName === v.serviceName) {
        throw new ConflictError(
          `The Service name ${v.serviceName} is already used by another deployment on this host.`,
          {
            code: 'TAILSCALE_SERVICE_NAME_TAKEN',
            deploymentId: other.id,
          },
        );
      }
      if (o.nodeName === nodeName) {
        throw new ConflictError(
          `The Tailscale device name ${nodeName} (derived from ${v.serviceName}) is already used by another deployment on this host. Choose a different Service name.`,
          { code: 'TAILSCALE_SERVICE_NAME_TAKEN', deploymentId: other.id },
        );
      }
    }
    if (existing?.removalPending) {
      throw new ConflictError('Private ingress for this deployment is still being removed; wait for it to finish.', {
        code: 'DEPLOYMENT_BUSY',
        deploymentId,
        operation: 'tailscale-ingress',
      });
    }
    this.assertNotBusy(deploymentId, 'tailscale-ingress');

    // The credential goes to a 0600 file and nowhere else: not the record, not the job payload, not a log line.
    if (v.authKey) {
      await this.storageService.ensureDir(`deployments/${deploymentId}/tailscale`, 0o700);
      await this.storageService.writeFile(this.tsCredentialPath(deploymentId), v.authKey, 0o600);
    }

    const warnings: string[] = [];
    if (existing?.enrolledAt && existing.tag !== v.tag) {
      warnings.push(
        'The device is already signed in; a changed tag takes effect only after disabling and re-enabling private ingress.',
      );
    }
    const setting: TailscaleIngressSetting = {
      enabled: true,
      serviceName: v.serviceName,
      tag: v.tag,
      backend: v.backend,
      mode: v.mode,
      listenPort: v.listenPort,
      forwardAuthAcknowledged: v.forwardAuthAcknowledged,
      nodeName,
      exposure: v.exposure,
      ...(existing?.lastDnsName ? { lastDnsName: existing.lastDnsName } : {}),
      ...(existing?.applied ? { applied: existing.applied } : {}),
      ...(existing?.enrolledAt ? { enrolledAt: existing.enrolledAt } : {}),
      updatedAt: new Date().toISOString(),
    };
    deployment.tailscaleIngress = setting;
    deployment.lastUpdated = new Date().toISOString();
    this.deployments.set(deploymentId, deployment);
    await this.persistDeployment(deployment);
    this.tsInvalidate(deploymentId);
    this.tsHookErrors.delete(deploymentId);
    this.tsRemovalReports.delete(deploymentId);

    let jobId: string | undefined;
    if (deployment.status === 'running') {
      ({ jobId } = await this.queueAction(deployment, 'restart', 'tailscale-ingress'));
    } else {
      warnings.push('The app is not running; private ingress takes effect the next time it starts.');
      // Saved only: no job will run. Keep the routing map agreeing with the
      // record (the reserved/held host, or the restored route) now (#596).
      if (deployment.currentReleaseId) await this.routingService.activateRoute(this.routingRuleFor(deployment));
    }
    return {
      ok: true,
      ...(jobId ? { jobId } : {}),
      setting,
      credentialHeld: await this.tsCredentialHeld(deploymentId),
      ...(warnings.length ? { warnings } : {}),
    };
  }

  /**
   * The lockout guard (#596). Entering `tailscale-only` removes the only other
   * way in, so it is refused unless a FRESH status read says the private
   * address is `connected` right now. A stopped app, a first-time enable and an
   * unapproved Service all fail it, which is the point: the flow is enable as
   * `both`, get it connected, then switch.
   *
   * Staying `tailscale-only` with the connection settings unchanged (e.g. to
   * supply a replacement credential) is allowed without the read — the app is
   * already private and refusing would block the repair. Changing the Service,
   * tag, mode, port or backend while `tailscale-only` is refused: the connection
   * proven was the old one's.
   */
  private async tsAssertCanGoTailscaleOnly(
    deployment: EnhancedDeploymentDetail,
    existing: TailscaleIngressSetting | undefined,
    v: {
      serviceName: string;
      tag: string;
      mode: string;
      listenPort: number;
      backend: { service: string; port: number };
      exposure: string;
    },
  ): Promise<void> {
    if (v.exposure !== 'tailscale-only') return;
    const wasOnly = Boolean(existing?.enabled) && tailscaleExposureOf(existing) === 'tailscale-only';
    const changed =
      !existing ||
      existing.serviceName !== v.serviceName ||
      existing.tag !== v.tag ||
      existing.mode !== v.mode ||
      existing.listenPort !== v.listenPort ||
      existing.backend.service !== v.backend.service ||
      existing.backend.port !== v.backend.port;
    if (wasOnly && !changed) return;

    let state: TailscaleIngressStatus['state'] = 'off';
    let message = 'Private ingress is not enabled yet; enable it with exposure "both", get it connected, then switch.';
    let reason: 'not-connected' | 'connection-settings-changed' = 'not-connected';
    if (wasOnly && changed) {
      reason = 'connection-settings-changed';
      state = 'connected';
      message =
        'The Service settings cannot change while exposure is Tailscale-only: the new Service would be untested and the app has no other way in. Switch exposure to "both", change it, get it connected, then switch back.';
    } else if (existing?.enabled && !existing.removalPending) {
      const status = await this.tsComputeStatus(deployment, true);
      if (status.state === 'connected' && !changed) return;
      state = status.state;
      message =
        status.state === 'connected'
          ? 'The Service settings changed in this request; connect with the new settings under exposure "both" first.'
          : `The private address is not connected (${status.state}), so removing the normal address would leave the app unreachable. ${status.message}`;
    }
    throw new ConflictError(message, {
      code: 'TAILSCALE_ONLY_NOT_CONNECTED',
      reason,
      state,
      deploymentId: deployment.id,
    });
  }

  override async disableTailscaleIngress(deploymentId: string): Promise<DisableTailscaleIngressResponse> {
    await this.ensureLoaded();
    const deployment = this.requireDeployment(deploymentId);
    const setting = deployment.tailscaleIngress;
    if (!setting) return { ok: true };
    this.assertNotBusy(deploymentId, 'tailscale-ingress');

    if (deployment.status === 'running') {
      if (!setting.removalPending) {
        deployment.tailscaleIngress = {
          ...setting,
          enabled: false,
          removalPending: true,
          updatedAt: new Date().toISOString(),
        };
        this.deployments.set(deploymentId, deployment);
        await this.persistDeployment(deployment);
        this.tsInvalidate(deploymentId);
      }
      const { jobId } = await this.queueAction(deployment, 'restart', 'tailscale-ingress');
      return {
        ok: true,
        jobId,
        removal: {
          nodeName: setting.nodeName,
          signedOut: null,
          message: this.tsRemovalMessage(setting.nodeName, null),
        },
      };
    }

    // Not `running` per the record — but the record can say so while the
    // containers are up (a failed job leaves `error`, a crash mid-job leaves
    // `installing`). So ask Docker rather than trust the status: a companion
    // still running here must be signed out and removed now, or it outlives the
    // setting as an orphan that `up -d` (no `--remove-orphans`) never removes,
    // still signed in and still serving the Service. When it is genuinely gone
    // (a stopped app), the device cannot be signed out; clean up locally.
    return this.jobService.runExclusive(deploymentId, async () => {
      const removal = await this.tsRemoveWhileNotRunning(deployment, setting);
      return { ok: true as const, removal };
    });
  }

  /**
   * Remove private ingress from an app that is not running, under the
   * per-deployment lock: the request on a stopped app, and a private-ingress
   * job that found its app stopped (#712). A companion still running is signed
   * out and removed first; then the local state and the setting go, and the
   * route a `tailscale-only` setting withheld is restored. Throws, leaving the
   * setting in place, when the companion cannot be removed.
   */
  private async tsRemoveWhileNotRunning(
    deployment: EnhancedDeploymentDetail,
    setting: TailscaleIngressSetting,
  ): Promise<TailscaleRemovalReport> {
    const deploymentId = deployment.id;
    let signedOut = false;
    if (await this.tsCompanionRunning(deploymentId)) {
      signedOut = await this.tsOffboard(deploymentId, setting);
      const rm = await this.dockerService.composeRemoveService(
        this.runtimeDir(deploymentId),
        this.projectName(deploymentId),
        TAILSCALE_SERVICE,
        await this.composeProfiles(deploymentId),
      );
      if (!rm.success) {
        this.tsInvalidate(deploymentId);
        throw new ServiceError(
          'Could not remove the private-ingress companion container, so private ingress was left in place rather than half-removed. Retry, or stop the app and retry.',
        );
      }
    }
    await this.tsRemoveLocalState(deploymentId);
    this.tsPendingSignedOut.delete(deploymentId);
    delete deployment.tailscaleIngress;
    deployment.lastUpdated = new Date().toISOString();
    this.deployments.set(deploymentId, deployment);
    await this.persistDeployment(deployment);
    // No job brings the app up, so the route a `tailscale-only` setting
    // withheld is restored here (#596): disabling never leaves the app without a way in.
    if (setting.exposure === 'tailscale-only' && deployment.currentReleaseId) {
      await this.routingService.activateRoute(this.routingRuleFor(deployment));
    }
    this.tsInvalidate(deploymentId);
    const removal: TailscaleRemovalReport = {
      nodeName: setting.nodeName,
      signedOut,
      message: this.tsRemovalMessage(setting.nodeName, signedOut),
    };
    this.tsRemovalReports.set(deploymentId, removal);
    return removal;
  }

  /** The volume, both networks and any held credential. Every step tolerates "already gone". */
  protected override async tsRemoveLocalState(deploymentId: string): Promise<void> {
    const vol = await this.dockerService.removeVolume(this.tsStateVolume(deploymentId));
    if (!vol.success) this.logger.warn('Could not remove the private-ingress state volume', { deploymentId });
    for (const net of this.tsNetworks(deploymentId)) {
      const r = await this.dockerService.removeNetwork(net);
      if (!r.success) this.logger.warn('Could not remove a private-ingress network', { deploymentId, network: net });
    }
    await this.tsDeleteCredential(deploymentId);
  }

  /** Withdraw the Service and sign the device out, best effort and bounded. Returns whether sign-out succeeded. */
  protected override async tsOffboard(deploymentId: string, setting: TailscaleIngressSetting): Promise<boolean> {
    const target = await this.tsTarget(deploymentId);
    const work = (async () => {
      const serviceName = setting.applied?.serviceName ?? setting.serviceName;
      await this.tailscale.withdraw(target, serviceName).catch(() => ({ ok: false }));
      const out = await this.tailscale.signOut(target).catch(() => ({ ok: false }));
      return out.ok;
    })();
    return this.tsBounded(work, this.tsOffboardBudgetMs, false);
  }

  private async tsCompanionRunning(deploymentId: string): Promise<boolean> {
    try {
      const ps = await this.dockerService.composePs(this.runtimeDir(deploymentId), this.projectName(deploymentId));
      return ps.services.some((s) => s.name === TAILSCALE_SERVICE && s.state === 'running');
    } catch {
      return false;
    }
  }

  /**
   * Before `up`, disable-with-removal-pending: withdraw, sign out, remove the
   * companion container. Runs BEFORE the compose is re-materialized, because
   * `compose rm` needs the service to still be in the file, and `up -d` has no
   * `--remove-orphans` (research R7). The only hook failure that fails a job.
   */
  private async tsBeforeUp(
    deployment: EnhancedDeploymentDetail,
    log: (l: 'info' | 'warn', m: string) => Promise<void>,
  ): Promise<void> {
    const setting = deployment.tailscaleIngress;
    if (!setting?.removalPending) return;
    const id = deployment.id;
    if (await this.tsCompanionRunning(id)) {
      const signedOut = await this.tsOffboard(id, setting);
      this.tsPendingSignedOut.set(id, signedOut);
      const rm = await this.dockerService.composeRemoveService(
        this.runtimeDir(id),
        this.projectName(id),
        TAILSCALE_SERVICE,
        await this.composeProfiles(id),
      );
      if (!rm.success) {
        throw new Error(
          'Could not remove the private-ingress companion container; the deployment was left unchanged so it is not left half-removed.',
        );
      }
      await log('info', 'Private ingress: companion removed');
    } else if (!this.tsPendingSignedOut.has(id)) {
      // Keep an outcome an earlier attempt recorded: a retry after a job that
      // signed out and removed the companion, then failed later, finds no
      // companion — which does not mean the sign-out failed.
      this.tsPendingSignedOut.set(id, false);
    }
  }

  /** After `up` in a job, for private ingress. Never throws (FR-027). */
  private async tsAfterUp(
    deployment: EnhancedDeploymentDetail,
    log: (l: 'info' | 'warn', m: string) => Promise<void>,
  ): Promise<void> {
    const setting = deployment.tailscaleIngress;
    const id = deployment.id;
    this.tsLastUp.set(id, Date.now());
    if (!setting) return;
    try {
      if (setting.removalPending && !setting.enabled) {
        await this.tsRemoveLocalState(id);
        const signedOut = this.tsPendingSignedOut.get(id) ?? false;
        this.tsPendingSignedOut.delete(id);
        this.tsRemovalReports.set(id, {
          nodeName: setting.nodeName,
          signedOut,
          message: this.tsRemovalMessage(setting.nodeName, signedOut),
        });
        delete deployment.tailscaleIngress;
        this.deployments.set(id, deployment);
        await this.persistDeployment(deployment);
        await log('info', `Private ingress disabled. ${this.tsRemovalMessage(setting.nodeName, signedOut)}`);
      } else if (setting.enabled) {
        await this.tsEnabledAfterUp(deployment, setting, log);
      }
    } catch (error) {
      this.tsHookErrors.set(id, 'Private ingress setup did not complete.');
      this.logger.warn('Private ingress after-up hook failed', {
        deploymentId: id,
        error: error instanceof Error ? error.message : String(error),
      });
      await log('warn', 'Private ingress setup did not complete; the app itself is unaffected.');
    } finally {
      this.tsInvalidate(id);
    }
  }

  private async tsPoll(
    budgetEndsAt: number,
    probe: () => Promise<TailscaleObservation>,
    done: (o: TailscaleObservation) => boolean,
  ): Promise<TailscaleObservation> {
    let obs = await probe();
    while (!done(obs) && Date.now() + this.tsPollIntervalMs < budgetEndsAt) {
      await new Promise((r) => setTimeout(r, this.tsPollIntervalMs));
      obs = await probe();
    }
    return obs;
  }

  private async tsEnabledAfterUp(
    deployment: EnhancedDeploymentDetail,
    setting: TailscaleIngressSetting,
    log: (l: 'info' | 'warn', m: string) => Promise<void>,
  ): Promise<void> {
    const id = deployment.id;
    this.tsHookErrors.delete(id);
    if (this.tsBackendProblems.has(id)) return; // companion not rendered; status reports why
    const target = await this.tsTarget(id);
    const endsAt = Date.now() + this.tsHookBudgetMs;
    const probe = () => this.tailscale.observe(target, setting.serviceName);

    // An identity is only evidenced by a state that has one. `starting`
    // (tailscaled's `NoState`, before it has loaded its state) and `error` (a
    // status Hola could not read) say nothing either way, so neither may be
    // taken for "already signed in" — that branch deletes the credential.
    const hasIdentity = (o: TailscaleObservation) =>
      !o.probeFailed && (o.state === 'connected' || o.state === 'waiting-for-approval' || o.state === 'disconnected');

    let obs = await this.tsPoll(endsAt, probe, (o) => !o.probeFailed && o.state !== 'starting');
    if (obs.probeFailed) {
      this.tsHookErrors.set(id, 'The private-ingress companion did not respond after start.');
      return;
    }
    if (obs.state === 'starting' || obs.state === 'error') {
      this.tsHookErrors.set(
        id,
        'The private-ingress companion did not report whether it is signed in; any credential was kept for a retry.',
      );
      await log('warn', 'Private ingress: the companion did not report a sign-in state; nothing was changed.');
      return;
    }

    const held = await this.tsCredentialHeld(id);
    let signedInNow = false;
    if (obs.state === 'needs-sign-in') {
      if (!held) return; // status reads needs-sign-in with its action
      const credential = (await this.storageService.readFileAsString(this.tsCredentialPath(id))).trim();
      const res = await this.tailscale.signIn(target, this.tsSettingForDriver(setting), credential);
      if (!res.ok) {
        this.tsHookErrors.set(id, res.message ?? 'Signing in to the tailnet failed.');
        await log('warn', 'Private ingress: sign-in did not succeed; the credential was kept for a retry.');
        return;
      }
      signedInNow = true;
      await log('info', 'Private ingress: signed in to the tailnet');
    } else if (held && hasIdentity(obs)) {
      // Already signed in: a credential would only be a reusable secret at rest (FR-023).
      await this.tsDeleteCredential(id);
      await log('info', 'Private ingress: device already signed in; the supplied credential was discarded unused');
    }

    const desired = {
      serviceName: setting.serviceName,
      mode: setting.mode,
      listenPort: setting.listenPort,
      backendPort: setting.backend.port,
    };
    const a = setting.applied;
    const same =
      !!a &&
      a.serviceName === desired.serviceName &&
      a.mode === desired.mode &&
      a.listenPort === desired.listenPort &&
      a.backendPort === desired.backendPort;
    // Re-apply on EVERY after-up, even when `applied` matches (`serve` is
    // idempotent). `applied` records what Hola last wrote, not what the device
    // holds: a sign-in in this hook is a new login whose profile carries no
    // serve config, and whether a bare tailscaled resumes a persisted Service
    // across a container restart is unverified (research.md V1, whose stated
    // fallback is exactly this). One exec per job is the price of not trusting it.
    //
    // `serve` adds a listener per port; it never removes the old one. So a
    // changed name, mode or listen port must clear what was applied first, or
    // the old listener keeps forwarding (and https<->tcp on one port conflicts).
    // Only a changed backend port replaces in place.
    if (
      a &&
      (a.serviceName !== desired.serviceName || a.mode !== desired.mode || a.listenPort !== desired.listenPort)
    ) {
      await this.tailscale.withdraw(target, a.serviceName);
    }
    const applyRes = await this.tailscale.applyServe(target, this.tsSettingForDriver(setting));
    if (!applyRes.ok) {
      this.tsHookErrors.set(id, applyRes.message ?? 'Configuring the Service failed.');
      await log('warn', 'Private ingress: the Service configuration was not applied.');
    } else if (!same || signedInNow) {
      setting.applied = desired;
      setting.updatedAt = new Date().toISOString();
      this.deployments.set(id, deployment);
      await this.persistDeployment(deployment);
    }

    obs = await this.tsPoll(endsAt, probe, hasIdentity);
    if (hasIdentity(obs)) {
      if (!setting.enrolledAt) {
        setting.enrolledAt = new Date().toISOString();
        this.deployments.set(id, deployment);
        await this.persistDeployment(deployment);
      }
      await this.tsDeleteCredential(id); // signed in: the credential is no longer needed
    }
    if (obs.state === 'connected' && obs.dnsName) await this.tsRememberDnsName(deployment, obs.dnsName);
  }

  /** Absolute host base that holds every app's data root. */
  private appsBindRoot(): string {
    return (process.env.HOLA_APPS_BIND_ROOT?.trim() || DEFAULT_APPS_BIND_ROOT).replace(/\/+$/, '');
  }

  /**
   * Opt-in image retention after a successful upgrade (spec 014 FR-043, #413).
   * Disabled unless `HOLA_IMAGE_KEEP_RELEASES` is set; never fails the job.
   */
  private async applyImageRetention(
    deployment: EnhancedDeploymentDetail,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    const keep = imageKeepReleases();
    if (keep === undefined) return;
    try {
      // `${VAR}` references resolve against each release's own app env (#655);
      // what cannot be named exactly still protects every image it could be.
      const imagesOf = async (deploymentId: string, releaseId: string) => {
        const path = `deployments/${deploymentId}/releases/${releaseId}/compose-override.yml`;
        if (!(await this.storageService.fileExists(path))) return releaseImagesOf([]);
        const env = appEnvOf(await this.readReleaseManifest(deploymentId, releaseId));
        return releaseImagesOf(composeImageRefs(await this.storageService.readFileAsString(path), env));
      };
      const own: ReleaseImages[] = [];
      const others = new Set<string>();
      const otherPatterns: RegExp[] = [];
      for (const release of this.releases.values()) {
        const { images, patterns } = await imagesOf(release.deploymentId, release.id);
        if (release.deploymentId === deployment.id)
          own.push({ releaseId: release.id, createdAt: release.createdAt, images, patterns });
        else {
          images.forEach((i) => others.add(i));
          otherPatterns.push(...patterns);
        }
      }
      // What `hola rollback` with no target would pick can differ from the
      // previous pointer (a same-version re-promote): keep both.
      const active = this.actingReleaseId(deployment);
      const defaultTarget = await this.defaultRollbackTargetId(deployment.id, active);
      const plan = planImageRetention({
        releases: own,
        activeReleaseId: active,
        rollbackReleaseId: deployment.previousReleaseId,
        protectedReleaseIds: defaultTarget ? [defaultTarget] : [],
        otherDeploymentImages: others,
        otherDeploymentPatterns: otherPatterns,
        keep,
      });
      for (const image of plan) {
        const res = await this.dockerService.removeImage(image);
        await logBoth(
          res.success ? 'info' : 'warn',
          res.success
            ? `Image retention: removed ${image}`
            : `Image retention: kept ${image} (${res.output.split('\n')[0]})`,
        );
      }
    } catch (err) {
      await logBoth('warn', `Image retention skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** `statfs` used by the disk preflight; replaceable in tests (spec 014 FR-042). */
  diskStatfs?: StatfsFn;

  protected override async checkDiskSpace(): Promise<DiskCheck> {
    const result = await checkFreeSpace([this.storageService.resolveHolaPath(), this.appsBindRoot()], {
      statfs: this.diskStatfs,
    });
    if (result.ok) {
      for (const u of result.unverifiable) {
        this.logger.warn('Free disk space could not be measured; continuing', { path: u.path, error: u.error });
      }
    }
    return result;
  }

  /**
   * A promote's deploy job that failed BEFORE `up` touched any container
   * (preflight, pull, cancellation) leaves the previous release's containers
   * running — so the record must say so (spec 014 FR-003/SC-002, #562).
   * Without this the deployment pointed at a release that never ran while the
   * old one served traffic, and the version shown was a lie. The pointer and
   * display fields go back to the previous release; the status follows what
   * Docker reports. Best effort: a failure here is logged, and the job's own
   * failure stands.
   */
  private async revertUnstartedPromote(
    deployment: EnhancedDeploymentDetail,
    payload: Record<string, unknown>,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
    kind: PointerMoveKind = 'upgrade',
  ): Promise<void> {
    // Only a PROMOTE's job knows what it replaced: `promote` records it in the
    // payload, under the lock, before moving the pointer. A first install's
    // deploy job has nothing to go back to. Reading `previousReleaseId` here
    // instead (as this did) would "revert" to whatever an earlier promote left
    // there, and leave the failed release as the rollback pointer (#647).
    const previous = this.pointerMoveRevertTarget(deployment, payload);
    if (!previous) return;
    // The failed job acts on the release it was created for (#538); everything
    // below acts on the one restored: its routes, its SSO wiring, its Compose file.
    await this.actingOn(deployment.id, previous, async () => {
      try {
        const facts = await this.restorePointerMoveRecord(deployment, payload, previous, kind, logBoth);
        // The failed job already rendered the NEW release into the runtime
        // project; a later stop/uninstall works from that file, so render the
        // restored release back before anything else touches the project.
        const restored = this.requireDeployment(deployment.id);
        const provisioned = await this.provisionAuth(restored);
        await this.materializeCompose(restored, provisioned?.env ?? {}, logBoth);
        let observed: ObservedProject;
        try {
          observed = {
            kind: 'containers',
            containers: await this.dockerService.composeHealth(this.projectName(deployment.id)),
          };
        } catch (err) {
          observed = { kind: 'unreachable', error: err instanceof Error ? err.message : String(err) };
        }
        const running = observed.kind === 'containers' && observed.containers.some((c) => c.state === 'running');
        deployment.status = running ? 'running' : 'error';
        deployment.lifecycleState = running ? 'active' : 'failed';
        deployment.lastUpdated = new Date().toISOString();
        this.deployments.set(deployment.id, deployment);
        await this.persistDeployment(deployment);
        await logBoth(
          'warn',
          `The ${kind} did not start any container; release ${previous}${facts?.version ? ` (${facts.version})` : ''} is active again${running ? ' and still running' : ''}.`,
        );
      } catch (err) {
        await logBoth(
          'error',
          `Could not restore the previous release as active: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    });
  }

  /**
   * The release a pointer move recorded as the one it left (`revertToReleaseId`),
   * if going back to it still makes sense: it exists, it is not the active one,
   * and the deployment was not removed meanwhile.
   */
  private pointerMoveRevertTarget(
    deployment: EnhancedDeploymentDetail,
    payload: Record<string, unknown>,
  ): string | undefined {
    const previous = typeof payload.revertToReleaseId === 'string' ? payload.revertToReleaseId : undefined;
    const moved = deployment.currentReleaseId;
    if (!previous || !moved || previous === moved || !this.releases.has(previous)) return undefined;
    if (!this.deployments.has(deployment.id)) return undefined; // removed (forced delete) meanwhile
    return previous;
  }

  /**
   * Put the record back as it was before a promote or rollback that never
   * reached `up` (#562, #647, #792): the pointer, the rollback pointer, the
   * grants (MCP consents a rollback pruned included), the profile selection
   * and the display fields. A promoted release that never ran is marked
   * `failed`, so the default rollback target never "rolls back" into it; a
   * rollback's target is an older release that ran before, and is left as it
   * is. Touches no container. Returns the restored release's facts.
   */
  private async restorePointerMoveRecord(
    deployment: EnhancedDeploymentDetail,
    payload: Record<string, unknown>,
    previous: string,
    kind: PointerMoveKind,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<ReleaseFacts | undefined> {
    const moved = deployment.currentReleaseId as string;
    const priorPrevious =
      typeof payload.revertPreviousReleaseId === 'string' ? payload.revertPreviousReleaseId : undefined;
    // Read from the release, not the record: a move interrupted before its
    // display sync still shows the version it was leaving.
    const movedVersion = (await this.readReleaseFacts(deployment.id, moved))?.version ?? deployment.version;
    await this.promoteRelease(deployment.id, previous);
    // `promoteRelease` just recorded the release left as the rollback pointer.
    // Put back the one from before the move (#647).
    if (kind === 'upgrade') {
      const failedRelease = this.releases.get(moved);
      if (failedRelease) {
        failedRelease.status = 'failed';
        failedRelease.failedAt = new Date().toISOString();
        this.releases.set(moved, failedRelease);
        await this.persistRelease(failedRelease);
      }
    }
    deployment.previousReleaseId = priorPrevious && this.releases.has(priorPrevious) ? priorPrevious : undefined;
    deployment.rollbackAvailable = this.countReleases(deployment.id) > 1;
    // The grants go back with the pointer, BEFORE the restored release is
    // re-rendered: its deploy-time gate must judge it by its own grants.
    const mcpBefore = JSON.stringify([deployment.mcpEnabled ?? false, deployment.mcpConsents ?? []]);
    const grantOutcome = this.revertPromoteGrants(deployment, payload.revertGrants, moved, movedVersion, kind);
    // And the profile selection the move re-resolved (#711).
    restoreSwitchedProfiles(deployment, payload, previous);
    this.deployments.set(deployment.id, deployment);
    await this.persistDeployment(deployment);
    // A consent given back (or taken away) is served from now, not from the next periodic pass:
    // a startup pass may already have read the record as the interrupted operation left it.
    if (JSON.stringify([deployment.mcpEnabled ?? false, deployment.mcpConsents ?? []]) !== mcpBefore)
      this.scheduleMcpReconcile(deployment.id);
    if (grantOutcome) await logBoth(grantOutcome.level, grantOutcome.message);
    const facts = await this.readReleaseFacts(deployment.id, previous);
    await this.syncReleaseDisplayFields(deployment.id, { version: facts?.version, icon: facts?.icon });
    return facts;
  }

  /**
   * A lifecycle job failed by its deadline (spec 014 FR-040, #573). The queue
   * has freed its slot, but the executor may still be stuck in what it awaited
   * (a pull on a full disk), and until it returns nothing clears the
   * deployment's `installing`/`updating`. Say so: the record turns `error`,
   * and the deployment log says why and what still holds the deployment. If
   * the executor does return later, its own outcome is written as usual.
   */
  private async onJobDeadline(job: {
    id: string;
    deploymentId?: string;
    payload: Record<string, unknown>;
  }): Promise<void> {
    if (!job.deploymentId) return;
    const deployment = this.deployments.get(job.deploymentId);
    if (!deployment) return;
    const action = typeof job.payload.action === 'string' ? job.payload.action : 'lifecycle';
    if (TRANSIENT_STATUSES.has(deployment.status)) {
      deployment.status = 'error';
      deployment.lifecycleState = 'failed';
      deployment.lastUpdated = new Date().toISOString();
      this.deployments.set(deployment.id, deployment);
      await this.persistDeployment(deployment);
    }
    await this.loggingService.logDeployment(
      deployment.id,
      'error',
      `The '${action}' job (${job.id}) exceeded its deadline and was failed. The step it was waiting on may still be ` +
        `running; later operations on this app wait until it ends. Check free disk space and Docker, then retry; ` +
        `restarting the server clears a step that never ends.`,
    );
  }

  /**
   * A promote's deploy job (#672) or a rollback's job (#792) that starts still
   * marked incomplete: the server stopped while the operation was changing
   * the record, so the job was never handed its final payload. It does not
   * run, and it fails with what {@link settleIncompletePointerMove} reports.
   */
  private async settleIncompletePointerMoveJob(
    deployment: EnhancedDeploymentDetail,
    payload: Record<string, unknown>,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    const message = await this.settleIncompletePointerMove(deployment, payload, logBoth, { job: true });
    if (message === undefined) return; // The pointer moved somewhere else entirely: the target guard refuses it.
    await logBoth('error', message);
    throw new Error(message);
  }

  /**
   * Settle a pointer move a restart interrupted (#672, #792), from the
   * incomplete payload its job (or, for a promote made with `autoStart:
   * false`, its intent record) carries. Returns what to report, or undefined
   * when the pointer names a third release and there is nothing to settle.
   *
   * - The pointer never moved: nothing else did either (every other change
   *   comes after the move), so nothing is undone.
   * - The pointer names the move's release: the move is undone. The pointer,
   *   rollback pointer, profiles and grants go back (the MCP consents a
   *   rollback pruned included); with a job, the runtime project is rendered
   *   back and the status follows what Docker reports, as for a promote whose
   *   deploy job failed before `up` (`revertUnstartedPromote`). Without one,
   *   no container was ever meant to change, so only the record is restored.
   *   The grant history mark was never recorded; the operation held the grant
   *   lock until the server stopped, so every entry after the payload's
   *   `historyStart` is its own.
   */
  private async settleIncompletePointerMove(
    deployment: EnhancedDeploymentDetail,
    payload: Record<string, unknown>,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
    via: { job: boolean },
  ): Promise<string | undefined> {
    const move = pointerMoveOf(payload);
    if (!move) return undefined;
    const { kind, releaseId } = move;
    const previous = typeof payload.revertToReleaseId === 'string' ? payload.revertToReleaseId : undefined;
    const what = `The ${kind} to release ${releaseId}`;
    const again = `Run the ${kind} again.`;
    if (deployment.currentReleaseId === releaseId && previous) {
      const grants = payload.revertGrants;
      const completed: Record<string, unknown> = { ...payload };
      if (grants && typeof grants === 'object' && !Array.isArray(grants)) {
        const start = (grants as { historyStart?: unknown }).historyStart;
        const length = deployment.grantHistory?.length ?? 0;
        const pinned = payload[POINTER_MOVE_HISTORY_MARK];
        completed.revertGrants = {
          ...grants,
          historyMark:
            typeof pinned === 'number' && typeof start === 'number' && pinned >= start
              ? pinned
              : typeof start === 'number' && start > length
                ? start
                : length,
        };
      }
      if (via.job) {
        await this.revertUnstartedPromote(deployment, completed, logBoth, kind);
      } else {
        const target = this.pointerMoveRevertTarget(deployment, completed);
        if (target) {
          await this.actingOn(deployment.id, target, () =>
            this.restorePointerMoveRecord(deployment, completed, target, kind, logBoth),
          ).catch(async (err) => {
            await logBoth(
              'error',
              `Could not restore the previous release as active: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
        }
      }
      const ready = via.job
        ? `before its ${kind === 'upgrade' ? 'deploy job' : 'job'} was ready`
        : 'before it was recorded';
      return this.deployments.get(deployment.id)?.currentReleaseId === previous
        ? `${what} was interrupted by a server restart ${ready}; release ${previous} is active again and nothing was deployed. ${again}`
        : `${what} was interrupted by a server restart ${ready}, and release ${previous} could not be made active again; see the deployment log.`;
    }
    if (deployment.currentReleaseId === previous) {
      return `${what} was interrupted by a server restart before it switched releases; nothing changed. ${again}`;
    }
    return undefined;
  }

  /**
   * Settle the pointer-move intent records a restart left (#792): a promote
   * made with `autoStart: false` that stopped before it was recorded. Runs
   * once at startup, before anything can move a pointer; each record is
   * removed once settled. Best effort per deployment.
   */
  private async settlePointerMoveIntents(): Promise<void> {
    for (const deployment of this.deployments.values()) {
      const path = this.pointerMoveIntentPath(deployment.id);
      try {
        if (!(await this.storageService.fileExists(path))) continue;
        const raw: unknown = JSON.parse(await this.storageService.readFileAsString(path));
        const logBoth = async (level: 'info' | 'warn' | 'error' | 'debug', message: string) => {
          await this.loggingService.logDeployment(deployment.id, level, message).catch(() => undefined);
        };
        const payload = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
        const message = await this.settleIncompletePointerMove(deployment, payload, logBoth, { job: false });
        if (message !== undefined) {
          await logBoth('error', message);
          this.logger.warn('Settled an interrupted pointer move at startup', { deploymentId: deployment.id, message });
        }
        await this.storageService.deleteFile(path);
      } catch (err) {
        this.logger.warn('Could not settle an interrupted pointer move', {
          deploymentId: deployment.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /**
   * Pin the grant-history mark of every pointer-move job the previous process
   * left incomplete (#792), at startup, before any grant change can land: the
   * job settles only when the queue reaches it, and an operator's revoke and
   * re-consent made meanwhile would otherwise be read as the dead operation's
   * own, and undone with it. A job already pinned (by an earlier restart) keeps
   * its mark. Best effort per job: an unpinned job falls back to the history
   * length when it settles.
   */
  private async pinIncompletePointerMoveMarks(): Promise<void> {
    const read = this.jobService.pendingPayload?.bind(this.jobService);
    const replace = this.jobService.replacePendingPayload?.bind(this.jobService);
    if (!read || !replace) return;
    let queued: Awaited<ReturnType<JobService['listJobs']>>;
    try {
      queued = await this.jobService.listJobs({ status: 'queued' });
    } catch (err) {
      this.logger.warn('Could not read the queued jobs to settle', {
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    for (const job of queued) {
      const deployment = job.deploymentId ? this.deployments.get(job.deploymentId) : undefined;
      if (!deployment) continue;
      try {
        const payload = await read(job.id);
        if (!payload || payload[POINTER_MOVE_INCOMPLETE] !== true || payload[POINTER_MOVE_HISTORY_MARK] !== undefined)
          continue;
        await replace(job.id, { ...payload, [POINTER_MOVE_HISTORY_MARK]: deployment.grantHistory?.length ?? 0 });
      } catch (err) {
        this.logger.warn('Could not pin an interrupted pointer move', {
          deploymentId: deployment.id,
          jobId: job.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private pointerMoveIntentPath(deploymentId: string): string {
    return `deployments/${deploymentId}/pointer-move-intent.json`;
  }

  protected override async writePointerMoveIntent(
    deploymentId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.storageService.writeFile(this.pointerMoveIntentPath(deploymentId), JSON.stringify(payload, null, 2));
  }

  protected override async clearPointerMoveIntent(deploymentId: string): Promise<void> {
    const path = this.pointerMoveIntentPath(deploymentId);
    if (await this.storageService.fileExists(path)) await this.storageService.deleteFile(path);
  }

  /**
   * Put back the grants held before a reverted promote recorded its answers
   * (spec 014 FR-003 × spec 012). Synchronous on purpose: the history is read
   * and the fields are written with no `await` between them, so a grant change
   * cannot land in between and be overwritten. Mutates `deployment`; the
   * caller persists it. Returns what to tell the operator, if anything.
   *
   * Never restores what it cannot vouch for: a payload without a snapshot (a
   * job queued before snapshots existed) or with a malformed one, or a
   * history that no longer reaches the promote's mark, leaves the grants as
   * the upgrade recorded them and says so — loudly, because the restored
   * release may then fail its deploy-time gate or hold the upgrade's grants.
   */
  private revertPromoteGrants(
    deployment: EnhancedDeploymentDetail,
    raw: unknown,
    failedReleaseId: string,
    failedVersion: string | undefined,
    kind: PointerMoveKind = 'upgrade',
  ): { level: 'warn' | 'error'; message: string } | undefined {
    const upgrade = failedVersion ? `the ${kind} to ${failedVersion}` : `the ${kind} (release ${failedReleaseId})`;
    const leftAsIs = `The grants were left as ${upgrade} recorded them; review them with \`hola grants list ${deployment.id}\`.`;
    if (raw === undefined) {
      this.logger.warn('Reverted promote carries no grant snapshot; grants not restored', {
        deploymentId: deployment.id,
        releaseId: failedReleaseId,
      });
      return {
        level: 'warn',
        message: `No record of the grants held before ${upgrade} was kept with this job. ${leftAsIs}`,
      };
    }
    const parsed = parsePromoteGrantRevert(raw);
    const plan = parsed.ok
      ? planGrantRevert(parsed.value, deployment.grantHistory ?? [], (refs) => grantKindsFor(refs, this.contractTable))
      : parsed;
    if (!plan.ok) {
      this.logger.error('Could not restore the grants held before a reverted promote', new Error(plan.reason), {
        deploymentId: deployment.id,
        releaseId: failedReleaseId,
      });
      return {
        level: 'error',
        message: `Could not restore the grants held before ${upgrade}: ${plan.reason}. ${leftAsIs}`,
      };
    }

    const { restored, withheld } = plan.value;
    const upgradeWroteHistory = parsed.ok && parsed.value.historyMark > parsed.value.historyStart;
    if (!upgradeWroteHistory && sameGrantState(deployment, restored)) return undefined;

    for (const field of GRANT_STATE_FIELDS) delete deployment[field];
    Object.assign(deployment, restored);

    const kept = withheld.length
      ? ` Not restored, because they were revoked after the ${kind} was recorded: ${withheld.join(', ')}.`
      : '';
    const note = `${upgrade[0].toUpperCase()}${upgrade.slice(1)} never started; its grant changes no longer apply and the grants held before it are restored.${kept}`;
    deployment.grantHistory = [
      ...(deployment.grantHistory ?? []),
      {
        at: new Date().toISOString(),
        action: 'reverted',
        grant: GRANT_HISTORY_ALL_GRANTS,
        releaseId: failedReleaseId,
        note,
      },
    ];
    return { level: 'warn', message: note };
  }

  /**
   * Absolute host base for the restore@1 provider's staging mount (spec 008,
   * FR-011-FR-013, FR-020) — mirrors `appsBindRoot()` exactly: env override,
   * hardcoded default, trailing slashes trimmed, no `mkdir`/`ensureDir` call
   * anywhere against it. A sibling of `appsBindRoot()`, never a descendant.
   *
   * The sibling relationship is ASSERTED, not merely documented (FR-011,
   * FR-012). This value becomes a **writable** bind mount handed to a catalog
   * container: `HOLA_RESTORE_STAGING_ROOT=/srv/hola/apps` (or any path
   * containing or contained by the apps root) would silently convert the
   * platform's one writable grant into write access to every app's data —
   * the exact privilege FR-011 says the provider must never hold. An
   * operator typo must fail loudly here rather than widen a grant nobody
   * consented to.
   */
  private restoreStagingRoot(): string {
    const root = (process.env.HOLA_RESTORE_STAGING_ROOT?.trim() || DEFAULT_RESTORE_STAGING_ROOT).replace(/\/+$/, '');
    const apps = this.appsBindRoot();
    if (root === apps || isStrictlyInside(apps, root) || isStrictlyInside(root, apps)) {
      const err = new ServiceError(
        `HOLA_RESTORE_STAGING_ROOT ('${root}') must be a sibling of the apps root ('${apps}'), not the same directory, ` +
          `inside it, or containing it: it is mounted WRITABLE into a consented restore provider, and overlapping the ` +
          `apps root would grant that app write access to every app's data.`,
        { stagingRoot: root, appsRoot: apps },
      );
      err.code = 'RESTORE_STAGING_ROOT_INVALID';
      throw err;
    }
    return root;
  }

  /** Absolute host data root for a deployment (`<HOLA_APPS_BIND_ROOT>/<id>`). */
  private appRootFor(deploymentId: string): string {
    return `${this.appsBindRoot()}/${deploymentId}`;
  }

  /**
   * Absolute host directory holding one install's environment record (spec
   * 006): `<HOLA_APPS_BIND_ROOT>/.hola/<id>/`. Deliberately a SIBLING of
   * `appRootFor(id)`, never a child of it — the app data root is bind-mounted
   * into the app's own containers, and this record carries secrets (#478).
   * Still inside the apps bind root, so the `apps-data` grant's read-only
   * identity mount of the whole root keeps a consented backup provider able to
   * capture it. Removed by `removeAppData` alongside the data root.
   */
  private envRecordDirFor(deploymentId: string): string {
    return `${this.appsBindRoot()}/${INSTALL_ENV_ROOT_DIR}/${deploymentId}`;
  }

  /**
   * Platform-owned scratch space for staged archive extraction (F09):
   * `<HOLA_APPS_BIND_ROOT>/.hola/restore-tmp/`.
   *
   * Two properties are load-bearing. It is on the SAME FILESYSTEM as every app
   * data root, so landing a validated tree is a rename rather than a second
   * full copy. And it is inside the platform's reserved `.hola/` tree, which no
   * app's `${HOLA_APP_DATA}` mount covers.
   *
   * It is deliberately NOT `HOLA_RESTORE_STAGING_ROOT` (spec 008), despite the
   * similar name and purpose. That directory is a **writable mount handed to a
   * catalog container** — the `restore-staging` privilege a restore provider
   * consents to. Staging the operator's own data root there, mid-swap, would
   * put the single surviving copy of it inside a third-party app's writable
   * mount for the duration of every rollback: a buggy or compromised provider
   * could corrupt or delete a restore it has no part in. The whole reason that
   * root is a sibling of the apps root rather than inside it is to be the
   * provider's sandbox, and this is not the provider's work.
   */
  private restoreStagingDir(): string {
    return `${this.appsBindRoot()}/${INSTALL_ENV_ROOT_DIR}/restore-tmp`;
  }

  /**
   * Restore-on-install (spec 007): read the filesystem-derived parts of one
   * deployment's candidate description — `.hola/instance.json` (identity
   * record first, research R5), whether the data root holds app data (the
   * same `dirHasContents(..., [INSTALL_MARKERS_DIR])` rule
   * `capturePreUpgradeSnapshot` applies), and whether the sibling env record
   * exists. Never throws: an unreadable/malformed identity record degrades to
   * `identity: null` rather than failing candidate discovery (FR-003).
   */
  protected override async loadCandidateSource(deployment: EnhancedDeploymentDetail): Promise<CandidateSource> {
    const appRoot = this.appRootFor(deployment.id);
    const hasData = await dirHasContents(appRoot, [INSTALL_MARKERS_DIR]);

    let identity: RestoreIdentitySnapshot | null = null;
    const identityPath = `${appRoot}/${INSTALL_MARKERS_DIR}/${INSTANCE_RECORD_FILE}`;
    if (await this.storageService.fileExists(identityPath)) {
      try {
        const raw = JSON.parse(
          await this.storageService.readFileAsString(identityPath),
        ) as Partial<InstallIdentityRecord>;
        identity = {
          lineageId: raw.lineageId,
          app: raw.app,
          appVersion: raw.appVersion ?? null,
          channel: raw.channel ?? null,
          subdomain: raw.subdomain ?? null,
          host: raw.host ?? null,
          writtenAt: raw.writtenAt ?? null,
        };
      } catch (error) {
        this.logger.warn('Unreadable install identity record; candidate described from the deployment record alone', {
          deploymentId: deployment.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const envPath = `${this.envRecordDirFor(deployment.id)}/${ENV_RECORD_FILE}`;
    const carriesEnv = await this.storageService.fileExists(envPath);

    return { deployment, identity, hasData, carriesEnv };
  }

  /**
   * The deployment currently PROVIDING and CONSENTED to `restore@1` (spec 008)
   * — the same one-provider-per-host scan `assertProviderAllowed` uses, but
   * reading `granted` too, since a declared-but-unconsented provider role
   * serves nothing (data-model.md §1). `undefined` when no such install exists.
   *
   * **Read side only.** The two callers are the install-time candidate paths
   * (`listProviderRestoreSources`, `getProviderRestoreSource`), which are
   * answering an OPERATOR's question — "is a provider installed, and what can
   * it offer this install?" — where a host-wide singleton is exactly the
   * question being asked, and no credential is being scoped. The broker routes
   * deliberately do NOT come through here (#501): a provider calling about its
   * own work is identified by its own token, via
   * `requireConsentedProvider`, so that two consented providers cannot be
   * confused for one another.
   *
   * `ensureLoaded()` FIRST, without exception: on a host reboot these can be
   * reached before anything has touched a route that lazily loads the
   * deployment registry, and scanning an empty map would answer "no restore
   * provider is installed" on a host that has one.
   *
   * `readActiveGrantedContracts` rather than `readDeploymentContracts`: it
   * answers exactly this question (the active release's `provides`
   * intersected with recorded consent) from the manifest alone, where the
   * fuller read also parses every accepting release's compose to compute a
   * coverage judgement this caller discards.
   */
  private async findConsentedRestoreProviderDeployment(): Promise<EnhancedDeploymentDetail | undefined> {
    await this.ensureLoaded();
    for (const deployment of this.deployments.values()) {
      const granted = await this.readActiveGrantedContracts(deployment);
      if (granted.includes(RESTORE_CONTRACT_REF)) return deployment;
    }
    return undefined;
  }

  /**
   * FR-064 and the spec's own edge case: the provider cannot serve a restore
   * OF ITSELF. Its configuration holds the repository credentials that make
   * its captures readable, so a capture of it restored by it is circular —
   * and the concrete failure mode is worse than a refusal: a fresh install of
   * the provider app is not running yet, so nothing would ever claim the
   * request and the install would sit until the deadline and then fail. "Out
   * of scope, and must be refused rather than half-attempted."
   *
   * Judged on the APP id, not the deployment id, because the install being
   * restored has no deployment id yet at draft time — and a second copy of
   * the provider app is circular for exactly the same reason.
   */
  private isProviderSelfRestore(
    provider: EnhancedDeploymentDetail | undefined,
    queriedAppId: string | undefined,
  ): boolean {
    return provider !== undefined && queriedAppId !== undefined && provider.app === queriedAppId;
  }

  /** {@inheritDoc DeploymentService.listProviderRestoreSources} */
  override async listProviderRestoreSources(
    appId: string,
    targetVersion: string | undefined,
    meta: AppUpgradeMeta | undefined,
    appEnv: AppEnvVar[],
  ): Promise<RestoreCandidate[]> {
    await this.ensureLoaded();
    const provider = await this.findConsentedRestoreProviderDeployment();
    if (!provider) return [];
    if (this.isProviderSelfRestore(provider, appId)) return [];
    const entries = await this.restoreIndex.entriesFor(provider.id);
    const out: RestoreCandidate[] = [];
    for (const entry of entries) {
      const candidate = resolveListedProviderCandidate(entry, provider.id, appId, targetVersion, meta, appEnv);
      if (candidate) out.push(candidate);
    }
    return out;
  }

  /** {@inheritDoc DeploymentService.getProviderRestoreSource} */
  override async getProviderRestoreSource(
    providerDeploymentId: string,
    captureId: string,
    queriedAppId?: string,
  ): Promise<{ entry: RestoreIndexEntry | undefined; providerStillConsented: boolean }> {
    await this.ensureLoaded();
    const provider = await this.findConsentedRestoreProviderDeployment();
    const providerStillConsented = provider?.id === providerDeploymentId;
    // FR-064: refused the same way a pruned entry is — before any request is
    // created, so nothing is half-attempted.
    if (this.isProviderSelfRestore(provider, queriedAppId)) {
      return { entry: undefined, providerStillConsented: false };
    }
    const entry = await this.restoreIndex.entryFor(providerDeploymentId, captureId);
    return { entry, providerStillConsented };
  }

  // ---- Pre-upgrade snapshots (#284 Phase 1) --------------------------------

  private snapshotsDir(deploymentId: string): string {
    return `deployments/${deploymentId}/snapshots`;
  }

  /**
   * Write one snapshot record — with its `data.tar.gz` when `appRoot` is given,
   * or as an `empty: true` marker when the outgoing release held no app data.
   *
   * Both outcomes go through here so a snapshot directory is never created
   * without a `meta.json` to describe it, and so the two are impossible to
   * confuse at restore time (#524). `meta.json` is written LAST in the archive
   * case: `listSnapshots` skips a directory with no readable meta, so a crash
   * mid-tar leaves a half-written archive that is invisible rather than one a
   * rollback would try to restore.
   *
   * A capture that FAILS is a different case from a crash and is cleaned up
   * (F15): `tarGzipDir` now proves its own output, so a rejection here is a
   * known-bad archive rather than an unknown state, and leaving the directory
   * would accumulate invisible debris on every failed upgrade. The error
   * propagates either way — `promote` turns it into a refusal.
   */
  private async writeSnapshotMeta(
    deploymentId: string,
    fromReleaseId: string,
    fromVersion: string | undefined,
    opts: { appRoot?: string; empty?: boolean },
  ): Promise<void> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const snapshotId = `${stamp}-${fromReleaseId.slice(0, 8)}`;
    const relDir = `${this.snapshotsDir(deploymentId)}/${snapshotId}`;
    // 0700: the archive below holds the app's data root, secrets included
    // (spec 014 FR-022); `tarGzipDir` creates the archive itself 0600.
    await this.storageService.ensureDir(this.snapshotsDir(deploymentId), 0o700);
    await this.storageService.ensureDir(relDir, 0o700);

    let sizeBytes = 0;
    if (opts.appRoot) {
      const tarPath = this.storageService.resolveHolaPath(
        'deployments',
        deploymentId,
        'snapshots',
        snapshotId,
        'data.tar.gz',
      );
      try {
        await tarGzipDir(opts.appRoot, tarPath);
      } catch (err) {
        await this.storageService.deleteDir(relDir, true).catch(() => undefined);
        throw err;
      }
      sizeBytes = await fileSize(tarPath);
    }

    const meta: SnapshotMeta = {
      snapshotId,
      deploymentId,
      fromReleaseId,
      fromVersion,
      createdAt: new Date().toISOString(),
      sizeBytes,
      ...(opts.empty ? { empty: true } : {}),
    };
    await this.storageService.writeFile(`${relDir}/meta.json`, JSON.stringify(meta, null, 2));
    this.logger.info('Captured pre-upgrade snapshot', {
      deploymentId,
      snapshotId,
      sizeBytes,
      empty: opts.empty === true,
    });
  }

  /**
   * Snapshot a deployment's app data (file-level tar) keyed by the release that
   * is active right now (`fromReleaseId`) — the rollback target a later
   * data-aware rollback restores it for. No-ops when there's no app data yet (a
   * fresh app has nothing to snapshot). Prunes to the retention bound. The capture
   * is a live read (crash-consistent); transaction-consistent dumps are the
   * per-app hooks in #121. Overrides the base hook called from `promote`.
   */
  protected override async capturePreUpgradeSnapshot(
    deploymentId: string,
    fromReleaseId: string,
    fromVersion: string | undefined,
  ): Promise<void> {
    const appRoot = this.appRootFor(deploymentId);
    // `.hola/` is EXCLUDED from "has this app written anything?" (spec 006):
    // the platform writes `instance.json` there on every materialization, so
    // counting it would make this short-circuit dead for every install that
    // has ever started — with two consequences, neither of them cosmetic.
    // (The environment record is NOT here — it lives in a sibling outside the
    // data root, #478 — so the `data.tar.gz` this method writes under the
    // process umask carries no secrets. Only the secret-free identity record
    // is ever archived.)
    // A #121 `preHook` (`pg_dump`) would start running against apps that have
    // never written data, and `runPreHooksFailClosed` propagates, so a target
    // declaring `preUpgradeBackup: required` would BLOCK the upgrade that was
    // meant to fix a broken install. And a snapshot holding nothing but
    // `.hola/` would be recorded, which a later data-aware rollback would
    // restore over real data — `restoreTarGzInto` wipes the data root before
    // extracting, so a near-empty archive DELETES it. Both are silent.
    if (!(await dirHasContents(appRoot, [INSTALL_MARKERS_DIR]))) {
      this.logger.info('No app data to snapshot (fresh deployment)', { deploymentId });
      // Record the fact rather than returning silently (#524). "No snapshot
      // was taken" and "the snapshot is legitimately empty" used to be the same
      // observable state — an absent directory — and they have opposite correct
      // behaviours at rollback time, where one must refuse and the other must
      // proceed. Writing an `empty` marker is what lets the restore tell them
      // apart, and it is also what keeps a requested `snapshot: true` honest:
      // the operator gets an archive or a recorded reason there is none, never
      // nothing at all.
      await this.writeSnapshotMeta(deploymentId, fromReleaseId, fromVersion, { empty: true });
      return;
    }

    // #121 backup hooks: a file-level tar of a live DB is only crash-consistent,
    // so an app can declare participations, each with a `preHook` (quiesce /
    // `pg_dump` into a path the tar captures) and a `postHook` (clean up). The
    // server runs them in the app's own containers around the capture (ADR 0002
    // post-deploy command mechanism). Read from the OUTGOING release's manifest —
    // that's the app currently running. Spec 004: N participations run in
    // declaration order, fail-closed, with started-only cleanup — the same
    // policy the contract broker's prepare/finalize apply.
    const backup = await this.readReleaseBackupConfig(deploymentId, fromReleaseId);
    const participants: BackupParticipant[] = backupParticipations(backup).map((p) => ({
      deploymentId,
      participationId: p.id,
      preHook: p.preHook,
      postHook: p.postHook,
    }));

    // preHook failure propagates — `promote` decides fail-closed (when the target
    // declares `preUpgradeBackup: required`) vs. best-effort. A consistent dump is
    // worthless if we snapshot anyway.
    const prepared = await this.runPreHooksFailClosed(participants, 'backup', (level, message) => {
      if (level === 'error') this.logger.warn(message, { deploymentId });
      else this.logger.info(message, { deploymentId });
    });
    if (!prepared.ok && prepared.failed) {
      // Cleanup runs the postHook of every STARTED participation only (FR-007) —
      // the same rule the broker's prepare applies — before propagating.
      await this.runPostHooks(prepared.started, 'backup');
      throw new Error(`backup preHook failed: ${prepared.failed.participationId}: ${prepared.failed.output}`);
    }

    try {
      await this.writeSnapshotMeta(deploymentId, fromReleaseId, fromVersion, { appRoot });
      await this.pruneSnapshots(deploymentId);
    } finally {
      // postHook always runs (clean up the dump), even if the capture threw.
      // Every participation, not just the started ones: reaching here means
      // every preHook succeeded, and a participation that declares only a
      // postHook has no preHook to start — under the old singular block its
      // postHook still ran here, and FR-002 keeps that true. (The failed-preHook
      // path above threw before this block, having already cleaned up the
      // started set only, per FR-007.) Best-effort — a cleanup failure must not
      // fail the upgrade; `runPostHooks` already warns per failed participation,
      // so nothing is re-logged here.
      await this.runPostHooks(participants, 'backup');
    }
  }

  // ---- Backup hooks + the contract broker (#121, #298, ADR 0004 §6) --------

  /**
   * Run one app's participation hook in its own containers.
   *
   * The single place a `preHook`/`postHook` is executed, shared by every caller
   * #121 named — the pre-upgrade snapshot below, the contract broker further
   * down — and by spec 007's restore. Two implementations of "exec this hook"
   * would drift on exactly the details that matter: profile resolution, error
   * shape, what gets logged. `vocabulary` is what keeps the sharing honest —
   * the policy is one implementation, the noun in the log is the caller's
   * (#494).
   *
   * Never throws: a hook failure is data the caller acts on, and the callers
   * act differently (the snapshot and the restore fail closed; the broker
   * collects and reports).
   */
  private async runParticipationHook(
    deploymentId: string,
    hook: AppBackupHook,
    phase: 'preHook' | 'postHook',
    vocabulary: HookVocabulary,
    participationId?: string,
  ): Promise<{ ok: boolean; output?: string }> {
    // A hook may target a profiled service (#162); carry the active profiles so
    // Compose can resolve it.
    const profiles = await this.composeProfiles(deploymentId);
    this.logger.info(`Running ${vocabulary} ${phase}`, { deploymentId, participationId, service: hook.service });
    try {
      const res = await this.dockerService.composeExec(
        this.runtimeDir(deploymentId),
        this.projectName(deploymentId),
        hook.service,
        hook.command,
        { profiles },
      );
      return { ok: res.success, output: res.output };
    } catch (err) {
      return { ok: false, output: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Running deployments that accept `backup@1`, flattened to one entry per
   * declared participation (spec 004, FR-001/005) — an app with two
   * participations appears twice, each with its own id and hooks. Ordered by
   * ascending deployment id, then declaration order within the app (FR-005),
   * which is the stable order both the broker's prepare/finalize and the
   * pre-upgrade snapshot execute in.
   *
   * Two exclusions, both deliberate:
   * - An app that accepts the contract but declares no participations is
   *   *covered already* — a plain file copy of SQLite or flat files is
   *   consistent. It participates by needing nothing, which is exactly why
   *   acceptance is declared and not derived from the presence of a block
   *   (ADR 0004 §2).
   * - A stopped app has no containers to exec in, and its files aren't
   *   changing underneath the provider anyway, so a crash-consistent copy of
   *   it is fine. Skipping is logged rather than silent — "no hook ran"
   *   should never be a thing the operator has to infer.
   */
  private async backupParticipants(): Promise<BackupParticipant[]> {
    await this.ensureLoaded();
    const out: BackupParticipant[] = [];

    const deployments = [...this.deployments.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const deployment of deployments) {
      let manifest: FinalizedManifest | undefined;
      try {
        manifest = await this.readActiveManifest(deployment);
      } catch (err) {
        // One unreadable manifest must not stop every other app's dump.
        this.logger.warn('Skipping deployment in backup broker; its manifest is unreadable', {
          deploymentId: deployment.id,
          error: err instanceof Error ? err.message : String(err),
        });
        continue;
      }
      if (!manifest?.accepts?.includes(BACKUP_CONTRACT_REF)) continue;

      if (deployment.status !== 'running') {
        this.logger.info('Skipping backup participations for a stopped app (its files are static)', {
          deploymentId: deployment.id,
        });
        continue;
      }

      for (const participation of backupParticipations(manifest.backup)) {
        out.push({
          deploymentId: deployment.id,
          participationId: participation.id,
          preHook: participation.preHook,
          postHook: participation.postHook,
        });
      }
    }
    return out;
  }

  /**
   * Run every participation's `preHook` in `parts` (skipping any with none),
   * in order, stopping at the first failure (spec 004 FR-006: fail-closed —
   * one failed participation of N fails the whole prepare). `started` is
   * exactly the participations whose preHook actually ran (succeeded or
   * failed) — the set FR-007 says cleanup may touch; anything after the
   * failure never starts and must never be cleaned up.
   *
   * `vocabulary` names the subsystem this run belongs to (#494) — the policy is
   * shared, the noun in the log is not.
   *
   * This is the ONLY implementation of that policy (#521): the broker's prepare
   * job needs cancellation, progress and per-participant locking on top of it,
   * and gets them through `options` rather than through a second loop. None of
   * the options changes the policy:
   * - `isCancelled` is checked before each participant; a cancel stops the run
   *   exactly where a failure would, and returns `cancelled: true` with the
   *   same `started` set, so the caller cleans up the same participations.
   * - `onProgress(done, total)` is called after each hook-bearing participant
   *   (ran, skipped or failed); `total` counts only participants with a preHook.
   * - `runHook` replaces the direct hook call, so the caller can wrap it (in a
   *   lock, say). It may decline to run a participant (`ran: false`): that
   *   participant is skipped and reported, never counted as started, and does
   *   not stop the run — only a hook that RAN and failed is fail-closed.
   */
  private async runPreHooksFailClosed(
    parts: BackupParticipant[],
    vocabulary: HookVocabulary,
    log: (level: 'info' | 'warn' | 'error', message: string) => void | Promise<void>,
    options: {
      isCancelled?: () => boolean;
      onProgress?: (done: number, total: number) => void | Promise<void>;
      runHook?: (part: BackupParticipant, preHook: AppBackupHook) => Promise<PreHookAttempt>;
    } = {},
  ): Promise<{
    ok: boolean;
    started: BackupParticipant[];
    skipped: SkippedParticipation[];
    cancelled?: true;
    failed?: { deploymentId: string; participationId: string; output?: string };
  }> {
    const runHook =
      options.runHook ??
      (async (part: BackupParticipant, preHook: AppBackupHook): Promise<PreHookAttempt> => ({
        ran: true,
        result: await this.runParticipationHook(
          part.deploymentId,
          preHook,
          'preHook',
          vocabulary,
          part.participationId,
        ),
      }));
    const total = parts.filter((p) => p.preHook).length;
    const started: BackupParticipant[] = [];
    const skipped: SkippedParticipation[] = [];
    let done = 0;
    for (const part of parts) {
      if (!part.preHook) continue;
      if (options.isCancelled?.()) return { ok: false, cancelled: true, started, skipped };
      const attempt = await runHook(part, part.preHook);
      done += 1;
      if (!attempt.ran) {
        skipped.push({
          deploymentId: part.deploymentId,
          participationId: part.participationId,
          reason: attempt.reason,
        });
        await log(
          'warn',
          `${vocabulary} preHook skipped: ${part.deploymentId}/${part.participationId}: ${attempt.reason === 'busy' ? 'a lifecycle operation holds this app (it is not dumped mid-change; the backup will report it)' : 'the app was removed'}`,
        );
        await options.onProgress?.(done, total);
        continue;
      }
      const res = attempt.result;
      started.push(part);
      if (res.ok) {
        await log('info', `${vocabulary} preHook ok: ${part.deploymentId}/${part.participationId}`);
        await options.onProgress?.(done, total);
      } else {
        await log(
          'error',
          `${vocabulary} preHook failed: ${part.deploymentId}/${part.participationId}: ${res.output ?? 'no output'}`,
        );
        await options.onProgress?.(done, total);
        return {
          ok: false,
          started,
          skipped,
          failed: { deploymentId: part.deploymentId, participationId: part.participationId, output: res.output },
        };
      }
    }
    return { ok: true, started, skipped };
  }

  /**
   * Run every participation's `postHook` in `parts` (skipping any with none),
   * in the same forward order, regardless of individual failures (spec 004
   * FR-008). Never throws — a failed cleanup/finalize hook is reported, not a
   * reason to fail the caller.
   *
   * `vocabulary` names the subsystem this run belongs to (#494), as in
   * {@link runPreHooksFailClosed}.
   */
  private async runPostHooks(
    parts: BackupParticipant[],
    vocabulary: HookVocabulary,
  ): Promise<ContractBackupFinalizeResponse['results']> {
    const results: ContractBackupFinalizeResponse['results'] = [];
    for (const part of parts) {
      if (!part.postHook) continue;
      const res = await this.runParticipationHook(
        part.deploymentId,
        part.postHook,
        'postHook',
        vocabulary,
        part.participationId,
      );
      if (!res.ok) {
        this.logger.warn(`${vocabulary} postHook failed`, {
          deploymentId: part.deploymentId,
          participationId: part.participationId,
          output: res.output,
        });
      }
      results.push({
        deploymentId: part.deploymentId,
        participationId: part.participationId,
        ok: res.ok,
        output: res.output,
      });
    }
    return results;
  }

  // ---- Who is calling a broker route (#501) -------------------------------

  /**
   * The deployment behind a brokered-contract call, proven to be a consented
   * provider of that contract — the one identity check every broker method
   * starts with.
   *
   * This replaces the singleton "find the host's provider" scan the broker path
   * used to do (#501). Both answers are identical while a host has one provider,
   * which `assertProviderAllowed` guarantees for anything installed since spec
   * 004 — but in the legacy `providerConflict` state (two installs declaring the
   * same provider role, surfaced as a warning rather than auto-resolved) the scan
   * returns whichever one it finds first, regardless of whose token authenticated
   * the request. Verifying the caller instead is correct with one provider and
   * with two, and it needs no guard of its own.
   *
   * Consent is read the way every other privileged path reads it —
   * `readActiveGrantedContracts`: the ACTIVE release's declared `provides`
   * intersected with the refs recorded at consent time. So a provider role an
   * upgrade added but the operator never consented to grants nothing here
   * either, and revoking consent closes the broker in the same breath as the
   * data mount.
   *
   * `ensureLoaded()` first, without exception: a broker route is the natural
   * thing a provider container calls the instant it starts, which on a host
   * reboot can be before anything has touched a route that lazily rehydrates
   * the deployment registry. Scanning an empty map would refuse the real
   * provider indefinitely.
   */
  private async requireConsentedProvider(
    callerDeploymentId: string,
    contractRef: string,
  ): Promise<EnhancedDeploymentDetail> {
    const deployment = await this.findConsentedProvider(callerDeploymentId, contractRef);
    if (!deployment) {
      this.logger.warn('Refused a contract broker call from a deployment that does not provide the contract', {
        callerDeploymentId,
        contractRef,
      });
      // FORBIDDEN, not UNAUTHORIZED: the token authenticated, and the middleware
      // already checked it carries this contract's capability. What fails here is
      // narrower — it is not the provider of this contract on this host. Nothing
      // about the contract's own state is disclosed either way.
      const err = new ForbiddenError(`This credential is not a consented '${contractRef}' provider on this host.`);
      err.code = 'NOT_CONTRACT_PROVIDER';
      throw err;
    }
    return deployment;
  }

  /** {@inheritDoc DeploymentService.assertContractProvider} */
  override async assertContractProvider(callerDeploymentId: string, contractRef: string): Promise<void> {
    await this.requireConsentedProvider(callerDeploymentId, contractRef);
  }

  /**
   * One named deployment's provider standing for one contract: the deployment
   * itself when it declares `contractRef` in the ACTIVE release's `provides`
   * AND holds recorded consent for it, `undefined` otherwise (including when no
   * such deployment is installed at all).
   *
   * Deliberately asks about a NAMED deployment rather than searching for "the"
   * provider. Every caller here has a specific id in hand — the token's, or a
   * restore request's recorded `providerDeploymentId` — and answering the
   * singleton question instead would give the wrong answer for exactly those
   * hosts where the two differ (#501).
   */
  private async findConsentedProvider(
    deploymentId: string,
    contractRef: string,
  ): Promise<EnhancedDeploymentDetail | undefined> {
    await this.ensureLoaded();
    const deployment = deploymentId ? this.deployments.get(deploymentId) : undefined;
    if (!deployment) return undefined;
    const granted = await this.readActiveGrantedContracts(deployment);
    return granted.includes(contractRef) ? deployment : undefined;
  }

  /**
   * Broker entry point: a backup provider announcing it is about to capture.
   *
   * Enqueues a job that runs every participation's `preHook` in order, and
   * returns immediately with the handle — a `pg_dump` of a large database can
   * run for minutes, and holding an HTTP request open for it leaves the
   * provider unable to tell a slow dump from a dead server. It polls
   * `/api/jobs/:id` and starts its capture when the job completes.
   *
   * The job FAILS if any hook fails, and cleans up the dumps that did get
   * written before failing. That is the fail-closed half of ADR 0004 §6: a
   * backup the operator believes is transaction-consistent, but isn't, is
   * worse than one that visibly didn't run.
   */
  override async prepareContractBackup(callerDeploymentId: string): Promise<ContractBackupPrepareResponse> {
    // #501: the caller is the provider it authenticated as, or it is refused.
    // The participations below are host-wide (every accepting app), so there is
    // nothing provider-scoped to act "as" — but announcing a backup run on this
    // host is the provider's act, and only a consented provider may perform it.
    await this.requireConsentedProvider(callerDeploymentId, BACKUP_CONTRACT_REF);

    // A prepare still open from a previous run means that run's provider never
    // finalized — it crashed, was killed mid-capture, or lost the network. Its
    // acceptors are still holding dumps, and those dumps sit in exactly the data
    // roots this new backup is about to capture. Release them before starting,
    // or the stale dump rides into the snapshot looking like a fresh one.
    //
    // Checked here as well as on the armed timer because a server restart
    // disarms the timer but not the record.
    await this.expireOpenPrepareIfStale('a new prepare arrived');

    // Re-creatable paths every accepting app asks to leave out (#705). Computed
    // before the early return: a host where no app needs a hook still has caches.
    const exclude = await this.backupExclusions();
    const excludeField = exclude.length > 0 ? { exclude } : {};

    const participants = (await this.backupParticipants()).filter((p) => p.preHook);
    if (participants.length === 0) {
      // Nothing to quiesce — every installed app is already safe to copy as-is.
      // No job, so the provider proceeds straight to its capture.
      this.logger.info('Backup prepare: no app declares a preHook; nothing to run');
      return { apps: [], participations: [], ...excludeField };
    }

    const apps = Array.from(new Set(participants.map((p) => p.deploymentId)));
    const participations = participants.map((p) => ({
      deploymentId: p.deploymentId,
      participationId: p.participationId,
    }));
    const job = await this.jobService.createJob({
      type: 'backup',
      payload: { action: CONTRACT_BACKUP_PREPARE_ACTION, apps },
    });
    this.logger.info('Backup prepare enqueued', { jobId: job.id, participations: participants.length });
    return { jobId: job.id, apps, participations, ...excludeField };
  }

  /**
   * The absolute paths a `backup@1` provider should leave out (#705): every
   * deployment that accepts the contract — running or stopped, since a stopped
   * app's files are captured too — contributes its active release's
   * `backupExclude` entries, each resolved against its own data root.
   *
   * An entry is already a literal, `..`-free relative path (the manifest
   * coercer and `backupExcludePaths` enforce that), so what is left to prove is
   * the physical half: `resolveContainedDir` follows symlinks, and the result
   * must be STRICTLY inside the data root — never the root itself. An entry
   * that fails is dropped and logged, which fails safe: the provider then
   * captures it. Sorted by deployment id, then declaration order.
   */
  private async backupExclusions(): Promise<string[]> {
    await this.ensureLoaded();
    const out: string[] = [];
    const deployments = [...this.deployments.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const deployment of deployments) {
      let manifest: FinalizedManifest | undefined;
      try {
        manifest = await this.readActiveManifest(deployment);
      } catch {
        // backupParticipants() already logs an unreadable manifest for this run.
        continue;
      }
      if (!manifest?.accepts?.includes(BACKUP_CONTRACT_REF)) continue;
      const appRoot = this.appRootFor(deployment.id);
      for (const relPath of backupExcludePaths(manifest.backupExclude)) {
        const resolved = resolveContainedDir(appRoot, relPath);
        if (!resolved || !isStrictlyInside(appRoot, resolved)) {
          this.logger.warn('Ignoring a backupExclude path that resolves outside the app data root', {
            deploymentId: deployment.id,
            path: relPath,
          });
          continue;
        }
        out.push(resolved);
      }
    }
    return out;
  }

  /**
   * Job body for {@link prepareContractBackup}. Throws to fail the job.
   *
   * Lock discipline (spec 014 FR-010/FR-011, #539): each participation's
   * preHook runs while holding THAT deployment's lifecycle lock, taken WITHOUT
   * waiting. A deployment that is busy — mid-upgrade, mid-restore, being
   * uninstalled — is skipped and reported, never waited on, and never dumped
   * while its containers are being replaced. Exactly one deployment lock is
   * held at a time and none is held while waiting, so the broker can never be
   * part of a lock-order cycle.
   */
  private async runContractBackupPrepare(ctx: JobContext): Promise<void> {
    const participants = (await this.backupParticipants()).filter((p) => p.preHook);
    const total = participants.length;

    // The fail-closed policy (FR-006/FR-007) is the shared runner's (#521); this
    // job only adds cancellation, progress and the per-participant lock.
    const prepared = await this.runPreHooksFailClosed(
      participants,
      'backup',
      (level, message) => ctx.log(level, message),
      {
        isCancelled: () => ctx.isCancelled(),
        onProgress: (done, of) => ctx.setProgress(Math.round((done / of) * 100)),
        runHook: async (part, preHook) => {
          const attempt = await this.jobService.tryRunExclusive(part.deploymentId, 0, async () => {
            // Re-checked under the lock: an uninstall that won the lock first is gone now.
            if (!this.deployments.has(part.deploymentId)) return undefined;
            return this.runParticipationHook(part.deploymentId, preHook, 'preHook', 'backup', part.participationId);
          });
          if (!attempt.ran) return { ran: false, reason: 'busy' };
          if (attempt.value === undefined) return { ran: false, reason: 'removed' };
          return { ran: true, result: attempt.value };
        },
      },
    );

    if (prepared.cancelled) {
      // A cancel leaves the same half-finished dumps a failure does, and the
      // provider will never call finalize for an aborted prepare — so clean up
      // the started set before unwinding, exactly as the failure branch does
      // (FR-007). Otherwise cancelling mid-prepare strands a dump in every app
      // that already ran.
      await this.runPostHooksLocked(prepared.started, 'backup');
      throw new JobCancelledError();
    }

    const { skipped } = prepared;
    const failure = prepared.failed;
    if (failure) {
      // Cleanup runs the postHook of every participation whose preHook was
      // STARTED (succeeded or failed) — never one that never ran (FR-007) —
      // each under its own lock (spec 014 FR-018).
      const cleanup = await this.runPostHooksLocked(prepared.started, 'backup');
      const unclean = cleanup.filter((r) => !r.ok);
      if (unclean.length > 0) {
        await ctx.log(
          'error',
          `backup cleanup incomplete for ${unclean.map((r) => `${r.deploymentId}/${r.participationId} (${r.reason})`).join(', ')}`,
        );
      }
      throw new Error(
        `backup preHook failed for 1 of ${total} participation(s): ${failure.deploymentId}/${failure.participationId}`,
      );
    }

    // On success every started participation ran ok.
    const ran: BrokerParticipationRef[] = prepared.started.map((p) => ({
      deploymentId: p.deploymentId,
      participationId: p.participationId,
    }));

    if (skipped.length > 0) {
      await ctx.log(
        'warn',
        `${skipped.length} participation(s) skipped; this backup will be reported incomplete at finalize`,
      );
    }
    await ctx.log('info', `All ${ran.length} preHook(s) completed; safe to capture`);

    // From here until finalize, every acceptor is holding a dump. Record that,
    // and arm the timeout ADR 0004 §6 requires — the provider is now the only
    // thing that can release them, and it may never come back.
    await this.openPrepare(ctx.job.id, ran, skipped);
  }

  /**
   * {@link runPostHooks}, each participation under its deployment's lifecycle
   * lock, waiting at most `HOLA_BACKUP_HOOK_LOCK_WAIT_MS` per participant
   * (spec 014 FR-012/FR-018). One lock at a time, never nested. A participant
   * that is gone is `removed`; one whose lock was not had in time is `busy`;
   * a failed hook is `hook-failed`. Never throws.
   */
  private async runPostHooksLocked(
    parts: BackupParticipant[],
    vocabulary: HookVocabulary,
  ): Promise<ContractBackupFinalizeResponse['results']> {
    const results: ContractBackupFinalizeResponse['results'] = [];
    const waitMs = hookLockWaitMs();
    for (const part of parts) {
      if (!part.postHook) continue;
      const base = { deploymentId: part.deploymentId, participationId: part.participationId };
      let attempt: Awaited<ReturnType<JobService['tryRunExclusive']>> & {
        value?: ContractBackupFinalizeResponse['results'];
      };
      try {
        attempt = await this.jobService.tryRunExclusive(part.deploymentId, waitMs, async () => {
          if (!this.deployments.has(part.deploymentId)) return undefined;
          return this.runPostHooks([part], vocabulary);
        });
      } catch (err) {
        results.push({
          ...base,
          ok: false,
          reason: 'hook-failed',
          output: err instanceof Error ? err.message : String(err),
        });
        continue;
      }
      if (!attempt.ran) {
        this.logger.warn(`${vocabulary} postHook not run: the app stayed busy`, { ...base, waitMs });
        results.push({
          ...base,
          ok: false,
          reason: 'busy',
          output: `the app was busy for ${Math.round(waitMs / 1000)} s; its postHook did not run`,
        });
      } else if (attempt.value === undefined) {
        results.push({ ...base, ok: false, reason: 'removed', output: 'the app was removed since the prepare' });
      } else {
        for (const r of attempt.value) results.push(r.ok ? r : { ...r, reason: 'hook-failed' });
      }
    }
    return results;
  }

  /** {@inheritDoc DeploymentService.brokerActivity} */
  protected override async brokerActivity(): Promise<Record<string, ContractBrokerActivity | undefined>> {
    const state = await this.brokerState.read();
    // Nothing recorded at all is itself the answer worth showing — "installed,
    // and has never announced a backup" — so an empty record still produces a
    // row rather than being omitted.
    return {
      [BACKUP_CONTRACT_REF]: {
        lastPrepareAt: state.lastPrepareAt,
        lastFinalizeAt: state.lastFinalizeAt,
        openSince: state.openSince,
        lastFinalizeWasExpiry: state.lastFinalizeWasExpiry,
      },
      // spec 008, FR-031d: a second brokered contract's activity, derived
      // from its OWN store — `backup@1`'s output above is untouched.
      [RESTORE_CONTRACT_REF]: await this.restoreBrokerActivity(),
    };
  }

  /**
   * `restore@1`'s own `ContractBrokerActivity` (spec 008, data-model.md §5),
   * derived from every `RestoreRequestRecord` this host has ever created —
   * `restore-broker-state.ts` keeps one row per request, unlike `backup@1`'s
   * single record, so this reduces over all of them rather than reading one.
   */
  private async restoreBrokerActivity(): Promise<ContractBrokerActivity> {
    const store = await this.restoreBroker.read();
    const records = Object.values(store);
    let lastPrepareAt: string | undefined;
    let lastFinalizeAt: string | undefined;
    let lastFinalizeWasExpiry = false;
    let openSince: string | undefined;
    for (const r of records) {
      if (!lastPrepareAt || r.createdAt > lastPrepareAt) lastPrepareAt = r.createdAt;
      const closedAt = r.completedAt ?? (r.status === 'expired' ? r.deadlineAt : undefined);
      if (closedAt && (!lastFinalizeAt || closedAt > lastFinalizeAt)) {
        lastFinalizeAt = closedAt;
        lastFinalizeWasExpiry = r.status === 'expired';
      }
      if (r.status === 'pending' || r.status === 'claimed') {
        if (!openSince || r.createdAt < openSince) openSince = r.createdAt;
      }
    }
    return {
      ...(lastPrepareAt ? { lastPrepareAt } : {}),
      ...(lastFinalizeAt ? { lastFinalizeAt } : {}),
      ...(openSince ? { openSince } : {}),
      ...(lastFinalizeAt ? { lastFinalizeWasExpiry } : {}),
    };
  }

  /**
   * Mark a prepare open and arm its expiry (ADR 0004 §6).
   *
   * The timer is armed at completion rather than at enqueue because the clock
   * that matters starts when acceptors actually begin holding dumps — a prepare
   * that spent twenty minutes running `pg_dump` has not been "open" for twenty
   * minutes, and starting the clock earlier would shorten the provider's capture
   * window by however long its own quiesce took.
   */
  private async openPrepare(
    jobId?: string,
    ran?: BrokerParticipationRef[],
    skipped?: Array<BrokerParticipationRef & { reason: 'busy' | 'removed' }>,
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.brokerState.update((state) => ({
      ...state,
      lastPrepareAt: now,
      openSince: now,
      openJobId: jobId,
      ran,
      skipped,
    }));
    this.armPrepareExpiry(prepareTimeoutMs());
  }

  /** (Re)arm the expiry timer for an open prepare to fire in `ms`. */
  private armPrepareExpiry(ms: number): void {
    clearTimeout(this.prepareExpiryTimer);
    this.prepareExpiryTimer = this.prepareExpiryScheduler(
      () => {
        void this.expireOpenPrepareIfStale('the provider never finalized').catch((err) => {
          this.logger.error('Backup prepare expiry failed', err instanceof Error ? err : new Error(String(err)));
        });
      },
      Math.max(0, ms),
    );
    // A backup is not a reason to hold the process open at shutdown.
    this.prepareExpiryTimer.unref?.();
  }

  /**
   * Startup reconciliation (spec 014 FR-030..FR-032, #542). A deployment
   * persisted `installing`/`updating` whose job did not survive the restart
   * (F11 fails orphaned running jobs; it cannot touch the deployment record)
   * would otherwise show "installing" forever. Each one with no queued or
   * running job is settled from what Docker reports — never guessed — and the
   * decision is written to its deployment log.
   *
   * A promote or rollback whose job the restart interrupted is settled the
   * same way, whatever status the record shows (#655): both move the
   * active-release pointer at request time, and a promote never leaves the
   * record in a transient status at all, so the interrupted job is the only
   * sign that the pointer may name a release no container was created from.
   * The containers' release label decides; when it names the release the
   * pointer left, the pointer goes back.
   */
  private async reconcileInterruptedDeployments(): Promise<void> {
    const interrupted = await this.jobService.interruptedAtStartup();
    for (const deployment of this.deployments.values()) {
      const transient = TRANSIENT_STATUSES.has(deployment.status);
      const pointerJob = interrupted.find(
        (j) => j.deploymentId === deployment.id && movedPointerTo(j.payload, deployment.currentReleaseId),
      );
      // The newest lifecycle job of this deployment the restart cut short (#849).
      const lifecycleJob = [...interrupted]
        .reverse()
        .find((j) => j.deploymentId === deployment.id && typeof j.payload.action === 'string');
      if (!transient && !pointerJob && !lifecycleJob) continue;
      if (
        lifecycleJob &&
        deferrableReasonOf(String(lifecycleJob.payload.action), lifecycleJob.payload) === 'isolation-migration'
      ) {
        this.interruptedMigrations.add(deployment.id);
      }

      // That job may have asked Docker to stop a container, and Docker finishes
      // a stop whoever asked for it: the container then still reads `running`
      // until its grace period ends and it is killed. Deciding now would report
      // it running. So the decision (and every job of the deployment) waits for
      // the stop, bounded by the container's own grace period; meanwhile the
      // record keeps its status. Not awaited: boot must not wait on one app.
      if (lifecycleJob) {
        const stopping = await this.inFlightStops(deployment, lifecycleJob);
        if (stopping.length > 0) {
          const settle = this.settleAfterInFlightStops(deployment, stopping, lifecycleJob, { transient, pointerJob })
            .catch((err) => {
              this.logger.warn('Could not settle an app after a stop the previous server started', {
                deploymentId: deployment.id,
                error: err instanceof Error ? err.message : String(err),
              });
            })
            .finally(() => this.stopSettles.delete(deployment.id));
          this.stopSettles.set(deployment.id, settle);
          continue;
        }
      }
      if (!transient && !pointerJob) continue;
      await this.settleInterruptedDeployment(deployment, { transient, pointerJob, lifecycleJob });
    }
  }

  /**
   * The containers of `deployment` still stopping at startup because `job`
   * (interrupted by the restart) stopped them (#849). When the event log cannot
   * be read, every running container is assumed to be stopping, with Docker's
   * default grace period: waiting for nothing costs seconds, deciding too early
   * reports a stopped app running.
   */
  private async inFlightStops(deployment: EnhancedDeploymentDetail, job: InterruptedJob): Promise<StoppingContainer[]> {
    const project = this.projectName(deployment.id);
    const since = job.startedAt ? new Date(job.startedAt) : new Date(this.stopSettleNow() - STOP_LOOKBACK_MS);
    try {
      return await this.dockerService.stoppingContainers(project, since);
    } catch (error) {
      this.logger.warn('Could not read the Docker event log; waiting out a possible stop before settling', {
        deploymentId: deployment.id,
        error: error instanceof Error ? error.message : String(error),
      });
      let containers: ComposeHealthContainer[];
      try {
        containers = await this.dockerService.composeHealth(project);
      } catch {
        return []; // Docker cannot be asked at all: the decision says so
      }
      const now = this.stopSettleNow();
      return containers
        .filter((c) => c.state === 'running' || c.state === 'restarting')
        .map((c) => ({ id: c.id ?? c.name, service: c.name, signalledAt: now, graceMs: DEFAULT_STOP_GRACE_MS }));
    }
  }

  /**
   * Wait until none of `stopping` runs any more, or its grace period (from the
   * signal) plus {@link STOP_SETTLE_MARGIN_MS} has passed — Docker kills the
   * container at the end of it — then settle the deployment from what Docker
   * shows THEN (#849). A container still running past that bound was not being
   * stopped after all (or was restarted), and is reported as it is.
   */
  private async settleAfterInFlightStops(
    deployment: EnhancedDeploymentDetail,
    stopping: StoppingContainer[],
    job: InterruptedJob,
    facts: { transient: boolean; pointerJob?: InterruptedJob },
  ): Promise<void> {
    const project = this.projectName(deployment.id);
    const deadline = Math.max(...stopping.map((s) => s.signalledAt + s.graceMs)) + STOP_SETTLE_MARGIN_MS;
    const names = [...new Set(stopping.map((s) => s.service))].sort().join(', ');
    const action = String(job.payload.action);
    const waitS = Math.max(0, Math.ceil((deadline - this.stopSettleNow()) / 1000));
    this.logger.warn('A stop the previous server started is still in progress; settling the app once it has finished', {
      deploymentId: deployment.id,
      action,
      containers: names,
      waitS,
    });
    await this.loggingService
      .logDeployment(
        deployment.id,
        'warn',
        `Startup: the ${action} the server restart interrupted had started stopping ${names}, and Docker is still ` +
          `stopping ${stopping.length === 1 ? 'it' : 'them'}. Waiting up to ${waitS} s for the stop to finish before ` +
          `deciding the app's status.`,
      )
      .catch(() => undefined);
    const ids = new Set(stopping.map((s) => s.id));
    for (;;) {
      let containers: ComposeHealthContainer[];
      try {
        containers = await this.dockerService.composeHealth(project);
      } catch {
        break; // the decision below asks again, and says so if it still cannot
      }
      const still = containers.some(
        (c) =>
          (c.state === 'running' || c.state === 'restarting') &&
          (c.id ? [...ids].some((id) => id.startsWith(c.id!) || c.id!.startsWith(id)) : ids.has(c.name)),
      );
      const left = deadline - this.stopSettleNow();
      if (!still || left <= 0) break;
      await this.stopSettleSleep(Math.min(STOP_SETTLE_POLL_MS, left));
    }
    if (!this.deployments.has(deployment.id)) return;
    if (!facts.transient && !facts.pointerJob) return;
    await this.settleInterruptedDeployment(deployment, { ...facts, lifecycleJob: job });
  }

  /**
   * Settle one interrupted deployment from what Docker reports now (FR-030,
   * #655). Left alone while a job of it is queued or running: that job settles
   * it (FR-032).
   */
  private async settleInterruptedDeployment(
    deployment: EnhancedDeploymentDetail,
    facts: { transient: boolean; pointerJob?: InterruptedJob; lifecycleJob?: InterruptedJob },
  ): Promise<void> {
    const { transient, pointerJob, lifecycleJob } = facts;
    const jobs = await this.jobService.listJobs({ deploymentId: deployment.id });
    if (jobs.some((j) => j.status === 'queued' || j.status === 'running')) return; // the job settles it (FR-032)

    let observed: ObservedProject;
    try {
      observed = {
        kind: 'containers',
        containers: await this.dockerService.composeHealth(this.projectName(deployment.id)),
      };
    } catch (err) {
      observed = { kind: 'unreachable', error: err instanceof Error ? err.message : String(err) };
    }
    const previous = transient ? deployment.status : String(pointerJob?.payload.action);
    const decision = decideReconciledStatus(previous, observed, {
      activeReleaseId: deployment.currentReleaseId,
      isOwnRelease: (id) => this.releases.get(id)?.deploymentId === deployment.id,
      ...(typeof lifecycleJob?.payload.action === 'string' ? { interruptedAction: lifecycleJob.payload.action } : {}),
    });
    const logBoth = async (level: 'info' | 'warn' | 'error' | 'debug', message: string) => {
      await this.loggingService.logDeployment(deployment.id, level, message).catch(() => undefined);
    };
    if (decision.revertToReleaseId) {
      await this.revertInterruptedPointer(deployment, decision, pointerJob?.payload, logBoth);
    } else {
      deployment.status = decision.status;
      deployment.lifecycleState = decision.lifecycleState;
      deployment.lastUpdated = new Date().toISOString();
      await this.persistDeployment(deployment);
    }
    this.logger.warn('Reconciled an interrupted deployment at startup', {
      deploymentId: deployment.id,
      previous,
      status: deployment.status,
      ...(decision.revertToReleaseId ? { revertedTo: decision.revertToReleaseId } : {}),
    });
    await logBoth(decision.status === 'error' ? 'error' : 'warn', `Startup reconciliation: ${decision.reason}`);
  }

  /**
   * Put the active-release pointer back on the release the running containers
   * were created from (#655). A promote's job carries what it replaced —
   * the rollback pointer and the grants from before it — so it goes through
   * the same `revertUnstartedPromote` as a promote whose job failed before
   * `up`. Anything else (a rollback, or a job record without that payload)
   * gets the pointer, the display fields and the runtime compose of the
   * running release back. Either way the status is the observed one; if the
   * revert itself fails, the record says so instead of claiming the release
   * the pointer still names.
   */
  private async revertInterruptedPointer(
    deployment: EnhancedDeploymentDetail,
    decision: ReconciledStatus,
    payload: Record<string, unknown> | undefined,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    const target = decision.revertToReleaseId;
    if (!target) return;
    const settle = async (status: ReconciledStatus['status'], lifecycleState: ReconciledStatus['lifecycleState']) => {
      deployment.status = status;
      deployment.lifecycleState = lifecycleState;
      deployment.lastUpdated = new Date().toISOString();
      this.deployments.set(deployment.id, deployment);
      await this.persistDeployment(deployment);
    };
    if (payload?.action === 'deploy' && payload.revertToReleaseId === target) {
      await this.revertUnstartedPromote(deployment, payload, logBoth);
    } else {
      try {
        await this.promoteRelease(deployment.id, target);
        // An interrupted rollback re-resolved the selection for the release it
        // moved to (#711); going back to the running release takes it back.
        if (payload && restoreSwitchedProfiles(deployment, payload, target)) {
          this.deployments.set(deployment.id, deployment);
          await this.persistDeployment(deployment);
        }
        const facts = await this.readReleaseFacts(deployment.id, target);
        await this.syncReleaseDisplayFields(deployment.id, { version: facts?.version, icon: facts?.icon });
        const restored = this.requireDeployment(deployment.id);
        const provisioned = await this.provisionAuth(restored);
        await this.materializeCompose(restored, provisioned?.env ?? {}, logBoth);
      } catch (err) {
        await logBoth(
          'error',
          `Could not restore release ${target} as active: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (deployment.currentReleaseId === target) {
      await settle(decision.status, decision.lifecycleState);
    } else {
      await settle('error', 'failed');
    }
  }

  /** Arm the once-per-process boot health pass (FR-033). */
  private scheduleBootHealthPass(): void {
    if (this.bootHealScheduled || !bootHealEnabled()) return;
    this.bootHealScheduled = true;
    for (const d of this.deployments.values()) if (d.status === 'running') this.bootHealPending.add(d.id);
    const timer = this.bootHealScheduler(() => {
      void this.bootHealthPass().catch((err) => {
        this.logger.warn('Boot health pass failed', { error: err instanceof Error ? err.message : String(err) });
      });
    }, bootHealDelayMs());
    timer.unref?.();
  }

  /**
   * After a host reboot, Docker's restart policy brings containers back in an
   * arbitrary order; an app whose web container raced its database (apps#134)
   * comes up unhealthy or crash-looping and stays that way. One pass, once per
   * boot: every deployment recorded `running`, not busy, whose project shows an
   * unhealthy, restarting or crashed (non-zero exit) service gets exactly ONE
   * `restart` job. Returns the deployments restarted.
   */
  async bootHealthPass(): Promise<string[]> {
    await this.ensureLoaded();
    try {
      return await this.runBootHealthPass();
    } finally {
      // From here on the status refresh (hola#789) judges these like any other.
      this.bootHealPending.clear();
    }
  }

  /** {@link bootHealthPass} itself. */
  private async runBootHealthPass(): Promise<string[]> {
    if (!bootHealEnabled()) return [];
    const candidates: BootHealCandidate[] = [];
    for (const d of this.deployments.values()) {
      if (d.status !== 'running') continue;
      let observed: ObservedProject;
      try {
        observed = { kind: 'containers', containers: await this.dockerService.composeHealth(this.projectName(d.id)) };
      } catch (err) {
        observed = { kind: 'unreachable', error: err instanceof Error ? err.message : String(err) };
      }
      candidates.push({ deploymentId: d.id, status: d.status, busy: this.jobService.isDeploymentBusy(d.id), observed });
    }
    const targets = selectBootHealTargets(candidates);
    for (const id of targets) {
      await this.loggingService
        .logDeployment(
          id,
          'warn',
          'Boot health check: a service is unhealthy or crashed after startup; restarting the app once.',
        )
        .catch(() => undefined);
      await this.queueAction(this.requireDeployment(id), 'restart', 'boot-heal');
    }
    return targets;
  }

  /**
   * Startup (spec 014 FR-017): a prepare still open on disk had its timer
   * disarmed by the restart — or the server died mid-finalize, which leaves the
   * record open on purpose (FR-016). Re-arm it for the time remaining, or at
   * once if already past, so the dumps are released without waiting for the
   * provider's next prepare.
   */
  private async rearmOpenPrepare(): Promise<void> {
    const state = await this.brokerState.read();
    if (!state.openSince) return;
    const remaining = this.prepareRemainingMs(state.openSince);
    this.logger.info('Re-arming the expiry of a backup prepare left open before this start', {
      openSince: state.openSince,
      remainingMs: remaining,
    });
    this.armPrepareExpiry(remaining);
  }

  /** Time an open prepare has left before it expires (0 when past, or unparseable). */
  private prepareRemainingMs(openSince: string): number {
    const openedAt = Date.parse(openSince);
    return Number.isNaN(openedAt) ? 0 : Math.max(0, prepareTimeoutMs() - (Date.now() - openedAt));
  }

  /**
   * Run finalize on the provider's behalf if the open prepare has aged past the
   * timeout. A no-op when nothing is open or the provider is still within its
   * window — which is the common case on the armed timer too, since a healthy
   * provider finalizes long before it fires. If a finalize already owns the
   * open prepare, its run is awaited instead (FR-015).
   */
  private async expireOpenPrepareIfStale(reason: string): Promise<void> {
    if (this.prepareOwner) {
      await this.prepareOwner.catch(() => undefined);
      return;
    }
    const state = await this.brokerState.read();
    if (!isPrepareExpired(state, prepareTimeoutMs())) return;

    this.logger.warn('Expiring a backup prepare nobody finalized; running postHooks', {
      reason,
      openSince: state.openSince,
      jobId: state.openJobId,
    });
    const result = await this.closeOpenPrepare('expiry');
    this.logger.info('Expired backup prepare finalized', {
      participations: result.results.length,
      failed: result.results.filter((r) => !r.ok).length,
    });
  }

  /**
   * Broker exit point: run every eligible participation's `postHook` (cleanup),
   * regardless of individual failures (FR-008).
   *
   * Synchronous, unlike prepare — a `postHook` removes a dump file, and the
   * provider has already finished reading. Never throws: the capture happened, so
   * a failed cleanup is something to report, not a reason to fail the caller.
   *
   * `ok` is true only when every participation was quiesced and released
   * cleanly (spec 014 FR-013): a participation skipped at prepare, not reached
   * now, removed, disturbed by a lifecycle job, or whose postHook failed makes
   * the run `ok: false`, with a `reason` on that entry.
   */
  override async finalizeContractBackup(callerDeploymentId: string): Promise<ContractBackupFinalizeResponse> {
    // #501: same rule as prepare. Releasing every acceptor's dump is the
    // provider's act; a non-provider must not be able to end a run it never
    // started (which would strand the real provider mid-capture).
    await this.requireConsentedProvider(callerDeploymentId, BACKUP_CONTRACT_REF);
    return this.closeOpenPrepare('finalize');
  }

  /**
   * The single owner of an open prepare's post-hooks (spec 014 FR-015/FR-016,
   * hola#637). The claim is synchronous — `prepareOwner` is set before the first
   * await — so a finalize and an expiry can never both run the hooks: whichever
   * arrives second awaits the first and gets its result.
   *
   * The persisted `openSince` is cleared only AFTER the hooks complete. If the
   * process dies mid-cleanup, the record is still open on the next start,
   * `rearmOpenPrepare` re-arms the expiry, and the cleanup runs again — the
   * previous order (clear first, hooks after) lost exactly that cleanup.
   */
  private closeOpenPrepare(kind: 'finalize' | 'expiry'): Promise<ContractBackupFinalizeResponse> {
    if (this.prepareOwner) {
      // A FINALIZE that waited on an owner which closed nothing (an expiry that
      // found no stale prepare) still owes the provider a real close.
      return this.prepareOwner.then((o) => (o.closed || kind === 'expiry' ? o.response : this.closeOpenPrepare(kind)));
    }
    clearTimeout(this.prepareExpiryTimer);
    this.prepareExpiryTimer = undefined;
    const run = this.runCloseOpenPrepare(kind).finally(() => {
      this.prepareOwner = undefined;
    });
    this.prepareOwner = run;
    return run.then((o) => o.response);
  }

  private async runCloseOpenPrepare(kind: 'finalize' | 'expiry'): Promise<CloseOutcome> {
    const state = await this.brokerState.read();
    // An expiry has nothing to do unless the prepare open NOW is itself past
    // its window. Between the expiry's own staleness read and this claim, a
    // finalize may have closed the old prepare and a new one opened; that one
    // is not the expiry's to close. `closeOpenPrepare` disarmed its timer, so
    // re-arm it for the time it has left.
    if (kind === 'expiry' && !isPrepareExpired(state, prepareTimeoutMs())) {
      if (state.openSince) this.armPrepareExpiry(this.prepareRemainingMs(state.openSince));
      return { closed: false, response: { ok: true, results: [] } };
    }

    const current = await this.backupParticipants();
    const key = (r: BrokerParticipationRef) => `${r.deploymentId}\u0000${r.participationId}`;
    const skippedKeys = new Set((state.skipped ?? []).map(key));
    const results: ContractBackupFinalizeResponse['results'] = [];

    let toRelease: BackupParticipant[];
    if (state.openSince && state.ran) {
      // Owe exactly the participations whose preHook ran, plus postHook-only ones
      // (they have no preHook, so the prepare never iterated them).
      const ranKeys = new Set(state.ran.map(key));
      toRelease = current.filter((p) => ranKeys.has(key(p)) || (!p.preHook && !skippedKeys.has(key(p))));
      const present = new Set(current.map(key));
      for (const r of state.ran) {
        if (!present.has(key(r))) {
          results.push({
            ...r,
            ok: false,
            reason: 'removed',
            output: 'the app was removed or stopped since the prepare; its dump may remain in its data root',
          });
        }
      }
    } else {
      // No open prepare, or a record from before spec 014: the previous behaviour.
      toRelease = current.filter((p) => !skippedKeys.has(key(p)));
    }

    results.push(...(await this.runPostHooksLocked(toRelease, 'backup')));

    // A lifecycle job that ran on a participant after its dump was taken means
    // the dump no longer matches the app's data (FR-014).
    if (state.openSince) {
      const disturbed = await this.disturbedSince(state.openSince, [
        ...new Set((state.ran ?? toRelease).map((r) => r.deploymentId)),
      ]);
      for (const entry of results) {
        if (entry.ok && disturbed.has(entry.deploymentId)) {
          entry.ok = false;
          entry.reason = 'disturbed';
          entry.output =
            'a lifecycle operation ran on this app while the backup was open; the captured dump may not match its data';
        }
      }
    }
    for (const s of state.skipped ?? []) {
      results.push({
        deploymentId: s.deploymentId,
        participationId: s.participationId,
        ok: false,
        reason: 'skipped-at-prepare',
        output:
          s.reason === 'busy'
            ? 'the app was busy at prepare; it was not quiesced and its data may be inconsistent in this backup'
            : 'the app was removed at prepare',
      });
    }

    // Recorded even when a postHook failed — the run is over either way, and
    // nothing re-runs these hooks half an hour later for no reason. Cleared only
    // now, after the hooks (FR-016) — and only if the record still describes
    // the prepare this run closed. A prepare job already running when the
    // cleanup began can open a NEW record while the hooks run; erasing it
    // would strand that run's dumps with no expiry to release them.
    await this.brokerState.update((s) => ({
      ...s,
      ...(s.openSince === state.openSince
        ? { openSince: undefined, openJobId: undefined, ran: undefined, skipped: undefined }
        : {}),
      lastFinalizeAt: new Date().toISOString(),
      lastFinalizeWasExpiry: kind === 'expiry',
    }));

    return { closed: true, response: { ok: results.every((r) => r.ok), results } };
  }

  /** Deployments, among `ids`, on which a lifecycle job was created at or after `sinceIso`. */
  private async disturbedSince(sinceIso: string, ids: string[]): Promise<Set<string>> {
    const since = Date.parse(sinceIso);
    const out = new Set<string>();
    if (Number.isNaN(since)) return out;
    for (const id of ids) {
      try {
        const jobs = await this.jobService.listJobs({ deploymentId: id });
        if (jobs.some((j) => Date.parse(j.startedAt) >= since)) out.add(id);
      } catch (err) {
        this.logger.warn('Could not read jobs to judge whether a backup was disturbed', {
          deploymentId: id,
          error: String(err),
        });
      }
    }
    return out;
  }

  // ---- restore@1 provider half (spec 008) — the four broker calls ---------

  /**
   * `POST /api/contracts/restore/index` (FR-022, FR-024). Replaces the
   * CALLING provider's index WHOLESALE — the caller is the deployment its
   * token was minted for (#501), verified to be a consented `restore@1`
   * provider, never a provider the server picks by scanning the host.
   *
   * Refusing a non-provider here subsumes the old "no consented provider is
   * installed" conflict: on a host with no provider at all, no caller can be
   * one. What the caller learns is the same fact either way, stated about
   * itself.
   */
  override async publishRestoreIndex(
    callerDeploymentId: string,
    entries: RestoreIndexEntry[],
  ): Promise<{ ok: true; count: number }> {
    const provider = await this.requireConsentedProvider(callerDeploymentId, RESTORE_CONTRACT_REF);
    await this.restoreIndex.publish(provider.id, entries);
    return { ok: true, count: entries.length };
  }

  /**
   * `GET /api/contracts/restore/requests` (FR-026, FR-034). `reindex: true`
   * signals "the server holds no index for you" — read by the provider, never
   * a call the server makes (R15's corollary: no HTTP client is invoked here).
   *
   * Scoped to the CALLER's own queue and index (#501): with two providers, one
   * must never be handed the other's pending requests.
   */
  override async pollRestoreRequests(
    callerDeploymentId: string,
  ): Promise<{ requests: RestoreRequestForProvider[]; reindex: boolean }> {
    const provider = await this.requireConsentedProvider(callerDeploymentId, RESTORE_CONTRACT_REF);
    const pending = await this.restoreBroker.pendingFor(provider.id);
    const reindex = !(await this.restoreIndex.hasPublished(provider.id));
    return {
      requests: pending.map((r) => ({
        id: r.id,
        captureId: r.captureId,
        destination: r.destination,
        deadlineAt: r.deadlineAt,
      })),
      reindex,
    };
  }

  /** `POST /api/contracts/restore/requests/:id/claim` (FR-028). Exactly-once. */
  override async claimRestoreRequest(callerDeploymentId: string, requestId: string): Promise<{ ok: true }> {
    // Who is calling, first: a caller that is not a consented provider is
    // refused before any request is looked up, so it learns nothing about the
    // queue's contents (FR-038 — revoked consent lands here too).
    const provider = await this.requireConsentedProvider(callerDeploymentId, RESTORE_CONTRACT_REF);
    const record = await this.restoreBroker.get(requestId);
    // A request addressed to a DIFFERENT provider is not-found for this one
    // (#501). `providerDeploymentId` already scopes the record; this is what
    // makes that scoping load-bearing rather than decorative — with two
    // consented providers, knowing an id must not be enough to claim it.
    if (!record || record.providerDeploymentId !== provider.id) {
      const err = new NotFoundError(`Restore request not found: ${requestId}`);
      err.code = 'RESTORE_REQUEST_NOT_FOUND';
      throw err;
    }
    if (record.status === 'expired') {
      throw new ConflictError(`Restore request '${requestId}' has expired.`, { code: 'RESTORE_REQUEST_EXPIRED' });
    }
    if (record.status !== 'pending') {
      throw new ConflictError(`Restore request '${requestId}' is already claimed.`, {
        code: 'RESTORE_REQUEST_ALREADY_CLAIMED',
      });
    }
    // The checks above are the FRIENDLY answers; this is the decision. The
    // compare-and-set re-reads under the store's own lock and reports whether
    // THIS call performed the transition, so two claims racing through the
    // awaits above cannot both come out holding the request (FR-028).
    const claimed = await this.restoreBroker.transition(
      requestId,
      (current) => current.status === 'pending',
      (current) => ({ ...current, status: 'claimed', claimedAt: new Date().toISOString() }),
    );
    if (!claimed.applied) {
      throw new ConflictError(`Restore request '${requestId}' is already claimed.`, {
        code: 'RESTORE_REQUEST_ALREADY_CLAIMED',
      });
    }
    return { ok: true };
  }

  /** `POST /api/contracts/restore/requests/:id/complete` (FR-029). */
  override async completeRestoreRequest(
    callerDeploymentId: string,
    requestId: string,
    outcome: 'completed' | 'failed',
    reason?: string,
  ): Promise<{ ok: true }> {
    // FR-038 and #501, exactly as `claimRestoreRequest` above: a caller that is
    // not a consented provider cannot report an outcome, and a provider cannot
    // report one for another provider's request.
    const provider = await this.requireConsentedProvider(callerDeploymentId, RESTORE_CONTRACT_REF);
    const record = await this.restoreBroker.get(requestId);
    if (!record || record.providerDeploymentId !== provider.id) {
      const err = new NotFoundError(`Restore request not found: ${requestId}`);
      err.code = 'RESTORE_REQUEST_NOT_FOUND';
      throw err;
    }
    if (record.status === 'expired') {
      throw new ConflictError(`Restore request '${requestId}' has expired.`, { code: 'RESTORE_REQUEST_EXPIRED' });
    }
    if (record.status === 'pending') {
      throw new ConflictError(`Restore request '${requestId}' has not been claimed yet.`, {
        code: 'RESTORE_REQUEST_NOT_CLAIMED',
      });
    }
    await this.restoreBroker.transition(
      requestId,
      (current) => current.status === 'claimed',
      (current) => ({
        ...current,
        status: outcome,
        completedAt: new Date().toISOString(),
        ...(outcome === 'failed' ? { failureReason: reason ?? 'The provider reported failure.' } : {}),
      }),
    );
    return { ok: true };
  }

  /** Read the per-app backup declaration (#121; spec 004: either shape) from a release's finalized manifest. */
  private async readReleaseBackupConfig(deploymentId: string, releaseId: string): Promise<FinalizedManifest['backup']> {
    return (await this.readReleaseManifest(deploymentId, releaseId))?.backup;
  }

  /**
   * Resolve the active release's declared push targets (#409) against this
   * deployment's data root.
   *
   * The `path` comes from a catalog manifest, so every one is put through
   * `resolveContainedDir` before it leaves the server — a target that resolves
   * outside `<HOLA_APPS_BIND_ROOT>/<deploymentId>/` (via `..`, an absolute path,
   * or a symlink planted in the data root) is **dropped and logged**, not
   * returned. Dropping rather than throwing keeps `--list` useful when one
   * target of several is bad; the loud `logger.error` is what surfaces it,
   * because a manifest that tries to escape is a catalog problem, not an
   * operator one.
   */
  protected override async buildPushTargets(deploymentId: string): Promise<GetDeploymentPushTargetsResponse> {
    const deployment = this.requireDeployment(deploymentId);
    const declared = (await this.readActiveManifest(deployment))?.push ?? [];
    const appRoot = this.appRootFor(deploymentId);

    const targets: GetDeploymentPushTargetsResponse['targets'] = [];
    for (const target of declared) {
      const destPath = resolveContainedDir(appRoot, target.path);
      if (!destPath) {
        this.logger.error(
          'Push target escapes the app data root — dropping',
          new Error('push target containment violation'),
          {
            deploymentId,
            app: deployment.app,
            targetId: target.id,
            path: target.path,
          },
        );
        continue;
      }
      targets.push({
        id: target.id,
        label: target.label,
        ...(target.description ? { description: target.description } : {}),
        destPath,
        // Echo the defaults applied so the CLI never has to know them.
        mode: target.mode ?? 'additive',
        quiesce: target.quiesce ?? 'none',
        hasPostHook: !!target.postHook,
      });
    }
    return { targets };
  }

  /**
   * Run a push target's postHook in the app's own containers (#409) — the same
   * `docker compose exec` mechanism as the #121 backup hooks. The command is
   * read from the server-side manifest, so this endpoint is not an
   * arbitrary-exec surface: the CLI names a target, not a command.
   *
   * Failure is reported, not thrown: the bytes are already on disk, so the
   * operator needs to know the reindex/reconnect didn't happen — there is
   * nothing to roll back.
   */
  protected override async executePushHook(
    deploymentId: string,
    targetId: string,
  ): Promise<PostDeploymentPushHookResponse> {
    const deployment = this.requireDeployment(deploymentId);
    const hook = (await this.readActiveManifest(deployment))?.push?.find((t) => t.id === targetId)?.postHook;
    if (!hook) return { ok: true };

    const dir = this.runtimeDir(deploymentId);
    const projectName = this.projectName(deploymentId);
    // A hook may target a profiled service (#162); carry the active profiles so
    // Compose can resolve it.
    const profiles = await this.composeProfiles(deploymentId);

    this.logger.info('Running push postHook', { deploymentId, targetId, service: hook.service });
    const res = await this.dockerService.composeExec(dir, projectName, hook.service, hook.command, { profiles });
    if (!res.success) {
      this.logger.warn('push postHook failed', { deploymentId, targetId, output: res.output });
    }
    return { ok: res.success, ...(res.output ? { output: res.output } : {}) };
  }

  /** Snapshot metadata for a deployment, newest first. */
  private async listSnapshots(deploymentId: string): Promise<SnapshotMeta[]> {
    let ids: string[];
    try {
      ids = await this.storageService.listDir(this.snapshotsDir(deploymentId));
    } catch {
      return [];
    }
    const metas: SnapshotMeta[] = [];
    for (const id of ids) {
      try {
        const raw = await this.storageService.readFileAsString(`${this.snapshotsDir(deploymentId)}/${id}/meta.json`);
        metas.push(JSON.parse(raw) as SnapshotMeta);
      } catch {
        // Skip an incomplete/half-written snapshot dir.
      }
    }
    return metas.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  /** Drop the oldest snapshots beyond the retention bound. */
  private async pruneSnapshots(deploymentId: string): Promise<void> {
    const snapshots = await this.listSnapshots(deploymentId);
    for (const m of snapshots.slice(SNAPSHOT_RETENTION)) {
      await this.storageService.deleteDir(`${this.snapshotsDir(deploymentId)}/${m.snapshotId}`, true);
    }
    // Snapshots taken before spec 014 were written at the process umask
    // (0755 dirs, 0644 archives): tighten the survivors. Best effort — a
    // failure here must not fail the upgrade that triggered the prune.
    for (const m of snapshots.slice(0, SNAPSHOT_RETENTION)) {
      const dir = this.storageService.resolveHolaPath('deployments', deploymentId, 'snapshots', m.snapshotId);
      await chmod(dir, 0o700).catch(() => undefined);
      await chmod(`${dir}/data.tar.gz`, 0o600).catch(() => undefined);
    }
    await chmod(this.storageService.resolveHolaPath('deployments', deploymentId, 'snapshots'), 0o700).catch(
      () => undefined,
    );
  }

  /**
   * Restore the most recent snapshot taken when `targetReleaseId` was active,
   * replacing the app-data dir. Callers MUST stop the app's containers first
   * (the data dir is wiped and replaced) — the rollback branch proves that
   * before calling.
   *
   * **A missing snapshot is a refusal, not a warning** (F09, #524). This used
   * to log and return false, and the job then reported `completed`: an operator
   * who asked for a data-aware rollback got a containers-only one, was told it
   * succeeded, and was left believing their data had been rolled back. The old
   * image then booted against the newer release's forward-migrated data —
   * precisely the outcome data-aware rollback exists to prevent. There is no
   * safe silent fallback here: restoring nothing is not a lesser form of
   * restoring, it is a different operation the operator did not ask for. They
   * can still run a plain rollback, which is that operation, named.
   *
   * A snapshot recorded as `empty` is a different fact and is honoured: the
   * outgoing release genuinely held no app data, so there is nothing to put
   * back and nothing to wipe.
   */
  private async restoreAppDataSnapshot(
    deploymentId: string,
    targetReleaseId: string,
    log: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<boolean> {
    const snap = (await this.listSnapshots(deploymentId)).find((m) => m.fromReleaseId === targetReleaseId);
    if (!snap) {
      throw new Error(
        `No pre-upgrade snapshot exists for release ${targetReleaseId}, so its app data cannot be restored. ` +
          `Nothing was changed. Roll back without data restore to move the containers only.`,
      );
    }
    if (snap.empty) {
      await log(
        'info',
        `Pre-upgrade snapshot ${snap.snapshotId} recorded no app data for this release — nothing to restore.`,
      );
      return false;
    }
    const tarPath = this.storageService.resolveHolaPath(
      'deployments',
      deploymentId,
      'snapshots',
      snap.snapshotId,
      'data.tar.gz',
    );
    await log('info', `Restoring app data from pre-upgrade snapshot ${snap.snapshotId}…`);
    await restoreTarGzInto(tarPath, this.appRootFor(deploymentId), this.restoreStagingDir());
    return true;
  }

  /**
   * Annotate deployment responses with catalog update availability (#284): for
   * each distinct app, look up the newest catalog version and compare it to the
   * installed `version`. Cheap (the catalog version list is served from the
   * in-memory cache, no bundle pull). Fail-safe — any catalog error leaves the
   * fields unset rather than failing the list/detail request.
   *
   * Also derives `versionChannel` (spec 005): the catalog channel of the
   * version the deployment is currently RUNNING, distinct from `channel` (the
   * followed track). Both facts come off the same per-app version list, so the
   * memo below (R3) is keyed per `${source}::${app}` — not also by channel —
   * and holds the FULL entries array rather than just the newest eligible one;
   * `newestEligibleVersion` (unchanged) and the running-version lookup are then
   * both derived from it per item.
   */
  /**
   * Records written before spec 005 carry no `multiInstance` flag, yet the
   * catalog card offers "+ Another" only for copies that report it — so a
   * genuinely multi-instance app installed earlier would silently lose the
   * affordance. Derive it once, on read, from the active release manifest (the
   * same source `createFromDraft` copies it from) and persist the answer so the
   * disk read happens at most once per record. An unreadable manifest leaves the
   * field absent (single-instance, the spec's documented reading) and is retried
   * on the next read. Bounded by page size: this runs on the projected items.
   */
  private async backfillMultiInstance(items: Array<{ id?: string; multiInstance?: boolean }>): Promise<void> {
    for (const item of items) {
      if (item.multiInstance !== undefined || !item.id) continue;
      const deployment = this.deployments.get(item.id);
      if (!deployment || deployment.multiInstance !== undefined) continue;
      const manifest = await this.readActiveManifest(deployment).catch(() => undefined);
      if (!manifest) continue;
      deployment.multiInstance = manifest.multiInstance === true;
      if (deployment.multiInstance) item.multiInstance = true;
      await this.persistDeployment(deployment).catch((err) => {
        this.logger.warn('Failed to persist multiInstance backfill', {
          deploymentId: deployment.id,
          error: String(err),
        });
      });
    }
  }

  protected override async enrichUpdateInfo(
    items: Array<{
      id?: string;
      app: string;
      version?: string;
      latestVersion?: string;
      updateAvailable?: boolean;
      channel?: string;
      latestVersionChannel?: string;
      versionChannel?: string;
      multiInstance?: boolean;
      updateFixNotice?: SupersessionAssessment;
    }>,
  ): Promise<void> {
    await this.backfillMultiInstance(items);
    if (!this.catalogService || items.length === 0) return;
    // The source an item was installed from (default `hola`), so update detection
    // queries the right catalog. Keyed per (source, app) — two sources could
    // publish the same appId. `(ref)` installs have no index to check → skipped.
    const sourceOf = (item: { id?: string; app: string }) =>
      (item.id ? this.deployments.get(item.id)?.metadata?.source : undefined) ?? 'hola';
    const entriesByKey = new Map<string, CatalogAppVersion[] | undefined>();
    for (const item of items) {
      const source = sourceOf(item);
      const key = `${source}::${item.app}`;
      if (entriesByKey.has(key)) continue;
      if (source === '(ref)') {
        entriesByKey.set(key, undefined);
        continue;
      }
      try {
        const { items: versions } = await this.catalogService.getVersions(item.app, source);
        entriesByKey.set(key, versions);
      } catch {
        entriesByKey.set(key, undefined); // app not in catalog / catalog down — skip
      }
    }
    for (const item of items) {
      const source = sourceOf(item);
      // `channel` is already set on every item by toListItem/toDetailResponse
      // before this runs (defaults to `stable` for a pre-feature record).
      const channel = item.channel ?? STABLE_CHANNEL;
      item.channel = channel;
      const entries = entriesByKey.get(`${source}::${item.app}`);
      if (!entries) continue;

      // Catalog channel of the version this deployment is currently RUNNING
      // (spec 005); absent when that version isn't in the list.
      const running = item.version ? entries.find((v) => v.version === item.version) : undefined;
      if (running) item.versionChannel = running.channel ?? STABLE_CHANNEL;

      // Newest version ELIGIBLE on this deployment's channel (own channel or
      // `stable` — #428), by version precedence, never by list position.
      // A version this host cannot run (spec 015: floor above the running
      // Hola) is never offered as an update.
      const newest = newestEligibleVersion(
        entries.filter((v) => v.compatible !== false),
        channel,
      );
      if (!newest) continue;
      item.latestVersion = newest.version;
      item.latestVersionChannel = newest.channel ?? STABLE_CHANNEL;
      // Only flag an update when the installed version is a concrete, comparable
      // one. A deployment pinned to the literal "latest" has no known concrete
      // version to compare against — treating it as 0.0.0 would mark *every*
      // latest-install as out-of-date — so report "no update available" instead.
      const installed = item.version;
      item.updateAvailable = !!installed && installed !== 'latest' && isNewerVersion(newest.version, installed);
      // Rule 3 (spec 024): the last update check's notice, only while it is still
      // about the installed version and the update now on offer.
      const stored = item.id ? this.deployments.get(item.id)?.updateFixCheck : undefined;
      if (
        stored &&
        item.updateAvailable &&
        stored.installedVersion === installed &&
        stored.latestVersion === newest.version
      ) {
        // The stored `kev.stale` was judged when the check ran; judge it now.
        item.updateFixNotice = withCurrentKevStaleness(stored.assessment);
      }
    }
  }

  protected override supersessionCatalog(): Pick<CatalogService, 'getVersions' | 'getVersionDetail'> | undefined {
    return this.catalogService;
  }

  /**
   * Rule 3 (spec 024): does the update fix a waived finding of the installed
   * release? Compared from the installed release's verified official summary and
   * the target's, both already in hand. Stored with both versions so the list
   * and detail can show it while they still match; nothing is updated.
   */
  private async recordUpdateFixCheck(
    detail: GetDeploymentResponse,
    target: { summary?: ScanSummaryView; unavailable?: string } | undefined,
  ): Promise<SupersessionAssessment | undefined> {
    const deployment = this.deployments.get(detail.id);
    if (!deployment) return undefined;
    let assessment: SupersessionAssessment | undefined;
    const current = deployment.currentReleaseId ? this.releases.get(deployment.currentReleaseId) : undefined;
    const installedSummary = officialVerifiedSummary(current?.supplyChain);
    if (target && detail.version && detail.latestVersion && installedSummary) {
      const fixed = {
        version: detail.latestVersion,
        channel: detail.latestVersionChannel ?? STABLE_CHANNEL,
      };
      assessment = assessSupersession({
        version: detail.version,
        summary: installedSummary,
        fixed: target.summary
          ? { ...fixed, summary: target.summary }
          : { ...fixed, unavailable: target.unavailable ?? 'its scan summary could not be verified' },
      });
    }
    const next =
      assessment && detail.version && detail.latestVersion
        ? { installedVersion: detail.version, latestVersion: detail.latestVersion, assessment }
        : undefined;
    const prev = deployment.updateFixCheck;
    const changed =
      (prev === undefined) !== (next === undefined) ||
      (prev &&
        next &&
        (prev.installedVersion !== next.installedVersion ||
          prev.latestVersion !== next.latestVersion ||
          prev.assessment.status !== next.assessment.status ||
          JSON.stringify(prev.assessment.findings) !== JSON.stringify(next.assessment.findings) ||
          prev.assessment.kev?.catalogVersion !== next.assessment.kev?.catalogVersion ||
          prev.assessment.kev?.dateReleased !== next.assessment.kev?.dateReleased));
    if (changed) {
      if (next) deployment.updateFixCheck = next;
      else delete deployment.updateFixCheck;
      this.deployments.set(deployment.id, deployment);
      // Quiet: a GET wrote this, and the event would make an open detail page
      // refetch this same update check (another bundle pull) — a loop whenever
      // the result flips, e.g. a registry that rate-limits every other pull.
      await this.persistDeployment(deployment, { quiet: true });
    }
    return assessment;
  }

  /**
   * Add the on-demand richness (#299) the cheap list signal can't afford: when an
   * update is available, pull the *target* version's bundle for its `upgrade`
   * metadata (breaking / pre-upgrade backup / notes) and compute a
   * `checkUpgradePath` verdict (safe one-shot vs. floor/waypoint required). One
   * deployment, one bundle pull — fine for a detail-page call, unlike the list.
   * Fail-safe: any catalog/bundle error falls back to the cheap signal so the
   * detail page still renders a plain "update available".
   */
  protected override async buildUpdateCheck(detail: GetDeploymentResponse): Promise<GetDeploymentUpdateCheckResponse> {
    const base: GetDeploymentUpdateCheckResponse = {
      installedVersion: detail.version,
      latestVersion: detail.latestVersion,
      updateAvailable: !!detail.updateAvailable,
      channel: detail.channel,
      latestVersionChannel: detail.latestVersionChannel,
      versionChannel: detail.versionChannel,
    };
    if (!this.catalogService || !detail.updateAvailable || !detail.latestVersion) {
      await this.recordUpdateFixCheck(detail, undefined);
      return base;
    }
    let source = 'hola';
    try {
      source = await this.getDeploymentSource(detail.id);
      // Pass the deployment's channel (#428) — `latestVersion` may be an
      // rc-channel version for an rc deployment, and getVersionDetail's default
      // channel is `stable`; without this a pinned rc target would spuriously
      // 400 VERSION_NOT_ON_CHANNEL instead of returning its upgrade metadata.
      const target = await this.catalogService.getVersionDetail(
        detail.app,
        detail.latestVersion,
        source,
        detail.channel,
      );
      const upgrade = target.upgrade;
      const fixSummary = officialVerifiedSummary(target.bundleSupplyChain);
      const fixesWaivedFindings =
        source === 'hola'
          ? await this.recordUpdateFixCheck(
              detail,
              fixSummary ? { summary: fixSummary } : { unavailable: whyNoSummary(target.bundleSupplyChain) },
            )
          : undefined;
      return {
        ...base,
        ...(fixesWaivedFindings ? { fixesWaivedFindings } : {}),
        path: checkUpgradePath(detail.version, detail.latestVersion, upgrade),
        ...(upgrade?.breaking !== undefined ? { breaking: upgrade.breaking } : {}),
        ...(upgrade?.preUpgradeBackup !== undefined ? { preUpgradeBackup: upgrade.preUpgradeBackup } : {}),
        ...(upgrade?.upgradeNotesUrl !== undefined ? { upgradeNotesUrl: upgrade.upgradeNotesUrl } : {}),
      };
    } catch (err) {
      // Bundle unreachable / app gone from catalog — keep the cheap signal.
      this.logger.warn('Update-check richness unavailable; returning cheap signal', {
        deploymentId: detail.id,
        error: err instanceof Error ? err.message : String(err),
      });
      // Rule 3: say the fix status could not be checked (never "no fix").
      const fixesWaivedFindings =
        source === 'hola'
          ? await this.recordUpdateFixCheck(detail, {
              unavailable: `it could not be retrieved (${err instanceof Error ? err.message : String(err)})`.slice(
                0,
                500,
              ),
            }).catch(() => undefined)
          : undefined;
      return fixesWaivedFindings ? { ...base, fixesWaivedFindings } : base;
    }
  }

  /**
   * Real (#428): the default target (the channel-filtered `latestVersion` the
   * detail already carries) is unchanged; an EXPLICIT `requested` version is
   * additionally validated for channel eligibility, so an operator can't be
   * upgraded onto a version their deployment's channel doesn't cover by a
   * typo'd `--app-version`. Looks the version up in the catalog to learn its
   * channel; an unknown version, or a catalog/lookup failure, passes through
   * unchanged — the draft-creation path the promote route runs next is what
   * reports `VERSION_NOT_FOUND`/bundle errors, this is only a channel pre-check.
   *
   * One deployment read and at most one catalog version-list fetch (#432): a
   * caller-supplied `options.detail` replaces the read, its `latestVersion`
   * (resolved by `enrichUpdateInfo` with the same `newestEligibleVersion` rule
   * over this deployment's channel) IS the default target, and the single
   * `getVersions` call happens only for the explicit-version eligibility check.
   */
  override async resolveUpgradeTarget(
    deploymentId: string,
    requested?: string,
    options?: ResolveUpgradeTargetOptions,
  ): Promise<{ version?: string; channel: string }> {
    const detail = options?.detail ?? (await this.getDeployment(deploymentId));
    const channel = detail.channel ?? STABLE_CHANNEL;
    if (requested === undefined || !this.catalogService) {
      return { version: requested ?? detail.latestVersion, channel };
    }
    try {
      const source = await this.getDeploymentSource(deploymentId);
      const { items: versions } = await this.catalogService.getVersions(detail.app, source);
      const entry = versions.find((v) => v.version === requested);
      const entryChannel = entry?.channel ?? STABLE_CHANNEL;
      if (entry && !isEligibleOnChannel(entryChannel, channel)) {
        const err = new ValidationError(
          `Version ${requested} is on channel '${entryChannel}'; deployment ${deploymentId} follows '${channel}'. ` +
            `Change the deployment's channel first (dashboard → Channel, or PATCH /api/deployments/${deploymentId} {"channel":"${entryChannel}"}), then upgrade.`,
        );
        err.code = 'VERSION_NOT_ON_CHANNEL';
        throw err;
      }
    } catch (err) {
      if (err instanceof ValidationError) throw err;
      // getVersions failed (catalog down, app not found, …) — not this
      // method's concern; let the caller's next step report the real problem.
    }
    return { version: requested, channel };
  }

  /**
   * Publish the app registry feed (ADR 0002): build the canonical list of
   * installed apps and write `registry.json` into the data root of every
   * deployment that declares `consumes: app-registry`, and into its
   * `app-registry/` sub-directory (the one a bundle mounts). Rendering into
   * each app's own config format is a bundle bolt-on, not the server's
   * concern. Never throws — a feed failure must not fail a deploy.
   */
  private async reconcileAppRegistry(): Promise<void> {
    try {
      const apps: RegistryApp[] = Array.from(this.deployments.values()).map((d) => ({
        id: d.id,
        app: d.app,
        name: d.name,
        url: publishedUrl(d),
        icon: d.icon,
        status: d.status,
      }));
      const content = buildRegistry(apps);

      for (const d of this.deployments.values()) {
        // Per-deployment guard: readActiveConsumes now throws on a corrupt
        // manifest, and this loop spans EVERY deployment — without this, one bad
        // manifest would stop the registry feed being written for all the others.
        // Skipping the unreadable one is the right blast radius here; the deploy
        // paths that actually act on a manifest still fail hard.
        let consumes: string[];
        try {
          consumes = await this.readActiveConsumes(d);
        } catch (error) {
          this.logger.warn('Skipping deployment in app-registry feed; its manifest is unreadable', {
            deploymentId: d.id,
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
        if (!consumes.includes(APP_REGISTRY_CAPABILITY)) continue;
        try {
          const root = this.appRootFor(d.id);
          await this.storageService.ensureDir(root);
          await this.storageService.writeFile(`${root}/${REGISTRY_FILENAME}`, content);
          // The copy a bundle mounts on its own, without the rest of the root.
          await this.storageService.ensureDir(`${root}/${REGISTRY_DIR}`);
          await this.storageService.writeFile(`${root}/${REGISTRY_DIR}/${REGISTRY_FILENAME}`, content);
        } catch (error) {
          this.logger.warn('Failed to write app registry feed', {
            deploymentId: d.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      this.logger.warn('App registry reconcile failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Bring-up records for the release a lifecycle job is about to start, and
   * the job's own confirmation once it has (hola#658, #478 item 3). Keyed by
   * deployment; only a successful attempt-phase write leaves an entry, so a
   * fault that already warned once is not reported again on confirmation.
   */
  private readonly pendingIdentityConfirm = new Map<
    string,
    { appRoot: string; host: string; releaseId: string | null }
  >();

  /**
   * Write this feature's two platform-authored JSON records for an install
   * (spec 006). They land in two DIFFERENT places, and the split is load-bearing:
   *
   *   <appRoot>/.hola/instance.json                  — install identity, `0644`
   *   <appsBindRoot>/.hola/<id>/env.json             — resolved app env, `0600`
   *
   * The identity record carries no secret and sits in the app's own data root,
   * a third precedent alongside the app-registry feed above and
   * `writeOidcCredentialsFile` below. The environment record carries secrets
   * and sits OUTSIDE every app's `${HOLA_APP_DATA}` mount — see the FR-014
   * justification at its write site below.
   *
   * Follows the app-registry feed's warn-and-continue behaviour, NOT
   * `writeOidcCredentialsFile`'s throw: these records are bookkeeping, not a
   * functional dependency of the app booting (research R8). An unattributed
   * data root is a worse backup, not a broken install, so a write failure
   * here must never fail a deploy that would otherwise succeed (spec
   * FR-016).
   *
   * The ENTIRE body below — including the manifest read — is inside the one
   * try/catch. `readActiveManifest` → `readReleaseManifest` THROWS a
   * `ServiceError` on a missing-but-corrupt manifest (not on a genuinely
   * absent one, which resolves to `undefined`). A catch that wrapped only the
   * two writes would still let a corrupt manifest propagate out of this
   * method and fail the deploy — exactly what FR-016 forbids, arriving by the
   * least obvious route.
   *
   * ATTEMPT phase (hola#658). Called from `materializeCompose`, i.e. BEFORE
   * `composePull`/`composeUp`. Until hola#658 this wrote the full record for
   * the release being materialized, so a deploy that then failed at pull left
   * the record describing a release that never came up while the previous
   * containers kept running — and a capture taken in that window was
   * misattributed. Now the release-describing fields keep naming the release
   * `compose up` last CONFIRMED (`startedAt`), and the release being brought
   * up is named beside them in `attempt`. With no confirmed record for this
   * install (first install, a restored tree carrying the SOURCE's record, or a
   * record written before hola#658) there is nothing running to describe, so
   * the fields describe the attempted release with `startedAt: null`.
   *
   * The environment record is NOT written here: it would otherwise describe
   * the attempted release's env while the previous release's containers run.
   * `confirmInstanceMarkers` writes it.
   */
  private async writeInstanceMarkers(
    deployment: EnhancedDeploymentDetail,
    appRoot: string,
    host: string,
  ): Promise<void> {
    this.pendingIdentityConfirm.delete(deployment.id);
    try {
      const manifest = await this.readActiveManifest(deployment);
      const facts = this.identityFacts(deployment, host, manifest);
      const now = new Date().toISOString();
      const prior = await this.readIdentityRecord(appRoot);
      const confirmed =
        prior && prior.deploymentId === deployment.id && typeof prior.startedAt === 'string'
          ? (prior as InstallIdentityRecord)
          : undefined;
      let identity: InstallIdentityRecord;
      if (confirmed && confirmed.releaseId === facts.releaseId) {
        // The confirmed release is the one being brought up (a restart, or a
        // reverted promote re-rendering what still runs): nothing DIFFERENT is
        // being attempted, so any stale attempt is dropped.
        identity = { ...confirmed, schema: INSTANCE_RECORD_SCHEMA, writtenBy: getHolaVersion(), writtenAt: now };
        delete identity.attempt;
      } else {
        const attempt: InstallIdentityAttempt = {
          releaseId: facts.releaseId,
          appVersion: facts.appVersion,
          channel: facts.channel,
          source: facts.source,
          attemptedAt: now,
        };
        identity = confirmed
          ? { ...confirmed, schema: INSTANCE_RECORD_SCHEMA, writtenBy: getHolaVersion(), writtenAt: now, attempt }
          : {
              schema: INSTANCE_RECORD_SCHEMA,
              writtenBy: getHolaVersion(),
              writtenAt: now,
              ...facts,
              startedAt: null,
              attempt,
            };
      }
      // The app's containers can write inside its data root: never follow a
      // link there (`writeFileInside` refuses a linked `.hola` directory).
      await this.storageService.writeFileInside(
        appRoot,
        `${INSTALL_MARKERS_DIR}/${INSTANCE_RECORD_FILE}`,
        JSON.stringify(identity, null, 2),
        0o644,
      );
      this.pendingIdentityConfirm.set(deployment.id, { appRoot, host, releaseId: facts.releaseId });
    } catch (error) {
      this.logger.warn('Failed to write install identity/environment records', {
        deploymentId: deployment.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * CONFIRM phase (hola#658): called by `runLifecycleJob` once `compose up`
   * succeeded. Writes the identity record for the release now running
   * (`startedAt` set, no `attempt`) and the environment record. Skipped when
   * this job's attempt-phase write did not happen or targeted another release
   * — the failure was already reported, and confirming a release the record
   * never named would be a guess. Never throws (FR-016).
   */
  private async confirmInstanceMarkers(deployment: EnhancedDeploymentDetail): Promise<void> {
    const pending = this.pendingIdentityConfirm.get(deployment.id);
    this.pendingIdentityConfirm.delete(deployment.id);
    if (!pending || pending.releaseId !== (this.actingReleaseId(deployment) ?? null)) return;
    try {
      const manifest = await this.readActiveManifest(deployment);
      const now = new Date().toISOString();
      const identity: InstallIdentityRecord = {
        schema: INSTANCE_RECORD_SCHEMA,
        writtenBy: getHolaVersion(),
        writtenAt: now,
        ...this.identityFacts(deployment, pending.host, manifest),
        startedAt: now,
      };
      await this.storageService.writeFileInside(
        pending.appRoot,
        `${INSTALL_MARKERS_DIR}/${INSTANCE_RECORD_FILE}`,
        JSON.stringify(identity, null, 2),
        0o644,
      );

      // ---- Install environment record (spec 006, US2; FR-011..FR-014) ---
      //
      // WRITTEN OUTSIDE THE APP'S OWN MOUNT, AND THAT IS THE POINT.
      // `<appsBindRoot>/.hola/<id>/env.json`, a SIBLING of the app data root,
      // never a child of it (#478 item 1). FR-014 requires the justification
      // for placing resolved configuration values at rest on disk to live in
      // the code, in full, so a future reader doesn't have to re-litigate it
      // (research R9 is the source material):
      //
      // (a) The app's own containers already hold every one of these values
      //     as environment variables — this record adds no NEW place these
      //     values live, only a second one.
      // (b) The ONLY reader this placement exposes it to is a consented
      //     `apps-data` grant holder. `injectReadonlyMount`
      //     (`compose-mounts.ts` ~:152-168, called from the two `apps-data`
      //     grant sites in `materializeCompose` above) identity-mounts the
      //     ENTIRE apps bind root read-only into every service of a
      //     grant-holding deployment, so this sibling directory is inside
      //     what that provider already captures. And the grant's consent
      //     text the operator agreed to at install already says it reads "a
      //     read-only view of all app data — including database files and
      //     any secrets apps keep on disk"
      //     (`@hola/shared/src/contracts.ts` ~:160-169).
      // (c) Writing it one level UP is what makes (b) true rather than
      //     merely argued. `${HOLA_APP_DATA}` resolves to the app data root
      //     and is bind-mounted into the app's own containers, overwhelmingly
      //     as `/data`. A record inside it is readable by the APP — and for
      //     an app that serves, syncs or browses its own data directory (a
      //     file manager, a sync tool, a media server with a file browser),
      //     by that app's END USERS, who are not the host operator. `0600`
      //     is no defence there: many images run as root. The original
      //     FR-014 argument reasoned only about the consented provider; this
      //     placement is what makes that the whole of the exposure.
      // (d) It also keeps secrets out of the pre-upgrade snapshot tarball.
      //     `capturePreUpgradeSnapshot` tars the app data root into
      //     `data.tar.gz` under the process umask (world-readable `0644`),
      //     retained to the retention bound. With the record outside that
      //     root, no snapshot archive carries it (#478 item 2).
      // (e) The gain is decisive: without this record a per-app capture is
      //     NOT self-sufficient. Generated secrets otherwise live only under
      //     the platform's own data volume
      //     (the `deployments/<id>/runtime/.env` write in `materializeCompose`),
      //     entirely outside the `apps-data` grant — restoring the app's data
      //     alone would require the operator to have separately preserved the
      //     `hola-data` volume, a manual `tar` documented at
      //     `docs/OPERATIONS.md` ~:290-297 that nobody runs. Without it, a
      //     restored app starts cleanly with a freshly generated key (e.g. an
      //     encryption key) and silently cannot decrypt a single stored
      //     credential — no error names the cause. A restore therefore needs
      //     a capture of the APPS ROOT, not of one app's folder alone
      //     (spec SC-003) — still one read-only grant, still no platform
      //     volume.
      // (f) `0600` on the file and `0700` on its directory are about ordinary
      //     and unprivileged LOCAL readers — a support engineer browsing the
      //     host, any non-root process — NOT about the provider, which reads
      //     it by design regardless of mode.
      //
      // `appEnvOf` returns the install's OWN resolved app env only (manifest
      // `defaultEnv` + operator input); provisioned auth env (OIDC client
      // id/secret, issuer, redirect URI) is a separate source merged by the
      // caller in `materializeCompose` (`envToInject`) and is deliberately
      // excluded here, because those values are re-provisioned against the
      // identity provider on any future install and capturing them would
      // only widen the record for nothing.
      //
      // Flattened from the manifest ALREADY READ above rather than via
      // `readActiveAppEnv`, which would re-read and re-parse the same file.
      //
      // Written AFTER the identity record so that a failure confined to this
      // half still leaves the identity record refreshed — data-model.md
      // invariant 5 already requires a reader to tolerate one present and the
      // other absent.
      const envDir = this.envRecordDirFor(deployment.id);
      // The reserved root is created `0700` in its own right: `ensureDir`'s
      // recursive `mkdir` would otherwise create the PARENT under the umask
      // and only mode the leaf, leaving `<appsBindRoot>/.hola/` traversable
      // and every install's existence enumerable.
      await this.storageService.ensureDir(`${this.appsBindRoot()}/${INSTALL_ENV_ROOT_DIR}`, INSTALL_ENV_DIR_MODE);
      await this.storageService.ensureDir(envDir, INSTALL_ENV_DIR_MODE);
      const env = appEnvOf(manifest);
      const operatorSet = (manifest?.appEnv ?? []).filter((e) => e.operatorSet === true).map((e) => e.key);
      const envRecord: InstallEnvRecord = {
        schema: ENV_RECORD_SCHEMA,
        writtenAt: new Date().toISOString(),
        deploymentId: deployment.id,
        env,
        ...(operatorSet.length > 0 ? { operatorSet } : {}),
      };
      await this.storageService.writeFile(`${envDir}/${ENV_RECORD_FILE}`, JSON.stringify(envRecord, null, 2), 0o600);
    } catch (error) {
      this.logger.warn('Failed to write install identity/environment records', {
        deploymentId: deployment.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** The install-describing fields of the identity record for the ACTIVE release. Pure. */
  private identityFacts(
    deployment: EnhancedDeploymentDetail,
    host: string,
    manifest: FinalizedManifest | undefined,
  ): Omit<InstallIdentityRecord, 'schema' | 'writtenBy' | 'writtenAt' | 'startedAt' | 'attempt'> {
    // ---- Install identity record (spec 006, US1; FR-001..FR-010) ------
    //
    // Field resolution order (research R4): the manifest is the frozen
    // description of the release actually being materialized and wins for
    // release facts (version/channel/source); the deployment record is the
    // mutable description of the install and is the fallback. `source`
    // lives on `deployment.metadata.source`, NOT top-level
    // (`@hola/shared/index.ts` ~:2016-2075) — an easy and silent field to
    // get wrong.
    // `backupParticipations` normalises both the legacy singular
    // `{ preHook?, postHook? }` block (one participation named `default`)
    // and the plural array (spec 004) to the same shape, so this record's
    // shape is identical for old and new manifests (research R6). Keyed by
    // the versioned contract ref, never a bare id, so a future reader knows
    // which contract version an id belongs to (spec FR-004).
    //
    // Gated on the RESULT being non-empty, not on `manifest.backup` merely
    // being present: the data-model invariant is that the key is absent
    // rather than present-with-an-empty-array, and a block can be present
    // yet yield nothing — `backup: []`, `backup: {}` (no hooks),
    // `backup: null` (JSON has no `undefined`, and the manifest is read via
    // `JSON.parse ... as FinalizedManifest` with no runtime validation), or
    // a plural array whose every entry is dropped for a missing id or
    // missing hooks. `backupParticipations` takes `unknown` and answers `[]`
    // for all of them, so the result is also the null-safe gate.
    const participations: Record<string, string[]> = {};
    const backupParticipationIds = backupParticipations(manifest?.backup).map((p) => p.id);
    if (backupParticipationIds.length > 0) {
      participations[BACKUP_CONTRACT_REF] = backupParticipationIds;
    }
    return {
      deploymentId: deployment.id,
      // Sequence 5 (restore-on-install, spec 007) has now shipped and forced
      // a `lineageId` onto the deployment record (`createFromDraft`, R4):
      // the candidate's lineage on a restore, else the deployment's own id.
      // The `??` fallback is what made this a zero-migration change — a
      // record persisted before spec 007 reads `lineageId` as `undefined`
      // and yields exactly the value this expression always wrote. The
      // platform remains its sole writer: no settable field, request
      // parameter, manifest field, or operator input.
      lineageId: deployment.lineageId ?? deployment.id,
      app: deployment.app,
      appVersion: manifest?.version ?? deployment.version ?? null,
      // `channel` INVERTS the manifest-wins order the two fields either side
      // of it use, and deliberately so: it is the only one of the three that
      // is mutable without minting a new manifest. `manifest.channel` is a
      // draft-time SEED ("the channel this version was resolved against", so
      // `createFromDraft` knows which channel the deployment should follow —
      // `draft.ts`), whereas the FOLLOWED TRACK this record is defined to
      // carry is `deployment.channel`. Spec 005's Join/Leave is a
      // metadata-only `PATCH { channel }` (`updateDeployment`) that
      // writes `deployment.channel` and creates no release — so reading the
      // manifest first would report the channel the install was created on
      // for every deploy after a Join, until some unrelated promote happened
      // to mint a fresh manifest. The manifest stays the fallback for
      // pre-#428 deployment records that carry no `channel` at all.
      channel: deployment.channel ?? manifest?.channel ?? null,
      source: manifest?.source ?? deployment.metadata.source ?? null,
      name: deployment.name,
      subdomain: deployment.subdomain ?? null,
      host,
      accepts: manifest?.accepts ?? [],
      participations,
      releaseId: this.actingReleaseId(deployment) ?? null,
      provides: manifest?.provides ?? [],
      grants: this.identityGrants(deployment, manifest),
    };
  }

  /**
   * The grants the install holds for its ACTIVE release (hola#658 item 2), read
   * from the deployment record the way materialisation and the detail view read
   * them — no backfill and no warning here: `materializeCompose` already ran
   * both for this release. Pure.
   */
  private identityGrants(
    deployment: EnhancedDeploymentDetail,
    manifest: FinalizedManifest | undefined,
  ): InstallIdentityGrants {
    const contracts = resolveGrantedContracts(manifest?.provides, deployment.grantedContracts);
    const legacyElevated =
      deployment.legacyElevated && deployment.legacyElevated.releaseId === this.actingReleaseId(deployment)
        ? deployment.legacyElevated.grants
        : [];
    return {
      contracts,
      privileges: resolveGrantKinds(contracts, deployment.grantedPrivileges, this.contractTable).kinds,
      elevated: (deployment.grantedElevated ?? []).map((g) => ({ type: g.type, service: g.service })),
      legacyPrivileges: (deployment.legacyGrantedPrivileges ?? []).filter(
        (kind) => kind === 'apps-data' && (manifest?.consumes ?? []).includes(APPS_DATA_CAPABILITY),
      ),
      legacyElevated: legacyElevated.map((g) => ({ type: g.type, service: g.service })),
    };
  }

  /** The identity record currently on disk, or `undefined` when absent or unreadable. */
  private async readIdentityRecord(appRoot: string): Promise<Partial<InstallIdentityRecord> | undefined> {
    const path = `${appRoot}/${INSTALL_MARKERS_DIR}/${INSTANCE_RECORD_FILE}`;
    try {
      if (!(await this.storageService.fileExists(path))) return undefined;
      const raw: unknown = JSON.parse(await this.storageService.readFileAsString(path));
      return raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Partial<InstallIdentityRecord>)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Preflight an app's declared auth requirement against the active auth backend,
   * BEFORE any deployment record/job is created. Mirrors the modes `provisionAuth`
   * will actually provision — the declared mode plus a forward-auth fallback when
   * `auth.fallback` requests one — and delegates the can-we-provision decision to
   * the provisioner, so an app needing a backend that isn't configured (e.g.
   * forward-auth under `HOLA_AUTH_MODE=none`) is rejected up front with the
   * backend's own clear, actionable error instead of tombstoning a deployment in
   * `error` state. No-op when the app declares no auth block.
   */
  protected override assertAuthProvisionable(auth: FinalizedManifest['auth'], appName: string): void {
    if (!auth) return;
    this.provisioner.assertCanProvisionAuthMode(auth.mode, appName);
    const wantsFallback = auth.fallback === 'forward-auth' && auth.mode !== 'forward-auth';
    if (wantsFallback) {
      this.provisioner.assertCanProvisionAuthMode('forward-auth', appName);
    }
  }

  /**
   * Provision auth artifacts (if the active release's manifest declares an
   * `auth` block) before the app starts. Returns the env to inject plus the raw
   * provisioned credentials + the auth config (for any post-deploy setup command),
   * or null when there's nothing to do. Idempotent: reuses any ref already persisted
   * on the deployment (keyed on deploymentId), so restart/rollback/start-after-stop
   * never create duplicate clients. Throws on provisioning failure so the lifecycle
   * job fails before any container starts.
   */
  private async provisionAuth(deployment: EnhancedDeploymentDetail): Promise<{
    env: Record<string, string>;
    credentials?: ProvisionCredentials;
    auth: NonNullable<FinalizedManifest['auth']>;
  } | null> {
    const auth = await this.readActiveAuth(deployment);
    // Nothing to do for `none` unless it's explicitly gated by a forward-auth fallback.
    if (!auth || !authNeedsProvisioning(auth)) return null;
    const wantsFallback = auth.fallback === 'forward-auth' && auth.mode !== 'forward-auth';

    // `protectedBypassPaths` gates on an app-declared secret (an ordinary
    // defaultEnv entry, `isSecret: true` + `generate`), not a platform-managed
    // one — resolve it once from the active appEnv and thread it through both
    // provision() calls below. Absent when the manifest declares no
    // protectedBypassPaths, so apps that don't use the feature never pay for
    // an appEnv read.
    const bypassAuthSecret = await this.resolveBypassAuthSecret(deployment, auth.forwardAuth);

    const rule = this.routingRuleFor(deployment);
    const result = await this.provisioner.provision({
      deploymentId: deployment.id,
      appName: deployment.app,
      mode: auth.mode,
      host: rule.host,
      existingRef: deployment.metadata.auth?.ref,
      oidc: auth.oidc,
      ldap: auth.ldap,
      forwardAuth: auth.forwardAuth,
      bypassAuthSecret,
    });

    // Defense-in-depth: also gate the app behind forward-auth when requested,
    // even though it has its own (OIDC) login. Provisions a second proxy provider.
    let middleware = result.middleware;
    let fallbackRef: ProvisionedAuthRef | undefined;
    if (wantsFallback) {
      const fa = await this.provisioner.provision({
        deploymentId: deployment.id,
        appName: deployment.app,
        mode: 'forward-auth',
        host: rule.host,
        existingRef: deployment.metadata.auth?.fallbackRef,
        forwardAuth: auth.forwardAuth,
        bypassAuthSecret,
      });
      middleware = fa.middleware;
      fallbackRef = fa.ref;
    }

    // The identity secret rides on the gate middleware so the renderer can set it
    // on the gated router — and only there (see HOLA_IDENTITY_SECRET_HEADER).
    // Only a forward-auth-mode app declares one: `forwardAuth` is parsed for that
    // mode alone, so a fallback gate never carries it.
    const identitySecret = await this.resolveIdentitySecret(deployment, auth.forwardAuth);
    if (middleware && identitySecret) middleware = { ...middleware, identitySecret };

    // Persist the provisioned refs so re-deploy reuses them and delete can tear them down.
    deployment.metadata.auth = { mode: auth.mode, ref: result.ref, middleware, fallbackRef };
    this.deployments.set(deployment.id, deployment);
    await this.persistDeployment(deployment);

    return { env: result.env, credentials: result.credentials, auth };
  }

  /**
   * Run an app's post-deploy OIDC setup command (e.g. `gitea admin auth add-oauth`)
   * inside its container, for apps that can't be configured by env alone. Idempotent
   * via the manifest's check/checkMatch guard, and retried with backoff because the
   * app may still be running first-boot migrations. Throws if it never succeeds, so a
   * deploy that can't complete its auth wiring is surfaced rather than silently broken.
   */
  private async runPostDeploySetup(
    deployment: EnhancedDeploymentDetail,
    provisioned: { credentials?: ProvisionCredentials; auth: NonNullable<FinalizedManifest['auth']> },
    projectName: string,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    const setup = provisioned.auth.oidc?.setup;
    const creds = provisioned.credentials;
    if (!setup || !creds) return;

    const service = setup.service ?? deployment.app;
    const dir = this.runtimeDir(deployment.id);
    const subs: Record<string, string> = {
      clientId: creds.clientId,
      clientSecret: creds.clientSecret,
      issuer: creds.issuer,
      redirectUri: creds.redirectUri,
      host: this.routingRuleFor(deployment).host,
    };
    const apply = (args: string[]) => args.map((a) => a.replace(/\{\{(\w+)\}\}/g, (_, k) => subs[k] ?? `{{${k}}}`));

    for (let attempt = 1; attempt <= this.authSetupMaxAttempts; attempt++) {
      if (attempt > 1) await new Promise((r) => setTimeout(r, this.authSetupIntervalMs));

      if (setup.check) {
        const chk = await this.dockerService.composeExec(dir, projectName, service, apply(setup.check), {
          user: setup.user,
          profiles: await this.composeProfiles(deployment.id),
        });
        if (!chk.success) {
          await logBoth('info', `Auth setup: app not ready yet (attempt ${attempt}/${this.authSetupMaxAttempts})`);
          continue; // app likely still starting; retry
        }
        if (setup.checkMatch && chk.output.includes(setup.checkMatch)) {
          await logBoth('info', 'Auth setup: already configured, skipping');
          return;
        }
      }

      const cmd = await this.dockerService.composeExec(dir, projectName, service, apply(setup.command), {
        user: setup.user,
        profiles: await this.composeProfiles(deployment.id),
      });
      if (cmd.success) {
        await logBoth('info', 'Auth setup: OIDC source configured');
        return;
      }
      await logBoth('warn', `Auth setup command failed (attempt ${attempt}/${this.authSetupMaxAttempts})`);
    }
    throw new Error('post-deploy auth setup did not succeed after retries');
  }

  /** Finish auth wiring after the container is up: run any setup command, then for
   *  forward-auth re-emit the route with its gate (the route was first activated at
   *  promote time, before provisioning produced the middleware). */
  private async completeAuthWiring(
    deployment: EnhancedDeploymentDetail,
    provisioned: { credentials?: ProvisionCredentials; auth: NonNullable<FinalizedManifest['auth']> },
    projectName: string,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    await this.runPostDeploySetup(deployment, provisioned, projectName, logBoth);
    // Re-emit the route with the gate whenever a forward-auth middleware was
    // provisioned — either `forward-auth` mode or a `fallback: forward-auth` on a
    // native-oidc/none app. routingRuleFor reads the persisted middleware.
    if (deployment.metadata.auth?.middleware) {
      await this.routingService.activateRoute(this.routingRuleFor(deployment));
      await logBoth('info', 'Auth: forward-auth gate applied to route');
    }
  }

  /**
   * Write the provisioned OIDC credentials as a GENERIC JSON file into an app's
   * data root BEFORE the stack starts (manifest `auth.oidc.credentialsFile`), for
   * apps that ingest OIDC only from a file read at boot (e.g. Immich — UI locked,
   * no OIDC env vars). The file holds `{ issuer, clientId, clientSecret,
   * redirectUri }`; a sidecar/init container in the app BUNDLE renders it into the
   * app's own config format (see Homepage's registry renderer + ADR 0002), so the
   * server never deals with per-app config formats. The path is relative to
   * `${HOLA_APP_DATA}` (the same per-install root compose mounts). No-op without a
   * credentialsFile directive or credentials. Written 0600 (holds the secret).
   */
  private async writeOidcCredentialsFile(
    deployment: EnhancedDeploymentDetail,
    provisioned: { credentials?: ProvisionCredentials; auth: NonNullable<FinalizedManifest['auth']> },
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    const cf = provisioned.auth.oidc?.credentialsFile;
    const creds = provisioned.credentials;
    if (!cf || !creds) return;

    const content = JSON.stringify(
      {
        issuer: creds.issuer,
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        redirectUri: creds.redirectUri,
      },
      null,
      2,
    );

    // Resolve under the app's data root; reject path traversal out of it.
    const rel = cf.path.replace(/^\/+/, '');
    if (rel.split('/').includes('..')) {
      throw new Error(`Invalid auth.oidc.credentialsFile path '${cf.path}' (must stay within the app data root)`);
    }
    // Written into the app's own data root, which its containers can write:
    // never through a symbolic link there.
    await this.storageService.writeFileInside(this.appRootFor(deployment.id), rel, content, 0o600);
    await logBoth('info', `Auth: wrote OIDC credentials file ${rel} for the bundle to render`);
  }

  /**
   * Restore-on-install (spec 007): the one-time restore sequence, run inside
   * the deploy job's `deploy / start / rollback` branch — after the
   * cancellation check, before `composeUp` brings up the rest of the app
   * (research R8). Ten steps, each independently justified in R8 /
   * data-model.md §8:
   *
   *  1. assert the target root holds no app data (FR-014) — and, if it does,
   *     say WHICH non-empty case it is (`classifyNonEmptyTarget`, #489)
   *  2. re-resolve the candidate — it may have changed since the draft (FR-013a)
   *  3. quiesce + capture the source (FR-015, R14)
   *     3a. persist `restoreStartedAt` — the last read-only moment (#489)
   *  4. extract into the target root (R7 — root-relative, no intermediate copy)
   *  5. assert the payload actually landed (FR-016, R9 — a post-condition, not a subtree search)
   *  6. apply `discard` paths (FR-017, R13)
   *  7. rewrite `.hola/instance.json` (FR-018, R11 — extraction destroyed it)
   *  8. write the OIDC credentials file (FR-019, R10 — after extraction, not before)
   *  9. start each hook's service with `--wait` (FR-020, R12)
   * 10. run each participation's restore hook, fail-closed (FR-021)
   *
   * The caller gates on `deployment.restoreFrom && !deployment.restoredAt &&
   * !deployment.previousReleaseId` — the two independent guards data-model.md
   * §8 requires: a restore applies to the deployment's FIRST deploy only
   * (`!previousReleaseId`, set by `promoteRelease` before this job ever
   * starts — a promote/rollback always has one), and exactly once
   * (`!restoredAt`). Either guard alone is enough in the happy path; both
   * together mean a retried job after a partial failure cannot re-quiesce a
   * live source. Sets `deployment.restoredAt` on success; throws
   * `ConflictError` (a `RESTORE_*` `details.code`) on any refusal, which fails
   * the whole install (FR-022) — there is no partial-success start.
   */
  private async performRestoreOnInstall(
    deployment: EnhancedDeploymentDetail,
    composeDir: string,
    projectName: string,
    registryAuth: PullCredentials[] | undefined,
    provisioned: { credentials?: ProvisionCredentials; auth: NonNullable<FinalizedManifest['auth']> } | null,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    const choice = deployment.restoreFrom!;
    const targetAppRoot = this.appRootFor(deployment.id);

    // Step 1 (FR-014, origin-agnostic already): the ignore-list is the same
    // rule candidate eligibility uses (research R5) — the `.hola` marker the
    // platform itself just wrote via `materializeCompose` must not count as
    // "already holds app data".
    //
    // The refusal is not one refusal (#489): `classifyNonEmptyTarget` splits it
    // into "something else put data here" (`RESTORE_TARGET_NOT_EMPTY`) and
    // "this install's own restore half-landed and failed" (`RESTORE_INCOMPLETE`),
    // which have different recoveries. Both still REFUSE — see that function for
    // the two retry-and-proceed designs that were considered and rejected.
    if (await dirHasContents(targetAppRoot, [INSTALL_MARKERS_DIR])) {
      const refusal = classifyNonEmptyTarget({
        deploymentId: deployment.id,
        deploymentName: deployment.name,
        restoreStartedAt: deployment.restoreStartedAt,
      });
      throw new ConflictError(refusal.message, { code: refusal.code, ...refusal.details });
    }

    // Steps 2-4 (ACQUISITION, spec 008 R8): origin-specific. Everything from
    // here through "the payload has landed in targetAppRoot" has TWO real
    // implementations, one per origin — never a second full sequence (FR-042).
    const parsed = parseCandidateId(choice.candidateId);
    if (parsed.kind === 'deployment') {
      await this.acquireLocalRestorePayload(deployment, choice, targetAppRoot, logBoth);
    } else {
      await this.acquireProviderRestorePayload(deployment, choice, parsed, targetAppRoot, logBoth);
    }

    // Steps 5-10 (APPLICATION, spec 008 R8): origin-AGNOSTIC, unchanged from
    // spec 007, run identically regardless of which acquisition branch above
    // landed the payload.
    await this.applyRestoredPayload(
      deployment,
      composeDir,
      projectName,
      registryAuth,
      provisioned,
      targetAppRoot,
      logBoth,
    );
  }

  /** Persist `restoreStartedAt` and flush it before any write to the target root (#489). Shared by both acquisition origins. */
  private async markRestoreStarted(deployment: EnhancedDeploymentDetail): Promise<void> {
    deployment.restoreStartedAt = new Date().toISOString();
    this.deployments.set(deployment.id, deployment);
    await this.persistDeployment(deployment);
  }

  /**
   * Acquisition, LOCAL origin (spec 007, steps 2-4, UNCHANGED behaviour):
   * quiesce + capture the source deployment's data into CAPTURE STAGING
   * (spec 008's rename, R7 — never confused with the new provider-facing
   * restore staging root), then extract it straight into `targetAppRoot`.
   */
  private async acquireLocalRestorePayload(
    deployment: EnhancedDeploymentDetail,
    choice: RestoreChoice,
    targetAppRoot: string,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    // Step 2 (FR-013a): re-resolve rather than trust the draft-time choice —
    // the candidate may have been deleted or started a lifecycle action since.
    const source = await this.getRestoreSource(choice.candidateId);
    const eligibility = checkCandidateStillEligible(source, deployment.app, deployment.id);
    if (!eligibility.ok) {
      throw new ConflictError(`Restore source '${choice.candidateId}' is no longer available (${eligibility.code}).`, {
        code: eligibility.code,
        candidateId: choice.candidateId,
      });
    }
    const sourceDeployment = source!.deployment;
    await logBoth('info', `Restoring app data from '${sourceDeployment.name}' (${sourceDeployment.id})…`);

    // Step 3 (FR-015, R14): quiesce + capture the source, reusing the SAME
    // fail-closed pre/post-hook policy `capturePreUpgradeSnapshot` applies —
    // read from the SOURCE's own currently-active release.
    const sourceReleaseId = sourceDeployment.currentReleaseId;
    const sourceManifest = sourceReleaseId
      ? await this.readReleaseManifest(sourceDeployment.id, sourceReleaseId)
      : undefined;
    // A STOPPED source is an eligible candidate (`SETTLED_STATUSES`), and it
    // has no containers to `compose exec` into — every hook would fail and,
    // being fail-closed, would fail the whole install for an app that needs no
    // quiescing at all: its files aren't changing underneath us, so a plain
    // file copy is already consistent. This is exactly the rule
    // `backupParticipants()` applies for the same reason, logged rather than
    // silent so "no hook ran" is never something the operator has to infer.
    const sourceIsRunning = sourceDeployment.status === 'running';
    if (!sourceIsRunning && backupParticipations(sourceManifest?.backup).length > 0) {
      await logBoth(
        'info',
        `Restore source '${sourceDeployment.name}' is stopped; skipping its quiesce hooks (its files are static).`,
      );
    }
    const participants: BackupParticipant[] = sourceIsRunning
      ? backupParticipations(sourceManifest?.backup).map((p) => ({
          deploymentId: sourceDeployment.id,
          participationId: p.id,
          preHook: p.preHook,
          postHook: p.postHook,
        }))
      : [];
    const prepared = await this.runPreHooksFailClosed(participants, 'backup', (level, message) => {
      if (level === 'error') this.logger.warn(message, { deploymentId: deployment.id });
      else this.logger.info(message, { deploymentId: deployment.id });
    });
    if (!prepared.ok && prepared.failed) {
      // Cleanup runs the postHook of every STARTED participation only, same as capturePreUpgradeSnapshot.
      await this.runPostHooks(prepared.started, 'backup');
      throw new ConflictError(
        `Restore source quiesce failed (${prepared.failed.participationId}): ${prepared.failed.output ?? 'no output'}`,
        { code: 'RESTORE_HOOK_FAILED', participationId: prepared.failed.participationId },
      );
    }

    const sourceAppRoot = this.appRootFor(sourceDeployment.id);
    // CAPTURE STAGING (spec 008 R7's rename — was "restore staging"): lives
    // under the TARGET deployment's own directory, distinct from the
    // pre-upgrade snapshot store, never bind-mounted into any container, and
    // NEVER to be confused with the new, provider-facing
    // `HOLA_RESTORE_STAGING_ROOT` (`restoreStagingRoot()`) — a wholly
    // different, host-bind-mounted directory a foreign container writes into.
    // Deleted in a `finally` on success and failure alike.
    const captureStagingRelDir = `deployments/${deployment.id}/capture-staging`;
    const captureStagingPath = this.storageService.resolveHolaPath(
      'deployments',
      deployment.id,
      'capture-staging',
      'data.tar.gz',
    );

    try {
      try {
        // `ensureDir` is INSIDE this try, not above it: every preHook has
        // already run by now (the source is quiesced — a `pg_dump` written, a
        // maintenance mode entered), so anything that can throw between the
        // preHooks and the capture must still reach the `postHook` cleanup
        // below, or the source is left quiesced with nothing to un-quiesce it.
        await this.storageService.ensureDir(captureStagingRelDir, 0o700); // holds a data-root archive (spec 014 FR-022)
        await tarGzipDir(sourceAppRoot, captureStagingPath);
      } finally {
        // postHook (clean up the dump) always runs, mirroring capturePreUpgradeSnapshot.
        await this.runPostHooks(participants, 'backup');
      }

      // Everything above this line is read-only with respect to the target
      // root; everything below it may leave the root holding a partial
      // payload (#489).
      await this.markRestoreStarted(deployment);

      // Step 4 (R7): extract the capture for the target root. Root-relative on
      // both sides (`tar -C <dir> .` in, `-C <dir>` out). Extraction is now
      // STAGED (F09) rather than landing directly on a pre-wiped target, so a
      // truncated or corrupt capture fails with the target untouched; peak
      // additional disk cost rises from one compressed archive to that plus one
      // extracted copy (SC-013 revised). The swap still replaces the whole
      // root, destroying the marker `materializeCompose` just wrote — step 7
      // rewrites it.
      await restoreTarGzInto(captureStagingPath, targetAppRoot, this.restoreStagingDir());
    } finally {
      // The whole staging DIRECTORY, not just the archive inside it — deleting
      // only the file left an empty `capture-staging/` under every restored
      // deployment forever.
      await this.storageService.deleteDir(captureStagingRelDir, true).catch(() => {});
    }
  }

  /**
   * Acquisition, PROVIDER origin (spec 008, steps 2-4, NEW): re-resolve the
   * index entry, create a `RestoreRequestRecord` and poll it to a terminal
   * state (no HTTP hop — job and store share this process, R12/FR-031b),
   * then locate the app data root inside the delivered tree (FR-041, closes
   * #486) and rename-or-copy it into `targetAppRoot` (FR-040).
   */
  private async acquireProviderRestorePayload(
    deployment: EnhancedDeploymentDetail,
    choice: RestoreChoice,
    parsed: { kind: 'provider'; providerDeploymentId: string; captureId: string },
    targetAppRoot: string,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    // Step 2 (FR-013a's precedent applied to this origin): the index may
    // have changed, or the provider's consent may have been revoked, since
    // `createFromDraft` last checked.
    const { entry, providerStillConsented } = await this.getProviderRestoreSource(
      parsed.providerDeploymentId,
      parsed.captureId,
      deployment.app,
    );
    if (!entry || !providerStillConsented) {
      throw new ConflictError(
        `Restore source '${choice.candidateId}' is no longer available (RESTORE_CANDIDATE_GONE).`,
        { code: 'RESTORE_CANDIDATE_GONE', candidateId: choice.candidateId },
      );
    }
    await logBoth(
      'info',
      `Restoring app data from provider '${parsed.providerDeploymentId}', capture '${parsed.captureId}'…`,
    );

    // Step 3: create the request (server-mints id + destination — never the
    // provider, FR-027) and poll the PERSISTED record in-process until a
    // terminal state or expiry (R12, FR-031b — no in-memory handle, a
    // restart loses only the poll loop, never the record).
    const requestId = crypto.randomUUID();
    const destination = `${this.restoreStagingRoot()}/${requestId}`;
    const createdAt = new Date().toISOString();
    const record: RestoreRequestRecord = {
      id: requestId,
      providerDeploymentId: parsed.providerDeploymentId,
      targetDeploymentId: deployment.id,
      targetAppId: deployment.app,
      captureId: parsed.captureId,
      destination,
      status: 'pending',
      createdAt,
      deadlineAt: new Date(Date.parse(createdAt) + restoreRequestTimeoutMs()).toISOString(),
    };
    // #502: pin this record against retention pruning for as long as the loop
    // below can still read it. `get()` returning `undefined` is read three
    // lines down as "the provider never answered", so a record pruned between
    // the provider reporting success and this job's next tick would fail a
    // restore that actually worked. Taken BEFORE the record exists so no
    // window opens between creating it and protecting it.
    const releaseWait = this.restoreBroker.retainWhileWaiting(requestId);
    try {
      await this.restoreBroker.update((store) => ({ ...store, [requestId]: record }));
      await logBoth(
        'info',
        `Restore: waiting for the provider to deliver capture '${parsed.captureId}' into ${destination}…`,
      );

      let final: RestoreRequestRecord | undefined;
      let providerGone = false;
      for (;;) {
        final = await this.restoreBroker.get(requestId);
        if (!final || final.status === 'completed' || final.status === 'failed' || final.status === 'expired') break;
        // A request nobody can serve any more is not worth waiting out the
        // deadline for: uninstalling the provider (or withdrawing its
        // consent) mid-restore leaves the record `pending` forever, and
        // `pollRestoreRequests` already returns it to nobody. Without this
        // the install sits for the full thirty minutes before failing with a
        // message blaming an unresponsive provider that is simply gone.
        //
        // Asked of THIS request's own provider, not of "the" host provider
        // (#501): the question is whether the deployment this request is
        // addressed to can still serve it, and on a host with two consented
        // providers a singleton scan could answer "gone" about a provider that
        // is still installed and still consented.
        if (!(await this.findConsentedProvider(parsed.providerDeploymentId, RESTORE_CONTRACT_REF))) {
          providerGone = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, this.restoreRequestPollIntervalMs));
      }

      if (providerGone) {
        throw new ConflictError(
          `Restore provider '${parsed.providerDeploymentId}' is no longer installed or no longer holds restore consent.`,
          { code: 'RESTORE_CANDIDATE_GONE', providerDeploymentId: parsed.providerDeploymentId },
        );
      }
      if (!final || final.status === 'expired') {
        throw new ConflictError(
          `Restore provider '${parsed.providerDeploymentId}' did not respond before the deadline.`,
          { code: 'RESTORE_PROVIDER_UNRESPONSIVE', providerDeploymentId: parsed.providerDeploymentId },
        );
      }
      if (final.status === 'failed') {
        throw new ConflictError(`Restore provider reported failure: ${final.failureReason ?? 'no reason given'}`, {
          code: 'RESTORE_HOOK_FAILED',
          reason: final.failureReason,
        });
      }

      // Step 4 (FR-041, closes #486): a repository restore tool reproduces
      // absolute paths, so the app root is NOT guaranteed to sit at the top
      // of `destination` the way this codebase's own tar archives are.
      // Locate it; refuse rather than guess when it can't be identified
      // unambiguously. `locationHint` is the capture's OWN recorded location
      // (`RestoreIndexEntry.location`) — the only rule that can find the root
      // of a capture taken before install identity existed (spec 006), which
      // has no `.hola` marker to search for and is exactly the inference case
      // FR-048-FR-052 exist to support.
      const located = await locateAppRootInTree(destination, INSTALL_MARKERS_DIR, { locationHint: entry.location });
      if (!located.ok) {
        throw new ConflictError(
          `Could not locate the app data root inside the delivered capture (found ${located.matchCount} plausible candidates under '${destination}').`,
          { code: 'RESTORE_SOURCE_UNLOCATABLE', destination, matchCount: located.matchCount },
        );
      }
      if (located.via === 'location') {
        await logBoth(
          'info',
          `Restore: no install-identity marker in the delivered capture; located the app data root from its recorded location '${entry.location}'.`,
        );
      }

      // Everything above this line is read-only with respect to the target
      // root; the handoff below may leave it holding a partial payload (#489).
      await this.markRestoreStarted(deployment);

      // FR-040: rename when possible (same filesystem), falling back to a
      // recursive copy on EXDEV — the slower path is logged, never silent.
      // Spec 014 FR-020: the existing root is set aside under the platform's
      // own staging dir (never an app-reachable path) and discarded only once
      // the delivered data has durably landed.
      const { copied } = await landDirInto(located.path, targetAppRoot, this.restoreStagingDir());
      await logBoth(
        'info',
        copied
          ? 'Restore: copied captured data into place (the restore staging root and the apps root are on different filesystems).'
          : 'Restore: moved captured data into place.',
      );
    } finally {
      // Nothing re-reads the record after this point, so retention may have it.
      releaseWait();
      // FR-037: the request's destination directory is cleaned up whether the
      // restore succeeded or failed; a cleanup failure is logged but never
      // masks the restore's own outcome.
      await rm(destination, { recursive: true, force: true }).catch((err) => {
        this.logger.warn('Could not clean up restore request destination', {
          deploymentId: deployment.id,
          destination,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }

  /**
   * Application (spec 007 steps 5-10, ORIGIN-AGNOSTIC, unchanged): begins at
   * the payload post-condition and runs identically for a payload landed by
   * either acquisition branch above. There is exactly one implementation of
   * this phase (FR-042, R8) — never a second one for the provider origin.
   */
  private async applyRestoredPayload(
    deployment: EnhancedDeploymentDetail,
    composeDir: string,
    projectName: string,
    registryAuth: PullCredentials[] | undefined,
    provisioned: { credentials?: ProvisionCredentials; auth: NonNullable<FinalizedManifest['auth']> } | null,
    targetAppRoot: string,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    // Step 5 (FR-016, R9): a POST-CONDITION, not a subtree search. Whatever
    // landed the payload (a root-relative extraction, or a located-and-moved
    // subtree), the assertion is the same: the payload must actually be there.
    if (!(await dirHasContents(targetAppRoot, [INSTALL_MARKERS_DIR]))) {
      throw new ConflictError(`Restore produced no data: the source was empty.`, {
        code: 'RESTORE_PAYLOAD_EMPTY',
        deploymentId: deployment.id,
      });
    }

    // Step 6 (FR-017, R13): the app's OWN declaration for the release being
    // installed, keyed by backup participation id. Every path resolved
    // through `resolveContainedDir`, exactly as push targets already are
    // (`buildPushTargets` above) — one that escapes REFUSES the restore
    // rather than being silently skipped, because this is app-supplied data
    // naming a filesystem path for deletion.
    const manifest = await this.readActiveManifest(deployment);
    const restoreDeclarations = manifest?.restore ?? [];
    for (const decl of restoreDeclarations) {
      for (const relPath of decl.discard ?? []) {
        const resolved = resolveContainedDir(targetAppRoot, relPath);
        // `resolveContainedDir` proves containment but treats the root
        // itself as contained (`isInside` returns true for `candidate ===
        // root`), which is fine for a push TARGET and catastrophic for a
        // `rm -rf`: a manifest declaring `discard: ["."]` or `["./"]` would
        // delete the entire just-restored payload and the marker with it,
        // AFTER the payload post-condition above has already passed. So the
        // delete also demands STRICT containment — the distinction
        // `isStrictlyInside` exists for (path-containment.ts).
        if (!resolved || !isStrictlyInside(targetAppRoot, resolved)) {
          throw new ConflictError(
            `Restore discard path escapes the data root: '${relPath}' (participation '${decl.id}').`,
            { code: 'RESTORE_HOOK_FAILED', participationId: decl.id },
          );
        }
        await rm(resolved, { recursive: true, force: true });
      }
    }

    // Step 7 (FR-018, R11): rewrite the instance marker. Two independent
    // reasons, either sufficient: extraction just destroyed it, AND the
    // restored tree carries the SOURCE's record (its deploymentId, name,
    // host) rather than this install's. `writeInstanceMarkers` already
    // computes every field correctly, including `lineageId` — which, after
    // `deployment.lineageId` was persisted at `createFromDraft` (R4), reads
    // the CARRIED lineage rather than this install's own id (SC-007).
    await this.writeInstanceMarkers(deployment, targetAppRoot, this.routingRuleFor(deployment).host);

    // Step 8 (FR-019, R10): write the OIDC credentials file AFTER
    // extraction, which just destroyed any earlier write. This restore
    // path's OWN write — the caller must not also write it at its usual
    // pre-restore position when a restore is happening (FR-023).
    if (provisioned) await this.writeOidcCredentialsFile(deployment, provisioned, logBoth);

    // Steps 9 + 10 (FR-020, FR-021, R12): start ONLY the union of every
    // participation's hook service, in ONE `--wait` call — `--wait` for
    // EACH named service's OWN declared healthcheck, never a bespoke
    // readiness poll (which would need per-app knowledge of what "ready"
    // means — exactly the branching Constitution V forbids). Then run
    // every restore hook fail-closed via the SAME
    // `runPreHooksFailClosed`/`runPostHooks` policy the pre-upgrade
    // snapshot uses (research R14): declaration order, propagate on the
    // first failure, clean up (`postHook`, unused here) only the STARTED
    // set. A hook service that never becomes healthy, or a hook that
    // fails, fails the whole install.
    const hookServices = Array.from(
      new Set(restoreDeclarations.map((d) => d.hook?.service).filter((s): s is string => Boolean(s))),
    );
    if (hookServices.length > 0) {
      await logBoth('info', `Restore: starting ${hookServices.join(', ')}…`);
      const restoreProfiles = await this.composeProfiles(deployment.id);
      // The tree just extracted is the restored archive's: check it on disk
      // before any container binds it.
      await this.assertBindSourcesSafeOnDisk(deployment.id, composeDir, projectName, restoreProfiles);
      const up = await this.dockerService.composeUp(composeDir, projectName, registryAuth, restoreProfiles, {
        services: hookServices,
        wait: true,
        timeoutMs: RESTORE_HOOK_WAIT_TIMEOUT_MS,
      });
      if (!up.success) {
        throw new ConflictError(`A restore hook service never became healthy: ${up.output}`, {
          code: 'RESTORE_HOOK_FAILED',
          service: hookServices.join(','),
        });
      }

      const restoreParticipants: BackupParticipant[] = restoreDeclarations
        .filter((d) => d.hook)
        .map((d) => ({ deploymentId: deployment.id, participationId: d.id, preHook: d.hook }));
      const hookResult = await this.runPreHooksFailClosed(restoreParticipants, 'restore', (level, message) => {
        if (level === 'error') this.logger.warn(message, { deploymentId: deployment.id });
        else this.logger.info(message, { deploymentId: deployment.id });
      });
      if (!hookResult.ok && hookResult.failed) {
        await this.runPostHooks(hookResult.started, 'restore');
        throw new ConflictError(
          `Restore hook failed for participation '${hookResult.failed.participationId}': ${hookResult.failed.output ?? 'no output'}`,
          {
            code: 'RESTORE_HOOK_FAILED',
            participationId: hookResult.failed.participationId,
            service: restoreDeclarations.find((d) => d.id === hookResult.failed!.participationId)?.hook?.service,
          },
        );
      }
    }

    deployment.restoredAt = new Date().toISOString();
    await logBoth('info', 'Restore complete.');
  }

  /**
   * The start-of-job re-check of #712, run under the per-deployment lock.
   * A job that only re-applies something to a running app
   * ({@link DeferrableReason}) is queued after an advisory busy check, so an
   * operator's stop can be accepted between the request and the job: before
   * it (the stop job ran first) or after it (the stop job waits behind this
   * one). Either way the record reads `stopped` now — accepting a stop sets it
   * at once — and running `up` would undo the stop. The job then does what
   * the request does on an app that was already stopped: the change stays
   * saved, nothing is started, and the job completes. `error` and `degraded`
   * are not stopped: as in the requests, the change applies to them at once.
   * A start accepted after the stop reads `installing`, so the job applies.
   * Returns whether the job is done.
   */
  private async deferOnStoppedApp(
    deployment: EnhancedDeploymentDetail,
    action: string,
    payload: Record<string, unknown>,
    log: (level: 'info' | 'warn', message: string) => Promise<void>,
  ): Promise<boolean> {
    const reason = deferrableReasonOf(action, payload);
    if (!reason || deployment.status !== 'stopped') return false;
    if (reason === 'tailscale-ingress') await this.tsSettleOnStoppedApp(deployment, log);
    await log('info', DEFERRED_ON_STOP_MESSAGES[reason]);
    return true;
  }

  /**
   * What a private-ingress request does on an app that is not running, done
   * by a private-ingress job that found its app stopped (#712). A removal is
   * finished now ({@link tsRemoveWhileNotRunning}): the companion the stop has
   * not yet taken down is signed out first, which a `down` would not do. A
   * removal that fails is left pending, for the next start to finish
   * (`tsBeforeUp`). Otherwise the routing map is made to agree with the saved
   * setting, as `setTailscaleIngress` does for a stopped app.
   */
  private async tsSettleOnStoppedApp(
    deployment: EnhancedDeploymentDetail,
    log: (level: 'info' | 'warn', message: string) => Promise<void>,
  ): Promise<void> {
    const setting = deployment.tailscaleIngress;
    if (setting?.removalPending) {
      try {
        const removal = await this.tsRemoveWhileNotRunning(deployment, setting);
        await log('info', `Private ingress disabled. ${removal.message}`);
      } catch (error) {
        this.logger.warn('Could not finish the private-ingress removal on a stopped app', {
          deploymentId: deployment.id,
          error: error instanceof Error ? error.message : String(error),
        });
        await log(
          'warn',
          'Could not remove the private-ingress companion now; the removal finishes the next time the app starts.',
        );
      }
      return;
    }
    if (deployment.currentReleaseId) await this.routingService.activateRoute(this.routingRuleFor(deployment));
    this.tsInvalidate(deployment.id);
  }

  /** Jobs whose SSO wait already ran its whole bound once (#774); their later attempts probe once. */
  private readonly ssoWaitExhausted = new Set<string>();
  /**
   * Set when any SSO wait ran out its bound, cleared the first time Authentik answers
   * (#774). While set, a deferrable job that has not waited yet probes once and defers
   * instead of waiting the whole bound itself: N queued re-apply restarts would
   * otherwise each hold a concurrency slot for the full bound in turn, starving every
   * other job (an unrelated app's deploy, an operator's stop) for N/slots bounds.
   */
  private ssoKnownDown = false;
  /** How long a deferred re-apply job waits before it probes SSO again (#774). */
  private readonly ssoRetryIntervalMs = SSO_RETRY_INTERVAL_MS;

  /** Whether running this deployment provisions SSO objects, as {@link provisionAuth} decides. */
  private async provisionsSso(deployment: EnhancedDeploymentDetail): Promise<boolean> {
    let auth: FinalizedManifest['auth'];
    try {
      auth = await this.readActiveAuth(deployment);
    } catch {
      // An unreadable manifest is reported by the job's own provisioning step.
      return false;
    }
    return authNeedsProvisioning(auth);
  }

  /**
   * Hold lifecycle work that provisions SSO until the SSO backend answers (#774).
   *
   * An upgrade restarts Authentik next to the server, and the server queues
   * work at boot (the isolation-migration restarts, boot heals, resumed jobs).
   * That work used to run straight into a restarting Authentik, fail its first
   * provisioning call and leave the deployment in `error` while its old
   * containers kept running. So the job first waits, bounded by
   * `HOLA_AUTHENTIK_READY_TIMEOUT_MS`, for Authentik to answer. Past the bound:
   *  - a re-apply job (a restart the platform queued for a running app, or a
   *    profile change, see {@link deferrableReasonOf}) is DEFERRED: queued again,
   *    retried every {@link ssoRetryIntervalMs}, the app keeps its containers and
   *    the record's `waitingOn` says why;
   *  - any other action (an operator's start, a deploy) fails, naming Authentik
   *    and the setting, before anything was changed.
   * Deployments that provision no SSO, and `HOLA_AUTH_MODE=none` (whose backend
   * has nothing to wait for), never wait.
   */
  private async awaitSsoBeforeRun(
    ctx: JobContext,
    deployment: EnhancedDeploymentDetail,
    action: string,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    if (!(await this.provisionsSso(deployment))) return;
    const jobId = ctx.job.id;
    const deferrable = deferrableReasonOf(action, ctx.payload) !== undefined;
    const retrying = this.ssoWaitExhausted.has(jobId);
    const probeOnce = retrying || (deferrable && this.ssoKnownDown);
    const readiness = await this.provisioner.waitUntilReady({
      ...(probeOnce ? { timeoutMs: 0 } : {}),
      onWaiting: async (detail) => {
        if (probeOnce) return;
        await this.setWaitingOnSso(deployment, `The ${action} is waiting for SSO (Authentik) to answer (${detail}).`);
        await logBoth('warn', `Waiting for SSO (Authentik) to answer before the ${action} runs (${detail}).`);
      },
    });
    // The wait can be long: a job cancelled (or its deployment force-deleted)
    // meanwhile stops here, before anything is touched, and says nothing is waiting.
    if (ctx.isCancelled()) {
      this.ssoWaitExhausted.delete(jobId);
      await this.clearWaitingOn(deployment);
      throw new JobCancelledError();
    }
    if (readiness.ready) {
      this.ssoKnownDown = false;
      this.ssoWaitExhausted.delete(jobId);
      if (deployment.waitingOn) {
        await this.clearWaitingOn(deployment);
        await logBoth('info', `SSO (Authentik) is answering; running the ${action}.`);
      }
      return;
    }

    const bound = `${Math.round(readiness.boundMs / 1000)} s (HOLA_AUTHENTIK_READY_TIMEOUT_MS)`;
    const detail = readiness.detail ?? 'no answer';
    this.ssoKnownDown = true;
    if (deferrable) {
      this.ssoWaitExhausted.add(jobId);
      const retryS = Math.round(this.ssoRetryIntervalMs / 1000);
      // A single probe has no bound of its own to report ("within 0 s"): it follows
      // a wait that already ran the full HOLA_AUTHENTIK_READY_TIMEOUT_MS.
      const why = probeOnce
        ? `it is still not answering after a wait of the full HOLA_AUTHENTIK_READY_TIMEOUT_MS (${detail})`
        : `it did not answer within ${bound} (${detail})`;
      const message =
        `The ${action} stays queued until SSO (Authentik) answers: ${why}. ` +
        `It is retried every ${retryS} s; the app keeps running its current containers.`;
      await this.setWaitingOnSso(deployment, message);
      if (retrying)
        await ctx.log('info', `SSO (Authentik) is still not answering (${detail}); retrying in ${retryS} s.`);
      else await logBoth('warn', message);
      throw new JobDeferredError(message, this.ssoRetryIntervalMs);
    }
    this.ssoWaitExhausted.delete(jobId);
    throw new Error(
      `SSO (Authentik) did not answer within ${bound}: ${detail}. The ${action} was not attempted and no container ` +
        `was changed; retry it once Authentik is up.`,
    );
  }

  /** Record that queued work waits on SSO (#774), keeping when the wait began. */
  private async setWaitingOnSso(deployment: EnhancedDeploymentDetail, message: string): Promise<void> {
    // A deployment force-deleted while its job waited must not be written back.
    if (!this.deployments.has(deployment.id)) return;
    deployment.waitingOn = {
      dependency: 'sso',
      since: deployment.waitingOn?.since ?? new Date().toISOString(),
      message,
    };
    this.deployments.set(deployment.id, deployment);
    await this.persistDeployment(deployment);
  }

  private async clearWaitingOn(deployment: EnhancedDeploymentDetail): Promise<void> {
    if (!deployment.waitingOn || !this.deployments.has(deployment.id)) return;
    delete deployment.waitingOn;
    this.deployments.set(deployment.id, deployment);
    await this.persistDeployment(deployment);
  }

  private jobTypeToAction(type: Job['type']): string {
    switch (type) {
      case 'stop':
        return 'stop';
      case 'backup':
        return 'delete';
      default:
        return 'start';
    }
  }

  /**
   * Job executor: run the requested Compose lifecycle operation for a deployment,
   * stream logs to the job and the deployment, and converge the deployment to a
   * truthful terminal status. Returns false for non-deployment jobs (simulated
   * fallback). Throws on Compose failure so the job is marked failed.
   */
  private async runLifecycleJob(ctx: JobContext): Promise<boolean> {
    // The contract broker's prepare job spans every accepting app rather than
    // belonging to one deployment, so it dispatches before the lookup below.
    if (ctx.payload.action === CONTRACT_BACKUP_PREPARE_ACTION) {
      await this.runContractBackupPrepare(ctx);
      return true;
    }

    const deploymentId = ctx.job.deploymentId;
    if (!deploymentId) return false;
    await this.ensureLoaded();
    const deployment = this.deployments.get(deploymentId);
    if (!deployment) return false;

    const action = (ctx.payload.action as string | undefined) ?? this.jobTypeToAction(ctx.job.type);
    const logBoth = async (level: 'info' | 'warn' | 'error' | 'debug', message: string) => {
      await ctx.log(level, message);
      await this.loggingService.logDeployment(deploymentId, level, message);
    };

    // A stop the previous server started is still running on this app (#849):
    // nothing may act on its containers until it has finished, or this job
    // could report the app running and the stop then take it down.
    const settling = this.stopSettles.get(deploymentId);
    if (settling) {
      await ctx.log('info', 'Waiting for a stop the previous server started on this app to finish…');
      await settling;
      if (!this.deployments.has(deploymentId)) return false;
    }

    // Immutable target release (F10, #524, #538). A deploy or rollback job
    // records WHICH release it was created to bring up, and everything
    // downstream — `materializeCompose`, `provisionAuth`, `writeInstanceMarkers`
    // and the rest — acts on that release (`actingReleaseId`), not on whatever
    // the pointer names when the step runs. This guard stays as the second
    // line: a job whose target is no longer the active release (the #524
    // defect moved the pointer between enqueue and dispatch) has no correct
    // behaviour available to it — deploying its target would leave the record
    // naming a release that is not running — so it fails loudly instead.
    const targetReleaseId =
      (ctx.payload.targetReleaseId as string | undefined) ?? (ctx.payload.releaseId as string | undefined);
    // A promote (#672) or rollback (#792) that did not finish recording itself never runs.
    if (ctx.payload[POINTER_MOVE_INCOMPLETE] === true) {
      await this.settleIncompletePointerMoveJob(deployment, ctx.payload, logBoth);
    }
    if (targetReleaseId && deployment.currentReleaseId && deployment.currentReleaseId !== targetReleaseId) {
      const refusal =
        `Refusing ${action}: this job targets release ${targetReleaseId} but ${deployment.currentReleaseId} is now ` +
        `active. Another operation changed the active release after this one was queued.`;
      // Recorded on the deployment too, so `hola logs` can show it (#618).
      await logBoth('error', refusal);
      throw new Error(refusal);
    }

    // The release this job acts on, resolved ONCE (#538): every step below reads
    // it through `actingReleaseId`, never the pointer, which may move later.
    return this.actingOn(deploymentId, targetReleaseId ?? deployment.currentReleaseId, () =>
      this.runPinnedLifecycleJob(ctx, deployment, action, logBoth, targetReleaseId),
    );
  }

  /** {@link runLifecycleJob} from its target guard on, acting on the job's target release. */
  private async runPinnedLifecycleJob(
    ctx: JobContext,
    deployment: EnhancedDeploymentDetail,
    action: string,
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
    targetReleaseId: string | undefined,
  ): Promise<boolean> {
    const deploymentId = deployment.id;
    const projectName = this.projectName(deploymentId);
    if (await this.deferOnStoppedApp(deployment, action, ctx.payload, logBoth)) {
      await this.clearWaitingOn(deployment);
      return true;
    }

    // Set just before the deploy branch's `composeUp`: until then no container
    // of this deployment has been touched (spec 014, revertUnstartedPromote).
    // Restore-on-install and a data-aware rollback run before it too, but
    // neither applies to a promote's `deploy` action.
    let reachedUp = false;
    try {
      // SSO readiness first (#774), before anything touches a container or a
      // provisioned object: it may defer the job, which then starts over.
      if (action !== 'stop' && action !== 'delete') await this.awaitSsoBeforeRun(ctx, deployment, action, logBoth);

      await logBoth('info', `Starting deployment action: ${action}`);
      await ctx.setProgress(10);

      let output: string;
      let nextStatus: EnhancedDeploymentDetail['status'];
      let nextLifecycle: EnhancedDeploymentDetail['lifecycleState'];

      if (action === 'stop' || action === 'delete') {
        await this.detachPlatformAttachments(deploymentId);
        const res = await this.dockerService.composeDown(
          this.runtimeDir(deploymentId),
          projectName,
          await this.composeProfiles(deployment.id),
        );
        output = res.output;
        if (!res.success && action !== 'delete') throw new Error(res.output);
        nextStatus = 'stopped';
        nextLifecycle = 'stopped';
      } else if (action === 'restart' || action === PROFILES_ACTION) {
        const profileChange = action === PROFILES_ACTION;
        // Private ingress removal must run while the companion is still in the compose file (spec 010).
        await this.tsBeforeUp(deployment, logBoth);
        if (profileChange) {
          await logBoth(
            'info',
            `Applying Compose profiles: ${(deployment.selectedProfiles ?? []).join(', ') || 'none'}.`,
          );
        }
        const provisioned = await this.provisionAuth(deployment);
        const composeDir = await this.materializeComposeOrStop(
          deployment,
          provisioned?.env ?? {},
          logBoth,
          projectName,
        );
        if (provisioned) await this.writeOidcCredentialsFile(deployment, provisioned, logBoth);
        // Use `up -d` (recreate) rather than `docker compose restart`: restart
        // restarts the existing containers in place and would NOT re-read the
        // freshly materialized compose, so changed env/labels (e.g. updated OIDC
        // wiring) would silently never reach the app. `up -d` recreates only the
        // services whose config changed, using the already-present images.
        //
        // Which is why the containers it left alone must then be restarted
        // explicitly (#457): for a deployment whose compose did not change,
        // `up -d` is a no-op and `restart` would report success having cycled
        // nothing. That breaks the first thing an operator reaches for on a
        // wedged app, and it strands a package whose sidecar wrote state the app
        // only reads at boot. Snapshot the container ids first, then restart the
        // services that were RUNNING and still carry the same id afterwards —
        // anything `up -d` recreated has already cycled, and an exited one-shot
        // init container is deliberately left exited rather than re-run.
        const before = profileChange
          ? new Map<string, { id?: string; running: boolean }>()
          : await this.composeStateById(composeDir, projectName);
        const registryAuth = await this.resolveRegistryAuth(deployment);
        // Timeout stated, not inherited (#487). A restart recreates whatever
        // the freshly materialized compose changed and clears the same
        // `depends_on: service_healthy` gates a deploy does, only against warm
        // data. It is also the ONE `composeUp` with no `composePull` in front
        // of it — the registryAuth above exists precisely so a recreate that
        // must fetch a missing image (a pruned host) still authenticates, and
        // that pull would otherwise run under a cap six times tighter than the
        // one `composePull` was given for the very same reason.
        // The ONE `up` that moves a project onto renamed networks recreates every
        // container (#622): Compose recreates the running ones on its own but
        // restarts an exited one-shot (`restart: "no"` init/migrate) in place, on the
        // old network, where `db` no longer resolves or which is then removed under it.
        // Idempotent: while the old network exists, so does the need.
        const migrating = await this.planLegacyMove(deploymentId);
        if (migrating.migrating) {
          await logBoth(
            'info',
            migrating.unknown
              ? 'Could not tell whether this app is still on its old networks; recreating all of its containers to be safe.'
              : `Moving this app to renamed networks (${migrating.networks.join(', ')}): recreating all of its containers once.`,
          );
        }
        // A newly enabled profile can bring images this host has never pulled
        // (a model server is gigabytes), so a profile change pulls first, under
        // the pull's own ceiling and behind the same disk preflight a deploy has.
        if (profileChange) {
          const space = await this.checkDiskSpace();
          if (!space.ok) throw new Error(`INSUFFICIENT_DISK: ${space.message}`);
          await logBoth('info', 'Pulling images for the selected profiles…');
          const pull = await this.dockerService.composePull(
            composeDir,
            projectName,
            registryAuth,
            await this.composeProfiles(deployment.id),
          );
          if (!pull.success) throw new Error(`Image pull failed: ${pull.output}`);
          // Only now, with the new set's images present, take out what the
          // disabled profiles ran: a refused pull leaves the app as it was.
          const previous = Array.isArray(ctx.payload.previousProfiles)
            ? (ctx.payload.previousProfiles as unknown[]).filter((p): p is string => typeof p === 'string')
            : [];
          await this.removeDeselectedProfileServices(deployment, previous, composeDir, logBoth);
        }
        await this.prepareRenamedProjectNetworks(deploymentId, composeDir, projectName, migrating, logBoth);
        const upProfiles = await this.composeProfiles(deployment.id);
        // Every `up` (the second one included) first checks the bind sources
        // on disk: Docker follows them at container start.
        const composeUp = async () => {
          await this.assertBindSourcesSafeOnDisk(deploymentId, composeDir, projectName, upProfiles);
          return this.dockerService.composeUp(composeDir, projectName, registryAuth, upProfiles, {
            timeoutMs: COMPOSE_UP_TIMEOUT_MS,
            forceRecreate: migrating.migrating,
          });
        };
        const res = await composeUp();
        output = res.output;
        if (!res.success) throw new Error(res.output);
        // Every service that ran before must run after (#849). An `up` that
        // left them down is run once more NOW (#854), before anything below
        // wires the app (auth setup execs into it, private ingress probes it).
        const expected = [...before].filter(([, svc]) => svc.running).map(([name]) => name);
        const secondUp: SecondComposeUp = {
          ran: false,
          isCancelled: () => ctx.isCancelled(),
          run: async () => {
            const again = await composeUp();
            output = `${output}\n${again.output}`;
            return again;
          },
        };
        await this.assertRunningAfterUp(deployment, action, expected, logBoth, secondUp, false);
        // Spec 012: Traefik and the channel services join this app's own
        // network now that it exists. Before auth wiring, which probes the app.
        await this.reconcilePlatformAttachments(deploymentId, logBoth);
        await this.removeLegacyProjectNetworks(deploymentId, logBoth);
        const restarted = await this.restartUntouchedServices(
          deploymentId,
          composeDir,
          projectName,
          before,
          await this.composeProfiles(deployment.id),
          logBoth,
        );
        if (restarted.length > 0) output = `${output}\nRestarted: ${restarted.join(', ')}`;
        await this.tsSyncRoute(deployment);
        if (provisioned) await this.completeAuthWiring(deployment, provisioned, projectName, logBoth);
        // Private ingress after-up hook (spec 010). Never fails the job.
        const hadPrivateIngress = Boolean(deployment.tailscaleIngress);
        await this.tsAfterUp(deployment, logBoth);
        // The published address of a `tailscale-only` app (registry feed) follows
        // the setting and the last observed tailnet name; refresh the feed.
        if (hadPrivateIngress) await this.reconcileAppRegistry();
        // Completed only if the app is really up (#849): every service that ran before still runs.
        // If not, and the second `up` has not run yet, it runs now (#854).
        await this.assertRunningAfterUp(deployment, action, expected, logBoth, secondUp, true);
        nextStatus = 'running';
        nextLifecycle = 'active';
      } else {
        // deploy / start / rollback -> pull images, then compose up

        // The elevated gate first, before anything below touches a container
        // (#668). A promote's deploy job leaves the running containers alone
        // when refused: they are the previous release's, and the failure
        // reverts the pointer to it (`revertUnstartedPromote`).
        const elevatedRefusal = { stop: !(action === 'deploy' && typeof ctx.payload.revertToReleaseId === 'string') };
        await this.preflightElevatedGrantsOrStop(deployment, logBoth, projectName, elevatedRefusal);

        // Data-aware rollback (#284 Phase 1): before bringing the target release
        // up, stop the current containers and restore the app-data snapshot taken
        // when the target was last active. Stopping first is essential — we wipe
        // and replace the data dir, which must not happen under live containers.
        //
        // That invariant is now ENFORCED rather than merely asserted in a
        // comment (F09). `composeDown`'s result used to be discarded entirely,
        // so a stop that failed — a container with a wedged shutdown hook, a
        // daemon that timed out — proceeded straight into wiping the data root
        // of a still-running database. The check is point-in-time on its own,
        // which is why it is only half the fix: per-deployment serialization
        // (F10) is what stops a concurrent `start` bringing the containers back
        // up between this line and the restore.
        if (action === 'rollback' && ctx.payload.restoreData === true) {
          const restoreTarget = targetReleaseId ?? this.actingReleaseId(deployment) ?? '';
          await logBoth('info', 'Data-aware rollback: stopping containers before restoring app data…');
          await this.detachPlatformAttachments(deploymentId);
          const down = await this.dockerService.composeDown(
            this.runtimeDir(deploymentId),
            projectName,
            await this.composeProfiles(deployment.id),
          );
          if (!down.success) {
            throw new Error(
              `Refusing to restore app data: the containers could not be stopped, and replacing the data root under ` +
                `a live app would corrupt it. Nothing was changed. Cause: ${down.output}`,
            );
          }
          await this.restoreAppDataSnapshot(deploymentId, restoreTarget, logBoth);
        }

        // Restore-on-install (spec 007): true for AT MOST one job per
        // deployment — its very first deploy (`!previousReleaseId`, set by
        // `promoteRelease` before this job ever starts; a promote/rollback
        // always has one), and only once (`!restoredAt`). When false, every
        // line below is byte-for-byte what ran before this feature (FR-023) —
        // this flag is the ONLY thing that changes about the no-restore path.
        const willRestore = Boolean(deployment.restoreFrom) && !deployment.restoredAt && !deployment.previousReleaseId;

        // Private ingress removal must run while the companion is still in the compose file (spec 010).
        await this.tsBeforeUp(deployment, logBoth);
        const provisioned = await this.provisionAuth(deployment);
        const composeDir = await this.materializeComposeOrStop(
          deployment,
          provisioned?.env ?? {},
          logBoth,
          projectName,
          elevatedRefusal,
        );
        // Drop the provisioned OIDC creds file into the data root before `up` so a
        // bundle sidecar can render the app's SSO config for first boot (e.g. Immich).
        // Restore-on-install (FR-019, research R10): a restore's OWN extraction
        // would destroy this write, so it happens instead INSIDE
        // `performRestoreOnInstall`, after extraction — never both places.
        if (provisioned && !willRestore) await this.writeOidcCredentialsFile(deployment, provisioned, logBoth);

        // Pull first (generous timeout) so `up` isn't gated on download time —
        // large stacks like Postiz used to be SIGKILLed mid-pull by up's 2-min cap.
        // Resolve any private-registry credential once for both pull and up.
        const registryAuth = await this.resolveRegistryAuth(deployment);
        // Disk preflight (spec 014 FR-042, #573): a pull that fills the disk does
        // not fail cleanly; refuse it before it starts.
        const space = await this.checkDiskSpace();
        if (!space.ok) throw new Error(`INSUFFICIENT_DISK: ${space.message}`);
        await logBoth('info', 'Pulling images (first install can take several minutes)…');
        const pull = await this.dockerService.composePull(
          composeDir,
          projectName,
          registryAuth,
          await this.composeProfiles(deployment.id),
        );
        if (!pull.success) {
          // A companion image that cannot be pulled fails the deploy like any other image (spec 010):
          // name it, so the operator is not left guessing which of the stack's images it was.
          const companion =
            deployment.tailscaleIngress?.enabled === true && !this.tsBackendProblems.has(deploymentId)
              ? tailscaleImage()
              : undefined;
          const hint =
            companion && !pull.output.includes(companion) ? ` (private ingress companion image: ${companion})` : '';
          throw new Error(`Image pull failed${hint}: ${pull.output}`);
        }
        await ctx.setProgress(60);

        // Cooperative cancellation: bail out before recreating containers (the
        // irreversible step) if the job was cancelled during the long pull.
        if (ctx.isCancelled()) throw new JobCancelledError();

        // A promote or rollback re-resolved the profile selection (#711): with
        // the new release's images present, take out what the previous release
        // ran for a profile that this one no longer runs. Containers are
        // touched from the first removal on, so a promote is not reverted after it.
        const profileSwitch = releaseProfileSwitchOf(ctx.payload);
        if (profileSwitch && (action === 'deploy' || action === 'rollback')) {
          await this.removeDeselectedProfileServices(deployment, profileSwitch.previousProfiles, composeDir, logBoth, {
            previousCompose: composeServiceProfiles(
              await this.readReleaseCompose(deploymentId, profileSwitch.fromReleaseId),
            ),
            beforeRemoval: () => {
              reachedUp = true;
            },
          });
        }

        // Restore-on-install (spec 007, research R8): between the pull and the
        // final `composeUp` — the cheaper failure (a bad pull) happens first,
        // and the restore runs after cancellation is no longer possible, so a
        // cancelled install never quiesces somebody else's live database.
        if (willRestore) {
          await this.performRestoreOnInstall(deployment, composeDir, projectName, registryAuth, provisioned, logBoth);
        }

        // Timeout stated, not inherited (#487). This is the first install of a
        // large multi-service stack: the images are already local (the pull
        // above saw to that), so what remains is `initdb` and every
        // `depends_on: service_healthy` gate in the app's compose — the
        // expensive part, and the part five minutes does not reliably cover.
        // A rollback that just restored a data snapshot, and a restore that
        // just extracted one, reach this line equally cold.
        const migrating = await this.planLegacyMove(deploymentId);
        if (migrating.migrating) {
          await logBoth(
            'info',
            migrating.unknown
              ? 'Could not tell whether this app is still on its old networks; recreating all of its containers to be safe.'
              : `Moving this app to renamed networks (${migrating.networks.join(', ')}): recreating all of its containers once.`,
          );
        }
        // Checked once before `reachedUp` as well, so a refusal here reverts an
        // unstarted promote like any other failure before the first `up`.
        await this.assertBindSourcesSafeOnDisk(
          deploymentId,
          composeDir,
          projectName,
          await this.composeProfiles(deployment.id),
        );
        reachedUp = true;
        await this.prepareRenamedProjectNetworks(deploymentId, composeDir, projectName, migrating, logBoth);
        const upProfiles = await this.composeProfiles(deployment.id);
        // Every `up` (the second one included) first checks the bind sources
        // on disk: Docker follows them at container start.
        const composeUp = async () => {
          await this.assertBindSourcesSafeOnDisk(deploymentId, composeDir, projectName, upProfiles);
          return this.dockerService.composeUp(composeDir, projectName, registryAuth, upProfiles, {
            timeoutMs: COMPOSE_UP_TIMEOUT_MS,
            forceRecreate: migrating.migrating,
          });
        };
        const res = await composeUp();
        output = res.output;
        if (!res.success) throw new Error(res.output);
        // An `up` that left nothing running is run once more NOW (#854), before
        // anything below wires the app (auth setup execs into it).
        const secondUp: SecondComposeUp = {
          ran: false,
          isCancelled: () => ctx.isCancelled(),
          run: async () => {
            const again = await composeUp();
            output = `${output}\n${again.output}`;
            return again;
          },
        };
        await this.assertRunningAfterUp(deployment, action, [], logBoth, secondUp, false);
        // Spec 012: Traefik and the channel services join this app's own
        // network now that it exists. Before auth wiring, which probes the app.
        await this.reconcilePlatformAttachments(deploymentId, logBoth);
        await this.removeLegacyProjectNetworks(deploymentId, logBoth);
        await this.tsSyncRoute(deployment);
        if (provisioned) await this.completeAuthWiring(deployment, provisioned, projectName, logBoth);
        // Private ingress after-up hook (spec 010). Never fails the job.
        const hadPrivateIngress = Boolean(deployment.tailscaleIngress);
        await this.tsAfterUp(deployment, logBoth);
        // The published address of a `tailscale-only` app (registry feed) follows
        // the setting and the last observed tailnet name; refresh the feed.
        if (hadPrivateIngress) await this.reconcileAppRegistry();
        await this.assertRunningAfterUp(deployment, action, [], logBoth, secondUp, true);
        nextStatus = 'running';
        nextLifecycle = 'active';
      }

      this.tsInvalidate(deploymentId);
      if (output) await logBoth('info', output);
      await ctx.setProgress(90);

      deployment.status = nextStatus;
      deployment.lifecycleState = nextLifecycle;
      deployment.lastUpdated = new Date().toISOString();
      delete deployment.waitingOn;
      this.deployments.set(deploymentId, deployment);
      await this.persistDeployment(deployment);
      // Re-materialized the enforce way, or taken down: nothing of it is left on `hola` (#848).
      this.clearIsolationNotice(deploymentId);
      // `compose up` succeeded: the identity record may now name this release
      // as the running one, and the env record its env (hola#658).
      if (nextStatus === 'running') await this.confirmInstanceMarkers(deployment);
      if (nextStatus === 'running') await this.reconcileMcpAfterJob(deployment, logBoth);

      // App-set / status changed → refresh the registry feed for consumers.
      await this.reconcileAppRegistry();

      await logBoth('info', `Deployment action '${action}' completed`);
      if (action === 'deploy') await this.applyImageRetention(deployment, logBoth);
      return true;
    } catch (error) {
      // Deferred by the SSO gate before anything ran: the job is queued again
      // and the record already says why (#774). Not a failure.
      if (error instanceof JobDeferredError) throw error;
      // Force-deleted while the job ran (it stops at its next cancellation
      // checkpoint, e.g. after the SSO wait): writing the record back would
      // resurrect the deployment the operator just removed.
      if (!this.deployments.has(deploymentId)) throw error;
      this.tsInvalidate(deploymentId);
      deployment.status = 'error';
      deployment.lastUpdated = new Date().toISOString();
      delete deployment.waitingOn;
      this.deployments.set(deploymentId, deployment);
      await this.persistDeployment(deployment);
      await logBoth(
        'error',
        `Deployment action '${action}' failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (action === 'deploy' && !reachedUp) await this.revertUnstartedPromote(deployment, ctx.payload, logBoth);
      // Still on `hola` after the failure: retried (a migration restart) or reported, never silent (#848).
      await this.reviewIsolationAfterFailure(deployment, action, ctx.payload, error).catch((err) => {
        this.logger.warn('Could not review network isolation after a failed job', {
          deploymentId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
      throw error;
    }
  }

  /**
   * The post-condition of every job that brings an app up (#849): `compose up`
   * returning is not proof that the app runs. A container can be stopped under
   * it (a stop the previous server started, finishing after this job's `up`),
   * or crash at once. So the job is completed only when at least one container
   * of the project runs and so does every service in `expected` (for a restart,
   * the services that ran before it); otherwise it fails, naming what is not
   * running, and the deployment reads `error` instead of `running`. A Docker
   * that cannot be asked right after a successful `up` is not evidence either
   * way: that is logged and the job stands.
   *
   * Before failing, the same `compose up` runs once more and the check is
   * made again (#854). After an interrupted recreate, the first `up` can exit
   * 0 having removed the old container and left the replacement the cut-short
   * one created unstarted (Docker Compose v5.7.1 does); the second one starts
   * the app. A job makes this check twice: right after its `up`, before
   * anything wires the app (auth setup execs into it, private ingress probes
   * it), and at its end. `secondUp` is shared by both, so the second `up` runs
   * at most once per job. Once the wiring has run (`wired`), a second `up`
   * reconciles the platform attachments again. The retry is logged as a
   * warning naming the reason; it is only reached after an `up` that
   * succeeded (a failed `up` fails the job before this check), and never in a
   * job cancelled meanwhile (a force-delete flags it so): that `up` would
   * start an app the operator is removing.
   */
  private async assertRunningAfterUp(
    deployment: EnhancedDeploymentDetail,
    action: string,
    expected: readonly string[],
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
    secondUp: SecondComposeUp,
    wired: boolean,
  ): Promise<void> {
    const first = await this.notRunningAfterUp(deployment, action, expected, logBoth);
    if (first === undefined) return;
    if (secondUp.ran) throw new Error(`${first} Check the app's logs, then start it again.`);
    if (secondUp.isCancelled()) throw new JobCancelledError();
    await logBoth(
      'warn',
      `${first} Running \`compose up\` once more: after an interrupted recreate, the first \`up\` can exit 0 ` +
        `having started nothing.`,
    );
    secondUp.ran = true;
    const again = await secondUp.run();
    if (!again.success) await logBoth('warn', `The second \`compose up\` failed: ${shortCause(again.output)}`);
    else if (wired) await this.reconcilePlatformAttachments(deployment.id, logBoth);
    const second = await this.notRunningAfterUp(deployment, action, expected, logBoth);
    if (second === undefined) {
      await logBoth('info', `The second \`compose up\` started the app: its containers are running.`);
      return;
    }
    throw new Error(`${second} Check the app's logs, then start it again.`);
  }

  /**
   * What {@link assertRunningAfterUp} checks, once: `undefined` when the app
   * runs (or Docker cannot be asked, which is logged), else what is not running.
   */
  private async notRunningAfterUp(
    deployment: EnhancedDeploymentDetail,
    action: string,
    expected: readonly string[],
    logBoth: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<string | undefined> {
    let containers: ComposeHealthContainer[];
    try {
      containers = await this.dockerService.composeHealth(this.projectName(deployment.id));
    } catch (error) {
      await logBoth(
        'warn',
        `Could not check that the app's containers are running after the ${action} (${shortCause(error)}).`,
      );
      return undefined;
    }
    const isUp = (c: ComposeHealthContainer) => c.state === 'running' || c.state === 'restarting';
    const down = expected.filter((name) => !containers.some((c) => c.name === name && isUp(c)));
    if (containers.some(isUp) && down.length === 0) return undefined;
    const states = containers.length
      ? containers.map((c) => `${c.name}: ${c.status || c.state}`).join(', ')
      : 'no containers';
    const what = down.length
      ? `${down.join(', ')} ${down.length === 1 ? 'is' : 'are'} not running`
      : "none of the app's containers is running";
    return `The ${action} finished, but ${what} (${states}).`;
  }

  /** Derive the Traefik routing rule for a deployment's active release. Carries the
   *  forward-auth middleware (if provisioned) so the gate survives restart/reconcile. */
  private routingRuleFor(deployment: EnhancedDeploymentDetail): ReturnType<RoutingService['generateRule']> {
    const releaseId = this.actingReleaseId(deployment);
    const release = releaseId ? this.releases.get(releaseId) : undefined;
    const port = release?.ports?.[0]?.container;
    const rule = this.routingService.generateRule({
      deploymentId: deployment.id,
      appName: deployment.app,
      subdomain: deployment.subdomain,
      port,
    });
    // Every route-producing path (activate, reconcile at startup, the
    // forward-auth re-emit, a restart) comes through here, so this is where a
    // `tailscale-only` deployment's route is decided ONCE (#596). The host is
    // still reserved (`held`), but nothing is emitted for it.
    if (!hasTraefikRoute(deployment.tailscaleIngress)) return { ...rule, held: true };
    const middleware = deployment.metadata.auth?.middleware;
    // Large-upload lane (spec 015, hola#623): the active release's declaration,
    // never a host-wide default. routing.ts decides whether the lane exists.
    const largeUploads = release?.metadata?.largeUploads === true ? { largeUploads: true } : {};
    return middleware ? { ...rule, forwardAuth: middleware, ...largeUploads } : { ...rule, ...largeUploads };
  }

  async healthCheck(): Promise<ServiceHealth> {
    try {
      // Check if we can access storage and create deployment directory
      await this.storageService.ensureDir('deployments');
      return { healthy: true, lastCheck: new Date() };
    } catch (error) {
      return {
        healthy: false,
        lastCheck: new Date(),
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /** Rehydrate deployments, releases, and the active-release pointer from storage. */
  protected override async loadFromStorage(): Promise<void> {
    // The F06 fence is dropped even on a host with nothing to rehydrate — an
    // empty host has no pre-existing legacy install by definition, and writing
    // the marker now is what guarantees a deployment created afterwards can
    // never be mistaken for one. (See `migrateLegacyAppsDataGrants`.)
    if (!(await this.storageService.fileExists('deployments'))) {
      await this.migrateLegacyAppsDataGrants();
      await this.migrateLegacyElevatedGrants();
      // An empty host still starts the gateway and publishes (or withholds) the MCP route: a first
      // deployment would otherwise find an MCP runtime that was never started.
      this.isolationStartup = this.startNetworkIsolation();
      return;
    }

    let ids: string[];
    try {
      ids = await this.storageService.listDir('deployments');
    } catch {
      return;
    }

    for (const deploymentId of ids) {
      const metaPath = `deployments/${deploymentId}/metadata.json`;
      if (!(await this.storageService.fileExists(metaPath))) {
        continue;
      }
      try {
        const deployment = JSON.parse(await this.storageService.readFileAsString(metaPath)) as EnhancedDeploymentDetail;

        // Load every release for this deployment.
        const releasesDir = `deployments/${deploymentId}/releases`;
        if (await this.storageService.fileExists(releasesDir)) {
          for (const releaseId of await this.storageService.listDir(releasesDir)) {
            const relPath = `${releasesDir}/${releaseId}/metadata.json`;
            if (await this.storageService.fileExists(relPath)) {
              const release = JSON.parse(await this.storageService.readFileAsString(relPath)) as Release;
              this.releases.set(release.id, release);
            }
            // Releases written before #735 got the process umask (usually
            // 0644). Best effort: a failure must not stop the load, and a
            // release without a manifest on disk has nothing to restrict.
            await chmod(
              this.storageService.resolveHolaPath(releasesDir, releaseId, 'manifest.json'),
              RELEASE_MANIFEST_MODE,
            ).catch((err: unknown) => {
              if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return;
              this.logger.warn('Could not restrict a release manifest', {
                deploymentId,
                releaseId,
                error: err instanceof Error ? err.message : String(err),
              });
            });
          }
        }

        // The `current` pointer is authoritative for the active release.
        const pointerPath = `deployments/${deploymentId}/current`;
        if (await this.storageService.fileExists(pointerPath)) {
          deployment.currentReleaseId = (await this.storageService.readFileAsString(pointerPath)).trim();
        }

        this.deployments.set(deploymentId, deployment);
      } catch (error) {
        this.logger.warn('Failed to rehydrate deployment; skipping', {
          deploymentId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // One-shot, and deliberately HERE (F06): the deployments in the map at this
    // instant are exactly the ones that existed before this server started, which
    // is the whole definition of "pre-existing install". Runs before routing
    // reconcile only because it is part of rehydrating a record's meaning; it
    // touches no routing state.
    await this.migrateLegacyAppsDataGrants();
    // Same fence, same reasoning, for elevated container permissions (spec 012).
    await this.migrateLegacyElevatedGrants();

    // Spec 014 US4: settle deployments a restart interrupted mid-operation,
    // re-arm a backup prepare left open, and schedule the one post-boot
    // health pass. Housekeeping: none of it may stop the server loading.
    // A promote made with `autoStart: false` has no job to settle it (#792).
    await this.settlePointerMoveIntents();
    await this.pinIncompletePointerMoveMarks();
    await this.reconcileInterruptedDeployments().catch((err) => {
      this.logger.warn('Startup reconciliation failed', { error: err instanceof Error ? err.message : String(err) });
    });
    await this.rearmOpenPrepare().catch((err) => {
      this.logger.warn('Could not re-arm an open backup prepare', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    this.scheduleBootHealthPass();

    // Rebuild Traefik routing from the persisted active deployments.
    const rules = Array.from(this.deployments.values())
      .filter((d) => d.currentReleaseId)
      .map((d) => this.routingRuleFor(d));
    await this.routingService.reconcile(rules);

    this.logger.info('Rehydrated deployments from storage', { count: this.deployments.size });

    // NOT awaited: migration restarts go through `executeAction`, which awaits
    // the load this method is part of; Docker calls must not hold up boot.
    this.isolationStartup = this.startNetworkIsolation();
  }

  private isolationStartup: Promise<void> = Promise.resolve();

  /** Resolves once the boot-time isolation pass (attach + migration restarts) has run. */
  networkIsolationStarted(): Promise<void> {
    return this.isolationStartup;
  }

  /**
   * Boot-time half of spec 012 (FR-004/FR-006/FR-007): attach the platform to
   * every app's own network, move apps whose containers sit on the wrong side of
   * the isolation mode by queueing one restart each (a restart re-materializes),
   * and keep re-attaching periodically so a recreated Traefik heals (SC-004).
   * Never throws: a Docker hiccup at boot must not stop the server starting.
   */
  private async startNetworkIsolation(): Promise<void> {
    const { mode, warning } = this.isolation;
    if (warning) this.logger.warn(warning);
    if (mode === 'legacy') {
      this.logger.warn(
        'HOLA_APP_NETWORK_ISOLATION=legacy: apps join the shared hola network and can reach each other and the platform directly. ' +
          'Use it only to roll back spec 012 network isolation.',
      );
    }
    this.logger.info('App network isolation', { mode });
    // Under `legacy` no deployment claims a network, so this detaches the platform from
    // every app network: rolled-back apps are reached over `hola` again.
    await this.reconcileEveryDeployment();
    await this.queueIsolationMigrations();
    if (mode === 'enforce') this.platformAttachments.start(attachIntervalMs(), () => this.reconcileEveryDeployment());
    // The gateway's first apply comes after the first chained pass, so what it serves is what is attached.
    try {
      await this.mcpRuntime?.start();
    } catch (error) {
      this.logger.warn('The MCP runtime did not start', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    await this.reconcileMcpRoute();
  }

  /**
   * Queue one restart for each deployment on the wrong side of the mode.
   *
   * Under `legacy`: a running, routed deployment with no container on `hola`.
   *
   * Under `enforce`: a deployment with a container still on `hola` that a
   * restart takes off it (#848). Which ones are restarted depends on the status:
   *  - `running`: always, as before (any container of it on `hola` counts);
   *  - `error`: when a container of it is RUNNING there. Its last job failed —
   *    typically a migration restart that timed out against SSO — and the old
   *    containers kept serving on the shared network. A restart is what the
   *    failed job was doing, and is retried with a bound
   *    ({@link reviewIsolationAfterFailure});
   *  - `stopped`: never. The operator stopped it, and a stop removes its
   *    containers (`compose down`); a container of it running on `hola` was
   *    started outside Hola, and starting the app is not ours to decide. It is
   *    reported instead (`networkIsolation.notInForce` and a warning). The
   *    same goes for an `error` left by a stop that failed (its lifecycle state
   *    still reads `stopped`): the operator asked for the app to be down;
   *  - `installing`/`updating`: a job is moving it (reconciliation settles the
   *    others first) and re-materializes it the enforce way; if that job fails,
   *    its failure is reviewed like any other.
   * An exited container on `hola` exposes nothing and is moved by the app's next
   * start, so it only counts for a running deployment, as before.
   *
   * Idempotent across boots (a moved app is skipped).
   *
   * A pre-012 package can join `hola` through its OWN compose (`external` /
   * `name: hola`), which no render undoes. Such a service is not counted: a
   * restart cannot move it, and counting it restarted the app on every boot
   * (#667). The app is still restarted once while any OTHER service is on
   * `hola` — what an older render attached there, which the restart removes.
   */
  private async queueIsolationMigrations(): Promise<void> {
    let onNetwork: NetworkContainer[];
    try {
      onNetwork = await this.dockerService.containersOnNetwork('hola');
    } catch (error) {
      this.logger.warn('Could not list containers on the hola network; no isolation migration queued', {
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    for (const deployment of this.deployments.values()) {
      if (!deployment.currentReleaseId) continue;
      // A stop the previous server started is still running (#849): the
      // deployment's status is not decided yet, so neither is whether it must
      // move. Decide once the stop has finished, under either mode.
      const settling = this.stopSettles.get(deployment.id);
      if (settling) {
        void settling.then(() => this.recheckIsolation(deployment.id));
        continue;
      }
      if (await this.resumeInterruptedMigration(deployment)) continue;
      if (this.isolation.mode === 'enforce') await this.moveOffHola(deployment, onNetwork);
      else await this.rejoinHola(deployment, onNetwork);
    }
  }

  /**
   * The `legacy` half of {@link queueIsolationMigrations} for one deployment:
   * a running, routed deployment with no container on `hola` is restarted so
   * it joins it again.
   */
  private async rejoinHola(deployment: EnhancedDeploymentDetail, onNetwork: NetworkContainer[]): Promise<void> {
    if (deployment.status !== 'running') return;
    const project = this.projectName(deployment.id);
    if (onNetwork.some((c) => c.project === project) || !hasTraefikRoute(deployment.tailscaleIngress)) return;
    try {
      await this.queueAction(deployment, 'restart', 'isolation-migration');
      this.logger.info('Queued a restart to apply the network isolation mode', {
        deploymentId: deployment.id,
        mode: this.isolation.mode,
      });
    } catch (error) {
      this.logger.warn('Could not queue the isolation migration restart', {
        deploymentId: deployment.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The `enforce` half of {@link queueIsolationMigrations} for one deployment,
   * given every container on `hola`: queue the restart that moves it, or say
   * why isolation is not in force for it. Also what a retry runs (#848).
   */
  private async moveOffHola(deployment: EnhancedDeploymentDetail, onNetwork: NetworkContainer[]): Promise<void> {
    const project = this.projectName(deployment.id);
    const ofApp = onNetwork.filter((c) => c.project === project);
    const live = ofApp.filter((c) => LIVE_CONTAINER_STATES.has(c.state));
    // Only a running deployment counts an exited container (see queueIsolationMigrations).
    const counted = deployment.status === 'running' ? ofApp : live;
    if (counted.length === 0) {
      this.clearIsolationNotice(deployment.id);
      return;
    }
    const moves = await this.holaServicesARestartMoves(deployment, new Set(counted.map((c) => c.service)));
    if (moves.length === 0) {
      this.clearIsolationNotice(deployment.id);
      return;
    }
    const liveMoves = moves.filter((s) => live.some((c) => c.service === s));
    // A stop that failed reads `error` but keeps the stop's lifecycle state: the
    // operator asked for the app to be down, and a restart would start it.
    if (deployment.status === 'error' && deployment.lifecycleState === 'stopped') {
      const message =
        `The last stop of this app failed, and containers of ${liveMoves.join(', ')} are still running on the shared ` +
        `hola network, so network isolation is not in force for them. Hola does not start an app that was being ` +
        `stopped: stop it again (hola stop ${deployment.id}), or start it (hola start ${deployment.id}) to move it ` +
        `to its own network.`;
      await this.noteIsolationNotInForce(deployment.id, liveMoves, message, { log: 'warn' });
      return;
    }
    if (deployment.status === 'stopped') {
      const message =
        `This app is stopped, but containers of ${liveMoves.join(', ')} are running on the shared hola network ` +
        `(started outside Hola), so network isolation is not in force for them. Hola does not start a stopped app: ` +
        `stop those containers, or start the app (hola start ${deployment.id}) to move it to its own network.`;
      await this.noteIsolationNotInForce(deployment.id, liveMoves, message, { log: 'warn' });
      return;
    }
    if (deployment.status !== 'running' && deployment.status !== 'error') {
      // A job is moving it; its outcome is reviewed (reviewIsolationAfterFailure).
      return;
    }
    const attempt = this.isolationAttempts.get(deployment.id) ?? 1;
    this.isolationAttempts.set(deployment.id, attempt);
    const wasError = deployment.status === 'error';
    const why = wasError
      ? `This app is in error and containers of ${moves.join(', ')} are still running on the shared hola network`
      : `Containers of ${moves.join(', ')} are still on the shared hola network`;
    const queuedMessage = `${why}; a restart that moves it to its own network is queued (attempt ${attempt} of ${ISOLATION_MIGRATION_ATTEMPTS}).`;
    // Record the notice BEFORE queueing: the restart can finish, and clear it,
    // before `queueAction` returns. Recording it afterwards would leave a
    // running, re-materialized app reporting a restart that already happened.
    await this.noteIsolationNotInForce(deployment.id, moves, queuedMessage);
    try {
      await this.queueAction(deployment, 'restart', 'isolation-migration');
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      this.logger.warn('Could not queue the isolation migration restart', {
        deploymentId: deployment.id,
        error: cause,
      });
      await this.noteIsolationNotInForce(
        deployment.id,
        moves,
        `Containers of ${moves.join(', ')} are still on the shared hola network, and the restart that moves them ` +
          `could not be queued (${cause}). Restart the app (hola restart ${deployment.id}) to move it.`,
        { log: 'warn' },
      );
      return;
    }
    this.logger.info('Queued a restart to apply the network isolation mode', {
      deploymentId: deployment.id,
      mode: this.isolation.mode,
      ...(wasError ? { status: 'error' } : {}),
      attempt,
    });
    // Only log here: the notice was recorded before queueing, and the restart
    // may already have cleared it.
    if (wasError) {
      this.logger.warn('Network isolation is not in force for an app', {
        deploymentId: deployment.id,
        services: moves,
        message: queuedMessage,
      });
      await this.loggingService.logDeployment(deployment.id, 'warn', queuedMessage).catch(() => undefined);
    }
  }

  /**
   * Queue again an isolation-migration restart the last server restart cut
   * short, when it left the app down. Startup reconciliation reads such an
   * app `error` (#849: nobody stopped it), and nothing else would bring it
   * back: the migration pass moves only an app it finds on the wrong side of
   * the mode, and an `error` app with no container running is on neither, and
   * boot heal restarts only apps recorded `running`. The interrupted restart
   * was the platform's, queued to apply the mode, and so was the switch that
   * cut it short (a round trip of the mode within seconds catches the app
   * whose shutdown is slowest), so finishing it is the platform's job too. An
   * operator's interrupted restart is still left to the operator. Once per
   * interrupted job; true when a restart was queued.
   */
  private async resumeInterruptedMigration(deployment: EnhancedDeploymentDetail): Promise<boolean> {
    if (!this.interruptedMigrations.delete(deployment.id)) return false;
    // Running again (the containers came back), or stopped since: the usual pass decides.
    if (deployment.status !== 'error' || deployment.lifecycleState === 'stopped') return false;
    const message =
      'The isolation migration restart the server restart interrupted left the app down; it is queued again to ' +
      `apply the ${this.isolation.mode} isolation mode.`;
    try {
      await this.queueAction(deployment, 'restart', 'isolation-migration');
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      this.logger.warn('Could not queue the interrupted isolation migration restart again', {
        deploymentId: deployment.id,
        error: cause,
      });
      await this.loggingService
        .logDeployment(
          deployment.id,
          'error',
          `The isolation migration restart the server restart interrupted left the app down, and it could not be ` +
            `queued again (${cause}). Start the app (hola start ${deployment.id}).`,
        )
        .catch(() => undefined);
      return false;
    }
    this.logger.warn('Queued an interrupted isolation migration restart again', {
      deploymentId: deployment.id,
      mode: this.isolation.mode,
    });
    await this.loggingService.logDeployment(deployment.id, 'warn', message).catch(() => undefined);
    return true;
  }

  /** Look at `hola` again for one deployment and move it, or report it (#848, #849). */
  private async recheckIsolation(deploymentId: string): Promise<void> {
    const deployment = this.deployments.get(deploymentId);
    if (!deployment?.currentReleaseId) return;
    if (await this.resumeInterruptedMigration(deployment)) return;
    try {
      const onNetwork = await this.dockerService.containersOnNetwork('hola');
      if (this.isolation.mode === 'enforce') await this.moveOffHola(deployment, onNetwork);
      else await this.rejoinHola(deployment, onNetwork);
    } catch (error) {
      this.logger.warn('Could not check whether an app is still on the hola network', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * After a lifecycle job failed under `enforce` (#848): if the app still has a
   * container running on `hola` that a restart would move, isolation is not in
   * force for it, and that must not end silently. A failed isolation-migration
   * restart is retried, at most {@link ISOLATION_MIGRATION_ATTEMPTS} attempts
   * in all, with a growing delay; past that, and for any other failed job (an
   * operator's restart, a deploy, a stop — never retried as a restart, which
   * would start the app being stopped), the record says so and names the
   * cause. The SSO gate's deferral (#774) is not a failure and never gets here.
   */
  private async reviewIsolationAfterFailure(
    deployment: EnhancedDeploymentDetail,
    action: string,
    payload: Record<string, unknown>,
    error: unknown,
  ): Promise<void> {
    if (this.isolation.mode !== 'enforce' || action === 'delete') return;
    if (!deployment.currentReleaseId || !this.deployments.has(deployment.id)) return;
    let onNetwork: NetworkContainer[];
    try {
      onNetwork = await this.dockerService.containersOnNetwork('hola');
    } catch (err) {
      this.logger.warn('Could not check whether a failed app is still on the hola network', {
        deploymentId: deployment.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    const project = this.projectName(deployment.id);
    const live = onNetwork.filter((c) => c.project === project && LIVE_CONTAINER_STATES.has(c.state));
    const moves = live.length
      ? await this.holaServicesARestartMoves(deployment, new Set(live.map((c) => c.service)))
      : [];
    if (moves.length === 0) {
      this.clearIsolationNotice(deployment.id);
      return;
    }
    const cause = shortCause(error);
    const onHola = `Network isolation is not in force for this app: containers of ${moves.join(', ')} are still running on the shared hola network`;
    if (action === 'stop') {
      // Never retried as a restart: that would start the app the operator is stopping.
      await this.noteIsolationNotInForce(
        deployment.id,
        moves,
        `${onHola}, because the stop failed (${cause}). Stop the app again (hola stop ${deployment.id}) once the ` +
          `cause is fixed.`,
        { log: 'warn' },
      );
      return;
    }
    if (deferrableReasonOf(action, payload) !== 'isolation-migration') {
      await this.noteIsolationNotInForce(
        deployment.id,
        moves,
        `${onHola}, because the ${action} failed before it moved them (${cause}). ` +
          `Restart the app (hola restart ${deployment.id}) once the cause is fixed.`,
        { log: 'warn' },
      );
      return;
    }
    const attempt = this.isolationAttempts.get(deployment.id) ?? 1;
    if (attempt >= ISOLATION_MIGRATION_ATTEMPTS) {
      await this.noteIsolationNotInForce(
        deployment.id,
        moves,
        `${onHola}: the restart that moves them failed ${attempt} times (last: ${cause}), and is not retried ` +
          `again. Restart the app (hola restart ${deployment.id}) once the cause is fixed.`,
        { log: 'error' },
      );
      return;
    }
    const delayMs = ISOLATION_MIGRATION_RETRY_MS * 2 ** (attempt - 1);
    this.isolationAttempts.set(deployment.id, attempt + 1);
    await this.noteIsolationNotInForce(
      deployment.id,
      moves,
      `${onHola}: the restart that moves them failed (attempt ${attempt} of ${ISOLATION_MIGRATION_ATTEMPTS}: ${cause}). ` +
        `It is retried in ${Math.round(delayMs / 1000)} s.`,
      { log: 'warn' },
    );
    const timer = this.isolationRetryScheduler(() => {
      void this.retryIsolationMigration(deployment.id, delayMs);
    }, delayMs);
    timer.unref?.();
  }

  /** The delayed retry of a failed isolation-migration restart (#848). */
  private async retryIsolationMigration(deploymentId: string, delayMs: number): Promise<void> {
    try {
      await this.ensureLoaded();
      if (!this.deployments.has(deploymentId)) return;
      // Another job is moving it: look again once that one has had its turn.
      if (this.jobService.isDeploymentBusy(deploymentId)) {
        const timer = this.isolationRetryScheduler(() => {
          void this.retryIsolationMigration(deploymentId, delayMs);
        }, delayMs);
        timer.unref?.();
        return;
      }
      await this.recheckIsolation(deploymentId);
    } catch (error) {
      this.logger.warn('The isolation migration retry failed', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Record, log and write to the deployment log why isolation is not in force for an app (#848). */
  private async noteIsolationNotInForce(
    deploymentId: string,
    services: string[],
    message: string,
    opts: { log?: 'warn' | 'error' } = {},
  ): Promise<void> {
    const since = this.isolationNotices.get(deploymentId)?.since ?? new Date().toISOString();
    this.isolationNotices.set(deploymentId, { services: [...services].sort(), since, message });
    const level = opts.log;
    if (!level) return;
    this.logger.warn('Network isolation is not in force for an app', { deploymentId, services, message });
    await this.loggingService.logDeployment(deploymentId, level, message).catch(() => undefined);
  }

  /** The app was re-materialized (or is gone): drop what {@link noteIsolationNotInForce} recorded. */
  private clearIsolationNotice(deploymentId: string): void {
    this.isolationNotices.delete(deploymentId);
    this.isolationAttempts.delete(deploymentId);
  }

  /**
   * Of the services of `deployment` found on `hola`, those a restart under
   * `enforce` takes off it: every one its active release's own compose does not
   * join to `hola`. A release compose that cannot be read counts them all (a
   * restart is what the operator would otherwise have to ask for). The ones the
   * package keeps there itself are logged: isolation is not in force for them.
   */
  private async holaServicesARestartMoves(
    deployment: EnhancedDeploymentDetail,
    onHola: ReadonlySet<string>,
  ): Promise<string[]> {
    let own = new Set<string>();
    try {
      const src = `deployments/${deployment.id}/releases/${deployment.currentReleaseId}/compose-override.yml`;
      own = servicesOnHolaByOwnDeclaration(await this.storageService.readFileAsString(src));
    } catch (error) {
      this.logger.warn('Could not read the active release compose; assuming a restart moves the app off hola', {
        deploymentId: deployment.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const kept = [...onHola].filter((s) => own.has(s));
    if (kept.length) {
      this.logger.warn(
        'App joins the shared hola network through its own compose; a restart cannot isolate it. It is isolated once an upgrade drops that network.',
        {
          deploymentId: deployment.id,
          services: kept,
        },
      );
    }
    return [...onHola].filter((s) => !own.has(s));
  }

  /**
   * Record, once ever on this host, the elevated permissions pre-existing
   * installs already use (spec 012, US2) — so the deploy-time gate does not
   * break a running Gitea runner on upgrade of the PLATFORM. Same fence as
   * `migrateLegacyAppsDataGrants`: marker first, then stamps, and a marker that
   * cannot be written migrates nothing (fail closed).
   *
   * What is recorded is a fact, not a consent: `legacyElevated` names the
   * release it was observed on and is honoured only while the install runs that
   * release (`heldElevated`). The next app upgrade asks for consent.
   */
  private async migrateLegacyElevatedGrants(): Promise<void> {
    const markerPath = `config/${LEGACY_ELEVATED_MIGRATION_FILE}`;
    if (await this.storageService.fileExists(markerPath)) return;

    const stamps: Array<{ deployment: EnhancedDeploymentDetail; legacy: LegacyElevatedGrants }> = [];
    for (const deployment of this.deployments.values()) {
      if (!deployment.currentReleaseId || deployment.grantedElevated?.length || deployment.legacyElevated) continue;
      try {
        const manifest = await this.readActiveManifest(deployment);
        const ingress = manifest?.ingressService ?? deployment.app;
        const grants = new Map<string, { type: ElevatedPermissionType; service: string }>();
        // Escalation was honoured from the declaration alone before spec 012.
        for (const d of declaredElevatedGrants(manifest?.security, ingress)) {
          if (d.type === 'allow-privilege-escalation') grants.set(d.id, { type: d.type, service: d.service });
        }
        // `privileged` was honoured from the compose alone (#522).
        const compose = await this.readRuntimeCompose(deployment.id);
        for (const service of compose ? privilegedServices(compose) : []) {
          grants.set(`privileged:${service}`, { type: 'privileged', service });
        }
        if (grants.size) {
          stamps.push({
            deployment,
            legacy: {
              releaseId: deployment.currentReleaseId,
              grants: [...grants.values()],
              migratedAt: new Date().toISOString(),
            },
          });
        }
      } catch {
        // Unknown is not "grant it": an unreadable manifest migrates nothing.
      }
    }

    try {
      await this.storageService.writeFile(
        markerPath,
        JSON.stringify(
          {
            migration: 'spec-012-legacy-elevated',
            completedAt: new Date().toISOString(),
            migrated: stamps.map(({ deployment, legacy }) => ({ id: deployment.id, app: deployment.app, ...legacy })),
          },
          null,
          2,
        ) + '\n',
      );
    } catch (error) {
      this.logger.error(
        'Could not persist the legacy elevated-permission migration marker; migrating nothing. ' +
          'A pre-existing privileged install will be refused at its next start until an administrator grants it.',
        error as Error,
        { markerPath },
      );
      return;
    }

    for (const { deployment, legacy } of stamps) {
      deployment.legacyElevated = legacy;
      deployment.grantHistory = [
        ...(deployment.grantHistory ?? []),
        ...legacy.grants.map((g) => ({
          at: legacy.migratedAt,
          action: 'legacy-migrated' as const,
          grant: `${g.type}:${g.service}`,
          releaseId: legacy.releaseId,
          note: 'In use before consent was required; honoured until the next upgrade.',
        })),
      ];
      try {
        await this.persistDeployment(deployment);
        this.logger.warn(
          'Recorded pre-existing elevated permissions as a legacy grant (spec 012); the next upgrade will ask for consent',
          {
            deploymentId: deployment.id,
            grants: legacy.grants,
          },
        );
      } catch (error) {
        delete deployment.legacyElevated;
        this.logger.error('Failed to persist a legacy elevated grant', error as Error, { deploymentId: deployment.id });
      }
    }
  }

  /**
   * Migrate pre-existing `consumes: apps-data` installs into an explicit,
   * recorded legacy grant — once, ever, on this host (F06).
   *
   * **Why a migration and not a deletion.** Materialisation used to honour the
   * ADR 0002 declaration straight off the active manifest. Deleting that outright
   * is the safest thing for a host with no such install and the worst thing for a
   * host with one: a backup tool would lose its view of every app's data on its
   * next restart — not with an error, but by quietly capturing an empty set. A
   * backup that stops covering things without saying so is the failure the whole
   * contract model exists to prevent, so the access is carried forward. What is
   * NOT carried forward is the ability to ask for it: the declaration stops being
   * self-service and becomes a fact recorded about installs that already had it.
   *
   * **Why the marker, not just the per-record condition.** The record-level test
   * ("no stamp, and the active manifest declares the capability") is not by
   * itself sound across restarts: a deployment created by this server could
   * *become* legacy-declaring later — `promote` switches the active release and
   * has no consent step of its own — and the next boot would then stamp it,
   * handing it the privilege with nobody asked. The marker makes the migration a
   * single point in this host's history rather than a rule that keeps applying,
   * which is precisely the difference between migrating and re-opening the hole.
   *
   * **Order: marker first, then stamps.** The marker is written *before* any
   * record is touched, so a crash mid-migration can never produce a second pass.
   * Failing that way costs an unmigrated install its mount (loudly logged,
   * recoverable by re-installing under consent); failing the other way would hand
   * out privilege. For a fix whose whole subject is unconsented privilege, the
   * first is the acceptable failure.
   *
   * Idempotent three times over: the marker short-circuits before any manifest is
   * read, a stamped record is skipped, and the stamp it writes is the same value
   * it would compute again.
   */
  private async migrateLegacyAppsDataGrants(): Promise<void> {
    const markerPath = `config/${LEGACY_GRANT_MIGRATION_FILE}`;
    // Cheap exit on every boot but the first: no manifest reads, no writes.
    if (await this.storageService.fileExists(markerPath)) return;

    const candidates: EnhancedDeploymentDetail[] = [];
    for (const deployment of this.deployments.values()) {
      if (deployment.legacyGrantedPrivileges?.length) continue;
      // An unreadable/corrupt manifest must not migrate anything: `consumes` is
      // unknown, and "unknown" is not "grant it". The deployment's own operating
      // paths still fail loudly on the same file.
      const consumes = await this.readActiveConsumes(deployment).catch(() => [] as string[]);
      if (consumes.includes(APPS_DATA_CAPABILITY)) candidates.push(deployment);
    }

    try {
      await this.storageService.writeFile(
        markerPath,
        JSON.stringify(
          {
            migration: LEGACY_GRANT_MIGRATION_ID,
            completedAt: new Date().toISOString(),
            migrated: candidates.map((d) => ({ id: d.id, app: d.app, privileges: LEGACY_APPS_DATA_PRIVILEGES })),
          },
          null,
          2,
        ) + '\n',
      );
    } catch (error) {
      // Fail CLOSED: without a durable marker the migration could run again on a
      // later boot, and a later boot is exactly when a record that was not
      // pre-existing could qualify. Nothing is stamped, so nothing is granted.
      this.logger.error(
        'Could not persist the legacy apps-data migration marker; skipping the migration entirely. ' +
          'Any pre-existing `consumes: apps-data` install will lose its apps-root mount until it is re-installed under an explicit grant.',
        error as Error,
        { markerPath, candidates: candidates.map((d) => d.id) },
      );
      return;
    }

    if (candidates.length === 0) return;

    for (const deployment of candidates) {
      deployment.legacyGrantedPrivileges = [...LEGACY_APPS_DATA_PRIVILEGES];
      try {
        await this.persistDeployment(deployment);
        this.logger.warn(
          'Migrated a pre-existing `consumes: apps-data` install into an explicit legacy grant (F06). ' +
            "It keeps its read-only view of every app's data, which nobody was ever asked to consent to — " +
            're-install it under `provides: backup@1` to put that under consent, or uninstall it to withdraw the access.',
          {
            deploymentId: deployment.id,
            app: deployment.app,
            legacyGrantedPrivileges: deployment.legacyGrantedPrivileges,
          },
        );
      } catch (error) {
        // The stamp lives on the persisted record; an in-memory-only stamp would
        // silently evaporate on the next boot with the marker already down.
        delete deployment.legacyGrantedPrivileges;
        this.logger.error(
          'Failed to persist the legacy apps-data grant for a pre-existing install (F06); it will lose its apps-root mount. ' +
            'Re-install it under an explicit `backup@1` grant to restore the access.',
          error as Error,
          { deploymentId: deployment.id, app: deployment.app },
        );
      }
    }
  }

  /**
   * Enforce single-instance-by-default (#246), now per app AND PUBLISHED
   * channel (#428, #431): reject installing an app that already has a
   * deployment, unless its manifest opts into multiples
   * (`multiInstance: true`), no existing copy follows this channel AND the
   * catalog publishes a version of the app on it, or the caller passes the
   * per-install override. Operates on the rehydrated in-memory map. Global-capability
   * bolt-ons (backup → apps-data, homepage → app-registry) assume one
   * instance, so the override is "you know what you're doing" — it still
   * requires a distinct subdomain, which onBeforeCreate validates separately.
   *
   * Returns the reason a second copy was permitted (data-model.md "Instance
   * reason"): `channel` takes precedence over `operator-override` even when
   * both would have worked (clarification Q1) — the channel difference is
   * what actually permitted it, so that's what's recorded.
   *
   * `restoreCandidateId` does not change the VERDICT (#493) — a restore choice
   * never implies `allowMultiple`, precisely because the source keeps running
   * — it only makes the refusal explain itself: on the restore path this guard
   * fires for every single-instance app, so a refusal that mentioned only
   * "already installed" answered a question the operator did not ask.
   */
  protected override assertInstanceAllowed(
    appId: string,
    multiInstance?: boolean,
    allowMultiple?: boolean,
    channel: string = STABLE_CHANNEL,
    channelPublished?: boolean,
    restoreCandidateId?: string,
  ): InstanceReason | undefined {
    if (multiInstance) return undefined;
    const existing = [...this.deployments.values()].filter((d) => d.app === appId);
    if (existing.length === 0) return undefined;
    const sameChannelCopy = existing.find((d) => (d.channel ?? STABLE_CHANNEL) === channel);
    // A channel differentiates a second copy only when the catalog actually
    // PUBLISHES this app on it (#431). Otherwise any invented name
    // (`--channel banana`) would resolve the newest stable version through the
    // stable floor (FR-003) and count as a distinct channel — an unlimited
    // `--allow-multiple` with a nicer label, defeating the guard that the
    // singleton bolt-ons (backup's apps-data, homepage's app-registry) rely on.
    // Fail-closed: `channelPublished` is a draft-time fact and is absent
    // whenever it couldn't be established (catalog unavailable, install-by-ref,
    // a pre-#431 manifest), which reads here as "not published".
    if (!sameChannelCopy && channelPublished === true) return 'channel';
    if (allowMultiple) return 'operator-override';

    // The copy the structured conflict names (spec 005, data-model.md
    // "Already-installed conflict", research.md R5): the copy already on the
    // requested channel when one exists, else the OLDEST live copy by
    // `metadata.createdAt` — NOT `existing[0]` / Map iteration order, which is
    // rehydration order after a restart, not install age.
    // A record whose `createdAt` is missing or unparseable sorts LAST rather
    // than winning by NaN comparison (every `<` against NaN is false, which
    // would silently degrade the rule to "whatever Map order put first").
    const createdAtOf = (d: EnhancedDeploymentDetail) => {
      const t = new Date(d.metadata?.createdAt ?? '').getTime();
      return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
    };
    const namedCopy =
      sameChannelCopy ?? existing.reduce((oldest, d) => (createdAtOf(d) < createdAtOf(oldest) ? d : oldest));
    const details = {
      code: 'ALREADY_INSTALLED',
      existing: { id: namedCopy.id, name: namedCopy.name, channel: namedCopy.channel ?? STABLE_CHANNEL },
      channelPublished: channelPublished === true,
      // Restore context (#493), ADDED to the spec-005 shape rather than
      // repurposing any of it — the top-level `CONFLICT` code and
      // `details.code` are what existing clients parse, and they are
      // untouched. Present only when this refused install was restoring, so
      // the non-restore refusal is byte-identical to what spec 005 shipped.
      //
      // `candidateIsExisting` separates the two honest sentences a client can
      // say: the copy in the way IS the source being restored from (the
      // ordinary local-restore case — "this will be a second live copy
      // alongside the source"), or it is some other copy (a provider-held
      // capture restored onto a host that already runs the app). Comparing
      // ids is enough: a provider candidate id is `<deployment>:<capture>`
      // and can never equal a deployment id.
      ...(restoreCandidateId
        ? { restore: { candidateId: restoreCandidateId, candidateIsExisting: restoreCandidateId === namedCopy.id } }
        : {}),
    };

    // Messages are surface-neutral (contracts/api.md): they name the existing
    // copy but carry no CLI flag or dashboard label — SC-003. The wizard/CLI
    // build their own actions from `details`, not by parsing this string.
    if (!sameChannelCopy) {
      throw new ConflictError(
        `'${appId}' is already installed as '${namedCopy.name}'. Channel '${channel}' has no versions published for this app, ` +
          `so it does not count as a separate channel.`,
        details,
      );
    }
    throw new ConflictError(
      `'${appId}' is already installed as '${namedCopy.name}' and follows '${channel}'. This app is single-instance.`,
      details,
    );
  }

  /**
   * Enforce one provider per contract per host (spec 004, ADR 0004 §10), before
   * any deployment state is created and before the consent check. For each
   * app-provided ref this install declares, scan the SAME live deployment set
   * `assertInstanceAllowed` just counted (the rehydrated in-memory map — no new
   * persistence) and refuse if another deployment already provides it.
   *
   * Creation-only: `promote`/`rollback`/restart never call `createFromDraft`, so
   * a provider's own upgrade or rollback can never trip this — there is no path
   * for it to "see itself" here.
   */
  protected override async assertProviderAllowed(provides: string[] | undefined, appId: string): Promise<void> {
    const appProvided = (provides ?? []).filter((ref) => parseContractRef(ref)?.providerKind === 'app');
    if (appProvided.length === 0) return;

    // One pass over the deployments, not one per ref: `readDeploymentContracts`
    // reads a manifest AND parses the release compose (for the coverage
    // judgement), so re-reading it per declared ref would multiply the cost of
    // every install by the number of contracts the app provides.
    for (const deployment of this.deployments.values()) {
      const contracts = await this.readDeploymentContracts(deployment);
      for (const ref of appProvided) {
        if (contracts.provides?.includes(ref)) {
          throw new ConflictError(
            `'${appId}' provides ${ref}, which '${deployment.name}' (deployment ${deployment.id}) already provides. ` +
              `A contract has one provider per host; uninstall it first.`,
            { code: 'PROVIDER_EXISTS', contract: ref, existing: { id: deployment.id, name: deployment.name } },
          );
        }
      }
    }
  }

  /** The materialized compose of a deployment, or `undefined` when it has none yet. */
  private async readRuntimeCompose(deploymentId: string): Promise<string | undefined> {
    const path = `deployments/${deploymentId}/runtime/docker-compose.yml`;
    if (!(await this.storageService.fileExists(path))) return undefined;
    return this.storageService.readFileAsString(path);
  }

  /**
   * Create the renamed networks of an app that still has old ones, before the
   * `up` that moves it (#741, `prepareRenamedNetworks`): Compose v5 otherwise
   * removes the old network itself during that `up`, and fails the `up` when a
   * container it does not manage still runs on it. Never fails the caller: a
   * network not created here is left to Compose, as before.
   */
  private async prepareRenamedProjectNetworks(
    deploymentId: string,
    composeDir: string,
    projectName: string,
    plan: LegacyNetworkPlan,
    jobLog: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    if (!plan.unknown && plan.networks.length === 0) return;
    try {
      const compose = await this.readRuntimeCompose(deploymentId);
      if (!compose) return;
      const resolved = await this.dockerService.composeConfig(
        composeDir,
        projectName,
        await this.composeProfiles(deploymentId),
      );
      if (!resolved.success) {
        await jobLog(
          'warn',
          'Could not resolve the compose to create the renamed networks; Compose creates them during the start.',
        );
        return;
      }
      const r = await prepareRenamedNetworks(
        this.dockerService,
        resolved.config,
        compose,
        deploymentId,
        projectName,
        plan,
      );
      if (r.created.length > 0)
        await jobLog('info', `Created the renamed networks ${r.created.join(', ')} ahead of the start.`);
      for (const s of r.skipped) {
        await jobLog(
          'warn',
          `Did not create the renamed network ${s.network} ahead of the start (${s.reason}); Compose creates it during the start.`,
        );
      }
    } catch (error) {
      this.logger.warn('Could not create the renamed project networks', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Does the next `up` have to move this app off its pre-rename networks? Only
   * while a container of a CURRENT service is still attached to one (or when
   * Docker cannot be asked); leftovers of removed services and foreign containers
   * never force a recreate (see `legacy-networks.ts`).
   */
  private async planLegacyMove(deploymentId: string): Promise<LegacyNetworkPlan> {
    try {
      const compose = await this.readRuntimeCompose(deploymentId);
      if (!compose) return { migrating: false, unknown: false, networks: [] };
      return await planLegacyNetworks(
        this.dockerService,
        compose,
        deploymentId,
        this.projectName(deploymentId),
        this.deployments.get(deploymentId)?.selectedProfiles,
      );
    } catch (error) {
      this.logger.warn('Could not plan the move to renamed networks; assuming it is needed', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { migrating: true, unknown: true, networks: [] };
    }
  }

  /**
   * Remove the `<project>_<net>` networks an app used before its networks were
   * renamed to sort ahead of `hola` (`isolateProjectNetworks`, #622). Compose
   * creates the renamed network on the next `up` and never removes the old one.
   * Only reached after a successful `up` or `down`. NEVER removes a network while
   * any container, in any state, still references it, and removes nothing when
   * Docker cannot be asked. A network kept for leftover containers is reported
   * in the job log with their names and how to clear them (Hola does not remove
   * them: they are the operator's, and removing a container can orphan its
   * anonymous volumes). Never fails the caller.
   */
  private async removeLegacyProjectNetworks(
    deploymentId: string,
    jobLog?: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
  ): Promise<void> {
    try {
      const compose = await this.readRuntimeCompose(deploymentId);
      if (!compose) return;
      const r = await cleanupLegacyNetworks(
        this.dockerService,
        compose,
        deploymentId,
        this.projectName(deploymentId),
        this.deployments.get(deploymentId)?.selectedProfiles,
      );
      if (r.unknown) this.logger.warn('Could not check the old project networks; removed none', { deploymentId });
      for (const k of r.kept) {
        const message = describeKeptNetwork(k);
        this.logger.warn(message, { deploymentId, network: k.network });
        await jobLog?.('warn', message).catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn('Could not remove legacy project networks', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async warnHolaNameCollisions(
    deployment: EnhancedDeploymentDetail,
    rawCompose: string,
    ingressService: string,
    isProvider: boolean,
    jobLog?: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => Promise<void>,
    platformAndRoutingOnly = false,
  ): Promise<void> {
    try {
      const names = holaNetworkNames(rawCompose, {
        ingressService,
        ingressAttached: hasTraefikRoute(deployment.tailscaleIngress),
        providerAttached: isProvider,
        skipServices: [CONTAINER_LOGS_PROXY_SERVICE],
        routingAlias: deployment.id,
        onLegacyNetwork: platformAndRoutingOnly ? false : (await this.planLegacyMove(deployment.id)).migrating,
      });
      const collisions = findHolaAliasCollisions(
        names,
        await this.otherHolaNames(deployment.id, !platformAndRoutingOnly),
      );
      for (const c of platformAndRoutingOnly ? releaseRefusals(collisions) : collisions) {
        const message = describeAliasCollision(c, `'${deployment.name}' (deployment ${deployment.id})`);
        this.logger.warn(message, { deploymentId: deployment.id, name: c.name, kind: c.kind, severity: c.severity });
        // Also into the job's own log, where the operator watching the
        // upgrade or restart sees it. Never fails the job.
        await jobLog?.('warn', message).catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn('Could not check the hola network names', {
        deploymentId: deployment.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * The names a deployment's ACTIVE release puts on `hola`, from its staged
   * compose and manifest. `undefined` when there is no readable compose (a
   * record that predates staging): an unreadable neighbour is never grounds to
   * refuse an install.
   */
  private async holaNamesOf(
    deployment: EnhancedDeploymentDetail,
    withExposure = true,
  ): Promise<HolaNetworkNames | undefined> {
    const releaseId = this.actingReleaseId(deployment);
    if (!releaseId) return undefined;
    const path = `deployments/${deployment.id}/releases/${releaseId}/compose-override.yml`;
    try {
      if (!(await this.storageService.fileExists(path))) return undefined;
      const raw = await this.storageService.readFileAsString(path);
      const manifest = await this.readActiveManifest(deployment);
      const brokered = (await this.readActiveGrantedContracts(deployment)).some(
        (ref) => parseContractRef(ref)?.shape === 'brokered',
      );
      return holaNetworkNames(raw, {
        ingressService: manifest?.ingressService ?? deployment.app,
        ingressAttached: hasTraefikRoute(deployment.tailscaleIngress),
        providerAttached: brokered,
        skipServices: [CONTAINER_LOGS_PROXY_SERVICE],
        routingAlias: deployment.id,
        // Exposure only grades the shared-network kinds; `releaseRefusals`
        // does not read it, so those callers skip asking Docker.
        onLegacyNetwork: withExposure ? (await this.planLegacyMove(deployment.id)).migrating : false,
      });
    } catch (err) {
      this.logger.warn('Cannot read the names this deployment puts on the hola network', {
        deploymentId: deployment.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return undefined;
    }
  }

  /** Every live deployment other than `exceptId`, with the names it puts on `hola`. */
  private async otherHolaNames(exceptId?: string, withExposure = true): Promise<OtherDeploymentNames[]> {
    const others: OtherDeploymentNames[] = [];
    for (const d of this.deployments.values()) {
      if (d.id === exceptId) continue;
      const names = await this.holaNamesOf(d, withExposure);
      if (names) others.push({ id: d.id, name: d.name, names });
    }
    return others;
  }

  /**
   * Refuse a NEW install whose names collide on `hola` with the platform or with
   * an installed app, in the two directions that put a lookup at the wrong
   * container (#622). Creation-only, like `assertProviderAllowed`: a
   * deployment that is already installed is never refused on restart,
   * promote or rollback (those only log a warning, in `materializeCompose`),
   * so a collision that predates this check cannot start failing a running app.
   * Same-name front doors on both sides are not a refusal.
   */
  protected override async assertHolaNetworkNamesAvailable(
    artifacts: FinalizedArtifacts | null,
    appId: string,
  ): Promise<void> {
    const compose = artifacts?.composeOverride;
    if (!compose) return;
    const manifest = artifacts?.manifest;
    let names: HolaNetworkNames;
    try {
      names = holaNetworkNames(compose, {
        ingressService: manifest?.ingressService ?? appId,
        ingressAttached: true,
        providerAttached: (manifest?.provides ?? []).some((ref) => parseContractRef(ref)?.shape === 'brokered'),
        skipServices: [CONTAINER_LOGS_PROXY_SERVICE],
      });
    } catch {
      return; // unparseable compose is refused by its own, earlier checks
    }
    const collisions = findHolaAliasCollisions(names, await this.otherHolaNames());
    for (const c of collisions.filter((x) => x.severity === 'warn')) {
      this.logger.warn(describeAliasCollision(c, `'${appId}'`), { appId, name: c.name, kind: c.kind });
    }
    const refused = collisions.filter((x) => x.severity === 'refuse');
    if (refused.length > 0) throw nameCollisionError(`'${appId}' cannot be installed`, `'${appId}'`, refused);
    // The draft was validated at finalize; the DNS-name rules are re-applied
    // here so an install never depends on that having happened.
    assertComposeDnsNames(compose, `'${appId}' cannot be installed`);
  }

  /**
   * A promote's new release, or a rollback's target, judged against the
   * platform and every other deployment, in both isolation modes: under
   * `enforce` platform containers join this app's network, so a platform name
   * or another deployment's routing name would make name resolution there
   * ambiguous. Refused at request time, before anything
   * is staged or moved. A staged release that has no compose file is left to
   * the deploy job, which refuses it; an unreadable one throws.
   */
  protected override async assertReleaseDnsNamesAllowed(
    deploymentId: string,
    release: ReleaseNamesSource,
  ): Promise<void> {
    const deployment = this.requireDeployment(deploymentId);
    let compose: string | undefined;
    let manifest: FinalizedManifest | undefined;
    if (release.kind === 'artifacts') {
      compose = release.compose;
      manifest = release.manifest;
    } else {
      const path = `deployments/${deploymentId}/releases/${release.releaseId}/compose-override.yml`;
      if (!(await this.storageService.fileExists(path))) return;
      compose = await this.storageService.readFileAsString(path);
      manifest = await this.readReleaseManifest(deploymentId, release.releaseId);
    }
    if (!compose) return;
    const subject = `'${deployment.name}' (deployment ${deploymentId})`;
    const opts: HolaNetworkNameOptions = {
      ingressService: manifest?.ingressService ?? deployment.app,
      ingressAttached: hasTraefikRoute(deployment.tailscaleIngress),
      providerAttached: (manifest?.provides ?? []).some((ref) => parseContractRef(ref)?.shape === 'brokered'),
      skipServices: [CONTAINER_LOGS_PROXY_SERVICE],
      routingAlias: deploymentId,
    };
    let names: HolaNetworkNames | undefined;
    try {
      names = holaNetworkNames(compose, opts);
    } catch {
      names = undefined; // unparseable: the validator below and the deploy job refuse it
    }
    if (names) {
      const refused = releaseRefusals(findHolaAliasCollisions(names, await this.otherHolaNames(deploymentId, false)));
      if (refused.length > 0) throw nameCollisionError(`${subject} cannot run this release`, subject, refused);
    }
    assertComposeDnsNames(compose, `${subject} cannot run this release`);
  }

  protected override async onBeforeCreate(deploymentId: string, app: string, subdomain: string): Promise<void> {
    // Reject a reserved (core route) or malformed subdomain up front. The `taken`
    // case falls through to validateRule below, whose conflict message names the
    // owning deployment.
    const availability = await this.routingService.checkSubdomain(subdomain);
    if (!availability.available && availability.reason !== 'taken') {
      throw new ConflictError(
        availability.reason === 'reserved'
          ? `Subdomain '${subdomain}' is reserved by a core Hola route`
          : `Subdomain '${subdomain}' is not a valid DNS label`,
      );
    }
    const rule = this.routingService.generateRule({ deploymentId, appName: app, subdomain });
    const conflicts = await this.routingService.validateRule(rule);
    if (conflicts.length > 0) {
      throw new ConflictError(conflicts.map((c) => c.message).join('; '));
    }
  }

  protected override async onActiveReleaseChanged(deploymentId: string): Promise<void> {
    const deployment = this.deployments.get(deploymentId);
    if (!deployment) return;
    const rule = this.routingRuleFor(deployment);
    // Avoid a brief unauthenticated window: if the app must be gated by forward-auth
    // but the gate hasn't been provisioned yet (first deploy — no middleware on the
    // rule), defer route activation to completeAuthWiring after the deploy job
    // provisions it. Re-deploys/restarts already carry the persisted middleware, so
    // they activate immediately with the gate.
    if (!rule.forwardAuth && !rule.held) {
      const auth = await this.readActiveAuth(deployment);
      if (auth?.mode === 'forward-auth' || auth?.fallback === 'forward-auth') {
        this.logger.info('Deferring route activation until forward-auth is provisioned', { deploymentId });
        return;
      }
    }
    await this.routingService.activateRoute(rule);
  }

  protected override async onDeploymentRemoved(deploymentId: string): Promise<void> {
    await this.routingService.deactivateRoute(deploymentId);
    // The contract-scoped token's lifetime is the install's (ADR 0004 §6). Revoke
    // before anything else can fail: a credential that outlives the app it was
    // minted for is the one thing here that stays dangerous after the containers
    // are gone.
    await this.contractTokens?.revoke(deploymentId);
    // restore@1's published index is scoped to the publishing provider install
    // (spec 008, FR-025a): an uninstalled provider can serve nothing, so its
    // index must not outlive it — discarded unconditionally (a no-op if this
    // deployment never published one).
    await this.restoreIndex.discard(deploymentId);
    // The removed app drops out of the registry feed for remaining consumers.
    await this.reconcileAppRegistry();
    // Deletion has no further `deployment_update` (the record is gone), so it
    // needs its own event or the Apps/Deployments lists never learn about it
    // short of a hard refresh.
    this.eventBus?.emit({ type: 'deployment_deleted', data: { deploymentId } });
  }

  /**
   * Run `docker compose down` for a deployment in-line during delete.
   *
   * A failure now THROWS (F09), aborting the uninstall before anything is
   * removed. It used to warn "continuing with teardown" and proceed to delete
   * the storage tree and the app data root — with a live database potentially
   * still holding those files open. `force` keeps the old tolerance as an
   * explicit operator decision.
   *
   * Absence is not failure: `docker compose down` exits 0 for a project with
   * nothing running, so an already-stopped app uninstalls normally. What it
   * does NOT tolerate is a missing compose file, which the real implementation
   * reports as an error — hence the `fileExists` check below, so a deployment
   * whose runtime directory was already cleaned up is still removable without
   * `force`.
   *
   * Unlike the lifecycle job, it never touches/persists the deployment record,
   * so it cannot leave an `error` tombstone for a record that is being removed.
   */
  protected override async teardownContainers(deploymentId: string, options?: { force?: boolean }): Promise<void> {
    const runtimeDir = this.runtimeDir(deploymentId);
    if (!(await this.storageService.fileExists(`${runtimeDir}/docker-compose.yml`))) {
      this.logger.info('No compose file to tear down during delete', { deploymentId });
      return;
    }
    // Carry the install's active profiles (#162) so `down` removes profiled
    // services too rather than orphaning them.
    const profiles = await this.composeProfiles(deploymentId);
    await this.detachPlatformAttachments(deploymentId);
    const res = await this.dockerService.composeDown(runtimeDir, this.projectName(deploymentId), profiles);
    if (res.success) {
      await this.removeLegacyProjectNetworks(deploymentId);
      return;
    }
    if (options?.force) {
      this.logger.warn('compose down failed during a FORCED delete; removing anyway (containers may be orphaned)', {
        deploymentId,
        output: res.output,
      });
      return;
    }
    throw new Error(res.output);
  }

  protected override async onDeprovision(deployment: EnhancedDeploymentDetail): Promise<void> {
    const auth = deployment.metadata.auth;
    if (!auth) {
      // No provisioned ref recorded. Provisioning may have created Authentik
      // objects and then thrown before persisting the ref (#346 Defect 2), which
      // would otherwise strand them permanently — uninstall couldn't ever remove
      // them. Best-effort clean up by the deterministic names derived from the
      // app's DECLARED auth mode (read from the manifest, still available here).
      const declared = await this.readActiveAuth(deployment);
      if (!declared) return;
      const modes: AuthMode[] = [];
      if (declared.mode !== 'none') modes.push(declared.mode);
      if (declared.fallback === 'forward-auth' && declared.mode !== 'forward-auth') modes.push('forward-auth');
      if (modes.length === 0) return;
      const results = await Promise.allSettled(
        modes.map((mode) =>
          this.provisioner.deprovision({ deploymentId: deployment.id, appName: deployment.app, mode }),
        ),
      );
      const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed) throw failed.reason;
      return;
    }
    // Tear down both refs independently: a failure deprovisioning the primary
    // must not leave the `fallback: forward-auth` provider (and its outpost
    // binding) orphaned in the auth backend. Surface the first error after both
    // attempts so the caller still sees the failure.
    const results = await Promise.allSettled([
      this.provisioner.deprovision({ deploymentId: deployment.id, ref: auth.ref }),
      auth.fallbackRef
        ? this.provisioner.deprovision({ deploymentId: deployment.id, ref: auth.fallbackRef })
        : Promise.resolve(),
    ]);
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  protected override async loadFinalizedArtifacts(draftId: string): Promise<FinalizedArtifacts | null> {
    // Throws ConflictError if the draft was never finalized.
    return this.draftService.getFinalizedArtifacts(draftId);
  }

  protected override async buildReleaseFromDraft(
    artifacts: FinalizedArtifacts | null,
    request: { draftId?: string },
    deploymentId: string,
    releaseId: string,
  ): Promise<{ app: string; version?: string; release: Release }> {
    const now = new Date().toISOString();
    const manifest = artifacts?.manifest;

    const filesChecksums: Record<string, string> = {};
    for (const f of manifest?.files ?? []) {
      filesChecksums[f.path || f.name] = f.sha256;
    }

    const release: Release = {
      id: releaseId,
      deploymentId,
      draftId: request.draftId ?? manifest?.draftId ?? '',
      status: 'creating',
      createdAt: now,
      images: [],
      ports: (manifest?.ports ?? []).map((p) => ({ host: p.host, container: p.container, protocol: p.protocol })),
      filesChecksums,
      // Spec 013: the bundle signature verdict this release was created from.
      signature: manifest?.bundleSignature,
      // Spec 023: and the attestation record of that same bundle.
      supplyChain: manifest?.bundleSupplyChain,
      // `largeUploads` (spec 015, hola#623) rides the release so routing can
      // scope the upload lane to the release that declared it.
      metadata: manifest
        ? { checksum: manifest.checksum, ...(manifest.largeUploads === true ? { largeUploads: true } : {}) }
        : undefined,
    };

    return {
      app: manifest?.appId ?? 'Unknown App',
      version: manifest?.version,
      release,
    };
  }

  protected override async ensureLayout(deploymentId: string): Promise<void> {
    const layout = await this.getDirectoryLayout(deploymentId);
    await this.storageService.ensureDir(layout.deploymentPath);
    await this.storageService.ensureDir(layout.draftsPath);
    await this.storageService.ensureDir(layout.releasesPath);
    await this.storageService.ensureDir(layout.logsPath);
  }

  /** Copy the finalized artifacts into the immutable release directory. */
  protected override async stageReleaseArtifacts(
    artifacts: FinalizedArtifacts | null,
    deploymentId: string,
    release: Release,
  ): Promise<void> {
    if (!artifacts) {
      return;
    }
    const releaseDir = `deployments/${deploymentId}/releases/${release.id}`;
    if (artifacts.composeOverride) {
      await this.storageService.writeFile(`${releaseDir}/compose-override.yml`, artifacts.composeOverride);
    }
    for (const file of artifacts.files) {
      await this.storageService.writeFile(`${releaseDir}/files/${file.uploadId}-${file.name}`, file.content);
    }
    // Persist the source manifest alongside the release for traceability.
    await this.storageService.writeFile(
      `${releaseDir}/manifest.json`,
      JSON.stringify(artifacts.manifest, null, 2),
      RELEASE_MANIFEST_MODE,
    );
  }

  /** Atomically switch the active-release pointer (storage writes are temp+rename). */
  protected override async writeCurrentPointer(deploymentId: string, releaseId: string): Promise<void> {
    await this.storageService.writeFile(`deployments/${deploymentId}/current`, releaseId);
  }

  protected override async persistDeployment(
    deployment: EnhancedDeploymentDetail,
    options: { quiet?: boolean } = {},
  ): Promise<void> {
    await this.storageService.writeFile(
      `deployments/${deployment.id}/metadata.json`,
      JSON.stringify(deployment, null, 2),
    );
    // A `quiet` write records server-derived bookkeeping that changes nothing the
    // event carries (spec 024's stored update-check notice). Emitting for it makes
    // every dashboard invalidate its deployment queries, the update check among
    // them, whose refetch writes again.
    if (options.quiet) return;
    // Every durable status change lands here, so this is the single chokepoint to
    // emit a `deployment_update` onto the global event bus (#291) — driving the
    // dashboard's live list/detail without polling.
    this.eventBus?.emit({
      type: 'deployment_update',
      data: {
        deploymentId: deployment.id,
        status: deployment.status,
        uptime: deployment.uptime,
        lastUpdated: deployment.lastUpdated,
      },
    });
  }

  protected override async persistRelease(release: Release): Promise<void> {
    await this.storageService.writeFile(
      `deployments/${release.deploymentId}/releases/${release.id}/metadata.json`,
      JSON.stringify(release, null, 2),
    );
  }

  protected override async removeStorage(deploymentId: string): Promise<void> {
    await this.storageService.deleteDir(`deployments/${deploymentId}`, true);
  }

  /**
   * Remove BOTH host-side locations an install owns under the apps bind root:
   * its data root (`<HOLA_APPS_BIND_ROOT>/<id>`) and its environment-record
   * directory (`<HOLA_APPS_BIND_ROOT>/.hola/<id>`, spec 006).
   *
   * The second is not optional tidying. The environment record carries the
   * install's resolved app env, secrets included, and lives OUTSIDE the data
   * root precisely so no app can read it (#478) — which also means a delete of
   * the data root alone would leave it behind forever, orphaning one directory
   * of secrets per app ever uninstalled.
   *
   * Both deletes are guarded to only ever act strictly *within* the apps bind
   * root — never the root itself nor any path escaping it — so a malformed id
   * can't widen the blast radius. Each no-ops when its directory doesn't exist
   * (apps with no `${HOLA_APP_DATA}` mount create neither), keeping the delete
   * path quiet for those (#341).
   *
   * Two layers to that guard, because both deletes are recursive and
   * unrecoverable:
   *  1. The id must be a single safe path segment and not the reserved marker
   *     name (`isSafeDeploymentIdSegment`). Containment alone would not catch
   *     `.hola`, which is contained and would take out EVERY install's
   *     environment record.
   *  2. Each derived path must *resolve* strictly inside the apps bind root
   *     (`isStrictlyInside`). A `startsWith(`${base}/`)` prefix test is a
   *     string comparison, not a containment proof: `<base>/..` passes it and
   *     resolves to the bind root's parent, and `<base>/.hola/../<other>`
   *     passes it and resolves onto a DIFFERENT install's data root.
   *
   * Neither is reachable from a server-minted `<slug>-<8 hex>` id, which is the
   * only kind that exists; they are asserted rather than argued because the
   * cost of being wrong here is the operator's data.
   */
  protected override async removeAppData(deploymentId: string): Promise<void> {
    const base = this.appsBindRoot();
    const insideBase = (path: string): boolean => isStrictlyInside(base, path);

    if (!isSafeDeploymentIdSegment(deploymentId)) {
      this.logger.warn('Refusing to remove app data for a deployment id that is not a single safe path segment', {
        deploymentId,
        base,
      });
      return;
    }

    const appRoot = this.appRootFor(deploymentId);
    if (!insideBase(appRoot)) {
      this.logger.warn('Refusing to remove app data outside the apps bind root', { deploymentId, appRoot, base });
    } else if (await dirHasContents(appRoot)) {
      await this.storageService.deleteDir(appRoot, true);
      this.logger.info('Removed deployment app data root', { deploymentId, appRoot });
    }

    // Independent of the data root above: an install whose data root was
    // already removed by hand must still lose its environment record.
    const envDir = this.envRecordDirFor(deploymentId);
    if (!insideBase(envDir)) {
      this.logger.warn('Refusing to remove the install environment record outside the apps bind root', {
        deploymentId,
        envDir,
        base,
      });
      return;
    }
    // Existence, not `dirHasContents`: an EMPTY env-record directory (the write
    // failed after `ensureDir`) is still an orphan under the apps bind root, and
    // unlike the data root there is no reason to preserve one.
    if (!(await this.storageService.fileExists(envDir))) return;
    await this.storageService.deleteDir(envDir, true);
    this.logger.info('Removed deployment environment record', { deploymentId, envDir });
  }
}

// ---------------------------------------------------------------------------
// Mock service: purely in-memory, seeded with sample data for tests/dev UI.
// ---------------------------------------------------------------------------

export class MockDeploymentService extends InMemoryDeploymentService {
  constructor(jobService: JobService) {
    super(jobService);
    this.logger = getLogger().child({ service: 'MockDeploymentService' });
    this.seed();
  }

  async healthCheck(): Promise<ServiceHealth> {
    return { healthy: true, lastCheck: new Date() };
  }

  /** Mock has no persisted release manifests; the upgrade flow carries no config in tests. */
  async getActiveConfig(): Promise<ActiveConfig> {
    return { appEnv: {}, systemOverrides: {}, retainedAppEnv: {} };
  }

  /** Mock has no persisted release manifests (see `getActiveConfig`); the
   *  Configuration tab's GET simply reports an empty config in tests/dev UI —
   *  but still 404s for an unknown id, consistent with every other per-
   *  deployment route (`getDeployment`, `updateDeployment`, etc.). */
  async getConfig(deploymentId: string): Promise<GetDeploymentConfigResponse> {
    this.requireDeployment(deploymentId);
    return { appEnv: [], systemOverrides: {} };
  }

  /** Seed a couple of sample deployments so list views are non-empty out of the box. */
  private seed(): void {
    const now = new Date().toISOString();
    const earlier = new Date(Date.now() - 3600000).toISOString();

    const samples: Array<{ deployment: EnhancedDeploymentDetail; release: Release }> = [
      {
        deployment: {
          id: 'seed-nextcloud',
          name: 'Nextcloud',
          app: 'nextcloud',
          icon: '☁️',
          status: 'running',
          uptime: '2d 4h',
          version: '1.0.0',
          url: 'http://localhost:8080',
          lifecycleState: 'active',
          currentReleaseId: 'seed-nextcloud-release',
          rollbackAvailable: false,
          resources: { cpu: '15%', memory: '256MB' },
          ports: ['8080:80'],
          lastUpdated: now,
          metadata: { createdAt: now, owner: 'system', tags: [] },
        },
        release: {
          id: 'seed-nextcloud-release',
          deploymentId: 'seed-nextcloud',
          draftId: 'seed-nextcloud-draft',
          status: 'active',
          createdAt: now,
          deployedAt: now,
          images: [{ name: 'nextcloud', tag: 'latest' }],
          ports: [{ host: 8080, container: 80, protocol: 'tcp' }],
          filesChecksums: {},
        },
      },
      {
        deployment: {
          id: 'seed-homeassistant',
          name: 'Home Assistant',
          app: 'homeassistant',
          icon: '🏠',
          status: 'stopped',
          lifecycleState: 'stopped',
          currentReleaseId: 'seed-homeassistant-release',
          rollbackAvailable: false,
          resources: { cpu: '0%', memory: '0MB' },
          ports: ['8123:8123'],
          lastUpdated: earlier,
          metadata: { createdAt: earlier, owner: 'system', tags: [] },
        },
        release: {
          id: 'seed-homeassistant-release',
          deploymentId: 'seed-homeassistant',
          draftId: 'seed-homeassistant-draft',
          status: 'active',
          createdAt: earlier,
          deployedAt: earlier,
          images: [{ name: 'homeassistant', tag: 'latest' }],
          ports: [{ host: 8123, container: 8123, protocol: 'tcp' }],
          filesChecksums: {},
        },
      },
    ];

    for (const { deployment, release } of samples) {
      this.deployments.set(deployment.id, deployment);
      this.releases.set(release.id, release);
    }
  }
}
