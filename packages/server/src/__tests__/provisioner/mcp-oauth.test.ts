/* eslint-disable @typescript-eslint/no-explicit-any -- raw JSON from Authentik and mutated copies of the access document */
/**
 * MCP OAuth provisioning (spec 002 slice 04, FR-056/FR-057) against a stateful
 * fake of the Authentik REST shapes used by the PoC and the live suite
 * (`mcp-oauth.it.ts` proves the same calls against a real Authentik).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { AuthConfig } from '../../config/auth';
import {
  MockProvisionerService,
  NoneProvisionerService,
  RealAuthentikProvisionerService,
  sameAuthorizationRedirects,
  sameMembers,
} from '../../services/core/provisioner';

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
const RESOURCE = 'https://mcp.example.test/mcp';
const REDIRECTS = ['http://127.0.0.1:33418/callback'];
const USER = '11111111-2222-4333-8444-555555555555';

interface Call {
  method: string;
  path: string;
  body?: any;
  auth?: string;
}
let calls: Call[];
let original: typeof globalThis.fetch;
let provider: any;
let introspector: any;
/** What `/api/v3/admin/version/` answers. */
let akVersion: string;
/** 2026.x answers every redirect entry with its `redirect_uri_type`; 2025.10 has no such field. */
let typedRedirects: boolean;
/** Unrelated mappings that sort before the OpenID ones, as Authentik's name-ordered list does. */
let fillerMappings: any[];
let app: any;
let group: any;
let mappings: any[];
let policies: any[];
let bindings: any[];
let accessTokens: any[];
let refreshTokens: any[];
let groupMembers: Set<number>;
const forbidAppList = true;

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

/** A paginated Authentik list: 20 rows by default (2026.x), at most 100. */
function paged(url: URL, rows: unknown[]): Response {
  const size = Math.min(Number(url.searchParams.get('page_size') ?? 20), 100);
  const page = Number(url.searchParams.get('page') ?? 1);
  const results = rows.slice((page - 1) * size, page * size);
  const next = page * size < rows.length ? page + 1 : 0;
  return json({ pagination: { next, previous: page - 1, count: rows.length, current: page }, results });
}

/** How the fake stores a provider's redirect list: with the 2026.x default type, or as given. */
const stored = (uris: any[] | undefined) =>
  typedRedirects && Array.isArray(uris) ? uris.map((u) => ({ redirect_uri_type: 'authorization', ...u })) : uris;

