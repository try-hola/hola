import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AddDeploymentGrantsRequest, DeploymentGrantChangeResponse } from '@hola/shared';

import { api } from '../utils/api-hybrid';
import { queryKeys } from '../state/queryKeys';

/**
 * The request body that grants one declared id (spec 012): a provider role is a
 * contract ref (`backup@1`); anything else is an elevated permission id
 * (`<type>:<service>`). Same rule as the CLI's `hola grants add`.
 */
export function grantRequestFor(grantId: string): AddDeploymentGrantsRequest {
  // An MCP endpoint (`mcp:<endpointId>`, spec 002) is answered through `mcpConsents`, which also enables MCP for the app.
  if (grantId.startsWith('mcp:')) return { mcpConsents: [grantId.slice('mcp:'.length)] };
  return grantId.includes('@') ? { grants: [grantId] } : { elevatedConsents: [grantId] };
}

/**
 * Grant / revoke on a running deployment (spec 012, #662). Both need the
 * administrator-only `manage:grants` capability; a refusal surfaces as the
 * rejected promise, for the caller to show. On success the detail, the lists,
 * the jobs (a running app is re-applied by a queued restart) and the summary
 * are re-read, so the panel shows what the server now holds rather than what
 * was asked for.
 */
export function useGrantsApi(deploymentId: string) {
  const qc = useQueryClient();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: queryKeys.deployments.detail(deploymentId) });
    qc.invalidateQueries({ queryKey: queryKeys.deployments.all });
    qc.invalidateQueries({ queryKey: queryKeys.jobs.all });
    qc.invalidateQueries({ queryKey: queryKeys.summary });
  };

  const add = useMutation({
    mutationFn: (grantId: string): Promise<DeploymentGrantChangeResponse> =>
      api.deployments.grants.add(deploymentId, grantRequestFor(grantId)),
    onSuccess: refresh,
  });
  const revoke = useMutation({
    mutationFn: (grantId: string): Promise<DeploymentGrantChangeResponse> =>
      api.deployments.grants.revoke(deploymentId, grantId),
    onSuccess: refresh,
  });

  return {
    grant: (grantId: string) => add.mutateAsync(grantId),
    revoke: (grantId: string) => revoke.mutateAsync(grantId),
  };
}
