/**
 * Canonical serialization and strict parsing of the three adapter files
 * (contracts/adapter-store.md): `store.json`, `config.json`, `usage.json`.
 *
 * Pure. The auth adapter (slice 04) may import this module, so it depends on
 * nothing but the sibling `types.ts` (grammars and types).
 *
 * Canonical means: keys in the contract's order, arrays sorted as the contract
 * states, `JSON.stringify(v, null, 2)` plus one newline — so two writes of
 * the same state are byte-identical. Serializing validates, so an invalid
 * document is never written; parsing is strict (unknown keys, an unknown
 * `version` and every malformed entry are errors).
 */

import {
  MCP_PROFILE_ID,
  MCP_TOKEN_ID,
  type McpAdapterConfigV1,
  type McpAdapterStoreV1,
  type McpAdapterUsageV1,
  type McpStoreBar,
  type McpStoreSubject,
  type McpStoreToken,
  type Sha256Ref,
} from './types';

export class McpCodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpCodecError';
  }
}

const SHA256_REF = /^sha256:[0-9a-f]{64}$/;
const EPOCH = /^[0-9a-f]{32}$/;
/** RFC 3339, UTC, `Z` only. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

type Obj = Record<string, unknown>;

function fail(message: string): never {
  throw new McpCodecError(message);
}

function object(value: unknown, what: string, keys: readonly string[], optional: readonly string[] = []): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${what} must be an object`);
  const o = value as Obj;
  for (const k of Object.keys(o))
    if (!keys.includes(k) && !optional.includes(k)) fail(`${what} has an unknown key: ${k}`);
  for (const k of keys) if (!(k in o)) fail(`${what} is missing: ${k}`);
  return o;
}

function array(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) fail(`${what} must be an array`);
  return value;
}

function int(value: unknown, what: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    fail(`${what} must be an integer in ${min}..${max}`);
  return value;
}

function str(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0) fail(`${what} must be a non-empty string`);
  return value;
}

function timestamp(value: unknown, what: string): string {
  if (typeof value !== 'string' || !TIMESTAMP.test(value) || Number.isNaN(Date.parse(value)))
    fail(`${what} must be an RFC 3339 UTC timestamp`);
  return value;
}

function sha(value: unknown, what: string): Sha256Ref {
  if (typeof value !== 'string' || !SHA256_REF.test(value)) fail(`${what} must be sha256:<64 lowercase hex>`);
  return value as Sha256Ref;
}

function profileId(value: unknown, what: string): string {
  if (typeof value !== 'string' || !MCP_PROFILE_ID.test(value)) fail(`${what} must match the profile id grammar`);
  return value;
}

function httpUrl(value: unknown, what: string): string {
  const s = str(value, what);
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return fail(`${what} must be an http(s) URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail(`${what} must be an http(s) URL`);
  return s;
}

const byString =
  <T>(key: (t: T) => string) =>
  (a: T, b: T): number => {
    const x = key(a);
    const y = key(b);
    return x < y ? -1 : x > y ? 1 : 0;
  };

function unique<T>(items: T[], key: (t: T) => string, what: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    const k = key(item);
    if (seen.has(k)) fail(`duplicate ${what}: ${k}`);
    seen.add(k);
  }
}

// ---------------------------------------------------------------------------
// store.json
// ---------------------------------------------------------------------------

function validateStore(raw: unknown): McpAdapterStoreV1 {
  const o = object(raw, 'store', ['version', 'revision', 'source', 'tokens', 'subjects', 'profiles', 'barred']);
  if (o.version !== 1) fail('store version must be 1');
  const source = object(o.source, 'store source', ['epoch', 'revision']);
  if (typeof source.epoch !== 'string' || !EPOCH.test(source.epoch))
    fail('store source epoch must be 32 lowercase hex characters');

  const tokens: McpStoreToken[] = array(o.tokens, 'tokens').map((t, i) => {
    const e = object(t, `tokens[${i}]`, ['id', 'verifier', 'profile', 'expiresAt', 'revoked']);
    if (typeof e.id !== 'string' || !MCP_TOKEN_ID.test(e.id)) fail(`tokens[${i}] token id is malformed`);
    if (typeof e.revoked !== 'boolean') fail(`tokens[${i}] revoked must be a boolean`);
    return {
      id: e.id,
      verifier: sha(e.verifier, `tokens[${i}] verifier`),
      profile: profileId(e.profile, `tokens[${i}] profile`),
      expiresAt: timestamp(e.expiresAt, `tokens[${i}] expiresAt`),
      revoked: e.revoked,
    };
  });
  const subjects: McpStoreSubject[] = array(o.subjects, 'subjects').map((s, i) => {
    const e = object(s, `subjects[${i}]`, ['subject', 'profile']);
    return {
      subject: sha(e.subject, `subjects[${i}] subject`),
      profile: profileId(e.profile, `subjects[${i}] profile`),
    };
  });
  const profiles: string[] = array(o.profiles, 'profiles').map((p, i) => profileId(p, `profiles[${i}]`));
  const barred: McpStoreBar[] = array(o.barred, 'barred').map((b, i) => {
    const e = object(b, `barred[${i}]`, ['profile', 'generation', 'since']);
    return {
      profile: profileId(e.profile, `barred[${i}] profile`),
      generation: int(e.generation, `barred[${i}] generation`),
      since: timestamp(e.since, `barred[${i}] since`),
    };
  });

  unique(tokens, (t) => t.id, 'token id');
  unique(subjects, (s) => s.subject, 'subject');
  unique(profiles, (p) => p, 'profile');
  unique(barred, (b) => b.profile, 'bar for profile');

  return {
    version: 1,
    revision: int(o.revision, 'store revision'),
    source: { epoch: source.epoch, revision: int(source.revision, 'store source revision') },
    tokens,
    subjects,
    profiles,
    barred,
  };
}

export function serializeAdapterStore(store: McpAdapterStoreV1): string {
  const v = validateStore(store);
  const canonical: McpAdapterStoreV1 = {
    version: 1,
    revision: v.revision,
    source: { epoch: v.source.epoch, revision: v.source.revision },
    tokens: [...v.tokens]
      .sort(byString((t) => t.id))
      .map((t) => ({ id: t.id, verifier: t.verifier, profile: t.profile, expiresAt: t.expiresAt, revoked: t.revoked })),
    subjects: [...v.subjects].sort(byString((s) => s.subject)).map((s) => ({ subject: s.subject, profile: s.profile })),
    profiles: [...v.profiles].sort(),
    barred: [...v.barred]
      .sort(byString((b) => b.profile))
      .map((b) => ({ profile: b.profile, generation: b.generation, since: b.since })),
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

export function parseAdapterStore(text: string): McpAdapterStoreV1 {
  return validateStore(parseJson(text, 'store'));
}

// ---------------------------------------------------------------------------
// config.json
// ---------------------------------------------------------------------------

const OAUTH_KEYS = [
  'issuer',
  'audience',
  'scope',
  'jwksUrl',
  'introspectionUrl',
  'clientId',
  'introspectionCacheMs',
  'introspectionTimeoutMs',
] as const;
const OAUTH_OPTIONAL_KEYS = ['introspectionClientId'] as const;

function validateConfig(raw: unknown): McpAdapterConfigV1 {
  const o = object(raw, 'config', ['version'], ['resourceMetadataUrl', 'oauth']);
  if (o.version !== 1) fail('config version must be 1');
  const out: McpAdapterConfigV1 = { version: 1 };
  if (o.resourceMetadataUrl !== undefined)
    out.resourceMetadataUrl = httpUrl(o.resourceMetadataUrl, 'config resourceMetadataUrl');
  if (o.oauth !== undefined) {
    const a = object(o.oauth, 'config oauth', OAUTH_KEYS, OAUTH_OPTIONAL_KEYS);
    if (a.scope !== 'hola:mcp') fail("config oauth scope must be 'hola:mcp'");
    out.oauth = {
      issuer: str(a.issuer, 'config oauth issuer'),
      audience: str(a.audience, 'config oauth audience'),
      scope: 'hola:mcp',
      jwksUrl: httpUrl(a.jwksUrl, 'config oauth jwksUrl'),
      introspectionUrl: httpUrl(a.introspectionUrl, 'config oauth introspectionUrl'),
      clientId: str(a.clientId, 'config oauth clientId'),
      ...(a.introspectionClientId !== undefined
        ? { introspectionClientId: str(a.introspectionClientId, 'config oauth introspectionClientId') }
        : {}),
      introspectionCacheMs: int(a.introspectionCacheMs, 'config oauth introspectionCacheMs', 0, 2000),
      introspectionTimeoutMs: int(a.introspectionTimeoutMs, 'config oauth introspectionTimeoutMs', 500, 3000),
    };
  }
  return out;
}

export function serializeAdapterConfig(config: McpAdapterConfigV1): string {
  const v = validateConfig(config);
  const canonical: McpAdapterConfigV1 = { version: 1 };
  if (v.resourceMetadataUrl !== undefined) canonical.resourceMetadataUrl = v.resourceMetadataUrl;
  if (v.oauth) {
    canonical.oauth = {
      issuer: v.oauth.issuer,
      audience: v.oauth.audience,
      scope: v.oauth.scope,
      jwksUrl: v.oauth.jwksUrl,
      introspectionUrl: v.oauth.introspectionUrl,
      clientId: v.oauth.clientId,
      ...(v.oauth.introspectionClientId !== undefined ? { introspectionClientId: v.oauth.introspectionClientId } : {}),
      introspectionCacheMs: v.oauth.introspectionCacheMs,
      introspectionTimeoutMs: v.oauth.introspectionTimeoutMs,
    };
  }
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

export function parseAdapterConfig(text: string): McpAdapterConfigV1 {
  return validateConfig(parseJson(text, 'config'));
}

// ---------------------------------------------------------------------------
// usage.json
// ---------------------------------------------------------------------------

function validateUsage(raw: unknown): McpAdapterUsageV1 {
  const o = object(raw, 'usage', ['version', 'lastUsed']);
  if (o.version !== 1) fail('usage version must be 1');
  if (typeof o.lastUsed !== 'object' || o.lastUsed === null || Array.isArray(o.lastUsed))
    fail('usage lastUsed must be an object');
  const last = o.lastUsed as Obj;
  const lastUsed: Record<string, string> = {};
  for (const id of Object.keys(last)) {
    if (!MCP_TOKEN_ID.test(id)) fail(`usage lastUsed token id is malformed: ${id}`);
    lastUsed[id] = timestamp(last[id], `usage lastUsed[${id}]`);
  }
  return { version: 1, lastUsed };
}

export function serializeAdapterUsage(usage: McpAdapterUsageV1): string {
  const v = validateUsage(usage);
  const lastUsed: Record<string, string> = {};
  for (const id of Object.keys(v.lastUsed).sort()) lastUsed[id] = v.lastUsed[id]!;
  return `${JSON.stringify({ version: 1, lastUsed }, null, 2)}\n`;
}

export function parseAdapterUsage(text: string): McpAdapterUsageV1 {
  return validateUsage(parseJson(text, 'usage'));
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return fail(`${what} is not valid JSON`);
  }
}
