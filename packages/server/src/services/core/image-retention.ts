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
 *
 * Interpolated references (`image: app:${TAG}`) are resolved against the
 * release's own app env, the way Compose would (#655). One that cannot be
 * named exactly still PROTECTS every image it could resolve to — each
 * variable the env does not define matches anything — so another
 * deployment's `${VAR}` reference is no longer invisible to the shared-image
 * check.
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

/** One `image:` reference, resolved as far as the env allows. */
export interface ImageRef {
  /** The reference as written. */
  raw: string;
  /** The image Compose would use, when every variable resolves (from the env, or a default). */
  exact?: string;
  /**
   * Set when any variable is NOT defined by the env (whether or not it has a
   * default): every image the reference could name. Each such variable is a
   * wildcard, since the runtime env can carry keys the release's own env does not.
   */
  pattern?: RegExp;
}

const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*/;

interface Interpolated {
  /** undefined: no exact value (an unset variable with no default, or a `?` error). */
  exact: string | undefined;
  /** Regex source matching every value the text could take. */
  pattern: string;
  /** Some variable was absent from the env. */
  uncertain: boolean;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Index of the `}` closing the `${` that starts at `open` (nesting-aware), or -1. */
function closingBrace(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '$' && text[i + 1] === '{') { depth++; i++; continue; }
    if (text[i] === '}') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/** Compose interpolation (`$VAR`, `${VAR}`, `${VAR:-d}`, `${VAR-d}`, `${VAR:?e}`, `${VAR?e}`, `${VAR:+r}`, `${VAR+r}`, `$$`). */
function interpolate(text: string, env: Readonly<Record<string, string>>): Interpolated {
  let exact: string | undefined = '';
  let pattern = '';
  let uncertain = false;
  const literal = (t: string) => { if (exact !== undefined) exact += t; pattern += escapeRegex(t); };
  const unknown = (value: string | undefined) => {
    uncertain = true;
    exact = exact !== undefined && value !== undefined ? exact + value : undefined;
    pattern += '.*';
  };
  const nested = (sub: Interpolated) => {
    if (sub.uncertain) uncertain = true;
    exact = exact !== undefined && sub.exact !== undefined ? exact + sub.exact : undefined;
    pattern += sub.pattern;
  };

  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c !== '$') { literal(c); i++; continue; }
    if (text[i + 1] === '$') { literal('$'); i += 2; continue; }
    let name: string;
    let op = '';
    let arg = '';
    if (text[i + 1] === '{') {
      const end = closingBrace(text, i);
      if (end < 0) { unknown(undefined); break; } // Compose rejects it; never guess
      const body = text.slice(i + 2, end);
      const m = VAR_NAME.exec(body);
      if (!m) { unknown(undefined); i = end + 1; continue; }
      name = m[0];
      const rest = body.slice(name.length);
      const opMatch = /^(:-|-|:\?|\?|:\+|\+)/.exec(rest);
      if (rest && !opMatch) { unknown(undefined); i = end + 1; continue; }
      op = opMatch?.[0] ?? '';
      arg = rest.slice(op.length);
      i = end + 1;
    } else {
      const m = VAR_NAME.exec(text.slice(i + 1));
      if (!m) { literal('$'); i++; continue; }
      name = m[0];
      i += 1 + name.length;
    }

    const has = Object.prototype.hasOwnProperty.call(env, name);
    const value = has ? env[name] : undefined;
    const set = value !== undefined;
    const nonEmpty = set && value !== '';
    switch (op) {
      case '':
        if (set) literal(value); else unknown(undefined);
        break;
      case ':-':
      case '-': {
        const useValue = op === ':-' ? nonEmpty : set;
        if (useValue) literal(value!);
        else if (set) nested(interpolate(arg, env)); // set but empty, `:-`: the default is certain
        else { const d = interpolate(arg, env); unknown(d.exact); }
        break;
      }
      case ':?':
      case '?': {
        const ok = op === ':?' ? nonEmpty : set;
        if (ok) literal(value!); else unknown(undefined);
        break;
      }
      case ':+':
      case '+': {
        const useAlt = op === ':+' ? nonEmpty : set;
        if (useAlt) nested(interpolate(arg, env));
        else if (set) literal('');
        else unknown('');
        break;
      }
    }
  }
  return { exact, pattern, uncertain };
}

