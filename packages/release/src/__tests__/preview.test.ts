import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { Participant, PreviewOutcomes } from '../preview/types';
import { summarize, validatePreview } from '../preview/validate';

const root = resolve(import.meta.dir, '../../../..');
const FP = 'c'.repeat(64);

const person = (n: number, over: Partial<Participant> = {}): Participant => ({
  id: `P${String(n).padStart(2, '0')}`,
  hardware: 'x86_64-mini-pc',
  experience: 'new',
  os: 'Ubuntu 24.04',
  consent: { given: '2026-12-20', withdrawn: null },
  steps: { install: 'pass', firstApp: 'pass', update: 'pass', backup: 'pass' },
  diagnostics: 'none',
  ...over,
});

const authorized = (): PreviewOutcomes => ({
  schemaVersion: 1,
  authorization: { approvedBy: 'owner', approvedOn: '2026-12-19', channel: 'owner-approved invitation', minParticipants: 5, maxParticipants: 10 },
  candidate: FP,
  participants: [1, 2, 3, 4, 5].map((n) => person(n)),
  issues: [],
});
const rulesOf = (r: unknown): string[] => validatePreview(r).map((v) => v.rule);
const pathsOf = (r: unknown, rule: string): string[] => validatePreview(r).filter((v) => v.rule === rule).map((v) => v.path);

describe('committed docs/release/preview/outcomes.json', () => {
  const committed = JSON.parse(readFileSync(resolve(root, 'docs/release/preview/outcomes.json'), 'utf8')) as Record<string, unknown>;
  test('is the empty record and valid', () => {
    const rest = { ...committed };
    delete rest.$schema;
    expect(rest).toEqual({ schemaVersion: 1, authorization: null, candidate: null, participants: [], issues: [] });
    expect(validatePreview(committed)).toEqual([]);
  });
  test('summarizes as none yet, not authorized', () => {
    expect(summarize(committed as unknown as PreviewOutcomes, FP)).toEqual({ authorized: false, participants: 0, outcomes: 'none yet', openCritical: [] });
  });
});

