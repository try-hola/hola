import { scanText } from '../launch/sanitize';
import type { Violation } from '../ledger/validate';
import { EXPERIENCE, HARDWARE, OUTCOMES, SEVERITIES, STEPS } from './types';
import type { PreviewOutcomes, PreviewSummary } from './types';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const PARTICIPANT_RE = /^P\d{2}$/;
const ISSUE_RE = /^PV-\d{3}$/;
const LINK_RE = /^https:\/\/github\.com\/try-hola\//;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isDate = (v: unknown): boolean => typeof v === 'string' && DATE_RE.test(v);

/** Every string value in the record with its path, so each can go through the sanitize scanner. */
function strings(v: unknown, path: string, out: Array<[string, string]>): void {
  if (typeof v === 'string') out.push([path, v]);
  else if (Array.isArray(v)) v.forEach((x, i) => strings(x, `${path}[${i}]`, out));
  else if (isObj(v)) for (const [k, x] of Object.entries(v)) strings(x, path ? `${path}.${k}` : k, out);
}

/** Validates an outcome record (data-model.md section 4). Never throws on malformed input. */
export function validatePreview(input: unknown): Violation[] {
  const out: Violation[] = [];
  const err = (path: string, rule: string, message: string) => out.push({ path, rule, message, severity: 'error' });
  if (!isObj(input)) {
    err('$', 'shape', 'preview outcomes must be a JSON object');
    return out;
  }
  const r = input;
  if (r.schemaVersion !== 1) err('schemaVersion', 'shape', 'schemaVersion must be 1');
  if (r.candidate !== null && (typeof r.candidate !== 'string' || !HEX64_RE.test(r.candidate))) err('candidate', 'shape', 'candidate must be null or 64 lowercase hex characters');

  const auth = r.authorization;
  let authorized = false;
  if (auth === null) authorized = false;
  else if (!isObj(auth)) err('authorization', 'shape', 'authorization must be null or an object');
  else {
    authorized = true;
    if (!nonEmpty(auth.approvedBy)) err('authorization.approvedBy', 'shape', 'approvedBy must be a non-empty string');
    if (!isDate(auth.approvedOn)) err('authorization.approvedOn', 'shape', 'approvedOn must be YYYY-MM-DD');
    if (!nonEmpty(auth.channel)) err('authorization.channel', 'shape', 'channel must be a non-empty string');
    if (!Number.isInteger(auth.minParticipants) || (auth.minParticipants as number) < 5) err('authorization.minParticipants', 'authorization', 'minParticipants must be an integer of at least 5');
    if (!Number.isInteger(auth.maxParticipants) || (auth.maxParticipants as number) > 10) err('authorization.maxParticipants', 'authorization', 'maxParticipants must be an integer of at most 10');
    if (Number.isInteger(auth.minParticipants) && Number.isInteger(auth.maxParticipants) && (auth.minParticipants as number) > (auth.maxParticipants as number)) {
      err('authorization', 'authorization', 'minParticipants must not exceed maxParticipants');
    }
  }
  if (r.authorization === undefined) err('authorization', 'shape', 'authorization must be present (null until the owner authorizes recruitment)');

  const participants = Array.isArray(r.participants) ? r.participants : null;
  const issues = Array.isArray(r.issues) ? r.issues : null;
  if (!participants) err('participants', 'shape', 'participants must be an array');
  if (!issues) err('issues', 'shape', 'issues must be an array');

  const ids: string[] = [];
  if (participants) {
    if (participants.length > 0 && !authorized) err('participants', 'participants', 'participants require a non-null authorization');
    if (participants.length > 0 && r.candidate === null) err('candidate', 'participants', 'candidate must name the fingerprint the preview ran against when there are participants');
    if (authorized && participants.length > (auth as { maxParticipants?: number }).maxParticipants!) err('participants', 'participants', 'more participants than the authorized maximum');
    participants.forEach((p, i) => {
      const path = `participants[${i}]`;
      if (!isObj(p)) return err(path, 'shape', 'participant must be an object');
      if (typeof p.id !== 'string' || !PARTICIPANT_RE.test(p.id)) err(`${path}.id`, 'shape', 'id must look like P01');
      else ids.push(p.id);
      if (!(HARDWARE as readonly unknown[]).includes(p.hardware)) err(`${path}.hardware`, 'shape', `hardware must be one of ${HARDWARE.join('|')}`);
      if (!(EXPERIENCE as readonly unknown[]).includes(p.experience)) err(`${path}.experience`, 'shape', `experience must be one of ${EXPERIENCE.join('|')}`);
      if (!nonEmpty(p.os)) err(`${path}.os`, 'shape', 'os must be a non-empty category string');
      const consent = isObj(p.consent) ? p.consent : null;
      if (!consent || !isDate(consent.given) || (consent.withdrawn !== null && !isDate(consent.withdrawn))) err(`${path}.consent`, 'shape', 'consent needs given (date) and withdrawn (date or null)');
      const steps = isObj(p.steps) ? p.steps : null;
      if (!steps) err(`${path}.steps`, 'shape', 'steps must be an object');
      else {
        for (const s of STEPS) if (!(OUTCOMES as readonly unknown[]).includes(steps[s])) err(`${path}.steps.${s}`, 'shape', `${s} must be one of ${OUTCOMES.join('|')}`);
      }
      if (p.diagnostics !== 'none' && p.diagnostics !== 'shared-sanitized') err(`${path}.diagnostics`, 'shape', 'diagnostics must be none or shared-sanitized');
      if (consent && consent.withdrawn !== null && consent.withdrawn !== undefined) {
        if (steps && STEPS.some((s) => steps[s] !== 'not-attempted')) err(`${path}.steps`, 'withdrawn', 'a withdrawn participant keeps no step outcome beyond not-attempted');
        if (p.diagnostics === 'shared-sanitized') err(`${path}.diagnostics`, 'withdrawn', 'a withdrawn participant keeps no diagnostics');
      }
    });
    if (new Set(ids).size !== ids.length) err('participants', 'participants', 'participant ids must be unique');
    if (ids.some((id, i) => i > 0 && id < ids[i - 1]!)) err('participants', 'participants', 'participants must be sorted by id');
  }

  if (issues) {
    const issueIds: string[] = [];
    issues.forEach((x, i) => {
      const path = `issues[${i}]`;
      if (!isObj(x)) return err(path, 'shape', 'issue must be an object');
      if (typeof x.id !== 'string' || !ISSUE_RE.test(x.id)) err(`${path}.id`, 'shape', 'id must look like PV-001');
      else issueIds.push(x.id);
      if (!(SEVERITIES as readonly unknown[]).includes(x.severity)) err(`${path}.severity`, 'shape', `severity must be one of ${SEVERITIES.join('|')}`);
      if (!Array.isArray(x.links)) err(`${path}.links`, 'shape', 'links must be an array');
      else x.links.forEach((l, j) => {
        if (typeof l !== 'string' || !LINK_RE.test(l)) err(`${path}.links[${j}]`, 'issues', 'links must be https://github.com/try-hola/… URLs');
      });
      if (!Array.isArray(x.participants)) err(`${path}.participants`, 'shape', 'participants must be an array');
      else x.participants.forEach((pid, j) => {
        if (typeof pid !== 'string' || !ids.includes(pid)) err(`${path}.participants[${j}]`, 'issues', `${String(pid)} is not a participant in this record`);
      });
      const rt = x.retest;
      if (rt !== null && rt !== undefined) {
        if (!isObj(rt)) err(`${path}.retest`, 'shape', 'retest must be null or an object');
        else {
          if (typeof rt.candidate !== 'string' || !HEX64_RE.test(rt.candidate)) err(`${path}.retest.candidate`, 'shape', 'retest.candidate must be 64 lowercase hex characters');
          if (rt.result !== 'pass' && rt.result !== 'fail') err(`${path}.retest.result`, 'shape', 'retest.result must be pass or fail');
          if (!isDate(rt.date)) err(`${path}.retest.date`, 'shape', 'retest.date must be YYYY-MM-DD');
        }
      } else if (rt === undefined) err(`${path}.retest`, 'shape', 'retest must be present (null until retested)');
    });
    if (new Set(issueIds).size !== issueIds.length) err('issues', 'issues', 'issue ids must be unique');
    if (issueIds.some((id, i) => i > 0 && id < issueIds[i - 1]!)) err('issues', 'issues', 'issues must be sorted by id');
  }

  // Sanitization: no emails, hostnames, tokens, home paths or non-documentation addresses anywhere.
  const all: Array<[string, string]> = [];
  strings(r, '', all);
  for (const [path, text] of all) {
    for (const f of scanText(text, path, { secrets: [], deny: [] }, -1)) err(path, 'sanitize', `${f.rule}: ${f.hint}`);
  }
  return out;
}

/** Counts per step outcome and the critical issues without a passing retest on `fingerprint`. */
export function summarize(outcomes: PreviewOutcomes, fingerprint: string): PreviewSummary {
  const authorized = outcomes.authorization !== null;
  const people = outcomes.participants;
  const openCritical = outcomes.issues
    .filter((i) => i.severity === 'critical' && !(i.retest && i.retest.result === 'pass' && i.retest.candidate === fingerprint))
    .map((i) => i.id)
    .sort();
  if (people.length === 0) return { authorized, participants: 0, outcomes: 'none yet', openCritical };
  const counts: Record<string, number> = {};
  for (const s of STEPS) for (const o of OUTCOMES) counts[`${s}.${o}`] = 0;
  let withdrawn = 0;
  for (const p of people) {
    if (p.consent.withdrawn !== null) withdrawn++;
    for (const s of STEPS) counts[`${s}.${p.steps[s]}`]!++;
  }
  counts.withdrawn = withdrawn;
  return { authorized, participants: people.length, outcomes: counts, openCritical };
}
