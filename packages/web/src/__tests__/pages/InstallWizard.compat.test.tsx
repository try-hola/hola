import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { CreateDeploymentFromDraftRequest, CreateDraftResponse, Draft, EnhancedPreflightResponse } from '@hola/shared';
import { globalCache } from '../../utils/cache';
import { clickNext as wizardNext } from '../helpers/wizard';

// Spec 015 in the install wizard:
//  - a `${HOLA_APP_HOST}` value is previewed with the host the entered name
//    resolves to, and is never rewritten (hola#624);
//  - preflight is told the intended install (hola#453);
//  - a platform-floor refusal (hola#417) is explained and blocks Install.
const draftId = 'draft-compat-test';
const TOKEN_ENV = [{ key: 'DOMAIN', value: 'https://${HOLA_APP_HOST}', isSecret: false, label: 'Public URL', type: 'url' as const }];

function makeDraft(overrides: Partial<Draft> = {}): Draft {
  return { draftId, appId: 'testapp', version: '1.0.0', systemOverrides: {}, appEnv: TOKEN_ENV, ports: [], files: [], ...overrides };
}

const create = vi.fn(async (_req: CreateDeploymentFromDraftRequest) => ({ deploymentId: 'dep1', releaseId: 'r1', jobId: 'j1' }));
const preflight = vi.fn(async (_id: string, _body?: unknown): Promise<EnhancedPreflightResponse> => ({ ok: true, checks: [] }));

const draftsApi = {
  create: vi.fn(async (): Promise<CreateDraftResponse> => ({
    draftId,
    app: { id: 'testapp', name: 'Test App', icon: '📦' },
    systemEnv: [],
    appEnv: TOKEN_ENV,
    defaults: { ports: [], volumes: [] },
  })),
  byId: vi.fn(async () => makeDraft()),
  update: vi.fn(async (_id: string, updates: Partial<Draft>) => ({ ok: true as const, draft: makeDraft(updates) })),
  remove: vi.fn(async () => ({ ok: true as const })),
  validate: vi.fn(async () => ({ ok: true, errors: [], warnings: [] })),
  preflight: (id: string, body?: unknown) => preflight(id, body),
  finalize: vi.fn(async () => ({ spec: {}, checksum: 'x' })),
};

vi.mock('../../utils/api-hybrid', () => ({
  api: {
    drafts: draftsApi,
    deployments: {
      create: (data: CreateDeploymentFromDraftRequest) => create(data),
      subdomainAvailable: vi.fn(async (subdomain: string) => ({ subdomain, host: `${subdomain}.local.hola`, available: true })),
    },
    restoreCandidates: vi.fn(async (appId: string) => ({ appId, lineages: [], defaultCandidateId: null, requiresExplicitChoice: false })),
  },
}));

const { InstallWizard } = await import('../../pages/InstallWizard');

async function renderWizard() {
  render(
    <MemoryRouter initialEntries={['/install/testapp']}>
      <Routes>
        <Route path="/install/:appId" element={<InstallWizard />} />
        <Route path="/deployments" element={<div>Deployments</div>} />
      </Routes>
    </MemoryRouter>
  );
  await waitFor(() => expect(screen.getByRole('button', { name: /next/i })).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: /next/i }));
  await waitFor(() => expect(draftsApi.create).toHaveBeenCalled());
}

async function clickNext(expectStep: string) {
  await wizardNext({ draftsApi, expectStep });
}

async function walkToSummary() {
  await clickNext('Compose Override');
  await clickNext('Additional Files');
  await clickNext('Advanced Options');
  await clickNext('Validate & Preflight');
  await clickNext('Summary & Confirm');
}

