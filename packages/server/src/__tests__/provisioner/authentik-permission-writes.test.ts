/**
 * The provisioner's permission writes against a slow Authentik (the rc.28 MCP
 * qualification: a recovery start failed because the assign POST of the whole
 * permission set ran past the 5 s bound four times in a row).
 *
 * - A role that already holds the set gets no assign POST; a role missing some
 *   permissions gets exactly those.
 * - Concurrent jobs in one process share one bootstrap, and a later job repeats none of it.
 * - The assign POST has its own, longer bound, and a write that runs past it is not
 *   repeated; every other call keeps `fetchTimeoutMs`.
 *
 * No live Authentik: `fetch` is a stub over FakeAuthentikRbac, backoff goes through an
 * injected sleep, and the only real timers are the short per-attempt bounds below.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { PROVISIONER_PERMISSIONS, RealAuthentikProvisionerService } from '../../services/core/provisioner';
import type { AuthConfig } from '../../config/auth';
import { FakeAuthentikRbac, type FakeRbacCall } from '../helpers/fake-authentik-rbac';

const CONFIG: AuthConfig = {
  mode: 'authentik',
  authentikUrl: 'http://authentik-server:9000',
  authentikPublicUrl: 'https://auth.example.com',
  authentikApiToken: undefined,
  authentikBootstrapToken: 'admin-tok',
  fetchTimeoutMs: 5000,
  ldapHost: 'authentik-ldap',
  ldapPort: '3389',
  ldapBaseDn: 'dc=hola,dc=internal',
};

const OIDC_INPUT = {
  deploymentId: 'gitea-abcdef0123456789',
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

const ASSIGN = /^\/api\/v3\/rbac\/permissions\/assigned_by_roles\/[^/]+\/assign\/$/;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Answer after `ms`, or reject as fetch does when the caller's signal aborts first. */
function after(ms: number, signal: AbortSignal | null | undefined, answer: () => Response): Promise<Response> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(answer()), ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      reject(error);
    });
  });
}

let originalFetch: typeof globalThis.fetch;
let rbac: FakeAuthentikRbac;
/** Every request, recorded when it is sent (so one the client gave up on is listed too). */
let calls: FakeRbacCall[];
/** Milliseconds before the fake answers a `METHOD /pathname` (uuids and pks included). */
let delays: Map<string, number>;
let serviceAccountExists: boolean;
let tokenCreated: boolean;
let sleeps: number[];

function svc(config: Partial<AuthConfig> = {}) {
  return new RealAuthentikProvisionerService(
    { ...CONFIG, ...config },
    {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0,
    },
  );
}

/** The provisioner role already holds `held`, its group carries it, and the account is in it. */
function existingInstall(held: readonly string[]) {
  serviceAccountExists = true;
  tokenCreated = true;
  const role = rbac.addRole('hola-provisioner', [...held]);
  rbac.addGroup('hola-provisioner', [role.uuid], [9]);
  return role;
}

const assignPosts = () => calls.filter((c) => c.method === 'POST' && ASSIGN.test(c.path));

