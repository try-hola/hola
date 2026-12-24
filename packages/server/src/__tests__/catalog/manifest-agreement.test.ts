/**
 * hola#642: the manifest fields this server reads agree with try-hola/apps'
 * `schemas/manifest.schema.json`. Hermetic: the apps schema is a committed fixture,
 * copied verbatim from try-hola/apps at APPS_FIXTURE_REF (refresh it from the apps commit
 * that changes a field, per docs/MANIFEST_AGREEMENT.md). The live comparison against apps
 * `main` runs in `.github/workflows/manifest-agreement.yml`.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { checkPlatformCompat, HOLA_VERSION_PATTERN } from '@hola/shared';

import { appsSchemaUrl, main } from '../../check-manifest-agreement';
import type { Io } from '../../check-manifest-agreement';
import {
  appsValidatorRules,
  buildContract,
  checkContractRefAgreement,
  checkManifestAgreement,
  MANIFEST_FIELD_CONTRACT,
  schemaAccepts,
} from '../../services/core/manifest-contract';
import { coerceManifestPlatformFields } from '../../services/core/manifest-platform-fields';

/**
 * try-hola/apps commit the fixture was copied from: the merge of try-hola/apps#324 on `main`
 * (`backupExclude`, hola#705, and `auth.oidc.roleClaim.shape`, hola#704, on top of the `mcp`,
 * `profiles` and `upgradeValue` schema).
 */
const APPS_FIXTURE_REF = '633eb88c16c55f215ece3681fce5718f959d1ad7';
const FIXTURE_PATH = join(import.meta.dir, '../fixtures/apps-manifest.schema.json');
const FIXTURE_TEXT = readFileSync(FIXTURE_PATH, 'utf8');

type Schema = {
  properties: Record<string, Record<string, unknown> & { properties?: Record<string, Record<string, unknown>> }>;
};
const fixture = (): Schema => JSON.parse(FIXTURE_TEXT) as Schema;
const rules = (schema: unknown, contract = MANIFEST_FIELD_CONTRACT): string[] =>
  checkManifestAgreement(schema, contract).map((f) => `${f.path} ${f.rule}`);

describe('manifest field agreement with try-hola/apps (fixture)', () => {
  test('the fixture schema agrees with the server', () => {
    expect(APPS_FIXTURE_REF).toMatch(/^[0-9a-f]{40}$/);
    expect(checkManifestAgreement(JSON.parse(FIXTURE_TEXT))).toEqual([]);
  });

  test('covers at least minHolaVersion, multiInstance, ingress.largeUploads and ingress.service', () => {
    const paths = MANIFEST_FIELD_CONTRACT.map((c) => c.path);
    for (const p of ['minHolaVersion', 'multiInstance', 'ingress.largeUploads', 'ingress.service'])
      expect(paths).toContain(p);
  });

  test('the server pattern is the one the apps schema carries, and the probes exercise both sides of it', () => {
    expect(fixture().properties.minHolaVersion!.pattern).toBe(HOLA_VERSION_PATTERN.source);
    const node = fixture().properties.minHolaVersion!;
    const floor = MANIFEST_FIELD_CONTRACT.find((c) => c.path === 'minHolaVersion')!;
    const verdicts = floor.probes.map((p) => schemaAccepts(node, p));
    expect(verdicts).toContain(true);
    expect(verdicts).toContain(false);
  });
});

