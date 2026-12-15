import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { GetDeploymentProfilesResponse, SetDeploymentProfilesRequest, SetDeploymentProfilesResponse } from '@hola/shared';

const DECLARED = [
  { key: 'ollama', label: 'Bundled Ollama', description: 'Run a local model server' },
  { key: 'gpu', label: 'GPU acceleration' },
];

const profiles = {
  get: vi.fn(async (_id: string): Promise<GetDeploymentProfilesResponse> => ({ declared: DECLARED, selected: ['gpu'] })),
  set: vi.fn(async (_id: string, body: SetDeploymentProfilesRequest): Promise<SetDeploymentProfilesResponse> => ({
    ok: true as const, changed: true, selected: body.profiles, enabled: [], disabled: [], jobId: 'job-1',
  })),
};

vi.mock('../../utils/api-hybrid', () => ({ api: { deployments: { profiles } } }));

const { ProfilesCard } = await import('../../components/ProfilesCard');
const { ProfileOptions } = await import('../../components/ProfileOptions');

function renderCard(running = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProfilesCard deploymentId="dep-1" running={running} />
    </QueryClientProvider>,
  );
}

const box = (label: string) => screen.getByRole('checkbox', { name: new RegExp(label) }) as HTMLInputElement;

describe('ProfilesCard (#702)', () => {
  beforeEach(() => {
    profiles.get.mockClear();
    profiles.set.mockClear();
    profiles.get.mockImplementation(async () => ({ declared: DECLARED, selected: ['gpu'] }));
  });

  it('lists every declared profile with its description, ticking the selected ones', async () => {
    renderCard();
    await waitFor(() => expect(screen.getByText('Optional services')).toBeInTheDocument());
    expect(profiles.get).toHaveBeenCalledWith('dep-1');
    expect(screen.getByText('Run a local model server')).toBeInTheDocument();
    expect(box('Bundled Ollama').checked).toBe(false);
    expect(box('GPU acceleration').checked).toBe(true);
    // Nothing to apply until the selection changes.
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
  });

  it('renders nothing for an app with no optional profiles', async () => {
    profiles.get.mockImplementation(async () => ({ declared: [], selected: [] }));
    const { container } = renderCard();
    await waitFor(() => expect(profiles.get).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('enabling one applies the complete set at once, with no confirmation', async () => {
    renderCard();
    await waitFor(() => expect(box('Bundled Ollama')).toBeInTheDocument());
    fireEvent.click(box('Bundled Ollama'));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(profiles.set).toHaveBeenCalledTimes(1));
    expect(profiles.set.mock.calls[0]).toEqual(['dep-1', { profiles: ['ollama', 'gpu'] }]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Applying the change: the affected services are restarting.')).toBeInTheDocument());
  });

  it('turning one off on a running app asks first, naming it, and applies only on confirm', async () => {
    renderCard(true);
    await waitFor(() => expect(box('GPU acceleration')).toBeInTheDocument());
    fireEvent.click(box('GPU acceleration'));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('GPU acceleration will be stopped and removed. Their data is kept');
    expect(profiles.set).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Turn off and apply' }));
    await waitFor(() => expect(profiles.set).toHaveBeenCalledTimes(1));
    expect(profiles.set.mock.calls[0]).toEqual(['dep-1', { profiles: [] }]);
  });

  it('turning one off on a stopped app needs no confirmation and shows the server warning', async () => {
    profiles.set.mockImplementationOnce(async () => ({
      ok: true as const, changed: true, selected: [], enabled: [], disabled: ['gpu'],
      warnings: ['The app is stopped; the new profiles take effect the next time it starts.'],
    }));
    renderCard(false);
    await waitFor(() => expect(box('GPU acceleration')).toBeInTheDocument());
    fireEvent.click(box('GPU acceleration'));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(profiles.set).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('The app is stopped; the new profiles take effect the next time it starts.')).toBeInTheDocument());
  });

  it('a refusal from the server is shown', async () => {
    profiles.set.mockImplementationOnce(async () => { throw new Error('Another operation is already running for this deployment'); });
    renderCard();
    await waitFor(() => expect(box('Bundled Ollama')).toBeInTheDocument());
    fireEvent.click(box('Bundled Ollama'));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Another operation is already running'));
  });

  it('Reset restores the server selection', async () => {
    renderCard();
    await waitFor(() => expect(box('Bundled Ollama')).toBeInTheDocument());
    fireEvent.click(box('Bundled Ollama'));
    expect(box('Bundled Ollama').checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(box('Bundled Ollama').checked).toBe(false);
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
  });
});

describe('ProfileOptions', () => {
  it('reports each toggle with its key', () => {
    const onToggle = vi.fn();
    render(<ProfileOptions profiles={DECLARED} selected={new Set(['gpu'])} onToggle={onToggle} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Bundled Ollama/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /GPU acceleration/ }));
    expect(onToggle.mock.calls).toEqual([['ollama', true], ['gpu', false]]);
  });
});
