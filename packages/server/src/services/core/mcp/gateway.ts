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
  limits: McpGatewayStatus['limits'];
  timings?: Partial<McpGatewayTimings>;
  /** Injected in tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  /** The RFC 9728 document, when OAuth is provisioned; absent → no metadata route. */
  prm?: () => McpRenderInput['prm'];
  /** Called after a pass and on stop, so the runtime can tell subscribers the state may have changed (slice 05). Never throws. */
  onChange?: () => void;
}

/** What the operator-facing parts call on top of the runtime's control surface. */
export interface McpGatewayService extends McpGatewayControl {
  /** Resolves when no apply or retry is pending. */
  whenSettled(): Promise<void>;
  /** The route state the routing side reports (T153); shown in the status. */
  setRoute(route: { state: 'emitted' | 'withheld'; reason?: string }): void;
}

type Outcome = 'applied' | 'unchanged' | 'retry' | 'failed';

/**
 * Why the gateway container is stopped, when Hola stopped it itself for safety (#745). It is written to
 * `gateway-state.json` BEFORE the stop is attempted and removed only by a confirmed apply, so a restart
 * of Hola can tell its own stop from an operator's.
 */
interface StoppedForSafety {
  /** When the record was made (ISO 8601). */
  at: string;
  /** The generation whose apply could not be confirmed. */
  generation: number;
}

/** A record Hola could have written, or nothing: a malformed one is no evidence of a stop Hola made, so nothing is started on its word. */
function readStoppedForSafety(value: unknown): StoppedForSafety | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { at, generation } = value as { at?: unknown; generation?: unknown };
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return undefined;
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0) return undefined;
  return { at, generation };
}

const STATE_VERSION = 1;
const GENERATION_MARKER = /hola-mcp-g(\d+)/;

