/**
 * Name-resolution probe for the Docker-gated `*.it.ts` files: what a name
 * resolves to from inside one container's network namespace.
 *
 * Why it is bounded. Measured on the hosted `ubuntu-latest` runners (Docker
 * 29.4.2; both the AWS- and the Azure-hosted ones): Docker's embedded DNS
 * answers a name it knows in about a millisecond, and answers a single-label
 * name it does NOT know with SERVFAIL (`dig`). musl — every alpine/busybox
 * image — retries a SERVFAIL until its 5 s timeout, once per address family, so
 * `getent hosts <unknown>` takes 10 s before it fails. An unbounded negative
 * lookup is therefore a 10 s wait whose outcome is the same "not found".
 *
 * So each lookup gets `LOOKUP_BOUND_S`: an address within it is "resolves"; an
 * explicit not-found, or no answer by then (which only a name Docker does not
 * know on any of the container's networks can produce), is "does not resolve".
 * Anything else — the target container is gone, the probe could not start —
 * THROWS: an isolation assertion must never pass because the probe did not run.
 *
 * Why a separate container. The lookup runs in a throwaway `alpine` joined to
 * the target's network namespace (`--network container:<target>`), which shares
 * its embedded resolver and its `resolv.conf`; so the target image needs no
 * shell and no `getent`. `--init` matters: as PID 1 without it, `getent` would
 * ignore the bound's SIGTERM.
 */
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export const PROBE_IMAGE = 'alpine:3.20';
/** Seconds a single lookup may take; a known name answers in milliseconds. */
export const LOOKUP_BOUND_S = 2;

/** `getent` found nothing (2); `timeout` fired (busybox: killed by SIGTERM, 143; coreutils: 124). */
const NOT_RESOLVED = new Set([2, 124, 143]);

/** The addresses `name` resolves to from `container`'s network namespace; [] when it does not resolve. */
export async function lookup(container: string, name: string): Promise<string[]> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(
      'docker',
      ['run', '--rm', '--init', '--network', `container:${container}`, PROBE_IMAGE, 'timeout', String(LOOKUP_BOUND_S), 'getent', 'hosts', name],
      { timeout: 120_000 },
    ));
  } catch (error) {
    const e = error as { code?: unknown; stderr?: string };
    if (typeof e.code === 'number' && NOT_RESOLVED.has(e.code)) return [];
    throw new Error(`could not probe '${name}' from ${container} (exit ${String(e.code)}): ${(e.stderr ?? '').trim()}`, { cause: error });
  }
  const addresses = stdout.trim().split('\n').map((line) => line.split(/\s+/)[0]).filter(Boolean);
  if (addresses.length === 0) throw new Error(`probe of '${name}' from ${container} succeeded with no address: ${JSON.stringify(stdout)}`);
  return addresses;
}

/** Whether `name` resolves from `container` (see `lookup`). */
export async function resolvesFrom(container: string, name: string): Promise<boolean> {
  return (await lookup(container, name)).length > 0;
}
