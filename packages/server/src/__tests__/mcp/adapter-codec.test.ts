/**
 * The adapter store codec (spec 002 foundation, contracts/adapter-store.md):
 * canonical serialization is byte-identical for equal state, and the parser is
 * strict. Pure: no I/O.
 */
import { describe, test, expect } from 'bun:test';

import {
  McpCodecError,
  parseAdapterConfig,
  parseAdapterStore,
  parseAdapterUsage,
  serializeAdapterConfig,
  serializeAdapterStore,
  serializeAdapterUsage,
} from '../../services/core/mcp/adapter-codec';
import type { McpAdapterConfigV1, McpAdapterStoreV1, McpAdapterUsageV1 } from '../../services/core/mcp/types';

const H1 = `sha256:${'a'.repeat(64)}` as const;
const H2 = `sha256:${'b'.repeat(64)}` as const;
const T = '2026-12-17T10:00:00Z';

function store(): McpAdapterStoreV1 {
  return {
    version: 1,
    revision: 7,
    source: { epoch: '0123456789abcdef0123456789abcdef', revision: 3 },
    tokens: [
      { id: 'bbbbbbbbbbbb', verifier: H2, profile: 'ops', expiresAt: T, revoked: false },
      { id: 'aaaaaaaaaaaa', verifier: H1, profile: 'dev', expiresAt: T, revoked: true },
    ],
    subjects: [
      { subject: H2, profile: 'ops' },
      { subject: H1, profile: 'dev' },
    ],
    profiles: ['ops', 'dev'],
    barred: [
      { profile: 'ops', generation: 4, since: T },
      { profile: 'dev', generation: 4, since: T },
    ],
  };
}

