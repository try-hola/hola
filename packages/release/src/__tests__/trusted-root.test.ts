import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { EMBEDDED_TRUSTED_ROOT, main } from '../trusted-root/cli';
import type { Io } from '../trusted-root/cli';
import { compareTrustedRoots, parseTrustedRoot, renderReport, TrustedRootError, UPSTREAM_TRUSTED_ROOT_URL } from '../trusted-root/compare';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/trusted-root');
const A = join(FIXTURES, 'root-a.json');
const B = join(FIXTURES, 'root-b.json');
const rootA = readFileSync(A, 'utf8');
const rootB = readFileSync(B, 'utf8');
const b64 = (s: string): string => Buffer.from(s).toString('base64');

describe('compareTrustedRoots (two fixture roots)', () => {
  test('identical roots are current; a re-serialization (key order, whitespace) is still current', () => {
    expect(compareTrustedRoots(rootA, rootA).status).toBe('current');
    const reordered = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(rootA) as Record<string, unknown>).reverse()));
    const c = compareTrustedRoots(rootA, reordered);
    expect(c.status).toBe('current');
    expect(c.embeddedSha256).not.toBe(c.upstreamSha256);
  });

  test('a rotation is drift, and every change is named by kind and identity', () => {
    const c = compareTrustedRoots(rootA, rootB);
    expect(c.status).toBe('drift');
    expect(c.added.map((e) => [e.kind, e.label])).toEqual([
      ['tlog', 'https://log2026.rekor.example.test'],
      ['certificateAuthority', 'sigstore (https://fulcio.example.test)'],
    ]);
    expect(c.added[0]!.id).toBe(b64('rekor-log-id-2'));
    expect(c.added[1]!.id).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(c.removed.map((e) => [e.kind, e.label])).toEqual([['timestampAuthority', 'sigstore-tsa-selfsigned (https://timestamp.example.test/api/v1/timestamp)']]);
    expect(c.changed).toHaveLength(1);
    expect(c.changed[0]!.after.id).toBe(b64('rekor-log-id-1'));
    expect(c.changed[0]!.what).toEqual(['validFor']);
    expect(c.changed[0]!.before.validFor).toEqual({ start: '2021-01-12T11:53:27Z' });
    expect(c.changed[0]!.after.validFor).toEqual({ start: '2021-01-12T11:53:27Z', end: '2026-11-01T00:00:00Z' });
    expect(c.other).toEqual([]);

    // The reverse direction mirrors it.
    const back = compareTrustedRoots(rootB, rootA);
    expect(back.added.map((e) => e.kind)).toEqual(['timestampAuthority']);
    expect(back.removed.map((e) => e.kind)).toEqual(['tlog', 'certificateAuthority']);
  });

  test('a field change other than the validity window, a reorder, and a mediaType change are drift too', () => {
    const doc = JSON.parse(rootA) as { mediaType: string; tlogs: Array<Record<string, unknown>>; certificateAuthorities: unknown[] };
    const url = structuredClone(doc);
    url.tlogs[0]!.baseUrl = 'https://rekor2.example.test';
    const c = compareTrustedRoots(rootA, JSON.stringify(url));
    expect(c.status).toBe('drift');
    expect(c.changed.map((ch) => ch.what)).toEqual([['fields']]);

    const two = JSON.parse(rootB) as { tlogs: unknown[] };
    const swapped = { ...two, tlogs: [...two.tlogs].reverse() };
    expect(compareTrustedRoots(rootB, JSON.stringify(swapped))).toMatchObject({ status: 'drift', added: [], removed: [], changed: [], other: ['entries reordered'] });

    const media = { ...doc, mediaType: 'application/vnd.dev.sigstore.trustedroot.v0.2+json' };
    expect(compareTrustedRoots(rootA, JSON.stringify(media))).toMatchObject({ status: 'drift', other: ['top-level `mediaType` differs'] });
  });

  test('anything that is not a trusted root is an error, never drift', () => {
    const bad = (text: string): void => {
      expect(() => compareTrustedRoots(rootA, text)).toThrow(TrustedRootError);
    };
    bad('<html>rate limited</html>');
    bad(rootA.slice(0, rootA.length / 2));
    bad('[]');
    bad(JSON.stringify({ ...JSON.parse(rootA), mediaType: 'application/json' }));
    bad(JSON.stringify({ ...JSON.parse(rootA), tlogs: undefined }));
    bad(JSON.stringify({ ...JSON.parse(rootA), tlogs: [{ baseUrl: 'https://x' }] }));
    bad(JSON.stringify({ ...JSON.parse(rootA), certificateAuthorities: [{ certChain: { certificates: [] } }] }));
    const dup = JSON.parse(rootA) as { tlogs: unknown[] };
    bad(JSON.stringify({ ...dup, tlogs: [dup.tlogs[0], dup.tlogs[0]] }));
  });

  test('the report names the stale snapshot, each change, and the refresh procedure', () => {
    const md = renderReport(compareTrustedRoots(rootA, rootB), { embedded: 'emb.json', upstream: 'up.json' });
    expect(md).toContain('the embedded snapshot is stale');
    expect(md).toContain('### Added upstream');
    expect(md).toContain('Rekor transparency log `https://log2026.rekor.example.test`');
    expect(md).toContain('### Removed upstream');
    expect(md).toContain('validity was 2021-01-12T11:53:27Z → open');
    expect(md).toContain('docs/release/ARTIFACT_TRUST.md');
    expect(renderReport(compareTrustedRoots(rootA, rootA), { embedded: 'emb.json', upstream: 'up.json' })).toContain('trusted root: current');
  });

  test('the committed CLI snapshot is a well-formed trusted root', () => {
    const text = readFileSync(EMBEDDED_TRUSTED_ROOT, 'utf8');
    const { entries } = parseTrustedRoot(text, 'embedded');
    for (const kind of ['tlog', 'ctlog', 'certificateAuthority'] as const) expect(entries.some((e) => e.kind === kind)).toBe(true);
    expect(compareTrustedRoots(text, text).status).toBe('current');
  });
});

