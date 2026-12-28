import React from 'react';
import type { McpTargetRow } from '@hola/shared';

import { McpSection, Pill, Th } from './ui';
import { participationLabel } from './format';

const toolsText = (t: McpTargetRow['tools']): string => {
  if (!t) return 'Not listed yet';
  return `${t.count} tools${t.longNames > 0 ? `, ${t.longNames} over 64 characters` : ''}, ${t.listed ? 'listed' : 'not listed'}`;
};

/**
 * Every declared MCP endpoint of every deployment. The app's own state and the
 * target's state are separate columns on purpose: a stopped app and a withdrawn
 * target are different facts, and two deployments of one app are told apart by
 * deployment name and id, endpoint id and target id.
 */
export const TargetsTable: React.FC<{ rows: McpTargetRow[] | null; loading: boolean; error: string | null }> = ({
  rows,
  loading,
  error,
}) => (
  <McpSection title="Targets" hint="The MCP endpoints apps declare. Consent is given per app, on the app's page.">
    {error ? (
      <p role="alert" className="m-0 text-[13px] text-danger">
        Could not load targets: {error}
      </p>
    ) : loading || !rows ? (
      <p className="m-0 text-[13px] text-text-muted">Loading targets…</p>
    ) : rows.length === 0 ? (
      <p className="m-0 text-[13px] text-text-muted">No installed app declares an MCP endpoint.</p>
    ) : (
      <div className="relative overflow-x-auto">
        <table className="w-full text-[13px]">
          <caption className="sr-only">MCP targets</caption>
          <thead>
            <tr className="border-b border-border-soft">
              <Th>App and deployment</Th>
              <Th>Endpoint</Th>
              <Th>Target id</Th>
              <Th>Participation</Th>
              <Th>Target state</Th>
              <Th>App state</Th>
              <Th>Tools</Th>
              <Th>Profiles</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={`${r.deploymentId}/${r.endpointId}`}
                className="border-b border-border-soft last:border-b-0 align-top"
              >
                <td className="px-3 py-2.5">
                  <div className="font-medium">{r.deploymentName ?? r.app}</div>
                  <div className="text-[12px] text-text-faint">{r.app}</div>
                  <div className="font-mono text-[12px] text-text-faint">{r.deploymentId}</div>
                </td>
                <td className="px-3 py-2.5 font-mono">{r.endpointId}</td>
                <td className="px-3 py-2.5 font-mono">
                  {r.targetId ?? <span className="font-sans text-text-faint">Not consented</span>}
                </td>
                <td className="px-3 py-2.5">{participationLabel(r.participation)}</td>
                <td className="px-3 py-2.5" data-testid="target-state">
                  {r.target ? (
                    <>
                      <Pill tone={r.target.state === 'active' ? 'ok' : r.target.state === 'degraded' ? 'bad' : 'muted'}>
                        {r.target.state}
                      </Pill>
                      {r.target.reason && (
                        <div className="font-mono text-[12px] text-text-muted mt-0.5">{r.target.reason}</div>
                      )}
                    </>
                  ) : (
                    <span className="text-text-faint">None</span>
                  )}
                </td>
                <td className="px-3 py-2.5" data-testid="app-state">
                  {r.appState}
                </td>
                <td className="px-3 py-2.5" data-testid="tools">
                  {toolsText(r.tools)}
                </td>
                <td className="px-3 py-2.5">{r.grantedProfiles}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </McpSection>
);
