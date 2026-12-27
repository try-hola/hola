/**
 * Routing Service - Traefik host routing (issue #16)
 *
 * Owns the canonical routing-rule schema and is the single authority for:
 * - generating a deterministic Traefik routing rule for a deployment,
 * - validating host conflicts against the active routing map,
 * - emitting deterministic Traefik dynamic (file-provider) configuration,
 * - emitting the platform's own "core" routes (the Hola UI, the Traefik
 *   dashboard, and — when SSO is on — the Authentik login UI) into the same
 *   file provider, so Traefik needs no Docker provider and no Docker socket,
 * - atomically activating/removing routes on promote/rollback/delete, and
 * - reconciling routing from persisted deployments on restart.
 *
 * Ingress is host-based and Traefik-only: apps are reached at
 * `<appName>.<baseDomain>` with no per-app host ports.
 */

import { stringify as stringifyYAML } from 'yaml';
import type {
  TraefikRoutingRule,
  TraefikRoutingMap,
  RoutingConflict,
  GetSubdomainAvailabilityResponse,
} from '@hola/shared';
import { slugifySubdomain, isValidSubdomain, HOLA_IDENTITY_SECRET_HEADER } from '@hola/shared';

import { getLogger } from '../../lib/logger';
import type { HealthCheckable, ServiceHealth } from './types';
import type { StorageService } from './storage';
import { resolveMcpSettings, type McpSettingReason } from './mcp/settings';

const ROUTING_MAP_PATH = 'runtime/traefik/routing-map.json';
const DYNAMIC_CONFIG_PATH = 'runtime/traefik/dynamic.yml';
// Platform routes (UI / dashboard / Authentik) live in their OWN file so the
// per-app `persist()` (which rewrites dynamic.yml) never clobbers them. Traefik's
// file provider merges every file in the watched directory.
const CORE_CONFIG_PATH = 'runtime/traefik/core.yml';
// The MCP route has its own file for the same reason (spec 002, slice 03, D03-9): its writer runs
// on a different schedule and neither the per-app nor the core writer may clobber it.
const MCP_CONFIG_PATH = 'runtime/traefik/mcp.yml';
const DEFAULT_BASE_DOMAIN = 'local.hola';

export interface GenerateRuleInput {
  deploymentId: string;
  appName: string;
  /**
   * DNS label the app is routed under — the host becomes `<subdomain>.<domain>`
   * (#246). Omitted for pre-multi-instance deployments, which fall back to
   * `appName` so their host is unchanged.
   */
  subdomain?: string;
  /** Internal container/service port Traefik forwards to (defaults to 80). */
  port?: number;
}

/**
 * A platform-owned ("core") Traefik route. These are the Hola server's own
 * services — not deployed apps — that used to be discovered via Docker labels.
 * Emitting them through the file provider lets the stack drop the Docker
 * provider and the mounted Docker socket from Traefik entirely.
 */
export interface CoreRoute {
  /** Stable router/service key, e.g. `hola-web`. */
  name: string;
  /** Host the router matches, e.g. `app.example.com`. */
  host: string;
  /** Upstream URL (e.g. `http://hola-web:80`). Omit when `service` is set. */
  url?: string;
  /** Reference a built-in Traefik service instead of a load balancer
   *  (e.g. `api@internal` for the dashboard). Mutually exclusive with `url`. */
  service?: string;
  /**
   * htpasswd-format entries (`user:$2b$…`) for a Traefik `basicAuth` middleware
   * gating this router (F07). Pre-hashed by the caller, never a plaintext
   * password: `renderCoreConfig` must stay a pure, deterministic function of
   * its input, and bcrypt salts randomly.
   */
  basicAuthUsers?: string[];
  /**
   * Answer every request with a temporary redirect to this origin (path and
   * query preserved) instead of proxying (hola#603). No upstream service.
   */
  redirectTo?: string;
}

/**
 * Whether the bare base domain redirects to the dashboard (hola#603). On by
 * default; `HOLA_ROOT_REDIRECT=off|false|0|no` opts out. Returns the base host
 * to redirect, or undefined when there is nothing to do: no explicit base
 * domain, no dashboard domain, the two are the same name, or another platform
 * route (Authentik, the Traefik dashboard) is served on the bare name.
 */
export function rootRedirectHost(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const flag = env.HOLA_ROOT_REDIRECT?.trim().toLowerCase();
  if (flag && ['off', 'false', '0', 'no'].includes(flag)) return undefined;
  const base = env.HOLA_BASE_DOMAIN?.trim().toLowerCase();
  const ui = env.HOLA_DOMAIN?.trim().toLowerCase();
  if (!base || !ui || base === ui) return undefined;
  // A platform service already answers on the bare name: a second router with
  // the same Host rule would make Traefik pick one arbitrarily, so the redirect
  // could shadow sign-in or the Traefik dashboard. Never emit it then.
  const taken = [env.HOLA_AUTHENTIK_DOMAIN, env.TRAEFIK_DASHBOARD_DOMAIN].map((h) => h?.trim().toLowerCase());
  if (taken.includes(base)) return undefined;
  return base;
}

/** Default Basic-auth username for the Traefik dashboard (F07). */
const DASHBOARD_DEFAULT_USER = 'admin';

/**
 * Whether the Traefik dashboard/API route may be published, and under what
 * credential (F07).
 *
 * `TRAEFIK_DASHBOARD_DOMAIN` being merely *set* used to be the entire opt-in:
 * the router was emitted with TLS and nothing else, publishing Traefik's
 * `api@internal` — every route, service, middleware and TLS setting on the
 * host, including the existence and hostname of every installed app — to
 * anyone who could resolve that name. Hola's own API authentication is not on
 * that request path and never was; the dashboard is Traefik answering for
 * itself.
 *
 * A credential is now a precondition for publishing it at all, which is why
 * this returns a *status* rather than a boolean: "domain set, no credential" is
 * a distinct, operator-visible state that the caller logs, and is deliberately
 * not the same as "no dashboard configured".
 */
export type DashboardRouteStatus =
  /** No `TRAEFIK_DASHBOARD_DOMAIN`: nothing to publish, nothing to warn about. */
  | { state: 'unconfigured' }
  /** Domain set but no credential: the route is NOT emitted. */
  | { state: 'blocked'; host: string }
  /** Domain plus credential: the route is emitted behind `basicAuth`. */
  | { state: 'protected'; host: string; users: string[] };

