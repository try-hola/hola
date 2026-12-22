import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { AppMcpEndpoint, CreateDeploymentFromDraftRequest, CreateDraftResponse, Draft } from '@hola/shared';
import { globalCache } from '../../utils/cache';
import { clickNext as wizardNext } from '../helpers/wizard';

// Spec 002, slice 05 (D05-9, D05-10): the install wizard's optional MCP block. MCP is
// unticked by default, only ticked endpoints are sent, a bearer endpoint says what the
// upstream credential means, and an app without `mcp@1` shows nothing and sends nothing.
const draftId = 'draft-mcp-test';

const endpoints: AppMcpEndpoint[] = [
  { id: 'main', transport: 'streamable-http', service: 'web', port: 8080, path: '/mcp', auth: { mode: 'none' } },
  {
    id: 'docs',
    transport: 'streamable-http',
    service: 'web',
    port: 8081,
    path: '/docs',
    auth: { mode: 'bearer', secretEnv: 'DOCS_TOKEN' },
  },
];

let draftMcp: AppMcpEndpoint[] | undefined = endpoints;
const makeDraft = (overrides: Partial<Draft> = {}): Draft => ({
  draftId,
  appId: 'notes',
  version: '1.0.0',
  systemOverrides: {},
  appEnv: [],
  ports: [],
  files: [],
  ...(draftMcp ? { mcp: draftMcp } : {}),
  ...overrides,
});

const create = vi.fn(async (_req: CreateDeploymentFromDraftRequest) => ({
  deploymentId: 'dep1',
  releaseId: 'r1',
  jobId: 'j1',
}));

const draftsApi = {
  // #763: the create response carries the declared endpoints, as the server now returns them.
  create: vi.fn(async (): Promise<CreateDraftResponse> => ({
    draftId,
    app: { id: 'notes', name: 'Notes', icon: '📦' },
    systemEnv: [],
    appEnv: [],
    defaults: { ports: [], volumes: [] },
    ...(draftMcp ? { mcp: draftMcp } : {}),
  })),
  byId: vi.fn(async () => makeDraft()),
  update: vi.fn(async (_id: string, updates: Partial<Draft>) => ({ ok: true as const, draft: makeDraft(updates) })),
  remove: vi.fn(async () => ({ ok: true as const })),
  validate: vi.fn(async () => ({ ok: true, errors: [], warnings: [] })),
  preflight: vi.fn(async () => ({ ok: true, checks: [] })),
  finalize: vi.fn(async () => ({ spec: {}, checksum: 'x' })),
};

const restoreCandidates = vi.fn(async (appId: string) => ({
  appId,
  lineages: [],
  defaultCandidateId: null,
  requiresExplicitChoice: false,
}));

vi.mock('../../utils/api-hybrid', () => ({
  api: {
    drafts: draftsApi,
    deployments: {
      create: (data: CreateDeploymentFromDraftRequest) => create(data),
      subdomainAvailable: vi.fn(async (subdomain: string) => ({
        subdomain,
        host: `${subdomain}.local.hola`,
        available: true,
      })),
    },
    restoreCandidates: (appId: string) => restoreCandidates(appId),
  },
}));

const { InstallWizard } = await import('../../pages/InstallWizard');

async function renderWizard() {
  render(
    <MemoryRouter initialEntries={['/install/notes']}>
      <Routes>
        <Route path="/install/:appId" element={<InstallWizard />} />
        <Route path="/deployments" element={<div>Deployments</div>} />
      </Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: /next/i })).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: /next/i }));
}

async function clickNext(expectStep: string) {
  await wizardNext({ draftsApi, expectStep });
}

async function installToTheEnd() {
  await clickNext('Compose Override');
  await clickNext('Additional Files');
  await clickNext('Advanced Options');
  await clickNext('Validate & Preflight');
  await clickNext('Summary & Confirm');
  fireEvent.click(screen.getByRole('button', { name: /^install$/i }));
  await waitFor(() => expect(create).toHaveBeenCalled());
  return create.mock.calls[0]![0];
}

const WAIT = { timeout: 5000 };
const block = () => screen.findByRole('group', { name: /mcp endpoints \(optional\)/i }, WAIT);

beforeEach(() => {
  globalCache.clear();
  draftMcp = endpoints;
  create.mockClear();
  draftsApi.create.mockClear();
  draftsApi.byId.mockClear();
  draftsApi.update.mockClear();
  restoreCandidates.mockClear();
});
afterEach(cleanup);

