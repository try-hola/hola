/**
 * Restart reproducibility (spec 002, slice 03, T160, FR-017, D03-5): everything the gateway serves is
 * rebuilt from persistent sources (deployments, the ledger, profiles). Delete the derived state
 * and restart: the same document comes back, apart from its generation marker.
 */
import { describe, test, expect, beforeEach } from 'bun:test';

import { MockMcpFileStore } from '../../services/core/mcp/files';
import { McpTargetLedger } from '../../services/core/mcp/target-ledger';
import { T1, T2, World, target } from './gateway-world';

const CONFIG = '/data/runtime/mcp/gateway/config.yaml';
const STATE = '/data/config/mcp/gateway-state.json';
const LEDGER = '/data/config/mcp/target-ledger.json';

/** The document with the one thing that is allowed to differ replaced. */
const normalized = (text: string) => text.replace(/hola-mcp-g\d+/g, 'hola-mcp-gN').replace(/generation \d+/g, 'generation N');

let w: World;
beforeEach(() => {
  w = new World();
  w.targets = [target(T1), target(T2)];
  w.profiles = [
    { id: 'p1', grants: [{ targetId: T1, tools: { kind: 'all' } }, { targetId: T2, tools: { kind: 'tools', names: ['search'] } }] },
    { id: 'p2', grants: [{ targetId: T1, tools: { kind: 'all' } }] },
  ];
});

async function boot() {
  const gateway = w.build();
  await gateway.beginBoot();
  await gateway.start();
  await gateway.whenSettled();
  return gateway;
}

describe('delete the derived state and restart', () => {
  test('the same document comes back, apart from the generation marker', async () => {
    await boot();
    const first = w.config!.content;
    w.files.files.delete(CONFIG);
    w.files.files.delete(STATE);
    await boot();
    expect(w.config!.content).toBe(first); // nothing was left: generation 1 again, so the bytes are identical
  });

  test('with the derived state kept, a restart yields the same document under the next generation', async () => {
    await boot();
    const first = w.config!.content;
    const gateway = await boot();
    expect(gateway.status().appliedGeneration).toBe(2);
    expect(normalized(w.config!.content)).toBe(normalized(first));
    expect(w.config!.content).not.toBe(first);
  });

  test('a restart bars every profile at the next generation until it confirms, then lifts the bars', async () => {
    await boot();
    w.log.length = 0;
    await boot();
    expect(w.log[0]).toBe('barAll(2)');
    expect(w.log).toContain('lowerBarrier(2)');
  });

  test('the first apply after a restart is never skipped as "unchanged"', async () => {
    await boot();
    const runs = w.docker.ephemeralRuns.length;
    await boot();
    expect(w.docker.ephemeralRuns.length).toBe(runs + 1);
  });

  test('a crash between the rename and the confirmation restarts into beginBoot and confirms', async () => {
    // The old process wrote generation 5 and died before it could persist anything.
    w.files.files.set(CONFIG, { content: 'routes:\n- name: hola-mcp-g5\n', gid: 0, mode: 0o644 });
    w.files.files.set(STATE, { content: JSON.stringify({ version: 1, desiredGeneration: 4, appliedGeneration: 3, appliedHash: `sha256:${'0'.repeat(64)}` }), gid: undefined, mode: 0o600 });
    const gateway = await boot();
    // The numbering continues past what the file says, so a stale marker can never confirm a new document.
    expect(w.log[0]).toBe('barAll(6)');
    expect(gateway.status()).toMatchObject({ state: 'healthy', desiredGeneration: 6, appliedGeneration: 6 });
    expect(w.config!.content).toContain('hola-mcp-g6');
    expect(w.config!.content).not.toContain('hola-mcp-g5');
  });

  test('a stale marker does not confirm: the old generation in the file is not the new one', async () => {
    w.files.files.set(CONFIG, { content: 'routes:\n- name: hola-mcp-g1\n', gid: 0, mode: 0o644 });
    w.confirm = false;
    const gateway = w.build();
    w.onSleep = () => gateway.stop();
    await gateway.beginBoot();
    await gateway.start();
    await gateway.whenSettled();
    expect(gateway.status().appliedGeneration).toBe(0);
    expect(w.log.some((e) => e.startsWith('lowerBarrier'))).toBe(false);
  });
});

describe('the ledger is never derived from the gateway files', () => {
  test('ids planted in a leftover config.yaml appear in neither the render nor the ledger', async () => {
    w.files.files.set(CONFIG, { content: 'targets:\n- name: zzzzzzzzzz\nroutes:\n- name: hola-mcp-g2\n', gid: 0, mode: 0o644 });
    await boot();
    expect(w.config!.content).not.toContain('zzzzzzzzzz');
    expect(w.files.files.has(LEDGER)).toBe(false);
  });

  test('the ledger survives a gateway restart as it was, and deleting the gateway files does not touch it', async () => {
    const files = w.files;
    const ledger = await McpTargetLedger.load(files, LEDGER);
    const id = ledger.mint('d1', 'notes', 'api', []);
    await ledger.settled();
    await boot();
    files.files.delete(CONFIG);
    files.files.delete(STATE);
    await boot();
    const again = await McpTargetLedger.load(files, LEDGER);
    expect(again.idOf('d1', 'notes')).toBe(id);
  });

  test('the gateway source never reads a rendered document to learn a target id', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(join(import.meta.dir, '../../services/core/mcp/gateway.ts'), 'utf8');
    const reads = [...source.matchAll(/files\.read\(([^)]*)\)/g)].map((m) => m[1]);
    // Only the persisted generation and the generation marker of the previous document are read.
    expect(reads.sort()).toEqual(['this.rt.paths.gatewayConfig', 'this.rt.paths.gatewayState']);
  });
});
void MockMcpFileStore;