/**
 * Resolve the dashboard's publication status from the environment.
 *
 * **Basic auth, not forward-auth or an IP allowlist**, for three reasons.
 * Forward-auth would need Authentik running, which makes the dashboard
 * unavailable on `HOLA_AUTH_MODE=none` and would mean provisioning an Authentik
 * proxy provider + application for a host that is not a Hola app — a new branch
 * through `ProvisionerService`, which is built entirely around app deployments.
 * An `ipAllowList` is not authentication (the finding asks for administrator
 * authorization), requires the operator to know their own source CIDR, and is
 * silently wrong behind a reverse proxy or CGNAT. Basic auth is self-contained,
 * behaves identically in `none` and `authentik` mode, needs no running IdP, and
 * this module already emits exactly this middleware for `protectedBypassPaths`.
 * It is a diagnostic UI behind TLS, not a credential store.
 *
 * The password is generated per-install by `scripts/install.sh` (idempotently,
 * so `hola update` mints one for a host that predates this) — so an operator who
 * was relying on the dashboard keeps it across the upgrade, now authenticated,
 * rather than silently losing it.
 */
export function traefikDashboardStatus(env: NodeJS.ProcessEnv = process.env): DashboardRouteStatus {
  const host = env.TRAEFIK_DASHBOARD_DOMAIN?.trim();
  if (!host) return { state: 'unconfigured' };
  const password = env.TRAEFIK_DASHBOARD_PASSWORD?.trim();
  if (!password) return { state: 'blocked', host };
  const user = env.TRAEFIK_DASHBOARD_USER?.trim() || DASHBOARD_DEFAULT_USER;
  return { state: 'protected', host, users: [`${user}:${hashBasicAuthSecret(password)}`] };
}

/**
 * Every host the platform reserves for itself, whether or not a route is
 * actually emitted for it (#246).
 *
 * Deliberately NOT derived from `coreRoutesFromEnv`: a dashboard domain whose
 * credential is missing emits no route, but must still not become claimable by
 * an app — otherwise a host that is one `.env` edit away from serving the
 * dashboard could have that name taken out from under it in the meantime. This
 * is also the cheap path (`checkSubdomain` calls it per request), and it does
 * no bcrypt work.
 */
export function reservedCoreHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
  // The bare base domain is reserved whether or not the redirect is on
  // (hola#603): no app may claim it, so opting back in never displaces one.
  const hosts = [
    env.HOLA_DOMAIN,
    env.TRAEFIK_DASHBOARD_DOMAIN,
    env.HOLA_AUTHENTIK_DOMAIN,
    env.HOLA_BASE_DOMAIN,
    env.HOLA_MCP_DOMAIN,
  ]
    .map((h) => h?.trim())
    .filter((h): h is string => Boolean(h));
  return new Set(hosts);
}

/**
 * Build the platform's core routes from the process environment. Hosts that are
 * unset are skipped (e.g. dev without a real domain); the Authentik route is
 * only emitted when SSO is enabled, and the Traefik dashboard only when it has
 * a credential (F07 — see `traefikDashboardStatus`).
 *
 * Called once at startup: it hashes the dashboard password, which is bcrypt and
 * therefore deliberately slow. Use `reservedCoreHosts` for the per-request
 * "which hosts are taken" question.
 */
export function coreRoutesFromEnv(env: NodeJS.ProcessEnv = process.env): CoreRoute[] {
  const routes: CoreRoute[] = [];
  const uiHost = env.HOLA_DOMAIN?.trim();
  if (uiHost) routes.push({ name: 'hola-web', host: uiHost, url: 'http://hola-web:80' });
  // The dashboard is Traefik's built-in api@internal service (enabled by --api).
  const dashboard = traefikDashboardStatus(env);
  if (dashboard.state === 'protected') {
    routes.push({
      name: 'traefik-dashboard',
      host: dashboard.host,
      service: 'api@internal',
      basicAuthUsers: dashboard.users,
    });
  }
  if ((env.HOLA_AUTH_MODE?.trim() || 'none') === 'authentik') {
    const authHost = env.HOLA_AUTHENTIK_DOMAIN?.trim();
    if (authHost) routes.push({ name: 'authentik', host: authHost, url: 'http://authentik-server:9000' });
  }
  const rootHost = rootRedirectHost(env);
  if (rootHost && uiHost) routes.push({ name: 'hola-root-redirect', host: rootHost, redirectTo: `https://${uiHost}` });
  return routes;
}

export interface RoutingService extends HealthCheckable {
  /** Base domain that apps are exposed under (e.g. `local.hola`). */
  baseDomain(): string;
  /** Build a deterministic routing rule for a deployment. */
  generateRule(input: GenerateRuleInput): TraefikRoutingRule;
  /** Conflicts if the rule's host is already owned by a different deployment. */
  validateRule(rule: TraefikRoutingRule): Promise<RoutingConflict[]>;
  /** Whether a candidate subdomain (or name to slugify) is free to route (#246). */
  checkSubdomain(input: string): Promise<GetSubdomainAvailabilityResponse>;
  /** Add/replace a deployment's route and re-emit dynamic config (atomic). */
  activateRoute(rule: TraefikRoutingRule): Promise<void>;
  /** Remove a deployment's route(s) and re-emit dynamic config (atomic). */
  deactivateRoute(deploymentId: string): Promise<void>;
  /** Replace the entire routing map (used to rebuild from persisted state). */
  reconcile(rules: TraefikRoutingRule[]): Promise<void>;
  getRoutingMap(): Promise<TraefikRoutingMap>;
  /** (Re)write the platform's core routes (UI/dashboard/Authentik) into the
   *  file provider. Idempotent; called once at startup. */
  emitCoreRoutes(routes: CoreRoute[]): Promise<void>;
  /** Write (or, when `undefined`, remove) the MCP route's own file (spec 002, slice 03, D03-9). */
  emitMcpRoute(route: McpRoute | undefined): Promise<void>;
}

/** The MCP route: `Host(host)` for `/mcp` and its metadata path, served by the gateway. No auth middleware of its own. */
export interface McpRoute {
  host: string;
  /** The gateway's address on `hola` (`http://<ip>:3000`, `readGatewayUrl`), never its container name (#779). */
  url: string;
  /** Source ranges allowed to connect; absent = public exposure. */
  sourceRange?: string[];
  /** Requests held open on the route at once, across all clients (`HOLA_MCP_MAX_IN_FLIGHT`). */
  maxInFlight: number;
}

export type McpRouteWithheldReason =
  | 'provider-disabled'
  | 'domain-unset'
  | 'gateway-absent'
  | 'adapter-absent'
  | 'exposure-public-needs-auth'
  | McpSettingReason;

export type McpRouteDecision =
  { state: 'emitted'; route: McpRoute } | { state: 'withheld'; reason: McpRouteWithheldReason };

/** What the caller knows that the environment does not. */
export interface McpRouteContext {
  providerEnabled: boolean;
  /** The gateway and adapter containers exist. */
  gatewayContainer: boolean;
  adapterContainer: boolean;
  /**
   * The gateway's URL by its own IPv4 on `hola` (`readGatewayUrl`); absent when it could not be read.
   * Never the container name: under enforced isolation the name resolves to the gateway's address on
   * an app network Traefik shares with it, which the gateway's front rule refuses (#779).
   */
  gatewayUrl?: string;
  /**
   * The operator's exposure choice (slice 05, D05-4). When given it wins over `HOLA_MCP_EXPOSURE`,
   * including an environment value that would otherwise be a problem.
   */
  exposure?: 'private' | 'public';
}

