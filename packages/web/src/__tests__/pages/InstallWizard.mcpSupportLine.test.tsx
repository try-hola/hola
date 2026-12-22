import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { AppMcpEndpoint, CreateDraftResponse, Draft } from '@hola/shared';
import { globalCache } from '../../utils/cache';

// Spec 002, slice 05 (D05-15): the app detail an operator reads before installing says whether
// the version declares MCP endpoints. It reads the version's manifest only; whether MCP is enabled
// or healthy on this host, and an app's qualification, play no part in it.
const draftId = 'draft-mcp-line';
let mcp: AppMcpEndpoint[] | undefined;
const endpoint = (id: string): AppMcpEndpoint => ({
  id,
  transport: 'streamable-http',
  service: 'web',
  port: 8080,
  path: `/${id}`,
  auth: { mode: 'none' },
});

const draftsApi = {
  create: vi.fn(async (): Promise<CreateDraftResponse> => ({
    draftId,
    app: { id: 'notes', name: 'Notes', icon: '📦' },
    systemEnv: [],
    appEnv: [],
    defaults: { ports: [], volumes: [] },
    ...(mcp ? { mcp } : {}),
  })),
  byId: vi.fn(async (): Promise<Draft> => ({
    draftId,
    appId: 'notes',
    version: '1.0.0',
    systemOverrides: {},
    appEnv: [],
    ports: [],
    files: [],
    ...(mcp ? { mcp } : {}),
  })),
  update: vi.fn(async () => ({ ok: true as const })),
  remove: vi.fn(async () => ({ ok: true as const })),
};
// If the support line asked the MCP control plane anything, these would be called.
const mcpStatus = vi.fn(async () => ({ effective: 'off' }));

vi.mock('../../utils/api-hybrid', () => ({
  api: {
    drafts: draftsApi,
    deployments: {
      create: vi.fn(),
      subdomainAvailable: vi.fn(async (s: string) => ({ subdomain: s, host: s, available: true })),
    },
    restoreCandidates: async (appId: string) => ({
      appId,
      lineages: [],
      defaultCandidateId: null,
      requiresExplicitChoice: false,
    }),
    mcp: { status: mcpStatus },
  },
}));

const { InstallWizard } = await import('../../pages/InstallWizard');

const renderWizard = async () => {
  render(
    <MemoryRouter initialEntries={['/install/notes']}>
      <Routes>
        <Route path="/install/:appId" element={<InstallWizard />} />
      </Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: /next/i })).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: /next/i }));
};

beforeEach(() => {
  globalCache.clear();
  mcp = undefined;
  mcpStatus.mockClear();
});
afterEach(cleanup);

describe('MCP support line on the app detail', () => {
  it('says how many endpoints the version declares, off until enabled', async () => {
    mcp = [endpoint('main'), endpoint('docs')];
    await renderWizard();
    expect(await screen.findByTestId('mcp-support-line', undefined, { timeout: 5000 })).toHaveTextContent(
      'MCP: 2 endpoints (off until enabled)',
    );
  });

  it('uses the singular for one endpoint', async () => {
    mcp = [endpoint('main')];
    await renderWizard();
    expect(await screen.findByTestId('mcp-support-line', undefined, { timeout: 5000 })).toHaveTextContent(
      'MCP: 1 endpoint (off until enabled)',
    );
  });

  it('is there whatever the provider state is, and never asks for it', async () => {
    mcp = [endpoint('main')];
    await renderWizard();
    await screen.findByTestId('mcp-support-line', undefined, { timeout: 5000 });
    await waitFor(() => expect(draftsApi.create).toHaveBeenCalled());
    expect(mcpStatus).not.toHaveBeenCalled();
  });

  it('is absent for an app that declares none', async () => {
    await renderWizard();
    await screen.findByText(/Install Notes/i, undefined, { timeout: 5000 });
    expect(screen.queryByTestId('mcp-support-line')).toBeNull();
  });

  it('is not a qualification badge and does not touch one', async () => {
    mcp = [endpoint('main')];
    await renderWizard();
    const line = await screen.findByTestId('mcp-support-line', undefined, { timeout: 5000 });
    expect(line.closest('[data-testid="qualification-badge"]')).toBeNull();
    expect(screen.queryByTestId('qualification-badge')).toBeNull();
  });
});
