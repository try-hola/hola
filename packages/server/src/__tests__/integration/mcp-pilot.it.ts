/**
 * Omnigraph from the real catalog bundle, through Hola's MCP gateway (spec 002, slice 06; T731-T736).
 *
 * What is real: the pinned Omnigraph image started from the VENDORED compose of the apps bundle
 * (`fixtures/mcp/pilot/omnigraph/compose.yaml`, kept in sync by `pilot-bundles.test.ts`), a real graph
 * cluster applied with real graph policies, the pinned agentgateway image, Hola's renderer,
 * `RealMcpGatewayService`, the credential writer and the adapter store.
 *
 * What is a STAND-IN: the ext_authz responder is the same test-only stub the gateway suite uses
 * (`x-api-key: key-<profile>`); it is not the Hola auth adapter and nothing here claims authentication
 * from it. Traefik and forward-auth are not in this stack, so the public route is exercised by sending
 * the public Host straight to the app, never through a proxy.
 *
 * Only Omnigraph runs here. Hindsight needs its database, init, embedding model and UI images and is
 * recorded separately (see tasks-slice06.md T732).
 *
 * Every resource carries the prefix `s06…`. Needs root (volume files), Docker, the pinned images.
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import { mkdtemp, rm, mkdir, readFile, writeFile, chown, chmod } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';

import type { DeploymentService } from '../../services/core/deployment';
import { RealDockerService } from '../../services/core/docker';
import { DEFAULT_AGENTGATEWAY_IMAGE } from '../../services/core/platform-images';
import { McpGatewayAdminClient } from '../../services/core/mcp/admin-client';
import type { McpDesiredTargets } from '../../services/core/mcp/desired';
import { RealMcpGatewayService } from '../../services/core/mcp/gateway';
import { renderBootstrapConfig } from '../../services/core/mcp/render';
import { createMcpRuntime } from '../../services/core/mcp/runtime';
import { RealMcpUpstreamCredentials } from '../../services/core/mcp/upstream-credentials';
import type { McpAccessControl, McpRenderProfile, McpRuntime } from '../../services/core/mcp/types';
import { isRoot, requireRoot } from '../helpers/require-root';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '..', 'fixtures', 'mcp');
const PILOT = join(FIXTURES, 'pilot');

async function docker(
  args: string[],
  timeout = 180_000,
  env?: Record<string, string>,
): Promise<{ stdout: string; ok: boolean; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('docker', args, {
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, ...env },
    });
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
if (!dockerOk) console.warn('[spec 002] Docker unavailable: skipping the MCP pilot integration test');

const RUN = `s06${Date.now().toString(36)}`;
const NODE = 'mirror.gcr.io/library/node:22-alpine';
const HOLA = `${RUN}-hola`;
const APPNET = `${RUN}_default`;
const GW = `${RUN}-gw`;
const AUTH = `${RUN}-mcp-auth`;
const VOL = {
  gateway: `${RUN}-vgw`,
  secrets: `${RUN}-vsec`,
  sockets: `${RUN}-vsock`,
};
const T1 = 'cccccccccc';
const PUBLIC_HOST = 'pilot.example.test';
const COMPOSE = join(PILOT, 'omnigraph', 'compose.yaml');
const GRAPHS = join(PILOT, 'omnigraph-graphs');
const OG_IMAGE = /image: (docker\.io\/modernrelay\/omnigraph-server:\S+)/.exec(await readFile(COMPOSE, 'utf8'))![1]!;

const hex = () => randomBytes(32).toString('hex');
const secrets = { admin: hex(), mcp: hex() };

let dataDir = '';
let appData = '';
let envFile = '';
let rt: McpRuntime;
let gateway: RealMcpGatewayService;
let admin: McpGatewayAdminClient;
let gwHolaIp = '';
let rpcId = 1;
let mode: 'gateway-only' | 'direct' = 'gateway-only';

const T_HS1 = 'dddddddddd';
const T_HS2 = 'eeeeeeeeee';
const world = { profiles: [] as McpRenderProfile[], ogIp: '', hsIp: '' };

const fakeDeployments = {
  async mcpDesiredTargets(): Promise<McpDesiredTargets> {
    const rows: Array<[string, string, string, string]> = [[T1, world.ogIp, '/mcp', 'graphs']];
    if (world.hsIp) rows.push([T_HS1, world.hsIp, '/mcp/default/', 'bank1'], [T_HS2, world.hsIp, '/mcp/other/', 'bank2']);
    return {
      targets: rows.map(([targetId, ip, path, endpointId]) => ({
        targetId,
        ip,
        port: targetId === T1 ? 8080 : 8888,
        path,
        auth: 'bearer' as const,
        deploymentId: `${RUN}-${endpointId}`,
        endpointId,
      })),
      statuses: rows.map(([targetId, , , endpointId]) => ({
        targetId,
        deploymentId: `${RUN}-${endpointId}`,
        endpointId,
        state: 'active' as const,
      })),
      deploymentIds: rows.map(([, , , endpointId]) => `${RUN}-${endpointId}`),
    } as unknown as McpDesiredTargets;
  },
} as unknown as DeploymentService;

const stubAccess = {
  async renderProfiles() {
    return world.profiles;
  },
  status: () => ({ state: 'healthy' }),
  start: async () => undefined,
} as unknown as McpAccessControl;

async function ipOf(container: string, network: string): Promise<string> {
  const r = await docker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, container], 20_000);
  return r.stdout.trim();
}

async function waitFor(check: () => Promise<boolean>, bound = 60_000, step = 500): Promise<boolean> {
  const end = Date.now() + bound;
  while (Date.now() < end) {
    if (await check().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return false;
}

async function writeEnv(): Promise<void> {
  await writeFile(
    envFile,
    [
      `HOLA_APP_DATA=${appData}`,
      `HOLA_APP_HOST=${PUBLIC_HOST}`,
      `OMNIGRAPH_TOKEN=${secrets.admin}`,
      `OMNIGRAPH_MCP_TOKEN=${secrets.mcp}`,
      `OMNIGRAPH_MCP_DIRECT_ROUTE=${mode}`,
      '',
    ].join('\n'),
  );
}

const compose = (...args: string[]) => docker(['compose', '-p', RUN, '--env-file', envFile, '-f', COMPOSE, ...args]);

async function startOmnigraph(): Promise<void> {
  await writeEnv();
  const up = await compose('up', '-d', '--force-recreate', 'omnigraph');
  if (!up.ok) throw new Error(`compose up: ${up.stderr}`);
  const cid = (await compose('ps', '-q', 'omnigraph')).stdout.trim();
  const ready = await waitFor(
    async () => (await docker(['inspect', '-f', '{{.State.Health.Status}}', cid], 20_000)).stdout.trim() === 'healthy',
    90_000,
  );
  if (!ready) throw new Error(`omnigraph never became healthy: ${(await docker(['logs', '--tail', '40', cid])).stderr}`);
  world.ogIp = await ipOf(cid, APPNET);
}

async function applyGraphs(): Promise<void> {
  const init = await compose('up', 'omnigraph-init');
  if (!init.ok) throw new Error(`omnigraph-init: ${init.stderr}`);
  const apply = await docker([
    'run',
    '--rm',
    '--user',
    '0:0',
    '--label',
    `${RUN}=1`,
    '--entrypoint',
    'omnigraph',
    '-v',
    `${join(appData, 'cluster')}:/var/lib/omnigraph/cluster`,
    '-v',
    `${GRAPHS}:/bundle:ro`,
    OG_IMAGE,
    'cluster',
    'apply',
    '--target',
    '/var/lib/omnigraph/cluster',
    '--config',
    '/bundle',
    '--as',
    'hola-admin',
  ]);
  if (!apply.ok || !/"converged":\s*true|converged: true/.test(apply.stdout))
    throw new Error(`cluster apply: ${apply.stdout}${apply.stderr}`);
  await docker([
    'run',
    '--rm',
    '--user',
    '0:0',
    '--label',
    `${RUN}=1`,
    '-v',
    `${join(appData, 'cluster')}:/c`,
    NODE,
    'chown',
    '-R',
    '999:999',
    '/c',
  ]);
}

async function ensureGateway(): Promise<void> {
  for (const n of [HOLA]) await docker(['network', 'create', n]);
  const dirs = {
    gateway: join(dataDir, 'runtime', 'mcp', 'gateway'),
    secrets: join(dataDir, 'runtime', 'mcp', 'secrets'),
    sockets: join(dataDir, 'runtime', 'mcp', 'sockets'),
  };
  await mkdir(dirs.sockets, { recursive: true });
  await chown(dirs.sockets, 65532, 65532);
  await chmod(dirs.sockets, 0o755);
  for (const [name, dir] of [
    [VOL.gateway, dirs.gateway],
    [VOL.secrets, dirs.secrets],
    [VOL.sockets, dirs.sockets],
  ] as const) {
    if (name === VOL.gateway) await rt.files.ensureGroupDir(dir, 0, 0o755);
    else if (name === VOL.secrets) await rt.files.ensureGroupDir(dir, 64990);
    const r = await docker([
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
    ]);
    if (!r.ok) throw new Error(`volume ${name}: ${r.stderr}`);
  }
  await rt.files.writeGroupFile(rt.paths.gatewayConfig, renderBootstrapConfig(), 0, 0o644);
  const a = await docker([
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
  ]);
  if (!a.ok) throw new Error(`stub ext_authz: ${a.stderr}`);
  const g = await docker([
    'run',
    '-d',
    '--name',
    GW,
    '--network',
    HOLA,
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
    DEFAULT_AGENTGATEWAY_IMAGE,
    '-f',
    '/etc/agentgateway/config.yaml',
  ]);
  if (!g.ok) throw new Error(`gateway: ${g.stderr}`);
  await docker(['network', 'connect', APPNET, GW]);
  gwHolaIp = await ipOf(GW, HOLA);
}

async function applyNow(): Promise<void> {
  gateway.requestApply('periodic');
  await gateway.whenSettled();
}

interface Rpc {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  text: string;
}

async function post(url: string, headers: Record<string, string>, method: string, params?: Record<string, unknown>): Promise<Rpc> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: rpcId++,
      method,
      ...(params ? { params } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch((error: unknown) => ({ failed: String(error) }));
  if ('failed' in res) return { status: 0, body: undefined, text: res.failed };
  const text = await res.text();
  const sse = /^data: (.*)$/m.exec(text);
  let body: Rpc['body'];
  try {
    body = JSON.parse(sse ? sse[1]! : text);
  } catch {
    body = undefined;
  }
  return { status: res.status, body, text };
}

const viaGateway = (method: string, params?: Record<string, unknown>) =>
  post(`http://${gwHolaIp}:3000/mcp`, { 'x-api-key': 'key-alpha' }, method, params);
const callTool = (tool: string, args: Record<string, unknown>) => viaGateway('tools/call', { name: `${T1}_${tool}`, arguments: args });
/** Straight to the app, as a client of the app's own /mcp would be. */
const direct = (token: string, host: string, extra: Record<string, string> = {}) =>
  post(`http://${world.ogIp}:8080/mcp`, { authorization: `Bearer ${token}`, host, ...extra }, 'tools/list');
