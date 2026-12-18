/**
 * `McpFileStore` (spec 002 foundation): the one primitive every MCP file is
 * written through. Real runs on a temp dir with the test process's own gid —
 * the root-only `chown` to 64990/64991 is proven in the Docker-gated suites.
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm, stat, readFile, readdir, writeFile, chmod, mkdir } from 'node:fs/promises';
import * as fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MockMcpFileStore, RealMcpFileStore, type McpFsOps } from '../../services/core/mcp/files';

const GID = process.getgid?.() ?? 0;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mcp-files-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Real fs, recording the order of calls and failing the ones named. */
function recordingOps(failOn: string[] = []) {
  const log: string[] = [];
  const maybeFail = (name: string) => {
    if (failOn.includes(name)) throw new Error(`injected ${name} failure`);
  };
  const ops: McpFsOps = {
    ...fsp,
    chmodSpecial: (path: string, mode: number) =>
      new Promise<void>((resolve, reject) => {
        execFile('chmod', [mode.toString(8), path], (e) => (e ? reject(e) : resolve()));
      }),
    open: (async (path: string, flags: string, mode?: number) => {
      const real = await fsp.open(path, flags, mode);
      log.push(`open`);
      return new Proxy(real, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (typeof value !== 'function') return value;
          return async (...args: unknown[]) => {
            if (prop === 'chown') log.push(`fchown:${String(args[1])}`);
            else if (prop === 'chmod') log.push(`fchmod:${(args[0] as number).toString(8)}`);
            else if (prop === 'sync') log.push('fsync');
            if (prop === 'chown' || prop === 'chmod' || prop === 'sync' || prop === 'writeFile') maybeFail(String(prop));
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      });
    }) as unknown as McpFsOps['open'],
    rename: (async (a: string, b: string) => {
      log.push('rename');
      maybeFail('rename');
      return fsp.rename(a, b);
    }) as McpFsOps['rename'],
  };
  return { ops, log };
}

