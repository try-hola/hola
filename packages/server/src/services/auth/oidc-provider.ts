/**
 * OIDC auth provider — validates dashboard access-token JWTs (ADR 0001 follow-up).
 *
 * The web dashboard runs an Authorization Code + PKCE flow against Authentik and
 * sends the resulting access token as `Authorization: Bearer <jwt>`. This provider
 * verifies that JWT against the IdP's published JWKS:
 *   - signature (RS256/ES256) via the issuer's discovery → jwks_uri
 *   - `iss` exact match + `exp`/`nbf` (enforced by jose)
 *   - audience: `aud` contains, or `azp`/`client_id` equals, the expected value
 *     (Authentik's access-token audience shape varies, so we accept either)
 *
 * Config is resolved per-call from resolveOidcConfig(), so the provider can be
 * registered once at startup and lights up when issuer/clientId become available
 * (e.g. after self-provisioning). When OIDC is disabled it fails closed, letting
 * the api-key provider handle the token instead.
 */

import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';

import { getLogger } from '../../lib/logger';
import { authConfig } from '../../config/auth';
import { resolveOidcConfig, type OidcConfig } from '../../config/oidc';
import { fetchJwksUri, isAbortTimeout, OIDC_FETCH_TIMEOUT_MS } from './oidc-discovery';
import type { AuthProvider, AuthResult, Principal } from './auth-service';

/**
 * Read-only capability set for authenticated-but-non-admin OIDC users.
 *
 * `read:secrets` is deliberately NOT in this list (F03). These users can read
 * every deployment's configuration, which is the point of a read-only
 * dashboard — but a configuration read used to carry each app's database
 * password, API token and encryption secret in plaintext, so "read-only" was
 * in practice full credential access to every installed app. The values are
 * now withheld at the response boundary from any principal lacking this
 * capability; `admin`'s `*` matches it, so an operator's own reads are
 * unchanged.
 *
 * Adding a capability here widens what every non-admin dashboard user may see
 * on a host whose IdP has no admin group configured (the fail-closed default),
 * so treat this list as a security boundary rather than a convenience. Exported
 * so a test can assert that boundary directly rather than by inference.
 */
export const READONLY_CAPABILITIES = ['read:system', 'read:deployments', 'read:logs', 'read:backups', 'read:catalog'];

/**
 * Sentinel for `HOLA_OIDC_ADMIN_GROUP` that opts every authenticated dashboard
 * user into admin — i.e. the IdP's own application-access policy is the sole
 * gate. This must be set EXPLICITLY: without it, a missing admin group fails
 * closed to read-only rather than silently granting admin to everyone.
 */
const ADMIN_GROUP_WILDCARD = '*';

interface OidcClaims extends JWTPayload {
  email?: string;
  name?: string;
  preferred_username?: string;
  given_name?: string;
  groups?: string[];
  azp?: string;
  client_id?: string;
}

/**
 * A discovery or key request that hit its timeout: `fetchJwksUri` wraps the
 * abort with a cause, and `jose` raises `ERR_JWKS_TIMEOUT` for the key set.
 */
function isProviderTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ((error as { code?: unknown }).code === 'ERR_JWKS_TIMEOUT') return true;
  return isAbortTimeout((error as { cause?: unknown }).cause);
}

export class OidcAuthProvider implements AuthProvider {
  readonly name = 'oidc';
  private logger = getLogger().child({ service: 'OidcAuthProvider' });

  // Cache a remote JWKS per issuer; createRemoteJWKSet handles its own key caching
  // and rotation. Keyed by jwks_uri so an issuer/config change rebuilds it.
  private jwksByUri = new Map<string, JWTVerifyGetKey>();
  // Cache discovered jwks_uri per issuer to avoid a discovery fetch on every token.
  private jwksUriByIssuer = new Map<string, string>();
  // Warn at most once when OIDC is enabled with no admin group (users fail closed
  // to read-only) — avoids logging on every token while still surfacing the gap.
  private warnedNoAdminGroup = false;
  private lastDiscoveryWarnAt = 0;

  /**
   * `internalUrl`: Authentik's in-stack address, used for discovery and keys
   * when the issuer is self-provisioned (#452). Defaults to HOLA_AUTHENTIK_URL.
   * `fetchTimeoutMs`: bound on each discovery and key request (#688); defaults
   * to {@link OIDC_FETCH_TIMEOUT_MS}.
   */
  constructor(
    private readonly opts: { internalUrl?: string; fetchTimeoutMs?: number } = { internalUrl: authConfig.authentikUrl },
  ) {}

  private get fetchTimeoutMs(): number {
    return this.opts.fetchTimeoutMs ?? OIDC_FETCH_TIMEOUT_MS;
  }

  /** Allow tests/config changes to drop cached discovery + key sets. */
  resetCache(): void {
    this.jwksByUri.clear();
    this.jwksUriByIssuer.clear();
    this.warnedNoAdminGroup = false;
  }

