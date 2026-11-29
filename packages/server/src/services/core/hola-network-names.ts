/**
 * Which DNS names an app puts on the shared `hola` network, and when two apps'
 * names collide there (#622).
 *
 * Docker gives a container, on every network it joins, an alias for its Compose
 * SERVICE NAME and for its `container_name`. Compose cannot be told to omit
 * either per network, so a container attached to `hola` answers to its service
 * name there as well as to the deployment-id alias Hola adds for Traefik.
 * Docker's embedded DNS resolves a name against a container's networks in
 * lexical order of the NETWORK NAME and answers from the first network that has
 * a match, so for a container on both `<deploymentId>_default` and `hola` a name
 * held by another app on `hola` can win over the container's own sibling,
 * depending on whether `hola` sorts before the project network. That is
 * decided by the deployment id, not by anything the package author controls.
 *
 * This module does not change what is attached. It answers, from compose
 * text, which names ARE attached, so the install path can refuse the
 * combinations that put one app's lookups at another app's container.
 *
 * Pure: no I/O, no Docker. Keep `holaNetworkNames` in step with
 * `compose-network.ts` (the attach helpers); the unit tests run the real
 * helpers and compare.
 */

import { parse } from 'yaml';
import { PLATFORM_HOLA_ALIASES, PLATFORM_HOLA_GENERIC_ALIASES } from '@hola/shared/compose-validate';

export interface HolaNetworkNames {
  /** Names (service names and `container_name`s) of services joined to `hola`. */
  attached: string[];
  /** Names of services that stay on the project network only. */
  internal: string[];
}

export interface HolaNetworkNameOptions {
  /** The manifest-declared ingress service (falls back like `attachToHolaNetwork`). */
  ingressService?: string;
  /** The ingress service is joined to `hola` (false for `tailscale-only`). */
  ingressAttached: boolean;
  /** Every non-skipped service is joined (a brokered-contract provider, #509). */
  providerAttached: boolean;
  /** Services never joined by the provider helper. */
  skipServices?: string[];
}

interface RawService {
  container_name?: unknown;
  [key: string]: unknown;
}

function namesOf(serviceName: string, service: unknown): string[] {
  const names = [serviceName];
  const cn = (service as RawService | null)?.container_name;
  if (typeof cn === 'string' && cn.length > 0 && cn !== serviceName) names.push(cn);
  return names;
}

/** The services of a compose document, or `undefined` when there are none. */
function servicesOf(composeYaml: string): Record<string, unknown> | undefined {
  const doc = parse(composeYaml, { merge: true }) as { services?: unknown } | null;
  const services = doc?.services;
  if (!services || typeof services !== 'object' || Array.isArray(services)) return undefined;
  return Object.keys(services).length > 0 ? (services as Record<string, unknown>) : undefined;
}

/**
 * The names `composeYaml` puts on `hola` once the attach helpers have run, split
 * into attached and internal. Throws on unparseable YAML, like the helpers.
 */
export function holaNetworkNames(composeYaml: string, opts: HolaNetworkNameOptions): HolaNetworkNames {
  const services = servicesOf(composeYaml);
  if (!services) return { attached: [], internal: [] };

  const serviceNames = Object.keys(services);
  // Same fallback as `attachToHolaNetwork`: the declared ingress service if it
  // exists, otherwise the first service.
  const ingress = opts.ingressService && services[opts.ingressService] ? opts.ingressService : serviceNames[0];
  const skip = new Set(opts.skipServices ?? []);

  const attached = new Set<string>();
  const internal = new Set<string>();
  for (const name of serviceNames) {
    const joined =
      (opts.ingressAttached && name === ingress) || (opts.providerAttached && !skip.has(name));
    for (const n of namesOf(name, services[name])) (joined ? attached : internal).add(n);
  }
  // A name can be both (e.g. a `container_name` equal to another service's
  // name); attached wins, because that is the one visible on `hola`.
  for (const n of attached) internal.delete(n);
  return { attached: [...attached], internal: [...internal] };
}

