// Job failure detail for every job-watching command (spec 016, FR-014, #619).
//
// The job record has always carried `error` for a failed job; the CLI printed
// only "job status: failed". This reads the job once and prints its id and
// (redacted) error, so the operator never has to call the API to learn why.

import type { HolaSdk } from '@hola/sdk';

import { redactForDisplay } from './redact';

export interface JobFailure {
  jobId: string;
  status: string;
  error?: string;
  type?: string;
  deploymentId?: string;
}

const TERMINAL_FAILURES = new Set(['failed', 'cancelled', 'canceled', 'error', 'timeout', 'timed_out']);

/** Whether a terminal job status is a failure (anything not `completed`/`succeeded`). */
export function isFailedStatus(status: string | undefined): boolean {
  if (!status) return false;
  return TERMINAL_FAILURES.has(status.toLowerCase());
}

/** Read the job and return its failure detail (error redacted). Never throws. */
export async function describeJobFailure(sdk: Pick<HolaSdk, 'jobs'>, jobId: string, status: string): Promise<JobFailure> {
  const failure: JobFailure = { jobId, status };
  try {
    const job = (await sdk.jobs.byId(jobId)) as { error?: unknown; type?: unknown; deploymentId?: unknown; status?: unknown } | undefined;
    if (job && typeof job.error === 'string' && job.error.trim()) failure.error = redactForDisplay(job.error.trim());
    if (job && typeof job.type === 'string') failure.type = job.type;
    if (job && typeof job.deploymentId === 'string') failure.deploymentId = job.deploymentId;
  } catch {
    // the status line below still names the job id
  }
  return failure;
}

/**
 * If `status` is a failure, print the job id, its error and the next step to
 * stderr, set exit code 1 and return the detail; otherwise return undefined.
 */
export async function reportJobFailure(
  sdk: Pick<HolaSdk, 'jobs'>,
  jobId: string | undefined,
  status: string,
  opts: { deploymentId?: string; json?: boolean } = {},
): Promise<JobFailure | undefined> {
  if (!jobId || !isFailedStatus(status)) return undefined;
  const f = await describeJobFailure(sdk, jobId, status);
  process.exitCode = 1;
  if (!opts.json) {
    console.error(`Job ${jobId} ${status}${f.error ? `: ${f.error}` : ' (the server recorded no reason)'}`);
    const dep = opts.deploymentId ?? f.deploymentId;
    if (dep) console.error(`Next: hola logs ${dep}`);
  }
  return f;
}
