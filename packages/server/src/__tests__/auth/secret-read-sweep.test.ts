/**
 * Response-body secret sweep (spec 012 FR-048, research.md D8, hola#663).
 *
 * The F03 tests prove the secret-bearing responses Hola KNOWS about withhold
 * their values; this proves the negative for every GET route: seed marker
 * secrets everywhere a secret lives — app env rows (deployment config, draft,
 * host-wide settings), log lines and job errors, the compose file's contract
 * token, the app's `.env`, a stored registry credential, a live browser
 * session, the admin key and the platform's provider credentials — then call
 * every GET route as the read-only principal an SSO non-admin receives, through
 * the full middleware stack, and find no marker in any body.
 *
 * The route list is DERIVED, never hand-kept: it is read out of `route()`'s own
 * source (`pathname === …` and `pathname.match(/…/)` arms, with the methods each
 * arm answers) and unioned with every GET the API reference documents. A new
 * GET route is swept the day it lands; a route shape the extractor does not
 * understand fails the test instead of being skipped.
 *
 * The same sweep as the administrator is the positive control: an app secret
 * that never reaches ANY body, even for a principal holding `read:secrets`,
 * means the seeding missed — and a sweep that seeds nothing proves nothing.
 *
 * What it does not reach: the test graph's catalog is empty, so the per-app
 * catalog reads answer 404 here (catalog data is public and holds no secret),
 * and the private-ingress read reports itself unavailable in this mode.
 */
import { describe, test, expect, beforeAll, afterAll, afterEach } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

import { API, AUTH_API, CAPABILITIES } from '@hola/shared';
import type { AppEnvVar, EnhancedDeploymentDetail } from '@hola/shared';
import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';
import { principalHasCapability } from '../../middleware/auth';
import { featureFlags } from '../../config/features';
import { READONLY_CAPABILITIES } from '../../services/auth/oidc-provider';
import { getServices } from '../../services/simple-factory';
import type { Principal } from '../../services/auth/auth-service';

const READONLY: Principal = {
  id: 'viewer',
  type: 'user',
  name: 'Viewer',
  roles: ['user'],
  capabilities: [...READONLY_CAPABILITIES],
};
const ADMIN: Principal = {
  id: 'admin',
  type: 'user',
  name: 'Administrator',
  roles: ['admin'],
  capabilities: ['*'],
  metadata: { provider: 'admin-key' },
};

/** The one id every path parameter is filled with (a deployment the mock graph seeds). */
const ID = 'seed-nextcloud';

// --- Markers: long, unique, and in no fixture by accident -------------------
const M = {
  appEnv: 'sweep-app-env-secret-7f3a9c1d',
  draftEnv: 'sweep-draft-env-secret-2b8e4f60',
  systemEnv: 'sweep-system-env-secret-c41d77ab',
  composeSecret: 'sweep-compose-db-password-5e0f12aa',
  contractToken: 'hct_sweep_contract_token_9d2c5b7e1a',
  dotenvSecret: 'sweep-dotenv-secret-0a6b3e9f',
  registryPassword: 'ghp_sweepRegistryPassword3c8f1e2d',
  adminKey: 'sweep-admin-api-key-e5b1c9d03f',
  authentikApiToken: 'sweep-authentik-api-token-71ad4c2e',
  authentikBootstrapToken: 'sweep-authentik-bootstrap-8b3f0e6c',
  authentikSecretKey: 'sweep-authentik-secret-key-4c9e1a7b',
  traefikPassword: 'sweep-traefik-dashboard-pw-2f7d8a1c',
  tailscaleAuthKey: 'tskey-auth-sweep-6e2a9b4d1c',
  bypassAuthSecret: 'sweep-bypass-basic-auth-3a7e0c5f',
  identitySecret: 'sweep-identity-header-secret-8c2b6d1e',
  // Not a secret, but server-internal on every response (spec 013, hola#665).
  trustFingerprint: 'sha256:sweep-trust-fingerprint-5d9a0b3c',
} as const;
const ALL_MARKERS = Object.entries(M);

/** App secrets the administrator legitimately reads — the positive control. */
const ADMIN_READABLE: ReadonlyArray<keyof typeof M> = [
  'appEnv',
  'draftEnv',
  'systemEnv',
  'composeSecret',
  'contractToken',
  'dotenvSecret',
];

