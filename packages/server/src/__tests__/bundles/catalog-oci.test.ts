/**
 * Catalog refresh and OCI bundle resolution.
 *
 * Covers the on-demand refresh endpoint, the catalog fetcher's ETag /
 * Last-Modified conditional requests, resolving a catalog version to its OCI
 * bundle, and the registry allowlist on the pull path.
 *
 * Hermetic (#634). This file used to point the catalog at httpbin.org and wrap
 * every test in `catch { expect(true).toBe(true) }`, so a network failure, a
 * server error and a real regression all ended in a pass. Now:
 *
 * - the catalog is served by `catalogFixture`, which stands in for
 *   `globalThis.fetch`, answers ONLY its own `.invalid` URL (a TLD that can
 *   never resolve) and throws on any other request, so an unexpected outbound
 *   call fails the test rather than reaching a third-party host;
 * - `oras` is never executed: RealBundleService runs through its
 *   `CommandRunner` seam (the same one `signature-verification.test.ts` uses);
 * - every test asserts the outcome it is about, including the failure path the
 *   old catch-all hid.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'fs/promises';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import type { RefreshCatalogResponse } from '@hola/shared';
import { catalogConfig } from '../../config/catalog';
import { MockCatalogService, RealCatalogService } from '../../services/core/catalog';
import { MockCatalogSourceService } from '../../services/core/catalog-sources';
import { RealBundleService, type CommandRunner } from '../../services/core/bundles';
import { BundleError } from '../../middleware/error-mapping';
import { getServices } from '../../services/simple-factory';
import { setupTestServer, teardownTestServer, getTestFetch } from '../utils/server';

const CATALOG_URL = 'https://catalog.fixture.invalid/catalog.json';
const DIGEST = 'sha256:' + 'c'.repeat(64);
const OCI_REF = 'ghcr.io/try-hola/oci-test:1.0.0';

const CATALOG_V1 = {
  apps: [
    {
      id: 'oci-test',
      name: 'OCI Test',
      versions: [{ version: '1.0.0', refs: { oci: OCI_REF } }],
    },
  ],
};

const CATALOG_V2 = {
  apps: [
    ...CATALOG_V1.apps,
    {
      id: 'added-later',
      name: 'Added Later',
      versions: [{ version: '2.0.0', refs: { oci: 'ghcr.io/try-hola/added-later:2.0.0' } }],
    },
  ],
};

const BUNDLE_COMPOSE = 'services:\n  oci-test:\n    image: ghcr.io/try-hola/oci-test-app:1.0.0\n';
const BUNDLE_MANIFEST = { defaultEnv: [{ key: 'GREETING', value: 'hola', description: 'Greeting shown on the page' }] };

type Responder = (req: Request) => Response | Promise<Response>;

/**
 * A stand-in for the catalog host. Each request is recorded and answered by the
 * next queued responder; running out of responders, or any URL other than
 * CATALOG_URL, throws, so neither an extra fetch nor an outbound call can pass
 * unnoticed.
 */
function catalogFixture() {
  const requests: Request[] = [];
  const queue: Responder[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.url !== CATALOG_URL) throw new Error(`unexpected outbound request to ${req.url}`);
    requests.push(req);
    const next = queue.shift();
    if (!next) throw new Error(`no fixture response queued for request #${requests.length}`);
    return next(req);
  }) as typeof fetch;
  return {
    fetch: fetchImpl,
    requests,
    respond(...responders: Responder[]) {
      queue.push(...responders);
    },
  };
}

const jsonResponse =
  (body: unknown, headers: Record<string, string> = {}): Responder =>
  () =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...headers } });
const statusResponse =
  (status: number): Responder =>
  () =>
    new Response(null, { status });

/** A RealCatalogService whose only source is the built-in `hola` one, pointed at the fixture. */
function catalogService(bundles?: RealBundleService) {
  return new RealCatalogService(bundles, new MockCatalogSourceService(), undefined);
}

