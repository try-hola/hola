/**
 * Authentik provisioner contract tests (epic #89, PR1).
 *
 * Exercises RealAuthentikProvisionerService against a mocked `fetch`, asserting
 * it speaks the documented Authentik REST endpoints: resolves the default flows,
 * creates an OAuth2 provider with Hola-generated client_id/secret and a strict
 * redirect URI, links an application, returns env under the app's expected names,
 * and tears both down on deprovision. No live Authentik.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { PROVISIONER_PERMISSIONS, RealAuthentikProvisionerService } from '../../services/core/provisioner';
import type { AuthConfig } from '../../config/auth';
import { FakeAuthentikRbac } from '../helpers/fake-authentik-rbac';

const CONFIG: AuthConfig = {
  mode: 'authentik',
  authentikUrl: 'http://authentik-server:9000',
  authentikPublicUrl: 'https://auth.example.com',
  authentikApiToken: 'test-token',
  fetchTimeoutMs: 5000,
  ldapHost: 'authentik-ldap',
  ldapPort: '3389',
  ldapBaseDn: 'dc=hola,dc=internal',
};

interface RecordedCall {
  method: string;
  path: string;
  body?: unknown;
  authorization?: string;
}

let calls: RecordedCall[] = [];
let originalFetch: typeof globalThis.fetch;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** A paginated Authentik list answer: 20 rows a page unless `page_size` asks for more (at most 100). */
function pagedRows(path: string, rows: unknown[]): Response {
  const url = new URL(`http://x${path}`);
  const size = Math.min(Number(url.searchParams.get('page_size') ?? 20), 100);
  const page = Number(url.searchParams.get('page') ?? 1);
  return json({
    pagination: { next: page * size < rows.length ? page + 1 : 0, current: page, count: rows.length },
    results: rows.slice((page - 1) * size, page * size),
  });
}

/** Install a fetch that answers the Authentik endpoints the provisioner calls. */
function installFetch(handler?: (call: RecordedCall) => Response | undefined) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
    const call: RecordedCall = { method, path: url.pathname + url.search, body, authorization };
    calls.push(call);

    const override = handler?.(call);
    if (override) return override;

    // Default happy-path responses.
    if (method === 'GET' && url.pathname.startsWith('/api/v3/flows/instances/')) {
      return json({ pk: `flow-${url.pathname.split('/').slice(-2, -1)[0]}` });
    }
    // Polymorphic property-mappings list (the typed provider/scope endpoint 403s
    // for the scoped token — see resolveScopeMappingPks / issue #144). Default
    // scope mappings carry stable `managed` identifiers.
    if (method === 'GET' && url.pathname === '/api/v3/propertymappings/all/') {
      // A `?managed=` lookup (role-claim idempotency probe) filters by that id;
      // nothing pre-exists in the happy path, so it returns empty -> create.
      if (url.searchParams.has('managed')) return json({ results: [] });
      return json({
        results: [
          { pk: 'scope-openid', managed: 'goauthentik.io/providers/oauth2/scope-openid', scope_name: 'openid' },
          { pk: 'scope-profile', managed: 'goauthentik.io/providers/oauth2/scope-profile', scope_name: 'profile' },
          { pk: 'scope-email', managed: 'goauthentik.io/providers/oauth2/scope-email', scope_name: 'email' },
          { pk: 'mapping-unrelated', managed: 'goauthentik.io/providers/ldap/something', scope_name: undefined },
        ],
      });
    }
    // Create an OAuth2 scope mapping (admin-by-group role claim).
    if (method === 'POST' && url.pathname === '/api/v3/propertymappings/provider/scope/') {
      return json({ pk: 'roleclaim-pk' }, 201);
    }
    // A usable signing keypair exists (Authentik ships a default self-signed one),
    // so the provisioner attaches it for RS256 id_tokens + a populated JWKS.
    if (method === 'GET' && url.pathname === '/api/v3/crypto/certificatekeypairs/') {
      return json({ results: [{ pk: 'signkey-pk', name: 'authentik Self-signed Certificate' }] });
    }
    if (method === 'POST' && url.pathname === '/api/v3/providers/oauth2/') {
      return json({ pk: 42, client_id: body.client_id, client_secret: body.client_secret }, 201);
    }
    if (method === 'POST' && url.pathname === '/api/v3/core/applications/') {
      return json({ pk: 7, slug: body.slug }, 201);
    }
    if (method === 'POST' && url.pathname === '/api/v3/providers/proxy/') {
      return json({ pk: 55 }, 201);
    }
    if (method === 'GET' && url.pathname === '/api/v3/outposts/instances/') {
      return json({ results: [{ pk: 1, name: 'authentik Embedded Outpost', providers: [] }] });
    }
    if (method === 'GET' && url.pathname.startsWith('/api/v3/outposts/instances/')) {
      return json({ pk: 1, providers: [55] });
    }
    if (method === 'POST' && url.pathname === '/api/v3/core/users/') {
      return json({ pk: 88, username: body.username }, 201);
    }
    if (method === 'POST' && /^\/api\/v3\/core\/users\/\d+\/set_password\/$/.test(url.pathname)) {
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && /^\/api\/v3\/rbac\/permissions\/assigned\/users\/\d+\/assign\/$/.test(url.pathname)) {
      return json({});
    }
    if (method === 'PATCH') {
      return json({ pk: 1 });
    }
    if (method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    return new Response('unexpected', { status: 500 });
  }) as typeof globalThis.fetch;
}

const OIDC_INPUT = {
  deploymentId: 'dep-abcdef0123456789',
  appName: 'gitea',
  mode: 'native-oidc' as const,
  host: 'gitea.example.com',
  oidc: {
    redirectPath: '/user/oauth2/authentik/callback',
    scopes: ['openid', 'profile', 'email'],
    env: {
      issuer: 'GITEA_OIDC_ISSUER',
      clientId: 'GITEA_OIDC_CLIENT_ID',
      clientSecret: 'GITEA_OIDC_CLIENT_SECRET',
      redirectUri: 'GITEA_OIDC_REDIRECT',
    },
  },
};

