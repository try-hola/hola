/**
 * Draft Service - Phase 7
 *
 * Manages draft creation, editing, validation, and finalization.
 * Drafts are mutable until finalized into immutable releases.
 */

import type {
  Draft,
  DraftFile,
  CreateDraftRequest,
  CreateDraftResponse,
  GetDraftResponse,
  PatchDraftRequest,
  PatchDraftResponse,
  UploadDraftFileResponse,
  DeleteDraftFileResponse,
  ValidateDraftResponse,
  EnhancedPreflightResponse,
  FinalizeDraftResponse,
  AppEnvVar,
  DraftDefaults,
  AppAuthConfig,
  AppSecurityConfig,
  AppUpgradeMeta,
  AppBackupDeclaration,
  AppRestoreDeclaration,
  AppPushTarget,
  AppProfileConfig,
  AppMcpEndpoint,
  McpEndpointResolution,
  RestoreChoice,
  PreflightDraftRequest,
  InstanceCheckVerdict,
  BundleSignatureRecord,
  BundleSupplyChainRecord,
  SupersessionAssessment,
} from '@hola/shared';

import { createHash } from 'crypto';

import { STABLE_CHANNEL, withOperatorSet, withoutRedactionMarker } from '@hola/shared';
import { getLogger } from '../../lib/logger';
import {
  NotFoundError,
  ConflictError,
  ValidationError,
  DraftValidationError,
  BundleUnavailableError,
  assertValidChannelName,
} from '../../middleware/error-mapping';
import { validateComposeDocument, BASE_DOMAIN_TOKEN } from '@hola/shared/compose-validate';
import { assertPlatformCompat } from './platform-compat';
import { mergeUpgradeAppEnv, splitRestoreEnvRecord } from './upgrade-env';
import { assertNoComposeLiteralEdits, pinComposeLiteralEnv } from './compose-parser';
import { resolveSpecMcp } from './manifest-mcp';
import { assessCandidate, isOfficialRef } from './supersession';
import { isOrderedVersion } from './rollback-boundary';
import {
  deriveEnvNotCarriedKeys,
  judgeRestoreChoice,
  judgeProviderRestoreChoice,
  parseCandidateId,
  type CandidateSource,
} from './restore-candidates';
import type { HealthCheckable, ServiceHealth } from './types';
import type { StorageService } from './storage';
import type { CatalogService } from './catalog';
import type { RegistryCredentialService } from './registry-credentials';
import type { RoutingService } from './routing';
import type { DeploymentService } from './deployment';

/**
 * `draft.json` and the finalized `manifest.json` hold the draft's resolved settings, generated
 * secrets included, and a compose override may carry literal values: written owner-only, like a
 * release's `manifest.json` (#735).
 */
const DRAFT_SECRET_FILE_MODE = 0o600;

/**
 * Shape of `drafts/<id>/finalized/manifest.json` produced by `finalizeDraft`.
 * This is the deterministic, deployment-ready specification consumed by
 * `DeploymentService` when building a release.
 */
export interface FinalizedManifestFile {
  uploadId: string;
  name: string;
  kind: DraftFile['kind'];
  path?: string;
  sha256: string;
}

export interface FinalizedManifest {
  bundleSupplyChain?: BundleSupplyChainRecord;
  // Superseded-version assessment at draft time (spec 024); createFromDraft and
  // promote enforce it, and the release records the acknowledgement.
  supersession?: SupersessionAssessment;
  draftId: string;
  appId: string;
  version?: string;
  // Bundle signature verdict at draft time (spec 013); the release records it.
  bundleSignature?: BundleSignatureRecord;
  // App icon (emoji or image URL) and product display name carried from the
  // catalog so the deployment record can persist both without re-reading the
  // catalog at create time.
  icon?: string;
  displayName?: string;
  // Catalog source the app came from (defaults to `hola`) and the registry
  // credential id used to pull it — carried so the deploy lifecycle can pull the
  // runtime image from a private registry and check the right source for updates.
  source?: string;
  credentialRef?: string;
  systemOverrides: Record<string, string>;
  appEnv: AppEnvVar[];
  ports: Array<{ host?: number; container: number; protocol: 'tcp' | 'udp' }>;
  composeOverride: string;
  // App auth capability carried from the catalog manifest so the deploy
  // lifecycle can provision SSO without re-reading the bundle.
  auth?: AppAuthConfig;
  // Cross-app capabilities consumed (e.g. `app-registry`); carried so the
  // deploy lifecycle can publish the right feeds without re-reading the bundle.
  consumes?: string[];
  // Capability contract roles (ADR 0004) carried from the bundle manifest:
  // `provides` (this app performs the capability for others) drives the
  // provider's grant + scoped token, `accepts` (this app is a subject of it)
  // drives what the broker runs. Canonical `id@version` refs, already coerced
  // against the server's contract table.
  provides?: string[];
  accepts?: string[];
  // Whether the app may be installed more than once (#246); carried so
  // createFromDraft can enforce the singleton-by-default guard without re-reading
  // the bundle.
  multiInstance?: boolean;
  // Platform floor (spec 015, hola#417), carried so createFromDraft/promote can
  // refuse an incompatible version without re-reading the bundle; and the
  // large-upload declaration (hola#623), carried onto the release so routing
  // can scope the upload lane to this app. Absent ⇒ not declared (and the
  // finalize checksum is unchanged — stableStringify drops undefined).
  minHolaVersion?: string;
  largeUploads?: boolean;
  // Elevated container permissions the app requested (e.g. privilege escalation
  // for sudo); carried so the deploy lifecycle can relax the matching hardening
  // without re-reading the bundle.
  security?: AppSecurityConfig;
  // The compose service to route to / inject auth env into; carried so
  // materializeCompose targets the right service for multi-service apps.
  ingressService?: string;
  // Upgrade-safety metadata (#284 Phase 0) carried from the bundle manifest so
  // `promote` can enforce the skip-guard against this (target) version.
  upgrade?: AppUpgradeMeta;
  // Per-app pre/post-backup hooks (#121) carried from the bundle manifest so the
  // snapshot path can run them around the file capture.
  backup?: AppBackupDeclaration;
  // Data-root-relative paths `backup@1` leaves out (#705), carried so the broker
  // and the restore sequence read them without re-reading the bundle.
  backupExclude?: string[];
  // Per-backup-participation restore declarations (spec 007) carried from the
  // bundle manifest so the restore sequence can apply discards/hooks without
  // re-reading the bundle.
  restore?: AppRestoreDeclaration[];
  // Pushable directories (#409) carried from the bundle manifest so `push-targets`
  // can resolve them against the deployment's data root without re-reading the bundle.
  push?: AppPushTarget[];
  // The bundle's plural `mcp` block (spec 002, slice 02) and the finalize-time
  // verdict per endpoint. Both sit INSIDE `canonicalSpec`, so the checksum
  // covers them; both stay undefined (and so out of the checksum) for an app
  // that declares none.
  mcp?: AppMcpEndpoint[];
  mcpResolution?: Record<string, McpEndpointResolution>;
  // Optional Compose profiles (#162) carried from the bundle manifest so
  // createFromDraft can resolve the operator's enabled set against the declared
  // keys without re-reading the bundle.
  profiles?: AppProfileConfig[];
  // Release channel this manifest's version was resolved against (#428):
  // copied from the draft so `createFromDraft` needs no catalog lookup to know
  // which channel the resulting deployment should follow.
  channel?: string;
  // Whether `channel` is a channel the catalog actually publishes versions of
  // this app on (#431), decided at draft-create time and carried here so the
  // single-instance guard needs no catalog lookup either. Fail-closed: absent is
  // read as "not published" (pre-#431 manifests, install-by-ref, a draft built
  // from placeholder defaults because the catalog was unavailable).
  channelPublished?: boolean;
  // Restore-on-install choice (spec 007), carried outside `canonicalSpec`
  // beside `channel` — it names a source deployment, not deployable content,
  // and two finalizes differing only in `restoreFrom` must produce the same
  // checksum. Absent means no restore.
  restoreFrom?: RestoreChoice;
  files: FinalizedManifestFile[];
  checksum: string;
  finalizedAt: string;
}

/** Finalized manifest plus the staged file/compose contents it references. */
export interface FinalizedArtifacts {
  manifest: FinalizedManifest;
  composeOverride?: string;
  files: Array<{ uploadId: string; name: string; kind: DraftFile['kind']; path?: string; content: Buffer }>;
}

/**
 * Deterministic JSON serialization with recursively sorted object keys, so a
 * given draft specification always produces the same string (and thus the same
 * checksum) regardless of property insertion order.
 */
/** Bundle-seeded draft fields spec 015 enforces on; never settable via PATCH. */
const DRAFT_READ_ONLY_SPEC_015_KEYS = ['minHolaVersion', 'largeUploads', 'multiInstance'] as const;

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

// Temporary interface - will be replaced when ValidationService is properly integrated
interface ValidationService {
  validateDraft(draft: Draft, files?: Map<string, DraftFile & { content?: Buffer }>): Promise<ValidateDraftResponse>;
  preflightCheck(
    draft: Draft,
    files?: Map<string, DraftFile & { content?: Buffer }>,
    intended?: { name?: string; instance?: InstanceCheckVerdict },
  ): Promise<EnhancedPreflightResponse>;
}

