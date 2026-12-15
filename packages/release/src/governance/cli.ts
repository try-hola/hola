import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defaultRunner, probeRepo } from './controls';
import type { GhRunner, RepoGovernance } from './controls';

export interface Governance {
  schemaVersion: 1;
  checkedAt: string;
  checker: { command: string };
  repos: RepoGovernance[];
}

export interface CheckDeps {
  run: GhRunner;
  /** Resolves true when `gh` is authenticated. */
  authed: () => Promise<boolean>;
  now: () => string;
  write: (path: string, content: string) => void;
}

export async function governanceCheck(repos: string[], out: string, deps: CheckDeps): Promise<{ code: number; message: string }> {
  if (!(await deps.authed())) return { code: 1, message: 'gh is not authenticated (run `gh auth login`); nothing written' };
  const results: RepoGovernance[] = [];
  try {
    for (const r of repos) results.push(await probeRepo(deps.run, r));
  } catch (e) {
    return { code: 1, message: `governance check failed: ${(e as Error).message}; nothing written` };
  }
  const doc: Governance = {
    schemaVersion: 1,
    checkedAt: deps.now(),
    checker: { command: `bun run --cwd packages/release governance check ${repos.map((r) => `--repo ${r}`).join(' ')}` },
    repos: results,
  };
  deps.write(out, JSON.stringify(doc, null, 2) + '\n');
  return { code: 0, message: `governance written to ${out}` };
}

/**
 * `gh auth status` is authoritative for a logged-in user. Token-injected environments
 * (GH_TOKEN behind a proxy) can fail it while REST works, so fall back to the rate limit:
 * an authenticated token gets far more than the 60 requests/hour of an anonymous caller.
 */
async function ghAuthed(): Promise<boolean> {
  const status = Bun.spawn(['gh', 'auth', 'status'], { stdout: 'pipe', stderr: 'pipe' });
  if ((await status.exited) === 0) return true;
  const rl = Bun.spawn(['gh', 'api', '-X', 'GET', 'rate_limit', '--jq', '.resources.core.limit'], { stdout: 'pipe', stderr: 'pipe' });
  const [out, code] = await Promise.all([new Response(rl.stdout).text(), rl.exited]);
  return code === 0 && Number(out.trim()) > 60;
}

export async function main(argv: string[]): Promise<number> {
  if (argv[0] !== 'check') {
    console.error('usage: governance check --repo <owner/name>... [--out <file>]');
    return 2;
  }
  const repos: string[] = [];
  let out = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../docs/release/governance.json');
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--repo') repos.push(argv[++i] ?? '');
    else if (argv[i] === '--out') out = resolve(argv[++i] ?? '');
  }
  if (repos.length === 0 || repos.some((r) => !/^[\w.-]+\/[\w.-]+$/.test(r))) {
    console.error('governance: at least one valid --repo <owner/name> is required');
    return 2;
  }
  const res = await governanceCheck(repos, out, {
    run: defaultRunner,
    authed: ghAuthed,
    now: () => new Date().toISOString(),
    write: (p, c) => {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, c);
    },
  });
  (res.code === 0 ? console.log : console.error)(res.message);
  return res.code;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
