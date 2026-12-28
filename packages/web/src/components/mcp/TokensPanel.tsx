import React, { useState } from 'react';
import type { McpCreateTokenRequest, McpProfile, McpTokenCreated, McpTokenMetadata } from '@hola/shared';

import { ConfirmDialog } from '../ui/ConfirmDialog';
import { TokenReveal } from './TokenReveal';
import { describeMcpError, formatAt } from './format';
import { ErrorNote, McpSection, Pill, Th } from './ui';
import { buttonClass, inputClass } from './styles';

type Revealed = { token: string; name: string; rotated: boolean };

/**
 * Tokens: created and rotated here, shown once, never retrievable. The reveal is
 * component state only; the list below it is metadata the server will always give.
 */
export const TokensPanel: React.FC<{
  tokens: McpTokenMetadata[] | null;
  profiles: McpProfile[] | null;
  loading: boolean;
  error: string | null;
  actions: {
    createToken: (d: McpCreateTokenRequest) => Promise<McpTokenCreated>;
    rotateToken: (id: string) => Promise<McpTokenCreated>;
    revokeToken: (id: string) => Promise<unknown>;
  };
}> = ({ tokens, profiles, loading, error, actions }) => {
  const [name, setName] = useState('');
  const [profile, setProfile] = useState('');
  const [days, setDays] = useState('90');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [pending, setPending] = useState<{ kind: 'rotate' | 'revoke'; token: McpTokenMetadata } | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const create = async () => {
    const n = name.trim();
    const d = Number(days);
    if (!n) return setFormError('Give the token a name.');
    if (!profile) return setFormError('Choose the profile this token acts as.');
    if (!Number.isInteger(d) || d < 1 || d > 365) return setFormError('Expiry is 1 to 365 days.');
    setBusy(true);
    setFormError(null);
    try {
      const created = await actions.createToken({ name: n, profile, expiresInDays: d });
      setRevealed({ token: created.token, name: created.name, rotated: false });
      setName('');
    } catch (e) {
      setFormError(describeMcpError(e, 'The token was not created.'));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    setDialogError(null);
    try {
      if (pending.kind === 'rotate') {
        const created = await actions.rotateToken(pending.token.id);
        setRevealed({ token: created.token, name: created.name, rotated: true });
      } else {
        await actions.revokeToken(pending.token.id);
      }
      setPending(null);
    } catch (e) {
      setDialogError(
        describeMcpError(e, pending.kind === 'rotate' ? 'The token was not rotated.' : 'The token was not revoked.'),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <McpSection
      title="Tokens"
      hint="A token acts as one profile. The value is shown once, when it is created or rotated."
    >
      {error ? (
        <p role="alert" className="m-0 text-[13px] text-danger">
          Could not load tokens: {error}
        </p>
      ) : loading || !tokens ? (
        <p className="m-0 text-[13px] text-text-muted">Loading tokens…</p>
      ) : tokens.length === 0 ? (
        <p className="m-0 text-[13px] text-text-muted">No tokens yet.</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full text-[13px]">
            <caption className="sr-only">MCP tokens</caption>
            <thead>
              <tr className="border-b border-border-soft">
                <Th>Name</Th>
                <Th>Profile</Th>
                <Th>Created</Th>
                <Th>Expires</Th>
                <th scope="col" className="px-3 py-2 font-medium text-left text-xs text-text-faint">
                  Last used <span className="font-normal">(updated about every two minutes)</span>
                </th>
                <Th>State</Th>
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((t) => (
                <tr key={t.id} className="border-b border-border-soft last:border-b-0 align-top">
                  <td className="px-3 py-2.5 font-medium">{t.name}</td>
                  <td className="px-3 py-2.5 font-mono">{t.profile}</td>
                  <td className="px-3 py-2.5">{formatAt(t.createdAt)}</td>
                  <td className="px-3 py-2.5">{formatAt(t.expiresAt)}</td>
                  <td className="px-3 py-2.5" data-testid="last-used">
                    {t.lastUsedAt ? formatAt(t.lastUsedAt) : 'Never'}
                  </td>
                  <td className="px-3 py-2.5">
                    <Pill tone={t.state === 'active' ? 'ok' : t.state === 'expired' ? 'warn' : 'muted'}>{t.state}</Pill>
                    {t.revokedReason && (
                      <div className="font-mono text-[12px] text-text-faint mt-0.5">{t.revokedReason}</div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right whitespace-nowrap">
                    {t.state === 'active' && (
                      <>
                        <button
                          type="button"
                          className={`${buttonClass()} mr-2`}
                          aria-label={`Rotate token ${t.name}`}
                          onClick={() => {
                            setDialogError(null);
                            setPending({ kind: 'rotate', token: t });
                          }}
                        >
                          Rotate
                        </button>
                        <button
                          type="button"
                          className={buttonClass('danger')}
                          aria-label={`Revoke token ${t.name}`}
                          onClick={() => {
                            setDialogError(null);
                            setPending({ kind: 'revoke', token: t });
                          }}
                        >
                          Revoke
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-4 pt-4 border-t border-border-soft">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[13px]">
            <span className="block mb-1 font-medium">Token name</span>
            <input
              aria-label="Token name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={64}
              className={inputClass}
            />
          </label>
          <label className="text-[13px]">
            <span className="block mb-1 font-medium">Token profile</span>
            <select
              aria-label="Token profile"
              value={profile}
              onChange={(e) => setProfile(e.target.value)}
              className={inputClass}
            >
              <option value="">Choose a profile…</option>
              {(profiles ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[13px]">
            <span className="block mb-1 font-medium">Expires in (days)</span>
            <input
              aria-label="Expires in days"
              type="number"
              min={1}
              max={365}
              value={days}
              onChange={(e) => setDays(e.target.value)}
              className={`${inputClass} w-24`}
            />
          </label>
          <button type="button" disabled={busy} onClick={() => void create()} className={buttonClass('primary')}>
            Create token
          </button>
        </div>
        {formError && <ErrorNote>{formError}</ErrorNote>}
      </div>

      <ConfirmDialog
        open={!!pending}
        title={pending?.kind === 'rotate' ? `Rotate ${pending.token.name}?` : `Revoke ${pending?.token.name ?? ''}?`}
        body={
          pending?.kind === 'rotate'
            ? 'A new token is created for the same profile and the current one stops working at once.'
            : 'Anything using this token is refused from now on. This cannot be undone.'
        }
        confirmLabel={pending?.kind === 'rotate' ? 'Rotate' : 'Revoke'}
        danger={pending?.kind === 'revoke'}
        busy={busy}
        error={dialogError}
        onConfirm={() => void confirm()}
        onCancel={() => setPending(null)}
      />

      {revealed && (
        <TokenReveal
          token={revealed.token}
          name={revealed.name}
          rotated={revealed.rotated}
          onClose={() => setRevealed(null)}
        />
      )}
    </McpSection>
  );
};
