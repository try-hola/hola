/**
 * Docker service for container management operations
 *
 * Provides Docker availability checks, version information, compose operations,
 * and log streaming capabilities with graceful degradation when Docker is unavailable.
 */

import { exec, execFile } from 'child_process';
import { promisify } from 'util';
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { getLogger } from '../../lib/logger';
import type { ServiceHealth, HealthCheckable } from './types';
import type { PullCredentials } from './bundles';
import { runBounded } from './bounded-process';
import { profileEnvironment } from './manifest-profiles';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

/** Ceiling for one `docker compose pull` (large first-time pulls on a slow homelab link). */
const PULL_TIMEOUT_MS = 1_800_000;

export interface DockerInfo {
  available: boolean;
  version?: string;
  serverVersion?: string;
  apiVersion?: string;
  error?: string;
}

export interface ComposeProject {
  name: string;
  services: ComposeService[];
  configFiles: string[];
}

export interface ComposeService {
  name: string;
  /** Container id. Lets a caller tell a container compose RECREATED (new id)
   *  from one it left alone (same id) across an `up -d` — see the restart
   *  lifecycle in deployment.ts. Absent when the daemon didn't report one. */
  id?: string;
  state: 'running' | 'stopped' | 'restarting' | 'exited' | 'dead' | 'created' | 'paused';
  status: string;
  image: string;
  ports: string[];
}

/**
 * One container of a compose project as `composeHealth` sees it (spec 014).
 * Unlike `composePs`, every container in ANY state is listed and the call
 * THROWS when Docker cannot be asked: startup reconciliation must not read
 * "Docker is down" as "the app has no containers".
 */
export interface ComposeHealthContainer {
  /** Compose service name (falls back to the container name). */
  name: string;
  /** Container id, when the daemon reported one. */
  id?: string;
  state: ComposeService['state'];
  /** Docker's human status, e.g. `Up 3 minutes (unhealthy)`, `Exited (1) 2 minutes ago`. */
  status: string;
  /** Exit code parsed from an exited container's status. */
  exitCode?: number;
  /** Health from the status suffix, when the image declares a healthcheck. */
  health?: 'healthy' | 'unhealthy' | 'starting';
  /** The `sh.hola.release` label: the release the container was created from (absent on older containers). */
  release?: string;
}

/** Parse `docker ps --format '{{json .}}'` lines into health records (pure; exported for tests). */
export function parseComposeHealthLines(stdout: string): ComposeHealthContainer[] {
  const out: ComposeHealthContainer[] = [];
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(t) as Record<string, unknown>;
    } catch {
      continue;
    }
    const status = typeof row.Status === 'string' ? row.Status : '';
    const labels = typeof row.Labels === 'string' ? row.Labels : '';
    const svc = /(?:^|,)com\.docker\.compose\.service=([^,]+)/.exec(labels)?.[1];
    const release = /(?:^|,)sh\.hola\.release=([^,]+)/.exec(labels)?.[1];
    const rawState = (typeof row.State === 'string' ? row.State : '').toLowerCase();
    const state: ComposeService['state'] =
      rawState === 'running' ||
      rawState === 'restarting' ||
      rawState === 'exited' ||
      rawState === 'dead' ||
      rawState === 'created' ||
      rawState === 'paused'
        ? rawState
        : 'stopped';
    const exit = /^Exited \((-?\d+)\)/.exec(status);
    const health = /\((healthy|unhealthy|health: starting)\)/.exec(status)?.[1];
    out.push({
      name: svc ?? (typeof row.Names === 'string' ? row.Names : 'unknown'),
      ...(typeof row.ID === 'string' && row.ID ? { id: row.ID } : {}),
      state,
      status,
      ...(exit ? { exitCode: Number(exit[1]) } : {}),
      ...(health ? { health: health === 'health: starting' ? 'starting' : (health as 'healthy' | 'unhealthy') } : {}),
      ...(release ? { release } : {}),
    });
  }
  return out;
}

/** Docker's stop timeout for a container that sets none (`docker stop` without `-t`). */
export const DEFAULT_STOP_GRACE_MS = 10_000;

/**
 * A container a stop was sent to and that has not exited yet (#849): Docker
 * sent it a signal and is waiting out its grace period before it kills it.
 * `docker stop` is carried out by the daemon, so it runs to the end even when
 * the client that asked for it (a server that was then replaced) is gone.
 */
export interface StoppingContainer {
  id: string;
  /** Compose service name (falls back to the container name). */
  service: string;
  /** When the first signal of this stop was sent (ms since the epoch). */
  signalledAt: number;
  /** The container's stop grace period: Docker kills it this long after the signal. */
  graceMs: number;
}

/**
 * Containers whose LAST lifecycle event in `docker events --format '{{json .}}'`
 * output is a `kill` (pure; exported for tests): a signal was sent and neither
 * `die` nor a new `start` followed, so a stop may still be in progress. The time
 * is the first signal after the container's latest start or exit, which is when
 * its grace period began.
 */
export function parseStopSignalEvents(stdout: string): Map<string, { service: string; signalledAt: number }> {
  const pending = new Map<string, { service: string; signalledAt: number }>();
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(t) as Record<string, unknown>;
    } catch {
      continue;
    }
    const actor = (row.Actor ?? {}) as { ID?: unknown; Attributes?: Record<string, unknown> };
    const id = typeof actor.ID === 'string' ? actor.ID : typeof row.id === 'string' ? row.id : '';
    const action = typeof row.Action === 'string' ? row.Action : typeof row.status === 'string' ? row.status : '';
    if (!id || !action) continue;
    const at =
      typeof row.timeNano === 'number'
        ? Math.floor(row.timeNano / 1e6)
        : typeof row.time === 'number'
          ? row.time * 1000
          : Date.now();
    if (action === 'kill') {
      if (pending.has(id)) continue; // the SIGKILL that ends a grace period, not a new stop
      const attrs = actor.Attributes ?? {};
      const service =
        typeof attrs['com.docker.compose.service'] === 'string'
          ? attrs['com.docker.compose.service']
          : typeof attrs.name === 'string'
            ? attrs.name
            : id;
      pending.set(id, { service, signalledAt: at });
    } else if (action === 'die' || action === 'start' || action === 'destroy') {
      pending.delete(id);
    }
  }
  return pending;
}

export interface DockerLogs {
  entries: Array<{
    timestamp: string;
    service: string;
    level: 'info' | 'warn' | 'error' | 'debug';
    message: string;
  }>;
  hasMore: boolean;
  nextSince?: string;
}

/**
 * How a `docker compose exec` child failed, without its argv: the exec'd
 * command may carry provisioned secrets, and execFile's error message repeats
 * the full command line.
 */
function composeExecFailureSummary(e: { code?: unknown; signal?: unknown }): string {
  if (typeof e.code === 'number') return `compose exec failed: exit status ${e.code}`;
  if (typeof e.signal === 'string' && e.signal) return `compose exec failed: terminated by ${e.signal}`;
  if (typeof e.code === 'string' && e.code) return `compose exec failed: ${e.code}`;
  return 'compose exec failed';
}

/** Options for `composeExec`. */
export interface ComposeExecOptions {
  user?: string;
  profiles?: ComposeProfiles;
  /** Written to the command's stdin. Never logged and never placed in argv. */
  input?: string;
  /** Log no output at any level, on success or failure: only the service name and exit status. */
  quiet?: boolean;
  /** Overrides the 60 s default. */
  timeoutMs?: number;
}

/** What `DockerService.runEphemeral` runs: one pinned image, no network, read-only, no capability. */
export interface RunEphemeralOptions {
  /** A pinned image reference (never starts with `-`). */
  image: string;
  /** `uid:gid`. */
  user: string;
  /** Supplementary group ids (`--group-add`). */
  groupAdd: number[];
  /** Named volumes mounted read-only at a container path. */
  readOnlyVolumes: Array<{ volume: string; target: string }>;
  /** The image's arguments. */
  args: string[];
  timeoutMs?: number;
}

export interface DockerService {
  // Docker availability and info
  getDockerInfo(): Promise<DockerInfo>;
  checkDockerAvailability(): Promise<boolean>;