describe('RealAuthentikProvisionerService (REST contract)', () => {
  beforeEach(() => {
    calls = [];
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('native-oidc provision creates a provider + application and returns mapped env', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const result = await svc.provision(OIDC_INPUT);

    // The provider POST carried Hola-generated credentials and a strict redirect URI.
    const providerCall = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/')!;
    expect(providerCall).toBeDefined();
    expect(providerCall.authorization).toBe('Bearer test-token');
    const pbody = providerCall.body as Record<string, unknown>;
    expect(pbody.client_type).toBe('confidential');
    expect(typeof pbody.client_id).toBe('string');
    expect(typeof pbody.client_secret).toBe('string');
    expect(pbody.redirect_uris).toEqual([
      { matching_mode: 'strict', url: 'https://gitea.example.com/user/oauth2/authentik/callback' },
    ]);
    expect(pbody.authorization_flow).toBeTruthy();
    expect(pbody.invalidation_flow).toBeTruthy();

    // A signing key is attached so id_tokens are RS256-signed (populated JWKS) —
    // without it Authentik defaults to HS256 with an empty JWKS and JWKS-verifying
    // OIDC clients (authlib/Hangar) fail id_token validation with KeyError 'keys'.
    expect(pbody.signing_key).toBe('signkey-pk');

    // Scope mappings were resolved from the polymorphic endpoint and attached, so
    // the OIDC client releases openid/profile/email claims (issue #144). The
    // provisioner must NOT hit the typed endpoint the scoped token is denied.
    expect(pbody.property_mappings).toEqual(['scope-openid', 'scope-profile', 'scope-email']);
    expect(calls.some((c) => c.path.startsWith('/api/v3/propertymappings/provider/scope/'))).toBe(false);

    // An application was linked to the provider pk.
    const appCall = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/core/applications/')!;
    expect(appCall).toBeDefined();
    expect((appCall.body as Record<string, unknown>).provider).toBe(42);

    // Returned env is keyed by the app's expected names and matches the generated creds.
    expect(result.env.GITEA_OIDC_CLIENT_ID).toBe(pbody.client_id as string);
    expect(result.env.GITEA_OIDC_CLIENT_SECRET).toBe(pbody.client_secret as string);
    expect(result.env.GITEA_OIDC_REDIRECT).toBe('https://gitea.example.com/user/oauth2/authentik/callback');
    expect(result.env.GITEA_OIDC_ISSUER).toBe(`https://auth.example.com/application/o/${result.ref.applicationSlug}/`);

    // The ref carries what teardown needs.
    expect(result.ref.mode).toBe('native-oidc');
    expect(result.ref.providerPk).toBe(42);
    expect(result.ref.applicationSlug).toBeTruthy();
  });

  test('native-oidc registers extra redirect URIs (host token + non-http scheme) for web+mobile apps', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    // Immich-shaped: web login derives from redirectPath; user-settings carries
    // the ${HOLA_APP_HOST} token; the mobile callback is a custom scheme.
    await svc.provision({
      deploymentId: 'dep-immich0123456789',
      appName: 'immich',
      mode: 'native-oidc' as const,
      host: 'immich.example.com',
      oidc: {
        redirectPath: '/auth/login',
        scopes: ['openid', 'profile', 'email'],
        extraRedirectUris: ['https://${HOLA_APP_HOST}/user-settings', 'app.immich:///oauth-callback'],
      },
    });

    const pbody = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/')!.body as Record<
      string,
      unknown
    >;
    expect(pbody.redirect_uris).toEqual([
      { matching_mode: 'strict', url: 'https://immich.example.com/auth/login' },
      { matching_mode: 'strict', url: 'https://immich.example.com/user-settings' },
      { matching_mode: 'strict', url: 'app.immich:///oauth-callback' },
    ]);
  });

  test('native-oidc provisions an admin-by-group role claim and attaches it to the provider', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.provision({
      deploymentId: 'dep-immich0123456789',
      appName: 'immich',
      mode: 'native-oidc' as const,
      host: 'immich.example.com',
      oidc: {
        redirectPath: '/auth/login',
        scopes: ['openid', 'profile', 'email'],
        roleClaim: { claim: 'immich_role', adminGroup: 'hola-admins', adminValue: 'admin', memberValue: 'user' },
      },
    });

    // A scope mapping was created riding on `profile` (a scope the client already
    // requests), with a group-membership expression and a stable managed id.
    const mapCall = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/propertymappings/provider/scope/')!;
    expect(mapCall).toBeDefined();
    const mb = mapCall.body as Record<string, string>;
    expect(mb.scope_name).toBe('profile');
    expect(mb.managed).toMatch(/^goauthentik\.io\/hola\/.*-roleclaim$/);
    expect(mb.expression).toBe(
      'return {"immich_role": "admin" if ak_is_group_member(request.user, name="hola-admins") else "user"}',
    );

    // Its pk was attached to the provider alongside the standard scope mappings.
    const pbody = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/')!.body as Record<
      string,
      unknown
    >;
    expect(pbody.property_mappings).toEqual(['scope-openid', 'scope-profile', 'scope-email', 'roleclaim-pk']);
  });

  test('native-oidc role claim with shape "array" emits a one-element list (#704)', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.provision({
      deploymentId: 'dep-abs00000123456789',
      appName: 'audiobookshelf',
      mode: 'native-oidc' as const,
      host: 'audiobookshelf.example.com',
      oidc: {
        redirectPath: '/auth/openid/callback',
        scopes: ['openid', 'profile', 'email'],
        roleClaim: { claim: 'abs_groups', adminGroup: 'hola-admins', shape: 'array' },
      },
    });

    const mapCall = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/propertymappings/provider/scope/')!;
    expect(mapCall).toBeDefined();
    // Defaults still apply (admin/user); each is wrapped in a list literal, which is valid Python.
    expect((mapCall.body as Record<string, string>).expression).toBe(
      'return {"abs_groups": ["admin"] if ak_is_group_member(request.user, name="hola-admins") else ["user"]}',
    );
    const pbody = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/')!.body as Record<
      string,
      unknown
    >;
    expect(pbody.property_mappings).toEqual(['scope-openid', 'scope-profile', 'scope-email', 'roleclaim-pk']);
  });

  test('native-oidc role claim with shape "string" emits the same expression as no shape (#704)', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.provision({
      deploymentId: 'dep-immich0123456789',
      appName: 'immich',
      mode: 'native-oidc' as const,
      host: 'immich.example.com',
      oidc: {
        redirectPath: '/auth/login',
        scopes: ['openid', 'profile', 'email'],
        roleClaim: { claim: 'immich_role', adminGroup: 'hola-admins', shape: 'string' },
      },
    });

    const mapCall = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/propertymappings/provider/scope/')!;
    expect((mapCall.body as Record<string, string>).expression).toBe(
      'return {"immich_role": "admin" if ak_is_group_member(request.user, name="hola-admins") else "user"}',
    );
  });

  test('native-oidc role claim rides on a scope the client actually requests (not a hardcoded profile)', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.provision({
      deploymentId: 'dep-app00000123456789',
      appName: 'app',
      mode: 'native-oidc' as const,
      host: 'app.example.com',
      oidc: {
        redirectPath: '/auth/login',
        scopes: ['openid', 'email'], // NO 'profile'
        roleClaim: { claim: 'app_role', adminGroup: 'hola-admins', adminValue: 'admin', memberValue: 'user' },
      },
    });

    // The claim must ride on a REQUESTED scope ('email'), else Authentik drops it.
    const mapCall = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/propertymappings/provider/scope/')!;
    expect((mapCall.body as Record<string, string>).scope_name).toBe('email');
  });

  test('native-oidc reuse re-resolves and reattaches scope mappings (heals a degraded provider)', async () => {
    installFetch((call) => {
      // Existing provider created during a transient scope-listing failure → no mappings.
      if (call.method === 'GET' && call.path === '/api/v3/providers/oauth2/42/') {
        return json({ pk: 42, client_id: 'cid', client_secret: 'sec', property_mappings: [] });
      }
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.provision({
      ...OIDC_INPUT,
      existingRef: { mode: 'native-oidc', providerPk: 42, applicationSlug: 'gitea-dep-abcd' },
    });

    // The reuse PATCH (re)attaches the standard scope mappings even though the
    // provider had none — previously these were never healed on reuse.
    const patch = calls.find((c) => c.method === 'PATCH' && c.path === '/api/v3/providers/oauth2/42/')!;
    expect(patch).toBeDefined();
    const pm = (patch.body as { property_mappings: string[] }).property_mappings;
    expect(pm).toContain('scope-openid');
    expect(pm).toContain('scope-profile');
    expect(pm).toContain('scope-email');
    // Reuse also (re)attaches the signing key, healing a provider first created on
    // Authentik's HS256 default (empty JWKS) before this fix.
    expect((patch.body as { signing_key?: string }).signing_key).toBe('signkey-pk');
  });

  // Authentik 2026.5+ refuses an authorization request whose grant type the provider does not
  // list, and a provider created through the API without the list gets an empty one.
  test('native-oidc creates its provider with the authorization-code and refresh grants', async () => {
    installFetch();
    await new RealAuthentikProvisionerService(CONFIG).provision(OIDC_INPUT);
    const created = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/')!;
    expect((created.body as { grant_types?: string[] }).grant_types).toEqual(['authorization_code', 'refresh_token']);
  });

  test.each([
    ['lacks them', ['implicit'], ['implicit', 'authorization_code', 'refresh_token']],
    ['has them', ['refresh_token', 'authorization_code', 'password'], undefined],
    ['reports no grant types (before 2026.5)', undefined, undefined],
  ] as const)('native-oidc reuse of a provider that %s', async (_, current, patched) => {
    installFetch((call) => {
      if (call.method === 'GET' && call.path === '/api/v3/providers/oauth2/42/') {
        return json({ pk: 42, client_id: 'cid', client_secret: 'sec', property_mappings: [], grant_types: current });
      }
      return undefined;
    });
    await new RealAuthentikProvisionerService(CONFIG).provision({
      ...OIDC_INPUT,
      existingRef: { mode: 'native-oidc', providerPk: 42, applicationSlug: 'gitea-dep-abcd' },
    });
    const patch = calls.find((c) => c.method === 'PATCH' && c.path === '/api/v3/providers/oauth2/42/')!;
    expect((patch.body as { grant_types?: string[] }).grant_types).toEqual(patched as string[] | undefined);
  });

  test('the dashboard client is created with the authorization-code and refresh grants, and healed on reuse', async () => {
    let existing = false;
    installFetch((call) => {
      if (call.method === 'GET' && call.path === '/api/v3/core/applications/hola-dashboard/') {
        return existing ? json({ provider: 42 }) : json({ detail: 'Not found.' }, 404);
      }
      if (call.method === 'GET' && call.path === '/api/v3/providers/oauth2/42/') {
        return json({ pk: 42, client_id: 'dash', client_secret: '', grant_types: ['authorization_code'] });
      }
      return undefined;
    });
    const input = { host: 'app.example.com', redirectPath: '/auth/callback', scopes: ['openid'] };
    await new RealAuthentikProvisionerService(CONFIG).provisionPlatformOidc(input);
    const created = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/')!;
    expect((created.body as { grant_types?: string[] }).grant_types).toEqual(['authorization_code', 'refresh_token']);

    existing = true;
    calls = [];
    await new RealAuthentikProvisionerService(CONFIG).provisionPlatformOidc(input);
    const patch = calls.find((c) => c.method === 'PATCH' && c.path === '/api/v3/providers/oauth2/42/')!;
    expect((patch.body as { grant_types?: string[] }).grant_types).toEqual(['authorization_code', 'refresh_token']);
  });

  test('native-oidc resolves scope mappings by managed id when scope_name is absent', async () => {
    // The polymorphic endpoint doesn't always surface scope_name; the `managed`
    // identifier is the stable fallback (issue #144).
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/propertymappings/all/?page_size='))
        return json({
          results: [
            { pk: 'pk-openid', managed: 'goauthentik.io/providers/oauth2/scope-openid' },
            { pk: 'pk-profile', managed: 'goauthentik.io/providers/oauth2/scope-profile' },
            { pk: 'pk-email', managed: 'goauthentik.io/providers/oauth2/scope-email' },
          ],
        });
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.provision(OIDC_INPUT);

    const pbody = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/')!.body as Record<
      string,
      unknown
    >;
    expect(pbody.property_mappings).toEqual(['pk-openid', 'pk-profile', 'pk-email']);
  });

  test('native-oidc still provisions (with no scope mappings) if listing them fails', async () => {
    // Best-effort: a 403/500 on the list must not abort the whole provision.
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/propertymappings/all/?page_size='))
        return new Response('denied', { status: 403 });
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const result = await svc.provision(OIDC_INPUT);

    const pbody = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/')!.body as Record<
      string,
      unknown
    >;
    expect(pbody.property_mappings).toEqual([]);
    expect(result.ref.providerPk).toBe(42);
  });

  test('native-oidc injects explicit IdP endpoints + static env (Postiz-style apps)', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const result = await svc.provision({
      deploymentId: 'dep-postiz0123456789',
      appName: 'postiz',
      mode: 'native-oidc' as const,
      host: 'postiz.example.com',
      oidc: {
        redirectPath: '/settings',
        scopes: ['openid', 'profile', 'email'],
        env: {
          issuer: 'POSTIZ_OAUTH_URL',
          clientId: 'POSTIZ_OAUTH_CLIENT_ID',
          clientSecret: 'POSTIZ_OAUTH_CLIENT_SECRET',
          authUrl: 'POSTIZ_OAUTH_AUTH_URL',
          tokenUrl: 'POSTIZ_OAUTH_TOKEN_URL',
          userinfoUrl: 'POSTIZ_OAUTH_USERINFO_URL',
        },
        staticEnv: {
          POSTIZ_GENERIC_OAUTH: 'true',
          NEXT_PUBLIC_POSTIZ_OAUTH_DISPLAY_NAME: 'Authentik',
        },
      },
    });

    // Explicit Authentik endpoints (global, not per-application).
    expect(result.env.POSTIZ_OAUTH_AUTH_URL).toBe('https://auth.example.com/application/o/authorize/');
    expect(result.env.POSTIZ_OAUTH_TOKEN_URL).toBe('https://auth.example.com/application/o/token/');
    expect(result.env.POSTIZ_OAUTH_USERINFO_URL).toBe('https://auth.example.com/application/o/userinfo/');
    // Per-app issuer + generated creds.
    expect(result.env.POSTIZ_OAUTH_URL).toBe(`https://auth.example.com/application/o/${result.ref.applicationSlug}/`);
    expect(typeof result.env.POSTIZ_OAUTH_CLIENT_ID).toBe('string');
    expect(typeof result.env.POSTIZ_OAUTH_CLIENT_SECRET).toBe('string');
    // Static literals only present because OIDC was provisioned.
    expect(result.env.POSTIZ_GENERIC_OAUTH).toBe('true');
    expect(result.env.NEXT_PUBLIC_POSTIZ_OAUTH_DISPLAY_NAME).toBe('Authentik');
  });

  test('rolls back the provider if application creation fails', async () => {
    installFetch((call) => {
      if (call.method === 'POST' && call.path === '/api/v3/core/applications/') {
        return new Response('boom', { status: 400 });
      }
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await expect(svc.provision(OIDC_INPUT)).rejects.toThrow();
    // The orphaned provider was deleted.
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/v3/providers/oauth2/42/')).toBe(true);
  });

  test('deprovision deletes the application then the provider', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.deprovision({
      deploymentId: 'dep-abcdef0123456789',
      ref: { mode: 'native-oidc', providerPk: 42, applicationSlug: 'gitea-dep-abcd' },
    });

    const deletes = calls.filter((c) => c.method === 'DELETE').map((c) => c.path);
    expect(deletes).toContain('/api/v3/core/applications/gitea-dep-abcd/');
    expect(deletes).toContain('/api/v3/providers/oauth2/42/');
  });

  test('deprovision tolerates an already-deleted resource (404)', async () => {
    installFetch((call) => (call.method === 'DELETE' ? new Response('gone', { status: 404 }) : undefined));
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await expect(
      svc.deprovision({ deploymentId: 'x', ref: { mode: 'native-oidc', providerPk: 99, applicationSlug: 'gone' } }),
    ).resolves.toBeUndefined();
  });

  const LDAP_INPUT = {
    deploymentId: 'dep-abcdef0123456789',
    appName: 'nextcloud',
    mode: 'native-ldap' as const,
    host: 'nextcloud.example.com',
    ldap: {
      env: {
        host: 'LDAP_HOST',
        port: 'LDAP_PORT',
        bindDn: 'LDAP_BIND_DN',
        bindPassword: 'LDAP_BIND_PW',
        baseDn: 'LDAP_BASE_DN',
      },
    },
  };

  /** The provisioning token finds group hola-ldap-bind (made at start with the admin token). */
  const ldapGroupHandler =
    (opts: { groupExists?: boolean; addUserStatus?: number } = {}) =>
    (call: RecordedCall): Response | undefined => {
      if (call.method === 'GET' && call.path === '/api/v3/core/groups/?name=hola-ldap-bind') {
        return json({ results: opts.groupExists === false ? [] : [{ pk: 'grp-ldap', name: 'hola-ldap-bind' }] });
      }
      if (call.method === 'POST' && call.path === '/api/v3/core/groups/grp-ldap/add_user/') {
        const status = opts.addUserStatus ?? 204;
        return status === 204 ? new Response(null, { status }) : json({ detail: 'denied' }, status);
      }
      return undefined;
    };

  test('native-ldap provision creates a bind service account, sets its password, maps env', async () => {
    installFetch(ldapGroupHandler());
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const result = await svc.provision(LDAP_INPUT);

    // A service-account user was created and given a password.
    const userCall = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/core/users/')!;
    expect(userCall).toBeDefined();
    expect((userCall.body as Record<string, unknown>).type).toBe('service_account');
    expect((userCall.body as Record<string, unknown>).path).toBe('goauthentik.io/outposts/ldap');
    expect(calls.some((c) => c.method === 'POST' && /\/api\/v3\/core\/users\/88\/set_password\/$/.test(c.path))).toBe(
      true,
    );

    // Env mapped onto the app's expected names, with a DN derived from the username.
    expect(result.env.LDAP_HOST).toBe('authentik-ldap');
    expect(result.env.LDAP_PORT).toBe('3389');
    expect(result.env.LDAP_BASE_DN).toBe('dc=hola,dc=internal');
    expect(result.env.LDAP_BIND_DN).toMatch(/^cn=hola-nextcloud-.*,ou=users,dc=hola,dc=internal$/);
    expect(typeof result.env.LDAP_BIND_PW).toBe('string');
    expect(result.ref).toMatchObject({ mode: 'native-ldap', bindAccountPk: 88 });
  });

  test('native-ldap provision gives the bind account directory search by adding it to hola-ldap-bind', async () => {
    installFetch(ldapGroupHandler());
    await new RealAuthentikProvisionerService(CONFIG).provision(LDAP_INPUT);

    const add = calls.find((c) => c.path === '/api/v3/core/groups/grp-ldap/add_user/')!;
    expect(add.body).toEqual({ pk: 88 });
    expect(add.authorization).toBe('Bearer test-token');
    // The group is resolved before the account is created, and nothing is granted directly:
    // the provisioning account holds no right to assign a permission.
    const order = calls.map((c) => `${c.method} ${c.path.split('?')[0]}`);
    expect(order.indexOf('GET /api/v3/core/groups/')).toBeLessThan(order.indexOf('POST /api/v3/core/users/'));
    expect(calls.some((c) => c.path.startsWith('/api/v3/rbac/'))).toBe(false);
  });

  test('native-ldap re-provision reuses the bind account (only resets the password) and keeps it in the group', async () => {
    installFetch(ldapGroupHandler());
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.provision({ ...LDAP_INPUT, existingRef: { mode: 'native-ldap', bindAccountPk: 88 } });

    // No new user created; password re-set on the existing account.
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/v3/core/users/')).toBe(false);
    expect(calls.some((c) => /\/api\/v3\/core\/users\/88\/set_password\/$/.test(c.path))).toBe(true);
    // An account made by an older release (direct grant) joins the group on its next deploy.
    expect(calls.find((c) => c.path === '/api/v3/core/groups/grp-ldap/add_user/')?.body).toEqual({ pk: 88 });
  });

  test('native-ldap fails the deploy, before creating an account, when hola-ldap-bind is missing', async () => {
    installFetch(ldapGroupHandler({ groupExists: false }));
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const err = await svc.provision(LDAP_INPUT).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(err).toBeDefined();
    expect(err!.message).toContain('hola-ldap-bind');
    expect(err!.message).toContain('authentik_providers_ldap.search_full_directory');
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/v3/core/users/')).toBe(false);
  });

  test('native-ldap fails the deploy when the bind account cannot join hola-ldap-bind', async () => {
    installFetch(ldapGroupHandler({ addUserStatus: 403 }));
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const err = await svc.provision(LDAP_INPUT).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(err).toBeDefined();
    expect(err!.message).toMatch(/Could not add LDAP bind account hola-nextcloud-\S+ to the hola-ldap-bind group/);
    expect(err!.message).toContain('failed: 403');
    // No password is set and no env is handed out for an account that cannot search.
    expect(calls.some((c) => /\/set_password\/$/.test(c.path))).toBe(false);

    // The group is looked up again on the next deploy (it may have been replaced).
    calls.length = 0;
    installFetch(ldapGroupHandler());
    await svc.provision({ ...LDAP_INPUT, existingRef: { mode: 'native-ldap', bindAccountPk: 88 } });
    expect(calls.some((c) => c.method === 'GET' && c.path === '/api/v3/core/groups/?name=hola-ldap-bind')).toBe(true);
  });

  test('native-ldap deprovision deletes the bind account', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);
    await svc.deprovision({ deploymentId: 'x', ref: { mode: 'native-ldap', bindAccountPk: 88 } });
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/v3/core/users/88/')).toBe(true);
  });

  test('forward-auth provision creates a proxy provider, app, and binds the outpost', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const result = await svc.provision({
      deploymentId: 'dep-abcdef0123456789',
      appName: 'grafana',
      mode: 'forward-auth',
      host: 'grafana.example.com',
    });

    // Proxy provider created in forward_single mode for the app's host.
    const provCall = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/proxy/')!;
    expect(provCall).toBeDefined();
    expect((provCall.body as Record<string, unknown>).mode).toBe('forward_single');
    expect((provCall.body as Record<string, unknown>).external_host).toBe('https://grafana.example.com');

    // Provider bound to the embedded outpost (PATCH includes its pk).
    const patch = calls.find((c) => c.method === 'PATCH' && c.path.startsWith('/api/v3/outposts/instances/'))!;
    expect(patch).toBeDefined();
    expect((patch.body as { providers: number[] }).providers).toContain(55);

    // Outpost's browser host is pinned to the public Authentik URL, otherwise it
    // defaults to http://0.0.0.0:9000 and forward-auth login redirects 302 to a
    // host the user's browser can't reach.
    const cfg = (patch.body as { config?: Record<string, unknown> }).config;
    expect(cfg?.authentik_host).toBe('https://auth.example.com');
    expect(cfg?.authentik_host_browser).toBe('https://auth.example.com');

    // Returns a middleware descriptor pointing at the internal outpost URL.
    expect(result.middleware?.outpostUrl).toBe('http://authentik-server:9000');
    expect(result.ref).toMatchObject({ mode: 'forward-auth', providerPk: 55, outpostPk: 1 });
  });

  test('forward-auth provision threads a passed-in bypassAuthSecret straight through to the middleware', async () => {
    // The secret is resolved by the CALLER (deployment.ts, from the app's own
    // appEnv) and handed in as ProvisionInput.bypassAuthSecret — the provisioner
    // no longer generates or persists anything of its own, it just passes the
    // plaintext value through to the middleware descriptor routing.ts hashes.
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const result = await svc.provision({
      deploymentId: 'calibre-dep-a',
      appName: 'calibre-web',
      mode: 'forward-auth',
      host: 'calibre-web.example.com',
      forwardAuth: { protectedBypassPaths: ['/opds', '/kobo/'] },
      bypassAuthSecret: 'plaintext-from-app-env',
    });

    expect(result.middleware?.protectedBypassPaths).toEqual(['/opds', '/kobo/']);
    expect(result.middleware?.bypassAuthSecret).toBe('plaintext-from-app-env');

    // Reuse (redeploy/restart) threads it through identically — no rotation, no
    // regeneration, since there's nothing left here to regenerate.
    const again = await svc.provision({
      deploymentId: 'calibre-dep-a',
      appName: 'calibre-web',
      mode: 'forward-auth',
      host: 'calibre-web.example.com',
      existingRef: result.ref,
      forwardAuth: { protectedBypassPaths: ['/opds', '/kobo/'] },
      bypassAuthSecret: 'plaintext-from-app-env',
    });
    expect(again.middleware?.bypassAuthSecret).toBe('plaintext-from-app-env');
  });

  test('forward-auth provision without protectedBypassPaths ignores any bypassAuthSecret passed in', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const result = await svc.provision({
      deploymentId: 'remo-dep-a',
      appName: 'remo',
      mode: 'forward-auth',
      host: 'remo.example.com',
      forwardAuth: { bypassPaths: ['/api/v1/setup/'] },
      // No protectedBypassPaths declared — even if a secret somehow arrived, the
      // middleware must not carry it (routing.ts's fail-closed check keys off
      // protectedBypassPaths being non-empty).
      bypassAuthSecret: 'should-not-appear',
    });

    expect(result.middleware?.bypassAuthSecret).toBeUndefined();
    expect(result.middleware?.protectedBypassPaths).toBeUndefined();
  });

  test('forward-auth provider name uses the full deployment-id suffix, so two installs of the same app do not collide (#346)', async () => {
    const svc = new RealAuthentikProvisionerService(CONFIG);

    // Deployment ids are `<slug>-<8 hex>`; these two are distinct installs of the
    // same app whose random suffixes happen to share a first character. The old
    // `deploymentId.slice(0, 8)` derived the provider name from `<slug>-<first hex
    // char>` — both collapsed to "webtop-a", so Authentik (which enforces unique
    // provider names) rejected the second install with HTTP 400 and tombstoned it
    // as `error` before any container started.
    const nameForProxyPost = async (deploymentId: string): Promise<string> => {
      calls = [];
      installFetch();
      await svc.provision({ deploymentId, appName: 'webtop', mode: 'forward-auth', host: 'webtop.example.com' });
      const post = calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/proxy/')!;
      return (post.body as Record<string, unknown>).name as string;
    };

    const nameA = await nameForProxyPost('webtop-a1111111');
    const nameB = await nameForProxyPost('webtop-a2222222');

    // The whole 8-hex suffix is carried into the name (not the slug + one char).
    expect(nameA).toBe('hola-webtop-a1111111');
    expect(nameB).toBe('hola-webtop-a2222222');
    // ...so the two installs get distinct names — no collision.
    expect(nameA).not.toBe(nameB);
  });

  test('forward-auth reuse resends mode on the PATCH (Authentik rejects a mode-less partial update with 400)', async () => {
    // Authentik's ProxyProviderSerializer validates against attrs.get("mode",
    // ProxyMode.PROXY): a partial update that omits `mode` is validated as PROXY,
    // which then rejects the (empty) internal_host of a forward-auth provider with
    // HTTP 400 — the bug that left every restart of a forward-auth app stuck in
    // `error` before its container was recreated. Fail the PATCH if mode is absent.
    installFetch((call) => {
      if (call.method === 'PATCH' && call.path === '/api/v3/providers/proxy/55/') {
        const mode = (call.body as Record<string, unknown>).mode;
        if (mode !== 'forward_single') {
          return json({ internal_host: ['Internal host cannot be empty when forward auth is disabled.'] }, 400);
        }
        return json({ pk: 55 });
      }
      // Group reconcile on reuse: resolve the existing application, no prior bindings.
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/applications/grafana-dep-abcd/')) {
        return json({ pk: 7 });
      }
      if (call.method === 'GET' && call.path.startsWith('/api/v3/policies/bindings/?target=')) {
        return json({ results: [] });
      }
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const result = await svc.provision({
      deploymentId: 'dep-abcdef0123456789',
      appName: 'grafana',
      mode: 'forward-auth',
      host: 'grafana.example.com',
      existingRef: { mode: 'forward-auth', providerPk: 55, applicationSlug: 'grafana-dep-abcd', outpostPk: 1 },
    });

    // Reuse PATCHed the existing provider with mode + refreshed host (no recreate).
    const patch = calls.find((c) => c.method === 'PATCH' && c.path === '/api/v3/providers/proxy/55/')!;
    expect(patch).toBeDefined();
    expect((patch.body as Record<string, unknown>).mode).toBe('forward_single');
    expect((patch.body as Record<string, unknown>).external_host).toBe('https://grafana.example.com');
    // No new provider was created on the reuse path.
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/v3/providers/proxy/')).toBe(false);
    expect(result.ref).toMatchObject({ mode: 'forward-auth', providerPk: 55 });
  });

  test('forward-auth reuse re-pins the embedded outpost browser host (#137)', async () => {
    // A deployment first provisioned before the host-pinning fix hits the reuse
    // branch on every redeploy. If that branch never touches the outpost, its
    // `config.authentik_host` stays at Authentik's unroutable `0.0.0.0:9000`
    // default and forward-auth login 302s to a dead address. The reuse path must
    // re-bind the provider so the host is re-pinned, healing such deployments.
    installFetch((call) => {
      // Existing outpost still carries the broken default host + already has the
      // provider bound; the reuse re-pin must overwrite the host regardless.
      if (call.method === 'GET' && call.path === '/api/v3/outposts/instances/') {
        return json({
          results: [
            {
              pk: 1,
              name: 'authentik Embedded Outpost',
              providers: [55],
              config: { authentik_host: 'http://0.0.0.0:9000' },
            },
          ],
        });
      }
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.provision({
      deploymentId: 'dep-abcdef0123456789',
      appName: 'grafana',
      mode: 'forward-auth',
      host: 'grafana.example.com',
      existingRef: { mode: 'forward-auth', providerPk: 55, applicationSlug: 'grafana-dep-abcd', outpostPk: 1 },
    });

    // The reuse path PATCHed the outpost, pinning the browser host to the public URL.
    const outpostPatch = calls.find((c) => c.method === 'PATCH' && c.path.startsWith('/api/v3/outposts/instances/'))!;
    expect(outpostPatch).toBeDefined();
    const cfg = outpostPatch.body as { config?: Record<string, unknown>; providers?: number[] };
    expect(cfg.config?.authentik_host).toBe('https://auth.example.com');
    expect(cfg.config?.authentik_host_browser).toBe('https://auth.example.com');
    // Provider stays bound (deduped, not duplicated).
    expect(cfg.providers).toContain(55);
    // Still a reuse — no new provider created.
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/v3/providers/proxy/')).toBe(false);
  });

  test('forward-auth reuse with NO declared groups skips the policy-bindings lookup (scoped token can 403 it)', async () => {
    // The reuse/restart path calls reconcileForwardAuthGroups WITHOUT an
    // applicationPk. `GET /api/v3/policies/bindings/` is forbidden for the
    // least-privilege scoped provisioner token (403). With no groups declared there
    // is nothing to reconcile, so the lookup must be skipped — otherwise a no-groups
    // forward-auth RESTART fails in provisionAuth (the real bug surfaced on a VM).
    installFetch((call) => {
      if (call.method === 'PATCH' && call.path === '/api/v3/providers/proxy/55/') return json({ pk: 55 });
      // Stand in for the scoped token: any binding read/list is forbidden.
      if (call.path.startsWith('/api/v3/policies/bindings/')) return json({ detail: 'permission denied' }, 403);
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    // No forwardAuth.allowedGroups → nothing to reconcile.
    const result = await svc.provision({
      deploymentId: 'dep-abcdef0123456789',
      appName: 'grafana',
      mode: 'forward-auth',
      host: 'grafana-2.example.com',
      existingRef: { mode: 'forward-auth', providerPk: 55, applicationSlug: 'grafana-dep-abcd', outpostPk: 1 },
    });

    // The bindings lookup must never be attempted (it would 403 and fail the deploy).
    expect(calls.some((c) => c.path.startsWith('/api/v3/policies/bindings/'))).toBe(false);
    expect(result.ref).toMatchObject({ mode: 'forward-auth', providerPk: 55 });
  });

  test('forward-auth provision binds the declared groups to the application (access restriction)', async () => {
    const bindings: Array<{ target: unknown; group: unknown }> = [];
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name=')) {
        return json({ results: [] }); // not pre-existing → created
      }
      if (call.method === 'POST' && call.path === '/api/v3/core/groups/') {
        const name = (call.body as { name: string }).name;
        return json({ pk: `grp-${name}` }, 201);
      }
      if (call.method === 'GET' && call.path.startsWith('/api/v3/policies/bindings/?target=')) {
        return json({ results: [] }); // no prior bindings
      }
      if (call.method === 'POST' && call.path === '/api/v3/policies/bindings/') {
        const b = call.body as { target: unknown; group: unknown };
        bindings.push({ target: b.target, group: b.group });
        return json({ pk: `bind-${bindings.length}` }, 201);
      }
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.provision({
      deploymentId: 'dep-abcdef0123456789',
      appName: 'grafana',
      mode: 'forward-auth',
      host: 'grafana.example.com',
      forwardAuth: { allowedGroups: ['finance', 'ops'] },
    });

    // Each declared group was created and bound to the application pk (7), so only
    // their members pass the outpost — not every authenticated user.
    expect(
      calls.some(
        (c) =>
          c.method === 'POST' && c.path === '/api/v3/core/groups/' && (c.body as { name: string }).name === 'finance',
      ),
    ).toBe(true);
    expect(
      calls.some(
        (c) => c.method === 'POST' && c.path === '/api/v3/core/groups/' && (c.body as { name: string }).name === 'ops',
      ),
    ).toBe(true);
    expect(bindings).toEqual([
      { target: 7, group: 'grp-finance' },
      { target: 7, group: 'grp-ops' },
    ]);
  });

  test('forward-auth provision with no declared groups creates no policy bindings (stays open)', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.provision({
      deploymentId: 'dep-abcdef0123456789',
      appName: 'grafana',
      mode: 'forward-auth',
      host: 'grafana.example.com',
    });

    expect(calls.some((c) => c.path.startsWith('/api/v3/policies/bindings/'))).toBe(false);
  });

  test('forward-auth provision fails closed when the group restriction cannot be applied', async () => {
    installFetch((call) => {
      // Group lookup succeeds, but binding the policy fails — must not ship open.
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'grp-finance' }] });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/policies/bindings/?target='))
        return json({ results: [] });
      if (call.method === 'POST' && call.path === '/api/v3/policies/bindings/')
        return new Response('boom', { status: 500 });
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await expect(
      svc.provision({
        deploymentId: 'dep-abcdef0123456789',
        appName: 'grafana',
        mode: 'forward-auth',
        host: 'grafana.example.com',
        forwardAuth: { allowedGroups: ['finance'] },
      }),
    ).rejects.toThrow();

    // The half-provisioned app + provider were torn down rather than left open.
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/v3/providers/proxy/55/')).toBe(true);
    expect(calls.some((c) => c.method === 'DELETE' && c.path.startsWith('/api/v3/core/applications/'))).toBe(true);
  });

  test('a 403 on the policy bindings (token lacks the permissions) fails with an actionable error and rolls back', async () => {
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'grp-finance' }] });
      if (call.path.startsWith('/api/v3/policies/bindings/')) return json({ detail: 'permission denied' }, 403);
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const error = await svc
      .provision({
        deploymentId: 'dep-abcdef0123456789',
        appName: 'grafana',
        mode: 'forward-auth',
        host: 'grafana.example.com',
        forwardAuth: { allowedGroups: ['finance'] },
      })
      .then(
        () => undefined,
        (e: Error) => e,
      );

    // The recorded job error says WHY: status, endpoint, account and the missing permissions.
    expect(error).toBeDefined();
    expect(error!.message).toContain('failed to apply forward-auth group restriction');
    expect(error!.message).toContain('GET /api/v3/policies/bindings/');
    expect(error!.message).toContain('403');
    expect(error!.message).toContain('HOLA_AUTHENTIK_API_TOKEN');
    for (const perm of ['view_policybinding', 'add_policybinding', 'delete_policybinding']) {
      expect(error!.message).toContain(`authentik_policies.${perm}`);
    }
    // Still fails closed.
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/v3/providers/proxy/55/')).toBe(true);
  });

  test('a non-403 binding failure keeps the HTTP status and endpoint in the job error', async () => {
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'grp-finance' }] });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/policies/bindings/?target='))
        return json({ results: [] });
      if (call.method === 'POST' && call.path === '/api/v3/policies/bindings/')
        return new Response('boom', { status: 500 });
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);
    await expect(
      svc.provision({
        deploymentId: 'dep-abcdef0123456789',
        appName: 'grafana',
        mode: 'forward-auth',
        host: 'grafana.example.com',
        forwardAuth: { allowedGroups: ['finance'] },
      }),
    ).rejects.toThrow('POST /api/v3/policies/bindings/ failed: 500');
  });

  test('a 403 unbinding a group no longer declared is also actionable', async () => {
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'grp-new' }] });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/policies/bindings/?target=')) {
        return json({
          results: [
            { pk: 'bind-old', group: 'grp-old' },
            { pk: 'bind-new', group: 'grp-new' },
          ],
        });
      }
      if (call.method === 'DELETE' && call.path === '/api/v3/policies/bindings/bind-old/')
        return json({ detail: 'denied' }, 403);
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);
    await expect(
      svc.provision({
        deploymentId: 'dep-abcdef0123456789',
        appName: 'grafana',
        mode: 'forward-auth',
        host: 'grafana.example.com',
        forwardAuth: { allowedGroups: ['new'] },
      }),
    ).rejects.toThrow('authentik_policies.delete_policybinding');
  });

  test('group bindings past the first page are seen: a bound group is not bound again, a stale one is removed', async () => {
    const others = Array.from({ length: 120 }, (_, i) => ({ pk: `bind-user-${i}`, group: null }));
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'grp-finance' }] });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/policies/bindings/?target='))
        return pagedRows(call.path, [
          ...others,
          { pk: 'bind-finance', group: 'grp-finance' },
          { pk: 'bind-stale', group: 'grp-stale' },
        ]);
      if (call.method === 'DELETE' && call.path.startsWith('/api/v3/policies/bindings/'))
        return new Response(null, { status: 204 });
      return undefined;
    });
    await new RealAuthentikProvisionerService(CONFIG).provision({
      deploymentId: 'dep-abcdef0123456789',
      appName: 'grafana',
      mode: 'forward-auth',
      host: 'grafana.example.com',
      forwardAuth: { allowedGroups: ['finance'] },
    });
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/v3/policies/bindings/')).toBe(false);
    expect(
      calls.filter((c) => c.method === 'DELETE' && c.path.startsWith('/api/v3/policies/bindings/')).map((c) => c.path),
    ).toEqual(['/api/v3/policies/bindings/bind-stale/']);
  });

  test('the embedded outpost is found by its name, also past the first page and among other outposts', async () => {
    const outposts = [
      ...Array.from({ length: 110 }, (_, i) => ({ pk: 500 + i, name: `aaa-outpost-${i}`, providers: [] })),
      { pk: 1, name: 'authentik Embedded Outpost', providers: [] },
    ];
    installFetch((call) => {
      // As if the name filter were not honored: the provisioner must read on and match the name itself.
      if (call.method === 'GET' && call.path.startsWith('/api/v3/outposts/instances/?'))
        return pagedRows(call.path, outposts);
      return undefined;
    });
    await new RealAuthentikProvisionerService(CONFIG).provision({
      deploymentId: 'dep-abcdef0123456789',
      appName: 'grafana',
      mode: 'forward-auth',
      host: 'grafana.example.com',
    });
    const patches = calls.filter((c) => c.method === 'PATCH' && c.path.startsWith('/api/v3/outposts/instances/'));
    expect(patches.map((c) => c.path)).toEqual(['/api/v3/outposts/instances/1/']);
  });

  test('forward-auth deprovision detaches the outpost then deletes app + provider', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.deprovision({
      deploymentId: 'x',
      ref: { mode: 'forward-auth', providerPk: 55, applicationSlug: 'grafana-x', outpostPk: 1 },
    });

    // Outpost PATCHed to drop the provider, then both resources deleted.
    expect(calls.some((c) => c.method === 'PATCH' && c.path === '/api/v3/outposts/instances/1/')).toBe(true);
    const deletes = calls.filter((c) => c.method === 'DELETE').map((c) => c.path);
    expect(deletes).toContain('/api/v3/core/applications/grafana-x/');
    expect(deletes).toContain('/api/v3/providers/proxy/55/');
  });

  // ---- #346 Defect 2: best-effort deprovision by deterministic name ----------
  // When provisioning throws before a ref is persisted, uninstall passes only the
  // app name + declared mode (no ref). The backend must reconstruct the object
  // names and clean up the orphan, so it isn't stranded forever.

  test('forward-auth deprovision-by-name cleans up an orphan when no ref was persisted (#346)', async () => {
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/providers/proxy/?name__iexact=')) {
        return json({ results: [{ pk: 55, name: 'hola-webtop-1c3379a4' }] });
      }
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    // No `ref` — mirrors a deploy whose provisioning threw before persisting one.
    await svc.deprovision({ deploymentId: 'webtop-1c3379a4', appName: 'webtop', mode: 'forward-auth' });

    // Located the orphan by its deterministic name, detached it from the embedded
    // outpost, then deleted the application (by slug) and the provider.
    expect(
      calls.some(
        (c) =>
          c.method === 'GET' &&
          c.path === '/api/v3/providers/proxy/?name__iexact=hola-webtop-1c3379a4&page_size=100&page=1',
      ),
    ).toBe(true);
    expect(calls.some((c) => c.method === 'PATCH' && c.path === '/api/v3/outposts/instances/1/')).toBe(true);
    const deletes = calls.filter((c) => c.method === 'DELETE').map((c) => c.path);
    expect(deletes).toContain('/api/v3/core/applications/hola-webtop-1c3379a4/');
    expect(deletes).toContain('/api/v3/providers/proxy/55/');
  });

  test('native-oidc deprovision-by-name deletes the app + provider by deterministic name (#346)', async () => {
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/providers/oauth2/?name=')) {
        return json({ results: [{ pk: 42, name: 'hola-gitea-abcd0000' }] });
      }
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.deprovision({ deploymentId: 'gitea-abcd0000', appName: 'gitea', mode: 'native-oidc' });

    const deletes = calls.filter((c) => c.method === 'DELETE').map((c) => c.path);
    expect(deletes).toContain('/api/v3/core/applications/hola-gitea-abcd0000/');
    expect(deletes).toContain('/api/v3/providers/oauth2/42/');
  });

  /**
   * A provider list as Authentik answers it: name-ordered, 20 rows a page unless `page_size`
   * asks for more (at most 100), and a filter the endpoint does not declare is IGNORED, so
   * the whole list comes back. `declared` is the one name filter the endpoint has.
   */
  const providerList = (url: URL, rows: Array<{ pk: number; name: string }>, declared: string) => {
    const value = url.searchParams.get(declared);
    const matched =
      value === null
        ? rows
        : rows.filter((r) =>
            declared.endsWith('__iexact') ? r.name.toLowerCase() === value.toLowerCase() : r.name === value,
          );
    const size = Math.min(Number(url.searchParams.get('page_size') ?? 20), 100);
    const page = Number(url.searchParams.get('page') ?? 1);
    return json({
      pagination: { next: page * size < matched.length ? page + 1 : 0, current: page, count: matched.length },
      results: matched.slice((page - 1) * size, page * size),
    });
  };
  const manyProviders = (target: { pk: number; name: string }, before = 130) => [
    ...Array.from({ length: before }, (_, i) => ({
      pk: 1000 + i,
      name: `aaa-unrelated-${String(i).padStart(3, '0')}`,
    })),
    target,
  ];

  test('native-oidc deprovision-by-name finds its provider among more than 20 (the OAuth2 list declares `name`, not `name__iexact`)', async () => {
    const rows = manyProviders({ pk: 42, name: 'hola-gitea-abcd0000' }, 25);
    installFetch((call) => {
      const url = new URL(`http://x${call.path}`);
      if (call.method === 'GET' && url.pathname === '/api/v3/providers/oauth2/') return providerList(url, rows, 'name');
      return undefined;
    });
    await new RealAuthentikProvisionerService(CONFIG).deprovision({
      deploymentId: 'gitea-abcd0000',
      appName: 'gitea',
      mode: 'native-oidc',
    });
    const lists = calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/v3/providers/oauth2/?'));
    expect(lists.map((c) => c.path)).toEqual([
      '/api/v3/providers/oauth2/?name=hola-gitea-abcd0000&page_size=100&page=1',
    ]);
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/v3/providers/oauth2/42/')).toBe(true);
  });

  test('the old undeclared `name__iexact` on the OAuth2 list returns an unrelated first page', async () => {
    // What the previous request met: the filter ignored, the first 20 rows, none of them the target.
    const rows = manyProviders({ pk: 42, name: 'hola-gitea-abcd0000' }, 25);
    const old = await providerList(
      new URL('http://x/api/v3/providers/oauth2/?name__iexact=hola-gitea-abcd0000'),
      rows,
      'name',
    ).json();
    expect(old.results).toHaveLength(20);
    expect(old.results.some((r: { name: string }) => r.name === 'hola-gitea-abcd0000')).toBe(false);
  });

  test('a provider is found on a later page when the list comes back unfiltered, and the name is matched ignoring case', async () => {
    const rows = manyProviders({ pk: 55, name: 'Hola-Webtop-1C3379A4' });
    installFetch((call) => {
      const url = new URL(`http://x${call.path}`);
      // An Authentik that did not honor the filter at all: every page must be read and matched here.
      if (call.method === 'GET' && url.pathname === '/api/v3/providers/proxy/')
        return providerList(url, rows, 'unused');
      return undefined;
    });
    await new RealAuthentikProvisionerService(CONFIG).deprovision({
      deploymentId: 'webtop-1c3379a4',
      appName: 'webtop',
      mode: 'forward-auth',
    });
    expect(
      calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/v3/providers/proxy/?')).map((c) => c.path),
    ).toEqual([
      '/api/v3/providers/proxy/?name__iexact=hola-webtop-1c3379a4&page_size=100&page=1',
      '/api/v3/providers/proxy/?name__iexact=hola-webtop-1c3379a4&page_size=100&page=2',
    ]);
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/v3/providers/proxy/55/')).toBe(true);
    expect(calls.some((c) => c.method === 'DELETE' && c.path.startsWith('/api/v3/providers/proxy/1'))).toBe(false);
  });

  test('native-ldap deprovision-by-name deletes the bind account by username (#346)', async () => {
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/users/?username=')) {
        return json({ results: [{ pk: 88, username: 'hola-nextcloud-abcd0000-ldap' }] });
      }
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.deprovision({ deploymentId: 'nextcloud-abcd0000', appName: 'nextcloud', mode: 'native-ldap' });

    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/v3/core/users/88/')).toBe(true);
  });

  test('deprovision-by-name tolerates a missing orphan (provider not found) and still clears the app', async () => {
    installFetch((call) => {
      // No provider matches the name — the orphan hunt finds nothing to delete,
      // but must not throw and must still attempt the application slug.
      if (call.method === 'GET' && call.path.startsWith('/api/v3/providers/proxy/?name__iexact=')) {
        return json({ results: [] });
      }
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.deprovision({ deploymentId: 'webtop-1c3379a4', appName: 'webtop', mode: 'forward-auth' });

    expect(
      calls.some((c) => c.method === 'DELETE' && c.path === '/api/v3/core/applications/hola-webtop-1c3379a4/'),
    ).toBe(true);
    // No provider pk resolved → no provider DELETE, no outpost detach.
    expect(calls.some((c) => c.method === 'DELETE' && c.path.startsWith('/api/v3/providers/proxy/'))).toBe(false);
    expect(calls.some((c) => c.method === 'PATCH' && c.path.startsWith('/api/v3/outposts/instances/'))).toBe(false);
  });

  test('deprovision with neither a ref nor app/mode is a no-op (no orphan hunt)', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.deprovision({ deploymentId: 'x' });

    expect(calls.length).toBe(0);
  });
});

