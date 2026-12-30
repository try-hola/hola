/**
 * The release/announcement split (docs/release/decisions.json) and the pre-release-frozen
 * candidate that breaks the tag-before-GO circle. Each test breaks one thing in the GO fixture.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { withFingerprint } from './fixtures/candidate';
import { approve, evidence, fixtureScopes, goInputs, qualificationReport } from './fixtures/decision/load';
import { bodyDisagreements } from '../decision/block';
import { decide, reportCounts } from '../decision/decide';
import { inputFingerprint } from '../decision/inputs';
import { renderMarkdown } from '../decision/render';
import { resolveScope, validateScopes } from '../decision/scope';
import type { DecisionName, DecisionsFile } from '../decision/scope';
import type { DecisionInputs, GoNoGo } from '../decision/types';
import { recordRefs } from '../candidate/types';
import type { CandidateFreeze } from '../candidate/types';
import { frozenProblems, validateCandidate } from '../candidate/validate';
import type { Gate, Ledger, Task } from '../ledger/types';

const root = resolve(import.meta.dir, '../../../..');
const go = (): DecisionInputs => structuredClone(goInputs());
const gate = (i: DecisionInputs, id: string): Gate => i.ledger.gates.find((g) => g.id === id)!;
const task = (i: DecisionInputs, id: string): Task => i.ledger.tasks.find((t) => t.id === id)!;
const req = (i: DecisionInputs, id: string) => i.ledger.requirements!.find((r) => r.id === id)!;
const scopes = (i: DecisionInputs): DecisionsFile => i.scopes as DecisionsFile;
const rulesOf = (d: GoNoGo): string[] => [...new Set(d.reasons.map((r) => r.rule))];
/** Break one thing, re-approve both decisions, decide both. */
const both = (mutate: (i: DecisionInputs) => void): Record<DecisionName, GoNoGo> => {
  const i = go();
  mutate(i);
  const a = approve(i);
  return { release: decide(a, 'release'), announcement: decide(a, 'announcement') };
};

describe('split: gates moved to the announcement do not block the release', () => {
  for (const id of ['G01', 'G10', 'G11']) {
    test(`${id} not Verified: release GO, announcement NO-GO naming ${id}`, () => {
      const d = both((i) => void (gate(i, id).status = 'In progress'));
      expect(d.release.decision).toBe('GO');
      expect(d.release.gates.some((g) => g.id === id)).toBe(false);
      expect(d.release.scope.elsewhere).toContain(id);
      expect(d.announcement.decision).toBe('NO-GO');
      expect(d.announcement.reasons).toContainEqual(expect.objectContaining({ gate: id, rule: 'gate-not-verified' }));
    });
  }

  test('an unauthorized preview blocks only the announcement', () => {
    const d = both((i) => {
      const p = i.preview as { authorization: unknown; participants: unknown[]; issues: unknown[]; candidate: unknown };
      p.authorization = null;
      p.participants = [];
      p.issues = [];
      p.candidate = null;
    });
    expect(d.release.decision).toBe('GO');
    expect(rulesOf(d.release).some((r) => r.startsWith('preview-'))).toBe(false);
    expect(rulesOf(d.announcement)).toContain('preview-not-authorized');
  });

  test('a gate kept on the release still blocks both decisions', () => {
    const d = both((i) => void (gate(i, 'G02').status = 'In progress'));
    expect(d.release.decision).toBe('NO-GO');
    expect(d.announcement.decision).toBe('NO-GO');
    for (const r of [d.release, d.announcement])
      expect(r.reasons).toContainEqual(expect.objectContaining({ gate: 'G02', rule: 'gate-not-verified' }));
  });

  test('no qualification report blocks both (G02 is on the release)', () => {
    const d = both((i) => void (i.qualification = []));
    expect(rulesOf(d.release)).toContain('no-qualified-report');
    expect(rulesOf(d.announcement)).toContain('no-qualified-report');
  });
});