  // Compose operations
  /** Pull all images for a project ahead of `up`, with a generous timeout.
   *  Image pulls for large multi-service apps (e.g. Postiz) routinely exceed the
   *  short `up` timeout; pulling first means `up` only has to start local images. */
  composePull(
    projectPath: string,
    projectName: string,
    registryAuth?: PullCredentials[],
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string }>;
  /**
   * `options.services` starts only the named services (default: every service in
   * the project, today's behaviour). `options.wait` adds `--wait`, blocking until
   * each named service's own `healthcheck` reports healthy — used by the restore
   * sequence to start only a hook's service before running its hook (spec 007,
   * FR-020). `options.timeoutMs` is the `execFile` ceiling; the 5-minute fallback
   * below applies only to a caller with no opinion, and every `deployment.ts` call
   * site now states its own (#487) — `up -d` blocks on each
   * `depends_on: service_healthy` gate, so a first install, a cold rollback, and a
   * `--wait` on a freshly-`initdb`'d Postgres (research R12) can all legitimately
   * exceed five minutes.
   */
  composeUp(
    projectPath: string,
    projectName: string,
    registryAuth?: PullCredentials[],
    profiles?: ComposeProfiles,
    options?: { services?: string[]; wait?: boolean; timeoutMs?: number; forceRecreate?: boolean },
  ): Promise<{ success: boolean; output: string }>;
  composeDown(
    projectPath: string,
    projectName: string,
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string }>;
  /**
   * The FULLY RESOLVED configuration Compose would execute — every `${VAR}`
   * interpolated, every short-syntax mount normalised — as parsed JSON.
   *
   * Run under the same allowlisted child environment as `up` (`appComposeEnv`)
   * and in the same project directory, so the `.env` Compose auto-loads is the
   * one `up` would load: the answer describes the real invocation, not a
   * sanitised approximation of it. `success: false` carries Compose's own error
   * text in `output` and leaves `config` undefined; a caller gating a deploy on
   * containment must treat that as a refusal, not a pass (F02a).
   */
  composeConfig(
    projectPath: string,
    projectName: string,
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string; config?: unknown }>;
  composePs(projectPath: string, projectName: string): Promise<ComposeProject>;
  /**
   * Every container of the project in ANY state, with exit code and health
   * (spec 014 startup reconciliation and boot health pass). THROWS when Docker
   * cannot be asked: unknown is not absent.
   */
  composeHealth(projectName: string): Promise<ComposeHealthContainer[]>;
  /**
   * The project's containers that are still running although a stop signal
   * was sent to them since `since` (#849), from Docker's event log, each with
   * its stop grace period. THROWS when Docker cannot be asked: "could not tell"
   * is not "nothing is stopping".
   */
  stoppingContainers(projectName: string, since: Date): Promise<StoppingContainer[]>;
  /** Remove one image by reference. Never forced: an image still used by a container is kept. */
  removeImage(ref: string): Promise<{ success: boolean; output: string }>;
  composeRestart(
    projectPath: string,
    projectName: string,
    serviceName?: string,
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string }>;
  /** Run a command inside a running compose service (no shell). Used for post-deploy
   *  auth setup (e.g. `gitea admin auth add-oauth`). */
  composeExec(
    projectPath: string,
    projectName: string,
    service: string,
    command: string[],
    opts?: ComposeExecOptions,
  ): Promise<{ success: boolean; output: string }>;
  /** Stop and remove ONE service container (`compose rm -sf <service>`). Compose never
   *  removes a service that was dropped from the file, so this is how a platform-injected
   *  companion is taken out (spec 010). Succeeds when the container is already absent. */
  composeRemoveService(
    projectPath: string,
    projectName: string,
    service: string,
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string }>;
  /**
   * Stop and remove every container of the project's `service` by its Compose
   * labels (`docker rm -f`), for a service the compose file no longer declares,
   * which `compose rm` cannot name (#711). Anonymous and named volumes are kept,
   * as with `compose rm -s -f`. Succeeds when there is no such container.
   */
  removeServiceContainers(projectName: string, service: string): Promise<{ success: boolean; output: string }>;
  /** Remove a named volume. Succeeds when it is already absent. */
  removeVolume(name: string): Promise<{ success: boolean; output: string }>;
  /** Remove a network. Succeeds when it is already absent. */
  removeNetwork(name: string): Promise<{ success: boolean; output: string }>;
  /**
   * Create a network with exactly these settings (`networkCreateArgs`). When a
   * network of that name already exists nothing is changed and `existed` is set;
   * that is a success.
   */
  createNetwork(name: string, spec: NetworkCreateSpec): Promise<{ success: boolean; output: string; existed: boolean }>;
  /** Whether a network with exactly this name exists. THROWS when Docker cannot be asked: "unknown" is not "absent". */
  networkExists(name: string): Promise<boolean>;
  /**
   * Every container, in ANY state, that references the network. An exited
   * container holds no endpoint, so Docker lets the network be removed under it
   * and the container then fails to start (#622): callers check this first.
   * THROWS when Docker cannot be asked.
   */
  containersOnNetwork(name: string): Promise<NetworkContainer[]>;
  /**
   * Every container, in ANY state, on the network, with the DNS names Docker
   * records for it THERE (`NetworkEndpoint`): what a platform container
   * attached to the network can resolve to it. A container removed between
   * the listing and the inspect is gone and is left out. THROWS when Docker
   * cannot be asked or an inspect fails for any other reason: a name that
   * could not be read is not a name that is absent.
   */
  networkEndpoints(name: string): Promise<NetworkEndpoint[]>;
  /**
   * Attach an EXISTING container (a platform service: Traefik, the API server)
   * to a network (spec 012). Idempotent: an already-attached container is a
   * success. Never throws; `success: false` carries Docker's output.
   * `aliases` are extra DNS names the container answers to on that network
   * only (`--alias`), e.g. the contract gateway answering as the API host
   * (hola#660). An already-attached container keeps the aliases it has.
   */
  connectNetwork(network: string, container: string, aliases?: string[]): Promise<{ success: boolean; output: string }>;
  /** Detach a container from a network (spec 012). Idempotent: not attached / absent is a success. */
  disconnectNetwork(network: string, container: string): Promise<{ success: boolean; output: string }>;
  /**
   * The networks a container is attached to, or `null` when the container does
   * not exist. THROWS when Docker cannot be asked: "unknown" is not "absent".
   */
  containerNetworks(container: string): Promise<string[] | null>;
  /**
   * The IPv4 subnets of a network's IPAM configuration, sorted (spec 002, slice 03: the gateway's
   * front rule allows exactly the platform network). IPv6 subnets are left out. An empty list means
   * Docker records none. THROWS when the network is unknown or Docker cannot be asked: unknown is
   * not empty.
   */
  networkSubnets(name: string): Promise<string[]>;
  /**
   * Run a one-shot container to completion and return its exit code and the last non-empty line of
   * its stderr (stdout when stderr is empty) (spec 002, slice 03: the `--validate-only` run of a
   * candidate gateway configuration). Never throws on a non-zero exit or a docker that cannot be
   * started: both are a non-zero `exitCode`. THROWS only for an argument that could smuggle a flag.
   */
  runEphemeral(options: RunEphemeralOptions): Promise<{ exitCode: number; lastLine: string }>;
  /** Stop a container (a short grace period). An absent container is a success: nothing is running. Never throws. */
  stopContainer(container: string): Promise<{ success: boolean; output: string }>;
  /** Start an existing container. An absent container is a failure. Never throws. */
  startContainer(container: string): Promise<{ success: boolean; output: string }>;
  /**
   * Whether a container is running, stopped, or does not exist (spec 002, slice 03: tells a gateway
   * that was stopped from one that does not answer). THROWS when Docker cannot be asked: unknown is
   * not absent.
   */
  containerRunState(container: string): Promise<'running' | 'stopped' | 'absent'>;

  // Log operations
  getContainerLogs(containerName: string, since?: string, tail?: number): Promise<DockerLogs>;
  streamContainerLogs(
    containerName: string,
    callback: (log: DockerLogs['entries'][0]) => void,
  ): Promise<{ stop: () => void }>;
  /** Recent logs across every service in a compose project, merged + timestamp-sorted. */
  composeLogs(projectPath: string, projectName: string, options?: { tail?: number }): Promise<DockerLogs>;
  /** Live stream of every service's stdout in a compose project (`docker compose logs -f`). */
  streamComposeLogs(
    projectPath: string,
    projectName: string,
    callback: (log: DockerLogs['entries'][0]) => void,
  ): Promise<{ stop: () => void }>;

  // Health checking
  healthCheck(): Promise<ServiceHealth>;
}

/**
 * Environment variables an app-directed `docker compose` invocation may inherit
 * from the server process. Everything else is dropped — see {@link appComposeEnv}.
 *
 * Only what the docker CLI itself needs to find its binary, its plugins and the
 * daemon: `PATH`/`HOME` (compose ships as a CLI plugin discovered under
 * `$HOME/.docker`), the `DOCKER_*` client settings (remote daemon, TLS, context),
 * and the two vars a non-default socket is discovered through (`SSH_AUTH_SOCK`
 * for `DOCKER_HOST=ssh://`, `XDG_RUNTIME_DIR` for rootless). `DOCKER_CONFIG`
 * passes through so an operator-configured client config keeps working; a
 * per-pull registry-auth dir overrides it.
 *
 * `COMPOSE_PROFILES` is deliberately NOT here: the platform derives it per
 * invocation from the app's manifest (#162), so inheriting the server's own
 * value would silently activate profiles no app asked for.
 *
 * Proxy variables (`HTTP(S)_PROXY`, `NO_PROXY`) are deliberately absent too:
 * nothing in this repo sets or documents them, and image pulls are performed by
 * the daemon (which has its own proxy configuration), not by the CLI.
 */
const COMPOSE_ENV_PASSTHROUGH = [
  'PATH',
  'HOME',
  'DOCKER_HOST',
  'DOCKER_CONFIG',
  'DOCKER_CONTEXT',
  'DOCKER_CERT_PATH',
  'DOCKER_TLS_VERIFY',
  'DOCKER_API_VERSION',
  'SSH_AUTH_SOCK',
  'XDG_RUNTIME_DIR',
] as const;

/**
 * The environment for a `docker compose` command run against an APP's project.
 *
 * Built from an explicit allowlist ({@link COMPOSE_ENV_PASSTHROUGH}) instead of
 * inheriting the server's environment, because Compose interpolates `${VAR}` in
 * the app's own compose file from the environment of the process that invoked
 * it. The production server environment holds control-plane credentials (the
 * Authentik bootstrap/provisioner tokens, an optional fixed `HOLA_API_KEY`), so
 * an inherited env let a bundle write `environment: { X: "${HOLA_AUTHENTIK_BOOTSTRAP_TOKEN}" }`
 * and receive a live platform credential it was never granted — the compose
 * validator's unknown-`HOLA_*`-token check only warns, and a credential
 * referenced from an `image:` would leave the host on the next pull. An
 * allowlisted env closes that whole class: there is nothing in the child
 * environment worth stealing.
 *
 * App-supplied interpolation values do NOT travel this way. They are written to
 * `deployments/<id>/runtime/.env` by `materializeCompose` (deployment.ts) and
 * auto-loaded by Compose from the project directory every command runs in, which
 * is now the only path by which an app value reaches Compose.
 *
 * `source` is injectable for tests; production always reads `process.env`.
 */
/**
 * The Compose profile state of one app-directed invocation (#162, #702).
 *
 * `selected` becomes `COMPOSE_PROFILES`. `declared` is every profile the
 * deployment's manifest declares: each one is published as
 * `HOLA_PROFILE_<KEY>` = `"true"`/`"false"` so a bundle can interpolate
 * `${HOLA_PROFILE_OLLAMA:-false}` into an always-on service (#702).
 *
 * A bare array is the selected set alone: `COMPOSE_PROFILES` and no
 * `HOLA_PROFILE_*` at all, since nothing says what the manifest declares.
 * Every deployment call site passes the full form.
 *
 * These switches are the ONLY `HOLA_*` names an app's compose process ever
 * receives (F01): non-secret booleans derived from the app's own manifest and
 * selection, never a value read from the server's environment.
 */
export interface ComposeProfileSet {
  selected: readonly string[];
  declared: readonly string[];
}
export type ComposeProfiles = readonly string[] | ComposeProfileSet;

function isProfileSet(p: ComposeProfiles): p is ComposeProfileSet {
  return !Array.isArray(p);
}

/** The selected profile keys of either form, or `undefined` when none were passed. */
export function selectedProfilesOf(profiles: ComposeProfiles | undefined): string[] | undefined {
  if (profiles === undefined) return undefined;
  return [...(isProfileSet(profiles) ? profiles.selected : profiles)];
}

function mockProfileRecord(profiles: ComposeProfiles | undefined): {
  profiles?: string[];
  declaredProfiles?: string[];
} {
  if (profiles === undefined) return {};
  return isProfileSet(profiles)
    ? { profiles: [...profiles.selected], declaredProfiles: [...profiles.declared] }
    : { profiles: [...profiles] };
}

