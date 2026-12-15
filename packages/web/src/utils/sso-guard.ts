/**
 * Authorization-storm guard for the OIDC login loop (hola#452, spec 016 US4).
 *
 * The loop: the IdP signs the user in, the SPA stores a valid token, but the
 * SERVER rejects it (e.g. it cannot fetch the IdP's keys over an untrusted
 * certificate). Every API call 401s, the guard drops to /login, /login
 * auto-redirects to the IdP, the IdP — which still has a session — answers
 * instantly, and round it goes, hammering the IdP's authorize endpoint.
 *
 * Two rules, kept in sessionStorage so they survive the redirect round-trip:
 *   1. A 401 within FRESH_LOGIN_WINDOW_MS of completing a sign-in is recorded
 *      as a rejection; while one is recorded the login screen never redirects
 *      on its own — it explains and offers "Try again".
 *   2. Independently, the login screen starts at most one automatic redirect per
 *      SSO_BACKOFF_MS, whatever the cause.
 */
export const SSO_LOGIN_AT_KEY = 'hola.sso.loginAt';
export const SSO_REJECTED_KEY = 'hola.sso.rejected';
export const SSO_AUTO_AT_KEY = 'hola.sso.autoAt';
export const FRESH_LOGIN_WINDOW_MS = 60_000;
export const SSO_BACKOFF_MS = 30_000;

function read(key: string): number | undefined {
  try {
    const v = window.sessionStorage.getItem(key);
    const n = v == null ? NaN : Number(v);
    return Number.isFinite(n) ? n : undefined;
  } catch { return undefined; }
}
function write(key: string, value: number): void {
  try { window.sessionStorage.setItem(key, String(value)); } catch { /* storage blocked */ }
}
function remove(key: string): void {
  try { window.sessionStorage.removeItem(key); } catch { /* storage blocked */ }
}

/** Call when an interactive sign-in has just completed. */
export function markFreshLogin(now = Date.now()): void {
  write(SSO_LOGIN_AT_KEY, now);
}

/**
 * Call on every 401. Returns true when it came right after a fresh sign-in,
 * i.e. the server rejected a token the IdP just issued.
 */
export function recordUnauthorized(now = Date.now()): boolean {
  const loginAt = read(SSO_LOGIN_AT_KEY);
  if (loginAt === undefined || now - loginAt > FRESH_LOGIN_WINDOW_MS) return false;
  remove(SSO_LOGIN_AT_KEY);
  write(SSO_REJECTED_KEY, now);
  return true;
}

/** When the server last rejected a fresh sign-in in this tab session, if ever. */
export function ssoRejectedAt(): number | undefined {
  return read(SSO_REJECTED_KEY);
}

/** The operator chose to try again (or a request succeeded): forget the rejection. */
export function clearSsoRejection(): void {
  remove(SSO_REJECTED_KEY);
}

/** May the login screen start a redirect on its own right now? */
export function mayAutoRedirect(now = Date.now()): boolean {
  if (ssoRejectedAt() !== undefined) return false;
  const last = read(SSO_AUTO_AT_KEY);
  return last === undefined || now - last >= SSO_BACKOFF_MS;
}

/** Record that the login screen started an automatic redirect. */
export function noteAutoRedirect(now = Date.now()): void {
  write(SSO_AUTO_AT_KEY, now);
}
