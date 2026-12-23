// Spec 023: `hola show`, `hola app inspect` and `hola app sbom`.

import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HolaApiError, type HolaSdk } from '@hola/sdk';
import type { BundleSupplyChainRecord, DeploymentSupplyChain } from '@hola/shared';

import { runShow } from '../commands/deployments/show';
import { runAppInspect } from '../commands/app/inspect';
import { runAppSbom } from '../commands/app/sbom';
import { supplyChainLines } from '../lib/supply-chain-text';

const REF = `ghcr.io/example/app:1.0.0@sha256:${'1'.repeat(64)}`;
type Recorded = Exclude<DeploymentSupplyChain, { status: 'not-recorded' }>;

const verdict = (kind: 'sbom' | 'scan', status: 'verified' | 'unsigned' | 'unverifiable') => ({
  kind,
  status,
  reason: status === 'verified' ? 'attestation verified' : `${kind} reason`,
  predicateType: 'p',
});

function record(over: Partial<Recorded> = {}): Recorded {
  const image = (platform: string) => ({
    service: 'app',
    ref: REF,
    platform,
    counts: { critical: 1, high: 2, medium: 3, low: 4, unknown: 0 },
    fixable: { critical: 0, high: 1 },
    fixableIds: { critical: [], high: ['CVE-2026-0001'] },
    upstreamSignature: 'not-declared' as const,
  });
  return {
    sbom: verdict('sbom', 'verified'),
    scan: verdict('scan', 'verified'),
    grandfathered: false,
    required: true,
    trustSource: 'official',
    images: [
      {
        service: 'app',
        ref: REF,
        digest: `sha256:${'1'.repeat(64)}`,
        platforms: ['linux/amd64', 'linux/arm64'],
        coverage: { sbom: ['linux/amd64', 'linux/arm64'], scan: true },
        sbomAvailable: true,
      },
    ],
    summary: {
      scanner: { name: 'trivy', version: '0.70.0' },
      db: { ref: 'db@sha256:x', updatedAt: '2026-12-22T19:13:42Z' },
      scannedAt: '2026-12-22T20:23:06Z',
      images: [image('linux/amd64'), image('linux/arm64')],
      waivers: [{ id: 'CVE-2026-0002', repository: 'ghcr.io/example/app', expires: '2027-01-21' }],
    },
    policy: 'required',
    fromCache: false,
    checkedAt: 't',
    trustChanged: false,
    uncoveredImages: [],
    ...over,
  };
}

const unverified = (status: 'unsigned' | 'unverifiable') =>
  record({
    sbom: verdict('sbom', status),
    scan: verdict('scan', status),
    summary: undefined,
    images: record().images.map((i) => ({ ...i, sbomAvailable: false })),
    policy: 'optional',
  });

const text = (r: DeploymentSupplyChain | undefined) => supplyChainLines(r).join('\n');

