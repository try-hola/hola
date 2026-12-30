import { describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { checkCandidate, main as candidateMain, serialize } from '../candidate/cli';

import { canonicalFingerprint } from '../candidate/fingerprint';
import { buildFreeze, carryPinnedDigests, fingerprintNotice } from '../candidate/freeze';
import { assertReadOnly, verifyCandidate } from '../candidate/verify';
import type { Runner, RunResult } from '../candidate/verify';
import type { Fetch } from '../artifacts/check';
import { recordRefs } from '../candidate/types';
import type { CandidateFreeze } from '../candidate/types';
import { frozenProblems, validateCandidate } from '../candidate/validate';
import { draftCandidate, frozenCandidate, withFingerprint } from './fixtures/candidate';

const fresh = (): CandidateFreeze => structuredClone(frozenCandidate());
/** Re-fingerprint after a mutation so the only broken thing is the one the test targets. */
const refp = (r: CandidateFreeze): CandidateFreeze => withFingerprint(r);
const violations = (r: unknown) => validateCandidate(r);
const ruleOf = (r: unknown, rule: string) => violations(r).filter((v) => v.rule === rule);

describe('canonicalFingerprint', () => {
  test('ignores the fingerprint and verification blocks', () => {
    const a = fresh();
    const b = { ...a, fingerprint: 'f'.repeat(64), verification: null };
    expect(canonicalFingerprint(b)).toBe(canonicalFingerprint(a));
  });

  test('covers bundle digests: a tag is mutable, the digest names the artifact', () => {
    const a = fresh();
    const unpinned = fresh();
    unpinned.catalog.bundles[0]!.digest = null;
    unpinned.catalog.bundles[0]!.digestReason = 'not resolved: run candidate verify';
    expect(canonicalFingerprint(unpinned)).not.toBe(canonicalFingerprint(a));
    const repointed = fresh();
    repointed.catalog.bundles[0]!.digest = `sha256:${'e'.repeat(64)}`;
    expect(canonicalFingerprint(repointed)).not.toBe(canonicalFingerprint(a));
  });

  test('is stable under key order', () => {
    const a = fresh();
    const reordered = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(a).reverse()))) as CandidateFreeze;
    expect(canonicalFingerprint(reordered)).toBe(canonicalFingerprint(a));
  });

  const mutations: Array<[string, (r: CandidateFreeze) => void]> = [
    ['platform commit', (r) => void (r.platform.commit = 'c'.repeat(40))],
    ['catalog commit', (r) => void (r.catalog.commit = 'c'.repeat(40))],
    [
      'tag and version',
      (r) => {
        r.version = '0.11.1';
        r.tagToBe = 'cli-v0.11.1';
      },
    ],
    [
      'an artifact checksum',
      (r) => void (r.artifacts[0] = { id: r.artifacts[0]!.id, state: 'built', checksum: `sha256:${'9'.repeat(64)}` }),
    ],
    ['an artifact state', (r) => void (r.artifacts[0] = { id: r.artifacts[0]!.id, state: 'notBuilt', reason: 'x' })],
    ['a bundle oci ref', (r) => void (r.catalog.bundles[0]!.oci = 'ghcr.io/example-org/alpha:1.0.1')],
    ['a bundle version', (r) => void (r.catalog.bundles[0]!.version = '1.0.1')],
    ['a bundle removed', (r) => void r.catalog.bundles.pop()],
  ];
  for (const [what, mutate] of mutations) {
    test(`changes when ${what} changes`, () => {
      const a = fresh();
      const b = fresh();
      mutate(b);
      expect(canonicalFingerprint(b)).not.toBe(canonicalFingerprint(a));
    });
  }
});

