import {
  API,
  AUTH_API,
  type GetAuthMeResponse,
  type ListSessionsResponse,
  type AuthConfigResponse,
  type AuthLoginResponse,
  type HealthResponse,
  type HelloResponse,
  type GetMeResponse,
  type GetSummaryResponse,
  type SummaryJob,
  type GetCatalogAppsResponse,
  type CreateDraftRequest,
  type PatchDraftRequest,
  type DraftFile,
  type GetDeploymentsResponse,
  type PatchDeploymentRequest,
  type PatchDeploymentResponse,
  type GetDeploymentConfigResponse,
  type PostDeploymentActionRequest,
  type PostDeploymentActionResponse,
  type PostDeploymentPushHookRequest,
  type GetJobsResponse,
  type DeleteJobsResponse,
  type GetBackupsResponse,
  type GetNotificationsResponse,
  type PatchNotificationRequest,
  type PatchNotificationResponse,
  type PostNotificationsActionRequest,
  type PostNotificationsActionResponse,
  type GetSettingsResponse,
  type PatchSettingsRequest,
  type PatchSettingsResponse,
  type GetBackupSettingsResponse,
  type PatchBackupSettingsRequest,
  type PatchBackupSettingsResponse,
  type GetSystemStatusResponse,
  type GetDiagnosticsResponse,
  type GetUpdateCheckResponse,
  type Job,
  type JobStatus,
  type RollbackRequest,
  type RollbackResponse,
  type PromoteDeploymentRequest,
  type AddDeploymentGrantsRequest,
  type DeploymentGrantChangeResponse,
  type PromoteDeploymentResponse,
  type AddRegistryCredentialRequest,
  type ListRegistryCredentialsResponse,
  type InstallFromRefRequest,
  type InstallFromRefResponse,
  type AddCatalogSourceRequest,
  type UpdateCatalogSourceRequest,
  type PreviewCatalogSourceRequest,
  type ListCatalogSourcesResponse,
  type RefreshCatalogResponse,
  type GetSubdomainAvailabilityResponse,
  type ListRestoreCandidatesResponse,
  type RestoreCandidate,
  type AppUpgradeMeta,
  type AppEnvVar,
  type BundleSignatureRecord,
  BundleSupplyChainRecord,
  type PublishRestoreIndexRequest,
  type CompleteRestoreRequestRequest,
  CAPABILITIES,
  redactSecretEnvValues,
} from '@hola/shared';
import { BACKUP_CONTRACT_REF } from '@hola/shared/contracts';
import { resolveListedCandidate, groupIntoLineages, suppressInferredDefault } from './services/core/restore-candidates';
import {
  isWellFormedRestoreIndexEntry,
  MAX_RESTORE_INDEX_ENTRIES,
  MAX_RESTORE_INDEX_STRING,
} from './services/core/restore-index';

// Error interface for proper typing
interface ServiceError extends Error {
  code?: string;
}

// Phase 0: Infrastructure imports
import { appConfig, featureFlags } from './config/features';
import { initializeLogger, getLogger } from './lib/logger';
import { initializeMetrics, stopMetrics } from './lib/metrics';
import {
  createRequestMiddleware,
  createHealthMiddleware,
  getRequestContext,
  type RequestContext,
} from './middleware/request';
import { getServices, resetServices } from './services/simple-factory';
import { resolveMcpProvider } from './services/core/mcp-aggregation';
import { handleMcpControlRoute } from './services/core/mcp/control-routes';
import { coreRoutesFromEnv, traefikDashboardStatus } from './services/core/routing';
import { parsePreflightIntent } from './services/core/validation';
import { mergeUpgradeAppEnv } from './services/core/upgrade-env';
import { sourceSignatureTrust, withServedBundleVerdicts } from './services/core/signature-surface';
import { readSbom, type SbomDownload } from './services/core/sbom-download';
import { resolveUpgradeTargetFresh } from './services/core/upgrade-target';
import { createDraftFresh } from './services/core/draft-fresh';
import { createSSEStream, createSSEHeaders } from './utils/sse';

// Phase 1: Enhanced observability imports
import {
  mapErrorToResponse,
  asPromoteValidationError,
  ValidationError,
  ForbiddenError,
  decodePathSegment,
} from './middleware/error-mapping';

// Phase 3: Authentication imports
import {
  createAuthMiddleware,
  getPrincipal,
  principalHasCapability,
  sessionCookieHeader,
  expiredSessionCookieHeader,
  expiredLegacySessionCookieHeader,
  readCookie,
  SESSION_COOKIE,
} from './middleware/auth';
import { recordPeerAddress } from './services/auth/client-address';
import { knownSecretValues, redactKnownSecrets } from './services/core/secret-redaction';
import { ADMIN_KEY_PROVIDER } from './services/auth/installer-identity';
import { createOriginGuardMiddleware } from './middleware/origin-guard';
import { MAX_REQUEST_BODY_BYTES, refuseOversizedBody } from './middleware/body-limit';
import { resolveOidcConfig, setProvisionedOidc } from './config/oidc';
import { ldapOutpostTokenPath, persistLdapOutpostToken } from './services/auth/ldap-outpost-config';
import { authConfig } from './config/auth';
import { resolveInstalledBy, setNamedAdminIdentity } from './services/auth/installer-identity';

// Import development tools
import { initializeDevelopmentEnvironment } from './config/development';

// Phase 0: Initialize infrastructure with fail-fast validation
const logger = getLogger().child({ service: 'HolaServer' });
const shouldAutoStart = process.env.HOLA_DISABLE_AUTOSTART !== 'true';

const backgroundTimers: Array<() => void> = [];

async function initializeInfrastructure() {
  initializeLogger(appConfig.logLevel, appConfig.logFormat);
  initializeMetrics();

  try {
    // Initialize services using simplified factory
    const services = getServices();
    // Emit the platform's own Traefik routes (UI, dashboard, Authentik) into the
    // file provider so Traefik needs neither the Docker provider nor the socket.
    // Mock routing (test/dev) no-ops; production writes /data/runtime/traefik/core.yml.
    //
    // F07: a configured-but-credential-less Traefik dashboard is NOT published.
    // Say so loudly — the operator asked for a dashboard and is not getting one,
    // and the only thing standing between them and it is one .env key.
    const dashboard = traefikDashboardStatus();
    if (dashboard.state === 'blocked') {
      console.warn(
        `⚠️  Traefik dashboard NOT published at ${dashboard.host}: no TRAEFIK_DASHBOARD_PASSWORD is set.\n` +
          '   The dashboard exposes every route, service and middleware on this host and has no\n' +
          '   authentication of its own, so Hola will not route to it unencumbered. Set\n' +
          '   TRAEFIK_DASHBOARD_PASSWORD in .env (scripts/install.sh generates one, so `hola update`\n' +
          '   will too) and restart, or unset TRAEFIK_DASHBOARD_DOMAIN to stop asking for it.',
      );
    }
    await services.routing.emitCoreRoutes(coreRoutesFromEnv());
  } catch (error) {
    console.error('');
    console.error('❌ Server startup failed:');
    console.error(error instanceof Error ? error.message : String(error));
    console.error('');
    if (shouldAutoStart) {
      process.exit(1);
    }
    throw error instanceof Error ? error : new Error(String(error));
  }

  // Phase 0: Startup messaging
  console.log('🚀 Starting Hola Server - Phase 0 Implementation');
  console.log('📋 Phase 0 Deliverables:');
  console.log('  ✅ Feature flag scaffolding and service factory');
  console.log('  ✅ Request ID middleware, structured logging, basic metrics');
  console.log('  ✅ Health and readiness endpoints (/healthz, /readyz, /metrics)');
  console.log('  ✅ Contract test infrastructure');
  console.log('');

  logger.info('Phase 0 infrastructure initialized', {
    featureFlags,
    config: appConfig,
  });
}

// Start infrastructure initialization (this will exit on failure)
await initializeInfrastructure();

const PORT = appConfig.port;

// Phase 0: Initialize middleware
const requestMiddleware = createRequestMiddleware();
const healthMiddleware = createHealthMiddleware();

// Phase 3: Initialize auth middleware
const authMiddleware = createAuthMiddleware();

// F04: refuse cookie-authenticated mutations that a sibling app origin could
// have forged. Ahead of the auth middleware — see middleware/origin-guard.ts.
const originGuardMiddleware = createOriginGuardMiddleware();

function json(data: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(data), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...init?.headers,
    },
    status: init?.status ?? 200,
    statusText: init?.statusText,
  });
}

/**
 * A JSON response carrying one or more `Set-Cookie` headers.
 *
 * `json()` above builds its headers by object spread, which cannot express two
 * headers of the same name — and the login response needs exactly that: set the
 * `__Host-` session cookie AND expire the pre-F04 one. `withCors` re-emits
 * multiple `Set-Cookie` values via `getSetCookie()`, so they survive to the
 * client.
 */
function jsonWithCookies(data: unknown, cookies: string[], init?: ResponseInit) {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(JSON.stringify(data), { status: init?.status ?? 200, headers });
}

// Plain text response helper (unused currently)

function notFound() {
  return json({ error: { code: 'NOT_FOUND', message: 'Not Found' } }, { status: 404 });
}

/** A verified SBOM as a download, or why there is none (spec 023). */
function sbomResponse(result: SbomDownload | { unavailable: string }) {
  if ('unavailable' in result) {
    return json({ error: { code: 'SBOM_NOT_AVAILABLE', message: result.unavailable } }, { status: 404 });
  }
  return new Response(result.body, {
    headers: {
      'content-type': 'application/spdx+json',
      'content-disposition': `attachment; filename="${result.filename}"`,
      'cache-control': 'no-store',
    },
  });
}

// Centralized error -> HTTP mapping for service-backed routes. Typed service
// errors (NotFoundError, ValidationError, ConflictError, ...) map to consistent
// status codes and response bodies; CORS headers are applied by handleRequest.
function errorResponse(req: Request, error: unknown) {
  const requestId = getRequestContext(req)?.requestId;
  const { status, body } = mapErrorToResponse(error, requestId);
  return json(body, { status });
}

