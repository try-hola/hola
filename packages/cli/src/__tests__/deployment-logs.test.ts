import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { runDeploymentLogs } from '../commands/deployments/deployments';
import type { HolaSdk } from '@hola/sdk';
import type { streamSSE } from '../lib/sse';

describe('deployment logs', () => {
  let logs: string[];
  beforeEach(() => {
    process.exitCode = 0;
    logs = [];
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => { logs.push(String(m)); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

  it('prints recent entries without --follow (one-shot GET)', async () => {
    const sdk = {
      deployments: { logs: vi.fn(async () => ({ entries: [{ timestamp: 't1', message: 'hello' }] })) },
    };
    await runDeploymentLogs('dep1', {}, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.logs).toHaveBeenCalledWith('dep1');
    expect(logs.join('\n')).toContain('hello');
  });

  it('does not crash when the SDK returns undefined (non-JSON / empty 204 response)', async () => {
    const sdk = {
      deployments: { logs: vi.fn(async () => undefined as unknown as undefined) },
    };
    await runDeploymentLogs('dep1', {}, { sdk: sdk as unknown as HolaSdk });
    expect(process.exitCode).toBe(0);
    expect(logs.join('\n')).toContain('No logs.');
  });

  it('streams over SSE with --follow and prints message frames', async () => {
    const sdk = { deployments: { logs: vi.fn() } };
    const stream: typeof streamSSE = vi.fn(async (_url, _opts, onEvent) => {
      onEvent?.({ data: JSON.stringify({ data: { timestamp: 't1', message: 'streamed line' } }) } as never);
      onEvent?.({ data: 'heartbeat' } as never); // non-JSON ignored
    });
    await runDeploymentLogs('dep1', { follow: true }, { sdk: sdk as unknown as HolaSdk, stream });

    expect(stream).toHaveBeenCalledOnce();
    const url = (stream as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0] as string;
    expect(url).toContain('/api/deployments/dep1/logs/stream');
    expect(sdk.deployments.logs).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('streamed line');
  });

  // --- spec 016 (#618) -----------------------------------------------------

  it('prints the items the server actually returns (GetLogsResponse.items)', async () => {
    const sdk = {
      deployments: { logs: vi.fn(async () => ({ items: [{ timestamp: 't1', message: 'container line' }], containers: 'present' })) },
    };
    await runDeploymentLogs('dep1', {}, { sdk: sdk as unknown as HolaSdk });
    expect(logs).toEqual(['t1 container line']);
  });

  it('says no containers exist yet and names the failed job', async () => {
    const sdk = {
      deployments: {
        logs: vi.fn(async () => ({
          items: [],
          containers: 'none',
          lastJobError: { jobId: 'job_9', type: 'deploy', error: 'pull access denied for ghcr.io/acme/app' },
        })),
      },
    };
    await runDeploymentLogs('dep1', {}, { sdk: sdk as unknown as HolaSdk });
    expect(logs).toEqual([
      'No containers exist for dep1 yet.',
      'Last job job_9 (deploy) failed: pull access denied for ghcr.io/acme/app',
    ]);
    expect(process.exitCode).toBe(0);
  });

  it('prints lifecycle events first, then the no-containers note', async () => {
    const sdk = {
      deployments: {
        logs: vi.fn(async () => ({ items: [{ message: "action 'deploy' failed: boom" }], containers: 'none' })),
      },
    };
    await runDeploymentLogs('dep1', {}, { sdk: sdk as unknown as HolaSdk });
    expect(logs).toEqual([
      "action 'deploy' failed: boom",
      'No containers exist for dep1 yet and no failed job is recorded.',
    ]);
  });

  it('redacts a secret inside a job error', async () => {
    const sdk = {
      deployments: {
        logs: vi.fn(async () => ({
          items: [],
          containers: 'none',
          lastJobError: { jobId: 'j', error: 'login failed: Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123' },
        })),
      },
    };
    await runDeploymentLogs('dep1', {}, { sdk: sdk as unknown as HolaSdk });
    expect(logs.join('\n')).not.toContain('abcdefghijklmnopqrstuvwxyz0123');
  });

  it('redacts a secret inside a job error under --json too (review of spec 016)', async () => {
    const sdk = {
      deployments: {
        logs: vi.fn(async () => ({
          items: [],
          containers: 'none',
          lastJobError: { jobId: 'j', type: 'deploy', error: 'login failed: Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123' },
        })),
      },
    };
    await runDeploymentLogs('dep1', { json: true }, { sdk: sdk as unknown as HolaSdk });
    const out = JSON.parse(logs.join('\n'));
    expect(JSON.stringify(out)).not.toContain('abcdefghijklmnopqrstuvwxyz0123');
    expect(out.lastJobError).toMatchObject({ jobId: 'j', type: 'deploy' });
    expect(out.lastJobError.error).toContain('[REDACTED:');
    expect(out.containers).toBe('none');
  });
});
