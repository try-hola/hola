/**
 * Regression (slice 04, measured): Bun 1.3.14 treats `chown(uid -1, gid)` as "set the owner to
 * 4294967294" rather than "leave it", so every group-readable file the foundation wrote ended up
 * owned by a bogus uid. The file store passes the existing owner explicitly instead.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RealMcpFileStore } from '../../services/core/mcp/files';

let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

describe('RealMcpFileStore ownership', () => {
  test('a group file and a group directory keep the owner they were created with', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-mcp-owner-'));
    const store = new RealMcpFileStore();
    const gid = process.getgid?.() ?? 0;
    const sub = join(dir, 'adapter');
    await store.ensureGroupDir(sub, gid);
    await store.writeGroupFile(join(sub, 'store.json'), '{}', gid);
    const me = process.getuid?.() ?? 0;
    expect((await stat(sub)).uid).toBe(me);
    expect((await stat(join(sub, 'store.json'))).uid).toBe(me);
    expect((await stat(join(sub, 'store.json'))).gid).toBe(gid);
  });
});
