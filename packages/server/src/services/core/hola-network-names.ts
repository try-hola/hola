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
 * a match (observed, not documented). Hola names an app's own networks
 * `app-<deploymentId>[_<net>]` (`isolateProjectNetworks`), which sort before
 * `hola`, so an app's lookups of its own siblings land on its own containers.
 *
 * This module is the SECOND layer, for the day that ordering stops holding and
 * for apps whose networks Hola did not name (a package-named network, an
 * `external` one, a deployment not yet recreated since the rename). It does not
 * change what is attached. It answers, from compose text, which names ARE
 * attached, so the install path can refuse the combinations that would put one
 * app's lookups at another app's container if the ordering failed.
 *
 * Every name is compared lowercased: Docker's DNS is case-insensitive.
 *
 * Pure: no I/O, no Docker. Keep `holaNetworkNames` in step with
 * `compose-network.ts` (the attach helpers); the unit tests run the real
 * helpers and compare.
 */

import { parse } from 'yaml';
import { PLATFORM_HOLA_ALIASES, PLATFORM_HOLA_GENERIC_ALIASES, normalizeDnsName } from '@hola/shared/compose-validate';
import { hasUnrenamedNetwork } from './compose-network';

export interface HolaNetworkNames {
  /** Lowercased names (service names, `container_name`s, `hola` aliases) joined to `hola`. */
  attached: string[];
  /** Lowercased names of services, and their aliases, that stay on the project networks only. */
  internal: string[];
  /** Every service of the app is joined (a brokered-contract provider): each carries a contract token. */
  provider?: boolean;
  /** The deployment-id alias Traefik resolves to the ingress container (`routing.ts`), lowercased. */
  routingAlias?: string;
  /**
   * The app's own lookups can still be answered by another app's container on
   * `hola`: it is on a network Hola did not rename (`external`, package-named,
   * ipam-pinned), or on its pre-rename `hola-<id>_*` network until its next
   * `up`. `false` means every network it uses sorts before `hola`. Absent is
   * read as `true`, the safe side.
   */
  exposed?: boolean;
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
  /**
   * The routing alias the ingress service carries on `hola` (the deployment id).
   * Omit for a candidate whose id is not minted yet.
   */
  routingAlias?: string;
  /** The deployment still has its pre-rename `hola-<id>_*` network (an installed app before its next `up`). */
  onLegacyNetwork?: boolean;
}

const HOLA = 'hola';

/** Docker's DNS is case-insensitive and answers `name.` for `name`. */
const lc = (s: string): string => normalizeDnsName(s);

interface RawService {
  container_name?: unknown;
  hostname?: unknown;
  networks?: unknown;
  [key: string]: unknown;
}

interface ServiceNames {
  /**
   * The service name, `container_name` and `hostname`: visible on every
   * network the container joins (Docker registers a set `hostname` as a DNS
   * name there too).
   */
  own: string[];
  /** Aliases declared under `networks.hola`. */
  holaAliases: string[];
  /** Aliases declared under any other network. */
  otherAliases: string[];
  /** The service lists `hola` itself (a package cannot after the validator, but older ones may). */
  declaresHola: boolean;
}

