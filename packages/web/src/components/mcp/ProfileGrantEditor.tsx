import React, { useMemo, useState } from 'react';
import { AlertTriangle, Trash2 } from 'lucide-react';
import type { McpProfile, McpProfileGrant, McpTargetRow, McpToolObservations } from '@hola/shared';

import { ConfirmDialog } from '../ui/ConfirmDialog';
import { TOOL_NAME_PATTERN, describeMcpError } from './format';
import { ErrorNote, OkNote, Pill } from './ui';
import { buttonClass, inputClass } from './styles';

type Mode = 'tools' | 'all';

const keyOf = (deploymentId: string, endpointId: string) => `${deploymentId}/${endpointId}`;
const plain = (g: McpProfile['grants'][number]): McpProfileGrant => ({
  deploymentId: g.deploymentId,
  endpointId: g.endpointId,
  targetId: g.targetId,
  tools: g.tools,
});

/** The risk text for an all-tools grant: it must say that later tools are callable without another consent. */
const AllToolsDialog: React.FC<{
  target: string;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ target, busy, error, onConfirm, onCancel }) => {
  const [understood, setUnderstood] = useState(false);
  return (
    <ConfirmDialog
      open
      title={`Grant all tools of ${target}?`}
      body="This profile will be able to call every tool this app offers now, and every tool it adds later."
      confirmLabel="Grant all tools"
      danger
      icon={<AlertTriangle className="w-[18px] h-[18px]" />}
      confirmDisabled={!understood}
      busy={busy}
      error={error}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p className="mt-3 mb-0 text-sm text-text-strong">
        Future tools become callable without another consent. Hola lists the names an app adds after this grant so you can review them, but it does not hold them back.
      </p>
      <label className="mt-3 flex items-start gap-2 text-sm cursor-pointer">
        <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-1" />
        <span>I understand that this grant covers tools that do not exist yet.</span>
      </label>
    </ConfirmDialog>
  );
};

/**
 * One profile's grants (spec 002, slice 05, owner decision on Pending 7).
 *
 * The editor pre-selects nothing: no target, no tool. A grant is an exact list of
 * names the operator ticks from an operator-requested listing or types by hand
 * (checked against the tool-name grammar). All-tools is a separate choice behind a
 * risk dialog, and `acknowledgedAt` is only created when that dialog is confirmed.
 * Nothing here turns an exact grant into all-tools or adds a target by itself.
 */
