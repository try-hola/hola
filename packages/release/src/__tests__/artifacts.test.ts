import { describe, expect, test } from 'bun:test';

import { artifactsCheck, catalogRefs, checkRef, parseRef } from '../artifacts/check';
import type { Fetch } from '../artifacts/check';

const D = 'sha256:' + 'a'.repeat(64);
const HEX = 'a'.repeat(64);

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
}

function stub(routes: Record<string, { status: number; digest?: string; body?: unknown }>): {
  fetch: Fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetchImpl: Fetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers });
    const r = routes[`${init.method} ${url}`] ?? { status: 404 };
    return {
      status: r.status,
      headers: { get: (n: string) => (n === 'docker-content-digest' ? (r.digest ?? null) : null) },
      json: async () => r.body ?? {},
    };
  };
  return { fetch: fetchImpl, calls };
}

const base = 'https://ghcr.io/v2/try-hola/app';
const anon = {
  'GET https://ghcr.io/token?scope=repository:try-hola/app:pull': { status: 200, body: { token: 'anon' } },
  [`HEAD ${base}/manifests/1.0.0`]: { status: 200, digest: D },
};

describe('artifacts check', () => {
  test('parseRef handles tags, digests and the default tag', () => {
    expect(parseRef('ghcr.io/try-hola/app:1.0.0')).toEqual({ registry: 'ghcr.io', repo: 'try-hola/app', tag: '1.0.0' });
    expect(parseRef(`ghcr.io/try-hola/app@${D}`)).toEqual({ registry: 'ghcr.io', repo: 'try-hola/app', tag: D });
    expect(parseRef('ghcr.io/try-hola/app')).toEqual({ registry: 'ghcr.io', repo: 'try-hola/app', tag: 'latest' });
  });

  test('anonymous and read-only: only GET/HEAD, never a credential other than the anonymous token', async () => {
    const { fetch, calls } = stub(anon);
    await checkRef(fetch, 'ghcr.io/try-hola/app:1.0.0');
    expect(calls.every((c) => c.method === 'GET' || c.method === 'HEAD')).toBe(true);
    expect(calls[0]!.headers).toEqual({});
    expect(calls.slice(1).every((c) => c.headers.Authorization === 'Bearer anon')).toBe(true);
  });

  test('unsigned: pullable, no .sig tag, no referrers, no fallback tag', async () => {
    const { fetch } = stub(anon);
    const r = await checkRef(fetch, 'ghcr.io/try-hola/app:1.0.0');
    expect(r).toEqual({
      ref: 'ghcr.io/try-hola/app:1.0.0',
      manifestStatus: 200,
      digest: D,
      signature: { sigTag: 404, referrers: 404, referrerSignatures: 0, fallbackTag: 404 },
      signed: false,
      attestations: { sbom: 0, scan: 0, provenance: 0 },
      attestationsReadable: true,
      grandfathered: false,
    });
  });

  test('signed through each mechanism', async () => {
    const sig = await checkRef(
      stub({ ...anon, [`HEAD ${base}/manifests/sha256-${HEX}.sig`]: { status: 200 } }).fetch,
      'ghcr.io/try-hola/app:1.0.0',
    );
    expect(sig.signed).toBe(true);
    const ref = await checkRef(
      stub({
        ...anon,
        [`GET ${base}/referrers/${D}`]: {
          status: 200,
          body: {
            manifests: [
              { artifactType: 'application/vnd.dev.sigstore.bundle.v0.3+json' },
              { artifactType: 'application/spdx+json' },
            ],
          },
        },
      }).fetch,
      'ghcr.io/try-hola/app:1.0.0',
    );
    expect(ref.signature.referrerSignatures).toBe(1);
    expect(ref.signed).toBe(true);
    const sbomOnly = await checkRef(
      stub({
        ...anon,
        [`GET ${base}/referrers/${D}`]: {
          status: 200,
          body: { manifests: [{ artifactType: 'application/spdx+json' }] },
        },
      }).fetch,
      'ghcr.io/try-hola/app:1.0.0',
    );
    expect(sbomOnly.signed).toBe(false);
    expect(
      (
        await checkRef(
          stub({ ...anon, [`HEAD ${base}/manifests/sha256-${HEX}`]: { status: 200 } }).fetch,
          'ghcr.io/try-hola/app:1.0.0',
        )
      ).signed,
    ).toBe(true);
  });

  test('not anonymously pullable: token refused or manifest 401', async () => {
    expect((await checkRef(stub({}).fetch, 'ghcr.io/try-hola/app:1.0.0')).manifestStatus).toBe(0);
    const r = await checkRef(
      stub({ ...anon, [`HEAD ${base}/manifests/1.0.0`]: { status: 401 } }).fetch,
      'ghcr.io/try-hola/app:1.0.0',
    );
    expect(r).toMatchObject({ manifestStatus: 401, digest: null, signed: false });
  });

  test('catalogRefs collects every version ref once, in order; the summary counts them', async () => {
    const refs = catalogRefs({
      apps: [
        {
          versions: [{ refs: { oci: 'ghcr.io/try-hola/app:1.0.0' } }, { refs: { oci: 'ghcr.io/try-hola/app:1.0.0' } }],
        },
        { versions: [{ refs: {} }] },
      ],
    });
    expect(refs).toEqual(['ghcr.io/try-hola/app:1.0.0']);
    const doc = await artifactsCheck(refs, { fetch: stub(anon).fetch, now: () => 'T', command: 'c' });
    expect(doc.summary).toEqual({
      refs: 1,
      anonymousPullable: 1,
      signed: 0,
      sbomAttested: 0,
      scanAttested: 0,
      grandfathered: 0,
      coverage: { eligible: 1, sbom: 0, scan: 0 },
      grandfatheredRefs: [],
      missing: [{ ref: 'ghcr.io/try-hola/app:1.0.0', types: ['sbom', 'scan'] }],
    });
    expect(doc.schemaVersion).toBe(2);
    expect(Object.keys(doc)).toEqual(['schemaVersion', 'checkedAt', 'checker', 'summary', 'refs']);
  });
});

