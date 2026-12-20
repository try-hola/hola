/**
 * Target ids through the lifecycle with the ledger (spec 002, slice 03, D03-8, #737 item 3):
 * a changed service gets a new id (so a grant naming the old one goes stale), an endpoint a
 * release dropped retires its id, a deleted deployment retires every id it held, and an
 * unreadable ledger refuses a new consent.
 */
import { describe, test, expect, afterEach } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { MockMcpFileStore } from '../../services/core/mcp/files';
import { createMockMcpRuntime } from '../../services/core/mcp/runtime';
import { McpTargetLedger } from '../../services/core/mcp/target-ledger';
import { makeMcpSystem, waitForJob, type McpSystem } from './mcp-fixture';

const LEDGER = '/data/config/mcp/target-ledger.json';
let sys: McpSystem;
afterEach(async () => {
  await sys?.cleanup();
});

async function withLedger(files = new MockMcpFileStore()) {
  const runtime = createMockMcpRuntime({ files });
  runtime.targetLedger = await McpTargetLedger.load(files, LEDGER);
  sys = await makeMcpSystem({ provider: true, runtime });
  return { runtime, files, ledger: runtime.targetLedger };
}
const doc = (files: MockMcpFileStore) => JSON.parse(files.files.get(LEDGER)!.content);
const detail = (id: string) => sys.deployments.getDeployment(id);
async function upgrade(id: string, version: string, request: Record<string, unknown> = {}) {
  const res = (await sys.promote(id, 'mcp-app', version, request)) as { jobId?: string };
  await waitForJob(sys.jobs, res.jobId);
  await sys.deployments.settleMcpReconciles();
}

