/**
 * CORS response headers (#890).
 *
 * With auth on, every API request must carry a credential, a header one is
 * never sent by a browser on its own, and the cookie one is held to the origin
 * rule in `origin-guard.ts`; so `Access-Control-Allow-Origin: *` exposes
 * nothing a page could not already read without the operator's key.
 *
 * With auth off (`HOLA_USE_AUTH=false`) there is no credential to stop a page on
 * another origin, so the API names only the dashboard's own origin(s): the
 * request's own host, `HOLA_DOMAIN` and `HOLA_TRUSTED_ORIGINS`, the same set the
 * origin guard trusts. Any other origin gets no `Access-Control-Allow-Origin`,
 * which a browser treats as a refusal to let the page read the response.
 */

import { configuredTrustedHosts, originIsTrusted } from './origin-guard';

export interface CorsInput {
  useAuth: boolean;
  /** The request's `Origin` header. */
  origin: string | null;
  /** The `Host` the request was addressed to. */
  host: string | null;
  trustedHosts: string[];
}

/** The `Access-Control-Allow-Origin` value for this request, or null for none. */
export function corsAllowOrigin(input: CorsInput): string | null {
  if (input.useAuth) return '*';
  if (!input.origin) return null;
  return originIsTrusted(input.origin, input.host, input.trustedHosts) ? input.origin : null;
}

function hostOfUrl(url: string): string | null {
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

/** Set the CORS headers for `req` on `headers`. */
export function applyCorsHeaders(
  req: Request,
  headers: Headers,
  useAuth: boolean,
  env: Record<string, string | undefined> = process.env,
): void {
  const allowOrigin = corsAllowOrigin({
    useAuth,
    origin: req.headers.get('origin'),
    host: req.headers.get('host') ?? hostOfUrl(req.url),
    trustedHosts: configuredTrustedHosts(env),
  });
  if (allowOrigin === null) headers.delete('access-control-allow-origin');
  else headers.set('access-control-allow-origin', allowOrigin);
  // The answer depends on the request's Origin unless it is `*`.
  if (allowOrigin !== '*') headers.append('vary', 'Origin');
  headers.set('access-control-allow-methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
  headers.set('access-control-allow-headers', 'content-type,authorization,x-request-id');
}
