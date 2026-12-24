/**
 * Spec 014 US3 (#540): restores never destroy the original before the new
 * data has durably landed — including across filesystems.
 *
 * Every fault is injected through the `FsOps` seam: a failing rename, a
 * failing or short copy, a failing verification, and `EXDEV` (the
 * cross-filesystem case) — so the cases run anywhere, deterministically.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { chmod, lstat, mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  emptyPath,
  landDirInto,
  moveDirDurable,
  realFsOps,
  restoreTarGzInto,
  tarGzipDir,
  verifyTreeCopy,
  type FsOps,
} from '../../services/core/snapshot-fs';

function errno(code: string): NodeJS.ErrnoException {
  const e = new Error(`${code}: simulated`) as NodeJS.ErrnoException;
  e.code = code;
  return e;
}

/** realFsOps, with renames across `crossFsRoot`'s boundary failing EXDEV, and optional faults. */
function faultyOps(opts: {
  crossFsRoot?: string;
  failCp?: boolean;
  shortCp?: boolean;
  failVerify?: boolean;
  failRenameTo?: (to: string) => boolean;
  calls?: string[];
}): FsOps {
  return {
    ...realFsOps,
    rename: async (from, to) => {
      opts.calls?.push(`rename ${from} -> ${to}`);
      // `crossFsRoot` is its own filesystem: a rename across its boundary, either way, is EXDEV.
      if (opts.crossFsRoot && from.startsWith(opts.crossFsRoot) !== to.startsWith(opts.crossFsRoot))
        throw errno('EXDEV');
      if (opts.failRenameTo?.(to)) throw errno('EIO');
      return realFsOps.rename(from, to);
    },
    cp: async (from, to) => {
      opts.calls?.push(`cp ${from} -> ${to}`);
      if (opts.failCp) {
        await mkdir(to, { recursive: true });
        await writeFile(join(to, 'half'), 'x');
        throw errno('ENOSPC');
      }
      await realFsOps.cp(from, to);
      if (opts.shortCp) await rm(join(to, 'b.txt'));
    },
    verify: async (a, b) => {
      opts.calls?.push(`verify ${b}`);
      if (opts.failVerify) throw new Error('verification failed (simulated)');
      return realFsOps.verify(a, b);
    },
    flush: async (dir) => {
      opts.calls?.push(`flush ${dir}`);
    },
    rm: async (path, o) => {
      opts.calls?.push(`rm ${path}`);
      return realFsOps.rm(path, o);
    },
  };
}

async function tree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(d: string, prefix: string) {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(join(d, e.name), rel);
      else out[rel] = await readFile(join(d, e.name), 'utf8');
    }
  }
  await walk(dir, '');
  return out;
}

