import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { withFingerprint } from './fixtures/candidate';
import { approve, evidence, goInputs, participant, qualificationReport, writeDir } from './fixtures/decision/load';
import { validateSchema } from './fixtures/schema';
import type { CandidateFreeze } from '../candidate/types';
import { decide } from '../decision/decide';
import { inputFingerprint, validateApproval } from '../decision/inputs';
import { renderJson, renderMarkdown } from '../decision/render';
import { CANDIDATE_BOUND_GATES } from '../decision/types';
import type { DecisionInputs, GoNoGo } from '../decision/types';
import type { Gate, Task } from '../ledger/types';
import type { PreviewOutcomes } from '../preview/types';

const root = resolve(import.meta.dir, '../../../..');
const go = (): DecisionInputs => structuredClone(goInputs());
const gate = (i: DecisionInputs, id: string): Gate => i.ledger.gates.find((g) => g.id === id)!;
const task = (i: DecisionInputs, id: string): Task => i.ledger.tasks.find((t) => t.id === id)!;
const cand = (i: DecisionInputs): CandidateFreeze => i.candidate as CandidateFreeze;
/** A re-approved NO-GO probe: break one thing, re-approve, so the approval is never the reason. */
const rulesOf = (d: GoNoGo): string[] => [...new Set(d.reasons.map((r) => r.rule))];
const breaks = (mutate: (i: DecisionInputs) => void): GoNoGo => {
  const i = go();
  mutate(i);
  // The announcement needs every gate the release needs plus its own: the strictest probe.
  return decide(approve(i), 'announcement');
};
const refresh = (i: DecisionInputs, mutate: (c: CandidateFreeze) => void): void => {
  const c = cand(i);
  mutate(c);
  // Keep verification coverage and the fingerprint-bound evidence consistent unless the test breaks them.
  i.candidate = withFingerprint(c);
};

describe('decide: the GO fixture', () => {
  test('is GO with no reasons, every gate passed', () => {
    const d = decide(go(), 'announcement');
    expect(d.reasons).toEqual([]);
    expect(d.decision).toBe('GO');
    expect(d.gates.length).toBe(12);
    expect(d.gates.every((g) => g.passed)).toBe(true);
    expect(d.requirements.map((r) => [r.id, r.passed])).toEqual([['R01', true]]);
    expect(d.candidate.frozen).toBe(true);
    expect(d.approval.state).toBe('matches');
    expect(d.preview.outcomes).not.toBe('none yet');
  });
  test('the release decision is GO too, over its own nine gates and no requirement', () => {
    const d = decide(go(), 'release');
    expect(d.reasons).toEqual([]);
    expect(d.decision).toBe('GO');
    expect(d.gates.map((g) => g.id)).toEqual(['G02', 'G03', 'G04', 'G05', 'G06', 'G07', 'G08', 'G09', 'G12']);
    expect(d.requirements).toEqual([]);
    expect(d.approval.state).toBe('matches');
  });
});

