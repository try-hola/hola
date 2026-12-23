import { describe, expect, test } from 'bun:test';
import {
  applicableWaivers,
  assessSupersession,
  bundleRepository,
  requiredAcknowledgement,
  rollbackSupersessionWarning,
  supersessionFindingLines,
  supersessionHeadline,
  supersessionKevLine,
  supersessionRefusal,
  supersessionRemedy,
  updateFixHeadline,
  withCurrentKevStaleness,
  type ScanSummaryView,
  type SupersessionAssessment,
} from '@hola/shared';

const NOW = new Date('2026-12-23T12:00:00Z');
const REPO = 'docker.io/example/app';
const REASON = 'Present in the pinned image; an image bump is due within this window.';

function summary(over: Partial<ScanSummaryView> = {}): ScanSummaryView {
  return {
    scanner: { name: 'trivy', version: '0.70.0' },
    db: { ref: 'mirror.gcr.io/aquasec/trivy-db@sha256:' + 'd'.repeat(64), updatedAt: '2026-12-22T00:00:00Z' },
    scannedAt: '2026-12-22T00:00:00Z',
    images: [
      {
        service: 'app',
        ref: `${REPO}:1@sha256:${'1'.repeat(64)}`,
        platform: 'linux/amd64',
        counts: { critical: 1, high: 1, medium: 0, low: 0, unknown: 0 },
        fixable: { critical: 1, high: 1 },
        fixableIds: { critical: ['CVE-2026-1000'], high: ['CVE-2026-2000'] },
        upstreamSignature: 'not-declared',
      },
    ],
    waivers: [{ id: 'CVE-2026-1000', repository: REPO, expires: '2027-01-21', reason: REASON }],
    ...over,
  };
}

const clean = (over: Partial<ScanSummaryView> = {}) =>
  summary({
    images: [{ ...summary().images[0]!, fixable: { critical: 0, high: 0 }, fixableIds: { critical: [], high: [] } }],
    waivers: [],
    ...over,
  });

const kev = (exploited: string[], dateReleased = '2026-12-20T00:00:00Z') => ({
  catalogVersion: '2026.12.20',
  dateReleased,
  sha256: 'a'.repeat(64),
  exploited,
});

const assess = (candidate: ScanSummaryView | undefined, fixed: ScanSummaryView | string | undefined) =>
  assessSupersession({
    version: '1.0.0',
    summary: candidate,
    fixed:
      fixed === undefined
        ? undefined
        : typeof fixed === 'string'
          ? { version: '1.1.0', channel: 'stable', unavailable: fixed }
          : { version: '1.1.0', channel: 'stable', summary: fixed },
    now: NOW,
  });

describe('assessSupersession', () => {
  test('a waived finding the newer verified summary no longer lists is superseded', () => {
    const a = assess(summary(), clean())!;
    expect(a.status).toBe('superseded');
    expect(a.version).toBe('1.0.0');
    expect(a.fixedVersion).toBe('1.1.0');
    expect(a.fixedChannel).toBe('stable');
    expect(a.findings).toEqual([{ id: 'CVE-2026-1000', repository: REPO, reason: REASON, exploited: null }]);
    expect(a.kev).toBeUndefined();
    expect(a.assessedAt).toBe(NOW.toISOString());
    expect(requiredAcknowledgement(a)).toBe('confirm');
  });

  test('still fixable in the newer version: not superseded', () => {
    expect(assess(summary(), summary({ waivers: [] }))).toBeUndefined();
  });

  test('still waived in the newer version: not superseded', () => {
    expect(assess(summary(), clean({ waivers: summary().waivers }))).toBeUndefined();
  });

  test('a finding that moved to another image is still reported, so not fixed', () => {
    const moved = clean();
    moved.images.push({
      ...summary().images[0]!,
      ref: `docker.io/example/other:2@sha256:${'2'.repeat(64)}`,
      service: 'worker',
    });
    expect(assess(summary(), moved)).toBeUndefined();
  });

  test('a waiver marked not affected is never warned about (owner decision 2)', () => {
    const candidate = summary({
      waivers: [{ ...summary().waivers[0]!, notAffected: 'vulnerable_code_not_in_execute_path' }],
      kev: kev(['CVE-2026-1000']),
    });
    expect(applicableWaivers(candidate)).toEqual([]);
    expect(assess(candidate, clean())).toBeUndefined();
    expect(assess(candidate, 'pull failed')).toBeUndefined();
  });

  test('no verified candidate summary, no waiver or no newer version: no assessment', () => {
    expect(assess(undefined, clean())).toBeUndefined();
    expect(assess(summary({ waivers: [] }), clean())).toBeUndefined();
    expect(assess(summary(), undefined)).toBeUndefined();
  });

  test('known exploited when the candidate summary records it', () => {
    const a = assess(summary({ kev: kev(['CVE-2026-1000']) }), clean())!;
    expect(a.status).toBe('superseded-exploited');
    expect(a.findings[0]!.exploited).toBe(true);
    expect(requiredAcknowledgement(a)).toBe('override');
  });

  test('known exploited when only the fixing version summary records it', () => {
    const a = assess(summary(), clean({ kev: kev(['CVE-2026-1000']) }))!;
    expect(a.status).toBe('superseded-exploited');
    expect(a.kev).toEqual({ catalogVersion: '2026.12.20', dateReleased: '2026-12-20T00:00:00Z', stale: false });
  });

  test('a KEV record that does not list it says false, not null', () => {
    const a = assess(summary({ kev: kev([]) }), clean())!;
    expect(a.status).toBe('superseded');
    expect(a.findings[0]!.exploited).toBe(false);
  });

  test('the newest snapshot is reported, and flagged stale after 30 days', () => {
    const a = assess(summary({ kev: kev([], '2026-10-01T00:00:00Z') }), clean({ kev: kev([], '2026-11-01') }))!;
    expect(a.kev).toEqual({ catalogVersion: '2026.12.20', dateReleased: '2026-11-01', stale: true });
    expect(supersessionKevLine(a)).toContain('more than 30 days old');
  });

  test('a fixed version that cannot be verified is unverified: confirmation, never refusal', () => {
    const a = assess(summary({ kev: kev(['CVE-2026-1000']) }), 'the scan attestation is unverifiable')!;
    expect(a.status).toBe('unverified');
    expect(a.reason).toBe('the scan attestation is unverifiable');
    expect(a.findings[0]!.exploited).toBe(true);
    expect(requiredAcknowledgement(a)).toBe('confirm');
  });

  test('requiredAcknowledgement of nothing is none', () => {
    expect(requiredAcknowledgement(undefined)).toBe('none');
  });
});

