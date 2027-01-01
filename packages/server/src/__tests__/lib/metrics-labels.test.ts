/**
 * HTTP metric labels stay bounded (#888): `path` is the matched route pattern
 * or one `unmatched` bucket, and `method` is a known verb or `OTHER`.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  getMetrics,
  initializeMetrics,
  isMetricsSamplerRunning,
  recordHttpRequest,
  stopMetrics,
} from '../../lib/metrics';

function seriesKeys(name: 'http_requests' | 'http_request_duration'): string[] {
  return Object.keys(getMetrics().getAll()[name] as Record<string, unknown>);
}

describe('HTTP metric labels', () => {
  afterEach(() => {
    initializeMetrics();
  });

  it('labels a request by the route pattern it matched', () => {
    initializeMetrics();
    recordHttpRequest('GET', '/api/deployments/gitea-3f9a2c7b/logs', 200, 3);
    recordHttpRequest('GET', '/api/deployments/other-app/logs', 200, 5);
    recordHttpRequest('GET', '/api/jobs/job_1782253680249_9wewojfyyi6', 200, 1);

    expect(seriesKeys('http_requests')).toEqual([
      'method=GET,path=/api/deployments/:deploymentId/logs,status=200,status_class=2xx',
      'method=GET,path=/api/jobs/:jobId,status=200,status_class=2xx',
    ]);
    const counter = getMetrics().counter('http_requests');
    expect(
      counter.get({ method: 'GET', path: '/api/deployments/:deploymentId/logs', status: '200', status_class: '2xx' }),
    ).toBe(2);
  });

  it('keeps one series per route and method for any number of distinct unknown paths', () => {
    initializeMetrics();
    for (let i = 0; i < 10_000; i++) {
      recordHttpRequest('GET', `/api/unknown-${i}/x${i}`, 404, 1);
      recordHttpRequest(`VERB${i}`, `/no/such/${i}`, 404, 1);
    }
    expect(seriesKeys('http_requests')).toEqual([
      'method=GET,path=unmatched,status=404,status_class=4xx',
      'method=OTHER,path=unmatched,status=404,status_class=4xx',
    ]);
    expect(seriesKeys('http_request_duration')).toEqual([
      'method=GET,path=unmatched,status=404',
      'method=OTHER,path=unmatched,status=404',
    ]);
  });

  it('keeps the existing metric names', () => {
    initializeMetrics();
    recordHttpRequest('POST', '/api/drafts', 201, 2);
    const all = getMetrics().getAll();
    expect(all).toHaveProperty('http_requests');
    expect(all).toHaveProperty('http_request_duration');
    expect(all).toHaveProperty('memory_usage');
  });
});

describe('process-memory sampler', () => {
  afterEach(() => {
    initializeMetrics();
  });

  it('is stopped by stopMetrics and restarted, not duplicated, by initializeMetrics', () => {
    initializeMetrics();
    expect(isMetricsSamplerRunning()).toBe(true);
    stopMetrics();
    expect(isMetricsSamplerRunning()).toBe(false);
    stopMetrics();
    expect(isMetricsSamplerRunning()).toBe(false);
    initializeMetrics();
    initializeMetrics();
    expect(isMetricsSamplerRunning()).toBe(true);
  });

  it('does not keep the process alive', async () => {
    const script = `
      import { initializeMetrics } from ${JSON.stringify(new URL('../../lib/metrics.ts', import.meta.url).pathname)};
      initializeMetrics();
    `;
    const proc = Bun.spawn(['bun', '-e', script], { stdout: 'ignore', stderr: 'pipe' });
    const exited = await Promise.race([
      proc.exited.then((code) => ({ code })),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 5_000)),
    ]);
    if (exited === 'timeout') proc.kill();
    expect(exited).toEqual({ code: 0 });
  });
});
