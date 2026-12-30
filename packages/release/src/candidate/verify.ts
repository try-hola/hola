import { checkRef } from '../artifacts/check';
import type { Fetch } from '../artifacts/check';
import { canonicalFingerprint } from './fingerprint';
import { UNRESOLVED_DIGEST_REASON } from './freeze';
import { recordRefs } from './types';
import type { Bundle, CandidateFreeze, RecordRef, VerifiedRef } from './types';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}
export type Runner = (argv: string[]) => Promise<RunResult>;

export interface VerifyDeps {
  run: Runner;
  fetch: Fetch;
  /** `YYYY-MM-DD`, supplied by the caller: this module never reads the clock. */
  checkedOn: string;
  /** The exact command recorded into the record. */
  command: string;
}

const MUTATING_WORDS = new Set([
  'push',
  'tag',
  'release',
  'delete',
  'create',
  'edit',
  'merge',
  'fetch',
  'pull',
  'clone',
  'commit',
]);
const WRITE_FLAGS = new Set(['-f', '-F', '--field', '--raw-field', '--input']);

/**
 * Read-only allow-list for the command runner (FR-014). Only `git ls-remote` and `gh api` GETs
 * are accepted; anything that could tag, push, release or change a setting throws.
 */
export function assertReadOnly(argv: string[]): void {
  const [bin, sub] = argv;
  if (!((bin === 'git' && sub === 'ls-remote') || (bin === 'gh' && sub === 'api'))) {
    throw new Error(`refusing to run ${argv.join(' ')}: only \`git ls-remote\` and \`gh api\` (GET) are allowed`);
  }
  argv.forEach((a, i) => {
    if (MUTATING_WORDS.has(a)) throw new Error(`refusing to run ${argv.join(' ')}: \`${a}\` is not read-only`);
    if (WRITE_FLAGS.has(a))
      throw new Error(`refusing to run ${argv.join(' ')}: \`${a}\` turns a gh api call into a write`);
    if ((a === '-X' || a === '--method') && String(argv[i + 1]).toUpperCase() !== 'GET') {
      throw new Error(`refusing to run ${argv.join(' ')}: only GET is allowed`);
    }
    const joined = /^(?:--method=|-X)(.+)$/.exec(a);
    if (joined && joined[1]!.toUpperCase() !== 'GET')
      throw new Error(`refusing to run ${argv.join(' ')}: only GET is allowed`);
    if (/^(?:--field|--raw-field|--input)=/.test(a))
      throw new Error(`refusing to run ${argv.join(' ')}: \`${a}\` turns a gh api call into a write`);
  });
}

async function readOnly(run: Runner, argv: string[]): Promise<RunResult> {
  assertReadOnly(argv);
  return run(argv);
}

const brief = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, 200);
const NOT_FOUND = /HTTP 404|Not Found/i;

interface Remote {
  ok: boolean;
  tips: Set<string>;
  tags: Set<string>;
  /** The commit each tag names: the peeled `^{}` line for an annotated tag, else the tag line. */
  tagCommits: Map<string, string>;
  error: string;
}

async function lsRemote(run: Runner): Promise<Remote> {
  try {
    const r = await readOnly(run, ['git', 'ls-remote', 'https://github.com/try-hola/hola']);
    if (r.code !== 0)
      return {
        ok: false,
        tips: new Set(),
        tags: new Set(),
        tagCommits: new Map(),
        error: brief(r.stderr || `git ls-remote exited ${r.code}`),
      };
    const tips = new Set<string>();
    const tags = new Set<string>();
    const tagCommits = new Map<string, string>();
    const peeled = new Set<string>();
    for (const line of r.stdout.split('\n')) {
      const [sha, ref] = line.split(/\s+/);
      if (!sha || !ref) continue;
      tips.add(sha);
      const m = /^refs\/tags\/(.+?)(\^\{\})?$/.exec(ref);
      if (m) {
        tags.add(m[1]!);
        if (m[2]) {
          tagCommits.set(m[1]!, sha);
          peeled.add(m[1]!);
        } else if (!peeled.has(m[1]!)) tagCommits.set(m[1]!, sha);
      }
    }
    return { ok: true, tips, tags, tagCommits, error: '' };
  } catch (e) {
    return { ok: false, tips: new Set(), tags: new Set(), tagCommits: new Map(), error: brief((e as Error).message) };
  }
}

