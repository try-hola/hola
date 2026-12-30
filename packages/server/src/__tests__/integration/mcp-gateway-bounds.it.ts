/**
 * Spec 002, slice 07: protocol versions, duplicate side effects and bounds through the real ingress
 * and the real pinned gateway (rows R10 and R20).
 *
 * What is real: the pinned agentgateway image driven by Hola's own `RealMcpGatewayService` and
 * renderer, Traefik reading the route file Hola's routing service emitted from `mcpRouteDecision`
 * (with its in-flight cap), and the deterministic fixture upstream, which counts every `tools/call`.
 * A STAND-IN, clearly: the ext_authz responder (`fixtures/mcp/extauthz/server.mjs`) is a test-only
 * stub mapping `x-api-key: key-<profile>` to a profile, not the auth adapter (the adapter's own cost
 * is measured in `mcp-adapter.it.ts`).
 *
 * The concurrency figures are MEASUREMENTS written to the output as `[qualification]` lines; the
 * assertions on them are only that nothing crashes, every call ends and the cap holds.
 *
 * Gated on a reachable Docker daemon; needs root. Every resource carries the run prefix.
 * Run with `bun run test:integration:root`.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFile } from 'node:child_process';
import { chmod, chown, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import type { McpTargetStatus } from '@hola/shared';

import type { DeploymentService } from '../../services/core/deployment';
import { RealDockerService } from '../../services/core/docker';
import { McpGatewayAdminClient } from '../../services/core/mcp/admin-client';
import type { McpDesiredTargets } from '../../services/core/mcp/desired';
import { RealMcpGatewayService } from '../../services/core/mcp/gateway';
import { readGatewayUrl } from '../../services/core/mcp/platform-address';
import { renderBootstrapConfig } from '../../services/core/mcp/render';
import { createMcpRuntime } from '../../services/core/mcp/runtime';
import type { McpAccessControl, McpRenderProfile, McpRuntime } from '../../services/core/mcp/types';
import { DEFAULT_AGENTGATEWAY_IMAGE } from '../../services/core/platform-images';
import { mcpRouteDecision, RealRoutingService } from '../../services/core/routing';
import { RealStorageService } from '../../services/core/storage';
import { anonymousVolumesOf, expectVolumesRemoved } from '../helpers/anonymous-volumes';
import { isRoot, requireRoot } from '../helpers/require-root';
const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '..', 'fixtures', 'mcp');

async function docker(args: string[], timeout = 120_000): Promise<{ stdout: string; stderr: string; ok: boolean }> {
  try {
    const { stdout, stderr } = await execFileAsync('docker', args, { timeout, maxBuffer: 8 * 1024 * 1024 });
    return { stdout, stderr, ok: true };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    return { stdout: e.stdout ?? '', stderr: e.stderr ?? '', ok: false };
  }
}

async function must(args: string[], what: string): Promise<string> {
  const r = await docker(args);
  if (!r.ok) throw new Error(`${what}: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

const dockerOk = await (async () => {
  const r = await docker(['version', '--format', '{{.Server.Version}}'], 20_000);
  return r.ok && r.stdout.trim().length > 0;
})();
if (!dockerOk) console.warn('[spec 002] Docker unavailable: the MCP bounds suite is NOT RUN');

const RUN = `s07${Date.now().toString(36)}`;
const GATEWAY_IMAGE = DEFAULT_AGENTGATEWAY_IMAGE;
const NODE = 'mirror.gcr.io/library/node:22-alpine';
const TRAEFIK_IMAGE = 'traefik:v3.5.6';

const HOLA = `${RUN}-hola`;
const APP = `${RUN}-app`;
const GW = `${RUN}-gw`;
const AUTH = `${RUN}-mcp-auth`;
const TRAEFIK = `${RUN}-traefik`;
const UP = `${RUN}-up`;
const VOL = { gateway: `${RUN}-vgw`, secrets: `${RUN}-vsec`, sockets: `${RUN}-vsock` };
const T1 = 'aaaaaaaaaa';
const DEP = `${RUN}-dep`;
const DOMAIN = 'mcp.s07.test';
const ENV = { HOLA_MCP_DOMAIN: DOMAIN, HOLA_AUTH_MODE: 'authentik', HOLA_MCP_EXPOSURE: 'public' } as NodeJS.ProcessEnv;
const PROTOCOL_VERSIONS = ['2025-03-26', '2025-06-18', '2025-11-25', '2026-07-28'] as const;

let dataDir = '';
let rt: McpRuntime;
let gateway: RealMcpGatewayService;
let routing: RealRoutingService;
let realDocker: RealDockerService;
let tlsPort = 0;
let gatewayUrl = '';
let rpcId = 1;
let profiles: McpRenderProfile[] = [{ id: 'alpha', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];

async function ipOf(container: string, network: string): Promise<string> {
  return (
    await docker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, container], 20_000)
  ).stdout.trim();
}

const fakeDeployments = {
  async mcpDesiredTargets(): Promise<McpDesiredTargets> {
    const ip = await ipOf(UP, APP);
    const status = { targetId: T1, deploymentId: DEP, endpointId: 'notes' };
    return {
      targets: [{ targetId: T1, ip, port: 8080, path: '/mcp', auth: 'none', deploymentId: DEP, endpointId: 'notes' }],
      statuses: [{ ...status, state: 'active' } as McpTargetStatus],
      deploymentIds: [DEP],
    };
  },
  networkIsolationMode: () => 'enforce',
} as unknown as DeploymentService;

const stubAccess = {
  async renderProfiles() {
    return profiles;
  },
  status: () => ({ state: 'healthy' }),
  start: async () => undefined,
  protectedResourceMetadata: () => prm,
} as unknown as McpAccessControl;

/** Set by the metadata test only: an https issuer as the access service would report it. No issuer runs here. */
let prm: ReturnType<McpAccessControl['protectedResourceMetadata']>;

