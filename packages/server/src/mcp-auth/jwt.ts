/**
 * OAuth access-token validation (plan D04-3): `jose` `jwtVerify` with a remote
 * JWKS taken ONLY from `config.json`, RS256 only (`none` and the HMAC family are
 * refused before any key is fetched), the exact issuer and audience, ZERO
 * leeway on `exp` and `nbf`, `exp`, `iat` and `sub` required, then the MCP scope.
 *
 * A token with no `scope` claim, or one that lacks `hola:mcp`, is not an access
 * token for this resource (an ID token, a dashboard token): rejected here.
 */

import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';

import type { OAuthSettings } from './decide';

export type JwtResult =
  | { ok: true; sub: string }
  | { ok: false; verdict: 'invalid'; code: string }
  | { ok: false; verdict: 'not-access-token' }
  | { ok: false; verdict: 'unavailable'; code: string };

export type JwtVerifier = (token: string, oauth: OAuthSettings) => Promise<JwtResult>;

/** A remote key set that fetches nothing the config did not name, and never follows a redirect. */
export function remoteKeySet(jwksUrl: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(jwksUrl), { timeoutDuration: 2000, cooldownDuration: 30_000, cacheMaxAge: 600_000 });
}

/** The key-set factory is injectable; the default builds one remote set per `jwksUrl` and reuses it while the URL is unchanged. */
export function createJwtVerifier(keySetFor: (jwksUrl: string) => JWTVerifyGetKey = remoteKeySet): JwtVerifier {
  let url: string | undefined;
  let keys: JWTVerifyGetKey | undefined;
  return async (token, oauth) => {
    if (!keys || url !== oauth.jwksUrl) {
      url = oauth.jwksUrl;
      keys = keySetFor(oauth.jwksUrl);
    }
    let payload;
    try {
      ({ payload } = await jwtVerify(token, keys, {
        algorithms: ['RS256'],
        issuer: oauth.issuer,
        audience: oauth.audience,
        clockTolerance: 0,
        requiredClaims: ['exp', 'iat', 'sub'],
      }));
    } catch (error) {
      return classify(error);
    }
    if (typeof payload.sub !== 'string' || payload.sub.length === 0) return { ok: false, verdict: 'invalid', code: 'ERR_JWT_CLAIM_VALIDATION_FAILED' };
    const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
    if (!scopes.includes(oauth.scope)) return { ok: false, verdict: 'not-access-token' };
    return { ok: true, sub: payload.sub };
  };
}

function classify(error: unknown): JwtResult {
  if (error instanceof errors.JWKSTimeout) return { ok: false, verdict: 'unavailable', code: error.code };
  if (error instanceof errors.JOSEError) {
    // A key set that answers something other than a key set (non-200, not JSON) is a dependency failure, not a bad token.
    if (error.code === 'ERR_JOSE_GENERIC') return { ok: false, verdict: 'unavailable', code: error.code };
    return { ok: false, verdict: 'invalid', code: error.code };
  }
  // Anything that is not a verification verdict (a network error from the key-set fetch) fails closed as unavailable.
  return { ok: false, verdict: 'unavailable', code: 'fetch' };
}
