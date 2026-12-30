/**
 * Startup reconciliation (spec 014 US4: #542, apps#134).
 *
 * Pure decisions only; the deployment service supplies what Docker reports and
 * applies the result. Two questions:
 *
 * 1. A deployment persisted mid-operation (`installing`/`updating`) whose job
 *    did not survive the restart: what is it now? Answered from what Docker
 *    shows, never guessed (FR-030). That includes WHICH release is running
 *    (#655): a promote or rollback moves the active-release pointer before
 *    its job reaches `up`, so a crash in between leaves the previous
 *    release's containers serving under a pointer that names the new one.
 *    The containers' `sh.hola.release` label settles it.
 * 2. After a host reboot, which deployments recorded `running` came back
 *    unhealthy and deserve one restart (FR-033)?
 */
import type { ComposeHealthContainer } from './docker';

/** What Docker said about one compose project. */
export type ObservedProject =
  { kind: 'containers'; containers: ComposeHealthContainer[] } | { kind: 'unreachable'; error: string };

export interface ReconciledStatus {
  status: 'running' | 'stopped' | 'error';
  lifecycleState: 'active' | 'stopped' | 'failed';
  /** One line for the deployment log, naming what was observed and what was decided. */
  reason: string;
  /**
   * The containers belong to this release, not the active one: the operation
   * that moved the pointer never reached them, so the pointer goes back.
   */
  revertToReleaseId?: string;
}

/** What the containers' release labels say about the active release. */
export type ReleaseEvidence =
  /** Some container was created from the active release: `up` reached it. */
  | { kind: 'agrees' }
  /** No container carries a release label (none exist, or they predate the label). */
  | { kind: 'unlabelled' }
  /** Labelled containers exist, and none is from the active release. */
  | { kind: 'other'; releaseIds: string[] };

/** Compare the containers' `sh.hola.release` labels with the active release (pure). */
export function releaseEvidence(
  containers: readonly ComposeHealthContainer[],
  activeReleaseId: string,
): ReleaseEvidence {
  const labelled = [...new Set(containers.flatMap((c) => (c.release ? [c.release] : [])))];
  if (labelled.length === 0) return { kind: 'unlabelled' };
  if (labelled.includes(activeReleaseId)) return { kind: 'agrees' };
  return { kind: 'other', releaseIds: labelled.sort() };
}

/** What the deployment record says, for comparing with what Docker shows. */
export interface ReconcileRecord {
  /** The release the record points at. */
  activeReleaseId?: string;
  /** Whether `releaseId` is one of this deployment's releases. */
  isOwnRelease(releaseId: string): boolean;
  /**
   * The action of the lifecycle job the restart interrupted, when there was one
   * (#849). A start-like one (see {@link START_LIKE_ACTIONS}) that leaves no
   * container running did not leave the app stopped ON PURPOSE.
   */
  interruptedAction?: string;
}

/**
 * Actions whose job was there to leave the app running. Nobody stopped an app
 * whose such job a restart interrupted: reading it `stopped` would make every
 * later re-apply job treat the outage as the operator's stop (#712) and leave
 * it down without saying why.
 */
export const START_LIKE_ACTIONS: ReadonlySet<string> = new Set(['start', 'restart', 'deploy', 'rollback', 'profiles']);

/** Statuses that only make sense while a job is moving the deployment. */
export const TRANSIENT_STATUSES: ReadonlySet<string> = new Set(['installing', 'updating']);

/**
 * Decide the truthful status of an interrupted deployment (FR-030).
 * - Docker unreachable → `error` / `failed`, with a retry instruction
 * - the containers were all created from ONE other release of this deployment
 *   (#655) → that release becomes active again (`revertToReleaseId`), and the
 *   status follows the containers as below
 * - they come from a release this deployment does not have, or from several
 *   other releases → `error` / `failed`: nothing names what is running
 * - otherwise (a container from the active release, or no release labels):
 *   - any container running (or restarting) → `running` / `active`
 *   - containers present, none running, and the interrupted job was a
 *     start-like one (#849) → `error` / `failed`: nobody stopped the app
 *   - containers present, none running → `stopped` / `stopped`
 *   - no containers → `error` / `failed`, the operation was interrupted
 */
