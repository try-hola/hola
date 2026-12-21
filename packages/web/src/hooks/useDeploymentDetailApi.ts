import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../utils/api-hybrid'; // Use hybrid API
import { queryKeys } from '../state/queryKeys';
import { FALLBACK_POLL_MS, needsFallbackPoll } from './useDeploymentsApi';
import type {
  AppMcpEndpoint,
  GetCatalogAppVersionDetailResponse,
  GetDeploymentResponse,
  GetDeploymentHistoryResponse,
  GetDeploymentConfigResponse,
  GetDeploymentUpdateCheckResponse,
  PatchDeploymentRequest,
  PostDeploymentActionRequest,
  PromoteDeploymentRequest,
  RollbackRequest,
} from '@hola/shared';

/**
 * Hook for fetching deployment detail data, backed by TanStack Query.
 * See specs/001-web-state-freshness/contracts/hooks.md.
 */
export function useDeploymentDetailApi(deploymentId: string | undefined) {
  const qc = useQueryClient();

  const query = useQuery({
    queryKey: queryKeys.deployments.detail(deploymentId ?? ''),
    queryFn: () => api.deployments.byId(deploymentId!) as Promise<GetDeploymentResponse>,
    enabled: !!deploymentId,
    // Fallback poll (T028): while a deployment is mid-transition
    // (installing/updating) or its queued work waits on SSO (#774), poll so the
    // status and the "Waiting for SSO" notice converge even if the SSE stream
    // isn't driving convergence.
    refetchInterval: (q) =>
      needsFallbackPoll(q.state.data as GetDeploymentResponse | undefined) ? FALLBACK_POLL_MS : false,
  });

  // Update configuration
  const updateConfigMutation = useMutation({
    mutationFn: (request: PatchDeploymentRequest) => api.deployments.update(deploymentId!, request),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.deployments.detail(deploymentId!) });
      qc.invalidateQueries({ queryKey: queryKeys.deployments.config(deploymentId!) });
      qc.invalidateQueries({ queryKey: queryKeys.deployments.all });
      // #428: a channel change (like an upgrade) can change what's offered
      // next, so the on-demand richer update check must refresh too.
      qc.invalidateQueries({ queryKey: queryKeys.deployments.updateCheck(deploymentId!) });
      qc.invalidateQueries({ queryKey: queryKeys.summary });
    },
  });
  const updateConfiguration = (request: PatchDeploymentRequest) => updateConfigMutation.mutateAsync(request);

  // Execute a lifecycle action (start/stop/restart). NOT delete — removal is a
  // full teardown via the DELETE endpoint (see removeDeployment), not a lifecycle
  // action, otherwise the Traefik route stays held and blocks reinstall.
  const executeActionMutation = useMutation({
    mutationFn: (action: 'start' | 'stop' | 'restart') => {
      const request: PostDeploymentActionRequest = { action };
      return api.deployments.action(deploymentId!, request);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.deployments.detail(deploymentId!) });
      qc.invalidateQueries({ queryKey: queryKeys.deployments.all });
      qc.invalidateQueries({ queryKey: queryKeys.jobs.all });
      qc.invalidateQueries({ queryKey: queryKeys.summary });
    },
  });
  const executeAction = (action: 'start' | 'stop' | 'restart') => executeActionMutation.mutateAsync(action);

  // Upgrade to a newer catalog version (#284 Phase 2) via POST
  // /api/deployments/:id/promote. The server carries env/secrets forward and runs
  // the upgrade skip-guard + pre-upgrade snapshot before switching the release.
  const upgradeDeploymentMutation = useMutation({
    mutationFn: (body?: PromoteDeploymentRequest) => api.deployments.promote(deploymentId!, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.deployments.detail(deploymentId!) });
      qc.invalidateQueries({ queryKey: queryKeys.deployments.all });
      qc.invalidateQueries({ queryKey: queryKeys.jobs.all });
      qc.invalidateQueries({ queryKey: queryKeys.summary });
    },
  });
  const upgradeDeployment = (body?: PromoteDeploymentRequest) => upgradeDeploymentMutation.mutateAsync(body);

  // Roll back to a previous release (#584) via POST /api/deployments/:id/rollback.
  // `restoreData` also restores the pre-upgrade data snapshot; `imageOnly`
  // acknowledges a containers-only rollback across a one-way upgrade.
  const rollbackDeploymentMutation = useMutation({
    mutationFn: (body?: RollbackRequest) => api.deployments.rollback(deploymentId!, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.deployments.detail(deploymentId!) });
      qc.invalidateQueries({ queryKey: queryKeys.deployments.all });
      qc.invalidateQueries({ queryKey: queryKeys.jobs.all });
      qc.invalidateQueries({ queryKey: queryKeys.summary });
    },
  });
  const rollbackDeployment = (body?: RollbackRequest) => rollbackDeploymentMutation.mutateAsync(body);

  // Remove the deployment entirely (stop + deprovision auth + release route +
  // delete record + clean storage) via DELETE /api/deployments/:id. The caller
  // navigates away on success since the deployment no longer exists.
  const removeDeploymentMutation = useMutation({
    mutationFn: (opts?: { force?: boolean }) => api.deployments.remove(deploymentId!, opts),
    onSuccess: () => {
      qc.removeQueries({ queryKey: queryKeys.deployments.detail(deploymentId!), exact: true });
      qc.invalidateQueries({ queryKey: queryKeys.deployments.all });
      qc.invalidateQueries({ queryKey: queryKeys.summary });
    },
  });
  const removeDeployment = (opts?: { force?: boolean }) => removeDeploymentMutation.mutateAsync(opts);

  return {
    data: query.data ?? null,
    loading: query.isLoading,
    error: query.error ? (query.error instanceof Error ? query.error.message : 'Unknown error') : null,
    refetch: () => query.refetch(),
    updateConfiguration,
    executeAction,
    upgradeDeployment,
    removeDeployment,
    rollbackDeployment,
  };
}

