import { useQuery } from '@tanstack/react-query';
import { api } from '../utils/api-hybrid'; // Use hybrid API
import { queryKeys } from '../state/queryKeys';
import type {
  DeploymentStatus,
  DeploymentWaitingOn,
  GetDeploymentsRequest,
  GetDeploymentsResponse,
} from '@hola/shared';

/** Fallback-poll interval while a deployment is mid-transition or waiting. */
export const FALLBACK_POLL_MS = 4000;

/**
 * Whether a deployment is in a state whose end the dashboard should poll for
 * when SSE is not driving it: mid-transition (installing/updating), or queued
 * work waiting on a platform dependency (#774). Waiting work usually reads
 * `installing`, but the indicator is keyed on `waitingOn`, not the status, so
 * polling is too: otherwise a wait beside any other status would leave
 * "Waiting for SSO" on screen after it cleared.
 */
export function needsFallbackPoll(
  d: { status: DeploymentStatus; waitingOn?: DeploymentWaitingOn } | undefined,
): boolean {
  return !!d && (d.status === 'installing' || d.status === 'updating' || !!d.waitingOn);
}

export function useDeploymentsApi(params: GetDeploymentsRequest) {
  const query = useQuery({
    queryKey: queryKeys.deployments.list(params),
    queryFn: () => api.deployments.list(params) as Promise<GetDeploymentsResponse>,
    // Live freshness comes from SSE invalidation (state/useGlobalQueryEvents.ts);
    // this is just the fallback poll while a deployment is mid-transition or
    // waiting on SSO (`needsFallbackPoll`).
    refetchInterval: (query) => {
      const data = query.state.data as GetDeploymentsResponse | undefined;
      return data?.items?.some(needsFallbackPoll) ? FALLBACK_POLL_MS : false;
    },
  });

  return {
    data: query.data ?? null,
    loading: query.isLoading,
    error: query.error ? (query.error instanceof Error ? query.error.message : String(query.error)) : null,
    // Return the refetch promise (matches the detail hooks) so `await refetch()`
    // call sites (e.g. Deployments' check-for-updates / post-action refresh)
    // actually wait for the fresh list before advancing their own UI state.
    refetch: () => query.refetch(),
  };
}