function install(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const p = url.pathname;
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    calls.push({ method, path: p + url.search, body, auth });
    if (p.startsWith('/api/v3/flows/instances/')) return json({ pk: `flow-${p.split('/').slice(-2, -1)[0]}` });
    if (p === '/api/v3/crypto/certificatekeypairs/') return json({ results: [{ pk: 'signkey' }] });
    if (p === '/api/v3/admin/version/') return json({ version_current: akVersion });
    if (p === '/api/v3/propertymappings/all/') {
      const std = ['openid', 'email', 'profile'].map((s) => ({
        pk: `scope-${s}`,
        managed: `goauthentik.io/providers/oauth2/scope-${s}`,
      }));
      // The polymorphic list answers with the base mapping serializer: no `scope_name`.
      const base = mappings.map((m) => {
        const rest = { ...m };
        delete rest.scope_name;
        return rest;
      });
      const name = url.searchParams.get('name');
      return name
        ? json({ results: base.filter((m) => m.name === name) })
        : paged(url, [...fillerMappings, ...std, ...base]);
    }
    const scopeMapping = /^\/api\/v3\/propertymappings\/provider\/scope\/([^/]+)\/$/.exec(p);
    if (scopeMapping && method === 'GET') {
      const m = mappings.find((x) => x.pk === scopeMapping[1]);
      return m ? json(m) : json({ detail: 'nf' }, 404);
    }
    if (p === '/api/v3/propertymappings/provider/scope/' && method === 'POST') {
      const m = { pk: `map-${mappings.length}`, ...body };
      mappings.push(m);
      return json(m, 201);
    }
    if (/^\/api\/v3\/propertymappings\/provider\/scope\/[^/]+\/$/.test(p) && method === 'PATCH') {
      Object.assign(
        mappings.find((m) => `/api/v3/propertymappings/provider/scope/${m.pk}/` === p)!,
        body,
      );
      return json({});
    }
    if (p === '/api/v3/core/groups/' && method === 'GET') return json({ results: group ? [group] : [] });
    if (p === '/api/v3/core/groups/' && method === 'POST') {
      group = { pk: 'group-uuid', name: body.name };
      return json(group, 201);
    }
    if (/^\/api\/v3\/core\/groups\/group-uuid\/(add|remove)_user\/$/.test(p)) {
      if (p.includes('add_user')) groupMembers.add(body.pk);
      else groupMembers.delete(body.pk);
      return new Response(null, { status: 204 });
    }
    if (p === '/api/v3/core/users/' && method === 'GET')
      return json({
        results: url.searchParams.get('uuid') === USER ? [{ pk: 77, uuid: USER, username: 'alice' }] : [],
      });
    if (p === '/api/v3/policies/expression/' && method === 'GET')
      return json({ results: policies.filter((x) => x.name === url.searchParams.get('name')) });
    if (p === '/api/v3/policies/expression/' && method === 'POST') {
      const x = { pk: `pol-${policies.length}`, ...body };
      policies.push(x);
      return json(x, 201);
    }
    if (/^\/api\/v3\/policies\/expression\/[^/]+\/$/.test(p) && method === 'PATCH') {
      Object.assign(
        policies.find((x) => p.endsWith(`/${x.pk}/`))!,
        body,
      );
      return json({});
    }
    if (p === '/api/v3/policies/bindings/' && method === 'GET') return json({ results: bindings });
    if (p === '/api/v3/policies/bindings/' && method === 'POST') {
      bindings.push(body);
      return json(body, 201);
    }
    if (p === '/api/v3/providers/oauth2/' && method === 'GET')
      return json({ results: [provider, introspector].filter((x) => x && x.name === url.searchParams.get('name')) });
    if (p === '/api/v3/providers/oauth2/' && method === 'POST') {
      if (body.name === 'hola-mcp-introspection') {
        introspector = {
          pk: 6,
          client_secret: 'introspection-client-secret',
          assigned_application_slug: null,
          ...body,
          redirect_uris: stored(body.redirect_uris),
        };
        return json(introspector, 201);
      }
      provider = {
        pk: 5,
        client_secret: 'generated-client-secret',
        ...body,
        redirect_uris: stored(body.redirect_uris),
      };
      return json(provider, 201);
    }
    const one = /^\/api\/v3\/providers\/oauth2\/(5|6)\/$/.exec(p);
    if (one && method === 'GET') return json(one[1] === '5' ? provider : introspector);
    if (one && method === 'PATCH') {
      const target = one[1] === '5' ? provider : introspector;
      Object.assign(target, body, body.redirect_uris ? { redirect_uris: stored(body.redirect_uris) } : {});
      return json(target);
    }
    if (p === '/api/v3/core/applications/' && method === 'GET') {
      if (forbidAppList) return json({ results: [] }); // a policy-filtered list hides the app from the provisioner
      return json({ results: app ? [app] : [] });
    }
    if (p === '/api/v3/core/applications/' && method === 'POST') {
      app = { pk: 'app-uuid', provider: 5, ...body };
      return json(app, 201);
    }
    if (p === '/api/v3/core/applications/hola-mcp/' && method === 'GET')
      return app ? json(app) : json({ detail: 'nf' }, 404);
    if (p === '/api/v3/core/applications/hola-mcp/' && method === 'PATCH') {
      Object.assign(app, body);
      return json(app);
    }
    // Authentik owner-filters its token endpoints: only a superuser (the bootstrap token) sees another user's tokens.
    const admin = auth === 'Bearer bootstrap-token';
    if (p === '/api/v3/oauth2/access_tokens/' && method === 'GET')
      return paged(url, admin ? accessTokens.filter((t) => String(t.user) === url.searchParams.get('user')) : []);
    if (p === '/api/v3/oauth2/refresh_tokens/' && method === 'GET')
      return paged(url, admin ? refreshTokens.filter((t) => String(t.user) === url.searchParams.get('user')) : []);
    const del = /^\/api\/v3\/oauth2\/(access|refresh)_tokens\/(\d+)\/$/.exec(p);
    if (del && method === 'DELETE') {
      const list = del[1] === 'access' ? accessTokens : refreshTokens;
      list.splice(
        list.findIndex((t) => t.pk === Number(del[2])),
        1,
      );
      return new Response(null, { status: 204 });
    }
    return new Response(`unexpected ${method} ${p}`, { status: 500 });
  }) as typeof fetch;
}

