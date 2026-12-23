/**
 * The trust-root fingerprint is server-internal on EVERY response (spec 013,
 * contracts/api-deployment-signature.md; hola#665) — not only on the deployment
 * API. The catalog version detail, a draft (read and PATCH echo) and the
 * finalize echo all carry a `bundleSignature`; each is served without
 * `trustFingerprint`, while the record the server keeps (which `trustChanged`
 * compares against) is left intact.
 */
import { describe, test, expect, beforeAll, afterAll, afterEach } from 'bun:test';

import type { BundleSignatureRecord } from '@hola/shared';
import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';
import { getServices } from '../../services/simple-factory';
import type { Principal } from '../../services/auth/auth-service';
import { servedBundleSignature, withServedBundleSignature } from '../../services/core/signature-surface';

const ADMIN: Principal = {
  id: 'admin',
  type: 'user',
  name: 'Administrator',
  roles: ['admin'],
  capabilities: ['*'],
  metadata: { provider: 'admin-key' },
};
const FINGERPRINT = 'sha256:fingerprint-of-the-trust-root-0c1d2e3f';

const record = (): BundleSignatureRecord => ({
  status: 'verified',
  reason: 'signed by the official publishing identity',
  digest: 'sha256:abc',
  trustSource: 'official',
  trustFingerprint: FINGERPRINT,
  trustDescription:
    'identity https://github.com/try-hola/apps/... issued by https://token.actions.githubusercontent.com',
  policy: 'optional',
  fromCache: false,
  checkedAt: '2026-12-15T00:00:00.000Z',
});

function withPrincipal(req: Request, principal: Principal): Request {
  (req as Request & { authContext?: unknown }).authContext = { isAuthenticated: true, principal };
  return req;
}

describe('trustFingerprint is never served (hola#665)', () => {
  const originals: Array<[Record<string, unknown>, string, unknown]> = [];
  const stub = (obj: unknown, key: string, value: unknown) => {
    const o = obj as Record<string, unknown>;
    originals.push([o, key, o[key]]);
    o[key] = value;
  };
  let route: (url: URL, req: Request) => Promise<Response>;

  beforeAll(async () => {
    await setupTestServer();
    ({ route } = await import('../../server'));
  });
  afterEach(() => {
    for (const [o, k, v] of originals.splice(0).reverse()) o[k] = v;
  });
  afterAll(async () => {
    await teardownTestServer();
  });

  const call = async (method: string, path: string, body?: unknown) => {
    const req = withPrincipal(
      new Request(`${TEST_BASE_URL}${path}`, {
        method,
        ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
      }),
      ADMIN,
    );
    const res = await route(new URL(req.url), req);
    return { status: res.status, text: await res.text() };
  };

  const expectServed = (text: string) => {
    expect(text).not.toContain('trustFingerprint');
    expect(text).not.toContain(FINGERPRINT);
    // The verdict itself is still there.
    expect(text).toContain('"status":"verified"');
    expect(text).toContain('"trustSource":"official"');
  };

  test('the catalog version detail', async () => {
    const detail = { version: '1.0.0', bundleSignature: record(), defaultEnv: [], defaults: {} };
    stub(getServices().catalog, 'getVersionDetail', async () => detail);
    const { status, text } = await call('GET', '/api/catalog/apps/gitea/versions/1.0.0');
    expect(status).toBe(200);
    expectServed(text);
    expect(detail.bundleSignature.trustFingerprint).toBe(FINGERPRINT); // the service's record is untouched
  });

  test('a draft read and its PATCH echo', async () => {
    const draft = { draftId: 'd1', appId: 'gitea', appEnv: [], bundleSignature: record() };
    stub(getServices().drafts, 'getDraft', async () => draft);
    stub(getServices().drafts, 'updateDraft', async () => ({ ok: true, draft }));
    const read = await call('GET', '/api/drafts/d1');
    expect(read.status).toBe(200);
    expectServed(read.text);
    const patched = await call('PATCH', '/api/drafts/d1', { appEnv: [] });
    expect(patched.status).toBe(200);
    expectServed(patched.text);
    expect(draft.bundleSignature.trustFingerprint).toBe(FINGERPRINT);
  });

  test('the finalize echo of the manifest (the release-bound record)', async () => {
    const spec = { name: 'gitea', bundleSignature: record(), checksum: 'c' };
    stub(getServices().drafts, 'finalizeDraft', async () => ({ spec, checksum: 'c' }));
    const { status, text } = await call('POST', '/api/drafts/d1/finalize');
    expect(status).toBe(200);
    expectServed(text);
    expect(spec.bundleSignature.trustFingerprint).toBe(FINGERPRINT);
  });

  test('the supply-chain record on the same three surfaces (spec 023)', async () => {
    const bundleSupplyChain = {
      ...record(),
      sbom: { kind: 'sbom', status: 'verified', reason: 'ok', predicateType: 'p' },
      scan: { kind: 'scan', status: 'verified', reason: 'ok', predicateType: 'p' },
      images: [],
      grandfathered: false,
      required: false,
    };
    const holder = { version: '1.0.0', bundleSupplyChain, defaultEnv: [], defaults: {} };
    stub(getServices().catalog, 'getVersionDetail', async () => holder);
    stub(getServices().drafts, 'getDraft', async () => ({ draftId: 'd1', appEnv: [], bundleSupplyChain }));
    stub(getServices().drafts, 'finalizeDraft', async () => ({ spec: { bundleSupplyChain }, checksum: 'c' }));
    for (const [method, path] of [
      ['GET', '/api/catalog/apps/gitea/versions/1.0.0'],
      ['GET', '/api/drafts/d1'],
      ['POST', '/api/drafts/d1/finalize'],
    ] as const) {
      const { status, text } = await call(method, path);
      expect(status).toBe(200);
      expect(text).toContain('bundleSupplyChain');
      expect(text).not.toContain(FINGERPRINT);
    }
    expect(bundleSupplyChain.trustFingerprint).toBe(FINGERPRINT);
  });

  test('helpers: strip only the fingerprint, and leave an unsigned holder alone', () => {
    const { trustFingerprint: _fp, ...rest } = record();
    void _fp;
    expect(servedBundleSignature(record())).toEqual(rest);
    const plain = { draftId: 'd2' } as { draftId: string; bundleSignature?: BundleSignatureRecord };
    expect(withServedBundleSignature(plain)).toBe(plain);
  });
});
