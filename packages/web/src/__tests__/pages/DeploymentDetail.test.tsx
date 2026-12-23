import { render, screen, fireEvent, waitFor, cleanup, act, within } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  AppEnvVar,
  GetDeploymentResponse,
  GetDeploymentConfigResponse,
  PatchDeploymentRequest,
  PatchDeploymentResponse,
  RollbackRequest,
  RollbackTarget,
  GetTailscaleIngressResponse,
  SetTailscaleIngressRequest,
  SetTailscaleIngressResponse,
  DisableTailscaleIngressResponse,
  TailscaleIngressSetting,
  SSEEvent,
  SSEConnectionState,
} from '@hola/shared';
import { globalCache } from '../../utils/cache';
import { handleGlobalEvent, useGlobalQueryEvents } from '../../state/useGlobalQueryEvents';
import { mockFetch, createMockResponse } from '../../setupTests';

// `useGlobalQueryEvents` (mounted alongside `DeploymentDetail` below so T018 can
// exercise the real deletion→redirect chain) drives itself off `useSSE`. Mock it
// the same way `state/__tests__/useGlobalQueryEvents.test.ts` does: capture the
// `onEvent` callback so a test can hand it a simulated SSE event directly.
let capturedOnEvent: ((event: SSEEvent) => void) | null = null;

vi.mock('../../hooks/useSSE', () => ({
  useSSE: (_url: string, onEvent: (event: SSEEvent) => void) => {
    capturedOnEvent = onEvent;
    return {
      connectionState: 'connected' as SSEConnectionState,
      lastEvent: null,
      error: null,
      reconnectAttempt: 0,
      events: [],
      connect: () => {},
      disconnect: () => {},
      isConnected: true,
    };
  },
}));

// De-stubbed Configuration tab (declarative-drifting-tiger PR 5): the tab used
// to render hardcoded Nextcloud-flavored placeholder rows regardless of which
// deployment was open. It should now render the real per-deployment config
// from GET /api/deployments/:id/config via ParamField, and Save should call
// the real PATCH with the edited rows.

const deploymentId = 'myapp-abc123';

const deployment: GetDeploymentResponse = {
  id: deploymentId,
  name: 'My App',
  app: 'myapp',
  icon: '📦',
  status: 'running',
  version: '1.0.0',
  resources: { cpu: '5%', memory: '64MB' },
  ports: [],
  lastUpdated: new Date().toISOString(),
};

const config: GetDeploymentConfigResponse = {
  appEnv: [
    {
      key: 'MAX_CONNECTIONS',
      value: '10',
      isSecret: false,
      type: 'integer',
      min: 1,
      max: 100,
      label: 'Max connections',
    },
    { key: 'ADMIN_USER', value: 'admin', isSecret: false },
  ],
  systemOverrides: { CUSTOM_DOMAIN: 'app.example.com' },
};

const tsSetting: TailscaleIngressSetting = {
  enabled: true,
  serviceName: 'svc:myapp',
  tag: 'tag:hola-ingress',
  backend: { service: 'web', port: 8080 },
  mode: 'https',
  listenPort: 443,
  forwardAuthAcknowledged: false,
  nodeName: 'hola-myapp',
  updatedAt: '2026-11-20T00:00:00.000Z',
};

function tsOff(over: Partial<GetTailscaleIngressResponse['defaults']> = {}): GetTailscaleIngressResponse {
  return {
    setting: null,
    credentialHeld: false,
    defaults: {
      backend: { service: 'web', port: 8080 },
      services: ['web', 'db'],
      tag: 'tag:hola-ingress',
      mode: 'https',
      listenPort: 443,
      requiresForwardAuthAcknowledgement: false,
      exposure: 'both',
      tailscaleOnlySupported: true,
      ...over,
    },
    status: { state: 'off', message: 'Private ingress is off.', observedAt: '2026-11-20T00:00:00.000Z' },
    guidance: {
      prerequisites: ['A tailnet with HTTPS enabled.'],
      steps: [
        { title: 'Define the Service', detail: 'Define svc:myapp on port 443.', snippet: '{"autoApprovers":{}}' },
      ],
      exampleGrant: '{}',
      exampleAutoApprover: '{}',
      notes: ['Tailnet policy is additive: the grant adds access, it does not remove any.'],
    },
  };
}

function tsOn(
  state: GetTailscaleIngressResponse['status']['state'],
  extra: Partial<GetTailscaleIngressResponse['status']> = {},
): GetTailscaleIngressResponse {
  return {
    ...tsOff(),
    setting: tsSetting,
    credentialHeld: true,
    status: { state, message: `State is ${state}.`, observedAt: '2026-11-20T00:00:00.000Z', ...extra },
  };
}

const deploymentsApi = {
  byId: vi.fn(async () => deployment),
  config: vi.fn(async () => config),
  // Declare the real parameters: `vi.fn(async () => ...)` infers a zero-argument
  // function, which makes `mock.calls[n]` an empty tuple and hides every
  // assertion made about what the component actually sent.
  update: vi.fn(async (_deploymentId: string, _body: PatchDeploymentRequest): Promise<PatchDeploymentResponse> => ({
    ok: true as const,
  })),
  history: vi.fn(async () => ({ items: [], page: 1, limit: 10, total: 0 })),
  action: vi.fn(),
  promote: vi.fn(),
  remove: vi.fn(),
  rollback: vi.fn(async (_deploymentId: string, _body: RollbackRequest) => ({
    jobId: 'j1',
    targetReleaseId: 'r1',
    previousReleaseId: 'r2',
  })),
  updateCheck: vi.fn(),
  // #702: optional Compose profiles. This app declares none, so the card stays empty.
  profiles: {
    get: vi.fn(async (_id: string) => ({ declared: [], selected: [] })),
    set: vi.fn(),
  },
  // Spec 010: private Tailscale ingress. Declared with real parameters for the
  // same reason as `update` above.
  tailscaleIngress: {
    get: vi.fn(async (_id: string): Promise<GetTailscaleIngressResponse> => tsOff()),
    set: vi.fn(async (_id: string, _body: SetTailscaleIngressRequest): Promise<SetTailscaleIngressResponse> => ({
      ok: true as const,
      jobId: 'job-ts',
      setting: tsSetting,
      credentialHeld: true,
    })),
    disable: vi.fn(async (_id: string): Promise<DisableTailscaleIngressResponse> => ({
      ok: true as const,
      jobId: 'job-ts-off',
      removal: { nodeName: 'hola-myapp', signedOut: null, message: 'Device removal pending.' },
    })),
  },
};

// #428: DeploymentDetail's Channel select reads the app's declared channels.
const catalogApi = {
  appById: vi.fn(async () => ({
    id: 'myapp',
    name: 'My App',
    description: '',
    icon: '📦',
    category: 'apps',
    rating: 0,
    downloads: 0,
    tags: [],
    featured: false,
    source: 'hola',
    trust: 'verified' as const,
    channels: ['stable', 'rc'],
  })),
};

const contractsApi = {
  list: vi.fn(async () => ({ items: [] })),
};

/** The body of the n-th `deployments.update` call, asserted to exist. */
function updatePayload(call = 0): PatchDeploymentRequest {
  const args = deploymentsApi.update.mock.calls[call];
  if (!args) throw new Error(`deployments.update was not called ${call + 1} time(s)`);
  return args[1];
}

/** One env row out of an update payload, asserted to exist. */
function envRow(payload: PatchDeploymentRequest, key: string): AppEnvVar {
  const row = payload.env?.find((e) => e.key === key);
  if (!row) throw new Error(`update payload carried no env row for ${key}`);
  return row;
}

vi.mock('../../utils/api-hybrid', () => ({
  api: {
    deployments: deploymentsApi,
    catalog: catalogApi,
    contracts: contractsApi,
  },
}));

// Imported after the mock so DeploymentDetail picks up the mocked api-hybrid.
const { DeploymentDetail } = await import('../../pages/DeploymentDetail');

// Mounted alongside `DeploymentDetail` so the real deletion→redirect chain
// (SSE event -> useGlobalQueryEvents -> handleGlobalEvent -> notifyDeploymentDeleted
// -> the page's subscribeDeploymentDeleted callback) can be exercised end to end,
// same as production (both are mounted under AppShell there).
function GlobalEventsMount() {
  useGlobalQueryEvents();
  return null;
}

// The list route the page redirects to on deletion-while-viewing (T018);
// surfaces `location.state.notice` so tests can assert its content.
function DeploymentsListSentinel() {
  const location = useLocation();
  const notice = (location.state as { notice?: string } | null)?.notice;
  return (
    <div>
      Deployments List
      {notice && <div data-testid="notice">{notice}</div>}
    </div>
  );
}

// Accepts an existing `QueryClient` (T009/T018 need to call `handleGlobalEvent`
// against the SAME client the mounted component reads from) and always returns
// the one actually used, alongside the render result. A `/deployments` route
// with a sentinel is included so tests can assert a redirect landed there.
function renderDetail(queryClient: QueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <GlobalEventsMount />
      <MemoryRouter initialEntries={[`/deployments/${deploymentId}?tab=configuration`]}>
        <Routes>
          <Route path="/deployments/:deploymentId" element={<DeploymentDetail />} />
          <Route path="/deployments" element={<DeploymentsListSentinel />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...utils, queryClient };
}

