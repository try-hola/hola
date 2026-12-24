import type { AppBackupHook, AppBackupParticipation } from '@hola/shared';
import { BACKUP_EXCLUDE_MAX_PATHS, isBackupExcludePath } from '@hola/shared/contracts';
import type { Logger } from '../../lib/logger';

/**
 * Narrow-shape coercion for the bundle manifest's optional `backup` block
 * (#121), mirroring `coerceManifestAuth` / `coerceManifestUpgrade`. A hook is
 * kept only when it names a service and a non-empty exec-form command
 * (all-string argv); anything malformed is dropped.
 *
 * Spec 004 (FR-001–004): the block may be the legacy singular object
 * (`{ preHook?, postHook? }`) or a plural array of participations, each with
 * its own `id`. This coercer always **emits the array** — the singular form
 * becomes a one-element list whose participation id is `default` — so a
 * freshly-coerced manifest is always the canonical shape and every server-side
 * reader (the broker, the pre-upgrade snapshot, the coverage judgement) has
 * exactly one shape to handle. A value already on disk (written by a server
 * before this feature, or a legacy release manifest) is read through
 * `backupParticipations()` instead, which accepts either shape directly —
 * this function is only the publish/finalize-time coercer, which is why it
 * alone takes a `Logger` and logs one warning per drop.
 *
 * Drop rules (never throw — a malformed entry degrades, per ADR 0003):
 * - a plural entry with no usable `id` (non-string, empty after trim);
 * - a plural entry whose `id` repeats an earlier one (first wins);
 * - an entry (singular or plural) with neither a well-formed `preHook` nor
 *   `postHook` survives.
 */

type CoerceCtx = { appId?: string; version?: string };

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

/** A command must be a non-empty array of non-empty strings (exec form, no shell-string). */
function asCommand(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.length === 0) return undefined;
  if (!v.every((x) => typeof x === 'string' && x.length > 0)) return undefined;
  return v as string[];
}

function coerceHook(value: unknown): AppBackupHook | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const service = asString(rec.service);
  const command = asCommand(rec.command);
  if (!service || !command) return undefined;
  return { service, command };
}

/** The singular legacy shape → a one-element list named `default`, or `undefined` if neither hook survives. */
function coerceSingular(rec: Record<string, unknown>): AppBackupParticipation[] | undefined {
  const preHook = coerceHook(rec.preHook);
  const postHook = coerceHook(rec.postHook);
  if (!preHook && !postHook) return undefined;
  const participation: AppBackupParticipation = { id: 'default' };
  if (preHook) participation.preHook = preHook;
  if (postHook) participation.postHook = postHook;
  return [participation];
}

/** The plural shape: filtered to well-formed, uniquely-identified entries, in declaration order. */
function coercePlural(entries: unknown[], logger: Logger | undefined, ctx: CoerceCtx): AppBackupParticipation[] {
  const out: AppBackupParticipation[] = [];
  const seen = new Set<string>();

  for (const raw of entries) {
    const rec = asRecord(raw);
    if (!rec) {
      logger?.warn('Dropping backup participation: not an object', { ...ctx });
      continue;
    }
    const id = asString(rec.id);
    if (!id) {
      logger?.warn('Dropping backup participation: missing or blank id', { ...ctx });
      continue;
    }
    if (seen.has(id)) {
      logger?.warn('Dropping backup participation: duplicate id, keeping the first', { ...ctx, id });
      continue;
    }
    const preHook = coerceHook(rec.preHook);
    const postHook = coerceHook(rec.postHook);
    if (!preHook && !postHook) {
      logger?.warn('Dropping backup participation: no well-formed preHook or postHook', { ...ctx, id });
      continue;
    }
    seen.add(id);
    const participation: AppBackupParticipation = { id };
    if (preHook) participation.preHook = preHook;
    if (postHook) participation.postHook = postHook;
    out.push(participation);
  }

  return out;
}

export function coerceManifestBackup(
  value: unknown,
  logger?: Logger,
  ctx: CoerceCtx = {},
): AppBackupParticipation[] | undefined {
  if (Array.isArray(value)) {
    const participations = coercePlural(value, logger, ctx);
    return participations.length > 0 ? participations : undefined;
  }

  const rec = asRecord(value);
  if (!rec) return undefined;

  return coerceSingular(rec);
}

/**
 * Coercion for the manifest's optional top-level `backupExclude` list (#705):
 * data-root-relative paths `backup@1` should not capture. Each entry must match
 * `BACKUP_EXCLUDE_PATH_PATTERN` exactly (no trimming, no normalising): a path
 * that is absolute, climbs with `..`, names the data root (`.`), carries a glob
 * or whitespace, or reaches into `.hola` is dropped with a warning, as is a
 * duplicate and anything past `BACKUP_EXCLUDE_MAX_PATHS`.
 *
 * Dropping fails safe: a dropped entry is simply captured, as it was before the
 * field existed. A non-array value is dropped whole. Returns `undefined` when
 * nothing survives, so a manifest without the field is unchanged downstream.
 */
export function coerceManifestBackupExclude(
  value: unknown,
  logger?: Logger,
  ctx: CoerceCtx = {},
): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    logger?.warn('Dropping backupExclude: not an array', { ...ctx });
    return undefined;
  }
  const out: string[] = [];
  for (const entry of value) {
    if (!isBackupExcludePath(entry)) {
      logger?.warn('Dropping backupExclude entry: not a literal data-root-relative path', {
        ...ctx,
        entry: typeof entry === 'string' ? entry.slice(0, 64) : typeof entry,
      });
      continue;
    }
    if (out.includes(entry)) {
      logger?.warn('Dropping backupExclude entry: duplicate', { ...ctx, entry });
      continue;
    }
    if (out.length >= BACKUP_EXCLUDE_MAX_PATHS) {
      logger?.warn('Dropping backupExclude entry: too many entries', { ...ctx, entry, max: BACKUP_EXCLUDE_MAX_PATHS });
      continue;
    }
    out.push(entry);
  }
  return out.length > 0 ? out : undefined;
}
