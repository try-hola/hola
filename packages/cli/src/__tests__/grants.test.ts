/**
 * Grant answers and grant administration on the CLI (spec 012, US3).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { runUpgrade } from '../commands/deployments/actions';
import { runGrants, grantRequestFor, describeGrants } from '../commands/deployments/grants';
import { HolaApiError, type HolaSdk } from '@hola/sdk';
import type { DeploymentDetail } from '@hola/shared';

function makeSdk(overrides: Record<string, unknown> = {}) {
  return {
    deployments: {
      promote: vi.fn(async () => ({ deploymentId: 'dep1', releaseId: 'r2', jobId: 'j1' })),
      byId: vi.fn(async () => DETAIL),
      grants: {
        add: vi.fn(async () => ({ deploymentId: 'dep1', jobId: 'j2' })),
        revoke: vi.fn(async () => ({ deploymentId: 'dep1' })),
      },
      ...overrides,
    },
    jobs: { byId: vi.fn(async () => ({ status: 'completed' })) },
  };
}

const DETAIL = {
  id: 'dep1',
  name: 'gitea',
  contracts: {
    granted: ['backup@1'],
    elevated: [{ id: 'privileged:runner', type: 'privileged', service: 'runner', reason: 'Docker-in-Docker', consentedAt: 't', consentedBy: 'admin' }],
    declaredNotGranted: ['restore@1'],
  },
  grantHistory: [{ at: '2026-12-15T00:00:00Z', action: 'consented', grant: 'privileged:runner', principal: 'admin' }],
} as unknown as DeploymentDetail;

describe('grants on the CLI', () => {
  beforeEach(() => {
    process.exitCode = 0;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  it('upgrade sends each answer flag as its own list, split on commas, and omits the ones not given', async () => {
    const sdk = makeSdk();
    await runUpgrade(
      'dep1',
      { noStream: true, grant: ['backup@1'], declineGrant: 'restore@1', acceptElevated: 'privileged:runner,privileged:builder' },
      { sdk: sdk as unknown as HolaSdk },
    );
    expect(sdk.deployments.promote).toHaveBeenCalledWith('dep1', {
      grants: ['backup@1'],
      declinedGrants: ['restore@1'],
      elevatedConsents: ['privileged:runner', 'privileged:builder'],
    });
  });

  it('a refused upgrade prints one consent and one decline flag per unanswered grant', async () => {
    const sdk = makeSdk({
      promote: vi.fn(async () => {
        throw new HolaApiError('Upgrading dep1 adds privileges that need an answer', 409, {
          code: 'CONFLICT',
          details: {
            code: 'GRANT_CONSENT_REQUIRED',
            unanswered: [
              { id: 'backup@1', kind: 'contract', impact: 'Reads every app\'s data.' },
              { id: 'privileged:runner', kind: 'elevated', impact: 'Can take over the host.' },
            ],
          },
        });
      }),
    });
    await runUpgrade('dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(process.exitCode).toBe(1);
    const printed = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat().join('\n');
    expect(printed).toContain('--grant backup@1 --accept-elevated privileged:runner');
    expect(printed).toContain('--decline-grant backup@1 --decline-elevated privileged:runner');
  });

  it('a contract ref is a provider grant; anything else is an elevated id', () => {
    expect(grantRequestFor('backup@1')).toEqual({ grants: ['backup@1'] });
    expect(grantRequestFor('privileged:runner')).toEqual({ elevatedConsents: ['privileged:runner'] });
  });

  it('mcp:<endpoint> is an MCP consent, not an elevated id; provider refs and elevated ids are unchanged', () => {
    expect(grantRequestFor('mcp:main')).toEqual({ mcpConsents: ['main'] });
    expect(grantRequestFor('mcp:notes_2')).toEqual({ mcpConsents: ['notes_2'] });
    expect(grantRequestFor('backup@1')).toEqual({ grants: ['backup@1'] });
    expect(grantRequestFor('privileged:runner')).toEqual({ elevatedConsents: ['privileged:runner'] });
    expect(grantRequestFor('mcp:')).toEqual({ elevatedConsents: ['mcp:'] });
  });

  it('grants add mcp:main sends mcpConsents, and revoke mcp:main revokes that grant id', async () => {
    const sdk = makeSdk();
    await runGrants('add', 'dep1', 'mcp:main', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.grants.add).toHaveBeenCalledWith('dep1', { mcpConsents: ['main'] });
    await runGrants('revoke', 'dep1', 'mcp:main', { noStream: true, yes: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.grants.revoke).toHaveBeenCalledWith('dep1', 'mcp:main');
    expect(process.exitCode).toBe(0);
  });

  it('mcp:* is refused for add with a usage message and no request; revoke allows it', async () => {
    const sdk = makeSdk();
    const errs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((m?: unknown) => {
      errs.push(String(m));
    });
    await runGrants('add', 'dep1', 'mcp:*', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.grants.add).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(errs.join('\n')).toContain('Name the endpoint');
    process.exitCode = 0;
    await runGrants('revoke', 'dep1', 'mcp:*', { noStream: true, yes: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.grants.revoke).toHaveBeenCalledWith('dep1', 'mcp:*');
    expect(process.exitCode).toBe(0);
  });

  it('with --json, the refusal of mcp:* is one USAGE document', async () => {
    const sdk = makeSdk();
    const out: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => {
      out.push(String(m));
    });
    vi.spyOn(console, 'error').mockImplementation((m?: unknown) => {
      out.push(String(m));
    });
    await runGrants('add', 'dep1', 'mcp:*', { json: true }, { sdk: sdk as unknown as HolaSdk });
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]!).error.code).toBe('USAGE');
  });

  it('grants list shows held, declared-not-granted and the history', async () => {
    const lines = describeGrants(DETAIL);
    expect(lines).toContain('  backup@1');
    expect(lines.join('\n')).toContain('privileged:runner — Docker-in-Docker (by admin)');
    expect(lines).toContain('Declared but not granted:');
    expect(lines.join('\n')).toMatch(/consented\s+privileged:runner\s+by admin/);
  });

  it('a reverted upgrade is listed with its reason', () => {
    const detail = {
      ...DETAIL,
      grantHistory: [
        ...(DETAIL.grantHistory ?? []),
        { at: '2026-12-15T01:00:00Z', action: 'reverted', grant: '*', releaseId: 'r2', note: 'The upgrade to 2.0.0 never started; its grant changes no longer apply.' },
      ],
    } as DeploymentDetail;
    const history = describeGrants(detail).join('\n');
    expect(history).toMatch(/consented\s+privileged:runner\s+by admin\n/);
    expect(history).toContain('2026-12-15T01:00:00Z  reverted        *  — The upgrade to 2.0.0 never started; its grant changes no longer apply.');
  });

  it('grants add / revoke call the API and report a queued restart', async () => {
    const sdk = makeSdk();
    await runGrants('add', 'dep1', 'privileged:runner', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.grants.add).toHaveBeenCalledWith('dep1', { elevatedConsents: ['privileged:runner'] });
    // Revoking needs --yes without a terminal (spec 016, #616).
    await runGrants('revoke', 'dep1', 'backup@1', { noStream: true, yes: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.grants.revoke).toHaveBeenCalledWith('dep1', 'backup@1');
    expect(process.exitCode).toBe(0);
  });

  it('grants revoke without a terminal and without --yes refuses and revokes nothing (#616)', async () => {
    const sdk = makeSdk();
    const errs: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((m?: unknown) => { errs.push(String(m)); });
    try {
      await runGrants('revoke', 'dep1', 'backup@1', { noStream: true }, { sdk: sdk as unknown as HolaSdk, isTTY: false });
      expect(sdk.deployments.grants.revoke).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
      expect(errs).toContain('refusing to revoke grants on dep1 non-interactively; pass --yes');
    } finally {
      spy.mockRestore();
    }
  });

  it('grants add needs no confirmation (it only widens access the operator asked for)', async () => {
    const sdk = makeSdk();
    await runGrants('add', 'dep1', 'backup@1', { noStream: true }, { sdk: sdk as unknown as HolaSdk, isTTY: false });
    expect(sdk.deployments.grants.add).toHaveBeenCalled();
  });

  it('add / revoke without a grant id is a usage error', async () => {
    const sdk = makeSdk();
    await runGrants('revoke', 'dep1', undefined, {}, { sdk: sdk as unknown as HolaSdk });
    expect(process.exitCode).toBe(1);
    expect(sdk.deployments.grants.revoke).not.toHaveBeenCalled();
  });
});
