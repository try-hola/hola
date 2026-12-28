import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ChevronLeft, LogOut } from 'lucide-react';
import type { BrowserSessionSummary } from '@hola/shared';

import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { useSessionsApi } from '../hooks/useSessionsApi';

const formatAt = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type Pending = { kind: 'one'; session: BrowserSessionSummary } | { kind: 'others'; count: number };

/**
 * Browser sessions (spec 012, #662): every signed-in dashboard session, with
 * revoke-one and revoke-all-others. Administrator only — the server refuses
 * anyone else, and that refusal is what this page shows. The session this page
 * was loaded with is marked and cannot be revoked here (Sign out ends it).
 */
export const Sessions: React.FC = () => {
  const { data, loading, error, revoke, revokeOthers } = useSessionsApi();
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const sessions = data?.items ?? [];
  const others = sessions.filter((s) => !s.current);

  const open = (p: Pending) => {
    setActionError(null);
    setNotice(null);
    setPending(p);
  };

  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    setActionError(null);
    try {
      if (pending.kind === 'one') {
        await revoke(pending.session.id);
        setNotice(`Revoked the session of ${pending.session.principalName ?? pending.session.principalId}.`);
        setPending(null);
      } else {
        const res = await revokeOthers(sessions);
        if (res.failed.length) {
          // Keep the dialog open with every failure named: a partial clean-up
          // reported as done would leave a browser signed in unnoticed.
          setActionError(
            `Revoked ${res.revoked} of ${res.revoked + res.failed.length}. Not revoked: ${res.failed
              .map((f) => `${f.session.principalName ?? f.session.principalId} (${f.message})`)
              .join('; ')}`,
          );
        } else {
          setNotice(res.revoked === 1 ? 'Revoked 1 other session.' : `Revoked ${res.revoked} other sessions.`);
          setPending(null);
        }
      }
    } catch (e) {
      setActionError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="animate-fadein max-w-[860px]">
      <Link
        to="/settings"
        className="inline-flex items-center gap-1 max-sm:min-h-11 text-[13px] text-text-muted hover:text-text-strong mb-3 max-sm:mb-1"
      >
        <ChevronLeft className="w-4 h-4" />
        Settings
      </Link>
      <div className="mb-[22px] flex max-sm:flex-col sm:items-end justify-between gap-4">
        <div>
          <h1 className="m-0 text-2xl font-semibold tracking-[-0.02em]">Browser sessions</h1>
          <p className="mt-1.5 text-text-muted text-sm">
            Dashboards signed in with the admin key. Revoking a session signs that browser out at its next request.
          </p>
        </div>
        <button
          type="button"
          disabled={loading || !!error || others.length === 0}
          onClick={() => open({ kind: 'others', count: others.length })}
          className="flex-none h-11 sm:h-[36px] px-[13px] inline-flex items-center self-start sm:self-auto gap-[7px] whitespace-nowrap bg-surface-2 text-danger border border-border rounded-lg text-[13px] font-semibold hover:border-danger transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <LogOut className="w-4 h-4" />
          Revoke all other sessions
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className="mb-4 text-[13px] text-text-strong bg-surface-1 border border-border rounded-card px-4 py-3"
        >
          {notice}
        </div>
      )}

      {error ? (
        <div
          role="alert"
          className="bg-danger-weak border border-danger/20 text-danger rounded-card p-4 text-sm flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 flex-none" />
          <span>Could not load sessions: {error}</span>
        </div>
      ) : loading ? (
        <p className="text-sm text-text-muted">Loading sessions…</p>
      ) : sessions.length === 0 ? (
        <p className="text-sm text-text-muted">No browser sessions are signed in.</p>
      ) : (
        // A six-column table does not fit a phone: it scrolls sideways inside its
        // card there, which keeps the real table semantics screen readers use.
        <div className="bg-surface-1 border border-border rounded-card relative overflow-x-auto">
          <table className="w-full min-w-[720px] md:min-w-0 text-[13px]">
            <caption className="sr-only">Signed-in browser sessions</caption>
            <thead>
              <tr className="text-left text-xs text-text-faint border-b border-border-soft">
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Who
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Browser
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Signed in
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Last seen
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Expires
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => {
                const who = s.principalName ?? s.principalId;
                return (
                  <tr key={s.id} className="border-b border-border-soft last:border-b-0 align-top">
                    <td className="px-4 py-3">
                      <div className="font-medium">{who}</div>
                      {s.current && (
                        <span className="inline-flex mt-1 px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold text-primary bg-primary/10">
                          This browser
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-text-muted">
                      <div className="break-all">{s.userAgent ?? 'Unknown browser'}</div>
                      {s.ip && <div className="font-mono text-[12px] text-text-faint">{s.ip}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <time dateTime={s.createdAt}>{formatAt(s.createdAt)}</time>
                    </td>
                    <td className="px-4 py-3">
                      <time dateTime={s.lastSeenAt}>{formatAt(s.lastSeenAt)}</time>
                    </td>
                    <td className="px-4 py-3">
                      <time dateTime={s.expiresAt}>{formatAt(s.expiresAt)}</time>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {!s.current && (
                        <button
                          type="button"
                          onClick={() => open({ kind: 'one', session: s })}
                          aria-label={`Revoke session of ${who}${s.userAgent ? ` on ${s.userAgent}` : ''}`}
                          className="h-11 md:h-[30px] px-[11px] inline-flex items-center whitespace-nowrap bg-surface-2 text-danger border border-border rounded-lg text-[12.5px] font-semibold hover:border-danger transition-colors"
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={!!pending}
        title={
          pending?.kind === 'one'
            ? `Revoke the session of ${pending.session.principalName ?? pending.session.principalId}?`
            : `Revoke ${pending?.count === 1 ? '1 other session' : `${pending?.count ?? 0} other sessions`}?`
        }
        body={
          pending?.kind === 'one'
            ? 'That browser is signed out at its next request and has to sign in again.'
            : 'Every other browser is signed out at its next request. This browser stays signed in.'
        }
        confirmLabel="Revoke"
        danger
        busy={busy}
        error={actionError}
        onConfirm={confirm}
        onCancel={() => {
          setPending(null);
          setActionError(null);
        }}
      />
    </div>
  );
};
