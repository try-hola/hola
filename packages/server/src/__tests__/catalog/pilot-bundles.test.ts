/**
 * Spec 002, slice 06: the two MCP pilot bundles (Omnigraph, Hindsight) as hola reads them.
 *
 * The bundles' `manifest.json` and `compose.yaml` are vendored under
 * `fixtures/mcp/pilot/` VERBATIM from try-hola/apps at PILOT_FIXTURE_REF, the same mechanism as the
 * apps manifest schema (`manifest-agreement.test.ts`): the hash table below fails when a vendored
 * file is edited by hand, and a refresh is "copy from the apps commit, update the ref and the table".
 *
 * Hermetic: no Docker, no network. What it proves — through the REAL coercers, `resolveMcpEndpoints`,
 * `mergeUpgradeAppEnv` and the platform-floor code — is what slice 06 says about the bundles' shape:
 * endpoints, bank slots, scoped credentials, the closed-by-default direct route that an upgrade keeps
 * open, and the floor that keeps an older host from installing them (P1, P2, P7 (hermetic half), P11
 * (config half)). The real images are exercised by `integration/mcp-pilot.it.ts`.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { checkPlatformCompat, type AppEnvVar } from '@hola/shared';
import { validateParamSpec, validateParams } from '@hola/shared/param-validate';

import { catalogConfig } from '../../config/catalog';
import { ValidationError } from '../../middleware/error-mapping';
import { coerceManifestEnvVar, RealCatalogService } from '../../services/core/catalog';
import { coerceManifestMcp, resolveMcpEndpoints } from '../../services/core/manifest-mcp';
import { assertPlatformCompat, setRunningHolaVersionForTests } from '../../services/core/platform-compat';
import { mergeUpgradeAppEnv } from '../../services/core/upgrade-env';

/** try-hola/apps commit the vendored bundles were copied from (`main`, the published bundles). */
const PILOT_FIXTURE_REF = '11514a8a8edbefc496345308fd3e902c0238206b';
const PILOT_FIXTURE_SHA256: Record<string, string> = {
  'omnigraph/manifest.json': '2676c92a4f50e7a84e1b8eb136ad5336b5e2061469b259cb899920fab878ecfa',
  'omnigraph/compose.yaml': '1330699c8aa572661c7721e0f40cfc3aa088d5b7fa650572fb439a7debc5332f',
  'hindsight/manifest.json': '1e2031d26a887be18c48816e5dfed9e89cdbe4ce7ad9934bb65d2f93dbe964fa',
  'hindsight/compose.yaml': '6116683fad761c860496c032e49bac7e273395a72e87572ed422ead569a9302a',
};

const DIR = join(import.meta.dir, '../fixtures/mcp/pilot');
const text = (rel: string) => readFileSync(join(DIR, rel), 'utf8');
const json = (rel: string) =>
  JSON.parse(text(rel)) as Record<string, unknown> & {
    defaultEnv: Record<string, unknown>[];
    mcp: unknown;
    minHolaVersion: string;
    version: string;
    accepts: string[];
  };

