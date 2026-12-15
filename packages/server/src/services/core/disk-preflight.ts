/**
 * Free-space preflight (spec 014 FR-042, #573).
 *
 * A pull or a pre-upgrade snapshot that runs a filesystem out of space does
 * not fail cleanly: Docker leaves partial layers, `tar` leaves a truncated
 * archive, and the original incident ended in a pull that never returned.
 * Checking first turns that into an immediate, named refusal before anything
 * is written.
 *
 * An unreadable measurement (path missing, statfs unsupported) is logged as
 * unverifiable and does NOT block: refusing every operation on a host where
 * the check itself cannot run would be a worse failure than the one it guards.
 */
import { statfs as nodeStatfs } from 'node:fs/promises';
import { dirname } from 'node:path';

export const DEFAULT_MIN_FREE_DISK_MB = 2048;

/** `HOLA_MIN_FREE_DISK_MB` (default 2048; `0` disables). */
export function minFreeDiskMb(): number {
  const raw = process.env.HOLA_MIN_FREE_DISK_MB?.trim();
  if (!raw) return DEFAULT_MIN_FREE_DISK_MB;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_MIN_FREE_DISK_MB;
}

/** The subset of `fs.statfs` this needs; injectable for tests. */
export type StatfsFn = (path: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }>;

export type DiskCheck =
  | { ok: true; unverifiable: Array<{ path: string; error: string }> }
  | { ok: false; path: string; freeMb: number; minMb: number; message: string };

/** Walk up to the nearest existing ancestor: a not-yet-created data root still lives on its parent's filesystem. */
async function statNearest(path: string, statfs: StatfsFn): Promise<{ bavail: number | bigint; bsize: number | bigint }> {
  let current = path;
  for (;;) {
    try {
      return await statfs(current);
    } catch (err) {
      const parent = dirname(current);
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ENOENT' || parent === current) throw err;
      current = parent;
    }
  }
}

export async function checkFreeSpace(
  paths: string[],
  opts?: { minMb?: number; statfs?: StatfsFn },
): Promise<DiskCheck> {
  const minMb = opts?.minMb ?? minFreeDiskMb();
  const statfs = opts?.statfs ?? (nodeStatfs as unknown as StatfsFn);
  const unverifiable: Array<{ path: string; error: string }> = [];
  if (minMb <= 0) return { ok: true, unverifiable };
  for (const path of [...new Set(paths.filter(Boolean))]) {
    let freeMb: number;
    try {
      const s = await statNearest(path, statfs);
      freeMb = Math.floor((Number(s.bavail) * Number(s.bsize)) / (1024 * 1024));
    } catch (err) {
      unverifiable.push({ path, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    if (freeMb < minMb) {
      return {
        ok: false,
        path,
        freeMb,
        minMb,
        message: `Insufficient disk space on ${path}: ${freeMb} MB free, at least ${minMb} MB required (HOLA_MIN_FREE_DISK_MB). Free space (e.g. remove unused images with 'docker image prune') and retry.`,
      };
    }
  }
  return { ok: true, unverifiable };
}
