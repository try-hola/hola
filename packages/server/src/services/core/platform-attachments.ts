/**
 * Platform attachments to per-app networks (spec 012, ADR 0008).
 *
 * Apps no longer share the platform's `hola` network: each app runs on its own
 * `app-<id>` network(s), and a shared Docker bridge has no intra-network policy
 * — membership IS reachability. So the only way a platform service reaches an
 * app (and the only way an app reaches a platform service) is for the platform
 * to attach that service's container to the app's default network.
 *
 * This module decides WHICH attachments a deployment is entitled to
 * (`desiredAttachments`, pure) and makes Docker match (`PlatformAttachmentReconciler`):
 *
 *  - `routing`   — Traefik, for every deployment with a Traefik route. Traefik is
 *                  the only platform member attached to every routed app.
 *  - `contract`  — the contract GATEWAY (`hola-contracts`), for a consented
 *                  brokered-contract provider (it holds a contract token and
 *                  calls `/api/contracts/*`). Never the API server itself
 *                  (hola#660): the gateway is a proxy that forwards ONLY
 *                  `/api/contracts/` to the server over `hola` and answers 404
 *                  for every other path, so a provider cannot even reach a
 *                  non-contract route. On the provider's network it carries the
 *                  host of the API URL the provider is given (`hola-server`) as
 *                  an alias, so that URL reaches the gateway unchanged.
 *  - `directory` — the LDAP outpost, for a `native-ldap` app.
 *  - `mcp`       — the MCP gateway (spec 002), for a deployment that holds a
 *                  consent for at least one endpoint whose service is running.
 *                  No alias: the gateway addresses the endpoint by the container's
 *                  IP on this network (D02-7), so nothing is injected into the app.
 *  - `identity`  — the identity provider, for a `native-oidc` app ONLY when no
 *                  public identity-provider URL is configured (the issuer then
 *                  falls back to the internal address).
 *
 * Nothing else is ever attached, and nothing here reads a manifest line an app
 * could write to grant itself a channel: every input is the operator's consent or
 * the app's provisioned auth mode.
 */

import type { DockerService, NetworkEndpoint } from './docker';
import { mcpAddressFromMembers } from './mcp-identity';
import type { McpAttachmentObservation } from './mcp-aggregation';
import type { NetworkIsolationMode } from '@hola/shared';
import { PLATFORM_HOLA_ALIASES, isPlainDnsName, normalizeDnsName } from '@hola/shared/compose-validate';
import { getLogger } from '../../lib/logger';

export type IsolationMode = NetworkIsolationMode;

/**
 * Resolve `HOLA_APP_NETWORK_ISOLATION`. Unset → `enforce`. An unrecognised value
 * resolves to `enforce` with a warning — fail closed, like an unknown signature
 * policy: a typo must never silently re-open lateral reach.
 */
export function resolveIsolationMode(raw: string | undefined = process.env.HOLA_APP_NETWORK_ISOLATION): { mode: IsolationMode; warning?: string } {
  const v = raw?.trim().toLowerCase();
  if (!v || v === 'enforce') return { mode: 'enforce' };
  if (v === 'legacy') return { mode: 'legacy' };
  return {
    mode: 'enforce',
    warning: `HOLA_APP_NETWORK_ISOLATION='${raw}' is not 'enforce' or 'legacy'; isolation stays enforced.`,
  };
}

/** The platform containers a deployment may be attached to, by their Docker names. */
export interface PlatformContainers {
  traefik: string;
  server: string;
  ldap: string;
  identity: string;
  /** The contract channel gateway (hola#660). */
  contracts: string;
  /** The name the gateway answers to on a provider's network: the API URL's host. */
  contractsAlias: string;
  /** The MCP gateway (spec 002; `HOLA_MCP_GATEWAY_CONTAINER`, default `hola-mcp-gateway`). */
  mcp: string;
}

