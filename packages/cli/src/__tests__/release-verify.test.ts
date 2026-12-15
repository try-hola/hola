import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  defaultReleaseVerifier,
  enforceReleasePolicy,
  exactIdentityPattern,
  expectedSha256,
  loadTrustedRoot,
  parseSha256Sums,
  sha256Hex,
  verifyAsset,
  verifyChecksumsBundle,
  realReleaseVerifier,
  verifyReleaseChecksums,
  type ReleaseTrust,
  type ReleaseVerifier,
} from '../lib/release-verify';
import { RELEASE_OIDC_ISSUER, releaseIdentity } from '../lib/trust/identities';

// A REAL keyless Sigstore bundle: cosign v3.1.6's own checksum list, signed by
// the Sigstore project. It exercises exactly the code path a hola release uses
// (bundle v0.3, Fulcio cert, Rekor inclusion proof), offline.
const FIX = join(__dirname, 'fixtures', 'sigstore');
const SUMS = new Uint8Array(readFileSync(join(FIX, 'cosign_checksums.txt')));
const BUNDLE = readFileSync(join(FIX, 'cosign_checksums.txt.sigstore.json'), 'utf8');
const FIXTURE_IDENTITY = 'keyless@projectsigstore.iam.gserviceaccount.com';
const FIXTURE_ISSUER = 'https://accounts.google.com';

function trust(over: Partial<ReleaseTrust> = {}): ReleaseTrust {
  return { trustedRoot: loadTrustedRoot({}), identity: FIXTURE_IDENTITY, issuer: FIXTURE_ISSUER, ...over };
}

describe('release identities', () => {
  it('pins the exact workflow on the exact tag', () => {
    expect(releaseIdentity('0.12.0')).toBe(
      'https://github.com/try-hola/hola/.github/workflows/cli-release.yml@refs/tags/cli-v0.12.0',
    );
    expect(RELEASE_OIDC_ISSUER).toBe('https://token.actions.githubusercontent.com');
  });
});

describe('verifyChecksumsBundle (real Sigstore fixture, offline)', () => {
  it('verifies the genuine list for the genuine identity and parses it', () => {
    const r = verifyChecksumsBundle('3.1.6', SUMS, BUNDLE, trust());
    expect(r.status).toBe('verified');
    expect(r.observedIdentity).toBe(FIXTURE_IDENTITY);
    expect(r.sums?.get('cosign-linux-amd64')).toBe('318a99ade4156a0c4113aa983b46c0a0830fa7896a096c63121ee47b610a94c6');
  });

  it('fails on a list with one appended byte', () => {
    const tampered = new Uint8Array([...SUMS, 0x0a]);
    const r = verifyChecksumsBundle('3.1.6', tampered, BUNDLE, trust());
    expect(r.status).toBe('failed');
    expect(r.reason).toMatch(/signature is invalid/);
  });

  it('fails on a changed hash line', () => {
    const text = new TextDecoder().decode(SUMS).replace('318a99', '000000');
    const r = verifyChecksumsBundle('3.1.6', new TextEncoder().encode(text), BUNDLE, trust());
    expect(r.status).toBe('failed');
  });

  it('fails for an unexpected identity and names the expected one', () => {
    const r = verifyChecksumsBundle('0.12.0', SUMS, BUNDLE, trust({ identity: releaseIdentity('0.12.0') }));
    expect(r.status).toBe('failed');
    expect(r.reason).toContain(releaseIdentity('0.12.0'));
  });

  // @sigstore/verify treats the SAN policy as a JavaScript RegExp tested against the
  // certificate identity. An unanchored identity would accept any SAN that merely
  // CONTAINS it (e.g. the identity of cli-v1.2.3 accepting a cli-v1.2.3-rc.1 or a
  // cli-v1.2.30 signature), and its `.` would match any character.
  it('requires the EXACT identity: a prefix, a substring or a dot wildcard never matches', () => {
    for (const identity of [
      'keyless@projectsigstore', // prefix
      'projectsigstore.iam.gserviceaccount', // substring
      'keyless@projectsigstore.iam.gserviceaccount.co', // prefix of the full SAN
      'keyless@projectsigstore.iam.gserviceaccount.com|x', // alternation
      'keyless@projectsigstore.iam.gserviceaccount.c.m', // `.` as a wildcard
    ]) {
      const r = verifyChecksumsBundle('3.1.6', SUMS, BUNDLE, trust({ identity }));
      expect({ identity, status: r.status }).toEqual({ identity, status: 'failed' });
    }
  });

  it('exactIdentityPattern anchors and escapes the release identity', () => {
    const re = new RegExp(exactIdentityPattern(releaseIdentity('1.2.3')));
    expect(re.test(releaseIdentity('1.2.3'))).toBe(true);
    expect(re.test(releaseIdentity('1.2.3-rc.1'))).toBe(false);
    expect(re.test(releaseIdentity('1.2.30'))).toBe(false);
    expect(re.test(releaseIdentity('1x2y3'))).toBe(false);
    expect(re.test(`https://github.com/x/y/z?${releaseIdentity('1.2.3')}`)).toBe(false);
  });

  it('fails for an unexpected issuer', () => {
    const r = verifyChecksumsBundle('3.1.6', SUMS, BUNDLE, trust({ issuer: RELEASE_OIDC_ISSUER }));
    expect(r.status).toBe('failed');
  });

  it('is unverifiable (not failed) when the trust root lacks the signing CA', () => {
    const root = JSON.parse(JSON.stringify(loadTrustedRoot({}))) as { certificateAuthorities: unknown[] };
    root.certificateAuthorities = [];
    const r = verifyChecksumsBundle('3.1.6', SUMS, BUNDLE, trust({ trustedRoot: root }));
    expect(r.status).toBe('unverifiable');
    expect(r.reason).toMatch(/HOLA_SIGSTORE_TRUSTED_ROOT/);
  });

  it('is unverifiable for a garbage bundle', () => {
    expect(verifyChecksumsBundle('3.1.6', SUMS, '{"not":"a bundle"}', trust()).status).toBe('unverifiable');
    expect(verifyChecksumsBundle('3.1.6', SUMS, 'not json', trust()).status).toBe('unverifiable');
  });
});

