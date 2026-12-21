import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  AddDeploymentGrantsRequest,
  DeploymentContracts,
  DeploymentGrantChangeResponse,
  GrantHistoryEntry,
} from '@hola/shared';

const add = vi.fn(async (_id: string, _body: AddDeploymentGrantsRequest): Promise<DeploymentGrantChangeResponse> => ({
  deploymentId: 'dep-1',
  jobId: 'job-7',
}));
const revoke = vi.fn(async (_id: string, _grantId: string): Promise<DeploymentGrantChangeResponse> => ({
  deploymentId: 'dep-1',
}));
// Failures go through a plain function: a `vi.fn` that throws fails the test
// under this vitest setup even when the component handles the rejection.
let failWith: Error | null = null;

vi.mock('../../utils/api-hybrid', () => ({
  api: {
    deployments: {
      grants: {
        add: async (id: string, body: AddDeploymentGrantsRequest) => {
          if (failWith) throw failWith;
          return add(id, body);
        },
        revoke: async (id: string, grantId: string) => {
          if (failWith) throw failWith;
          return revoke(id, grantId);
        },
      },
    },
  },
}));

const { GrantsPanel } = await import('../../components/GrantsPanel');

afterEach(cleanup);
beforeEach(() => {
  add.mockClear();
  revoke.mockClear();
  failWith = null;
});

function renderPanel(contracts?: DeploymentContracts, grantHistory?: GrantHistoryEntry[], deploymentStatus?: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <GrantsPanel
        deploymentId="dep-1"
        contracts={contracts}
        grantHistory={grantHistory}
        deploymentStatus={deploymentStatus}
      />
    </QueryClientProvider>,
  );
}

const section = (name: string) => screen.getByRole('region', { name });

