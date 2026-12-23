/**
 * Superseded vulnerable versions (spec 024): the one rule the server, the CLI and
 * the dashboard share.
 *
 * A version is *superseded* when its verified scan summary (spec 023) applied a
 * waiver for advisory X — one that does not say the finding cannot affect the app
 * — and the newest version eligible on its channel has a verified summary that
 * lists X neither as a fixable finding nor as a waiver. Both summaries are signed
 * by the catalog's publishing identity; nothing unsigned (the catalog index only
 * says which versions exist) can mark a finding fixed, unfixed or exploited.
 */

import type { ScanSummaryView, ScanWaiver } from './supply-chain';

/** Exploited information older than this many days is shown as possibly out of date. */
export const KEV_STALE_AFTER_DAYS = 30;

export type SupersessionStatus = 'superseded' | 'superseded-exploited' | 'unverified';

export type SupersededFinding = {
  id: string;
  repository: string;
  reason?: string;
  issue?: string;
  /** From a signed KEV record; `null` when no summary used carried one ("not recorded"). */
  exploited: boolean | null;
};

export type SupersessionAssessment = {
  status: SupersessionStatus;
  /** The candidate (or installed) version. */
  version: string;
  /** The newest version eligible on the candidate's channel. */
  fixedVersion: string;
  fixedChannel?: string;
  findings: SupersededFinding[];
  /** The newest KEV snapshot the decision used. */
  kev?: { catalogVersion: string; dateReleased: string; stale: boolean };
  /** Why the fixed version could not be checked; present iff `status === 'unverified'`. */
  reason?: string;
  assessedAt: string;
};

export type SupersessionAcknowledgementKind = 'confirmed' | 'exploited-override';

/** What a release records when an install needed, and was given, a confirmation or override. */
export type SupersessionAcknowledgement = {
  kind: SupersessionAcknowledgementKind;
  by?: string;
  at: string;
  assessment: SupersessionAssessment;
};

/** The update check's rule 3 notice, as stored on a deployment. */
export type UpdateFixNotice = {
  installedVersion: string;
  latestVersion: string;
  assessment: SupersessionAssessment;
};

/** What an install of an assessed version needs. */
export type SupersessionAcknowledgementNeed = 'none' | 'confirm' | 'override';

export const SUPERSESSION_ERROR_CODES = {
  superseded: 'SUPERSEDED_VERSION',
  exploited: 'SUPERSEDED_EXPLOITED',
} as const;

