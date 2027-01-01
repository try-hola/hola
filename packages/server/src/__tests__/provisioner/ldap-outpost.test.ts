/**
 * Contract tests for automatic LDAP outpost provisioning.
 *
 * The `authentik-ldap` container authenticates with an outpost token that only
 * exists after Authentik is running. Creating the provider + outpost used to be a
 * manual click-through, and an empty token makes the outpost exit and restart-loop
 * — so this path is what turns LDAP into a component that comes up on its own.
 *
 * Asserts the documented Authentik REST calls against a mocked `fetch`: reuse
 * before create (so upgrades don't duplicate), the token read via `view_key`, and
 * that it authenticates with the ADMIN bootstrap token rather than widening the
 * least-privilege scoped account. It also ensures the directory-search grant bind
 * accounts get: group `hola-ldap-bind` carrying role `hola-ldap-search`. No live
 * Authentik.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';

import { RealAuthentikProvisionerService } from '../../services/core/provisioner';
import type { AuthConfig } from '../../config/auth';
import { FakeAuthentikRbac } from '../helpers/fake-authentik-rbac';

const BOOTSTRAP_TOKEN = 'admin-bootstrap-token';

const CONFIG: AuthConfig = {
  mode: 'authentik',
  authentikUrl: 'http://authentik-server:9000',
  authentikPublicUrl: 'https://auth.example.com',
  authentikBootstrapToken: BOOTSTRAP_TOKEN,
  fetchTimeoutMs: 5000,
  ldapHost: 'authentik-ldap',
  ldapPort: '3389',
  ldapBaseDn: 'dc=hola,dc=internal',
};

interface RecordedCall {
  method: string;
  path: string;
  search: URLSearchParams;
  body?: Record<string, unknown>;
  authorization?: string;
}

let calls: RecordedCall[] = [];
let originalFetch: typeof globalThis.fetch;
/** Roles, groups and the user list; reset before each test. */
let rbac: FakeAuthentikRbac;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** `existingOutpost` toggles between the fresh-provision and reuse paths. */
function installFetch(
  opts: {
    /** `true`, or the provider with the bind flow (`authorization_flow`) it holds. */
    existingProvider?: boolean | { authorization_flow: string };
    existingOutpost?: { providers: number[] } | null;
    existingApplication?: { provider: number } | null;
    tokenKey?: string;
  } = {},
) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
    calls.push({ method, path: url.pathname, search: url.searchParams, body, authorization });

    const fromRbac = rbac.answer(method, url, body, authorization);
    if (fromRbac) return fromRbac;

    if (method === 'GET' && url.pathname === '/api/v3/providers/ldap/') {
      const flow = typeof opts.existingProvider === 'object' ? opts.existingProvider : {};
      return json({ results: opts.existingProvider ? [{ pk: 99, name: 'hola-ldap', ...flow }] : [] });
    }
    if (method === 'PATCH' && url.pathname === '/api/v3/providers/ldap/99/') {
      return json({ pk: 99, name: 'hola-ldap', ...body });
    }
    if (method === 'GET' && url.pathname.startsWith('/api/v3/flows/instances/')) {
      // Distinct pks per slug so the assertions prove which flow was resolved.
      const slug = url.pathname.split('/').filter(Boolean).pop() ?? '';
      const pk = slug.includes('invalidation')
        ? 'flow-invalidation'
        : slug === 'default-authentication-flow'
          ? 'flow-authentication'
          : 'flow-authorization';
      return json({ pk });
    }
    if (method === 'POST' && url.pathname === '/api/v3/providers/ldap/') {
      return json({ pk: 99 }, 201);
    }
    if (url.pathname === '/api/v3/core/applications/hola-ldap/') {
      if (method === 'GET') {
        return opts.existingApplication
          ? json({ pk: 'app-uuid', provider: opts.existingApplication.provider })
          : json({ detail: 'Not found.' }, 404);
      }
      if (method === 'PATCH') return json({ pk: 'app-uuid' });
    }
    if (method === 'POST' && url.pathname === '/api/v3/core/applications/') {
      return json({ pk: 'app-uuid', slug: 'hola-ldap' }, 201);
    }
    if (method === 'GET' && url.pathname === '/api/v3/outposts/instances/') {
      return json({
        results: opts.existingOutpost
          ? [
              {
                pk: 'outpost-uuid',
                name: 'hola-ldap',
                token_identifier: 'ak-outpost-id',
                providers: opts.existingOutpost.providers,
              },
            ]
          : [],
      });
    }
    if (method === 'POST' && url.pathname === '/api/v3/outposts/instances/') {
      return json({ pk: 'outpost-uuid', token_identifier: 'ak-outpost-id', providers: [99] }, 201);
    }
    if (method === 'PATCH' && url.pathname.startsWith('/api/v3/outposts/instances/')) {
      return json({ pk: 'outpost-uuid', token_identifier: 'ak-outpost-id' });
    }
    if (method === 'GET' && url.pathname === '/api/v3/core/tokens/ak-outpost-id/view_key/') {
      return json({ key: opts.tokenKey ?? 'outpost-secret-token' });
    }
    return json({ detail: `unexpected ${method} ${url.pathname}` }, 500);
  }) as typeof globalThis.fetch;
}

