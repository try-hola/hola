/**
 * RoutingService Tests (issue #16)
 *
 * Covers deterministic rule generation, host-conflict validation against the
 * active routing map, atomic activate/deactivate, restart-style reconcile, and
 * deterministic Traefik dynamic-config emission.
 */

import { describe, test, expect, beforeEach } from 'bun:test';
import { parse as parseYAML } from 'yaml';

import {
  RealRoutingService,
  coreRoutesFromEnv,
  traefikDashboardStatus,
  reservedCoreHosts,
} from '../../services/core/routing';
import { MockStorageService } from '../../services/core/storage';

describe('RoutingService', () => {
  let storage: MockStorageService;
  let routing: RealRoutingService;

  beforeEach(() => {
    storage = new MockStorageService();
    routing = new RealRoutingService(storage, { baseDomain: 'local.hola' });
  });

  test('generates a deterministic host-based rule', () => {
    const rule = routing.generateRule({ deploymentId: 'gitea-abc123de', appName: 'gitea', port: 3000 });
    expect(rule.host).toBe('gitea.local.hola');
    // The (already compact, unique) deployment id is used whole — not truncated.
    expect(rule.serviceName).toBe('gitea-abc123de');
    expect(rule.networkName).toBe('hola-gitea-abc123de');
    expect(rule.port).toBe(3000);
  });

  test('derives the host from the per-deployment subdomain, falling back to appName (#246)', () => {
    // A subdomain (from the user-supplied name) drives the host…
    expect(routing.generateRule({ deploymentId: 'gitea-abc', appName: 'gitea', subdomain: 'work-desk' }).host).toBe(
      'work-desk.local.hola',
    );
    // …and its absence (a pre-multi-instance deployment) falls back to the app id.
    expect(routing.generateRule({ deploymentId: 'gitea-abc', appName: 'gitea' }).host).toBe('gitea.local.hola');
  });

  test('checkSubdomain reports available / taken / invalid (#246)', async () => {
    expect(await routing.checkSubdomain('Work Desktop')).toEqual({
      subdomain: 'work-desktop',
      host: 'work-desktop.local.hola',
      available: true,
    });

    await routing.activateRoute(routing.generateRule({ deploymentId: 'dep-a', appName: 'gitea', subdomain: 'taken' }));
    expect(await routing.checkSubdomain('taken')).toMatchObject({ available: false, reason: 'taken' });

    // Only punctuation → nothing usable → invalid.
    expect(await routing.checkSubdomain('!!!')).toMatchObject({ available: false, reason: 'invalid' });
  });

  test('checkSubdomain rejects a reserved core-route label (#246)', async () => {
    const prev = process.env.HOLA_DOMAIN;
    process.env.HOLA_DOMAIN = 'apps.local.hola';
    try {
      // A fresh service so it reads the just-set env for its reserved hosts.
      const r = new RealRoutingService(new MockStorageService(), { baseDomain: 'local.hola' });
      expect(await r.checkSubdomain('apps')).toMatchObject({ available: false, reason: 'reserved' });
      expect(await r.checkSubdomain('gitea')).toMatchObject({ available: true });
    } finally {
      if (prev === undefined) delete process.env.HOLA_DOMAIN;
      else process.env.HOLA_DOMAIN = prev;
    }
  });

  test('base domain comes from option (default local.hola)', () => {
    expect(routing.baseDomain()).toBe('local.hola');
    expect(new RealRoutingService(storage).baseDomain()).toBe('local.hola');
  });

  test('detects a host conflict only against a different deployment', async () => {
    const a = routing.generateRule({ deploymentId: 'dep-a', appName: 'gitea' });
    await routing.activateRoute(a);

    // Same host, different deployment -> conflict (identifies the owner).
    const b = routing.generateRule({ deploymentId: 'dep-b', appName: 'gitea' });
    const conflicts = await routing.validateRule(b);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].conflictingDeploymentId).toBe('dep-a');
    expect(conflicts[0].conflictingHost).toBe('gitea.local.hola');

    // Same deployment re-validating its own host -> no conflict.
    expect(await routing.validateRule(a)).toHaveLength(0);

    // Different app -> different host -> no conflict.
    const c = routing.generateRule({ deploymentId: 'dep-c', appName: 'grafana' });
    expect(await routing.validateRule(c)).toHaveLength(0);
  });

  test('activate emits routing map and deterministic Traefik dynamic config', async () => {
    const rule = routing.generateRule({ deploymentId: 'gitea-dep-a', appName: 'gitea', port: 3000 });
    await routing.activateRoute(rule);

    expect(await storage.fileExists('runtime/traefik/routing-map.json')).toBe(true);
    expect(await storage.fileExists('runtime/traefik/dynamic.yml')).toBe(true);

    const map = await routing.getRoutingMap();
    expect(map['gitea.local.hola']?.deploymentId).toBe('gitea-dep-a');

    const dynamic = parseYAML(await storage.readFileAsString('runtime/traefik/dynamic.yml'));
    expect(dynamic.http.routers['gitea-dep-a'].rule).toBe('Host(`gitea.local.hola`)');
    expect(dynamic.http.services['gitea-dep-a'].loadBalancer.servers[0].url).toBe('http://gitea-dep-a:3000');

    // Deterministic: re-emitting identical state yields identical output.
    const first = await storage.readFileAsString('runtime/traefik/dynamic.yml');
    await routing.activateRoute(rule);
    expect(await storage.readFileAsString('runtime/traefik/dynamic.yml')).toBe(first);
  });

  test('app routers emit empty tls by default (entrypoint-default resolver)', async () => {
    await routing.activateRoute(routing.generateRule({ deploymentId: 'gitea-dep-a', appName: 'gitea', port: 3000 }));
    const dynamic = parseYAML(await storage.readFileAsString('runtime/traefik/dynamic.yml'));
    expect(dynamic.http.routers['gitea-dep-a'].tls).toEqual({});
  });

  test('wildcard mode stamps the wildcard tls.domains on app routers', async () => {
    // DNS-01 wildcard mode: the server must carry the wildcard on the router
    // itself — Traefik v3 won't proactively resolve an entrypoint-level
    // tls.domains when the router emits tls:{}.
    const wild = new RealRoutingService(storage, { baseDomain: 'example.com', certResolver: 'le' });
    await wild.activateRoute(wild.generateRule({ deploymentId: 'gitea-dep-a', appName: 'gitea', port: 3000 }));
    const dynamic = parseYAML(await storage.readFileAsString('runtime/traefik/dynamic.yml'));
    expect(dynamic.http.routers['gitea-dep-a'].tls).toEqual({
      certResolver: 'le',
      domains: [{ main: 'example.com', sans: ['*.example.com'] }],
    });
  });

  test('forward-auth rule emits the outpost middleware + path-prefix router', async () => {
    const base = routing.generateRule({ deploymentId: 'grafana-dep-a', appName: 'grafana', port: 3000 });
    const rule = { ...base, forwardAuth: { name: 'ak-grafana-dep-a', outpostUrl: 'http://authentik-server:9000' } };
    await routing.activateRoute(rule);

    const dynamic = parseYAML(await storage.readFileAsString('runtime/traefik/dynamic.yml'));

    // The app router strips client-sent identity headers, then is gated.
    expect(dynamic.http.routers['grafana-dep-a'].middlewares).toEqual([
      'hola-hsts',
      'hola-strip-identity',
      'ak-grafana-dep-a',
    ]);
    // The middleware points at the outpost's forward-auth endpoint with identity headers.
    const mw = dynamic.http.middlewares['ak-grafana-dep-a'].forwardAuth;
    expect(mw.address).toBe('http://authentik-server:9000/outpost.goauthentik.io/auth/traefik');
    expect(mw.trustForwardHeader).toBe(true);
    expect(mw.authResponseHeaders).toContain('X-authentik-username');
    // A higher-priority router routes the outpost's own endpoints to Authentik.
    const outpost = dynamic.http.routers['grafana-dep-a-ak-outpost'];
    expect(outpost.rule).toBe('Host(`grafana.local.hola`) && PathPrefix(`/outpost.goauthentik.io/`)');
    expect(outpost.priority).toBeGreaterThan(1);
    expect(dynamic.http.services['grafana-dep-a-ak-outpost'].loadBalancer.servers[0].url).toBe(
      'http://authentik-server:9000',
    );

    // forwardAuth survives a restart rebuild (persisted on the rule).
    const fresh = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    await fresh.reconcile([rule]);
    const map = await fresh.getRoutingMap();
    expect(map['grafana.local.hola']?.forwardAuth?.name).toBe('ak-grafana-dep-a');
  });

  test('forward-auth bypassPaths emit higher-priority, ungated routers (#356)', async () => {
    const base = routing.generateRule({ deploymentId: 'remo-dep-a', appName: 'remo', port: 8080 });
    const rule = {
      ...base,
      forwardAuth: {
        name: 'ak-remo-dep-a',
        outpostUrl: 'http://authentik-server:9000',
        bypassPaths: ['/api/v1/setup/'],
      },
    };
    await routing.activateRoute(rule);

    const dynamic = parseYAML(await storage.readFileAsString('runtime/traefik/dynamic.yml'));

    // The base app router is still gated by the forward-auth middleware.
    expect(dynamic.http.routers['remo-dep-a'].middlewares).toEqual([
      'hola-hsts',
      'hola-strip-identity',
      'ak-remo-dep-a',
    ]);

    // The bypass router matches the exempt prefix, beats the Host router, routes
    // straight to the app service, and carries NO gate (the app's own token gates
    // it) — only the identity-header strip, since no gate vouched for them.
    const bypass = dynamic.http.routers['remo-dep-a-bypass-0'];
    expect(bypass.rule).toBe('Host(`remo.local.hola`) && PathPrefix(`/api/v1/setup/`)');
    expect(bypass.priority).toBeGreaterThan(1);
    expect(bypass.service).toBe('remo-dep-a');
    expect(bypass.middlewares).toEqual(['hola-hsts', 'hola-strip-identity']);
  });

  test('forward-auth protectedBypassPaths emit a shared basicAuth middleware attached only to those routers', async () => {
    const base = routing.generateRule({ deploymentId: 'calibre-dep-a', appName: 'calibre-web', port: 8083 });
    const rule = {
      ...base,
      forwardAuth: {
        name: 'ak-calibre-dep-a',
        outpostUrl: 'http://authentik-server:9000',
        bypassPaths: ['/api/v1/setup/'],
        protectedBypassPaths: ['/opds', '/kobo/'],
        bypassAuthSecret: 'the-raw-shared-secret',
      },
    };
    await routing.activateRoute(rule);

    const dynamic = parseYAML(await storage.readFileAsString('runtime/traefik/dynamic.yml'));

    // The base app router is still gated by the forward-auth middleware.
    expect(dynamic.http.routers['calibre-dep-a'].middlewares).toEqual([
      'hola-hsts',
      'hola-strip-identity',
      'ak-calibre-dep-a',
    ]);

    // The plain (unprotected) bypass router is unaffected — no gate.
    const plainBypass = dynamic.http.routers['calibre-dep-a-bypass-0'];
    expect(plainBypass.rule).toBe('Host(`calibre-web.local.hola`) && PathPrefix(`/api/v1/setup/`)');
    expect(plainBypass.middlewares).toEqual(['hola-hsts', 'hola-strip-identity']);

    // ONE shared basicAuth middleware for the deployment, named off the service.
    const mwName = 'calibre-dep-a-bypass-auth';
    const basicAuth = dynamic.http.middlewares[mwName]?.basicAuth;
    expect(basicAuth).toBeDefined();
    expect(basicAuth.users).toHaveLength(1);
    // Fixed username `hola`; the password half is an htpasswd-format bcrypt hash
    // ($2a$/$2b$/$2x$/$2y$ — the prefixes Traefik's basicAuth recognizes).
    expect(basicAuth.users[0]).toMatch(/^hola:\$2[abxy]\$\d{2}\$.+$/);
    // The verified credential is STRIPPED before the app sees it. Traefik forwards
    // `Authorization` by default, and an app that does its own per-request auth on
    // the exempted path (Calibre-Web OPDS) would reject the platform credential and
    // 401 every caller that just passed the gate.
    expect(basicAuth.removeHeader).toBe(true);

    // Every declared protectedBypassPaths prefix gets its own higher-priority
    // router, matching the same Host && PathPrefix shape as the plain bypass
    // loop, but carrying the shared basicAuth middleware instead of none.
    const protected0 = dynamic.http.routers['calibre-dep-a-protected-bypass-0'];
    expect(protected0.rule).toBe('Host(`calibre-web.local.hola`) && PathPrefix(`/opds`)');
    expect(protected0.priority).toBeGreaterThan(1);
    expect(protected0.service).toBe('calibre-dep-a');
    expect(protected0.middlewares).toEqual(['hola-hsts', mwName, 'hola-strip-identity']);

    const protected1 = dynamic.http.routers['calibre-dep-a-protected-bypass-1'];
    expect(protected1.rule).toBe('Host(`calibre-web.local.hola`) && PathPrefix(`/kobo/`)');
    expect(protected1.middlewares).toEqual(['hola-hsts', mwName, 'hola-strip-identity']);
  });

  test('every router an identity header could ride in on strips client-sent ones — ungated apps included', async () => {
    // An app that logs users in from X-authentik-username believes the header
    // because the request genuinely comes from Traefik. Only the gated router
    // has Authentik set it; on every other app router a client-supplied copy
    // must not survive.
    await routing.activateRoute(routing.generateRule({ deploymentId: 'plain-dep-a', appName: 'plain', port: 80 }));
    const dynamic = parseYAML(await storage.readFileAsString('runtime/traefik/dynamic.yml'));
    expect(dynamic.http.routers['plain-dep-a'].middlewares).toEqual(['hola-hsts', 'hola-strip-identity']);
    const strip = dynamic.http.middlewares['hola-strip-identity'].headers.customRequestHeaders;
    // Traefik deletes a request header whose configured value is empty.
    for (const header of [
      'X-authentik-username',
      'X-authentik-groups',
      'X-authentik-email',
      'X-authentik-name',
      'X-authentik-uid',
      'X-authentik-jwt',
      'X-Hola-Identity-Secret',
    ]) {
      expect(strip[header]).toBe('');
    }
  });

  test('identitySecret is set on the gated router ONLY — after the gate, never on a bypass or outpost router', async () => {
    const base = routing.generateRule({ deploymentId: 'calibre-dep-c', appName: 'calibre-web', port: 8083 });
    const rule = {
      ...base,
      forwardAuth: {
        name: 'ak-calibre-dep-c',
        outpostUrl: 'http://authentik-server:9000',
        bypassPaths: ['/open/'],
        protectedBypassPaths: ['/opds'],
        bypassAuthSecret: 'reader-secret',
        identitySecret: 'the-identity-secret',
      },
    };
    await routing.activateRoute(rule);
    const dynamic = parseYAML(await storage.readFileAsString('runtime/traefik/dynamic.yml'));
    const routers = dynamic.http.routers;

    // Strip first, then the gate sets verified identity, then the secret proves it.
    expect(routers['calibre-dep-c'].middlewares).toEqual([
      'hola-hsts',
      'hola-strip-identity',
      'ak-calibre-dep-c',
      'calibre-dep-c-identity-secret',
    ]);
    expect(dynamic.http.middlewares['calibre-dep-c-identity-secret'].headers.customRequestHeaders).toEqual({
      'X-Hola-Identity-Secret': 'the-identity-secret',
    });

    // No other router references it — a request that skipped the gate must not
    // carry the proof that it passed one.
    for (const name of ['calibre-dep-c-bypass-0', 'calibre-dep-c-protected-bypass-0', 'calibre-dep-c-ak-outpost']) {
      expect(routers[name]?.middlewares ?? []).not.toContain('calibre-dep-c-identity-secret');
    }
  });

  test('a gated app with no identitySecret emits no identity-secret middleware', async () => {
    const base = routing.generateRule({ deploymentId: 'grafana-dep-b', appName: 'grafana', port: 3000 });
    await routing.activateRoute({
      ...base,
      forwardAuth: { name: 'ak-grafana-dep-b', outpostUrl: 'http://authentik-server:9000' },
    });
    const dynamic = parseYAML(await storage.readFileAsString('runtime/traefik/dynamic.yml'));
    expect(Object.keys(dynamic.http.middlewares).some((k) => k.endsWith('-identity-secret'))).toBe(false);
  });

  test('protectedBypassPaths without a secret emits no basicAuth middleware or protected routers (defensive)', async () => {
    // Shouldn't happen in practice (the provisioner always resolves a secret
    // alongside a non-empty protectedBypassPaths), but the renderer must not
    // emit an unauthenticated router if the secret is somehow missing.
    const base = routing.generateRule({ deploymentId: 'calibre-dep-b', appName: 'calibre-web', port: 8083 });
    const rule = {
      ...base,
      forwardAuth: {
        name: 'ak-calibre-dep-b',
        outpostUrl: 'http://authentik-server:9000',
        protectedBypassPaths: ['/opds'],
      },
    };
    await routing.activateRoute(rule);

    const dynamic = parseYAML(await storage.readFileAsString('runtime/traefik/dynamic.yml'));
    expect(dynamic.http.routers['calibre-dep-b-protected-bypass-0']).toBeUndefined();
    expect(dynamic.http.middlewares?.['calibre-dep-b-bypass-auth']).toBeUndefined();
  });

  test('re-activating the same deployment replaces its prior host', async () => {
    await routing.activateRoute(routing.generateRule({ deploymentId: 'dep-a', appName: 'gitea' }));
    await routing.activateRoute(routing.generateRule({ deploymentId: 'dep-a', appName: 'gitea-renamed' }));

    const map = await routing.getRoutingMap();
    expect(map['gitea.local.hola']).toBeUndefined();
    expect(map['gitea-renamed.local.hola']?.deploymentId).toBe('dep-a');
  });

  test('deactivate removes a deployment route', async () => {
    await routing.activateRoute(routing.generateRule({ deploymentId: 'dep-a', appName: 'gitea' }));
    await routing.deactivateRoute('dep-a');
    expect(Object.keys(await routing.getRoutingMap())).toHaveLength(0);
  });

  test('reconcile replaces the entire routing map (restart rebuild)', async () => {
    await routing.activateRoute(routing.generateRule({ deploymentId: 'dep-a', appName: 'gitea' }));

    const fresh = new RealRoutingService(storage, { baseDomain: 'local.hola' });
    await fresh.reconcile([
      fresh.generateRule({ deploymentId: 'dep-b', appName: 'grafana' }),
      fresh.generateRule({ deploymentId: 'dep-c', appName: 'vaultwarden' }),
    ]);

    const map = await fresh.getRoutingMap();
    expect(Object.keys(map).sort()).toEqual(['grafana.local.hola', 'vaultwarden.local.hola']);
    expect(map['gitea.local.hola']).toBeUndefined();
  });

  describe('core routes (platform UI/dashboard/Authentik)', () => {
    test('coreRoutesFromEnv builds UI + dashboard, and Authentik only when SSO is on', () => {
      const base = {
        HOLA_DOMAIN: 'app.example.com',
        TRAEFIK_DASHBOARD_DOMAIN: 'traefik.example.com',
        // F07: the dashboard is only published when it has a credential.
        TRAEFIK_DASHBOARD_PASSWORD: 'dashboard-pw',
        HOLA_AUTHENTIK_DOMAIN: 'auth.example.com',
      };

      // SSO off -> no Authentik route.
      expect(
        coreRoutesFromEnv({ ...base, HOLA_AUTH_MODE: 'none' })
          .map((r) => r.name)
          .sort(),
      ).toEqual(['hola-web', 'traefik-dashboard']);

      // SSO on -> Authentik route added.
      const withAuth = coreRoutesFromEnv({ ...base, HOLA_AUTH_MODE: 'authentik' });
      expect(withAuth.map((r) => r.name).sort()).toEqual(['authentik', 'hola-web', 'traefik-dashboard']);
      expect(withAuth.find((r) => r.name === 'authentik')?.url).toBe('http://authentik-server:9000');

      // Unset hosts are skipped entirely.
      expect(coreRoutesFromEnv({})).toEqual([]);
    });

    // -----------------------------------------------------------------------
    // F07. Setting TRAEFIK_DASHBOARD_DOMAIN used to be the entire opt-in: the
    // router was emitted with TLS and NO middlewares key at all, publishing
    // Traefik's api@internal — every route, service and middleware on the host —
    // to anyone who could resolve that name. Hola's API auth is not on this
    // request path.
    describe('the Traefik dashboard is never published unauthenticated (F07)', () => {
      const HOST = 'traefik.example.com';

      test('a domain with no credential emits NO route at all', () => {
        const routes = coreRoutesFromEnv({ HOLA_DOMAIN: 'app.example.com', TRAEFIK_DASHBOARD_DOMAIN: HOST });
        expect(routes.map((r) => r.name)).toEqual(['hola-web']);
        expect(traefikDashboardStatus({ TRAEFIK_DASHBOARD_DOMAIN: HOST })).toEqual({ state: 'blocked', host: HOST });
      });

      test('a domain with a credential emits the route behind basicAuth', () => {
        // Contains `-`, which bcrypt's alphabet ([./A-Za-z0-9]) lacks, so the hash
        // can never contain it by chance — a bare `pw` matched a random hash about
        // 1 run in 80 (same fix as the rendered-router test below).
        const password = 'plaintext-dashboard-pw';
        const status = traefikDashboardStatus({ TRAEFIK_DASHBOARD_DOMAIN: HOST, TRAEFIK_DASHBOARD_PASSWORD: password });
        expect(status.state).toBe('protected');
        // htpasswd format, default user, and a real bcrypt hash — not the plaintext.
        const [entry] = (status as { users: string[] }).users;
        expect(entry.startsWith('admin:$2')).toBe(true);
        expect(entry).not.toContain(password);
      });

      test('the username is overridable', () => {
        const status = traefikDashboardStatus({
          TRAEFIK_DASHBOARD_DOMAIN: HOST,
          TRAEFIK_DASHBOARD_PASSWORD: 'pw',
          TRAEFIK_DASHBOARD_USER: 'ops',
        });
        expect((status as { users: string[] }).users[0].startsWith('ops:$2')).toBe(true);
      });

      test('no domain is "unconfigured", which is not the same as blocked', () => {
        // The caller warns about `blocked` and says nothing about `unconfigured`;
        // collapsing the two would either nag every dev host or silence the warning.
        expect(traefikDashboardStatus({})).toEqual({ state: 'unconfigured' });
      });

      test('the rendered router carries a basicAuth middleware, and the middleware exists', async () => {
        await routing.emitCoreRoutes(
          coreRoutesFromEnv({
            HOLA_DOMAIN: 'app.example.com',
            TRAEFIK_DASHBOARD_DOMAIN: HOST,
            // Contains `-`, which bcrypt's alphabet ([./A-Za-z0-9]) lacks, so the
            // hash can never contain it by chance — a bare `pw` matched a random
            // hash about 1 run in 80.
            TRAEFIK_DASHBOARD_PASSWORD: 'plaintext-dashboard-pw',
          }),
        );
        const core = parseYAML(await storage.readFileAsString('runtime/traefik/core.yml'));

        expect(core.http.routers['traefik-dashboard'].middlewares).toEqual([
          'hola-core-hsts',
          'traefik-dashboard-auth',
        ]);
        const mw = core.http.middlewares['traefik-dashboard-auth'];
        expect(mw.basicAuth.users[0].startsWith('admin:$2')).toBe(true);
        expect(mw.basicAuth.removeHeader).toBe(true);
        // The plaintext never reaches the file Traefik reads.
        expect(await storage.readFileAsString('runtime/traefik/core.yml')).not.toContain('plaintext-dashboard-pw');

        // The UI route is untouched — this gate is the dashboard's, not everyone's.
        expect(core.http.routers['hola-web'].middlewares).toEqual(['hola-core-hsts']);
      });

      test('a blocked dashboard host stays RESERVED, so no app can claim it', async () => {
        // Emitting no route must not make the name claimable: a host one .env
        // edit away from serving the dashboard would otherwise lose it.
        const reserved = reservedCoreHosts({
          HOLA_DOMAIN: 'app.local.hola',
          TRAEFIK_DASHBOARD_DOMAIN: 'traefik.local.hola',
        });
        expect(reserved.has('traefik.local.hola')).toBe(true);

        const prev = process.env.TRAEFIK_DASHBOARD_DOMAIN;
        process.env.TRAEFIK_DASHBOARD_DOMAIN = 'traefik.local.hola';
        try {
          expect(await routing.checkSubdomain('traefik')).toMatchObject({ available: false, reason: 'reserved' });
        } finally {
          if (prev === undefined) delete process.env.TRAEFIK_DASHBOARD_DOMAIN;
          else process.env.TRAEFIK_DASHBOARD_DOMAIN = prev;
        }
      });
    });

    test('emitCoreRoutes writes deterministic file-provider config', async () => {
      await routing.emitCoreRoutes([
        { name: 'hola-web', host: 'app.example.com', url: 'http://hola-web:80' },
        { name: 'traefik-dashboard', host: 'traefik.example.com', service: 'api@internal' },
      ]);

      const core = parseYAML(await storage.readFileAsString('runtime/traefik/core.yml'));

      // UI router -> its own load-balancer service.
      expect(core.http.routers['hola-web'].rule).toBe('Host(`app.example.com`)');
      expect(core.http.routers['hola-web'].entryPoints).toEqual(['websecure']);
      expect(core.http.routers['hola-web'].tls).toEqual({});
      expect(core.http.services['hola-web'].loadBalancer.servers[0].url).toBe('http://hola-web:80');

      // Dashboard router references the built-in service and emits NO load balancer.
      expect(core.http.routers['traefik-dashboard'].service).toBe('api@internal');
      expect(core.http.services['traefik-dashboard']).toBeUndefined();

      // Deterministic: re-emitting identical input yields identical output.
      const first = await storage.readFileAsString('runtime/traefik/core.yml');
      await routing.emitCoreRoutes([
        { name: 'hola-web', host: 'app.example.com', url: 'http://hola-web:80' },
        { name: 'traefik-dashboard', host: 'traefik.example.com', service: 'api@internal' },
      ]);
      expect(await storage.readFileAsString('runtime/traefik/core.yml')).toBe(first);
    });

    test('wildcard mode stamps the wildcard tls.domains on core routers', async () => {
      const wild = new RealRoutingService(storage, { baseDomain: 'example.com', certResolver: 'le' });
      await wild.emitCoreRoutes([
        { name: 'hola-web', host: 'app.example.com', url: 'http://hola-web:80' },
        { name: 'traefik-dashboard', host: 'traefik.example.com', service: 'api@internal' },
      ]);
      const core = parseYAML(await storage.readFileAsString('runtime/traefik/core.yml'));
      const wildcardTls = { certResolver: 'le', domains: [{ main: 'example.com', sans: ['*.example.com'] }] };
      expect(core.http.routers['hola-web'].tls).toEqual(wildcardTls);
      expect(core.http.routers['traefik-dashboard'].tls).toEqual(wildcardTls);
    });
  });
});