export function appComposeEnv(
  opts?: { dockerConfigDir?: string; profiles?: ComposeProfiles },
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of COMPOSE_ENV_PASSTHROUGH) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  // A scoped registry-auth dir (0o600 config.json) wins over any inherited one.
  if (opts?.dockerConfigDir) env.DOCKER_CONFIG = opts.dockerConfigDir;
  // Active Compose profiles (#162), comma-joined. Docker Compose reads this to
  // decide which profiled services to act on — set identically across
  // pull/up/down/restart/exec so `down` tears down the profiled services `up`
  // started (a plain `down` leaves them orphaned).
  const selected = selectedProfilesOf(opts?.profiles) ?? [];
  if (selected.length) env.COMPOSE_PROFILES = selected.join(',');
  // One `HOLA_PROFILE_<KEY>` per declared profile (#702), set on exactly the
  // invocations `COMPOSE_PROFILES` is, so an always-on service that adapts to
  // an optional one (`${HOLA_PROFILE_OLLAMA:-false}`) sees the same selection
  // Compose acts on. Derived here, never inherited: the allowlist above
  // already dropped any `HOLA_*` the server process itself carries.
  if (opts?.profiles !== undefined && isProfileSet(opts.profiles)) {
    Object.assign(env, profileEnvironment(opts.profiles.declared, selected));
  }
  return env;
}

/**
 * Real Docker service implementation
 */
/** A container that references a network, with the Compose labels that say whose it is. */
/** The settings of a network to create, as `docker network create` takes them. */
export interface NetworkCreateSpec {
  driver?: string;
  options?: Record<string, string>;
  internal?: boolean;
  attachable?: boolean;
  ipv6?: boolean;
  ipv4?: boolean;
  labels?: Record<string, string>;
  ipamDriver?: string;
  ipamOptions?: Record<string, string>;
}

/** The `docker network create` argument list for `spec`. An unset setting is left to Docker's default. */
export function networkCreateArgs(name: string, spec: NetworkCreateSpec): string[] {
  const args = ['network', 'create'];
  if (spec.driver) args.push('--driver', spec.driver);
  for (const [k, v] of Object.entries(spec.options ?? {})) args.push('--opt', `${k}=${v}`);
  if (spec.internal) args.push('--internal');
  if (spec.attachable) args.push('--attachable');
  if (spec.ipv6 !== undefined) args.push(`--ipv6=${spec.ipv6}`);
  if (spec.ipv4 !== undefined) args.push(`--ipv4=${spec.ipv4}`);
  for (const [k, v] of Object.entries(spec.labels ?? {})) args.push('--label', `${k}=${v}`);
  if (spec.ipamDriver) args.push('--ipam-driver', spec.ipamDriver);
  for (const [k, v] of Object.entries(spec.ipamOptions ?? {})) args.push('--ipam-opt', `${k}=${v}`);
  args.push(name);
  return args;
}

export interface NetworkContainer {
  id: string;
  name: string;
  /** `com.docker.compose.project`, empty for a container Compose did not create. */
  project: string;
  /** `com.docker.compose.service`. */
  service: string;
  state: string;
}

/**
 * Every DNS name a container answers to on ONE network, as Docker itself
 * records it (`docker inspect`): its `hostname`/`domainname`, its endpoint
 * `Aliases` and its endpoint `DNSNames` on that network. Docker writes
 * `DNSNames` for a stopped container too, so a container that is not running
 * still names what it will answer to when it starts.
 */
export interface NetworkEndpoint extends NetworkContainer {
  /** `Config.Hostname` (Docker's default is the short container id). */
  hostname: string;
  /** `Config.Domainname`, empty when unset. */
  domainname: string;
  /** `NetworkSettings.Networks[<network>].Aliases`. */
  aliases: string[];
  /** `NetworkSettings.Networks[<network>].DNSNames` (Docker 25+). */
  dnsNames: string[];
  /**
   * `NetworkSettings.Networks[<network>].IPAddress`. Empty when the container
   * has no IPv4 address there (stopped, or an IPv6-only network): never a
   * guessed value, so a caller that needs an address fails closed on `''`.
   */
  ipv4Address: string;
  /** The `sh.hola.deployment` label (the deployment id), empty when absent. */
  deploymentLabel: string;
}

/** One `docker inspect` record reduced to what `networkEndpoints` reports. */
export function endpointFromInspect(raw: unknown, network: string): NetworkEndpoint | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as {
    Id?: unknown;
    Name?: unknown;
    State?: { Status?: unknown };
    Config?: { Hostname?: unknown; Domainname?: unknown; Labels?: Record<string, unknown> | null };
    NetworkSettings?: {
      Networks?: Record<string, { Aliases?: unknown; DNSNames?: unknown; IPAddress?: unknown } | null> | null;
    };
  };
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const labels = r.Config?.Labels ?? {};
  const ep = r.NetworkSettings?.Networks?.[network] ?? undefined;
  return {
    id: str(r.Id),
    name: str(r.Name).replace(/^\//, ''),
    project: str(labels['com.docker.compose.project']),
    service: str(labels['com.docker.compose.service']),
    state: str(r.State?.Status),
    hostname: str(r.Config?.Hostname),
    domainname: str(r.Config?.Domainname),
    aliases: strings(ep?.Aliases),
    dnsNames: strings(ep?.DNSNames),
    ipv4Address: str(ep?.IPAddress),
    deploymentLabel: str(labels['sh.hola.deployment']),
  };
}

export class RealDockerService implements DockerService, HealthCheckable {
  private logger = getLogger().child({ service: 'DockerService' });
  private dockerAvailable: boolean | null = null;
  private lastHealthCheck: Date | null = null;

  async getDockerInfo(): Promise<DockerInfo> {
    try {
      this.logger.debug('Getting Docker info');

      const { stdout } = await execAsync('docker version --format "{{.Client.Version}}"');
      const clientVersion = stdout.trim();

      try {
        const { stdout: serverOut } = await execAsync('docker version --format "{{.Server.Version}}"');
        const serverVersion = serverOut.trim();

        const { stdout: apiOut } = await execAsync('docker version --format "{{.Server.APIVersion}}"');
        const apiVersion = apiOut.trim();

        this.dockerAvailable = true;
        this.logger.info('Docker info retrieved successfully', {
          clientVersion,
          serverVersion,
          apiVersion,
        });

        return {
          available: true,
          version: clientVersion,
          serverVersion,
          apiVersion,
        };
      } catch (serverError) {
        // Docker client available but server not running
        this.dockerAvailable = false;
        this.logger.warn('Docker client available but server not running', {
          clientVersion,
          error: serverError instanceof Error ? serverError.message : String(serverError),
        });

        return {
          available: false,
          version: clientVersion,
          error: 'Docker server not running',
        };
      }
    } catch (error) {
      this.dockerAvailable = false;
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.warn('Docker not available', { error: errorMessage });

      return {
        available: false,
        error: errorMessage,
      };
    }
  }

  async checkDockerAvailability(): Promise<boolean> {
    if (this.dockerAvailable !== null) {
      return this.dockerAvailable;
    }

    const info = await this.getDockerInfo();
    return info.available;
  }

