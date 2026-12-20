import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  AddDeploymentGrantsRequest,
  AppMcpEndpoint,
  GetDeploymentResponse,
  PatchDeploymentRequest,
  PatchDeploymentResponse,
  Principal,
} from '@hola/shared';
import { globalCache } from '../../utils/cache';
import { ADMIN, READ_ONLY, httpError } from '../helpers/mcp';

// Spec 002, slice 05 (D05-9): the deployment page's MCP section. Enable and consent, revoke and
// disable-all go through the grant routes; each is its own explicit act and confirms first.
const deploymentId = 'notes-aaa111';

const endpoints: AppMcpEndpoint[] = [
  { id: 'main', transport: 'streamable-http', service: 'web', port: 8080, path: '/mcp', auth: { mode: 'none' } },
  {
    id: 'docs',
    transport: 'streamable-http',
    service: 'web',
    port: 8081,
    path: '/docs/{space}',
    params: { space: { env: 'SPACE' } },
    auth: { mode: 'bearer', secretEnv: 'DOCS_TOKEN' },
  },
  { id: 'bad', transport: 'streamable-http', service: 'ghost', port: 9, path: '/x', auth: { mode: 'none' } },
];

let deployment: GetDeploymentResponse;
const baseDeployment = (): GetDeploymentResponse => ({
  id: deploymentId,
  name: 'Team notes',
  app: 'notes',
  icon: '📦',
  status: 'running',
  version: '1.0.0',
  resources: { cpu: '5%', memory: '64MB' },
  ports: [],
  lastUpdated: new Date().toISOString(),
  contracts: {
    accepts: ['mcp@1'],
    mcp: {
      endpoints,
      resolution: {
        main: { status: 'ok', path: '/mcp' },
        docs: { status: 'ok', path: '/docs/team' },
        bad: { status: 'invalid', reason: 'service-missing' },
      },
      participation: [
        { endpointId: 'main', state: 'declared' },
        { endpointId: 'docs', state: 'denied', reason: 'not-running' },
        { endpointId: 'bad', state: 'invalid', reason: 'service-missing' },
      ],
    },
  },
});

let principal: Principal = ADMIN;
const grantsAdd = vi.fn(async (_id: string, _body: AddDeploymentGrantsRequest) => ({ deploymentId }));
const grantsRevoke = vi.fn(async (_id: string, _grant: string) => ({ deploymentId }));
const update = vi.fn(async (_id: string, _body: PatchDeploymentRequest): Promise<PatchDeploymentResponse> => ({
  ok: true as const,
}));
let failures: { add?: unknown; revoke?: unknown } = {};

vi.mock('../../utils/api-hybrid', () => ({
  api: {
    me: async () => principal,
    deployments: {
      byId: async () => deployment,
      config: async () => ({ appEnv: [{ key: 'SPACE', value: 'team', isSecret: false }], systemOverrides: {} }),
      history: async () => ({ items: [], page: 1, limit: 10, total: 0 }),
      updateCheck: async () => ({ updateAvailable: false }),
      profiles: { get: async () => ({ declared: [], selected: [] }), set: async () => ({}) },
      tailscaleIngress: {
        get: async () => ({
          setting: null,
          credentialHeld: false,
          defaults: {
            backend: { service: 'web', port: 8080 },
            services: ['web'],
            tag: 't',
            mode: 'https',
            listenPort: 443,
            requiresForwardAuthAcknowledgement: false,
            exposure: 'both',
            tailscaleOnlySupported: true,
          },
          status: { state: 'off', message: 'off', observedAt: 'x' },
          guidance: { prerequisites: [], steps: [], exampleGrant: '', exampleAutoApprover: '', notes: [] },
        }),
      },
      update: (id: string, body: PatchDeploymentRequest) => update(id, body),
      grants: {
        add: async (id: string, body: AddDeploymentGrantsRequest) => {
          if (failures.add) throw failures.add;
          return grantsAdd(id, body);
        },
        revoke: async (id: string, grant: string) => {
          if (failures.revoke) throw failures.revoke;
          return grantsRevoke(id, grant);
        },
      },
    },
    catalog: {
      appById: async () => ({
        id: 'notes',
        name: 'Notes',
        description: '',
        icon: '📦',
        category: 'apps',
        rating: 0,
        downloads: 0,
        tags: [],
        featured: false,
        source: 'hola',
        trust: 'verified',
        channels: ['stable'],
      }),
    },
    contracts: { list: async () => ({ items: [] }) },
  },
}));