beforeEach(() => {
  rbac = new FakeAuthentikRbac('admin-tok');
  rbac.tokenUsers.set('scoped-key-xyz', 9);
  calls = [];
  delays = new Map();
  serviceAccountExists = false;
  tokenCreated = false;
  sleeps = [];
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    calls.push({ method, path: url.pathname + url.search, auth, body });
    const answer = (): Response => {
      const serviceAccount = url.pathname === '/api/v3/core/users/service_account/';
      const byUsername = url.pathname === '/api/v3/core/users/' && url.searchParams.has('username');
      if (!serviceAccount && !byUsername) {
        const fromRbac = rbac.answer(method, url, body, auth);
        if (fromRbac) return fromRbac;
      }
      if (method === 'GET' && byUsername) return json({ results: serviceAccountExists ? [{ pk: 9 }] : [] });
      if (method === 'POST' && serviceAccount) {
        serviceAccountExists = true;
        return json({ user_pk: 9, username: 'hola-provisioner' }, 201);
      }
      if (method === 'GET' && url.pathname === '/api/v3/core/tokens/hola-provisioner-token/view_key/') {
        return tokenCreated ? json({ key: 'scoped-key-xyz' }) : new Response('gone', { status: 404 });
      }
      if (method === 'POST' && url.pathname === '/api/v3/core/tokens/') {
        tokenCreated = true;
        return json({ pk: 1 }, 201);
      }
      if (method === 'GET' && url.pathname.startsWith('/api/v3/flows/instances/')) return json({ pk: 'flow' });
      if (method === 'GET' && url.pathname === '/api/v3/propertymappings/all/') {
        return json({
          results: [{ pk: 'm', managed: 'goauthentik.io/providers/oauth2/scope-openid', scope_name: 'openid' }],
        });
      }
      if (method === 'POST' && url.pathname === '/api/v3/providers/oauth2/') {
        return json({ pk: 1, client_id: body.client_id, client_secret: body.client_secret }, 201);
      }
      if (method === 'POST' && url.pathname === '/api/v3/core/applications/') return json({ pk: 2 }, 201);
      if (method === 'DELETE' && url.pathname.startsWith('/api/v3/providers/oauth2/')) {
        return new Response(null, { status: 204 });
      }
      return new Response('unexpected', { status: 500 });
    };
    const key = `${method} ${url.pathname}`;
    const delay = [...delays].find(([k]) => (k.startsWith('re:') ? new RegExp(k.slice(3)).test(key) : k === key))?.[1];
    return delay === undefined ? answer() : after(delay, init?.signal, answer);
  }) as typeof globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('permission writes: only what Authentik does not hold yet', () => {
  test('no assign POST when the role already holds the whole set', async () => {
    const role = existingInstall(PROVISIONER_PERMISSIONS);
    const result = await svc().provision(OIDC_INPUT);

    expect(result.ref.providerPk).toBe(1);
    expect(assignPosts()).toEqual([]);
    // It read the role's permissions with the admin token to know that.
    const read = calls.find((c) => c.method === 'GET' && c.path.startsWith('/api/v3/rbac/permissions/'))!;
    expect(read.path).toContain(`role=${role.uuid}`);
    expect(read.auth).toBe('Bearer admin-tok');
    // And the start wrote nothing to the role, the group or its members.
    expect(
      rbac.writes().filter((c) => c.path.startsWith('/api/v3/rbac/') || c.path.startsWith('/api/v3/core/groups/')),
    ).toEqual([]);
  });

  test('only the missing permissions are posted, and what the role holds beside them is kept', async () => {
    const missing = PROVISIONER_PERMISSIONS.filter((p) => p.startsWith('authentik_policies'));
    expect(missing.length).toBeGreaterThan(0);
    const held = PROVISIONER_PERMISSIONS.filter((p) => !missing.includes(p));
    const role = existingInstall([...held, 'authentik_core.view_token']);

    await svc().provision(OIDC_INPUT);

    expect(assignPosts().length).toBe(1);
    expect([...(assignPosts()[0].body!.permissions as string[])].sort()).toEqual([...missing].sort());
    expect(assignPosts()[0].auth).toBe('Bearer admin-tok');
    for (const perm of PROVISIONER_PERMISSIONS) expect(role.permissions.has(perm)).toBe(true);
    expect(role.permissions.has('authentik_core.view_token')).toBe(true);
  });

  test('the role is read page by page: a set spread over pages is still seen whole', async () => {
    rbac.permissionPageSize = 7; // the set is several pages at this size
    existingInstall(PROVISIONER_PERMISSIONS);

    await svc().provision(OIDC_INPUT);

    const pages = calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/v3/rbac/permissions/'));
    expect(pages.length).toBe(Math.ceil(PROVISIONER_PERMISSIONS.length / 7));
    expect(pages.map((c) => new URL(c.path, 'http://x').searchParams.get('page'))).toEqual(
      pages.map((_, i) => String(i + 1)),
    );
    expect(assignPosts()).toEqual([]);
  });

  test('a role created in this run is not read back: the whole set is posted once', async () => {
    await svc().provision(OIDC_INPUT);
    expect(calls.some((c) => c.method === 'GET' && c.path.startsWith('/api/v3/rbac/permissions/'))).toBe(false);
    expect(assignPosts().length).toBe(1);
    expect([...(assignPosts()[0].body!.permissions as string[])].sort()).toEqual([...PROVISIONER_PERMISSIONS].sort());
  });

  test('a second start in a new process makes no assign POST', async () => {
    await svc().provision(OIDC_INPUT);
    expect(assignPosts().length).toBe(1);

    await svc().provision({ ...OIDC_INPUT, deploymentId: 'gitea-second000000000' });
    expect(assignPosts().length).toBe(1);
  });

  test('a failed read of the role fails the bootstrap (never a blind write), and a later call retries', async () => {
    const role = existingInstall(PROVISIONER_PERMISSIONS.slice(1));
    rbac.failures.set('GET /api/v3/rbac/permissions/', [403]);
    const s = svc();
    await expect(s.provision(OIDC_INPUT)).rejects.toThrow('GET /api/v3/rbac/permissions/');

    await s.provision(OIDC_INPUT);
    // Every write came after a read that answered, and named only what was missing.
    expect(assignPosts().length).toBeGreaterThan(0);
    for (const post of assignPosts()) expect(post.body!.permissions).toEqual([PROVISIONER_PERMISSIONS[0]]);
    expect(role.permissions.size).toBe(PROVISIONER_PERMISSIONS.length);
  });
});

