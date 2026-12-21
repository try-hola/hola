import React, { useId, useState } from 'react';
import { ShieldCheck, ShieldOff, AlertTriangle } from 'lucide-react';
import type {
  DeploymentContracts,
  DeploymentGrantChangeResponse,
  ElevatedPermissionType,
  GrantHistoryAction,
  GrantHistoryEntry,
} from '@hola/shared';
import { ELEVATED_IMPACT, GRANT_HISTORY_ALL_GRANTS } from '@hola/shared';
import { CONTRACTS, providerGrantsFor } from '@hola/shared/contracts';
import type { ProviderGrantKind } from '@hola/shared/contracts';

import { ConfirmDialog } from './ui/ConfirmDialog';
import { ELEVATED_LABEL } from './ui/elevated-labels';
import { useGrantsApi } from '../hooks/useGrantsApi';

/**
 * The deployment's standing grants surface (spec 012, #662): what it holds by
 * consent, what it holds only through a pre-consent migration, what its active
 * release declares but it does not hold, and the append-only consent history.
 * Revoke and Grant go through the same `manage:grants` routes as `hola grants`;
 * the panel re-reads the detail afterwards, so it only ever shows what the
 * server holds.
 */

/** Grant ids, as the server and CLI spell them (`hola grants revoke <id>`). */
const legacyKindId = (kind: string) => `legacy:${kind}`;
const legacyElevatedId = (type: string, service: string) => `legacy:${type}:${service}`;

// Label for a raw privilege KIND (legacy grants report kinds, not refs), read
// off the same contract table the consent step renders from.
const KIND_LABEL: Partial<Record<ProviderGrantKind, string>> = Object.fromEntries(
  CONTRACTS.flatMap((c) => (c.providerGrant ? [[c.providerGrant.kind, c.providerGrant.label]] : [])),
);

const isElevatedType = (t: string): t is ElevatedPermissionType => t in ELEVATED_LABEL;

type Described = { title: string; impact?: string; elevated: boolean };

/** Operator-facing words for any grant id: a contract ref, an elevated id or a legacy id. */
function describeGrant(id: string): Described {
  if (id.startsWith('legacy:')) {
    const rest = id.slice('legacy:'.length);
    const sep = rest.indexOf(':');
    if (sep > 0 && isElevatedType(rest.slice(0, sep))) {
      const inner = describeGrant(rest);
      return { ...inner, title: `${inner.title} (legacy)` };
    }
    const label = KIND_LABEL[rest as ProviderGrantKind];
    return { title: label ? `${label} (legacy)` : id, elevated: false };
  }
  if (id.includes('@')) {
    const grant = providerGrantsFor([id])[0]?.grant;
    return grant ? { title: grant.label, impact: grant.risk, elevated: false } : { title: id, elevated: false };
  }
  const sep = id.indexOf(':');
  const type = sep > 0 ? id.slice(0, sep) : '';
  if (isElevatedType(type)) {
    return { title: `${ELEVATED_LABEL[type]} — ${id.slice(sep + 1)}`, impact: ELEVATED_IMPACT[type], elevated: true };
  }
  return { title: id, elevated: false };
}

const ACTION_LABEL: Record<GrantHistoryAction, string> = {
  consented: 'Granted',
  declined: 'Declined',
  revoked: 'Revoked',
  carried: 'Carried over',
  dropped: 'Dropped',
  'legacy-migrated': 'Recorded from before consent',
  reverted: 'Reverted',
};

const ACTION_TONE: Record<GrantHistoryAction, string> = {
  consented: 'text-success bg-success/10',
  declined: 'text-text-muted bg-surface-2',
  revoked: 'text-warning bg-warning/10',
  carried: 'text-text-muted bg-surface-2',
  dropped: 'text-warning bg-warning/10',
  'legacy-migrated': 'text-warning bg-warning/10',
  reverted: 'text-text-muted bg-surface-2',
};

const formatAt = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

type Row = {
  id: string;
  title: string;
  impact?: string;
  detail?: string;
  elevated: boolean;
};

type Pending = { kind: 'grant' | 'revoke'; row: Row };

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The notice after a grant change, from the server's `outcome` (#780): a missing `jobId` is
 * not "the app is not running" (an MCP-only change never restarts the app, and a change to
 * something already in place changes nothing). Only a server older than #780 omits
 * `outcome`; the deployment's status then decides, and without it the notice claims nothing
 * about when the change applies. Same rule as the CLI's `grantChangeSummary`.
 */
