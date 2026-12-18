/** Shared fixtures for the adapter tests: a store, a config, synthetic tokens (clearly fake), and `DecideDeps`. */
import { createHash } from 'node:crypto';

import type { DecideDeps, OAuthSettings } from '../../mcp-auth/decide';
import type { IntrospectResult } from '../../mcp-auth/introspection';
import type { JwtResult } from '../../mcp-auth/jwt';
import { indexStore, type StoreView } from '../../mcp-auth/view';
import type { Watched } from '../../mcp-auth/watched';
import type { McpAdapterConfigV1, McpAdapterStoreV1, McpStoreToken, Sha256Ref } from '../../services/core/mcp/types';

export const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');
export const NOW = new Date('2026-12-17T12:00:00Z');
export const RESOURCE_METADATA = 'https://mcp.example.test/.well-known/oauth-protected-resource/mcp';

/** A synthetic token: `hola_mcp_<id>_<secret>` with a fixed, obviously fake secret. */
export function fakeToken(idChar = 'a', secretChar = 'S'): { id: string; secret: string; token: string; verifier: Sha256Ref } {
  const id = `${idChar}bcdefghijkl`.slice(0, 12).replace(/[^a-z2-7]/g, 'a');
  const secret = `${secretChar}`.repeat(43);
  return { id, secret, token: `hola_mcp_${id}_${secret}`, verifier: `sha256:${sha256Hex(secret)}` };
}

export function tokenRecord(t: ReturnType<typeof fakeToken>, over: Partial<McpStoreToken> = {}): McpStoreToken {
  return { id: t.id, verifier: t.verifier, profile: 'dev', expiresAt: '2027-03-17T12:00:00Z', revoked: false, ...over };
}

export const SUB = '11111111-2222-4333-8444-555555555555';

export function storeDoc(over: Partial<McpAdapterStoreV1> = {}): McpAdapterStoreV1 {
  return {
    version: 1,
    revision: 7,
    source: { epoch: 'e'.repeat(32), revision: 3 },
    tokens: [tokenRecord(fakeToken())],
    subjects: [{ subject: `sha256:${sha256Hex(SUB)}`, profile: 'dev' }],
    profiles: ['dev', 'ops'],
    barred: [],
    ...over,
  };
}

export const OAUTH: OAuthSettings = {
  issuer: 'https://auth.example.test/application/o/hola-mcp/',
  audience: 'https://mcp.example.test/mcp',
  scope: 'hola:mcp',
  jwksUrl: 'http://172.20.0.5:9000/application/o/hola-mcp/jwks/',
  introspectionUrl: 'http://172.20.0.5:9000/application/o/introspect/',
  clientId: 'client-fake',
  introspectionCacheMs: 2000,
  introspectionTimeoutMs: 3000,
};

export function configDoc(over: Partial<McpAdapterConfigV1> = {}): McpAdapterConfigV1 {
  return { version: 1, resourceMetadataUrl: RESOURCE_METADATA, oauth: OAUTH, ...over };
}

export interface DepsOptions {
  store?: Watched<StoreView> | McpAdapterStoreV1;
  config?: Watched<McpAdapterConfigV1> | McpAdapterConfigV1;
  jwt?: JwtResult | ((token: string) => JwtResult | Promise<JwtResult>);
  introspect?: IntrospectResult | ((token: string) => IntrospectResult | Promise<IntrospectResult>);
  now?: Date;
}

export interface FakeDeps extends DecideDeps {
  calls: { jwt: string[]; introspect: string[] };
}

export function fakeDeps(o: DepsOptions = {}): FakeDeps {
  const calls = { jwt: [] as string[], introspect: [] as string[] };
  const store: Watched<StoreView> = o.store && 'ok' in o.store ? o.store : { ok: true, value: indexStore((o.store as McpAdapterStoreV1 | undefined) ?? storeDoc()) };
  const config: Watched<McpAdapterConfigV1> = o.config && 'ok' in o.config ? o.config : { ok: true, value: (o.config as McpAdapterConfigV1 | undefined) ?? configDoc() };
  const jwt = o.jwt ?? { ok: true as const, sub: SUB };
  const introspect = o.introspect ?? { ok: true as const, active: true };
  return {
    calls,
    now: () => o.now ?? NOW,
    store: () => store,
    config: () => config,
    verifyJwt: async (token) => {
      calls.jwt.push(token);
      return typeof jwt === 'function' ? jwt(token) : jwt;
    },
    introspect: async (token) => {
      calls.introspect.push(token);
      return typeof introspect === 'function' ? introspect(token) : introspect;
    },
  };
}

/** A JWT-shaped string that never validates (the verifier is faked in decide tests). */
export const FAKE_JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl';
