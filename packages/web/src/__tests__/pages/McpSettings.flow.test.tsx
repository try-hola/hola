import React from 'react';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HolaSdk } from '@hola/sdk';
import type { McpProfile, McpProfileGrant, McpStatusResponse, McpTargetRow, McpTokenMetadata } from '@hola/shared';

import sequence from '../../../../server/src/__tests__/mcp/fixtures/o1-request-sequence.json';
import { ADMIN, TOKEN_VALUE, clientSetup, offStatus, status, targetRow, tokenMeta } from '../helpers/mcp';

/**
 * O1 through the page (spec 002, slice 05; M08 parity). The operator scenario runs once through
 * Settings → MCP and the deployment's MCP section against a fake server that records every HTTP
 * request the real SDK makes. The mutating requests, in order, must be the ones the SDK path of
 * `operator-parity.test.ts` makes (both are held to the shared fixture `o1-request-sequence.json`),
 * and every read the scenario names must have been made.
 */

const DEPLOYMENT = 'notes-aaa111';
const BASE = 'http://hola.test';

interface FakeServer {
  requests: string[];
  status: McpStatusResponse;
  targets: McpTargetRow[];
  profiles: McpProfile[];
  tokens: McpTokenMetadata[];
  fetch: typeof fetch;
}

/** `/api/mcp/tokens/abc/rotate` → `/api/mcp/tokens/:id/rotate`: the same templating as the parity test. */
function templateOf(path: string): string {
  return path
    .split('?')[0]!
    .replace(DEPLOYMENT, ':deployment')
    .replace(/\/tokens\/[a-z2-7]{12}/, '/tokens/:id')
    .replace(/\/profiles\/(dev|ops)/, '/profiles/:id');
}

function createFakeServer(): FakeServer {
  const server: FakeServer = {
    requests: [],
    status: offStatus(),
    targets: [],
    profiles: [],
    tokens: [],
    fetch: undefined as unknown as typeof fetch,
  };
  const tokenIds = ['abcdefghijkl', 'mnopqrstuvwx'];
  const counts = () => ({ ...server.status.counts, profiles: server.profiles.length, activeTokens: server.tokens.filter((t) => t.state === 'active').length });

  const answer = (method: string, path: string, body: Record<string, unknown> & { grants?: McpProfileGrant[] }): unknown => {
    const route = path.split('?')[0]!;
    if (method === 'GET' && route === '/api/mcp/status') return { ...server.status, counts: counts() };
    if (method === 'PUT' && route === '/api/mcp/provider') {
      server.status = body.enabled ? status() : offStatus();
      return server.status;
    }
    if (method === 'POST' && route === `/api/deployments/${DEPLOYMENT}/grants`) {
      server.targets = [
        targetRow({
          endpointId: 'notes',
          participation: { endpointId: 'notes', state: 'active' },
          target: { targetId: 'ledgeraaaaaa', deploymentId: DEPLOYMENT, endpointId: 'notes', state: 'active' },
        }),
      ];
      return { deploymentId: DEPLOYMENT };
    }
    if (method === 'GET' && route === '/api/mcp/targets') return server.targets;
    if (method === 'GET' && route === '/api/mcp/profiles') return server.profiles;
    if (method === 'POST' && route === '/api/mcp/profiles') {
      const made: McpProfile = { id: String(body.id), name: String(body.name), grants: [], tokenCount: 0, bindingCount: 0 };
      server.profiles = [...server.profiles, made];
      return made;
    }
    const grantsOf = route.match(/^\/api\/mcp\/profiles\/([^/]+)\/grants$/);
    if (method === 'PUT' && grantsOf) {
      server.profiles = server.profiles.map((p) =>
        p.id === grantsOf[1] ? { ...p, grants: (body.grants ?? []).map((g) => ({ ...g, state: 'current' as const })) } : p,
      );
      return server.profiles.find((p) => p.id === grantsOf[1]);
    }
    if (method === 'GET' && route === '/api/mcp/tokens') return server.tokens;
    if (method === 'POST' && route === '/api/mcp/tokens') {
      const meta = tokenMeta({ id: tokenIds[server.tokens.length]!, name: String(body.name), profile: String(body.profile) });
      server.tokens = [...server.tokens, meta];
      return { ...meta, token: TOKEN_VALUE };
    }
    const tokenOf = route.match(/^\/api\/mcp\/tokens\/([a-z2-7]{12})$/);
    if (method === 'DELETE' && tokenOf) {
      server.tokens = server.tokens.map((t) => (t.id === tokenOf[1] ? { ...t, state: 'revoked' as const } : t));
      return undefined;
    }
    if (method === 'GET' && route === '/api/mcp/client-setup') return clientSetup();
    if (method === 'GET' && route === '/api/mcp/tool-listings') {
      return { targets: [{ targetId: 'ledgeraaaaaa', names: ['read', 'search'], observedAt: '2026-12-19T08:00:00.000Z', generation: 4 }], reviews: [] };
    }
    if (method === 'GET' && route === '/api/mcp/bindings') return [];
    if (method === 'GET' && route === '/api/mcp/audit') {
      return new URLSearchParams(path.split('?')[1]).get('source') === 'decisions'
        ? { source: 'decisions', entries: [], truncated: false, adapter: 'read', dropped: 0 }
        : { source: 'control', events: [], truncated: false };
    }
    throw new Error(`the fake server has no route for ${method} ${path}`);
  };

  server.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const path = url.pathname + url.search;
    server.requests.push(`${method} ${templateOf(path)}`);
    try {
      const result = answer(method, path, init?.body ? JSON.parse(String(init.body)) : {});
      return result === undefined
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } });
    } catch (e) {
      return new Response(JSON.stringify({ error: { code: 'FAKE_ROUTE', message: (e as Error).message } }), { status: 500 });
    }
  }) as typeof fetch;
  return server;
}

