import React, { useState } from 'react';
import type { McpProfile, McpProfileGrant, McpTargetRow, McpToolObservations } from '@hola/shared';

import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ProfileGrantEditor } from './ProfileGrantEditor';
import { describeMcpError, profileIdProblem } from './format';
import { ErrorNote, McpSection } from './ui';
import { buttonClass, inputClass } from './styles';

/** Connection profiles: what a credential may call. Default deny; a profile with no grants sees nothing. */
export const ProfilesPanel: React.FC<{
  profiles: McpProfile[] | null;
  loading: boolean;
  error: string | null;
  targets: McpTargetRow[];
  observations: McpToolObservations | null;
  actions: {
    createProfile: (d: { id: string; name: string }) => Promise<unknown>;
    renameProfile: (id: string, name: string) => Promise<unknown>;
    setGrants: (id: string, grants: McpProfileGrant[]) => Promise<unknown>;
    removeProfile: (id: string) => Promise<unknown>;
  };
}> = ({ profiles, loading, error, targets, observations, actions }) => {
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<McpProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const create = async () => {
    const problem = profileIdProblem(id.trim());
    if (problem) return setFormError(problem);
    if (!name.trim()) return setFormError('Give the profile a name.');
    setBusy(true);
    setFormError(null);
    try {
      await actions.createProfile({ id: id.trim(), name: name.trim() });
      setId('');
      setName('');
    } catch (e) {
      setFormError(describeMcpError(e, 'The profile was not created.'));
    } finally {
      setBusy(false);
    }
  };

  const rename = async () => {
    if (!renaming) return;
    setBusy(true);
    setDialogError(null);
    try {
      await actions.renameProfile(renaming.id, renaming.name.trim());
      setRenaming(null);
    } catch (e) {
      setDialogError(describeMcpError(e, 'The profile was not renamed.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    setDialogError(null);
    try {
      await actions.removeProfile(deleting.id);
      if (editing === deleting.id) setEditing(null);
      setDeleting(null);
    } catch (e) {
      setDialogError(describeMcpError(e, 'The profile was not deleted.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <McpSection title="Connection profiles" hint="A profile says which targets, and which tools of them, a credential may call. A credential with no profile sees nothing.">
      {error ? (
        <p role="alert" className="m-0 text-[13px] text-danger">Could not load profiles: {error}</p>
      ) : loading || !profiles ? (
        <p className="m-0 text-[13px] text-text-muted">Loading profiles…</p>
      ) : profiles.length === 0 ? (
        <p className="m-0 text-[13px] text-text-muted">No profiles yet.</p>
      ) : (
        <ul className="m-0 p-0 list-none">
          {profiles.map((p) => (
            <li key={p.id} className="py-2.5 border-b border-border-soft last:border-b-0">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] font-medium">{p.name}</div>
                  <div className="text-[12px] text-text-faint">
                    <span className="font-mono">{p.id}</span> · {p.grants.length} grants · {p.tokenCount} tokens · {p.bindingCount} bindings
                  </div>
                </div>
                <button type="button" className={buttonClass()} aria-label={`Edit grants of ${p.name}`} onClick={() => setEditing(editing === p.id ? null : p.id)}>
                  {editing === p.id ? 'Close' : 'Edit grants'}
                </button>
                <button type="button" className={buttonClass()} aria-label={`Rename ${p.name}`} onClick={() => { setDialogError(null); setRenaming({ id: p.id, name: p.name }); }}>
                  Rename
                </button>
                <button type="button" className={buttonClass('danger')} aria-label={`Delete ${p.name}`} onClick={() => { setDialogError(null); setDeleting(p); }}>
                  Delete
                </button>
              </div>
              {editing === p.id && (
                <ProfileGrantEditor profile={p} targets={targets} observations={observations} setGrants={actions.setGrants} />
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 pt-4 border-t border-border-soft">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[13px]">
            <span className="block mb-1 font-medium">Profile id</span>
            <input aria-label="Profile id" value={id} onChange={(e) => setId(e.target.value)} className={`${inputClass} font-mono`} />
          </label>
          <label className="text-[13px]">
            <span className="block mb-1 font-medium">Profile name</span>
            <input aria-label="Profile name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
          </label>
          <button type="button" disabled={busy} onClick={() => void create()} className={buttonClass('primary')}>Create profile</button>
        </div>
        {formError && <ErrorNote>{formError}</ErrorNote>}
      </div>

      <ConfirmDialog
        open={!!renaming}
        title={`Rename ${renaming?.id ?? ''}`}
        confirmLabel="Rename"
        busy={busy}
        confirmDisabled={!renaming?.name.trim()}
        error={dialogError}
        onConfirm={() => void rename()}
        onCancel={() => setRenaming(null)}
      >
        <label className="mt-4 block text-[13px]">
          New name
          <input value={renaming?.name ?? ''} onChange={(e) => setRenaming((r) => (r ? { ...r, name: e.target.value } : r))} className={`${inputClass} mt-1 w-full`} />
        </label>
      </ConfirmDialog>
      <ConfirmDialog
        open={!!deleting}
        title={`Delete ${deleting?.name ?? ''}?`}
        body={`Its ${deleting?.tokenCount ?? 0} tokens are revoked and its ${deleting?.bindingCount ?? 0} bindings are removed.`}
        confirmLabel="Delete profile"
        danger
        busy={busy}
        error={dialogError}
        onConfirm={() => void remove()}
        onCancel={() => setDeleting(null)}
      />
    </McpSection>
  );
};
