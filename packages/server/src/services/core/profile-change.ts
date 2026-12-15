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
import { parse } from 'yaml';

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

/**
 * Service name → its `profiles:` list, read from a release's stored compose
 * text with YAML merge keys resolved (the compose validator refuses `extends:`).
 * `undefined` when the text is absent or unreadable: a caller then knows
 * nothing about the release's services, which is not the same as "it has none".
 *
 * Used only for a release switch (#711), where one side of the comparison is a
 * release Compose no longer renders: the previous release's file is not the one
 * in the runtime directory any more, so its services can only be read from the
 * text. A profile Compose would reach some other way (`include:`) is not seen,
 * which can only make a switch keep or remove less, never more.
 */
export function composeServiceProfiles(composeYaml: string | undefined): Map<string, string[]> | undefined {
  if (composeYaml === undefined) return undefined;
  let doc: unknown;
  try {
    doc = parse(composeYaml, { merge: true });
  } catch {
    return undefined;
  }
  const services = (doc && typeof doc === 'object' && !Array.isArray(doc))
    ? (doc as { services?: unknown }).services
    : undefined;
  if (!services || typeof services !== 'object' || Array.isArray(services)) return undefined;
  const out = new Map<string, string[]>();
  for (const [name, svc] of Object.entries(services as Record<string, unknown>)) {
    const profiles = (svc && typeof svc === 'object' && !Array.isArray(svc))
      ? (svc as { profiles?: unknown }).profiles
      : undefined;
    out.set(name, Array.isArray(profiles) ? profiles.filter((p): p is string => typeof p === 'string') : []);
  }
  return out;
}

/** The selection a release switch (promote or rollback) leaves an install with (#711). */
export interface ReleaseProfileResolution {
  /** The selection to persist, in the new release's declared order. */
  selected: string[];
  /** Previously selected keys the new release does not declare: turned off. */
  dropped: string[];
  /**
   * Profiles new in this release turned ON, because each is now the only way
   * to run a service the previous release ran (a service the package moved
   * behind a new profile). Without it the switch would stop that service.
   */
  carried: string[];
  /** Profiles new in this release left off: the operator opts in. */
  offered: string[];
}

/**
 * Re-resolve an install's selected profiles against the release it switches
 * to (#711). Kept keys stay selected; keys the release no longer declares are
 * dropped; a profile the release adds stays OFF, whatever its `default` says,
 * so an upgrade never pulls a new optional service onto an existing install.
 *
 * The one exception keeps what already runs running: a new profile that gates
 * a service the previous release ran (unprofiled there, or under a selected
 * profile) and that no kept profile runs is turned on, the first such profile
 * in declared order. A switch changes which services run only where the new
 * release itself removes one.
 *
 * `previousDeclared` undefined means the previous manifest is unknown: nothing
 * can be called new, so nothing is offered or carried. Absent compose maps
 * carry nothing.
 */
export function resolveProfilesForRelease(input: {
  previousSelected: readonly string[];
  previousDeclared: readonly string[] | undefined;
  nextDeclared: readonly AppProfileConfig[];
  previousCompose?: ReadonlyMap<string, readonly string[]>;
  nextCompose?: ReadonlyMap<string, readonly string[]>;
}): ReleaseProfileResolution {
  const nextKeys = input.nextDeclared.map((p) => p.key);
  const declared = new Set(nextKeys);
  const previous = [...new Set(input.previousSelected)];
  const on = new Set(previous.filter((k) => declared.has(k)));
  const dropped = previous.filter((k) => !declared.has(k));

  const before = input.previousDeclared === undefined ? undefined : new Set(input.previousDeclared);
  const fresh = before === undefined ? [] : nextKeys.filter((k) => !before.has(k));
  const freshSet = new Set(fresh);

  const wasOn = new Set(previous);
  const carried = new Set<string>();
  if (input.previousCompose && input.nextCompose && fresh.length > 0) {
    for (const [service, profiles] of input.nextCompose) {
      if (profiles.length === 0 || profiles.some((p) => on.has(p))) continue;
      const ran = input.previousCompose.get(service);
      if (ran === undefined || (ran.length > 0 && !ran.some((p) => wasOn.has(p)))) continue;
      const gate = nextKeys.find((k) => freshSet.has(k) && profiles.includes(k));
      if (gate === undefined) continue;
      carried.add(gate);
      on.add(gate);
    }
  }

  return {
    selected: nextKeys.filter((k) => on.has(k)),
    dropped,
    carried: nextKeys.filter((k) => carried.has(k)),
    offered: fresh.filter((k) => !carried.has(k)),
  };
}

/**
 * The services a release switch must remove although they are gone from the
 * new compose entirely (#711): services the previous release ran through a
 * selected profile (`previousCompose`, `previousSelected`) that the new
 * release's document rendered with every profile on (`widest`) no longer has,
 * and that still have a container (`existing`). `compose up` without
 * `--remove-orphans` never touches them, and `compose rm` cannot name a service
 * the file does not declare, so they are removed by container. An UNPROFILED
 * service a release drops is not in scope: Hola never removes those orphans.
 */
export function servicesDepartedWithRelease(
  previousCompose: ReadonlyMap<string, readonly string[]> | undefined,
  previousSelected: readonly string[],
  widest: unknown,
  existing: readonly string[],
): string[] {
  if (!previousCompose) return [];
  const stays = new Set(renderedServiceNames(widest));
  const present = new Set(existing);
  const wasOn = new Set(previousSelected);
  const out: string[] = [];
  for (const [service, profiles] of previousCompose) {
    if (profiles.length === 0 || !profiles.some((p) => wasOn.has(p))) continue;
    if (stays.has(service) || !present.has(service)) continue;
    out.push(service);
  }
  return out;
}