/**
 * The provider's API URL (`HOLA_API_URL`, minted with the contract token). Its
 * host is the alias the gateway takes on a provider network, and its port must
 * be the one the gateway listens on (3001, `packages/compose/docker-compose.yml`).
 */
export const DEFAULT_INTERNAL_API_URL = 'http://hola-server:3001';

/**
 * The server's own name on `hola` that the gateway forwards to. Distinct from
 * the alias the gateway itself answers to on provider networks — were it the
 * same, the gateway would resolve its own alias first (`app-*` sorts before
 * `hola`) and forward to itself.
 */
export const CONTRACTS_UPSTREAM_ALIAS = 'hola-api';

function contractsAliasFrom(rawUrl: string | undefined): string {
  let host: string;
  try {
    host = new URL(rawUrl?.trim() || DEFAULT_INTERNAL_API_URL).hostname.toLowerCase();
  } catch {
    host = new URL(DEFAULT_INTERNAL_API_URL).hostname;
  }
  // Fail closed to the default rather than build a forwarding loop.
  return host && host !== CONTRACTS_UPSTREAM_ALIAS ? host : new URL(DEFAULT_INTERNAL_API_URL).hostname;
}

/**
 * Production `container_name`s, overridable for the dev overlay. The channel
 * hosts apps are configured with (`hola-server`, `authentik-ldap`,
 * `authentik-server`) ARE these names, so an attachment makes them resolve with
 * no extra alias.
 */
export function platformContainers(env: Record<string, string | undefined> = process.env): PlatformContainers {
  const pick = (key: string, dflt: string) => env[key]?.trim() || dflt;
  return {
    traefik: pick('HOLA_TRAEFIK_CONTAINER', 'traefik'),
    server: pick('HOLA_SERVER_CONTAINER', 'hola-server'),
    ldap: pick('HOLA_AUTHENTIK_LDAP_CONTAINER', 'authentik-ldap'),
    identity: pick('HOLA_AUTHENTIK_SERVER_CONTAINER', 'authentik-server'),
    contracts: pick('HOLA_CONTRACTS_CONTAINER', 'hola-contracts'),
    contractsAlias: contractsAliasFrom(env.HOLA_INTERNAL_API_URL),
    mcp: pick('HOLA_MCP_GATEWAY_CONTAINER', 'hola-mcp-gateway'),
  };
}

export type AttachmentReason = 'routing' | 'contract' | 'directory' | 'identity' | 'mcp';

export interface DesiredAttachment {
  container: string;
  network: string;
  reason: AttachmentReason;
  /** DNS names the container answers to on that network only. */
  aliases?: string[];
  /**
   * The row stands only while at least one of these compose services has a
   * running container on the network (`mcp`, spec 002). Judged by the
   * reconciler from Docker's own record; a row none of whose services runs is
   * dropped, which detaches the container.
   */
  whenServicesRunning?: string[];
}

export interface AttachmentInput {
  /** The app's default network (the one platform services join). */
  network: string;
  /** The deployment has a Traefik route (not `tailscale-only`). */
  traefikRoute: boolean;
  /** The deployment holds a brokered-contract grant (it is minted a contract token). */
  contractChannel: boolean;
  /** The active release's auth mode. */
  authMode?: string;
  /** SSO is on for this host (`HOLA_AUTH_MODE` is not `none`). */
  ssoEnabled: boolean;
  /** `HOLA_AUTHENTIK_PUBLIC_URL` is set (OIDC back-channel goes via the public address). */
  identityPublicUrlSet: boolean;
  /**
   * Services of consented, valid MCP endpoints, derived by the caller only when
   * the provider is on, isolation is `enforce`, the deployment is enabled and
   * the consent still matches the active release. Empty or absent: no row.
   */
  mcpServices?: string[];
}

