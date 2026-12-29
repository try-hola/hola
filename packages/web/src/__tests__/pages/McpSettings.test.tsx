import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { McpProfile } from '@hola/shared';
import {
  GRANT_MANAGER,
  READ_ONLY,
  TOKEN_VALUE,
  createFakeMcp,
  httpError,
  offStatus,
  profile,
  status,
  targetRow,
  tokenMeta,
  type FakeMcp,
} from '../helpers/mcp';

let fake: FakeMcp;
vi.mock('../../utils/api-hybrid', async () => ({
  api: new Proxy(
    {},
    {
      get: (_t, key: string) => (fake.hybrid as Record<string, unknown>)[key],
    },
  ),
}));

const { McpSettings } = await import('../../pages/McpSettings');

const WAIT = { timeout: 5000 };

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <McpSettings />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const writeText = vi.fn(async (_text: string) => undefined);

beforeEach(() => {
  fake = createFakeMcp();
  writeText.mockClear();
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText);
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const adminCallNames = ['profiles.list', 'tokens.list', 'bindings.list', 'tools.observations', 'audit', 'clientSetup'];

describe('Settings → MCP: read-only principal', () => {
  it('shows the status but no control, and asks for nothing administrator-only', async () => {
    fake.db.principal = READ_ONLY;
    renderPage();

    expect(await screen.findByText('Healthy', undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByTestId('mcp-last-checked')).toHaveTextContent('Last checked');
    expect(screen.getByText('600 requests a minute · 60 s idle timeout · 64 requests in flight')).toBeInTheDocument();

    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('radio', { name: /public/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /reconcile/i })).toBeNull();
    expect(screen.queryByRole('heading', { name: /profiles/i })).toBeNull();
    expect(screen.queryByRole('heading', { name: /tokens/i })).toBeNull();
    expect(screen.queryByRole('heading', { name: /audit/i })).toBeNull();
    expect(screen.queryByRole('heading', { name: /client setup/i })).toBeNull();
    expect(screen.queryByRole('heading', { name: /bindings/i })).toBeNull();
    // The targets table is status-grade and stays.
    expect(screen.getByRole('heading', { name: /targets/i })).toBeInTheDocument();
    for (const n of adminCallNames) expect(fake.callsOf(n)).toHaveLength(0);
  });
});

describe('Settings → MCP: apps that switch MCP on themselves (#812)', () => {
  it('says where the setting is and links to the installed apps, next to Targets', async () => {
    fake.db.principal = READ_ONLY;
    renderPage();

    const note = await screen.findByTestId('mcp-app-setting-note', undefined, WAIT);
    expect(note).toHaveTextContent(
      'Some apps turn MCP on with their own setting, found on the app’s Configuration tab.',
    );
    expect(within(note).getByRole('link', { name: 'Installed apps' })).toHaveAttribute('href', '/apps');
    expect(screen.getByRole('heading', { name: /targets/i })).toBeInTheDocument();
  });
});

describe('Settings → MCP: provider card', () => {
  it('shows "last checked" and a healthy badge only when status says healthy', async () => {
    renderPage();
    expect(await screen.findByText('Healthy', undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByTestId('mcp-last-checked')).toHaveTextContent(/Last checked/);
    cleanup();

    fake = createFakeMcp();
    fake.db.status = status({
      provider: { state: 'enabled' },
      gateway: { ...status().gateway!, state: 'starting' },
    });
    renderPage();
    await screen.findByTestId('mcp-last-checked', undefined, WAIT);
    expect(screen.queryByText('Healthy')).toBeNull();
    expect(screen.getByTestId('mcp-state')).toHaveTextContent(/starting/i);
  });

  it('does not call a degraded gateway healthy', async () => {
    fake.db.status = status({
      provider: { state: 'degraded', reason: 'apply-unconfirmed' },
      gateway: { ...status().gateway!, state: 'degraded' },
    });
    renderPage();
    await screen.findByTestId('mcp-last-checked', undefined, WAIT);
    expect(screen.queryByText('Healthy')).toBeNull();
    expect(screen.getByTestId('mcp-state')).toHaveTextContent(/degraded/i);
  });

  it('keeps the last status, marked stale, when a refresh fails', async () => {
    renderPage();
    await screen.findByText('Healthy', undefined, WAIT);
    fake.failures.set('status', httpError(500, 'The server could not be reached.'));
    fireEvent.click(screen.getByRole('button', { name: /refresh status/i }));
    expect(await screen.findByTestId('mcp-stale', undefined, WAIT)).toHaveTextContent(/last status/i);
    // The old time is still shown; the badge is no longer a claim of health.
    expect(screen.getByTestId('mcp-last-checked')).toBeInTheDocument();
    expect(screen.queryByText('Healthy')).toBeNull();
  });

  it('switches MCP off only after confirmation, then shows it off', async () => {
    renderPage();
    const toggle = await screen.findByRole('switch', { name: /mcp enabled/i }, WAIT);
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(toggle);
    expect(fake.callsOf('setProvider')).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /switch off/i }));

    await waitFor(() => expect(fake.callsOf('setProvider')).toHaveLength(1));
    expect(fake.callsOf('setProvider')[0]!.args[0]).toEqual({ enabled: false });
    await waitFor(
      () => expect(screen.getByRole('switch', { name: /mcp enabled/i })).toHaveAttribute('aria-checked', 'false'),
      WAIT,
    );
  });

  it('says MCP is off after switching it off (#820)', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('switch', { name: /mcp enabled/i }, WAIT));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /switch off/i }));
    expect(await screen.findByText('MCP aggregation is off.', undefined, WAIT)).toBeInTheDocument();
  });

  it('says MCP is on after switching it on', async () => {
    fake.db.status = offStatus();
    renderPage();
    const toggle = await screen.findByRole('switch', { name: /mcp enabled/i }, WAIT);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    expect(await screen.findByText('MCP aggregation is on.', undefined, WAIT)).toBeInTheDocument();
    expect(fake.callsOf('setProvider')[0]!.args[0]).toEqual({ enabled: true });
  });

  it('host gate on, no switch recorded: says MCP is on, and recording it says nothing turned on (#820)', async () => {
    fake.db.status = status({ operatorSwitch: { state: 'absent' } });
    renderPage();
    expect(await screen.findByTestId('mcp-operator-switch', undefined, WAIT)).toHaveTextContent(
      'Not set: on because the host gate is on',
    );
    expect(screen.getByRole('switch', { name: /mcp enabled/i })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('button', { name: /record as on/i }));
    expect(
      await screen.findByText(
        'MCP was already on (host gate on); recorded your choice as the operator switch.',
        undefined,
        WAIT,
      ),
    ).toBeInTheDocument();
    expect(fake.callsOf('setProvider')[0]!.args[0]).toEqual({ enabled: true });
    expect(screen.queryByText('MCP aggregation is on.')).toBeNull();
    // The recorded switch replaces the button.
    await waitFor(() => expect(screen.queryByRole('button', { name: /record as on/i })).toBeNull(), WAIT);
    expect(screen.getByTestId('mcp-operator-switch')).toHaveTextContent(/^On \(operator\)/);
  });

  it('an answer that changed nothing says so', async () => {
    fake.db.status = status({ operatorSwitch: { state: 'absent' } });
    fake.api.setProvider.mockImplementationOnce(async () => ({ ...status(), changed: false, recorded: false }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /record as on/i }, WAIT));
    expect(
      await screen.findByText('MCP aggregation was already on. Nothing changed.', undefined, WAIT),
    ).toBeInTheDocument();
  });

  it('a refused recording shows the refusal and keeps the switch unset with its button', async () => {
    fake.db.status = status({ operatorSwitch: { state: 'absent' } });
    fake.failures.set(
      'setProvider',
      httpError(409, 'MCP aggregation cannot be enabled while app network isolation is legacy.', {
        action: 'Set HOLA_APP_NETWORK_ISOLATION=enforce and run `hola update`',
      }),
    );
    renderPage();
    const record = await screen.findByRole('button', { name: /record as on/i }, WAIT);
    expect(record).toHaveAccessibleName('Record as on: the MCP operator switch');
    fireEvent.click(record);
    expect(await screen.findByText(/network isolation is legacy/i, undefined, WAIT)).toBeInTheDocument();
    expect(screen.queryByText(/recorded your choice/i)).toBeNull();
    expect(screen.getByTestId('mcp-operator-switch')).toHaveTextContent('Not set: on because the host gate is on');
    expect(screen.getByRole('button', { name: /record as on/i })).toBeEnabled();
  });

  it('a read-only principal sees the unset switch but no button to record it', async () => {
    fake.db.principal = READ_ONLY;
    fake.db.status = status({ operatorSwitch: { state: 'absent' } });
    renderPage();
    expect(await screen.findByTestId('mcp-operator-switch', undefined, WAIT)).toHaveTextContent('Not set');
    expect(screen.queryByRole('button', { name: /record as on/i })).toBeNull();
  });

  it('shows the host step instead of a working switch while the host gate is off', async () => {
    fake.db.status = status({
      hostGate: { enabled: false },
      effective: 'off',
      operatorSwitch: { state: 'absent' },
      provider: { state: 'denied', reason: 'not-installed' },
      gateway: undefined,
    });
    renderPage();
    expect(await screen.findByText(/HOLA_MCP_ENABLED/, undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /mcp enabled/i })).toBeDisabled();
  });

  it('public exposure needs a typed confirmation, and sends nothing without it', async () => {
    renderPage();
    const pub = await screen.findByRole('radio', { name: /public/i }, WAIT);
    fireEvent.click(pub);

    const dialog = screen.getByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: /make public/i });
    expect(confirm).toBeDisabled();
    expect(fake.callsOf('setProvider')).toHaveLength(0);

    fireEvent.change(within(dialog).getByLabelText(/type public to confirm/i), { target: { value: 'publc' } });
    expect(confirm).toBeDisabled();

    // Cancelling sends nothing and leaves private selected.
    fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));
    expect(fake.callsOf('setProvider')).toHaveLength(0);
    expect(screen.getByRole('radio', { name: /private/i })).toBeChecked();

    fireEvent.click(screen.getByRole('radio', { name: /public/i }));
    const again = screen.getByRole('dialog');
    fireEvent.change(within(again).getByLabelText(/type public to confirm/i), { target: { value: 'public' } });
    fireEvent.click(within(again).getByRole('button', { name: /make public/i }));

    await waitFor(() => expect(fake.callsOf('setProvider')).toHaveLength(1));
    expect(fake.callsOf('setProvider')[0]!.args[0]).toEqual({ exposure: 'public', acknowledgePublicExposure: true });
  });

  it('going back to private needs no confirmation', async () => {
    fake.db.status = status({
      exposure: { mode: 'public', source: 'operator', publicAcknowledgedAt: '2026-12-18T10:00:00.000Z' },
    });
    renderPage();
    fireEvent.click(await screen.findByRole('radio', { name: /private/i }, WAIT));
    await waitFor(() => expect(fake.callsOf('setProvider')).toHaveLength(1));
    expect(fake.callsOf('setProvider')[0]!.args[0]).toEqual({ exposure: 'private' });
  });

  it('shows a 403 as needing an administrator and keeps the switch where it was', async () => {
    fake.failures.set('setProvider', httpError(403, 'Forbidden'));
    renderPage();
    const toggle = await screen.findByRole('switch', { name: /mcp enabled/i }, WAIT);
    fireEvent.click(toggle);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /switch off/i }));

    expect(await screen.findByText(/needs an administrator/i, undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /mcp enabled/i })).toHaveAttribute('aria-checked', 'true');
  });

  it('requests a reconcile', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /reconcile now/i }, WAIT));
    await waitFor(() => expect(fake.callsOf('reconcile')).toHaveLength(1));
    expect(await screen.findByRole('status', undefined, WAIT)).toHaveTextContent(/reconcile requested/i);
  });

  it('with MCP off, reconcile is not offered', async () => {
    fake.db.status = offStatus();
    renderPage();
    await screen.findByRole('switch', { name: /mcp enabled/i }, WAIT);
    expect(screen.getByRole('switch', { name: /mcp enabled/i })).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('button', { name: /reconcile now/i })).toBeNull();
  });
});

