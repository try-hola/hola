import React, { useState } from 'react';
import type { McpToolListing } from '@hola/shared';

import { describeMcpError, formatAt } from './format';
import { ErrorNote, McpSection } from './ui';
import { buttonClass, inputClass } from './styles';

/**
 * List a target's tools with a credential the operator holds (owner decision on
 * Pending 10). The credential goes into a password field, is sent once, and is
 * cleared whether the request worked or not; nothing here stores or shows it.
 */
export const ToolListingForm: React.FC<{
  listTools: (credential: string) => Promise<McpToolListing>;
  disabledReason?: string;
}> = ({ listTools, disabledReason }) => {
  const [credential, setCredential] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listing, setListing] = useState<McpToolListing | null>(null);

  const run = async () => {
    const value = credential.trim();
    if (!value) return setError('Paste a token or access token to list with.');
    setBusy(true);
    setError(null);
    try {
      setListing(await listTools(value));
    } catch (e) {
      setListing(null);
      setError(describeMcpError(e, 'The listing failed.'));
    } finally {
      setCredential('');
      setBusy(false);
    }
  };

  return (
    <McpSection
      title="Tool listing"
      hint="Ask the gateway what a credential can see. The names feed the grant editor and the 64-character check; the credential is used once and not kept."
    >
      {disabledReason ? (
        <p className="m-0 text-[13px] text-text-muted">{disabledReason}</p>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[13px] flex-1 min-w-[260px]">
            <span className="block mb-1 font-medium">Credential to list with</span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label="Credential to list with"
              value={credential}
              onChange={(e) => setCredential(e.target.value)}
              className={`${inputClass} w-full font-mono`}
            />
          </label>
          <button type="button" disabled={busy} onClick={() => void run()} className={buttonClass('primary')}>List tools</button>
        </div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}

      {listing && (
        <div data-testid="listing-result" className="mt-4 text-[13px]">
          <div className="text-text-muted mb-2">
            Listed {formatAt(listing.listedAt)}{listing.profile ? ` as ${listing.profile}` : ''} · protocol {listing.protocolVersion}
          </div>
          {listing.targets.length === 0 && <p className="m-0">That credential sees no tools.</p>}
          {listing.targets.map((t) => (
            <div key={t.targetId} className="mb-2">
              <div className="font-medium">
                <span className="font-mono">{t.targetId}</span> · {t.deploymentId} / {t.endpointId} · {t.tools.length} tools
              </div>
              <ul className="m-0 mt-1 pl-5 font-mono text-[12.5px]">
                {t.tools.map((tool) => (
                  <li key={tool.name}>
                    {tool.name}
                    {tool.long && <span className="font-sans text-warning"> · over 64 characters once prefixed; some clients refuse it</span>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {listing.notCovered.length > 0 && (
            <p className="m-0 text-warning">Not covered by this listing: <span className="font-mono">{listing.notCovered.join(', ')}</span>. A credential that holds them is needed to list them.</p>
          )}
          {listing.unmatched > 0 && <p className="m-0 text-text-muted">{listing.unmatched} names matched no known target and were not stored.</p>}
          {listing.truncated && <p className="m-0 text-warning">The listing hit a size bound, so it may be incomplete.</p>}
          {listing.reviews.length > 0 && (
            <p className="m-0 text-warning">
              New tools on all-tools grants:{' '}
              {listing.reviews.map((r) => `${r.profile} / ${r.targetId}: ${r.added.join(', ')}`).join('; ')}
            </p>
          )}
        </div>
      )}
    </McpSection>
  );
};
