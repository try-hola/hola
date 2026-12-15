import type { CatalogQualification, QualificationLevel, QualificationSeverity } from '@hola/shared';

/**
 * Catalog qualification vocabulary (spec 017; criteria in try-hola/apps
 * docs/qualification.md). Fixed and conservative:
 *   - only `level === 'verified'` ever renders the word "Verified" — a lowered
 *     level says "previously verified", never "Verified";
 *   - an official app with no record is "Not assessed", which is neutral;
 *   - the level is display-only: nothing here decides what can be installed.
 */
export const QUALIFICATION_LABEL: Record<QualificationLevel | 'none', string> = {
  verified: 'Verified',
  community: 'Community',
  experimental: 'Experimental',
  none: 'Not assessed',
};

export const QUALIFICATION_TONE: Record<QualificationLevel | 'none', string> = {
  verified: 'text-success bg-success/10',
  community: 'text-text-muted bg-surface-2',
  experimental: 'text-warning bg-warning/10',
  none: 'text-text-faint bg-surface-2',
};

/** One sentence on what the level means, for the badge's title and panel. */
export const QUALIFICATION_MEANING: Record<QualificationLevel | 'none', string> = {
  verified: 'Installed, used, upgraded, backed up and restored on a real Hola host at this bundle version.',
  community: 'Packaged to the catalog standards and checked automatically, but not yet proved end to end on a Hola host.',
  experimental: 'Known to break in a way you are likely to hit. Read the limitations before installing.',
  none: 'This app has no qualification record yet.',
};

export const SEVERITY_LABEL: Record<QualificationSeverity, string> = {
  blocking: 'Blocking',
  degraded: 'Degraded',
  informational: 'Note',
};

export const SEVERITY_TONE: Record<QualificationSeverity, string> = {
  blocking: 'text-danger',
  degraded: 'text-warning',
  informational: 'text-text-muted',
};

const METHOD_LABEL: Record<string, string> = {
  vm: 'run on a disposable Hola host',
  'local-docker': 'run on a local Docker host',
  'registry-api': 'registry check (no Hola host)',
  'dry-run': 'dry run',
  'desk-review': 'desk review',
};

export function qualificationMethod(assessedBy: string | undefined): string | undefined {
  if (!assessedBy) return undefined;
  return METHOD_LABEL[assessedBy] ?? assessedBy;
}

/** Text of the pill: the label, plus the limitation count for Experimental. */
export function qualificationPill(q: CatalogQualification | undefined): string {
  if (!q) return QUALIFICATION_LABEL.none;
  if (q.level === 'experimental' && q.limitations.length > 0) {
    const n = q.limitations.length;
    return `${QUALIFICATION_LABEL.experimental} · ${n} limitation${n === 1 ? '' : 's'}`;
  }
  return QUALIFICATION_LABEL[q.level];
}

/** The lowered-level note, worded so it never reads as a current "Verified". */
export function qualificationWasNote(q: CatalogQualification): string | undefined {
  if (!q.declaredLevel || q.declaredLevel === q.level) return undefined;
  return q.declaredLevel === 'verified' ? 'previously verified' : `declared ${q.declaredLevel}`;
}