describe('Settings → MCP: targets', () => {
  it('tells two deployments of one app apart, and keeps app state and target state apart', async () => {
    fake.db.targets = [
      targetRow({
        deploymentId: 'notes-aaa111',
        deploymentName: 'Team notes',
        targetId: 'ledgeraaaaaa',
        endpointId: 'main',
        appState: 'running',
      }),
      targetRow({
        deploymentId: 'notes-bbb222',
        deploymentName: 'Personal notes',
        targetId: 'ledgerbbbbbb',
        endpointId: 'docs',
        appState: 'stopped',
        participation: { endpointId: 'docs', state: 'degraded' },
        target: {
          targetId: 'ledgerbbbbbb',
          deploymentId: 'notes-bbb222',
          endpointId: 'docs',
          state: 'degraded',
          reason: 'not-running',
        },
        tools: { count: 3, longNames: 1, listed: false, observedAt: '2026-12-19T08:00:00.000Z' },
      }),
    ];
    renderPage();
    const second = (await screen.findByText('Personal notes', undefined, WAIT)).closest('tr')!;
    const first = screen.getByText('Team notes').closest('tr')!;

    expect(within(first).getByText('notes-aaa111')).toBeInTheDocument();
    expect(within(first).getByText('main')).toBeInTheDocument();
    expect(within(first).getByText('ledgeraaaaaa')).toBeInTheDocument();
    expect(within(second).getByText('notes-bbb222')).toBeInTheDocument();
    expect(within(second).getByText('docs')).toBeInTheDocument();
    expect(within(second).getByText('ledgerbbbbbb')).toBeInTheDocument();

    // App state and target state are separate cells with separate values.
    expect(within(second).getByTestId('app-state')).toHaveTextContent(/stopped/i);
    expect(within(second).getByTestId('target-state')).toHaveTextContent(/degraded/i);
    expect(within(second).getByTestId('target-state')).toHaveTextContent(/not-running/);
    expect(within(first).getByTestId('app-state')).toHaveTextContent(/running/i);
    expect(within(second).getByTestId('tools')).toHaveTextContent(/3 tools/);
    expect(within(second).getByTestId('tools')).toHaveTextContent(/not listed/i);
  });
});

