import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import {
  ChevronRight,
  ChevronDown,
  Check,
  Upload,
  X,
  Plus,
  AlertTriangle,
  Eye,
  EyeOff,
  RotateCw,
  FileText,
  Code,
  Download,
  Wand2,
  ShieldCheck,
} from 'lucide-react';
import { AppIcon } from '../components/ui/AppIcon';
import { ParamField } from '../components/ui/fields/ParamField';
import { previewAppHost } from '../utils/app-host-preview';
import { RadioGroup } from '../components/ui/fields/RadioGroup';
import type {
  AppEnvVar,
  SystemEnvVar,
  DraftDefaults,
  PatchDraftRequest,
  ValidationIssue,
  AppMcpEndpoint,
  AppSecurityConfig,
  AppProfileConfig,
  GetSubdomainAvailabilityResponse,
  RefNotAllowedDetails,
  ListRestoreCandidatesResponse,
  RestoreCandidate,
  RestoreChoice,
  EnhancedPreflightCheck,
  EnhancedPreflightResponse,
  PreflightDraftRequest,
} from '@hola/shared';
import { providerGrantsFor, unusedMcpParamSetting } from '@hola/shared/contracts';
import { API, declaredElevatedGrants, requiredAcknowledgement, slugifySubdomain, STABLE_CHANNEL } from '@hola/shared';
import { SupplyChainPanel } from '../components/SupplyChainPanel';
import { SupersessionNotice } from '../components/SupersessionNotice';
import { validateParams, generateSecretValue, isEffectivelyRequired } from '@hola/shared/param-validate';
import { useCreateDraft, useDraftApi } from '../hooks/useDraftApi';
import { useCatalogAppApi } from '../hooks/useCatalogApi';
import { useDraftValidation } from '../hooks/useDraftValidation';
import { useDraftUpload } from '../hooks/useDraftUpload';
import { useDraftFinalization } from '../hooks/useDraftFinalization';
import { usePrereleaseEnrolment } from '../hooks/usePrereleaseEnrolment';
import { api } from '../utils/api-hybrid';
import { ELEVATED_LABEL } from '../components/ui/elevated-labels';
import { ProfileOptions } from '../components/ProfileOptions';
import { McpConsentBlock } from '../components/mcp/McpConsentBlock';
import { toggled } from '../components/mcp/format';

// Restore-on-install (spec 007, FR-038): forced to index 0 — Configuration
// (env, below) renders `appEnv`, and `appEnv` is seeded by the restore choice
// at draft creation (research R1), so the choice must be made before a draft
// exists at all. On the install-by-ref path (research R2 — no catalog index
// to judge a candidate's version against) the step auto-completes with no
// choice, so its Next/skip proceeds immediately without offering anything.
const steps = [
  { id: 'restore', name: 'Restore Data', description: 'Optionally restore this install from an existing copy' },
  { id: 'env', name: 'Configuration', description: 'Configure application settings and permissions' },
  { id: 'compose', name: 'Compose Override', description: 'Upload custom Docker Compose configuration' },
  { id: 'files', name: 'Additional Files', description: 'Upload configuration files and certificates' },
  { id: 'advanced', name: 'Advanced Options', description: 'Configure ports, volumes, and other settings' },
  { id: 'validate', name: 'Validate & Preflight', description: 'Check configuration and system compatibility' },
  { id: 'summary', name: 'Summary & Confirm', description: 'Review and confirm installation' },
];

// Human-readable label for each elevated-permission type the wizard surfaces
// for consent; shared with the deployment grants panel (ELEVATED_LABEL is
// exhaustive over the shared union).
function elevatedPermissionLabel(type: AppSecurityConfig['elevated'][number]['type']): string {
  return ELEVATED_LABEL[type] ?? type;
}

/** Sources whose `allowRegistries` can't be patched: the built-in catalog and the
 * synthetic install-by-ref pseudo-source (neither is a stored record). */
const UNPATCHABLE_SOURCES = new Set(['hola', 'ref', '(ref)']);

/**
 * Narrow an error payload to REF_NOT_ALLOWED details. A server older than the
 * structured-details change sends the same code with no payload, so the shape is
 * checked rather than assumed — without it the panel would offer to grant
 * `undefined`. Failing the check just falls back to the plain error message.
 */
function asRefNotAllowed(code: string | null, details: unknown): RefNotAllowedDetails | null {
  if (code !== 'REF_NOT_ALLOWED' || typeof details !== 'object' || details === null) return null;
  const d = details as Partial<RefNotAllowedDetails>;
  return typeof d.suggestedGlob === 'string' && d.suggestedGlob.length > 0 ? (d as RefNotAllowedDetails) : null;
}

/**
 * Draft-creation failure banner. Most failures are just reported, but the ones
 * with a known remedy get a button that applies it — today that's
 * `REF_NOT_ALLOWED`, where the fix is to add the blocked registry to the owning
 * catalog source's `allowRegistries` (an explicit grant of pull consent, which is
 * why it's a click and not something the server does for itself).
 */