export function decideReconciledStatus(
  previous: string,
  observed: ObservedProject,
  record?: ReconcileRecord,
): ReconciledStatus {
  if (observed.kind === 'unreachable') {
    return {
      status: 'error',
      lifecycleState: 'failed',
      reason: `Interrupted while '${previous}' and Docker could not be asked at startup (${observed.error}). Start or redeploy the app once Docker is available.`,
    };
  }
  const { containers } = observed;
  const active = record?.activeReleaseId;
  const evidence = active ? releaseEvidence(containers, active) : undefined;
  if (record && active && evidence?.kind === 'other') {
    const [only] = evidence.releaseIds;
    if (evidence.releaseIds.length === 1 && record.isOwnRelease(only)) {
      const running = containers.some((c) => c.state === 'running' || c.state === 'restarting');
      return {
        status: running ? 'running' : 'stopped',
        lifecycleState: running ? 'active' : 'stopped',
        revertToReleaseId: only,
        reason:
          `Interrupted while '${previous}' before release ${active} reached any container: the containers are from release ${only}, ` +
          `so that release is active again and the app is marked ${running ? 'running' : 'stopped'}.`,
      };
    }
    const named = evidence.releaseIds.join(', ');
    return {
      status: 'error',
      lifecycleState: 'failed',
      reason:
        `Interrupted while '${previous}': the containers are from ${evidence.releaseIds.length === 1 ? `release ${named}, which this deployment has no record of` : `releases ${named}`}, ` +
        `not the active release ${active}. Redeploy or roll back the app.`,
    };
  }
  if (containers.some((c) => c.state === 'running' || c.state === 'restarting')) {
    return {
      status: 'running',
      lifecycleState: 'active',
      reason: `Interrupted while '${previous}'; containers are running, so the app is marked running.`,
    };
  }
  const interrupted = record?.interruptedAction;
  if (containers.length > 0 && interrupted && START_LIKE_ACTIONS.has(interrupted)) {
    const states = containers.map((c) => `${c.name}: ${c.status || c.state}`).join(', ');
    return {
      status: 'error',
      lifecycleState: 'failed',
      reason:
        `Interrupted while '${previous}': the ${interrupted} job the server restart cut short left none of the app's containers ` +
        `running (${states}). The app was not stopped on purpose; start it again.`,
    };
  }
  if (containers.length > 0) {
    return {
      status: 'stopped',
      lifecycleState: 'stopped',
      reason: `Interrupted while '${previous}'; containers exist but none is running, so the app is marked stopped.`,
    };
  }
  return {
    status: 'error',
    lifecycleState: 'failed',
    reason: `Interrupted while '${previous}' (the server stopped before the operation finished) and no containers exist. Redeploy or roll back the app.`,
  };
}

/** Whether a project is in a state one restart could plausibly fix (FR-033). */
export function needsBootRestart(containers: ComposeHealthContainer[]): boolean {
  return containers.some(
    (c) =>
      c.health === 'unhealthy' ||
      c.state === 'restarting' ||
      // An exited service with a NON-zero code crashed; exit 0 is a one-shot (migration, init) that finished.
      ((c.state === 'exited' || c.state === 'dead') && c.exitCode !== undefined && c.exitCode !== 0),
  );
}

export interface BootHealCandidate {
  deploymentId: string;
  status: string;
  busy: boolean;
  observed: ObservedProject;
}

/** Deployments that get exactly one restart after boot: recorded running, not busy, and unhealthy now. */
export function selectBootHealTargets(candidates: BootHealCandidate[]): string[] {
  return candidates
    .filter(
      (c) =>
        c.status === 'running' &&
        !c.busy &&
        c.observed.kind === 'containers' &&
        needsBootRestart(c.observed.containers),
    )
    .map((c) => c.deploymentId);
}

/** `HOLA_BOOT_HEAL` (default on; `off`/`0`/`false` disables). */
export function bootHealEnabled(): boolean {
  const raw = process.env.HOLA_BOOT_HEAL?.trim().toLowerCase();
  return !(raw === 'off' || raw === '0' || raw === 'false' || raw === 'no');
}

export const DEFAULT_BOOT_HEAL_DELAY_MS = 180_000;

/** `HOLA_BOOT_HEAL_DELAY_MS` (default 180 s): grace before the pass, so slow containers can come up on their own. */
export function bootHealDelayMs(): number {
  const raw = process.env.HOLA_BOOT_HEAL_DELAY_MS?.trim();
  if (!raw) return DEFAULT_BOOT_HEAL_DELAY_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_BOOT_HEAL_DELAY_MS;
}

/** A container that is up as far as the app's status goes. */
function isUp(c: ComposeHealthContainer): boolean {
  return c.state === 'running' || c.state === 'restarting';
}

/**
 * Decide whether a SETTLED deployment's recorded status still matches its
 * containers (hola#789). Asked by every reconcile pass and every detail read,
 * for a deployment no job is moving; `undefined` means the record stands.
 *
 * - Docker unreachable → the record stands: a daemon hiccup is not evidence
 *   that the app stopped.
 * - recorded `running`, nothing up (every container exited — stopped or killed
 *   outside Hola, which Docker does not restart under `unless-stopped` — or
 *   none left) → `stopped` / `stopped`, naming what exited and how to start it.
 * - any other status stands: `error` and the transient ones are a job's
 *   verdict, and a `stopped` app whose containers run again (started outside
 *   Hola) is left for `hola start`, which brings the record and the project
 *   back together; only the direction that overstates the app is corrected.
 */
export function decideObservedStatus(
  deploymentId: string,
  recorded: string,
  observed: ObservedProject,
): ReconciledStatus | undefined {
  if (observed.kind === 'unreachable') return undefined;
  const { containers } = observed;
  const up = containers.some(isUp);
  if (recorded === 'running' && !up) {
    const exited = containers
      .map((c) => (c.exitCode !== undefined ? `${c.name} (exit ${c.exitCode})` : `${c.name} (${c.state})`))
      .join(', ');
    return {
      status: 'stopped',
      lifecycleState: 'stopped',
      reason:
        (containers.length > 0
          ? `The app's containers are no longer running: ${exited}. They were stopped outside Hola`
          : `The app has no containers: they were removed outside Hola`) +
        `, so the app is marked stopped. Start it with \`hola start ${deploymentId}\`.`,
    };
  }
  return undefined;
}