describe('RealMcpFileStore.writeGroupFile', () => {
  test('applies gid and mode to the temp file BEFORE the rename, fsyncs, and lands the bytes', async () => {
    const { ops, log } = recordingOps();
    const store = new RealMcpFileStore(ops);
    const path = join(dir, 'a.token');
    await store.writeGroupFile(path, 'secret-value', GID, 0o440);
    expect(log).toEqual(['open', `fchown:${GID}`, 'fchmod:440', 'fsync', 'rename']);
    expect(await readFile(path, 'utf8')).toBe('secret-value');
    const st = await stat(path);
    expect(st.mode & 0o7777).toBe(0o440);
    expect(st.gid).toBe(GID);
    expect(await readdir(dir)).toEqual(['a.token']);
  });

  test('accepts bytes as well as text', async () => {
    const store = new RealMcpFileStore();
    const path = join(dir, 'b.bin');
    await store.writeGroupFile(path, new Uint8Array([1, 2, 3]), GID);
    expect([...(await readFile(path))]).toEqual([1, 2, 3]);
    expect((await stat(path)).mode & 0o7777).toBe(0o440);
  });

  test('re-asserts the mode on an existing, wrongly moded file', async () => {
    const path = join(dir, 'c.json');
    await writeFile(path, 'old');
    await chmod(path, 0o666);
    await new RealMcpFileStore().writeGroupFile(path, 'new', GID, 0o440);
    expect(await readFile(path, 'utf8')).toBe('new');
    expect((await stat(path)).mode & 0o7777).toBe(0o440);
  });

  for (const failing of ['writeFile', 'chown', 'chmod', 'sync', 'rename']) {
    test(`leaves no temp behind and keeps the old file when ${failing} fails`, async () => {
      const path = join(dir, 'd.json');
      await new RealMcpFileStore().writeGroupFile(path, 'old', GID, 0o440);
      const { ops } = recordingOps([failing]);
      await expect(new RealMcpFileStore(ops).writeGroupFile(path, 'new', GID, 0o440)).rejects.toThrow(`injected ${failing}`);
      expect(await readdir(dir)).toEqual(['d.json']);
      expect(await readFile(path, 'utf8')).toBe('old');
    });
  }

  test('a failed first write leaves nothing at all', async () => {
    const { ops } = recordingOps(['rename']);
    await expect(new RealMcpFileStore(ops).writeGroupFile(join(dir, 'e.json'), 'x', GID)).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  test('the temp lives in the destination directory (a rename never crosses a filesystem)', async () => {
    const seen: string[] = [];
    const { ops } = recordingOps();
    const store = new RealMcpFileStore({
      ...ops,
      rename: (async (from: string, to: string) => {
        seen.push(from);
        return fsp.rename(from, to);
      }) as McpFsOps['rename'],
    });
    await store.writeGroupFile(join(dir, 'f.json'), 'x', GID);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.startsWith(dir)).toBe(true);
    expect(seen[0]).not.toBe(join(dir, 'f.json'));
  });
});

describe('RealMcpFileStore other operations', () => {
  test('ensureGroupDir creates the directory with the group and 2750', async () => {
    const target = join(dir, 'x', 'secrets');
    await new RealMcpFileStore().ensureGroupDir(target, GID, 0o2750);
    const st = await stat(target);
    expect(st.isDirectory()).toBe(true);
    expect(st.mode & 0o7777).toBe(0o2750);
    expect(st.gid).toBe(GID);
  });

  test('ensureGroupDir re-asserts the mode on an existing directory', async () => {
    const target = join(dir, 'y');
    await mkdir(target, { mode: 0o777 });
    await chmod(target, 0o777);
    await new RealMcpFileStore().ensureGroupDir(target, GID);
    expect((await stat(target)).mode & 0o7777).toBe(0o2750);
  });

  test('writePrivateFile is 0600, atomic, and creates missing parents', async () => {
    const path = join(dir, 'config', 'mcp', 'access.json');
    const store = new RealMcpFileStore();
    await store.writePrivateFile(path, '{}');
    expect((await stat(path)).mode & 0o7777).toBe(0o600);
    await store.writePrivateFile(path, '{"a":1}');
    expect(await readFile(path, 'utf8')).toBe('{"a":1}');
    expect(await readdir(join(dir, 'config', 'mcp'))).toEqual(['access.json']);
  });

  test('writePrivateFile leaves no temp behind when the rename fails', async () => {
    const { ops } = recordingOps(['rename']);
    await mkdir(join(dir, 'p'));
    await expect(new RealMcpFileStore(ops).writePrivateFile(join(dir, 'p', 'f'), 'x')).rejects.toThrow();
    expect(await readdir(join(dir, 'p'))).toEqual([]);
  });

  test('read: text, undefined when absent, a throw for anything else', async () => {
    const store = new RealMcpFileStore();
    await writeFile(join(dir, 'r'), 'hello');
    expect(await store.read(join(dir, 'r'))).toBe('hello');
    expect(await store.read(join(dir, 'missing'))).toBeUndefined();
    await expect(store.read(dir)).rejects.toThrow();
  });

  test('remove is idempotent; list is sorted, ignores nothing, and is empty for a missing directory', async () => {
    const store = new RealMcpFileStore();
    await writeFile(join(dir, 'b.token'), '1');
    await writeFile(join(dir, 'a.token'), '2');
    expect(await store.list(dir)).toEqual(['a.token', 'b.token']);
    await store.remove(join(dir, 'a.token'));
    await store.remove(join(dir, 'a.token'));
    expect(await store.list(dir)).toEqual(['b.token']);
    expect(await store.list(join(dir, 'nope'))).toEqual([]);
  });
});

describe('MockMcpFileStore', () => {
  test('records owner and mode on the temp and the order of renames, and keeps contents in memory', async () => {
    const store = new MockMcpFileStore();
    await store.ensureGroupDir('/m/secrets', 64990);
    await store.writeGroupFile('/m/secrets/a.token', 'one', 64990, 0o440);
    await store.writePrivateFile('/m/state/x.json', 'two');
    await store.writeGroupFile('/m/secrets/b.token', new TextEncoder().encode('three'), 64990);
    expect(store.renames).toEqual(['/m/secrets/a.token', '/m/state/x.json', '/m/secrets/b.token']);
    expect(store.files.get('/m/secrets/a.token')).toEqual({ content: 'one', gid: 64990, mode: 0o440 });
    expect(store.files.get('/m/state/x.json')).toEqual({ content: 'two', gid: undefined, mode: 0o600 });
    expect(store.dirs.get('/m/secrets')).toEqual({ gid: 64990, mode: 0o2750 });
    expect(await store.read('/m/secrets/b.token')).toBe('three');
    expect(await store.read('/m/none')).toBeUndefined();
    expect(await store.list('/m/secrets')).toEqual(['a.token', 'b.token']);
    await store.remove('/m/secrets/a.token');
    expect(await store.list('/m/secrets')).toEqual(['b.token']);
  });

  test('an injected failure throws and leaves the previous content', async () => {
    const store = new MockMcpFileStore();
    await store.writeGroupFile('/m/f', 'old', 1);
    store.failWrites = (path) => path === '/m/f';
    await expect(store.writeGroupFile('/m/f', 'new', 1)).rejects.toThrow();
    expect(await store.read('/m/f')).toBe('old');
    expect(store.renames).toEqual(['/m/f']);
  });
});
