/**
 * Changing an installed app's optional Compose profiles (#702).
 *
 * Profiles used to be resolved once, at create time (`resolveSelectedProfiles`
 * in deployment.ts), and then carried unchanged by every compose call. This
 * module holds the two pure decisions behind changing them afterwards:
 *
 *  - {@link planProfileChange}: validate a requested selection against what the
 *    ACTIVE release's manifest declares and say what it turns on and off. An
 *    unknown key is refused, never dropped: at install a key the app does not
 *    declare is quietly ignored (#162), but here the operator is asking to
 *    change THIS app, and silently doing less than asked would report success
 *    for a change that never happened.
 *  - {@link servicesLeavingProfiles}: which compose services must be stopped
 *    and removed because the change deactivates them, from the documents
 *    Compose rendered and the containers that exist. `up -d` never removes a
 *    container whose profile went inactive (there is no `--remove-orphans`
 *    here, and a profiled service is not an orphan anyway), so without this the
 *    disabled service would keep running.
 */

import type { AppProfileConfig } from '@hola/shared';

import { ValidationError } from '../../middleware/error-mapping';

export interface ProfileChangePlan {
  /** The selection to persist, in declared order. */
  selected: string[];
  /** Keys this change turns on. */
  enabled: string[];
  /** Keys this change turns off (may include a key a newer release no longer declares). */
  disabled: string[];
  changed: boolean;
}

function invalid(message: string, code: string, details?: Record<string, unknown>): never {
  const err = new ValidationError(message, details ? { code, ...details } : { code });
  err.code = code;
  throw err;
}

/**
 * Validate `body` (`{ profiles: string[] }`, the COMPLETE selection) against the
 * profiles the active release declares, and compare it with the current one.
 */
export function planProfileChange(
  declared: readonly AppProfileConfig[],
  current: readonly string[],
  body: unknown,
): ProfileChangePlan {
  const requested = (body && typeof body === 'object' && !Array.isArray(body))
    ? (body as { profiles?: unknown }).profiles
    : undefined;
  if (!Array.isArray(requested) || requested.some((k) => typeof k !== 'string')) {
    invalid('profiles must be an array of profile keys (an empty array turns every optional profile off).', 'INVALID_PROFILES');
  }
  const keys = requested as string[];
  const declaredKeys = declared.map((p) => p.key);
  const unknown = [...new Set(keys.filter((k) => !declaredKeys.includes(k)))];
  if (unknown.length > 0) {
    const known = declaredKeys.length ? `Declared profiles: ${declaredKeys.join(', ')}.` : 'This app declares no optional profiles.';
    invalid(
      `Unknown profile${unknown.length === 1 ? '' : 's'} ${unknown.map((k) => `'${k}'`).join(', ')}. ${known}`,
      'UNKNOWN_PROFILE',
      { unknown, declared: declaredKeys },
    );
  }

  const want = new Set(keys);
  const selected = declaredKeys.filter((k) => want.has(k));
  const before = new Set(current);
  const enabled = selected.filter((k) => !before.has(k));
  const disabled = current.filter((k) => !want.has(k));
  return { selected, enabled, disabled, changed: enabled.length > 0 || disabled.length > 0 };
}

/**
 * The service names of a document `docker compose config --format json`
 * rendered. Throws when there is no `services` map: a change must never decide
 * what to remove from a document it could not read.
 */
export function renderedServiceNames(config: unknown): string[] {
  const services = (config && typeof config === 'object' && !Array.isArray(config))
    ? (config as { services?: unknown }).services
    : undefined;
  if (!services || typeof services !== 'object' || Array.isArray(services)) {
    throw new Error('Compose rendered no services map; refusing to decide which services to remove.');
  }
  return Object.keys(services);
}

/**
 * Which compose services a profile change must stop and remove, decided from
 * what Compose itself RENDERED rather than from the YAML text (a raw parse
 * misses a `profiles:` reached through a `<<:` merge key, `extends:` or
 * `include:`):
 *
 *  - `widest`: the document rendered with every profile on (declared, previous
 *    and new), i.e. every service a profile can bring up;
 *  - `next`: the document rendered with the new selection, i.e. what `up` runs;
 *  - `existing`: the services that have a container in the project now.
 *
 * A service in `widest` but not in `next` is one no selected profile runs; it
 * is removed only if a container of it exists. Deciding from the actual
 * containers rather than from "the previous selection" makes a retry of a
 * failed change converge: the services a disabled profile left behind are
 * still found.
 */
export function servicesLeavingProfiles(widest: unknown, next: unknown, existing: readonly string[]): string[] {
  const active = new Set(renderedServiceNames(next));
  const present = new Set(existing);
  return renderedServiceNames(widest).filter((name) => !active.has(name) && present.has(name));
}