describe('verifyAsset / expectedSha256', () => {
  const verified = verifyChecksumsBundle('3.1.6', SUMS, BUNDLE, trust());

  it('binds an asset by its hash', () => {
    const bytes = new TextEncoder().encode('hello');
    const r = { ...verified, sums: new Map([['a.bin', sha256Hex(bytes)]]) };
    expect(verifyAsset(r, 'a.bin', bytes).status).toBe('verified');
    expect(expectedSha256(r, 'a.bin')).toBe(sha256Hex(bytes));
  });

  it('fails a hash mismatch and an unlisted asset', () => {
    const r = { ...verified, sums: new Map([['a.bin', sha256Hex(new Uint8Array([1]))]]) };
    expect(verifyAsset(r, 'a.bin', new Uint8Array([2])).status).toBe('failed');
    expect(verifyAsset(r, 'b.bin', new Uint8Array([1])).status).toBe('failed');
  });

  it('never yields an expected hash from a non-verified result', () => {
    expect(expectedSha256({ status: 'unverifiable', version: '1', reason: 'x', sums: new Map([['a', 'b']]) }, 'a')).toBeUndefined();
  });
});

describe('parseSha256Sums', () => {
  const h = 'a'.repeat(64);
  it('accepts text and binary markers', () => {
    expect(parseSha256Sums(`${h}  hola-linux-x64\n${h} *hola-compose-1.tar.gz\n`).size).toBe(2);
  });
  it('rejects malformed, path-bearing, duplicate and empty lists', () => {
    expect(() => parseSha256Sums(`${h}  ok\nnot a line\n`)).toThrow(/malformed/);
    expect(() => parseSha256Sums(`${h}  ../evil\n`)).not.toThrow(); // name kept verbatim, matched exactly
    expect(() => parseSha256Sums(`${h}  /abs\n`)).toThrow(/malformed/);
    expect(() => parseSha256Sums(`${h}  a\n${h}  a\n`)).toThrow(/duplicate/);
    expect(() => parseSha256Sums('\n')).toThrow(/empty/);
  });
});

