/**
 * The job failure `GET /api/deployments/:id/logs` reports when there are no
 * container logs (spec 016, #618).
 *
 * The deployment's lifecycle event log is an in-memory ring buffer, so after a
 * server restart a deployment that never started has nothing to show. The job
 * record persists, and has always carried `error`. Only the NEWEST job counts:
 * an old failure followed by a successful job is history, not the reason the
 * deployment has no logs now.
 */
import type { GetLogsResponse } from '@hola/shared';

import type { JobService } from './jobs';

export async function logsLastJobError(
  jobs: Pick<JobService, 'listJobs'>,
  deploymentId: string,
): Promise<GetLogsResponse['lastJobError'] | undefined> {
  let list;
  try {
    list = await jobs.listJobs({ deploymentId });
  } catch {
    return undefined;
  }
  const newest = [...list].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
  if (!newest || newest.status !== 'failed') return undefined;
  return {
    jobId: newest.id,
    type: newest.type,
    error: newest.error?.trim() || 'the job failed without recording a reason',
    ...(newest.finishedAt ? { at: newest.finishedAt } : {}),
  };
}