describe('attestation presence (spec 023)', () => {
  const SBOM = 'https://spdx.dev/Document';
  const SCAN = 'https://cosign.sigstore.dev/attestation/vuln/v1';
  const PROV = 'https://slsa.dev/provenance/v1';
  const ref = 'ghcr.io/try-hola/app:1.0.0';
  const index = (...types: string[]) => ({
    manifests: types.map((t) => ({
      artifactType: 'application/vnd.dev.sigstore.bundle.v0.3+json',
      annotations: { 'dev.sigstore.bundle.predicateType': t },
    })),
  });
  const viaReferrers = (...types: string[]) =>
    stub({ ...anon, [`GET ${base}/referrers/${D}`]: { status: 200, body: index(...types) } }).fetch;
  const viaFallback = (...types: string[]) =>
    stub({
      ...anon,
      [`HEAD ${base}/manifests/sha256-${HEX}`]: { status: 200 },
      [`GET ${base}/manifests/sha256-${HEX}`]: { status: 200, body: index(...types) },
    }).fetch;

  test.each([
    [[], { sbom: 0, scan: 0, provenance: 0 }],
    [[SBOM, SBOM], { sbom: 2, scan: 0, provenance: 0 }],
    [[SCAN], { sbom: 0, scan: 1, provenance: 0 }],
    [[SBOM, SCAN, PROV], { sbom: 1, scan: 1, provenance: 1 }],
  ])('counts %j on the referrers and the fallback-tag paths', async (types, counts) => {
    expect((await checkRef(viaReferrers(...types), ref)).attestations).toEqual(counts);
    expect((await checkRef(viaFallback(...types), ref)).attestations).toEqual(counts);
  });

  test('coverage is over references that are not grandfathered; platform images are not catalog references', async () => {
    const other = `${base}/manifests/2.0.0`;
    const D2 = 'sha256:' + 'c'.repeat(64);
    const { fetch } = stub({
      ...anon,
      [`HEAD ${other}`]: { status: 200, digest: D2 },
      [`GET ${base}/referrers/${D2}`]: { status: 200, body: index(SBOM, SCAN) },
    });
    const doc = await artifactsCheck([ref, 'ghcr.io/try-hola/app:2.0.0', 'ghcr.io/try-hola/server:latest'], {
      fetch,
      now: () => 'T',
      command: 'c',
      grandfathered: [{ ref, version: '1.0.0', digest: D }],
    });
    expect(doc.summary).toMatchObject({
      grandfathered: 1,
      grandfatheredRefs: [ref],
      coverage: { eligible: 1, sbom: 100, scan: 100 },
      missing: [],
    });
    expect(JSON.stringify(doc)).not.toContain('verified');
  });

  test('a grandfather entry matches reference AND digest; with nothing eligible coverage is n/a', async () => {
    const list = [{ ref, version: '1.0.0', digest: 'sha256:' + 'f'.repeat(64) }];
    expect((await checkRef(viaReferrers(), ref, list)).grandfathered).toBe(false);
    const doc = await artifactsCheck([ref], {
      fetch: viaReferrers(),
      now: () => 'T',
      command: 'c',
      grandfathered: [{ ref, version: '1.0.0', digest: D }],
    });
    expect(doc.summary.coverage).toEqual({ eligible: 0, sbom: 'n/a', scan: 'n/a' });
  });

  test('catalogRefs includes version-gated entries', () => {
    expect(
      catalogRefs({ apps: [{ versions: [{ refs: { oci: ref } }], gatedVersions: [{ refs: { oci: `${ref}-rc` } }] }] }),
    ).toEqual([ref, `${ref}-rc`]);
  });
});