/** A short, single-line, address-free, token-free rendering of an error line for the status. */
export function sanitizeGatewayError(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/hola_mcp_[a-z2-7]{12}_[A-Za-z0-9_-]{20,}/g, '<token>')
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 500)
  );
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
  /** Hola stopped the container for safety: from this process's stop, or from the record a restart found. */
  private stoppedFailClosed = false;
  /** The record of that stop, as it should be on disk. */
  private stoppedRecord: StoppedForSafety | undefined;
  /** Whether the state file last written (or read at boot) carries a record; a pass rewrites it while it differs from `stoppedRecord`. */
  private recordOnDisk = false;
  /** What the state file held for the applied generation when this process started, kept until this process applies. */
  private carriedApplied: { generation: number; hash?: string } = { generation: 0 };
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
    await this.rt.targetLedger?.reload().catch((error) =>
      this.logger.warn('Could not read the MCP target ledger', {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    let generation = 0;
    try {
      const text = await this.rt.files.read(this.rt.paths.gatewayState);
      const parsed = text
        ? (JSON.parse(text) as {
            desiredGeneration?: unknown;
            appliedGeneration?: unknown;
            appliedHash?: unknown;
            stoppedForSafety?: unknown;
          })
        : undefined;
      if (typeof parsed?.desiredGeneration === 'number' && Number.isInteger(parsed.desiredGeneration))
        generation = parsed.desiredGeneration;
      if (typeof parsed?.appliedGeneration === 'number' && Number.isInteger(parsed.appliedGeneration)) {
        this.carriedApplied = {
          generation: parsed.appliedGeneration,
          ...(typeof parsed.appliedHash === 'string' ? { hash: parsed.appliedHash } : {}),
        };
      }
      // A container Hola stopped for safety is started again by this process's first apply, exactly as
      // if the stop had happened in it. Without the record a stopped container is an operator's.
      const record = readStoppedForSafety(parsed?.stoppedForSafety);
      if (record) {
        this.stoppedRecord = record;
        this.recordOnDisk = true;
        this.stoppedFailClosed = true;
        this.logger.warn(
          'The MCP gateway was stopped for safety before this start; it is started again once its configuration is confirmed',
          { generation: record.generation, at: record.at },
        );
      }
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
    // An enable in the same process keeps the numbers this process already spent: a candidate that never
    // validated is neither persisted nor written, and handing its generation out again would leave the bars
    // the disable raised above every generation the next confirmed apply lowers.
    this.desiredGeneration = Math.max(this.desiredGeneration, generation);
    // Every boot (the first, and an operator enable in the same process) confirms a configuration before
    // it lowers the bars it raises, so the next pass applies even when the content is unchanged.
    this.appliedHash = undefined;
    this.attempt = undefined;
    try {
      await this.rt.adapterStore.barAll(this.desiredGeneration + 1);
    } catch (error) {
      this.bootBarrierFailed = true;
      this.logger.warn('Could not bar every MCP profile at start-up; the first apply raises the barrier again', {
        error: error instanceof Error ? error.message : String(error),
      });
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
    this.options.onChange?.();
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
      this.logger.warn('Could not withdraw a deployment from the MCP gateway', {
        deploymentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  include(deploymentId: string): void {
    if (this.excluded.delete(deploymentId)) this.requestApply('attachment');
  }

  status(): McpGatewayStatus {
    const barred = this.rt.adapterStore.current().barred;
    const since = barred.map((b) => b.since).sort()[0];
    // A gateway Hola stopped for safety is reported from the moment it is known, ahead of any later pass's reason.
    const reason = this.disabled ?? (this.stoppedFailClosed ? 'stopped-fail-closed' : this.degraded);
    const state: McpGatewayStatus['state'] = this.disabled
      ? 'disabled'
      : reason
        ? 'degraded'
        : this.appliedGeneration > 0
          ? 'healthy'
          : 'starting';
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
      concurrencyBound: 'ingress',
      toolNames:
        this.rt.observations?.summary(
          this.lastStatuses.filter((t) => t.state === 'active').map((t) => t.targetId),
          this.appliedGeneration || undefined,
        ).observed ?? 'not-observed',
      targets: this.lastStatuses.map((t) =>
        this.unconfirmed && t.state === 'active' && !this.appliedTargetIds.has(t.targetId)
          ? { ...t, state: 'degraded' as const, reason: 'apply-unconfirmed' as const }
          : t,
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
      this.options.onChange?.();
      if (outcome === 'retry' && !this.stopped) {
        this.retryDelay =
          this.retryDelay === 0 ? this.timings.retryInitialMs : Math.min(this.retryDelay * 2, this.timings.retryMaxMs);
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
    // A record write that failed (the one before a stop, or the one clearing it) is tried again by every pass.
    if (!this.recordInSync()) await this.persistState();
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
      return this.block(
        'gateway-absent',
        `could not read the desired targets: ${error instanceof Error ? error.message : String(error)}`,
      );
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
      return this.block(
        'access-store-unavailable',
        `could not read the profiles: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    let frontCidrs: string[];
    try {
      frontCidrs = await this.rt.deps.docker.networkSubnets(this.options.network);
    } catch {
      frontCidrs = [];
    }
    if (frontCidrs.length === 0)
      return this.block('gateway-absent', `the subnets of ${this.options.network} could not be read`);

    const adapter = await readPlatformAddress(this.rt.deps.docker, {
      network: this.options.network,
      container: this.options.adapter.container,
      project: 'hola',
      service: this.options.adapter.service,
    });
    if (!adapter.ok)
      return this.block('adapter-absent', `the auth adapter's address could not be read (${adapter.reason})`);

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
    const hash = `sha256:${createHash('sha256')
      .update(renderGatewayConfig({ ...input, generation: 1 }))
      .digest('hex')}`;
    // An unconfirmed apply stays reported until a confirmation: the retry pass is not "healthy" while it runs.
    if (!this.unconfirmed) this.degraded = undefined;
    if (hash === this.appliedHash && !this.stoppedFailClosed && !this.unconfirmed) {
      // Nothing to apply, but a container someone else stopped since is reported (and never started).
      if (await this.stoppedByOthers()) this.degraded = 'gateway-stopped';
      return this.recordInSync() ? 'unchanged' : 'retry';
    }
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
      outcome: outcome === 'applied' ? 'applied' : (this.degraded ?? outcome),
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
        this.logger.warn('Could not raise the MCP withdrawal barrier', {
          generation,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    await files.writeGroupFile(paths.gatewayConfig, text, 0, 0o644);
    await files.remove(candidate).catch(() => undefined);
    // The same path serves a stop made in this process and one a restart found recorded: start it, confirm it.
    const restarting = this.stoppedFailClosed;
    if (restarting) {
      const started = await this.rt.deps.docker.startContainer(this.options.container);
      if (started.success) this.stoppedFailClosed = false;
      else this.logger.warn('Could not start the MCP gateway again', { output: sanitizeGatewayError(started.output) });
    }

    // A container that could not be started cannot confirm anything, so it is not asked to.
    const confirmed = this.stoppedFailClosed
      ? { ok: false as const, detail: 'the gateway could not be started again' }
      : await this.confirm(generation);
    if (!confirmed.ok) {
      this.unconfirmed = true;
      this.lastError = sanitizeGatewayError(this.redact(confirmed.detail));
      // Without a barrier, or after a start that did not confirm, the gateway stays stopped and the record stays.
      if ((barrierFailed || restarting) && !this.stoppedFailClosed) await this.stopForSafety(generation);
      this.degraded = this.stoppedFailClosed ? 'stopped-fail-closed' : await this.unconfirmedReason();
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
    // Confirmed: the stop is over, so the record goes with the persisted state below.
    this.stoppedRecord = undefined;
    await this.rt.credentials?.retain([...this.appliedTargetIds].sort()).catch((error) =>
      this.logger.warn('Could not clean up credential files', {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    await this.persistState();
    // A record still on disk would start a container an operator stops later, after a restart: retried until it is gone.
    return this.recordInSync() ? 'applied' : 'retry';
  }

  /** Raise the barrier for a narrowing that cannot be applied; when even that fails, stop the gateway (fail closed). */
  private async barOrStop(narrowed: string[], generation: number): Promise<void> {
    try {
      await this.rt.adapterStore.raiseBarrier(narrowed, generation);
      return;
    } catch (error) {
      this.logger.warn('Could not raise the MCP withdrawal barrier for a candidate that did not validate', {
        generation,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (this.stoppedFailClosed) return;
    await this.stopForSafety(generation);
  }

  /**
   * Stop the gateway container because nothing else can be made safe. The record of why is persisted
   * FIRST (atomically), so a crash between the two leaves it; a record that cannot be written does not
   * keep the gateway running, since failing closed outranks being restartable.
   */
  private async stopForSafety(generation: number): Promise<void> {
    // A container already stopped, with no stop of Hola's on record, is an operator's: it serves nothing,
    // so failing closed needs no stop, and recording one would have Hola start it later.
    if (!this.stoppedRecord && (await this.stoppedByOthers())) {
      this.logger.warn(
        'The MCP gateway is already stopped by someone else; it is left stopped and not recorded as stopped for safety',
        { generation },
      );
      return;
    }
    // A stop that repeats keeps the first record: it says since when, and for which apply.
    this.stoppedRecord ??= { at: this.now().toISOString(), generation };
    if (!(await this.persistState()))
      this.logger.warn(
        'Could not record that the MCP gateway is stopped for safety; it will not be started again by a restart',
        { generation },
      );
    const stopped = await this.rt.deps.docker.stopContainer(this.options.container);
    if (stopped.success) this.stoppedFailClosed = true;
    else
      this.logger.warn('Could not stop the MCP gateway while failing closed', {
        output: sanitizeGatewayError(stopped.output),
      });
  }

  /**
   * Whether the container is stopped while Hola has not stopped it (no stop of its own in force). Docker
   * that cannot answer, or an absent container, is not "stopped": the caller's fail-closed path stands.
   */
  private async stoppedByOthers(): Promise<boolean> {
    if (this.stoppedFailClosed) return false;
    try {
      return (await this.rt.deps.docker.containerRunState(this.options.container)) === 'stopped';
    } catch {
      return false;
    }
  }

  /**
   * Why an apply that could not be confirmed did not confirm: the container is stopped by someone else, is
   * gone, or is present and did not answer. Docker that cannot answer leaves the generic reason.
   */
  private async unconfirmedReason(): Promise<'gateway-stopped' | 'gateway-absent' | 'apply-unconfirmed'> {
    try {
      const state = await this.rt.deps.docker.containerRunState(this.options.container);
      if (state === 'stopped') return 'gateway-stopped';
      if (state === 'absent') return 'gateway-absent';
    } catch {
      // Docker cannot answer: the generic reason stands.
    }
    return 'apply-unconfirmed';
  }

  private recordInSync(): boolean {
    return this.recordOnDisk === (this.stoppedRecord !== undefined);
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

  /** Persist the generations, the applied hash and, while the gateway is stopped for safety, the record of it. */
  private async persistState(): Promise<boolean> {
    const applied =
      this.appliedGeneration > 0 ? { generation: this.appliedGeneration, hash: this.appliedHash } : this.carriedApplied;
    const state = {
      version: STATE_VERSION,
      desiredGeneration: this.desiredGeneration,
      appliedGeneration: applied.generation,
      appliedHash: applied.hash,
      ...(this.stoppedRecord ? { stoppedForSafety: this.stoppedRecord } : {}),
    };
    try {
      await this.rt.files.writePrivateFile(this.rt.paths.gatewayState, `${JSON.stringify(state, null, 2)}\n`);
      this.recordOnDisk = this.stoppedRecord !== undefined;
      return true;
    } catch (error) {
      this.logger.warn('Could not persist the MCP gateway state', {
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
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
    limits: { rateLimitPerMinute: 600, responseIdleTimeoutSeconds: 120, maxInFlightRequests: 64 },
    concurrencyBound: 'ingress',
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
    const next: McpGatewayStatus = { ...this.current, route: route.state };
    delete next.routeReason;
    this.current = { ...next, ...(route.reason ? { routeReason: route.reason } : {}) };
  }
}
