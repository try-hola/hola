/**
 * Spec 017: the official catalog's qualification badge data.
 *
 * - `coerceCatalogQualification` narrows an untrusted index value.
 * - `displayedQualification` only ever LOWERS a level, for the running release.
 * - The server attaches it ONLY for the built-in official source (`hola`); a
 *   custom source's index cannot vouch for itself.
 * - It is display-only (FR-012): nothing a deployment is built from carries it.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import {
  coerceCatalogQualification,
  displayedQualification,
  holaMajorMinor,
  qualificationWasNote,
  type CatalogQualification,
} from '@hola/shared';
import { catalogConfig } from '../../config/catalog';
import { RealCatalogService } from '../../services/core/catalog';
import { MockCatalogSourceService } from '../../services/core/catalog-sources';
import { setRunningHolaVersionForTests } from '../../services/core/platform-compat';

const VERIFIED: CatalogQualification = {
  level: 'verified',
  criteriaVersion: 1,
  assessedVersion: '2.1.4',
  assessedAt: '2026-12-20',
  assessedBy: 'vm',
  platform: '0.12.0',
  limitations: [],
  evidenceUrl: 'https://github.com/try-hola/apps/blob/main/qualification/immich.json',
};

describe('coerceCatalogQualification', () => {
  test('rejects what it cannot read', () => {
    expect(coerceCatalogQualification(undefined)).toBeUndefined();
    expect(coerceCatalogQualification('verified')).toBeUndefined();
    expect(coerceCatalogQualification([])).toBeUndefined();
    expect(coerceCatalogQualification({ level: 'gold', limitations: [] })).toBeUndefined();
  });

  test('keeps a well-formed entry as is', () => {
    expect(coerceCatalogQualification(VERIFIED)).toEqual(VERIFIED);
  });

  test('narrows limitations: unknown severity → informational, non-https links and empty summaries dropped, capped', () => {
    const q = coerceCatalogQualification({
      level: 'community',
      criteriaVersion: 1,
      limitations: [
        {
          summary: 'Stats graphs are blank',
          severity: 'degraded',
          issues: ['https://github.com/try-hola/apps/issues/161', 'http://evil.test/x', 'javascript:alert(1)', 42],
        },
        { summary: 'Odd severity', severity: 'catastrophic', issues: [] },
        { summary: '   ', severity: 'blocking', issues: [] },
        { summary: 'x'.repeat(900), severity: 'informational' },
        ...Array.from({ length: 30 }, (_, i) => ({ summary: `n${i}`, severity: 'informational', issues: [] })),
      ],
    });
    expect(q?.limitations[0]).toEqual({
      summary: 'Stats graphs are blank',
      severity: 'degraded',
      issues: ['https://github.com/try-hola/apps/issues/161'],
    });
    expect(q?.limitations[1].severity).toBe('informational');
    expect(q?.limitations.some((l) => l.summary.trim() === '')).toBe(false);
    expect(q?.limitations[2].summary).toHaveLength(500);
    expect(q?.limitations).toHaveLength(20);
  });

  test('drops malformed dates, non-https evidence and an unknown declared level; keeps a null platform', () => {
    const q = coerceCatalogQualification({
      level: 'community',
      declaredLevel: 'platinum',
      criteriaVersion: 'one',
      assessedAt: '2026-02-30',
      platform: null,
      evidenceUrl: 'http://github.com/x',
      limitations: 'none',
    });
    expect(q).toEqual({ level: 'community', criteriaVersion: 1, platform: null, limitations: [] });
  });
});

describe('displayedQualification (lowering only)', () => {
  test('reads Hola release spellings', () => {
    expect(holaMajorMinor('0.12.0')).toBe('0.12');
    expect(holaMajorMinor('v0.12.3')).toBe('0.12');
    expect(holaMajorMinor('cli-v0.12.0-rc.1')).toBe('0.12');
    expect(holaMajorMinor('unknown')).toBeUndefined();
    expect(holaMajorMinor(null)).toBeUndefined();
  });

  test('a run on the same major.minor keeps Verified', () => {
    expect(displayedQualification(VERIFIED, '0.12.5')).toEqual(VERIFIED);
    expect(displayedQualification(VERIFIED, 'v0.12.0-rc.2')).toEqual(VERIFIED);
  });

  test('another release, an unknown release, or missing evidence lowers it to Community, saying why', () => {
    for (const [q, running, why] of [
      [VERIFIED, '0.13.0', /runs Hola 0\.13/],
      [VERIFIED, 'unknown', /cannot tell/],
      [{ ...VERIFIED, platform: null }, '0.12.0', /does not say/],
      [{ ...VERIFIED, assessedAt: undefined }, '0.12.0', /does not say/],
      [{ ...VERIFIED, platform: 'nightly' }, '0.12.0', /not a release/],
    ] as const) {
      const shown = displayedQualification(q, running);
      expect(shown.level).toBe('community');
      expect(shown.declaredLevel).toBe('verified');
      expect(shown.invalidated).toMatch(why);
    }
  });

  test('a blocking limitation always shows Experimental, whatever the entry declares', () => {
    const blocking = [{ summary: 'Backend dies on host boot', severity: 'blocking' as const, issues: [] }];
    for (const level of ['verified', 'community'] as const) {
      const shown = displayedQualification({ ...VERIFIED, level, limitations: blocking }, '0.12.0', '2.1.4');
      expect(shown.level).toBe('experimental');
      expect(shown.declaredLevel).toBe(level);
      expect(shown.invalidated).toMatch(/blocking limitation/);
    }
  });

  test('Verified needs a run on a Hola host, for the bundle version this host offers', () => {
    for (const assessedBy of ['registry-api', 'desk-review', 'local-docker', undefined]) {
      const shown = displayedQualification({ ...VERIFIED, assessedBy }, '0.12.0', '2.1.4');
      expect(shown).toMatchObject({ level: 'community', declaredLevel: 'verified' });
      expect(shown.invalidated).toMatch(/not on a Hola host/);
    }
    const older = displayedQualification(VERIFIED, '0.12.0', '2.1.3');
    expect(older).toMatchObject({ level: 'community', declaredLevel: 'verified' });
    expect(older.invalidated).toMatch(/2\.1\.4.*2\.1\.3/);
    expect(displayedQualification(VERIFIED, '0.12.0', null)).toMatchObject({ level: 'community' });
    expect(displayedQualification(VERIFIED, '0.12.0', '2.1.4')).toEqual(VERIFIED);
  });

  test('never raises: Community and Experimental pass through untouched', () => {
    const community: CatalogQualification = {
      ...VERIFIED,
      level: 'community',
      declaredLevel: 'verified',
      invalidated: 'Verified at 2.1.3; bundle 2.1.4 has not been qualified',
    };
    expect(displayedQualification(community, '0.12.0')).toEqual(community);
    const experimental: CatalogQualification = {
      level: 'experimental',
      criteriaVersion: 1,
      limitations: [{ summary: 'boot race', severity: 'blocking', issues: [] }],
    };
    expect(displayedQualification(experimental, '0.12.0')).toEqual(experimental);
  });
});

describe('qualificationWasNote (#686)', () => {
  const q = (
    level: CatalogQualification['level'],
    declaredLevel?: CatalogQualification['level'],
  ): CatalogQualification => ({
    level,
    criteriaVersion: 1,
    limitations: [],
    ...(declaredLevel ? { declaredLevel } : {}),
  });
  test('a lowered Verified record is "previously verified", never a "Verified"', () => {
    expect(qualificationWasNote(q('community', 'verified'))).toBe('previously verified');
    expect(qualificationWasNote(q('experimental', 'verified'))).toBe('previously verified');
  });
  test('another lowered level names what was declared', () => {
    expect(qualificationWasNote(q('experimental', 'community'))).toBe('declared community');
  });
  test('nothing when the level was not lowered', () => {
    expect(qualificationWasNote(q('verified'))).toBeUndefined();
    expect(qualificationWasNote(q('community', 'community'))).toBeUndefined();
  });
});

describe('RealCatalogService: qualification on the official source only', () => {
  const realFetch = globalThis.fetch;
  let prevCatalogUrl: string | undefined;

  const INDEXES: Record<string, unknown> = {
    'https://hola.test/catalog.json': {
      apps: [
        {
          id: 'immich',
          name: 'Immich',
          versions: [{ version: '2.1.4', refs: { oci: 'ghcr.io/try-hola/immich:2.1.4' } }],
          qualification: VERIFIED,
        },
        {
          id: 'postiz',
          name: 'Postiz',
          versions: [{ version: '2.2.2', refs: { oci: 'ghcr.io/try-hola/postiz:2.2.2' } }],
          qualification: {
            level: 'experimental',
            criteriaVersion: 1,
            limitations: [
              {
                summary: 'Backend dies on host boot',
                severity: 'blocking',
                issues: ['https://github.com/try-hola/apps/issues/134'],
              },
            ],
          },
        },
        { id: 'plain', name: 'Plain', versions: [{ version: '1.0.0', refs: { oci: 'ghcr.io/try-hola/plain:1.0.0' } }] },
        {
          id: 'junk',
          name: 'Junk',
          versions: [{ version: '1.0.0', refs: { oci: 'ghcr.io/try-hola/junk:1.0.0' } }],
          qualification: { level: 'legendary' },
        },
      ],
    },
    'https://acme.test/catalog.json': {
      apps: [
        // A custom source claiming Verified for itself: ignored.
        {
          id: 'cms',
          name: 'Acme CMS',
          versions: [{ version: '1.0.0', refs: { oci: 'ghcr.io/acme/cms:1.0.0' } }],
          qualification: VERIFIED,
        },
      ],
    },
  };

  beforeEach(() => {
    prevCatalogUrl = catalogConfig.catalogUrl;
    Object.assign(catalogConfig, { catalogUrl: 'https://hola.test/catalog.json' });
    setRunningHolaVersionForTests('0.12.1');
    globalThis.fetch = (async (input: unknown) => {
      const body = INDEXES[String(input)];
      if (!body) throw new Error(`unexpected url ${String(input)}`);
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    Object.assign(catalogConfig, { catalogUrl: prevCatalogUrl });
    setRunningHolaVersionForTests(undefined);
  });

  async function service(): Promise<RealCatalogService> {
    const sources = new MockCatalogSourceService();
    await sources.add({ id: 'acme', name: 'Acme', url: 'https://acme.test/catalog.json' });
    const svc = new RealCatalogService(undefined, sources, undefined);
    Object.assign(svc, {
      pullValidateBuild: async (a: { version: string }) => ({
        version: a.version,
        defaultEnv: [],
        defaults: { ports: [], volumes: [] },
      }),
    });
    return svc;
  }

  test('the listing carries the official qualification, lowered for this host, and nothing for a custom source', async () => {
    const { items } = await (await service()).listApps({ page: 1, limit: 50 });
    const by = new Map(items.map((a) => [`${a.source}/${a.id}`, a]));
    expect(by.get('hola/immich')?.qualification).toEqual(VERIFIED);
    expect(by.get('hola/postiz')?.qualification).toMatchObject({
      level: 'experimental',
      limitations: [{ severity: 'blocking' }],
    });
    expect(by.get('hola/plain')).not.toHaveProperty('qualification');
    expect(by.get('hola/junk')).not.toHaveProperty('qualification');
    expect(by.get('acme/cms')).toBeDefined();
    expect(by.get('acme/cms')).not.toHaveProperty('qualification');
  });

  test('a host offered an older bundle than the one verified (a platform floor) sees Community', async () => {
    INDEXES['https://hola.test/catalog.json'] = structuredClone(INDEXES['https://hola.test/catalog.json']);
    const index = INDEXES['https://hola.test/catalog.json'] as { apps: Array<{ id: string; versions: unknown[] }> };
    const immich = index.apps.find((a) => a.id === 'immich');
    if (!immich) throw new Error('fixture');
    const original = immich.versions;
    immich.versions = [
      { version: '2.1.3', refs: { oci: 'ghcr.io/try-hola/immich:2.1.3' } },
      { version: '2.1.4', refs: { oci: 'ghcr.io/try-hola/immich:2.1.4' }, minHolaVersion: '0.12.5' },
    ];
    try {
      const app = await (await service()).getApp('immich', 'hola');
      expect(app.version).toBe('2.1.3');
      expect(app.qualification).toMatchObject({ level: 'community', declaredLevel: 'verified' });
      expect(app.qualification?.invalidated).toMatch(/offered 2\.1\.3/);
    } finally {
      immich.versions = original;
    }
  });

  test('a host on another Hola release sees a Verified app as Community', async () => {
    setRunningHolaVersionForTests('0.13.0');
    const app = await (await service()).getApp('immich', 'hola');
    expect(app.qualification).toMatchObject({ level: 'community', declaredLevel: 'verified' });
    expect(app.qualification?.invalidated).toMatch(/0\.13/);
  });

  test('display-only: the version detail an install is built from never carries it', async () => {
    const detail = await (await service()).getVersionDetail('immich', 'latest', 'hola');
    expect(detail).not.toHaveProperty('qualification');
  });
});
