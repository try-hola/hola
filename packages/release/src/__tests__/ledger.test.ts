import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { PROMPT_BATCHES } from '../ledger/types';
import type { Ledger } from '../ledger/types';
import { errorsOf, validate } from '../ledger/validate';

const ledgerFile = resolve(import.meta.dir, '../../../../docs/release/ledger.json');
const committed = (): Ledger => JSON.parse(readFileSync(ledgerFile, 'utf8')) as Ledger;
const clone = (): Ledger => structuredClone(committed());
/**
 * The SC-001 variants mutate task 01 and assert on what it then lacks, so they start
 * from task 01 as a bare, unworked entry rather than from whatever state the committed
 * ledger records for it today (recording evidence or blockers for task 01 must not
 * change what these variants test).
 */
const bareFirstTask = (): Ledger => {
  const l = clone();
  l.tasks[0]!.status = 'Not started';
  l.tasks[0]!.evidence = [];
  l.tasks[0]!.blockers = [];
  return l;
};

const goodEvidence = {
  ref: 'abcdef1',
  command: 'bun run test',
  environment: 'devcontainer',
  result: 'pass' as const,
  date: '2026-12-14',
};

function rules(l: Ledger): string[] {
  return errorsOf(validate(l)).map((v) => v.rule);
}

describe('committed ledger', () => {
  test('validates with zero violations', () => {
    expect(errorsOf(validate(committed()))).toEqual([]);
  });
});

describe('broken variants (SC-001)', () => {
  const variants: [string, (l: Ledger) => void, string, string][] = [
    [
      'missing task 07',
      (l) => {
        l.tasks = l.tasks.filter((t) => t.id !== '07');
      },
      'exact-ids',
      'tasks[07]',
    ],
    [
      'extra task 46',
      (l) => {
        l.tasks.push({ ...l.tasks[0]!, id: '46' });
      },
      'exact-ids',
      'tasks[45].id',
    ],
    [
      'duplicate gate',
      (l) => {
        l.gates.push({ ...l.gates[0]! });
      },
      'exact-ids',
      'gates[12].id',
    ],
    [
      'status Done',
      (l) => {
        (l.tasks[0] as { status: string }).status = 'Done';
      },
      'status-vocab',
      'tasks[01].status',
    ],
    [
      'Verified with no evidence',
      (l) => {
        l.tasks[0]!.status = 'Verified';
      },
      'verified-evidence',
      'tasks[01].evidence',
    ],
    [
      'Verified with evidence missing command',
      (l) => {
        l.tasks[0]!.status = 'Verified';
        const { command: _c, ...rest } = goodEvidence;
        void _c;
        l.tasks[0]!.evidence = [rest as never];
      },
      'verified-evidence',
      'tasks[01].evidence[0].command',
    ],
    [
      'Verified backed only by blocked and skip evidence',
      (l) => {
        l.tasks[0]!.status = 'Verified';
        l.tasks[0]!.evidence = [
          { ...goodEvidence, result: 'blocked' },
          { ...goodEvidence, result: 'skip' },
        ];
      },
      'verified-evidence',
      'tasks[01].evidence',
    ],
    [
      'Verified with an open blocker',
      (l) => {
        l.tasks[0]!.status = 'Verified';
        l.tasks[0]!.evidence = [goodEvidence];
        l.tasks[0]!.blockers = [{ what: 'x', removableBy: 'y', since: '2026-12-14', open: true }];
      },
      'verified-unblocked',
      'tasks[01].blockers[0]',
    ],
    [
      'Deferred without approvedBy',
      (l) => {
        l.tasks[0]!.status = 'Deferred';
        l.tasks[0]!.deferral = { reason: 'later', approvedBy: '', approvedOn: '2026-12-14' };
      },
      'deferred-approval',
      'tasks[01].deferral',
    ],
    [
      'owningPrompt 11',
      (l) => {
        l.tasks[0]!.owningPrompt = '11';
      },
      'owning-prompt',
      'tasks[01].owningPrompt',
    ],
    [
      'contributingPrompts includes owningPrompt',
      (l) => {
        l.tasks[0]!.contributingPrompts = [l.tasks[0]!.owningPrompt];
      },
      'owning-prompt',
      'tasks[01].contributingPrompts',
    ],
    [
      'gate references task 99',
      (l) => {
        l.gates[0]!.tasks.push('99');
      },
      'gate-refs',
      'gates[G01].tasks',
    ],
    [
      'task.gates / gate.tasks disagreement',
      (l) => {
        l.tasks[0]!.gates = [...l.tasks[0]!.gates, 'G11'];
      },
      'gate-refs',
      'tasks[01].gates',
    ],
    [
      'priority P1 on task 03',
      (l) => {
        l.tasks[2]!.priority = 'P1';
      },
      'priority-group',
      'tasks[03].priority',
    ],
    [
      'bad anchor foo#1',
      (l) => {
        l.tasks[0]!.anchors = ['foo#1'];
      },
      'anchors',
      'tasks[01].anchors',
    ],
  ];

  test('there are at least 6 variants', () => {
    expect(variants.length).toBeGreaterThanOrEqual(6);
  });

  for (const [name, mutate, rule, path] of variants) {
    test(`fails: ${name}`, () => {
      const l = bareFirstTask();
      mutate(l);
      const hit = errorsOf(validate(l)).find((v) => v.rule === rule && v.path === path);
      expect(hit, `expected ${rule} at ${path}; got ${JSON.stringify(rules(l))}`).toBeDefined();
    });
  }

  test('In review without evidence is a warning, not an error', () => {
    const l = bareFirstTask();
    l.tasks[0]!.status = 'In review';
    const vs = validate(l).filter((v) => v.path === 'tasks[01].evidence');
    expect(vs.map((v) => v.severity)).toEqual(['warning']);
    expect(errorsOf(validate(l))).toEqual([]);
  });

  test('a fully evidenced, unblocked Verified entry passes', () => {
    const l = bareFirstTask();
    l.tasks[0]!.status = 'Verified';
    l.tasks[0]!.evidence = [goodEvidence];
    expect(errorsOf(validate(l))).toEqual([]);
  });
});

