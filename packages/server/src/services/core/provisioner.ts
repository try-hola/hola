/**
 * ProvisionerService — auth/SSO provisioning for deployed apps (MVP pt2).
 *
 * When a catalog app declares an `auth` block, Hola provisions the matching auth
 * artifacts on the operator's auth platform at deploy time and injects the
 * resulting settings into the app's environment, so SSO "just works" on first
 * boot — with no human in the auth UI. On uninstall the artifacts are torn down.
 *
 * The interface is platform-agnostic so the lightweight Authelia+LLDAP backend
 * (try-hola/hola#88) can implement the same contract later. The first backend is
 * Authentik, and PR1 fully implements only `native-oidc`; `forward-auth` and
 * `native-ldap` are part of the contract but throw "not implemented" until PR3/PR4.
 *
 * Provisioning is idempotent and keyed on `deploymentId` (stable across releases):
 * a re-deploy/rollback reuses the same OIDC client rather than creating a new one.
 */

import { randomBytes, randomUUID } from 'crypto';
import { getLogger } from '../../lib/logger';
import { ProvisioningError } from '../../middleware/error-mapping';
import {
  DEFAULT_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS,
  DEFAULT_AUTHENTIK_READY_TIMEOUT_MS,
  type AuthConfig,
} from '../../config/auth';
import { DEFAULT_ADMIN_GROUP } from '../../config/oidc';
import type { AuthMode, ProvisionedAuthRef, ForwardAuthMiddleware, OidcRoleClaimShape } from '@hola/shared';
import { APP_HOST_TOKEN } from '@hola/shared/compose-validate';
import type { ServiceHealth, HealthCheckable } from './types';
import type { NamedAdminIdentity } from '../auth/installer-identity';

export interface ProvisionInput {
  /** Stable key for the deployment — NEVER releaseId (rollback keeps the same client). */
  deploymentId: string;
  appName: string;
  mode: AuthMode;
  /** The app's external host (`{appName}.{baseDomain}`), used to build redirect/issuer URLs. */
  host: string;
  /** Existing provisioned ref (from deployment metadata) for idempotent re-provision. */
  existingRef?: ProvisionedAuthRef;
  oidc?: {
    redirectPath: string;
    scopes: string[];
    /** The app's expected env-var NAMES for each OIDC setting (optional — apps that
     *  configure OIDC via a setup command rather than env omit this). `redirectUri`
     *  is optional: apps that derive their own redirect URI from their base URL have
     *  no env var for the literal callback. `authUrl`/`tokenUrl`/`userinfoUrl` are
     *  for apps that need the IdP's explicit endpoints instead of discovery. */
    env?: {
      issuer: string;
      clientId: string;
      clientSecret: string;
      redirectUri?: string;
      authUrl?: string;
      tokenUrl?: string;
      userinfoUrl?: string;
    };
    /** Literal env injected only when OIDC is provisioned (enable flag, button label). */
    staticEnv?: Record<string, string>;
    /** Extra redirect URIs (beyond redirectPath) to register on the client. May
     *  contain the ${HOLA_APP_HOST} token or a non-http scheme (mobile callback). */
    extraRedirectUris?: string[];
    /** Admin-by-group via a scalar role claim (e.g. Immich's `immich_role`). The
     *  provisioner emits `claim`=`adminValue` for `adminGroup` members else
     *  `memberValue`, riding on `scope` (default `profile`). */
    roleClaim?: {
      claim: string;
      adminGroup?: string;
      adminValue?: string;
      memberValue?: string;
      scope?: string;
      shape?: OidcRoleClaimShape;
    };
  };
  ldap?: {
    env: { host: string; port: string; bindDn: string; bindPassword: string; baseDn: string };
  };
  forwardAuth?: { allowedGroups?: string[]; bypassPaths?: string[]; protectedBypassPaths?: string[] };
  /** Resolved plaintext value of the app's `auth.forwardAuth.bypassAuthPasswordEnv`
   *  secret, looked up by the caller from the deployment's active appEnv — only
   *  meaningful when `forwardAuth.protectedBypassPaths` is non-empty. */
  bypassAuthSecret?: string;
}

export interface ProvisionResult {
  /** Environment to inject, keyed by the app's expected var NAMES (empty if the app
   *  has no env mapping and is wired by a setup command instead). */
  env: Record<string, string>;
  /** Raw provisioned OIDC values, for post-deploy setup-command substitution. */
  credentials?: { clientId: string; clientSecret: string; issuer: string; redirectUri: string };
  /** Opaque handle to persist for idempotent re-provision and teardown. */
  ref: ProvisionedAuthRef;
  /** forward-auth only: descriptor the routing service attaches to the app's route. */
  middleware?: ForwardAuthMiddleware;
}

export interface DeprovisionInput {
  deploymentId: string;
  ref?: ProvisionedAuthRef;
  /**
   * For best-effort cleanup of a provisioning failure that threw before a `ref`
   * was persisted (#346 Defect 2): the app's name and DECLARED auth mode. Only
   * consulted when `ref` is absent — the backend reconstructs the deterministic
   * object names `provision()` would have used and removes whatever it finds, so
   * a mid-provision failure can't strand orphaned objects that uninstall could
   * otherwise never clean up.
   */
  appName?: string;
  mode?: AuthMode;
}

/** Input for provisioning the Hola dashboard's OWN OIDC client (not a deployed app). */
export interface PlatformOidcInput {
  /** The dashboard's external host (HOLA_DOMAIN), e.g. `app.example.com`. */
  host: string;
  /** Browser callback path the SPA handles, e.g. `/auth/callback`. */
  redirectPath: string;
  /** OIDC scopes to grant, e.g. ['openid','profile','email']. */
  scopes: string[];
}

/** The dashboard OIDC client details, read back for the server + SPA to use. */
export interface PlatformOidcResult {
  issuer: string;
  clientId: string;
  redirectUri: string;
  audience: string;
}

/** The named admin, as provisioned. `identity` is absent when none is configured. */
export interface BootstrapAdminResult {
  created: boolean;
  recoveryLink?: string;
  identity?: NamedAdminIdentity;
}

/** Outcome of {@link ProvisionerService.waitUntilReady}. */
export interface SsoReadiness {
  /** The auth backend answered (or there is no backend to wait for). */
  ready: boolean;
  /** What the wait was bounded by, in ms. */
  boundMs: number;
  /** Why the last probe did not count as an answer; set when `ready` is false. */
  detail?: string;
}

export interface WaitUntilReadyOptions {
  /** Upper bound on the wait; defaults to the backend's configured bound. `0` probes once. */
  timeoutMs?: number;
  /** Called once, the first time a probe finds the backend not answering. */
  onWaiting?: (detail: string) => void | Promise<void>;
}

export interface ProvisionerService extends HealthCheckable {
  provision(input: ProvisionInput): Promise<ProvisionResult>;
  /**
   * Wait, bounded, until the auth backend answers (#774). Lifecycle work that
   * provisions SSO calls this first, so work queued while the backend restarts
   * (an upgrade restarts Authentik next to the server) waits for it instead of
   * failing its first provisioning call. Never throws. Backends with nothing to
   * wait for resolve `ready` at once.
   */
  waitUntilReady(opts?: WaitUntilReadyOptions): Promise<SsoReadiness>;
  deprovision(input: DeprovisionInput): Promise<void>;
  /**
   * Synchronously assert this backend CAN provision `mode` for `appName`, with no
   * side effects. Lets the deploy path preflight an app's declared auth requirement
   * BEFORE any deployment record/job is created, so a mode that needs a backend
   * which isn't configured (e.g. `forward-auth` under `HOLA_AUTH_MODE=none`) is
   * rejected up front with a clear, actionable error — instead of tombstoning a
   * deployment in `error` state when provisioning throws inside the deploy job.
   * Backends with a real auth provider support every mode (no-op); the None
   * backend throws for the modes that need a backend.
   */
  assertCanProvisionAuthMode(mode: AuthMode, appName: string): void;
  /**
   * Idempotently ensure a PUBLIC (PKCE) OIDC client for the dashboard itself and
   * return its issuer/clientId. Stable across restarts (keyed on a fixed slug), so
   * re-running reuses the same client. The dashboard is a public SPA client, so no
   * client secret is issued.
   */
  provisionPlatformOidc(input: PlatformOidcInput): Promise<PlatformOidcResult>;
  /**
   * Idempotently ensure a platform-owned admin group exists and seed all current
   * superusers into it. Both the dashboard (HOLA_OIDC_ADMIN_GROUP) and catalog
   * apps (e.g. Gitea's `--admin-group`) can then map admin to one stable group
   * instead of a backend-specific one like Authentik's built-in "authentik Admins".
   */
  ensureAdminGroup(name: string): Promise<void>;
  /**
   * Provision a named admin user (from HOLA_ADMIN_EMAIL) into `adminGroup` and,
   * if they've never logged in, return a one-time recovery link to set their own
   * password — so the operator signs in as themselves, not the generic akadmin.
   * No-op when no admin email is configured.
   */
  ensureBootstrapAdmin(adminGroup: string): Promise<BootstrapAdminResult>;
  /**
   * Idempotently ensure the platform's shared LDAP directory exists — an LDAP
   * provider bound to an outpost — and return that outpost's API token.
   *
   * The token is what the `authentik-ldap` container authenticates with; without
   * it the outpost exits immediately and restart-loops. Creating the provider and
   * outpost used to be a manual one-time click-through in Authentik, which made
   * LDAP the only part of the stack that didn't come up on its own. Returning the
   * token here lets install/upgrade wire the container automatically.
   *
   * Stable identifiers make this safe to re-run: an existing provider/outpost is
   * reused and its current token returned, so an upgrade re-syncs a token that was
   * rotated or lost without disturbing a working directory.
   *
   * It also ensures the group (`hola-ldap-bind`, carrying a role that holds
   * directory search) that every app's LDAP bind account joins.
   */
  ensureLdapOutpost(): Promise<{ token: string; baseDn: string }>;
  /**
   * Idempotently ensure the platform's MCP OAuth resource (spec 002 slice 04): ONE public
   * provider/application `hola-mcp` (`sub_mode user_uuid`, per-provider issuer, 5-minute
   * access tokens, strict redirect URIs), the `hola:mcp` audience scope mapping, an S256
   * expression policy and the `hola-mcp-users` group policy. Drift is corrected and logged.
   * Returns the issuer, the public client id, and the client id and secret the adapter
   * introspects with: from Authentik 2025.12 the confidential `hola-mcp-introspection`
   * provider the MCP provider federates with, before it the MCP provider's own.
   */
  ensureMcpResource(input: McpResourceInput): Promise<McpResourceResult>;
  /** Add or remove a user (by Authentik user UUID) from the MCP access group. */
  setMcpAccess(userUuid: string, member: boolean): Promise<{ username?: string }>;
  /** Delete the user's access and refresh tokens issued to the MCP provider (FR-057). */
  deleteMcpAccessTokens(userUuid: string): Promise<void>;
  healthCheck(): Promise<ServiceHealth>;
}

export interface McpResourceInput {
  /** The canonical MCP URI `https://<HOLA_MCP_DOMAIN>/mcp`; becomes the token audience. */
  resource: string;
  /** Exact redirect URIs (strict matching, no patterns). */
  redirectUris: string[];
}

export interface McpResourceResult {
  issuer: string;
  applicationSlug: string;
  /** The public MCP client's id, the one MCP clients sign in with. */
  clientId: string;
  /** The client the adapter authenticates its introspection requests as. */
  introspectionClientId: string;
  introspectionClientSecret: string;
}

const MCP_APP_SLUG = 'hola-mcp';
/**
 * The confidential provider the auth adapter introspects MCP access tokens with.
 * Authentik 2025.12 stopped answering introspection requests authenticated as a public
 * client (`active: false` for every token), and lets a confidential provider introspect
 * another provider's tokens when that provider lists it in `jwt_federation_providers`.
 * It has no application, so none of its grants issues a token: it only introspects.
 */
const MCP_INTROSPECTION_PROVIDER = 'hola-mcp-introspection';
const MCP_GROUP = 'hola-mcp-users';
const MCP_AUDIENCE_MAPPING = 'hola-mcp-audience';
const MCP_PKCE_POLICY = 'hola-mcp-require-pkce-s256';
const MCP_GROUP_POLICY = 'hola-mcp-access-group';
const MCP_PKCE_EXPRESSION = [
  'ctx = request.context',
  'if ctx.get("oauth_grant_type") != "authorization_code":',
  '    ak_message("MCP clients must use the authorization code grant")',
  '    return False',
  'if not ctx.get("oauth_code_challenge") or ctx.get("oauth_code_challenge_method") != "S256":',
  '    ak_message("PKCE with S256 is required")',
  '    return False',
  'return True',
].join('\n');
const MCP_GROUP_EXPRESSION = `return ak_is_group_member(request.user, name="${MCP_GROUP}")`;

// Fixed identifiers for the dashboard's own OIDC client (stable → idempotent).
const DASHBOARD_SLUG = 'hola-dashboard';
const DASHBOARD_NAME = 'Hola Dashboard';

// ---------------------------------------------------------------------------
// Authentik REST backend
// ---------------------------------------------------------------------------

// Default flow slugs vary across Authentik versions, so we resolve by slug first
// and fall back to the first flow of the right designation (see resolveFlowPk).
const AUTHZ_FLOW_SLUG = 'default-provider-authorization-implicit-consent';
const INVALIDATION_FLOW_SLUG = 'default-provider-invalidation-flow';
// The LDAP outpost answers a bind by running the provider's `authorization_flow`
// (its "bind flow", served to the outpost as `bind_flow_slug`) with the bind DN's
// name and password, and it starts that flow unauthenticated. So the bind flow has
// to be an authentication flow. The authorization flows are
// `authentication: require_authenticated`, and Authentik refuses to plan one for an
// unauthenticated request ("Flow does not apply to current user."), so no bind
// through them can succeed.
const LDAP_BIND_FLOW_SLUG = 'default-authentication-flow';

// The OAuth2 grant types every provider Hola creates is used with: a browser sign-in
// (authorization code, with PKCE for public clients) and token refresh. Authentik
// 2026.5 added a per-provider `grant_types` list and refuses an authorization request
// whose grant type is not in it; a provider created through the API without the list
// gets an EMPTY one (only the admin UI preselects every type), so every sign-in to it
// would fail. Providers that existed before 2026.5 were given every type by its
// migration. Releases before 2026.5 ignore the field.
const OAUTH_GRANT_TYPES = ['authorization_code', 'refresh_token'];

/**
 * The `grant_types` PATCH that adds what Hola needs to an existing provider, or
 * nothing: when the provider already allows both, or when Authentik reports no
 * `grant_types` at all (a release before 2026.5, where every type is allowed).
 * Types an operator or the 2026.5 migration enabled are kept.
 */
function missingGrantTypes(current: unknown): { grant_types?: string[] } {
  if (!Array.isArray(current)) return {};
  const missing = OAUTH_GRANT_TYPES.filter((g) => !current.includes(g));
  return missing.length > 0 ? { grant_types: [...(current as string[]), ...missing] } : {};
}

/**
 * Whether a many-to-many list Authentik answered (`property_mappings`,
 * `jwt_federation_providers`, `grant_types`) holds exactly the wanted members, in any
 * order. Authentik serializes these relations from an unordered query (neither the
 * relation nor the related model declares an ordering), so the same members can come
 * back in another order from one read to the next; only membership is configuration.
 * An extra or a missing member is still a difference.
 */
export function sameMembers(actual: unknown, wanted: ReadonlyArray<string | number>): boolean {
  if (!Array.isArray(actual) || actual.length !== wanted.length) return false;
  const have = new Set<unknown>(actual);
  const want = new Set<unknown>(wanted);
  return have.size === want.size && [...want].every((member) => have.has(member));
}

/** The provider fields that are many-to-many relations, compared by {@link sameMembers}. */
const UNORDERED_PROVIDER_LISTS: ReadonlySet<string> = new Set(['property_mappings', 'jwt_federation_providers']);

/**
 * Whether a provider's `redirect_uris` (as Authentik answers them) are exactly the wanted
 * sign-in redirects, entry by entry and in order. Authentik 2026.x adds a
 * `redirect_uri_type` to every entry, `authorization` unless it is a logout URI; an entry
 * without the field (releases before it) is an authorization redirect. Any other
 * difference (URL, matching mode, a logout entry, an unknown field) is drift.
 */
export function sameAuthorizationRedirects(
  actual: unknown,
  wanted: ReadonlyArray<{ matching_mode: string; url: string }>,
): boolean {
  if (!Array.isArray(actual) || actual.length !== wanted.length) return false;
  return actual.every((entry: unknown, i) => {
    if (typeof entry !== 'object' || entry === null) return false;
    const { matching_mode, url, redirect_uri_type, ...rest } = entry as Record<string, unknown>;
    return (
      Object.keys(rest).length === 0 &&
      matching_mode === wanted[i]!.matching_mode &&
      url === wanted[i]!.url &&
      (redirect_uri_type === undefined || redirect_uri_type === 'authorization')
    );
  });
}

/**
 * The row whose `name` equals `name` ignoring case, preferring one spelled exactly the same.
 * Name filters are only a way to narrow the list: the match is always made here.
 */
function byName<T extends { name?: string }>(rows: readonly T[], name: string): T | undefined {
  const folded = name.toLowerCase();
  return rows.find((r) => r.name === name) ?? rows.find((r) => r.name?.toLowerCase() === folded);
}

/**
 * The name filter each provider list declares, in Authentik 2025.10 and 2026.11 alike:
 * the OAuth2 list has only an exact `name`; the proxy and LDAP lists have only
 * `name__iexact`. An undeclared filter is silently ignored and returns the whole list.
 */
/** The outpost Authentik runs in its server process, where forward-auth providers are attached. */
const EMBEDDED_OUTPOST_NAME = 'authentik Embedded Outpost';

const PROVIDER_NAME_FILTER = { oauth2: 'name', proxy: 'name__iexact', ldap: 'name__iexact' } as const;

