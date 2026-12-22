// The line a grant change ends with (#780), shared by `hola grants add|revoke` and
// `hola mcp target enable`.
//
// A response with no `jobId` does not mean the app is stopped: an MCP-only change
// never restarts the app, and a change to something already held changes nothing.
// The server says which in `outcome`; only a server older than #780 omits it, and
// then the deployment's own status decides, never the missing job alone. An outcome
// newer than this CLI is treated the same way, never printed as `undefined`.

import type { HolaSdk } from '@hola/sdk';
import type { DeploymentDetail, DeploymentGrantChangeOutcome, DeploymentGrantChangeResponse } from '@hola/shared';

export const GRANT_CHANGE_TEXT: Record<Exclude<DeploymentGrantChangeOutcome, 'restart-queued'>, string> = {
  applied: 'Done (applied without a restart).',
  'next-start': 'Done (the app is not running; it applies at the next start).',
  unchanged: 'Nothing changed (already held).',
};
/** Said when an older server sent no `outcome` and the app is not stopped: no restart, for whichever reason. */
export const GRANT_CHANGE_NO_RESTART_TEXT = 'Done (no restart was needed).';

/**
 * The summary line for a grant change. `status` is the watched restart job's final status, if
 * one was watched. `deploymentStatus` is the deployment's status when the caller already has
 * it; otherwise it is read only if the server gave no `outcome`.
 */
export async function grantChangeSummary(
  sdk: Pick<HolaSdk, 'deployments'>,
  res: DeploymentGrantChangeResponse,
  status?: string,
  deploymentStatus?: string,
): Promise<string> {
  if (res.jobId || res.outcome === 'restart-queued') return `Done (${status ?? 'restart queued'}).`;
  // An outcome this CLI does not know (a newer server) says nothing it can repeat: fall back to the
  // deployment's status, as for a server that sent none, like the dashboard's GrantsPanel.
  if (res.outcome && Object.hasOwn(GRANT_CHANGE_TEXT, res.outcome)) return GRANT_CHANGE_TEXT[res.outcome];
  let current = deploymentStatus;
  if (current === undefined) {
    try {
      current = ((await sdk.deployments.byId(res.deploymentId)) as DeploymentDetail).status;
    } catch {
      // The change itself succeeded; without the status, claim nothing about it.
      return 'Done.';
    }
  }
  return current === 'stopped' ? GRANT_CHANGE_TEXT['next-start'] : GRANT_CHANGE_NO_RESTART_TEXT;
}