/** What a deployment is entitled to (pure; see the module comment for the table). */
export function desiredAttachments(input: AttachmentInput, containers: PlatformContainers): DesiredAttachment[] {
  const out: DesiredAttachment[] = [];
  const add = (container: string, reason: AttachmentReason) => out.push({ container, network: input.network, reason });
  if (input.traefikRoute) add(containers.traefik, 'routing');
  if (input.contractChannel) {
    out.push({ container: containers.contracts, network: input.network, reason: 'contract', aliases: [containers.contractsAlias] });
  }
  if (input.ssoEnabled && input.authMode === 'native-ldap') add(containers.ldap, 'directory');
  if (input.ssoEnabled && input.authMode === 'native-oidc' && !input.identityPublicUrlSet) add(containers.identity, 'identity');
  const mcpServices = [...new Set(input.mcpServices ?? [])];
  if (mcpServices.length > 0) {
    out.push({ container: containers.mcp, network: input.network, reason: 'mcp', whenServicesRunning: mcpServices });
  }
  return out;
}

/** One deployment's reconcile input. */
export interface ReconcileTarget {
  deploymentId: string;
  /** Compose project name (`hola-<id>`); containers of any other project on the network are foreign. */
  projectName: string;
  /** The app's default network. */
  network: string;
  attachments: DesiredAttachment[];
  /**
   * Every OTHER deployment's routing name (its id: Traefik's upstream host).
   * An app container answering to one of these on its network would take that
   * deployment's traffic from an attached Traefik. Names of the routing-name
   * shape are refused whether listed or not; this covers ids of any shape.
   */
  foreignRoutingNames?: string[];
}

export interface ReconcileResult {
  connected: DesiredAttachment[];
  disconnected: Array<{ container: string; network: string }>;
  /** Set when attaching was refused (FR-014); every platform container was detached instead. */
  refused?: string;
  /** Per-container failures (Docker refused, container missing). Reported, never thrown. */
  errors: string[];
  /** What the pass saw of the `mcp` channel; present only for a target that asked for one. */
  mcp?: McpAttachmentObservation;
}

/** Networks owned by an app (`app-<id>…`, or Compose's legacy `hola-<id>_…`), never the platform's own. */
export function isAppNetwork(name: string): boolean {
  return name.startsWith('app-') || /^hola-.+_/.test(name);
}

/**
 * The platform's own networks and Docker's built-in ones: never an app's
 * network, whatever an app's compose says. An install that predates spec 012
 * could name its default network `hola` (`name: hola` / `external: true`), and
 * `defaultNetworkName` then answers `hola`; treating that as "the app's
 * network" would detach every platform container from `hola` on the app's
 * `down` (or on a refusal), taking the dashboard, the API and SSO off the
 * network they serve each other on.
 */
export const PLATFORM_NETWORKS: ReadonlySet<string> = new Set(['hola', 'hola-identity', 'bridge', 'host', 'none', 'default']);

export function isPlatformNetwork(name: string): boolean {
  return PLATFORM_NETWORKS.has(name.trim().toLowerCase());
}