// Scoped service account Hola self-bootstraps so provisioning runs with least
// privilege instead of as the akadmin superuser.
const PROVISIONER_USERNAME = 'hola-provisioner';
const PROVISIONER_TOKEN_ID = 'hola-provisioner-token';

// Fixed identifiers for the platform's shared LDAP directory (stable → idempotent).
const LDAP_PROVIDER_NAME = 'hola-ldap';
const LDAP_OUTPOST_NAME = 'hola-ldap';
const LDAP_APP_SLUG = 'hola-ldap';
const LDAP_APP_NAME = 'Hola LDAP Directory';

// The provisioner account holds PROVISIONER_PERMISSIONS through a role: role
// `hola-provisioner` holds the set, group `hola-provisioner` carries the role, and
// the account is a member of the group. Authentik 2025.12 removed direct user
// grants (`assigned_by_users`); a role reached through a group works on 2025.10
// and on every later release, so the same calls serve both.
const PROVISIONER_ROLE = 'hola-provisioner';
const PROVISIONER_GROUP = 'hola-provisioner';

// LDAP bind accounts search the directory the same way: group `hola-ldap-bind`
// carries role `hola-ldap-search`, which holds the one permission they need.
const LDAP_BIND_GROUP = 'hola-ldap-bind';
const LDAP_SEARCH_ROLE = 'hola-ldap-search';
const LDAP_SEARCH_PERMISSIONS = ['authentik_providers_ldap.search_full_directory'];
/** Where provisionLdap creates bind accounts (usernames `hola-<app>-<suffix>-ldap`). */
const LDAP_BIND_ACCOUNT_PATH = 'goauthentik.io/outposts/ldap';

// Global (model-level) permissions the provisioner needs — just enough to manage
// providers/applications/users/outposts and read flows/scope mappings. NOT superuser,
// and no right to grant permissions: the role and its grants are made with the
// admin bootstrap token, and the account only adds LDAP bind accounts to a group.
export const PROVISIONER_PERMISSIONS: readonly string[] = [
  'authentik_providers_oauth2.add_oauth2provider',
  'authentik_providers_oauth2.view_oauth2provider',
  'authentik_providers_oauth2.change_oauth2provider',
  'authentik_providers_oauth2.delete_oauth2provider',
  'authentik_providers_proxy.add_proxyprovider',
  'authentik_providers_proxy.view_proxyprovider',
  'authentik_providers_proxy.change_proxyprovider',
  'authentik_providers_proxy.delete_proxyprovider',
  'authentik_providers_ldap.add_ldapprovider',
  'authentik_providers_ldap.view_ldapprovider',
  'authentik_core.add_application',
  'authentik_core.view_application',
  'authentik_core.change_application',
  'authentik_core.delete_application',
  'authentik_core.add_user',
  'authentik_core.view_user',
  'authentik_core.change_user',
  'authentik_core.delete_user',
  'authentik_core.reset_user_password',
  // Manage the platform admin group (create + seed superusers into it).
  'authentik_core.add_group',
  'authentik_core.view_group',
  'authentik_core.change_group',
  // Bind a recovery flow to the default brand so a named admin can be sent a
  // one-time password-setup link at bootstrap.
  'authentik_brands.view_brand',
  'authentik_brands.change_brand',
  'authentik_core.view_propertymapping',
  // Create/update a custom OAuth2 scope mapping for admin-by-group role claims
  // (e.g. Immich's immich_role). view_scopemapping is the typed-endpoint read perm.
  'authentik_providers_oauth2.add_scopemapping',
  'authentik_providers_oauth2.change_scopemapping',
  'authentik_providers_oauth2.view_scopemapping',
  'authentik_outposts.view_outpost',
  'authentik_outposts.change_outpost',
  'authentik_flows.view_flow',
  // Create a recovery flow (Authentik ships none) reusing the password-change
  // stages, so a named admin can be sent a one-time password-setup link.
  'authentik_flows.add_flow',
  'authentik_flows.view_flowstagebinding',
  'authentik_flows.add_flowstagebinding',
  // Read stages (stages/all) so the recovery flow can append the built-in Login
  // stage — setting a password then signs the operator in automatically.
  'authentik_flows.view_stage',
  // Read certificate-keypairs to pick a signing key for the dashboard and per-app
  // OIDC clients (RS256 id_tokens + a populated JWKS).
  'authentik_crypto.view_certificatekeypair',
  // Forward-auth group restriction (reconcileForwardAuthGroups): list an
  // application's bindings (GET), bind a group (POST) and unbind a group no longer
  // declared (DELETE). Bindings are never PATCHed, so change_policybinding is
  // deliberately not granted.
  'authentik_policies.view_policybinding',
  'authentik_policies.add_policybinding',
  'authentik_policies.delete_policybinding',
  // MCP OAuth resource (spec 002 slice 04): the S256 and group expression policies.
  // Add/remove a user to/from the MCP access group (POST groups/<pk>/add_user|remove_user),
  // and add each new LDAP bind account to the hola-ldap-bind group.
  'authentik_core.add_user_to_group',
  'authentik_core.remove_user_from_group',
  'authentik_policies_expression.add_expressionpolicy',
  'authentik_policies_expression.view_expressionpolicy',
  'authentik_policies_expression.change_expressionpolicy',
];

const PINNED_RECONCILE_RETRY_MS = 30_000;

/** Page size of the read of a role's permissions: one page holds the whole set (Authentik pages by `next`). */
const ROLE_PERMISSION_PAGE_SIZE = 100;

/** A group that carries one of Hola's roles: its pk and its members' pks. */
interface RoleGroup {
  pk: string;
  users: number[];
}

/** The subset of PROVISIONER_PERMISSIONS the group-binding calls need (named in diagnostics). */
const POLICY_BINDING_PERMISSIONS = PROVISIONER_PERMISSIONS.filter((p) => p.startsWith('authentik_policies.'));

/** Sanitize a string into an Authentik slug (lowercase, alnum + hyphen). */
function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
}

/**
 * The unique, stable disambiguator of a deployment id. Deployment ids are
 * `<app-slug>-<random-suffix>` (see `makeDeploymentId` in deployment.ts) where
 * the entropy is the LAST hyphen-delimited segment. Naming Authentik objects off
 * this suffix keeps them unique per install.
 *
 * Do NOT use `deploymentId.slice(0, 8)` here: for `webtop-1c3379a4` that returns
 * `webtop-1` (the app slug plus a single hex char), so two installs of the same
 * app collide whenever their random suffixes share a first character — Authentik
 * rejects the duplicate provider name and the deploy tombstones as `error`
 * before any container starts (#346).
 */
function deploymentSuffix(deploymentId: string): string {
  const idx = deploymentId.lastIndexOf('-');
  return idx >= 0 ? deploymentId.slice(idx + 1) : deploymentId;
}

/**
 * Build the Authentik `redirect_uris` list: the primary URI (from redirectPath)
 * plus any manifest-declared extras, with the `${HOLA_APP_HOST}` token expanded
 * to the app's public host. Extras may be full https URLs or a non-http scheme
 * (e.g. a mobile callback `app.immich:///oauth-callback`). De-duplicated; all
 * registered with strict matching. A manifest with no extras yields exactly the
 * single strict URI Hola has always emitted.
 */
function buildRedirectUris(
  host: string,
  primary: string,
  extras?: string[],
): Array<{ matching_mode: 'strict'; url: string }> {
  const urls = [primary, ...(extras ?? []).map((u) => u.replaceAll(APP_HOST_TOKEN, host))];
  const seen = new Set<string>();
  const deduped = urls.filter((u) => (seen.has(u) ? false : (seen.add(u), true)));
  return deduped.map((url) => ({ matching_mode: 'strict', url }));
}

/**
 * Retry policy for Authentik calls (#775). A freshly restarted Authentik, or one
 * serving several concurrent starts, answers slowly or with a gateway error for a
 * while; one longer timeout would still fail under concurrency, so an IDEMPOTENT
 * call is retried with exponential backoff instead. Each attempt keeps its own
 * `fetchTimeoutMs` bound.
 */
const AUTHENTIK_MAX_ATTEMPTS = 4;
const AUTHENTIK_RETRY_BASE_MS = 1000;
/** Statuses that mean "not now" rather than "no": overload and gateway errors. */
const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504]);
/** Readiness polling (#774): starts at 1 s, doubles, capped at 10 s. */
const READY_POLL_MIN_MS = 1000;
const READY_POLL_MAX_MS = 10_000;
/** Authentik's unauthenticated readiness endpoint: 204 once its database and cache answer. */
const AUTHENTIK_READY_PATH = '/-/health/ready/';
/** The largest page Authentik serves (its default `pagination_max_page_size`), and a bound on pages read. */
const AUTHENTIK_LIST_PAGE_SIZE = 100;
const AUTHENTIK_MAX_LIST_PAGES = 50;

/**
 * POSTs that are safe to repeat: they set a state rather than create an object
 * (assigning permissions, adding or removing a group member, setting a password
 * to the same value). Every other POST creates something, so a retry after an
 * ambiguous failure (a timeout, a 502 from a proxy that may have forwarded it)
 * could create it twice. Those are never retried: the lookups in front of them
 * make the next attempt of the whole action find what an earlier one created.
 */
const IDEMPOTENT_POST_PATHS: readonly RegExp[] = [
  /^\/api\/v3\/rbac\/permissions\/assigned_by_roles\/[^/]+\/assign\/$/,
  /^\/api\/v3\/core\/groups\/[^/]+\/(add_user|remove_user)\/$/,
  /^\/api\/v3\/core\/users\/\d+\/set_password\/$/,
];

/** Whether repeating `method path` with the same body leaves Authentik as one call would (#775). */
export function isIdempotentAuthentikCall(method: string, path: string): boolean {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'PUT' || m === 'PATCH' || m === 'DELETE') return true;
  if (m !== 'POST') return false;
  const pathname = path.split('?')[0];
  return IDEMPOTENT_POST_PATHS.some((re) => re.test(pathname));
}

/**
 * Authentik's answer to a `?managed=<value>` filter naming a value no object carries
 * (a django-filter choice filter): 400 with a body keyed by the `managed` field.
 */
function isUnknownManagedChoice(error: unknown): boolean {
  if (!(error instanceof ProvisioningError)) return false;
  const details = error.details as { status?: number; body?: string } | undefined;
  if (details?.status !== 400 || typeof details.body !== 'string') return false;
  try {
    const parsed: unknown = JSON.parse(details.body);
    return typeof parsed === 'object' && parsed !== null && 'managed' in parsed;
  } catch {
    return false;
  }
}

/**
 * Failures a later attempt of the same call may not see (a timeout, a refused
 * connection, a 429/502/503/504). A set rather than a ProvisioningError subclass:
 * this module and the error module import each other, so a class extending the
 * import at load time would see it uninitialised.
 */
const transientFailures = new WeakSet<Error>();

/** One failed Authentik call, marked transient when a retry may succeed. */
function authentikCallError(message: string, details: unknown, transient: boolean): ProvisioningError {
  const error = new ProvisioningError(message, details);
  if (transient) transientFailures.add(error);
  return error;
}

/** Clock and randomness the Authentik backend uses, injectable so tests never sleep. */
export interface AuthentikProvisionerDeps {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

export class RealAuthentikProvisionerService implements ProvisionerService {
  private logger = getLogger().child({ service: 'RealAuthentikProvisionerService' });
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(
    private config: AuthConfig,
    deps: AuthentikProvisionerDeps = {},
  ) {
    this.sleepFn = deps.sleep;
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
  }

  async healthCheck(): Promise<ServiceHealth> {
    try {
      // A health read reports the state now; retrying would only delay the answer.
      await this.request(await this.getApiToken(), 'GET', '/api/v3/admin/version/', undefined, { retry: false });
      return { healthy: true, lastCheck: new Date() };
    } catch (error) {
      return { healthy: false, lastCheck: new Date(), error: error instanceof Error ? error.message : String(error) };
    }
  }

  async waitUntilReady(opts: WaitUntilReadyOptions = {}): Promise<SsoReadiness> {
    const boundMs = opts.timeoutMs ?? this.config.readyTimeoutMs ?? DEFAULT_AUTHENTIK_READY_TIMEOUT_MS;
    const start = this.now();
    let delay = READY_POLL_MIN_MS;
    let notified = false;
    for (;;) {
      const notReady = await this.probeReady();
      if (notReady === undefined) return { ready: true, boundMs };
      if (!notified) {
        notified = true;
        await opts.onWaiting?.(notReady);
      }
      const elapsed = this.now() - start;
      if (elapsed >= boundMs) return { ready: false, boundMs, detail: notReady };
      await this.sleep(Math.min(delay, boundMs - elapsed));
      delay = Math.min(delay * 2, READY_POLL_MAX_MS);
    }
  }

  /** In-flight readiness probe, shared by every concurrent waiter. */
  private readyProbe?: Promise<string | undefined>;

  /** `undefined` when Authentik answers; otherwise why it does not count as an answer. */
  private probeReady(): Promise<string | undefined> {
    this.readyProbe ??= this.probeReadyOnce().finally(() => {
      this.readyProbe = undefined;
    });
    return this.readyProbe;
  }

  private async probeReadyOnce(): Promise<string | undefined> {
    // Without a URL there is nothing to wait for; provisioning reports the gap itself.
    if (!this.config.authentikUrl) return undefined;
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), this.config.fetchTimeoutMs);
    try {
      const res = await fetch(`${this.config.authentikUrl}${AUTHENTIK_READY_PATH}`, {
        method: 'GET',
        signal: controller.signal,
      });
      await res.text().catch(() => '');
      // Any other answer (204, or 404 from an Authentik without the endpoint) is
      // an answer: the provisioning calls report a real error themselves.
      if (res.status >= 500 || res.status === 429) return `Authentik answered ${res.status}`;
      return undefined;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return `Authentik did not answer within ${this.config.fetchTimeoutMs} ms`;
      }
      return `Authentik is unreachable: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      clearTimeout(tid);
    }
  }

  assertCanProvisionAuthMode(mode: AuthMode, appName: string): void {
    // Authentik backs every supported mode.
    void mode;
    void appName;
  }

  async provision(input: ProvisionInput): Promise<ProvisionResult> {
    switch (input.mode) {
      case 'native-oidc':
        return this.provisionOidc(input);
      case 'forward-auth':
        return this.provisionForwardAuth(input);
      case 'native-ldap':
        return this.provisionLdap(input);
      case 'none':
        return { env: {}, ref: { mode: 'none' } };
      default:
        throw new ProvisioningError(`unknown auth mode '${String(input.mode)}'`);
    }
  }

  async deprovision(input: DeprovisionInput): Promise<void> {
    const ref = input.ref;
    if (!ref) {
      // No persisted ref: provisioning may have created Authentik objects and then
      // thrown before the ref was recorded (#346 Defect 2). Best-effort clean them
      // up by their deterministic names so uninstall isn't left with orphans.
      if (input.appName && input.mode && input.mode !== 'none') {
        await this.deprovisionByName(input.deploymentId, input.appName, input.mode);
      }
      return;
    }
    if (ref.mode === 'native-oidc') {
      // Delete the application first (it points at the provider), then the provider.
      if (ref.applicationSlug) {
        await this.apiDeleteIgnoreMissing(`/api/v3/core/applications/${encodeURIComponent(ref.applicationSlug)}/`);
      }
      if (ref.providerPk != null) {
        await this.apiDeleteIgnoreMissing(`/api/v3/providers/oauth2/${ref.providerPk}/`);
      }
      this.logger.info('Deprovisioned OIDC client', { deploymentId: input.deploymentId, providerPk: ref.providerPk });
      return;
    }
    if (ref.mode === 'forward-auth') {
      // Detach from the outpost first, then delete the application and provider.
      if (ref.outpostPk != null && ref.providerPk != null) {
        await this.removeProviderFromOutpost(ref.outpostPk, ref.providerPk);
      }
      if (ref.applicationSlug) {
        await this.apiDeleteIgnoreMissing(`/api/v3/core/applications/${encodeURIComponent(ref.applicationSlug)}/`);
      }
      if (ref.providerPk != null) {
        await this.apiDeleteIgnoreMissing(`/api/v3/providers/proxy/${ref.providerPk}/`);
      }
      this.logger.info('Deprovisioned forward-auth provider', {
        deploymentId: input.deploymentId,
        providerPk: ref.providerPk,
      });
      return;
    }
    if (ref.mode === 'native-ldap') {
      if (ref.bindAccountPk != null) {
        await this.apiDeleteIgnoreMissing(`/api/v3/core/users/${ref.bindAccountPk}/`);
      }
      this.logger.info('Deprovisioned LDAP bind account', {
        deploymentId: input.deploymentId,
        bindAccountPk: ref.bindAccountPk,
      });
    }
  }

  /**
   * Best-effort teardown of Authentik objects by their DETERMINISTIC names, for a
   * deployment whose provisioning threw before persisting a ref (#346 Defect 2).
   * Reconstructs the exact names `provision*` would have used (from the deployment
   * id's unique suffix) and deletes whatever exists. Tolerant of missing objects.
   */
  private async deprovisionByName(deploymentId: string, appName: string, mode: AuthMode): Promise<void> {
    const suffix = deploymentSuffix(deploymentId);
    const providerName = `hola-${appName}-${suffix}`;
    const slug = slugify(providerName);

    if (mode === 'native-oidc') {
      await this.apiDeleteIgnoreMissing(`/api/v3/core/applications/${encodeURIComponent(slug)}/`);
      const pk = await this.findProviderPkByName('oauth2', providerName);
      if (pk != null) await this.apiDeleteIgnoreMissing(`/api/v3/providers/oauth2/${pk}/`);
      this.logger.info('Best-effort deprovisioned OIDC client by name', { deploymentId, providerName, providerPk: pk });
      return;
    }
    if (mode === 'forward-auth') {
      const pk = await this.findProviderPkByName('proxy', providerName);
      if (pk != null) {
        const outpostPk = await this.findEmbeddedOutpostPk();
        if (outpostPk != null) await this.removeProviderFromOutpost(outpostPk, pk);
      }
      await this.apiDeleteIgnoreMissing(`/api/v3/core/applications/${encodeURIComponent(slug)}/`);
      if (pk != null) await this.apiDeleteIgnoreMissing(`/api/v3/providers/proxy/${pk}/`);
      this.logger.info('Best-effort deprovisioned forward-auth provider by name', {
        deploymentId,
        providerName,
        providerPk: pk,
      });
      return;
    }
    if (mode === 'native-ldap') {
      const username = slugify(`hola-${appName}-${suffix}-ldap`);
      const pk = await this.findUserPkByUsername(username);
      if (pk != null) await this.apiDeleteIgnoreMissing(`/api/v3/core/users/${pk}/`);
      this.logger.info('Best-effort deprovisioned LDAP bind account by name', {
        deploymentId,
        username,
        bindAccountPk: pk,
      });
    }
  }

  /** Look up a provider pk by its exact name, or undefined if none/unreadable. */
  private async findProviderPkByName(kind: 'oauth2' | 'proxy', name: string): Promise<number | undefined> {
    try {
      const list = await this.listAll<{ pk: number; name: string }>(
        `/api/v3/providers/${kind}/?${PROVIDER_NAME_FILTER[kind]}=${encodeURIComponent(name)}`,
      );
      return byName(list, name)?.pk;
    } catch (error) {
      this.logger.warn('Failed to look up provider by name; skipping', {
        kind,
        name,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /** Look up a user pk by its exact username, or undefined if none/unreadable. */
  private async findUserPkByUsername(username: string): Promise<number | undefined> {
    try {
      const list = await this.api<{ results?: Array<{ pk: number; username: string }> }>(
        'GET',
        `/api/v3/core/users/?username=${encodeURIComponent(username)}`,
      );
      return list.results?.find((u) => u.username === username)?.pk;
    } catch (error) {
      this.logger.warn('Failed to look up user by username; skipping', {
        username,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /** The embedded outpost's pk, or undefined if not found/unreadable. */
  private async findEmbeddedOutpostPk(): Promise<number | undefined> {
    try {
      const list = await this.listAll<{ pk: number; name?: string }>(
        `/api/v3/outposts/instances/?name__iexact=${encodeURIComponent(EMBEDDED_OUTPOST_NAME)}`,
      );
      return byName(list, EMBEDDED_OUTPOST_NAME)?.pk;
    } catch (error) {
      this.logger.warn('Failed to look up embedded outpost; skipping detach', {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  // ---- native-oidc -------------------------------------------------------

  private async provisionOidc(input: ProvisionInput): Promise<ProvisionResult> {
    const oidc = input.oidc;
    if (!oidc) throw new ProvisioningError('native-oidc requires an oidc config block');

    const redirectUri = `https://${input.host}${oidc.redirectPath}`;
    const redirectUris = buildRedirectUris(input.host, redirectUri, oidc.extraRedirectUris);
    const slug = slugify(`hola-${input.appName}-${deploymentSuffix(input.deploymentId)}`);

