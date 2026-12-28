/* eslint-disable @typescript-eslint/no-explicit-any -- raw JSON from the control routes and the MCP wire */
/**
 * The operator surfaces against a REAL gateway (spec 002, slice 05, T587; O11 and O6 on a real gateway).
 *
 * What is REAL here, all in Docker: the pinned agentgateway image driven by Hola's own
 * `RealMcpGatewayService`, the REAL auth adapter (`bun src/mcp-auth/main.ts`, same hardening as the
 * stack), Hola's own `RealMcpAccessService`, `RealMcpToolListing` and `RealMcpProviderSwitch`, and two
 * deterministic fixture MCP upstreams. The control routes are driven through `handleMcpControlRoute`,
 * the function `server.ts` hands every `/api/mcp/*` request to, with a real `Request`.
 *
 * What is a stand-in: the deployment source (a small fake that answers from the fixtures' current
 * addresses, as in the joint suite) and the aggregation status service. Traefik and Authentik are not
 * used: this suite is about the control plane and the listing, not about public reach.
 *
 * Every Docker object carries the prefix `so`; only those are removed. Visibly skipped when no daemon
 * answers. Run: `cd packages/server && bun test ./src/__tests__/integration/mcp-operator.it.ts`
 * (or `bun run test:integration:root`).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, chown, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import type { McpProfileGrant, McpTargetStatus } from '@hola/shared';

import type { DeploymentService } from '../../services/core/deployment';
import { RealDockerService, type DockerService } from '../../services/core/docker';
import { McpGatewayAdminClient } from '../../services/core/mcp/admin-client';
import type { McpDesiredOptions, McpDesiredTargets } from '../../services/core/mcp/desired';
import { RealMcpGatewayService } from '../../services/core/mcp/gateway';
import { handleMcpControlRoute } from '../../services/core/mcp/control-routes';
import { renderBootstrapConfig } from '../../services/core/mcp/render';
import { createMcpRuntime } from '../../services/core/mcp/runtime';
import type { McpRenderTarget, McpRuntime } from '../../services/core/mcp/types';
import { MockMcpAggregationService } from '../../services/core/mcp-aggregation';
import { DEFAULT_AGENTGATEWAY_IMAGE } from '../../services/core/platform-images';
import { anonymousVolumesOf, expectVolumesRemoved } from '../helpers/anonymous-volumes';
import { isRoot, requireRoot } from '../helpers/require-root';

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
if (!dockerOk) console.warn('[spec 002] Docker unavailable: the MCP operator suite (mcp-operator.it.ts) is NOT RUN');

const RUN = `so${Date.now().toString(36)}`;
const GATEWAY_IMAGE = DEFAULT_AGENTGATEWAY_IMAGE;
const NODE = 'mirror.gcr.io/library/node:22-alpine';
const BUN_BASE = 'mirror.gcr.io/oven/bun:1.4.5-slim';
const ADAPTER_IMAGE = `${RUN}-mcp-auth-test:latest`;

const NET = `${RUN}-hola`;
const APP1 = `${RUN}-app1`;
const APP2 = `${RUN}-app2`;
const GW = `${RUN}-gw`;
const AUTH = `${RUN}-mcp-auth`;
const UP1 = `${RUN}-up1`;
const UP2 = `${RUN}-up2`;
const VOL = { gateway: `${RUN}-vgw`, secrets: `${RUN}-vsec`, sockets: `${RUN}-vsock` };

const T1 = 'aaaaaaaaaa';
const T2 = 'bbbbbbbbbb';
const DEP1 = `${RUN}-dep1`;
const DEP2 = `${RUN}-dep2`;
const DOMAIN = 'mcp.so.test';
/** 10-character target id + `_` + this = 66 characters: over the 64-character public-name limit. */
const LONG_TOOL = `${'l'.repeat(50)}_tool`;

// Synthetic upstream credentials: clearly fake, unique, never real.
const S1 = `synthetic-upstream-one-${randomBytes(9).toString('hex')}`;
const S2 = `synthetic-upstream-two-${randomBytes(9).toString('hex')}`;

const env: Record<string, string> = {
  HOLA_MCP_ENABLED: 'true',
  HOLA_AUTH_MODE: 'none',
  HOLA_MCP_DOMAIN: DOMAIN,
  HOLA_MCP_GATEWAY_CONTAINER: GW,
  HOLA_MCP_AUTH_CONTAINER: AUTH,
};