describe('apps-side drift is a mismatch', () => {
  test('a changed minHolaVersion pattern (both the keyword and the probes disagree)', () => {
    const s = fixture();
    s.properties.minHolaVersion!.pattern = '^\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?$'; // no leading v
    expect(rules(s)).toEqual(['minHolaVersion pattern-mismatch', 'minHolaVersion schema-rejects-server-honours']);
    const loose = fixture();
    loose.properties.minHolaVersion!.pattern = '^v?\\d+\\.\\d+(\\.\\d+)?$'; // accepts 1.2, which the server refuses
    const found = checkManifestAgreement(loose);
    expect(found.map((f) => f.rule)).toContain('schema-accepts-server-drops');
    expect(found.find((f) => f.rule === 'schema-accepts-server-drops')!.detail).toContain('"1.2"');
  });

  test('multiInstance or largeUploads re-typed as a string the server drops', () => {
    const s = fixture();
    s.properties.multiInstance = { type: 'string', enum: ['true', 'false'] };
    // `true` is now rejected but still honoured; "true" and "false" are accepted but dropped.
    expect(rules(s)).toEqual([
      'multiInstance type-mismatch',
      'multiInstance schema-rejects-server-honours',
      'multiInstance schema-accepts-server-drops',
      'multiInstance schema-accepts-server-drops',
    ]);
    const u = fixture();
    u.properties.ingress!.properties!.largeUploads = { type: ['boolean', 'string'] };
    expect(rules(u)).toContain('ingress.largeUploads schema-accepts-server-drops');
  });

  test('a field the server reads is missing or renamed in the apps schema', () => {
    const s = fixture();
    delete s.properties.ingress!.properties!.largeUploads;
    s.properties.minVersion = s.properties.minHolaVersion!;
    delete s.properties.minHolaVersion;
    expect(rules(s)).toEqual(['minHolaVersion missing-in-schema', 'ingress.largeUploads missing-in-schema']);
  });

  test('ingress.service that accepts a blank value the server ignores (the gap fixed in apps 0773280)', () => {
    const s = fixture();
    delete s.properties.ingress!.properties!.service!.pattern;
    const found = checkManifestAgreement(s);
    expect(found.map((f) => `${f.path} ${f.rule}`)).toEqual([
      'ingress.service schema-accepts-server-drops',
      'ingress.service schema-accepts-server-drops',
    ]);
    expect(found[0]!.detail).toContain('apps accepts "   "');
  });

  test('a schema keyword this check cannot evaluate fails closed, as does a $ref it cannot resolve', () => {
    const s = fixture();
    s.properties.minHolaVersion!.format = 'semver';
    expect(rules(s)).toEqual(['minHolaVersion unsupported-schema']);
    const r = fixture();
    r.properties.multiInstance = { $ref: '#/definitions/nope' };
    expect(rules(r)).toEqual(['multiInstance missing-in-schema']);
    const ok = fixture() as Schema & { definitions?: unknown };
    ok.definitions = { flag: { type: 'boolean' } };
    ok.properties.multiInstance = { $ref: '#/definitions/flag' };
    expect(rules(ok)).toEqual([]);
    expect(rules([])).toEqual(['(root) unsupported-schema']);
  });
});

describe('server-side drift is a mismatch', () => {
  const deps = {
    coerce: coerceManifestPlatformFields,
    floorPattern: HOLA_VERSION_PATTERN,
    compat: checkPlatformCompat,
  };

  test('a coercer that stops honouring a literal true', () => {
    const contract = buildContract({
      ...deps,
      coerce: (m) => ({ ...coerceManifestPlatformFields(m), multiInstance: undefined }),
    });
    expect(rules(JSON.parse(FIXTURE_TEXT), contract)).toEqual(['multiInstance schema-accepts-server-drops']);
  });

  test('a coercer that reads a string "true" as true', () => {
    const contract = buildContract({
      ...deps,
      coerce: (m) => {
        const out = coerceManifestPlatformFields(m);
        const ingress = m.ingress as { largeUploads?: unknown } | undefined;
        return ingress?.largeUploads === 'true' ? { ...out, largeUploads: true } : out;
      },
    });
    expect(rules(JSON.parse(FIXTURE_TEXT), contract)).toEqual(['ingress.largeUploads schema-rejects-server-honours']);
  });

  test('a server version pattern that drifts from the apps one', () => {
    const strict = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
    const contract = buildContract({
      ...deps,
      floorPattern: strict,
      compat: (running, floor) => ({
        ok: floor === undefined || floor === '' || (strict.test(floor) && checkPlatformCompat(running, floor).ok),
      }),
    });
    const found = rules(JSON.parse(FIXTURE_TEXT), contract);
    expect(found).toContain('minHolaVersion pattern-mismatch');
    expect(found).toContain('minHolaVersion schema-accepts-server-drops'); // "v0.12.0" is now refused
  });

  test('a coercer that stops trimming ingress.service', () => {
    const contract = buildContract({
      ...deps,
      coerce: (m) => {
        const svc = (m.ingress as { service?: unknown } | undefined)?.service;
        return { ...coerceManifestPlatformFields(m), ingressService: typeof svc === 'string' && svc ? svc : undefined };
      },
    });
    expect(rules(JSON.parse(FIXTURE_TEXT), contract)).toContain('ingress.service schema-rejects-server-honours');
  });
});

