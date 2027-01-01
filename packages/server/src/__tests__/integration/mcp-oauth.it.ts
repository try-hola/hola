/* eslint-disable @typescript-eslint/no-explicit-any -- raw JSON from Authentik and mutated copies of the access document */
/**
 * MCP OAuth against a REAL Authentik (spec 002 slice 04, T238): the provisioner
 * creates the `hola-mcp` resource through a scoped (non-superuser) token, a user
 * signs in through a real authorization-code + PKCE (S256) flow executed against
 * Authentik's flow executor API, and the REAL adapter container decides requests
 * with the resulting access token. Covers AUTH-SUB-UUID (`sub` is the user UUID),
 * audience/issuer/ID-token refusal, FR-057 revocation by introspection (<= 10 s),
 * drift correction, and fail-closed behavior while Authentik is stopped.
 *
 * Containers: Authentik server + worker and PostgreSQL (the image docker-compose.yml
 * pins; it needs no Redis), the adapter test image, all prefixed `s04` and removed in
 * `afterAll`. Gated on a reachable Docker daemon; run via `bun run test:integration:root`.
 * First boot runs migrations: `beforeAll` takes minutes.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { exec } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { AuthConfig } from '../../config/auth';
import { MockDockerService } from '../../services/core/docker';
import type { DeploymentService } from '../../services/core/deployment';
import { MCP_OAUTH_REDIRECT_URIS, RealMcpAccessService } from '../../services/core/mcp/access';
import { RealMcpAdapterStoreWriter } from '../../services/core/mcp/adapter-store-writer';
import { handleMcpControlRoute } from '../../services/core/mcp/control-routes';
import { RealMcpFileStore } from '../../services/core/mcp/files';
import { MCP_ADAPTER_GROUP_GID, MCP_ADAPTER_UID, mcpPaths, type McpPaths } from '../../services/core/mcp/types';
import { RealAuthentikProvisionerService } from '../../services/core/provisioner';
import { anonymousVolumesOf, expectVolumesRemoved } from '../helpers/anonymous-volumes';
import { AUTHENTIK_SERVER_IMAGE, authentikRunFlags, freeLocalPort } from '../helpers/authentik-image';
import { isRoot, requireRoot } from '../helpers/require-root';

const execAsync = promisify(exec);
async function sh(cmd: string, timeout = 120_000): Promise<{ stdout: string; stderr: string; ok: boolean }> {
  try {
    const { stdout, stderr } = await execAsync(cmd, { timeout });
    return { stdout, stderr, ok: true };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message?: string };
    return { stdout: e.stdout ?? '', stderr: e.stderr ?? e.message ?? '', ok: false };
  }
}
const dockerOk = (await sh('docker version --format "{{.Server.Version}}"', 15_000)).stdout.trim().length > 0;
if (!dockerOk) console.warn('[mcp-oauth.it] Docker unavailable: the real-Authentik suite is NOT RUN');

const NET = 's04-ak-net';
const PG = 's04-ak-pg';
const SERVER = 's04-ak-server';
const WORKER = 's04-ak-worker';
const ADAPTER = 's04-ak-adapter';
const V_ADAPTER = 's04-ak-adapter-vol';
const V_USAGE = 's04-ak-usage-vol';
const ADAPTER_IMAGE = 's04-ak-mcp-auth-test:latest';
const AK_IMAGE = AUTHENTIK_SERVER_IMAGE;
const PG_IMAGE = 'postgres:16-alpine';
const BASE_IMAGE = 'mirror.gcr.io/oven/bun:1.4.5-slim';
const REPO = join(import.meta.dir, '../../../../..');

const SECRET_KEY = randomBytes(40).toString('hex');
const PG_PASS = randomBytes(16).toString('hex');
const BOOTSTRAP_TOKEN = randomBytes(32).toString('hex');
const USER_PASSWORD = `Pw-${randomBytes(12).toString('hex')}`;
const RESOURCE = 'https://mcp.example.test/mcp';
const REDIRECT = MCP_OAUTH_REDIRECT_URIS[0]!;

let akPort: string;
let AK: string;
let akIp: string;
let config: AuthConfig;
let provisioner: RealAuthentikProvisionerService;
let svc: RealMcpAccessService;
let paths: McpPaths;
let files: RealMcpFileStore;
let work: string;
let adapterBase: string;
let clientId: string;
let alice: { pk: number; uuid: string };
let bob: { pk: number; uuid: string };
let issuer: string;

const clock = { now: new Date() };

async function ak<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${AK}${path}`, {
    method,
    headers: { Authorization: `Bearer ${BOOTSTRAP_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
}

async function waitForAuthentik(timeoutMs = 420_000): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      const keys = await ak('GET', '/api/v3/crypto/certificatekeypairs/?has_key=true');
      const flow = await ak('GET', '/api/v3/flows/instances/default-provider-authorization-implicit-consent/');
      const auth = await ak('GET', '/api/v3/flows/instances/default-authentication-flow/');
      if (keys.status === 200 && keys.body.results?.length && flow.status === 200 && auth.status === 200) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() - start > timeoutMs)
      throw new Error(`Authentik not ready:\n${(await sh(`docker logs --tail 40 ${SERVER}`, 15_000)).stdout}`);
    await new Promise((r) => setTimeout(r, 3_000));
  }
}

async function createUser(username: string): Promise<{ pk: number; uuid: string }> {
  const created = await ak('POST', '/api/v3/core/users/', {
    username,
    name: username,
    email: `${username}@example.test`,
    is_active: true,
    path: 's04',
  });
  if (created.status !== 201)
    throw new Error(`create user ${username}: ${created.status} ${JSON.stringify(created.body)}`);
  const pw = await ak('POST', `/api/v3/core/users/${created.body.pk}/set_password/`, { password: USER_PASSWORD });
  if (pw.status !== 204) throw new Error(`set password: ${pw.status}`);
  return { pk: created.body.pk, uuid: created.body.uuid };
}

// ---- a real authorization-code + PKCE login through the flow executor API ------------------

class Jar {
  private cookies = new Map<string, string>();
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  absorb(res: Response): void {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';');
      const i = pair!.indexOf('=');
      this.cookies.set(pair!.slice(0, i), pair!.slice(i + 1));
    }
  }
}

async function hop(jar: Jar, url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    redirect: 'manual',
    headers: { ...(init.headers as Record<string, string>), cookie: jar.header() },
  });
  jar.absorb(res);
  return res;
}

const b64 = (b: Buffer) => b.toString('base64url');

/** The flow a UI redirect names: `/if/flow/<slug>/` or `/flows/-/default/<designation>/` (both served by 2025.10 through 2026.11). */
function flowSlug(pathname: string): string | undefined {
  const legacy = /\/if\/flow\/([^/]+)\//.exec(pathname);
  if (legacy) return legacy[1];
  const modern = /\/flows\/-\/default\/([^/]+)\//.exec(pathname);
  return modern ? `default-${modern[1]}-flow` : undefined;
}

