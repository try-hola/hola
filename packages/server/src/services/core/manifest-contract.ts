/**
 * Cross-repo agreement of bundle-manifest fields between this server and
 * try-hola/apps' `schemas/manifest.schema.json` (hola#642).
 *
 * Both sides define what a manifest field means: apps validates bundles against its
 * JSON Schema in CI, and the server coerces what it reads (`coerceManifestPlatformFields`,
 * `isValidHolaVersion`). Every server coercer fails open: a value it cannot read is
 * dropped, not rejected. So if the two drift, a field the apps CI accepts is silently
 * lost on the host (or the reverse), and nothing notices. This module states, per
 * field, what the server reads, and checks it against the apps schema two ways:
 *
 *  1. Keywords: the field exists at the same path with the same JSON type, and a
 *     pattern-validated string carries exactly the server's pattern.
 *  2. Behaviour: a set of probe values is run through BOTH the schema rule and the
 *     server's real coercer. Every value the schema accepts must be honoured by the
 *     server with the meaning it has in the schema; every value the schema rejects must
 *     be ignored (read as if absent) or refused (a floor the server will not enforce
 *     against) — never honoured.
 *
 * Probes are canonical values: the server trims surrounding whitespace on strings,
 * which the schema does not model, and padded values are deliberately not probed.
 *
 * Adding a manifest field the server reads (both repos):
 *  - apps: declare it in `schemas/manifest.schema.json` (and any cross-check in
 *    `bin/validate-manifest.mjs`);
 *  - hola: read it in a coercer (scalar fields: `manifest-platform-fields.ts`), then add
 *    an entry to `buildContract` below with probes covering its valid and invalid
 *    values, and refresh `packages/server/src/__tests__/fixtures/apps-manifest.schema.json`
 *    from the apps commit that declares it;
 *  - run `bun run --cwd packages/server manifest-agreement --schema <apps>/schemas/manifest.schema.json`.
 * Full procedure: docs/MANIFEST_AGREEMENT.md.
 *
 * Pure: no network, no filesystem.
 */
import { checkPlatformCompat, HOLA_VERSION_PATTERN } from '@hola/shared';
import type { AppEnvVar } from '@hola/shared';
import {
  BACKUP_EXCLUDE_MAX_PATHS,
  BACKUP_EXCLUDE_PATH_MAX_LENGTH,
  BACKUP_EXCLUDE_PATH_PATTERN,
  MCP_CONTRACT_REF,
  MCP_ENV_KEY_PATTERN,
  MCP_ID_PATTERN,
  MCP_PARAM_NAME_PATTERN,
  MCP_PATH_PATTERN,
  MCP_SERVICE_PATTERN,
  CONTRACTS,
  formatContractRef,
  mcpPathPlaceholders,
} from '@hola/shared/contracts';

import { coerceManifestAuth } from './manifest-auth';
import { coerceManifestBackupExclude } from './manifest-backup';
import { coerceManifestMcp } from './manifest-mcp';
import { coerceManifestProfiles, ManifestProfilesError, PROFILE_KEY_RE } from './manifest-profiles';
import { coerceManifestPlatformFields } from './manifest-platform-fields';
import type { ManifestPlatformFields } from './manifest-platform-fields';

export type JsonType = 'string' | 'boolean' | 'integer' | 'number' | 'object' | 'array' | 'null';

export interface FieldContract {
  /** Dotted path in manifest.json, e.g. `ingress.largeUploads`. */
  path: string;
  /** The JSON type the server reads at that path. */
  type: JsonType;
  /** A pattern-validated string: the exact regex the server applies. The schema's `pattern` must be its source. */
  pattern?: RegExp;
  /** Field-specific probe values, run through both sides in addition to one value of every JSON type. */
  probes: unknown[];
  /** What the server ends up with for `value` at this path (through the real coercer). `null` = as if absent. */
  effective(value: unknown): unknown;
  /** For a schema-valid value: the effective value a correct reading yields. */
  canonical(value: unknown): unknown;
  /** An effective value the server keeps but refuses to act on (e.g. an unreadable floor). */
  refused?(effective: unknown): boolean;
  /** An effective value the server treats as if the field were absent. Default: equal to the absent reading. */
  ignored?(effective: unknown): boolean;
  /**
   * Rules the apps VALIDATOR (`bin/validate-manifest.mjs`) enforces beyond what JSON Schema can express
   * (see {@link appsValidatorRules}). A probe counts as accepted by apps only if the schema AND these
   * hold, so a block the validator rejects is judged as rejected.
   */
  appsRules?(value: unknown): boolean;
  /**
   * Nested server patterns the apps schema must carry verbatim: `at` walks the field's schema node
   * (`items.properties.id`, an array index for `oneOf`); a missing node is a finding too.
   */
  patterns?: Array<{ at: string; pattern: RegExp }>;
}

