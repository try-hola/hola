import React from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';

import type { AuthConfigIssue } from '../../hooks/useAuth';

/**
 * Shown instead of any login form while the dashboard cannot read
 * /api/auth/config (hola#814). The login method is unknown until the server
 * answers, so this never guesses one; the provider keeps retrying on its own,
 * and the button retries immediately.
 */
export const AuthConfigUnavailable: React.FC<{ issue: AuthConfigIssue; onRetry: () => void }> = ({
  issue,
  onRetry,
}) => {
  const seconds = Math.max(1, Math.round(issue.retryInMs / 1000));
  const title =
    issue.problem === 'unreachable' ? 'Can’t reach Hola, retrying…' : 'Hola sent an unexpected response, retrying…';
  const explanation =
    issue.problem === 'unreachable'
      ? 'This browser can’t connect to the Hola server right now. The page keeps trying and continues to sign in as soon as it connects.'
      : 'The sign-in settings could not be read. Something between this browser and the Hola server, such as a proxy, may be answering instead. The page keeps trying.';

  return (
    <div className="min-h-dvh flex items-center justify-center bg-surface-0 text-text-strong px-4 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="w-full max-w-[380px] bg-surface-1 border border-border rounded-[15px] p-7 shadow-xl animate-fadein">
        <div role="status" aria-live="polite" aria-atomic="true">
          <div className="flex items-center gap-2 mb-2">
            <WifiOff className="w-5 h-5 text-warning flex-none" aria-hidden="true" />
            <h1 className="text-[17px] font-semibold">{title}</h1>
          </div>
          <p className="text-text-muted text-[13px] mb-2">{explanation}</p>
          <p className="text-text-faint text-[12px] mb-5">
            {issue.checking ? 'Checking now…' : `Next attempt in about ${seconds} s.`} Last error: {issue.detail}.
          </p>
        </div>
        <button
          type="button"
          onClick={onRetry}
          aria-disabled={issue.checking}
          className="w-full flex items-center justify-center gap-2 h-11 px-4 bg-surface-2 border border-border rounded-[10px] text-sm font-semibold hover:border-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary transition aria-disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${issue.checking ? 'animate-spin' : ''}`} aria-hidden="true" />
          Retry now
        </button>
      </div>
    </div>
  );
};

export default AuthConfigUnavailable;
