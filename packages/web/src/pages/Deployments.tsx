import React, { useState, useCallback, useEffect } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { JobTracker } from '../components/JobTracker';
import {
  Plus,
  Search,
  RefreshCw,
  Trash2,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
  ArrowUp,
  Check,
} from 'lucide-react';
import type {
  DeploymentStatus,
  PostDeploymentActionRequest,
  PostDeploymentActionResponse,
  GetDeploymentsRequest,
} from '@hola/shared';
import { STABLE_CHANNEL } from '@hola/shared';
import { api } from '../utils/api';
import { useDeploymentsApi } from '../hooks/useDeploymentsApi';
import { usePrereleaseEnrolment } from '../hooks/usePrereleaseEnrolment';
import { AppIcon } from '../components/ui/AppIcon';
import { StatusBadge } from '../components/ui/StatusBadge';
import { WaitingOnBadge } from '../components/ui/WaitingOn';
import { TransientNotice } from '../components/ui/TransientNotice';
import { ChannelPill, pillFor } from '../components/ui/ChannelPill';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';

// Copy for the destructive remove confirmation (mirrored on the deployment
// detail page, which offers the same action).
const REMOVE_DIALOG_BODY =
  'This permanently removes the deployment: it stops and deletes the containers, ' +
  "deprovisions SSO, releases the route, and deletes its data. This can't be undone.";

const STATUS_FILTERS: { value: DeploymentStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'running', label: 'Running' },
  { value: 'installing', label: 'Installing' },
  { value: 'stopped', label: 'Stopped' },
  { value: 'updating', label: 'Updating' },
  { value: 'error', label: 'Error' },
];

const GRID_COLS = 'grid grid-cols-[1.8fr_1fr_1.4fr_1.1fr_130px] gap-[14px] px-[18px]';
// Below `lg` the five columns do not fit, so each row stacks: name and actions
// on top, status / version / updated underneath. From `lg` up it is GRID_COLS.
const ROW_LAYOUT =
  'flex flex-wrap items-center gap-x-3 gap-y-2 px-4 lg:grid lg:grid-cols-[1.8fr_1fr_1.4fr_1.1fr_130px] lg:gap-[14px] lg:px-[18px]';