/**
 * Every `image:` reference in a compose document, resolved against `env` (the
 * release's app env). A reference that resolves fully carries `exact`; one
 * that depends on a variable `env` does not define also carries `pattern`.
 */
export function composeImageRefs(compose: string, env: Readonly<Record<string, string>>): ImageRef[] {
  let doc: unknown;
  try {
    doc = parseYaml(compose);
  } catch {
    return [];
  }
  const services = (doc as { services?: Record<string, { image?: unknown }> } | null)?.services;
  if (!services || typeof services !== 'object') return [];
  const out: ImageRef[] = [];
  const seen = new Set<string>();
  for (const svc of Object.values(services)) {
    const image = svc?.image;
    if (typeof image !== 'string' || !image.trim()) continue;
    const raw = image.trim();
    if (seen.has(raw)) continue;
    seen.add(raw);
    const r = interpolate(raw, env);
    const exact = r.exact?.trim() || undefined;
    out.push({ raw, ...(exact ? { exact } : {}), ...(r.uncertain || !exact ? { pattern: new RegExp(`^${r.pattern}$`) } : {}) });
  }
  return out;
}

/**
 * The literal `image:` references in a compose document. An interpolated
 * reference (`${VAR}`) is NOT resolvable without an env and is dropped: an
 * image this code cannot name exactly is one it must never propose to remove.
 */
export function composeImages(compose: string): string[] {
  return composeImageRefs(compose, {}).flatMap((r) => (r.exact && !r.pattern ? [r.exact] : []));
}

/** Split resolved references into what can be named (removal candidates) and what can only be matched (protection). */
export function releaseImagesOf(refs: readonly ImageRef[]): { images: string[]; patterns: RegExp[] } {
  return {
    images: [...new Set(refs.flatMap((r) => (r.exact ? [r.exact] : [])))],
    patterns: refs.flatMap((r) => (r.pattern ? [r.pattern] : [])),
  };
}

export interface ReleaseImages {
  releaseId: string;
  createdAt: string;
  images: string[];
  /** References this release makes that could not be named exactly; they protect whatever they could match. */
  patterns?: readonly RegExp[];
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
  /** References by other deployments' releases that could not be named exactly (#655). */
  otherDeploymentPatterns?: Iterable<RegExp>;
  keep: number;
}

/** Images safe to remove (pure). */
export function planImageRetention(input: RetentionInput): string[] {
  const keep = Math.max(MIN_KEEP_RELEASES, input.keep);
  const newestFirst = [...input.releases].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  const retained = new Set<string>();
  const retainedPatterns: RegExp[] = [...(input.otherDeploymentPatterns ?? [])];
  const retain = (r: ReleaseImages) => {
    r.images.forEach((i) => retained.add(i));
    retainedPatterns.push(...(r.patterns ?? []));
  };
  newestFirst.slice(0, keep).forEach(retain);
  const protectedIds = new Set([input.activeReleaseId, input.rollbackReleaseId, ...(input.protectedReleaseIds ?? [])]);
  for (const r of input.releases) {
    if (protectedIds.has(r.releaseId)) retain(r);
  }
  for (const i of input.otherDeploymentImages) retained.add(i);

  const candidates = new Set<string>();
  newestFirst.slice(keep).forEach((r) => r.images.forEach((i) => candidates.add(i)));
  return [...candidates].filter((i) => !retained.has(i) && !retainedPatterns.some((p) => p.test(i))).sort();
}
