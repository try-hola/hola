/**
 * MCP consent (spec 002, slice 02, D02-3): create, add, revoke and disable
 * through the existing grant machinery, with its refusals.
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { readdir } from 'fs/promises';
import { join } from 'path';

import { makeMcpSystem, waitForJob, type McpSystem } from './mcp-fixture';

let sys: McpSystem;
afterEach(async () => {
  await sys?.cleanup();
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    const err = e as { code?: string; details?: { code?: string } };
    return err.details?.code ?? err.code;
  }
  return undefined;
};

describe('consent at install', () => {
  beforeEach(async () => {
    sys = await makeMcpSystem({ provider: true });
  });

  test('a consented endpoint enables MCP, persists a target id and records history', async () => {
    sys.platformUp();
    const created = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    sys.serviceRunning(created.deploymentId);
    // The install-time pass ran before the service existed; revoke and consent again so the
    // next pass observes it (the target id is derived, so it comes back unchanged).
    const first = (await sys.deployments.getDeployment(created.deploymentId)).mcpConsents![0]!.targetId;
    await sys.deployments.revokeGrant(created.deploymentId, 'mcp:notes');
    await sys.deployments.addGrants(created.deploymentId, { mcpConsents: ['notes'] });
    await sys.deployments.settleMcpReconciles();
    expect((await sys.deployments.getDeployment(created.deploymentId)).mcpConsents![0]!.targetId).toBe(first);
    const d = await sys.deployments.getDeployment(created.deploymentId);
    expect(d.mcpEnabled).toBe(true);
    expect(d.mcpConsents).toHaveLength(1);
    const c = d.mcpConsents![0]!;
    expect(c.endpointId).toBe('notes');
    expect(c.targetId).toMatch(/^[a-z2-7]{10,12}$/);
    expect(c.snapshot).toMatchObject({ service: 'api', port: 3000, path: '/mcp/default/', authMode: 'bearer' });
    expect(d.grantHistory?.map((h) => [h.action, h.grant])).toContainEqual(['consented', 'mcp:notes']);
    // The participation is computed, not stored.
    expect(d.contracts?.mcp?.participation).toEqual([
      { endpointId: 'notes', state: 'consented' },
      { endpointId: 'broken', state: 'invalid', reason: 'service-missing' },
    ]);
  });

  test('no consent: the endpoints are only declared and nothing is enabled', async () => {
    const created = await sys.install('mcp-app');
    const d = await sys.deployments.getDeployment(created.deploymentId);
    expect(d.mcpEnabled).toBeUndefined();
    expect(d.mcpConsents).toBeUndefined();
    expect(d.contracts?.mcp?.participation.map((p) => [p.endpointId, p.state])).toEqual([
      ['notes', 'declared'],
      ['broken', 'invalid'],
    ]);
  });

  test('consent while the provider is off is recorded and reads denied: provider-disabled', async () => {
    sys.mcp.provider = false;
    const created = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const d = await sys.deployments.getDeployment(created.deploymentId);
    expect(d.mcpConsents).toHaveLength(1);
    expect(d.contracts?.mcp?.participation[0]).toEqual({
      endpointId: 'notes',
      state: 'denied',
      reason: 'provider-disabled',
    });
  });

  for (const [name, appId, ids, code] of [
    ['an undeclared id', 'mcp-app', ['nope'], 'GRANT_NOT_DECLARED'],
    ['an endpoint finalize resolved invalid', 'mcp-app', ['broken'], 'MCP_ENDPOINT_INVALID'],
    ['a block the app did not accept', 'mcp-no-accepts', ['notes'], 'GRANT_NOT_DECLARED'],
    ['an app with no MCP block', 'plain-app', ['notes'], 'GRANT_NOT_DECLARED'],
  ] as const) {
    test(`refuses ${name} before anything is staged`, async () => {
      const draftId = await sys.finalized(appId);
      const before = await readdir(join(sys.dataRoot, 'deployments')).catch(() => [] as string[]);
      expect(await codeOf(sys.deployments.createFromDraft({ draftId, name: appId, mcpConsents: [...ids] }))).toBe(code);
      expect(await readdir(join(sys.dataRoot, 'deployments')).catch(() => [] as string[])).toEqual(before);
      expect((await sys.deployments.listDeployments({})).items).toHaveLength(0);
    });
  }

  test('legacy isolation refuses with MCP_LEGACY_ISOLATION and stages nothing', async () => {
    await sys.cleanup();
    sys = await makeMcpSystem({ isolation: 'legacy', provider: true });
    const draftId = await sys.finalized('mcp-app');
    expect(await codeOf(sys.deployments.createFromDraft({ draftId, name: 'x', mcpConsents: ['notes'] }))).toBe(
      'MCP_LEGACY_ISOLATION',
    );
    expect((await sys.deployments.listDeployments({})).items).toHaveLength(0);
    // Declaring without consenting stays possible under legacy.
    const ok = await sys.install('mcp-app');
    const d = await sys.deployments.getDeployment(ok.deploymentId);
    expect(d.contracts?.mcp?.participation[0]?.state).toBe('declared');
  });
});

describe('consent on a running deployment', () => {
  beforeEach(async () => {
    sys = await makeMcpSystem({ provider: true });
  });

  const jobCount = async (id: string) =>
    (await sys.jobs.listJobs?.({ deploymentId: id } as never).catch(() => undefined))?.length;

  test('addGrants consents, enables MCP and queues no restart', async () => {
    const created = await sys.install('mcp-app');
    const before = await jobCount(created.deploymentId);
    const res = await sys.deployments.addGrants(created.deploymentId, { mcpConsents: ['notes'] }, 'admin-key');
    expect(res.jobId).toBeUndefined();
    // No job is not "not running": the change applies live (#780).
    expect((await sys.deployments.getDeployment(created.deploymentId)).status).toBe('running');
    expect(res.outcome).toBe('applied');
    await sys.deployments.settleMcpReconciles();
    const d = await sys.deployments.getDeployment(created.deploymentId);
    expect(d.mcpEnabled).toBe(true);
    expect(d.mcpConsents?.map((c) => c.endpointId)).toEqual(['notes']);
    expect(d.grantHistory?.at(-1)).toMatchObject({ action: 'consented', grant: 'mcp:notes', principal: 'admin-key' });
    expect(await jobCount(created.deploymentId)).toBe(before);
  });

  test('consenting on a stopped deployment queues nothing and says it applies at the next start (#780)', async () => {
    const created = await sys.install('mcp-app');
    const stop = await sys.deployments.executeAction(created.deploymentId, { action: 'stop' });
    await waitForJob(sys.jobs, stop.jobId!);
    expect((await sys.deployments.getDeployment(created.deploymentId)).status).toBe('stopped');
    const res = await sys.deployments.addGrants(created.deploymentId, { mcpConsents: ['notes'] });
    expect(res).toEqual({ deploymentId: created.deploymentId, outcome: 'next-start' });
  });

  test('consenting twice is a no-op and keeps the target id', async () => {
    const created = await sys.install('mcp-app');
    await sys.deployments.addGrants(created.deploymentId, { mcpConsents: ['notes'] });
    const first = (await sys.deployments.getDeployment(created.deploymentId)).mcpConsents![0]!.targetId;
    const again = await sys.deployments.addGrants(created.deploymentId, { mcpConsents: ['notes'] });
    expect(again).toEqual({ deploymentId: created.deploymentId, outcome: 'unchanged' });
    const d = await sys.deployments.getDeployment(created.deploymentId);
    expect(d.mcpConsents).toHaveLength(1);
    expect(d.mcpConsents![0]!.targetId).toBe(first);
    expect(d.grantHistory?.filter((h) => h.grant === 'mcp:notes')).toHaveLength(1);
  });

  test('refusals persist nothing', async () => {
    const created = await sys.install('mcp-app');
    const before = JSON.stringify((await sys.deployments.getDeployment(created.deploymentId)).grantHistory ?? []);
    expect(await codeOf(sys.deployments.addGrants(created.deploymentId, { mcpConsents: ['nope'] }))).toBe(
      'GRANT_NOT_DECLARED',
    );
    expect(await codeOf(sys.deployments.addGrants(created.deploymentId, { mcpConsents: ['broken'] }))).toBe(
      'MCP_ENDPOINT_INVALID',
    );
    const d = await sys.deployments.getDeployment(created.deploymentId);
    expect(d.mcpEnabled).toBeUndefined();
    expect(JSON.stringify(d.grantHistory ?? [])).toBe(before);
  });

  test('revoking mcp:<id> removes one consent and records revoked', async () => {
    const created = await sys.install('mcp-two', { mcpConsents: ['notes', 'tools'] });
    const res = await sys.deployments.revokeGrant(created.deploymentId, 'mcp:notes', 'admin-key');
    expect(res.jobId).toBeUndefined();
    expect(res.outcome).toBe('applied');
    const d = await sys.deployments.getDeployment(created.deploymentId);
    expect(d.mcpConsents?.map((c) => c.endpointId)).toEqual(['tools']);
    expect(d.mcpEnabled).toBe(true);
    expect(d.grantHistory?.at(-1)).toMatchObject({ action: 'revoked', grant: 'mcp:notes' });
    expect(await codeOf(sys.deployments.revokeGrant(created.deploymentId, 'mcp:notes'))).toBe('GRANT_NOT_HELD');
  });

  test('revoking mcp:* disables MCP: one revoked entry for it and one per consent', async () => {
    const created = await sys.install('mcp-two', { mcpConsents: ['notes', 'tools'] });
    await sys.deployments.revokeGrant(created.deploymentId, 'mcp:*');
    const d = await sys.deployments.getDeployment(created.deploymentId);
    expect(d.mcpEnabled).toBeUndefined();
    expect(d.mcpConsents).toBeUndefined();
    const revoked = d.grantHistory!.filter((h) => h.action === 'revoked').map((h) => h.grant);
    expect(revoked.sort()).toEqual(['mcp:*', 'mcp:notes', 'mcp:tools']);
    expect(await codeOf(sys.deployments.revokeGrant(created.deploymentId, 'mcp:*'))).toBe('GRANT_NOT_HELD');
    expect(d.contracts?.mcp?.participation.map((p) => p.state)).toEqual(['declared', 'declared']);
  });

  test('disableMcp is the mcp:* revoke, with the principal recorded', async () => {
    const created = await sys.install('mcp-two', { mcpConsents: ['notes'] });
    await sys.deployments.disableMcp(created.deploymentId, 'admin-key');
    const d = await sys.deployments.getDeployment(created.deploymentId);
    expect(d.mcpEnabled).toBeUndefined();
    expect(d.mcpConsents).toBeUndefined();
    expect(d.grantHistory!.filter((h) => h.action === 'revoked').map((h) => [h.grant, h.principal])).toEqual([
      ['mcp:*', 'admin-key'],
      ['mcp:notes', 'admin-key'],
    ]);
    expect(await codeOf(sys.deployments.disableMcp(created.deploymentId))).toBe('GRANT_NOT_HELD');
  });

  test('revoking an unheld mcp id is GRANT_NOT_HELD', async () => {
    const created = await sys.install('mcp-app');
    expect(await codeOf(sys.deployments.revokeGrant(created.deploymentId, 'mcp:notes'))).toBe('GRANT_NOT_HELD');
  });

  test('a consent change schedules one reconcile and the request does not wait for Docker', async () => {
    const created = await sys.install('mcp-app');
    let reconciles = 0;
    const original = sys.docker.networkEndpoints.bind(sys.docker);
    sys.docker.networkEndpoints = async (n: string) => {
      reconciles++;
      return original(n);
    };
    await sys.deployments.addGrants(created.deploymentId, { mcpConsents: ['notes'] });
    // The handler returned before any Docker read happened.
    expect(reconciles).toBe(0);
    await sys.deployments.settleMcpReconciles();
    expect(reconciles).toBeGreaterThan(0);
  });
});

// Keep the import used: the harness waits on jobs elsewhere.
void waitForJob;