describe('manifest-agreement CLI (hermetic)', () => {
  function io(
    responses: Record<string, { status: number; body: string }> = {},
  ): Io & { lines: string[]; errors: string[]; fetched: string[] } {
    const state = { lines: [] as string[], errors: [] as string[], fetched: [] as string[] };
    return {
      ...state,
      fetch: async (url) => {
        state.fetched.push(url);
        const r = responses[url];
        if (!r) throw new Error(`getaddrinfo ENOTFOUND ${url}`);
        return { status: r.status, text: async () => r.body };
      },
      readFile: (p) => readFileSync(p, 'utf8'),
      out: (l) => state.lines.push(l),
      err: (l) => state.errors.push(l),
    };
  }

  test('defaults to try-hola/apps main over https; --apps-ref pins another ref', async () => {
    expect(appsSchemaUrl('main')).toBe(
      'https://raw.githubusercontent.com/try-hola/apps/main/schemas/manifest.schema.json',
    );
    const run = io({ [appsSchemaUrl('main')]: { status: 200, body: FIXTURE_TEXT } });
    expect(await main([], run)).toBe(0);
    expect(run.fetched).toEqual([appsSchemaUrl('main')]);
    expect(run.lines.at(-1)).toContain('manifest agreement: OK');

    const pinned = io({ [appsSchemaUrl(APPS_FIXTURE_REF)]: { status: 200, body: FIXTURE_TEXT } });
    expect(await main(['--apps-ref', APPS_FIXTURE_REF], pinned)).toBe(0);
  });

  test('a local schema needs no network; a mismatch exits 1 and names each one', async () => {
    const run = io();
    expect(await main(['--schema', FIXTURE_PATH], run)).toBe(0);
    expect(run.fetched).toEqual([]);

    const s = fixture();
    s.properties.multiInstance = { type: 'string' };
    const drift = io({ 'https://example.test/s.json': { status: 200, body: JSON.stringify(s) } });
    expect(await main(['--schema', 'https://example.test/s.json'], drift)).toBe(1);
    expect(drift.lines[0]).toStartWith('MISMATCH multiInstance [type-mismatch]');
    expect(drift.lines.at(-1)).toContain('docs/MANIFEST_AGREEMENT.md');
  });

  test('exit 2 (never 0) when the schema cannot be read', async () => {
    for (const [responses, why] of [
      [{}, 'ENOTFOUND'],
      [{ [appsSchemaUrl('main')]: { status: 404, body: '404: Not Found' } }, 'HTTP 404'],
      [{ [appsSchemaUrl('main')]: { status: 200, body: '<html>' } }, 'JSON'],
      [{ [appsSchemaUrl('main')]: { status: 200, body: '[]' } }, 'not a JSON Schema object'],
    ] as const) {
      const run = io(responses);
      expect(await main([], run)).toBe(2);
      expect(run.errors.join('\n')).toContain(why);
    }
    expect(await main(['--schema', 'http://example.test/s.json'], io())).toBe(2);
    expect(await main(['--schema', join(import.meta.dir, 'missing.json')], io())).toBe(2);
  });

  test('usage errors and unsafe refs exit 2 without fetching', async () => {
    for (const argv of [
      ['--apps-ref'],
      ['--bogus'],
      ['--apps-ref', '../../etc'],
      ['--apps-ref', 'main?x=1'],
      ['--apps-ref', '-x'],
    ]) {
      const run = io();
      expect(await main(argv, run)).toBe(2);
      expect(run.fetched).toEqual([]);
    }
  });
});

// ---- spec 002, slice 02: the `mcp` block and the contract-ref enums ----

type Mutable = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- a perturbed copy of a JSON schema
const mutable = (): Mutable => JSON.parse(FIXTURE_TEXT) as Mutable;
const mcpRules = (s: unknown): string[] => [
  ...new Set([...checkManifestAgreement(s), ...checkContractRefAgreement(s)].map((f) => `${f.path} ${f.rule}`)),
];