describe('US3: durable, non-destructive landing', () => {
  let root: string;
  let src: string;
  let dest: string;
  let staging: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hola-landing-'));
    src = join(root, 'delivered', 'wiki');
    dest = join(root, 'apps', 'wiki');
    staging = join(root, 'apps', '.hola', 'restore-tmp');
    await mkdir(join(src, 'sub'), { recursive: true });
    await writeFile(join(src, 'a.txt'), 'NEW-A');
    await writeFile(join(src, 'b.txt'), 'NEW-B');
    await writeFile(join(src, 'sub', 'c.txt'), 'NEW-C');
    await mkdir(join(dest, 'db'), { recursive: true });
    await writeFile(join(dest, 'db', 'data'), 'ORIGINAL');
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('a failing rename into place leaves the original destination intact and the source present', async () => {
    let failed = false; // one-shot: only the landing rename fails, not the put-back
    const ops = faultyOps({
      failRenameTo: (to) => {
        if (to !== dest || failed) return false;
        failed = true;
        return true;
      },
    });
    await expect(landDirInto(src, dest, staging, ops)).rejects.toThrow('EIO');
    expect(await tree(dest)).toEqual({ 'db/data': 'ORIGINAL' });
    expect(await tree(src)).toEqual({ 'a.txt': 'NEW-A', 'b.txt': 'NEW-B', 'sub/c.txt': 'NEW-C' });
  });

  it('cross-filesystem: a failing copy leaves the destination intact, the source present, and no partial tree', async () => {
    const ops = faultyOps({ crossFsRoot: join(root, 'delivered'), failCp: true });
    await expect(landDirInto(src, dest, staging, ops)).rejects.toThrow('ENOSPC');
    expect(await tree(dest)).toEqual({ 'db/data': 'ORIGINAL' });
    expect(Object.keys(await tree(src))).toHaveLength(3);
    expect((await readdir(join(root, 'apps'))).filter((n) => n.includes('partial'))).toEqual([]);
  });

  it('cross-filesystem: a short copy is caught by verification before anything is replaced', async () => {
    const ops = faultyOps({ crossFsRoot: join(root, 'delivered'), shortCp: true });
    await expect(landDirInto(src, dest, staging, ops)).rejects.toThrow(/incomplete|differs/);
    expect(await tree(dest)).toEqual({ 'db/data': 'ORIGINAL' });
    expect(Object.keys(await tree(src))).toHaveLength(3);
  });

  it('cross-filesystem: a failing verification leaves the destination intact', async () => {
    const ops = faultyOps({ crossFsRoot: join(root, 'delivered'), failVerify: true });
    await expect(landDirInto(src, dest, staging, ops)).rejects.toThrow('verification failed');
    expect(await tree(dest)).toEqual({ 'db/data': 'ORIGINAL' });
    expect(Object.keys(await tree(src))).toHaveLength(3);
  });

  it('cross-filesystem success: copy, verify, flush and rename all precede removing the source', async () => {
    const calls: string[] = [];
    const ops = faultyOps({ crossFsRoot: join(root, 'delivered'), calls });
    const result = await landDirInto(src, dest, staging, ops);
    expect(result.copied).toBe(true);
    expect(await tree(dest)).toEqual({ 'a.txt': 'NEW-A', 'b.txt': 'NEW-B', 'sub/c.txt': 'NEW-C' });
    const idx = (prefix: string) => calls.findIndex((c) => c.startsWith(prefix));
    const rmSrc = calls.indexOf(`rm ${src}`);
    expect(rmSrc).toBeGreaterThan(idx('verify'));
    expect(rmSrc).toBeGreaterThan(idx('flush'));
    expect(rmSrc).toBeGreaterThan(
      calls.findIndex((c) => c.startsWith('rename') && c.endsWith(`-> ${dest}`) && c.includes('partial')),
    );
    await expect(stat(src)).rejects.toThrow();
    // The superseded original was discarded only after landing.
    expect(await readdir(staging)).toEqual([]);
  });

  it('lands into a destination that does not exist yet', async () => {
    await rm(dest, { recursive: true });
    expect(await landDirInto(src, dest, staging)).toEqual({ copied: false });
    expect(Object.keys(await tree(dest))).toHaveLength(3);
  });

  it('moveDirDurable never leaves a partial tree at the target on failure', async () => {
    const target = join(root, 'apps', 'fresh');
    const ops = faultyOps({ crossFsRoot: join(root, 'delivered'), failCp: true });
    await expect(moveDirDurable(src, target, ops)).rejects.toThrow();
    await expect(stat(target)).rejects.toThrow();
  });

  it('verifyTreeCopy detects a truncated file', async () => {
    const copy = join(root, 'copy');
    await realFsOps.cp(src, copy);
    await writeFile(join(copy, 'a.txt'), 'NEW');
    await expect(verifyTreeCopy(src, copy)).rejects.toThrow(/differs at a\.txt/);
  });
});

