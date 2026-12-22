import { describe, it, expect } from 'vitest';
import { API_ENDPOINTS } from '@hola/shared/docs';
import { HolaSdk, HolaApiError } from '@hola/sdk';

import { MCP_COMMANDS } from '../commands/mcp';

type Call = { url: string; method: string; body?: unknown; auth?: string | null };

function world(
  respond: () => Response = () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({
      url: String(url).replace('http://test.local', ''),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get('authorization'),
    });
    return respond();
  }) as unknown as typeof fetch;
  return { calls, sdk: new HolaSdk({ baseUrl: 'http://test.local', token: 't', fetchImpl }) };
}

const grants = [
  { deploymentId: 'd1', endpointId: 'mcp', targetId: 'abcdefghij', tools: { kind: 'tools' as const, names: ['read'] } },
];

// One row per SDK method: how it is called and the route it must reach.
const TABLE: Array<{
  name: string;
  call: (s: HolaSdk) => Promise<unknown>;
  method: string;
  url: string;
  body?: unknown;
}> = [
  { name: 'status', call: (s) => s.mcp.status(), method: 'GET', url: '/api/mcp/status' },
  { name: 'targets', call: (s) => s.mcp.targets(), method: 'GET', url: '/api/mcp/targets' },
  {
    name: 'setProvider',
    call: (s) => s.mcp.setProvider({ enabled: true }),
    method: 'PUT',
    url: '/api/mcp/provider',
    body: { enabled: true },
  },
  { name: 'reconcile', call: (s) => s.mcp.reconcile(), method: 'POST', url: '/api/mcp/reconcile' },
  { name: 'profiles.list', call: (s) => s.mcp.profiles.list(), method: 'GET', url: '/api/mcp/profiles' },
  {
    name: 'profiles.create',
    call: (s) => s.mcp.profiles.create({ id: 'dev', name: 'Dev' }),
    method: 'POST',
    url: '/api/mcp/profiles',
    body: { id: 'dev', name: 'Dev' },
  },
  {
    name: 'profiles.rename',
    call: (s) => s.mcp.profiles.rename('dev', 'Developers'),
    method: 'PATCH',
    url: '/api/mcp/profiles/dev',
    body: { name: 'Developers' },
  },
  {
    name: 'profiles.setGrants',
    call: (s) => s.mcp.profiles.setGrants('dev', grants),
    method: 'PUT',
    url: '/api/mcp/profiles/dev/grants',
    body: { grants },
  },
  {
    name: 'profiles.remove',
    call: (s) => s.mcp.profiles.remove('dev'),
    method: 'DELETE',
    url: '/api/mcp/profiles/dev',
  },
  { name: 'bindings.list', call: (s) => s.mcp.bindings.list(), method: 'GET', url: '/api/mcp/bindings' },
  {
    name: 'bindings.bind',
    call: (s) => s.mcp.bindings.bind('u-1', 'dev'),
    method: 'PUT',
    url: '/api/mcp/bindings/u-1',
    body: { profile: 'dev' },
  },
  {
    name: 'bindings.unbind',
    call: (s) => s.mcp.bindings.unbind('u-1'),
    method: 'DELETE',
    url: '/api/mcp/bindings/u-1',
  },
  { name: 'tokens.list', call: (s) => s.mcp.tokens.list(), method: 'GET', url: '/api/mcp/tokens' },
  {
    name: 'tokens.create',
    call: (s) => s.mcp.tokens.create({ name: 'laptop', profile: 'dev', expiresInDays: 30 }),
    method: 'POST',
    url: '/api/mcp/tokens',
    body: { name: 'laptop', profile: 'dev', expiresInDays: 30 },
  },
  {
    name: 'tokens.rotate',
    call: (s) => s.mcp.tokens.rotate('tok_abc'),
    method: 'POST',
    url: '/api/mcp/tokens/tok_abc/rotate',
  },
  {
    name: 'tokens.revoke',
    call: (s) => s.mcp.tokens.revoke('tok_abc'),
    method: 'DELETE',
    url: '/api/mcp/tokens/tok_abc',
  },
  {
    name: 'tools.list',
    call: (s) => s.mcp.tools.list('hola_mcp_x'),
    method: 'POST',
    url: '/api/mcp/tool-listings',
    body: { credential: 'hola_mcp_x' },
  },
  { name: 'tools.observations', call: (s) => s.mcp.tools.observations(), method: 'GET', url: '/api/mcp/tool-listings' },
  { name: 'audit (default)', call: (s) => s.mcp.audit(), method: 'GET', url: '/api/mcp/audit' },
  {
    name: 'audit (query)',
    call: (s) => s.mcp.audit({ source: 'decisions', limit: 20, before: '2026-12-19T00:00:00Z' }),
    method: 'GET',
    url: '/api/mcp/audit?source=decisions&limit=20&before=2026-12-19T00%3A00%3A00Z',
  },
  { name: 'clientSetup', call: (s) => s.mcp.clientSetup(), method: 'GET', url: '/api/mcp/client-setup' },
];

