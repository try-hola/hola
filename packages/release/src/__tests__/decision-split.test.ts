/**
 * The release/announcement split (docs/release/decisions.json). Each test breaks one thing in the
 * GO fixture.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { approve, evidence, fixtureScopes, goInputs } from './fixtures/decision/load';
import { decide } from '../decision/decide';
import { inputFingerprint } from '../decision/inputs';
import { renderMarkdown } from '../decision/render';
import { resolveScope, validateScopes } from '../decision/scope';
import type { DecisionName, DecisionsFile } from '../decision/scope';
import type { DecisionInputs, GoNoGo } from '../decision/types';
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

describe('decide without a decision name', () => {
  test('computes the release decision, the one GO_NO_GO.md reports', () => {
    const i = go();
    task(i, '45').status = 'In progress';
    const a = approve(i);
    expect(decide(a)).toEqual(decide(a, 'release'));
    expect(decide(a)).not.toEqual(decide(a, 'announcement'));
  });
});