describe('verifyReleaseChecksums (download + verify)', () => {
  function fetchFrom(map: Record<string, Response | (() => Response)>): typeof fetch {
    return (async (url: string) => {
      const name = String(url).split('/').pop() as string;
      const r = map[name];
      if (!r) return new Response('nope', { status: 404 });
      return typeof r === 'function' ? r() : r;
    }) as unknown as typeof fetch;
  }

  it('unsigned when the release has no SHA256SUMS', async () => {
    const r = await verifyReleaseChecksums({ version: '0.10.0', repoBase: 'https://github.com/try-hola/hola.git', fetchImpl: fetchFrom({}) });
    expect(r.status).toBe('unsigned');
  });

  it('unverifiable when the list has no bundle', async () => {
    const r = await verifyReleaseChecksums({
      version: '0.12.0',
      repoBase: 'https://github.com/try-hola/hola',
      fetchImpl: fetchFrom({ SHA256SUMS: () => new Response(SUMS) }),
    });
    expect(r.status).toBe('unverifiable');
  });

  it('downloads from the release tag and verifies with the injected trust', async () => {
    const urls: string[] = [];
    const base = fetchFrom({
      SHA256SUMS: () => new Response(SUMS),
      'SHA256SUMS.sigstore.json': () => new Response(BUNDLE),
    });
    const fetchImpl = (async (u: string, i?: RequestInit) => {
      urls.push(String(u));
      return base(u, i);
    }) as unknown as typeof fetch;
    const r = await verifyReleaseChecksums({ version: '3.1.6', repoBase: 'https://github.com/try-hola/hola', fetchImpl, trust: trust() });
    expect(r.status).toBe('verified');
    expect(urls[0]).toBe('https://github.com/try-hola/hola/releases/download/cli-v3.1.6/SHA256SUMS');
  });

  it('by default requires the hola release identity (so a foreign signer fails)', async () => {
    const r = await verifyReleaseChecksums({
      version: '3.1.6',
      repoBase: 'https://github.com/try-hola/hola',
      fetchImpl: fetchFrom({ SHA256SUMS: () => new Response(SUMS), 'SHA256SUMS.sigstore.json': () => new Response(BUNDLE) }),
      env: {},
    });
    expect(r.status).toBe('failed');
  });

  it('unverifiable on a transport error', async () => {
    const r = await verifyReleaseChecksums({
      version: '1.0.0',
      repoBase: 'https://github.com/try-hola/hola',
      fetchImpl: fetchFrom({ SHA256SUMS: () => new Response('x', { status: 503 }) }),
    });
    expect(r.status).toBe('unverifiable');
  });
});

describe('enforceReleasePolicy', () => {
  const base = { version: '1.0.0', reason: 'r' };
  it('passes verified silently', () => {
    expect(enforceReleasePolicy({ ...base, status: 'verified' }, 'x', false)).toEqual({});
  });
  it('failed is never overridable', () => {
    expect(() => enforceReleasePolicy({ ...base, status: 'failed' }, 'x', true)).toThrow(/not overridable/);
  });
  it('unsigned/unverifiable need the explicit opt-in and then warn', () => {
    for (const status of ['unsigned', 'unverifiable'] as const) {
      expect(() => enforceReleasePolicy({ ...base, status }, 'x', false)).toThrow(/--allow-unverified/);
      expect(enforceReleasePolicy({ ...base, status }, 'x', true).warning).toMatch(/WITHOUT signature verification/);
    }
  });
});

describe('defaultReleaseVerifier', () => {
  it('prefers an injected verifier', () => {
    const v = (async () => ({ status: 'verified', version: '1', reason: 'r' })) as ReleaseVerifier;
    expect(defaultReleaseVerifier(v, {})).toBe(v);
  });
  it('is the real verifier outside vitest, even with NODE_ENV=test', () => {
    expect(defaultReleaseVerifier(undefined, { NODE_ENV: 'test' })).toBe(realReleaseVerifier);
    expect(defaultReleaseVerifier(undefined, {})).toBe(realReleaseVerifier);
  });
  it('is skipped only under the vitest runner', () => {
    expect(defaultReleaseVerifier(undefined, { VITEST: 'true' })).toBeUndefined();
  });
});

describe('loadTrustedRoot', () => {
  it('rejects an unreadable override instead of falling back', () => {
    expect(() => loadTrustedRoot({ HOLA_SIGSTORE_TRUSTED_ROOT: '/nonexistent/root.json' })).toThrow(/HOLA_SIGSTORE_TRUSTED_ROOT/);
  });
});
