import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { CreateDeploymentFromDraftRequest, CreateDraftResponse, Draft } from '@hola/shared';
import { globalCache } from '../../utils/cache';
import { clickNext as wizardNext } from '../helpers/wizard';

// ADR 0004: an app that declares a privileged capability contract role (a backup
// app performs `backup@1`, which needs read access to every OTHER app's data)
// must surface that for explicit consent, block Next until it's given, and send
// the consent to the server as `grants` — which is what actually authorizes the
// mount. Unlike the `security` block's advisory checkboxes, this consent is
// binding: without it the server refuses the install outright, so a wizard that
// forgot to ask would dead-end the operator on an error no UI could resolve.
const draftId = 'draft-grants-test';

function makeDraft(overrides: Partial<Draft> = {}): Draft {
  return { draftId, appId: 'backrest', version: '1.0.0', systemOverrides: {}, appEnv: [], ports: [], files: [], ...overrides };
}

// Declare the request parameter: without it `vi.fn` infers a zero-argument
// function and every `create.mock.calls[n][0]` assertion below indexes an
// empty tuple.
const create = vi.fn(
  async (_req: CreateDeploymentFromDraftRequest) => ({ deploymentId: 'dep1', releaseId: 'r1', jobId: 'j1' })
);

const draftsApi = {
  create: vi.fn(async (): Promise<CreateDraftResponse> => ({
    draftId,
    app: { id: 'backrest', name: 'Backrest', icon: '📦' },
    systemEnv: [],
    appEnv: [],
    defaults: { ports: [], volumes: [] },
    provides: ['backup@1'],
  })),
  byId: vi.fn(async () => makeDraft()),
  update: vi.fn(async (_id: string, updates: Partial<Draft>) => ({ ok: true as const, draft: makeDraft(updates) })),
  remove: vi.fn(async () => ({ ok: true as const })),
  validate: vi.fn(async () => ({ ok: true, errors: [], warnings: [] })),
  preflight: vi.fn(async () => ({ ok: true, checks: [] })),
  finalize: vi.fn(async () => ({ spec: {}, checksum: 'x' })),
};

// Restore-on-install (spec 007): the wizard's new first step reads this
// route before a draft exists. No candidates in this fixture set.
const restoreCandidates = vi.fn(async (appId: string) => ({
  appId, lineages: [], defaultCandidateId: null, requiresExplicitChoice: false,
}));

vi.mock('../../utils/api-hybrid', () => ({
  api: {
    drafts: draftsApi,
    deployments: {
      create: (data: CreateDeploymentFromDraftRequest) => create(data),
      subdomainAvailable: vi.fn(async (subdomain: string) => ({ subdomain, host: `${subdomain}.local.hola`, available: true })),
    },
    restoreCandidates: (appId: string) => restoreCandidates(appId),
  },
}));

// Imported after the mock so InstallWizard picks up the mocked api-hybrid.
const { InstallWizard } = await import('../../pages/InstallWizard');

/** Render, then advance past the new Restore Data step (spec 007) — no
 *  candidates in these fixtures, so Next is immediately enabled there. Every
 *  assertion below predates this step and starts from "the draft now exists". */
async function renderWizard() {
  const utils = render(
    <MemoryRouter initialEntries={['/install/backrest']}>
      <Routes>
        <Route path="/install/:appId" element={<InstallWizard />} />
        <Route path="/deployments" element={<div>Deployments</div>} />
      </Routes>
    </MemoryRouter>
  );
  await waitFor(() => expect(screen.getByRole('button', { name: /next/i })).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: /next/i }));
  return utils;
}

/** Advance one step and wait for `expectStep` to render before asserting the pre-advance draft
 *  save (shared helper, hola#543). */
async function clickNext(expectStep: string) {
  await wizardNext({ draftsApi, expectStep });
}

