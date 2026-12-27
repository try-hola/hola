/**
 * HSTS on app and dashboard routes (hola#708).
 *
 * Every HTTPS router Hola emits — each app router (gated, outpost, bypass,
 * protected bypass, upload lane) and each core route — carries a `headers`
 * middleware with a conservative Strict-Transport-Security: 180 days, never
 * `preload`, `includeSubDomains` only on the operator's opt-in. `HOLA_HSTS=off`
 * removes it. The MCP route (no browser client) and any non-TLS router get none.
 */

import { describe, test, expect } from 'bun:test';
import { parse as parseYAML } from 'yaml';

import {
  HSTS_MAX_AGE_SECONDS,
  RealRoutingService,
  coreRoutesFromEnv,
  parseHstsSetting,
} from '../../services/core/routing';
import { MockStorageService } from '../../services/core/storage';

const DYNAMIC = 'runtime/traefik/dynamic.yml';
const CORE = 'runtime/traefik/core.yml';
const TLS_ENTRYPOINTS = ['websecure', 'uploads'];

const CORE_ENV = {
  HOLA_DOMAIN: 'app.example.com',
  HOLA_BASE_DOMAIN: 'example.com',
  TRAEFIK_DASHBOARD_DOMAIN: 'traefik.example.com',
  TRAEFIK_DASHBOARD_PASSWORD: 'dashboard-pw',
  HOLA_AUTH_MODE: 'authentik',
  HOLA_AUTHENTIK_DOMAIN: 'auth.example.com',
};

type Router = { entryPoints: string[]; tls?: unknown; middlewares?: string[] };

async function render(hsts: string | undefined, uploadLane = false) {
  const storage = new MockStorageService();
  const routing = new RealRoutingService(storage, { baseDomain: 'example.com', uploadLane, hsts });
  const gated = {
    ...routing.generateRule({ deploymentId: 'calibre-a', appName: 'calibre', port: 8083 }),
    largeUploads: true,
    forwardAuth: {
      name: 'ak-calibre-a',
      outpostUrl: 'http://authentik-server:9000',
      bypassPaths: ['/api/v1/setup/'],
      protectedBypassPaths: ['/opds'],
      bypassAuthSecret: 'shared-secret',
    },
  };
  await routing.activateRoute(gated);
  await routing.activateRoute(routing.generateRule({ deploymentId: 'gitea-a', appName: 'gitea', port: 3000 }));
  await routing.activateRoute({
    ...routing.generateRule({ deploymentId: 'held-a', appName: 'held', port: 80 }),
    held: true,
  });
  await routing.emitCoreRoutes(coreRoutesFromEnv(CORE_ENV));
  await routing.emitMcpRoute({ host: 'mcp.example.com', url: 'http://172.18.0.5:3000', maxInFlight: 64 });
  return {
    dynamic: parseYAML(await storage.readFileAsString(DYNAMIC)),
    core: parseYAML(await storage.readFileAsString(CORE)),
    mcp: parseYAML(await storage.readFileAsString('runtime/traefik/mcp.yml')),
  };
}

