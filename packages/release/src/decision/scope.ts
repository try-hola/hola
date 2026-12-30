/**
 * The two decisions and what each one needs (docs/release/decisions.json).
 *
 * The owner split the single go/no-go in two: a **release** decision (can the frozen candidate
 * be tagged and published?) and an **announcement** decision (can the public announcement go
 * out?). The announcement needs everything the release needs, plus its own gates and
 * requirements. Which gate sits on which decision is data, so a placement is a one-line edit;
 * the rules below keep any edit honest.
 */
import { CATALOGUE } from '../ledger/types';
import type { Ledger, Risk } from '../ledger/types';
import type { Violation } from '../ledger/validate';

export const DECISIONS = ['release', 'announcement'] as const;
export type DecisionName = (typeof DECISIONS)[number];

export interface ScopeEntry {
  title: string;
  question: string;
  /** The announcement includes the release: every gate and requirement the release needs. */
  includes?: 'release';
  gates: string[];
  requirements: string[];
}

export interface DecisionsFile {
  $comment?: string;
  schemaVersion: 1;
  decisions: { release: ScopeEntry; announcement: ScopeEntry };
  /** Why each gate sits where it does, keyed by gate id. Rendered into the reports. */
  placement: Record<string, string>;
  /** Not decided: recorded so nobody mistakes them for decisions. */
  proposals: string[];
}

