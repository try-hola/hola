import React, { useEffect, useMemo, useState } from 'react';
import { useParams, Link, useSearchParams, useNavigate } from 'react-router-dom';
import { LogsViewer } from '../components/LogsViewer';
import { JobTracker } from '../components/JobTracker';
import {
  Play,
  Square,
  RotateCcw,
  Trash2,
  ExternalLink,
  Globe,
  Settings,
  Activity,
  BarChart3,
  Shield,
  Clock,
  Edit,
  Eye,
  EyeOff,
  Plus,
  X,
  RotateCw,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Copy,
  ArrowUpCircle,
} from 'lucide-react';
import type { AppEnvVar, SupersessionAssessment, ValidationIssue } from '@hola/shared';
import { API, requiredAcknowledgement, STABLE_CHANNEL, SUPERSESSION_ERROR_CODES } from '@hola/shared';
import type { GrantRef } from '@hola/shared';
import { validateParams, generateSecretValue, hasParamSpec } from '@hola/shared/param-validate';
import { BACKUP_CONTRACT_REF, CONTRACTS, providerGrantsFor } from '@hola/shared/contracts';
import type { ProviderGrantKind } from '@hola/shared/contracts';
import { McpConsentBlock } from '../components/mcp/McpConsentBlock';
import { toggled } from '../components/mcp/format';
import { AppIcon } from '../components/ui/AppIcon';
import { StatusDot, StatusBadge } from '../components/ui/StatusBadge';
import { WaitingOnNotice } from '../components/ui/WaitingOn';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { defaultRestoreData } from '../utils/rollback';
import { ChannelPill, pillFor } from '../components/ui/ChannelPill';
import { SignatureBadge } from '../components/ui/SignatureBadge';
import { SupplyChainPanel } from '../components/SupplyChainPanel';
import { SupersessionNotice } from '../components/SupersessionNotice';
import { ParamField } from '../components/ui/fields/ParamField';
import {
  useDeploymentDetailApi,
  useDeploymentHistoryApi,
  useDeploymentConfigApi,
  useDeploymentUpdateCheckApi,
  useVersionMcpEndpoints,
} from '../hooks/useDeploymentDetailApi';
import { useCatalogAppApi } from '../hooks/useCatalogApi';
import { usePrereleaseEnrolment } from '../hooks/usePrereleaseEnrolment';
import { TransientNotice } from '../components/ui/TransientNotice';
import { contractByRef, useContractsApi } from '../hooks/useContractsApi';
import { AppBackupCoverage } from '../components/BackupCoverage';
import { TailscaleIngressCard } from '../components/TailscaleIngressCard';
import { ProfilesCard } from '../components/ProfilesCard';
import { GrantsPanel } from '../components/GrantsPanel';
import { DeploymentMcpSection } from '../components/mcp/DeploymentMcpSection';
import { useTailscaleIngressApi } from '../hooks/useTailscaleIngressApi';
import { subscribeDeploymentDeleted } from '../state/useGlobalQueryEvents';
import { composeLiteralExplanation } from '../utils/compose-literal';

// `hasParamSpec` (whether a row is catalog-declared vs a deletable custom var)
// is imported from @hola/shared/param-validate so it can't drift from the
// server's own definition as new spec fields are added.

// Copy for the destructive remove confirmation (mirrored on the deployments
// list, which offers the same action per row).
const REMOVE_DIALOG_BODY =
  'This permanently removes the deployment: it stops and deletes the containers, ' +
  "deprovisions SSO, releases the route, and deletes its data. This can't be undone.";

// Operator-facing label for a raw privilege KIND (F06's `legacyGranted` reports
// kinds, not refs, because a legacy grant never had a contract ref). Read off the
// same contract table the consent step renders from, so the legacy row and the
// wizard describe the same privilege in the same words.
const LEGACY_GRANT_LABELS: Partial<Record<ProviderGrantKind, string>> = Object.fromEntries(
  CONTRACTS.flatMap((c) => (c.providerGrant ? [[c.providerGrant.kind, c.providerGrant.label]] : [])),
);

// Decorative sparkline bar heights — computed once at module load (the values
// are illustrative, not real time-series data).
const SPARK_BARS = Array.from({ length: 34 }, (_, i) => 30 + ((i * 37) % 70));

// A resource value is only renderable as a progress bar when it's a percentage;
// otherwise we show the raw value without a misleading fixed-width bar.
const percentWidth = (val: string): string | null => {
  const m = /^\s*(\d+(?:\.\d+)?)\s*%\s*$/.exec(val);
  if (!m) return null;
  return `${Math.max(0, Math.min(100, parseFloat(m[1])))}%`;
};

const formatDateTime = (dateString: string): string => {
  const date = new Date(dateString);
  return date.toLocaleDateString() + ' ' + date.toLocaleTimeString();
};

const getDuration = (startedAt: string, finishedAt: string): string => {
  const start = new Date(startedAt);
  const end = new Date(finishedAt);
  const diffMs = end.getTime() - start.getTime();
  const diffSecs = Math.round(diffMs / 1000);

  if (diffSecs < 60) {
    return `${diffSecs}s`;
  } else if (diffSecs < 3600) {
    const mins = Math.floor(diffSecs / 60);
    const secs = diffSecs % 60;
    return `${mins}m ${secs}s`;
  } else {
    const hours = Math.floor(diffSecs / 3600);
    const mins = Math.floor((diffSecs % 3600) / 60);
    return `${hours}h ${mins}m`;
  }
};

const tabs = [
  { id: 'overview', name: 'Overview', icon: Activity },
  { id: 'logs', name: 'Logs', icon: Activity },
  { id: 'metrics', name: 'Metrics', icon: BarChart3 },
  { id: 'backups', name: 'Backups', icon: Shield },
  { id: 'configuration', name: 'Configuration', icon: Settings },
  { id: 'permissions', name: 'Permissions', icon: Shield },
  { id: 'history', name: 'History', icon: Clock },
];