describe('adapter store codec', () => {
  test('serialization is canonical: sorted arrays, fixed key order, one trailing newline', () => {
    const text = serializeAdapterStore(store());
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.endsWith('\n\n')).toBe(false);
    const parsed = JSON.parse(text);
    expect(Object.keys(parsed)).toEqual(['version', 'revision', 'source', 'tokens', 'subjects', 'profiles', 'barred']);
    expect(Object.keys(parsed.source)).toEqual(['epoch', 'revision']);
    expect(Object.keys(parsed.tokens[0])).toEqual(['id', 'verifier', 'profile', 'expiresAt', 'revoked']);
    expect(parsed.tokens.map((t: { id: string }) => t.id)).toEqual(['aaaaaaaaaaaa', 'bbbbbbbbbbbb']);
    expect(parsed.subjects.map((s: { subject: string }) => s.subject)).toEqual([H1, H2]);
    expect(parsed.profiles).toEqual(['dev', 'ops']);
    expect(Object.keys(parsed.barred[0])).toEqual(['profile', 'generation', 'since']);
    expect(parsed.barred.map((b: { profile: string }) => b.profile)).toEqual(['dev', 'ops']);
    expect(text).toBe(JSON.stringify(parsed, null, 2) + '\n');
  });

  test('two serializations of equal state are byte-identical, whatever the input order or key order', () => {
    const a = store();
    const b = store();
    b.tokens.reverse();
    b.profiles.reverse();
    b.barred.reverse();
    // Same data, different key insertion order.
    const reordered = { ...b, source: { revision: b.source.revision, epoch: b.source.epoch } } as McpAdapterStoreV1;
    expect(serializeAdapterStore(reordered)).toBe(serializeAdapterStore(a));
  });

  test('round trip: parse(serialize(x)) serializes to the same bytes, and `source` survives', () => {
    const text = serializeAdapterStore(store());
    const back = parseAdapterStore(text);
    expect(back.source).toEqual({ epoch: '0123456789abcdef0123456789abcdef', revision: 3 });
    expect(serializeAdapterStore(back)).toBe(text);
  });

  const reject = (mutate: (doc: Record<string, unknown>) => void, pattern: RegExp) => {
    const doc = JSON.parse(serializeAdapterStore(store())) as Record<string, unknown>;
    mutate(doc);
    expect(() => parseAdapterStore(JSON.stringify(doc))).toThrow(McpCodecError);
    expect(() => parseAdapterStore(JSON.stringify(doc))).toThrow(pattern);
  };

  test('the parser rejects an unknown version', () => reject((d) => (d.version = 2), /version/));
  test('the parser rejects a missing version', () => reject((d) => delete d.version, /version/));
  test('the parser rejects unknown keys at every level', () => {
    reject((d) => (d.extra = 1), /extra/);
    reject((d) => ((d.source as Record<string, unknown>).extra = 1), /extra/);
    reject((d) => ((d.tokens as Array<Record<string, unknown>>)[0]!.name = 'x'), /name/);
    reject((d) => ((d.subjects as Array<Record<string, unknown>>)[0]!.userUuid = 'x'), /userUuid/);
    reject((d) => ((d.barred as Array<Record<string, unknown>>)[0]!.why = 'x'), /why/);
  });
  test('the parser rejects a malformed token id', () => {
    reject((d) => ((d.tokens as Array<Record<string, unknown>>)[0]!.id = 'AAAAAAAAAAAA'), /token id/);
    reject((d) => ((d.tokens as Array<Record<string, unknown>>)[0]!.id = 'short'), /token id/);
  });
  test('the parser rejects a malformed verifier', () => {
    reject((d) => ((d.tokens as Array<Record<string, unknown>>)[0]!.verifier = 'sha256:abc'), /verifier/);
    reject((d) => ((d.tokens as Array<Record<string, unknown>>)[0]!.verifier = `sha256:${'A'.repeat(64)}`), /verifier/);
    reject((d) => ((d.subjects as Array<Record<string, unknown>>)[0]!.subject = 'plain'), /subject/);
  });
  test('the parser rejects a malformed profile id anywhere', () => {
    reject((d) => ((d.tokens as Array<Record<string, unknown>>)[0]!.profile = 'Ops'), /profile/);
    reject((d) => ((d.subjects as Array<Record<string, unknown>>)[0]!.profile = '1x'), /profile/);
    reject((d) => (d.profiles = ['ok', 'has space']), /profile/);
    reject((d) => ((d.barred as Array<Record<string, unknown>>)[0]!.profile = 'X'), /profile/);
  });
  test('the parser rejects a malformed timestamp and a malformed bar', () => {
    reject((d) => ((d.tokens as Array<Record<string, unknown>>)[0]!.expiresAt = '2026-12-17'), /expiresAt/);
    reject(
      (d) => ((d.tokens as Array<Record<string, unknown>>)[0]!.expiresAt = '2026-12-17T10:00:00+01:00'),
      /expiresAt/,
    );
    reject((d) => ((d.barred as Array<Record<string, unknown>>)[0]!.since = 'yesterday'), /since/);
    reject((d) => ((d.barred as Array<Record<string, unknown>>)[0]!.generation = -1), /generation/);
    reject((d) => ((d.barred as Array<Record<string, unknown>>)[0]!.generation = 1.5), /generation/);
  });
  test('the parser rejects a wrongly typed field and a malformed source', () => {
    reject((d) => ((d.tokens as Array<Record<string, unknown>>)[0]!.revoked = 'no'), /revoked/);
    reject((d) => (d.revision = '7'), /revision/);
    reject((d) => ((d.source as Record<string, unknown>).epoch = 'xyz'), /epoch/);
    reject((d) => (d.tokens = {}), /tokens/);
  });
  test('the parser rejects duplicates (token id, subject, profile, bar)', () => {
    reject((d) => (d.tokens as unknown[]).push({ ...(d.tokens as Array<Record<string, unknown>>)[0] }), /duplicate/);
    reject(
      (d) => (d.subjects as unknown[]).push({ ...(d.subjects as Array<Record<string, unknown>>)[0] }),
      /duplicate/,
    );
    reject((d) => (d.profiles as unknown[]).push('dev'), /duplicate/);
    reject((d) => (d.barred as unknown[]).push({ ...(d.barred as Array<Record<string, unknown>>)[0] }), /duplicate/);
  });
  test('the parser rejects text that is not JSON, and a non-object', () => {
    expect(() => parseAdapterStore('{not json')).toThrow(McpCodecError);
    expect(() => parseAdapterStore('[]')).toThrow(McpCodecError);
    expect(() => parseAdapterStore('null')).toThrow(McpCodecError);
  });
  test('serializing invalid state throws instead of writing it', () => {
    const bad = store();
    bad.tokens[0]!.id = 'nope';
    expect(() => serializeAdapterStore(bad)).toThrow(McpCodecError);
  });
  test('an empty store round-trips', () => {
    const empty: McpAdapterStoreV1 = {
      version: 1,
      revision: 0,
      source: { epoch: 'f'.repeat(32), revision: 0 },
      tokens: [],
      subjects: [],
      profiles: [],
      barred: [],
    };
    const text = serializeAdapterStore(empty);
    expect(parseAdapterStore(text)).toEqual(empty);
  });
});