interface Wire {
  status: number;
  text: string;
  headers: Record<string, unknown>;
  ms: number;
}

interface SendOptions {
  key?: string;
  version?: string;
  signal?: AbortSignal;
  /** `ingress` (Traefik, the real route) or `gateway` (the gateway's own address: no in-flight cap). */
  via?: 'ingress' | 'gateway';
}

/** One JSON-RPC request. A transport failure or an abort is `status: 0`, never a throw. */
function send(rpc: object, opts: SendOptions = {}): Promise<Wire> {
  const body = JSON.stringify(rpc);
  const started = Date.now();
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': opts.version ?? '2025-06-18',
    'x-api-key': opts.key ?? 'key-alpha',
  };
  return new Promise((resolve) => {
    const done = (status: number, text: string, resHeaders: Record<string, unknown> = {}) =>
      resolve({ status, text, headers: resHeaders, ms: Date.now() - started });
    const via = opts.via ?? 'ingress';
    const base =
      via === 'ingress'
        ? {
            host: '127.0.0.1',
            port: tlsPort,
            servername: DOMAIN,
            rejectUnauthorized: false,
            headers: { ...headers, host: DOMAIN },
          }
        : { host: new URL(gatewayUrl).hostname, port: 3000, headers };
    const lib = via === 'ingress' ? https : http;
    const req = lib.request({ ...base, path: '/mcp', method: 'POST', timeout: 180_000, signal: opts.signal }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => done(res.statusCode ?? 0, Buffer.concat(chunks).toString('utf8'), res.headers));
      res.on('error', (e) => done(0, `response-error: ${e.message}`));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => done(0, `transport-error: ${e.message}`));
    req.end(body);
  });
}

const rpc = (method: string, params?: object, id: number = rpcId++) => ({
  jsonrpc: '2.0',
  id,
  method,
  ...(params ? { params } : {}),
});
const call = (tool = 'search', opts: SendOptions = {}, id?: number) =>
  send(rpc('tools/call', { name: `${T1}_${tool}`, arguments: {} }, id), opts);