beforeEach(() => {
  calls = [];
  original = globalThis.fetch;
  provider = undefined;
  introspector = undefined;
  akVersion = '2026.11.1';
  typedRedirects = true;
  fillerMappings = Array.from({ length: 25 }, (_, i) => ({
    pk: `filler-${i}`,
    managed: `goauthentik.io/providers/saml/filler-${i}`,
  }));
  app = undefined;
  group = undefined;
  mappings = [];
  policies = [];
  bindings = [];
  accessTokens = [];
  refreshTokens = [];
  groupMembers = new Set();
  install();
});
afterEach(() => {
  globalThis.fetch = original;
});

const svc = () => new RealAuthentikProvisionerService(CONFIG);
const adminSvc = () => new RealAuthentikProvisionerService({ ...CONFIG, authentikBootstrapToken: 'bootstrap-token' });

describe('ensureMcpResource', () => {
  test('creates one PUBLIC provider with the pinned shape and one application with policy engine mode all', async () => {
    const r = await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(r).toMatchObject({
      issuer: 'https://auth.example.com/application/o/hola-mcp/',
      applicationSlug: 'hola-mcp',
    });
    expect(r.clientId).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.clientId).toBe(provider.client_id);
    expect(provider).toMatchObject({
      name: 'hola-mcp',
      client_type: 'public',
      sub_mode: 'user_uuid',
      issuer_mode: 'per_provider',
      access_token_validity: 'minutes=5',
      include_claims_in_id_token: true,
      signing_key: 'signkey',
    });
    expect(
      calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/' && c.body.name === 'hola-mcp')!
        .body.redirect_uris,
    ).toEqual([{ matching_mode: 'strict', url: REDIRECTS[0] }]);
    expect(provider.client_secret).toBe('generated-client-secret');
    expect(app).toMatchObject({ slug: 'hola-mcp', provider: 5, policy_engine_mode: 'all' });
  });

  // Authentik 2025.12+ answers introspection authenticated as a public client with `active: false`
  // for every token; a confidential provider the MCP provider federates with may introspect its tokens.
  test('2025.12 and later: the adapter introspects as a confidential provider with no application, which the MCP provider federates with', async () => {
    const r = await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(introspector).toMatchObject({
      name: 'hola-mcp-introspection',
      client_type: 'confidential',
      redirect_uris: [],
      property_mappings: [],
      authorization_flow: 'flow-default-provider-authorization-implicit-consent',
      invalidation_flow: 'flow-default-provider-invalidation-flow',
    });
    expect(introspector.client_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(introspector.grant_types).toBeUndefined();
    expect(app.provider).toBe(5);
    expect(provider.jwt_federation_providers).toEqual([6]);
    expect(r).toMatchObject({
      introspectionClientId: introspector.client_id,
      introspectionClientSecret: 'introspection-client-secret',
    });
    expect(r.introspectionClientId).not.toBe(r.clientId);
    for (const v of ['2025.12.6', '2026.2.7', '2026.5.10', '2026.8.7']) {
      akVersion = v;
      expect(
        (await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS })).introspectionClientId,
      ).toBe(introspector.client_id);
    }
  });

  test("2025.10: the adapter introspects with the MCP provider's own credentials, the only ones that release introspects its tokens for", async () => {
    akVersion = '2025.10.4';
    typedRedirects = false;
    const r = await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(r).toMatchObject({
      introspectionClientId: r.clientId,
      introspectionClientSecret: 'generated-client-secret',
    });
    expect(provider.jwt_federation_providers).toEqual([6]);
    calls = [];
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  test('an Authentik version that cannot be read is a provisioning error, not a guess', async () => {
    for (const v of ['', 'latest', 'gh-main']) {
      akVersion = v;
      await expect(svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS })).rejects.toThrow(
        /unrecognised version/,
      );
    }
  });

  test('the standard scope mappings are found when they sort past the first page of the list', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(provider.property_mappings.slice(0, 3)).toEqual(['scope-openid', 'scope-email', 'scope-profile']);
    const lists = calls.filter(
      (c) => c.method === 'GET' && c.path.startsWith('/api/v3/propertymappings/all/?page_size='),
    );
    expect(lists.map((c) => c.path)).toEqual(['/api/v3/propertymappings/all/?page_size=100&page=1']);
    fillerMappings = Array.from({ length: 130 }, (_, i) => ({ pk: `filler-${i}`, managed: null }));
    calls = [];
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(provider.property_mappings.slice(0, 3)).toEqual(['scope-openid', 'scope-email', 'scope-profile']);
    expect(
      calls
        .filter((c) => c.method === 'GET' && c.path.startsWith('/api/v3/propertymappings/all/?page_size='))
        .map((c) => c.path),
    ).toEqual([
      '/api/v3/propertymappings/all/?page_size=100&page=1',
      '/api/v3/propertymappings/all/?page_size=100&page=2',
    ]);
  });

  test('the audience mapping is on scope hola:mcp, returns the canonical resource as aud, and rides on the provider', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    const m = mappings.find((x) => x.name === 'hola-mcp-audience')!;
    expect(m.scope_name).toBe('hola:mcp');
    expect(m.expression).toBe(`return {"aud": ${JSON.stringify(RESOURCE)}}`);
    expect(provider.property_mappings).toEqual(['scope-openid', 'scope-email', 'scope-profile', m.pk]);
  });

  test('S256 and group policies exist and are bound to the application; looked up by name, never ?managed=', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(policies.map((x) => x.name).sort()).toEqual(['hola-mcp-access-group', 'hola-mcp-require-pkce-s256']);
    expect(policies.find((x) => x.name === 'hola-mcp-require-pkce-s256').expression).toContain('S256');
    expect(policies.find((x) => x.name === 'hola-mcp-access-group').expression).toContain('hola-mcp-users');
    expect(bindings.map((b) => b.target)).toEqual(['app-uuid', 'app-uuid']);
    expect(calls.some((c) => c.path.includes('managed='))).toBe(false);
    expect(group.name).toBe('hola-mcp-users');
  });

  test('idempotent: a second run creates nothing, re-uses the client id and secret, and does not rely on the policy-filtered application list', async () => {
    const first = await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    calls = [];
    const second = await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(second).toEqual(first);
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
    // Authentik 2026.x answers each redirect with `redirect_uri_type: authorization`: that is not drift.
    expect(provider.redirect_uris).toEqual([
      { redirect_uri_type: 'authorization', matching_mode: 'strict', url: REDIRECTS[0] },
    ]);
    expect(calls.filter((c) => c.method === 'PATCH')).toEqual([]);
    expect(calls.some((c) => c.method === 'GET' && c.path.startsWith('/api/v3/core/applications/?'))).toBe(false);
  });

  test('drift is corrected: a tampered redirect, subject mode, issuer mode, validity, audience mapping and policy are all restored', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    provider.redirect_uris = [{ matching_mode: 'regex', url: '.*' }];
    provider.sub_mode = 'hashed_user_id';
    provider.issuer_mode = 'global';
    provider.access_token_validity = 'days=30';
    mappings.find((x) => x.name === 'hola-mcp-audience').expression = 'return {"aud": "https://evil.example/"}';
    policies.find((x) => x.name === 'hola-mcp-require-pkce-s256').expression = 'return True';
    app.policy_engine_mode = 'any';
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(provider).toMatchObject({
      sub_mode: 'user_uuid',
      issuer_mode: 'per_provider',
      access_token_validity: 'minutes=5',
      redirect_uris: [{ matching_mode: 'strict', url: REDIRECTS[0] }],
    });
    expect(mappings.find((x) => x.name === 'hola-mcp-audience').expression).toContain(RESOURCE);
    expect(policies.find((x) => x.name === 'hola-mcp-require-pkce-s256').expression).toContain('S256');
    expect(app.policy_engine_mode).toBe('all');
  });

  test('the audience mapping is read back from the typed endpoint (the polymorphic list has no scope_name): a settled run rewrites nothing, a changed scope name is restored', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    const m = mappings.find((x) => x.name === 'hola-mcp-audience')!;
    calls = [];
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(calls.some((c) => c.method === 'GET' && c.path === `/api/v3/propertymappings/provider/scope/${m.pk}/`)).toBe(
      true,
    );
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
    m.scope_name = 'openid';
    calls = [];
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.path)).toEqual([
      `/api/v3/propertymappings/provider/scope/${m.pk}/`,
    ]);
    expect(m.scope_name).toBe('hola:mcp');
  });

  // Authentik serializes its many-to-many relations from an unordered query, so the same
  // members can come back in another order on any read.
  test('a reordered property_mappings list is not drift and writes nothing', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    const [first, ...rest] = provider.property_mappings;
    provider.property_mappings = [...rest, first];
    calls = [];
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
    expect(provider.property_mappings).toEqual([...rest, first]);
  });

  test('an extra or a missing property mapping is drift, restored to exactly the wanted set', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    const wanted = [...provider.property_mappings];
    for (const tampered of [[...wanted, 'scope-extra'], wanted.slice(1), [...wanted.slice(1), 'scope-extra']]) {
      provider.property_mappings = tampered;
      calls = [];
      await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
      const patches = calls.filter((c) => c.method === 'PATCH' && c.path === '/api/v3/providers/oauth2/5/');
      expect(patches).toHaveLength(1);
      expect(patches[0]!.body.property_mappings).toEqual(wanted);
      expect(provider.property_mappings).toEqual(wanted);
    }
  });

  test('redirect drift under the 2026.x shape: a logout entry, a changed URL or an extra entry is restored to the exact authorization list', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    const exact = [{ redirect_uri_type: 'authorization', matching_mode: 'strict', url: REDIRECTS[0] }];
    for (const tampered of [
      [{ redirect_uri_type: 'logout', matching_mode: 'strict', url: REDIRECTS[0] }],
      [{ redirect_uri_type: 'authorization', matching_mode: 'strict', url: 'http://127.0.0.1:1/callback' }],
      [...exact, { redirect_uri_type: 'logout', matching_mode: 'strict', url: 'https://evil.example/' }],
      [{ redirect_uri_type: 'authorization', matching_mode: 'regex', url: REDIRECTS[0] }],
    ]) {
      provider.redirect_uris = tampered;
      calls = [];
      await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
      expect(calls.filter((c) => c.method === 'PATCH' && c.path === '/api/v3/providers/oauth2/5/')).toHaveLength(1);
      expect(provider.redirect_uris).toEqual(exact);
    }
  });

  test('federation drift: the MCP provider federates with exactly the introspection provider, whose client type stays confidential', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    provider.jwt_federation_providers = [6, 99];
    introspector.client_type = 'public';
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(provider.jwt_federation_providers).toEqual([6]);
    expect(introspector.client_type).toBe('confidential');
    provider.jwt_federation_providers = [];
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(provider.jwt_federation_providers).toEqual([6]);
  });

  test('an introspection provider assigned to an application is refused (it could then issue tokens the MCP provider federates)', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    introspector.assigned_application_slug = 'someone-elses-app';
    await expect(svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS })).rejects.toThrow(
      /hola-mcp-introspection.*someone-elses-app/,
    );
  });

  test("missing introspection credentials in Authentik's answer are a provisioning error", async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    delete introspector.client_secret;
    await expect(svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS })).rejects.toThrow(
      /introspection client credentials/,
    );
  });

  // Authentik 2026.5+ refuses an authorization request whose grant type the provider does not list,
  // and a provider created through the API without the list gets an empty one.
  test('the provider allows exactly the authorization-code and refresh grants, and drift there is restored', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    const created = calls.find(
      (c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/' && c.body.name === 'hola-mcp',
    );
    expect(created!.body.grant_types).toEqual(['authorization_code', 'refresh_token']);
    provider.grant_types = ['refresh_token', 'authorization_code'];
    calls = [];
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(calls.filter((c) => c.method === 'PATCH' && c.path === '/api/v3/providers/oauth2/5/')).toEqual([]);
    for (const tampered of [['authorization_code'], ['authorization_code', 'refresh_token', 'password']]) {
      provider.grant_types = tampered;
      await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
      expect(provider.grant_types).toEqual(['authorization_code', 'refresh_token']);
    }
  });

  test('a release without per-provider grant types (before 2026.5) is not patched for them', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    delete provider.grant_types;
    calls = [];
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(calls.filter((c) => c.method === 'PATCH' && c.path === '/api/v3/providers/oauth2/5/')).toEqual([]);
  });

  test('a changed resource URI (domain change) rewrites the audience mapping', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    await svc().ensureMcpResource({ resource: 'https://other.example.test/mcp', redirectUris: REDIRECTS });
    expect(mappings.find((x) => x.name === 'hola-mcp-audience').expression).toContain('other.example.test');
  });
});