/**
 * Whether the MCP route may be published, and as what. Every precondition is a named reason, in a
 * fixed order; a setting that is present but out of range withholds the route rather than being
 * replaced by a default. The route has no authentication of its own (the adapter behind it is the
 * only gate), so it is never emitted without the gateway and the adapter containers.
 */
export function mcpRouteDecision(env: NodeJS.ProcessEnv, ctx: McpRouteContext): McpRouteDecision {
  if (!ctx.providerEnabled) return { state: 'withheld', reason: 'provider-disabled' };
  const settings = resolveMcpSettings(env);
  const exposure = ctx.exposure ?? settings.exposure;
  const problem = settings.problems.find((p) => !(ctx.exposure !== undefined && p.reason === 'exposure-unsupported'));
  if (problem) return { state: 'withheld', reason: problem.reason };
  if (!settings.domain) return { state: 'withheld', reason: 'domain-unset' };
  if (exposure === 'public' && (env.HOLA_AUTH_MODE?.trim() || 'none') === 'none')
    return { state: 'withheld', reason: 'exposure-public-needs-auth' };
  if (!ctx.gatewayContainer || !ctx.gatewayUrl) return { state: 'withheld', reason: 'gateway-absent' };
  if (!ctx.adapterContainer) return { state: 'withheld', reason: 'adapter-absent' };
  return {
    state: 'emitted',
    route: {
      host: settings.domain,
      url: ctx.gatewayUrl,
      ...(exposure === 'private' ? { sourceRange: settings.privateSources } : {}),
      maxInFlight: settings.maxInFlightRequests,
    },
  };
}

/** The request header the MCP route's in-flight cap groups on; set and removed by Traefik, never forwarded. */
export const MCP_INFLIGHT_BUCKET_HEADER = 'X-Hola-Mcp-Inflight';

/** The MCP route's Traefik file (deterministic). */
function renderMcpRouteConfig(route: McpRoute, baseDomain: string, certResolver?: string): string {
  const router: Record<string, unknown> = {
    rule: `Host(\`${route.host}\`) && (Path(\`/mcp\`) || Path(\`/.well-known/oauth-protected-resource/mcp\`))`,
    service: 'hola-mcp',
    entryPoints: ['websecure'],
    tls: routerTlsBlock(baseDomain, certResolver),
  };
  // The source check runs first, so a refused source never occupies an in-flight slot. The bound is one
  // bucket for the whole route, not one per client address. Grouping by request host would not be one:
  // Traefik keys that on the raw Host header, so `MCP.example.com` or `mcp.example.com:443` match the
  // router and each get a bucket of their own. Instead every request carries the same value in a header
  // Hola sets (overwriting any client value), the cap groups on it, and the header is removed again
  // before the request leaves for the gateway.
  const middlewares: Record<string, unknown> = {
    ...(route.sourceRange ? { 'hola-mcp-private': { ipAllowList: { sourceRange: route.sourceRange } } } : {}),
    'hola-mcp-inflight-bucket': { headers: { customRequestHeaders: { [MCP_INFLIGHT_BUCKET_HEADER]: 'route' } } },
    'hola-mcp-inflight': {
      inFlightReq: { amount: route.maxInFlight, sourceCriterion: { requestHeaderName: MCP_INFLIGHT_BUCKET_HEADER } },
    },
    'hola-mcp-inflight-unbucket': { headers: { customRequestHeaders: { [MCP_INFLIGHT_BUCKET_HEADER]: '' } } },
  };
  router.middlewares = Object.keys(middlewares);
  const http: Record<string, unknown> = {
    routers: { 'hola-mcp': router },
    services: { 'hola-mcp': { loadBalancer: { servers: [{ url: route.url }] } } },
    middlewares,
  };
  return stringifyYAML({ http });
}

/** Build a deterministic routing rule (pure; shared by real and mock services). */
function buildRule(input: GenerateRuleInput, domain: string): TraefikRoutingRule {
  // The public host is derived from the per-deployment subdomain (#246), falling
  // back to the app id for deployments minted before multi-instance — so an
  // existing install (and the typical first install, where subdomain == app id)
  // keeps `<app>.<domain>`.
  const host = `${input.subdomain || input.appName}.${domain}`;
  // The deployment id is already a compact, unique `<slug>-<hash>` (it embeds the
  // app slug), so use it whole — truncating it would collide between two installs
  // of the same app.
  return {
    deploymentId: input.deploymentId,
    appName: input.appName,
    host,
    domain,
    serviceName: input.deploymentId,
    networkName: `hola-${input.deploymentId}`,
    port: input.port,
    createdAt: new Date().toISOString(),
  };
}

/** Conflicts for a rule whose host is already owned by a different deployment. */
function conflictsFor(rule: TraefikRoutingRule, map: TraefikRoutingMap): RoutingConflict[] {
  const existing = map[rule.host];
  if (existing && existing.deploymentId !== rule.deploymentId) {
    return [
      {
        conflictingDeploymentId: existing.deploymentId,
        conflictingAppName: existing.appName,
        conflictingHost: existing.host,
        message: `Host '${rule.host}' is already in use by deployment ${existing.deploymentId}`,
      },
    ];
  }
  return [];
}

/**
 * Resolve whether a candidate subdomain is free (#246). Pure: the caller supplies
 * the active routing map and the set of reserved core hosts (the dashboard,
 * Traefik dashboard, Authentik). Slugifies the input, then rejects an invalid DNS
 * label, a reserved host, or a host already owned by another deployment.
 */
function availabilityFor(
  input: string,
  map: TraefikRoutingMap,
  domain: string,
  reservedHosts: Set<string>,
): GetSubdomainAvailabilityResponse {
  const subdomain = slugifySubdomain(input);
  const host = `${subdomain}.${domain}`;
  if (!subdomain || !isValidSubdomain(subdomain)) {
    return { subdomain, host, available: false, reason: 'invalid' };
  }
  if (reservedHosts.has(host)) {
    return { subdomain, host, available: false, reason: 'reserved' };
  }
  if (map[host]) {
    return { subdomain, host, available: false, reason: 'taken' };
  }
  return { subdomain, host, available: true };
}

/** Map keyed by host, in deterministic (sorted) host order. */
function sortedMap(rules: TraefikRoutingRule[]): TraefikRoutingMap {
  const map: TraefikRoutingMap = {};
  for (const rule of [...rules].sort((a, b) => a.host.localeCompare(b.host))) {
    map[rule.host] = rule;
  }
  return map;
}