describe('the mcp block agrees with the apps schema (fixture)', () => {
  test('the fixture carries the mcp property and the contract-ref enums agree', () => {
    expect(MANIFEST_FIELD_CONTRACT.map((c) => c.path)).toContain('mcp');
    expect(checkContractRefAgreement(JSON.parse(FIXTURE_TEXT))).toEqual([]);
    expect(mcpRules(mutable())).toEqual([]);
  });

  // Each case perturbs ONE thing in the apps schema and expects the check to say so: a
  // check that cannot fail is not a check.
  const perturbations: Array<[string, (s: Mutable) => void, string]> = [
    ['the mcp property is missing', (s) => delete s.properties.mcp, 'mcp missing-in-schema'],
    ['maxItems raised past the server cap', (s) => (s.properties.mcp.maxItems = 9), 'mcp schema-accepts-server-drops'],
    ['an empty block allowed', (s) => (s.properties.mcp.minItems = 0), 'mcp schema-accepts-server-drops'],
    [
      'a loosened path pattern',
      (s) => (s.$defs.mcpEndpoint.properties.path.pattern = '^/.*$'),
      'mcp.items.properties.path pattern-mismatch',
    ],
    [
      'a loosened service pattern',
      (s) => (s.$defs.mcpEndpoint.properties.service.pattern = '^.*$'),
      'mcp.items.properties.service pattern-mismatch',
    ],
    [
      'additionalProperties opened',
      (s) => delete s.$defs.mcpEndpoint.additionalProperties,
      'mcp schema-accepts-server-drops',
    ],
    [
      'a url property added',
      (s) => (s.$defs.mcpEndpoint.properties.url = { type: 'string' }),
      'mcp schema-accepts-server-drops',
    ],
    [
      'the port ceiling raised',
      (s) => (s.$defs.mcpEndpoint.properties.port.maximum = 70000),
      'mcp schema-accepts-server-drops',
    ],
    [
      'another transport required',
      (s) => (s.$defs.mcpEndpoint.properties.transport = { const: 'sse' }),
      'mcp schema-rejects-server-honours',
    ],
    ['required narrowed to id', (s) => (s.$defs.mcpEndpoint.required = ['id']), 'mcp schema-accepts-server-drops'],
    [
      'params allowed to grow',
      (s) => (s.$defs.mcpEndpoint.properties.params.maxProperties = 3),
      'mcp schema-accepts-server-drops',
    ],
    [
      'the path length cap raised',
      (s) => (s.$defs.mcpEndpoint.properties.path.maxLength = 300),
      'mcp schema-accepts-server-drops',
    ],
    [
      'a loosened bearer secretEnv pattern',
      (s) => (s.$defs.mcpEndpoint.properties.auth.oneOf[1].properties.secretEnv.pattern = '^.*$'),
      'mcp.items.properties.auth.oneOf.1.properties.secretEnv pattern-mismatch',
    ],
    [
      'a loosened param env pattern',
      (s) =>
        (s.$defs.mcpEndpoint.properties.params.patternProperties['^[a-z][a-z0-9]{0,15}$'].properties.env.pattern =
          '^.*$'),
      'mcp.items.properties.params.patternProperties.^[a-z][a-z0-9]{0,15}$.properties.env pattern-mismatch',
    ],
    [
      'a renamed placeholder-name grammar',
      (s) => {
        const pp = s.$defs.mcpEndpoint.properties.params.patternProperties;
        pp['^[a-z_][a-z0-9_]{0,15}$'] = pp['^[a-z][a-z0-9]{0,15}$'];
        delete pp['^[a-z][a-z0-9]{0,15}$'];
      },
      'mcp.items.properties.params.patternProperties.^[a-z][a-z0-9]{0,15}$.properties.env missing-in-schema',
    ],
    [
      'mcp@1 listed as app-provided',
      (s) => s.$defs.appProvidedContractRef.enum.push('mcp@1'),
      '$defs.appProvidedContractRef schema-accepts-server-drops',
    ],
    [
      'mcp@1 missing from the acceptable refs',
      (s) =>
        (s.$defs.acceptableContractRef.enum = s.$defs.acceptableContractRef.enum.filter((x: string) => x !== 'mcp@1')),
      '$defs.acceptableContractRef schema-rejects-server-honours',
    ],
    [
      'mcp@1 missing from the contract refs',
      (s) => (s.$defs.contractRef.enum = s.$defs.contractRef.enum.filter((x: string) => x !== 'mcp@1')),
      '$defs.contractRef schema-rejects-server-honours',
    ],
  ];
  for (const [name, perturb, expected] of perturbations) {
    test(`drift: ${name}`, () => {
      const s = mutable();
      perturb(s);
      expect(mcpRules(s)).toContain(expected);
    });
  }

  test('a schema keyword the evaluator cannot judge, or a $ref it cannot resolve, fails closed inside mcp', () => {
    const keyword = mutable();
    keyword.$defs.mcpEndpoint.properties.path.if = {};
    expect(mcpRules(keyword)).toEqual(['mcp unsupported-schema']);
    const ref = mutable();
    ref.properties.mcp.items = { $ref: '#/$defs/nope' };
    expect(mcpRules(ref)).toEqual(['mcp unsupported-schema']);
  });

  test('the apps-side rules the schema cannot express are judged by the same probes', () => {
    const rule = (id: string) => appsValidatorRules.find((r) => r.id === id)!;
    const env = [
      { key: 'APP_MCP_TOKEN', value: '', isSecret: true },
      { key: 'APP_BANK', value: 'default', isSecret: false },
    ];
    const ep = {
      id: 'a',
      transport: 'streamable-http',
      service: 'api',
      port: 1,
      path: '/m/{bank}/',
      params: { bank: { env: 'APP_BANK' } },
      auth: { mode: 'bearer', secretEnv: 'APP_MCP_TOKEN' },
    };
    const ok = (mcp: unknown) =>
      appsValidatorRules.filter((r) => r.scope === 'block').every((r) => r.holds({ mcp, defaultEnv: env }));
    expect(ok([ep])).toBe(true);
    expect(ok([ep, { ...ep }])).toBe(false); // unique id
    expect(ok([{ ...ep, auth: { mode: 'bearer', secretEnv: 'APP_BANK' } }])).toBe(false); // secret env must be secret
    expect(ok([{ ...ep, params: { bank: { env: 'APP_MCP_TOKEN' } } }])).toBe(false); // param env must not be secret
    expect(ok([{ ...ep, path: '/m/' }])).toBe(false); // placeholders match params
    expect(rule('unique-id')).toBeDefined();
  });
});