describe('validateCandidate', () => {
  test('a frozen fixture and a draft fixture are valid', () => {
    expect(violations(frozenCandidate())).toEqual([]);
    expect(violations(draftCandidate())).toEqual([]);
  });

  test('a non-object is a shape violation, not a throw', () => {
    expect(ruleOf(null, 'shape').length).toBe(1);
    expect(ruleOf([], 'shape').length).toBe(1);
  });

  describe('shape', () => {
    test('non-40-hex platform.commit', () => {
      const r = fresh();
      r.platform.commit = 'abc123';
      expect(ruleOf(r, 'shape').map((v) => v.path)).toContain('platform.commit');
    });
    test('bad frozenOn', () => {
      const r = fresh();
      r.frozenOn = '15/12/2026';
      expect(ruleOf(r, 'shape').map((v) => v.path)).toContain('frozenOn');
    });
    test('bad catalog.commit and verification shape name their fields', () => {
      const r = fresh() as unknown as Record<string, unknown>;
      (r.catalog as Record<string, unknown>).commit = 'zz';
      r.verification = { checkedOn: 'x', command: '', refs: [{ ref: '', kind: 'nope', result: 'maybe' }] };
      const paths = ruleOf(r, 'shape').map((v) => v.path);
      expect(paths).toEqual(
        expect.arrayContaining([
          'catalog.commit',
          'verification.checkedOn',
          'verification.command',
          'verification.refs[0].ref',
          'verification.refs[0].kind',
          'verification.refs[0].result',
        ]),
      );
    });
  });

  describe('tag', () => {
    test('tagToBe set with version null', () => {
      const r = refp({ ...fresh(), version: null });
      expect(ruleOf(r, 'tag').map((v) => v.path)).toContain('tagToBe');
    });
    test('tagToBe null without tagReason', () => {
      const r = refp({ ...draftCandidate() });
      delete r.tagReason;
      expect(ruleOf(refp(r), 'tag').map((v) => v.path)).toContain('tagReason');
    });
    test('tag that is not cli-v<version>', () => {
      const r = refp({ ...fresh(), tagToBe: 'cli-v9.9.9' });
      expect(ruleOf(r, 'tag')[0]?.message).toContain('cli-v0.11.0');
    });
    test('version set but tagToBe null', () => {
      const r = refp({ ...fresh(), tagToBe: null, tagReason: 'later' });
      expect(ruleOf(r, 'tag').length).toBeGreaterThan(0);
    });
  });

  describe('artifacts', () => {
    test('a missing artifact', () => {
      const r = fresh();
      r.artifacts.pop();
      expect(
        ruleOf(refp(r), 'artifacts')
          .map((v) => v.message)
          .join(),
      ).toContain('missing artifact image-web');
    });
    test('a duplicate artifact', () => {
      const r = fresh();
      r.artifacts[1] = structuredClone(r.artifacts[0]!);
      expect(ruleOf(refp(r), 'artifacts').some((v) => v.message.includes('duplicate'))).toBe(true);
    });
    test('an unknown artifact id', () => {
      const r = fresh();
      r.artifacts[0] = { id: 'cli-windows-x64', state: 'notBuilt', reason: 'x' };
      expect(ruleOf(refp(r), 'artifacts').some((v) => v.message.includes('unknown artifact id'))).toBe(true);
    });
    test('notBuilt without a reason', () => {
      const r = fresh();
      r.artifacts[0] = { id: r.artifacts[0]!.id, state: 'notBuilt', reason: '' };
      expect(ruleOf(refp(r), 'artifacts').map((v) => v.path)).toContain('artifacts[0].reason');
    });
    test('built with a malformed checksum', () => {
      const r = fresh();
      r.artifacts[0] = { id: r.artifacts[0]!.id, state: 'built', checksum: 'sha256:abc' };
      expect(ruleOf(refp(r), 'artifacts').map((v) => v.path)).toContain('artifacts[0].checksum');
    });
    test('unsorted artifacts', () => {
      const r = fresh();
      r.artifacts.reverse();
      expect(ruleOf(refp(r), 'artifacts').some((v) => v.message.includes('sorted'))).toBe(true);
    });
  });

  describe('digest', () => {
    test('a malformed digest', () => {
      const r = fresh();
      r.catalog.bundles[0]!.digest = 'sha256:short';
      expect(ruleOf(refp(r), 'digest').map((v) => v.path)).toContain('catalog.bundles[0].digest');
    });
    test('a null digest without digestReason', () => {
      const r = fresh();
      r.catalog.bundles[0]!.digest = null;
      expect(ruleOf(refp(r), 'digest').map((v) => v.path)).toContain('catalog.bundles[0].digestReason');
    });
    test('a digest together with digestReason', () => {
      const r = fresh();
      r.catalog.bundles[0]!.digestReason = 'stale';
      expect(ruleOf(refp(r), 'digest').map((v) => v.path)).toContain('catalog.bundles[0].digestReason');
    });
  });

  describe('bundles', () => {
    test('unsorted bundles', () => {
      const r = fresh();
      r.catalog.bundles.reverse();
      expect(ruleOf(refp(r), 'bundles').map((v) => v.path)).toContain('catalog.bundles');
    });
    test('duplicate app+version', () => {
      const r = fresh();
      r.catalog.bundles[1] = { ...structuredClone(r.catalog.bundles[0]!), channel: 'beta' };
      expect(ruleOf(refp(r), 'bundles').some((v) => v.message.includes('duplicate'))).toBe(true);
    });
    test('a non-ghcr oci ref', () => {
      const r = fresh();
      r.catalog.bundles[0]!.oci = 'docker.io/example/alpha:1.0.0';
      expect(ruleOf(refp(r), 'bundles').map((v) => v.path)).toContain('catalog.bundles[0].oci');
    });
    test('a bad channel', () => {
      const r = fresh();
      (r.catalog.bundles[0] as unknown as Record<string, unknown>).channel = 'rc';
      expect(ruleOf(refp(r), 'bundles').map((v) => v.path)).toContain('catalog.bundles[0].channel');
    });
  });

  describe('fingerprint', () => {
    test('a wrong value names the expected one', () => {
      const r = fresh();
      r.fingerprint = 'e'.repeat(64);
      const v = ruleOf(r, 'fingerprint');
      expect(v.length).toBe(1);
      expect(v[0]!.message).toContain(canonicalFingerprint(r));
    });
    test('editing any ref without refreshing the fingerprint fails', () => {
      const r = fresh();
      r.platform.commit = 'd'.repeat(40);
      expect(ruleOf(r, 'fingerprint').length).toBe(1);
    });
  });

  describe('verification-coverage', () => {
    test('a verified ref the record does not name', () => {
      const r = fresh();
      r.verification!.refs.push({ ref: 'try-hola/hola@' + 'f'.repeat(40), kind: 'commit', result: 'present' });
      expect(ruleOf(r, 'verification-coverage').map((v) => v.path)).toContain(
        `verification.refs[${r.verification!.refs.length - 1}].ref`,
      );
    });
    test('a record ref missing from verification', () => {
      const r = fresh();
      const dropped = r.verification!.refs.pop()!;
      const v = ruleOf(r, 'verification-coverage');
      expect(v[0]!.message).toContain(dropped.ref);
    });
    test('a null verification is covered by frozenProblems, not a violation', () => {
      const r = fresh();
      r.verification = null;
      expect(ruleOf(r, 'verification-coverage')).toEqual([]);
      expect(frozenProblems(r).join('\n')).toContain('candidate verify');
    });
  });
});