describe('split: supported MCP (R01) is needed by the announcement only', () => {
  test('R01 not Verified: release GO, announcement NO-GO', () => {
    const d = both((i) => {
      req(i, 'R01').status = 'In progress';
      req(i, 'R01').evidence = [];
      req(i, 'R01').blockers = [
        { what: 'MCP is experimental', removableBy: 'Owner decides', since: '2026-12-30', open: true },
      ];
    });
    expect(d.release.decision).toBe('GO');
    expect(d.release.requirements).toEqual([]);
    expect(d.announcement.decision).toBe('NO-GO');
    expect(rulesOf(d.announcement)).toEqual(
      expect.arrayContaining(['requirement-not-met', 'requirement-missing-candidate-evidence']),
    );
    expect(d.announcement.requirements[0]).toMatchObject({ id: 'R01', passed: false });
  });

  test('R01 evidence for another candidate does not count', () => {
    const d = both((i) => void (req(i, 'R01').evidence = [evidence('d'.repeat(64))]));
    expect(d.release.decision).toBe('GO');
    expect(d.announcement.reasons).toContainEqual(
      expect.objectContaining({ gate: 'R01', rule: 'requirement-missing-candidate-evidence' }),
    );
  });

  test('R01 missing from the ledger blocks the announcement (and the split is invalid)', () => {
    const d = both((i) => void (i.ledger.requirements = []));
    expect(d.announcement.reasons).toContainEqual(
      expect.objectContaining({ gate: 'R01', rule: 'requirement-not-met' }),
    );
    expect(rulesOf(d.announcement)).toContain('scope-invalid');
  });
});

describe('split: critical and high items block both decisions and cannot be deferred', () => {
  test('an open high-risk task blocks the release and therefore the announcement', () => {
    const d = both((i) => void (task(i, '01').status = 'In progress'));
    for (const r of [d.release, d.announcement]) {
      expect(r.decision).toBe('NO-GO');
      expect(r.reasons).toContainEqual(expect.objectContaining({ gate: 'G03', rule: 'gate-linked-task-open' }));
    }
  });

  test('deferring a high-risk task is a ledger violation on both decisions', () => {
    const d = both((i) => {
      const t = task(i, '07');
      t.status = 'Deferred';
      t.deferral = { reason: 'schedule', approvedBy: 'owner', approvedOn: '2026-12-30' };
    });
    expect(rulesOf(d.release)).toContain('ledger-invalid');
    expect(rulesOf(d.announcement)).toContain('ledger-invalid');
  });

  test('moving a high-risk gate to the announcement is refused, and the release fails closed', () => {
    const d = both((i) => {
      const s = scopes(i);
      s.decisions.release.gates = s.decisions.release.gates.filter((g) => g !== 'G03');
      s.decisions.announcement.gates.push('G03');
      gate(i, 'G03').status = 'In progress';
    });
    for (const r of [d.release, d.announcement]) {
      expect(r.decision).toBe('NO-GO');
      expect(r.reasons).toContainEqual(expect.objectContaining({ rule: 'scope-invalid' }));
      // Fails closed: with an invalid split the release still needs G03.
      expect(r.reasons).toContainEqual(expect.objectContaining({ gate: 'G03', rule: 'gate-not-verified' }));
    }
  });

  test('a gate with no risk of its own that links a high-risk task cannot leave the release either', () => {
    const i = go();
    const s = scopes(i);
    s.decisions.release.gates = s.decisions.release.gates.filter((g) => g !== 'G08');
    s.decisions.announcement.gates.push('G08');
    const v = validateScopes(s, i.ledger);
    expect(v.map((x) => x.rule)).toContain('high-risk-outside-release');
    expect(v.map((x) => x.message).join('\n')).toContain('task 07');
  });

  test('a high-risk requirement cannot sit on the announcement', () => {
    const i = go();
    req(i, 'R01').risk = { class: 'security', severity: 'critical', issues: ['hola#1'] };
    expect(validateScopes(i.scopes, i.ledger).map((x) => x.rule)).toContain('high-risk-outside-release');
  });

  test('a gate with no high-risk link moves with a one-line edit', () => {
    const i = go();
    const s = scopes(i);
    s.decisions.release.gates = s.decisions.release.gates.filter((g) => g !== 'G12');
    s.decisions.announcement.gates.push('G12');
    expect(validateScopes(s, i.ledger)).toEqual([]);
    gate(i, 'G12').status = 'In progress';
    const a = approve(i);
    expect(decide(a, 'release').decision).toBe('GO');
    expect(decide(a, 'announcement').reasons).toContainEqual(
      expect.objectContaining({ gate: 'G12', rule: 'gate-not-verified' }),
    );
  });
});

