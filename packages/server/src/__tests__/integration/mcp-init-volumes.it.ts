/**
 * The `mcp-init` one-shot against fresh, REAL named volumes (hola#750 item 9, Pending 9 layout B):
 * the script the platform compose file ships, run by the image it names, followed by writes through
 * Hola's own file store. It asserts the owners, groups and modes each consumer depends on, and that a
 * consumer can read its own files only with its group.
 *
 * Gated on a reachable Docker daemon; needs root (the file store writes into the volumes' mountpoints
 * as the server does). Run with `bun run test:integration:root`. Every volume carries the run prefix.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { RealMcpFileStore } from '../../services/core/mcp/files';
import { isRoot, requireRoot } from '../helpers/require-root';
import { composeDoc, mcpInitScript } from '../mcp/compose-helpers';

const run = promisify(execFile);

async function docker(args: string[], timeout = 120_000): Promise<{ stdout: string; stderr: string; ok: boolean }> {
  try {
    const { stdout, stderr } = await run('docker', args, { timeout, maxBuffer: 8 * 1024 * 1024 });
    return { stdout, stderr, ok: true };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    return { stdout: e.stdout ?? '', stderr: e.stderr ?? '', ok: false };
  }
}

const dockerOk = (await docker(['version', '--format', '{{.Server.Version}}'], 20_000)).ok;
if (!dockerOk) console.warn('[#750] Docker unavailable: the mcp-init volume suite is NOT RUN');

const RUN = `s750${Date.now().toString(36)}`;
const service = composeDoc().services['mcp-init']!;
/** `mcp-gateway:/mcp/gateway` rows of the service: the compose key and where the script sees it. */
const mounts = (service.volumes ?? []).map((v) => {
  const [key, target] = v.split(':');
  return { volume: `${RUN}-${key}`, target: target! };
});

const mountpoint = async (target: string): Promise<string> => {
  const m = mounts.find((x) => x.target === target)!;
  return (await docker(['volume', 'inspect', '-f', '{{.Mountpoint}}', m.volume])).stdout.trim();
};

const describeStat = async (path: string) => {
  const s = await stat(path);
  return { uid: s.uid, gid: s.gid, mode: (s.mode & 0o7777).toString(8) };
};

/** `cat <file>` in a container as `uid` with no group beyond `groups`, over the volume at `target`. */
async function readsAs(target: string, file: string, uid: number, groups: number[]): Promise<boolean> {
  const m = mounts.find((x) => x.target === target)!;
  const r = await docker([
    'run',
    '--rm',
    '--label',
    `${RUN}=1`,
    '--network',
    'none',
    '--user',
    `${uid}:${uid}`,
    ...groups.flatMap((g) => ['--group-add', String(g)]),
    '-v',
    `${m.volume}:/v:ro`,
    '--entrypoint',
    '/bin/cat',
    String(service.image),
    `/v/${file}`,
  ]);
  return r.ok;
}

requireRoot('mcp-init-volumes.it.ts');

describe.skipIf(!dockerOk || !isRoot)('mcp-init on fresh named volumes', () => {
  beforeAll(async () => {
    for (const m of mounts) {
      const r = await docker(['volume', 'create', '--label', `${RUN}=1`, m.volume]);
      if (!r.ok) throw new Error(`volume ${m.volume}: ${r.stderr}`);
    }
    // Twice: the one-shot runs on every `up`, over volumes that already have content.
    for (let run = 0; run < 2; run++) {
      const r = await docker([
        'run',
        '--rm',
        '--label',
        `${RUN}=1`,
        '--network',
        'none',
        '--user',
        String(service.user),
        ...mounts.flatMap((m) => ['-v', `${m.volume}:${m.target}`]),
        '--entrypoint',
        '/bin/sh',
        String(service.image),
        '-c',
        mcpInitScript(),
      ]);
      if (!r.ok) throw new Error(`mcp-init: ${r.stderr}`);
    }
  }, 180_000);

  afterAll(async () => {
    for (const m of mounts) await docker(['volume', 'rm', '-f', m.volume]);
  }, 60_000);

  test('each volume root has the owner, group and mode its consumer depends on', async () => {
    const want = {
      '/mcp/gateway': { uid: 0, gid: 0, mode: '755' },
      '/mcp/secrets': { uid: 0, gid: 64990, mode: '2750' },
      '/mcp/adapter': { uid: 0, gid: 64991, mode: '2750' },
      '/mcp/usage': { uid: 65533, gid: 65533, mode: '700' },
      '/mcp/sockets': { uid: 65532, gid: 65532, mode: '700' },
    };
    expect(mounts.map((m) => m.target).sort()).toEqual(Object.keys(want).sort());
    for (const [target, expected] of Object.entries(want))
      expect({ target, ...(await describeStat(await mountpoint(target))) }).toEqual({ target, ...expected });
    expect(await describeStat(join(await mountpoint('/mcp/gateway'), 'config.yaml'))).toMatchObject({
      uid: 0,
      mode: '644',
    });
  });

  test('what Hola writes into the group directories is 0440 with the consumer group, and only that group reads it', async () => {
    const files = new RealMcpFileStore();
    for (const [target, gid, consumer] of [
      ['/mcp/secrets', 64990, 65532],
      ['/mcp/adapter', 64991, 65533],
    ] as const) {
      const root = await mountpoint(target);
      const dir = join(root, 'nested');
      await files.ensureGroupDir(dir, gid);
      await files.writeGroupFile(join(dir, 'probe'), 'probe', gid);
      expect(await describeStat(dir)).toMatchObject({ gid, mode: '2750' });
      expect(await describeStat(join(dir, 'probe'))).toEqual({ uid: 0, gid, mode: '440' });
      expect(await readsAs(target, 'nested/probe', consumer, [gid])).toBe(true);
      expect(await readsAs(target, 'nested/probe', consumer, [])).toBe(false);
    }
  }, 120_000);
});
