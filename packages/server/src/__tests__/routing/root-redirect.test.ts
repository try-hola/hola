// hola#603: the bare base domain redirects to the dashboard (spec 016, US6).
import { describe, test, expect } from 'bun:test';
import { parse as parseYAML } from 'yaml';
import {
  coreRoutesFromEnv,
  RealRoutingService,
  reservedCoreHosts,
  rootRedirectHost,
} from '../../services/core/routing';
import { MockStorageService } from '../../services/core/storage';

const ENV = { HOLA_DOMAIN: 'hola.example.com', HOLA_BASE_DOMAIN: 'example.com' };

describe('base-domain redirect (hola#603)', () => {
  test('is on by default when the base domain differs from the dashboard domain', () => {
    expect(rootRedirectHost(ENV)).toBe('example.com');
    const route = coreRoutesFromEnv(ENV).find((r) => r.name === 'hola-root-redirect');
    expect(route).toEqual({ name: 'hola-root-redirect', host: 'example.com', redirectTo: 'https://hola.example.com' });
  });

  test('is absent when the dashboard IS the base domain, when unset, or when opted out', () => {
    expect(rootRedirectHost({ HOLA_DOMAIN: 'example.com', HOLA_BASE_DOMAIN: 'Example.com' })).toBeUndefined();
    expect(rootRedirectHost({ HOLA_DOMAIN: 'hola.example.com' })).toBeUndefined();
    for (const off of ['off', 'false', '0', 'no', 'OFF']) {
      expect(rootRedirectHost({ ...ENV, HOLA_ROOT_REDIRECT: off })).toBeUndefined();
      expect(coreRoutesFromEnv({ ...ENV, HOLA_ROOT_REDIRECT: off }).map((r) => r.name)).toEqual(['hola-web']);
    }
    expect(rootRedirectHost({ ...ENV, HOLA_ROOT_REDIRECT: 'on' })).toBe('example.com');
  });

  test('never competes with another platform route on the bare name (review of spec 016)', () => {
    for (const env of [
      { ...ENV, HOLA_AUTHENTIK_DOMAIN: 'Example.com' },
      { ...ENV, TRAEFIK_DASHBOARD_DOMAIN: 'example.com' },
    ]) {
      expect(rootRedirectHost(env)).toBeUndefined();
      const hosts = coreRoutesFromEnv({ ...env, HOLA_AUTH_MODE: 'authentik' }).map((r) => r.host.toLowerCase());
      expect(hosts.filter((h) => h === 'example.com').length).toBeLessThanOrEqual(1);
      expect(coreRoutesFromEnv(env).some((r) => r.name === 'hola-root-redirect')).toBe(false);
    }
  });

  test('renders a temporary redirect that preserves path and query, with no upstream', async () => {
    const storage = new MockStorageService();
    const routing = new RealRoutingService(storage, { baseDomain: 'example.com' });
    await routing.emitCoreRoutes(coreRoutesFromEnv(ENV));
    const core = parseYAML(await storage.readFileAsString('runtime/traefik/core.yml'));
    const router = core.http.routers['hola-root-redirect'];
    expect(router.rule).toBe('Host(`example.com`)');
    expect(router.service).toBe('noop@internal');
    expect(router.middlewares).toEqual(['hola-core-hsts', 'hola-root-redirect-to-dashboard']);
    expect(core.http.services['hola-root-redirect']).toBeUndefined();
    const mw = core.http.middlewares['hola-root-redirect-to-dashboard'].redirectRegex;
    expect(mw.permanent).toBe(false);
    // Apply the rendered rule the way Traefik (Go regexp Expand) would.
    const expand = (url: string) => url.replace(new RegExp(mw.regex), mw.replacement.replace('${1}', '$1'));
    expect(expand('https://example.com/apps?x=1&y=2')).toBe('https://hola.example.com/apps?x=1&y=2');
    expect(expand('https://example.com/')).toBe('https://hola.example.com/');
    expect(expand('https://example.com')).toBe('https://hola.example.com/');
  });

  test('the bare base domain is reserved for the platform', () => {
    expect(reservedCoreHosts(ENV).has('example.com')).toBe(true);
    // Reserved even when the redirect is off, so opting back in displaces nothing.
    expect(reservedCoreHosts({ ...ENV, HOLA_ROOT_REDIRECT: 'off' }).has('example.com')).toBe(true);
  });
});