const PROVIDER_ENV: Record<string, string> = {
  HOLA_API_KEY: M.adminKey,
  HOLA_AUTHENTIK_API_TOKEN: M.authentikApiToken,
  HOLA_AUTHENTIK_BOOTSTRAP_TOKEN: M.authentikBootstrapToken,
  AUTHENTIK_BOOTSTRAP_TOKEN: M.authentikBootstrapToken,
  AUTHENTIK_SECRET_KEY: M.authentikSecretKey,
  TRAEFIK_DASHBOARD_PASSWORD: M.traefikPassword,
};

// --- Route extraction ---------------------------------------------------------

type RouteArm = { method: string; path: string; source: string };

/** Resolve `API.x.y` / `AUTH_API.x` / a string literal to the path it names. */
function resolvePathExpr(expr: string): string {
  const literal = /^'([^']+)'$/.exec(expr);
  if (literal) return literal[1];
  const [root, ...keys] = expr.split('.');
  const roots: Record<string, unknown> = { API, AUTH_API };
  let v: unknown = roots[root];
  for (const k of keys) v = (v as Record<string, unknown> | undefined)?.[k];
  if (typeof v !== 'string') throw new Error(`route extractor: cannot resolve \`pathname === ${expr}\` to a path`);
  return v;
}

/** A concrete path for a route regex: every capture group becomes `ID`. */
function pathFromRegex(source: string): string {
  let s = source.replace(/^\^/, '').replace(/\$$/, '');
  s = s.replace(/\((?:\[\^\/\]\+|\.\+|\[\^\/\]\*|\.\*)\)/g, ID).replace(/\\\//g, '/');
  if (/[()[\]\\^$*+?|]/.test(s)) throw new Error(`route extractor: cannot build a path from /${source}/`);
  return s;
}

/** The text of the `{ … }` block an `opener` (ending in `{`) starts, or null when absent. */
function blockAfter(source: string, opener: string): string | null {
  const at = source.indexOf(opener);
  if (at < 0) return null;
  let depth = 0;
  for (let i = at + opener.length - 1; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(at, i + 1);
  }
  throw new Error(`route extractor: unbalanced block after \`${opener}\``);
}

/** Every (method, path) arm of `route()`, read from the server's source. */
function extractRoutes(serverSource: string): RouteArm[] {
  const start = serverSource.indexOf('export async function route(');
  const end = serverSource.indexOf('\nexport async function handleRequest(');
  if (start < 0 || end < 0) throw new Error('route extractor: route() not found in server.ts');
  const body = serverSource.slice(start, end);
  const arms: RouteArm[] = [];

  // `pathname === X && req.method === 'M'` — every comparison must name its method.
  for (const line of body.split('\n')) {
    const cmp = /pathname === ([A-Za-z_.]+|'[^']+')/.exec(line);
    if (!cmp) continue;
    const method = /req\.method === '([A-Z]+)'/.exec(line);
    if (!method) throw new Error(`route extractor: no method beside \`${line.trim()}\``);
    arms.push({ method: method[1], path: resolvePathExpr(cmp[1]), source: line.trim() });
  }

  // `const xMatch = pathname.match(/re/)` — the methods are those its arms test.
  const decl = /const (\w+) = (?:req\.method === '[A-Z]+' \? )?pathname\.match\(\/((?:\\.|\[[^\]]*\]|[^/\\[])+)\/\)/g;
  for (const m of body.matchAll(decl)) {
    const [, name, re] = m;
    const path = pathFromRegex(re);
    const methods = new Set<string>();
    for (const use of body.matchAll(new RegExp(`\\b${name} && req\\.method === '([A-Z]+)'`, 'g'))) methods.add(use[1]);
    // `if (xMatch) { … if (req.method === 'M') … }` — the methods tested inside its block.
    const block = blockAfter(body, `if (${name}) {`);
    if (block) for (const use of block.matchAll(/req\.method === '([A-Z]+)'/g)) methods.add(use[1]);
    const ternary = /req\.method === '([A-Z]+)' \? pathname/.exec(m[0]);
    if (ternary) methods.add(ternary[1]);
    if (!methods.size) throw new Error(`route extractor: no method found for ${name} (/${re}/)`);
    for (const method of methods) arms.push({ method, path, source: `${name} /${re}/` });
  }
  return arms;
}

async function getRoutes(): Promise<string[]> {
  const serverSource = readFileSync(join(import.meta.dir, '../../server.ts'), 'utf8');
  const fromSource = extractRoutes(serverSource)
    .filter((a) => a.method === 'GET')
    .map((a) => a.path);
  const { API_ENDPOINTS } = await import('@hola/shared/docs');
  const documented = API_ENDPOINTS.filter((e) => e.method === 'GET').map((e) => e.path.replace(/\{[^}]+\}/g, ID));
  return [...new Set([...fromSource, ...documented])].sort();
}