describe('the evaluator keywords the mcp block relies on', () => {
  const accepts = (node: unknown, value: unknown, root?: unknown): boolean =>
    schemaAccepts(node as never, value, root as never);
  test('items, minItems, maxItems', () => {
    const node = { type: 'array', minItems: 1, maxItems: 2, items: { type: 'integer', minimum: 1, maximum: 5 } };
    expect(accepts(node, [1, 5])).toBe(true);
    expect(accepts(node, [])).toBe(false);
    expect(accepts(node, [1, 2, 3])).toBe(false);
    expect(accepts(node, [0])).toBe(false);
    expect(accepts(node, [1.5])).toBe(false);
  });
  test('properties, required, additionalProperties false', () => {
    const node = {
      type: 'object',
      required: ['a'],
      additionalProperties: false,
      properties: { a: { type: 'string' } },
    };
    expect(accepts(node, { a: 'x' })).toBe(true);
    expect(accepts(node, {})).toBe(false);
    expect(accepts(node, { a: 'x', b: 1 })).toBe(false);
    expect(accepts(node, { a: 1 })).toBe(false);
  });
  test('patternProperties and maxProperties', () => {
    const node = {
      type: 'object',
      maxProperties: 1,
      additionalProperties: false,
      patternProperties: { '^[a-z]+$': { type: 'string' } },
    };
    expect(accepts(node, { ab: 'x' })).toBe(true);
    expect(accepts(node, { AB: 'x' })).toBe(false);
    expect(accepts(node, { a: 'x', b: 'y' })).toBe(false);
  });
  test('oneOf accepts exactly one branch', () => {
    const node = { oneOf: [{ const: 'a' }, { type: 'string', pattern: '^[ab]$' }] };
    expect(accepts(node, 'b')).toBe(true);
    expect(accepts(node, 'a')).toBe(false); // both branches match
    expect(accepts(node, 'c')).toBe(false);
  });
  test('uniqueItems rejects a repeated item', () => {
    const node = { type: 'array', uniqueItems: true, items: { type: 'string' } };
    expect(accepts(node, ['a', 'b'])).toBe(true);
    expect(accepts(node, [])).toBe(true);
    expect(accepts(node, ['a', 'a'])).toBe(false);
    expect(accepts({ type: 'array', uniqueItems: false }, ['a', 'a'])).toBe(true);
  });
  test('$ref resolves within the document and an unknown one is not accepted', () => {
    const root = { $defs: { n: { type: 'integer' } } };
    expect(accepts({ $ref: '#/$defs/n' }, 3, root)).toBe(true);
    expect(accepts({ $ref: '#/$defs/n' }, 'x', root)).toBe(false);
  });
});