beforeEach(() => {
  globalCache.clear();
  deploymentsApi.byId.mockClear();
  deploymentsApi.config.mockClear();
  deploymentsApi.update.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('DeploymentDetail Configuration tab', () => {
  it('renders the real per-deployment config (read-only view), not hardcoded placeholder rows', async () => {
    renderDetail();

    // Read-only view renders label + value as text, not form inputs.
    await waitFor(() => expect(screen.getByText('Max connections')).toBeInTheDocument());
    expect(screen.getByText('10')).toBeInTheDocument();
    expect(screen.getByText('ADMIN_USER')).toBeInTheDocument();
    expect(screen.getByText('admin')).toBeInTheDocument();

    // The old Nextcloud-flavored placeholder data must be gone.
    expect(screen.queryByText('POSTGRES_DB')).not.toBeInTheDocument();
    expect(screen.queryByText('NEXTCLOUD_ADMIN_PASSWORD')).not.toBeInTheDocument();

    // Real system overrides render too (an arbitrary operator-set map, not the
    // old fixed platform-wide var list).
    expect(screen.getByText('CUSTOM_DOMAIN')).toBeInTheDocument();
    expect(screen.getByText('app.example.com')).toBeInTheDocument();
  });

  it('saves edited values via the real PATCH endpoint', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByText('ADMIN_USER')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /edit configuration/i }));

    const adminInput = await screen.findByDisplayValue('admin');
    fireEvent.change(adminInput, { target: { value: 'root' } });

    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(deploymentsApi.update).toHaveBeenCalledTimes(1));
    const [calledId] = deploymentsApi.update.mock.calls[0] ?? [];
    const payload = updatePayload();
    expect(calledId).toBe(deploymentId);
    expect(envRow(payload, 'ADMIN_USER').value).toBe('root');
    // A pure edit (nothing deleted) sends no removeEnvKeys — merge-by-key leaves
    // every omitted var untouched, so there's nothing to delete.
    expect(payload.removeEnvKeys).toBeUndefined();
  });

  it("shows the server's warning after saving the configuration of a stopped app", async () => {
    deploymentsApi.update.mockResolvedValueOnce({
      ok: true as const,
      warnings: ['The app is stopped; the change takes effect the next time it starts.'],
    });
    renderDetail();
    await waitFor(() => expect(screen.getByText('ADMIN_USER')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /edit configuration/i }));
    fireEvent.change(await screen.findByDisplayValue('admin'), { target: { value: 'root' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    expect(
      await screen.findByText('The app is stopped; the change takes effect the next time it starts.'),
    ).toBeInTheDocument();
  });

  it('sends removeEnvKeys for a var deleted from the working copy (merge-by-key, #332)', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByText('ADMIN_USER')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /edit configuration/i }));

    // ADMIN_USER is a specless (custom) row, so it has a remove button. Delete it.
    const removeBtn = await screen.findByRole('button', { name: /remove custom variable/i });
    fireEvent.click(removeBtn);

    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(deploymentsApi.update).toHaveBeenCalledTimes(1));
    const payload = updatePayload();
    // The deletion is stated explicitly now, not expressed by omission.
    expect(payload.removeEnvKeys).toEqual(['ADMIN_USER']);
    expect(payload.env?.some((e) => e.key === 'ADMIN_USER')).toBe(false);
    // The var still in the form is upserted (and untouched vars survive server-side).
    expect(payload.env?.some((e) => e.key === 'MAX_CONNECTIONS')).toBe(true);
  });

  it('blocks saving an out-of-range typed value client-side without calling the API', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByText('Max connections')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /edit configuration/i }));

    const maxConnInput = await screen.findByDisplayValue('10');
    fireEvent.change(maxConnInput, { target: { value: '9999' } });

    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(screen.getByText(/must be between/i)).toBeInTheDocument());
    expect(deploymentsApi.update).not.toHaveBeenCalled();
  });

  it('collapses autoDetected (compose-harvested, unlabeled) rows behind an Advanced toggle', async () => {
    deploymentsApi.config.mockResolvedValueOnce({
      appEnv: [
        ...config.appEnv,
        { key: 'GITEA__server__HTTP_PORT', value: '3000', isSecret: false, autoDetected: true },
      ],
      systemOverrides: config.systemOverrides,
    });
    renderDetail();

    await waitFor(() => expect(screen.getByText('ADMIN_USER')).toBeInTheDocument());
    // Hidden until the operator expands Advanced.
    expect(screen.queryByText('GITEA__server__HTTP_PORT')).not.toBeInTheDocument();
    expect(screen.getByText('Advanced (1)')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Advanced (1)'));
    expect(screen.getByText('GITEA__server__HTTP_PORT')).toBeInTheDocument();
  });

  it('marks a setting the bundle fixes as such, and keeps it read-only while editing (hola#788)', async () => {
    deploymentsApi.config.mockResolvedValueOnce({
      appEnv: [
        ...config.appEnv,
        { key: 'GRACE_SECONDS', value: '25', isSecret: false, autoDetected: true, composeLiteral: true as const },
      ],
      systemOverrides: config.systemOverrides,
    });
    renderDetail();

    await waitFor(() => expect(screen.getByText('ADMIN_USER')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Advanced (1)'));
    expect(screen.getByTestId('env-fixed-GRACE_SECONDS').getAttribute('title')).toContain(
      'GRACE_SECONDS: ${GRACE_SECONDS:-<default>}',
    );

    fireEvent.click(screen.getByText('Edit Configuration'));
    const input = (await screen.findByTestId('param-GRACE_SECONDS-fixed')).parentElement!.querySelector('input')!;
    expect(input.readOnly).toBe(true);
  });
});

/**
 * A secret whose value the server withheld (F03: this user does not hold
 * `read:secrets`) arrives as `value: '', valueRedacted: true`.
 *
 * The page has to get two things right about it: say that the value is hidden
 * rather than that the app has none, and — because the same rows are the save
 * payload — not turn the operator's next save into a secret-wiping write.
 */
describe('DeploymentDetail withheld secrets (F03)', () => {
  const withRedacted = () =>
    deploymentsApi.config.mockResolvedValueOnce({
      appEnv: [
        ...config.appEnv,
        { key: 'DB_PASSWORD', value: '', isSecret: true, required: true, valueRedacted: true as const },
        // A genuinely empty optional secret, for contrast: it has no marker, so
        // "(empty)" is the truthful rendering for this one.
        { key: 'OPTIONAL_TOKEN', value: '', isSecret: true, required: false },
      ],
      systemOverrides: config.systemOverrides,
    });

  it('renders a withheld secret as hidden, with no reveal control', async () => {
    withRedacted();
    renderDetail();

    await waitFor(() => expect(screen.getByText('DB_PASSWORD')).toBeInTheDocument());
    // Said explicitly, and said once — for the withheld row only.
    expect(screen.getAllByText('hidden')).toHaveLength(1);
    // Both secret rows mask their value, so the mask alone says nothing; the
    // difference between them is the label above and the control below.
    expect(screen.getAllByText('••••••••')).toHaveLength(2);
    // Exactly one reveal control — the genuinely-empty secret's. Offering one
    // for the withheld row would promise something it cannot deliver: there is
    // nothing behind that eye, because the value never reached the browser.
    expect(document.querySelectorAll('.lucide-eye')).toHaveLength(1);
  });

  it('keeps the stored secret on save by echoing the marker back, not a blank value', async () => {
    withRedacted();
    renderDetail();
    await waitFor(() => expect(screen.getByText('DB_PASSWORD')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /edit configuration/i }));
    // Edit something else entirely; the withheld secret is left alone.
    const adminInput = await screen.findByDisplayValue('admin');
    fireEvent.change(adminInput, { target: { value: 'root' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(deploymentsApi.update).toHaveBeenCalledTimes(1));
    const payload = updatePayload();
    const row = envRow(payload, 'DB_PASSWORD');
    // The marker survives the round trip, which is what tells the server to
    // keep the stored value instead of writing this empty string over it.
    expect(row.valueRedacted).toBe(true);
    expect(row.value).toBe('');
    expect(envRow(payload, 'ADMIN_USER').value).toBe('root');
    // Not deleted — a withheld value is not an absent variable.
    expect(payload.removeEnvKeys).toBeUndefined();
  });

  it('drops the marker once the operator types a replacement, so the new value applies', async () => {
    withRedacted();
    renderDetail();
    await waitFor(() => expect(screen.getByText('DB_PASSWORD')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /edit configuration/i }));
    const secretInput = await screen.findByLabelText(/DB_PASSWORD/i);
    fireEvent.change(secretInput, { target: { value: 'rotated' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(deploymentsApi.update).toHaveBeenCalledTimes(1));
    const payload = updatePayload();
    const row = envRow(payload, 'DB_PASSWORD');
    expect(row.value).toBe('rotated');
    // Keeping the marker here would silently discard the rotation.
    expect(row.valueRedacted).toBeUndefined();
  });

  it('does not treat a withheld required secret as a missing required value', async () => {
    // The row is `required` and reads as empty. Blocking the save on it would
    // make every configuration change impossible for this user without ever
    // saying why.
    withRedacted();
    renderDetail();
    await waitFor(() => expect(screen.getByText('DB_PASSWORD')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /edit configuration/i }));
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(deploymentsApi.update).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/fix the highlighted fields/i)).not.toBeInTheDocument();
  });
});

describe('DeploymentDetail live updates (T009)', () => {
  it('re-renders the new status from a deployment_update event patched onto the same QueryClient the page reads from, with no page remount', async () => {
    const { queryClient } = renderDetail();

    await waitFor(() => expect(screen.getByText('Running')).toBeInTheDocument());

    // An identifier that would be a *different* DOM node after a remount —
    // used below to confirm this is the same component instance, just re-rendered.
    const appNameEl = screen.getByText('My App');

    // `handleGlobalEvent`'s `deployment_update` branch both (a) patches the
    // cached detail directly via `setQueryData` and (b) invalidates the whole
    // `deployments` family, which — since this detail query is actively
    // mounted — triggers a background revalidation refetch (the
    // "server-confirmed" model per the 2026-07-06 clarification). Have that
    // refetch agree with the new status so the settled UI state is
    // deterministic regardless of which of the two mechanisms wins the race.
    deploymentsApi.byId.mockResolvedValueOnce({
      ...deployment,
      status: 'stopped',
      uptime: '0s',
    });

    act(() => {
      handleGlobalEvent(queryClient, {
        type: 'deployment_update',
        data: {
          deploymentId,
          status: 'stopped',
          uptime: '0s',
          lastUpdated: new Date(Date.now() + 1000).toISOString(),
        },
      });
    });

    await waitFor(() => expect(screen.getByText('Stopped')).toBeInTheDocument());
    expect(screen.queryByText('Running')).not.toBeInTheDocument();
    // Same component instance, not a remount.
    expect(screen.getByText('My App')).toBe(appNameEl);
  });
});