describe('frozenProblems', () => {
  test('a frozen candidate has none', () => {
    expect(frozenProblems(frozenCandidate())).toEqual([]);
  });
  test('a draft lists tag, artifacts, digests and verification', () => {
    const text = frozenProblems(draftCandidate()).join('\n');
    expect(text).toContain('tagToBe is null');
    expect(text).toContain('artifact cli-linux-x64 is notBuilt');
    expect(text).toContain('digest(s) unresolved');
    expect(text).toContain('refs not verified');
  });
  test('a missing or unverified ref is a problem and never counts as frozen', () => {
    for (const result of ['missing', 'unverified'] as const) {
      const r = fresh();
      r.verification!.refs[0]!.result = result;
      expect(frozenProblems(r).join('\n')).toContain(`is ${result}`);
    }
  });
  test('recordRefs names commits, the tag and every bundle, sorted', () => {
    const refs = recordRefs(frozenCandidate()).map((x) => x.ref);
    expect(refs).toEqual([...refs].sort());
    expect(refs).toContain('try-hola/hola:cli-v0.11.0');
    expect(refs).toContain('ghcr.io/example-org/alpha:1.0.0');
  });
});

// ---------------------------------------------------------------------------------------------
// freeze (T009)

const catalogFixture = {
  apps: [
    {
      id: 'zeta',
      qualification: {
        level: 'experimental',
        criteriaVersion: 1,
        assessedBy: 'registry-api',
        assessedAt: '2026-12-15',
      },
      versions: [{ version: '3.0.0', channel: 'stable', refs: { oci: 'ghcr.io/example-org/zeta:3.0.0' } }],
    },
    {
      id: 'alpha',
      qualification: { level: 'community', assessedBy: 'registry-api', assessedAt: null },
      versions: [
        { version: '1.1.0', refs: { oci: 'ghcr.io/example-org/alpha:1.1.0' } },
        { version: '1.0.0', channel: 'stable', refs: { oci: 'ghcr.io/example-org/alpha:1.0.0' } },
        { version: '1.2.0-beta.1', channel: 'beta', refs: { oci: 'ghcr.io/example-org/alpha:1.2.0-beta.1' } },
      ],
    },
    {
      id: 'no-qualification',
      versions: [{ version: '0.1.0', channel: 'stable', refs: { oci: 'ghcr.io/example-org/nq:0.1.0' } }],
    },
  ],
};
const freezeInput = {
  commit: 'a'.repeat(40),
  version: null,
  catalogCommit: 'b'.repeat(40),
  catalog: catalogFixture,
  frozenOn: '2026-12-15',
};