/** Waivers that can matter: applied, and not marked "not affected" (owner decision 2). */
export function applicableWaivers(summary: ScanSummaryView | undefined): ScanWaiver[] {
  if (!summary) return [];
  const seen = new Set<string>();
  const out: ScanWaiver[] = [];
  for (const w of summary.waivers) {
    if (w.notAffected !== undefined) continue;
    const key = `${w.id}\n${w.repository}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(w);
  }
  return out;
}

/** Every advisory id a summary still reports: fixable CRITICAL/HIGH ids and applied waivers. */
function reportedIds(summary: ScanSummaryView): Set<string> {
  const ids = new Set<string>();
  for (const image of summary.images) {
    for (const id of image.fixableIds.critical) ids.add(id);
    for (const id of image.fixableIds.high) ids.add(id);
  }
  for (const w of summary.waivers) ids.add(w.id);
  return ids;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether a KEV snapshot released at `dateReleased` is older than the staleness bound at `now`. */
function kevIsStale(dateReleased: string, now: Date): boolean {
  const released = Date.parse(dateReleased);
  return Number.isFinite(released) && now.getTime() - released > KEV_STALE_AFTER_DAYS * DAY_MS;
}

/**
 * The same assessment with `kev.stale` judged at `now` rather than when it was made:
 * a stored assessment (a deployment's rule 3 notice) is shown long after it was
 * computed, and its snapshot ages while it waits.
 */
export function withCurrentKevStaleness(a: SupersessionAssessment, now: Date = new Date()): SupersessionAssessment {
  if (!a.kev) return a;
  const stale = kevIsStale(a.kev.dateReleased, now);
  return stale === a.kev.stale ? a : { ...a, kev: { ...a.kev, stale } };
}

/**
 * The verdict for one candidate. Undefined means no rule applies: no verified
 * candidate summary, no applicable waiver, no newer eligible version, or the
 * newer version's verified summary still reports every applicable finding.
 *
 * `fixed.summary` must be a VERIFIED summary (the caller only passes one taken
 * from a `verified` scan verdict); `fixed.unavailable` says why there is none.
 */
export function assessSupersession(input: {
  version: string;
  summary: ScanSummaryView | undefined;
  fixed:
    | { version: string; channel?: string; summary: ScanSummaryView; unavailable?: undefined }
    | { version: string; channel?: string; summary?: undefined; unavailable: string }
    | undefined;
  now?: Date;
}): SupersessionAssessment | undefined {
  const { version, summary, fixed } = input;
  const waivers = applicableWaivers(summary);
  if (!summary || waivers.length === 0 || !fixed) return undefined;
  const now = input.now ?? new Date();

  const records = [summary.kev, fixed.summary?.kev].filter((k): k is NonNullable<typeof k> => k !== undefined);
  const exploitedIds = new Set(records.flatMap((k) => k.exploited));
  const exploitedOf = (id: string): boolean | null => (records.length === 0 ? null : exploitedIds.has(id));
  const newest = records.reduce<(typeof records)[number] | undefined>(
    (a, b) => (!a || b.dateReleased > a.dateReleased ? b : a),
    undefined,
  );
  const kev = newest
    ? {
        catalogVersion: newest.catalogVersion,
        dateReleased: newest.dateReleased,
        stale: kevIsStale(newest.dateReleased, now),
      }
    : undefined;

  const finding = (w: ScanWaiver): SupersededFinding => ({
    id: w.id,
    repository: w.repository,
    ...(w.reason !== undefined ? { reason: w.reason } : {}),
    ...(w.issue !== undefined ? { issue: w.issue } : {}),
    exploited: exploitedOf(w.id),
  });
  const base = {
    version,
    fixedVersion: fixed.version,
    ...(fixed.channel !== undefined ? { fixedChannel: fixed.channel } : {}),
    ...(kev ? { kev } : {}),
    assessedAt: now.toISOString(),
  };

  if (!fixed.summary) {
    return { ...base, status: 'unverified', findings: waivers.map(finding), reason: fixed.unavailable };
  }
  const still = reportedIds(fixed.summary);
  const findings = waivers.filter((w) => !still.has(w.id)).map(finding);
  if (findings.length === 0) return undefined;
  return {
    ...base,
    status: findings.some((f) => f.exploited === true) ? 'superseded-exploited' : 'superseded',
    findings,
  };
}

export function requiredAcknowledgement(a: SupersessionAssessment | undefined): SupersessionAcknowledgementNeed {
  if (!a) return 'none';
  return a.status === 'superseded-exploited' ? 'override' : 'confirm';
}

/**
 * The repository of an OCI reference, `<registry>/<path>` with any tag or digest
 * removed. Used to match a by-reference install to the official catalog's app.
 */
export function bundleRepository(ref: string): string {
  let r = ref.trim().replace(/^oci:\/\//, '');
  const at = r.indexOf('@');
  if (at >= 0) r = r.slice(0, at);
  const slash = r.lastIndexOf('/');
  const colon = r.lastIndexOf(':');
  if (colon > slash) r = r.slice(0, colon);
  return r.toLowerCase();
}

// --- One text vocabulary for the CLI and the dashboard -----------------------

const exploitedWord = (f: SupersededFinding) => (f.exploited === true ? 'known exploited' : undefined);

/** The one-line headline. Never says "not exploited". */
export function supersessionHeadline(a: SupersessionAssessment): string {
  const n = a.findings.length;
  const what = n === 1 ? 'a waived vulnerability' : `${n} waived vulnerabilities`;
  switch (a.status) {
    case 'superseded':
      return `${a.version} has ${what} that ${a.fixedVersion} fixes.`;
    case 'superseded-exploited':
      return `${a.version} has ${what} that ${a.fixedVersion} fixes, recorded as known exploited.`;
    case 'unverified':
      return `Could not check whether ${a.fixedVersion} fixes ${what} in ${a.version}: ${a.reason ?? 'its scan summary is not verified'}.`;
  }
}

/** The same fact, worded for an installed deployment (rule 3). */
export function updateFixHeadline(a: SupersessionAssessment): string {
  const n = a.findings.length;
  const what = n === 1 ? 'a waived vulnerability' : `${n} waived vulnerabilities`;
  switch (a.status) {
    case 'superseded':
      return `Update ${a.fixedVersion} fixes ${what} in the installed ${a.version}.`;
    case 'superseded-exploited':
      return `Update ${a.fixedVersion} fixes ${what} in the installed ${a.version}, recorded as known exploited.`;
    case 'unverified':
      return `Could not check whether update ${a.fixedVersion} fixes ${what} in the installed ${a.version}: ${a.reason ?? 'its scan summary is not verified'}.`;
  }
}

/** One line per finding: id, repository, exploited mark, and the waiver reason when present. */
export function supersessionFindingLines(a: SupersessionAssessment): string[] {
  return a.findings.map((f) => {
    const mark = exploitedWord(f);
    return `${f.id} (${f.repository})${mark ? ` [${mark}]` : ''}${f.reason ? ` — waived: ${f.reason}` : ''}`;
  });
}

/** Where the exploited information comes from and how old it is. */
export function supersessionKevLine(a: SupersessionAssessment): string {
  if (!a.kev) return 'Known-exploited status was not recorded for these versions.';
  return (
    `Known-exploited information as of ${a.kev.dateReleased.slice(0, 10)} (KEV catalog ${a.kev.catalogVersion})` +
    (a.kev.stale ? `, more than ${KEV_STALE_AFTER_DAYS} days old.` : '.')
  );
}

/** What the operator can do, naming the CLI flag (the dashboard has the matching checkbox). */
export function supersessionRemedy(a: SupersessionAssessment): string {
  if (a.status === 'superseded-exploited') {
    return (
      `Install ${a.fixedVersion} instead. Only the server's operator can install ${a.version}, ` +
      `with --allow-exploited (API: allowExploited); the override is logged.`
    );
  }
  return `Install ${a.fixedVersion} instead, or confirm with --allow-superseded (API: allowSuperseded) to install ${a.version} anyway.`;
}

/** The refusal message the server returns (409). */
export function supersessionRefusal(a: SupersessionAssessment): string {
  const ids = a.findings.map((f) => `${f.id} (${f.repository})`).join(', ');
  return `${supersessionHeadline(a)} Findings: ${ids}. ${supersessionRemedy(a)}`;
}

/** The rollback warning (never a refusal). */
export function rollbackSupersessionWarning(a: SupersessionAssessment): string {
  if (a.status === 'unverified') return `Rolling back onto ${a.version}. ${supersessionHeadline(a)}`;
  return `Rolled back onto ${a.version}: ${supersessionHeadline(a)} Upgrade again once the problem that caused the rollback is resolved.`;
}
