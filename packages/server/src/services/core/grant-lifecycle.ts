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

import { MCP_CONTRACT_REF, MCP_ID_PATTERN, mcpEndpoints, providerGrantsFor, grantKindsFor, type ProviderGrantKind } from '@hola/shared/contracts';
import {
  ELEVATED_IMPACT,
  elevatedGrantId,
  type AppSecurityConfig,
  type AppMcpEndpoint,
  type ElevatedGrantRecord,
  type ElevatedPermissionType,
  type GrantDelta,
  type GrantHistoryEntry,
  type GrantRef,
  type LegacyElevatedGrants,
  type McpEndpointConsent,
  type McpEndpointResolution,
  type McpSnapshot,
} from '@hola/shared';

import { declaredElevatedGrants } from './elevated-grants';
import { mcpSnapshot, sameMcpSnapshot } from './manifest-mcp';

/** The id the legacy `consumes: apps-data` access is listed under in a delta and in history. */
export const LEGACY_APPS_DATA_GRANT = 'legacy:apps-data';
const BACKUP_REF = 'backup@1';

/** MCP aggregation (spec 002, slice 02): the grant id of one endpoint's consent, and of the whole-feature disable. */
export const mcpGrantId = (endpointId: string): string => `mcp:${endpointId}`;
export const MCP_ALL_GRANTS = 'mcp:*';

/** What the deployment holds today. */
export interface HeldGrants {
  grantedContracts?: string[];
  legacyGrantedPrivileges?: string[];
  grantedElevated?: ElevatedGrantRecord[];
  legacyElevated?: LegacyElevatedGrants;
  mcpEnabled?: true;
  mcpConsents?: McpEndpointConsent[];
}

/** What the target release declares. */
export interface TargetDeclaration {
  provides?: string[];
  security?: AppSecurityConfig;
  ingressService: string;
  /** Contracts the release accepts; `mcp@1` is required for its `mcp` block to count (both halves). */
  accepts?: string[];
  /** The release's `mcp` block, read through `mcpEndpoints()`. */
  mcp?: unknown;
  /** The release's finalize-time resolution; an endpoint without an `ok` entry is never consentable. */
  mcpResolution?: Record<string, McpEndpointResolution>;
}

/** An endpoint the target release declares AND finalize resolved `ok`: the only kind consent can answer. */
export interface ConsentableMcpEndpoint {
  endpoint: AppMcpEndpoint;
  snapshot: McpSnapshot;
}

export function consentableMcpEndpoints(target: Pick<TargetDeclaration, 'accepts' | 'mcp' | 'mcpResolution'>): ConsentableMcpEndpoint[] {
  if (!target.accepts?.includes(MCP_CONTRACT_REF)) return [];
  const out: ConsentableMcpEndpoint[] = [];
  for (const endpoint of mcpEndpoints(target.mcp)) {
    const snapshot = mcpSnapshot(endpoint, target.mcpResolution?.[endpoint.id]);
    if (snapshot) out.push({ endpoint, snapshot });
  }
  return out;
}

