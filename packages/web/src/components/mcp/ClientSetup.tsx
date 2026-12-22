import React, { useState } from 'react';
import { Copy } from 'lucide-react';
import type { McpClientSetup } from '@hola/shared';

import { describeMcpError } from './format';
import { McpSection, Pill } from './ui';
import { buttonClass } from './styles';

const CopyButton: React.FC<{ text: string; label: string }> = ({ text, label }) => {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <button
      type="button"
      className={buttonClass()}
      aria-label={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setState('copied');
        } catch {
          setState('failed');
        }
      }}
    >
      <Copy className="w-3.5 h-3.5" />
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy by hand' : 'Copy'}
    </button>
  );
};

/**
 * How to point a client at the platform endpoint. Only configurations a test
 * harness ran are listed, each with the token placeholder rather than a token;
 * a named client that nobody has run says NOT RUN.
 */
export const ClientSetup: React.FC<{
  data: McpClientSetup | null;
  loading: boolean;
  error: unknown;
  off: boolean;
}> = ({ data, loading, error, off }) => (
  <McpSection
    title="Client setup"
    hint="Replace the placeholder with a token from the Tokens section above. Hola never puts a token in a snippet."
  >
    {off ? (
      <p className="m-0 text-[13px] text-text-muted">Enable MCP first; the setup depends on a running endpoint.</p>
    ) : error ? (
      <p role="alert" className="m-0 text-[13px] text-danger">
        {describeMcpError(error, 'The client setup could not be read.')}
      </p>
    ) : loading || !data ? (
      <p className="m-0 text-[13px] text-text-muted">Loading…</p>
    ) : (
      <div className="space-y-4 text-[13px]">
        <div>
          <span className="text-text-faint">Endpoint </span>
          <span className="font-mono break-all">{data.endpoint}</span> <Pill>{data.exposure}</Pill>
        </div>
        {data.configurations.map((c) => (
          <div key={c.id}>
            <div className="flex items-center gap-2 mb-1">
              <span className="font-semibold">{c.label}</span>
              <Pill tone="ok">
                Proof: {c.proof} row {c.proofRow}
              </Pill>
              <div className="flex-1" />
              <CopyButton text={c.snippet} label={`Copy snippet: ${c.label}`} />
            </div>
            <pre className="m-0 overflow-x-auto bg-surface-2 border border-border rounded-lg px-3 py-2.5 text-[12.5px] font-mono whitespace-pre-wrap break-all">
              {c.snippet}
            </pre>
          </div>
        ))}
        {data.oauth && (
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="font-semibold">OAuth</span>
              <Pill tone="ok">Proof: {data.oauth.proof}</Pill>
            </div>
            <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
              <dt className="text-text-faint">Issuer</dt>
              <dd className="m-0 font-mono break-all">{data.oauth.issuer}</dd>
              <dt className="text-text-faint">Client id</dt>
              <dd className="m-0 font-mono">{data.oauth.clientId}</dd>
              <dt className="text-text-faint">Scope</dt>
              <dd className="m-0 font-mono">{data.oauth.scope}</dd>
              <dt className="text-text-faint">Redirect URIs</dt>
              <dd className="m-0 font-mono break-all">
                {data.oauth.redirectUris.map((u) => (
                  <div key={u}>{u}</div>
                ))}
              </dd>
            </dl>
          </div>
        )}
        <div>
          <div className="font-semibold mb-1">Named clients</div>
          <ul className="m-0 p-0 list-none">
            {data.namedClients.map((n) => (
              <li key={n.name} className="flex flex-wrap items-center gap-2 py-1">
                <span>{n.name}</span>
                <Pill tone="warn">{n.status}</Pill>
                <span className="text-text-muted">{n.note}</span>
              </li>
            ))}
          </ul>
        </div>
        {data.notes.length > 0 && (
          <ul className="m-0 pl-5 text-text-muted">
            {data.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}
      </div>
    )}
  </McpSection>
);