describe('texts', () => {
  test('never claim "not exploited" without a record', () => {
    const a = assess(summary(), clean())!;
    const all = [supersessionHeadline(a), ...supersessionFindingLines(a), supersessionKevLine(a)].join('\n');
    expect(all).not.toMatch(/not exploited/i);
    expect(supersessionKevLine(a)).toBe('Known-exploited status was not recorded for these versions.');
  });

  test('name the versions, the finding, the reason and the flag', () => {
    const a = assess(summary(), clean())!;
    expect(supersessionHeadline(a)).toBe('1.0.0 has a waived vulnerability that 1.1.0 fixes.');
    expect(supersessionFindingLines(a)).toEqual([`CVE-2026-1000 (${REPO}) — waived: ${REASON}`]);
    expect(supersessionRemedy(a)).toContain('--allow-superseded');
    expect(supersessionRefusal(a)).toContain('CVE-2026-1000');
    expect(updateFixHeadline(a)).toBe('Update 1.1.0 fixes a waived vulnerability in the installed 1.0.0.');
  });

  test('exploited wording names the operator override', () => {
    const a = assess(summary({ kev: kev(['CVE-2026-1000']) }), clean())!;
    expect(supersessionFindingLines(a)[0]).toContain('[known exploited]');
    expect(supersessionRemedy(a)).toContain('--allow-exploited');
    expect(supersessionRemedy(a)).toContain("server's operator");
    expect(rollbackSupersessionWarning(a)).toContain('Rolled back onto 1.0.0');
  });

  test('unverified wording says why', () => {
    const a = assess(summary(), 'registry unreachable')!;
    expect(supersessionHeadline(a)).toBe(
      'Could not check whether 1.1.0 fixes a waived vulnerability in 1.0.0: registry unreachable.',
    );
  });
});

describe('bundleRepository', () => {
  test.each([
    ['ghcr.io/try-hola/hangar:1.4.10', 'ghcr.io/try-hola/hangar'],
    ['ghcr.io/try-hola/hangar@sha256:' + 'a'.repeat(64), 'ghcr.io/try-hola/hangar'],
    ['oci://GHCR.io/try-hola/hangar:1.4.10', 'ghcr.io/try-hola/hangar'],
    ['localhost:5000/app:1.0.0', 'localhost:5000/app'],
  ])('%s → %s', (ref, repo) => {
    expect(bundleRepository(ref)).toBe(repo);
  });
});

describe('withCurrentKevStaleness', () => {
  const stored: SupersessionAssessment = {
    status: 'superseded',
    version: '1.0.0',
    fixedVersion: '1.1.0',
    findings: [],
    kev: { catalogVersion: '2026.12.20', dateReleased: '2026-12-20T00:00:00Z', stale: false },
    assessedAt: '2026-12-21T00:00:00Z',
  };

  test('a stored notice ages: more than 30 days after the snapshot it reads stale', () => {
    expect(withCurrentKevStaleness(stored, new Date('2026-12-25T00:00:00Z'))).toBe(stored);
    const later = withCurrentKevStaleness(stored, new Date('2027-02-01T00:00:00Z'));
    expect(later.kev?.stale).toBe(true);
    expect(stored.kev?.stale).toBe(false); // the stored copy is not mutated
  });

  test('without a KEV record nothing changes', () => {
    const noKev: SupersessionAssessment = { ...stored, kev: undefined };
    expect(withCurrentKevStaleness(noKev, new Date('2030-01-01T00:00:00Z'))).toBe(noKev);
  });
});