const world = {
  specs: [
    { targetId: T1, deploymentId: DEP1, endpointId: 'notes', container: UP1, network: APP1 },
    { targetId: T2, deploymentId: DEP2, endpointId: 'notes', container: UP2, network: APP2 },
  ],
  secrets: { [T1]: S1, [T2]: S2 } as Record<string, string>,
  /** Every ordering-relevant call as it happens. */
  log: [] as string[],
};

let dataDir = '';
let rt: McpRuntime;
let gateway: RealMcpGatewayService;
let wrappedDocker: DockerService;
let gatewayIp = '';
let rpcId = 1;
const aggregation = new MockMcpAggregationService();

async function ipOf(container: string, network: string): Promise<string> {
  const r = await docker(
    ['inspect', '-f', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, container],
    20_000,
  );
  return r.stdout.trim();
}

async function waitFor(check: () => Promise<boolean>, bound = 10_000, step = 150): Promise<boolean> {
  const end = Date.now() + bound;
  while (Date.now() < end) {
    if (await check().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return false;
}

async function must(args: string[], what: string, timeout = 180_000): Promise<string> {
  const r = await docker(args, timeout);
  if (!r.ok) throw new Error(`${what}: ${r.stderr}`);
  return r.stdout.trim();
}

/** The access service and the listing read the platform network by its fixed name `hola`. */
function wrapDocker(real: RealDockerService): DockerService {
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === 'networkEndpoints')
        return async (name: string) => target.networkEndpoints(name === 'hola' ? NET : name);
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as unknown as DockerService;
}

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
  async mcpEndpointRows() {
    return [];
  },
  async requestMcpReconcile() {
    world.log.push('reconcile-requested');
  },
} as unknown as DeploymentService;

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

