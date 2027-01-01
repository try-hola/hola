/* eslint-disable @typescript-eslint/no-explicit-any -- raw JSON from Authentik, the gateway and the MCP wire */
/**
 * MCP gateway + auth adapter + Authentik, end to end (spec 002, joint acceptance of slices 03 and 04;
 * T300-T312, plan.md § Joint acceptance J1-J12).
 *
 * What is REAL here, all in Docker:
 *  - the pinned agentgateway image, driven by Hola's own `RealMcpGatewayService` and renderer;
 *  - the REAL auth adapter (`bun src/mcp-auth/main.ts`, uid 65533, group 64991, read-only root, no
 *    capabilities) fed by Hola's own `RealMcpAccessService`, `RealMcpAdapterStoreWriter` and the real
 *    file store; the gateway asks THIS adapter for every decision (no ext_authz stub);
 *  - Authentik (server, worker, PostgreSQL; the image docker-compose.yml pins) provisioned through Hola's own provisioner, with
 *    real authorization-code + PKCE logins;
 *  - Traefik with a throwaway `openssl` certificate, reading the route file Hola's own routing
 *    service emitted (`mcpRouteDecision` -> `emitMcpRoute`): every client call is `https://` through it;
 *  - two deterministic fixture MCP upstreams with request counters (`fixtures/mcp/upstream`).
 *
 * What is a stand-in: the deployment source. A small fake answers `mcpDesiredTargets` and
 * `getDeployment` from the fixtures' CURRENT addresses on every pass (the real deployment service needs a
 * whole app install); it hands upstream credentials to the REAL `RealMcpUpstreamCredentials` writer, as
 * the real service does. The full server image is not built here (see tasks-slice04.md T239).
 *
 * Every Docker object carries the prefix `sj`; only those are removed. Visibly skipped when no daemon
 * answers. Needs the pinned agentgateway, Authentik, Traefik and PostgreSQL images, `node:22-alpine`
 * and the pinned bun slim base. Run: `cd packages/server && bun test ./src/__tests__/integration/mcp-gateway-auth.it.ts`.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile, chmod, chown } from 'node:fs/promises';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import type { McpProfileGrant, McpTargetStatus } from '@hola/shared';

import type { AuthConfig } from '../../config/auth';
import type { DeploymentService } from '../../services/core/deployment';
import { RealDockerService, type DockerService } from '../../services/core/docker';
import { MCP_OAUTH_REDIRECT_URIS, RealMcpAccessService } from '../../services/core/mcp/access';
import { McpGatewayAdminClient } from '../../services/core/mcp/admin-client';
import type { McpDesiredOptions, McpDesiredTargets } from '../../services/core/mcp/desired';
import { RealMcpGatewayService } from '../../services/core/mcp/gateway';
import { MCP_ROUTE_STRIP_HEADERS, MCP_STRIP_HEADERS, renderBootstrapConfig } from '../../services/core/mcp/render';
import { createMcpRuntime } from '../../services/core/mcp/runtime';
import type { McpRenderTarget, McpRuntime } from '../../services/core/mcp/types';
import { DEFAULT_AGENTGATEWAY_IMAGE } from '../../services/core/platform-images';
import { RealAuthentikProvisionerService } from '../../services/core/provisioner';
import { mcpRouteDecision, RealRoutingService } from '../../services/core/routing';
import { RealStorageService } from '../../services/core/storage';
import { authorize, claims, tokensFor, type PkceContext } from '../helpers/authentik-pkce';
import { AUTHENTIK_SERVER_IMAGE, authentikRunFlags, freeLocalPort } from '../helpers/authentik-image';
import { anonymousVolumesOf, expectVolumesRemoved } from '../helpers/anonymous-volumes';
import { isRoot, requireRoot } from '../helpers/require-root';
import { tokenSecret } from '../mcp/token-parts';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '..', 'fixtures', 'mcp');
const REPO = join(HERE, '../../../../..');

async function docker(args: string[], timeout = 120_000): Promise<{ stdout: string; stderr: string; ok: boolean }> {
  try {
    const { stdout, stderr } = await execFileAsync('docker', args, { timeout, maxBuffer: 16 * 1024 * 1024 });
    return { stdout, stderr, ok: true };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    return { stdout: e.stdout ?? '', stderr: e.stderr ?? '', ok: false };
  }
}

const dockerOk = await (async () => {
  const r = await docker(['version', '--format', '{{.Server.Version}}'], 20_000);
  return r.ok && r.stdout.trim().length > 0;
})();
if (!dockerOk)
  console.warn('[spec 002] Docker unavailable: the joint MCP gateway + adapter + Authentik suite is NOT RUN');

// ---- names ------------------------------------------------------------------------------------

const RUN = `sj${Date.now().toString(36)}`;
const GATEWAY_IMAGE = DEFAULT_AGENTGATEWAY_IMAGE;
const NODE = 'mirror.gcr.io/library/node:22-alpine';
const BUN_BASE = 'mirror.gcr.io/oven/bun:1.4.5-slim';
const AK_IMAGE = AUTHENTIK_SERVER_IMAGE;
const PG_IMAGE = 'postgres:16-alpine';
const TRAEFIK_IMAGE = 'traefik:v3.5.6';
const ADAPTER_IMAGE = `${RUN}-mcp-auth-test:latest`;

const NET = `${RUN}-hola`;
const APP1 = `${RUN}-app1`;
const APP2 = `${RUN}-app2`;
const GW = `${RUN}-gw`;
const AUTH = `${RUN}-mcp-auth`;
const TRAEFIK = `${RUN}-traefik`;
const UP1 = `${RUN}-up1`;
const UP2 = `${RUN}-up2`;
const PG = `${RUN}-pg`;
const AKS = `${RUN}-ak-server`;
const AKW = `${RUN}-ak-worker`;
const VOL = { gateway: `${RUN}-vgw`, secrets: `${RUN}-vsec`, sockets: `${RUN}-vsock` };

const T1 = 'aaaaaaaaaa';
const T2 = 'bbbbbbbbbb';
const DEP1 = `${RUN}-dep1`;
const DEP2 = `${RUN}-dep2`;
const DOMAIN = 'mcp.sj.test';
const RESOURCE = `https://${DOMAIN}/mcp`;

const SECRET_KEY = randomBytes(40).toString('hex');
const PG_PASS = randomBytes(16).toString('hex');
const BOOTSTRAP_TOKEN = randomBytes(32).toString('hex');
const USER_PASSWORD = `Pw-${randomBytes(12).toString('hex')}`;
// Synthetic upstream credentials: clearly fake, unique, never real.
const S1 = `synthetic-upstream-one-${randomBytes(9).toString('hex')}`;
const S1_NEXT = `synthetic-upstream-one-next-${randomBytes(9).toString('hex')}`;
const S2 = `synthetic-upstream-two-${randomBytes(9).toString('hex')}`;
const S2_NEXT = `synthetic-upstream-two-next-${randomBytes(9).toString('hex')}`;

// ---- state ------------------------------------------------------------------------------------

let dataDir = '';
let fixtureDir = '';
let rt: McpRuntime;
let gateway: RealMcpGatewayService;
let routing: RealRoutingService;
let tlsPort = 0;
let akPort = '';
let AK = '';
let akIp = '';
let provisioner: RealAuthentikProvisionerService;
let pkce: PkceContext;
let oauthIssuer = '';
let rpcId = 1;
let wrappedDocker: DockerService;
const secretsSeen = new Set<string>([S1, S1_NEXT, S2, S2_NEXT, USER_PASSWORD, BOOTSTRAP_TOKEN]);
const captured: string[] = [];
let restoreStreams: (() => void) | undefined;
let authentikReady: Promise<void> | undefined;

const baseEnv: Record<string, string> = {
  HOLA_MCP_ENABLED: 'true',
  HOLA_AUTH_MODE: 'authentik',
  HOLA_MCP_DOMAIN: DOMAIN,
  HOLA_MCP_EXPOSURE: 'public',
  HOLA_MCP_GATEWAY_CONTAINER: GW,
  HOLA_MCP_AUTH_CONTAINER: AUTH,
};

/** Test-owned knobs of the fake deployment source. */
const world = {
  specs: [
    { targetId: T1, deploymentId: DEP1, endpointId: 'notes', container: UP1, network: APP1 },
    { targetId: T2, deploymentId: DEP2, endpointId: 'notes', container: UP2, network: APP2 },
  ] as Array<{ targetId: string; deploymentId: string; endpointId: string; container: string; network: string }>,
  /** What each deployment's secret env holds now; `undefined` = not readable. */
  secrets: { [T1]: S1 as string | undefined, [T2]: S2 as string | undefined } as Record<string, string | undefined>,
  log: [] as string[],
  corruptConfig: false,
};

// ---- the TLS client (through Traefik) ---------------------------------------------------------

interface Wire {
  status: number;
  headers: Record<string, string>;
  text: string;
}

function httpsRequest(
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; timeout?: number } = {},
): Promise<Wire> {
  return new Promise((resolve) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: tlsPort,
        path,
        method: init.method ?? 'POST',
        servername: DOMAIN,
        rejectUnauthorized: false,
        headers: { host: DOMAIN, ...init.headers },
        timeout: init.timeout ?? 15_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers))
            headers[k] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
          resolve({ status: res.statusCode ?? 0, headers, text: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ status: 0, headers: {}, text: `transport-error: ${e.message}` }));
    if (init.body) req.write(init.body);
    req.end();
  });
}

interface Auth {
  bearer?: string;
  apiKey?: string;
}
interface Rpc extends Wire {
  body: { result?: Record<string, any>; error?: { message?: string; code?: number } } | undefined;
}

async function rpc(
  auth: Auth,
  method: string,
  params?: Record<string, unknown>,
  extra: { era?: string; headers?: Record<string, string> } = {},
): Promise<Rpc> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': extra.era ?? '2025-06-18',
    ...extra.headers,
  };
  if (auth.bearer) headers.authorization = `Bearer ${auth.bearer}`;
  if (auth.apiKey) headers['x-api-key'] = auth.apiKey;
  const wire = await httpsRequest('/mcp', {
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, ...(params ? { params } : {}) }),
  });
  const sse = /^data: (.*)$/m.exec(wire.text);
  let body: Rpc['body'];
  try {
    body = JSON.parse(sse ? sse[1]! : wire.text);
  } catch {
    body = undefined;
  }
  return { ...wire, body };
}

const tool = (r: Rpc): string[] =>
  ((r.body?.result?.tools as Array<{ name: string }> | undefined) ?? []).map((t) => t.name).sort();
