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
import { buildContract, checkManifestAgreement, MANIFEST_FIELD_CONTRACT, schemaAccepts } from '../../services/core/manifest-contract';
import { coerceManifestPlatformFields } from '../../services/core/manifest-platform-fields';

/** try-hola/apps commit the fixture was copied from. */
const APPS_FIXTURE_REF = '077328028330da40e1b22a877d0ce3940879a944';
const FIXTURE_PATH = join(import.meta.dir, '../fixtures/apps-manifest.schema.json');
const FIXTURE_TEXT = readFileSync(FIXTURE_PATH, 'utf8');

type Schema = { properties: Record<string, Record<string, unknown> & { properties?: Record<string, Record<string, unknown>> }> };
const fixture = (): Schema => JSON.parse(FIXTURE_TEXT) as Schema;
const rules = (schema: unknown, contract = MANIFEST_FIELD_CONTRACT): string[] => checkManifestAgreement(schema, contract).map((f) => `${f.path} ${f.rule}`);

describe('manifest field agreement with try-hola/apps (fixture)', () => {
  test('the fixture schema agrees with the server', () => {
    expect(APPS_FIXTURE_REF).toMatch(/^[0-9a-f]{40}$/);
    expect(checkManifestAgreement(JSON.parse(FIXTURE_TEXT))).toEqual([]);
  });

  test('covers at least minHolaVersion, multiInstance, ingress.largeUploads and ingress.service', () => {
    const paths = MANIFEST_FIELD_CONTRACT.map((c) => c.path);
    for (const p of ['minHolaVersion', 'multiInstance', 'ingress.largeUploads', 'ingress.service']) expect(paths).toContain(p);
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
    expect(found.map((f) => `${f.path} ${f.rule}`)).toEqual(['ingress.service schema-accepts-server-drops', 'ingress.service schema-accepts-server-drops']);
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
  const deps = { coerce: coerceManifestPlatformFields, floorPattern: HOLA_VERSION_PATTERN, compat: checkPlatformCompat };

  test('a coercer that stops honouring a literal true', () => {
    const contract = buildContract({ ...deps, coerce: (m) => ({ ...coerceManifestPlatformFields(m), multiInstance: undefined }) });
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
    const contract = buildContract({ ...deps, floorPattern: strict, compat: (running, floor) => ({ ok: floor === undefined || floor === '' || (strict.test(floor) && checkPlatformCompat(running, floor).ok) }) });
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
  function io(responses: Record<string, { status: number; body: string }> = {}): Io & { lines: string[]; errors: string[]; fetched: string[] } {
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
    expect(appsSchemaUrl('main')).toBe('https://raw.githubusercontent.com/try-hola/apps/main/schemas/manifest.schema.json');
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
    for (const argv of [['--apps-ref'], ['--bogus'], ['--apps-ref', '../../etc'], ['--apps-ref', 'main?x=1'], ['--apps-ref', '-x']]) {
      const run = io();
      expect(await main(argv, run)).toBe(2);
      expect(run.fetched).toEqual([]);
    }
  });
});