function withCors(res: Response) {
  const headers = new Headers(res.headers);
  headers.set('access-control-allow-origin', '*');
  headers.set('access-control-allow-methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
  headers.set('access-control-allow-headers', 'content-type,authorization,x-request-id');
  // Re-copying headers via the Headers constructor can drop Set-Cookie on some
  // runtimes; restore it explicitly so the login/logout cookie survives.
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  if (setCookies.length > 0) {
    headers.delete('set-cookie');
    for (const c of setCookies) headers.append('set-cookie', c);
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function handlePreflight(req: Request) {
  if (req.method === 'OPTIONS') {
    return withCors(new Response(null, { status: 204 }));
  }
  return null;
}

// Simple header-derived identity mock
function getIdentity(req: Request): GetMeResponse | null {
  const id = req.headers.get('x-user-id') || 'demo-user';
  const email = req.headers.get('x-user-email') || 'demo@example.com';
  const name = req.headers.get('x-user-name') || 'Demo User';
  if (!id) return null;
  return {
    id,
    email,
    name,
    type: 'user',
    roles: ['user'],
    capabilities: ['read:system', 'read:deployments'],
  };
}

// Router
/**
 * `GET/PATCH /api/settings` never return the SMTP password: the shared type
 * documents it as redacted, and since spec 005 the settings document is read by
 * every dashboard page (enrolment gating), not just the Settings page. The
 * password stays on disk and in PATCH requests; only responses drop it.
 */
function redactNotifications<T extends { smtpPassword?: string } | undefined>(n: T): T {
  if (!n) return n;
  const { smtpPassword: _password, ...rest } = n;
  void _password;
  return rest as T;
}

/**
 * Whether this caller may be handed an app's secret env VALUES (F03).
 *
 * The sibling of `redactNotifications` above, and the same kind of rule: a
 * response is shaped for the principal that asked for it. Reading an app's
 * configuration and reading its credentials are separate grants —
 * `read:deployments` answers the first, `read:secrets` the second — and an
 * authenticated non-admin dashboard user holds only the first
 * (`oidc-provider.ts`). Before this, a routine Configuration-tab read handed
 * that user every app's database password.
 *
 * Fails closed: no resolved principal (a handler reached outside the auth
 * middleware) withholds secrets rather than publishing them. When auth is
 * DISABLED the middleware substitutes a wildcard system principal, so
 * single-operator dev/`mode=none` hosts are unaffected — but by that principal
 * holding `*`, not by the check being skipped (see `principalHasCapability`,
 * which is why this does not go through the auth SERVICE: both implementations
 * of `hasCapability` blanket-allow when auth is off).
 *
 * Deliberately NOT a route capability in `getRequiredCapability`: making
 * `/config` demand `read:secrets` would take the whole configuration view away
 * from read-only users, who have a legitimate reason to see which variables an
 * app is configured with. What they lose is only the values that were never
 * theirs.
 */
function canReadSecrets(req: Request): boolean {
  const principal = getPrincipal(req);
  if (!principal) return false;
  return principalHasCapability(principal, CAPABILITIES.READ_SECRETS);
}

/**
 * Granting, declining and revoking privileges is administrator-only (spec 012,
 * FR-038). The dedicated grants routes are gated by the middleware; the install
 * and upgrade routes carry consent answers in their bodies, so they check here,
 * and only when the request actually answers something — an install that asks
 * for no privilege needs no grant capability.
 */
function requireGrantCapability(req: Request, answers: Array<unknown>): void {
  // Anything present that is not an empty list counts as an answer, so a malformed
  // (non-list) answer cannot slip past the capability check.
  const answered = answers.some((a) => a !== undefined && a !== null && !(Array.isArray(a) && a.length === 0));
  if (!answered) return;
  const principal = getPrincipal(req);
  if (principal && principalHasCapability(principal, CAPABILITIES.MANAGE_GRANTS)) return;
  throw new ForbiddenError(
    `Granting or declining privileges requires the '${CAPABILITIES.MANAGE_GRANTS}' capability (administrators only).`,
  );
}

/**
 * Spec 024 (owner decision 3): the known-exploited override is for the server's
 * operator only — a principal holding `manage:system` (administrators, the admin
 * key, the auth-disabled system principal). Checked whenever the field is sent,
 * before any catalog data is read, so the answer never depends on the draft.
 * A refusal is logged here (403); an override that installs is logged by the
 * deployment service with the advisory ids.
 */
function requireExploitedOverrideCapability(
  req: Request,
  allowExploited: unknown,
  context: Record<string, unknown>,
): void {
  if (allowExploited === undefined || allowExploited === null || allowExploited === false) return;
  if (allowExploited !== true) throw new ValidationError("'allowExploited' must be a boolean.");
  const principal = getPrincipal(req);
  if (principal && principalHasCapability(principal, CAPABILITIES.MANAGE_SYSTEM)) return;
  logger.warn('Known-exploited override refused: caller lacks manage:system', { ...context, actor: grantActor(req) });
  throw new ForbiddenError(
    `Overriding a known-exploited refusal requires the '${CAPABILITIES.MANAGE_SYSTEM}' capability (the server's operator only).`,
  );
}

/** An optional boolean request flag; anything else is a 400, never coerced. */
function optionalFlag(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw new ValidationError(`'${field}' must be a boolean.`);
  return value;
}

/** A request field that must be a list of strings; anything else is a 400, never coerced. */
function stringList(value: unknown, field = 'grants'): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new ValidationError(`'${field}' must be a list of strings.`);
  }
  return value as string[];
}

/** Who a grant-history entry names: the installer identity, else the principal itself. */
function grantActor(req: Request): string | undefined {
  const principal = getPrincipal(req);
  if (!principal) return undefined;
  const named = resolveInstalledBy(principal);
  if (named?.email || named?.username) return named.email ?? named.username;
  if (principal.metadata?.provider === ADMIN_KEY_PROVIDER) return 'admin-key';
  return principal.email ?? principal.username ?? principal.name ?? principal.id;
}

/**
 * How log text is shown to this caller (spec 012): verbatim to a principal
 * holding `read:secrets`, and with every secret Hola knows for the deployment
 * replaced by `[REDACTED]` to anyone else. Logs are the app's own output, so
 * this is the only place its echoed credentials can be withheld.
 */
async function logRedactor(req: Request, deploymentId: string | undefined): Promise<(message: string) => string> {
  if (canReadSecrets(req)) return (m) => m;
  if (!deploymentId) return (m) => m;
  const services = getServices();
  const appSecrets = await services.deployments
    .getConfig(deploymentId)
    .then((config) =>
      (config.appEnv ?? []).filter((e) => e.isSecret && typeof e.value === 'string').map((e) => e.value as string),
    )
    .catch(() => [] as string[]);
  const secrets = await knownSecretValues(services.storage, deploymentId, appSecrets);
  return (m) => redactKnownSecrets(m, secrets);
}

/**
 * Log redaction for a long-lived stream (SSE). The secret set is read once up
 * front, then re-read every `LOG_REDACTION_REFRESH_MS` while the stream is open:
 * a restart re-mints the contract token and a first deploy provisions auth
 * credentials AFTER the stream subscribed, and a snapshot taken at subscribe
 * time would pass those new values through verbatim. `stop` ends the refresh.
 */
const LOG_REDACTION_REFRESH_MS = 2000;
async function streamLogRedactor(
  req: Request,
  deploymentId: string | undefined,
): Promise<{ redact: (message: string) => string; start: () => void; stop: () => void }> {
  let current = await logRedactor(req, deploymentId);
  if (canReadSecrets(req) || !deploymentId) return { redact: current, start: () => undefined, stop: () => undefined };
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  return {
    redact: (m) => current(m),
    start: () => {
      if (timer || stopped) return;
      timer = setInterval(() => {
        logRedactor(req, deploymentId)
          .then((next) => {
            if (!stopped) current = next;
          })
          .catch(() => undefined);
      }, LOG_REDACTION_REFRESH_MS);
      (timer as { unref?: () => void }).unref?.();
    },
    stop: () => {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}

/**
 * A job as shown to this caller: its failure text (`error`, which carries
 * Compose and lifecycle output) redacted like the job's logs for a principal
 * without `read:secrets` (spec 012, FR-047). `cache` shares one secret read per
 * deployment across a listing.
 */
async function jobForReader<T extends { deploymentId?: string; error?: string }>(
  req: Request,
  job: T,
  cache: Map<string, (m: string) => string> = new Map(),
): Promise<T> {
  if (!job.error || !job.deploymentId || canReadSecrets(req)) return job;
  let redact = cache.get(job.deploymentId);
  if (!redact) {
    redact = await logRedactor(req, job.deploymentId);
    cache.set(job.deploymentId, redact);
  }
  return { ...job, error: redact(job.error) };
}

/** The deployment a job belongs to, for log redaction. */
async function jobDeploymentId(jobId: string): Promise<string | undefined> {
  try {
    return (await getServices().jobs.getJob(jobId))?.deploymentId ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The deployment a brokered-contract call is being made BY (#501): the id the
 * presented `hct_*` token was minted for, carried on the authenticated
 * principal's metadata (`services/auth/contract-tokens.ts`).
 *
 * Read here, in request scope, and passed explicitly into the service — the
 * service layer has no request context and must not acquire one. Every broker
 * route below goes through this function; a route that forgot to would be the
 * whole of #501 again, which is why the route-level test enumerates them.
 *
 * A principal with no `deploymentId` is refused rather than defaulted. That is
 * every caller except a contract token: an operator key or a dashboard session
 * reaching a broker route is not "the provider acting on its own work", and the
 * only way to act as one is to hold that install's own credential.
 */
function contractCallerDeploymentId(req: Request): string {
  const raw = getPrincipal(req)?.metadata?.deploymentId;
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new ForbiddenError(
      'Capability contract broker routes are callable only with a contract-scoped credential minted for a deployment.',
    );
  }
  return raw;
}

/**
 * Exported for the route-level tests only (#501): they must present a CONTRACT
 * principal, and the auth middleware substitutes a wildcard system principal
 * whenever auth is disabled — which the test environment always is. Driving the
 * real router directly is what lets them assert that each broker handler threads
 * the caller's deployment id through. Production entry point is
 * {@link handleRequest}.
 */
export async function route(url: URL, req: Request): Promise<Response> {
  const { pathname, searchParams } = url;

  // Health
  if (pathname === API.health && req.method === 'GET') {
    const payload: HealthResponse = { ok: true, ts: new Date().toISOString() };
    return json(payload);
  }

  // Phase 0: Health endpoints
  if (pathname === '/healthz' && req.method === 'GET') {
    return healthMiddleware.healthCheck();
  }

  if (pathname === '/readyz' && req.method === 'GET') {
    return healthMiddleware.readinessCheck();
  }

  if (pathname === '/metrics' && req.method === 'GET') {
    return healthMiddleware.metricsEndpoint();
  }

  // Phase 0 compatibility: features endpoint
  if (pathname === '/api/phase0/features' && req.method === 'GET') {
    return json({
      phase: 'Phase 0 - Foundations',
      featureFlags,
      config: appConfig,
      services: {
        logging: true,
        metrics: true,
        healthChecks: true,
        serviceFactory: true,
      },
    });
  }

  // System: Service factory health status
  if (pathname === '/api/system/health' && req.method === 'GET') {
    const services = getServices();
    const serviceEntries = Object.keys(services).map((name) => ({
      name,
      status: 'healthy',
      type: services[name as keyof typeof services].constructor.name,
    }));

    return json({
      status: 'healthy',
      services: serviceEntries,
      // Legacy fields for backward compatibility
      healthStatus: Object.fromEntries(serviceEntries.map((s) => [s.name, { healthy: true, lastCheck: new Date() }])),
      activatedServices: serviceEntries.map((s) => s.name),
    });
  }

  // Phase 0 compatibility: services endpoint
  if (pathname === '/api/phase0/services' && req.method === 'GET') {
    const services = getServices();
    return json({
      status: 'healthy',
      services: Object.keys(services).map((name) => ({
        name,
        status: 'healthy',
        type: services[name as keyof typeof services].constructor.name,
      })),
    });
  }

  // Hello
  if (pathname === API.hello && req.method === 'GET') {
    const payload: HelloResponse = { message: 'Hello from Hola server (Phase 0 - Foundations)' };
    return json(payload);
  }

  // Identity
  if (pathname === API.me && req.method === 'GET') {
    const me = getIdentity(req);
    if (!me) return json({ error: { code: 'UNAUTHENTICATED', message: 'No identity' } }, { status: 401 });
    return json(me);
  }

  // Current authenticated principal (resolved by the auth middleware).
  if (pathname === AUTH_API.me && req.method === 'GET') {
    const principal = getPrincipal(req);
    if (principal) {
      return json(principal as GetAuthMeResponse);
    }
    const me = getIdentity(req);
    if (!me) return json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } }, { status: 401 });
    return json(me);
  }

  // Public: tell the dashboard how to authenticate (OIDC vs admin-key vs none).
  if (pathname === AUTH_API.config && req.method === 'GET') {
    const authRequired = featureFlags.useAuth;
    if (!authRequired) {
      return json({ authRequired: false, mode: 'none' } satisfies AuthConfigResponse);
    }
    const oidc = resolveOidcConfig();
    if (oidc.enabled && oidc.issuer && oidc.clientId && oidc.redirectUri) {
      return json({
        authRequired: true,
        mode: 'oidc',
        oidc: {
          issuer: oidc.issuer,
          clientId: oidc.clientId,
          redirectUri: oidc.redirectUri,
          audience: oidc.audience ?? oidc.clientId,
          scopes: oidc.scopes,
        },
      } satisfies AuthConfigResponse);
    }
    return json({ authRequired: true, mode: 'apikey' } satisfies AuthConfigResponse);
  }

  // Public: admin-key login fallback. Validates the key via the auth service and,
  // on success, sets an HttpOnly session cookie so the SPA never stores the raw key.
  if (pathname === AUTH_API.login && req.method === 'POST') {
    if (!featureFlags.useAuth) {
      // Nothing to log into; report success so the SPA proceeds.
      return json({ ok: true, principal: getPrincipal(req) } as AuthLoginResponse);
    }
    const { auth, sessions, loginLimiter, clientAddresses } = getServices();
    // Failed-login throttle (spec 012): a guessing client is told when to come back.
    // The client is the TCP peer, or the hop Traefik appended when the peer is a
    // platform proxy — never a client-written X-Forwarded-For entry (hola#666).
    // Consulted BEFORE the body is read (#889): a throttled client's body is
    // never parsed.
    const client = await clientAddresses.of(req);
    const wait = loginLimiter.retryAfter(client);
    if (wait > 0) {
      return json(
        { error: { code: 'RATE_LIMITED', message: `Too many failed sign-in attempts; try again in ${wait}s` } },
        { status: 429, headers: { 'retry-after': String(wait) } },
      );
    }
    let body: { key?: string };
    try {
      body = (await req.json()) as { key?: string };
    } catch {
      return json({ error: { code: 'BAD_JSON', message: 'Invalid JSON' } }, { status: 400 });
    }
    const key = body.key?.trim();
    if (!key) {
      return json({ error: { code: 'BAD_REQUEST', message: 'key is required' } }, { status: 400 });
    }
    const result = await auth.authenticate(key, { path: pathname, method: req.method });
    // Only the ADMIN KEY opens a browser session (spec 012). Any other credential
    // the API accepts — a contract token minted into an app container, an IdP
    // access token — is refused here, so a leaked app credential can never be
    // turned into a dashboard session.
    if (!result.success || !result.principal || result.principal.metadata?.provider !== ADMIN_KEY_PROVIDER) {
      loginLimiter.fail(client);
      return json({ error: { code: 'UNAUTHORIZED', message: 'Invalid key' } }, { status: 401 });
    }
    loginLimiter.succeed(client);
    let session: Awaited<ReturnType<typeof sessions.create>>;
    try {
      session = await sessions.create(result.principal, {
        userAgent: req.headers.get('user-agent') ?? undefined,
        ip: client,
      });
    } catch (error) {
      // Fail closed: no session we cannot record (and so cannot revoke).
      logger.error('Could not record a browser session', error as Error);
      return json(
        { error: { code: 'SESSION_STORE_UNAVAILABLE', message: 'Could not start a session; try again' } },
        { status: 503 },
      );
    }
    // The cookie carries an opaque session id (spec 012) — never the key.
    // `HttpOnly` keeps it out of JS, and `Secure` off plaintext.
    //
    // `SameSite=Strict` is NOT a same-origin control and never was (F04): Hola
    // apps live at `<app>.<HOLA_BASE_DOMAIN>` and the dashboard at
    // `HOLA_DOMAIN`, which are same-SITE, so `Strict` lets a page served by an
    // installed app send this cookie to the API. What stops it acting on that
    // is the origin rule in `middleware/origin-guard.ts`; what stops a sibling
    // *setting* this cookie is the `__Host-` prefix in `SESSION_COOKIE`. Keep
    // `Strict` anyway — it still closes genuinely cross-site requests.
    return jsonWithCookies({ ok: true, principal: result.principal } satisfies AuthLoginResponse, [
      sessionCookieHeader(session.token),
      // Retire any pre-F04, domain-scoped `hola_session` this browser still
      // holds, so an upgraded install stops sending a cookie we ignore.
      expiredLegacySessionCookieHeader(),
    ]);
  }

  // Public: end the admin-key session (server-side too, spec 012) and clear the cookie.
  if (pathname === AUTH_API.logout && req.method === 'POST') {
    const cookie = readCookie(req, SESSION_COOKIE);
    if (cookie) {
      const { sessions } = getServices();
      const id = await sessions.idFor(cookie).catch(() => null);
      if (id) await sessions.revoke(id).catch(() => false);
    }
    return jsonWithCookies({ ok: true }, [expiredSessionCookieHeader(), expiredLegacySessionCookieHeader()]);
  }

  // Browser sessions (spec 012): list, revoke all, revoke one. `manage:users`
  // (enforced by the capability table in middleware/auth.ts).
  if (pathname === AUTH_API.sessions && req.method === 'GET') {
    const { sessions } = getServices();
    const cookie = readCookie(req, SESSION_COOKIE);
    const currentId = cookie ? await sessions.idFor(cookie).catch(() => null) : null;
    try {
      const items = (await sessions.list()).map((s) => ({ ...s, current: s.id === currentId }));
      return json({ items } satisfies ListSessionsResponse);
    } catch (error) {
      logger.error('Could not read the session store', error as Error);
      return json(
        { error: { code: 'SESSION_STORE_UNAVAILABLE', message: 'Could not read sessions' } },
        { status: 503 },
      );
    }
  }
  if (pathname === AUTH_API.sessions && req.method === 'DELETE') {
    const revoked = await getServices().sessions.revokeAll();
    return json({ ok: true, revoked });
  }
  {
    const m = req.method === 'DELETE' ? pathname.match(/^\/api\/auth\/sessions\/([^/]+)$/) : null;
    if (m) {
      let sessionId: string;
      try {
        sessionId = decodePathSegment(m[1], 'session id');
      } catch (err) {
        return errorResponse(req, err);
      }
      const ok = await getServices().sessions.revoke(sessionId);
      if (!ok) return json({ error: { code: 'NOT_FOUND', message: 'No such session' } }, { status: 404 });
      return json({ ok: true });
    }
  }

  // Summary — computed from real deployments, jobs, and system status.
  if (pathname === API.summary && req.method === 'GET') {
    try {
      const services = getServices();
      const [systemStatus, deploymentsResp, jobs] = await Promise.all([
        services.systemMonitoring.getSystemStatus(),
        services.deployments.listDeployments({ page: 1, limit: 1000 }),
        services.jobs.listJobs(),
      ]);

      const deployments = deploymentsResp.items;
      const appByDeployment = new Map(deployments.map((d) => [d.id, d.app]));

      const activeJobsCount = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
      const recentJobs: SummaryJob[] = [...jobs]
        .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
        .slice(0, 5)
        .map((j) => ({
          id: j.id,
          deploymentId: j.deploymentId ?? '',
          type: j.type,
          app: (j.deploymentId && appByDeployment.get(j.deploymentId)) || j.deploymentId || 'system',
          status: j.status,
          ...(j.progress !== undefined ? { progress: j.progress } : {}),
          timestamp: j.finishedAt ?? j.startedAt,
        }));

      // One incident, one alert: a failed install surfaces as BOTH an errored
      // deployment and a failed job — fold the job into its deployment so it
      // isn't double-counted. Standalone failed jobs (no errored deployment,
      // e.g. system jobs) still count on their own.
      const erroredDeploymentIds = new Set(deployments.filter((d) => d.status === 'error').map((d) => d.id));
      const unattributedFailedJobs = recentJobs.filter(
        (j) => j.status === 'failed' && !(j.deploymentId && erroredDeploymentIds.has(j.deploymentId)),
      ).length;

      const payload: GetSummaryResponse = {
        deploymentsCount: deployments.length,
        activeJobsCount,
        alertsCount: erroredDeploymentIds.size + unattributedFailedJobs,
        recentJobs,
        system: systemStatus,
      };
      return json(payload);
    } catch (error) {
      return errorResponse(req, error);
    }
  }

  // Catalog
  if (pathname === API.catalog.apps && req.method === 'GET') {
    const page = Number(searchParams.get('page')) || 1;
    const limit = Number(searchParams.get('limit')) || 12;
    const query = searchParams.get('query') || undefined;
    const category = searchParams.get('category') || undefined;
    const source = searchParams.get('source') || undefined;
    const hidePrereleaseOnly = searchParams.get('hidePrereleaseOnly') === 'true';
    try {
      const services = getServices();
      const catalog = services.catalog;
      const payload = await catalog.listApps({ page, limit, q: query, category, source, hidePrereleaseOnly });
      return json(payload);
    } catch (error) {
      // No bundled fallback — the only catalog is the remote one (HOLA_CATALOG_URL).
      // When it's unset/unreachable the catalog is simply empty.
      logger.warn('Catalog list failed; returning empty catalog', {
        error: error instanceof Error ? error.message : String(error),
      });
      return json({ items: [], page, limit, total: 0 } satisfies GetCatalogAppsResponse);
    }
  }

  const catalogAppMatch = pathname.match(/^\/api\/catalog\/apps\/([^/]+)$/);
  if (catalogAppMatch && req.method === 'GET') {
    const appId = decodePathSegment(catalogAppMatch[1], 'app id');
    const source = searchParams.get('source') || undefined;
    try {
      const services = getServices();
      const catalog = services.catalog;
      const payload = await catalog.getApp(appId, source);
      return json(payload);
    } catch {
      return notFound();
    }
  }

  const catalogVersionsMatch = pathname.match(/^\/api\/catalog\/apps\/([^/]+)\/versions$/);
  if (catalogVersionsMatch && req.method === 'GET') {
    const appId = decodePathSegment(catalogVersionsMatch[1], 'app id');
    const source = searchParams.get('source') || undefined;
    try {
      const services = getServices();
      const catalog = services.catalog;
      const payload = await catalog.getVersions(appId, source);
      return json(payload);
    } catch {
      return notFound();
    }
  }

  // Spec 023: a verified SBOM of a catalog version. Matched BEFORE the version
  // detail, whose `/versions/(.+)` would otherwise capture `/sbom`.
  const catalogSbomMatch = pathname.match(/^\/api\/catalog\/apps\/([^/]+)\/versions\/([^/]+)\/sbom$/);
  if (catalogSbomMatch && req.method === 'GET') {
    const appId = decodePathSegment(catalogSbomMatch[1], 'app id');
    const version = decodePathSegment(catalogSbomMatch[2], 'version');
    try {
      const services = getServices();
      const detail = await services.catalog.getVersionDetail(
        appId,
        version,
        searchParams.get('source') || undefined,
        searchParams.get('channel') || undefined,
      );
      return sbomResponse(readSbom(services.bundles.documents, detail.bundleSupplyChain, searchParams));
    } catch (error) {
      return errorResponse(req, error);
    }
  }

  const catalogVersionDetailMatch = pathname.match(/^\/api\/catalog\/apps\/([^/]+)\/versions\/(.+)$/);
  if (catalogVersionDetailMatch && req.method === 'GET') {
    const appId = decodePathSegment(catalogVersionDetailMatch[1], 'app id');
    const version = decodePathSegment(catalogVersionDetailMatch[2], 'version');
    const source = searchParams.get('source') || undefined;
    // Release channel (#428) restricting `latest`/pinned-version eligibility;
    // default `stable` (unchanged behaviour when omitted).
    const channel = searchParams.get('channel') || undefined;
    try {
      const services = getServices();
      const catalog = services.catalog;
      const payload = await catalog.getVersionDetail(appId, version, source, channel);
      return json(withServedBundleVerdicts(payload));
    } catch (error) {
      logger.warn('Catalog version detail failed', {
        appId,
        version,
        error: error instanceof Error ? error.message : String(error),
      });
      // A blanket 404 told the operator the version doesn't exist when the real
      // cause was a blocked registry, a bad credential or an unreachable pull.
      // BundleUnavailableError still maps to 404 (it genuinely is "not there");
      // BundleError carries its own status and reason.
      return errorResponse(req, error);
    }
  }

  // Restore-on-install (spec 007): deployments of `appId` on this host that
  // can serve as a restore source. Ordinary authenticated platform read — NOT
  // a capability-contract broker endpoint (FR-047, contracts/api.md §0).
  const restoreCandidatesMatch = pathname.match(/^\/api\/apps\/([^/]+)\/restore-candidates$/);
  if (restoreCandidatesMatch && req.method === 'GET') {
    const appId = decodePathSegment(restoreCandidatesMatch[1], 'app id');
    const targetVersion = searchParams.get('version') || undefined;
    // Same (source, channel) the draft this read precedes will be created
    // with, so both resolve the same concrete version (SDK comment above).
    const targetSource = searchParams.get('source') || undefined;
    const targetChannel = searchParams.get('channel') || undefined;
    try {
      const services = getServices();
      const sources = await services.deployments.listRestoreSources(appId);

      // `?version=` lets skew/acknowledgements be judged against a specific
      // install target; omitted, every candidate's skew reports `unknown`
      // (no target to compare against) — the route still answers 200 either
      // way, never 404 (FR-042).
      let meta: AppUpgradeMeta | undefined;
      let appEnv: AppEnvVar[] = [];
      // The version skew is actually judged against — the catalog's RESOLVED
      // version, never the raw query value. `?version=latest` (what `hola
      // install --restore-list` sends by default) is not a comparable version:
      // `compareVersions` parses the word `latest` as `0.0.0`, so comparing a
      // candidate against it reports every candidate as RESTORE_SOURCE_NEWER.
      // `draft.ts` already resolves the same way (`defaults.resolvedVersion ??
      // request.version`), so the listing and the create-time refusal agree.
      let effectiveTargetVersion = targetVersion;
      if (targetVersion) {
        try {
          const detail = await services.catalog.getVersionDetail(appId, targetVersion, targetSource, targetChannel);
          meta = detail.upgrade;
          appEnv = detail.defaultEnv;
          effectiveTargetVersion = detail.version ?? targetVersion;
        } catch (error) {
          logger.warn('Restore candidates: target version detail unavailable; skew reported as unknown', {
            appId,
            targetVersion,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      const localCandidates: RestoreCandidate[] = sources.map((source) =>
        resolveListedCandidate(source, effectiveTargetVersion, meta, appEnv),
      );
      // spec 008: provider-origin candidates (empty when no restore@1
      // provider is installed/consented — FR-047, SC-013) merge into the
      // SAME lineages array, not a separate section.
      // Same `appEnv` the local path already resolves above — a provider
      // candidate carries no environment record at all (FR-052), so this is
      // what names the platform-minted secrets its restore re-mints (#503).
      const providerCandidates = await services.deployments.listProviderRestoreSources(
        appId,
        effectiveTargetVersion,
        meta,
        appEnv,
      );
      const candidates: RestoreCandidate[] = [...localCandidates, ...providerCandidates];
      const grouped = groupIntoLineages(candidates);
      // FR-052a: never default an inferred-identity candidate, even alone.
      const { lineages, defaultCandidateId, requiresExplicitChoice } = suppressInferredDefault(grouped);
      const response: ListRestoreCandidatesResponse = { appId, lineages, defaultCandidateId, requiresExplicitChoice };
      return json(response);
    } catch (error) {
      logger.warn('Restore candidates lookup failed', {
        appId,
        error: error instanceof Error ? error.message : String(error),
      });
      return errorResponse(req, error);
    }
  }

  // Catalog refresh
  if (pathname === API.catalog.refresh && req.method === 'POST') {
    try {
      const force = searchParams.get('force') === 'true';
      const services = getServices();
      const catalog = services.catalog;
      const sources = await catalog.refresh(force);
      const response: RefreshCatalogResponse = { success: true, timestamp: new Date().toISOString(), sources };
      return json(response);
    } catch (error) {
      logger.warn('Catalog refresh failed', { error: error instanceof Error ? error.message : String(error) });
      return json({ error: { code: 'REFRESH_FAILED', message: 'Catalog refresh failed' } }, { status: 500 });
    }
  }

  // ===== REGISTRY CREDENTIAL ROUTES =====
  // Instance-level, admin-gated (behind the same auth middleware as every /api
  // route). Secrets are write-only: the token is never returned to clients.
  if (pathname === API.registryCredentials.base && req.method === 'GET') {
    try {
      const items = await getServices().registryCredentials.list();
      return json({ items } satisfies ListRegistryCredentialsResponse);
    } catch (error) {
      logger.error('Failed to list registry credentials', error as Error);
      return json(
        { error: { code: 'CREDENTIAL_LIST_FAILED', message: 'Failed to list registry credentials' } },
        { status: 500 },
      );
    }
  }

  if (pathname === API.registryCredentials.base && req.method === 'POST') {
    try {
      const body = (await req.json().catch(() => ({}))) as Partial<AddRegistryCredentialRequest>;
      if (!body.registry || !body.username || !body.password) {
        return json(
          { error: { code: 'MISSING_FIELDS', message: 'registry, username and password are required' } },
          { status: 400 },
        );
      }
      const record = await getServices().registryCredentials.add(body as AddRegistryCredentialRequest);
      return json(record, { status: 201 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = message === 'CREDENTIAL_ID_EXISTS' ? 409 : 500;
      logger.warn('Failed to add registry credential', { error: message });
      return json({ error: { code: 'CREDENTIAL_ADD_FAILED', message } }, { status });
    }
  }

  const credMatch = pathname.match(/^\/api\/registry-credentials\/([^/]+)$/);
  if (credMatch && req.method === 'DELETE') {
    const id = decodePathSegment(credMatch[1], 'credential id');
    try {
      await getServices().registryCredentials.remove(id);
      return json({ success: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === 'CREDENTIAL_NOT_FOUND') return notFound();
      logger.error('Failed to remove registry credential', error as Error);
      return json(
        { error: { code: 'CREDENTIAL_REMOVE_FAILED', message: 'Failed to remove registry credential' } },
        { status: 500 },
      );
    }
  }

  // ===== CATALOG SOURCE ROUTES =====
  // Managed list of catalog.json sources (Homebrew-tap model). Instance-level,
  // admin-gated. The built-in `hola` source is synthesized (not stored) and can't
  // be removed.
  if (pathname === API.catalogSources.base && req.method === 'GET') {
    try {
      const items = (await getServices().catalogSources.list()).map((record) => ({
        ...record,
        // Spec 013: which signature trust root applies to this source's bundles.
        signatureTrust: sourceSignatureTrust(record.id),
      }));
      return json({ items } satisfies ListCatalogSourcesResponse);
    } catch (error) {
      logger.error('Failed to list catalog sources', error as Error);
      return json(
        { error: { code: 'SOURCE_LIST_FAILED', message: 'Failed to list catalog sources' } },
        { status: 500 },
      );
    }
  }

  if (pathname === API.catalogSources.base && req.method === 'POST') {
    try {
      const body = (await req.json().catch(() => ({}))) as Partial<AddCatalogSourceRequest>;
      if (!body.id || !body.url) {
        return json({ error: { code: 'MISSING_FIELDS', message: 'id and url are required' } }, { status: 400 });
      }
      const record = await getServices().catalogSources.add(body as AddCatalogSourceRequest);
      return json(record, { status: 201 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = message === 'SOURCE_ID_EXISTS' ? 409 : 400;
      logger.warn('Failed to add catalog source', { error: message });
      return json({ error: { code: 'SOURCE_ADD_FAILED', message } }, { status });
    }
  }

  // Probe a catalog.json before it's added: reports the registries its apps
  // publish from so the operator grants consent from real data. Read-only —
  // nothing is stored, and it MUST be matched before the `/:id` regex below.
  if (pathname === API.catalogSources.preview && req.method === 'POST') {
    try {
      const body = (await req.json().catch(() => ({}))) as Partial<PreviewCatalogSourceRequest>;
      if (!body.url || typeof body.url !== 'string') {
        return json({ error: { code: 'SOURCE_URL_INVALID', message: 'url is required' } }, { status: 400 });
      }
      return json(await getServices().catalog.previewSource(body.url));
    } catch (error) {
      logger.warn('Catalog source preview failed', { error: error instanceof Error ? error.message : String(error) });
      // Typed BundleErrors carry their own status (502 unreachable, 422 malformed)
      // and message — the operator needs the real reason to fix the URL.
      return errorResponse(req, error);
    }
  }

  const sourceMatch = pathname.match(/^\/api\/catalog-sources\/([^/]+)$/);
  // PATCH a source in place. Chiefly so `allowRegistries` can be added after the
  // fact — the usual fix for a REF_NOT_ALLOWED pull — without delete-and-re-add.
  if (sourceMatch && (req.method === 'PATCH' || req.method === 'PUT')) {
    const id = decodePathSegment(sourceMatch[1], 'catalog source id');
    try {
      const body = (await req.json().catch(() => ({}))) as UpdateCatalogSourceRequest;
      const record = await getServices().catalogSources.update(id, body);
      return json(record);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === 'SOURCE_NOT_FOUND') return notFound();
      const status = message === 'SOURCE_ID_RESERVED' ? 400 : message.startsWith('SOURCE_') ? 400 : 500;
      logger.warn('Failed to update catalog source', { id, error: message });
      return json({ error: { code: 'SOURCE_UPDATE_FAILED', message } }, { status });
    }
  }

  if (sourceMatch && req.method === 'DELETE') {
    const id = decodePathSegment(sourceMatch[1], 'catalog source id');
    try {
      await getServices().catalogSources.remove(id);
      return json({ success: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === 'SOURCE_NOT_FOUND') return notFound();
      const status = message === 'SOURCE_ID_RESERVED' ? 400 : 500;
      logger.warn('Failed to remove catalog source', { error: message });
      return json({ error: { code: 'SOURCE_REMOVE_FAILED', message } }, { status });
    }
  }

  // ===== INSTALL FROM OCI REFERENCE =====
  // The escape hatch for one-off private/first-party packages. Builds a by-ref
  // draft (pull → validate → seed) via the same primitive catalog installs use;
  // the caller then finalizes + deploys the returned draft like any other.
  if (pathname === API.installFromRef && req.method === 'POST') {
    try {
      const body = (await req.json().catch(() => ({}))) as Partial<InstallFromRefRequest>;
      if (!body.ociRef) {
        return json({ error: { code: 'MISSING_OCI_REF', message: 'ociRef is required' } }, { status: 400 });
      }
      const payload = await getServices().drafts.createDraft({
        ociRef: body.ociRef,
        credentialRef: body.credentialRef,
        version: body.version,
      });
      return json({ draftId: payload.draftId } satisfies InstallFromRefResponse);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('Install-from-ref failed', { error: message });
      return json({ error: { code: 'INSTALL_FROM_REF_FAILED', message } }, { status: 400 });
    }
  }

  // ===== DRAFT ROUTES =====
  // Draft creation
  if (pathname === API.drafts.create && req.method === 'POST') {
    let body: Partial<CreateDraftRequest> | undefined;
    let context: RequestContext | undefined;

    try {
      body = (await req.json().catch(() => ({}))) as Partial<CreateDraftRequest>;
      context = getRequestContext(req);
      logger.info('Creating draft', {
        requestId: context?.requestId,
        appId: body.appId,
        version: body.version,
      });

      if (!body.appId && !body.ociRef) {
        return json({ error: { code: 'MISSING_APP_ID', message: 'appId or ociRef is required' } }, { status: 400 });
      }

      const services = getServices();
      // Refresh a stale catalog once before reporting a missing app/version (#614).
      const payload = await createDraftFresh(services, body as CreateDraftRequest);
      // F03 (#671): the same response policy as the draft read — a new draft's
      // rows already hold the secrets the server generated.
      if (!canReadSecrets(req)) {
        payload.appEnv = redactSecretEnvValues(payload.appEnv ?? []);
        payload.systemEnv = redactSecretEnvValues(payload.systemEnv ?? []);
      }

      logger.info('Draft created successfully', {
        requestId: context?.requestId,
        draftId: payload.draftId,
      });
      return json(payload);
    } catch (error) {
      logger.error('Failed to create draft', error instanceof Error ? error : new Error(String(error)), {
        requestId: context?.requestId,
        appId: body?.appId,
      });
      // Surface the real reason. A blanket "Failed to create draft"/500 hid
      // actionable failures (registry not in the allowlist, bad credential,
      // unreachable registry) behind a message the operator can do nothing with.
      // Typed errors map to their own status + code; anything untyped still
      // lands as a 500, so this only ever adds information.
      return errorResponse(req, error);
    }
  }

  // Draft by ID operations
  const draftMatch = pathname.match(/^\/api\/drafts\/([^/]+)$/);
  if (draftMatch && req.method === 'GET') {
    try {
      const draftId = draftMatch[1];
      const context = getRequestContext(req);
      logger.info('Getting draft', { requestId: context?.requestId, draftId });

      const services = getServices();
      const payload = withServedBundleVerdicts(await services.drafts.getDraft(draftId));
      // F03: the same response policy as the deployment config read — a draft's
      // env rows hold the same secrets (including ones the wizard generated),
      // and this is an unmatched GET, so any authenticated principal reaches it.
      if (!canReadSecrets(req)) payload.appEnv = redactSecretEnvValues(payload.appEnv ?? []);

      logger.info('Draft retrieved successfully', {
        requestId: context?.requestId,
        draftId,
      });
      return json(payload);
    } catch (error) {
      logger.error('Failed to get draft', error as Error);
      return json({ error: { code: 'DRAFT_NOT_FOUND', message: 'Draft not found' } }, { status: 404 });
    }
  }

  if (draftMatch && (req.method === 'PATCH' || req.method === 'PUT')) {
    try {
      const draftId = draftMatch[1];
      const body = (await req.json().catch(() => ({}))) as PatchDraftRequest;
      const context = getRequestContext(req);
      logger.info('Updating draft', { requestId: context?.requestId, draftId });

      const services = getServices();
      const payload = await services.drafts.updateDraft(draftId, body);

      logger.info('Draft updated successfully', {
        requestId: context?.requestId,
        draftId,
      });
      // F03 (#671): the echoed draft carries the same rows the draft read withholds.
      const draft = canReadSecrets(req)
        ? payload.draft
        : { ...payload.draft, appEnv: redactSecretEnvValues(payload.draft.appEnv ?? []) };
      return json({ ...payload, draft: withServedBundleVerdicts(draft) });
    } catch (error) {
      const draftId = draftMatch[1];
      const status = (error as ServiceError)?.code === 'NOT_FOUND' ? 404 : 500;
      logger.error('Failed to update draft', error instanceof Error ? error : new Error(String(error)), {
        draftId,
        status,
      });
      return json(
        {
          error: {
            code: status === 404 ? 'DRAFT_NOT_FOUND' : 'DRAFT_UPDATE_FAILED',
            message: status === 404 ? 'Draft not found' : 'Failed to update draft',
          },
        },
        { status },
      );
    }
  }

  if (draftMatch && req.method === 'DELETE') {
    try {
      const draftId = draftMatch[1];
      const context = getRequestContext(req);
      logger.info('Deleting draft', { requestId: context?.requestId, draftId });

      const services = getServices();
      await services.drafts.deleteDraft(draftId);

      logger.info('Draft deleted successfully', {
        requestId: context?.requestId,
        draftId,
      });
      return new Response(null, { status: 204 });
    } catch (error) {
      const draftId = draftMatch[1];
      const status = (error as ServiceError)?.code === 'NOT_FOUND' ? 404 : 500;
      logger.error('Failed to delete draft', error instanceof Error ? error : new Error(String(error)), {
        draftId,
        status,
      });
      return json(
        {
          error: {
            code: status === 404 ? 'DRAFT_NOT_FOUND' : 'DRAFT_DELETE_FAILED',
            message: status === 404 ? 'Draft not found' : 'Failed to delete draft',
          },
        },
        { status },
      );
    }
  }

  // Draft uploads
  const draftUploadsMatch = pathname.match(/^\/api\/drafts\/([^/]+)\/uploads$/);
  if (draftUploadsMatch && req.method === 'POST') {
    try {
      const draftId = draftUploadsMatch[1];
      const context = getRequestContext(req);
      logger.info('Uploading file to draft', { requestId: context?.requestId, draftId });

      // Handle multipart form data or JSON body with file content
      const contentType = req.headers.get('content-type') || '';
      let fileData: { name: string; content: Buffer; kind: DraftFile['kind']; path?: string };

      if (contentType.includes('multipart/form-data')) {
        const form = await req.formData();
        const filePart = form.get('file');
        if (!(filePart instanceof File)) {
          return json(
            { error: { code: 'BAD_UPLOAD', message: 'multipart/form-data must include a file field' } },
            { status: 400 },
          );
        }
        const buf = Buffer.from(await filePart.arrayBuffer());
        const name = (form.get('name') as string) || filePart.name || 'upload';
        const kindStr = (form.get('kind') as string) || 'additionalFile';
        const validKinds: DraftFile['kind'][] = ['composeOverride', 'additionalFile', 'env', 'secret'];
        const kind = validKinds.includes(kindStr as DraftFile['kind'])
          ? (kindStr as DraftFile['kind'])
          : 'additionalFile';
        const path = (form.get('path') as string) || undefined;
        if (path && (path.startsWith('/') || path.split('/').some((seg) => seg === '..'))) {
          return json(
            { error: { code: 'INVALID_PATH', message: 'Path must be relative and must not contain ".."' } },
            { status: 400 },
          );
        }
        fileData = { name, content: buf, kind, path };
      } else {
        // Handle JSON-encoded file content
        const body = await req.json();
        const validKinds: DraftFile['kind'][] = ['composeOverride', 'additionalFile', 'env', 'secret'];
        const kind = validKinds.includes(body.kind) ? body.kind : 'additionalFile';
        if (typeof body.content !== 'string') {
          return json(
            { error: { code: 'BAD_UPLOAD', message: 'JSON body must provide base64 content' } },
            { status: 400 },
          );
        }
        if (
          body.path &&
          (body.path.startsWith('/') ||
            String(body.path)
              .split('/')
              .some((seg: string) => seg === '..'))
        ) {
          return json(
            { error: { code: 'INVALID_PATH', message: 'Path must be relative and must not contain ".."' } },
            { status: 400 },
          );
        }
        fileData = {
          name: body.name || 'upload',
          content: Buffer.from(body.content, 'base64'),
          kind,
          path: body.path || undefined,
        };
      }

      // The file name becomes part of the on-disk blob path, so it must be a bare
      // file name — reject path separators / '..' the same way `path` is guarded
      // above (else a crafted name could traverse outside the draft directory).
      if (
        fileData.name.includes('/') ||
        fileData.name.includes('\\') ||
        fileData.name === '.' ||
        fileData.name === '..'
      ) {
        return json(
          { error: { code: 'INVALID_NAME', message: 'File name must not contain path separators or ".."' } },
          { status: 400 },
        );
      }

      const services = getServices();
      const payload = await services.drafts.uploadFile(draftId, fileData);

      logger.info('File uploaded successfully', {
        requestId: context?.requestId,
        draftId,
        uploadId: payload.uploadId,
        fileName: payload.name,
      });
      return json(payload);
    } catch (error) {
      const draftId = draftUploadsMatch[1];
      logger.error('Failed to upload file', error instanceof Error ? error : new Error(String(error)), {
        draftId,
      });
      return json({ error: { code: 'FILE_UPLOAD_FAILED', message: 'Failed to upload file' } }, { status: 500 });
    }
  }

  const draftUploadByIdMatch = pathname.match(/^\/api\/drafts\/([^/]+)\/uploads\/([^/]+)$/);
  if (draftUploadByIdMatch && req.method === 'DELETE') {
    try {
      const draftId = draftUploadByIdMatch[1];
      const uploadId = draftUploadByIdMatch[2];
      const context = getRequestContext(req);
      logger.info('Deleting file from draft', { requestId: context?.requestId, draftId, uploadId });

      const services = getServices();
      await services.drafts.deleteFile(draftId, uploadId);

      logger.info('File deleted successfully', {
        requestId: context?.requestId,
        draftId,
        uploadId,
      });
      return new Response(null, { status: 204 });
    } catch (error) {
      const draftId = draftUploadByIdMatch[1];
      const uploadId = draftUploadByIdMatch[2];
      const status = (error as ServiceError)?.code === 'NOT_FOUND' ? 404 : 500;
      logger.error('Failed to delete file', error instanceof Error ? error : new Error(String(error)), {
        draftId,
        uploadId,
        status,
      });
      return json(
        {
          error: {
            code: status === 404 ? 'FILE_NOT_FOUND' : 'FILE_DELETE_FAILED',
            message: status === 404 ? 'File not found' : 'Failed to delete file',
          },
        },
        { status },
      );
    }
  }

  // Draft validation
  const draftValidateMatch = pathname.match(/^\/api\/drafts\/([^/]+)\/validate$/);
  if (draftValidateMatch && req.method === 'POST') {
    try {
      const draftId = draftValidateMatch[1];
      const context = getRequestContext(req);
      logger.info('Validating draft', { requestId: context?.requestId, draftId });

      const services = getServices();
      const payload = await services.drafts.validateDraft(draftId);

      logger.info('Draft validated successfully', {
        requestId: context?.requestId,
        draftId,
        isValid: payload.ok,
        errorCount: payload.errors.length,
        warningCount: payload.warnings.length,
      });
      return json(payload);
    } catch (error) {
      const draftId = draftValidateMatch[1];
      const status = (error as ServiceError)?.code === 'NOT_FOUND' ? 404 : 500;
      logger.error('Failed to validate draft', error instanceof Error ? error : new Error(String(error)), {
        draftId,
        status,
      });
      return json(
        {
          error: {
            code: status === 404 ? 'DRAFT_NOT_FOUND' : 'DRAFT_VALIDATION_FAILED',
            message: status === 404 ? 'Draft not found' : 'Failed to validate draft',
          },
        },
        { status },
      );
    }
  }

  // Draft preflight
  const draftPreflightMatch = pathname.match(/^\/api\/drafts\/([^/]+)\/preflight$/);
  if (draftPreflightMatch && req.method === 'POST') {
    try {
      const draftId = draftPreflightMatch[1];
      const context = getRequestContext(req);
      logger.info('Running preflight check for draft', { requestId: context?.requestId, draftId });

      // Optional body (spec 015, hola#453): the intended name / override, so
      // preflight judges the install create will perform.
      const intended = parsePreflightIntent(await req.text().catch(() => ''));
      const services = getServices();
      const payload = await services.drafts.preflightCheck(draftId, intended);

      logger.info('Preflight check completed', {
        requestId: context?.requestId,
        draftId,
        isReady: payload.ok,
        checkCount: payload.checks.length,
      });
      return json(payload);
    } catch (error) {
      const draftId = draftPreflightMatch[1];
      const status = (error as ServiceError)?.code === 'NOT_FOUND' ? 404 : 500;
      logger.error('Failed to run preflight check', error instanceof Error ? error : new Error(String(error)), {
        draftId,
        status,
      });
      return json(
        {
          error: {
            code: status === 404 ? 'DRAFT_NOT_FOUND' : 'PREFLIGHT_CHECK_FAILED',
            message: status === 404 ? 'Draft not found' : 'Failed to run preflight check',
          },
        },
        { status },
      );
    }
  }

  // Draft finalization
  const draftFinalizeMatch = pathname.match(/^\/api\/drafts\/([^/]+)\/finalize$/);
  if (draftFinalizeMatch && req.method === 'POST') {
    try {
      const draftId = draftFinalizeMatch[1];
      const context = getRequestContext(req);
      logger.info('Finalizing draft', { requestId: context?.requestId, draftId });

      const services = getServices();
      const payload = await services.drafts.finalizeDraft(draftId);

      logger.info('Draft finalized successfully', {
        requestId: context?.requestId,
        draftId,
        checksum: payload.checksum,
      });
      // The manifest on disk keeps the fingerprint; the echo does not (hola#665).
      // F03 (#671): the echoed spec carries the draft's env rows.
      let spec = payload.spec as {
        bundleSignature?: BundleSignatureRecord;
        bundleSupplyChain?: BundleSupplyChainRecord;
        appEnv?: AppEnvVar[];
      } | null;
      if (spec && typeof spec === 'object' && Array.isArray(spec.appEnv) && !canReadSecrets(req)) {
        spec = { ...spec, appEnv: redactSecretEnvValues(spec.appEnv) };
      }
      return json(spec && typeof spec === 'object' ? { ...payload, spec: withServedBundleVerdicts(spec) } : payload);
    } catch (error) {
      // A platform-floor refusal (spec 015, FR-003) is a 400 whose
      // `details.code`/`required`/`running` clients act on; the blanket 500
      // below would discard them. Other typed 400s gain their reason the same way.
      if (error instanceof ValidationError) return errorResponse(req, error);
      const draftId = draftFinalizeMatch[1];
      const codeVal = (error as ServiceError)?.code;
      const status = codeVal === 'NOT_FOUND' ? 404 : codeVal === 'CONFLICT' ? 409 : 500;
      logger.error('Failed to finalize draft', error instanceof Error ? error : new Error(String(error)), {
        draftId,
        status,
      });
      return json(
        {
          error: {
            code: status === 404 ? 'DRAFT_NOT_FOUND' : 'DRAFT_FINALIZATION_FAILED',
            message: status === 404 ? 'Draft not found' : 'Failed to finalize draft',
          },
        },
        { status },
      );
    }
  }

  // Deployments
  // All deployment routes are served by the single authoritative DeploymentService
  // (selected per-environment in the service factory). Errors are mapped centrally
  // via errorResponse() so unknown deployments fail uniformly with a typed 404.
  if (pathname === API.deployments.base && req.method === 'GET') {
    const page = Number(searchParams.get('page')) || 1;
    const limit = Number(searchParams.get('limit')) || 12;
    const q = searchParams.get('q') || undefined;
    const statusParam = searchParams.get('status') || 'all';
    // Pre-release list filter (spec 005, US5): keeps only rows whose followed
    // or running-build channel is non-stable, applied server-side before
    // pagination (contracts/api.md).
    const prerelease = searchParams.get('prerelease') === 'true';

    try {
      const services = getServices();
      const payload: GetDeploymentsResponse = await services.deployments.listDeployments({
        page,
        limit,
        q,
        status:
          statusParam === 'all' ? 'all' : (statusParam as 'running' | 'stopped' | 'installing' | 'updating' | 'error'),
        ...(prerelease ? { prerelease } : {}),
      });
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  if (pathname === API.deployments.subdomainAvailable && req.method === 'GET') {
    // Live subdomain-availability check for the install wizard (#246).
    try {
      const input = searchParams.get('subdomain') ?? '';
      const services = getServices();
      const payload: GetSubdomainAvailabilityResponse = await services.routing.checkSubdomain(input);
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  if (pathname === API.deployments.base && req.method === 'POST') {
    // create from draft
    try {
      const body = await req.json().catch(() => ({}));
      const services = getServices();
      // Capture the installing user from the authenticated principal so the async
      // deploy job (which has no request context) can resolve `${HOLA_USER_EMAIL}`
      // and `${HOLA_USER_USERNAME}`. An SSO user is themselves; the admin key is
      // attributed to the host's named admin (see installer-identity). Server-
      // supplied — we ignore any client-sent installedBy.
      requireGrantCapability(req, [body.grants, body.elevatedConsents, body.mcpConsents]);
      requireExploitedOverrideCapability(req, body.allowExploited, { route: 'install', draftId: body.draftId });
      // Consent answers are lists of ids, never coerced: a bare string would be
      // read character by character (or substring-matched) further down.
      const grants = stringList(body.grants, 'grants');
      const elevatedConsents = stringList(body.elevatedConsents, 'elevatedConsents');
      const mcpConsents = stringList(body.mcpConsents, 'mcpConsents');
      const installedBy = resolveInstalledBy(getPrincipal(req));
      const payload = await services.deployments.createFromDraft({
        ...body,
        grants,
        elevatedConsents,
        mcpConsents,
        installedBy,
        allowSuperseded: optionalFlag(body.allowSuperseded, 'allowSuperseded'),
        allowExploited: optionalFlag(body.allowExploited, 'allowExploited'),
        // Server-supplied, like installedBy: any client value is replaced.
        supersessionActor: grantActor(req),
      });
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // On-demand richer update check (#299): pulls the target bundle for its
  // upgrade metadata + skip-guard verdict. Matched before the generic `:id` GET
  // (its `$`-anchored pattern excludes this sub-path anyway).
  const updateCheckMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/update-check$/);
  if (updateCheckMatch && req.method === 'GET') {
    const id = updateCheckMatch[1];
    try {
      const services = getServices();
      const payload = await services.deployments.getUpdateCheck(id);
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Manifest-declared push targets (#409), resolved to absolute host paths the
  // CLI can rsync into. Same placement rationale as update-check above.
  const pushTargetsMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/push-targets$/);
  if (pushTargetsMatch && req.method === 'GET') {
    const id = pushTargetsMatch[1];
    try {
      const services = getServices();
      const payload = await services.deployments.getPushTargets(id);
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Run a push target's manifest-declared postHook after the bytes have landed
  // (#409). The command comes from the server-side manifest — the body names a
  // target, never a command.
  const pushHookMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/push-hooks$/);
  if (pushHookMatch && req.method === 'POST') {
    const id = pushHookMatch[1];
    try {
      const body = (await req.json().catch(() => ({}))) as PostDeploymentPushHookRequest;
      if (!body?.targetId || typeof body.targetId !== 'string') {
        throw new ValidationError('targetId is required');
      }
      const services = getServices();
      const payload = await services.deployments.runPushHook(id, body.targetId);
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Opt-in private Tailscale ingress (spec 010). Before the generic `/:id` match.
  // Mutations resolve to `write:deployments` through the existing mutating-method default.
  const tailscaleIngressMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/tailscale-ingress$/);
  if (tailscaleIngressMatch) {
    const id = tailscaleIngressMatch[1];
    try {
      const services = getServices();
      if (req.method === 'GET') {
        const refresh = new URL(req.url).searchParams.get('refresh') === 'true';
        return json(await services.deployments.getTailscaleIngress(id, { refresh }));
      }
      if (req.method === 'PUT') {
        const body = await req.json().catch(() => undefined);
        return json(await services.deployments.setTailscaleIngress(id, body));
      }
      if (req.method === 'DELETE') {
        return json(await services.deployments.disableTailscaleIngress(id));
      }
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Optional Compose profiles of an installed app (#702). Before the generic
  // `/:id` match. PUT resolves to `write:deployments` (administrators) through
  // the mutating-method default, like the private-ingress route above.
  const profilesMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/profiles$/);
  if (profilesMatch) {
    const id = profilesMatch[1];
    try {
      const services = getServices();
      if (req.method === 'GET') {
        return json(await services.deployments.getProfiles(id));
      }
      if (req.method === 'PUT') {
        const body = await req.json().catch(() => undefined);
        return json(await services.deployments.setProfiles(id, body));
      }
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Spec 023: a verified SBOM of the active release. Same authorization as the
  // deployment detail read.
  const deploymentSbomMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/sbom$/);
  if (deploymentSbomMatch && req.method === 'GET') {
    try {
      const services = getServices();
      const record = await services.deployments.getSupplyChainRecord(deploymentSbomMatch[1]);
      return sbomResponse(readSbom(services.bundles.documents, record, searchParams));
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  const deploymentMatch = pathname.match(/^\/api\/deployments\/([^/]+)$/);
  if (deploymentMatch && req.method === 'GET') {
    const id = deploymentMatch[1];
    try {
      const services = getServices();
      const payload = await (services.deployments.getObservedDeployment?.(id) ??
        services.deployments.getDeployment(id));
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  if (deploymentMatch && req.method === 'PATCH') {
    const id = deploymentMatch[1];
    try {
      const body = (await req.json().catch(() => ({}))) as PatchDeploymentRequest;
      const services = getServices();
      const payload: PatchDeploymentResponse = await services.deployments.updateDeployment(id, body);
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  if (deploymentMatch && req.method === 'DELETE') {
    const id = deploymentMatch[1];
    try {
      const services = getServices();
      // `?force=true` is the explicit, separate force-removal operation (F09):
      // uninstall otherwise refuses when the containers cannot be confirmed
      // stopped, which would leave a genuinely wedged container unremovable.
      const force = new URL(req.url).searchParams.get('force') === 'true';
      const result = await services.deployments.deleteDeployment(id, { force });
      return json({ ok: true, ...(result && result.warnings?.length ? { warnings: result.warnings } : {}) });
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  const deploymentActionsMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/actions$/);
  if (deploymentActionsMatch && req.method === 'POST') {
    const deploymentId = deploymentActionsMatch[1];
    const body = (await req.json().catch(() => ({}))) as Partial<PostDeploymentActionRequest>;
    const action = body.action;

    if (!action || !['start', 'stop', 'restart', 'delete'].includes(action)) {
      return json({ error: { code: 'INVALID_ACTION', message: 'Invalid action' } }, { status: 400 });
    }

    try {
      const services = getServices();
      const payload: PostDeploymentActionResponse = await services.deployments.executeAction(deploymentId, { action });
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Deployment rollback
  const deploymentRollbackMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/rollback$/);
  if (deploymentRollbackMatch && req.method === 'POST') {
    const deploymentId = deploymentRollbackMatch[1];
    try {
      const body = (await req.json().catch(() => ({}))) as RollbackRequest;
      const services = getServices();
      const payload: RollbackResponse = await services.deployments.rollback(deploymentId, body);
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Deployment promote (upgrade to a newer catalog version) — #284 Phase 2.
  // One endpoint orchestrates the whole upgrade: resolve the target version, build
  // a draft from the catalog bundle, carry the deployment's current env/secrets
  // forward onto the new release, finalize, then promote (which runs the upgrade
  // skip-guard + pre-upgrade snapshot before switching the active release).
  const deploymentPromoteMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/promote$/);
  if (deploymentPromoteMatch && req.method === 'POST') {
    const deploymentId = deploymentPromoteMatch[1];
    try {
      const body = (await req.json().catch(() => ({}))) as PromoteDeploymentRequest;
      requireGrantCapability(req, [
        body.grants,
        body.declinedGrants,
        body.elevatedConsents,
        body.declinedElevated,
        body.mcpConsents,
      ]);
      requireExploitedOverrideCapability(req, body.allowExploited, { route: 'promote', deploymentId });
      const allowSuperseded = optionalFlag(body.allowSuperseded, 'allowSuperseded');
      const allowExploited = optionalFlag(body.allowExploited, 'allowExploited');
      const context = getRequestContext(req);
      const services = getServices();
      const detail = await services.deployments.getDeployment(deploymentId);
      const appId = detail.app;
      // Resolve the target version + the deployment's channel (#428): default
      // is the channel-filtered `latestVersion`; an explicit `body.version` is
      // validated for channel eligibility here (VERSION_NOT_ON_CHANNEL) before
      // any draft is built. The detail read above is handed over (#432) so the
      // resolution reuses it rather than re-reading the deployment and
      // re-fetching the catalog version list.
      // #464: `latestVersion` comes from the CACHED catalog index (24h by
      // default), so "nothing newer" may just be a stale cache. When the inferred
      // target is missing or equal to what is running, this refreshes once and
      // asks again before we conclude anything — see resolveUpgradeTargetFresh.
      const resolved = await resolveUpgradeTargetFresh(
        { deployments: services.deployments, catalog: services.catalog },
        deploymentId,
        body.version,
        detail,
        (reason) =>
          logger.info('Refreshing the catalog before concluding an upgrade has no target', {
            requestId: context?.requestId,
            deploymentId,
            reason,
          }),
      );
      const { version: targetVersion, channel } = resolved;
      // A same-version promote is a legitimate repair, but only when it is what
      // the caller ASKED for. Inferred, it is the silent no-op of #464: an
      // upgrade that upgrades nothing while reporting success.
      if (!body.version && targetVersion && targetVersion === resolved.detail.version) {
        return json(
          {
            error: {
              code: 'ALREADY_AT_VERSION',
              message:
                `${deploymentId} is already on ${targetVersion} — nothing to upgrade to. ` +
                `Pass an explicit { "version": "${targetVersion}" } to re-promote the version it is already running.`,
              details: { version: targetVersion, channel },
            },
          },
          { status: 400 },
        );
      }
      if (!targetVersion) {
        return json(
          {
            error: {
              code: 'NO_TARGET_VERSION',
              message:
                'No version to promote to — the deployment is already at the latest known version (or the catalog is unavailable). Pass an explicit { "version": "x.y.z" }.',
            },
          },
          { status: 400 },
        );
      }
      // Build the target release from the catalog, then carry the operator's current
      // config forward onto the new version: env values/secrets (merged by key — a key
      // absent from the deployment keeps the new version's catalog default) and system
      // overrides. Ports are NOT carried — the new version's compose defines its own.
      //
      // Rebuild the draft from the SAME catalog source the app was installed from
      // (#340): createDraft defaults source to `hola`, so an app from a custom
      // source (e.g. a private catalog) would 404 with APP_NOT_FOUND on upgrade.
      //
      // `channel` (#428) is a second line of defence, not the primary check
      // (resolveUpgradeTarget already validated it above): it keeps the
      // deployment's channel sticky through the draft/finalize round-trip so an
      // upgrade never implicitly changes what the deployment follows.
      const source = await services.deployments.getDeploymentSource(deploymentId);
      // The registry credential the install named (for a private runtime image)
      // must ride the rebuilt draft too: it is what the finalized manifest —
      // and so the deploy job's `compose pull` — reads it from. Without it the
      // upgraded release has no credential and fails at the image pull.
      const credentialRef = await services.deployments.getDeploymentCredentialRef(deploymentId);
      const draft = await services.drafts.createDraft({
        appId,
        version: targetVersion,
        source,
        channel,
        credentialRef,
      });
      try {
        const carried = await services.deployments.getActiveConfig(deploymentId);
        const draftDetail = await services.drafts.getDraft(draft.draftId);
        // Keys the operator already set win; a key an earlier release declared and
        // the running one dropped (a rollback) gets its remembered value back
        // (#770); a key the NEW version introduces with a `generate` recipe is
        // minted here rather than refused (#458). See mergeUpgradeAppEnv for the
        // full rule.
        const mergedAppEnv = mergeUpgradeAppEnv(
          draftDetail.appEnv ?? [],
          carried.appEnv,
          carried.retainedAppEnv,
          carried.harvestedAppEnv,
          new Set(carried.operatorSet),
        );
        const patch: PatchDraftRequest = {};
        if (mergedAppEnv.length > 0) patch.appEnv = mergedAppEnv;
        if (Object.keys(carried.systemOverrides).length > 0) patch.systemOverrides = carried.systemOverrides;
        // Hola's write, not the operator's: each row keeps the edit provenance
        // mergeUpgradeAppEnv gave it (hola#781) instead of being marked for
        // differing from the new bundle's default.
        if (Object.keys(patch).length > 0)
          await services.drafts.updateDraft(draft.draftId, patch, { envProvenance: 'carried' });
        try {
          await services.drafts.finalizeDraft(draft.draftId);
        } catch (finalizeErr) {
          throw asPromoteValidationError(finalizeErr);
        }
        logger.info('Promoting deployment to new release', {
          requestId: context?.requestId,
          deploymentId,
          appId,
          targetVersion,
          draftId: draft.draftId,
        });
        const payload: PromoteDeploymentResponse = await services.deployments.promote(deploymentId, {
          draftId: draft.draftId,
          snapshot: body.snapshot,
          // Grant answers for what this upgrade adds (spec 012, US3, #531).
          grants: stringList(body.grants, 'grants'),
          declinedGrants: stringList(body.declinedGrants, 'declinedGrants'),
          elevatedConsents: stringList(body.elevatedConsents, 'elevatedConsents'),
          declinedElevated: stringList(body.declinedElevated, 'declinedElevated'),
          mcpConsents: stringList(body.mcpConsents, 'mcpConsents'),
          principal: grantActor(req),
          allowSuperseded,
          allowExploited,
        });
        return json(payload);
      } catch (err) {
        // The draft for this attempt is orphaned if the upgrade can't proceed
        // (skip-guard rejection, snapshot failure, …) — delete it so it doesn't linger.
        await services.drafts.deleteDraft(draft.draftId).catch(() => {});
        throw err;
      }
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Grant lifecycle on a running deployment (spec 012, US3, FR-034). Both are
  // `manage:grants` (administrators only) via the auth middleware.
  const deploymentGrantsMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/grants$/);
  if (deploymentGrantsMatch && req.method === 'POST') {
    try {
      const body = (await req.json().catch(() => ({}))) as AddDeploymentGrantsRequest;
      const payload: DeploymentGrantChangeResponse = await getServices().deployments.addGrants(
        deploymentGrantsMatch[1],
        {
          grants: stringList(body.grants, 'grants'),
          elevatedConsents: stringList(body.elevatedConsents, 'elevatedConsents'),
          mcpConsents: stringList(body.mcpConsents, 'mcpConsents'),
        },
        grantActor(req),
      );
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }
  const deploymentGrantMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/grants\/([^/]+)$/);
  if (deploymentGrantMatch && req.method === 'DELETE') {
    try {
      const payload: DeploymentGrantChangeResponse = await getServices().deployments.revokeGrant(
        deploymentGrantMatch[1],
        decodePathSegment(deploymentGrantMatch[2], 'grant id'),
        grantActor(req),
      );
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // MCP aggregation control plane (spec 002, slice 05; contracts/mcp-control-api.md). The capability
  // each route needs is a `getRequiredCapability` row; a Hola MCP token or an MCP-provider token never
  // gets this far (no auth provider accepts either).
  if (pathname.startsWith('/api/mcp/')) {
    const { mcpRuntime, mcp, deployments } = getServices();
    const answer = await handleMcpControlRoute({
      req,
      url,
      services: { mcpRuntime, mcp, deployments },
      env: process.env,
      actor: grantActor(req),
      json,
      fail: (err) => errorResponse(req, err),
    });
    if (answer) return answer;
  }

  const deploymentHistoryMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/history$/);
  if (deploymentHistoryMatch && req.method === 'GET') {
    const deploymentId = deploymentHistoryMatch[1];
    const page = Number(searchParams.get('page')) || 1;
    const limit = Number(searchParams.get('limit')) || 10;

    try {
      const services = getServices();
      const payload = await services.deployments.getDeploymentHistory(deploymentId, { page, limit });
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Active release's full config (typed appEnv rows + system overrides) for the
  // DeploymentDetail Configuration tab.
  const deploymentConfigMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/config$/);
  if (deploymentConfigMatch && req.method === 'GET') {
    const deploymentId = deploymentConfigMatch[1];
    try {
      const services = getServices();
      const payload: GetDeploymentConfigResponse = await services.deployments.getConfig(deploymentId);
      // F03: secret values are withheld unless the caller holds `read:secrets`.
      // The rows themselves (key, label, type, `isSecret`) are not secret and
      // stay, so the Configuration tab still renders for a read-only user.
      if (!canReadSecrets(req)) payload.appEnv = redactSecretEnvValues(payload.appEnv);
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Logs snapshot (deployment): the app's real recent container output across
  // every compose service. Live logs stream from `/logs/stream` below. On any
  // docker error the service returns an empty snapshot — never fabricated data.
  const deploymentLogsMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/logs$/);
  if (deploymentLogsMatch && req.method === 'GET') {
    const deploymentId = deploymentLogsMatch[1];
    const url = new URL(req.url);
    const tailParam = parseInt(url.searchParams.get('tail') ?? '', 10);
    const tail = Number.isFinite(tailParam) && tailParam > 0 ? tailParam : undefined;
    try {
      const services = getServices();
      const payload = await services.deployments.getDeploymentLogs(deploymentId, { tail });
      const redact = await logRedactor(req, deploymentId);
      return json({ ...payload, items: payload.items.map((e) => ({ ...e, message: redact(e.message) })) });
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Logs SSE Stream (deployment) - new endpoint for real-time logs
  const deploymentLogsStreamMatch = pathname.match(/^\/api\/deployments\/([^/]+)\/logs\/stream$/);
  if (deploymentLogsStreamMatch && req.method === 'GET') {
    const deploymentId = deploymentLogsStreamMatch[1];
    const services = getServices();
    const { redact, start: startRedaction, stop: stopRedaction } = await streamLogRedactor(req, deploymentId);
    const stream = createSSEStream({
      logger,
      onSubscribe(controller) {
        controller.heartbeat();
        startRedaction();
        // Two sources, merged: (1) Hola lifecycle/Compose events (deploy,
        // provision) from the logging bus, and (2) the app's real container
        // stdout via `docker compose logs -f`, so the tab shows what the app
        // is actually doing.
        const sub = services.logging.onLog({ kind: 'deployment', id: deploymentId }, (entry) => {
          controller.send({
            type: 'log',
            data: {
              timestamp: entry.timestamp,
              service: entry.service,
              level: entry.level,
              message: redact(entry.message),
            },
          });
        });

        // The container stream starts async; guard against the client
        // disconnecting before the stop handle resolves (else it would leak the
        // `docker compose logs -f` child).
        let closed = false;
        let containerStop = () => {};
        services.deployments
          .streamDeploymentLogs(deploymentId, (entry) => {
            if (closed) return;
            controller.send({
              type: 'log',
              data: {
                timestamp: entry.timestamp,
                service: entry.service,
                level: entry.level,
                message: redact(entry.message),
              },
            });
          })
          .then((handle) => {
            if (closed) handle.stop();
            else containerStop = handle.stop;
          })
          .catch((error) => {
            logger.warn('Failed to start container log stream', { deploymentId, error: String(error) });
          });

        return () => {
          closed = true;
          sub.unsubscribe();
          containerStop();
          stopRedaction();
        };
      },
    });
    return new Response(stream, { headers: createSSEHeaders() });
  }

  // Jobs + logs SSE
  // Clear finished jobs (completed/failed/cancelled). Optional ?deploymentId= and
  // ?status= narrow the scope; running/queued jobs are never removed.
  if (pathname === API.jobs.base && req.method === 'DELETE') {
    const url = new URL(req.url);
    const deploymentId = url.searchParams.get('deploymentId') ?? undefined;
    const statusParam = url.searchParams.get('status');
    const status = statusParam && statusParam !== 'all' ? (statusParam as JobStatus) : undefined;
    try {
      const cleared = await getServices().jobs.clearJobs({ deploymentId, status });
      const payload: DeleteJobsResponse = { cleared };
      return json(payload);
    } catch (error) {
      logger.error('Failed to clear jobs', error as Error);
      return errorResponse(req, error);
    }
  }

  // List jobs
  if (pathname === API.jobs.base && req.method === 'GET') {
    const url = new URL(req.url);
    const deploymentId = url.searchParams.get('deploymentId');
    const statusParam = url.searchParams.get('status');
    const page = parseInt(url.searchParams.get('page') ?? '1', 10);
    const limit = parseInt(url.searchParams.get('limit') ?? '20', 10);

    let jobs: Job[];
    try {
      const services = getServices();
      const status = statusParam && statusParam !== 'all' ? (statusParam as JobStatus) : undefined;
      jobs = await services.jobs.listJobs({ deploymentId: deploymentId ?? undefined, status });
      // Join each job to its owning deployment's name/app so the UI can label a
      // job by what it acts on (not just "Starting"). One in-memory list + a map
      // lookup; fail-safe — a join error leaves jobs unenriched.
      try {
        const deps = await services.deployments.listDeployments({ page: 1, limit: 1000 });
        const byId = new Map(deps.items.map((d) => [d.id, d]));
        jobs = jobs.map((j) => {
          const d = j.deploymentId ? byId.get(j.deploymentId) : undefined;
          return d ? { ...j, deploymentName: d.name, app: d.app } : j;
        });
      } catch (joinErr) {
        logger.warn('Failed to enrich jobs with deployment names', { error: String(joinErr) });
      }
    } catch (error) {
      logger.error('Failed to list jobs', error as Error);
      jobs = [];
    }

    // Apply pagination
    const total = jobs.length;
    const startIndex = (page - 1) * limit;
    const paginatedJobs = jobs.slice(startIndex, startIndex + limit);

    const redactions = new Map<string, (m: string) => string>();
    const payload: GetJobsResponse = {
      items: await Promise.all(paginatedJobs.map((j) => jobForReader(req, j, redactions))),
      page,
      limit,
      total,
    };
    return json(payload);
  }

  // Get job by ID
  const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
  if (jobMatch && req.method === 'GET') {
    const jobId = jobMatch[1];
    try {
      const payload = await getServices().jobs.getJob(jobId);
      if (!payload) {
        return notFound();
      }
      return json(await jobForReader(req, payload));
    } catch (error) {
      return errorResponse(req, error);
    }
  }

  // Snapshot of prior job logs from the logging service's in-memory ring buffer,
  // so a finished/failed job still shows why it ended (the live `/logs/stream`
  // below has nothing to replay once the job is over).
  const jobLogsMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/logs$/);
  if (jobLogsMatch && req.method === 'GET') {
    const jobId = jobLogsMatch[1];
    const redact = await logRedactor(req, await jobDeploymentId(jobId));
    const items = getServices()
      .logging.recentLogs({ kind: 'job', id: jobId })
      .map((entry) => ({
        timestamp: entry.timestamp,
        service: entry.service,
        level: entry.level,
        message: redact(entry.message),
      }));
    return json({ items });
  }

  // Job Logs SSE Stream - new endpoint for real-time job logs and updates
  const jobLogsStreamMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/logs\/stream$/);
  if (jobLogsStreamMatch && req.method === 'GET') {
    const jobId = jobLogsStreamMatch[1];
    try {
      const services = getServices();
      const {
        redact,
        start: startRedaction,
        stop: stopRedaction,
      } = await streamLogRedactor(req, await jobDeploymentId(jobId));
      const stream = createSSEStream({
        logger,
        onSubscribe(controller) {
          controller.heartbeat();
          startRedaction();
          // Replay buffered history first so a tab opened mid/post-run sees the
          // prior lines (incl. the failure) before live lines start flowing.
          for (const entry of services.logging.recentLogs({ kind: 'job', id: jobId })) {
            controller.send({
              type: 'log',
              data: {
                timestamp: entry.timestamp,
                service: entry.service,
                level: entry.level,
                message: redact(entry.message),
              },
            });
          }
          const sub = services.logging.onLog({ kind: 'job', id: jobId }, (entry) => {
            controller.send({
              type: 'log',
              data: {
                timestamp: entry.timestamp,
                service: entry.service,
                level: entry.level,
                message: redact(entry.message),
              },
            });
          });

          const upd = services.jobs.onJobUpdate(jobId, (update) => {
            controller.send({
              type: 'job_update',
              data: {
                jobId,
                status: update.status,
                progress: update.progress,
                finishedAt: update.finishedAt,
              },
            });
          });

          return () => {
            sub.unsubscribe();
            upd.unsubscribe();
            stopRedaction();
          };
        },
      });
      return new Response(stream, { headers: createSSEHeaders() });
    } catch (error) {
      // Surface the real failure rather than fabricating a fake job log stream.
      return errorResponse(req, error);
    }
  }

  // Contract rollup (ADR 0004 Phase 4): who fills which role, across every
  // install. The read side of the contracts surface — this is what lets the
  // dashboard answer "is a backup provider installed, and which apps does it
  // cover?" without an operator reading manifests by hand.
  if (pathname === API.contracts.base && req.method === 'GET') {
    try {
      return json(await getServices().deployments.getContracts());
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Capability contract broker (ADR 0004 §6, closing #298). A backup provider
  // (backrest) announces the start and end of its run; the server runs every
  // accepting app's backup participations (spec 004: one or more per app, in
  // declaration order, fail-closed) in that app's own containers and reports
  // per participation. The provider never touches another app — it asks, and
  // the orchestrator acts.
  //
  // Authenticated with the provider's contract-scoped token (`contract:backup`),
  // minted for its deployment at install and revoked when it's uninstalled. The
  // middleware maps these paths to that capability explicitly; without the rule
  // they'd fall through to the `write:deployments` default, which no contract
  // token has — and which would be far too much to hand a catalog container.
  if (pathname === API.contracts.backupPrepare && req.method === 'POST') {
    try {
      const payload = await getServices().deployments.prepareContractBackup(contractCallerDeploymentId(req));
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  if (pathname === API.contracts.backupFinalize && req.method === 'POST') {
    try {
      const payload = await getServices().deployments.finalizeContractBackup(contractCallerDeploymentId(req));
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Prepare-job status. A thin projection of the job record so the provider's
  // hook script has one thing to poll: `queued|running` → keep waiting,
  // `completed` → capture, anything else → abort (fail closed).
  //
  // It answers about a job rather than about contract state, so there is
  // nothing here to scope to the caller — but it is still a broker route, and a
  // caller that is not the backup provider has no business polling it (#501).
  const contractStatusMatch = pathname.match(/^\/api\/contracts\/backup\/status\/([^/]+)$/);
  if (contractStatusMatch && req.method === 'GET') {
    try {
      await getServices().deployments.assertContractProvider(contractCallerDeploymentId(req), BACKUP_CONTRACT_REF);
      const job = await getServices().jobs.getJob(contractStatusMatch[1]!);
      if (!job) return notFound();
      return json({ jobId: job.id, status: job.status });
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // restore@1 provider half (spec 008, contracts/api.md). Four routes, all
  // reached by the provider's own `contract:restore` token — the server never
  // calls into the provider (R15, FR-021, SC-005).
  if (pathname === API.contracts.restoreIndex && req.method === 'POST') {
    try {
      const body = (await req.json().catch(() => ({}))) as Partial<PublishRestoreIndexRequest>;
      const entries = Array.isArray(body.entries) ? body.entries : undefined;
      if (!entries || entries.length > MAX_RESTORE_INDEX_ENTRIES || !entries.every(isWellFormedRestoreIndexEntry)) {
        const err = new ValidationError('Malformed restore index entry.');
        err.code = 'RESTORE_INDEX_INVALID';
        throw err;
      }
      const payload = await getServices().deployments.publishRestoreIndex(contractCallerDeploymentId(req), entries);
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  if (pathname === API.contracts.restoreRequests && req.method === 'GET') {
    try {
      const payload = await getServices().deployments.pollRestoreRequests(contractCallerDeploymentId(req));
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  const restoreClaimMatch = pathname.match(/^\/api\/contracts\/restore\/requests\/([^/]+)\/claim$/);
  if (restoreClaimMatch && req.method === 'POST') {
    try {
      const payload = await getServices().deployments.claimRestoreRequest(
        contractCallerDeploymentId(req),
        decodePathSegment(restoreClaimMatch[1]!, 'restore request id'),
      );
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  const restoreCompleteMatch = pathname.match(/^\/api\/contracts\/restore\/requests\/([^/]+)\/complete$/);
  if (restoreCompleteMatch && req.method === 'POST') {
    try {
      const body = (await req.json().catch(() => ({}))) as Partial<CompleteRestoreRequestRequest>;
      if (body.outcome !== 'completed' && body.outcome !== 'failed') {
        throw new ValidationError("'outcome' must be 'completed' or 'failed'.");
      }
      const payload = await getServices().deployments.completeRestoreRequest(
        contractCallerDeploymentId(req),
        decodePathSegment(restoreCompleteMatch[1]!, 'restore request id'),
        body.outcome,
        // Persisted into the broker store and surfaced in the job's error;
        // truncated so a provider cannot grow platform state through it.
        typeof body.reason === 'string' ? body.reason.slice(0, MAX_RESTORE_INDEX_STRING) : undefined,
      );
      return json(payload);
    } catch (err) {
      return errorResponse(req, err);
    }
  }

  // Backups — READS ONLY, and both of them are honest about having nothing.
  // There is no platform backup engine: per-app backup is performed by a
  // provider app (`backrest`) through `backup@1`, which is provider-initiated
  // by design (ADR 0004 — the server never calls an app), so the list is
  // genuinely empty rather than seeded with samples, and an id can never
  // resolve to a real backup.
  //
  // The MUTATIONS are gone (F12). `POST /api/backups` used to answer 200 with a
  // minted `jobId`/`backupId` and `DELETE /api/backups/:id` with `{ ok: true }`,
  // neither having called a service — no job, no archive, no deletion. The
  // `jobId` was the worst of it: `GET /api/jobs/<it>` 404s forever, so polling
  // automation waited on a backup that was never started. There is nothing for
  // them to route to — commanding a provider to capture would invert the
  // contract's direction — so they were deleted rather than stubbed with a 501,
  // exactly as spec 008 deleted this block's equally fictitious third sibling,
  // the backup-restore stub (#504, #484). Surfacing the provider's own
  // snapshots here is #160; whatever verbs that earns will be real ones.
  if (pathname === API.backups.base && req.method === 'GET') {
    const payload: GetBackupsResponse = { items: [], page: 1, limit: 10, total: 0 };
    return json(payload);
  }

  const backupByIdMatch = pathname.match(/^\/api\/backups\/([^/]+)$/);
  if (backupByIdMatch && req.method === 'GET') {
    // No backup store: an id can never resolve to a real backup.
    return notFound();
  }

  // Notifications. No notification store exists yet, so the feed is empty rather
  // than seeded with sample alerts.
  if (pathname === API.notifications.base && req.method === 'GET') {
    const payload: GetNotificationsResponse = {
      items: [],
      page: 1,
      limit: 10,
      total: 0,
      unreadCount: 0,
    };
    return json(payload);
  }

  const notificationByIdMatch = pathname.match(/^\/api\/notifications\/([^/]+)$/);
  if (notificationByIdMatch && req.method === 'PATCH') {
    (await req.json().catch(() => ({}))) as Partial<PatchNotificationRequest>;
    const payload: PatchNotificationResponse = { id: notificationByIdMatch[1], read: true };
    return json(payload);
  }

  if (pathname === API.notifications.actions && req.method === 'POST') {
    (await req.json().catch(() => ({}))) as Partial<PostNotificationsActionRequest>;
    const payload: PostNotificationsActionResponse = { ok: true };
    return json(payload);
  }

  // Settings - Phase 2: Using smart config service (database-backed when enabled)
  if (pathname === API.settings.base && req.method === 'GET') {
    try {
      const services = getServices();
      const systemSettings = await services.config.getSystemSettings();

      // F03: host-wide `systemEnv` carries secrets too (SMTP_PASSWORD and
      // whatever else the operator put there), and this is an unmatched GET.
      // Same policy as the deployment-config and draft reads; the PATCH echo
      // below gets it as well, and `updateSystemSettings` restores a withheld
      // value from the stored row so a replayed form cannot blank it.
      const payload: GetSettingsResponse = {
        systemEnv: canReadSecrets(req)
          ? systemSettings.systemEnv
          : redactSecretEnvValues(systemSettings.systemEnv ?? []),
        docker: systemSettings.docker,
        tls: systemSettings.tls,
        notifications: redactNotifications(systemSettings.notifications),
        channels: systemSettings.channels,
      };
      return json(payload);
    } catch (error) {
      logger.error('Failed to get system settings', error as Error);
      // Fallback to empty settings (no placeholder system variables).
      const payload: GetSettingsResponse = {
        systemEnv: [],
        docker: { host: '/var/run/docker.sock' },
        tls: { email: '' },
        notifications: { smtpHost: '', smtpUser: '', smtpPassword: '' },
        channels: { showPrerelease: false },
      };
      return json(payload);
    }
  }

  if (pathname === API.settings.base && req.method === 'PATCH') {
    try {
      const body = (await req.json().catch(() => ({}))) as Partial<PatchSettingsRequest>;
      const services = getServices();

      // Update system settings
      const updatedSettings = await services.config.updateSystemSettings(body);

      const payload: PatchSettingsResponse = {
        systemEnv: canReadSecrets(req)
          ? updatedSettings.systemEnv
          : redactSecretEnvValues(updatedSettings.systemEnv ?? []),
        docker: updatedSettings.docker,
        tls: updatedSettings.tls,
        notifications: redactNotifications(updatedSettings.notifications),
        channels: updatedSettings.channels,
      };
      return json(payload);
    } catch (error) {
      logger.error('Failed to update system settings', error as Error);
      // Route through the shared mapper so a typed ValidationError keeps its
      // user-facing message + 400, but an unexpected error returns a generic 500
      // instead of leaking internal details (paths, driver errors).
      return errorResponse(req, error);
    }
  }

  if (pathname === API.settings.backup && req.method === 'GET') {
    try {
      const services = getServices();
      const backupSettings = await services.config.getBackupSettings();

      const payload: GetBackupSettingsResponse = {
        scheduleEnabled: backupSettings.scheduleEnabled,
        scheduleTime: backupSettings.scheduleTime,
        retentionDays: backupSettings.retentionDays,
      };
      return json(payload);
    } catch (error) {
      logger.error('Failed to get backup settings', error as Error);
      // Fallback to default settings
      const payload: GetBackupSettingsResponse = {
        scheduleEnabled: true,
        scheduleTime: '02:00',
        retentionDays: 7,
      };
      return json(payload);
    }
  }

  if (pathname === API.settings.backup && req.method === 'PATCH') {
    try {
      const body = (await req.json().catch(() => ({}))) as Partial<PatchBackupSettingsRequest>;
      const services = getServices();

      // Update backup settings
      const updatedSettings = await services.config.updateBackupSettings(body);

      const payload: PatchBackupSettingsResponse = {
        scheduleEnabled: updatedSettings.scheduleEnabled,
        scheduleTime: updatedSettings.scheduleTime,
        retentionDays: updatedSettings.retentionDays,
      };
      return json(payload);
    } catch (error) {
      logger.error('Failed to update backup settings', error as Error);
      // Sanitize via the shared mapper (see system-settings handler above).
      return errorResponse(req, error);
    }
  }

  // System status
  if (pathname === API.system.status && req.method === 'GET') {
    try {
      const services = getServices();
      const payload: GetSystemStatusResponse = await services.systemMonitoring.getSystemStatus();
      return json(payload);
    } catch (error) {
      return errorResponse(req, error);
    }
  }

  // Measured diagnostics (spec 016; admin-only via middleware/auth.ts). A failing
  // probe is a fail/unknown check in the report, never an HTTP error.
  if (pathname === API.system.diagnostics && req.method === 'GET') {
    try {
      const payload: GetDiagnosticsResponse = await getServices().diagnostics.run();
      return json(payload);
    } catch (error) {
      return errorResponse(req, error);
    }
  }

  // Update-availability check (cached GitHub release lookup; shared by web + CLI)
  if (pathname === API.system.updateCheck && req.method === 'GET') {
    try {
      const services = getServices();
      const payload: GetUpdateCheckResponse = await services.updateCheck.check();
      return json(payload);
    } catch (error) {
      return errorResponse(req, error);
    }
  }

  // System Status SSE Stream - Phase 4: Real-time system updates with monitoring service
  // Global event stream (#291): one authenticated SSE connection per dashboard
  // that multiplexes job_update + deployment_update events from the in-process
  // event bus, so list views (Deployments, JobTracker) stay live without polling.
  // Authenticated by authMiddleware like every other route. Logs keep their own
  // per-entity streams (they're high-volume and id-scoped); this carries state
  // transitions only.
  if (pathname === '/api/events' && req.method === 'GET') {
    const services = getServices();
    const stream = createSSEStream({
      logger,
      onSubscribe(controller) {
        controller.heartbeat();
        const sub = services.eventBus.subscribe((event) => controller.send(event));
        return () => {
          sub.unsubscribe();
        };
      },
    });
    return new Response(stream, { headers: createSSEHeaders() });
  }

  if (pathname === '/api/system/status/stream' && req.method === 'GET') {
    const stream = createSSEStream({
      logger,
      heartbeatIntervalMs: 5000,
      onSubscribe(controller) {
        controller.heartbeat();
        try {
          const services = getServices();
          const monitoring = services.systemMonitoring.startMonitoring((systemStatus: GetSystemStatusResponse) => {
            controller.send({
              type: 'system_update',
              data: systemStatus,
            });
          }, 5000);

          return () => {
            monitoring.stop();
          };
        } catch (error) {
          logger.error('Failed to start real system monitoring, falling back to mock SSE', error as Error);
          let i = 0;
          const interval = setInterval(() => {
            i += 1;
            if (i % 2 === 0) {
              controller.send({
                type: 'system_update',
                data: {
                  docker: {
                    ok: true,
                    version: '24.0.5',
                  },
                  disk: {
                    freeBytes: Math.max(0, 50_000_000_000 - i * 1_000_000),
                    totalBytes: 100_000_000_000,
                  },
                  version: {
                    hola: '1.0.0',
                    compose: '2.20.0',
                  },
                  oras: {
                    ok: true,
                    version: '1.1.0',
                  },
                  authentik: {
                    ok: i % 5 !== 0,
                  },
                },
              });
            }
          }, 5000);

          return () => {
            clearInterval(interval);
          };
        }
      },
    });
    return new Response(stream, { headers: createSSEHeaders() });
  }

  // ===== API DOCUMENTATION ROUTES =====

  // OpenAPI JSON specification
  if (pathname === '/api/openapi.json' && req.method === 'GET') {
    const { generateOpenAPISpec } = await import('@hola/shared/docs');
    const spec = generateOpenAPISpec();
    return json(spec);
  }

  // Swagger UI
  if (pathname === '/docs' && req.method === 'GET') {
    const { generateSwaggerUI } = await import('@hola/shared/docs');
    const html = generateSwaggerUI('/api/openapi.json');
    return new Response(html, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }

  // ReDoc UI
  if (pathname === '/redoc' && req.method === 'GET') {
    const { generateReDocUI } = await import('@hola/shared/docs');
    const html = generateReDocUI('/api/openapi.json');
    return new Response(html, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }

  // API Examples
  if (pathname === '/docs/examples' && req.method === 'GET') {
    const { generateExamplesHTML } = await import('@hola/shared/docs');
    const html = generateExamplesHTML();
    return new Response(html, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }

  // API Changelog
  if (pathname === '/docs/changelog' && req.method === 'GET') {
    const { generateChangelogHTML } = await import('@hola/shared/docs');
    const html = generateChangelogHTML();
    return new Response(html, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }

  // API Changelog (raw markdown)
  if (pathname === '/docs/changelog.md' && req.method === 'GET') {
    // Simple changelog markdown response
    const markdown = `# API Changelog\n\n## Version 1.0.0\n\n- Initial release with core deployment functionality\n- Health monitoring and status endpoints\n- Job management and logging\n- Backup and restore operations\n- System configuration management\n`;
    return new Response(markdown, {
      headers: { 'content-type': 'text/markdown; charset=utf-8' },
    });
  }

  // Type definitions
  if (pathname === '/docs/types' && req.method === 'GET') {
    const html = `<!DOCTYPE html>\n<html>\n<head><title>API Types</title></head>\n<body>\n<h1>API Type Definitions</h1>\n<p>For complete type definitions, see the TypeScript definitions in the @hola/shared package.</p>\n</body>\n</html>`;
    return new Response(html, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }

  // Migration guide
  if (pathname === '/docs/migration' && req.method === 'GET') {
    const fromVersion = searchParams.get('from');
    const toVersion = searchParams.get('to');
    const html = `<!DOCTYPE html>\n<html>\n<head><title>Migration Guide</title></head>\n<body>\n<h1>API Migration Guide</h1>\n<p>Migrating from ${fromVersion || 'unknown'} to ${toVersion || 'latest'}</p>\n<p>This API is stable and backward compatible.</p>\n</body>\n</html>`;
    return new Response(html, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }

  // Documentation home page with navigation
  if (pathname === '/docs/home' && req.method === 'GET') {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Hola API Documentation</title>
  <style>
    body { 
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; 
      line-height: 1.6; 
      max-width: 800px; 
      margin: 0 auto; 
      padding: 2rem; 
      color: #333; 
    }
    h1 { color: #2563eb; border-bottom: 2px solid #e5e7eb; padding-bottom: 0.5rem; }
    h2 { color: #1f2937; margin-top: 2rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 1rem; margin: 1rem 0; }
    .card { 
      border: 1px solid #e5e7eb; 
      border-radius: 8px; 
      padding: 1rem; 
      text-decoration: none; 
      color: inherit; 
      transition: box-shadow 0.2s; 
    }
    .card:hover { box-shadow: 0 4px 12px rgba(0,0,0,0.1); }
    .card h3 { margin: 0 0 0.5rem 0; color: #2563eb; }
    code { background: #f3f4f6; padding: 0.2rem 0.4rem; border-radius: 4px; font-size: 0.9em; }
    pre { background: #f3f4f6; padding: 1rem; border-radius: 4px; overflow-x: auto; }
  </style>
</head>
<body>
  <h1>🚀 Hola API Documentation</h1>
  <p>Welcome to the Hola deployment platform API. Explore the documentation below to get started.</p>

  <div class="grid">
    <a href="/docs" class="card">
      <h3>📋 Interactive API Explorer</h3>
      <p>Swagger UI with live API testing, request/response examples, and schema validation.</p>
    </a>
    
    <a href="/redoc" class="card">
      <h3>📖 API Reference</h3>
      <p>Clean, readable documentation with detailed endpoint descriptions and examples.</p>
    </a>
    
    <a href="/docs/examples" class="card">
      <h3>💻 Code Examples</h3>
      <p>Ready-to-use code samples in multiple programming languages and frameworks.</p>
    </a>
    
    <a href="/docs/types" class="card">
      <h3>🏗️ Type Definitions</h3>
      <p>Complete TypeScript type definitions for all API request and response models.</p>
    </a>
    
    <a href="/docs/migration" class="card">
      <h3>🔄 Migration Guide</h3>
      <p>Step-by-step instructions for upgrading between API versions and handling breaking changes.</p>
    </a>
    
    <a href="/docs/changelog" class="card">
      <h3>📝 Changelog</h3>
      <p>Track all API changes, breaking changes, and migration requirements across versions.</p>
    </a>
  </div>
  
  <h2>🔗 Quick Links</h2>
  <ul>
    <li><strong>OpenAPI Spec:</strong> <a href="/api/openapi.json">/api/openapi.json</a></li>
    <li><strong>Health Check:</strong> <a href="/api/health">/api/health</a></li>
    <li><strong>API Base:</strong> <code>${API.base}</code></li>
  </ul>
  
  <h2>🔑 Authentication</h2>
  <p>All API endpoints require authentication via the <code>X-API-Key</code> header:</p>
  <pre style="background: #f3f4f6; padding: 1rem; border-radius: 4px; overflow-x: auto;">curl -H "X-API-Key: your-api-key" http://localhost:3001/api/health</pre>
  
  <h2>📚 Getting Started</h2>
  <ol>
    <li>Explore the <a href="/docs">interactive API documentation</a></li>
    <li>Check out <a href="/docs/examples">code examples</a> for your language</li>
    <li>Review the <a href="/docs/types">type definitions</a> for proper integration</li>
    <li>Read the <a href="/docs/changelog">changelog</a> for version updates</li>
  </ol>
</body>
</html>`;

    return new Response(html, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }

  return notFound();
}

export async function handleRequest(req: Request): Promise<Response> {
  const pre = handlePreflight(req);
  if (pre) return withCors(pre);

  const url = new URL(req.url);

  const response = await requestMiddleware(req, async () => {
    // Refuse a declared body over the route's limit before anything reads it (#889).
    const oversized = refuseOversizedBody(req, url.pathname);
    if (oversized) return oversized;
    return originGuardMiddleware(req, async () => {
      return authMiddleware(req, async () => {
        return route(url, req);
      });
    });
  });

  return withCors(response);
}

export async function createInProcessApp(
  options: InProcessAppOptions = {},
): Promise<{ fetch: typeof handleRequest; close: () => Promise<void> }> {
  const { enableBackgroundTasks = false, resetServicesOnClose = true } = options;

  if (shouldAutoStart) {
    // In auto-start mode we don't control lifecycle here
    return {
      fetch: handleRequest,
      close: async () => {},
    };
  }
  if (enableBackgroundTasks) {
    await startBackgroundTasks();
  }

  return {
    fetch: handleRequest,
    close: async () => {
      stopBackgroundTasks();
      if (resetServicesOnClose) {
        resetServices();
      }
    },
  };
}

/**
 * Self-provision the dashboard's own OIDC client (best-effort, background).
 *
 * Only runs in production with auth on and HOLA_AUTH_MODE=authentik. Skips when
 * the operator supplied explicit HOLA_OIDC_* env (external IdP). Authentik may
 * still be migrating at first boot, so this retries with backoff and never blocks
 * serving — until it succeeds, /api/auth/config reports the admin-key fallback.
 */
/**
 * MCP access (spec 002 slice 04): when MCP is enabled, boot the runtime (restore detection, first
 * projection) and, under HOLA_AUTH_MODE=authentik, provision the MCP OAuth resource in the
 * background. Best-effort and never fatal: an access service that cannot start reports
 * `unavailable` and the adapter fails closed; OAuth stays 503 until provisioning succeeds
 * (the access service's own maintenance tick retries it).
 */
async function initializeMcpAccess(): Promise<void> {
  if (!resolveMcpProvider(process.env.HOLA_MCP_ENABLED).enabled) return;
  const { mcpRuntime, deployments, provisioner } = getServices();
  try {
    mcpRuntime.bindDeployments(deployments);
    await mcpRuntime.start();
  } catch (error) {
    logger.error(
      'MCP runtime failed to start; MCP access stays unavailable',
      error instanceof Error ? error : new Error(String(error)),
    );
    return;
  }
  if (authConfig.mode !== 'authentik') return;
  mcpRuntime.access.attachProvisioner(provisioner);
  await mcpRuntime.access.ensureOAuth();
}

async function initializePlatformAuth(): Promise<void> {
  if (!featureFlags.useAuth || authConfig.mode !== 'authentik') return;
  if (process.env.HOLA_OIDC_ISSUER && process.env.HOLA_OIDC_CLIENT_ID) {
    logger.info('Dashboard OIDC configured via env; skipping self-provision');
    return;
  }
  const host = process.env.HOLA_DOMAIN?.trim();
  if (!host) {
    logger.warn('HOLA_DOMAIN unset; cannot self-provision the dashboard OIDC client');
    return;
  }

  const { provisioner } = getServices();
  // Authentik's first boot (image pull + DB migrations + worker bootstrap) can take
  // several minutes, so keep retrying with capped backoff rather than giving up
  // after ~2 minutes. Never blocks serving — runs as a background task.
  const delaysMs = [0, 5_000, 15_000, 30_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000];
  for (let i = 0; i < delaysMs.length; i++) {
    if (delaysMs[i]) await new Promise((r) => setTimeout(r, delaysMs[i]));
    try {
      const result = await provisioner.provisionPlatformOidc({
        host,
        redirectPath: '/auth/callback',
        scopes: resolveOidcConfig().scopes,
      });
      setProvisionedOidc(result);
      logger.info('Dashboard OIDC client ready', { issuer: result.issuer, clientId: result.clientId });
      // Ensure the admin group exists + contains the superusers, so the dashboard
      // admin gate (HOLA_OIDC_ADMIN_GROUP, default hola-admins) and catalog apps
      // that map to it have members. Best-effort; never blocks readiness.
      const adminGroup = resolveOidcConfig().adminGroup;
      if (adminGroup) {
        await provisioner.ensureAdminGroup(adminGroup);
        // Optionally provision a named admin (HOLA_ADMIN_EMAIL) and surface its
        // one-time password-setup link so the operator signs in as themselves.
        const admin = await provisioner.ensureBootstrapAdmin(adminGroup);
        // The named admin as Authentik actually has it — admin-key installs are
        // attributed to this identity (`${HOLA_USER_USERNAME}`).
        setNamedAdminIdentity(admin.identity);
        if (admin.recoveryLink) {
          logger.info(`=== Hola admin setup: open this one-time link to set your password ===\n${admin.recoveryLink}`);
        }
      }
      // Ensure the shared LDAP directory and hand its outpost token to the host.
      // Separately guarded: LDAP is one component of the stack, and a backend that
      // can't serve it must not fail (or retry) the dashboard OIDC provisioning
      // that just succeeded. install.sh picks the token up on this or a later run.
      try {
        const ldap = await provisioner.ensureLdapOutpost();
        persistLdapOutpostToken(ldap.token);
        logger.info('LDAP outpost ready', { baseDn: ldap.baseDn, path: ldapOutpostTokenPath() });
      } catch (error) {
        // Include Authentik's response body, not just "failed: 400". The status
        // alone says nothing about WHICH field it rejected, and this runs
        // unattended during startup — without the body a provisioning failure is
        // invisible until someone notices LDAP never came up.
        logger.warn('Could not provision the LDAP outpost; retrying on the next start', {
          error: error instanceof Error ? error.message : String(error),
          detail: (error as { details?: { body?: string } })?.details?.body,
        });
      }
      return;
    } catch (error) {
      logger.warn('Dashboard OIDC provisioning attempt failed; will retry', {
        attempt: i + 1,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  logger.error('Gave up self-provisioning the dashboard OIDC client; using admin-key login until configured');
}

// Phase 0: Start background tasks
async function startBackgroundTasks() {
  logger.info('Starting background tasks');
  // No demo data generators: jobs, notifications, and system status are all
  // served from real services on demand.
}

function stopBackgroundTasks() {
  logger.info('Stopping background tasks');
  backgroundTimers.forEach((stop) => stop());
  backgroundTimers.length = 0;
}

/** Everything a signal-driven shutdown stops before the process exits. */
function shutdown() {
  stopBackgroundTasks();
  stopMetrics();
  resetServices();
  process.exit(0);
}

// Phase 0: Handle graceful shutdown
process.on('SIGINT', () => {
  logger.info('Received SIGINT, shutting down gracefully');
  shutdown();
});

process.on('SIGTERM', () => {
  logger.info('Received SIGTERM, shutting down gracefully');
  shutdown();
});

// Phase 0 auto-start
if (shouldAutoStart) {
  await initializeDevelopmentEnvironment();
  await startBackgroundTasks();

  // Self-provision the dashboard OIDC client in the background (best-effort).
  void initializePlatformAuth();
  void initializeMcpAccess();

  // Rehydrate deployments eagerly: loading them is what rebuilds the Traefik
  // dynamic config from the persisted routes, so without this an upgrade's
  // routing changes (e.g. #565's identity-header strip) are not live until the
  // first API call. Background, so it never delays serving; the load is shared,
  // so a failure here is exactly the one the first request would have surfaced.
  void getServices()
    .deployments.warmUp()
    .catch((error) => {
      logger.warn('Eager deployment rehydrate failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });

  const server = Bun.serve({
    port: PORT,
    // The TCP peer is the one client address nobody can forge; record it before
    // anything reads X-Forwarded-For (hola#666, services/auth/client-address.ts).
    fetch: (req, srv) => {
      recordPeerAddress(req, srv.requestIP(req)?.address);
      return handleRequest(req);
    },
    development: true,
    // The server-wide body cap (#889); per-route limits are in middleware/body-limit.ts.
    maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
    // Bun's default idleTimeout is 10s — it closes any connection that sends no
    // bytes for that long. Our SSE log streams keep themselves alive with a
    // heartbeat every 15s (createSSEStream), so with the default Bun would close
    // each stream at ~10s, BEFORE the first heartbeat lands: the client then sees
    // the body end ("Stream closed"), shows a connection error, reconnects, and
    // the indicator flaps Live↔Error on a ~10s loop during a deploy. Set the idle
    // timeout to Bun's max (255s); the 15s heartbeat resets it long before then, so
    // a live stream survives indefinitely while a genuinely stuck socket still times out.
    idleTimeout: 255,
  });

  console.log(`✅ Hola Server listening on port ${server.port}`);
  logger.info('Server started', { port: server.port, development: true });
}

export type InProcessAppOptions = {
  enableBackgroundTasks?: boolean;
  resetServicesOnClose?: boolean;
};
