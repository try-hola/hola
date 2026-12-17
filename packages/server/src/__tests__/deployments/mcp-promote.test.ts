/** Upgrading a deployment that holds MCP consents (spec 002, slice 02, D02-3/D02-4). */
import { describe, test, expect, afterEach } from 'bun:test';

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

async function upgrade(id: string, version: string, request: Record<string, unknown> = {}) {
  const res = (await sys.promote(id, 'mcp-app', version, request)) as { jobId?: string };
  await waitForJob(sys.jobs, res.jobId);
  await sys.deployments.settleMcpReconciles();
  return res;
}
const detail = (id: string) => sys.deployments.getDeployment(id);
const states = async (id: string) => Object.fromEntries((await detail(id)).contracts!.mcp!.participation.map((p) => [p.endpointId, p.state]));

describe('promote with MCP consents', () => {
  test('an unchanged endpoint is carried with its target id; an added one is pending and never blocks the upgrade', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const before = (await detail(id)).mcpConsents![0]!;
    await upgrade(id, '4.0.0');
    const d = await detail(id);
    expect(d.mcpConsents).toHaveLength(1);
    expect(d.mcpConsents![0]).toMatchObject({ endpointId: 'notes', targetId: before.targetId });
    expect(d.mcpConsents![0]!.releaseId).not.toBe(before.releaseId);
    expect(await states(id)).toMatchObject({ notes: expect.any(String), tools: 'pending-consent' });
    expect(d.grantHistory?.some((h) => h.action === 'carried' && h.grant === 'mcp:notes')).toBe(true);
  });

  test('answering the added endpoint consents to it with its own target id', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    await upgrade(id, '4.0.0', { mcpConsents: ['tools'], principal: 'admin-key' });
    const d = await detail(id);
    expect(d.mcpConsents!.map((c) => c.endpointId).sort()).toEqual(['notes', 'tools']);
    const ids = d.mcpConsents!.map((c) => c.targetId);
    expect(new Set(ids).size).toBe(2);
    expect(d.grantHistory?.at(-1)).toMatchObject({ action: 'consented', grant: 'mcp:tools', principal: 'admin-key' });
  });

  test('a changed endpoint is a new grant: the old consent is dropped, the endpoint is pending, and re-consent keeps the target id', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const first = (await detail(id)).mcpConsents![0]!.targetId;
    await upgrade(id, '2.0.0');
    let d = await detail(id);
    expect(d.mcpConsents).toBeUndefined();
    expect(d.mcpEnabled).toBe(true);
    expect(await states(id)).toEqual({ notes: 'pending-consent' });
    expect(d.grantHistory?.some((h) => h.action === 'dropped' && h.grant === 'mcp:notes')).toBe(true);
    await sys.deployments.addGrants(id, { mcpConsents: ['notes'] });
    d = await detail(id);
    expect(d.mcpConsents![0]).toMatchObject({ endpointId: 'notes', snapshot: { path: '/v2/mcp/default/' } });
    expect(d.mcpConsents![0]!.targetId).toBe(first); // derived from the same pair
  });

  test('an endpoint the new release no longer declares loses its consent', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    await upgrade(id, '3.0.0');
    const d = await detail(id);
    expect(d.mcpConsents).toBeUndefined();
    expect(d.grantHistory?.some((h) => h.action === 'dropped' && h.grant === 'mcp:notes')).toBe(true);
    expect(await states(id)).toEqual({ other: 'pending-consent' });
  });

  test('a release that no longer accepts mcp@1 holds no consent and reports no endpoints', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    await upgrade(id, '5.0.0');
    const d = await detail(id);
    expect(d.mcpConsents).toBeUndefined();
    expect(d.contracts?.mcp).toBeUndefined();
  });

  test('without MCP enabled an upgrade adds nothing and asks nothing', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app');
    await upgrade(id, '4.0.0');
    const d = await detail(id);
    expect(d.mcpEnabled).toBeUndefined();
    expect(d.mcpConsents).toBeUndefined();
    expect(Object.values(await states(id))).toEqual(['declared', 'declared']);
  });

  test('answering on a deployment that has not enabled MCP enables it', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app');
    await upgrade(id, '4.0.0', { mcpConsents: ['notes'] });
    const d = await detail(id);
    expect(d.mcpEnabled).toBe(true);
    expect(d.mcpConsents!.map((c) => c.endpointId)).toEqual(['notes']);
  });

  test('an answer that names no added endpoint is refused before anything is staged', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const before = await detail(id);
    expect(await codeOf(sys.promote(id, 'mcp-app', '4.0.0', { mcpConsents: ['nope'] }))).toBe('GRANT_ANSWER_UNKNOWN');
    const after = await detail(id);
    expect(after.version).toBe(before.version);
    expect(after.mcpConsents).toEqual(before.mcpConsents);
  });

  test('an answer naming an endpoint the target declares but finalize judged invalid is MCP_ENDPOINT_INVALID, nothing staged', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const before = await detail(id);
    const releasesBefore = (await sys.deployments.getReleases(id)).length;
    expect(await codeOf(sys.promote(id, 'mcp-app', '1.1.0', { mcpConsents: ['broken'] }))).toBe('MCP_ENDPOINT_INVALID');
    const after = await detail(id);
    expect(after.version).toBe(before.version);
    expect((await sys.deployments.getReleases(id)).length).toBe(releasesBefore);
    expect(after.mcpConsents).toEqual(before.mcpConsents);
  });

  test('legacy isolation refuses an MCP answer on a promote', async () => {
    sys = await makeMcpSystem({ isolation: 'legacy' });
    const { deploymentId: id } = await sys.install('mcp-app');
    expect(await codeOf(sys.promote(id, 'mcp-app', '4.0.0', { mcpConsents: ['notes'] }))).toBe('MCP_LEGACY_ISOLATION');
    expect((await detail(id)).mcpEnabled).toBeUndefined();
  });
});
