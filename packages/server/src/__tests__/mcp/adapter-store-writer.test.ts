/**
 * `McpAdapterStoreWriter` (spec 002 foundation, contracts/adapter-store.md
 * § Writer protocol): one write at a time, a monotonic `revision`, bars kept
 * across `setAccess`, and a failed write that changes nothing.
 */
import { describe, test, expect } from 'bun:test';

import type { Logger } from '../../lib/logger';
import { parseAdapterStore, serializeAdapterStore } from '../../services/core/mcp/adapter-codec';
import { MockMcpFileStore } from '../../services/core/mcp/files';
import { MockMcpAdapterStoreWriter, RealMcpAdapterStoreWriter } from '../../services/core/mcp/adapter-store-writer';
import { MCP_ADAPTER_GROUP_GID, mcpPaths, type McpAdapterStoreV1, type McpStoreToken } from '../../services/core/mcp/types';

const PATHS = mcpPaths('/data');
const SOURCE = { epoch: '0'.repeat(32), revision: 1 };
const H = `sha256:${'c'.repeat(64)}` as const;

const token = (id: string, profile = 'dev'): McpStoreToken => ({ id, verifier: H, profile, expiresAt: '2026-12-31T00:00:00Z', revoked: false });
const access = (profiles: string[], tokens: McpStoreToken[] = [], revision = 1) => ({ tokens, subjects: [], profiles, source: { ...SOURCE, revision } });

function make() {
  const files = new MockMcpFileStore();
  const writer = new RealMcpAdapterStoreWriter(files, PATHS);
  const onDisk = () => parseAdapterStore(files.files.get(PATHS.adapterStore)!.content);
  return { files, writer, onDisk };
}

