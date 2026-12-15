/**
 * Spec 014 FR-041 (#573): a pull must settle when its process EXITS.
 *
 * The first case reproduces the hang mechanism without Docker: the shell
 * exits 1 while a backgrounded grandchild keeps the inherited stdout open.
 * `execFile` (which settles on stdio close) would wait for the grandchild;
 * `runBounded` must settle within its drain bound with the real exit code.
 */
import { describe, it, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { runBounded } from '../../services/core/bounded-process';

/** Alive = listed by `ps` and not a zombie (an orphan's reaper may be slow to collect it). */
function isAlive(pid: number): boolean {
  const r = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  const stat = r.stdout.trim();
  return r.status === 0 && stat !== '' && !stat.startsWith('Z');
}

async function waitDead(pid: number, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!isAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return !isAlive(pid);
}

/** The pid a script printed as `gc=<pid>`. */
function grandchildPid(stdout: string): number {
  const m = /gc=(\d+)/.exec(stdout);
  if (!m) throw new Error(`no grandchild pid in output: ${stdout}`);
  return Number(m[1]);
}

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

  // #655: signals reach the child's process group, not only the child.
  describe.skipIf(process.platform === 'win32')('process group (POSIX)', () => {
    it('on timeout, a grandchild is ended with its parent', async () => {
      // The shell waits on a backgrounded sleep; SIGTERM to the shell alone
      // would leave the sleep running for its full 30 s.
      const r = await runBounded('sh', ['-c', 'sleep 30 & echo gc=$!; wait'], { timeoutMs: 300, killGraceMs: 300, drainMs: 100 });
      expect(r.timedOut).toBe(true);
      const gc = grandchildPid(r.stdout);
      try {
        expect(await waitDead(gc, 3000)).toBe(true);
      } finally {
        try { process.kill(gc, 'SIGKILL'); } catch { /* gone, as asserted */ }
      }
    });

    it('a grandchild that ignores SIGTERM is SIGKILLed with the group', async () => {
      const r = await runBounded('sh', ['-c', "sh -c \"trap '' TERM; while true; do sleep 0.1; done\" & echo gc=$!; wait"], {
        timeoutMs: 300,
        killGraceMs: 300,
        drainMs: 100,
      });
      expect(r.timedOut).toBe(true);
      const gc = grandchildPid(r.stdout);
      try {
        expect(await waitDead(gc, 3000)).toBe(true);
      } finally {
        try { process.kill(gc, 'SIGKILL'); } catch { /* gone, as asserted */ }
      }
    });

    it('after a normal exit, a grandchild left holding the pipes is reaped once the run settles', async () => {
      const r = await runBounded('sh', ['-c', 'sleep 30 & echo gc=$!; exit 1'], { timeoutMs: 20_000, killGraceMs: 300, drainMs: 200 });
      expect(r.code).toBe(1);
      expect(r.timedOut).toBe(false);
      const gc = grandchildPid(r.stdout);
      try {
        expect(await waitDead(gc, 3000)).toBe(true);
      } finally {
        try { process.kill(gc, 'SIGKILL'); } catch { /* gone, as asserted */ }
      }
    });
  });
});