describe('sameMembers (unordered many-to-many lists)', () => {
  test('the same members in another order match', () => {
    expect(sameMembers(['b', 'c', 'a'], ['a', 'b', 'c'])).toBe(true);
    expect(sameMembers([2, 1], [1, 2])).toBe(true);
    expect(sameMembers([], [])).toBe(true);
  });
  test('an extra, a missing or a substituted member, a repeated member, or a non-list is a difference', () => {
    expect(sameMembers(['a', 'b', 'c', 'd'], ['a', 'b', 'c'])).toBe(false);
    expect(sameMembers(['a', 'b'], ['a', 'b', 'c'])).toBe(false);
    expect(sameMembers(['a', 'b', 'd'], ['a', 'b', 'c'])).toBe(false);
    expect(sameMembers(['a', 'a', 'b'], ['a', 'b', 'c'])).toBe(false);
    expect(sameMembers(['1'], [1])).toBe(false);
    expect(sameMembers(undefined, [])).toBe(false);
    expect(sameMembers({ 0: 'a' }, ['a'])).toBe(false);
  });
});

describe('sameAuthorizationRedirects (both Authentik response shapes)', () => {
  const wanted = [
    { matching_mode: 'strict', url: 'http://127.0.0.1:33418/callback' },
    { matching_mode: 'strict', url: 'http://localhost:33418/callback' },
  ];
  test('2025.10 (no redirect_uri_type) and 2026.x (redirect_uri_type authorization) both match', () => {
    expect(sameAuthorizationRedirects(wanted, wanted)).toBe(true);
    expect(
      sameAuthorizationRedirects(
        wanted.map((w) => ({ ...w, redirect_uri_type: 'authorization' })),
        wanted,
      ),
    ).toBe(true);
  });
  test('a logout entry, another URL or mode, another order, an extra or missing entry, or an unknown field is drift', () => {
    expect(sameAuthorizationRedirects([{ ...wanted[0], redirect_uri_type: 'logout' }, wanted[1]], wanted)).toBe(false);
    expect(sameAuthorizationRedirects([{ ...wanted[0], matching_mode: 'regex' }, wanted[1]], wanted)).toBe(false);
    expect(sameAuthorizationRedirects([{ ...wanted[0], url: 'http://127.0.0.1:1/callback' }, wanted[1]], wanted)).toBe(
      false,
    );
    expect(sameAuthorizationRedirects([wanted[1], wanted[0]], wanted)).toBe(false);
    expect(sameAuthorizationRedirects([wanted[0]], wanted)).toBe(false);
    expect(
      sameAuthorizationRedirects(
        [...wanted, { matching_mode: 'strict', url: 'x', redirect_uri_type: 'logout' }],
        wanted,
      ),
    ).toBe(false);
    expect(sameAuthorizationRedirects([{ ...wanted[0], extra: 1 }, wanted[1]], wanted)).toBe(false);
    expect(sameAuthorizationRedirects(undefined, wanted)).toBe(false);
    expect(sameAuthorizationRedirects([null, wanted[1]], wanted)).toBe(false);
  });
});

