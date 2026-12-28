/**
 * The MCP route through Traefik under enforced app-network isolation (#779).
 *
 * Under `HOLA_APP_NETWORK_ISOLATION=enforce` the gateway is attached to each consenting app's network
 * (row `mcp`) and Traefik to each routed app's network (row `routing`), so the two share an app network.
 * The gateway's front rule (`frontendPolicies.networkAuthorization`) admits only the `hola` subnets, so
 * Traefik must reach it over `hola`: the route addresses the gateway by its own IPv4 there
 * (`readGatewayUrl`), not by its container name, which Docker answers from the app network.
 *
 * What is real: the pinned agentgateway image driven by Hola's own `RealMcpGatewayService` and renderer,
 * Traefik (file provider, throwaway certificate) reading the route file Hola's own routing service
 * emitted from `mcpRouteDecision`, Hola's `readGatewayUrl` against the real daemon, and the enforce
 * topology (the platform networks and attachments made with `docker network connect`, as the attachment
 * reconciler does). A STAND-IN, clearly: the ext_authz responder (`fixtures/mcp/extauthz/server.mjs`)
 * is a test-only stub mapping `x-api-key: key-<profile>` to a profile, not the auth adapter; the
 * deployment source is a small fake reading the fixture's current address.
 *
 * Every resource carries the prefix `s779…`; only those are removed. Visibly skipped when no daemon
 * answers; needs root (volume files chowned to the platform gids). Run with
 * `bun run test:integration:root` or `bun test ./src/__tests__/integration/mcp-route-isolation.it.ts`.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFile } from 'node:child_process';
import { chmod, chown, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
import type { McpAccessControl, McpRuntime } from '../../services/core/mcp/types';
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
if (!dockerOk) console.warn('[#779] Docker unavailable: the MCP route isolation suite is NOT RUN');

const RUN = `s779${Date.now().toString(36)}`;
const GATEWAY_IMAGE = DEFAULT_AGENTGATEWAY_IMAGE;
const NODE = 'mirror.gcr.io/library/node:22-alpine';
const TRAEFIK_IMAGE = 'traefik:v3.5.6';

// The app network sorts before the platform network, as `app-<id>` sorts before `hola`: Docker answers
// a name from the first network, in lexical order, that both containers share.
const HOLA = `${RUN}-hola`;
const APP = `${RUN}-app-notes`;
const GW = `${RUN}-gw`;
const AUTH = `${RUN}-mcp-auth`;
const TRAEFIK = `${RUN}-traefik`;
const UP = `${RUN}-up`;
const VOL = { gateway: `${RUN}-vgw`, secrets: `${RUN}-vsec`, sockets: `${RUN}-vsock` };
const T1 = 'aaaaaaaaaa';
const DEP = `${RUN}-dep`;
const DOMAIN = 'mcp.s779.test';
const ENV = { HOLA_MCP_DOMAIN: DOMAIN, HOLA_AUTH_MODE: 'authentik', HOLA_MCP_EXPOSURE: 'public' } as NodeJS.ProcessEnv;

let dataDir = '';
let rt: McpRuntime;
let gateway: RealMcpGatewayService;
let routing: RealRoutingService;
let realDocker: RealDockerService;
let tlsPort = 0;
let rpcId = 1;

async function ipOf(container: string, network: string): Promise<string> {
  return (
    await docker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, container], 20_000)
  ).stdout.trim();
}

const fakeDeployments = {
  async mcpDesiredTargets(): Promise<McpDesiredTargets> {
    const ip = await ipOf(UP, APP);
    const status = { targetId: T1, deploymentId: DEP, endpointId: 'notes' };
    if (!ip)
      return {
        targets: [],
        statuses: [{ ...status, state: 'pending', reason: 'not-running' } as McpTargetStatus],
        deploymentIds: [DEP],
      };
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
    return [{ id: 'alpha', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];
  },
  status: () => ({ state: 'healthy' }),
  start: async () => undefined,
} as unknown as McpAccessControl;

interface Wire {
  status: number;
  text: string;
}

/** `tools/list` from the host, through Traefik's published TLS port. */
function viaTraefik(
  key?: string,
  rpc: object = { jsonrpc: '2.0', id: rpcId++, method: 'tools/list' },
  hostHeader: string = DOMAIN,
): Promise<Wire> {
  const body = JSON.stringify(rpc);
  return new Promise((resolve) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: tlsPort,
        path: '/mcp',
        method: 'POST',
        servername: DOMAIN,
        rejectUnauthorized: false,
        headers: {
          host: hostHeader,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
          ...(key ? { 'x-api-key': key } : {}),
        },
        timeout: 15_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ status: 0, text: `transport-error: ${e.message}` }));
    req.write(body);
    req.end();
  });
}