describe('RealAuthentikProvisionerService — scoped-token bootstrap', () => {
  const BOOTSTRAP_CONFIG: AuthConfig = {
    ...CONFIG,
    authentikApiToken: undefined,
    authentikBootstrapToken: 'admin-tok',
  };
  let bootCalls: Array<{ method: string; path: string; auth?: string; body?: Record<string, unknown> }>;
  let rbac: FakeAuthentikRbac;
  let tokenCreated: boolean;
  let serviceAccountExists: boolean;

  beforeEach(() => {
    bootCalls = [];
    rbac = new FakeAuthentikRbac('admin-tok');
    rbac.tokenUsers.set('scoped-key-xyz', 9);
    tokenCreated = false;
    serviceAccountExists = false;
    originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      bootCalls.push({ method, path: url.pathname, auth, body });

      if (method === 'GET' && url.pathname === '/api/v3/core/users/' && url.searchParams.has('username')) {
        return json({ results: serviceAccountExists ? [{ pk: 9 }] : [] });
      }
      if (method === 'POST' && url.pathname === '/api/v3/core/users/service_account/') {
        serviceAccountExists = true;
        return json({ user_pk: 9, username: 'hola-provisioner' }, 201);
      }
      const fromRbac = rbac.answer(method, url, body, auth);
      if (fromRbac) return fromRbac;
      if (method === 'GET' && url.pathname === '/api/v3/core/tokens/hola-provisioner-token/view_key/') {
        return tokenCreated ? json({ key: 'scoped-key-xyz' }) : new Response('gone', { status: 404 });
      }
      if (method === 'POST' && url.pathname === '/api/v3/core/tokens/') {
        tokenCreated = true;
        return json({ pk: 1 }, 201);
      }
      // OIDC provisioning calls (should use the scoped token):
      if (method === 'GET' && url.pathname.startsWith('/api/v3/flows/instances/')) return json({ pk: 'flow' });
      if (method === 'GET' && url.pathname === '/api/v3/propertymappings/all/')
        return json({
          results: [{ pk: 'm', managed: 'goauthentik.io/providers/oauth2/scope-openid', scope_name: 'openid' }],
        });
      if (method === 'POST' && url.pathname === '/api/v3/providers/oauth2/')
        return json({ pk: 1, client_id: body.client_id, client_secret: body.client_secret }, 201);
      if (method === 'POST' && url.pathname === '/api/v3/core/applications/') return json({ pk: 2 }, 201);
      return new Response('unexpected', { status: 500 });
    }) as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('mints a scoped token from the bootstrap token, then provisions with the scoped token', async () => {
    const svc = new RealAuthentikProvisionerService(BOOTSTRAP_CONFIG);
    const result = await svc.provision(OIDC_INPUT);

    // Bootstrap ran with the ADMIN token: ensure SA, the role, its grant, the group, membership, the token.
    const boot = bootCalls.filter((c) => c.method === 'POST' && c.path !== '/api/v3/providers/oauth2/');
    expect(boot.map((c) => c.path)).toEqual([
      '/api/v3/core/users/service_account/',
      '/api/v3/rbac/roles/',
      '/api/v3/rbac/permissions/assigned_by_roles/role-1/assign/',
      '/api/v3/core/groups/',
      '/api/v3/core/groups/group-1/add_user/',
      '/api/v3/core/tokens/',
      '/api/v3/core/applications/',
    ]);
    expect(boot.slice(0, 6).every((c) => c.auth === 'Bearer admin-tok')).toBe(true);

    // The actual provisioning calls used the SCOPED token, not the admin token.
    const providerCall = bootCalls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/')!;
    expect(providerCall.auth).toBe('Bearer scoped-key-xyz');
    expect(result.ref.providerPk).toBe(1);

    // A second provision reuses the cached scoped token (no second bootstrap).
    bootCalls.length = 0;
    await svc.provision({ ...OIDC_INPUT, deploymentId: 'dep-second-0002' });
    expect(bootCalls.some((c) => c.path === '/api/v3/core/users/service_account/')).toBe(false);
    expect(bootCalls.some((c) => c.path.startsWith('/api/v3/rbac/'))).toBe(false);
    expect(bootCalls.find((c) => c.path === '/api/v3/providers/oauth2/')!.auth).toBe('Bearer scoped-key-xyz');
  });

  test('the account holds the permission set through group hola-provisioner and its role, never by direct grant', async () => {
    await new RealAuthentikProvisionerService(BOOTSTRAP_CONFIG).provision(OIDC_INPUT);

    const role = rbac.roleByName('hola-provisioner')!;
    expect([...role.permissions].sort()).toEqual([...PROVISIONER_PERMISSIONS].sort());
    const group = rbac.groupByName('hola-provisioner')!;
    expect(group.roles).toEqual([role.uuid]);
    expect(group.users).toEqual([9]);
    expect(rbac.calls.find((c) => c.method === 'POST' && c.path === '/api/v3/core/groups/')!.body).toEqual({
      name: 'hola-provisioner',
      roles: [role.uuid],
    });
    expect(rbac.calls.find((c) => c.path.endsWith('/add_user/'))!.body).toEqual({ pk: 9 });
    for (const perm of PROVISIONER_PERMISSIONS) expect(rbac.permissionsOf(9).has(perm)).toBe(true);
    // The endpoint Authentik 2025.12 removed is never called, and neither is the
    // role endpoint 2025.12 added (membership goes through the group, on every version).
    expect(bootCalls.some((c) => c.path.includes('/assigned_by_users/'))).toBe(false);
    expect(bootCalls.some((c) => /\/rbac\/roles\/[^/]+\/add_user\//.test(c.path))).toBe(false);
  });

  test('the permission set grants nothing about permissions themselves', () => {
    // assign_user_permissions was removed by Authentik 2026.2; the account no longer
    // grants anything (LDAP bind accounts join a group instead).
    for (const perm of PROVISIONER_PERMISSIONS) {
      expect(perm).toMatch(/^[a-z0-9_]+\.[a-z0-9_]+$/);
      expect(perm.startsWith('authentik_rbac.')).toBe(false);
      expect(perm).not.toMatch(/\.(un)?assign_/);
    }
    expect(PROVISIONER_PERMISSIONS).toContain('authentik_core.add_user_to_group');
    expect(new Set(PROVISIONER_PERMISSIONS).size).toBe(PROVISIONER_PERMISSIONS.length);
  });

  test('a restart converges without creating anything again', async () => {
    await new RealAuthentikProvisionerService(BOOTSTRAP_CONFIG).provision(OIDC_INPUT);
    const before = rbac.writes().length;

    // A new process against the same Authentik.
    await new RealAuthentikProvisionerService(BOOTSTRAP_CONFIG).provision({ ...OIDC_INPUT, deploymentId: 'dep-2' });

    const again = rbac.writes().slice(before);
    // Nothing is written: the role already holds the set, and the group and membership exist.
    expect(again.map((c) => `${c.method} ${c.path}`)).toEqual([]);
    expect(rbac.roles.size).toBe(1);
    expect(rbac.groups.size).toBe(1);
    expect(rbac.groupByName('hola-provisioner')!.users).toEqual([9]);
  });

  test('an upgraded install keeps its migrated role and gains the named role', async () => {
    // What a 0.10 install looks like after Authentik 2025.12 migrated the direct
    // grant: the account and its token exist, and it holds ak-migrated-role--user-9.
    serviceAccountExists = true;
    tokenCreated = true;
    const migrated = rbac.addRole('ak-migrated-role--user-9', ['authentik_core.add_application']);
    rbac.userRoles.set(9, [migrated.uuid]);

    await new RealAuthentikProvisionerService(BOOTSTRAP_CONFIG).provision(OIDC_INPUT);

    // Left alone (design decision D5): still there, still the account's, unchanged.
    expect(rbac.roles.get(migrated.uuid)).toBeDefined();
    expect(rbac.userRoles.get(9)).toEqual([migrated.uuid]);
    expect([...migrated.permissions]).toEqual(['authentik_core.add_application']);
    expect(rbac.writes().some((c) => c.path.includes(migrated.uuid))).toBe(false);
    // And the account now holds the full set through the named role.
    for (const perm of PROVISIONER_PERMISSIONS) expect(rbac.permissionsOf(9).has(perm)).toBe(true);
    expect(bootCalls.some((c) => c.path === '/api/v3/core/users/service_account/')).toBe(false);
  });

  test('finishes an earlier partial run: the role exists, the group does not', async () => {
    const role = rbac.addRole('hola-provisioner');
    await new RealAuthentikProvisionerService(BOOTSTRAP_CONFIG).provision(OIDC_INPUT);
    expect(rbac.roles.size).toBe(1);
    expect(rbac.groupByName('hola-provisioner')!.roles).toEqual([role.uuid]);
    expect(rbac.groupByName('hola-provisioner')!.users).toEqual([9]);
  });

  test('a group that lost the role gets it back, keeping the roles an operator added', async () => {
    const role = rbac.addRole('hola-provisioner');
    const other = rbac.addRole('operator-extra');
    rbac.addGroup('hola-provisioner', [other.uuid], [9]);

    await new RealAuthentikProvisionerService(BOOTSTRAP_CONFIG).provision(OIDC_INPUT);

    const patch = rbac.calls.find((c) => c.method === 'PATCH')!;
    expect(patch.body).toEqual({ roles: [other.uuid, role.uuid] });
    expect(rbac.groupByName('hola-provisioner')!.users).toEqual([9]);
    expect(rbac.calls.some((c) => c.path.endsWith('/add_user/'))).toBe(false);
  });

  test('a failed grant fails the bootstrap, and a later call retries it', async () => {
    rbac.failures.set('POST /api/v3/rbac/permissions/assigned_by_roles/role-1/assign/', [400]);
    const svc = new RealAuthentikProvisionerService(BOOTSTRAP_CONFIG);
    await expect(svc.provision(OIDC_INPUT)).rejects.toThrow(/assigned_by_roles\/role-1\/assign\/ failed: 400/);

    await svc.provision(OIDC_INPUT);
    expect(rbac.calls.filter((c) => c.path.endsWith('/assign/')).length).toBeGreaterThan(1);
    for (const perm of PROVISIONER_PERMISSIONS) expect(rbac.permissionsOf(9).has(perm)).toBe(true);
  });

  test('the assigned permission set covers every policy-binding call the group restriction makes', async () => {
    const svc = new RealAuthentikProvisionerService(BOOTSTRAP_CONFIG);
    await svc.provision(OIDC_INPUT);
    const assign = bootCalls.find((c) => c.path === '/api/v3/rbac/permissions/assigned_by_roles/role-1/assign/')!;
    const perms = assign.body!.permissions as string[];
    // GET list, POST bind, DELETE unbind on /api/v3/policies/bindings/.
    expect(perms).toContain('authentik_policies.view_policybinding');
    expect(perms).toContain('authentik_policies.add_policybinding');
    expect(perms).toContain('authentik_policies.delete_policybinding');
    // Least privilege: bindings are never PATCHed.
    expect(perms).not.toContain('authentik_policies.change_policybinding');
  });

  test('ensureAdminGroup creates the group and seeds all superusers', async () => {
    let created = false;
    let patchedUsers: number[] | undefined;
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name=')) {
        return created ? json({ results: [{ pk: 'g1', users: [] }] }) : json({ results: [] });
      }
      if (call.method === 'POST' && call.path === '/api/v3/core/groups/') {
        created = true;
        return json({ pk: 'g1', users: [] }, 201);
      }
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/users/?is_superuser=true')) {
        return json({ results: [{ pk: 7 }, { pk: 9 }] });
      }
      if (call.method === 'PATCH' && call.path === '/api/v3/core/groups/g1/') {
        patchedUsers = (call.body as { users: number[] }).users;
        return json({ pk: 'g1' });
      }
      return undefined;
    });

    const svc = new RealAuthentikProvisionerService(CONFIG);
    await svc.ensureAdminGroup('hola-admins');

    // Group was created, then PATCHed to contain both superusers.
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/v3/core/groups/')).toBe(true);
    expect(patchedUsers).toEqual([7, 9]);
  });

  test('ensureAdminGroup seeds every superuser, including those past the first page', async () => {
    let patchedUsers: number[] | undefined;
    const supers = Array.from({ length: 130 }, (_, i) => ({ pk: 1000 + i }));
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'g1', users: [] }] });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/users/?is_superuser=true'))
        return pagedRows(call.path, supers);
      if (call.method === 'PATCH' && call.path === '/api/v3/core/groups/g1/') {
        patchedUsers = (call.body as { users: number[] }).users;
        return json({ pk: 'g1' });
      }
      return undefined;
    });
    await new RealAuthentikProvisionerService(CONFIG).ensureAdminGroup('hola-admins');
    expect(patchedUsers).toEqual(supers.map((u) => u.pk));
  });

  test('ensureAdminGroup is best-effort: a backend error does not throw', async () => {
    installFetch((call) => {
      if (call.path.startsWith('/api/v3/core/groups/')) return new Response('boom', { status: 500 });
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);
    await expect(svc.ensureAdminGroup('hola-admins')).resolves.toBeUndefined();
  });

  test('ensureBootstrapAdmin creates the user, adds it to the group, returns a recovery link', async () => {
    let patchedGroupUsers: number[] | undefined;
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/users/?email=')) return json({ results: [] });
      if (call.method === 'POST' && call.path === '/api/v3/core/users/')
        return json({ pk: 101, last_login: null }, 201);
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'g1', users: [] }] });
      if (call.method === 'PATCH' && call.path === '/api/v3/core/groups/g1/') {
        patchedGroupUsers = (call.body as { users: number[] }).users;
        return json({ pk: 'g1' });
      }
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/instances/?designation=recovery'))
        return json({ results: [{ pk: 'recovery-flow' }] });
      // Self-heal check: the flow already ends with a user_login stage → no repair.
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/bindings/?target=recovery-flow'))
        return json({
          results: [
            { pk: 'b0', order: 0, stage_obj: { component: 'ak-stage-prompt-form' } },
            { pk: 'b1', order: 1, stage_obj: { component: 'ak-stage-user-write-form' } },
            { pk: 'b2', order: 2, stage_obj: { component: 'ak-stage-user-login-form' } },
          ],
        });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/brands/'))
        return json({ results: [{ brand_uuid: 'b1', flow_recovery: null }] });
      if (call.method === 'POST' && call.path === '/api/v3/core/users/101/recovery/')
        return json({ link: 'https://auth.example.com/recovery/abc' });
      return undefined;
    });
    calls.length = 0;

    const svc = new RealAuthentikProvisionerService({ ...CONFIG, adminEmail: 'me@example.com' });
    const result = await svc.ensureBootstrapAdmin('hola-admins');

    expect(result.created).toBe(true);
    // The link points at the recovery flow, with a `next` that lands the operator
    // on the dashboard (not Authentik's "My applications") once they're signed in.
    const link = new URL(result.recoveryLink!);
    expect(link.origin + link.pathname).toBe('https://auth.example.com/recovery/abc');
    expect(link.searchParams.get('next')).toBe('/application/launch/hola-dashboard/');
    expect(patchedGroupUsers).toEqual([101]);
    // Bound a recovery flow to the default brand so /recovery/ works.
    expect(calls.some((c) => c.method === 'PATCH' && c.path === '/api/v3/core/brands/b1/')).toBe(true);
  });

  test('ensureBootstrapAdmin retries the recovery mint until the flow blueprint lands', async () => {
    // On a fresh Authentik boot the recovery-flow blueprint is applied a little
    // after the API starts answering, so the flow query is empty at first.
    let flowQueries = 0;
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/users/?email=')) return json({ results: [] });
      if (call.method === 'POST' && call.path === '/api/v3/core/users/')
        return json({ pk: 101, last_login: null }, 201);
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'g1', users: [] }] });
      if (call.method === 'PATCH' && call.path === '/api/v3/core/groups/g1/') return json({ pk: 'g1' });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/instances/?designation=recovery')) {
        flowQueries += 1;
        return json({ results: flowQueries >= 3 ? [{ pk: 'recovery-flow' }] : [] }); // empty until the 3rd poll
      }
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/bindings/?target=recovery-flow'))
        return json({
          results: [
            { pk: 'b0', order: 0, stage_obj: { component: 'ak-stage-prompt-form' } },
            { pk: 'b1', order: 1, stage_obj: { component: 'ak-stage-user-write-form' } },
            { pk: 'b2', order: 2, stage_obj: { component: 'ak-stage-user-login-form' } },
          ],
        });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/brands/'))
        return json({ results: [{ brand_uuid: 'b1', flow_recovery: null }] });
      if (call.method === 'POST' && call.path === '/api/v3/core/users/101/recovery/')
        return json({ link: 'https://auth.example.com/recovery/late' });
      return undefined;
    });
    calls.length = 0;

    // Subclass to skip the real backoff delays.
    class FastProvisioner extends RealAuthentikProvisionerService {
      protected sleep(): Promise<void> {
        return Promise.resolve();
      }
    }
    const svc = new FastProvisioner({ ...CONFIG, adminEmail: 'me@example.com' });
    const result = await svc.ensureBootstrapAdmin('hola-admins');

    expect(flowQueries).toBeGreaterThanOrEqual(3); // kept polling until the flow appeared
    const lateLink = new URL(result.recoveryLink!);
    expect(lateLink.origin + lateLink.pathname).toBe('https://auth.example.com/recovery/late');
    expect(lateLink.searchParams.get('next')).toBe('/application/launch/hola-dashboard/');
    expect(calls.some((c) => c.method === 'PATCH' && c.path === '/api/v3/core/brands/b1/')).toBe(true);
  });

  test('ensureBootstrapAdmin creates a recovery flow when Authentik ships none', async () => {
    // Authentik 2025.x has no recovery flow, but does ship default-password-change
    // (a Prompt + User Write stage) we can reuse.
    const created: string[] = [];
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/users/?email=')) return json({ results: [] });
      if (call.method === 'POST' && call.path === '/api/v3/core/users/')
        return json({ pk: 101, last_login: null }, 201);
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'g1', users: [] }] });
      if (call.method === 'PATCH' && call.path === '/api/v3/core/groups/g1/') return json({ pk: 'g1' });
      // No recovery flow, and our hola-recovery flow doesn't exist yet.
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/instances/?designation=recovery'))
        return json({ results: [] });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/instances/?slug=hola-recovery'))
        return json({ results: [] });
      // default-password-change exists with two stages to reuse.
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/instances/?slug=default-password-change'))
        return json({ results: [{ pk: 'pw-flow' }] });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/bindings/?target=pw-flow'))
        return json({
          results: [
            { stage: 'prompt-stage', order: 0 },
            { stage: 'write-stage', order: 1 },
          ],
        });
      // Self-heal reads the new flow's bindings (prompt + write, no login yet)…
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/bindings/?target=hola-recovery-pk'))
        return json({
          results: [
            { pk: 'rb0', order: 0, stage_obj: { component: 'ak-stage-prompt-form' } },
            { pk: 'rb1', order: 1, stage_obj: { component: 'ak-stage-user-write-form' } },
          ],
        });
      // …then resolves the Login stage from /stages/all/ by COMPONENT. That
      // endpoint ignores name__iexact and lists every stage (a password stage
      // sorts first here), and the scoped token can't read the typed
      // /stages/user_login/ endpoint — so the code must filter by component and
      // prefer the default-authentication-login name, not take results[0].
      if (call.method === 'GET' && call.path.startsWith('/api/v3/stages/all/'))
        return json({
          results: [
            { pk: 'pw-stage', name: 'default-authentication-password', component: 'ak-stage-password-form' },
            { pk: 'src-login', name: 'default-source-enrollment-login', component: 'ak-stage-user-login-form' },
            { pk: 'login-stage', name: 'default-authentication-login', component: 'ak-stage-user-login-form' },
          ],
        });
      if (call.method === 'POST' && call.path === '/api/v3/flows/instances/') {
        created.push('flow');
        return json({ pk: 'hola-recovery-pk' }, 201);
      }
      if (call.method === 'POST' && call.path === '/api/v3/flows/bindings/') {
        const b = call.body as { stage: string; order: number };
        created.push(`bind:${b.stage}@${b.order}`);
        return json({ pk: 'b' }, 201);
      }
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/brands/'))
        return json({ results: [{ brand_uuid: 'b1', flow_recovery: null }] });
      if (call.method === 'POST' && call.path === '/api/v3/core/users/101/recovery/')
        return json({ link: 'https://auth.example.com/if/flow/hola-recovery/?flow_token=abc' });
      return undefined;
    });
    calls.length = 0;

    const svc = new RealAuthentikProvisionerService({ ...CONFIG, adminEmail: 'me@example.com' });
    const result = await svc.ensureBootstrapAdmin('hola-admins');

    expect(result.recoveryLink).toContain('hola-recovery');
    expect(new URL(result.recoveryLink!).searchParams.get('next')).toBe('/application/launch/hola-dashboard/');
    // It created the flow, rebound the two reused stages, then appended the Login
    // stage as the final binding (order after the reused stages) for auto-login.
    expect(created).toEqual(['flow', 'bind:prompt-stage@0', 'bind:write-stage@1', 'bind:login-stage@2']);
    // And bound the new flow to the default brand.
    expect(
      calls.some(
        (c) =>
          c.method === 'PATCH' &&
          c.path === '/api/v3/core/brands/b1/' &&
          (c.body as { flow_recovery: string }).flow_recovery === 'hola-recovery-pk',
      ),
    ).toBe(true);
  });

  test('ensureBootstrapAdmin rewrites the recovery link to the public Authentik URL', async () => {
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/users/?email=')) return json({ results: [] });
      if (call.method === 'POST' && call.path === '/api/v3/core/users/')
        return json({ pk: 101, last_login: null }, 201);
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'g1', users: [] }] });
      if (call.method === 'PATCH' && call.path === '/api/v3/core/groups/g1/') return json({ pk: 'g1' });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/instances/?designation=recovery'))
        return json({ results: [{ pk: 'recovery-flow' }] });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/bindings/?target=recovery-flow'))
        return json({
          results: [
            { pk: 'b0', order: 0, stage_obj: { component: 'ak-stage-prompt-form' } },
            { pk: 'b1', order: 1, stage_obj: { component: 'ak-stage-user-write-form' } },
            { pk: 'b2', order: 2, stage_obj: { component: 'ak-stage-user-login-form' } },
          ],
        });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/brands/'))
        return json({ results: [{ brand_uuid: 'b1', flow_recovery: null }] });
      // Authentik returns the link on the INTERNAL host the API was called on.
      if (call.method === 'POST' && call.path === '/api/v3/core/users/101/recovery/')
        return json({ link: 'http://authentik-server:9000/if/flow/hola-recovery/?flow_token=tok' });
      return undefined;
    });
    calls.length = 0;
    // CONFIG.authentikPublicUrl is https://auth.example.com.
    const svc = new RealAuthentikProvisionerService({ ...CONFIG, adminEmail: 'me@example.com' });
    const result = await svc.ensureBootstrapAdmin('hola-admins');
    // Origin rewritten to the public host; the existing flow_token query is preserved
    // and the dashboard-landing `next` is appended alongside it.
    const publicLink = new URL(result.recoveryLink!);
    expect(publicLink.origin + publicLink.pathname).toBe('https://auth.example.com/if/flow/hola-recovery/');
    expect(publicLink.searchParams.get('flow_token')).toBe('tok');
    expect(publicLink.searchParams.get('next')).toBe('/application/launch/hola-dashboard/');
  });

  test('ensureBootstrapAdmin repairs a legacy recovery flow that lacks the login stage', async () => {
    // Reproduces the host bug: an existing flow ends with a stray PASSWORD stage
    // (mis-bound by the old /stages/all/ filter) instead of a user_login stage,
    // so the operator was never signed in. Self-heal must drop the password
    // binding and append a real user_login stage.
    const deleted: string[] = [];
    const bound: Array<{ target: string; stage: string; order: number }> = [];
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/users/?email=')) return json({ results: [] });
      if (call.method === 'POST' && call.path === '/api/v3/core/users/')
        return json({ pk: 101, last_login: null }, 201);
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'g1', users: [] }] });
      if (call.method === 'PATCH' && call.path === '/api/v3/core/groups/g1/') return json({ pk: 'g1' });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/instances/?designation=recovery'))
        return json({ results: [{ pk: 'broken-flow' }] });
      if (call.method === 'GET' && call.path.startsWith('/api/v3/flows/bindings/?target=broken-flow'))
        return json({
          results: [
            { pk: 'b0', order: 0, stage_obj: { component: 'ak-stage-prompt-form' } },
            { pk: 'b1', order: 1, stage_obj: { component: 'ak-stage-user-write-form' } },
            { pk: 'bpw', order: 2, stage_obj: { component: 'ak-stage-password-form' } }, // the bug
          ],
        });
      if (call.method === 'DELETE' && call.path.startsWith('/api/v3/flows/bindings/')) {
        deleted.push(call.path);
        return new Response(null, { status: 204 });
      }
      if (call.method === 'GET' && call.path.startsWith('/api/v3/stages/all/'))
        return json({
          results: [
            { pk: 'pw-stage', name: 'default-authentication-password', component: 'ak-stage-password-form' },
            { pk: 'login-stage', name: 'default-authentication-login', component: 'ak-stage-user-login-form' },
          ],
        });
      if (call.method === 'POST' && call.path === '/api/v3/flows/bindings/') {
        bound.push(call.body as { target: string; stage: string; order: number });
        return json({ pk: 'nb' }, 201);
      }
      // Brand already bound to this flow → no re-patch needed.
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/brands/'))
        return json({ results: [{ brand_uuid: 'b1', flow_recovery: 'broken-flow' }] });
      if (call.method === 'POST' && call.path === '/api/v3/core/users/101/recovery/')
        return json({ link: 'https://auth.example.com/if/flow/hola-recovery/?flow_token=t' });
      return undefined;
    });
    calls.length = 0;
    const svc = new RealAuthentikProvisionerService({ ...CONFIG, adminEmail: 'me@example.com' });
    await svc.ensureBootstrapAdmin('hola-admins');

    // Deleted exactly the stray password binding…
    expect(deleted).toEqual(['/api/v3/flows/bindings/bpw/']);
    // …and appended the user_login stage after the two kept stages (order 2).
    expect(bound).toEqual([{ target: 'broken-flow', stage: 'login-stage', order: 2 }]);
  });

  test('ensureBootstrapAdmin no-ops without HOLA_ADMIN_EMAIL', async () => {
    installFetch();
    calls.length = 0;
    const svc = new RealAuthentikProvisionerService(CONFIG);
    const result = await svc.ensureBootstrapAdmin('hola-admins');
    expect(result).toEqual({ created: false });
    expect(calls.some((c) => c.path.startsWith('/api/v3/core/users/?email='))).toBe(false);
  });

  test('ensureBootstrapAdmin reports the admin identity Authentik holds, not the configured username', async () => {
    // The user is located BY EMAIL, so a pre-existing account can carry a
    // different username than HOLA_ADMIN_USERNAME (or the email's local part).
    // Admin-key installs are attributed to this identity; using the configured
    // name instead could seed an app admin for whichever user owns THAT name.
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/users/?email=')) {
        return json({ results: [{ pk: 101, username: 'paul', name: 'Paul', last_login: '2026-01-01T00:00:00Z' }] });
      }
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'g1', users: [101] }] });
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService({ ...CONFIG, adminEmail: 'me@example.com', adminUsername: 'me' });
    const result = await svc.ensureBootstrapAdmin('hola-admins');
    expect(result.identity).toEqual({ username: 'paul', email: 'me@example.com', name: 'Paul' });
  });

  test('ensureBootstrapAdmin reports the identity of a user it just created', async () => {
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/users/?email=')) return json({ results: [] });
      if (call.method === 'POST' && call.path === '/api/v3/core/users/') {
        const body = call.body as { username: string; name: string };
        return json({ pk: 101, username: body.username, name: body.name, last_login: '2026-01-01T00:00:00Z' }, 201);
      }
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'g1', users: [101] }] });
      return undefined;
    });
    const svc = new RealAuthentikProvisionerService({ ...CONFIG, adminEmail: 'me@example.com' });
    const result = await svc.ensureBootstrapAdmin('hola-admins');
    expect(result.identity).toEqual({ username: 'me', email: 'me@example.com', name: 'me' });
  });

  test('ensureBootstrapAdmin skips the recovery link once the admin has logged in', async () => {
    installFetch((call) => {
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/users/?email=')) {
        return json({ results: [{ pk: 101, last_login: '2026-01-01T00:00:00Z' }] });
      }
      if (call.method === 'GET' && call.path.startsWith('/api/v3/core/groups/?name='))
        return json({ results: [{ pk: 'g1', users: [101] }] });
      return undefined;
    });
    calls.length = 0;
    const svc = new RealAuthentikProvisionerService({ ...CONFIG, adminEmail: 'me@example.com' });
    const result = await svc.ensureBootstrapAdmin('hola-admins');
    expect(result).toEqual({ created: false });
    expect(calls.some((c) => c.path.endsWith('/recovery/'))).toBe(false);
  });
});

