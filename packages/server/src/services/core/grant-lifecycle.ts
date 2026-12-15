/**
 * Grant lifecycle across upgrades and on a running deployment (spec 012, US3).
 *
 * `promote` used to have no consent step at all (#531): an upgrade that added a
 * provider role ran without the access the role needs (or, for a legacy
 * `apps-data` install, quietly kept access nobody consented to), and one that
 * removed a role kept the grant on record. This module computes what an upgrade
 * changes — carried, added, removed — for provider grants and elevated
 * permissions, decides whether the request answered every added grant, and
 * produces the records and history entries to write. Pure: the deployment
 * service applies the result.
 */

import { providerGrantsFor, grantKindsFor, type ProviderGrantKind } from '@hola/shared/contracts';
import {
  ELEVATED_IMPACT,
  elevatedGrantId,
  type AppSecurityConfig,
  type ElevatedGrantRecord,
  type ElevatedPermissionType,
  type GrantDelta,
  type GrantHistoryEntry,
  type GrantRef,
  type LegacyElevatedGrants,
} from '@hola/shared';

import { declaredElevatedGrants } from './elevated-grants';

/** The id the legacy `consumes: apps-data` access is listed under in a delta and in history. */
export const LEGACY_APPS_DATA_GRANT = 'legacy:apps-data';
const BACKUP_REF = 'backup@1';

/** What the deployment holds today. */
export interface HeldGrants {
  grantedContracts?: string[];
  legacyGrantedPrivileges?: string[];
  grantedElevated?: ElevatedGrantRecord[];
  legacyElevated?: LegacyElevatedGrants;
}

/** What the target release declares. */
export interface TargetDeclaration {
  provides?: string[];
  security?: AppSecurityConfig;
  ingressService: string;
}

function contractRef(ref: string, risk: string): GrantRef {
  return { id: ref, kind: 'contract', impact: risk, privileges: grantKindsFor([ref]) };
}

/**
 * The delta an upgrade makes. Only CONSENTED grants carry: a legacy grant (the
 * apps-data access, or elevated use recorded before consent existed) is never
 * carried silently — if the target still needs it, it is `added`; if not, it is
 * `removed` (FR-033).
 */
export function computeGrantDelta(held: HeldGrants, target: TargetDeclaration): GrantDelta {
  const delta: GrantDelta = { carried: [], added: [], removed: [] };

  // Provider grants (only refs that carry a privilege need consent).
  const targetContracts = providerGrantsFor(target.provides);
  const heldContracts = new Set(held.grantedContracts ?? []);
  for (const { ref, grant } of targetContracts) {
    (heldContracts.has(ref) ? delta.carried : delta.added).push(contractRef(ref, grant.risk));
  }
  const targetRefs = new Set(targetContracts.map((g) => g.ref));
  for (const ref of heldContracts) {
    if (!targetRefs.has(ref)) delta.removed.push({ id: ref, kind: 'contract', impact: 'Provider role no longer declared.', privileges: grantKindsFor([ref]) });
  }

  // The legacy self-declared data access (F06): never carried. The backup
  // role, if the target declares it, is already `added` above.
  if (held.legacyGrantedPrivileges?.length) {
    delta.removed.push({
      id: LEGACY_APPS_DATA_GRANT,
      kind: 'legacy',
      impact: targetRefs.has(BACKUP_REF)
        ? `Replaced by the '${BACKUP_REF}' provider grant, which needs consent.`
        : 'Self-declared access to every app\'s data, never consented to; not carried.',
      privileges: [...held.legacyGrantedPrivileges],
    });
  }

  // Elevated permissions.
  const declared = declaredElevatedGrants(target.security, target.ingressService);
  const consented = new Set((held.grantedElevated ?? []).map((g) => g.id));
  for (const d of declared) {
    (consented.has(d.id) ? delta.carried : delta.added).push({ id: d.id, kind: 'elevated', impact: ELEVATED_IMPACT[d.type] });
  }
  const declaredIds = new Set(declared.map((d) => d.id));
  for (const g of held.grantedElevated ?? []) {
    if (!declaredIds.has(g.id)) delta.removed.push({ id: g.id, kind: 'elevated', impact: 'No longer declared by the app.' });
  }
  for (const g of held.legacyElevated?.grants ?? []) {
    const id = `${g.type}:${g.service}`;
    if (!declaredIds.has(id) && !consented.has(id)) delta.removed.push({ id, kind: 'legacy', impact: 'Recorded before consent was required; not carried.' });
  }
  return delta;
}

export interface UpgradeAnswers {
  grants?: string[];
  declinedGrants?: string[];
  elevatedConsents?: string[];
  declinedElevated?: string[];
}

