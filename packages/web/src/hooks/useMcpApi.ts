import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  McpAuditPage,
  McpClientSetup,
  McpCreateTokenRequest,
  McpProfile,
  McpProfileGrant,
  McpProviderUpdate,
  McpStatusResponse,
  McpSubjectBinding,
  McpTargetRow,
  McpTokenCreated,
  McpTokenMetadata,
  McpToolListing,
  McpToolObservations,
  Principal,
} from '@hola/shared';

import { api } from '../utils/api-hybrid';
import { queryKeys } from '../state/queryKeys';

/**
 * The MCP control plane as the web reads and changes it (spec 002, slice 05, D05-15).
 *
 * Everything goes through the SDK's `mcp` group. Rules this module keeps:
 *  - status is the one read open to any signed-in principal; every other read is
 *    administrator-only, so each takes `enabled` and is not sent without it;
 *  - a failed status read keeps the last status and marks it stale; nothing here
 *    ever turns a failure into a good state;
 *  - a token is returned to the caller of `createToken`/`rotateToken` and kept in
 *    no cache: those calls (and the listing credential) are not mutations.
 */

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What the signed-in principal may do. Only used to hide controls; the server refuses the rest. */
export function useMcpCapabilities() {
  const query = useQuery({
    queryKey: queryKeys.me,
    queryFn: () => api.me() as Promise<Principal>,
    staleTime: 60_000,
  });
  const caps = query.data?.capabilities ?? [];
  const holds = (c: string) => caps.includes('*') || caps.includes(c);
  return {
    ready: query.isSuccess,
    canManageSystem: holds('manage:system'),
    canManageGrants: holds('manage:grants'),
    canManageUsers: holds('manage:users'),
  };
}

export type McpStatusView = {
  /** The newest status the server gave, or null if it never has. */
  status: McpStatusResponse | null;
  /** The newest status is not current: the latest refresh failed. */
  stale: boolean;
  loading: boolean;
  error: string | null;
  refetch: () => Promise<unknown>;
};

export function useMcpStatus(): McpStatusView {
  const query = useQuery({
    queryKey: queryKeys.mcp.status,
    queryFn: () => api.mcp.status(),
  });
  const status = query.data ?? null;
  return {
    status,
    // react-query keeps `data` through a failed refetch; that retained value is
    // exactly the "last status", so flag it instead of presenting it as fresh.
    stale: status !== null && query.isError,
    loading: query.isLoading,
    error: query.error ? messageOf(query.error) : null,
    refetch: () => query.refetch(),
  };
}

function useAdminRead<T>(key: readonly unknown[], fn: () => Promise<T>, enabled: boolean) {
  const query = useQuery({ queryKey: key, queryFn: fn, enabled });
  return {
    data: query.data ?? null,
    loading: enabled && query.isLoading,
    error: query.error ? messageOf(query.error) : null,
    errorValue: query.error as unknown,
    refetch: () => query.refetch(),
  };
}

export const useMcpTargets = () =>
  useAdminRead<McpTargetRow[]>(queryKeys.mcp.targets, () => api.mcp.targets(), true);
export const useMcpProfiles = (enabled: boolean) =>
  useAdminRead<McpProfile[]>(queryKeys.mcp.profiles, () => api.mcp.profiles.list(), enabled);
export const useMcpTokens = (enabled: boolean) =>
  useAdminRead<McpTokenMetadata[]>(queryKeys.mcp.tokens, () => api.mcp.tokens.list(), enabled);
export const useMcpBindings = (enabled: boolean) =>
  useAdminRead<McpSubjectBinding[]>(queryKeys.mcp.bindings, () => api.mcp.bindings.list(), enabled);
export const useMcpObservations = (enabled: boolean) =>
  useAdminRead<McpToolObservations>(queryKeys.mcp.observations, () => api.mcp.tools.observations(), enabled);
export const useMcpClientSetup = (enabled: boolean) =>
  useAdminRead<McpClientSetup>(queryKeys.mcp.clientSetup, () => api.mcp.clientSetup(), enabled);

/** The oldest timestamp on a page: the `before` cursor for the page after it. */
export function auditCursor(page: McpAuditPage): string | undefined {
  const times = page.source === 'control' ? page.events.map((e) => e.at) : page.entries.map((e) => e.time);
  return times.length ? times.reduce((a, b) => (a < b ? a : b)) : undefined;
}

/** One audit source, newest first, with "older" pages by RFC 3339 cursor. */
export function useMcpAudit(source: 'control' | 'decisions', enabled: boolean) {
  const query = useInfiniteQuery({
    queryKey: queryKeys.mcp.audit(source),
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.mcp.audit({ source, limit: 100, ...(pageParam ? { before: pageParam } : {}) }),
    getNextPageParam: (last: McpAuditPage) => (last.truncated ? auditCursor(last) : undefined),
  });
  return {
    pages: query.data?.pages ?? [],
    loading: enabled && query.isLoading,
    error: query.error ? messageOf(query.error) : null,
    errorValue: query.error as unknown,
    hasMore: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => query.fetchNextPage(),
    refetch: () => query.refetch(),
  };
}

