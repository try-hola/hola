import React, { useState } from 'react';
import type { McpAuditPage } from '@hola/shared';

import { useMcpAudit } from '../../hooks/useMcpApi';
import { AUDIT_LABEL, describeMcpError, formatAt } from './format';
import { McpSection, Pill } from './ui';
import { buttonClass } from './styles';

type Source = 'control' | 'decisions';

const Panel: React.FC<{ source: Source }> = ({ source }) => {
  const audit = useMcpAudit(source, true);
  const pages = audit.pages;

  if (audit.error) return <p role="alert" className="m-0 text-[13px] text-danger">{describeMcpError(audit.errorValue, audit.error)}</p>;
  if (audit.loading) return <p className="m-0 text-[13px] text-text-muted">Loading…</p>;

  const control = pages.filter((p): p is Extract<McpAuditPage, { source: 'control' }> => p.source === 'control');
  const decisions = pages.filter((p): p is Extract<McpAuditPage, { source: 'decisions' }> => p.source === 'decisions');
  const events = control.flatMap((p) => p.events);
  const entries = decisions.flatMap((p) => p.entries);
  const dropped = decisions.reduce((n, p) => n + p.dropped, 0);
  const adapter = decisions.at(-1)?.adapter;

  return (
    <div>
      {source === 'decisions' && adapter === 'absent' && (
        <p className="m-0 mb-2 text-[13px] text-text-muted">The adapter is not running, so there are no decisions to show.</p>
      )}
      {source === 'decisions' && adapter === 'unreadable' && (
        <p className="m-0 mb-2 text-[13px] text-warning">The adapter’s log could not be read, so this list may be missing decisions.</p>
      )}
      {source === 'control' ? (
        events.length === 0 ? (
          <p className="m-0 text-[13px] text-text-muted">No control-plane events recorded.</p>
        ) : (
          <ol className="m-0 p-0 list-none" aria-label="Control events, newest first">
            {events.map((e, i) => (
              <li key={`${e.at}-${e.action}-${i}`} className="py-2 border-b border-border-soft last:border-b-0 text-[13px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{AUDIT_LABEL[e.action] ?? e.action}</span>
                  {e.outcome && <Pill tone={e.outcome === 'ok' || e.outcome === 'confirmed' ? 'ok' : 'warn'}>{e.outcome}</Pill>}
                  {e.target && <span className="font-mono text-text-muted">{e.target}</span>}
                </div>
                <div className="text-[12px] text-text-faint">
                  <time dateTime={e.at}>{formatAt(e.at)}</time>
                  {e.by && ` · by ${e.by}`}
                  {e.reason && <> · <span className="font-mono">{e.reason}</span></>}
                  {e.counts && ` · ${e.counts.targets ?? 0} targets, ${e.counts.tools ?? 0} tools`}
                </div>
              </li>
            ))}
          </ol>
        )
      ) : entries.length === 0 ? (
        adapter === 'read' && <p className="m-0 text-[13px] text-text-muted">No decisions in the adapter’s recent log.</p>
      ) : (
        <ol className="m-0 p-0 list-none" aria-label="Decisions, newest first">
          {entries.map((d) => (
            <li key={`${d.time}-${d.correlationId}`} className="py-2 border-b border-border-soft last:border-b-0 text-[13px]">
              <div className="flex flex-wrap items-center gap-2">
                <Pill tone={d.status < 300 ? 'ok' : 'warn'}>{d.status}</Pill>
                {d.reason && <span className="font-mono">{d.reason}</span>}
                {d.profile && <span className="text-text-muted">profile {d.profile}</span>}
              </div>
              <div className="text-[12px] text-text-faint">
                <time dateTime={d.time}>{formatAt(d.time)}</time> · {d.latencyMs} ms
                {d.principal && ` · ${d.principal}`}
                {d.tokenId && <> · token <span className="font-mono">{d.tokenId}</span></>}
                {d.via && ` · via ${d.via}`}
              </div>
            </li>
          ))}
        </ol>
      )}
      {dropped > 0 && <p className="m-0 mt-2 text-[12.5px] text-text-muted">{dropped} lines were not readable and are left out.</p>}
      {audit.hasMore && (
        <button type="button" disabled={audit.loadingMore} onClick={() => void audit.loadMore()} className={`${buttonClass()} mt-3`}>
          Load older
        </button>
      )}
    </div>
  );
};

/** The audit view: what the control plane did (control), and what the adapter decided on each call (decisions). */
export const AuditTabs: React.FC = () => {
  const [source, setSource] = useState<Source>('control');
  const tab = (id: Source, label: string) => (
    <button
      type="button"
      role="tab"
      id={`mcp-audit-tab-${id}`}
      aria-selected={source === id}
      aria-controls="mcp-audit-panel"
      onClick={() => setSource(id)}
      className={`px-3 h-[32px] text-[13px] font-semibold border-b-2 ${source === id ? 'border-primary text-text-strong' : 'border-transparent text-text-muted hover:text-text-strong'}`}
    >
      {label}
    </button>
  );
  return (
    <McpSection title="Audit" hint="Newest first. Names and ids only; no token, tool argument or response body is recorded.">
      <div role="tablist" aria-label="Audit source" className="flex gap-1 mb-3 border-b border-border-soft">
        {tab('control', 'Control')}
        {tab('decisions', 'Decisions')}
      </div>
      <div role="tabpanel" id="mcp-audit-panel" aria-labelledby={`mcp-audit-tab-${source}`}>
        <Panel key={source} source={source} />
      </div>
    </McpSection>
  );
};
