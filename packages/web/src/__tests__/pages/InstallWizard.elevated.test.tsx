import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { CreateDeploymentFromDraftRequest, CreateDraftResponse, Draft } from '@hola/shared';
import { globalCache } from '../../utils/cache';
import { clickNext as wizardNext } from '../helpers/wizard';

// Spec 012 (#522): elevated container permissions are consented per service.
// The wizard shows one row per `<type>:<service>` the manifest declares, blocks
// Next until each is acknowledged, and sends exactly those ids as
// `elevatedConsents` — the server refuses the install without them and checks
// them again before any container starts.
const draftId = 'draft-elevated-test';

function makeDraft(overrides: Partial<Draft> = {}): Draft {
  return { draftId, appId: 'gitea', version: '1.0.0', systemOverrides: {}, appEnv: [], ports: [], files: [], ...overrides };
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
    app: { id: 'gitea', name: 'Gitea', icon: '📦' },
    systemEnv: [],
    appEnv: [],
    defaults: { ports: [], volumes: [] },
    security: {
      elevated: [
        { type: 'privileged', reason: 'Runs CI jobs in Docker-in-Docker.', services: ['gitea-runner'] },
        { type: 'allow-privilege-escalation', reason: 'The web container needs sudo.' },
      ],
    },
    ingressService: 'gitea',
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
    <MemoryRouter initialEntries={['/install/gitea']}>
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

describe('InstallWizard elevated permissions (spec 012)', () => {
  it('asks once per declared service, blocks Next until each is acknowledged, and sends the ids', async () => {
    await renderWizard();
    await waitFor(() => expect(draftsApi.create).toHaveBeenCalled());

    const privileged = (await screen.findByText(/Runs CI jobs in Docker-in-Docker/i)).closest('label')!;
    const escalation = (await screen.findByText(/The web container needs sudo/i)).closest('label')!;
    // Each row names the service it applies to and the host impact.
    expect(privileged.textContent).toContain('gitea-runner');
    expect(privileged.textContent).toMatch(/take over the host/i);
    expect(escalation.textContent).toContain('gitea');

    expect(screen.getByRole('button', { name: /next/i })).toBeDisabled();
    fireEvent.click(privileged.querySelector('input[type="checkbox"]')!);
    expect(screen.getByRole('button', { name: /next/i })).toBeDisabled();
    fireEvent.click(escalation.querySelector('input[type="checkbox"]')!);
    expect(screen.getByRole('button', { name: /next/i })).not.toBeDisabled();

    await clickNext('Compose Override');
    await clickNext('Additional Files');
    await clickNext('Advanced Options');
    await clickNext('Validate & Preflight');
    await clickNext('Summary & Confirm');
    fireEvent.click(screen.getByRole('button', { name: /^install$/i }));

    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]![0].elevatedConsents).toEqual(['privileged:gitea-runner', 'allow-privilege-escalation:gitea']);
  });
});
