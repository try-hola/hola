/**
 * Anonymous volumes (from images that declare `VOLUME`, such as postgres) outlive `docker rm -f`.
 * A suite records the ones its OWN containers mount before it removes them and asserts afterwards
 * that none is left (hola#750 item 8). Nothing else on the daemon is read or touched.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function docker(args: string[]): Promise<string> {
  const { stdout } = await run('docker', args, { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
  return stdout;
}

/** The anonymous volumes mounted by these containers (names or ids; absent ones are ignored). */
export async function anonymousVolumesOf(containers: string[]): Promise<string[]> {
  const names: string[] = [];
  for (const container of containers) {
    const out = await docker([
      'inspect',
      '-f',
      '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}\n{{end}}{{end}}',
      container,
    ]).catch(() => '');
    names.push(...out.split('\n').filter((n) => /^[0-9a-f]{64}$/.test(n.trim())));
  }
  return names;
}

/** Fails, naming the count, when any recorded volume still exists. */
export async function expectVolumesRemoved(recorded: string[]): Promise<void> {
  if (recorded.length === 0) return;
  const present = new Set((await docker(['volume', 'ls', '-q'])).split('\n'));
  const left = recorded.filter((name) => present.has(name));
  if (left.length > 0)
    throw new Error(`${left.length} anonymous volume(s) of this suite's containers were not removed`);
}
