/**
 * Last-used tracking (contracts/adapter-store.md § Adapter read rules): the adapter
 * keeps token id → last use, truncated to the minute, in memory and rewrites
 * `usage.json` in its OWN writable directory — never the store — at most once per
 * 60 s and only when a minute changed. The write is temp + rename, `0600`. A failed
 * write is reported to the caller-supplied sink and never affects a decision.
 *
 * Only a token id and a minute are written; ids the current store no longer holds
 * are dropped at write time so the file stays bounded by the number of live tokens.
 */

import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

import { parseAdapterUsage, serializeAdapterUsage } from '../services/core/mcp/adapter-codec';

export interface UsageRecorderOptions {
  /** The adapter's writable directory (`/var/lib/hola-mcp-auth`). */
  dir: string;
  now?: () => number;
  /** The token ids the store currently holds; absent → keep every id. */
  known?: () => Set<string> | undefined;
  /** Minimum time between two writes. */
  intervalMs?: number;
  /** Sink for a failed write or read (a reason code, never a path or content). */
  onError?: (reason: string) => void;
  /** Overridable for tests. */
  write?: (path: string, text: string) => void;
}

export interface UsageRecorder {
  /** Record a successful use of `tokenId` now. */
  record(tokenId: string): void;
  /** Write now if one is due and something changed; returns whether a file was written. */
  flush(): boolean;
  /** Stop the trailing timer. */
  stop(): void;
}

const minute = (ms: number): string => new Date(Math.floor(ms / 60_000) * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

function writeAtomic(path: string, text: string): void {
  const temp = `${path}.tmp-${randomBytes(6).toString('hex')}`;
  try {
    writeFileSync(temp, text, { mode: 0o600, flag: 'wx' });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // nothing to clean
    }
    throw error;
  }
}

export function createUsageRecorder(options: UsageRecorderOptions): UsageRecorder {
  const now = options.now ?? Date.now;
  const interval = options.intervalMs ?? 60_000;
  const path = join(options.dir, 'usage.json');
  const write = options.write ?? writeAtomic;
  const lastUsed: Record<string, string> = {};
  let dirty = false;
  let lastWrite = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // Seed from the file a previous run left, so a restart does not forget tokens Hola has not folded yet.
  try {
    Object.assign(lastUsed, parseAdapterUsage(readFileSync(path, 'utf8')).lastUsed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') options.onError?.('usage-unreadable');
  }
  try {
    mkdirSync(options.dir, { recursive: true, mode: 0o700 });
  } catch {
    options.onError?.('usage-dir-unavailable');
  }

  const flush = (): boolean => {
    if (!dirty) return false;
    if (now() - lastWrite < interval) return false;
    const known = options.known?.();
    const entries = Object.entries(lastUsed).filter(([id]) => (known ? known.has(id) : true));
    try {
      write(path, serializeAdapterUsage({ version: 1, lastUsed: Object.fromEntries(entries) }));
    } catch {
      options.onError?.('usage-write-failed');
      lastWrite = now();
      schedule();
      return false;
    }
    for (const id of Object.keys(lastUsed)) if (known && !known.has(id)) delete lastUsed[id];
    dirty = false;
    lastWrite = now();
    return true;
  };

  /** A trailing flush, so the last minute of a burst is not left unwritten until the next request. */
  function schedule(): void {
    if (timer) return;
    const wait = Math.max(0, lastWrite + interval - now());
    timer = setTimeout(() => {
      timer = undefined;
      if (!flush() && dirty) schedule();
    }, wait + 1);
    timer.unref?.();
  }

  return {
    record(tokenId) {
      const at = minute(now());
      if (lastUsed[tokenId] === at) return;
      lastUsed[tokenId] = at;
      dirty = true;
      if (!flush()) schedule();
    },
    flush,
    stop() {
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}