describe('RealMcpAdapterStoreWriter', () => {
  test('load(): undefined when absent or unreadable; the document when present; seeds revision', async () => {
    const { files, writer } = make();
    expect(await writer.load()).toBeUndefined();

    files.files.set(PATHS.adapterStore, { content: '{broken', gid: MCP_ADAPTER_GROUP_GID, mode: 0o440 });
    expect(await new RealMcpAdapterStoreWriter(files, PATHS).load()).toBeUndefined();

    const existing: McpAdapterStoreV1 = { version: 1, revision: 41, source: SOURCE, tokens: [token('aaaaaaaaaaaa')], subjects: [], profiles: ['dev'], barred: [] };
    files.files.set(PATHS.adapterStore, { content: serializeAdapterStore(existing), gid: MCP_ADAPTER_GROUP_GID, mode: 0o440 });
    const w2 = new RealMcpAdapterStoreWriter(files, PATHS);
    expect(await w2.load()).toEqual(existing);
    await w2.setAccess(access(['dev']));
    expect(w2.current().revision).toBe(42);
  });

  test('revision is monotonic across a restart (a second writer seeded by load())', async () => {
    const { files, writer } = make();
    await writer.setAccess(access(['dev']));
    await writer.setAccess(access(['dev', 'ops']));
    expect(writer.current().revision).toBe(2);
    const restarted = new RealMcpAdapterStoreWriter(files, PATHS);
    await restarted.load();
    await restarted.setAccess(access(['dev']));
    expect(restarted.current().revision).toBe(3);
  });

  test('writes through writeGroupFile as 0440 with the adapter group, into the adapter directory', async () => {
    const { files, writer } = make();
    await writer.setAccess(access(['dev']));
    expect(files.files.get(PATHS.adapterStore)).toMatchObject({ gid: MCP_ADAPTER_GROUP_GID, mode: 0o440 });
    expect(files.dirs.get(PATHS.adapterDir)).toEqual({ gid: MCP_ADAPTER_GROUP_GID, mode: 0o2750 });
  });

  test('setAccess replaces tokens, subjects, profiles and source, and keeps the bars', async () => {
    const { writer, onDisk } = make();
    await writer.setAccess(access(['dev', 'ops'], [token('aaaaaaaaaaaa')]));
    await writer.raiseBarrier(['ops'], 5);
    await writer.setAccess(access(['dev', 'ops'], [token('bbbbbbbbbbbb')], 9));
    const doc = onDisk();
    expect(doc.tokens.map((t) => t.id)).toEqual(['bbbbbbbbbbbb']);
    expect(doc.source).toEqual({ ...SOURCE, revision: 9 });
    expect(doc.barred.map((b) => [b.profile, b.generation])).toEqual([['ops', 5]]);
  });

  test('raiseBarrier resolves only after the rename; one entry per profile, the later generation wins', async () => {
    const { files, writer, onDisk } = make();
    await writer.setAccess(access(['dev', 'ops']));
    const before = files.renames.length;
    await writer.raiseBarrier(['dev'], 3);
    expect(files.renames.length).toBe(before + 1);
    expect(onDisk().barred.map((b) => [b.profile, b.generation])).toEqual([['dev', 3]]);
    await writer.raiseBarrier(['dev', 'ops'], 4);
    expect(onDisk().barred.map((b) => [b.profile, b.generation])).toEqual([['dev', 4], ['ops', 4]]);
    expect(onDisk().barred.every((b) => /^\d{4}-\d\d-\d\dT/.test(b.since))).toBe(true);
  });

  test('raiseBarrier does not lower a bar held for a later generation', async () => {
    const { writer, onDisk } = make();
    await writer.setAccess(access(['dev']));
    await writer.raiseBarrier(['dev'], 9);
    await writer.raiseBarrier(['dev'], 4);
    expect(onDisk().barred.map((b) => b.generation)).toEqual([9]);
  });

  test('lowerBarrier(g) removes bars <= g only', async () => {
    const { writer, onDisk } = make();
    await writer.setAccess(access(['a', 'b', 'c']));
    await writer.raiseBarrier(['a'], 2);
    await writer.raiseBarrier(['b'], 3);
    await writer.raiseBarrier(['c'], 4);
    await writer.lowerBarrier(3);
    expect(onDisk().barred.map((b) => b.profile)).toEqual(['c']);
    await writer.lowerBarrier(10);
    expect(onDisk().barred).toEqual([]);
  });

  test('barAll(g) bars every profile, and every profile a later setAccess introduces, until g is lowered', async () => {
    const { writer, onDisk } = make();
    await writer.setAccess(access(['dev', 'ops']));
    await writer.barAll(7);
    expect(onDisk().barred.map((b) => [b.profile, b.generation])).toEqual([['dev', 7], ['ops', 7]]);
    await writer.setAccess(access(['dev', 'ops', 'new']));
    expect(onDisk().barred.map((b) => [b.profile, b.generation])).toEqual([['dev', 7], ['new', 7], ['ops', 7]]);
    await writer.lowerBarrier(7);
    expect(onDisk().barred).toEqual([]);
    await writer.setAccess(access(['dev', 'ops', 'new', 'later']));
    expect(onDisk().barred).toEqual([]);
  });

  test('barAll with no profiles yet is remembered for the first setAccess', async () => {
    const { writer, onDisk } = make();
    await writer.barAll(2);
    expect(onDisk().barred).toEqual([]);
    await writer.setAccess(access(['dev']));
    expect(onDisk().barred.map((b) => [b.profile, b.generation])).toEqual([['dev', 2]]);
  });

  test('a lowerBarrier below the barAll generation leaves barAll in force', async () => {
    const { writer, onDisk } = make();
    await writer.setAccess(access(['dev']));
    await writer.barAll(7);
    await writer.lowerBarrier(6);
    await writer.setAccess(access(['dev', 'x']));
    expect(onDisk().barred.map((b) => b.profile)).toEqual(['dev', 'x']);
  });

  test('serializes concurrent callers: one write at a time, each seeing the previous state', async () => {
    const { files, writer, onDisk } = make();
    let inFlight = 0;
    let peak = 0;
    const original = files.writeGroupFile.bind(files);
    files.writeGroupFile = async (...args: Parameters<typeof original>) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      try {
        return await original(...args);
      } finally {
        inFlight--;
      }
    };
    await Promise.all([
      writer.setAccess(access(['a'])),
      writer.raiseBarrier(['a'], 1),
      writer.setAccess(access(['a', 'b'])),
      writer.raiseBarrier(['b'], 2),
      writer.lowerBarrier(1),
    ]);
    expect(peak).toBe(1);
    expect(writer.current().revision).toBe(5);
    expect(onDisk().revision).toBe(5);
    expect(onDisk().barred.map((b) => b.profile)).toEqual(['b']);
  });

  test('a failed write throws and leaves the in-memory state (and the barAll memory) unchanged', async () => {
    const { files, writer, onDisk } = make();
    await writer.setAccess(access(['dev'], [token('aaaaaaaaaaaa')]));
    const before = JSON.stringify(writer.current());
    files.failWrites = () => true;
    await expect(writer.raiseBarrier(['dev'], 3)).rejects.toThrow();
    await expect(writer.setAccess(access(['dev', 'x']))).rejects.toThrow();
    await expect(writer.barAll(9)).rejects.toThrow();
    await expect(writer.lowerBarrier(1)).rejects.toThrow();
    expect(JSON.stringify(writer.current())).toBe(before);
    files.failWrites = undefined;
    await writer.setAccess(access(['dev', 'x']));
    // The failed barAll(9) must not have left a standing bar behind.
    expect(onDisk().barred).toEqual([]);
    expect(writer.current().revision).toBe(2);
  });

  test('current() returns a copy: mutating it does not change the writer', async () => {
    const { writer } = make();
    await writer.setAccess(access(['dev']));
    writer.current().profiles.push('hacked');
    expect(writer.current().profiles).toEqual(['dev']);
  });

  test('a verifier never appears in a log line', async () => {
    const lines: string[] = [];
    const record = (...a: unknown[]) => void lines.push(JSON.stringify(a));
    const logger: Logger = { debug: record, info: record, warn: record, error: record, child: () => logger };
    const files = new MockMcpFileStore();
    const writer = new RealMcpAdapterStoreWriter(files, PATHS, logger);
    await writer.setAccess(access(['dev'], [token('aaaaaaaaaaaa')]));
    await writer.raiseBarrier(['dev'], 2);
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).not.toContain('c'.repeat(64));
    expect(lines.join('\n')).toContain('revision');
    expect(lines.join('\n')).toContain('dev');
  });
});