export interface DraftService extends HealthCheckable {
  // CRUD operations
  createDraft(request: CreateDraftRequest): Promise<CreateDraftResponse>;
  getDraft(draftId: string): Promise<GetDraftResponse>;
  /** `options` is for Hola's own callers; the HTTP PATCH route never passes it (an operator's write). */
  updateDraft(draftId: string, patch: PatchDraftRequest, options?: UpdateDraftOptions): Promise<PatchDraftResponse>;
  deleteDraft(draftId: string): Promise<void>;

  // File operations
  uploadFile(
    draftId: string,
    file: { name: string; content: Buffer; kind: DraftFile['kind']; path?: string },
  ): Promise<UploadDraftFileResponse>;
  deleteFile(draftId: string, uploadId: string): Promise<DeleteDraftFileResponse>;

  // Validation operations
  validateDraft(draftId: string): Promise<ValidateDraftResponse>;
  preflightCheck(draftId: string, intended?: PreflightDraftRequest): Promise<EnhancedPreflightResponse>;

  // Finalization
  finalizeDraft(draftId: string): Promise<FinalizeDraftResponse>;
  /** Read the staged finalized artifacts for a finalized draft (for deployment creation). */
  getFinalizedArtifacts(draftId: string): Promise<FinalizedArtifacts>;

  // Internal helpers
  getDraftDefaults(appId: string, version?: string): Promise<{ env: AppEnvVar[]; defaults: DraftDefaults }>;
}

/** How `DraftService.updateDraft` treats a patch. */
export interface UpdateDraftOptions {
  /** Who is writing the patch's `appEnv` (hola#781, `EnvWriteProvenance`). Default `operator`. */
  envProvenance?: EnvWriteProvenance;
}

/**
 * Lifecycle status of a persisted draft.
 * `draft` = still mutable; `finalized` = artifacts staged for deployment.
 */
type DraftLifecycleStatus = 'draft' | 'finalized';

/**
 * On-disk draft record. Wraps the public `Draft` (the wire contract) with
 * persistence metadata that is not part of the API shape. Stored at
 * `drafts/<draftId>/draft.json`. File blob content lives separately under
 * `drafts/<draftId>/files/` and is cached in memory on demand.
 */
interface DraftRecord {
  draft: Draft;
  status: DraftLifecycleStatus;
  createdAt: string;
  updatedAt: string;
  finalizedAt?: string;
  checksum?: string;
  /** Per-upload content checksums, keyed by uploadId (used for stable finalize). */
  fileChecksums: Record<string, string>;
  /** Per-upload target deployment paths, keyed by uploadId (not part of the wire Draft). */
  filePaths: Record<string, string>;
}

/**
 * Reject a Compose override that cannot be parsed as YAML at ingestion time so
 * malformed input fails fast with a 400. Semantic issues (undefined volumes,
 * host ports, etc.) are NOT rejected here — they surface through the `/validate`
 * endpoint so the wizard can display them inline while the user iterates.
 */
function assertComposeParses(content: string, source: string): void {
  if (!content || !content.trim()) return;
  const parseErrors = validateComposeDocument(content).filter((i) => i.code === 'INVALID_YAML');
  if (parseErrors.length > 0) {
    throw new ValidationError(`Invalid compose YAML in ${source}`, { issues: parseErrors });
  }
}

/**
 * Re-impose every typed-spec field (everything but `value`) from the stored
 * draft's env rows onto an incoming PATCH's `appEnv`, so a client (web/CLI) can
 * only ever change a seeded row's `value` — never forge/strip its `type`,
 * `required`, `pattern`, etc. A row whose key has no match in the stored draft
 * (a custom/user-added var, e.g. the wizard's "Add variable" or an unknown CLI
 * `--set` key) passes through unmodified — it has no spec to protect.
 *
 * `valueRedacted` (F03) is the one field a client may send that changes the
 * OUTCOME rather than being re-imposed: it means "this row came back from a
 * read with its secret withheld, I am not supplying a value", so the stored row
 * is kept whole. Without that rule, redacting an editable surface would make
 * every save silently blank the app's secrets. The flag is stripped either way,
 * so it never reaches a persisted record.
 *
 * Edit provenance (`operatorSet`, hola#781) is set here too, per
 * `provenance` (see `EnvWriteProvenance`): never taken from what a client sent.
 *
 * Exported: `RealDeploymentService.updateDeployment` (deployment.ts) reuses the
 * exact same re-imposition semantics for a live deployment's config PATCH — a
 * client only ever owns `value` there either, never the manifest-declared spec.
 */
export function hardenAppEnv(
  storedEnv: AppEnvVar[],
  incomingEnv: AppEnvVar[],
  provenance: EnvWriteProvenance = 'operator',
): AppEnvVar[] {
  const byKey = new Map(storedEnv.map((e) => [e.key, e]));
  return incomingEnv.map((incoming) => {
    const stored = byKey.get(incoming.key);
    if (!stored) {
      // A key the operator added; a carried row keeps the mark it was carried with.
      const row = withoutRedactionMarker(incoming);
      return withOperatorSet(row, provenance === 'operator' || incoming.operatorSet === true);
    }
    if (incoming.valueRedacted) return stored;
    return withOperatorSet(
      { ...stored, value: incoming.value },
      provenance === 'operator' ? operatorEdited(stored, incoming.value) : incoming.operatorSet === true,
    );
  });
}

/**
 * Who is writing an env row set, which decides its edit provenance
 * (`AppEnvVar.operatorSet`, hola#781). `operator`: a client's PATCH (the
 * install wizard, `hola install --set`, the Configuration tab, `hola config`);
 * the mark is DERIVED — a row is marked when the write changes its value, and a
 * row already marked stays marked — and whatever the client sent for it is
 * ignored, so a client can neither claim nor shed it. `carried`: Hola carrying
 * rows forward onto a new release (the promote route, after
 * `mergeUpgradeAppEnv`), where the mark each row arrives with is the one the
 * running release held, so it is kept as given rather than inferred from a
 * value that differs from the new bundle's default only because it was carried.
 */
export type EnvWriteProvenance = 'operator' | 'carried';

/**
 * Whether an operator's write of `value` over `stored` makes the row theirs:
 * it already was, or the write changes its value. Writing back the value a row
 * already holds (the wizard and the Configuration tab send every row on save)
 * is not an edit, so an untouched harvested default stays the bundle's.
 */
function operatorEdited(stored: AppEnvVar, value: string): boolean {
  return stored.operatorSet === true || value !== stored.value;
}

/**
 * Merge a PATCH into a deployment's stored env with per-key ("PATCH") semantics
 * (issue #332), instead of the full-replace `hardenAppEnv` does for the draft
 * wizard. Keys in `upserts` are added or have their `value` replaced (spec
 * re-imposed from the stored row, exactly like `hardenAppEnv`); keys in
 * `removeKeys` are dropped; every other stored key is left untouched — so a
 * partial request no longer silently wipes the vars it omits.
 *
 * Stored order is preserved (with brand-new keys appended in `upserts` order).
 * A key that appears in both `upserts` and `removeKeys` is removed (delete wins).
 *
 * An upsert flagged `valueRedacted` supplies no value (F03) and is treated as
 * though the key had been omitted — see `hardenAppEnv` above for why. An
 * explicit `removeKeys` entry still wins over it: withholding a value on read
 * must not make a secret undeletable.
 *
 * Every write here is an operator's (the Configuration tab, `hola config`), so
 * an upsert that changes a row's value, and every added key, is marked
 * `operatorSet` (hola#781) — see `operatorEdited`.
 */
export function mergeAppEnv(storedEnv: AppEnvVar[], upserts: AppEnvVar[], removeKeys: string[] = []): AppEnvVar[] {
  const remove = new Set(removeKeys);
  const upsertByKey = new Map(upserts.map((e) => [e.key, e]));
  const storedKeys = new Set(storedEnv.map((e) => e.key));

  const result: AppEnvVar[] = [];
  // Existing rows: drop if removed, else apply an upsert's value (spec preserved).
  // A redacted upsert carries no value, so the stored row passes through whole.
  for (const stored of storedEnv) {
    if (remove.has(stored.key)) continue;
    const up = upsertByKey.get(stored.key);
    result.push(
      up && !up.valueRedacted
        ? withOperatorSet({ ...stored, value: up.value }, operatorEdited(stored, up.value))
        : stored,
    );
  }
  // Brand-new keys (not already stored), minus any also flagged for removal.
  // The operator added them, so they are theirs (hola#781).
  for (const up of upserts) {
    if (storedKeys.has(up.key) || remove.has(up.key)) continue;
    result.push(withOperatorSet(withoutRedactionMarker(up), true));
  }
  return result;
}

export class RealDraftService implements DraftService {
  private logger = getLogger().child({ service: 'DraftService' });
  private drafts = new Map<string, DraftRecord>();
  /** Lazily-populated blob content cache: draftId -> uploadId -> content. */
  private fileContents = new Map<string, Map<string, Buffer>>();
  /** One-time rehydration guard so we load persisted state at most once. */
  private loadPromise: Promise<void> | null = null;

  constructor(
    private storageService: StorageService,
    private catalogService: CatalogService,
    private validationService: ValidationService,
    // Resolves a credentialRef → registry secret for the install-by-ref path.
    // Optional so existing wiring/tests that don't need private pulls still work.
    private registryCredentials?: RegistryCredentialService,
    // Resolves the install's base domain for platform-token prefill (seed-time
    // `${HOLA_APP_HOST}`/`${HOLA_BASE_DOMAIN}` resolution). Optional so existing
    // wiring/tests that don't need prefill still work — when absent, seeded env
    // values keep the literal token (deploy-time resolution in
    // `deployment.ts`'s materializeCompose is the belt-and-braces fallback).
    private routingService?: RoutingService,
  ) {}

