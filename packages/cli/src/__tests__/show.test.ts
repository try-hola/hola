import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { HolaSdk } from '@hola/sdk';
import type { DeploymentSignature } from '@hola/shared';

import { runShow } from '../commands/deployments/show';
import { runDeploymentsList } from '../commands/deployments/deployments';
import { signatureCell, signatureLines } from '../lib/signature-text';

const base = {
  reason: 'signature verified',
  trustSource: 'official' as const,
  policy: 'optional' as const,
  fromCache: false,
  checkedAt: 't',
  trustChanged: false,
};

function sdkWith(signature?: DeploymentSignature) {
  const d = {
    id: 'gitea-1',
    name: 'gitea',
    app: 'gitea',
    icon: '',
    status: 'running',
    version: '1.0.0',
    ports: [],
    lastUpdated: 'now',
    signature,
  };
  return {
    deployments: {
      byId: vi.fn(async () => d),
      list: vi.fn(async () => ({ items: [d], page: 1, limit: 100, total: 1 })),
    },
  } as unknown as HolaSdk;
}

describe('hola show / deployments signature column (spec 013)', () => {
  let logs: string[];
  beforeEach(() => {
    process.exitCode = 0;
    logs = [];
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => {
      logs.push(String(m));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  it('show prints the verdict with its trust root and cache provenance', async () => {
    await runShow(
      'gitea-1',
      {},
      {
        sdk: sdkWith({
          ...base,
          status: 'verified',
          fromCache: true,
          trustDescription: 'identity X',
        } as DeploymentSignature),
      },
    );
    const out = logs.join('\n');
    expect(out).toContain('Signature:   Signature verified');
    expect(out).toContain('official catalog trust root (identity X)');
    expect(out).toContain('reused a persisted verification');
  });

  it('show never says verified for an unverifiable or unsigned bundle', async () => {
    for (const status of ['unverifiable', 'unsigned'] as const) {
      logs = [];
      await runShow(
        'gitea-1',
        {},
        { sdk: sdkWith({ ...base, status, reason: 'no trust root' } as DeploymentSignature) },
      );
      const first = logs.find((l) => l.startsWith('Signature:'))!;
      expect(first.toLowerCase()).not.toContain('verified');
    }
  });

  it('show flags a trust change and handles not-recorded and old servers', async () => {
    await runShow(
      'gitea-1',
      {},
      { sdk: sdkWith({ ...base, status: 'verified', trustChanged: true } as DeploymentSignature) },
    );
    expect(logs.join('\n')).toContain('trust configuration changed');
    logs = [];
    await runShow('gitea-1', {}, { sdk: sdkWith({ status: 'not-recorded' }) });
    expect(logs.join('\n')).toContain('Signature not recorded');
    logs = [];
    await runShow('gitea-1', {}, { sdk: sdkWith(undefined) });
    expect(logs.join('\n')).toContain('not reported by this server');
  });

  it('show --json passes the API response through', async () => {
    await runShow('gitea-1', { json: true }, { sdk: sdkWith({ status: 'not-recorded' }) });
    expect(JSON.parse(logs.join('\n')).signature).toEqual({ status: 'not-recorded' });
  });

  it('show says whether app network isolation is on, and says OFF in legacy mode (spec 012 FR-010)', async () => {
    const sdk = sdkWith({ status: 'not-recorded' });
    const d = await sdk.deployments.byId('gitea-1');
    Object.assign(d, { networkIsolation: { mode: 'enforce' } });
    await runShow('gitea-1', {}, { sdk });
    expect(logs.find((l) => l.startsWith('Isolation:'))).toContain('enforced');
    logs = [];
    // #848: an app still on the shared network does not claim its own.
    Object.assign(d, {
      networkIsolation: {
        mode: 'enforce',
        notInForce: {
          services: ['web'],
          since: 't',
          message: 'containers of web are still running on the shared hola network',
        },
      },
    });
    await runShow('gitea-1', {}, { sdk });
    const notInForce = logs.find((l) => l.startsWith('Isolation:'));
    expect(notInForce).toContain('NOT in force for this app: containers of web are still running');
    expect(notInForce).not.toContain('enforced');
    logs = [];
    Object.assign(d, { networkIsolation: { mode: 'legacy' } });
    await runShow('gitea-1', {}, { sdk });
    expect(logs.find((l) => l.startsWith('Isolation:'))).toContain('OFF');
    logs = [];
    Object.assign(d, { networkIsolation: undefined });
    await runShow('gitea-1', {}, { sdk });
    expect(logs.some((l) => l.startsWith('Isolation:'))).toBe(false);
  });

  it('the list shows a short verdict cell', async () => {
    await runDeploymentsList(
      {},
      { sdk: sdkWith({ ...base, status: 'unverifiable', trustChanged: true } as DeploymentSignature) },
    );
    expect(logs.join('\n')).toContain('unchecked*');
  });

  it('signatureCell vocabulary', () => {
    expect(signatureCell(undefined)).toBe('—');
    expect(signatureCell({ status: 'not-recorded' })).toBe('—');
    expect(signatureCell({ ...base, status: 'verified' } as DeploymentSignature)).toBe('verified');
    expect(signatureCell({ ...base, status: 'unsigned' } as DeploymentSignature)).toBe('unsigned');
  });

  it('signatureLines reports the effective policy and where it came from', () => {
    const policyLine = (sig: DeploymentSignature) =>
      signatureLines(sig).find((l) => l.trimStart().startsWith('policy:'));
    expect(
      policyLine({ ...base, status: 'verified', policy: 'required', policySource: 'default' } as DeploymentSignature),
    ).toBe('  policy:    required (server default: HOLA_SIGNATURE_POLICY unset)');
    expect(
      policyLine({ ...base, status: 'unsigned', policy: 'optional', policySource: 'operator' } as DeploymentSignature),
    ).toBe('  policy:    optional (set by HOLA_SIGNATURE_POLICY)');
    expect(policyLine({ ...base, status: 'unsigned' } as DeploymentSignature)).toBe('  policy:    optional');
  });
});

describe('hola show of a stopped deployment (hola#789)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('says how to start it; a running one gets no such hint', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => {
      logs.push(String(m));
    });
    const sdk = (status: string) =>
      ({
        deployments: { byId: vi.fn(async () => ({ id: 'omni-1', name: 'omni', app: 'omnigraph', status })) },
      }) as unknown as HolaSdk;
    await runShow('omni-1', {}, { sdk: sdk('stopped') });
    expect(logs).toContain(`${'Hint:'.padEnd(13)}start it with 'hola start omni-1'`);
    logs.length = 0;
    await runShow('omni-1', {}, { sdk: sdk('running') });
    expect(logs.some((l) => l.includes('hola start'))).toBe(false);
  });
});