/** One `tools/call` through Traefik; `id` is the JSON-RPC id the upstream counts. */
function callViaTraefik(id: number, hostHeader: string = DOMAIN): Promise<Wire> {
  return viaTraefik(
    'key-alpha',
    {
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: `${T1}_search`, arguments: {} },
    },
    hostHeader,
  );
}

interface UpstreamStats {
  openCalls: number;
  callIds: Record<string, number>;
}

async function upstreamControl<T>(path: string, body?: unknown): Promise<T> {
  const ip = await ipOf(UP, APP);
  const res = await fetch(
    `http://${ip}:8080${path}`,
    body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) },
  );
  return (await res.json()) as T;
}

/** The in-flight amount Traefik is running with now (from its API), or undefined. */
async function liveInFlightAmount(): Promise<number | undefined> {
  const ip = await ipOf(TRAEFIK, HOLA);
  const res = await fetch(`http://${ip}:8080/api/http/middlewares/hola-mcp-inflight@file`);
  if (!res.ok) return undefined;
  return ((await res.json()) as { inFlightReq?: { amount?: number } }).inFlightReq?.amount;
}

/** A `tools/list` with a VALID stub key from a fresh container on `network` (an app container, not Traefik). */
async function fromAppContainer(network: string, host: string): Promise<string> {
  const script = `fetch("http://${host}:3000/mcp",{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream","mcp-protocol-version":"2025-06-18","x-api-key":"key-alpha"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"}),signal:AbortSignal.timeout(6000)}).then(async r=>console.log("status="+r.status+" tools="+((await r.text()).includes("search")))).catch(()=>console.log("refused"))`;
  const r = await docker(
    ['run', '--rm', '--network', network, '--label', `${RUN}=1`, NODE, 'node', '-e', script],
    60_000,
  );
  return r.stdout.trim();
}

async function authzDecisions(): Promise<number> {
  const ip = await ipOf(AUTH, HOLA);
  return ((await (await fetch(`http://${ip}:9001/__control/log`)).json()) as unknown[]).length;
}