const realFetch = globalThis.fetch;
let fixture: ReturnType<typeof catalogFixture>;
let prevCatalogUrl: string | undefined;
let prevAllowlist: string[];
const tmpDirs: string[] = [];

beforeEach(() => {
  fixture = catalogFixture();
  globalThis.fetch = fixture.fetch;
  prevCatalogUrl = catalogConfig.catalogUrl;
  prevAllowlist = catalogConfig.registryAllowlist;
  // Pinned rather than inherited from HOLA_REGISTRY_ALLOWLIST, so the allowlist
  // assertions below mean the same thing on every machine.
  Object.assign(catalogConfig, { catalogUrl: CATALOG_URL, registryAllowlist: ['ghcr.io/try-hola/*'] });
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  Object.assign(catalogConfig, { catalogUrl: prevCatalogUrl, registryAllowlist: prevAllowlist });
  await Promise.all(tmpDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function makeCache(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'hola-catalog-oci-'));
  tmpDirs.push(dir);
  return dir;
}

/**
 * Stands in for `oras`: `resolve` prints DIGEST, `pull` lands the bundle files
 * in the `-o` directory (or fails, or lands an incomplete bundle).
 */
function orasStub(log: string[], pull: 'ok' | 'fail' | 'no-manifest' = 'ok'): CommandRunner {
  return async (cmd) => {
    log.push(cmd);
    if (cmd.startsWith('oras resolve')) return { stdout: `${DIGEST}\n`, stderr: '' };
    if (cmd.startsWith('oras pull')) {
      if (pull === 'fail')
        throw new Error('Error: failed to resolve ghcr.io/try-hola/oci-test:1.0.0: 401 Unauthorized');
      const out = cmd.match(/-o (\S+)/)?.[1];
      if (!out) throw new Error(`oras pull without -o: ${cmd}`);
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'compose.yaml'), BUNDLE_COMPOSE);
      if (pull !== 'no-manifest') writeFileSync(join(out, 'manifest.json'), JSON.stringify(BUNDLE_MANIFEST));
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected command: ${cmd}`);
  };
}

/** `repo:tag` → `repo@DIGEST`: what a pull of a resolved ref names. */
function pinned(ref: string): string {
  return `${ref.slice(0, ref.lastIndexOf(':'))}@${DIGEST}`;
}

async function bundleService(log: string[], pull?: 'ok' | 'fail' | 'no-manifest') {
  return new RealBundleService(await makeCache(), orasStub(log, pull), { policy: 'none', trust: {} });
}

describe('Catalog Refresh', () => {
  describe('POST /api/catalog/refresh', () => {
    let appFetch: typeof fetch;
    let originalCatalog: ReturnType<typeof getServices>['catalog'];

    beforeEach(async () => {
      await setupTestServer();
      // The harness routes every global fetch into the app; the endpoint is
      // called through it explicitly, and the global goes back to the fixture so
      // the catalog's own fetch reaches the fixture, not the app.
      appFetch = getTestFetch();
      globalThis.fetch = fixture.fetch;
      originalCatalog = getServices().catalog;
    });

    afterEach(async () => {
      getServices().catalog = originalCatalog;
      await teardownTestServer();
      globalThis.fetch = realFetch;
    });

    const refresh = () => appFetch('http://localhost:3001/api/catalog/refresh?force=true', { method: 'POST' });

    test('refetches every enabled source and reports each one as ok', async () => {
      getServices().catalog = catalogService();
      fixture.respond(jsonResponse(CATALOG_V1));

      const response = await refresh();

      expect(response.status).toBe(200);
      const body = (await response.json()) as RefreshCatalogResponse;
      expect(body.success).toBe(true);
      expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
      expect(body.sources).toEqual([{ id: 'hola', name: 'Hola (public catalog)', ok: true }]);
      expect(fixture.requests).toHaveLength(1);
    });

    test('reports a source that cannot be fetched as not ok, with the reason', async () => {
      getServices().catalog = catalogService();
      fixture.respond(statusResponse(503));

      const response = await refresh();

      // One broken source does not fail the whole refresh; it is named instead.
      expect(response.status).toBe(200);
      const body = (await response.json()) as RefreshCatalogResponse;
      expect(body.sources).toEqual([
        { id: 'hola', name: 'Hola (public catalog)', ok: false, error: 'Catalog fetch failed: 503' },
      ]);
    });

    test('answers 500 REFRESH_FAILED when the catalog service itself throws', async () => {
      class ThrowingCatalog extends MockCatalogService {
        override async refresh(): Promise<RefreshCatalogResponse['sources']> {
          throw new Error('catalog sources store is corrupt');
        }
      }
      getServices().catalog = new ThrowingCatalog();

      const response = await refresh();

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: { code: 'REFRESH_FAILED', message: 'Catalog refresh failed' } });
      expect(fixture.requests).toHaveLength(0);
    });
  });

  describe('ETag and Last-Modified', () => {
    const ETAG_V1 = '"catalog-v1"';
    const ETAG_V2 = '"catalog-v2"';
    const LAST_MODIFIED = 'Wed, 01 Jan 2025 00:00:00 GMT';

    const appIds = async (svc: RealCatalogService) =>
      (await svc.listApps({ page: 1, limit: 50 })).items.map((a) => a.id).sort();

    test('a forced refresh revalidates with the stored validators and keeps the cache on 304', async () => {
      const svc = catalogService();
      fixture.respond(jsonResponse(CATALOG_V1, { etag: ETAG_V1, 'last-modified': LAST_MODIFIED }), statusResponse(304));

      expect(await svc.refresh(true)).toEqual([{ id: 'hola', name: 'Hola (public catalog)', ok: true }]);
      expect(await svc.refresh(true)).toEqual([{ id: 'hola', name: 'Hola (public catalog)', ok: true }]);

      const [first, second] = fixture.requests;
      expect(first.headers.get('if-none-match')).toBeNull();
      expect(first.headers.get('if-modified-since')).toBeNull();
      expect(second.headers.get('if-none-match')).toBe(ETAG_V1);
      expect(second.headers.get('if-modified-since')).toBe(LAST_MODIFIED);

      // The 304 kept the cached catalog, and serving it needs no further fetch.
      expect(await appIds(svc)).toEqual(['oci-test']);
      expect(fixture.requests).toHaveLength(2);
    });

    test('a changed catalog replaces the cache, and its new ETag is the next validator', async () => {
      const svc = catalogService();
      fixture.respond(
        jsonResponse(CATALOG_V1, { etag: ETAG_V1 }),
        jsonResponse(CATALOG_V2, { etag: ETAG_V2 }),
        statusResponse(304),
      );

      await svc.refresh(true);
      expect(await appIds(svc)).toEqual(['oci-test']);

      await svc.refresh(true);
      expect(await appIds(svc)).toEqual(['added-later', 'oci-test']);

      await svc.refresh(true);
      expect(fixture.requests.map((r) => r.headers.get('if-none-match'))).toEqual([null, ETAG_V1, ETAG_V2]);
      // No Last-Modified was ever served, so none is ever sent.
      expect(fixture.requests.every((r) => r.headers.get('if-modified-since') === null)).toBe(true);
    });

    test('an unforced refresh inside the refresh interval does not refetch', async () => {
      const svc = catalogService();
      fixture.respond(jsonResponse(CATALOG_V1, { etag: ETAG_V1 }));

      await svc.refresh(true);
      expect(await svc.refresh(false)).toEqual([{ id: 'hola', name: 'Hola (public catalog)', ok: true }]);

      expect(fixture.requests).toHaveLength(1);
    });

    test('a first fetch that fails is reported with its reason, not swallowed', async () => {
      const svc = catalogService();
      fixture.respond(statusResponse(500), () => {
        throw new TypeError('fetch failed: connection refused');
      });

      expect(await svc.refresh(true)).toEqual([
        { id: 'hola', name: 'Hola (public catalog)', ok: false, error: 'Catalog fetch failed: 500' },
      ]);
      expect(await svc.refresh(true)).toEqual([
        { id: 'hola', name: 'Hola (public catalog)', ok: false, error: 'fetch failed: connection refused' },
      ]);
    });

    test('a refetch that fails after a successful load keeps serving the prior catalog', async () => {
      const svc = catalogService();
      fixture.respond(jsonResponse(CATALOG_V1, { etag: ETAG_V1 }), statusResponse(502));

      await svc.refresh(true);
      expect(await svc.refresh(true)).toEqual([{ id: 'hola', name: 'Hola (public catalog)', ok: true }]);

      expect(await appIds(svc)).toEqual(['oci-test']);
      expect(fixture.requests).toHaveLength(2);
    });
  });
});

describe('OCI bundle resolution', () => {
  test("getVersionDetail pulls the catalog version's OCI ref and returns the bundle's compose and manifest", async () => {
    const log: string[] = [];
    const svc = catalogService(await bundleService(log));
    fixture.respond(jsonResponse(CATALOG_V1));

    // `latest` resolves to the newest stable catalog version, 1.0.0.
    const detail = await svc.getVersionDetail('oci-test', 'latest');

    expect(detail.version).toBe('1.0.0');
    expect(detail.channel).toBe('stable');
    expect(detail.composeOverride).toBe(BUNDLE_COMPOSE);
    expect(detail.defaultEnv).toContainEqual(
      expect.objectContaining({ key: 'GREETING', value: 'hola', isSecret: false }),
    );
    // The pull targeted the ref the catalog published, not something derived from the app id,
    // pinned to the digest that ref resolved to.
    expect(log.filter((c) => c.startsWith('oras pull'))).toEqual([expect.stringContaining(` ${pinned(OCI_REF)} -o `)]);
  });

  test('getVersionDetail carries a valid backupExclude list and drops malformed entries (#705)', async () => {
    const manifest = BUNDLE_MANIFEST as Record<string, unknown>;
    Object.assign(manifest, { accepts: ['backup@1'], backupExclude: ['cache', '../escape', 'config/transcodes'] });
    try {
      const svc = catalogService(await bundleService([]));
      fixture.respond(jsonResponse(CATALOG_V1));
      const detail = await svc.getVersionDetail('oci-test', 'latest');
      expect(detail.backupExclude).toEqual(['cache', 'config/transcodes']);
    } finally {
      delete manifest.accepts;
      delete manifest.backupExclude;
    }
  });

  test('getVersionDetail leaves backupExclude absent for a manifest without it (#705)', async () => {
    const svc = catalogService(await bundleService([]));
    fixture.respond(jsonResponse(CATALOG_V1));
    const detail = await svc.getVersionDetail('oci-test', 'latest');
    expect(detail.backupExclude).toBeUndefined();
  });

  test('getVersionDetail names the app or version the catalog does not have', async () => {
    const log: string[] = [];
    const svc = catalogService(await bundleService(log));
    fixture.respond(jsonResponse(CATALOG_V1));

    await expect(svc.getVersionDetail('no-such-app', 'latest')).rejects.toThrow('APP_NOT_FOUND');
    await expect(svc.getVersionDetail('oci-test', '9.9.9')).rejects.toMatchObject({
      code: 'VERSION_NOT_FOUND',
      message: 'VERSION_NOT_FOUND: oci-test@9.9.9',
    });
    // Neither reached the registry.
    expect(log).toEqual([]);
  });

  test("getVersionDetail surfaces a failed pull as ORAS_PULL_FAILED, with the registry's reason", async () => {
    const svc = catalogService(await bundleService([], 'fail'));
    fixture.respond(jsonResponse(CATALOG_V1));

    const error = await svc.getVersionDetail('oci-test', '1.0.0').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BundleError);
    expect(error).toMatchObject({ code: 'ORAS_PULL_FAILED', status: 502 });
    expect((error as BundleError).message).toContain('401 Unauthorized');
  });

  test('getVersionDetail rejects a pulled bundle with no manifest.json as INVALID_BUNDLE_LAYOUT', async () => {
    const svc = catalogService(await bundleService([], 'no-manifest'));
    fixture.respond(jsonResponse(CATALOG_V1));

    await expect(svc.getVersionDetail('oci-test', '1.0.0')).rejects.toMatchObject({
      code: 'INVALID_BUNDLE_LAYOUT',
      status: 422,
      details: { errors: ['Missing manifest.json'] },
    });
  });
});

describe('Registry allowlist on bundle pulls', () => {
  const pull = (bundles: RealBundleService, ociRef: string, extraAllowlist?: string[]) =>
    bundles.ensurePulled({ appId: 'oci-test', version: '1.0.0', ociRef, extraAllowlist });

  test('an allowlisted ref is pulled', async () => {
    const log: string[] = [];
    const bundles = await bundleService(log);

    const info = await pull(bundles, OCI_REF);

    expect(info.digest).toBe(DIGEST);
    expect(existsSync(join(info.localPath, 'compose.yaml'))).toBe(true);
    expect(existsSync(join(info.localPath, 'manifest.json'))).toBe(true);
    expect(log.filter((c) => c.startsWith('oras pull'))).toEqual([expect.stringContaining(` ${pinned(OCI_REF)} -o `)]);
  });

  test('a ref outside the allowlist is refused before oras runs', async () => {
    const log: string[] = [];
    const bundles = await bundleService(log);
    const ref = 'malicious.registry.example.com/bad-image:latest';

    await expect(pull(bundles, ref)).rejects.toMatchObject({
      code: 'REF_NOT_ALLOWED',
      status: 403,
      details: { ref, suggestedGlob: 'malicious.registry.example.com/*', allowed: ['ghcr.io/try-hola/*'] },
    });
    expect(log).toEqual([]);
  });

  test('a lookalike host is not matched by substring', async () => {
    const log: string[] = [];
    const bundles = await bundleService(log);

    await expect(pull(bundles, 'ghcr.io.evil.example.com/try-hola/oci-test:1.0.0')).rejects.toMatchObject({
      code: 'REF_NOT_ALLOWED',
    });
    await expect(pull(bundles, 'ghcr.io/try-hola-evil/oci-test:1.0.0')).rejects.toMatchObject({
      code: 'REF_NOT_ALLOWED',
    });
    expect(log).toEqual([]);
  });

  test("a source's allowRegistries consent unlocks a registry outside the baseline", async () => {
    const log: string[] = [];
    const bundles = await bundleService(log);
    const ref = 'registry.example.com/team/app:1.0.0';

    const info = await pull(bundles, ref, ['registry.example.com/team/*']);

    expect(info.digest).toBe(DIGEST);
    expect(log.filter((c) => c.startsWith('oras pull'))).toEqual([expect.stringContaining(` ${pinned(ref)} -o `)]);
  });
});

describe('official verification of a by-reference bundle (spec 024, research R8)', () => {
  test("a ref in the official app's own catalog repository is pulled as the official source", async () => {
    const log: string[] = [];
    const svc = catalogService(await bundleService(log));
    fixture.respond(jsonResponse(CATALOG_V1));

    // An older tag of the same repository: not listed, but the same bundle repository.
    const ref = 'ghcr.io/try-hola/oci-test:0.9.0';
    const detail = await svc.getOfficialVersionDetailByRef('oci-test', '0.9.0', ref);

    expect(detail.version).toBe('0.9.0');
    expect(log.filter((c) => c.startsWith('oras pull'))).toEqual([expect.stringContaining(` ${pinned(ref)} -o `)]);
  });

  test('another repository whose name merely ends in the app id is refused before anything is pulled', async () => {
    const log: string[] = [];
    const svc = catalogService(await bundleService(log));
    fixture.respond(jsonResponse(CATALOG_V1));

    await expect(
      svc.getOfficialVersionDetailByRef('oci-test', '1.0.0', 'ghcr.io/try-hola/elsewhere/oci-test:1.0.0'),
    ).rejects.toThrow('REPOSITORY_NOT_IN_CATALOG');
    expect(log).toEqual([]);
  });
});
