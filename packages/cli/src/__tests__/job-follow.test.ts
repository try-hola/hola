/**
 * hola#790: following a job must ride out a transient failure of the API (a
 * dropped connection, a timeout, a 502 from the proxy while the server is busy
 * restarting containers) and report the job's REAL outcome. When the API stays
 * unreachable, the CLI says the outcome is unknown — never that the job failed
 * — and exits with its own code.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { HolaApiError, type HolaSdk } from '@hola/sdk';

import {
  EXIT_OUTCOME_UNKNOWN,
  JobOutcomeUnknownError,
  isTransientApiError,
  reportDeployError,
  watchJob,
} from '../lib/deploy-flow';
import { runDeploymentAction } from '../commands/deployments/actions';
import { runMcp } from '../commands/mcp';

const unreachable = () => Object.assign(new TypeError('fetch failed'), { cause: new Error('connect ECONNREFUSED') });

function sdkWith(byId: (...args: unknown[]) => Promise<unknown>) {
  return {
    deployments: { action: vi.fn(async () => ({ ok: true, jobId: 'j1' })) },
    jobs: { byId: vi.fn(byId) },
  };
}

describe('following a job through a transient API failure', () => {
  beforeEach(() => {
    process.exitCode = 0;
    // The log stream is best-effort; keep it off the network.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw unreachable();
      }),
    );
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    process.exitCode = 0;
  });

  it('retries a dropped connection and a 502, then reports the real outcome', async () => {
    const answers: Array<() => unknown> = [
      () => {
        throw unreachable();
      },
      () => {
        throw new HolaApiError('Bad Gateway', 502);
      },
      () => ({ status: 'running', deploymentId: 'dep1' }),
      () => ({ status: 'completed', deploymentId: 'dep1' }),
    ];
    const sdk = sdkWith(async () => answers.shift()!());
    const lines: string[] = [];
    const status = await watchJob(sdk as unknown as HolaSdk, 'j1', (m) => lines.push(m), { attempts: 5, delayMs: 0 });
    expect(status).toBe('completed');
    expect(sdk.jobs.byId).toHaveBeenCalledTimes(4);
    expect(lines.some((l) => l.includes('retrying'))).toBe(true);
    expect(lines).toContain('  Reconnected to the Hola API.');
  });

  it('a refusal from the API itself is not retried', async () => {
    const sdk = sdkWith(async () => {
      throw new HolaApiError('Job not found', 404);
    });
    await expect(watchJob(sdk as unknown as HolaSdk, 'j1', () => {}, { attempts: 5, delayMs: 0 })).rejects.toThrow(
      'Job not found',
    );
    expect(sdk.jobs.byId).toHaveBeenCalledTimes(1);
  });

  it('gives up with an unknown outcome once the API stays unreachable', async () => {
    let calls = 0;
    const sdk = sdkWith(async () => {
      calls += 1;
      if (calls === 1) return { status: 'running', deploymentId: 'dep1' };
      throw unreachable();
    });
    const err = await watchJob(sdk as unknown as HolaSdk, 'j1', () => {}, { attempts: 3, delayMs: 0 }).catch((e) => e);
    expect(err).toBeInstanceOf(JobOutcomeUnknownError);
    expect((err as JobOutcomeUnknownError).deploymentId).toBe('dep1');
    expect(sdk.jobs.byId).toHaveBeenCalledTimes(5); // one answer, then 1 + 3 retries
  });

  it('`hola start` reports an unknown outcome — not a failure — with its own exit code and how to check', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    let calls = 0;
    const sdk = sdkWith(async () => {
      calls += 1;
      if (calls === 1) return { status: 'running', deploymentId: 'dep1' };
      throw unreachable();
    });
    const run = runDeploymentAction('start', 'dep1', {}, { sdk: sdk as unknown as HolaSdk });
    await vi.runAllTimersAsync();
    await run;

    const errors = (console.error as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(process.exitCode).toBe(EXIT_OUTCOME_UNKNOWN);
    expect(EXIT_OUTCOME_UNKNOWN).not.toBe(1);
    expect(errors.some((e) => e.includes("The job's outcome is unknown"))).toBe(true);
    expect(errors.some((e) => e.includes("'hola show dep1'"))).toBe(true);
    expect(errors.some((e) => /failed/i.test(e) && !/fetch failed/.test(e))).toBe(false);
  });

  it('--json carries the unknown outcome as a machine-readable code', () => {
    const logs: string[] = [];
    (console.log as unknown as ReturnType<typeof vi.fn>).mockImplementation((m: string) => {
      logs.push(m);
    });
    reportDeployError(new JobOutcomeUnknownError('j9', undefined, new HolaApiError('Bad Gateway', 502)), {
      json: true,
    });
    const doc = JSON.parse(logs[0]) as { error: { code: string; details: { jobId: string } }; hints: string[] };
    expect(doc.error.code).toBe('JOB_OUTCOME_UNKNOWN');
    expect(doc.error.details.jobId).toBe('j9');
    expect(doc.hints[0]).toContain('hola deployments');
    expect(process.exitCode).toBe(EXIT_OUTCOME_UNKNOWN);
  });

  it('`hola mcp target enable` reports an unknown outcome the same way, not as a failure', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    let calls = 0;
    const sdk = {
      jobs: {
        byId: vi.fn(async () => {
          calls += 1;
          if (calls === 1) return { status: 'running', deploymentId: 'dep1' };
          throw unreachable();
        }),
      },
      deployments: {
        byId: vi.fn(async () => ({
          id: 'dep1',
          status: 'running',
          contracts: { mcp: { endpoints: [{ id: 'api', auth: { mode: 'none' } }], participation: [] } },
        })),
        grants: { add: vi.fn(async () => ({ deploymentId: 'dep1', jobId: 'j1', outcome: 'restart-queued' })) },
      },
    };
    const logs: string[] = [];
    (console.log as unknown as ReturnType<typeof vi.fn>).mockImplementation((m: string) => {
      logs.push(m);
    });
    const run = runMcp(['target', 'enable', 'dep1', 'api'], { json: true }, { sdk: sdk as unknown as HolaSdk });
    await vi.runAllTimersAsync();
    await run;

    expect(process.exitCode).toBe(EXIT_OUTCOME_UNKNOWN);
    const doc = JSON.parse(logs[logs.length - 1]) as { error: { code: string; details: { jobId: string } } };
    expect(doc.error.code).toBe('JOB_OUTCOME_UNKNOWN');
    expect(doc.error.details.jobId).toBe('j1');
  });

  it('classifies transient errors', () => {
    expect(isTransientApiError(unreachable())).toBe(true);
    expect(isTransientApiError(new HolaApiError('x', 503))).toBe(true);
    expect(isTransientApiError(new HolaApiError('x', 401))).toBe(false);
    expect(isTransientApiError(new Error('boom'))).toBe(false);
  });
});
