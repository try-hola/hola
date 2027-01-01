/**
 * `RealStorageService.writeFileInside`: a write into a directory an app's
 * containers can also write (an app data root) never follows a symbolic link
 * below that root. Real temp directories and real links.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync, statSync, lstatSync } from 'node:fs';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RealStorageService } from '../../services/core/storage';

describe('RealStorageService.writeFileInside', () => {
  let base: string;
  let root: string;
  let outside: string;
  let storage: RealStorageService;

  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'hola-write-inside-'));
    root = join(base, 'apps', 'dep_abc');
    outside = join(base, 'outside');
    await mkdir(root, { recursive: true });
    await mkdir(outside, { recursive: true });
    storage = new RealStorageService({ holaDir: join(base, 'hola') });
  });
  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('writes the file, creating missing directories, with the requested mode', async () => {
    await storage.writeFileInside(root, '.hola/instance.json', '{"a":1}', 0o644);
    const target = join(root, '.hola', 'instance.json');
    expect(readFileSync(target, 'utf8')).toBe('{"a":1}');
    expect(statSync(target).mode & 0o777).toBe(0o644);
    // No temp file left behind.
    expect(readdirSync(join(root, '.hola'))).toEqual(['instance.json']);
  });

  it('replaces an existing file and narrows its mode', async () => {
    await mkdir(join(root, '.hola'));
    await writeFile(join(root, '.hola', 'instance.json'), 'old', { mode: 0o666 });
    await storage.writeFileInside(root, '.hola/instance.json', 'new', 0o600);
    expect(readFileSync(join(root, '.hola', 'instance.json'), 'utf8')).toBe('new');
    expect(statSync(join(root, '.hola', 'instance.json')).mode & 0o777).toBe(0o600);
  });

  it('refuses when the `.hola` directory is a symbolic link, and writes nothing through it', async () => {
    await symlink(outside, join(root, '.hola'));
    await expect(storage.writeFileInside(root, '.hola/instance.json', '{}', 0o644)).rejects.toThrow(
      /is a symbolic link/,
    );
    expect(readdirSync(outside)).toEqual([]);
    expect(lstatSync(join(root, '.hola')).isSymbolicLink()).toBe(true);
  });

  it('refuses a link at any deeper directory component', async () => {
    await mkdir(join(root, 'config'));
    await symlink(outside, join(root, 'config', 'auth'));
    await expect(storage.writeFileInside(root, 'config/auth/oidc.json', '{}', 0o600)).rejects.toThrow(
      /is a symbolic link/,
    );
    expect(readdirSync(outside)).toEqual([]);
  });

  it('replaces a link at the file name instead of following it', async () => {
    await mkdir(join(root, '.hola'));
    const victim = join(outside, 'victim');
    await writeFile(victim, 'untouched', { mode: 0o640 });
    await symlink(victim, join(root, '.hola', 'instance.json'));

    await storage.writeFileInside(root, '.hola/instance.json', 'record', 0o644);

    expect(readFileSync(victim, 'utf8')).toBe('untouched');
    expect(statSync(victim).mode & 0o777).toBe(0o640);
    expect(lstatSync(join(root, '.hola', 'instance.json')).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(root, '.hola', 'instance.json'), 'utf8')).toBe('record');
  });

  it('refuses a directory component that is a regular file', async () => {
    await writeFile(join(root, '.hola'), 'not a dir');
    await expect(storage.writeFileInside(root, '.hola/instance.json', '{}')).rejects.toThrow(/is not a directory/);
  });

  it('allows the root itself to be a link (an app data root moved to another disk)', async () => {
    const disk = join(base, 'disk');
    await mkdir(disk);
    const linkedRoot = join(base, 'apps', 'dep_linked');
    await symlink(disk, linkedRoot);
    await storage.writeFileInside(linkedRoot, '.hola/instance.json', 'ok');
    expect(existsSync(join(disk, '.hola', 'instance.json'))).toBe(true);
  });

  it('refuses a path that climbs out of the root or is absolute', async () => {
    await expect(storage.writeFileInside(root, '../escape.json', 'x')).rejects.toThrow(/stay inside/);
    await expect(storage.writeFileInside(root, 'a/../../escape.json', 'x')).rejects.toThrow(/stay inside/);
    await expect(storage.writeFileInside(root, '/etc/escape.json', 'x')).rejects.toThrow(/stay inside/);
    await expect(storage.writeFileInside('relative/root', 'a.json', 'x')).rejects.toThrow(/stay inside/);
    expect(existsSync(join(base, 'apps', 'escape.json'))).toBe(false);
  });
});