/** One decision with `includes` resolved. */
export interface ResolvedScope {
  decision: DecisionName;
  title: string;
  question: string;
  gates: string[];
  requirements: string[];
  /** Gates and requirements that come from an included decision. */
  inherited: string[];
  /** Catalogue gates this decision does not need (decided by the other one). */
  elsewhere: string[];
  /** Why each catalogue gate sits where it does (both decisions' gates). */
  placement: Record<string, string>;
  proposals: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const highRisk = (r: Risk | undefined): boolean => Boolean(r && (r.severity === 'critical' || r.severity === 'high'));

/**
 * Validates decisions.json against the catalogue and the ledger. Rule ids: `shape`, `gate-ids`,
 * `requirement-ids`, `high-risk-outside-release`. A critical or high security or data-loss item
 * may never be Deferred (ledger rule `no-high-risk-deferral`); moving its gate to the
 * announcement would defer it past the release by another name, so that is refused here.
 */
export function validateScopes(input: unknown, ledger: Ledger | null): Violation[] {
  const out: Violation[] = [];
  const err = (path: string, rule: string, message: string) => out.push({ path, rule, message, severity: 'error' });
  if (!isObj(input)) {
    err('$', 'shape', 'decisions.json must be a JSON object');
    return out;
  }
  if (input.schemaVersion !== 1) err('schemaVersion', 'shape', 'schemaVersion must be 1');
  const decisions = isObj(input.decisions) ? input.decisions : null;
  if (!decisions) {
    err('decisions', 'shape', 'decisions must be an object with release and announcement');
    return out;
  }
  for (const k of Object.keys(decisions))
    if (!(DECISIONS as readonly string[]).includes(k)) err(`decisions.${k}`, 'shape', `unknown decision ${k}`);
  for (const name of DECISIONS) {
    const d = decisions[name];
    const p = `decisions.${name}`;
    if (!isObj(d)) {
      err(p, 'shape', `${name} must be an object`);
      continue;
    }
    if (!nonEmpty(d.title)) err(`${p}.title`, 'shape', 'title must be a non-empty string');
    if (!nonEmpty(d.question)) err(`${p}.question`, 'shape', 'question must be a non-empty string');
    if (!isStrings(d.gates)) err(`${p}.gates`, 'shape', 'gates must be an array of gate ids');
    if (!isStrings(d.requirements))
      err(`${p}.requirements`, 'shape', 'requirements must be an array of requirement ids');
    if (name === 'release' && d.includes !== undefined)
      err(`${p}.includes`, 'shape', 'the release decision includes nothing');
    if (name === 'announcement' && d.includes !== 'release')
      err(`${p}.includes`, 'shape', 'the announcement decision must include "release"');
  }
  if (!isObj(input.placement) || !Object.values(input.placement).every(nonEmpty))
    err('placement', 'shape', 'placement must map gate ids to a non-empty reason');
  if (!isStrings(input.proposals) || !input.proposals.every(nonEmpty))
    err('proposals', 'shape', 'proposals must be an array of non-empty strings');
  if (out.length > 0) return out;

  const rel = decisions.release as unknown as ScopeEntry;
  const ann = decisions.announcement as unknown as ScopeEntry;
  const catalogue = CATALOGUE.gates.map((g) => g.id);

  // gate-ids: every catalogue gate sits on exactly one decision, and has a placement reason.
  const placed = new Map<string, string[]>();
  for (const [name, d] of [
    ['release', rel],
    ['announcement', ann],
  ] as const) {
    d.gates.forEach((g, i) => {
      if (!catalogue.includes(g)) err(`decisions.${name}.gates[${i}]`, 'gate-ids', `unknown gate ${g}`);
      placed.set(g, [...(placed.get(g) ?? []), name]);
    });
  }
  for (const g of catalogue) {
    const on = placed.get(g) ?? [];
    if (on.length === 0) err('decisions', 'gate-ids', `gate ${g} is on no decision`);
    if (on.length > 1)
      err(
        'decisions',
        'gate-ids',
        `gate ${g} is listed ${on.length} times (${on.join(', ')}); the announcement already includes the release`,
      );
  }
  for (const k of Object.keys(input.placement as object))
    if (!catalogue.includes(k)) err(`placement.${k}`, 'gate-ids', `placement names unknown gate ${k}`);
  for (const g of catalogue)
    if (!(g in (input.placement as object))) err('placement', 'gate-ids', `gate ${g} has no placement reason`);

  // requirement-ids: known to the ledger, on exactly one decision.
  const known = new Set((ledger?.requirements ?? []).map((r) => r.id));
  const reqSeen = new Set<string>();
  for (const [name, d] of [
    ['release', rel],
    ['announcement', ann],
  ] as const) {
    d.requirements.forEach((r, i) => {
      if (ledger && !known.has(r))
        err(`decisions.${name}.requirements[${i}]`, 'requirement-ids', `requirement ${r} is not in the ledger`);
      if (reqSeen.has(r))
        err(`decisions.${name}.requirements[${i}]`, 'requirement-ids', `requirement ${r} is listed twice`);
      reqSeen.add(r);
    });
  }

  // high-risk-outside-release
  if (ledger) {
    const tasks = new Map(ledger.tasks.map((t) => [t.id, t]));
    for (const g of ann.gates) {
      const gate = ledger.gates.find((x) => x.id === g);
      const linked = [
        ...new Set([...(CATALOGUE.gates.find((c) => c.id === g)?.tasks ?? []), ...(gate?.tasks ?? [])]),
      ].sort();
      if (highRisk(gate?.risk))
        err(
          `decisions.announcement.gates`,
          'high-risk-outside-release',
          `gate ${g} carries a ${gate!.risk!.class}/${gate!.risk!.severity} risk, so it must stay on the release decision`,
        );
      for (const id of linked) {
        const t = tasks.get(id);
        if (t && highRisk(t.risk))
          err(
            `decisions.announcement.gates`,
            'high-risk-outside-release',
            `gate ${g} links task ${id} (${t.risk!.class}/${t.risk!.severity}), so it must stay on the release decision`,
          );
      }
    }
    for (const r of ann.requirements) {
      const req = ledger.requirements?.find((x) => x.id === r);
      if (req && highRisk(req.risk))
        err(
          `decisions.announcement.requirements`,
          'high-risk-outside-release',
          `requirement ${r} carries a ${req.risk!.class}/${req.risk!.severity} risk, so it must stay on the release decision`,
        );
    }
  }
  return out;
}

/**
 * The gates and requirements one decision needs. With an invalid decisions file it fails
 * closed: every catalogue gate and every ledger requirement, so a broken split can never make a
 * decision easier to pass.
 */
export function resolveScope(
  input: unknown,
  ledger: Ledger | null,
  decision: DecisionName,
): { scope: ResolvedScope; violations: Violation[] } {
  const violations = validateScopes(input, ledger);
  const all = CATALOGUE.gates.map((g) => g.id);
  if (violations.length > 0) {
    // Every requirement the ledger holds, plus any the broken file still names.
    const named: string[] = [];
    const ds = isObj(input) && isObj(input.decisions) ? input.decisions : {};
    for (const d of Object.values(ds)) if (isObj(d) && isStrings(d.requirements)) named.push(...d.requirements);
    const requirements = [...new Set([...(ledger?.requirements ?? []).map((r) => r.id), ...named])].sort();
    return {
      scope: {
        decision,
        title: decision === 'release' ? 'Release decision' : 'Announcement decision',
        question: 'decisions.json is invalid; every gate and requirement applies',
        gates: all,
        requirements,
        inherited: [],
        elsewhere: [],
        placement: {},
        proposals: [],
      },
      violations,
    };
  }
  const f = input as DecisionsFile;
  const own = f.decisions[decision];
  const base = own.includes ? f.decisions[own.includes] : null;
  const gates = [...new Set([...(base?.gates ?? []), ...own.gates])].sort();
  const requirements = [...new Set([...(base?.requirements ?? []), ...own.requirements])].sort();
  const inherited = [...(base?.gates ?? []), ...(base?.requirements ?? [])].sort();
  return {
    scope: {
      decision,
      title: own.title,
      question: own.question,
      gates,
      requirements,
      inherited,
      elsewhere: all.filter((g) => !gates.includes(g)),
      placement: Object.fromEntries(all.map((g) => [g, f.placement[g]!])),
      proposals: [...f.proposals],
    },
    violations,
  };
}