describe('adapter config codec', () => {
  const full: McpAdapterConfigV1 = {
    version: 1,
    resourceMetadataUrl: 'https://mcp.example.test/.well-known/oauth-protected-resource/mcp',
    oauth: {
      issuer: 'https://auth.example.test/application/o/hola-mcp/',
      audience: 'https://mcp.example.test/mcp',
      scope: 'hola:mcp',
      jwksUrl: 'http://172.20.0.5:9000/application/o/hola-mcp/jwks/',
      introspectionUrl: 'http://172.20.0.5:9000/application/o/introspect/',
      clientId: 'hola-mcp',
      introspectionCacheMs: 2000,
      introspectionTimeoutMs: 1500,
    },
  };

  test('canonical and round-trips, with and without the optional parts', () => {
    const text = serializeAdapterConfig(full);
    expect(Object.keys(JSON.parse(text))).toEqual(['version', 'resourceMetadataUrl', 'oauth']);
    expect(Object.keys(JSON.parse(text).oauth)).toEqual([
      'issuer',
      'audience',
      'scope',
      'jwksUrl',
      'introspectionUrl',
      'clientId',
      'introspectionCacheMs',
      'introspectionTimeoutMs',
    ]);
    expect(parseAdapterConfig(text)).toEqual(full);
    const bare = serializeAdapterConfig({ version: 1 });
    expect(bare).toBe('{\n  "version": 1\n}\n');
    expect(parseAdapterConfig(bare)).toEqual({ version: 1 });
  });
  test('rejects unknown keys, a wrong scope, out-of-range bounds and a non-URL', () => {
    type Doc = Record<string, unknown> & { oauth: Record<string, unknown> };
    const doc = () => JSON.parse(serializeAdapterConfig(full)) as Doc;
    const bad = (m: (d: Doc) => void) => {
      const d = doc();
      m(d);
      expect(() => parseAdapterConfig(JSON.stringify(d))).toThrow(McpCodecError);
    };
    bad((d) => (d.version = 2));
    bad((d) => (d.nope = 1));
    bad((d) => (d.oauth.nope = 1));
    bad((d) => (d.oauth.scope = 'other'));
    bad((d) => (d.oauth.introspectionCacheMs = 2001));
    bad((d) => (d.oauth.introspectionCacheMs = -1));
    bad((d) => (d.oauth.introspectionTimeoutMs = 499));
    bad((d) => (d.oauth.introspectionTimeoutMs = 3001));
    bad((d) => (d.oauth.jwksUrl = 'not a url'));
    bad((d) => (d.oauth.jwksUrl = 'ftp://x/y'));
    bad((d) => (d.resourceMetadataUrl = 'x'));
    bad((d) => delete d.oauth.clientId);
    bad((d) => (d.oauth.introspectionClientId = ''));
    bad((d) => (d.oauth.introspectionClientId = 7));
  });

  test('the introspection client id is optional: written after the client id when present, absent otherwise', () => {
    const withClient: McpAdapterConfigV1 = {
      ...full,
      oauth: { ...full.oauth!, introspectionClientId: 'hola-mcp-introspection' },
    };
    const text = serializeAdapterConfig(withClient);
    expect(Object.keys(JSON.parse(text).oauth)).toEqual([
      'issuer',
      'audience',
      'scope',
      'jwksUrl',
      'introspectionUrl',
      'clientId',
      'introspectionClientId',
      'introspectionCacheMs',
      'introspectionTimeoutMs',
    ]);
    expect(parseAdapterConfig(text)).toEqual(withClient);
    expect(parseAdapterConfig(serializeAdapterConfig(full)).oauth).not.toHaveProperty('introspectionClientId');
  });
});

describe('adapter usage codec', () => {
  const usage: McpAdapterUsageV1 = {
    version: 1,
    lastUsed: { bbbbbbbbbbbb: '2026-12-17T10:01:00Z', aaaaaaaaaaaa: '2026-12-17T10:00:00Z' },
  };
  test('canonical (sorted ids) and round-trips', () => {
    const text = serializeAdapterUsage(usage);
    expect(Object.keys(JSON.parse(text).lastUsed)).toEqual(['aaaaaaaaaaaa', 'bbbbbbbbbbbb']);
    expect(serializeAdapterUsage(parseAdapterUsage(text))).toBe(text);
  });
  test('rejects a bad id, a bad timestamp, an unknown key and a wrong version', () => {
    expect(() => parseAdapterUsage(JSON.stringify({ version: 1, lastUsed: { nope: T } }))).toThrow(McpCodecError);
    expect(() => parseAdapterUsage(JSON.stringify({ version: 1, lastUsed: { aaaaaaaaaaaa: 'x' } }))).toThrow(
      McpCodecError,
    );
    expect(() => parseAdapterUsage(JSON.stringify({ version: 1, lastUsed: {}, extra: 1 }))).toThrow(McpCodecError);
    expect(() => parseAdapterUsage(JSON.stringify({ version: 3, lastUsed: {} }))).toThrow(McpCodecError);
  });
});
