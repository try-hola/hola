import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import type { AppMcpEndpoint, DeploymentContracts, McpEndpointConsent, McpParticipationState } from '@hola/shared';

import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useGrantsApi } from '../../hooks/useGrantsApi';
import { useMcpCapabilities } from '../../hooks/useMcpApi';
import { BEARER_DISCLOSURE, describeMcpError, endpointAddress, participationLabel } from './format';
import { buttonClass } from './styles';
import { ErrorNote, OkNote, Pill } from './ui';

type Pending =
  | { kind: 'consent'; endpoint: AppMcpEndpoint; path: string }
  | { kind: 'revoke'; endpoint: AppMcpEndpoint }
  | { kind: 'disable' };

/** The consent text for one endpoint: what is being offered, and what the upstream credential means for `bearer`. */
export const ConsentDetails: React.FC<{ endpoint: AppMcpEndpoint; path: string }> = ({ endpoint, path }) => (
  <div className="mt-3 text-sm space-y-2">
    <p className="m-0 text-text-strong">
      Endpoint <span className="font-mono">{endpoint.id}</span> at{' '}
      <span className="font-mono">{endpointAddress(endpoint, path)}</span> would be offered to MCP clients through the
      profiles you grant it to. Consent does not give any profile access; that is set in Settings → MCP.
    </p>
    {endpoint.auth.mode === 'bearer' && (
      <p className="m-0 text-text-strong bg-warning/10 border border-warning/30 rounded-[9px] p-3">
        {BEARER_DISCLOSURE} The credential is read from <span className="font-mono">{endpoint.auth.secretEnv}</span>.
      </p>
    )}
  </div>
);

/**
 * The deployment's MCP participation (spec 002, slice 05, D05-9, D05-15): each
 * declared endpoint with its state and the reason, and the three explicit acts that
 * change it — enable and consent, revoke one consent, disable the app — each on the
 * grant routes and each confirmed first. Consent, a profile's grant and the
 * provider switch stay three separate acts.
 */