describe('RealAuthentikProvisionerService — pinned API token permission reconcile', () => {
  const PINNED_CONFIG: AuthConfig = {
    ...CONFIG,
    authentikApiToken: 'pinned-tok',
    authentikBootstrapToken: 'admin-tok',
  };
  const POLICY_PERMS = [
    'authentik_policies.view_policybinding',
    'authentik_policies.add_policybinding',
    'authentik_policies.delete_policybinding',
  ];
  let seen: Array<{ method: string; path: string; auth?: string; body?: Record<string, unknown> }>;
  let me: unknown;
  let meStatus: number;
  let bindingsStatus: number;
  let rbac: FakeAuthentikRbac;
  /** Make the next grant (the role's permission assignment) answer 500. */
  const failNextGrant = () =>
    rbac.failures.set('POST /api/v3/rbac/permissions/assigned_by_roles/role-1/assign/', [500]);

  beforeEach(() => {
    seen = [];
    me = { user: { pk: 31, username: 'hola-provisioner', is_superuser: false } };
    meStatus = 200;
    bindingsStatus = 200;
    rbac = new FakeAuthentikRbac('admin-tok');
    originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      seen.push({ method, path: url.pathname, auth, body });
      if (method === 'GET' && url.pathname === '/api/v3/core/users/me/') return json(me, meStatus);
      // The grant (roles, the role's permissions, the group and its members) is the
      // admin token's; the pinned token's own group calls are answered below.
      if (url.pathname.startsWith('/api/v3/rbac/') || auth === 'Bearer admin-tok') {
        const answered = rbac.answer(method, url, body, auth);
        if (answered) return answered;
      }
      if (url.pathname.startsWith('/api/v3/policies/bindings/')) return json({ results: [] }, bindingsStatus);
      if (method === 'GET' && url.pathname === '/api/v3/flows/instances/') return json({ results: [] });
      if (method === 'GET' && url.pathname.startsWith('/api/v3/flows/instances/')) return json({ pk: 'flow' });
      if (method === 'GET' && url.pathname === '/api/v3/core/applications/grafana-dep-abcd/')
        return json({ pk: 'app-pk' });
      if (method === 'GET' && url.pathname === '/api/v3/core/groups/')
        return json({ results: [{ pk: 'grp-finance' }] });
      if (method === 'GET' && url.pathname.startsWith('/api/v3/outposts/instances/'))
        return json({
          pk: 1,
          providers: [55],
          results: [{ pk: 1, name: 'authentik Embedded Outpost', providers: [55] }],
        });
      return json({ results: [] });
    }) as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  /** The grant's permission writes (the assign POSTs), not its reads of the role's permissions. */
  const assignCalls = () => seen.filter((c) => c.method === 'POST' && c.path.includes('/rbac/permissions/'));
  /** Every call the grant made: roles, the role's permissions, the group, membership. */
  const grantCalls = () => seen.filter((c) => c.auth === 'Bearer admin-tok');

  /** The restart path: re-provision with the saved ref and a declared group. */
  const restartWithGroups = (cfg: AuthConfig) =>
    new RealAuthentikProvisionerService(cfg)
      .provision({
        deploymentId: 'dep-abcdef0123456789',
        appName: 'grafana',
        mode: 'forward-auth',
        host: 'grafana.example.com',
        forwardAuth: { allowedGroups: ['finance'] },
        existingRef: { mode: 'forward-auth', providerPk: 55, applicationSlug: 'grafana-dep-abcd', outpostPk: 1 },
      })
      .then(
        () => undefined,
        (e: Error) => e,
      );

  test('grants the full set to the hola-provisioner account using the bootstrap token, once per process', async () => {
    const svc = new RealAuthentikProvisionerService(PINNED_CONFIG);
    await svc.ensureAdminGroup('hola-admins');
    await svc.ensureAdminGroup('hola-admins');

    // The account is resolved with the PINNED token (self-service endpoint)...
    expect(seen.find((c) => c.path === '/api/v3/core/users/me/')!.auth).toBe('Bearer pinned-tok');
    // ...and the grant is made with the ADMIN token, exactly once: the account joins
    // group hola-provisioner, whose role hola-provisioner holds the set.
    expect(assignCalls().length).toBe(1);
    expect(assignCalls()[0].auth).toBe('Bearer admin-tok');
    expect(assignCalls()[0].body!.permissions as string[]).toEqual(expect.arrayContaining(POLICY_PERMS));
    expect(rbac.groupByName('hola-provisioner')!.users).toEqual([31]);
    expect(rbac.groupByName('hola-provisioner')!.roles).toEqual([rbac.roleByName('hola-provisioner')!.uuid]);
    for (const perm of PROVISIONER_PERMISSIONS) expect(rbac.permissionsOf(31).has(perm)).toBe(true);
    expect(seen.some((c) => c.path.includes('/assigned_by_users/'))).toBe(false);
    // Provisioning calls still use the pinned token, never the admin one.
    expect(
      seen
        .filter((c) => c.path === '/api/v3/core/groups/' && c.auth !== 'Bearer admin-tok')
        .every((c) => c.auth === 'Bearer pinned-tok'),
    ).toBe(true);
    expect(
      seen
        .filter((c) => c.auth === 'Bearer admin-tok')
        .every((c) => c.path.startsWith('/api/v3/rbac/') || c.path.startsWith('/api/v3/core/groups/')),
    ).toBe(true);
  });

  test('a pinned account already in the group, whose role holds the set, gets no write on a later start', async () => {
    const role = rbac.addRole('hola-provisioner', [...PROVISIONER_PERMISSIONS]);
    rbac.addGroup('hola-provisioner', [role.uuid], [31]);
    await new RealAuthentikProvisionerService(PINNED_CONFIG).ensureAdminGroup('hola-admins');
    expect(rbac.writes().map((c) => `${c.method} ${c.path}`)).toEqual([]);
    // It read the role's permissions to know that.
    expect(
      rbac.calls.some((c) => c.method === 'GET' && c.path.startsWith(`/api/v3/rbac/permissions/?role=${role.uuid}`)),
    ).toBe(true);
  });

  test('two concurrent first calls share one grant', async () => {
    const svc = new RealAuthentikProvisionerService(PINNED_CONFIG);
    await Promise.all([svc.ensureAdminGroup('a'), svc.ensureAdminGroup('b')]);
    expect(seen.filter((c) => c.path === '/api/v3/core/users/me/').length).toBe(1);
    expect(assignCalls().length).toBe(1);
  });

  test('skips a superuser pinned token (already holds every permission)', async () => {
    me = { user: { pk: 31, username: 'akadmin', is_superuser: true } };
    await new RealAuthentikProvisionerService(PINNED_CONFIG).ensureAdminGroup('hola-admins');
    expect(grantCalls().length).toBe(0);
  });

  test('never grants a non-provisioner account without the opt-in', async () => {
    me = { user: { pk: 31, username: 'some-human-admin', is_superuser: false } };
    await new RealAuthentikProvisionerService(PINNED_CONFIG).ensureAdminGroup('hola-admins');
    expect(grantCalls().length).toBe(0);
    expect(rbac.groups.size).toBe(0);
  });

  test('grants a non-provisioner account when HOLA_AUTHENTIK_RECONCILE_PINNED is set', async () => {
    me = { user: { pk: 31, username: 'custom-scoped-account', is_superuser: false } };
    await new RealAuthentikProvisionerService({ ...PINNED_CONFIG, reconcilePinnedAccount: true }).ensureAdminGroup(
      'hola-admins',
    );
    expect(assignCalls().length).toBe(1);
    expect(assignCalls()[0].auth).toBe('Bearer admin-tok');
    expect(rbac.groupByName('hola-provisioner')!.users).toEqual([31]);
  });

  test('without a bootstrap token nothing is self-granted', async () => {
    await new RealAuthentikProvisionerService({
      ...PINNED_CONFIG,
      authentikBootstrapToken: undefined,
    }).ensureAdminGroup('hola-admins');
    expect(seen.some((c) => c.path === '/api/v3/core/users/me/')).toBe(false);
    expect(grantCalls().length).toBe(0);
  });

  test('users/me failing does not block provisioning and grants nothing', async () => {
    meStatus = 500;
    await new RealAuthentikProvisionerService(PINNED_CONFIG).ensureAdminGroup('hola-admins');
    expect(grantCalls().length).toBe(0);
    expect(seen.some((c) => c.path === '/api/v3/core/groups/')).toBe(true);
  });

  test('users/me returning no pk grants nothing', async () => {
    me = { user: {} };
    await new RealAuthentikProvisionerService(PINNED_CONFIG).ensureAdminGroup('hola-admins');
    expect(grantCalls().length).toBe(0);
    me = {};
    await new RealAuthentikProvisionerService(PINNED_CONFIG).ensureAdminGroup('hola-admins');
    expect(grantCalls().length).toBe(0);
  });

  test('a failed grant does not block provisioning and is retried only after a cooldown', async () => {
    const realNow = Date.now;
    let now = 1_000_000;
    Date.now = () => now;
    try {
      failNextGrant();
      const svc = new RealAuthentikProvisionerService(PINNED_CONFIG);
      await svc.ensureAdminGroup('hola-admins'); // several api calls, one attempt
      expect(assignCalls().length).toBe(1);
      expect(rbac.groupByName('hola-provisioner')).toBeUndefined();
      now += 31_000;
      await svc.ensureAdminGroup('hola-admins');
      expect(assignCalls().length).toBe(2);
      expect(rbac.groupByName('hola-provisioner')!.users).toEqual([31]);
      await svc.ensureAdminGroup('hola-admins'); // succeeded: never again
      expect(assignCalls().length).toBe(2);
    } finally {
      Date.now = realNow;
    }
  });

  describe('403 on the bindings endpoint (restart path with allowedGroups)', () => {
    beforeEach(() => {
      bindingsStatus = 403;
    });

    test('no bootstrap token: names the account and permissions, offers the bootstrap token, status not duplicated', async () => {
      const err = await restartWithGroups({ ...PINNED_CONFIG, authentikBootstrapToken: undefined });
      expect(err).toBeDefined();
      for (const perm of POLICY_PERMS) expect(err!.message).toContain(perm);
      expect(err!.message).toContain('HOLA_AUTHENTIK_API_TOKEN');
      expect(err!.message).toContain('GET /api/v3/policies/bindings/');
      expect(err!.message).toContain('set HOLA_AUTHENTIK_BOOTSTRAP_TOKEN');
      // The manual remedy is a role reached through the group, not a direct grant.
      expect(err!.message).toContain('add the account to the hola-provisioner group');
      expect(err!.message).not.toContain('Assign global permission');
      expect(err!.message).toContain('failed: 403:');
      expect(err!.message).not.toContain('403 Forbidden');
    });

    test('bootstrap token present but account is not the provisioner: points at the opt-in, not the bootstrap token', async () => {
      me = { user: { pk: 31, username: 'some-human-admin', is_superuser: false } };
      const err = await restartWithGroups(PINNED_CONFIG);
      expect(err!.message).toContain('HOLA_AUTHENTIK_RECONCILE_PINNED=1');
      expect(err!.message).toContain('not hola-provisioner');
      expect(err!.message).not.toContain('or set HOLA_AUTHENTIK_BOOTSTRAP_TOKEN');
    });

    test('grant attempted and failed: says so, does not suggest setting the bootstrap token', async () => {
      failNextGrant();
      const err = await restartWithGroups(PINNED_CONFIG);
      expect(err!.message).toContain('that failed');
      expect(err!.message).not.toContain('or set HOLA_AUTHENTIK_BOOTSTRAP_TOKEN');
    });

    test('grant made but Authentik still denies: says so', async () => {
      const err = await restartWithGroups(PINNED_CONFIG);
      expect(assignCalls().length).toBe(1);
      expect(err!.message).toContain('granted them at start but Authentik still answers 403');
    });
  });
});