  /**
   * Materialize a scoped DOCKER_CONFIG dir (0o600 config.json) authenticating the
   * given private registries. Never touches ~/.docker/config.json; caller removes
   * the dir when done (and passes it to {@link appComposeEnv} as
   * `dockerConfigDir`). Returns no dir when there are no credentials.
   */
  private makeRegistryAuthDir(registryAuth?: PullCredentials[]): { dir?: string } {
    if (!registryAuth || registryAuth.length === 0) return {};
    const dir = mkdtempSync(join(tmpdir(), 'hola-docker-'));
    const auths: Record<string, { auth: string }> = {};
    for (const c of registryAuth) {
      const host = c.registry.trim().split('/')[0];
      auths[host] = { auth: Buffer.from(`${c.username}:${c.password}`, 'utf8').toString('base64') };
    }
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ auths }), { mode: 0o600 });
    return { dir };
  }

  async composePull(
    projectPath: string,
    projectName: string,
    registryAuth?: PullCredentials[],
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string }> {
    const { dir } = this.makeRegistryAuthDir(registryAuth);
    const env = appComposeEnv({ dockerConfigDir: dir, profiles });
    try {
      this.logger.info('Pulling compose images', { projectPath, projectName, authenticated: Boolean(dir) });

      const composeFile = join(projectPath, 'docker-compose.yml');
      if (!existsSync(composeFile)) {
        throw new Error(`docker-compose.yml not found at ${composeFile}`);
      }

      // `--quiet`: suppress per-layer progress (it produced ~100KB of noise and
      // buried real errors); only warnings/errors are printed. 30-minute ceiling
      // accommodates large first-time pulls on a slow homelab connection.
      // `runBounded` (spec 014 FR-041, #573) settles on process EXIT rather than
      // stdio close and escalates SIGTERM -> SIGKILL on timeout, so a pull that
      // fails on a full disk while a grandchild holds the pipes cannot hang the job.
      const r = await runBounded('docker', ['compose', '-f', composeFile, '-p', projectName, 'pull', '--quiet'], {
        cwd: projectPath,
        timeoutMs: PULL_TIMEOUT_MS,
        env,
      });
      const output = [r.stdout, r.stderr].filter(Boolean).join('\n');
      if (r.code === 0 && !r.timedOut) {
        this.logger.info('Compose images pulled', { projectName, output: output.substring(0, 1000) });
        return { success: true, output };
      }
      const cause = r.spawnError
        ? `docker could not be started: ${r.spawnError}`
        : r.timedOut
          ? `Image pull exceeded ${Math.round(PULL_TIMEOUT_MS / 60_000)} minutes and was stopped (check free disk space and registry reachability)`
          : `docker compose pull exited with ${r.code ?? r.signal}`;
      this.logger.error('Failed to pull compose images', undefined, { projectName, cause });
      return { success: false, output: [output, cause].filter(Boolean).join('\n') };
    } catch (error) {
      const output = error instanceof Error ? error.message : String(error);
      this.logger.error('Failed to pull compose images', error instanceof Error ? error : undefined, { projectName });
      return { success: false, output };
    } finally {
      if (dir) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          /* best effort */
        }
      }
    }
  }

  async composeUp(
    projectPath: string,
    projectName: string,
    registryAuth?: PullCredentials[],
    profiles?: ComposeProfiles,
    options?: { services?: string[]; wait?: boolean; timeoutMs?: number; forceRecreate?: boolean },
  ): Promise<{ success: boolean; output: string }> {
    const { dir } = this.makeRegistryAuthDir(registryAuth);
    const env = appComposeEnv({ dockerConfigDir: dir, profiles });
    try {
      this.logger.info('Starting compose project', {
        projectPath,
        projectName,
        services: options?.services,
        wait: options?.wait,
      });

      const composeFile = join(projectPath, 'docker-compose.yml');
      if (!existsSync(composeFile)) {
        throw new Error(`docker-compose.yml not found at ${composeFile}`);
      }

      // Images are pre-pulled by composePull, so `up` only starts local images.
      // `--wait` (when requested) blocks until every NAMED service reports
      // healthy via its own declared healthcheck — no bespoke readiness poll
      // (Constitution V). `options.timeoutMs` is the caller's own ceiling: a
      // `--wait` against a freshly-`initdb`'d Postgres can exceed five minutes
      // (research R12), and so can a plain `up -d` that has to clear a large
      // stack's `depends_on: service_healthy` gates. The 300000ms below is a
      // FALLBACK for a caller that expressed no preference, not a considered
      // ceiling for any operation (#487). A scoped DOCKER_CONFIG is passed as
      // a fallback so a recreate that needs to pull still authenticates.
      //
      // Built as an argv array and run through `execFile` (NO shell), the same
      // rule `composeExec` already states: `options.services` carries
      // APP-SUPPLIED names (a bundle manifest's `restore[].hook.service`), and
      // interpolating those into a shell string would let a manifest with a
      // `"`/`;`/`$(`/backtick in a service name run arbitrary commands as the
      // server. Nothing here is shell-quoted because nothing here reaches a shell.
      // `--no-build`: app services run published images only. Compose never
      // builds one for an app, even if a `build` section got past validation.
      const args = ['compose', '-f', composeFile, '-p', projectName, 'up', '-d', '--no-build'];
      // `--force-recreate` only for the one `up` that moves a project onto renamed
      // networks (#622): Compose recreates the RUNNING containers on a network
      // rename but restarts exited one-shots in place, on the old network.
      if (options?.forceRecreate) args.push('--force-recreate');
      if (options?.wait) args.push('--wait');
      if (options?.services?.length) args.push(...options.services);
      const timeout = options?.timeoutMs ?? 300000; // 5 minute fallback (see above)
      const { stdout, stderr } = await execFileAsync('docker', args, { cwd: projectPath, timeout, env });

      const output = [stdout, stderr].filter(Boolean).join('\n');
      this.logger.info('Compose project started successfully', {
        projectName,
        output: output.substring(0, 1000), // Truncate for logging
      });

      return { success: true, output };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.error('Failed to start compose project', error instanceof Error ? error : undefined, {
        projectPath,
        projectName,
      });

      return { success: false, output: errorMessage };
    } finally {
      if (dir) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          /* best effort */
        }
      }
    }
  }

  async composeDown(
    projectPath: string,
    projectName: string,
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string }> {
    try {
      this.logger.info('Stopping compose project', { projectPath, projectName });

      const composeFile = join(projectPath, 'docker-compose.yml');
      if (!existsSync(composeFile)) {
        throw new Error(`docker-compose.yml not found at ${composeFile}`);
      }

      // Pass the same profiles `up` used so `down` removes the profiled services
      // too — without them Compose leaves profiled containers orphaned (#162).
      const { stdout, stderr } = await execAsync(
        `docker compose -f "${composeFile}" -p "${projectName}" down`,
        { cwd: projectPath, timeout: 60000, env: appComposeEnv({ profiles }) }, // 1 minute timeout
      );

      const output = [stdout, stderr].filter(Boolean).join('\n');
      this.logger.info('Compose project stopped successfully', {
        projectName,
        output: output.substring(0, 1000),
      });

      return { success: true, output };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.error('Failed to stop compose project', error instanceof Error ? error : undefined, {
        projectPath,
        projectName,
      });

      return { success: false, output: errorMessage };
    }
  }

  async composeConfig(
    projectPath: string,
    projectName: string,
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string; config?: unknown }> {
    const composeFile = join(projectPath, 'docker-compose.yml');
    try {
      if (!existsSync(composeFile)) {
        throw new Error(`docker-compose.yml not found at ${composeFile}`);
      }
      // `execFile`, not a shell string: no interpolation of the project name or
      // path into a command line. `--format json` asks for the machine-readable
      // resolved document; `--no-normalize` is deliberately NOT passed — the
      // normalisation (short mounts expanded to long syntax) is what makes the
      // bind sources readable. A 16MB buffer matches `composeLogs`: a resolved
      // multi-service document is large but bounded.
      const { stdout, stderr } = await execFileAsync(
        'docker',
        ['compose', '-f', composeFile, '-p', projectName, 'config', '--format', 'json'],
        { cwd: projectPath, timeout: 60000, maxBuffer: 16 * 1024 * 1024, env: appComposeEnv({ profiles }) },
      );
      // Compose writes interpolation warnings to stderr and still exits 0; the
      // document on stdout is the authoritative part.
      return { success: true, output: [stdout, stderr].filter(Boolean).join('\n'), config: JSON.parse(stdout) };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.error('Failed to resolve compose configuration', error instanceof Error ? error : undefined, {
        projectPath,
        projectName,
      });
      return { success: false, output: errorMessage };
    }
  }

  async composeHealth(projectName: string): Promise<ComposeHealthContainer[]> {
    // `docker ps` by the compose project label needs no compose file, so it
    // answers even when the runtime directory is gone. Errors propagate.
    const { stdout } = await execFileAsync(
      'docker',
      ['ps', '-a', '--filter', `label=com.docker.compose.project=${projectName}`, '--format', '{{json .}}'],
      { timeout: 30000, env: appComposeEnv({}) },
    );
    return parseComposeHealthLines(stdout);
  }

  async stoppingContainers(projectName: string, since: Date): Promise<StoppingContainer[]> {
    // `--until` makes `docker events` answer from the daemon's event log and
    // exit, instead of streaming. Errors propagate (see the interface).
    const { stdout } = await execFileAsync(
      'docker',
      [
        'events',
        '--since',
        (since.getTime() / 1000).toFixed(3),
        '--until',
        (Date.now() / 1000).toFixed(3),
        '--filter',
        'type=container',
        '--filter',
        `label=com.docker.compose.project=${projectName}`,
        '--format',
        '{{json .}}',
      ],
      { timeout: 30000, env: appComposeEnv({}), maxBuffer: 16 * 1024 * 1024 },
    );
    const signalled = parseStopSignalEvents(stdout);
    if (signalled.size === 0) return [];
    const ids = [...signalled.keys()];
    let out: string;
    try {
      ({ stdout: out } = await execFileAsync(
        'docker',
        [
          'inspect',
          '--type',
          'container',
          '--format',
          '{{.Id}}|{{.State.Running}}|{{json .Config.StopTimeout}}',
          ...ids,
        ],
        { timeout: 30000, env: appComposeEnv({}) },
      ));
    } catch (error) {
      // `docker inspect a b` exits non-zero when ANY id is gone (a removed
      // container is not stopping) and still prints the others.
      const e = error as { stdout?: string };
      if (typeof e.stdout !== 'string') throw error;
      out = e.stdout;
    }
    const stopping: StoppingContainer[] = [];
    for (const line of out.split('\n')) {
      const [id = '', running = '', timeout = ''] = line.trim().split('|');
      if (running !== 'true') continue;
      const entry = signalled.get(id); // both name the full container id
      if (!entry) continue;
      const seconds = Number(timeout);
      stopping.push({
        id,
        service: entry.service,
        signalledAt: entry.signalledAt,
        graceMs:
          timeout !== 'null' && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : DEFAULT_STOP_GRACE_MS,
      });
    }
    return stopping;
  }

  async removeImage(ref: string): Promise<{ success: boolean; output: string }> {
    try {
      const { stdout, stderr } = await execFileAsync('docker', ['image', 'rm', ref], {
        timeout: 120000,
        env: appComposeEnv({}),
      });
      return { success: true, output: [stdout, stderr].filter(Boolean).join('\n') };
    } catch (error) {
      const e = error as { stderr?: string; message?: string };
      return { success: false, output: [e.stderr, e.message].filter(Boolean).join('\n') || String(error) };
    }
  }

  async composePs(projectPath: string, projectName: string): Promise<ComposeProject> {
    try {
      this.logger.debug('Getting compose project status', { projectPath, projectName });

      const composeFile = join(projectPath, 'docker-compose.yml');

      const { stdout } = await execAsync(`docker compose -f "${composeFile}" -p "${projectName}" ps --format json`, {
        cwd: projectPath,
        env: appComposeEnv(),
      });

      const lines = stdout
        .trim()
        .split('\n')
        .filter((line) => line.trim());
      const services: ComposeService[] = [];

      for (const line of lines) {
        try {
          const serviceData = JSON.parse(line);
          services.push({
            name: serviceData.Service || serviceData.Name,
            ...(serviceData.ID ? { id: String(serviceData.ID) } : {}),
            state: this.normalizeContainerState(serviceData.State),
            status: serviceData.Status || '',
            image: serviceData.Image || '',
            ports: this.parsePortMappings(serviceData.Publishers || []),
          });
        } catch (parseError) {
          this.logger.warn('Failed to parse compose service data', {
            line,
            error: parseError instanceof Error ? parseError.message : String(parseError),
          });
        }
      }

      return {
        name: projectName,
        services,
        configFiles: [composeFile],
      };
    } catch (error) {
      this.logger.error('Failed to get compose project status', error instanceof Error ? error : undefined, {
        projectPath,
        projectName,
      });

      // Return empty project on error
      return {
        name: projectName,
        services: [],
        configFiles: [],
      };
    }
  }

  async composeRestart(
    projectPath: string,
    projectName: string,
    serviceName?: string,
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string }> {
    try {
      this.logger.info('Restarting compose service(s)', { projectPath, projectName, serviceName });

      const composeFile = join(projectPath, 'docker-compose.yml');
      const serviceArg = serviceName ? ` ${serviceName}` : '';

      const { stdout, stderr } = await execAsync(
        `docker compose -f "${composeFile}" -p "${projectName}" restart${serviceArg}`,
        { cwd: projectPath, timeout: 60000, env: appComposeEnv({ profiles }) },
      );

      const output = [stdout, stderr].filter(Boolean).join('\n');
      this.logger.info('Compose service(s) restarted successfully', {
        projectName,
        serviceName,
        output: output.substring(0, 1000),
      });

      return { success: true, output };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.error('Failed to restart compose service(s)', error instanceof Error ? error : undefined, {
        projectPath,
        projectName,
        serviceName,
      });

      return { success: false, output: errorMessage };
    }
  }

  async composeExec(
    projectPath: string,
    projectName: string,
    service: string,
    command: string[],
    opts?: ComposeExecOptions,
  ): Promise<{ success: boolean; output: string }> {
    const composeFile = join(projectPath, 'docker-compose.yml');
    // Build argv directly (no shell) so provisioned values can't be injected.
    const args = ['compose', '-f', composeFile, '-p', projectName, 'exec', '-T'];
    if (opts?.user) args.push('--user', opts.user);
    args.push(service, ...command);
    const quiet = opts?.quiet === true;
    try {
      // Carry active profiles so an exec targeting a profiled service (#162) still
      // resolves it — Compose treats a service in an inactive profile as unknown.
      const env = appComposeEnv({ profiles: opts?.profiles });
      const pending = execFileAsync('docker', args, { cwd: projectPath, timeout: opts?.timeoutMs ?? 60000, env });
      if (opts?.input !== undefined) {
        // stdin only: the value never reaches argv or a log line. An EPIPE (the
        // command exited without reading) surfaces through the exec result.
        pending.child.stdin?.on('error', () => undefined);
        pending.child.stdin?.end(opts.input);
      }
      const { stdout, stderr } = await pending;
      const output = [stdout, stderr].filter(Boolean).join('\n');
      if (quiet) this.logger.info('Compose exec succeeded', { projectName, service, quiet: true });
      else this.logger.info('Compose exec succeeded', { projectName, service, output: output.substring(0, 1000) });
      return { success: true, output };
    } catch (error) {
      // execFile rejects on non-zero exit; surface stdout+stderr and the exit
      // status for the caller. Not `e.message`: it repeats the whole command line,
      // and a post-deploy setup command's argv carries the OIDC client secret (#701).
      const e = error as { stdout?: string; stderr?: string; code?: unknown; signal?: unknown };
      const output = [e.stdout, e.stderr, composeExecFailureSummary(e)].filter(Boolean).join('\n');
      if (quiet) this.logger.warn('Compose exec failed', { projectName, service, quiet: true, exitStatus: e.code });
      else this.logger.warn('Compose exec failed', { projectName, service, output: output.substring(0, 1000) });
      return { success: false, output };
    }
  }

  async composeRemoveService(
    projectPath: string,
    projectName: string,
    service: string,
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string }> {
    const composeFile = join(projectPath, 'docker-compose.yml');
    try {
      this.logger.info('Removing compose service', { projectName, service });
      // argv, no shell: `rm -s -f` stops then removes, and is a no-op for an absent container.
      const { stdout, stderr } = await execFileAsync(
        'docker',
        ['compose', '-f', composeFile, '-p', projectName, 'rm', '-s', '-f', service],
        { cwd: projectPath, timeout: 60000, env: appComposeEnv({ profiles }) },
      );
      return { success: true, output: [stdout, stderr].filter(Boolean).join('\n') };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; message?: string };
      const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n');
      this.logger.warn('Failed to remove compose service', { projectName, service, output: output.substring(0, 1000) });
      return { success: false, output };
    }
  }

  async removeServiceContainers(projectName: string, service: string): Promise<{ success: boolean; output: string }> {
    const env = appComposeEnv({});
    try {
      this.logger.info('Removing the containers of a service the compose file no longer declares', {
        projectName,
        service,
      });
      // argv, no shell: the service name comes from an app's compose file.
      const { stdout } = await execFileAsync(
        'docker',
        [
          'ps',
          '-aq',
          '--filter',
          `label=com.docker.compose.project=${projectName}`,
          '--filter',
          `label=com.docker.compose.service=${service}`,
        ],
        { timeout: 30000, env },
      );
      const ids = stdout
        .split('\n')
        .map((id) => id.trim())
        .filter(Boolean);
      if (ids.length === 0) return { success: true, output: '' };
      // No `-v`: the service's volumes stay, as with `compose rm -s -f`.
      const { stdout: out, stderr } = await execFileAsync('docker', ['rm', '-f', ...ids], { timeout: 60000, env });
      return { success: true, output: [out, stderr].filter(Boolean).join('\n') };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; message?: string };
      const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n');
      this.logger.warn('Failed to remove the containers of a service', {
        projectName,
        service,
        output: output.substring(0, 1000),
      });
      return { success: false, output };
    }
  }

  async removeVolume(name: string): Promise<{ success: boolean; output: string }> {
    return this.removeDockerObject('volume', name);
  }

  async removeNetwork(name: string): Promise<{ success: boolean; output: string }> {
    return this.removeDockerObject('network', name);
  }

  async createNetwork(
    name: string,
    spec: NetworkCreateSpec,
  ): Promise<{ success: boolean; output: string; existed: boolean }> {
    try {
      const { stdout, stderr } = await execFileAsync('docker', networkCreateArgs(name, spec), {
        timeout: 30000,
        env: appComposeEnv({}),
      });
      return { success: true, output: [stdout, stderr].filter(Boolean).join('\n'), existed: false };
    } catch (error) {
      const e = error as { stderr?: string; message?: string };
      const output = e.stderr || e.message || String(error);
      if (/already exists/i.test(output)) return { success: true, output, existed: true };
      this.logger.warn('Failed to create a network', { network: name, output: output.substring(0, 1000) });
      return { success: false, output, existed: false };
    }
  }

  async networkExists(name: string): Promise<boolean> {
    // Exact match: `network ls --filter name=` is a substring match. Throws on a
    // failed `docker`: the caller must not read "could not ask" as "absent".
    const { stdout } = await execFileAsync(
      'docker',
      ['network', 'ls', '--filter', `name=${name}`, '--format', '{{.Name}}'],
      { timeout: 30000, env: appComposeEnv({}) },
    );
    return stdout.split('\n').some((n) => n.trim() === name);
  }

  async containersOnNetwork(name: string): Promise<NetworkContainer[]> {
    const format =
      '{{.ID}}|{{.Names}}|{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.service"}}|{{.State}}';
    const { stdout } = await execFileAsync('docker', ['ps', '-a', '--filter', `network=${name}`, '--format', format], {
      timeout: 30000,
      env: appComposeEnv({}),
    });
    return stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [id = '', cname = '', project = '', service = '', state = ''] = l.split('|');
        return { id, name: cname, project, service, state };
      });
  }

  async networkEndpoints(name: string): Promise<NetworkEndpoint[]> {
    const ids = (await this.containersOnNetwork(name)).map((c) => c.id).filter(Boolean);
    if (ids.length === 0) return [];
    let stdout: string;
    try {
      ({ stdout } = await execFileAsync(
        'docker',
        ['inspect', '--type', 'container', '--format', '{{json .}}', ...ids],
        { timeout: 30000, env: appComposeEnv({}), maxBuffer: 16 * 1024 * 1024 },
      ));
    } catch (error) {
      // `docker inspect a b` exits non-zero when ANY id is gone, and still
      // prints the others. Only "no such object" is tolerated, and only for
      // the ids it names: everything else is a failure to read, never an
      // empty answer.
      const e = error as { stdout?: string; stderr?: string };
      const problems = (e.stderr ?? '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (problems.length === 0 || !problems.every((l) => /no such (object|container)/i.test(l))) throw error;
      stdout = e.stdout ?? '';
    }
    const out: NetworkEndpoint[] = [];
    for (const line of stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)) {
      const ep = endpointFromInspect(JSON.parse(line), name);
      if (!ep) throw new Error(`docker inspect returned an unreadable record for a container on ${name}`);
      out.push(ep);
    }
    return out;
  }

  async connectNetwork(
    network: string,
    container: string,
    aliases: string[] = [],
  ): Promise<{ success: boolean; output: string }> {
    try {
      const args = ['network', 'connect', ...aliases.flatMap((a) => ['--alias', a]), network, container];
      const { stdout, stderr } = await execFileAsync('docker', args, { timeout: 30000, env: appComposeEnv({}) });
      return { success: true, output: [stdout, stderr].filter(Boolean).join('\n') };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; message?: string };
      const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n');
      // Docker phrases an existing endpoint differently across versions.
      if (/already exists in network|endpoint with name .* already exists|is already attached/i.test(output))
        return { success: true, output };
      this.logger.warn('Failed to connect container to network', {
        network,
        container,
        output: output.substring(0, 500),
      });
      return { success: false, output };
    }
  }

  async disconnectNetwork(network: string, container: string): Promise<{ success: boolean; output: string }> {
    try {
      const { stdout, stderr } = await execFileAsync('docker', ['network', 'disconnect', network, container], {
        timeout: 30000,
        env: appComposeEnv({}),
      });
      return { success: true, output: [stdout, stderr].filter(Boolean).join('\n') };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; message?: string };
      const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n');
      if (/is not connected|no such (network|container)|not found/i.test(output)) return { success: true, output };
      this.logger.warn('Failed to disconnect container from network', {
        network,
        container,
        output: output.substring(0, 500),
      });
      return { success: false, output };
    }
  }

  async containerNetworks(container: string): Promise<string[] | null> {
    try {
      const { stdout } = await execFileAsync(
        'docker',
        ['inspect', '--type', 'container', '--format', '{{json .NetworkSettings.Networks}}', container],
        { timeout: 30000, env: appComposeEnv({}) },
      );
      const parsed = JSON.parse(stdout.trim() || '{}') as Record<string, unknown> | null;
      return Object.keys(parsed ?? {});
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; message?: string };
      const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n');
      if (/no such (object|container)/i.test(output)) return null;
      throw error;
    }
  }

  async networkSubnets(name: string): Promise<string[]> {
    const { stdout } = await execFileAsync(
      'docker',
      ['network', 'inspect', '--format', '{{json .IPAM.Config}}', name],
      { timeout: 30000, env: appComposeEnv({}) },
    );
    const parsed = JSON.parse(stdout.trim() || 'null') as Array<{ Subnet?: unknown }> | null;
    if (parsed !== null && !Array.isArray(parsed))
      throw new Error(`docker network inspect returned an unreadable IPAM record for ${name}`);
    const subnets = (parsed ?? [])
      .map((c) => c?.Subnet)
      .filter((v): v is string => typeof v === 'string' && /^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/.test(v));
    return [...new Set(subnets)].sort();
  }

  async runEphemeral(options: RunEphemeralOptions): Promise<{ exitCode: number; lastLine: string }> {
    if (!options.image || options.image.startsWith('-') || /\s/.test(options.image))
      throw new Error('runEphemeral: the image reference is not valid');
    for (const v of options.readOnlyVolumes) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(v.volume) || !/^\/[A-Za-z0-9_./-]*$/.test(v.target))
        throw new Error('runEphemeral: a volume mount is not valid');
    }
    if (!/^\d+:\d+$/.test(options.user) || options.groupAdd.some((g) => !Number.isInteger(g) || g < 0))
      throw new Error('runEphemeral: the user or group is not valid');
    const args = [
      'run',
      '--rm',
      '--network',
      'none',
      '--user',
      options.user,
      ...options.groupAdd.flatMap((g) => ['--group-add', String(g)]),
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      ...options.readOnlyVolumes.flatMap((v) => ['-v', `${v.volume}:${v.target}:ro`]),
      options.image,
      ...options.args,
    ];
    const last = (text: string) =>
      text
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .pop() ?? '';
    try {
      const { stdout, stderr } = await execFileAsync('docker', args, {
        timeout: options.timeoutMs ?? 60000,
        env: appComposeEnv({}),
        maxBuffer: 4 * 1024 * 1024,
      });
      return { exitCode: 0, lastLine: last(stdout) || last(stderr) };
    } catch (error) {
      const e = error as { code?: unknown; stdout?: string; stderr?: string; message?: string };
      const code = typeof e.code === 'number' ? e.code : 125;
      return {
        exitCode: code === 0 ? 125 : code,
        lastLine: last(e.stderr ?? '') || last(e.stdout ?? '') || last(e.message ?? ''),
      };
    }
  }

  async stopContainer(container: string): Promise<{ success: boolean; output: string }> {
    try {
      const { stdout, stderr } = await execFileAsync('docker', ['stop', '--time', '5', container], {
        timeout: 30000,
        env: appComposeEnv({}),
      });
      return { success: true, output: [stdout, stderr].filter(Boolean).join('\n') };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; message?: string };
      const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n');
      if (/no such (object|container)/i.test(output)) return { success: true, output };
      this.logger.warn('Failed to stop container', { container, output: output.substring(0, 500) });
      return { success: false, output };
    }
  }

  async startContainer(container: string): Promise<{ success: boolean; output: string }> {
    try {
      const { stdout, stderr } = await execFileAsync('docker', ['start', container], {
        timeout: 30000,
        env: appComposeEnv({}),
      });
      return { success: true, output: [stdout, stderr].filter(Boolean).join('\n') };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; message?: string };
      const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n');
      this.logger.warn('Failed to start container', { container, output: output.substring(0, 500) });
      return { success: false, output };
    }
  }

  async containerRunState(container: string): Promise<'running' | 'stopped' | 'absent'> {
    try {
      const { stdout } = await execFileAsync(
        'docker',
        ['inspect', '--type', 'container', '--format', '{{.State.Running}}', container],
        { timeout: 30000, env: appComposeEnv({}) },
      );
      return stdout.trim() === 'true' ? 'running' : 'stopped';
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; message?: string };
      const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n');
      if (/no such (object|container)/i.test(output)) return 'absent';
      throw error;
    }
  }

  /** `docker <kind> rm <name>`, treating "no such object" as success (idempotent cleanup). */
  private async removeDockerObject(
    kind: 'volume' | 'network',
    name: string,
  ): Promise<{ success: boolean; output: string }> {
    try {
      const { stdout, stderr } = await execFileAsync('docker', [kind, 'rm', name], {
        timeout: 30000,
        env: appComposeEnv({}),
      });
      return { success: true, output: [stdout, stderr].filter(Boolean).join('\n') };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; message?: string };
      const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n');
      if (/no such (volume|network)|not found/i.test(output)) return { success: true, output };
      this.logger.warn(`Failed to remove docker ${kind}`, { name, output: output.substring(0, 500) });
      return { success: false, output };
    }
  }

  async getContainerLogs(containerName: string, since?: string, tail?: number): Promise<DockerLogs> {
    try {
      this.logger.debug('Getting container logs', { containerName, since, tail });

      let cmd = `docker logs ${containerName}`;
      if (since) {
        cmd += ` --since "${since}"`;
      }
      if (tail) {
        cmd += ` --tail ${tail}`;
      }
      cmd += ' --timestamps';

      const { stdout } = await execAsync(cmd);
      const entries = this.parseDockerLogs(stdout, containerName);

      return {
        entries,
        hasMore: tail ? entries.length >= tail : false,
        nextSince: entries.length > 0 ? entries[entries.length - 1].timestamp : undefined,
      };
    } catch (error) {
      this.logger.error('Failed to get container logs', error instanceof Error ? error : undefined, {
        containerName,
        since,
        tail,
      });

      return {
        entries: [],
        hasMore: false,
      };
    }
  }

  async streamContainerLogs(
    containerName: string,
    callback: (log: DockerLogs['entries'][0]) => void,
  ): Promise<{ stop: () => void }> {
    this.logger.info('Starting container log stream', { containerName });

    const { spawn } = await import('child_process');
    const dockerProcess = spawn('docker', ['logs', '-f', '--timestamps', containerName]);

    let stopped = false;

    dockerProcess.stdout?.on('data', (data: Buffer) => {
      if (stopped) return;

      const logs = this.parseDockerLogs(data.toString(), containerName);
      logs.forEach(callback);
    });

    dockerProcess.stderr?.on('data', (data: Buffer) => {
      if (stopped) return;

      const logs = this.parseDockerLogs(data.toString(), containerName);
      logs.forEach(callback);
    });

    dockerProcess.on('error', (error) => {
      this.logger.error('Docker log stream error', error, { containerName });
    });

    dockerProcess.on('exit', (code) => {
      this.logger.info('Docker log stream ended', { containerName, code });
    });

    return {
      stop: () => {
        stopped = true;
        dockerProcess.kill();
        this.logger.info('Docker log stream stopped', { containerName });
      },
    };
  }

  async composeLogs(projectPath: string, projectName: string, options?: { tail?: number }): Promise<DockerLogs> {
    const tail = options?.tail ?? 200;
    // A deployment that never reached `compose up` has no runtime directory.
    // That is "no containers yet", not an error: spawning with a missing cwd
    // failed with a misleading ENOENT for `docker` itself (#618).
    if (!existsSync(join(projectPath, 'docker-compose.yml'))) {
      this.logger.debug('No compose project on disk; no container logs', { projectPath, projectName });
      return { entries: [], hasMore: false };
    }
    try {
      this.logger.debug('Getting compose project logs', { projectPath, projectName, tail });
      const composeFile = join(projectPath, 'docker-compose.yml');
      const { stdout } = await execFileAsync(
        'docker',
        ['compose', '-f', composeFile, '-p', projectName, 'logs', '--no-color', '--timestamps', '--tail', String(tail)],
        { cwd: projectPath, maxBuffer: 16 * 1024 * 1024, env: appComposeEnv() },
      );
      return { entries: parseComposeLogs(stdout), hasMore: false };
    } catch (error) {
      // Honest empty snapshot on any failure (project down, no daemon, etc.) —
      // never fabricate log data.
      this.logger.error('Failed to get compose project logs', error instanceof Error ? error : undefined, {
        projectPath,
        projectName,
      });
      return { entries: [], hasMore: false };
    }
  }

  async streamComposeLogs(
    projectPath: string,
    projectName: string,
    callback: (log: DockerLogs['entries'][0]) => void,
  ): Promise<{ stop: () => void }> {
    this.logger.info('Starting compose log stream', { projectPath, projectName });
    const composeFile = join(projectPath, 'docker-compose.yml');
    const { spawn } = await import('child_process');
    // `--tail 0`: the snapshot endpoint already serves history, so the live
    // stream only carries new lines (no duplicate flood on connect).
    const proc = spawn(
      'docker',
      ['compose', '-f', composeFile, '-p', projectName, 'logs', '-f', '--no-color', '--timestamps', '--tail', '0'],
      { cwd: projectPath, env: appComposeEnv() },
    );

    let stopped = false;
    const onData = (data: Buffer) => {
      if (stopped) return;
      parseComposeLogs(data.toString()).forEach(callback);
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    proc.on('error', (error) => {
      this.logger.error('Compose log stream error', error, { projectName });
    });
    proc.on('exit', (code) => {
      this.logger.info('Compose log stream ended', { projectName, code });
    });

    return {
      stop: () => {
        stopped = true;
        proc.kill();
        this.logger.info('Compose log stream stopped', { projectName });
      },
    };
  }

  async healthCheck(): Promise<ServiceHealth> {
    try {
      const info = await this.getDockerInfo();
      this.lastHealthCheck = new Date();

      return {
        healthy: info.available,
        lastCheck: this.lastHealthCheck,
        error: info.error,
      };
    } catch (error) {
      this.lastHealthCheck = new Date();
      const errorMessage = error instanceof Error ? error.message : String(error);

      return {
        healthy: false,
        lastCheck: this.lastHealthCheck,
        error: errorMessage,
      };
    }
  }

  // Helper methods
  private normalizeContainerState(state: string): ComposeService['state'] {
    const lowercaseState = state.toLowerCase();

    if (lowercaseState.includes('running')) return 'running';
    if (lowercaseState.includes('stopped') || lowercaseState.includes('exited')) return 'stopped';
    if (lowercaseState.includes('restarting')) return 'restarting';
    if (lowercaseState.includes('dead')) return 'dead';
    if (lowercaseState.includes('created')) return 'created';
    if (lowercaseState.includes('paused')) return 'paused';

    return 'exited'; // Default fallback
  }

  private parsePortMappings(
    publishers: Array<{ PublishedPort?: number; TargetPort?: number; [key: string]: unknown }>,
  ): string[] {
    return publishers
      .map((pub) => {
        if (pub.PublishedPort && pub.TargetPort) {
          return `${pub.PublishedPort}:${pub.TargetPort}`;
        }
        return String(pub);
      })
      .filter(Boolean);
  }

  private parseDockerLogs(logOutput: string, serviceName: string): DockerLogs['entries'] {
    const lines = logOutput.split('\n').filter((line) => line.trim());
    const entries: DockerLogs['entries'] = [];

    for (const line of lines) {
      // Docker log format: 2023-12-15T10:30:00.123456789Z message
      const timestampMatch = line.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z)\s+(.*)$/);

      if (timestampMatch) {
        const [, timestamp, message] = timestampMatch;
        const level = this.detectLogLevel(message);

        entries.push({
          timestamp,
          service: serviceName,
          level,
          message: message.trim(),
        });
      } else {
        // Fallback for lines without timestamps
        entries.push({
          timestamp: new Date().toISOString(),
          service: serviceName,
          level: 'info',
          message: line.trim(),
        });
      }
    }

    return entries;
  }

  private detectLogLevel(message: string): 'info' | 'warn' | 'error' | 'debug' {
    return detectLogLevel(message);
  }
}