export interface AgreementFinding {
  path: string;
  rule:
    | 'missing-in-schema'
    | 'type-mismatch'
    | 'pattern-mismatch'
    | 'unsupported-schema'
    | 'schema-accepts-server-drops'
    | 'schema-rejects-server-honours';
  detail: string;
}

export interface ContractDeps {
  coerce: (manifest: Record<string, unknown>) => ManifestPlatformFields;
  floorPattern: RegExp;
  /** The enforcement every install/upgrade path runs (`checkPlatformCompat`). */
  compat: (running: string, floor: string | undefined) => { ok: boolean };
}

/** No real host is older than this, nor newer than the other: they bracket every floor. */
const OLDEST_HOST = '0.0.0';
const NEWEST_HOST = '999999.0.0';

/** Nest `value` at a dotted path; `ingress` gets the schema's required siblings so only the probed key varies. */
function manifestWith(path: string, value: unknown): Record<string, unknown> {
  const [head, ...rest] = path.split('.');
  if (rest.length === 0) return { [head!]: value };
  const base = head === 'ingress' ? { service: 'web', port: 8080 } : {};
  return { [head!]: { ...base, ...manifestWith(rest.join('.'), value) } };
}

const FLOOR_PROBES = [
  '0.12.0',
  'v0.12.0',
  '1.2.3-rc.1',
  '0.11.0-rc.18',
  '10.20.30-alpha.beta-1',
  '1.2',
  '1.2.3.4',
  'latest',
  '',
  '1.2.3-',
  '>=1.2.3',
  '1.2.3+build.1',
  'V1.2.3',
  '^1.2.3',
];
const SERVICE_PROBES = ['web', 'app-server', 'db_1', 'x', '', '   ', '\t'];

export function buildContract(deps: ContractDeps): FieldContract[] {
  const literalTrue = (path: string, read: (m: ManifestPlatformFields) => true | undefined): FieldContract => ({
    path,
    type: 'boolean',
    probes: ['true', 'false', 'yes'],
    effective: (v) => read(deps.coerce(manifestWith(path, v))) === true,
    canonical: (v) => v,
  });
  return [
    {
      path: 'minHolaVersion',
      type: 'string',
      pattern: deps.floorPattern,
      probes: FLOOR_PROBES,
      effective: (v) => deps.coerce(manifestWith('minHolaVersion', v)).minHolaVersion ?? null,
      canonical: (v) => v,
      // Kept verbatim; enforcement refuses a floor it cannot read even on the newest
      // host, and a floor even the oldest host satisfies constrains nothing.
      refused: (e) => e !== null && !deps.compat(NEWEST_HOST, String(e)).ok,
      ignored: (e) => e === null || deps.compat(OLDEST_HOST, String(e)).ok,
    },
    literalTrue('multiInstance', (m) => m.multiInstance),
    {
      path: 'ingress.service',
      type: 'string',
      probes: SERVICE_PROBES,
      effective: (v) => deps.coerce(manifestWith('ingress.service', v)).ingressService ?? null,
      canonical: (v) => (typeof v === 'string' ? v.trim() : v),
    },
    literalTrue('ingress.largeUploads', (m) => m.largeUploads),
    mcpFieldContract(),
    profilesFieldContract(),
    backupExcludeFieldContract(),
    roleClaimShapeFieldContract(),
  ];
}

// --- `backupExclude` (hola#705) -------------------------------------------------------

/**
 * `backupExclude` (`coerceManifestBackupExclude`): literal data-root-relative paths, each matching
 * `BACKUP_EXCLUDE_PATH_PATTERN` (carried verbatim by the apps schema at `items`) and at most
 * `BACKUP_EXCLUDE_PATH_MAX_LENGTH` characters. An empty list excludes nothing, which is the absent reading.
 *
 * Not probed, because the server reads entry by entry where the schema judges the whole list: a
 * duplicate entry, a 33rd entry, and a list mixing valid and invalid entries. The schema rejects such a
 * list (`uniqueItems`, `maxItems`, `items`), so apps never publishes one; the server keeps the valid,
 * first-seen, first 32 entries and drops the rest with a warning. Both directions fail safe: a dropped
 * entry is captured as if it were never listed. See docs/MANIFEST_AGREEMENT.md.
 */