describe('DeploymentDetail deletion-while-viewing redirect (T018)', () => {
  beforeEach(() => {
    capturedOnEvent = null;
  });

  it('navigates to the deployments list and carries a "removed" notice when the viewed deployment is deleted elsewhere', async () => {
    renderDetail();

    await waitFor(() => expect(screen.getByText('Running')).toBeInTheDocument());
    expect(capturedOnEvent).not.toBeNull();

    // Simulate the global `/api/events` stream delivering a `deployment_deleted`
    // for THIS deployment — the same path the real SSE connection drives via
    // `useGlobalQueryEvents` -> `handleGlobalEvent` -> `notifyDeploymentDeleted`
    // -> the page's own `subscribeDeploymentDeleted` callback.
    act(() => {
      capturedOnEvent!({ type: 'deployment_deleted', data: { deploymentId } });
    });

    await waitFor(() => expect(screen.getByText('Deployments List')).toBeInTheDocument());
    expect(screen.getByTestId('notice')).toHaveTextContent('My App was removed');
  });

  it('ignores a deployment_deleted event for a different id (stays on the detail page)', async () => {
    renderDetail();

    await waitFor(() => expect(screen.getByText('Running')).toBeInTheDocument());
    expect(capturedOnEvent).not.toBeNull();

    act(() => {
      capturedOnEvent!({ type: 'deployment_deleted', data: { deploymentId: 'some-other-deployment' } });
    });

    // Give any (incorrect) navigation a chance to happen, then assert it didn't.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText('Deployments List')).not.toBeInTheDocument();
    expect(screen.getByText('Running')).toBeInTheDocument();
  });
});

// #299: the deployment detail page pulls the richer, on-demand update check and
// the upgrade dialog states what kind of update it is (safe bump vs. guided
// multi-step) instead of a bare confirmation. Appended last so the byId/promote
// impl overrides below don't leak into the earlier describes.
describe('DeploymentDetail richer update check (#299)', () => {
  const updatable: GetDeploymentResponse = {
    ...deployment,
    version: '1.0.0',
    updateAvailable: true,
    latestVersion: '2.0.0',
  };

  beforeEach(() => {
    deploymentsApi.byId.mockResolvedValue(updatable);
    deploymentsApi.promote.mockResolvedValue({ deploymentId, releaseId: 'r1', jobId: 'j1' });
    deploymentsApi.updateCheck.mockReset();
  });

  it('surfaces a guided (waypoint) upgrade and promotes to the next safe version', async () => {
    deploymentsApi.updateCheck.mockResolvedValue({
      installedVersion: '1.0.0',
      latestVersion: '2.0.0',
      updateAvailable: true,
      breaking: true,
      preUpgradeBackup: 'required',
      upgradeNotesUrl: 'https://notes.example/v2',
      path: {
        ok: false,
        code: 'waypoint-required',
        suggestedVersion: '1.5.0',
        message: 'Must pass through 1.5.0 first.',
      },
    });
    renderDetail();

    // Open the upgrade dialog from the header action ("Upgrade to 2.0.0").
    const openBtn = await screen.findByRole('button', { name: /upgrade to 2\.0\.0/i });
    fireEvent.click(openBtn);

    // Once the on-demand check resolves, the dialog states what kind of upgrade
    // this is — guided (waypoint) + breaking — instead of a bare confirmation.
    await waitFor(() => expect(screen.getByText('Guided upgrade')).toBeInTheDocument());
    expect(screen.getByText('Must pass through 1.5.0 first.')).toBeInTheDocument();
    expect(screen.getByText(/Breaking change/i)).toBeInTheDocument();
    const notes = screen.getByRole('link', { name: /review the upgrade notes/i });
    expect(notes).toHaveAttribute('href', 'https://notes.example/v2');

    // The confirm button targets the next safe waypoint version, not latest.
    const confirm = await screen.findByRole('button', { name: /^upgrade to 1\.5\.0$/i });
    fireEvent.click(confirm);
    await waitFor(() => expect(deploymentsApi.promote).toHaveBeenCalledWith(deploymentId, { version: '1.5.0' }));
  });

  it('a clean bump shows no warnings and promotes straight to latest', async () => {
    deploymentsApi.updateCheck.mockResolvedValue({
      installedVersion: '1.0.0',
      latestVersion: '2.0.0',
      updateAvailable: true,
      preUpgradeBackup: 'recommended',
      path: { ok: true },
    });
    renderDetail();

    const openBtn = await screen.findByRole('button', { name: /upgrade to 2\.0\.0/i });
    fireEvent.click(openBtn);

    // The dialog resolves the check (recommended-backup copy appears) but shows
    // neither a guided-upgrade nor a breaking warning.
    await waitFor(() => expect(screen.getByText(/pre-upgrade snapshot is recommended/i)).toBeInTheDocument());
    expect(screen.queryByText('Guided upgrade')).not.toBeInTheDocument();
    expect(screen.queryByText(/Breaking change/i)).not.toBeInTheDocument();

    // Scope to the dialog: the header action shares the "Upgrade to 2.0.0" label.
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: /^upgrade to 2\.0\.0$/i });
    fireEvent.click(confirm);
    // Straight-to-latest: promote with no explicit version.
    await waitFor(() => expect(deploymentsApi.promote).toHaveBeenCalledWith(deploymentId, undefined));
  });

  // Spec 012 (#531): an upgrade that adds privileges is refused until each is
  // answered; the dialog lists them and re-sends with the operator's answers.
  it('asks to grant or decline each privilege the upgrade adds, then sends the answers', async () => {
    deploymentsApi.updateCheck.mockResolvedValue({
      installedVersion: '1.0.0',
      latestVersion: '2.0.0',
      updateAvailable: true,
      path: { ok: true },
    });
    deploymentsApi.promote.mockRejectedValueOnce(
      Object.assign(new Error('Upgrading adds privileges that need an answer'), {
        code: 'CONFLICT',
        details: {
          code: 'GRANT_CONSENT_REQUIRED',
          unanswered: [
            { id: 'backup@1', kind: 'contract', impact: 'Reads every app’s data.' },
            { id: 'privileged:runner', kind: 'elevated', impact: 'Can take over the host.' },
          ],
        },
      }),
    );
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /upgrade to 2\.0\.0/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^upgrade to 2\.0\.0$/i }));

    const grants = await within(dialog).findByTestId('upgrade-grants');
    expect(within(grants).getByText('backup@1')).toBeInTheDocument();
    expect(within(grants).getByText('Can take over the host.')).toBeInTheDocument();

    // Unanswered: confirming again does not call the server.
    fireEvent.click(within(dialog).getByRole('button', { name: /^upgrade to 2\.0\.0$/i }));
    expect(await within(dialog).findByText(/grant or decline each privilege/i)).toBeInTheDocument();
    expect(deploymentsApi.promote).toHaveBeenCalledTimes(1);

    const radios = within(grants).getAllByRole('radio');
    fireEvent.click(radios[0]!); // backup@1 → Grant
    fireEvent.click(radios[3]!); // privileged:runner → Decline
    fireEvent.click(within(dialog).getByRole('button', { name: /^upgrade to 2\.0\.0$/i }));
    await waitFor(() =>
      expect(deploymentsApi.promote).toHaveBeenLastCalledWith(deploymentId, {
        grants: ['backup@1'],
        declinedGrants: [],
        elevatedConsents: [],
        declinedElevated: ['privileged:runner'],
      }),
    );
  });

  // Spec 024: the guided path's waypoint is an explicit older version; when the
  // server refuses it as superseded, the dialog shows why and resends only once
  // the operator confirms.
  it('a superseded upgrade target is confirmed in the dialog, then resent with allowSuperseded', async () => {
    deploymentsApi.updateCheck.mockResolvedValue({
      installedVersion: '1.0.0',
      latestVersion: '2.0.0',
      updateAvailable: true,
      path: { ok: true },
    });
    deploymentsApi.promote.mockRejectedValueOnce(
      Object.assign(new Error('1.5.0 has a waived vulnerability that 2.0.0 fixes.'), {
        code: 'CONFLICT',
        details: {
          code: 'SUPERSEDED_VERSION',
          supersession: {
            status: 'superseded',
            version: '1.5.0',
            fixedVersion: '2.0.0',
            findings: [{ id: 'CVE-2026-1000', repository: 'docker.io/example/app', exploited: null }],
            assessedAt: '2026-12-23T00:00:00Z',
          },
        },
      }),
    );
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /upgrade to 2\.0\.0/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^upgrade to 2\.0\.0$/i }));

    const ack = await within(dialog).findByTestId('supersession-acknowledge');
    expect(within(dialog).getByText(/CVE-2026-1000/)).toBeInTheDocument();
    // Unconfirmed: confirming again does not call the server.
    fireEvent.click(within(dialog).getByRole('button', { name: /^upgrade to 2\.0\.0$/i }));
    expect(deploymentsApi.promote).toHaveBeenCalledTimes(1);

    fireEvent.click(ack);
    fireEvent.click(within(dialog).getByRole('button', { name: /^upgrade to 2\.0\.0$/i }));
    await waitFor(() =>
      expect(deploymentsApi.promote).toHaveBeenLastCalledWith(deploymentId, { allowSuperseded: true }),
    );
  });

  it('never calls update-check when no update is available', async () => {
    deploymentsApi.byId.mockResolvedValue(deployment); // updateAvailable unset
    renderDetail();
    await waitFor(() => expect(screen.getByText('My App')).toBeInTheDocument());
    // Give the (disabled) query a chance to (not) fire.
    await new Promise((r) => setTimeout(r, 0));
    expect(deploymentsApi.updateCheck).not.toHaveBeenCalled();
  });
});