/** Heuristic log-level classification from a message body (shared by both parsers). */
function detectLogLevel(message: string): DockerLogs['entries'][0]['level'] {
  const lowerMessage = message.toLowerCase();

  if (lowerMessage.includes('error') || lowerMessage.includes('fatal') || lowerMessage.includes('critical')) {
    return 'error';
  }
  if (lowerMessage.includes('warn') || lowerMessage.includes('warning')) {
    return 'warn';
  }
  if (lowerMessage.includes('debug') || lowerMessage.includes('trace')) {
    return 'debug';
  }

  return 'info';
}

// A `docker logs --timestamps` line: RFC3339Nano timestamp then the message.
const LOG_TIMESTAMP_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z)\s+(.*)$/;
// A `docker compose logs` line prefixes each line with `<service>-<replica>  | `.
const COMPOSE_PREFIX_RE = /^([^|]+?)\s*\|\s?(.*)$/;

/**
 * Parse `docker compose logs --timestamps` output into structured entries.
 *
 * Each line looks like `gitea-1  | 2024-01-01T00:00:00.000000000Z message`: a
 * service prefix (service name + replica index), then a docker-logs line. The
 * service label drops the `-<n>` replica suffix so multi-service apps (e.g.
 * Postiz) are grouped by compose service. Entries are timestamp-sorted so the
 * merged multi-service view reads chronologically. Exported for unit testing.
 */