/** Added grants the request neither consented to nor declined. */
export function unansweredAdded(delta: GrantDelta, answers: UpgradeAnswers): GrantRef[] {
  const answered = new Set([
    ...(answers.grants ?? []),
    ...(answers.declinedGrants ?? []),
    ...(answers.elevatedConsents ?? []),
    ...(answers.declinedElevated ?? []),
  ]);
  return delta.added.filter((g) => !answered.has(g.id));
}

/** Answers that name a grant the delta does not add (refused: consent answers a declaration). */
export function unknownAnswers(delta: GrantDelta, answers: UpgradeAnswers): string[] {
  const added = new Set(delta.added.map((g) => g.id));
  return [...(answers.grants ?? []), ...(answers.declinedGrants ?? []), ...(answers.elevatedConsents ?? []), ...(answers.declinedElevated ?? [])].filter(
    (id) => !added.has(id),
  );
}

export interface AppliedUpgradeGrants {
  grantedContracts: string[];
  grantedElevated: ElevatedGrantRecord[];
  /** Whether the legacy apps-data stamp survives (never: it is replaced or removed). */
  keepLegacyAppsData: false;
  history: GrantHistoryEntry[];
}

/**
 * The grant state after an upgrade whose added grants are all answered:
 * carried + consented-added, with every carried / consented / declined /
 * dropped decision appended to history. The legacy elevated record is not
 * carried; the caller deletes it (a rollback to its release must not revive it).
 */
export function applyUpgradeGrants(
  held: HeldGrants,
  target: TargetDeclaration,
  delta: GrantDelta,
  answers: UpgradeAnswers,
  meta: { at: string; principal?: string; releaseId: string },
): AppliedUpgradeGrants {
  const yes = new Set([...(answers.grants ?? []), ...(answers.elevatedConsents ?? [])]);
  const declined = new Set([...(answers.declinedGrants ?? []), ...(answers.declinedElevated ?? [])]);
  const history: GrantHistoryEntry[] = [];
  const entry = (action: GrantHistoryEntry['action'], g: GrantRef): GrantHistoryEntry => ({
    at: meta.at,
    action,
    grant: g.id,
    ...(g.privileges?.length ? { kinds: g.privileges } : {}),
    ...(meta.principal ? { principal: meta.principal } : {}),
    releaseId: meta.releaseId,
  });

  const grantedContracts: string[] = [];
  const carriedElevated = new Set<string>();
  for (const g of delta.carried) {
    history.push(entry('carried', g));
    if (g.kind === 'contract') grantedContracts.push(g.id);
    else carriedElevated.add(g.id);
  }
  const newlyElevated = new Set<string>();
  for (const g of delta.added) {
    if (yes.has(g.id)) {
      history.push(entry('consented', g));
      if (g.kind === 'contract') grantedContracts.push(g.id);
      else newlyElevated.add(g.id);
    } else if (declined.has(g.id)) {
      history.push(entry('declined', g));
    }
  }
  for (const g of delta.removed) history.push(entry('dropped', g));

  const declared = declaredElevatedGrants(target.security, target.ingressService);
  const previous = new Map((held.grantedElevated ?? []).map((g) => [g.id, g]));
  const grantedElevated: ElevatedGrantRecord[] = [];
  for (const d of declared) {
    if (carriedElevated.has(d.id)) {
      const p = previous.get(d.id);
      if (p) grantedElevated.push({ ...p, reason: d.reason });
    } else if (newlyElevated.has(d.id)) {
      grantedElevated.push({ id: d.id, type: d.type, service: d.service, reason: d.reason, consentedAt: meta.at, consentedBy: meta.principal, releaseId: meta.releaseId });
    }
  }
  return { grantedContracts, grantedElevated, keepLegacyAppsData: false, history };
}

// ---- Reverting an upgrade that never started (spec 014 FR-003 × spec 012) ----
//
// A promote records its grant answers on the install under the lock, right
// after the pointer moves. When its deploy job then fails before `up`, the
// pointer goes back to the previous release (`revertUnstartedPromote`) — and
// the grants must go back with it: the upgrade never happened, and the rule
// "a promote that fails earlier leaves the grants untouched" holds for a
// failure the job discovers as much as for one `promote` itself refuses.
// Leaving them applied would end a legacy elevated record the restored release
// still needs (its re-render then fails the deploy-time gate), keep a role the
// upgrade dropped dropped, and keep a grant consented for the release that
// never ran held on the one that does.

/** The grant-bearing fields of a deployment record (spec 012): exactly what a reverted promote puts back. */
export interface GrantState {
  grantedContracts?: string[];
  grantedPrivileges?: ProviderGrantKind[];
  legacyGrantedPrivileges?: ProviderGrantKind[];
  grantedElevated?: ElevatedGrantRecord[];
  legacyElevated?: LegacyElevatedGrants;
}

