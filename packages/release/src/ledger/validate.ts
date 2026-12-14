import { CATALOGUE, GROUPS, STATUSES } from './types';
import type { EvidenceItem, Ledger } from './types';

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
    out.push({ path: `${path}.ref`, rule: 'verified-evidence', message: 'ref must be a commit sha (>= 7 chars) or tag', severity: 'error' });
  }
  for (const key of ['command', 'environment'] as const) {
    if (!isNonEmptyString(e[key])) {
      out.push({ path: `${path}.${key}`, rule: 'verified-evidence', message: `${key} is required`, severity: 'error' });
    }
  }
  if (typeof e.result !== 'string' || !RESULTS.includes(e.result)) {
    out.push({ path: `${path}.result`, rule: 'result-shape', message: `result must be one of ${RESULTS.join('|')}`, severity: 'error' });
  }
  if (typeof e.date !== 'string' || !DATE_RE.test(e.date)) {
    out.push({ path: `${path}.date`, rule: 'verified-evidence', message: 'date must be YYYY-MM-DD', severity: 'error' });
  }
  if (e.counts !== undefined) {
    const c = e.counts as Record<string, unknown>;
    if (typeof c !== 'object' || c === null) {
      out.push({ path: `${path}.counts`, rule: 'result-shape', message: 'counts must be an object', severity: 'error' });
    } else {
      for (const [k, v] of Object.entries(c)) {
        if (!['pass', 'fail', 'skip'].includes(k) || !Number.isInteger(v)) {
          out.push({ path: `${path}.counts.${k}`, rule: 'result-shape', message: 'counts allow integer pass/fail/skip only', severity: 'error' });
        }
      }
    }
  }
  return out.length === start;
}

interface Entry {
  path: string;
  status: unknown;
  evidence: unknown;
  blockers: unknown;
  deferral: unknown;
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
      out.push({ path: `${path}.evidence`, rule: 'verified-evidence', message: 'Verified requires at least one complete evidence item', severity: 'error' });
    } else if (!evidence.some((ev, i) => complete[i] && (ev as EvidenceItem).result === 'pass')) {
      // A fail, a skip or an unresolved-access `blocked` result is evidence of something,
      // but never of the entry being verified.
      out.push({ path: `${path}.evidence`, rule: 'verified-evidence', message: 'Verified requires a complete evidence item whose result is pass', severity: 'error' });
    }
    blockers.forEach((b, i) => {
      if ((b as { open?: boolean })?.open === true) {
        out.push({ path: `${path}.blockers[${i}]`, rule: 'verified-unblocked', message: 'Verified cannot carry an open blocker', severity: 'error' });
      }
    });
  }
  if (status === 'In review' && evidence.length === 0) {
    out.push({ path: `${path}.evidence`, rule: 'in-review-evidence', message: 'In review without evidence', severity: 'warning' });
  }
  if (status === 'Deferred') {
    const d = entry.deferral as Record<string, unknown> | undefined;
    if (!d || !isNonEmptyString(d.reason) || !isNonEmptyString(d.approvedBy) || typeof d.approvedOn !== 'string' || !DATE_RE.test(d.approvedOn)) {
      out.push({ path: `${path}.deferral`, rule: 'deferred-approval', message: 'Deferred requires deferral.reason, approvedBy and approvedOn', severity: 'error' });
    }
  }
  blockers.forEach((b, i) => {
    const bb = b as Record<string, unknown>;
    if (!isNonEmptyString(bb?.what) || !isNonEmptyString(bb?.removableBy) || typeof bb?.open !== 'boolean' || typeof bb?.since !== 'string' || !DATE_RE.test(bb.since)) {
      out.push({ path: `${path}.blockers[${i}]`, rule: 'blocker-shape', message: 'blocker needs what, removableBy, since (YYYY-MM-DD) and open', severity: 'error' });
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
    checkEntry({ path: p, status: t.status, evidence: t.evidence, blockers: t.blockers, deferral: t.deferral }, out);
    if (cat) {
      if (t.priority !== cat.priority) err(`${p}.priority`, 'priority-group', `priority must be ${cat.priority} for task ${t.id}`);
      if (t.group !== cat.group) err(`${p}.group`, 'priority-group', `group must be ${cat.group} for task ${t.id}`);
    }
    if (!(GROUPS as readonly string[]).includes(t.group)) err(`${p}.group`, 'priority-group', `unknown group ${t.group}`);
    if (!PROMPT_RE.test(String(t.owningPrompt))) err(`${p}.owningPrompt`, 'owning-prompt', `owningPrompt ${JSON.stringify(t.owningPrompt)} must be 01..10`);
    for (const cp of t.contributingPrompts ?? []) {
      if (!PROMPT_RE.test(cp)) err(`${p}.contributingPrompts`, 'owning-prompt', `contributing prompt ${cp} must be 01..10`);
      if (cp === t.owningPrompt) err(`${p}.contributingPrompts`, 'owning-prompt', `contributingPrompts must not include the owningPrompt ${cp}`);
    }
    for (const a of t.anchors ?? []) {
      if (!ANCHOR_RE.test(a)) err(`${p}.anchors`, 'anchors', `anchor ${JSON.stringify(a)} must match ^(hola|apps)#\\d+$`);
    }
    if (!isNonEmptyString(t.owner)) err(`${p}.owner`, 'owner', 'owner must be a non-empty string (use "TBD")');
    for (const g of t.gates ?? []) {
      const gate = gateById.get(g);
      if (!gate) err(`${p}.gates`, 'gate-refs', `task ${t.id} references unknown gate ${g}`);
      else if (!gate.tasks.includes(t.id)) err(`${p}.gates`, 'gate-refs', `task ${t.id} lists gate ${g} but ${g}.tasks does not list ${t.id}`);
    }
  });

  gates.forEach((g, i) => {
    const p = `gates[${g.id ?? i}]`;
    checkEntry({ path: p, status: g.status, evidence: g.evidence, blockers: g.blockers, deferral: g.deferral }, out);
    for (const tid of g.tasks ?? []) {
      const task = taskById.get(tid);
      if (!task) err(`${p}.tasks`, 'gate-refs', `gate ${g.id} references unknown task ${tid}`);
      else if (!task.gates.includes(g.id)) err(`${p}.tasks`, 'gate-refs', `gate ${g.id} lists task ${tid} but task ${tid}.gates does not list ${g.id}`);
    }
  });

  return out;
}

export function errorsOf(violations: Violation[]): Violation[] {
  return violations.filter((v) => v.severity === 'error');
}
