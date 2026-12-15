import { render, screen, cleanup, within } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DeploymentListItem, DeploymentSignature, GetDeploymentsResponse } from '@hola/shared';

import { SIGNATURE_LABEL } from '../../components/ui/signature-labels';

const list = vi.fn(async (): Promise<GetDeploymentsResponse> => ({ items: [], page: 1, limit: 500, total: 0 }));

// A read failure is injected through a plain function rather than a rejecting
// `vi.fn`: under this vitest setup the error a `vi.fn` query function throws
// fails the test even though TanStack Query handles it (observed, vitest 5).
let failWith: Error | null = null;
vi.mock('../../utils/api-hybrid', () => ({
  api: { deployments: { list: async () => { if (failWith) throw failWith; return list(); } } },
}));

const { SignatureSummaryCard } = await import('../../components/SignatureSummary');

afterEach(cleanup);
beforeEach(() => {
  list.mockReset();
  failWith = null;
});

const recorded = (over: Partial<Exclude<DeploymentSignature, { status: 'not-recorded' }>>): DeploymentSignature => ({
  status: 'verified',
  reason: 'r',
  digest: 'sha256:' + 'a'.repeat(64),
  trustSource: 'official',
  policy: 'optional',
  fromCache: false,
  checkedAt: '2026-12-15T00:00:00.000Z',
  trustChanged: false,
  ...over,
} as DeploymentSignature);

const dep = (id: string, signature?: DeploymentSignature): DeploymentListItem => ({
  id,
  name: `App ${id}`,
  app: id,
  icon: '📦',
  status: 'running',
  ports: [],
  lastUpdated: 'now',
  ...(signature ? { signature } : {}),
});

function renderCard() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <SignatureSummaryCard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const countFor = (status: string) => {
  const row = document.querySelector(`[aria-label="Apps by signature status"] [data-status="${status}"]`);
  if (!row) throw new Error(`no row for ${status}`);
  return row.querySelector('dd')?.textContent;
};

describe('SignatureSummaryCard (#650)', () => {
  it('counts every status, including an absent verdict as not recorded', async () => {
    list.mockResolvedValue({
      items: [
        dep('a', recorded({ status: 'verified' })),
        dep('b', recorded({ status: 'verified', trustSource: 'operator' })),
        dep('c', recorded({ status: 'unsigned' })),
        dep('d', recorded({ status: 'unverifiable', trustSource: 'none' })),
        dep('e', recorded({ status: 'unverifiable', trustSource: 'none' })),
        dep('f', recorded({ status: 'unverifiable', trustSource: 'none' })),
        dep('g', { status: 'not-recorded' }),
        dep('h'),
      ],
      page: 1,
      limit: 500,
      total: 8,
    });
    renderCard();

    await screen.findByLabelText('Apps by signature status');
    expect(countFor('verified')).toBe('2');
    expect(countFor('unsigned')).toBe('1');
    expect(countFor('unverifiable')).toBe('3');
    expect(countFor('not-recorded')).toBe('2');
  });

  it('breaks the recorded verdicts down by trust root', async () => {
    list.mockResolvedValue({
      items: [
        dep('a', recorded({ trustSource: 'official' })),
        dep('b', recorded({ trustSource: 'official', status: 'unsigned' })),
        dep('c', recorded({ trustSource: 'operator' })),
        dep('d', recorded({ trustSource: 'none', status: 'unverifiable' })),
        dep('e', { status: 'not-recorded' }),
      ],
      page: 1,
      limit: 500,
      total: 5,
    });
    renderCard();

    const bySource = await screen.findByLabelText('Verdicts by trust root');
    const count = (s: string) => bySource.querySelector(`[data-trust-source="${s}"] dd`)?.textContent;
    expect(count('official')).toBe('2');
    expect(count('operator')).toBe('1');
    expect(count('none')).toBe('1');
  });

  it('counts the verdicts recorded before the trust configuration changed', async () => {
    list.mockResolvedValue({
      items: [
        dep('a', recorded({ trustChanged: true })),
        dep('b', recorded({ status: 'unsigned', trustChanged: true })),
        dep('c', recorded({ trustChanged: false })),
      ],
      page: 1,
      limit: 500,
      total: 3,
    });
    renderCard();

    const line = await screen.findByTestId('trust-changed-count');
    expect(line).toHaveTextContent('2 apps have a verdict recorded before the trust configuration changed.');
  });

  it('says so when no verdict predates a trust change', async () => {
    list.mockResolvedValue({ items: [dep('a', recorded({}))], page: 1, limit: 500, total: 1 });
    renderCard();

    expect(await screen.findByTestId('trust-changed-count')).toHaveTextContent(
      'No verdict was recorded under a trust configuration that has since changed.',
    );
  });

  it('links to every deployment, under its status', async () => {
    list.mockResolvedValue({
      items: [dep('a', recorded({})), dep('b', recorded({ status: 'unverifiable', trustSource: 'none' })), dep('c')],
      page: 1,
      limit: 500,
      total: 3,
    });
    renderCard();

    for (const id of ['a', 'b', 'c']) {
      const link = await screen.findByRole('link', { name: `App ${id}` });
      expect(link).toHaveAttribute('href', `/deployments/${id}`);
    }
    const notChecked = screen.getByRole('heading', { name: SIGNATURE_LABEL.unverifiable }).parentElement!;
    expect(within(notChecked).getByRole('link', { name: 'App b' })).toBeInTheDocument();
  });

  it('only `verified` says verified, and `unverifiable` is neutral, never a failure', async () => {
    list.mockResolvedValue({
      items: [dep('d', recorded({ status: 'unverifiable', trustSource: 'none' })), dep('e', recorded({ status: 'unsigned' }))],
      page: 1,
      limit: 500,
      total: 2,
    });
    renderCard();

    await screen.findByLabelText('Apps by signature status');
    for (const status of ['unsigned', 'unverifiable', 'not-recorded']) {
      const row = document.querySelector(`[aria-label="Apps by signature status"] [data-status="${status}"]`)!;
      expect(row.textContent?.toLowerCase()).not.toContain('verified');
    }
    const neutral = document.querySelector('[aria-label="Apps by signature status"] [data-status="unverifiable"] dt span')!;
    expect(neutral.className).not.toMatch(/danger|error|red/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the read failure and no counts, rather than zeros', async () => {
    failWith = new Error('HTTP 503');
    renderCard();

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the installed apps: HTTP 503');
    expect(screen.queryByLabelText('Apps by signature status')).toBeNull();
  });

  it('says when it counted fewer apps than are installed', async () => {
    list.mockResolvedValue({ items: [dep('a', recorded({}))], page: 1, limit: 500, total: 501 });
    renderCard();

    expect(await screen.findByRole('note')).toHaveTextContent('Counting 1 of 501 installed apps.');
  });
});
