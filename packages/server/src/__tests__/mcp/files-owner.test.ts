/**
 * Regression (slice 04, measured; hola#748): Bun 1.3.14 treated `chown(uid -1, gid)` as "set the
 * owner to 4294967294" rather than "leave it", and its `fs.chmod` dropped setuid/setgid/sticky bits
 * (`chmod(dir, 0o2750)` left `0750`). The file store worked around both until the Bun 1.4.5 bump,
 * which fixed them, so the store now relies on the native calls. These tests pin the runtime
 * behavior the store depends on as well as the store's own result, so a runtime that regresses
 * fails here first.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, chown, mkdir, mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RealMcpFileStore } from '../../services/core/mcp/files';

let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

const me = process.getuid?.() ?? 0;
const gid = process.getgid?.() ?? 0;

async function owner(path: string): Promise<{ uid: number; gid: number }> {
  const st = await stat(path);
  return { uid: st.uid, gid: st.gid };
}

describe('runtime fs semantics the file store relies on', () => {
  test('chown and fchown with uid -1 leave the owner unchanged and set the group', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-mcp-owner-'));
    const path = join(dir, 'plain');
    await writeFile(path, 'x');
    await chown(path, -1, gid);
    expect(await owner(path)).toEqual({ uid: me, gid });

    const viaHandle = join(dir, 'handle');
    await writeFile(viaHandle, 'x');
    const handle = await open(viaHandle, 'r');
    try {
      await handle.chown(-1, gid);
    } finally {
      await handle.close();
    }
    expect(await owner(viaHandle)).toEqual({ uid: me, gid });
  });

  test('chmod keeps the setgid, setuid and sticky bits', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-mcp-mode-'));
    for (const mode of [0o2750, 0o4755, 0o1777]) {
      const sub = join(dir, mode.toString(8));
      await mkdir(sub);
      await chmod(sub, mode);
      expect(((await stat(sub)).mode & 0o7777).toString(8)).toBe(mode.toString(8));
    }
  });
});

describe('RealMcpFileStore ownership', () => {
  test('a group file and a group directory keep the owner they were created with', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-mcp-owner-'));
    const store = new RealMcpFileStore();
    const sub = join(dir, 'adapter');
    await store.ensureGroupDir(sub, gid);
    await store.writeGroupFile(join(sub, 'store.json'), '{}', gid);
    expect((await stat(sub)).uid).toBe(me);
    expect((await stat(sub)).mode & 0o7777).toBe(0o2750);
    expect(await owner(join(sub, 'store.json'))).toEqual({ uid: me, gid });
  });
});