describe('the bootstrap is shared by concurrent jobs and done once per process', () => {
  test('five concurrent first jobs share one bootstrap', async () => {
    delays.set('re:^POST /api/v3/rbac/permissions/assigned_by_roles/', 30); // every job is waiting on it
    const s = svc();
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => s.provision({ ...OIDC_INPUT, deploymentId: `gitea-${n}000000000000000` })),
    );

    expect(results.every((r) => r.ref.providerPk === 1)).toBe(true);
    expect(calls.filter((c) => c.path === '/api/v3/core/users/service_account/').length).toBe(1);
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/api/v3/rbac/roles/').length).toBe(1);
    expect(assignPosts().length).toBe(1);
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/api/v3/core/tokens/').length).toBe(1);
    // Every provisioning call ran with the one scoped token.
    const providerPosts = calls.filter((c) => c.method === 'POST' && c.path === '/api/v3/providers/oauth2/');
    expect(providerPosts.length).toBe(5);
    expect(providerPosts.every((c) => c.auth === 'Bearer scoped-key-xyz')).toBe(true);
  });

  test('a later job in the same process repeats none of it', async () => {
    const s = svc();
    await s.provision(OIDC_INPUT);
    const before = calls.length;
    await s.provision({ ...OIDC_INPUT, deploymentId: 'gitea-later00000000000' });
    const later = calls.slice(before);
    expect(later.some((c) => c.auth === 'Bearer admin-tok')).toBe(false);
    expect(later.some((c) => c.path.startsWith('/api/v3/rbac/'))).toBe(false);
  });

  test('concurrent jobs all see a failed bootstrap, and the next job retries it', async () => {
    rbac.failures.set('POST /api/v3/rbac/roles/', [400]);
    delays.set('POST /api/v3/rbac/roles/', 30); // every job joins the attempt before it fails
    const s = svc();
    const rolePosts = () => calls.filter((c) => c.method === 'POST' && c.path === '/api/v3/rbac/roles/').length;
    const jobs = [1, 2, 3].map((n) =>
      s.provision({ ...OIDC_INPUT, deploymentId: `gitea-${n}000000000000000` }).then(
        () => 'ok',
        (e: Error) => e.message,
      ),
    );
    // While the attempt is in flight, the three jobs are waiting on the same one.
    await new Promise((r) => setTimeout(r, 15));
    expect(rolePosts()).toBe(1);
    expect(calls.filter((c) => c.path.startsWith('/api/v3/core/users/?username=')).length).toBe(1);
    const outcomes = await Promise.all(jobs);
    expect(outcomes.every((o) => o.includes('POST /api/v3/rbac/roles/ failed: 400'))).toBe(true);

    // Not cached as a failure: the next job bootstraps again and succeeds.
    const result = await s.provision(OIDC_INPUT);
    expect(result.ref.providerPk).toBe(1);
    expect(rolePosts()).toBeGreaterThan(1);
    for (const perm of PROVISIONER_PERMISSIONS) expect(rbac.permissionsOf(9).has(perm)).toBe(true);
  });
});