    // Idempotent re-provision: reuse the existing client, refresh its redirect URIs.
    const existing = input.existingRef;
    if (existing && existing.mode === 'native-oidc' && existing.providerPk != null) {
      const provider = await this.api<AuthentikOAuth2Provider>(
        'GET',
        `/api/v3/providers/oauth2/${existing.providerPk}/`,
      );
      const reuseSlug = existing.applicationSlug ?? slug;
      // Self-heal on every redeploy: re-resolve the standard scope mappings and the
      // role-claim mapping and (re)attach them. An app first provisioned during a
      // transient scope-listing failure (empty property_mappings) would otherwise
      // stay permanently degraded — the dashboard path already self-heals this way.
      // Union with what's already attached so a transient re-failure can't wipe a
      // provider's mappings, and mappings we don't manage aren't dropped.
      const [scopePks, roleClaimPk, signingKey] = await Promise.all([
        this.resolveScopeMappingPks(oidc.scopes),
        this.ensureRoleClaimMapping(oidc.roleClaim, reuseSlug, oidc.scopes),
        this.resolveSigningKeyPk(),
      ]);
      const desired = new Set<string>([...(provider.property_mappings ?? []), ...scopePks]);
      if (roleClaimPk) desired.add(roleClaimPk);
      // (Re)attach an asymmetric signing key so ID tokens are RS256-signed and the
      // provider publishes a populated JWKS — a client first provisioned before this
      // fix (or during a transient crypto-listing failure) would otherwise stay on
      // Authentik's HS256 default with an empty JWKS, which breaks JWKS-verifying
      // OIDC clients (authlib et al.) at id_token validation.
      await this.api('PATCH', `/api/v3/providers/oauth2/${existing.providerPk}/`, {
        redirect_uris: redirectUris,
        property_mappings: [...desired],
        ...(signingKey ? { signing_key: signingKey } : {}),
        ...missingGrantTypes(provider.grant_types),
      });
      this.logger.info('Reused existing OIDC client', {
        deploymentId: input.deploymentId,
        providerPk: existing.providerPk,
      });
      return {
        env: this.oidcEnv(oidc, provider.client_id, provider.client_secret, redirectUri, reuseSlug),
        credentials: {
          clientId: provider.client_id,
          clientSecret: provider.client_secret,
          issuer: this.issuerUrl(reuseSlug),
          redirectUri,
        },
        ref: existing,
      };
    }

    // Fresh provision: pre-generate credentials so injection needs no read-back.
    const clientId = randomUUID();
    const clientSecret = randomBytes(32).toString('hex');

    const [authFlow, invalidationFlow, propertyMappings, roleClaimPk, signingKey] = await Promise.all([
      this.resolveFlowPk(AUTHZ_FLOW_SLUG, 'authorization'),
      this.resolveFlowPk(INVALIDATION_FLOW_SLUG, 'invalidation'),
      this.resolveScopeMappingPks(oidc.scopes),
      this.ensureRoleClaimMapping(oidc.roleClaim, slug, oidc.scopes),
      this.resolveSigningKeyPk(),
    ]);
    // Attach the admin-by-group role claim alongside the standard scope mappings.
    const allMappings = roleClaimPk ? [...propertyMappings, roleClaimPk] : propertyMappings;

    // Attach an asymmetric signing key so ID tokens are RS256-signed and the provider
    // publishes a populated JWKS. Without it Authentik defaults to HS256 with an empty
    // JWKS, and standards-compliant OIDC clients that verify the id_token via JWKS
    // (e.g. authlib — Hangar) fail with `KeyError: 'keys'`. Mirrors the dashboard path.
    const provider = await this.api<AuthentikOAuth2Provider>('POST', '/api/v3/providers/oauth2/', {
      name: `hola-${input.appName}-${deploymentSuffix(input.deploymentId)}`,
      authorization_flow: authFlow,
      invalidation_flow: invalidationFlow,
      client_type: 'confidential',
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uris: redirectUris,
      property_mappings: allMappings,
      sub_mode: 'hashed_user_id',
      grant_types: OAUTH_GRANT_TYPES,
      ...(signingKey ? { signing_key: signingKey } : {}),
    });

    // Create the application; roll back the provider if that fails so we never
    // leave a half-provisioned orphan.
    try {
      await this.api('POST', '/api/v3/core/applications/', {
        name: `${input.appName} (${deploymentSuffix(input.deploymentId)})`,
        slug,
        provider: provider.pk,
        meta_launch_url: `https://${input.host}/`,
      });
    } catch (error) {
      await this.apiDeleteIgnoreMissing(`/api/v3/providers/oauth2/${provider.pk}/`);
      throw new ProvisioningError('failed to create Authentik application', error);
    }

    this.logger.info('Provisioned OIDC client', { deploymentId: input.deploymentId, providerPk: provider.pk, slug });

