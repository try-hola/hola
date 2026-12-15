/**
 * Opt-in image retention (spec 014 FR-043, #413).
 *
 * Every upgrade pulls a new set of images and nothing ever removes the old
 * ones, so a long-lived host fills its disk — which is how #573's full-disk
 * pull began. Retention is OFF unless `HOLA_IMAGE_KEEP_RELEASES` is set: an
 * image removed by mistake is a rollback that can no longer start offline.
 *
 * The planner is pure and conservative. It only ever proposes an image that
 * is referenced SOLELY by this deployment's releases older than the newest N,
 * and never one used by the active release, the rollback target, or ANY
 * release of another deployment. Removal is never forced, so Docker itself
 * refuses an image a container still uses.
 */
import { parse as parseYaml } from 'yaml';

/** Never keep fewer than this many releases' images: the active one and one rollback target. */
export const MIN_KEEP_RELEASES = 2;

/** `HOLA_IMAGE_KEEP_RELEASES`: unset/empty/invalid = disabled; a number below 2 is raised to 2. */
export function imageKeepReleases(): number | undefined {
  const raw = process.env.HOLA_IMAGE_KEEP_RELEASES?.trim();
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.max(MIN_KEEP_RELEASES, Math.floor(parsed));
}

/**
 * The literal `image:` references in a compose document. An interpolated
 * reference (`${VAR}`) is NOT resolvable here and is dropped: an image this
 * code cannot name exactly is one it must never propose to remove.
 */
export function composeImages(compose: string): string[] {
  let doc: unknown;
  try {
    doc = parseYaml(compose);
  } catch {
    return [];
  }
  const services = (doc as { services?: Record<string, { image?: unknown }> } | null)?.services;
  if (!services || typeof services !== 'object') return [];
  const out = new Set<string>();
  for (const svc of Object.values(services)) {
    const image = svc?.image;
    if (typeof image === 'string' && image.trim() && !image.includes('$')) out.add(image.trim());
  }
  return [...out];
}

export interface ReleaseImages {
  releaseId: string;
  createdAt: string;
  images: string[];
}

export interface RetentionInput {
  /** This deployment's releases (any order). */
  releases: ReleaseImages[];
  activeReleaseId?: string;
  /** The release a rollback would return to, if any. */
  rollbackReleaseId?: string;
  /**
   * Further releases whose images must survive — the DEFAULT rollback target
   * (the newest release on a different version), which is not the previous
   * pointer after a same-version re-promote.
   */
  protectedReleaseIds?: readonly string[];
  /** Images referenced by any release of any OTHER deployment. */
  otherDeploymentImages: Iterable<string>;
  keep: number;
}

/** Images safe to remove (pure). */
export function planImageRetention(input: RetentionInput): string[] {
  const keep = Math.max(MIN_KEEP_RELEASES, input.keep);
  const newestFirst = [...input.releases].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  const retained = new Set<string>();
  newestFirst.slice(0, keep).forEach((r) => r.images.forEach((i) => retained.add(i)));
  const protectedIds = new Set([input.activeReleaseId, input.rollbackReleaseId, ...(input.protectedReleaseIds ?? [])]);
  for (const r of input.releases) {
    if (protectedIds.has(r.releaseId)) r.images.forEach((i) => retained.add(i));
  }
  for (const i of input.otherDeploymentImages) retained.add(i);

  const candidates = new Set<string>();
  newestFirst.slice(keep).forEach((r) => r.images.forEach((i) => candidates.add(i)));
  return [...candidates].filter((i) => !retained.has(i)).sort();
}
