import React, { useEffect, useState } from 'react';
import { Hourglass } from 'lucide-react';
import type { DeploymentWaitingOn } from '@hola/shared';
import { formatRelativeTime } from '../../utils/relative-time';

/**
 * The "queued work is waiting on a platform dependency" indicator (#774). The
 * server sets `waitingOn` while a lifecycle job waits for SSO (Authentik) to
 * answer, or is deferred because it does not, and clears it when the job runs
 * or ends. It is a pause, not a failure, so it uses the amber "queued/pending"
 * tone of `status.ts`, never the danger one, and sits beside the status pill
 * rather than replacing it.
 */

const LABEL: Record<DeploymentWaitingOn['dependency'], string> = {
  sso: 'Waiting for SSO',
};

/** The short label, e.g. "Waiting for SSO". */
function waitingOnLabel(waitingOn: DeploymentWaitingOn): string {
  return LABEL[waitingOn.dependency] ?? `Waiting for ${waitingOn.dependency}`;
}

/** "since 3 minutes ago" / "since just now". */
function waitingSinceText(waitingOn: DeploymentWaitingOn, now: Date = new Date()): string {
  const rel = formatRelativeTime(waitingOn.since, now);
  return `since ${rel.charAt(0).toLowerCase()}${rel.slice(1)}`;
}

/** The wait's start as a local date and time, for the tooltip. */
function sinceAbsolute(waitingOn: DeploymentWaitingOn): string {
  const d = new Date(waitingOn.since);
  return Number.isNaN(d.getTime()) ? waitingOn.since : d.toLocaleString();
}

/**
 * Re-render every `intervalMs` so "since …" keeps moving while the wait lasts:
 * a refetch that returns the same record does not re-render the page.
 */
function useNow(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/**
 * Compact pill for list rows and app tiles. The message and the exact start
 * time are in the tooltip; screen readers get the whole sentence. Not a live
 * region: a list of them would announce on every refresh.
 */
export const WaitingOnBadge: React.FC<{ waitingOn: DeploymentWaitingOn }> = ({ waitingOn }) => {
  const now = useNow();
  const label = waitingOnLabel(waitingOn);
  const since = waitingSinceText(waitingOn, now);
  return (
    <span
      data-testid="waiting-on-badge"
      title={`${waitingOn.message}\nWaiting since ${sinceAbsolute(waitingOn)}.`}
      className="inline-flex items-center gap-1 h-6 px-2 rounded-[7px] bg-warning-weak text-warning text-xs font-semibold whitespace-nowrap flex-none"
    >
      <Hourglass className="w-3 h-3" aria-hidden="true" />
      {label}
      <span className="sr-only">{` ${since}: ${waitingOn.message}`}</span>
    </span>
  );
};

/** Full notice for the deployment detail page: label, server message, and since when. */
export const WaitingOnNotice: React.FC<{ waitingOn: DeploymentWaitingOn }> = ({ waitingOn }) => {
  const now = useNow();
  const label = waitingOnLabel(waitingOn);
  return (
    <div
      role="status"
      aria-label={label}
      className="flex items-start gap-3 px-4 py-3 mb-4 bg-warning-weak border border-warning/25 rounded-card text-[13px]"
    >
      <Hourglass className="w-[18px] h-[18px] flex-none mt-px text-warning" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="font-semibold text-text-strong">
          {label}
          <span className="font-normal text-text-muted" title={`Waiting since ${sinceAbsolute(waitingOn)}`}>
            {` · ${waitingSinceText(waitingOn, now)}`}
          </span>
        </div>
        <div className="mt-0.5 text-text-strong break-words">{waitingOn.message}</div>
        <div className="mt-1 text-[12.5px] text-text-muted">
          A pause, not a failure: the queued work runs on its own once SSO (Authentik) answers.
        </div>
      </div>
    </div>
  );
};