/**
 * hola#730: the role-claim mapping lookup against the shapes Authentik answers.
 * `/propertymappings/all/` is paginated and polymorphic; on 2025.10 its `?managed=`
 * filter is a choice filter over existing values, so a value nobody carries yet is
 * a 400, not an empty page.
 */
describe('RealAuthentikProvisionerService — role-claim mapping lookup (hola#730)', () => {
  const MANAGED = 'goauthentik.io/hola/hola-immich-immich0123456789-roleclaim';
  const NAME = 'hola immich_role (hola-immich-immich0123456789)';

  const page = (results: unknown[]) =>
    json({
      pagination: {
        next: 0,
        previous: 0,
        count: results.length,
        current: 1,
        total_pages: 1,
        start_index: results.length ? 1 : 0,
        end_index: results.length,
      },
      results,
      autocomplete: {},
    });
  /** A row of the polymorphic serializer (no `scope_name`). */
  const row = (pk: string, name: string, managed: string | null) => ({
    pk,
    managed,
    name,
    expression: 'return {}',
    component: 'ak-property-mapping-provider-scope-form',
    verbose_name: 'Scope Mapping',
    verbose_name_plural: 'Scope Mappings',
    meta_model_name: 'authentik_providers_oauth2.scopemapping',
  });
  /** Authentik 2025.10's answer to `?managed=<value no mapping carries>`. */
  const unknownManaged = (value: string) =>
    json({ managed: [`Select a valid choice. ${value} is not one of the available choices.`] }, 400);
  const DEFAULTS = [
    row(
      'scope-openid',
      "authentik default OAuth Mapping: OpenID 'openid'",
      'goauthentik.io/providers/oauth2/scope-openid',
    ),
    row(
      'scope-profile',
      "authentik default OAuth Mapping: OpenID 'profile'",
      'goauthentik.io/providers/oauth2/scope-profile',
    ),
    row(
      'scope-email',
      "authentik default OAuth Mapping: OpenID 'email'",
      'goauthentik.io/providers/oauth2/scope-email',
    ),
  ];

  const provisionImmich = (svc: RealAuthentikProvisionerService) =>
    svc.provision({
      deploymentId: 'dep-immich0123456789',
      appName: 'immich',
      mode: 'native-oidc' as const,
      host: 'immich.example.com',
      oidc: {
        redirectPath: '/auth/login',
        scopes: ['openid', 'profile', 'email'],
        roleClaim: { claim: 'immich_role', adminGroup: 'hola-admins', adminValue: 'admin', memberValue: 'user' },
      },
    });

  /** Answers the mapping endpoints like a real Authentik holding `existing`; `managedFilter` models the version. */
  const mappingsFetch = (
    existing: ReturnType<typeof row>[],
    managedFilter: 'choice' | 'ignored',
    extra?: (c: RecordedCall) => Response | undefined,
  ) =>
    installFetch((call) => {
      const hit = extra?.(call);
      if (hit) return hit;
      const url = new URL(`http://x${call.path}`);
      if (call.method !== 'GET' || url.pathname !== '/api/v3/propertymappings/all/') return undefined;
      const all = [...DEFAULTS, ...existing];
      const managed = url.searchParams.get('managed');
      if (managed !== null && managedFilter === 'choice') {
        const matches = all.filter((m) => m.managed === managed);
        return matches.length ? page(matches) : unknownManaged(managed);
      }
      const name = url.searchParams.get('name');
      if (name !== null) return page(all.filter((m) => m.name === name));
      return page(all);
    });

  beforeEach(() => {
    calls = [];
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const mappingWrites = () => calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/api/v3/propertymappings/'));
  const providerMappings = () =>
    (
      calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/')!.body as {
        property_mappings: string[];
      }
    ).property_mappings;

  test('2025.10, first install: the 400 on ?managed= means "none yet" — the mapping is created and attached', async () => {
    mappingsFetch([], 'choice');
    await provisionImmich(new RealAuthentikProvisionerService(CONFIG));
    const writes = mappingWrites();
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /api/v3/propertymappings/provider/scope/']);
    expect(writes[0]!.body).toMatchObject({ name: NAME, managed: MANAGED, scope_name: 'profile' });
    expect(providerMappings()).toEqual(['scope-openid', 'scope-profile', 'scope-email', 'roleclaim-pk']);
  });

  test('2025.10, re-provision: the mapping found by ?managed= is patched, never duplicated', async () => {
    mappingsFetch([row('existing-pk', NAME, MANAGED)], 'choice');
    await provisionImmich(new RealAuthentikProvisionerService(CONFIG));
    expect(mappingWrites().map((c) => `${c.method} ${c.path}`)).toEqual([
      'PATCH /api/v3/propertymappings/provider/scope/existing-pk/',
    ]);
    expect(providerMappings()).toContain('existing-pk');
  });

  test('a version that ignores ?managed= returns every mapping: no unrelated results[0] is patched; ours is created', async () => {
    mappingsFetch([], 'ignored');
    await provisionImmich(new RealAuthentikProvisionerService(CONFIG));
    expect(mappingWrites().map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/v3/propertymappings/provider/scope/',
    ]);
  });

  test('a version that ignores ?managed= still finds the existing managed mapping in the list', async () => {
    mappingsFetch([row('existing-pk', NAME, MANAGED)], 'ignored');
    await provisionImmich(new RealAuthentikProvisionerService(CONFIG));
    expect(mappingWrites().map((c) => `${c.method} ${c.path}`)).toEqual([
      'PATCH /api/v3/propertymappings/provider/scope/existing-pk/',
    ]);
  });

  test('a mapping with our (unique) name but no managed key is adopted, not duplicated', async () => {
    mappingsFetch([row('named-pk', NAME, null)], 'choice');
    await provisionImmich(new RealAuthentikProvisionerService(CONFIG));
    expect(mappingWrites().map((c) => `${c.method} ${c.path}`)).toEqual([
      'PATCH /api/v3/propertymappings/provider/scope/named-pk/',
    ]);
    expect((mappingWrites()[0]!.body as { managed: string }).managed).toBe(MANAGED);
  });

  test('a mapping with our name managed by something else is left alone (nothing created or patched)', async () => {
    mappingsFetch([row('foreign-pk', NAME, 'goauthentik.io/someone-else')], 'choice');
    await provisionImmich(new RealAuthentikProvisionerService(CONFIG));
    expect(mappingWrites()).toEqual([]);
    expect(providerMappings()).toEqual(['scope-openid', 'scope-profile', 'scope-email']);
  });

  test('any other failure of the ?managed= lookup is not read as "none yet": nothing is created', async () => {
    for (const failure of [
      json({ detail: 'You do not have permission to perform this action.' }, 403),
      json({ non_field_errors: ['bad'] }, 400),
    ]) {
      calls = [];
      mappingsFetch([], 'choice', (c) =>
        c.method === 'GET' && c.path.includes('managed=') ? failure.clone() : undefined,
      );
      await provisionImmich(new RealAuthentikProvisionerService(CONFIG));
      expect(mappingWrites()).toEqual([]);
    }
  });
});