describe('decide: gates', () => {
  test('a gate that is not Verified is NO-GO, naming the gate', () => {
    const d = breaks((i) => void (gate(i, 'G01').status = 'In progress'));
    expect(d.decision).toBe('NO-GO');
    expect(d.reasons).toContainEqual(expect.objectContaining({ gate: 'G01', rule: 'gate-not-verified' }));
    expect(d.gates.find((g) => g.id === 'G01')!.passed).toBe(false);
  });

  test('a Deferred gate is not passed', () => {
    const d = breaks((i) => {
      const g = gate(i, 'G12');
      g.status = 'Deferred';
      g.deferral = { reason: 'owner decision', approvedBy: 'owner', approvedOn: '2026-12-20' };
    });
    expect(d.reasons).toContainEqual(expect.objectContaining({ gate: 'G12', rule: 'gate-not-verified' }));
  });

  for (const result of ['blocked', 'skip', 'fail'] as const) {
    test(`a gate whose only evidence is ${result} is not passed`, () => {
      const d = breaks((i) => {
        const g = gate(i, 'G01');
        g.status = 'In progress';
        g.evidence = [{ ...evidence(), result }];
      });
      expect(d.reasons).toContainEqual(expect.objectContaining({ gate: 'G01', rule: 'gate-not-verified' }));
      expect(d.gates.find((g) => g.id === 'G01')!.evidence[0]!.counts).toBe(false);
    });
  }

  test('a Verified gate with no complete passing evidence is not passed (and the ledger is invalid)', () => {
    const d = breaks((i) => void (gate(i, 'G01').evidence = [{ ...evidence(), result: 'blocked' }]));
    expect(rulesOf(d)).toEqual(expect.arrayContaining(['gate-not-verified', 'ledger-invalid']));
  });

  test('a gate with passing evidence and an open blocker is not passed', () => {
    const d = breaks(
      (i) =>
        void gate(i, 'G01').blockers.push({
          what: 'owner decision outstanding',
          removableBy: 'owner',
          since: '2026-12-20',
          open: true,
        }),
    );
    const g = d.gates.find((x) => x.id === 'G01')!;
    expect(g.passed).toBe(false);
    expect(g.openBlockers.length).toBe(1);
    expect(d.reasons).toContainEqual(expect.objectContaining({ gate: 'G01', rule: 'gate-not-verified' }));
  });

  test('a Verified gate with an open linked task is NO-GO', () => {
    const d = breaks((i) => void (task(i, '16').status = 'In progress'));
    expect(d.reasons).toContainEqual(expect.objectContaining({ gate: 'G01', rule: 'gate-linked-task-open' }));
    expect(d.gates.find((g) => g.id === 'G01')!.openTasks).toEqual(['16']);
  });

  test('a validly Deferred linked task does not block a gate', () => {
    const d = breaks((i) => {
      const t = task(i, '16');
      t.status = 'Deferred';
      t.deferral = { reason: 'owner decision', approvedBy: 'owner', approvedOn: '2026-12-20' };
    });
    expect(rulesOf(d)).not.toContain('gate-linked-task-open');
  });

  test('unlinking a task on both sides of the ledger does not hide it from its catalogue gate', () => {
    const d = breaks((i) => {
      const t = task(i, '16');
      t.status = 'In progress';
      t.gates = [];
      gate(i, 'G01').tasks = gate(i, 'G01').tasks.filter((x) => x !== '16');
    });
    expect(d.reasons).toContainEqual(expect.objectContaining({ gate: 'G01', rule: 'gate-linked-task-open' }));
    expect(d.decision).toBe('NO-GO');
  });

  for (const id of CANDIDATE_BOUND_GATES) {
    test(`${id}: evidence for an old fingerprint does not count`, () => {
      const d = breaks((i) => void (gate(i, id).evidence = [evidence('d'.repeat(64))]));
      expect(d.reasons).toContainEqual(expect.objectContaining({ gate: id, rule: 'gate-missing-candidate-evidence' }));
      expect(d.gates.find((g) => g.id === id)!.passed).toBe(false);
    });
    test(`${id}: evidence with no fingerprint does not count`, () => {
      const d = breaks((i) => void (gate(i, id).evidence = [evidence()]));
      expect(d.reasons).toContainEqual(expect.objectContaining({ gate: id, rule: 'gate-missing-candidate-evidence' }));
    });
  }

  test('a non-bound gate is unaffected by fingerprints', () => {
    const d = breaks((i) => void (gate(i, 'G01').evidence = [evidence('d'.repeat(64))]));
    expect(d.decision).toBe('GO');
    const d2 = breaks((i) => void (gate(i, 'G12').evidence = [evidence()]));
    expect(d2.decision).toBe('GO');
  });

  test('changing the candidate supersedes bound evidence', () => {
    const d = breaks((i) => refresh(i, (c) => void (c.platform.commit = 'e'.repeat(40))));
    // The fixture's verification still names the old commit, so the record is invalid; bound evidence cannot count either way.
    expect(rulesOf(d)).toContain('gate-missing-candidate-evidence');
  });
});

