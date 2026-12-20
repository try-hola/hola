/**
 * Credential boundaries over HTTP (spec 012, US4): the session cookie is an
 * opaque server-side session and nothing else; only the admin key opens one;
 * logins are throttled; log text is redacted for principals without
 * `read:secrets`; and every mutation and administrator read is refused to the
 * read-only principal an authenticated non-admin receives.
 *
 * Auth is disabled in the test service graph (the middleware substitutes a
 * wildcard principal), so the auth paths are driven with the feature flag
 * turned on for the duration of a test, and principals are presented through
 * `route()` exactly as `secret-read-authorization.test.ts` does.
 */
import { describe, test, expect, beforeAll, afterAll, afterEach, beforeEach } from 'bun:test';

import { AUTH_API } from '@hola/shared';
import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';
import {
  SESSION_COOKIE,
  authorizeRequest,
  createAuthMiddleware,
  getRequiredCapability,
  principalHasCapability,
} from '../../middleware/auth';
import { featureFlags } from '../../config/features';
import { READONLY_CAPABILITIES } from '../../services/auth/oidc-provider';
import { route } from '../../server';
import { ClientAddressResolver, TrustedProxies, recordPeerAddress } from '../../services/auth/client-address';
import { getServices } from '../../services/simple-factory';
import type { Principal } from '../../services/auth/auth-service';
import {
  REDACTED,
  redactKnownSecrets,
  secretsFromCompose,
  secretsFromDotenv,
} from '../../services/core/secret-redaction';
import { MCP_VOLUMES } from '../../services/core/mcp/types';
import { composeDoc } from '../mcp/compose-helpers';

const ADMIN: Principal = {
  id: 'admin',
  type: 'user',
  name: 'Administrator',
  roles: ['admin'],
  capabilities: ['*'],
  metadata: { provider: 'admin-key' },
};
const READONLY: Principal = {
  id: 'user-1',
  type: 'user',
  name: 'Viewer',
  roles: ['user'],
  capabilities: [...READONLY_CAPABILITIES],
};

function withPrincipal(req: Request, principal: Principal): Request {
  (req as Request & { authContext?: unknown }).authContext = { isAuthenticated: true, principal };
  return req;
}

const prevUseAuth = featureFlags.useAuth;