export const ProfileGrantEditor: React.FC<{
  profile: McpProfile;
  targets: McpTargetRow[];
  observations: McpToolObservations | null;
  setGrants: (id: string, grants: McpProfileGrant[]) => Promise<unknown>;
}> = ({ profile, targets, observations, setGrants }) => {
  const consented = useMemo(() => targets.filter((t) => t.targetId), [targets]);
  const [picked, setPicked] = useState('');
  const [mode, setMode] = useState<Mode>('tools');
  const [ticked, setTicked] = useState<string[]>([]);
  const [typed, setTyped] = useState('');
  const [typedProblem, setTypedProblem] = useState<string | null>(null);
  const [riskOpen, setRiskOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const row = consented.find((t) => keyOf(t.deploymentId, t.endpointId) === picked);
  const existing = row ? profile.grants.find((g) => g.deploymentId === row.deploymentId && g.endpointId === row.endpointId) : undefined;
  const observed = row?.targetId ? (observations?.targets.find((t) => t.targetId === row.targetId)?.names ?? []) : [];
  // Names to offer: what a listing saw, plus anything already in the grant or typed by hand.
  const offered = [...new Set([...observed, ...ticked])].sort();
  const reviews = (observations?.reviews ?? []).filter((r) => r.profile === profile.id && r.added.length > 0);

  const pick = (value: string) => {
    setPicked(value);
    setError(null);
    setNotice(null);
    setTypedProblem(null);
    setTyped('');
    setRiskOpen(false);
    const r = consented.find((t) => keyOf(t.deploymentId, t.endpointId) === value);
    const g = r ? profile.grants.find((x) => x.deploymentId === r.deploymentId && x.endpointId === r.endpointId) : undefined;
    // Showing what the grant already holds is not pre-selection; a new grant starts empty.
    setTicked(g?.tools.kind === 'tools' ? [...g.tools.names] : []);
    setMode(g?.tools.kind === 'all' ? 'all' : 'tools');
  };

  const toggle = (name: string) => setTicked((cur) => (cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name]));

  const addTyped = () => {
    const name = typed.trim();
    if (!TOOL_NAME_PATTERN.test(name)) {
      setTypedProblem('Tool names use letters, digits, underscore, dot and hyphen, 1 to 128 characters.');
      return;
    }
    setTypedProblem(null);
    setTicked((cur) => (cur.includes(name) ? cur : [...cur, name]));
    setTyped('');
  };

  const send = async (next: McpProfileGrant[], okText: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await setGrants(profile.id, next);
      setNotice(okText);
      setRiskOpen(false);
    } catch (e) {
      setError(describeMcpError(e, 'The grant was refused.'));
    } finally {
      setBusy(false);
    }
  };

  // The other grants go back as they are, except a stale one: the server refuses a grant whose target id
  // changed, so resending it would refuse every save and remove on this profile (the CLI drops them too).
  const others = (except: { deploymentId: string; endpointId: string } | undefined) =>
    profile.grants.filter((g) => !(except && g.deploymentId === except.deploymentId && g.endpointId === except.endpointId));
  const keptOf = (list: McpProfile['grants']) => list.filter((g) => g.state !== 'stale').map(plain);
  const droppedNote = (list: McpProfile['grants']) => {
    const n = list.filter((g) => g.state === 'stale').length;
    return n ? ` ${n} stale grant${n > 1 ? 's' : ''} whose target no longer exists ${n > 1 ? 'were' : 'was'} dropped.` : '';
  };
  const withoutPicked = () => keptOf(others(row));

  const save = () => {
    if (!row?.targetId) return;
    if (mode === 'all') {
      setRiskOpen(true);
      return;
    }
    const grant: McpProfileGrant = {
      deploymentId: row.deploymentId,
      endpointId: row.endpointId,
      targetId: row.targetId,
      tools: { kind: 'tools', names: [...ticked].sort() },
    };
    void send([...withoutPicked(), grant], `Grant saved.${droppedNote(others(row))}`);
  };

  const confirmAll = () => {
    if (!row?.targetId) return;
    const grant: McpProfileGrant = {
      deploymentId: row.deploymentId,
      endpointId: row.endpointId,
      targetId: row.targetId,
      tools: { kind: 'all', acknowledgedAt: new Date().toISOString() },
    };
    void send([...withoutPicked(), grant], `All-tools grant saved.${droppedNote(others(row))}`);
  };

  const remove = (g: McpProfile['grants'][number]) => void send(keptOf(others(g)), `Grant removed.${droppedNote(others(g))}`);

  const canSave = !!row && !busy && (mode === 'all' || ticked.length > 0);

  return (
    <section aria-label={`Grants of ${profile.name}`} className="mt-3 border border-border-soft rounded-[10px] p-4 bg-surface-0">
      <h3 className="m-0 mb-2 text-[13.5px] font-semibold">Grants of {profile.name}</h3>

      {profile.grants.length === 0 ? (
        <p className="m-0 mb-3 text-[13px] text-text-muted">This profile can call nothing yet.</p>
      ) : (
        <ul className="m-0 mb-3 p-0 list-none">
          {profile.grants.map((g) => {
            const label = targets.find((t) => t.deploymentId === g.deploymentId && t.endpointId === g.endpointId);
            return (
              <li key={keyOf(g.deploymentId, g.endpointId)} className="flex items-start gap-3 py-1.5 border-b border-border-soft last:border-b-0 text-[13px]">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    {label?.deploymentName ?? g.deploymentId} <span className="font-mono text-text-faint">{g.endpointId}</span>{' '}
                    {g.state === 'stale' && <Pill tone="warn">stale</Pill>}
                  </div>
                  <div className="text-text-muted">
                    {g.tools.kind === 'all' ? 'All tools, including future ones' : `${g.tools.names.length} tools: ${g.tools.names.join(', ')}`}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => remove(g)}
                  aria-label={`Remove grant for ${g.deploymentId} / ${g.endpointId}`}
                  className={buttonClass('danger')}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {reviews.length > 0 && (
        <div data-testid="all-tools-review" className="mb-3 text-[13px] bg-warning/10 border border-warning/30 rounded-[9px] px-3 py-2">
          <div className="font-semibold">New tools since you granted all tools</div>
          {reviews.map((r) => (
            <div key={r.targetId} className="text-text-muted">
              <span className="font-mono">{r.targetId}</span>: {r.added.join(', ')}
            </div>
          ))}
        </div>
      )}

      <div className="space-y-3">
        <label className="block text-[13px]">
          <span className="block mb-1 font-medium">Target</span>
          <select aria-label="Target" value={picked} onChange={(e) => pick(e.target.value)} className={`${inputClass} w-full`}>
            <option value="">Choose a target…</option>
            {consented.map((t) => (
              <option key={keyOf(t.deploymentId, t.endpointId)} value={keyOf(t.deploymentId, t.endpointId)}>
                {t.deploymentName ?? t.app} ({t.deploymentId}) · {t.endpointId} · {t.targetId}
              </option>
            ))}
          </select>
        </label>

        {row && (
          <>
            <fieldset className="m-0 p-0 border-0">
              <legend className="text-[13px] font-medium mb-1">Tools</legend>
              <div className="flex flex-col gap-1">
                <label className="flex items-center gap-2 text-[13px] cursor-pointer">
                  <input type="radio" name={`scope-${profile.id}`} checked={mode === 'tools'} onChange={() => setMode('tools')} />
                  Exact tools (recommended)
                </label>
                <label className="flex items-center gap-2 text-[13px] cursor-pointer">
                  <input type="radio" name={`scope-${profile.id}`} checked={mode === 'all'} onChange={() => setMode('all')} />
                  All tools
                </label>
              </div>
            </fieldset>

            {mode === 'tools' && (
              <div>
                {offered.length === 0 ? (
                  <p className="m-0 mb-2 text-[13px] text-text-muted">
                    No tool names are known for this target yet. List its tools below, or type the names you want.
                  </p>
                ) : (
                  <div className="mb-2 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1">
                    {offered.map((name) => (
                      <label key={name} className="flex items-center gap-2 text-[13px] font-mono cursor-pointer">
                        <input type="checkbox" checked={ticked.includes(name)} onChange={() => toggle(name)} />
                        {name}
                      </label>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <input
                    aria-label="Tool name"
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addTyped();
                      }
                    }}
                    placeholder="a tool name"
                    className={`${inputClass} flex-1 font-mono`}
                  />
                  <button type="button" onClick={addTyped} className={buttonClass()}>Add name</button>
                </div>
                {typedProblem && <ErrorNote>{typedProblem}</ErrorNote>}
              </div>
            )}

            {existing?.state === 'stale' && (
              <p className="m-0 text-[12.5px] text-text-muted">The saved grant was made for an earlier target id; saving replaces it for the current one.</p>
            )}

            <div>
              <button type="button" disabled={!canSave} onClick={save} className={buttonClass('primary')}>Save grant</button>
            </div>
          </>
        )}
      </div>

      {error && !riskOpen && !typedProblem && <ErrorNote>{error}</ErrorNote>}
      {notice && <OkNote>{notice}</OkNote>}

      {riskOpen && row && (
        <AllToolsDialog
          target={`${row.deploymentName ?? row.app} / ${row.endpointId}`}
          busy={busy}
          error={error}
          onConfirm={confirmAll}
          onCancel={() => {
            setRiskOpen(false);
            setError(null);
          }}
        />
      )}
    </section>
  );
};