function mcpRef(c: ConsentableMcpEndpoint): GrantRef {
  const { service, port, path, authMode } = c.snapshot;
  return {
    id: mcpGrantId(c.endpoint.id),
    kind: 'mcp',
    impact: `Lets the MCP gateway reach service '${service}' on port ${port}, path '${path}', over this app's own network (auth: ${authMode}).`,
    privileges: [authMode],
  };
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

  // MCP aggregation (spec 002, D02-3): only a deployment that enabled MCP is
  // asked about new endpoints, but a held consent is judged either way. Any
  // snapshot difference is a widening: the old consent is dropped and the
  // endpoint is asked again. An endpoint that is gone or no longer valid drops.
  const consentable = new Map(consentableMcpEndpoints(target).map((c) => [c.endpoint.id, c]));
  const heldMcp = new Map((held.mcpConsents ?? []).map((c) => [c.endpointId, c]));
  for (const c of consentable.values()) {
    const prior = heldMcp.get(c.endpoint.id);
    if (prior && sameMcpSnapshot(prior.snapshot, c.snapshot)) delta.carried.push(mcpRef(c));
    else if (held.mcpEnabled) delta.added.push(mcpRef(c));
  }
  for (const prior of heldMcp.values()) {
    const now = consentable.get(prior.endpointId);
    if (now && sameMcpSnapshot(prior.snapshot, now.snapshot)) continue;
    delta.removed.push({
      id: mcpGrantId(prior.endpointId),
      kind: 'mcp',
      impact: now ? 'The endpoint changed; the earlier consent no longer applies.' : 'The endpoint is no longer declared or is no longer valid.',
      privileges: [prior.snapshot.authMode],
    });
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
  /** MCP endpoint ids (not grant ids) the upgrade's `added` MCP refs are answered with. */
  mcpConsents?: string[];
}

/**
 * Added grants the request neither consented to nor declined. MCP refs are
 * never counted: an unanswered MCP endpoint stays `pending-consent` and does
 * not block the upgrade (it grants nothing until answered).
 */
export function unansweredAdded(delta: GrantDelta, answers: UpgradeAnswers): GrantRef[] {
  const answered = new Set([
    ...(answers.grants ?? []),
    ...(answers.declinedGrants ?? []),
    ...(answers.elevatedConsents ?? []),
    ...(answers.declinedElevated ?? []),
  ]);
  return delta.added.filter((g) => g.kind !== 'mcp' && !answered.has(g.id));
}

/** Answers that name a grant the delta does not add (refused: consent answers a declaration). */
export function unknownAnswers(delta: GrantDelta, answers: UpgradeAnswers): string[] {
  const added = new Set(delta.added.map((g) => g.id));
  return [
    ...[...(answers.grants ?? []), ...(answers.declinedGrants ?? []), ...(answers.elevatedConsents ?? []), ...(answers.declinedElevated ?? [])],
    ...(answers.mcpConsents ?? []).map(mcpGrantId),
  ].filter((id) => !added.has(id));
}

export interface AppliedUpgradeGrants {
  grantedContracts: string[];
  grantedElevated: ElevatedGrantRecord[];
  /** Whether the legacy apps-data stamp survives (never: it is replaced or removed). */
  keepLegacyAppsData: false;
  /** MCP stays enabled across an upgrade once enabled; consents follow the delta. */
  mcpEnabled: boolean;
  mcpConsents: McpEndpointConsent[];
  history: GrantHistoryEntry[];
}

/** The two things apply needs that are not in the delta: when and by whom, and a host-unique target id. */
export interface ApplyMeta {
  at: string;
  principal?: string;
  releaseId: string;
  /** Allocates a host-unique target id for a first consent (D02-11); a re-consent of the same endpoint reuses its id. */
  allocateMcpTargetId?: (endpointId: string, service: string, priorTargetId?: string) => string;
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
  meta: ApplyMeta,
): AppliedUpgradeGrants {
  const yes = new Set([...(answers.grants ?? []), ...(answers.elevatedConsents ?? [])]);
  const yesMcp = new Set(answers.mcpConsents ?? []);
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

  const consentable = new Map(consentableMcpEndpoints(target).map((c) => [c.endpoint.id, c]));
  const priorMcp = new Map((held.mcpConsents ?? []).map((c) => [c.endpointId, c]));
  const mcpConsents: McpEndpointConsent[] = [];

  const grantedContracts: string[] = [];
  const carriedElevated = new Set<string>();
  for (const g of delta.carried) {
    history.push(entry('carried', g));
    if (g.kind === 'contract') grantedContracts.push(g.id);
    else if (g.kind === 'mcp') {
      const prior = priorMcp.get(g.id.slice('mcp:'.length));
      if (prior) mcpConsents.push({ ...prior, releaseId: meta.releaseId });
    } else carriedElevated.add(g.id);
  }
  const newlyElevated = new Set<string>();
  // A changed MCP endpoint is both removed (the old consent) and added (asked again) under one
  // id: record the drop first, so the history's last word on that id is the answer it got.
  for (const g of delta.removed) if (g.kind === 'mcp') history.push(entry('dropped', g));
  for (const g of delta.added) {
    if (g.kind === 'mcp') {
      const endpointId = g.id.slice('mcp:'.length);
      const target = consentable.get(endpointId);
      if (!yesMcp.has(endpointId) || !target) continue; // unanswered: stays pending-consent
      history.push(entry('consented', g));
      const prior = priorMcp.get(endpointId);
      // A prior id is reused while the service is the same; a changed service asks the allocator,
      // which (with the ledger) mints a new one and retires the old (D03-8).
      const targetId = prior && prior.snapshot.service === target.snapshot.service
        ? prior.targetId
        : (meta.allocateMcpTargetId?.(endpointId, target.snapshot.service, prior?.targetId) ?? prior?.targetId);
      if (!targetId) throw new Error(`no target id could be allocated for MCP endpoint '${endpointId}'`);
      mcpConsents.push({
        endpointId,
        releaseId: meta.releaseId,
        targetId,
        snapshot: target.snapshot,
        consentedAt: meta.at,
        ...(meta.principal ? { consentedBy: meta.principal } : {}),
      });
    } else if (yes.has(g.id)) {
      history.push(entry('consented', g));
      if (g.kind === 'contract') grantedContracts.push(g.id);
      else newlyElevated.add(g.id);
    } else if (declined.has(g.id)) {
      history.push(entry('declined', g));
    }
  }
  for (const g of delta.removed) if (g.kind !== 'mcp') history.push(entry('dropped', g));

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
  return {
    grantedContracts,
    grantedElevated,
    keepLegacyAppsData: false,
    mcpEnabled: held.mcpEnabled === true,
    mcpConsents,
    history,
  };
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
  mcpEnabled?: true;
  mcpConsents?: McpEndpointConsent[];
}

/** The fields of {@link GrantState}, in the order a snapshot writes them. */
export const GRANT_STATE_FIELDS = ['grantedContracts', 'grantedPrivileges', 'legacyGrantedPrivileges', 'grantedElevated', 'legacyElevated', 'mcpEnabled', 'mcpConsents'] as const;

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

const MCP_TARGET_ID = /^[a-z2-7]{10,12}$/;

function parseMcpConsent(v: unknown): McpEndpointConsent | undefined {
  if (!isObject(v) || unknownKeys(v, ['endpointId', 'releaseId', 'targetId', 'snapshot', 'consentedAt', 'consentedBy']).length) return undefined;
  const { endpointId, releaseId, targetId, snapshot, consentedAt, consentedBy } = v;
  if (typeof endpointId !== 'string' || !MCP_ID_PATTERN.test(endpointId)) return undefined;
  if (!isString(releaseId) || typeof targetId !== 'string' || !MCP_TARGET_ID.test(targetId) || !isString(consentedAt)) return undefined;
  if (consentedBy !== undefined && !isString(consentedBy)) return undefined;
  if (!isObject(snapshot) || unknownKeys(snapshot, ['service', 'port', 'path', 'authMode', 'secretEnv']).length) return undefined;
  const { service, port, path, authMode, secretEnv } = snapshot;
  if (!isString(service) || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 || !isString(path)) return undefined;
  if (authMode !== 'none' && authMode !== 'bearer') return undefined;
  if (secretEnv !== undefined && (authMode !== 'bearer' || !isString(secretEnv))) return undefined;
  return {
    endpointId,
    releaseId,
    targetId,
    snapshot: { service, port, path, authMode, ...(secretEnv !== undefined ? { secretEnv } : {}) },
    consentedAt,
    ...(consentedBy ? { consentedBy } : {}),
  };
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
  if (v.mcpEnabled !== undefined) {
    if (v.mcpEnabled !== true) return { ok: false, reason: 'mcpEnabled is not true' };
    out.mcpEnabled = true;
  }
  if (v.mcpConsents !== undefined) {
    if (!Array.isArray(v.mcpConsents)) return { ok: false, reason: 'mcpConsents is not a list' };
    const consents = v.mcpConsents.map(parseMcpConsent);
    if (consents.some((c) => c === undefined)) return { ok: false, reason: 'mcpConsents holds a malformed consent' };
    const list = consents as McpEndpointConsent[];
    if (new Set(list.map((c) => c.endpointId)).size !== list.length) return { ok: false, reason: 'mcpConsents repeats an endpoint' };
    if (list.length > 0 && out.mcpEnabled !== true) return { ok: false, reason: 'mcpConsents are held while mcpEnabled is not' };
    out.mcpConsents = list;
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
    else if (afterPromote && h.action === 'consented') {
      removed.delete(h.grant);
      // Enabling MCP again is recorded as consents, never as a `mcp:*` entry.
      if (h.grant.startsWith('mcp:')) removed.delete(MCP_ALL_GRANTS);
    }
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
  if (restored.mcpEnabled && !take(MCP_ALL_GRANTS)) {
    delete restored.mcpEnabled;
    delete restored.mcpConsents;
  }
  if (restored.mcpConsents) {
    const kept = restored.mcpConsents.filter((c) => take(mcpGrantId(c.endpointId)));
    if (kept.length) restored.mcpConsents = kept;
    else delete restored.mcpConsents;
  }
  return { ok: true, value: { restored, withheld } };
}