describe('decide: the candidate record', () => {
  const unfrozen: Array<[string, (i: DecisionInputs) => void]> = [
    [
      'tagToBe null',
      (i) =>
        void (i.candidate = withFingerprint({ ...cand(i), version: null, tagToBe: null, tagReason: 'not chosen' })),
    ],
    [
      'a notBuilt artifact',
      (i) =>
        refresh(i, (c) => void (c.artifacts[0] = { id: c.artifacts[0]!.id, state: 'notBuilt', reason: 'not built' })),
    ],
    [
      'a null digest',
      (i) =>
        refresh(i, (c) => {
          c.catalog.bundles[0]!.digest = null;
          c.catalog.bundles[0]!.digestReason = 'not resolved';
        }),
    ],
    ['a missing ref', (i) => void (cand(i).verification!.refs[0]!.result = 'missing')],
    ['an unverified ref', (i) => void (cand(i).verification!.refs[0]!.result = 'unverified')],
    ['verification null', (i) => void (cand(i).verification = null)],
    ['an invalid record (wrong fingerprint)', (i) => void (cand(i).fingerprint = 'a'.repeat(64))],
    ['a malformed record', (i) => void (i.candidate = { nonsense: true })],
  ];
  for (const [what, mutate] of unfrozen) {
    test(`${what} is candidate-not-frozen`, () => {
      const d = breaks(mutate);
      expect(d.decision).toBe('NO-GO');
      expect(rulesOf(d)).toContain('candidate-not-frozen');
      expect(d.candidate.frozen).toBe(false);
      expect(d.candidate.problems.length).toBeGreaterThan(0);
    });
  }
});

describe('decide: qualification reports', () => {
  const reportCase = (mutate: (r: Record<string, unknown>) => void) =>
    breaks((i) => {
      const q = qualificationReport(cand(i).tagToBe!, cand(i).platform.commit);
      mutate(q.report as Record<string, unknown>);
      i.qualification = [q];
    });

  test('no report is NO-GO with no-qualified-report', () => {
    const d = breaks((i) => void (i.qualification = []));
    expect(rulesOf(d)).toContain('no-qualified-report');
    expect(d.qualification.reports).toEqual([]);
  });
  test('a NOT QUALIFIED report does not count', () => {
    const d = reportCase((r) => void (r.verdict = 'NOT QUALIFIED'));
    expect(rulesOf(d)).toContain('no-qualified-report');
    expect(d.qualification.reports[0]).toMatchObject({ counted: false, verdict: 'NOT QUALIFIED' });
    expect(d.qualification.reports[0]!.why.length).toBeGreaterThan(0);
  });
  test('a dry-run template report does not count', () => {
    const d = reportCase((r) => void ((r.host as Record<string, unknown>).templateId = 'dry-run'));
    expect(rulesOf(d)).toContain('no-qualified-report');
    expect(d.qualification.reports[0]!.why).toContain('dry-run');
  });
  test('a report for another tag does not count', () => {
    const d = reportCase((r) => void ((r.candidate as Record<string, unknown>).ref = 'cli-v0.9.9'));
    expect(rulesOf(d)).toContain('no-qualified-report');
    expect(d.qualification.reports[0]!.counted).toBe(false);
  });
  test('a report for another sha does not count', () => {
    const d = reportCase((r) => void ((r.candidate as Record<string, unknown>).sha = '1234567'));
    expect(rulesOf(d)).toContain('no-qualified-report');
  });
  test('a short sha prefix of the platform commit counts', () => {
    const d = reportCase((r) => void ((r.candidate as Record<string, unknown>).sha = 'a'.repeat(7)));
    expect(rulesOf(d)).not.toContain('no-qualified-report');
    expect(d.qualification.reports[0]!.counted).toBe(true);
  });
});