beforeEach(() => {
  globalCache.clear();
  create.mockClear();
  preflight.mockReset();
  preflight.mockImplementation(async () => ({ ok: true, checks: [] }));
  draftsApi.create.mockClear();
  draftsApi.update.mockClear();
  draftsApi.finalize.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('InstallWizard: spec 015', () => {
  it('previews ${HOLA_APP_HOST} with the host of the entered name, without rewriting the value', async () => {
    await renderWizard();
    const preview = await screen.findByTestId('param-DOMAIN-preview');
    await waitFor(() => expect(preview).toHaveTextContent('https://test-app.local.hola'));
    // The field still holds the token: only the preview resolves it.
    expect((document.getElementById('param-DOMAIN') as HTMLInputElement).value).toBe('https://${HOLA_APP_HOST}');
  });

  it('sends the intended install to preflight', async () => {
    await renderWizard();
    await walkToSummary();
    await waitFor(() => expect(preflight).toHaveBeenCalled());
    expect(preflight.mock.calls[0]![1]).toEqual({ name: 'Test App', allowMultiple: false });
  });

  it('Install re-runs preflight for a name typed on the summary step before creating (#649)', async () => {
    await renderWizard();
    await walkToSummary();
    await waitFor(() => expect(preflight).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByDisplayValue('Test App'), { target: { value: 'Photos' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /^install$/i })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: /^install$/i }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(preflight).toHaveBeenCalledTimes(2);
    expect(preflight.mock.calls[1]![1]).toEqual({ name: 'Photos', allowMultiple: false });
    // Judged before the deployment was created, for the name create receives.
    expect(preflight.mock.invocationCallOrder[1]!).toBeLessThan(create.mock.invocationCallOrder[0]!);
    expect(create.mock.calls[0]![0]).toEqual(expect.objectContaining({ name: 'Photos' }));
  });

  it('a hard preflight failure for the final name stops Install and says why (#649)', async () => {
    await renderWizard();
    await walkToSummary();
    await waitFor(() => expect(preflight).toHaveBeenCalledTimes(1));
    preflight.mockImplementation(async () => ({
      ok: false,
      checks: [{ name: 'routing', type: 'routing', status: 'fail', detail: "Host 'photos.local.hola' is already routed", remediation: 'Choose a different name' }],
    }));
    fireEvent.change(screen.getByDisplayValue('Test App'), { target: { value: 'Photos' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /^install$/i })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: /^install$/i }));
    const blocked = await screen.findByTestId('install-preflight-blocked');
    expect(blocked).toHaveTextContent("Host 'photos.local.hola' is already routed");
    expect(draftsApi.finalize).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('an unchanged name reuses the Validate step verdict', async () => {
    await renderWizard();
    await walkToSummary();
    await waitFor(() => expect(preflight).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: /^install$/i }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(preflight).toHaveBeenCalledTimes(1);
  });

  it('a single-instance refusal is left to create, whose answer carries the conflict panel', async () => {
    await renderWizard();
    await walkToSummary();
    preflight.mockImplementation(async () => ({
      ok: false,
      checks: [{ name: 'instance', type: 'instance', status: 'fail', code: 'ALREADY_INSTALLED', detail: 'testapp is already installed' }],
    }));
    fireEvent.change(screen.getByDisplayValue('Test App'), { target: { value: 'Photos' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /^install$/i })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: /^install$/i }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(screen.queryByTestId('install-preflight-blocked')).toBeNull();
  });

  it('a platform-compat failure is explained on the summary step and blocks Install', async () => {
    preflight.mockImplementation(async () => ({
      ok: false,
      checks: [{
        name: 'platform-compat',
        type: 'platform',
        status: 'fail',
        code: 'hola-version-too-old',
        detail: 'testapp 1.0.0 requires Hola 0.12.0 or newer; this host runs 0.11.0.',
        remediation: 'Upgrade Hola to 0.12.0 or newer, or install an earlier version of this app',
      }],
    }));
    await renderWizard();
    await walkToSummary();
    const notice = await screen.findByTestId('platform-compat-notice');
    expect(notice).toHaveTextContent('requires Hola 0.12.0 or newer; this host runs 0.11.0');
    expect(screen.getByRole('button', { name: /^install$/i })).toBeDisabled();
  });
});