// --- Seeding ------------------------------------------------------------------

const secretRow = (key: string, value: string): AppEnvVar => ({ key, value, isSecret: true });
const plainRow = (key: string, value: string): AppEnvVar => ({ key, value, isSecret: false });

const COMPOSE = `services:
  app:
    image: nextcloud:29
    environment:
      DB_PASSWORD: ${M.composeSecret}
      HOLA_CONTRACT_TOKEN: ${M.contractToken}
      PORT: "8080"
`;
const DOTENV = `APP_SECRET=${M.dotenvSecret}\nHOST=db\n`;
const LOG_LINE = `connecting with ${M.appEnv} / ${M.composeSecret} / ${M.contractToken} / ${M.dotenvSecret}`;

describe('response-body secret sweep (FR-048, hola#663)', () => {
  const originals: Array<[Record<string, unknown>, string, unknown]> = [];
  const stub = (obj: unknown, key: string, value: unknown) => {
    const o = obj as Record<string, unknown>;
    originals.push([o, key, o[key]]);
    o[key] = value;
  };
  const prevEnv: Record<string, string | undefined> = {};
  const prevUseAuth = featureFlags.useAuth;
  let handleRequest: (req: Request) => Promise<Response>;
  let principal: Principal = READONLY;
  let sessionToken = '';

  beforeAll(async () => {
    await setupTestServer();
    ({ handleRequest } = await import('../../server'));
  });
  afterAll(async () => {
    await teardownTestServer();
  });
  afterEach(async () => {
    featureFlags.useAuth = prevUseAuth;
    for (const [o, k, v] of originals.splice(0).reverse()) o[k] = v;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await getServices().sessions.revokeAll();
    await getServices()
      .registryCredentials.remove('sweep-cred')
      .catch(() => undefined);
  });

  // Spec 023: the attestation record carries the same server-internal fingerprint.
  const supplyChain = () => ({
    sbom: { kind: 'sbom', status: 'verified', reason: 'ok', predicateType: 'p' },
    scan: { kind: 'scan', status: 'verified', reason: 'ok', predicateType: 'p' },
    grandfathered: false,
    required: false,
    trustSource: 'official',
    trustFingerprint: M.trustFingerprint,
    images: [],
    policy: 'optional',
    fromCache: false,
    checkedAt: 't',
  });

  async function seed(): Promise<void> {
    for (const [k, v] of Object.entries(PROVIDER_ENV)) {
      prevEnv[k] = process.env[k];
      process.env[k] = v;
    }
    const s = getServices();

    // Authenticate every request as `principal`, through the real authorizer.
    featureFlags.useAuth = true;
    stub(s.auth, 'authenticate', async () => ({ success: true, principal }));
    stub(s.auth, 'hasCapability', (p: Principal, c: Parameters<typeof principalHasCapability>[1]) =>
      principalHasCapability(p, c),
    );

    // App env rows, wherever a response is built from them.
    stub(s.deployments, 'getConfig', async () => ({
      appEnv: [secretRow('DB_PASSWORD', M.appEnv), plainRow('PORT', '8080')],
      systemOverrides: {},
    }));
    const draft = await s.drafts.getDraft(ID).catch(() => null);
    stub(s.drafts, 'getDraft', async (id: string) => ({
      ...(draft ?? {}),
      id,
      appEnv: [secretRow('ADMIN_PASSWORD', M.draftEnv), plainRow('TZ', 'UTC')],
      bundleSignature: {
        status: 'verified',
        reason: 'ok',
        trustSource: 'official',
        trustFingerprint: M.trustFingerprint,
        policy: 'optional',
        fromCache: false,
        checkedAt: 't',
      },
      bundleSupplyChain: supplyChain(),
    }));
    stub(s.deployments as unknown as { activeSupplyChain: () => unknown }, 'activeSupplyChain', supplyChain);
    const settings = await s.config.getSystemSettings();
    stub(s.config, 'getSystemSettings', async () => ({
      ...settings,
      systemEnv: [secretRow('SMTP_PASSWORD', M.systemEnv), plainRow('SMTP_HOST', 'mail')],
    }));

    // Logs and job errors that carry them, and the files Hola learns secrets from.
    stub(s.deployments, 'getDeploymentLogs', async () => ({
      items: [{ timestamp: 't', service: 'app', level: 'info', message: LOG_LINE }],
    }));
    const job = {
      id: ID,
      type: 'start',
      status: 'failed',
      startedAt: 't',
      deploymentId: ID,
      error: `compose failed: ${LOG_LINE}`,
    };
    stub(s.jobs, 'getJob', async () => job);
    stub(s.jobs, 'listJobs', async () => [job]);
    stub(s.logging, 'recentLogs', () => [{ timestamp: 't', service: 'app', level: 'info', message: LOG_LINE }]);
    stub(s.logging, 'onLog', (_scope: unknown, cb: (e: unknown) => void) => {
      cb({ timestamp: 't', service: 'app', level: 'info', message: LOG_LINE });
      return { unsubscribe() {} };
    });
    const realExists = s.storage.fileExists.bind(s.storage);
    const realRead = s.storage.readFileAsString.bind(s.storage);
    const fileFor = (p: string) =>
      p.endsWith('docker-compose.yml')
        ? COMPOSE
        : p.endsWith('.env')
          ? DOTENV
          : /tailscale|\bts[-_]/i.test(p)
            ? M.tailscaleAuthKey
            : null;
    stub(s.storage, 'fileExists', async (p: string) => (fileFor(p) !== null ? true : realExists(p)));
    stub(s.storage, 'readFileAsString', async (p: string) => fileFor(p) ?? realRead(p));

    // The forward-auth secrets a deployment RECORD persists (metadata.auth.middleware):
    // plaintext, rendered into Traefik config, and never part of any response.
    const stored = (s.deployments as unknown as { deployments: Map<string, EnhancedDeploymentDetail> }).deployments.get(
      ID,
    );
    if (!stored) throw new Error(`the test graph no longer seeds deployment ${ID}`);
    stub(stored, 'metadata', {
      ...stored.metadata,
      auth: {
        mode: 'forward-auth',
        ref: { mode: 'forward-auth', providerPk: 1 },
        middleware: {
          name: 'sweep-fa',
          outpostUrl: 'http://authentik-server:9000',
          protectedBypassPaths: ['/opds'],
          bypassAuthSecret: M.bypassAuthSecret,
          identitySecret: M.identitySecret,
        },
      },
    });

    // A stored registry credential (its password is write-only) and a live browser session.
    await s.registryCredentials.add({
      id: 'sweep-cred',
      registry: 'ghcr.io/sweep',
      username: 'sweep',
      password: M.registryPassword,
    });
    sessionToken = (await s.sessions.create(ADMIN)).token;
  }

  type Hit = { route: string; status: number; markers: string[]; unavailableInMode: boolean };

  async function readBody(res: Response): Promise<string> {
    if (!(res.headers.get('content-type') ?? '').includes('text/event-stream') || !res.body) return res.text();
    // A stream never ends: read what it sends in its first moments, then hang up.
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const deadline = Date.now() + 300;
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), left))]);
      if (!chunk || chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    await reader.cancel().catch(() => undefined);
    return text;
  }

  async function sweep(as: Principal): Promise<Hit[]> {
    principal = as;
    const hits: Hit[] = [];
    for (const path of await getRoutes()) {
      const res = await handleRequest(
        new Request(`${TEST_BASE_URL}${path}`, { headers: { authorization: 'Bearer sweep' } }),
      );
      const body = await readBody(res);
      const markers = [...ALL_MARKERS, ['sessionToken', sessionToken] as const]
        .filter(([, v]) => v && body.includes(v))
        .map(([k]) => k);
      hits.push({
        route: path,
        status: res.status,
        markers,
        unavailableInMode: body.includes('not available in this mode'),
      });
    }
    return hits;
  }

  test('the route list is derived from route() and the API reference', async () => {
    const routes = await getRoutes();
    // Spot checks that the extractor read both arm shapes and the documented list.
    expect(routes).toContain(API.settings.base);
    expect(routes).toContain(API.deployments.config(ID));
    expect(routes).toContain(API.deployments.logsStream(ID));
    expect(routes).toContain(`/api/deployments/${ID}/tailscale-ingress`); // `if (m) { if (GET) … }`
    expect(routes).toContain(AUTH_API.sessions);
    expect(routes.length).toBeGreaterThanOrEqual(50);
  });

  test('the extractor refuses a route shape it cannot read', () => {
    expect(() =>
      extractRoutes(
        'export async function route(url, req) {\n  if (pathname === API.nope) {}\n}\nexport async function handleRequest(',
      ),
    ).toThrow();
    expect(() =>
      extractRoutes(
        'export async function route(url, req) {\n  const fooMatch = pathname.match(/^\\/api\\/foo\\/([^/]+)$/);\n}\nexport async function handleRequest(',
      ),
    ).toThrow(/no method/);
  });

  test('a read-only principal finds no marker secret in any GET response body', async () => {
    await seed();
    const hits = await sweep(READONLY);
    expect(hits.filter((h) => h.markers.length).map((h) => `${h.route} → ${h.markers.join(', ')}`)).toEqual([]);
    // Every arm ran rather than failing before it read anything — except a
    // feature the test graph does not provide at all (it says so), which has no
    // data to leak here and is covered by its own service's tests.
    expect(hits.filter((h) => h.status >= 500 && !h.unavailableInMode).map((h) => `${h.route} → ${h.status}`)).toEqual(
      [],
    );
    expect(principalHasCapability(READONLY, CAPABILITIES.READ_SECRETS)).toBe(false);
  }, 30_000);

  /**
   * The draft MUTATION responses echo the same env rows the draft read
   * withholds (#671): a principal that may write deployments but not read
   * secrets gets them redacted too. No issued role is shaped like that today,
   * so it is built by hand; the administrator is the positive control.
   */
  async function mutationBodies(as: Principal): Promise<Record<string, string>> {
    principal = as;
    const s = getServices();
    featureFlags.useAuth = true;
    stub(s.auth, 'authenticate', async () => ({ success: true, principal }));
    stub(s.auth, 'hasCapability', (p: Principal, c: Parameters<typeof principalHasCapability>[1]) =>
      principalHasCapability(p, c),
    );
    const draftRows = [secretRow('ADMIN_PASSWORD', M.draftEnv), plainRow('TZ', 'UTC')];
    stub(s.drafts, 'createDraft', async () => ({
      draftId: ID,
      app: { id: 'nextcloud', name: 'Nextcloud', icon: '' },
      systemEnv: [secretRow('SMTP_PASSWORD', M.systemEnv)],
      appEnv: draftRows,
      defaults: { ports: [], volumes: [] },
    }));
    stub(s.drafts, 'updateDraft', async () => ({
      ok: true,
      draft: { draftId: ID, appId: 'nextcloud', appEnv: draftRows },
    }));
    stub(s.drafts, 'finalizeDraft', async () => ({
      spec: { draftId: ID, appId: 'nextcloud', appEnv: draftRows },
      checksum: 'c',
    }));
    const send = async (method: string, path: string, body: unknown) => {
      const res = await handleRequest(
        new Request(`${TEST_BASE_URL}${path}`, {
          method,
          headers: { authorization: 'Bearer sweep', 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      expect([path, method, res.status]).toEqual([path, method, 200]);
      return res.text();
    };
    return {
      'POST /api/drafts': await send('POST', API.drafts.create, { appId: 'nextcloud' }),
      'PATCH /api/drafts/:id': await send('PATCH', `/api/drafts/${ID}`, { appEnv: [] }),
      'POST /api/drafts/:id/finalize': await send('POST', `/api/drafts/${ID}/finalize`, {}),
    };
  }

  test('draft mutation responses withhold secrets from a writer without read:secrets (#671)', async () => {
    const writer: Principal = {
      ...READONLY,
      id: 'writer',
      capabilities: [...READONLY_CAPABILITIES, CAPABILITIES.WRITE_DEPLOYMENTS],
    };
    expect(principalHasCapability(writer, CAPABILITIES.READ_SECRETS)).toBe(false);
    const bodies = await mutationBodies(writer);
    const leaks = Object.entries(bodies)
      .filter(([, b]) => b.includes(M.draftEnv) || b.includes(M.systemEnv))
      .map(([r]) => r);
    expect(leaks).toEqual([]);
    for (const [route, body] of Object.entries(bodies))
      expect([route, body.includes('"valueRedacted":true')]).toEqual([route, true]);
  });

  test('positive control: draft mutation responses return secrets to the administrator', async () => {
    const bodies = await mutationBodies(ADMIN);
    for (const [route, body] of Object.entries(bodies))
      expect([route, body.includes(M.draftEnv)]).toEqual([route, true]);
  });

  test('positive control: the administrator reads every app secret somewhere, and never a platform credential', async () => {
    await seed();
    const hits = await sweep(ADMIN);
    const seen = new Set(hits.flatMap((h) => h.markers));
    for (const k of ADMIN_READABLE) expect([k, seen.has(k)]).toEqual([k, true]);
    const platform = Object.keys(M).filter((k) => !ADMIN_READABLE.includes(k as keyof typeof M));
    expect(
      hits
        .filter((h) => h.markers.some((k) => platform.includes(k)))
        .map((h) => `${h.route} → ${h.markers.join(', ')}`),
    ).toEqual([]);
  }, 30_000);
});
