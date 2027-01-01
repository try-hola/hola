// Auth / SSO platform configuration (MVP pt2).
//
// Hola provisions per-app auth artifacts (OIDC clients, forward-auth providers,
// LDAP bind accounts) against an auth platform when a catalog app declares an
// `auth` block. Authentik is the default platform; the lightweight Authelia+LLDAP
// alternative is tracked in try-hola/hola#88 and would implement the same
// ProvisionerService contract behind a different `mode`.
//
// When `mode` is `none` the factory wires a no-op MockProvisionerService, so apps
// that declare `auth` simply deploy without auth wiring (and a warning is logged).

export type AuthBackendMode = 'none' | 'authentik';

export interface AuthConfig {
  /** Which auth platform Hola provisions against. */
  mode: AuthBackendMode;
  /**
   * Internal base URL the server uses to reach Authentik's API
   * (e.g. `http://authentik-server:9000`). No trailing slash.
   */
  authentikUrl?: string;
  /**
   * Browser-facing base URL of Authentik used to build OIDC issuer URLs
   * (e.g. `https://auth.example.com`). No trailing slash. Falls back to
   * `authentikUrl` when unset.
   */
  authentikPublicUrl?: string;
  /**
   * Long-lived scoped API token the provisioner authenticates with. If set, it's
   * used directly (operator pre-provisioned a least-privilege token). If unset,
   * the provisioner self-bootstraps one from `authentikBootstrapToken`.
   */
  authentikApiToken?: string;
  /**
   * Admin (akadmin) token used ONCE at startup to mint a scoped service-account
   * token, so day-to-day provisioning runs with least privilege rather than as
   * the superuser. Ignored when `authentikApiToken` is set.
   */
  authentikBootstrapToken?: string;
  /**
   * Opt-in (`HOLA_AUTHENTIK_RECONCILE_PINNED=1`): let Hola grant its permission set
   * to the account behind a pinned `authentikApiToken` even when that account is not
   * Hola's own `hola-provisioner` (requires `authentikBootstrapToken`). The grant is
   * membership of the `hola-provisioner` group, which carries the `hola-provisioner`
   * role that holds the set. Off by default: the set includes `change_user` and
   * `reset_user_password`, and Hola never takes the account out of the group.
   */
  reconcilePinnedAccount?: boolean;
  /**
   * Network timeout for ONE Authentik API call (`HOLA_AUTHENTIK_FETCH_TIMEOUT_MS`).
   * Idempotent calls that time out, or that Authentik answers with 429/502/503/504,
   * are retried with backoff (#775), so this bounds each attempt, not the whole call.
   */
  fetchTimeoutMs: number;
  /**
   * Network timeout for ONE attempt of a permission write: the POST that assigns
   * permissions to one of Hola's roles (`HOLA_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS`).
   * Authentik applies such a write one permission at a time, so it takes longer than
   * an ordinary call, and a write that runs past its bound is not repeated. Defaults
   * to {@link DEFAULT_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS} when absent.
   */
  permissionWriteTimeoutMs?: number;
  /**
   * How long lifecycle work that needs SSO waits for Authentik to answer before it
   * runs (`HOLA_AUTHENTIK_READY_TIMEOUT_MS`, #774). Past it, a re-apply restart of a
   * running app stays queued and keeps retrying; any other action fails, saying why.
   * Defaults to {@link DEFAULT_AUTHENTIK_READY_TIMEOUT_MS} when absent.
   */
  readyTimeoutMs?: number;
  /** LDAP outpost service host apps bind to (compose DNS name). */
  ldapHost: string;
  /** LDAP outpost port (3389 plain / 6636 TLS). */
  ldapPort: string;
  /** Base DN of the shared LDAP directory served by the outpost. */
  ldapBaseDn: string;
  /**
   * Optional: email of a named admin to provision at startup. When set, the
   * server ensures an Authentik user with this email exists, adds it to the
   * platform admin group, and (if they've never logged in) mints a one-time
   * recovery link they use to set their own password — so the operator signs in
   * as themselves instead of the generic `akadmin`.
   */
  adminEmail?: string;
  /** Optional username for the provisioned admin (defaults to the email local part). */
  adminUsername?: string;
  /** Optional display name for the provisioned admin. */
  adminName?: string;
}

/** Default bound on one attempt of a permission write: a bulk write, not an ordinary call. */
export const DEFAULT_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS = 60_000;

/** Default bound on the wait for Authentik to answer (#774): a restarting Authentik migrates first. */
export const DEFAULT_AUTHENTIK_READY_TIMEOUT_MS = 5 * 60 * 1000;

/** A non-negative integer of milliseconds from the environment, else `fallback`. */
function envMs(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw?.trim());
  return raw?.trim() && Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function stripTrailingSlash(url: string | undefined): string | undefined {
  if (!url) return undefined;
  return url.replace(/\/+$/, '');
}

export const defaultAuthConfig: AuthConfig = {
  mode: (process.env.HOLA_AUTH_MODE as AuthBackendMode) || 'none',
  authentikUrl: stripTrailingSlash(process.env.HOLA_AUTHENTIK_URL),
  authentikPublicUrl:
    stripTrailingSlash(process.env.HOLA_AUTHENTIK_PUBLIC_URL) || stripTrailingSlash(process.env.HOLA_AUTHENTIK_URL),
  authentikApiToken: process.env.HOLA_AUTHENTIK_API_TOKEN || undefined,
  authentikBootstrapToken: process.env.HOLA_AUTHENTIK_BOOTSTRAP_TOKEN || undefined,
  reconcilePinnedAccount: ['1', 'true'].includes(
    (process.env.HOLA_AUTHENTIK_RECONCILE_PINNED ?? '').trim().toLowerCase(),
  ),
  fetchTimeoutMs: Number(process.env.HOLA_AUTHENTIK_FETCH_TIMEOUT_MS) || 5000,
  // 0 would abort every write at once, so it means the default, as for fetchTimeoutMs.
  permissionWriteTimeoutMs:
    envMs(process.env.HOLA_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS, DEFAULT_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS) ||
    DEFAULT_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS,
  readyTimeoutMs: envMs(process.env.HOLA_AUTHENTIK_READY_TIMEOUT_MS, DEFAULT_AUTHENTIK_READY_TIMEOUT_MS),
  ldapHost: process.env.HOLA_AUTHENTIK_LDAP_HOST || 'authentik-ldap',
  ldapPort: process.env.HOLA_AUTHENTIK_LDAP_PORT || '3389',
  ldapBaseDn: process.env.HOLA_AUTHENTIK_LDAP_BASE_DN || 'dc=hola,dc=internal',
  adminEmail: process.env.HOLA_ADMIN_EMAIL?.trim() || undefined,
  adminUsername: process.env.HOLA_ADMIN_USERNAME?.trim() || undefined,
  adminName: process.env.HOLA_ADMIN_NAME?.trim() || undefined,
};

export function loadAuthConfig(): AuthConfig {
  return { ...defaultAuthConfig };
}

export const authConfig = loadAuthConfig();
