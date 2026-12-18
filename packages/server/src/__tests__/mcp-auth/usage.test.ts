/** `usage.json`: minute resolution, one rewrite per 60 s, temp + rename in the adapter's own directory, bounded by live tokens. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseAdapterUsage, serializeAdapterUsage } from '../../services/core/mcp/adapter-codec';
import { createUsageRecorder } from '../../mcp-auth/usage';

let dir: string;
let clock: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mcp-auth-usage-'));
  clock = Date.parse('2026-12-17T12:00:30Z');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = () => join(dir, 'usage.json');
const read = () => parseAdapterUsage(readFileSync(file(), 'utf8')).lastUsed;
const make = (over: Partial<Parameters<typeof createUsageRecorder>[0]> = {}) => createUsageRecorder({ dir, now: () => clock, ...over });

describe('usage recorder', () => {
  test('the first use is written at once, truncated to the minute, 0600', () => {
    const u = make();
    u.record('abcdefghijkl');
    expect(read()).toEqual({ abcdefghijkl: '2026-12-17T12:00:00Z' });
    expect((statSync(file()).mode & 0o777).toString(8)).toBe('600');
    u.stop();
  });

  test('at most one write per 60 s: uses inside the window are held and written once at its end', async () => {
    let writes = 0;
    const u = make({ write: (path, text) => (writes++, writeFileSync(path, text)) });
    u.record('abcdefghijkl');
    clock += 61_000 - 30_000; // 12:01:01 → a new minute
    u.record('abcdefghijkl');
    expect(writes).toBe(1); // a minute changed, but the 60 s window since the last write has not elapsed
    clock += 60_000;
    expect(u.flush()).toBe(true);
    expect(writes).toBe(2);
    expect(read().abcdefghijkl).toBe('2026-12-17T12:01:00Z');
    u.stop();
  });

  test('no write when no minute changed since the last one', () => {
    let writes = 0;
    const u = make({ write: (path, text) => (writes++, writeFileSync(path, text)) });
    u.record('abcdefghijkl');
    clock += 61_000;
    clock -= 61_000 - 5_000; // still the same minute (12:00:35)
    u.record('abcdefghijkl');
    expect(u.flush()).toBe(false);
    expect(writes).toBe(1);
    u.stop();
  });

  test('a trailing timer writes the last use of a burst without another request', async () => {
    let writes = 0;
    const u = make({ intervalMs: 40, write: (path, text) => (writes++, writeFileSync(path, text)), now: () => Date.now() });
    u.record('abcdefghijkl');
    u.record('bbcdefghijkl');
    expect(writes).toBe(1);
    await new Promise((r) => setTimeout(r, 120));
    expect(writes).toBe(2);
    expect(Object.keys(read()).sort()).toEqual(['abcdefghijkl', 'bbcdefghijkl']);
    u.stop();
  });

  test('the write is temp + rename in the same directory and leaves no temp file', () => {
    const u = make();
    u.record('abcdefghijkl');
    expect(readdirSync(dir)).toEqual(['usage.json']);
    u.stop();
  });

  test('ids the store no longer holds are dropped at write time (unknown ids are bounded away)', () => {
    let live = new Set(['abcdefghijkl', 'bbcdefghijkl']);
    const u = make({ known: () => live, intervalMs: 0 });
    u.record('abcdefghijkl');
    u.record('bbcdefghijkl');
    live = new Set(['bbcdefghijkl']);
    clock += 120_000;
    u.record('bbcdefghijkl');
    expect(Object.keys(read())).toEqual(['bbcdefghijkl']);
    u.stop();
  });

  test('a restart keeps what a previous run wrote until Hola folds it', () => {
    writeFileSync(file(), serializeAdapterUsage({ version: 1, lastUsed: { aacdefghijkl: '2026-12-17T11:00:00Z' } }));
    const u = make();
    u.record('bbcdefghijkl');
    expect(read()).toEqual({ aacdefghijkl: '2026-12-17T11:00:00Z', bbcdefghijkl: '2026-12-17T12:00:00Z' });
    u.stop();
  });

  test('a failing write is reported and never throws into the decision; it is retried later', () => {
    const errors: string[] = [];
    let fail = true;
    const u = make({
      intervalMs: 60_000,
      onError: (r) => errors.push(r),
      write: (path, text) => {
        if (fail) throw new Error('disk full');
        writeFileSync(path, text);
      },
    });
    expect(() => u.record('abcdefghijkl')).not.toThrow();
    expect(errors).toEqual(['usage-write-failed']);
    expect(existsSync(file())).toBe(false);
    fail = false;
    clock += 61_000;
    expect(u.flush()).toBe(true);
    expect(read().abcdefghijkl).toBeDefined();
    u.stop();
  });

  test('the file holds only token ids and minutes', () => {
    const u = make();
    u.record('abcdefghijkl');
    const raw = readFileSync(file(), 'utf8');
    expect(raw).toBe(serializeAdapterUsage({ version: 1, lastUsed: { abcdefghijkl: '2026-12-17T12:00:00Z' } }));
    u.stop();
  });
});