// Spec 005 (beta-channel-ux): the Channel block replaces the old #428/#433
// Channel/Instance facts and the Configuration-tab "Release channel" select
// with Join/Leave actions, a shared ChannelPill, sibling sentences and a
// separate-copy link, gated on `usePrereleaseEnrolment()`. The "Details" facts
// card and the new Channel block only render on the Overview tab
// (renderTabContent's default), so most of these use their own render helper
// rather than `renderDetail`'s `?tab=configuration` entry.
describe('DeploymentDetail release channels (spec 005)', () => {
  function renderOverview() {
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <GlobalEventsMount />
        <MemoryRouter initialEntries={[`/deployments/${deploymentId}`]}>
          <Routes>
            <Route path="/deployments/:deploymentId" element={<DeploymentDetail />} />
            <Route path="/deployments" element={<DeploymentsListSentinel />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  // `usePrereleaseEnrolment()` reads through `useSettingsApi()`, which hits
  // real `fetch` (not the `api-hybrid` mock used for deployments/catalog/
  // contracts above) — mirrors the `mockFetch`-stubbing convention already
  // used by Catalog.test.tsx / Deployments.test.tsx for `/api/settings`.
  let enrolledForTest = false;
  function setEnrolled(value: boolean) {
    enrolledForTest = value;
  }

  beforeEach(() => {
    enrolledForTest = false;
    mockFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/settings')) {
        return createMockResponse({ channels: { showPrerelease: enrolledForTest } });
      }
      return createMockResponse({});
    });
  });

  afterEach(() => {
    deploymentsApi.byId.mockResolvedValue(deployment); // restore the module default
    // Restore the generic default so later describes (which never touch real
    // fetch anyway, but shouldn't inherit this describe's enrolment stub).
    mockFetch.mockImplementation(async () => createMockResponse({}));
  });

  // --- Channel block text: the four (followed, running-build) states + the
  // unknown-build edge case. `pillFor`'s exact logic (ChannelPill.test.tsx) is
  // the source of truth for which pill (if any) each state shows.
  describe('Follows/Running facts and the pill (FR-006, FR-010)', () => {
    it('stable track, stable build: no pill', async () => {
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'stable', versionChannel: 'stable' });
      renderOverview();
      await waitFor(() => expect(screen.getByText('Follows: stable')).toBeInTheDocument());
      expect(screen.getByText('Running 1.0.0, a stable build')).toBeInTheDocument();
      expect(screen.queryByTitle(/Follows the .* channel/)).not.toBeInTheDocument();
      expect(screen.queryByTitle(/Running a .* build/)).not.toBeInTheDocument();
    });

    it('beta(rc) track, stable build: follows-pill, Leave offered, no downgrade text', async () => {
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'rc', versionChannel: 'stable' });
      renderOverview();
      await waitFor(() => expect(screen.getByText('Follows: rc')).toBeInTheDocument());
      expect(screen.getByText('Running 1.0.0, a stable build')).toBeInTheDocument();
      const pill = screen.getByTitle('Follows the rc channel');
      expect(pill).toHaveTextContent('rc');
      expect(screen.getByRole('button', { name: 'Leave rc' })).toBeInTheDocument();
    });

    it('rc track, rc build: build-pill', async () => {
      deploymentsApi.byId.mockResolvedValue({
        ...deployment,
        version: '1.1.0-rc.1',
        channel: 'rc',
        versionChannel: 'rc',
      });
      renderOverview();
      await waitFor(() => expect(screen.getByText('Follows: rc')).toBeInTheDocument());
      expect(screen.getByText('Running 1.1.0-rc.1, a rc build')).toBeInTheDocument();
      expect(screen.getByTitle('Running a rc build')).toHaveTextContent('rc');
    });

    it('stable track, rc build (leaving rc): build-pill, no Leave (already stable)', async () => {
      deploymentsApi.byId.mockResolvedValue({
        ...deployment,
        version: '1.1.0-rc.1',
        channel: 'stable',
        versionChannel: 'rc',
      });
      renderOverview();
      await waitFor(() => expect(screen.getByText('Follows: stable')).toBeInTheDocument());
      expect(screen.getByText('Running 1.1.0-rc.1, a rc build')).toBeInTheDocument();
      expect(screen.getByTitle('Running a rc build')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Leave/ })).not.toBeInTheDocument();
    });

    it('unknown build channel: version alone, pill falls back to the followed channel', async () => {
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'rc', versionChannel: undefined });
      renderOverview();
      await waitFor(() => expect(screen.getByText('Follows: rc')).toBeInTheDocument());
      expect(screen.getByText('Running 1.0.0')).toBeInTheDocument();
      expect(screen.queryByText(/Running 1\.0\.0,/)).not.toBeInTheDocument();
      expect(screen.getByTitle('Follows the rc channel')).toHaveTextContent('rc');
    });
  });

  // --- US1 (T018): enrolment off never hides an EXISTING non-stable copy's
  // pill/Leave/channel-block; it only gates discovery (Join, the separate-copy
  // link). These must keep passing through every later rewrite in this file.
  describe('not enrolled (US1): existing pill/Leave survive, discovery stays hidden', () => {
    it('a copy following rc keeps its pill and Leave action with enrolment off', async () => {
      setEnrolled(false);
      catalogApi.appById.mockResolvedValueOnce({
        id: 'myapp',
        name: 'My App',
        description: '',
        icon: '📦',
        category: 'apps',
        rating: 0,
        downloads: 0,
        tags: [],
        featured: false,
        source: 'hola',
        trust: 'verified' as const,
        channels: ['stable', 'rc', 'beta'],
      });
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'rc', versionChannel: 'rc' });
      renderOverview();

      await waitFor(() => expect(screen.getByText('Follows: rc')).toBeInTheDocument());
      expect(screen.getByTitle('Running a rc build')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Leave rc' })).toBeInTheDocument();

      // Discovery stays hidden: no Join for the OTHER published channel, no
      // separate-copy link, regardless of enrolment.
      expect(screen.queryByRole('button', { name: 'Join beta' })).not.toBeInTheDocument();
      expect(screen.queryByText(/Try beta in a separate copy/)).not.toBeInTheDocument();
    });
  });

  // --- US2 (T025): Join/Leave gating, confirm-dialog copy, the PATCH call and
  // query invalidation, and the warning surfacing through TransientNotice.
  describe('Join / Leave a channel (US2)', () => {
    it('Join is offered per published non-stable channel not already followed, only when enrolled', async () => {
      setEnrolled(true);
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'stable', versionChannel: 'stable' });
      renderOverview();
      await waitFor(() => expect(screen.getByText('Follows: stable')).toBeInTheDocument());
      // Enrolment resolves through its own async settings fetch, independent of
      // the deployment fetch that gates "Follows: stable" above — wait for it.
      expect(await screen.findByRole('button', { name: 'Join rc' })).toBeInTheDocument();
      // `stable` is never a Join target (it's the floor).
      expect(screen.queryByRole('button', { name: 'Join stable' })).not.toBeInTheDocument();
    });

    it('Join is absent when not enrolled, even though the channel is published', async () => {
      setEnrolled(false);
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'stable', versionChannel: 'stable' });
      renderOverview();
      await waitFor(() => expect(screen.getByText('Follows: stable')).toBeInTheDocument());
      expect(screen.queryByRole('button', { name: 'Join rc' })).not.toBeInTheDocument();
    });

    it('Leave is offered regardless of enrolment when the copy follows a non-stable channel', async () => {
      setEnrolled(false);
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'rc', versionChannel: 'rc' });
      renderOverview();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Leave rc' })).toBeInTheDocument());
    });

    it('Join opens a confirm dialog with the exact copy, and confirming PATCHes the channel', async () => {
      setEnrolled(true);
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'stable', versionChannel: 'stable' });
      deploymentsApi.update.mockResolvedValueOnce({ ok: true as const });
      renderOverview();

      fireEvent.click(await screen.findByRole('button', { name: 'Join rc' }));
      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByText(
          'This copy will receive rc releases as well as stable ones. You can leave the channel at any time.',
        ),
      ).toBeInTheDocument();

      fireEvent.click(within(dialog).getByRole('button', { name: 'Join rc' }));
      await waitFor(() => expect(deploymentsApi.update).toHaveBeenCalledWith(deploymentId, { channel: 'rc' }));
    });

    it('Leave dialog states the running build stays put when it is not eligible on stable', async () => {
      deploymentsApi.byId.mockResolvedValue({
        ...deployment,
        version: '1.3.0-rc.1',
        channel: 'rc',
        versionChannel: 'rc',
      });
      deploymentsApi.update.mockResolvedValueOnce({ ok: true as const });
      renderOverview();

      fireEvent.click(await screen.findByRole('button', { name: 'Leave rc' }));
      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByText(
          'This copy will receive only stable releases. Stays on 1.3.0-rc.1 until a stable release at or above it is published.',
        ),
      ).toBeInTheDocument();

      fireEvent.click(within(dialog).getByRole('button', { name: 'Leave rc' }));
      await waitFor(() => expect(deploymentsApi.update).toHaveBeenCalledWith(deploymentId, { channel: 'stable' }));
    });

    it('Leave dialog has no "stays on" sentence when the running build is already stable', async () => {
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'rc', versionChannel: 'stable' });
      renderOverview();
      fireEvent.click(await screen.findByRole('button', { name: 'Leave rc' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('This copy will receive only stable releases.')).toBeInTheDocument();
      expect(within(dialog).queryByText(/Stays on/)).not.toBeInTheDocument();
    });

    it('Leave dialog states the generic "stays on" note when the running build channel is unknown', async () => {
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'rc', versionChannel: undefined });
      renderOverview();
      fireEvent.click(await screen.findByRole('button', { name: 'Leave rc' }));
      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByText(
          'This copy will receive only stable releases. Stays on 1.0.0 until a stable release at or above it is published.',
        ),
      ).toBeInTheDocument();
    });

    it('confirming invalidates the detail query (refetches byId)', async () => {
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'rc', versionChannel: 'rc' });
      deploymentsApi.update.mockResolvedValueOnce({ ok: true as const });
      renderOverview();

      fireEvent.click(await screen.findByRole('button', { name: 'Leave rc' }));
      const dialog = await screen.findByRole('dialog');
      const callsBefore = deploymentsApi.byId.mock.calls.length;
      fireEvent.click(within(dialog).getByRole('button', { name: 'Leave rc' }));
      await waitFor(() => expect(deploymentsApi.update).toHaveBeenCalled());
      await waitFor(() => expect(deploymentsApi.byId.mock.calls.length).toBeGreaterThan(callsBefore));
    });

    it('shows a returned warning as a transient notice', async () => {
      setEnrolled(true);
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'stable', versionChannel: 'stable' });
      deploymentsApi.update.mockResolvedValueOnce({
        ok: true as const,
        warnings: ["Another single-instance copy of 'myapp' already follows channel 'rc'."],
      });
      renderOverview();

      fireEvent.click(await screen.findByRole('button', { name: 'Join rc' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Join rc' }));
      await waitFor(() => expect(screen.getByText(/already follows channel 'rc'/)).toBeInTheDocument());
    });
  });

  // --- US3 (T027/T029): sibling sentences, the operator-override note, and
  // the separate-copy link.
  describe('siblings and the separate-copy link (US3)', () => {
    it('offers "Try rc in a separate copy" only when enrolled', async () => {
      setEnrolled(true);
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'stable' });
      renderOverview();
      const link = await screen.findByRole('link', { name: /Try rc in a separate copy/ });
      expect(link).toHaveAttribute('href', '/catalog/myapp/install?channel=rc');
    });

    it('the separate-copy link is absent when not enrolled', async () => {
      setEnrolled(false);
      deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'stable' });
      renderOverview();
      await waitFor(() => expect(screen.getByText('Follows: stable')).toBeInTheDocument());
      expect(screen.queryByText(/Try rc in a separate copy/)).not.toBeInTheDocument();
    });

    it('renders a sentence per sibling', async () => {
      deploymentsApi.byId.mockResolvedValue({
        ...deployment,
        channel: 'stable',
        siblings: [{ id: 'gitea-2', name: 'gitea-beta', channel: 'rc' }],
      });
      renderOverview();
      expect(await screen.findByText('gitea-beta (rc) is also installed')).toBeInTheDocument();
    });

    it('renders one sentence per sibling for two siblings', async () => {
      deploymentsApi.byId.mockResolvedValue({
        ...deployment,
        channel: 'stable',
        siblings: [
          { id: 'gitea-2', name: 'gitea-beta', channel: 'rc' },
          { id: 'gitea-3', name: 'gitea-canary', channel: 'canary' },
        ],
      });
      renderOverview();
      expect(await screen.findByText('gitea-beta (rc) is also installed')).toBeInTheDocument();
      expect(screen.getByText('gitea-canary (canary) is also installed')).toBeInTheDocument();
    });

    it('shows a muted operator-override note alongside the sibling sentence', async () => {
      deploymentsApi.byId.mockResolvedValue({
        ...deployment,
        channel: 'rc',
        instanceReason: 'operator-override',
        siblings: [{ id: 'gitea-1', name: 'gitea', channel: 'rc' }],
      });
      renderOverview();
      expect(await screen.findByText('gitea (rc) is also installed')).toBeInTheDocument();
      expect(screen.getByText('installed with operator override')).toBeInTheDocument();
    });

    it('shows no override note for instanceReason "channel", and never the phrase "permitted by channel"', async () => {
      deploymentsApi.byId.mockResolvedValue({
        ...deployment,
        channel: 'stable',
        instanceReason: 'channel',
        siblings: [{ id: 'gitea-2', name: 'gitea-beta', channel: 'rc' }],
      });
      renderOverview();
      expect(await screen.findByText('gitea-beta (rc) is also installed')).toBeInTheDocument();
      expect(screen.queryByText('installed with operator override')).not.toBeInTheDocument();
      expect(screen.queryByText(/permitted by channel/)).not.toBeInTheDocument();
    });
  });

  // --- Header upgrade button + confirm label channel suffix (FR-009).
  describe('header upgrade button + confirm label channel suffix', () => {
    it('appends the target channel to the header button, confirm label and dialog title when non-stable', async () => {
      deploymentsApi.byId.mockResolvedValue({
        ...deployment,
        channel: 'rc',
        updateAvailable: true,
        latestVersion: '1.1.0-rc.2',
        latestVersionChannel: 'rc',
      });
      deploymentsApi.updateCheck.mockResolvedValue({
        installedVersion: '1.0.0',
        latestVersion: '1.1.0-rc.2',
        latestVersionChannel: 'rc',
        updateAvailable: true,
        path: { ok: true },
      });
      renderDetail();

      // Header button carries the suffix too, not just the dialog title.
      const openBtn = await screen.findByRole('button', { name: /upgrade to 1\.1\.0-rc\.2 \(rc\)/i });
      fireEvent.click(openBtn);

      await waitFor(() => expect(screen.getByText(/Upgrade My App to 1\.1\.0-rc\.2 \(rc\)\?/)).toBeInTheDocument());
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByRole('button', { name: 'Upgrade to 1.1.0-rc.2 (rc)' })).toBeInTheDocument();
    });
  });

  // --- The old #428/#433 UI is gone: the Channel/Instance Details facts and
  // the Configuration-tab "Release channel" select.
  it('no longer shows the old Instance fact, Channel Details fact, or the Configuration-tab Release channel card', async () => {
    deploymentsApi.byId.mockResolvedValue({
      ...deployment,
      channel: 'rc',
      instanceReason: 'channel',
      siblings: [{ id: 'gitea-1', name: 'gitea', channel: 'stable' }],
    });
    renderDetail(); // ?tab=configuration
    await waitFor(() => expect(screen.getByText('Current Configuration')).toBeInTheDocument());
    expect(screen.queryByText('Release channel')).not.toBeInTheDocument();
    expect(screen.queryByText(/permitted by channel/)).not.toBeInTheDocument();
    expect(screen.queryByText(/instance of myapp/)).not.toBeInTheDocument();
    // The Details "Channel" fact label (distinct from the Channel *block*'s
    // "Follows:" line) is gone too — only the Overview tab ever showed it, and
    // this render is on Configuration, so assert on the Overview facts card
    // structure via a follow-up render.
  });

  it('the Details facts card no longer has a bare "Channel" fact label', async () => {
    deploymentsApi.byId.mockResolvedValue({ ...deployment, channel: 'rc' });
    renderOverview();
    await waitFor(() => expect(screen.getByText('App')).toBeInTheDocument()); // Details card rendered
    // The Channel block uses "Follows: rc", never a bare "Channel" label.
    expect(screen.queryByText('Channel')).not.toBeInTheDocument();
  });
});