const outcomeText = (
  kind: 'grant' | 'revoke',
  title: string,
  res: DeploymentGrantChangeResponse,
  deploymentStatus?: string,
): string => {
  const done = `${kind === 'grant' ? 'Granted' : 'Revoked'} ${title}.`;
  if (res.jobId) return `${done} A restart was queued to apply it (job ${res.jobId}).`;
  switch (res.outcome) {
    case 'restart-queued':
      return `${done} A restart was queued to apply it.`;
    case 'applied':
      return `${done} It took effect without a restart.`;
    case 'next-start':
      return `${done} It applies the next time the app starts.`;
    case 'unchanged':
      return kind === 'grant'
        ? `Nothing changed: ${title} was already granted.`
        : `Nothing changed: ${title} was not held.`;
  }
  if (deploymentStatus === undefined) return done;
  return deploymentStatus === 'stopped'
    ? `${done} It applies the next time the app starts.`
    : `${done} No restart was needed.`;
};

const Section: React.FC<{ title: string; hint?: string; children: React.ReactNode }> = ({ title, hint, children }) => {
  const id = useId();
  return (
    <section aria-labelledby={id} className="py-3 border-t border-border-soft first:border-t-0 first:pt-0">
      <h3 id={id} className="m-0 text-[13.5px] font-semibold">
        {title}
      </h3>
      {hint && <p className="mt-0.5 mb-0 text-[12.5px] text-text-muted">{hint}</p>}
      <div className="mt-2">{children}</div>
    </section>
  );
};