describe('Settings → MCP: profile grants', () => {
  beforeEach(() => {
    fake.db.observations = {
      targets: [
        {
          targetId: 'ledgeraaaaaa',
          names: ['create_note', 'delete_note', 'search'],
          observedAt: '2026-12-19T08:00:00.000Z',
          generation: 4,
        },
      ],
      reviews: [],
    };
  });

  async function openEditor() {
    fireEvent.click(await screen.findByRole('button', { name: /edit grants of operations/i }, WAIT));
    const editor = await screen.findByRole('region', { name: /grants of operations/i }, WAIT);
    // Nothing is chosen for the operator: the target is picked by hand too.
    await within(editor).findByRole('option', { name: /ledgeraaaaaa/ }, WAIT);
    expect(within(editor).getByLabelText('Target')).toHaveValue('');
    fireEvent.change(within(editor).getByLabelText('Target'), { target: { value: 'notes-aaa111/main' } });
    return editor;
  }

  it('pre-selects no tool, offers the observed names and sends exactly the ticked ones', async () => {
    renderPage();
    const editor = await openEditor();
    await within(editor).findByRole('checkbox', { name: 'create_note' }, WAIT);
    for (const n of ['create_note', 'delete_note', 'search']) {
      expect(within(editor).getByRole('checkbox', { name: n })).not.toBeChecked();
    }
    expect(within(editor).getByRole('radio', { name: /exact tools/i })).toBeChecked();
    // Nothing ticked: nothing to save.
    expect(within(editor).getByRole('button', { name: /save grant/i })).toBeDisabled();

    fireEvent.click(within(editor).getByRole('checkbox', { name: 'search' }));
    fireEvent.click(within(editor).getByRole('checkbox', { name: 'create_note' }));
    fireEvent.click(within(editor).getByRole('button', { name: /save grant/i }));

    await waitFor(() => expect(fake.callsOf('profiles.setGrants')).toHaveLength(1));
    expect(fake.callsOf('profiles.setGrants')[0]!.args).toEqual([
      'ops',
      [
        {
          deploymentId: 'notes-aaa111',
          endpointId: 'main',
          targetId: 'ledgeraaaaaa',
          tools: { kind: 'tools', names: ['create_note', 'search'] },
        },
      ],
    ]);
  });

  it('accepts a typed name that fits the grammar and refuses one that does not', async () => {
    renderPage();
    const editor = await openEditor();
    const input = await within(editor).findByLabelText(/tool name/i, undefined, WAIT);

    fireEvent.change(input, { target: { value: 'bad name!' } });
    fireEvent.click(within(editor).getByRole('button', { name: /add name/i }));
    expect(within(editor).getByRole('alert')).toHaveTextContent(/letters, digits/i);
    expect(within(editor).queryByRole('checkbox', { name: 'bad name!' })).toBeNull();

    fireEvent.change(input, { target: { value: 'export.notes-v2' } });
    fireEvent.click(within(editor).getByRole('button', { name: /add name/i }));
    expect(within(editor).getByRole('checkbox', { name: 'export.notes-v2' })).toBeChecked();

    fireEvent.click(within(editor).getByRole('button', { name: /save grant/i }));
    await waitFor(() => expect(fake.callsOf('profiles.setGrants')).toHaveLength(1));
    const grants = fake.callsOf('profiles.setGrants')[0]!.args[1] as { tools: { names: string[] } }[];
    expect(grants[0]!.tools.names).toEqual(['export.notes-v2']);
  });

  it('all tools opens a risk dialog and sends acknowledgedAt only after confirming', async () => {
    renderPage();
    const editor = await openEditor();
    await within(editor).findByRole('checkbox', { name: 'search' }, WAIT);

    fireEvent.click(within(editor).getByRole('radio', { name: /all tools/i }));
    fireEvent.click(within(editor).getByRole('button', { name: /save grant/i }));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/future tools/i);
    expect(dialog).toHaveTextContent(/without another consent/i);
    expect(fake.callsOf('profiles.setGrants')).toHaveLength(0);

    const confirm = within(dialog).getByRole('button', { name: /grant all tools/i });
    expect(confirm).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /i understand/i }));

    // Cancel first: still nothing sent.
    fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));
    expect(fake.callsOf('profiles.setGrants')).toHaveLength(0);

    fireEvent.click(within(editor).getByRole('button', { name: /save grant/i }));
    const second = screen.getByRole('dialog');
    fireEvent.click(within(second).getByRole('checkbox', { name: /i understand/i }));
    fireEvent.click(within(second).getByRole('button', { name: /grant all tools/i }));

    await waitFor(() => expect(fake.callsOf('profiles.setGrants')).toHaveLength(1));
    const sent = fake.callsOf('profiles.setGrants')[0]!.args[1] as {
      tools: { kind: string; acknowledgedAt?: string };
    }[];
    expect(sent[0]!.tools.kind).toBe('all');
    expect(Number.isNaN(Date.parse(sent[0]!.tools.acknowledgedAt ?? ''))).toBe(false);
  });

  it('keeps the profile’s other current grants when one is removed, and drops a stale one the server would refuse', async () => {
    const existing: McpProfile = profile({
      grants: [
        {
          deploymentId: 'other-1',
          endpointId: 'x',
          targetId: 'ledgerzzzzzz',
          tools: { kind: 'tools', names: ['a'] },
          state: 'current',
        },
        {
          deploymentId: 'other-2',
          endpointId: 'y',
          targetId: 'ledgeryyyyyy',
          tools: { kind: 'tools', names: ['b'] },
          state: 'current',
        },
        {
          deploymentId: 'notes-aaa111',
          endpointId: 'main',
          targetId: 'ledgeraaaaaa',
          tools: { kind: 'tools', names: ['search'] },
          state: 'stale',
        },
      ],
    });
    fake.db.profiles = [existing];
    renderPage();
    const editor = await openEditor();
    expect(within(editor).getAllByText(/stale/i).length).toBeGreaterThan(0);

    fireEvent.click(within(editor).getByRole('button', { name: /remove grant for other-1 \/ x/i }));
    await waitFor(() => expect(fake.callsOf('profiles.setGrants')).toHaveLength(1));
    const after = fake.callsOf('profiles.setGrants')[0]!.args[1] as { deploymentId: string }[];
    expect(after.map((g) => g.deploymentId)).toEqual(['other-2']);
    expect(
      await within(editor).findByText(/1 stale grant whose target no longer exists was dropped/i, undefined, WAIT),
    ).toBeInTheDocument();
  });

  it('shows names an all-tools target gained since it was acknowledged', async () => {
    fake.db.profiles = [
      profile({
        grants: [
          {
            deploymentId: 'notes-aaa111',
            endpointId: 'main',
            targetId: 'ledgeraaaaaa',
            tools: { kind: 'all', acknowledgedAt: '2026-12-18T10:00:00.000Z' },
            state: 'current',
          },
        ],
      }),
    ];
    fake.db.observations.reviews = [
      { profile: 'ops', targetId: 'ledgeraaaaaa', acknowledgedAt: '2026-12-18T10:00:00.000Z', added: ['purge_all'] },
    ];
    renderPage();
    const editor = await openEditor();
    expect(within(editor).getByTestId('all-tools-review')).toHaveTextContent('purge_all');
  });

  it('a 403 on creating a profile is reported as needing an administrator and adds nothing', async () => {
    fake.failures.set('profiles.create', httpError(403, 'Forbidden'));
    renderPage();
    fireEvent.change(await screen.findByLabelText(/profile id/i, undefined, WAIT), { target: { value: 'new' } });
    fireEvent.change(screen.getByLabelText(/profile name/i), { target: { value: 'New profile' } });
    fireEvent.click(screen.getByRole('button', { name: /create profile/i }));

    expect(await screen.findByText(/needs an administrator/i, undefined, WAIT)).toBeInTheDocument();
    expect(fake.db.profiles.map((p) => p.id)).toEqual(['ops']);
    expect(screen.queryByText('New profile')).toBeNull();
  });
});

