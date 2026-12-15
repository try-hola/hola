import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HolaSdk } from '@hola/sdk';

import { describeJobFailure, isFailedStatus, reportJobFailure } from '../lib/job-failure';

const sdkWith = (job: unknown) => ({ jobs: { byId: vi.fn(async () => job) } }) as unknown as Pick<HolaSdk, 'jobs'>;

describe('job failure detail (spec 016, #619)', () => {
  let errs: string[];
  beforeEach(() => {
    process.exitCode = 0;
    errs = [];
    vi.spyOn(console, 'error').mockImplementation((m?: unknown) => { errs.push(String(m)); });
  });
  afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

  it('classifies terminal failures', () => {
    expect(isFailedStatus('failed')).toBe(true);
    expect(isFailedStatus('cancelled')).toBe(true);
    expect(isFailedStatus('completed')).toBe(false);
    expect(isFailedStatus(undefined)).toBe(false);
  });

  it('prints the job id, the error and the next step, and exits 1', async () => {
    const sdk = sdkWith({ id: 'job-1', status: 'failed', error: 'Active release has no compose file', deploymentId: 'hindsight-ab12' });
    const f = await reportJobFailure(sdk, 'job-1', 'failed');
    expect(f?.error).toBe('Active release has no compose file');
    expect(process.exitCode).toBe(1);
    expect(errs.join('\n')).toContain('Job job-1 failed: Active release has no compose file');
    expect(errs.join('\n')).toContain('Next: hola logs hindsight-ab12');
  });

  it('redacts secrets in the error', async () => {
    const f = await describeJobFailure(sdkWith({ error: 'pull https://u:s3cretpass@reg.test/x failed with Bearer abcdefghijklmnop' }), 'j', 'failed');
    expect(f.error).not.toContain('s3cretpass');
    expect(f.error).not.toContain('abcdefghijklmnop');
  });

  it('still names the job when it cannot be read', async () => {
    const sdk = { jobs: { byId: vi.fn(async () => { throw new Error('404'); }) } } as unknown as Pick<HolaSdk, 'jobs'>;
    await reportJobFailure(sdk, 'job-9', 'failed');
    expect(errs.join('\n')).toContain('Job job-9 failed (the server recorded no reason)');
    expect(process.exitCode).toBe(1);
  });

  it('does nothing for a completed job', async () => {
    const sdk = sdkWith({});
    expect(await reportJobFailure(sdk, 'job-1', 'completed')).toBeUndefined();
    expect(process.exitCode).toBe(0);
    expect(errs).toEqual([]);
  });
});
