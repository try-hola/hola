/**
 * The control-plane audit log (spec 002, slice 05, D05-11): a bounded ring of closed
 * `McpAuditEvent`s in `config/mcp/audit.jsonl`, 0600, rewritten through temp + rename.
 */
import { describe, expect, test } from 'bun:test';

import { MockMcpFileStore } from '../../services/core/mcp/files';
import { MCP_AUDIT_MAX_LINES, MockMcpAuditLog, RealMcpAuditLog } from '../../services/core/mcp/audit-log';
import { mcpPaths } from '../../services/core/mcp/types';

const paths = mcpPaths('/data');
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 19, 10, 0, 0) + tick++ * 1000);
const make = (files = new MockMcpFileStore()) => ({ files, log: new RealMcpAuditLog(files, paths, { now: clock }) });
const lines = (files: MockMcpFileStore) => files.files.get(paths.audit)!.content.trim().split('\n').map((l) => JSON.parse(l));

describe('append', () => {
  test('keeps the newest 2,000 lines, oldest dropped', async () => {
    const { log, files } = make();
    expect(MCP_AUDIT_MAX_LINES).toBe(2000);
    const seed = Array.from({ length: 1999 }, (_, i) => JSON.stringify({ at: `2026-01-01T00:00:00.${String(i).padStart(3, '0')}Z`, action: 'reconcile.request', generation: i }));
    await files.writePrivateFile(paths.audit, `${seed.join('\n')}\n`);
    await log.append({ action: 'profile.create', target: 'dev' });
    await log.append({ action: 'profile.delete', target: 'dev' });
    const all = lines(files);
    expect(all).toHaveLength(2000);
    expect(all[0].generation).toBe(1); // generation 0 fell off
    expect(all.at(-1).action).toBe('profile.delete');
  });

  test('only McpAuditEvent fields are written; an extra key from a caller is dropped', async () => {
    const { log, files } = make();
    await log.append({
      action: 'token.create',
      by: 'Administrator',
      target: 'abcdefghijkl',
      outcome: 'ok',
      generation: 3,
      counts: { targets: 1, tools: 2 },
      token: 'hola_mcp_abcdefghijkl_' + 'A'.repeat(43),
      verifier: 'sha256:' + 'a'.repeat(64),
      note: 'free text',
    } as never);
    const [event] = lines(files);
    expect(Object.keys(event).sort()).toEqual(['action', 'at', 'by', 'counts', 'generation', 'outcome', 'target']);
    expect(JSON.stringify(event)).not.toContain('hola_mcp_');
  });

  test('a free-text or secret-looking value in a closed field is dropped, not written', async () => {
    const { log, files } = make();
    await log.append({ action: 'tools.list', by: 'hola_mcp_abcdefghijkl_' + 'A'.repeat(43), target: 'has spaces and\nnewlines', reason: 'Some free text here.', outcome: 'ok' });
    const [event] = lines(files);
    expect(event.by).toBeUndefined();
    expect(event.target).toBeUndefined();
    expect(event.reason).toBeUndefined();
    expect(event.outcome).toBe('ok');
  });

  test('an unknown action is refused (nothing written)', async () => {
    const { log, files } = make();
    expect(await log.append({ action: 'made.up' } as never)).toBe(false);
    expect(files.files.has(paths.audit)).toBe(false);
  });

  test('concurrent appends are serialized: every event lands, in call order', async () => {
    const { log, files } = make();
    await Promise.all(Array.from({ length: 25 }, (_, i) => log.append({ action: 'reconcile.request', generation: i })));
    expect(lines(files).map((e) => e.generation)).toEqual(Array.from({ length: 25 }, (_, i) => i));
  });

  test('the file is 0600 and written through temp + rename', async () => {
    const { log, files } = make();
    await log.append({ action: 'provider.enable', by: 'a', outcome: 'ok' });
    expect(files.files.get(paths.audit)!.mode).toBe(0o600);
    expect(files.renames).toContain(paths.audit);
  });

  test('a failed write is reported (false), never thrown into the caller, and the log keeps its content', async () => {
    const { log, files } = make();
    await log.append({ action: 'provider.enable' });
    files.failWrites = () => true;
    expect(await log.append({ action: 'provider.disable' })).toBe(false);
    files.failWrites = undefined;
    expect(lines(files)).toHaveLength(1);
  });

  test('an unreadable file: the append is reported and the file is not overwritten', async () => {
    const { log, files } = make();
    await log.append({ action: 'provider.enable' });
    const before = files.files.get(paths.audit)!.content;
    files.read = async () => {
      throw new Error('EIO');
    };
    expect(await log.append({ action: 'provider.disable' })).toBe(false);
    expect(files.files.get(paths.audit)!.content).toBe(before);
  });
});

describe('page', () => {
  test('newest first with limit, and before as an exclusive cursor', async () => {
    const { log } = make();
    for (let i = 0; i < 5; i++) await log.append({ action: 'reconcile.request', generation: i });
    const first = await log.page({ limit: 2 });
    expect(first.events.map((e) => e.generation)).toEqual([4, 3]);
    expect(first.truncated).toBe(true);
    const next = await log.page({ before: first.events.at(-1)!.at, limit: 10 });
    expect(next.events.map((e) => e.generation)).toEqual([2, 1, 0]);
    expect(next.truncated).toBe(false);
  });

  test('an absent file is an empty page', async () => {
    const { log } = make();
    expect(await log.page({ limit: 10 })).toEqual({ events: [], truncated: false });
  });

  test('an unreadable file is MCP_AUDIT_UNAVAILABLE (503) on read', async () => {
    const { log, files } = make();
    await log.append({ action: 'provider.enable' });
    files.read = async () => {
      throw new Error('EIO');
    };
    await expect(log.page({ limit: 10 })).rejects.toMatchObject({ code: 'MCP_AUDIT_UNAVAILABLE', status: 503 });
  });

  test('lines that do not parse or carry another shape are skipped, not returned', async () => {
    const { log, files } = make();
    await files.writePrivateFile(paths.audit, `garbage\n${JSON.stringify({ at: '2026-12-19T10:00:00.000Z', action: 'provider.enable', secret: 'x' })}\n{"at":1}\n`);
    const page = await log.page({ limit: 10 });
    expect(page.events).toEqual([{ at: '2026-12-19T10:00:00.000Z', action: 'provider.enable' }]);
  });
});

describe('the mock', () => {
  test('records events in memory with the same closed-field rule', async () => {
    const mock = new MockMcpAuditLog();
    await mock.append({ action: 'token.revoke', target: 'abcdefghijkl', extra: 1 } as never);
    expect(mock.events).toHaveLength(1);
    expect(mock.events[0]).not.toHaveProperty('extra');
    expect((await mock.page({ limit: 5 })).events).toHaveLength(1);
  });
});
