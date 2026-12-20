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
 */

import { parse } from 'yaml';
import type { DockerService, NetworkContainer } from './docker';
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