const { DeploymentDetail } = await import('../../pages/DeploymentDetail');

const WAIT = { timeout: 5000 };

function renderDetail(tab = 'permissions') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/deployments/${deploymentId}?tab=${tab}`]}>
        <Routes>
          <Route path="/deployments/:deploymentId" element={<DeploymentDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  globalCache.clear();
  deployment = baseDeployment();
  principal = ADMIN;
  failures = {};
  grantsAdd.mockClear();
  grantsRevoke.mockClear();
  update.mockClear();
});
afterEach(cleanup);

const sectionOf = async () => screen.findByRole('region', { name: /mcp endpoints/i }, WAIT);
const card = (section: HTMLElement, id: string) => within(section).getByTestId(`mcp-endpoint-${id}`);

describe('DeploymentDetail MCP section', () => {
  it('lists each declared endpoint with its participation and the reason', async () => {
    renderDetail();
    const section = await sectionOf();

    expect(within(card(section, 'main')).getByText(/declared, not enabled/i)).toBeInTheDocument();
    expect(within(card(section, 'main')).getByText('web:8080/mcp')).toBeInTheDocument();
    // A path with a placeholder shows the concrete path it resolved to.
    expect(within(card(section, 'docs')).getByText('web:8081/docs/team')).toBeInTheDocument();
    expect(within(card(section, 'docs')).getByText(/held back/i)).toHaveTextContent(/not-running/);
    expect(within(card(section, 'bad')).getByText(/cannot be enabled/i)).toHaveTextContent(/service-missing/);
    // An invalid endpoint cannot be consented to.
    expect(within(card(section, 'bad')).queryByRole('button', { name: /enable/i })).toBeNull();
  });

  it('shows an unused endpoint neutrally, names the empty setting, and offers no consent (#767)', async () => {
    const base = baseDeployment();
    const mcp = base.contracts!.mcp!;
    deployment = {
      ...base,
      contracts: {
        ...base.contracts,
        mcp: {
          ...mcp,
          resolution: { ...mcp.resolution, docs: { status: 'unused', setting: 'SPACE' } },
          participation: mcp.participation.map((p) =>
            p.endpointId === 'docs' ? { endpointId: 'docs', state: 'unused' as const } : p,
          ),
        },
      },
    };
    renderDetail();
    const section = await sectionOf();
    const docs = card(section, 'docs');
    const pill = within(docs).getByText(/not in use/i, { selector: 'span' });
    expect(pill).not.toHaveTextContent(/cannot be enabled/i);
    expect(within(docs).getByText(/is empty/i)).toHaveTextContent('SPACE');
    expect(within(docs).queryByRole('button', { name: /consent/i })).toBeNull();
  });

  it('shows no MCP section for a release that declares no endpoint', async () => {
    deployment = { ...baseDeployment(), contracts: { accepts: [] } };
    renderDetail();
    await screen.findByTestId('grants-panel', undefined, WAIT);
    expect(screen.queryByRole('region', { name: /mcp endpoints/i })).toBeNull();
  });

  it('enables and consents with mcpConsents, after the operator confirms', async () => {
    renderDetail();
    const section = await sectionOf();
    fireEvent.click(await within(section).findByRole('button', { name: /enable and consent to main/i }, WAIT));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('web:8080/mcp');
    expect(grantsAdd).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: /^enable and consent$/i }));

    await waitFor(() => expect(grantsAdd).toHaveBeenCalledTimes(1));
    expect(grantsAdd).toHaveBeenCalledWith(deploymentId, { mcpConsents: ['main'] });
    expect(await screen.findByRole('status', undefined, WAIT)).toHaveTextContent(/consent recorded for main/i);
  });

  it('tells the operator what a bearer endpoint exposes before consent', async () => {
    renderDetail();
    const section = await sectionOf();
    // `docs` is held back (not running) but its consent is still the operator's to give.
    fireEvent.click(await within(section).findByRole('button', { name: /enable and consent to docs/i }, WAIT));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/every call through any granted profile uses this app’s credential/i);
    expect(dialog).toHaveTextContent(/cannot narrow what that credential can do/i);
    expect(dialog).toHaveTextContent('DOCS_TOKEN');
  });

  it('a plain endpoint carries no upstream-credential disclosure', async () => {
    renderDetail();
    const section = await sectionOf();
    fireEvent.click(await within(section).findByRole('button', { name: /enable and consent to main/i }, WAIT));
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/uses this app’s credential/i);
  });

  it('shows a 403 as needing an administrator and records nothing', async () => {
    failures.add = httpError(403, 'Forbidden');
    renderDetail();
    const section = await sectionOf();
    fireEvent.click(await within(section).findByRole('button', { name: /enable and consent to main/i }, WAIT));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^enable and consent$/i }));
    expect(
      await within(screen.getByRole('dialog')).findByText(/needs an administrator/i, undefined, WAIT),
    ).toBeInTheDocument();
    expect(grantsAdd).not.toHaveBeenCalled();
  });

  it('confirms before revoking one endpoint, and sends the mcp: grant id', async () => {
    deployment = {
      ...baseDeployment(),
      mcpEnabled: true,
      mcpConsents: [
        {
          endpointId: 'main',
          releaseId: 'r1',
          targetId: 'ledgeraaaaaa',
          snapshot: { service: 'web', port: 8080, path: '/mcp', authMode: 'none' },
          consentedAt: '2026-12-18T10:00:00.000Z',
          consentedBy: 'Administrator',
        },
      ],
    };
    deployment.contracts!.mcp!.participation[0] = { endpointId: 'main', state: 'active' };
    renderDetail();
    const section = await sectionOf();
    fireEvent.click(await within(section).findByRole('button', { name: /revoke consent for main/i }, WAIT));

    const dialog = screen.getByRole('dialog');
    expect(grantsRevoke).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: /^cancel$/i }));
    expect(grantsRevoke).not.toHaveBeenCalled();

    fireEvent.click(await within(section).findByRole('button', { name: /revoke consent for main/i }, WAIT));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^revoke consent$/i }));
    await waitFor(() => expect(grantsRevoke).toHaveBeenCalledWith(deploymentId, 'mcp:main'));
  });

  it('confirms before disabling MCP for the app, and sends mcp:*', async () => {
    deployment = {
      ...baseDeployment(),
      mcpEnabled: true,
      mcpConsents: [
        {
          endpointId: 'main',
          releaseId: 'r1',
          targetId: 'ledgeraaaaaa',
          snapshot: { service: 'web', port: 8080, path: '/mcp', authMode: 'none' },
          consentedAt: '2026-12-18T10:00:00.000Z',
        },
      ],
    };
    renderDetail();
    const section = await sectionOf();
    fireEvent.click(await within(section).findByRole('button', { name: /disable mcp for this app/i }, WAIT));
    expect(grantsRevoke).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^disable mcp$/i }));
    await waitFor(() => expect(grantsRevoke).toHaveBeenCalledWith(deploymentId, 'mcp:*'));
  });

  it('offers no control to a principal who cannot manage grants, but still shows the state', async () => {
    principal = READ_ONLY;
    deployment.mcpEnabled = true;
    renderDetail();
    const section = await sectionOf();
    expect(within(card(section, 'main')).getByText(/declared, not enabled/i)).toBeInTheDocument();
    // Wait for the capability read to settle, then check nothing appeared.
    await new Promise((r) => setTimeout(r, 50));
    expect(within(section).queryByRole('button')).toBeNull();
  });

  it('links to Settings → MCP', async () => {
    renderDetail();
    const section = await sectionOf();
    expect(within(section).getByRole('link', { name: /settings/i })).toHaveAttribute('href', '/settings/mcp');
  });

  it('shows the re-consent warning from a parameter change response', async () => {
    update.mockResolvedValueOnce({
      ok: true as const,
      warnings: ['MCP endpoint docs needs consent again.'],
      mcpWarnings: [{ code: 'MCP_RECONSENT_REQUIRED', endpointId: 'docs' }],
    });
    renderDetail('configuration');
    await waitFor(() => expect(screen.getByText('SPACE')).toBeInTheDocument(), WAIT);
    fireEvent.click(screen.getByRole('button', { name: /edit configuration/i }));
    fireEvent.change(await screen.findByDisplayValue('team'), { target: { value: 'ops' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    const warning = await screen.findByTestId('mcp-reconsent-warning', undefined, WAIT);
    expect(warning).toHaveTextContent('docs');
    expect(warning).toHaveTextContent(/consent again/i);

    // The warning leads to where the consent is given again.
    fireEvent.click(within(warning).getByRole('button', { name: /permissions tab/i }));
    const section = await sectionOf();
    expect(within(card(section, 'docs')).getByText(/consent again/i)).toBeInTheDocument();
  });
});
