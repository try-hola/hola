import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { DeploymentSupplyChain } from '@hola/shared';

const safeFetch = vi.fn(async (_path: string) => new Response('{"spdxVersion":"SPDX-2.3"}', { status: 200 }));
vi.mock('../../utils/error-enhanced', () => ({ safeFetchEnhanced: (p: string) => safeFetch(p) }));

const { SupplyChainPanel } = await import('../../components/SupplyChainPanel');

afterEach(() => {
  cleanup();
  safeFetch.mockClear();
});

const REF = `ghcr.io/example/app:1.0.0@sha256:${'1'.repeat(64)}`;
type Recorded = Exclude<DeploymentSupplyChain, { status: 'not-recorded' }>;
type Status = 'verified' | 'unsigned' | 'unverifiable';

const verdict = (kind: 'sbom' | 'scan', status: Status) => ({
  kind,
  status,
  reason: `${kind} reason`,
  predicateType: 'p',
});

function record(over: Partial<Recorded> = {}): Recorded {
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
        platforms: ['linux/amd64'],
        coverage: { sbom: ['linux/amd64'], scan: true },
        sbomAvailable: true,
      },
    ],
    summary: {
      scanner: { name: 'trivy', version: '0.70.0' },
      db: { ref: 'db', updatedAt: '2026-12-22T19:13:42Z' },
      scannedAt: '2026-12-22T20:23:06Z',
      images: [
        {
          service: 'app',
          ref: REF,
          platform: 'linux/amd64',
          counts: { critical: 1, high: 2, medium: 3, low: 4, unknown: 0 },
          fixable: { critical: 0, high: 1 },
          fixableIds: { critical: [], high: ['CVE-2026-0001'] },
          upstreamSignature: 'not-declared',
        },
      ],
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

const unverified = (status: Status, over: Partial<Recorded> = {}) =>
  record({
    sbom: verdict('sbom', status),
    scan: verdict('scan', status),
    summary: undefined,
    images: record().images.map((i) => ({ ...i, sbomAvailable: false })),
    ...over,
  });

const path = (image: string, platform: string) => `/sbom?${new URLSearchParams({ image, platform })}`;
const panel = () => screen.getByTestId('supply-chain-panel').textContent!;

describe('SupplyChainPanel (spec 023)', () => {
  it('verified: labels, scan date, counts, waivers and an SBOM download through the authenticated fetch', async () => {
    render(<SupplyChainPanel record={record()} sbomPath={path} />);
    expect(screen.getByText('SBOM verified')).toBeTruthy();
    expect(screen.getByText('Scan verified')).toBeTruthy();
    expect(panel()).toContain('Scanned 2026-12-22 with trivy 0.70.0');
    expect(panel()).toContain('CRITICAL 1 (0 fixable) · HIGH 2 (1 fixable) · MEDIUM 3 · LOW 4');
    expect(panel()).toContain('CVE-2026-0002 (ghcr.io/example/app, until 2027-01-21)');
    // A native disclosure: keyboard operable.
    expect(screen.getByText('1 image').tagName).toBe('SUMMARY');
    fireEvent.click(screen.getByRole('button', { name: 'Download SBOM (linux/amd64)' }));
    await waitFor(() => expect(safeFetch).toHaveBeenCalledWith(path(REF, 'linux/amd64')));
  });

  const withWaivers = (waivers: NonNullable<Recorded['summary']>['waivers']) =>
    record({ summary: { ...record().summary!, waivers } });
  const W = { repository: 'ghcr.io/example/app', expires: '2027-01-21' };
  const REASON = 'Present in the pinned image when the publish gate was introduced.';
  const ISSUE = 'https://github.com/try-hola/apps/issues/281';

  it('waivers without a reason (older summaries) render as before, with no list and no link', () => {
    render(<SupplyChainPanel record={record()} sbomPath={path} />);
    const waivers = screen.getByTestId('supply-chain-waivers');
    expect(waivers.textContent).toBe('Waivers in effect: CVE-2026-0002 (ghcr.io/example/app, until 2027-01-21)');
    expect(waivers.querySelector('ul, a')).toBeNull();
  });

  it('each waiver shows its reason as text and links its tracking issue in a new tab', () => {
    render(
      <SupplyChainPanel
        record={withWaivers([
          { id: 'CVE-2026-0002', ...W, reason: REASON, issue: ISSUE },
          { id: 'CVE-2026-0003', ...W },
        ])}
        sbomPath={path}
      />,
    );
    const items = screen.getByTestId('supply-chain-waivers').querySelectorAll('li');
    expect(items).toHaveLength(1);
    expect(items[0]!.textContent).toBe(`CVE-2026-0002: ${REASON} Tracking issue`);
    const link = screen.getByRole('link', { name: 'Tracking issue for CVE-2026-0002 (opens in a new tab)' });
    expect(link.getAttribute('href')).toBe(ISSUE);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('a reason is never markup, and an issue that is not a try-hola URL is never a link', () => {
    const markup = '<img src=x onerror="alert(1)"> <b>bold</b> waived for review';
    render(
      <SupplyChainPanel
        record={withWaivers([
          { id: 'CVE-2026-0002', ...W, reason: markup, issue: 'javascript:alert(1)' },
          { id: 'CVE-2026-0003', ...W, issue: 'https://example.test/try-hola/x' },
        ])}
        sbomPath={path}
      />,
    );
    const waivers = screen.getByTestId('supply-chain-waivers');
    expect(waivers.textContent).toContain(`CVE-2026-0002: ${markup}`);
    expect(waivers.querySelector('img, b, a')).toBeNull();
    expect(waivers.querySelectorAll('li')).toHaveLength(1);
  });

  it('a failed download is announced', async () => {
    safeFetch.mockImplementationOnce(async () => new Response('', { status: 404 }));
    render(<SupplyChainPanel record={record()} sbomPath={path} />);
    fireEvent.click(screen.getByRole('button', { name: /download sbom/i }));
    expect((await screen.findByRole('alert')).textContent).toContain('404');
  });

  it.each([
    ['unsigned', 'SBOM not verified', 'text-warning'],
    ['unverifiable', 'SBOM could not be checked', 'text-text-muted'],
  ] as const)('%s: its own label and tone, no counts, no download', (status, label, tone) => {
    render(<SupplyChainPanel record={unverified(status)} sbomPath={path} />);
    expect(screen.getByText(label).className).toContain(tone);
    expect(screen.getByText(label).getAttribute('title')).toBe('sbom reason');
    expect(screen.queryByText('SBOM verified')).toBeNull();
    expect(panel()).not.toContain('CRITICAL');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('grandfathered and disabled are neutral statements, not failures', () => {
    render(<SupplyChainPanel record={unverified('unsigned', { grandfathered: true, images: [] })} />);
    expect(screen.getByText('Published before supply-chain attestations (grandfathered)')).toBeTruthy();
    expect(screen.queryByText('SBOM not verified')).toBeNull();
    cleanup();
    render(<SupplyChainPanel record={unverified('unverifiable', { policy: 'none', images: [] })} />);
    expect(screen.getByText('Not checked: verification is disabled on this server')).toBeTruthy();
  });

  it('not recorded, absent, uncovered images and a changed trust root', () => {
    render(<SupplyChainPanel record={{ status: 'not-recorded' }} />);
    expect(panel()).toContain('Not recorded (installed before supply-chain verification)');
    cleanup();
    const { container } = render(<SupplyChainPanel record={undefined} />);
    expect(container.textContent).toBe('');
    cleanup();
    render(<SupplyChainPanel record={record({ uncoveredImages: ['redis:7'], trustChanged: true })} />);
    expect(panel()).toContain("Not covered by the bundle's attestations: redis:7");
    expect(screen.getByText('Trust changed since recorded')).toBeTruthy();
    // Without an SBOM endpoint there is nothing to download.
    expect(screen.queryByRole('button')).toBeNull();
  });
});
