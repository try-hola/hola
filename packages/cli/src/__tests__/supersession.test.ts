import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { HolaSdk } from '@hola/sdk';
import type { SupersessionAssessment } from '@hola/shared';

import { runInstall } from '../commands/install/install';
import { runRollback, runUpgrade } from '../commands/deployments/actions';
import { runShow } from '../commands/deployments/show';
import { runDeploymentsList } from '../commands/deployments/deployments';
import { missingSupersessionFlag, supersessionLines, updateFixMarker } from '../lib/supersession-text';

const assessment = (over: Partial<SupersessionAssessment> = {}): SupersessionAssessment => ({
  status: 'superseded',
  version: '1.4.10',
  fixedVersion: '1.4.11',
  fixedChannel: 'stable',
  findings: [
    {
      id: 'CVE-2026-1000',
      repository: 'docker.io/example/app',
      reason: 'Pinned image; upstream fix pending.',
      issue: 'https://github.com/try-hola/apps/issues/1',
      exploited: null,
    },
  ],
  assessedAt: '2026-12-23T00:00:00Z',
  ...over,
});
const exploited = () =>
  assessment({
    status: 'superseded-exploited',
    findings: [{ ...assessment().findings[0]!, exploited: true }],
    kev: { catalogVersion: '2026.12.20', dateReleased: '2026-12-20T00:00:00Z', stale: false },
  });

function installSdk(supersession?: SupersessionAssessment) {
  const calls: string[] = [];
  return {
    calls,
    drafts: {
      create: vi.fn(async () => ({ draftId: 'd1', ...(supersession ? { supersession } : {}) })),
      byId: vi.fn(async () => ({ draftId: 'd1', appEnv: [], ...(supersession ? { supersession } : {}) })),
      update: vi.fn(async () => ({ ok: true })),
      validate: vi.fn(async () => ({ ok: true, errors: [], warnings: [] })),
      preflight: vi.fn(async () => ({ ok: true, checks: [] })),
      finalize: vi.fn(async () => {
        calls.push('finalize');
        return { spec: {}, checksum: 'x' };
      }),
    },
    deployments: {
      create: vi.fn(async () => {
        calls.push('deploy');
        return { deploymentId: 'dep1', releaseId: 'r1', jobId: 'j1' };
      }),
    },
    jobs: { byId: vi.fn(async () => ({ status: 'completed' })) },
  };
}

describe('supersession text (spec 024)', () => {
  it('names the versions, finding, reason, issue, KEV status and the flag', () => {
    const lines = supersessionLines(assessment(), 'install');
    expect(lines[0]).toBe('Superseded: 1.4.10 has a waived vulnerability that 1.4.11 fixes.');
    expect(lines).toContain('  CVE-2026-1000 (docker.io/example/app) — waived: Pinned image; upstream fix pending.');
    expect(lines).toContain('    Tracking issue: https://github.com/try-hola/apps/issues/1');
    expect(lines).toContain('  Known-exploited status was not recorded for these versions.');
    expect(lines.join('\n')).toContain('--allow-superseded');
    expect(lines.join('\n')).not.toMatch(/not exploited/i);
  });

  it('known exploited names the operator override', () => {
    const text = supersessionLines(exploited(), 'install').join('\n');
    expect(text).toContain('[known exploited]');
    expect(text).toContain('Known-exploited information as of 2026-12-20');
    expect(text).toContain('--allow-exploited');
  });

  it('the flag still missing', () => {
    expect(missingSupersessionFlag(undefined, {})).toBeUndefined();
    expect(missingSupersessionFlag(assessment(), {})).toBe('--allow-superseded');
    expect(missingSupersessionFlag(assessment(), { allowSuperseded: true })).toBeUndefined();
    expect(missingSupersessionFlag(assessment(), { allowExploited: true })).toBeUndefined();
    expect(missingSupersessionFlag(exploited(), { allowSuperseded: true })).toBe('--allow-exploited');
    expect(missingSupersessionFlag(assessment({ status: 'unverified', reason: 'x' }), {})).toBe('--allow-superseded');
  });

  it('list markers', () => {
    expect(updateFixMarker(undefined)).toBeUndefined();
    expect(updateFixMarker(assessment())).toBe('fixes waived vuln');
    expect(updateFixMarker(exploited())).toBe('fixes known-exploited vuln');
  });
});