describe('validatePreview', () => {
  test('a well-formed authorized record is valid', () => {
    expect(validatePreview(authorized())).toEqual([]);
  });

  test('a non-object is a shape violation', () => {
    expect(rulesOf(null)).toEqual(['shape']);
  });

  test('participants with authorization null fail', () => {
    const r = authorized();
    r.authorization = null;
    expect(pathsOf(r, 'participants')).toContain('participants');
  });

  test('a preview with candidate null and participants fails', () => {
    const r = authorized();
    r.candidate = null;
    expect(pathsOf(r, 'participants')).toContain('candidate');
  });

  test('authorization bounds: minParticipants < 5 and maxParticipants > 10 fail', () => {
    const lo = authorized();
    lo.authorization!.minParticipants = 4;
    expect(pathsOf(lo, 'authorization')).toContain('authorization.minParticipants');
    const hi = authorized();
    hi.authorization!.maxParticipants = 11;
    expect(pathsOf(hi, 'authorization')).toContain('authorization.maxParticipants');
  });

  test('more participants than the authorized maximum fail', () => {
    const r = authorized();
    r.authorization!.maxParticipants = 5;
    r.participants = [1, 2, 3, 4, 5, 6].map((n) => person(n));
    expect(rulesOf(r)).toContain('participants');
  });

  test('id format, uniqueness and ordering', () => {
    const bad = authorized();
    bad.participants[0]!.id = 'participant-1';
    expect(pathsOf(bad, 'shape')).toContain('participants[0].id');
    const dup = authorized();
    dup.participants[1]!.id = 'P01';
    expect(rulesOf(dup)).toContain('participants');
    const unsorted = authorized();
    unsorted.participants.reverse();
    expect(validatePreview(unsorted).some((v) => v.message.includes('sorted'))).toBe(true);
  });

  test('bad hardware, experience and outcome vocabulary', () => {
    const r = authorized();
    (r.participants[0] as unknown as Record<string, unknown>).hardware = 'raspberry-pi';
    (r.participants[0] as unknown as Record<string, unknown>).experience = 'guru';
    (r.participants[0]!.steps as unknown as Record<string, unknown>).install = 'maybe';
    const paths = pathsOf(r, 'shape');
    expect(paths).toEqual(expect.arrayContaining(['participants[0].hardware', 'participants[0].experience', 'participants[0].steps.install']));
  });

  test('a withdrawn participant keeps no step outcome and no diagnostics', () => {
    const steps = authorized();
    steps.participants[0]!.consent.withdrawn = '2026-12-22';
    expect(pathsOf(steps, 'withdrawn')).toContain('participants[0].steps');
    const diag = authorized();
    diag.participants[0] = person(1, {
      consent: { given: '2026-12-20', withdrawn: '2026-12-22' },
      steps: { install: 'not-attempted', firstApp: 'not-attempted', update: 'not-attempted', backup: 'not-attempted' },
      diagnostics: 'shared-sanitized',
    });
    expect(pathsOf(diag, 'withdrawn')).toContain('participants[0].diagnostics');
    const ok = authorized();
    ok.participants[0] = person(1, {
      consent: { given: '2026-12-20', withdrawn: '2026-12-22' },
      steps: { install: 'not-attempted', firstApp: 'not-attempted', update: 'not-attempted', backup: 'not-attempted' },
    });
    expect(validatePreview(ok)).toEqual([]);
  });

  describe('sanitize scan over every string', () => {
    const hits: Array<[string, string]> = [
      ['an email', 'person@private-mail.net'],
      ['a home path', '/home/alice/projects'],
      ['a public IPv4 address', '8.8.4.4'],
      ['a token', 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'],
    ];
    for (const [what, value] of hits) {
      test(`${what} in os fails`, () => {
        const r = authorized();
        r.participants[0]!.os = `Ubuntu ${value}`;
        expect(pathsOf(r, 'sanitize')).toContain('participants[0].os');
      });
    }
    test('a documentation address and a plain category pass', () => {
      const r = authorized();
      r.participants[0]!.os = 'Debian 12 (192.0.2.10)';
      expect(validatePreview(r)).toEqual([]);
    });
    test('a finding in a top-level string is reported at its path', () => {
      const r = authorized();
      r.authorization!.channel = 'mail owner@private-mail.net';
      expect(pathsOf(r, 'sanitize')).toContain('authorization.channel');
    });
  });

  describe('issues', () => {
    const withIssue = (over: Record<string, unknown> = {}): PreviewOutcomes => {
      const r = authorized();
      r.issues = [{ id: 'PV-001', severity: 'critical', links: ['https://github.com/try-hola/hola/issues/1'], participants: ['P01'], retest: null, ...over } as never];
      return r;
    };
    test('a valid issue passes', () => {
      expect(validatePreview(withIssue())).toEqual([]);
    });
    test('links outside try-hola/ fail', () => {
      expect(pathsOf(withIssue({ links: ['https://example.org/x'] }), 'issues')).toContain('issues[0].links[0]');
      expect(pathsOf(withIssue({ links: ['https://github.com/other/hola/issues/1'] }), 'issues')).toContain('issues[0].links[0]');
    });
    test('retest.candidate must be 64 hex', () => {
      const r = withIssue({ retest: { candidate: 'abc', result: 'pass', date: '2026-12-25' } });
      expect(pathsOf(r, 'shape')).toContain('issues[0].retest.candidate');
    });
    test('an unknown participant reference fails', () => {
      expect(pathsOf(withIssue({ participants: ['P09'] }), 'issues')).toContain('issues[0].participants[0]');
    });
    test('bad id and severity fail', () => {
      expect(pathsOf(withIssue({ id: 'issue-1' }), 'shape')).toContain('issues[0].id');
      expect(pathsOf(withIssue({ severity: 'blocker' }), 'shape')).toContain('issues[0].severity');
    });
  });
});

describe('summarize', () => {
  test('counts per step outcome and withdrawn participants', () => {
    const r = authorized();
    r.participants[1]!.steps.update = 'assisted';
    r.participants[2]!.steps.install = 'fail';
    const s = summarize(r, FP);
    expect(s.authorized).toBe(true);
    expect(s.participants).toBe(5);
    expect(s.outcomes).not.toBe('none yet');
    const o = s.outcomes as Record<string, number>;
    expect(o['install.pass']).toBe(4);
    expect(o['install.fail']).toBe(1);
    expect(o['update.assisted']).toBe(1);
    expect(o.withdrawn).toBe(0);
  });

  test('a critical issue is open until a passing retest on the current fingerprint', () => {
    const r = authorized();
    const issue = (id: string, retest: PreviewOutcomes['issues'][number]['retest']) => ({ id, severity: 'critical' as const, links: [], participants: [], retest });
    r.issues = [
      issue('PV-001', null),
      issue('PV-002', { candidate: FP, result: 'fail', date: '2026-12-25' }),
      issue('PV-003', { candidate: 'd'.repeat(64), result: 'pass', date: '2026-12-25' }),
      issue('PV-004', { candidate: FP, result: 'pass', date: '2026-12-25' }),
      { id: 'PV-005', severity: 'major', links: [], participants: [], retest: null },
    ];
    expect(summarize(r, FP).openCritical).toEqual(['PV-001', 'PV-002', 'PV-003']);
  });
});
