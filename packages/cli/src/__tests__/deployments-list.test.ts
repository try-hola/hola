import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { runDeploymentsList } from '../commands/deployments/deployments';
import type { HolaSdk } from '@hola/sdk';

type Row = { id: string; name: string; app: string; icon: string; status: string; ports: string[]; lastUpdated: string; channel?: string; signature?: unknown };

function makeSdk(items: Row[]) {
  return {
    deployments: {
      list: vi.fn(async () => ({ items, page: 1, limit: 100, total: items.length })),
    },
  };
}

describe('deployments list (#428)', () => {
  let logs: string[];
  beforeEach(() => {
    process.exitCode = 0;
    logs = [];
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => { logs.push(String(m)); });
  });
  afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

  it('renders a [<channel>] suffix for a non-stable row', async () => {
    const sdk = makeSdk([
      { id: 'gitea-rc', name: 'gitea-rc', app: 'gitea', icon: '🍵', status: 'running', ports: [], lastUpdated: 'now', channel: 'rc' },
    ]);
    await runDeploymentsList({}, { sdk: sdk as unknown as HolaSdk });
    expect(logs.join('\n')).toContain('gitea-rc [rc]');
  });

  it('renders no suffix for a stable row', async () => {
    const sdk = makeSdk([
      { id: 'gitea', name: 'gitea', app: 'gitea', icon: '🍵', status: 'running', ports: [], lastUpdated: 'now', channel: 'stable' },
    ]);
    await runDeploymentsList({}, { sdk: sdk as unknown as HolaSdk });
    const line = logs.find(l => l.includes('gitea'));
    expect(line).toBeDefined();
    expect(line).not.toContain('[stable]');
  });

  it('renders no suffix when channel is absent (pre-feature record, reads as stable)', async () => {
    const sdk = makeSdk([
      { id: 'gitea', name: 'gitea', app: 'gitea', icon: '🍵', status: 'running', ports: [], lastUpdated: 'now' },
    ]);
    await runDeploymentsList({}, { sdk: sdk as unknown as HolaSdk });
    const line = logs.find(l => l.includes('gitea'));
    expect(line).not.toContain('[');
  });

  // Spec 013: the TRUST column shows the active release's bundle signature verdict.
  describe('TRUST column (spec 013)', () => {
    const base = { app: 'gitea', icon: '🍵', status: 'running', ports: [], lastUpdated: 'now' };
    const sig = (status: string, trustChanged = false) => ({
      status, reason: 'r', policy: 'optional', trustSource: 'official', trustDescription: 'd', fromCache: false, checkedAt: 'now', trustChanged,
    });
    const lineFor = (id: string) => logs.find(l => l.startsWith(id + ' ')) ?? '';

    it('uses the fixed vocabulary; only `verified` says verified; `*` marks a trust change', async () => {
      const sdk = makeSdk([
        { ...base, id: 'a-verified', name: 'a', signature: sig('verified') },
        { ...base, id: 'b-unsigned', name: 'b', signature: sig('unsigned') },
        { ...base, id: 'c-unverif', name: 'c', signature: sig('unverifiable') },
        { ...base, id: 'd-changed', name: 'd', signature: sig('verified', true) },
        { ...base, id: 'e-legacy', name: 'e', signature: { status: 'not-recorded' } },
        { ...base, id: 'f-none', name: 'f' },
      ]);
      await runDeploymentsList({}, { sdk: sdk as unknown as HolaSdk });
      expect(lineFor('a-verified')).toMatch(/running\s+verified\b/);
      expect(lineFor('b-unsigned')).toMatch(/running\s+unsigned\b/);
      expect(lineFor('c-unverif')).toMatch(/running\s+unchecked\b/);
      expect(lineFor('c-unverif')).not.toContain('verified');
      expect(lineFor('d-changed')).toMatch(/running\s+verified\*/);
      expect(lineFor('e-legacy')).toMatch(/running\s+—/);
      expect(lineFor('f-none')).not.toContain('verified');
    });

    it('--json passes the signature through unchanged', async () => {
      const s = sig('unsigned', true);
      const sdk = makeSdk([{ ...base, id: 'g', name: 'g', signature: s }]);
      await runDeploymentsList({ json: true }, { sdk: sdk as unknown as HolaSdk });
      expect(JSON.parse(logs.join('\n')).items[0].signature).toEqual(s);
    });
  });
});
