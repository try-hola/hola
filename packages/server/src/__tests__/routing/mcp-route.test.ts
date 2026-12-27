/**
 * The MCP core route (spec 002, slice 03, T150, D03-9): its own file, its own preconditions, its own
 * named withheld reasons. A route with no authentication of its own is never emitted unless the
 * gateway and the adapter behind it exist.
 */
import { describe, test, expect } from 'bun:test';
import { parse as parseYAML } from 'yaml';

import {
  MCP_INFLIGHT_BUCKET_HEADER,
  mcpRouteDecision,
  RealRoutingService,
  reservedCoreHosts,
  MockRoutingService,
  type McpRouteContext,
} from '../../services/core/routing';
import { MockStorageService } from '../../services/core/storage';

/** The in-flight cap's middlewares, in router order (set the bucket value, cap, remove the value). */
const INFLIGHT_CHAIN = ['hola-mcp-inflight-bucket', 'hola-mcp-inflight', 'hola-mcp-inflight-unbucket'];
const inflightBlocks = (amount: number): Record<string, unknown> => ({
  'hola-mcp-inflight-bucket': { headers: { customRequestHeaders: { 'X-Hola-Mcp-Inflight': 'route' } } },
  'hola-mcp-inflight': { inFlightReq: { amount, sourceCriterion: { requestHeaderName: 'X-Hola-Mcp-Inflight' } } },
  'hola-mcp-inflight-unbucket': { headers: { customRequestHeaders: { 'X-Hola-Mcp-Inflight': '' } } },
});

const READY: McpRouteContext = {
  providerEnabled: true,
  gatewayContainer: true,
  adapterContainer: true,
  gatewayUrl: 'http://172.18.0.5:3000',
};
const ENV = { HOLA_MCP_DOMAIN: 'mcp.example.com', HOLA_AUTH_MODE: 'authentik' } as NodeJS.ProcessEnv;
const decide = (env: Record<string, string> = {}, ctx: Partial<McpRouteContext> = {}) =>
  mcpRouteDecision({ ...ENV, ...env } as NodeJS.ProcessEnv, { ...READY, ...ctx });

describe('mcpRouteDecision', () => {
  test('everything in place: emitted, private by default, with the private ranges', () => {
    const d = decide();
    expect(d).toMatchObject({ state: 'emitted', route: { host: 'mcp.example.com', url: 'http://172.18.0.5:3000' } });
    expect((d as { route: { sourceRange?: string[] } }).route.sourceRange).toContain('10.0.0.0/8');
  });

  test('public exposure has no source range', () => {
    const d = decide({ HOLA_MCP_EXPOSURE: 'public' });
    expect(d).toMatchObject({ state: 'emitted' });
    expect((d as { route: { sourceRange?: string[] } }).route.sourceRange).toBeUndefined();
  });

  test('operator-set sources replace the defaults', () => {
    expect(
      (decide({ HOLA_MCP_PRIVATE_SOURCES: '100.64.0.0/10' }) as { route: { sourceRange: string[] } }).route.sourceRange,
    ).toEqual(['100.64.0.0/10']);
  });

  test.each([
    ['provider-disabled', {}, { providerEnabled: false }],
    ['domain-unset', { HOLA_MCP_DOMAIN: '' }, {}],
    ['domain-invalid', { HOLA_MCP_DOMAIN: 'https://x' }, {}],
    ['gateway-absent', {}, { gatewayContainer: false }],
    // No address on hola: never a name in its place (#779).
    ['gateway-absent', {}, { gatewayUrl: undefined }],
    ['adapter-absent', {}, { adapterContainer: false }],
    ['exposure-unsupported', { HOLA_MCP_EXPOSURE: 'tailscale' }, {}],
    ['exposure-public-needs-auth', { HOLA_MCP_EXPOSURE: 'public', HOLA_AUTH_MODE: 'none' }, {}],
    ['rate-limit-invalid', { HOLA_MCP_RATE_LIMIT_PER_MINUTE: '0' }, {}],
    ['idle-timeout-invalid', { HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS: '5' }, {}],
    ['sources-invalid', { HOLA_MCP_PRIVATE_SOURCES: 'nope' }, {}],
    ['max-in-flight-invalid', { HOLA_MCP_MAX_IN_FLIGHT: '0' }, {}],
  ] as const)('withheld: %s', (reason, env, ctx) => {
    expect(decide(env, ctx)).toEqual({ state: 'withheld', reason });
  });

  test('private exposure is allowed under HOLA_AUTH_MODE=none', () => {
    expect(decide({ HOLA_AUTH_MODE: 'none' }).state).toBe('emitted');
  });
});

describe('the in-flight bound on the route', () => {
  test('the decision carries the default bound, and the operator setting replaces it', () => {
    expect(decide()).toMatchObject({ state: 'emitted', route: { maxInFlight: 64 } });
    expect(decide({ HOLA_MCP_MAX_IN_FLIGHT: '8' })).toMatchObject({ state: 'emitted', route: { maxInFlight: 8 } });
    expect(decide({ HOLA_MCP_EXPOSURE: 'public', HOLA_MCP_MAX_IN_FLIGHT: '8' })).toMatchObject({
      route: { maxInFlight: 8 },
    });
  });
});