describe('the bound of a permission write', () => {
  test('the assign POST gets the longer bound; an ordinary call keeps fetchTimeoutMs', async () => {
    // Slower than fetchTimeoutMs, well inside permissionWriteTimeoutMs.
    delays.set('re:^POST /api/v3/rbac/permissions/assigned_by_roles/', 80);
    const result = await svc({ fetchTimeoutMs: 25, permissionWriteTimeoutMs: 2000 }).provision(OIDC_INPUT);
    expect(result.ref.providerPk).toBe(1);
    expect(assignPosts().length).toBe(1);
    expect(sleeps).toEqual([]);

    // The same delay on an ordinary call times out at fetchTimeoutMs.
    delays.clear();
    delays.set('POST /api/v3/core/applications/', 80);
    await expect(
      svc({ fetchTimeoutMs: 25, permissionWriteTimeoutMs: 2000 }).provision({
        ...OIDC_INPUT,
        deploymentId: 'gitea-ordinary000000000',
      }),
    ).rejects.toThrow(
      /POST \/api\/v3\/core\/applications\/ timed out after 25 ms|failed to create Authentik application/,
    );
  });

  test('an assign POST that runs past its bound is not repeated, and the error names its own setting', async () => {
    delays.set('re:^POST /api/v3/rbac/permissions/assigned_by_roles/', 500);
    // The LDAP search role's grant: one chain of calls, so every assign POST is this one's.
    const error = await svc({ fetchTimeoutMs: 1000, permissionWriteTimeoutMs: 40 })
      .ensureLdapOutpost()
      .then(
        () => undefined,
        (e: Error) => e,
      );

    expect(error).toBeDefined();
    expect(assignPosts().length).toBe(1);
    expect(sleeps).toEqual([]);
    expect(error!.message).toContain('/assign/ timed out after 40 ms');
    expect(error!.message).toContain('not retried after 1 attempt');
    expect(error!.message).toContain('HOLA_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS=40 ms');
    expect(error!.message).not.toContain('HOLA_AUTHENTIK_FETCH_TIMEOUT_MS');
  });

  test('a gateway error on the assign POST is still retried with backoff', async () => {
    rbac.failures.set('POST /api/v3/rbac/permissions/assigned_by_roles/role-1/assign/', [503, 502]);
    await svc().provision(OIDC_INPUT);
    expect(assignPosts().length).toBe(3);
    expect(sleeps).toEqual([1000, 2000]);
    for (const perm of PROVISIONER_PERMISSIONS) expect(rbac.permissionsOf(9).has(perm)).toBe(true);
  });

  test('every other call of the bootstrap keeps fetchTimeoutMs', async () => {
    delays.set('GET /api/v3/rbac/roles/', 80);
    const error = await svc({ fetchTimeoutMs: 25, permissionWriteTimeoutMs: 5000 })
      .provision(OIDC_INPUT)
      .then(
        () => undefined,
        (e: Error) => e,
      );
    expect(error!.message).toContain('GET /api/v3/rbac/roles/?name=hola-provisioner timed out after 25 ms');
    expect(error!.message).toContain('gave up after 4 attempts');
    expect(error!.message).toContain('HOLA_AUTHENTIK_FETCH_TIMEOUT_MS=25 ms');
  });
});
