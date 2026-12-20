/**
 * Moving a running app from its pre-rename `hola-<id>_<net>` networks to the
 * renamed ones (`isolateProjectNetworks`, #622): what still needs moving, and
 * when the old network may go.
 *
 * Compose recreates RUNNING containers when a network is renamed but restarts
 * exited one-shots in place on the old network, so the one `up` that moves a
 * project must recreate everything. That is needed exactly while a container
 * of a service of the CURRENT compose is still attached to an old network. A
 * container that is not (an orphan of a service the release no longer has, which
 * Hola never removes because it passes no `--remove-orphans`; or a foreign
 * container) can hold the old network forever without making any later `up`
 * need a recreate, so it is reported, never acted on.
 *
 * Fail-safe: when Docker cannot be asked, the state is UNKNOWN. An unknown state
 * recreates (the safe side: a plain `up` could leave a one-shot on a missing
 * network) and removes nothing.
 *
 * Hola, not Compose, creates the renamed network of a project that still has an
 * old one (`prepareRenamedNetworks`), before the `up` that moves it (#741).
 * Compose v5 treats a renamed network as a rename of the old one: it removes the
 * old network itself during `up`. It removes it under an EXITED container that
 * still references it (which then cannot start), and a RUNNING container it does
 * not manage (an orphan, an inactive profile's, a foreign one) makes that removal
 * fail and with it the whole `up`, leaving the app down. Docker answers the
 * removal with 403, which Compose 5.7 does not treat as the "still in use"
 * conflict it means to tolerate. Compose 2.x only created the renamed network.
 * Once a network of the renamed name exists with the project's Compose labels,
 * every Compose version measured (2.40, 5.7) reuses it and leaves the old one
 * alone, so the move and the removal stay Hola's, in the order above.
 */

import { parse } from 'yaml';
import type { DockerService, NetworkContainer, NetworkCreateSpec } from './docker';
import { legacyProjectNetworkNames } from './compose-network';

export interface LegacyNetworkPlan {
  /** Old networks that exist. */
  networks: string[];
  /** The next `up` must recreate every container: a current service is attached to an old network, or the state is unknown. */
  migrating: boolean;
  /** Docker could not be asked. */
  unknown: boolean;
}

interface ComposeServices {
  /** Every service the compose declares. */
  all: Set<string>;
  /** The ones `up` actually starts: no `profiles:`, or a profile that is selected. */
  active: Set<string>;
}

function composeServices(composeYaml: string, selectedProfiles: readonly string[] = []): ComposeServices {
  const doc = (parse(composeYaml) ?? {}) as { services?: Record<string, { profiles?: unknown } | null> };
  const all = new Set<string>();
  const active = new Set<string>();
  const selected = new Set(selectedProfiles);
  for (const [name, svc] of Object.entries(doc.services && typeof doc.services === 'object' ? doc.services : {})) {
    all.add(name);
    const profiles = Array.isArray(svc?.profiles)
      ? (svc.profiles as unknown[]).filter((p): p is string => typeof p === 'string')
      : [];
    // `up` never starts, and so never moves, a service whose profile is not selected.
    if (profiles.length === 0 || profiles.some((p) => selected.has(p))) active.add(name);
  }
  return { all, active };
}

export async function planLegacyNetworks(
  docker: Pick<DockerService, 'networkExists' | 'containersOnNetwork'>,
  composeYaml: string,
  deploymentId: string,
  projectName: string,
  selectedProfiles?: readonly string[],
): Promise<LegacyNetworkPlan> {
  const services = composeServices(composeYaml, selectedProfiles).active;
  const networks: string[] = [];
  let migrating = false;
  try {
    for (const net of legacyProjectNetworkNames(composeYaml, deploymentId, projectName)) {
      if (!(await docker.networkExists(net))) continue;
      networks.push(net);
      const holders = await docker.containersOnNetwork(net);
      if (holders.some((h) => h.project === projectName && services.has(h.service))) migrating = true;
    }
  } catch {
    return { networks, migrating: true, unknown: true };
  }
  return { networks, migrating, unknown: false };
}

export interface KeptNetwork {
  network: string;
  /** Containers of the project whose service is not in the current compose. */
  orphans: NetworkContainer[];
  /** Containers of the project whose service is declared but in a profile that is not selected: `up` never moves them. */
  inactive: NetworkContainer[];
  /** Containers that are not part of the project at all. */
  foreign: NetworkContainer[];
}