function refresh(qc: QueryClient, ...keys: (readonly unknown[])[]) {
  for (const queryKey of keys) qc.invalidateQueries({ queryKey });
}

/**
 * Every change the page can make. Each one re-reads what it could have changed
 * after the server has answered; none edits the cache itself, so a refusal leaves
 * what the page shows exactly as it was.
 */
export function useMcpActions() {
  const qc = useQueryClient();
  const everything = () => refresh(qc, queryKeys.mcp.all);

  const setProvider = useMutation({
    mutationFn: (update: McpProviderUpdate) => api.mcp.setProvider(update),
    onSuccess: everything,
  });
  const reconcile = useMutation({
    mutationFn: () => api.mcp.reconcile(),
    onSuccess: () => refresh(qc, queryKeys.mcp.status, queryKeys.mcp.targets),
  });
  const createProfile = useMutation({
    mutationFn: (data: { id: string; name: string }) => api.mcp.profiles.create(data),
    onSuccess: () => refresh(qc, queryKeys.mcp.profiles, queryKeys.mcp.status),
  });
  const renameProfile = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api.mcp.profiles.rename(id, name),
    onSuccess: () => refresh(qc, queryKeys.mcp.profiles),
  });
  const setGrants = useMutation({
    mutationFn: ({ id, grants }: { id: string; grants: McpProfileGrant[] }) => api.mcp.profiles.setGrants(id, grants),
    onSuccess: () => refresh(qc, queryKeys.mcp.profiles, queryKeys.mcp.targets, queryKeys.mcp.status, queryKeys.mcp.observations),
  });
  const removeProfile = useMutation({
    mutationFn: (id: string) => api.mcp.profiles.remove(id),
    onSuccess: everything,
  });
  const bind = useMutation({
    mutationFn: ({ userUuid, profile }: { userUuid: string; profile: string }) => api.mcp.bindings.bind(userUuid, profile),
    onSuccess: () => refresh(qc, queryKeys.mcp.bindings, queryKeys.mcp.profiles, queryKeys.mcp.status),
  });
  const unbind = useMutation({
    mutationFn: (userUuid: string) => api.mcp.bindings.unbind(userUuid),
    onSuccess: () => refresh(qc, queryKeys.mcp.bindings, queryKeys.mcp.profiles, queryKeys.mcp.status),
  });
  const revokeToken = useMutation({
    mutationFn: (id: string) => api.mcp.tokens.revoke(id),
    onSuccess: () => refresh(qc, queryKeys.mcp.tokens, queryKeys.mcp.profiles, queryKeys.mcp.status),
  });
  // Token values and the listing credential are secrets: these three are plain calls, not
  // mutations, because a mutation keeps its variables and its result in the mutation cache.
  const createToken = async (data: McpCreateTokenRequest): Promise<McpTokenCreated> => {
    const created = await api.mcp.tokens.create(data);
    refresh(qc, queryKeys.mcp.tokens, queryKeys.mcp.profiles, queryKeys.mcp.status);
    return created;
  };
  const rotateToken = async (id: string): Promise<McpTokenCreated> => {
    const created = await api.mcp.tokens.rotate(id);
    refresh(qc, queryKeys.mcp.tokens, queryKeys.mcp.profiles, queryKeys.mcp.status);
    return created;
  };
  const listTools = async (credential: string): Promise<McpToolListing> => {
    const listing = await api.mcp.tools.list(credential);
    refresh(qc, queryKeys.mcp.observations, queryKeys.mcp.status, queryKeys.mcp.targets, queryKeys.mcp.audit('control'));
    return listing;
  };

  return {
    setProvider: (u: McpProviderUpdate) => setProvider.mutateAsync(u),
    reconcile: () => reconcile.mutateAsync(),
    createProfile: (d: { id: string; name: string }) => createProfile.mutateAsync(d),
    renameProfile: (id: string, name: string) => renameProfile.mutateAsync({ id, name }),
    setGrants: (id: string, grants: McpProfileGrant[]) => setGrants.mutateAsync({ id, grants }),
    removeProfile: (id: string) => removeProfile.mutateAsync(id),
    bind: (userUuid: string, profile: string) => bind.mutateAsync({ userUuid, profile }),
    unbind: (userUuid: string) => unbind.mutateAsync(userUuid),
    createToken,
    rotateToken,
    revokeToken: (id: string) => revokeToken.mutateAsync(id),
    listTools,
  };
}