describe('Settings → MCP: tokens', () => {
  async function createToken() {
    fireEvent.change(await screen.findByLabelText(/token name/i, undefined, WAIT), { target: { value: 'laptop' } });
    await within(screen.getByLabelText(/token profile/i)).findByRole('option', { name: 'ops' }, WAIT);
    fireEvent.change(screen.getByLabelText(/token profile/i), { target: { value: 'ops' } });
    fireEvent.click(screen.getByRole('button', { name: /create token/i }));
    return screen.findByRole('dialog', undefined, WAIT);
  }

  it('shows the value once with a copy control, and it is gone after closing', async () => {
    renderPage();
    const dialog = await createToken();
    expect(within(dialog).getByTestId('mcp-token-value')).toHaveTextContent(TOKEN_VALUE);
    expect(dialog).toHaveTextContent(/cannot be shown again/i);

    fireEvent.click(within(dialog).getByRole('button', { name: /copy/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(TOKEN_VALUE));
    expect(await within(dialog).findByText(/copied/i, undefined, WAIT)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /done/i }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.textContent).not.toContain(TOKEN_VALUE);

    // The list shows the metadata only, and still not the value.
    expect(await screen.findByText('laptop', undefined, WAIT)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(TOKEN_VALUE);
    expect(fake.callsOf('tokens.create')).toHaveLength(1);
  });

  it('writes the value to no storage, and a fresh render has no way to show it again', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const { unmount } = renderPage();
    const dialog = await createToken();
    expect(within(dialog).getByTestId('mcp-token-value')).toBeInTheDocument();

    // Navigating away without closing is the same as closing.
    unmount();
    expect(document.body.textContent).not.toContain(TOKEN_VALUE);

    renderPage();
    await screen.findByText('laptop', undefined, WAIT);
    expect(document.body.textContent).not.toContain(TOKEN_VALUE);
    expect(screen.queryByTestId('mcp-token-value')).toBeNull();

    for (const call of setItem.mock.calls) expect(String(call[1])).not.toContain('hola_mcp_');
    expect(JSON.stringify({ ...localStorage })).not.toContain('hola_mcp_');
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('hola_mcp_');
    expect(fake.callsOf('tokens.create')).toHaveLength(1);
    setItem.mockRestore();
  });

  it('labels last-used with its two-minute lag', async () => {
    fake.db.tokens = [tokenMeta({ lastUsedAt: '2026-12-19T08:58:00.000Z' })];
    renderPage();
    const row = (await screen.findByText('laptop', undefined, WAIT)).closest('tr')!;
    expect(screen.getByRole('columnheader', { name: /last used/i })).toHaveTextContent(/about every two minutes/i);
    expect(within(row).getByTestId('last-used')).not.toHaveTextContent(/never/i);
  });

  it('rotates after confirmation and shows the new value once', async () => {
    fake.db.tokens = [tokenMeta()];
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /rotate token laptop/i }, WAIT));
    expect(fake.callsOf('tokens.rotate')).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^rotate$/i }));

    const reveal = await screen.findByTestId('mcp-token-value', undefined, WAIT);
    expect(reveal).toHaveTextContent(TOKEN_VALUE);
    expect(fake.callsOf('tokens.rotate')[0]!.args).toEqual(['abcdefghijkl']);
    fireEvent.click(screen.getByRole('button', { name: /done/i }));
    expect(document.body.textContent).not.toContain(TOKEN_VALUE);
  });

  it('revokes after confirmation', async () => {
    fake.db.tokens = [tokenMeta()];
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /revoke token laptop/i }, WAIT));
    expect(fake.callsOf('tokens.revoke')).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^revoke$/i }));
    await waitFor(() => expect(fake.callsOf('tokens.revoke')).toHaveLength(1));
    expect(fake.callsOf('tokens.revoke')[0]!.args).toEqual(['abcdefghijkl']);
  });

  it('a 403 on revoke is shown as needing an administrator and the token stays active', async () => {
    fake.db.tokens = [tokenMeta()];
    fake.failures.set('tokens.revoke', httpError(403, 'Forbidden'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /revoke token laptop/i }, WAIT));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^revoke$/i }));
    expect(
      await within(screen.getByRole('dialog')).findByText(/needs an administrator/i, undefined, WAIT),
    ).toBeInTheDocument();
    expect(fake.db.tokens[0]!.state).toBe('active');
  });
});

