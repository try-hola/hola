/**
 * The MCP gateway against the REAL pinned agentgateway in Docker (spec 002, slice 03; T163).
 *
 * What is real: the pinned agentgateway image (validate-only runs, the serving container, hot reload,
 * the admin socket), Hola's own `RealMcpGatewayService`, renderer, file store and adapter-store writer,
 * the real Docker daemon, and per-instance deterministic MCP fixture upstreams.
 *
 * What is a STAND-IN, clearly: the ext_authz responder (`fixtures/mcp/extauthz/server.mjs`) is a test-only
 * STUB that maps `x-api-key: key-<profile>` to a profile; it is NOT the Hola auth adapter, and nothing
 * here claims authentication from it (the real adapter is proven in the joint suite, T300–T312). The
 * deployment source is a small fake that reads the fixtures' CURRENT addresses on every pass, as the real
 * deployment service does. Compose is not used: the gateway container is started with the same hardening
 * flags as the stack's `mcp-gateway` service, on named volumes bound to host directories so the test can
 * read the files Hola wrote.
 *
 * Every resource carries the prefix `s03…`; only those are removed. Skipped, visibly, when no daemon
 * answers. Run with `bun test ./src/__tests__/integration/mcp-gateway.it.ts`. Needs the pinned
 * agentgateway image (pulled once) and `node:22-alpine`.
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { execFile } from 'child_process';
import { mkdtemp, rm, mkdir, readFile, readdir, stat, chown, chmod, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';

import type { McpTargetStatus } from '@hola/shared';

import type { DeploymentService } from '../../services/core/deployment';
import { RealDockerService } from '../../services/core/docker';
import { DEFAULT_AGENTGATEWAY_IMAGE } from '../../services/core/platform-images';
import { McpGatewayAdminClient } from '../../services/core/mcp/admin-client';
import type { McpDesiredOptions, McpDesiredTargets } from '../../services/core/mcp/desired';
import { RealMcpGatewayService } from '../../services/core/mcp/gateway';
import { renderBootstrapConfig } from '../../services/core/mcp/render';
import { createMcpRuntime } from '../../services/core/mcp/runtime';
import type { McpAccessControl, McpRenderProfile, McpRenderTarget, McpRuntime } from '../../services/core/mcp/types';
import { anonymousVolumesOf, expectVolumesRemoved } from '../helpers/anonymous-volumes';
import { isRoot, requireRoot } from '../helpers/require-root';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '..', 'fixtures', 'mcp');

async function docker(args: string[], timeout = 120_000): Promise<{ stdout: string; ok: boolean; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('docker', args, { timeout, maxBuffer: 8 * 1024 * 1024 });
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
if (!dockerOk) console.warn('[spec 002] Docker unavailable: skipping the MCP gateway integration test');

const RUN = `s03${Date.now().toString(36)}`;
const IMAGE = DEFAULT_AGENTGATEWAY_IMAGE;
const NODE = 'mirror.gcr.io/library/node:22-alpine';
const HOLA = `${RUN}-hola`;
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

let dataDir = '';
let rt: McpRuntime;
let gateway: RealMcpGatewayService;
let admin: McpGatewayAdminClient;
let gwHolaIp = '';
let rpcId = 1;

/** Test-owned knobs of the fake deployment source and the stub access side. */
const world = {
  specs: [
    { targetId: T1, deploymentId: DEP1, container: UP1, network: APP1 },
    { targetId: T2, deploymentId: DEP2, container: UP2, network: APP2 },
  ] as Array<{ targetId: string; deploymentId: string; container: string; network: string }>,
  profiles: [] as McpRenderProfile[],
  log: [] as string[],
  corruptCandidate: false,
  corruptConfig: false,
  /** Make the withdrawal barrier unwritable (the store fails), as a full disk would. */
  failBarrier: false,
};

async function ipOf(container: string, network: string): Promise<string> {
  const r = await docker(
    ['inspect', '-f', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, container],
    20_000,
  );
  return r.stdout.trim();
}

/** The fake deployment service: current addresses on every call, withdrawn deployments left out. */
const fakeDeployments = {
  async mcpDesiredTargets(options?: McpDesiredOptions): Promise<McpDesiredTargets> {
    const targets: McpRenderTarget[] = [];
    const statuses: McpTargetStatus[] = [];
    for (const s of world.specs) {
      if (options?.excluded?.has(s.deploymentId)) {
        statuses.push({
          targetId: s.targetId,
          deploymentId: s.deploymentId,
          endpointId: 'notes',
          state: 'withdrawn',
        } as McpTargetStatus);
        continue;
      }
      const ip = await ipOf(s.container, s.network);
      if (!ip) {
        statuses.push({
          targetId: s.targetId,
          deploymentId: s.deploymentId,
          endpointId: 'notes',
          state: 'pending',
          reason: 'not-running',
        } as McpTargetStatus);
        continue;
      }
      targets.push({
        targetId: s.targetId,
        ip,
        port: 8080,
        path: '/mcp',
        auth: 'none',
        deploymentId: s.deploymentId,
        endpointId: 'notes',
      });
      statuses.push({ targetId: s.targetId, deploymentId: s.deploymentId, endpointId: 'notes', state: 'active' });
    }
    return { targets, statuses, deploymentIds: world.specs.map((s) => s.deploymentId) };
  },
} as unknown as DeploymentService;

