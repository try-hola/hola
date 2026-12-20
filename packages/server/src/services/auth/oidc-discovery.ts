/**
 * Where the server fetches the identity provider's discovery document and keys
 * (spec 016, #452).
 *
 * The issuer is the browser-facing URL (`https://auth.<base>/application/o/…/`),
 * and that is what tokens carry in `iss`. On a LAN-only or self-signed stack the
 * server cannot fetch that URL: the certificate is not one it trusts (or the
 * name does not resolve inside the container), every token then fails
 * verification, every API call is a 401, and the dashboard used to loop
 * sign-in redirects until Authentik's database ran out of connections.
 *
 * When Hola provisioned the issuer itself (no `HOLA_OIDC_ISSUER` override) it
 * also knows Authentik's internal address (`HOLA_AUTHENTIK_URL`, e.g.
 * `http://authentik-server:9000`). The keys are the same on either address, so
 * fetch discovery and keys there. The `iss` check is untouched: it still
 * compares against the public issuer string. An explicit external issuer keeps
 * the public fetch — the server cannot know an internal route to someone
 * else's provider (see docs/GETTING_STARTED.md for `NODE_EXTRA_CA_CERTS`).
 */

export interface DiscoveryTarget {
  /** URL of the discovery document. */
  discoveryUrl: string;
  /** When set, a `jwks_uri` on `from` is rewritten onto `to`. */
  rewrite?: { from: string; to: string };
  /** Whether the internal route is used. */
  internal: boolean;
}

function origin(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

export function oidcDiscoveryTarget(
  issuer: string,
  opts: { internalUrl?: string; selfProvisioned: boolean },
): DiscoveryTarget {
  const publicUrl = `${issuer}.well-known/openid-configuration`;
  const pub = origin(issuer);
  const internal = opts.internalUrl ? origin(opts.internalUrl) : undefined;
  if (!opts.selfProvisioned || !pub || !internal || pub === internal) {
    return { discoveryUrl: publicUrl, internal: false };
  }
  const path = new URL(issuer).pathname;
  return {
    discoveryUrl: `${internal}${path}.well-known/openid-configuration`,
    rewrite: { from: pub, to: internal },
    internal: true,
  };
}

/** Apply the target's rewrite to a discovered `jwks_uri`. */
export function resolveJwksUri(jwksUri: string, target: DiscoveryTarget): string {
  if (!target.rewrite) return jwksUri;
  const o = origin(jwksUri);
  if (o !== target.rewrite.from) return jwksUri;
  const u = new URL(jwksUri);
  return `${target.rewrite.to}${u.pathname}${u.search}`;
}

/**
 * Fetch the discovery document for `issuer` and return the usable `jwks_uri`.
 * Throws with the URL that failed, so the cause is visible in the log and in
 * `hola doctor`.
 */
export async function fetchJwksUri(
  issuer: string,
  opts: { internalUrl?: string; selfProvisioned: boolean; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<{ jwksUri: string; target: DiscoveryTarget }> {
  const target = oidcDiscoveryTarget(issuer, opts);
  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(target.discoveryUrl, {
      headers: { Accept: 'application/json' },
      ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}),
    });
  } catch (e) {
    throw new Error(`OIDC discovery failed: ${e instanceof Error ? e.message : String(e)} (${target.discoveryUrl})`, {
      cause: e,
    });
  }
  if (!res.ok) throw new Error(`OIDC discovery failed: ${res.status} ${target.discoveryUrl}`);
  const doc = (await res.json()) as { jwks_uri?: string };
  if (!doc.jwks_uri) throw new Error(`OIDC discovery document has no jwks_uri (${target.discoveryUrl})`);
  return { jwksUri: resolveJwksUri(doc.jwks_uri, target), target };
}