/** The JSON-RPC members these rows read. */
interface Answer {
  jsonrpc?: string;
  id?: number;
  result?: {
    protocolVersion?: string;
    tools?: unknown[];
    isError?: boolean;
    content?: { type: string; text: string }[];
  };
  error?: { code?: number; message?: string; data?: unknown };
}

const parsed = (w: Wire): Answer | undefined => {
  const sse = /^data: (.*)$/m.exec(w.text);
  try {
    return JSON.parse(sse ? sse[1]! : w.text) as Answer;
  } catch {
    return undefined;
  }
};

interface Stats {
  requests: number;
  toolCalls: Record<string, number>;
  openCalls: number;
  peakOpenCalls: number;
  abortedCalls: number;
  /** The size of the fixture's last `exact` or `sse` answer: the whole body, and the padding inside it. */
  lastAnswer: { mode: string; method: string; bytes: number; padLength: number } | null;
}

/**
 * The pinned gateway's bound on an upstream's JSON answer (#816): `DEFAULT_BUFFER_LIMIT` (agentgateway v1.8.1
 * `crates/http/src/lib.rs:56`), applied when the MCP client reads a JSON body
 * (`crates/agentgateway/src/mcp/upstream/streamablehttp.rs:140-151`). Hola renders no `maxBufferSize`.
 */
const UPSTREAM_JSON_BOUND = 2_097_152;

async function upstreamControl<T>(path: string, body?: unknown): Promise<T> {
  const ip = await ipOf(UP, APP);
  const res = await fetch(
    `http://${ip}:8080${path}`,
    body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) },
  );
  return (await res.json()) as T;
}
const stats = () => upstreamControl<Stats>('/__control/stats');
const resetStats = () => upstreamControl('/__control/reset', {});
const upstreamMode = (mode: string, extra: object = {}) => upstreamControl('/__control/mode', { mode, ...extra });
const invocations = async () => Object.values((await stats()).toolCalls).reduce((a, b) => a + b, 0);