describe('MockMcpAdapterStoreWriter', () => {
  test('implements the same protocol in memory and records its calls', async () => {
    const writer = new MockMcpAdapterStoreWriter();
    expect(await writer.load()).toBeUndefined();
    await writer.barAll(1);
    await writer.setAccess(access(['dev']));
    expect(writer.current().barred.map((b) => b.profile)).toEqual(['dev']);
    await writer.raiseBarrier(['dev'], 2);
    await writer.lowerBarrier(1);
    expect(writer.current().barred.map((b) => b.generation)).toEqual([2]);
    expect(writer.calls.map((c) => c.method)).toEqual(['load', 'barAll', 'setAccess', 'raiseBarrier', 'lowerBarrier']);
    expect(writer.current().revision).toBe(4);
  });

  test('can be seeded and made to fail', async () => {
    const seeded: McpAdapterStoreV1 = { version: 1, revision: 5, source: SOURCE, tokens: [], subjects: [], profiles: ['dev'], barred: [] };
    const writer = new MockMcpAdapterStoreWriter(seeded);
    expect(await writer.load()).toEqual(seeded);
    writer.failNext = new Error('disk full');
    await expect(writer.raiseBarrier(['dev'], 1)).rejects.toThrow('disk full');
    expect(writer.current().barred).toEqual([]);
    await writer.raiseBarrier(['dev'], 1);
    expect(writer.current().revision).toBe(6);
  });
});