describe('InstallWizard optional MCP block', () => {
  it('lists the declared endpoints, every one unticked', async () => {
    await renderWizard();
    const group = await block();
    const boxes = within(group).getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    for (const b of boxes) expect(b).not.toBeChecked();
    expect(within(group).getByText('web:8080/mcp')).toBeInTheDocument();
    // Optional means the wizard does not wait for an answer.
    expect(screen.getByRole('button', { name: /next/i })).not.toBeDisabled();
  });

  it('reads the endpoints from the create response: no second draft read is needed for them (#763)', async () => {
    // The stored draft, if it were read, would say nothing about MCP: only the create response does.
    draftsApi.byId.mockImplementation(async () => ({ ...makeDraft(), mcp: undefined }));
    try {
      await renderWizard();
      const group = await block();
      expect(within(group).getAllByRole('checkbox')).toHaveLength(2);
      // The wizard used to read the stored draft a second time just for this block.
      expect(draftsApi.byId).not.toHaveBeenCalled();
    } finally {
      draftsApi.byId.mockImplementation(async () => makeDraft());
    }
  });

  it('sends only the ticked endpoint ids as mcpConsents', async () => {
    await renderWizard();
    const group = await block();
    fireEvent.click(within(group).getByRole('checkbox', { name: /main/ }));
    const arg = await installToTheEnd();
    expect(arg.mcpConsents).toEqual(['main']);
  });

  it('sends no mcpConsents at all when nothing is ticked', async () => {
    await renderWizard();
    await block();
    const arg = await installToTheEnd();
    expect('mcpConsents' in arg).toBe(false);
  });

  it('shows an endpoint whose optional bound setting is empty as not in use, and never sends it (#767)', async () => {
    draftMcp = [
      ...endpoints,
      {
        id: 'bank2',
        transport: 'streamable-http',
        service: 'web',
        port: 8082,
        path: '/m/{bank}/',
        params: { bank: { env: 'BANK_2' } },
        auth: { mode: 'none' },
      },
    ];
    draftsApi.create.mockImplementationOnce(async () => ({
      draftId,
      app: { id: 'notes', name: 'Notes', icon: '📦' },
      systemEnv: [],
      appEnv: [{ key: 'BANK_2', value: '', isSecret: false, required: false }],
      defaults: { ports: [], volumes: [] },
      mcp: draftMcp,
    }));
    await renderWizard();
    const group = await block();
    const box = within(group).getByRole('checkbox', { name: /bank2/ });
    expect(box).toBeDisabled();
    expect(within(within(group).getByTestId('mcp-consent-bank2')).getByText(/not in use/i)).toHaveTextContent('BANK_2');
    fireEvent.click(box);
    fireEvent.click(within(group).getByRole('checkbox', { name: /main/ }));
    const arg = await installToTheEnd();
    expect(arg.mcpConsents).toEqual(['main']);
  });

  it('takes a ticked endpoint back out again', async () => {
    await renderWizard();
    const group = await block();
    const box = within(group).getByRole('checkbox', { name: /main/ });
    fireEvent.click(box);
    fireEvent.click(box);
    const arg = await installToTheEnd();
    expect('mcpConsents' in arg).toBe(false);
  });

  it('discloses what the upstream credential means for a bearer endpoint, without ticking', async () => {
    await renderWizard();
    const group = await block();
    const docs = within(group).getByRole('checkbox', { name: /docs/ }).closest('label')!;
    expect(docs).toHaveTextContent(/every call through any granted profile uses this app’s credential/i);
    expect(docs).toHaveTextContent(/cannot narrow what that credential can do/i);
    const main = within(group).getByRole('checkbox', { name: /main/ }).closest('label')!;
    expect(main).not.toHaveTextContent(/uses this app’s credential/i);
  });

  it('says consent is separate from granting a profile and switching MCP on', async () => {
    await renderWizard();
    const group = await block();
    expect(group).toHaveTextContent(/does not give any profile access/i);
  });

  it('shows nothing and sends nothing for an app without mcp@1', async () => {
    draftMcp = undefined;
    await renderWizard();
    await waitFor(() => expect(draftsApi.create).toHaveBeenCalled());
    await screen.findByText(/Install Notes/i, undefined, WAIT);
    expect(screen.queryByRole('group', { name: /mcp endpoints/i })).toBeNull();
    expect(screen.queryByTestId('mcp-support-line')).toBeNull();
    const arg = await installToTheEnd();
    expect('mcpConsents' in arg).toBe(false);
  });
});