  /**
   * Restore-on-install (spec 007): a reference to `DeploymentService`, needed
   * to resolve/validate a restore candidate at draft-creation time (R1). NOT a
   * constructor parameter: `simple-factory.ts` constructs `drafts` BEFORE
   * `deployments` (`RealDeploymentService` takes `drafts` as an argument), so
   * threading this the normal way would be circular. Wired via this setter
   * once both exist. Optional — absent in tests/wiring that don't need
   * restore, which then simply cannot resolve a `restoreFrom` choice (see
   * `resolveRestoreChoice` below, which fails closed when it's unset).
   */
  private deploymentsService?: DeploymentService;
  setDeploymentsService(deployments: DeploymentService): void {
    this.deploymentsService = deployments;
  }

  /** Same reserved location `deployment.ts` writes the install ENVIRONMENT
   *  record to (spec 006): `<HOLA_APPS_BIND_ROOT>/.hola/<id>/env.json`, a
   *  SIBLING of every app's data root — never inside it (#478). Restore-on-
   *  install (spec 007) reads the SAME record from here; the constants are
   *  duplicated rather than imported because `deployment.ts`'s copies are
   *  private implementation details of its own write path (research R17).
   */
  private restoreEnvRecordPath(candidateId: string): string {
    const root = (process.env.HOLA_APPS_BIND_ROOT?.trim() || '/srv/hola/apps').replace(/\/+$/, '');
    return `${root}/.hola/${candidateId}/env.json`;
  }

  /**
   * Whether `candidateId` may be interpolated into {@link restoreEnvRecordPath}.
   *
   * The path is ABSOLUTE, and `RealStorageService.resolveStoragePath` passes
   * absolute paths through unchecked by design (the apps bind root lives
   * outside the data dir), so the containment proof has to happen here. Since
   * spec 008 a candidate id may be `<providerDeploymentId>:<captureId>` where
   * `captureId` is a string the PROVIDER published — untrusted, app-supplied
   * data. A local deployment id is `<slug>-<8 hex>` and never contains a
   * separator; anything else is refused rather than resolved.
   */
  private static isSafeEnvRecordKey(candidateId: string): boolean {
    return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(candidateId) && !candidateId.includes('..');
  }