describe('GrantsPanel (#662)', () => {
  it('lists held, legacy and declared-not-granted grants in their own sections', () => {
    renderPanel({
      granted: ['container-logs@1'],
      elevated: [
        {
          id: 'privileged:dind',
          type: 'privileged',
          service: 'dind',
          reason: 'Runs a Docker daemon',
          consentedAt: '2026-12-01T00:00:00.000Z',
          consentedBy: 'admin',
        },
      ],
      legacyGranted: ['apps-data'],
      legacyElevated: [{ type: 'allow-privilege-escalation', service: 'web' }],
      declaredNotGranted: ['backup@1', 'privileged:runner'],
    });

    const held = section('Held by consent');
    expect(within(held).getByText('Read the logs of every container on this host')).toBeInTheDocument();
    expect(within(held).getByText('Run privileged (full host access) — dind')).toBeInTheDocument();
    expect(within(held).getByText(/Runs a Docker daemon · consented .* by admin/)).toBeInTheDocument();
    expect(within(held).getAllByRole('button', { name: /^Revoke / })).toHaveLength(2);

    const legacy = section('Legacy — never consented');
    expect(within(legacy).getByText('legacy:apps-data')).toBeInTheDocument();
    expect(within(legacy).getByText('legacy:allow-privilege-escalation:web')).toBeInTheDocument();
    expect(within(legacy).getAllByRole('button', { name: /^Revoke / })).toHaveLength(2);

    const declared = section('Declared, not granted');
    expect(within(declared).getByText('backup@1')).toBeInTheDocument();
    expect(within(declared).getByText('privileged:runner')).toBeInTheDocument();
    expect(within(declared).getAllByRole('button', { name: /^Grant / })).toHaveLength(2);
    expect(within(declared).queryByRole('button', { name: /^Revoke / })).toBeNull();
  });

  it('says so when nothing is held, and omits the empty legacy and declared sections', () => {
    renderPanel(undefined, undefined);
    expect(within(section('Held by consent')).getByText('This app holds no grants.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Legacy — never consented' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Declared, not granted' })).toBeNull();
    expect(within(section('Consent history')).getByText('No consent changes recorded.')).toBeInTheDocument();
  });

  it('renders the consent history newest first, with principal, release and note', () => {
    renderPanel({}, [
      {
        at: '2026-12-01T00:00:00.000Z',
        action: 'consented',
        grant: 'backup@1',
        principal: 'admin',
        releaseId: 'rel-1',
      },
      {
        at: '2026-12-02T00:00:00.000Z',
        action: 'legacy-migrated',
        grant: 'legacy:apps-data',
        note: 'migrated from consumes: apps-data',
      },
      {
        at: '2026-12-03T00:00:00.000Z',
        action: 'reverted',
        grant: '*',
        releaseId: 'rel-2',
        note: 'the upgrade to rel-2 never started; grants held before it were restored',
      },
    ]);

    const items = within(section('Consent history')).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Reverted');
    expect(items[0]).toHaveTextContent('Every grant change of that upgrade');
    expect(items[0]).toHaveTextContent('the upgrade to rel-2 never started; grants held before it were restored');
    expect(items[0]).toHaveTextContent('rel-2');
    expect(items[1]).toHaveTextContent('Recorded from before consent');
    expect(items[1]).toHaveTextContent('migrated from consumes: apps-data');
    expect(items[2]).toHaveTextContent('Granted');
    expect(items[2]).toHaveTextContent('backup@1');
    expect(items[2]).toHaveTextContent('by admin');
  });

  it('revokes a held grant by its id after confirmation, and says when it applies', async () => {
    revoke.mockResolvedValueOnce({ deploymentId: 'dep-1', outcome: 'next-start' });
    renderPanel({ granted: ['container-logs@1'] }, undefined, 'stopped');

    fireEvent.click(screen.getByRole('button', { name: 'Revoke Read the logs of every container on this host' }));
    const dialog = screen.getByRole('dialog');
    expect(revoke).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(revoke).toHaveBeenCalledWith('dep-1', 'container-logs@1'));
    expect(await screen.findByRole('status')).toHaveTextContent('It applies the next time the app starts.');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('revokes a legacy grant by its legacy id', async () => {
    renderPanel({ legacyGranted: ['apps-data'], legacyElevated: [{ type: 'privileged', service: 'dind' }] });

    const legacy = section('Legacy — never consented');
    fireEvent.click(within(legacy).getAllByRole('button', { name: /^Revoke / })[1]);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('dep-1', 'legacy:privileged:dind'));
  });

  it('grants a declared provider role as `grants` and a declared elevated permission as `elevatedConsents`', async () => {
    renderPanel({ declaredNotGranted: ['backup@1', 'privileged:runner'] });

    fireEvent.click(screen.getByRole('button', { name: /^Grant .*runner$/ }));
    const dialog = screen.getByRole('dialog');
    // The host impact is shown before an elevated permission is granted.
    expect(within(dialog).getByText(/can take over the host/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Grant' }));
    await waitFor(() => expect(add).toHaveBeenCalledWith('dep-1', { elevatedConsents: ['privileged:runner'] }));
    expect(await screen.findByRole('status')).toHaveTextContent('A restart was queued to apply it (job job-7).');

    const backupRow = within(section('Declared, not granted')).getByText('backup@1').closest('li')!;
    fireEvent.click(within(backupRow).getByRole('button', { name: /^Grant / }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Grant' }));
    await waitFor(() => expect(add).toHaveBeenLastCalledWith('dep-1', { grants: ['backup@1'] }));
  });

  // #780: the notice follows the server's outcome; a missing jobId is not "the app is not running".
  const LOGS = 'Read the logs of every container on this host';
  const revokeWith = async (res: Omit<DeploymentGrantChangeResponse, 'deploymentId'>, deploymentStatus?: string) => {
    revoke.mockResolvedValueOnce({ deploymentId: 'dep-1', ...res });
    renderPanel({ granted: ['container-logs@1'] }, undefined, deploymentStatus);
    fireEvent.click(screen.getByRole('button', { name: `Revoke ${LOGS}` }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    return (await screen.findByRole('status')).textContent;
  };

  it.each([
    [{ outcome: 'restart-queued', jobId: 'job-9' }, `Revoked ${LOGS}. A restart was queued to apply it (job job-9).`],
    [{ outcome: 'applied' }, `Revoked ${LOGS}. It took effect without a restart.`],
    [{ outcome: 'next-start' }, `Revoked ${LOGS}. It applies the next time the app starts.`],
    [{ outcome: 'unchanged' }, `Nothing changed: ${LOGS} was not held.`],
  ] as const)('a running app: outcome %j says %s', async (res, text) => {
    expect(await revokeWith(res, 'running')).toBe(text);
  });

  it('a grant already held says nothing changed, not that a restart applies it', async () => {
    add.mockResolvedValueOnce({ deploymentId: 'dep-1', outcome: 'unchanged' });
    renderPanel({ declaredNotGranted: ['backup@1'] }, undefined, 'running');
    fireEvent.click(screen.getByRole('button', { name: /^Grant / }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Grant' }));
    expect((await screen.findByRole('status')).textContent).toBe(
      'Nothing changed: Read the data of every installed app was already granted.',
    );
  });

  it('a server without an outcome: the deployment status decides, not the missing job', async () => {
    expect(await revokeWith({}, 'running')).toBe(`Revoked ${LOGS}. No restart was needed.`);
    cleanup();
    expect(await revokeWith({}, 'stopped')).toBe(`Revoked ${LOGS}. It applies the next time the app starts.`);
    cleanup();
    expect(await revokeWith({})).toBe(`Revoked ${LOGS}.`);
  });

  it('keeps the dialog open with the server refusal when the change fails', async () => {
    failWith = new Error('Forbidden: manage:grants is required');
    renderPanel({ granted: ['container-logs@1'] });

    fireEvent.click(screen.getByRole('button', { name: /^Revoke / }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));

    expect(
      await within(screen.getByRole('dialog')).findByText('Forbidden: manage:grants is required'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('cancel changes nothing', () => {
    renderPanel({ granted: ['container-logs@1'] });
    fireEvent.click(screen.getByRole('button', { name: /^Revoke / }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(revoke).not.toHaveBeenCalled();
  });
});
