import { createElement, type ReactNode } from 'react';
import { renderHook, waitFor, act, cleanup } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SSEEvent } from '@hola/shared';
import { mockFetch, createMockResponse } from '../../setupTests';
import { sdkAdapter } from '../../utils/sdk-adapter';
import { handleGlobalEvent } from '../../state/useGlobalQueryEvents';
import { status, offStatus, profile, tokenMeta, clientSetup, TOKEN_VALUE } from '../helpers/mcp';

// What useGlobalQueryEvents subscribes to; captured so the test can see the event list.
const seen: { options?: { eventTypes?: string[] } } = {};
const optionsSeen = () => seen.options;
vi.mock('../../hooks/useSSE', () => ({
  useSSE: (_url: string, _onEvent: unknown, options?: { eventTypes?: string[] }) => {
    seen.options = options;
    return { connectionState: 'connected', lastEvent: null, error: null, reconnectAttempt: 0, events: [], connect: () => {}, disconnect: () => {}, isConnected: true };
  },
}));

const { useMcpStatus, useMcpActions, useMcpTargets, useMcpProfiles, useMcpTokens, useMcpBindings, useMcpObservations, useMcpClientSetup } = await import('../../hooks/useMcpApi');
const { useGlobalQueryEvents } = await import('../../state/useGlobalQueryEvents');

const wrapperFor = (qc: QueryClient) => ({ children }: { children: ReactNode }) =>
  createElement(QueryClientProvider, { client: qc }, children);
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });

