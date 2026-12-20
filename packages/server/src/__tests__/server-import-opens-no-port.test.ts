/**
 * Importing `server.ts` under the test runner opens no port (hola#674).
 *
 * `server.ts` starts a real `Bun.serve` on `PORT` at module evaluation unless
 * `HOLA_DISABLE_AUTOSTART` is set, and suites that import it statically cannot
 * set that themselves (imports are hoisted), so `bunfig.toml` preloads it. A
 * listener the suite opened by accident failed every route-level test with
 * EADDRINUSE whenever another process (a second run, a dev server) held 3001.
 *
 * Each case runs a fresh `bun test` child on the fixture, from this package's
 * directory (where `bun run test:server` runs), with `PORT` pointed at a port
 * this test is holding. A child that tries to listen cannot bind it and fails,
 * so the check does not depend on module cache or on what else is running on
 * the host. The control case drops the package's bunfig and must fail the same
 * way, which proves the held port is what a listening import trips over.
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import path from 'node:path';

import type { TCPSocketListener } from 'bun';

const PACKAGE_DIR = path.resolve(import.meta.dir, '../..');
const FIXTURE_DIR = path.join(import.meta.dir, 'fixtures', 'server-import');
const FIXTURE = path.join(FIXTURE_DIR, 'imports-server.fixture.ts');
const NO_PRELOAD_CONFIG = path.join(FIXTURE_DIR, 'no-preload.bunfig.toml');

let held: TCPSocketListener<undefined>;

beforeAll(() => {
  // Bun.serve binds 0.0.0.0 by default; hold the same address so it cannot.
  held = Bun.listen({ hostname: '0.0.0.0', port: 0, socket: { data() {} } });
});

afterAll(() => {
  held.stop(true);
});

async function importServerInChild(configArgs: string[]): Promise<{ exitCode: number | null; output: string }> {
  // The parent has the switch set by its own preload; the child must get it
  // only from the configuration under test.
  const env: Record<string, string | undefined> = { ...process.env, PORT: String(held.port) };
  delete env.HOLA_DISABLE_AUTOSTART;
  const child = Bun.spawn([process.execPath, ...configArgs, 'test', FIXTURE], {
    cwd: PACKAGE_DIR,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  // A child that DID bind would keep serving forever; bound it instead of hanging.
  const killer = setTimeout(() => child.kill(), 30_000);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  clearTimeout(killer);
  return { exitCode, output: stdout + stderr };
}

describe('importing server.ts in the server test runner (hola#674)', () => {
  test('opens no port: the import succeeds while PORT is held', async () => {
    const { exitCode, output } = await importServerInChild([]);
    expect(output).not.toContain('EADDRINUSE');
    expect(output).not.toContain('listening on port');
    expect(exitCode).toBe(0);
  }, 60_000);

  test('control: without the package bunfig the same import tries to listen and fails', async () => {
    const { exitCode, output } = await importServerInChild([`--config=${NO_PRELOAD_CONFIG}`]);
    expect(output).toContain('EADDRINUSE');
    expect(exitCode).not.toBe(0);
  }, 60_000);
});