describe('decide: the external preview', () => {
  const preview = (i: DecisionInputs): PreviewOutcomes => i.preview as PreviewOutcomes;
  test('not authorized', () => {
    const d = breaks((i) => {
      preview(i).authorization = null;
      preview(i).participants = [];
      preview(i).issues = [];
      preview(i).candidate = null;
    });
    expect(rulesOf(d)).toContain('preview-not-authorized');
    expect(d.preview.outcomes).toBe('none yet');
  });
  test('four participants is too few', () => {
    const d = breaks((i) => void preview(i).participants.pop());
    expect(rulesOf(d)).toContain('preview-too-few');
  });
  test('a withdrawn participant does not count toward the minimum', () => {
    const d = breaks((i) => {
      preview(i).participants[0] = {
        ...participant(1),
        consent: { given: '2026-12-20', withdrawn: '2026-12-21' },
        steps: {
          install: 'not-attempted',
          firstApp: 'not-attempted',
          update: 'not-attempted',
          backup: 'not-attempted',
        },
      };
    });
    expect(rulesOf(d)).toContain('preview-too-few');
  });
  test('participants who never attempted an install do not count toward the minimum', () => {
    const d = breaks((i) => {
      preview(i).participants[0] = {
        ...participant(1),
        steps: {
          install: 'not-attempted',
          firstApp: 'not-attempted',
          update: 'not-attempted',
          backup: 'not-attempted',
        },
      };
    });
    expect(rulesOf(d)).toEqual(['preview-too-few']);
  });
  test('outcomes recorded against another candidate do not count (FR-003)', () => {
    const d = breaks((i) => {
      const p = preview(i);
      p.candidate = 'd'.repeat(64);
    });
    expect(rulesOf(d)).toEqual(['preview-stale-candidate']);
    expect(d.decision).toBe('NO-GO');
  });
  test('a new candidate supersedes the preview that ran on the old one', () => {
    const d = breaks((i) => refresh(i, (c) => void (c.frozenOn = '2026-12-16')));
    expect(rulesOf(d)).toContain('preview-stale-candidate');
  });
  test('five participants with an open critical issue', () => {
    const d = breaks((i) => void (preview(i).issues[0]!.retest = null));
    expect(rulesOf(d)).toContain('preview-critical-unretested');
    expect(d.preview.openCritical).toEqual(['PV-001']);
  });
  test('a failed critical retest', () => {
    const d = breaks((i) => void (preview(i).issues[0]!.retest!.result = 'fail'));
    expect(rulesOf(d)).toContain('preview-critical-unretested');
  });
  test('a critical retest on a different fingerprint', () => {
    const d = breaks((i) => void (preview(i).issues[0]!.retest!.candidate = 'd'.repeat(64)));
    expect(rulesOf(d)).toContain('preview-critical-unretested');
  });
  test('a major issue without a retest does not block', () => {
    const d = breaks((i) => void (preview(i).issues[0]!.severity = 'major'));
    expect(d.decision).toBe('GO');
  });
  test('an invalid preview record is treated as not authorized', () => {
    const d = breaks((i) => void (i.preview = { nonsense: true }));
    expect(rulesOf(d)).toContain('preview-not-authorized');
  });
});

describe('decide: ledger validity and approval', () => {
  test('a high-risk deferral makes the ledger invalid', () => {
    const d = breaks((i) => {
      const t = task(i, '01');
      t.status = 'Deferred';
      t.deferral = { reason: 'schedule', approvedBy: 'owner', approvedOn: '2026-12-20' };
    });
    expect(rulesOf(d)).toContain('ledger-invalid');
  });
  test('approval absent', () => {
    const i = go();
    i.approval = { schemaVersion: 1, approval: null };
    const d = decide(i, 'release');
    expect(rulesOf(d)).toEqual(['approval-absent']);
    expect(d.decision).toBe('NO-GO');
    expect(d.approval.state).toBe('absent');
  });
  test('approval with a decision other than GO', () => {
    const i = go();
    (i.approval as { approval: Record<string, unknown> }).approval.decision = 'NO-GO';
    const d = decide(i, 'release');
    expect(rulesOf(d)).toEqual(['approval-not-go']);
    expect(d.approval.state).toBe('not-go');
  });
  test('an approval without an approver or date is no approval', () => {
    const i = go();
    (i.approval as { approval: Record<string, unknown> }).approval.approvedBy = '';
    const d = decide(i, 'release');
    expect(rulesOf(d)).toEqual(['approval-absent']);
    expect(d.decision).toBe('NO-GO');
  });
  test('approval with a mismatched input fingerprint is stale', () => {
    const i = go();
    (i.approval as { approval: Record<string, unknown> }).approval.inputFingerprint = 'b'.repeat(64);
    const d = decide(i, 'release');
    expect(rulesOf(d)).toEqual(['approval-stale']);
    expect(d.approval.state).toBe('stale');
  });
  test('changing the ledger after approval makes the approval stale', () => {
    const i = go();
    task(i, '18').notes = 'edited after approval';
    expect(decide(i, 'release').approval.state).toBe('stale');
    expect(decide(i, 'announcement').approval.state).toBe('stale');
  });
  test('the approval request names the fingerprint only when everything else is met', () => {
    const i = go();
    i.approval = { schemaVersion: 1, approval: null };
    const ready = decide(i, 'release');
    expect(ready.approval.request).toContain(ready.inputFingerprint);
    gate(i, 'G02').status = 'In progress';
    expect(decide(i, 'release').approval.request).toContain('Not ready for approval');
  });
});

