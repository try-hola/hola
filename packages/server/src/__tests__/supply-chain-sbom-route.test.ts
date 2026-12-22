/**
 * Spec 023: SBOM downloads. Bytes come only from the verified document store, for
 * a `verified` verdict covering the image and platform; otherwise 404
 * SBOM_NOT_AVAILABLE with the reason. Same authorization as the reads they extend.
 */
import { describe, test, expect, beforeAll, afterAll, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { BundleSupplyChainRecord } from '@hola/shared';

import { setupTestServer, teardownTestServer, TEST_BASE_URL } from './utils/server';
import { getServices } from '../services/simple-factory';
import { getRequiredCapability } from '../middleware/auth';
import { VerifiedDocumentStore } from '../services/core/supply-chain-store';
import { verdict } from '../services/core/bundle-supply-chain';
import { APP_REF, hexDigest } from './bundles/fixtures/supply-chain';

const DIGEST = hexDigest('a');
const FP = hexDigest('f');
const SBOM_BYTES = '{"spdxVersion":"SPDX-2.3","name":"the verified document"}';

function record(over: Partial<BundleSupplyChainRecord> = {}): BundleSupplyChainRecord {
  return {
    sbom: verdict('sbom', 'verified', 'attestation verified'),
    scan: verdict('scan', 'verified', 'attestation verified'),
    grandfathered: false,
    required: true,
    digest: DIGEST,
    trustSource: 'official',
    trustFingerprint: FP,
    images: [
      {
        service: 'app',
        ref: APP_REF,
        digest: hexDigest('1'),
        platforms: ['linux/amd64'],
        coverage: { sbom: ['linux/amd64'], scan: true },
        sbomAvailable: true,
      },
    ],
    policy: 'required',
    fromCache: false,
    checkedAt: 't',
    ...over,
  };
}

describe('SBOM download routes', () => {
  let dir: string;
  let route: (url: URL, req: Request) => Promise<Response>;
  let current: BundleSupplyChainRecord | undefined;
  const originals: Array<[Record<string, unknown>, string, unknown]> = [];
  const stub = (obj: unknown, key: string, value: unknown) => {
    const o = obj as Record<string, unknown>;
    originals.push([o, key, o[key]]);
    o[key] = value;
  };

  beforeAll(async () => {
    await setupTestServer();
    ({ route } = await import('../server'));
    dir = await mkdtemp(join(tmpdir(), 'hola-sbom-route-'));
  });
  afterEach(() => {
    for (const [o, k, v] of originals.splice(0).reverse()) o[k] = v;
  });
  afterAll(async () => {
    await teardownTestServer();
    await rm(dir, { recursive: true, force: true });
  });

  const arrange = (r: BundleSupplyChainRecord | undefined) => {
    current = r;
    const store = new VerifiedDocumentStore(dir);
    store.writeSbom({ digest: DIGEST, trustFingerprint: FP }, APP_REF, 'linux/amd64', SBOM_BYTES);
    stub(getServices().bundles, 'documents', store);
    stub(getServices().catalog, 'getVersionDetail', async () => ({ version: '1.0.0', bundleSupplyChain: current }));
    stub(getServices().deployments, 'getSupplyChainRecord', async () => current);
  };

  const get = async (path: string) => {
    const req = new Request(`${TEST_BASE_URL}${path}`);
    (req as Request & { authContext?: unknown }).authContext = {
      isAuthenticated: true,
      principal: { id: 'admin', type: 'user', name: 'a', roles: ['admin'], capabilities: ['*'], metadata: {} },
    };
    const res = await route(new URL(req.url), req);
    return { status: res.status, headers: res.headers, text: await res.text() };
  };

  const query = `image=${encodeURIComponent(APP_REF)}&platform=linux%2Famd64`;
  const paths = [`/api/catalog/apps/gitea/versions/1.0.0/sbom`, `/api/deployments/d1/sbom`];

  test.each(paths)('%s serves the stored verified bytes as SPDX JSON', async (path) => {
    arrange(record());
    const res = await get(`${path}?${query}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/spdx+json');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="app-linux_amd64.spdx.json"');
    expect(res.text).toBe(SBOM_BYTES);
  });

  const cases: Array<[string, BundleSupplyChainRecord | undefined, string]> = [
    ['not verified', record({ sbom: verdict('sbom', 'unsigned', 'no attestation') }), query],
    ['could not be checked', record({ sbom: verdict('sbom', 'unverifiable', 'offline') }), query],
    [
      'grandfathered without attestations',
      record({ grandfathered: true, sbom: verdict('sbom', 'unsigned', 'none'), images: [] }),
      query,
    ],
    ['no record', undefined, query],
    ['uncovered platform', record(), `image=${encodeURIComponent(APP_REF)}&platform=linux%2Farm64`],
    ['uncovered image', record(), `image=nginx%40${hexDigest('5')}&platform=linux%2Famd64`],
    ['missing parameters', record(), ''],
    ['another trust root', record({ trustFingerprint: hexDigest('e') }), query],
  ];

  test.each(cases)('404 SBOM_NOT_AVAILABLE: %s', async (_label, r, q) => {
    for (const path of paths) {
      arrange(r);
      const res = await get(`${path}?${q}`);
      expect(res.status).toBe(404);
      expect(JSON.parse(res.text).error.code).toBe('SBOM_NOT_AVAILABLE');
      expect(res.text).not.toContain('the verified document');
    }
  });

  test('the catalog SBOM route is not captured by the version-detail route', async () => {
    arrange(record());
    expect((await get(`/api/catalog/apps/gitea/versions/1.0.0/sbom?${query}`)).text).toBe(SBOM_BYTES);
  });

  test('authorized like the reads they extend', () => {
    expect(getRequiredCapability('/api/deployments/d1/sbom', 'GET')).toBe(
      getRequiredCapability('/api/deployments/d1', 'GET'),
    );
    expect(getRequiredCapability('/api/catalog/apps/a/versions/1/sbom', 'GET')).toBe(
      getRequiredCapability('/api/catalog/apps/a/versions/1', 'GET'),
    );
  });
});
