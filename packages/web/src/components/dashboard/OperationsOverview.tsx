import React from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type { DiagnosticCheck, DiagnosticStatus } from '@hola/shared';

import { useDiagnosticsApi } from '../../hooks/useDiagnosticsApi';

const LABEL: Record<DiagnosticStatus, string> = { fail: 'Failing', warn: 'Warning', unknown: 'Unknown', pass: 'OK' };
const TONE: Record<DiagnosticStatus, string> = {
  fail: 'text-danger bg-danger-weak',
  warn: 'text-warning bg-warning/10',
  unknown: 'text-text-muted bg-surface-2',
  pass: 'text-success bg-success-weak',
};
const ORDER: DiagnosticStatus[] = ['fail', 'warn', 'unknown', 'pass'];

function CheckRow({ c }: { c: DiagnosticCheck }) {
  return (
    <li className="py-2.5 border-b border-border-soft last:border-b-0">
      <div className="flex items-start gap-2.5">
        {/* Text label, not color alone. */}
        <span className={`flex-none px-2 py-0.5 rounded-full text-[11px] font-semibold ${TONE[c.status]}`}>{LABEL[c.status]}</span>
        <div className="min-w-0">
          <div className="text-[13px] text-text-strong break-words">{c.summary}</div>
          {c.evidence && <div className="text-[12px] text-text-muted break-words">{c.evidence}</div>}
          {c.action && c.status !== 'pass' && <div className="text-[12px] text-text-strong mt-0.5 break-words">→ {c.action}</div>}
        </div>
      </div>
    </li>
  );
}

/**
 * Operations overview (spec 016, US8): failed jobs, app health, certificate
 * expiry, auth and catalog — straight from the server's measured diagnostics.
 * Nothing here is inferred: before a run it says so, and a check the server
 * could not measure is shown as Unknown.
 */
export const OperationsOverview: React.FC = () => {
  const { report, running, error, run } = useDiagnosticsApi();
  const counts = report
    ? ORDER.map((s) => [s, report.checks.filter((c) => c.status === s).length] as const)
    : [];
  const problems = report ? report.checks.filter((c) => c.status !== 'pass').sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status)) : [];
  const passes = report ? report.checks.filter((c) => c.status === 'pass') : [];

  return (
    <section aria-labelledby="ops-overview-title" aria-busy={running} className="bg-surface-1 border border-border rounded-card mb-[18px]">
      <div className="flex flex-wrap items-center justify-between gap-2 px-[18px] py-4 border-b border-border-soft">
        <h2 id="ops-overview-title" className="m-0 font-semibold text-[15px]">Operations checks</h2>
        <button
          type="button"
          onClick={() => void run()}
          disabled={running}
          className="inline-flex items-center gap-1.5 px-3 h-8 rounded-[9px] bg-surface-1 border border-border text-text-strong text-[13px] font-medium hover:bg-surface-2 transition-colors disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden /> : <RefreshCw className="w-3.5 h-3.5" aria-hidden />}
          {running ? 'Running checks…' : report ? 'Run again' : 'Run checks'}
        </button>
      </div>
      <div className="px-[18px] py-3">
        {error && <p role="alert" className="text-[13px] text-danger m-0">{error}</p>}
        {!report && !error && !running && (
          <p className="text-[13px] text-text-muted m-0">
            Not checked yet. Checks refresh the catalog and read the platform certificates, so they run only when you ask.
          </p>
        )}
        {report && (
          <>
            <p className="text-[12px] text-text-muted m-0 mb-2">
              {counts.map(([s, n]) => `${n} ${LABEL[s].toLowerCase()}`).join(' · ')} — checked {new Date(report.generatedAt).toLocaleString()}
            </p>
            {problems.length > 0 && <ul className="list-none m-0 p-0">{problems.map((c) => <CheckRow key={c.id} c={c} />)}</ul>}
            {passes.length > 0 && (
              <details className="mt-1">
                <summary className="cursor-pointer text-[13px] text-text-muted py-1">{passes.length} checks passed</summary>
                <ul className="list-none m-0 p-0">{passes.map((c) => <CheckRow key={c.id} c={c} />)}</ul>
              </details>
            )}
          </>
        )}
      </div>
    </section>
  );
};

export default OperationsOverview;
