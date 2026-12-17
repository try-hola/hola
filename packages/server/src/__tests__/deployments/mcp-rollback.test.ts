/** Rollback prunes MCP consents the target does not match and never adds one (spec 002, slice 02, D02-4). */
import { describe, test, expect, afterEach } from 'bun:test';

import { makeMcpSystem, waitForJob, type McpSystem } from './mcp-fixture';

let sys: McpSystem;
afterEach(async () => {
  await sys?.cleanup();
});

async function promoteTo(id: string, version: string, request: Record<string, unknown> = {}) {
  const res = (await sys.promote(id, 'mcp-app', version, request)) as { jobId?: string };
  await waitForJob(sys.jobs, res.jobId);
}
const detail = (id: string) => sys.deployments.getDeployment(id);

describe('rollback and MCP consent', () => {
  test('rolling back past an endpoint that did not exist drops its consent and keeps the rest with their target ids', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const notes = (await detail(id)).mcpConsents![0]!.targetId;
    await promoteTo(id, '4.0.0', { mcpConsents: ['tools'] });
    expect((await detail(id)).mcpConsents!.map((c) => c.endpointId).sort()).toEqual(['notes', 'tools']);

    const res = await sys.deployments.rollback(id, {});
    await waitForJob(sys.jobs, res.jobId);
    const d = await detail(id);
    expect(d.mcpConsents!.map((c) => [c.endpointId, c.targetId])).toEqual([['notes', notes]]);
    expect(d.grantHistory?.filter((h) => h.action === 'dropped' && h.grant === 'mcp:tools')).toHaveLength(1);
    expect(d.mcpEnabled).toBe(true);
  });

  test('a later promote back to the newer release does not revive a dropped consent', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    await promoteTo(id, '4.0.0', { mcpConsents: ['tools'] });
    await waitForJob(sys.jobs, (await sys.deployments.rollback(id, {})).jobId);
    await promoteTo(id, '4.0.0');
    const d = await detail(id);
    expect(d.mcpConsents!.map((c) => c.endpointId)).toEqual(['notes']);
    expect(d.contracts!.mcp!.participation.find((p) => p.endpointId === 'tools')?.state).toBe('pending-consent');
  });

  test('rollback never adds a consent the newer release had dropped', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    await promoteTo(id, '2.0.0'); // the path moved: the consent is dropped
    expect((await detail(id)).mcpConsents).toBeUndefined();
    await waitForJob(sys.jobs, (await sys.deployments.rollback(id, {})).jobId);
    const d = await detail(id);
    expect(d.mcpConsents).toBeUndefined();
    expect(d.contracts!.mcp!.participation.find((p) => p.endpointId === 'notes')?.state).toBe('pending-consent');
  });

  test('rolling back to a release that declares the endpoint with a different path drops the consent', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app');
    await promoteTo(id, '2.0.0', { mcpConsents: ['notes'] });
    expect((await detail(id)).mcpConsents![0]!.snapshot.path).toBe('/v2/mcp/default/');
    await waitForJob(sys.jobs, (await sys.deployments.rollback(id, {})).jobId);
    const d = await detail(id);
    expect(d.mcpConsents).toBeUndefined();
    expect(d.grantHistory?.some((h) => h.action === 'dropped' && h.grant === 'mcp:notes')).toBe(true);
  });

  test('rollback only enqueues its job: no Docker network read happens in the request', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    await promoteTo(id, '4.0.0', { mcpConsents: ['tools'] });
    const original = sys.docker.networkEndpoints.bind(sys.docker);
    let reads = 0;
    sys.docker.networkEndpoints = async (n: string) => {
      reads++;
      return original(n);
    };
    const res = await sys.deployments.rollback(id, {});
    expect(reads).toBe(0);
    await waitForJob(sys.jobs, res.jobId);
  });
});