// Identity headers Authentik's outpost returns and Traefik must copy upstream.
const AUTHENTIK_AUTH_RESPONSE_HEADERS = [
  'X-authentik-username',
  'X-authentik-groups',
  'X-authentik-email',
  'X-authentik-name',
  'X-authentik-uid',
  'X-authentik-jwt',
];

/**
 * One shared middleware, first on EVERY app router: drop any identity header the
 * client sent. Authentik's headers only mean something when Authentik set them,
 * which happens on exactly one router per app — the forward-auth-gated one, where
 * the forwardAuth middleware that runs next replaces them with its verified
 * values. Everywhere else (bypass and protected-bypass routers, which skip the
 * gate by design, and every router of an app with no gate at all) Traefik would
 * otherwise forward a client's `X-authentik-username: admin` untouched, and an
 * app that logs users in from that header — calibre-web, paperless-ngx, dozzle —
 * would believe it, because the request genuinely arrives from Traefik. The
 * identity secret header is stripped for the same reason. Traefik's `headers`
 * middleware deletes a request header whose configured value is empty.
 */
const STRIP_IDENTITY_MIDDLEWARE = 'hola-strip-identity';

function stripIdentityMiddleware(): Record<string, unknown> {
  const strip: Record<string, string> = {};
  for (const header of [...AUTHENTIK_AUTH_RESPONSE_HEADERS, HOLA_IDENTITY_SECRET_HEADER]) strip[header] = '';
  return { headers: { customRequestHeaders: strip } };
}

/**
 * HTTP Strict Transport Security on every HTTPS router Hola emits (hola#708).
 *
 * Apps and the platform's own routes are served over TLS only (`websecure`, or
 * the loopback `uploads` lane that also terminates TLS), but a browser that
 * first reaches a host over plain HTTP was never told to stay on HTTPS. Each
 * router therefore carries a `headers` middleware with `stsSeconds`.
 *
 * Conservative by design:
 * - `max-age` is 180 days: long enough to be useful (and the minimum Nextcloud's
 *   own security scan accepts), short enough that a host taken off HTTPS
 *   recovers within months, not years.
 * - never `preload`: that is a submission to browser vendors, an operator's call.
 * - `includeSubDomains` only when the operator opts in with
 *   `HOLA_HSTS=include-subdomains`: it pins every name under the host, which is
 *   only safe for an operator who owns the whole domain.
 * - `HOLA_HSTS=off` emits no HSTS at all.
 *
 * Traefik only sends the header on a TLS request (`forceSTSHeader` is left
 * off), so a router reached over plain HTTP — the development overlay's
 * HTTP-only entrypoint, for one — never sends it even if one were attached
 * there. The MCP route has no browser client and gets none.
 */
export const HSTS_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

export type HstsSetting = { enabled: false } | { enabled: true; includeSubdomains: boolean };

/** Judge `HOLA_HSTS`: blank or `on` (default), `include-subdomains`, `off`. Anything else is refused. */
export function parseHstsSetting(
  raw: string | undefined,
): { ok: true; setting: HstsSetting } | { ok: false; message: string } {
  const value = raw?.trim().toLowerCase() ?? '';
  if (value === '' || value === 'on') return { ok: true, setting: { enabled: true, includeSubdomains: false } };
  if (value === 'include-subdomains') return { ok: true, setting: { enabled: true, includeSubdomains: true } };
  if (['off', 'false', '0', 'no'].includes(value)) return { ok: true, setting: { enabled: false } };
  return { ok: false, message: `HOLA_HSTS='${raw?.trim()}' is not one of on, include-subdomains or off` };
}

/** Middleware names: one per file, since Traefik skips a name defined twice across the file provider. */
const HSTS_MIDDLEWARE = 'hola-hsts';
const CORE_HSTS_MIDDLEWARE = 'hola-core-hsts';

function hstsMiddleware(setting: Extract<HstsSetting, { enabled: true }>): Record<string, unknown> {
  return {
    headers: {
      stsSeconds: HSTS_MAX_AGE_SECONDS,
      stsIncludeSubdomains: setting.includeSubdomains,
      stsPreload: false,
    },
  };
}

/**
 * The TLS block stamped on every emitted router.
 *
 * Empty `tls: {}` keeps the entrypoint's default cert resolver with on-demand,
 * per-host issuance (the HTTP-01 default). In **wildcard mode** — DNS-01, where
 * the compose `dns01` overlay sets `HOLA_TLS_CERT_RESOLVER` on the server — every
 * router must carry the wildcard `tls.domains` itself: Traefik v3 does **not**
 * proactively resolve an entrypoint-level `tls.domains` when routers emit an
 * empty `tls: {}`, so without this the `*.<base>` cert is never requested and
 * Traefik serves its self-signed default. A fresh object per call avoids the
 * YAML serializer emitting anchor/alias references for the repeated block.
 */
function routerTlsBlock(baseDomain: string, certResolver?: string): Record<string, unknown> {
  if (!certResolver) return {};
  return { certResolver, domains: [{ main: baseDomain, sans: [`*.${baseDomain}`] }] };
}

// Bcrypt cost for the htpasswd-format hashes Traefik's basicAuth middleware
// verifies against — `protectedBypassPaths` credentials, and the Traefik
// dashboard's own (F07). 10 matches htpasswd's own `-B` default and is the
// standard balance of brute-force resistance vs. per-request verification cost
// for a middleware that runs on every matching request.
const BASIC_AUTH_BCRYPT_COST = 10;

/**
 * Hash a raw secret into the htpasswd-format bcrypt hash Traefik's basicAuth
 * middleware expects for a `users: ["name:hash"]` entry.
 * Traefik's basicAuth (go-http-auth) recognizes bcrypt hashes prefixed `$2a$`,
 * `$2b$`, `$2x$`, or `$2y$`; Bun's built-in `Bun.password` (bcrypt algorithm)
 * produces `$2b$`-prefixed hashes, so no extra hashing dependency is needed here
 * (the server only ever runs under Bun — see packages/server/Dockerfile).
 */
function hashBasicAuthSecret(secret: string): string {
  return Bun.password.hashSync(secret, { algorithm: 'bcrypt', cost: BASIC_AUTH_BCRYPT_COST });
}

/**
 * The large-upload lane (spec 015, hola#623).
 *
 * Traefik's `readTimeout` bounds a whole request INCLUDING its body and is set
 * per entrypoint only — there is no per-router read timeout. Raising it on
 * `websecure` would loosen every app on the host. The compose stack instead
 * defines a second, loopback-only entrypoint `uploads` with a bounded longer
 * timeout (and PROXY-protocol trust for loopback alone) and tells the server
 * it exists with `HOLA_INGRESS_UPLOAD_LANE=on`. For a host whose active
 * release declared `ingress.largeUploads`, a TLS-passthrough TCP router on
 * `websecure` (keyed on that host's SNI) hands the raw connection to the
 * lane, and the host's HTTP routers — the same middlewares, gate and identity
 * strip — listen there instead of on `websecure` (an HTTPS router on
 * `websecure` would win the SNI match and bypass the lane). Nothing changes
 * for any other host. Not used in
 * wildcard (DNS-01) mode — see `RealRoutingService.laneUsable`.
 */