function backupExcludeFieldContract(): FieldContract {
  const longest = `${'a'.repeat(127)}/${'b'.repeat(BACKUP_EXCLUDE_PATH_MAX_LENGTH - 128)}`;
  const invalid: unknown[] = [
    '',
    '/abs',
    '/',
    '.',
    '..',
    './x',
    '../x',
    'a/.',
    'a/..',
    'a/../b',
    'a//b',
    'a/',
    '.hola',
    '.hola/x',
    '.HOLA',
    '.Hola/markers',
    'cache/*',
    'cache/?',
    '[ab]',
    'a b',
    'a\tb',
    'a\nb',
    'a\\b',
    'a:b',
    '~/x',
    'é',
    `${longest}c`,
    5,
    null,
    true,
    [],
    {},
  ];
  const probes: unknown[] = [
    ['cache'],
    ['cache/thumbs', 'models'],
    ['.cache', 'a.b/c_d@e+f-g'],
    ['.holax', 'x/.hola'],
    ['...', 'a/...'],
    [longest],
    Array.from({ length: BACKUP_EXCLUDE_MAX_PATHS }, (_, i) => `p${i}`),
    [],
    'cache',
    { path: 'cache' },
    ...invalid.map((entry) => [entry]),
  ];
  return {
    path: 'backupExclude',
    type: 'array',
    probes,
    effective: (v) => coerceManifestBackupExclude(v) ?? null,
    canonical: (v) => (Array.isArray(v) && v.length === 0 ? null : v),
    patterns: [{ at: 'items', pattern: BACKUP_EXCLUDE_PATH_PATTERN }],
  };
}

// --- `auth.oidc.roleClaim.shape` (hola#704) ---------------------------------------------

/** What the server keeps when an unknown `shape` drops the whole `roleClaim`: no admin mapping at all. */
type DroppedRoleClaim = { refused: 'roleClaim dropped' };
const isDroppedRoleClaim = (v: unknown): v is DroppedRoleClaim => typeof v === 'object' && v !== null && 'refused' in v;

/**
 * `auth.oidc.roleClaim.shape` (`coerceManifestAuth`): `"string"` or `"array"`; absent means `"string"`.
 * Any other value drops the whole `roleClaim`, so no mapping is created: that is a refusal, never an
 * honoured reading. Probed inside a fixed native-oidc block so only `shape` varies.
 *
 * Not probed: the apps validator's floor for `"array"` (a `minHolaVersion` at or above the first Hola
 * release that honours it). It needs `minHolaVersion`, a manifest-level rule like the `mcp` block's
 * `requires-accepts-and-floor`.
 */
function roleClaimShapeFieldContract(): FieldContract {
  const read = (shape: unknown): unknown => {
    const roleClaim: Record<string, unknown> = { claim: 'groups' };
    if (shape !== undefined) roleClaim.shape = shape;
    const auth = coerceManifestAuth({
      mode: 'native-oidc',
      oidc: {
        redirectPath: '/oauth/callback',
        scopes: ['openid'],
        env: { issuer: 'OIDC_ISSUER', clientId: 'OIDC_CLIENT_ID', clientSecret: 'OIDC_CLIENT_SECRET' },
        roleClaim,
      },
    });
    // The fixed block must coerce, or every probe would read as dropped for the wrong reason.
    if (!auth?.oidc) throw new Error('the roleClaim probe block no longer coerces as native-oidc');
    const kept = auth.oidc.roleClaim;
    if (!kept) return { refused: 'roleClaim dropped' } satisfies DroppedRoleClaim;
    return kept.shape ?? null;
  };
  return {
    path: 'auth.oidc.roleClaim.shape',
    type: 'string',
    probes: ['string', 'array', 'String', 'ARRAY', 'list', 'strings', ' array', '', ['string'], ['array']],
    effective: read,
    canonical: (v) => v,
    refused: isDroppedRoleClaim,
  };
}

// --- the `profiles` block (hola#162; agreement hola#703) ------------------------------

/** What the server keeps when it refuses a whole `profiles` block (`ManifestProfilesError`). */
type RefusedProfiles = { refused: string };
const isRefusedProfiles = (v: unknown): v is RefusedProfiles => typeof v === 'object' && v !== null && 'refused' in v;

/**
 * `profiles` (`coerceManifestProfiles`): an entry is kept only when every field it carries is one the apps
 * schema accepts; the label falls back to the key, and `default` is kept only when `true`.
 *
 * Not probed, because the two sides already handle them the same way outside the schema: a duplicate
 * `key` (the apps validator rejects it, the server keeps the first) and two keys naming the same
 * `HOLA_PROFILE_<KEY>` variable (the server refuses the manifest, hola#702; see
 * docs/MANIFEST_AGREEMENT.md for the apps-side follow-up).
 */
