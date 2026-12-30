import type { AuthConfigResponse } from '@hola/shared';

/**
 * Fetching and classifying GET /api/auth/config (hola#814).
 *
 * Only a real configuration response may decide the login mode. Anything else
 * leaves the mode unknown and the dashboard keeps retrying, so a browser that
 * cannot reach the server never sees a login method the install does not use.
 *
 *  - `unreachable` — the request never got an answer from Hola: a network error,
 *    a timeout, or a 5xx / 408 / 429 (a proxy with no healthy upstream, or the
 *    server restarting).
 *  - `invalid` — something answered, but not with a configuration: another 4xx
 *    (the server never sends one for this public route, so it comes from a proxy
 *    in between, e.g. no matching route during an ingress change), or a 2xx body
 *    that is not JSON or does not carry a valid mode (a captive portal, a proxy
 *    error page). These are just as likely to clear up on their own, so they are
 *    retried on the same schedule; the dashboard only words them differently.
 */

export type AuthConfigProblem = 'unreachable' | 'invalid';

export type AuthConfigResult =
  { ok: true; config: AuthConfigResponse } | { ok: false; problem: AuthConfigProblem; detail: string };

/** Give up on one attempt after this long; a cut connection can otherwise hang for minutes. */
export const AUTH_CONFIG_TIMEOUT_MS = 10_000;
/** First automatic retry delay; doubles on each failure up to the cap. */
export const AUTH_CONFIG_RETRY_BASE_MS = 1_000;
export const AUTH_CONFIG_RETRY_MAX_MS = 30_000;

/** Delay before the next automatic attempt after `failures` failed ones (1-based). */
export function authConfigRetryDelayMs(failures: number): number {
  const exponent = Math.max(0, Math.min(failures - 1, 10));
  return Math.min(AUTH_CONFIG_RETRY_BASE_MS * 2 ** exponent, AUTH_CONFIG_RETRY_MAX_MS);
}

const MODES = new Set(['none', 'oidc', 'apikey']);

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

/** True when `body` is a configuration the dashboard can act on. */
export function isAuthConfigResponse(body: unknown): body is AuthConfigResponse {
  if (typeof body !== 'object' || body === null) return false;
  const { mode, oidc } = body as { mode?: unknown; oidc?: unknown };
  if (typeof mode !== 'string' || !MODES.has(mode)) return false;
  if (mode !== 'oidc') return true;
  // An OIDC answer is only usable with the client settings to run the flow.
  if (typeof oidc !== 'object' || oidc === null) return false;
  const o = oidc as Record<string, unknown>;
  return (
    isNonEmptyString(o.issuer) &&
    isNonEmptyString(o.clientId) &&
    isNonEmptyString(o.redirectUri) &&
    Array.isArray(o.scopes) &&
    o.scopes.every((s) => typeof s === 'string')
  );
}

function isTransientStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

/** One attempt at GET /api/auth/config. Never throws; `signal` aborts it (unmount). */
export async function loadAuthConfig(url: string, signal: AbortSignal): Promise<AuthConfigResult> {
  const attempt = new AbortController();
  const timer = setTimeout(() => attempt.abort(), AUTH_CONFIG_TIMEOUT_MS);
  const onAbort = () => {
    clearTimeout(timer);
    attempt.abort();
  };
  signal.addEventListener('abort', onAbort);
  // Settle on abort even if the fetch itself does not honour the signal.
  const aborted = new Promise<never>((_, reject) => {
    attempt.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  try {
    let res: Response;
    try {
      res = await Promise.race([fetch(url, { credentials: 'include', signal: attempt.signal }), aborted]);
    } catch {
      return { ok: false, problem: 'unreachable', detail: 'network error' };
    }
    if (!res.ok) {
      return {
        ok: false,
        problem: isTransientStatus(res.status) ? 'unreachable' : 'invalid',
        detail: `HTTP ${res.status}`,
      };
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return { ok: false, problem: 'invalid', detail: 'response was not JSON' };
    }
    if (!isAuthConfigResponse(body)) {
      return { ok: false, problem: 'invalid', detail: 'response did not name a valid sign-in mode' };
    }
    return { ok: true, config: body };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}
