// Diagnostics shared by `hola doctor`, the server's diagnostics endpoint and the
// dashboard's operations overview (spec 016).
//
// The one rule every producer follows: a check is `pass` only when its evidence
// came from something that actually measured the thing. A source that could not
// be read is `unknown` (with the reason), never `pass` — so an all-unknown report
// is `unknown` overall, not healthy.

export type DiagnosticArea = 'cli' | 'host' | 'disk' | 'docker' | 'dns' | 'tls' | 'auth' | 'catalog' | 'health' | 'mcp';

export type DiagnosticStatus = 'pass' | 'warn' | 'fail' | 'unknown';

export type DiagnosticCheck = {
  /** Stable kebab-case id, e.g. `tls-dashboard`, `catalog-source-hola`. */
  id: string;
  area: DiagnosticArea;
  status: DiagnosticStatus;
  /** One line, never a secret value. */
  summary: string;
  /** The measured value(s) the status was derived from. */
  evidence?: string;
  /** What to do next. Present for every non-pass status. */
  action?: string;
};

export type DiagnosticsReport = {
  generatedAt: string;
  /** Version of whatever produced the report (server package version, or CLI version). */
  version: string;
  checks: DiagnosticCheck[];
  overall: DiagnosticStatus;
};

export type GetDiagnosticsResponse = DiagnosticsReport;

const SEVERITY: Record<DiagnosticStatus, number> = { pass: 0, unknown: 1, warn: 2, fail: 3 };

/**
 * The worst status in a list: fail > warn > unknown > pass. An empty list is
 * `unknown` — nothing was measured, so nothing can be called healthy.
 */
export function overallStatus(checks: ReadonlyArray<Pick<DiagnosticCheck, 'status'>>): DiagnosticStatus {
  if (checks.length === 0) return 'unknown';
  let worst: DiagnosticStatus = 'pass';
  for (const c of checks) if (SEVERITY[c.status] > SEVERITY[worst]) worst = c.status;
  return worst;
}

/** A platform certificate warns below this many days left (renewal starts at 30). */
export const CERT_WARN_DAYS = 21;
/** A platform certificate fails below this many days left (or once expired). */
export const CERT_FAIL_DAYS = 7;

/** Status for a certificate with `daysLeft` days of validity; `undefined` = unreadable. */
export function certificateStatus(daysLeft: number | undefined): DiagnosticStatus {
  if (daysLeft === undefined || Number.isNaN(daysLeft)) return 'unknown';
  if (daysLeft < CERT_FAIL_DAYS) return 'fail';
  if (daysLeft < CERT_WARN_DAYS) return 'warn';
  return 'pass';
}
