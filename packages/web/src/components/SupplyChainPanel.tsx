import React, { useState } from 'react';
import {
  SUPPLY_CHAIN_TEXT,
  scanLine,
  supplyChainImageRows,
  uncoveredText,
  waiverIssueUrl,
  waiverText,
  type BundleSupplyChainRecord,
  type DeploymentSupplyChain,
} from '@hola/shared';

import { ATTESTATION_TONE, attestationLabel } from './ui/supply-chain-labels';
import { safeFetchEnhanced } from '../utils/error-enhanced';

export type SupplyChainPanelProps = {
  record: DeploymentSupplyChain | Omit<BundleSupplyChainRecord, 'trustFingerprint'> | undefined;
  /** API path of one image and platform's verified SBOM; omit when there is no endpoint for it. */
  sbomPath?: (image: string, platform: string) => string;
};

const PILL = 'inline-flex items-center px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold whitespace-nowrap';

// The API needs the session's credentials, so a plain link cannot fetch it.
async function download(path: string, filename: string): Promise<void> {
  const response = await safeFetchEnhanced(path);
  if (!response.ok) throw new Error(`Failed to download the SBOM (${response.status})`);
  const url = window.URL.createObjectURL(await response.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.URL.revokeObjectURL(url);
}

/**
 * What an app's images are and what the attested scan found (spec 023). The
 * verdicts are the server's; counts appear only from a verified scan, and an
 * SBOM download only for an image and platform a verified SBOM covers.
 */
export const SupplyChainPanel: React.FC<SupplyChainPanelProps> = ({ record, sbomPath }) => {
  const [error, setError] = useState<string | null>(null);
  if (!record) return null;
  if ('status' in record) {
    return (
      <div className="text-[12.5px] text-text-muted" data-testid="supply-chain-panel">
        Supply chain: {SUPPLY_CHAIN_TEXT.notRecorded}
      </div>
    );
  }
  const rows = supplyChainImageRows(record);
  const uncovered = 'uncoveredImages' in record ? record.uncoveredImages : [];

  const get = async (image: string, platform: string) => {
    if (!sbomPath) return;
    setError(null);
    try {
      const name = image.split('@')[0]!.split('/').pop()!.split(':')[0]!;
      await download(sbomPath(image, platform), `${name}-${platform.replace('/', '_')}.spdx.json`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-1.5" data-testid="supply-chain-panel">
      <div className="flex items-center gap-1.5 flex-wrap">
        {record.grandfathered ? (
          <span className={`${PILL} text-text-muted bg-surface-2`}>{SUPPLY_CHAIN_TEXT.grandfathered}</span>
        ) : record.policy === 'none' ? (
          <span className={`${PILL} text-text-muted bg-surface-2`}>{SUPPLY_CHAIN_TEXT.notChecked}</span>
        ) : (
          [record.sbom, record.scan].map((v) => (
            <span
              key={v.kind}
              data-status={v.status}
              title={v.reason}
              className={`${PILL} ${ATTESTATION_TONE[v.status]}`}
            >
              {attestationLabel(v.kind, v.status)}
            </span>
          ))
        )}
        {'trustChanged' in record && record.trustChanged && (
          <span className={`${PILL} text-warning bg-warning/10`} title={SUPPLY_CHAIN_TEXT.trustChanged}>
            Trust changed since recorded
          </span>
        )}
      </div>

      {record.summary && (
        <div className="text-[12.5px] text-text-muted">{scanLine(record.summary)}. Counts are as of that scan.</div>
      )}

      {uncovered.length > 0 && (
        <ul className="m-0 p-0 list-none text-[12.5px] text-warning">
          {uncovered.map((ref) => (
            <li key={ref} className="break-all">
              {uncoveredText(ref)}
            </li>
          ))}
        </ul>
      )}

      {rows.length > 0 && (
        <details className="text-[12.5px]">
          <summary className="cursor-pointer text-text-muted">
            {rows.length === 1 ? '1 image' : `${rows.length} images`}
          </summary>
          <ul className="m-0 mt-1.5 p-0 list-none space-y-2">
            {rows.map((row) => (
              <li key={`${row.service}:${row.ref}`}>
                <div className="font-mono text-[11.5px] text-text-strong break-all">{row.ref}</div>
                <div className="text-text-faint">
                  {row.service} · {row.platforms.join(', ') || 'platforms unknown'}
                </div>
                {row.scan.map((s) => (
                  <div key={s.platforms.join()} className="text-text-muted">
                    {s.platforms.join(', ')}: {s.counts}
                  </div>
                ))}
                {sbomPath &&
                  row.sbomPlatforms.map((platform) => (
                    <button
                      key={platform}
                      type="button"
                      className="mr-3 text-primary hover:underline"
                      onClick={() => void get(row.ref, platform)}
                    >
                      Download SBOM ({platform})
                    </button>
                  ))}
              </li>
            ))}
          </ul>
          {!!record.summary?.waivers.length && (
            <div className="mt-2 text-text-muted" data-testid="supply-chain-waivers">
              Waivers in effect: {record.summary.waivers.map(waiverText).join(', ')}
              {record.summary.waivers.some((w) => w.reason || waiverIssueUrl(w)) && (
                <ul className="m-0 mt-1 p-0 list-none space-y-1">
                  {record.summary.waivers.map((w) => {
                    const issue = waiverIssueUrl(w);
                    if (!w.reason && !issue) return null;
                    return (
                      <li key={`${w.id}:${w.repository}`}>
                        <span className="font-mono text-[11.5px] text-text-strong">{w.id}</span>
                        {/* Rendered as text, never as markup. */}
                        {w.reason && <span>: {w.reason}</span>}
                        {issue && (
                          <>
                            {' '}
                            <a
                              href={issue}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Tracking issue for ${w.id} (opens in a new tab)`}
                              className="text-primary hover:underline"
                            >
                              Tracking issue
                            </a>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </details>
      )}
      {error && (
        <div role="alert" className="text-[12.5px] text-danger">
          {error}
        </div>
      )}
    </div>
  );
};
