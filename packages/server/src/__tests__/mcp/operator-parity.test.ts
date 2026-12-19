/* eslint-disable @typescript-eslint/no-explicit-any -- the three channels exchange arbitrary JSON */
/**
 * One operator scenario through every surface (spec 002, slice 05, O1; M08 parity).
 *
 * The scenario: enable the provider; consent to one app endpoint; create two connection profiles with
 * exact tools; create two tokens; read client setup; read status; revoke a token; disable. It runs three
 * times, each on a fresh Mock runtime over the real deployment service:
 *   1. raw HTTP into the in-process server (`handleRequest`),
 *   2. `HolaSdk`,
 *   3. the `hola mcp …` command modules with an injected SDK.
 * What was persisted (the access document, the operator switch, the deployment's MCP records) must be equal
 * across the three, and so must the capability each mutating route asks of an administrator and of a
 * read-only principal.
 */
import { describe, expect, test } from 'bun:test';

import { HolaSdk } from '@hola/sdk';

import sequence from './fixtures/o1-request-sequence.json';

import { runMcp, type McpInjected, type McpOptions } from '../../../../cli/src/commands/mcp';
import { authorizeRequest, getRequiredCapability, principalHasCapability } from '../../middleware/auth';
import { READONLY_CAPABILITIES } from '../../services/auth/oidc-provider';
import { MockMcpGatewayService } from '../../services/core/mcp/gateway';
import { buildAccessParts } from '../../services/core/mcp/runtime-access';
import { MockMcpProviderSwitch, type McpSwitchFile } from '../../services/core/mcp/provider-switch';
import { createMockMcpRuntime } from '../../services/core/mcp/runtime';
import type { McpRuntime } from '../../services/core/mcp/types';
import { getServices } from '../../services/simple-factory';
import { makeMcpSystem, type McpSystem } from '../deployments/mcp-fixture';
import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';

const OFF: McpSwitchFile = { version: 1, enabled: false, changedAt: '2026-12-01T00:00:00Z', reason: 'operator' };
const ENV: NodeJS.ProcessEnv = { HOLA_AUTH_MODE: 'none', HOLA_MCP_DOMAIN: 'mcp.example.test' };

const ADMIN = { id: 'a', type: 'user' as const, name: 'Admin', roles: ['admin'], capabilities: ['*'] };
const READONLY = { id: 'u', type: 'user' as const, name: 'Viewer', roles: ['user'], capabilities: [...READONLY_CAPABILITIES] };

interface Request1 {
  method: string;
  path: string;
}

interface Channel {
  enable(): Promise<void>;
  consent(deploymentId: string): Promise<void>;
  createProfile(id: string, name: string): Promise<void>;
  grant(profile: string, deploymentId: string, endpointId: string, tools: string[]): Promise<void>;
  createToken(name: string, profile: string): Promise<{ id: string; token: string }>;
  clientSetup(): Promise<{ endpoint: string; configurations: string[] }>;
  status(): Promise<{ effective: string; profiles: number; activeTokens: number }>;
  revoke(tokenId: string): Promise<void>;
  disable(): Promise<void>;
}

interface World {
  rt: McpRuntime;
  sys: McpSystem;
  sw: MockMcpProviderSwitch;
  deploymentId: string;
  requests: Request1[];
  restore(): Promise<void>;
}

const KEYS = ['mcpRuntime', 'mcp', 'deployments'] as const;

async function freshWorld(): Promise<World> {
  await setupTestServer();
  const services = getServices() as unknown as Record<string, unknown>;
  const saved = Object.fromEntries(KEYS.map((k) => [k, services[k]]));
  const savedEnv: Record<string, string | undefined> = {};
  for (const key of new Set([...Object.keys(process.env).filter((k) => k.startsWith('HOLA_MCP_') || k === 'HOLA_AUTH_MODE'), ...Object.keys(ENV)])) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  Object.assign(process.env, ENV);

  const sw = new MockMcpProviderSwitch({ hostGate: true, file: OFF, env: ENV });
  const rt = createMockMcpRuntime({ enabled: true, providerSwitch: sw });
  rt.gateway = new MockMcpGatewayService();
  buildAccessParts(rt, rt.deps);
  const sys = await makeMcpSystem({ provider: true, runtime: rt });
  sys.platformUp();
  rt.bindDeployments(sys.deployments);
  sys.mcp.setOperatorSource(() => rt.providerSwitch);
  sys.mcp.setGatewaySource(() => rt.status().gateway);
  await rt.start();
  const installed = await sys.install('mcp-app');
  sys.serviceRunning(installed.deploymentId);
  services.mcpRuntime = rt;
  services.mcp = sys.mcp;
  services.deployments = sys.deployments;

  return {
    rt,
    sys,
    sw,
    deploymentId: installed.deploymentId,
    requests: [],
    async restore() {
      for (const k of KEYS) services[k] = saved[k];
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await sys.cleanup();
      await teardownTestServer();
    },
  };
}

