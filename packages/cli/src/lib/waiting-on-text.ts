import type { DeploymentWaitingOn } from '@hola/shared';

/**
 * CLI wording for a deployment whose queued work waits on a platform
 * dependency (#774): today only SSO (Authentik), which an upgrade restarts
 * next to the server. The status alone (usually `installing`) does not say
 * why nothing is moving; this does.
 */
const DEPENDENCY: Record<DeploymentWaitingOn['dependency'], string> = {
  sso: 'SSO',
};

/** "just now" / "4 min ago" / "2 h ago" / "3 d ago". */
export function ageText(sinceIso: string, now: Date = new Date()): string | undefined {
  const since = new Date(sinceIso).getTime();
  if (Number.isNaN(since)) return undefined;
  const minutes = Math.floor((now.getTime() - since) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

/** "for SSO since 2026-12-21T10:00:00.000Z (4 min ago): <message>". */
export function waitingOnDetail(w: DeploymentWaitingOn, now: Date = new Date()): string {
  const age = ageText(w.since, now);
  return `for ${DEPENDENCY[w.dependency] ?? w.dependency} since ${w.since}${age ? ` (${age})` : ''}: ${w.message}`;
}

/** The `hola deployments` continuation line: "waiting for SSO since …: <message>". */
export function waitingOnLine(w: DeploymentWaitingOn, now: Date = new Date()): string {
  return `waiting ${waitingOnDetail(w, now)}`;
}