describe('commands', () => {
  let logs: string[];
  let errors: string[];
  beforeEach(() => {
    process.exitCode = 0;
    logs = [];
    errors = [];
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => {
      logs.push(String(m));
    });
    vi.spyOn(console, 'error').mockImplementation((m?: unknown) => {
      errors.push(String(m));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  it('install stops before finalizing without the flag, naming it', async () => {
    const sdk = installSdk(assessment());
    await runInstall('app', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
    expect(logs.join('\n')).toContain('Superseded: 1.4.10');
    expect(errors.join('\n')).toContain('--allow-superseded');
  });

  it('install --json stops with one JSON error document carrying the code', async () => {
    const sdk = installSdk(exploited());
    await runInstall('app', { noStream: true, json: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
    const doc = JSON.parse(logs.join('\n'));
    expect(doc.error.code).toBe('SUPERSEDED_EXPLOITED');
    expect(doc.error.details.supersession.fixedVersion).toBe('1.4.11');
  });

  it('install with --allow-superseded sends the confirmation', async () => {
    const sdk = installSdk(assessment());
    await runInstall('app', { noStream: true, allowSuperseded: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.calls).toEqual(['finalize', 'deploy']);
    expect(sdk.deployments.create).toHaveBeenCalledWith(expect.objectContaining({ allowSuperseded: true }));
  });

  it('install of a known-exploited version needs --allow-exploited, not the confirmation', async () => {
    const sdk = installSdk(exploited());
    await runInstall('app', { noStream: true, allowSuperseded: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.calls).toEqual([]);
    expect(errors.join('\n')).toContain('--allow-exploited');
    const ok = installSdk(exploited());
    await runInstall('app', { noStream: true, allowExploited: true }, { sdk: ok as unknown as HolaSdk });
    expect(ok.deployments.create).toHaveBeenCalledWith(expect.objectContaining({ allowExploited: true }));
  });

  it('install without an assessment sends no flag', async () => {
    const sdk = installSdk();
    await runInstall('app', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    const body = (sdk.deployments.create.mock.calls as unknown as Array<[Record<string, unknown>]>)[0]![0];
    expect('allowSuperseded' in body).toBe(false);
  });

  it('upgrade forwards both flags', async () => {
    const promote = vi.fn(async () => ({ deploymentId: 'dep1', releaseId: 'r2', jobId: 'j1' }));
    const sdk = { deployments: { promote }, jobs: { byId: vi.fn(async () => ({ status: 'completed' })) } };
    await runUpgrade(
      'dep1',
      { appVersion: '1.4.10', allowSuperseded: true, allowExploited: true, noStream: true },
      { sdk: sdk as unknown as HolaSdk },
    );
    expect(promote).toHaveBeenCalledWith('dep1', { version: '1.4.10', allowSuperseded: true, allowExploited: true });
  });

  it('rollback prints the warning and keeps exit 0', async () => {
    const sdk = {
      deployments: {
        rollback: vi.fn(async () => ({
          jobId: 'j1',
          targetReleaseId: 'r0',
          previousReleaseId: 'r1',
          supersession: exploited(),
        })),
      },
      jobs: { byId: vi.fn(async () => ({ status: 'completed' })) },
    };
    await runRollback('dep1', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(errors.join('\n')).toContain('Warning: Rolled back onto 1.4.10');
    expect(errors.join('\n')).toContain('[known exploited]');
    expect(process.exitCode).toBe(0);
  });

  const deployment = {
    id: 'app-1',
    name: 'app',
    app: 'app',
    icon: '',
    status: 'running',
    version: '1.4.10',
    ports: [],
    lastUpdated: 'now',
  };

  it('show runs the update check and prints rule 3; --json adds updateCheck', async () => {
    const updateCheck = vi.fn(async () => ({
      installedVersion: '1.4.10',
      latestVersion: '1.4.11',
      updateAvailable: true,
      fixesWaivedFindings: assessment(),
    }));
    const sdk = {
      deployments: {
        byId: vi.fn(async () => ({ ...deployment, updateAvailable: true, latestVersion: '1.4.11' })),
        updateCheck,
      },
    };
    await runShow('app-1', {}, { sdk: sdk as unknown as HolaSdk });
    expect(logs.join('\n')).toContain(
      'Security update: Update 1.4.11 fixes a waived vulnerability in the installed 1.4.10.',
    );
    expect(logs.join('\n')).toContain('hola upgrade app-1');
    logs.length = 0;
    await runShow('app-1', { json: true }, { sdk: sdk as unknown as HolaSdk });
    expect(JSON.parse(logs.join('\n')).updateCheck.fixesWaivedFindings.fixedVersion).toBe('1.4.11');
  });

  it('show prefers the update check it just ran over the stored notice, even when the check cleared it', async () => {
    const sdk = {
      deployments: {
        byId: vi.fn(async () => ({ ...deployment, updateAvailable: true, updateFixNotice: assessment() })),
        updateCheck: vi.fn(async () => ({
          installedVersion: '1.4.10',
          latestVersion: '1.4.11',
          updateAvailable: true,
        })),
      },
    };
    await runShow('app-1', {}, { sdk: sdk as unknown as HolaSdk });
    expect(logs.join('\n')).not.toContain('Security update');
    logs.length = 0;
    sdk.deployments.updateCheck.mockRejectedValueOnce(new Error('old server'));
    await runShow('app-1', {}, { sdk: sdk as unknown as HolaSdk });
    expect(logs.join('\n')).toContain('Security update'); // the stored notice, when the check is unavailable
  });

  it('show does not call the update check without an update, and survives a failing one', async () => {
    const updateCheck = vi.fn(async () => {
      throw new Error('old server');
    });
    const sdk = { deployments: { byId: vi.fn(async () => deployment), updateCheck } };
    await runShow('app-1', {}, { sdk: sdk as unknown as HolaSdk });
    expect(updateCheck).not.toHaveBeenCalled();
    const withUpdate = {
      deployments: { byId: vi.fn(async () => ({ ...deployment, updateAvailable: true })), updateCheck },
    };
    await runShow('app-1', {}, { sdk: withUpdate as unknown as HolaSdk });
    expect(process.exitCode).toBe(0);
  });

  it('deployments marks a row whose update fixes a waived vulnerability', async () => {
    const sdk = {
      deployments: {
        list: vi.fn(async () => ({
          items: [{ ...deployment, updateFixNotice: exploited() }],
          page: 1,
          limit: 100,
          total: 1,
        })),
      },
      system: { updateCheck: vi.fn(async () => ({})) },
    };
    await runDeploymentsList({}, { sdk: sdk as unknown as HolaSdk });
    expect(logs.join('\n')).toContain("update 1.4.11: fixes known-exploited vuln ('hola show app-1')");
  });
});
