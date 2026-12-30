import { frozenProblems, validateCandidate } from '../candidate/validate';
import type { CandidateFreeze } from '../candidate/types';
import { CATALOGUE } from '../ledger/types';
import type { Blocker, EvidenceItem, Gate, Task } from '../ledger/types';
import { errorsOf, isCompleteEvidence, validate } from '../ledger/validate';
import { summarize, validatePreview } from '../preview/validate';
import type { PreviewOutcomes } from '../preview/types';
import { inputFingerprint, normalizeLedger, validateApproval } from './inputs';
import { CANDIDATE_BOUND_GATES } from './types';
import type { ApprovalFile, DecisionInputs, EvidenceSummary, GateReport, GoNoGo, Reason, TaskReport } from './types';

/** Fixed owner actions (research R12 and the launch-staging rule); open blockers add to them. */
export const FIXED_OWNER_ACTIONS: readonly { action: string; anchor?: string }[] = Object.freeze([
  { action: 'Choose the candidate version and tag' },
  { action: 'Authorize external preview recruitment and the approved channel' },
  { action: 'Approve docs/release/POLICY.md and ADR 0005 (ADR 0008 was ratified 2026-12-17)' },
  { action: 'Enable private vulnerability reporting and create the Discussions categories', anchor: 'hola#699' },
  { action: 'Publish the first signed release and SHA256SUMS', anchor: 'hola#652' },
  { action: 'Make the integration check required after 10 consecutive green runs on main', anchor: 'hola#635' },
  { action: 'Resolve the hola#667 residuals', anchor: 'hola#667' },
  { action: 'Provide the Proxmox, template VM, runner and test CA infrastructure for bin/vm-qualify' },
  { action: 'Review private Notion drafts: announcement, preview invitation, community post' },
  { action: 'Website deferred to the get2know.io redesign (prompt 09)' },
  { action: 'Record the final go/no-go approval in docs/release/approval.json' },
]);

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A task counts as resolved when it is Verified or carries a complete, non-high-risk Deferral. */
function taskResolved(t: Task): boolean {
  if (t.status === 'Verified') return true;
  if (t.status !== 'Deferred') return false;
  const d = t.deferral;
  const highRisk = t.risk && (t.risk.severity === 'critical' || t.risk.severity === 'high');
  return Boolean(d && d.reason && d.approvedBy && d.approvedOn) && !highRisk;
}

function evidenceSummary(e: EvidenceItem, counts: boolean): EvidenceSummary {
  return { ref: e.ref, result: e.result, date: e.date, counts, ...(e.summary ? { summary: e.summary } : {}) };
}

function gateReport(g: Gate, tasks: Map<string, Task>, fingerprint: string | null, reasons: Reason[]): GateReport {
  const bound = CANDIDATE_BOUND_GATES.includes(g.id);
  const counts = (e: EvidenceItem): boolean =>
    isCompleteEvidence(e) && e.result === 'pass' && (!bound || (fingerprint !== null && e.candidate === fingerprint));
  const evidence = g.evidence.map((e) => evidenceSummary(e, counts(e)));
  const anyCounting = evidence.some((e) => e.counts);
  const openBlockers = g.blockers
    .filter((b: Blocker) => b.open)
    .map((b) => ({ what: b.what, removableBy: b.removableBy }));
  // Linked tasks come from the catalogue (research R6), not only from the ledger's own list, so
  // a ledger edit that unlinks a task on both sides cannot hide an open task from its gate.
  const linked = [
    ...new Set([...(CATALOGUE.gates.find((c) => c.id === g.id)?.tasks ?? []), ...(g.tasks ?? [])]),
  ].sort();
  const openTasks = linked.filter((id) => {
    const t = tasks.get(id);
    return !t || !taskResolved(t);
  });

  if (g.status !== 'Verified') {
    reasons.push({
      gate: g.id,
      rule: 'gate-not-verified',
      message: `${g.id} is ${g.status} with ${openBlockers.length} open blocker(s)`,
    });
  } else if (openBlockers.length > 0) {
    reasons.push({
      gate: g.id,
      rule: 'gate-not-verified',
      message: `${g.id} is Verified but carries ${openBlockers.length} open blocker(s)`,
    });
  } else if (!anyCounting && !bound) {
    reasons.push({
      gate: g.id,
      rule: 'gate-not-verified',
      message: `${g.id} is Verified without a complete passing evidence item`,
    });
  }
  if (g.status === 'Verified' && openTasks.length > 0) {
    reasons.push({
      gate: g.id,
      rule: 'gate-linked-task-open',
      message: `${g.id} is Verified but linked task(s) ${openTasks.join(', ')} are neither Verified nor validly Deferred`,
    });
  }
  if (bound && !anyCounting) {
    reasons.push({
      gate: g.id,
      rule: 'gate-missing-candidate-evidence',
      message:
        fingerprint === null
          ? `${g.id} needs passing evidence bound to the candidate, and the freeze record is invalid`
          : `${g.id} has no passing evidence carrying the current candidate fingerprint`,
    });
  }
  const passed = g.status === 'Verified' && openBlockers.length === 0 && anyCounting && openTasks.length === 0;
  return {
    id: g.id,
    title: g.title,
    status: g.status,
    passed,
    candidateBound: bound,
    evidence,
    openBlockers,
    openTasks,
  };
}