  async authenticate(token: string): Promise<AuthResult> {
    const cfg = resolveOidcConfig();
    if (!cfg.enabled || !cfg.issuer || !cfg.clientId) {
      return { success: false, error: 'OIDC not configured' };
    }
    // Cheap pre-filter: only compact JWTs (header.payload.signature) are ours.
    // Anything else (e.g. the admin API key) is left to other providers.
    if (token.split('.').length !== 3) {
      return { success: false, error: 'not a JWT' };
    }

    try {
      const jwks = await this.getJwks(cfg.issuer);
      const { payload } = await jwtVerify(token, jwks, { issuer: cfg.issuer });
      const claims = payload as OidcClaims;

      if (!this.audienceMatches(claims, cfg.audience ?? cfg.clientId)) {
        this.logger.warn('OIDC token audience mismatch', { aud: claims.aud, azp: claims.azp });
        return { success: false, error: 'token audience mismatch' };
      }

      return { success: true, principal: this.toPrincipal(claims, cfg) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The identity provider accepted the connection but did not answer in
      // time (#688): say that, rather than calling the token invalid.
      if (isProviderTimeout(error)) {
        if (Date.now() - this.lastDiscoveryWarnAt > 60_000) {
          this.lastDiscoveryWarnAt = Date.now();
          this.logger.warn(
            'The identity provider did not answer in time; dashboard sign-ins are rejected until it does',
            {
              error: message,
              timeoutMs: this.fetchTimeoutMs,
            },
          );
        }
        return { success: false, error: `identity provider did not respond within ${this.fetchTimeoutMs}ms` };
      }
      // The server cannot reach the provider's keys: EVERY token fails, so say
      // so loudly (at most once a minute) instead of at debug (#452).
      if (/OIDC discovery|jwks/i.test(message) && Date.now() - this.lastDiscoveryWarnAt > 60_000) {
        this.lastDiscoveryWarnAt = Date.now();
        this.logger.warn('Cannot fetch the identity provider keys; every dashboard sign-in will be rejected', {
          error: message,
        });
      }
      // Expired/invalid/wrong-issuer tokens land here; not an error worth raising.
      this.logger.debug('OIDC token verification failed', { error: message });
      return { success: false, error: 'invalid OIDC token' };
    }
  }

  hasCapability(principal: Principal, capability: string): boolean {
    return principal.capabilities.includes('*') || principal.capabilities.includes(capability);
  }

  async healthCheck(): Promise<boolean> {
    return resolveOidcConfig().enabled;
  }

  private async getJwks(issuer: string): Promise<JWTVerifyGetKey> {
    const jwksUri = await this.discoverJwksUri(issuer);
    let set = this.jwksByUri.get(jwksUri);
    if (!set) {
      set = createRemoteJWKSet(new URL(jwksUri), { timeoutDuration: this.fetchTimeoutMs });
      this.jwksByUri.set(jwksUri, set);
    }
    return set;
  }

  /** Resolve jwks_uri from the issuer's OIDC discovery document (cached). */
  private async discoverJwksUri(issuer: string): Promise<string> {
    const cached = this.jwksUriByIssuer.get(issuer);
    if (cached) return cached;

    // issuer is normalized to a trailing slash; the well-known path joins cleanly.
    // A self-provisioned issuer is fetched over Authentik's internal address
    // (#452); `iss` is still checked against the public issuer string.
    const { jwksUri } = await fetchJwksUri(issuer, {
      internalUrl: this.opts.internalUrl,
      selfProvisioned: !process.env.HOLA_OIDC_ISSUER,
      timeoutMs: this.fetchTimeoutMs,
    });

    this.jwksUriByIssuer.set(issuer, jwksUri);
    return jwksUri;
  }

  /** Accept the token if its audience, azp, or client_id names our client. */
  private audienceMatches(claims: OidcClaims, expected: string): boolean {
    const aud = claims.aud;
    if (typeof aud === 'string' && aud === expected) return true;
    if (Array.isArray(aud) && aud.includes(expected)) return true;
    if (claims.azp === expected) return true;
    if (claims.client_id === expected) return true;
    return false;
  }

  /**
   * Decide whether a verified principal is an admin. Fails closed: an admin
   * group must be configured (or the explicit `*` opt-in) for write access, so a
   * misconfigured/external IdP with no admin group yields read-only users rather
   * than granting admin to everyone who holds a valid token.
   */
  private resolveIsAdmin(groups: string[], cfg: OidcConfig): boolean {
    if (cfg.adminGroup === ADMIN_GROUP_WILDCARD) return true; // explicit "any authenticated user is admin"
    if (cfg.adminGroup) return groups.includes(cfg.adminGroup);
    if (!this.warnedNoAdminGroup) {
      this.warnedNoAdminGroup = true;
      this.logger.warn(
        'OIDC has no admin group configured; authenticated users are read-only. ' +
          'Set HOLA_OIDC_ADMIN_GROUP to a group name (or "*" to grant admin to every authenticated user).',
      );
    }
    return false;
  }

  private toPrincipal(claims: OidcClaims, cfg: OidcConfig): Principal {
    const groups = Array.isArray(claims.groups) ? claims.groups : [];
    const isAdmin = this.resolveIsAdmin(groups, cfg);
    const name = claims.name || claims.preferred_username || claims.given_name || claims.email || 'OIDC User';

    return {
      id: String(claims.sub ?? name),
      type: 'user',
      name,
      email: claims.email,
      ...(claims.preferred_username ? { username: claims.preferred_username } : {}),
      roles: isAdmin ? ['admin'] : ['user'],
      capabilities: isAdmin ? ['*'] : [...READONLY_CAPABILITIES],
      metadata: { provider: 'oidc', groups },
    };
  }
}

/** Factory mirroring createAdminApiKeyProvider for symmetric wiring. */
export function createOidcAuthProvider(): OidcAuthProvider {
  return new OidcAuthProvider();
}