beforeEach(() => {
  globalCache.clear();
  create.mockClear();
  draftsApi.create.mockClear();
  draftsApi.update.mockClear();
  restoreCandidates.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('InstallWizard privileged contract grants (ADR 0004)', () => {
  it('blocks Next until the declared grant is consented to, then sends it to create', async () => {
    await renderWizard();
    await waitFor(() => expect(draftsApi.create).toHaveBeenCalled());

    // The grant is named in the operator's terms, not as a bare contract id.
    const row = await screen.findByText(/read the data of every installed app/i);
    const label = row.closest('label')!;
    const checkbox = label.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).not.toBeChecked();

    // Unconsented, the wizard won't advance — better a disabled button than a
    // 400 five steps later.
    expect(screen.getByRole('button', { name: /next/i })).toBeDisabled();

    fireEvent.click(checkbox);
    expect(screen.getByRole('button', { name: /next/i })).not.toBeDisabled();

    // Configuration (0) → Summary (5).
    await clickNext('Compose Override');
    await clickNext('Additional Files');
    await clickNext('Advanced Options');
    await clickNext('Validate & Preflight');
    await clickNext('Summary & Confirm');

    fireEvent.click(screen.getByRole('button', { name: /^install$/i }));

    await waitFor(() => expect(create).toHaveBeenCalled());
    const arg = create.mock.calls[0]![0];
    expect(arg.grants).toEqual(['backup@1']);
  });

  it('shows no consent step for an app that declares no privileged role', async () => {
    draftsApi.create.mockResolvedValueOnce({
      draftId,
      app: { id: 'uptime-kuma', name: 'Uptime Kuma', icon: '📦' },
      systemEnv: [],
      appEnv: [],
      defaults: { ports: [], volumes: [] },
    });

    await renderWizard();
    await waitFor(() => expect(draftsApi.create).toHaveBeenCalled());

    expect(screen.queryByText(/requests access to other apps/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /next/i })).not.toBeDisabled();
  });

  it('renders the container-logs consent row and blocks Next until acknowledged (spec 004)', async () => {
    draftsApi.create.mockResolvedValueOnce({
      draftId,
      app: { id: 'alloy', name: 'Alloy', icon: '📦' },
      systemEnv: [],
      appEnv: [],
      defaults: { ports: [], volumes: [] },
      provides: ['container-logs@1'],
    });

    await renderWizard();
    await waitFor(() => expect(draftsApi.create).toHaveBeenCalled());

    const row = await screen.findByText(/read the logs of every container on this host/i);
    const label = row.closest('label')!;
    const checkbox = label.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).not.toBeChecked();
    expect(screen.getByRole('button', { name: /next/i })).toBeDisabled();

    fireEvent.click(checkbox);
    expect(screen.getByRole('button', { name: /next/i })).not.toBeDisabled();
  });

  it('renders both grants when a manifest provides both backup@1 and container-logs@1', async () => {
    draftsApi.create.mockResolvedValueOnce({
      draftId,
      app: { id: 'multi', name: 'Multi', icon: '📦' },
      systemEnv: [],
      appEnv: [],
      defaults: { ports: [], volumes: [] },
      provides: ['backup@1', 'container-logs@1'],
    });

    await renderWizard();
    await waitFor(() => expect(draftsApi.create).toHaveBeenCalled());

    expect(await screen.findByText(/read the data of every installed app/i)).toBeInTheDocument();
    expect(await screen.findByText(/read the logs of every container on this host/i)).toBeInTheDocument();
  });

  it('surfaces a 409 PROVIDER_EXISTS create error with the server message', async () => {
    create.mockRejectedValueOnce(
      Object.assign(new Error("'alloy' provides container-logs@1, which 'Existing Collector' (deployment existing-1) already provides. A contract has one provider per host; uninstall it first."), {
        code: 'CONFLICT',
        details: { code: 'PROVIDER_EXISTS', contract: 'container-logs@1', existing: { id: 'existing-1', name: 'Existing Collector' } },
      }),
    );
    draftsApi.create.mockResolvedValueOnce({
      draftId,
      app: { id: 'alloy', name: 'Alloy', icon: '📦' },
      systemEnv: [],
      appEnv: [],
      defaults: { ports: [], volumes: [] },
      provides: ['container-logs@1'],
    });

    await renderWizard();
    await waitFor(() => expect(draftsApi.create).toHaveBeenCalled());

    const row = await screen.findByText(/read the logs of every container on this host/i);
    const label = row.closest('label')!;
    const checkbox = label.querySelector('input[type="checkbox"]') as HTMLInputElement;
    fireEvent.click(checkbox);

    await clickNext('Compose Override');
    await clickNext('Additional Files');
    await clickNext('Advanced Options');
    await clickNext('Validate & Preflight');
    await clickNext('Summary & Confirm');

    fireEvent.click(screen.getByRole('button', { name: /^install$/i }));

    await waitFor(() => expect(screen.getByText(/already provides/i)).toBeInTheDocument());
    expect(screen.getAllByText(/Existing Collector/).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: /Existing Collector/ })).toHaveAttribute('href', '/deployments/existing-1');
  });
});