/** `/api/mcp/tokens/abc/rotate` → `/api/mcp/tokens/:id/rotate`: the route a request used, without the ids. */
function templateOf(path: string, deploymentId: string): string {
  return path
    .split('?')[0]!
    .replace(deploymentId, ':deployment')
    .replace(/\/tokens\/[a-z2-7]{12}/, '/tokens/:id')
    .replace(/\/profiles\/(dev|ops)/, '/profiles/:id');
}

function recording(world: World): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), TEST_BASE_URL);
    world.requests.push({ method: init?.method ?? 'GET', path: url.pathname + url.search });
    return fetch(url, init);
  }) as typeof fetch;
}

async function targetIdOf(sdk: HolaSdk, deploymentId: string, endpointId: string): Promise<string> {
  const row = (await sdk.mcp.targets()).find((r) => r.deploymentId === deploymentId && r.endpointId === endpointId);
  if (!row?.targetId) throw new Error('the consented endpoint has no target id');
  return row.targetId;
}

const digestOf = (status: any) => ({ effective: String(status.effective), profiles: Number(status.counts?.profiles), activeTokens: Number(status.counts?.activeTokens) });
const setupDigest = (setup: any) => ({ endpoint: String(setup.endpoint), configurations: (setup.configurations as Array<{ id: string }>).map((c) => c.id) });

