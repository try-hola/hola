import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { runInstall } from '../commands/install/install';
import { platformCompatHint } from '../lib/deploy-flow';
import { HolaApiError } from '@hola/sdk';
import type { HolaSdk } from '@hola/sdk';

/**
 * Spec 015 on the CLI: preflight is told the intended install (hola#453), the
 * host an install will claim is printed (hola#624), and a platform-floor
 * refusal (hola#417) is explained from its structured details.
 */
function makeSdk() {
  return {
    drafts: {
      create: vi.fn(async () => ({ draftId: 'd1' })),
      byId: vi.fn(async () => ({ draftId: 'd1', appEnv: [] })),
      update: vi.fn(async () => ({ ok: true })),
      validate: vi.fn(async () => ({ ok: true, errors: [], warnings: [] })),
      preflight: vi.fn(async () => ({ ok: true, checks: [] })),
      finalize: vi.fn(async () => ({ spec: {}, checksum: 'x' })),
    },
    deployments: {
      create: vi.fn(async () => ({ deploymentId: 'dep1', releaseId: 'r1', jobId: 'j1' })),
      subdomainAvailable: vi.fn(async (s: string) => ({ subdomain: s, host: `${s}.example.com`, available: true })),
    },
    jobs: { byId: vi.fn(async () => ({ status: 'completed' })) },
  };
}

describe('install: intended install and host (spec 015)', () => {
  let logs: string[];
  let errors: string[];

  beforeEach(() => {
    process.exitCode = 0;
    logs = [];
    errors = [];
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => { logs.push(String(m)); });
    vi.spyOn(console, 'error').mockImplementation((m?: unknown) => { errors.push(String(m)); });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  it('passes --name and --allow-multiple to preflight', async () => {
    const sdk = makeSdk();
    await runInstall('remo', { name: 'remo-beta', allowMultiple: true, noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.drafts.preflight).toHaveBeenCalledWith('d1', { name: 'remo-beta', allowMultiple: true });
  });

  it('passes the --as alias as the name', async () => {
    const sdk = makeSdk();
    await runInstall('remo', { as: 'remo-beta', noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.drafts.preflight).toHaveBeenCalledWith('d1', expect.objectContaining({ name: 'remo-beta' }));
  });

  it('prints the host the install will claim', async () => {
    const sdk = makeSdk();
    await runInstall('actual-budget', { name: 'budget', noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(sdk.deployments.subdomainAvailable).toHaveBeenCalledWith('budget');
    expect(logs).toContain('Host: budget.example.com');
  });

  it('prints the host without --name: an install-by-ref claims its app id (#649, FR-013)', async () => {
    const sdk = makeSdk() as ReturnType<typeof makeSdk> & { installFromRef: ReturnType<typeof vi.fn> };
    sdk.installFromRef = vi.fn(async () => ({ draftId: 'd1' }));
    sdk.drafts.byId = vi.fn(async () => ({ draftId: 'd1', appId: 'immich', appEnv: [] }));
    await runInstall('ghcr.io/acme/immich-bundle:1.2.3', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    // No name reached preflight or create: the server defaults it.
    expect(sdk.drafts.preflight).toHaveBeenCalledWith('d1', {});
    expect(sdk.deployments.create).toHaveBeenCalledWith(expect.objectContaining({ name: undefined }));
    expect(sdk.deployments.subdomainAvailable).toHaveBeenCalledWith('immich');
    expect(logs).toContain('Host: immich.example.com');
    // Printed BEFORE the deployment is created.
    expect(logs.indexOf('Host: immich.example.com')).toBeLessThan(logs.indexOf('Creating deployment…'));
  });

  it('a nameless draft that restores a copy does not guess the host', async () => {
    const sdk = makeSdk() as ReturnType<typeof makeSdk> & { installFromRef: ReturnType<typeof vi.fn> };
    sdk.installFromRef = vi.fn(async () => ({ draftId: 'd1' }));
    sdk.drafts.byId = vi.fn(async () => ({ draftId: 'd1', appId: 'immich', appEnv: [], restoreFrom: { candidateId: 'dep-old', carryEnv: true } }));
    const res = await runInstall('ghcr.io/acme/immich-bundle:1.2.3', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res?.deploymentId).toBe('dep1');
    expect(sdk.deployments.subdomainAvailable).not.toHaveBeenCalled();
    expect(logs.some((l) => l.startsWith('Host:'))).toBe(false);
  });

  it('a failed host lookup does not block the install', async () => {
    const sdk = makeSdk();
    sdk.deployments.subdomainAvailable = vi.fn(async () => { throw new Error('404'); });
    const res = await runInstall('remo', { name: 'remo', noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res?.deploymentId).toBe('dep1');
    expect(logs.some((l) => l.startsWith('Host:'))).toBe(false);
  });

  it('explains a HOLA_VERSION_TOO_OLD refusal from its details', async () => {
    const sdk = makeSdk();
    sdk.drafts.finalize = vi.fn(async () => {
      throw new HolaApiError('demo 2.0.0 requires Hola 0.12.0 or newer; this host runs 0.11.0.', 400, {
        code: 'VALIDATION_ERROR',
        details: { code: 'HOLA_VERSION_TOO_OLD', required: '0.12.0', running: '0.11.0' },
      });
    });
    const res = await runInstall('demo', { noStream: true }, { sdk: sdk as unknown as HolaSdk });
    expect(res).toBeUndefined();
    expect(process.exitCode).toBe(1);
    expect(sdk.deployments.create).not.toHaveBeenCalled();
    expect(errors.some((e) => e.includes('requires Hola ≥ 0.12.0 (this host runs 0.11.0)'))).toBe(true);
  });
});

describe('platformCompatHint', () => {
  it('covers the three refusal codes and ignores anything else', () => {
    expect(platformCompatHint({ code: 'HOLA_VERSION_TOO_OLD', required: '0.12.0', running: '0.11.0', newestCompatible: '1.4.0' }))
      .toContain('--app-version 1.4.0');
    expect(platformCompatHint({ code: 'HOLA_VERSION_UNKNOWN', required: '0.12.0', running: 'unknown' }))
      .toContain('cannot report its own version');
    expect(platformCompatHint({ code: 'MIN_HOLA_VERSION_MALFORMED', required: 'abc' }))
      .toContain('cannot read');
    expect(platformCompatHint({ code: 'ALREADY_INSTALLED' })).toBeUndefined();
    expect(platformCompatHint(undefined)).toBeUndefined();
  });
});