export const UPLOAD_LANE_ENTRYPOINT = 'uploads';
export const UPLOAD_LANE_SERVICE = 'hola-upload-lane';
/** The lane's loopback listener; must match `--entrypoints.uploads.address`. */
export const UPLOAD_LANE_ADDRESS = '127.0.0.1:8443';

/** True when the stack advertises the lane. Anything but `on` is off. */
export function uploadLaneEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.HOLA_INGRESS_UPLOAD_LANE?.trim().toLowerCase() === 'on';
}

/**
 * The lane's `readTimeout` (hola#641). The operator sets it with
 * `HOLA_UPLOAD_LANE_READ_TIMEOUT`; both compose files pass the same value to
 * Traefik's `uploads` entrypoint and to the server, defaulting to 3600s. It is
 * bounded to 60s..6h: below that the lane is pointless, above it one slow
 * client can hold a connection for most of a day. The accepted form is a whole
 * number with an optional single unit (`s`, `m`, `h`; bare = seconds). An
 * out-of-bounds or malformed value is refused, never clamped: `scripts/up.sh`
 * will not start the stack with it, and a server started some other way (a
 * bare `docker compose up`) does not route to a lane whose timeout it cannot
 * vouch for. `scripts/_common.sh` (`upload_lane_read_timeout_error`) applies
 * the same rule; keep the two in step.
 */
export const UPLOAD_LANE_READ_TIMEOUT_DEFAULT = '3600s';
export const UPLOAD_LANE_READ_TIMEOUT_MIN_SECONDS = 60;
export const UPLOAD_LANE_READ_TIMEOUT_MAX_SECONDS = 6 * 60 * 60;

export type UploadLaneReadTimeout = { ok: true; seconds: number } | { ok: false; message: string };

/** Judge a `HOLA_UPLOAD_LANE_READ_TIMEOUT` value (unset or blank ⇒ the default). */
export function parseUploadLaneReadTimeout(raw: string | undefined): UploadLaneReadTimeout {
  const value = raw?.trim() || UPLOAD_LANE_READ_TIMEOUT_DEFAULT;
  const bounds = `between ${UPLOAD_LANE_READ_TIMEOUT_MIN_SECONDS}s and ${UPLOAD_LANE_READ_TIMEOUT_MAX_SECONDS / 3600}h`;
  const match = /^([1-9][0-9]{0,5})([smh]?)$/.exec(value);
  if (!match) {
    return {
      ok: false,
      message: `HOLA_UPLOAD_LANE_READ_TIMEOUT='${value}' is not a duration like 3600s, 90m or 2h; it must be ${bounds}`,
    };
  }
  const unit = match[2] === 'h' ? 3600 : match[2] === 'm' ? 60 : 1;
  const seconds = Number(match[1]) * unit;
  if (seconds < UPLOAD_LANE_READ_TIMEOUT_MIN_SECONDS || seconds > UPLOAD_LANE_READ_TIMEOUT_MAX_SECONDS) {
    return { ok: false, message: `HOLA_UPLOAD_LANE_READ_TIMEOUT='${value}' is out of bounds; it must be ${bounds}` };
  }
  return { ok: true, seconds };
}

