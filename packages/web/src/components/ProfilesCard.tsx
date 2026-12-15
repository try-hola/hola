import React, { useEffect, useMemo, useState } from 'react';

import { ConfirmDialog } from './ui/ConfirmDialog';
import { ProfileOptions } from './ProfileOptions';
import { useDeploymentProfilesApi } from '../hooks/useDeploymentProfilesApi';

const BTN =
  'h-[34px] px-[13px] flex items-center gap-[7px] bg-surface-2 text-text-strong border border-border rounded-lg text-[13px] font-semibold hover:border-primary transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

function sameSet(a: ReadonlySet<string>, b: readonly string[]): boolean {
  return a.size === b.length && b.every((k) => a.has(k));
}

/**
 * "Optional services" on the deployment Overview tab (#702): one checkbox per
 * Compose profile the active release declares, ticked for the ones this app
 * runs, and an Apply that replaces the selection. Turning a profile off on a
 * running app stops and removes the services only it ran, so that asks first.
 * Renders nothing for an app that declares no profiles.
 */
export const ProfilesCard: React.FC<{ deploymentId: string; running: boolean }> = ({ deploymentId, running }) => {
  const { data, loading, error, setProfiles, saving } = useDeploymentProfilesApi(deploymentId);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Re-seed from the server whenever its selection changes (after an apply,
  // or another operator's change).
  const serverSelected = useMemo(() => data?.selected ?? [], [data]);
  useEffect(() => {
    setSelected(new Set(serverSelected));
  }, [serverSelected]);

  if (loading && !data) return null;
  if (!data) {
    return error ? (
      <div className="bg-surface-1 border border-border rounded-card p-5 text-[13px] text-text-muted">
        <div className="font-semibold text-[13.5px] text-text-strong">Optional services</div>
        <div className="mt-1">{`Could not load them: ${error}`}</div>
      </div>
    ) : null;
  }
  if (data.declared.length === 0) return null;

  const dirty = !sameSet(selected, serverSelected);
  const turningOff = data.declared.filter((p) => serverSelected.includes(p.key) && !selected.has(p.key));

  const apply = async () => {
    setApplyError(null);
    setNotice(null);
    try {
      const keys = data.declared.filter((p) => selected.has(p.key)).map((p) => p.key);
      const res = await setProfiles(keys);
      setConfirming(false);
      const warning = res.warnings?.[0];
      setNotice(warning ?? (res.jobId ? 'Applying the change: the affected services are restarting.' : 'Saved.'));
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : 'Could not change the optional services.');
    }
  };

  return (
    <div className="bg-surface-1 border border-border rounded-card p-5" data-testid="profiles-card">
      <div className="font-semibold text-[15px] mb-1">Optional services</div>
      <p className="text-[12.5px] text-text-muted mb-3">
        Turn an optional service on or off. Turning one off stops and removes its containers; its data is kept.
      </p>
      <ProfileOptions
        profiles={data.declared}
        selected={selected}
        disabled={saving}
        onToggle={(key, checked) => {
          setSelected((prev) => {
            const next = new Set(prev);
            if (checked) next.add(key);
            else next.delete(key);
            return next;
          });
        }}
      />
      {applyError && !confirming && (
        <div role="alert" className="mt-3 text-[12.5px] text-danger">{applyError}</div>
      )}
      {notice && <div className="mt-3 text-[12.5px] text-text-muted">{notice}</div>}
      <div className="flex gap-2 mt-3">
        <button
          type="button"
          className={BTN}
          disabled={!dirty || saving}
          onClick={() => {
            if (running && turningOff.length > 0) {
              setApplyError(null);
              setConfirming(true);
            } else {
              void apply();
            }
          }}
        >
          {saving ? 'Applying…' : 'Apply'}
        </button>
        {dirty && (
          <button type="button" className={BTN} disabled={saving} onClick={() => setSelected(new Set(serverSelected))}>
            Reset
          </button>
        )}
      </div>
      <ConfirmDialog
        open={confirming}
        title="Turn off optional services?"
        body={`${turningOff.map((p) => p.label).join(', ')} will be stopped and removed. Their data is kept, so turning them back on later finds it again.`}
        confirmLabel="Turn off and apply"
        danger
        busy={saving}
        error={applyError}
        onConfirm={() => void apply()}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
};
