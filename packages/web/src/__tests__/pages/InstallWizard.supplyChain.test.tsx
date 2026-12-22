import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { BundleSupplyChainRecord, CreateDraftResponse, Draft } from '@hola/shared';
import { globalCache } from '../../utils/cache';
import { clickNext, STEPS_AFTER_CONFIGURATION, findStep } from '../helpers/wizard';

// Spec 023: the summary step shows the version's supply-chain evidence before
// the operator confirms, and a refused bundle shows the server's reason.
const draftId = 'draft-supply-chain';

const supplyChain: Omit<BundleSupplyChainRecord, 'trustFingerprint'> = {
  sbom: { kind: 'sbom', status: 'unsigned', reason: 'no attestation', predicateType: 'p' },
  scan: { kind: 'scan', status: 'verified', reason: 'ok', predicateType: 'p' },
  grandfathered: false,
  required: false,
  trustSource: 'official',
  images: [],
  policy: 'optional',
  fromCache: false,
  checkedAt: 't',
};

const okDraft = async (): Promise<CreateDraftResponse> => ({
  draftId,
  app: { id: 'gitea', name: 'Gitea', icon: '📦' },
  systemEnv: [],
  appEnv: [],
  defaults: { ports: [], volumes: [] },
});

const makeDraft = (): Draft => ({
  draftId,
  appId: 'gitea',
  version: '1.0.0',
  systemOverrides: {},
  appEnv: [],
  ports: [],
  files: [],
  bundleSupplyChain: supplyChain as BundleSupplyChainRecord,
});

const draftsApi = {
  create: vi.fn(okDraft),
  byId: vi.fn(async () => makeDraft()),
  update: vi.fn(async () => ({ ok: true as const, draft: makeDraft() })),
  remove: vi.fn(async () => ({ ok: true as const })),
  validate: vi.fn(async () => ({ ok: true, errors: [], warnings: [] })),
  preflight: vi.fn(async () => ({ ok: true, checks: [] })),
  finalize: vi.fn(async () => ({ spec: {}, checksum: 'x' })),
};

vi.mock('../../utils/api-hybrid', () => ({
  api: {
    drafts: draftsApi,
    deployments: {
      create: vi.fn(),
      subdomainAvailable: vi.fn(async (subdomain: string) => ({
        subdomain,
        host: `${subdomain}.local.hola`,
        available: true,
      })),
    },
    restoreCandidates: vi.fn(async (appId: string) => ({
      appId,
      lineages: [],
      defaultCandidateId: null,
      requiresExplicitChoice: false,
    })),
  },
}));

const { InstallWizard } = await import('../../pages/InstallWizard');

async function renderWizard() {
  render(
    <MemoryRouter initialEntries={['/install/gitea']}>
      <Routes>
        <Route path="/install/:appId" element={<InstallWizard />} />
      </Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: /next/i })).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: /next/i }));
}

beforeEach(() => {
  globalCache.clear();
  draftsApi.create.mockReset();
  draftsApi.create.mockImplementation(okDraft);
});
afterEach(() => cleanup());

describe('InstallWizard supply chain (spec 023)', () => {
  it('shows the verdicts on the summary step', async () => {
    await renderWizard();
    await waitFor(() => expect(draftsApi.create).toHaveBeenCalled());
    await findStep('Configuration');
    await waitFor(() => expect(screen.getByRole('button', { name: /next/i })).not.toBeDisabled());
    for (const step of STEPS_AFTER_CONFIGURATION) await clickNext({ draftsApi, expectStep: step });
    expect(screen.getByText('Images and supply chain')).toBeTruthy();
    expect(screen.getByText('SBOM not verified')).toBeTruthy();
    expect(screen.getByText('Scan verified')).toBeTruthy();
  });

  it('shows the server’s refusal when the bundle fails verification', async () => {
    const message = 'SUPPLY_CHAIN_VERIFICATION_FAILED: gitea is missing verified supply-chain attestations';
    draftsApi.create.mockImplementation(async () => {
      throw Object.assign(new Error(message), { code: 'SUPPLY_CHAIN_VERIFICATION_FAILED', statusCode: 502 });
    });
    await renderWizard();
    expect(await screen.findByText(message)).toBeTruthy();
  });
});