describe('supply-chain text', () => {
  it('verified: headline, scan date, counts with the fixable subset, waivers, SBOM platforms', () => {
    const out = text(record());
    expect(out).toContain('Supply chain: SBOM verified, scan verified');
    expect(out).toContain('Scanned 2026-12-22 with trivy 0.70.0, DB 2026-12-22T19:13:42Z (counts as of that scan)');
    expect(out).toContain('linux/amd64, linux/arm64: CRITICAL 1 (0 fixable) · HIGH 2 (1 fixable) · MEDIUM 3 · LOW 4');
    expect(out).toContain('Waivers in effect: CVE-2026-0002 (ghcr.io/example/app, until 2027-01-21)');
    expect(out).toContain(`${REF} [linux/amd64, linux/arm64]`);
    expect(out).toContain('SBOM: linux/amd64, linux/arm64');
  });

  it.each([
    ['unsigned', 'SBOM not verified, scan not verified'],
    ['unverifiable', 'SBOM could not be checked, scan could not be checked'],
  ] as const)('%s: says so, with the reason and no counts', (status, headline) => {
    const out = text(unverified(status));
    expect(out).toContain(headline);
    expect(out).toContain('sbom: sbom reason');
    expect(out).not.toContain('CRITICAL');
    expect(out).toContain('SBOM: not available');
    expect(out.replace('not verified', '')).not.toMatch(/(?<!not )\bverified\b/);
  });

  const REASON = 'Present in the pinned image when the publish gate was introduced.';
  const ISSUE = 'https://github.com/try-hola/apps/issues/281';
  const withWaivers = (waivers: NonNullable<Recorded['summary']>['waivers']) =>
    record({ summary: { ...record().summary!, waivers } });

  it('waivers without a reason (older summaries) print exactly the one line they always did', () => {
    const lines = supplyChainLines(record());
    const at = lines.indexOf('  Waivers in effect: CVE-2026-0002 (ghcr.io/example/app, until 2027-01-21)');
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toBeUndefined();
  });

  it('a waiver reason and tracking issue print under the waiver line', () => {
    const base = { repository: 'ghcr.io/example/app', expires: '2027-01-21' };
    const lines = supplyChainLines(
      withWaivers([
        { id: 'CVE-2026-0002', ...base, reason: REASON, issue: ISSUE },
        { id: 'CVE-2026-0003', ...base },
        { id: 'CVE-2026-0004', ...base, issue: ISSUE },
        // Never printed: not a try-hola URL (the server would not have served it).
        { id: 'CVE-2026-0005', ...base, issue: 'https://example.test/x' },
      ]),
    );
    const at = lines.findIndex((l) => l.startsWith('  Waivers in effect: '));
    expect(lines.slice(at + 1)).toEqual([
      `    CVE-2026-0002: ${REASON}`,
      `      tracking issue: ${ISSUE}`,
      `    CVE-2026-0004 tracking issue: ${ISSUE}`,
    ]);
  });

  it('grandfathered, disabled, not recorded, old server, uncovered, trust changed', () => {
    expect(text({ ...unverified('unsigned'), grandfathered: true, images: [] })).toContain(
      'Published before supply-chain attestations (grandfathered)',
    );
    expect(text({ ...unverified('unverifiable'), policy: 'none', images: [] })).toContain('Not checked');
    expect(text({ status: 'not-recorded' })).toBe(
      'Supply chain: Not recorded (installed before supply-chain verification)',
    );
    expect(text(undefined)).toBe('Supply chain: (not reported by this server)');
    const flagged = text(record({ uncoveredImages: ['redis:7'], trustChanged: true }));
    expect(flagged).toContain("Not covered by the bundle's attestations: redis:7");
    expect(flagged).toContain('Trust configuration changed');
  });
});

