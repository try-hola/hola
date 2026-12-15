/**
 * Startup reconciliation (spec 014 US4: #542, apps#134).
 *
 * Pure decisions only; the deployment service supplies what Docker reports and
 * applies the result. Two questions:
 *
 * 1. A deployment persisted mid-operation (`installing`/`updating`) whose job
 *    did not survive the restart: what is it now? Answered from what Docker
 *    shows, never guessed (FR-030).
 * 2. After a host reboot, which deployments recorded `running` came back
 *    unhealthy and deserve one restart (FR-033)?
 */
import type { ComposeHealthContainer } from './docker';

/** What Docker said about one compose project. */
export type ObservedProject =
  | { kind: 'containers'; containers: ComposeHealthContainer[] }
  | { kind: 'unreachable'; error: string };

export interface ReconciledStatus {
  status: 'running' | 'stopped' | 'error';
  lifecycleState: 'active' | 'stopped' | 'failed';
  /** One line for the deployment log, naming what was observed and what was decided. */
  reason: string;
}

/** Statuses that only make sense while a job is moving the deployment. */
export const TRANSIENT_STATUSES: ReadonlySet<string> = new Set(['installing', 'updating']);

/**
 * Decide the truthful status of an interrupted deployment (FR-030).
 * - any container running (or restarting) → `running` / `active`
 * - containers present, none running → `stopped` / `stopped`
 * - no containers → `error` / `failed`, the operation was interrupted
 * - Docker unreachable → `error` / `failed`, with a retry instruction
 */
export function decideReconciledStatus(previous: string, observed: ObservedProject): ReconciledStatus {
  if (observed.kind === 'unreachable') {
    return {
      status: 'error',
      lifecycleState: 'failed',
      reason: `Interrupted while '${previous}' and Docker could not be asked at startup (${observed.error}). Start or redeploy the app once Docker is available.`,
    };
  }
  const { containers } = observed;
  if (containers.some((c) => c.state === 'running' || c.state === 'restarting')) {
    return { status: 'running', lifecycleState: 'active', reason: `Interrupted while '${previous}'; containers are running, so the app is marked running.` };
  }
  if (containers.length > 0) {
    return { status: 'stopped', lifecycleState: 'stopped', reason: `Interrupted while '${previous}'; containers exist but none is running, so the app is marked stopped.` };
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
    .filter((c) => c.status === 'running' && !c.busy && c.observed.kind === 'containers' && needsBootRestart(c.observed.containers))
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