/** Render the Traefik file-provider dynamic config for a routing map (deterministic). */
function renderDynamicConfig(
  map: TraefikRoutingMap,
  baseDomain: string,
  certResolver?: string,
  uploadLane = false,
  hsts: HstsSetting = { enabled: false },
): string {
  const routers: Record<string, unknown> = {};
  const services: Record<string, unknown> = {};
  const middlewares: Record<string, unknown> = {};
  const tcpRouters: Record<string, unknown> = {};

  for (const host of Object.keys(map).sort()) {
    const rule = map[host];
    // A held host is reserved for its deployment but has no route (private
    // ingress in `tailscale-only` exposure, #596): no router, service or
    // middleware of any kind is emitted for it — the upload lane included.
    if (rule.held) continue;
    const routersBefore = new Set(Object.keys(routers));
    const router: Record<string, unknown> = {
      rule: `Host(\`${host}\`)`,
      service: rule.serviceName,
      entryPoints: ['websecure'],
      tls: routerTlsBlock(baseDomain, certResolver),
    };

    // Every app router strips client-sent identity headers first; a gated router
    // then has the gate set the verified ones. See STRIP_IDENTITY_MIDDLEWARE.
    router.middlewares = [STRIP_IDENTITY_MIDDLEWARE];
    middlewares[STRIP_IDENTITY_MIDDLEWARE] = stripIdentityMiddleware();

    if (rule.forwardAuth) {
      const mwName = rule.forwardAuth.name;
      const outpost = rule.forwardAuth.outpostUrl.replace(/\/+$/, '');
      // Gate the app's router behind the outpost.
      router.middlewares = [STRIP_IDENTITY_MIDDLEWARE, mwName];
      // The identity secret is set AFTER the gate, on this router alone: it is
      // the app's proof that the identity headers beside it came from Authentik.
      // Never on a bypass router (no gate ran) or the outpost router (not the
      // app). A client-sent copy is already stripped above, and a `headers`
      // middleware overwrites rather than appends.
      if (rule.forwardAuth.identitySecret) {
        const identityMwName = `${rule.serviceName}-identity-secret`;
        middlewares[identityMwName] = {
          headers: { customRequestHeaders: { [HOLA_IDENTITY_SECRET_HEADER]: rule.forwardAuth.identitySecret } },
        };
        router.middlewares = [STRIP_IDENTITY_MIDDLEWARE, mwName, identityMwName];
      }
      middlewares[mwName] = {
        forwardAuth: {
          address: `${outpost}/outpost.goauthentik.io/auth/traefik`,
          trustForwardHeader: true,
          authResponseHeaders: AUTHENTIK_AUTH_RESPONSE_HEADERS,
        },
      };
      // Higher-priority router sends the outpost's own auth/callback endpoints to
      // Authentik (without this, login/callback 404s). Priority beats the Host router.
      const outpostRouter = `${rule.serviceName}-ak-outpost`;
      const outpostService = `${rule.serviceName}-ak-outpost`;
      routers[outpostRouter] = {
        rule: `Host(\`${host}\`) && PathPrefix(\`/outpost.goauthentik.io/\`)`,
        service: outpostService,
        priority: 100,
        entryPoints: ['websecure'],
        tls: routerTlsBlock(baseDomain, certResolver),
      };
      services[outpostService] = {
        loadBalancer: { servers: [{ url: outpost }] },
      };

      // Forward-auth exemptions (#356): for each declared bypass prefix, emit a
      // higher-priority router that matches Host && PathPrefix and routes STRAIGHT
      // to the app service with NO forward-auth middleware — so a non-browser
      // client can reach an app API path the app guards with its own credential
      // (e.g. remo's /api/v1/setup/). Same shape as the outpost router above,
      // reusing the app's own service (emitted below). Priority beats the Host
      // router so the exemption wins for those paths.
      (rule.forwardAuth.bypassPaths ?? []).forEach((prefix, i) => {
        routers[`${rule.serviceName}-bypass-${i}`] = {
          rule: `Host(\`${host}\`) && PathPrefix(\`${prefix}\`)`,
          service: rule.serviceName,
          priority: 100,
          entryPoints: ['websecure'],
          tls: routerTlsBlock(baseDomain, certResolver),
          middlewares: [STRIP_IDENTITY_MIDDLEWARE],
        };
      });

      // Protected bypass exemptions: same shape as the unprotected loop above
      // (higher-priority router, straight to the app service, no forward-auth
      // middleware), but for a client that needs SOME auth rather than none — so
      // each such router instead carries a Basic-auth middleware, ONE per
      // deployment shared across every declared prefix (not one per prefix; the
      // credential is deployment-wide). `bypassAuthSecret` is the app's own
      // plaintext secret, resolved by the caller from its active appEnv (see
      // AppAuthConfig.forwardAuth.bypassAuthPasswordEnv); it's hashed HERE, at
      // render time, rather than at resolution, so hashing stays colocated with
      // Traefik-format concerns. Traefik's basicAuth middleware accepts htpasswd-
      // format bcrypt hashes (the `$2a$`/`$2b$`/`$2x$`/`$2y$`-prefixed form); a
      // fresh hash per render is fine — Basic-auth verification only checks the
      // hash against the submitted password, never against a prior render's hash.
      const protectedPrefixes = rule.forwardAuth.protectedBypassPaths ?? [];
      if (protectedPrefixes.length > 0 && rule.forwardAuth.bypassAuthSecret) {
        const basicAuthMwName = `${rule.serviceName}-bypass-auth`;
        middlewares[basicAuthMwName] = {
          basicAuth: {
            users: [`hola:${hashBasicAuthSecret(rule.forwardAuth.bypassAuthSecret)}`],
            // STRIP the header once verified. Traefik's basicAuth forwards the
            // `Authorization` it just checked by default, and this credential is
            // Hola's edge gate — it means nothing to the app behind it. An app
            // that does its own per-request auth on the same path (Calibre-Web's
            // OPDS, verified on a VM) then tries to authenticate a user named
            // `hola`, finds none, and 401s every reader that got PAST the gate —
            // so the exemption only ever worked for apps that ignore the header.
            // Removing it hands the app a clean, unauthenticated-looking request,
            // which is exactly what a protected bypass is for: Hola proves the
            // caller may reach the path, the app applies its own model to it.
            removeHeader: true,
          },
        };
        protectedPrefixes.forEach((prefix, i) => {
          routers[`${rule.serviceName}-protected-bypass-${i}`] = {
            rule: `Host(\`${host}\`) && PathPrefix(\`${prefix}\`)`,
            service: rule.serviceName,
            priority: 100,
            entryPoints: ['websecure'],
            tls: routerTlsBlock(baseDomain, certResolver),
            middlewares: [basicAuthMwName, STRIP_IDENTITY_MIDDLEWARE],
          };
        });
      }
    }

    routers[rule.serviceName] = router;
    services[rule.serviceName] = {
      loadBalancer: {
        servers: [{ url: `http://${rule.serviceName}:${rule.port ?? 80}` }],
      },
    };

    if (hsts.enabled) {
      // Every router this host produced is an HTTPS router (`websecure`, or
      // the TLS-terminating upload lane): each gets HSTS, first, so a response
      // a later middleware writes (a forward-auth redirect) carries it too.
      middlewares[HSTS_MIDDLEWARE] = hstsMiddleware(hsts);
      for (const name of Object.keys(routers)) {
        if (routersBefore.has(name)) continue;
        const r = routers[name] as Record<string, unknown>;
        r.middlewares = [HSTS_MIDDLEWARE, ...((r.middlewares as string[] | undefined) ?? [])];
      }
    }

    if (uploadLane && rule.largeUploads === true) {
      // Every router this host just produced (app, outpost, bypasses) moves to
      // the lane together, so the gate is the same one. They must LEAVE
      // `websecure`: Traefik matches an HTTPS router's Host on its SNI before
      // any TCP passthrough router (pkg/server/router/tcp/router.go ServeTCP),
      // so a host with an HTTPS router on `websecure` never reaches the
      // passthrough below and the lane carries nothing (verified against a
      // real Traefik v3.5.6). On `websecure` this host now has only the
      // passthrough; every request for it is served through the lane.
      for (const name of Object.keys(routers)) {
        if (routersBefore.has(name)) continue;
        (routers[name] as Record<string, unknown>).entryPoints = [UPLOAD_LANE_ENTRYPOINT];
      }
      tcpRouters[`${rule.serviceName}-upload-lane`] = {
        rule: `HostSNI(\`${host}\`)`,
        entryPoints: ['websecure'],
        service: UPLOAD_LANE_SERVICE,
        tls: { passthrough: true },
      };
    }
  }

  const http: Record<string, unknown> = { routers, services };
  if (Object.keys(middlewares).length > 0) http.middlewares = middlewares;
  // No qualifying host ⇒ no `tcp` key, so the output is byte-identical to a
  // stack without the lane.
  if (Object.keys(tcpRouters).length === 0) return stringifyYAML({ http });
  // PROXY protocol v2 toward the lane rides a TCP serversTransport (#649):
  // the service-level `loadBalancer.proxyProtocol` is deprecated since Traefik
  // v3.5.2, which is also the first release that has the transport option —
  // so the compose files pin Traefik to a patch at or above it. An older
  // Traefik rejects this file outright (unknown field), taking every route
  // with it; `upload-lane-compose.test.ts` guards the pin.
  const tcp = {
    routers: tcpRouters,
    services: {
      [UPLOAD_LANE_SERVICE]: {
        loadBalancer: { serversTransport: UPLOAD_LANE_SERVICE, servers: [{ address: UPLOAD_LANE_ADDRESS }] },
      },
    },
    serversTransports: {
      [UPLOAD_LANE_SERVICE]: { proxyProtocol: { version: 2 } },
    },
  };
  return stringifyYAML({ http, tcp });
}