function taskReport(t: Task): TaskReport {
  return {
    id: t.id,
    priority: t.priority,
    status: t.status,
    risk: t.risk ?? null,
    anchors: [...t.anchors],
    evidence: t.evidence.length,
    openBlockers: t.blockers.filter((b) => b.open).length,
  };
}

/**
 * Whether a committed report qualifies the frozen candidate. The tag it must name is the
 * pre-release the record is frozen on (`buildTag`) when there is one, else `tagToBe`: the
 * stable tag cannot exist before the release decision is GO, so a candidate is qualified as the
 * published pre-release whose commit and artifacts the record pins. The report's commit must be
 * the frozen commit, and any artifact digest the report records must be the frozen one.
 */
export function reportCounts(
  file: unknown,
  candidate: CandidateFreeze | null,
): { counted: boolean; why: string; verdict: string } {
  const r = isObj(file) ? file : {};
  const verdict = typeof r.verdict === 'string' ? r.verdict : 'unreadable';
  const host = isObj(r.host) ? r.host : {};
  const cand = isObj(r.candidate) ? r.candidate : {};
  if (verdict !== 'QUALIFIED') return { counted: false, why: `verdict is ${verdict}`, verdict };
  if (host.templateId === 'dry-run')
    return { counted: false, why: 'dry-run reports prove the harness, not the candidate', verdict };
  if (!candidate) return { counted: false, why: 'the freeze record is invalid', verdict };
  if (candidate.tagToBe === null) return { counted: false, why: 'no candidate tag has been chosen', verdict };
  const tag = candidate.buildTag ?? candidate.tagToBe;
  if (cand.ref !== tag) return { counted: false, why: `report is for ${String(cand.ref)}, not ${tag}`, verdict };
  const sha = typeof cand.sha === 'string' ? cand.sha : '';
  if (sha.length < 7 || !candidate.platform.commit.startsWith(sha))
    return {
      counted: false,
      why: `report is for commit ${sha || 'unrecorded'}, not ${candidate.platform.commit}`,
      verdict,
    };
  if (cand.artifacts !== undefined) {
    if (!isObj(cand.artifacts)) return { counted: false, why: "the report's artifact digests are unreadable", verdict };
    for (const [id, digest] of Object.entries(cand.artifacts).sort(([a], [b]) => cmp(a, b))) {
      const frozen = candidate.artifacts.find((a) => a.id === id);
      if (!frozen || frozen.state !== 'built')
        return { counted: false, why: `report records ${id}, which the freeze record does not pin as built`, verdict };
      if (digest !== frozen.checksum)
        return {
          counted: false,
          why: `report's ${id} is ${String(digest)}, not the frozen ${frozen.checksum}`,
          verdict,
        };
    }
  }
  return candidate.buildTag
    ? { counted: true, why: `QUALIFIED real-host report for the frozen pre-release ${tag} and commit`, verdict }
    : { counted: true, why: 'QUALIFIED real-host report for this tag and commit', verdict };
}

const ANCHOR_IN_TEXT = /(?:try-hola\/)?\b(hola|apps)#(\d+)/;

