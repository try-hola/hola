import { useQuery } from '@tanstack/react-query';
import type { DiagnosticsReport } from '@hola/shared';

import { api } from '../utils/api-hybrid';

export const diagnosticsQueryKey = ['system', 'diagnostics'] as const;

/**
 * Server diagnostics (spec 016). Never fetched automatically: a run refreshes
 * every catalog source and reads every platform certificate, so it happens
 * only when the operator asks — and the overview says "not checked yet" until
 * then rather than implying health.
 */
export function useDiagnosticsApi() {
  const q = useQuery({
    queryKey: diagnosticsQueryKey,
    queryFn: () => api.system.diagnostics() as Promise<DiagnosticsReport>,
    enabled: false,
    staleTime: Infinity,
    retry: false,
  });
  const status = (q.error as { status?: number } | null)?.status;
  return {
    report: q.data ?? null,
    running: q.isFetching,
    error: q.error ? (status === 403 ? 'Only administrators can run operations checks.' : q.error instanceof Error ? q.error.message : 'Checks could not be run.') : null,
    run: () => q.refetch(),
  };
}