describe('US3: restoreTarGzInto faults and snapshot permissions', () => {
  let root: string;
  let dest: string;
  let staging: string;
  let archive: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hola-restore-faults-'));
    dest = join(root, 'apps', 'wiki');
    staging = join(root, 'staging');
    await mkdir(join(dest, 'db'), { recursive: true });
    await writeFile(join(dest, 'db', 'data'), 'ORIGINAL');
    const content = join(root, 'content');
    await mkdir(content, { recursive: true });
    await writeFile(join(content, 'restored.txt'), 'FROM-SNAPSHOT');
    archive = join(root, 'data.tar.gz');
    await tarGzipDir(content, archive);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('a corrupt archive leaves the destination untouched', async () => {
    const bad = join(root, 'bad.tar.gz');
    await writeFile(bad, 'not a tarball');
    await expect(restoreTarGzInto(bad, dest, staging)).rejects.toThrow();
    expect(await tree(dest)).toEqual({ 'db/data': 'ORIGINAL' });
  });

  it('a failing cross-filesystem landing leaves the destination untouched', async () => {
    const ops = faultyOps({ crossFsRoot: staging, failCp: true });
    await expect(restoreTarGzInto(archive, dest, staging, ops)).rejects.toThrow('ENOSPC');
    expect(await tree(dest)).toEqual({ 'db/data': 'ORIGINAL' });
  });

  it('a successful cross-filesystem restore lands verified data', async () => {
    const ops = faultyOps({ crossFsRoot: staging });
    await restoreTarGzInto(archive, dest, staging, ops);
    expect(await tree(dest)).toEqual({ 'restored.txt': 'FROM-SNAPSHOT' });
  });

  it('a put-back that fails too still removes the staged tree, and says where the original is', async () => {
    // Both renames onto `dest` fail: the landing, then the put-back.
    const ops = faultyOps({ failRenameTo: (to) => to === dest });
    const err = await restoreTarGzInto(archive, dest, staging, ops).then(
      () => {
        throw new Error('expected the restore to fail');
      },
      (e: unknown) => e as Error,
    );
    expect(err.message).toMatch(/could not be moved back and is preserved at /);
    const preserved = /preserved at (\S+?):/.exec(err.message)?.[1];
    expect(preserved).toBeTruthy();
    expect(await tree(preserved!)).toEqual({ 'db/data': 'ORIGINAL' });
    // #655: the extracted copy is gone; only the preserved original remains in staging.
    expect((await readdir(staging)).filter((n) => n.includes('.incoming-'))).toEqual([]);
  });

  it('snapshot archives are created 0600 (they hold the app data root, secrets included)', async () => {
    expect((await stat(archive)).mode & 0o777).toBe(0o600);
  });

  it('tar itself creates the archive 0600 (the umask), before the chmod fix-up runs (#655)', async () => {
    // At a permissive process umask a tar run without the private umask
    // writes 0644; the later chmod would hide that, so observe the mode it sees.
    const previousUmask = process.umask(0o022);
    try {
      const content = join(root, 'content');
      const out = join(root, 'mode-probe.tar.gz');
      let modeBeforeChmod: number | undefined;
      await tarGzipDir(content, out, {
        chmod: async (path, mode) => {
          modeBeforeChmod = (await stat(path)).mode & 0o777;
          await chmod(path, mode);
        },
      });
      expect(modeBeforeChmod).toBe(0o600);
      expect((await stat(out)).mode & 0o777).toBe(0o600);
    } finally {
      process.umask(previousUmask);
    }
  });
});

describe('emptyPath (#705)', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hola-empty-path-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('empties a directory but keeps it, with its mode', async () => {
    const dir = join(root, 'cache');
    await mkdir(join(dir, 'deep', 'er'), { recursive: true });
    await writeFile(join(dir, 'deep', 'er', 'f'), 'x');
    await writeFile(join(dir, '.hidden'), 'x');
    await chmod(dir, 0o750);
    await emptyPath(dir);
    expect(await readdir(dir)).toEqual([]);
    expect((await stat(dir)).mode & 0o777).toBe(0o750);
  });

  it('removes a file, and a symlink without following it', async () => {
    await writeFile(join(root, 'file'), 'x');
    await mkdir(join(root, 'target'));
    await writeFile(join(root, 'target', 'keep'), 'kept');
    await symlink(join(root, 'target'), join(root, 'link'));
    await emptyPath(join(root, 'file'));
    await emptyPath(join(root, 'link'));
    await expect(lstat(join(root, 'file'))).rejects.toThrow();
    await expect(lstat(join(root, 'link'))).rejects.toThrow();
    expect(await readFile(join(root, 'target', 'keep'), 'utf8')).toBe('kept');
  });

  it('a symlink inside an emptied directory is removed, its target kept', async () => {
    await mkdir(join(root, 'cache'));
    await mkdir(join(root, 'target'));
    await writeFile(join(root, 'target', 'keep'), 'kept');
    await symlink(join(root, 'target'), join(root, 'cache', 'link'));
    await emptyPath(join(root, 'cache'));
    expect(await readdir(join(root, 'cache'))).toEqual([]);
    expect(await readFile(join(root, 'target', 'keep'), 'utf8')).toBe('kept');
  });

  it('a missing path is already empty', async () => {
    await emptyPath(join(root, 'nope'));
    expect(await readdir(root)).toEqual([]);
  });
});