export const GrantsPanel: React.FC<{
  deploymentId: string;
  contracts?: DeploymentContracts;
  grantHistory?: GrantHistoryEntry[];
  /** The deployment's status: decides the notice only when the server sends no `outcome`. */
  deploymentStatus?: string;
}> = ({ deploymentId, contracts, grantHistory, deploymentStatus }) => {
  const { grant, revoke } = useGrantsApi(deploymentId);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const c = contracts ?? {};

  const held: Row[] = [
    ...(c.granted ?? []).map((ref) => ({ id: ref, ...describeGrant(ref) })),
    ...(c.elevated ?? []).map((g) => ({
      id: g.id,
      ...describeGrant(g.id),
      detail: `${g.reason} · consented ${formatAt(g.consentedAt)}${g.consentedBy ? ` by ${g.consentedBy}` : ''}`,
    })),
  ];
  const legacy: Row[] = [
    ...(c.legacyGranted ?? []).map((kind) => ({
      id: legacyKindId(kind),
      ...describeGrant(legacyKindId(kind)),
      detail: 'Self-declared by the app before consent existed; nobody consented to it.',
    })),
    ...(c.legacyElevated ?? []).map((g) => ({
      id: legacyElevatedId(g.type, g.service),
      ...describeGrant(legacyElevatedId(g.type, g.service)),
      detail: 'In use before consent existed; ends at the next upgrade, which asks for consent instead.',
    })),
  ];
  const declared: Row[] = (c.declaredNotGranted ?? []).map((id) => ({ id, ...describeGrant(id) }));
  // Newest first: the history is append-only, so the latest change is last on the wire.
  const history = [...(grantHistory ?? [])].reverse();

  const open = (kind: Pending['kind'], row: Row) => {
    setError(null);
    setNotice(null);
    setPending({ kind, row });
  };

  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      const res = pending.kind === 'grant' ? await grant(pending.row.id) : await revoke(pending.row.id);
      setNotice(outcomeText(pending.kind, pending.row.title, res, deploymentStatus));
      setPending(null);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const renderRow = (row: Row, action: Pending['kind']) => (
    <li key={row.id} className="flex items-start gap-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-medium">{row.title}</div>
        <div className="text-[12px] text-text-faint font-mono break-all">{row.id}</div>
        {row.detail && <div className="text-[12.5px] text-text-muted mt-0.5">{row.detail}</div>}
        {row.impact && <div className="text-[12.5px] text-text-muted mt-0.5">{row.impact}</div>}
      </div>
      <button
        type="button"
        onClick={() => open(action, row)}
        aria-label={`${action === 'grant' ? 'Grant' : 'Revoke'} ${row.title}`}
        className={`flex-none h-[30px] px-[11px] inline-flex items-center gap-1.5 border rounded-lg text-[12.5px] font-semibold transition-colors ${
          action === 'revoke'
            ? 'bg-surface-2 text-danger border-border hover:border-danger'
            : 'bg-surface-2 text-text-strong border-border hover:border-primary'
        }`}
      >
        {action === 'revoke' ? <ShieldOff className="w-3.5 h-3.5" /> : <ShieldCheck className="w-3.5 h-3.5" />}
        {action === 'grant' ? 'Grant' : 'Revoke'}
      </button>
    </li>
  );

  return (
    <div className="bg-surface-1 border border-border rounded-card p-5" data-testid="grants-panel">
      <h2 className="m-0 mb-1 font-semibold text-[15px]">Grants and consent</h2>
      <p className="text-[13px] text-text-muted mb-3.5">
        What this app may do beyond its own containers. Granting or revoking re-applies a running app with a restart.
      </p>

      {notice && (
        <div role="status" className="mb-3 text-[13px] text-text-strong bg-surface-2 rounded-[9px] px-3 py-2">
          {notice}
        </div>
      )}

      <Section title="Held by consent">
        {held.length ? (
          <ul className="m-0 p-0 list-none">{held.map((r) => renderRow(r, 'revoke'))}</ul>
        ) : (
          <p className="m-0 text-[13px] text-text-muted">This app holds no grants.</p>
        )}
      </Section>

      {legacy.length > 0 && (
        <Section
          title="Legacy — never consented"
          hint="Carried forward from before consent existed. Revoke it, or grant the role the app now declares."
        >
          <ul className="m-0 p-0 list-none">{legacy.map((r) => renderRow(r, 'revoke'))}</ul>
        </Section>
      )}

      {declared.length > 0 && (
        <Section
          title="Declared, not granted"
          hint="The running release asks for these; the app runs without them until granted."
        >
          <ul className="m-0 p-0 list-none">{declared.map((r) => renderRow(r, 'grant'))}</ul>
        </Section>
      )}

      <Section title="Consent history">
        {history.length ? (
          <ol className="m-0 p-0 list-none" aria-label="Consent history, newest first">
            {history.map((h, i) => (
              <li
                key={`${h.at}-${h.action}-${h.grant}-${i}`}
                className="py-2 border-b border-border-soft last:border-b-0"
              >
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                  <span
                    className={`inline-flex px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold ${ACTION_TONE[h.action] ?? 'text-text-muted bg-surface-2'}`}
                  >
                    {ACTION_LABEL[h.action] ?? h.action}
                  </span>
                  <span className="font-medium">
                    {h.grant === GRANT_HISTORY_ALL_GRANTS
                      ? 'Every grant change of that upgrade'
                      : describeGrant(h.grant).title}
                  </span>
                  {h.grant !== GRANT_HISTORY_ALL_GRANTS && (
                    <span className="font-mono text-[12px] text-text-faint">{h.grant}</span>
                  )}
                </div>
                <div className="text-[12px] text-text-faint mt-0.5">
                  <time dateTime={h.at}>{formatAt(h.at)}</time>
                  {h.principal && ` · by ${h.principal}`}
                  {h.releaseId && (
                    <>
                      {' '}
                      · release <span className="font-mono">{h.releaseId}</span>
                    </>
                  )}
                </div>
                {h.note && <div className="text-[12.5px] text-text-muted mt-0.5">{h.note}</div>}
              </li>
            ))}
          </ol>
        ) : (
          <p className="m-0 text-[13px] text-text-muted">No consent changes recorded.</p>
        )}
      </Section>

      <ConfirmDialog
        open={!!pending}
        title={pending ? `${pending.kind === 'grant' ? 'Grant' : 'Revoke'} ${pending.row.title}?` : ''}
        body={
          pending?.kind === 'grant'
            ? 'The grant is recorded in the consent history. If the app is running it is restarted with it.'
            : 'The revocation is recorded in the consent history. If the app is running it is restarted without it.'
        }
        confirmLabel={pending?.kind === 'grant' ? 'Grant' : 'Revoke'}
        danger={pending?.kind === 'revoke' || pending?.row.elevated === true}
        icon={pending?.row.elevated ? <AlertTriangle className="w-[18px] h-[18px]" /> : undefined}
        busy={busy}
        error={error}
        onConfirm={confirm}
        onCancel={() => {
          setPending(null);
          setError(null);
        }}
      >
        {pending?.kind === 'grant' && pending.row.impact && (
          <p className="mt-3 mb-0 text-sm text-text-strong">{pending.row.impact}</p>
        )}
      </ConfirmDialog>
    </div>
  );
};