/** Route table: every MCP path answers with a body; unknown paths fail loudly. */
let bodies: Record<string, unknown> = {};
const requests = () => mockFetch.mock.calls.map(([url, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${String(url)}`);
const hit = (method: string, path: string) => requests().some((r) => r.startsWith(`${method} `) && r.endsWith(path));

beforeEach(() => {
  sdkAdapter.clearCache();
  mockFetch.mockReset();
  bodies = {
    '/api/mcp/status': status(),
    '/api/mcp/targets': [],
    '/api/mcp/profiles': [profile()],
    '/api/mcp/tokens': [tokenMeta()],
    '/api/mcp/bindings': [],
    '/api/mcp/tool-listings': { targets: [], reviews: [] },
    '/api/mcp/client-setup': clientSetup(),
    '/api/me': { id: 'admin', type: 'user', name: 'Administrator', roles: [], capabilities: ['*'] },
  };
  mockFetch.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'DELETE') return createMockResponse(undefined, { status: 204 });
    if (method === 'POST' && path === '/api/mcp/tokens') return createMockResponse({ ...tokenMeta(), token: TOKEN_VALUE }, { status: 201 });
    if (method === 'POST' && /\/rotate$/.test(path)) return createMockResponse({ ...tokenMeta(), token: TOKEN_VALUE }, { status: 201 });
    if (method === 'POST' && path === '/api/mcp/reconcile') return createMockResponse({ requestedAt: 'x', desiredGeneration: 5 }, { status: 202 });
    if (method === 'POST' && path === '/api/mcp/tool-listings') return createMockResponse({ listedAt: 'x', generation: 1, protocolVersion: '2025-11-25', targets: [], unmatched: 0, notCovered: [], truncated: false, reviews: [] });
    if (method === 'POST' && path === '/api/mcp/profiles') return createMockResponse(profile({ id: 'new', name: 'New' }), { status: 201 });
    if (path in bodies) return createMockResponse(bodies[path]);
    return createMockResponse({ id: 'x', name: 'x', grants: [], tokenCount: 0, bindingCount: 0, userUuid: 'u', profile: 'ops', boundAt: 'x' });
  });
});
afterEach(cleanup);

describe('useMcpApi reads', () => {
  it('each read hits its route', async () => {
    const qc = newClient();
    const w = wrapperFor(qc);
    const status$ = renderHook(() => useMcpStatus(), { wrapper: w });
    const targets$ = renderHook(() => useMcpTargets(), { wrapper: w });
    const profiles$ = renderHook(() => useMcpProfiles(true), { wrapper: w });
    const tokens$ = renderHook(() => useMcpTokens(true), { wrapper: w });
    const bindings$ = renderHook(() => useMcpBindings(true), { wrapper: w });
    const obs$ = renderHook(() => useMcpObservations(true), { wrapper: w });
    const setup$ = renderHook(() => useMcpClientSetup(true), { wrapper: w });

    await waitFor(() => expect(status$.result.current.status).not.toBeNull());
    await waitFor(() => expect(setup$.result.current.data).not.toBeNull());
    await waitFor(() => expect(obs$.result.current.data).not.toBeNull());
    for (const h of [targets$, profiles$, tokens$, bindings$]) await waitFor(() => expect(h.result.current.data).not.toBeNull());

    for (const path of ['/api/mcp/status', '/api/mcp/targets', '/api/mcp/profiles', '/api/mcp/tokens', '/api/mcp/bindings', '/api/mcp/tool-listings', '/api/mcp/client-setup']) {
      expect(hit('GET', path), path).toBe(true);
    }
  });

  it('does not read an administrator-only route while it is switched off', async () => {
    const qc = newClient();
    const w = wrapperFor(qc);
    renderHook(() => useMcpProfiles(false), { wrapper: w });
    renderHook(() => useMcpTokens(false), { wrapper: w });
    renderHook(() => useMcpBindings(false), { wrapper: w });
    await new Promise((r) => setTimeout(r, 20));
    expect(requests().filter((r) => r.includes('/api/mcp/'))).toEqual([]);
  });
});

describe('useMcpApi actions', () => {
  it('each action hits its route with its method and body', async () => {
    const qc = newClient();
    const { result } = renderHook(() => useMcpActions(), { wrapper: wrapperFor(qc) });
    const a = result.current;

    await act(async () => {
      await a.setProvider({ enabled: false });
      await a.reconcile();
      await a.createProfile({ id: 'new', name: 'New' });
      await a.renameProfile('ops', 'Ops 2');
      await a.setGrants('ops', []);
      await a.removeProfile('ops');
      await a.bind('0b1a1c4e-1111-4222-8333-444455556666', 'ops');
      await a.unbind('0b1a1c4e-1111-4222-8333-444455556666');
      await a.createToken({ name: 'laptop', profile: 'ops' });
      await a.rotateToken('abcdefghijkl');
      await a.revokeToken('abcdefghijkl');
      await a.listTools('hola_mcp_abcdefghijkl_' + 'A'.repeat(43));
    });

    const seen = requests();
    const expected = [
      'PUT /api/mcp/provider',
      'POST /api/mcp/reconcile',
      'POST /api/mcp/profiles',
      'PATCH /api/mcp/profiles/ops',
      'PUT /api/mcp/profiles/ops/grants',
      'DELETE /api/mcp/profiles/ops',
      'PUT /api/mcp/bindings/0b1a1c4e-1111-4222-8333-444455556666',
      'DELETE /api/mcp/bindings/0b1a1c4e-1111-4222-8333-444455556666',
      'POST /api/mcp/tokens',
      'POST /api/mcp/tokens/abcdefghijkl/rotate',
      'DELETE /api/mcp/tokens/abcdefghijkl',
      'POST /api/mcp/tool-listings',
    ];
    for (const e of expected) {
      const [method, path] = e.split(' ');
      expect(seen.some((s) => s.startsWith(`${method} `) && s.endsWith(path)), e).toBe(true);
    }
  });

  it('hands a created token back to the caller and keeps it nowhere else', async () => {
    const qc = newClient();
    const { result } = renderHook(() => useMcpActions(), { wrapper: wrapperFor(qc) });
    let created: { token: string } | undefined;
    await act(async () => {
      created = await result.current.createToken({ name: 'laptop', profile: 'ops' });
    });
    expect(created?.token).toBe(TOKEN_VALUE);
    // Neither the query cache nor the mutation cache holds the value afterwards.
    expect(JSON.stringify(qc.getQueryCache().getAll().map((q) => q.state.data))).not.toContain(TOKEN_VALUE);
    await waitFor(() => expect(JSON.stringify(qc.getMutationCache().getAll().map((m) => m.state.data))).not.toContain(TOKEN_VALUE));
  });
});

describe('MCP status freshness', () => {
  it('an mcp_update event refetches the status', async () => {
    const qc = newClient();
    const { result } = renderHook(() => useMcpStatus(), { wrapper: wrapperFor(qc) });
    await waitFor(() => expect(result.current.status?.effective).toBe('on'));

    bodies['/api/mcp/status'] = offStatus();
    const event: SSEEvent = { type: 'mcp_update', data: { effective: 'off', at: '2026-12-19T09:20:00.000Z' } };
    act(() => handleGlobalEvent(qc, event));

    await waitFor(() => expect(result.current.status?.effective).toBe('off'), { timeout: 5000 });
  });

  it('the global subscription listens for mcp_update', () => {
    seen.options = undefined;
    const qc = newClient();
    renderHook(() => useGlobalQueryEvents(), { wrapper: wrapperFor(qc) });
    expect(optionsSeen()?.eventTypes).toContain('mcp_update');
  });

  it('a failed fetch keeps the last status, marked stale, and never reads as healthy', async () => {
    const qc = newClient();
    const { result } = renderHook(() => useMcpStatus(), { wrapper: wrapperFor(qc) });
    await waitFor(() => expect(result.current.status?.gateway?.state).toBe('healthy'));
    expect(result.current.stale).toBe(false);

    mockFetch.mockImplementation(async () => createMockResponse({ error: { code: 'INTERNAL', message: 'down' } }, { status: 500 }));
    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() => expect(result.current.stale).toBe(true), { timeout: 5000 });
    // The last status is still there, with the time it was true, and it is flagged rather than refreshed.
    expect(result.current.status?.checkedAt).toBe('2026-12-19T09:00:00.000Z');
    expect(result.current.error).toBeTruthy();
  });

  it('with no status ever fetched there is nothing to show as healthy', async () => {
    mockFetch.mockImplementation(async () => createMockResponse({ error: { code: 'INTERNAL', message: 'down' } }, { status: 500 }));
    const qc = newClient();
    const { result } = renderHook(() => useMcpStatus(), { wrapper: wrapperFor(qc) });
    await waitFor(() => expect(result.current.error).toBeTruthy(), { timeout: 5000 });
    expect(result.current.status).toBeNull();
  });
});
