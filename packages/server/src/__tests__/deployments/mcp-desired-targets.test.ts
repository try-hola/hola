/**
 * `mcpDesiredTargets()` (spec 002, slice 03, D03-1, FR-054, FR-059, FR-060): the gateway's
 * input is built from deployments and Docker, read fresh each pass, and never carries a value.
 */
import { describe, test, expect, afterEach } from 'bun:test';

import { createMockMcpRuntime } from '../../services/core/mcp/runtime';
import type { McpUpstreamCredentialWriter } from '../../services/core/mcp/types';
import { projectNetworkName } from '../../services/core/compose-network';
import { MCP_SECRET_VALUE, makeMcpSystem, type McpSystem } from './mcp-fixture';

let sys: McpSystem;
afterEach(async () => {
  await sys?.cleanup();
});

/** A recording stand-in for slice 04's credential writer (test-only). */
class RecordingCredentials implements McpUpstreamCredentialWriter {
  prepared: { targetId: string; value: string | undefined }[] = [];
  verdict: { ok: true } | { ok: false; reason: 'credential-unavailable' } = { ok: true };
  async prepare(targetId: string, value: string | undefined) {
    this.prepared.push({ targetId, value });
    return value === undefined ? ({ ok: false, reason: 'credential-unavailable' } as const) : this.verdict;
  }
  async retain(): Promise<void> {}
}

async function system(opts: { credentials?: boolean } = { credentials: true }) {
  const runtime = createMockMcpRuntime();
  const credentials = new RecordingCredentials();
  if (opts.credentials !== false) runtime.credentials = credentials;
  sys = await makeMcpSystem({ provider: true, runtime });
  sys.platformUp();
  return { credentials, runtime };
}
const desired = (excluded?: Set<string>) => sys.deployments.mcpDesiredTargets!(excluded ? { excluded } : {});

describe('mcpDesiredTargets', () => {
  test('a consented, running, bearer endpoint is rendered with the address read now and its credential prepared', async () => {
    const { credentials } = await system();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    sys.serviceRunning(id);
    const d = await desired();
    expect(d.targets).toEqual([
      expect.objectContaining({ ip: '172.30.0.10', port: 3000, path: '/mcp/default/', auth: 'bearer', deploymentId: id, endpointId: 'notes' }),
    ]);
    expect(d.statuses).toEqual([expect.objectContaining({ state: 'active', deploymentId: id, endpointId: 'notes' })]);
    expect(credentials.prepared).toEqual([{ targetId: d.targets[0]!.targetId, value: MCP_SECRET_VALUE }]);
  });

  test('the value never appears in what is returned', async () => {
    await system();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    sys.serviceRunning(id);
    expect(JSON.stringify(await desired())).not.toContain(MCP_SECRET_VALUE);
  });

  test('a service that is not running is pending, not rendered', async () => {
    await system();
    await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const d = await desired();
    expect(d.targets).toEqual([]);
    expect(d.statuses).toEqual([expect.objectContaining({ state: 'pending', reason: 'not-running' })]);
  });

  test('a service with two running replicas is degraded multi-replica and not rendered (FR-054)', async () => {
    await system();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    sys.serviceRunning(id);
    sys.serviceRunning(id, 'api', { id: 'second', name: `hola-${id}-api-2`, ipv4Address: '172.30.0.11' });
    const d = await desired();
    expect(d.targets).toEqual([]);
    expect(d.statuses[0]).toMatchObject({ state: 'degraded', reason: 'multi-replica' });
  });

  test('the address is re-read every call (a recreated container is followed)', async () => {
    await system();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    sys.serviceRunning(id);
    expect((await desired()).targets[0]!.ip).toBe('172.30.0.10');
    sys.docker.existingNetworks.set(projectNetworkName(id, 'default'), []);
    sys.serviceRunning(id, 'api', { ipv4Address: '172.30.0.99' });
    expect((await desired()).targets[0]!.ip).toBe('172.30.0.99');
  });

  test('a bearer endpoint with no credential writer is degraded credential-unavailable', async () => {
    await system({ credentials: false });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    sys.serviceRunning(id);
    const d = await desired();
    expect(d.targets).toEqual([]);
    expect(d.statuses[0]).toMatchObject({ state: 'degraded', reason: 'credential-unavailable' });
  });

  test('a writer that cannot prepare the file is degraded credential-unavailable', async () => {
    const { credentials } = await system();
    credentials.verdict = { ok: false, reason: 'credential-unavailable' };
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    sys.serviceRunning(id);
    expect((await desired()).statuses[0]).toMatchObject({ state: 'degraded', reason: 'credential-unavailable' });
  });

  test('an auth-none endpoint needs no credential', async () => {
    const { credentials } = await system({ credentials: false });
    const { deploymentId: id } = await sys.install('mcp-two', { mcpConsents: ['tools'] });
    sys.serviceRunning(id);
    const d = await desired();
    expect(d.targets).toEqual([expect.objectContaining({ endpointId: 'tools', auth: 'none', path: '/tools/' })]);
    expect(credentials.prepared).toEqual([]);
  });

  test('a network with a foreign container is refused (FR-060): not rendered, degraded attachment-refused', async () => {
    await system();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    sys.serviceRunning(id);
    sys.serviceRunning(id, 'intruder', { project: 'someone-else', name: 'intruder-1', deploymentLabel: undefined });
    const d = await desired();
    expect(d.targets).toEqual([]);
    expect(d.statuses[0]).toMatchObject({ state: 'degraded', reason: 'attachment-refused' });
  });

  test('an excluded deployment is withdrawn (excluded) and never rendered or prepared', async () => {
    const { credentials } = await system();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    sys.serviceRunning(id);
    const d = await desired(new Set([id]));
    expect(d.targets).toEqual([]);
    expect(d.statuses[0]).toMatchObject({ state: 'withdrawn', reason: 'excluded' });
    expect(credentials.prepared).toEqual([]);
  });

  test('nothing consented, MCP off or the provider off: nothing desired', async () => {
    await system();
    const { deploymentId: id } = await sys.install('mcp-app');
    sys.serviceRunning(id);
    expect((await desired()).statuses).toEqual([]);
    const { deploymentId: id2 } = await sys.install('mcp-two', { mcpConsents: ['notes'] });
    sys.serviceRunning(id2);
    sys.mcp.provider = false;
    expect(await desired()).toMatchObject({ targets: [], statuses: [] });
  });

  test('a stopped deployment is pending not-running', async () => {
    await system();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    sys.serviceRunning(id);
    await sys.deployments.executeAction(id, { action: 'stop' });
    await sys.deployments.settleMcpReconciles();
    const d = await desired();
    expect(d.targets).toEqual([]);
    expect(d.statuses[0]).toMatchObject({ state: 'pending', reason: 'not-running' });
  });

  test('targets and statuses are sorted by id, so the same state yields the same list', async () => {
    await system();
    const { deploymentId: a } = await sys.install('mcp-two', { mcpConsents: ['notes', 'tools'] });
    sys.serviceRunning(a);
    const d = await desired();
    const ids = d.targets.map((t) => t.targetId);
    expect(ids).toEqual([...ids].sort());
    expect(d.statuses.map((s) => s.targetId)).toEqual(ids);
  });
});