export function parseComposeLogs(output: string): DockerLogs['entries'] {
  const entries: DockerLogs['entries'] = [];

  for (const raw of output.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line.trim()) continue;

    const prefixed = line.match(COMPOSE_PREFIX_RE);
    // Lines without a `service |` prefix (e.g. compose's own "Attaching to …"
    // notices) are labelled `system` rather than dropped or misattributed.
    const service = prefixed ? prefixed[1].trim().replace(/-\d+$/, '') : 'system';
    const rest = prefixed ? prefixed[2] : line;

    const tsMatch = rest.match(LOG_TIMESTAMP_RE);
    if (tsMatch) {
      const [, timestamp, message] = tsMatch;
      entries.push({ timestamp, service, level: detectLogLevel(message), message: message.trim() });
    } else {
      // No docker timestamp (rare: a notice line) — keep the text, stamp now.
      entries.push({ timestamp: new Date().toISOString(), service, level: detectLogLevel(rest), message: rest.trim() });
    }
  }

  entries.sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0));
  return entries;
}

/**
 * Mock Docker service implementation for when Docker is unavailable
 */
/**
 * Mock Docker service that simulates a working Docker engine. Used for
 * development and tests so the deployment lifecycle converges to real terminal
 * states without an actual Docker daemon. Reports itself as available so the
 * lifecycle executor exercises the same success/failure paths as production.
 */