export interface LegacyCleanup {
  removed: string[];
  kept: KeptNetwork[];
  /** Docker could not be asked: nothing was removed. */
  unknown: boolean;
}

/**
 * Remove the old networks nothing references. A network is NEVER removed while
 * any container, in any state, still references it: an exited container holds no
 * endpoint, so Docker would allow it and the container would then fail to start.
 */
export async function cleanupLegacyNetworks(
  docker: Pick<DockerService, 'networkExists' | 'containersOnNetwork' | 'removeNetwork'>,
  composeYaml: string,
  deploymentId: string,
  projectName: string,
  selectedProfiles?: readonly string[],
): Promise<LegacyCleanup> {
  const { all } = composeServices(composeYaml, selectedProfiles);
  const out: LegacyCleanup = { removed: [], kept: [], unknown: false };
  try {
    for (const net of legacyProjectNetworkNames(composeYaml, deploymentId, projectName)) {
      if (!(await docker.networkExists(net))) continue;
      const holders = await docker.containersOnNetwork(net);
      if (holders.length === 0) {
        if ((await docker.removeNetwork(net)).success) out.removed.push(net);
        continue;
      }
      const inProject = (h: NetworkContainer) => h.project === projectName;
      out.kept.push({
        network: net,
        // After a successful move no container of an ACTIVE service is left here, so what remains of the
        // project is leftovers of removed services, or of services whose profile is not selected.
        orphans: holders.filter((h) => inProject(h) && !all.has(h.service)),
        inactive: holders.filter((h) => inProject(h) && all.has(h.service)),
        foreign: holders.filter((h) => !inProject(h)),
      });
    }
  } catch {
    out.unknown = true;
  }
  return out;
}

/** What to tell the operator about an old network that is kept. Names the holders and how to clear them. */
export function describeKeptNetwork(k: KeptNetwork): string {
  const names = (cs: NetworkContainer[]) => cs.map((c) => `${c.name} (${c.state})`).join(', ');
  const parts: string[] = [];
  if (k.orphans.length > 0)
    parts.push(`leftover containers of this app (a service the current release no longer has): ${names(k.orphans)}`);
  if (k.inactive.length > 0)
    parts.push(
      `containers of this app's services whose profile is not enabled (a plain up never touches them): ${names(k.inactive)}`,
    );
  if (k.foreign.length > 0) parts.push(`containers that are not part of this app: ${names(k.foreign)}`);
  const all = [...k.orphans, ...k.inactive, ...k.foreign].map((c) => c.name).join(' ');
  return (
    `The old network ${k.network} was kept because these still use it: ${parts.join('; ')}. ` +
    `It is harmless and nothing was recreated for it. To clear it, stop and remove them, running or not (docker rm -f ${all}; ` +
    `add -v only if their anonymous volumes are not needed), or enable the profile so the next restart moves them. ` +
    `Hola removes the network on the next restart.`
  );
}

/** Compose's own labels: what makes Compose take a network as the one it declares under `key`. */
const COMPOSE_PROJECT_LABEL = 'com.docker.compose.project';
const COMPOSE_NETWORK_LABEL = 'com.docker.compose.network';

export interface RenamedNetworkPrep {
  /** Renamed networks created now. */
  created: string[];
  /** Renamed networks that already existed. */
  existing: string[];
  /** Networks Hola did not create, and why: Compose creates them on `up` as it always did. */
  skipped: Array<{ network: string; reason: string }>;
}

const asStringMap = (v: unknown): Record<string, string> | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error('is not a map');
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean')
      throw new Error(`has a non-scalar value for ${k}`);
    out[k] = String(val);
  }
  return out;
};

/**
 * The `docker network create` settings for one network of a RESOLVED compose
 * (`docker compose config --format json`), or why Hola cannot reproduce it
 * exactly. Only settings with a `docker network create` equivalent are taken;
 * anything else (an ipam `config`, a key this does not know) is a reason not to
 * create the network, never a setting to drop: an `internal` network created
 * without `--internal` would quietly open it.
 */
