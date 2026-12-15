/**
 * Attach a deployed app's Compose project to the shared Traefik network so the
 * proxy can route to it (the routing last-mile for #15/#16).
 *
 * The Hola server emits Traefik config that targets `http://<serviceName>:<port>`
 * (issue #16). For Traefik to resolve that, the app's ingress service must join
 * the external `hola` network with a network alias equal to `<serviceName>`.
 * This rewrites the user's Compose accordingly, preserving inter-service
 * connectivity (the default network) when the service did not declare networks.
 */

import { parse, stringify } from 'yaml';
import { RESERVED_NETWORK_NAMES } from '@hola/shared/compose-validate';

export interface AttachOptions {
  /** Network alias Traefik resolves (the routing service name). */
  alias: string;
  /** Preferred ingress service name (falls back to the first service). */
  ingressService?: string;
  /** External network name Traefik shares (default `hola`). */
  networkName?: string;
}

export interface ComposeService {
  networks?: string[] | Record<string, unknown>;
  [key: string]: unknown;
}

export interface ComposeDoc {
  services?: Record<string, ComposeService>;
  networks?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Normalize a service's `environment` (Compose allows a `KEY=value` array or a
 * map) to a flat map. Shared by env injection and platform-defaults.
 *
 * A value of `null` means "pass this key through from the host environment" —
 * the list form's bare `- FOO`, which Compose spells `FOO:` in map form. It must
 * survive a round-trip as null: writing it back as `FOO: ''` would change the
 * container's `FOO` from inherited to explicitly empty (#439).
 */
export function toEnvMap(existing: unknown): Record<string, string | null> {
  const envMap: Record<string, string | null> = {};
  if (Array.isArray(existing)) {
    for (const entry of existing) {
      if (typeof entry !== 'string') continue;
      const eq = entry.indexOf('=');
      if (eq === -1) envMap[entry] = null;
      else envMap[entry.slice(0, eq)] = entry.slice(eq + 1);
    }
  } else if (existing && typeof existing === 'object') {
    for (const [k, v] of Object.entries(existing as Record<string, unknown>)) {
      envMap[k] = v == null ? null : String(v);
    }
  }
  return envMap;
}

function toNetworkMap(networks: ComposeService['networks']): Record<string, unknown> {
  if (!networks) return {};
  if (Array.isArray(networks)) {
    const map: Record<string, unknown> = {};
    for (const name of networks) map[name] = {};
    return map;
  }
  return { ...networks };
}

/**
 * Return the Compose YAML with the ingress service attached to the external
 * routing network under `alias`. Throws if the YAML is not a parseable Compose
 * document; callers may fall back to the original content.
 */
export function attachToHolaNetwork(composeYaml: string, opts: AttachOptions): string {
  const network = opts.networkName ?? 'hola';
  const doc = (parse(composeYaml) ?? {}) as ComposeDoc;

  const services = doc.services;
  if (!services || typeof services !== 'object' || Object.keys(services).length === 0) {
    return composeYaml; // no services to expose
  }

  const names = Object.keys(services);
  const ingress = opts.ingressService && services[opts.ingressService] ? opts.ingressService : names[0];

  // Declare the external network shared with Traefik.
  doc.networks = doc.networks ?? {};
  if (!doc.networks[network]) {
    doc.networks[network] = { external: true };
  }

  // Attach the ingress service to the network with the routing alias.
  const service = services[ingress];
  const hadNetworks = service.networks !== undefined;
  const serviceNetworks = toNetworkMap(service.networks);
  serviceNetworks[network] = { aliases: [opts.alias] };
  // Preserve implicit default connectivity for services that declared no networks.
  if (!hadNetworks) {
    serviceNetworks.default = {};
  }
  service.networks = serviceNetworks;

  return stringify(doc);
}

/**
 * Prefix of the Docker network names Hola gives an app's OWN networks (#622).
 *
 * Why a prefix at all: Compose adds a container's service name (and
 * `container_name`) as a DNS alias on every network it joins and cannot omit it
 * per network, so an ingress container on both its project network and the
 * shared `hola` network is also known there by its service name, and so is any
 * other app's container of the same name. When such a container looks up a
 * sibling by name, Docker's embedded DNS answers from the FIRST network, in
 * LEXICAL ORDER OF NETWORK NAME, that has the name (measured with Docker 29 /
 * Compose 2.40; this is NOT documented behaviour, only observed, and
 * `hola-network-aliases.it.ts` pins it). Compose's default project network is
 * `hola-<deploymentId>_default`, which sorts AFTER `hola` ('hola' is a prefix of
 * it), so on a shared host the other app's container used to win.
 *
 * `app-` sorts before `hola` whatever follows it ('a' < 'h' decides on the first
 * character), so an app's own names always resolve to its own containers
 * first. Nothing else Hola creates for an app sorts before `app-`: the
 * private-ingress networks are `hola-<id>_hola-ts-*` and hold only the app's own
 * backend and the companion.
 */
