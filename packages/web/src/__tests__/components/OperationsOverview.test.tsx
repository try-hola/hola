// Spec 016 US8: the operations overview shows only measured state — nothing
// before a run, Unknown for what the server could not measure — and is
// keyboard-operable.
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DiagnosticsReport } from '@hola/shared';

const diagnostics = vi.fn<() => Promise<DiagnosticsReport>>();
vi.mock('../../utils/api-hybrid', () => ({ api: { system: { diagnostics } } }));

const { OperationsOverview } = await import('../../components/dashboard/OperationsOverview');

function renderIt() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><OperationsOverview /></QueryClientProvider>);
}

const REPORT: DiagnosticsReport = {
  generatedAt: '2026-12-15T10:00:00.000Z',
  version: '0.11.0',
  overall: 'fail',
  checks: [
    { id: 'docker', area: 'docker', status: 'pass', summary: 'Docker daemon is reachable' },
    { id: 'tls-dashboard', area: 'tls', status: 'warn', summary: 'Certificate for apps.example.com expires in under 21 days', evidence: '18 days left', action: 'Check the ACME log' },
    { id: 'jobs-failed', area: 'health', status: 'fail', summary: '1 failed job in the last 24 hours', action: 'Inspect with: hola logs dep-1' },
    { id: 'catalog', area: 'catalog', status: 'unknown', summary: 'Catalog refresh did not complete' },
  ],
};

beforeEach(() => { diagnostics.mockReset(); });

describe('OperationsOverview', () => {
  it('does not fetch or claim health before the operator runs it', () => {
    renderIt();
    expect(diagnostics).not.toHaveBeenCalled();
    expect(screen.getByText(/Not checked yet/)).toBeInTheDocument();
    expect(screen.queryByText('OK')).not.toBeInTheDocument();
  });

  it('runs on request (keyboard-activatable button) and lists problems first, with text labels', async () => {
    diagnostics.mockResolvedValue(REPORT);
    renderIt();
    const button = screen.getByRole('button', { name: 'Run checks' });
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByText('1 failed job in the last 24 hours')).toBeInTheDocument());
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items[0]).toContain('Failing');
    expect(items[1]).toContain('Warning');
    expect(items[2]).toContain('Unknown');
    expect(screen.getByText('→ Inspect with: hola logs dep-1')).toBeInTheDocument();
    expect(screen.getByText('1 checks passed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run again' })).toBeInTheDocument();
  });

  it('explains a 403 instead of showing an empty or healthy state', async () => {
    diagnostics.mockRejectedValue(Object.assign(new Error('Forbidden'), { status: 403 }));
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: 'Run checks' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Only administrators can run operations checks.');
  });
});