// ---- hola#703: the `profiles` block ----

describe('the profiles block agrees with the apps schema (fixture)', () => {
  const profileRules = (s: unknown): string[] => [
    ...new Set(
      checkManifestAgreement(s)
        .filter((f) => f.path.startsWith('profiles'))
        .map((f) => `${f.path} ${f.rule}`),
    ),
  ];

  test('the contract covers profiles and the fixture agrees', () => {
    expect(MANIFEST_FIELD_CONTRACT.map((c) => c.path)).toContain('profiles');
    expect(profileRules(mutable())).toEqual([]);
  });

  // Each case perturbs ONE thing in the apps schema and expects the check to say so.
  const perturbations: Array<[string, (s: Mutable) => void, string[]]> = [
    ['the profiles property is missing', (s) => delete s.properties.profiles, ['profiles missing-in-schema']],
    [
      'profiles re-typed as an object',
      (s) => (s.properties.profiles = { type: 'object' }),
      [
        'profiles type-mismatch',
        'profiles.items.properties.key missing-in-schema',
        'profiles schema-accepts-server-drops',
        'profiles schema-rejects-server-honours',
      ],
    ],
    [
      'a loosened key pattern',
      (s) => (s.properties.profiles.items.properties.key.pattern = '^[a-zA-Z0-9_.-]+$'),
      ['profiles.items.properties.key pattern-mismatch', 'profiles schema-accepts-server-drops'],
    ],
    [
      'the key pattern removed',
      (s) => delete s.properties.profiles.items.properties.key.pattern,
      ['profiles.items.properties.key pattern-mismatch', 'profiles schema-accepts-server-drops'],
    ],
    [
      'key no longer required',
      (s) => (s.properties.profiles.items.required = []),
      ['profiles schema-accepts-server-drops'],
    ],
    [
      'unknown entry fields allowed',
      (s) => delete s.properties.profiles.items.additionalProperties,
      ['profiles schema-accepts-server-drops'],
    ],
    [
      'a blank label allowed',
      (s) => delete s.properties.profiles.items.properties.label.pattern,
      ['profiles schema-accepts-server-drops'],
    ],
    [
      'default widened to a string',
      (s) => (s.properties.profiles.items.properties.default = { type: ['boolean', 'string'] }),
      ['profiles schema-accepts-server-drops'],
    ],
    ['an empty list allowed', (s) => delete s.properties.profiles.minItems, ['profiles schema-accepts-server-drops']],
  ];
  for (const [name, perturb, expected] of perturbations) {
    test(name, () => {
      const s = mutable();
      perturb(s);
      expect(profileRules(s)).toEqual(expected);
    });
  }

  test('a coercer that keeps an entry whose label the schema rejects is server-side drift', () => {
    const contract = MANIFEST_FIELD_CONTRACT.map((c) =>
      c.path === 'profiles'
        ? {
            ...c,
            effective: (v: unknown) =>
              Array.isArray(v) && v.length === 1 && v[0]?.label === '' ? [{ key: 'a', label: 'a' }] : c.effective(v),
          }
        : c,
    );
    expect(checkManifestAgreement(mutable(), contract).map((f) => `${f.path} ${f.rule}`)).toEqual([
      'profiles schema-rejects-server-honours',
    ]);
  });
});