let server: FakeServer;
let sdk: HolaSdk;
vi.mock('../../utils/api-hybrid', () => ({
  api: {
    me: async () => ADMIN,
    mcp: new Proxy({}, { get: (_t, key: string) => (sdk.mcp as unknown as Record<string, unknown>)[key] }),
    deployments: new Proxy({}, { get: (_t, key: string) => (sdk.deployments as unknown as Record<string, unknown>)[key] }),
  },
}));

const { McpSettings } = await import('../../pages/McpSettings');
const { DeploymentMcpSection } = await import('../../components/mcp/DeploymentMcpSection');

const WAIT = { timeout: 8000 };

beforeEach(() => {
  server = createFakeServer();
  sdk = new HolaSdk({ baseUrl: BASE, token: 'test', fetchImpl: server.fetch });
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Settings → MCP: the O1 scenario through the page', () => {
  it('makes the same requests as the SDK path', async () => {
    // The operator moves between Settings → MCP and the deployment page, as in the app: one query
    // cache, one page mounted at a time.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const mount = (ui: React.ReactElement) =>
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter>{ui}</MemoryRouter>
        </QueryClientProvider>,
      );
    const settings = <McpSettings />;
    const deployment = (
      <DeploymentMcpSection
        deploymentId={DEPLOYMENT}
        mcpEnabled={false}
        mcp={{
          endpoints: [{ id: 'notes', transport: 'streamable-http', service: 'web', port: 8080, path: '/mcp', auth: { mode: 'none' } }],
          resolution: { notes: { status: 'ok', path: '/mcp' } },
          participation: [{ endpointId: 'notes', state: 'declared' }],
        }}
      />
    );
    let view = mount(settings);

    // 1. Enable the provider.
    const toggle = await screen.findByRole('switch', { name: /mcp enabled/i }, WAIT);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByRole('switch', { name: /mcp enabled/i })).toHaveAttribute('aria-checked', 'true'), WAIT);

    // 2. Enable and consent to the app's endpoint (an act of its own, on the deployment's section).
    view.unmount();
    view = mount(deployment);
    fireEvent.click(await screen.findByRole('button', { name: /enable and consent to notes/i }, WAIT));
    fireEvent.click(within(await screen.findByRole('dialog', undefined, WAIT)).getByRole('button', { name: /^enable and consent$/i }));
    expect(await screen.findByText(/consent recorded for notes/i, undefined, WAIT)).toBeInTheDocument();

    // 3. Two profiles, back on Settings → MCP.
    view.unmount();
    mount(settings);
    for (const [id, name] of [['dev', 'Developers'], ['ops', 'Operations']] as const) {
      fireEvent.change(await screen.findByLabelText(/profile id/i, undefined, WAIT), { target: { value: id } });
      fireEvent.change(screen.getByLabelText(/profile name/i), { target: { value: name } });
      fireEvent.click(screen.getByRole('button', { name: /create profile/i }));
      expect(await screen.findByRole('button', { name: `Edit grants of ${name}` }, WAIT)).toBeInTheDocument();
    }

    // 4. Exact tools for each.
    const grant = async (name: string, tools: string[]) => {
      fireEvent.click(await screen.findByRole('button', { name: `Edit grants of ${name}` }, WAIT));
      const editor = await screen.findByRole('region', { name: `Grants of ${name}` }, WAIT);
      await within(editor).findByRole('option', { name: /ledgeraaaaaa/ }, WAIT);
      fireEvent.change(within(editor).getByLabelText('Target'), { target: { value: `${DEPLOYMENT}/notes` } });
      for (const tool of tools) fireEvent.click(await within(editor).findByRole('checkbox', { name: tool }, WAIT));
      fireEvent.click(within(editor).getByRole('button', { name: /save grant/i }));
      await waitFor(() => expect(server.profiles.find((p) => p.name === name)!.grants).toHaveLength(1), WAIT);
      expect(server.profiles.find((p) => p.name === name)!.grants[0]!.tools).toEqual({ kind: 'tools', names: tools });
    };
    await grant('Developers', ['search']);
    await grant('Operations', ['read', 'search']);

    // 5. Two tokens, each shown once.
    for (const [name, profile] of [['dev-ci', 'dev'], ['ops-ci', 'ops']] as const) {
      fireEvent.change(await screen.findByLabelText(/token name/i, undefined, WAIT), { target: { value: name } });
      await within(screen.getByLabelText(/token profile/i)).findByRole('option', { name: profile }, WAIT);
      fireEvent.change(screen.getByLabelText(/token profile/i), { target: { value: profile } });
      fireEvent.click(screen.getByRole('button', { name: /create token/i }));
      const reveal = await screen.findByRole('dialog', undefined, WAIT);
      expect(within(reveal).getByTestId('mcp-token-value')).toHaveTextContent(TOKEN_VALUE);
      fireEvent.click(within(reveal).getByRole('button', { name: /done/i }));
      expect(await screen.findByText(name, undefined, WAIT)).toBeInTheDocument();
    }
    expect(document.body.textContent).not.toContain(TOKEN_VALUE);

    // 6. Client setup and status are read.
    const setup = await screen.findByRole('region', { name: /client setup/i }, WAIT);
    expect(await within(setup).findByText('https://mcp.hola.example/mcp', undefined, WAIT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /refresh status/i }));
    await waitFor(() => expect(server.requests.filter((r) => r === 'GET /api/mcp/status').length).toBeGreaterThan(1), WAIT);

    // 7. Revoke one token.
    fireEvent.click(await screen.findByRole('button', { name: /revoke token dev-ci/i }, WAIT));
    fireEvent.click(within(await screen.findByRole('dialog', undefined, WAIT)).getByRole('button', { name: /^revoke$/i }));
    await waitFor(() => expect(server.tokens.find((t) => t.name === 'dev-ci')!.state).toBe('revoked'), WAIT);

    // 8. Disable.
    fireEvent.click(screen.getByRole('switch', { name: /mcp enabled/i }));
    fireEvent.click(within(await screen.findByRole('dialog', undefined, WAIT)).getByRole('button', { name: /switch off/i }));
    await waitFor(() => expect(screen.getByRole('switch', { name: /mcp enabled/i })).toHaveAttribute('aria-checked', 'false'), WAIT);

    // The mutations are the SDK path's, in order; the reads the scenario names were made.
    expect(server.requests.filter((r) => !r.startsWith('GET '))).toEqual(sequence.mutations);
    for (const read of sequence.reads) expect(server.requests, read).toContain(read);
    // Nothing outside the MCP routes and the one grant route was requested.
    for (const r of server.requests) expect(r, r).toMatch(/^(GET|PUT|POST|DELETE) \/api\/(mcp\/|deployments\/:deployment\/grants$)/);
    // The one-time value reached no storage.
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('hola_mcp_');
  }, 60_000);
});