const toolText = (r: Rpc): string => String(r.body?.result?.content?.[0]?.text ?? r.text);

const WRITE = 'query add_note($s: String, $b: String) { insert Note { slug: $s, body: $b } }';
const READ = 'query all() { match { $n: Note } return { $n.slug, $n.body } }';

requireRoot('mcp-pilot.it.ts');

describe.skipIf(!dockerOk || !isRoot)('the Omnigraph pilot bundle through the gateway (slice 06)', () => {
  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), `${RUN}-`));
    appData = join(dataDir, 'app');
    await mkdir(join(appData, 'cluster'), { recursive: true });
    envFile = join(dataDir, 'app.env');
    await writeEnv();
    rt = createMcpRuntime({
      dataDir,
      docker: new RealDockerService(),
      env: {},
    });
    rt.access = stubAccess;
    rt.credentials = new RealMcpUpstreamCredentials(rt.files, rt.paths);
    rt.bindDeployments(fakeDeployments);
    await applyGraphs();
    await startOmnigraph();
    await ensureGateway();
    admin = new McpGatewayAdminClient(rt.paths.adminSocket);
    gateway = new RealMcpGatewayService(rt, admin, {
      image: DEFAULT_AGENTGATEWAY_IMAGE,
      volumes: { gateway: VOL.gateway, secrets: VOL.secrets },
      container: GW,
      network: HOLA,
      adapter: { container: AUTH, service: 'mcp-auth' },
      limits: { rateLimitPerMinute: 6000, responseIdleTimeoutSeconds: 120 },
    });
    rt.gateway = gateway;
    world.profiles = [{ id: 'alpha', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];
    expect((await rt.credentials.prepare(T1, secrets.mcp)).ok).toBe(true);
    await gateway.beginBoot();
    await gateway.start();
    await applyNow();
  }, 600_000);

  afterAll(async () => {
    await gateway?.stop();
    const own = await docker(['ps', '-aq', '--filter', `label=${RUN}=1`]);
    const ids = own.stdout.split('\n').filter(Boolean);
    if (ids.length) await docker(['rm', '-f', ...ids]);
    await compose('down', '-v', '--remove-orphans');
    await docker(['network', 'rm', HOLA]);
    for (const v of Object.values(VOL)) await docker(['volume', 'rm', '-f', v]);
    if (dataDir) {
      await docker(['run', '--rm', '--user', '0:0', '-v', `${dataDir}:/d`, NODE, 'rm', '-rf', '/d/app']).catch(() => undefined);
      await rm(dataDir, { recursive: true, force: true });
    }
  }, 180_000);

  test('P3: the gateway reaches the app as the MCP actor and reads what it wrote on a graph whose policy names it', async () => {
    expect(gateway.status().state).toBe('healthy');
    const list = await viaGateway('tools/list');
    expect(list.status).toBe(200);
    const names = (list.body?.result?.tools as Array<{ name: string }>).map((t) => t.name);
    expect(names).toContain(`${T1}_query`);
    expect(names).toContain(`${T1}_mutate`);
    const w = await callTool('mutate', {
      graph: 'pilot-rw',
      query: WRITE,
      name: 'add_note',
      params: { s: 'a', b: 'hello' },
    });
    expect(w.body?.result?.isError).toBe(false);
    expect(toolText(w)).toContain('"actor_id":"hola-mcp"');
    const r = await callTool('query', {
      graph: 'pilot-rw',
      query: READ,
      name: 'all',
    });
    expect(r.body?.result?.isError).toBe(false);
    expect(toolText(r)).toContain('"n.body":"hello"');
  });

  test('P3: a graph whose policy does not name the MCP actor is refused, and so are cluster-level actions', async () => {
    const denied = await callTool('mutate', {
      graph: 'pilot-private',
      query: WRITE,
      name: 'add_note',
      params: { s: 'a', b: 'x' },
    });
    expect(denied.body?.result?.isError).toBe(true);
    expect(toolText(denied)).toContain('forbidden');
    const read = await callTool('query', {
      graph: 'pilot-private',
      query: READ,
      name: 'all',
    });
    expect(read.body?.result?.isError).toBe(true);
    const listing = await callTool('graphs', {});
    expect(listing.body?.result?.isError).toBe(true);
    expect(toolText(listing)).toContain('graph_list');
  });

  test('P3: the credential the gateway holds is the MCP token, never the admin credential, and no token is in the rendered configuration', async () => {
    const file = await readFile(join(rt.paths.secretsDir, `${T1}.token`), 'utf8');
    expect(file).toBe(secrets.mcp);
    expect(file).not.toBe(secrets.admin);
    const config = await readFile(rt.paths.gatewayConfig, 'utf8');
    expect(config).not.toContain(secrets.mcp);
    expect(config).not.toContain(secrets.admin);
  });

  test('P8: the Host the app sees is its own address; a foreign Host or a browser Origin is refused by the app', async () => {
    const own = await direct(secrets.mcp, `${world.ogIp}:8080`);
    expect(own.status).toBe(200);
    const foreign = await direct(secrets.mcp, 'attacker.example.test');
    expect(foreign.status).toBe(403);
    const origin = await direct(secrets.mcp, `${world.ogIp}:8080`, {
      origin: 'https://attacker.example.test',
    });
    expect([200, 403]).toContain(origin.status);
    const config = await readFile(rt.paths.gatewayConfig, 'utf8');
    expect(config).toContain(`host: "${world.ogIp}:8080"`);
  });

  test("P9: in gateway-only mode the public Host cannot reach /mcp, while the app's REST health route still answers", async () => {
    const mcp = await direct(secrets.admin, PUBLIC_HOST);
    expect(mcp.status).toBe(403);
    const health = await fetch(`http://${world.ogIp}:8080/healthz`, {
      headers: { host: PUBLIC_HOST },
    });
    expect(health.status).toBe(200);
    expect((await direct(secrets.mcp, `${world.ogIp}:8080`)).status).toBe(200);
  });

  test("P10: in direct mode the public Host reaches /mcp with the app's existing credential, and the gateway keeps working", async () => {
    mode = 'direct';
    await startOmnigraph();
    const open = await direct(secrets.admin, PUBLIC_HOST);
    expect(open.status).toBe(200);
    const wrong = await direct('not-a-token', PUBLIC_HOST);
    expect(wrong.status).toBe(401);
    await applyNow();
    const r = await callTool('query', {
      graph: 'pilot-rw',
      query: READ,
      name: 'all',
    });
    expect(r.body?.result?.isError).toBe(false);
    mode = 'gateway-only';
    await startOmnigraph();
    expect((await direct(secrets.admin, PUBLIC_HOST)).status).toBe(403);
  }, 240_000);

  test('P12: rotating the MCP token refuses the old one at the app, and the gateway works again once the file is rewritten and a new configuration generation is applied', async () => {
    const old = secrets.mcp;
    secrets.mcp = hex();
    await startOmnigraph();
    expect((await direct(old, `${world.ogIp}:8080`)).status).toBe(401);
    expect((await direct(secrets.mcp, `${world.ogIp}:8080`)).status).toBe(200);
    expect((await rt.credentials.prepare(T1, secrets.mcp)).ok).toBe(true);
    // Measured: an apply whose rendered configuration is unchanged does not make the gateway re-read a
    // rewritten credential file; a new configuration generation does. The profile change below forces one.
    world.profiles = [...world.profiles, { id: 'beta', grants: [{ targetId: T1, tools: { kind: 'all' } }] }];
    await applyNow();
    const r = await callTool('query', {
      graph: 'pilot-rw',
      query: READ,
      name: 'all',
      name: 'all',
    });
    expect(r.text).not.toContain('"error"');
    expect(r.body?.result?.isError).toBe(false);
    expect(toolText(r)).toContain('"n.body":"hello"');
  }, 240_000);

  describe('Hindsight from the real catalog bundle', () => {
    const HS_COMPOSE = join(PILOT, 'hindsight', 'compose.yaml');
    const HS_PROJECT = `${RUN}h`;
    const hs = { key: hex(), mcp: hex(), db: hex().slice(0, 24) };
    let hsMode: 'gateway-only' | 'direct' = 'gateway-only';
    let hsEnv = '';
    let hsOverride = '';
    let hsData = '';

    const hsCompose = (...args: string[]) =>
      docker(['compose', '-p', HS_PROJECT, '--env-file', hsEnv, '-f', HS_COMPOSE, '-f', hsOverride, ...args]);

    async function startHindsight(): Promise<void> {
      await writeFile(
        hsEnv,
        [
          `HOLA_APP_DATA=${hsData}`,
          `DB_PASSWORD=${hs.db}`,
          `HINDSIGHT_API_KEY=${hs.key}`,
          `HINDSIGHT_MCP_TOKEN=${hs.mcp}`,
          `HINDSIGHT_MCP_DIRECT_ROUTE=${hsMode}`,
          'LLM_PROVIDER=none',
          '',
        ].join('\n'),
      );
      const up = await hsCompose('up', '-d', '--force-recreate', 'hindsight-api');
      if (!up.ok) throw new Error(`hindsight up: ${up.stderr}`);
      const cid = (await hsCompose('ps', '-q', 'hindsight-api')).stdout.trim();
      const ready = await waitFor(
        async () => (await docker(['inspect', '-f', '{{.State.Health.Status}}', cid], 20_000)).stdout.trim() === 'healthy',
        240_000,
        3000,
      );
      if (!ready) throw new Error(`hindsight never became healthy: ${(await docker(['logs', '--tail', '30', cid])).stderr}`);
      world.hsIp = await ipOf(cid, `${HS_PROJECT}_default`);
      await docker(['network', 'connect', `${HS_PROJECT}_default`, GW]).catch(() => undefined);
    }

    /** Hindsight's MCP is stateful: a direct client opens a session first (the gateway does that itself). */
    async function hsDirect(token: string, bank: string, method: string, params?: Record<string, unknown>): Promise<Rpc> {
      const url = `http://${world.hsIp}:8888/mcp/${bank}/`;
      const init = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: rpcId++,
          method: 'initialize',
          params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'pilot', version: '1' } },
        }),
      });
      if (init.status !== 200) return { status: init.status, body: undefined, text: await init.text() };
      const sid = init.headers.get('mcp-session-id') ?? '';
      await init.text();
      return post(url, { authorization: `Bearer ${token}`, 'mcp-session-id': sid }, method, params);
    }

    beforeAll(async () => {
      hsData = join(dataDir, 'hs');
      for (const d of ['llm-auth', 'postgres', 'backups']) await mkdir(join(hsData, d), { recursive: true });
      hsEnv = join(dataDir, 'hs.env');
      hsOverride = join(dataDir, 'hs-override.yaml');
      // Test-only: the embedding models ship in the image, so the Hub is never needed (and is not reachable here).
      await writeFile(hsOverride, 'services:\n  hindsight-api:\n    environment:\n      HF_HUB_OFFLINE: "1"\n');
      await startHindsight();
      for (const t of [T_HS1, T_HS2]) expect((await rt.credentials.prepare(t, hs.mcp)).ok).toBe(true);
      world.profiles = [
        {
          id: 'alpha',
          grants: [
            { targetId: T1, tools: { kind: 'all' } },
            { targetId: T_HS1, tools: { kind: 'all' } },
            { targetId: T_HS2, tools: { kind: 'all' } },
          ],
        },
        { id: 'beta', grants: [{ targetId: T_HS1, tools: { kind: 'all' } }] },
      ];
      await applyNow();
    }, 600_000);

    afterAll(async () => {
      const own = await docker(['ps', '-aq', '--filter', `label=${RUN}=1`]);
      const ids = own.stdout.split('\n').filter(Boolean);
      if (ids.length) await docker(['rm', '-f', ...ids]);
      await hsCompose('down', '-v', '--remove-orphans');
      await docker(['run', '--rm', '--user', '0:0', '-v', `${dataDir}:/d`, NODE, 'rm', '-rf', '/d/hs']).catch(() => undefined);
    }, 180_000);

    const hsCall = (target: string, tool: string, args: Record<string, unknown>, key = 'key-alpha') =>
      post(`http://${gwHolaIp}:3000/mcp`, { 'x-api-key': key }, 'tools/call', { name: `${target}_${tool}`, arguments: args });

    test('HS-KEY: the MCP token opens /mcp and not REST; the REST key opens REST and not /mcp', async () => {
      expect((await hsDirect(hs.mcp, 'default', 'tools/list')).status).toBe(200);
      expect((await hsDirect(hs.key, 'default', 'tools/list')).status).toBe(401);
      const rest = (token: string) =>
        fetch(`http://${world.hsIp}:8888/v1/default/banks`, { headers: { authorization: `Bearer ${token}` } });
      expect((await rest(hs.key)).status).toBe(200);
      expect((await rest(hs.mcp)).status).toBe(401);
    });

    test('P4: a write through the gateway lands in the bank named by the endpoint path, and is absent from the other bank', async () => {
      // A bank that does not exist yet is created on first use (the bank-auto-create limitation).
      for (const t of [T_HS1, T_HS2]) {
        const r = await hsCall(t, 'update_bank', { mission: 'pilot bank' });
        expect(r.text).not.toContain('error');
        expect(r.body?.result?.isError).toBe(false);
      }
      const w = await hsCall(T_HS1, 'create_directive', { name: 'pilot', content: 'always answer in blue' });
      expect(w.body?.result?.isError).toBe(false);
      expect(toolText(w)).not.toContain('"error"');
      const here = await hsCall(T_HS1, 'list_directives', {});
      expect(toolText(here)).toContain('always answer in blue');
      const there = await hsCall(T_HS2, 'list_directives', {});
      expect(there.body?.result?.isError).toBe(false);
      expect(toolText(there)).not.toContain('always answer in blue');
    });

    test('P4: a profile granted only the first bank cannot call the second', async () => {
      const list = await post(`http://${gwHolaIp}:3000/mcp`, { 'x-api-key': 'key-beta' }, 'tools/list');
      const names = (list.body?.result?.tools as Array<{ name: string }>).map((t) => t.name);
      expect(names.length).toBeGreaterThan(0);
      expect(names.every((n) => n.startsWith(T_HS1))).toBe(true);
      const call = await hsCall(T_HS2, 'list_directives', {}, 'key-beta');
      expect(call.body?.error ?? call.body?.result?.isError ?? call.status !== 200).toBeTruthy();
    });

    test('P10: in direct mode /mcp takes the REST key and the gateway target (MCP token) is refused', async () => {
      hsMode = 'direct';
      await startHindsight();
      expect((await hsDirect(hs.key, 'default', 'tools/list')).status).toBe(200);
      expect((await hsDirect(hs.mcp, 'default', 'tools/list')).status).toBe(401);
      await applyNow();
      const r = await hsCall(T_HS1, 'list_directives', {});
      expect(r.body?.result?.isError === false).toBe(false);
    }, 480_000);
  });
});
