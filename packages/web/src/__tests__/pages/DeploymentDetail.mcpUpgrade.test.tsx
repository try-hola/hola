import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AppMcpEndpoint, GetDeploymentResponse } from '@hola/shared';
import { globalCache } from '../../utils/cache';
import { ADMIN } from '../helpers/mcp';

// Spec 002, slice 05 (D05-9, D05-10): the upgrade dialog lists the MCP endpoints the target
// version adds or changes, unticked, and sends only what the operator ticks. An upgrade is
// never blocked by an unanswered MCP endpoint.
const deploymentId = 'notes-aaa111';
const ep = (id: string, over: Partial<AppMcpEndpoint> = {}): AppMcpEndpoint => ({
  id, transport: 'streamable-http', service: 'web', port: 8080, path: `/${id}`, auth: { mode: 'none' }, ...over,
});

const current: AppMcpEndpoint[] = [ep('main'), ep('docs', { port: 8081 })];
let target: AppMcpEndpoint[] | undefined;
let versionDetailFails = false;

const deployment = (): GetDeploymentResponse => ({
  id: deploymentId, name: 'Team notes', app: 'notes', icon: '📦', status: 'running', version: '1.0.0',
  resources: { cpu: '5%', memory: '64MB' }, ports: [], lastUpdated: new Date().toISOString(),
  updateAvailable: true, latestVersion: '2.0.0',
  contracts: {
    accepts: ['mcp@1'],
    mcp: {
      endpoints: current,
      resolution: { main: { status: 'ok', path: '/main' }, docs: { status: 'ok', path: '/docs' } },
      participation: [{ endpointId: 'main', state: 'declared' }, { endpointId: 'docs', state: 'declared' }],
    },
  },
});

const promote = vi.fn(async (_id: string, _body?: Record<string, unknown>) => ({ deploymentId, releaseId: 'r1', jobId: 'j1' }));
const versionDetail = vi.fn(async (_app: string, _version: string) => {
  if (versionDetailFails) throw new Error('catalog unavailable');
  return { id: 'notes', version: '2.0.0', ...(target ? { mcp: target } : {}) };
});

vi.mock('../../utils/api-hybrid', () => ({
  api: {
    me: async () => ADMIN,
    deployments: {
      byId: async () => deployment(),
      config: async () => ({ appEnv: [], systemOverrides: {} }),
      history: async () => ({ items: [], page: 1, limit: 10, total: 0 }),
      updateCheck: async () => ({ installedVersion: '1.0.0', latestVersion: '2.0.0', updateAvailable: true, path: { ok: true } }),
      profiles: { get: async () => ({ declared: [], selected: [] }), set: async () => ({}) },
      tailscaleIngress: { get: async () => ({ setting: null, credentialHeld: false, defaults: { backend: { service: 'web', port: 8080 }, services: ['web'], tag: 't', mode: 'https', listenPort: 443, requiresForwardAuthAcknowledgement: false, exposure: 'both', tailscaleOnlySupported: true }, status: { state: 'off', message: 'off', observedAt: 'x' }, guidance: { prerequisites: [], steps: [], exampleGrant: '', exampleAutoApprover: '', notes: [] } }) },
      promote: (id: string, body?: Record<string, unknown>) => promote(id, body),
    },
    catalog: {
      appById: async () => ({ id: 'notes', name: 'Notes', description: '', icon: '📦', category: 'apps', rating: 0, downloads: 0, tags: [], featured: false, source: 'hola', trust: 'verified', channels: ['stable'] }),
      versionDetail: (app: string, version: string) => versionDetail(app, version),
    },
    contracts: { list: async () => ({ items: [] }) },
  },
}));

const { DeploymentDetail } = await import('../../pages/DeploymentDetail');

const WAIT = { timeout: 5000 };

function renderDetail() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/deployments/${deploymentId}?tab=configuration`]}>
        <Routes>
          <Route path="/deployments/:deploymentId" element={<DeploymentDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openDialog() {
  fireEvent.click(await screen.findByRole('button', { name: /upgrade to 2\.0\.0/i }, WAIT));
  return screen.findByRole('dialog', undefined, WAIT);
}
const confirmIn = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: /^upgrade to 2\.0\.0$/i }));

beforeEach(() => {
  globalCache.clear();
  target = [ep('main'), ep('docs', { port: 9000 }), ep('extra', { auth: { mode: 'bearer', secretEnv: 'EXTRA_TOKEN' } })];
  versionDetailFails = false;
  promote.mockClear();
  versionDetail.mockClear();
});
afterEach(cleanup);

describe('upgrade dialog MCP block', () => {
  it('lists only added or changed endpoints, all unticked', async () => {
    renderDetail();
    const dialog = await openDialog();
    const group = await within(dialog).findByRole('group', { name: /mcp endpoints/i }, WAIT);
    const boxes = within(group).getAllByRole('checkbox');
    expect(boxes.map((b) => b.closest('label')!.getAttribute('data-testid'))).toEqual(['mcp-consent-docs', 'mcp-consent-extra']);
    for (const b of boxes) expect(b).not.toBeChecked();
    expect(within(group).getByTestId('mcp-consent-docs')).toHaveTextContent(/changed/i);
    expect(within(group).getByTestId('mcp-consent-extra')).toHaveTextContent(/new/i);
    expect(within(group).getByTestId('mcp-consent-extra')).toHaveTextContent(/cannot narrow what that credential can do/i);
    expect(versionDetail).toHaveBeenCalledWith('notes', '2.0.0');
  });

  it('upgrades with no mcpConsents when nothing is ticked', async () => {
    renderDetail();
    const dialog = await openDialog();
    await within(dialog).findByRole('group', { name: /mcp endpoints/i }, WAIT);
    confirmIn(dialog);
    await waitFor(() => expect(promote).toHaveBeenCalledWith(deploymentId, undefined), WAIT);
  });

  it('sends only the ticked endpoint as mcpConsents', async () => {
    renderDetail();
    const dialog = await openDialog();
    const group = await within(dialog).findByRole('group', { name: /mcp endpoints/i }, WAIT);
    fireEvent.click(within(group).getByRole('checkbox', { name: /extra/ }));
    confirmIn(dialog);
    await waitFor(() => expect(promote).toHaveBeenCalledWith(deploymentId, { mcpConsents: ['extra'] }), WAIT);
  });

  it('shows no block when the target adds or changes nothing', async () => {
    target = [...current];
    renderDetail();
    const dialog = await openDialog();
    await waitFor(() => expect(versionDetail).toHaveBeenCalled(), WAIT);
    expect(within(dialog).queryByRole('group', { name: /mcp endpoints/i })).toBeNull();
    confirmIn(dialog);
    await waitFor(() => expect(promote).toHaveBeenCalledWith(deploymentId, undefined), WAIT);
  });

  it('never blocks the upgrade when the target manifest cannot be read', async () => {
    versionDetailFails = true;
    renderDetail();
    const dialog = await openDialog();
    await waitFor(() => expect(versionDetail).toHaveBeenCalled(), WAIT);
    expect(within(dialog).queryByRole('group', { name: /mcp endpoints/i })).toBeNull();
    confirmIn(dialog);
    await waitFor(() => expect(promote).toHaveBeenCalledWith(deploymentId, undefined), WAIT);
  });
});
