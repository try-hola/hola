import { describe, expect, test } from 'bun:test';

import type { Fetch } from '../artifacts/check';
import { renderModule, selectGrandfathered } from '../supply-chain/grandfather';

const SBOM = 'https://spdx.dev/Document';
const SCAN = 'https://cosign.sigstore.dev/attestation/vuln/v1';
const digest = (c: string) => 'sha256:' + c.repeat(64);

/** Tag → the predicate types its referrers carry, or a referrers status for a failure. */
function registry(tags: Record<string, { digest: string; types: string[]; referrers?: number }>): Fetch {
  return async (url, init) => {
    const reply = (status: number, body: unknown = {}, d?: string) => ({
      status,
      headers: { get: (n: string) => (n === 'docker-content-digest' ? (d ?? null) : null) },
      json: async () => body,
    });
    if (url.includes('/token?')) return reply(200, { token: 'anon' });
    const tag = /\/manifests\/([^/]+)$/.exec(url)?.[1];
    if (init.method === 'HEAD' && tag && tags[tag]) return reply(200, {}, tags[tag].digest);
    const d = /\/referrers\/(.+)$/.exec(url)?.[1];
    const entry = Object.values(tags).find((t) => t.digest === d);
    if (entry) {
      return reply(entry.referrers ?? 200, {
        manifests: entry.types.map((t) => ({ annotations: { 'dev.sigstore.bundle.predicateType': t } })),
      });
    }
    return reply(404);
  };
}

const catalog = {
  apps: [
    {
      versions: [
        { version: '1.0.0', refs: { oci: 'ghcr.io/try-hola/b:1.0.0' } },
        { version: '2.0.0', refs: { oci: 'ghcr.io/try-hola/a:2.0.0' } },
      ],
      gatedVersions: [{ version: '3.0.0', refs: { oci: 'ghcr.io/try-hola/a:3.0.0' } }],
    },
    { versions: [{ version: '9.0.0', refs: { oci: 'ghcr.io/acme/x:9.0.0' } }] },
  ],
};

describe('supply-chain grandfather', () => {
  test('lists official references missing either attestation, sorted by ref', async () => {
    const entries = await selectGrandfathered(
      catalog,
      registry({
        '1.0.0': { digest: digest('1'), types: [SBOM] },
        '2.0.0': { digest: digest('2'), types: [SBOM, SCAN] },
        '3.0.0': { digest: digest('3'), types: [] },
      }),
    );
    expect(entries).toEqual([
      { ref: 'ghcr.io/try-hola/a:3.0.0', version: '3.0.0', digest: digest('3') },
      { ref: 'ghcr.io/try-hola/b:1.0.0', version: '1.0.0', digest: digest('1') },
    ]);
    const module = renderModule(entries, { generated: '2026-12-22', appsCommit: 'abc' });
    expect(module).toContain('try-hola/apps abc');
    expect(module).toContain(`ref: 'ghcr.io/try-hola/a:3.0.0', version: '3.0.0', digest: '${digest('3')}'`);
  });

  test('fails when it cannot tell, instead of listing or skipping', async () => {
    await expect(selectGrandfathered(catalog, registry({}))).rejects.toThrow(/cannot tell/);
    await expect(
      selectGrandfathered(catalog, registry({ '1.0.0': { digest: digest('1'), types: [], referrers: 500 } })),
    ).rejects.toThrow(/cannot tell/);
  });

  test('an attestation index it cannot read is "cannot tell", not "unattested"', async () => {
    // GHCR answers 404 to the referrers API and serves the index under the fallback
    // tag. When that index exists (HEAD 200) but cannot be read, nothing is known
    // about its attestations, so the reference must not be listed as lacking them.
    const hex = '1'.repeat(64);
    const inner = registry({ '1.0.0': { digest: digest('1'), types: [SBOM, SCAN], referrers: 404 } });
    const fetchImpl: Fetch = async (url, init) => {
      if (url.endsWith(`/manifests/sha256-${hex}`)) {
        return {
          status: init.method === 'HEAD' ? 200 : 503,
          headers: { get: () => null },
          json: async () => ({}),
        };
      }
      return inner(url, init);
    };
    const one = { apps: [{ versions: [{ version: '1.0.0', refs: { oci: 'ghcr.io/try-hola/b:1.0.0' } }] }] };
    await expect(selectGrandfathered(one, fetchImpl)).rejects.toThrow(/cannot tell/);
  });
});