export class MockDockerService implements DockerService {
  private logger = getLogger().child({ service: 'MockDockerService' });

  /**
   * Every `composeUp` call this instance has received, in order — so a test
   * can assert on what was actually requested rather than merely that the
   * call resolved. A Mock that accepted `services`/`wait` and ignored them
   * would let a suite go green over a restore that started the wrong
   * containers (plan.md's "Known trap", Constitution IV).
   */
  readonly composeUpCalls: Array<{
    projectName: string;
    services?: string[];
    wait?: boolean;
    timeoutMs?: number;
    forceRecreate?: boolean;
  }> = [];
  /**
   * Networks that exist, and the containers referencing them, for the
   * network-migration paths. An entry may also carry the DNS names Docker
   * records for it on that network (`networkEndpoints`).
   */
  readonly existingNetworks = new Map<
    string,
    Array<
      NetworkContainer &
        Partial<
          Pick<NetworkEndpoint, 'hostname' | 'domainname' | 'aliases' | 'dnsNames' | 'ipv4Address' | 'deploymentLabel'>
        >
    >
  >();
  /** Every network `createNetwork` created, in order. */
  readonly createdNetworks: Array<{ name: string; spec: NetworkCreateSpec }> = [];
  /** Make `networkExists` / `containersOnNetwork` / `createNetwork` fail, as when the daemon cannot be asked. */
  failNetworkChecks = false;
  /** Make only `networkEndpoints` fail (the listing still answers). */
  failEndpointInspect = false;
  /**
   * Platform-container network attachments (spec 012): container → networks.
   * A container absent from the map does not exist (`containerNetworks` → null).
   */
  readonly containerAttachments = new Map<string, Set<string>>();
  /** Every connect/disconnect, in order. */
  readonly networkAttachCalls: Array<{ op: 'connect' | 'disconnect'; network: string; container: string }> = [];
  /** `--alias` names a connect asked for, keyed `<container>@<network>` (hola#660). */
  readonly attachAliases = new Map<string, string[]>();
  /** Make a connect/disconnect fail for a (network, container) pair. */
  failAttach?: (op: 'connect' | 'disconnect', network: string, container: string) => boolean;

  /**
   * Every app-directed lifecycle call, in order, with the project DIRECTORY —
   * the one thing a test needs to find the `runtime/.env` the real Compose would
   * auto-load, which is the only path by which an app's own env now reaches
   * Compose (F01). Deliberately NOT a recorded child environment: the child env
   * is built inside `RealDockerService` (`appComposeEnv`), so having the Mock
   * synthesize one would assert the Mock's copy of production rather than
   * production — the very divergence the plan's "Known trap" warns about. The
   * real child environment is observed end-to-end in
   * `__tests__/docker/compose-env.test.ts`.
   */
  readonly composeCalls: Array<{
    command: 'pull' | 'up' | 'down' | 'restart' | 'exec';
    projectPath: string;
    projectName: string;
    /** The SELECTED profiles (`COMPOSE_PROFILES`), whichever form the caller passed. */
    profiles?: string[];
    /** Every profile the caller said the manifest declares (#702); absent for a bare array. */
    declaredProfiles?: string[];
  }> = [];

  async getDockerInfo(): Promise<DockerInfo> {
    return { available: true, version: 'mock', serverVersion: 'mock', apiVersion: 'mock' };
  }

  async checkDockerAvailability(): Promise<boolean> {
    return true;
  }

  async composePull(
    projectPath: string,
    projectName: string,
    registryAuth?: PullCredentials[],
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string }> {
    this.logger.debug('Mock compose pull', {
      projectPath,
      projectName,
      authenticated: Boolean(registryAuth?.length),
      profiles,
    });
    this.composeCalls.push({ command: 'pull', projectPath, projectName, ...mockProfileRecord(profiles) });
    return { success: true, output: `[mock] Project ${projectName} images pulled` };
  }

  async composeUp(
    projectPath: string,
    projectName: string,
    registryAuth?: PullCredentials[],
    profiles?: ComposeProfiles,
    options?: { services?: string[]; wait?: boolean; timeoutMs?: number; forceRecreate?: boolean },
  ): Promise<{ success: boolean; output: string }> {
    this.logger.debug('Mock compose up', {
      projectPath,
      projectName,
      authenticated: Boolean(registryAuth?.length),
      profiles,
      services: options?.services,
      wait: options?.wait,
    });
    this.composeUpCalls.push({
      projectName,
      services: options?.services,
      wait: options?.wait,
      timeoutMs: options?.timeoutMs,
      forceRecreate: options?.forceRecreate,
    });
    // A forced recreate moves the project's RUNNING containers off any network they were on; an
    // exited holder stands for an orphan (a service the release no longer has), which Compose
    // does not touch.
    if (options?.forceRecreate) {
      for (const [net, holders] of this.existingNetworks) {
        this.existingNetworks.set(
          net,
          holders.filter((h) => !(h.project === projectName && h.state !== 'exited')),
        );
      }
    }
    this.composeCalls.push({ command: 'up', projectPath, projectName, ...mockProfileRecord(profiles) });
    return { success: true, output: `[mock] Project ${projectName} created and started` };
  }

  async composeDown(
    projectPath: string,
    projectName: string,
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string }> {
    this.logger.debug('Mock compose down', { projectPath, projectName, profiles });
    this.composeCalls.push({ command: 'down', projectPath, projectName, ...mockProfileRecord(profiles) });
    return { success: true, output: `[mock] Project ${projectName} stopped and removed` };
  }

  /**
   * No Docker, so nothing to resolve: an empty, successful document.
   *
   * Deliberately NOT a re-implementation of Compose's interpolation over the
   * on-disk file. A Mock that resolved the document itself would let the
   * containment gate assert the Mock's idea of Compose rather than Compose,
   * which is the divergence that makes a mocked security check worthless. Mock
   * mode creates no containers, so there is nothing to contain; the gate's real
   * behaviour is covered by unit tests over the pure functions in
   * `compose-resolved-guard.ts` and by a stub that returns a resolved document.
   */
  async composeConfig(
    projectPath: string,
    projectName: string,
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string; config?: unknown }> {
    this.logger.debug('Mock compose config', { projectPath, projectName, profiles });
    return { success: true, output: `[mock] Project ${projectName} configuration resolved`, config: { services: {} } };
  }

  /** Containers `composeHealth` reports per project; unset projects report one running `app`. */
  readonly healthByProject = new Map<string, ComposeHealthContainer[]>();
  /** Make `composeHealth` throw, as when the daemon cannot be asked. */
  failHealthChecks = false;
  /** Every `removeImage` call, in order. */
  readonly removedImages: string[] = [];

  async composeHealth(projectName: string): Promise<ComposeHealthContainer[]> {
    if (this.failHealthChecks) throw new Error('Cannot connect to the Docker daemon (mock)');
    return this.healthByProject.get(projectName) ?? [{ name: 'app', state: 'running', status: 'Up (mock)' }];
  }

  /** Containers `stoppingContainers` reports per project (#849); none by default. */
  readonly stoppingByProject = new Map<string, StoppingContainer[]>();
  /** Make `stoppingContainers` throw, as when the event log cannot be read. */
  failStoppingQuery = false;
  /** Every `stoppingContainers` call, in order. */
  readonly stoppingQueries: Array<{ projectName: string; since: Date }> = [];

  async stoppingContainers(projectName: string, since: Date): Promise<StoppingContainer[]> {
    this.stoppingQueries.push({ projectName, since });
    if (this.failStoppingQuery) throw new Error('Cannot read the Docker event log (mock)');
    return [...(this.stoppingByProject.get(projectName) ?? [])];
  }

  async removeImage(ref: string): Promise<{ success: boolean; output: string }> {
    this.removedImages.push(ref);
    return { success: true, output: `[mock] removed ${ref}` };
  }

  async composePs(_projectPath: string, projectName: string): Promise<ComposeProject> {
    // The same containers `composeHealth` reports, when a test set them: the two
    // views of one project must agree (a job compares them, #849).
    const health = this.healthByProject.get(projectName);
    if (health) {
      return {
        name: projectName,
        services: health.map((c) => ({
          name: c.name,
          ...(c.id ? { id: c.id } : {}),
          state: c.state,
          status: c.status,
          image: 'mock:latest',
          ports: [],
        })),
        configFiles: [],
      };
    }
    return {
      name: projectName,
      services: [{ name: 'app', state: 'running', status: 'Up (mock)', image: 'mock:latest', ports: [] }],
      configFiles: [],
    };
  }

  async composeRestart(
    projectPath: string,
    projectName: string,
    serviceName?: string,
    profiles?: ComposeProfiles,
  ): Promise<{ success: boolean; output: string }> {
    this.logger.debug('Mock compose restart', { projectPath, projectName, serviceName, profiles });
    this.composeCalls.push({ command: 'restart', projectPath, projectName, ...mockProfileRecord(profiles) });
    return { success: true, output: `[mock] Project ${projectName} restarted` };
  }

