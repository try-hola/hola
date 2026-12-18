/**
 * The MCP gateway service (spec 002, slice 03; contracts/gateway-config.md § Apply protocol).
 *
 * One single-flight loop turns "what the gateway should serve" into a confirmed configuration:
 * render → candidate → validate (the pinned image, as the gateway's own uid and groups) → raise the
 * withdrawal barrier when a profile's reach narrows → atomic write → confirm over the admin socket
 * → lower the barrier → retain credential files → persist the generation. Everything it reads is
 * persistent (deployments, the target ledger, profiles); nothing is reconstructed from rendered
 * bytes. The gateway is never on the app lifecycle's critical path (FR-037): every public method
 * returns without throwing.
 */
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

import type { McpGatewayStatus, McpTargetStatus } from '@hola/shared';

import { getLogger } from '../../../lib/logger';
import type { McpGatewayAdmin } from './admin-client';
import type { McpDesiredTargets } from './desired';
import { narrowedProfiles, reachOf, renderGatewayConfig, type McpReachMap } from './render';
import {
  MCP_ADAPTER_PORT,
  MCP_GATEWAY_GID,
  MCP_GATEWAY_GROUP_GID,
  MCP_GATEWAY_UID,
  type McpApplyReason,
  type McpGatewayControl,
  type McpRenderInput,
  type McpRuntime,
} from './types';
import { readPlatformAddress } from './platform-address';

type ProviderReason = NonNullable<McpGatewayStatus['reason']>;

export interface McpGatewayTimings {
  /** Interval between admin polls while confirming. */
  confirmPollMs: number;
  /** How long one apply waits for confirmation (5 s). */
  confirmBoundMs: number;
  /** First retry delay (1 s); doubles up to `retryMaxMs`. */
  retryInitialMs: number;
  retryMaxMs: number;
  /** How long `withdrawDeployment` waits before giving up quietly (10 s). */
  withdrawBoundMs: number;
}

export const MCP_GATEWAY_TIMINGS: McpGatewayTimings = {
  confirmPollMs: 100,
  confirmBoundMs: 5000,
  retryInitialMs: 1000,
  retryMaxMs: 60_000,
  withdrawBoundMs: 10_000,
};

export interface McpGatewayOptions {
  /** The pinned agentgateway image reference (used for `--validate-only`). */
  image: string;
  /** Named volumes the validation run mounts read-only. */
  volumes: { gateway: string; secrets: string };
  /** The gateway container's name (stopped and started as the last resort). */
  container: string;
  /** The platform network (`hola`). */
  network: string;
  /** The adapter's container and Compose service, read for its address on `network`. */
  adapter: { container: string; service: string };
  limits: { rateLimitPerMinute: number; responseIdleTimeoutSeconds: number };
  timings?: Partial<McpGatewayTimings>;
  /** Injected in tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  /** The RFC 9728 document, when OAuth is provisioned; absent → no metadata route. */
  prm?: () => McpRenderInput['prm'];
}

/** What the operator-facing parts call on top of the runtime's control surface. */
export interface McpGatewayService extends McpGatewayControl {
  /** Resolves when no apply or retry is pending. */
  whenSettled(): Promise<void>;
  /** The route state the routing side reports (T153); shown in the status. */
  setRoute(route: { state: 'emitted' | 'withheld'; reason?: string }): void;
}

type Outcome = 'applied' | 'unchanged' | 'retry' | 'failed';

const STATE_VERSION = 1;
const GENERATION_MARKER = /hola-mcp-g(\d+)/;

