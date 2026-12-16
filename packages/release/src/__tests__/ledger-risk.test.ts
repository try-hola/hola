import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { render } from '../ledger/render';
import type { Ledger, Task } from '../ledger/types';
import { errorsOf, validate } from '../ledger/validate';

const ledgerFile = resolve(import.meta.dir, '../../../../docs/release/ledger.json');
const committed = (): Ledger => JSON.parse(readFileSync(ledgerFile, 'utf8')) as Ledger;
const HEX = 'a'.repeat(64);

/** A committed-ledger clone that satisfies every rule, so each test breaks exactly one thing. */
function base(): Ledger {
  const l = structuredClone(committed());
  for (const t of l.tasks) {
    if (Number(t.id) <= 14 && !t.risk) t.risk = { class: 'security', severity: 'medium', issues: [] };
  }
  return l;
}
const task = (l: Ledger, id: string): Task => l.tasks.find((t) => t.id === id)!;
const rules = (l: Ledger): string[] => errorsOf(validate(l)).map((v) => v.rule);
const deferral = { reason: 'owner decision', approvedBy: 'owner', approvedOn: '2026-12-15' };

describe('ledger risk rules', () => {
  test('the base clone is valid', () => {
    expect(errorsOf(validate(base()))).toEqual([]);
  });

  test('schemaVersion stays 1', () => {
    expect(base().schemaVersion).toBe(1);
  });

  describe('risk-shape', () => {
    test('rejects a class outside the vocabulary', () => {
      const l = base();
      (task(l, '01').risk as unknown as Record<string, unknown>).class = 'availability';
      expect(rules(l)).toContain('risk-shape');
    });
    test('rejects a severity outside the vocabulary', () => {
      const l = base();
      (task(l, '01').risk as unknown as Record<string, unknown>).severity = 'urgent';
      expect(rules(l)).toContain('risk-shape');
    });
    test('rejects a malformed issue anchor', () => {
      const l = base();
      task(l, '01').risk!.issues = ['hola480'];
      const v = errorsOf(validate(l)).find((x) => x.rule === 'risk-shape');
      expect(v?.path).toContain('risk.issues');
    });
    test('rejects non-array issues', () => {
      const l = base();
      (task(l, '01').risk as unknown as Record<string, unknown>).issues = 'hola#480';
      expect(rules(l)).toContain('risk-shape');
    });
    test('applies to gates too', () => {
      const l = base();
      l.gates[0]!.risk = { class: 'security', severity: 'bogus' as never, issues: [] };
      expect(rules(l)).toContain('risk-shape');
    });
    test('accepts apps anchors', () => {
      const l = base();
      task(l, '01').risk!.issues = ['hola#480', 'apps#45'];
      expect(errorsOf(validate(l))).toEqual([]);
    });
  });

  describe('risk-required', () => {
    test('task 07 without risk fails', () => {
      const l = base();
      delete task(l, '07').risk;
      const v = errorsOf(validate(l)).filter((x) => x.rule === 'risk-required');
      expect(v.map((x) => x.path)).toEqual(['tasks[07]']);
    });
    test('tasks 15 and later without risk pass', () => {
      const l = base();
      for (const t of l.tasks) if (Number(t.id) >= 15) delete t.risk;
      expect(errorsOf(validate(l))).toEqual([]);
    });
  });

  describe('no-high-risk-deferral', () => {
    const levels: Array<['security' | 'data-loss', 'critical' | 'high']> = [
      ['security', 'critical'],
      ['security', 'high'],
      ['data-loss', 'critical'],
      ['data-loss', 'high'],
    ];
    for (const [cls, sev] of levels) {
      test(`a deferred task at ${cls}/${sev} fails`, () => {
        const l = base();
        const t = task(l, '01');
        t.risk = { class: cls, severity: sev, issues: [] };
        t.status = 'Deferred';
        t.deferral = deferral;
        expect(rules(l)).toContain('no-high-risk-deferral');
      });
      test(`a deferred gate at ${cls}/${sev} fails`, () => {
        const l = base();
        const g = l.gates[2]!;
        g.risk = { class: cls, severity: sev, issues: [] };
        g.status = 'Deferred';
        g.deferral = deferral;
        const v = errorsOf(validate(l)).find((x) => x.rule === 'no-high-risk-deferral');
        expect(v?.path).toBe(`gates[${g.id}]`);
      });
    }
    for (const sev of ['medium', 'low'] as const) {
      test(`a deferred task at ${sev} passes`, () => {
        const l = base();
        const t = task(l, '01');
        t.risk = { class: 'security', severity: sev, issues: [] };
        t.status = 'Deferred';
        t.deferral = deferral;
        expect(rules(l)).not.toContain('no-high-risk-deferral');
      });
    }
    test('a non-Deferred high-risk item passes', () => {
      const l = base();
      task(l, '01').risk = { class: 'data-loss', severity: 'critical', issues: [] };
      expect(rules(l)).not.toContain('no-high-risk-deferral');
    });
  });

  describe('candidate-shape', () => {
    const withCandidate = (value: unknown): Ledger => {
      const l = base();
      l.gates[1]!.evidence = [
        { ref: 'abcdef1', command: 'x', environment: 'e', result: 'pass', date: '2026-12-15', candidate: value as string },
      ];
      return l;
    };
    test('63 hex fails', () => expect(rules(withCandidate('a'.repeat(63)))).toContain('candidate-shape'));
    test('uppercase hex fails', () => expect(rules(withCandidate('A'.repeat(64)))).toContain('candidate-shape'));
    test('a non-string fails', () => expect(rules(withCandidate(7))).toContain('candidate-shape'));
    test('64 lowercase hex passes', () => expect(rules(withCandidate(HEX))).not.toContain('candidate-shape'));
  });

  test('render prints a class/severity risk cell and stays deterministic', () => {
    const l = base();
    task(l, '01').risk = { class: 'security', severity: 'high', issues: ['hola#480'] };
    const out = render(l);
    expect(out).toContain('security/high');
    expect(render(structuredClone(l))).toBe(out);
  });
});

