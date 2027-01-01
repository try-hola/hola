/**
 * #895: callers that only label or count deployments (`/api/summary`,
 * `/api/jobs`) read the cheap name map, not the full list with its update-info
 * enrichment and signatures.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API } from '@hola/shared';
import type { GetJobsResponse, GetSummaryResponse } from '@hola/shared';

import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';
import { getServices } from '../../services/simple-factory';
import type { DeploymentNameEntry } from '../../services/core/deployment';
import { installApp, makeLifecycleSystem } from '../lifecycle/harness';

describe('listDeploymentNames', () => {
  let dataRoot: string;
  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'hola-name-map-'));
  });
  afterEach(async () => {
    await rm(dataRoot, { recursive: true, force: true });
  });

  it('names every deployment as the list does, without enrichment or signatures', async () => {
    const sys = makeLifecycleSystem(dataRoot, { versions: { '1.0.0': {} } });
    const a = await installApp(sys, '1.0.0', { appId: 'alpha', name: 'Alpha' });
    const b = await installApp(sys, '1.0.0', { appId: 'beta', name: 'Beta' });
    const listed = (await sys.deployments.listDeployments({ page: 1, limit: 1000 })).items.map((d) => ({
      id: d.id,
      name: d.name,
      app: d.app,
      status: d.status,
    }));

    const svc = sys.deployments as unknown as { enrichUpdateInfo: (...args: unknown[]) => Promise<void> };
    const enrich = svc.enrichUpdateInfo;
    let enriched = 0;
    svc.enrichUpdateInfo = async (...args) => {
      enriched++;
      return enrich.apply(sys.deployments, args);
    };
    const names = await sys.deployments.listDeploymentNames();
    expect(enriched).toBe(0);
    expect(names).toEqual(listed);
    expect(names.map((n) => n.id).sort()).toEqual([a.deploymentId, b.deploymentId].sort());
    expect(names.map((n) => n.name).sort()).toEqual(['Alpha', 'Beta']);
  });
});

describe('/api/summary and /api/jobs read the name map (#895)', () => {
  beforeAll(async () => {
    await setupTestServer();
  });
  afterAll(async () => {
    await teardownTestServer();
  });

  const entries: DeploymentNameEntry[] = [
    { id: 'name-map-a', name: 'My Notes', app: 'notes', status: 'running' },
    { id: 'name-map-b', name: 'Broken', app: 'wiki', status: 'error' },
  ];

  /** Serve `entries` from the name map and make the full list throw while `fn` runs. */
  async function withNameMap(fn: () => Promise<void>): Promise<void> {
    const deployments = getServices().deployments;
    const list = deployments.listDeployments;
    const names = deployments.listDeploymentNames;
    deployments.listDeployments = async () => {
      throw new Error('the full list must not be read here');
    };
    deployments.listDeploymentNames = async () => entries.map((e) => ({ ...e }));
    try {
      await fn();
    } finally {
      deployments.listDeployments = list;
      deployments.listDeploymentNames = names;
    }
  }

  it('the summary counts and labels from the name map', async () => {
    const job = await getServices().jobs.createJob({ type: 'install', deploymentId: 'name-map-a' });
    await withNameMap(async () => {
      const res = await fetch(`${TEST_BASE_URL}${API.summary}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as GetSummaryResponse;
      expect(body.deploymentsCount).toBe(2);
      expect(body.alertsCount).toBeGreaterThanOrEqual(1); // the errored deployment
      // The newest job, so it is among the five recent ones.
      expect(body.recentJobs.find((j) => j.id === job.id)?.app).toBe('notes');
    });
  });

  it('jobs are labelled with their deployment name and app from the name map', async () => {
    const job = await getServices().jobs.createJob({ type: 'install', deploymentId: 'name-map-b' });
    await withNameMap(async () => {
      const res = await fetch(`${TEST_BASE_URL}${API.jobs.base}?limit=1000`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as GetJobsResponse;
      const listed = body.items.find((j) => j.id === job.id) as (typeof body.items)[number] & {
        deploymentName?: string;
        app?: string;
      };
      expect(listed).toBeDefined();
      expect(listed.deploymentName).toBe('Broken');
      expect(listed.app).toBe('wiki');
    });
  });
});
