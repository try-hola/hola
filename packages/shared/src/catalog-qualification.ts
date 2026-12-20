/**
 * Catalog qualification (spec 017): how well an official catalog app is known
 * to work, as published by try-hola/apps in `catalog.json` (`apps[].qualification`,
 * generated from `qualification/<app>.json`; criteria in that repo's
 * docs/qualification.md).
 *
 * DISPLAY-ONLY. No install, upgrade, policy or lifecycle decision reads this:
 * it tells an operator what is known, it gates nothing (FR-012).
 *
 * Everything here is pure so the server (which coerces and lowers it), the CLI
 * and the dashboard (which render it) cannot drift. Both functions only ever
 * LOWER a level: nothing a catalog index says can make an app look better
 * qualified than its evidence for the running host.
 */

export const QUALIFICATION_LEVELS = ['verified', 'community', 'experimental'] as const;
export type QualificationLevel = (typeof QUALIFICATION_LEVELS)[number];

export const QUALIFICATION_SEVERITIES = ['blocking', 'degraded', 'informational'] as const;
export type QualificationSeverity = (typeof QUALIFICATION_SEVERITIES)[number];

export type QualificationLimitation = {
  summary: string;
  severity: QualificationSeverity;
  /** Issue or pull request links (https only). */
  issues: string[];
};

export type CatalogQualification = {
  /** The level to show. Never higher than the evidence for this host. */
  level: QualificationLevel;
  /** Set when `level` was lowered: what the record declared. */
  declaredLevel?: QualificationLevel;
  criteriaVersion: number;
  /** Bundle version the shown evidence is for. */
  assessedVersion?: string;
  /** Date (YYYY-MM-DD) of the run behind the level. */
  assessedAt?: string;
  /** How that run was made: vm, local-docker, registry-api, dry-run, desk-review. */
  assessedBy?: string;
  /** Hola release the run used; null when no Hola host was involved. */
  platform?: string | null;
  limitations: QualificationLimitation[];
  /** The full record. */
  evidenceUrl?: string;
  /** Why the level was lowered, in one sentence. */
  invalidated?: string;
};

/** Longest limitation summary kept; the record's own schema caps it at 500 too. */
export const QUALIFICATION_SUMMARY_MAX = 500;
/** Most limitations kept from one index entry. */
export const QUALIFICATION_LIMITATIONS_MAX = 20;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHORT_TEXT_MAX = 200;

function isRealDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return new URL(value).protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
}

function shortText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const t = value.trim();
  return t ? t.slice(0, SHORT_TEXT_MAX) : undefined;
}

function isLevel(value: unknown): value is QualificationLevel {
  return typeof value === 'string' && (QUALIFICATION_LEVELS as readonly string[]).includes(value);
}

/**
 * Narrow an untrusted index value to a CatalogQualification, or undefined when
 * it cannot be read (not an object, or no known level). Unknown severities
 * become `informational`; non-https links, empty summaries and malformed dates
 * are dropped; summaries and the limitation list are capped.
 */
export function coerceCatalogQualification(raw: unknown): CatalogQualification | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (!isLevel(r.level)) return undefined;

  const limitations: QualificationLimitation[] = [];
  for (const item of Array.isArray(r.limitations) ? r.limitations : []) {
    if (limitations.length >= QUALIFICATION_LIMITATIONS_MAX) break;
    if (!item || typeof item !== 'object') continue;
    const l = item as Record<string, unknown>;
    const summary = typeof l.summary === 'string' ? l.summary.trim().slice(0, QUALIFICATION_SUMMARY_MAX) : '';
    if (!summary) continue;
    const severity = (QUALIFICATION_SEVERITIES as readonly unknown[]).includes(l.severity)
      ? (l.severity as QualificationSeverity)
      : 'informational';
    const issues = (Array.isArray(l.issues) ? l.issues : []).map(httpsUrl).filter((u): u is string => u !== undefined);
    limitations.push({ summary, severity, issues });
  }

  const out: CatalogQualification = {
    level: r.level,
    criteriaVersion:
      typeof r.criteriaVersion === 'number' && Number.isInteger(r.criteriaVersion) && r.criteriaVersion > 0
        ? r.criteriaVersion
        : 1,
    limitations,
  };
  if (isLevel(r.declaredLevel)) out.declaredLevel = r.declaredLevel;
  const assessedVersion = shortText(r.assessedVersion);
  if (assessedVersion) out.assessedVersion = assessedVersion;
  if (typeof r.assessedAt === 'string' && isRealDate(r.assessedAt)) out.assessedAt = r.assessedAt;
  const assessedBy = shortText(r.assessedBy);
  if (assessedBy) out.assessedBy = assessedBy;
  if (r.platform === null) out.platform = null;
  else {
    const platform = shortText(r.platform);
    if (platform) out.platform = platform;
  }
  const evidenceUrl = httpsUrl(r.evidenceUrl);
  if (evidenceUrl) out.evidenceUrl = evidenceUrl;
  const invalidated = typeof r.invalidated === 'string' ? r.invalidated.trim().slice(0, QUALIFICATION_SUMMARY_MAX) : '';
  if (invalidated) out.invalidated = invalidated;
  return out;
}