describe('split: the decisions file', () => {
  const rulesFor = (mutate: (s: DecisionsFile) => void, ledger?: Ledger): string[] => {
    const i = go();
    mutate(scopes(i));
    return validateScopes(i.scopes, ledger ?? i.ledger).map((v) => v.rule);
  };
  test('the fixture split is valid and resolves the announcement as a superset of the release', () => {
    const i = go();
    expect(validateScopes(i.scopes, i.ledger)).toEqual([]);
    const rel = resolveScope(i.scopes, i.ledger, 'release').scope;
    const ann = resolveScope(i.scopes, i.ledger, 'announcement').scope;
    for (const g of rel.gates) expect(ann.gates).toContain(g);
    expect(ann.gates.length).toBe(12);
    expect(ann.requirements).toEqual(['R01']);
    expect(ann.elsewhere).toEqual([]);
    expect(rel.elsewhere).toEqual(['G01', 'G10', 'G11']);
  });
  test('a gate on no decision, a gate on both, and an unknown gate are refused', () => {
    expect(rulesFor((s) => void (s.decisions.announcement.gates = ['G10', 'G11']))).toContain('gate-ids');
    expect(rulesFor((s) => void s.decisions.announcement.gates.push('G02'))).toContain('gate-ids');
    expect(rulesFor((s) => void s.decisions.release.gates.push('G99'))).toContain('gate-ids');
  });
  test('a missing placement reason, an unknown requirement and a bad shape are refused', () => {
    expect(rulesFor((s) => void delete s.placement.G05)).toContain('gate-ids');
    expect(rulesFor((s) => void s.decisions.announcement.requirements.push('R09'))).toContain('requirement-ids');
    expect(rulesFor((s) => void ((s.decisions.announcement as { includes?: string }).includes = undefined))).toContain(
      'shape',
    );
    expect(validateScopes({ nonsense: true }, null).map((v) => v.rule)).toContain('shape');
  });
  test('an invalid split fails closed: every gate and requirement applies to the release', () => {
    const i = go();
    i.scopes = { nonsense: true };
    gate(i, 'G10').status = 'In progress';
    const d = decide(approve(i), 'release');
    expect(d.gates.length).toBe(12);
    expect(d.requirements.map((r) => r.id)).toEqual(['R01']);
    expect(rulesOf(d)).toEqual(expect.arrayContaining(['scope-invalid', 'gate-not-verified']));
  });
});

describe('split: approvals are per decision', () => {
  test('the two input fingerprints differ, so one approval cannot stand for the other', () => {
    const i = go();
    expect(inputFingerprint(i, 'release')).not.toBe(inputFingerprint(i, 'announcement'));
    i.announcementApproval = structuredClone(i.approval);
    expect(decide(i, 'announcement').approval.state).toBe('stale');
    expect(decide(i, 'release').approval.state).toBe('matches');
  });
  test('an absent announcement approval blocks only the announcement', () => {
    const i = go();
    i.announcementApproval = { schemaVersion: 1, approval: null };
    expect(decide(i, 'release').decision).toBe('GO');
    const d = decide(i, 'announcement');
    expect(rulesOf(d)).toEqual(['approval-absent']);
    expect(d.reasons[0]!.message).toContain('announce-approval.json');
  });
  test('moving a gate between decisions makes both approvals stale', () => {
    const i = go();
    const s = scopes(i);
    s.decisions.release.gates = s.decisions.release.gates.filter((g) => g !== 'G12');
    s.decisions.announcement.gates.push('G12');
    expect(decide(i, 'release').approval.state).toBe('stale');
    expect(decide(i, 'announcement').approval.state).toBe('stale');
  });
  test('the reports say which decision they are and point at the other', () => {
    const i = go();
    const rel = renderMarkdown(decide(i, 'release'), i.candidate);
    const ann = renderMarkdown(decide(i, 'announcement'), i.candidate);
    expect(rel.split('\n')[0]).toBe('# Go/no-go report');
    expect(ann.split('\n')[0]).toBe('# Announcement go/no-go report');
    expect(rel).toContain(
      'Gates G01, G10, G11 are decided by the announcement decision ([ANNOUNCE_GO_NO_GO.md](ANNOUNCE_GO_NO_GO.md))',
    );
    expect(rel).toContain('Not a condition of this decision: the preview is G10');
    expect(ann).toContain('## Requirements');
    expect(ann).toContain('## Proposals (not decisions)');
    expect(ann).toContain('docs/release/announce-approval.json');
  });
});