async function waitFor(check: () => Promise<boolean>, bound: number, step = 500): Promise<boolean> {
  const end = Date.now() + bound;
  while (Date.now() < end) {
    if (await check().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return false;
}

/** Re-evaluate the route as the deployment service does (`reconcileMcpRoute`) and write the file Traefik reads. */
async function reconcileRoute(): Promise<string> {
  const address = await readGatewayUrl(realDocker, GW, HOLA);
  const decision = mcpRouteDecision(ENV, {
    providerEnabled: true,
    gatewayContainer: address.ok,
    adapterContainer: true,
    ...(address.ok ? { gatewayUrl: address.url } : {}),
  });
  if (decision.state !== 'emitted') throw new Error(`the MCP route was withheld: ${decision.reason}`);
  await routing.emitMcpRoute(decision.route);
  return decision.route.url;
}

/** Point the route at `url` directly (the pre-#779 container-name form), for the control case. */
async function emitRouteTo(url: string): Promise<void> {
  const decision = mcpRouteDecision(ENV, {
    providerEnabled: true,
    gatewayContainer: true,
    adapterContainer: true,
    gatewayUrl: url,
  });
  if (decision.state !== 'emitted') throw new Error(`the MCP route was withheld: ${decision.reason}`);
  await routing.emitMcpRoute(decision.route);
}

const routeFile = () => readFile(join(dataDir, 'runtime', 'traefik', 'mcp.yml'), 'utf8');

/** Traefik's file provider reloads asynchronously: the first route is served once Traefik's own 404 stops answering. */
async function firstRouteServed(url: string): Promise<void> {
  expect(await routeFile()).toContain(url);
  // Status 0 is a transport error (Traefik not listening yet), not a served route.
  if (!(await waitFor(async () => ![0, 404].includes((await viaTraefik()).status), 30_000)))
    throw new Error('Traefik never served the MCP route');
}

requireRoot('mcp-route-isolation.it.ts');

describe.skipIf(!dockerOk || !isRoot)(
  'the MCP route through Traefik under enforced app-network isolation (#779)',
  () => {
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

      gateway = new RealMcpGatewayService(rt, new McpGatewayAdminClient(rt.paths.adminSocket), {
        image: GATEWAY_IMAGE,
        volumes: { gateway: VOL.gateway, secrets: VOL.secrets },
        container: GW,
        network: HOLA,
        adapter: { container: AUTH, service: 'mcp-auth' },
        limits: { rateLimitPerMinute: 6000, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
      });
      rt.gateway = gateway;
      await gateway.beginBoot();
      await gateway.start();
      await gateway.whenSettled();
      if (gateway.status().state !== 'healthy')
        throw new Error(`the gateway did not apply: ${JSON.stringify(gateway.status())}`);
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

    test('the topology is enforce: Traefik and the gateway share the app network, and the front rule admits hola only', async () => {
      for (const c of [GW, TRAEFIK]) {
        expect(await ipOf(c, HOLA)).not.toBe('');
        expect(await ipOf(c, APP)).not.toBe('');
      }
      const holaSubnets = await realDocker.networkSubnets(HOLA);
      const appSubnets = await realDocker.networkSubnets(APP);
      const config = await readFile(rt.paths.gatewayConfig, 'utf8');
      const rule = /networkAuthorization:\n {4}rules:\n {4}- allow: '([^']*)'/.exec(config)?.[1];
      expect(rule).toBe(holaSubnets.map((c) => `cidr("${c}").containsIP(source.address)`).join(' || '));
      for (const c of appSubnets) expect(config).not.toContain(c);
    });

    test('control: a route that names the gateway by container name reaches it from the app network and is refused', async () => {
      await emitRouteTo(`http://${GW}:3000`);
      await firstRouteServed(`http://${GW}:3000`);
      const before = await authzDecisions();
      const r = await viaTraefik('key-alpha');
      // Traefik connected from its app-network address; the front rule closed the connection.
      expect(r.status).toBe(502);
      expect(await authzDecisions()).toBe(before);
    }, 90_000);

    test('the route Hola emits reaches the gateway over hola, and an authorized client gets its tools', async () => {
      const url = await reconcileRoute();
      expect(url).toBe(`http://${await ipOf(GW, HOLA)}:3000`);
      expect(await routeFile()).toContain(url);
      // The replaced route is picked up asynchronously: give Traefik's file watcher a bounded time to swap it.
      let ok: Wire = { status: 0, text: '' };
      await waitFor(async () => (ok = await viaTraefik('key-alpha')).status === 200, 30_000);
      expect(ok.status).toBe(200);
      expect(ok.text).toContain(`${T1}_search`);
      // No credential: the gateway's adapter answers (401), so the connection got past the front rule.
      const anonymous = await viaTraefik();
      expect(anonymous.status).toBe(401);
    }, 90_000);

    test('the in-flight cap refuses request N+1 at the ingress while N are open, and frees slots as they end (Pending 8 (B))', async () => {
      const CAP = 3;
      const address = await readGatewayUrl(realDocker, GW, HOLA);
      if (!address.ok) throw new Error('no gateway address');
      const decision = mcpRouteDecision(
        { ...ENV, HOLA_MCP_MAX_IN_FLIGHT: String(CAP) },
        { providerEnabled: true, gatewayContainer: true, adapterContainer: true, gatewayUrl: address.url },
      );
      if (decision.state !== 'emitted') throw new Error(`the MCP route was withheld: ${decision.reason}`);
      await routing.emitMcpRoute(decision.route);
      expect(await waitFor(async () => (await liveInFlightAmount()) === CAP, 30_000)).toBe(true);

      await upstreamControl('/__control/reset', {});
      await upstreamControl('/__control/mode', { mode: 'slow', delayMs: 8000 });
      try {
        const open = Array.from({ length: CAP }, (_, i) => callViaTraefik(9000 + i));
        // Only once all N are being served by the upstream is N+1 a test of the cap.
        expect(
          await waitFor(
            async () => (await upstreamControl<UpstreamStats>('/__control/stats')).openCalls === CAP,
            6_000,
            100,
          ),
        ).toBe(true);
        const before = await authzDecisions();
        const refused = await callViaTraefik(9100);
        expect(refused.status).toBe(429);
        // The same route under another spelling of its Host header (the router matches both) is the same
        // bucket, not a fresh one.
        expect((await callViaTraefik(9101, DOMAIN.toUpperCase())).status).toBe(429);
        expect((await callViaTraefik(9102, `${DOMAIN}:443`)).status).toBe(429);
        // Refused at the ingress: neither the adapter nor the upstream saw it.
        expect(await authzDecisions()).toBe(before);
        const seen = (await upstreamControl<UpstreamStats>('/__control/stats')).callIds;
        for (const id of ['9100', '9101', '9102']) expect(seen).not.toHaveProperty(id);
        for (const answer of await Promise.all(open)) expect(answer.status).toBe(200);
      } finally {
        await upstreamControl('/__control/mode', { mode: 'ok' });
      }
      // The slots are free again.
      expect((await callViaTraefik(9200)).status).toBe(200);
      await reconcileRoute();
    }, 120_000);

    test('a container on the app network that is not Traefik is still refused, even with a valid credential', async () => {
      const before = await authzDecisions();
      const gwOnApp = await ipOf(GW, APP);
      expect(gwOnApp).not.toBe('');
      expect(await fromAppContainer(APP, gwOnApp)).toBe('refused');
      // By name it resolves to the same app-network address, and is refused the same way.
      expect(await fromAppContainer(APP, GW)).toBe('refused');
      // Refused at the connection: the adapter was never asked.
      expect(await authzDecisions()).toBe(before);
      // And the route still serves the authorized client.
      expect((await viaTraefik('key-alpha')).status).toBe(200);
    }, 120_000);
  },
);
