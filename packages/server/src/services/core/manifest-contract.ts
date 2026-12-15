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
}

export interface AgreementFinding {
  path: string;
  rule: 'missing-in-schema' | 'type-mismatch' | 'pattern-mismatch' | 'unsupported-schema' | 'schema-accepts-server-drops' | 'schema-rejects-server-honours';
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

const FLOOR_PROBES = ['0.12.0', 'v0.12.0', '1.2.3-rc.1', '0.11.0-rc.18', '10.20.30-alpha.beta-1', '1.2', '1.2.3.4', 'latest', '', '1.2.3-', '>=1.2.3', '1.2.3+build.1', 'V1.2.3', '^1.2.3'];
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
  ];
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

const ANNOTATIONS = new Set(['description', 'title', '$comment', 'default', 'examples', 'deprecated', 'markdownDescription']);
const ASSERTIONS = new Set(['type', 'pattern', 'minLength', 'maxLength', 'enum', 'const']);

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
    for (const part of ref.slice(2).split('/')) target = isNode(target) ? target[part.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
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

function unsupported(node: Node): string[] {
  return Object.keys(node).filter((k) => !ANNOTATIONS.has(k) && !ASSERTIONS.has(k));
}

/** Does `value` satisfy the (supported-keyword) schema node? */
export function schemaAccepts(node: Node, value: unknown): boolean {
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
  return true;
}

const TYPE_PROBES: unknown[] = [true, false, 0, 1, 12, 'x', null, [], {}];
const show = (v: unknown): string => JSON.stringify(v);

/** Every disagreement between the contract and an apps manifest schema. Empty = agreement. */
export function checkManifestAgreement(schema: unknown, contract: FieldContract[] = MANIFEST_FIELD_CONTRACT): AgreementFinding[] {
  if (!isNode(schema)) return [{ path: '(root)', rule: 'unsupported-schema', detail: 'the apps manifest schema is not a JSON object' }];
  const findings: AgreementFinding[] = [];
  for (const field of contract) {
    const node = schemaAt(schema, field.path);
    if (typeof node === 'string') {
      findings.push({ path: field.path, rule: 'missing-in-schema', detail: `the server reads \`${field.path}\` but the apps schema has ${node}` });
      continue;
    }
    const extra = unsupported(node);
    if (extra.length > 0) {
      findings.push({ path: field.path, rule: 'unsupported-schema', detail: `schema keyword(s) ${extra.join(', ')} are outside what this check evaluates; extend schemaAccepts` });
      continue;
    }
    if (node.type !== field.type) findings.push({ path: field.path, rule: 'type-mismatch', detail: `server reads ${field.type}, apps schema says ${show(node.type)}` });
    if (field.pattern && node.pattern !== field.pattern.source) {
      findings.push({ path: field.path, rule: 'pattern-mismatch', detail: `server pattern ${field.pattern.source}, apps schema pattern ${show(node.pattern)}` });
    }
    if (typeof node.pattern === 'string') {
      try {
        RegExp(node.pattern, 'u');
      } catch (e) {
        findings.push({ path: field.path, rule: 'unsupported-schema', detail: `apps pattern does not compile: ${(e as Error).message}` });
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
      const accepted = schemaAccepts(node, value);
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
        findings.push({ path: field.path, rule: 'schema-rejects-server-honours', detail: `apps rejects ${key}; the server honours it as ${show(effective)}` });
      }
    }
  }
  return findings;
}
