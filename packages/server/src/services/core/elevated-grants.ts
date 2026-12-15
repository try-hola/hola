/**
 * Elevated permissions as declared, per-service, consented grants (spec 012, US2).
 *
 * `privileged: true` disables essentially all container confinement — a process
 * in that container can take over the host. Before this, a compose line was
 * enough to get it (F02 left it a warning because two catalog apps need it and
 * nothing could grant it, #522), and the escalation consent the wizard showed was
 * never recorded server-side. Now:
 *
 *  - the manifest DECLARES each elevated permission with a reason and the
 *    services it applies to (`declaredElevatedGrants`);
 *  - the operator CONSENTS to each `<type>:<service>` id, which is recorded on
 *    the deployment (`grantedElevated`);
 *  - materialize REFUSES a privileged service that is not both declared and
 *    held (`assertElevatedGranted`), before anything is pulled or started.
 *
 * An install that predates the rule is not silently broken: its elevated use is
 * recorded once as `legacyElevated` for the release it runs, and stops counting
 * the moment that release changes — the upgrade asks for consent instead.
 */

import { parse } from 'yaml';

import {
  ELEVATED_IMPACT,
  elevatedGrantId,
  type AppSecurityConfig,
  type ElevatedGrantRecord,
  type ElevatedPermissionType,
  type LegacyElevatedGrants,
} from '@hola/shared';

export interface DeclaredElevatedGrant {
  id: string;
  type: ElevatedPermissionType;
  service: string;
  reason: string;
  impact: string;
}

/**
 * Every (type, service) grant a manifest declares. Escalation with no services
 * applies to the ingress service (the pre-012 meaning).
 */
export function declaredElevatedGrants(security: AppSecurityConfig | undefined, ingressService: string): DeclaredElevatedGrant[] {
  const out: DeclaredElevatedGrant[] = [];
  const seen = new Set<string>();
  for (const e of security?.elevated ?? []) {
    const services = e.services?.length ? e.services : e.type === 'allow-privilege-escalation' ? [ingressService] : [];
    for (const service of services) {
      const id = elevatedGrantId(e.type, service);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, type: e.type, service, reason: e.reason, impact: ELEVATED_IMPACT[e.type] });
    }
  }
  return out;
}

/** Declared ids the operator has not consented to. */
export function missingElevatedConsents(declared: readonly DeclaredElevatedGrant[], consents: readonly string[]): string[] {
  const given = new Set(consents);
  return declared.filter((d) => !given.has(d.id)).map((d) => d.id);
}

/** Consents that name nothing the manifest declares (refused: you cannot consent to what is not asked). */
export function unknownElevatedConsents(declared: readonly DeclaredElevatedGrant[], consents: readonly string[]): string[] {
  const known = new Set(declared.map((d) => d.id));
  return consents.filter((c) => !known.has(c));
}

/** The records written for consented grants. */
export function elevatedGrantRecords(
  declared: readonly DeclaredElevatedGrant[],
  consents: readonly string[],
  meta: { at: string; by?: string; releaseId?: string },
): ElevatedGrantRecord[] {
  const given = new Set(consents);
  return declared
    .filter((d) => given.has(d.id))
    .map((d) => ({ id: d.id, type: d.type, service: d.service, reason: d.reason, consentedAt: meta.at, consentedBy: meta.by, releaseId: meta.releaseId }));
}

/**
 * The elevated ids a deployment holds for `releaseId`: everything consented,
 * plus the legacy record — only while the deployment still runs the release
 * that record was made for.
 */
export function heldElevated(
  record: { grantedElevated?: ElevatedGrantRecord[]; legacyElevated?: LegacyElevatedGrants },
  releaseId: string | undefined,
): Set<string> {
  const held = new Set((record.grantedElevated ?? []).map((g) => g.id));
  if (record.legacyElevated && releaseId && record.legacyElevated.releaseId === releaseId) {
    for (const g of record.legacyElevated.grants) held.add(elevatedGrantId(g.type, g.service));
  }
  return held;
}

/** The services a compose runs `privileged` (any truthy value counts, as the validator reads it). */
export function privilegedServices(composeYaml: string): string[] {
  let doc: { services?: Record<string, { privileged?: unknown }> };
  try {
    doc = (parse(composeYaml, { merge: true }) ?? {}) as typeof doc;
  } catch {
    return [];
  }
  return Object.entries(doc.services ?? {})
    .filter(([, svc]) => svc && typeof svc === 'object' && svc.privileged !== undefined && svc.privileged !== null && svc.privileged !== false)
    .map(([name]) => name);
}

export class ElevatedGrantMissingError extends Error {
  readonly code = 'ELEVATED_GRANT_MISSING';
  constructor(readonly missing: string[]) {
    super(
      `Refusing to start: ${missing.map((m) => `'${m}'`).join(', ')} ${missing.length === 1 ? 'is' : 'are'} not granted. ` +
        `Privileged services must be declared in the app's manifest and consented to by an administrator ` +
        `(POST /api/deployments/:id/grants with elevatedConsents, or re-install with --accept-elevated).`,
    );
  }
}

/**
 * The deploy-time gate. Throws `ElevatedGrantMissingError` when a service runs
 * privileged without a declared AND held grant. Returns the services that may
 * drop `no-new-privileges` (escalation declared and held).
 */
export function assertElevatedGranted(
  composeYaml: string,
  declared: readonly DeclaredElevatedGrant[],
  held: ReadonlySet<string>,
): { escalationServices: string[] } {
  const declaredIds = new Set(declared.map((d) => d.id));
  const missing = privilegedServices(composeYaml)
    .map((svc) => elevatedGrantId('privileged', svc))
    .filter((id) => !declaredIds.has(id) || !held.has(id));
  if (missing.length) throw new ElevatedGrantMissingError(missing);
  const escalationServices = declared.filter((d) => d.type === 'allow-privilege-escalation' && held.has(d.id)).map((d) => d.service);
  return { escalationServices };
}
