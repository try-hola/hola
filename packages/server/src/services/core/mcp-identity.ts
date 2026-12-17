/**
 * MCP aggregation: deterministic target identity and the endpoint address
 * reader (spec 002, slice 02; D02-7, D02-11).
 *
 * Nothing here holds a secret. A target id is derived from two ids; an address
 * is read from Docker's own record of one container on one network.
 */

import { createHash } from 'node:crypto';

import type { DockerService, NetworkEndpoint } from './docker';

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** RFC 4648 base32 of `bytes`, lower-cased, unpadded. */
function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** One target id already held on this host, with the pair it was derived from. */
export interface TakenMcpTarget {
  targetId: string;
  deploymentId: string;
  endpointId: string;
}

/** Lengths tried in order: 10, then 12 on a host-wide collision with a different pair. */
const TARGET_ID_LENGTHS = [10, 12] as const;

/**
 * The target id of one consented endpoint: the first 10 characters of the
 * lowercase base32 of SHA-256(`deploymentId` + NUL + `endpointId`), extended to
 * 12 when another (deployment, endpoint) pair on this host already holds the
 * 10-character form. Deterministic, so a restore onto a new host re-derives the
 * same id; persisted on the consent, so it never changes once granted.
 *
 * Throws when even the 12-character form collides with a different pair
 * (a 60-bit collision); an install must not guess.
 */
export function mcpTargetId(deploymentId: string, endpointId: string, taken: Iterable<TakenMcpTarget> = []): string {
  const digest = base32(createHash('sha256').update(`${deploymentId}\0${endpointId}`).digest());
  const held = [...taken];
  for (const length of TARGET_ID_LENGTHS) {
    const candidate = digest.slice(0, length);
    const clash = held.some((t) => t.targetId === candidate && (t.deploymentId !== deploymentId || t.endpointId !== endpointId));
    if (!clash) return candidate;
  }
  throw new Error(`no free MCP target id for deployment '${deploymentId}' endpoint '${endpointId}'`);
}

/** Why an endpoint's address cannot be given (`McpEndpointAddress.reason`). */
export type McpAddressFailure = 'not-running' | 'multi-replica' | 'unreadable';

export type McpEndpointAddress = { ok: true; ip: string } | { ok: false; reason: McpAddressFailure };

export interface McpEndpointLocator {
  /** The deployment's default network. */
  network: string;
  /** Compose project name (`hola-<id>`). */
  project: string;
  deploymentId: string;
  /** The declared service. */
  service: string;
}

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/**
 * The address of the one container serving `service`, from a network's
 * endpoint listing. Exactly one RUNNING container must carry the deployment's
 * compose project, the service and `sh.hola.deployment = <id>`: none is
 * `not-running`, more than one is `multi-replica` (FR-054), and one without an
 * IPv4 address on this network is `unreadable`. A container that matches only
 * the service name (another project, another deployment) is ignored, never
 * counted and never addressed.
 */
export function mcpAddressFromMembers(members: readonly NetworkEndpoint[], at: Omit<McpEndpointLocator, 'network'>): McpEndpointAddress {
  const matching = members.filter(
    (m) => m.state === 'running' && m.project === at.project && m.service === at.service && m.deploymentLabel === at.deploymentId,
  );
  if (matching.length === 0) return { ok: false, reason: 'not-running' };
  if (matching.length > 1) return { ok: false, reason: 'multi-replica' };
  const ip = matching[0].ipv4Address;
  if (!IPV4.test(ip)) return { ok: false, reason: 'unreadable' };
  return { ok: true, ip };
}

/**
 * Read one endpoint's address from Docker (D02-7). Fails closed: a daemon that
 * cannot be asked is `unreadable`, never an empty or guessed address. The
 * gateway is configured by this address (slice 03), not by a name, so no alias
 * is injected into any app's compose.
 */
export async function readMcpEndpointAddress(docker: Pick<DockerService, 'networkEndpoints'>, at: McpEndpointLocator): Promise<McpEndpointAddress> {
  let members: NetworkEndpoint[];
  try {
    members = await docker.networkEndpoints(at.network);
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  return mcpAddressFromMembers(members, at);
}
