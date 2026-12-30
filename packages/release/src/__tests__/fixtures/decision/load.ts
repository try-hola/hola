/**
 * A complete GO scenario for the decision tests, built in code so each test can break exactly
 * one thing. No real hostnames, emails or tokens: every value is a placeholder.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { inputFingerprint } from '../../../decision/inputs';
import type { ApprovalFile, DecisionInputs, QualificationFile } from '../../../decision/types';
import type { DecisionName, DecisionsFile } from '../../../decision/scope';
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
  const requirements = [{ id: 'R01', title: 'MCP is a supported feature', owner: 'owner', status: 'Verified' as const, evidence: [evidence(fingerprint)], blockers: [] }];
  return { schemaVersion: 1, planOfRecord: { url: 'https://example.org/plan', reviewed: '2026-12-12' }, statusVocabulary: [...STATUSES], tasks, gates, requirements };
}

/** The release/announcement split as committed: release G02-G09 and G12; announcement adds G01, G10, G11 and R01. */
export function fixtureScopes(): DecisionsFile {
  const announcementGates = ['G01', 'G10', 'G11'];
  return {
    schemaVersion: 1,
    decisions: {
      release: { title: 'Release decision', question: 'Can the candidate be tagged?', gates: CATALOGUE.gates.map((g) => g.id).filter((g) => !announcementGates.includes(g)), requirements: [] },
      announcement: { title: 'Announcement decision', question: 'Can the announcement go out?', includes: 'release', gates: announcementGates, requirements: ['R01'] },
    },
    placement: Object.fromEntries(CATALOGUE.gates.map((g) => [g.id, `fixture reason for ${g.id}`])),
    proposals: ['a fixture proposal'],
  };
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

const approvalFor = (inputs: DecisionInputs, decision: DecisionName): ApprovalFile => ({
  schemaVersion: 1,
  approval: { decision: 'GO', approvedBy: 'owner', approvedOn: '2026-12-21', inputFingerprint: inputFingerprint(inputs, decision) },
});

/** Recomputes both approvals so they match the inputs as they now stand (the owner re-approving). */
export function approve(inputs: DecisionInputs): DecisionInputs {
  return { ...inputs, approval: approvalFor(inputs, 'release'), announcementApproval: approvalFor(inputs, 'announcement') };
}

/** The GO scenario for both decisions: every gate and requirement Verified with current evidence, a frozen candidate, a QUALIFIED report, a five-participant preview, approvals that match. */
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
    scopes: fixtureScopes(),
    approval: null,
    announcementApproval: null,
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
  put('announce-approval.json', inputs.announcementApproval);
  put('decisions.json', inputs.scopes);
  for (const q of inputs.qualification) put(q.file, q.report);
  for (const [rel, text] of Object.entries(docs)) put(rel, text);
}