describe('decide: determinism and shape', () => {
  const shuffled = (i: DecisionInputs): DecisionInputs => {
    const c = structuredClone(i);
    c.ledger.tasks.reverse();
    c.ledger.gates.reverse();
    for (const t of [...c.ledger.tasks, ...c.ledger.gates]) {
      t.evidence.reverse();
      t.blockers.reverse();
    }
    c.qualification.reverse();
    return c;
  };

  test('rendering twice is byte-identical', () => {
    const i = go();
    for (const name of ['release', 'announcement'] as const) {
      const a = decide(i, name);
      expect(renderJson(a)).toBe(renderJson(decide(structuredClone(i), name)));
      expect(renderMarkdown(a, i.candidate)).toBe(renderMarkdown(decide(structuredClone(i), name), i.candidate));
    }
  });

  test('a shuffled clone gives identical decision, reports and markdown (ledger array order is not semantic)', () => {
    const i = go();
    i.ledger.gates[0]!.status = 'In progress';
    i.ledger.gates[0]!.blockers.push({ what: 'a', removableBy: 'owner', since: '2026-12-20', open: true });
    i.ledger.gates[0]!.blockers.push({ what: 'b', removableBy: 'owner', since: '2026-12-20', open: true });
    const s = shuffled(i);
    const a = decide(i, 'announcement');
    const b = decide(s, 'announcement');
    expect(b).toEqual(a);
    expect(renderJson(b)).toBe(renderJson(a));
    expect(renderMarkdown(b, s.candidate)).toBe(renderMarkdown(a, i.candidate));
  });

  test('reasons are sorted by gate then rule', () => {
    const i = go();
    for (const g of ['G09', 'G03', 'G11']) gate(i, g).status = 'In progress';
    i.qualification = [];
    const d = decide(approve(i), 'announcement');
    const keys = d.reasons.map((r) => `${r.gate ?? ''}\u0000${r.rule}`);
    expect(keys).toEqual([...keys].sort());
    expect(d.reasons[0]!.gate).toBeUndefined();
    expect(d.reasons.map((r) => r.gate).filter(Boolean)).toEqual(['G03', 'G09', 'G11']);
  });

  test('no clock or environment value reaches the output', () => {
    const i = go();
    const original = { tz: process.env.TZ, home: process.env.HOME };
    const a = renderJson(decide(i, 'announcement')) + renderMarkdown(decide(i, 'announcement'), i.candidate);
    process.env.TZ = 'Pacific/Kiritimati';
    process.env.HOME = '/nonexistent-home';
    try {
      const b = renderJson(decide(i, 'announcement')) + renderMarkdown(decide(i, 'announcement'), i.candidate);
      expect(b).toBe(a);
      expect(b).not.toContain('nonexistent-home');
    } finally {
      if (original.tz === undefined) delete process.env.TZ;
      else process.env.TZ = original.tz;
      process.env.HOME = original.home;
    }
  });

  test('go-no-go.json validates against the contract schema, GO and NO-GO', () => {
    const schema = JSON.parse(
      readFileSync(join(root, 'specs/022-release-go-no-go/contracts/go-no-go.schema.json'), 'utf8'),
    ) as Record<string, unknown>;
    for (const name of ['release', 'announcement'] as const) {
      const i = go();
      expect(validateSchema(JSON.parse(renderJson(decide(i, name))), schema)).toEqual([]);
      gate(i, 'G03').status = 'In progress';
      const nogo = JSON.parse(renderJson(decide(approve(i), name))) as unknown;
      expect(validateSchema(nogo, schema)).toEqual([]);
    }
  });

  test('the approval file is excluded from inputFingerprint; the ledger is not', () => {
    const i = go();
    const before = decide(i, 'release').inputFingerprint;
    i.approval = { schemaVersion: 1, approval: null };
    i.announcementApproval = { schemaVersion: 1, approval: null };
    expect(decide(i, 'release').inputFingerprint).toBe(before);
    expect(inputFingerprint(i, 'release')).toBe(before);
    task(i, '18').notes = 'changed';
    expect(decide(i, 'release').inputFingerprint).not.toBe(before);
  });

  test('GO_NO_GO.md opens with the decision and the approval request, in the contract section order', () => {
    const i = go();
    gate(i, 'G02').status = 'In progress';
    const d = decide(approve(i), 'release');
    const md = renderMarkdown(d, i.candidate);
    const lines = md.split('\n');
    expect(lines[0]).toBe('# Go/no-go report');
    expect(md.indexOf('## Decision: NO-GO')).toBeLessThan(md.indexOf('**Approval request:**'));
    expect(md.indexOf('**Approval request:**')).toBeLessThan(md.indexOf('## Candidate\n'));
    const order = [
      '## Candidate\n',
      '## Gates',
      '## Tasks',
      '## Qualification reports',
      '## Catalog',
      '## External preview',
      '## Residual risks',
      '## Owner actions',
      '## Approval',
      '## Candidate record',
    ];
    const idx = order.map((h) => md.indexOf(h));
    expect(idx.every((n) => n >= 0)).toBe(true);
    expect(idx).toEqual([...idx].sort((a, b) => a - b));
    expect(md.trimEnd().endsWith('<!-- candidate:end -->')).toBe(true);
  });

  test('preview with no participants reads "none yet" in the report', () => {
    const i = go();
    i.preview = { schemaVersion: 1, authorization: null, candidate: null, participants: [], issues: [] };
    const md = renderMarkdown(decide(i, 'announcement'), i.candidate);
    expect(md).toContain('Outcomes: none yet.');
  });

  test('owner actions derive from open blockers naming the owner, plus the fixed list', () => {
    const i = go();
    gate(i, 'G01').blockers.push({
      what: 'Waiting on hola#999.',
      removableBy: 'Owner confirms the thing.',
      since: '2026-12-20',
      open: true,
    });
    gate(i, 'G01').blockers.push({
      what: 'Not for the owner',
      removableBy: 'A contributor merges the fix.',
      since: '2026-12-20',
      open: true,
    });
    gate(i, 'G01').blockers.push({ what: 'closed', removableBy: 'Owner did it.', since: '2026-12-20', open: false });
    const actions = decide(i, 'announcement').ownerActions;
    expect(actions).toContainEqual({ action: 'Owner confirms the thing.', anchor: 'hola#999' });
    expect(actions.some((a) => a.action.includes('contributor'))).toBe(false);
    expect(actions.some((a) => a.action === 'Owner did it.')).toBe(false);
    expect(actions.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'Review private Notion drafts: announcement, preview invitation, community post',
        'Website deferred to the get2know.io redesign (prompt 09)',
      ]),
    );
  });

  test('residual risks list every risk-bearing item that is not Verified', () => {
    const i = go();
    task(i, '01').status = 'In progress';
    const d = decide(i, 'release');
    expect(d.residualRisks.map((r) => r.item)).toEqual(['task 01']);
    expect(d.residualRisks[0]).toMatchObject({ status: 'In progress', risk: { class: 'security', severity: 'high' } });
  });
});

