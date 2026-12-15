/**
 * Run a child process whose settlement is BOUNDED (spec 014 FR-041, #573).
 *
 * `child_process.execFile` settles on the stdio streams' `close`, not on the
 * child's `exit`. A `docker compose pull` that exits while a grandchild (a
 * plugin, a credential helper, a stuck layer extractor on a full disk) still
 * holds the inherited stdout/stderr pipes never closes them, so the promise
 * never settles and the job holding the pull occupies its concurrency slot
 * forever. Its own `timeout` only kills the direct child, which leaves the
 * grandchild holding the pipe again.
 *
 * `runBounded` settles on `exit`, gives the pipes a short drain window for
 * output already written, then destroys them. On timeout it sends SIGTERM and,
 * after a grace period, SIGKILL, and settles as failed with whatever output
 * was captured. Output is capped so a chatty process cannot exhaust memory.
 *
 * Signals go to the child's PROCESS GROUP, not just the child (#655). The
 * child is spawned `detached`, which makes it the leader of a new group that
 * every descendant joins unless it deliberately leaves; `process.kill(-pid)`
 * then reaches a compose plugin or credential helper the child started, which
 * signalling the child alone left running — and, on the exit path, still
 * holding the pipes. Once the run settles, whatever is left of the group is
 * orphaned work (the leader has gone, and nobody reads its output any more),
 * so it gets SIGTERM and, after the same grace, SIGKILL. A descendant that
 * calls `setsid` itself is out of reach, as it would be for a shell.
 */

import { spawn, type SpawnOptions } from 'child_process';

export interface BoundedRunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Wall-clock limit before SIGTERM. */
  timeoutMs: number;
  /** After SIGTERM, how long before SIGKILL. Default 10 s. */
  killGraceMs?: number;
  /** After exit, how long to wait for the pipes to close before destroying them. Default 2 s. */
  drainMs?: number;
  /** Per-stream capture cap in bytes; the tail is kept. Default 16 MiB. */
  maxBuffer?: number;
}

export interface BoundedRunResult {
  /** Exit code, or null when the process was ended by a signal. */
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Set when the process could not be spawned at all. */
  spawnError?: string;
}

const DEFAULT_KILL_GRACE_MS = 10_000;
const DEFAULT_DRAIN_MS = 2_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;

/** Process groups are POSIX; on Windows the child is signalled alone. */
const USE_PROCESS_GROUP = process.platform !== 'win32';

/**
 * Signal the whole group led by `child` (falling back to the child itself
 * where groups do not exist). Returns whether anything was there to signal:
 * `ESRCH` means the group is empty, which is the normal end state.
 */
function signalTree(child: ReturnType<typeof spawn>, signal: NodeJS.Signals | 0): boolean {
  const pid = child.pid;
  if (pid === undefined) return false;
  if (USE_PROCESS_GROUP) {
    try {
      process.kill(-pid, signal);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ESRCH') return false;
      // EPERM and the like: the group exists but cannot be signalled as a
      // whole; still try the child we own.
    }
  }
  if (signal === 0) return child.exitCode === null && child.signalCode === null;
  try { return child.kill(signal); } catch { return false; }
}

/** After settlement: TERM what is left of the group, then KILL it after `graceMs`. Never holds the event loop. */
function reapGroup(child: ReturnType<typeof spawn>, graceMs: number): void {
  if (!USE_PROCESS_GROUP) return;
  if (!signalTree(child, 'SIGTERM')) return;
  const t = setTimeout(() => {
    if (signalTree(child, 0)) signalTree(child, 'SIGKILL');
  }, graceMs);
  t.unref?.();
}

function appendCapped(buf: string, chunk: string, cap: number): string {
  const next = buf + chunk;
  return next.length > cap ? next.slice(next.length - cap) : next;
}

export function runBounded(file: string, args: readonly string[], opts: BoundedRunOptions): Promise<BoundedRunResult> {
  const killGraceMs = opts.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const drainMs = opts.drainMs ?? DEFAULT_DRAIN_MS;
  const cap = opts.maxBuffer ?? DEFAULT_MAX_BUFFER;

  return new Promise<BoundedRunResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let termTimer: ReturnType<typeof setTimeout> | undefined = undefined; // assigned below; read by settle paths that can run first
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;

    // `detached`: the child leads its own process group, so one signal reaches its descendants too.
    const spawnOpts: SpawnOptions = { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'], detached: USE_PROCESS_GROUP };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, [...args], spawnOpts);
    } catch (err) {
      resolve({ code: null, signal: null, stdout: '', stderr: '', timedOut: false, spawnError: err instanceof Error ? err.message : String(err) });
      return;
    }

    const finish = (result: Omit<BoundedRunResult, 'stdout' | 'stderr' | 'timedOut'>) => {
      if (settled) return;
      settled = true;
      if (termTimer) clearTimeout(termTimer);
      if (killTimer) clearTimeout(killTimer);
      if (drainTimer) clearTimeout(drainTimer);
      // A grandchild may still hold the pipes: stop reading so nothing keeps the event loop alive.
      child.stdout?.destroy();
      child.stderr?.destroy();
      // A spawn failure has no group; anything else may have left descendants behind.
      if (!result.spawnError) reapGroup(child, killGraceMs);
      resolve({ ...result, stdout, stderr, timedOut });
    };

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (c: string) => { stdout = appendCapped(stdout, c, cap); });
    child.stderr?.on('data', (c: string) => { stderr = appendCapped(stderr, c, cap); });
    // Stream errors after destroy are expected and must not crash the process.
    child.stdout?.on('error', () => {});
    child.stderr?.on('error', () => {});

    child.once('error', (err) => {
      finish({ code: null, signal: null, spawnError: err.message });
    });

    child.once('exit', (code, signal) => {
      if (termTimer) clearTimeout(termTimer);
      if (killTimer) clearTimeout(killTimer);
      // Settle on the pipes closing (all output read) or after the drain bound, whichever is first.
      let closed = 0;
      const onClose = () => {
        closed += 1;
        if (closed >= 2) finish({ code, signal });
      };
      if (!child.stdout || child.stdout.destroyed) closed += 1; else child.stdout.once('close', onClose);
      if (!child.stderr || child.stderr.destroyed) closed += 1; else child.stderr.once('close', onClose);
      if (closed >= 2) { finish({ code, signal }); return; }
      drainTimer = setTimeout(() => finish({ code, signal }), drainMs);
      drainTimer.unref?.();
    });

    termTimer = setTimeout(() => {
      timedOut = true;
      signalTree(child, 'SIGTERM');
      killTimer = setTimeout(() => {
        signalTree(child, 'SIGKILL');
        // If even SIGKILL produces no exit event (zombie reaped elsewhere), settle anyway.
        killTimer = setTimeout(() => finish({ code: null, signal: 'SIGKILL' }), killGraceMs);
        killTimer.unref?.();
      }, killGraceMs);
      killTimer.unref?.();
    }, opts.timeoutMs);
    termTimer.unref?.();
  });
}