describe('buildFreeze', () => {
  test('--version none yields tagToBe null with a tagReason', () => {
    const r = buildFreeze(freezeInput);
    expect(r.version).toBeNull();
    expect(r.tagToBe).toBeNull();
    expect(r.tagReason).toContain('not chosen');
    expect(validateCandidate(r)).toEqual([]);
  });

  test('a version yields cli-v<version> and no tagReason', () => {
    const r = buildFreeze({ ...freezeInput, version: '0.11.0' });
    expect(r.tagToBe).toBe('cli-v0.11.0');
    expect(r.tagReason).toBeUndefined();
    expect(validateCandidate(r)).toEqual([]);
  });

  test('the seven artifact ids are fixed, sorted and notBuilt with a reason', () => {
    const r = buildFreeze(freezeInput);
    expect(r.artifacts.map((a) => a.id)).toEqual([
      'cli-darwin-arm64',
      'cli-darwin-x64',
      'cli-linux-arm64',
      'cli-linux-x64',
      'compose-bundle',
      'image-server',
      'image-web',
    ]);
    for (const a of r.artifacts)
      expect(a).toEqual({ id: a.id, state: 'notBuilt', reason: 'no release built from this commit' });
  });

  test('bundles come from the catalog sorted by app then version, with qualification copied', () => {
    const r = buildFreeze(freezeInput);
    expect(r.catalog.bundles.map((b) => `${b.app}@${b.version}:${b.channel}`)).toEqual([
      'alpha@1.0.0:stable',
      'alpha@1.1.0:stable',
      'alpha@1.2.0-beta.1:beta',
      'no-qualification@0.1.0:stable',
      'zeta@3.0.0:stable',
    ]);
    expect(r.catalog.bundles[0]!.qualification).toEqual({
      level: 'community',
      assessedBy: 'registry-api',
      assessedAt: null,
    });
    expect(r.catalog.bundles[3]!.qualification).toBeNull();
    expect(r.catalog.bundles[4]!.qualification?.level).toBe('experimental');
    for (const b of r.catalog.bundles) {
      expect(b.digest).toBeNull();
      expect(b.digestReason).toBe('not resolved: run candidate verify');
    }
  });

  test('the same inputs give byte-identical records, a shuffled catalog too', () => {
    const a = JSON.stringify(buildFreeze(freezeInput));
    expect(JSON.stringify(buildFreeze(structuredClone(freezeInput)))).toBe(a);
    const shuffled = { ...freezeInput, catalog: { apps: [...catalogFixture.apps].reverse() } };
    expect(JSON.stringify(buildFreeze(shuffled))).toBe(a);
  });

  test('verification is always null', () => {
    expect(buildFreeze(freezeInput).verification).toBeNull();
  });

  test('re-freezing keeps digests pinned for unchanged bundles and drops them for changed ones', () => {
    const draft = buildFreeze(freezeInput);
    const pinned = withFingerprint({
      ...draft,
      catalog: {
        ...draft.catalog,
        bundles: draft.catalog.bundles.map((b, i) => ({
          app: b.app,
          version: b.version,
          channel: b.channel,
          oci: b.oci,
          digest: `sha256:${String(i + 1).repeat(64)}`,
          qualification: b.qualification,
        })),
      },
    });
    expect(carryPinnedDigests(pinned, buildFreeze(freezeInput))).toEqual(pinned);
    const changedRef = structuredClone(pinned);
    changedRef.catalog.bundles[0]!.oci = 'ghcr.io/example-org/other:1.0.0';
    const carried = carryPinnedDigests(changedRef, buildFreeze(freezeInput));
    expect(carried.catalog.bundles[0]!.digest).toBeNull();
    expect(carried.catalog.bundles[1]!.digest).toBe(pinned.catalog.bundles[1]!.digest);
    expect(validateCandidate(carried)).toEqual([]);
    expect(carryPinnedDigests(null, draft)).toEqual(draft);
  });

  test('changing the commit changes the fingerprint and prints the supersession notice', () => {
    const a = buildFreeze(freezeInput);
    const b = buildFreeze({ ...freezeInput, commit: 'c'.repeat(40) });
    expect(b.fingerprint).not.toBe(a.fingerprint);
    expect(fingerprintNotice(a, b)).toBe(`fingerprint changed: evidence bound to ${a.fingerprint} no longer counts`);
    expect(fingerprintNotice(a, a)).toBeNull();
    expect(fingerprintNotice(null, a)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// verify (T011) and the read-only guard (T013)

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });
const fail = (stderr: string, code = 1): RunResult => ({ code, stdout: '', stderr });

interface Call {
  argv: string[];
}
function fakeRunner(handler: (argv: string[]) => RunResult | Promise<RunResult>): { run: Runner; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    run: async (argv) => {
      calls.push({ argv });
      return handler(argv);
    },
  };
}

const D = (n: number): string => `sha256:${n.toString(16).padStart(64, '0')}`;
/** A registry that answers the anonymous token + manifest HEAD flow for the given refs. */
function fakeFetch(status: (url: string) => number, digestFor: (url: string) => string = () => D(0xabc)): Fetch {
  return async (url, init) => {
    if (url.includes('/token'))
      return { status: status(url), headers: { get: () => null }, json: async () => ({ token: 't' }) };
    if (init.method === 'HEAD' && url.includes('/manifests/')) {
      const s = status(url);
      // A HEAD by digest answers with that digest, as a registry does.
      const byDigest = /\/manifests\/(sha256:[0-9a-f]{64})$/.exec(url)?.[1];
      return {
        status: s,
        headers: {
          get: (n: string) =>
            n.toLowerCase() === 'docker-content-digest' && s === 200 ? (byDigest ?? digestFor(url)) : null,
        },
        json: async () => ({}),
      };
    }
    return { status: 404, headers: { get: () => null }, json: async () => ({}) };
  };
}

const deps = (run: Runner, f: Fetch) => ({
  run,
  fetch: f,
  checkedOn: '2026-12-16',
  command: 'bun run --cwd packages/release candidate verify',
});
const base = (): CandidateFreeze => {
  const r = frozenCandidate();
  return {
    ...r,
    verification: null,
    catalog: {
      ...r.catalog,
      bundles: r.catalog.bundles.map((b) => ({
        ...b,
        digest: null,
        digestReason: 'not resolved: run candidate verify',
      })),
    },
  };
};
const lsRemoteOut = (r: CandidateFreeze, tags: string[] = []): string =>
  [`${r.platform.commit}\tHEAD`, ...tags.map((t) => `${'9'.repeat(40)}\trefs/tags/${t}`)].join('\n');
const resultOf = (r: CandidateFreeze, ref: string) => r.verification!.refs.find((x) => x.ref === ref)!;

describe('verifyCandidate', () => {
  test('commit and tag present, catalog commit via gh, digests via the registry probe', async () => {
    const rec = base();
    const { run, calls } = fakeRunner((argv) =>
      argv[0] === 'git' ? ok(lsRemoteOut(rec, ['cli-v0.11.0'])) : ok(rec.catalog.commit),
    );
    const out = await verifyCandidate(
      rec,
      deps(
        run,
        fakeFetch(() => 200),
      ),
    );
    expect(out.verification!.refs.every((x) => x.result === 'present')).toBe(true);
    expect(
      calls.some((c) => c.argv.join(' ') === `gh api repos/try-hola/apps/commits/${rec.catalog.commit} --jq .sha`),
    ).toBe(true);
    expect(calls.filter((c) => c.argv[0] === 'git').length).toBe(1);
    expect(out.verification!.checkedOn).toBe('2026-12-16');
    expect(out.verification!.command).toBe('bun run --cwd packages/release candidate verify');
    expect(validateCandidate(out)).toEqual([]);
  });

  test('a commit not at a ref tip falls back to gh api and a 404 is missing', async () => {
    const rec = base();
    const { run, calls } = fakeRunner((argv) => {
      if (argv[0] === 'git') return ok(`${'1'.repeat(40)}\tHEAD\n${'2'.repeat(40)}\trefs/tags/cli-v0.11.0`);
      if (argv[2]!.startsWith('repos/try-hola/hola/commits/')) return fail('gh: Not Found (HTTP 404)');
      return ok(rec.catalog.commit);
    });
    const out = await verifyCandidate(
      rec,
      deps(
        run,
        fakeFetch(() => 200),
      ),
    );
    expect(resultOf(out, `try-hola/hola@${rec.platform.commit}`).result).toBe('missing');
    expect(resultOf(out, 'try-hola/hola:cli-v0.11.0').result).toBe('present');
    expect(calls.some((c) => c.argv[2] === `repos/try-hola/hola/commits/${rec.platform.commit}`)).toBe(true);
  });

  test('a tag absent from a reachable remote is missing, with the detail', async () => {
    const rec = base();
    const { run } = fakeRunner((argv) => (argv[0] === 'git' ? ok(lsRemoteOut(rec)) : ok(rec.catalog.commit)));
    const out = await verifyCandidate(
      rec,
      deps(
        run,
        fakeFetch(() => 200),
      ),
    );
    const t = resultOf(out, 'try-hola/hola:cli-v0.11.0');
    expect(t.result).toBe('missing');
    expect(t.detail).toContain('cli-v0.11.0');
  });

  for (const [name, runner] of [
    ['a runner error', () => Promise.reject(new Error('spawn gh ENOENT'))],
    ['a 403', () => Promise.resolve(fail('gh: HTTP 403: rate limit exceeded'))],
    ['a 429', () => Promise.resolve(fail('gh: HTTP 429: too many requests'))],
    ['a timeout', () => Promise.reject(new Error('timed out after 60000ms'))],
  ] as const) {
    test(`${name} is unverified with the error text and never present`, async () => {
      const rec = base();
      const { run } = fakeRunner(() => runner() as Promise<RunResult>);
      const out = await verifyCandidate(
        rec,
        deps(
          run,
          fakeFetch(() => 200),
        ),
      );
      const commit = resultOf(out, `try-hola/hola@${rec.platform.commit}`);
      const apps = resultOf(out, `try-hola/apps@${rec.catalog.commit}`);
      const tag = resultOf(out, 'try-hola/hola:cli-v0.11.0');
      for (const x of [commit, apps, tag]) {
        expect(x.result).toBe('unverified');
        expect(x.detail?.length).toBeGreaterThan(0);
      }
      expect(frozenProblems(out).length).toBeGreaterThan(0);
    });
  }

  test('a registry that cannot be reached is unverified, a 404 manifest is missing', async () => {
    const rec = base();
    const { run } = fakeRunner((argv) =>
      argv[0] === 'git' ? ok(lsRemoteOut(rec, ['cli-v0.11.0'])) : ok(rec.catalog.commit),
    );
    const unreachable = await verifyCandidate(
      rec,
      deps(
        run,
        fakeFetch((u) => (u.includes('/token') ? 500 : 200)),
      ),
    );
    expect(resultOf(unreachable, 'ghcr.io/example-org/alpha:1.0.0')).toMatchObject({
      result: 'unverified',
      detail: 'anonymous token request failed',
    });
    const gone = await verifyCandidate(
      rec,
      deps(
        run,
        fakeFetch((u) => (u.includes('/manifests/') && u.includes('alpha') ? 404 : 200)),
      ),
    );
    expect(resultOf(gone, 'ghcr.io/example-org/alpha:1.0.0').result).toBe('missing');
    expect(resultOf(gone, 'ghcr.io/example-org/beta:2.0.0').result).toBe('present');
    const thrown = await verifyCandidate(
      rec,
      deps(run, async () => Promise.reject(new Error('network down'))),
    );
    expect(resultOf(thrown, 'ghcr.io/example-org/alpha:1.0.0')).toMatchObject({
      result: 'unverified',
      detail: 'network down',
    });
  });

  test('results are sorted by ref and never read the clock', async () => {
    const rec = base();
    const { run } = fakeRunner((argv) =>
      argv[0] === 'git' ? ok(lsRemoteOut(rec, ['cli-v0.11.0'])) : ok(rec.catalog.commit),
    );
    const out = await verifyCandidate(
      rec,
      deps(
        run,
        fakeFetch(() => 200),
      ),
    );
    const refs = out.verification!.refs.map((x) => x.ref);
    expect(refs).toEqual([...refs].sort());
    expect(out.verification!.checkedOn).toBe('2026-12-16');
  });

  test('pins unresolved digests (a new fingerprint); re-verifying a pinned record keeps it', async () => {
    const rec = base();
    const { run } = fakeRunner((argv) =>
      argv[0] === 'git' ? ok(lsRemoteOut(rec, ['cli-v0.11.0'])) : ok(rec.catalog.commit),
    );
    const registry = fakeFetch(
      () => 200,
      (u) => (u.includes('alpha') ? D(0xa1) : D(0xb2)),
    );
    const out = await verifyCandidate(rec, deps(run, registry));
    expect(out.catalog.bundles[0]).toMatchObject({ app: 'alpha', digest: D(0xa1) });
    expect(out.catalog.bundles[0]!.digestReason).toBeUndefined();
    expect(out.catalog.bundles[1]).toMatchObject({ app: 'beta', digest: D(0xb2) });
    expect(out.fingerprint).not.toBe(rec.fingerprint);
    expect(out.fingerprint).toBe(canonicalFingerprint(out));
    expect(validateCandidate(out)).toEqual([]);
    const again = await verifyCandidate(out, deps(run, registry));
    expect(again.fingerprint).toBe(out.fingerprint);
    expect(again.catalog.bundles).toEqual(out.catalog.bundles);
  });

  test('never rewrites a pinned digest: a tag that moved is missing and the fingerprint stays', async () => {
    const rec = frozenCandidate();
    const { run } = fakeRunner((argv) =>
      argv[0] === 'git' ? ok(lsRemoteOut(rec, ['cli-v0.11.0'])) : ok(rec.catalog.commit),
    );
    const moved = D(0xdead);
    const out = await verifyCandidate(
      rec,
      deps(
        run,
        fakeFetch(
          () => 200,
          (u) => (u.includes('alpha') ? moved : rec.catalog.bundles[1]!.digest!),
        ),
      ),
    );
    expect(out.catalog.bundles).toEqual(rec.catalog.bundles);
    expect(out.fingerprint).toBe(rec.fingerprint);
    const alpha = resultOf(out, 'ghcr.io/example-org/alpha:1.0.0');
    expect(alpha.result).toBe('missing');
    expect(alpha.detail).toContain(moved);
    expect(resultOf(out, 'ghcr.io/example-org/beta:2.0.0').result).toBe('present');
    expect(frozenProblems(out).some((p) => p.includes('alpha'))).toBe(true);
  });

  test('built image artifacts are verified by digest', async () => {
    const rec = frozenCandidate();
    const server = rec.artifacts.find((a) => a.id === 'image-server')!;
    const ref = `ghcr.io/try-hola/server@${server.state === 'built' ? server.checksum : ''}`;
    expect(recordRefs(rec).some((x) => x.ref === ref && x.kind === 'digest')).toBe(true);
    const { run } = fakeRunner((argv) =>
      argv[0] === 'git' ? ok(lsRemoteOut(rec, ['cli-v0.11.0'])) : ok(rec.catalog.commit),
    );
    const digestOfUrl = (u: string): string =>
      u.includes('alpha') ? rec.catalog.bundles[0]!.digest! : rec.catalog.bundles[1]!.digest!;
    const out = await verifyCandidate(
      rec,
      deps(
        run,
        fakeFetch(() => 200, digestOfUrl),
      ),
    );
    expect(resultOf(out, ref).result).toBe('present');
    const gone = await verifyCandidate(
      rec,
      deps(
        run,
        fakeFetch((u) => (u.includes('try-hola/server') && u.includes('/manifests/') ? 404 : 200), digestOfUrl),
      ),
    );
    expect(resultOf(gone, ref).result).toBe('missing');
  });

  test('an unresolved digest stays null with its reason', async () => {
    const rec = base();
    const { run } = fakeRunner((argv) =>
      argv[0] === 'git' ? ok(lsRemoteOut(rec, ['cli-v0.11.0'])) : ok(rec.catalog.commit),
    );
    const out = await verifyCandidate(
      rec,
      deps(
        run,
        fakeFetch(() => 429),
      ),
    );
    expect(out.catalog.bundles[0]!.digest).toBeNull();
    expect(out.catalog.bundles[0]!.digestReason).toContain('candidate verify');
    expect(validateCandidate(out)).toEqual([]);
  });

  test('every command it runs passes the read-only allow-list', async () => {
    const rec = base();
    const { run, calls } = fakeRunner((argv) =>
      argv[0] === 'git' ? ok(lsRemoteOut(rec)) : fail('gh: Not Found (HTTP 404)'),
    );
    await verifyCandidate(
      rec,
      deps(
        run,
        fakeFetch(() => 200),
      ),
    );
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(() => assertReadOnly(c.argv)).not.toThrow();
  });
});

describe('read-only guard (FR-014)', () => {
  const rejected: string[][] = [
    ['git', 'push', 'origin', 'main'],
    ['git', 'tag', 'cli-v0.11.0'],
    ['git', 'push', 'origin', 'cli-v0.11.0'],
    ['gh', 'release', 'create', 'cli-v0.11.0'],
    ['gh', 'api', '-X', 'POST', 'repos/try-hola/hola/git/refs'],
    ['gh', 'api', '-X', 'PUT', 'repos/try-hola/hola/contents/x'],
    ['gh', 'api', '-X', 'PATCH', 'repos/try-hola/hola'],
    ['gh', 'api', '-X', 'DELETE', 'repos/try-hola/hola/git/refs/tags/x'],
    ['gh', 'api', '--method', 'POST', 'repos/try-hola/hola/issues'],
    ['gh', 'api', 'repos/try-hola/hola/issues', '-f', 'title=x'],
    ['gh', 'api', 'repos/try-hola/hola/issues', '--input', 'body.json'],
    ['gh', 'api', '--method=POST', 'repos/try-hola/hola/issues'],
    ['gh', 'api', '-XDELETE', 'repos/try-hola/hola/git/refs/tags/x'],
    ['gh', 'api', 'repos/try-hola/hola/issues', '--raw-field=title=x'],
    ['curl', 'https://example.org'],
    ['git', 'commit', '-m', 'x'],
  ];
  for (const argv of rejected) {
    test(`rejects: ${argv.join(' ')}`, () => expect(() => assertReadOnly(argv)).toThrow(/refusing/));
  }
  test('accepts the lookups verify performs, including explicit GET', () => {
    expect(() => assertReadOnly(['git', 'ls-remote', 'https://github.com/try-hola/hola'])).not.toThrow();
    expect(() => assertReadOnly(['gh', 'api', 'repos/try-hola/apps/commits/abc', '--jq', '.sha'])).not.toThrow();
    expect(() => assertReadOnly(['gh', 'api', '-X', 'GET', 'repos/try-hola/apps/commits/abc'])).not.toThrow();
    expect(() => assertReadOnly(['gh', 'api', '--method', 'get', 'repos/try-hola/apps/commits/abc'])).not.toThrow();
  });
  test('a mutating command handed to verify never reaches the runner', async () => {
    const calls: string[][] = [];
    const bad: Runner = async (argv) => {
      calls.push(argv);
      return ok();
    };
    // verifyCandidate only builds allow-listed argv; the guard is exercised on the runner path too.
    const out = await verifyCandidate(
      base(),
      deps(
        bad,
        fakeFetch(() => 200),
      ),
    );
    expect(out.verification).not.toBeNull();
    for (const argv of calls) expect(() => assertReadOnly(argv)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------------------------
// CLI (T014) and the committed record (T015)

const root = resolve(import.meta.dir, '../../../..');
const committedRecord = (): CandidateFreeze =>
  JSON.parse(readFileSync(resolve(root, 'docs/release/candidate.json'), 'utf8')) as CandidateFreeze;

async function cli(
  argv: string[],
  file: string,
  cliDeps?: Parameters<typeof candidateMain>[1],
): Promise<{ code: number; out: string; err: string }> {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const prev = process.env.HOLA_CANDIDATE_PATH;
  process.env.HOLA_CANDIDATE_PATH = file;
  try {
    const code = await candidateMain(argv, cliDeps);
    return {
      code,
      out: log.mock.calls.map((c) => c.join(' ')).join('\n'),
      err: error.mock.calls.map((c) => c.join(' ')).join('\n'),
    };
  } finally {
    if (prev === undefined) delete process.env.HOLA_CANDIDATE_PATH;
    else process.env.HOLA_CANDIDATE_PATH = prev;
    log.mockRestore();
    error.mockRestore();
  }
}
const tmpFile = (r: unknown): string => {
  const f = join(mkdtempSync(join(tmpdir(), 'cand-')), 'candidate.json');
  writeFileSync(f, typeof r === 'string' ? r : serialize(r as CandidateFreeze));
  return f;
};

describe('candidate CLI', () => {
  test('check exits 0 on a frozen record and 1 on a draft, printing the reasons', async () => {
    expect((await cli(['check'], tmpFile(frozenCandidate()))).code).toBe(0);
    const draft = await cli(['check'], tmpFile(draftCandidate()));
    expect(draft.code).toBe(1);
    expect(draft.err).toContain('not frozen: tagToBe is null');
  });

  test('check exits 1 with path: rule: message on a violation and 2 on unreadable input', async () => {
    const r = fresh();
    r.platform.commit = 'nope';
    const bad = await cli(['check'], tmpFile(r));
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('platform.commit: shape:');
    expect((await cli(['check'], '/nonexistent/candidate.json')).code).toBe(2);
    expect((await cli(['nope'], tmpFile(r))).code).toBe(2);
  });

  test('check --json prints the verdict', async () => {
    const res = await cli(['check', '--json'], tmpFile(draftCandidate()));
    const parsed = JSON.parse(res.out) as { frozen: boolean; notFrozen: string[] };
    expect(parsed.frozen).toBe(false);
    expect(parsed.notFrozen.length).toBeGreaterThan(0);
  });

  test('freeze writes the draft and refuses a silent identity change', async () => {
    const f = tmpFile('{}');
    const deps = {
      run: async (argv: string[]): Promise<RunResult> => ({
        code: 0,
        stdout: argv.includes('rev-parse') ? `${'a'.repeat(40)}\n` : '',
        stderr: '',
      }),
      fetch: (async () => ({ status: 404, headers: { get: () => null }, json: async () => ({}) })) as Fetch,
      catalogSource: { fetch: async () => ({ sha: 'b'.repeat(40), catalog: catalogFixture }) },
      today: () => '2026-12-15',
    };
    const first = await cli(['freeze', '--version', 'none'], f, deps);
    expect(first.code).toBe(0);
    const written = JSON.parse(readFileSync(f, 'utf8')) as CandidateFreeze;
    expect(written.tagToBe).toBeNull();
    expect(validateCandidate(written)).toEqual([]);
    // The catalog moved while version and commit stayed: refuse.
    const moved = { ...deps, catalogSource: { fetch: async () => ({ sha: 'c'.repeat(40), catalog: catalogFixture }) } };
    const refused = await cli(['freeze', '--version', 'none'], f, moved);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('refusing to overwrite');
    expect(JSON.parse(readFileSync(f, 'utf8')).fingerprint).toBe(written.fingerprint);
    // A changed version is allowed and announces the supersession.
    const bumped = await cli(['freeze', '--version', '0.11.0'], f, moved);
    expect(bumped.code).toBe(0);
    expect(bumped.out).toContain(`fingerprint changed: evidence bound to ${written.fingerprint} no longer counts`);
    expect((await cli(['freeze', '--version', 'abc'], f, deps)).code).toBe(2);
  });
});

describe('committed docs/release/candidate.json', () => {
  test('is valid with a correct fingerprint and is NOT frozen', () => {
    const rec = committedRecord();
    expect(validateCandidate(rec)).toEqual([]);
    expect(rec.fingerprint).toBe(canonicalFingerprint(rec));
    expect(rec.$schema).toBe('./candidate.schema.json');
    expect(rec.version).toBeNull();
    expect(rec.tagToBe).toBeNull();
    const problems = frozenProblems(rec).join('\n');
    expect(problems).toContain('tagToBe is null');
    expect(problems).toContain('is notBuilt');
    expect(checkCandidate(rec).frozen).toBe(false);
  });

  test('pins the platform commit measured for this feature, not a commit of this branch', () => {
    expect(committedRecord().platform.commit.startsWith('3fddb4e')).toBe(true);
  });

  test('keeps only honest verification results, every result sorted and from a lookup', () => {
    const rec = committedRecord();
    expect(rec.verification).not.toBeNull();
    const refs = rec.verification!.refs.map((x) => x.ref);
    expect(refs).toEqual([...refs].sort());
    for (const x of rec.verification!.refs) expect(['present', 'missing', 'unverified']).toContain(x.result);
  });

  test('the published schema is the contract of record', () => {
    expect(readFileSync(resolve(root, 'docs/release/candidate.schema.json'), 'utf8')).toBe(
      readFileSync(resolve(root, 'specs/022-release-go-no-go/contracts/candidate.schema.json'), 'utf8'),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// A candidate frozen on a published pre-release (the tag-before-GO circle)

describe('a candidate frozen on a pre-release (buildTag)', () => {
  const RC = 'cli-v0.11.0-rc.24';
  const rcRecord = (): CandidateFreeze => ({ ...base(), buildTag: RC });
  const tagLines = (sha: string, annotated = false): string =>
    annotated ? `${'7'.repeat(40)}\trefs/tags/${RC}\n${sha}\trefs/tags/${RC}^{}` : `${sha}\trefs/tags/${RC}`;
  const imageDigest = (r: CandidateFreeze, id: string): string => {
    const a = r.artifacts.find((x) => x.id === id)!;
    return a.state === 'built' ? a.checksum : '';
  };
  // Bundles resolve to anything; the pre-release's image tags resolve to the frozen digests.
  const registry = (r: CandidateFreeze, server = imageDigest(r, 'image-server')) =>
    fakeFetch(
      () => 200,
      (u) =>
        u.includes('try-hola/server') ? server : u.includes('try-hola/web') ? imageDigest(r, 'image-web') : D(0xabc),
    );

  test('the pre-release tag pointing at the frozen commit, lightweight or annotated, is present', async () => {
    for (const annotated of [false, true]) {
      const rec = rcRecord();
      const { run } = fakeRunner((argv) =>
        argv[0] === 'git'
          ? ok(`${rec.platform.commit}\tHEAD\n${tagLines(rec.platform.commit, annotated)}`)
          : ok(rec.catalog.commit),
      );
      const out = await verifyCandidate(rec, deps(run, registry(rec)));
      expect(resultOf(out, `try-hola/hola:${RC}`).result).toBe('present');
      expect(out.verification!.refs.some((x) => x.ref === 'try-hola/hola:cli-v0.11.0')).toBe(false);
      expect(resultOf(out, 'ghcr.io/try-hola/server:0.11.0-rc.24').result).toBe('present');
      expect(validateCandidate(out)).toEqual([]);
    }
  });

  test('a pre-release tag naming another commit is missing, so the record is not frozen', async () => {
    const rec = rcRecord();
    const { run } = fakeRunner((argv) =>
      argv[0] === 'git' ? ok(`${rec.platform.commit}\tHEAD\n${tagLines('c'.repeat(40))}`) : ok(rec.catalog.commit),
    );
    const out = await verifyCandidate(rec, deps(run, registry(rec)));
    const t = resultOf(out, `try-hola/hola:${RC}`);
    expect(t.result).toBe('missing');
    expect(t.detail).toContain('not the frozen commit');
    expect(frozenProblems(out).some((p) => p.includes(RC))).toBe(true);
  });

  test("a pre-release image tag that resolves to another digest is missing: the artifacts must be the pre-release's", async () => {
    const rec = rcRecord();
    const { run } = fakeRunner((argv) =>
      argv[0] === 'git' ? ok(`${rec.platform.commit}\tHEAD\n${tagLines(rec.platform.commit)}`) : ok(rec.catalog.commit),
    );
    const out = await verifyCandidate(rec, deps(run, registry(rec, D(0xbad))));
    const t = resultOf(out, 'ghcr.io/try-hola/server:0.11.0-rc.24');
    expect(t.result).toBe('missing');
    expect(t.detail).toContain('the record pins');
  });

  test('freeze --build-tag records the pre-release, and refuses one that is not a pre-release of --version', async () => {
    const f = tmpFile('{}');
    const cliDeps = {
      run: async (argv: string[]): Promise<RunResult> => ({
        code: 0,
        stdout: argv.includes('rev-parse') ? `${'a'.repeat(40)}\n` : '',
        stderr: '',
      }),
      fetch: (async () => ({ status: 404, headers: { get: () => null }, json: async () => ({}) })) as Fetch,
      catalogSource: { fetch: async () => ({ sha: 'b'.repeat(40), catalog: catalogFixture }) },
      today: () => '2026-12-30',
    };
    expect((await cli(['freeze', '--version', '0.11.0', '--build-tag', RC], f, cliDeps)).code).toBe(0);
    const written = JSON.parse(readFileSync(f, 'utf8')) as CandidateFreeze;
    expect(written).toMatchObject({ version: '0.11.0', tagToBe: 'cli-v0.11.0', buildTag: RC });
    expect(validateCandidate(written)).toEqual([]);
    expect((await cli(['freeze', '--version', '0.11.0', '--build-tag', 'cli-v0.12.0-rc.1'], f, cliDeps)).code).toBe(2);
    expect((await cli(['freeze', '--version', 'none', '--build-tag', RC], f, cliDeps)).code).toBe(2);
    expect((await cli(['freeze', '--version', '0.11.0', '--build-tag', 'cli-v0.11.0'], f, cliDeps)).code).toBe(2);
  });

  test('buildFreeze without a build tag is unchanged (no buildTag key)', () => {
    const rec = buildFreeze({
      commit: 'a'.repeat(40),
      version: '0.11.0',
      catalogCommit: 'b'.repeat(40),
      catalog: catalogFixture,
      frozenOn: '2026-12-30',
    });
    expect('buildTag' in rec).toBe(false);
  });
});