async function ghCommit(run: Runner, repo: string, sha: string): Promise<Pick<VerifiedRef, 'result' | 'detail'>> {
  try {
    const r = await readOnly(run, ['gh', 'api', `repos/${repo}/commits/${sha}`, '--jq', '.sha']);
    if (r.code === 0) return { result: 'present' };
    const text = `${r.stderr} ${r.stdout}`;
    if (NOT_FOUND.test(text) || /No commit found/i.test(text)) return { result: 'missing', detail: brief(text) };
    return { result: 'unverified', detail: brief(text || `gh api exited ${r.code}`) };
  } catch (e) {
    return { result: 'unverified', detail: brief((e as Error).message) };
  }
}

/**
 * Resolves every ref the record names and returns the record with `verification` filled. A
 * lookup that cannot run is `unverified`, never `present`; the remote is the only authority.
 *
 * Digests: a bundle whose digest is still null is pinned to what its tag resolves to now, and
 * because the digest is part of the identity that changes the fingerprint (a draft becomes a
 * candidate that names its artifacts). A digest the record already pins is never rewritten: a
 * tag that now resolves to anything else is `missing`, so evidence bound to the fingerprint can
 * never silently start to describe a different artifact. Re-verifying a pinned record leaves the
 * fingerprint unchanged.
 */
export async function verifyCandidate(record: CandidateFreeze, deps: VerifyDeps): Promise<CandidateFreeze> {
  const remote = await lsRemote(deps.run);
  const results: VerifiedRef[] = [];
  const digests = new Map<string, string>();
  const pinned = new Map<string, string>();
  for (const b of record.catalog.bundles) if (b.digest !== null) pinned.set(b.oci, b.digest);

  const lookup = async (r: RecordRef): Promise<Pick<VerifiedRef, 'result' | 'detail'>> => {
    if (r.kind === 'tag') {
      const tag = r.ref.slice('try-hola/hola:'.length);
      if (!remote.ok) return { result: 'unverified', detail: remote.error };
      if (!remote.tags.has(tag)) return { result: 'missing', detail: `no tag ${tag} on the remote` };
      // The pre-release the record is frozen on must be the frozen commit, or its evidence is about other bits.
      if (record.buildTag === tag && remote.tagCommits.get(tag) !== record.platform.commit) {
        return {
          result: 'missing',
          detail: `tag ${tag} names ${remote.tagCommits.get(tag) ?? 'an unknown commit'}, not the frozen commit ${record.platform.commit}`,
        };
      }
      return { result: 'present' };
    }
    if (r.kind === 'commit') {
      const [repo, sha] = r.ref.split('@') as [string, string];
      if (repo === 'try-hola/hola' && remote.ok && remote.tips.has(sha)) return { result: 'present' };
      return ghCommit(deps.run, repo, sha);
    }
    try {
      const ev = await checkRef(deps.fetch, r.ref);
      if (ev.manifestStatus === 200 && ev.digest) {
        const at = r.ref.lastIndexOf('@');
        const expected = r.expect ?? pinned.get(r.ref) ?? (at > 0 ? r.ref.slice(at + 1) : null);
        if (expected !== null && expected !== ev.digest) {
          return { result: 'missing', detail: `resolves to ${ev.digest}, but the record pins ${expected}` };
        }
        digests.set(r.ref, ev.digest);
        return { result: 'present' };
      }
      if (ev.manifestStatus === 404) return { result: 'missing', detail: 'manifest HTTP 404' };
      return {
        result: 'unverified',
        detail: ev.manifestStatus === 0 ? 'anonymous token request failed' : `manifest HTTP ${ev.manifestStatus}`,
      };
    } catch (e) {
      return { result: 'unverified', detail: brief((e as Error).message) };
    }
  };

  for (const r of recordRefs(record)) {
    const res = await lookup(r);
    results.push({ ref: r.ref, kind: r.kind, result: res.result, ...(res.detail ? { detail: res.detail } : {}) });
  }

  const bundles = record.catalog.bundles.map((b) => {
    const d = b.digest === null ? digests.get(b.oci) : undefined;
    if (d) {
      const resolved: Bundle = { ...b, digest: d };
      delete resolved.digestReason;
      return resolved;
    }
    return b.digest === null ? { ...b, digestReason: b.digestReason ?? UNRESOLVED_DIGEST_REASON } : b;
  });
  const next: CandidateFreeze = { ...record, catalog: { ...record.catalog, bundles } };
  return {
    ...next,
    fingerprint: canonicalFingerprint(next),
    verification: {
      checkedOn: deps.checkedOn,
      command: deps.command,
      refs: results.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0)),
    },
  };
}

/** Default runner: spawns the process, never through a shell. */
export const spawnRunner: Runner = async (argv) => {
  const proc = Bun.spawn(argv, { stdout: 'pipe', stderr: 'pipe', timeout: 60_000 });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
};