/** Returns the authorization `code`, or the Authentik denial when none is issued. */
async function authorize(
  username: string,
  params: { challengeMethod?: string } = {},
): Promise<{ code?: string; verifier: string; denied?: string }> {
  const verifier = b64(randomBytes(32));
  const challenge = b64(createHash('sha256').update(verifier).digest());
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: 'code',
    scope: 'openid profile email hola:mcp',
    state: b64(randomBytes(8)),
    code_challenge: params.challengeMethod === 'plain' ? verifier : challenge,
    code_challenge_method: params.challengeMethod ?? 'S256',
    resource: RESOURCE,
  });
  const jar = new Jar();
  let url = `${AK}/application/o/authorize/?${query}`;
  for (let step = 0; step < 25; step++) {
    const res = await hop(jar, url);
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      const next = new URL(location, AK);
      if (location.startsWith(REDIRECT)) {
        const code = next.searchParams.get('code') ?? undefined;
        return { code, verifier, denied: code ? undefined : (next.searchParams.get('error') ?? 'no-code') };
      }
      const flow = flowSlug(next.pathname);
      if (flow) {
        const outcome = await runFlow(jar, flow, next.search.replace(/^\?/, ''), username);
        if (outcome.redirect) {
          if (outcome.redirect.startsWith(REDIRECT)) {
            const code = new URL(outcome.redirect).searchParams.get('code') ?? undefined;
            return { code, verifier, denied: code ? undefined : 'no-code' };
          }
          url = new URL(outcome.redirect, AK).toString();
          continue;
        }
        return { verifier, denied: outcome.denied ?? 'flow-ended' };
      }
      url = next.toString();
      continue;
    }
    return { verifier, denied: `unexpected ${res.status}` };
  }
  return { verifier, denied: 'too-many-steps' };
}

