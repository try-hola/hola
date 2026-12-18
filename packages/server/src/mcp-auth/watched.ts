/**
 * A file re-read only when its identity changes (contracts/adapter-store.md §
 * Adapter read rules). The check is a `stat` on every request: inode, size and
 * both timestamps at nanosecond resolution, so an atomic rename of a same-size
 * file is always seen, even when the old inode number is reused.
 *
 * A failed stat or read is reported as such until the file changes again; the
 * last good copy is NEVER served after a failure.
 */

import { readFileSync, statSync } from 'node:fs';

export type Watched<T> = { ok: true; value: T } | { ok: false; code: string };

export interface WatchedFs {
  /** A signature of the file's identity; throws (with `.code`) when it cannot be stat'ed. */
  signature(path: string): string;
  read(path: string): string;
}

export const realWatchedFs: WatchedFs = {
  signature(path) {
    const st = statSync(path, { bigint: true });
    return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  },
  read: (path) => readFileSync(path, 'utf8'),
};

function codeOf(error: unknown, fallback: string): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,24}$/.test(code) ? code : fallback;
}

export function watchFile<T>(path: string, parse: (text: string) => T, fs: WatchedFs = realWatchedFs): () => Watched<T> {
  let signature: string | undefined;
  let result: Watched<T> = { ok: false, code: 'ENOENT' };
  return () => {
    let now: string;
    try {
      now = fs.signature(path);
    } catch (error) {
      signature = undefined;
      result = { ok: false, code: codeOf(error, 'EIO') };
      return result;
    }
    if (now !== signature) {
      try {
        result = { ok: true, value: parse(fs.read(path)) };
      } catch (error) {
        result = { ok: false, code: codeOf(error, 'invalid') };
      }
      signature = now;
    }
    return result;
  };
}