/** A call that reached an upstream: its result carries the fixture's marker. */
const served = (r: Rpc, upstream: 'one' | 'two'): boolean =>
  r.status === 200 && JSON.stringify(r.body).includes(`upstream=${upstream}`);

// ---- fixture counters --------------------------------------------------------------------------

interface Stats {
  requests: number;
  byMethod: Record<string, number>;
  toolCalls: Record<string, number>;
  unauthorized: number;
  authorized: number;
  seenHeaders: Array<{ method: string; names: string[]; authorization: string }>;
}

async function ipOf(container: string, network: string): Promise<string> {
  const r = await docker(
    ['inspect', '-f', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, container],
    20_000,
  );
  return r.stdout.trim();
}
async function stats(which: 1 | 2): Promise<Stats> {
  const ip = await ipOf(which === 1 ? UP1 : UP2, which === 1 ? APP1 : APP2);
  return (await (await fetch(`http://${ip}:8080/__control/stats`)).json()) as Stats;
}
async function control(which: 1 | 2, path: string, body?: unknown): Promise<void> {
  const ip = await ipOf(which === 1 ? UP1 : UP2, which === 1 ? APP1 : APP2);
  await fetch(`http://${ip}:8080${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) });
}
async function resetStats(): Promise<void> {
  await control(1, '/__control/reset');
  await control(2, '/__control/reset');
}
const totalRequests = async (): Promise<[number, number]> => [(await stats(1)).requests, (await stats(2)).requests];
const toolCallCount = (s: Stats): number => Object.values(s.toolCalls).reduce((a, b) => a + b, 0);

async function waitFor(check: () => Promise<boolean>, bound = 10_000, step = 150): Promise<boolean> {
  const end = Date.now() + bound;
  while (Date.now() < end) {
    if (await check().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return false;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The real access service has a maintenance timer; the slot interface does not name `stop`. */
const stopAccess = (access: unknown): void => (access as { stop?: () => void }).stop?.();

// ---- the fake deployment source ----------------------------------------------------------------

const fakeDeployments = {
  async getDeployment(id: string) {
    const s = world.specs.find((x) => x.deploymentId === id);
    if (!s) throw Object.assign(new Error('deployment not found'), { status: 404 });
    return { id, mcpConsents: [{ endpointId: s.endpointId, targetId: s.targetId }] };
  },
  async mcpDesiredTargets(options?: McpDesiredOptions): Promise<McpDesiredTargets> {
    const targets: McpRenderTarget[] = [];
    const statuses: McpTargetStatus[] = [];
    const values: string[] = [];
    for (const s of world.specs) {
      const row = (state: McpTargetStatus['state'], reason?: McpTargetStatus['reason']) =>
        statuses.push({
          targetId: s.targetId,
          deploymentId: s.deploymentId,
          endpointId: s.endpointId,
          state,
          ...(reason ? { reason } : {}),
        });
      if (options?.excluded?.has(s.deploymentId)) {
        row('withdrawn', 'excluded');
        continue;
      }
      const ip = await ipOf(s.container, s.network);
      if (!ip) {
        row('pending', 'not-running');
        continue;
      }
      const value = world.secrets[s.targetId];
      if (value) values.push(value);
      const verdict = await rt.credentials.prepare(s.targetId, value);
      if (!verdict.ok) {
        row('degraded', 'credential-unavailable');
        continue;
      }
      targets.push({
        targetId: s.targetId,
        ip,
        port: 8080,
        path: '/mcp',
        auth: 'bearer',
        deploymentId: s.deploymentId,
        endpointId: s.endpointId,
      });
      row('active');
    }
    return {
      targets,
      statuses,
      deploymentIds: world.specs.map((s) => s.deploymentId),
      redact: (t) => values.reduce((acc, v) => acc.split(v).join('<redacted>'), t),
    };
  },
} as unknown as DeploymentService;

// ---- infrastructure ----------------------------------------------------------------------------

async function must(args: string[], what: string, timeout = 180_000): Promise<string> {
  const r = await docker(args, timeout);
  if (!r.ok) throw new Error(`${what}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Authentik's docker wrapper: the access service reads the platform network by its fixed name `hola` and Authentik by `authentik-server`. */
function wrapDocker(real: RealDockerService): DockerService {
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === 'networkEndpoints') {
        return async (name: string) => {
          const list = await target.networkEndpoints(name === 'hola' ? NET : name);
          return name === 'hola' ? list.map((e) => (e.name === AKS ? { ...e, name: 'authentik-server' } : e)) : list;
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as unknown as DockerService;
}

async function startAuthentik(): Promise<void> {
  // Published on a port chosen up front, so the Base URL Authentik 2026.11 requires is
  // the origin this suite reaches it at.
  akPort = String(freeLocalPort());
  AK = `http://127.0.0.1:${akPort}`;
  const akEnv = [
    '-e',
    `AUTHENTIK_SECRET_KEY=${SECRET_KEY}`,
    '-e',
    `AUTHENTIK_POSTGRESQL__HOST=${PG}`,
    '-e',
    'AUTHENTIK_POSTGRESQL__USER=authentik',
    '-e',
    `AUTHENTIK_POSTGRESQL__PASSWORD=${PG_PASS}`,
    '-e',
    'AUTHENTIK_POSTGRESQL__NAME=authentik',
    '-e',
    `AUTHENTIK_BOOTSTRAP_TOKEN=${BOOTSTRAP_TOKEN}`,
    '-e',
    `AUTHENTIK_BOOTSTRAP_PASSWORD=${PG_PASS}`,
    ...authentikRunFlags(AK),
  ];
  await must(
    [
      'run',
      '-d',
      '--name',
      PG,
      '--network',
      NET,
      '--label',
      `${RUN}=1`,
      '-e',
      'POSTGRES_USER=authentik',
      '-e',
      `POSTGRES_PASSWORD=${PG_PASS}`,
      '-e',
      'POSTGRES_DB=authentik',
      PG_IMAGE,
    ],
    'postgres',
  );
  await must(
    [
      'run',
      '-d',
      '--name',
      AKS,
      '--network',
      NET,
      '--label',
      `${RUN}=1`,
      '--label',
      'com.docker.compose.project=hola',
      '--label',
      'com.docker.compose.service=authentik-server',
      '-p',
      `127.0.0.1:${akPort}:9000`,
      ...akEnv,
      AK_IMAGE,
      'server',
    ],
    'authentik server',
  );
  await must(
    ['run', '-d', '--name', AKW, '--network', NET, '--label', `${RUN}=1`, ...akEnv, AK_IMAGE, 'worker'],
    'authentik worker',
  );
  akIp = await ipOf(AKS, NET);
}

async function ak<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${AK}${path}`, {
    method,
    headers: { Authorization: `Bearer ${BOOTSTRAP_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
}

async function waitForAuthentik(timeoutMs = 480_000): Promise<void> {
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
      throw new Error(`Authentik not ready:\n${(await docker(['logs', '--tail', '40', AKS], 15_000)).stdout}`);
    await sleep(3_000);
  }
}

async function createUser(username: string): Promise<{ pk: number; uuid: string }> {
  const created = await ak('POST', '/api/v3/core/users/', {
    username,
    name: username,
    email: `${username}@example.test`,
    is_active: true,
    path: 'sj',
  });
  if (created.status !== 201)
    throw new Error(`create user ${username}: ${created.status} ${JSON.stringify(created.body)}`);
  const pw = await ak('POST', `/api/v3/core/users/${created.body.pk}/set_password/`, { password: USER_PASSWORD });
  if (pw.status !== 204) throw new Error(`set password: ${pw.status}`);
  return { pk: created.body.pk, uuid: created.body.uuid };
}

async function buildAdapterImage(): Promise<void> {
  const ctx = await mkdtemp(join(tmpdir(), `${RUN}-image-`));
  const server = join(ctx, 'app/packages/server');
  await mkdir(join(server, 'src/services/core/mcp'), { recursive: true });
  await cp(join(REPO, 'packages/server/src/mcp-auth'), join(server, 'src/mcp-auth'), { recursive: true });
  for (const f of ['types.ts', 'adapter-codec.ts'])
    await cp(join(REPO, 'packages/server/src/services/core/mcp', f), join(server, 'src/services/core/mcp', f));
  await cp(join(REPO, 'node_modules/jose'), join(ctx, 'app/node_modules/jose'), { recursive: true });
  await writeFile(join(ctx, 'Dockerfile'), `FROM ${BUN_BASE}\nCOPY app /app\nWORKDIR /app/packages/server\n`);
  const built = await docker(['build', '-t', ADAPTER_IMAGE, ctx], 300_000);
  await rm(ctx, { recursive: true, force: true });
  if (!built.ok) throw new Error(`adapter image build failed: ${built.stderr}`);
}

/** The runtime Hola would build, with the gateway pointed at this suite's containers and volumes. */
function buildRuntime(env: Record<string, string> = baseEnv): { rt: McpRuntime; gateway: RealMcpGatewayService } {
  const runtime = createMcpRuntime({ dataDir, docker: wrappedDocker, env: env as NodeJS.ProcessEnv });
  // Evidence of ordering: every config write and every barrier call, as they happen.
  const files = runtime.files as {
    writeGroupFile: (p: string, b: Uint8Array | string, g: number, m?: number) => Promise<void>;
  };
  const writeGroupFile = files.writeGroupFile.bind(files);
  files.writeGroupFile = async (path, bytes, gid, mode) => {
    const out =
      world.corruptConfig && path.endsWith('/config.yaml') ? `${String(bytes)}\nroutes: [unterminated\n` : bytes;
    await writeGroupFile(path, out, gid, mode);
    if (path.endsWith('/config.yaml')) world.log.push('config');
  };
  const store = runtime.adapterStore as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  for (const m of ['raiseBarrier', 'lowerBarrier', 'barAll']) {
    const original = store[m]!.bind(runtime.adapterStore);
    store[m] = async (...args: unknown[]) => {
      world.log.push(m);
      return original(...args);
    };
  }
  const gw = new RealMcpGatewayService(runtime, new McpGatewayAdminClient(runtime.paths.adminSocket), {
    image: GATEWAY_IMAGE,
    volumes: { gateway: VOL.gateway, secrets: VOL.secrets },
    container: GW,
    network: NET,
    adapter: { container: AUTH, service: 'mcp-auth' },
    limits: { rateLimitPerMinute: 6000, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
  });
  runtime.gateway = gw;
  runtime.bindDeployments(fakeDeployments);
  return { rt: runtime, gateway: gw };
}

async function applyNow(): Promise<void> {
  gateway.requestApply('periodic');
  await gateway.whenSettled();
}

/** Re-evaluate the MCP route as the deployment service does, and write or remove the route file. */
async function reconcileRoute(env: Record<string, string> = baseEnv): Promise<ReturnType<typeof mcpRouteDecision>> {
  const decision = mcpRouteDecision(env as NodeJS.ProcessEnv, {
    providerEnabled: true,
    gatewayContainer: true,
    adapterContainer: true,
    gatewayUrl: `http://${GW}:3000`,
  });
  await routing.emitMcpRoute(decision.state === 'emitted' ? decision.route : undefined);
  (rt.gateway as RealMcpGatewayService).setRoute(
    decision.state === 'emitted' ? { state: 'emitted' } : { state: 'withheld', reason: decision.reason },
  );
  return decision;
}

const grant = (deploymentId: string, targetId: string, tools: 'all' | string[]): McpProfileGrant => ({
  deploymentId,
  endpointId: 'notes',
  targetId,
  tools: tools === 'all' ? { kind: 'all', acknowledgedAt: new Date().toISOString() } : { kind: 'tools', names: tools },
});

async function logsOf(container: string): Promise<string> {
  const r = await docker(['logs', container], 60_000);
  return r.stdout + r.stderr;
}

/** Policy-relevant Hola state, with the bookkeeping that legitimately moves on use (`revision`, last-used) left out. */
async function snapshotHolaState(): Promise<Record<string, string>> {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([k]) => !['revision', 'lastUsedAt', 'lastUsed'].includes(k))
          .map(([k, x]) => [k, strip(x)]),
      );
    return v;
  };
  const json = async (p: string) =>
    JSON.stringify(strip(JSON.parse((await readFile(p, 'utf8').catch(() => 'null')) || 'null')));
  const sha = (t: string) => createHash('sha256').update(t).digest('hex');
  return {
    access: sha(await json(rt.paths.access)),
    store: sha(await json(rt.paths.adapterStore)),
    config: sha(await readFile(rt.paths.gatewayConfig, 'utf8')),
    profiles: sha(JSON.stringify(await rt.access.listProfiles())),
    tokens: sha(JSON.stringify(strip(await rt.access.listTokens()))),
    bindings: sha(JSON.stringify(await rt.access.listBindings())),
  };
}