function find(method: string, path: string): RecordedCall | undefined {
  return calls.find((c) => c.method === method && c.path === path);
}

describe('ensureLdapOutpost', () => {
  beforeEach(() => {
    calls = [];
    rbac = new FakeAuthentikRbac(BOOTSTRAP_TOKEN);
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('provisions provider + outpost and returns the token on a fresh install', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const result = await svc.ensureLdapOutpost();

    expect(result.token).toBe('outpost-secret-token');
    expect(result.baseDn).toBe('dc=hola,dc=internal');

    // Provider carries the configured base DN and BOTH resolved flows.
    // invalidation_flow is required on providers from Authentik 2024.10 —
    // omitting it 400s, which silently leaves the outpost unprovisioned.
    // authorization_flow is the BIND flow, which the outpost runs unauthenticated
    // for every bind: it has to be the authentication flow, since an authorization
    // flow requires an authenticated user and refuses every bind.
    const createProvider = find('POST', '/api/v3/providers/ldap/');
    expect(createProvider?.body).toMatchObject({
      name: 'hola-ldap',
      base_dn: 'dc=hola,dc=internal',
      authorization_flow: 'flow-authentication',
      invalidation_flow: 'flow-invalidation',
    });
    expect(find('GET', '/api/v3/flows/instances/default-authentication-flow/')).toBeDefined();

    // Looked up with the same filter every other provider lookup uses; a bare
    // `?name=` is not a supported filter and would not narrow the list.
    expect(find('GET', '/api/v3/providers/ldap/')?.search.get('name__iexact')).toBe('hola-ldap');

    // Outpost is type ldap and bound to that provider.
    const createOutpost = find('POST', '/api/v3/outposts/instances/');
    expect(createOutpost?.body).toMatchObject({ name: 'hola-ldap', type: 'ldap', providers: [99] });

    // The provider MUST be backed by an application. Authentik only serves an
    // outpost the providers that have one, so without this the outpost starts,
    // authenticates, and panics with "no ldap provider defined".
    const createApp = find('POST', '/api/v3/core/applications/');
    expect(createApp?.body).toMatchObject({ slug: 'hola-ldap', provider: 99 });

    // Token is read back by identifier — Authentik never returns keys on list.
    expect(find('GET', '/api/v3/core/tokens/ak-outpost-id/view_key/')).toBeDefined();
  });

  test('re-points an application left bound to a stale provider', async () => {
    installFetch({
      existingProvider: true,
      existingApplication: { provider: 7 },
      existingOutpost: { providers: [99] },
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.ensureLdapOutpost();

    // Otherwise the outpost keeps serving nothing after the provider is recreated.
    const patch = calls.find((c) => c.method === 'PATCH' && c.path === '/api/v3/core/applications/hola-ldap/');
    expect(patch?.body).toMatchObject({ provider: 99 });
    expect(find('POST', '/api/v3/core/applications/')).toBeUndefined();
  });

  test('leaves a correctly bound application alone', async () => {
    installFetch({
      existingProvider: true,
      existingApplication: { provider: 99 },
      existingOutpost: { providers: [99] },
    });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.ensureLdapOutpost();

    expect(calls.some((c) => c.path === '/api/v3/core/applications/hola-ldap/' && c.method === 'PATCH')).toBe(false);
    expect(find('POST', '/api/v3/core/applications/')).toBeUndefined();
  });

  test('reuses an existing provider and outpost instead of duplicating them', async () => {
    installFetch({ existingProvider: true, existingOutpost: { providers: [99] } });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    const result = await svc.ensureLdapOutpost();

    expect(result.token).toBe('outpost-secret-token');
    // Re-running on every upgrade must not create a second provider/outpost.
    expect(find('POST', '/api/v3/providers/ldap/')).toBeUndefined();
    expect(find('POST', '/api/v3/outposts/instances/')).toBeUndefined();
    // Binding already correct, so no needless PATCH either.
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  test('moves a provider an earlier release made off the authorization flow, onto the authentication flow', async () => {
    installFetch({
      existingProvider: { authorization_flow: 'flow-authorization' },
      existingApplication: { provider: 99 },
      existingOutpost: { providers: [99] },
    });
    await new RealAuthentikProvisionerService(CONFIG).ensureLdapOutpost();

    expect(calls.filter((c) => c.method === 'PATCH').map((c) => ({ path: c.path, body: c.body }))).toEqual([
      { path: '/api/v3/providers/ldap/99/', body: { authorization_flow: 'flow-authentication' } },
    ]);
    expect(find('POST', '/api/v3/providers/ldap/')).toBeUndefined();
  });

  test('leaves a provider on the authentication flow, or on a bind flow an operator chose, alone', async () => {
    for (const flow of ['flow-authentication', 'flow-operator-ldap-bind']) {
      calls = [];
      installFetch({
        existingProvider: { authorization_flow: flow },
        existingApplication: { provider: 99 },
        existingOutpost: { providers: [99] },
      });
      await new RealAuthentikProvisionerService(CONFIG).ensureLdapOutpost();
      expect({ flow, patches: calls.filter((c) => c.method === 'PATCH').map((c) => c.path) }).toEqual({
        flow,
        patches: [],
      });
    }
  });

  test('re-attaches the provider when an existing outpost lost its binding', async () => {
    installFetch({ existingProvider: true, existingOutpost: { providers: [] } });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.ensureLdapOutpost();

    // Otherwise the outpost would serve an empty directory tree.
    const patch = calls.find((c) => c.method === 'PATCH' && c.path.startsWith('/api/v3/outposts/instances/'));
    expect(patch?.body).toMatchObject({ providers: [99] });
  });

  test('authenticates with the admin bootstrap token, not the scoped account', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService(CONFIG);

    await svc.ensureLdapOutpost();

    // Reading a token key and creating outposts are broader rights than
    // day-to-day provisioning; keeping them on the bootstrap token means the
    // least-privilege scoped account stays exactly as narrow as it already is.
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.authorization).toBe(`Bearer ${BOOTSTRAP_TOKEN}`);
    }
  });

  test('fails clearly when no bootstrap token is configured', async () => {
    installFetch();
    const svc = new RealAuthentikProvisionerService({ ...CONFIG, authentikBootstrapToken: undefined });

    await expect(svc.ensureLdapOutpost()).rejects.toThrow(/bootstrap token/i);
  });

  test('rejects an empty token rather than wiring one that crash-loops the outpost', async () => {
    installFetch({ tokenKey: '' });
    const svc = new RealAuthentikProvisionerService(CONFIG);

    // An empty AUTHENTIK_TOKEN is precisely what makes the container exit and
    // restart forever, so it must never be written to .env as if it succeeded.
    await expect(svc.ensureLdapOutpost()).rejects.toThrow(/empty LDAP outpost token/i);
  });
  test('ensures group hola-ldap-bind carrying role hola-ldap-search, which holds directory search', async () => {
    installFetch();
    await new RealAuthentikProvisionerService(CONFIG).ensureLdapOutpost();

    const role = rbac.roleByName('hola-ldap-search')!;
    expect([...role.permissions]).toEqual(['authentik_providers_ldap.search_full_directory']);
    const group = rbac.groupByName('hola-ldap-bind')!;
    expect(group.roles).toEqual([role.uuid]);
    expect(find('POST', '/api/v3/core/groups/')?.body).toEqual({ name: 'hola-ldap-bind', roles: [role.uuid] });
    // Through a role, on every Authentik version: never a direct grant.
    expect(calls.some((c) => c.path.includes('/assigned_by_users/'))).toBe(false);
  });

  test('a second start changes nothing but the repeated grant', async () => {
    installFetch({
      existingProvider: true,
      existingOutpost: { providers: [99] },
      existingApplication: { provider: 99 },
    });
    await new RealAuthentikProvisionerService(CONFIG).ensureLdapOutpost();
    const before = rbac.writes().length;

    await new RealAuthentikProvisionerService(CONFIG).ensureLdapOutpost();

    expect(
      rbac
        .writes()
        .slice(before)
        .map((c) => `${c.method} ${c.path}`),
    ).toEqual(['POST /api/v3/rbac/permissions/assigned_by_roles/role-1/assign/']);
    expect(rbac.roles.size).toBe(1);
    expect(rbac.groups.size).toBe(1);
  });

  test('adds the bind accounts an older release made to the group, and only those', async () => {
    rbac.userPageSize = 2; // two pages
    rbac.users.push(
      { pk: 50, username: 'hola-nextcloud-1a2b3c4d-ldap', path: 'goauthentik.io/outposts/ldap' },
      { pk: 51, username: 'hola-gitea-9f8e7d6c-ldap', path: 'goauthentik.io/outposts/ldap' },
      { pk: 52, username: 'someone-else', path: 'goauthentik.io/outposts/ldap' },
      { pk: 53, username: 'hola-admin', path: 'users' },
    );
    // pk 51 is already a member from an earlier start.
    const role = rbac.addRole('hola-ldap-search', ['authentik_providers_ldap.search_full_directory']);
    rbac.addGroup('hola-ldap-bind', [role.uuid], [51]);
    // pk 50's old direct grant, migrated to a role by Authentik 2025.12: left alone.
    const migrated = rbac.addRole('ak-migrated-role--user-50', ['authentik_providers_ldap.search_full_directory']);
    rbac.userRoles.set(50, [migrated.uuid]);
    installFetch();

    await new RealAuthentikProvisionerService(CONFIG).ensureLdapOutpost();

    expect(rbac.groupByName('hola-ldap-bind')!.users.sort()).toEqual([50, 51]);
    expect(calls.filter((c) => c.path.endsWith('/add_user/')).map((c) => c.body)).toEqual([{ pk: 50 }]);
    expect(
      calls.filter((c) => c.method === 'GET' && c.path === '/api/v3/core/users/').map((c) => c.search.get('page')),
    ).toEqual(['1', '2']);
    expect(calls.find((c) => c.path === '/api/v3/core/users/')!.search.get('path')).toBe(
      'goauthentik.io/outposts/ldap',
    );
    expect(rbac.roles.get(migrated.uuid)).toBeDefined();
    expect(rbac.userRoles.get(50)).toEqual([migrated.uuid]);
  });

  test('a failure to ensure the search group fails the call, loudly', async () => {
    rbac.failures.set('POST /api/v3/rbac/roles/', [403]);
    installFetch();

    await expect(new RealAuthentikProvisionerService(CONFIG).ensureLdapOutpost()).rejects.toThrow(
      /POST \/api\/v3\/rbac\/roles\/ failed: 403/,
    );
    // Nothing further is done with a half-made directory.
    expect(find('POST', '/api/v3/outposts/instances/')).toBeUndefined();
  });

  test('an LDAP deploy racing the start-up pass creates the role and the group once', async () => {
    installFetch();
    const scopedToken = 'scoped-tok';
    rbac.tokenUsers.set(scopedToken, 9);
    const provisioner = rbac.addRole('hola-provisioner', ['authentik_core.add_user_to_group']);
    rbac.addGroup('hola-provisioner', [provisioner.uuid], [9]);
    const answer = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url.pathname === '/api/v3/core/users/me/') {
        return json({ user: { pk: 1, username: 'akadmin', is_superuser: true } });
      }
      if (method === 'POST' && url.pathname === '/api/v3/core/users/') return json({ pk: 88 }, 201);
      if (method === 'POST' && url.pathname === '/api/v3/core/users/88/set_password/') {
        return new Response(null, { status: 204 });
      }
      return answer(input, init);
    }) as typeof globalThis.fetch;
    const svc = new RealAuthentikProvisionerService({ ...CONFIG, authentikApiToken: scopedToken });

    await Promise.all([
      svc.ensureLdapOutpost(),
      svc.provision({
        deploymentId: 'nextcloud-1a2b3c4d',
        appName: 'nextcloud',
        mode: 'native-ldap',
        host: 'nc.example.com',
        ldap: { env: { host: 'H', port: 'P', bindDn: 'D', bindPassword: 'W', baseDn: 'B' } },
      }),
    ]);

    expect(calls.filter((c) => c.method === 'POST' && c.path === '/api/v3/rbac/roles/').length).toBe(1);
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/api/v3/core/groups/').length).toBe(1);
    expect(rbac.groupByName('hola-ldap-bind')!.users).toEqual([88]);
    // The role and the group are the admin token's; the member is added by the provisioning account.
    const add = calls.find((c) => c.path.endsWith('/add_user/') && (c.body as { pk: number }).pk === 88)!;
    expect(add.authorization).toBe(`Bearer ${scopedToken}`);
    expect(rbac.permissionsOf(88).has('authentik_providers_ldap.search_full_directory')).toBe(true);
  });
});