function ownerActions(inputs: DecisionInputs): GoNoGo['ownerActions'] {
  const seen = new Set<string>(FIXED_OWNER_ACTIONS.map((a) => a.action));
  const derived: GoNoGo['ownerActions'] = [];
  const all: Blocker[] = [...inputs.ledger.tasks, ...inputs.ledger.gates].flatMap((e) => e.blockers);
  for (const b of all) {
    if (!b.open || !/\bowner\b/i.test(b.removableBy)) continue;
    const action = b.removableBy.replace(/\s+/g, ' ').trim();
    if (seen.has(action)) continue;
    seen.add(action);
    const m = ANCHOR_IN_TEXT.exec(b.what) ?? ANCHOR_IN_TEXT.exec(b.removableBy);
    derived.push({ action, ...(m ? { anchor: `${m[1]}#${m[2]}` } : {}) });
  }
  derived.sort((a, b) => cmp(a.action, b.action));
  return [...FIXED_OWNER_ACTIONS.map((a) => ({ ...a })), ...derived];
}

/**
 * The go/no-go decision (research R6). Pure: no clock, no environment, no I/O. NO-GO unless
 * every condition clears; `reasons` is sorted by gate then rule and is empty exactly when GO.
 */
export function decide(raw: DecisionInputs): GoNoGo {
  const inputs: DecisionInputs = { ...raw, ledger: normalizeLedger(raw.ledger) };
  const reasons: Reason[] = [];
  const fingerprintOfInputs = inputFingerprint(inputs);

  // 6. ledger validity (including no-high-risk-deferral)
  const ledgerErrors = errorsOf(validate(raw.ledger));
  if (ledgerErrors.length > 0) {
    reasons.push({
      rule: 'ledger-invalid',
      message: `${ledgerErrors.length} ledger violation(s), first: ${ledgerErrors[0]!.path}: ${ledgerErrors[0]!.rule}`,
    });
  }

  // 3. freeze record
  const candidateViolations = validateCandidate(inputs.candidate);
  const candidate = candidateViolations.length === 0 ? (inputs.candidate as CandidateFreeze) : null;
  const problems = candidate
    ? frozenProblems(candidate)
    : candidateViolations.map((v) => `${v.path}: ${v.rule}: ${v.message}`);
  if (problems.length > 0) {
    reasons.push({
      rule: 'candidate-not-frozen',
      message: `the candidate is not frozen: ${problems.length} problem(s), see candidate.problems`,
    });
  }
  const frozen = candidate !== null && problems.length === 0;
  const fingerprint = candidate ? candidate.fingerprint : null;

  // 1 + 2. gates
  const taskById = new Map(inputs.ledger.tasks.map((t) => [t.id, t]));
  const gateOrder = CATALOGUE.gates.map((g) => g.id);
  const gates = [...inputs.ledger.gates]
    .sort((a, b) => cmp(a.id, b.id))
    .map((g) => gateReport(g, taskById, fingerprint, reasons));
  for (const id of gateOrder)
    if (!gates.some((g) => g.id === id))
      reasons.push({ gate: id, rule: 'gate-not-verified', message: `${id} is missing from the ledger` });

  // 4. qualification reports
  const reports = inputs.qualification
    .map((q) => ({ file: q.file, ...reportCounts(q.report, candidate) }))
    .sort((a, b) => cmp(a.file, b.file));
  if (!reports.some((r) => r.counted)) {
    reasons.push({
      rule: 'no-qualified-report',
      message:
        reports.length === 0
          ? 'no real-host qualification report is committed'
          : 'no committed report is a QUALIFIED real-host run of this candidate tag and commit',
    });
  }

  // 5. preview
  const previewViolations = validatePreview(inputs.preview);
  const previewOk = previewViolations.length === 0;
  const preview = previewOk ? (inputs.preview as PreviewOutcomes) : null;
  const summary = preview
    ? summarize(preview, fingerprint ?? '')
    : { authorized: false, participants: 0, outcomes: 'none yet' as const, openCritical: [] as string[] };
  if (!preview)
    reasons.push({
      rule: 'preview-not-authorized',
      message: `the preview record is invalid: ${previewViolations[0]!.path}: ${previewViolations[0]!.rule}`,
    });
  else if (preview.authorization === null)
    reasons.push({ rule: 'preview-not-authorized', message: 'the owner has not authorized an external preview' });
  else {
    // A participant counts only with consent in force and an install actually attempted: a roster
    // of people who never tried is not a preview run.
    const active = preview.participants.filter(
      (p) => p.consent.withdrawn === null && p.steps.install !== 'not-attempted',
    ).length;
    if (active < preview.authorization.minParticipants) {
      reasons.push({
        rule: 'preview-too-few',
        message: `${active} consenting participant(s) attempted an install, the authorized minimum is ${preview.authorization.minParticipants}`,
      });
    }
    // FR-003: preview evidence for any other candidate does not count toward this decision.
    if (fingerprint === null || preview.candidate !== fingerprint) {
      reasons.push({
        rule: 'preview-stale-candidate',
        message: `the preview ran against ${preview.candidate ?? 'no candidate'}, not the current candidate fingerprint ${fingerprint ?? '(invalid freeze record)'}`,
      });
    }
  }
  for (const id of summary.openCritical) {
    reasons.push({
      rule: 'preview-critical-unretested',
      message: `critical preview issue ${id} has no passing retest on the current candidate fingerprint`,
    });
  }

  // 7. approval
  // An approval that does not satisfy approval.schema.json (no approver, no date) is no approval.
  // A non-GO decision is reported as approval-not-go below, so it is not a shape failure here.
  const approvalValid =
    validateApproval(inputs.approval).filter((p) => !p.startsWith('approval.json: approval.decision:')).length === 0;
  const rawApproval =
    approvalValid && isObj(inputs.approval) ? (inputs.approval as unknown as ApprovalFile).approval : null;
  const approval = isObj(rawApproval) ? (rawApproval as Record<string, unknown>) : null;
  let approvalState: GoNoGo['approval']['state'] = 'absent';
  if (approval)
    approvalState =
      approval.decision !== 'GO' ? 'not-go' : approval.inputFingerprint === fingerprintOfInputs ? 'matches' : 'stale';
  if (approvalState === 'absent')
    reasons.push({ rule: 'approval-absent', message: 'the owner has not recorded an approval' });
  if (approvalState === 'not-go')
    reasons.push({ rule: 'approval-not-go', message: 'the recorded approval is not a GO' });
  if (approvalState === 'stale')
    reasons.push({
      rule: 'approval-stale',
      message: 'the recorded approval was given for different inputs; the evidence changed after it',
    });

  reasons.sort((a, b) => cmp(a.gate ?? '', b.gate ?? '') || cmp(a.rule, b.rule) || cmp(a.message, b.message));

  const unmet = reasons.filter((r) => !r.rule.startsWith('approval-')).length;
  const request =
    unmet === 0
      ? `Ready for owner approval: set approval.inputFingerprint to ${fingerprintOfInputs} in docs/release/approval.json.`
      : `Not ready for approval: ${unmet} unmet condition(s); approval cannot be requested until they clear.`;

  const bundles = candidate?.catalog.bundles ?? [];
  const byLevel: Record<string, number> = {};
  for (const b of bundles) {
    const level = b.qualification?.level ?? 'unassessed';
    byLevel[level] = (byLevel[level] ?? 0) + 1;
  }
  const tasks = [...inputs.ledger.tasks].sort((a, b) => cmp(a.id, b.id));
  const residualRisks: GoNoGo['residualRisks'] = [
    ...tasks
      .filter((t) => t.risk && t.status !== 'Verified')
      .map((t) => ({ item: `task ${t.id}`, risk: t.risk!, status: t.status })),
    ...[...inputs.ledger.gates]
      .sort((a, b) => cmp(a.id, b.id))
      .filter((g) => g.risk && g.status !== 'Verified')
      .map((g) => ({ item: `gate ${g.id}`, risk: g.risk!, status: g.status })),
  ];

  return {
    schemaVersion: 1,
    decision: reasons.length === 0 ? 'GO' : 'NO-GO',
    inputFingerprint: fingerprintOfInputs,
    candidate: {
      version: candidate?.version ?? null,
      tagToBe: candidate?.tagToBe ?? null,
      platformCommit: candidate?.platform.commit ?? '',
      catalogCommit: candidate?.catalog.commit ?? '',
      fingerprint: fingerprint ?? '',
      frozen,
      problems,
    },
    gates,
    tasks: tasks.map(taskReport),
    qualification: { reports },
    catalog: {
      bundles: bundles.length,
      digestsResolved: bundles.filter((b) => b.digest !== null).length,
      byLevel: Object.fromEntries(Object.entries(byLevel).sort(([a], [b]) => cmp(a, b))),
      hostAssessed: bundles.filter(
        (b) => b.qualification && b.qualification.assessedBy !== '' && b.qualification.assessedBy !== 'registry-api',
      ).length,
    },
    preview: summary,
    residualRisks,
    ownerActions: ownerActions(inputs),
    approval: { state: approvalState, request },
    reasons,
  };
}