describe('target ids with the ledger', () => {
  test('a first consent records its id in the ledger', async () => {
    const { files, ledger } = await withLedger();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const targetId = (await detail(id)).mcpConsents![0]!.targetId;
    await ledger.settled();
    expect(doc(files).current[targetId]).toMatchObject({
      deploymentId: id,
      endpointId: 'notes',
      service: 'api',
      state: 'consented',
    });
  });

  test('an unchanged endpoint keeps its id across an upgrade', async () => {
    const { ledger } = await withLedger();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const first = (await detail(id)).mcpConsents![0]!.targetId;
    await upgrade(id, '4.0.0');
    expect((await detail(id)).mcpConsents![0]!.targetId).toBe(first);
    expect(ledger.retired().has(first)).toBe(false);
  });

  test('a changed path is asked again under the same id (the endpoint is still declared)', async () => {
    const { ledger } = await withLedger();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const first = (await detail(id)).mcpConsents![0]!.targetId;
    await upgrade(id, '2.0.0');
    expect((await detail(id)).mcpConsents).toBeUndefined();
    expect(ledger.retired().has(first)).toBe(false);
    await sys.deployments.addGrants(id, { mcpConsents: ['notes'] });
    expect((await detail(id)).mcpConsents![0]!.targetId).toBe(first);
  });

  test('a changed service re-mints: the old id is retired and never comes back', async () => {
    const { ledger, files } = await withLedger();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const first = (await detail(id)).mcpConsents![0]!.targetId;
    await upgrade(id, '6.0.0');
    await sys.deployments.addGrants(id, { mcpConsents: ['notes'] });
    const second = (await detail(id)).mcpConsents![0]!.targetId;
    expect(second).not.toBe(first);
    expect(ledger.retired().has(first)).toBe(true);
    await ledger.settled();
    expect(doc(files).retired[first].reason).toBe('service-changed');
    // Back to the first service: neither earlier id is reissued.
    await upgrade(id, '1.0.0');
    await sys.deployments.addGrants(id, { mcpConsents: ['notes'] });
    const third = (await detail(id)).mcpConsents![0]!.targetId;
    expect(new Set([first, second, third]).size).toBe(3);
  });

  test('an endpoint the release dropped is retired for good', async () => {
    const { ledger, files } = await withLedger();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const first = (await detail(id)).mcpConsents![0]!.targetId;
    await upgrade(id, '3.0.0');
    await ledger.settled();
    expect(doc(files).retired[first].reason).toBe('endpoint-dropped');
  });

  test('deleting a deployment retires every id it held', async () => {
    const { ledger, files } = await withLedger();
    const { deploymentId: id } = await sys.install('mcp-two', { mcpConsents: ['notes', 'tools'] });
    const ids = (await detail(id)).mcpConsents!.map((c) => c.targetId);
    await sys.deployments.deleteDeployment(id, { force: true });
    await ledger.settled();
    for (const t of ids) expect(doc(files).retired[t].reason).toBe('deployment-deleted');
    expect(Object.keys(doc(files).current)).toEqual([]);
  });

  test('ids already on deployments (slice 02) are adopted, not re-derived', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-two', { mcpConsents: ['notes'] });
    const legacy = (await detail(id)).mcpConsents![0]!.targetId;
    await sys.cleanup();
    // A different system, but the point is the seeding rule: a held consent is seeded as-is.
    const files = new MockMcpFileStore();
    const ledger = await McpTargetLedger.load(files, LEDGER);
    ledger.seed([{ targetId: legacy, deploymentId: id, endpointId: 'notes', service: 'api' }]);
    expect(ledger.mint(id, 'notes', 'api', [])).toBe(legacy);
  });

  test('a ledger that cannot be read refuses a new consent with MCP_TARGET_LEDGER_UNAVAILABLE and records nothing', async () => {
    const files = new MockMcpFileStore();
    files.files.set(LEDGER, { content: '{broken', gid: undefined, mode: 0o600 });
    await withLedger(files);
    let code: string | undefined;
    try {
      await sys.install('mcp-app', { mcpConsents: ['notes'] });
    } catch (e) {
      const err = e as { code?: string; details?: { code?: string } };
      code = err.details?.code ?? err.code;
    }
    expect(code).toBe('MCP_TARGET_LEDGER_UNAVAILABLE');
    expect(files.files.get(LEDGER)!.content).toBe('{broken');
  });

  test('a gateway pass that runs before the deployments are loaded retires no id and renders what is on disk', async () => {
    const { ledger, files } = await withLedger();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const first = (await detail(id)).mcpConsents![0]!.targetId;
    sys.serviceRunning(id);
    await ledger.settled();
    // A server that just started: the MCP runtime's first pass can reach the service before anything loaded it.
    const fresh = sys.unloaded();
    const d = await fresh.mcpDesiredTargets!();
    await ledger.settled();
    expect(ledger.retired().has(first)).toBe(false);
    expect(doc(files).current[first]).toMatchObject({ deploymentId: id, endpointId: 'notes', state: 'consented' });
    expect(d.deploymentIds).toContain(id);
    expect(d.targets.map((t) => t.targetId)).toEqual([first]);
    fresh.stopPlatformAttachments();
    await fresh.networkIsolationStarted();
  });

  // #746: only positive evidence of deletion retires an id; a deployment that is merely unreadable keeps its ids.
  async function freshPass(): Promise<void> {
    const fresh = sys.unloaded();
    await fresh.mcpDesiredTargets!();
    fresh.stopPlatformAttachments();
    await fresh.networkIsolationStarted();
  }

  test('a deployments directory that cannot be listed retires no id', async () => {
    const { ledger, files } = await withLedger();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const first = (await detail(id)).mcpConsents![0]!.targetId;
    await ledger.settled();
    const listDir = sys.storage.listDir.bind(sys.storage);
    sys.storage.listDir = async (path: string) => {
      if (path === 'deployments') throw new Error('EIO: i/o error');
      return listDir(path);
    };
    try {
      await freshPass();
    } finally {
      sys.storage.listDir = listDir;
    }
    await ledger.settled();
    expect(ledger.retired().has(first)).toBe(false);
    expect(doc(files).current[first]).toMatchObject({ deploymentId: id, endpointId: 'notes', state: 'consented' });
  });

  test('a deployment record that fails to rehydrate retires no id', async () => {
    const { ledger, files } = await withLedger();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const first = (await detail(id)).mcpConsents![0]!.targetId;
    await ledger.settled();
    const meta = join(sys.dataRoot, 'deployments', id, 'metadata.json');
    const original = await readFile(meta, 'utf8');
    await writeFile(meta, '{not json');
    try {
      await freshPass();
    } finally {
      await writeFile(meta, original);
    }
    await ledger.settled();
    expect(ledger.retired().has(first)).toBe(false);
    expect(doc(files).current[first]).toMatchObject({ deploymentId: id, endpointId: 'notes', state: 'consented' });
  });

  test('a delete that ran while the ledger was unavailable is retired on a later pass, once the directory is gone', async () => {
    const { ledger, files } = await withLedger();
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    const { deploymentId: kept } = await sys.install('mcp-two', { mcpConsents: ['notes'] });
    const first = (await detail(id)).mcpConsents![0]!.targetId;
    const other = (await detail(kept)).mcpConsents![0]!.targetId;
    await ledger.settled();
    const good = files.files.get(LEDGER)!.content;
    files.files.set(LEDGER, { content: '{broken', gid: undefined, mode: 0o600 });
    await ledger.reload();
    expect(ledger.available).toBe(false);
    await sys.deployments.deleteDeployment(id, { force: true });
    files.files.set(LEDGER, { content: good, gid: undefined, mode: 0o600 });
    await ledger.reload();
    expect(ledger.retired().has(first)).toBe(false);
    await sys.deployments.mcpDesiredTargets!();
    await ledger.settled();
    expect(doc(files).retired[first].reason).toBe('deployment-deleted');
    expect(ledger.retired().has(other)).toBe(false);
    expect(doc(files).current[other]).toMatchObject({ deploymentId: kept });
  });

  test('without a ledger the slice 02 behavior is unchanged', async () => {
    sys = await makeMcpSystem({ provider: true });
    const { deploymentId: id } = await sys.install('mcp-app', { mcpConsents: ['notes'] });
    expect((await detail(id)).mcpConsents![0]!.targetId).toMatch(/^[a-z2-7]{10,12}$/);
  });
});