function rawChannel(world: World): Channel {
  const call = async (method: string, path: string, body?: unknown): Promise<any> => {
    world.requests.push({ method, path });
    const res = await fetch(`${TEST_BASE_URL}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (res.status >= 400) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
  return {
    enable: async () => void (await call('PUT', '/api/mcp/provider', { enabled: true })),
    consent: async (id) => void (await call('POST', `/api/deployments/${id}/grants`, { mcpConsents: ['notes'] })),
    createProfile: async (id, name) => void (await call('POST', '/api/mcp/profiles', { id, name })),
    grant: async (profile, deploymentId, endpointId, tools) => {
      const rows = await call('GET', '/api/mcp/targets');
      const row = rows.find((r: any) => r.deploymentId === deploymentId && r.endpointId === endpointId);
      await call('PUT', `/api/mcp/profiles/${profile}/grants`, { grants: [{ deploymentId, endpointId, targetId: row.targetId, tools: { kind: 'tools', names: tools } }] });
    },
    createToken: async (name, profile) => {
      const made = await call('POST', '/api/mcp/tokens', { name, profile });
      return { id: made.id, token: made.token };
    },
    clientSetup: async () => setupDigest(await call('GET', '/api/mcp/client-setup')),
    status: async () => digestOf(await call('GET', '/api/mcp/status')),
    revoke: async (id) => void (await call('DELETE', `/api/mcp/tokens/${id}`)),
    disable: async () => void (await call('PUT', '/api/mcp/provider', { enabled: false })),
  };
}

function sdkChannel(world: World): Channel {
  const sdk = new HolaSdk({ baseUrl: TEST_BASE_URL, token: 'test', fetchImpl: recording(world) });
  return {
    enable: async () => void (await sdk.mcp.setProvider({ enabled: true })),
    consent: async (id) => void (await sdk.deployments.grants.add(id, { mcpConsents: ['notes'] })),
    createProfile: async (id, name) => void (await sdk.mcp.profiles.create({ id, name })),
    grant: async (profile, deploymentId, endpointId, tools) => {
      const targetId = await targetIdOf(sdk, deploymentId, endpointId);
      await sdk.mcp.profiles.setGrants(profile, [{ deploymentId, endpointId, targetId, tools: { kind: 'tools', names: tools } }]);
    },
    createToken: async (name, profile) => {
      const made = await sdk.mcp.tokens.create({ name, profile });
      return { id: made.id, token: made.token };
    },
    clientSetup: async () => setupDigest(await sdk.mcp.clientSetup()),
    status: async () => digestOf(await sdk.mcp.status()),
    revoke: async (id) => void (await sdk.mcp.tokens.revoke(id)),
    disable: async () => void (await sdk.mcp.setProvider({ enabled: false })),
  };
}

function cliChannel(world: World): Channel {
  const sdk = new HolaSdk({ baseUrl: TEST_BASE_URL, token: 'test', fetchImpl: recording(world) });
  let sink: string[] = [];
  // The one-time token goes to its own sink, not to `console.log`.
  const injected: McpInjected = { sdk, isTTY: false, now: () => new Date('2026-12-19T00:00:00Z'), stdout: { write: async (text) => void sink.push(text.replace(/\n$/, '')) } };
  /** Run one command under `--json` and return the one document it printed on stdout. */
  const run = async (words: string[], opts: McpOptions = {}): Promise<any> => {
    const lines: string[] = [];
    sink = lines;
    const log = console.log;
    const err = console.error;
    // The in-process server logs through the same console; its one-line records are not the command's output.
    console.log = (...a: unknown[]) => {
      const line = a.map(String).join(' ');
      if (!line.startsWith('{"timestamp"')) lines.push(line);
    };
    console.error = () => undefined;
    process.exitCode = 0;
    try {
      await runMcp(words, { json: true, ...opts }, injected);
    } finally {
      console.log = log;
      console.error = err;
    }
    if (process.exitCode) {
      const failed = process.exitCode;
      process.exitCode = 0;
      throw new Error(`hola mcp ${words.join(' ')} failed (${failed}): ${lines.join('\n')}`);
    }
    return lines.length ? JSON.parse(lines.join('\n')) : undefined;
  };
  return {
    enable: async () => void (await run(['enable'])),
    consent: async (id) => void (await run(['target', 'enable', id, 'notes'], { noStream: true })),
    createProfile: async (id, name) => void (await run(['profile', 'create', id], { name })),
    grant: async (profile, deploymentId, endpointId, tools) => void (await run(['profile', 'grant', profile, `${deploymentId}/${endpointId}`], { tools: tools.join(',') })),
    createToken: async (name, profile) => {
      const made = await run(['token', 'create', name], { profile });
      return { id: made.id, token: made.token };
    },
    clientSetup: async () => setupDigest(await run(['client-setup'])),
    status: async () => digestOf(await run(['status'])),
    revoke: async (id) => void (await run(['token', 'revoke', id], { yes: true })),
    disable: async () => void (await run(['disable'], { yes: true })),
  };
}

interface Outcome {
  persisted: { access: unknown; switchWrites: unknown; deployment: unknown };
  reads: { setup: unknown; statusBeforeRevoke: unknown; statusAfterRevoke: unknown; statusAfterDisable: unknown };
  /** Per mutating route: what an administrator and a read-only principal are told. */
  authorization: Record<string, [string, string]>;
  tokens: string[];
  /** Every request the channel made, as `METHOD /route/:with/:ids`, in order. */
  requests: string[];
}

/** The same view of `access.json` on every channel: no ids, times, verifiers or secrets. */
function normalizeAccess(document: unknown): unknown {
  const drop = /(^id$|At$|^at$|verifier|hash|salt|^revision$|secret|^token$|^subject$|^epoch$|^deploymentId$|^targetId$)/i;
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([k]) => !drop.test(k))
          .map(([k, v]) => [k, walk(v)]),
      );
    }
    return value;
  };
  return walk(document);
}

async function scenario(make: (world: World) => Channel): Promise<Outcome> {
  const world = await freshWorld();
  try {
    const ch = make(world);
    await ch.enable();
    await ch.consent(world.deploymentId);
    await ch.createProfile('dev', 'Developers');
    await ch.createProfile('ops', 'Operations');
    await ch.grant('dev', world.deploymentId, 'notes', ['search']);
    await ch.grant('ops', world.deploymentId, 'notes', ['search', 'read']);
    const dev = await ch.createToken('dev-ci', 'dev');
    const ops = await ch.createToken('ops-ci', 'ops');
    const setup = await ch.clientSetup();
    const statusBeforeRevoke = await ch.status();
    await ch.revoke(dev.id);
    const statusAfterRevoke = await ch.status();
    await ch.disable();
    const statusAfterDisable = await ch.status();

    const accessFile = await readFileOf(world);
    const detail = await world.sys.deployments.getDeployment(world.deploymentId);
    const authorization: Record<string, [string, string]> = {};
    for (const r of world.requests) {
      if (r.method === 'GET') continue;
      const route = `${r.method} ${templateOf(r.path, world.deploymentId)}`;
      const capability = getRequiredCapability(r.path.split('?')[0]!, r.method);
      const has = principalHasCapability;
      authorization[route] = [authorizeRequest(ADMIN, capability, has), authorizeRequest(READONLY, capability, has)];
    }
    return {
      persisted: {
        access: normalizeAccess(JSON.parse(accessFile)),
        switchWrites: world.sw.writes.map((w) => Object.fromEntries(Object.entries(w).filter(([k]) => k !== 'changedAt'))),
        deployment: {
          mcpEnabled: detail.mcpEnabled,
          consents: (detail.mcpConsents ?? []).map((c) => ({ endpointId: c.endpointId, snapshot: c.snapshot })),
          history: (detail.grantHistory ?? []).map((h) => [h.action, h.grant]),
          participation: detail.contracts?.mcp?.participation,
        },
      },
      reads: { setup, statusBeforeRevoke, statusAfterRevoke, statusAfterDisable },
      authorization,
      tokens: [dev.token, ops.token],
      requests: world.requests.map((r) => `${r.method} ${templateOf(r.path, world.deploymentId)}`),
    };
  } finally {
    await world.restore();
  }
}

async function readFileOf(world: World): Promise<string> {
  const text = await world.rt.files.read(world.rt.paths.access);
  if (text === undefined || text === null) throw new Error('access.json was not written');
  return text;
}

let outcomes: Record<'http' | 'sdk' | 'cli', Outcome> | undefined;

describe('one scenario, three channels (O1)', () => {
  test('raw HTTP, the SDK and the CLI leave the same persisted state', async () => {
    outcomes = {
      http: await scenario(rawChannel),
      sdk: await scenario(sdkChannel),
      cli: await scenario(cliChannel),
    };
    // Sanity: the scenario really did something, so equality below is not equality of nothing.
    const http = outcomes.http;
    const access = http.persisted.access as any;
    expect(JSON.stringify(access)).toContain('search');
    expect(http.persisted.deployment).toMatchObject({ mcpEnabled: true });
    expect(http.reads.statusBeforeRevoke).toMatchObject({ effective: 'on', profiles: 2, activeTokens: 2 });
    expect(http.reads.statusAfterRevoke).toMatchObject({ effective: 'on', activeTokens: 1 });
    expect(http.reads.statusAfterDisable).toMatchObject({ effective: 'off' });
    expect((http.reads.setup as any).configurations).toEqual(['streamable-http-bearer', 'streamable-http-x-api-key']);

    for (const channel of ['sdk', 'cli'] as const) {
      expect(outcomes[channel].persisted, `${channel} persisted state`).toEqual(http.persisted);
      expect(outcomes[channel].reads, `${channel} reads`).toEqual(http.reads);
    }
  }, 120_000);

  test('every channel asks the same capability of an administrator and of a read-only principal', () => {
    expect(outcomes).toBeDefined();
    const { http, sdk, cli } = outcomes!;
    expect(Object.keys(http.authorization).length).toBeGreaterThan(5);
    expect(sdk.authorization).toEqual(http.authorization);
    expect(cli.authorization).toEqual(http.authorization);
    for (const [route, [admin, readonly]] of Object.entries(http.authorization)) {
      expect(admin, `${route} for an administrator`).toBe('allow');
      expect(readonly, `${route} for a read-only principal`).toBe('missing-capability');
    }
  });

  test('the requests of the raw HTTP and SDK paths are the shared O1 sequence the web page is held to', () => {
    for (const channel of ['http', 'sdk'] as const) {
      const made = outcomes![channel].requests;
      expect(made.filter((r) => !r.startsWith('GET ')), `${channel} mutations`).toEqual(sequence.mutations);
      expect([...new Set(made.filter((r) => r.startsWith('GET ')))].sort(), `${channel} reads`).toEqual(sequence.reads);
    }
  });

  test('a token is shown once: no channel left a token value in the persisted state', () => {
    for (const channel of Object.values(outcomes!)) {
      const persisted = JSON.stringify(channel.persisted);
      for (const token of channel.tokens) expect(persisted).not.toContain(token);
    }
  });
});
