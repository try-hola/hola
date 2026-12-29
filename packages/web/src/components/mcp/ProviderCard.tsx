import React, { useState } from 'react';
import { RotateCw } from 'lucide-react';
import {
  describeMcpEnabledResult,
  type McpExposure,
  type McpProviderUpdate,
  type McpProviderUpdateResponse,
  type McpStatusResponse,
} from '@hola/shared';

import { ConfirmDialog } from '../ui/ConfirmDialog';
import { describeMcpError, formatAt, providerBadge } from './format';
import { McpSection, Pill, ErrorNote, OkNote } from './ui';
import { buttonClass } from './styles';

export const ProviderCard: React.FC<{
  status: McpStatusResponse;
  stale: boolean;
  statusError: string | null;
  canManage: boolean;
  onRefresh: () => void;
  setProvider: (update: McpProviderUpdate) => Promise<McpProviderUpdateResponse>;
  reconcile: () => Promise<{ desiredGeneration: number }>;
}> = ({ status, stale, statusError, canManage, onRefresh, setProvider, reconcile }) => {
  const [confirm, setConfirm] = useState<'off' | 'public' | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const badge = providerBadge(status, stale);
  const on = status.effective === 'on';
  const hostOff = !status.hostGate.enabled;
  const exposure = status.exposure.mode;
  const gen = status.gateway;
  const op = status.operatorSwitch;
  // With the host gate on and no switch recorded MCP is on; enabling records that choice (#820).
  const unrecorded = on && op.state === 'absent';

  const close = () => {
    setConfirm(null);
    setTyped('');
    setDialogError(null);
  };

  const send = async (update: McpProviderUpdate, inDialog: boolean) => {
    setBusy(true);
    setError(null);
    setDialogError(null);
    setNotice(null);
    try {
      const res = await setProvider(update);
      close();
      if (update.enabled !== undefined) setNotice(describeMcpEnabledResult(update.enabled, res));
    } catch (e) {
      const text = describeMcpError(e, 'The change was refused.');
      if (inDialog) setDialogError(text);
      else setError(text);
    } finally {
      setBusy(false);
    }
  };

  const chooseExposure = (next: McpExposure) => {
    if (next === exposure) return;
    if (next === 'public') {
      setError(null);
      setConfirm('public');
    } else {
      void send({ exposure: 'private' }, false);
    }
  };

  const doReconcile = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await reconcile();
      setNotice(`Reconcile requested (generation ${res.desiredGeneration}).`);
    } catch (e) {
      setError(describeMcpError(e, 'The reconcile was refused.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <McpSection
      title="MCP provider"
      hint="One endpoint that aggregates the MCP tools of the apps you consent to. Off unless the host gate is on; then on until you switch it off here."
      actions={
        <button type="button" onClick={onRefresh} className={buttonClass()}>
          <RotateCw className="w-3.5 h-3.5" />
          Refresh status
        </button>
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Pill tone={badge.tone} testId="mcp-state">
          {badge.label}
        </Pill>
        {badge.detail && <span className="text-[12.5px] text-text-muted">{badge.detail}</span>}
        <span className="text-[12.5px] text-text-faint" data-testid="mcp-last-checked">
          Last checked <time dateTime={status.checkedAt}>{formatAt(status.checkedAt)}</time>
        </span>
      </div>

      {stale && (
        <div data-testid="mcp-stale" className="mt-2 text-[13px] text-warning bg-warning/10 rounded-[9px] px-3 py-2">
          Showing the last status the server gave; the latest refresh failed{statusError ? `: ${statusError}` : ''}.
        </div>
      )}

      {status.provider.reason && on && (
        <p className="mt-2 mb-0 text-[13px] text-text-muted">
          Reason: <span className="font-mono">{status.provider.reason}</span>
        </p>
      )}
      {!on && status.provider.reason && !hostOff && (
        <p className="mt-2 mb-0 text-[13px] text-text-muted">
          Reason: <span className="font-mono">{status.provider.reason}</span>
        </p>
      )}
      {hostOff && (
        <p className="mt-2 mb-0 text-[13px] text-text-muted">
          MCP is not installed on this host. Set HOLA_MCP_ENABLED=true, add mcp to COMPOSE_PROFILES, then run hola
          update.
        </p>
      )}
      {status.hostGate.warning && <p className="mt-2 mb-0 text-[13px] text-warning">{status.hostGate.warning}</p>}
      {status.settingsProblems.length > 0 && (
        <p className="mt-2 mb-0 text-[13px] text-warning">
          Settings with problems: <span className="font-mono">{status.settingsProblems.join(', ')}</span>
        </p>
      )}

      <dl className="mt-3 mb-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-[13px]">
        <dt className="text-text-faint">Operator switch</dt>
        <dd className="m-0" data-testid="mcp-operator-switch">
          {op.state === 'absent'
            ? hostOff
              ? 'Not set'
              : 'Not set: on because the host gate is on'
            : op.state === 'unreadable'
              ? 'Unreadable'
              : `${op.state === 'on' ? 'On' : 'Off'} (${op.reason}) · ${formatAt(op.changedAt)}${op.changedBy ? ` by ${op.changedBy}` : ''}`}
          {canManage && unrecorded && (
            <button
              type="button"
              disabled={busy}
              aria-label="Record as on: the MCP operator switch"
              onClick={() => void send({ enabled: true }, false)}
              className={`${buttonClass()} ml-3`}
            >
              Record as on
            </button>
          )}
        </dd>
        <dt className="text-text-faint">Endpoint</dt>
        <dd className="m-0 font-mono break-all">
          {status.endpoint.url ?? 'Not published'}
          {status.endpoint.route === 'withheld' && (
            <span className="font-sans text-text-muted">
              {' '}
              (route withheld{status.endpoint.routeReason ? `: ${status.endpoint.routeReason}` : ''})
            </span>
          )}
        </dd>
        {gen && (
          <>
            <dt className="text-text-faint">Generation</dt>
            <dd className="m-0">
              applied {gen.appliedGeneration} of {gen.desiredGeneration}
              {gen.lastGood ? ` · last confirmed ${formatAt(gen.lastGood)}` : ''}
            </dd>
            <dt className="text-text-faint">Limits</dt>
            <dd className="m-0">
              {gen.limits.rateLimitPerMinute} requests a minute · {gen.limits.responseIdleTimeoutSeconds} s idle timeout
              ·{' '}
              {gen.concurrencyBound === 'ingress'
                ? `${gen.limits.maxInFlightRequests} requests in flight`
                : 'no in-flight cap'}
            </dd>
          </>
        )}
        <dt className="text-text-faint">Targets</dt>
        <dd className="m-0">
          {status.counts.targets.active} active, {status.counts.targets.pending} pending,{' '}
          {status.counts.targets.degraded} degraded, {status.counts.targets.withdrawn} withdrawn ·{' '}
          {status.counts.pendingConsent} waiting for consent
        </dd>
        <dt className="text-text-faint">Tool names</dt>
        <dd className="m-0">
          {status.tools.observed === 'not-observed' ? 'Not listed yet' : `Listed (${status.tools.observed})`}
          {status.tools.lastListingAt ? ` · ${formatAt(status.tools.lastListingAt)}` : ''}
          {status.tools.longNames > 0 ? ` · ${status.tools.longNames} over 64 characters` : ''}
          {status.tools.reviewsPending > 0 ? ` · ${status.tools.reviewsPending} all-tools review pending` : ''}
        </dd>
        <dt className="text-text-faint">Sign-in</dt>
        <dd className="m-0">
          {status.auth.holaTokens ? 'Hola tokens' : 'No Hola tokens'}
          {status.auth.oauth.state === 'ready'
            ? ' · OAuth ready'
            : status.auth.oauth.state === 'unavailable'
              ? ' · OAuth unavailable'
              : ''}
        </dd>
      </dl>

      {canManage && (
        <div className="mt-4 pt-4 border-t border-border-soft space-y-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={on}
              aria-label="MCP enabled"
              disabled={busy || hostOff}
              onClick={() => (on ? setConfirm('off') : void send({ enabled: true }, false))}
              className={`relative h-6 w-11 rounded-full border transition-colors disabled:opacity-50 ${on ? 'bg-primary border-primary' : 'bg-surface-2 border-border'}`}
            >
              <span
                className={`absolute top-0.5 h-4.5 w-4.5 rounded-full bg-white transition-all ${on ? 'left-[22px]' : 'left-0.5'}`}
                style={{ height: 18, width: 18 }}
              />
            </button>
            <span className="text-[13px]">{on ? 'MCP is on' : 'MCP is off'}</span>
            <div className="flex-1" />
            {on && (
              <button type="button" disabled={busy} onClick={() => void doReconcile()} className={buttonClass()}>
                Reconcile now
              </button>
            )}
          </div>

          <fieldset className="m-0 p-0 border-0">
            <legend className="text-[13px] font-semibold mb-1.5">Exposure</legend>
            <div className="flex flex-col gap-1.5">
              <label className="flex items-start gap-2 text-[13px] cursor-pointer">
                <input
                  type="radio"
                  name="mcp-exposure"
                  checked={exposure === 'private'}
                  onChange={() => chooseExposure('private')}
                  disabled={busy}
                  aria-describedby="mcp-exposure-private"
                  className="mt-1"
                />
                <span>
                  Private
                  <span id="mcp-exposure-private" className="block text-text-muted">
                    Reachable from the host network and the tailnet only.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-[13px] cursor-pointer">
                <input
                  type="radio"
                  name="mcp-exposure"
                  checked={exposure === 'public'}
                  onChange={() => chooseExposure('public')}
                  disabled={busy}
                  aria-describedby="mcp-exposure-public"
                  className="mt-1"
                />
                <span>
                  Public
                  <span id="mcp-exposure-public" className="block text-text-muted">
                    Reachable from the internet at the MCP domain. Needs Authentik sign-in.
                  </span>
                </span>
              </label>
            </div>
            <p className="mt-1.5 mb-0 text-[12px] text-text-faint">Set by the {status.exposure.source}.</p>
          </fieldset>
        </div>
      )}

      {error && <ErrorNote>{error}</ErrorNote>}
      {notice && <OkNote>{notice}</OkNote>}

      <ConfirmDialog
        open={confirm === 'off'}
        title="Switch MCP off?"
        body="Every connection profile is refused at once and the route is withheld. Tokens and grants are kept."
        confirmLabel="Switch off"
        danger
        busy={busy}
        error={dialogError}
        onConfirm={() => void send({ enabled: false }, true)}
        onCancel={close}
      />
      <ConfirmDialog
        open={confirm === 'public'}
        title="Make MCP public?"
        body="Anyone who can reach the MCP domain can present a token. Profiles and tokens still decide what they can call, but the endpoint itself is no longer private."
        confirmLabel="Make public"
        danger
        confirmDisabled={typed.trim() !== 'public'}
        busy={busy}
        error={dialogError}
        onConfirm={() => void send({ exposure: 'public', acknowledgePublicExposure: true }, true)}
        onCancel={close}
      >
        <label className="mt-4 block text-[13px]">
          Type public to confirm
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            className="mt-1 w-full h-[34px] px-2.5 bg-surface-0 border border-border rounded-lg text-[13px]"
          />
        </label>
      </ConfirmDialog>
    </McpSection>
  );
};
