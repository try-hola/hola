import React, { useId } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import type { DeploymentListItem, DeploymentSignature, GetDeploymentsRequest, TrustSource } from '@hola/shared';

import { SignatureBadge } from './ui/SignatureBadge';
import { SIGNATURE_LABEL, SIGNATURE_TONE } from './ui/signature-labels';
import { useDeploymentsApi } from '../hooks/useDeploymentsApi';

// The whole installed set in one read (same parameters as the pre-release
// card, so the two share one cached list). The server applies no cap.
const SIGNATURE_SUMMARY_PARAMS: GetDeploymentsRequest = { page: 1, limit: 500, status: 'all' };

type Status = DeploymentSignature['status'];

// Order of the status rows: the one good state first, then the warning, then
// the two neutral ones. Labels come from signature-labels.ts, so the summary
// uses exactly the badge's vocabulary: only `verified` says "verified", and
// `unverifiable` is "not checked", never a failure.
const STATUS_ORDER: Status[] = ['verified', 'unsigned', 'unverifiable', 'not-recorded'];

const TRUST_SOURCE_LABEL: Record<TrustSource, string> = {
  official: 'Official catalog trust root',
  operator: 'Operator-configured trust root',
  none: 'No trust root',
};
const TRUST_SOURCE_ORDER: TrustSource[] = ['official', 'operator', 'none'];

/**
 * Host-wide bundle signature summary (spec 013, #650): the active releases'
 * verdicts counted by status and by the trust root that judged them, how many
 * were recorded under a trust root that has since changed, and a link to every
 * deployment. Read-only, from the deployments list the server already serves.
 *
 * A deployment with no `signature` on the wire (an older server) is counted as
 * "not recorded", which claims nothing about it.
 */
function summarizeSignatures(items: DeploymentListItem[]) {
  const byStatus: Record<Status, DeploymentListItem[]> = {
    verified: [],
    unsigned: [],
    unverifiable: [],
    'not-recorded': [],
  };
  const bySource: Record<TrustSource, number> = { official: 0, operator: 0, none: 0 };
  const trustChanged: DeploymentListItem[] = [];
  for (const d of items) {
    const sig = d.signature;
    if (!sig || sig.status === 'not-recorded') {
      byStatus['not-recorded'].push(d);
      continue;
    }
    byStatus[sig.status].push(d);
    bySource[sig.trustSource] += 1;
    if (sig.trustChanged) trustChanged.push(d);
  }
  return { byStatus, bySource, trustChanged };
}

const DeploymentLinks: React.FC<{ items: DeploymentListItem[] }> = ({ items }) => (
  <ul className="m-0 mt-1.5 p-0 list-none flex flex-col gap-1">
    {items.map((d) => (
      <li key={d.id} className="flex items-center gap-2 text-[13px]">
        <Link to={`/deployments/${d.id}`} className="text-primary hover:underline font-medium">
          {d.name}
        </Link>
        <span className="font-mono text-[12px] text-text-faint">{d.id}</span>
        <SignatureBadge signature={d.signature ?? { status: 'not-recorded' }} />
      </li>
    ))}
  </ul>
);

export const SignatureSummaryCard: React.FC = () => {
  const { data, loading, error } = useDeploymentsApi(SIGNATURE_SUMMARY_PARAMS);
  const headingId = useId();

  const items = data?.items ?? [];
  const { byStatus, bySource, trustChanged } = summarizeSignatures(items);
  const judged = TRUST_SOURCE_ORDER.reduce((n, s) => n + bySource[s], 0);

  return (
    <section aria-labelledby={headingId} className="bg-surface-1 border border-border rounded-card p-5" data-testid="signature-summary">
      <h2 id={headingId} className="m-0 mb-1 font-semibold text-[15px]">Bundle signatures</h2>
      <p className="text-[13px] text-text-muted mb-3.5">
        The signature verdict recorded for each installed app's running release.
      </p>

      {error ? (
        // Fail closed: no counts at all rather than zeros that read as "nothing to worry about".
        <div role="alert" className="flex items-center gap-2 text-sm text-danger bg-danger-weak rounded-[9px] p-3">
          <AlertTriangle className="w-4 h-4 flex-none" />
          <span>Could not load the installed apps: {error}</span>
        </div>
      ) : loading || !data ? (
        <p className="m-0 text-[13px] text-text-muted">Loading…</p>
      ) : items.length === 0 ? (
        <p className="m-0 text-[13px] text-text-muted">No apps are installed.</p>
      ) : (
        <>
          {data.total > items.length && (
            <p role="note" className="m-0 mb-3 text-[13px] text-warning">
              {`Counting ${items.length} of ${data.total} installed apps.`}
            </p>
          )}

          <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-2" aria-label="Apps by signature status">
            {STATUS_ORDER.map((s) => (
              <div key={s} className="flex items-center justify-between gap-3" data-status={s}>
                <dt>
                  <span className={`inline-flex px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold ${SIGNATURE_TONE[s]}`}>
                    {SIGNATURE_LABEL[s]}
                  </span>
                </dt>
                <dd className="m-0 font-mono text-[13.5px] font-semibold">{byStatus[s].length}</dd>
              </div>
            ))}
          </dl>

          {judged > 0 && (
            <dl className="m-0 mt-4 grid grid-cols-2 gap-x-6 gap-y-1.5 text-[13px]" aria-label="Verdicts by trust root">
              {TRUST_SOURCE_ORDER.filter((s) => bySource[s] > 0).map((s) => (
                <div key={s} className="flex items-center justify-between gap-3" data-trust-source={s}>
                  <dt className="text-text-muted">{TRUST_SOURCE_LABEL[s]}</dt>
                  <dd className="m-0 font-mono font-semibold">{bySource[s]}</dd>
                </div>
              ))}
            </dl>
          )}

          <div className="mt-4 text-[13px]" data-testid="trust-changed-count">
            {trustChanged.length === 0 ? (
              <span className="text-text-muted">No verdict was recorded under a trust configuration that has since changed.</span>
            ) : (
              <span className="text-warning font-medium">
                {trustChanged.length === 1
                  ? '1 app has a verdict recorded before the trust configuration changed.'
                  : `${trustChanged.length} apps have a verdict recorded before the trust configuration changed.`}
                {' '}A new install or update records a fresh verdict.
              </span>
            )}
          </div>

          <div className="mt-4 flex flex-col gap-3">
            {STATUS_ORDER.filter((s) => byStatus[s].length > 0).map((s) => (
              <div key={s}>
                <h3 className="m-0 text-[12.5px] font-semibold text-text-muted">{SIGNATURE_LABEL[s]}</h3>
                <DeploymentLinks items={byStatus[s]} />
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
};