export class PlatformAttachmentReconciler {
  private readonly logger = getLogger().child({ service: 'PlatformAttachmentReconciler' });
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly docker: DockerService,
    private readonly containers: PlatformContainers = platformContainers(),
    /** Told what each pass saw of a deployment's `mcp` channel (`undefined`: it asked for none). */
    private readonly observer?: (deploymentId: string, observation: McpAttachmentObservation | undefined) => void,
  ) {}

  private managed(): string[] {
    // The API server stays managed although nothing attaches it any more
    // (hola#660): a provider network it joined before the gateway existed is
    // detached on the next pass, which is the migration.
    const { traefik, server, ldap, identity, contracts, mcp } = this.containers;
    return [...new Set([traefik, server, ldap, identity, contracts, mcp])];
  }

  /**
   * Why attaching platform containers to `network` would be unsafe, or
   * undefined (FR-014). A container from another compose project on an app's
   * network is something that was not supposed to be there. A container of the
   * app itself answering to a name a platform container resolves would answer
   * for it to the attached platform container (Docker resolves the first
   * network in lexical order, and `app-*` sorts before `hola`). Either way,
   * attaching would let an app intercept traffic meant for the platform or for
   * another app.
   *
   * The names judged are the ones Docker itself records for each container on
   * this network (`networkEndpoints`: its name, Compose service, `hostname`,
   * endpoint aliases and `DNSNames`), not the ones its compose file declares,
   * so a name the validator never saw is still caught. Each is compared
   * case-insensitively without a trailing dot, as Docker's resolver compares
   * them, and refused when it is a platform name, another deployment's routing
   * name or has the routing-name shape, contains a dot (Docker answers a
   * container's name qualified by its network name, and answers a dotted alias
   * before any upstream resolver), or holds a character outside ASCII letters,
   * digits, `-` and `_` (Docker folds some non-ASCII letters to ASCII ones when
   * it compares names). Throws when the names cannot be read.
   */
  private async refusalReason(target: ReconcileTarget, members: readonly NetworkEndpoint[]): Promise<string | undefined> {
    const platform = new Set(this.managed());
    // Every name a platform container is reached by. A Compose SERVICE name is
    // a DNS alias on the network too, so an app container whose service is
    // called `authentik-server` would answer for that name as surely as one
    // whose container is.
    const platformNames = new Set([...platform, this.containers.contractsAlias, ...PLATFORM_HOLA_ALIASES].map(normalizeDnsName));
    const foreignRouting = new Set((target.foreignRoutingNames ?? []).map(normalizeDnsName));
    const ownRouting = normalizeDnsName(target.deploymentId);
    for (const c of members) {
      if (platform.has(c.name) && c.project !== target.projectName) continue; // the real platform container
      if (platformNames.has(normalizeDnsName(c.name))) return `container '${c.name}' of this app is named like a platform service`;
      if (c.service && platformNames.has(normalizeDnsName(c.service))) return `service '${c.service}' of this app is named like a platform service`;
      if (c.project && c.project !== target.projectName) return `container '${c.name}' of another project (${c.project}) is on this app's network`;
      if (!c.project) return `container '${c.name}', not created by this app, is on this app's network`;
      const names = [c.name, c.service, c.hostname, ...c.aliases, ...c.dnsNames];
      if (c.domainname) names.push(`${c.hostname}.${c.domainname}`);
      for (const raw of names) {
        if (!raw) continue;
        const name = normalizeDnsName(raw);
        const why = platformNames.has(name)
          ? 'which is named like a platform service'
          : // Only routing names of deployments that exist. The validator refuses
            // every id-shaped name in a new release; refusing the shape here too
            // would silently take down an older release whose ordinary name
            // happens to end in eight hex digits (a date, say), for no gain: a
            // future deployment's id is random and joins this set when created.
            name !== ownRouting && foreignRouting.has(name)
            ? "which is reserved for another deployment's routing name"
            : raw.includes('.')
              ? 'which contains a dot and can stand in for a qualified or external name'
              : !isPlainDnsName(raw)
                ? 'which is not a plain ASCII DNS name and can fold to another name'
                : undefined;
        if (why) return `container '${c.name}' of this app answers to '${raw}' on ${target.network}, ${why}`;
      }
    }
    return undefined;
  }

  /**
   * The refusal (FR-014, FR-060) for `members` on this target's network, or undefined. The MCP
   * gateway's target builder calls it with the members it already read, so a target on a refused
   * network is never rendered. Throws when the names cannot be judged.
   */
  async refusalFor(target: ReconcileTarget, members: readonly NetworkEndpoint[]): Promise<string | undefined> {
    if (isPlatformNetwork(target.network)) return `'${target.network}' is a platform network, not this app's own`;
    return this.refusalReason(target, members);
  }

  private gatewayPresent: boolean | undefined;

  /** Log the gateway container appearing or disappearing once per change, not once per pass. */
  private noteGatewayPresence(container: string, present: boolean): void {
    if (this.gatewayPresent === present) return;
    const was = this.gatewayPresent;
    this.gatewayPresent = present;
    if (!present) this.logger.warn(`The MCP gateway container '${container}' does not exist on this host; MCP endpoints are not served until it does`);
    else if (was === false) this.logger.info(`The MCP gateway container '${container}' is back`);
  }

  /** Make Docker match one deployment's desired attachments. Never throws. */
  async reconcileDeployment(target: ReconcileTarget): Promise<ReconcileResult> {
    const result: ReconcileResult = { connected: [], disconnected: [], errors: [] };
    try {
      await this.reconcileInto(target, result);
    } finally {
      this.observer?.(target.deploymentId, result.mcp);
    }
    return result;
  }

  private async reconcileInto(target: ReconcileTarget, result: ReconcileResult): Promise<ReconcileResult> {
    if (isPlatformNetwork(target.network)) {
      // Neither attach nor detach: the platform is meant to be on it.
      result.refused = `'${target.network}' is a platform network, not this app's own; the app's compose must not use it as its default network`;
      return result;
    }
    let refused: string | undefined;
    let members: NetworkEndpoint[] = [];
    let membersRead = false;
    try {
      members = await this.docker.networkEndpoints(target.network);
      membersRead = true;
      refused = await this.refusalReason(target, members);
    } catch (err) {
      // Fail closed: names that could not be read are not names that are
      // absent. Nothing is attached, and an existing attachment is removed.
      const detail = err instanceof Error ? err.message : String(err);
      result.errors.push(`could not read the containers on ${target.network} and the names they answer to: ${detail}`);
      refused = `the names the containers on ${target.network} answer to could not be read, so they could not be checked`;
    }
    // An `mcp` row stands only while one of its services runs (D02-9), judged
    // from the same read the refusal used. Members that could not be read
    // were refused above, so no row survives them (fail closed).
    const services: Record<string, 'ok' | 'not-running' | 'multi-replica' | 'unreadable'> = {};
    const desired = (refused ? [] : target.attachments).filter((a) => {
      if (!a.whenServicesRunning) return true;
      if (!membersRead) return false;
      let any = false;
      for (const service of a.whenServicesRunning) {
        const at = mcpAddressFromMembers(members, { project: target.projectName, deploymentId: target.deploymentId, service });
        services[service] = at.ok ? 'ok' : at.reason;
        any ||= at.ok;
      }
      return any;
    });
    if (refused) result.refused = refused;
    const asksForMcp = target.attachments.some((a) => a.reason === 'mcp');
    if (asksForMcp) {
      result.mcp = { services, ...(refused ? { refused } : {}) };
    }

    for (const container of this.managed()) {
      let current: string[] | null;
      try {
        current = await this.docker.containerNetworks(container);
      } catch (err) {
        result.errors.push(`could not inspect ${container}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      if (asksForMcp && container === this.containers.mcp && result.mcp) {
        result.mcp.gatewayPresent = current !== null;
        if (current !== null) this.noteGatewayPresence(container, true);
      }
      const want = desired.find((a) => a.container === container);
      const attached = current?.includes(target.network) ?? false;
      if (want && !attached) {
        if (current === null) {
          // An absent MCP gateway is a reported state (provider status, participation), not an error
          // on every pass: the row is skipped and the change is logged once (FR-037, D03-13).
          if (want.reason === 'mcp') {
            this.noteGatewayPresence(container, false);
            continue;
          }
          result.errors.push(`platform container '${container}' does not exist; cannot attach it to ${target.network} (${want.reason})`);
          continue;
        }
        const res = await this.docker.connectNetwork(target.network, container, want.aliases);
        if (res.success) result.connected.push(want);
        else result.errors.push(`could not attach ${container} to ${target.network}: ${res.output}`);
      } else if (!want && attached) {
        const res = await this.docker.disconnectNetwork(target.network, container);
        if (res.success) result.disconnected.push({ container, network: target.network });
        else result.errors.push(`could not detach ${container} from ${target.network}: ${res.output}`);
      }
    }
    return result;
  }

  /**
   * Detach every platform container from the given app networks (FR-005).
   * Docker refuses to remove a network with active endpoints, so this runs
   * before every `compose down`. Returns failures; never throws.
   */
  async detachAll(networks: string[]): Promise<string[]> {
    const errors: string[] = [];
    networks = networks.filter((n) => !isPlatformNetwork(n));
    if (networks.length === 0) return errors;
    for (const container of this.managed()) {
      let current: string[] | null;
      try {
        current = await this.docker.containerNetworks(container);
      } catch (err) {
        errors.push(`could not inspect ${container}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      for (const network of networks) {
        if (!current?.includes(network)) continue;
        const res = await this.docker.disconnectNetwork(network, container);
        if (!res.success) errors.push(`could not detach ${container} from ${network}: ${res.output}`);
      }
    }
    return errors;
  }

  /**
   * Detach platform containers from app networks no deployment claims (an uninstalled app's
   * network). Serialized with other whole passes: one already running is awaited, not doubled.
   * The caller computes `claimed` AFTER the per-deployment passes have run, so a claim is never
   * judged from a target read before a grant change.
   */
  async detachUnclaimed(claimed: ReadonlySet<string>): Promise<void> {
    const run = async () => {
      for (const container of this.managed()) {
        let current: string[] | null;
        try {
          current = await this.docker.containerNetworks(container);
        } catch {
          continue;
        }
        for (const network of current ?? []) {
          if (isAppNetwork(network) && !claimed.has(network)) await this.docker.disconnectNetwork(network, container);
        }
      }
    };
    while (this.running) await this.running;
    this.running = run().finally(() => {
      this.running = undefined;
    });
    await this.running;
  }

  /**
   * Reconcile every target, then detach what no target claims. Kept for callers that already hold
   * their targets (the Docker integration suites); the deployment service runs each deployment's own
   * chained pass and then `detachUnclaimed` instead, so a target is computed when its pass starts.
   */
  async reconcileAll(targets: ReconcileTarget[]): Promise<Map<string, ReconcileResult>> {
    const results = new Map<string, ReconcileResult>();
    while (this.running) await this.running;
    this.running = (async () => {
      for (const t of targets) results.set(t.deploymentId, await this.reconcileDeployment(t));
    })().finally(() => {
      this.running = undefined;
    });
    await this.running;
    await this.detachUnclaimed(new Set(targets.map((t) => t.network)));
    for (const [deploymentId, r] of results) {
      if (r.refused) this.logger.warn('Refused to attach platform services to an app network', { deploymentId, reason: r.refused });
      if (r.errors.length) this.logger.warn('Platform attachment problems', { deploymentId, errors: r.errors });
    }
    return results;
  }

  /** Run `pass` every `intervalMs` (heals a recreated Traefik, SC-004); a pass still running is not doubled. */
  start(intervalMs: number, pass: () => Promise<void>): void {
    if (this.timer || intervalMs <= 0) return;
    let inFlight = false;
    this.timer = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      pass()
        .catch((err) => this.logger.warn('Periodic platform attachment reconcile failed', { error: err instanceof Error ? err.message : String(err) }))
        .finally(() => {
          inFlight = false;
        });
    }, intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

/** Default periodic interval (60 s), overridable by `HOLA_PLATFORM_ATTACH_INTERVAL_MS` (0 disables). */
export function attachIntervalMs(raw: string | undefined = process.env.HOLA_PLATFORM_ATTACH_INTERVAL_MS): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : 60_000;
}