describe('emitMcpRoute', () => {
  async function emit(route: Parameters<RealRoutingService['emitMcpRoute']>[0]) {
    const storage = new MockStorageService();
    const routing = new RealRoutingService(storage, { baseDomain: 'example.com' });
    await routing.emitMcpRoute(route);
    return { storage, routing };
  }
  const privateRoute = {
    host: 'mcp.example.com',
    url: 'http://172.18.0.5:3000',
    sourceRange: ['10.0.0.0/8', 'fc00::/7'],
    maxInFlight: 8,
  };

  test('writes runtime/traefik/mcp.yml: both paths on the MCP host, websecure, the gateway service, an ipAllowList before the in-flight cap, no auth middleware', async () => {
    const { storage } = await emit(privateRoute);
    const doc = parseYAML(await storage.readFileAsString('runtime/traefik/mcp.yml'));
    const router = doc.http.routers['hola-mcp'];
    expect(router.rule).toBe(
      'Host(`mcp.example.com`) && (Path(`/mcp`) || Path(`/.well-known/oauth-protected-resource/mcp`))',
    );
    expect(router.entryPoints).toEqual(['websecure']);
    expect(router.service).toBe('hola-mcp');
    expect(router.tls).toBeDefined();
    // The source check runs first, so a refused source never occupies an in-flight slot.
    expect(router.middlewares).toEqual(['hola-mcp-private', ...INFLIGHT_CHAIN]);
    // One bucket for the whole route, not one per client address or per spelling of the Host header.
    expect(Object.keys(doc.http.middlewares)).toEqual(['hola-mcp-private', ...INFLIGHT_CHAIN]);
    for (const name of INFLIGHT_CHAIN) expect(doc.http.middlewares[name]).toEqual(inflightBlocks(8)[name]);
    expect(doc.http.services['hola-mcp'].loadBalancer.servers).toEqual([{ url: 'http://172.18.0.5:3000' }]);
    expect(doc.http.middlewares['hola-mcp-private']).toEqual({
      ipAllowList: { sourceRange: ['10.0.0.0/8', 'fc00::/7'] },
    });
    expect(JSON.stringify(doc)).not.toMatch(/forwardAuth|basicAuth/i);
  });

  test('public: only the in-flight cap', async () => {
    const { storage } = await emit({ host: 'mcp.example.com', url: 'http://172.18.0.5:3000', maxInFlight: 8 });
    const doc = parseYAML(await storage.readFileAsString('runtime/traefik/mcp.yml'));
    expect(doc.http.routers['hola-mcp'].middlewares).toEqual(INFLIGHT_CHAIN);
    expect(doc.http.middlewares).toEqual(inflightBlocks(8));
  });

  test('the cap groups on a value Hola sets, never on the client-controlled Host header, and the value is not forwarded', async () => {
    const { storage } = await emit(privateRoute);
    const doc = parseYAML(await storage.readFileAsString('runtime/traefik/mcp.yml'));
    // Traefik keys `requestHost` on the raw Host header: `MCP.example.com` or `mcp.example.com:443` would
    // each get a bucket of their own. The header is overwritten before the cap reads it.
    expect(JSON.stringify(doc)).not.toMatch(/requestHost|ipStrategy/);
    const set = doc.http.middlewares['hola-mcp-inflight-bucket'].headers.customRequestHeaders;
    const cap = doc.http.middlewares['hola-mcp-inflight'].inFlightReq.sourceCriterion;
    const unset = doc.http.middlewares['hola-mcp-inflight-unbucket'].headers.customRequestHeaders;
    expect(cap).toEqual({ requestHeaderName: MCP_INFLIGHT_BUCKET_HEADER });
    expect(set).toEqual({ [MCP_INFLIGHT_BUCKET_HEADER]: 'route' });
    // An empty value is Traefik's way of removing a request header: the gateway never sees it.
    expect(unset).toEqual({ [MCP_INFLIGHT_BUCKET_HEADER]: '' });
    const chain = doc.http.routers['hola-mcp'].middlewares as string[];
    expect(chain.indexOf('hola-mcp-inflight-bucket')).toBeLessThan(chain.indexOf('hola-mcp-inflight'));
    expect(chain.indexOf('hola-mcp-inflight')).toBeLessThan(chain.indexOf('hola-mcp-inflight-unbucket'));
    expect(chain.at(-1)).toBe('hola-mcp-inflight-unbucket');
  });

  test('absent: the file is removed (it is never left stale)', async () => {
    const { storage, routing } = await emit(privateRoute);
    expect(await storage.fileExists('runtime/traefik/mcp.yml')).toBe(true);
    await routing.emitMcpRoute(undefined);
    expect(await storage.fileExists('runtime/traefik/mcp.yml')).toBe(false);
    await routing.emitMcpRoute(undefined);
  });

  test('it is a separate file: the core and per-app writers never touch it', async () => {
    const { storage, routing } = await emit(privateRoute);
    await routing.emitCoreRoutes([]);
    expect(await storage.fileExists('runtime/traefik/mcp.yml')).toBe(true);
  });

  test('the Mock records the route', async () => {
    const mock = new MockRoutingService();
    await mock.emitMcpRoute(privateRoute);
    expect(mock.mcpRoute).toEqual(privateRoute);
    await mock.emitMcpRoute(undefined);
    expect(mock.mcpRoute).toBeUndefined();
  });
});

describe('reservedCoreHosts', () => {
  test('the MCP domain is reserved whether or not a route is emitted', () => {
    expect(reservedCoreHosts({ HOLA_MCP_DOMAIN: 'mcp.example.com' } as NodeJS.ProcessEnv).has('mcp.example.com')).toBe(
      true,
    );
  });
});
