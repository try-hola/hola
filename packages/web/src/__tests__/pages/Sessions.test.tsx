import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { BrowserSessionSummary, ListSessionsResponse } from '@hola/shared';

let sessions: BrowserSessionSummary[] = [];
// Failures go through plain functions: a `vi.fn` that throws fails the test
// under this vitest setup even when the page handles the rejection.
let listFails: Error | null = null;
const failingRevokes = new Map<string, Error>();
const revoke = vi.fn(async (_id: string) => ({ ok: true as const }));

vi.mock('../../utils/api-hybrid', () => ({
  api: {
    sessions: {
      list: async (): Promise<ListSessionsResponse> => {
        if (listFails) throw listFails;
        return { items: sessions };
      },
      revoke: async (id: string) => {
        const failure = failingRevokes.get(id);
        if (failure) throw failure;
        const res = await revoke(id);
        sessions = sessions.filter((s) => s.id !== id);
        return res;
      },
    },
  },
}));

const { Sessions } = await import('../../pages/Sessions');

const session = (id: string, over: Partial<BrowserSessionSummary> = {}): BrowserSessionSummary => ({
  id,
  principalId: 'admin',
  principalName: 'Administrator',
  createdAt: '2026-12-14T10:00:00.000Z',
  lastSeenAt: '2026-12-15T09:00:00.000Z',
  expiresAt: '2026-12-21T10:00:00.000Z',
  userAgent: `Browser ${id}`,
  ip: '10.0.0.1',
  ...over,
});

afterEach(cleanup);
beforeEach(() => {
  revoke.mockClear();
  listFails = null;
  failingRevokes.clear();
  sessions = [session('s-me', { current: true }), session('s-two'), session('s-three')];
});

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Sessions />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const rowOf = (userAgent: string) => screen.getByText(userAgent).closest('tr')!;

describe('Browser sessions page (#662)', () => {
  it('lists every session and marks the current one, which has no Revoke', async () => {
    renderPage();

    expect(await screen.findByText('Browser s-two')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(4); // header + 3
    const mine = rowOf('Browser s-me');
    expect(within(mine).getByText('This browser')).toBeInTheDocument();
    expect(within(mine).queryByRole('button', { name: /Revoke/ })).toBeNull();
    expect(within(rowOf('Browser s-two')).getByRole('button', { name: 'Revoke session of Administrator on Browser s-two' })).toBeInTheDocument();
  });

  it('revokes one session after confirmation and re-reads the list', async () => {
    renderPage();
    await screen.findByText('Browser s-two');

    fireEvent.click(within(rowOf('Browser s-two')).getByRole('button', { name: /Revoke/ }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(revoke).toHaveBeenCalledWith('s-two'));
    expect(revoke).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText('Browser s-two')).toBeNull());
    expect(screen.getByRole('status')).toHaveTextContent('Revoked the session of Administrator.');
  });

  it('revokes all other sessions and never the current one', async () => {
    renderPage();
    await screen.findByText('Browser s-two');

    fireEvent.click(screen.getByRole('button', { name: 'Revoke all other sessions' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Revoke 2 other sessions?');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(revoke).toHaveBeenCalledTimes(2));
    expect(revoke.mock.calls.map((c) => c[0]).sort()).toEqual(['s-three', 's-two']);
    expect(revoke).not.toHaveBeenCalledWith('s-me');
    expect(await screen.findByRole('status')).toHaveTextContent('Revoked 2 other sessions.');
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(2));
  });

  it('names every session it could not revoke, rather than reporting the clean-up done', async () => {
    failingRevokes.set('s-three', new Error('HTTP 500'));
    renderPage();
    await screen.findByText('Browser s-two');

    fireEvent.click(screen.getByRole('button', { name: 'Revoke all other sessions' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));

    expect(await within(screen.getByRole('dialog')).findByText(/Revoked 1 of 2\. Not revoked: Administrator \(HTTP 500\)/)).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('disables revoke-all-others when this is the only session', async () => {
    sessions = [session('s-me', { current: true })];
    renderPage();
    await screen.findByText('Browser s-me');
    expect(screen.getByRole('button', { name: 'Revoke all other sessions' })).toBeDisabled();
  });

  it('shows the refusal when the list cannot be read (e.g. not an administrator)', async () => {
    listFails = new Error('Forbidden');
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load sessions: Forbidden');
    expect(screen.getByRole('button', { name: 'Revoke all other sessions' })).toBeDisabled();
  });
});