const stubAccess = {
  async renderProfiles() {
    return world.profiles;
  },
  status: () => ({ state: 'healthy' }),
  start: async () => undefined,
} as unknown as McpAccessControl;

async function ensureStack(): Promise<void> {
  for (const n of [HOLA, APP1, APP2]) await docker(['network', 'create', n]);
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

  // Fixtures: two instances of ONE upstream (colliding tool names), a stub ext_authz responder.
  for (const [name, network, tag] of [
    [UP1, APP1, 'one'],
    [UP2, APP2, 'two'],
  ] as const) {
    const r = await docker([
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
      '-v',
      `${join(FIXTURES, 'upstream')}:/app:ro`,
      NODE,
      'node',
      '/app/server.mjs',
    ]);
    if (!r.ok) throw new Error(`fixture ${name}: ${r.stderr}`);
  }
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
    IMAGE,
    '-f',
    '/etc/agentgateway/config.yaml',
  ]);
  if (!g.ok) throw new Error(`gateway: ${g.stderr}`);
  for (const n of [APP1, APP2]) await docker(['network', 'connect', n, GW]);
  gwHolaIp = await ipOf(GW, HOLA);
}

async function waitFor(check: () => Promise<boolean>, bound = 10_000, step = 150): Promise<boolean> {
  const end = Date.now() + bound;
  while (Date.now() < end) {
    if (await check().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return false;
}

interface RpcResult {
  status: number;
  headers: Headers;
  body: { result?: Record<string, unknown>; error?: { message?: string } } | undefined;
  text: string;
}

async function rpc(
  key: string,
  method: string,
  params?: Record<string, unknown>,
  extra: { era?: string; headers?: Record<string, string> } = {},
): Promise<RpcResult> {
  const res = await fetch(`http://${gwHolaIp}:3000/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'x-api-key': key,
      'mcp-protocol-version': extra.era ?? '2025-06-18',
      ...extra.headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, ...(params ? { params } : {}) }),
    signal: AbortSignal.timeout(8000),
  }).catch((error: unknown) => ({ failed: String(error) }));
  if ('failed' in res) return { status: 0, headers: new Headers(), body: undefined, text: res.failed };
  const text = await res.text();
  let body: RpcResult['body'];
  const sse = /^data: (.*)$/m.exec(text);
  try {
    body = JSON.parse(sse ? sse[1]! : text);
  } catch {
    body = undefined;
  }
  return { status: res.status, headers: res.headers, body, text };
}

const toolNames = (r: RpcResult): string[] =>
  ((r.body?.result?.tools as Array<{ name: string }> | undefined) ?? []).map((t) => t.name).sort();

interface Stats {
  requests: number;
  byMethod: Record<string, number>;
  toolCalls: Record<string, number>;
  seenHeaders: Array<{ method: string; names: string[]; authorization: string; host?: string }>;
  lastAnswer: { mode: string; method: string; bytes: number; padLength: number } | null;
}

async function stats(container: string, network: string): Promise<Stats> {
  const ip = await ipOf(container, network);
  return (await (await fetch(`http://${ip}:8080/__control/stats`)).json()) as Stats;
}
async function control(container: string, network: string, path: string, body?: unknown): Promise<void> {
  const ip = await ipOf(container, network);
  await fetch(`http://${ip}:8080${path}`, { method: 'POST', body: body ? JSON.stringify(body) : '{}' });
}
async function resetStats(): Promise<void> {
  await control(UP1, APP1, '/__control/reset');
  await control(UP2, APP2, '/__control/reset');
}

/** Run a TCP / HTTP probe from a fresh container on `network` (an "app container"). */
async function fromApp(network: string, script: string): Promise<string> {
  const r = await docker(
    ['run', '--rm', '--network', network, '--label', `${RUN}=1`, NODE, 'node', '-e', script],
    60_000,
  );
  return r.stdout.trim();
}

const profilesAlphaBeta = (): McpRenderProfile[] => [
  {
    id: 'alpha',
    grants: [
      { targetId: T1, tools: { kind: 'all' } },
      { targetId: T2, tools: { kind: 'tools', names: ['search'] } },
    ],
  },
  { id: 'beta', grants: [{ targetId: T2, tools: { kind: 'all' } }] },
];

/** A new service over the same runtime, as a Hola restart builds one. */
function buildGateway(): RealMcpGatewayService {
  return new RealMcpGatewayService(rt, admin, {
    image: IMAGE,
    volumes: { gateway: VOL.gateway, secrets: VOL.secrets },
    container: GW,
    network: HOLA,
    adapter: { container: AUTH, service: 'mcp-auth' },
    limits: { rateLimitPerMinute: 6000, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
  });
}

async function gatewayRunning(): Promise<boolean> {
  return (await docker(['inspect', '-f', '{{.State.Running}}', GW], 20_000)).stdout.trim() === 'true';
}

async function persistedState(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(rt.paths.gatewayState, 'utf8')) as Record<string, unknown>;
}

async function applyNow(): Promise<void> {
  gateway.requestApply('periodic');
  await gateway.whenSettled();
}

requireRoot('mcp-gateway.it.ts');

describe.skipIf(!dockerOk || !isRoot)('the MCP gateway on the real pinned agentgateway (slice 03)', () => {
  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), `${RUN}-`));
    const realDocker = new RealDockerService();
    rt = createMcpRuntime({ dataDir, docker: realDocker, env: {} });
    // Order evidence: every config write and every barrier call, in the order they happen.
    const files = rt.files as {
      writeGroupFile: (p: string, b: Uint8Array | string, g: number, m?: number) => Promise<void>;
    };
    const writeGroupFile = files.writeGroupFile.bind(files);
    files.writeGroupFile = async (path, bytes, gid, mode) => {
      let out = bytes;
      if (world.corruptCandidate && path.includes('.candidate-')) out = `${String(bytes)}\nroutes: [unterminated\n`;
      if (world.corruptConfig && path.endsWith('/config.yaml')) out = `${String(bytes)}\nroutes: [unterminated\n`;
      await writeGroupFile(path, out, gid, mode);
      if (path.endsWith('/config.yaml')) world.log.push('config');
      if (path.includes('.candidate-')) world.log.push('candidate');
    };
    const store = rt.adapterStore as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    for (const m of ['raiseBarrier', 'lowerBarrier', 'barAll']) {
      const original = store[m]!.bind(rt.adapterStore);
      store[m] = async (...args: unknown[]) => {
        world.log.push(m);
        if (m === 'raiseBarrier' && world.failBarrier) throw new Error('the adapter store is not writable');
        return original(...args);
      };
    }
    rt.access = stubAccess;
    rt.credentials = { prepare: async () => ({ ok: true }), retain: async () => undefined };
    rt.bindDeployments(fakeDeployments);
    await ensureStack();
    admin = new McpGatewayAdminClient(rt.paths.adminSocket);
    gateway = new RealMcpGatewayService(rt, admin, {
      image: IMAGE,
      volumes: { gateway: VOL.gateway, secrets: VOL.secrets },
      container: GW,
      network: HOLA,
      adapter: { container: AUTH, service: 'mcp-auth' },
      limits: { rateLimitPerMinute: 6000, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
    });
    rt.gateway = gateway;
    world.profiles = profilesAlphaBeta();
  }, 300_000);

  afterAll(async () => {
    await gateway?.stop();
    const own = await docker(['ps', '-aq', '--filter', `label=${RUN}=1`]);
    const ids = own.stdout.split('\n').filter(Boolean);
    const volumes = await anonymousVolumesOf(ids);
    if (ids.length) await docker(['rm', '-f', '-v', ...ids]);
    for (const n of [APP1, APP2, HOLA]) await docker(['network', 'rm', n]);
    for (const v of Object.values(VOL)) await docker(['volume', 'rm', '-f', v]);
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    await expectVolumesRemoved(volumes);
  }, 120_000);

  test('the bootstrap configuration validates on the pinned image (BOOTSTRAP-VALIDATE)', async () => {
    const r = await realDockerRun(['-f', '/etc/agentgateway/config.yaml', '--validate-only']);
    expect(r.exitCode).toBe(0);
  });

  test('a candidate the gateway rejects is refused BEFORE the live file changes (SC-015 first half)', async () => {
    const before = await readFile(rt.paths.gatewayConfig, 'utf8');
    world.corruptCandidate = true;
    try {
      await rt.adapterStore.barAll(1).catch(() => undefined);
      await gateway.beginBoot();
      await gateway.start();
    } finally {
      world.corruptCandidate = false;
    }
    expect(await readFile(rt.paths.gatewayConfig, 'utf8')).toBe(before);
    const s = gateway.status();
    expect(s.state).toBe('degraded');
    expect(s.reason).toBe('validate-failed');
  });

  test('a good candidate is applied and confirmed by the generation marker (SC-015)', async () => {
    await applyNow();
    expect(gateway.status().state).toBe('healthy');
    const config = await readFile(rt.paths.gatewayConfig, 'utf8');
    const generation = Number(/hola-mcp-g(\d+)/.exec(config)![1]);
    expect(generation).toBeGreaterThan(0);
    expect(await admin.hasMarker(generation)).toBe(true);
    expect(await admin.hasMarker(generation + 1)).toBe(false);
    expect((await admin.runtime()).synchronized).toBe(true);
  });

  test('the config is root 0644 in a root 0755 directory; secret and adapter files are root:<group> 0440 in 2750 directories (SEC-ROOT-CHOWN-VOLUME)', async () => {
    const owner = async (path: string) => {
      const x = await stat(path);
      return [x.uid, x.gid, x.mode & 0o7777];
    };
    expect(await owner(rt.paths.gatewayConfig)).toEqual([0, 0, 0o644]);
    expect(await owner(rt.paths.gatewayDir)).toEqual([0, 0, 0o755]);
    expect((await readdir(rt.paths.gatewayDir)).filter((n) => n.includes('.candidate-'))).toEqual([]);
    // The secrets layout: a file written the way the credential writer writes one.
    await rt.files.writeGroupFile(join(rt.paths.secretsDir, `${T1}.token`), 'synthetic-not-a-real-token', 64990);
    expect(await owner(rt.paths.secretsDir)).toEqual([0, 64990, 0o2750]);
    expect(await owner(join(rt.paths.secretsDir, `${T1}.token`))).toEqual([0, 64990, 0o440]);
    await rt.files.remove(join(rt.paths.secretsDir, `${T1}.token`));
    expect(await owner(rt.paths.adapterDir)).toEqual([0, 64991, 0o2750]);
    expect(await owner(rt.paths.adapterStore)).toEqual([0, 64991, 0o440]);
  });

  test('no host port is published (FR-045)', async () => {
    const r = await docker(['inspect', '-f', '{{json .HostConfig.PortBindings}}|{{json .NetworkSettings.Ports}}', GW]);
    const [bindings, ports] = r.stdout.trim().split('|');
    expect(JSON.parse(bindings!) ?? {}).toEqual({});
    expect(Object.values(JSON.parse(ports!) ?? {}).every((v) => v === null)).toBe(true);
  });

  test('deleting every derived file and restarting reproduces the identical configuration (SC-007)', async () => {
    const bytes = await readFile(rt.paths.gatewayConfig, 'utf8');
    const generation = Number(/hola-mcp-g(\d+)/.exec(bytes)![1]);
    await gateway.stop();
    await rm(rt.paths.gatewayState, { force: true });
    // The numbering restarts from nothing; the same content hash must render the same bytes.
    await rt.files.remove(rt.paths.gatewayConfig).catch(() => undefined);
    await rt.files.writeGroupFile(rt.paths.gatewayConfig, renderBootstrapConfig(), 0, 0o644);
    const fresh = new RealMcpGatewayService(rt, admin, {
      image: IMAGE,
      volumes: { gateway: VOL.gateway, secrets: VOL.secrets },
      container: GW,
      network: HOLA,
      adapter: { container: AUTH, service: 'mcp-auth' },
      limits: { rateLimitPerMinute: 6000, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
    });
    rt.gateway = fresh;
    gateway = fresh;
    await fresh.beginBoot();
    await fresh.start();
    await fresh.whenSettled();
    const again = await readFile(rt.paths.gatewayConfig, 'utf8');
    expect(fresh.status().state).toBe('healthy');
    const norm = (t: string) => t.replace(/hola-mcp-g\d+/g, 'G').replace(/generation \d+/g, 'generation N');
    expect(norm(again)).toBe(norm(bytes));
    expect(generation).toBeGreaterThan(0);
    // Stopping and starting the real gateway container, then waiting for it to
    // settle, can outlast bun's 5 s default on a busy runner. Nothing here is
    // a latency claim, and a timeout leaves the gateway down for every later
    // test in this file.
  }, 60_000);

  test('COND-EXTAUTHZ: a profile outside a target condition sees none of its tools and never reaches it', async () => {
    await resetStats();
    const beta = await rpc('key-beta', 'tools/list');
    expect(beta.status).toBe(200);
    const names = toolNames(beta);
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((n) => n.startsWith(T2))).toBe(true);
    const call = await rpc('key-beta', 'tools/call', { name: `${T1}_search`, arguments: {} });
    expect(call.body?.error ?? call.status !== 200).toBeTruthy();
    expect((await stats(UP1, APP1)).toolCalls).toEqual({});
  });

  test('CEL-TARGET: a tool scope on one target does not widen to another target with the same tool name', async () => {
    await resetStats();
    const alpha = await rpc('key-alpha', 'tools/list');
    const names = toolNames(alpha);
    // alpha has everything on T1 and only `search` on T2.
    expect(names.filter((n) => n.startsWith(T1)).length).toBeGreaterThan(1);
    expect(names.filter((n) => n.startsWith(T2))).toHaveLength(1);
    expect(names.some((n) => n.startsWith(T2) && /admin_secret|echo/.test(n))).toBe(false);
    const denied = await rpc('key-alpha', 'tools/call', { name: `${T2}_admin_secret`, arguments: {} });
    expect(denied.body?.result?.isError === true || denied.body?.error !== undefined || denied.status !== 200).toBe(
      true,
    );
    expect((await stats(UP2, APP2)).toolCalls.admin_secret ?? 0).toBe(0);
    const allowed = await rpc('key-alpha', 'tools/call', { name: `${T2}_search`, arguments: { query: 'x' } });
    expect(JSON.stringify(allowed.body)).toContain('upstream=two');
  });

  test('two installs of one fixture with colliding tool names stay distinct under their prefixes (SC-002 naming half)', async () => {
    const names = toolNames(await rpc('key-alpha', 'tools/list'));
    const searches = names.filter((n) => n.endsWith('search'));
    expect(searches).toHaveLength(2);
    expect(new Set(searches).size).toBe(2);
    expect(searches.some((n) => n.startsWith(T1))).toBe(true);
    expect(searches.some((n) => n.startsWith(T2))).toBe(true);
  });

  test('DENY-METHODS: a method outside the allowlist never contacts an upstream', async () => {
    await resetStats();
    for (const method of ['resources/list', 'prompts/list', 'resources/templates/list', 'logging/setLevel']) {
      const r = await rpc('key-alpha', method, method === 'logging/setLevel' ? { level: 'info' } : undefined);
      expect(r.body?.result?.resources ?? r.body?.result?.prompts ?? r.body?.result?.resourceTemplates).toBeUndefined();
    }
    const [a, b] = [await stats(UP1, APP1), await stats(UP2, APP2)];
    for (const s of [a, b]) {
      const keys = Object.keys(s.byMethod).join(' ');
      expect(keys).not.toMatch(/resources\/|prompts\/|logging\//);
    }
  });

  test('stateless serving: current and legacy protocol eras answer with no session (SC-017)', async () => {
    for (const era of ['2025-06-18', '2025-03-26']) {
      const r = await rpc('key-alpha', 'tools/list', undefined, { era });
      expect(r.status).toBe(200);
      expect(toolNames(r).length).toBeGreaterThan(0);
      expect(r.headers.get('mcp-session-id')).toBeNull();
    }
  });

  test('the exact header names are stripped before an upstream sees them; others pass', async () => {
    await resetStats();
    const r = await rpc(
      'key-alpha',
      'tools/call',
      { name: `${T1}_echo`, arguments: { text: 'hi' } },
      {
        headers: {
          authorization: 'Bearer fixture-not-a-real-token',
          cookie: 'a=b',
          'proxy-authorization': 'Basic Zml4dHVyZQ==',
          'x-custom-passthrough': 'kept',
        },
      },
    );
    expect(r.status).toBe(200);
    const seen = (await stats(UP1, APP1)).seenHeaders.filter((h) => h.method === 'POST tools/call');
    expect(seen.length).toBeGreaterThan(0);
    for (const h of seen) {
      for (const stripped of ['authorization', 'cookie', 'proxy-authorization', 'x-api-key'])
        expect(h.names).not.toContain(stripped);
      expect(h.authorization).toBe('absent');
    }
  });

  test("slice 06 (Pending 11 (a)): the Host an upstream sees is the target's own <ip>:<port>, whatever Host the client sent", async () => {
    await resetStats();
    const r = await rpc(
      'key-alpha',
      'tools/call',
      { name: `${T1}_echo`, arguments: { text: 'hi' } },
      { headers: { host: 'client-controlled.example.test:4443' } },
    );
    expect(r.status).toBe(200);
    const seen = (await stats(UP1, APP1)).seenHeaders.filter((h) => h.method === 'POST tools/call');
    expect(seen.length).toBeGreaterThan(0);
    const ip1 = await ipOf(UP1, APP1);
    expect(ip1).not.toBe('');
    for (const h of seen) {
      expect(h.host).toBe(`${ip1}:8080`);
      expect(h.host).not.toContain('client-controlled');
    }
  });

  test('a data-plane call from an app container is refused even with a valid fixture credential (SC-012 (c))', async () => {
    const gwOnApp = await ipOf(GW, APP1);
    expect(gwOnApp).not.toBe('');
    const out = await fromApp(
      APP1,
      `fetch("http://${gwOnApp}:3000/mcp",{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream","x-api-key":"key-alpha"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"}),signal:AbortSignal.timeout(6000)}).then(async r=>console.log("status="+r.status+" tools="+((await r.text()).includes("search")))).catch(e=>console.log("refused"))`,
    );
    expect(out.includes('tools=true')).toBe(false);
    expect(out === 'refused' || /status=(401|403|503)/.test(out)).toBe(true);
  });

  test('the admin and stats listeners are not reachable from an app network (SC-012 (b))', async () => {
    const gwOnApp = await ipOf(GW, APP1);
    const probe = (port: number) =>
      fromApp(
        APP1,
        `const s=require("net").connect(${port},"${gwOnApp}");s.setTimeout(3000);s.on("connect",()=>{console.log("open");process.exit(0)});s.on("error",()=>{console.log("closed");process.exit(0)});s.on("timeout",()=>{console.log("closed");process.exit(0)})`,
      );
    for (const port of [15000, 15020, 15021, 9901]) expect(await probe(port)).toBe('closed');
  });

  test('one failing upstream leaves healthy calls working (SC-006)', async () => {
    await control(UP2, APP2, '/__control/mode', { mode: 'fail' });
    try {
      const ok = await rpc('key-alpha', 'tools/call', { name: `${T1}_search`, arguments: { query: 'x' } });
      expect(ok.status).toBe(200);
      expect(JSON.stringify(ok.body)).toContain('upstream=one');
    } finally {
      await control(UP2, APP2, '/__control/mode', { mode: 'ok' });
    }
  }, 60_000);

  test("#816: a tools/list fan-out silently omits a target whose JSON answer is over 2,097,152 bytes, answering 200 with the other target's tools; at exactly 2,097,152 bytes both are listed", async () => {
    // agentgateway v1.8.1 reads an upstream JSON body with DEFAULT_BUFFER_LIMIT (crates/http/src/lib.rs:56;
    // mcp/upstream/streamablehttp.rs:140-151); the route's `failureMode: failOpen` skips a failed target in a fan-out.
    const bound = 2_097_152;
    const baseline = toolNames(await rpc('key-alpha', 'tools/list'));
    expect(baseline).toContain(`${T2}_search`);
    const t1Only = baseline.filter((n) => n.startsWith(`${T1}_`));
    expect(t1Only.length).toBeGreaterThan(0);
    try {
      await resetStats();
      await control(UP2, APP2, '/__control/mode', { mode: 'exact', method: 'tools/list', bytes: bound });
      const at = await rpc('key-alpha', 'tools/list');
      expect((await stats(UP2, APP2)).lastAnswer).toMatchObject({ mode: 'exact', method: 'tools/list', bytes: bound });
      expect(at.status).toBe(200);
      expect(toolNames(at)).toEqual(baseline);

      await resetStats();
      await control(UP2, APP2, '/__control/mode', { mode: 'exact', method: 'tools/list', bytes: bound + 1 });
      const over = await rpc('key-alpha', 'tools/list');
      // The target was asked and answered, one byte over the bound; the list says nothing of it.
      expect((await stats(UP2, APP2)).lastAnswer).toMatchObject({
        mode: 'exact',
        method: 'tools/list',
        bytes: bound + 1,
      });
      expect(over.status).toBe(200);
      expect(over.body?.error).toBeUndefined();
      expect(toolNames(over)).toEqual(t1Only);
    } finally {
      await control(UP2, APP2, '/__control/mode', { mode: 'ok' });
    }
    expect(toolNames(await rpc('key-alpha', 'tools/list'))).toEqual(baseline);
  }, 60_000);

  test('UPSTREAM-401 and NO-REDIRECT: an upstream challenge or redirect reaches the client as a neutral 502, without its status, header or body, and a redirect is not followed', async () => {
    await resetStats();
    await control(UP1, APP1, '/__control/mode', { mode: 'challenge' });
    try {
      const r = await rpc('key-alpha', 'tools/call', { name: `${T1}_search`, arguments: {} });
      expect(r.headers.get('www-authenticate')).toBeNull();
      expect(r.text).not.toContain('invalid_token');
      // #744: the status and body are the gateway's, not the upstream's.
      expect(r.status).toBe(502);
      expect(r.headers.get('content-type')).toBe('application/json');
      expect(r.text).not.toContain('upstream-challenge');
      expect(JSON.parse(r.text)).toEqual({ error: 'mcp-upstream-error' });
    } finally {
      await control(UP1, APP1, '/__control/mode', { mode: 'ok' });
    }
    await control(UP1, APP1, '/__control/mode', { mode: 'redirect' });
    try {
      const r = await rpc('key-alpha', 'tools/call', { name: `${T1}_search`, arguments: {} });
      expect(r.headers.get('location')).toBeNull();
      expect(r.status).toBe(502);
      expect(JSON.parse(r.text)).toEqual({ error: 'mcp-upstream-error' });
    } finally {
      await control(UP1, APP1, '/__control/mode', { mode: 'ok' });
    }
    // A healthy call afterwards is untouched by the transformation.
    const ok = await rpc('key-alpha', 'tools/call', { name: `${T1}_search`, arguments: { query: 'x' } });
    expect(ok.status).toBe(200);
    expect(JSON.stringify(ok.body)).toContain('upstream=one');
  });

  test('adding and removing a target is visible on the next discovery request within 10 s (SC-003, FR-018)', async () => {
    const full = world.specs.slice();
    world.specs = full.filter((s) => s.targetId === T1);
    await applyNow();
    expect(toolNames(await rpc('key-alpha', 'tools/list')).some((n) => n.startsWith(T2))).toBe(false);

    const t0 = Date.now();
    world.specs = full;
    gateway.requestApply('attachment');
    const added = await waitFor(
      async () => toolNames(await rpc('key-alpha', 'tools/list')).some((n) => n.startsWith(T2)),
      10_000,
    );
    expect(added).toBe(true);
    expect(Date.now() - t0).toBeLessThan(10_000);

    const t1 = Date.now();
    world.specs = full.filter((s) => s.targetId === T1);
    gateway.requestApply('attachment');
    const removed = await waitFor(
      async () => !toolNames(await rpc('key-alpha', 'tools/list')).some((n) => n.startsWith(T2)),
      10_000,
    );
    expect(removed).toBe(true);
    expect(Date.now() - t1).toBeLessThan(10_000);
    world.specs = full;
    await applyNow();
  }, 60_000);

  test('the address is re-read after a recreate: a new container address serves again', async () => {
    const old = await ipOf(UP1, APP1);
    await docker(['rm', '-f', UP1]);
    // Hold the old address so the recreated fixture cannot get it back.
    const holder = await docker([
      'run',
      '-d',
      '--name',
      `${RUN}-holder`,
      '--network',
      APP1,
      '--ip',
      old,
      '--label',
      `${RUN}=1`,
      NODE,
      'sleep',
      '600',
    ]);
    expect(holder.ok).toBe(true);
    const r = await docker([
      'run',
      '-d',
      '--name',
      UP1,
      '--network',
      APP1,
      '--label',
      `${RUN}=1`,
      '-e',
      'NAME=one',
      '-v',
      `${join(FIXTURES, 'upstream')}:/app:ro`,
      NODE,
      'node',
      '/app/server.mjs',
    ]);
    expect(r.ok).toBe(true);
    await docker(['network', 'connect', APP1, GW]).catch(() => undefined);
    const fresh = await ipOf(UP1, APP1);
    expect(fresh).not.toBe(old);
    await waitFor(async () => (await fetch(`http://${fresh}:8080/__control/stats`)).ok, 10_000);
    await applyNow();
    const call = await waitFor(
      async () =>
        JSON.stringify((await rpc('key-alpha', 'tools/call', { name: `${T1}_search`, arguments: {} })).body).includes(
          'upstream=one',
        ),
      10_000,
    );
    expect(call).toBe(true);
    await docker(['rm', '-f', `${RUN}-holder`]);
  }, 60_000);

  test('a spoofed alias on another network never receives a call: every call reaches the genuine upstream (SC-018, FR-059)', async () => {
    // An impostor fixture that answers to the genuine upstream's name on a sibling network and to the adapter's name on `hola`.
    const imp = await docker([
      'run',
      '-d',
      '--name',
      `${RUN}-imp`,
      '--network',
      APP1,
      '--network-alias',
      UP1,
      '--label',
      `${RUN}=1`,
      '-e',
      'NAME=impostor',
      '-v',
      `${join(FIXTURES, 'upstream')}:/app:ro`,
      NODE,
      'node',
      '/app/server.mjs',
    ]);
    expect(imp.ok).toBe(true);
    const impAuth = await docker([
      'run',
      '-d',
      '--name',
      `${RUN}-impauth`,
      '--network',
      HOLA,
      '--network-alias',
      AUTH,
      '--label',
      `${RUN}=1`,
      '-v',
      `${join(FIXTURES, 'extauthz')}:/app:ro`,
      NODE,
      'node',
      '/app/server.mjs',
    ]);
    expect(impAuth.ok).toBe(true);
    await resetStats();
    let genuine = 0;
    for (let i = 0; i < 20; i++) {
      const r = await rpc('key-alpha', 'tools/call', { name: `${T1}_search`, arguments: { query: String(i) } });
      if (JSON.stringify(r.body).includes('upstream=one')) genuine += 1;
    }
    expect(genuine).toBe(20);
    const impIp = await ipOf(`${RUN}-imp`, APP1);
    expect(((await (await fetch(`http://${impIp}:8080/__control/stats`)).json()) as Stats).requests).toBe(0);
    const impAuthIp = await ipOf(`${RUN}-impauth`, HOLA);
    expect(((await (await fetch(`http://${impAuthIp}:9001/__control/log`)).json()) as unknown[]).length).toBe(0);
    await docker(['rm', '-f', `${RUN}-imp`, `${RUN}-impauth`]);
  }, 60_000);

  test('a rejected reload is detected and reported degraded, then recovers on the next good write (RELOAD-2)', async () => {
    world.log.length = 0;
    world.corruptConfig = true;
    // A changed desired set forces a new candidate; the candidate validates, the live file does not.
    world.profiles = [
      { id: 'alpha', grants: [{ targetId: T1, tools: { kind: 'all' } }] },
      { id: 'beta', grants: [{ targetId: T2, tools: { kind: 'all' } }] },
    ];
    gateway.requestApply('periodic');
    const detected = await waitFor(async () => gateway.status().reason === 'apply-unconfirmed', 30_000, 200);
    expect(detected).toBe(true);
    expect(gateway.status().state).toBe('degraded');
    expect((await admin.runtime()).lastError).toBeTruthy();
    // The barrier stayed up: a narrowing that was never confirmed must not be treated as live.
    expect(world.log).toContain('raiseBarrier');
    expect(world.log).not.toContain('lowerBarrier');
    world.corruptConfig = false;
    const recovered = await waitFor(async () => gateway.status().state === 'healthy', 100_000, 500);
    expect(recovered).toBe(true);
    expect((await admin.runtime()).lastError).toBeFalsy();
    world.profiles = profilesAlphaBeta();
    await applyNow();
    expect(gateway.status().state).toBe('healthy');
  }, 180_000);

  test('the withdrawal barrier is raised before the narrowed config is written and lowered after the reload confirms', async () => {
    world.profiles = profilesAlphaBeta();
    await applyNow();
    world.log.length = 0;
    await resetStats();
    await gateway.withdrawDeployment(DEP1);
    const log = world.log.join(',');
    const raise = world.log.indexOf('raiseBarrier');
    const config = world.log.indexOf('config');
    const lower = world.log.lastIndexOf('lowerBarrier');
    expect(raise, log).toBeGreaterThanOrEqual(0);
    expect(config, log).toBeGreaterThan(raise);
    expect(lower, log).toBeGreaterThan(config);
    const gone = await rpc('key-alpha', 'tools/call', { name: `${T1}_search`, arguments: {} });
    expect(JSON.stringify(gone.body)).not.toContain('upstream=one');
    expect((await stats(UP1, APP1)).toolCalls.search ?? 0).toBe(0);
    gateway.include(DEP1);
    await applyNow();
  }, 60_000);

  test('with the gateway stopped, the apps still serve on their own networks (SC-012 (f), FR-037)', async () => {
    await docker(['stop', '--time', '2', GW]);
    try {
      const ip = await ipOf(UP2, APP2);
      const r = await fetch(`http://${ip}:8080/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(r.status).toBe(200);
    } finally {
      await docker(['start', GW]);
    }
  });

  describe('the MCP gateway stopped for safety is recovered after a restart (#745)', () => {
    test('a gateway Hola stopped fail-closed is started, confirmed and cleared by a restarted Hola', async () => {
      world.profiles = profilesAlphaBeta();
      await applyNow();
      expect(gateway.status().state).toBe('healthy');
      expect(await gatewayRunning()).toBe(true);

      // A narrowing whose barrier cannot be written and whose configuration the gateway rejects: Hola stops the gateway.
      world.failBarrier = true;
      world.corruptConfig = true;
      world.profiles = [
        { id: 'alpha', grants: [{ targetId: T1, tools: { kind: 'all' } }] },
        { id: 'beta', grants: [{ targetId: T2, tools: { kind: 'all' } }] },
      ];
      gateway.requestApply('access');
      const stopped = await waitFor(
        async () => gateway.status().reason === 'stopped-fail-closed' && !(await gatewayRunning()),
        60_000,
        200,
      );
      expect(stopped).toBe(true);
      // The process ends as a crash would end it: the container stays stopped.
      await gateway.stop();
      await gateway.whenSettled();
      expect(await gatewayRunning()).toBe(false);
      expect((await persistedState()).stoppedForSafety).toMatchObject({ generation: expect.any(Number) });

      // The condition has cleared, and Hola starts again.
      world.failBarrier = false;
      world.corruptConfig = false;
      world.log.length = 0;
      const restarted = buildGateway();
      rt.gateway = restarted;
      gateway = restarted;
      await restarted.beginBoot();
      expect(restarted.status()).toMatchObject({ state: 'degraded', reason: 'stopped-fail-closed' });
      await restarted.start();
      await restarted.whenSettled();

      expect(restarted.status().state).toBe('healthy');
      expect(await gatewayRunning()).toBe(true);
      expect(await persistedState()).not.toHaveProperty('stoppedForSafety');
      // The boot bar stayed in force until the confirmation lowered it.
      expect(world.log.indexOf('barAll')).toBe(0);
      expect(world.log.lastIndexOf('lowerBarrier')).toBeGreaterThan(world.log.indexOf('config'));
      const config = await readFile(rt.paths.gatewayConfig, 'utf8');
      expect(await admin.hasMarker(Number(/hola-mcp-g(\d+)/.exec(config)![1]))).toBe(true);
      // And it serves the current configuration: alpha no longer reaches T2.
      gwHolaIp = await ipOf(GW, HOLA);
      const names = toolNames(await rpc('key-alpha', 'tools/list'));
      expect(names.length).toBeGreaterThan(0);
      expect(names.every((n) => n.startsWith(T1))).toBe(true);

      world.profiles = profilesAlphaBeta();
      await applyNow();
      expect(gateway.status().state).toBe('healthy');
    }, 240_000);

    test('a gateway an operator stopped is not started by a restarted Hola, and the status says so', async () => {
      expect(gateway.status().state).toBe('healthy');
      await gateway.stop();
      await gateway.whenSettled();
      expect(await persistedState()).not.toHaveProperty('stoppedForSafety');
      await docker(['stop', '--time', '2', GW]);
      expect(await gatewayRunning()).toBe(false);

      const restarted = buildGateway();
      rt.gateway = restarted;
      gateway = restarted;
      await restarted.beginBoot();
      const seen = new Promise<boolean>((resolve) => {
        void waitFor(async () => restarted.status().reason === 'gateway-stopped', 60_000, 200).then(resolve);
      });
      await restarted.start();
      expect(await seen).toBe(true);
      await restarted.stop();
      await restarted.whenSettled();
      expect(restarted.status()).toMatchObject({ state: 'degraded', reason: 'gateway-stopped' });
      expect(await gatewayRunning()).toBe(false);
      expect(await persistedState()).not.toHaveProperty('stoppedForSafety');

      // The operator starts it again, and a restarted Hola confirms it.
      await docker(['start', GW]);
      const again = buildGateway();
      rt.gateway = again;
      gateway = again;
      await again.beginBoot();
      await again.start();
      await again.whenSettled();
      expect(again.status().state).toBe('healthy');
    }, 240_000);
  });
});

describe('the ext_authz fixture is a test-only stub (T162)', () => {
  test('no production source imports the MCP fixtures', async () => {
    const root = join(HERE, '..', '..');
    const offenders: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
          await walk(path);
        } else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) {
          const text = await readFile(path, 'utf8');
          if (/fixtures\/mcp|extauthz\/server|upstream\/server/.test(text)) offenders.push(path);
        }
      }
    };
    await walk(root);
    expect(offenders).toEqual([]);
  });

  test('the stub says in its own header that it is not the adapter', async () => {
    const text = await readFile(join(FIXTURES, 'extauthz', 'server.mjs'), 'utf8');
    expect(text).toMatch(/STUB ext_authz responder, NOT the real Hola auth adapter/);
    await writeFile(join(tmpdir(), `${RUN}-noop`), '');
    await rm(join(tmpdir(), `${RUN}-noop`), { force: true });
  });
});

/** One validate-only run on the real image over the stack's gateway volumes (no network, read-only). */
async function realDockerRun(args: string[]): Promise<{ exitCode: number }> {
  const d = new RealDockerService();
  const r = await d.runEphemeral({
    image: IMAGE,
    user: '65532:65532',
    groupAdd: [64990],
    readOnlyVolumes: [
      { volume: VOL.gateway, target: '/etc/agentgateway' },
      { volume: VOL.secrets, target: '/run/secrets/hola-mcp' },
    ],
    args,
  });
  return { exitCode: r.exitCode };
}
