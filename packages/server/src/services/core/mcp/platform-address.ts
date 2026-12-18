/**
 * The address of one platform container on the `hola` network (spec 002
 * foundation; FR-059). The gateway reaches the auth adapter, and the adapter
 * reaches Authentik, by the IPv4 Docker records for that container's OWN
 * endpoint on `hola` — never by a name an app on a shared network could also
 * register. Anything but exactly one running, correctly-labelled endpoint with
 * an IPv4 address fails closed.
 */

import type { DockerService } from '../docker';

export interface McpPlatformTarget {
  network: string;
  /** The Docker container name. */
  container: string;
  /** The Compose project label the container must carry. */
  project: string;
  /** The Compose service label the container must carry. */
  service: string;
}

export type McpPlatformAddressFailure =
  /** No endpoint on the network has that container name. */
  | 'not-found'
  /** More than one does. */
  | 'ambiguous'
  /** One does, but not carrying the expected Compose project and service. */
  | 'identity'
  | 'not-running'
  /** Running, but Docker records no IPv4 address for it there. */
  | 'no-address'
  /** Docker could not be asked. */
  | 'unreadable';

export type McpPlatformAddress = { ok: true; ip: string } | { ok: false; reason: McpPlatformAddressFailure };

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export async function readPlatformAddress(docker: Pick<DockerService, 'networkEndpoints'>, target: McpPlatformTarget): Promise<McpPlatformAddress> {
  let endpoints;
  try {
    endpoints = await docker.networkEndpoints(target.network);
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  const named = endpoints.filter((e) => e.name === target.container);
  if (named.length === 0) return { ok: false, reason: 'not-found' };
  if (named.length > 1) return { ok: false, reason: 'ambiguous' };
  const endpoint = named[0]!;
  if (endpoint.project !== target.project || endpoint.service !== target.service) return { ok: false, reason: 'identity' };
  if (endpoint.state !== 'running') return { ok: false, reason: 'not-running' };
  if (!IPV4.test(endpoint.ipv4Address) || endpoint.ipv4Address.split('.').some((o) => Number(o) > 255)) return { ok: false, reason: 'no-address' };
  return { ok: true, ip: endpoint.ipv4Address };
}
