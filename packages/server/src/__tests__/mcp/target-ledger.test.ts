/**
 * The target-id ledger (spec 002, slice 03, D03-8, #737 item 3): `config/mcp/target-ledger.json`
 * records every id Hola has issued, so an id is never reissued after it was retired, a changed
 * service gets a new id and an unreadable ledger refuses new consents instead of guessing.
 */
import { describe, test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { mcpTargetId } from '../../services/core/mcp-identity';
import { MockMcpFileStore, RealMcpFileStore } from '../../services/core/mcp/files';
import { McpTargetLedger, McpTargetLedgerUnavailableError } from '../../services/core/mcp/target-ledger';

const PATH = '/data/config/mcp/target-ledger.json';
const NOW = () => new Date('2026-12-17T12:00:00.000Z');
const load = (files = new MockMcpFileStore()) => McpTargetLedger.load(files, PATH, NOW);
const doc = (files: MockMcpFileStore) =>
  JSON.parse(files.files.get(PATH)!.content) as {
    version: number;
    current: Record<string, { deploymentId: string; endpointId: string; service: string; state: string }>;
    retired: Record<string, { retiredAt: string; reason: string }>;
  };

describe('McpTargetLedger', () => {
  test('a first start with no file is available and empty; nothing is written until something changes', async () => {
    const files = new MockMcpFileStore();
    const ledger = await load(files);
    expect(ledger.available).toBe(true);
    expect(ledger.retired().size).toBe(0);
    expect(files.files.has(PATH)).toBe(false);
  });

  test('seeds from slice 02 consents on first start, and never overwrites an entry it already holds', async () => {
    const files = new MockMcpFileStore();
    const ledger = await load(files);
    ledger.seed([
      { targetId: 'aaaaaaaaaa', deploymentId: 'd1', endpointId: 'notes', service: 'api' },
      { targetId: 'bbbbbbbbbb', deploymentId: 'd2', endpointId: 'notes', service: 'api' },
    ]);
    await ledger.settled();
    expect(Object.keys(doc(files).current).sort()).toEqual(['aaaaaaaaaa', 'bbbbbbbbbb']);
    ledger.seed([{ targetId: 'aaaaaaaaaa', deploymentId: 'd1', endpointId: 'notes', service: 'OTHER' }]);
    expect(ledger.idOf('d1', 'notes')).toBe('aaaaaaaaaa');
    expect(doc(files).current.aaaaaaaaaa!.service).toBe('api');
  });

  test('mint derives the documented id, records it, and is idempotent for the same (pair, service)', async () => {
    const files = new MockMcpFileStore();
    const ledger = await load(files);
    const id = ledger.mint('d1', 'notes', 'api', []);
    expect(id).toBe(mcpTargetId('d1', 'notes', [], { service: 'api' }));
    expect(ledger.mint('d1', 'notes', 'api', [])).toBe(id);
    await ledger.settled();
    expect(doc(files).current[id]).toEqual({
      deploymentId: 'd1',
      endpointId: 'notes',
      service: 'api',
      state: 'consented',
    });
  });

  test('a changed service re-mints and retires the old id with reason service-changed', async () => {
    const files = new MockMcpFileStore();
    const ledger = await load(files);
    const old = ledger.mint('d1', 'notes', 'api', []);
    const next = ledger.mint('d1', 'notes', 'worker', []);
    expect(next).not.toBe(old);
    expect(ledger.retired().has(old)).toBe(true);
    expect(ledger.idOf('d1', 'notes')).toBe(next);
    await ledger.settled();
    expect(doc(files).retired[old]).toEqual({ retiredAt: '2026-12-17T12:00:00.000Z', reason: 'service-changed' });
    expect(Object.keys(doc(files).current)).toEqual([next]);
  });

  test('a retired id is never reissued: going back to the old service lands on the next candidate', async () => {
    const ledger = await load();
    const first = ledger.mint('d1', 'notes', 'api', []);
    const second = ledger.mint('d1', 'notes', 'worker', []);
    const third = ledger.mint('d1', 'notes', 'api', []);
    expect(new Set([first, second, third]).size).toBe(3);
    expect(ledger.retired().has(first)).toBe(true);
    expect(ledger.retired().has(second)).toBe(true);
  });

  test('a derivation that lands on a retired id takes the next candidate (the retired set is part of the input)', async () => {
    const ledger = await load();
    const derived = mcpTargetId('d1', 'notes', [], { service: 'api' });
    ledger.seed([{ targetId: derived, deploymentId: 'd1', endpointId: 'notes', service: 'api' }]);
    ledger.retireEndpoint('d1', 'notes', 'endpoint-dropped');
    const fresh = ledger.mint('d1', 'notes', 'api', []);
    expect(fresh).not.toBe(derived);
    expect(ledger.retired().has(derived)).toBe(true);
  });

  test('a held id of a different pair, including a reserved one, is not issued to this pair', async () => {
    const ledger = await load();
    const mine = mcpTargetId('d1', 'notes', [], { service: 'api' });
    ledger.seed([{ targetId: mine, deploymentId: 'other', endpointId: 'x', service: 'api' }]);
    const id = ledger.mint('d1', 'notes', 'api', []);
    expect(id).not.toBe(mine);
    expect(id.startsWith(mine)).toBe(true); // the 12-character form of the same digest
  });

  test('revoke reserves the id; re-consenting the same service restores it; a changed service retires it', async () => {
    const files = new MockMcpFileStore();
    const ledger = await load(files);
    const id = ledger.mint('d1', 'notes', 'api', []);
    ledger.reserve('d1', 'notes');
    await ledger.settled();
    expect(doc(files).current[id]!.state).toBe('reserved');
    expect(ledger.retired().has(id)).toBe(false);
    expect(ledger.mint('d1', 'notes', 'api', [])).toBe(id);
    await ledger.settled();
    expect(doc(files).current[id]!.state).toBe('consented');
    ledger.reserve('d1', 'notes');
    const other = ledger.mint('d1', 'notes', 'worker', []);
    expect(other).not.toBe(id);
    expect(ledger.retired().has(id)).toBe(true);
  });

  test('an endpoint dropped by a release is retired, and so is every endpoint of a deleted deployment', async () => {
    const files = new MockMcpFileStore();
    const ledger = await load(files);
    const a = ledger.mint('d1', 'a', 'api', []);
    const b = ledger.mint('d1', 'b', 'api', []);
    const c = ledger.mint('d2', 'a', 'api', []);
    ledger.retireEndpoint('d1', 'a', 'endpoint-dropped');
    ledger.retireDeployment('d1', 'deployment-deleted');
    await ledger.settled();
    expect(doc(files).retired[a]!.reason).toBe('endpoint-dropped');
    expect(doc(files).retired[b]!.reason).toBe('deployment-deleted');
    expect(Object.keys(doc(files).current)).toEqual([c]);
  });

  test('sync marks an entry reserved when no live consent backs it and retires one whose deployment is gone', async () => {
    const files = new MockMcpFileStore();
    const ledger = await load(files);
    const a = ledger.mint('d1', 'a', 'api', []);
    const b = ledger.mint('d2', 'a', 'api', []);
    const c = ledger.mint('d3', 'a', 'api', []);
    ledger.sync(
      [{ targetId: a, deploymentId: 'd1', endpointId: 'a', service: 'api' }],
      new Set(['d1', 'd2']),
      new Set(['d3']),
    );
    await ledger.settled();
    const d = doc(files);
    expect(d.current[a]!.state).toBe('consented');
    expect(d.current[b]!.state).toBe('reserved');
    expect(d.current[c]).toBeUndefined();
    expect(d.retired[c]!.reason).toBe('deployment-deleted');
  });

  test('sync leaves the entries of a deployment that is only absent (no evidence of deletion) exactly as they are (#746)', async () => {
    const files = new MockMcpFileStore();
    const ledger = await load(files);
    const a = ledger.mint('d1', 'a', 'api', []);
    const r = ledger.mint('d1', 'b', 'api', []);
    ledger.reserve('d1', 'b');
    await ledger.settled();
    const before = files.files.get(PATH)!.content;
    ledger.sync([], new Set(), new Set());
    await ledger.settled();
    expect(ledger.retired().size).toBe(0);
    expect(files.files.get(PATH)!.content).toBe(before);
    expect(doc(files).current[a]!.state).toBe('consented');
    expect(doc(files).current[r]!.state).toBe('reserved');
  });

  test('writes are 0600 private files, and survive a reload', async () => {
    const files = new MockMcpFileStore();
    const ledger = await load(files);
    const id = ledger.mint('d1', 'notes', 'api', []);
    ledger.retireEndpoint('d1', 'notes', 'endpoint-dropped');
    await ledger.settled();
    expect(files.files.get(PATH)!.mode).toBe(0o600);
    const again = await load(files);
    expect(again.retired().has(id)).toBe(true);
    expect(again.mint('d1', 'notes', 'api', [])).not.toBe(id);
  });

  test('the real file store writes it 0600 and atomically', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-ledger-'));
    try {
      const real = new RealMcpFileStore();
      const path = join(dir, 'config', 'mcp', 'target-ledger.json');
      const ledger = await McpTargetLedger.load(real, path, NOW);
      ledger.mint('d1', 'notes', 'api', []);
      await ledger.settled();
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(path, 'utf8')).version).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the document is canonical: sorted keys, so equal state is byte-identical', async () => {
    const a = new MockMcpFileStore();
    const b = new MockMcpFileStore();
    const la = await load(a);
    const lb = await load(b);
    la.mint('d1', 'x', 'api', []);
    la.mint('d2', 'y', 'api', []);
    lb.mint('d2', 'y', 'api', []);
    lb.mint('d1', 'x', 'api', []);
    await la.settled();
    await lb.settled();
    expect(a.files.get(PATH)!.content).toBe(b.files.get(PATH)!.content);
  });

  test('a ledger that cannot be read fails closed: unavailable, and a new consent is refused', async () => {
    class Unreadable extends MockMcpFileStore {
      override async read(): Promise<string | undefined> {
        throw new Error('EACCES: permission denied');
      }
    }
    const ledger = await McpTargetLedger.load(new Unreadable(), PATH, NOW);
    expect(ledger.available).toBe(false);
    expect(ledger.unavailableReason).toMatch(/EACCES/);
    expect(() => ledger.mint('d1', 'notes', 'api', [])).toThrow(McpTargetLedgerUnavailableError);
    try {
      ledger.mint('d1', 'notes', 'api', []);
    } catch (e) {
      expect((e as McpTargetLedgerUnavailableError).code).toBe('MCP_TARGET_LEDGER_UNAVAILABLE');
    }
  });

  test('a ledger that does not parse, has an unknown version or a malformed entry is unavailable, never reset to empty', async () => {
    for (const text of [
      '{not json',
      '{"version":2,"current":{},"retired":{}}',
      '{"version":1,"current":{"BAD":{"deploymentId":"d","endpointId":"e","service":"s","state":"consented"}},"retired":{}}',
      '{"version":1,"current":{"aaaaaaaaaa":{"deploymentId":"d","endpointId":"e","service":"s","state":"wat"}},"retired":{}}',
      '{"version":1,"current":{},"retired":{"aaaaaaaaaa":{"retiredAt":"x","reason":"nope"}}}',
      '{"version":1,"current":{},"retired":{},"extra":1}',
      '[]',
    ]) {
      const files = new MockMcpFileStore();
      files.files.set(PATH, { content: text, gid: undefined, mode: 0o600 });
      const ledger = await load(files);
      expect(ledger.available, text).toBe(false);
      expect(() => ledger.mint('d1', 'notes', 'api', [])).toThrow(McpTargetLedgerUnavailableError);
      // The file was not overwritten with an empty ledger.
      expect(files.files.get(PATH)!.content).toBe(text);
    }
  });

  test('reload recovers once the file becomes readable', async () => {
    const files = new MockMcpFileStore();
    files.files.set(PATH, { content: '{broken', gid: undefined, mode: 0o600 });
    const ledger = await load(files);
    expect(ledger.available).toBe(false);
    files.files.delete(PATH);
    await ledger.reload();
    expect(ledger.available).toBe(true);
  });

  test('a write failure makes the ledger unavailable (new consents refused) until a write lands again', async () => {
    const files = new MockMcpFileStore();
    const ledger = await load(files);
    ledger.mint('d1', 'a', 'api', []);
    await ledger.settled();
    files.failWrites = () => true;
    ledger.mint('d1', 'b', 'api', []);
    await ledger.settled();
    expect(ledger.available).toBe(false);
    expect(() => ledger.mint('d1', 'c', 'api', [])).toThrow(McpTargetLedgerUnavailableError);
    files.failWrites = undefined;
    await ledger.flush();
    expect(ledger.available).toBe(true);
    expect(doc(files).current).toBeDefined();
    expect(
      Object.values(doc(files).current)
        .map((e) => e.endpointId)
        .sort(),
    ).toEqual(['a', 'b']);
  });

  test('the ledger holds ids, names and states only: no secret, no address', async () => {
    const files = new MockMcpFileStore();
    const ledger = await load(files);
    ledger.mint('d1', 'notes', 'api', []);
    await ledger.settled();
    expect(files.files.get(PATH)!.content).not.toMatch(/token|secret|\d+\.\d+\.\d+\.\d+/i);
  });
});