async function runFlow(
  jar: Jar,
  slug: string,
  query: string,
  username: string,
): Promise<{ redirect?: string; denied?: string }> {
  const exec = `${AK}/api/v3/flows/executor/${slug}/?query=${encodeURIComponent(query)}`;
  const json = { 'content-type': 'application/json', accept: 'application/json' };
  const post = (body: unknown) => hop(jar, exec, { method: 'POST', headers: json, body: JSON.stringify(body) });
  let res = await hop(jar, exec, { headers: { accept: 'application/json' } });
  for (let i = 0; i < 16; i++) {
    // A finished or advanced flow answers a POST with a redirect back to the executor: read it again.
    if (res.status >= 300 && res.status < 400) {
      const to = new URL(res.headers.get('location') ?? '', AK);
      if (!to.pathname.startsWith('/api/v3/flows/executor/')) return { redirect: to.toString() };
      res = await hop(jar, to.toString(), { headers: { accept: 'application/json' } });
      continue;
    }
    const challenge = (await res.json()) as any;
    switch (challenge.component) {
      case 'xak-flow-redirect':
        return { redirect: challenge.to };
      case 'ak-stage-identification':
        res = await post(
          challenge.password_fields ? { uid_field: username, password: USER_PASSWORD } : { uid_field: username },
        );
        break;
      case 'ak-stage-password':
        res = await post({ password: USER_PASSWORD });
        break;
      case 'ak-stage-consent':
        res = await post({ token: challenge.token });
        break;
      case 'ak-stage-access-denied':
        return { denied: `access-denied:${challenge.error_message ?? ''}` };
      default:
        res = await post({});
    }
  }
  return { denied: 'flow-did-not-finish' };
}