describe('commands', () => {
  let logs: string[];
  let errors: string[];
  let dir: string;
  beforeEach(() => {
    process.exitCode = 0;
    logs = [];
    errors = [];
    dir = mkdtempSync(join(tmpdir(), 'hola-cli-sbom-'));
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
    rmSync(dir, { recursive: true, force: true });
  });

  const deployment = (supplyChain: DeploymentSupplyChain) =>
    ({
      deployments: { byId: vi.fn(async () => ({ id: 'a-1', name: 'a', app: 'a', status: 'running', supplyChain })) },
    }) as unknown as HolaSdk;

  it('show prints the block after the signature; --json carries the record verbatim', async () => {
    await runShow('a-1', {}, { sdk: deployment(record()) });
    const out = logs.join('\n');
    expect(out.indexOf('Signature:')).toBeLessThan(out.indexOf('Supply chain:'));
    logs = [];
    await runShow('a-1', { json: true }, { sdk: deployment(record()) });
    expect(JSON.parse(logs.join('\n')).supplyChain).toEqual(record());
  });

  const catalog = () => {
    const bundleSupplyChain: Partial<Recorded> = { ...record() };
    delete bundleSupplyChain.trustChanged;
    delete bundleSupplyChain.uncoveredImages;
    const versionDetail = vi.fn(async () => ({
      version: '1.4.1',
      bundleSupplyChain: bundleSupplyChain as BundleSupplyChainRecord,
    }));
    return { sdk: { catalog: { versionDetail } } as unknown as HolaSdk, versionDetail, bundleSupplyChain };
  };

  it('app inspect shows the same facts for a catalog version, in text and JSON', async () => {
    const { sdk, versionDetail, bundleSupplyChain } = catalog();
    await runAppInspect('gitea@1.4.1', {}, { sdk });
    expect(versionDetail).toHaveBeenCalledWith('gitea', '1.4.1', undefined, undefined);
    const out = logs.join('\n');
    expect(out).toContain('Version:     1.4.1');
    expect(out).toContain('Supply chain: SBOM verified, scan verified');
    expect(out).toContain('CRITICAL 1 (0 fixable)');
    logs = [];
    await runAppInspect('gitea', { json: true, appVersion: '1.0.0', source: 's', channel: 'beta' }, { sdk });
    expect(versionDetail).toHaveBeenLastCalledWith('gitea', '1.0.0', 's', 'beta');
    expect(JSON.parse(logs.join('\n')).bundleSupplyChain).toEqual(bundleSupplyChain);
  });

  it('--json carries a waiver reason and issue verbatim (show and app inspect)', async () => {
    const waivers = [
      {
        id: 'CVE-2026-0002',
        repository: 'ghcr.io/example/app',
        expires: '2027-01-21',
        reason: 'Present in the pinned image when the publish gate was introduced.',
        issue: 'https://github.com/try-hola/apps/issues/281',
      },
    ];
    const detailed = record({ summary: { ...record().summary!, waivers } });
    await runShow('a-1', { json: true }, { sdk: deployment(detailed) });
    expect(JSON.parse(logs.join('\n')).supplyChain.summary.waivers).toEqual(waivers);
    logs = [];
    await runShow('a-1', {}, { sdk: deployment(detailed) });
    expect(logs.join('\n')).toContain(`CVE-2026-0002: ${waivers[0]!.reason}`);
    logs = [];
    const versionDetail = vi.fn(async () => ({ version: '1.4.1', bundleSupplyChain: detailed }));
    const sdk = { catalog: { versionDetail } } as unknown as HolaSdk;
    await runAppInspect('gitea@1.4.1', { json: true }, { sdk });
    expect(JSON.parse(logs.join('\n')).bundleSupplyChain.summary.waivers).toEqual(waivers);
    logs = [];
    await runAppInspect('gitea@1.4.1', {}, { sdk });
    expect(logs.join('\n')).toContain(`tracking issue: ${waivers[0]!.issue}`);
  });

  it('app inspect exits 1 with the server’s refusal', async () => {
    const sdk = {
      catalog: {
        versionDetail: vi.fn(async () => {
          throw new HolaApiError('SUPPLY_CHAIN_VERIFICATION_FAILED: x is missing', 502);
        }),
      },
    } as unknown as HolaSdk;
    await runAppInspect('gitea', {}, { sdk });
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('SUPPLY_CHAIN_VERIFICATION_FAILED');
  });

  it('app sbom writes the served bytes unchanged', async () => {
    const body = '{"spdxVersion":"SPDX-2.3"}';
    const sbom = vi.fn(async () => body);
    const output = join(dir, 'a.spdx.json');
    await runAppSbom(
      'a-1',
      { image: REF, platform: 'linux/amd64', output },
      {
        sdk: { deployments: { sbom } } as unknown as HolaSdk,
      },
    );
    expect(sbom).toHaveBeenCalledWith('a-1', { image: REF, platform: 'linux/amd64' });
    expect(readFileSync(output, 'utf8')).toBe(body);
    expect(process.exitCode).toBe(0);
  });

  it('app sbom exits 1 with the server reason, and without --image or --platform', async () => {
    const sdk = {
      deployments: {
        sbom: vi.fn(async () => {
          throw new HolaApiError('the SBOM attestation is unsigned: missing', 404);
        }),
      },
    } as unknown as HolaSdk;
    await runAppSbom('a-1', { image: REF, platform: 'linux/amd64' }, { sdk });
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('the SBOM attestation is unsigned');
    process.exitCode = 0;
    await runAppSbom('a-1', {}, { sdk });
    expect(process.exitCode).toBe(1);
  });
});