export const PROJECT_NETWORK_PREFIX = 'app-';

/** The Docker name of an app's own network `key` (`default` is the implicit one). */
export function projectNetworkName(deploymentId: string, key: string): string {
  return key === 'default' ? `${PROJECT_NETWORK_PREFIX}${deploymentId}` : `${PROJECT_NETWORK_PREFIX}${deploymentId}_${key}`;
}

/**
 * Why Hola leaves a declared network under the name Compose would give it, or
 * `undefined` when it renames it. `default` is renamed unless declared otherwise.
 *
 *  - `external`: not created here (this includes `hola`), so not Hola's to name.
 *  - `name:`: the package named it itself.
 *  - `ipam` with a `subnet`: the renamed network is created BEFORE the old one
 *    is removed, so both would claim the same fixed subnet and `up` fails with
 *    "Pool overlaps", for every later action too. Such a network keeps its name.
 *  - the private-ingress networks (platform-owned, never shared).
 *
 * Every network left alone is outside the sort-before-`hola` guarantee, which is
 * why the install-time check still treats an app that has one as exposed.
 */
export function networkNotRenamedReason(key: string, def: unknown): string | undefined {
  if (key === 'hola') return 'external routing network';
  if (RESERVED_NETWORK_NAMES.has(key)) return 'platform-owned network';
  if (def === null || def === undefined) return undefined;
  if (typeof def !== 'object' || Array.isArray(def)) return 'not a mapping';
  const d = def as Record<string, unknown>;
  if (d.external !== undefined && d.external !== false) return 'external network';
  if (d.name !== undefined) return 'named by the package';
  const config = (d.ipam as { config?: unknown } | undefined)?.config;
  if (Array.isArray(config) && config.some((c) => c && typeof c === 'object' && 'subnet' in (c as object))) {
    return 'fixed ipam subnet (the old network would still hold it during the rename)';
  }
  return undefined;
}

/**
 * Give every network Hola creates for this app a name that sorts before the
 * shared `hola` network (see `PROJECT_NETWORK_PREFIX`): the implicit `default`
 * network (always declared, so a service that names no network is covered) and
 * each declared network that Compose would create. A network for which
 * `networkNotRenamedReason` gives a reason is left alone, and reported to
 * `onSkipped`.
 */
export function isolateProjectNetworks(
  composeYaml: string,
  deploymentId: string,
  onSkipped?: (network: string, reason: string) => void,
): string {
  const doc = (parse(composeYaml) ?? {}) as ComposeDoc;
  const services = doc.services;
  if (!services || typeof services !== 'object' || Object.keys(services).length === 0) return composeYaml;

  const networks = (doc.networks && typeof doc.networks === 'object' ? doc.networks : {}) as Record<string, unknown>;
  if (!('default' in networks)) networks.default = {};
  for (const key of Object.keys(networks)) {
    const reason = networkNotRenamedReason(key, networks[key]);
    if (reason) {
      if (key !== 'hola' && !RESERVED_NETWORK_NAMES.has(key)) onSkipped?.(key, reason);
      continue;
    }
    networks[key] = { ...((networks[key] as object | null) ?? {}), name: projectNetworkName(deploymentId, key) };
  }
  doc.networks = networks;
  return stringify(doc);
}

/**
 * The services a package's OWN compose puts on the shared `hola` network (spec
 * 012): those that join a network declared under the key `hola` or named `hola`
 * (`name: hola`, external or not). A service that names no network joins
 * `default`. A package cannot do this after the validator (FR-007), but one
 * finalized before it can, and no render moves such a service off `hola` — so a
 * restart to apply `enforce` cannot either. Empty for a document that does not
 * parse or has no services.
 */
