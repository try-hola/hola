import React, { useState, useEffect, useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Search, Plus, Star, Download, RefreshCw, AlertCircle, Terminal, X } from 'lucide-react';
import type { CatalogApp, GetCatalogAppsRequest, GetDeploymentsRequest, RegistryCredentialRecord } from '@hola/shared';
import { STABLE_CHANNEL } from '@hola/shared';
import { useCatalogAppsApi } from '../hooks/useCatalogApi';
import { useDeploymentsApi } from '../hooks/useDeploymentsApi';
import { AppIcon } from '../components/ui/AppIcon';
import { ChannelPill } from '../components/ui/ChannelPill';
import { QualificationBadge } from '../components/ui/QualificationBadge';
import { usePrereleaseEnrolment } from '../hooks/usePrereleaseEnrolment';
import { api } from '../utils/api-hybrid';
import { globalCache } from '../utils/cache';

const categories = [
  'All',
  'Productivity',
  'Home Automation',
  'Media',
  'Monitoring',
  'Security',
  'Database',
  'Infrastructure',
  'Networking',
];

// Installed apps are read off the deployments list so the catalog can hide the
// install path for something that's already here. One page is plenty — a host
// runs tens of apps, not hundreds.
const DEPLOYMENTS_PARAMS: GetDeploymentsRequest = { page: 1, limit: 100, status: 'all' };

/**
 * Modal to install a package straight from an OCI reference (the escape hatch for
 * one-off private/first-party packages). Picks an optional stored credential for a
 * private registry, then routes into the same install wizard as a catalog install.
 */
const InstallFromRefModal: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const navigate = useNavigate();
  const [ref, setRef] = useState('');
  const [credentialRef, setCredentialRef] = useState('');
  const [creds, setCreds] = useState<RegistryCredentialRecord[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    setRef('');
    setCredentialRef('');
    api.registryCredentials
      .list()
      .then((r) => setCreds(r.items))
      .catch(() => setCreds([]));
  }, [isOpen]);

  if (!isOpen) return null;

  const submit = () => {
    const trimmed = ref.trim();
    if (!trimmed) return;
    const params = new URLSearchParams({ ref: trimmed });
    if (credentialRef) params.set('cred', credentialRef);
    onClose();
    navigate(`/install/ref?${params.toString()}`);
  };

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <div className="bg-surface-0 rounded-xl border border-border w-full max-w-lg max-h-full overflow-y-auto">
        <div className="flex items-center justify-between p-6 border-b border-border">
          <h2 className="text-lg font-semibold">Install from OCI reference</h2>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-2 -m-2 text-text-muted hover:text-text-strong transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-6 space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1.5">Package reference</label>
            <input
              autoFocus
              type="text"
              value={ref}
              onChange={(e) => setRef(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
              }}
              placeholder="ghcr.io/acme/hola-cms:0.1.0"
              className="w-full h-[38px] bg-surface-1 border border-border rounded-lg px-3 text-[13.5px] text-text-strong outline-none focus:border-primary"
            />
            <p className="mt-1.5 text-xs text-text-muted">
              The loose-OCI package ref (compose.yaml + manifest.json). Validated against the same strict rules as
              catalog apps.
            </p>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1.5">Registry credential (for private registries)</label>
            <select
              value={credentialRef}
              onChange={(e) => setCredentialRef(e.target.value)}
              className="w-full h-[38px] bg-surface-1 border border-border rounded-lg px-3 text-[13.5px] text-text-strong outline-none focus:border-primary"
            >
              <option value="">None (public)</option>
              {creds.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.id} — {c.registry}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-xs text-text-muted">Manage credentials in Settings → Registry Credentials.</p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 p-6 border-t border-border bg-surface-1">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-text-muted hover:text-text-strong transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={!ref.trim()}
            className="bg-brand text-brand-contrast px-5 py-2 rounded-lg font-medium hover:bg-brand/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Continue
          </button>
        </div>
      </div>
    </div>
  );
};

