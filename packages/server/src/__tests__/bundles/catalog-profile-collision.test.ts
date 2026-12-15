/**
 * A bundle whose manifest declares two profile keys that map to the same
 * `HOLA_PROFILE_<KEY>` variable (#702, #710) is refused at the catalog, with
 * the collision named, and the refusal reaches draft creation unchanged.
 *
 * `coerceManifestProfiles` throws `ManifestProfilesError` for such a manifest
 * (unit-tested in manifest-profiles.test.ts). This drives the real
 * `RealCatalogService.getVersionDetail` over a staged bundle, the way
 * catalog-compose-override.test.ts does, to pin what an operator actually sees:
 * `MANIFEST_UNAVAILABLE` (422), not a bundle silently installed with one of the
 * two profiles dropped, and not the placeholder draft `getDraftDefaults` builds
 * for a bundle-less app.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm, mkdir, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { catalogConfig } from '../../config/catalog';
import { resetServices } from '../../services/simple-factory';
import { RealCatalogService } from '../../services/core/catalog';
import { RealDraftService } from '../../services/core/draft';
import { RealStorageService } from '../../services/core/storage';
import { BundleError } from '../../middleware/error-mapping';

type CatalogArg = ConstructorParameters<typeof RealDraftService>[1];
type ValidationArg = ConstructorParameters<typeof RealDraftService>[2];

const APP_ID = 'collideapp';
const VERSION = '1.0.0';

const COMPOSE = `services:
  collideapp:
    image: nginx:1.27
  cuda:
    image: nginx:1.27
    profiles: [gpu.cuda]
  cuda-alt:
    image: nginx:1.27
    profiles: [gpu-cuda]
`;

/** `gpu.cuda` and `gpu-cuda` are different Compose profiles but both read `HOLA_PROFILE_GPU_CUDA`. */
const MANIFEST = JSON.stringify({
  name: APP_ID,
  ingress: { service: 'collideapp', port: 80 },
  profiles: [
    { key: 'gpu.cuda', label: 'CUDA' },
    { key: 'gpu-cuda', label: 'CUDA (alternate)' },
  ],
  defaults: { ports: [{ container: 80, protocol: 'tcp' }] },
});

const COLLISION = "Manifest profiles 'gpu.cuda' and 'gpu-cuda' both map to the variable HOLA_PROFILE_GPU_CUDA; rename one of them.";

function dataUrlCatalog(): string {
  const catalog = {
    apps: [
      { id: APP_ID, name: 'Collide App', versions: [{ version: VERSION, refs: { oci: `ghcr.io/try-hola/${APP_ID}:${VERSION}` } }] },
    ],
  };
  return 'data:application/json,' + encodeURIComponent(JSON.stringify(catalog));
}

describe('a manifest whose profile keys collide on HOLA_PROFILE_* (#702)', () => {
  let dataRoot: string;
  let prevDataDir: string | undefined;
  let prevNodeEnv: string | undefined;
  let prevCatalogUrl: string | undefined;

  beforeEach(async () => {
    prevDataDir = process.env.HOLA_DATA_DIR;
    prevNodeEnv = process.env.NODE_ENV;
    prevCatalogUrl = catalogConfig.catalogUrl;

    dataRoot = await mkdtemp(join(tmpdir(), 'hola-catalog-collide-'));
    process.env.HOLA_DATA_DIR = dataRoot;
    process.env.NODE_ENV = 'test'; // → MockBundleService (no ORAS/allowlist)
    resetServices();

    // Where MockBundleService.ensurePulled returns it:
    // <HOLA_DATA_DIR>/mock-bundles/<appId>/<version>/{compose.yaml,manifest.json}
    const bundleDir = join(dataRoot, 'mock-bundles', APP_ID, VERSION);
    await mkdir(bundleDir, { recursive: true });
    await writeFile(join(bundleDir, 'compose.yaml'), COMPOSE);
    await writeFile(join(bundleDir, 'manifest.json'), MANIFEST);

    Object.assign(catalogConfig, { catalogUrl: dataUrlCatalog() });
  });

  afterEach(async () => {
    Object.assign(catalogConfig, { catalogUrl: prevCatalogUrl });
    if (prevDataDir === undefined) delete process.env.HOLA_DATA_DIR;
    else process.env.HOLA_DATA_DIR = prevDataDir;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    resetServices();
    await rm(dataRoot, { recursive: true, force: true });
  });

  async function versionDetailError(svc: RealCatalogService): Promise<unknown> {
    try {
      await svc.getVersionDetail(APP_ID, VERSION);
    } catch (err) {
      return err;
    }
    throw new Error('expected getVersionDetail to refuse the bundle');
  }

  test('getVersionDetail refuses the bundle as MANIFEST_UNAVAILABLE (422), naming both keys and the variable', async () => {
    const err = await versionDetailError(new RealCatalogService());
    expect(err).toBeInstanceOf(BundleError);
    const bundleErr = err as BundleError;
    expect(bundleErr.code).toBe('MANIFEST_UNAVAILABLE');
    expect(bundleErr.status).toBe(422);
    expect(bundleErr.message).toBe(`MANIFEST_UNAVAILABLE: ${COLLISION}`);
    expect((bundleErr.cause as Error).name).toBe('ManifestProfilesError');
  });

  test('draft creation from the catalog surfaces the same refusal instead of a placeholder draft', async () => {
    const storage = new RealStorageService({ holaDir: dataRoot });
    const validation = {
      validateDraft: async () => ({ ok: true, errors: [], warnings: [] }),
      preflightCheck: async () => ({ ok: true, checks: [] }),
    } as unknown as ValidationArg;
    const drafts = new RealDraftService(storage, new RealCatalogService() as unknown as CatalogArg, validation);

    let err: unknown;
    try {
      await drafts.createDraft({ appId: APP_ID, version: VERSION });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(BundleError);
    expect((err as BundleError).code).toBe('MANIFEST_UNAVAILABLE');
    expect((err as BundleError).status).toBe(422);
    expect((err as Error).message).toContain(COLLISION);
    // Nothing was staged for an install.
    expect(await storage.fileExists('drafts')).toBe(false);
  });
});