/** A short, single-line, address-free, token-free rendering of an error line for the status. */
export function sanitizeGatewayError(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/hola_mcp_[a-z2-7]{12}_[A-Za-z0-9_-]{20,}/g, '<token>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

export class RealMcpGatewayService implements McpGatewayService {
  private readonly logger = getLogger().child({ service: 'McpGatewayService' });
  private readonly timings: McpGatewayTimings;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;

  private desiredGeneration = 0;
  private appliedGeneration = 0;
  private appliedHash: string | undefined;
  private appliedReach: McpReachMap | undefined;
  private appliedTargetIds = new Set<string>();
  private lastGood: string | undefined;
  private lastError: string | undefined;
  private degraded: ProviderReason | undefined;
  private disabled: ProviderReason | undefined;
  private unconfirmed = false;
  private stoppedFailClosed = false;
  private bootBarrierFailed = false;
  private lastStatuses: McpTargetStatus[] = [];
  private attempt: { hash: string; generation: number } | undefined;
  private barrierRaisedGeneration = 0;
  private lastAttemptGeneration = 0;
  private route: { state: 'emitted' | 'withheld'; reason?: string } = { state: 'withheld', reason: 'not-evaluated' };

  private readonly excluded = new Set<string>();
  private stopped = false;
  private wanted = false;
  private running: Promise<void> | undefined;
  private retryDelay = 0;
  private completedPasses = 0;
  private waiters: Array<{ target: number; resolve: () => void }> = [];
  private firstPass: Promise<void> | undefined;
  /** Masks this pass's upstream secrets in anything shown; reset after every pass. */
  private redact: (text: string) => string = (t) => t;

  constructor(
    private readonly rt: McpRuntime,
    private readonly admin: McpGatewayAdmin,
    private readonly options: McpGatewayOptions,
  ) {
    this.timings = { ...MCP_GATEWAY_TIMINGS, ...options.timings };
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? (() => new Date());
  }

  // --- McpGatewayControl -------------------------------------------------

  /** Boot step 2: continue the generation numbering past anything on disk, and bar every profile until it confirms. */
  async beginBoot(): Promise<void> {
    // The ledger is read first: nothing may consent to an endpoint (or be re-minted) before it is.
    await this.rt.targetLedger?.reload().catch((error) => this.logger.warn('Could not read the MCP target ledger', { error: error instanceof Error ? error.message : String(error) }));
    let generation = 0;
    try {
      const text = await this.rt.files.read(this.rt.paths.gatewayState);
      const parsed = text ? (JSON.parse(text) as { desiredGeneration?: unknown }) : undefined;
      if (typeof parsed?.desiredGeneration === 'number' && Number.isInteger(parsed.desiredGeneration)) generation = parsed.desiredGeneration;
    } catch {
      // An unreadable state file starts the numbering from what the config file says.
    }
    try {
      const config = await this.rt.files.read(this.rt.paths.gatewayConfig);
      const marker = config ? GENERATION_MARKER.exec(config) : null;
      if (marker) generation = Math.max(generation, Number(marker[1]));
    } catch {
      // Same: only the persisted number is known.
    }
    this.desiredGeneration = generation;
    try {
      await this.rt.adapterStore.barAll(generation + 1);
    } catch (error) {
      this.bootBarrierFailed = true;
      this.logger.warn('Could not bar every MCP profile at start-up; the first apply raises the barrier again', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Boot step 4: the first apply. Resolves after it has been tried once; retries continue in the background. */
  async start(): Promise<void> {
    this.stopped = false;
    this.wanted = true;
    this.firstPass = new Promise<void>((resolve) => {
      this.waiters.push({ target: this.completedPasses + 1, resolve });
    });
    this.kick();
    await this.firstPass;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wanted = false;
    this.release(true);
  }

  requestApply(reason: McpApplyReason): void {
    void reason;
    if (this.stopped) return;
    this.wanted = true;
    this.kick();
  }

  async withdrawDeployment(deploymentId: string): Promise<void> {
    try {
      this.excluded.add(deploymentId);
      if (this.stopped) return;
      // A pass already running may have read the deployments before the exclusion: wait for the next one.
      const target = this.completedPasses + (this.running ? 2 : 1);
      const done = new Promise<void>((resolve) => this.waiters.push({ target, resolve }));
      this.wanted = true;
      this.kick();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const bound = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.timings.withdrawBoundMs);
      });
      await Promise.race([done, bound]);
      if (timer) clearTimeout(timer);
    } catch (error) {
      this.logger.warn('Could not withdraw a deployment from the MCP gateway', { deploymentId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  include(deploymentId: string): void {
    if (this.excluded.delete(deploymentId)) this.requestApply('attachment');
  }

  status(): McpGatewayStatus {
    const barred = this.rt.adapterStore.current().barred;
    const since = barred.map((b) => b.since).sort()[0];
    const state: McpGatewayStatus['state'] = this.disabled ? 'disabled' : this.degraded ? 'degraded' : this.appliedGeneration > 0 ? 'healthy' : 'starting';
    const reason = this.disabled ?? this.degraded;
    return {
      state,
      ...(reason ? { reason } : {}),
      desiredGeneration: this.desiredGeneration,
      appliedGeneration: this.appliedGeneration,
      ...(this.lastGood ? { lastGood: this.lastGood } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
      barrier: { profiles: new Set(barred.map((b) => b.profile)).size, ...(since ? { since } : {}) },
      route: this.route.state,
      ...(this.route.reason ? { routeReason: this.route.reason } : {}),
      limits: { ...this.options.limits },
      concurrencyBound: 'none',
      toolNames: 'not-observed',
      targets: this.lastStatuses.map((t) =>
        this.unconfirmed && t.state === 'active' && !this.appliedTargetIds.has(t.targetId) ? { ...t, state: 'degraded' as const, reason: 'apply-unconfirmed' as const } : t,
      ),
    };
  }

  // --- McpGatewayService -------------------------------------------------

  async whenSettled(): Promise<void> {
    while (this.running) await this.running;
  }

  setRoute(route: { state: 'emitted' | 'withheld'; reason?: string }): void {
    this.route = route;
  }

  // --- the loop ----------------------------------------------------------

  private kick(): void {
    if (this.running) return;
    this.running = this.loop().finally(() => {
      this.running = undefined;
    });
  }

  private async loop(): Promise<void> {
    while (!this.stopped && this.wanted) {
      this.wanted = false;
      let outcome: Outcome;
      try {
        outcome = await this.pass();
      } catch (error) {
        outcome = 'retry';
        this.lastError = sanitizeGatewayError(error instanceof Error ? error.message : String(error));
        this.degraded ??= 'apply-unconfirmed';
        this.logger.warn('An MCP gateway pass failed', { error: this.lastError });
      }
      this.redact = (t) => t;
      this.completedPasses += 1;
      this.release(false);
      if (outcome === 'retry' && !this.stopped) {
        this.retryDelay = this.retryDelay === 0 ? this.timings.retryInitialMs : Math.min(this.retryDelay * 2, this.timings.retryMaxMs);
        await this.sleep(this.retryDelay);
        if (!this.stopped) this.wanted = true;
      } else {
        this.retryDelay = 0;
      }
    }
    this.release(this.stopped);
  }

  private release(all: boolean): void {
    const keep: typeof this.waiters = [];
    for (const w of this.waiters) {
      if (all || this.completedPasses >= w.target) w.resolve();
      else keep.push(w);
    }
    this.waiters = keep;
  }

  // --- one pass ----------------------------------------------------------

  private isLegacy(): boolean {
    const deployments = this.rt.deployments() as { networkIsolationMode?: () => string } | undefined;
    return deployments?.networkIsolationMode?.() === 'legacy';
  }

  private async pass(): Promise<Outcome> {
    if (this.isLegacy()) {
      this.disabled = 'legacy-isolation';
      return 'unchanged';
    }
    this.disabled = undefined;
    const deployments = this.rt.deployments();
    if (!deployments?.mcpDesiredTargets) return this.block('gateway-absent', 'the deployment service is not available');

    let desired: McpDesiredTargets;
    try {
      desired = await deployments.mcpDesiredTargets({ excluded: new Set(this.excluded) });
    } catch (error) {
      return this.block('gateway-absent', `could not read the desired targets: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.lastStatuses = desired.statuses;
    if (desired.redact) this.redact = desired.redact;
    // A deployment that no longer exists needs no exclusion.
    const existing = new Set(desired.deploymentIds);
    for (const id of [...this.excluded]) if (!existing.has(id)) this.excluded.delete(id);

    let profiles;
    try {
      profiles = this.rt.access ? await this.rt.access.renderProfiles() : [];
    } catch (error) {
      return this.block('access-store-unavailable', `could not read the profiles: ${error instanceof Error ? error.message : String(error)}`);
    }

    let frontCidrs: string[];
    try {
      frontCidrs = await this.rt.deps.docker.networkSubnets(this.options.network);
    } catch {
      frontCidrs = [];
    }
    if (frontCidrs.length === 0) return this.block('gateway-absent', `the subnets of ${this.options.network} could not be read`);

    const adapter = await readPlatformAddress(this.rt.deps.docker, {
      network: this.options.network,
      container: this.options.adapter.container,
      project: 'hola',
      service: this.options.adapter.service,
    });
    if (!adapter.ok) return this.block('adapter-absent', `the auth adapter's address could not be read (${adapter.reason})`);

    const prm = this.options.prm?.();
    const input: Omit<McpRenderInput, 'generation'> = {
      frontCidrs,
      adapter: { ip: adapter.ip, port: MCP_ADAPTER_PORT },
      ...(prm ? { prm } : {}),
      limits: { ...this.options.limits },
      targets: desired.targets,
      profiles,
    };
    // The hash ignores the generation (it is the one thing that always differs), so "nothing changed" is a content test.
    const hash = `sha256:${createHash('sha256').update(renderGatewayConfig({ ...input, generation: 1 })).digest('hex')}`;
    // An unconfirmed apply stays reported until a confirmation: the retry pass is not "healthy" while it runs.
    if (!this.unconfirmed) this.degraded = undefined;
    if (hash === this.appliedHash && !this.stoppedFailClosed && !this.unconfirmed) return 'unchanged';
    const started = Date.now();
    const outcome = await this.apply(input, hash);
    this.audit(outcome, hash, input, started);
    return outcome;
  }

  /** One structured line per apply: generation, hash prefix, counts, outcome, duration. No secret, token, header or address. */
  private audit(outcome: Outcome, hash: string, input: Omit<McpRenderInput, 'generation'>, started: number): void {
    this.logger.info('MCP gateway apply', {
      generation: this.lastAttemptGeneration,
      hash: hash.slice(0, 'sha256:'.length + 12),
      targets: input.targets.length,
      profiles: input.profiles.length,
      outcome: outcome === 'applied' ? 'applied' : this.degraded ?? outcome,
      durationMs: Date.now() - started,
    });
  }

  private block(reason: ProviderReason, detail: string): Outcome {
    this.degraded = reason;
    this.lastError = sanitizeGatewayError(detail);
    return 'retry';
  }

  private async apply(input: Omit<McpRenderInput, 'generation'>, hash: string): Promise<Outcome> {
    const { paths, files } = this.rt;
    // A retry of the same content keeps its generation, so a confirmation can only mean this document.
    const generation = this.attempt?.hash === hash ? this.attempt.generation : ++this.desiredGeneration;
    this.attempt = { hash, generation };
    this.lastAttemptGeneration = generation;
    const full: McpRenderInput = { ...input, generation };
    const text = renderGatewayConfig(full);
    const candidate = join(paths.gatewayDir, `.candidate-${generation}.yaml`);

    await files.ensureGroupDir(dirname(paths.gatewayConfig), 0, 0o755);
    await files.writeGroupFile(candidate, text, 0, 0o644);
    const verdict = await this.validate(generation);
    const reach = reachOf(full);
    const narrowed = narrowedProfiles(this.appliedReach, reach);
    if (verdict.exitCode !== 0) {
      await files.remove(candidate).catch(() => undefined);
      this.lastError = sanitizeGatewayError(this.redact(verdict.lastLine));
      this.attempt = undefined;
      // The current file stays, and it is WIDER than what is wanted when this candidate narrows a
      // profile: bar those profiles until a later candidate is confirmed (a later generation lowers
      // the bar), and stop the gateway if not even that can be written.
      if (narrowed.length > 0) await this.barOrStop(narrowed, generation);
      this.degraded = this.stoppedFailClosed ? 'stopped-fail-closed' : 'validate-failed';
      return 'failed';
    }
    let barrierFailed = this.bootBarrierFailed && this.barrierRaisedGeneration === 0;
    if (narrowed.length > 0 && this.barrierRaisedGeneration !== generation) {
      try {
        await this.rt.adapterStore.raiseBarrier(narrowed, generation);
        this.barrierRaisedGeneration = generation;
        barrierFailed = false;
      } catch (error) {
        barrierFailed = true;
        this.logger.warn('Could not raise the MCP withdrawal barrier', { generation, error: error instanceof Error ? error.message : String(error) });
      }
    }

    await files.writeGroupFile(paths.gatewayConfig, text, 0, 0o644);
    await files.remove(candidate).catch(() => undefined);
    if (this.stoppedFailClosed) {
      const started = await this.rt.deps.docker.startContainer(this.options.container);
      if (started.success) this.stoppedFailClosed = false;
      else this.logger.warn('Could not start the MCP gateway again', { output: sanitizeGatewayError(started.output) });
    }

    const confirmed = await this.confirm(generation);
    if (!confirmed.ok) {
      this.unconfirmed = true;
      this.lastError = sanitizeGatewayError(this.redact(confirmed.detail));
      if (barrierFailed && !this.stoppedFailClosed) {
        const stopped = await this.rt.deps.docker.stopContainer(this.options.container);
        if (stopped.success) this.stoppedFailClosed = true;
        else this.logger.warn('Could not stop the MCP gateway while failing closed', { output: sanitizeGatewayError(stopped.output) });
      }
      this.degraded = this.stoppedFailClosed ? 'stopped-fail-closed' : 'apply-unconfirmed';
      return 'retry';
    }

    try {
      await this.rt.adapterStore.lowerBarrier(generation);
    } catch (error) {
      this.degraded = 'access-store-unavailable';
      this.lastError = sanitizeGatewayError(error instanceof Error ? error.message : String(error));
      return 'retry';
    }
    this.appliedGeneration = generation;
    this.appliedHash = hash;
    this.appliedReach = reach;
    this.appliedTargetIds = new Set(input.targets.map((t) => t.targetId));
    this.unconfirmed = false;
    this.bootBarrierFailed = false;
    this.attempt = undefined;
    this.degraded = undefined;
    this.lastError = undefined;
    this.lastGood = this.now().toISOString();
    await this.rt.credentials?.retain([...this.appliedTargetIds].sort()).catch((error) => this.logger.warn('Could not clean up credential files', { error: error instanceof Error ? error.message : String(error) }));
    await this.persistState();
    return 'applied';
  }

  /** Raise the barrier for a narrowing that cannot be applied; when even that fails, stop the gateway (fail closed). */
  private async barOrStop(narrowed: string[], generation: number): Promise<void> {
    try {
      await this.rt.adapterStore.raiseBarrier(narrowed, generation);
      return;
    } catch (error) {
      this.logger.warn('Could not raise the MCP withdrawal barrier for a candidate that did not validate', { generation, error: error instanceof Error ? error.message : String(error) });
    }
    if (this.stoppedFailClosed) return;
    const stopped = await this.rt.deps.docker.stopContainer(this.options.container);
    if (stopped.success) this.stoppedFailClosed = true;
    else this.logger.warn('Could not stop the MCP gateway while failing closed', { output: sanitizeGatewayError(stopped.output) });
  }

  private validate(generation: number): Promise<{ exitCode: number; lastLine: string }> {
    return this.rt.deps.docker
      .runEphemeral({
        image: this.options.image,
        user: `${MCP_GATEWAY_UID}:${MCP_GATEWAY_GID}`,
        groupAdd: [MCP_GATEWAY_GROUP_GID],
        readOnlyVolumes: [
          { volume: this.options.volumes.gateway, target: '/etc/agentgateway' },
          { volume: this.options.volumes.secrets, target: '/run/secrets/hola-mcp' },
        ],
        args: ['-f', `/etc/agentgateway/.candidate-${generation}.yaml`, '--validate-only'],
      })
      .catch((error: unknown) => ({ exitCode: 1, lastLine: error instanceof Error ? error.message : String(error) }));
  }

  /** Reload synchronized, no reload error and the generation's marker in the dump, all within the bound. */
  private async confirm(generation: number): Promise<{ ok: true } | { ok: false; detail: string }> {
    const attempts = Math.max(1, Math.ceil(this.timings.confirmBoundMs / this.timings.confirmPollMs));
    let detail = 'the gateway did not confirm the new configuration in time';
    for (let i = 0; i < attempts; i++) {
      if (i > 0) await this.sleep(this.timings.confirmPollMs);
      try {
        const reload = await this.admin.runtime();
        if (reload.lastError) detail = `the gateway rejected the configuration: ${reload.lastError}`;
        else if (reload.synchronized && (await this.admin.hasMarker(generation))) return { ok: true };
      } catch (error) {
        detail = `the gateway admin could not be read: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    return { ok: false, detail };
  }

  private async persistState(): Promise<void> {
    const state = { version: STATE_VERSION, desiredGeneration: this.desiredGeneration, appliedGeneration: this.appliedGeneration, appliedHash: this.appliedHash };
    try {
      await this.rt.files.writePrivateFile(this.rt.paths.gatewayState, `${JSON.stringify(state, null, 2)}\n`);
    } catch (error) {
      this.logger.warn('Could not persist the MCP gateway state', { error: error instanceof Error ? error.message : String(error) });
    }
  }
}

/** A recording stand-in for tests of the parts that call the gateway. */
export class MockMcpGatewayService implements McpGatewayService {
  readonly calls: string[] = [];
  private current: McpGatewayStatus = {
    state: 'healthy',
    desiredGeneration: 1,
    appliedGeneration: 1,
    barrier: { profiles: 0 },
    route: 'withheld',
    limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120 },
    concurrencyBound: 'none',
    toolNames: 'not-observed',
    targets: [],
  };
  /** Make `withdrawDeployment` take this long, to prove the callers bound it. */
  withdrawDelayMs = 0;

  setStatus(status: McpGatewayStatus): void {
    this.current = status;
  }
  async beginBoot(): Promise<void> {
    this.calls.push('beginBoot');
  }
  async start(): Promise<void> {
    this.calls.push('start');
  }
  async stop(): Promise<void> {
    this.calls.push('stop');
  }
  requestApply(reason: McpApplyReason): void {
    this.calls.push(`requestApply:${reason}`);
  }
  async withdrawDeployment(deploymentId: string): Promise<void> {
    this.calls.push(`withdraw:${deploymentId}`);
    if (this.withdrawDelayMs > 0) await new Promise((r) => setTimeout(r, this.withdrawDelayMs));
  }
  include(deploymentId: string): void {
    this.calls.push(`include:${deploymentId}`);
  }
  status(): McpGatewayStatus {
    return this.current;
  }
  async whenSettled(): Promise<void> {}
  setRoute(route: { state: 'emitted' | 'withheld'; reason?: string }): void {
    this.calls.push(`route:${route.state}`);
    this.current = { ...this.current, route: route.state, ...(route.reason ? { routeReason: route.reason } : {}) };
  }
}
