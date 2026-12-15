import { describe, expect, test } from 'bun:test';
import type { Job } from '@hola/shared';

import { logsLastJobError } from '../../services/core/logs-job-error';

const job = (over: Partial<Job>): Job =>
  ({ id: 'j', type: 'deploy', status: 'completed', startedAt: '2026-12-15T00:00:00Z', deploymentId: 'd1', ...over }) as Job;

const svc = (jobs: Job[] | Error) => ({
  listJobs: async () => {
    if (jobs instanceof Error) throw jobs;
    return jobs;
  },
});

describe('logsLastJobError (spec 016, #618)', () => {
  test('names the newest job when it failed', async () => {
    const r = await logsLastJobError(
      svc([
        job({ id: 'old', status: 'failed', error: 'old failure', startedAt: '2026-12-14T00:00:00Z' }),
        job({ id: 'new', status: 'failed', error: 'image pull denied', startedAt: '2026-12-15T01:00:00Z', finishedAt: '2026-12-15T01:01:00Z' }),
      ]),
      'd1',
    );
    expect(r).toEqual({ jobId: 'new', type: 'deploy', error: 'image pull denied', at: '2026-12-15T01:01:00Z' });
  });

  test('ignores an old failure followed by a successful job', async () => {
    const r = await logsLastJobError(
      svc([
        job({ id: 'old', status: 'failed', error: 'x', startedAt: '2026-12-14T00:00:00Z' }),
        job({ id: 'new', status: 'completed', startedAt: '2026-12-15T00:00:00Z' }),
      ]),
      'd1',
    );
    expect(r).toBeUndefined();
  });

  test('says when the failed job recorded no reason', async () => {
    expect((await logsLastJobError(svc([job({ status: 'failed' })]), 'd1'))?.error).toBe(
      'the job failed without recording a reason',
    );
  });

  test('no jobs, or the job store failing, is simply no answer', async () => {
    expect(await logsLastJobError(svc([]), 'd1')).toBeUndefined();
    expect(await logsLastJobError(svc(new Error('db down')), 'd1')).toBeUndefined();
  });
});