describe('Settings → MCP: tool listing', () => {
  const credential = 'hola_mcp_abcdefghijkl_' + 'B'.repeat(43);

  it('takes the credential in a password field and clears it after the request', async () => {
    renderPage();
    const field = (await screen.findByLabelText(/credential to list with/i, undefined, WAIT)) as HTMLInputElement;
    expect(field.type).toBe('password');
    fireEvent.change(field, { target: { value: credential } });
    fireEvent.click(screen.getByRole('button', { name: /list tools/i }));

    await waitFor(() => expect(fake.callsOf('tools.list')).toHaveLength(1));
    expect(fake.callsOf('tools.list')[0]!.args).toEqual([credential]);
    await waitFor(() => expect(field.value).toBe(''));
  });

  it('clears the credential after a failure too, and shows the refusal', async () => {
    fake.failures.set(
      'tools.list',
      httpError(422, 'The gateway refused that credential.', {
        action: 'Use a current token of a profile that holds the targets.',
      }),
    );
    renderPage();
    const field = (await screen.findByLabelText(/credential to list with/i, undefined, WAIT)) as HTMLInputElement;
    fireEvent.change(field, { target: { value: credential } });
    fireEvent.click(screen.getByRole('button', { name: /list tools/i }));

    expect(await screen.findByText(/refused that credential/i, undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText(/current token of a profile/i)).toBeInTheDocument();
    expect(field.value).toBe('');
    expect(document.body.textContent).not.toContain(credential);
  });

  it('shows what the listing saw, long names flagged and uncovered targets named', async () => {
    fake.db.listing = {
      ...fake.db.listing,
      targets: [
        {
          targetId: 'ledgeraaaaaa',
          deploymentId: 'notes-aaa111',
          endpointId: 'main',
          tools: [
            { name: 'search', publicName: 'ledgeraaaaaa_search', long: false },
            { name: 'x'.repeat(60), publicName: 'ledgeraaaaaa_' + 'x'.repeat(60), long: true },
          ],
        },
      ],
      notCovered: ['ledgerbbbbbb'],
    };
    renderPage();
    const field = await screen.findByLabelText(/credential to list with/i, undefined, WAIT);
    fireEvent.change(field, { target: { value: credential } });
    fireEvent.click(screen.getByRole('button', { name: /list tools/i }));

    const result = await screen.findByTestId('listing-result', undefined, WAIT);
    expect(result).toHaveTextContent('search');
    expect(result).toHaveTextContent(/over 64 characters/i);
    expect(result).toHaveTextContent('ledgerbbbbbb');
  });
});

describe('Settings → MCP: bindings', () => {
  it('are shown to a principal with manage:users', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: /oauth bindings/i }, WAIT)).toBeInTheDocument();
    expect(fake.callsOf('bindings.list').length).toBeGreaterThan(0);
  });

  it('are hidden, and never requested, without manage:users', async () => {
    fake.db.principal = GRANT_MANAGER;
    renderPage();
    await screen.findByRole('heading', { name: /profiles/i }, WAIT);
    expect(screen.queryByRole('heading', { name: /oauth bindings/i })).toBeNull();
    expect(fake.callsOf('bindings.list')).toHaveLength(0);
    // Everything a grant manager owns is there.
    expect(screen.getByRole('heading', { name: /tokens/i })).toBeInTheDocument();
  });

  it('binds one user at a time, by id', async () => {
    fake.db.status = status({
      auth: { holaTokens: true, oauth: { state: 'ready', issuer: 'https://sso.example', clientId: 'hola-mcp' } },
    });
    renderPage();
    fireEvent.change(await screen.findByLabelText(/user id/i, undefined, WAIT), {
      target: { value: '0b1a1c4e-1111-4222-8333-444455556666' },
    });
    await within(screen.getByLabelText(/binding profile/i)).findByRole('option', { name: 'ops' }, WAIT);
    fireEvent.change(screen.getByLabelText(/binding profile/i), { target: { value: 'ops' } });
    fireEvent.click(screen.getByRole('button', { name: /bind user/i }));
    await waitFor(() => expect(fake.callsOf('bindings.bind')).toHaveLength(1));
    expect(fake.callsOf('bindings.bind')[0]!.args).toEqual(['0b1a1c4e-1111-4222-8333-444455556666', 'ops']);
  });

  it('refuses a user id that is not a UUID before sending anything', async () => {
    fake.db.status = status({ auth: { holaTokens: true, oauth: { state: 'ready' } } });
    renderPage();
    fireEvent.change(await screen.findByLabelText(/user id/i, undefined, WAIT), { target: { value: 'alice' } });
    await within(screen.getByLabelText(/binding profile/i)).findByRole('option', { name: 'ops' }, WAIT);
    fireEvent.change(screen.getByLabelText(/binding profile/i), { target: { value: 'ops' } });
    fireEvent.click(screen.getByRole('button', { name: /bind user/i }));
    expect(await screen.findByText(/must be a uuid/i, undefined, WAIT)).toBeInTheDocument();
    expect(fake.callsOf('bindings.bind')).toHaveLength(0);
  });
});

