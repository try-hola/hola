/**
 * The adapter's decision (contracts/auth-adapter-extauthz.md § Decision table).
 *
 * `decide` is the unit under test: given the two credential headers and the
 * current readers of the Hola-written files, it returns the status, the
 * challenge, the reason code and, for a success, `{profile, principal}`. All
 * I/O (files, JWKS, introspection, the clock) arrives through `DecideDeps`, so
 * the table is exercised row by row without a network.
 *
 * Rules that are easy to lose:
 *  - a request that carries an `Origin` header is refused 403 before any
 *    credential is looked at (row 0): the MCP route serves no browser origin;
 *  - the principal and profile are NEVER taken from a request header;
 *  - a profile id absent from the store's `profiles` resolves to `none`, which
 *    no gateway rule grants, and `none` is never barred;
 *  - a Bearer value with the `hola_mcp_` prefix is never tried as a JWT;
 *  - an unknown id and a wrong secret get the same reason (no id oracle);
 *  - a failed re-read of the store is a 503 for BOTH credential kinds.
 */

import { createHash, timingSafeEqual } from 'node:crypto';

import { MCP_RESERVED_PROFILE_NONE, MCP_TOKEN, type McpAdapterConfigV1 } from '../services/core/mcp/types';
import type { IntrospectResult } from './introspection';
import type { JwtResult } from './jwt';
import type { StoreView } from './view';
import type { Watched } from './watched';

export interface DecideInput {
  /** The `authorization` request header, verbatim, when present. */
  authorization?: string;
  /** The `x-api-key` request header, verbatim, when present. */
  apiKey?: string;
  /** The `origin` request header, verbatim, when present (an empty value is present). */
  origin?: string;
}

export type DecisionError = 'invalid_token' | 'invalid_request' | 'temporarily_unavailable' | 'forbidden';

export interface Decision {
  status: 200 | 401 | 403 | 503;
  /** The reason code (absent on a success). Never carries token material. */
  reason?: string;
  /** The OAuth `error`; absent for a request with no credential at all. */
  error?: DecisionError;
  /** The `WWW-Authenticate` value (401 only). */
  challenge?: string;
  profile?: string;
  principal?: string;
  /** A Hola token's public id, when one was presented in a well-formed way. */
  tokenId?: string;
  via?: 'x-api-key' | 'bearer' | 'jwt';
}

export type OAuthSettings = NonNullable<McpAdapterConfigV1['oauth']>;

export interface DecideDeps {
  now(): Date;
  store(): Watched<StoreView>;
  config(): Watched<McpAdapterConfigV1>;
  verifyJwt(token: string, oauth: OAuthSettings): Promise<JwtResult>;
  introspect(token: string, oauth: OAuthSettings): Promise<IntrospectResult>;
}

const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]+)$/i;
const HOLA_PREFIX = 'hola_mcp_';
const ZERO_VERIFIER = Buffer.alloc(32);

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

function challengeFor(config: Watched<McpAdapterConfigV1>, error?: DecisionError): string {
  const params: string[] = [];
  const url = config.ok ? config.value.resourceMetadataUrl : undefined;
  if (url) params.push(`resource_metadata="${url}"`);
  if (error) params.push(`error="${error}"`);
  return params.length ? `Bearer ${params.join(', ')}` : 'Bearer';
}

function deny(
  config: Watched<McpAdapterConfigV1>,
  reason: string,
  error: DecisionError | undefined,
  extra: Partial<Decision> = {},
): Decision {
  return { status: 401, reason, ...(error ? { error } : {}), challenge: challengeFor(config, error), ...extra };
}

const unavailable = (reason: string, extra: Partial<Decision> = {}): Decision => ({
  status: 503,
  reason,
  error: 'temporarily_unavailable',
  ...extra,
});

/** The profile a verified principal gets: its own when the store knows it, else `none`. */
function resolveProfile(view: StoreView, wanted: string | undefined): string {
  return wanted !== undefined && view.profiles.has(wanted) ? wanted : MCP_RESERVED_PROFILE_NONE;
}

/** 6a / 14a: a barred profile gets 503 on its next request, before any policy sees it. */
function barred(view: StoreView, profile: string): boolean {
  return profile !== MCP_RESERVED_PROFILE_NONE && view.barred.has(profile);
}

