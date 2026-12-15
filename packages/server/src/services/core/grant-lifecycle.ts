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

import { providerGrantsFor, grantKindsFor } from '@hola/shared/contracts';
import {
  ELEVATED_IMPACT,
  type AppSecurityConfig,
  type ElevatedGrantRecord,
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
