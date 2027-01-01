/**
 * The server's route table, as patterns, for labelling HTTP metrics (#888).
 *
 * `route()` in `server.ts` is a hand-written chain of `pathname === …` and
 * `pathname.match(/…/)` tests, so it cannot say which route it matched. This
 * table restates those routes as patterns, and `metricRouteFor` maps a request
 * path onto one of them, or onto the single {@link UNMATCHED_ROUTE} bucket.
 * The metric label therefore takes at most `HTTP_ROUTE_PATTERNS.length + 1`
 * values, whatever paths clients send.
 *
 * The table must list exactly the routes `server.ts` and the MCP control
 * routes serve: `__tests__/lib/route-patterns.test.ts` reads both sources and
 * fails when a route is added, renamed or removed without the table following.
 *
 * Pattern syntax: a `:name` segment matches one path segment, and a `:name+`
 * segment matches the rest of the path (one or more segments).
 */

export const UNMATCHED_ROUTE = 'unmatched';

export const HTTP_ROUTE_PATTERNS: readonly string[] = [
  // Health, metrics and documentation
  '/healthz',
  '/readyz',
  '/metrics',
  '/api/health',
  '/api/hello',
  '/api/openapi.json',
  '/docs',
  '/docs/home',
  '/docs/examples',
  '/docs/types',
  '/docs/changelog',
  '/docs/changelog.md',
  '/docs/migration',
  '/redoc',

  // Legacy scaffolding
  '/api/phase0/features',
  '/api/phase0/services',
  '/api/me',

  // Auth
  '/api/auth/me',
  '/api/auth/config',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/sessions',
  '/api/auth/sessions/:sessionId',

  // Dashboard
  '/api/summary',
  '/api/events',
  '/api/settings',
  '/api/settings/backup',
  '/api/notifications',
  '/api/notifications/actions',
  '/api/notifications/:notificationId',

  // System
  '/api/system/health',
  '/api/system/status',
  '/api/system/status/stream',
  '/api/system/diagnostics',
  '/api/system/update-check',

  // Catalog and sources
  '/api/catalog/apps',
  '/api/catalog/refresh',
  '/api/catalog/apps/:appId',
  '/api/catalog/apps/:appId/versions',
  '/api/catalog/apps/:appId/versions/:version/sbom',
  '/api/catalog/apps/:appId/versions/:version+',
  '/api/apps/:appId/restore-candidates',
  '/api/catalog-sources',
  '/api/catalog-sources/preview',
  '/api/catalog-sources/:sourceId',
  '/api/registry-credentials',
  '/api/registry-credentials/:credentialId',
  '/api/install-from-ref',

  // Drafts
  '/api/drafts',
  '/api/drafts/:draftId',
  '/api/drafts/:draftId/uploads',
  '/api/drafts/:draftId/uploads/:uploadId',
  '/api/drafts/:draftId/validate',
  '/api/drafts/:draftId/preflight',
  '/api/drafts/:draftId/finalize',

  // Deployments
  '/api/deployments',
  '/api/deployments/subdomain-available',
  '/api/deployments/:deploymentId',
  '/api/deployments/:deploymentId/update-check',
  '/api/deployments/:deploymentId/push-targets',
  '/api/deployments/:deploymentId/push-hooks',
  '/api/deployments/:deploymentId/tailscale-ingress',
  '/api/deployments/:deploymentId/profiles',
  '/api/deployments/:deploymentId/sbom',
  '/api/deployments/:deploymentId/actions',
  '/api/deployments/:deploymentId/rollback',
  '/api/deployments/:deploymentId/promote',
  '/api/deployments/:deploymentId/grants',
  '/api/deployments/:deploymentId/grants/:grantId',
  '/api/deployments/:deploymentId/history',
  '/api/deployments/:deploymentId/config',
  '/api/deployments/:deploymentId/logs',
  '/api/deployments/:deploymentId/logs/stream',

  // Jobs
  '/api/jobs',
  '/api/jobs/:jobId',
  '/api/jobs/:jobId/logs',
  '/api/jobs/:jobId/logs/stream',

  // Capability contracts and backups
  '/api/contracts',
  '/api/contracts/backup/prepare',
  '/api/contracts/backup/finalize',
  '/api/contracts/backup/status/:deploymentId',
  '/api/contracts/restore/index',
  '/api/contracts/restore/requests',
  '/api/contracts/restore/requests/:requestId/claim',
  '/api/contracts/restore/requests/:requestId/complete',
  '/api/backups',
  '/api/backups/:backupId',

  // MCP control plane (services/core/mcp/control-routes.ts)
  '/api/mcp/status',
  '/api/mcp/targets',
  '/api/mcp/tool-listings',
  '/api/mcp/audit',
  '/api/mcp/client-setup',
  '/api/mcp/provider',
  '/api/mcp/reconcile',
  '/api/mcp/profiles',
  '/api/mcp/profiles/:profileId',
  '/api/mcp/profiles/:profileId/grants',
  '/api/mcp/bindings',
  '/api/mcp/bindings/:bindingId',
  '/api/mcp/tokens',
  '/api/mcp/tokens/:tokenId',
  '/api/mcp/tokens/:tokenId/rotate',
];

/** Whether a pattern contains a parameter segment. */
export function isParameterised(pattern: string): boolean {
  return pattern.split('/').some((segment) => segment.startsWith(':'));
}

/**
 * The regular expression a parameterised pattern stands for, written the way
 * `server.ts` writes its own: `:name` is `([^/]+)` and `:name+` is `(.+)`.
 */
export function patternToRegExp(pattern: string): RegExp {
  const body = pattern
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) return segment.endsWith('+') ? '(.+)' : '([^/]+)';
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return new RegExp(`^${body}$`);
}

const exactRoutes = new Set(HTTP_ROUTE_PATTERNS.filter((pattern) => !isParameterised(pattern)));

/**
 * Parameterised routes, most specific first: more literal segments win, and a
 * rest-of-path segment loses to any single-segment one. That is the order in
 * which `server.ts` tests overlapping routes (the SBOM route before the version
 * detail route, for one).
 */
const parameterisedRoutes = HTTP_ROUTE_PATTERNS.filter(isParameterised)
  .map((pattern) => {
    const segments = pattern.split('/');
    return {
      pattern,
      regex: patternToRegExp(pattern),
      literals: segments.filter((segment) => segment && !segment.startsWith(':')).length,
      rest: segments.some((segment) => segment.startsWith(':') && segment.endsWith('+')),
    };
  })
  .sort((a, b) => Number(a.rest) - Number(b.rest) || b.literals - a.literals);

/** The route pattern a request path matches, or {@link UNMATCHED_ROUTE}. */
export function metricRouteFor(pathname: string): string {
  if (exactRoutes.has(pathname)) return pathname;
  for (const route of parameterisedRoutes) {
    if (route.regex.test(pathname)) return route.pattern;
  }
  return UNMATCHED_ROUTE;
}

/** The HTTP methods a metric names; anything else is counted as `OTHER`. */
const KNOWN_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

export function metricMethodFor(method: string): string {
  return KNOWN_METHODS.has(method) ? method : 'OTHER';
}