function profilesFieldContract(): FieldContract {
  const blanks = ['', '   ', '\t', 5, null, true, [], {}];
  const probes: unknown[] = [
    [{ key: 'ollama' }],
    [{ key: 'elasticsearch', label: 'Elasticsearch', description: 'Heavier, opt-in', default: true }],
    [{ key: 'metrics', default: false }],
    [{ key: 'gpu-cuda.v2' }, { key: 'Search_2', label: 'Search' }],
    [{ key: 'a' }, { key: 'b', default: true }],
    [{ key: '9lives', label: 'Nine lives', description: 'x' }],
    { key: 'ollama' },
    [],
    [{}],
    [{ label: 'no key' }],
    ['ollama'],
    [null],
    [[{ key: 'ollama' }]],
    ...['', '-bad', '.hidden', '_x', 'has space', 'a/b', 'a:b', 'é', 5, null].map((key) => [{ key }]),
    ...blanks.map((label) => [{ key: 'a', label }]),
    ...blanks.map((description) => [{ key: 'a', description }]),
    ...['true', 'yes', 1, 0, null].map((d) => [{ key: 'a', default: d }]),
    [{ key: 'a', extra: 1 }],
    [{ key: 'a', services: ['worker'] }],
  ];
  return {
    path: 'profiles',
    type: 'array',
    probes,
    effective: (v): unknown => {
      try {
        return coerceManifestProfiles(v) ?? null;
      } catch (e) {
        if (e instanceof ManifestProfilesError) return { refused: e.message } satisfies RefusedProfiles;
        throw e;
      }
    },
    canonical: (v) =>
      Array.isArray(v)
        ? v.map((e: Record<string, unknown>) => ({
            key: e.key,
            label: typeof e.label === 'string' ? e.label.trim() : e.key,
            ...(typeof e.description === 'string' ? { description: e.description.trim() } : {}),
            ...(e.default === true ? { default: true } : {}),
          }))
        : v,
    refused: isRefusedProfiles,
    patterns: [{ at: 'items.properties.key', pattern: PROFILE_KEY_RE }],
  };
}

// --- the plural `mcp` block (spec 002, slice 02; contracts/mcp-manifest-block.md) -----

/** The fixed `defaultEnv` every `mcp` probe runs against, so only the block varies. */
const MCP_PROBE_ENV: AppEnvVar[] = [
  { key: 'APP_MCP_TOKEN', value: '', isSecret: true },
  { key: 'APP_BANK', value: 'default', isSecret: false },
  { key: 'APP_REGION', value: 'eu', isSecret: false },
];

type McpManifestView = {
  mcp?: unknown;
  defaultEnv?: readonly AppEnvVar[];
  accepts?: readonly string[];
  minHolaVersion?: unknown;
};

/**
 * A rule apps' `bin/validate-manifest.mjs` enforces that JSON Schema cannot express. The server enforces the
 * same rule in `coerceManifestMcp` (dropping the entry, with a warning); listing them once here is what keeps
 * the two from drifting, and `docs/MANIFEST_AGREEMENT.md` names the twin in the validator for each.
 */
