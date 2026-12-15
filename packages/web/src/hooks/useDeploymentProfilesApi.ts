import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';

import type { GetDeploymentProfilesResponse, SetDeploymentProfilesResponse } from '@hola/shared';

import { api } from '../utils/api-hybrid';
import { queryKeys } from '../state/queryKeys';

/**
 * The optional Compose profiles of one installed app (#702): what its active
 * release declares, which ones it runs, and the change that replaces the
 * selection. A change re-reads the profiles, the deployment and the job list,
 * since it usually starts a job that restarts part of the app.
 */
export function useDeploymentProfilesApi(deploymentId: string | undefined) {
  const qc = useQueryClient();

  const query = useQuery({
    queryKey: queryKeys.deployments.profiles(deploymentId ?? ''),
    queryFn: () => api.deployments.profiles.get(deploymentId!) as Promise<GetDeploymentProfilesResponse>,
    enabled: !!deploymentId,
    retry: false,
  });

  const mutation = useMutation({
    mutationFn: (profiles: string[]) =>
      api.deployments.profiles.set(deploymentId!, { profiles }) as Promise<SetDeploymentProfilesResponse>,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.deployments.profiles(deploymentId!) });
      qc.invalidateQueries({ queryKey: queryKeys.deployments.detail(deploymentId!) });
      qc.invalidateQueries({ queryKey: queryKeys.deployments.all });
      qc.invalidateQueries({ queryKey: queryKeys.jobs.all });
    },
  });

  return {
    data: query.data ?? null,
    loading: query.isLoading,
    error: query.error ? (query.error instanceof Error ? query.error.message : 'Failed to load optional services') : null,
    setProfiles: (profiles: string[]) => mutation.mutateAsync(profiles),
    saving: mutation.isPending,
  };
}