describe('HSTS (hola#708)', () => {
  test('default: a conservative header — 180 days, no includeSubDomains, no preload, never forced over HTTP', async () => {
    const { dynamic, core } = await render(undefined);
    const expected = { headers: { stsSeconds: 15_552_000, stsIncludeSubdomains: false, stsPreload: false } };
    expect(HSTS_MAX_AGE_SECONDS).toBe(15_552_000);
    expect(dynamic.http.middlewares['hola-hsts']).toEqual(expected);
    expect(core.http.middlewares['hola-core-hsts']).toEqual(expected);
    // `forceSTSHeader` would send it on a plain-HTTP request too.
    expect(JSON.stringify([dynamic, core])).not.toContain('forceSTSHeader');
  });

  test('every app router, gated or not, carries it first — the outpost, bypass and protected-bypass routers too', async () => {
    const { dynamic } = await render(undefined);
    const routers = dynamic.http.routers as Record<string, Router>;
    expect(Object.keys(routers).sort()).toEqual([
      'calibre-a',
      'calibre-a-ak-outpost',
      'calibre-a-bypass-0',
      'calibre-a-protected-bypass-0',
      'gitea-a',
    ]);
    for (const [name, router] of Object.entries(routers)) expect(router.middlewares?.[0], name).toBe('hola-hsts');
    // The rest of each chain is unchanged: the identity strip still precedes the gate.
    expect(routers['calibre-a']!.middlewares).toEqual(['hola-hsts', 'hola-strip-identity', 'ak-calibre-a']);
    expect(routers['calibre-a-ak-outpost']!.middlewares).toEqual(['hola-hsts']);
    expect(routers['gitea-a']!.middlewares).toEqual(['hola-hsts', 'hola-strip-identity']);
  });

  test('every core route carries it: the dashboard, the Traefik dashboard, Authentik and the root redirect', async () => {
    const { core } = await render(undefined);
    const routers = core.http.routers as Record<string, Router>;
    expect(Object.keys(routers).sort()).toEqual(['authentik', 'hola-root-redirect', 'hola-web', 'traefik-dashboard']);
    for (const [name, router] of Object.entries(routers)) expect(router.middlewares?.[0], name).toBe('hola-core-hsts');
    expect(routers['traefik-dashboard']!.middlewares).toEqual(['hola-core-hsts', 'traefik-dashboard-auth']);
  });

  test('only on HTTPS routers: every router that carries it is on a TLS entrypoint with a TLS block', async () => {
    for (const lane of [false, true]) {
      const { dynamic, core } = await render(undefined, lane);
      const all = { ...dynamic.http.routers, ...core.http.routers } as Record<string, Router>;
      for (const [name, router] of Object.entries(all)) {
        if (!router.middlewares?.some((m) => m === 'hola-hsts' || m === 'hola-core-hsts')) continue;
        expect(router.tls, name).toBeDefined();
        for (const ep of router.entryPoints) expect(TLS_ENTRYPOINTS, name).toContain(ep);
      }
    }
  });

  test('the upload lane keeps it: a declaring host moved to the lane is still HTTPS and still carries it', async () => {
    const { dynamic } = await render(undefined, true);
    expect(dynamic.http.routers['calibre-a'].entryPoints).toEqual(['uploads']);
    expect(dynamic.http.routers['calibre-a'].middlewares[0]).toBe('hola-hsts');
  });

  test('a held host gets no router at all, and the MCP route gets no HSTS', async () => {
    const { dynamic, mcp } = await render(undefined);
    expect(Object.keys(dynamic.http.routers).some((n) => n.startsWith('held-a'))).toBe(false);
    // Its only middlewares here are the in-flight cap's, exactly: no HSTS and no response header of any
    // kind. The one request header they touch is the cap's own bucket value, set and removed again.
    const chain = ['hola-mcp-inflight-bucket', 'hola-mcp-inflight', 'hola-mcp-inflight-unbucket'];
    expect(mcp.http.routers['hola-mcp'].middlewares).toEqual(chain);
    expect(mcp.http.middlewares).toEqual({
      'hola-mcp-inflight-bucket': { headers: { customRequestHeaders: { 'X-Hola-Mcp-Inflight': 'route' } } },
      'hola-mcp-inflight': {
        inFlightReq: { amount: 64, sourceCriterion: { requestHeaderName: 'X-Hola-Mcp-Inflight' } },
      },
      'hola-mcp-inflight-unbucket': { headers: { customRequestHeaders: { 'X-Hola-Mcp-Inflight': '' } } },
    });
    expect(JSON.stringify(mcp)).not.toMatch(/hsts|stsSeconds|customResponseHeaders/i);
  });

  test('HOLA_HSTS=include-subdomains: the operator who owns the whole domain opts in; still no preload', async () => {
    const { dynamic, core } = await render('include-subdomains');
    for (const mw of [dynamic.http.middlewares['hola-hsts'], core.http.middlewares['hola-core-hsts']]) {
      expect(mw).toEqual({ headers: { stsSeconds: 15_552_000, stsIncludeSubdomains: true, stsPreload: false } });
    }
  });

  test('HOLA_HSTS=off: no HSTS middleware anywhere, and every chain is what it was before', async () => {
    const { dynamic, core } = await render('off');
    expect(dynamic.http.middlewares['hola-hsts']).toBeUndefined();
    expect(core.http.middlewares?.['hola-core-hsts']).toBeUndefined();
    expect(JSON.stringify([dynamic, core])).not.toMatch(/sts(Seconds|IncludeSubdomains|Preload)|hola-(core-)?hsts/);
    expect(dynamic.http.routers['gitea-a'].middlewares).toEqual(['hola-strip-identity']);
    expect(core.http.routers['hola-web'].middlewares).toBeUndefined();
  });

  test('an unknown HOLA_HSTS keeps the conservative default rather than turning HSTS off or widening it', async () => {
    const { dynamic } = await render('yes-please');
    expect(dynamic.http.middlewares['hola-hsts'].headers.stsIncludeSubdomains).toBe(false);
  });

  test('parseHstsSetting', () => {
    expect(parseHstsSetting(undefined)).toEqual({ ok: true, setting: { enabled: true, includeSubdomains: false } });
    expect(parseHstsSetting('  ')).toEqual({ ok: true, setting: { enabled: true, includeSubdomains: false } });
    expect(parseHstsSetting('ON')).toEqual({ ok: true, setting: { enabled: true, includeSubdomains: false } });
    expect(parseHstsSetting('Include-Subdomains')).toEqual({
      ok: true,
      setting: { enabled: true, includeSubdomains: true },
    });
    for (const off of ['off', 'false', '0', 'no'])
      expect(parseHstsSetting(off)).toEqual({ ok: true, setting: { enabled: false } });
    expect(parseHstsSetting('preload')).toMatchObject({ ok: false });
  });
});
