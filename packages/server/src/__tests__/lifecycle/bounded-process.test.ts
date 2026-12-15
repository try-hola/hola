/**
 * Spec 014 FR-041 (#573): a pull must settle when its process EXITS.
 *
 * The first case reproduces the hang mechanism without Docker: the shell
 * exits 1 while a backgrounded grandchild keeps the inherited stdout open.
 * `execFile` (which settles on stdio close) would wait for the grandchild;
 * `runBounded` must settle within its drain bound with the real exit code.
 */
import { describe, it, expect } from 'bun:test';
import { runBounded } from '../../services/core/bounded-process';

describe('runBounded', () => {
  it('settles on exit even while a grandchild holds stdout open', async () => {
    const started = Date.now();
    const r = await runBounded('sh', ['-c', 'echo pulled-partial; (sleep 30 &) ; exit 1'], { timeoutMs: 20_000, drainMs: 200 });
    const elapsed = Date.now() - started;
    expect(r.code).toBe(1);
    expect(r.timedOut).toBe(false);
    expect(r.stdout).toContain('pulled-partial');
    expect(elapsed).toBeLessThan(10_000);
  });

  it('kills a process past its timeout (TERM, then KILL) and settles as timed out', async () => {
    const started = Date.now();
    // `trap '' TERM` ignores SIGTERM, so only the SIGKILL escalation can end it.
    const r = await runBounded('sh', ['-c', "trap '' TERM; while true; do sleep 0.1; done"], { timeoutMs: 100, killGraceMs: 200, drainMs: 100 });
    expect(r.timedOut).toBe(true);
    expect(r.code === 0).toBe(false);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('reports a clean exit with output', async () => {
    const r = await runBounded('sh', ['-c', 'echo out; echo err 1>&2; exit 0'], { timeoutMs: 5000 });
    expect(r).toMatchObject({ code: 0, timedOut: false });
    expect(r.stdout.trim()).toBe('out');
    expect(r.stderr.trim()).toBe('err');
  });

  it('reports a spawn failure instead of hanging or throwing', async () => {
    const r = await runBounded('/nonexistent/definitely-not-a-binary', [], { timeoutMs: 5000 });
    expect(r.spawnError).toBeTruthy();
    expect(r.code).toBeNull();
  });
});