/** The fields of {@link GrantState}, in the order a snapshot writes them. */
export const GRANT_STATE_FIELDS = ['grantedContracts', 'grantedPrivileges', 'legacyGrantedPrivileges', 'grantedElevated', 'legacyElevated'] as const;

/**
 * Carried in a promote's deploy-job payload (persisted, hence JSON-safe): the
 * grants held before the promote recorded its answers, and where in the
 * append-only history the promote's own entries start and end.
 */
export interface PromoteGrantRevert {
  held: GrantState;
  /** `grantHistory.length` before the promote appended its answers. */
  historyStart: number;
  /** `grantHistory.length` right after; entries from here on were written by someone else, later. */
  historyMark: number;
}

/**
 * A deep, JSON-safe copy of a record's grant fields. A field the record does
 * not carry stays absent (never `undefined`, never `[]`), and an optional key
 * holding `undefined` inside a record (`consentedBy`) is dropped, so the copy
 * restores to exactly what was there.
 */
export function captureGrantState(record: GrantState): GrantState {
  const out: GrantState = {};
  for (const field of GRANT_STATE_FIELDS) {
    if (record[field] !== undefined) (out as Record<string, unknown>)[field] = record[field];
  }
  return JSON.parse(JSON.stringify(out)) as GrantState;
}

/** Whether two grant states hold the same grants (same fields, same values, same order). */
export function sameGrantState(a: GrantState, b: GrantState): boolean {
  return JSON.stringify(captureGrantState(a)) === JSON.stringify(captureGrantState(b));
}

// Exhaustive by construction: a new kind or type that is not listed here fails
// to compile instead of being refused at runtime.
const PROVIDER_GRANT_KINDS: Record<ProviderGrantKind, true> = { 'apps-data': true, 'container-logs': true, 'restore-staging': true };
const ELEVATED_TYPES: Record<ElevatedPermissionType, true> = { 'allow-privilege-escalation': true, privileged: true };

type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}
function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}
function isKind(v: unknown): v is ProviderGrantKind {
  return typeof v === 'string' && Object.hasOwn(PROVIDER_GRANT_KINDS, v);
}
function isElevatedType(v: unknown): v is ElevatedPermissionType {
  return typeof v === 'string' && Object.hasOwn(ELEVATED_TYPES, v);
}
function unknownKeys(o: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(o).filter((k) => !allowed.includes(k));
}

function parseElevatedRecord(v: unknown): ElevatedGrantRecord | undefined {
  if (!isObject(v) || unknownKeys(v, ['id', 'type', 'service', 'reason', 'consentedAt', 'consentedBy', 'releaseId']).length) return undefined;
  const { id, type, service, reason, consentedAt, consentedBy, releaseId } = v;
  if (!isString(id) || !isElevatedType(type) || !isString(service) || typeof reason !== 'string' || !isString(consentedAt)) return undefined;
  if (id !== elevatedGrantId(type, service)) return undefined;
  if (consentedBy !== undefined && !isString(consentedBy)) return undefined;
  if (releaseId !== undefined && !isString(releaseId)) return undefined;
  return { id, type, service, reason, consentedAt, ...(consentedBy ? { consentedBy } : {}), ...(releaseId ? { releaseId } : {}) };
}

function parseGrantState(v: unknown): Parsed<GrantState> {
  if (!isObject(v)) return { ok: false, reason: 'held grants are not an object' };
  const extra = unknownKeys(v, GRANT_STATE_FIELDS);
  if (extra.length) return { ok: false, reason: `unknown grant field(s) ${extra.join(', ')}` };
  const out: GrantState = {};
  if (v.grantedContracts !== undefined) {
    if (!Array.isArray(v.grantedContracts) || !v.grantedContracts.every(isString)) return { ok: false, reason: 'grantedContracts is not a list of contract refs' };
    out.grantedContracts = [...v.grantedContracts];
  }
  for (const field of ['grantedPrivileges', 'legacyGrantedPrivileges'] as const) {
    const value = v[field];
    if (value === undefined) continue;
    if (!Array.isArray(value) || !value.every(isKind)) return { ok: false, reason: `${field} is not a list of provider grant kinds` };
    out[field] = [...value];
  }
  if (v.grantedElevated !== undefined) {
    if (!Array.isArray(v.grantedElevated)) return { ok: false, reason: 'grantedElevated is not a list' };
    const records = v.grantedElevated.map(parseElevatedRecord);
    if (records.some((r) => r === undefined)) return { ok: false, reason: 'grantedElevated holds a malformed record' };
    out.grantedElevated = records as ElevatedGrantRecord[];
  }
  if (v.legacyElevated !== undefined) {
    const l = v.legacyElevated;
    if (!isObject(l) || unknownKeys(l, ['releaseId', 'grants', 'migratedAt']).length || !isString(l.releaseId) || !isString(l.migratedAt) || !Array.isArray(l.grants)) {
      return { ok: false, reason: 'legacyElevated is malformed' };
    }
    const grants: LegacyElevatedGrants['grants'] = [];
    for (const g of l.grants) {
      if (!isObject(g) || unknownKeys(g, ['type', 'service']).length || !isElevatedType(g.type) || !isString(g.service)) {
        return { ok: false, reason: 'legacyElevated holds a malformed grant' };
      }
      grants.push({ type: g.type, service: g.service });
    }
    out.legacyElevated = { releaseId: l.releaseId, grants, migratedAt: l.migratedAt };
  }
  return { ok: true, value: out };
}