describe('credential boundaries', () => {
  const originals: Array<[Record<string, unknown>, string, unknown]> = [];
  const stub = (obj: unknown, key: string, value: unknown) => {
    const o = obj as Record<string, unknown>;
    originals.push([o, key, o[key]]);
    o[key] = value;
  };

  beforeAll(async () => {
    await setupTestServer();
  });
  afterEach(async () => {
    featureFlags.useAuth = prevUseAuth;
    for (const [o, k, v] of originals.splice(0).reverse()) o[k] = v;
    await getServices().sessions.revokeAll();
  });
  afterAll(async () => {
    await teardownTestServer();
  });

  describe('the session cookie', () => {
    const middleware = createAuthMiddleware();
    const ok = async () => new Response('ok');
    const get = (cookie: string) =>
      new Request(`${TEST_BASE_URL}/api/deployments`, { headers: { cookie: `${SESSION_COOKIE}=${cookie}` } });

    test('a cookie holding a credential the API accepts is NOT a session', async () => {
      featureFlags.useAuth = true;
      // MockAuthService accepts any token — so a 401 here proves the cookie never reached it.
      const res = await middleware(get('the-admin-api-key'), ok);
      expect(res.status).toBe(401);
    });

    test('a live session authenticates; a revoked one does not', async () => {
      featureFlags.useAuth = true;
      const { token, session } = await getServices().sessions.create(ADMIN);
      expect((await middleware(get(token), ok)).status).toBe(200);
      await getServices().sessions.revoke(session.id);
      expect((await middleware(get(token), ok)).status).toBe(401);
    });
  });

  describe('POST /api/echo (#697)', () => {
    // It was a public, unauthenticated "for testing" route that reflected its
    // body on every production host. It is gone, and so is its exemption.
    const echo = () =>
      new Request(`${TEST_BASE_URL}/api/echo`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"a":1}',
      });

    test('an unauthenticated request is refused when auth is on', async () => {
      featureFlags.useAuth = true;
      const res = await createAuthMiddleware()(echo(), async () => new Response('ok'));
      expect(res.status).toBe(401);
    });

    test('no route answers it', async () => {
      const res = await route(new URL(`${TEST_BASE_URL}/api/echo`), withPrincipal(echo(), ADMIN));
      expect(res.status).toBe(404);
    });
  });

  describe('login', () => {
    // The production chain: client → Traefik (appends the client) → hola-web
    // (appends Traefik) → server, whose TCP peer is hola-web (hola#666).
    const WEB = '172.18.0.5';
    const TRAEFIK = '172.18.0.2';
    beforeEach(() => {
      stub(getServices(), 'clientAddresses', new ClientAddressResolver(new TrustedProxies([WEB, TRAEFIK])));
    });
    const loginAs = (key: string, peer: string, forwardedFor?: string) => {
      const req = new Request(`${TEST_BASE_URL}${AUTH_API.login}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}) },
        body: JSON.stringify({ key }),
      });
      recordPeerAddress(req, peer);
      return route(new URL(`${TEST_BASE_URL}${AUTH_API.login}`), req);
    };
    /** A browser at `ip`, through Traefik and the web proxy. */
    const login = (key: string, ip = '203.0.113.7') => loginAs(key, WEB, `${ip}, ${TRAEFIK}`);

    test('a credential that is not the admin key cannot open a session', async () => {
      featureFlags.useAuth = true;
      // The test graph's auth accepts anything as `mock-user` — a non-admin principal.
      const res = await login('hct_contract-token-from-an-app', '203.0.113.1');
      expect(res.status).toBe(401);
      expect(
        res.headers
          .getSetCookie()
          .some((c) => c.startsWith(`${SESSION_COOKIE}=`) && !c.startsWith(`${SESSION_COOKIE}=;`)),
      ).toBe(false);
    });

    test('the admin key opens an opaque session: the cookie is not the key, and it resolves', async () => {
      featureFlags.useAuth = true;
      stub(getServices().auth, 'authenticate', async () => ({ success: true, principal: ADMIN }));
      const key = 'the-real-admin-key-value';
      const res = await login(key, '203.0.113.2');
      expect(res.status).toBe(200);
      const set = res.headers
        .getSetCookie()
        .find((c) => c.startsWith(`${SESSION_COOKIE}=`) && !c.startsWith(`${SESSION_COOKIE}=;`))!;
      const value = decodeURIComponent(set.slice(SESSION_COOKIE.length + 1).split(';')[0]);
      expect(value).not.toContain(key);
      expect((await getServices().sessions.resolve(value))?.id).toBe('admin');
    });

    test('ten failures from one client lock it out with 429 and Retry-After', async () => {
      featureFlags.useAuth = true;
      stub(getServices().auth, 'authenticate', async () => ({ success: false, error: 'nope' }));
      for (let i = 0; i < 10; i++) expect((await login(`guess-${i}`, '198.51.100.9')).status).toBe(401);
      const res = await login('guess-11', '198.51.100.9');
      expect(res.status).toBe(429);
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
      // Another client is unaffected.
      expect((await login('other', '198.51.100.10')).status).toBe(401);
    });

    test('a direct caller cannot lock an operator out by naming the operator in X-Forwarded-For (hola#666)', async () => {
      featureFlags.useAuth = true;
      stub(getServices().auth, 'authenticate', async () => ({ success: false, error: 'nope' }));
      const operator = '203.0.113.50';
      const app = '172.30.0.9'; // an app container that reaches hola-server:3001 directly
      for (let i = 0; i < 12; i++) await loginAs(`guess-${i}`, app, `${operator}, ${TRAEFIK}`);
      // The direct caller is the one locked out …
      expect((await loginAs('again', app, operator)).status).toBe(429);
      // … and the operator, arriving through Traefik, is not.
      expect((await login('typo', operator)).status).toBe(401);
    });

    test('a direct caller cannot dodge the limit by rotating X-Forwarded-For (hola#666)', async () => {
      featureFlags.useAuth = true;
      stub(getServices().auth, 'authenticate', async () => ({ success: false, error: 'nope' }));
      const app = '172.30.0.10';
      for (let i = 0; i < 10; i++) expect((await loginAs(`guess-${i}`, app, `192.0.2.${i}`)).status).toBe(401);
      expect((await loginAs('guess-10', app, '192.0.2.200')).status).toBe(429);
    });

    test('a client-written prefix kept by Traefik is still not the client (hola#666)', async () => {
      featureFlags.useAuth = true;
      stub(getServices().auth, 'authenticate', async () => ({ success: false, error: 'nope' }));
      const operator = '203.0.113.51';
      const attacker = '198.51.100.77';
      for (let i = 0; i < 10; i++) await loginAs(`guess-${i}`, WEB, `${operator}, ${attacker}, ${TRAEFIK}`);
      expect((await login('guess-10', attacker)).status).toBe(429);
      expect((await login('typo', operator)).status).toBe(401);
    });

    test('logout ends the session server-side', async () => {
      featureFlags.useAuth = true;
      const { token } = await getServices().sessions.create(ADMIN);
      await route(
        new URL(`${TEST_BASE_URL}${AUTH_API.logout}`),
        new Request(`${TEST_BASE_URL}${AUTH_API.logout}`, {
          method: 'POST',
          headers: { cookie: `${SESSION_COOKIE}=${token}` },
        }),
      );
      expect(await getServices().sessions.resolve(token)).toBeNull();
    });
  });

  describe('session administration', () => {
    test('lists sessions without their secrets and marks the current one', async () => {
      const a = await getServices().sessions.create(ADMIN);
      await getServices().sessions.create(ADMIN);
      const req = withPrincipal(
        new Request(`${TEST_BASE_URL}${AUTH_API.sessions}`, { headers: { cookie: `${SESSION_COOKIE}=${a.token}` } }),
        ADMIN,
      );
      const res = await route(new URL(req.url), req);
      const body = (await res.json()) as { items: Array<{ id: string; current?: boolean }> };
      expect(body.items.length).toBe(2);
      expect(body.items.filter((s) => s.current).map((s) => s.id)).toEqual([a.session.id]);
      expect(JSON.stringify(body)).not.toContain(a.token);
    });

    test('revoking one and all', async () => {
      const a = await getServices().sessions.create(ADMIN);
      const b = await getServices().sessions.create(ADMIN);
      const del = (path: string) => {
        const req = withPrincipal(new Request(`${TEST_BASE_URL}${path}`, { method: 'DELETE' }), ADMIN);
        return route(new URL(req.url), req);
      };
      expect((await del(AUTH_API.session(a.session.id))).status).toBe(200);
      expect((await del(AUTH_API.session(a.session.id))).status).toBe(404);
      expect(await getServices().sessions.resolve(a.token)).toBeNull();
      expect((await del(AUTH_API.sessions)).status).toBe(200);
      expect(await getServices().sessions.resolve(b.token)).toBeNull();
    });
  });

  describe('log redaction', () => {
    const SECRET = 'pg-password-0123456789';
    const TOKEN = 'hct_contract_token_abcdef';

    function stubSecrets() {
      const d = getServices().deployments;
      stub(d, 'getConfig', async () => ({
        appEnv: [{ key: 'DB_PASSWORD', value: SECRET, isSecret: true }],
        systemOverrides: {},
      }));
      stub(d, 'getDeploymentLogs', async () => ({
        items: [{ timestamp: 't', service: 'db', level: 'info', message: `connecting with ${SECRET} and ${TOKEN}` }],
      }));
      stub(getServices().storage, 'fileExists', async (p: string) => p.endsWith('docker-compose.yml'));
      stub(
        getServices().storage,
        'readFileAsString',
        async () =>
          `services:\n  app:\n    image: a:1\n    environment:\n      HOLA_CONTRACT_TOKEN: ${TOKEN}\n      PORT: "8080"\n`,
      );
    }

    const read = async (principal: Principal) => {
      const req = withPrincipal(new Request(`${TEST_BASE_URL}/api/deployments/dep-1/logs`), principal);
      return JSON.stringify(await (await route(new URL(req.url), req)).json());
    };

    test('a read-only principal sees [REDACTED] for every secret Hola knows', async () => {
      stubSecrets();
      const body = await read(READONLY);
      expect(body).not.toContain(SECRET);
      expect(body).not.toContain(TOKEN);
      expect(body).toContain(REDACTED);
    });

    test('a principal holding read:secrets sees the logs verbatim', async () => {
      stubSecrets();
      expect(principalHasCapability(ADMIN, 'read:secrets')).toBe(true);
      expect(await read(ADMIN)).toContain(SECRET);
    });

    // Review finding: a job's `error` carries Compose and lifecycle output and
    // was returned verbatim by the job routes (FR-047).
    test("a failed job's error is redacted on the job and job-list routes", async () => {
      stubSecrets();
      const failed = {
        id: 'job-1',
        type: 'start',
        status: 'failed',
        startedAt: 't',
        deploymentId: 'dep-1',
        error: `compose failed: DB_PASSWORD=${SECRET}`,
      };
      stub(getServices().jobs, 'getJob', async () => failed);
      stub(getServices().jobs, 'listJobs', async () => [failed]);
      for (const path of ['/api/jobs/job-1', '/api/jobs']) {
        const req = withPrincipal(new Request(`${TEST_BASE_URL}${path}`), READONLY);
        const body = JSON.stringify(await (await route(new URL(req.url), req)).json());
        expect(body).not.toContain(SECRET);
        expect(body).toContain(REDACTED);
        const adminReq = withPrincipal(new Request(`${TEST_BASE_URL}${path}`), ADMIN);
        expect(JSON.stringify(await (await route(new URL(adminReq.url), adminReq)).json())).toContain(SECRET);
      }
    });

    // Review finding: the stream's secret set was read once, at subscribe; a
    // credential minted after that (a restart re-mints the contract token) went
    // out verbatim for the life of the stream.
    test('a streamed log picks up a secret written after the stream opened', async () => {
      stubSecrets();
      const LATER = 'hct_minted_after_subscribe_123456';
      let compose = 'services:\n  app:\n    image: a:1\n';
      stub(getServices().storage, 'readFileAsString', async () => compose);
      stub(getServices().jobs, 'getJob', async () => ({ id: 'job-1', deploymentId: 'dep-1' }));
      stub(getServices().logging, 'recentLogs', () => []);
      let emit: ((e: { timestamp: string; service: string; level: string; message: string }) => void) | undefined;
      stub(getServices().logging, 'onLog', (_scope: unknown, cb: typeof emit) => {
        emit = cb;
        return { unsubscribe() {} };
      });
      stub(getServices().jobs, 'onJobUpdate', () => ({ unsubscribe() {} }));
      const req = withPrincipal(new Request(`${TEST_BASE_URL}/api/jobs/job-1/logs/stream`), READONLY);
      const res = await route(new URL(req.url), req);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const pump = (async () => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          text += decoder.decode(value, { stream: true });
        }
      })();
      for (let i = 0; i < 100 && !emit; i++) await new Promise((r) => setTimeout(r, 5));
      compose = `services:\n  app:\n    image: a:1\n    environment:\n      HOLA_CONTRACT_TOKEN: ${LATER}\n`;
      await new Promise((r) => setTimeout(r, 2300));
      emit!({ timestamp: 't', service: 's', level: 'info', message: `token ${LATER}` });
      await new Promise((r) => setTimeout(r, 20));
      await reader.cancel();
      await pump.catch(() => undefined);
      expect(text).toContain(REDACTED);
      expect(text).not.toContain(LATER);
    }, 10_000);

    test('job logs are redacted too', async () => {
      stubSecrets();
      stub(getServices().jobs, 'getJob', async () => ({ id: 'job-1', deploymentId: 'dep-1' }));
      stub(getServices().logging, 'recentLogs', () => [
        { timestamp: 't', service: 's', level: 'info', message: `env DB_PASSWORD=${SECRET}` },
      ]);
      const req = withPrincipal(new Request(`${TEST_BASE_URL}/api/jobs/job-1/logs`), READONLY);
      const body = JSON.stringify(await (await route(new URL(req.url), req)).json());
      expect(body).not.toContain(SECRET);
    });
  });

  describe('redaction helpers', () => {
    test('longest secret first, short values left alone', () => {
      expect(redactKnownSecrets('a abcdefgh-xyz b', ['abcdefgh', 'abcdefgh-xyz'])).toBe(`a ${REDACTED} b`);
      expect(redactKnownSecrets('port 8080 true', ['8080', 'true'])).toBe('port 8080 true');
    });
    test('secrets are read from secret-looking keys only', () => {
      expect(
        secretsFromCompose('services:\n  a:\n    environment:\n      - CLIENT_SECRET=s3cr3t-value\n      - PORT=80\n'),
      ).toEqual(['s3cr3t-value']);
      expect(secretsFromDotenv('DB_PASSWORD="quoted-pass"\nHOST=db\n')).toEqual(['quoted-pass']);
    });
  });
});

describe('non-admin authorization sweep', () => {
  /** Every documented endpoint plus the spec-012 routes, with concrete ids. */
  async function endpoints(): Promise<Array<{ method: string; path: string }>> {
    const { API_ENDPOINTS } = await import('../../../../shared/src/docs/api-explorer');
    const documented = API_ENDPOINTS.map((e) => ({ method: e.method, path: e.path.replace(/\{[^}]+\}/g, 'x1') }));
    return [
      ...documented,
      { method: 'GET', path: '/api/auth/sessions' },
      { method: 'DELETE', path: '/api/auth/sessions' },
      { method: 'DELETE', path: '/api/auth/sessions/s1' },
      { method: 'POST', path: '/api/deployments/x1/grants' },
      { method: 'DELETE', path: '/api/deployments/x1/grants/privileged:runner' },
      { method: 'POST', path: '/api/deployments/x1/promote' },
    ];
  }
  const PUBLIC = new Set(['POST /api/auth/login', 'POST /api/auth/logout']);
  const ADMIN_READS = new Set([
    'GET /api/auth/sessions',
    // MCP control plane (spec 002, slice 05): everything but status and targets is administrator-only.
    'GET /api/mcp/profiles',
    'GET /api/mcp/bindings',
    'GET /api/mcp/tokens',
    'GET /api/mcp/tool-listings',
    'GET /api/mcp/audit',
    'GET /api/mcp/client-setup',
  ]);
  const decide = (p: Principal, method: string, path: string) =>
    authorizeRequest(p, getRequiredCapability(path, method), (pr, c) => principalHasCapability(pr, c));

  test('a read-only principal is refused every mutation and every administrator read', async () => {
    const leaks: string[] = [];
    for (const { method, path } of await endpoints()) {
      const key = `${method} ${path}`;
      if (PUBLIC.has(key)) continue;
      const mutation = method !== 'GET' && method !== 'HEAD';
      const d = decide(READONLY, method, path);
      if ((mutation || ADMIN_READS.has(key)) && d === 'allow') leaks.push(key);
    }
    expect(leaks).toEqual([]);
  });

  test('ordinary reads stay open to a read-only principal; the admin is allowed everything', async () => {
    for (const { method, path } of await endpoints()) {
      const key = `${method} ${path}`;
      expect(decide(ADMIN, method, path)).toBe('allow');
      if (method === 'GET' && !ADMIN_READS.has(key)) expect(decide(READONLY, method, path)).toBe('allow');
    }
  });

  test('grant changes need manage:grants, not merely write:deployments', () => {
    const operator: Principal = {
      id: 'op',
      type: 'user',
      name: 'Operator',
      roles: ['user'],
      capabilities: ['read:deployments', 'write:deployments'],
    };
    expect(decide(operator, 'POST', '/api/deployments/x1/grants')).toBe('missing-capability');
    expect(decide(operator, 'DELETE', '/api/deployments/x1/grants/privileged:runner')).toBe('missing-capability');
    expect(decide(operator, 'GET', '/api/auth/sessions')).toBe('missing-capability');
  });

  test('every MCP mutation and administrator read is refused to a read-only principal; status and targets are not', () => {
    for (const [method, path] of [
      ['PUT', '/api/mcp/provider'],
      ['POST', '/api/mcp/reconcile'],
      ['POST', '/api/mcp/profiles'],
      ['PATCH', '/api/mcp/profiles/x1'],
      ['PUT', '/api/mcp/profiles/x1/grants'],
      ['DELETE', '/api/mcp/profiles/x1'],
      ['GET', '/api/mcp/profiles'],
      ['GET', '/api/mcp/bindings'],
      ['PUT', '/api/mcp/bindings/8b0f7c9e-1d2a-4c3b-9e5f-0123456789ab'],
      ['DELETE', '/api/mcp/bindings/8b0f7c9e-1d2a-4c3b-9e5f-0123456789ab'],
      ['GET', '/api/mcp/tokens'],
      ['POST', '/api/mcp/tokens'],
      ['POST', '/api/mcp/tokens/abcdefghijkl/rotate'],
      ['DELETE', '/api/mcp/tokens/abcdefghijkl'],
      ['POST', '/api/mcp/tool-listings'],
      ['GET', '/api/mcp/tool-listings'],
      ['GET', '/api/mcp/audit'],
      ['GET', '/api/mcp/client-setup'],
    ] as const) {
      expect(decide(READONLY, method, path)).toBe('missing-capability');
      expect(decide(ADMIN, method, path)).toBe('allow');
    }
    expect(decide(READONLY, 'GET', '/api/mcp/status')).toBe('allow');
    expect(decide(READONLY, 'GET', '/api/mcp/targets')).toBe('allow');
  });

  // Spec 002, slice 02: MCP consent rides the existing grant routes, so it needs the same
  // capability; no new route exists to forget to protect.
  test('MCP consent, revoke and disable need manage:grants on the existing routes', () => {
    const operator: Principal = {
      id: 'op',
      type: 'user',
      name: 'Operator',
      roles: ['user'],
      capabilities: ['read:deployments', 'write:deployments'],
    };
    expect(decide(operator, 'POST', '/api/deployments/x1/grants')).toBe('missing-capability');
    expect(decide(operator, 'DELETE', `/api/deployments/x1/grants/${encodeURIComponent('mcp:notes')}`)).toBe(
      'missing-capability',
    );
    expect(decide(operator, 'DELETE', `/api/deployments/x1/grants/${encodeURIComponent('mcp:*')}`)).toBe(
      'missing-capability',
    );
    expect(decide(READONLY, 'DELETE', `/api/deployments/x1/grants/${encodeURIComponent('mcp:*')}`)).toBe(
      'missing-capability',
    );
    expect(decide(ADMIN, 'DELETE', `/api/deployments/x1/grants/${encodeURIComponent('mcp:*')}`)).toBe('allow');
  });
});

describe('consent answers in install and upgrade bodies need manage:grants', () => {
  const OPERATOR: Principal = {
    id: 'op',
    type: 'user',
    name: 'Operator',
    roles: ['user'],
    capabilities: ['read:deployments', 'write:deployments'],
  };
  const originals: Array<[Record<string, unknown>, string, unknown]> = [];
  const stub = (obj: unknown, key: string, value: unknown) => {
    const o = obj as Record<string, unknown>;
    originals.push([o, key, o[key]]);
    o[key] = value;
  };
  let reached: string[] = [];

  beforeAll(async () => {
    await setupTestServer();
  });
  afterEach(() => {
    for (const [o, k, v] of originals.splice(0).reverse()) o[k] = v;
    reached = [];
  });
  afterAll(async () => {
    await teardownTestServer();
  });

  const post = async (path: string, body: unknown, principal: Principal) => {
    const req = withPrincipal(
      new Request(`${TEST_BASE_URL}${path}`, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
      }),
      principal,
    );
    return route(new URL(req.url), req);
  };

  function stubDeployments() {
    const d = getServices().deployments;
    stub(d, 'createFromDraft', async () => {
      reached.push('createFromDraft');
      return { deploymentId: 'd1', releaseId: 'r1' };
    });
    stub(d, 'getDeployment', async () => {
      reached.push('getDeployment');
      throw new Error('stop here');
    });
  }

  test('an install that answers a grant is refused for an operator, before the service is reached', async () => {
    stubDeployments();
    const res = await post('/api/deployments', { draftId: 'x', grants: ['backup@1'] }, OPERATOR);
    expect(res.status).toBe(403);
    expect(
      (await post('/api/deployments', { draftId: 'x', elevatedConsents: ['privileged:runner'] }, OPERATOR)).status,
    ).toBe(403);
    expect(reached).toEqual([]);
  });

  test('a malformed (non-list) answer is still an answer: the operator is refused', async () => {
    stubDeployments();
    expect(
      (await post('/api/deployments', { draftId: 'x', elevatedConsents: 'privileged:runner' }, OPERATOR)).status,
    ).toBe(403);
    expect((await post('/api/deployments/d1/promote', { grants: 'backup@1' }, OPERATOR)).status).toBe(403);
    expect(reached).toEqual([]);
  });

  test('an install that asks for nothing needs no grant capability', async () => {
    stubDeployments();
    expect((await post('/api/deployments', { draftId: 'x' }, OPERATOR)).status).toBe(200);
    expect(reached).toEqual(['createFromDraft']);
  });

  test('an upgrade that consents or declines is refused for an operator; the administrator gets through', async () => {
    stubDeployments();
    expect((await post('/api/deployments/d1/promote', { declinedGrants: ['backup@1'] }, OPERATOR)).status).toBe(403);
    expect(reached).toEqual([]);
    await post('/api/deployments/d1/promote', { grants: ['backup@1'] }, ADMIN);
    expect(reached).toEqual(['getDeployment']);
  });

  test('an MCP consent in an install, an upgrade or a grant body is a grant answer: an operator is refused before the service', async () => {
    stubDeployments();
    expect((await post('/api/deployments', { draftId: 'x', mcpConsents: ['notes'] }, OPERATOR)).status).toBe(403);
    expect((await post('/api/deployments', { draftId: 'x', mcpConsents: 'notes' }, OPERATOR)).status).toBe(403);
    expect((await post('/api/deployments/d1/promote', { mcpConsents: ['notes'] }, OPERATOR)).status).toBe(403);
    expect(reached).toEqual([]);
    // An empty list asks for nothing.
    expect((await post('/api/deployments', { draftId: 'x', mcpConsents: [] }, OPERATOR)).status).toBe(200);
  });

  test('MCP answers must be lists of strings, even for the administrator', async () => {
    stubDeployments();
    expect((await post('/api/deployments', { draftId: 'x', mcpConsents: 'notes' }, ADMIN)).status).toBe(400);
    expect((await post('/api/deployments/d1/grants', { mcpConsents: 'notes' }, ADMIN)).status).toBe(400);
    expect(reached).toEqual([]);
  });

  test('answers must be lists of strings', async () => {
    stubDeployments();
    const res = await post('/api/deployments/d1/grants', { grants: 'backup@1' }, ADMIN);
    expect(res.status).toBe(400);
  });

  // Review finding: the install route passed a bare-string answer straight
  // through, where it was read character by character (a 500) or
  // substring-matched against the declared refs.
  test('install answers must be lists of strings too, even for the administrator', async () => {
    stubDeployments();
    expect(
      (await post('/api/deployments', { draftId: 'x', elevatedConsents: 'privileged:runner' }, ADMIN)).status,
    ).toBe(400);
    expect((await post('/api/deployments', { draftId: 'x', grants: 'backup@1,restore@1' }, ADMIN)).status).toBe(400);
    expect(reached).toEqual([]);
  });
});

/**
 * MCP runtime volumes (spec 002 foundation, contracts/gateway-config.md § Secret
 * file layout): the gateway and the auth adapter will each mount ONLY their own
 * volume, so neither sees the admin API key, an app's environment or the Docker
 * socket. This is the static half; the file modes and cross-reads are proven in
 * the Docker-gated suites. It also holds once a slice adds its service: a
 * service that mounts an MCP volume is held to the same rules.
 */
describe('credential boundaries: MCP runtime volumes', () => {
  const MCP_VOLUME_NAMES = Object.values(MCP_VOLUMES) as string[];
  const mountSource = (v: string) => v.split(':')[0]!;

  test('no MCP volume is hola-data, and none is a bind of the Docker socket or a host path', () => {
    const { volumes } = composeDoc();
    for (const name of MCP_VOLUME_NAMES) {
      expect(name).not.toBe('hola-data');
      expect(volumes[name]).toBeDefined();
      // A named volume: no driver_opts bind, no external host path.
      expect(JSON.stringify(volumes[name])).not.toMatch(/bind|docker\.sock|device/);
    }
  });

  test('a service other than the server that mounts an MCP volume mounts neither hola-data nor the Docker socket, and carries no admin key', () => {
    for (const [name, svc] of Object.entries(composeDoc().services)) {
      if (name === 'server') continue;
      const mounts = (svc.volumes ?? []) as string[];
      if (!mounts.some((v) => MCP_VOLUME_NAMES.includes(mountSource(v)))) continue;
      expect(mounts.map(mountSource), `${name} must not mount hola-data`).not.toContain('hola-data');
      expect(
        mounts.some((v) => v.includes('docker.sock')),
        `${name} must not mount the Docker socket`,
      ).toBe(false);
      const env = ((svc.environment ?? []) as string[]).join('\n');
      expect(env, `${name} must not receive the admin API key`).not.toMatch(
        /HOLA_API_KEY|HOLA_ADMIN|AUTHENTIK_BOOTSTRAP|AUTHENTIK_SECRET_KEY/,
      );
      expect(svc.env_file, `${name} must not load an env file`).toBeUndefined();
    }
  });

  test('mcp-init mounts only the five MCP volumes and is given no environment, env file or secret', () => {
    const init = composeDoc().services['mcp-init']!;
    expect((init.volumes as string[]).map(mountSource).sort()).toEqual([...MCP_VOLUME_NAMES].sort());
    expect(init.environment).toBeUndefined();
    expect(init.env_file).toBeUndefined();
    expect(init.secrets).toBeUndefined();
    expect(init.ports).toBeUndefined();
  });

  test('the gateway container never receives the Docker socket, hola-data, the admin API key, an environment or a host port (slice 03, D03-1)', () => {
    const gateway = composeDoc().services['mcp-gateway']! as Record<string, unknown> & { volumes?: string[] };
    const mounted = (gateway.volumes ?? []).map(mountSource);
    expect(mounted).not.toContain('hola-data');
    for (const v of gateway.volumes ?? []) expect(v).not.toMatch(/docker\.sock|\/var\/run\/docker/);
    expect(gateway.environment).toBeUndefined();
    expect(gateway.env_file).toBeUndefined();
    expect(gateway.secrets).toBeUndefined();
    expect(gateway.ports).toBeUndefined();
    expect(gateway.privileged).toBeUndefined();
    expect(gateway.network_mode).toBeUndefined();
    expect(JSON.stringify(gateway)).not.toMatch(/HOLA_API_KEY|ADMIN_KEY|docker\.sock/i);
    // Only the three contract volumes: its config (ro), its credential files (ro) and its sockets.
    expect(mounted.sort()).toEqual([MCP_VOLUMES.gateway, MCP_VOLUMES.secrets, MCP_VOLUMES.sockets].sort());
  });

  test('the server mounts the MCP volumes only beneath the data root, never over it', () => {
    const mounts = (composeDoc().services.server!.volumes as string[]).filter((v) =>
      MCP_VOLUME_NAMES.includes(mountSource(v)),
    );
    expect(mounts).toHaveLength(MCP_VOLUME_NAMES.length);
    for (const v of mounts) expect(v.split(':')[1]).toMatch(/^\/data\/runtime\/mcp\/[a-z]+$/);
  });
});
