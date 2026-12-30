import { CATALOGUE, GROUPS, STATUSES } from './types';
import type { EvidenceItem, Ledger, Risk } from './types';

export interface Violation {
  path: string;
  rule: string;
  message: string;
  severity: 'error' | 'warning';
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ANCHOR_RE = /^(hola|apps)#\d+$/;
const PROMPT_RE = /^(0[1-9]|10)$/;
const RESULTS = ['pass', 'fail', 'skip', 'blocked'];
const HEX64_RE = /^[0-9a-f]{64}$/;
const RISK_CLASSES = ['security', 'data-loss'];
const RISK_SEVERITIES = ['critical', 'high', 'medium', 'low'];
/** Tasks 01-14 are the security, data-loss and release-integrity items that must carry a risk (spec 022 R2). */
const RISK_REQUIRED_MAX_TASK = 14;
const REQUIREMENT_ID_RE = /^R\d{2}$/;

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function checkEvidence(ev: unknown, path: string, out: Violation[]): ev is EvidenceItem {
  const start = out.length;
  if (typeof ev !== 'object' || ev === null) {
    out.push({ path, rule: 'result-shape', message: 'evidence item must be an object', severity: 'error' });
    return false;
  }
  const e = ev as Record<string, unknown>;
  if (typeof e.ref !== 'string' || e.ref.length < 7) {
    out.push({
      path: `${path}.ref`,
      rule: 'verified-evidence',
      message: 'ref must be a commit sha (>= 7 chars) or tag',
      severity: 'error',
    });
  }
  for (const key of ['command', 'environment'] as const) {
    if (!isNonEmptyString(e[key])) {
      out.push({ path: `${path}.${key}`, rule: 'verified-evidence', message: `${key} is required`, severity: 'error' });
    }
  }
  if (typeof e.result !== 'string' || !RESULTS.includes(e.result)) {
    out.push({
      path: `${path}.result`,
      rule: 'result-shape',
      message: `result must be one of ${RESULTS.join('|')}`,
      severity: 'error',
    });
  }
  if (typeof e.date !== 'string' || !DATE_RE.test(e.date)) {
    out.push({
      path: `${path}.date`,
      rule: 'verified-evidence',
      message: 'date must be YYYY-MM-DD',
      severity: 'error',
    });
  }
  if (e.counts !== undefined) {
    const c = e.counts as Record<string, unknown>;
    if (typeof c !== 'object' || c === null) {
      out.push({
        path: `${path}.counts`,
        rule: 'result-shape',
        message: 'counts must be an object',
        severity: 'error',
      });
    } else {
      for (const [k, v] of Object.entries(c)) {
        if (!['pass', 'fail', 'skip'].includes(k) || !Number.isInteger(v)) {
          out.push({
            path: `${path}.counts.${k}`,
            rule: 'result-shape',
            message: 'counts allow integer pass/fail/skip only',
            severity: 'error',
          });
        }
      }
    }
  }
  if (e.candidate !== undefined && (typeof e.candidate !== 'string' || !HEX64_RE.test(e.candidate))) {
    out.push({
      path: `${path}.candidate`,
      rule: 'candidate-shape',
      message: 'candidate must be 64 lowercase hex characters',
      severity: 'error',
    });
  }
  return out.length === start;
}

/** True when an evidence item has every field the ledger requires (what `Verified` rests on). */
export function isCompleteEvidence(ev: unknown): ev is EvidenceItem {
  return checkEvidence(ev, 'evidence', []);
}

/** Validates a `risk` object; returns it when well-formed, otherwise null (after pushing violations). */
function checkRisk(risk: unknown, path: string, out: Violation[]): Risk | null {
  const err = (p: string, message: string) => out.push({ path: p, rule: 'risk-shape', message, severity: 'error' });
  if (typeof risk !== 'object' || risk === null || Array.isArray(risk)) {
    err(`${path}.risk`, 'risk must be an object');
    return null;
  }
  const r = risk as Record<string, unknown>;
  const start = out.length;
  if (typeof r.class !== 'string' || !RISK_CLASSES.includes(r.class))
    err(`${path}.risk.class`, `class must be one of ${RISK_CLASSES.join('|')}`);
  if (typeof r.severity !== 'string' || !RISK_SEVERITIES.includes(r.severity))
    err(`${path}.risk.severity`, `severity must be one of ${RISK_SEVERITIES.join('|')}`);
  if (!Array.isArray(r.issues)) err(`${path}.risk.issues`, 'issues must be an array of hola#N / apps#N anchors');
  else {
    r.issues.forEach((a, i) => {
      if (typeof a !== 'string' || !ANCHOR_RE.test(a))
        err(`${path}.risk.issues[${i}]`, `issue ${JSON.stringify(a)} must match ^(hola|apps)#\\d+$`);
    });
  }
  return out.length === start ? (risk as Risk) : null;
}

interface Entry {
  path: string;
  status: unknown;
  evidence: unknown;
  blockers: unknown;
  deferral: unknown;
  risk?: unknown;
}

function checkEntry(entry: Entry, out: Violation[]): void {
  const { path, status } = entry;
  if (typeof status !== 'string' || !(STATUSES as readonly string[]).includes(status)) {
    out.push({
      path: `${path}.status`,
      rule: 'status-vocab',
      message: `status ${JSON.stringify(status)} is not one of ${STATUSES.join(' | ')}`,
      severity: 'error',
    });
    return;
  }
  const evidence = Array.isArray(entry.evidence) ? entry.evidence : [];
  const blockers = Array.isArray(entry.blockers) ? entry.blockers : [];
  const complete = evidence.map((ev, i) => checkEvidence(ev, `${path}.evidence[${i}]`, out));
  if (status === 'Verified') {
    if (!complete.some(Boolean)) {
      out.push({
        path: `${path}.evidence`,
        rule: 'verified-evidence',
        message: 'Verified requires at least one complete evidence item',
        severity: 'error',
      });
    } else if (!evidence.some((ev, i) => complete[i] && (ev as EvidenceItem).result === 'pass')) {
      // A fail, a skip or an unresolved-access `blocked` result is evidence of something,
      // but never of the entry being verified.
      out.push({
        path: `${path}.evidence`,
        rule: 'verified-evidence',
        message: 'Verified requires a complete evidence item whose result is pass',
        severity: 'error',
      });
    }
    blockers.forEach((b, i) => {
      if ((b as { open?: boolean })?.open === true) {
        out.push({
          path: `${path}.blockers[${i}]`,
          rule: 'verified-unblocked',
          message: 'Verified cannot carry an open blocker',
          severity: 'error',
        });
      }
    });
  }
  if (status === 'In review' && evidence.length === 0) {
    out.push({
      path: `${path}.evidence`,
      rule: 'in-review-evidence',
      message: 'In review without evidence',
      severity: 'warning',
    });
  }
  if (status === 'Deferred') {
    const d = entry.deferral as Record<string, unknown> | undefined;
    if (
      !d ||
      !isNonEmptyString(d.reason) ||
      !isNonEmptyString(d.approvedBy) ||
      typeof d.approvedOn !== 'string' ||
      !DATE_RE.test(d.approvedOn)
    ) {
      out.push({
        path: `${path}.deferral`,
        rule: 'deferred-approval',
        message: 'Deferred requires deferral.reason, approvedBy and approvedOn',
        severity: 'error',
      });
    }
    const risk = entry.risk === undefined ? null : (entry.risk as Partial<Risk> | null);
    if (
      risk &&
      (risk.class === 'security' || risk.class === 'data-loss') &&
      (risk.severity === 'critical' || risk.severity === 'high')
    ) {
      out.push({
        path,
        rule: 'no-high-risk-deferral',
        message: `${risk.class}/${risk.severity} items cannot be Deferred; resolve them or keep them In progress with an open blocker`,
        severity: 'error',
      });
    }
  }
  if (entry.risk !== undefined) checkRisk(entry.risk, path, out);
  blockers.forEach((b, i) => {
    const bb = b as Record<string, unknown>;
    if (
      !isNonEmptyString(bb?.what) ||
      !isNonEmptyString(bb?.removableBy) ||
      typeof bb?.open !== 'boolean' ||
      typeof bb?.since !== 'string' ||
      !DATE_RE.test(bb.since)
    ) {
      out.push({
        path: `${path}.blockers[${i}]`,
        rule: 'blocker-shape',
        message: 'blocker needs what, removableBy, since (YYYY-MM-DD) and open',
        severity: 'error',
      });
    }
  });
}

/** Validate a ledger against research R3. Returns every violation; warnings have severity 'warning'. */
export function validate(ledger: Ledger): Violation[] {
  const out: Violation[] = [];
  const err = (path: string, rule: string, message: string) => out.push({ path, rule, message, severity: 'error' });

  if (ledger.schemaVersion !== 1) err('schemaVersion', 'schema-version', 'schemaVersion must be 1');
  if (JSON.stringify(ledger.statusVocabulary) !== JSON.stringify(STATUSES)) {
    err('statusVocabulary', 'status-vocab', 'statusVocabulary must equal the fixed five-value vocabulary');
  }
  const tasks = Array.isArray(ledger.tasks) ? ledger.tasks : [];
  const gates = Array.isArray(ledger.gates) ? ledger.gates : [];

  // exact-ids
  const catTaskIds = CATALOGUE.tasks.map((t) => t.id);
  const catGateIds = CATALOGUE.gates.map((g) => g.id);
  const seenTasks = new Set<string>();
  tasks.forEach((t, i) => {
    if (seenTasks.has(t.id)) err(`tasks[${i}].id`, 'exact-ids', `duplicate task id ${t.id}`);
    seenTasks.add(t.id);
    if (!catTaskIds.includes(t.id)) err(`tasks[${i}].id`, 'exact-ids', `unknown task id ${t.id}`);
  });
  for (const id of catTaskIds) if (!seenTasks.has(id)) err(`tasks[${id}]`, 'exact-ids', `missing task ${id}`);
  const seenGates = new Set<string>();
  gates.forEach((g, i) => {
    if (seenGates.has(g.id)) err(`gates[${i}].id`, 'exact-ids', `duplicate gate id ${g.id}`);
    seenGates.add(g.id);
    if (!catGateIds.includes(g.id)) err(`gates[${i}].id`, 'exact-ids', `unknown gate id ${g.id}`);
  });
  for (const id of catGateIds) if (!seenGates.has(id)) err(`gates[${id}]`, 'exact-ids', `missing gate ${id}`);

  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const gateById = new Map(gates.map((g) => [g.id, g]));

  tasks.forEach((t, i) => {
    const p = `tasks[${t.id ?? i}]`;
    const cat = CATALOGUE.tasks.find((c) => c.id === t.id);
    checkEntry(
      { path: p, status: t.status, evidence: t.evidence, blockers: t.blockers, deferral: t.deferral, risk: t.risk },
      out,
    );
    if (cat) {
      if (t.priority !== cat.priority)
        err(`${p}.priority`, 'priority-group', `priority must be ${cat.priority} for task ${t.id}`);
      if (t.group !== cat.group) err(`${p}.group`, 'priority-group', `group must be ${cat.group} for task ${t.id}`);
    }
    if (!(GROUPS as readonly string[]).includes(t.group))
      err(`${p}.group`, 'priority-group', `unknown group ${t.group}`);
    if (!PROMPT_RE.test(String(t.owningPrompt)))
      err(`${p}.owningPrompt`, 'owning-prompt', `owningPrompt ${JSON.stringify(t.owningPrompt)} must be 01..10`);
    for (const cp of t.contributingPrompts ?? []) {
      if (!PROMPT_RE.test(cp))
        err(`${p}.contributingPrompts`, 'owning-prompt', `contributing prompt ${cp} must be 01..10`);
      if (cp === t.owningPrompt)
        err(`${p}.contributingPrompts`, 'owning-prompt', `contributingPrompts must not include the owningPrompt ${cp}`);
    }
    for (const a of t.anchors ?? []) {
      if (!ANCHOR_RE.test(a))
        err(`${p}.anchors`, 'anchors', `anchor ${JSON.stringify(a)} must match ^(hola|apps)#\\d+$`);
    }
    if (Number(t.id) <= RISK_REQUIRED_MAX_TASK && t.risk === undefined) {
      err(`${p}`, 'risk-required', `task ${t.id} must carry a risk { class, severity, issues }`);
    }
    if (!isNonEmptyString(t.owner)) err(`${p}.owner`, 'owner', 'owner must be a non-empty string (use "TBD")');
    for (const g of t.gates ?? []) {
      const gate = gateById.get(g);
      if (!gate) err(`${p}.gates`, 'gate-refs', `task ${t.id} references unknown gate ${g}`);
      else if (!gate.tasks.includes(t.id))
        err(`${p}.gates`, 'gate-refs', `task ${t.id} lists gate ${g} but ${g}.tasks does not list ${t.id}`);
    }
  });

  gates.forEach((g, i) => {
    const p = `gates[${g.id ?? i}]`;
    checkEntry(
      { path: p, status: g.status, evidence: g.evidence, blockers: g.blockers, deferral: g.deferral, risk: g.risk },
      out,
    );
    for (const tid of g.tasks ?? []) {
      const task = taskById.get(tid);
      if (!task) err(`${p}.tasks`, 'gate-refs', `gate ${g.id} references unknown task ${tid}`);
      else if (!task.gates.includes(g.id))
        err(`${p}.tasks`, 'gate-refs', `gate ${g.id} lists task ${tid} but task ${tid}.gates does not list ${g.id}`);
    }
  });

  if (ledger.requirements !== undefined) {
    if (!Array.isArray(ledger.requirements))
      err('requirements', 'requirement-shape', 'requirements must be an array when present');
    else {
      const seen = new Set<string>();
      ledger.requirements.forEach((r, i) => {
        const p = `requirements[${typeof r?.id === 'string' ? r.id : i}]`;
        if (typeof r !== 'object' || r === null) return err(p, 'requirement-shape', 'requirement must be an object');
        if (typeof r.id !== 'string' || !REQUIREMENT_ID_RE.test(r.id))
          err(`${p}.id`, 'requirement-shape', 'requirement id must look like R01');
        else if (seen.has(r.id)) err(`${p}.id`, 'requirement-shape', `duplicate requirement id ${r.id}`);
        seen.add(String(r.id));
        if (!isNonEmptyString(r.title)) err(`${p}.title`, 'requirement-shape', 'title must be a non-empty string');
        if (!isNonEmptyString(r.owner)) err(`${p}.owner`, 'owner', 'owner must be a non-empty string (use "TBD")');
        checkEntry(
          { path: p, status: r.status, evidence: r.evidence, blockers: r.blockers, deferral: r.deferral, risk: r.risk },
          out,
        );
      });
    }
  }

  return out;
}

export function errorsOf(violations: Violation[]): Violation[] {
  return violations.filter((v) => v.severity === 'error');
}