export const DeploymentMcpSection: React.FC<{
  deploymentId: string;
  mcp: NonNullable<DeploymentContracts['mcp']>;
  consents?: McpEndpointConsent[];
  mcpEnabled: boolean;
  /** Endpoint ids whose consent a settings change just invalidated. */
  reconsent?: string[];
}> = ({ deploymentId, mcp, consents, mcpEnabled, reconsent = [] }) => {
  const { canManageGrants } = useMcpCapabilities();
  const { grant, revoke } = useGrantsApi(deploymentId);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const stateOf = (id: string): McpParticipationState | undefined => mcp.participation.find((p) => p.endpointId === id);
  const consented = (id: string) => (consents ?? []).some((c) => c.endpointId === id);

  const open = (p: Pending) => {
    setDialogError(null);
    setNotice(null);
    setPending(p);
  };

  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    setDialogError(null);
    try {
      if (pending.kind === 'consent') {
        await grant(`mcp:${pending.endpoint.id}`);
        setNotice(
          `Consent recorded for ${pending.endpoint.id}. The gateway picks it up on its next pass; the app is not restarted.`,
        );
      } else if (pending.kind === 'revoke') {
        await revoke(`mcp:${pending.endpoint.id}`);
        setNotice(`Consent revoked for ${pending.endpoint.id}.`);
      } else {
        await revoke('mcp:*');
        setNotice('MCP is disabled for this app; every endpoint consent was revoked.');
      }
      setPending(null);
    } catch (e) {
      setDialogError(describeMcpError(e, 'The change was refused.'));
    } finally {
      setBusy(false);
    }
  };

  const title =
    pending?.kind === 'consent'
      ? `Enable and consent to ${pending.endpoint.id}?`
      : pending?.kind === 'revoke'
        ? `Revoke consent for ${pending.endpoint.id}?`
        : 'Disable MCP for this app?';

  return (
    <section
      aria-labelledby={`mcp-endpoints-${deploymentId}`}
      className="bg-surface-1 border border-border rounded-card p-5 mt-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id={`mcp-endpoints-${deploymentId}`} className="m-0 mb-1 font-semibold text-[15px]">
            MCP endpoints
          </h2>
          <p className="text-[13px] text-text-muted mb-3.5">
            Tools this app offers to MCP clients. Off until you enable it here and switch MCP on in{' '}
            <Link to="/settings/mcp" className="text-primary hover:underline">
              Settings → MCP
            </Link>
            .
          </p>
        </div>
        {canManageGrants && mcpEnabled && (
          <button type="button" className={buttonClass('danger')} onClick={() => open({ kind: 'disable' })}>
            Disable MCP for this app
          </button>
        )}
      </div>

      {notice && <OkNote>{notice}</OkNote>}

      <ul className="m-0 p-0 list-none">
        {mcp.endpoints.map((endpoint) => {
          const state = stateOf(endpoint.id);
          const resolution = mcp.resolution[endpoint.id];
          const path = resolution?.status === 'ok' ? resolution.path : endpoint.path;
          const invalid = resolution?.status === 'invalid' || state?.state === 'invalid';
          // An optional bound setting left empty (#767): neutral, nothing to consent to, nothing to fix.
          const unused = resolution?.status === 'unused' || state?.state === 'unused';
          const held = consented(endpoint.id);
          const flagged = reconsent.includes(endpoint.id) || (held && state?.state === 'pending-consent');
          return (
            <li
              key={endpoint.id}
              data-testid={`mcp-endpoint-${endpoint.id}`}
              className="py-3 border-t border-border-soft first:border-t-0 first:pt-0"
            >
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13.5px] font-medium font-mono">{endpoint.id}</span>
                    {state && (
                      <Pill
                        tone={
                          state.state === 'active'
                            ? 'ok'
                            : state.state === 'invalid' || state.state === 'degraded'
                              ? 'bad'
                              : 'muted'
                        }
                      >
                        {participationLabel(state)}
                      </Pill>
                    )}
                    {endpoint.auth.mode === 'bearer' && <Pill tone="warn">uses the app’s credential</Pill>}
                  </div>
                  <div className="mt-0.5 text-[12.5px] font-mono text-text-muted">
                    {endpointAddress(endpoint, path)}
                  </div>
                  {resolution?.status === 'unused' && (
                    <div className="mt-1 text-[12.5px] text-text-muted">
                      Not in use: the setting <span className="font-mono">{resolution.setting}</span> is empty. Set it
                      to offer this endpoint.
                    </div>
                  )}
                  {flagged && (
                    <div className="mt-1 flex items-start gap-1.5 text-[12.5px] text-warning">
                      <AlertTriangle className="w-3.5 h-3.5 flex-none mt-0.5" />
                      <span>This endpoint changed since you consented, so it waits for your consent again.</span>
                    </div>
                  )}
                </div>
                {canManageGrants && !invalid && !unused && (
                  <div className="flex-none flex gap-2">
                    {(!held || flagged) && (
                      <button
                        type="button"
                        className={buttonClass('primary')}
                        aria-label={`${held || flagged ? 'Review and consent again to' : 'Enable and consent to'} ${endpoint.id}`}
                        onClick={() => open({ kind: 'consent', endpoint, path })}
                      >
                        {held || flagged ? 'Consent again' : 'Enable and consent'}
                      </button>
                    )}
                    {held && (
                      <button
                        type="button"
                        className={buttonClass('danger')}
                        aria-label={`Revoke consent for ${endpoint.id}`}
                        onClick={() => open({ kind: 'revoke', endpoint })}
                      >
                        Revoke consent
                      </button>
                    )}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <ConfirmDialog
        open={!!pending}
        title={title}
        body={
          pending?.kind === 'revoke'
            ? 'The gateway withdraws this endpoint on its next pass. Profile grants for it are kept, and become stale if it is consented to again.'
            : pending?.kind === 'disable'
              ? 'Every endpoint consent of this app is revoked. The app keeps running.'
              : undefined
        }
        confirmLabel={
          pending?.kind === 'consent'
            ? 'Enable and consent'
            : pending?.kind === 'revoke'
              ? 'Revoke consent'
              : 'Disable MCP'
        }
        danger={pending?.kind !== 'consent'}
        busy={busy}
        error={dialogError}
        onConfirm={() => void confirm()}
        onCancel={() => setPending(null)}
      >
        {pending?.kind === 'consent' && <ConsentDetails endpoint={pending.endpoint} path={pending.path} />}
      </ConfirmDialog>
      {dialogError && !pending && <ErrorNote>{dialogError}</ErrorNote>}
    </section>
  );
};