// ---- hola#705 and hola#704: `backupExclude` and `auth.oidc.roleClaim.shape` ----

describe('backupExclude and auth.oidc.roleClaim.shape agree with the apps schema (fixture)', () => {
  const fieldRules = (s: unknown, prefix: string): string[] => [
    ...new Set(
      checkManifestAgreement(s)
        .filter((f) => f.path.startsWith(prefix))
        .map((f) => `${f.path} ${f.rule}`),
    ),
  ];
  const roleClaim = (s: Mutable): Mutable => s.properties.auth.properties.oidc.properties.roleClaim;

  test('the contract covers both fields and the fixture agrees', () => {
    const paths = MANIFEST_FIELD_CONTRACT.map((c) => c.path);
    expect(paths).toContain('backupExclude');
    expect(paths).toContain('auth.oidc.roleClaim.shape');
    expect(fieldRules(mutable(), 'backupExclude')).toEqual([]);
    expect(fieldRules(mutable(), 'auth.oidc.roleClaim.shape')).toEqual([]);
  });

  // Each case perturbs ONE thing in the apps schema and expects the check to say so.
  const perturbations: Array<[string, string, (s: Mutable) => void, string[]]> = [
    [
      'the backupExclude property is missing',
      'backupExclude',
      (s) => delete s.properties.backupExclude,
      ['backupExclude missing-in-schema'],
    ],
    [
      'a loosened entry pattern',
      'backupExclude',
      (s) => (s.properties.backupExclude.items.pattern = '^[A-Za-z0-9._@+/-]+$'),
      ['backupExclude.items pattern-mismatch', 'backupExclude schema-accepts-server-drops'],
    ],
    [
      'the entry pattern removed',
      'backupExclude',
      (s) => delete s.properties.backupExclude.items.pattern,
      ['backupExclude.items pattern-mismatch', 'backupExclude schema-accepts-server-drops'],
    ],
    [
      'a raised entry length cap',
      'backupExclude',
      (s) => (s.properties.backupExclude.items.maxLength = 512),
      ['backupExclude schema-accepts-server-drops'],
    ],
    [
      'the roleClaim shape property is missing',
      'auth.oidc.roleClaim.shape',
      (s) => delete roleClaim(s).properties.shape,
      ['auth.oidc.roleClaim.shape missing-in-schema'],
    ],
    [
      'a shape the server does not know',
      'auth.oidc.roleClaim.shape',
      (s) => roleClaim(s).properties.shape.enum.push('list'),
      ['auth.oidc.roleClaim.shape schema-accepts-server-drops'],
    ],
    [
      'the shape enum removed',
      'auth.oidc.roleClaim.shape',
      (s) => delete roleClaim(s).properties.shape.enum,
      ['auth.oidc.roleClaim.shape schema-accepts-server-drops'],
    ],
  ];
  for (const [name, prefix, perturb, expected] of perturbations) {
    test(name, () => {
      const s = mutable();
      perturb(s);
      expect(fieldRules(s, prefix)).toEqual(expected);
    });
  }

  test('a coercer that honours an unknown shape is server-side drift', () => {
    const contract = MANIFEST_FIELD_CONTRACT.map((c) =>
      c.path === 'auth.oidc.roleClaim.shape'
        ? { ...c, effective: (v: unknown) => (v === 'list' ? 'list' : c.effective(v)) }
        : c,
    );
    expect(checkManifestAgreement(mutable(), contract).map((f) => `${f.path} ${f.rule}`)).toEqual([
      'auth.oidc.roleClaim.shape schema-rejects-server-honours',
    ]);
  });

  test('a coercer that keeps an absolute exclusion is server-side drift', () => {
    const contract = MANIFEST_FIELD_CONTRACT.map((c) =>
      c.path === 'backupExclude'
        ? {
            ...c,
            effective: (v: unknown) => (Array.isArray(v) && v[0] === '/abs' ? ['/abs'] : c.effective(v)),
          }
        : c,
    );
    expect(checkManifestAgreement(mutable(), contract).map((f) => `${f.path} ${f.rule}`)).toEqual([
      'backupExclude schema-rejects-server-honours',
    ]);
  });
});