export interface AppsValidatorRule {
  id: string;
  description: string;
  /** `block` rules judge the `mcp` array alone (over a `defaultEnv`); `manifest` rules need other fields. */
  scope: 'block' | 'manifest';
  holds(manifest: McpManifestView): boolean;
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const entriesOf = (m: McpManifestView): Record<string, unknown>[] => (Array.isArray(m.mcp) ? m.mcp.filter(isRec) : []);
const envEntry = (m: McpManifestView, key: unknown): AppEnvVar | undefined =>
  typeof key === 'string' ? m.defaultEnv?.find((e) => e.key === key) : undefined;

export const appsValidatorRules: readonly AppsValidatorRule[] = [
  {
    id: 'unique-id',
    description: 'every `mcp[].id` is unique within the block',
    scope: 'block',
    holds: (m) => new Set(entriesOf(m).map((e) => e.id)).size === entriesOf(m).length,
  },
  {
    id: 'secret-env-is-secret',
    description: '`auth.secretEnv` names a `defaultEnv` entry with `isSecret: true`',
    scope: 'block',
    holds: (m) =>
      entriesOf(m).every(
        (e) => !isRec(e.auth) || e.auth.mode !== 'bearer' || envEntry(m, e.auth.secretEnv)?.isSecret === true,
      ),
  },
  {
    id: 'param-env-is-not-secret',
    description: 'each `params.<name>.env` names a `defaultEnv` entry with `isSecret: false`',
    scope: 'block',
    holds: (m) =>
      entriesOf(m).every(
        (e) =>
          !isRec(e.params) ||
          Object.values(e.params).every(
            (p) => isRec(p) && envEntry(m, p.env) !== undefined && envEntry(m, p.env)?.isSecret === false,
          ),
      ),
  },
  {
    id: 'placeholders-match-params',
    description: 'the `{name}` placeholders of `path` are exactly the keys of `params`',
    scope: 'block',
    holds: (m) =>
      entriesOf(m).every((e) => {
        const names = typeof e.path === 'string' ? new Set(mcpPathPlaceholders(e.path)) : new Set<string>();
        const keys = isRec(e.params) ? Object.keys(e.params) : [];
        return keys.length === names.size && keys.every((k) => names.has(k));
      }),
  },
  {
    id: 'requires-accepts-and-floor',
    description: 'a bundle declaring `mcp` also declares `accepts: ["mcp@1"]` and a `minHolaVersion` floor',
    scope: 'manifest',
    holds: (m) =>
      m.mcp === undefined ||
      (Boolean(m.accepts?.includes(MCP_CONTRACT_REF)) &&
        typeof m.minHolaVersion === 'string' &&
        m.minHolaVersion.length > 0),
  },
];

function mcpFieldContract(): FieldContract {
  const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: 'default',
    transport: 'streamable-http',
    service: 'api',
    port: 3000,
    path: '/mcp/',
    auth: { mode: 'none' },
    ...over,
  });
  const withParams = (path: string, params: Record<string, unknown>): Record<string, unknown> => {
    const { auth, ...rest } = entry({ path });
    return { ...rest, params, auth };
  };
  const bearer = { mode: 'bearer', secretEnv: 'APP_MCP_TOKEN' };
  const attackPaths = [
    '',
    'mcp',
    '//',
    '/a//b',
    '/..',
    '/.',
    '/a/../b',
    '/%2e%2e',
    '/a%2Fb',
    '/a\\b',
    '/a:b',
    '/a@b',
    '/a?x',
    '/a#x',
    '/a b',
    '/a\nb',
    '/é',
    `/${'a'.repeat(65)}`,
    '/{bank}',
  ];
  const probes: unknown[] = [
    [entry()],
    [entry({ auth: bearer })],
    [entry({ path: '/' })],
    [entry({ port: 1 }), entry({ id: 'b', port: 65535 })],
    [withParams('/mcp/{bank}/', { bank: { env: 'APP_BANK' } })],
    [withParams('/{bank}/{region}', { bank: { env: 'APP_BANK' }, region: { env: 'APP_REGION' } })],
    [entry({ params: {} })],
    Array.from({ length: 8 }, (_, i) => entry({ id: `e${i}` })),
    Array.from({ length: 9 }, (_, i) => entry({ id: `e${i}` })),
    entry(),
    [],
    [entry({ id: '' })],
    [entry({ id: 'Upper' })],
    [entry({ id: 'a'.repeat(17) })],
    [entry({ transport: 'sse' })],
    [entry({ service: '' })],
    [entry({ service: 'has.dot' })],
    [entry({ service: '-lead' })],
    [entry({ port: 0 })],
    [entry({ port: 65536 })],
    [entry({ port: 80.5 })],
    [entry({ port: '80' })],
    ...attackPaths.map((p) => [entry({ path: p })]),
    // Each required key, omitted: the server drops the entry, so the schema must reject it.
    ...(['id', 'transport', 'service', 'port', 'path', 'auth'] as const).map((k) => [
      Object.fromEntries(Object.entries(entry()).filter(([key]) => key !== k)),
    ]),
    [entry({ url: 'http://x/' })],
    [entry({ host: 'x' })],
    [entry({ auth: { mode: 'basic' } })],
    [entry({ auth: { mode: 'none', secretEnv: 'APP_MCP_TOKEN' } })],
    [entry({ auth: { mode: 'bearer' } })],
    [entry({ auth: { mode: 'bearer', secretEnv: 'bad-key' } })],
    [entry({ auth: { mode: 'bearer', secretEnv: 'APP_BANK' } })],
    [entry({ auth: { mode: 'bearer', secretEnv: 'MISSING' } })],
    [entry({ auth: { mode: 'bearer', secretEnv: 'APP_MCP_TOKEN', extra: 1 } })],
    [withParams('/mcp/', { bank: { env: 'APP_BANK' } })],
    [entry({ path: '/mcp/{bank}/' })],
    [withParams('/mcp/{bank}/', { bank: { env: 'APP_MCP_TOKEN' } })],
    [withParams('/mcp/{bank}/', { bank: { env: 'MISSING' } })],
    [withParams('/mcp/{bank}/', { Bank: { env: 'APP_BANK' } })],
    [withParams('/mcp/{bank}/', { bank: { env: 'APP_BANK', extra: 1 } })],
    [withParams('/a/{x}/{y}/{z}', { x: { env: 'APP_BANK' }, y: { env: 'APP_BANK' }, z: { env: 'APP_BANK' } })],
    // The length cap at its edge: 256 characters is a path, 257 is not (a raised `maxLength` drifts).
    [entry({ path: `/${'a'.repeat(63)}/${'b'.repeat(63)}/${'c'.repeat(63)}/${'d'.repeat(63)}` })],
    [entry({ path: `/${'a'.repeat(63)}/${'b'.repeat(63)}/${'c'.repeat(63)}/${'d'.repeat(63)}/` })],
  ];
  return {
    path: 'mcp',
    type: 'array',
    probes,
    effective: (v) => coerceManifestMcp(v, MCP_PROBE_ENV) ?? null,
    // An empty `params` object says nothing; the server keeps the entry without it.
    canonical: (v) =>
      Array.isArray(v)
        ? v.map((e) =>
            isRec(e) && isRec(e.params) && Object.keys(e.params).length === 0
              ? Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'params'))
              : e,
          )
        : v,
    appsRules: (v) =>
      appsValidatorRules
        .filter((r) => r.scope === 'block')
        .every((r) => r.holds({ mcp: v, defaultEnv: MCP_PROBE_ENV })),
    patterns: [
      { at: 'items.properties.id', pattern: MCP_ID_PATTERN },
      { at: 'items.properties.service', pattern: MCP_SERVICE_PATTERN },
      { at: 'items.properties.path', pattern: MCP_PATH_PATTERN },
      // The env-key grammar on both sides that name one, and the placeholder-name grammar
      // (the `patternProperties` KEY: a renamed key is reported as missing).
      {
        at: `items.properties.params.patternProperties.${MCP_PARAM_NAME_PATTERN.source}.properties.env`,
        pattern: MCP_ENV_KEY_PATTERN,
      },
      { at: 'items.properties.auth.oneOf.1.properties.secretEnv', pattern: MCP_ENV_KEY_PATTERN },
    ],
  };
}