  /**
   * Read a restore candidate's environment record. `null` when absent,
   * unparseable, or malformed — carrying nothing is a legitimate candidate
   * state (`carriesEnv: false`), never a draft-creation failure (FR-008).
   */
  private async readRestoreEnvRecord(
    candidateId: string,
  ): Promise<{ env: Record<string, string>; operatorSet: Set<string> } | null> {
    if (!RealDraftService.isSafeEnvRecordKey(candidateId)) return null;
    const path = this.restoreEnvRecordPath(candidateId);
    if (!(await this.storageService.fileExists(path))) return null;
    try {
      const raw = JSON.parse(await this.storageService.readFileAsString(path)) as {
        env?: unknown;
        operatorSet?: unknown;
      };
      if (!raw || typeof raw.env !== 'object' || raw.env === null) return null;
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw.env as Record<string, unknown>)) {
        if (typeof v === 'string') env[k] = v;
      }
      // Which of those the operator set (hola#781). Absent in a record written
      // before Hola recorded provenance: nothing is marked, so the restore
      // (`splitRestoreEnvRecord`) and the restored install's next upgrade both
      // apply the rule for unmarked rows.
      const operatorSet = new Set<string>();
      if (Array.isArray(raw.operatorSet)) {
        for (const k of raw.operatorSet) if (typeof k === 'string' && Object.hasOwn(env, k)) operatorSet.add(k);
      }
      return { env, operatorSet };
    } catch (error) {
      this.logger.warn('Unreadable restore environment record', {
        candidateId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * The untouched harvested defaults of a restore source's active release
   * (`ActiveConfig.harvestedAppEnv`, hola#781): what `splitRestoreEnvRecord`
   * judges the source's environment record against (hola#784). `undefined`
   * when the release cannot be read: nothing is then judged untouched, so
   * every recorded value is carried, as before — a draft is never refused,
   * and an operator's value never dropped, because a manifest is unreadable.
   */
  private async restoreSourceHarvestedEnv(deploymentId: string): Promise<Record<string, string> | undefined> {
    try {
      return (await this.deploymentsService?.getActiveConfig(deploymentId))?.harvestedAppEnv;
    } catch (error) {
      this.logger.warn('Unreadable restore source release; carrying its environment record as recorded', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /**
   * Resolve and validate a `restoreFrom` choice at draft-creation time (R1):
   * the ONE place a restore choice is judged and turned into a seeded
   * `appEnv`. Reused verbatim at `createFromDraft`'s re-validation (T018) via
   * the same `validateRestoreChoice` it calls — only WHEN this runs, and
   * whether the candidate might have changed since, differs.
   *
   * Throws `ConflictError` (`details.code`, the `RESTORE_*` union) on any
   * refusal — never returns a partial/soft result, matching `PROVIDER_EXISTS`
   * / `ALREADY_INSTALLED`'s established shape (FR-037).
   */
  private async resolveRestoreChoice(
    choice: RestoreChoice,
    appId: string,
    targetVersion: string | undefined,
    upgrade: AppUpgradeMeta | undefined,
    restoreDeclarations: AppRestoreDeclaration[] | undefined,
    appEnv: AppEnvVar[],
    accepts: string[] | undefined,
  ): Promise<{ appEnv: AppEnvVar[] }> {
    if (!this.deploymentsService) {
      throw new ConflictError(
        `Cannot resolve restore source '${choice.candidateId}': the deployment registry is unavailable.`,
        { code: 'RESTORE_CANDIDATE_GONE', candidateId: choice.candidateId },
      );
    }

    // data-model.md §7 / contracts/manifest.md: "no restore@1 in accepts" is
    // NOT the same state as "restore@1 with no block" (the latter is a
    // deliberate plain-file-copy declaration; the former means nobody
    // considered restoring this app at all). Its own code, NOT the
    // install-by-ref path's `RESTORE_NOT_SUPPORTED`: the two refusals have
    // opposite remedies ("use the catalog path" vs "this app can't be
    // restored at all"), and a client keying a hint off `details.code` cannot
    // tell them apart if they share one.
    if (!(accepts ?? []).includes('restore@1')) {
      throw new ConflictError(
        `'${appId}' has not declared that it can be restored (no 'restore@1' in its manifest 'accepts').`,
        { code: 'RESTORE_NOT_ACCEPTED', appId },
      );
    }

    const requiresEnv = (restoreDeclarations ?? []).some((d) => d.requiresEnv === true);
    const envNotCarriedKeys = deriveEnvNotCarriedKeys(appEnv);

    // spec 008: the candidate id may name a provider-held capture rather than
    // a local deployment (data-model.md §6c) — provider origin weakens NONE
    // of spec 007's eligibility/skew/acknowledgement rules (FR-046), because
    // both branches below end in the same `validateRestoreChoice`.
    const parsed = parseCandidateId(choice.candidateId);
    const result =
      parsed.kind === 'deployment'
        ? judgeRestoreChoice({
            source: (await this.deploymentsService.getRestoreSource(parsed.deploymentId)) as
              CandidateSource | undefined,
            appId,
            // No deployment exists yet at draft-creation time — nothing to exclude.
            excludeDeploymentId: '',
            choice,
            targetVersion,
            meta: upgrade,
            requiresEnv,
            envNotCarriedKeys,
          })
        : judgeProviderRestoreChoice({
            ...(await this.deploymentsService.getProviderRestoreSource(
              parsed.providerDeploymentId,
              parsed.captureId,
              appId,
            )),
            providerDeploymentId: parsed.providerDeploymentId,
            queriedAppId: appId,
            choice,
            targetVersion,
            meta: upgrade,
            requiresEnv,
            envNotCarriedKeys,
          });
    if (!result.ok) {
      throw new ConflictError(result.message, { code: result.code, ...result.details });
    }

    let mergedEnv = appEnv;
    // Only a LOCAL candidate can carry configuration: the environment record
    // lives beside a deployment's data root on THIS host, and a provider-held
    // capture has no deployment here — `carriesEnv` is hard-coded `false` for
    // that origin (FR-052). Skipping the lookup outright is both the honest
    // answer and what keeps a provider-published capture id off a filesystem
    // path it has no business naming.
    if (choice.carryEnv && parsed.kind === 'deployment') {
      const carried = await this.readRestoreEnvRecord(parsed.deploymentId);
      if (carried) {
        // The upgrade's rule (hola#784): a harvested default nobody changed is
        // the source bundle's, not the operator's, so the installed bundle's
        // value applies; the operator's marks ride along with their values
        // (hola#781). See `splitRestoreEnvRecord`.
        const sourceHarvested = await this.restoreSourceHarvestedEnv(parsed.deploymentId);
        const { carried: values, harvested } = splitRestoreEnvRecord(carried.env, carried.operatorSet, sourceHarvested);
        mergedEnv = mergeUpgradeAppEnv(appEnv, values, {}, harvested, carried.operatorSet);
      }
    }

    return { appEnv: mergedEnv };
  }

  /**
   * Replace `${HOLA_BASE_DOMAIN}` in seeded env values with the install's base
   * domain — and deliberately leave `${HOLA_APP_HOST}` LITERAL (spec 015,
   * hola#624).
   *
   * The app's public host is `<subdomain>.<base>`, and the subdomain is chosen
   * per deployment (#246) from the name the operator types — which does not
   * exist yet when the draft is seeded. Resolving it here from the app id
   * stored another install's URL for every renamed install and second copy.
   * Keeping the token preserves the intent until the final name is known;
   * `materializeCompose` (compose text and `.env` values) resolves it with the
   * deployment's real `rule.host`. The wizard previews it from the name being
   * entered, and a value the operator types is never rewritten. The base
   * domain is host-independent, so resolving it early stays correct.
   */
  private resolvePlatformTokens(_appId: string, env: AppEnvVar[]): AppEnvVar[] {
    if (!this.routingService) return env;
    const baseDomain = this.routingService.baseDomain();
    return env.map((e) => {
      if (!e.value.includes(BASE_DOMAIN_TOKEN)) return e;
      return { ...e, value: e.value.replaceAll(BASE_DOMAIN_TOKEN, baseDomain) };
    });
  }

  async healthCheck(): Promise<ServiceHealth> {
    try {
      // Check if we can access storage
      await this.storageService.ensureDir('drafts');

      return {
        healthy: true,
        lastCheck: new Date(),
      };
    } catch (error) {
      return {
        healthy: false,
        lastCheck: new Date(),
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  // ---- persistence helpers -------------------------------------------------

  /** Rehydrate persisted drafts from storage exactly once. */
  private async ensureLoaded(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.loadFromStorage();
    }
    return this.loadPromise;
  }

  private async loadFromStorage(): Promise<void> {
    if (!(await this.storageService.fileExists('drafts'))) {
      return;
    }

    let ids: string[];
    try {
      ids = await this.storageService.listDir('drafts');
    } catch {
      return; // No drafts directory yet
    }

    for (const draftId of ids) {
      const recordPath = `drafts/${draftId}/draft.json`;
      if (!(await this.storageService.fileExists(recordPath))) {
        continue;
      }
      try {
        const raw = await this.storageService.readFileAsString(recordPath);
        const record = JSON.parse(raw) as DraftRecord;
        // Backfill optional sidecar maps for forward compatibility with older records.
        if (!record.fileChecksums) {
          record.fileChecksums = {};
        }
        if (!record.filePaths) {
          record.filePaths = {};
        }
        this.drafts.set(draftId, record);
      } catch (error) {
        this.logger.warn('Failed to rehydrate draft; skipping', {
          draftId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    this.logger.info('Rehydrated drafts from storage', { count: this.drafts.size });
  }

  private async persistRecord(record: DraftRecord): Promise<void> {
    await this.storageService.writeFile(
      `drafts/${record.draft.draftId}/draft.json`,
      JSON.stringify(record, null, 2),
      DRAFT_SECRET_FILE_MODE,
    );
  }

  private requireRecord(draftId: string): DraftRecord {
    const record = this.drafts.get(draftId);
    if (!record) {
      throw new Error(`Draft not found: ${draftId}`);
    }
    return record;
  }

  private blobPath(draftId: string, uploadId: string, name: string): string {
    return `drafts/${draftId}/files/${uploadId}-${name}`;
  }

  /**
   * Build the `Map<uploadId, DraftFile & { content }>` expected by the
   * validation service, loading blob content from disk into the cache as needed.
   */
  private async buildFilesMap(draftId: string): Promise<Map<string, DraftFile & { content?: Buffer }>> {
    const record = this.requireRecord(draftId);
    let cache = this.fileContents.get(draftId);
    if (!cache) {
      cache = new Map();
      this.fileContents.set(draftId, cache);
    }

    const result = new Map<string, DraftFile & { content?: Buffer }>();
    for (const file of record.draft.files) {
      let content = cache.get(file.uploadId);
      if (!content) {
        const path = this.blobPath(draftId, file.uploadId, file.name);
        if (await this.storageService.fileExists(path)) {
          content = await this.storageService.readFile(path);
          cache.set(file.uploadId, content);
        }
      }
      result.set(file.uploadId, { ...file, content });
    }
    return result;
  }

  private static sha256(content: string | Buffer): string {
    const data = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    return createHash('sha256').update(data).digest('hex');
  }

  // ---- CRUD ----------------------------------------------------------------

  async createDraft(request: CreateDraftRequest): Promise<CreateDraftResponse> {
    await this.ensureLoaded();
    const draftId = crypto.randomUUID();

    // Install-by-ref path (Slice 1): seed the draft straight from a pulled OCI
    // package instead of a catalog index entry. Shares the same pull→validate
    // primitive so the strict compose rules still apply.
    if (request.ociRef) {
      return this.createDraftFromRef(draftId, request);
    }

    if (!request.appId) throw new ValidationError('appId or ociRef is required');
    const source = request.source ?? 'hola';
    // Validate up front (#428) so a malformed channel fails before any catalog
    // call, matching INVALID_CHANNEL's other raise site (the deployment PATCH).
    const requestedChannel = assertValidChannelName(request.channel);
    this.logger.info('Creating draft', {
      draftId,
      appId: request.appId,
      version: request.version,
      source,
      channel: requestedChannel,
      credentialRef: request.credentialRef,
    });

    // A credential named on a catalog install is for the app's private RUNTIME
    // image (the bundle itself is authenticated by the source's own `auth`). It
    // rides the draft into the finalized manifest, where the deploy job reads it
    // to pull the image. Resolve it here, as install-by-ref does, so a typo or a
    // since-deleted credential fails now naming the id, not minutes later as a
    // registry auth error at `compose pull`.
    if (request.credentialRef) {
      const credentials = await this.registryCredentials?.resolve(request.credentialRef);
      if (!credentials) throw new ValidationError(`Unknown registry credential: ${request.credentialRef}`);
    }

    try {
      // Get app info from catalog (from the requested source, default `hola`)
      const app = await this.catalogService.getApp(request.appId, source);

      // Get default environment and configuration, resolved against the
      // requested channel (#428) — an explicit channel, a pinned version's
      // implied channel, or `stable`. NO_VERSION_ON_CHANNEL / VERSION_NOT_ON_CHANNEL
      // propagate from here (getDraftDefaults only soft-falls-back on "no bundle
      // at all", never on a channel mismatch).
      const defaults = await this.getDraftDefaults(request.appId, request.version, source, requestedChannel);

      // Resolve `${HOLA_BASE_DOMAIN}` in the seeded env values; `${HOLA_APP_HOST}`
      // stays literal until the deployment's host is known (spec 015 — see
      // resolvePlatformTokens). The wizard previews it from the entered name.
      let appEnv = this.resolvePlatformTokens(request.appId, defaults.env);

      // Restore-on-install (spec 007, R1): the ONLY point a restore choice is
      // ever accepted — resolved and validated (candidate exists, settled,
      // version skew judged, acknowledgements satisfied) BEFORE it can seed
      // anything. A refusal here throws (ConflictError, `details.code`) and no
      // draft is created. `name`/`subdomain` default from the candidate
      // client-side (FR-035): the wizard already holds the full
      // `RestoreCandidate` from the candidates route it read before this call
      // (the same reason that route exists at all — research R6), so nothing
      // further is echoed back here.
      if (request.restoreFrom) {
        const resolved = await this.resolveRestoreChoice(
          request.restoreFrom,
          request.appId,
          // Same fallback `draft.version` itself uses below — the catalog's
          // resolved version when it reported one, else the requested one.
          // Using only `defaults.resolvedVersion` here would read as "target
          // version unknown" whenever a test/catalog stub omits it, forcing
          // an unrelated `restore-version-unknown` acknowledgement.
          defaults.resolvedVersion ?? request.version,
          defaults.upgrade,
          defaults.restore,
          appEnv,
          defaults.accepts,
        );
        appEnv = resolved.appEnv;
      }

      // Seed the draft's compose from the catalog bundle so it can be deployed
      // without the user pasting compose. Guard it through the same parse check
      // as user-supplied compose so a bad bundle fails fast.
      const composeOverride = defaults.composeOverride ?? '';
      assertComposeParses(composeOverride, 'catalog bundle');
      // A setting the compose fixes to a literal runs with that literal, whatever a
      // restore carried for it (hola#788).
      appEnv = pinComposeLiteralEnv(appEnv, composeOverride);

      // Resolved channel (#428): the request's explicit channel, else the
      // resolved version's own channel (a pinned pre-release implies its channel
      // per FR-008), else `stable`. Always written.
      const resolvedChannel = requestedChannel ?? defaults.resolvedChannel ?? STABLE_CHANNEL;

      // Superseded-version assessment (spec 024): only for the official source,
      // from the verified scan summaries of this version and the newest one
      // eligible on its channel. A custom source keeps its own policy.
      const supersession =
        source === 'hola'
          ? await assessCandidate(this.catalogService, {
              appId: request.appId,
              version: defaults.resolvedVersion ?? request.version,
              channel: resolvedChannel,
              supplyChain: defaults.bundleSupplyChain,
            })
          : undefined;

      // Create initial draft
      const draft: Draft = {
        draftId,
        appId: request.appId,
        // Persist the concrete resolved version (catalog turned "latest"/unset into
        // a pinned release) so the finalized manifest and the deployment record
        // carry a real version — that's what the deployments list shows and what
        // update detection compares against. Fall back to the raw request only if
        // the catalog couldn't resolve one.
        version: defaults.resolvedVersion ?? request.version,
        // Catalog source the app came from (defaults to the built-in `hola`).
        source,
        credentialRef: request.credentialRef,
        icon: app.icon,
        displayName: app.name,
        systemOverrides: {},
        appEnv,
        ports: defaults.defaults.ports,
        composeOverride,
        auth: defaults.auth,
        consumes: defaults.consumes,
        provides: defaults.provides,
        accepts: defaults.accepts,
        multiInstance: defaults.multiInstance,
        minHolaVersion: defaults.minHolaVersion,
        largeUploads: defaults.largeUploads,
        security: defaults.security,
        ingressService: defaults.ingressService,
        upgrade: defaults.upgrade,
        backup: defaults.backup,
        backupExclude: defaults.backupExclude,
        restore: defaults.restore,
        push: defaults.push,
        mcp: defaults.mcp,
        profiles: defaults.profiles,
        channel: resolvedChannel,
        // Is that channel one the catalog actually publishes this app on (#431)?
        // Decided here, from the catalog read that just resolved the version, so
        // the single-instance guard never needs a catalog call at create time
        // (Constitution III). Fail-closed: `false` when the catalog didn't report
        // its channels at all — the placeholder-defaults fallback (no bundle),
        // install-by-ref, or an older/duck-typed catalog. A deployment may still
        // FOLLOW an unpublished channel and receive stable-floor offers; it just
        // isn't a free second copy of a single-instance app.
        channelPublished: defaults.channels?.includes(resolvedChannel) === true,
        bundleSignature: defaults.bundleSignature,
        bundleSupplyChain: defaults.bundleSupplyChain,
        ...(supersession ? { supersession } : {}),
        // Restore-on-install choice (spec 007), already resolved/validated
        // above. Carried unchanged onto the finalized manifest (draft.ts
        // finalizeDraft, outside canonicalSpec beside `channel`).
        restoreFrom: request.restoreFrom,
        files: [],
      };

      const now = new Date().toISOString();
      const record: DraftRecord = {
        draft,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
        fileChecksums: {},
        filePaths: {},
      };

      // Store draft (in memory + durable)
      this.drafts.set(draftId, record);
      this.fileContents.set(draftId, new Map());
      await this.storageService.ensureDir(`drafts/${draftId}`);
      await this.persistRecord(record);

      const response: CreateDraftResponse = {
        draftId,
        ...(supersession ? { supersession } : {}),
        app: {
          id: app.id,
          name: app.name,
          icon: app.icon,
        },
        // Platform-wide system variables an operator may override per-install.
        // None are defined by default (apps resolve install-specific values from
        // their bundle compose + tokens), so this is empty rather than seeded with
        // placeholder vars that don't affect the deploy.
        systemEnv: [],
        appEnv,
        defaults: defaults.defaults,
        // Surface any elevated permissions the app requested so the wizard can
        // prompt for consent before install.
        security: defaults.security,
        // The service an escalation grant without named services applies to, so
        // the wizard consents to the same `<type>:<service>` ids the server checks (spec 012).
        ...(defaults.ingressService ? { ingressService: defaults.ingressService } : {}),
        // Surface any optional Compose profiles so the wizard can render an opt-in
        // checkbox per profile (#162).
        profiles: defaults.profiles,
        // Surface the app's provider roles (ADR 0004) so the wizard can prompt for
        // consent to whatever privilege they carry. Without this the wizard can't
        // render the consent step, and the install would fail server-side with an
        // error no checkbox in the UI could resolve.
        provides: defaults.provides,
        // The bundle's declared MCP endpoints, the same block the stored draft
        // carries, so the wizard can offer its optional MCP consent without a
        // second draft read (#763).
        ...(defaults.mcp ? { mcp: defaults.mcp } : {}),
      };

      this.logger.info('Draft created successfully', { draftId, appId: request.appId });
      return response;
    } catch (error) {
      this.logger.error('Failed to create draft', error as Error, { draftId, appId: request.appId });
      throw error;
    }
  }

  /**
   * Build a draft directly from an OCI package reference (install-by-ref). The
   * bundle is pulled + validated by the same catalog primitive; a private ref is
   * authenticated with the stored credential named by `request.credentialRef`.
   * The resolved appId (a slug from the ref), source sentinel `(ref)`, and
   * credentialRef are persisted so the deploy lifecycle can pull the runtime
   * image with the same credential.
   */
  private async createDraftFromRef(draftId: string, request: CreateDraftRequest): Promise<CreateDraftResponse> {
    const ociRef = request.ociRef!;
    this.logger.info('Creating draft from OCI ref', { draftId, ociRef, credentialRef: request.credentialRef });

    // Restore-on-install (spec 007, R2): REFUSED on install-by-ref, never
    // silently ignored. A candidate's version skew is judged against catalog
    // upgrade metadata, and install-by-ref deliberately has no catalog index
    // to consult (the same reason it already fails closed on channel
    // resolution, below). Honouring the choice on the catalog path and
    // dropping it here would be exactly the silent-empty-restore failure this
    // feature exists to prevent.
    if (request.restoreFrom) {
      throw new ConflictError(
        `Cannot restore on an install-by-ref draft: no catalog index exists to judge the candidate's version against.`,
        { code: 'RESTORE_NOT_SUPPORTED' },
      );
    }

    try {
      let credentials;
      if (request.credentialRef) {
        credentials = await this.registryCredentials?.resolve(request.credentialRef);
        if (!credentials) throw new ValidationError(`Unknown registry credential: ${request.credentialRef}`);
      }

      const detail = await this.catalogService.getVersionDetailByRef(ociRef, credentials);
      const appId = detail.appId;

      const composeOverride = detail.composeOverride ?? '';
      assertComposeParses(composeOverride, 'oci bundle');

      // Resolve `${HOLA_BASE_DOMAIN}` in the seeded env values; `${HOLA_APP_HOST}`
      // stays literal (see createDraft / resolvePlatformTokens).
      const appEnv = pinComposeLiteralEnv(this.resolvePlatformTokens(appId, detail.defaultEnv), composeOverride);

      const supersession = await this.assessOfficialRef(appId, detail.version, ociRef);

      const draft: Draft = {
        draftId,
        appId,
        version: detail.version,
        source: '(ref)',
        credentialRef: request.credentialRef,
        icon: '📦',
        displayName: appId,
        systemOverrides: {},
        appEnv,
        ports: detail.defaults.ports,
        composeOverride,
        auth: detail.auth,
        consumes: detail.consumes,
        provides: detail.provides,
        accepts: detail.accepts,
        multiInstance: detail.multiInstance,
        minHolaVersion: detail.minHolaVersion,
        largeUploads: detail.largeUploads,
        security: detail.security,
        ingressService: detail.ingressService,
        upgrade: detail.upgrade,
        backup: detail.backup,
        backupExclude: detail.backupExclude,
        restore: detail.restore,
        push: detail.push,
        mcp: detail.mcp,
        profiles: detail.profiles,
        // Install-by-ref bypasses the catalog index (#428): always `stable`.
        // With no index there is no published-channel set to consult, so the
        // channel never differentiates a second copy (#431, fail-closed).
        channel: STABLE_CHANNEL,
        channelPublished: false,
        bundleSignature: detail.bundleSignature,
        bundleSupplyChain: detail.bundleSupplyChain,
        ...(supersession ? { supersession } : {}),
        files: [],
      };

      const now = new Date().toISOString();
      const record: DraftRecord = {
        draft,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
        fileChecksums: {},
        filePaths: {},
      };

      this.drafts.set(draftId, record);
      this.fileContents.set(draftId, new Map());
      await this.storageService.ensureDir(`drafts/${draftId}`);
      await this.persistRecord(record);

      this.logger.info('Draft created from ref successfully', { draftId, appId, version: detail.version });
      return {
        draftId,
        ...(supersession ? { supersession } : {}),
        app: { id: appId, name: draft.displayName ?? appId, icon: draft.icon ?? '📦' },
        systemEnv: [],
        appEnv,
        defaults: detail.defaults,
        security: detail.security,
        ...(detail.ingressService ? { ingressService: detail.ingressService } : {}),
        provides: detail.provides,
        ...(detail.mcp ? { mcp: detail.mcp } : {}),
      };
    } catch (error) {
      this.logger.error('Failed to create draft from ref', error as Error, { draftId, ociRef });
      throw error;
    }
  }

  /**
   * Spec 024 for an install by registry address: a bundle in the official
   * namespace is assessed exactly as a catalog install of the same version
   * would be. The by-ref pull is judged by the operator's root (or none), so the
   * candidate's summary is taken from a second, official-root verification of the
   * same reference; when that does not verify, there is no signed record of its
   * waived findings and no rule applies (spec 023 still governs the install).
   */
  private async assessOfficialRef(
    appId: string,
    version: string | undefined,
    ociRef: string,
  ): Promise<SupersessionAssessment | undefined> {
    // An unordered version (`latest`: a digest-pinned ref with no tag) cannot be
    // judged older than anything, so it is not worth the official re-pull.
    if (!isOrderedVersion(version) || !isOfficialRef(ociRef) || !this.catalogService.getOfficialVersionDetailByRef)
      return undefined;
    let official;
    try {
      official = await this.catalogService.getOfficialVersionDetailByRef(appId, version, ociRef);
    } catch (error) {
      this.logger.info('No official verification of the referenced bundle; superseded check has no signed data', {
        ociRef,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
    let channel = STABLE_CHANNEL;
    try {
      const listed = (await this.catalogService.getVersions(appId, 'hola')).items.find((v) => v.version === version);
      if (listed?.channel) channel = listed.channel;
    } catch {
      /* not listed: a stable reading, the strictest for owner decision 1 */
    }
    return assessCandidate(this.catalogService, { appId, version, channel, supplyChain: official.bundleSupplyChain });
  }

  async getDraft(draftId: string): Promise<GetDraftResponse> {
    await this.ensureLoaded();
    const record = this.requireRecord(draftId);
    return { ...record.draft };
  }

  async updateDraft(
    draftId: string,
    patch: PatchDraftRequest,
    options: UpdateDraftOptions = {},
  ): Promise<PatchDraftResponse> {
    await this.ensureLoaded();
    const record = this.requireRecord(draftId);
    // Only operator-editable fields survive a PATCH (spec 012, #648).
    patch = operatorDraftPatch(patch, (dropped) =>
      this.logger.warn('Ignoring read-only draft fields in PATCH', { draftId, dropped }),
    );

    // Avoid logging secret env values; log which fields changed instead.
    this.logger.info('Updating draft', { draftId, fields: Object.keys(patch) });

    // Fail fast on unparseable compose overrides set via PATCH (#13).
    if (typeof patch.composeOverride === 'string') {
      assertComposeParses(patch.composeOverride, 'composeOverride');
    }

    // A client only ever owns `value` per env row — the typed spec (type/label/
    // required/pattern/etc) is seeded from the catalog at draft-creation time and
    // must not be forgeable/droppable via PATCH. Re-impose every spec field from
    // the currently-stored row before merging the patch. Only touch `appEnv` when
    // the patch actually carries one — spreading an explicit `appEnv: undefined`
    // key into the merge below would wipe the stored env entirely.
    //
    // A setting the bundle's compose fixes to a literal cannot be changed by an
    // operator (hola#788): the literal wins over `.env`, so the value would be
    // stored and shown but never run. Hola's own writes (`carried`) are pinned
    // to the literal below instead of refused.
    if (patch.appEnv && (options.envProvenance ?? 'operator') === 'operator') {
      assertNoComposeLiteralEdits(
        record.draft.appEnv,
        patch.appEnv,
        typeof patch.composeOverride === 'string' ? patch.composeOverride : record.draft.composeOverride,
      );
    }
    const hardenedPatch: PatchDraftRequest = patch.appEnv
      ? { ...patch, appEnv: hardenAppEnv(record.draft.appEnv, patch.appEnv, options.envProvenance) }
      : patch;
    // The route hands the request body through uncast-checked, so a PATCH could
    // carry the bundle-seeded fields spec 015 enforces on. They are read-only:
    // `{"minHolaVersion": null}` would otherwise strip the platform floor before
    // finalize/create judge it, `largeUploads: true` would put any app on the
    // upload lane, and `multiInstance: true` would silence the singleton guard.
    const safePatch: Partial<Draft> = { ...hardenedPatch };
    for (const key of DRAFT_READ_ONLY_SPEC_015_KEYS) delete safePatch[key];

    // Apply patch (preserve file metadata managed by upload/delete). The
    // signature verdict is server-derived (spec 013) and never client-patchable:
    // the route passes the raw JSON body, so drop it here rather than trust the type.
    delete (safePatch as Partial<Draft> & { bundleSignature?: unknown }).bundleSignature;
    delete (safePatch as Partial<Draft> & { bundleSupplyChain?: unknown }).bundleSupplyChain;
    delete (safePatch as Partial<Draft> & { supersession?: unknown }).supersession;
    record.draft = { ...record.draft, ...safePatch };
    record.draft.appEnv = pinComposeLiteralEnv(record.draft.appEnv, record.draft.composeOverride);
    record.updatedAt = new Date().toISOString();
    this.drafts.set(draftId, record);
    await this.persistRecord(record);

    return {
      ok: true,
      draft: { ...record.draft },
    };
  }

  async deleteDraft(draftId: string): Promise<void> {
    await this.ensureLoaded();
    this.requireRecord(draftId);

    this.logger.info('Deleting draft', { draftId });

    // Remove from memory
    this.drafts.delete(draftId);
    this.fileContents.delete(draftId);

    // Remove from storage
    try {
      await this.storageService.deleteDir(`drafts/${draftId}`, true);
    } catch (error) {
      this.logger.warn('Failed to delete draft storage', {
        draftId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async uploadFile(
    draftId: string,
    file: { name: string; content: Buffer; kind: DraftFile['kind']; path?: string },
  ): Promise<UploadDraftFileResponse> {
    await this.ensureLoaded();
    const record = this.requireRecord(draftId);

    // Fail fast on unparseable compose overrides (#13).
    if (file.kind === 'composeOverride') {
      assertComposeParses(file.content.toString('utf-8'), file.name);
    }

    const uploadId = crypto.randomUUID();
    this.logger.info('Uploading file to draft', {
      draftId,
      uploadId,
      fileName: file.name,
      kind: file.kind,
      size: file.content.length,
    });

    // Persist blob first so durable state never references a missing file.
    await this.storageService.writeFile(this.blobPath(draftId, uploadId, file.name), file.content);

    // Update file metadata on the record and cache the content.
    record.draft.files = [
      ...record.draft.files,
      { uploadId, name: file.name, size: file.content.length, kind: file.kind },
    ];
    record.fileChecksums[uploadId] = RealDraftService.sha256(file.content);
    if (file.path) {
      record.filePaths[uploadId] = file.path;
    }
    record.updatedAt = new Date().toISOString();

    let cache = this.fileContents.get(draftId);
    if (!cache) {
      cache = new Map();
      this.fileContents.set(draftId, cache);
    }
    cache.set(uploadId, file.content);

    await this.persistRecord(record);

    return {
      uploadId,
      name: file.name,
      size: file.content.length,
      kind: file.kind,
    };
  }

  async deleteFile(draftId: string, uploadId: string): Promise<DeleteDraftFileResponse> {
    await this.ensureLoaded();
    const record = this.requireRecord(draftId);

    const file = record.draft.files.find((f) => f.uploadId === uploadId);
    if (!file) {
      throw new Error(`File not found: ${uploadId}`);
    }

    this.logger.info('Deleting file from draft', { draftId, uploadId, fileName: file.name });

    // Remove metadata + cached content
    record.draft.files = record.draft.files.filter((f) => f.uploadId !== uploadId);
    delete record.fileChecksums[uploadId];
    delete record.filePaths[uploadId];
    record.updatedAt = new Date().toISOString();
    this.fileContents.get(draftId)?.delete(uploadId);
    await this.persistRecord(record);

    // Remove the blob from storage
    try {
      await this.storageService.deleteFile(this.blobPath(draftId, uploadId, file.name));
    } catch (error) {
      this.logger.warn('Failed to delete file from storage', {
        draftId,
        uploadId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return { ok: true };
  }

  async validateDraft(draftId: string): Promise<ValidateDraftResponse> {
    await this.ensureLoaded();
    const record = this.requireRecord(draftId);

    this.logger.info('Validating draft', { draftId });

    try {
      // Use validation service for comprehensive checks
      const report = await this.validationService.validateDraft(record.draft, await this.buildFilesMap(draftId));

      return {
        ok: report.ok,
        errors: report.errors,
        warnings: report.warnings,
      };
    } catch (error) {
      this.logger.error('Draft validation failed', error as Error, { draftId });
      return {
        ok: false,
        errors: [
          {
            code: 'VALIDATION_FAILED',
            severity: 'error',
            message: error instanceof Error ? error.message : 'Validation failed',
          },
        ],
        warnings: [],
      };
    }
  }

  async preflightCheck(draftId: string, intended?: PreflightDraftRequest): Promise<EnhancedPreflightResponse> {
    await this.ensureLoaded();
    const record = this.requireRecord(draftId);

    this.logger.info('Running preflight check', { draftId });

    try {
      // The intended install (spec 015, hola#453): with a body, preflight
      // judges the requested name's host and asks the deployment service for
      // the single-instance verdict create would reach. Without one, today's
      // behaviour (the default name, no instance check).
      const draft = record.draft;
      const instance: InstanceCheckVerdict | undefined =
        intended && this.deploymentsService
          ? await this.deploymentsService.checkInstance(
              draft.appId,
              draft.multiInstance,
              intended.allowMultiple,
              draft.channel ?? STABLE_CHANNEL,
              draft.channelPublished,
            )
          : undefined;
      return await this.validationService.preflightCheck(
        draft,
        await this.buildFilesMap(draftId),
        intended ? { name: intended.name, instance } : undefined,
      );
    } catch (error) {
      this.logger.error('Preflight check failed', error as Error, { draftId });
      return {
        ok: false,
        checks: [
          {
            name: 'preflight',
            type: 'docker',
            status: 'fail',
            detail: error instanceof Error ? error.message : 'Preflight check failed',
          },
        ],
      };
    }
  }

  async finalizeDraft(draftId: string): Promise<FinalizeDraftResponse> {
    await this.ensureLoaded();
    const record = this.requireRecord(draftId);

    this.logger.info('Finalizing draft', { draftId });

    try {
      // First validate the draft
      const validation = await this.validateDraft(draftId);
      if (!validation.ok) {
        // Structured 422 (code + per-issue details) rather than a message-only
        // Error, so a client (wizard/CLI/promote) can render/name the offending
        // key(s) instead of a generic 500. `mapErrorToResponse` picks this up
        // automatically via its `'status' in error && 'code' in error` branch.
        throw new DraftValidationError(
          `Draft validation failed: ${validation.errors.map((e) => e.message).join(', ')}`,
          validation.errors,
        );
      }

      const draft = record.draft;
      // Platform floor (spec 015): refuse before any finalized artifact is
      // written — the same verdict createFromDraft enforces authoritatively.
      assertPlatformCompat(draft.minHolaVersion, { appId: draft.appId, version: draft.version });
      const filesMap = await this.buildFilesMap(draftId);

      // Deterministic spec: sorted files, no timestamps. This is the checksum input,
      // so repeated finalization of unchanged input yields an identical checksum.
      const specFiles = draft.files
        .map((f) => ({
          uploadId: f.uploadId,
          name: f.name,
          kind: f.kind,
          path: record.filePaths[f.uploadId],
          sha256: record.fileChecksums[f.uploadId],
        }))
        .sort((a, b) => a.uploadId.localeCompare(b.uploadId));

      // MCP endpoints are judged against the FINAL compose and env (the operator
      // may have edited both), once, here: consent later answers this verdict.
      const { declared: mcpDeclared, resolution: mcpResolution } = resolveSpecMcp(draft);

      const canonicalSpec = {
        draftId,
        appId: draft.appId,
        version: draft.version,
        systemOverrides: draft.systemOverrides,
        // Pinned once more against the final compose (hola#788): a draft stored
        // before this rule, or one whose compose was edited, still finalizes to
        // values that run.
        appEnv: pinComposeLiteralEnv(draft.appEnv, draft.composeOverride),
        ports: draft.ports,
        composeOverride: draft.composeOverride ?? '',
        auth: draft.auth,
        consumes: draft.consumes,
        provides: draft.provides,
        accepts: draft.accepts,
        multiInstance: draft.multiInstance,
        minHolaVersion: draft.minHolaVersion,
        largeUploads: draft.largeUploads,
        security: draft.security,
        ingressService: draft.ingressService,
        upgrade: draft.upgrade,
        backup: draft.backup,
        backupExclude: draft.backupExclude,
        restore: draft.restore,
        push: draft.push,
        mcp: mcpDeclared.length ? mcpDeclared : undefined,
        mcpResolution,
        profiles: draft.profiles,
        files: specFiles,
      };

      const checksum = RealDraftService.sha256(stableStringify(canonicalSpec));
      const finalizedAt = new Date().toISOString();

      // Stage deterministic artifacts consumable by DeploymentService (#14).
      const finalizedDir = `drafts/${draftId}/finalized`;
      await this.storageService.ensureDir(finalizedDir);

      if (canonicalSpec.composeOverride) {
        await this.storageService.writeFile(
          `${finalizedDir}/compose-override.yml`,
          canonicalSpec.composeOverride,
          DRAFT_SECRET_FILE_MODE,
        );
      }

      for (const file of draft.files) {
        const content = filesMap.get(file.uploadId)?.content;
        if (content) {
          await this.storageService.writeFile(`${finalizedDir}/files/${file.uploadId}-${file.name}`, content);
        }
      }

      // `icon`/`displayName` are presentation, not part of the deployable spec,
      // so they're added outside canonicalSpec — keeping the checksum a pure
      // function of the spec.
      // `source`/`credentialRef` are install-time routing metadata (which catalog
      // source + which registry credential), not deployable content, so they live
      // outside canonicalSpec and don't perturb the checksum — like icon/displayName.
      // `channel` (#428) is the same kind of fact: it already selected `version`
      // (which IS in canonicalSpec), so it doesn't need to perturb the checksum
      // a second time. `channelPublished` (#431) rides along with it — the
      // catalog fact about that channel, resolved once at draft-create time and
      // carried so the create-time single-instance guard needs no catalog call.
      // `restoreFrom` (spec 007) is the same kind of fact again: it names WHERE
      // the deployable spec's data comes from, not the spec itself, so two
      // finalizes differing only in the restore choice produce the same checksum.
      const manifest = {
        ...canonicalSpec,
        icon: draft.icon,
        displayName: draft.displayName,
        source: draft.source,
        credentialRef: draft.credentialRef,
        channel: draft.channel,
        channelPublished: draft.channelPublished,
        restoreFrom: draft.restoreFrom,
        bundleSignature: draft.bundleSignature,
        bundleSupplyChain: draft.bundleSupplyChain,
        supersession: draft.supersession,
        checksum,
        finalizedAt,
      };
      await this.storageService.writeFile(
        `${finalizedDir}/manifest.json`,
        JSON.stringify(manifest, null, 2),
        DRAFT_SECRET_FILE_MODE,
      );

      // Record finalized status durably.
      record.status = 'finalized';
      record.finalizedAt = finalizedAt;
      record.checksum = checksum;
      record.updatedAt = finalizedAt;
      await this.persistRecord(record);

      this.logger.info('Draft finalized successfully', { draftId, checksum });

      return {
        spec: manifest,
        checksum,
      };
    } catch (error) {
      this.logger.error('Failed to finalize draft', error as Error, { draftId });
      throw error;
    }
  }

  async getFinalizedArtifacts(draftId: string): Promise<FinalizedArtifacts> {
    await this.ensureLoaded();
    const manifestPath = `drafts/${draftId}/finalized/manifest.json`;
    if (!(await this.storageService.fileExists(manifestPath))) {
      throw new ConflictError(`Draft is not finalized: ${draftId}`);
    }

    const manifest = JSON.parse(await this.storageService.readFileAsString(manifestPath)) as FinalizedManifest;

    const files: FinalizedArtifacts['files'] = [];
    for (const f of manifest.files) {
      const blobPath = `drafts/${draftId}/finalized/files/${f.uploadId}-${f.name}`;
      const content = (await this.storageService.fileExists(blobPath))
        ? await this.storageService.readFile(blobPath)
        : Buffer.alloc(0);
      files.push({ uploadId: f.uploadId, name: f.name, kind: f.kind, path: f.path, content });
    }

    return {
      manifest,
      composeOverride: manifest.composeOverride || undefined,
      files,
    };
  }

  async getDraftDefaults(
    appId: string,
    version?: string,
    source?: string,
    channel?: string,
  ): Promise<{
    env: AppEnvVar[];
    defaults: DraftDefaults;
    composeOverride: string;
    auth?: AppAuthConfig;
    consumes?: string[];
    provides?: string[];
    accepts?: string[];
    multiInstance?: boolean;
    minHolaVersion?: string;
    largeUploads?: boolean;
    security?: AppSecurityConfig;
    ingressService?: string;
    upgrade?: AppUpgradeMeta;
    backup?: AppBackupDeclaration;
    backupExclude?: string[];
    restore?: AppRestoreDeclaration[];
    push?: AppPushTarget[];
    mcp?: AppMcpEndpoint[];
    profiles?: AppProfileConfig[];
    resolvedVersion?: string;
    resolvedChannel?: string;
    channels?: string[];
    bundleSignature?: BundleSignatureRecord;
    bundleSupplyChain?: BundleSupplyChainRecord;
  }> {
    try {
      const versionDetail = await this.catalogService.getVersionDetail(appId, version || 'latest', source, channel);
      return {
        env: versionDetail.defaultEnv,
        defaults: versionDetail.defaults,
        composeOverride: versionDetail.composeOverride ?? '',
        auth: versionDetail.auth,
        consumes: versionDetail.consumes,
        provides: versionDetail.provides,
        accepts: versionDetail.accepts,
        multiInstance: versionDetail.multiInstance,
        minHolaVersion: versionDetail.minHolaVersion,
        largeUploads: versionDetail.largeUploads,
        security: versionDetail.security,
        ingressService: versionDetail.ingressService,
        upgrade: versionDetail.upgrade,
        backup: versionDetail.backup,
        backupExclude: versionDetail.backupExclude,
        restore: versionDetail.restore,
        push: versionDetail.push,
        mcp: versionDetail.mcp,
        profiles: versionDetail.profiles,
        // The concrete version the catalog resolved (e.g. "latest" → "1.4.1"), so
        // the draft persists a real version for display + update detection.
        resolvedVersion: versionDetail.version,
        // The resolved version's own channel (#428) — feeds createDraft's
        // `requestedChannel ?? resolvedChannel ?? 'stable'` so a pinned
        // pre-release implies its channel even with no explicit request.channel.
        resolvedChannel: versionDetail.channel,
        // The app's PUBLISHED channels (#431) — the channels the catalog lists a
        // well-formed version of this app on. Feeds createDraft's
        // `channelPublished` fact; absent here (the placeholder-defaults
        // fallback below, or a catalog that doesn't report it) means the draft
        // records `false` and the channel doesn't differentiate a second copy.
        channels: versionDetail.channels,
        // Signature verdict of the pulled bundle (spec 013).
        bundleSignature: versionDetail.bundleSignature,
        bundleSupplyChain: versionDetail.bundleSupplyChain,
      };
    } catch (error) {
      // Only "this app has no bundle at all" is a legitimate fallback. Everything
      // else — a registry outside the allowlist, a denied or unreachable pull, an
      // unresolvable credential, a malformed bundle, or a channel/version request
      // that the catalog explicitly can't satisfy (#428: NO_VERSION_ON_CHANNEL /
      // VERSION_NOT_ON_CHANNEL) — is a hard failure that must reach the caller NOW.
      //
      // This catch used to be unconditional, so a blocked pull produced a draft
      // built from placeholders (APP_PORT=8080, no defaultEnv, no compose). That
      // draft finalized cleanly and cut a release with no compose file, and the
      // operator only saw it as "Active release has no compose file" from the
      // deploy job seconds later — with the real reason buried in a WARN. The
      // same reasoning applies to a channel mismatch: it must be reported as the
      // request error it is (spec FR-009), never silently substituted.
      //
      // A pinned version the catalog does not list (VERSION_NOT_FOUND) is the
      // same kind of request error (spec 014 FR-001, #562): falling back cut a
      // release for a version that does not exist and activated it. Only a
      // listed version with no bundle reference (NO_OCI_REF) is the soft case.
      if (!(error instanceof BundleUnavailableError) || error.code !== 'NO_OCI_REF') {
        this.logger.error('Failed to resolve app defaults from the catalog', error as Error, {
          appId,
          version,
          source,
          channel,
        });
        throw error;
      }

      this.logger.info('No catalog bundle for this app; seeding generic defaults', {
        appId,
        version,
        source,
        reason: error.code,
      });

      // Fallback defaults (no bundle compose available — the user supplies one)
      return {
        env: [{ key: 'APP_PORT', value: '8080', isSecret: false, description: 'Application port' }],
        defaults: {
          ports: [{ host: 8080, container: 80, protocol: 'tcp' }],
          volumes: [{ hostPath: './data', containerPath: '/data', readOnly: false }],
        },
        composeOverride: '',
      };
    }
  }
}

export class MockDraftService implements DraftService {
  private logger = getLogger().child({ service: 'MockDraftService' });
  private drafts = new Map<string, Draft>();
  private draftFiles = new Map<string, Map<string, DraftFile & { content?: Buffer }>>();

  async healthCheck(): Promise<ServiceHealth> {
    return {
      healthy: true,
      lastCheck: new Date(),
    };
  }

  async createDraft(request: CreateDraftRequest): Promise<CreateDraftResponse> {
    const draftId = crypto.randomUUID();
    this.logger.info('Mock: Creating draft', { draftId, request });
    // appId is optional on the wire (the install-by-ref path supplies ociRef); the
    // mock derives a placeholder id so its Draft/response stay well-formed.
    const appId = request.appId ?? 'mock-app';
    const draft: Draft = {
      draftId,
      appId,
      version: request.version,
      source: request.source ?? (request.ociRef ? '(ref)' : 'hola'),
      credentialRef: request.credentialRef,
      icon: '📦',
      displayName: 'Mock App',
      systemOverrides: {},
      appEnv: [{ key: 'APP_PORT', value: '8080', isSecret: false, description: 'Application port' }],
      ports: [{ host: 8080, container: 80, protocol: 'tcp' }],
      composeOverride: '',
      files: [],
    };
    this.drafts.set(draftId, draft);
    this.draftFiles.set(draftId, new Map());

    return {
      draftId,
      app: { id: appId, name: draft.displayName ?? 'Mock App', icon: draft.icon ?? '📦' },
      systemEnv: [],
      appEnv: draft.appEnv,
      defaults: { ports: draft.ports, volumes: [{ hostPath: './data', containerPath: '/data', readOnly: false }] },
    };
  }

  async getDraft(draftId: string): Promise<GetDraftResponse> {
    this.logger.info('Mock: Getting draft', { draftId });
    const draft = this.drafts.get(draftId);
    if (!draft) {
      throw new Error(`Draft not found: ${draftId}`);
    }
    const files = Array.from(this.draftFiles.get(draftId)?.values() || []).map((f) => ({
      uploadId: f.uploadId,
      name: f.name,
      size: f.size,
      kind: f.kind,
    }));
    return { ...draft, files };
  }

  // The mock keeps no provenance, so it takes no `UpdateDraftOptions`.
  async updateDraft(draftId: string, patch: PatchDraftRequest): Promise<PatchDraftResponse> {
    patch = operatorDraftPatch(patch);
    this.logger.info('Mock: Updating draft', { draftId, patch });
    const existing = this.drafts.get(draftId);
    if (!existing) throw new Error(`Draft not found: ${draftId}`);
    const updated: Draft = { ...existing, ...patch } as Draft;
    this.drafts.set(draftId, updated);
    const files = Array.from(this.draftFiles.get(draftId)?.values() || []).map((f) => ({
      uploadId: f.uploadId,
      name: f.name,
      size: f.size,
      kind: f.kind,
    }));
    return { ok: true, draft: { ...updated, files } };
  }

  async deleteDraft(draftId: string): Promise<void> {
    this.logger.info('Mock: Deleting draft', { draftId });
    this.drafts.delete(draftId);
    this.draftFiles.delete(draftId);
  }

  async uploadFile(
    draftId: string,
    file: { name: string; content: Buffer; kind: DraftFile['kind']; path?: string },
  ): Promise<UploadDraftFileResponse> {
    this.logger.info('Mock: Uploading file', { draftId, fileName: file.name, kind: file.kind });
    const draft = this.drafts.get(draftId);
    if (!draft) throw new Error(`Draft not found: ${draftId}`);
    let files = this.draftFiles.get(draftId);
    if (!files) {
      files = new Map();
      this.draftFiles.set(draftId, files);
    }
    const uploadId = crypto.randomUUID();
    files.set(uploadId, { uploadId, name: file.name, size: file.content.length, kind: file.kind, path: file.path });
    return { uploadId, name: file.name, size: file.content.length, kind: file.kind };
  }

  async deleteFile(draftId: string, uploadId: string): Promise<DeleteDraftFileResponse> {
    this.logger.info('Mock: Deleting file', { draftId, uploadId });
    return { ok: true };
  }

  async validateDraft(draftId: string): Promise<ValidateDraftResponse> {
    this.logger.info('Mock: Validating draft', { draftId });

    return {
      ok: true,
      errors: [],
      warnings: [
        {
          code: 'IMAGE_MISSING_TAG',
          severity: 'warning',
          field: 'ports',
          message: 'Port 8080 may conflict with other services',
        },
      ],
    };
  }

  async preflightCheck(draftId: string): Promise<EnhancedPreflightResponse> {
    this.logger.info('Mock: Running preflight check', { draftId });

    return {
      ok: true,
      checks: [
        { name: 'env', type: 'env', status: 'pass' },
        { name: 'docker', type: 'docker', status: 'pass' },
        { name: 'disk', type: 'disk', status: 'warn', detail: 'Low disk space' },
        { name: 'ports', type: 'ports', status: 'pass' },
      ],
    };
  }

  async finalizeDraft(draftId: string): Promise<FinalizeDraftResponse> {
    this.logger.info('Mock: Finalizing draft', { draftId });
    const draft = this.drafts.get(draftId);
    if (!draft) throw new Error(`Draft not found: ${draftId}`);
    return {
      spec: { draftId: draft.draftId, appId: draft.appId, finalizedAt: new Date().toISOString() },
      checksum: crypto.randomUUID(),
    };
  }

  async getFinalizedArtifacts(draftId: string): Promise<FinalizedArtifacts> {
    this.logger.info('Mock: Getting finalized artifacts', { draftId });
    const draft = this.drafts.get(draftId);
    if (!draft) throw new NotFoundError(`Draft not found: ${draftId}`);
    const manifest: FinalizedManifest = {
      draftId,
      appId: draft.appId,
      version: draft.version,
      icon: draft.icon,
      displayName: draft.displayName,
      systemOverrides: draft.systemOverrides,
      appEnv: draft.appEnv,
      ports: draft.ports,
      composeOverride: draft.composeOverride ?? '',
      ingressService: draft.ingressService,
      upgrade: draft.upgrade,
      backup: draft.backup,
      backupExclude: draft.backupExclude,
      push: draft.push,
      mcp: draft.mcp,
      files: [],
      checksum: 'mock-checksum',
      finalizedAt: new Date().toISOString(),
    };
    return { manifest, composeOverride: manifest.composeOverride || undefined, files: [] };
  }

  async getDraftDefaults(appId: string, version?: string): Promise<{ env: AppEnvVar[]; defaults: DraftDefaults }> {
    this.logger.info('Mock: Getting draft defaults', { appId, version });

    return {
      env: [{ key: 'APP_PORT', value: '8080', isSecret: false, description: 'Application port' }],
      defaults: {
        ports: [{ host: 8080, container: 80, protocol: 'tcp' }],
        volumes: [{ hostPath: './data', containerPath: '/data', readOnly: false }],
      },
    };
  }
}

/**
 * The draft fields an operator may change with PATCH /api/drafts/:id (spec 012,
 * #648). Everything else on a draft — `security`, `auth`, `consumes`,
 * `provides`, `accepts`, `ingressService`, `backup`/`restore`, … — is seeded
 * from the catalog bundle's manifest and is what the consent model reads: a
 * client that could overwrite `security` or `provides` before finalize could
 * grant itself a privilege, or hide one from the consent step. An allowlist, so
 * a field added to the draft later is read-only until someone decides it isn't.
 */
export const OPERATOR_EDITABLE_DRAFT_KEYS = [
  'systemOverrides',
  'appEnv',
  'ports',
  'composeOverride',
] as const satisfies ReadonlyArray<keyof PatchDraftRequest>;

/** `patch` reduced to the operator-editable keys; `onDropped` hears what was removed. */
export function operatorDraftPatch(patch: PatchDraftRequest, onDropped?: (keys: string[]) => void): PatchDraftRequest {
  const raw = (patch ?? {}) as Record<string, unknown>;
  const allowed = new Set<string>(OPERATOR_EDITABLE_DRAFT_KEYS);
  const kept: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (allowed.has(key)) kept[key] = value;
    else dropped.push(key);
  }
  if (dropped.length && onDropped) onDropped(dropped);
  return kept as PatchDraftRequest;
}
