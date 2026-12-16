/**
 * A complete GO scenario for the decision tests, built in code so each test can break exactly
 * one thing. No real hostnames, emails or tokens: every value is a placeholder.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { inputFingerprint } from '../../../decision/inputs';
import type { ApprovalFile, DecisionInputs, QualificationFile } from '../../../decision/types';
import { CANDIDATE_BOUND_GATES } from '../../../decision/types';
import { CATALOGUE, STATUSES } from '../../../ledger/types';
import type { EvidenceItem, Gate, Ledger, Task } from '../../../ledger/types';
import type { Participant, PreviewOutcomes } from '../../../preview/types';
import { frozenCandidate } from '../candidate';

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

export function evidence(candidate?: string): EvidenceItem {
  return {
    ref: 'abcdef1',
    command: 'bun run test',
    environment: 'fixture host',
    result: 'pass',
    date: '2026-12-20',
    ...(candidate ? { candidate } : {}),
  };
}

function fixtureLedger(fingerprint: string): Ledger {
  const tasks: Task[] = CATALOGUE.tasks.map((c) => ({
    id: c.id,
    title: c.title,
    group: c.group,
    priority: c.priority,
    owner: 'owner',
    status: 'Verified',
    owningPrompt: c.owningPrompt,
    contributingPrompts: [...c.contributingPrompts],
    anchors: [...c.anchors],
    gates: [...c.gates],
    evidence: [evidence()],
    blockers: [],
    ...(Number(c.id) <= 14 ? { risk: { class: 'security' as const, severity: 'high' as const, issues: [...c.anchors] } } : {}),
  }));
  const gates: Gate[] = CATALOGUE.gates.map((c) => ({
    id: c.id,
    title: c.title,
    status: 'Verified',
    tasks: [...c.tasks],
    evidence: [evidence(CANDIDATE_BOUND_GATES.includes(c.id) ? fingerprint : undefined)],
    blockers: [],
  }));
  return { schemaVersion: 1, planOfRecord: { url: 'https://example.org/plan', reviewed: '2026-12-12' }, statusVocabulary: [...STATUSES], tasks, gates };
}

export const participant = (n: number): Participant => ({
  id: `P${String(n).padStart(2, '0')}`,
  hardware: n % 2 === 0 ? 'arm64-sbc' : 'x86_64-mini-pc',
  experience: (['new', 'intermediate', 'experienced'] as const)[n % 3]!,
  os: 'Debian 12',
  consent: { given: '2026-12-20', withdrawn: null },
  steps: { install: 'pass', firstApp: 'pass', update: 'pass', backup: 'pass' },
  diagnostics: 'none',
});

export function qualificationReport(tag: string, sha: string): QualificationFile {
  const report = {
    schemaVersion: 1,
    candidate: { ref: tag, sha },
    harness: { sha: 'f'.repeat(40), dirty: false },
    host: { templateId: 'fixture-template' },
    authMode: 'authentik',
    trustedTls: true,
    startedAt: '2026-12-20T10:00:00Z',
    finishedAt: '2026-12-20T11:00:00Z',
    phases: [],
    verdict: 'QUALIFIED',
  };
  return { file: `qualification/2026-12-20-${tag}-QUALIFIED.json`, sha256: sha256(JSON.stringify(report, null, 2) + '\n'), report };
}

/** Recomputes the approval so it matches the inputs as they now stand (the owner re-approving). */
export function approve(inputs: DecisionInputs): DecisionInputs {
  const approval: ApprovalFile = {
    schemaVersion: 1,
    approval: { decision: 'GO', approvedBy: 'owner', approvedOn: '2026-12-21', inputFingerprint: inputFingerprint(inputs) },
  };
  return { ...inputs, approval };
}

/** The GO scenario: every gate Verified with current evidence, a frozen candidate, a QUALIFIED report, a five-participant preview, an approval that matches. */
export function goInputs(): DecisionInputs {
  const candidate = frozenCandidate();
  const preview: PreviewOutcomes = {
    schemaVersion: 1,
    authorization: { approvedBy: 'owner', approvedOn: '2026-12-19', channel: 'owner-approved invitation', minParticipants: 5, maxParticipants: 10 },
    candidate: candidate.fingerprint,
    participants: [1, 2, 3, 4, 5].map(participant),
    issues: [{ id: 'PV-001', severity: 'critical', links: ['https://github.com/try-hola/hola/issues/1'], participants: ['P01'], retest: { candidate: candidate.fingerprint, result: 'pass', date: '2026-12-22' } }],
  };
  return approve({
    ledger: fixtureLedger(candidate.fingerprint),
    candidate,
    preview,
    qualification: [qualificationReport(candidate.tagToBe!, candidate.platform.commit)],
    approval: null,
  });
}

/** Writes the inputs as a release directory (what `decision render --dir` reads). */
export function writeDir(dir: string, inputs: DecisionInputs, docs: Record<string, string> = {}): void {
  const put = (rel: string, data: unknown) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
  };
  put('ledger.json', inputs.ledger);
  put('candidate.json', inputs.candidate);
  put('preview/outcomes.json', inputs.preview);
  put('approval.json', inputs.approval);
  for (const q of inputs.qualification) put(q.file, q.report);
  for (const [rel, text] of Object.entries(docs)) put(rel, text);
}