export function networkCreateSpec(
  def: unknown,
  projectName: string,
  key: string,
): NetworkCreateSpec | { reason: string } {
  if (!def || typeof def !== 'object' || Array.isArray(def)) return { reason: 'its resolved definition is not a map' };
  const d = def as Record<string, unknown>;
  const spec: NetworkCreateSpec = {};
  try {
    for (const [k, v] of Object.entries(d)) {
      if (k.startsWith('x-')) continue;
      switch (k) {
        case 'name':
          break;
        case 'external':
          if (v !== false) return { reason: 'it is external' };
          break;
        case 'driver':
          if (typeof v !== 'string') return { reason: 'its driver is not a string' };
          spec.driver = v;
          break;
        case 'driver_opts':
          spec.options = asStringMap(v);
          break;
        case 'internal':
        case 'attachable':
        case 'enable_ipv6':
        case 'enable_ipv4':
          if (typeof v !== 'boolean') return { reason: `its ${k} is not a boolean` };
          if (k === 'internal') spec.internal = v;
          else if (k === 'attachable') spec.attachable = v;
          else if (k === 'enable_ipv6') spec.ipv6 = v;
          else spec.ipv4 = v;
          break;
        case 'labels':
          spec.labels = asStringMap(v);
          break;
        case 'ipam': {
          if (!v || typeof v !== 'object' || Array.isArray(v)) return { reason: 'its ipam is not a map' };
          for (const [ik, iv] of Object.entries(v as Record<string, unknown>)) {
            if (ik === 'driver' && typeof iv === 'string') spec.ipamDriver = iv;
            else if (ik === 'options') spec.ipamOptions = asStringMap(iv);
            else if (ik === 'config' && Array.isArray(iv) && iv.length === 0) continue;
            else return { reason: `its ipam ${ik} has no docker network create equivalent Hola reproduces` };
          }
          break;
        }
        default:
          return { reason: `its ${k} setting has no docker network create equivalent Hola reproduces` };
      }
    }
  } catch (error) {
    return { reason: `a setting ${error instanceof Error ? error.message : String(error)}` };
  }
  spec.labels = { ...(spec.labels ?? {}), [COMPOSE_PROJECT_LABEL]: projectName, [COMPOSE_NETWORK_LABEL]: key };
  return spec;
}

/**
 * Create the renamed network of every network key whose OLD network
 * (`<project>_<key>`) exists, before the `up` that moves the project (#741, see
 * the module comment). With an unknown state, every renamed network a service
 * of the resolved compose joins: creating one that is already there changes
 * nothing. A network Hola cannot reproduce exactly, or fails to create, is left
 * to Compose (`skipped`), which is what happened before; the move still works
 * wherever nothing else holds the old network.
 *
 * Compose records a config hash on the networks it creates and recreates one
 * whose definition later changes; a network created here has none, so Compose
 * reuses it as it is, as it does a network made by an older Compose.
 */
export async function prepareRenamedNetworks(
  docker: Pick<DockerService, 'createNetwork'>,
  resolvedConfig: unknown,
  composeYaml: string,
  deploymentId: string,
  projectName: string,
  plan: LegacyNetworkPlan,
): Promise<RenamedNetworkPrep> {
  const out: RenamedNetworkPrep = { created: [], existing: [], skipped: [] };
  const cfg = (resolvedConfig && typeof resolvedConfig === 'object' ? resolvedConfig : {}) as {
    networks?: Record<string, unknown>;
    services?: Record<string, { networks?: unknown } | null>;
  };
  const used = new Set<string>();
  for (const svc of Object.values(cfg.services ?? {})) {
    const nets = svc?.networks;
    if (nets && typeof nets === 'object' && !Array.isArray(nets)) for (const k of Object.keys(nets)) used.add(k);
    else if (Array.isArray(nets)) for (const k of nets) if (typeof k === 'string') used.add(k);
  }
  const prefix = `${projectName}_`;
  const present = new Set(plan.networks);
  for (const legacy of legacyProjectNetworkNames(composeYaml, deploymentId, projectName)) {
    if (!plan.unknown && !present.has(legacy)) continue;
    const key = legacy.slice(prefix.length);
    // Compose creates only the networks a service joins; neither does Hola.
    if (!used.has(key)) continue;
    const def = cfg.networks?.[key];
    const name = def && typeof def === 'object' ? (def as { name?: unknown }).name : undefined;
    if (typeof name !== 'string' || name.length === 0 || name === legacy) {
      out.skipped.push({ network: legacy, reason: 'the resolved compose gives it no new name' });
      continue;
    }
    const spec = networkCreateSpec(def, projectName, key);
    if ('reason' in spec) {
      out.skipped.push({ network: name, reason: spec.reason });
      continue;
    }
    const r = await docker.createNetwork(name, spec);
    if (!r.success) out.skipped.push({ network: name, reason: `creating it failed: ${r.output.trim().slice(0, 300)}` });
    else if (r.existed) out.existing.push(name);
    else out.created.push(name);
  }
  return out;
}
