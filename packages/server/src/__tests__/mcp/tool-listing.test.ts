/**
 * The operator's tool listing (spec 002, slice 05, D05-6): one bounded `initialize` + paginated `tools/list`
 * against the gateway with the operator's own credential, which is used in memory and dropped.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { McpAccessError } from '../../services/core/mcp/access-store';
import { MockMcpToolObservations } from '../../services/core/mcp/tool-observations';
import { allToolsTargetsOf, grantedToolsOf } from '../../services/core/mcp/runtime-listing';
import { RealMcpToolListing, type McpListingBounds } from '../../services/core/mcp/tool-listing';

const TOKEN = `hola_mcp_aaaaaaaaaaaa_${'B'.repeat(43)}`;
const JWT = `${'e'.repeat(20)}.${Buffer.from(JSON.stringify({ sub: '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f' })).toString('base64url')}.${'s'.repeat(20)}`;
const A = 'abcdefghij';
const B = 'bcdefghijk';
const TARGETS = [
  { targetId: A, deploymentId: 'dep1', endpointId: 'notes' },
  { targetId: B, deploymentId: 'dep2', endpointId: 'files' },
];

interface Fake {
  url: string;
  requests: { method?: string; auth: string | null; cursor?: string }[];
  stop(): void;
}

type Responder = (body: { method?: string; params?: { cursor?: string } }, auth: string | null) => Response | undefined;

function fakeGateway(
  pages: string[][],
  opts: { respond?: Responder; sse?: boolean; protocolVersion?: string } = {},
): Fake {
  const requests: Fake['requests'] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const auth = req.headers.get('authorization');
      const body = (await req.json()) as { id?: number; method?: string; params?: { cursor?: string } };
      requests.push({ method: body.method, auth, cursor: body.params?.cursor });
      const custom = opts.respond?.(body, auth);
      if (custom) return custom;
      const reply = (result: unknown): Response => {
        const payload = JSON.stringify({ jsonrpc: '2.0', id: body.id, result });
        return opts.sse
          ? new Response(`event: message\ndata: ${payload}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
          : new Response(payload, { headers: { 'content-type': 'application/json' } });
      };
      if (body.method === 'initialize')
        return reply({
          protocolVersion: opts.protocolVersion ?? '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake', version: '1' },
        });
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (body.method === 'tools/list') {
        const index = body.params?.cursor ? Number(body.params.cursor) : 0;
        const names = pages[index] ?? [];
        return reply({
          tools: names.map((name) => ({ name, inputSchema: { type: 'object' } })),
          ...(index + 1 < pages.length ? { nextCursor: String(index + 1) } : {}),
        });
      }
      return new Response('{}', { status: 400 });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/mcp`, requests, stop: () => void server.stop(true) };
}

let fake: Fake | undefined;
let lines: string[];
let spy: ReturnType<typeof spyOn>;
beforeEach(() => {
  lines = [];
  spy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')));
});
afterEach(() => {
  spy.mockRestore();
  fake?.stop();
  fake = undefined;
});

function listing(
  url: string,
  over: Partial<McpListingBounds> = {},
  extra: {
    profileOf?: (credential: string) => Promise<string | undefined>;
    allToolsTargetsOf?: (profile: string) => Promise<ReadonlySet<string>>;
    grantedToolsOf?: (profile: string) => Promise<ReadonlyMap<string, readonly string[]>>;
    observations?: MockMcpToolObservations;
  } = {},
) {
  const observations = extra.observations ?? new MockMcpToolObservations();
  const client = new RealMcpToolListing({
    endpoint: async () => ({ ok: true, url }),
    observations,
    profileOf: extra.profileOf ?? (async () => undefined),
    ...(extra.allToolsTargetsOf ? { allToolsTargetsOf: extra.allToolsTargetsOf } : {}),
    ...(extra.grantedToolsOf ? { grantedToolsOf: extra.grantedToolsOf } : {}),
    generation: () => 7,
    now: () => new Date('2026-12-19T10:00:00Z'),
    bounds: over,
  });
  return { client, observations };
}

describe('a complete listing', () => {
  test('initialize, initialized, then paginated tools/list, each with the credential as a Bearer token', async () => {
    fake = fakeGateway([[`${A}_search`, `${A}_read`], [`${B}_list`]]);
    const { client } = listing(fake.url);
    const result = await client.list({ credential: TOKEN, targets: TARGETS });
    expect(fake.requests.map((r) => r.method)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'tools/list',
    ]);
    expect(fake.requests.every((r) => r.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(fake.requests[3]!.cursor).toBe('1');
    expect(result).toMatchObject({
      listedAt: '2026-12-19T10:00:00.000Z',
      generation: 7,
      protocolVersion: '2025-11-25',
      unmatched: 0,
      notCovered: [],
      truncated: false,
    });
    expect(result.targets).toEqual([
      {
        targetId: A,
        deploymentId: 'dep1',
        endpointId: 'notes',
        tools: [
          { name: 'search', publicName: `${A}_search`, long: false },
          { name: 'read', publicName: `${A}_read`, long: false },
        ],
      },
      {
        targetId: B,
        deploymentId: 'dep2',
        endpointId: 'files',
        tools: [{ name: 'list', publicName: `${B}_list`, long: false }],
      },
    ]);
  });

  test('a streamed (event-stream) answer reads the same', async () => {
    fake = fakeGateway([[`${A}_search`]], { sse: true });
    const result = await listing(fake.url).client.list({ credential: TOKEN, targets: TARGETS });
    expect(result.targets[0]!.tools.map((t) => t.name)).toEqual(['search']);
  });

  test('a public name over 64 characters is flagged long', async () => {
    const long = 'x'.repeat(60);
    fake = fakeGateway([[`${A}_${long}`, `${A}_short`]]);
    const result = await listing(fake.url).client.list({ credential: TOKEN, targets: TARGETS });
    expect(result.targets[0]!.tools.map((t) => t.long)).toEqual([true, false]);
  });

  test('names with no known target prefix are counted, never stored; a target the listing did not see is not covered', async () => {
    fake = fakeGateway([[`${A}_search`, 'zzzzzzzzzz_other', 'noprefix']]);
    const { client, observations } = listing(fake.url);
    const result = await client.list({ credential: TOKEN, targets: TARGETS });
    expect(result.unmatched).toBe(2);
    expect(result.notCovered).toEqual([B]);
    expect(JSON.stringify(observations.observations())).not.toContain('other');
    expect(observations.observations().targets.map((t) => t.targetId)).toEqual([A]);
  });

  test('the profile label is resolved from the credential and recorded with the observation; the credential is not', async () => {
    fake = fakeGateway([[`${A}_search`]]);
    const { client, observations } = listing(
      fake.url,
      {},
      { profileOf: async (c) => (c === TOKEN ? 'dev' : undefined) },
    );
    const result = await client.list({ credential: TOKEN, targets: TARGETS });
    expect(result.profile).toBe('dev');
    expect(observations.observations().targets[0]).toMatchObject({
      targetId: A,
      names: ['search'],
      profile: 'dev',
      generation: 7,
    });
    expect(JSON.stringify(observations.observations())).not.toContain(TOKEN);
  });

  test('a listing by a profile with exact tools on a target adds what it saw; it never narrows a fuller view', async () => {
    const observations = new MockMcpToolObservations();
    const OPS = `hola_mcp_cccccccccccc_${'C'.repeat(43)}`;
    const profileOf = async (c: string) => (c === OPS ? 'ops' : c === TOKEN ? 'dev' : undefined);
    const allToolsTargetsOf = async (p: string) => new Set(p === 'ops' ? [A] : []);
    // ops holds all tools on A: its listing is the full view and sets the baseline it acknowledges.
    fake = fakeGateway([[`${A}_search`, `${A}_delete`]]);
    await listing(fake.url, {}, { profileOf, allToolsTargetsOf, observations }).client.list({
      credential: OPS,
      targets: TARGETS,
    });
    fake.stop();
    await observations.acknowledge('ops', [{ targetId: A, acknowledgedAt: '2026-12-19T10:00:00Z' }]);
    // The app adds `purge`; dev, whose grant on A is ['search'], lists and sees only `search`.
    fake = fakeGateway([[`${A}_search`]]);
    await listing(fake.url, {}, { profileOf, allToolsTargetsOf, observations }).client.list({
      credential: TOKEN,
      targets: TARGETS,
    });
    expect(observations.observations().targets[0]).toMatchObject({
      targetId: A,
      names: ['search', 'delete'],
      profile: 'ops',
    });
    fake.stop();
    // ops lists again and sees `purge`: the review shows it, and a full view drops what is gone.
    fake = fakeGateway([[`${A}_search`, `${A}_purge`]]);
    await listing(fake.url, {}, { profileOf, allToolsTargetsOf, observations }).client.list({
      credential: OPS,
      targets: TARGETS,
    });
    expect(observations.observations().targets[0]).toMatchObject({
      targetId: A,
      names: ['search', 'purge'],
      profile: 'ops',
    });
    expect(observations.observations().reviews).toEqual([
      expect.objectContaining({ profile: 'ops', targetId: A, added: ['purge'] }),
    ]);
  });

  test('a tool the app removed leaves the picker when a profile granted it by name lists again, with no full view anywhere (#763)', async () => {
    const observations = new MockMcpToolObservations();
    const profileOf = async () => 'dev';
    const grantedToolsOf = async () => new Map([[A, ['search', 'delete']]]);
    fake = fakeGateway([[`${A}_search`, `${A}_delete`]]);
    await listing(fake.url, {}, { profileOf, grantedToolsOf, observations }).client.list({
      credential: TOKEN,
      targets: TARGETS,
    });
    expect(observations.observations().targets[0]!.names).toEqual(['search', 'delete']);
    fake.stop();
    // The app drops `delete`; nobody holds all tools on A.
    fake = fakeGateway([[`${A}_search`]]);
    await listing(fake.url, {}, { profileOf, grantedToolsOf, observations }).client.list({
      credential: TOKEN,
      targets: TARGETS,
    });
    expect(observations.observations().targets[0]!.names).toEqual(['search']);
  });

  test('a truncated listing removes nothing, even a granted name it did not reach', async () => {
    const observations = new MockMcpToolObservations();
    await observations.record({
      generation: 1,
      observedAt: '2026-12-19T09:00:00Z',
      targets: [{ targetId: A, names: ['a', 'b'] }],
    });
    fake = fakeGateway([[`${A}_a`], [`${A}_b`]]);
    const { client } = listing(
      fake.url,
      { maxPages: 1 },
      { profileOf: async () => 'dev', grantedToolsOf: async () => new Map([[A, ['a', 'b']]]), observations },
    );
    expect((await client.list({ credential: TOKEN, targets: TARGETS })).truncated).toBe(true);
    expect(observations.observations().targets[0]!.names).toEqual(['a', 'b']);
  });

  test('the runtime reads the exact names a profile holds per target, never an all-tools grant', async () => {
    const grants = [
      {
        deploymentId: 'dep1',
        endpointId: 'notes',
        targetId: A,
        tools: { kind: 'all', acknowledgedAt: '2026-12-19T10:00:00Z' },
      },
      { deploymentId: 'dep2', endpointId: 'files', targetId: B, tools: { kind: 'tools', names: ['list', 'read'] } },
    ];
    const rt = { access: { listProfiles: async () => [{ id: 'ops', name: 'Ops', grants }] } } as never;
    expect([...(await grantedToolsOf(rt, 'ops'))]).toEqual([[B, ['list', 'read']]]);
    expect([...(await grantedToolsOf(rt, 'dev'))]).toEqual([]);
  });

  test('the runtime counts a view as full only on the targets the listing profile holds all tools on', async () => {
    const grants = [
      {
        deploymentId: 'dep1',
        endpointId: 'notes',
        targetId: A,
        tools: { kind: 'all', acknowledgedAt: '2026-12-19T10:00:00Z' },
      },
      { deploymentId: 'dep2', endpointId: 'files', targetId: B, tools: { kind: 'tools', names: ['list'] } },
    ];
    const rt = { access: { listProfiles: async () => [{ id: 'ops', name: 'Ops', grants }] } } as never;
    expect([...(await allToolsTargetsOf(rt, 'ops'))]).toEqual([A]);
    expect([...(await allToolsTargetsOf(rt, 'dev'))]).toEqual([]);
  });

  test('a truncated listing is never a full view, even for an all-tools profile', async () => {
    const observations = new MockMcpToolObservations();
    await observations.record({
      generation: 1,
      observedAt: '2026-12-19T09:00:00Z',
      targets: [{ targetId: A, names: ['a', 'b', 'c'], complete: true }],
    });
    fake = fakeGateway([[`${A}_a`], [`${A}_d`]]);
    const { client } = listing(
      fake.url,
      { maxPages: 1 },
      { profileOf: async () => 'ops', allToolsTargetsOf: async () => new Set([A]), observations },
    );
    expect((await client.list({ credential: TOKEN, targets: TARGETS })).truncated).toBe(true);
    expect(observations.observations().targets[0]!.names).toEqual(['a', 'b', 'c']);
  });

  test('a JWT-shaped credential is accepted too', async () => {
    fake = fakeGateway([[`${A}_search`]]);
    const result = await listing(fake.url).client.list({ credential: JWT, targets: TARGETS });
    expect(result.targets[0]!.tools).toHaveLength(1);
    expect(fake.requests[0]!.auth).toBe(`Bearer ${JWT}`);
  });
});

describe('bounds', () => {
  test('more pages than the bound: the names so far, truncated', async () => {
    fake = fakeGateway(Array.from({ length: 6 }, (_, i) => [`${A}_t${i}`]));
    const result = await listing(fake.url, { maxPages: 3 }).client.list({ credential: TOKEN, targets: TARGETS });
    expect(result.truncated).toBe(true);
    expect(result.targets[0]!.tools).toHaveLength(3);
  });

  test('more tools than the bound: truncated at the bound', async () => {
    fake = fakeGateway([[`${A}_a`, `${A}_b`, `${A}_c`, `${A}_d`]]);
    const result = await listing(fake.url, { maxTools: 2 }).client.list({ credential: TOKEN, targets: TARGETS });
    expect(result.truncated).toBe(true);
    expect(result.targets[0]!.tools).toHaveLength(2);
  });

  test('an answer larger than the byte bound is MCP_LISTING_TOO_LARGE (502)', async () => {
    fake = fakeGateway([[`${A}_${'y'.repeat(5000)}`]]);
    const error = await listing(fake.url, { maxBytes: 2000 })
      .client.list({ credential: TOKEN, targets: TARGETS })
      .catch((e) => e);
    expect(error).toBeInstanceOf(McpAccessError);
    expect(error).toMatchObject({ code: 'MCP_LISTING_TOO_LARGE', status: 502 });
  });

  test('a gateway that does not answer in time is MCP_LISTING_UNAVAILABLE (503)', async () => {
    fake = fakeGateway([[]], { respond: () => new Promise<Response>(() => undefined) as unknown as Response });
    const error = await listing(fake.url, { timeoutMs: 150 })
      .client.list({ credential: TOKEN, targets: TARGETS })
      .catch((e) => e);
    expect(error).toMatchObject({ code: 'MCP_LISTING_UNAVAILABLE', status: 503 });
  });

  test('the default bounds are the contract ones', () => {
    const { client } = listing('http://127.0.0.1:1/mcp');
    expect(client.bounds).toEqual({ timeoutMs: 10_000, maxPages: 20, maxTools: 2000, maxBytes: 4 * 1024 * 1024 });
  });
});

describe('refusals', () => {
  test('a gateway 401 or 403 is MCP_LISTING_UNAUTHORIZED (422) carrying the adapter reason code', async () => {
    for (const status of [401, 403]) {
      fake = fakeGateway([], {
        respond: () =>
          new Response(JSON.stringify({ error: 'invalid_token', error_description: 'token-revoked' }), {
            status,
            headers: { 'content-type': 'application/json' },
          }),
      });
      const error = await listing(fake.url)
        .client.list({ credential: TOKEN, targets: TARGETS })
        .catch((e) => e);
      expect(error).toMatchObject({ code: 'MCP_LISTING_UNAUTHORIZED', status: 422, reason: 'token-revoked' });
      expect(error.action).toBeTruthy();
      fake.stop();
    }
  });

  test('a free-text reason from upstream is not forwarded', async () => {
    fake = fakeGateway([], {
      respond: () =>
        new Response(JSON.stringify({ error_description: `Bearer ${TOKEN} was bad. Contact the admin!` }), {
          status: 401,
        }),
    });
    const error = await listing(fake.url)
      .client.list({ credential: TOKEN, targets: TARGETS })
      .catch((e) => e);
    expect(error.code).toBe('MCP_LISTING_UNAUTHORIZED');
    expect(error.reason).toBeUndefined();
    expect(JSON.stringify({ message: error.message, action: error.action })).not.toContain(TOKEN);
  });

  test('a 5xx, an unreachable gateway or an unreadable address is MCP_LISTING_UNAVAILABLE (503)', async () => {
    fake = fakeGateway([], { respond: () => new Response('boom', { status: 503 }) });
    expect(
      await listing(fake.url)
        .client.list({ credential: TOKEN, targets: TARGETS })
        .catch((e) => e),
    ).toMatchObject({ code: 'MCP_LISTING_UNAVAILABLE', status: 503 });
    expect(
      await listing('http://127.0.0.1:1/mcp')
        .client.list({ credential: TOKEN, targets: TARGETS })
        .catch((e) => e),
    ).toMatchObject({ code: 'MCP_LISTING_UNAVAILABLE', status: 503 });
    const observations = new MockMcpToolObservations();
    const absent = new RealMcpToolListing({
      endpoint: async () => ({ ok: false, reason: 'not-found' }),
      observations,
      profileOf: async () => undefined,
      generation: () => 1,
    });
    expect(await absent.list({ credential: TOKEN, targets: TARGETS }).catch((e) => e)).toMatchObject({
      code: 'MCP_LISTING_UNAVAILABLE',
      status: 503,
      reason: 'not-found',
    });
  });

  test('a credential that is neither a Hola token nor JWT-shaped is a validation error and no request is made', async () => {
    fake = fakeGateway([[`${A}_a`]]);
    for (const credential of ['', 'plain text with spaces', 'hola_mcp_short', 'a.b', `${'x'.repeat(9000)}`]) {
      const error = await listing(fake.url)
        .client.list({ credential, targets: TARGETS })
        .catch((e) => e);
      expect(error).toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
      expect(JSON.stringify({ m: error.message, a: error.action })).not.toContain('plain text');
    }
    expect(fake.requests).toEqual([]);
  });
});

describe('the credential is dropped', () => {
  test('it appears in no log line, no error text, no audit-shaped output and nothing stored', async () => {
    fake = fakeGateway([[`${A}_search`]]);
    const { client, observations } = listing(fake.url);
    await client.list({ credential: TOKEN, targets: TARGETS });
    const failing = fakeGateway([], { respond: () => new Response(`you sent ${TOKEN}`, { status: 500 }) });
    const error = await listing(failing.url)
      .client.list({ credential: TOKEN, targets: TARGETS })
      .catch((e) => e);
    failing.stop();
    const everything = [
      lines.join('\n'),
      String(error.message),
      String(error.action ?? ''),
      String(error.reason ?? ''),
      JSON.stringify(observations.observations()),
    ].join('\n');
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain('hola_mcp_');
  });
});
