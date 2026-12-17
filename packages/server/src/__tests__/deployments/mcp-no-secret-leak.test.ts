/**
 * MCP consent never carries a secret value (spec 002, slice 02, FR-021 / T030): the bearer
 * secret an endpoint names is a reference (env name), and its value must appear in no
 * consent record, API payload, history entry or log line. The app's own env file and
 * manifest legitimately hold the value; those are the app's data, not MCP records.
 */
import { describe, test, expect, afterEach, spyOn } from 'bun:test';
import { readdir, readFile, stat } from 'fs/promises';
import { join } from 'path';

import { makeMcpSystem, MCP_SECRET_VALUE, type McpSystem } from './mcp-fixture';

let sys: McpSystem;
afterEach(async () => {
  await sys?.cleanup();
});

async function walk(dir: string, out: string[] = []): Promise<string[]> {
  for (const name of await readdir(dir)) {
    const p = join(dir, name);
    if ((await stat(p)).isDirectory()) await walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Every persisted file that is not the app's own env/manifest/draft content. */
async function platformRecords(): Promise<string[]> {
  const files = await walk(sys.dataRoot);
  return files.filter(
    (f) => !/\/runtime\/\.env$/.test(f) && !/\/manifest\.json$/.test(f) && !/\/drafts\/[^/]+\/draft\.json$/.test(f)
  );
}

describe('no secret value in any MCP record, payload or log', () => {
  test('create, promote, add, revoke and disable', async () => {
    const captured: string[] = [];
    const sinks = [spyOn(console, 'log'), spyOn(console, 'warn'), spyOn(console, 'error'), spyOn(console, 'info')].map((s) =>
      s.mockImplementation((...a: unknown[]) => {
        captured.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
      })
    );
    const payloads: unknown[] = [];
    try {
      sys = await makeMcpSystem({ provider: true });
      sys.platformUp();
      const created = await sys.install('mcp-app', { mcpConsents: ['notes'] });
      const id = created.deploymentId;
      sys.serviceRunning(id);
      payloads.push(created, await sys.deployments.getDeployment(id), await sys.deployments.getContracts());
      await sys.deployments.revokeGrant(id, 'mcp:notes');
      payloads.push(await sys.deployments.addGrants(id, { mcpConsents: ['notes'] }));
      await sys.deployments.settleMcpReconciles();
      payloads.push(await sys.promote(id, 'mcp-app', '1.1.0', { mcpConsents: ['notes'] }).catch((e) => ({ error: String(e) })));
      payloads.push(await sys.deployments.revokeGrant(id, 'mcp:*'));
      payloads.push(await sys.deployments.getDeployment(id), await sys.deployments.getContracts());
      await sys.deployments.settleMcpReconciles();
    } finally {
      for (const s of sinks) s.mockRestore();
    }

    expect(JSON.stringify(payloads)).not.toContain(MCP_SECRET_VALUE);
    expect(captured.join('\n')).not.toContain(MCP_SECRET_VALUE);
    const logged = [sys.logging.recentLogs({ kind: 'deployment', id: payloads[0] ? (payloads[0] as { deploymentId: string }).deploymentId : '' }, 1000)];
    expect(logged[0]!.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).not.toContain(MCP_SECRET_VALUE);
    for (const f of await platformRecords()) {
      const text = (await readFile(f)).toString('latin1');
      expect(text.includes(MCP_SECRET_VALUE) ? f : null).toBeNull();
    }
  });
});