/**
 * Hook for fetching deployment history with pagination, backed by TanStack Query.
 */
export function useDeploymentHistoryApi(deploymentId: string | undefined, page: number = 1) {
  const query = useQuery({
    queryKey: queryKeys.deployments.history(deploymentId ?? '', page),
    queryFn: () => api.deployments.history(deploymentId!, { page, limit: 10 }) as Promise<GetDeploymentHistoryResponse>,
    enabled: !!deploymentId,
  });

  return {
    data: query.data ?? null,
    loading: query.isLoading,
    error: query.error ? (query.error instanceof Error ? query.error.message : 'Unknown error') : null,
    refetch: () => query.refetch(),
  };
}

/**
 * Hook for the on-demand richer update check (#299): whether the available
 * update is a safe one-click bump or a guided multi-step upgrade (breaking,
 * waypoint/floor path, pre-upgrade backup, notes link). This pulls the target
 * bundle server-side, so it's `enabled`-gated by the caller — only fetch when
 * an update actually exists, keeping the detail view free of needless pulls.
 */
export function useDeploymentUpdateCheckApi(deploymentId: string | undefined, enabled: boolean) {
  const query = useQuery({
    queryKey: queryKeys.deployments.updateCheck(deploymentId ?? ''),
    queryFn: () => api.deployments.updateCheck(deploymentId!) as Promise<GetDeploymentUpdateCheckResponse>,
    enabled: !!deploymentId && enabled,
  });

  return {
    data: query.data ?? null,
    loading: query.isLoading,
    error: query.error ? (query.error instanceof Error ? query.error.message : 'Unknown error') : null,
  };
}

/**
 * Hook for the active release's full config (typed `appEnv` rows + system
 * overrides), backing the DeploymentDetail Configuration tab. Mirrors
 * `useDeploymentDetailApi`'s data/loading/error shape.
 */
export function useDeploymentConfigApi(deploymentId: string | undefined) {
  const query = useQuery({
    queryKey: queryKeys.deployments.config(deploymentId ?? ''),
    queryFn: () => api.deployments.config(deploymentId!) as Promise<GetDeploymentConfigResponse>,
    enabled: !!deploymentId,
  });

  return {
    data: query.data ?? null,
    loading: query.isLoading,
    error: query.error ? (query.error instanceof Error ? query.error.message : 'Unknown error') : null,
    // `force` accepted for backward compatibility with call sites (e.g.
    // DeploymentDetail's post-save `refetchConfig(true)`); TanStack's refetch
    // always bypasses staleTime and goes to the network, so the boolean is a
    // no-op that satisfies the old "force" semantics. The refetch promise is
    // returned so `await refetchConfig(true)` waits for the fresh config.
    refetch: (force?: boolean) => {
      void force;
      return query.refetch();
    },
  };
}

/**
 * The MCP endpoints a version's manifest declares (spec 002, slice 05), read for the
 * upgrade dialog. A failed read is reported as `failed` and never blocks an upgrade.
 */
export function useVersionMcpEndpoints(appId: string | undefined, version: string | undefined, enabled: boolean) {
  const query = useQuery({
    queryKey: ['catalog', 'version-mcp', appId ?? '', version ?? ''],
    queryFn: async () => {
      const detail = (await api.catalog.versionDetail(appId!, version!)) as GetCatalogAppVersionDetailResponse;
      return detail.mcp ?? [];
    },
    enabled: !!appId && !!version && enabled,
    retry: false,
  });
  return { endpoints: (query.data ?? null) as AppMcpEndpoint[] | null, failed: query.isError };
}
