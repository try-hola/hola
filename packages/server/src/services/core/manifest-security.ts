// Defensive coercion for a catalog bundle manifest's optional `security` block
// into a typed AppSecurityConfig. Mirrors the narrow-shape coercion used for
// `auth`/`consumes` in catalog.ts: anything malformed degrades to `undefined`
// (treated as "no elevated permissions requested") rather than throwing, so a
// sloppy manifest never breaks catalog browsing — it just doesn't get the grant.

import { parse } from 'yaml';

import type { AppSecurityConfig, ElevatedPermission, ElevatedPermissionType, ValidationIssue } from '@hola/shared';

// The elevated-permission types the server understands. An unknown `type` is
// dropped (not granted): a manifest can't invent a privilege the platform hasn't
// implemented, and forward-compat means a newer bundle on an older server simply
// doesn't get the not-yet-supported grant rather than failing to install.
const ELEVATED_TYPES: readonly ElevatedPermissionType[] = ['allow-privilege-escalation', 'privileged'];

// Compose service names (the validator's SERVICE_NAME_RE shape).
const SERVICE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function coerceElevated(v: unknown): ElevatedPermission | undefined {
  const rec = asRecord(v);
  if (!rec) return undefined;
  const type = asString(rec.type) as ElevatedPermissionType | undefined;
  if (!type || !ELEVATED_TYPES.includes(type)) return undefined;
  // A reason is mandatory — it's what the operator reads before consenting. Drop
  // an entry that doesn't justify itself rather than surface a bare checkbox.
  const reason = asString(rec.reason);
  if (!reason) return undefined;
  // The services the grant applies to (spec 012). `privileged` must name them:
  // a privileged grant with no services would be consent to nothing in
  // particular, so it is dropped. Escalation without services keeps the
  // pre-012 meaning (the ingress service), resolved at materialize time.
  const services = Array.isArray(rec.services)
    ? [...new Set(rec.services.filter((x): x is string => typeof x === 'string' && SERVICE_NAME.test(x.trim())).map((x) => x.trim()))]
    : [];
  if (type === 'privileged' && services.length === 0) return undefined;
  return services.length ? { type, reason, services } : { type, reason };
}

/**
 * Coerce the optional manifest `security` block. Returns undefined when absent,
 * malformed, or when it declares no valid elevated permission — so the common
 * (fully-hardened) case carries no security object at all. Duplicate types are
 * de-duplicated (first wins) so a manifest can't stack the same grant twice.
 */
export function coerceManifestSecurity(raw: unknown): AppSecurityConfig | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const list = Array.isArray(rec.elevated) ? rec.elevated : [];
  // Escalation is de-duplicated by type (first wins, as before). `privileged`
  // is per service: a service already claimed by an earlier entry is dropped
  // from a later one, so one (type, service) grant has exactly one reason.
  const seen = new Set<string>();
  const elevated: ElevatedPermission[] = [];
  for (const entry of list) {
    const coerced = coerceElevated(entry);
    if (!coerced) continue;
    if (coerced.type === 'privileged') {
      const services = (coerced.services ?? []).filter((svc) => !seen.has(`privileged:${svc}`));
      if (services.length === 0) continue;
      for (const svc of services) seen.add(`privileged:${svc}`);
      elevated.push({ ...coerced, services });
      continue;
    }
    if (seen.has(coerced.type)) continue;
    seen.add(coerced.type);
    elevated.push(coerced);
  }
  return elevated.length ? { elevated } : undefined;
}

/** The services a manifest declares `privileged` (spec 012), for the validator. */
export function declaredPrivilegedServices(security: AppSecurityConfig | undefined): string[] {
  return [...new Set((security?.elevated ?? []).filter((e) => e.type === 'privileged').flatMap((e) => e.services ?? []))];
}

/** True when the app requests the privilege-escalation grant (drop no-new-privileges). */
export function requestsPrivilegeEscalation(security: AppSecurityConfig | undefined): boolean {
  return !!security?.elevated.some((e) => e.type === 'allow-privilege-escalation');
}

/**
 * Spec 012 FR-020: an elevated declaration that names a service the package
 * does not have is invalid. It would put a consent in front of the operator for
 * a service that never runs — and, should a later compose add a service by that
 * name, a grant nobody consented to for it. Only services a declaration NAMES
 * are checked; escalation with no list means the ingress service.
 *
 * `composeYaml` is the release's compose. One that does not parse, or has no
 * `services` mapping, is reported by the compose validator; nothing is added here.
 */
export function elevatedServicesMissingFromCompose(security: AppSecurityConfig | undefined, composeYaml: string): ValidationIssue[] {
  if (!security?.elevated.length) return [];
  let doc: unknown;
  try {
    doc = parse(composeYaml, { merge: true });
  } catch {
    return [];
  }
  const services = asRecord(asRecord(doc)?.services);
  if (!services) return [];
  const issues: ValidationIssue[] = [];
  security.elevated.forEach((e, i) => {
    for (const service of e.services ?? []) {
      if (Object.hasOwn(services, service)) continue;
      issues.push({
        code: 'ELEVATED_SERVICE_UNKNOWN',
        severity: 'error',
        path: `security.elevated[${i}].services`,
        message: `The manifest declares '${e.type}' for service '${service}', but the compose file has no service by that name. An elevated permission can only name a service the app has.`,
      });
    }
  });
  return issues;
}
