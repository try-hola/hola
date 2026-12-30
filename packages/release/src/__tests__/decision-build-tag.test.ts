/**
 * The tag-before-GO circle: the stable tag cannot exist before the decision is GO, so a candidate
 * is frozen on a published pre-release (`buildTag`) and qualified as that pre-release. Each test
 * breaks one thing in the GO fixture frozen that way.
 */
import { describe, expect, test } from 'bun:test';

import { withFingerprint } from './fixtures/candidate';
import { approve, goInputs, qualificationReport } from './fixtures/decision/load';
import { bodyDisagreements } from '../decision/block';
import { decide, reportCounts } from '../decision/decide';
import type { DecisionInputs, GoNoGo } from '../decision/types';
import { recordRefs } from '../candidate/types';
import type { CandidateFreeze } from '../candidate/types';
import { frozenProblems, validateCandidate } from '../candidate/validate';

const RC = 'cli-v0.11.0-rc.24';
const rulesOf = (d: GoNoGo): string[] => [...new Set(d.reasons.map((r) => r.rule))];

/** The GO fixture, with the candidate frozen on the published pre-release RC. */
function rcFrozen(): DecisionInputs {
  const i = structuredClone(goInputs());
  const c = structuredClone(i.candidate as CandidateFreeze);
  c.buildTag = RC;
  const rec = withFingerprint(c);
  rec.verification = {
    ...rec.verification!,
    refs: recordRefs(rec).map((x) => ({ ref: x.ref, kind: x.kind, result: 'present' as const })),
  };
  i.candidate = rec;
  // Bound evidence follows the new fingerprint (a new freeze supersedes old evidence).
  for (const g of i.ledger.gates) for (const e of g.evidence) if (e.candidate) e.candidate = rec.fingerprint;
  (i.preview as { candidate: string }).candidate = rec.fingerprint;
  for (const iss of (i.preview as { issues: { retest: { candidate: string } | null }[] }).issues)
    if (iss.retest) iss.retest.candidate = rec.fingerprint;
  i.qualification = [qualificationReport(RC, rec.platform.commit)];
  return approve(i);
}
const cand = (i: DecisionInputs): CandidateFreeze => i.candidate as CandidateFreeze;
const serverDigest = (c: CandidateFreeze): string => {
  const a = c.artifacts.find((x) => x.id === 'image-server')!;
  return a.state === 'built' ? a.checksum : '';
};

describe('a candidate frozen on a published pre-release', () => {
  test('is valid and frozen without the stable tag existing; the stable tag is not a ref it verifies', () => {
    const c = cand(rcFrozen());
    expect(validateCandidate(c)).toEqual([]);
    expect(frozenProblems(c)).toEqual([]);
    const refs = recordRefs(c).map((r) => r.ref);
    expect(refs).toContain(`try-hola/hola:${RC}`);
    expect(refs).not.toContain('try-hola/hola:cli-v0.11.0');
    // The pre-release's own image tags must name the frozen digests.
    expect(recordRefs(c)).toContainEqual({
      ref: 'ghcr.io/try-hola/server:0.11.0-rc.24',
      kind: 'digest',
      expect: serverDigest(c),
    });
  });

  test('the decision is GO with a QUALIFIED report for the pre-release tag and the frozen commit', () => {
    const d = decide(rcFrozen());
    expect(d.reasons).toEqual([]);
    expect(d.qualification.reports[0]!.why).toContain(RC);
  });

  test('a report for the stable tag does not count for a pre-release-frozen candidate', () => {
    const i = rcFrozen();
    expect(reportCounts(qualificationReport('cli-v0.11.0', cand(i).platform.commit).report, cand(i))).toMatchObject({
      counted: false,
    });
  });

  test('a report for another pre-release, or another commit, does not count', () => {
    const c = cand(rcFrozen());
    expect(reportCounts(qualificationReport('cli-v0.11.0-rc.23', c.platform.commit).report, c).counted).toBe(false);
    const other = reportCounts(qualificationReport(RC, 'c'.repeat(40)).report, c);
    expect(other.counted).toBe(false);
    expect(other.why).toContain('commit');
  });

  test('a report that records the frozen artifact digests counts; one digest off does not', () => {
    const c = cand(rcFrozen());
    const withArtifacts = (digest: string) => {
      const q = qualificationReport(RC, c.platform.commit).report as { candidate: Record<string, unknown> };
      q.candidate.artifacts = { 'image-server': digest };
      return q;
    };
    expect(reportCounts(withArtifacts(serverDigest(c)), c).counted).toBe(true);
    const off = reportCounts(withArtifacts(`sha256:${'e'.repeat(64)}`), c);
    expect(off.counted).toBe(false);
    expect(off.why).toContain('image-server');
    const unknown = qualificationReport(RC, c.platform.commit).report as { candidate: Record<string, unknown> };
    unknown.candidate.artifacts = { 'not-an-artifact': serverDigest(c) };
    expect(reportCounts(unknown, c).counted).toBe(false);
  });

  test('a mismatched report leaves the decision NO-GO', () => {
    const i = rcFrozen();
    i.qualification = [qualificationReport(RC, 'c'.repeat(40))];
    expect(rulesOf(decide(approve(i)))).toContain('no-qualified-report');
  });

  test('a pre-release tag whose verification is not present keeps the candidate unfrozen', () => {
    const i = rcFrozen();
    const c = cand(i);
    c.verification!.refs.find((r) => r.ref === `try-hola/hola:${RC}`)!.result = 'missing';
    expect(frozenProblems(c).join()).toContain(RC);
    expect(rulesOf(decide(approve(i)))).toContain('candidate-not-frozen');
  });

  test('buildTag must be a pre-release of the chosen version', () => {
    const c = cand(rcFrozen());
    const bad = (buildTag: string, version: string | null = c.version) =>
      validateCandidate(
        withFingerprint({
          ...c,
          buildTag,
          version,
          tagToBe: version ? `cli-v${version}` : null,
          ...(version ? {} : { tagReason: 'x' }),
          verification: null,
        }),
      );
    expect(bad('cli-v0.11.0').map((v) => v.rule)).toContain('tag');
    expect(bad('cli-v0.12.0-rc.1').map((v) => v.rule)).toContain('tag');
    expect(bad(RC, null).map((v) => v.rule)).toContain('tag');
    expect(bad('cli-v0.11.0-rc.2')).toEqual([]);
  });

  test('the public-beta documents may name the frozen pre-release outside the block', () => {
    const c = cand(rcFrozen());
    expect(bodyDisagreements(`Qualified as ${RC} (version 0.11.0-rc.24), released as cli-v0.11.0.`, c)).toEqual([]);
    expect(bodyDisagreements('Qualified as cli-v0.11.0-rc.23.', c).length).toBe(1);
  });
});