/**
 * The contract-ref enums of the apps schema (`$defs`): `mcp@1` is acceptable by an app, and is NOT
 * app-provided (the platform is its provider; a catalog `provides: ["mcp@1"]` is dropped by the server).
 */
export function checkContractRefAgreement(schema: unknown): AgreementFinding[] {
  if (!isNode(schema))
    return [{ path: '(root)', rule: 'unsupported-schema', detail: 'the apps manifest schema is not a JSON object' }];
  const defs = isNode(schema.$defs) ? schema.$defs : {};
  const enumOf = (name: string): string[] | undefined => {
    const node = defs[name];
    return isNode(node) && Array.isArray(node.enum)
      ? node.enum.filter((x): x is string => typeof x === 'string')
      : undefined;
  };
  const findings: AgreementFinding[] = [];
  const mcpRef = MCP_CONTRACT_REF;
  const expectIn = (name: string, present: boolean): void => {
    const list = enumOf(name);
    if (!list)
      findings.push({
        path: `$defs.${name}`,
        rule: 'missing-in-schema',
        detail: `the apps schema has no enum \`${name}\` to carry ${mcpRef}`,
      });
    else if (list.includes(mcpRef) !== present) {
      findings.push({
        path: `$defs.${name}`,
        rule: present ? 'schema-rejects-server-honours' : 'schema-accepts-server-drops',
        detail: present
          ? `apps ${name} does not list ${mcpRef}, which the server honours`
          : `apps ${name} lists ${mcpRef}, which the server drops from \`provides\``,
      });
    }
  };
  const all = enumOf('contractRef');
  if (!all)
    findings.push({
      path: '$defs.contractRef',
      rule: 'missing-in-schema',
      detail: 'the apps schema has no enum `contractRef`',
    });
  else if (CONTRACTS.map(formatContractRef).includes(mcpRef) && !all.includes(mcpRef)) {
    findings.push({
      path: '$defs.contractRef',
      rule: 'schema-rejects-server-honours',
      detail: `apps contractRef does not list ${mcpRef}`,
    });
  }
  expectIn('acceptableContractRef', true);
  expectIn('appProvidedContractRef', false);
  return findings;
}

/** The contract as this server runs it. */
export const MANIFEST_FIELD_CONTRACT: FieldContract[] = buildContract({
  coerce: coerceManifestPlatformFields,
  floorPattern: HOLA_VERSION_PATTERN,
  compat: checkPlatformCompat,
});

// --- A deliberately small JSON Schema evaluator -----------------------------------
// Only the keywords the contract's fields use. A keyword outside this set is a
// finding (`unsupported-schema`), never silently ignored: extend the evaluator.

const ANNOTATIONS = new Set([
  'description',
  'title',
  '$comment',
  'default',
  'examples',
  'deprecated',
  'markdownDescription',
]);
const ASSERTIONS = new Set([
  'type',
  'pattern',
  'minLength',
  'maxLength',
  'enum',
  'const',
  'items',
  'minItems',
  'maxItems',
  'uniqueItems',
  'properties',
  'required',
  'additionalProperties',
  'patternProperties',
  'maxProperties',
  'minimum',
  'maximum',
  'oneOf',
]);

type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);

function typeOf(v: unknown): JsonType {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v as JsonType;
}