const logger = {
  warn: () => undefined,
  info: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as never;
const rows = (app: string): AppEnvVar[] =>
  json(`${app}/manifest.json`).defaultEnv.map((r) =>
    coerceManifestEnvVar(r, logger, {
      appId: app,
      version: String(json(`${app}/manifest.json`).version),
    }),
  );
/** What the install wizard / CLI leaves in the env at finalize: every generated secret minted. */
const filled = (env: AppEnvVar[]): AppEnvVar[] =>
  env.map((e) => (e.generate ? { ...e, value: `${e.key.toLowerCase()}-0123456789abcdef` } : e));
const endpoints = (app: string) => {
  const m = json(`${app}/manifest.json`);
  return coerceManifestMcp(m.mcp, rows(app), logger, { appId: app })!;
};

describe('the vendored pilot bundles are the apps branch at a pinned commit', () => {
  test('a recorded commit and a hash per vendored file', () => {
    expect(PILOT_FIXTURE_REF).toMatch(/^[0-9a-f]{40}$/);
    for (const [rel, want] of Object.entries(PILOT_FIXTURE_SHA256)) {
      expect({
        rel,
        sha: createHash('sha256')
          .update(readFileSync(join(DIR, rel)))
          .digest('hex'),
      }).toEqual({ rel, sha: want });
    }
  });
});

describe('the pilot manifests through the real coercers', () => {
  test('every row of both bundles is a well-formed param spec', () => {
    for (const app of ['omnigraph', 'hindsight']) {
      for (const row of rows(app))
        expect({
          app,
          key: row.key,
          issues: validateParamSpec(row).map((i) => i.message),
        }).toEqual({ app, key: row.key, issues: [] });
    }
  });

  test('both bundles accept mcp@1 and read their endpoints (P1)', () => {
    expect(json('omnigraph/manifest.json').accepts).toContain('mcp@1');
    expect(json('hindsight/manifest.json').accepts).toContain('mcp@1');
    expect(endpoints('omnigraph').map((e) => e.id)).toEqual(['graphs']);
    expect(endpoints('hindsight').map((e) => e.id)).toEqual(['bank1', 'bank2', 'bank3']);
  });

  test('the gateway credential of each endpoint is a generated MCP-only secret, never the admin credential (P3, P4)', () => {
    for (const e of endpoints('omnigraph'))
      expect(e.auth).toEqual({
        mode: 'bearer',
        secretEnv: 'OMNIGRAPH_MCP_TOKEN',
      });
    for (const e of endpoints('hindsight'))
      expect(e.auth).toEqual({
        mode: 'bearer',
        secretEnv: 'HINDSIGHT_MCP_TOKEN',
      });
    const byKey = (app: string, key: string) => rows(app).find((r) => r.key === key)!;
    for (const [app, key, admin] of [
      ['omnigraph', 'OMNIGRAPH_MCP_TOKEN', 'OMNIGRAPH_TOKEN'],
      ['hindsight', 'HINDSIGHT_MCP_TOKEN', 'HINDSIGHT_API_KEY'],
    ] as const) {
      expect(byKey(app, key)).toMatchObject({
        isSecret: true,
        required: true,
        generate: { kind: 'hex', length: 32 },
      });
      expect(byKey(app, admin).key).not.toBe(key);
    }
  });

  test('a filled install resolves: Omnigraph graphs ok; Hindsight bank1 ok, empty optional bank2/bank3 unused (P7, #767)', () => {
    const og = resolveMcpEndpoints(endpoints('omnigraph'), text('omnigraph/compose.yaml'), filled(rows('omnigraph')));
    expect(og).toEqual({ graphs: { status: 'ok', path: '/mcp' } });
    const hs = resolveMcpEndpoints(endpoints('hindsight'), text('hindsight/compose.yaml'), filled(rows('hindsight')));
    expect(hs).toEqual({
      bank1: { status: 'ok', path: '/mcp/default/' },
      bank2: { status: 'unused', setting: 'HINDSIGHT_MCP_BANK_2' },
      bank3: { status: 'unused', setting: 'HINDSIGHT_MCP_BANK_3' },
    });
  });

  test('naming the other slots makes them consentable, with the bank in the path', () => {
    const env = filled(rows('hindsight')).map((e) =>
      e.key === 'HINDSIGHT_MCP_BANK_2' ? { ...e, value: 'team.notes~1' } : e,
    );
    const hs = resolveMcpEndpoints(endpoints('hindsight'), text('hindsight/compose.yaml'), env);
    expect(hs.bank2).toEqual({ status: 'ok', path: '/mcp/team.notes~1/' });
  });

  test('before the wizard fills the generated token the endpoint is invalid (secret-empty), so the fill must precede finalize', () => {
    const hs = resolveMcpEndpoints(endpoints('hindsight'), text('hindsight/compose.yaml'), rows('hindsight'));
    expect(hs.bank1).toEqual({ status: 'invalid', reason: 'secret-empty' });
  });

  test('the bank settings carry the parameter grammar, so the wizard rejects a bad name before finalize', () => {
    const bank2 = rows('hindsight').find((r) => r.key === 'HINDSIGHT_MCP_BANK_2')!;
    for (const bad of ['a/b', '..', 'a b', 'é', '%2e', 'x'.repeat(65)])
      expect(validateParams([{ ...bank2, value: bad }]).length).toBeGreaterThan(0);
    for (const good of ['default', 'a.b~c_d-1', 'x'.repeat(64)])
      expect(validateParams([{ ...bank2, value: good }])).toEqual([]);
    expect(validateParams([{ ...bank2, value: '' }])).toEqual([]);
  });

  test('neither bundle publishes a host port, an external network or a network alias (apps get no external reach)', () => {
    for (const app of ['omnigraph', 'hindsight']) {
      const compose = text(`${app}/compose.yaml`);
      expect(compose).not.toMatch(/^\s+ports:/m);
      expect(compose).not.toMatch(/external:\s*true/);
      expect(compose).not.toMatch(/^\s+aliases:/m);
      expect(compose).not.toMatch(/network_mode:/);
    }
  });
});

describe('the direct route is closed on a new install and kept open by an upgrade (P11, config half)', () => {
  const MODE: Record<string, string> = {
    omnigraph: 'OMNIGRAPH_MCP_DIRECT_ROUTE',
    hindsight: 'HINDSIGHT_MCP_DIRECT_ROUTE',
  };
  const TOKEN: Record<string, string> = {
    omnigraph: 'OMNIGRAPH_MCP_TOKEN',
    hindsight: 'HINDSIGHT_MCP_TOKEN',
  };
  /** Env of the published releases (Omnigraph 0.1.1, Hindsight 0.2.1): none of the pilot keys. */
  const RUNNING: Record<string, Record<string, string>> = {
    omnigraph: { OMNIGRAPH_TOKEN: 'admin-token-of-the-running-release' },
    hindsight: {
      HINDSIGHT_API_KEY: 'rest-key-of-the-running-release',
      DB_PASSWORD: 'db',
      LLM_PROVIDER: 'anthropic',
      LLM_API_KEY: '',
      LLM_MODEL: '',
      LLM_BASE_URL: '',
    },
  };

  test('a fresh install defaults to gateway-only', () => {
    for (const app of ['omnigraph', 'hindsight'])
      expect(rows(app).find((r) => r.key === MODE[app])!.value).toBe('gateway-only');
  });

  test('the field survives the coercer and names a valid option', () => {
    for (const app of ['omnigraph', 'hindsight']) {
      const row = rows(app).find((r) => r.key === MODE[app])!;
      expect(row.upgradeValue).toBe('direct');
      expect(row.options!.map((o) => o.value).sort()).toEqual(['direct', 'gateway-only']);
    }
  });

  test('an upgrade from the published release gets direct, mints the MCP token and keeps everything else', () => {
    for (const app of ['omnigraph', 'hindsight']) {
      const merged = mergeUpgradeAppEnv(rows(app), RUNNING[app]!);
      const byKey = Object.fromEntries(merged.map((e) => [e.key, e.value]));
      expect(byKey[MODE[app]!]).toBe('direct');
      expect(byKey[TOKEN[app]!]).toMatch(/^[0-9a-f]{64}$/);
      for (const [k, v] of Object.entries(RUNNING[app]!)) expect(byKey[k]).toBe(v);
      if (app === 'hindsight') expect(byKey.HINDSIGHT_MCP_BANK_1).toBe('default');
    }
  });

  test('a later upgrade keeps whatever the operator chose', () => {
    for (const app of ['omnigraph', 'hindsight']) {
      const second = {
        ...RUNNING[app]!,
        [MODE[app]!]: 'gateway-only',
        [TOKEN[app]!]: 'minted-earlier',
      };
      const byKey = Object.fromEntries(mergeUpgradeAppEnv(rows(app), second).map((e) => [e.key, e.value]));
      expect(byKey[MODE[app]!]).toBe('gateway-only');
      expect(byKey[TOKEN[app]!]).toBe('minted-earlier');
    }
  });
});

describe('an older Hola never gets a pilot bundle (P2)', () => {
  const RC = '0.11.0-rc.19';
  const dataUrl = (obj: unknown) => `data:application/json,${encodeURIComponent(JSON.stringify(obj))}`;
  let previousUrl: string | undefined;
  beforeEach(() => {
    previousUrl = catalogConfig.catalogUrl;
    setRunningHolaVersionForTests(RC);
  });
  afterEach(() => {
    Object.assign(catalogConfig, { catalogUrl: previousUrl });
    setRunningHolaVersionForTests(undefined);
  });

  test('each bundle declares a floor that the newest release candidate does not meet', () => {
    for (const app of ['omnigraph', 'hindsight']) {
      const floor = json(`${app}/manifest.json`).minHolaVersion;
      expect(typeof floor).toBe('string');
      expect(checkPlatformCompat(RC, floor)).toMatchObject({
        ok: false,
        code: 'hola-version-too-old',
      });
      expect(checkPlatformCompat(floor, floor)).toEqual({ ok: true });
    }
  });

  test('finalize refuses a pilot version with HOLA_VERSION_TOO_OLD', () => {
    for (const app of ['omnigraph', 'hindsight']) {
      const m = json(`${app}/manifest.json`);
      let caught: unknown;
      try {
        assertPlatformCompat(m.minHolaVersion, {
          appId: app,
          version: m.version,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ValidationError);
      expect((caught as ValidationError).details).toMatchObject({
        code: 'HOLA_VERSION_TOO_OLD',
        required: m.minHolaVersion,
        running: RC,
      });
    }
  });

  test('the catalog lists the pilot version only as incompatible and offers the previous release', async () => {
    const entry = (app: string, version: string, floor?: string) => ({
      version,
      channel: 'stable',
      ...(floor ? { minHolaVersion: floor } : {}),
      refs: { oci: `ghcr.io/try-hola/${app}:${version}` },
    });
    const og = json('omnigraph/manifest.json');
    const hs = json('hindsight/manifest.json');
    Object.assign(catalogConfig, {
      catalogUrl: dataUrl({
        apps: [
          {
            id: 'omnigraph',
            name: 'Omnigraph',
            versions: [entry('omnigraph', '0.1.1')],
            gatedVersions: [entry('omnigraph', og.version, og.minHolaVersion)],
          },
          {
            id: 'hindsight',
            name: 'Hindsight',
            versions: [entry('hindsight', '0.2.1')],
            gatedVersions: [entry('hindsight', hs.version, hs.minHolaVersion)],
          },
        ],
      }),
    });
    const svc = new RealCatalogService();
    Object.assign(svc, {
      pullValidateBuild: async (a: { version: string }) => ({
        version: a.version,
        defaultEnv: [],
        defaults: { ports: [], volumes: [] },
      }),
    });
    for (const [id, pilot, previous] of [
      ['omnigraph', og.version, '0.1.1'],
      ['hindsight', hs.version, '0.2.1'],
    ] as const) {
      const versions = new Map((await svc.getVersions(id)).items.map((v) => [v.version, v]));
      expect(versions.get(pilot)).toMatchObject({ compatible: false });
      expect(versions.get(previous)).toMatchObject({ version: previous });
      expect(versions.get(previous)).not.toHaveProperty('minHolaVersion');
      expect((await svc.getVersionDetail(id, 'latest')).version).toBe(previous);
      expect((await svc.listApps({ page: 1, limit: 12 })).items.find((a) => a.id === id)?.version).toBe(previous);
    }
  });
});