function serviceNames(serviceName: string, service: unknown): ServiceNames {
  const svc = (service ?? {}) as RawService;
  const own = [lc(serviceName)];
  if (typeof svc.container_name === 'string' && svc.container_name.length > 0) own.push(lc(svc.container_name));
  if ((typeof svc.hostname === 'string' && svc.hostname.length > 0) || typeof svc.hostname === 'number') own.push(lc(String(svc.hostname)));
  const out: ServiceNames = { own, holaAliases: [], otherAliases: [], declaresHola: false };
  const nets = svc.networks;
  if (Array.isArray(nets)) {
    out.declaresHola = nets.includes(HOLA);
  } else if (nets && typeof nets === 'object') {
    for (const [net, cfg] of Object.entries(nets as Record<string, unknown>)) {
      if (net === HOLA) out.declaresHola = true;
      const aliases = (cfg as { aliases?: unknown } | null)?.aliases;
      if (!Array.isArray(aliases)) continue;
      for (const a of aliases) if (typeof a === 'string' && a.length > 0) (net === HOLA ? out.holaAliases : out.otherAliases).push(lc(a));
    }
  }
  return out;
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
 *
 * Counts every way a name reaches `hola`: the service name, `container_name`,
 * `hostname`, aliases declared under `networks.hola`, and an explicit `hola` membership
 * (which attaches a service the helpers would have left alone). Aliases on any
 * other network are names a sibling can be looked up by, so they are internal.
 */
export function holaNetworkNames(composeYaml: string, opts: HolaNetworkNameOptions): HolaNetworkNames {
  const services = servicesOf(composeYaml);
  if (!services) return { attached: [], internal: [], provider: opts.providerAttached, exposed: Boolean(opts.onLegacyNetwork) };

  const serviceKeys = Object.keys(services);
  // Same fallback as `attachToHolaNetwork`: the declared ingress service if it
  // exists, otherwise the first service.
  const ingress = opts.ingressService && services[opts.ingressService] ? opts.ingressService : serviceKeys[0];
  const skip = new Set(opts.skipServices ?? []);

  const attached = new Set<string>();
  const internal = new Set<string>();
  for (const key of serviceKeys) {
    const n = serviceNames(key, services[key]);
    const joined =
      (opts.ingressAttached && key === ingress) || (opts.providerAttached && !skip.has(key)) || n.declaresHola;
    for (const name of n.own) (joined ? attached : internal).add(name);
    for (const name of n.holaAliases) attached.add(name);
    for (const name of n.otherAliases) internal.add(name);
  }
  // A name can be both (e.g. a `container_name` equal to another service's
  // name); attached wins, because that is the one visible on `hola`.
  for (const n of attached) internal.delete(n);
  return {
    attached: [...attached],
    internal: [...internal],
    provider: opts.providerAttached,
    routingAlias: opts.ingressAttached && opts.routingAlias ? lc(opts.routingAlias) : undefined,
    exposed: Boolean(opts.onLegacyNetwork) || hasUnrenamedNetwork(composeYaml),
  };
}

export type AliasCollisionKind =
  /** The new app's attached name is another app's INTERNAL sibling name. */
  | 'shadows-internal'
  /** The new app's INTERNAL sibling name is attached by another app. */
  | 'internal-shadowed'
  /**
   * Both attach the same name. Two plain front doors never look each other up
   * (warning); when either app is a contract provider, EVERY service of it is on
   * `hola` and carries a contract token, so one of its siblings can be answered
   * by the other app's front door (refused).
   */
  | 'both-attached'
  /** The new app uses the other deployment's id, the alias Traefik resolves to its ingress container. */
  | 'deployment-id';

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
 * Those refuse only while the app that would be harmed is `exposed` (see
 * `HolaNetworkNames.exposed`): once its networks are renamed to sort before
 * `hola` its own siblings win, and the same findings are warnings. Both
 * attached refuses when an exposed app is a contract provider (all its
 * services are on `hola`, each holding a contract token) and is otherwise a
 * warning: two plain front doors do not look each other up.
 * A name equal to another deployment's id refuses: that is the alias Traefik
 * resolves to the other app's ingress container.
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
    attached: new Set(candidate.attached.map(lc)),
    internal: new Set(candidate.internal.map(lc)),
  };

  const reserved = new Set(PLATFORM_HOLA_ALIASES.map(lc));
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
  for (const name of PLATFORM_HOLA_GENERIC_ALIASES.map(lc)) {
    // An app's own front door called `web` is harmless: nothing on the platform
    // looks it up. Only an INTERNAL sibling of that name can be answered by it.
    if (cand.internal.has(name)) {
      out.push({ name, kind: 'internal-shadowed', severity: 'warn', with: { type: 'platform' } });
    }
  }

  for (const other of others) {
    const oa = new Set(other.names.attached.map(lc));
    const oi = new Set(other.names.internal.map(lc));
    const who = { type: 'deployment' as const, id: other.id, name: other.name };
    // An app with nothing on `hola` (private-ingress only) has no container that
    // could do the lookup, so its internal names are not at risk, and it holds
    // no name that could answer ours.
    if (oa.size === 0) continue;
    // A collision only does harm to an app whose own lookups can lose to the
    // other app's container, i.e. one that is still `exposed` (see above).
    const candExposed = candidate.exposed !== false;
    const otherExposed = other.names.exposed !== false;
    const bothAttachedHarms =
      Boolean(candidate.provider && candExposed) || Boolean(other.names.provider && otherExposed);
    const routing = other.names.routingAlias ? lc(other.names.routingAlias) : undefined;
    for (const name of cand.attached) {
      if (routing === name) out.push({ name, kind: 'deployment-id', severity: 'refuse', with: who });
      else if (oi.has(name)) out.push({ name, kind: 'shadows-internal', severity: otherExposed ? 'refuse' : 'warn', with: who });
      else if (oa.has(name)) out.push({ name, kind: 'both-attached', severity: bothAttachedHarms ? 'refuse' : 'warn', with: who });
    }
    for (const name of cand.internal) {
      if (cand.attached.size === 0) continue;
      if (routing === name) out.push({ name, kind: 'deployment-id', severity: 'refuse', with: who });
      else if (oa.has(name)) out.push({ name, kind: 'internal-shadowed', severity: candExposed ? 'refuse' : 'warn', with: who });
    }
  }
  return out;
}

/**
 * The collisions that refuse a release on every path that changes which
 * compose runs (install, promote, rollback), in both isolation modes: a
 * platform name, or another deployment's routing name. Under `enforce` the
 * platform containers attached to the app's own network resolve those names
 * there before their own network; the other kinds concern the shared `hola`
 * network only and keep their existing install-only refusal.
 */
export function releaseRefusals(collisions: AliasCollision[]): AliasCollision[] {
  return collisions.filter((c) => c.severity === 'refuse' && (c.with.type === 'platform' || c.kind === 'deployment-id'));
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
      return `${subject} and ${other} both answer to '${c.name}' on the shared 'hola' network` +
        (c.severity === 'refuse' ? `, and at least one is a contract provider on a network that does not sort ahead of 'hola', so a sibling lookup of '${c.name}' could reach the other app.` : '.');
    case 'deployment-id':
      return `${subject} uses the name '${c.name}', which is the routing alias Traefik resolves to the ingress container of ${other}.`;
  }
}
