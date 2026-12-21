/**
 * The address of one platform container on the `hola` network (spec 002
 * foundation; FR-059). The gateway reaches the auth adapter, and the adapter
 * reaches Authentik, by the IPv4 Docker records for that container's OWN
 * endpoint on `hola` — never by a name an app on a shared network could also
 * register. Anything but exactly one running, correctly-labelled endpoint with
 * an IPv4 address fails closed.
 */

import type { DockerService } from '../docker';
import { MCP_GATEWAY_PORT, MCP_PLATFORM_NETWORK, MCP_PLATFORM_PROJECT } from './types';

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

export async function readPlatformAddress(
  docker: Pick<DockerService, 'networkEndpoints'>,
  target: McpPlatformTarget,
): Promise<McpPlatformAddress> {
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
  if (endpoint.project !== target.project || endpoint.service !== target.service)
    return { ok: false, reason: 'identity' };
  if (endpoint.state !== 'running') return { ok: false, reason: 'not-running' };
  if (!IPV4.test(endpoint.ipv4Address) || endpoint.ipv4Address.split('.').some((o) => Number(o) > 255))
    return { ok: false, reason: 'no-address' };
  return { ok: true, ip: endpoint.ipv4Address };
}

/** The gateway's Compose service in the platform stack (`packages/compose/docker-compose.yml`). */
export const MCP_GATEWAY_SERVICE = 'mcp-gateway';

export type McpGatewayUrl = { ok: true; url: string } | { ok: false; reason: McpPlatformAddressFailure };

/**
 * The URL that reaches the gateway over `hola`: its own endpoint's IPv4 there (#779).
 *
 * Every client of the gateway's data plane uses this, never the container name. The gateway
 * admits connections only from the `hola` subnets (the front rule, FR-045), and under enforced
 * isolation it is also attached to every consenting app's network, where Traefik is attached
 * too. Docker answers a name from the first network, in lexical order of network name, on which
 * both containers sit, and `app-*` sorts before `hola`, so a name-addressed connection from
 * Traefik leaves from Traefik's address on an app network and the front rule closes it. Addressed
 * by its `hola` IP, the connection always comes from Traefik's `hola` address, and nothing on an
 * app network is admitted.
 */
export async function readGatewayUrl(
  docker: Pick<DockerService, 'networkEndpoints'>,
  container: string,
  /** The platform network; only a test names another. */
  network: string = MCP_PLATFORM_NETWORK,
): Promise<McpGatewayUrl> {
  const address = await readPlatformAddress(docker, {
    network,
    container,
    project: MCP_PLATFORM_PROJECT,
    service: MCP_GATEWAY_SERVICE,
  });
  return address.ok ? { ok: true, url: `http://${address.ip}:${MCP_GATEWAY_PORT}` } : address;
}
