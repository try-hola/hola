/**
 * The on-disk half of bind-source containment.
 *
 * `compose-resolved-guard.ts` proves every bind source Compose resolved lies
 * inside the app's data root by PATH TEXT. That is the right proof for the
 * document, but Docker resolves a bind source on the filesystem when it starts
 * a container, following every symbolic link on the way. The app's own
 * containers can write inside that root, so the text alone does not say where
 * a start will bind.
 *
 * This module answers the filesystem question, immediately before the server
 * starts or restarts an app's containers: for each resolved bind source that
 * lies (lexically) inside the app data root, every component below the root
 * that exists is `lstat`'d, and the start is refused when one of them is a
 * symbolic link, or when the source's real path is not inside the root's real
 * path. A component that does not exist yet ends the walk: Docker creates it as
 * a directory, so nothing can have been placed there.
 *
 * Sources outside the app data root are not judged here. Those are the
 * platform's own granted mounts (the container-logs socket, the read-only
 * apps-data root, the restore staging root), which the resolved-configuration
 * guard already limits to what the operator consented to.
 *
 * The app data root ITSELF may be a symbolic link: an operator can place one
 * app's data on another disk. The walk starts below it, against its real path.
 */

import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';

import { normalizeHostPath, resolvedBindMounts, type ResolvedBindMount } from './compose-resolved-guard';

/** The filesystem calls the check makes; injectable for tests. */
export interface BindSourceFsOps {
  lstat(path: string): Promise<{ isSymbolicLink(): boolean }>;
  realpath(path: string): Promise<string>;
}

const nodeFsOps: BindSourceFsOps = {
  lstat: (path) => lstat(path),
  realpath: (path) => realpath(path),
};

/** A bind source a container may not be started with. */
export interface UnsafeBindSource extends ResolvedBindMount {
  reason: string;
}

function errnoCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : undefined;
}

function isInsideOrEqual(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  const rel = relative(root, candidate);
  return rel !== '' && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel);
}

/**
 * Judge one bind source against the app data root. Returns the refusal reason,
 * or `undefined` when the source may be bound.
 */
async function judgeSource(
  source: string,
  appRoot: string,
  realRoot: string,
  ops: BindSourceFsOps,
): Promise<string | undefined> {
  const root = normalizeHostPath(appRoot);
  const path = normalizeHostPath(source);
  const segments = path === root ? [] : path.slice(root.length + 1).split('/');

  let current = root;
  let exists = true;
  for (const segment of segments) {
    current = `${current}/${segment}`;
    let info: { isSymbolicLink(): boolean };
    try {
      info = await ops.lstat(current);
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') {
        exists = false;
        break;
      }
      return `could not be inspected at '${current}' (${errnoCode(error) ?? String(error)})`;
    }
    if (info.isSymbolicLink()) {
      return `has a symbolic link at '${current}'`;
    }
  }

  if (!exists) return undefined;
  let real: string;
  try {
    real = await ops.realpath(path);
  } catch (error) {
    // Removed between the walk and here: nothing is there to follow.
    if (errnoCode(error) === 'ENOENT') return undefined;
    return `could not be resolved (${errnoCode(error) ?? String(error)})`;
  }
  if (!isInsideOrEqual(realRoot, real)) {
    return `resolves on disk to '${real}', outside the app data root`;
  }
  return undefined;
}

/**
 * Bind sources in a resolved Compose configuration (`docker compose config
 * --format json`) that lie inside `appRoot` by path but are not safe to bind on
 * disk: a symbolic link in any existing component below the root, or a real
 * path outside the root's real path. Sources outside `appRoot` are skipped.
 *
 * Fails closed: a component that cannot be inspected for any reason other than
 * not existing is reported, and so is every in-root source when the root's own
 * real path cannot be read.
 */
export async function unsafeBindSources(
  config: unknown,
  opts: { appRoot: string; ops?: BindSourceFsOps },
): Promise<UnsafeBindSource[]> {
  const ops = opts.ops ?? nodeFsOps;
  const root = normalizeHostPath(opts.appRoot);
  const inRoot = resolvedBindMounts(config).filter((m) => {
    if (!m.source.startsWith('/')) return false;
    const p = normalizeHostPath(m.source);
    return p === root || p.startsWith(root === '/' ? '/' : `${root}/`);
  });
  if (inRoot.length === 0) return [];

  let realRoot: string;
  try {
    realRoot = await ops.realpath(root);
  } catch (error) {
    // No data root yet: every in-root source is created by Docker, empty.
    if (errnoCode(error) === 'ENOENT') return [];
    const reason = `could not be checked: the app data root '${root}' could not be resolved (${errnoCode(error) ?? String(error)})`;
    return inRoot.map((m) => ({ ...m, reason }));
  }

  const unsafe: UnsafeBindSource[] = [];
  for (const mount of inRoot) {
    const reason = await judgeSource(mount.source, root, realRoot, ops);
    if (reason) unsafe.push({ ...mount, reason });
  }
  return unsafe;
}

/** One human-readable line per refusal, for the error the start fails with. */
export function describeUnsafeBindSources(sources: readonly UnsafeBindSource[]): string {
  return sources.map((m) => `${m.service}: '${m.source}'${m.target ? ` → '${m.target}'` : ''} ${m.reason}`).join('; ');
}