describe('prompt ownership matches the plan of record (US7)', () => {
  test('every task is owned by exactly one prompt consistent with PROMPT_BATCHES', () => {
    for (const t of committed().tasks) {
      const listed = PROMPT_BATCHES.filter((b) => b.tasks.includes(t.id)).map((b) => b.prompt);
      expect(listed.length).toBeGreaterThan(0);
      expect(t.owningPrompt).toBe(listed[0]!);
      expect(t.contributingPrompts).toEqual(listed.slice(1));
    }
  });

  test('task 15 is owned by 01 with contributor 10', () => {
    const t = committed().tasks.find((x) => x.id === '15')!;
    expect(t.owningPrompt).toBe('01');
    expect(t.contributingPrompts).toEqual(['10']);
  });

  test('task 38 is owned by 01 with contributors 03 and 08', () => {
    const t = committed().tasks.find((x) => x.id === '38')!;
    expect(t.owningPrompt).toBe('01');
    expect(t.contributingPrompts).toEqual(['03', '08']);
  });
});

describe('requirements (added after the plan of record)', () => {
  const withReq = (mutate: (r: NonNullable<Ledger['requirements']>[number]) => void): Ledger => {
    const l = clone();
    const r = {
      id: 'R01',
      title: 'MCP is a supported feature',
      owner: 'TBD',
      status: 'In progress' as const,
      evidence: [],
      blockers: [],
    };
    mutate(r);
    l.requirements = [r];
    return l;
  };
  test('the committed ledger carries R01 (supported MCP), not Verified, with open blockers', () => {
    const r = committed().requirements!.find((x) => x.id === 'R01')!;
    expect(r.title).toMatch(/MCP/);
    expect(r.status).not.toBe('Verified');
    expect(r.blockers.some((b) => b.open)).toBe(true);
  });
  test('a well-formed requirement validates, and none at all is fine', () => {
    expect(errorsOf(validate(withReq(() => {})))).toEqual([]);
    const l = clone();
    delete l.requirements;
    expect(errorsOf(validate(l))).toEqual([]);
  });
  test('a bad id, a duplicate, and a Verified requirement without passing evidence are errors', () => {
    expect(rules(withReq((r) => void (r.id = 'MCP')))).toContain('requirement-shape');
    const dup = withReq(() => {});
    dup.requirements!.push({ ...dup.requirements![0]! });
    expect(rules(dup)).toContain('requirement-shape');
    expect(rules(withReq((r) => void (r.status = 'Verified')))).toContain('verified-evidence');
  });
  test('a high-risk requirement cannot be Deferred', () => {
    const l = withReq((r) => {
      r.status = 'Deferred';
      (r as { deferral?: unknown }).deferral = { reason: 'later', approvedBy: 'owner', approvedOn: '2026-12-30' };
      (r as { risk?: unknown }).risk = { class: 'security', severity: 'high', issues: ['hola#1'] };
    });
    expect(rules(l)).toContain('no-high-risk-deferral');
  });
});
