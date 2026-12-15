import { BaselineRefError } from './types';
import type { Presence, Probe, RefRow } from './types';

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run git with an argv array (never a shell string). */
export async function git(cwd: string, args: string[]): Promise<GitResult> {
  const proc = Bun.spawn(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GIT_TERMINOLOGY_PROMPT: '0' } });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout: stdout.trimEnd(), stderr: stderr.trimEnd(), };
}

async function gitOk(cwd: string, args: string[]): Promise<string> {
  const r = await git(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed (${r.code}): ${r.stderr}`);
  return r.stdout;
}

export async function gitVersion(cwd: string): Promise<string> {
  return (await gitOk(cwd, ['--version'])).replace(/^git version\s+/, '');
}

const FETCH_HINT = 'git fetch --tags --unshallow origin  (or: git fetch origin --tags, in a full clone)';

/** Refuse shallow clones: ancestry and ahead/behind counts would be silently wrong. */
export async function assertFullHistory(cwd: string): Promise<void> {
  const shallow = await gitOk(cwd, ['rev-parse', '--is-shallow-repository']);
  if (shallow === 'true') {
    throw new BaselineRefError(`repository is a shallow clone; baseline needs full history. Run: ${FETCH_HINT}`);
  }
}

export interface Semver {
  major: number;
  minor: number;
  patch: number;
  pre: string[];
}

export function parseSemver(v: string): Semver | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v);
  if (!m) return null;
  return { major: +m[1]!, minor: +m[2]!, patch: +m[3]!, pre: m[4] ? m[4].split('.') : [] };
}

export function compareSemver(a: string, b: string): number {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) return a.localeCompare(b);
  for (const k of ['major', 'minor', 'patch'] as const) if (x[k] !== y[k]) return x[k] - y[k];
  if (x.pre.length === 0 && y.pre.length === 0) return 0;
  if (x.pre.length === 0) return 1;
  if (y.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) {
      if (+p !== +q) return +p - +q;
    } else if (pn !== qn) return pn ? -1 : 1;
    else if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

export interface RefSpec {
  name: string;
  /** What to pass to git to address the ref. */
  rev: string;
  kind: RefRow['kind'];
}

/** Discover main, latest stable/prerelease `cli-v*` tag, and every `release/*` branch. */
export async function discoverRefs(cwd: string): Promise<{ defaultBranch: string; refs: RefSpec[] }> {
  await assertFullHistory(cwd);
  const hasRef = async (rev: string) => (await git(cwd, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])).code === 0;
  let mainRev = '';
  for (const c of ['main', 'origin/main']) if (await hasRef(c)) { mainRev = c; break; }
  if (!mainRev) throw new BaselineRefError(`ref "main" not found locally. Run: ${FETCH_HINT}`);

  const tags = (await gitOk(cwd, ['tag', '--list', 'cli-v*'])).split('\n').filter(Boolean);
  const versions = tags
    .map((t) => ({ tag: t, v: t.slice('cli-v'.length) }))
    .filter((x) => parseSemver(x.v))
    .sort((a, b) => compareSemver(a.v, b.v));
  const stable = versions.filter((x) => !x.v.includes('-'));
  const pre = versions.filter((x) => x.v.includes('-'));
  const refs: RefSpec[] = [{ name: 'main', rev: mainRev, kind: 'branch' }];
  const latestStable = stable.at(-1);
  if (!latestStable) throw new BaselineRefError(`no stable cli-v* tag found locally. Run: ${FETCH_HINT}`);
  refs.push({ name: latestStable.tag, rev: `refs/tags/${latestStable.tag}`, kind: 'stable-tag' });
  const latestPre = pre.at(-1);
  if (latestPre) refs.push({ name: latestPre.tag, rev: `refs/tags/${latestPre.tag}`, kind: 'prerelease-tag' });

  const branchLines = (await gitOk(cwd, ['for-each-ref', '--format=%(refname)', 'refs/heads/release/', 'refs/remotes/origin/release/']))
    .split('\n')
    .filter(Boolean);
  const seen = new Set<string>();
  for (const full of branchLines.sort()) {
    const name = full.replace(/^refs\/(heads|remotes\/origin)\//, '');
    if (seen.has(name)) continue;
    seen.add(name);
    refs.push({ name, rev: full, kind: 'branch' });
  }
  return { defaultBranch: 'main', refs };
}

export async function cliVersionAt(cwd: string, rev: string): Promise<string> {
  const r = await git(cwd, ['show', `${rev}:packages/cli/package.json`]);
  if (r.code !== 0) return 'unknown';
  try {
    return (JSON.parse(r.stdout) as { version?: string }).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Measure one ref: sha, packages/cli version, commit date, ahead/behind main. */
export async function measureRef(cwd: string, spec: RefSpec, mainRev: string): Promise<RefRow> {
  const sha = await gitOk(cwd, ['rev-parse', `${spec.rev}^{commit}`]);
  const date = await gitOk(cwd, ['log', '-1', '--format=%cI', sha]);
  const counts = (await gitOk(cwd, ['rev-list', '--left-right', '--count', `${mainRev}...${sha}`])).split(/\s+/).map(Number);
  return {
    name: spec.name,
    kind: spec.kind,
    sha,
    version: await cliVersionAt(cwd, sha),
    date,
    behindMain: counts[0] ?? 0,
    aheadOfMain: counts[1] ?? 0,
  };
}

/** Evaluate one probe at one ref. Never throws on absence; absence is `present: false`. */
export async function probeAt(cwd: string, rev: string, probe: Probe): Promise<Presence> {
  if (probe.kind === 'tree') {
    const r = await git(cwd, ['cat-file', '-e', `${rev}:${probe.path}`]);
    return { present: r.code === 0, method: 'tree', detail: `${probe.path} ${r.code === 0 ? 'exists' : 'absent'} in tree` };
  }
  if (probe.kind === 'commit') {
    const r = await git(cwd, ['merge-base', '--is-ancestor', probe.sha, rev]);
    return { present: r.code === 0, method: 'ancestry', detail: `${probe.sha.slice(0, 12)} ${r.code === 0 ? 'is' : 'is not'} an ancestor` };
  }
  const r = await git(cwd, ['grep', '-q', '-F', '-e', probe.grep, rev, '--', probe.path]);
  return { present: r.code === 0, method: 'symbol', detail: `"${probe.grep}" ${r.code === 0 ? 'found' : 'not found'} in ${probe.path}` };
}
