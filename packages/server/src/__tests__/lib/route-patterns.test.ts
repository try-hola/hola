/**
 * The metric route table (#888) lists exactly the routes the server serves.
 *
 * `route()` in server.ts and the MCP control routes are hand-written chains of
 * `pathname === …` and `pathname.match(/…/)` tests. This reads both sources and
 * compares what they test with `HTTP_ROUTE_PATTERNS`, in both directions, so a
 * route added without a pattern (counted as `unmatched`) or a pattern left for a
 * removed route fails here.
 */
import { describe, expect, it } from 'bun:test';
import { API, AUTH_API } from '@hola/shared';
import {
  HTTP_ROUTE_PATTERNS,
  UNMATCHED_ROUTE,
  isParameterised,
  metricMethodFor,
  metricRouteFor,
  patternToRegExp,
} from '../../lib/route-patterns';

const sources = [
  new URL('../../server.ts', import.meta.url),
  new URL('../../services/core/mcp/control-routes.ts', import.meta.url),
];

async function routesInSource(): Promise<{ exact: Set<string>; regexes: Set<string> }> {
  const text = (await Promise.all(sources.map((url) => Bun.file(url).text()))).join('\n');
  const exact = new Set<string>();
  for (const m of text.matchAll(/pathname === (API(?:\.\w+)+|AUTH_API\.\w+|'[^']+')/g)) {
    const expr = m[1];
    if (expr.startsWith("'")) {
      exact.add(expr.slice(1, -1));
      continue;
    }
    let value: unknown = { API, AUTH_API };
    for (const key of expr.split('.')) value = (value as Record<string, unknown>)[key];
    if (typeof value !== 'string') throw new Error(`${expr} is not a path constant`);
    exact.add(value);
  }
  const regexes = new Set<string>();
  for (const m of text.matchAll(/\/(\^\\\/[^\n]*?\$)\/(?:\.exec\(pathname\)|\))/g)) regexes.add(m[1]);
  return { exact, regexes };
}

describe('HTTP_ROUTE_PATTERNS', () => {
  it('lists exactly the routes server.ts and the MCP control routes test for', async () => {
    const { exact, regexes } = await routesInSource();
    expect(exact.size).toBeGreaterThan(20);
    expect(regexes.size).toBeGreaterThan(20);

    const tableExact = HTTP_ROUTE_PATTERNS.filter((p) => !isParameterised(p));
    const tableRegexes = HTTP_ROUTE_PATTERNS.filter(isParameterised).map((p) => patternToRegExp(p).source);
    expect([...tableExact].sort()).toEqual([...exact].sort());
    expect([...tableRegexes].sort()).toEqual([...regexes].sort());
  });

  it('has no duplicate patterns', () => {
    expect(new Set(HTTP_ROUTE_PATTERNS).size).toBe(HTTP_ROUTE_PATTERNS.length);
  });
});

describe('metricRouteFor', () => {
  it('maps a path to its route pattern', () => {
    expect(metricRouteFor('/api/system/status')).toBe('/api/system/status');
    expect(metricRouteFor('/api/deployments/gitea-3f9a2c7b')).toBe('/api/deployments/:deploymentId');
    expect(metricRouteFor('/api/drafts/2fb89ae5-ee38-4659-9b55-e4d422a74528/uploads')).toBe(
      '/api/drafts/:draftId/uploads',
    );
    expect(metricRouteFor('/api/mcp/tokens/t1/rotate')).toBe('/api/mcp/tokens/:tokenId/rotate');
  });

  it('prefers the route server.ts tests first where patterns overlap', () => {
    expect(metricRouteFor('/api/deployments/subdomain-available')).toBe('/api/deployments/subdomain-available');
    expect(metricRouteFor('/api/catalog-sources/preview')).toBe('/api/catalog-sources/preview');
    expect(metricRouteFor('/api/catalog/apps/gitea/versions/1.2.3/sbom')).toBe(
      '/api/catalog/apps/:appId/versions/:version/sbom',
    );
    expect(metricRouteFor('/api/catalog/apps/gitea/versions/1.2.3')).toBe(
      '/api/catalog/apps/:appId/versions/:version+',
    );
    expect(metricRouteFor('/api/catalog/apps/gitea/versions/a/b')).toBe('/api/catalog/apps/:appId/versions/:version+');
  });

  it('puts every other path in one bucket', () => {
    for (const path of ['/', '/api', '/api/unknown', '/api/deployments/a/b/c/d', '/wp-login.php', '/api/healthX']) {
      expect(metricRouteFor(path)).toBe(UNMATCHED_ROUTE);
    }
  });
});

describe('metricMethodFor', () => {
  it('keeps the known verbs and folds everything else into OTHER', () => {
    for (const verb of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      expect(metricMethodFor(verb)).toBe(verb);
    }
    for (const verb of ['PROPFIND', 'get', 'X'.repeat(200), '']) expect(metricMethodFor(verb)).toBe('OTHER');
  });
});