describe('approval.json', () => {
  const file = (): unknown => JSON.parse(readFileSync(join(root, 'docs/release/approval.json'), 'utf8'));
  test('the committed approval is null', () => {
    expect(file()).toMatchObject({ schemaVersion: 1, approval: null });
    expect(validateApproval(file())).toEqual([]);
  });
  test('accepts a GO approval and rejects other shapes', () => {
    const ok = {
      schemaVersion: 1,
      approval: { decision: 'GO', approvedBy: 'owner', approvedOn: '2026-12-21', inputFingerprint: 'a'.repeat(64) },
    };
    expect(validateApproval(ok)).toEqual([]);
    const withDecision = (decision: string) => ({ ...ok, approval: { ...ok.approval, decision } });
    expect(validateApproval(withDecision('NO-GO')).join()).toContain('approval.decision');
    expect(
      validateApproval({ ...ok, approval: { ...ok.approval, inputFingerprint: 'a'.repeat(63) } }).join(),
    ).toContain('inputFingerprint');
    expect(validateApproval({ ...ok, approval: { ...ok.approval, approvedOn: '21/12/2026' } }).join()).toContain(
      'approvedOn',
    );
    expect(validateApproval({ ...ok, approval: { ...ok.approval, approvedBy: '' } }).join()).toContain('approvedBy');
    expect(validateApproval({ schemaVersion: 2, approval: null }).join()).toContain('schemaVersion');
    expect(validateApproval({ schemaVersion: 1 }).join()).toContain('must be present');
  });
  test('the committed approval validates against the contract schema', () => {
    const schema = JSON.parse(
      readFileSync(join(root, 'specs/022-release-go-no-go/contracts/approval.schema.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(validateSchema(file(), schema)).toEqual([]);
  });
});

// The on-disk behaviour of render/check (stale detection, refusal) is covered in decision-cli.test.ts.
export { writeDir, mkdtempSync, writeFileSync, tmpdir };