export const Catalog: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [searchTerm, setSearchTerm] = useState(searchParams.get('query') || '');
  const [selectedCategory, setSelectedCategory] = useState(searchParams.get('category') || 'All');
  const [currentPage, setCurrentPage] = useState(parseInt(searchParams.get('page') || '1', 10));
  const [appsPerPage] = useState(12);
  const [showRefModal, setShowRefModal] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState<{ text: string; failed: boolean } | null>(null);

  // Read before the request: an operator not enrolled in pre-releases is not
  // shown apps that publish ONLY a pre-release channel (ADR 0005 §7). Fails
  // closed, so the first request (settings still loading) hides them too.
  const prereleaseEnrolled = usePrereleaseEnrolment();

  // Build API request parameters
  const apiParams = useMemo(() => {
    const params: GetCatalogAppsRequest = {
      page: currentPage,
      limit: appsPerPage,
    };
    if (!prereleaseEnrolled) params.hidePrereleaseOnly = true;

    if (searchTerm) params.query = searchTerm;
    if (selectedCategory !== 'All') params.category = selectedCategory;

    return params;
  }, [searchTerm, selectedCategory, currentPage, appsPerPage, prereleaseEnrolled]);

  // Use API hook for catalog apps
  const { data: appsData, loading, error, refetch } = useCatalogAppsApi(apiParams);
  // Failure here is non-fatal: no deployments data just means every card falls
  // back to offering an install, which is the pre-existing behaviour.
  const { data: deploymentsData } = useDeploymentsApi(DEPLOYMENTS_PARAMS);

  const handleRefresh = async () => {
    setRefreshing(true);
    setRefreshMessage(null);
    try {
      const result = await api.catalog.refresh(true);
      // The hook's own 30s cache is separate from the SDK-adapter cache the
      // server call already invalidated — clear it too, or refetch() below
      // would just re-serve the stale in-memory entry.
      globalCache.deleteByPattern(/^catalog-apps-/);
      await refetch();
      const failed = result.sources.filter((s) => !s.ok);
      setRefreshMessage(
        failed.length > 0
          ? {
              text: `${failed.length} of ${result.sources.length} catalog source(s) failed to refresh: ${failed.map((s) => s.name).join(', ')}`,
              failed: true,
            }
          : { text: `Refreshed ${result.sources.length} catalog source(s).`, failed: false },
      );
    } catch (e) {
      setRefreshMessage({ text: e instanceof Error ? e.message : 'Catalog refresh failed', failed: true });
    } finally {
      setRefreshing(false);
    }
  };

  // Extract data from API response
  const apps = useMemo(() => appsData?.items || [], [appsData?.items]);
  const totalPages = useMemo(() => {
    if (!appsData?.total) return 1;
    return Math.ceil(appsData.total / appsPerPage);
  }, [appsData?.total, appsPerPage]);

  // Calculate featured apps
  const featuredApps = useMemo(() => apps.filter((app) => app.featured), [apps]);

  // Map catalog app id -> the deployment already installed for it, so a card can
  // offer "manage" instead of a second install. Every status counts, not just
  // running: the server derives an app's Traefik host from its *app name*
  // (routing.ts generateRule), so any existing deployment owns that host and a
  // second install is rejected as a ConflictError regardless of whether it's up.
  //
  // Matching is on bare app id because DeploymentListItem carries no `source`
  // (source lives on the detail record's metadata). An app id present in two
  // catalog sources therefore reads as installed in both — acceptable while a
  // second install is impossible anyway, and it goes away with multi-instance
  // support (see the follow-up issue).
  // Also track whether any of the app's existing copies report `multiInstance`
  // — only then does the card offer "+ Another" (#428).
  const installedByApp = useMemo(() => {
    const m = new Map<string, { id: string; multiInstance: boolean }>();
    for (const d of deploymentsData?.items ?? []) {
      const existing = m.get(d.app);
      if (existing) {
        if (d.multiInstance) existing.multiInstance = true;
      } else {
        m.set(d.app, { id: d.id, multiInstance: d.multiInstance === true });
      }
    }
    return m;
  }, [deploymentsData?.items]);

  // Update URL params when filters change
  useEffect(() => {
    const params = new URLSearchParams();
    if (searchTerm) params.set('query', searchTerm);
    if (selectedCategory !== 'All') params.set('category', selectedCategory);
    if (currentPage > 1) params.set('page', currentPage.toString());

    setSearchParams(params, { replace: true });
  }, [searchTerm, selectedCategory, currentPage, setSearchParams]);

  const handleSearch = (value: string) => {
    setSearchTerm(value);
    setCurrentPage(1);
  };

  const handleCategoryChange = (category: string) => {
    setSelectedCategory(category);
    setCurrentPage(1);
  };

  const handlePageChange = (page: number) => {
    setCurrentPage(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const featuredIds = useMemo(() => new Set(featuredApps.map((app) => app.id)), [featuredApps]);

  return (
    <div className="animate-fadein">
      {/* Header */}
      <div className="flex items-end gap-2.5 sm:gap-3.5 mb-[18px] flex-wrap">
        <div className="max-sm:w-full">
          <h1 className="m-0 text-2xl font-semibold tracking-[-0.02em]">Catalog</h1>
          <p className="mt-1.5 text-text-muted text-sm">
            {appsData?.total || 0} apps available — install with one click.
          </p>
        </div>
        <div className="flex-1 max-sm:hidden" />
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          title="Re-pull every configured catalog source"
          className="h-11 sm:h-[38px] px-3.5 flex items-center gap-2 whitespace-nowrap bg-surface-1 border border-border rounded-[9px] text-[13px] font-medium text-text-muted hover:text-text-strong transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh
        </button>
        <button
          onClick={() => setShowRefModal(true)}
          className="h-11 sm:h-[38px] px-3.5 flex items-center gap-2 whitespace-nowrap bg-surface-1 border border-border rounded-[9px] text-[13px] font-medium text-text-muted hover:text-text-strong transition-colors"
        >
          <Terminal className="w-4 h-4" />
          Install from reference
        </button>
        <div className="relative flex items-center max-sm:w-full">
          <Search className="absolute left-[11px] w-4 h-4 text-text-faint pointer-events-none" />
          <input
            type="text"
            placeholder="Search apps…"
            value={searchTerm}
            onChange={(e) => handleSearch(e.target.value)}
            className="h-11 sm:h-[38px] w-full sm:w-60 bg-surface-1 border border-border rounded-[9px] text-text-strong pl-[34px] pr-3 text-[13.5px] outline-none focus:border-primary"
          />
        </div>
      </div>

      <InstallFromRefModal isOpen={showRefModal} onClose={() => setShowRefModal(false)} />

      {/* Refresh result */}
      {refreshMessage && (
        <div
          className={`mb-4 rounded-card p-3 text-[13px] flex items-center gap-2 ${
            refreshMessage.failed
              ? 'bg-warning-weak border border-warning/20 text-warning'
              : 'bg-success-weak border border-success/20 text-success'
          }`}
        >
          <AlertCircle className="w-4 h-4 flex-none" />
          <span>{refreshMessage.text}</span>
        </div>
      )}

      {/* Category chips */}
      <div className="flex gap-2 flex-wrap mb-5">
        {categories.map((category) => {
          const active = selectedCategory === category;
          return (
            <button
              key={category}
              onClick={() => handleCategoryChange(category)}
              className={`h-10 sm:h-8 px-[13px] flex items-center rounded-lg text-[13px] font-medium cursor-pointer border transition ${
                active
                  ? 'bg-primary-weak text-primary border-primary'
                  : 'bg-surface-1 text-text-muted border-border hover:text-text-strong'
              }`}
            >
              {category}
            </button>
          );
        })}
      </div>

      {/* Loading State */}
      {loading && (
        <div className="flex items-center gap-2 text-text-muted text-sm py-2">
          <RefreshCw className="w-4 h-4 animate-spin" />
          <span>Loading applications…</span>
        </div>
      )}

      {/* Error State */}
      {error && (
        <div className="bg-danger-weak border border-danger/20 text-danger rounded-card p-4 text-sm flex items-center gap-2">
          <AlertCircle className="w-5 h-5 flex-none" />
          <span>{error}</span>
        </div>
      )}

      {/* Empty State */}
      {!loading && !error && apps.length === 0 && (
        <div className="px-5 py-[60px] text-center bg-surface-1 border border-dashed border-border rounded-[14px] text-text-muted">
          <div className="font-semibold text-text-strong mb-1.5">No matching apps</div>
          <div className="text-[13.5px]">
            Try another search or category. You can also install by pasting a Compose file.
          </div>
        </div>
      )}

      {/* Card grid. Kept on screen while a new request is in flight (the hook
          keeps the previous page until the next arrives): the first request goes
          out before enrolment is known and a second follows it, and unmounting
          the grid between them made every card flash. */}
      {!error && apps.length > 0 && (
        <>
          <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(300px,1fr))]">
            {apps.map((app: CatalogApp) => {
              const custom = app.source && app.source !== 'hola';
              const installTo = `/catalog/${app.id}/install${custom ? `?source=${app.source}` : ''}`;
              const installToWithChannel = (channel: string) =>
                `${installTo}${installTo.includes('?') ? '&' : '?'}channel=${channel}`;
              // An installed app has no install path — the card manages the
              // existing deployment instead. "+ Another" only appears when the
              // installed copy reports `multiInstance` (#428).
              const installedInfo = installedByApp.get(app.id);
              const installedId = installedInfo?.id;
              const goTo = installedId ? `/deployments/${installedId}` : installTo;
              // #246: for an already-installed multi-instance app, offer a
              // deliberate second install. The wizard passes the allow-multiple
              // override and asks for a distinct name (→ distinct subdomain).
              const installAnotherTo = `${installTo}${installTo.includes('?') ? '&' : '?'}another=1`;
              // #428: channels beyond stable this app has versions on.
              const nonStableChannels = (app.channels ?? []).filter((c) => c !== STABLE_CHANNEL);
              // An app with no stable version at all has no `app.version` to
              // show; route its primary install straight to the first channel
              // that does have one (the install flow's own channel choice, if
              // it renders, still lists every channel with versions).
              const primaryInstallTo =
                !app.version && nonStableChannels.length > 0 ? installToWithChannel(nonStableChannels[0]) : installTo;
              const primaryGoTo = installedId ? `/deployments/${installedId}` : primaryInstallTo;
              return (
                <div
                  key={`${app.source}/${app.id}`}
                  onClick={() => navigate(primaryGoTo)}
                  // Positioned only on phones, where the quality popover spans the
                  // card. From sm up a positioned card would paint the cards after it
                  // over the popover of a hovered (translated) card.
                  className="max-sm:relative bg-surface-1 border border-border rounded-card p-[18px] flex flex-col cursor-pointer transition hover:border-primary hover:-translate-y-[2px]"
                >
                  <div className="flex items-start gap-[13px] mb-[13px]">
                    <AppIcon name={app.name} emoji={app.icon} size={44} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-[15.5px] truncate">{app.name}</span>
                        {featuredIds.has(app.id) && (
                          <Star className="w-3.5 h-3.5 text-warning fill-current flex-none" />
                        )}
                      </div>
                      <div className="text-xs text-text-faint mt-px flex items-center gap-1.5 flex-wrap">
                        <span>
                          {app.category}
                          {app.version && <span className="font-mono ml-1.5">· v{app.version}</span>}
                          {custom && (
                            <span className="ml-1.5 text-warning">
                              · {app.source} ({app.trust})
                            </span>
                          )}
                        </span>
                        {/* #428: enrolled operators see a pill naming the
                            app's other published channels; unenrolled
                            operators see no channel chrome at all. */}
                        {prereleaseEnrolled && nonStableChannels.length > 0 && (
                          <ChannelPill channel={nonStableChannels.join(', ')} kind="published" />
                        )}
                        {/* Spec 017: official apps only; custom sources are badged above. */}
                        {!custom && <QualificationBadge qualification={app.qualification} compact />}
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-text-faint flex items-center gap-1 flex-none">
                      <Download className="w-3 h-3" />
                      {app.downloads}
                    </span>
                  </div>

                  <p className="m-0 text-[13px] text-text-muted leading-relaxed flex-1">{app.description}</p>

                  <div className="flex items-center gap-[10px] mt-4 pt-[14px] border-t border-border-soft flex-wrap">
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] text-warning font-medium whitespace-nowrap flex-none">
                      <Star className="w-3.5 h-3.5 fill-current" />
                      {app.rating}
                    </span>
                    <div className="flex-1" />
                    {installedId ? (
                      <>
                        <span className="inline-flex items-center gap-1.5 text-[12px] text-text-muted font-medium whitespace-nowrap flex-none">
                          Installed ✓
                        </span>
                        {installedInfo?.multiInstance && (
                          <Link
                            to={installAnotherTo}
                            onClick={(e) => e.stopPropagation()}
                            title="Install another instance"
                            className="h-[34px] px-[12px] flex items-center gap-[5px] bg-surface-2 text-text-muted border border-border rounded-lg text-[13px] font-semibold hover:border-primary hover:text-text-strong transition-colors whitespace-nowrap flex-none"
                          >
                            <Plus className="w-4 h-4" />
                            Another
                          </Link>
                        )}
                        <Link
                          to={goTo}
                          onClick={(e) => e.stopPropagation()}
                          className="h-[34px] px-[14px] flex items-center gap-[6px] bg-surface-2 text-text-strong border border-border rounded-lg text-[13px] font-semibold hover:border-primary transition-colors whitespace-nowrap flex-none"
                        >
                          Manage
                        </Link>
                      </>
                    ) : (
                      <Link
                        to={primaryInstallTo}
                        onClick={(e) => e.stopPropagation()}
                        className="h-[34px] px-[14px] flex items-center gap-[6px] bg-primary-weak text-primary rounded-lg text-[13px] font-semibold hover:bg-brand hover:text-brand-contrast transition whitespace-nowrap flex-none"
                      >
                        <Plus className="w-4 h-4" />
                        Install
                      </Link>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 mt-6 pt-4 border-t border-border">
              <div className="text-sm text-text-muted">
                Showing {(currentPage - 1) * appsPerPage + 1}-
                {Math.min(currentPage * appsPerPage, appsData?.total || 0)} of {appsData?.total || 0} applications
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => handlePageChange(currentPage - 1)}
                  disabled={currentPage === 1}
                  className="h-10 sm:h-8 px-3 flex items-center rounded-lg border border-border text-[13px] text-text-muted hover:text-text-strong hover:border-primary disabled:opacity-50 disabled:cursor-not-allowed transition"
                >
                  Prev
                </button>

                {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                  let pageNum;
                  if (totalPages <= 5) {
                    pageNum = i + 1;
                  } else if (currentPage <= 3) {
                    pageNum = i + 1;
                  } else if (currentPage >= totalPages - 2) {
                    pageNum = totalPages - 4 + i;
                  } else {
                    pageNum = currentPage - 2 + i;
                  }

                  return (
                    <button
                      key={pageNum}
                      onClick={() => handlePageChange(pageNum)}
                      className={`h-10 sm:h-8 min-w-10 sm:min-w-0 justify-center px-[11px] flex items-center text-[13px] rounded-lg border transition ${
                        currentPage === pageNum
                          ? 'bg-primary-weak text-primary border-primary'
                          : 'bg-surface-1 text-text-muted border-border hover:text-text-strong'
                      }`}
                    >
                      {pageNum}
                    </button>
                  );
                })}

                <button
                  onClick={() => handlePageChange(currentPage + 1)}
                  disabled={currentPage === totalPages}
                  className="h-10 sm:h-8 px-3 flex items-center rounded-lg border border-border text-[13px] text-text-muted hover:text-text-strong hover:border-primary disabled:opacity-50 disabled:cursor-not-allowed transition"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