describe('trusted-root CLI (hermetic)', () => {
  function io(responses: Record<string, { status: number; body: string }> = {}): Io & { lines: string[]; errors: string[]; written: Record<string, string>; fetched: string[] } {
    const state = { lines: [] as string[], errors: [] as string[], written: {} as Record<string, string>, fetched: [] as string[] };
    return {
      ...state,
      fetch: async (url) => {
        state.fetched.push(url);
        const r = responses[url];
        if (!r) throw new Error(`getaddrinfo ENOTFOUND ${url}`);
        return { status: r.status, text: async () => r.body };
      },
      readFile: (p) => readFileSync(p, 'utf8'),
      writeFile: (p, t) => {
        state.written[p] = t;
      },
      out: (l) => state.lines.push(l),
      err: (l) => state.errors.push(l),
    };
  }

  test('exit 0 when current, 1 on drift with the report written; local files need no network', async () => {
    const same = io();
    expect(await main(['--embedded', A, '--upstream', A], same)).toBe(0);
    expect(same.fetched).toEqual([]);

    const drift = io();
    expect(await main(['--embedded', A, '--upstream', B, '--report', '/out/report.md'], drift)).toBe(1);
    expect(drift.written['/out/report.md']).toContain('### Added upstream');
    expect(drift.lines.join('\n')).toContain('the embedded snapshot is stale');
  });

  test('defaults: the CLI snapshot against sigstore/root-signing over https', async () => {
    const embedded = readFileSync(EMBEDDED_TRUSTED_ROOT, 'utf8');
    const run = io({ [UPSTREAM_TRUSTED_ROOT_URL]: { status: 200, body: embedded } });
    expect(await main([], run)).toBe(0);
    expect(run.fetched).toEqual([UPSTREAM_TRUSTED_ROOT_URL]);
    expect(UPSTREAM_TRUSTED_ROOT_URL).toBe('https://raw.githubusercontent.com/sigstore/root-signing/main/targets/trusted_root.json');

    const rotated = io({ [UPSTREAM_TRUSTED_ROOT_URL]: { status: 200, body: rootB } });
    expect(await main([], rotated)).toBe(1);
  });

  test('exit 2 (never 0 or 1) when upstream cannot be read or is not a trusted root', async () => {
    const url = 'https://mirror.example.test/trusted_root.json';
    for (const [responses, why] of [
      [{}, 'ENOTFOUND'],
      [{ [url]: { status: 404, body: 'Not Found' } }, 'HTTP 404'],
      [{ [url]: { status: 200, body: '<html>' } }, 'not JSON'],
    ] as const) {
      const run = io(responses);
      expect(await main(['--embedded', A, '--upstream', url], run)).toBe(2);
      expect(run.errors.join('\n')).toContain(why);
      expect(run.lines).toEqual([]);
    }
    const plain = io();
    expect(await main(['--embedded', A, '--upstream', 'http://mirror.example.test/x.json'], plain)).toBe(2);
    expect(plain.fetched).toEqual([]);
    expect(await main(['--embedded', join(FIXTURES, 'missing.json'), '--upstream', A], io())).toBe(2);
  });

  test('usage errors exit 2', async () => {
    expect(await main(['--upstream'], io())).toBe(2);
    expect(await main(['--write'], io())).toBe(2);
  });
});