describe('Settings → MCP: audit', () => {
  it('has a control tab and a decisions tab', async () => {
    fake.db.control = {
      source: 'control',
      truncated: false,
      events: [
        {
          at: '2026-12-19T08:00:00.000Z',
          action: 'token.create',
          by: 'Administrator',
          target: 'abcdefghijkl',
          outcome: 'ok',
        },
      ],
    };
    fake.db.decisions = {
      source: 'decisions',
      truncated: false,
      adapter: 'read',
      dropped: 2,
      entries: [
        {
          time: '2026-12-19T08:01:00.000Z',
          correlationId: 'c1',
          status: 403,
          reason: 'tool-not-granted',
          profile: 'ops',
          latencyMs: 4,
        },
      ],
    };
    renderPage();
    const tabs = await screen.findByRole('tablist', { name: /audit/i }, WAIT);
    expect(await screen.findByText('Token created', undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText('abcdefghijkl')).toBeInTheDocument();

    fireEvent.click(within(tabs).getByRole('tab', { name: /decisions/i }));
    expect(await screen.findByText('tool-not-granted', undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText(/2 lines were not readable/i)).toBeInTheDocument();
    expect(fake.callsOf('audit').map((c) => (c.args[0] as { source: string }).source)).toEqual(
      expect.arrayContaining(['control', 'decisions']),
    );
  });

  it('says when the adapter log is not available rather than showing an empty list as clean', async () => {
    fake.db.decisions = { source: 'decisions', truncated: false, adapter: 'absent', dropped: 0, entries: [] };
    renderPage();
    const tabs = await screen.findByRole('tablist', { name: /audit/i }, WAIT);
    fireEvent.click(within(tabs).getByRole('tab', { name: /decisions/i }));
    expect(await screen.findByText(/adapter is not running/i, undefined, WAIT)).toBeInTheDocument();
  });
});

describe('Settings → MCP: client setup', () => {
  it('shows the harness-proven forms with the token placeholder, and names clients as NOT RUN', async () => {
    renderPage();
    const section = await screen.findByRole('region', { name: /client setup/i }, WAIT);
    await within(section).findByText(/<HOLA_MCP_TOKEN>/, undefined, WAIT);
    expect(within(section).getByText(/harness/i)).toBeInTheDocument();
    // #763: the harness row is shown from the structured `proofRow` field.
    expect(within(section).getByText(/harness/i)).toHaveTextContent('Proof: harness row J1');
    expect(within(section).getByText('Example Desktop')).toBeInTheDocument();
    expect(within(section).getByText('NOT RUN')).toBeInTheDocument();
    expect(section.textContent).not.toContain('hola_mcp_');
  });

  it('says to enable MCP first when the server refuses with MCP_DISABLED', async () => {
    fake.failures.set(
      'clientSetup',
      httpError(409, 'MCP is off.', { code: 'MCP_DISABLED', action: 'Enable MCP first' }),
    );
    renderPage();
    const section = await screen.findByRole('region', { name: /client setup/i }, WAIT);
    expect(await within(section).findByText(/enable mcp first/i, undefined, WAIT)).toBeInTheDocument();
  });
});

describe('Settings → MCP: a grant manager', () => {
  it('sees profiles, tokens, listing, audit and client setup but no provider controls', async () => {
    fake.db.principal = GRANT_MANAGER;
    renderPage();
    expect(await screen.findByRole('heading', { name: /profiles/i }, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: /reconcile/i })).toBeNull();
    expect(screen.getByRole('heading', { name: /audit/i })).toBeInTheDocument();
  });
});