/** Render the file-provider config for the platform's core routes (deterministic). */
function renderCoreConfig(
  routes: CoreRoute[],
  baseDomain: string,
  certResolver?: string,
  hsts: HstsSetting = { enabled: false },
): string {
  const routers: Record<string, unknown> = {};
  const services: Record<string, unknown> = {};
  const middlewares: Record<string, unknown> = {};
  for (const route of [...routes].sort((a, b) => a.name.localeCompare(b.name))) {
    const router: Record<string, unknown> = {
      rule: `Host(\`${route.host}\`)`,
      // Built-in services (api@internal) are referenced directly; everything else
      // gets a load balancer pointing at the upstream URL below.
      service: route.redirectTo ? 'noop@internal' : (route.service ?? route.name),
      entryPoints: ['websecure'],
      // `tls: {}` inherits the entrypoint default resolver (on-demand per-host);
      // in wildcard mode each router carries the wildcard domains. See routerTlsBlock.
      tls: routerTlsBlock(baseDomain, certResolver),
    };
    // F07: a core route carrying a credential is gated by its own basicAuth
    // middleware. This is the Traefik dashboard's only authentication — Hola's
    // API auth is not on this request path — so the router MUST NOT be emitted
    // without it; `coreRoutesFromEnv` is what refuses to build one.
    if (route.basicAuthUsers && route.basicAuthUsers.length > 0) {
      const mwName = `${route.name}-auth`;
      router.middlewares = [mwName];
      middlewares[mwName] = {
        basicAuth: {
          users: route.basicAuthUsers,
          // Consume the credential at the edge rather than forwarding it. It is
          // meaningless to anything upstream (api@internal has no upstream at
          // all), and the same rule already applies to the protected-bypass
          // middleware — see renderDynamicConfig.
          removeHeader: true,
        },
      };
    }
    if (route.redirectTo) {
      // Temporary (302) so a later change of dashboard domain is not cached
      // by browsers forever; path and query ride along in `$1`.
      const mwName = `${route.name}-to-dashboard`;
      router.middlewares = [...((router.middlewares as string[] | undefined) ?? []), mwName];
      middlewares[mwName] = {
        redirectRegex: { regex: '^https?://[^/]+/?(.*)$', replacement: `${route.redirectTo}/\${1}`, permanent: false },
      };
    }
    if (hsts.enabled) {
      // Every core router is on `websecure`: the dashboard, the Traefik
      // dashboard, Authentik and the root redirect all get HSTS, first.
      middlewares[CORE_HSTS_MIDDLEWARE] = hstsMiddleware(hsts);
      router.middlewares = [CORE_HSTS_MIDDLEWARE, ...((router.middlewares as string[] | undefined) ?? [])];
    }
    routers[route.name] = router;
    if (!route.service && !route.redirectTo) {
      services[route.name] = { loadBalancer: { servers: [{ url: route.url }] } };
    }
  }
  const http: Record<string, unknown> = { routers };
  if (Object.keys(services).length > 0) http.services = services;
  if (Object.keys(middlewares).length > 0) http.middlewares = middlewares;
  return stringifyYAML({ http });
}

export class RealRoutingService implements RoutingService {
  private logger = getLogger().child({ service: 'RoutingService' });
  private domain: string;
  private certResolver?: string;
  private uploadLane: boolean;
  /** Why an advertised lane is refused (its timeout is out of bounds), if it is. */
  private uploadLaneRefusal?: string;
  private warnedLaneOff = new Set<string>();
  private hsts: HstsSetting;
  private map: TraefikRoutingMap = {};
  private loadPromise: Promise<void> | null = null;

  constructor(
    private storageService: StorageService,
    options?: {
      baseDomain?: string;
      certResolver?: string;
      uploadLane?: boolean;
      uploadLaneReadTimeout?: string;
      /** `HOLA_HSTS` (hola#708); defaults to the environment's. */
      hsts?: string;
    },
  ) {
    this.domain = options?.baseDomain || process.env.HOLA_BASE_DOMAIN?.trim() || DEFAULT_BASE_DOMAIN;
    // Set (to the resolver name, e.g. `le`) only in wildcard/DNS-01 mode — the
    // compose dns01 overlay injects HOLA_TLS_CERT_RESOLVER on the server. When
    // set, emitted routers carry the wildcard `tls.domains` (see routerTlsBlock).
    this.certResolver = options?.certResolver ?? (process.env.HOLA_TLS_CERT_RESOLVER?.trim() || undefined);
    // Set only by the compose file that also defines the `uploads` entrypoint,
    // so a server never routes to a lane its Traefik does not have.
    this.uploadLane = options?.uploadLane ?? uploadLaneEnabled();
    // hola#708: a value Hola does not understand keeps the conservative
    // default (HSTS on, no includeSubDomains) and says so, rather than
    // silently turning the header off or widening it.
    const hsts = parseHstsSetting(options && 'hsts' in options ? options.hsts : process.env.HOLA_HSTS);
    this.hsts = hsts.ok ? hsts.setting : { enabled: true, includeSubdomains: false };
    if (!hsts.ok) this.logger.warn(`${hsts.message}; using the default (on, without includeSubDomains)`);
    if (this.uploadLane) {
      // hola#641: the same bound scripts/up.sh enforces. Traefik cannot refuse
      // the value itself, so a stack started around the script still never
      // gets traffic on a lane with an unvetted timeout.
      const timeout = parseUploadLaneReadTimeout(
        options?.uploadLaneReadTimeout ?? process.env.HOLA_UPLOAD_LANE_READ_TIMEOUT,
      );
      if (!timeout.ok) {
        this.uploadLaneRefusal = timeout.message;
        this.logger.error(
          `Upload lane refused: ${timeout.message}. Apps that declare ingress.largeUploads are served with the platform request timeout until it is fixed in .env and the stack is restarted`,
        );
      }
    }
  }

  /**
   * Whether declaring hosts may actually be handed to the lane. Not in
   * wildcard (DNS-01) mode: every app host is then served from ONE
   * `*.<base>` certificate, so browsers coalesce HTTP/2 connections across
   * hosts. A connection opened to a declaring host is SNI-routed to the lane,
   * and a coalesced request for any OTHER host on it would find no router
   * there (404); the reverse coalescing silently drops the declaring host
   * back to the platform window. Per-host certificates (HTTP-01) cannot be
   * coalesced, so the SNI split is sound there.
   */
  private laneUsable(): boolean {
    return this.uploadLane && !this.uploadLaneRefusal && !this.certResolver;
  }