async function waitFor(check: () => Promise<boolean>, bound: number, step = 100): Promise<boolean> {
  const end = Date.now() + bound;
  while (Date.now() < end) {
    if (await check().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return false;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `123.4MiB / 512MiB` → the used part, from the daemon. */
async function memoryOf(container: string): Promise<string> {
  return (await docker(['stats', '--no-stream', '--format', '{{.MemUsage}}', container], 30_000)).stdout
    .split('/')[0]!
    .trim();
}

const measure = (label: string, data: object) => console.log(`[qualification] ${label} ${JSON.stringify(data)}`);

async function buildGateway(limits: { rateLimitPerMinute: number; responseIdleTimeoutSeconds: number }): Promise<void> {
  await gateway?.stop();
  gateway = new RealMcpGatewayService(rt, new McpGatewayAdminClient(rt.paths.adminSocket), {
    image: GATEWAY_IMAGE,
    volumes: { gateway: VOL.gateway, secrets: VOL.secrets },
    container: GW,
    network: HOLA,
    adapter: { container: AUTH, service: 'mcp-auth' },
    prm: () => rt.access.protectedResourceMetadata(),
    limits: { ...limits, maxInFlightRequests: 64 },
  });
  rt.gateway = gateway;
  if (!(await docker(['inspect', '-f', '{{.State.Running}}', GW], 20_000)).stdout.includes('true'))
    await must(['start', GW], 'restart the gateway');
  await gateway.beginBoot();
  await gateway.start();
  await gateway.whenSettled();
  if (gateway.status().state !== 'healthy')
    throw new Error(`the gateway did not apply: ${JSON.stringify(gateway.status())}`);
}

async function applyNow(): Promise<void> {
  gateway.requestApply('periodic');
  await gateway.whenSettled();
}

/**
 * The duplicate-call check itself: whatever carries the request, one `tools/call` reaches the upstream
 * at most once, including after the client has given up or the gateway has refused it.
 */
async function invocationsAfter(exchange: () => Promise<unknown>, settleMs: number): Promise<number> {
  await resetStats();
  await exchange();
  await sleep(settleMs);
  return invocations();
}

/** A deliberately retrying intermediary (what a gateway must NOT be): resends when no answer arrives in time. */
async function retryingExchange(afterMs: number): Promise<Wire> {
  const id = rpcId++;
  const first = call('search', {}, id);
  const raced = await Promise.race([first, sleep(afterMs).then(() => undefined)]);
  if (raced) return raced;
  return Promise.race([first, call('search', {}, id)]);
}

requireRoot('mcp-gateway-bounds.it.ts');

describe.skipIf(!dockerOk || !isRoot)('MCP protocol versions, duplicate side effects and bounds (R10, R20)', () => {
  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), `${RUN}-`));
    realDocker = new RealDockerService();
    rt = createMcpRuntime({ dataDir, docker: realDocker, env: {} });
    rt.access = stubAccess;
    rt.credentials = { prepare: async () => ({ ok: true }), retain: async () => undefined };
    rt.bindDeployments(fakeDeployments);

    for (const n of [HOLA, APP]) await must(['network', 'create', '--label', `${RUN}=1`, n], `network ${n}`);
    const p = rt.paths;
    await rt.files.ensureGroupDir(p.gatewayDir, 0, 0o755);
    await rt.files.ensureGroupDir(p.secretsDir, 64990);
    await mkdir(p.socketsDir, { recursive: true });
    await chown(p.socketsDir, 65532, 65532);
    await chmod(p.socketsDir, 0o755);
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

    // The app's MCP endpoint, on the app's own network only.
    await must(
      [
        'run',
        '-d',
        '--name',
        UP,
        '--network',
        APP,
        '--label',
        `${RUN}=1`,
        '-e',
        'NAME=one',
        '-v',
        `${join(FIXTURES, 'upstream')}:/app:ro`,
        NODE,
        'node',
        '/app/server.mjs',
      ],
      'upstream',
    );
    // The stub ext_authz responder, on hola, labelled as the stack's `mcp-auth` service.
    await must(
      [
        'run',
        '-d',
        '--name',
        AUTH,
        '--network',
        HOLA,
        '--label',
        `${RUN}=1`,
        '--label',
        'com.docker.compose.project=hola',
        '--label',
        'com.docker.compose.service=mcp-auth',
        '-v',
        `${join(FIXTURES, 'extauthz')}:/app:ro`,
        NODE,
        'node',
        '/app/server.mjs',
      ],
      'stub ext_authz',
    );
    // The gateway, on hola with the stack service's hardening and Compose labels, then attached to the app network (row `mcp`).
    await must(
      [
        'run',
        '-d',
        '--name',
        GW,
        '--network',
        HOLA,
        '--label',
        `${RUN}=1`,
        '--label',
        'com.docker.compose.project=hola',
        '--label',
        'com.docker.compose.service=mcp-gateway',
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
    await must(['network', 'connect', APP, GW], 'attach the gateway to the app network');

    // Traefik, file provider only, a throwaway certificate, on hola, then attached to the app network (row `routing`).
    const tlsDir = join(dataDir, 'tls');
    await mkdir(tlsDir, { recursive: true });
    await execFileAsync('openssl', [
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
        HOLA,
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
        // Read by the test only (from the host, over the bridge), to know when a route change is live.
        '--api.insecure=true',
        '--log.level=INFO',
      ],
      'traefik',
    );
    await must(['network', 'connect', APP, TRAEFIK], 'attach Traefik to the app network');
    tlsPort = Number((await must(['port', TRAEFIK, '443/tcp'], 'traefik port')).split('\n')[0]!.split(':').pop());

    const storage = new RealStorageService({ holaDir: dataDir });
    await storage.initialize();
    routing = new RealRoutingService(storage, { baseDomain: 's779.test' });

    await buildGateway({ rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120 });
    const address = await readGatewayUrl(realDocker, GW, HOLA);
    if (!address.ok) throw new Error('no gateway address');
    gatewayUrl = address.url;
    const decision = mcpRouteDecision(ENV, {
      providerEnabled: true,
      gatewayContainer: true,
      adapterContainer: true,
      gatewayUrl,
    });
    if (decision.state !== 'emitted') throw new Error(`the MCP route was withheld: ${decision.reason}`);
    await routing.emitMcpRoute(decision.route);
    if (!(await waitFor(async () => (await send(rpc('tools/list'))).status === 200, 30_000, 500)))
      throw new Error('Traefik never served the MCP route');
  }, 300_000);

  afterAll(async () => {
    await gateway?.stop().catch(() => undefined);
    const own = await docker(['ps', '-aq', '--filter', `label=${RUN}=1`]);
    const ids = own.stdout.split('\n').filter(Boolean);
    const volumes = await anonymousVolumesOf(ids);
    if (ids.length) await docker(['rm', '-f', '-v', ...ids], 120_000);
    for (const n of [APP, HOLA]) await docker(['network', 'rm', n]);
    for (const v of Object.values(VOL)) await docker(['volume', 'rm', '-f', v]);
    await expectVolumesRemoved(volumes);
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  }, 180_000);

  test('R10: initialize and tools/list at each protocol version answer as recorded, and no answer leaks a tool to an unauthorized profile', async () => {
    for (const version of PROTOCOL_VERSIONS) {
      const init = await send(
        rpc('initialize', {
          protocolVersion: version,
          capabilities: {},
          clientInfo: { name: 'qualification', version: '1' },
        }),
        { version },
      );
      const list = await send(rpc('tools/list'), { version });
      const body = parsed(list);
      measure('protocol', {
        sent: version,
        initialize: {
          status: init.status,
          negotiated: parsed(init)?.result?.protocolVersion ?? null,
          error: parsed(init)?.error?.message ?? null,
        },
        toolsList: {
          status: list.status,
          tools: body?.result?.tools?.length ?? null,
          error: body?.error?.message ?? null,
          sse: /^data: /m.test(list.text),
        },
      });
      // Only the documented behavior (FR-047): a definite answer, never a server crash.
      expect(init.status).toBeGreaterThanOrEqual(200);
      expect(init.status).toBeLessThan(500);
      expect(list.status).toBeLessThan(500);

      for (const method of ['initialize', 'tools/list']) {
        const refused = await send(
          rpc(
            method,
            method === 'initialize'
              ? { protocolVersion: version, capabilities: {}, clientInfo: { name: 'q', version: '1' } }
              : undefined,
          ),
          { version, key: 'key-nogrant' },
        );
        expect(refused.text).not.toContain(T1);
        expect(refused.text).not.toContain('admin_secret');
      }
    }
    // The connected version every released client uses is served with tools.
    const current = await send(rpc('tools/list'));
    expect(current.text).toContain(`${T1}_search`);
  }, 120_000);

  test('R5 (partial): the protected-resource metadata is served over TLS without a credential, naming the public resource and the https issuer it was given', async () => {
    // The issuer is a configured string here: a real Authentik behind trusted TLS is the bench case `mcp-prm-https`.
    prm = {
      resource: `https://${DOMAIN}/mcp`,
      authorizationServers: ['https://auth.s07.test/application/o/hola-mcp/'],
      scopesSupported: ['hola:mcp'],
    };
    try {
      await applyNow();
      const document = () =>
        new Promise<{ status: number; body: string }>((resolve) => {
          https
            .get(
              {
                host: '127.0.0.1',
                port: tlsPort,
                servername: DOMAIN,
                rejectUnauthorized: false,
                path: '/.well-known/oauth-protected-resource/mcp',
                headers: { host: DOMAIN },
              },
              (res) => {
                let body = '';
                res.on('data', (c) => (body += c));
                res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
              },
            )
            .on('error', (e) => resolve({ status: 0, body: e.message }));
        });
      expect(await waitFor(async () => (await document()).status === 200, 15_000, 500)).toBe(true);
      expect(JSON.parse((await document()).body)).toMatchObject({
        resource: `https://${DOMAIN}/mcp`,
        authorization_servers: ['https://auth.s07.test/application/o/hola-mcp/'],
        scopes_supported: ['hola:mcp'],
      });
    } finally {
      prm = undefined;
      await applyNow();
    }
  }, 90_000);

  test('R20: concurrent slow calls from one credential, through the ingress cap and at the gateway without it (measurement)', async () => {
    await upstreamMode('slow', { delayMs: 4000 });
    try {
      for (const via of ['ingress', 'gateway'] as const) {
        for (const n of [10, 50, 200]) {
          await resetStats();
          const running = Array.from({ length: n }, () => call('search', { via }));
          await sleep(2000);
          const [memory, mid] = await Promise.all([memoryOf(GW), stats()]);
          const answers = await Promise.all(running);
          const count = (s: number) => answers.filter((a) => a.status === s).length;
          const slowest = Math.max(...answers.map((a) => a.ms));
          measure('concurrency', {
            via,
            n,
            accepted: count(200),
            refused429: count(429),
            other: n - count(200) - count(429),
            peakOpenAtUpstream: (await stats()).peakOpenCalls,
            openMidway: mid.openCalls,
            gatewayMemory: memory,
            slowestMs: slowest,
          });
          // Every call ends, well inside the idle timeout; nothing crashed.
          expect(slowest).toBeLessThan(120_000);
          expect(count(200) + count(429)).toBe(n);
          expect((await stats()).peakOpenCalls).toBeLessThanOrEqual(via === 'ingress' ? 64 : n);
          if (via === 'ingress') expect(count(200)).toBe(Math.min(n, 64));
        }
      }
    } finally {
      await upstreamMode('ok');
    }
    expect((await call()).status).toBe(200);
  }, 240_000);

  test('R20: a client that cancels a call: the gateway closes the upstream request and nothing is delivered later', async () => {
    await upstreamMode('slow', { delayMs: 8000 });
    try {
      await resetStats();
      const abort = new AbortController();
      const pending = call('search', { signal: abort.signal });
      expect(await waitFor(async () => (await stats()).openCalls === 1, 5_000)).toBe(true);
      abort.abort();
      expect((await pending).status).toBe(0);
      const closed = await waitFor(async () => (await stats()).abortedCalls === 1, 6_000);
      measure('cancel', { upstreamClosed: closed });
      expect(closed).toBe(true);
      expect(await invocations()).toBe(1);
    } finally {
      await upstreamMode('ok');
    }
  }, 60_000);

  test('R20: an upstream message that is not valid JSON is answered as an error, and the next call is served', async () => {
    await upstreamMode('garbage');
    let answer: Wire;
    try {
      answer = await call();
    } finally {
      await upstreamMode('ok');
    }
    measure('invalid-upstream', { status: answer.status, error: parsed(answer)?.error?.message ?? null });
    expect(answer.status).not.toBe(0);
    expect(parsed(answer)?.result).toBeUndefined();
    expect((await call()).status).toBe(200);
  }, 60_000);

  test('R20 (#816): an upstream JSON answer of exactly 2,097,152 bytes is delivered whole; one byte more answers HTTP 500 with JSON-RPC -32603 "failed to send message", and the gateway keeps serving', async () => {
    try {
      await upstreamMode('exact', { bytes: UPSTREAM_JSON_BOUND });
      const at = await call();
      const atSent = (await stats()).lastAnswer;
      expect(atSent).toMatchObject({ mode: 'exact', method: 'tools/call', bytes: UPSTREAM_JSON_BOUND });
      expect(at.status).toBe(200);
      const delivered = parsed(at)?.result;
      expect(delivered?.isError).toBeUndefined();
      expect(delivered?.content?.[0]?.text).toBe('x'.repeat(atSent!.padLength));

      await resetStats();
      await upstreamMode('exact', { bytes: UPSTREAM_JSON_BOUND + 1 });
      const id = rpcId++;
      const over = await call('search', {}, id);
      const overSent = (await stats()).lastAnswer;
      measure('oversized-upstream', {
        atBound: { bytes: atSent?.bytes, status: at.status, received: at.text.length },
        overBound: { bytes: overSent?.bytes, status: over.status, received: over.text.length, body: over.text },
        gatewayMemory: await memoryOf(GW),
      });
      // The upstream answered once, with one byte over the bound, and nothing of it reached the client.
      expect(overSent).toMatchObject({ mode: 'exact', method: 'tools/call', bytes: UPSTREAM_JSON_BOUND + 1 });
      expect(await invocations()).toBe(1);
      expect(over.status).toBe(500);
      expect(String(over.headers['content-type'])).toBe('application/json');
      expect(JSON.parse(over.text)).toEqual({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: 'failed to send message' },
      });
    } finally {
      await upstreamMode('ok');
    }
    expect((await call()).status).toBe(200);
  }, 120_000);

  test('R20 (#816): a streamed (SSE) upstream answer well over 2 MiB is not bounded and is delivered whole', async () => {
    const bytes = 4 * UPSTREAM_JSON_BOUND;
    try {
      await upstreamMode('sse', { bytes });
      const answer = await call();
      expect((await stats()).lastAnswer).toMatchObject({ mode: 'sse', method: 'tools/call', padLength: bytes });
      measure('streamed-upstream', { bytes, status: answer.status, received: answer.text.length });
      expect(answer.status).toBe(200);
      const delivered = parsed(answer)?.result;
      expect(delivered?.isError).toBeUndefined();
      expect(delivered?.content?.[0]?.text).toBe('x'.repeat(bytes));
    } finally {
      await upstreamMode('ok');
    }
    expect((await call()).status).toBe(200);
  }, 120_000);

  test('R20: the duplicate-call check detects a retrying intermediary (it can fail)', async () => {
    await upstreamMode('slow', { delayMs: 3000 });
    try {
      expect(await invocationsAfter(() => retryingExchange(1000), 500)).toBe(2);
    } finally {
      await upstreamMode('ok');
    }
  }, 60_000);

  test('R20: exactly one upstream invocation under client abort, client timeout, upstream slower than the idle timeout and a gateway reload', async () => {
    // The shortest idle timeout the setting allows, so an upstream can be slower than it.
    await buildGateway({ rateLimitPerMinute: 6000, responseIdleTimeoutSeconds: 10 });
    try {
      await upstreamMode('slow', { delayMs: 3000 });
      const aborted = await invocationsAfter(async () => {
        const abort = new AbortController();
        const pending = call('search', { signal: abort.signal });
        await waitFor(async () => (await stats()).openCalls === 1, 5_000);
        abort.abort();
        await pending;
      }, 5_000);
      const timedOut = await invocationsAfter(() => call('search', { signal: AbortSignal.timeout(1_000) }), 5_000);

      await upstreamMode('slow', { delayMs: 14_000 });
      let slow: Wire = { status: 0, text: '', headers: {}, ms: 0 };
      const beyondIdle = await invocationsAfter(async () => (slow = await call()), 6_000);

      await upstreamMode('slow', { delayMs: 3000 });
      const before = gateway.status().appliedGeneration;
      let during: Wire = slow;
      const reloaded = await invocationsAfter(async () => {
        const pending = call();
        await waitFor(async () => (await stats()).openCalls === 1, 5_000);
        profiles = [...profiles, { id: 'beta', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];
        await applyNow();
        during = await pending;
      }, 3_000);
      expect(gateway.status().appliedGeneration).toBeGreaterThan(before);

      measure('exactly-once', {
        aborted,
        timedOut,
        beyondIdle,
        beyondIdleAnswer: { status: slow.status, ms: slow.ms },
        reloaded,
        reloadAnswer: { status: during.status },
      });
      expect({ aborted, timedOut, beyondIdle, reloaded }).toEqual({
        aborted: 1,
        timedOut: 1,
        beyondIdle: 1,
        reloaded: 1,
      });
      expect(slow.status).not.toBe(200);
    } finally {
      await upstreamMode('ok');
    }
  }, 180_000);
});