export function servicesOnHolaByOwnDeclaration(composeYaml: string): Set<string> {
  let doc: ComposeDoc;
  try {
    doc = (parse(composeYaml, { merge: true }) ?? {}) as ComposeDoc;
  } catch {
    return new Set();
  }
  const networks = doc.networks && typeof doc.networks === 'object' ? doc.networks : {};
  const holaKeys = new Set(
    Object.entries(networks)
      .filter(([key, def]) => key === 'hola' || (def !== null && typeof def === 'object' && (def as { name?: unknown }).name === 'hola'))
      .map(([key]) => key),
  );
  const out = new Set<string>();
  if (holaKeys.size === 0 || !doc.services || typeof doc.services !== 'object') return out;
  for (const [name, svc] of Object.entries(doc.services)) {
    const nets = (svc as { networks?: unknown } | null)?.networks;
    const joined = Array.isArray(nets)
      ? nets.filter((n): n is string => typeof n === 'string')
      : nets && typeof nets === 'object'
        ? Object.keys(nets)
        : ['default'];
    if (joined.some((n) => holaKeys.has(n))) out.add(name);
  }
  return out;
}

/**
 * Whether the compose declares a network Hola will NOT rename, i.e. one the
 * sort-before-`hola` guarantee does not cover (`networkNotRenamedReason`).
 */
export function hasUnrenamedNetwork(composeYaml: string): boolean {
  const doc = (parse(composeYaml) ?? {}) as ComposeDoc;
  return Object.entries(doc.networks ?? {}).some(([key, def]) => key !== 'hola' && !RESERVED_NETWORK_NAMES.has(key) && networkNotRenamedReason(key, def) !== undefined);
}

/**
 * The Docker names the networks `isolateProjectNetworks` renames (or renamed)
 * used to have (`<project>_<key>`), from the compose BEFORE or AFTER it ran:
 * `default` and every declared network it renames. They are orphaned once an app
 * that predates the rename is brought up again: Compose creates the new network
 * and never removes the old one, so the caller removes them (when empty).
 */
export function legacyProjectNetworkNames(composeYaml: string, deploymentId: string, projectName: string): string[] {
  const doc = (parse(composeYaml) ?? {}) as ComposeDoc;
  const keys = new Set<string>(['default']);
  for (const [key, def] of Object.entries(doc.networks ?? {})) {
    const name = def && typeof def === 'object' ? (def as Record<string, unknown>).name : undefined;
    if (networkNotRenamedReason(key, def) === undefined || name === projectNetworkName(deploymentId, key)) keys.add(key);
  }
  // `default` declared with a reason to keep its name stays out.
  const dflt = (doc.networks ?? {}).default;
  if (dflt !== undefined) {
    const name = dflt && typeof dflt === 'object' ? (dflt as Record<string, unknown>).name : undefined;
    if (networkNotRenamedReason('default', dflt) !== undefined && name !== projectNetworkName(deploymentId, 'default')) keys.delete('default');
  }
  return [...keys].map((key) => `${projectName}_${key}`);
}

/**
 * Attach a contract provider's NON-ingress services to the external routing
 * network so they can reach the server's API (#509, second half).
 *
 * A credential with no route to the API is as useless as no credential. The
 * ingress service is joined by `attachToHolaNetwork` because Traefik has to
 * reach it; a provider whose contract work runs in its own long-running process
 * — which `restore@1` forces — was left on the project network only, where
 * `hola-server` does not resolve. So the set of services trusted with a contract
 * token and the set able to use it must be the same set.
 *
 * **No routing alias is applied here.** The alias belongs to the ingress service
 * alone: adding it to a second container would make Traefik round-robin the
 * app's public traffic across containers that do not serve it.
 *
 * Skips `hola-docker-proxy` for the same reason the credential injection does —
 * it is platform-injected, deliberately isolated from this network (see
 * `compose-mounts.ts`), and giving it ambient reach would undo that.
 * Idempotent: a service already on the network keeps the membership (and alias)
 * it has.
 */
export function attachContractServicesToHolaNetwork(
  composeYaml: string,
  opts: { networkName?: string; skipServices?: string[] } = {},
): string {
  const network = opts.networkName ?? 'hola';
  const skip = new Set(opts.skipServices ?? []);
  const doc = (parse(composeYaml) ?? {}) as ComposeDoc;
  const services = doc.services;
  if (!services || typeof services !== 'object' || Object.keys(services).length === 0) {
    return composeYaml;
  }

  doc.networks = doc.networks ?? {};
  if (!doc.networks[network]) doc.networks[network] = { external: true };

  for (const name of Object.keys(services)) {
    if (skip.has(name)) continue;
    const service = services[name];
    if (!service || typeof service !== 'object') continue;
    const hadNetworks = service.networks !== undefined;
    const nets = toNetworkMap(service.networks);
    if (nets[network] === undefined) nets[network] = {};
    if (!hadNetworks) nets.default = {};
    service.networks = nets;
  }

  return stringify(doc);
}