  async healthCheck(): Promise<ServiceHealth> {
    try {
      await this.storageService.ensureDir('runtime/traefik');
      return { healthy: true, lastCheck: new Date() };
    } catch (error) {
      return { healthy: false, lastCheck: new Date(), error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  baseDomain(): string {
    return this.domain;
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.load();
    }
    return this.loadPromise;
  }

  private async load(): Promise<void> {
    if (await this.storageService.fileExists(ROUTING_MAP_PATH)) {
      try {
        this.map = JSON.parse(await this.storageService.readFileAsString(ROUTING_MAP_PATH));
      } catch (error) {
        this.logger.warn('Failed to load routing map; starting empty', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  generateRule(input: GenerateRuleInput): TraefikRoutingRule {
    return buildRule(input, this.domain);
  }

  async validateRule(rule: TraefikRoutingRule): Promise<RoutingConflict[]> {
    await this.ensureLoaded();
    return conflictsFor(rule, this.map);
  }

  /** Core route hosts that a deployment subdomain must never clobber (#246). */
  private reservedHosts(): Set<string> {
    return reservedCoreHosts();
  }

  async checkSubdomain(input: string): Promise<GetSubdomainAvailabilityResponse> {
    await this.ensureLoaded();
    return availabilityFor(input, this.map, this.domain, this.reservedHosts());
  }

  async activateRoute(rule: TraefikRoutingRule): Promise<void> {
    await this.ensureLoaded();
    // Drop any prior route owned by this deployment (e.g. a host change), then set.
    for (const host of Object.keys(this.map)) {
      if (this.map[host].deploymentId === rule.deploymentId) {
        delete this.map[host];
      }
    }
    this.map[rule.host] = rule;
    await this.persist();
    this.logger.info('Activated route', { deploymentId: rule.deploymentId, host: rule.host });
  }

  async deactivateRoute(deploymentId: string): Promise<void> {
    await this.ensureLoaded();
    let changed = false;
    for (const host of Object.keys(this.map)) {
      if (this.map[host].deploymentId === deploymentId) {
        delete this.map[host];
        changed = true;
      }
    }
    if (changed) {
      await this.persist();
      this.logger.info('Deactivated route', { deploymentId });
    }
  }

  async reconcile(rules: TraefikRoutingRule[]): Promise<void> {
    await this.ensureLoaded();
    this.map = sortedMap(rules);
    await this.persist();
    this.logger.info('Reconciled routing from persisted state', { ruleCount: rules.length });
  }

  async getRoutingMap(): Promise<TraefikRoutingMap> {
    await this.ensureLoaded();
    return { ...this.map };
  }

  async emitCoreRoutes(routes: CoreRoute[]): Promise<void> {
    await this.storageService.ensureDir('runtime/traefik');
    await this.storageService.writeFile(
      CORE_CONFIG_PATH,
      renderCoreConfig(routes, this.domain, this.certResolver, this.hsts),
    );
    this.logger.info('Emitted core Traefik routes', {
      count: routes.length,
      hosts: routes.map((r) => r.host),
    });
  }

  async emitMcpRoute(route: McpRoute | undefined): Promise<void> {
    if (!route) {
      if (await this.storageService.fileExists(MCP_CONFIG_PATH)) await this.storageService.deleteFile(MCP_CONFIG_PATH);
      return;
    }
    await this.storageService.ensureDir('runtime/traefik');
    await this.storageService.writeFile(MCP_CONFIG_PATH, renderMcpRouteConfig(route, this.domain, this.certResolver));
    this.logger.info('Emitted the MCP route', { host: route.host, exposure: route.sourceRange ? 'private' : 'public' });
  }

  /** Persist the routing map and re-emit the Traefik dynamic config (atomic writes). */
  private async persist(): Promise<void> {
    await this.storageService.ensureDir('runtime/traefik');
    const ordered = sortedMap(Object.values(this.map));
    await this.storageService.writeFile(ROUTING_MAP_PATH, JSON.stringify(ordered, null, 2));
    const laneUsable = this.laneUsable();
    if (!laneUsable) {
      // Degradable feature: the app is served on the standard entrypoint with
      // the platform defaults. Say so once per deployment rather than on every
      // re-emit.
      const declaring = Object.values(ordered).filter(
        (r) => r.largeUploads === true && !r.held && !this.warnedLaneOff.has(r.deploymentId),
      );
      if (declaring.length > 0) {
        for (const r of declaring) this.warnedLaneOff.add(r.deploymentId);
        const why = !this.uploadLane
          ? 'this stack has no upload lane (HOLA_INGRESS_UPLOAD_LANE is not on)'
          : this.uploadLaneRefusal
            ? `the upload lane is refused (${this.uploadLaneRefusal})`
            : 'the upload lane is not used with a wildcard (DNS-01) certificate, where browsers share one connection across app hosts';
        this.logger.warn(
          `Apps declare ingress.largeUploads but ${why}; serving them with the platform request timeout`,
          {
            deployments: declaring.map((r) => r.deploymentId),
          },
        );
      }
    }
    await this.storageService.writeFile(
      DYNAMIC_CONFIG_PATH,
      renderDynamicConfig(ordered, this.domain, this.certResolver, laneUsable, this.hsts),
    );
  }
}

/** In-memory routing service for tests/dev (no file emission). */
export class MockRoutingService implements RoutingService {
  private domain: string;
  private map: TraefikRoutingMap = {};

  constructor(options?: { baseDomain?: string }) {
    this.domain = options?.baseDomain || DEFAULT_BASE_DOMAIN;
  }

  async healthCheck(): Promise<ServiceHealth> {
    return { healthy: true, lastCheck: new Date() };
  }

  baseDomain(): string {
    return this.domain;
  }

  generateRule(input: GenerateRuleInput): TraefikRoutingRule {
    return buildRule(input, this.domain);
  }

  async validateRule(rule: TraefikRoutingRule): Promise<RoutingConflict[]> {
    return conflictsFor(rule, this.map);
  }

  async checkSubdomain(input: string): Promise<GetSubdomainAvailabilityResponse> {
    return availabilityFor(input, this.map, this.domain, reservedCoreHosts());
  }

  async activateRoute(rule: TraefikRoutingRule): Promise<void> {
    for (const host of Object.keys(this.map)) {
      if (this.map[host].deploymentId === rule.deploymentId) {
        delete this.map[host];
      }
    }
    this.map[rule.host] = rule;
  }

  async deactivateRoute(deploymentId: string): Promise<void> {
    for (const host of Object.keys(this.map)) {
      if (this.map[host].deploymentId === deploymentId) {
        delete this.map[host];
      }
    }
  }

  async reconcile(rules: TraefikRoutingRule[]): Promise<void> {
    this.map = sortedMap(rules);
  }

  async getRoutingMap(): Promise<TraefikRoutingMap> {
    return { ...this.map };
  }

  async emitCoreRoutes(): Promise<void> {
    // No file emission in tests/dev.
  }

  /** The last MCP route emitted (`undefined` after a removal). */
  mcpRoute: McpRoute | undefined;

  async emitMcpRoute(route: McpRoute | undefined): Promise<void> {
    this.mcpRoute = route;
  }
}