export const DeploymentDetail: React.FC = () => {
  const { deploymentId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState(searchParams.get('tab') || 'overview');
  const [historyPage, setHistoryPage] = useState(1);

  // Use API hooks for data fetching
  const {
    data: deployment,
    loading,
    error,
    refetch: refetchDeployment,
    updateConfiguration,
    executeAction,
    upgradeDeployment,
    removeDeployment,
    rollbackDeployment,
  } = useDeploymentDetailApi(deploymentId);

  // Private-ingress status (spec 010), shared with the overview card through
  // the same query key, so this adds no request. Needed to decide the address
  // the page offers for a `tailscale-only` app (#596).
  const { data: tsData } = useTailscaleIngressApi(deploymentId);

  // Richer, on-demand update check (#299). Only fires when the cheap
  // updateAvailable signal is set, so a bundle pull happens for an actual update
  // — never on every detail view. Feeds the upgrade dialog the real facts
  // (breaking / pre-upgrade backup / notes) and, for a guided upgrade, the next
  // safe waypoint version instead of a bare "update available".
  const { data: updateCheck } = useDeploymentUpdateCheckApi(deploymentId, !!deployment?.updateAvailable);

  // Backup coverage for the Backups tab: this app's own declared role comes from
  // the deployment detail, but "is anything actually taking backups?" is a
  // property of the install as a whole, so the rollup answers it here too.
  const { data: contractsData, loading: contractsLoading } = useContractsApi();
  // A non-ok path (waypoint/floor) means the server would reject a one-shot jump
  // to latest, so the dialog steers to the suggested version rather than offering
  // a promote that fails.
  const guidedPath = updateCheck?.path && updateCheck.path.ok === false ? updateCheck.path : null;
  const upgradeTargetVersion = guidedPath ? guidedPath.suggestedVersion : deployment?.latestVersion;

  const navigate = useNavigate();

  // Deletion-while-viewing redirect (spec.md User Story 2 / research.md R9):
  // the global SSE handler fires for EVERY `deployment_deleted` event, so only
  // react when it matches the deployment this page is currently showing.
  useEffect(() => {
    const unsubscribe = subscribeDeploymentDeleted((deletedId) => {
      if (deletedId === deploymentId) {
        navigate('/deployments', { state: { notice: `${deployment?.name ?? 'The app'} was removed` } });
      }
    });
    return unsubscribe;
  }, [deploymentId, deployment?.name, navigate]);

  // Removal confirmation dialog state. Removal is destructive (full teardown +
  // record deletion), so it's gated behind a confirm step rather than firing on
  // the first click.
  const [showRemoveConfirm, setShowRemoveConfirm] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  // Set only when a normal uninstall has been refused because the containers
  // could not be stopped; switches the dialog to the explicit force path (F09).
  const [canForceRemove, setCanForceRemove] = useState(false);
  const [showUpgradeConfirm, setShowUpgradeConfirm] = useState(false);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  // Spec 012 (#531): the grants an upgrade adds, as the server reported them on
  // a GRANT_CONSENT_REQUIRED refusal, and the operator's answer to each.
  const [upgradeGrants, setUpgradeGrants] = useState<GrantRef[] | null>(null);
  const [upgradeAnswers, setUpgradeAnswers] = useState<Record<string, 'grant' | 'decline'>>({});
  // Slice 05: MCP endpoints ticked in the upgrade dialog; none unless the operator ticks them.
  const [upgradeMcpTicked, setUpgradeMcpTicked] = useState<Set<string>>(new Set());
  // Spec 024: an upgrade to an explicit older version (the guided path's waypoint)
  // the server refused as superseded, and the operator's confirmation of it.
  const [upgradeSupersession, setUpgradeSupersession] = useState<SupersessionAssessment | null>(null);
  const [upgradeSupersessionAcked, setUpgradeSupersessionAcked] = useState(false);
  const targetMcp = useVersionMcpEndpoints(
    deployment?.app,
    upgradeTargetVersion,
    showUpgradeConfirm && !!deployment?.updateAvailable,
  );
  // What the target version adds or changes, against what this release declares today.
  const upgradeMcpOffer = (() => {
    if (!targetMcp.endpoints) return [];
    const held = new Map(
      (deployment?.contracts?.mcp?.endpoints ?? []).map((e) => [
        e.id,
        JSON.stringify([e.service, e.port, e.path, e.auth, e.params ?? null]),
      ]),
    );
    return targetMcp.endpoints.filter(
      (e) => held.get(e.id) !== JSON.stringify([e.service, e.port, e.path, e.auth, e.params ?? null]),
    );
  })();
  // Rollback dialog (#584). `restoreData` is seeded from the server's
  // assessment each time the dialog opens (see `defaultRestoreData`).
  const [showRollbackConfirm, setShowRollbackConfirm] = useState(false);
  const [rollbackError, setRollbackError] = useState<string | null>(null);
  // Spec 024: the warning a completed rollback request returned (never a refusal).
  const [rollbackWarning, setRollbackWarning] = useState<SupersessionAssessment | undefined>(undefined);
  const [rollbackRestoreData, setRollbackRestoreData] = useState(false);

  const {
    data: historyData,
    loading: historyLoading,
    refetch: refetchHistory,
  } = useDeploymentHistoryApi(deploymentId, historyPage);

  // Spec 005: the app's declared (published) channels, for the Overview
  // Channel block's Join actions and the separate-copy link. Fails soft (see
  // the hook) — falls back to nothing extra when the catalog is unavailable,
  // so the block still renders Follows/Running/Leave from the deployment's
  // own record rather than breaking the page.
  const { data: catalogApp } = useCatalogAppApi(deployment?.app ?? '');
  // Enrolment gates discovery only (Join, the separate-copy link): fails
  // closed while loading/erroring, and never affects an existing copy's own
  // pill/Leave action (FR-002/FR-003). Called unconditionally, before the
  // loading/error/not-found early returns below, to keep hook order stable.
  const enrolled = usePrereleaseEnrolment();
  const [channelSaving, setChannelSaving] = useState(false);
  const [channelError, setChannelError] = useState<string | null>(null);
  const [channelWarning, setChannelWarning] = useState<string | null>(null);
  // Which Join/Leave confirmation is open, and for which channel — supports
  // one Join button per published non-stable channel not already followed.
  const [channelDialog, setChannelDialog] = useState<{ mode: 'join' | 'leave'; channel: string } | null>(null);

  // Form state
  const [isEditing, setIsEditing] = useState(false);
  const [showSecrets, setShowSecrets] = useState<{ [key: string]: boolean }>({});
  const [operationLoading, setOperationLoading] = useState<{ [key: string]: boolean }>({});
  // Collapses `advanced`/`autoDetected` env rows out of view by default (mirrors InstallWizard).
  const [showAdvancedConfig, setShowAdvancedConfig] = useState(false);

  // The active release's real config (typed appEnv rows + whatever system
  // overrides the operator set at install time) — replaces the old hardcoded
  // Nextcloud-flavored placeholder state.
  const {
    data: configData,
    loading: configLoading,
    error: configError,
    refetch: refetchConfig,
  } = useDeploymentConfigApi(deploymentId);

  // Editable working copies. Reset from the server whenever a fresh config
  // arrives and we're NOT mid-edit, so a background refetch never clobbers
  // in-progress changes.
  const [envVars, setEnvVars] = useState<AppEnvVar[]>([]);
  const [systemOverrides, setSystemOverrides] = useState<{ [key: string]: string }>({});
  // Keys the operator has actually touched this session — a field's validation
  // error only surfaces after it's been edited (mirrors InstallWizard step 0).
  const [touchedKeys, setTouchedKeys] = useState<Set<string>>(new Set());
  const [saveError, setSaveError] = useState<string | null>(null);
  // A saved change the server could not apply yet (e.g. the app is stopped).
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  // MCP endpoints a settings change moved out of consent (slice 05, D05-8), from the PATCH response.
  const [mcpReconsent, setMcpReconsent] = useState<string[]>([]);

  useEffect(() => {
    if (!configData || isEditing) return;
    setEnvVars(configData.appEnv);
    setSystemOverrides(configData.systemOverrides);
  }, [configData, isEditing]);

  // Every row's issues against its own spec (legacy/custom rows with no spec
  // reduce to just the required-tri-state check — see param-validate.ts).
  //
  // A row the server withheld the value of (F03: this user lacks
  // `read:secrets`) arrives with `value: ''`, which the required check would
  // read as "the operator cleared a required secret". It is stored and unchanged,
  // so it is relaxed to optional for validation only — leaving it blank means
  // "keep what is stored", which is exactly what the server does with it.
  const paramIssues = useMemo(
    () => validateParams(envVars.map((e) => (e.valueRedacted && !e.value ? { ...e, required: false } : e))),
    [envVars],
  );
  const issuesForKey = (key: string): ValidationIssue[] =>
    touchedKeys.has(key) ? paramIssues.filter((i) => i.path === `env.${key}`) : [];

  // Handle tab changes
  // Note: handleTabChange was unused; tabs update via inline onClick handlers above.

  // Early return for loading/error states
  if (loading && !deployment) {
    return (
      <div className="flex items-center justify-center min-h-96">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-text-muted">Loading deployment details...</p>
        </div>
      </div>
    );
  }

  if (error && !deployment) {
    return (
      <div className="flex items-center justify-center min-h-96">
        <div className="text-center">
          <AlertTriangle className="w-12 h-12 text-danger mx-auto mb-4" />
          <h3 className="text-lg font-medium mb-2">Failed to load deployment</h3>
          <p className="text-text-muted mb-4">{error}</p>
          <button
            onClick={() => refetchDeployment()}
            className="bg-primary text-primary-contrast px-4 py-2 rounded-lg text-sm font-medium hover:bg-primary/90 transition-colors"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  if (!deployment) {
    return (
      <div className="flex items-center justify-center min-h-96">
        <div className="text-center">
          <h3 className="text-lg font-medium mb-2">Deployment not found</h3>
          <p className="text-text-muted mb-4">The requested deployment could not be found.</p>
          <Link
            to="/deployments"
            className="bg-primary text-primary-contrast px-4 py-2 rounded-lg text-sm font-medium hover:bg-primary/90 transition-colors"
          >
            Back to Deployments
          </Link>
        </div>
      </div>
    );
  }

  // Add a free-form custom variable (no manifest spec — plain key/value/secret).
  const addDeploymentEnvVar = () => {
    setEnvVars([...envVars, { key: '', value: '', isSecret: false, description: '' }]);
  };

  const updateDeploymentEnvVar = <K extends keyof AppEnvVar>(index: number, field: K, value: AppEnvVar[K]) => {
    const updated = [...envVars];
    updated[index] = { ...updated[index], [field]: value };
    setEnvVars(updated);
    const key = updated[index].key;
    if (key) setTouchedKeys((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
  };

  // Only a row with no manifest-declared spec can be removed from the editor —
  // a spec-bearing row is catalog-declared and should only ever be re-valued.
  const removeDeploymentEnvVar = (index: number) => {
    setEnvVars(envVars.filter((_, i) => i !== index));
  };

  // ParamField's onChange for a typed (spec-bearing) row.
  const handleParamChange = (index: number, value: string) => {
    updateDeploymentEnvVar(index, 'value', value);
  };

  // Fill a secret field with a random value: the manifest's own `generate`
  // recipe (hex/base64/fernet) when the row has one, else a legacy hex-32
  // fallback for specless secrets. Reveals it so the operator can see/copy it.
  const generateSecret = (index: number) => {
    const spec = envVars[index];
    // A specless secret (no `generate` recipe) falls back to 32 random bytes as
    // hex — exactly what generateSecretValue({ kind: 'hex' }) mints by default.
    const value = generateSecretValue(spec?.generate ?? { kind: 'hex' });
    if (spec?.key) setShowSecrets((prev) => ({ ...prev, [spec.key]: true }));
    updateDeploymentEnvVar(index, 'value', value);
  };

  const toggleSecretVisibility = (key: string) => {
    setShowSecrets((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // System overrides are an arbitrary operator-set key/value map (no fixed
  // platform-wide var list exists server-side) — add/update/remove directly.
  const addSystemOverride = () => {
    // Pick a placeholder key that doesn't collide with an existing one.
    let key = 'NEW_VAR';
    let n = 2;
    while (Object.prototype.hasOwnProperty.call(systemOverrides, key)) {
      key = `NEW_VAR_${n++}`;
    }
    setSystemOverrides({ ...systemOverrides, [key]: '' });
  };

  const renameSystemOverride = (oldKey: string, newKey: string) => {
    if (!newKey || newKey === oldKey || Object.prototype.hasOwnProperty.call(systemOverrides, newKey)) return;
    const { [oldKey]: value, ...rest } = systemOverrides;
    setSystemOverrides({ ...rest, [newKey]: value });
  };

  const updateSystemOverride = (key: string, value: string) => {
    setSystemOverrides({ ...systemOverrides, [key]: value });
  };

  const removeSystemOverride = (key: string) => {
    const rest = { ...systemOverrides };
    delete rest[key];
    setSystemOverrides(rest);
  };

  const handleAction = async (action: 'start' | 'stop' | 'restart') => {
    if (!deployment) return;

    const operationKey = `action-${action}`;
    setOperationLoading((prev) => ({ ...prev, [operationKey]: true }));

    try {
      await executeAction(action);
      // TODO: Show success message
    } catch (error) {
      console.error(`Error performing ${action}:`, error);
      // TODO: Show error message to user
    } finally {
      setOperationLoading((prev) => ({ ...prev, [operationKey]: false }));
    }
  };

  // Confirmed upgrade to the latest catalog version. The server carries env/secrets +
  // system overrides forward and snapshots first when the target requires it.
  const confirmUpgrade = async (version?: string) => {
    if (!deployment || !deployment.updateAvailable) return;
    if (upgradeGrants && upgradeGrants.some((g) => !upgradeAnswers[g.id])) {
      setUpgradeError('Grant or decline each privilege this upgrade adds.');
      return;
    }
    // Spec 024: the server refused this target as superseded; resending without
    // the operator's confirmation would only be refused again.
    if (upgradeSupersession && !upgradeSupersessionAcked) {
      setUpgradeError('Confirm the waived vulnerability below to upgrade anyway.');
      return;
    }
    setUpgradeError(null);
    setOperationLoading((prev) => ({ ...prev, upgrade: true }));
    try {
      // #299: for a guided upgrade the target latest is unreachable in one hop
      // (server skip-guard rejects it), so promote to the next safe waypoint
      // version instead; a plain bump promotes straight to latest.
      // Spec 012: once the server has named the grants this upgrade adds, send
      // the operator's answer to each — consent or decline, never implied.
      const answered = (kind: 'contract' | 'elevated', answer: 'grant' | 'decline') =>
        (upgradeGrants ?? [])
          .filter((g) => (g.kind === 'elevated') === (kind === 'elevated') && upgradeAnswers[g.id] === answer)
          .map((g) => g.id);
      const answers = upgradeGrants
        ? {
            grants: answered('contract', 'grant'),
            declinedGrants: answered('contract', 'decline'),
            elevatedConsents: answered('elevated', 'grant'),
            declinedElevated: answered('elevated', 'decline'),
          }
        : {};
      // Slice 05: only endpoints the operator ticked; an unanswered MCP block never blocks an upgrade.
      const mcpConsents = upgradeMcpOffer.filter((e) => upgradeMcpTicked.has(e.id)).map((e) => e.id);
      // Spec 024: only what the operator ticked, in the form the refusal named.
      const supersessionAck =
        upgradeSupersession && upgradeSupersessionAcked
          ? requiredAcknowledgement(upgradeSupersession) === 'override'
            ? { allowExploited: true }
            : { allowSuperseded: true }
          : {};
      const body = {
        ...(version ? { version } : {}),
        ...answers,
        ...(mcpConsents.length ? { mcpConsents } : {}),
        ...supersessionAck,
      };
      await upgradeDeployment(Object.keys(body).length ? body : undefined);
      setShowUpgradeConfirm(false);
      setUpgradeGrants(null);
      setUpgradeAnswers({});
      setUpgradeMcpTicked(new Set());
      setUpgradeSupersession(null);
      setUpgradeSupersessionAcked(false);
    } catch (error) {
      console.error('Error upgrading deployment:', error);
      const details = (
        error as { details?: { code?: string; unanswered?: GrantRef[]; supersession?: SupersessionAssessment } }
      ).details;
      const supersededCodes: Array<string | undefined> = [
        SUPERSESSION_ERROR_CODES.superseded,
        SUPERSESSION_ERROR_CODES.exploited,
      ];
      if (details?.code === 'GRANT_CONSENT_REQUIRED' && details.unanswered?.length) {
        setUpgradeGrants(details.unanswered);
        setUpgradeError('This upgrade adds privileges. Grant or decline each one below, then confirm.');
      } else if (supersededCodes.includes(details?.code) && details?.supersession) {
        setUpgradeSupersession(details.supersession);
        setUpgradeSupersessionAcked(false);
        setUpgradeError('A newer version fixes a waived vulnerability of this one. Confirm below to upgrade anyway.');
      } else {
        setUpgradeError(error instanceof Error ? error.message : 'Upgrade failed');
      }
    } finally {
      setOperationLoading((prev) => ({ ...prev, upgrade: false }));
    }
  };

  // Open the rollback dialog with the data-restore option pre-set from the
  // server's assessment of the default target (#584).
  const openRollback = () => {
    if (!deployment?.rollbackTarget) {
      // Nothing to roll back to: keep the old behaviour of showing history.
      setActiveTab('history');
      return;
    }
    setRollbackError(null);
    setRollbackRestoreData(defaultRestoreData(deployment.rollbackTarget));
    setShowRollbackConfirm(true);
  };

  const confirmRollback = async () => {
    const target = deployment?.rollbackTarget;
    if (!target) return;
    setRollbackError(null);
    setOperationLoading((prev) => ({ ...prev, rollback: true }));
    try {
      // Unticking the restore across a one-way upgrade, with the warning shown,
      // IS the acknowledgement the server asks for (`imageOnly`). Anywhere
      // else an image-only rollback is the plain default and needs no flag.
      const res = await rollbackDeployment({
        targetReleaseId: target.releaseId,
        ...(rollbackRestoreData ? { restoreData: true } : target.boundary === 'one-way' ? { imageOnly: true } : {}),
      });
      setRollbackWarning(res?.supersession);
      setShowRollbackConfirm(false);
    } catch (error) {
      console.error('Error rolling back deployment:', error);
      setRollbackError(error instanceof Error ? error.message : 'Rollback failed');
    } finally {
      setOperationLoading((prev) => ({ ...prev, rollback: false }));
    }
  };

  // Confirmed removal: full teardown via the DELETE endpoint, then back to the
  // deployments list (the deployment no longer exists, so there's nothing to
  // show here). On failure we keep the dialog open and surface the error inline.
  const handleRemove = async (force = false) => {
    if (!deployment) return;

    setRemoving(true);
    setRemoveError(null);
    try {
      const res = await removeDeployment(force ? { force: true } : undefined);
      // Private ingress (spec 010): the server names the tailnet device record
      // the operator must still delete. Carry it to the list page, where it
      // stays until dismissed rather than auto-dismissing like a plain notice.
      const warnings = res?.warnings ?? [];
      navigate(
        '/deployments',
        warnings.length
          ? { state: { notice: `${deployment.name} was removed. ${warnings.join(' ')}`, sticky: true } }
          : undefined,
      );
    } catch (error) {
      console.error('Error removing deployment:', error);
      const message = error instanceof Error ? error.message : 'Failed to remove deployment';
      setRemoveError(message);
      // The server refuses to uninstall when it cannot confirm the containers
      // stopped (F09) rather than deleting the data root under a live app. Offer
      // the force path only AFTER that refusal — reaching it requires having
      // seen why the safe uninstall declined, which is a better gate than a
      // checkbox sitting next to the normal button.
      setCanForceRemove(/could not be stopped/i.test(message));
    } finally {
      setRemoving(false);
    }
  };

  const saveConfiguration = async () => {
    if (!deployment) return;

    setSaveError(null);
    setSaveNotice(null);

    // Client-side validation first (mirrors InstallWizard step 0): mark every
    // row touched so its error (if any) is visible, and don't call the API at
    // all if anything is error-severity — the server would reject it anyway.
    setTouchedKeys(new Set(envVars.map((e) => e.key).filter(Boolean)));
    if (paramIssues.some((i) => i.severity === 'error')) {
      setSaveError('Fix the highlighted fields before saving.');
      return;
    }

    setOperationLoading((prev) => ({ ...prev, 'save-config': true }));

    try {
      // The server PATCH merges by key (issue #332): the rows we send are
      // upserted and any var we omit is left untouched — so a deletion must be
      // stated explicitly. Derive the removed keys (present in the loaded config,
      // now gone from the working copy) and drop any half-added blank-key rows
      // from the upserts.
      const currentKeys = new Set(envVars.map((e) => e.key));
      const removeEnvKeys = (configData?.appEnv ?? []).map((e) => e.key).filter((k) => k && !currentKeys.has(k));

      // F03: a withheld secret left blank keeps its `valueRedacted` flag, which
      // the server reads as "no new value supplied" and preserves the stored
      // secret. Once the operator types over it the flag must go, or the
      // replacement would be silently discarded.
      const envForPatch = envVars
        .filter((e) => e.key)
        .map((e) => (e.valueRedacted && e.value ? { ...e, valueRedacted: undefined } : e));

      const res = await updateConfiguration({
        env: envForPatch,
        ...(removeEnvKeys.length ? { removeEnvKeys } : {}),
        systemOverrides,
      });
      setSaveNotice(res?.warnings?.length ? res.warnings.join(' ') : null);
      setMcpReconsent(
        (res?.mcpWarnings ?? []).filter((w) => w.code === 'MCP_RECONSENT_REQUIRED').map((w) => w.endpointId),
      );
      setIsEditing(false);
      // Force a fresh read: updateConfiguration only invalidates the
      // deployment-detail cache, so a plain refetch would serve the still-valid
      // (<30s) deployment-config cache and the [configData,isEditing] effect
      // would revert the form to the pre-save values, making the save look lost.
      await refetchConfig(true);
    } catch (error) {
      console.error('Error saving configuration:', error);
      setSaveError(error instanceof Error ? error.message : 'Failed to save configuration');
    } finally {
      setOperationLoading((prev) => ({ ...prev, 'save-config': false }));
    }
  };

  // Spec 005 (was #428): change the channel this deployment follows, via the
  // Overview Channel block's Join/Leave confirm dialog. A metadata write only
  // — the running version is untouched, and `updateConfiguration`'s onSuccess
  // already invalidates the detail/list/update-check queries so badges and
  // offered updates refresh. A returned `warnings` entry (e.g. another
  // single-instance copy already follows the target channel) is surfaced as a
  // transient notice rather than blocking the change — the server applied it.
  const handleChannelChange = async (channel: string) => {
    setChannelSaving(true);
    setChannelError(null);
    try {
      const res = await updateConfiguration({ channel });
      setChannelWarning(res?.warnings?.[0] ?? null);
      setChannelDialog(null);
    } catch (error) {
      setChannelError(error instanceof Error ? error.message : 'Failed to change channel');
    } finally {
      setChannelSaving(false);
    }
  };

  const isRunning = deployment.status === 'running';

  // Spec 005 Channel block (Overview): the followed channel this copy takes
  // update offers from, and the running build's own channel — two separate
  // facts (FR-005/FR-006). Join is offered per published non-stable channel
  // not already followed (enrolled only — `stable` is never a Join target,
  // it's the floor); Leave is offered whenever the copy follows a non-stable
  // channel, regardless of enrolment (FR-007).
  const followedChannel = deployment.channel ?? STABLE_CHANNEL;
  const publishedNonStableChannels = (catalogApp?.channels ?? []).filter(
    (c) => c !== STABLE_CHANNEL && c !== followedChannel,
  );
  const channelPill = pillFor({ channel: deployment.channel, versionChannel: deployment.versionChannel });
  // Leaving-note condition (data-model.md): show the "stays on <version>"
  // sentence whenever the running build's channel is non-stable OR unknown —
  // `undefined !== STABLE_CHANNEL` is true, so this one comparison covers
  // both the known-non-stable and the generic/unknown case.
  const leavingKeepsCurrentBuild = deployment.versionChannel !== STABLE_CHANNEL;
  // The offered upgrade's own channel suffix, shared by the header button and
  // its confirm dialog's title/label (FR-009).
  const upgradeChannelSuffix =
    deployment.latestVersionChannel && deployment.latestVersionChannel !== STABLE_CHANNEL
      ? ` (${deployment.latestVersionChannel})`
      : '';

  // The address the page offers (#596). A `tailscale-only` app has no public
  // hostname, so the offered address is its tailnet one, and only while the
  // private ingress is actually connected: a dead link is worse than none.
  const tailscaleOnly =
    deployment.tailscaleIngress?.enabled === true && deployment.tailscaleIngress.exposure === 'tailscale-only';
  const tsStatus = tsData?.status;
  const openUrl: string | undefined = !tailscaleOnly
    ? deployment.url
    : tsStatus?.state === 'connected'
      ? tsStatus.dnsName && tsData?.setting?.mode !== 'tcp'
        ? `https://${tsStatus.dnsName}${tsStatus.port && tsStatus.port !== 443 ? `:${tsStatus.port}` : ''}`
        : deployment.url
      : undefined;

  // Real facts for the Overview "Details" card.
  const facts: { label: string; value: string; mono?: boolean }[] = [
    { label: 'App', value: deployment.app, mono: true },
    { label: 'Deployment ID', value: deployment.id, mono: true },
    { label: 'Status', value: deployment.status },
    ...(deployment.version ? [{ label: 'Version', value: deployment.version, mono: true }] : []),
    ...(deployment.updateAvailable && deployment.latestVersion
      ? [
          {
            label: 'Latest',
            // #299: at-a-glance kind of update, not just "available".
            // #428: name the target's channel too when it's not stable, so
            // e.g. an rc deployment's offer reads "1.3.0-rc.2 (rc)".
            value: `${deployment.latestVersion}${upgradeChannelSuffix} ${
              guidedPath
                ? `(upgrade via ${guidedPath.suggestedVersion} first)`
                : updateCheck?.breaking
                  ? '(breaking update)'
                  : '(update available)'
            }`,
            mono: true,
          },
        ]
      : []),
    // Spec 005: the followed channel and the Instance fact both moved into the
    // Overview's Channel block (replaces #428/#433) — the followed channel is
    // shown in exactly one place on the page (FR-006).
    ...(deployment.uptime ? [{ label: 'Uptime', value: deployment.uptime }] : []),
    { label: 'Last updated', value: deployment.lastUpdated },
    ...(openUrl ? [{ label: 'URL', value: openUrl, mono: true }] : []),
    ...(deployment.ports.length ? [{ label: 'Ports', value: deployment.ports.join(', '), mono: true }] : []),
    // Spec 004: the privileged grants this install actually holds (declared ∩
    // consented), named in the operator's terms — there was no visibility into
    // this on the detail page before. A ref with no matching grant (shouldn't
    // happen for a well-formed contract, but never worth a blank row) falls
    // back to the raw ref.
    ...((deployment.contracts?.granted?.length ?? 0) > 0
      ? [
          {
            label: 'Grants',
            value: (deployment.contracts!.granted ?? [])
              .map((ref) => providerGrantsFor([ref])[0]?.grant.label ?? ref)
              .join(', '),
          },
        ]
      : []),
    // F06: privilege this install holds through the retired `consumes` route,
    // carried forward by the one-time migration so a working backup keeps
    // working. Its own row, never folded into "Grants": nobody consented to
    // these, and that is the fact worth showing. Before F06 the page said
    // nothing at all about them.
    ...((deployment.contracts?.legacyGranted?.length ?? 0) > 0
      ? [
          {
            label: 'Legacy grants',
            value: `${(deployment.contracts!.legacyGranted ?? [])
              .map((kind) => LEGACY_GRANT_LABELS[kind] ?? kind)
              .join(', ')} — never consented to; re-install this app to put it under consent`,
          },
        ]
      : []),
  ];

  // Resource usage rows (real values from the deployment). Bars render only when
  // the value is a percentage; `resources` may be absent on a malformed payload.
  const res = deployment.resources;
  const resourceBars: { label: string; val: string; color: string }[] = res
    ? [
        { label: 'CPU', val: res.cpu, color: 'var(--info)' },
        { label: 'Memory', val: res.memory, color: 'var(--warning)' },
        ...(res.disk ? [{ label: 'Disk', val: res.disk, color: 'var(--success)' }] : []),
      ]
    : [];

  // Single source for the read-only compose preview that is both shown and copied.
  const composePreview = `services:\n  ${deployment.app}:\n    image: ${deployment.app}:${deployment.version ?? 'latest'}\n    # ingress routed by Traefik (no host ports)`;

  const openApp = () => {
    if (openUrl) window.open(openUrl, '_blank', 'noopener,noreferrer');
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case 'overview':
        return (
          <div className="animate-fadein space-y-4">
            {/* Channel block (spec 005): replaces the old Channel/Instance
                Details facts and the Configuration-tab "Release channel" card
                (R8). Follows/Running are always shown; Join/Leave, the
                sibling sentences and the separate-copy link are conditional. */}
            <div className="bg-surface-1 border border-border rounded-card p-5">
              <div className="flex items-center gap-2 text-[13.5px] font-semibold">
                <span>Follows: {followedChannel}</span>
                {channelPill && <ChannelPill channel={channelPill.channel} kind={channelPill.kind} />}
              </div>
              <div className="text-[13px] text-text-muted mt-1">
                {deployment.versionChannel
                  ? `Running ${deployment.version}, a ${deployment.versionChannel} build`
                  : `Running ${deployment.version}`}
              </div>
              {deployment.signature && (
                <div className="mt-2">
                  <SignatureBadge signature={deployment.signature} />
                </div>
              )}
              {/* Spec 024: a rollback onto a superseded version, and rule 3. */}
              {rollbackWarning && (
                <div className="mt-2">
                  <SupersessionNotice assessment={rollbackWarning} kind="rollback" />
                </div>
              )}
              {/* A loaded update check replaces (and may have cleared) the stored notice. */}
              {(updateCheck ? updateCheck.fixesWaivedFindings : deployment.updateFixNotice) && (
                <div className="mt-2">
                  <SupersessionNotice
                    assessment={updateCheck ? updateCheck.fixesWaivedFindings : deployment.updateFixNotice}
                    kind="installed"
                  />
                </div>
              )}
              {deployment.supplyChain && (
                <div className="mt-2">
                  <SupplyChainPanel
                    record={deployment.supplyChain}
                    sbomPath={(image, platform) =>
                      `${API.deployments.sbom(deployment.id)}?${new URLSearchParams({ image, platform })}`
                    }
                  />
                </div>
              )}

              {/* FR-012: sibling sentences replace the old Instance fact. The
                  operator-override note describes THIS copy (why it exists
                  alongside the others), so it's shown once, not per sibling. */}
              {!!deployment.siblings?.length && (
                <div className="mt-3 space-y-1">
                  {deployment.siblings.map((s) => (
                    <div key={s.id} className="text-[13px] text-text-muted">
                      {`${s.name} (${s.channel}) is also installed`}
                    </div>
                  ))}
                  {deployment.instanceReason === 'operator-override' && (
                    <div className="text-xs text-text-faint">installed with operator override</div>
                  )}
                </div>
              )}

              {(followedChannel !== STABLE_CHANNEL || (enrolled && publishedNonStableChannels.length > 0)) && (
                <div className="flex flex-wrap gap-2 mt-4">
                  {enrolled &&
                    publishedNonStableChannels.map((c) => (
                      <button
                        key={c}
                        onClick={() => {
                          setChannelError(null);
                          setChannelDialog({ mode: 'join', channel: c });
                        }}
                        className="h-[34px] px-[13px] flex items-center gap-[7px] bg-surface-2 text-text-strong border border-border rounded-lg text-[13px] font-semibold hover:border-primary transition-colors"
                      >
                        {`Join ${c}`}
                      </button>
                    ))}
                  {followedChannel !== STABLE_CHANNEL && (
                    <button
                      onClick={() => {
                        setChannelError(null);
                        setChannelDialog({ mode: 'leave', channel: followedChannel });
                      }}
                      className="h-[34px] px-[13px] flex items-center gap-[7px] bg-surface-2 text-text-strong border border-border rounded-lg text-[13px] font-semibold hover:border-primary transition-colors"
                    >
                      {`Leave ${followedChannel}`}
                    </button>
                  )}
                </div>
              )}

              {/* FR-011: a secondary action, not the headline — one link per
                  published non-stable channel this copy doesn't already follow. */}
              {enrolled && publishedNonStableChannels.length > 0 && (
                <div className="flex flex-col gap-1 mt-3">
                  {publishedNonStableChannels.map((c) => (
                    <Link
                      key={c}
                      to={`/catalog/${deployment.app}/install?channel=${c}`}
                      className="text-[12.5px] text-primary hover:underline"
                    >
                      {`Try ${c} in a separate copy →`}
                    </Link>
                  ))}
                </div>
              )}
            </div>

            {channelWarning && <TransientNotice message={channelWarning} onDismiss={() => setChannelWarning(null)} />}

            {/* Optional Compose profiles (#702); nothing for an app with none. */}
            {/* `running`: the server applies a change at once on any app that is
                not stopped (degraded and errored included), so a removal asks first. */}
            <ProfilesCard deploymentId={deployment.id} running={deployment.status !== 'stopped'} />

            {/* Private Tailscale ingress (spec 010). */}
            <TailscaleIngressCard deploymentId={deployment.id} appName={deployment.app} />

            <div className="grid grid-cols-1 md:grid-cols-[1.5fr_1fr] gap-4">
              {/* Details */}
              <div className="bg-surface-1 border border-border rounded-card p-5">
                <div className="font-semibold text-[15px] mb-4">Details</div>
                <div className="grid grid-cols-2 gap-x-6 gap-y-4">
                  {facts.map((f) => (
                    <div key={f.label}>
                      <div className="text-xs text-text-faint mb-1">{f.label}</div>
                      <div className={`text-[13.5px] font-medium break-all ${f.mono ? 'font-mono' : ''}`}>
                        {f.value}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Resources */}
              <div className="bg-surface-1 border border-border rounded-card p-5">
                <div className="font-semibold text-[15px] mb-[18px]">Resources</div>
                {resourceBars.map((m) => (
                  <div key={m.label} className="mb-[15px]">
                    <div className="flex justify-between text-[12.5px] mb-1.5">
                      <span className="text-text-muted">{m.label}</span>
                      <span className="font-mono font-medium">{m.val}</span>
                    </div>
                    {percentWidth(m.val) && (
                      <div className="h-[7px] rounded bg-surface-3 overflow-hidden">
                        <div className="h-full rounded" style={{ width: percentWidth(m.val)!, background: m.color }} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Recent Jobs */}
            <JobTracker
              deploymentId={deployment.id}
              maxJobs={3}
              autoRefresh={true}
              onJobClick={(job) => {
                // Switch to logs tab and show job logs if available
                setActiveTab('logs');
                setSearchParams({ tab: 'logs', jobId: job.id });
              }}
            />
          </div>
        );

      case 'logs': {
        const jobId = searchParams.get('jobId');
        return (
          <div className="animate-fadein bg-surface-1 border border-border rounded-card overflow-hidden">
            <div className="flex items-center gap-[10px] px-4 py-3 border-b border-border-soft">
              <span className="relative flex w-2 h-2">
                <span className="absolute inset-0 rounded-full bg-success" />
                <span className="absolute inset-0 rounded-full bg-success animate-ping-fast" />
              </span>
              <span className="text-[13px] font-semibold">Live logs</span>
              <div className="flex-1" />
            </div>
            <LogsViewer
              deploymentId={deployment.id}
              jobId={jobId || undefined}
              title={jobId ? `Job ${jobId} Logs` : 'Application Logs'}
              maxHeight="max-h-[600px]"
              showJobStatus={!!jobId}
            />
          </div>
        );
      }

      case 'metrics':
        return (
          <div className="animate-fadein grid grid-cols-1 sm:grid-cols-2 gap-4">
            {resourceBars.map((m) => (
              <div key={m.label} className="bg-surface-1 border border-border rounded-card p-[18px]">
                <div className="flex justify-between items-baseline mb-[14px]">
                  <span className="text-[13.5px] text-text-muted font-medium">{m.label}</span>
                  <span className="font-mono text-base font-semibold" style={{ color: m.color }}>
                    {m.val}
                  </span>
                </div>
                <div className="flex items-end gap-[3px] h-20">
                  {SPARK_BARS.map((h, i) => (
                    <div
                      key={i}
                      className="flex-1 rounded-[2px] opacity-55"
                      style={{ height: `${h}%`, background: m.color }}
                    />
                  ))}
                </div>
                <div className="flex justify-between text-[11px] text-text-faint mt-2 font-mono">
                  <span>-5m</span>
                  <span>now</span>
                </div>
              </div>
            ))}
          </div>
        );

      case 'backups':
        // What this app's role in the backup contract actually is (ADR 0004 Phase
        // 4), not an empty list waiting on an engine Hola doesn't have. The
        // previous panel offered a "Create backup" button that only switched tabs.
        return (
          <AppBackupCoverage
            contracts={deployment.contracts}
            rollup={contractByRef(contractsData, BACKUP_CONTRACT_REF)}
            loading={contractsLoading}
          />
        );

      case 'configuration': {
        // `advanced`/`autoDetected` rows (manifest-flagged or harvested from
        // compose.yaml with no packager-provided label) collapse behind a
        // chevron, same split as InstallWizard step 0. A freshly-added custom
        // row (no spec, no flags) lands in the always-visible basic bucket.
        const indexedEnvVars = envVars.map((env, index) => ({ env, index }));
        const basicEnvVars = indexedEnvVars.filter(({ env }) => !env.advanced && !env.autoDetected);
        const advancedEnvVars = indexedEnvVars.filter(({ env }) => env.advanced === true || env.autoDetected === true);

        const renderEditableRow = ({ env: envVar, index }: { env: AppEnvVar; index: number }) => (
          <div key={envVar.key || index} className="flex items-start gap-2">
            <div className="flex-1">
              {envVar.key ? (
                <ParamField
                  // F03: a withheld secret edits as an empty field, so say what
                  // leaving it empty means rather than letting it look lost.
                  spec={
                    envVar.valueRedacted
                      ? { ...envVar, required: false, placeholder: 'hidden — leave blank to keep the stored value' }
                      : envVar
                  }
                  value={envVar.value}
                  onChange={(v) => handleParamChange(index, v)}
                  issues={issuesForKey(envVar.key)}
                  showSecret={showSecrets[envVar.key]}
                  onToggleSecret={() => toggleSecretVisibility(envVar.key)}
                  onGenerateSecret={envVar.isSecret ? () => generateSecret(index) : undefined}
                />
              ) : (
                // A just-added custom row has no key yet — ParamField needs
                // one for its id/label, so show a bare key input until set.
                <input
                  type="text"
                  autoFocus
                  placeholder="VARIABLE_NAME"
                  value={envVar.key}
                  onChange={(e) => updateDeploymentEnvVar(index, 'key', e.target.value.toUpperCase())}
                  className="w-full h-10 bg-surface-0 border border-border rounded-[9px] text-text-strong px-[13px] text-[13px] font-mono outline-none focus:border-primary"
                />
              )}
            </div>
            {!hasParamSpec(envVar) && !envVar.autoDetected && (
              <button
                type="button"
                onClick={() => removeDeploymentEnvVar(index)}
                className="flex-none mt-2.5 text-text-muted hover:text-danger transition-colors"
                title="Remove custom variable"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        );

        const renderReadOnlyRow = ({ env: envVar }: { env: AppEnvVar; index: number }) => {
          // A withheld value (F03) is masked with no reveal control: there is
          // nothing behind the eye, and rendering it as `(empty)` would claim
          // the app has no password rather than that this user may not see it.
          const withheld = envVar.valueRedacted === true;
          const showValue = envVar.isSecret && !showSecrets[envVar.key];
          return (
            <div
              key={envVar.key}
              className="flex flex-wrap sm:flex-nowrap items-center gap-x-[14px] gap-y-1.5 px-4 sm:px-[18px] py-[11px] border-b border-border-soft last:border-b-0"
            >
              <span className="font-mono text-[12.5px] text-text-muted w-full sm:w-[200px] flex-none break-all">
                {envVar.label ?? envVar.key}
                {envVar.composeLiteral && (
                  <span
                    data-testid={`env-fixed-${envVar.key}`}
                    title={composeLiteralExplanation(envVar.key)}
                    className="block mt-0.5 font-sans text-[11px] text-text-faint"
                  >
                    fixed by the bundle
                  </span>
                )}
              </span>
              <span className="flex-1 font-mono text-[12.5px] break-all">
                {withheld ? (
                  <>
                    <span>••••••••</span>
                    <span className="ml-2 text-[11.5px] text-text-faint not-italic">hidden</span>
                  </>
                ) : showValue ? (
                  '••••••••'
                ) : (
                  envVar.value || '(empty)'
                )}
              </span>
              {envVar.isSecret && !withheld && (
                <button
                  type="button"
                  onClick={() => toggleSecretVisibility(envVar.key)}
                  className="flex text-text-faint hover:text-text-strong transition-colors"
                >
                  {showSecrets[envVar.key] ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              )}
            </div>
          );
        };

        return (
          <div className="animate-fadein flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-[15px]">Current Configuration</h3>
              <button
                onClick={() => {
                  if (isEditing) {
                    saveConfiguration();
                  } else {
                    setSaveError(null);
                    setIsEditing(true);
                  }
                }}
                disabled={operationLoading['save-config']}
                className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center space-x-2 disabled:opacity-50 ${
                  isEditing
                    ? 'bg-success text-primary-contrast hover:bg-success/90'
                    : 'bg-primary text-primary-contrast hover:bg-primary/90'
                }`}
              >
                <Edit className="w-4 h-4" />
                <span>
                  {operationLoading['save-config'] ? 'Saving...' : isEditing ? 'Save Changes' : 'Edit Configuration'}
                </span>
              </button>
            </div>

            {saveNotice && <TransientNotice message={saveNotice} onDismiss={() => setSaveNotice(null)} />}

            {mcpReconsent.length > 0 && (
              <div
                data-testid="mcp-reconsent-warning"
                className="flex items-start gap-2 text-sm text-warning bg-warning/10 border border-warning/30 rounded-[9px] p-3"
              >
                <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <div className="min-w-0 text-text-muted">
                  <span className="font-semibold text-text-strong">MCP needs your consent again.</span> This change
                  moved the path of {mcpReconsent.length === 1 ? 'endpoint' : 'endpoints'}{' '}
                  <span className="font-mono">{mcpReconsent.join(', ')}</span>, so{' '}
                  {mcpReconsent.length === 1 ? 'it is' : 'they are'} withdrawn from the gateway until you consent again
                  on the{' '}
                  <button
                    type="button"
                    onClick={() => setActiveTab('permissions')}
                    className="text-primary hover:underline"
                  >
                    Permissions tab
                  </button>
                  .
                </div>
              </div>
            )}

            {saveError && (
              <div className="flex items-start gap-2 text-sm text-danger bg-danger-weak rounded-[9px] p-3">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <span>{saveError}</span>
              </div>
            )}

            {configError && !configData && (
              <div className="flex items-start gap-2 text-sm text-danger bg-danger-weak rounded-[9px] p-3">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <span>Failed to load configuration: {configError}</span>
              </div>
            )}

            {/* Environment variables — real values from the active release's
                manifest, rendered via the typed ParamField (spec intact) rather
                than plain text boxes. */}
            <div className="bg-surface-1 border border-border rounded-card overflow-hidden">
              <div className="flex items-center justify-between px-[18px] py-[14px] border-b border-border-soft">
                <div className="font-semibold text-[15px]">Environment variables</div>
                {isEditing && (
                  <button
                    onClick={addDeploymentEnvVar}
                    className="h-[34px] px-[13px] flex items-center gap-[7px] bg-surface-2 text-text-strong border border-border rounded-lg text-[13px] font-semibold hover:border-primary transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Add Variable</span>
                  </button>
                )}
              </div>

              {configLoading && envVars.length === 0 && (
                <div className="px-[18px] py-6 text-center text-sm text-text-muted">Loading configuration…</div>
              )}

              {!configLoading && envVars.length === 0 && (
                <div className="px-[18px] py-6 text-center text-sm text-text-muted">
                  This app has no configurable environment variables.
                </div>
              )}

              {isEditing ? (
                <div className="p-[18px] space-y-3">{basicEnvVars.map(renderEditableRow)}</div>
              ) : (
                basicEnvVars.map(renderReadOnlyRow)
              )}

              {advancedEnvVars.length > 0 && (
                <div className={isEditing ? 'px-[18px] pb-[18px]' : 'border-t border-border-soft'}>
                  <button
                    type="button"
                    onClick={() => setShowAdvancedConfig((v) => !v)}
                    className={`flex items-center gap-2 text-[13px] font-semibold text-text-strong ${isEditing ? 'pt-1 pb-3' : 'w-full px-[18px] py-[11px]'}`}
                  >
                    {showAdvancedConfig ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    <span>Advanced ({advancedEnvVars.length})</span>
                  </button>
                  {showAdvancedConfig &&
                    (isEditing ? (
                      <div className="space-y-3">{advancedEnvVars.map(renderEditableRow)}</div>
                    ) : (
                      advancedEnvVars.map(renderReadOnlyRow)
                    ))}
                </div>
              )}
            </div>

            {/* System overrides — an arbitrary operator-set key/value map (no
                fixed platform-wide var list exists server-side), shown only
                when there's something to show or the operator is editing. */}
            {(isEditing || Object.keys(systemOverrides).length > 0) && (
              <div className="bg-surface-1 border border-border rounded-card overflow-hidden">
                <div className="flex items-center justify-between px-[18px] py-[14px] border-b border-border-soft">
                  <div className="font-semibold text-[15px]">System overrides</div>
                  {isEditing && (
                    <button
                      onClick={addSystemOverride}
                      className="h-[34px] px-[13px] flex items-center gap-[7px] bg-surface-2 text-text-strong border border-border rounded-lg text-[13px] font-semibold hover:border-primary transition-colors"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Add Override</span>
                    </button>
                  )}
                </div>

                {Object.keys(systemOverrides).length === 0 && (
                  <div className="px-[18px] py-6 text-center text-sm text-text-muted">No system overrides set.</div>
                )}

                {Object.entries(systemOverrides).map(([key, value]) => (
                  <div
                    key={key}
                    className="flex flex-wrap sm:flex-nowrap items-center gap-x-[14px] gap-y-1.5 px-4 sm:px-[18px] py-[11px] border-b border-border-soft last:border-b-0"
                  >
                    {isEditing ? (
                      <>
                        <input
                          type="text"
                          defaultValue={key}
                          onBlur={(e) => renameSystemOverride(key, e.target.value.trim())}
                          className="w-full sm:w-[200px] flex-none px-3 py-1 bg-surface-0 border border-border rounded text-[12.5px] font-mono"
                        />
                        <input
                          type="text"
                          value={value}
                          onChange={(e) => updateSystemOverride(key, e.target.value)}
                          className="flex-1 min-w-0 px-3 py-1 bg-surface-0 border border-border rounded text-[12.5px] font-mono"
                        />
                        <button
                          onClick={() => removeSystemOverride(key)}
                          className="flex text-text-muted hover:text-danger transition-colors"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </>
                    ) : (
                      <>
                        <span className="font-mono text-[12.5px] text-text-muted w-full sm:w-[200px] flex-none break-all">
                          {key}
                        </span>
                        <span className="flex-1 font-mono text-[12.5px] break-all">{value || '(empty)'}</span>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Materialized Compose · read-only */}
            <div className="bg-surface-1 border border-border rounded-card overflow-hidden">
              <div className="flex items-center justify-between px-[18px] py-[14px] border-b border-border-soft">
                <div className="font-semibold text-[15px]">
                  Materialized Compose <span className="text-xs text-text-faint font-normal">· read-only</span>
                </div>
                <button
                  type="button"
                  onClick={() => void navigator.clipboard?.writeText(composePreview)}
                  className="flex items-center gap-1.5 text-[12.5px] text-text-muted hover:text-text-strong transition-colors"
                >
                  <Copy className="w-4 h-4" />
                  Copy
                </button>
              </div>
              <pre className="m-0 p-[16px_18px] font-mono text-[12.5px] leading-relaxed text-text-muted overflow-x-auto">
                {composePreview}
              </pre>
            </div>

            {/* Port Mappings */}
            <div className="bg-surface-1 border border-border rounded-card overflow-hidden">
              <div className="px-[18px] py-[14px] border-b border-border-soft font-semibold text-[15px]">
                Port Mappings
              </div>
              {deployment.ports.map((port) => (
                <div
                  key={port}
                  className="flex items-center justify-between px-[18px] py-[11px] border-b border-border-soft"
                >
                  <span className="font-mono text-[12.5px]">{port}</span>
                  <span className="text-xs text-success">Available</span>
                </div>
              ))}
            </div>
          </div>
        );
      }

      case 'permissions':
        // Spec 012 (#662): held / legacy / declared-not-granted grants with
        // Revoke and Grant, and the consent history.
        return (
          <div className="animate-fadein">
            <GrantsPanel
              deploymentId={deployment.id}
              contracts={deployment.contracts}
              grantHistory={deployment.grantHistory}
              deploymentStatus={deployment.status}
            />
            {deployment.contracts?.mcp && (
              <DeploymentMcpSection
                deploymentId={deployment.id}
                mcp={deployment.contracts.mcp}
                consents={deployment.mcpConsents}
                mcpEnabled={deployment.mcpEnabled === true}
                reconsent={mcpReconsent}
              />
            )}
          </div>
        );

      case 'history':
        return (
          <div className="animate-fadein flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-[15px]">Release &amp; job history</h3>
              <button
                onClick={() => refetchHistory()}
                className="px-4 py-2 bg-primary text-primary-contrast rounded-lg text-sm font-medium hover:bg-primary/90 transition-colors flex items-center space-x-2"
              >
                <RotateCw className="w-4 h-4" />
                <span>Refresh</span>
              </button>
            </div>

            {historyLoading ? (
              <div className="text-center py-12">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
                <p className="text-text-muted">Loading history...</p>
              </div>
            ) : (
              <div className="bg-surface-1 border border-border rounded-card overflow-hidden">
                {historyData?.items?.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center gap-[14px] px-[18px] py-[14px] border-b border-border-soft"
                  >
                    <span className="w-[34px] h-[34px] flex-none rounded-[9px] bg-surface-2 flex items-center justify-center">
                      <StatusDot status={item.status} />
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="text-[13.5px] font-medium capitalize">
                        {item.type} {item.status === 'failed' ? 'failed' : 'completed'}
                      </div>
                      <div className="text-xs text-text-faint mt-0.5">Started {formatDateTime(item.startedAt)}</div>
                    </div>
                    {item.finishedAt && (
                      <span className="font-mono text-xs text-text-faint">
                        {getDuration(item.startedAt, item.finishedAt)}
                      </span>
                    )}
                    <StatusBadge status={item.status} dot={false} />
                    {item.finishedAt && (
                      <span className="text-[12.5px] text-text-faint w-24 text-right">
                        {formatDateTime(item.finishedAt)}
                      </span>
                    )}
                  </div>
                ))}

                {historyData?.items?.length === 0 && !historyLoading && (
                  <div className="text-center py-12">
                    <Clock className="w-12 h-12 text-text-muted mx-auto mb-4" />
                    <h3 className="text-lg font-medium mb-2">No history found</h3>
                    <p className="text-text-muted">No deployment activities have been recorded yet.</p>
                  </div>
                )}

                {/* Pagination */}
                {historyData && historyData.total > 10 && (
                  <div className="px-4 py-3 bg-surface-2 border-t border-border flex items-center justify-between">
                    <div className="text-sm text-text-muted">
                      Showing {(historyPage - 1) * 10 + 1} to {Math.min(historyPage * 10, historyData.total)} of{' '}
                      {historyData.total} activities
                    </div>

                    <div className="flex items-center space-x-2">
                      <button
                        onClick={() => setHistoryPage(historyPage - 1)}
                        disabled={historyPage <= 1}
                        className="p-2 text-text-muted hover:text-text-strong disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>

                      <span className="px-3 py-1 text-sm">
                        Page {historyPage} of {Math.ceil(historyData.total / 10)}
                      </span>

                      <button
                        onClick={() => setHistoryPage(historyPage + 1)}
                        disabled={historyPage >= Math.ceil(historyData.total / 10)}
                        className="p-2 text-text-muted hover:text-text-strong disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        );

      default:
        return (
          <div className="text-center py-12">
            <div className="text-text-muted">Content for {activeTab} tab coming soon...</div>
          </div>
        );
    }
  };

  return (
    <div className="animate-fadein">
      {/* Upgrade confirmation dialog */}
      <ConfirmDialog
        open={showUpgradeConfirm}
        title={
          guidedPath
            ? `Upgrade ${deployment.name} to ${guidedPath.suggestedVersion} first`
            : `Upgrade ${deployment.name} to ${deployment.latestVersion}${upgradeChannelSuffix}?`
        }
        body={
          <>
            Your settings and secrets carry forward.
            {updateCheck?.preUpgradeBackup === 'required'
              ? ' Hola takes a pre-upgrade snapshot first — you can roll back to it.'
              : updateCheck?.preUpgradeBackup === 'recommended'
                ? ' A pre-upgrade snapshot is recommended before you continue.'
                : ''}
          </>
        }
        confirmLabel={
          operationLoading.upgrade
            ? 'Upgrading…'
            : `Upgrade to ${guidedPath ? guidedPath.suggestedVersion : deployment.latestVersion}${guidedPath ? '' : upgradeChannelSuffix}`
        }
        busy={operationLoading.upgrade}
        error={upgradeError}
        onConfirm={() => confirmUpgrade(guidedPath ? guidedPath.suggestedVersion : undefined)}
        onCancel={() => {
          setShowUpgradeConfirm(false);
          setUpgradeGrants(null);
          setUpgradeAnswers({});
          setUpgradeMcpTicked(new Set());
          setUpgradeSupersession(null);
          setUpgradeSupersessionAcked(false);
        }}
      >
        {/* Spec 024: the server refused this target as superseded; confirm to proceed. */}
        {upgradeSupersession && (
          <div className="mt-4">
            <SupersessionNotice
              assessment={upgradeSupersession}
              kind="install"
              acknowledged={upgradeSupersessionAcked}
              onAcknowledge={setUpgradeSupersessionAcked}
            />
          </div>
        )}

        {/* Spec 012: the privileges this upgrade adds, each answered explicitly. */}
        {upgradeGrants && (
          <div
            className="mt-4 border border-danger/40 bg-danger-weak rounded-[9px] p-3 space-y-3"
            data-testid="upgrade-grants"
          >
            {upgradeGrants.map((g) => (
              <fieldset key={g.id} className="text-sm">
                <legend className="font-semibold text-text-strong font-mono">{g.id}</legend>
                <p className="text-text-muted mt-0.5">{g.impact}</p>
                <div className="mt-1 flex gap-4">
                  {(['grant', 'decline'] as const).map((answer) => (
                    <label key={answer} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        name={`upgrade-grant-${g.id}`}
                        checked={upgradeAnswers[g.id] === answer}
                        onChange={() => setUpgradeAnswers((prev) => ({ ...prev, [g.id]: answer }))}
                      />
                      {answer === 'grant' ? 'Grant' : 'Decline'}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
        )}

        {upgradeMcpOffer.length > 0 && (
          <div className="mt-4">
            <McpConsentBlock
              legend="MCP endpoints added or changed (optional)"
              intro="Optional. This version adds or changes these endpoints; none is consented to unless you tick it."
              endpoints={upgradeMcpOffer}
              ticked={upgradeMcpTicked}
              onToggle={(id, on) => setUpgradeMcpTicked((prev) => toggled(prev, id, on))}
              noteFor={(id) =>
                (deployment.contracts?.mcp?.endpoints ?? []).some((e) => e.id === id) ? 'changed' : 'new'
              }
            />
          </div>
        )}

        {/* #299 richness: what kind of upgrade this actually is. */}
        {guidedPath && (
          <div className="mt-4 flex items-start gap-2 text-sm text-warning bg-warning/10 border border-warning/30 rounded-[9px] p-3">
            <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-semibold text-text-strong">Guided upgrade</div>
              <p className="mt-0.5 text-text-muted">{guidedPath.message}</p>
              <p className="mt-1 text-text-muted">
                Upgrade to <span className="font-mono text-text-strong">{guidedPath.suggestedVersion}</span> now, let it
                settle, then repeat toward <span className="font-mono">{deployment.latestVersion}</span>.
              </p>
            </div>
          </div>
        )}

        {updateCheck?.breaking && (
          <div className="mt-3 flex items-start gap-2 text-sm bg-danger-weak border border-danger/30 rounded-[9px] p-3">
            <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5 text-danger" />
            <div className="min-w-0 text-text-muted">
              <span className="font-semibold text-text-strong">Breaking change.</span> This release migrates data or
              changes behavior.
              {updateCheck.upgradeNotesUrl ? (
                <>
                  {' '}
                  <a
                    href={updateCheck.upgradeNotesUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline font-medium"
                  >
                    Review the upgrade notes
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>{' '}
                  before you continue.
                </>
              ) : (
                ' Review the app’s upgrade notes before you continue.'
              )}
            </div>
          </div>
        )}
      </ConfirmDialog>

      {/* Rollback confirmation dialog (#584). */}
      {deployment.rollbackTarget &&
        (() => {
          const target = deployment.rollbackTarget;
          const oneWay = target.boundary === 'one-way';
          const label = target.version ?? 'the previous release';
          return (
            <ConfirmDialog
              open={showRollbackConfirm}
              title={`Roll ${deployment.name} back to ${label}?`}
              body={
                <>
                  {target.fromVersion
                    ? `This replaces ${target.fromVersion} with ${label}.`
                    : `This replaces the running release with ${label}.`}{' '}
                  Your settings carry over from that release.
                </>
              }
              confirmLabel={
                operationLoading.rollback
                  ? 'Rolling back…'
                  : oneWay && !rollbackRestoreData
                    ? 'Roll back containers only'
                    : 'Roll back'
              }
              busy={operationLoading.rollback}
              error={rollbackError}
              danger={oneWay && !rollbackRestoreData}
              onConfirm={confirmRollback}
              onCancel={() => {
                setShowRollbackConfirm(false);
                setRollbackError(null);
              }}
            >
              {/* Spec 024: shown before confirming; a rollback is never refused for it. */}
              {target.supersession && (
                <div className="mt-4">
                  <SupersessionNotice assessment={target.supersession} kind="rollback-target" />
                </div>
              )}
              <label className="mt-4 flex items-start gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-[3px] w-4 h-4 accent-primary flex-none"
                  checked={rollbackRestoreData}
                  disabled={!target.snapshotAvailable}
                  onChange={(e) => setRollbackRestoreData(e.target.checked)}
                />
                <span className="min-w-0">
                  <span className="font-medium text-text-strong">Also restore the pre-upgrade data snapshot</span>
                  <span className="block text-text-muted">
                    {target.snapshotAvailable
                      ? `Puts the app's data back to how it was when ${label} was last running. Changes made since are lost.`
                      : `No pre-upgrade snapshot exists for ${label}, so only the containers can be rolled back.`}
                  </span>
                </span>
              </label>
              {oneWay && !rollbackRestoreData && (
                <div className="mt-3 flex items-start gap-2 text-sm bg-danger-weak border border-danger/30 rounded-[9px] p-3">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5 text-danger" />
                  <div className="min-w-0 text-text-muted">
                    <span className="font-semibold text-text-strong">One-way upgrade.</span>{' '}
                    {target.boundaryVersions?.length
                      ? `The upgrade to ${target.boundaryVersions.join(', ')}`
                      : 'An upgrade since this release'}{' '}
                    migrated the app&apos;s data. {label} will most likely fail to start against it without the data
                    restore. Continue only if you know it can read the migrated data.
                  </div>
                </div>
              )}
            </ConfirmDialog>
          );
        })()}

      {/* Join/Leave-a-channel confirmation dialog (spec 005, Channel block). */}
      <ConfirmDialog
        open={!!channelDialog}
        title={
          channelDialog?.mode === 'join'
            ? `Join the ${channelDialog.channel} channel?`
            : `Leave the ${channelDialog?.channel} channel?`
        }
        body={
          channelDialog?.mode === 'join'
            ? `This copy will receive ${channelDialog.channel} releases as well as stable ones. You can leave the channel at any time.`
            : `This copy will receive only stable releases.${
                leavingKeepsCurrentBuild
                  ? ` Stays on ${deployment.version} until a stable release at or above it is published.`
                  : ''
              }`
        }
        confirmLabel={
          channelSaving
            ? 'Saving…'
            : channelDialog?.mode === 'join'
              ? `Join ${channelDialog.channel}`
              : `Leave ${channelDialog?.channel}`
        }
        busy={channelSaving}
        error={channelError}
        onConfirm={() => handleChannelChange(channelDialog?.mode === 'join' ? channelDialog.channel : STABLE_CHANNEL)}
        onCancel={() => {
          setChannelDialog(null);
          setChannelError(null);
        }}
      />

      {/* Removal confirmation dialog */}
      <ConfirmDialog
        open={showRemoveConfirm}
        title={`Remove ${deployment.name}?`}
        body={
          canForceRemove
            ? 'Its containers could not be stopped, so nothing was removed. Forcing removal deletes its data, auth and record anyway, and can leave containers running with no way to reach them from Hola. Stop the app on the host first if you can.'
            : REMOVE_DIALOG_BODY
        }
        confirmLabel={removing ? 'Removing…' : canForceRemove ? 'Force remove' : 'Remove'}
        busy={removing}
        error={removeError}
        danger
        icon={<AlertTriangle className="w-[18px] h-[18px]" />}
        confirmIcon={<Trash2 className="w-4 h-4" />}
        onConfirm={() => handleRemove(canForceRemove)}
        onCancel={() => {
          setShowRemoveConfirm(false);
          setRemoveError(null);
          setCanForceRemove(false);
        }}
      />

      {/* Header card */}
      <div className="bg-surface-1 border border-border rounded-[14px] p-4 sm:p-[20px_22px] mb-4">
        <div className="flex items-center gap-[15px] flex-wrap">
          <AppIcon name={deployment.name} emoji={deployment.icon} size={52} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-[10px]">
              <span className="text-[21px] font-semibold tracking-[-0.02em] break-words min-w-0">
                {deployment.name}
              </span>
              <StatusDot status={deployment.status} />
              <StatusBadge status={deployment.status} dot={false} />
            </div>
            {openUrl && (
              <div
                onClick={openApp}
                className="inline-flex items-center gap-1.5 mt-[5px] font-mono text-[12.5px] text-primary cursor-pointer break-all"
              >
                <Globe className="w-3.5 h-3.5" />
                {openUrl}
                <ExternalLink className="w-3.5 h-3.5" />
              </div>
            )}
          </div>

          <div className="flex-1" />

          {/* Actions */}
          <div className="flex gap-2 flex-wrap">
            {deployment.updateAvailable && deployment.latestVersion && (
              <button
                onClick={() => {
                  setUpgradeError(null);
                  setShowUpgradeConfirm(true);
                }}
                disabled={operationLoading.upgrade}
                title={`Upgrade to ${deployment.latestVersion}${upgradeChannelSuffix}`}
                className="h-11 sm:h-[38px] px-[14px] flex items-center gap-[7px] whitespace-nowrap bg-primary text-white border border-primary rounded-[9px] text-[13.5px] font-semibold hover:opacity-90 transition-opacity disabled:opacity-60"
              >
                <ArrowUpCircle className="w-4 h-4" />
                {operationLoading.upgrade
                  ? 'Upgrading…'
                  : `Upgrade to ${deployment.latestVersion}${upgradeChannelSuffix}`}
              </button>
            )}
            <button
              onClick={() => handleAction('restart')}
              className="h-11 sm:h-[38px] px-[14px] flex items-center gap-[7px] whitespace-nowrap bg-surface-2 text-text-strong border border-border rounded-[9px] text-[13.5px] font-semibold hover:border-primary transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              Restart
            </button>
            <button
              onClick={() => handleAction(isRunning ? 'stop' : 'start')}
              className="h-11 sm:h-[38px] px-[14px] flex items-center gap-[7px] whitespace-nowrap bg-surface-2 text-text-strong border border-border rounded-[9px] text-[13.5px] font-semibold hover:border-primary transition-colors"
            >
              {isRunning ? <Square className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {isRunning ? 'Stop' : 'Start'}
            </button>
            <button
              onClick={openRollback}
              disabled={operationLoading.rollback}
              title={
                deployment.rollbackTarget?.version ? `Roll back to ${deployment.rollbackTarget.version}` : undefined
              }
              className="h-11 sm:h-[38px] px-[14px] flex items-center gap-[7px] whitespace-nowrap bg-surface-2 text-text-strong border border-border rounded-[9px] text-[13.5px] font-semibold hover:border-primary transition-colors disabled:opacity-60"
            >
              <RotateCw className="w-4 h-4" />
              Rollback
            </button>
            <button
              onClick={() => {
                setRemoveError(null);
                setShowRemoveConfirm(true);
              }}
              className="h-11 sm:h-[38px] px-[14px] flex items-center gap-[7px] whitespace-nowrap bg-danger-weak text-danger border border-transparent rounded-[9px] text-[13.5px] font-semibold hover:bg-danger hover:text-white transition-colors"
            >
              <Trash2 className="w-4 h-4" />
              Remove
            </button>
          </div>
        </div>

        {/* Tab bar seated on the card's bottom border */}
        <div className="flex gap-1 border-b border-border-soft -mb-4 -mx-4 px-4 sm:-mb-5 sm:-mx-[22px] sm:px-[22px] mt-[18px] max-sm:overflow-x-auto max-sm:overflow-y-hidden [scrollbar-width:none]">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <div
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex-none whitespace-nowrap px-[14px] py-[11px] text-[13.5px] font-semibold cursor-pointer border-b-2 -mb-px ${
                  isActive
                    ? 'text-text-strong border-primary'
                    : 'text-text-muted border-transparent hover:text-text-strong'
                }`}
              >
                {tab.name}
              </div>
            );
          })}
        </div>
      </div>

      {/* #774: queued work waiting on SSO. Shown on every tab, under the status it explains. */}
      {deployment.waitingOn && <WaitingOnNotice waitingOn={deployment.waitingOn} />}

      {/* Tab Content */}
      <div>{renderTabContent()}</div>
    </div>
  );
};