export type AliasCollisionKind =
  /** The new app's attached name is another app's INTERNAL sibling name. */
  | 'shadows-internal'
  /** The new app's INTERNAL sibling name is attached by another app. */
  | 'internal-shadowed'
  /** Both attach the same name (two front doors, usually harmless). */
  | 'both-attached';

export interface AliasCollision {
  name: string;
  kind: AliasCollisionKind;
  /** `refuse` blocks a new install; `warn` is logged only. */
  severity: 'refuse' | 'warn';
  /** The other party: a deployment, or the platform. */
  with: { type: 'deployment'; id: string; name: string } | { type: 'platform' };
}

export interface OtherDeploymentNames {
  id: string;
  name: string;
  names: HolaNetworkNames;
}

/**
 * Collisions between `candidate` and the platform and every `others` entry.
 *
 * A name is a hazard when one app's container on `hola` could be asked for a
 * sibling by a name another app also holds on `hola`. Concretely:
 *  - candidate attached, other internal: the candidate takes over the other
 *    app's sibling name (existing app harmed).
 *  - candidate internal, other attached: the candidate's own sibling name is
 *    answered by the other app (new app harmed, internal credentials leak).
 * Both of those refuse. Both attached is reported as a warning: two front
 * doors with the same service name do not look each other up.
 *
 * Platform names: `PLATFORM_HOLA_ALIASES` are never valid for an app, so any
 * use refuses. The generic `server`/`web` only warn: refusing would block most
 * of the ecosystem for names a package cannot know are special.
 */
export function findHolaAliasCollisions(
  candidate: HolaNetworkNames,
  others: OtherDeploymentNames[],
): AliasCollision[] {
  const out: AliasCollision[] = [];
  const cand = {
    attached: new Set(candidate.attached),
    internal: new Set(candidate.internal),
  };

  const reserved = new Set(PLATFORM_HOLA_ALIASES);
  for (const name of [...cand.attached, ...cand.internal]) {
    if (reserved.has(name)) {
      out.push({
        name,
        kind: cand.attached.has(name) ? 'shadows-internal' : 'internal-shadowed',
        severity: 'refuse',
        with: { type: 'platform' },
      });
    }
  }
  for (const name of PLATFORM_HOLA_GENERIC_ALIASES) {
    // An app's own front door called `web` is harmless: nothing on the platform
    // looks it up. Only an INTERNAL sibling of that name can be answered by it.
    if (cand.internal.has(name)) {
      out.push({ name, kind: 'internal-shadowed', severity: 'warn', with: { type: 'platform' } });
    }
  }

  for (const other of others) {
    const oa = new Set(other.names.attached);
    const oi = new Set(other.names.internal);
    const who = { type: 'deployment' as const, id: other.id, name: other.name };
    // An app with nothing on `hola` (private-ingress only) has no container that
    // could do the lookup, so its internal names are not at risk, and it holds
    // no name that could answer ours.
    if (oa.size === 0) continue;
    for (const name of cand.attached) {
      if (oi.has(name)) out.push({ name, kind: 'shadows-internal', severity: 'refuse', with: who });
      else if (oa.has(name)) out.push({ name, kind: 'both-attached', severity: 'warn', with: who });
    }
    for (const name of cand.internal) {
      if (cand.attached.size > 0 && oa.has(name)) out.push({ name, kind: 'internal-shadowed', severity: 'refuse', with: who });
    }
  }
  return out;
}

/** One sentence per collision, naming the colliding name and the other party. */
export function describeAliasCollision(c: AliasCollision, subject: string): string {
  const other = c.with.type === 'platform' ? 'the Hola platform' : `'${c.with.name}' (deployment ${c.with.id})`;
  switch (c.kind) {
    case 'shadows-internal':
      return `${subject}'s service name '${c.name}' is joined to the shared 'hola' network and is also an internal service name of ${other}, whose lookups of '${c.name}' could then reach ${subject}.`;
    case 'internal-shadowed':
      return `${subject}'s internal service '${c.name}' could be answered by ${other}, which holds the name '${c.name}' on the shared 'hola' network, so ${subject}'s lookups of '${c.name}' could reach it.`;
    case 'both-attached':
      return `${subject} and ${other} both answer to '${c.name}' on the shared 'hola' network.`;
  }
}
