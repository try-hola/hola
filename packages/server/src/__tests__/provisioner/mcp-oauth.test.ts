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
    if (p === '/api/v3/propertymappings/all/') {
      const std = ['openid', 'email', 'profile'].map((s) => ({
        pk: `scope-${s}`,
        managed: `goauthentik.io/providers/oauth2/scope-${s}`,
        scope_name: s,
      }));
      const name = url.searchParams.get('name');
      return json({ results: name ? mappings.filter((m) => m.name === name) : [...std, ...mappings] });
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
    if (p === '/api/v3/providers/oauth2/' && method === 'POST') {
      provider = { pk: 5, client_secret: 'generated-client-secret', ...body };
      return json(provider, 201);
    }
    if (p === '/api/v3/providers/oauth2/5/' && method === 'GET') return json(provider);
    if (p === '/api/v3/providers/oauth2/5/' && method === 'PATCH') {
      Object.assign(provider, body);
      return json(provider);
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
      return json({
        results: admin ? accessTokens.filter((t) => String(t.user) === url.searchParams.get('user')) : [],
      });
    if (p === '/api/v3/oauth2/refresh_tokens/' && method === 'GET')
      return json({
        results: admin ? refreshTokens.filter((t) => String(t.user) === url.searchParams.get('user')) : [],
      });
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
      clientSecret: 'generated-client-secret',
    });
    expect(r.clientId).toMatch(/^[0-9a-f-]{36}$/);
    expect(provider).toMatchObject({
      name: 'hola-mcp',
      client_type: 'public',
      sub_mode: 'user_uuid',
      issuer_mode: 'per_provider',
      access_token_validity: 'minutes=5',
      include_claims_in_id_token: true,
      signing_key: 'signkey',
      redirect_uris: [{ matching_mode: 'strict', url: REDIRECTS[0] }],
    });
    expect(provider.client_secret).toBe('generated-client-secret');
    expect(app).toMatchObject({ slug: 'hola-mcp', provider: 5, policy_engine_mode: 'all' });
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

  // Authentik 2026.5+ refuses an authorization request whose grant type the provider does not list,
  // and a provider created through the API without the list gets an empty one.
  test('the provider allows exactly the authorization-code and refresh grants, and drift there is restored', async () => {
    await svc().ensureMcpResource({ resource: RESOURCE, redirectUris: REDIRECTS });
    expect(calls.find((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/')!.body.grant_types).toEqual([
      'authorization_code',
      'refresh_token',
    ]);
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