describe('sdk.mcp', () => {
  for (const row of TABLE) {
    it(`${row.name} calls exactly ${row.method} ${row.url}`, async () => {
      const w = world();
      await row.call(w.sdk);
      expect(w.calls).toHaveLength(1);
      expect(w.calls[0]!.method).toBe(row.method);
      expect(w.calls[0]!.url).toBe(row.url);
      expect(w.calls[0]!.body).toEqual(row.body);
      expect(w.calls[0]!.auth).toBe('Bearer t');
    });
  }

  it('encodes ids that need it', async () => {
    const w = world();
    await w.sdk.mcp.profiles.remove('a/b');
    expect(w.calls[0]!.url).toBe('/api/mcp/profiles/a%2Fb');
  });

  it('every MCP entry of API_ENDPOINTS has exactly one SDK method in the table', () => {
    const mcp = API_ENDPOINTS.filter((e) => e.path.startsWith('/api/mcp/'));
    expect(mcp.length).toBeGreaterThan(0);
    const norm = (p: string) => p.replace(/\{[^}]+\}/g, '{}');
    const rows = new Set(
      TABLE.map((r) => `${r.method} ${norm(r.url.split('?')[0]!.replace(/\/(dev|u-1|tok_abc)(?=\/|$)/g, '/{}'))}`),
    );
    for (const e of mcp) expect(rows.has(`${e.method} ${norm(e.path)}`), `${e.method} ${e.path}`).toBe(true);
  });

  it('a refusal carries code, status, request id, action and reason', async () => {
    const body = {
      error: {
        code: 'MCP_NOT_INSTALLED',
        message: 'not installed',
        requestId: 'req-9',
        action: 'Install it',
        reason: 'not-installed',
      },
    };
    const w = world(
      () => new Response(JSON.stringify(body), { status: 409, headers: { 'content-type': 'application/json' } }),
    );
    const err = await w.sdk.mcp.status().catch((e) => e);
    expect(err).toBeInstanceOf(HolaApiError);
    expect(err.status).toBe(409);
    expect(err.code).toBe('MCP_NOT_INSTALLED');
    expect(err.requestId).toBe('req-9');
    expect(err.action).toBe('Install it');
    expect(err.reason).toBe('not-installed');
  });

  it('a 204 answer resolves to undefined', async () => {
    const w = world(() => new Response(null, { status: 204 }));
    await expect(w.sdk.mcp.tokens.revoke('tok_abc')).resolves.toBeUndefined();
  });
});

// One `hola mcp` command per control route (spec 002, slice 05, contracts/mcp-cli.md § Commands).
const COMMAND_FOR_ROUTE: Record<string, string> = {
  'GET /api/mcp/status': 'status',
  'GET /api/mcp/targets': 'target list',
  'PUT /api/mcp/provider': 'enable',
  'POST /api/mcp/reconcile': 'reconcile',
  'GET /api/mcp/profiles': 'profile list',
  'POST /api/mcp/profiles': 'profile create',
  'PATCH /api/mcp/profiles/{}': 'profile rename',
  'PUT /api/mcp/profiles/{}/grants': 'profile grant',
  'DELETE /api/mcp/profiles/{}': 'profile delete',
  'GET /api/mcp/bindings': 'binding list',
  'PUT /api/mcp/bindings/{}': 'binding add',
  'DELETE /api/mcp/bindings/{}': 'binding remove',
  'GET /api/mcp/tokens': 'token list',
  'POST /api/mcp/tokens': 'token create',
  'POST /api/mcp/tokens/{}/rotate': 'token rotate',
  'DELETE /api/mcp/tokens/{}': 'token revoke',
  'POST /api/mcp/tool-listings': 'tools list',
  'GET /api/mcp/tool-listings': 'tools show',
  'GET /api/mcp/audit': 'audit',
  'GET /api/mcp/client-setup': 'client-setup',
};

describe('hola mcp command parity', () => {
  const norm = (p: string) => p.replace(/\{[^}]+\}/g, '{}');
  const routes = API_ENDPOINTS.filter((e) => e.path.startsWith('/api/mcp/')).map((e) => `${e.method} ${norm(e.path)}`);

  it('every MCP route of API_ENDPOINTS has exactly one command in the table, and the table names no other route', () => {
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) expect(COMMAND_FOR_ROUTE[route], route).toBeDefined();
    expect(Object.keys(COMMAND_FOR_ROUTE).sort()).toEqual([...routes].sort());
  });

  it('every command of the table is registered by the CLI', () => {
    for (const command of Object.values(COMMAND_FOR_ROUTE)) expect(MCP_COMMANDS, command).toContain(command);
  });

  it('the CLI registers no command the table does not account for (the provider switch has three faces)', () => {
    const faces = new Set([
      ...Object.values(COMMAND_FOR_ROUTE),
      'disable',
      'exposure',
      'target enable',
      'target disable',
      'profile revoke',
    ]);
    for (const command of MCP_COMMANDS) expect(faces.has(command), command).toBe(true);
  });
});