describe('setMcpAccess and deleteMcpAccessTokens', () => {
  test('setMcpAccess adds and removes group membership by user uuid and returns the username', async () => {
    const s = svc();
    expect(await s.setMcpAccess(USER, true)).toEqual({ username: 'alice' });
    expect(groupMembers.has(77)).toBe(true);
    await s.setMcpAccess(USER, false);
    expect(groupMembers.has(77)).toBe(false);
  });

  test('an unknown user is an error, not a silent success', async () => {
    await expect(svc().setMcpAccess('99999999-2222-4333-8444-555555555555', true)).rejects.toThrow(/not found/i);
  });

  test("deleteMcpAccessTokens removes that user's access and refresh tokens for the MCP provider only", async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    accessTokens.push({ pk: 1, user: 77 }, { pk: 2, user: 77 }, { pk: 3, user: 88 });
    refreshTokens.push({ pk: 4, user: 77 }, { pk: 5, user: 88 });
    // More than one page of the user's tokens: every page is read before anything is deleted.
    for (let pk = 100; pk < 230; pk++) accessTokens.push({ pk, user: 77 });
    await adminSvc().deleteMcpAccessTokens(USER);
    expect(accessTokens.map((t) => t.pk)).toEqual([3]);
    expect(refreshTokens.map((t) => t.pk)).toEqual([5]);
    expect(
      calls
        .filter((c) => c.path.startsWith('/api/v3/oauth2/'))
        .every((c) => c.path.includes('provider=5') || c.method === 'DELETE'),
    ).toBe(true);
  });

  test('token deletion uses the admin bootstrap token (Authentik owner-filters its token endpoints) and refuses without one', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    accessTokens.push({ pk: 1, user: 77 });
    await expect(svc().deleteMcpAccessTokens(USER)).rejects.toThrow(/BOOTSTRAP_TOKEN/);
    expect(accessTokens).toHaveLength(1);
    calls = [];
    await adminSvc().deleteMcpAccessTokens(USER);
    expect(
      calls.filter((c) => c.path.startsWith('/api/v3/oauth2/')).every((c) => c.auth === 'Bearer bootstrap-token'),
    ).toBe(true);
    expect(accessTokens).toHaveLength(0);
  });

  test('deleteMcpAccessTokens before the provider exists is a no-op', async () => {
    await expect(adminSvc().deleteMcpAccessTokens(USER)).resolves.toBeUndefined();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });
});

describe('Mock and None', () => {
  test('None refuses: OAuth needs HOLA_AUTH_MODE=authentik', async () => {
    const n = new NoneProvisionerService();
    await expect(n.ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS })).rejects.toThrow(
      /HOLA_AUTH_MODE=authentik/,
    );
    await expect(n.setMcpAccess(USER, true)).rejects.toThrow(/HOLA_AUTH_MODE=authentik/);
  });

  test('Mock records the calls and answers deterministically', async () => {
    const m = new MockProvisionerService();
    expect((await m.ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS })).applicationSlug).toBe(
      'hola-mcp',
    );
    expect(await m.setMcpAccess(USER, true)).toEqual({ username: 'mock-user' });
    await m.deleteMcpAccessTokens(USER);
    expect(m.mcpCalls).toEqual([`ensure:${RESOURCE}`, `group:add:${USER}`, `tokens:delete:${USER}`]);
  });
});
