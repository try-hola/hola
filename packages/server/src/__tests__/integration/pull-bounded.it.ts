/**
 * Spec 014 US5 (#573, T039): the bounded pull and the health probe, against a
 * REAL Docker daemon.
 *
 * What this proves: a pull that cannot succeed returns a failure (it does not
 * hang the caller), and `composeHealth` reports a crashed service's non-zero
 * exit code — the signal the boot health pass acts on. What it does NOT
 * prove: the original full-disk hang. Reproducing that needs a Docker data
 * root on a deliberately tiny filesystem, which is a VM step in
 * `docs/DISASTER_RECOVERY.md` and a ledger blocker, not something a CI daemon
 * can be made to do safely.
 *
 * Gated like the other `*.it.ts` files: skipped, visibly, when no daemon answers.
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { exec } from 'child_process';
import { promisify } from 'util';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { RealDockerService } from '../../services/core/docker';

const execAsync = promisify(exec);

async function sh(cmd: string): Promise<{ stdout: string; ok: boolean }> {
  try {
    const { stdout } = await execAsync(cmd, { timeout: 120_000 });
    return { stdout, ok: true };
  } catch (error) {
    return { stdout: (error as { stdout?: string }).stdout ?? '', ok: false };
  }
}

const dockerOk = await (async () => {
  const r = await sh('docker version --format "{{.Server.Version}}"');
  return r.ok && r.stdout.trim().length > 0;
})();
if (!dockerOk) console.warn('[spec 014] Docker unavailable: skipping the bounded-pull integration test');

describe.skipIf(!dockerOk)('bounded pull and health probe (real daemon)', () => {
  let dir: string;
  const docker = new RealDockerService();
  const project = `hola-it-014-${process.pid}`;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-014-it-'));
  });
  afterAll(async () => {
    await sh(`docker compose -p ${project} -f ${join(dir, 'docker-compose.yml')} down -v --remove-orphans`);
    await rm(dir, { recursive: true, force: true });
  });

  test('a pull that cannot succeed fails and returns, naming the cause', async () => {
    await writeFile(
      join(dir, 'docker-compose.yml'),
      'services:\n  ghost:\n    image: registry.invalid/hola/does-not-exist:0.0.0\n',
    );
    const started = Date.now();
    const r = await docker.composePull(dir, project);
    expect(r.success).toBe(false);
    expect(r.output.length).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(120_000);
  }, 180_000);

  test('composeHealth reports a crashed service with its exit code', async () => {
    await writeFile(
      join(dir, 'docker-compose.yml'),
      'services:\n  crash:\n    image: busybox:1.36\n    command: ["sh", "-c", "exit 3"]\n    restart: "no"\n',
    );
    const up = await sh(`docker compose -p ${project} -f ${join(dir, 'docker-compose.yml')} up -d`);
    expect(up.ok).toBe(true);
    let containers: Awaited<ReturnType<RealDockerService['composeHealth']>> = [];
    for (let i = 0; i < 40; i++) {
      containers = await docker.composeHealth(project);
      if (containers.some((c) => c.state === 'exited')) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(containers).toContainEqual(expect.objectContaining({ name: 'crash', state: 'exited', exitCode: 3 }));
  }, 180_000);
});