/**
 * Validate a {@link PromoteGrantRevert} read back from a job payload. The
 * payload is persisted, so it is input like any other: a malformed one is
 * refused whole (and nothing is restored) rather than partially applied.
 */
export function parsePromoteGrantRevert(v: unknown): Parsed<PromoteGrantRevert> {
  if (!isObject(v)) return { ok: false, reason: 'not an object' };
  const extra = unknownKeys(v, ['held', 'historyStart', 'historyMark']);
  if (extra.length) return { ok: false, reason: `unknown field(s) ${extra.join(', ')}` };
  if (!isCount(v.historyStart) || !isCount(v.historyMark) || v.historyStart > v.historyMark) {
    return { ok: false, reason: 'history bounds are not two non-negative integers in order' };
  }
  const held = parseGrantState(v.held);
  if (!held.ok) return held;
  return { ok: true, value: { held: held.value, historyStart: v.historyStart, historyMark: v.historyMark } };
}

/** What a reverted promote writes back. */
export interface GrantRevertPlan {
  restored: GrantState;
  /**
   * Grants held before the upgrade that are NOT put back, because an
   * operator revoked (or a later consent dropped) them after the promote.
   */
  withheld: string[];
}

/**
 * The grants to restore when a promote is reverted: the snapshot taken before
 * it, minus anything removed since. Grant changes are not serialized with the
 * deployment's jobs (`addGrants`/`revokeGrant` take no lifecycle lock), so a
 * revoke can land between the promote and its job's failure; restoring the
 * snapshot blindly would re-grant what the operator just took away. The
 * history is the record of those changes: an id whose last `revoked` (or
 * post-promote `dropped`) is not followed by a post-promote `consented` is
 * withheld. A consent given after the promote does not survive the revert
 * otherwise — like the upgrade's own answers, it was given for the release that
 * never ran. `kindsFor` maps the remaining refs to the privileges they imply
 * today; the restored `grantedPrivileges` is the snapshot's set intersected
 * with it, so a restore can narrow the frozen privileges but never widen them.
 */
export function planGrantRevert(
  revert: PromoteGrantRevert,
  history: readonly GrantHistoryEntry[],
  kindsFor: (refs: string[]) => ProviderGrantKind[],
): Parsed<GrantRevertPlan> {
  if (history.length < revert.historyMark) {
    return {
      ok: false,
      reason: `the consent history has ${history.length} entries but held ${revert.historyMark} when the upgrade was recorded, so what changed since cannot be told`,
    };
  }
  const removed = new Set<string>();
  history.forEach((h, i) => {
    if (i < revert.historyStart) return;
    const afterPromote = i >= revert.historyMark;
    if (h.action === 'revoked' || (afterPromote && h.action === 'dropped')) removed.add(h.grant);
    else if (afterPromote && h.action === 'consented') removed.delete(h.grant);
  });

  const restored = captureGrantState(revert.held);
  const withheld: string[] = [];
  const take = (id: string) => {
    if (removed.has(id)) withheld.push(id);
    return !removed.has(id);
  };

  if (restored.grantedContracts) {
    const kept = restored.grantedContracts.filter(take);
    if (kept.length !== restored.grantedContracts.length) {
      if (kept.length) {
        restored.grantedContracts = kept;
        const live = new Set(kindsFor(kept));
        if (restored.grantedPrivileges) restored.grantedPrivileges = restored.grantedPrivileges.filter((k) => live.has(k));
      } else {
        delete restored.grantedContracts;
        delete restored.grantedPrivileges;
      }
    }
  }
  if (restored.legacyGrantedPrivileges && !take(LEGACY_APPS_DATA_GRANT)) delete restored.legacyGrantedPrivileges;
  if (restored.grantedElevated) {
    const kept = restored.grantedElevated.filter((g) => take(g.id));
    if (kept.length) restored.grantedElevated = kept;
    else delete restored.grantedElevated;
  }
  if (restored.legacyElevated) {
    const kept = restored.legacyElevated.grants.filter((g) => take(`legacy:${elevatedGrantId(g.type, g.service)}`));
    if (kept.length) restored.legacyElevated = { ...restored.legacyElevated, grants: kept };
    else delete restored.legacyElevated;
  }
  return { ok: true, value: { restored, withheld } };
}