function holaToken(deps: DecideDeps, token: string, via: 'x-api-key' | 'bearer'): Decision {
  const config = deps.config();
  const parsed = MCP_TOKEN.exec(token);
  if (!parsed) return deny(config, 'token-malformed', 'invalid_token', { via });
  const id = parsed[1]!;
  const secret = parsed[2]!;
  const loaded = deps.store();
  if (!loaded.ok) return unavailable(`token-store-unavailable:${loaded.code}`, { via });
  const view = loaded.value;
  const record = view.tokens.get(id);
  // Lookup by id, then a constant-time compare of sha256(secret) with the verifier. An unknown id still
  // pays for the hash and the compare, and gets the same reason as a wrong secret.
  const want = record ? Buffer.from(record.verifier.slice('sha256:'.length), 'hex') : ZERO_VERIFIER;
  const got = Buffer.from(sha256Hex(secret), 'hex');
  const matches = want.length === got.length && timingSafeEqual(want, got) && record !== undefined;
  if (!matches || !record) return deny(config, 'token-unknown', 'invalid_token', { via, tokenId: id });
  if (record.revoked) return deny(config, 'token-revoked', 'invalid_token', { via, tokenId: id });
  if (!(Date.parse(record.expiresAt) > deps.now().getTime()))
    return deny(config, 'token-expired', 'invalid_token', { via, tokenId: id });
  const profile = resolveProfile(view, record.profile);
  if (barred(view, profile)) return unavailable('withdrawal-pending', { via, tokenId: id, profile });
  return { status: 200, profile, principal: `token:${id}`, tokenId: id, via };
}

async function oauthToken(deps: DecideDeps, token: string): Promise<Decision> {
  const config = deps.config();
  const loaded = deps.store();
  if (!loaded.ok) return unavailable(`token-store-unavailable:${loaded.code}`, { via: 'jwt' });
  if (!config.ok) return unavailable('adapter-config-unavailable', { via: 'jwt' });
  const oauth = config.value.oauth;
  if (!oauth) return deny(config, 'oauth-unavailable', 'invalid_token', { via: 'jwt' });

  const verified = await deps.verifyJwt(token, oauth);
  if (!verified.ok) {
    if (verified.verdict === 'unavailable') return unavailable('jwks-unavailable', { via: 'jwt' });
    if (verified.verdict === 'not-access-token')
      return deny(config, 'not-an-access-token-or-missing-scope', 'invalid_token', { via: 'jwt' });
    return deny(config, `jwt-invalid:${verified.code}`, 'invalid_token', { via: 'jwt' });
  }

  const introspected = await deps.introspect(token, oauth);
  if (!introspected.ok) return unavailable('introspection-unavailable', { via: 'jwt' });
  if (!introspected.active) return deny(config, 'revoked-or-inactive', 'invalid_token', { via: 'jwt' });

  const hash = sha256Hex(verified.sub);
  const profile = resolveProfile(loaded.value, loaded.value.subjects.get(`sha256:${hash}`));
  const principal = `oauth:${hash.slice(0, 12)}`;
  if (barred(loaded.value, profile)) return unavailable('withdrawal-pending', { via: 'jwt', profile, principal });
  return { status: 200, profile, principal, via: 'jwt' };
}

/** Evaluate the decision table in order; the first matching row decides. */
export async function decide(input: DecideInput, deps: DecideDeps): Promise<Decision> {
  try {
    const { authorization, apiKey, origin } = input;
    // 0: the MCP Streamable HTTP transport requires a server to validate `Origin`, and no browser origin is
    // allowed on this route (plan R15). Decided from the header alone, before any credential, store or
    // Authentik read, so the answer is the same whatever the credential and nothing is recorded as used.
    if (origin !== undefined) return { status: 403, reason: 'origin-refused', error: 'forbidden' };
    // 1
    if (authorization !== undefined && apiKey !== undefined)
      return deny(deps.config(), 'ambiguous-credentials', 'invalid_request');
    // 2-6a
    if (apiKey !== undefined) return holaToken(deps, apiKey, 'x-api-key');
    // 7
    if (authorization === undefined) return deny(deps.config(), 'missing', undefined);
    // 8
    const bearer = BEARER.exec(authorization);
    if (!bearer) {
      // A `hola_mcp_` value that is not token68 is a malformed Hola token (row 2), not a malformed scheme.
      return /^Bearer +hola_mcp_/i.test(authorization)
        ? deny(deps.config(), 'token-malformed', 'invalid_token', { via: 'bearer' })
        : deny(deps.config(), 'malformed', 'invalid_token');
    }
    const token = bearer[1]!;
    if (token.startsWith(HOLA_PREFIX)) return holaToken(deps, token, 'bearer');
    // 8a-14a
    return await oauthToken(deps, token);
  } catch {
    return unavailable('adapter-error');
  }
}