// ---------------------------------------------------------------------------------------------
// The circle: the stable tag cannot exist before GO, so the candidate is frozen on a pre-release.

const RC = 'cli-v0.11.0-rc.24';
/** The GO fixture, with the candidate frozen on the published pre-release RC. */
function rcFrozen(): DecisionInputs {
  const i = go();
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
  for (const r of i.ledger.requirements ?? [])
    for (const e of r.evidence) if (e.candidate) e.candidate = rec.fingerprint;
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

describe('circularity fix: a candidate frozen on a published pre-release', () => {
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

  test('both decisions are GO with a QUALIFIED report for the pre-release tag and the frozen commit', () => {
    const i = rcFrozen();
    expect(decide(i, 'release').reasons).toEqual([]);
    expect(decide(i, 'announcement').reasons).toEqual([]);
    expect(decide(i, 'release').qualification.reports[0]!.why).toContain(RC);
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

  test('a mismatched report leaves both decisions NO-GO', () => {
    const i = rcFrozen();
    i.qualification = [qualificationReport(RC, 'c'.repeat(40))];
    const a = approve(i);
    expect(rulesOf(decide(a, 'release'))).toContain('no-qualified-report');
    expect(rulesOf(decide(a, 'announcement'))).toContain('no-qualified-report');
  });

  test('a pre-release tag whose verification is not present keeps the candidate unfrozen', () => {
    const i = rcFrozen();
    const c = cand(i);
    c.verification!.refs.find((r) => r.ref === `try-hola/hola:${RC}`)!.result = 'missing';
    expect(frozenProblems(c).join()).toContain(RC);
    expect(rulesOf(decide(approve(i), 'release'))).toContain('candidate-not-frozen');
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

describe('committed docs/release/decisions.json', () => {
  const committed = (): DecisionsFile =>
    JSON.parse(readFileSync(join(root, 'docs/release/decisions.json'), 'utf8')) as DecisionsFile;
  test('keeps the owner-decided placement: G02 to G06 and G08 on the release; G10, G11 and supported MCP on the announcement', () => {
    const f = committed();
    for (const g of ['G02', 'G03', 'G04', 'G05', 'G06', 'G08']) expect(f.decisions.release.gates).toContain(g);
    for (const g of ['G10', 'G11']) expect(f.decisions.announcement.gates).toContain(g);
    expect(f.decisions.announcement.requirements).toEqual(['R01']);
    expect(f.decisions.announcement.includes).toBe('release');
  });
  test('marks the undecided placements and plans as proposals', () => {
    const f = committed();
    for (const g of ['G01', 'G07', 'G09', 'G12']) expect(f.placement[g]).toMatch(/^Proposal: /);
    for (const g of ['G02', 'G03', 'G04', 'G05', 'G06', 'G08', 'G10', 'G11'])
      expect(f.placement[g]).toMatch(/^Owner decision: /);
    expect(
      f.proposals.some((p) => /MCP ships as a supported feature in 0\.12\.0/.test(p) && /not decided/.test(p)),
    ).toBe(true);
    expect(f.proposals.some((p) => /5 to 10 person/.test(p) && /not decided/.test(p))).toBe(true);
  });
  test('is the same shape as the fixture split', () => {
    const f = committed();
    const x = fixtureScopes();
    expect(f.decisions.release.gates).toEqual(x.decisions.release.gates);
    expect(f.decisions.announcement.gates).toEqual(x.decisions.announcement.gates);
  });
});