function deref(root: Node, node: Node): Node | string {
  let cur: Node = node;
  for (let hops = 0; typeof cur.$ref === 'string'; hops++) {
    const ref = cur.$ref;
    if (hops > 16 || !ref.startsWith('#/')) return `unsupported $ref ${ref}`;
    let target: unknown = root;
    for (const part of ref.slice(2).split('/'))
      target = isNode(target) ? target[part.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
    if (!isNode(target)) return `unresolvable $ref ${ref}`;
    cur = target;
  }
  return cur;
}

/** The schema node for a dotted path, or why it cannot be found. */
export function schemaAt(root: Node, path: string): Node | string {
  let node: Node | string = root;
  for (const key of path.split('.')) {
    node = deref(root, node);
    if (typeof node === 'string') return node;
    const props: unknown = node.properties;
    if (!isNode(props) || !isNode(props[key])) return `no \`${key}\` property`;
    node = props[key] as Node;
  }
  return deref(root, node);
}

/** Every keyword outside the evaluated set, at `node` and in every sub-schema it reaches (resolving `$ref`). */
function unsupported(node: Node, root: Node = node, depth = 0): string[] {
  const out = Object.keys(node).filter((k) => !ANNOTATIONS.has(k) && !ASSERTIONS.has(k) && k !== '$ref');
  if (depth > 12) return [...out, '(nesting too deep)'];
  const sub = (child: unknown): void => {
    if (!isNode(child)) return;
    const resolved = deref(root, child);
    if (typeof resolved === 'string') out.push(resolved);
    else out.push(...unsupported(resolved, root, depth + 1));
  };
  sub(node.items);
  if (isNode(node.additionalProperties)) sub(node.additionalProperties);
  for (const group of [node.properties, node.patternProperties]) if (isNode(group)) Object.values(group).forEach(sub);
  if (Array.isArray(node.oneOf)) node.oneOf.forEach(sub);
  return [...new Set(out)];
}

/** `source` of a regex escapes `/` as `\/`; a JSON Schema pattern may or may not. Compare them unescaped. */
const normalizePattern = (p: unknown): unknown => (typeof p === 'string' ? p.replaceAll('\\/', '/') : p);

/** Walk `a.b.0.c` from `node` through keys and array indexes, resolving `$ref` at each step. */
function walk(root: Node, node: Node, at: string): Node | string {
  let cur: unknown = node;
  for (const key of at.split('.')) {
    if (Array.isArray(cur)) {
      // `oneOf.1`: an index into a list of schemas.
      cur = /^\d+$/.test(key) ? cur[Number(key)] : undefined;
      if (cur === undefined) return `no \`${key}\` in \`${at}\``;
      continue;
    }
    const resolved: Node | string = isNode(cur) ? deref(root, cur) : 'not an object';
    if (typeof resolved === 'string') return resolved;
    cur = resolved[key];
    if (cur === undefined) return `no \`${key}\` in \`${at}\``;
  }
  return isNode(cur) ? deref(root, cur) : `\`${at}\` is not a schema`;
}

/** Does `value` satisfy the (supported-keyword) schema node? `root` resolves `$ref` inside nested schemas. */
export function schemaAccepts(node: Node, value: unknown, root?: Node): boolean {
  if (typeof node.$ref === 'string') {
    if (!root) return false;
    const target = deref(root, node);
    return typeof target === 'string' ? false : schemaAccepts(target, value, root);
  }
  const t = node.type;
  if (t !== undefined) {
    const types = Array.isArray(t) ? t : [t];
    const actual = typeOf(value);
    if (!types.some((x) => x === actual || (x === 'number' && actual === 'integer'))) return false;
  }
  if (Array.isArray(node.enum) && !node.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) return false;
  if ('const' in node && JSON.stringify(node.const) !== JSON.stringify(value)) return false;
  if (typeof value === 'string') {
    const length = [...value].length;
    if (typeof node.minLength === 'number' && length < node.minLength) return false;
    if (typeof node.maxLength === 'number' && length > node.maxLength) return false;
    if (typeof node.pattern === 'string' && !new RegExp(node.pattern, 'u').test(value)) return false;
  }
  if (typeof value === 'number') {
    if (typeof node.minimum === 'number' && value < node.minimum) return false;
    if (typeof node.maximum === 'number' && value > node.maximum) return false;
  }
  if (Array.isArray(value)) {
    if (typeof node.minItems === 'number' && value.length < node.minItems) return false;
    if (typeof node.maxItems === 'number' && value.length > node.maxItems) return false;
    // Structural equality by serialization: enough for the scalar items the contract's fields carry.
    if (node.uniqueItems === true && new Set(value.map((el) => JSON.stringify(el))).size !== value.length) return false;
    if (isNode(node.items) && !value.every((el) => schemaAccepts(node.items as Node, el, root))) return false;
  }
  if (isNode(value)) {
    const keys = Object.keys(value);
    if (Array.isArray(node.required) && !node.required.every((k) => typeof k === 'string' && Object.hasOwn(value, k)))
      return false;
    if (typeof node.maxProperties === 'number' && keys.length > node.maxProperties) return false;
    const props = isNode(node.properties) ? node.properties : {};
    const patterns = isNode(node.patternProperties) ? Object.entries(node.patternProperties) : [];
    for (const key of keys) {
      let matched = false;
      if (Object.hasOwn(props, key) && isNode(props[key])) {
        matched = true;
        if (!schemaAccepts(props[key] as Node, value[key], root)) return false;
      }
      for (const [pattern, sub] of patterns) {
        if (!new RegExp(pattern, 'u').test(key)) continue;
        matched = true;
        if (isNode(sub) && !schemaAccepts(sub, value[key], root)) return false;
      }
      if (!matched) {
        if (node.additionalProperties === false) return false;
        if (isNode(node.additionalProperties) && !schemaAccepts(node.additionalProperties, value[key], root))
          return false;
      }
    }
  }
  if (Array.isArray(node.oneOf)) {
    const hits = node.oneOf.filter((sub) => isNode(sub) && schemaAccepts(sub, value, root));
    if (hits.length !== 1) return false;
  }
  return true;
}

const TYPE_PROBES: unknown[] = [true, false, 0, 1, 12, 'x', null, [], {}];
const show = (v: unknown): string => JSON.stringify(v);

/** Every disagreement between the contract and an apps manifest schema. Empty = agreement. */
export function checkManifestAgreement(
  schema: unknown,
  contract: FieldContract[] = MANIFEST_FIELD_CONTRACT,
): AgreementFinding[] {
  if (!isNode(schema))
    return [{ path: '(root)', rule: 'unsupported-schema', detail: 'the apps manifest schema is not a JSON object' }];
  const findings: AgreementFinding[] = [];
  for (const field of contract) {
    const node = schemaAt(schema, field.path);
    if (typeof node === 'string') {
      findings.push({
        path: field.path,
        rule: 'missing-in-schema',
        detail: `the server reads \`${field.path}\` but the apps schema has ${node}`,
      });
      continue;
    }
    const extra = unsupported(node, schema);
    if (extra.length > 0) {
      findings.push({
        path: field.path,
        rule: 'unsupported-schema',
        detail: `schema keyword(s) ${extra.join(', ')} are outside what this check evaluates; extend schemaAccepts`,
      });
      continue;
    }
    if (node.type !== field.type)
      findings.push({
        path: field.path,
        rule: 'type-mismatch',
        detail: `server reads ${field.type}, apps schema says ${show(node.type)}`,
      });
    if (field.pattern && normalizePattern(node.pattern) !== normalizePattern(field.pattern.source)) {
      findings.push({
        path: field.path,
        rule: 'pattern-mismatch',
        detail: `server pattern ${field.pattern.source}, apps schema pattern ${show(node.pattern)}`,
      });
    }
    for (const { at, pattern } of field.patterns ?? []) {
      const nested = walk(schema, node, at);
      const where = `${field.path}.${at}`;
      if (typeof nested === 'string')
        findings.push({
          path: where,
          rule: 'missing-in-schema',
          detail: `the server reads \`${where}\` but the apps schema has ${nested}`,
        });
      else if (normalizePattern(nested.pattern) !== normalizePattern(pattern.source)) {
        findings.push({
          path: where,
          rule: 'pattern-mismatch',
          detail: `server pattern ${pattern.source}, apps schema pattern ${show(nested.pattern)}`,
        });
      }
    }
    if (typeof node.pattern === 'string') {
      try {
        RegExp(node.pattern, 'u');
      } catch (e) {
        findings.push({
          path: field.path,
          rule: 'unsupported-schema',
          detail: `apps pattern does not compile: ${(e as Error).message}`,
        });
        continue;
      }
    }

    const absent = field.effective(undefined);
    const ignored = field.ignored ?? ((e: unknown): boolean => show(e) === show(absent));
    const seen = new Set<string>();
    for (const value of [...TYPE_PROBES, ...field.probes]) {
      const key = show(value);
      if (seen.has(key)) continue;
      seen.add(key);
      const accepted = schemaAccepts(node, value, schema) && (field.appsRules?.(value) ?? true);
      const effective = field.effective(value);
      const refused = field.refused?.(effective) ?? false;
      if (accepted) {
        const want = field.canonical(value);
        if (refused || show(effective) !== show(want)) {
          findings.push({
            path: field.path,
            rule: 'schema-accepts-server-drops',
            detail: `apps accepts ${key}; the server reads ${show(effective)}${refused ? ' and refuses it' : ''} instead of ${show(want)}`,
          });
        }
      } else if (!refused && !ignored(effective)) {
        findings.push({
          path: field.path,
          rule: 'schema-rejects-server-honours',
          detail: `apps rejects ${key}; the server honours it as ${show(effective)}`,
        });
      }
    }
  }
  return findings;
}