/** `major.minor` of a Hola release string (`0.12.0`, `v0.12.0`, `cli-v0.12.0-rc.1`), or undefined. */
export function holaMajorMinor(version: string | null | undefined): string | undefined {
  if (typeof version !== 'string') return undefined;
  const m = /^(?:[a-z]+-)?v?(\d+)\.(\d+)\.\d+(?:-[0-9A-Za-z.-]+)?$/.exec(version.trim());
  return m ? `${Number(m[1])}.${Number(m[2])}` : undefined;
}

/**
 * The qualification to show on a host running `runningVersion` and offering
 * bundle `offeredVersion` (the catalog's newest installable stable version;
 * omit it where no version is in play). Lowering only:
 *   - a listed `blocking` limitation shows the entry as `experimental`, whatever
 *     it declared (a blocking limitation always means Experimental);
 *   - a `verified` entry is shown as `community` (keeping `declaredLevel` and a
 *     reason) when its evidence is incomplete, when the run was not on a Hola
 *     host (`assessedBy` other than `vm`), when it was for another bundle version
 *     than the one this host offers, when the running release cannot be read,
 *     or when the run's Hola major.minor is not the running one.
 * Every other entry is returned unchanged.
 */
export function displayedQualification(
  q: CatalogQualification,
  runningVersion: string,
  offeredVersion?: string | null,
): CatalogQualification {
  if (q.level !== 'experimental' && q.limitations.some((l) => l.severity === 'blocking')) {
    return {
      ...q,
      level: 'experimental',
      declaredLevel: q.declaredLevel ?? q.level,
      invalidated: 'Declared a higher level, but it lists a blocking limitation.',
    };
  }
  if (q.level !== 'verified') return q;
  const lower = (invalidated: string): CatalogQualification => ({
    ...q,
    level: 'community',
    declaredLevel: q.declaredLevel ?? 'verified',
    invalidated,
  });
  if (!q.assessedAt || !q.assessedVersion || !q.platform) {
    return lower('Declared Verified, but the index does not say which bundle, date and Hola release the run used.');
  }
  if (q.assessedBy !== 'vm') {
    return lower('Declared Verified, but the run behind it was not on a Hola host.');
  }
  if (offeredVersion !== undefined && offeredVersion !== q.assessedVersion) {
    return lower(
      offeredVersion
        ? `Verified at bundle ${q.assessedVersion}; this host is offered ${offeredVersion}, which has not been qualified.`
        : `Verified at bundle ${q.assessedVersion}; this host is offered no stable version of it.`,
    );
  }
  const assessed = holaMajorMinor(q.platform);
  if (!assessed) return lower(`Verified on Hola "${q.platform}", which is not a release this host can compare.`);
  const running = holaMajorMinor(runningVersion);
  if (!running) return lower(`Verified on Hola ${assessed}; this host cannot tell which Hola release it is running.`);
  if (running !== assessed)
    return lower(`Verified on Hola ${assessed}; this host runs Hola ${running}, where it has not been qualified.`);
  return q;
}

/**
 * The note for a level the server lowered (`declaredLevel` differs from
 * `level`), worded so it never reads as a current "Verified" (spec 017 FR-016):
 * `previously verified`, or `declared <level>`. One wording for the dashboard
 * pill and the CLI catalog list (#686). `undefined` when nothing was lowered.
 */
export function qualificationWasNote(q: CatalogQualification): string | undefined {
  if (!q.declaredLevel || q.declaredLevel === q.level) return undefined;
  return q.declaredLevel === 'verified' ? 'previously verified' : `declared ${q.declaredLevel}`;
}