    return {
      env: this.oidcEnv(oidc, clientId, clientSecret, redirectUri, slug),
      credentials: { clientId, clientSecret, issuer: this.issuerUrl(slug), redirectUri },
      ref: { mode: 'native-oidc', providerPk: provider.pk, applicationSlug: slug, clientId },
    };
  }

  private issuerUrl(slug: string): string {
    return `${this.oauthBase()}/application/o/${slug}/`;
  }

  // ---- platform (dashboard) OIDC ----------------------------------------

  async provisionPlatformOidc(input: PlatformOidcInput): Promise<PlatformOidcResult> {
    const redirectUri = `https://${input.host}${input.redirectPath}`;
    const issuer = this.issuerUrl(DASHBOARD_SLUG);

    // Idempotent: if the dashboard application already exists, reuse its provider
    // (keeping a stable client_id across restarts) and just refresh the redirect URI.
    const existing = await this.findApplication(DASHBOARD_SLUG);
    if (existing?.provider != null) {
      const provider = await this.api<AuthentikOAuth2Provider>('GET', `/api/v3/providers/oauth2/${existing.provider}/`);
      // Self-heal on every startup: refresh the redirect URI, and (re)attach the
      // scope mappings + signing key so a client created before a permission/config
      // fix converges without manual deletion.
      const [propertyMappings, signingKey] = await Promise.all([
        this.resolveScopeMappingPks(input.scopes),
        this.resolveSigningKeyPk(),
      ]);
      await this.api('PATCH', `/api/v3/providers/oauth2/${existing.provider}/`, {
        redirect_uris: [{ matching_mode: 'strict', url: redirectUri }],
        ...(propertyMappings.length ? { property_mappings: propertyMappings } : {}),
        ...(signingKey ? { signing_key: signingKey } : {}),
        ...missingGrantTypes(provider.grant_types),
      });
      this.logger.info('Reused dashboard OIDC client', { clientId: provider.client_id });
      return { issuer, clientId: provider.client_id, redirectUri, audience: provider.client_id };
    }

    // Fresh provision: a PUBLIC client (PKCE, no usable secret) with an asymmetric
    // signing key so access tokens are verifiable JWTs (RS256) via JWKS.
    const clientId = randomUUID();
    const [authFlow, invalidationFlow, propertyMappings, signingKey] = await Promise.all([
      this.resolveFlowPk(AUTHZ_FLOW_SLUG, 'authorization'),
      this.resolveFlowPk(INVALIDATION_FLOW_SLUG, 'invalidation'),
      this.resolveScopeMappingPks(input.scopes),
      this.resolveSigningKeyPk(),
    ]);

    const provider = await this.api<AuthentikOAuth2Provider>('POST', '/api/v3/providers/oauth2/', {
      name: DASHBOARD_NAME,
      authorization_flow: authFlow,
      invalidation_flow: invalidationFlow,
      client_type: 'public',
      client_id: clientId,
      redirect_uris: [{ matching_mode: 'strict', url: redirectUri }],
      property_mappings: propertyMappings,
      sub_mode: 'hashed_user_id',
      grant_types: OAUTH_GRANT_TYPES,
      ...(signingKey ? { signing_key: signingKey } : {}),
    });

    try {
      await this.api('POST', '/api/v3/core/applications/', {
        name: DASHBOARD_NAME,
        slug: DASHBOARD_SLUG,
        provider: provider.pk,
        meta_launch_url: `https://${input.host}/`,
      });
    } catch (error) {
      await this.apiDeleteIgnoreMissing(`/api/v3/providers/oauth2/${provider.pk}/`);
      throw new ProvisioningError('failed to create dashboard Authentik application', error);
    }

    this.logger.info('Provisioned dashboard OIDC client', { clientId, providerPk: provider.pk });
    return { issuer, clientId, redirectUri, audience: clientId };
  }

  /** Look up an application by slug, returning null when absent (404). */
  private async findApplication(slug: string): Promise<{ provider: number | null } | null> {
    try {
      return await this.api<{ provider: number | null }>(
        'GET',
        `/api/v3/core/applications/${encodeURIComponent(slug)}/`,
      );
    } catch (error) {
      const status = error instanceof ProvisioningError ? (error.details as { status?: number })?.status : undefined;
      if (status === 404) return null;
      throw error;
    }
  }

  /** Pick a certificate-keypair to sign tokens with (Authentik ships a default). */
  private async resolveSigningKeyPk(): Promise<string | undefined> {
    try {
      const res = await this.api<{ results: Array<{ pk: string }> }>(
        'GET',
        '/api/v3/crypto/certificatekeypairs/?has_key=true&ordering=name',
      );
      return res.results?.[0]?.pk;
    } catch (error) {
      this.logger.warn(
        'Could not resolve a signing key for the OIDC client; id_tokens may fall back to HS256 with an empty JWKS',
        {
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return undefined;
    }
  }

  // ---- MCP OAuth resource (spec 002 slice 04) ----------------------------

  async ensureMcpResource(input: McpResourceInput): Promise<McpResourceResult> {
    const issuer = this.issuerUrl(MCP_APP_SLUG);
    const [authFlow, invalidationFlow, signingKey, standard, groupPk, federatedIntrospection] = await Promise.all([
      this.resolveFlowPk(AUTHZ_FLOW_SLUG, 'authorization'),
      this.resolveFlowPk(INVALIDATION_FLOW_SLUG, 'invalidation'),
      this.resolveSigningKeyPk(),
      this.resolveScopeMappingPks(['openid', 'email', 'profile']),
      this.ensureNamedGroup(MCP_GROUP),
      this.introspectsThroughFederation(),
    ]);
    void groupPk;
    const introspector = await this.ensureMcpIntrospectionProvider(authFlow, invalidationFlow);
    const audience = await this.ensureScopeMappingByName(
      MCP_AUDIENCE_MAPPING,
      'hola:mcp',
      `return {"aud": ${JSON.stringify(input.resource)}}`,
    );
    const desired = {
      name: MCP_APP_SLUG,
      authorization_flow: authFlow,
      invalidation_flow: invalidationFlow,
      client_type: 'public',
      redirect_uris: input.redirectUris.map((url) => ({ matching_mode: 'strict', url })),
      property_mappings: [...standard, audience],
      sub_mode: 'user_uuid',
      issuer_mode: 'per_provider',
      access_token_validity: 'minutes=5',
      include_claims_in_id_token: true,
      // Exactly the introspection client: any other provider listed here could introspect
      // MCP tokens, and its JWTs would be accepted for this provider's federated grants.
      jwt_federation_providers: [introspector.pk],
      ...(signingKey ? { signing_key: signingKey } : {}),
    };

    // The application list is filtered by the caller's own policy access, so an app that denies
    // the provisioner would look absent and be re-created (400): look it up by slug, never list it.
    let application = await this.findMcpApplication();
    let provider: AuthentikOAuth2Provider;
    if (application?.provider != null) {
      provider = await this.api<AuthentikOAuth2Provider>('GET', `/api/v3/providers/oauth2/${application.provider}/`);
      const actual = provider as unknown as Record<string, unknown>;
      const drift = (Object.keys(desired) as Array<keyof typeof desired>).filter((k) => {
        if (k === 'redirect_uris') return !sameAuthorizationRedirects(actual.redirect_uris, desired.redirect_uris);
        if (UNORDERED_PROVIDER_LISTS.has(k)) return !sameMembers(actual[k], desired[k] as Array<string | number>);
        return JSON.stringify(actual[k]) !== JSON.stringify(desired[k]);
      });
      // Exactly the two grant types (in any order), where Authentik has the setting (2026.5+).
      const grants = provider.grant_types;
      const grantDrift = Array.isArray(grants) && !sameMembers(grants, OAUTH_GRANT_TYPES);
      if (drift.length > 0 || grantDrift) {
        await this.api('PATCH', `/api/v3/providers/oauth2/${application.provider}/`, {
          ...desired,
          ...(grantDrift ? { grant_types: OAUTH_GRANT_TYPES } : {}),
        });
        this.logger.warn('MCP OAuth provider drifted; corrected', {
          fields: grantDrift ? [...drift, 'grant_types'] : drift,
        });
      }
    } else {
      provider = await this.api<AuthentikOAuth2Provider>('POST', '/api/v3/providers/oauth2/', {
        ...desired,
        grant_types: OAUTH_GRANT_TYPES,
        client_id: randomUUID(),
      });
      try {
        application = await this.api<{ pk: string; provider: number | null; policy_engine_mode?: string }>(
          'POST',
          '/api/v3/core/applications/',
          {
            name: 'Hola MCP',
            slug: MCP_APP_SLUG,
            provider: provider.pk,
            policy_engine_mode: 'all',
          },
        );
      } catch (error) {
        await this.apiDeleteIgnoreMissing(`/api/v3/providers/oauth2/${provider.pk}/`);
        throw new ProvisioningError('failed to create the MCP Authentik application', error);
      }
    }
    if (application.policy_engine_mode !== 'all') {
      await this.api('PATCH', `/api/v3/core/applications/${MCP_APP_SLUG}/`, { policy_engine_mode: 'all' });
      if (application.policy_engine_mode !== undefined)
        this.logger.warn('MCP application policy mode drifted; corrected');
    }

    const pkce = await this.ensureExpressionPolicy(MCP_PKCE_POLICY, MCP_PKCE_EXPRESSION);
    const access = await this.ensureExpressionPolicy(MCP_GROUP_POLICY, MCP_GROUP_EXPRESSION);
    await this.ensurePolicyBinding(application.pk, access, 0);
    await this.ensurePolicyBinding(application.pk, pkce, 1);

    const introspection = federatedIntrospection ? introspector : provider;
    if (!introspection.client_id || !introspection.client_secret) {
      throw new ProvisioningError('Authentik did not return the MCP introspection client credentials');
    }
    this.logger.info('Ensured MCP OAuth resource', {
      clientId: provider.client_id,
      introspectionClientId: introspection.client_id,
    });
    return {
      issuer,
      applicationSlug: MCP_APP_SLUG,
      clientId: provider.client_id,
      introspectionClientId: introspection.client_id,
      introspectionClientSecret: introspection.client_secret,
    };
  }

  /**
   * Whether Authentik answers the MCP provider's introspection only through a federated
   * confidential provider. Authentik 2025.12 refuses introspection authenticated as a
   * public client and added cross-provider introspection for federated providers in the
   * same release; 2025.10 introspects a token only for the provider that issued it, so
   * there the public MCP provider's own credentials stay the ones that work.
   */
  private async introspectsThroughFederation(): Promise<boolean> {
    const version = (await this.api<{ version_current?: unknown }>('GET', '/api/v3/admin/version/')).version_current;
    const release = typeof version === 'string' ? /^(\d{4})\.(\d{1,2})\./.exec(version) : null;
    if (!release) {
      throw new ProvisioningError(`Authentik reported an unrecognised version: ${JSON.stringify(version)}`);
    }
    const [year, minor] = [Number(release[1]), Number(release[2])];
    return year > 2025 || (year === 2025 && minor >= 12);
  }

  /**
   * Ensure the confidential introspection provider ({@link MCP_INTROSPECTION_PROVIDER}):
   * no application, no redirect URIs, no scope mappings. Found by its exact name; its
   * client type is restored if changed, and an application attached to it is a refusal,
   * since that would let it issue tokens the MCP provider accepts through federation.
   */
  private async ensureMcpIntrospectionProvider(
    authFlow: string,
    invalidationFlow: string,
  ): Promise<AuthentikOAuth2Provider> {
    type Listed = AuthentikOAuth2Provider & {
      name?: string;
      client_type?: string;
      assigned_application_slug?: string | null;
    };
    const found = byName(
      await this.listAll<Listed>(
        `/api/v3/providers/oauth2/?${PROVIDER_NAME_FILTER.oauth2}=${encodeURIComponent(MCP_INTROSPECTION_PROVIDER)}`,
      ),
      MCP_INTROSPECTION_PROVIDER,
    );
    if (!found) {
      return this.api<AuthentikOAuth2Provider>('POST', '/api/v3/providers/oauth2/', {
        name: MCP_INTROSPECTION_PROVIDER,
        authorization_flow: authFlow,
        invalidation_flow: invalidationFlow,
        client_type: 'confidential',
        client_id: randomUUID(),
        redirect_uris: [],
        property_mappings: [],
      });
    }
    if (found.assigned_application_slug) {
      throw new ProvisioningError(
        `The Authentik provider ${MCP_INTROSPECTION_PROVIDER} is assigned to the application ` +
          `${found.assigned_application_slug}; it must have none`,
      );
    }
    const provider = await this.api<Listed>('GET', `/api/v3/providers/oauth2/${found.pk}/`);
    if (provider.client_type !== 'confidential') {
      this.logger.warn('MCP introspection provider drifted; corrected', { fields: ['client_type'] });
      return this.api<AuthentikOAuth2Provider>('PATCH', `/api/v3/providers/oauth2/${found.pk}/`, {
        client_type: 'confidential',
      });
    }
    return provider;
  }

  private async findMcpApplication(): Promise<{
    pk: string;
    provider: number | null;
    policy_engine_mode?: string;
  } | null> {
    try {
      return await this.api('GET', `/api/v3/core/applications/${MCP_APP_SLUG}/`);
    } catch (error) {
      const status = error instanceof ProvisioningError ? (error.details as { status?: number })?.status : undefined;
      if (status === 404) return null;
      throw error;
    }
  }

  private async ensureNamedGroup(name: string): Promise<string> {
    const found = (
      await this.api<{ results: Array<{ pk: string; name: string }> }>(
        'GET',
        `/api/v3/core/groups/?name=${encodeURIComponent(name)}`,
      )
    ).results?.find((g) => g.name === name);
    if (found) return found.pk;
    return (await this.api<{ pk: string }>('POST', '/api/v3/core/groups/', { name })).pk;
  }

  /**
   * Looked up by NAME on the polymorphic endpoint: `?managed=` only accepts existing values (hola#730).
   * That endpoint answers with the base mapping serializer, which has no `scope_name`, so the
   * mapping found there is read back from the typed scope endpoint before it is compared: judged
   * on the list entry alone it would look drifted on every run and be rewritten each time.
   */
  private async ensureScopeMappingByName(name: string, scopeName: string, expression: string): Promise<string> {
    const listed = (
      await this.api<{ results: Array<{ pk: string; name: string }> }>(
        'GET',
        `/api/v3/propertymappings/all/?name=${encodeURIComponent(name)}`,
      )
    ).results?.find((m) => m.name === name);
    const body = { name, scope_name: scopeName, expression };
    if (!listed) return (await this.api<{ pk: string }>('POST', '/api/v3/propertymappings/provider/scope/', body)).pk;
    const found = await this.api<{ pk: string; expression?: string; scope_name?: string }>(
      'GET',
      `/api/v3/propertymappings/provider/scope/${listed.pk}/`,
    );
    if (found.expression !== expression || found.scope_name !== scopeName) {
      await this.api('PATCH', `/api/v3/propertymappings/provider/scope/${listed.pk}/`, body);
      this.logger.warn('MCP scope mapping drifted; corrected', { name });
    }
    return listed.pk;
  }

  private async ensureExpressionPolicy(name: string, expression: string): Promise<string> {
    const found = (
      await this.api<{ results: Array<{ pk: string; name: string; expression?: string }> }>(
        'GET',
        `/api/v3/policies/expression/?name=${encodeURIComponent(name)}`,
      )
    ).results?.find((p) => p.name === name);
    if (!found)
      return (
        await this.api<{ pk: string }>('POST', '/api/v3/policies/expression/', {
          name,
          expression,
          execution_logging: true,
        })
      ).pk;
    if (found.expression !== expression) {
      await this.api('PATCH', `/api/v3/policies/expression/${found.pk}/`, { expression });
      this.logger.warn('MCP policy drifted; corrected', { name });
    }
    return found.pk;
  }

  private async ensurePolicyBinding(target: string, policy: string, order: number): Promise<void> {
    const existing = await this.listAll<{ policy: string | null }>(
      `/api/v3/policies/bindings/?target=${encodeURIComponent(target)}`,
    );
    if (existing.some((b) => b.policy === policy)) return;
    await this.api('POST', '/api/v3/policies/bindings/', {
      target,
      policy,
      order,
      enabled: true,
      negate: false,
      timeout: 30,
    });
  }

  private async findUserByUuid(userUuid: string): Promise<{ pk: number; username?: string }> {
    const res = await this.api<{ results: Array<{ pk: number; uuid?: string; username?: string }> }>(
      'GET',
      `/api/v3/core/users/?uuid=${encodeURIComponent(userUuid)}`,
    );
    const user = res.results?.find((u) => u.uuid?.toLowerCase() === userUuid.toLowerCase());
    if (!user) throw new ProvisioningError('Authentik user not found for the MCP binding');
    return user;
  }

  async setMcpAccess(userUuid: string, member: boolean): Promise<{ username?: string }> {
    const user = await this.findUserByUuid(userUuid);
    const group = await this.ensureNamedGroup(MCP_GROUP);
    await this.api('POST', `/api/v3/core/groups/${group}/${member ? 'add_user' : 'remove_user'}/`, { pk: user.pk });
    return user.username ? { username: user.username } : {};
  }

  /**
   * Delete the user's OAuth access and refresh tokens issued to the MCP provider (FR-057).
   *
   * Authentik lets only a token's OWNER or a superuser list and delete it (its token endpoints are
   * owner-filtered), so the scoped provisioner account sees none of them (measured against 2025.10;
   * `integration/authentik-upgrade.it.ts` measures it on 2025.10.4 and again on 2026.11.1).
   * This one operation therefore uses the admin bootstrap token, and refuses when none is
   * configured; the caller treats that as a deferred cleanup (the projection already denies).
   */
  async deleteMcpAccessTokens(userUuid: string): Promise<void> {
    const admin = this.config.authentikBootstrapToken;
    if (!admin) {
      throw new ProvisioningError(
        "Deleting a user's MCP tokens needs HOLA_AUTHENTIK_BOOTSTRAP_TOKEN: Authentik lets only a token's owner or a superuser delete it",
      );
    }
    const application = await this.findMcpApplication();
    if (application?.provider == null) return;
    const user = await this.findUserByUuid(userUuid);
    for (const kind of ['access_tokens', 'refresh_tokens'] as const) {
      const list = await this.listAll<{ pk: number }>(
        `/api/v3/oauth2/${kind}/?user=${user.pk}&provider=${application.provider}`,
        admin,
      );
      for (const t of list) {
        try {
          await this.request(admin, 'DELETE', `/api/v3/oauth2/${kind}/${t.pk}/`);
        } catch (error) {
          const status =
            error instanceof ProvisioningError ? (error.details as { status?: number })?.status : undefined;
          if (status !== 404) throw error;
        }
      }
    }
  }

  // ---- forward-auth ------------------------------------------------------

  private forwardAuthMiddleware(
    slug: string,
    bypassPaths?: string[],
    protectedBypassPaths?: string[],
    bypassAuthSecret?: string,
  ): ForwardAuthMiddleware {
    return {
      name: `ak-${slug}`,
      outpostUrl: this.config.authentikUrl ?? '',
      ...(bypassPaths && bypassPaths.length > 0 ? { bypassPaths } : {}),
      ...(protectedBypassPaths && protectedBypassPaths.length > 0 ? { protectedBypassPaths, bypassAuthSecret } : {}),
    };
  }

  private async provisionForwardAuth(input: ProvisionInput): Promise<ProvisionResult> {
    const externalHost = `https://${input.host}`;
    const slug = slugify(`hola-${input.appName}-${deploymentSuffix(input.deploymentId)}`);

    const protectedBypassPaths = input.forwardAuth?.protectedBypassPaths;
    const bypassAuthSecret = input.bypassAuthSecret;

    // Idempotent re-provision: reuse the existing proxy provider, refresh its host.
    const existing = input.existingRef;
    if (existing && existing.mode === 'forward-auth' && existing.providerPk != null) {
      // Always resend `mode`: Authentik's ProxyProvider serializer validates the
      // payload against `attrs.get("mode", ProxyMode.PROXY)`, so a partial update
      // that omits `mode` is validated as PROXY mode — which then rejects the
      // (correctly empty) `internal_host` of a forward-auth provider with HTTP 400.
      // Sending `forward_single` (matching the create call) makes the update
      // validate in forward-auth mode. Without this, every restart of a
      // forward-auth app fails in provisionAuth before the container is recreated,
      // leaving the deployment stuck in `error`.
      await this.api('PATCH', `/api/v3/providers/proxy/${existing.providerPk}/`, {
        mode: 'forward_single',
        external_host: externalHost,
      });
      // Re-pin the embedded outpost's browser host on every reuse. The fresh-provision
      // path already pins `authentik_host`, but a deployment first provisioned before
      // that fix (or on a host whose outpost still carries Authentik's `0.0.0.0:9000`
      // default) never re-binds the outpost here, so its OAuth `authorize` redirect
      // stays pointed at an unroutable address. Re-adding the provider is idempotent
      // (deduped) and rewrites `config.authentik_host`, healing such deployments on the
      // next redeploy (#137).
      await this.addProviderToEmbeddedOutpost(existing.providerPk);
      const reuseSlug = existing.applicationSlug ?? slug;
      // Re-reconcile the group restriction so it tracks manifest changes across redeploys.
      await this.reconcileForwardAuthGroups(reuseSlug, input.forwardAuth?.allowedGroups ?? []);
      this.logger.info('Reused existing forward-auth provider', {
        deploymentId: input.deploymentId,
        providerPk: existing.providerPk,
      });
      return {
        env: {},
        ref: existing,
        middleware: this.forwardAuthMiddleware(
          reuseSlug,
          input.forwardAuth?.bypassPaths,
          protectedBypassPaths,
          bypassAuthSecret,
        ),
      };
    }

    const [authFlow, invalidationFlow] = await Promise.all([
      this.resolveFlowPk(AUTHZ_FLOW_SLUG, 'authorization'),
      this.resolveFlowPk(INVALIDATION_FLOW_SLUG, 'invalidation'),
    ]);

    const provider = await this.api<{ pk: number }>('POST', '/api/v3/providers/proxy/', {
      name: `hola-${input.appName}-${deploymentSuffix(input.deploymentId)}`,
      authorization_flow: authFlow,
      invalidation_flow: invalidationFlow,
      mode: 'forward_single',
      external_host: externalHost,
    });

    let applicationPk: string;
    try {
      const app = await this.api<{ pk: string }>('POST', '/api/v3/core/applications/', {
        name: `${input.appName} (${deploymentSuffix(input.deploymentId)})`,
        slug,
        provider: provider.pk,
        meta_launch_url: externalHost,
      });
      applicationPk = app.pk;
    } catch (error) {
      await this.apiDeleteIgnoreMissing(`/api/v3/providers/proxy/${provider.pk}/`);
      throw new ProvisioningError('failed to create Authentik application', error);
    }

    // Bind the provider to the embedded outpost so it actually enforces auth.
    const outpostPk = await this.addProviderToEmbeddedOutpost(provider.pk);

    // Restrict access to the declared groups (if any). Fail closed: if the
    // restriction can't be applied, tear the app down rather than ship it open
    // to every authenticated user.
    try {
      await this.reconcileForwardAuthGroups(slug, input.forwardAuth?.allowedGroups ?? [], applicationPk);
    } catch (error) {
      if (outpostPk != null) await this.removeProviderFromOutpost(outpostPk, provider.pk, { rollback: true });
      await this.apiDeleteIgnoreMissing(`/api/v3/core/applications/${encodeURIComponent(slug)}/`);
      await this.apiDeleteIgnoreMissing(`/api/v3/providers/proxy/${provider.pk}/`);
      // Carry the cause (HTTP status + endpoint, or the actionable 403 hint) in the
      // message itself: that is what the job records and the operator reads.
      const cause = error instanceof Error ? error.message : String(error);
      throw new ProvisioningError(`failed to apply forward-auth group restriction: ${cause}`, error);
    }

    this.logger.info('Provisioned forward-auth provider', {
      deploymentId: input.deploymentId,
      providerPk: provider.pk,
      slug,
      outpostPk,
    });

    return {
      env: {},
      ref: { mode: 'forward-auth', providerPk: provider.pk, applicationSlug: slug, outpostPk },
      middleware: this.forwardAuthMiddleware(
        slug,
        input.forwardAuth?.bypassPaths,
        protectedBypassPaths,
        bypassAuthSecret,
      ),
    };
  }

  /**
   * Reconcile an app's Authentik access policy to exactly the declared groups.
   * Hola owns these per-app applications, so it manages all group bindings on
   * them: missing groups are bound, groups no longer declared are unbound, and
   * an empty list leaves the app open to any authenticated user (the default).
   * Named groups are created if absent (empty), which fails closed until an
   * operator populates them.
   */
  private async reconcileForwardAuthGroups(slug: string, groupNames: string[], applicationPk?: string): Promise<void> {
    const names = groupNames.map((g) => g.trim()).filter(Boolean);
    // No group restriction declared → nothing to reconcile; leave the app open to
    // any authenticated user (the documented default). Return BEFORE querying
    // existing bindings. This matters on the reuse path (restart/redeploy), which
    // calls us WITHOUT an applicationPk: the binding lookup is
    // `GET /api/v3/policies/bindings/`, which a provisioner token that predates the
    // policy-binding permissions cannot read (403) — so the old `&& applicationPk` guard let a no-groups
    // RESTART of a forward-auth app fail in provisionAuth (install worked because the
    // create path passes applicationPk and returned here). Skipping the lookup when
    // there are no desired groups also can't drop a real restriction: a forward-auth
    // app that previously had groups and now declares none would simply stay on its
    // (more-restrictive) bindings — fail-safe, not access-widening.
    if (names.length === 0) return;

    const appPk =
      applicationPk ??
      (await this.api<{ pk: string }>('GET', `/api/v3/core/applications/${encodeURIComponent(slug)}/`)).pk;

    const desired = new Set<string>();
    for (const name of names) desired.add(await this.findOrCreateGroupPk(name));

    // Existing group-type bindings on this application (ignore policy/user bindings).
    const bindings = await this.listAll<{ pk: string; group: string | null }>(
      `/api/v3/policies/bindings/?target=${encodeURIComponent(appPk)}`,
    ).catch((error: unknown) => {
      throw this.explainBindingsError(error);
    });
    const boundGroups = new Map<string, string>(); // groupPk -> bindingPk
    for (const b of bindings) if (b.group) boundGroups.set(b.group, b.pk);

    let order = bindings.length;
    for (const groupPk of desired) {
      if (!boundGroups.has(groupPk)) {
        await this.bindingsApi('POST', '/api/v3/policies/bindings/', {
          target: appPk,
          group: groupPk,
          order: order++,
          enabled: true,
        });
      }
    }
    for (const [groupPk, bindingPk] of boundGroups) {
      if (!desired.has(groupPk)) {
        try {
          await this.apiDeleteIgnoreMissing(`/api/v3/policies/bindings/${bindingPk}/`);
        } catch (error) {
          throw this.explainBindingsError(error);
        }
      }
    }

    if (desired.size > 0) {
      this.logger.info('Applied forward-auth group restriction', { slug, groups: names });
    }
  }

  /** `api()` for the policy-bindings endpoint, turning a 403 into an actionable error. */
  private async bindingsApi<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    try {
      return await this.api<T>(method, path, body);
    } catch (error) {
      throw this.explainBindingsError(error);
    }
  }

  /**
   * A 403 on the bindings endpoint means the provisioner's Authentik account lacks
   * the policy-binding permissions (a token created before they were added to
   * PROVISIONER_PERMISSIONS and never reconciled). Say so, naming the permissions
   * and the account, instead of surfacing a bare HTTP status. Other errors pass through.
   */
  private explainBindingsError(error: unknown): unknown {
    const status = error instanceof ProvisioningError ? (error.details as { status?: number })?.status : undefined;
    if (status !== 403) return error;
    const pinned = !!this.config.authentikApiToken;
    const account = pinned
      ? `the Authentik account that owns HOLA_AUTHENTIK_API_TOKEN (${PROVISIONER_USERNAME} if Hola created it)`
      : `the ${PROVISIONER_USERNAME} service account`;
    const manual =
      `Grant them in Authentik through a role: add the account to the ${PROVISIONER_GROUP} group ` +
      `(Directory > Groups), which carries the ${PROVISIONER_ROLE} role that holds them`;
    let remedy: string;
    switch (pinned ? this.pinnedOutcome : undefined) {
      case 'no-bootstrap':
        remedy =
          `${manual}, or set HOLA_AUTHENTIK_BOOTSTRAP_TOKEN and restart so Hola can grant them ` +
          `(Hola only changes the ${PROVISIONER_USERNAME} account unless HOLA_AUTHENTIK_RECONCILE_PINNED=1)`;
        break;
      case 'other-account':
        remedy =
          `Hola did not change this account because it is not ${PROVISIONER_USERNAME}. ${manual}, ` +
          `or set HOLA_AUTHENTIK_RECONCILE_PINNED=1 and restart to let Hola grant them`;
        break;
      case 'failed':
        remedy =
          `Hola tried to grant them with HOLA_AUTHENTIK_BOOTSTRAP_TOKEN and that failed (see the earlier ` +
          `"Could not reconcile permissions" warning in the server log). Fix that token, or ${manual.charAt(0).toLowerCase()}${manual.slice(1)}`;
        break;
      case 'granted':
        remedy =
          `Hola granted them at start but Authentik still answers 403; check in Authentik that the account ` +
          `is in the ${PROVISIONER_GROUP} group and that the group's ${PROVISIONER_ROLE} role holds them`;
        break;
      default:
        remedy = manual;
    }
    // error.message already ends in "failed: 403"; do not repeat the status.
    return new ProvisioningError(
      `${(error as Error).message}: ${account} lacks ${POLICY_BINDING_PERMISSIONS.join(', ')}. ${remedy}, then retry.`,
      (error as ProvisioningError).details,
    );
  }

  /**
   * Find a group by exact name, creating it (empty) if absent; returns its pk.
   * Concurrent calls for one name share a single lookup-then-create, so two apps
   * restricted to the same group and started at once cannot both create it (#775).
   */
  private findOrCreateGroupPk(name: string): Promise<string> {
    const inFlight = this.groupLookups.get(name);
    if (inFlight) return inFlight;
    const lookup = this.findOrCreateGroupPkNow(name).finally(() => this.groupLookups.delete(name));
    this.groupLookups.set(name, lookup);
    return lookup;
  }
  private groupLookups = new Map<string, Promise<string>>();

  private async findOrCreateGroupPkNow(name: string): Promise<string> {
    const found = await this.api<{ results: Array<{ pk: string }> }>(
      'GET',
      `/api/v3/core/groups/?name=${encodeURIComponent(name)}`,
    );
    const existing = found.results?.[0];
    if (existing) return existing.pk;
    const created = await this.api<{ pk: string }>('POST', '/api/v3/core/groups/', { name });
    this.logger.info('Created Authentik group for forward-auth restriction', { name, pk: created.pk });
    return created.pk;
  }

  /** Ensure the admin group exists and contains every current superuser. */
  async ensureAdminGroup(name: string): Promise<void> {
    try {
      // Find or create the group.
      const found = await this.api<{ results: Array<{ pk: string; users: number[] }> }>(
        'GET',
        `/api/v3/core/groups/?name=${encodeURIComponent(name)}`,
      );
      let group = found.results?.[0];
      if (!group) {
        group = await this.api<{ pk: string; users: number[] }>('POST', '/api/v3/core/groups/', { name });
        this.logger.info('Created platform admin group', { name, pk: group.pk });
      }

      // Seed all current superusers so platform admins are members (and thus
      // satisfy any app/dashboard admin-group mapping that points here).
      const superPks = (await this.listAll<{ pk: number }>('/api/v3/core/users/?is_superuser=true')).map((u) => u.pk);
      const current = group.users ?? [];
      const merged = Array.from(new Set([...current, ...superPks]));
      if (merged.length !== current.length) {
        await this.api('PATCH', `/api/v3/core/groups/${group.pk}/`, { users: merged });
        this.logger.info('Seeded superusers into platform admin group', {
          name,
          added: merged.length - current.length,
        });
      }
    } catch (error) {
      this.logger.warn('Could not ensure platform admin group; admin mapping may have no members yet', {
        name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Provision the named admin user + a one-time password-setup recovery link.
   * `identity` is the user as Authentik holds it — found by email, so its
   * username is read back rather than assumed from config (see installer-identity).
   */
  async ensureBootstrapAdmin(adminGroup: string): Promise<BootstrapAdminResult> {
    const email = this.config.adminEmail;
    if (!email) return { created: false };
    const username = this.config.adminUsername || email.split('@')[0];
    const name = this.config.adminName || username;
    try {
      // Find (by email) or create the internal user.
      type AkUser = { pk: number; username?: string; name?: string; last_login: string | null };
      const found = await this.api<{ results: AkUser[] }>(
        'GET',
        `/api/v3/core/users/?email=${encodeURIComponent(email)}`,
      );
      let user = found.results?.[0];
      let created = false;
      if (!user) {
        user = await this.api<AkUser>('POST', '/api/v3/core/users/', {
          username,
          email,
          name,
          type: 'internal',
          is_active: true,
          path: 'users',
        });
        created = true;
        this.logger.info('Provisioned named admin user', { email, username, pk: user.pk });
      }

      await this.addUserToGroup(adminGroup, user.pk);
      const identity = user.username ? { username: user.username, email, name: user.name || name } : undefined;

      // Only mint a recovery link until they've logged in once, so we don't emit a
      // fresh one on every restart after they're set up.
      if (user.last_login) return { created, identity };

      const recoveryLink = await this.mintRecoveryLink(user.pk);
      if (!recoveryLink) {
        this.logger.warn(
          'Could not mint admin recovery link; set the password via akadmin or configure a recovery flow',
          { email },
        );
      }
      return { created, recoveryLink, identity };
    } catch (error) {
      this.logger.warn('Could not ensure bootstrap admin user', {
        email,
        error: error instanceof Error ? error.message : String(error),
      });
      return { created: false };
    }
  }

  /** Add a single user to a group by name (creating the group if needed). */
  private async addUserToGroup(groupName: string, userPk: number): Promise<void> {
    const found = await this.api<{ results: Array<{ pk: string; users: number[] }> }>(
      'GET',
      `/api/v3/core/groups/?name=${encodeURIComponent(groupName)}`,
    );
    let group = found.results?.[0];
    if (!group) {
      group = await this.api<{ pk: string; users: number[] }>('POST', '/api/v3/core/groups/', { name: groupName });
    }
    const users = group.users ?? [];
    if (!users.includes(userPk)) {
      await this.api('PATCH', `/api/v3/core/groups/${group.pk}/`, { users: [...users, userPk] });
    }
  }

  /** Overridable indirection (or `deps.sleep`) so tests can exercise the retry loops without waiting. */
  protected sleep(ms: number): Promise<void> {
    if (this.sleepFn) return this.sleepFn(ms);
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Mint a one-time recovery link, ensuring a recovery flow is bound first.
   *
   * Authentik 2025.x ships NO recovery flow by default, so a fresh install has
   * nothing to bind and `/recovery/` returns 400 forever. `ensureBrandRecoveryFlow`
   * now creates one when missing. The default blueprints it depends on (the
   * password-change stages) are also applied a little after the API starts
   * answering, so retry the ensure + mint over a short window.
   */
  private async mintRecoveryLink(userPk: number): Promise<string | undefined> {
    const delaysMs = [0, 3_000, 6_000, 10_000, 15_000, 20_000]; // ~54s total
    for (let i = 0; i < delaysMs.length; i++) {
      if (delaysMs[i]) await this.sleep(delaysMs[i]);
      // Ensure a recovery flow exists + is bound to the brand before the mint.
      if (!(await this.ensureBrandRecoveryFlow())) continue;
      try {
        const res = await this.api<{ link: string }>('POST', `/api/v3/core/users/${userPk}/recovery/`);
        // Authentik builds the link from the host the API was called on — which is
        // the internal `authentik-server:9000` for us, unreachable from a browser.
        // Rewrite the origin to the public Authentik URL so the operator can open it,
        // then point the post-recovery redirect at the dashboard instead of Authentik's
        // default "My applications" page.
        return this.withDashboardLanding(this.toPublicUrl(res.link));
      } catch (error) {
        this.logger.warn('Recovery link generation attempt failed; will retry', {
          attempt: i + 1,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return undefined;
  }

  /**
   * Append a `next` that sends the user to the Hola dashboard after the recovery
   * flow (set-password + auto-login) completes, instead of Authentik's default
   * "My applications" library page.
   *
   * It MUST be a relative path: Authentik's flow executor rejects any absolute
   * `next` (different host than Authentik) as "Invalid next URL" — `is_url_absolute`
   * returns true for anything with a netloc, so the cross-origin dashboard URL is
   * refused. The core `application/launch/<slug>/` view is same-origin and, for an
   * already-authenticated user (the recovery flow's Login stage signs them in),
   * 302s straight to the application's launch URL — i.e. the dashboard. The
   * dashboard SPA then auto-initiates its OIDC login (see Login.tsx), which
   * completes silently against the live Authentik session — so the user lands on
   * the Hola apps page authenticated, with no intermediate clicks. No-op if the
   * link can't be parsed.
   */
  private withDashboardLanding(link: string): string {
    try {
      const u = new URL(link);
      u.searchParams.set('next', `/application/launch/${DASHBOARD_SLUG}/`);
      return u.toString();
    } catch {
      return link;
    }
  }

  /**
   * Rewrite a link's origin to the public Authentik URL. Authentik builds links
   * (e.g. recovery) from the host the request arrived on, which for us is the
   * internal `authentik-server:9000` — not browser-reachable. Swap in the
   * configured public origin (HOLA_AUTHENTIK_PUBLIC_URL). No-op if unset/unparseable.
   */
  private toPublicUrl(link: string): string {
    const pub = this.config.authentikPublicUrl;
    if (!pub) return link;
    try {
      const u = new URL(link);
      const p = new URL(pub);
      u.protocol = p.protocol;
      u.hostname = p.hostname;
      u.port = p.port; // clears the internal :9000 when the public URL has no port
      return u.toString();
    } catch {
      return link;
    }
  }

  /**
   * Ensure a recovery flow exists and is bound to the default brand (so
   * `/recovery/` works). Authentik ships none, so create one when absent.
   * Returns true once a flow exists and is bound, false while the prerequisite
   * default blueprints have not been applied yet (so the caller can retry).
   */
  private async ensureBrandRecoveryFlow(): Promise<boolean> {
    try {
      let flowPk: string | undefined = (
        await this.api<{ results: Array<{ pk: string }> }>('GET', '/api/v3/flows/instances/?designation=recovery')
      ).results?.[0]?.pk;
      if (!flowPk) flowPk = await this.createRecoveryFlow();
      if (!flowPk) return false; // couldn't find or create one yet — retry later
      // Self-heal: make sure the flow ends by logging the user in. Runs for an
      // existing flow too (found by designation above), so legacy installs whose
      // flow was built with the wrong terminal stage converge without a rebuild.
      await this.ensureRecoveryFlowAutoLogin(flowPk);
      const brands = await this.api<{ results: Array<{ brand_uuid: string; flow_recovery: string | null }> }>(
        'GET',
        '/api/v3/core/brands/?default=true',
      );
      const brand = brands.results?.[0];
      if (!brand) return false;
      if (brand.flow_recovery !== flowPk) {
        await this.api('PATCH', `/api/v3/core/brands/${brand.brand_uuid}/`, { flow_recovery: flowPk });
        this.logger.info('Bound recovery flow to the default brand', { flowPk });
      }
      return true;
    } catch (error) {
      this.logger.warn('Could not ensure a brand recovery flow', {
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Create a `recovery`-designation flow, reusing the stages of the shipped
   * `default-password-change` flow (a Prompt + User Write stage) so the recovery
   * link lets the operator set their own password, then appending the built-in
   * Login stage so setting the password ALSO signs them in — otherwise the flow
   * ends unauthenticated and they're bounced to a login screen to re-enter the
   * password they just set. Idempotent by slug. Returns the flow pk, or undefined
   * if the prerequisite `default-password-change` blueprint has not been applied
   * yet (so the caller retries).
   */
  private async createRecoveryFlow(): Promise<string | undefined> {
    const slug = 'hola-recovery';
    const existing = (
      await this.api<{ results: Array<{ pk: string }> }>('GET', `/api/v3/flows/instances/?slug=${slug}`)
    ).results?.[0]?.pk;
    if (existing) return existing;
    // Reuse the password-change flow's stages (prompt for a new password + write it).
    const pwFlowPk = (
      await this.api<{ results: Array<{ pk: string }> }>('GET', '/api/v3/flows/instances/?slug=default-password-change')
    ).results?.[0]?.pk;
    if (!pwFlowPk) return undefined; // default blueprints not applied yet
    const bindings = await this.listAll<{ stage: string; order: number }>(`/api/v3/flows/bindings/?target=${pwFlowPk}`);
    if (!bindings.length) return undefined;
    const flow = await this.api<{ pk: string }>('POST', '/api/v3/flows/instances/', {
      name: 'Hola Recovery',
      slug,
      title: 'Set your password',
      designation: 'recovery',
      authentication: 'require_unauthenticated',
    });
    for (const b of bindings) {
      await this.api('POST', '/api/v3/flows/bindings/', { target: flow.pk, stage: b.stage, order: b.order });
    }
    // The terminal Login stage (so set-password ALSO signs the operator in) is
    // added by ensureRecoveryFlowAutoLogin, which the caller runs for both fresh
    // and pre-existing flows.
    this.logger.info('Created a recovery flow (Authentik ships none)', { flowPk: flow.pk, slug });
    return flow.pk;
  }

  /** Admin-form `component` of a bound stage, identifying its type. */
  private static readonly LOGIN_STAGE_COMPONENT = 'ak-stage-user-login-form';
  /** Stages that must never be in the recovery flow — they re-prompt for credentials. */
  private static readonly STRAY_RECOVERY_STAGE_COMPONENTS = new Set([
    'ak-stage-password-form',
    'ak-stage-identification-form',
  ]);

  /**
   * Ensure a recovery flow ends by logging the user in: the reused Prompt +
   * User Write stages, then a `user_login` stage. Removes any stray credential
   * stages and appends the login stage if missing. Idempotent.
   *
   * This repairs flows built by earlier releases that bound the WRONG terminal
   * stage: `resolveLoginStagePk` used `/api/v3/stages/all/?name__iexact=…`, but
   * that polymorphic endpoint IGNORES the filter and returns every stage, so
   * `results[0]` was whatever sorted first (a password stage) — leaving the
   * operator unauthenticated after set-password and bounced to a login screen.
   */
  private async ensureRecoveryFlowAutoLogin(flowPk: string): Promise<void> {
    const bindings = await this.listAll<{ pk: string; order: number; stage_obj?: { component?: string } }>(
      `/api/v3/flows/bindings/?target=${flowPk}&ordering=order`,
    );

    let changed = false;
    // Drop stray credential stages (e.g. the mis-bound password stage).
    for (const b of bindings) {
      if (RealAuthentikProvisionerService.STRAY_RECOVERY_STAGE_COMPONENTS.has(b.stage_obj?.component ?? '')) {
        await this.apiDeleteIgnoreMissing(`/api/v3/flows/bindings/${b.pk}/`);
        changed = true;
      }
    }

    const hasLogin = bindings.some(
      (b) => b.stage_obj?.component === RealAuthentikProvisionerService.LOGIN_STAGE_COMPONENT,
    );
    if (!hasLogin) {
      const loginStagePk = await this.resolveLoginStagePk();
      if (loginStagePk) {
        const keptMaxOrder = bindings
          .filter(
            (b) => !RealAuthentikProvisionerService.STRAY_RECOVERY_STAGE_COMPONENTS.has(b.stage_obj?.component ?? ''),
          )
          .reduce((max, b) => Math.max(max, b.order), -1);
        await this.api('POST', '/api/v3/flows/bindings/', {
          target: flowPk,
          stage: loginStagePk,
          order: keptMaxOrder + 1,
        });
        changed = true;
      } else {
        this.logger.warn('No Login stage found; recovery flow will set the password but not auto-sign-in', { flowPk });
      }
    }

    if (changed) this.logger.info('Repaired recovery flow auto-login bindings', { flowPk });
  }

  /**
   * Resolve the pk of Authentik's built-in Login (`user_login`) stage — the one
   * the default authentication flow ends with, which attaches the pending user
   * to a session.
   *
   * Reads the polymorphic `/api/v3/stages/all/` endpoint and filters CLIENT-SIDE
   * by the user_login `component`. Two pitfalls this avoids:
   *  - `/stages/all/` IGNORES `?name__iexact=…` and returns every stage type, so
   *    `results[0]` is whatever sorts first (often a password stage) — never
   *    trust the server-side name filter here.
   *  - The TYPED `/api/v3/stages/user_login/` endpoint would be cleaner, but the
   *    least-privilege scoped provisioning token gets 403 on it; `/stages/all/`
   *    is readable with the token (it's what the rest of provisioning uses).
   * Each listed stage carries its admin `component`, so match `ak-stage-user-login-form`
   * and prefer the one named `default-authentication-login`.
   */
  private async resolveLoginStagePk(): Promise<string | undefined> {
    const all = await this.listAll<{ pk: string; name?: string; component?: string }>('/api/v3/stages/all/');
    const logins = all.filter((s) => s.component === RealAuthentikProvisionerService.LOGIN_STAGE_COMPONENT);
    if (!logins.length) return undefined;
    const preferred = logins.find((s) => (s.name ?? '').toLowerCase() === 'default-authentication-login');
    return (preferred ?? logins[0]).pk;
  }

  /**
   * Serialize this process's read-modify-writes of an outpost's provider list.
   * Each one GETs the list and PATCHes it back whole, so two forward-auth starts
   * running at once (a boot pass, an upgrade's restarts) would each write the list
   * they read, and the later write would drop the other's provider (#775).
   */
  private withOutpostLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.outpostQueue.then(fn, fn);
    this.outpostQueue = run.catch(() => undefined);
    return run;
  }
  private outpostQueue: Promise<unknown> = Promise.resolve();

  /** Add a proxy provider to the embedded outpost; returns the outpost pk. */
  private addProviderToEmbeddedOutpost(providerPk: number): Promise<number | undefined> {
    return this.withOutpostLock(() => this.addProviderToEmbeddedOutpostNow(providerPk));
  }

  private async addProviderToEmbeddedOutpostNow(providerPk: number): Promise<number | undefined> {
    const list = await this.listAll<{
      pk: number;
      name?: string;
      providers: number[];
      config?: Record<string, unknown>;
    }>(`/api/v3/outposts/instances/?name__iexact=${encodeURIComponent(EMBEDDED_OUTPOST_NAME)}`);
    const outpost = byName(list, EMBEDDED_OUTPOST_NAME);
    if (!outpost) {
      this.logger.warn('Embedded outpost not found; forward-auth will not enforce until bound');
      return undefined;
    }
    const providers = Array.from(new Set([...(outpost.providers ?? []), providerPk]));
    const patch: Record<string, unknown> = { providers };

    // The embedded outpost defaults its browser-facing host to `http://0.0.0.0:9000`
    // (Authentik's internal bind address). That value is unroutable from a user's
    // browser, so every forward-auth app would 302 the OAuth `authorize` redirect to
    // a dead address. Pin the outpost's host to the public Authentik URL so the login
    // redirect resolves. Merge into the existing config (PATCH replaces it wholesale).
    const publicUrl = this.config.authentikPublicUrl;
    if (publicUrl) {
      patch.config = {
        ...(outpost.config ?? {}),
        authentik_host: publicUrl,
        authentik_host_browser: publicUrl,
      };
    } else {
      this.logger.warn(
        'authentikPublicUrl is not set; embedded outpost browser redirects may point at an unroutable host. Set HOLA_AUTHENTIK_PUBLIC_URL.',
      );
    }
    await this.api('PATCH', `/api/v3/outposts/instances/${outpost.pk}/`, patch);
    return outpost.pk;
  }

  private async removeProviderFromOutpost(
    outpostPk: number,
    providerPk: number,
    opts: { rollback?: boolean } = {},
  ): Promise<void> {
    try {
      await this.withOutpostLock(async () => {
        const outpost = await this.api<{ providers: number[] }>('GET', `/api/v3/outposts/instances/${outpostPk}/`);
        const providers = (outpost.providers ?? []).filter((p) => p !== providerPk);
        await this.api('PATCH', `/api/v3/outposts/instances/${outpostPk}/`, { providers });
      });
    } catch (error) {
      const detail = { outpostPk, providerPk, error: error instanceof Error ? error.message : String(error) };
      if (opts.rollback) {
        // Cleanup after an install already failed for another reason; the provider
        // is deleted right after, which detaches it anyway. Not the cause.
        this.logger.info(
          'Rollback cleanup: could not detach provider from outpost (secondary to the install error)',
          detail,
        );
      } else {
        this.logger.warn('Failed to detach provider from outpost; continuing', detail);
      }
    }
  }

  // ---- native-ldap -------------------------------------------------------

  private async provisionLdap(input: ProvisionInput): Promise<ProvisionResult> {
    const ldap = input.ldap;
    if (!ldap) throw new ProvisioningError('native-ldap requires an ldap config block');

    const username = slugify(`hola-${input.appName}-${deploymentSuffix(input.deploymentId)}-ldap`);
    const password = randomBytes(24).toString('hex');
    const baseDn = this.config.ldapBaseDn;
    const bindDn = `cn=${username},ou=users,${baseDn}`;

    // Resolved before anything is created: without the group, a new bind account
    // could not search the directory, so the deploy stops here instead.
    const searchGroupPk = await this.ldapBindGroupPk();

    // Create the bind service account on first provision; reuse it on re-deploy.
    let bindAccountPk = input.existingRef?.mode === 'native-ldap' ? input.existingRef.bindAccountPk : undefined;
    if (bindAccountPk == null) {
      const user = await this.api<{ pk: number }>('POST', '/api/v3/core/users/', {
        username,
        name: `Hola ${input.appName} LDAP bind`,
        type: 'service_account',
        path: LDAP_BIND_ACCOUNT_PATH,
        is_active: true,
      });
      bindAccountPk = user.pk;
    }
    // Every deploy, a reused account too (an account made by an older release
    // held a direct grant instead). Joining twice changes nothing.
    await this.addLdapBindAccountToGroup(searchGroupPk, bindAccountPk, username);
    // (Re)set the bind password and inject it fresh each deploy.
    await this.api('POST', `/api/v3/core/users/${bindAccountPk}/set_password/`, { password });

    this.logger.info('Provisioned LDAP bind account', { deploymentId: input.deploymentId, bindAccountPk });

    return {
      env: {
        [ldap.env.host]: this.config.ldapHost,
        [ldap.env.port]: this.config.ldapPort,
        [ldap.env.bindDn]: bindDn,
        [ldap.env.bindPassword]: password,
        [ldap.env.baseDn]: baseDn,
      },
      ref: { mode: 'native-ldap', bindAccountPk },
    };
  }

  /**
   * Ensure the shared LDAP provider + outpost, returning the outpost's token.
   *
   * Runs against the ADMIN bootstrap token rather than the scoped provisioning
   * token: reading a token's key (`view_key`) and creating outposts are broader
   * rights than day-to-day provisioning needs, and this runs once at startup. That
   * keeps the least-privilege scoped account exactly as narrow as it already is.
   *
   * It also ensures the directory-search grant for bind accounts (group
   * `hola-ldap-bind` carrying role `hola-ldap-search`) and adds the bind accounts
   * Hola already made to that group. Creating a role and granting it a permission
   * are admin rights, which is why the scoped account never does either.
   */
  async ensureLdapOutpost(): Promise<{ token: string; baseDn: string }> {
    const bootstrapToken = this.config.authentikBootstrapToken;
    if (!bootstrapToken) {
      throw new ProvisioningError(
        'Cannot provision the LDAP outpost: no Authentik admin bootstrap token is configured',
      );
    }
    const searchGroup = await this.ensureLdapBindGroup(bootstrapToken);
    await this.addExistingLdapBindAccounts(bootstrapToken, searchGroup);
    const baseDn = this.config.ldapBaseDn;
    const providerPk = await this.ensureLdapProvider(bootstrapToken, baseDn);
    // Authentik only serves an outpost the providers that are backed by an
    // application, so a provider bound to the outpost but with no application is
    // invisible to it — the outpost starts, authenticates, then panics with
    // "no ldap provider defined". Same provider → application → outpost chain the
    // forward-auth path builds.
    await this.ensureLdapApplication(bootstrapToken, providerPk);
    const outpost = await this.ensureLdapOutpostInstance(bootstrapToken, providerPk);
    const token = await this.readTokenKey(bootstrapToken, outpost.tokenIdentifier);
    this.logger.info('Ensured LDAP outpost', { providerPk, outpostPk: outpost.pk, baseDn });
    return { token, baseDn };
  }

  private async ensureLdapProvider(bootstrapToken: string, baseDn: string): Promise<number> {
    const existing = byName(
      await this.listAll<{ pk: number; name?: string; authorization_flow?: string }>(
        `/api/v3/providers/ldap/?${PROVIDER_NAME_FILTER.ldap}=${encodeURIComponent(LDAP_PROVIDER_NAME)}`,
        bootstrapToken,
      ),
      LDAP_PROVIDER_NAME,
    );
    const bindFlow = await this.resolveFlowPkWith(bootstrapToken, LDAP_BIND_FLOW_SLUG, 'authentication');
    if (existing) {
      await this.repairLdapBindFlow(bootstrapToken, existing, bindFlow);
      return existing.pk;
    }

    // Both flows are resolved by slug with a designation fallback, so a version
    // whose default slugs differ still works. `invalidation_flow` (the unbind flow)
    // is REQUIRED on providers from Authentik 2024.10 — omitting it 400s, which is
    // why every other provider this service creates (oauth2, proxy) passes it too.
    const invalidationFlow = await this.resolveFlowPkWith(bootstrapToken, INVALIDATION_FLOW_SLUG, 'invalidation');
    const created = await this.request<{ pk: number }>(bootstrapToken, 'POST', '/api/v3/providers/ldap/', {
      name: LDAP_PROVIDER_NAME,
      authorization_flow: bindFlow,
      invalidation_flow: invalidationFlow,
      base_dn: baseDn,
    });
    return created.pk;
  }

  /**
   * Move a provider made by an earlier release off the bind flow it was given, the
   * implicit-consent authorization flow, which no bind can pass (see
   * LDAP_BIND_FLOW_SLUG). A bind flow an operator chose is left alone.
   */
  private async repairLdapBindFlow(
    bootstrapToken: string,
    provider: { pk: number; authorization_flow?: string },
    bindFlow: string,
  ): Promise<void> {
    if (!provider.authorization_flow || provider.authorization_flow === bindFlow) return;
    const earlierDefault = await this.resolveFlowPkWith(bootstrapToken, AUTHZ_FLOW_SLUG, 'authorization');
    if (provider.authorization_flow !== earlierDefault) return;
    await this.request(bootstrapToken, 'PATCH', `/api/v3/providers/ldap/${provider.pk}/`, {
      authorization_flow: bindFlow,
    });
    this.logger.info('Moved the LDAP provider to an authentication bind flow', {
      providerPk: provider.pk,
      bindFlow,
    });
  }

  /**
   * Ensure the application that backs the LDAP provider. Applications are
   * addressed by slug, so a 404 on the lookup is the "doesn't exist yet" signal.
   * An existing application pointing at a different provider is re-pointed rather
   * than left stale — otherwise the outpost keeps serving nothing after the
   * provider is recreated.
   */
  private async ensureLdapApplication(bootstrapToken: string, providerPk: number): Promise<void> {
    const path = `/api/v3/core/applications/${encodeURIComponent(LDAP_APP_SLUG)}/`;
    try {
      const app = await this.request<{ provider?: number }>(bootstrapToken, 'GET', path);
      if (app.provider !== providerPk) {
        await this.request(bootstrapToken, 'PATCH', path, { provider: providerPk });
      }
      return;
    } catch (error) {
      const status = error instanceof ProvisioningError ? (error.details as { status?: number })?.status : undefined;
      if (status !== 404) throw error;
    }
    await this.request(bootstrapToken, 'POST', '/api/v3/core/applications/', {
      name: LDAP_APP_NAME,
      slug: LDAP_APP_SLUG,
      provider: providerPk,
    });
  }

  private async ensureLdapOutpostInstance(
    bootstrapToken: string,
    providerPk: number,
  ): Promise<{ pk: string; tokenIdentifier: string }> {
    type Outpost = { pk: string; name?: string; token_identifier: string; providers?: number[] };
    const found = byName(
      await this.listAll<Outpost>(
        `/api/v3/outposts/instances/?name__iexact=${encodeURIComponent(LDAP_OUTPOST_NAME)}`,
        bootstrapToken,
      ),
      LDAP_OUTPOST_NAME,
    );
    if (found) {
      // Re-attach the provider if a previous run created the outpost but the
      // binding was later removed — otherwise the outpost serves an empty tree.
      if (!found.providers?.includes(providerPk)) {
        await this.request(bootstrapToken, 'PATCH', `/api/v3/outposts/instances/${found.pk}/`, {
          providers: [...new Set([...(found.providers ?? []), providerPk])],
        });
      }
      return { pk: found.pk, tokenIdentifier: found.token_identifier };
    }

    // `docker` would have Authentik spawn its own container via the socket; Hola
    // runs the outpost itself, so the managed connection stays deliberately unset.
    const created = await this.request<Outpost>(bootstrapToken, 'POST', '/api/v3/outposts/instances/', {
      name: LDAP_OUTPOST_NAME,
      type: 'ldap',
      providers: [providerPk],
      config: {},
    });
    return { pk: created.pk, tokenIdentifier: created.token_identifier };
  }

  /** Read a token's secret by identifier (Authentik never returns keys on list). */
  private async readTokenKey(bootstrapToken: string, identifier: string): Promise<string> {
    if (!identifier) throw new ProvisioningError('LDAP outpost has no token identifier');
    const res = await this.request<{ key: string }>(
      bootstrapToken,
      'GET',
      `/api/v3/core/tokens/${encodeURIComponent(identifier)}/view_key/`,
    );
    if (!res.key) throw new ProvisioningError('Authentik returned an empty LDAP outpost token');
    return res.key;
  }

  /** resolveFlowPk against an explicit token (the scoped one may not exist yet). */
  private async resolveFlowPkWith(token: string, slug: string, designation: string): Promise<string> {
    try {
      const flow = await this.request<{ pk: string }>(
        token,
        'GET',
        `/api/v3/flows/instances/${encodeURIComponent(slug)}/`,
      );
      return flow.pk;
    } catch (error) {
      const list = await this.request<{ results: Array<{ pk: string }> }>(
        token,
        'GET',
        `/api/v3/flows/instances/?designation=${encodeURIComponent(designation)}&ordering=slug`,
      );
      if (list.results?.[0]?.pk) return list.results[0].pk;
      throw error;
    }
  }

  /**
   * Ensure group `hola-ldap-bind` carrying role `hola-ldap-search`, with the admin
   * token. Concurrent callers (the start-up pass and an LDAP deploy racing it) share
   * one attempt, so the role and the group are never created twice.
   */
  private ensureLdapBindGroup(adminToken: string): Promise<RoleGroup> {
    this.ldapBindGroupInFlight ??= this.ensureRoleGroup(
      adminToken,
      LDAP_BIND_GROUP,
      LDAP_SEARCH_ROLE,
      LDAP_SEARCH_PERMISSIONS,
    )
      .then((group) => {
        this.ldapBindGroupCachedPk = group.pk;
        return group;
      })
      .finally(() => {
        this.ldapBindGroupInFlight = undefined;
      });
    return this.ldapBindGroupInFlight;
  }
  private ldapBindGroupInFlight?: Promise<RoleGroup>;
  private ldapBindGroupCachedPk?: string;

  /**
   * The pk of `hola-ldap-bind` for a deploy. Ensured with the admin token when one
   * is configured; otherwise looked up with the provisioning token, and a missing
   * group is an error: a bind account outside it could bind but not search.
   */
  private async ldapBindGroupPk(): Promise<string> {
    if (this.ldapBindGroupCachedPk) return this.ldapBindGroupCachedPk;
    const adminToken = this.config.authentikBootstrapToken;
    if (adminToken) {
      try {
        return (await this.ensureLdapBindGroup(adminToken)).pk;
      } catch (error) {
        throw new ProvisioningError(
          `Could not ensure the ${LDAP_BIND_GROUP} group, which gives LDAP bind accounts directory search: ` +
            (error instanceof Error ? error.message : String(error)),
          (error as ProvisioningError).details,
        );
      }
    }
    const found = (
      await this.api<{ results?: Array<{ pk: string; name: string }> }>(
        'GET',
        `/api/v3/core/groups/?name=${encodeURIComponent(LDAP_BIND_GROUP)}`,
      )
    ).results?.find((g) => g.name === LDAP_BIND_GROUP);
    if (!found) {
      throw new ProvisioningError(
        `The ${LDAP_BIND_GROUP} group does not exist in Authentik, so an LDAP bind account could not search ` +
          `the directory. Hola creates it at start when HOLA_AUTHENTIK_BOOTSTRAP_TOKEN is set; otherwise create ` +
          `a group ${LDAP_BIND_GROUP} carrying a role that holds ${LDAP_SEARCH_PERMISSIONS.join(', ')}`,
      );
    }
    this.ldapBindGroupCachedPk = found.pk;
    return found.pk;
  }

  /** Add a bind account to `hola-ldap-bind` (provisioning token). A failure fails the deploy. */
  private async addLdapBindAccountToGroup(groupPk: string, userPk: number, username: string): Promise<void> {
    try {
      await this.api('POST', `/api/v3/core/groups/${groupPk}/add_user/`, { pk: userPk });
    } catch (error) {
      // Resolve the group again next time: it may have been deleted since it was cached.
      this.ldapBindGroupCachedPk = undefined;
      throw new ProvisioningError(
        `Could not add LDAP bind account ${username} to the ${LDAP_BIND_GROUP} group, which gives it directory ` +
          `search: ${error instanceof Error ? error.message : String(error)}`,
        (error as ProvisioningError).details,
      );
    }
  }

  /**
   * Add the bind accounts Hola made before this release to `hola-ldap-bind`. They
   * still search through their old grant (a direct permission on 2025.10, the
   * `ak-migrated-role--user-<pk>` role Authentik 2025.12 creates from it), which is
   * left in place; this puts every bind account on the same role.
   */
  private async addExistingLdapBindAccounts(adminToken: string, group: RoleGroup): Promise<void> {
    const members = new Set(group.users);
    const path = encodeURIComponent(LDAP_BIND_ACCOUNT_PATH);
    let added = 0;
    for (let page = 1; page > 0;) {
      const res = await this.request<{
        results?: Array<{ pk: number; username?: string; path?: string }>;
        pagination?: { next?: number };
      }>(adminToken, 'GET', `/api/v3/core/users/?path=${path}&page_size=100&page=${page}`);
      for (const user of res.results ?? []) {
        // Exact path and Hola's prefix: the filter is not trusted to have narrowed the list.
        if (user.path !== LDAP_BIND_ACCOUNT_PATH || !user.username?.startsWith('hola-')) continue;
        if (members.has(user.pk)) continue;
        await this.request(adminToken, 'POST', `/api/v3/core/groups/${group.pk}/add_user/`, { pk: user.pk });
        members.add(user.pk);
        added++;
      }
      const next = res.pagination?.next ?? 0;
      page = next > page ? next : 0;
    }
    if (added > 0) this.logger.info('Added existing LDAP bind accounts to the search group', { added });
  }

  /**
   * Find or create role `roleName` holding `permissions`, and group `groupName`
   * carrying it, with the admin token. Every step is a lookup first, so a re-run
   * (every start) writes nothing. The role's permissions are read first and only the
   * missing ones are assigned, so a permission added to the set in a later release
   * reaches an existing role, and a role that already holds the set gets no write:
   * Authentik applies an assign one permission at a time, and the whole set took
   * longer than one call's bound on a real host (the rc.28 qualification).
   */
  private async ensureRoleGroup(
    adminToken: string,
    groupName: string,
    roleName: string,
    permissions: readonly string[],
  ): Promise<RoleGroup> {
    const role = await this.ensureRole(adminToken, roleName);
    const roleUuid = role.pk;
    const held = role.created ? new Set<string>() : await this.rolePermissions(adminToken, roleUuid);
    const missing = permissions.filter((p) => !held.has(p));
    if (missing.length > 0) {
      await this.permissionWrite(adminToken, 'POST', `/api/v3/rbac/permissions/assigned_by_roles/${roleUuid}/assign/`, {
        permissions: missing,
      });
      this.logger.info('Assigned permissions to a Hola role', {
        role: roleName,
        assigned: missing.length,
        alreadyHeld: permissions.length - missing.length,
      });
    }
    type Group = { pk: string; name: string; roles?: string[]; users?: number[] };
    const found = (
      await this.request<{ results?: Group[] }>(
        adminToken,
        'GET',
        `/api/v3/core/groups/?name=${encodeURIComponent(groupName)}`,
      )
    ).results?.find((g) => g.name === groupName);
    if (!found) {
      const created = await this.request<Group>(adminToken, 'POST', '/api/v3/core/groups/', {
        name: groupName,
        roles: [roleUuid],
      });
      this.logger.info('Created Authentik group carrying a Hola role', { group: groupName, role: roleName });
      return { pk: created.pk, users: created.users ?? [] };
    }
    const roles = found.roles ?? [];
    if (!roles.includes(roleUuid)) {
      // Keep any role an operator added; only Hola's is required.
      await this.request(adminToken, 'PATCH', `/api/v3/core/groups/${found.pk}/`, { roles: [...roles, roleUuid] });
      this.logger.info('Attached a Hola role to an existing Authentik group', { group: groupName, role: roleName });
    }
    return { pk: found.pk, users: found.users ?? [] };
  }

  private async ensureRole(adminToken: string, name: string): Promise<{ pk: string; created: boolean }> {
    const found = (
      await this.request<{ results?: Array<{ pk: string; name: string }> }>(
        adminToken,
        'GET',
        `/api/v3/rbac/roles/?name=${encodeURIComponent(name)}`,
      )
    ).results?.find((r) => r.name === name);
    if (found) return { pk: found.pk, created: false };
    const created = await this.request<{ pk: string }>(adminToken, 'POST', '/api/v3/rbac/roles/', { name });
    this.logger.info('Created Authentik role', { role: name });
    return { pk: created.pk, created: true };
  }

  /**
   * The global permissions role `roleUuid` holds, as `app_label.codename`, read page
   * by page (`GET /rbac/permissions/?role=`, served the same by 2025.10 and 2026.11).
   */
  private async rolePermissions(adminToken: string, roleUuid: string): Promise<Set<string>> {
    const held = new Set<string>();
    const role = encodeURIComponent(roleUuid);
    for (let page = 1; page > 0;) {
      const res = await this.request<{
        results?: Array<{ app_label?: string; codename?: string }>;
        pagination?: { next?: number };
      }>(
        adminToken,
        'GET',
        `/api/v3/rbac/permissions/?role=${role}&page_size=${ROLE_PERMISSION_PAGE_SIZE}&page=${page}`,
      );
      for (const perm of res.results ?? []) {
        if (perm.app_label && perm.codename) held.add(`${perm.app_label}.${perm.codename}`);
      }
      const next = res.pagination?.next ?? 0;
      page = next > page ? next : 0;
    }
    return held;
  }

  /**
   * A permission write (the assign POST) with its own, longer bound
   * (`HOLA_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS`). A write that runs past it is not
   * repeated: Authentik is likely still applying it, and a second attempt with the
   * same bound would redo the same work beside it and could not finish sooner.
   */
  private permissionWrite<T = unknown>(token: string, method: string, path: string, body: unknown): Promise<T> {
    return this.request<T>(token, method, path, body, {
      timeoutMs: this.config.permissionWriteTimeoutMs || DEFAULT_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS,
      timeoutSetting: 'HOLA_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS',
      retryTimeouts: false,
    });
  }

  private oidcEnv(
    oidc: ProvisionInput['oidc'],
    clientId: string,
    clientSecret: string,
    redirectUri: string,
    slug: string,
  ): Record<string, string> {
    const out: Record<string, string> = {};
    const names = oidc?.env;
    if (names) {
      out[names.issuer] = this.issuerUrl(slug);
      out[names.clientId] = clientId;
      out[names.clientSecret] = clientSecret;
      // Only inject the literal redirect URI when the app exposes an env var for it.
      if (names.redirectUri) out[names.redirectUri] = redirectUri;
      // Explicit IdP endpoints for apps that don't discover from the issuer.
      // These are Authentik's global OIDC endpoints (not per-application).
      const base = this.oauthBase();
      if (names.authUrl) out[names.authUrl] = `${base}/application/o/authorize/`;
      if (names.tokenUrl) out[names.tokenUrl] = `${base}/application/o/token/`;
      if (names.userinfoUrl) out[names.userinfoUrl] = `${base}/application/o/userinfo/`;
    }
    // Literal env to set only when OIDC is provisioned (enable flag, button label).
    if (oidc?.staticEnv) Object.assign(out, oidc.staticEnv);
    return out;
  }

  /** Public Authentik base URL for building OIDC endpoint URLs. */
  private oauthBase(): string {
    return this.config.authentikPublicUrl || this.config.authentikUrl || '';
  }

  /**
   * Resolve a flow pk by slug, falling back to the first flow of `designation`
   * when the default slug differs across Authentik versions (e.g. the provider
   * invalidation flow slug changed). `designation` is one of authentik's flow
   * designations, e.g. `authorization` or `invalidation`.
   */
  private async resolveFlowPk(slug: string, designation: string): Promise<string> {
    try {
      const flow = await this.api<{ pk: string }>('GET', `/api/v3/flows/instances/${encodeURIComponent(slug)}/`);
      return flow.pk;
    } catch (error) {
      const list = await this.api<{ results: Array<{ pk: string }> }>(
        'GET',
        `/api/v3/flows/instances/?designation=${encodeURIComponent(designation)}&ordering=slug`,
      );
      if (list.results?.[0]?.pk) return list.results[0].pk;
      throw error;
    }
  }

  /**
   * Resolve scope-mapping pks for the requested scope names so the provisioned
   * OIDC provider releases the standard `openid`/`profile`/`email` claims.
   *
   * Reads the polymorphic `/api/v3/propertymappings/all/` endpoint and filters
   * CLIENT-SIDE — the TYPED `/api/v3/propertymappings/provider/scope/` endpoint
   * needs the `authentik_providers_oauth2.view_scopemapping` model permission the
   * least-privilege scoped token is denied (403), so providers ended up with no
   * scope mappings and degraded SSO (issue #144). The polymorphic endpoint only
   * needs the generic `authentik_core.view_propertymapping` the token already
   * holds — the same pattern resolveLoginStagePk() uses for the login stage.
   *
   * Matches each scope by its stable `managed` identifier (Authentik's default
   * scope mappings are `goauthentik.io/providers/oauth2/scope-<scope>`) or, when
   * the serializer exposes it, by `scope_name`. Best-effort: a list failure logs
   * and returns nothing rather than aborting the whole provision.
   *
   * Every page is read: the list is ordered by name, and on Authentik 2026.x (20 rows
   * a page by default) the OpenID mappings can sort past the first page, so a
   * one-page read missed them.
   */
  private async resolveScopeMappingPks(scopes: string[]): Promise<string[]> {
    type ScopeMapping = { pk: string; managed?: string | null; scope_name?: string };
    let mappings: ScopeMapping[];
    try {
      mappings = await this.listAll<ScopeMapping>('/api/v3/propertymappings/all/');
    } catch (error) {
      this.logger.warn('Could not list OIDC scope mappings; provider will have none', {
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
    const pks: string[] = [];
    for (const scope of scopes) {
      const managed = `goauthentik.io/providers/oauth2/scope-${scope}`;
      const match = mappings.find((m) => m.scope_name === scope || m.managed === managed);
      if (match) pks.push(match.pk);
      else this.logger.warn('No OIDC scope mapping found for scope; continuing', { scope });
    }
    return pks;
  }

  /**
   * Ensure an Authentik scope mapping that emits an app's admin-by-group role
   * claim (e.g. Immich's `immich_role` = "admin"/"user"), and return its pk to
   * attach to the provider. The mapping must ride on a scope the client actually
   * requests — Authentik intersects requested∩configured scopes, so a claim on an
   * unrequested scope is silently dropped. So the default scope is chosen from the
   * app's own requested scopes (preferring `profile`/`email`) rather than a fixed
   * `profile` the app may not request.
   *
   * Idempotent via a stable `managed` key, found by {@link findRoleClaimMapping} on
   * the polymorphic endpoint the scoped token can read (written via the typed scope
   * endpoint). Best-effort: a
   * failure logs and returns undefined rather than aborting the deploy — the app
   * then needs a manual admin promotion, surfaced in logs.
   */
  /**
   * Pick a scope the client actually requests to carry the admin-by-group role
   * claim. Authentik only emits a scope's mappings when the client asks for that
   * scope, so the claim must ride on a requested scope. Prefer profile/email;
   * otherwise any requested non-openid scope; else openid (or profile if the list
   * is somehow empty).
   */
  private defaultRoleClaimScope(requestedScopes: string[]): string {
    for (const preferred of ['profile', 'email']) {
      if (requestedScopes.includes(preferred)) return preferred;
    }
    return requestedScopes.find((s) => s !== 'openid') ?? requestedScopes[0] ?? 'profile';
  }

  /**
   * Find the role-claim mapping Hola manages for an app, on every supported Authentik.
   *
   * `?managed=` on the polymorphic endpoint is a choice filter over the values that
   * already exist: Authentik 2025.10 answers 400 (`{"managed": ["Select a valid
   * choice. …"]}`) while no mapping carries the value, i.e. exactly on first
   * install (hola#730). 2026.11.1 keeps the same filter; `integration/authentik-upgrade.it.ts`
   * measures the answer on both. That 400 therefore means "none carries it"; any other
   * failure propagates. Results are matched client-side, never `results[0]`, so a
   * version that ignores a filter cannot hand back an unrelated mapping. A mapping
   * with the same (unique) name but no `managed` key is adopted — creating one
   * beside it would fail on the name.
   */
  private async findRoleClaimMapping(managed: string, name: string): Promise<{ pk: string } | undefined> {
    type Mapping = { pk: string; name?: string; managed?: string | null };
    try {
      const byManaged = await this.api<{ results?: Mapping[] }>(
        'GET',
        `/api/v3/propertymappings/all/?managed=${encodeURIComponent(managed)}`,
      );
      const hit = byManaged.results?.find((m) => m.managed === managed);
      if (hit) return hit;
    } catch (error) {
      if (!isUnknownManagedChoice(error)) throw error;
    }
    const byName = await this.api<{ results?: Mapping[] }>(
      'GET',
      `/api/v3/propertymappings/all/?name=${encodeURIComponent(name)}`,
    );
    const named = byName.results?.find((m) => m.name === name);
    if (!named) return undefined;
    if (named.managed && named.managed !== managed) {
      throw new ProvisioningError(
        `A property mapping named "${name}" already exists and is managed by "${named.managed}", not by Hola`,
      );
    }
    return named;
  }

  private async ensureRoleClaimMapping(
    roleClaim: NonNullable<ProvisionInput['oidc']>['roleClaim'],
    slug: string,
    requestedScopes: string[],
  ): Promise<string | undefined> {
    if (!roleClaim) return undefined;
    const claim = roleClaim.claim;
    const adminGroup = roleClaim.adminGroup ?? DEFAULT_ADMIN_GROUP;
    const adminValue = roleClaim.adminValue ?? 'admin';
    const memberValue = roleClaim.memberValue ?? 'user';
    const scopeName = roleClaim.scope ?? this.defaultRoleClaimScope(requestedScopes);
    const managed = `goauthentik.io/hola/${slug}-roleclaim`;
    // `array` (#704) wraps each value in a one-element list for apps that read
    // roles from a groups-style list claim. JSON.stringify yields double-quoted
    // literals (and, for an array of strings, a list literal) that are also
    // valid Python.
    const literal = (value: string): string => JSON.stringify(roleClaim.shape === 'array' ? [value] : value);
    const expression =
      `return {${JSON.stringify(claim)}: ${literal(adminValue)} ` +
      `if ak_is_group_member(request.user, name=${JSON.stringify(adminGroup)}) ` +
      `else ${literal(memberValue)}}`;
    const body = {
      name: `hola ${claim} (${slug})`,
      scope_name: scopeName,
      description: 'Hola: role claim derived from group membership',
      expression,
      managed,
    };
    try {
      const existing = await this.findRoleClaimMapping(managed, body.name);
      if (existing) {
        await this.api('PATCH', `/api/v3/propertymappings/provider/scope/${existing.pk}/`, body);
        return existing.pk;
      }
      const created = await this.api<{ pk: string }>('POST', '/api/v3/propertymappings/provider/scope/', body);
      return created.pk;
    } catch (error) {
      this.logger.warn('Could not ensure role-claim mapping; app may need a manual admin promotion', {
        slug,
        claim,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  // ---- scoped-token bootstrap -------------------------------------------

  /**
   * Resolve the Bearer token for API calls. If a scoped token is configured, use
   * it directly. Otherwise self-bootstrap a least-privilege service-account token
   * from the admin bootstrap token (once per process, memoized) so day-to-day
   * provisioning never runs as the superuser.
   */
  private async getApiToken(): Promise<string> {
    if (this.config.authentikApiToken) {
      await this.reconcilePinnedTokenPermissions(this.config.authentikApiToken);
      return this.config.authentikApiToken;
    }
    if (this.config.authentikBootstrapToken) {
      this.scopedTokenPromise ??= this.bootstrapScopedToken(this.config.authentikBootstrapToken).catch((err) => {
        // Don't cache a failed bootstrap — allow a later call to retry.
        this.scopedTokenPromise = undefined;
        throw err;
      });
      return this.scopedTokenPromise;
    }
    throw new ProvisioningError(
      'no Authentik token configured (set HOLA_AUTHENTIK_API_TOKEN or HOLA_AUTHENTIK_BOOTSTRAP_TOKEN)',
    );
  }
  private scopedTokenPromise?: Promise<string>;
  private pinnedReconcilePromise?: Promise<void>;
  private pinnedReconcileFailedAt?: number;
  /** What the pinned-token reconcile did; read only to word the bindings 403 diagnostic. */
  private pinnedOutcome?: 'no-bootstrap' | 'superuser' | 'other-account' | 'granted' | 'failed';

  /**
   * Converge a PINNED token's account onto PROVISIONER_PERMISSIONS (once per
   * process). The grant otherwise lives only in bootstrapScopedToken, which a
   * pinned HOLA_AUTHENTIK_API_TOKEN skips, so an install with a pinned token never
   * received permissions added in a later release. When an admin bootstrap token is
   * ALSO configured (the compose stack passes both), the account that owns the
   * pinned token is found via the self-service users/me endpoint (no permission
   * needed) and, ONLY if it is Hola's own provisioner account, added with the
   * bootstrap token to the `hola-provisioner` group, whose role holds the set.
   * Any other account (a human admin, a deliberately scoped account) is left alone
   * unless the operator opts in with HOLA_AUTHENTIK_RECONCILE_PINNED=1: the set
   * includes change_user and reset_user_password, and Hola never removes the
   * account from the group. Superusers already hold everything. A failure only
   * warns (retried on a later call, at most every 30 s); the 403 diagnostic on the
   * bindings path then tells the operator what to do.
   */
  private reconcilePinnedTokenPermissions(pinnedToken: string): Promise<void> {
    const bootstrapToken = this.config.authentikBootstrapToken;
    if (!bootstrapToken) {
      this.pinnedOutcome = 'no-bootstrap';
      return Promise.resolve();
    }
    if (
      this.pinnedReconcileFailedAt != null &&
      Date.now() - this.pinnedReconcileFailedAt >= PINNED_RECONCILE_RETRY_MS
    ) {
      this.pinnedReconcileFailedAt = undefined;
      this.pinnedReconcilePromise = undefined;
    }
    this.pinnedReconcilePromise ??= (async () => {
      try {
        const me = await this.request<{ user?: { pk?: number; username?: string; is_superuser?: boolean } }>(
          pinnedToken,
          'GET',
          '/api/v3/core/users/me/',
        );
        const user = me?.user;
        if (user?.pk == null) throw new ProvisioningError('Authentik GET /api/v3/core/users/me/ returned no user');
        if (user.is_superuser) {
          this.pinnedOutcome = 'superuser';
          return;
        }
        if (user.username !== PROVISIONER_USERNAME && !this.config.reconcilePinnedAccount) {
          this.pinnedOutcome = 'other-account';
          this.logger.info(
            'Pinned Authentik API token belongs to an account other than the Hola provisioner; not changing its permissions (set HOLA_AUTHENTIK_RECONCILE_PINNED=1 to allow)',
            { username: user.username },
          );
          return;
        }
        await this.ensureProvisionerAccess(bootstrapToken, user.pk);
        this.pinnedOutcome = 'granted';
        this.logger.info('Granted the provisioner permission set to the pinned Authentik API token account', {
          username: user.username,
          group: PROVISIONER_GROUP,
          permissions: PROVISIONER_PERMISSIONS.length,
        });
      } catch (error) {
        this.pinnedOutcome = 'failed';
        this.pinnedReconcileFailedAt = Date.now();
        this.logger.warn('Could not reconcile permissions of the pinned Authentik API token account; continuing', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
    return this.pinnedReconcilePromise;
  }

  /**
   * Give an account the full PROVISIONER_PERMISSIONS set (idempotent), with the admin
   * token: role `hola-provisioner` holds the set, group `hola-provisioner` carries
   * the role, and the account joins the group. Shared by both token modes.
   *
   * A permission an older release assigned to the account directly (2025.10), or
   * the `ak-migrated-role--user-<pk>` role Authentik 2025.12 makes from it, is left
   * alone: the role takes effect beside it, and removing it is a separate cleanup.
   */
  private async ensureProvisionerAccess(adminToken: string, userPk: number): Promise<void> {
    const group = await this.ensureRoleGroup(adminToken, PROVISIONER_GROUP, PROVISIONER_ROLE, PROVISIONER_PERMISSIONS);
    if (group.users.includes(userPk)) return;
    await this.request(adminToken, 'POST', `/api/v3/core/groups/${group.pk}/add_user/`, { pk: userPk });
    this.logger.info('Added an account to the provisioner group', { group: PROVISIONER_GROUP, userPk });
  }

  /** Idempotently ensure the provisioner service account + perms + API token. */
  private async bootstrapScopedToken(bootstrapToken: string): Promise<string> {
    const userPk = await this.ensureProvisionerUser(bootstrapToken);
    await this.ensureProvisionerAccess(bootstrapToken, userPk);
    const key = await this.ensureProvisionerToken(bootstrapToken, userPk);
    this.logger.info('Bootstrapped scoped provisioning token', { userPk });
    return key;
  }

  private async ensureProvisionerUser(bootstrapToken: string): Promise<number> {
    const existing = await this.request<{ results: Array<{ pk: number }> }>(
      bootstrapToken,
      'GET',
      `/api/v3/core/users/?username=${encodeURIComponent(PROVISIONER_USERNAME)}`,
    );
    if (existing.results?.[0]?.pk != null) return existing.results[0].pk;
    const created = await this.request<{ user_pk: number }>(
      bootstrapToken,
      'POST',
      '/api/v3/core/users/service_account/',
      {
        name: PROVISIONER_USERNAME,
        create_group: false,
      },
    );
    return created.user_pk;
  }

  private async ensureProvisionerToken(bootstrapToken: string, userPk: number): Promise<string> {
    // The service_account endpoint's token isn't API-usable (wrong intent), so we
    // mint an explicit intent=api, non-expiring token and read its key back.
    const viewKey = `/api/v3/core/tokens/${encodeURIComponent(PROVISIONER_TOKEN_ID)}/view_key/`;
    try {
      const existing = await this.request<{ key: string }>(bootstrapToken, 'GET', viewKey);
      if (existing.key) return existing.key;
    } catch (error) {
      const status = error instanceof ProvisioningError ? (error.details as { status?: number })?.status : undefined;
      if (status !== 404) throw error;
    }
    await this.request(bootstrapToken, 'POST', '/api/v3/core/tokens/', {
      identifier: PROVISIONER_TOKEN_ID,
      user: userPk,
      intent: 'api',
      expiring: false,
    });
    const minted = await this.request<{ key: string }>(bootstrapToken, 'GET', viewKey);
    return minted.key;
  }

  // ---- HTTP --------------------------------------------------------------

  private async api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    return this.request<T>(await this.getApiToken(), method, path, body);
  }

  /**
   * Every row of a paginated Authentik list, read page by page at the largest page
   * size Authentik serves. A single GET returns only the first page, and the default
   * page size fell from 100 (2025.10) to 20 (2026.x, a system setting), so a lookup
   * that scans an unfiltered list would miss whatever sorts past row 20. An answer
   * without `pagination` (a fake, or an unpaginated endpoint) is one page.
   */
  private async listAll<T>(path: string, token?: string): Promise<T[]> {
    const auth = token ?? (await this.getApiToken());
    const sep = path.includes('?') ? '&' : '?';
    const rows: T[] = [];
    for (let page = 1; page <= AUTHENTIK_MAX_LIST_PAGES; page++) {
      const res = await this.request<{ results?: T[]; pagination?: { next?: number } }>(
        auth,
        'GET',
        `${path}${sep}page_size=${AUTHENTIK_LIST_PAGE_SIZE}&page=${page}`,
      );
      rows.push(...(res.results ?? []));
      if (!res.pagination?.next) return rows;
    }
    throw new ProvisioningError(`Authentik list ${path} has more than ${AUTHENTIK_MAX_LIST_PAGES} pages`);
  }

  /**
   * One Authentik API call. An idempotent call ({@link isIdempotentAuthentikCall})
   * that times out, cannot connect, or is answered 429/502/503/504 is retried up
   * to {@link AUTHENTIK_MAX_ATTEMPTS} times with exponential backoff (#775); any
   * other failure, and every failure of a creating POST, is reported at once. Each
   * attempt is bounded by `opts.timeoutMs` (default `fetchTimeoutMs`, named in errors
   * as `opts.timeoutSetting`); with `retryTimeouts: false` an attempt that timed out
   * is final, since repeating it with the same bound cannot go better.
   */
  private async request<T = unknown>(
    token: string,
    method: string,
    path: string,
    body?: unknown,
    opts: { retry?: boolean; timeoutMs?: number; timeoutSetting?: string; retryTimeouts?: boolean } = {},
  ): Promise<T> {
    if (!this.config.authentikUrl) throw new ProvisioningError('HOLA_AUTHENTIK_URL is not configured');
    const retryable = opts.retry !== false && isIdempotentAuthentikCall(method, path);
    const timeoutMs = opts.timeoutMs ?? this.config.fetchTimeoutMs;
    const timeoutHint = `${opts.timeoutSetting ?? 'HOLA_AUTHENTIK_FETCH_TIMEOUT_MS'}=${timeoutMs} ms`;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.requestOnce<T>(token, method, path, body, timeoutMs);
      } catch (error) {
        if (!(error instanceof ProvisioningError) || !transientFailures.has(error)) throw error;
        if (!retryable) {
          throw new ProvisioningError(
            `${error.message} (not retried: the call is not idempotent and may already have been applied; ` +
              `each attempt is bounded by ${timeoutHint})`,
            error.details,
          );
        }
        if (opts.retryTimeouts === false && (error.details as { timedOut?: boolean } | undefined)?.timedOut) {
          throw new ProvisioningError(
            `${error.message} (not retried after ${attempt} attempt${attempt === 1 ? '' : 's'}: Authentik is ` +
              `likely still applying it, and another attempt with the same bound cannot finish sooner; ` +
              `each attempt is bounded by ${timeoutHint})`,
            error.details,
          );
        }
        if (attempt >= AUTHENTIK_MAX_ATTEMPTS) {
          throw new ProvisioningError(
            `${error.message} (gave up after ${attempt} attempts; each attempt is bounded by ${timeoutHint})`,
            error.details,
          );
        }
        const base = AUTHENTIK_RETRY_BASE_MS * 2 ** (attempt - 1);
        const delayMs = Math.round(base + this.random() * base * 0.25);
        this.logger.warn('Authentik call failed transiently; retrying', {
          method,
          path,
          attempt,
          delayMs,
          error: error.message,
        });
        await this.sleep(delayMs);
      }
    }
  }

  private async requestOnce<T>(
    token: string,
    method: string,
    path: string,
    body: unknown,
    timeoutMs: number,
  ): Promise<T> {
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.config.authentikUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw authentikCallError(
          `Authentik ${method} ${path} failed: ${res.status}`,
          { status: res.status, body: text },
          TRANSIENT_STATUSES.has(res.status),
        );
      }
      if (res.status === 204) return undefined as T;
      const text = await res.text();
      return (text ? JSON.parse(text) : undefined) as T;
    } catch (error) {
      if (error instanceof ProvisioningError) throw error;
      if (error instanceof Error && error.name === 'AbortError') {
        throw authentikCallError(
          `Authentik ${method} ${path} timed out after ${timeoutMs} ms`,
          { timedOut: true },
          true,
        );
      }
      if (error instanceof SyntaxError) {
        throw new ProvisioningError(`Authentik ${method} ${path} error: ${error.message}`);
      }
      throw authentikCallError(
        `Authentik ${method} ${path} error: ${error instanceof Error ? error.message : String(error)}`,
        undefined,
        true,
      );
    } finally {
      clearTimeout(tid);
    }
  }

  /** DELETE that tolerates an already-absent resource (404) — for teardown. */
  private async apiDeleteIgnoreMissing(path: string): Promise<void> {
    try {
      await this.api('DELETE', path);
    } catch (error) {
      const status = error instanceof ProvisioningError ? (error.details as { status?: number })?.status : undefined;
      if (status === 404) return;
      throw error;
    }
  }
}

interface AuthentikOAuth2Provider {
  pk: number;
  client_id: string;
  client_secret: string;
  property_mappings?: string[];
  /** Authentik 2026.5 and later; absent before. */
  grant_types?: string[];
}

// ---------------------------------------------------------------------------
// Mock backend — no network. Used in test/dev and when HOLA_AUTH_MODE=none.
// ---------------------------------------------------------------------------

export class MockProvisionerService implements ProvisionerService {
  private logger = getLogger().child({ service: 'MockProvisionerService' });

  async healthCheck(): Promise<ServiceHealth> {
    return { healthy: true, lastCheck: new Date() };
  }

  /** No backend to wait for. */
  async waitUntilReady(): Promise<SsoReadiness> {
    return { ready: true, boundMs: 0 };
  }

  assertCanProvisionAuthMode(mode: AuthMode, appName: string): void {
    // Mock backend (test/dev) accepts every mode.
    void mode;
    void appName;
  }

  async provision(input: ProvisionInput): Promise<ProvisionResult> {
    if (input.mode === 'native-oidc' && input.oidc) {
      const slug = slugify(`hola-${input.appName}-${deploymentSuffix(input.deploymentId)}`);
      const clientId = input.existingRef?.clientId ?? `mock-client-${deploymentSuffix(input.deploymentId)}`;
      const clientSecret = `mock-secret-${deploymentSuffix(input.deploymentId)}`;
      const redirectUri = `https://${input.host}${input.oidc.redirectPath}`;
      const issuer = `https://auth.mock/application/o/${slug}/`;
      const names = input.oidc.env;
      const env = names
        ? {
            [names.issuer]: issuer,
            [names.clientId]: clientId,
            [names.clientSecret]: clientSecret,
            ...(names.redirectUri ? { [names.redirectUri]: redirectUri } : {}),
          }
        : {};
      return {
        env,
        credentials: { clientId, clientSecret, issuer, redirectUri },
        ref: input.existingRef ?? { mode: 'native-oidc', providerPk: 1, applicationSlug: slug, clientId },
      };
    }
    if (input.mode === 'forward-auth') {
      const slug = slugify(`hola-${input.appName}-${deploymentSuffix(input.deploymentId)}`);
      return {
        env: {},
        ref: input.existingRef ?? { mode: 'forward-auth', providerPk: 2, applicationSlug: slug, outpostPk: 1 },
        middleware: { name: `ak-${slug}`, outpostUrl: 'http://authentik-server:9000' },
      };
    }
    if (input.mode === 'native-ldap' && input.ldap) {
      const username = slugify(`hola-${input.appName}-${deploymentSuffix(input.deploymentId)}-ldap`);
      const e = input.ldap.env;
      return {
        env: {
          [e.host]: 'authentik-ldap',
          [e.port]: '3389',
          [e.bindDn]: `cn=${username},ou=users,dc=hola,dc=internal`,
          [e.bindPassword]: `mock-ldap-pw-${deploymentSuffix(input.deploymentId)}`,
          [e.baseDn]: 'dc=hola,dc=internal',
        },
        ref: input.existingRef ?? { mode: 'native-ldap', bindAccountPk: 3 },
      };
    }
    // none / unimplemented modes: no-op so a deploy proceeds without auth wiring.
    return { env: {}, ref: { mode: input.mode } };
  }

  async deprovision(input: DeprovisionInput): Promise<void> {
    this.logger.debug('Mock deprovision', { deploymentId: input.deploymentId, mode: input.ref?.mode });
  }

  async provisionPlatformOidc(input: PlatformOidcInput): Promise<PlatformOidcResult> {
    const clientId = 'mock-dashboard-client';
    return {
      issuer: `https://auth.mock/application/o/${DASHBOARD_SLUG}/`,
      clientId,
      redirectUri: `https://${input.host}${input.redirectPath}`,
      audience: clientId,
    };
  }

  async ensureAdminGroup(name: string): Promise<void> {
    this.logger.debug('Mock ensureAdminGroup', { name });
  }

  async ensureBootstrapAdmin(adminGroup: string): Promise<BootstrapAdminResult> {
    this.logger.debug('Mock ensureBootstrapAdmin', { adminGroup });
    return { created: false };
  }

  async ensureLdapOutpost(): Promise<{ token: string; baseDn: string }> {
    this.logger.debug('Mock ensureLdapOutpost');
    return { token: 'mock-ldap-outpost-token', baseDn: 'dc=hola,dc=internal' };
  }

  /** MCP OAuth calls, in order (test inspection). */
  readonly mcpCalls: string[] = [];

  async ensureMcpResource(input: McpResourceInput): Promise<McpResourceResult> {
    this.mcpCalls.push(`ensure:${input.resource}`);
    return {
      issuer: `https://auth.mock/application/o/${MCP_APP_SLUG}/`,
      applicationSlug: MCP_APP_SLUG,
      clientId: 'mock-mcp-client',
      introspectionClientId: 'mock-mcp-introspection-client',
      introspectionClientSecret: 'mock-mcp-introspection-secret',
    };
  }

  async setMcpAccess(userUuid: string, member: boolean): Promise<{ username?: string }> {
    this.mcpCalls.push(`group:${member ? 'add' : 'remove'}:${userUuid}`);
    return { username: 'mock-user' };
  }

  async deleteMcpAccessTokens(userUuid: string): Promise<void> {
    this.mcpCalls.push(`tokens:delete:${userUuid}`);
  }
}

// ---------------------------------------------------------------------------
// None backend — a real no-op used in PRODUCTION when HOLA_AUTH_MODE != authentik.
// ---------------------------------------------------------------------------

/**
 * Auth modes that cannot run without a real auth backend: a `forward-auth` route
 * would be gated by a non-existent outpost and a `native-ldap` app would have no
 * bind account. The None backend refuses these.
 */
const MODES_REQUIRING_BACKEND: ReadonlySet<AuthMode> = new Set(['forward-auth', 'native-ldap']);

/**
 * Single source of truth for the None backend's "this mode needs a backend"
 * rejection, used both as an up-front preflight (`assertCanProvisionAuthMode`,
 * before any deployment state exists) and at provision time (defense in depth).
 * Throws the same actionable error so the wording never diverges.
 */
function assertModeRunnableWithoutBackend(mode: AuthMode, appName: string): void {
  if (MODES_REQUIRING_BACKEND.has(mode)) {
    throw new ProvisioningError(
      `App "${appName}" requires auth mode "${mode}", which needs an auth backend. Set HOLA_AUTH_MODE=authentik to install it.`,
    );
  }
}

/**
 * No-op provisioner for production deployments without an auth backend
 * (`HOLA_AUTH_MODE != authentik`). Issue #110: the Mock provisioner is for
 * test/dev and injects *fake* OIDC creds / a dead forward-auth middleware, which
 * is wrong on a real host — it gave native-oidc apps junk `auth.mock` values and
 * pointed forward-auth apps at a non-existent outpost.
 *
 * Instead this injects NOTHING for modes that can safely run without SSO, and
 * REFUSES the ones that can't:
 *  - `native-oidc` / `none`: no-op — the app keeps its own login.
 *  - `forward-auth` / `native-ldap`: throw — a forward-auth route would be gated
 *    by a dead outpost (unreachable) and an LDAP app would have no bind account,
 *    so fail the deploy loudly with an actionable error rather than ship a broken
 *    app. The operator must enable Authentik for these.
 */
export class NoneProvisionerService implements ProvisionerService {
  private logger = getLogger().child({ service: 'NoneProvisionerService' });

  async healthCheck(): Promise<ServiceHealth> {
    return { healthy: true, lastCheck: new Date() };
  }

  /** `HOLA_AUTH_MODE=none`: no backend, so nothing ever waits on one (#774). */
  async waitUntilReady(): Promise<SsoReadiness> {
    return { ready: true, boundMs: 0 };
  }

  assertCanProvisionAuthMode(mode: AuthMode, appName: string): void {
    assertModeRunnableWithoutBackend(mode, appName);
  }

  async provision(input: ProvisionInput): Promise<ProvisionResult> {
    // Defense in depth: callers should preflight via assertCanProvisionAuthMode,
    // but never start a stack we can't actually gate.
    assertModeRunnableWithoutBackend(input.mode, input.appName);
    if (input.mode === 'native-oidc') {
      this.logger.info('No auth backend; skipping native-oidc provisioning — app keeps its own login', {
        deploymentId: input.deploymentId,
        appName: input.appName,
      });
    }
    return { env: {}, ref: { mode: input.mode } };
  }

  async deprovision(input: DeprovisionInput): Promise<void> {
    // Nothing was ever provisioned.
    this.logger.debug('No-op deprovision', { deploymentId: input.deploymentId, mode: input.ref?.mode });
  }

  async provisionPlatformOidc(): Promise<PlatformOidcResult> {
    // Never reached in production: initializePlatformAuth() bails when mode != authentik.
    throw new ProvisioningError('Dashboard OIDC requires HOLA_AUTH_MODE=authentik');
  }

  async ensureAdminGroup(): Promise<void> {
    // No auth backend to hold a group.
  }

  async ensureBootstrapAdmin(): Promise<BootstrapAdminResult> {
    return { created: false };
  }

  /** No auth backend, so there is no directory to serve and nothing to wire. */
  async ensureLdapOutpost(): Promise<{ token: string; baseDn: string }> {
    throw new ProvisioningError(
      'Cannot provision an LDAP outpost without an auth backend (HOLA_AUTH_MODE is not authentik)',
    );
  }

  async ensureMcpResource(input: McpResourceInput): Promise<McpResourceResult> {
    void input;
    throw new ProvisioningError('MCP OAuth requires HOLA_AUTH_MODE=authentik');
  }

  async setMcpAccess(userUuid: string, member: boolean): Promise<{ username?: string }> {
    void userUuid;
    void member;
    throw new ProvisioningError('MCP OAuth requires HOLA_AUTH_MODE=authentik');
  }

  async deleteMcpAccessTokens(userUuid: string): Promise<void> {
    void userUuid;
    throw new ProvisioningError('MCP OAuth requires HOLA_AUTH_MODE=authentik');
  }
}
