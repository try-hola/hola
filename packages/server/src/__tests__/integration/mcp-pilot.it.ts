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
 * Omnigraph and Hindsight (its API and database; LLM provider `none`, models offline) run here. P6 adds a
 * second Compose project of each app behind the same gateway.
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
import { anonymousVolumesOf, expectVolumesRemoved } from '../helpers/anonymous-volumes';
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
/** P6: the second Omnigraph and the second Hindsight deployment (same endpoint ids, other deployments). */
const T1B = 'ffffffffff';
const T_HS1B = 'gggggggggg';
const world = { profiles: [] as McpRenderProfile[], ogIp: '', hsIp: '', ogIpB: '', hsIpB: '' };

const fakeDeployments = {
  async mcpDesiredTargets(): Promise<McpDesiredTargets> {
    // [targetId, ip, path, endpointId, deployment]
    const rows: Array<[string, string, string, string, string]> = [[T1, world.ogIp, '/mcp', 'graphs', 'og-a']];
    if (world.hsIp)
      rows.push(
        [T_HS1, world.hsIp, '/mcp/default/', 'bank1', 'hs-a'],
        [T_HS2, world.hsIp, '/mcp/other/', 'bank2', 'hs-a'],
      );
    if (world.ogIpB) rows.push([T1B, world.ogIpB, '/mcp', 'graphs', 'og-b']);
    if (world.hsIpB) rows.push([T_HS1B, world.hsIpB, '/mcp/default/', 'bank1', 'hs-b']);
    return {
      targets: rows.map(([targetId, ip, path, endpointId, dep]) => ({
        targetId,
        ip,
        port: targetId === T1 || targetId === T1B ? 8080 : 8888,
        path,
        auth: 'bearer' as const,
        deploymentId: `${RUN}-${dep}`,
        endpointId,
      })),
      statuses: rows.map(([targetId, , , endpointId, dep]) => ({
        targetId,
        deploymentId: `${RUN}-${dep}`,
        endpointId,
        state: 'active' as const,
      })),
      deploymentIds: [...new Set(rows.map(([, , , , dep]) => `${RUN}-${dep}`))],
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
  const r = await docker(
    ['inspect', '-f', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, container],
    20_000,
  );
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

/** One Omnigraph deployment: its own Compose project, data root, env file and tokens. */
interface OgInstance {
  project: string;
  appData: string;
  envFile: string;
  secrets: { admin: string; mcp: string };
  mode: 'gateway-only' | 'direct';
}
/** The first instance; its fields are filled in `beforeAll` and its tokens/mode are the module-level ones. */
const ogA: OgInstance = {
  project: RUN,
  get appData() {
    return appData;
  },
  get envFile() {
    return envFile;
  },
  get secrets() {
    return secrets;
  },
  get mode() {
    return mode;
  },
} as OgInstance;

async function writeEnv(inst: OgInstance = ogA): Promise<void> {
  await writeFile(
    inst.envFile,
    [
      `HOLA_APP_DATA=${inst.appData}`,
      `HOLA_APP_HOST=${PUBLIC_HOST}`,
      `OMNIGRAPH_TOKEN=${inst.secrets.admin}`,
      `OMNIGRAPH_MCP_TOKEN=${inst.secrets.mcp}`,
      `OMNIGRAPH_MCP_DIRECT_ROUTE=${inst.mode}`,
      '',
    ].join('\n'),
  );
}

const composeOf =
  (inst: OgInstance) =>
  (...args: string[]) =>
    docker(['compose', '-p', inst.project, '--env-file', inst.envFile, '-f', COMPOSE, ...args]);
const compose = (...args: string[]) => composeOf(ogA)(...args);

/** (Re)creates the instance's server and returns its address on the instance's default network. */
async function startOmnigraph(inst: OgInstance = ogA): Promise<string> {
  await writeEnv(inst);
  const c = composeOf(inst);
  const up = await c('up', '-d', '--force-recreate', 'omnigraph');
  if (!up.ok) throw new Error(`compose up: ${up.stderr}`);
  const cid = (await c('ps', '-q', 'omnigraph')).stdout.trim();
  const ready = await waitFor(
    async () => (await docker(['inspect', '-f', '{{.State.Health.Status}}', cid], 20_000)).stdout.trim() === 'healthy',
    90_000,
  );
  if (!ready)
    throw new Error(`omnigraph never became healthy: ${(await docker(['logs', '--tail', '40', cid])).stderr}`);
  const ip = await ipOf(cid, `${inst.project}_default`);
  if (inst === ogA) world.ogIp = ip;
  return ip;
}

async function applyGraphs(inst: OgInstance = ogA): Promise<void> {
  await writeEnv(inst);
  const init = await composeOf(inst)('up', 'omnigraph-init');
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
    `${join(inst.appData, 'cluster')}:/var/lib/omnigraph/cluster`,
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
    `${join(inst.appData, 'cluster')}:/c`,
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

async function post(
  url: string,
  headers: Record<string, string>,
  method: string,
  params?: Record<string, unknown>,
): Promise<Rpc> {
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
const callTool = (tool: string, args: Record<string, unknown>) =>
  viaGateway('tools/call', { name: `${T1}_${tool}`, arguments: args });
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
      limits: { rateLimitPerMinute: 6000, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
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
    // Both the labelled containers and the Compose project's own, before anything removes them.
    const volumes = await anonymousVolumesOf([
      ...ids,
      ...(await compose('ps', '-aq')).stdout.split('\n').filter(Boolean),
    ]);
    if (ids.length) await docker(['rm', '-f', '-v', ...ids]);
    await compose('down', '-v', '--remove-orphans');
    await docker(['network', 'rm', HOLA]);
    for (const v of Object.values(VOL)) await docker(['volume', 'rm', '-f', v]);
    if (dataDir) {
      await docker(['run', '--rm', '--user', '0:0', '-v', `${dataDir}:/d`, NODE, 'rm', '-rf', '/d/app']).catch(
        () => undefined,
      );
      await rm(dataDir, { recursive: true, force: true });
    }
    await expectVolumesRemoved(volumes);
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
    expect(origin.status).toBe(403);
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

  test('P12: rotating the MCP token refuses the old one at the app, and the gateway continues with the new one once Hola rewrites its credential file (no restart, no profile change)', async () => {
    const old = secrets.mcp;
    secrets.mcp = hex();
    await startOmnigraph();
    expect((await direct(old, `${world.ogIp}:8080`)).status).toBe(401);
    expect((await direct(secrets.mcp, `${world.ogIp}:8080`)).status).toBe(200);
    // What Hola does on the redeploy: rewrite the target's credential file, then apply. The rendered
    // configuration names the file, not the value, so it may be unchanged; the gateway re-reads the file
    // itself (FR-053, hot rotation measured at ~0.4 s by mcp-gateway-auth.it.ts).
    expect((await rt.credentials.prepare(T1, secrets.mcp)).ok).toBe(true);
    const t0 = Date.now();
    await applyNow();
    let last: Rpc | undefined;
    const served = await waitFor(
      async () => {
        last = await callTool('query', { graph: 'pilot-rw', query: READ, name: 'all' });
        return last.body?.result?.isError === false && toolText(last).includes('"n.body":"hello"');
      },
      15_000,
      200,
    );
    console.info(`[mcp-pilot.it] Omnigraph rotation visible through the gateway after ${Date.now() - t0} ms`);
    expect({ served, text: served ? '' : last?.text }).toEqual({ served: true, text: '' });
  }, 240_000);

  describe('Hindsight from the real catalog bundle', () => {
    const HS_COMPOSE = join(PILOT, 'hindsight', 'compose.yaml');
    const HS_PROJECT = `${RUN}h`;
    /** One Hindsight deployment: its own Compose project, data root, env file and credentials. */
    interface HsInstance {
      project: string;
      data: string;
      env: string;
      creds: { key: string; mcp: string; db: string };
      mode: 'gateway-only' | 'direct';
    }
    const hsA: HsInstance = {
      project: HS_PROJECT,
      data: '',
      env: '',
      creds: { key: hex(), mcp: hex(), db: hex().slice(0, 24) },
      mode: 'gateway-only',
    };
    const hs = hsA.creds;
    let hsOverride = '';
    /** Every app network the gateway was connected to here: disconnected before the projects go down. */
    const joined = new Set<string>();

    const hsComposeOf =
      (inst: HsInstance) =>
      (...args: string[]) =>
        docker(['compose', '-p', inst.project, '--env-file', inst.env, '-f', HS_COMPOSE, '-f', hsOverride, ...args]);

    /** (Re)creates the instance's API and returns its address on the instance's default network. */
    async function startHindsight(inst: HsInstance = hsA): Promise<string> {
      for (const d of ['llm-auth', 'postgres', 'backups']) await mkdir(join(inst.data, d), { recursive: true });
      await writeFile(
        inst.env,
        [
          `HOLA_APP_DATA=${inst.data}`,
          `DB_PASSWORD=${inst.creds.db}`,
          `HINDSIGHT_API_KEY=${inst.creds.key}`,
          `HINDSIGHT_MCP_TOKEN=${inst.creds.mcp}`,
          `HINDSIGHT_MCP_DIRECT_ROUTE=${inst.mode}`,
          'LLM_PROVIDER=none',
          '',
        ].join('\n'),
      );
      const c = hsComposeOf(inst);
      const up = await c('up', '-d', '--force-recreate', 'hindsight-api');
      if (!up.ok) throw new Error(`hindsight up: ${up.stderr}`);
      const cid = (await c('ps', '-q', 'hindsight-api')).stdout.trim();
      const ready = await waitFor(
        async () =>
          (await docker(['inspect', '-f', '{{.State.Health.Status}}', cid], 20_000)).stdout.trim() === 'healthy',
        240_000,
        3000,
      );
      if (!ready)
        throw new Error(`hindsight never became healthy: ${(await docker(['logs', '--tail', '30', cid])).stderr}`);
      const net = `${inst.project}_default`;
      const ip = await ipOf(cid, net);
      if (!joined.has(net)) {
        await docker(['network', 'connect', net, GW]);
        joined.add(net);
      }
      if (inst === hsA) world.hsIp = ip;
      return ip;
    }

    /** Hindsight's MCP is stateful: a direct client opens a session first (the gateway does that itself). */
    async function hsDirect(
      token: string,
      bank: string,
      method: string,
      params?: Record<string, unknown>,
      ip = world.hsIp,
    ): Promise<Rpc> {
      const url = `http://${ip}:8888/mcp/${bank}/`;
      const init = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
        },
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
      hsA.data = join(dataDir, 'hs');
      hsA.env = join(dataDir, 'hs.env');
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

    let ogB: OgInstance | undefined;
    let hsB: HsInstance | undefined;

    afterAll(async () => {
      const own = await docker(['ps', '-aq', '--filter', `label=${RUN}=1`]);
      const ids = own.stdout.split('\n').filter(Boolean);
      const volumes = await anonymousVolumesOf(ids);
      for (const compose of [hsComposeOf(hsA), ...(hsB ? [hsComposeOf(hsB)] : []), ...(ogB ? [composeOf(ogB)] : [])])
        volumes.push(...(await anonymousVolumesOf((await compose('ps', '-aq')).stdout.split('\n').filter(Boolean))));
      if (ids.length) await docker(['rm', '-f', '-v', ...ids]);
      await hsComposeOf(hsA)('down', '-v', '--remove-orphans');
      if (hsB) await hsComposeOf(hsB)('down', '-v', '--remove-orphans');
      if (ogB) await composeOf(ogB)('down', '-v', '--remove-orphans');
      for (const d of ['hs', 'hs-b', 'app-b'])
        await docker(['run', '--rm', '--user', '0:0', '-v', `${dataDir}:/d`, NODE, 'rm', '-rf', `/d/${d}`]).catch(
          () => undefined,
        );
      await expectVolumesRemoved(volumes);
    }, 300_000);

    const hsCall = (target: string, tool: string, args: Record<string, unknown>, key = 'key-alpha') =>
      post(`http://${gwHolaIp}:3000/mcp`, { 'x-api-key': key }, 'tools/call', {
        name: `${target}_${tool}`,
        arguments: args,
      });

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

    test('P12: rotating the Hindsight MCP token refuses the old one at the app, and the gateway continues with the new one', async () => {
      const old = hs.mcp;
      hs.mcp = hex();
      await startHindsight();
      expect((await hsDirect(old, 'default', 'tools/list')).status).toBe(401);
      expect((await hsDirect(hs.mcp, 'default', 'tools/list')).status).toBe(200);
      // What Hola does on the redeploy: rewrite each target's credential file, then apply. No profile change.
      for (const t of [T_HS1, T_HS2]) expect((await rt.credentials.prepare(t, hs.mcp)).ok).toBe(true);
      const t0 = Date.now();
      await applyNow();
      let last: Rpc | undefined;
      const served = await waitFor(
        async () => {
          last = await hsCall(T_HS1, 'list_directives', {});
          return last.body?.result?.isError === false && toolText(last).includes('always answer in blue');
        },
        15_000,
        200,
      );
      console.info(`[mcp-pilot.it] Hindsight rotation visible through the gateway after ${Date.now() - t0} ms`);
      expect({ served, text: served ? '' : last?.text }).toEqual({ served: true, text: '' });
    }, 480_000);

    test('P6: a second deployment of each app joins the same gateway under its own target prefix and address', async () => {
      ogB = {
        project: `${RUN}o2`,
        appData: join(dataDir, 'app-b'),
        envFile: join(dataDir, 'app-b.env'),
        secrets: { admin: hex(), mcp: hex() },
        mode: 'gateway-only',
      };
      await mkdir(join(ogB.appData, 'cluster'), { recursive: true });
      await applyGraphs(ogB);
      world.ogIpB = await startOmnigraph(ogB);
      const ogNet = `${ogB.project}_default`;
      expect((await docker(['network', 'connect', ogNet, GW])).ok).toBe(true);
      joined.add(ogNet);
      hsB = {
        project: `${RUN}h2`,
        data: join(dataDir, 'hs-b'),
        env: join(dataDir, 'hs-b.env'),
        creds: { key: hex(), mcp: hex(), db: hex().slice(0, 24) },
        mode: 'gateway-only',
      };
      world.hsIpB = await startHindsight(hsB);
      expect((await rt.credentials.prepare(T1B, ogB.secrets.mcp)).ok).toBe(true);
      expect((await rt.credentials.prepare(T_HS1B, hsB.creds.mcp)).ok).toBe(true);
      world.profiles = [
        {
          id: 'alpha',
          grants: [T1, T_HS1, T_HS2, T1B, T_HS1B].map((targetId) => ({ targetId, tools: { kind: 'all' as const } })),
        },
        { id: 'beta', grants: [{ targetId: T_HS1, tools: { kind: 'all' } }] },
        // One profile per second instance: it reaches that deployment and nothing of the first one.
        {
          id: 'gamma',
          grants: [T1B, T_HS1B].map((targetId) => ({ targetId, tools: { kind: 'all' as const } })),
        },
      ];
      await applyNow();
      expect(gateway.status().state).toBe('healthy');

      const list = await viaGateway('tools/list');
      expect(list.status).toBe(200);
      const names = (list.body?.result?.tools as Array<{ name: string }>).map((t) => t.name);
      const under = (prefix: string) =>
        names
          .filter((n) => n.startsWith(`${prefix}_`))
          .map((n) => n.slice(prefix.length + 1))
          .sort();
      // Same server, same tool set, two namespaces: nothing collides and nothing is merged.
      expect(under(T1B).length).toBeGreaterThan(0);
      expect(under(T1B)).toEqual(under(T1));
      expect(under(T_HS1B).length).toBeGreaterThan(0);
      expect(under(T_HS1B)).toEqual(under(T_HS1));
      expect(new Set(names).size).toBe(names.length);
      const config = await readFile(rt.paths.gatewayConfig, 'utf8');
      expect(config).toContain(`host: "${world.ogIpB}:8080"`);
      expect(config).toContain(`host: "${world.hsIpB}:8888"`);
      expect(world.ogIpB).not.toBe(world.ogIp);
      expect(world.hsIpB).not.toBe(world.hsIp);
    }, 900_000);

    test('P6: each instance keeps its own data and accepts only its own MCP credential', async () => {
      // Omnigraph: the same graph name in two deployments is two graphs.
      const w = await hsCall(T1B, 'mutate', {
        graph: 'pilot-rw',
        query: WRITE,
        name: 'add_note',
        params: { s: 'b', b: 'only-in-b' },
      });
      expect(w.body?.result?.isError).toBe(false);
      expect(toolText(w)).toContain('"actor_id":"hola-mcp"');
      const readB = await hsCall(T1B, 'query', { graph: 'pilot-rw', query: READ, name: 'all' });
      expect(readB.body?.result?.isError).toBe(false);
      expect(toolText(readB)).toContain('"n.body":"only-in-b"');
      expect(toolText(readB)).not.toContain('"n.body":"hello"');
      const readA = await hsCall(T1, 'query', { graph: 'pilot-rw', query: READ, name: 'all' });
      expect(readA.body?.result?.isError).toBe(false);
      expect(toolText(readA)).toContain('"n.body":"hello"');
      expect(toolText(readA)).not.toContain('only-in-b');

      // Hindsight: the bank `default` of one deployment is not the bank `default` of the other.
      const mission = await hsCall(T_HS1B, 'update_bank', { mission: 'pilot bank b' });
      expect(mission.body?.result?.isError).toBe(false);
      const d = await hsCall(T_HS1B, 'create_directive', { name: 'pilot-b', content: 'only in instance b' });
      expect(d.body?.result?.isError).toBe(false);
      const inB = await hsCall(T_HS1B, 'list_directives', {});
      expect(inB.body?.result?.isError).toBe(false);
      expect(toolText(inB)).toContain('only in instance b');
      expect(toolText(inB)).not.toContain('always answer in blue');
      const inA = await hsCall(T_HS1, 'list_directives', {});
      expect(inA.body?.result?.isError).toBe(false);
      expect(toolText(inA)).toContain('always answer in blue');
      expect(toolText(inA)).not.toContain('only in instance b');

      // A profile granted one instance cannot reach the other: gamma holds only the second deployments,
      // beta only the first Hindsight's bank1.
      const gammaList = await post(`http://${gwHolaIp}:3000/mcp`, { 'x-api-key': 'key-gamma' }, 'tools/list');
      const gammaNames = (gammaList.body?.result?.tools as Array<{ name: string }>).map((t) => t.name);
      expect(gammaNames.length).toBeGreaterThan(0);
      expect(gammaNames.every((n) => n.startsWith(`${T1B}_`) || n.startsWith(`${T_HS1B}_`))).toBe(true);
      const refused = (r: Rpc) => Boolean(r.body?.error ?? r.body?.result?.isError ?? r.status !== 200);
      expect(refused(await hsCall(T1, 'query', { graph: 'pilot-rw', query: READ, name: 'all' }, 'key-gamma'))).toBe(
        true,
      );
      expect(refused(await hsCall(T_HS1, 'list_directives', {}, 'key-gamma'))).toBe(true);
      expect(refused(await hsCall(T1B, 'query', { graph: 'pilot-rw', query: READ, name: 'all' }, 'key-gamma'))).toBe(
        false,
      );
      expect(refused(await hsCall(T_HS1B, 'list_directives', {}, 'key-beta'))).toBe(true);
      expect(refused(await hsCall(T1B, 'query', { graph: 'pilot-rw', query: READ, name: 'all' }, 'key-beta'))).toBe(
        true,
      );

      // Each deployment's MCP token opens only that deployment.
      const ogDirect = (ip: string, token: string) =>
        post(`http://${ip}:8080/mcp`, { authorization: `Bearer ${token}`, host: `${ip}:8080` }, 'tools/list');
      expect((await ogDirect(world.ogIpB, ogB!.secrets.mcp)).status).toBe(200);
      expect((await ogDirect(world.ogIpB, secrets.mcp)).status).toBe(401);
      expect((await ogDirect(world.ogIp, ogB!.secrets.mcp)).status).toBe(401);
      expect((await hsDirect(hsB!.creds.mcp, 'default', 'tools/list', undefined, world.hsIpB)).status).toBe(200);
      expect((await hsDirect(hs.mcp, 'default', 'tools/list', undefined, world.hsIpB)).status).toBe(401);
      expect((await hsDirect(hsB!.creds.mcp, 'default', 'tools/list', undefined, world.hsIp)).status).toBe(401);
      // The gateway holds a separate file per target, each the deployment's own token.
      expect(await readFile(join(rt.paths.secretsDir, `${T1B}.token`), 'utf8')).toBe(ogB!.secrets.mcp);
      expect(await readFile(join(rt.paths.secretsDir, `${T_HS1B}.token`), 'utf8')).toBe(hsB!.creds.mcp);
    }, 240_000);

    test('P10: in direct mode /mcp takes the REST key and the gateway target (MCP token) is refused', async () => {
      hsA.mode = 'direct';
      await startHindsight();
      expect((await hsDirect(hs.key, 'default', 'tools/list')).status).toBe(200);
      expect((await hsDirect(hs.mcp, 'default', 'tools/list')).status).toBe(401);
      await applyNow();
      const r = await hsCall(T_HS1, 'list_directives', {});
      expect(r.body?.result?.isError === false).toBe(false);
    }, 480_000);
  });
});
