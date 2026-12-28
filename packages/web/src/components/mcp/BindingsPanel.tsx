import React, { useState } from 'react';
import type { McpProfile, McpStatusResponse, McpSubjectBinding } from '@hola/shared';

import { ConfirmDialog } from '../ui/ConfirmDialog';
import { UUID_PATTERN, describeMcpError, formatAt } from './format';
import { ErrorNote, McpSection, Th } from './ui';
import { buttonClass, inputClass } from './styles';

/** OAuth bindings, one user at a time (group bindings are not offered). Only rendered for `manage:users`. */
export const BindingsPanel: React.FC<{
  bindings: McpSubjectBinding[] | null;
  profiles: McpProfile[] | null;
  oauth: McpStatusResponse['auth']['oauth'];
  loading: boolean;
  error: string | null;
  actions: {
    bind: (userUuid: string, profile: string) => Promise<unknown>;
    unbind: (userUuid: string) => Promise<unknown>;
  };
}> = ({ bindings, profiles, oauth, loading, error, actions }) => {
  const [user, setUser] = useState('');
  const [profile, setProfile] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<McpSubjectBinding | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const bind = async () => {
    const id = user.trim();
    if (!UUID_PATTERN.test(id)) return setFormError('User id must be a UUID, as shown in Authentik.');
    if (!profile) return setFormError('Choose the profile this user acts as.');
    setBusy(true);
    setFormError(null);
    try {
      await actions.bind(id, profile);
      setUser('');
    } catch (e) {
      setFormError(describeMcpError(e, 'The binding was not made.'));
    } finally {
      setBusy(false);
    }
  };

  const unbind = async () => {
    if (!removing) return;
    setBusy(true);
    setDialogError(null);
    try {
      await actions.unbind(removing.userUuid);
      setRemoving(null);
    } catch (e) {
      setDialogError(describeMcpError(e, 'The binding was not removed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <McpSection
      title="OAuth bindings"
      hint="A user who signs in with OAuth gets a profile only through a binding made here, one user at a time."
    >
      {error ? (
        <p role="alert" className="m-0 text-[13px] text-danger">
          Could not load bindings: {error}
        </p>
      ) : loading || !bindings ? (
        <p className="m-0 text-[13px] text-text-muted">Loading bindings…</p>
      ) : bindings.length === 0 ? (
        <p className="m-0 text-[13px] text-text-muted">No users are bound.</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full text-[13px]">
            <caption className="sr-only">OAuth bindings</caption>
            <thead>
              <tr className="border-b border-border-soft">
                <Th>User</Th>
                <Th>Profile</Th>
                <Th>Bound</Th>
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {bindings.map((b) => (
                <tr key={b.userUuid} className="border-b border-border-soft last:border-b-0">
                  <td className="px-3 py-2.5">
                    <div className="font-medium">{b.username ?? b.userUuid}</div>
                    {b.username && <div className="font-mono text-[12px] text-text-faint">{b.userUuid}</div>}
                  </td>
                  <td className="px-3 py-2.5 font-mono">{b.profile}</td>
                  <td className="px-3 py-2.5">{formatAt(b.boundAt)}</td>
                  <td className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      className={buttonClass('danger')}
                      aria-label={`Remove binding of ${b.username ?? b.userUuid}`}
                      onClick={() => {
                        setDialogError(null);
                        setRemoving(b);
                      }}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-4 pt-4 border-t border-border-soft">
        {oauth.state === 'ready' ? (
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-[13px]">
              <span className="block mb-1 font-medium">User id</span>
              <input
                aria-label="User id"
                value={user}
                onChange={(e) => setUser(e.target.value)}
                placeholder="Authentik user UUID"
                className={`${inputClass} w-[320px] font-mono`}
              />
            </label>
            <label className="text-[13px]">
              <span className="block mb-1 font-medium">Binding profile</span>
              <select
                aria-label="Binding profile"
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
            <button type="button" disabled={busy} onClick={() => void bind()} className={buttonClass('primary')}>
              Bind user
            </button>
          </div>
        ) : (
          <p className="m-0 text-[13px] text-text-muted">
            OAuth sign-in is {oauth.state === 'unavailable' ? 'unavailable' : 'not offered'} on this host, so there is
            nothing to bind.
          </p>
        )}
        {formError && <ErrorNote>{formError}</ErrorNote>}
      </div>

      <ConfirmDialog
        open={!!removing}
        title="Remove this binding?"
        body="The user is refused at the MCP endpoint until they are bound again."
        confirmLabel="Remove binding"
        danger
        busy={busy}
        error={dialogError}
        onConfirm={() => void unbind()}
        onCancel={() => setRemoving(null)}
      />
    </McpSection>
  );
};
