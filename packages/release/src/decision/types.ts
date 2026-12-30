/** Go/no-go report and inputs (spec 022, data-model.md sections 5 and 6). */
import type { CandidateFreeze } from '../candidate/types';
import type { Ledger, Risk } from '../ledger/types';
import type { PreviewOutcomes, PreviewSummary } from '../preview/types';
import type { ResolvedScope } from './scope';

/** Gates whose passing evidence must carry the current freeze fingerprint (research R3). */
export const CANDIDATE_BOUND_GATES: readonly string[] = Object.freeze([
  'G02',
  'G04',
  'G05',
  'G06',
  'G07',
  'G08',
  'G10',
]);

export interface ApprovalFile {
  $schema?: string;
  schemaVersion: 1;
  approval: null | { decision: 'GO'; approvedBy: string; approvedOn: string; inputFingerprint: string; note?: string };
}

export interface QualificationFile {
  /** Path relative to the release directory, e.g. `qualification/2026-12-20-cli-v0.11.0-QUALIFIED.json`. */
  file: string;
  /** sha256 of the file's bytes. */
  sha256: string;
  report: unknown;
}

/** Everything `decide` reads. The approvals are deliberately outside `inputFingerprint`. */
export interface DecisionInputs {
  ledger: Ledger;
  candidate: unknown;
  preview: unknown;
  qualification: QualificationFile[];
  /** docs/release/decisions.json: which gates and requirements each decision needs. */
  scopes: unknown;
  /** docs/release/approval.json: the owner's approval of the release decision. */
  approval: unknown;
  /** docs/release/announce-approval.json: the owner's approval of the announcement decision. */
  announcementApproval: unknown;
}

export interface EvidenceSummary {
  ref: string;
  result: 'pass' | 'fail' | 'skip' | 'blocked';
  date: string;
  counts: boolean;
  summary?: string;
}

export interface GateReport {
  id: string;
  title: string;
  status: string;
  passed: boolean;
  candidateBound: boolean;
  evidence: EvidenceSummary[];
  openBlockers: { what: string; removableBy: string }[];
  openTasks: string[];
}

export interface RequirementReport {
  id: string;
  title: string;
  status: string;
  passed: boolean;
  candidateBound: boolean;
  evidence: EvidenceSummary[];
  openBlockers: { what: string; removableBy: string }[];
}

export interface TaskReport {
  id: string;
  priority: string;
  status: string;
  risk: Risk | null;
  anchors: string[];
  evidence: number;
  openBlockers: number;
}

export interface Reason {
  gate?: string;
  rule: string;
  message: string;
}

export interface GoNoGo {
  schemaVersion: 1;
  decision: 'GO' | 'NO-GO';
  inputFingerprint: string;
  /** Which decision this is and what it needs. */
  scope: ResolvedScope;
  candidate: {
    version: string | null;
    tagToBe: string | null;
    platformCommit: string;
    catalogCommit: string;
    fingerprint: string;
    frozen: boolean;
    problems: string[];
  };
  gates: GateReport[];
  requirements: RequirementReport[];
  tasks: TaskReport[];
  qualification: { reports: { file: string; verdict: string; counted: boolean; why: string }[] };
  catalog: { bundles: number; digestsResolved: number; byLevel: Record<string, number>; hostAssessed: number };
  preview: PreviewSummary;
  residualRisks: { item: string; risk: Risk; status: string }[];
  ownerActions: { action: string; anchor?: string }[];
  approval: { state: 'absent' | 'matches' | 'stale' | 'not-go'; request: string };
  reasons: Reason[];
}

export type { CandidateFreeze, PreviewOutcomes };