describe('DeploymentDetail backup coverage + grants (spec 004)', () => {
  function renderBackupsTab() {
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[`/deployments/${deploymentId}?tab=backups`]}>
          <Routes>
            <Route path="/deployments/:deploymentId" element={<DeploymentDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    globalCache.clear();
    contractsApi.list.mockClear();
  });

  it('renders "Partially covered" with the unquiesced service named, for a partial coverage judgement', async () => {
    deploymentsApi.byId.mockResolvedValueOnce({
      ...deployment,
      contracts: {
        accepts: ['backup@1'],
        hooks: ['backup@1'],
        coverage: {
          'backup@1': {
            state: 'partial',
            targeted: 1,
            recognised: 2,
            participations: [{ id: 'default', service: 'postiz-postgres' }],
            databases: ['postiz-postgres', 'temporal-postgres'],
          },
        },
      },
    });
    renderBackupsTab();

    expect(await screen.findByText('Partially covered · 1 of 2')).toBeInTheDocument();
    const service = screen.getByText('temporal-postgres');
    expect(service.tagName).toBe('CODE');
    expect(service.closest('p')).toHaveTextContent('temporal-postgres has no pre-backup hook.');
  });

  it('names every unquiesced service, joined with "and" and a plural verb', async () => {
    deploymentsApi.byId.mockResolvedValueOnce({
      ...deployment,
      contracts: {
        accepts: ['backup@1'],
        hooks: ['backup@1'],
        coverage: {
          'backup@1': {
            state: 'partial',
            targeted: 1,
            recognised: 3,
            participations: [{ id: 'default', service: 'postiz-postgres' }],
            databases: ['postiz-postgres', 'temporal-postgres', 'cache-db'],
          },
        },
      },
    });
    renderBackupsTab();

    expect(await screen.findByText('temporal-postgres')).toHaveProperty('tagName', 'CODE');
    expect(screen.getByText('cache-db').tagName).toBe('CODE');
    expect(screen.getByText('cache-db').closest('p')).toHaveTextContent(
      'temporal-postgres and cache-db have no pre-backup hook.',
    );
  });

  it('falls back to "Quiesced" from `hooks` when `coverage` is absent (older server)', async () => {
    deploymentsApi.byId.mockResolvedValueOnce({
      ...deployment,
      contracts: { accepts: ['backup@1'], hooks: ['backup@1'] },
    });
    renderBackupsTab();

    expect(await screen.findByText('Quiesced')).toBeInTheDocument();
  });

  it('shows a Grants fact naming the container-logs grant when granted', async () => {
    deploymentsApi.byId.mockResolvedValueOnce({
      ...deployment,
      contracts: { provides: ['container-logs@1'], granted: ['container-logs@1'] },
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[`/deployments/${deploymentId}?tab=overview`]}>
          <Routes>
            <Route path="/deployments/:deploymentId" element={<DeploymentDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Grants')).toBeInTheDocument();
    expect(screen.getByText('Read the logs of every container on this host')).toBeInTheDocument();
  });

  it('shows no Grants fact when nothing is granted', async () => {
    deploymentsApi.byId.mockResolvedValueOnce({ ...deployment });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[`/deployments/${deploymentId}?tab=overview`]}>
          <Routes>
            <Route path="/deployments/:deploymentId" element={<DeploymentDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText('App'); // details card has rendered
    expect(screen.queryByText('Grants')).not.toBeInTheDocument();
    expect(screen.queryByText('Legacy grants')).not.toBeInTheDocument();
  });

  // F06: a migrated legacy privilege had NO operator-facing surface before —
  // an app could hold read access to every app's data and every stored env
  // record, and the only trace was a server-side `warn`.
  it('shows a Legacy grants fact, distinct from Grants, for a migrated legacy privilege', async () => {
    deploymentsApi.byId.mockResolvedValueOnce({
      ...deployment,
      contracts: { legacyGranted: ['apps-data'] },
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[`/deployments/${deploymentId}?tab=overview`]}>
          <Routes>
            <Route path="/deployments/:deploymentId" element={<DeploymentDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Legacy grants')).toBeInTheDocument();
    // The privilege is named in the same words the consent step uses, and the
    // row says the thing the operator could not previously know.
    expect(screen.getByText(/Read the data of every installed app.*never consented to/)).toBeInTheDocument();
    // Never folded into "Grants" — nobody approved this one.
    expect(screen.queryByText('Grants')).not.toBeInTheDocument();
  });
});

// #662: the standing grants surface (spec 012) lives on its own tab.
describe('DeploymentDetail Permissions tab (#662)', () => {
  it('renders the grants panel from the detail: held, declared and the consent history with notes', async () => {
    deploymentsApi.byId.mockResolvedValueOnce({
      ...deployment,
      contracts: { granted: ['container-logs@1'], declaredNotGranted: ['backup@1'] },
      grantHistory: [
        {
          at: '2026-12-03T00:00:00.000Z',
          action: 'reverted',
          grant: '*',
          releaseId: 'rel-2',
          note: 'upgrade never started',
        },
      ],
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[`/deployments/${deploymentId}?tab=permissions`]}>
          <Routes>
            <Route path="/deployments/:deploymentId" element={<DeploymentDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const panel = await screen.findByTestId('grants-panel');
    expect(
      within(panel).getByRole('button', { name: 'Revoke Read the logs of every container on this host' }),
    ).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: /^Grant / })).toBeInTheDocument();
    expect(within(panel).getByText('upgrade never started')).toBeInTheDocument();
  });
});

// #446: the remove confirmation is the shared `ConfirmDialog` with `danger`,
// not a hand-rolled modal — same copy, same handlers, same busy/error states.
describe('DeploymentDetail remove confirmation (#446)', () => {
  beforeEach(() => {
    deploymentsApi.byId.mockResolvedValue(deployment);
    deploymentsApi.remove.mockReset();
  });

  it('opens a danger-styled dialog with the removal copy and removes on confirm', async () => {
    deploymentsApi.remove.mockResolvedValue({ ok: true });
    renderDetail();

    fireEvent.click(await screen.findByRole('button', { name: /^remove$/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Remove My App?')).toBeInTheDocument();
    expect(
      within(dialog).getByText(/This permanently removes the deployment: it stops and deletes the containers/),
    ).toBeInTheDocument();

    // The destructive confirm carries ConfirmDialog's `danger` styling.
    const confirm = within(dialog).getByRole('button', { name: 'Remove' });
    expect(confirm).toHaveClass('bg-danger');

    fireEvent.click(confirm);
    // No force: the ordinary uninstall is the one that refuses if the
    // containers cannot be stopped (F09), and that refusal is the only route to
    // the forced variant.
    await waitFor(() => expect(deploymentsApi.remove).toHaveBeenCalledWith(deploymentId, undefined));
    // Removal navigates back to the list route.
    await waitFor(() => expect(screen.getByText('Deployments List')).toBeInTheDocument());
  });

  it("carries the server's removal warnings (the tailnet device to delete) to the list page", async () => {
    deploymentsApi.remove.mockResolvedValue({
      ok: true,
      warnings: ["Delete the device 'hola-my-app' in the Tailscale admin console."],
    });
    renderDetail();

    fireEvent.click(await screen.findByRole('button', { name: /^remove$/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(screen.getByText('Deployments List')).toBeInTheDocument());
    expect(screen.getByTestId('notice')).toHaveTextContent("Delete the device 'hola-my-app'");
  });

  it('keeps the dialog open and shows the failure inline when removal fails', async () => {
    deploymentsApi.remove.mockRejectedValue(new Error('teardown failed'));
    renderDetail();

    fireEvent.click(await screen.findByRole('button', { name: /^remove$/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));

    expect(await within(dialog).findByText('teardown failed')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  // F09: uninstall now refuses when the server cannot confirm the containers
  // stopped, rather than deleting the data root out from under a live database.
  // Without a route to the forced variant from here, a wedged container would
  // make a deployment unremovable from the dashboard — a data-loss bug traded
  // for an operability one. The force path is deliberately reachable ONLY after
  // that refusal, so an operator has seen the reason before overriding it.
  it('offers the forced removal only after a stop-failure refusal, and sends force on confirm', async () => {
    deploymentsApi.remove.mockRejectedValueOnce(
      new Error("Refusing to uninstall 'My App': its containers could not be stopped, and removing its data …"),
    );
    deploymentsApi.remove.mockResolvedValue({ ok: true });
    renderDetail();

    fireEvent.click(await screen.findByRole('button', { name: /^remove$/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));

    // The dialog turns into the force variant, naming what forcing costs.
    const force = await within(dialog).findByRole('button', { name: 'Force remove' });
    expect(within(dialog).getByText(/can leave containers running/)).toBeInTheDocument();

    fireEvent.click(force);
    await waitFor(() => expect(deploymentsApi.remove).toHaveBeenLastCalledWith(deploymentId, { force: true }));
  });

  // A failure that is NOT a stop failure must not open the force route: forcing
  // past (say) a storage error removes the record while leaving the data, which
  // is not what force is for.
  it('does not offer forced removal for an unrelated failure', async () => {
    deploymentsApi.remove.mockRejectedValue(new Error('network unreachable'));
    renderDetail();

    fireEvent.click(await screen.findByRole('button', { name: /^remove$/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));

    expect(await within(dialog).findByText('network unreachable')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Force remove' })).not.toBeInTheDocument();
  });

  it('closes without removing when Cancel is clicked', async () => {
    renderDetail();

    fireEvent.click(await screen.findByRole('button', { name: /^remove$/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deploymentsApi.remove).not.toHaveBeenCalled();
  });
});

// #584: data-aware rollback was unreachable from the dashboard (the Rollback
// button only switched to the History tab). The dialog offers the restore and
// pre-ticks it exactly when the server says an image-only rollback crosses a
// one-way upgrade and a snapshot for the target exists.
describe('DeploymentDetail rollback dialog (#584)', () => {
  const withTarget = (rollbackTarget: RollbackTarget): GetDeploymentResponse => ({
    ...deployment,
    version: '2.0.0',
    rollbackTarget,
  });
  const oneWay: RollbackTarget = {
    releaseId: 'r1',
    version: '1.0.0',
    fromVersion: '2.0.0',
    snapshotAvailable: true,
    boundary: 'one-way',
    boundaryVersions: ['2.0.0'],
  };

  beforeEach(() => {
    deploymentsApi.rollback.mockClear();
  });
  afterEach(() => {
    deploymentsApi.byId.mockResolvedValue(deployment);
  });

  async function openDialog() {
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /^rollback$/i }));
    const dialog = await screen.findByRole('dialog');
    const checkbox = within(dialog).getByRole('checkbox', { name: /also restore the pre-upgrade data snapshot/i });
    return { dialog, checkbox: checkbox as HTMLInputElement };
  }

  it('defaults the restore ON across a one-way upgrade with a snapshot, and sends restoreData', async () => {
    deploymentsApi.byId.mockResolvedValue(withTarget(oneWay));
    const { dialog, checkbox } = await openDialog();
    expect(within(dialog).getByText('Roll My App back to 1.0.0?')).toBeInTheDocument();
    expect(checkbox.checked).toBe(true);
    expect(checkbox.disabled).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Roll back' }));
    await waitFor(() =>
      expect(deploymentsApi.rollback).toHaveBeenCalledWith(deploymentId, { targetReleaseId: 'r1', restoreData: true }),
    );
  });

  it('unticking across a one-way upgrade warns, and sends the explicit imageOnly acknowledgement', async () => {
    deploymentsApi.byId.mockResolvedValue(withTarget(oneWay));
    const { dialog, checkbox } = await openDialog();
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(false);
    expect(within(dialog).getByText('One-way upgrade.')).toBeInTheDocument();

    const confirm = within(dialog).getByRole('button', { name: 'Roll back containers only' });
    expect(confirm).toHaveClass('bg-danger');
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(deploymentsApi.rollback).toHaveBeenCalledWith(deploymentId, { targetReleaseId: 'r1', imageOnly: true }),
    );
  });

  it('defaults the restore OFF when there is no one-way boundary, and sends a plain rollback', async () => {
    deploymentsApi.byId.mockResolvedValue(withTarget({ ...oneWay, boundary: 'none', boundaryVersions: undefined }));
    const { dialog, checkbox } = await openDialog();
    expect(checkbox.checked).toBe(false);
    expect(within(dialog).queryByText('One-way upgrade.')).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Roll back' }));
    await waitFor(() => expect(deploymentsApi.rollback).toHaveBeenCalledWith(deploymentId, { targetReleaseId: 'r1' }));
  });

  it('the restore can still be chosen when nothing forces it', async () => {
    deploymentsApi.byId.mockResolvedValue(withTarget({ ...oneWay, boundary: 'unknown', boundaryVersions: undefined }));
    const { dialog, checkbox } = await openDialog();
    expect(checkbox.checked).toBe(false);
    fireEvent.click(checkbox);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Roll back' }));
    await waitFor(() =>
      expect(deploymentsApi.rollback).toHaveBeenCalledWith(deploymentId, { targetReleaseId: 'r1', restoreData: true }),
    );
  });

  it('with no snapshot the restore is unavailable, and a one-way rollback is the warned containers-only one', async () => {
    deploymentsApi.byId.mockResolvedValue(withTarget({ ...oneWay, snapshotAvailable: false }));
    const { dialog, checkbox } = await openDialog();
    expect(checkbox.checked).toBe(false);
    expect(checkbox.disabled).toBe(true);
    expect(within(dialog).getByText(/No pre-upgrade snapshot exists for 1.0.0/)).toBeInTheDocument();
    expect(within(dialog).getByText('One-way upgrade.')).toBeInTheDocument();
  });

  it('shows a server refusal inline and keeps the dialog open', async () => {
    deploymentsApi.byId.mockResolvedValue(withTarget({ ...oneWay, boundary: 'none', boundaryVersions: undefined }));
    deploymentsApi.rollback.mockRejectedValueOnce(new Error('Rolling back to 1.0.0 crosses a one-way upgrade (2.0.0)'));
    const { dialog } = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Roll back' }));
    expect(await within(dialog).findByText(/crosses a one-way upgrade/)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('with nothing to roll back to, the button still just opens History', async () => {
    deploymentsApi.byId.mockResolvedValue(deployment);
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /^rollback$/i }));
    expect(await screen.findByText('Release & job history')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('private Tailscale ingress (spec 010)', () => {
  const SECRET = 'tskey-auth-kABC123-VERYSECRETVALUE';

  function renderOverview() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/deployments/${deploymentId}?tab=overview`]}>
          <Routes>
            <Route path="/deployments/:deploymentId" element={<DeploymentDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  const card = async () => within(await screen.findByTestId('tailscale-ingress-card'));
  const lastSetBody = () => {
    const calls = deploymentsApi.tailscaleIngress.set.mock.calls;
    const call = calls[calls.length - 1];
    if (!call) throw new Error('set was not called');
    return call[1];
  };

  beforeEach(() => {
    deploymentsApi.byId.mockResolvedValue(deployment);
    deploymentsApi.tailscaleIngress.get.mockReset();
    deploymentsApi.tailscaleIngress.set.mockClear();
    deploymentsApi.tailscaleIngress.disable.mockClear();
    deploymentsApi.tailscaleIngress.get.mockImplementation(async () => tsOff());
  });

  it('off state offers Enable', async () => {
    renderOverview();
    const c = await card();
    expect(await c.findByRole('button', { name: 'Enable' })).toBeInTheDocument();
    expect(c.queryByRole('button', { name: 'Disable' })).not.toBeInTheDocument();
  });

  // Spec 015 (task 25): no real-tailnet evidence exists, so the card says
  // "Experimental" whether the ingress is off or on.
  it('is labelled experimental, off and on', async () => {
    renderOverview();
    let c = await card();
    expect(await c.findByTestId('tailscale-experimental')).toHaveTextContent('Experimental');
    expect(c.getByTestId('tailscale-experimental-note')).toHaveTextContent('not yet been validated on a real tailnet');
    cleanup();

    deploymentsApi.tailscaleIngress.get.mockImplementation(async () =>
      tsOn('connected', { dnsName: 'myapp.example.ts.net', port: 443 }),
    );
    renderOverview();
    c = await card();
    expect(await c.findByTestId('tailscale-experimental')).toBeInTheDocument();
  });

  it('connected shows the address and the Edit/Disable/credential controls', async () => {
    deploymentsApi.tailscaleIngress.get.mockImplementation(async () =>
      tsOn('connected', { dnsName: 'myapp.example.ts.net', port: 443, addresses: ['100.64.0.1'] }),
    );
    renderOverview();
    const c = await card();
    expect(await c.findByText('https://myapp.example.ts.net')).toBeInTheDocument();
    expect(c.getByTestId('tailscale-state')).toHaveTextContent('Connected');
    expect(c.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(c.getByRole('button', { name: 'Supply new credential' })).toBeInTheDocument();
    expect(c.getByRole('button', { name: 'Disable' })).toBeInTheDocument();
  });

  it('waiting for approval shows the action text', async () => {
    deploymentsApi.tailscaleIngress.get.mockImplementation(async () =>
      tsOn('waiting-for-approval', { action: 'Approve this host for svc:myapp in the admin console.' }),
    );
    renderOverview();
    const c = await card();
    expect(await c.findByText('Approve this host for svc:myapp in the admin console.')).toBeInTheDocument();
    expect(c.getByTestId('tailscale-state')).toHaveTextContent('Waiting for approval');
  });

  it('enable submits the right body, uses a password input, and never renders the credential back', async () => {
    renderOverview();
    const c = await card();
    fireEvent.click(await c.findByRole('button', { name: 'Enable' }));
    const dialog = within(await screen.findByRole('dialog'));

    const key = dialog.getByLabelText('Tailscale credential') as HTMLInputElement;
    expect(key.type).toBe('password');
    fireEvent.change(dialog.getByLabelText('Service name'), { target: { value: 'svc:myapp' } });
    fireEvent.change(key, { target: { value: `  ${SECRET} ` } });
    fireEvent.click(dialog.getByRole('button', { name: 'Enable' }));

    await waitFor(() => expect(deploymentsApi.tailscaleIngress.set).toHaveBeenCalledTimes(1));
    expect(deploymentsApi.tailscaleIngress.set.mock.calls[0]?.[0]).toBe(deploymentId);
    expect(lastSetBody()).toEqual({
      serviceName: 'svc:myapp',
      tag: 'tag:hola-ingress',
      backend: { service: 'web', port: 8080 },
      mode: 'https',
      listenPort: 443,
      authKey: SECRET,
    });
    // Dialog closes and the credential is nowhere in the document.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain('VERYSECRET');
    expect(await screen.findByText(/restarting to apply it/)).toBeInTheDocument();
  });

  it('requires a credential on first enable without calling the API', async () => {
    renderOverview();
    const c = await card();
    fireEvent.click(await c.findByRole('button', { name: 'Enable' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Enable' }));
    expect(await dialog.findByText(/credential is required/i)).toBeInTheDocument();
    expect(deploymentsApi.tailscaleIngress.set).not.toHaveBeenCalled();
  });

  it('refuses a port that does not parse instead of silently sending the default', async () => {
    renderOverview();
    const c = await card();
    fireEvent.click(await c.findByRole('button', { name: 'Enable' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Tailscale credential'), { target: { value: SECRET } });
    fireEvent.change(dialog.getByLabelText('Listen port'), { target: { value: '84a3' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Enable' }));
    expect(await dialog.findByText(/listen port must be a whole number/i)).toBeInTheDocument();
    expect(deploymentsApi.tailscaleIngress.set).not.toHaveBeenCalled();
  });

  it('a removal still in progress is shown as such, with no Enable button', async () => {
    deploymentsApi.tailscaleIngress.get.mockImplementation(async () => ({
      ...tsOff(),
      setting: { ...tsSetting, enabled: false, removalPending: true },
      status: {
        state: 'off',
        message: "Disabling: the device 'hola-myapp' will be signed out when the app restarts.",
        observedAt: 'x',
      },
    }));
    renderOverview();
    const c = await card();
    expect(await c.findByTestId('tailscale-removing')).toHaveTextContent(/Disabling/);
    expect(c.queryByRole('button', { name: 'Enable' })).not.toBeInTheDocument();
  });

  it('clears the credential when the dialog is cancelled', async () => {
    renderOverview();
    const c = await card();
    fireEvent.click(await c.findByRole('button', { name: 'Enable' }));
    let dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Tailscale credential'), { target: { value: SECRET } });
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(await c.findByRole('button', { name: 'Enable' }));
    dialog = within(await screen.findByRole('dialog'));
    expect((dialog.getByLabelText('Tailscale credential') as HTMLInputElement).value).toBe('');
  });

  it('shows the forward-auth acknowledgement only when required, and gates submit on it', async () => {
    // Not required: no checkbox.
    renderOverview();
    let c = await card();
    fireEvent.click(await c.findByRole('button', { name: 'Enable' }));
    let dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByRole('checkbox')).not.toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    cleanup();

    // Required: checkbox, and submitting without it is refused client-side.
    deploymentsApi.tailscaleIngress.get.mockImplementation(async () =>
      tsOff({ requiresForwardAuthAcknowledgement: true }),
    );
    renderOverview();
    c = await card();
    fireEvent.click(await c.findByRole('button', { name: 'Enable' }));
    dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Tailscale credential'), { target: { value: SECRET } });
    fireEvent.click(dialog.getByRole('button', { name: 'Enable' }));
    expect(await dialog.findByText(/acknowledge that the private address bypasses forward-auth/i)).toBeInTheDocument();
    expect(deploymentsApi.tailscaleIngress.set).not.toHaveBeenCalled();

    fireEvent.click(dialog.getByRole('checkbox'));
    fireEvent.click(dialog.getByRole('button', { name: 'Enable' }));
    await waitFor(() => expect(deploymentsApi.tailscaleIngress.set).toHaveBeenCalledTimes(1));
    expect(lastSetBody().acknowledgeForwardAuthBypass).toBe(true);
  });

  it('supplying a new credential re-sends the current setting with only the credential changed', async () => {
    deploymentsApi.tailscaleIngress.get.mockImplementation(async () => tsOn('needs-sign-in'));
    renderOverview();
    const c = await card();
    fireEvent.click(await c.findByRole('button', { name: 'Supply new credential' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByLabelText('Service name')).not.toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('Tailscale credential'), { target: { value: SECRET } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save credential' }));
    await waitFor(() => expect(deploymentsApi.tailscaleIngress.set).toHaveBeenCalledTimes(1));
    expect(lastSetBody()).toMatchObject({
      serviceName: 'svc:myapp',
      tag: 'tag:hola-ingress',
      backend: { service: 'web', port: 8080 },
      authKey: SECRET,
    });
  });

  it('shows a server refusal inline and keeps the dialog open', async () => {
    deploymentsApi.tailscaleIngress.set.mockRejectedValueOnce(
      new Error('That service name is already used by another app.'),
    );
    renderOverview();
    const c = await card();
    fireEvent.click(await c.findByRole('button', { name: 'Enable' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Tailscale credential'), { target: { value: SECRET } });
    fireEvent.click(dialog.getByRole('button', { name: 'Enable' }));
    expect(await dialog.findByText(/already used by another app/)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('disable confirm names the device to delete, then disables', async () => {
    deploymentsApi.tailscaleIngress.get.mockImplementation(async () =>
      tsOn('connected', { dnsName: 'myapp.example.ts.net', port: 443 }),
    );
    renderOverview();
    const c = await card();
    fireEvent.click(await c.findByRole('button', { name: 'Disable' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/hola-myapp/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Disable' }));
    await waitFor(() => expect(deploymentsApi.tailscaleIngress.disable).toHaveBeenCalledWith(deploymentId));
    expect(await screen.findByText(/Device removal pending\./)).toBeInTheDocument();
  });

  it('the guide is collapsed by default, shows the additive-policy note, and has copy buttons', async () => {
    const writeText = vi.fn(async () => {});
    const spy = vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText);
    renderOverview();
    const c = await card();
    expect(c.queryByText(/Tailnet policy is additive/)).not.toBeInTheDocument();
    fireEvent.click(await c.findByRole('button', { name: /setup guide/i }));
    expect(c.getByText(/Tailnet policy is additive/)).toBeInTheDocument();
    expect(c.getByText('Define the Service')).toBeInTheDocument();
    fireEvent.click(c.getByRole('button', { name: /copy snippet for define the service/i }));
    expect(writeText).toHaveBeenCalledWith('{"autoApprovers":{}}');
    spy.mockRestore();
  });
  describe('Tailscale-only exposure (#596)', () => {
    const connectedOn = (
      setting: Partial<TailscaleIngressSetting> = {},
      over: Partial<GetTailscaleIngressResponse['defaults']> = {},
    ) => {
      deploymentsApi.tailscaleIngress.get.mockImplementation(async () => ({
        ...tsOn('connected', { dnsName: 'myapp.example.ts.net', port: 443 }),
        setting: { ...tsSetting, ...setting },
        defaults: { ...tsOff().defaults, ...over },
      }));
    };
    const openEdit = async () => {
      const c = await card();
      fireEvent.click(await c.findByRole('button', { name: 'Edit' }));
      return within(await screen.findByRole('dialog'));
    };

    it('the card states the exposure plainly in both modes', async () => {
      connectedOn();
      renderOverview();
      expect(await (await card()).findByTestId('tailscale-exposure')).toHaveTextContent(
        'Reachable: public hostname and Tailscale',
      );
      cleanup();
      connectedOn({ exposure: 'tailscale-only' });
      renderOverview();
      expect(await (await card()).findByTestId('tailscale-exposure')).toHaveTextContent(
        'Reachable: Tailscale only — no public hostname',
      );
    });

    it('the choice is disabled with the reason when the app signs in through its hostname', async () => {
      connectedOn(
        {},
        {
          tailscaleOnlySupported: false,
          tailscaleOnlyUnsupportedReason: 'This app signs in with native-oidc, which is tied to its public hostname.',
        },
      );
      renderOverview();
      const dialog = await openEdit();
      expect(dialog.getByLabelText(/Tailscale only/)).toBeDisabled();
      expect(dialog.getByTestId('tailscale-only-blocked')).toHaveTextContent('native-oidc');
    });

    it('the choice is disabled until the private address is connected', async () => {
      deploymentsApi.tailscaleIngress.get.mockImplementation(async () => tsOn('waiting-for-approval'));
      renderOverview();
      const dialog = await openEdit();
      expect(dialog.getByLabelText(/Tailscale only/)).toBeDisabled();
      expect(dialog.getByTestId('tailscale-only-blocked')).toHaveTextContent(/Connected/);
    });

    it('is disabled on a first enable (two-step flow)', async () => {
      renderOverview();
      const c = await card();
      fireEvent.click(await c.findByRole('button', { name: 'Enable' }));
      const dialog = within(await screen.findByRole('dialog'));
      expect(dialog.getByLabelText(/Tailscale only/)).toBeDisabled();
      expect(dialog.getByTestId('tailscale-only-blocked')).toHaveTextContent(/Enable private ingress first/);
    });

    it('requires the acknowledgement checkbox, then sends exposure and the acknowledgement', async () => {
      connectedOn();
      renderOverview();
      const dialog = await openEdit();
      fireEvent.click(dialog.getByLabelText(/Tailscale only/));
      fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
      expect(await dialog.findByText(/Acknowledge that Tailscale-only/)).toBeInTheDocument();
      expect(deploymentsApi.tailscaleIngress.set).not.toHaveBeenCalled();
      fireEvent.click(dialog.getByRole('checkbox'));
      fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(deploymentsApi.tailscaleIngress.set).toHaveBeenCalledTimes(1));
      expect(lastSetBody()).toMatchObject({ exposure: 'tailscale-only', acknowledgeTailscaleOnly: true });
    });

    it('switching back to both sends no tailscale-only fields', async () => {
      connectedOn({ exposure: 'tailscale-only' });
      renderOverview();
      const dialog = await openEdit();
      expect(dialog.getByLabelText(/Tailscale only/)).toBeChecked();
      fireEvent.click(dialog.getByLabelText(/Public hostname and Tailscale/));
      fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(deploymentsApi.tailscaleIngress.set).toHaveBeenCalledTimes(1));
      expect(lastSetBody()).not.toHaveProperty('exposure');
      expect(lastSetBody()).not.toHaveProperty('acknowledgeTailscaleOnly');
    });

    it('a credential-only login keeps a tailscale-only exposure', async () => {
      deploymentsApi.tailscaleIngress.get.mockImplementation(async () => ({
        ...tsOn('needs-sign-in'),
        setting: { ...tsSetting, exposure: 'tailscale-only' as const },
      }));
      renderOverview();
      const c = await card();
      fireEvent.click(await c.findByRole('button', { name: 'Supply new credential' }));
      const dialog = within(await screen.findByRole('dialog'));
      fireEvent.change(dialog.getByLabelText('Tailscale credential'), { target: { value: SECRET } });
      fireEvent.click(dialog.getByRole('button', { name: 'Save credential' }));
      await waitFor(() => expect(deploymentsApi.tailscaleIngress.set).toHaveBeenCalledTimes(1));
      expect(lastSetBody()).toMatchObject({
        exposure: 'tailscale-only',
        acknowledgeTailscaleOnly: true,
        authKey: SECRET,
      });
    });

    describe('the page address / Open link', () => {
      const withUrl = (url: string | undefined, exposure: 'both' | 'tailscale-only') => {
        deploymentsApi.byId.mockResolvedValue({
          ...deployment,
          ...(url ? { url } : {}),
          tailscaleIngress: { enabled: true, serviceName: 'svc:myapp', exposure },
        });
      };

      it('points at the tailnet name when tailscale-only and connected', async () => {
        withUrl('https://myapp.example.ts.net', 'tailscale-only');
        connectedOn({ exposure: 'tailscale-only' });
        renderOverview();
        expect((await screen.findAllByText('https://myapp.example.ts.net')).length).toBeGreaterThan(0);
      });

      it('is hidden when tailscale-only and not connected', async () => {
        withUrl('https://myapp.example.ts.net', 'tailscale-only');
        deploymentsApi.tailscaleIngress.get.mockImplementation(async () => ({
          ...tsOn('disconnected'),
          setting: { ...tsSetting, exposure: 'tailscale-only' as const },
        }));
        renderOverview();
        await card();
        await waitFor(() => expect(screen.getByTestId('tailscale-state')).toHaveTextContent('Disconnected'));
        expect(screen.queryByText('https://myapp.example.ts.net')).not.toBeInTheDocument();
      });

      it('is unchanged for exposure both', async () => {
        withUrl('https://myapp.local.hola', 'both');
        connectedOn();
        renderOverview();
        expect((await screen.findAllByText('https://myapp.local.hola')).length).toBeGreaterThan(0);
      });
    });
  });
});

// #774: while a lifecycle job waits for SSO (Authentik), the detail carries
// `waitingOn`. The page explains it under the header as a pause, with the
// server's message and how long it has been waiting, and drops it on refresh.
describe('DeploymentDetail waiting on SSO (#774)', () => {
  const MESSAGE = 'The restart stays queued and retries every 60 s until SSO (Authentik) answers.';
  const waitingDeployment = (): GetDeploymentResponse => ({
    ...deployment,
    status: 'installing',
    waitingOn: { dependency: 'sso', since: new Date(Date.now() - 5 * 60_000).toISOString(), message: MESSAGE },
  });

  afterEach(() => {
    deploymentsApi.byId.mockImplementation(async () => deployment);
  });

  it('shows the notice with the message and since when, without an error state', async () => {
    deploymentsApi.byId.mockImplementation(async () => waitingDeployment());
    renderDetail();

    const notice = await screen.findByRole('status', { name: 'Waiting for SSO' });
    expect(notice).toHaveTextContent('Waiting for SSO');
    expect(notice).toHaveTextContent('since 5 minutes ago');
    expect(notice).toHaveTextContent(MESSAGE);
    expect(notice).toHaveTextContent(/pause, not a failure/);
    // The status still reads as in progress, not as an error.
    expect(screen.getByText('Installing')).toBeInTheDocument();
    expect(screen.queryByText('Error')).not.toBeInTheDocument();
  });

  it('shows no notice when waitingOn is absent', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByText('Running')).toBeInTheDocument());
    expect(screen.queryByRole('status', { name: 'Waiting for SSO' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Waiting for SSO/)).not.toBeInTheDocument();
  });

  it('appears and disappears as deployment_update refreshes the detail', async () => {
    const { queryClient } = renderDetail();
    await waitFor(() => expect(screen.getByText('Running')).toBeInTheDocument());
    expect(screen.queryByRole('status', { name: 'Waiting for SSO' })).not.toBeInTheDocument();

    const update = () =>
      act(() => {
        handleGlobalEvent(queryClient, {
          type: 'deployment_update',
          data: { deploymentId, status: 'running', lastUpdated: new Date(Date.now() + 1000).toISOString() },
        });
      });

    // The notice follows `waitingOn`, not the status beside it.
    deploymentsApi.byId.mockImplementation(async () => ({ ...waitingDeployment(), status: 'running' }));
    update();
    expect(await screen.findByRole('status', { name: 'Waiting for SSO' })).toHaveTextContent(MESSAGE);

    deploymentsApi.byId.mockImplementation(async () => deployment);
    update();
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Waiting for SSO' })).not.toBeInTheDocument());
  });
});
