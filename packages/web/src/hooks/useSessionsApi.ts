import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BrowserSessionSummary, ListSessionsResponse } from '@hola/shared';

import { api } from '../utils/api-hybrid';
import { queryKeys } from '../state/queryKeys';

/** Outcome of revoking every session but the current one. */
export type RevokeOthersResult = {
  revoked: number;
  failed: Array<{ session: BrowserSessionSummary; message: string }>;
};

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Browser sessions (spec 012, #662): list, revoke one, revoke all others.
 * Administrator only (`manage:users`); a refusal is the query/mutation error.
 *
 * "All others" is the listed sessions minus the one this request was made with,
 * revoked one by one through `DELETE /api/auth/sessions/:id`. The server's own
 * revoke-all (`DELETE /api/auth/sessions`) also ends THIS session, which is not
 * what an operator cleaning up other browsers asked for, so it is not offered.
 * Every failure is reported, never folded into the count, and the list is
 * re-read afterwards so the page shows what the server now holds.
 */
export function useSessionsApi() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.sessions,
    queryFn: () => api.sessions.list() as Promise<ListSessionsResponse>,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.sessions });

  const revokeOne = useMutation({
    mutationFn: (sessionId: string) => api.sessions.revoke(sessionId),
    onSettled: refresh,
  });

  const revokeOthers = useMutation({
    mutationFn: async (sessions: BrowserSessionSummary[]): Promise<RevokeOthersResult> => {
      const others = sessions.filter((s) => !s.current);
      const outcomes = await Promise.allSettled(others.map((s) => api.sessions.revoke(s.id)));
      const failed = outcomes.flatMap((o, i) =>
        o.status === 'rejected' ? [{ session: others[i], message: messageOf(o.reason) }] : [],
      );
      return { revoked: others.length - failed.length, failed };
    },
    onSettled: refresh,
  });

  return {
    data: query.data ?? null,
    loading: query.isLoading,
    error: query.error ? messageOf(query.error) : null,
    refetch: () => query.refetch(),
    revoke: (sessionId: string) => revokeOne.mutateAsync(sessionId),
    revokeOthers: (sessions: BrowserSessionSummary[]) => revokeOthers.mutateAsync(sessions),
  };
}