async function tokensFor(username: string): Promise<{ access: string; id: string } | { denied: string }> {
  const got = await authorize(username);
  if (!got.code) return { denied: got.denied ?? 'no-code' };
  const res = await fetch(`${AK}/application/o/token/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: got.code,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: got.verifier,
    }),
  });
  const json = (await res.json()) as any;
  if (!json.access_token) return { denied: `token:${res.status}:${json.error ?? ''}` };
  return { access: json.access_token, id: json.id_token };
}

const claims = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString());

async function check(
  token?: string,
  header: 'authorization' | 'x-api-key' = 'authorization',
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {};
  if (token) headers[header] = header === 'authorization' ? `Bearer ${token}` : token;
  const res = await fetch(`${adapterBase}/check`, { method: 'POST', headers });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {} };
}

function buildService(): RealMcpAccessService {
  const docker = new MockDockerService();
  docker.existingNetworks.set('hola', [
    {
      id: 'a'.repeat(64),
      name: 'authentik-server',
      project: 'hola',
      service: 'authentik-server',
      state: 'running',
      ipv4Address: akIp,
    } as never,
  ]);
  const deployments = {
    getDeployment: async (id: string) => ({ id, mcpConsents: [] }),
  } as unknown as DeploymentService;
  const s = new RealMcpAccessService({
    files,
    paths,
    adapterStore: new RealMcpAdapterStoreWriter(files, paths),
    docker,
    env: { HOLA_AUTH_MODE: 'authentik', HOLA_MCP_DOMAIN: 'mcp.example.test' },
    deployments: () => deployments,
    apply: () => undefined,
    audit: () => undefined,
    now: () => clock.now,
    timerMs: 0,
  });
  s.attachProvisioner(provisioner);
  return s;
}

/** One request to the control plane as `server.ts` makes it: a real `Request` into `handleMcpControlRoute`, over the suite's own access service. */
async function controlRoute(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const url = new URL(`http://hola.test${path}`);
  const req = new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = await handleMcpControlRoute({
    req,
    url,
    services: {
      mcpRuntime: { access: svc, providerSwitch: { hostGate: () => ({ enabled: true }) } } as never,
      mcp: {} as never,
      deployments: {} as never,
    },
    env: { HOLA_AUTH_MODE: 'authentik', HOLA_MCP_DOMAIN: 'mcp.example.test' } as NodeJS.ProcessEnv,
    actor: 'oauth-suite',
    json: (data, init) => Response.json(data, init),
    fail: (error) => {
      const e = error as { code?: string; status?: number };
      return Response.json({ code: e.code ?? 'INTERNAL' }, { status: e.status ?? 500 });
    },
  });
  if (!answer) throw new Error(`no route for ${method} ${path}`);
  const text = await answer.text();
  return { status: answer.status, body: text ? JSON.parse(text) : undefined };
}

requireRoot('mcp-oauth.it.ts');

describe.skipIf(!dockerOk || !isRoot)('MCP OAuth (real Authentik, real adapter)', () => {
  const akEnv = () =>
    `-e AUTHENTIK_SECRET_KEY=${SECRET_KEY} -e AUTHENTIK_POSTGRESQL__HOST=${PG} -e AUTHENTIK_POSTGRESQL__USER=authentik ` +
    `-e AUTHENTIK_POSTGRESQL__PASSWORD=${PG_PASS} -e AUTHENTIK_POSTGRESQL__NAME=authentik ` +
    `-e AUTHENTIK_BOOTSTRAP_TOKEN=${BOOTSTRAP_TOKEN} -e AUTHENTIK_BOOTSTRAP_PASSWORD=${PG_PASS} ` +
    authentikRunFlags(AK).join(' ');

  beforeAll(async () => {
    // Published on a port chosen up front, so the Base URL Authentik 2026.11 requires is
    // the origin this suite reaches it at.
    akPort = String(freeLocalPort());
    AK = `http://127.0.0.1:${akPort}`;
    await sh(
      `docker rm -f ${SERVER} ${WORKER} ${PG} ${ADAPTER} 2>/dev/null; docker network rm ${NET} 2>/dev/null; docker volume rm ${V_ADAPTER} ${V_USAGE} 2>/dev/null`,
      60_000,
    );
    await sh(`docker network create ${NET}`, 30_000);
    const pg = await sh(
      `docker run -d --name ${PG} --network ${NET} -e POSTGRES_USER=authentik -e POSTGRES_PASSWORD=${PG_PASS} -e POSTGRES_DB=authentik ${PG_IMAGE}`,
      120_000,
    );
    if (!pg.ok) throw new Error(`postgres: ${pg.stderr}`);
    const server = await sh(
      `docker run -d --name ${SERVER} --network ${NET} -p 127.0.0.1:${akPort}:9000 ${akEnv()} ${AK_IMAGE} server`,
      180_000,
    );
    if (!server.ok) throw new Error(`authentik server: ${server.stderr}`);
    const worker = await sh(`docker run -d --name ${WORKER} --network ${NET} ${akEnv()} ${AK_IMAGE} worker`, 180_000);
    if (!worker.ok) throw new Error(`authentik worker: ${worker.stderr}`);
    akIp = (
      await sh(`docker inspect ${SERVER} --format '{{(index .NetworkSettings.Networks "${NET}").IPAddress}}'`, 15_000)
    ).stdout.trim();
    await waitForAuthentik();

    // The scoped (non-superuser) provisioner token path: the bootstrap token only mints it.
    config = {
      mode: 'authentik',
      authentikUrl: AK,
      authentikPublicUrl: AK,
      authentikBootstrapToken: BOOTSTRAP_TOKEN,
      fetchTimeoutMs: 20_000,
      ldapHost: 'authentik-ldap',
      ldapPort: '3389',
      ldapBaseDn: 'dc=hola,dc=internal',
    };
    provisioner = new RealAuthentikProvisionerService(config);
    alice = await createUser('s04-alice');
    bob = await createUser('s04-bob');

    // Adapter image + volumes, as in the adapter suite.
    const ctx = await mkdtemp(join(tmpdir(), 's04-ak-image-'));
    const server2 = join(ctx, 'app/packages/server');
    await mkdir(join(server2, 'src/services/core/mcp'), { recursive: true });
    await cp(join(REPO, 'packages/server/src/mcp-auth'), join(server2, 'src/mcp-auth'), { recursive: true });
    for (const f of ['types.ts', 'adapter-codec.ts'])
      await cp(join(REPO, 'packages/server/src/services/core/mcp', f), join(server2, 'src/services/core/mcp', f));
    await cp(join(REPO, 'node_modules/jose'), join(ctx, 'app/node_modules/jose'), { recursive: true });
    await writeFile(join(ctx, 'Dockerfile'), `FROM ${BASE_IMAGE}\nCOPY app /app\nWORKDIR /app/packages/server\n`);
    const built = await sh(`docker build -t ${ADAPTER_IMAGE} ${ctx}`, 300_000);
    await rm(ctx, { recursive: true, force: true });
    if (!built.ok) throw new Error(`adapter image: ${built.stderr}`);
    await sh(`docker volume create ${V_ADAPTER}`, 30_000);
    await sh(`docker volume create ${V_USAGE}`, 30_000);
    const mount = async (v: string) =>
      (await sh(`docker volume inspect ${v} --format '{{.Mountpoint}}'`, 15_000)).stdout.trim();
    work = await mkdtemp(join(tmpdir(), 's04-ak-data-'));
    const adapterDir = await mount(V_ADAPTER);
    const usageDir = await mount(V_USAGE);
    paths = {
      ...mcpPaths(work),
      adapterDir,
      adapterStore: join(adapterDir, 'store.json'),
      adapterConfig: join(adapterDir, 'config.json'),
      adapterIntrospectionSecret: join(adapterDir, 'introspection.secret'),
      usageDir,
      usageFile: join(usageDir, 'usage.json'),
    };
    await sh(`chown ${MCP_ADAPTER_UID}:${MCP_ADAPTER_UID} ${usageDir} && chmod 0700 ${usageDir}`, 15_000);
    files = new RealMcpFileStore();

    svc = buildService();
    await svc.start(undefined);
    await svc.ensureOAuth();
    const run = await sh(
      `docker run -d --name ${ADAPTER} --network ${NET} --user ${MCP_ADAPTER_UID}:${MCP_ADAPTER_UID} --group-add ${MCP_ADAPTER_GROUP_GID} --read-only --tmpfs /tmp ` +
        `--cap-drop ALL --security-opt no-new-privileges:true -p 127.0.0.1::9001 -v ${V_ADAPTER}:/etc/hola-mcp-auth:ro -v ${V_USAGE}:/var/lib/hola-mcp-auth ${ADAPTER_IMAGE} bun src/mcp-auth/main.ts`,
      60_000,
    );
    if (!run.ok) throw new Error(`adapter: ${run.stderr}`);
    adapterBase = `http://127.0.0.1:${(await sh(`docker port ${ADAPTER} 9001/tcp`, 15_000)).stdout.trim().split('\n')[0]!.split(':').pop()}`;
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(`${adapterBase}/healthz`)).status === 200) break;
      } catch {
        /* wait */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    const app = await ak('GET', '/api/v3/core/applications/hola-mcp/');
    const provider = await ak('GET', `/api/v3/providers/oauth2/${app.body.provider}/`);
    clientId = provider.body.client_id;
    issuer = `${AK}/application/o/hola-mcp/`;
  }, 900_000);

  afterAll(async () => {
    const volumes = await anonymousVolumesOf([ADAPTER, SERVER, WORKER, PG]);
    await sh(
      `docker rm -f -v ${ADAPTER} ${SERVER} ${WORKER} ${PG} 2>/dev/null; docker network rm ${NET} 2>/dev/null; docker volume rm ${V_ADAPTER} ${V_USAGE} 2>/dev/null; docker rmi ${ADAPTER_IMAGE} 2>/dev/null`,
      120_000,
    );
    if (work) await rm(work, { recursive: true, force: true });
    await expectVolumesRemoved(volumes);
  }, 180_000);

  test('provisioned through the scoped token: a public provider with sub_mode user_uuid, per-provider issuer, 5-minute tokens, strict redirect, and policies bound', async () => {
    const app = (await ak('GET', '/api/v3/core/applications/hola-mcp/')).body;
    expect(app.policy_engine_mode).toBe('all');
    const p = (await ak('GET', `/api/v3/providers/oauth2/${app.provider}/`)).body;
    expect(p).toMatchObject({
      client_type: 'public',
      sub_mode: 'user_uuid',
      issuer_mode: 'per_provider',
      access_token_validity: 'minutes=5',
    });
    // Authentik 2026.x adds `redirect_uri_type` to each entry: compare the URL and matching mode,
    // and require every entry to be a sign-in (authorization) redirect.
    expect(p.redirect_uris.map((r: any) => ({ matching_mode: r.matching_mode, url: r.url }))).toEqual(
      MCP_OAUTH_REDIRECT_URIS.map((url) => ({ matching_mode: 'strict', url })),
    );
    expect(p.redirect_uris.every((r: any) => (r.redirect_uri_type ?? 'authorization') === 'authorization')).toBe(true);
    const bindings = (await ak('GET', `/api/v3/policies/bindings/?target=${app.pk}`)).body.results;
    expect(bindings).toHaveLength(2);
    // The adapter introspects as a confidential provider with no application that the MCP provider
    // federates with (Authentik 2025.12+ answers a public client's introspection with active: false).
    const introspector = (await ak('GET', '/api/v3/providers/oauth2/?name=hola-mcp-introspection')).body.results.find(
      (x: any) => x.name === 'hola-mcp-introspection',
    );
    expect(introspector).toMatchObject({ client_type: 'confidential', assigned_application_slug: null });
    expect(p.jwt_federation_providers).toEqual([introspector.pk]);
    const cfg = JSON.parse((await files.read(paths.adapterConfig))!);
    expect(cfg.oauth).toMatchObject({
      issuer,
      audience: RESOURCE,
      scope: 'hola:mcp',
      clientId,
      introspectionClientId: introspector.client_id,
    });
    expect(cfg.oauth.jwksUrl).toBe(`http://${akIp}:9000/application/o/hola-mcp/jwks/`);
    expect(await files.read(paths.adapterIntrospectionSecret)).toBe(`${introspector.client_secret}\n`);
    // The standard scope mappings are attached (they sort past the first page of Authentik's list).
    const managed = (
      await Promise.all(
        (p.property_mappings as string[]).map(
          async (pk) => (await ak('GET', `/api/v3/propertymappings/all/${pk}/`)).body.managed,
        ),
      )
    ).filter(Boolean);
    expect(managed).toEqual(
      expect.arrayContaining(['openid', 'email', 'profile'].map((s) => `goauthentik.io/providers/oauth2/scope-${s}`)),
    );
  });

  test('without a group membership Authentik issues no code (the group policy); with PKCE plain it also refuses (S256 policy)', async () => {
    const denied = await authorize('s04-bob');
    expect(denied.code).toBeUndefined();
    await svc.createProfile({ id: 'dev', name: 'Dev' });
    await svc.bind(bob.uuid, 'dev');
    const plain = await authorize('s04-bob', { challengeMethod: 'plain' });
    expect(plain.code).toBeUndefined();
    await svc.unbind(bob.uuid);
  }, 180_000);

  test('real PKCE login: AUTH-SUB-UUID (sub is the lowercase user UUID), audience is the MCP resource, scope includes hola:mcp', async () => {
    await svc.bind(alice.uuid, 'dev');
    const t = await tokensFor('s04-alice');
    if ('denied' in t) throw new Error(`login failed: ${t.denied}`);
    const c = claims(t.access);
    expect(c.sub).toBe(alice.uuid.toLowerCase());
    expect(c.sub).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(c.iss).toBe(issuer);
    expect([c.aud].flat()).toContain(RESOURCE);
    expect(String(c.scope)).toContain('hola:mcp');
    expect(Number(c.exp) - Number(c.iat)).toBeLessThanOrEqual(300);
  }, 180_000);

  test('the adapter accepts the access token for the bound profile (Bearer), principal is the hashed subject, and X-API-Key does not carry a JWT', async () => {
    const t = await tokensFor('s04-alice');
    if ('denied' in t) throw new Error(t.denied);
    const r = await check(t.access);
    expect(r.status).toBe(200);
    expect(r.body.profile).toBe('dev');
    expect(r.body.principal).toBe(
      `oauth:${createHash('sha256').update(alice.uuid.toLowerCase()).digest('hex').slice(0, 12)}`,
    );
    expect((await check(t.access, 'x-api-key')).status).toBe(401);
  }, 180_000);

  test('refused: no token, the ID token (wrong audience, no scope), a token for another issuer, a malformed JWT', async () => {
    const t = await tokensFor('s04-alice');
    if ('denied' in t) throw new Error(t.denied);
    expect((await check()).status).toBe(401);
    expect((await check(t.id)).status).toBe(401);
    expect((await check(`${t.access.split('.')[0]}.${t.access.split('.')[1]}.AAAA`)).status).toBe(401);
    const dash = await provisioner.provisionPlatformOidc({
      host: 's04-dash.example.test',
      redirectPath: '/auth/callback',
      scopes: ['openid', 'profile', 'email'],
    });
    const otherClient = dash.clientId;
    // A code for the OTHER provider (its redirect is not loopback, so the Location is read, never followed).
    const jar = new Jar();
    const verifier = b64(randomBytes(32));
    const q = new URLSearchParams({
      client_id: otherClient,
      redirect_uri: dash.redirectUri,
      response_type: 'code',
      scope: 'openid',
      state: 'x',
      code_challenge: b64(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
    });
    let url = `${AK}/application/o/authorize/?${q}`;
    let code: string | undefined;
    for (let i = 0; i < 20 && !code; i++) {
      const res = await hop(jar, url);
      const loc = res.headers.get('location');
      if (!loc) break;
      if (loc.startsWith(dash.redirectUri)) {
        code = new URL(loc).searchParams.get('code') ?? undefined;
        break;
      }
      const next = new URL(loc, AK);
      const flow = flowSlug(next.pathname);
      if (flow) {
        const out = await runFlow(jar, flow, next.search.replace(/^\?/, ''), 's04-alice');
        if (!out.redirect) break;
        if (out.redirect.startsWith(dash.redirectUri)) {
          code = new URL(out.redirect).searchParams.get('code') ?? undefined;
          break;
        }
        url = new URL(out.redirect, AK).toString();
      } else url = next.toString();
    }
    expect(code).toBeDefined();
    const tok = (await (
      await fetch(`${AK}/application/o/token/`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: code!,
          redirect_uri: dash.redirectUri,
          client_id: otherClient,
          code_verifier: verifier,
        }),
      })
    ).json()) as any;
    expect(tok.access_token).toBeDefined();
    expect((await check(tok.access_token)).status).toBe(401);
    await ak('DELETE', '/api/v3/core/applications/hola-dashboard/');
  }, 240_000);

  test('an unbound but signed-in user (group member, no binding) is profile none: authenticated, no access', async () => {
    await provisioner.setMcpAccess(bob.uuid, true);
    const t = await tokensFor('s04-bob');
    if ('denied' in t) throw new Error(t.denied);
    expect(claims(t.access).sub).toBe(bob.uuid.toLowerCase());
    const r = await check(t.access);
    expect(r.status).toBe(200);
    expect(r.body.profile).toBe('none');
    await provisioner.setMcpAccess(bob.uuid, false);
  }, 180_000);

  test('an expired token is refused with zero leeway (validity shortened by the provisioner path, then drift-corrected)', async () => {
    const app = (await ak('GET', '/api/v3/core/applications/hola-mcp/')).body;
    await ak('PATCH', `/api/v3/providers/oauth2/${app.provider}/`, { access_token_validity: 'seconds=3' });
    const t = await tokensFor('s04-alice');
    if ('denied' in t) throw new Error(t.denied);
    expect(Number(claims(t.access).exp) - Number(claims(t.access).iat)).toBeLessThanOrEqual(5);
    await new Promise((r) => setTimeout(r, 5_000));
    expect((await check(t.access)).status).toBe(401);
    // Drift: the validity is restored by the next ensure, and nothing else changes.
    await svc.ensureOAuth();
    expect((await ak('GET', `/api/v3/providers/oauth2/${app.provider}/`)).body.access_token_validity).toBe('minutes=5');
  }, 240_000);

  test('drift correction against the real API: tampered subject mode, issuer mode, redirect, policy and audience mapping are restored; a second run changes nothing', async () => {
    const app = (await ak('GET', '/api/v3/core/applications/hola-mcp/')).body;
    await ak('PATCH', `/api/v3/providers/oauth2/${app.provider}/`, {
      sub_mode: 'hashed_user_id',
      issuer_mode: 'global',
      redirect_uris: [{ matching_mode: 'regex', url: '.*' }],
    });
    const pol = (await ak('GET', '/api/v3/policies/expression/?name=hola-mcp-require-pkce-s256')).body.results[0];
    await ak('PATCH', `/api/v3/policies/expression/${pol.pk}/`, { expression: 'return True' });
    const map = (await ak('GET', '/api/v3/propertymappings/all/?name=hola-mcp-audience')).body.results[0];
    await ak('PATCH', `/api/v3/propertymappings/provider/scope/${map.pk}/`, {
      expression: 'return {"aud": "https://evil.example/"}',
    });
    const first = await provisioner.ensureMcpResource({
      resource: RESOURCE,
      redirectUris: [...MCP_OAUTH_REDIRECT_URIS],
    });
    const p = (await ak('GET', `/api/v3/providers/oauth2/${app.provider}/`)).body;
    expect(p).toMatchObject({ sub_mode: 'user_uuid', issuer_mode: 'per_provider' });
    expect(p.redirect_uris.every((r: any) => r.matching_mode === 'strict')).toBe(true);
    expect((await ak('GET', `/api/v3/policies/expression/${pol.pk}/`)).body.expression).toContain('S256');
    expect(
      (await ak('GET', `/api/v3/propertymappings/all/?name=hola-mcp-audience`)).body.results[0].expression,
    ).toContain(RESOURCE);
    const second = await provisioner.ensureMcpResource({
      resource: RESOURCE,
      redirectUris: [...MCP_OAUTH_REDIRECT_URIS],
    });
    expect(second).toEqual(first);
    expect(first.clientId).toBe(clientId);
    // The corrected provider is stable: a further run writes nothing to it.
    const settled = (await ak('GET', `/api/v3/providers/oauth2/${app.provider}/`)).body;
    await provisioner.ensureMcpResource({ resource: RESOURCE, redirectUris: [...MCP_OAUTH_REDIRECT_URIS] });
    expect((await ak('GET', `/api/v3/providers/oauth2/${app.provider}/`)).body).toEqual(settled);
  }, 180_000);

  test("FR-057 revocation: removing the user's MCP access makes the SAME unexpired access token fail within 10 s (introspection), and the group and tokens are gone in Authentik", async () => {
    const t = await tokensFor('s04-alice');
    if ('denied' in t) throw new Error(t.denied);
    expect((await check(t.access)).status).toBe(200);
    const before = Date.now();
    await svc.unbind(alice.uuid, 'admin');
    let status = 200;
    while (status === 200 && Date.now() - before < 10_000) {
      status = (await check(t.access)).status;
      if (status === 200) await new Promise((r) => setTimeout(r, 250));
    }
    const elapsed = Date.now() - before;
    console.info(`[mcp-oauth.it] revocation observed after ${elapsed} ms (status ${status})`);
    expect(status).toBe(401);
    expect(elapsed).toBeLessThanOrEqual(10_000);
    const grp = (await ak('GET', '/api/v3/core/groups/?name=hola-mcp-users')).body.results[0];
    expect(grp.users).not.toContain(alice.pk);
    const mcpProvider = (await ak('GET', '/api/v3/core/applications/hola-mcp/')).body.provider;
    const remaining = (
      await ak('GET', `/api/v3/oauth2/access_tokens/?user=${alice.pk}&page_size=100`)
    ).body.results.filter((x: any) => (x.provider?.pk ?? x.provider) === mcpProvider);
    expect(remaining).toHaveLength(0);
    // And she cannot sign in again.
    expect((await authorize('s04-alice')).code).toBeUndefined();
  }, 240_000);

  test('an Authentik-side deletion of the token (an administrator, or a signed-out session) denies the next request within 10 s while the binding stands', async () => {
    await svc.bind(alice.uuid, 'dev');
    const t = await tokensFor('s04-alice');
    if ('denied' in t) throw new Error(t.denied);
    expect(await check(t.access)).toMatchObject({ status: 200, body: { profile: 'dev' } });
    const list = (await ak('GET', `/api/v3/oauth2/access_tokens/?user=${alice.pk}&page_size=100`)).body
      .results as Array<{ pk: number }>;
    expect(list.length).toBeGreaterThan(0);
    const before = Date.now();
    for (const x of list) await ak('DELETE', `/api/v3/oauth2/access_tokens/${x.pk}/`);
    let status = 200;
    while (status === 200 && Date.now() - before < 10_000) {
      status = (await check(t.access)).status;
      if (status === 200) await new Promise((r) => setTimeout(r, 250));
    }
    console.info(`[mcp-oauth.it] Authentik-side deletion denied after ${Date.now() - before} ms (status ${status})`);
    expect(status).toBe(401);
    expect(Date.now() - before).toBeLessThanOrEqual(10_000);
  }, 240_000);

  test("O12 bind: PUT /api/mcp/bindings/:userUuid makes the user's own OAuth access allowed, with the bound profile", async () => {
    // Start from a clean slate through the same route the operator uses.
    const cleared = await controlRoute('DELETE', `/api/mcp/bindings/${alice.uuid}`);
    expect([204, 404]).toContain(cleared.status);
    const denied = await tokensFor('s04-alice');
    expect('denied' in denied).toBe(true);

    const put = await controlRoute('PUT', `/api/mcp/bindings/${alice.uuid}`, { profile: 'dev' });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ userUuid: alice.uuid.toLowerCase(), profile: 'dev' });
    expect((await controlRoute('GET', '/api/mcp/bindings')).body.map((b: any) => b.profile)).toContain('dev');

    const t = await tokensFor('s04-alice');
    if ('denied' in t) throw new Error(`login failed after the binding: ${t.denied}`);
    expect(await check(t.access)).toMatchObject({ status: 200, body: { profile: 'dev' } });
  }, 240_000);

  test('O12 unbind: DELETE /api/mcp/bindings/:userUuid denies the same unexpired access token within 10 s, and she cannot sign in again', async () => {
    const t = await tokensFor('s04-alice');
    if ('denied' in t) throw new Error(t.denied);
    expect((await check(t.access)).status).toBe(200);
    const before = Date.now();
    const del = await controlRoute('DELETE', `/api/mcp/bindings/${alice.uuid}`);
    expect(del.status).toBe(204);
    let status = 200;
    while (status === 200 && Date.now() - before < 10_000) {
      status = (await check(t.access)).status;
      if (status === 200) await new Promise((r) => setTimeout(r, 250));
    }
    const elapsed = Date.now() - before;
    console.info(`[mcp-oauth.it] route unbind observed after ${elapsed} ms (status ${status})`);
    expect(status).toBe(401);
    expect(elapsed).toBeLessThanOrEqual(10_000);
    expect((await authorize('s04-alice')).code).toBeUndefined();
    expect((await controlRoute('GET', '/api/mcp/bindings')).body.map((b: any) => b.userUuid)).not.toContain(
      alice.uuid.toLowerCase(),
    );
    // A second unbind is a stable, coded refusal rather than a silent success.
    expect((await controlRoute('DELETE', `/api/mcp/bindings/${alice.uuid}`)).body).toMatchObject({
      code: 'MCP_BINDING_NOT_FOUND',
    });
  }, 240_000);

  test('fail closed while Authentik is down: a JWT is 503 (never allowed, never silently denied as valid-then-cached), Hola tokens still work', async () => {
    svc = buildService();
    await svc.start(await new RealMcpAdapterStoreWriter(files, paths).load());
    await svc.bind(alice.uuid, 'dev');
    const t = await tokensFor('s04-alice');
    if ('denied' in t) throw new Error(t.denied);
    const hola = await svc.createToken({ name: 'during-outage', profile: 'dev' });
    expect((await check(t.access)).status).toBe(200);
    await sh(`docker stop ${SERVER}`, 60_000);
    try {
      await new Promise((r) => setTimeout(r, 2_500)); // past the 2 s introspection cache
      expect((await check(t.access)).status).toBe(503);
      expect((await check(hola.token)).status).toBe(200);
    } finally {
      await sh(`docker start ${SERVER}`, 60_000);
    }
  }, 240_000);
});
