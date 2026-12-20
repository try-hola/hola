import React from 'react';
import type { AppMcpEndpoint } from '@hola/shared';

import { BEARER_DISCLOSURE, endpointAddress } from './format';

/**
 * The optional MCP block of the install wizard and the upgrade dialog (spec 002,
 * slice 05, D05-9, D05-10). Every endpoint starts unticked; only what the operator
 * ticks is sent as `mcpConsents`. Ticking is consent to expose that endpoint — it
 * never grants a profile access and never switches MCP on.
 */
export const McpConsentBlock: React.FC<{
  legend: string;
  endpoints: AppMcpEndpoint[];
  ticked: ReadonlySet<string>;
  onToggle: (endpointId: string, checked: boolean) => void;
  /** Optional per-endpoint note, e.g. "new" or "changed". */
  noteFor?: (endpointId: string) => string | undefined;
  intro?: string;
  /** The empty optional setting that leaves an endpoint unused (#767): shown neutrally, not offered. */
  unusedSettingFor?: (endpointId: string) => string | undefined;
}> = ({ legend, endpoints, ticked, onToggle, noteFor, intro, unusedSettingFor }) => (
  <fieldset className="mb-6 border border-border rounded-[10px] p-[14px] min-w-0">
    <legend className="px-1 text-[13.5px] font-semibold text-text-strong">{legend}</legend>
    <p className="text-[12.5px] text-text-muted mb-3 mt-0">
      {intro ?? 'Optional. Nothing is exposed unless you tick it.'} Ticking an endpoint only consents to it; it does not
      give any profile access and does not switch MCP on. Both are set later in Settings → MCP.
    </p>
    <div className="space-y-2">
      {endpoints.map((endpoint) => {
        const note = noteFor?.(endpoint.id);
        const unusedSetting = unusedSettingFor?.(endpoint.id);
        return (
          <label
            key={endpoint.id}
            data-testid={`mcp-consent-${endpoint.id}`}
            className={`flex items-start gap-3 p-[12px] border border-border rounded-[8px] bg-surface-1 ${unusedSetting ? 'cursor-default' : 'cursor-pointer'}`}
          >
            <input
              type="checkbox"
              className="mt-[3px]"
              disabled={unusedSetting !== undefined}
              checked={unusedSetting === undefined && ticked.has(endpoint.id)}
              onChange={(e) => onToggle(endpoint.id, e.target.checked)}
            />
            <span>
              <span className="block text-[13px] font-semibold text-text-strong">
                <span className="font-mono">{endpoint.id}</span>
                {note && <span className="ml-2 text-[11.5px] font-normal text-text-muted">{note}</span>}
              </span>
              <span className="block text-[12px] text-text-muted mt-[3px] font-mono">
                {endpointAddress(endpoint, endpoint.path)}
              </span>
              {unusedSetting && (
                <span className="block text-[12.5px] text-text-muted mt-[3px]">
                  Not in use: the setting <span className="font-mono">{unusedSetting}</span> is empty. Set it to offer
                  this endpoint.
                </span>
              )}
              {endpoint.auth.mode === 'bearer' && (
                <span className="block text-[12.5px] text-text-strong mt-2 bg-warning/10 border border-warning/30 rounded-[8px] p-2">
                  {BEARER_DISCLOSURE} The credential is read from{' '}
                  <span className="font-mono">{endpoint.auth.secretEnv}</span>.
                </span>
              )}
            </span>
          </label>
        );
      })}
    </div>
  </fieldset>
);