const DraftErrorPanel: React.FC<{
  message: string;
  code: string | null;
  details: unknown;
  source?: string;
  onRetry: () => void;
}> = ({ message, code, details, source, onRetry }) => {
  const [busy, setBusy] = useState(false);
  const [fixErr, setFixErr] = useState<string | null>(null);

  const refDetails = asRefNotAllowed(code, details);
  const suggestedGlob = refDetails?.suggestedGlob;
  // Only a stored custom source can be granted the registry; the built-in catalog
  // and by-ref installs have no record to patch (see UNPATCHABLE_SOURCES).
  const canAllow = Boolean(suggestedGlob && source && !UNPATCHABLE_SOURCES.has(source));

  const allowRegistry = async () => {
    if (!suggestedGlob || !source) return;
    setBusy(true);
    setFixErr(null);
    try {
      // Merge, never replace: this is an additional grant, and clobbering an
      // existing allowlist would silently revoke consent the operator gave before.
      const { items } = await api.catalogSources.list();
      const existing = items.find((s) => s.id === source)?.allowRegistries ?? [];
      await api.catalogSources.update(source, {
        allowRegistries: Array.from(new Set([...existing, suggestedGlob])),
      });
      onRetry();
    } catch (e) {
      setFixErr(e instanceof Error ? e.message : 'Failed to update the catalog source');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-danger-weak border border-danger/20 text-danger rounded-card p-4 text-sm mt-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 flex-none mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{refDetails ? 'Registry not allowed' : 'Error'}</div>
          <div className="text-text-muted mt-1 break-words">{message}</div>

          {refDetails && !canAllow && (
            <div className="text-text-muted mt-2">
              This package came from a source Hola can’t grant registries for. Add{' '}
              <code className="text-text-strong">{suggestedGlob}</code> to <code>HOLA_REGISTRY_ALLOWLIST</code> on the
              server and restart it.
            </div>
          )}

          {fixErr && <div className="text-danger mt-2">{fixErr}</div>}

          <div className="flex flex-wrap items-center gap-2 mt-3">
            {canAllow && (
              <button
                onClick={allowRegistry}
                disabled={busy}
                className="bg-brand text-brand-contrast px-3 py-1.5 rounded-lg text-[13px] font-medium hover:bg-brand/90 transition-colors disabled:opacity-50 flex items-center gap-2"
              >
                <ShieldCheck className="w-4 h-4" />
                Allow <code className="font-mono">{suggestedGlob}</code> for “{source}”
              </button>
            )}
            <button
              onClick={onRetry}
              disabled={busy}
              className="px-3 py-1.5 rounded-lg text-[13px] font-medium text-text-muted hover:text-text-strong transition-colors disabled:opacity-50 flex items-center gap-2"
            >
              <RotateCw className="w-4 h-4" /> Try again
            </button>
          </div>

          {canAllow && (
            <p className="text-[12px] text-text-muted mt-2">
              Grants the “{source}” catalog source permission to pull packages from <code>{suggestedGlob}</code>. You
              can change this later in Settings → Catalog Sources.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

type AlreadyInstalledDetails = {
  code: 'ALREADY_INSTALLED';
  existing: { id: string; name: string; channel: string };
  channelPublished: boolean;
  /**
   * Present only when the refused install was also restoring (#493). A restore
   * source keeps running, so for a single-instance app this conflict is the
   * restore path's normal outcome — the panel says so rather than leaving the
   * operator with a bare install conflict.
   */
  restore?: { candidateId: string; candidateIsExisting: boolean };
};

/**
 * Narrow an error payload to `ALREADY_INSTALLED` details (spec 005 FR-018).
 * A server that predates the structured-details change sends the same code
 * with no payload, so the shape is checked rather than assumed.
 */
function asAlreadyInstalled(details: unknown): AlreadyInstalledDetails | null {
  if (typeof details !== 'object' || details === null) return null;
  const d = details as Partial<AlreadyInstalledDetails>;
  if (
    d.code !== 'ALREADY_INSTALLED' ||
    typeof d.existing?.id !== 'string' ||
    typeof d.existing?.name !== 'string' ||
    typeof d.existing?.channel !== 'string' ||
    typeof d.channelPublished !== 'boolean'
  ) {
    return null;
  }
  // `restore` is additive (#493) and absent from every pre-#493 server, so it
  // is narrowed separately and dropped when malformed — never a reason to
  // reject details the spec-005 panel can already act on.
  const restore =
    typeof d.restore?.candidateId === 'string' && typeof d.restore?.candidateIsExisting === 'boolean'
      ? d.restore
      : undefined;
  return { ...(d as AlreadyInstalledDetails), ...(restore ? { restore } : { restore: undefined }) };
}

/**
 * The wizard turns "already installed" into a choice (spec 005 FR-018/FR-019)
 * instead of a dead-end error: switch the existing copy to the requested
 * channel, open it as-is, or install this one alongside it — the last option
 * always offered when the existing copy already occupies the requested channel
 * (that install can only proceed with the operator override), and otherwise
 * only when the requested channel is published — an unpublished channel that no
 * copy occupies has no version to install a separate copy from.
 */
const AlreadyInstalledPanel: React.FC<{
  details: AlreadyInstalledDetails;
  requestedChannel: string;
  onSwitch: (existingId: string, channel: string) => Promise<void>;
  onInstallSeparate: () => void;
}> = ({ details, requestedChannel, onSwitch, onInstallSeparate }) => {
  const [busy, setBusy] = useState(false);
  const [switchErr, setSwitchErr] = useState<string | null>(null);
  const { existing, channelPublished, restore } = details;
  const sameChannel = existing.channel === requestedChannel;

  const handleSwitch = async () => {
    setBusy(true);
    setSwitchErr(null);
    try {
      await onSwitch(existing.id, requestedChannel);
    } catch (e) {
      setSwitchErr(e instanceof Error ? e.message : 'Failed to switch channel');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-0.5">
      <p className="text-[12.5px] text-text-muted">
        {existing.name} is already installed and follows {existing.channel}.
      </p>
      {/* #493: on the restore path this conflict is the norm, not an edge
          case — the copy being restored from is still running, so the
          restoring install is a second live copy. Said here rather than
          implied by the restore choice: the restored copy comes up with the
          source's credentials, so running both at once is the operator's
          call. */}
      {restore && (
        <p className="text-[12.5px] text-text-muted mt-1.5">
          {restore.candidateIsExisting
            ? `You chose to restore from ${existing.name}, which keeps running — so this install would be a second live copy of it.`
            : `The copy you chose to restore from keeps running — so this install would be a second live copy alongside ${existing.name}.`}{' '}
          Continue only if you mean to run both.
        </p>
      )}
      {switchErr && <div className="text-[12.5px] text-danger mt-1.5">{switchErr}</div>}
      <div className="flex flex-wrap items-center gap-2 mt-2.5">
        {!sameChannel && (
          <button
            type="button"
            onClick={handleSwitch}
            disabled={busy}
            className="bg-brand text-brand-contrast px-3 py-1.5 rounded-lg text-[13px] font-medium hover:bg-brand/90 transition-colors disabled:opacity-50"
          >
            Switch {existing.name} to {requestedChannel} instead
          </button>
        )}
        <Link
          to={`/deployments/${existing.id}`}
          className="px-3 py-1.5 rounded-lg text-[13px] font-medium text-text-muted hover:text-text-strong transition-colors"
        >
          Open {existing.name}
        </Link>
        {/* `channelPublished` is false whenever the catalog couldn't confirm the
            channel (unreachable catalog, install-by-ref, a pre-#431 manifest) —
            but the copy blocking this install is still there, so hiding the
            override on that alone leaves the wizard with no way forward at all.
            The CLI never lost `--allow-multiple` here. */}
        {(channelPublished || sameChannel) && (
          <button
            type="button"
            onClick={onInstallSeparate}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg text-[13px] font-medium text-text-muted hover:text-text-strong transition-colors disabled:opacity-50"
          >
            {sameChannel ? 'Install another copy (operator override)' : `Install a separate ${requestedChannel} copy`}
          </button>
        )}
      </div>
    </div>
  );
};

export const InstallWizard: React.FC = () => {
  const { appId } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  // Install-by-ref mode: `/install/ref?ref=<oci>&cred=<credentialId>`. The wizard
  // is otherwise identical — the draft is seeded from the pulled bundle instead of
  // a catalog index entry. `cred` also applies to a catalog install
  // (`/install/<app>?source=…&cred=<credentialId>`): it names the stored
  // credential the app's private runtime image is pulled with.
  const ociRef = searchParams.get('ref') || undefined;
  const credentialRef = searchParams.get('cred') || undefined;
  // Catalog source the app comes from (Slice 2); defaults to the built-in `hola`.
  const source = searchParams.get('source') || undefined;
  // Release channel to follow (#428), e.g. from the catalog's "Install on rc"
  // link. Forwarded to draft creation so `latest` resolves on this channel;
  // the resulting deployment's channel is `channel ?? draft's own channel ?? stable`.
  // State (not derived fresh from `searchParams` on every render) because the
  // in-wizard Channel select changes it after mount — the URL value is only
  // ever the INITIAL one.
  const [channel, setChannel] = useState<string | undefined>(() => searchParams.get('channel') || undefined);
  const [currentStep, setCurrentStep] = useState(0);

  // Draft API hooks
  const createDraftHook = useCreateDraft();
  const draftApi = useDraftApi(createDraftHook.data?.draftId || null);
  const draftValidation = useDraftValidation();
  const draftUpload = useDraftUpload();
  const draftFinalization = useDraftFinalization();

  // Combined loading state from all API operations
  const isLoading =
    createDraftHook.loading ||
    draftApi.loading ||
    draftValidation.validation.loading ||
    draftValidation.preflight.loading ||
    draftUpload.loading ||
    draftFinalization.loading;

  // Combined error state from all API operations
  const error =
    createDraftHook.error ||
    draftApi.error ||
    draftValidation.validation.error ||
    draftValidation.preflight.error ||
    draftUpload.error ||
    draftFinalization.error;

  // Draft data from the API
  const draftId = createDraftHook.data?.draftId || null;
  const validationResult = draftValidation.validation.data;
  const preflightResult = draftValidation.preflight.data;
  // Spec 015 (hola#417): this app version needs a newer Hola than this host
  // runs. Create would refuse it, so the wizard says so and blocks Install.
  const platformRefusal = preflightResult?.checks.find((c) => c.name === 'platform-compat' && c.status === 'fail');
  // Spec 024: the draft's superseded-version assessment (server-derived).
  const supersession = draftApi.data?.supersession;
  // A different draft (e.g. after a channel switch) needs its own acknowledgement.
  useEffect(() => {
    setSupersessionAcked(false);
  }, [supersession?.version, supersession?.fixedVersion, supersession?.status]);

  // System-wide environment variables (loaded from draft creation)
  const [systemEnvVars, setSystemEnvVars] = useState<SystemEnvVar[]>([]);

  // System variable overrides for this deployment
  const [systemOverrides, setSystemOverrides] = useState<{ [key: string]: string }>({});

  // Application-specific environment variables (loaded from draft creation)
  const [envVars, setEnvVars] = useState<AppEnvVar[]>([]);

  // Keys present at draft-creation time ("seeded" — manifest-declared rows,
  // rendered via ParamField in the Basic/Advanced sections below) vs. rows
  // added later via "Add app variable" (free-form Custom rows, no spec).
  // Captured once when the draft loads; a ref rather than state since it
  // never needs to trigger its own re-render (envVars changing already does).
  const seededKeysRef = React.useRef<Set<string>>(new Set());

  // Keys the operator has actually edited — typed-field errors only show
  // after a first edit, so an untouched placeholder row never blocks Next
  // with a wall of red before the user has looked at it.
  const [touchedKeys, setTouchedKeys] = useState<Set<string>>(new Set());

  // Collapsed by default; a manifest's `advanced` rows live behind this.
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [uploadedFiles, setUploadedFiles] = useState<string[]>([]);
  const [ports, setPorts] = useState<DraftDefaults['ports']>([]);
  const [volumes, setVolumes] = useState<DraftDefaults['volumes']>([]);
  // Elevated container permissions the app requests (from its manifest) and the
  // operator's per-permission acknowledgements. Install is gated until every
  // requested permission is explicitly acknowledged (see canProceed, case 0).
  const [security, setSecurity] = useState<AppSecurityConfig | undefined>();
  // The compose service an escalation grant with no named services applies to
  // (spec 012): the draft's ingress service, else the app id — as the server
  // resolves it, so the ids consented here are the ids it checks.
  const [ingressService, setIngressService] = useState<string | undefined>();
  // Acknowledged grant ids (`<type>:<service>`), sent as `elevatedConsents`.
  const [ackedPermissions, setAckedPermissions] = useState<Set<string>>(new Set());
  const elevatedGrants = React.useMemo(
    () => declaredElevatedGrants(security, ingressService ?? appId ?? ''),
    [security, ingressService, appId],
  );
  // ADR 0004: capability contract roles the app declares. A role can carry
  // privilege — a backup app reads every other app's data — and unlike the
  // `security` block above, this consent is BINDING: it's sent as `grants` on
  // create and the server refuses the install without it.
  const [provides, setProvides] = useState<string[] | undefined>();
  const [ackedGrants, setAckedGrants] = useState<Set<string>>(new Set());
  // Spec 002 slice 05: endpoint ids ticked in the optional MCP block; none by default.
  const [mcpTicked, setMcpTicked] = useState<Set<string>>(new Set());
  // #162: optional Compose profiles the app declares. `selectedProfiles` is the
  // set of enabled keys, seeded from each profile's `default` and toggled by the
  // operator on the summary step. Sent as the deployment's active profile set.
  const [profiles, setProfiles] = useState<AppProfileConfig[] | undefined>();
  const [selectedProfiles, setSelectedProfiles] = useState<Set<string>>(new Set());
  const [showSecrets, setShowSecrets] = useState<{ [key: string]: boolean }>({});
  const [composeOverride, setComposeOverride] = useState('');
  const [editMode, setEditMode] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  // #246: the instance name drives the deployment's subdomain (`<slug>.<base>`).
  // Defaults to the catalog display name once the draft loads; the user can change
  // it to install a second instance at a distinct host. `?another=1` (from the
  // catalog's "install another") opts past the single-instance guard.
  const [instanceName, setInstanceName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [availability, setAvailability] = useState<GetSubdomainAvailabilityResponse | null>(null);
  // Lifted to state (spec 005 US4) so the ALREADY_INSTALLED conflict panel's
  // "Install a separate copy" action can set it programmatically before
  // re-finalizing — seeded from the URL so the catalog's "install another"
  // link (`?another=1`) still works unchanged.
  const [allowMultiple, setAllowMultiple] = useState(() => searchParams.get('another') === '1');
  // Spec 024: the operator's acknowledgement of a superseded version (the
  // confirmation, or for a known-exploited finding the operator override).
  const [supersessionAcked, setSupersessionAcked] = useState(false);
  const subdomain = slugifySubdomain(instanceName);
  // spec 005 US1: gates the Channel radio group's visibility for an operator
  // who hasn't enrolled in pre-release discovery (never on by default).
  const enrolled = usePrereleaseEnrolment();

  // Restore-on-install (spec 007). The candidates route is read directly off
  // the route param (no draft needed — research R6), so it's available
  // before the mount effect below even creates one.
  const [restoreCandidatesData, setRestoreCandidatesData] = useState<ListRestoreCandidatesResponse | null>(null);
  const [restoreCandidatesLoading, setRestoreCandidatesLoading] = useState(false);
  const [restoreCandidatesError, setRestoreCandidatesError] = useState<string | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [restoreCarryEnv, setRestoreCarryEnv] = useState(true);
  const [ackedRestoreCodes, setAckedRestoreCodes] = useState<Set<string>>(new Set());
  // Set once the operator has EITHER picked a candidate and confirmed, OR
  // explicitly chosen to start fresh — this is what gates the draft-creation
  // mount effect below, since `appEnv` can only be seeded once, at draft
  // creation, from whatever the choice was (research R1).
  const [restoreDecided, setRestoreDecided] = useState(false);
  // The confirmed choice sent on draft creation. `undefined` means "start
  // fresh" — a candidate existing is never itself consent to use it.
  const [restoreChoice, setRestoreChoice] = useState<RestoreChoice | undefined>(undefined);
  const restoreChoiceRef = React.useRef<RestoreChoice | undefined>(undefined);
  React.useEffect(() => {
    restoreChoiceRef.current = restoreChoice;
  }, [restoreChoice]);

  const allRestoreCandidates: RestoreCandidate[] = (restoreCandidatesData?.lineages ?? []).flatMap((l) => l.candidates);
  const selectedRestoreCandidate = allRestoreCandidates.find((c) => c.candidateId === selectedCandidateId) ?? null;
  // Install-by-ref has no catalog index to judge a candidate's version
  // against (research R2) — the step auto-completes with nothing offered.
  // Attempted-once guard. `restoreCandidatesData`/`…Loading` alone are NOT
  // enough: on a failed read `data` stays null and `loading` flips back to
  // false, and `loading` is itself a dependency — so the effect re-fires
  // immediately and retries forever, hammering the server. Exactly the
  // unbounded-retry shape the draft-creation effect below documents (its
  // `creatingDraftRef` guard is deliberately left set after a failure).
  const restoreCandidatesAttemptedRef = React.useRef(false);
  React.useEffect(() => {
    if (ociRef) {
      setRestoreDecided(true);
      return;
    }
    if (!appId || restoreCandidatesData || restoreCandidatesLoading) return;
    if (restoreCandidatesAttemptedRef.current) return;
    restoreCandidatesAttemptedRef.current = true;
    setRestoreCandidatesLoading(true);
    // `'latest'` is the version the draft this step precedes will be created
    // with (`createDraft({ appId, source, channel })` sends none, and the
    // server resolves an absent version to `latest`) — the wizard has no
    // pinned version to read here, since `version` is only known once a draft
    // exists. Passing it is load-bearing, not cosmetic: WITHOUT a version the
    // route has no target to compare against, every candidate's skew comes
    // back `unknown`, and the step would demand `restore-version-unknown`
    // from every operator while never surfacing RESTORE_SOURCE_NEWER or
    // RESTORE_UPGRADE_PATH until the create fails (FR-029/FR-030/FR-032).
    api
      .restoreCandidates(appId, 'latest', source, channel)
      .then((resp) => {
        setRestoreCandidatesData(resp);
        // A single matching lineage supplies a default selection (FR-005).
        if (resp.defaultCandidateId) setSelectedCandidateId(resp.defaultCandidateId);
      })
      .catch((err) =>
        setRestoreCandidatesError(err instanceof Error ? err.message : 'Failed to load restore candidates'),
      )
      .finally(() => setRestoreCandidatesLoading(false));
  }, [appId, ociRef, source, channel, restoreCandidatesData, restoreCandidatesLoading]);

  // Real app metadata, resolved from the catalog when the draft is created.
  // Falls back to the route's appId for the brief window before the draft loads.
  const app = createDraftHook.data?.app ?? { id: appId ?? ociRef ?? '', name: appId ?? ociRef ?? 'app', icon: '📦' };
  // The catalog version this draft pins (defaults to 'latest' when unversioned).
  // The create response carries the bundle's `mcp` block (#763), the same one the stored draft
  // holds, so no second draft read is needed for it.
  const mcpEndpoints: AppMcpEndpoint[] = createDraftHook.data?.mcp ?? draftApi.data?.mcp ?? [];
  // An endpoint whose optional bound setting is empty is unused (#767): shown, never offered or sent.
  const mcpUnusedSetting = (endpointId: string): string | undefined => {
    const endpoint = mcpEndpoints.find((e) => e.id === endpointId);
    return endpoint ? unusedMcpParamSetting(endpoint, envVars) : undefined;
  };
  const version = draftApi.data?.version ?? 'latest';
  // The channel the resulting deployment will follow (#428): the draft already
  // resolved it (explicit ?? the pinned version's own channel ?? `stable`).
  // Prefer the explicitly-requested `channel` (state) when one was made —
  // an explicit channel is always honored exactly (FR-008), so this is
  // correct immediately rather than waiting on a round-trip; it also sidesteps
  // `useDraftApi`'s cache occasionally being primed by `useCreateDraft`'s own
  // (channel-less) create response before a fuller draft fetch lands. Only an
  // IMPLIED channel (a pinned pre-release with no explicit choice) needs the
  // resolved draft's own `channel`.
  const followedChannel = channel ?? draftApi.data?.channel ?? STABLE_CHANNEL;
  // The app's declared channels (#428), for the Channel select below — only
  // rendered when there's an actual choice (more than one channel with
  // versions). Install-by-ref has no catalog entry to ask, so it never offers one.
  const { data: catalogAppData } = useCatalogAppApi(ociRef ? '' : app.id, source);
  const availableChannels = catalogAppData?.channels ?? [];
  // Radio options for the summary step's Channel picker. Built from the
  // channels the catalog actually PUBLISHES for this app (plus whatever this
  // draft already follows, so the checked option always exists even when the
  // catalog no longer lists it or is unreachable) — `stable` is NOT assumed:
  // an app that publishes only a pre-release channel has no stable version to
  // install, and offering "Stable (recommended)" there would hand the operator
  // a choice that can only fail in `switchChannel`.
  const channelOptions = (() => {
    const all = [...new Set([...availableChannels, followedChannel])];
    return [
      ...(all.includes(STABLE_CHANNEL) ? [{ value: STABLE_CHANNEL, label: 'Stable (recommended)' }] : []),
      ...all.filter((c) => c !== STABLE_CHANNEL).map((c) => ({ value: c, label: `${c} — pre-release` })),
    ];
  })();

  // Track the active draft + whether it was installed, so an abandoned wizard
  // can clean up its orphaned draft on unmount without deleting an installed one.
  const draftIdRef = React.useRef<string | null>(null);
  const installedRef = React.useRef(false);
  React.useEffect(() => {
    draftIdRef.current = draftId;
  }, [draftId]);
  React.useEffect(() => {
    return () => {
      const id = draftIdRef.current;
      if (id && !installedRef.current) {
        // Best-effort: drop the draft the user never finished installing.
        void api.drafts.remove(id).catch(() => {});
      }
    };
  }, []);

  // Create draft when component mounts. `createDraftHook` is a fresh object each
  // render, so this effect re-runs on every render; the ref guard ensures the
  // draft is created exactly once (without it, the in-flight window before
  // `data` is set races dozens of duplicate createDraft calls).
  const creatingDraftRef = React.useRef(false);
  // Bumped to ask for one more attempt after a failure (see `retryDraft`).
  const [draftAttempt, setDraftAttempt] = useState(0);

  // Create a draft on `channelArg` and seed all the per-draft wizard state from
  // it. Shared by the mount effect below and the Channel select's change
  // handler (#428) — a different channel means a different resolved version,
  // hence different env/port/security/profile defaults, so "changing channel"
  // is "create a fresh draft", not a patch.
  const createAndSeedDraft = async (channelArg: string | undefined) => {
    const result = ociRef
      ? await createDraftHook.createDraft({ ociRef, credentialRef })
      : await createDraftHook.createDraft({
          appId,
          source,
          channel: channelArg,
          restoreFrom: restoreChoiceRef.current,
          credentialRef,
        });

    // Auto-fill empty secrets that carry a manifest `generate` recipe —
    // these are machine tokens (runner registration keys, app secret
    // keys) nobody types or remembers, same class as an internal DB
    // password the app generates for itself. Requiring a manual wand
    // click here bought nothing; mirrors the CLI's install.ts, which
    // already auto-fills these non-interactively.
    let generatedCount = 0;
    const seededEnv = result.appEnv.map((e) => {
      if (!(e.isSecret && e.generate && !e.value)) return e;
      generatedCount++;
      return { ...e, value: generateSecretValue(e.generate) };
    });

    // Update state with draft data. Row order is preserved exactly as the
    // catalog declares it (env order doesn't affect deployment) — the
    // Basic section below floats required-and-empty rows to the top for
    // display without reordering this underlying array. Record which keys
    // were present right now ("seeded", manifest-declared) vs. added later
    // via "Add app variable" (free-form "Custom" rows with no spec).
    setSystemEnvVars(result.systemEnv);
    seededKeysRef.current = new Set(seededEnv.map((e) => e.key));
    setEnvVars(seededEnv);
    setPorts(result.defaults.ports);
    setVolumes(result.defaults.volumes);
    setSecurity(result.security);
    setIngressService(result.ingressService);
    setProvides(result.provides);
    // #162: surface the app's optional Compose profiles and pre-select the
    // ones the manifest marks `default`.
    setProfiles(result.profiles);
    setSelectedProfiles(new Set((result.profiles ?? []).filter((p) => p.default).map((p) => p.key)));

    // Persist the generated values immediately so a refresh (or abandoning
    // the wizard before clicking Next) doesn't lose them — same durability
    // the manual wand-click path already gets via `updateEnvVar`.
    if (generatedCount > 0) {
      await api.drafts.update(result.draftId, { appEnv: seededEnv }).catch(() => {});
    }
    return result;
  };

  useEffect(() => {
    // Restore-on-install (spec 007, FR-038): the restore step comes first and
    // must be DECIDED (a candidate confirmed, or explicitly skipped) before a
    // draft is created at all — `appEnv` is seeded by the choice at creation
    // time and can't be revised afterward except by re-creating the draft.
    if ((!appId && !ociRef) || createDraftHook.data || creatingDraftRef.current || !restoreDecided) return;
    creatingDraftRef.current = true;

    createAndSeedDraft(channel).catch((err) => {
      // Deliberately leave the guard SET. This effect re-runs on every render
      // (the hook object is a fresh reference each time) and the failure itself
      // sets error state, so clearing the guard here spun the wizard into an
      // unbounded retry loop against a request that keeps failing. Retrying is
      // now explicit — see `retryDraft`, which the error banner drives.
      console.error('Failed to create draft:', err);
    });
    // `draftAttempt` is the explicit retry signal; the hook object is included
    // as-is (it's a new reference each render, so the ref guard above — not this
    // list — is what keeps the draft created exactly once).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appId, ociRef, credentialRef, source, draftAttempt, createDraftHook, restoreDecided]);

  // #428: the operator picked a different channel on the summary step. Drop
  // the current (now-wrong-version) draft, reset the per-draft state, and
  // create a fresh one on the new channel — reusing the exact seeding path
  // the mount effect uses via `createAndSeedDraft`.
  const [channelSwitching, setChannelSwitching] = useState(false);
  const [channelSwitchError, setChannelSwitchError] = useState<string | null>(null);
  const switchChannel = async (nextChannel: string) => {
    const oldDraftId = createDraftHook.data?.draftId;
    // The channel that currently has a working draft, to fall back to if the
    // switch fails (see the catch below).
    const previousChannel = channel;
    setChannelSwitching(true);
    setChannelSwitchError(null);
    try {
      if (oldDraftId) await api.drafts.remove(oldDraftId).catch(() => {});
      // Reset per-draft state so the new draft's defaults populate cleanly
      // rather than merging with the old channel's rows.
      setEnvVars([]);
      setSystemEnvVars([]);
      setPorts([]);
      setVolumes([]);
      setSecurity(undefined);
      setIngressService(undefined);
      setProvides(undefined);
      setProfiles(undefined);
      setSelectedProfiles(new Set());
      seededKeysRef.current = new Set();
      setTouchedKeys(new Set());
      // Contract consent (ADR 0004) and a hand-edited compose are BOTH properties
      // of the version being installed, not of the app: the other channel's
      // manifest may declare different privileged roles, and silence must stay a
      // refusal. Carrying either across would pre-ack the new version's grants
      // and re-apply an override written against the old one.
      setAckedGrants(new Set());
      setComposeOverride('');
      setChannel(nextChannel);
      await createAndSeedDraft(nextChannel);
    } catch (err) {
      // The old draft is already deleted and `useCreateDraft` clears `data` on
      // failure, so `draftId` goes falsy and the whole wizard body — the Channel
      // select included — unmounts behind the DraftErrorPanel. Its Retry re-runs
      // the mount path, which reads THIS state: leaving `channel` on the one that
      // just failed strands the operator on a permanently-failing retry with no
      // way back to a working channel. Put it back to the last one that worked.
      setChannel(previousChannel);
      setChannelSwitchError(err instanceof Error ? err.message : 'Failed to switch channel');
    } finally {
      setChannelSwitching(false);
    }
  };

  // Restore-on-install (spec 007, FR-039): commit a restore choice. With no
  // draft yet (the FIRST decision), just record it — the mount effect above
  // creates the draft once `restoreDecided` is true. With a draft already
  // existing (the operator went Back and changed the choice), delete +
  // re-create it — `switchChannel`'s exact pattern, for the same reason: the
  // choice can only take effect at draft CREATION (research R1), and
  // re-creating resets consent the same way a channel change does.
  const [restoreSwitching, setRestoreSwitching] = useState(false);
  const [restoreSwitchError, setRestoreSwitchError] = useState<string | null>(null);
  const applyRestoreChoice = async (choice: RestoreChoice | undefined) => {
    const oldDraftId = createDraftHook.data?.draftId;
    if (!oldDraftId) {
      restoreChoiceRef.current = choice;
      setRestoreChoice(choice);
      setRestoreDecided(true);
      return;
    }
    // The choice that currently has a working draft, to fall back to if the
    // re-create fails (see the catch below) — `switchChannel`'s `previousChannel`.
    const previousChoice = restoreChoiceRef.current;
    setRestoreSwitching(true);
    setRestoreSwitchError(null);
    try {
      await api.drafts.remove(oldDraftId).catch(() => {});
      setEnvVars([]);
      setSystemEnvVars([]);
      setPorts([]);
      setVolumes([]);
      setSecurity(undefined);
      setIngressService(undefined);
      setProvides(undefined);
      setProfiles(undefined);
      setSelectedProfiles(new Set());
      seededKeysRef.current = new Set();
      setTouchedKeys(new Set());
      setAckedGrants(new Set());
      setComposeOverride('');
      restoreChoiceRef.current = choice;
      setRestoreChoice(choice);
      await createAndSeedDraft(channel);
    } catch (err) {
      // Same trap `switchChannel` documents: the old draft is already gone and
      // `useCreateDraft` clears `data` on failure, so `draftId` goes falsy and
      // the whole wizard body — the restore step included — unmounts behind the
      // DraftErrorPanel. Its Retry re-runs the mount path, which reads
      // `restoreChoiceRef`: leaving it on the choice that just got REFUSED
      // (RESTORE_SOURCE_NEWER, RESTORE_UPGRADE_PATH, a candidate that went
      // away) strands the operator on a permanently-failing retry. Put it back
      // to the last choice that produced a working draft.
      restoreChoiceRef.current = previousChoice;
      setRestoreChoice(previousChoice);
      setSelectedCandidateId(previousChoice?.candidateId ?? null);
      setAckedRestoreCodes(new Set(previousChoice?.acknowledge ?? []));
      setRestoreSwitchError(err instanceof Error ? err.message : 'Failed to change the restore choice');
    } finally {
      setRestoreSwitching(false);
    }
  };

  /** Re-run draft creation after a failure the operator has just fixed. */
  const retryDraft = React.useCallback(() => {
    creatingDraftRef.current = false;
    setDraftAttempt((n) => n + 1);
  }, []);

  // Seed the instance name from the catalog display name once the draft resolves
  // (until the user edits it) — so a normal install keeps the app's own name/host.
  const appName = createDraftHook.data?.app?.name;
  useEffect(() => {
    if (!nameTouched && !instanceName && appName) setInstanceName(appName);
  }, [appName, nameTouched, instanceName]);

  // Live subdomain-availability check (#246), debounced. An empty/invalid slug is
  // reported locally; otherwise the server says whether the host is free.
  useEffect(() => {
    if (!subdomain) {
      setAvailability({ subdomain: '', host: '', available: false, reason: 'invalid' });
      return;
    }
    let cancelled = false;
    setAvailability(null); // "checking…" until the debounced call returns
    const t = setTimeout(async () => {
      try {
        const res = await api.deployments.subdomainAvailable(subdomain);
        if (!cancelled) setAvailability(res);
      } catch {
        if (!cancelled) setAvailability(null);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [subdomain]);

  // Update draft data helper function
  const updateDraftData = React.useCallback(
    async (updates: PatchDraftRequest) => {
      if (!draftId || !draftApi.updateDraft) return;

      try {
        await draftApi.updateDraft(updates);
      } catch (err) {
        console.error('Failed to update draft:', err);
      }
    },
    [draftId, draftApi],
  ); // Include the whole draftApi object

  // Validate draft configuration
  const validateDraft = async (): Promise<boolean> => {
    if (!draftId) return false;

    try {
      const result = await draftValidation.validateDraft(draftId);
      return result.ok;
    } catch (err) {
      console.error('Failed to validate draft:', err);
      return false;
    }
  };

  // The install preflight last judged (name + allow-multiple), so Install can
  // tell whether that verdict still describes the install it is about to make.
  const preflightIntentRef = React.useRef<string | null>(null);
  // Install's own preflight verdict (#649): the hard failures that stopped
  // Install, or why preflight could not run. Cleared when the name changes.
  const [installPreflight, setInstallPreflight] = useState<
    { failed: EnhancedPreflightCheck[] } | { error: string } | null
  >(null);
  useEffect(() => {
    setInstallPreflight(null);
  }, [instanceName, allowMultiple]);

  const intendedInstall = (allowMultipleOverride?: boolean): PreflightDraftRequest => ({
    name: instanceName.trim() || undefined,
    allowMultiple: allowMultipleOverride ?? allowMultiple,
  });

  // Run preflight checks for an intended install. Throws when preflight itself
  // could not run (the hook records the error too).
  const preflightFor = async (intended: PreflightDraftRequest): Promise<EnhancedPreflightResponse | null> => {
    if (!draftId) return null;
    // Spec 015 (hola#453): preflight judges the install being configured —
    // its name's host and the single-instance guard — as create will.
    const result = await draftValidation.runPreflight(draftId, intended);
    preflightIntentRef.current = JSON.stringify(intended);
    return result;
  };

  const runPreflight = async (): Promise<boolean> => {
    try {
      return (await preflightFor(intendedInstall()))?.ok ?? false;
    } catch (err) {
      console.error('Failed to run preflight:', err);
      return false;
    }
  };

  // Finalize draft and create deployment. `allowMultipleOverride` lets the
  // ALREADY_INSTALLED conflict panel's "Install a separate copy" action force
  // the flag on the SAME call that flips `setAllowMultiple(true)` — reading
  // the `allowMultiple` state here alone would still see the pre-update value
  // (state updates aren't synchronous).
  const finalizeDraft = async (allowMultipleOverride?: boolean): Promise<boolean> => {
    if (!draftId) return false;

    try {
      // #246: send the chosen name (→ subdomain) and, for a deliberate second
      // install of a single-instance app, the allow-multiple override.
      // #162: when the app declares optional profiles, send the enabled set
      // explicitly (even if empty); otherwise send nothing so defaults apply.
      await draftFinalization.finalizeDraft(draftId, {
        name: instanceName.trim() || undefined,
        allowMultiple: allowMultipleOverride ?? allowMultiple,
        profiles: profiles ? [...selectedProfiles] : undefined,
        // ADR 0004: the consent the operator gave for each privileged role the
        // app declares. Sending only what was actually checked is the point —
        // the server treats a missing grant as a refusal, not a default.
        grants: [...ackedGrants],
        // Spec 012: the per-service consent to each elevated permission. Like
        // `grants`, binding — the server refuses the install without it.
        elevatedConsents: elevatedGrants.filter((g) => ackedPermissions.has(g.id)).map((g) => g.id),
        // Slice 05: only the MCP endpoints the operator ticked; nothing at all otherwise.
        mcpConsents:
          mcpEndpoints.length > 0
            ? mcpEndpoints.filter((e) => mcpTicked.has(e.id) && mcpUnusedSetting(e.id) === undefined).map((e) => e.id)
            : undefined,
        // Spec 024: only what the operator ticked, in the form the assessment needs.
        ...(supersession && supersessionAcked
          ? requiredAcknowledgement(supersession) === 'override'
            ? { allowExploited: true }
            : { allowSuperseded: true }
          : {}),
      });
      return true;
    } catch (err) {
      console.error('Failed to finalize draft:', err);
      return false;
    }
  };

  // spec 005 US4: the ALREADY_INSTALLED conflict panel's "Switch" action —
  // change the EXISTING copy's followed channel and go look at it instead of
  // finishing this install. The channel change is a metadata-only PATCH (no
  // job), so this is safe to do without ever creating a deployment here.
  const handleSwitchExisting = async (existingId: string, targetChannel: string) => {
    await api.deployments.update(existingId, { channel: targetChannel });
    // Best-effort: this install attempt is abandoned in favor of switching the
    // existing copy — a stray draft left behind is harmless, so a failure here
    // must not block navigation to the copy that just changed channel.
    if (draftId) await api.drafts.remove(draftId).catch(() => {});
    installedRef.current = true; // already cleaned up above; don't double-remove on unmount
    navigate(`/deployments/${existingId}`);
  };

  // Every row's issues against its own spec (legacy/custom rows with no spec
  // reduce to just the required-tri-state check — see param-validate.ts).
  // Recomputed whenever envVars changes; cheap (linear scan, pure functions).
  const paramIssues = React.useMemo(() => validateParams(envVars), [envVars]);

  // A field's issues are only surfaced once the operator has touched it (see
  // `touchedKeys`) — `canProceed` below uses the untouched-agnostic
  // `paramIssues` directly so Next still gets gated even before a field is
  // touched, matching what the server would reject anyway.
  const issuesForKey = (key: string): ValidationIssue[] =>
    touchedKeys.has(key) ? paramIssues.filter((i) => i.path === `env.${key}`) : [];

  const canProceed = () => {
    switch (currentStep) {
      case 0: {
        // Restore Data. Nothing selected -> starting fresh, always fine once
        // the candidates read has settled. A selected candidate additionally
        // needs every acknowledgement it currently requires (FR-037a) — the
        // same "informed consent gates Next" rule `grants`/`security` use.
        // Also blocked mid-`applyRestoreChoice` (FR-039's delete-and-recreate
        // in flight), same as the Channel switch above.
        if (restoreSwitching) return false;
        if (!selectedCandidateId) return !restoreCandidatesLoading;
        // A REFUSED candidate is never acknowledgeable (FR-029/FR-030/FR-034):
        // its refusal message is already on screen, and the server would throw
        // the same refusal out of `drafts.create` a moment later. Block Next
        // here so the operator picks another candidate (or Start fresh)
        // instead of being bounced into a draft-creation error panel.
        if (selectedRestoreCandidate?.skew.kind === 'refused') return false;
        const required = selectedRestoreCandidate?.requiredAcknowledgements ?? [];
        return !restoreCandidatesLoading && required.every((code) => ackedRestoreCodes.has(code));
      }
      case 1: {
        // Environment Variables. A completely empty row is an unused placeholder
        // (e.g. a default trailing row or one added via "Add variable") — it must
        // not block Next. Only rows the user actually started filling in are
        // validated: a populated row needs a key, and an effectively-required
        // row (same tri-state formula as the shared validator: `required ??
        // isSecret`) also needs a value.
        const meaningful = envVars.filter((env) => env.key || env.value);
        const requiredOk = meaningful.every((env) => env.key && (env.value || !isEffectivelyRequired(env)));
        // Typed rows (Basic/Advanced) must also pass their own type checks —
        // an invalid URL or out-of-range port blocks Next client-side too,
        // mirroring what the server would reject at validate/preflight time
        // anyway. Server validation remains authoritative and unchanged.
        const noBlockingIssues = !paramIssues.some((i) => i.severity === 'error');
        // Elevated permissions (if any) must each be explicitly acknowledged
        // before install can proceed — informed consent for relaxing container
        // hardening (see the elevated-permissions block below).
        const permissionsAcked = elevatedGrants.every((g) => ackedPermissions.has(g.id));
        // Privileged contract grants (ADR 0004) must each be consented to as
        // well — the server rejects the install otherwise, so blocking here
        // turns a late 400 into an obvious checkbox.
        const grantsAcked = providerGrantsFor(provides).every((g) => ackedGrants.has(g.ref));
        return !isLoading && requiredOk && noBlockingIssues && permissionsAcked && grantsAcked;
      }
      case 5: // Validate & Preflight
        // Allow proceeding if not loading, and either checks haven't run yet OR both have passed
        return !isLoading && (!validationResult || (validationResult?.ok && preflightResult?.ok));
      default:
        return !isLoading;
    }
  };

  const handleNext = async () => {
    // Restore-on-install (spec 007): leaving the restore step commits the
    // choice — first decision (no draft yet, the mount effect creates one) OR
    // a CHANGE to an already-decided choice (FR-039: delete + re-create,
    // `switchChannel`'s pattern) — `applyRestoreChoice` handles both.
    let restoreChoiceChanged = false;
    if (currentStep === 0) {
      const nextChoice: RestoreChoice | undefined = selectedCandidateId
        ? {
            candidateId: selectedCandidateId,
            carryEnv: restoreCarryEnv,
            ...(ackedRestoreCodes.size ? { acknowledge: [...ackedRestoreCodes] } : {}),
          }
        : undefined;
      if (!restoreDecided || JSON.stringify(nextChoice) !== JSON.stringify(restoreChoice)) {
        restoreChoiceChanged = true;
        await applyRestoreChoice(nextChoice);
      }
    }
    if (currentStep < steps.length - 1) {
      // Update draft with current state before proceeding. Skipped right after
      // a restore-choice change: the draft this closure captured was deleted
      // and re-created by `applyRestoreChoice`, so `draftId`/`envVars` here are
      // the pre-change values and the PATCH would target a draft that is gone.
      if (draftId && !(currentStep === 0 && restoreChoiceChanged)) {
        await updateDraftData({
          systemOverrides,
          appEnv: envVars,
          ports,
          composeOverride: composeOverride || undefined,
        });
      }

      // Run validation and preflight on validate step
      if (currentStep === 5) {
        const isValid = await validateDraft();
        if (isValid) {
          await runPreflight();
        }
      }

      setCurrentStep(currentStep + 1);
    }
  };

  const handleBack = () => {
    if (currentStep > 0) {
      setCurrentStep(currentStep - 1);
    }
  };

  const handleInstall = async (allowMultipleOverride?: boolean) => {
    // #649: the Validate step ran preflight before the name was typed (it is
    // entered here, on the last step), so its host and single-instance verdicts
    // may describe a different install. Judge the final one before creating.
    // A hard `fail` stops Install, as it does for the CLI — except the
    // single-instance guard: create returns that same refusal with the details
    // the "already installed" panel acts on (switch, open, install a separate
    // copy), so it is left to create, which stays authoritative either way.
    const intended = intendedInstall(allowMultipleOverride);
    let verdict = preflightResult;
    if (!verdict || preflightIntentRef.current !== JSON.stringify(intended)) {
      try {
        verdict = await preflightFor(intended);
      } catch (err) {
        setInstallPreflight({ error: err instanceof Error ? err.message : 'Preflight could not run' });
        return;
      }
    }
    const failed = (verdict?.checks ?? []).filter((c) => c.status === 'fail' && c.name !== 'instance');
    if (failed.length > 0) {
      setInstallPreflight({ failed });
      return;
    }
    setInstallPreflight(null);
    const success = await finalizeDraft(allowMultipleOverride);
    if (success) {
      // Mark installed so the unmount cleanup doesn't delete this draft.
      installedRef.current = true;
      navigate('/deployments');
    }
  };

  // spec 005 US4: the conflict panel's "Install a separate copy" /
  // "Install another copy (operator override)" action — the same install this
  // wizard was already doing, with the override forced on the SAME call that
  // flips the state (see `finalizeDraft`).
  const handleInstallSeparate = async () => {
    setAllowMultiple(true);
    await handleInstall(true);
  };

  const addEnvVar = async () => {
    const updated = [...envVars, { key: '', value: '', isSecret: false, description: '' }];
    setEnvVars(updated);

    // Update draft with new environment variables
    if (draftId) {
      await updateDraftData({ appEnv: updated });
    }
  };

  const updateEnvVar = async (index: number, field: keyof AppEnvVar, value: string | boolean) => {
    const updated = [...envVars];
    updated[index] = { ...updated[index], [field]: value };
    setEnvVars(updated);

    // Update draft with new environment variables
    if (draftId) {
      await updateDraftData({ appEnv: updated });
    }
  };

  const removeEnvVar = async (index: number) => {
    const updated = envVars.filter((_, i) => i !== index);
    setEnvVars(updated);

    // Update draft with new environment variables
    if (draftId) {
      await updateDraftData({ appEnv: updated });
    }
  };

  // ParamField's onChange for a typed (Basic/Advanced) row: marks the key
  // touched (so its error, if any, can show) and delegates to updateEnvVar.
  const handleParamChange = (index: number, value: string) => {
    const key = envVars[index]?.key;
    if (key) {
      setTouchedKeys((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
    }
    void updateEnvVar(index, 'value', value);
  };

  const addPort = async () => {
    const updated = [...ports, { host: 0, container: 0, protocol: 'tcp' as const }];
    setPorts(updated);

    // Update draft with new ports configuration
    if (draftId) {
      await updateDraftData({ ports: updated });
    }
  };

  // Parse a port input into a number, or undefined when cleared/invalid — never
  // NaN, which would be persisted into the draft and serialize to null.
  const parsePortInput = (value: string): number | undefined => {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? n : undefined;
  };

  const updatePort = async (
    index: number,
    field: keyof DraftDefaults['ports'][0],
    value: string | number | undefined,
  ) => {
    const updated = [...ports];
    updated[index] = { ...updated[index], [field]: value };
    setPorts(updated);

    // Update draft with new ports configuration
    if (draftId) {
      await updateDraftData({ ports: updated });
    }
  };

  const removePort = async (index: number) => {
    const updated = ports.filter((_, i) => i !== index);
    setPorts(updated);

    // Update draft with new ports configuration
    if (draftId) {
      await updateDraftData({ ports: updated });
    }
  };

  const updateSystemOverride = async (key: string, value: string) => {
    const systemDefault = systemEnvVars.find((v) => v.key === key)?.value || '';
    const newOverrides = { ...systemOverrides };

    if (value === systemDefault) {
      // If value matches system default, remove override
      delete newOverrides[key];
    } else {
      // Set override
      newOverrides[key] = value;
    }

    setSystemOverrides(newOverrides);

    // Update draft with new system overrides
    if (draftId) {
      await updateDraftData({ systemOverrides: newOverrides });
    }
  };

  const resetSystemOverride = async (key: string) => {
    const newOverrides = { ...systemOverrides };
    delete newOverrides[key];
    setSystemOverrides(newOverrides);

    // Update draft with new system overrides
    if (draftId) {
      await updateDraftData({ systemOverrides: newOverrides });
    }
  };

  const addVolume = async () => {
    const updated = [...volumes, { hostPath: '', containerPath: '', readOnly: false }];
    setVolumes(updated);

    // Update draft with current state (volumes aren't directly supported in PatchDraftRequest yet)
    if (draftId) {
      await updateDraftData({ ports, systemOverrides, appEnv: envVars });
    }
  };

  const updateVolume = async (index: number, field: keyof DraftDefaults['volumes'][0], value: string | boolean) => {
    const updated = [...volumes];
    updated[index] = { ...updated[index], [field]: value };
    setVolumes(updated);

    // Update draft with current state (volumes aren't directly supported in PatchDraftRequest yet)
    if (draftId) {
      await updateDraftData({ ports, systemOverrides, appEnv: envVars });
    }
  };

  const removeVolume = async (index: number) => {
    const updated = volumes.filter((_, i) => i !== index);
    setVolumes(updated);

    // Update draft with current state
    if (draftId) {
      await updateDraftData({ ports, systemOverrides, appEnv: envVars });
    }
  };

  const toggleSecretVisibility = (key: string) => {
    setShowSecrets((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // Fill a secret field with a random value. Reveals it so the operator can
  // see/copy what was generated. Prefers the manifest's own `generate` recipe
  // (hex/base64/fernet, with its declared length) when the row has one;
  // otherwise falls back to hex-32 for specless secrets — which is exactly what
  // generateSecretValue({ kind: 'hex' }) mints by default (`openssl rand -hex 32`).
  const generateSecret = async (index: number) => {
    const spec = envVars[index];
    const value = generateSecretValue(spec?.generate ?? { kind: 'hex' });
    if (spec?.key) {
      setShowSecrets((prev) => ({ ...prev, [spec.key]: true }));
      setTouchedKeys((prev) => (prev.has(spec.key) ? prev : new Set(prev).add(spec.key)));
    }
    await updateEnvVar(index, 'value', value);
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0 || !draftId) return;

    const file = files[0];
    if (file.name.includes('docker-compose') && (file.name.endsWith('.yml') || file.name.endsWith('.yaml'))) {
      try {
        // Upload compose override file to draft
        const uploadResult = await draftUpload.uploadFile(draftId, file, 'composeOverride');

        // Read content for local editing
        const reader = new FileReader();
        reader.onload = (e) => {
          const content = e.target?.result as string;
          setComposeOverride(content);
          setEditMode(true);
        };
        reader.readAsText(file);

        // Add to uploaded files list
        setUploadedFiles((prev) => [...prev, uploadResult.name]);
      } catch (err) {
        console.error('Failed to upload compose file:', err);
      }
    } else {
      try {
        // Upload other files as additional files
        const uploadResult = await draftUpload.uploadFile(draftId, file, 'additionalFile');
        setUploadedFiles((prev) => [...prev, uploadResult.name]);
      } catch (err) {
        console.error('Failed to upload file:', err);
      }
    }
  };

  const handleComposeOverrideChange = async (content: string) => {
    setComposeOverride(content);

    // Upload compose override content to draft
    if (draftId && content.trim()) {
      try {
        await draftUpload.uploadComposeOverride(draftId, content);
      } catch (err) {
        console.error('Failed to upload compose override:', err);
      }
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    handleFileUpload(e.dataTransfer.files);
  };

  const downloadComposeFile = () => {
    const blob = new Blob([composeOverride], { type: 'text/yaml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'docker-compose.override.yml';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const getDefaultComposeOverride = () => {
    return `# Docker Compose Override for ${app.name}
# This file allows you to customize the deployment

version: '3.8'

services:
  app:
    # Add custom environment variables
    environment:
      - CUSTOM_VAR=value
    
    # Add custom volumes
    volumes:
      - ./custom-config:/app/config
    
    # Add custom labels
    labels:
      - "traefik.http.routers.${app.id}.rule=Host(\`${app.id}.example.com\`)"
    
    # Override resource limits
    deploy:
      resources:
        limits:
          memory: 512M
        reservations:
          memory: 256M`;
  };

  // Static class strings per check status (Tailwind can't generate dynamic color classes).
  type CheckStatus = 'pass' | 'warn' | 'fail';
  // One colour pairing per status, shared by the icon chip and the tag pill.
  const checkClass = (status: CheckStatus): string =>
    status === 'pass'
      ? 'bg-success-weak text-success'
      : status === 'warn'
        ? 'bg-warning-weak text-warning'
        : 'bg-danger-weak text-danger';
  const checkIcon = (status: CheckStatus) => (status === 'pass' ? Check : status === 'warn' ? AlertTriangle : X);

  const CheckRow: React.FC<{ status: CheckStatus; title?: string; message?: string }> = ({
    status,
    title,
    message,
  }) => {
    const Icon = checkIcon(status);
    return (
      <div className="flex items-start gap-3 px-[15px] py-[13px] bg-surface-2 border border-border-soft rounded-[10px]">
        <span
          className={`w-[26px] h-[26px] flex-none rounded-[7px] flex items-center justify-center ${checkClass(status)}`}
        >
          <Icon className="w-4 h-4" />
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-[13.5px] font-semibold">{title}</div>
          {message && <div className="text-[12.5px] text-text-muted mt-0.5">{message}</div>}
        </div>
        <span className={`flex-none text-[11px] font-semibold px-2 py-[3px] rounded-[6px] ${checkClass(status)}`}>
          {status.toUpperCase()}
        </span>
      </div>
    );
  };

  const renderStepContent = () => {
    switch (currentStep) {
      case 0: {
        // Restore Data (spec 007)
        return (
          <div className="space-y-4">
            <p className="text-[13px] text-text-muted">
              Optionally restore this install from an existing copy of {app.name} on this host — its data, and its
              credentials, land before the app starts.
              {/* #493: the source is never replaced or stopped, so for a
                  single-instance app the install that follows needs the
                  "install another copy" confirmation. Set the expectation
                  here rather than letting the conflict be the first mention. */}{' '}
              The copy you restore from keeps running: this install is a new, separate copy of {app.name}.
            </p>
            {restoreCandidatesLoading && <div className="text-[13px] text-text-faint">Loading restore candidates…</div>}
            {restoreCandidatesError && <div className="text-[13px] text-danger">{restoreCandidatesError}</div>}
            {restoreSwitching && <div className="text-[13px] text-text-faint">Applying the restore choice…</div>}
            {restoreSwitchError && <div className="text-[13px] text-danger">{restoreSwitchError}</div>}
            {ociRef && (
              <div className="text-[13px] text-text-muted px-[15px] py-[13px] bg-surface-2 border border-border-soft rounded-[10px]">
                Restore isn't available when installing directly from a package reference.
              </div>
            )}
            {!ociRef && !restoreCandidatesLoading && allRestoreCandidates.length === 0 && (
              <div className="text-[13px] text-text-muted px-[15px] py-[13px] bg-surface-2 border border-border-soft rounded-[10px]">
                No existing copies of {app.name} were found on this host. This will be a fresh install.
              </div>
            )}
            {!ociRef && allRestoreCandidates.length > 0 && (
              <>
                <RadioGroup
                  name="restore-candidate"
                  value={selectedCandidateId ?? '__fresh__'}
                  onChange={(v) => {
                    setSelectedCandidateId(v === '__fresh__' ? null : v);
                    setAckedRestoreCodes(new Set());
                    // Re-derive the carry-configuration default from the newly
                    // picked candidate. It initialises to `true` for the common
                    // case, but a candidate with no environment record (every
                    // provider-held capture — FR-052) would otherwise render
                    // the box CHECKED next to the label "unavailable — no
                    // environment record was captured", and post `carryEnv:
                    // true` for something that demonstrably cannot be carried.
                    setRestoreCarryEnv(allRestoreCandidates.find((c) => c.candidateId === v)?.carriesEnv ?? false);
                  }}
                  options={[
                    { value: '__fresh__', label: 'Start fresh', description: 'No data carried over' },
                    ...allRestoreCandidates.map((c) => ({
                      // spec 008: the origin-independent identifier — NEVER
                      // `c.deploymentId`, which is absent for a provider-origin
                      // candidate (it has no deployment on this host at all).
                      value: c.candidateId,
                      label: `${c.name}${c.host ? ` — ${c.host}` : ''}${c.source === 'provider' ? ' (from backup provider)' : ''}`,
                      description: `${c.appVersion ? `v${c.appVersion}` : 'unknown version'} · configuration: ${c.carriesEnv ? 'carried' : 'not carried'}${c.capturedAt ? ` · captured ${new Date(c.capturedAt).toLocaleString()}` : ''}${c.confidence === 'path' ? ' · identity inferred, not confirmed' : ''}`,
                    })),
                  ]}
                />
                {restoreCandidatesData?.requiresExplicitChoice && !selectedCandidateId && (
                  <div className="text-[12.5px] text-warning">
                    Two or more unrelated histories match — pick one explicitly (no default is offered).
                  </div>
                )}
                {selectedRestoreCandidate && (
                  <div className="space-y-3 px-[15px] py-[13px] bg-surface-2 border border-border-soft rounded-[10px]">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        className="mt-[3px] w-4 h-4 accent-primary flex-none"
                        checked={restoreCarryEnv}
                        onChange={(e) => setRestoreCarryEnv(e.target.checked)}
                      />
                      <span className="text-[13px] text-text-strong">
                        Carry this candidate's configuration
                        {selectedRestoreCandidate.carriesEnv
                          ? ''
                          : ' (unavailable — no environment record was captured)'}
                      </span>
                    </label>
                    {selectedRestoreCandidate.skew.kind === 'refused' && (
                      <div className="text-[13px] text-danger">{selectedRestoreCandidate.skew.message}</div>
                    )}
                    {selectedRestoreCandidate.confidence === 'path' && (
                      <label className="flex items-start gap-2.5 cursor-pointer">
                        <input
                          type="checkbox"
                          className="mt-[3px] w-4 h-4 accent-primary flex-none"
                          checked={ackedRestoreCodes.has('restore-inferred-identity')}
                          onChange={(e) =>
                            setAckedRestoreCodes((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add('restore-inferred-identity');
                              else next.delete('restore-inferred-identity');
                              return next;
                            })
                          }
                        />
                        <span className="text-[13px]">
                          This capture's identity was inferred from where it's stored, not read from a record inside it.
                          I've confirmed it's the right one.
                        </span>
                      </label>
                    )}
                    {selectedRestoreCandidate.skew.kind === 'unknown' && (
                      <label className="flex items-start gap-2.5 cursor-pointer">
                        <input
                          type="checkbox"
                          className="mt-[3px] w-4 h-4 accent-primary flex-none"
                          checked={ackedRestoreCodes.has('restore-version-unknown')}
                          onChange={(e) =>
                            setAckedRestoreCodes((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add('restore-version-unknown');
                              else next.delete('restore-version-unknown');
                              return next;
                            })
                          }
                        />
                        <span className="text-[13px]">
                          The version relationship couldn't be checked, so this app's own upgrade rules weren't applied.
                          I accept the risk.
                        </span>
                      </label>
                    )}
                    {(!restoreCarryEnv || !selectedRestoreCandidate.carriesEnv) && (
                      <label className="flex items-start gap-2.5 cursor-pointer">
                        <input
                          type="checkbox"
                          className="mt-[3px] w-4 h-4 accent-primary flex-none"
                          checked={ackedRestoreCodes.has('restore-env-not-carried')}
                          onChange={(e) =>
                            setAckedRestoreCodes((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add('restore-env-not-carried');
                              else next.delete('restore-env-not-carried');
                              return next;
                            })
                          }
                        />
                        <span className="text-[13px]">
                          Platform-generated secrets will be minted fresh — data encrypted under the originals may be
                          unreadable. I accept this.
                        </span>
                      </label>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        );
      }
      case 1: {
        // Environment Variables
        // Seeded (manifest-declared) rows split into Basic (not `advanced`)
        // and Advanced; anything not seeded is a free-form Custom row (added
        // via "Add app variable", no spec — rendered with the original grid).
        const seededKeys = seededKeysRef.current;
        const indexedEnvVars = envVars.map((env, index) => ({ env, index }));
        // `autoDetected` rows (harvested from compose.yaml, no manifest label)
        // fold into Advanced alongside manifest `advanced: true` rows — neither
        // is meant to be the first thing an installer sees.
        const basicRows = indexedEnvVars.filter(
          ({ env }) => seededKeys.has(env.key) && !env.advanced && !env.autoDetected,
        );
        const advancedRows = indexedEnvVars.filter(
          ({ env }) => seededKeys.has(env.key) && (env.advanced === true || env.autoDetected === true),
        );
        const customRows = indexedEnvVars.filter(({ env }) => !seededKeys.has(env.key));
        // Float required-and-empty rows to the top within Basic; stable
        // (original catalog-declared order) otherwise — env order doesn't
        // affect deployment, only what the operator sees first.
        const basicSorted = [...basicRows].sort((a, b) => {
          const needsValue = (r: { env: AppEnvVar }) => Number(Boolean(isEffectivelyRequired(r.env) && !r.env.value));
          return needsValue(b) - needsValue(a) || a.index - b.index;
        });

        return (
          <div>
            <div className="text-base font-semibold mb-1">Configuration</div>
            <p className="text-[13.5px] text-text-muted mb-5">
              Defaults are pre-filled from the catalog. Override system defaults only when needed. Secrets are masked —
              reveal to check.
            </p>

            {/* Elevated permissions — the app's manifest requests relaxations of
                the platform's default container hardening. Each must be explicitly
                acknowledged (informed consent) before install can proceed. */}
            {elevatedGrants.length > 0 && (
              <div className="mb-6 border border-danger/50 bg-danger-weak rounded-[10px] p-[14px]">
                <div className="flex items-center gap-2 mb-2">
                  <AlertTriangle className="w-4 h-4 text-danger" />
                  <h4 className="text-[13.5px] font-semibold text-danger">This app requests elevated permissions</h4>
                </div>
                <p className="text-[12.5px] text-text-muted mb-3">
                  Granting these relaxes container security for this app. Review each and confirm to continue.
                </p>
                <div className="space-y-2">
                  {elevatedGrants.map((grant) => (
                    <label
                      key={grant.id}
                      className="flex items-start gap-3 p-[12px] border border-danger/40 rounded-[8px] bg-surface-1 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        className="mt-[3px] accent-danger"
                        checked={ackedPermissions.has(grant.id)}
                        onChange={(e) => {
                          setAckedPermissions((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(grant.id);
                            else next.delete(grant.id);
                            return next;
                          });
                        }}
                      />
                      <span>
                        <span className="block text-[13px] font-semibold text-text-strong">
                          {elevatedPermissionLabel(grant.type)} — service <code>{grant.service}</code>
                        </span>
                        <span className="block text-[12.5px] text-text-muted mt-[2px]">{grant.reason}</span>
                        <span className="block text-[12px] text-danger mt-[3px]">Risk: {grant.impact}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {/* Privileged capability contract grants (ADR 0004). The app declares a
                role — e.g. performing backups — that only works if the platform
                hands it access across app boundaries. Unlike the hardening
                relaxations above, this consent is sent to the server as `grants`
                and the install is refused without it. */}
            {providerGrantsFor(provides).length > 0 && (
              <div className="mb-6 border border-danger/50 bg-danger-weak rounded-[10px] p-[14px]">
                <div className="flex items-center gap-2 mb-2">
                  <AlertTriangle className="w-4 h-4 text-danger" />
                  <h4 className="text-[13.5px] font-semibold text-danger">This app requests access to other apps</h4>
                </div>
                <p className="text-[12.5px] text-text-muted mb-3">
                  It can&apos;t do its job without this. Grant it only to an app you trust with the data named below.
                </p>
                <div className="space-y-2">
                  {providerGrantsFor(provides).map(({ ref, grant }) => (
                    <label
                      key={ref}
                      className="flex items-start gap-3 p-[12px] border border-danger/40 rounded-[8px] bg-surface-1 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        className="mt-[3px] accent-danger"
                        checked={ackedGrants.has(ref)}
                        onChange={(e) => {
                          setAckedGrants((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(ref);
                            else next.delete(ref);
                            return next;
                          });
                        }}
                      />
                      <span>
                        <span className="block text-[13px] font-semibold text-text-strong">{grant.label}</span>
                        <span className="block text-[12.5px] text-text-muted mt-[2px]">{grant.risk}</span>
                        <span className="block text-[12px] text-text-muted mt-[3px] font-mono">{ref}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {mcpEndpoints.length > 0 && (
              <McpConsentBlock
                legend="MCP endpoints (optional)"
                endpoints={mcpEndpoints}
                ticked={mcpTicked}
                onToggle={(id, on) => setMcpTicked((prev) => toggled(prev, id, on))}
                unusedSettingFor={mcpUnusedSetting}
              />
            )}

            {/* System Environment Variables — only shown when the operator has
                defined platform-wide vars (none by default). */}
            {systemEnvVars.length > 0 && (
              <div className="mb-6">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-[13.5px] font-semibold text-text-strong">System variables</h4>
                  <div className="text-[12.5px] text-text-muted">Override only when needed</div>
                </div>

                <div className="space-y-3">
                  {systemEnvVars.map((envVar) => {
                    const isOverridden = envVar.key in systemOverrides;
                    const currentValue = isOverridden ? systemOverrides[envVar.key] : envVar.value;
                    const showValue = envVar.isSecret && !showSecrets[envVar.key];

                    return (
                      <div
                        key={envVar.key}
                        className={`p-[14px] border rounded-[10px] ${
                          isOverridden ? 'border-warning/50 bg-warning-weak' : 'border-border-soft bg-surface-2'
                        }`}
                      >
                        <div className="grid grid-cols-12 gap-3 items-center">
                          <div className="col-span-3">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[12.5px] font-medium">{envVar.key}</span>
                              {isOverridden && (
                                <span className="text-[11px] font-semibold bg-warning-weak text-warning px-2 py-[2px] rounded-[6px]">
                                  OVERRIDE
                                </span>
                              )}
                            </div>
                            {envVar.description && (
                              <div className="text-[12px] text-text-faint mt-1">{envVar.description}</div>
                            )}
                          </div>

                          <div className="col-span-4 relative flex items-center">
                            <input
                              type={showValue ? 'password' : 'text'}
                              value={currentValue}
                              onChange={(e) => updateSystemOverride(envVar.key, e.target.value)}
                              className="w-full h-10 bg-surface-0 border border-border rounded-[9px] text-text-strong px-[13px] pr-10 text-[13px] font-mono outline-none focus:border-primary"
                              placeholder={envVar.value || 'Enter value...'}
                            />
                            {envVar.isSecret && (
                              <button
                                type="button"
                                onClick={() => toggleSecretVisibility(envVar.key)}
                                className="absolute right-[11px] flex text-text-faint hover:text-text-strong transition-colors"
                              >
                                {showSecrets[envVar.key] ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                              </button>
                            )}
                          </div>

                          <div className="col-span-2 text-center">
                            <span className="text-[12px] text-text-muted">{envVar.isSecret ? 'Secret' : 'Public'}</span>
                          </div>

                          <div className="col-span-2 text-center">
                            <span className="text-[12px] text-text-faint font-mono">
                              {envVar.isSecret && !showSecrets[envVar.key] ? '••••••••' : envVar.value || '(empty)'}
                            </span>
                          </div>

                          <div className="col-span-1 text-center">
                            {isOverridden && (
                              <button
                                onClick={() => resetSystemOverride(envVar.key)}
                                className="p-1 text-text-muted hover:text-warning transition-colors"
                                title="Reset to system default"
                              >
                                <RotateCw className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {Object.keys(systemOverrides).length > 0 && (
                  <div className="bg-warning-weak border border-warning/20 rounded-[10px] p-4 mt-3">
                    <div className="flex items-start gap-3">
                      <AlertTriangle className="w-4 h-4 text-warning flex-none mt-0.5" />
                      <div className="text-sm">
                        <div className="font-semibold text-warning">System variable overrides</div>
                        <div className="text-text-muted mt-1 text-[12.5px]">
                          You have overridden {Object.keys(systemOverrides).length} system variable(s). These will only
                          affect this deployment.
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Basic application variables — seeded (manifest-declared),
                non-advanced rows, rendered via the typed ParamField. */}
            {basicSorted.length > 0 && (
              <div className="mb-6">
                <h4 className="text-[13.5px] font-semibold text-text-strong mb-3">Application variables</h4>
                <div className="space-y-3">
                  {basicSorted.map(({ env, index }) => (
                    <ParamField
                      key={env.key}
                      spec={env}
                      value={env.value}
                      onChange={(v) => handleParamChange(index, v)}
                      issues={issuesForKey(env.key)}
                      showSecret={showSecrets[env.key]}
                      onToggleSecret={() => toggleSecretVisibility(env.key)}
                      onGenerateSecret={env.isSecret ? () => generateSecret(index) : undefined}
                      preview={previewAppHost(env.value, availability?.host)}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Advanced application variables — seeded rows with `advanced:
                true` or `autoDetected: true` (harvested from compose.yaml,
                no manifest label), collapsed by default. */}
            {advancedRows.length > 0 && (
              <div className="mb-6">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="flex items-center gap-2 text-[13.5px] font-semibold text-text-strong mb-3"
                >
                  {showAdvanced ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                  <span>Advanced ({advancedRows.length})</span>
                </button>
                {showAdvanced && (
                  <div className="space-y-3">
                    {advancedRows.map(({ env, index }) => (
                      <ParamField
                        key={env.key}
                        spec={env}
                        value={env.value}
                        onChange={(v) => handleParamChange(index, v)}
                        issues={issuesForKey(env.key)}
                        showSecret={showSecrets[env.key]}
                        onToggleSecret={() => toggleSecretVisibility(env.key)}
                        onGenerateSecret={env.isSecret ? () => generateSecret(index) : undefined}
                        preview={previewAppHost(env.value, availability?.host)}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Custom variables — free-form rows with no manifest spec (added
                via "Add app variable"). Unchanged from the original grid. */}
            <div>
              <h4 className="text-[13.5px] font-semibold text-text-strong mb-3">Custom variables</h4>

              <div className="space-y-3 mb-3">
                {customRows.map(({ env, index }) => {
                  // A populated secret with no value is what keeps Next disabled
                  // (canProceed, case 0). Mark it so the operator can see exactly
                  // which row to fix in a long list.
                  const blocking = Boolean(env.key && env.isSecret && !env.value);
                  return (
                    <div
                      key={index}
                      className={`grid grid-cols-12 gap-3 items-center p-[14px] bg-surface-2 rounded-[10px] border ${blocking ? 'border-warning/60' : 'border-border-soft'}`}
                    >
                      <div className="col-span-3">
                        <input
                          type="text"
                          placeholder="Key"
                          value={env.key}
                          onChange={(e) => updateEnvVar(index, 'key', e.target.value)}
                          className="w-full h-10 bg-surface-0 border border-border rounded-[9px] text-text-strong px-[13px] text-[13px] font-mono outline-none focus:border-primary"
                        />
                      </div>
                      <div className="col-span-4 relative flex items-center">
                        <input
                          type={env.isSecret && !showSecrets[env.key] ? 'password' : 'text'}
                          placeholder={blocking ? 'Required — click 🪄 to generate' : 'Value'}
                          value={env.value}
                          onChange={(e) => updateEnvVar(index, 'value', e.target.value)}
                          className={`w-full h-10 bg-surface-0 border rounded-[9px] text-text-strong px-[13px] text-[13px] font-mono outline-none focus:border-primary ${blocking ? 'border-warning/60' : 'border-border'} ${env.isSecret ? 'pr-[60px]' : ''}`}
                        />
                        {env.isSecret && (
                          <>
                            <button
                              type="button"
                              title="Generate a random secret"
                              onClick={() => generateSecret(index)}
                              className="absolute right-[36px] flex text-text-faint hover:text-primary transition-colors"
                            >
                              <Wand2 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleSecretVisibility(env.key)}
                              className="absolute right-[11px] flex text-text-faint hover:text-text-strong transition-colors"
                            >
                              {showSecrets[env.key] ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                            </button>
                          </>
                        )}
                      </div>
                      <div className="col-span-1 flex items-center justify-center">
                        <label className="flex items-center">
                          <input
                            type="checkbox"
                            checked={env.isSecret}
                            onChange={(e) => updateEnvVar(index, 'isSecret', e.target.checked)}
                            className="w-4 h-4 accent-primary"
                          />
                        </label>
                      </div>
                      <div className="col-span-3">
                        <input
                          type="text"
                          placeholder="Description"
                          value={env.description}
                          onChange={(e) => updateEnvVar(index, 'description', e.target.value)}
                          className="w-full h-10 bg-surface-0 border border-border rounded-[9px] text-text-strong px-[13px] text-[13px] outline-none focus:border-primary"
                        />
                      </div>
                      <div className="col-span-1 flex items-center justify-center">
                        <button
                          onClick={() => removeEnvVar(index)}
                          className="p-1 text-text-muted hover:text-danger transition-colors"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {customRows.some(({ env }) => env.key && env.isSecret && !env.value) && (
                <p className="flex items-center gap-2 mb-3 text-[12.5px] text-text-muted">
                  <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0" />
                  <span>
                    Some secrets need a value before you can continue. Use the{' '}
                    <Wand2 className="inline w-3.5 h-3.5 align-text-bottom" /> button to generate a random one.
                  </span>
                </p>
              )}

              <button
                onClick={addEnvVar}
                className="flex items-center gap-2 h-10 px-[14px] bg-surface-2 border border-border rounded-[9px] text-[13.5px] hover:border-primary transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>Add app variable</span>
              </button>
            </div>
          </div>
        );
      }

      case 2: // Compose Override
        return (
          <div>
            <div className="text-base font-semibold mb-1">
              Compose override <span className="text-[12px] text-text-faint font-normal">· optional</span>
            </div>
            <p className="text-[13.5px] text-text-muted mb-4">
              Upload a Docker Compose override file or edit one directly to customize the deployment. Leave blank to use
              the standard configuration.
            </p>

            {!editMode ? (
              <div className="space-y-4">
                {/* Upload Area */}
                <div
                  className={`border-[1.5px] border-dashed rounded-[11px] p-[30px] text-center transition-colors ${
                    isDragOver
                      ? 'border-primary text-text-strong'
                      : 'border-border text-text-muted hover:border-primary'
                  }`}
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                >
                  <div className="flex justify-center mb-[9px]">
                    <Upload className={`w-7 h-7 ${isDragOver ? 'text-primary' : 'text-text-faint'}`} />
                  </div>
                  <p className="text-[13.5px] font-medium mb-3">
                    Drag &amp; drop your docker-compose.override.yml here
                  </p>
                  <div className="flex items-center justify-center gap-3">
                    <label className="bg-brand text-brand-contrast px-4 py-2 rounded-[9px] text-[13.5px] font-semibold hover:brightness-95 transition cursor-pointer">
                      Browse files
                      <input
                        type="file"
                        accept=".yml,.yaml"
                        onChange={(e) => handleFileUpload(e.target.files)}
                        className="hidden"
                      />
                    </label>
                    <span className="text-text-faint text-[13px]">or</span>
                    <button
                      onClick={() => {
                        handleComposeOverrideChange(getDefaultComposeOverride());
                        setEditMode(true);
                      }}
                      className="flex items-center gap-2 h-10 px-[14px] bg-surface-2 border border-border rounded-[9px] text-[13.5px] hover:border-primary transition-colors"
                    >
                      <Code className="w-4 h-4" />
                      <span>Create new</span>
                    </button>
                  </div>
                </div>

                {/* Info Box */}
                <div className="bg-info/10 border border-info/20 rounded-[10px] p-4">
                  <div className="flex items-start gap-3">
                    <FileText className="w-4 h-4 text-info flex-none mt-0.5" />
                    <div className="text-sm">
                      <div className="font-semibold text-info">Docker Compose override</div>
                      <div className="text-text-muted mt-1 text-[12.5px]">
                        Override files allow you to customize services, add volumes, modify environment variables, and
                        configure networking without modifying the base compose file.
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Editor Header */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <FileText className="w-5 h-5 text-primary" />
                    <span className="font-mono text-[13px] font-medium">docker-compose.override.yml</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={downloadComposeFile}
                      className="p-2 bg-surface-2 border border-border hover:border-primary rounded-[9px] transition-colors"
                      title="Download file"
                    >
                      <Download className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => {
                        setEditMode(false);
                        setComposeOverride('');
                      }}
                      className="p-2 bg-surface-2 border border-border hover:border-primary rounded-[9px] transition-colors"
                      title="Close editor"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Code Editor */}
                <textarea
                  value={composeOverride}
                  onChange={(e) => handleComposeOverrideChange(e.target.value)}
                  className="w-full min-h-[320px] bg-surface-0 border border-border rounded-[10px] p-[14px] text-text-strong font-mono text-[12.5px] leading-relaxed resize-y outline-none focus:border-primary"
                  placeholder="Enter your Docker Compose override configuration..."
                  spellCheck={false}
                />

                {/* Editor Footer */}
                <div className="flex items-center justify-between text-[12px] text-text-faint">
                  <div className="flex items-center gap-4">
                    <span>Lines: {composeOverride.split('\n').length}</span>
                    <span>Characters: {composeOverride.length}</span>
                  </div>
                  <span>YAML</span>
                </div>
              </div>
            )}

            {uploadedFiles.length > 0 && (
              <div className="mt-4 space-y-2">
                <h4 className="text-[13.5px] font-semibold text-text-strong">Uploaded files</h4>
                {uploadedFiles.map((file, index) => (
                  <div
                    key={index}
                    className="flex items-center gap-[10px] px-[13px] py-[10px] bg-surface-2 border border-border-soft rounded-[9px]"
                  >
                    <FileText className="w-4 h-4 text-text-muted flex-none" />
                    <span className="flex-1 font-mono text-[12.5px]">{file}</span>
                    <button
                      onClick={() => setUploadedFiles(uploadedFiles.filter((_, i) => i !== index))}
                      className="flex text-text-faint hover:text-danger transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        );

      case 3: // Additional Files
        return (
          <div>
            <div className="text-base font-semibold mb-1">
              Additional files <span className="text-[12px] text-text-faint font-normal">· optional</span>
            </div>
            <p className="text-[13.5px] text-text-muted mb-4">
              Upload config files or certificates this app needs mounted at startup.
            </p>

            <label className="block border-[1.5px] border-dashed border-border rounded-[11px] p-[30px] text-center cursor-pointer text-text-muted hover:border-primary hover:text-text-strong transition-colors">
              <div className="flex justify-center mb-[9px]">
                <Upload className="w-7 h-7 text-text-faint" />
              </div>
              <div className="text-[13.5px] font-medium">Click to add a file</div>
              <div className="text-[12px] text-text-faint mt-[3px]">PEM, YAML, JSON, ENV · up to 5 MB each</div>
              <input type="file" onChange={(e) => handleFileUpload(e.target.files)} className="hidden" />
            </label>
          </div>
        );

      case 4: // Advanced Options
        return (
          <div>
            <div className="text-base font-semibold mb-1">
              Advanced options <span className="text-[12px] text-text-faint font-normal">· optional</span>
            </div>
            <p className="text-[13.5px] text-text-muted mb-5">
              Fine-tune port mappings and volume mounts. Sensible defaults are applied otherwise.
            </p>

            {/* Ports */}
            <div className="mb-6">
              <h4 className="text-[13.5px] font-semibold text-text-strong mb-3">Port mappings</h4>
              <div className="space-y-3 mb-3">
                {ports.map((port, index) => (
                  <div
                    key={index}
                    className="grid grid-cols-8 gap-3 items-center p-[14px] bg-surface-2 rounded-[10px] border border-border-soft"
                  >
                    <div className="col-span-2">
                      <input
                        type="number"
                        placeholder="Host port"
                        value={port.host || ''}
                        onChange={(e) => updatePort(index, 'host', parsePortInput(e.target.value))}
                        className="w-full h-10 bg-surface-0 border border-border rounded-[9px] text-text-strong px-[13px] text-[13px] font-mono outline-none focus:border-primary"
                      />
                    </div>
                    <div className="col-span-2">
                      <input
                        type="number"
                        placeholder="Container port"
                        value={port.container || ''}
                        onChange={(e) => updatePort(index, 'container', parsePortInput(e.target.value))}
                        className="w-full h-10 bg-surface-0 border border-border rounded-[9px] text-text-strong px-[13px] text-[13px] font-mono outline-none focus:border-primary"
                      />
                    </div>
                    <div className="col-span-2">
                      <select
                        value={port.protocol}
                        onChange={(e) => updatePort(index, 'protocol', e.target.value)}
                        className="w-full h-10 bg-surface-0 border border-border rounded-[9px] text-text-strong px-[13px] text-[13px] font-mono outline-none focus:border-primary"
                      >
                        <option value="tcp">TCP</option>
                        <option value="udp">UDP</option>
                      </select>
                    </div>
                    <div className="col-span-1 text-center">
                      <span className="text-[12px] text-success">✓ Available</span>
                    </div>
                    <div className="col-span-1 text-center">
                      <button
                        onClick={() => removePort(index)}
                        className="p-1 text-text-muted hover:text-danger transition-colors"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <button
                onClick={addPort}
                className="flex items-center gap-2 h-10 px-[14px] bg-surface-2 border border-border rounded-[9px] text-[13.5px] hover:border-primary transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>Add port</span>
              </button>
            </div>

            {/* Volumes */}
            <div>
              <h4 className="text-[13.5px] font-semibold text-text-strong mb-3">Volume mounts</h4>
              <div className="space-y-3 mb-3">
                {volumes.map((volume, index) => (
                  <div
                    key={index}
                    className="grid grid-cols-8 gap-3 items-center p-[14px] bg-surface-2 rounded-[10px] border border-border-soft"
                  >
                    <div className="col-span-3">
                      <input
                        type="text"
                        placeholder="Host path (optional)"
                        value={volume.hostPath || ''}
                        onChange={(e) => updateVolume(index, 'hostPath', e.target.value)}
                        className="w-full h-10 bg-surface-0 border border-border rounded-[9px] text-text-strong px-[13px] text-[13px] font-mono outline-none focus:border-primary"
                      />
                    </div>
                    <div className="col-span-3">
                      <input
                        type="text"
                        placeholder="Container path"
                        value={volume.containerPath}
                        onChange={(e) => updateVolume(index, 'containerPath', e.target.value)}
                        className="w-full h-10 bg-surface-0 border border-border rounded-[9px] text-text-strong px-[13px] text-[13px] font-mono outline-none focus:border-primary"
                      />
                    </div>
                    <div className="col-span-1 text-center">
                      <label className="flex items-center justify-center gap-1">
                        <input
                          type="checkbox"
                          checked={volume.readOnly || false}
                          onChange={(e) => updateVolume(index, 'readOnly', e.target.checked)}
                          className="w-4 h-4 accent-primary"
                        />
                        <span className="text-[12px]">RO</span>
                      </label>
                    </div>
                    <div className="col-span-1 text-center">
                      <button
                        onClick={() => removeVolume(index)}
                        className="p-1 text-text-muted hover:text-danger transition-colors"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <button
                onClick={addVolume}
                className="flex items-center gap-2 h-10 px-[14px] bg-surface-2 border border-border rounded-[9px] text-[13.5px] hover:border-primary transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>Add volume</span>
              </button>
            </div>
          </div>
        );

      case 5: // Validate & Preflight
        return (
          <div>
            <div className="text-base font-semibold mb-1">Validate &amp; preflight</div>
            <p className="text-[13.5px] text-text-muted mb-[18px]">
              Hola checks the configuration and your host before anything is applied. Nothing has been deployed yet.
            </p>

            {isLoading && (
              <div className="flex items-center justify-center py-8">
                <RotateCw className="w-5 h-5 animate-spin text-primary" />
                <span className="ml-2 text-sm">Running validation and preflight checks...</span>
              </div>
            )}

            {error && (
              <div className="bg-danger-weak border border-danger/20 text-danger rounded-card p-4 text-sm mb-3">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 flex-none mt-0.5" />
                  <div>
                    <div className="font-semibold">Validation error</div>
                    <div className="text-text-muted mt-1">{error}</div>
                  </div>
                </div>
              </div>
            )}

            {!isLoading && validationResult && (
              <div className="mb-4">
                <h4 className="text-[13.5px] font-semibold text-text-strong mb-2">Configuration validation</h4>
                <div className="flex flex-col gap-[10px]">
                  {validationResult.errors.map((err, index) => (
                    <CheckRow key={`e-${index}`} status="fail" title={err.field} message={err.message} />
                  ))}
                  {validationResult.warnings.map((warning, index) => (
                    <CheckRow
                      key={`w-${index}`}
                      status="warn"
                      title={warning.field || 'Warning'}
                      message={warning.message}
                    />
                  ))}
                  {validationResult.ok && validationResult.errors.length === 0 && (
                    <CheckRow status="pass" title="Configuration valid" message="All configuration checks passed" />
                  )}
                </div>
              </div>
            )}

            {!isLoading && preflightResult && (
              <div>
                <h4 className="text-[13.5px] font-semibold text-text-strong mb-2">System preflight checks</h4>
                <div className="flex flex-col gap-[10px]">
                  {preflightResult.checks.map((check, index) => (
                    <CheckRow
                      key={index}
                      status={check.status === 'pass' ? 'pass' : check.status === 'warn' ? 'warn' : 'fail'}
                      title={check.name}
                      message={check.detail}
                    />
                  ))}
                </div>
              </div>
            )}

            {!validationResult && !preflightResult && !isLoading && !error && (
              <div className="text-center py-8">
                <div className="text-text-muted text-sm">Click "Next" to run validation and preflight checks</div>
              </div>
            )}
          </div>
        );

      case 6: // Summary & Confirm
        return (
          <div>
            <div className="text-base font-semibold mb-1">Summary &amp; confirm</div>
            <p className="text-[13.5px] text-text-muted mb-[18px]">
              Review the deployment. On confirm, Hola kicks off the install job.
            </p>

            <div className="space-y-4 mb-4">
              {/* spec 005 US1/US3: offered when there's an actual choice to make
                  — enrolled in pre-release discovery with 2+ channels — or the
                  wizard was opened with an explicit ?channel= (e.g. the deployment
                  detail page's "Try <c> in a separate copy" link, or a per-channel
                  catalog install), which must show its choice even to an operator
                  who never enrolled. Either way there must be a real choice on
                  offer: an app the catalog publishes on exactly one channel
                  renders nothing, even when reached via ?channel=. */}
              {((enrolled && availableChannels.length > 1) || searchParams.has('channel')) &&
                channelOptions.length > 1 && (
                  <div>
                    <h4 className="text-[13.5px] font-semibold text-text-strong mb-2">Channel</h4>
                    <div className={channelSwitching ? 'pointer-events-none opacity-50' : undefined}>
                      <RadioGroup
                        name="channel"
                        value={followedChannel}
                        onChange={(next) => void switchChannel(next)}
                        options={channelOptions}
                      />
                    </div>
                    {channelSwitchError && <div className="mt-1.5 text-[12.5px] text-danger">{channelSwitchError}</div>}
                  </div>
                )}

              {/* spec 024: a newer catalog version fixes a waived vulnerability of this one. */}
              {supersession && (
                <SupersessionNotice
                  assessment={supersession}
                  kind="install"
                  acknowledged={supersessionAcked}
                  onAcknowledge={setSupersessionAcked}
                />
              )}

              {/* spec 023: what this version's images are and what was found, before
                  confirming. Absent for a draft with no pulled bundle. */}
              {draftApi.data?.bundleSupplyChain && (
                <div>
                  <h4 className="text-[13.5px] font-semibold text-text-strong mb-2">Images and supply chain</h4>
                  <SupplyChainPanel
                    record={draftApi.data.bundleSupplyChain}
                    sbomPath={
                      ociRef
                        ? undefined
                        : (image, platform) =>
                            `${API.catalog.versionSbom(app.id, version)}?${new URLSearchParams({
                              image,
                              platform,
                              ...(source ? { source } : {}),
                              channel: followedChannel,
                            })}`
                    }
                  />
                </div>
              )}

              {/* Restore-on-install (spec 007, FR-041): unconditional summary
                  acknowledgement whenever a restore is happening — naming
                  data AND credentials, and that jobs/webhooks/integrations
                  may fire the moment the app starts holding the restored
                  data (a cron job, a webhook subscription, a sync). */}
              {restoreChoice && (
                <div className="px-[15px] py-[13px] bg-warning-weak border border-warning/20 rounded-[10px]">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-warning flex-none mt-0.5" />
                    <span className="text-[13px] text-text-strong">
                      This install restores data <strong>and credentials</strong> from an existing copy. Any jobs,
                      webhooks or integrations the app runs may fire as soon as it starts.
                    </span>
                  </div>
                </div>
              )}

              {platformRefusal && (
                <div
                  role="alert"
                  data-testid="platform-compat-notice"
                  className="flex items-start gap-2 px-3 py-2 rounded-[10px] bg-danger/10 text-[13px] text-text-strong"
                >
                  <AlertTriangle className="w-4 h-4 text-danger flex-none mt-px" />
                  <span>
                    {platformRefusal.detail ?? 'This app version needs a newer version of Hola.'}{' '}
                    {platformRefusal.remediation}
                  </span>
                </div>
              )}

              <div>
                <h4 className="text-[13.5px] font-semibold text-text-strong mb-2">Deployment name &amp; address</h4>
                <input
                  type="text"
                  value={instanceName}
                  onChange={(e) => {
                    setInstanceName(e.target.value);
                    setNameTouched(true);
                  }}
                  placeholder={app.name}
                  className="w-full h-[38px] px-3 bg-surface-2 border border-border rounded-[10px] text-sm outline-none focus:border-primary transition"
                />
                <div className="mt-2 text-[12.5px] flex items-center gap-1.5 flex-wrap">
                  <span className="text-text-muted">Address:</span>
                  {availability ? (
                    <>
                      <span className="font-mono text-text-strong">
                        https://{availability.host || `${subdomain || '…'}.…`}
                      </span>
                      {availability.available ? (
                        <span className="inline-flex items-center gap-1 text-success">
                          <Check className="w-3.5 h-3.5" /> available
                        </span>
                      ) : (
                        <span className="text-danger">
                          {availability.reason === 'taken'
                            ? '· already in use — pick a different name'
                            : availability.reason === 'reserved'
                              ? '· reserved — pick a different name'
                              : '· enter a valid name'}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="font-mono text-text-faint">checking {subdomain}.…</span>
                  )}
                </div>
                {/* spec 005 FR-017: a channel-differentiated copy explains ITSELF —
                    gated on the channel the copy will actually follow (explicit
                    OR implied by a pinned pre-release version), not just an
                    explicit selection, so an implied non-stable channel gets the
                    same honest note. Swaps the blunt "additional instance"
                    warning for one naming the channel and the empty-data start. */}
                {followedChannel !== STABLE_CHANNEL ? (
                  <div className="mt-2 flex items-start gap-2 px-3 py-2 rounded-[10px] bg-info/10 text-[12.5px] text-text-muted">
                    <AlertTriangle className="w-4 h-4 text-info flex-none mt-px" />
                    <span>
                      This copy follows the {followedChannel} channel: it receives {followedChannel} releases as well as
                      stable ones, and starts with empty data. Give it a distinct name so it gets its own address.
                    </span>
                  </div>
                ) : (
                  allowMultiple && (
                    <div className="mt-2 flex items-start gap-2 px-3 py-2 rounded-[10px] bg-warning/10 text-[12.5px] text-text-muted">
                      <AlertTriangle className="w-4 h-4 text-warning flex-none mt-px" />
                      <span>
                        Installing an additional instance. Give it a distinct name so it gets its own address and data.
                      </span>
                    </div>
                  )
                )}
              </div>

              {/* #162: optional Compose profiles the app declares — each enables an
                  extra service (e.g. a heavier, opt-in dependency). */}
              {profiles && profiles.length > 0 && (
                <div>
                  <h4 className="text-[13.5px] font-semibold text-text-strong mb-2">Optional services</h4>
                  <ProfileOptions
                    profiles={profiles}
                    selected={selectedProfiles}
                    onToggle={(key, checked) => {
                      setSelectedProfiles((prev) => {
                        const next = new Set(prev);
                        if (checked) next.add(key);
                        else next.delete(key);
                        return next;
                      });
                    }}
                  />
                  <p className="mt-1.5 text-[12px] text-text-muted">
                    Enabling an optional service starts extra containers and uses more resources. You can change these
                    later on the app's page.
                  </p>
                </div>
              )}

              <div>
                <h4 className="text-[13.5px] font-semibold text-text-strong mb-2">System variable overrides</h4>
                {Object.keys(systemOverrides).length > 0 ? (
                  <div className="bg-surface-2 border border-border-soft rounded-[11px] overflow-hidden">
                    {Object.entries(systemOverrides).map(([key, value]) => (
                      <div
                        key={key}
                        className="flex justify-between items-center px-4 py-3 border-b border-border-soft last:border-b-0"
                      >
                        <span className="text-[13px] text-text-muted">{key}</span>
                        <span className="text-[13px] font-mono">
                          {systemEnvVars.find((v) => v.key === key)?.isSecret ? '••••••••' : value}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[13px] text-text-muted">No system variables overridden</div>
                )}
              </div>

              <div>
                <h4 className="text-[13.5px] font-semibold text-text-strong mb-2">Application variables</h4>
                {envVars.filter((env) => env.key).length > 0 ? (
                  <div className="bg-surface-2 border border-border-soft rounded-[11px] overflow-hidden">
                    {envVars
                      .filter((env) => env.key)
                      .map((env, index) => (
                        <div
                          key={index}
                          className="flex justify-between items-center px-4 py-3 border-b border-border-soft last:border-b-0"
                        >
                          <span className="text-[13px] text-text-muted">{env.key}</span>
                          <span className="text-[13px] font-mono">{env.isSecret ? '••••••••' : env.value}</span>
                        </div>
                      ))}
                  </div>
                ) : (
                  <div className="text-[13px] text-text-muted">No application variables configured</div>
                )}
              </div>

              <div>
                <h4 className="text-[13.5px] font-semibold text-text-strong mb-2">Port mappings</h4>
                {ports.filter((port) => port.host && port.container).length > 0 ? (
                  <div className="bg-surface-2 border border-border-soft rounded-[11px] overflow-hidden">
                    {ports
                      .filter((port) => port.host && port.container)
                      .map((port, index) => (
                        <div
                          key={index}
                          className="flex justify-between items-center px-4 py-3 border-b border-border-soft last:border-b-0"
                        >
                          <span className="text-[13px] font-mono">
                            {port.host}:{port.container}
                          </span>
                          <span className="text-[13px] text-text-muted uppercase">{port.protocol}</span>
                        </div>
                      ))}
                  </div>
                ) : (
                  <div className="text-[13px] text-text-muted">No port mappings configured</div>
                )}
              </div>

              <div>
                <h4 className="text-[13.5px] font-semibold text-text-strong mb-2">Volume mounts</h4>
                {volumes.filter((volume) => volume.containerPath).length > 0 ? (
                  <div className="bg-surface-2 border border-border-soft rounded-[11px] overflow-hidden">
                    {volumes
                      .filter((volume) => volume.containerPath)
                      .map((volume, index) => (
                        <div
                          key={index}
                          className="flex justify-between items-center px-4 py-3 border-b border-border-soft last:border-b-0"
                        >
                          <span className="text-[13px] font-mono">
                            {volume.hostPath || '<auto>'}:{volume.containerPath}
                          </span>
                          <span className="text-[13px] text-text-muted">
                            {volume.readOnly ? 'READ-ONLY' : 'READ-WRITE'}
                          </span>
                        </div>
                      ))}
                  </div>
                ) : (
                  <div className="text-[13px] text-text-muted">No volume mounts configured</div>
                )}
              </div>
            </div>

            {installPreflight && (
              <div
                role="alert"
                data-testid="install-preflight-blocked"
                className="flex items-start gap-3 px-4 py-[14px] rounded-[11px] bg-danger-weak border border-danger/20 text-danger mb-4"
              >
                <AlertTriangle className="w-5 h-5 flex-none mt-0.5" />
                <div>
                  <div className="text-[13.5px] font-semibold">
                    {'error' in installPreflight
                      ? 'Could not run preflight'
                      : `Preflight failed for ${subdomain ? `'${subdomain}'` : 'this install'}`}
                  </div>
                  {'error' in installPreflight ? (
                    <div className="text-[12.5px] text-text-muted mt-0.5">{installPreflight.error}</div>
                  ) : (
                    installPreflight.failed.map((check) => (
                      <div key={check.name} className="text-[12.5px] text-text-muted mt-0.5">
                        <span className="font-mono">{check.name}</span>: {check.detail ?? 'failed'}
                        {check.remediation ? ` ${check.remediation}` : ''}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {draftFinalization.error &&
              (() => {
                const alreadyInstalled = asAlreadyInstalled(draftFinalization.errorDetails);
                return (
                  <div className="flex items-start gap-3 px-4 py-[14px] rounded-[11px] bg-danger-weak border border-danger/20 text-danger mb-4">
                    <AlertTriangle className="w-5 h-5 flex-none mt-0.5" />
                    <div>
                      <div className="text-[13.5px] font-semibold">Could not install</div>
                      {alreadyInstalled ? (
                        // spec 005 US4: the server refused a conflicting single-instance
                        // install — turn it into Switch / Open / Install-separate rather
                        // than a dead-end message.
                        <AlreadyInstalledPanel
                          details={alreadyInstalled}
                          requestedChannel={followedChannel}
                          onSwitch={handleSwitchExisting}
                          onInstallSeparate={handleInstallSeparate}
                        />
                      ) : (
                        <>
                          <div className="text-[12.5px] text-text-muted mt-0.5">{draftFinalization.error}</div>
                          {/* spec 004: a 409 PROVIDER_EXISTS names the deployment already
                            providing the contract — link straight to it. */}
                          {(() => {
                            const details = draftFinalization.errorDetails as {
                              code?: string;
                              existing?: { id?: string; name?: string };
                            } | null;
                            if (details?.code !== 'PROVIDER_EXISTS' || !details.existing?.id) return null;
                            return (
                              <Link
                                to={`/deployments/${details.existing.id}`}
                                className="inline-block mt-1.5 text-primary hover:underline text-[12.5px]"
                              >
                                View {details.existing.name ?? 'the existing install'} →
                              </Link>
                            );
                          })()}
                        </>
                      )}
                    </div>
                  </div>
                );
              })()}

            <div className="flex items-start gap-3 px-4 py-[14px] rounded-[11px] bg-info/10">
              <div className="w-5 h-5 bg-info rounded-full flex items-center justify-center flex-none mt-0.5">
                <span className="text-xs text-white font-bold">i</span>
              </div>
              <div>
                <div className="text-[13.5px] font-semibold text-info">Ready to install</div>
                <div className="text-[12.5px] text-text-muted mt-0.5">
                  The installation will begin immediately after confirmation. You can monitor progress in the
                  deployments section.
                </div>
              </div>
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  const isLastStep = currentStep === steps.length - 1;

  return (
    <div className="animate-fadein max-w-[860px] mx-auto">
      {/* Header */}
      <div className="flex items-center gap-[14px] mb-6">
        <AppIcon name={app.name} emoji={app.icon} size={48} />
        <div className="min-w-0">
          <div className="text-[21px] font-semibold tracking-[-0.02em] break-words">Install {app.name}</div>
          {mcpEndpoints.length > 0 && (
            <div data-testid="mcp-support-line" className="text-[12.5px] text-text-muted mt-0.5">
              MCP: {mcpEndpoints.length} {mcpEndpoints.length === 1 ? 'endpoint' : 'endpoints'} (off until enabled)
            </div>
          )}
          <div className="text-[13px] text-text-muted mt-0.5">
            Version <span className="font-mono">{version}</span> · Step {currentStep + 1} — {steps[currentStep].name}
          </div>
        </div>
      </div>

      {/* Loading State */}
      {isLoading && !draftId && (
        <div className="flex items-center bg-surface-1 border border-border rounded-[14px] p-6">
          <RotateCw className="w-5 h-5 animate-spin text-primary mr-3" />
          <span className="text-sm">Creating installation draft...</span>
        </div>
      )}

      {/* Error State */}
      {error && !draftId && (
        <DraftErrorPanel
          message={error}
          code={createDraftHook.errorCode}
          details={createDraftHook.errorDetails}
          source={source}
          onRetry={retryDraft}
        />
      )}

      {/* Wizard Content - only show when draft is ready. Restore-on-install
          (spec 007, FR-038): the restore step is the one exception — it must
          render BEFORE a draft exists, since the choice it collects is what
          seeds the draft (research R1). */}
      {(draftId || currentStep === 0) && (
        <>
          {/* Progress Stepper */}
          <div className="flex items-center mb-[26px] overflow-x-auto">
            {steps.map((step, index) => {
              const done = index < currentStep;
              const active = index === currentStep;
              const clickable = done;
              const circleClass = done
                ? 'bg-success-weak text-success border-success'
                : active
                  ? 'bg-primary-weak text-primary border-primary'
                  : 'bg-surface-2 text-text-muted border-border';
              return (
                <React.Fragment key={step.id}>
                  <div
                    onClick={clickable ? () => setCurrentStep(index) : undefined}
                    className={`flex items-center gap-[9px] flex-none ${clickable ? 'cursor-pointer' : ''}`}
                  >
                    <div
                      className={`w-7 h-7 flex-none rounded-full flex items-center justify-center text-[12.5px] font-semibold font-mono border-[1.5px] ${circleClass}`}
                    >
                      {done ? <Check className="w-[14px] h-[14px]" /> : index + 1}
                    </div>
                    <span
                      className={`hidden md:block text-[12.5px] font-medium whitespace-nowrap ${active || done ? 'text-text-strong' : 'text-text-faint'}`}
                    >
                      {step.name}
                    </span>
                  </div>
                  {index < steps.length - 1 && (
                    <div
                      className={`flex-1 h-[2px] mx-[6px] sm:mx-[10px] rounded min-w-[8px] sm:min-w-[14px] ${index < currentStep ? 'bg-success' : 'bg-border'}`}
                    />
                  )}
                </React.Fragment>
              );
            })}
          </div>

          {/* Step Content */}
          <div className="bg-surface-1 border border-border rounded-[14px] p-4 sm:p-6">
            {renderStepContent()}

            {/* Navigation */}
            <div className="flex items-center gap-3 mt-6 pt-5 border-t border-border-soft">
              <button
                onClick={handleBack}
                disabled={currentStep === 0}
                className="h-11 sm:h-[42px] px-[18px] bg-transparent text-text-muted border border-border rounded-[10px] text-sm font-semibold hover:text-text-strong hover:border-text-faint disabled:opacity-50 transition-colors"
              >
                Back
              </button>
              <div className="flex-1" />
              {isLastStep ? (
                <button
                  onClick={() => void handleInstall()}
                  disabled={
                    isLoading ||
                    availability?.available === false ||
                    Boolean(platformRefusal) ||
                    (Boolean(supersession) && !supersessionAcked)
                  }
                  className="h-11 sm:h-[42px] px-[22px] flex items-center gap-2 whitespace-nowrap bg-brand text-brand-contrast rounded-[10px] text-sm font-semibold shadow-primary-glow hover:brightness-95 disabled:opacity-50 transition"
                >
                  {isLoading ? (
                    <>
                      <RotateCw className="w-4 h-4 animate-spin" />
                      Installing…
                    </>
                  ) : (
                    'Install'
                  )}
                </button>
              ) : (
                <button
                  onClick={handleNext}
                  disabled={!canProceed()}
                  className="h-11 sm:h-[42px] px-[22px] flex items-center gap-2 whitespace-nowrap bg-brand text-brand-contrast rounded-[10px] text-sm font-semibold shadow-primary-glow hover:brightness-95 disabled:opacity-50 transition"
                >
                  Next
                  <ChevronRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