describe('committed ledger reconciliation (spec 022)', () => {
  const ledger = committed();

  test('tasks 01-14 carry a risk and no critical or high security or data-loss item is Deferred', () => {
    for (const t of ledger.tasks.filter((x) => Number(x.id) <= 14)) expect(t.risk, `task ${t.id}`).toBeDefined();
    for (const e of [...ledger.tasks, ...ledger.gates]) {
      if (e.status === 'Deferred') expect(e.risk && (e.risk.severity === 'critical' || e.risk.severity === 'high')).toBeFalsy();
    }
  });

  test('tasks 15 and 45 and every gate are In progress, and nothing was newly Verified', () => {
    for (const id of ['15', '45']) expect(task(ledger, id).status).toBe('In progress');
    expect(ledger.gates.map((g) => g.status)).toEqual(Array(12).fill('In progress'));
    expect(ledger.gates.filter((g) => g.status === 'Verified')).toEqual([]);
  });

  test('each gate has passing evidence or an open blocker with removableBy', () => {
    for (const g of ledger.gates) {
      const passing = g.evidence.some((e) => e.result === 'pass');
      const blocked = g.blockers.some((b) => b.open && b.removableBy.trim() !== '');
      expect(passing || blocked, `gate ${g.id}`).toBe(true);
      expect(blocked, `gate ${g.id} must keep an open blocker while In progress`).toBe(true);
    }
  });

  test('every NOT RUN evidence item is blocked, never a pass', () => {
    for (const e of [...ledger.tasks, ...ledger.gates].flatMap((x) => x.evidence)) {
      if (/^NOT RUN/.test(e.summary ?? '')) expect(e.result).toBe('blocked');
    }
  });

  test('no Verified entry lacks a passing evidence item', () => {
    for (const e of [...ledger.tasks, ...ledger.gates]) {
      if (e.status === 'Verified') expect(e.evidence.some((x) => x.result === 'pass')).toBe(true);
    }
  });

  test('every task with anchors cites at least one of them in evidence, notes or blockers', () => {
    for (const t of ledger.tasks.filter((x) => x.anchors.length > 0)) {
      const text = JSON.stringify([t.evidence, t.blockers, t.notes ?? '']);
      expect(t.anchors.some((a) => text.includes(a)), `task ${t.id}`).toBe(true);
    }
  });
});
