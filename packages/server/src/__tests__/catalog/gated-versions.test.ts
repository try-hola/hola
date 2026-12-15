/**
 * Spec 015 (hola#417): the catalog index's `gatedVersions[]` and the platform
 * floor read from a bundle manifest.
 *
 * The protection for hosts that predate enforcement is structural: a version
 * declaring `minHolaVersion` is listed ONLY under `gatedVersions[]`, which an
 * old server never reads (it reads `app.versions ?? []` and ignores unknown
 * keys). The "old reader" test below simulates that reader on the same index.
 *
 * Served from a `data:` URL — no network, no ORAS (template: catalog-channels).
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { catalogConfig } from '../../config/catalog';
import { RealCatalogService } from '../../services/core/catalog';
import { setRunningHolaVersionForTests } from '../../services/core/platform-compat';
import { ValidationError } from '../../middleware/error-mapping';

function dataUrl(obj: unknown): string {
  return 'data:application/json,' + encodeURIComponent(JSON.stringify(obj));
}

const RUNNING = '0.11.0-rc.18';

const CATALOG = {
  apps: [
    {
      // Floor-free 1.0.0 stays in versions[]; 1.1.0 needs a newer Hola.
      id: 'vault',
      name: 'Vault',
      versions: [{ version: '1.0.0', channel: 'stable', refs: { oci: 'ghcr.io/try-hola/vault:1.0.0' } }],
      gatedVersions: [
        { version: '1.1.0', channel: 'stable', minHolaVersion: '0.12.0', refs: { oci: 'ghcr.io/try-hola/vault:1.1.0' } },
        // Satisfied by the running host: offered.
        { version: '1.0.5', channel: 'stable', minHolaVersion: '0.11.0-rc.1', refs: { oci: 'ghcr.io/try-hola/vault:1.0.5' } },
        // No readable floor: cannot be judged, dropped.
        { version: '1.0.9', channel: 'stable', minHolaVersion: 'soon', refs: { oci: 'ghcr.io/try-hola/vault:1.0.9' } },
        { version: '1.0.8', channel: 'stable', refs: { oci: 'ghcr.io/try-hola/vault:1.0.8' } },
        // Duplicate of an ordinary entry: the ordinary one wins.
        { version: '1.0.0', channel: 'stable', minHolaVersion: '9.0.0', refs: { oci: 'ghcr.io/try-hola/vault:1.0.0-gated' } },
      ],
    },
    {
      // A new app whose only versions all need a newer Hola.
      id: 'newapp',
      name: 'New App',
      versions: [],
      gatedVersions: [
        { version: '0.2.0', channel: 'stable', minHolaVersion: '0.13.0', refs: { oci: 'ghcr.io/try-hola/newapp:0.2.0' } },
        { version: '0.1.0', channel: 'stable', minHolaVersion: '0.12.0', refs: { oci: 'ghcr.io/try-hola/newapp:0.1.0' } },
      ],
    },
  ],
};

describe('Catalog gatedVersions[] (spec 015)', () => {
  let prevCatalogUrl: string | undefined;

  beforeEach(() => {
    prevCatalogUrl = catalogConfig.catalogUrl;
    Object.assign(catalogConfig, { catalogUrl: dataUrl(CATALOG) });
    setRunningHolaVersionForTests(RUNNING);
  });

  afterEach(() => {
    Object.assign(catalogConfig, { catalogUrl: prevCatalogUrl });
    setRunningHolaVersionForTests(undefined);
  });

  function makeService(): RealCatalogService {
    const svc = new RealCatalogService();
    Object.assign(svc, {
      pullValidateBuild: async (a: { version: string }) => ({
        version: a.version,
        defaultEnv: [],
        defaults: { ports: [], volumes: [] },
      }),
    });
    return svc;
  }

  test('an OLD reader (versions[] only) never sees a floor-declaring version', () => {
    for (const app of CATALOG.apps) {
      const oldView = (app.versions ?? []) as Array<{ minHolaVersion?: string }>;
      expect(oldView.filter(v => v.minHolaVersion !== undefined)).toEqual([]);
    }
    expect(CATALOG.apps.find(a => a.id === 'newapp')?.versions).toEqual([]);
  });

  test('the enforcement-capable reader merges both lists, dedupes (ordinary wins) and drops unjudgeable gated entries', async () => {
    const res = await makeService().getVersions('vault');
    const byVersion = new Map(res.items.map(v => [v.version, v]));
    expect([...byVersion.keys()].sort()).toEqual(['1.0.0', '1.0.5', '1.1.0']);
    expect(byVersion.get('1.0.0')).not.toHaveProperty('minHolaVersion');
    expect(byVersion.get('1.0.5')).toMatchObject({ minHolaVersion: '0.11.0-rc.1', compatible: true });
    expect(byVersion.get('1.1.0')).toMatchObject({ minHolaVersion: '0.12.0', compatible: false });
  });

  test('latest resolves to the newest COMPATIBLE version; the incompatible newer one is never auto-selected', async () => {
    const detail = await makeService().getVersionDetail('vault', 'latest');
    expect(detail.version).toBe('1.0.5');
  });

  test('a pinned incompatible version is still resolvable (so clients can show why) — enforcement refuses it later', async () => {
    const detail = await makeService().getVersionDetail('vault', '1.1.0');
    expect(detail.version).toBe('1.1.0');
  });

  test('the catalog listing advertises the newest compatible stable version', async () => {
    const res = await makeService().listApps({ page: 1, limit: 12 });
    expect(res.items.find(a => a.id === 'vault')?.version).toBe('1.0.5');
    expect(res.items.find(a => a.id === 'newapp')?.version).toBeUndefined();
  });

  test('when every version needs a newer Hola, latest is refused with HOLA_VERSION_TOO_OLD naming the lowest floor', async () => {
    let caught: unknown;
    try {
      await makeService().getVersionDetail('newapp', 'latest');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ValidationError);
    expect((caught as ValidationError).details).toMatchObject({ code: 'HOLA_VERSION_TOO_OLD', required: '0.12.0', running: RUNNING });
  });
});

describe('Bundle manifest minHolaVersion / ingress.largeUploads (spec 015)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hola-manifest-floor-'));
    setRunningHolaVersionForTests(RUNNING);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    setRunningHolaVersionForTests(undefined);
  });

  async function detailFor(manifest: Record<string, unknown>) {
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ name: 'x', version: '1.0.0', ingress: { service: 'x', port: 80 }, ...manifest }));
    await writeFile(join(dir, 'compose.yaml'), 'services:\n  x:\n    image: nginx:1.27\n');
    const svc = new RealCatalogService() as unknown as {
      buildDetailFromBundle: (p: string, v: string, a?: string) => Record<string, unknown>;
    };
    return svc.buildDetailFromBundle(dir, '1.0.0', 'x');
  }

  test('no floor: neither field is present (existing bundles unchanged)', async () => {
    const d = await detailFor({});
    expect(d).not.toHaveProperty('minHolaVersion');
    expect(d).not.toHaveProperty('platformCompat');
    expect(d).not.toHaveProperty('largeUploads');
  });

  test('a satisfied floor is carried with an ok verdict', async () => {
    const d = await detailFor({ minHolaVersion: '0.11.0-rc.1' });
    expect(d.minHolaVersion).toBe('0.11.0-rc.1');
    expect(d.platformCompat).toEqual({ ok: true });
  });

  test('an unsatisfied floor is carried with the refusal verdict', async () => {
    const d = await detailFor({ minHolaVersion: '0.12.0' });
    expect(d.platformCompat).toMatchObject({ ok: false, code: 'hola-version-too-old', required: '0.12.0', running: RUNNING });
  });

  test('a malformed or non-string floor is KEPT so enforcement refuses it, never dropped', async () => {
    expect((await detailFor({ minHolaVersion: 'next' })).platformCompat).toMatchObject({ ok: false, code: 'min-hola-version-malformed' });
    const numeric = await detailFor({ minHolaVersion: 12 });
    expect(numeric.minHolaVersion).toBe('12');
    expect(numeric.platformCompat).toMatchObject({ ok: false, code: 'min-hola-version-malformed' });
  });

  test('ingress.largeUploads is honoured only as a literal true', async () => {
    expect((await detailFor({ ingress: { service: 'x', port: 80, largeUploads: true } })).largeUploads).toBe(true);
    expect(await detailFor({ ingress: { service: 'x', port: 80, largeUploads: 'yes' } })).not.toHaveProperty('largeUploads');
  });
});
