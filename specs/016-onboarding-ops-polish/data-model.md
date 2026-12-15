# Data model: 016

## DiagnosticCheck (shared, `packages/shared/src/diagnostics.ts`)

| Field | Type | Rule |
|---|---|---|
| `id` | string | stable, kebab-case, e.g. `tls-dashboard`, `catalog-source-hola` |
| `area` | `'cli' \| 'host' \| 'disk' \| 'docker' \| 'dns' \| 'tls' \| 'auth' \| 'catalog' \| 'health'` | |
| `status` | `'pass' \| 'warn' \| 'fail' \| 'unknown'` | `pass` only when `evidence` came from a measuring source |
| `summary` | string | one line, no secrets |
| `evidence` | string? | measured value(s), e.g. `expires 2027-01-02 (18 days)` |
| `action` | string? | REQUIRED when status ≠ `pass` (for `unknown`: how to measure it) |

## DiagnosticsReport

`{ generatedAt: string; version: string; checks: DiagnosticCheck[]; overall: 'pass'|'warn'|'fail'|'unknown' }` — `overall` = worst of `fail > warn > unknown > pass` (an all-unknown report is `unknown`, never `pass`).

## Certificate thresholds (shared constants)

`CERT_WARN_DAYS = 21`, `CERT_FAIL_DAYS = 7`; expired → `fail`; unreadable → `unknown`; untrusted chain or Traefik default certificate → `fail` (client) / `warn` (server-side probe, which cannot judge browser trust for a private CA).

## PreflightCheckResult (CLI, `install/checks.ts`, extended)

`{ name; status: 'pass'|'warn'|'fail'; detail?; action? }` — `action` required for non-pass.

## HostProbe (CLI, `lib/host-preflight.ts`)

Parsed key=value lines: `docker`, `compose`, `dockerperm`, `curl`, `tar`, `existing_env`, `existing_vol` (existing) + `mem_kb`, `disk_kb`, `arch`, `os`, `port80`, `port443`, `ip` (new; each may be `unknown`).

Thresholds: `MIN_RAM_GIB = { sso: 3, none: 2 }`, `REC_RAM_GIB = { sso: 6, none: 4 }`, `MIN_DISK_GIB = 10`, `REC_DISK_GIB = 20`.

## GetLogsResponse (shared, extended — additive, optional)

`{ items: LogEntry[]; nextSince?: string; containers?: 'none' | 'present'; lastJobError?: { jobId: string; type?: string; error: string; at?: string } }`

## CreateDraft error details (additive)

`details.catalogRefreshed: boolean`, `details.refreshError?: string` on `VERSION_NOT_FOUND` / `APP_NOT_FOUND`.

## SavedCredentialsProfile (CLI)

`{ path: string; host: string /* slug from filename */; apiUrl?: string }` — token parsed only into `process.env`, never stored in the object returned for display.

## SupportBundle (CLI export, JSON)

`{ kind: 'hola-support-bundle'; schemaVersion: 1; generatedAt; cli: { version }; server?: { version, networkIsolation? }; doctor: DiagnosticsReport (client+server+host merged); config: { keys: string[]; values: Record<string, string /* redacted */> } | null; failedJobs: Array<{ id; type; deploymentId?; error /* redacted */; at }>; redactions: Record<ruleId, number> }`

## BrandingStatus (server, in-memory)

`{ state: 'applied' | 'unchanged' | 'failed' | 'skipped' | 'pending'; reason?: string; at?: string }`

## Root redirect (server routing)

`CoreRoute` gains `redirectTo?: string` (mutually exclusive with `url`/`service`); env `HOLA_ROOT_REDIRECT` ∈ {unset, `on`, `off`} (anything other than `off`/`false`/`0` = on).

## Web: LiveStatus

`{ connectionState: 'connecting'|'connected'|'disconnected'|'error'; lastEventAt?: number; disconnectedSince?: number }`