export const Deployments: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();

  // Transient "<app> was removed" notice (spec.md User Story 2 / research.md
  // R9): DeploymentDetail navigates here with `state.notice` when the
  // deployment being viewed is deleted elsewhere. Captured into local state
  // once, then the router state is cleared so a refresh or later re-navigation
  // to this route doesn't re-show a stale notice.
  const [notice, setNotice] = useState<string | null>((location.state as { notice?: string } | null)?.notice ?? null);
  // A notice carrying an action the operator must take (e.g. the tailnet device
  // record left after an uninstall) is not auto-dismissed on a short timer.
  const [noticeSticky] = useState<boolean>((location.state as { sticky?: boolean } | null)?.sticky === true);

  useEffect(() => {
    if ((location.state as { notice?: string } | null)?.notice) {
      navigate(location.pathname, { replace: true, state: {} });
    }
    // Only ever run this once per mount/navigation-with-notice — re-running on
    // every location change would clear notice state we haven't reacted to yet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<DeploymentStatus | 'all'>('all');
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);

  // "Pre-release" filter chip (spec 005, US5): an independent boolean, ANDed
  // with the status filter, not persisted (matches the status filter).
  const [prerelease, setPrerelease] = useState(false);

  // Pagination state
  const [page, setPage] = useState(1);
  const [limit] = useState(12); // Number of deployments per page

  // Load deployments from API with search and filters using working StrictMode-compatible hook
  const params: GetDeploymentsRequest = React.useMemo(
    () => ({
      page,
      limit,
      q: searchTerm || undefined,
      status: statusFilter === 'all' ? undefined : statusFilter,
      prerelease: prerelease || undefined,
    }),
    [page, limit, searchTerm, statusFilter, prerelease],
  );

  const { data: deploymentsResponse, loading, error, refetch } = useDeploymentsApi(params);

  const deployments = deploymentsResponse?.items || [];
  const totalDeployments = deploymentsResponse?.total || 0;

  // "Pre-release" chip visibility (spec 005, US5, R7/R8): shown once enrolled,
  // OR as soon as any currently-visible row is non-stable — even when not
  // enrolled, so an operator can find/filter rows their settings would
  // otherwise keep them from discovering more of. Also shown whenever the
  // filter is ON: the filtered page can legitimately be empty (every matching
  // row is on another page's status, or there are none left), and hiding the
  // only control that can turn the filter back off would strand an unenrolled
  // operator on a permanently empty list.
  const prereleaseEnrolled = usePrereleaseEnrolment();
  const showPrereleaseChip = prerelease || prereleaseEnrolled || deployments.some((d) => pillFor(d) !== null);

  const handleAction = useCallback(
    async (deploymentId: string, action: 'start' | 'stop' | 'restart') => {
      try {
        const request: PostDeploymentActionRequest = { action };
        const result = (await api.deployments.action(deploymentId, request)) as PostDeploymentActionResponse;

        // If a job was created, track it
        if (result.jobId) {
          console.log(`Job ${result.jobId} started for ${action} on ${deploymentId}`);
        }

        // Refresh deployments list
        await refetch();
      } catch (error) {
        console.error(`Error performing ${action}:`, error);
        // In a real app, you'd show a toast notification here
      }
    },
    [refetch],
  );

  // Removal is destructive (full teardown + record deletion), so it's gated
  // behind a confirmation dialog rather than firing on the first click.
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Removal is a full teardown (stop + deprovision + release route + remove
  // record), distinct from the `stop` action — so it uses the DELETE endpoint,
  // not a lifecycle action, otherwise the route stays held and blocks reinstall.
  const confirmDelete = useCallback(async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deployments.remove(pendingDelete.id);
      setPendingDelete(null);
      await refetch();
    } catch (error) {
      // A 404 means the deployment is already gone — which is exactly the goal of
      // remove. The DELETE is idempotent and the client retries it during the slow
      // teardown, so a retry can land after the record was removed; treat that as
      // success rather than showing a spurious "deployment not found" in the dialog.
      if ((error as { statusCode?: number })?.statusCode === 404) {
        setPendingDelete(null);
        await refetch();
      } else {
        console.error('Error deleting deployment:', error);
        setDeleteError(error instanceof Error ? error.message : 'Failed to remove deployment');
      }
    } finally {
      setDeleting(false);
    }
  }, [pendingDelete, refetch]);

  // Force an immediate catalog re-check so newly-published app versions surface as
  // available updates without waiting out the server's refresh-interval TTL. After
  // the refresh we refetch the (cache-bypassing) deployments list so the server
  // re-computes each app's `updateAvailable` against the freshly-pulled catalog.
  // 'idle' | 'checking' | 'done' | 'error'. The transient result is reflected in
  // the button's own label/icon (fixed width) rather than a separate element, so
  // nothing is added to the header row and no sibling (e.g. "Install app") reflows.
  const [checkState, setCheckState] = useState<'idle' | 'checking' | 'done' | 'error'>('idle');
  const handleCheckUpdates = useCallback(async () => {
    setCheckState('checking');
    try {
      await api.catalog.refresh(true);
      await refetch();
      setCheckState('done');
    } catch {
      setCheckState('error');
    } finally {
      setTimeout(() => setCheckState('idle'), 3000);
    }
  }, [refetch]);

  // Calculate pagination info
  const totalPages = Math.ceil(totalDeployments / limit);
  const hasNextPage = page < totalPages;
  const hasPrevPage = page > 1;

  return (
    <div className="animate-fadein">
      {notice && (
        <TransientNotice
          message={notice}
          duration={noticeSticky ? 10 * 60 * 1000 : undefined}
          onDismiss={() => setNotice(null)}
        />
      )}

      {/* Removal confirmation dialog */}
      <ConfirmDialog
        open={!!pendingDelete}
        title={`Remove ${pendingDelete?.name}?`}
        body={REMOVE_DIALOG_BODY}
        confirmLabel={deleting ? 'Removing…' : 'Remove'}
        busy={deleting}
        error={deleteError}
        danger
        icon={<AlertTriangle className="w-[18px] h-[18px]" />}
        confirmIcon={<Trash2 className="w-4 h-4" />}
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />

      {/* Header */}
      <div className="flex items-end gap-2.5 sm:gap-3.5 mb-[18px] flex-wrap">
        <div className="max-sm:w-full">
          <h1 className="m-0 text-2xl font-semibold tracking-[-0.02em]">Deployments</h1>
          <p className="mt-1.5 text-text-muted text-sm">
            Status, logs, and lifecycle controls for all {totalDeployments} installed apps. To just open an app, head to{' '}
            <Link to="/apps" className="text-primary hover:underline">
              Your apps
            </Link>
            .
          </p>
        </div>
        <div className="flex-1 max-sm:hidden" />
        <button
          onClick={handleCheckUpdates}
          disabled={checkState === 'checking'}
          title="Re-check the catalog for newer versions of your installed apps"
          className="flex items-center justify-center gap-2 h-11 sm:h-10 min-w-[186px] max-sm:min-w-0 max-sm:flex-1 px-3.5 whitespace-nowrap bg-surface-1 text-text-strong border border-border rounded-[10px] text-sm font-semibold hover:border-primary transition disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {checkState === 'checking' ? (
            <RefreshCw className="w-[16px] h-[16px] animate-spin" />
          ) : checkState === 'done' ? (
            <Check className="w-[16px] h-[16px] text-success" />
          ) : checkState === 'error' ? (
            <AlertTriangle className="w-[16px] h-[16px] text-danger" />
          ) : (
            <RefreshCw className="w-[16px] h-[16px]" />
          )}
          <span>
            {checkState === 'checking'
              ? 'Checking…'
              : checkState === 'done'
                ? deployments.some((d) => d.updateAvailable)
                  ? 'Updates available'
                  : 'Up to date'
                : checkState === 'error'
                  ? 'Check failed'
                  : 'Check for updates'}
          </span>
        </button>
        <Link
          to="/catalog"
          className="flex flex-none items-center gap-2 h-11 sm:h-10 px-4 whitespace-nowrap bg-brand text-brand-contrast rounded-[10px] text-sm font-semibold shadow-primary-glow hover:brightness-95 transition"
        >
          <Plus className="w-[18px] h-[18px]" />
          <span>Install app</span>
        </Link>
      </div>

      {/* Toolbar: search + segmented status filter */}
      <div className="flex items-center gap-3 mb-4 flex-wrap">
        <div className="relative flex items-center max-sm:w-full">
          <span className="absolute left-[11px] flex text-text-faint">
            <Search className="w-4 h-4" />
          </span>
          <input
            type="text"
            placeholder="Search deployments…"
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              setPage(1); // Reset to first page when searching
            }}
            className="h-11 sm:h-[38px] w-full sm:w-60 bg-surface-1 border border-border rounded-[9px] text-text-strong pl-[34px] pr-3 text-[13.5px] outline-none focus:border-primary"
          />
        </div>

        <div className="flex gap-[3px] p-[3px] bg-surface-1 border border-border rounded-[9px] max-sm:w-full max-sm:overflow-x-auto">
          {STATUS_FILTERS.map((f) => {
            const active = statusFilter === f.value;
            return (
              <div
                key={f.value}
                onClick={() => {
                  setStatusFilter(f.value);
                  setPage(1); // Reset to first page when filtering
                }}
                className={`h-[38px] sm:h-[30px] px-[13px] flex flex-none items-center whitespace-nowrap rounded-[7px] text-[13px] font-medium cursor-pointer ${
                  active ? 'bg-primary-weak text-primary' : 'text-text-muted hover:text-text-strong'
                }`}
              >
                {f.label}
              </div>
            );
          })}
        </div>

        {/* "Pre-release" chip (spec 005, US5): independent of the status
            filter above (ANDed, not part of the same segmented group). */}
        {showPrereleaseChip && (
          <div
            role="button"
            aria-pressed={prerelease}
            onClick={() => {
              setPrerelease((prev) => !prev);
              setPage(1); // Reset to first page when toggling
            }}
            className={`h-[38px] px-[13px] flex items-center rounded-[9px] text-[13px] font-medium cursor-pointer border ${
              prerelease
                ? 'bg-primary-weak text-primary border-primary/30'
                : 'bg-surface-1 text-text-muted border-border hover:text-text-strong'
            }`}
          >
            Pre-release
          </div>
        )}
      </div>

      {/* Job Tracker */}
      <div className="mb-4">
        <JobTracker
          maxJobs={5}
          autoRefresh={true}
          onJobClick={(job) => {
            if ('deploymentId' in job && job.deploymentId) {
              navigate(`/deployments/${job.deploymentId}?tab=logs&jobId=${job.id}`);
            }
          }}
        />
      </div>

      {/* Error state */}
      {error && (
        <div className="bg-danger-weak border border-danger/20 text-danger rounded-card p-4 text-sm mb-4">
          <div className="font-medium">Error loading deployments</div>
          <p className="mt-1">{error}</p>
          <button
            onClick={refetch}
            className="mt-2 px-3 py-1 bg-danger text-primary-contrast rounded-[7px] text-sm hover:brightness-110 transition"
          >
            Retry
          </button>
        </div>
      )}

      {/* Loading state */}
      {loading && deployments.length === 0 && <div className="text-text-muted text-sm">Loading deployments…</div>}

      {/* Deployments table */}
      {!loading && (
        <div className="bg-surface-1 border border-border rounded-card overflow-hidden">
          {/* Header row */}
          <div
            className={`${GRID_COLS} max-lg:hidden py-3 border-b border-border text-[11.5px] font-semibold text-text-faint uppercase tracking-[0.04em]`}
          >
            <div>App</div>
            <div>Status</div>
            <div>Version</div>
            <div>Updated</div>
            <div className="text-right">Actions</div>
          </div>

          {/* Body rows */}
          {deployments.map((deployment) => {
            // Name + icon are persisted on the deployment (seeded from the catalog
            // at install), falling back to the app id for older records.
            const displayName = deployment.name || deployment.app;
            const displayIcon = deployment.icon;
            return (
              <div
                key={deployment.id}
                onClick={() => navigate(`/deployments/${deployment.id}`)}
                className={`${ROW_LAYOUT} py-[13px] border-b border-border-soft items-center cursor-pointer hover:bg-surface-2`}
              >
                <div className="flex items-center gap-[11px] min-w-0 max-lg:grow max-lg:basis-[calc(100%-160px)]">
                  <AppIcon name={displayName} emoji={displayIcon} size={34} />
                  <span className="font-semibold text-sm truncate">{displayName}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-lg:order-1 max-lg:pl-[45px]">
                  <StatusBadge status={deployment.status} />
                  {/* #774: queued work waiting on SSO — a pause beside the status, not an error. */}
                  {deployment.waitingOn && <WaitingOnBadge waitingOn={deployment.waitingOn} />}
                </div>
                <div className="font-mono text-[12.5px] text-text-muted flex items-center gap-1.5 min-w-0 max-lg:order-1">
                  {/* #428 / spec 005: channel pill — running build wins over the
                    followed channel when known (pillFor, data-model.md). */}
                  {(() => {
                    const pill = pillFor(deployment);
                    return pill && <ChannelPill channel={pill.channel} kind={pill.kind} />;
                  })()}
                  <span className="whitespace-nowrap">{deployment.version || '—'}</span>
                  {deployment.updateAvailable && deployment.latestVersion && (
                    <span
                      title={`Update available: ${deployment.latestVersion}${deployment.latestVersionChannel && deployment.latestVersionChannel !== STABLE_CHANNEL ? ` (${deployment.latestVersionChannel})` : ''}`}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-primary-weak text-primary text-[10.5px] font-semibold whitespace-nowrap flex-none"
                    >
                      <ArrowUp className="w-3 h-3" />
                      {deployment.latestVersion}
                      {deployment.latestVersionChannel && deployment.latestVersionChannel !== STABLE_CHANNEL
                        ? ` (${deployment.latestVersionChannel})`
                        : ''}
                    </span>
                  )}
                </div>
                <div className="text-[12.5px] text-text-faint truncate max-lg:order-1 max-lg:basis-full max-lg:pl-[45px]">
                  {deployment.lastUpdated}
                </div>
                <div className="flex items-center gap-1 justify-end max-lg:ml-auto">
                  {deployment.status === 'running' && deployment.url && (
                    <a
                      href={deployment.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open"
                      onClick={(e) => e.stopPropagation()}
                      className="w-11 h-11 lg:w-[30px] lg:h-[30px] flex items-center justify-center rounded-[7px] text-text-muted hover:text-primary hover:bg-primary-weak transition-colors"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </a>
                  )}
                  <button
                    title="Restart"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleAction(deployment.id, 'restart');
                    }}
                    className="w-11 h-11 lg:w-[30px] lg:h-[30px] flex items-center justify-center rounded-[7px] text-text-muted hover:text-text-strong hover:bg-surface-3 transition-colors"
                  >
                    <RefreshCw className="w-4 h-4" />
                  </button>
                  <button
                    title="Remove"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleteError(null);
                      setPendingDelete({ id: deployment.id, name: deployment.name });
                    }}
                    className="w-11 h-11 lg:w-[30px] lg:h-[30px] flex items-center justify-center rounded-[7px] text-text-muted hover:text-danger hover:bg-danger-weak transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}

          {/* Empty state */}
          {deployments.length === 0 && (
            <div className="px-12 py-[50px] text-center text-text-muted text-sm">
              {searchTerm || statusFilter !== 'all'
                ? 'No deployments match your filter.'
                : 'No deployments yet. Install an app to get started.'}
            </div>
          )}

          {/* Footer / pager */}
          <div className="flex items-center justify-between px-[18px] py-[13px] text-[12.5px] text-text-faint">
            <span className="font-mono">
              Showing {deployments.length} of {totalDeployments}
            </span>
            <div className="flex gap-[6px]">
              <button
                onClick={() => setPage(page - 1)}
                disabled={!hasPrevPage}
                title="Previous page"
                className="w-11 h-11 sm:w-7 sm:h-7 flex items-center justify-center border border-border rounded-[7px] text-text-faint hover:text-text-strong disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                onClick={() => setPage(page + 1)}
                disabled={!hasNextPage}
                title="Next page"
                className="w-11 h-11 sm:w-7 sm:h-7 flex items-center justify-center border border-border rounded-[7px] text-text-faint hover:text-text-strong disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Click outside to close dropdown */}
      {openDropdown && <div className="fixed inset-0 z-0" onClick={() => setOpenDropdown(null)} />}
    </div>
  );
};