  /**
   * Every `composeExec` call, in order, WITH its full argv and stdin `input`:
   * a test asserting the joining credential travelled only on stdin needs both
   * sides (spec 010, SC-007).
   */
  readonly composeExecCalls: Array<{
    projectName: string;
    service: string;
    command: string[];
    input?: string;
    quiet?: boolean;
    user?: string;
    timeoutMs?: number;
  }> = [];
  /** Optional scripted exec result; return undefined to fall through to the default success. */
  execHandler?: (call: {
    service: string;
    command: string[];
    input?: string;
  }) => { success: boolean; output: string } | undefined;
  /** Order-preserving log of the spec 010 removal calls. */
  readonly removalCalls: Array<{
    kind: 'service' | 'container' | 'volume' | 'network';
    name: string;
    projectName?: string;
  }> = [];
  /** Optional failure injection for removals, by kind. */
  failRemoval?: (kind: 'service' | 'container' | 'volume' | 'network', name: string) => boolean;

  async composeExec(
    projectPath: string,
    projectName: string,
    service: string,
    command: string[],
    opts?: ComposeExecOptions,
  ): Promise<{ success: boolean; output: string }> {
    // Never log argv/input here: a Mock that logged what Real must not would hide a leak.
    this.logger.debug('Mock compose exec', { projectName, service, quiet: opts?.quiet });
    this.composeCalls.push({ command: 'exec', projectPath, projectName, ...mockProfileRecord(opts?.profiles) });
    this.composeExecCalls.push({
      projectName,
      service,
      command,
      input: opts?.input,
      quiet: opts?.quiet,
      user: opts?.user,
      timeoutMs: opts?.timeoutMs,
    });
    const scripted = this.execHandler?.({ service, command, input: opts?.input });
    if (scripted) return scripted;
    return { success: true, output: `[mock] exec ${service}: ${command.join(' ')}` };
  }

  async composeRemoveService(
    _projectPath: string,
    projectName: string,
    service: string,
  ): Promise<{ success: boolean; output: string }> {
    this.removalCalls.push({ kind: 'service', name: service, projectName });
    if (this.failRemoval?.('service', service)) return { success: false, output: '[mock] rm failed' };
    return { success: true, output: `[mock] removed ${service}` };
  }

  async removeServiceContainers(projectName: string, service: string): Promise<{ success: boolean; output: string }> {
    this.removalCalls.push({ kind: 'container', name: service, projectName });
    if (this.failRemoval?.('container', service)) return { success: false, output: '[mock] docker rm failed' };
    return { success: true, output: `[mock] removed the containers of ${service}` };
  }

  async removeVolume(name: string): Promise<{ success: boolean; output: string }> {
    this.removalCalls.push({ kind: 'volume', name });
    if (this.failRemoval?.('volume', name)) return { success: false, output: '[mock] volume rm failed' };
    return { success: true, output: `[mock] removed volume ${name}` };
  }

  async removeNetwork(name: string): Promise<{ success: boolean; output: string }> {
    this.removalCalls.push({ kind: 'network', name });
    if (this.failRemoval?.('network', name)) return { success: false, output: '[mock] network rm failed' };
    this.existingNetworks.delete(name);
    return { success: true, output: `[mock] removed network ${name}` };
  }

  async createNetwork(
    name: string,
    spec: NetworkCreateSpec,
  ): Promise<{ success: boolean; output: string; existed: boolean }> {
    if (this.failNetworkChecks) return { success: false, output: '[mock] docker unavailable', existed: false };
    if (this.existingNetworks.has(name))
      return { success: true, output: `[mock] network ${name} already exists`, existed: true };
    this.createdNetworks.push({ name, spec });
    this.existingNetworks.set(name, []);
    return { success: true, output: `[mock] created network ${name}`, existed: false };
  }

  async networkExists(name: string): Promise<boolean> {
    if (this.failNetworkChecks) throw new Error('[mock] docker unavailable');
    return this.existingNetworks.has(name);
  }

  async containersOnNetwork(name: string): Promise<NetworkContainer[]> {
    if (this.failNetworkChecks) throw new Error('[mock] docker unavailable');
    return this.existingNetworks.get(name) ?? [];
  }

  /**
   * The `existingNetworks` entries with their DNS names. An entry that does
   * not set them gets what Docker gives a Compose container: its name and its
   * service as aliases, those plus the short id as DNS names, and the short id
   * as hostname.
   */
  async networkEndpoints(name: string): Promise<NetworkEndpoint[]> {
    if (this.failNetworkChecks || this.failEndpointInspect) throw new Error('[mock] docker unavailable');
    return (this.existingNetworks.get(name) ?? []).map((c) => {
      const shortId = c.id.slice(0, 12);
      const aliases = c.aliases ?? [c.name, c.service].filter(Boolean);
      return {
        id: c.id,
        name: c.name,
        project: c.project,
        service: c.service,
        state: c.state,
        hostname: c.hostname ?? shortId,
        domainname: c.domainname ?? '',
        aliases,
        dnsNames: c.dnsNames ?? [...aliases, shortId, ...(c.hostname ? [c.hostname] : [])],
        // Unlike the names above, an address is never invented: an entry that
        // sets none has none, exactly as a container with no IPv4 does.
        ipv4Address: c.ipv4Address ?? '',
        deploymentLabel: c.deploymentLabel ?? '',
      };
    });
  }

  async connectNetwork(
    network: string,
    container: string,
    aliases: string[] = [],
  ): Promise<{ success: boolean; output: string }> {
    this.networkAttachCalls.push({ op: 'connect', network, container });
    if (this.failAttach?.('connect', network, container)) return { success: false, output: '[mock] connect failed' };
    if (aliases.length) this.attachAliases.set(`${container}@${network}`, [...aliases]);
    const set = this.containerAttachments.get(container) ?? new Set<string>();
    set.add(network);
    this.containerAttachments.set(container, set);
    return { success: true, output: `[mock] connected ${container} to ${network}` };
  }

  async disconnectNetwork(network: string, container: string): Promise<{ success: boolean; output: string }> {
    this.networkAttachCalls.push({ op: 'disconnect', network, container });
    if (this.failAttach?.('disconnect', network, container))
      return { success: false, output: '[mock] disconnect failed' };
    this.containerAttachments.get(container)?.delete(network);
    return { success: true, output: `[mock] disconnected ${container} from ${network}` };
  }

  async containerNetworks(container: string): Promise<string[] | null> {
    if (this.failNetworkChecks) throw new Error('[mock] docker unavailable');
    const set = this.containerAttachments.get(container);
    return set ? [...set] : null;
  }

  /** What `runEphemeral` answers (a passing `--validate-only` by default), and every run it was asked for. */
  ephemeralResult: { exitCode: number; lastLine: string } = { exitCode: 0, lastLine: 'Configuration is valid!' };
  readonly ephemeralRuns: RunEphemeralOptions[] = [];
  /** Sets what `runEphemeral` does instead of answering `ephemeralResult` (tests that need to look at disk at that moment). */
  onEphemeral?: (
    options: RunEphemeralOptions,
  ) => Promise<{ exitCode: number; lastLine: string } | undefined> | { exitCode: number; lastLine: string } | undefined;
  /** The IPv4 subnets per network (`networkSubnets`); a network absent from the map is unknown. */
  readonly networkSubnetList = new Map<string, string[]>();
  /** Containers `stopContainer` stopped and `startContainer` has not restarted. */
  readonly stoppedContainers = new Set<string>();
  /** Every stop and start, in order. */
  readonly containerOps: Array<{ op: 'stop' | 'start'; container: string }> = [];
  /** Make a stop or a start fail for a container. */
  failContainerOp?: (op: 'stop' | 'start', container: string) => boolean;

  async networkSubnets(name: string): Promise<string[]> {
    if (this.failNetworkChecks) throw new Error('[mock] docker unavailable');
    const subnets = this.networkSubnetList.get(name);
    if (!subnets) throw new Error(`[mock] no such network: ${name}`);
    return [...subnets].sort();
  }

  async runEphemeral(options: RunEphemeralOptions): Promise<{ exitCode: number; lastLine: string }> {
    this.ephemeralRuns.push(options);
    const custom = await this.onEphemeral?.(options);
    return custom ?? this.ephemeralResult;
  }

  async stopContainer(container: string): Promise<{ success: boolean; output: string }> {
    this.containerOps.push({ op: 'stop', container });
    if (this.failContainerOp?.('stop', container)) return { success: false, output: '[mock] stop failed' };
    this.stoppedContainers.add(container);
    return { success: true, output: `[mock] stopped ${container}` };
  }

  async startContainer(container: string): Promise<{ success: boolean; output: string }> {
    this.containerOps.push({ op: 'start', container });
    if (this.failContainerOp?.('start', container)) return { success: false, output: '[mock] start failed' };
    this.stoppedContainers.delete(container);
    return { success: true, output: `[mock] started ${container}` };
  }

  /** Containers that do not exist (`containerRunState` answers `absent`). */
  readonly absentContainers = new Set<string>();
  /** Log lines a test wants a container to have; a container absent from the map gets one fixed line. */
  readonly containerLogMessages = new Map<string, string[]>();

  /** A container is running unless `stopContainer` stopped it (or a test added it to `stoppedContainers`). */
  async containerRunState(container: string): Promise<'running' | 'stopped' | 'absent'> {
    if (this.absentContainers.has(container)) return 'absent';
    return this.stoppedContainers.has(container) ? 'stopped' : 'running';
  }

  async getContainerLogs(containerName: string, _since?: string, tail?: number): Promise<DockerLogs> {
    const planted = this.containerLogMessages.get(containerName);
    if (planted) {
      const kept = tail ? planted.slice(-tail) : planted;
      return {
        entries: kept.map((message, i) => ({
          timestamp: new Date(Date.UTC(2026, 0, 1) + i).toISOString(),
          service: containerName,
          level: 'info' as const,
          message,
        })),
        hasMore: tail ? planted.length >= tail : false,
      };
    }
    return {
      entries: [
        {
          timestamp: new Date().toISOString(),
          service: containerName,
          level: 'info',
          message: '[mock] container log line',
        },
      ],
      hasMore: false,
    };
  }

  async streamContainerLogs(
    containerName: string,
    callback: (log: DockerLogs['entries'][0]) => void,
  ): Promise<{ stop: () => void }> {
    callback({
      timestamp: new Date().toISOString(),
      service: containerName,
      level: 'info',
      message: '[mock] streaming log line',
    });
    return { stop: () => {} };
  }

  // No real containers in mock mode: return an honest empty snapshot / no-op
  // stream rather than fabricating app output (see #166/#167).
  async composeLogs(): Promise<DockerLogs> {
    return { entries: [], hasMore: false };
  }

  async streamComposeLogs(): Promise<{ stop: () => void }> {
    return { stop: () => {} };
  }

  async healthCheck(): Promise<ServiceHealth> {
    return { healthy: true, lastCheck: new Date() };
  }
}