function buildRuntime(): { rt: McpRuntime; gateway: RealMcpGatewayService } {
  const runtime = createMcpRuntime({ dataDir, docker: wrappedDocker, env: env as NodeJS.ProcessEnv });
  // Evidence of ordering: the bar and the route withholding, as they happen.
  const store = runtime.adapterStore as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const barAll = store.barAll!.bind(runtime.adapterStore);
  store.barAll = async (...args: unknown[]) => {
    world.log.push('barAll');
    return barAll(...args);
  };
  const gw = new RealMcpGatewayService(runtime, new McpGatewayAdminClient(runtime.paths.adminSocket), {
    image: GATEWAY_IMAGE,
    volumes: { gateway: VOL.gateway, secrets: VOL.secrets },
    container: GW,
    network: NET,
    adapter: { container: AUTH, service: 'mcp-auth' },
    limits: { rateLimitPerMinute: 6000, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
  });
  const setRoute = gw.setRoute.bind(gw);
  gw.setRoute = (route) => {
    world.log.push(`route:${route.state}`);
    setRoute(route);
  };
  runtime.gateway = gw;
  runtime.bindDeployments(fakeDeployments);
  return { rt: runtime, gateway: gw };
}

async function applyNow(): Promise<void> {
  gateway.requestApply('periodic');
  await gateway.whenSettled();
}

interface Answer {
  status: number;
  body: any;
}

/** One request to the control plane, as `server.ts` makes it: a real `Request` into `handleMcpControlRoute`. */
async function control(method: string, path: string, body?: unknown): Promise<Answer> {
  const url = new URL(`http://hola.test${path}`);
  const req = new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = await handleMcpControlRoute({
    req,
    url,
    services: { mcpRuntime: rt, mcp: aggregation, deployments: fakeDeployments },
    env: env as NodeJS.ProcessEnv,
    actor: 'operator-suite',
    json: (data, init) => Response.json(data, init),
    fail: (error) => {
      const e = error as { code?: string; status?: number; reason?: string; action?: string };
      return Response.json(
        { code: e.code ?? 'INTERNAL', reason: e.reason, action: e.action },
        { status: e.status ?? 500 },
      );
    },
  });
  if (!answer) throw new Error(`no route for ${method} ${path}`);
  const text = await answer.text();
  return { status: answer.status, body: text ? JSON.parse(text) : undefined };
}

/** A data-plane request straight to the gateway on the platform network (no Traefik in this suite). */
async function dataPlane(token: string): Promise<{ status: number; names: string[] }> {
  const res = await fetch(`http://${gatewayIp}:3000/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method: 'tools/list' }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  const sse = /^data: (.*)$/m.exec(text);
  const names = ((): string[] => {
    try {
      const parsed = JSON.parse(sse ? sse[1]! : text);
      return ((parsed?.result?.tools ?? []) as Array<{ name: string }>).map((t) => t.name).sort();
    } catch {
      return [];
    }
  })();
  return { status: res.status, names };
}

const grant = (deploymentId: string, targetId: string, tools: 'all' | string[]): McpProfileGrant => ({
  deploymentId,
  endpointId: 'notes',
  targetId,
  tools: tools === 'all' ? { kind: 'all', acknowledgedAt: new Date().toISOString() } : { kind: 'tools', names: tools },
});

requireRoot('mcp-operator.it.ts');

describe.skipIf(!dockerOk || !isRoot)('MCP operator surfaces against a real gateway (O11, O6)', () => {
  let exact: { id: string; token: string };
  let everything: { id: string; token: string };

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), `${RUN}-`));
    const fixtureDir = join(dataDir, 'fixtures');
    await mkdir(fixtureDir, { recursive: true });
    wrappedDocker = wrapDocker(new RealDockerService());

    for (const n of [NET, APP1, APP2]) await must(['network', 'create', '--label', `${RUN}=1`, n], `network ${n}`);

    const built = buildRuntime();
    rt = built.rt;
    gateway = built.gateway;
    aggregation.provider = true;
    aggregation.setOperatorSource(() => rt.providerSwitch);
    aggregation.setGatewaySource(() => rt.status().gateway);

    // Host directories exactly as the compose volumes are owned (contracts/adapter-store.md, gateway-config.md).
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

    // Two fixture upstreams, each enforcing its own bearer; the second also offers a long-named tool.
    for (const [name, network, tag, secret, file, extra] of [
      [UP1, APP1, 'one', S1, 'up1.token', ''],
      [UP2, APP2, 'two', S2, 'up2.token', LONG_TOOL],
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
          '-e',
          `EXTRA_TOOL_NAMES=${extra}`,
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

    // The gateway container with the stack service's hardening and the Compose labels the listing checks.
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
    for (const n of [APP1, APP2]) await must(['network', 'connect', n, GW], `attach gateway to ${n}`);
    gatewayIp = await ipOf(GW, NET);

    await rt.start();
    await gateway.whenSettled();
  }, 600_000);

  afterAll(async () => {
    await gateway?.stop().catch(() => undefined);
    (rt?.access as unknown as { stop?: () => void } | undefined)?.stop?.();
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

  test('the stack is real: the gateway is healthy and the control plane answers for it', async () => {
    expect(gateway.status().state).toBe('healthy');
    const status = await control('GET', '/api/mcp/status');
    expect(status.status).toBe(200);
    expect(status.body.effective).toBe('on');
  });

  test('profiles, grants and tokens through the control routes', async () => {
    for (const [id, name] of [
      ['exact', 'Exact'],
      ['everything', 'Everything'],
    ] as const) {
      expect((await control('POST', '/api/mcp/profiles', { id, name })).status).toBe(201);
    }
    // One exact tool of fixture A.
    const one = await control('PUT', '/api/mcp/profiles/exact/grants', { grants: [grant(DEP1, T1, ['search'])] });
    expect(one.status).toBe(200);
    // All tools of both targets (the all-tools choice is acknowledged in the grant).
    const all = await control('PUT', '/api/mcp/profiles/everything/grants', {
      grants: [grant(DEP1, T1, 'all'), grant(DEP2, T2, 'all')],
    });
    expect(all.status).toBe(200);
    const a = await control('POST', '/api/mcp/tokens', { name: 'exact-ci', profile: 'exact' });
    const b = await control('POST', '/api/mcp/tokens', { name: 'everything-ci', profile: 'everything' });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    exact = { id: a.body.id, token: a.body.token };
    everything = { id: b.body.id, token: b.body.token };
    await gateway.whenSettled();
    await applyNow();
    expect(gateway.status().state).toBe('healthy');
    expect((await dataPlane(exact.token)).status).toBe(200);
  }, 120_000);

  test('O11: a token of a profile granted one exact tool of fixture A lists exactly that tool', async () => {
    const listing = await control('POST', '/api/mcp/tool-listings', { credential: exact.token });
    expect(listing.status).toBe(200);
    expect(listing.body.profile).toBe('exact');
    expect(listing.body.targets.map((t: any) => t.targetId)).toEqual([T1]);
    expect(listing.body.targets[0].tools.map((t: any) => t.name)).toEqual(['search']);
    expect(listing.body.targets[0].tools[0].publicName).toBe(`${T1}_search`);
    expect(listing.body.notCovered).toEqual([T2]);
    // The route the operator reads back holds the same observation, and nothing but names.
    const stored = await control('GET', '/api/mcp/tool-listings');
    expect(stored.body.targets.find((t: any) => t.targetId === T1).names).toEqual(['search']);
    expect(JSON.stringify(stored.body)).not.toContain(exact.token);
  });

  test('O11: an all-tools profile lists all of A and B, and a long name is flagged', async () => {
    const listing = await control('POST', '/api/mcp/tool-listings', { credential: everything.token });
    expect(listing.status).toBe(200);
    expect(listing.body.profile).toBe('everything');
    const byTarget = Object.fromEntries(listing.body.targets.map((t: any) => [t.targetId, t.tools]));
    expect(byTarget[T1].map((t: any) => t.name).sort()).toEqual(['admin_secret', 'echo', 'search']);
    expect(byTarget[T2].map((t: any) => t.name).sort()).toEqual(['admin_secret', 'echo', LONG_TOOL, 'search'].sort());
    const flagged = listing.body.targets.flatMap((t: any) =>
      t.tools.filter((x: any) => x.long).map((x: any) => x.publicName),
    );
    expect(flagged).toEqual([`${T2}_${LONG_TOOL}`]);
    expect(listing.body.notCovered).toEqual([]);
    expect(listing.body.unmatched).toBe(0);
    expect(JSON.stringify(listing.body)).not.toContain(everything.token);
  });

  test("O11: a revoked token's listing fails MCP_LISTING_UNAUTHORIZED with reason token-revoked", async () => {
    const made = await control('POST', '/api/mcp/tokens', { name: 'revoke-me', profile: 'everything' });
    await gateway.whenSettled();
    await applyNow();
    expect((await control('POST', '/api/mcp/tool-listings', { credential: made.body.token })).status).toBe(200);
    expect((await control('DELETE', `/api/mcp/tokens/${made.body.id}`)).status).toBe(204);
    let last: Answer = { status: 0, body: undefined };
    const denied = await waitFor(
      async () => {
        last = await control('POST', '/api/mcp/tool-listings', { credential: made.body.token });
        return last.status === 422;
      },
      10_000,
      250,
    );
    expect(denied).toBe(true);
    expect(last.body.code).toBe('MCP_LISTING_UNAUTHORIZED');
    expect(last.body.reason).toBe('token-revoked');
    expect(JSON.stringify(last.body)).not.toContain(made.body.token);
    // The audit view names the refusal and never the credential.
    const audit = await control('GET', '/api/mcp/audit?source=control&limit=100');
    expect(JSON.stringify(audit.body)).not.toContain(made.body.token);
  }, 60_000);

  test('O6: disabling through PUT /api/mcp/provider bars every credential (503) before the route is withheld', async () => {
    world.log.length = 0;
    const off = await control('PUT', '/api/mcp/provider', { enabled: false });
    expect(off.status).toBe(200);
    expect(off.body.effective).toBe('off');
    // The bar is raised first, the route is withheld after it.
    const bar = world.log.indexOf('barAll');
    const withheld = world.log.indexOf('route:withheld');
    expect(bar).toBeGreaterThanOrEqual(0);
    expect(withheld).toBeGreaterThan(bar);
    // The very next data-plane request, with a credential that listed a moment ago, is 503.
    const next = await dataPlane(everything.token);
    expect(next.status).toBe(503);
    expect(next.names).toEqual([]);
    // And the operator's own listing refuses with MCP_DISABLED, not a half answer.
    const listing = await control('POST', '/api/mcp/tool-listings', { credential: everything.token });
    expect(listing.status).toBe(409);
    expect(listing.body.code).toBe('MCP_DISABLED');
  }, 60_000);

  test('O6: enabling again lowers the bars only after a confirmed apply, and the same token lists again', async () => {
    const on = await control('PUT', '/api/mcp/provider', { enabled: true });
    expect(on.status).toBe(200);
    expect(on.body.effective).toBe('on');
    await gateway.whenSettled();
    const back = await waitFor(async () => (await dataPlane(everything.token)).status === 200, 30_000, 500);
    if (!back)
      console.info(
        '[mcp-operator.it] after enable:',
        JSON.stringify(gateway.status()),
        JSON.stringify(await dataPlane(everything.token)),
      );
    expect(back).toBe(true);
    expect((await dataPlane(exact.token)).names).toEqual([`${T1}_search`]);
  }, 90_000);
});