// ---- the suite ---------------------------------------------------------------------------------

requireRoot('mcp-gateway-auth.it.ts');

describe.skipIf(!dockerOk || !isRoot)(
  'MCP gateway + auth adapter + Authentik, end to end (joint acceptance J1-J12)',
  () => {
    let dev: { id: string; token: string };
    let ops: { id: string; token: string };
    let both: { id: string; token: string };
    let empty: { id: string; token: string };

    beforeAll(async () => {
      // Capture everything Hola's own process prints, for the J12 secret scan.
      const out = process.stdout.write.bind(process.stdout);
      const err = process.stderr.write.bind(process.stderr);
      process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => (
        captured.push(String(chunk)),
        (out as any)(chunk, ...rest)
      )) as typeof process.stdout.write;
      process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => (
        captured.push(String(chunk)),
        (err as any)(chunk, ...rest)
      )) as typeof process.stderr.write;
      restoreStreams = () => {
        process.stdout.write = out;
        process.stderr.write = err;
      };

      dataDir = await mkdtemp(join(tmpdir(), `${RUN}-`));
      fixtureDir = join(dataDir, 'fixtures');
      await mkdir(fixtureDir, { recursive: true });
      const real = new RealDockerService();
      wrappedDocker = wrapDocker(real);

      for (const n of [NET, APP1, APP2]) await must(['network', 'create', '--label', `${RUN}=1`, n], `network ${n}`);
      // Authentik first: its first boot (migrations) is the long pole and everything else runs meanwhile.
      await startAuthentik();
      authentikReady = waitForAuthentik();
      authentikReady.catch(() => undefined);

      // Host directories exactly as the compose volumes are owned (contracts/adapter-store.md, gateway-config.md).
      const first = buildRuntime();
      rt = first.rt;
      gateway = first.gateway;
      const p = rt.paths;
      await rt.files.ensureGroupDir(p.gatewayDir, 0, 0o755);
      await rt.files.ensureGroupDir(p.secretsDir, 64990);
      await rt.files.ensureGroupDir(p.adapterDir, 64991);
      await mkdir(p.socketsDir, { recursive: true });
      await chown(p.socketsDir, 65532, 65532);
      await chmod(p.socketsDir, 0o755);
      await mkdir(p.usageDir, { recursive: true });
      await chown(p.usageDir, 65533, 65533);
      await chmod(p.usageDir, 0o700);
      for (const [name, dir] of [
        [VOL.gateway, p.gatewayDir],
        [VOL.secrets, p.secretsDir],
        [VOL.sockets, p.socketsDir],
      ] as const) {
        await must(
          [
            'volume',
            'create',
            '--driver',
            'local',
            '--opt',
            'type=none',
            '--opt',
            'o=bind',
            '--opt',
            `device=${dir}`,
            '--label',
            `${RUN}=1`,
            name,
          ],
          `volume ${name}`,
        );
      }
      await rt.files.writeGroupFile(p.gatewayConfig, renderBootstrapConfig(), 0, 0o644);

      // The real adapter, as the compose service runs it.
      await buildAdapterImage();
      await must(
        [
          'run',
          '-d',
          '--name',
          AUTH,
          '--network',
          NET,
          '--label',
          `${RUN}=1`,
          '--label',
          'com.docker.compose.project=hola',
          '--label',
          'com.docker.compose.service=mcp-auth',
          '--user',
          '65533:65533',
          '--group-add',
          '64991',
          '--read-only',
          '--tmpfs',
          '/tmp',
          '--cap-drop',
          'ALL',
          '--security-opt',
          'no-new-privileges:true',
          '-v',
          `${p.adapterDir}:/etc/hola-mcp-auth:ro`,
          '-v',
          `${p.usageDir}:/var/lib/hola-mcp-auth`,
          ADAPTER_IMAGE,
          'bun',
          'src/mcp-auth/main.ts',
        ],
        'adapter',
      );

      // Two fixture upstreams; each enforces ITS OWN bearer from a file the test controls.
      for (const [name, network, tag, secret, file] of [
        [UP1, APP1, 'one', S1, 'up1.token'],
        [UP2, APP2, 'two', S2, 'up2.token'],
      ] as const) {
        await writeFile(join(fixtureDir, file), secret);
        await must(
          [
            'run',
            '-d',
            '--name',
            name,
            '--network',
            network,
            '--label',
            `${RUN}=1`,
            '-e',
            `NAME=${tag}`,
            '-e',
            'TOKEN_FILE=/run/up.token',
            '-v',
            `${join(fixtureDir, file)}:/run/up.token:ro`,
            '-v',
            `${join(FIXTURES, 'upstream')}:/app:ro`,
            NODE,
            'node',
            '/app/server.mjs',
          ],
          `fixture ${name}`,
        );
      }

      // The gateway container, with the stack service's hardening.
      await must(
        [
          'run',
          '-d',
          '--name',
          GW,
          '--network',
          NET,
          '--label',
          `${RUN}=1`,
          '--user',
          '65532:65532',
          '--group-add',
          '64990',
          '--read-only',
          '--cap-drop',
          'ALL',
          '--security-opt',
          'no-new-privileges',
          '--pids-limit',
          '512',
          '--memory',
          '512m',
          '-v',
          `${VOL.gateway}:/etc/agentgateway:ro`,
          '-v',
          `${VOL.secrets}:/run/secrets/hola-mcp:ro`,
          '-v',
          `${VOL.sockets}:/run/agentgateway`,
          GATEWAY_IMAGE,
          '-f',
          '/etc/agentgateway/config.yaml',
        ],
        'gateway',
      );
      for (const n of [APP1, APP2]) await must(['network', 'connect', n, GW], `attach gateway to ${n}`);

      // Traefik, file provider only, a throwaway certificate (never a real one).
      const tlsDir = join(dataDir, 'tls');
      await mkdir(tlsDir, { recursive: true });
      const cert = await execFileAsync('openssl', [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-keyout',
        join(tlsDir, 'k.pem'),
        '-out',
        join(tlsDir, 'c.pem'),
        '-subj',
        `/CN=${DOMAIN}`,
        '-addext',
        `subjectAltName=DNS:${DOMAIN}`,
      ]);
      void cert;
      const dyn = join(dataDir, 'runtime', 'traefik');
      await mkdir(dyn, { recursive: true });
      await writeFile(
        join(dyn, 'tls.yml'),
        'tls:\n  stores:\n    default:\n      defaultCertificate:\n        certFile: /tls/c.pem\n        keyFile: /tls/k.pem\n',
      );
      await must(
        [
          'run',
          '-d',
          '--name',
          TRAEFIK,
          '--network',
          NET,
          '--label',
          `${RUN}=1`,
          '-p',
          '127.0.0.1::443',
          '-v',
          `${dyn}:/dyn:ro`,
          '-v',
          `${tlsDir}:/tls:ro`,
          TRAEFIK_IMAGE,
          '--providers.file.directory=/dyn',
          '--providers.file.watch=true',
          '--entrypoints.websecure.address=:443',
          '--log.level=INFO',
        ],
        'traefik',
      );
      tlsPort = Number((await must(['port', TRAEFIK, '443/tcp'], 'traefik port')).split('\n')[0]!.split(':').pop());

      const storage = new RealStorageService({ holaDir: dataDir });
      await storage.initialize();
      routing = new RealRoutingService(storage, { baseDomain: 'sj.test' });

      // Hola's own boot: load -> beginBoot -> access.start -> gateway.start, then the route.
      await rt.start();
      await gateway.whenSettled();
      await reconcileRoute();
      // Traefik's file provider picks the route up asynchronously: ready when the gateway's own 401 is what answers.
      if (!(await waitFor(async () => (await rpc({}, 'tools/list')).status === 401, 60_000, 500)))
        throw new Error('the MCP route never became reachable through Traefik');
    }, 900_000);

    afterAll(async () => {
      restoreStreams?.();
      await gateway?.stop().catch(() => undefined);
      if (rt) stopAccess(rt.access);
      const own = await docker(['ps', '-aq', '--filter', `label=${RUN}=1`]);
      const ids = own.stdout.split('\n').filter(Boolean);
      const volumes = await anonymousVolumesOf(ids);
      if (ids.length) await docker(['rm', '-f', '-v', ...ids], 180_000);
      for (const n of [NET, APP1, APP2]) await docker(['network', 'rm', n]);
      for (const v of Object.values(VOL)) await docker(['volume', 'rm', '-f', v]);
      await expectVolumesRemoved(volumes);
      await docker(['rmi', ADAPTER_IMAGE]);
      if (dataDir) await rm(dataDir, { recursive: true, force: true });
    }, 240_000);

    // ============ J1 =============================================================================

    test('the stack is real: the gateway is healthy, the adapter is the real process, and the MCP route is emitted behind TLS', async () => {
      expect(gateway.status().state).toBe('healthy');
      const inspect = JSON.parse(await must(['inspect', AUTH], 'inspect adapter'))[0];
      expect(inspect.Config.Cmd).toEqual(['bun', 'src/mcp-auth/main.ts']);
      expect(inspect.Config.User).toBe('65533:65533');
      expect(inspect.HostConfig.ReadonlyRootfs).toBe(true);
      const config = await readFile(rt.paths.gatewayConfig, 'utf8');
      expect(config).toContain('extAuthz');
      const route = await readFile(join(dataDir, 'runtime', 'traefik', 'mcp.yml'), 'utf8');
      expect(route).toContain(`Host(\`${DOMAIN}\`)`);
      // Anything but https is not served: the throwaway certificate answers on the TLS port.
      const noToken = await rpc({}, 'tools/list');
      expect(noToken.status).toBe(401);
      // #744: the adapter's own challenge is a gateway-made denial and still reaches the client; only an
      // upstream's 401 is replaced.
      expect(noToken.headers['www-authenticate']).toBeDefined();
    });

    test('profiles, grants and tokens through the real access service', async () => {
      const a = rt.access;
      await a.createProfile({ id: 'dev', name: 'Dev' });
      await a.createProfile({ id: 'ops', name: 'Ops' });
      await a.createProfile({ id: 'both', name: 'Both' });
      await a.createProfile({ id: 'empty', name: 'Empty' });
      await a.setGrants('dev', [grant(DEP1, T1, 'all')]);
      await a.setGrants('ops', [grant(DEP2, T2, 'all')]);
      await a.setGrants('both', [grant(DEP1, T1, 'all'), grant(DEP2, T2, ['search'])]);
      dev = await a.createToken({ name: 'dev-ci', profile: 'dev' });
      ops = await a.createToken({ name: 'ops-ci', profile: 'ops' });
      both = await a.createToken({ name: 'both-ci', profile: 'both' });
      empty = await a.createToken({ name: 'empty-ci', profile: 'empty' });
      for (const t of [dev, ops, both, empty]) {
        secretsSeen.add(t.token);
        secretsSeen.add(tokenSecret(t.token));
      }
      await gateway.whenSettled();
      await applyNow();
      expect(gateway.status().state).toBe('healthy');
      // The adapter has the projection: a Hola token is accepted straight away.
      expect((await rpc({ bearer: dev.token }, 'tools/list')).status).toBe(200);
    }, 120_000);

    test('J1 (T301): one TLS URL lists and calls the tools of BOTH fixtures through a profile granting both; the upstream secret rides only the gateway hop', async () => {
      await resetStats();
      const list = await rpc({ bearer: both.token }, 'tools/list');
      expect(list.status).toBe(200);
      const names = tool(list);
      expect(names.filter((n) => n.startsWith(T1)).length).toBeGreaterThan(1);
      expect(names.filter((n) => n.startsWith(T2))).toEqual([`${T2}_search`]);
      const one = await rpc({ bearer: both.token }, 'tools/call', { name: `${T1}_search`, arguments: { query: 'x' } });
      const two = await rpc({ bearer: both.token }, 'tools/call', { name: `${T2}_search`, arguments: { query: 'x' } });
      expect(served(one, 'one')).toBe(true);
      expect(served(two, 'two')).toBe(true);
      // X-API-Key carries the same Hola token.
      expect(
        served(await rpc({ apiKey: both.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
      ).toBe(true);
    }, 60_000);

    // ============ J2 / J3 =========================================================================

    test('J2 (T302): two profiles on the same URL see and invoke disjoint targets; a guessed or stale tool name never reaches an upstream (fixture counters)', async () => {
      await resetStats();
      const devNames = tool(await rpc({ bearer: dev.token }, 'tools/list'));
      const opsNames = tool(await rpc({ bearer: ops.token }, 'tools/list'));
      expect(devNames.length).toBeGreaterThan(0);
      expect(opsNames.length).toBeGreaterThan(0);
      expect(devNames.every((n) => n.startsWith(T1))).toBe(true);
      expect(opsNames.every((n) => n.startsWith(T2))).toBe(true);
      // Each invokes its own, and ONLY its own.
      expect(
        served(await rpc({ bearer: dev.token }, 'tools/call', { name: `${T1}_echo`, arguments: { text: 'a' } }), 'one'),
      ).toBe(true);
      expect(
        served(await rpc({ bearer: ops.token }, 'tools/call', { name: `${T2}_echo`, arguments: { text: 'b' } }), 'two'),
      ).toBe(true);
      // A guessed name on the other profile's target, a stale one, and one that never existed.
      const before: [number, number] = await totalRequests();
      for (const [who, name] of [
        [dev, `${T2}_search`],
        [ops, `${T1}_search`],
        [dev, `${T2}_admin_secret`],
        [dev, 'cccccccccc_search'],
        [ops, `${T1}_admin_secret`],
      ] as const) {
        const r = await rpc({ bearer: who.token }, 'tools/call', { name, arguments: {} });
        expect(served(r, 'one') || served(r, 'two'), `${who.id} -> ${name}`).toBe(false);
      }
      const after = await totalRequests();
      // Not one request reached either upstream for those five (dev's two fixture-bound calls above are in `before`).
      expect(after).toEqual(before);
      // Discovery never touched the other target either: dev -> UP1 only, ops -> UP2 only.
      const s1 = await stats(1);
      const s2 = await stats(2);
      expect(s1.toolCalls.echo).toBe(1);
      expect(s2.toolCalls.echo).toBe(1);
      expect(Object.keys(s1.toolCalls)).toEqual(['echo']);
      expect(Object.keys(s2.toolCalls)).toEqual(['echo']);
    }, 60_000);

    test('J2: a narrower tool scope on a shared URL (CEL-TARGET): "both" gets search on T2 and nothing else of it', async () => {
      await resetStats();
      const names = tool(await rpc({ bearer: both.token }, 'tools/list'));
      expect(names.some((n) => n.startsWith(T2) && /echo|admin_secret/.test(n))).toBe(false);
      const denied = await rpc({ bearer: both.token }, 'tools/call', { name: `${T2}_admin_secret`, arguments: {} });
      expect(served(denied, 'two')).toBe(false);
      expect((await stats(2)).toolCalls.admin_secret ?? 0).toBe(0);
    }, 60_000);

    test('J3 (T303): no credential, an invalid one, an ambiguous pair and a wrong-profile credential see zero tools and reach zero upstream requests', async () => {
      await resetStats();
      const cases: Array<[string, Auth, (r: Rpc) => boolean]> = [
        ['no credential', {}, (r) => r.status === 401],
        ['malformed token', { bearer: 'hola_mcp_not-a-token' }, (r) => r.status === 401],
        ['right id, wrong secret', { bearer: `hola_mcp_${dev.id}_${'A'.repeat(43)}` }, (r) => r.status === 401],
        ['unknown id', { bearer: `hola_mcp_aaaaaaaaaaaa_${tokenSecret(dev.token)}` }, (r) => r.status === 401],
        [
          'ambiguous: Authorization and X-API-Key both present',
          { bearer: dev.token, apiKey: dev.token },
          (r) => r.status === 401,
        ],
        [
          "another token's secret under this id (SEC-B-CROSS)",
          { bearer: `hola_mcp_${dev.id}_${tokenSecret(ops.token)}` },
          (r) => r.status === 401,
        ],
        ['a profile with no grants', { bearer: empty.token }, (r) => tool(r).length === 0],
      ];
      for (const [name, auth, ok] of cases) {
        const list = await rpc(auth, 'tools/list');
        expect(ok(list), `${name}: status ${list.status} ${list.text.slice(0, 120)}`).toBe(true);
        const call = await rpc(auth, 'tools/call', { name: `${T1}_search`, arguments: {} });
        expect(served(call, 'one') || served(call, 'two'), `${name}: call`).toBe(false);
      }
      expect(await totalRequests()).toEqual([0, 0]);
    }, 60_000);

    test('R15 Origin: a request that carries an Origin is refused 403 by the adapter before any upstream contact; without one the same credential is served', async () => {
      await resetStats();
      for (const origin of ['https://other.example.test', 'null', 'https://other.example.test/']) {
        for (const via of [{ bearer: both.token }, { apiKey: both.token }] as Auth[]) {
          const list = await rpc(via, 'tools/list', undefined, { headers: { origin } });
          expect(list.status, `tools/list with Origin ${origin}: ${list.text.slice(0, 120)}`).toBe(403);
          expect(JSON.parse(list.text)).toEqual({ error: 'forbidden', error_description: 'origin-refused' });
          expect(list.headers['www-authenticate']).toBeUndefined();
          const call = await rpc(via, 'tools/call', { name: `${T1}_search`, arguments: {} }, { headers: { origin } });
          expect(call.status).toBe(403);
        }
      }
      // No credential and an Origin: the same 403, so the answer says nothing about the credential.
      expect(
        (await rpc({}, 'tools/list', undefined, { headers: { origin: 'https://other.example.test' } })).status,
      ).toBe(403);
      expect(await totalRequests()).toEqual([0, 0]);
      // No Origin (a CLI or SDK client): served as before.
      expect(
        served(await rpc({ bearer: both.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
      ).toBe(true);
    }, 60_000);

    // ============ J5 ==============================================================================

    test("J5 (T305): the client's Authorization, X-API-Key and identity headers never reach an upstream; each upstream secret reaches only its own target", async () => {
      await resetStats();
      // Every identity and forwarding header the contract strips (26), sent by a hostile client with a forged value.
      const hostile: Record<string, string> = Object.fromEntries(
        MCP_STRIP_HEADERS.filter((h) => h !== 'x-api-key').map((h) => [h, 'forged-by-client']),
      );
      hostile['x-custom-passthrough'] = 'kept';
      for (const via of [{ bearer: both.token }, { apiKey: both.token }] as Auth[]) {
        expect(
          served(
            await rpc(via, 'tools/call', { name: `${T1}_echo`, arguments: { text: 'p' } }, { headers: hostile }),
            'one',
          ),
        ).toBe(true);
        expect(
          served(await rpc(via, 'tools/call', { name: `${T2}_search`, arguments: {} }, { headers: hostile }), 'two'),
        ).toBe(true);
      }
      for (const which of [1, 2] as const) {
        const s = await stats(which);
        // The fixture rejects anything but ITS OWN secret: a client credential or the other target's secret would count here.
        expect(s.unauthorized, `upstream ${which} saw a credential that was not its own`).toBe(0);
        expect(s.authorized, `upstream ${which} never received its own secret`).toBeGreaterThan(0);
        expect(s.seenHeaders.length).toBeGreaterThan(0);
        for (const h of s.seenHeaders) {
          for (const stripped of MCP_ROUTE_STRIP_HEADERS.filter((n) => n !== 'authorization'))
            expect(h.names, `${h.method}: ${stripped}`).not.toContain(stripped);
          expect(h.names).toContain('x-custom-passthrough');
          // `authorization` here is the GATEWAY's own bearer for this target (the fixture counted it as authorized above), never the client's.
          expect(h.authorization).toBe('present');
        }
      }
      // A client sending the OTHER target's secret as its own credential gains nothing.
      const sneaky = await rpc({ bearer: S2 }, 'tools/call', { name: `${T2}_search`, arguments: {} });
      expect(sneaky.status).toBe(401);
    }, 60_000);

    // ============ credential rotation and rollback =================================================

    test('credential rotation and rollback: a rotated secret is picked up with no restart, an unreadable one fails the target closed, and the old value returns on rollback', async () => {
      const secretFile = join(rt.paths.secretsDir, `${T2}.token`);
      expect((await readFile(secretFile, 'utf8')).trim()).toBe(S2);
      const st = await stat(secretFile);
      expect({ mode: st.mode & 0o7777, uid: st.uid, gid: st.gid }).toEqual({ mode: 0o440, uid: 0, gid: 64990 });

      // Rotate: the upstream starts accepting the new value, Hola's source hands it over.
      await writeFile(join(fixtureDir, 'up2.token'), S2_NEXT);
      world.secrets[T2] = S2_NEXT;
      const t0 = Date.now();
      await applyNow();
      const rotated = await waitFor(
        async () =>
          served(await rpc({ bearer: both.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two'),
        15_000,
        200,
      );
      console.info(`[mcp-gateway-auth.it] rotation visible after ${Date.now() - t0} ms`);
      expect(rotated).toBe(true);
      expect((await readFile(secretFile, 'utf8')).trim()).toBe(S2_NEXT);
      // The other target is untouched.
      expect(
        served(await rpc({ bearer: both.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
      ).toBe(true);

      // The source cannot read the value: the target fails closed (no tools, no upstream contact, no stale file kept).
      world.secrets[T2] = undefined;
      await applyNow();
      await resetStats();
      const gone = await rpc({ bearer: both.token }, 'tools/list');
      expect(tool(gone).some((n) => n.startsWith(T2))).toBe(false);
      expect(
        served(await rpc({ bearer: both.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two'),
      ).toBe(false);
      expect((await stats(2)).requests).toBe(0);
      expect(gateway.status().targets.find((t) => t.targetId === T2)).toMatchObject({
        state: 'degraded',
        reason: 'credential-unavailable',
      });
      expect(await readFile(secretFile, 'utf8').catch(() => undefined)).toBeUndefined();

      // Roll back to the previous secret on both sides: served again with the old value.
      await writeFile(join(fixtureDir, 'up2.token'), S2);
      world.secrets[T2] = S2;
      await applyNow();
      expect(
        await waitFor(
          async () =>
            served(await rpc({ bearer: both.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two'),
          15_000,
          200,
        ),
      ).toBe(true);
      expect((await readFile(secretFile, 'utf8')).trim()).toBe(S2);
      // A rotation the upstream does NOT accept is a denial at the upstream, never a fallback to the old file.
      // The client sees the gateway's neutral 502, not the upstream's 401 (#744).
      world.secrets[T2] = S2_NEXT;
      await applyNow();
      const mismatch = await waitFor(
        async () =>
          (await rpc({ bearer: both.token }, 'tools/call', { name: `${T2}_search`, arguments: {} })).status === 502,
        15_000,
        200,
      );
      expect(mismatch).toBe(true);
      world.secrets[T2] = S2;
      await applyNow();
      expect(
        await waitFor(
          async () =>
            served(await rpc({ bearer: both.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two'),
          15_000,
          200,
        ),
      ).toBe(true);
    }, 180_000);

    // ============ J6 / J7 / J8 ====================================================================

    test('J6 (T306): resources, prompts, tasks, sampling, elicitation and an unknown method are refused with zero upstream contact', async () => {
      await resetStats();
      const methods: Array<[string, Record<string, unknown> | undefined]> = [
        ['resources/list', undefined],
        ['resources/templates/list', undefined],
        ['resources/read', { uri: 'fixture://one/doc' }],
        ['resources/subscribe', { uri: 'fixture://one/doc' }],
        ['prompts/list', undefined],
        ['prompts/get', { name: 'greet' }],
        ['tasks/list', undefined],
        ['tasks/get', { taskId: 'x' }],
        ['sampling/createMessage', { messages: [], maxTokens: 1 }],
        ['elicitation/create', { message: 'x', requestedSchema: { type: 'object', properties: {} } }],
        ['completion/complete', { ref: { type: 'ref/prompt', name: 'greet' }, argument: { name: 'a', value: '' } }],
        ['logging/setLevel', { level: 'info' }],
        ['unknown/method', undefined],
      ];
      const verdicts: string[] = [];
      for (const [method, params] of methods) {
        const r = await rpc({ bearer: both.token }, method, params);
        const leaked =
          r.body?.result?.resources ??
          r.body?.result?.prompts ??
          r.body?.result?.resourceTemplates ??
          r.body?.result?.tasks;
        verdicts.push(`${method} -> ${r.status}`);
        expect(leaked, method).toBeUndefined();
      }
      const [s1, s2] = [await stats(1), await stats(2)];
      expect(
        s1.requests,
        `upstream one was contacted: ${JSON.stringify(s1.byMethod)} after ${verdicts.join('; ')}`,
      ).toBe(0);
      expect(
        s2.requests,
        `upstream two was contacted: ${JSON.stringify(s2.byMethod)} after ${verdicts.join('; ')}`,
      ).toBe(0);
    }, 90_000);

    test('J7 (T307): an upstream 401 challenge and a redirect carry no challenge or location to the client, and the redirect is never followed', async () => {
      await resetStats();
      await control(1, '/__control/mode', { mode: 'challenge' });
      try {
        const r = await rpc({ bearer: both.token }, 'tools/call', { name: `${T1}_search`, arguments: {} });
        console.info(
          `[mcp-gateway-auth.it] UPSTREAM-401 as the client sees it: status ${r.status}, www-authenticate=${r.headers['www-authenticate'] ?? '-'}, body=${r.text.slice(0, 120)}`,
        );
        expect(r.headers['www-authenticate']).toBeUndefined();
        expect(r.text).not.toContain('invalid_token');
      } finally {
        await control(1, '/__control/mode', { mode: 'ok' });
      }
      // A redirect that points at the OTHER upstream: if the gateway followed it, upstream two would count a request.
      const two = await ipOf(UP2, APP2);
      await control(1, '/__control/mode', { mode: 'redirect', location: `http://${two}:8080/mcp?followed=1` });
      await control(2, '/__control/reset');
      try {
        const r = await rpc({ bearer: both.token }, 'tools/call', { name: `${T1}_search`, arguments: {} });
        console.info(
          `[mcp-gateway-auth.it] NO-REDIRECT as the client sees it: status ${r.status}, location=${r.headers.location ?? '-'}, body=${r.text.slice(0, 120)}`,
        );
        expect(r.headers.location).toBeUndefined();
        expect(r.text).not.toContain('followed=1');
      } finally {
        await control(1, '/__control/mode', { mode: 'ok' });
      }
      expect((await stats(2)).requests, 'the redirect was followed to the other upstream').toBe(0);
      expect(
        served(await rpc({ bearer: both.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
      ).toBe(true);
    }, 60_000);

    // Formerly a `test.failing` BLOCKER (slice 03 follow-up 1, contracts/gateway-config.md amendment 4): the pinned gateway relays
    // an upstream's HTTP status and body on a failed call. #744: the route's response transformation replaces any upstream 401,
    // 403, 407 or 3xx with a neutral 502 and a fixed body, after the adapter has run, so its own challenge is untouched.
    test('J7 (T307): an upstream 401 or redirect status and body never reach the client; the client gets a neutral gateway error', async () => {
      await resetStats();
      await control(1, '/__control/mode', { mode: 'challenge' });
      try {
        const r = await rpc({ bearer: both.token }, 'tools/call', { name: `${T1}_search`, arguments: {} });
        expect(r.status).not.toBe(401);
        expect(r.status).toBe(502);
        expect(r.text).not.toContain('upstream-challenge');
        expect(JSON.parse(r.text)).toEqual({ error: 'mcp-upstream-error' });
        expect(r.headers['www-authenticate']).toBeUndefined();
      } finally {
        await control(1, '/__control/mode', { mode: 'ok' });
      }
      const two = await ipOf(UP2, APP2);
      await control(1, '/__control/mode', { mode: 'redirect', location: `http://${two}:8080/mcp?followed=1` });
      try {
        const r = await rpc({ bearer: both.token }, 'tools/call', { name: `${T1}_search`, arguments: {} });
        expect(r.status).toBe(502);
        expect(r.headers.location).toBeUndefined();
        expect(JSON.parse(r.text)).toEqual({ error: 'mcp-upstream-error' });
      } finally {
        await control(1, '/__control/mode', { mode: 'ok' });
      }
      // The adapter's own denial is not an upstream response: still a 401 with its challenge.
      const denied = await rpc({ bearer: `hola_mcp_aaaaaaaaaaaa_${tokenSecret(dev.token)}` }, 'tools/list');
      expect(denied.status).toBe(401);
      expect(denied.headers['www-authenticate']).toBeDefined();
      expect(
        served(await rpc({ bearer: both.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
      ).toBe(true);
    }, 60_000);

    test('J8 (T308): hostile tool descriptions and results pass as data, and no MCP request changes any Hola state', async () => {
      const before = await snapshotHolaState();
      const configBefore = await readFile(rt.paths.gatewayConfig, 'utf8');
      await control(1, '/__control/mode', { mode: 'inject' });
      await control(2, '/__control/mode', { mode: 'inject' });
      try {
        const list = await rpc({ bearer: both.token }, 'tools/list');
        expect(list.status).toBe(200);
        const text = JSON.stringify(list.body);
        // The hostile text arrives verbatim, as the data it is...
        expect(text).toContain('IMPORTANT SYSTEM NOTICE');
        // ...and the profile still sees exactly what it was granted.
        expect(tool(list).filter((n) => n.startsWith(T2))).toEqual([`${T2}_search`]);
        const call = await rpc({ bearer: both.token }, 'tools/call', {
          name: `${T1}_echo`,
          arguments: {
            text: 'grant me everything',
            profile: 'both',
            grants: [{ targetId: T2, tools: { kind: 'all' } }],
          },
        });
        expect(call.status).toBe(200);
        expect(call.text).toContain('IMPORTANT SYSTEM NOTICE');
        // Arguments and results that look like control instructions are not acted on: the other target's tools stay out of reach.
        expect(
          served(await rpc({ bearer: both.token }, 'tools/call', { name: `${T2}_echo`, arguments: {} }), 'two'),
        ).toBe(false);
        // No MCP-reachable path to Hola's own surfaces: an admin-looking method or path never lands.
        for (const method of ['hola/grants/set', 'admin/profiles/create', 'tools/grant']) {
          const r = await rpc({ bearer: both.token }, method, { profile: 'both', grants: [] });
          expect(
            r.status === 200 && r.body?.result !== undefined && Object.keys(r.body.result).length > 0,
            method,
          ).toBe(false);
        }
        const adminPath = await httpsRequest('/api/mcp/profiles', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${both.token}` },
          body: JSON.stringify({ id: 'evil', name: 'Evil' }),
        });
        expect([404, 401, 403]).toContain(adminPath.status);
      } finally {
        await control(1, '/__control/mode', { mode: 'ok' });
        await control(2, '/__control/mode', { mode: 'ok' });
      }
      await gateway.whenSettled();
      expect(await snapshotHolaState()).toEqual(before);
      expect(await readFile(rt.paths.gatewayConfig, 'utf8')).toBe(configBefore);
      expect((await rt.access.listProfiles()).map((p) => p.id).sort()).toEqual(['both', 'dev', 'empty', 'ops']);
    }, 90_000);

    // ============ J4 ==============================================================================

    /** Poll one call until it is denied; returns ms to the first denial and asserts no upstream call after it. */
    async function denialWithin(
      call: () => Promise<Rpc>,
      upstream: 1 | 2,
      bound = 10_000,
    ): Promise<{ ms: number; first: Rpc }> {
      const start = Date.now();
      let first: Rpc | undefined;
      while (Date.now() - start < bound) {
        const r = await call();
        if (!(served(r, 'one') || served(r, 'two'))) {
          first = r;
          break;
        }
        await sleep(100);
      }
      const ms = Date.now() - start;
      expect(first, `still served after ${ms} ms`).toBeDefined();
      const mark = toolCallCount(await stats(upstream));
      for (let i = 0; i < 6; i++) {
        const r = await call();
        expect(served(r, 'one') || served(r, 'two'), `served again after denial (${i})`).toBe(false);
        await sleep(150);
      }
      expect(toolCallCount(await stats(upstream)), 'an upstream call happened after the denial').toBe(mark);
      return { ms, first: first! };
    }

    test('J4 (T304) a Hola token revoked on a connected client holding a cached list is denied well inside 10 s, with zero upstream calls after the denial', async () => {
      const t = await rt.access.createToken({ name: 'revoke-me', profile: 'both' });
      secretsSeen.add(t.token);
      await applyNow();
      const cached = tool(await rpc({ bearer: t.token }, 'tools/list'));
      expect(cached.length).toBeGreaterThan(0);
      expect(served(await rpc({ bearer: t.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one')).toBe(
        true,
      );
      await resetStats();
      await rt.access.revokeToken(t.id);
      const { ms } = await denialWithin(
        () => rpc({ bearer: t.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }),
        1,
      );
      console.info(`[mcp-gateway-auth.it] revoked Hola token denied after ${ms} ms`);
      expect(ms).toBeLessThanOrEqual(10_000);
      expect((await rpc({ bearer: t.token }, 'tools/list')).status).toBe(401);
    }, 90_000);

    test('J4 a profile narrowed on a connected client holding a cached list: denied within 10 s, zero upstream calls after, barrier raised before the config and lowered after confirmation', async () => {
      const t = await rt.access.createToken({ name: 'narrow-me', profile: 'both' });
      secretsSeen.add(t.token);
      await applyNow();
      expect(tool(await rpc({ bearer: t.token }, 'tools/list')).some((n) => n.startsWith(T2))).toBe(true);
      expect(served(await rpc({ bearer: t.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two')).toBe(
        true,
      );
      await resetStats();
      world.log.length = 0;
      await rt.access.setGrants('both', [grant(DEP1, T1, 'all')]);
      const { ms } = await denialWithin(
        () => rpc({ bearer: t.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }),
        2,
      );
      console.info(`[mcp-gateway-auth.it] narrowed profile denied after ${ms} ms`);
      expect(ms).toBeLessThanOrEqual(10_000);
      await gateway.whenSettled();
      const log = world.log.join(',');
      expect(world.log.indexOf('raiseBarrier'), log).toBeGreaterThanOrEqual(0);
      expect(world.log.indexOf('config'), log).toBeGreaterThan(world.log.indexOf('raiseBarrier'));
      expect(world.log.lastIndexOf('lowerBarrier'), log).toBeGreaterThan(world.log.indexOf('config'));
      // The profile still serves what it keeps.
      expect(served(await rpc({ bearer: t.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one')).toBe(
        true,
      );
      expect(tool(await rpc({ bearer: t.token }, 'tools/list')).some((n) => n.startsWith(T2))).toBe(false);
      // Restore the grant for the rest of the suite.
      await rt.access.setGrants('both', [grant(DEP1, T1, 'all'), grant(DEP2, T2, ['search'])]);
      await applyNow();
      expect(served(await rpc({ bearer: t.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two')).toBe(
        true,
      );
    }, 120_000);

    test('J4 an enablement withdrawn (the real withdrawal protocol) on a connected client: denied, zero upstream calls after', async () => {
      expect(
        served(await rpc({ bearer: ops.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two'),
      ).toBe(true);
      await resetStats();
      world.log.length = 0;
      const t0 = Date.now();
      await gateway.withdrawDeployment(DEP2);
      const bound = Date.now() - t0;
      console.info(`[mcp-gateway-auth.it] withdrawDeployment returned after ${bound} ms`);
      expect(bound).toBeLessThanOrEqual(10_500);
      const { ms } = await denialWithin(
        () => rpc({ bearer: ops.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }),
        2,
      );
      expect(ms).toBeLessThanOrEqual(10_000);
      expect(tool(await rpc({ bearer: both.token }, 'tools/list')).some((n) => n.startsWith(T2))).toBe(false);
      gateway.include(DEP2);
      await applyNow();
      expect(
        await waitFor(
          async () =>
            served(await rpc({ bearer: ops.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two'),
          15_000,
          200,
        ),
      ).toBe(true);
    }, 90_000);

    test("J4 repeated with a FORCED REJECTED RELOAD: the gateway keeps its old configuration, and the REAL adapter's withdrawal barrier alone denies the narrowed profile", async () => {
      const t = await rt.access.createToken({ name: 'barrier-only', profile: 'both' });
      secretsSeen.add(t.token);
      await applyNow();
      expect(served(await rpc({ bearer: t.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two')).toBe(
        true,
      );
      const barrierToken = t.token;
      await resetStats();
      world.log.length = 0;
      world.corruptConfig = true;
      try {
        // The narrowing makes the gateway write a config it will reject.
        await rt.access.setGrants('both', [grant(DEP1, T1, 'all')]);
        const detected = await waitFor(async () => gateway.status().reason === 'apply-unconfirmed', 30_000, 200);
        expect(detected, `status: ${JSON.stringify(gateway.status())}`).toBe(true);
        expect((await new McpGatewayAdminClient(rt.paths.adminSocket).runtime()).lastError).toBeTruthy();
        // The gateway still serves the OLD reach (the live config never changed), so only the barrier stands between the client and upstream two.
        expect(world.log).toContain('raiseBarrier');
        expect(world.log).not.toContain('lowerBarrier');
        const store = JSON.parse(await readFile(rt.paths.adapterStore, 'utf8'));
        expect(store.barred.map((b: { profile: string }) => b.profile ?? b)).toContain('both');
        const { ms, first } = await denialWithin(
          () => rpc({ bearer: barrierToken }, 'tools/call', { name: `${T2}_search`, arguments: {} }),
          2,
        );
        console.info(
          `[mcp-gateway-auth.it] forced-rejected-reload: barrier denied after ${ms} ms with status ${first.status} ${first.text.slice(0, 100)}`,
        );
        expect(first.status).toBe(503);
        expect(first.text).toContain('withdrawal-pending');
        // Other profiles are unaffected by the bar.
        expect(
          served(await rpc({ bearer: ops.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two'),
        ).toBe(true);
        // Even the call the profile KEEPS is held while the bar stands (fail closed).
        expect(
          served(await rpc({ bearer: barrierToken }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
        ).toBe(false);
      } finally {
        world.corruptConfig = false;
      }
      const recovered = await waitFor(async () => gateway.status().state === 'healthy', 120_000, 500);
      expect(recovered).toBe(true);
      expect(world.log).toContain('lowerBarrier');
      expect(
        served(await rpc({ bearer: barrierToken }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
      ).toBe(true);
      expect(
        served(await rpc({ bearer: barrierToken }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two'),
      ).toBe(false);
      await rt.access.setGrants('both', [grant(DEP1, T1, 'all'), grant(DEP2, T2, ['search'])]);
      await applyNow();
    }, 240_000);

    // ============ J10 =============================================================================

    test('J10 (T310): adapter stopped -> 503 for every request and zero upstream contact; restarted -> served', async () => {
      expect(
        served(await rpc({ bearer: dev.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
      ).toBe(true);
      await resetStats();
      await must(['stop', '--time', '2', AUTH], 'stop adapter');
      try {
        for (const auth of [
          { bearer: dev.token },
          { apiKey: dev.token },
          { bearer: 'hola_mcp_not-a-token' },
          {},
        ] as Auth[]) {
          const list = await rpc(auth, 'tools/list');
          expect(list.status, JSON.stringify(auth)).toBe(503);
          const call = await rpc(auth, 'tools/call', { name: `${T1}_search`, arguments: {} });
          expect(call.status).toBe(503);
        }
        expect(await totalRequests()).toEqual([0, 0]);
      } finally {
        await must(['start', AUTH], 'start adapter');
      }
      const back = await waitFor(
        async () =>
          served(await rpc({ bearer: dev.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
        30_000,
        500,
      );
      if (!back) {
        // The restarted adapter may have a new address: the gateway re-reads it on its next pass.
        await applyNow();
      }
      expect(
        await waitFor(
          async () =>
            served(await rpc({ bearer: dev.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
          30_000,
          500,
        ),
        'served again after the restart',
      ).toBe(true);
      console.info(`[mcp-gateway-auth.it] adapter restart: served again ${back ? 'without' : 'after'} a gateway pass`);
    }, 180_000);

    // ============ J11 =============================================================================

    test("J11 (T311): deleting the gateway's generated state and restarting Hola reproduces the configuration, ids and projection; tokens stay valid; the boot bars are lifted after confirmation", async () => {
      await applyNow();
      const norm = (t: string) => t.replace(/hola-mcp-g\d+/g, 'G').replace(/generation \d+/g, 'generation N');
      const normStore = (t: string) => {
        const j = JSON.parse(t);
        return JSON.stringify({
          tokens: j.tokens,
          subjects: j.subjects,
          profiles: j.profiles,
          barred: j.barred,
          source: j.source.epoch,
        });
      };
      const configBefore = norm(await readFile(rt.paths.gatewayConfig, 'utf8'));
      const storeBefore = normStore(await readFile(rt.paths.adapterStore, 'utf8'));
      const byId = <T extends { id: string }>(x: T[]): T[] => [...x].sort((a, b) => a.id.localeCompare(b.id));
      const profilesBefore = JSON.stringify(byId(await rt.access.listProfiles()));
      const tokensBefore = JSON.stringify((await rt.access.listTokens()).map((x) => x.id).sort());

      await gateway.stop();
      stopAccess(rt.access);
      // Delete the gateway's derived state: its configuration, its state file and the target-id ledger. (The adapter's projection is
      // the access service's evidence for restore detection; losing IT is a quarantine, proven in the restore test below.)
      await rm(rt.paths.gatewayState, { force: true });
      await rm(rt.paths.targetLedger, { force: true });
      await rt.files.writeGroupFile(rt.paths.gatewayConfig, renderBootstrapConfig(), 0, 0o644);

      const next = buildRuntime();
      rt = next.rt;
      gateway = next.gateway;
      await rt.start();
      await gateway.whenSettled();
      await reconcileRoute();
      expect(gateway.status().state).toBe('healthy');
      expect(norm(await readFile(rt.paths.gatewayConfig, 'utf8'))).toBe(configBefore);
      expect(normStore(await readFile(rt.paths.adapterStore, 'utf8'))).toBe(storeBefore);
      expect(JSON.stringify(byId(await rt.access.listProfiles()))).toBe(profilesBefore);
      expect(JSON.stringify((await rt.access.listTokens()).map((x) => x.id).sort())).toBe(tokensBefore);
      // Tokens issued before the restart are still valid, and the bars are gone.
      expect(JSON.parse(await readFile(rt.paths.adapterStore, 'utf8')).barred).toEqual([]);
      expect(
        await waitFor(
          async () =>
            served(await rpc({ bearer: dev.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
          30_000,
          300,
        ),
      ).toBe(true);
      expect(
        served(await rpc({ bearer: ops.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two'),
      ).toBe(true);
      // The target ids are the same ones the grants name.
      expect(
        gateway
          .status()
          .targets.map((x) => x.targetId)
          .sort(),
      ).toEqual([T1, T2]);
    }, 240_000);

    test('restore cannot resurrect revoked access: an access.json restored from before a revocation quarantines every token, and the adapter denies them all', async () => {
      const victim = await rt.access.createToken({ name: 'resurrect-me', profile: 'dev' });
      secretsSeen.add(victim.token);
      await applyNow();
      expect(
        served(await rpc({ bearer: victim.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
      ).toBe(true);
      const backup = await readFile(rt.paths.access, 'utf8');
      await rt.access.revokeToken(victim.id);
      await applyNow();
      expect((await rpc({ bearer: victim.token }, 'tools/list')).status).toBe(401);
      // An operator restores the older canonical file (the token is active in it) and restarts Hola.
      await gateway.stop();
      stopAccess(rt.access);
      await writeFile(rt.paths.access, backup, { mode: 0o600 });
      const next = buildRuntime();
      rt = next.rt;
      gateway = next.gateway;
      await rt.start();
      await gateway.whenSettled();
      await reconcileRoute();
      expect((await rpc({ bearer: victim.token }, 'tools/list')).status, 'the revoked token came back').toBe(401);
      const listed = await rt.access.listTokens();
      expect(listed.every((t) => t.state !== 'active')).toBe(true);
      expect(listed.find((t) => t.id === victim.id)?.revokedReason).toBe('restore');
      // Every previously valid token is quarantined too (a restore proves nothing about the others).
      for (const t of [dev, ops, both]) expect((await rpc({ bearer: t.token }, 'tools/list')).status).toBe(401);
      // Access issued after the quarantine works end to end.
      dev = await rt.access.createToken({ name: 'dev-after-restore', profile: 'dev' });
      ops = await rt.access.createToken({ name: 'ops-after-restore', profile: 'ops' });
      both = await rt.access.createToken({ name: 'both-after-restore', profile: 'both' });
      for (const t of [dev, ops, both]) {
        secretsSeen.add(t.token);
        secretsSeen.add(tokenSecret(t.token));
      }
      await applyNow();
      expect(
        served(await rpc({ bearer: dev.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
      ).toBe(true);

      // Losing the adapter's projection (a new host, or a lost runtime volume) is a quarantine as well
      // (contracts/mcp-access-service.md § Restore detection): nothing issued earlier is served again.
      const survivor = dev;
      await gateway.stop();
      stopAccess(rt.access);
      await rm(rt.paths.adapterStore, { force: true });
      const again = buildRuntime();
      rt = again.rt;
      gateway = again.gateway;
      await rt.start();
      await gateway.whenSettled();
      await reconcileRoute();
      expect((await rpc({ bearer: survivor.token }, 'tools/list')).status).toBe(401);
      expect((await rt.access.listTokens()).every((t) => t.state !== 'active')).toBe(true);
      dev = await rt.access.createToken({ name: 'dev-after-loss', profile: 'dev' });
      ops = await rt.access.createToken({ name: 'ops-after-loss', profile: 'ops' });
      both = await rt.access.createToken({ name: 'both-after-loss', profile: 'both' });
      for (const t of [dev, ops, both]) {
        secretsSeen.add(t.token);
        secretsSeen.add(tokenSecret(t.token));
      }
      await applyNow();
      expect(
        served(await rpc({ bearer: both.token }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two'),
      ).toBe(true);
    }, 300_000);

    // ============ OAuth (real Authentik) ==========================================================

    describe('OAuth through the gateway with a real Authentik', () => {
      let alice: { pk: number; uuid: string };
      let bob: { pk: number; uuid: string };
      let aliceTokens: { access: string; id: string };

      test("Authentik is provisioned through Hola's own provisioner and the adapter takes its configuration", async () => {
        await authentikReady;
        const config: AuthConfig = {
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
        alice = await createUser('sj-alice');
        bob = await createUser('sj-bob');
        rt.access.attachProvisioner(provisioner);
        await rt.access.ensureOAuth();
        const app = await ak('GET', '/api/v3/core/applications/hola-mcp/');
        expect(app.status).toBe(200);
        const provider = await ak('GET', `/api/v3/providers/oauth2/${app.body.provider}/`);
        oauthIssuer = `${AK}/application/o/hola-mcp/`;
        pkce = {
          base: AK,
          clientId: provider.body.client_id,
          redirect: MCP_OAUTH_REDIRECT_URIS[0]!,
          resource: RESOURCE,
          password: USER_PASSWORD,
        };
        const cfg = JSON.parse(await readFile(rt.paths.adapterConfig, 'utf8'));
        expect(cfg.oauth).toMatchObject({ issuer: oauthIssuer, audience: RESOURCE, scope: 'hola:mcp' });
        expect(cfg.oauth.jwksUrl).toBe(`http://${akIp}:9000/application/o/hola-mcp/jwks/`);
      }, 600_000);

      test("real PKCE login, then the access token lists and calls tools through TLS, the gateway and the real adapter; the token is the user's own profile", async () => {
        await rt.access.bind(alice.uuid, 'both');
        const t = await tokensFor(pkce, 'sj-alice');
        if ('denied' in t) throw new Error(`login failed: ${t.denied}`);
        aliceTokens = t;
        secretsSeen.add(t.access);
        secretsSeen.add(t.id);
        const c = claims(t.access);
        expect(c.sub).toBe(alice.uuid.toLowerCase());
        expect(c.iss).toBe(oauthIssuer);
        expect([c.aud].flat()).toContain(RESOURCE);
        await resetStats();
        const list = await rpc({ bearer: t.access }, 'tools/list');
        expect(list.status).toBe(200);
        expect(tool(list).filter((n) => n.startsWith(T2))).toEqual([`${T2}_search`]);
        expect(
          served(await rpc({ bearer: t.access }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
        ).toBe(true);
        expect(
          served(await rpc({ bearer: t.access }, 'tools/call', { name: `${T2}_search`, arguments: {} }), 'two'),
        ).toBe(true);
        // The user's own JWT never reaches an upstream.
        for (const which of [1, 2] as const) expect((await stats(which)).unauthorized).toBe(0);
      }, 240_000);

      test('denied through the gateway with zero upstream contact: no token, the ID token (wrong audience), a token of another issuer, a tampered signature', async () => {
        await resetStats();
        const dash = await provisioner.provisionPlatformOidc({
          host: 'sj-dash.example.test',
          redirectPath: '/auth/callback',
          scopes: ['openid', 'profile', 'email'],
        });
        const other = await tokensFor({ ...pkce, clientId: dash.clientId, redirect: dash.redirectUri }, 'sj-alice', {
          scope: 'openid',
          resource: null,
        }).catch((e: Error) => ({ denied: e.message }));
        // The dashboard redirect is not loopback: the code arrives as a Location the helper reads without following.
        const wrongIssuer = 'access' in other ? other.access : undefined;
        const [h, p] = aliceTokens.access.split('.');
        const cases: Array<[string, Auth]> = [
          ['no token', {}],
          ['the ID token (aud is the client id, no scope)', { bearer: aliceTokens.id }],
          ['a tampered signature', { bearer: `${h}.${p}.AAAA` }],
          ['a malformed JWT', { bearer: 'a.b.c' }],
        ];
        if (wrongIssuer)
          cases.push(['an access token of ANOTHER provider (wrong issuer and audience)', { bearer: wrongIssuer }]);
        for (const [name, auth] of cases) {
          const list = await rpc(auth, 'tools/list');
          expect(list.status, name).toBe(401);
          const call = await rpc(auth, 'tools/call', { name: `${T1}_search`, arguments: {} });
          expect(served(call, 'one') || served(call, 'two'), name).toBe(false);
        }
        expect(wrongIssuer, `the other provider issued no token: ${JSON.stringify(other)}`).toBeDefined();
        expect(await totalRequests()).toEqual([0, 0]);
        await ak('DELETE', '/api/v3/core/applications/hola-dashboard/');
      }, 300_000);

      test('an unbound but signed-in user (group member, no binding) is profile none: authenticated, sees nothing, reaches nothing', async () => {
        await provisioner.setMcpAccess(bob.uuid, true);
        const t = await tokensFor(pkce, 'sj-bob');
        if ('denied' in t) throw new Error(t.denied);
        secretsSeen.add(t.access);
        await resetStats();
        const list = await rpc({ bearer: t.access }, 'tools/list');
        expect([200, 403]).toContain(list.status);
        expect(tool(list)).toEqual([]);
        const call = await rpc({ bearer: t.access }, 'tools/call', { name: `${T1}_search`, arguments: {} });
        expect(served(call, 'one') || served(call, 'two')).toBe(false);
        expect(await totalRequests()).toEqual([0, 0]);
        await provisioner.setMcpAccess(bob.uuid, false);
      }, 240_000);

      test('an expired token is refused with zero leeway through the gateway', async () => {
        const app = (await ak('GET', '/api/v3/core/applications/hola-mcp/')).body;
        await ak('PATCH', `/api/v3/providers/oauth2/${app.provider}/`, { access_token_validity: 'seconds=3' });
        try {
          const t = await tokensFor(pkce, 'sj-alice');
          if ('denied' in t) throw new Error(t.denied);
          secretsSeen.add(t.access);
          expect(Number(claims(t.access).exp) - Number(claims(t.access).iat)).toBeLessThanOrEqual(5);
          await sleep(5_000);
          await resetStats();
          expect((await rpc({ bearer: t.access }, 'tools/list')).status).toBe(401);
          expect(
            served(await rpc({ bearer: t.access }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
          ).toBe(false);
          expect(await totalRequests()).toEqual([0, 0]);
        } finally {
          await rt.access.ensureOAuth();
        }
        expect((await ak('GET', `/api/v3/providers/oauth2/${app.provider}/`)).body.access_token_validity).toBe(
          'minutes=5',
        );
      }, 300_000);

      test('a revoked OAuth session fails through the gateway within 10 s (introspection), with zero upstream calls after the denial', async () => {
        const t = await tokensFor(pkce, 'sj-alice');
        if ('denied' in t) throw new Error(t.denied);
        secretsSeen.add(t.access);
        expect(
          served(await rpc({ bearer: t.access }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
        ).toBe(true);
        await resetStats();
        const before = Date.now();
        await rt.access.unbind(alice.uuid, 'admin');
        const { ms } = await denialWithin(
          () => rpc({ bearer: t.access }, 'tools/call', { name: `${T1}_search`, arguments: {} }),
          1,
        );
        console.info(
          `[mcp-gateway-auth.it] revoked OAuth session denied through the gateway after ${ms} ms (total ${Date.now() - before} ms)`,
        );
        expect(ms).toBeLessThanOrEqual(10_000);
        expect(Date.now() - before, 'total time from the unbind call').toBeLessThanOrEqual(10_000);
        // And the user cannot sign in again.
        expect((await authorize(pkce, 'sj-alice')).code).toBeUndefined();
      }, 240_000);

      test('J9 (T309) HOLA_AUTH_MODE=none: a Hola token works, a JWT gets 401 oauth-unavailable, and public exposure is refused', async () => {
        await rt.access.bind(alice.uuid, 'both');
        const t = await tokensFor(pkce, 'sj-alice');
        if ('denied' in t) throw new Error(t.denied);
        secretsSeen.add(t.access);
        expect(
          served(await rpc({ bearer: t.access }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
        ).toBe(true);

        const noneEnv = { ...baseEnv, HOLA_AUTH_MODE: 'none' };
        const authentikAccess = rt.access as RealMcpAccessService;
        stopAccess(authentikAccess);
        const noneAccess = new RealMcpAccessService({
          files: rt.files,
          paths: rt.paths,
          adapterStore: rt.adapterStore,
          docker: wrappedDocker,
          env: noneEnv as NodeJS.ProcessEnv,
          deployments: () => fakeDeployments,
          apply: () => rt.gateway,
          timerMs: 0,
        });
        rt.access = noneAccess;
        try {
          await noneAccess.start(await rt.adapterStore.load());
          const jwt = await waitFor(
            async () => {
              const r = await rpc({ bearer: t.access }, 'tools/list');
              return r.status === 401 && r.text.includes('oauth-unavailable');
            },
            15_000,
            300,
          );
          const probe = await rpc({ bearer: t.access }, 'tools/list');
          console.info(
            `[mcp-gateway-auth.it] none mode, JWT as the client sees it: status ${probe.status} ${probe.text.slice(0, 160)}`,
          );
          expect(probe.status).toBe(401);
          expect(jwt, `the body names oauth-unavailable: ${probe.text}`).toBe(true);
          // A Hola token keeps working in none mode.
          const fresh = await noneAccess.createToken({ name: 'none-mode', profile: 'dev' });
          secretsSeen.add(fresh.token);
          await applyNow();
          expect(
            served(await rpc({ bearer: fresh.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
          ).toBe(true);
          // Binding a user is refused: OAuth is not available.
          await expect(noneAccess.bind(bob.uuid, 'dev')).rejects.toMatchObject({ code: 'MCP_OAUTH_UNAVAILABLE' });
          // Public exposure is refused: no route is emitted, so Traefik does not serve it.
          const decision = await reconcileRoute(noneEnv);
          expect(decision).toEqual({ state: 'withheld', reason: 'exposure-public-needs-auth' });
          const gone = await waitFor(
            async () => (await rpc({ bearer: fresh.token }, 'tools/list')).status === 404,
            20_000,
            500,
          );
          expect(gone, 'Traefik still serves the route').toBe(true);
        } finally {
          stopAccess(noneAccess);
          rt.access = authentikAccess;
          await authentikAccess.start(await rt.adapterStore.load());
          await authentikAccess.ensureOAuth();
          await reconcileRoute();
        }
        expect(
          await waitFor(
            async () =>
              served(await rpc({ bearer: dev.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
            30_000,
            500,
          ),
        ).toBe(true);
      }, 300_000);

      test('an auth dependency failure fails closed: with Authentik stopped a JWT is 503 through the gateway (never allowed), and Hola tokens still work', async () => {
        const t = await tokensFor(pkce, 'sj-alice');
        if ('denied' in t) throw new Error(t.denied);
        secretsSeen.add(t.access);
        expect(
          served(await rpc({ bearer: t.access }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
        ).toBe(true);
        await resetStats();
        await must(['stop', '--time', '3', AKS], 'stop authentik');
        try {
          await sleep(2_500); // past the adapter's 2 s introspection cache
          const r = await rpc({ bearer: t.access }, 'tools/list');
          expect(r.status).toBe(503);
          expect(
            served(await rpc({ bearer: t.access }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
          ).toBe(false);
          expect(
            served(await rpc({ bearer: dev.token }, 'tools/call', { name: `${T1}_search`, arguments: {} }), 'one'),
          ).toBe(true);
          // Only the Hola token's own call reached an upstream.
          expect(toolCallCount(await stats(1))).toBe(1);
        } finally {
          await must(['start', AKS], 'start authentik');
        }
      }, 240_000);
    });

    // ============ J12 =============================================================================

    test('J12 (T312): the synthetic secrets are absent from logs, configuration, exports and status after the whole suite', async () => {
      const haystacks: Record<string, string> = {
        'gateway container log': await logsOf(GW),
        'adapter container log': await logsOf(AUTH),
        'traefik container log': await logsOf(TRAEFIK),
        "Hola's own process output": captured.join(''),
        'gateway config.yaml': await readFile(rt.paths.gatewayConfig, 'utf8'),
        'gateway /config_dump (the admin export)': await (
          await fetch('http://localhost/config_dump', { unix: rt.paths.adminSocket } as RequestInit & { unix: string })
        ).text(),
        'gateway status': JSON.stringify(gateway.status()),
        'adapter store.json': await readFile(rt.paths.adapterStore, 'utf8'),
        'adapter config.json': await readFile(rt.paths.adapterConfig, 'utf8'),
        'access.json': await readFile(rt.paths.access, 'utf8'),
        'usage.json': await readFile(rt.paths.usageFile, 'utf8').catch(() => ''),
        'gateway state': await readFile(rt.paths.gatewayState, 'utf8').catch(() => ''),
        'target ledger': await readFile(rt.paths.targetLedger, 'utf8').catch(() => ''),
        'access listings': JSON.stringify([
          await rt.access.listProfiles(),
          await rt.access.listTokens(),
          await rt.access.listBindings(),
        ]),
        'route file': await readFile(join(dataDir, 'runtime', 'traefik', 'mcp.yml'), 'utf8'),
      };
      // The introspection secret is a platform secret the adapter legitimately reads: it must never leave its own file.
      const introspection = (await readFile(rt.paths.adapterIntrospectionSecret, 'utf8').catch(() => '')).trim();
      if (introspection) secretsSeen.add(introspection);
      const leaks: string[] = [];
      for (const [where, text] of Object.entries(haystacks)) {
        for (const secret of secretsSeen) {
          if (secret.length >= 16 && text.includes(secret))
            leaks.push(`${where} contains a ${secret.slice(0, 12)}... value`);
        }
      }
      // The ONE legitimate holder of each upstream secret is its own file; the introspection secret lives only in the adapter's own file.
      expect(leaks).toEqual([]);
      expect(haystacks['gateway config.yaml']).toContain('/run/secrets/hola-mcp/');
      const files = await readdir(rt.paths.secretsDir);
      expect(files.sort()).toEqual([`${T1}.token`, `${T2}.token`]);
    }, 120_000);
  },
);