/**
 * Return the Compose YAML with the given environment merged into the ingress
 * service's `environment` block (as a map). Used to inject provisioned auth
 * settings (OIDC client id/secret/issuer/redirect) so the app picks them up on
 * first boot. Injected values take precedence over the app's declared defaults.
 *
 * Throws if the YAML is not a parseable Compose document, or if no env was
 * actually injected when some was requested — callers must NOT swallow this, so
 * a failure fails the deploy rather than silently shipping an app without auth.
 */
export function injectEnvironment(
  composeYaml: string,
  env: Record<string, string>,
  opts: { ingressService?: string }
): string {
  const keys = Object.keys(env);
  if (keys.length === 0) return composeYaml;

  const doc = (parse(composeYaml) ?? {}) as ComposeDoc;
  const services = doc.services;
  if (!services || typeof services !== 'object' || Object.keys(services).length === 0) {
    throw new Error('cannot inject environment: compose document has no services');
  }

  const names = Object.keys(services);
  const ingress = opts.ingressService && services[opts.ingressService] ? opts.ingressService : names[0];
  const service = services[ingress];

  // Normalize an existing `environment` (which may be a `KEY=value` array) to a map.
  const envMap = toEnvMap(service.environment);
  for (const k of keys) envMap[k] = env[k];
  service.environment = envMap;

  return stringify(doc);
}

/**
 * Network isolation (spec 012, ADR 0008): the ingress service's routing alias
 * goes on the app's OWN default network, and the shared `hola` network is never
 * declared. Traefik is attached to that default network by the platform
 * (`platform-attachments.ts`), so it resolves `http://<alias>:<port>` exactly as
 * it did on `hola` — while no other app is on the network to resolve it too.
 *
 * A service that declared networks and not `default` is also put on `default`:
 * that is the one network the platform attaches Traefik to, so an ingress
 * service off it would be unreachable behind a 502.
 */
export function attachRoutingAlias(composeYaml: string, opts: { alias: string; ingressService?: string }): string {
  const doc = (parse(composeYaml) ?? {}) as ComposeDoc;
  const services = doc.services;
  if (!services || typeof services !== 'object' || Object.keys(services).length === 0) return composeYaml;
  const names = Object.keys(services);
  const ingress = opts.ingressService && services[opts.ingressService] ? opts.ingressService : names[0];
  const service = services[ingress];
  const nets = toNetworkMap(service.networks);
  const existing = nets.default;
  const def = existing && typeof existing === 'object' && !Array.isArray(existing) ? { ...(existing as Record<string, unknown>) } : {};
  const aliases = Array.isArray(def.aliases) ? (def.aliases as unknown[]).filter((a): a is string => typeof a === 'string') : [];
  if (!aliases.includes(opts.alias)) aliases.push(opts.alias);
  def.aliases = aliases;
  nets.default = def;
  service.networks = nets;
  return stringify(doc);
}

/**
 * Put every service (except `skipServices`) on the app's `default` network
 * (spec 012). The contract channel attaches the platform API to that one
 * network, so every service holding a contract token must be on it — the #509
 * invariant ("the services trusted with a token and the services able to use
 * it are the same set") without joining `hola`. A service that declared no
 * networks is already on `default` and is left untouched.
 */
export function ensureServicesOnDefault(composeYaml: string, opts: { skipServices?: string[] } = {}): string {
  const skip = new Set(opts.skipServices ?? []);
  const doc = (parse(composeYaml) ?? {}) as ComposeDoc;
  const services = doc.services;
  if (!services || typeof services !== 'object' || Object.keys(services).length === 0) return composeYaml;
  for (const name of Object.keys(services)) {
    if (skip.has(name)) continue;
    const service = services[name];
    if (!service || typeof service !== 'object' || service.networks === undefined) continue;
    const nets = toNetworkMap(service.networks);
    if (nets.default === undefined) nets.default = {};
    service.networks = nets;
  }
  return stringify(doc);
}

/**
 * The Docker name of the app's default network in a materialized compose: the
 * name `isolateProjectNetworks` gave it, or Compose's own `<project>_default`
 * when it was left alone (a fixed ipam subnet). This is the network platform
 * services are attached to.
 */
export function defaultNetworkName(composeYaml: string, projectName: string): string {
  const doc = (parse(composeYaml) ?? {}) as ComposeDoc;
  const def = (doc.networks ?? {}).default;
  const name = def && typeof def === 'object' ? (def as Record<string, unknown>).name : undefined;
  return typeof name === 'string' && name.length > 0 ? name : `${projectName}_default`;
}
