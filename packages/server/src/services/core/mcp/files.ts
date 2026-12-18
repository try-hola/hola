/**
 * The MCP file primitive (spec 002 foundation, contracts/gateway-config.md §
 * Secret file layout). Every file Hola writes for the gateway, the auth
 * adapter or its own MCP state goes through `McpFileStore`:
 *
 *   temp in the SAME directory → fchown/fchmod on the open temp → fsync → rename
 *
 * so a reader (the gateway's hot reload, the adapter's re-read) never observes
 * a partial or wrongly-moded file, and a failure leaves no temp behind and the
 * previous file intact. Bytes are not logged here.
 */

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { MCP_GROUP_DIR_MODE, MCP_GROUP_FILE_MODE, MCP_PRIVATE_FILE_MODE, type McpFileStore } from './types';

/** The slice of `node:fs/promises` the store uses; tests inject faults through it. */
export type McpFsOps = Pick<typeof fsp, 'open' | 'rename' | 'unlink' | 'mkdir' | 'chown' | 'chmod' | 'stat' | 'readFile' | 'readdir'> & {
  /**
   * Set a mode that carries setuid/setgid/sticky bits. Bun's `fs.chmod` masks the mode to
   * `0o777` (measured on 1.3.14: `chmod(dir, 0o2750)` leaves `0750`), so the bits are set
   * with the system `chmod`, which every image that runs the server has.
   */
  chmodSpecial: (path: string, mode: number) => Promise<void>;
};

const systemChmod = (path: string, mode: number): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile('chmod', [mode.toString(8), path], (error) => (error ? reject(error) : resolve()));
  });

const realFsOps: McpFsOps = { ...fsp, chmodSpecial: systemChmod };

const toBytes = (value: Uint8Array | string): Uint8Array => (typeof value === 'string' ? new TextEncoder().encode(value) : value);
const isNotFound = (error: unknown): boolean => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

export class RealMcpFileStore implements McpFileStore {
  constructor(private readonly fs: McpFsOps = realFsOps) {}

  async ensureGroupDir(dir: string, gid: number, mode: number = MCP_GROUP_DIR_MODE): Promise<void> {
    await this.fs.mkdir(dir, { recursive: true });
    // Leave the owner as the process made it (root in the stack). The current uid is passed
    // explicitly: Bun 1.3.14 turns a uid of -1 ("no change") into 4294967294, which a real daemon's
    // file listing then shows as the owner.
    await this.fs.chown(dir, (await this.fs.stat(dir)).uid, gid);
    await this.fs.chmod(dir, mode & 0o777);
    // Read back rather than assume: the runtime may drop the special bits (see McpFsOps.chmodSpecial).
    if (((await this.fs.stat(dir)).mode & 0o7777) !== mode) await this.fs.chmodSpecial(dir, mode);
  }

  async writeGroupFile(path: string, bytes: Uint8Array | string, gid: number, mode: number = MCP_GROUP_FILE_MODE): Promise<void> {
    await this.writeAtomic(path, bytes, mode, gid);
  }

  async writePrivateFile(path: string, bytes: Uint8Array | string): Promise<void> {
    await this.fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await this.writeAtomic(path, bytes, MCP_PRIVATE_FILE_MODE, undefined);
  }

  async read(path: string): Promise<string | undefined> {
    try {
      return await this.fs.readFile(path, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  async remove(path: string): Promise<void> {
    try {
      await this.fs.unlink(path);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  async list(dir: string): Promise<string[]> {
    try {
      return (await this.fs.readdir(dir)).sort();
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
  }

  private async writeAtomic(path: string, bytes: Uint8Array | string, mode: number, gid: number | undefined): Promise<void> {
    const temp = join(dirname(path), `.tmp-${randomBytes(8).toString('hex')}`);
    // `wx` with the final mode: the temp is never wider than the file it becomes.
    const handle = await this.fs.open(temp, 'wx', mode);
    try {
      try {
        await handle.writeFile(toBytes(bytes));
        // The owner is passed explicitly: Bun 1.3.14 turns uid -1 into 4294967294 (see ensureGroupDir).
        if (gid !== undefined) await handle.chown((await handle.stat()).uid, gid);
        // fchmod after fchown: a chown by a non-root caller can clear setuid/setgid bits, and the umask never applies here.
        await handle.chmod(mode);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await this.fs.rename(temp, path);
    } catch (error) {
      await this.fs.unlink(temp).catch(() => undefined);
      throw error;
    }
  }
}

/** One file the Mock holds: its text and the owner/mode it was written with. */
export interface MockMcpFile {
  content: string;
  /** `undefined` for a private (`0600`) file. */
  gid: number | undefined;
  mode: number;
}

export class MockMcpFileStore implements McpFileStore {
  readonly files = new Map<string, MockMcpFile>();
  readonly dirs = new Map<string, { gid: number; mode: number }>();
  /** Every successful rename, in order (the temp is not observable; its owner and mode are the file's). */
  readonly renames: string[] = [];
  /** Make a write fail before it lands (the previous content stays). */
  failWrites?: (path: string) => boolean;

  async ensureGroupDir(dir: string, gid: number, mode: number = MCP_GROUP_DIR_MODE): Promise<void> {
    this.dirs.set(dir, { gid, mode });
  }

  async writeGroupFile(path: string, bytes: Uint8Array | string, gid: number, mode: number = MCP_GROUP_FILE_MODE): Promise<void> {
    this.put(path, bytes, gid, mode);
  }

  async writePrivateFile(path: string, bytes: Uint8Array | string): Promise<void> {
    this.put(path, bytes, undefined, MCP_PRIVATE_FILE_MODE);
  }

  async read(path: string): Promise<string | undefined> {
    return this.files.get(path)?.content;
  }

  async remove(path: string): Promise<void> {
    this.files.delete(path);
  }

  async list(dir: string): Promise<string[]> {
    const prefix = dir.endsWith('/') ? dir : `${dir}/`;
    return [...this.files.keys()]
      .filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
      .map((p) => p.slice(prefix.length))
      .sort();
  }

  private put(path: string, bytes: Uint8Array | string, gid: number | undefined, mode: number): void {
    if (this.failWrites?.(path)) throw new Error(`[mock] write failed: ${path}`);
    const content = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
    this.files.set(path, { content, gid, mode });
    this.renames.push(path);
  }
}
