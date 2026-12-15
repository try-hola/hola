# Data Model: Safe lifecycle, backup concurrency and replacement-host recovery

## BackupBrokerState (`config/backup-broker.json`), extended

| Field | Type | Notes |
|---|---|---|
| lastPrepareAt, lastFinalizeAt, openSince, openJobId, lastFinalizeWasExpiry | existing | unchanged meaning; `openSince` now cleared only after post-hooks complete (FR-016) |
| `ran?` | `Array<{ deploymentId; participationId }>` | participations whose pre-hook succeeded in the open prepare |
| `skipped?` | `Array<{ deploymentId; participationId; reason: 'busy' \| 'removed' }>` | participations not run at prepare (FR-010, FR-014) |

Absent `ran` (record written before this change) means "unknown": finalize falls back to running every current participant's post-hook, as before.

State transitions: `closed` → (prepare job completes) → `open{ran, skipped}` → (finalize or expiry owner completes post-hooks) → `closed`. A crash in `open` keeps `open`; startup re-arms the expiry.

## ContractBackupFinalizeResponse result entry, extended (shared type)

| Field | Type | Notes |
|---|---|---|
| deploymentId, participationId, ok, output | existing | |
| `reason?` | `'hook-failed' \| 'busy' \| 'removed' \| 'disturbed' \| 'skipped-at-prepare'` | present whenever `ok` is false for a reason other than a plain hook failure, and for hook failures too |

`ok` (top level) is `results.every(r => r.ok)`.

## Job (jobs table), behaviour only

No schema change. New terminal reason text: `Job exceeded its deadline of <N> minutes; its slot was released`. A late executor settle after the deadline is logged to the job log and never changes `status`.

## Deployment record, behaviour only

No schema change. Rehydration may rewrite `status`/`lifecycleState` for transient records (FR-030) and append a deployment-log line.

## Reconciliation decision (pure)

Input: `{ status, lifecycleState, hasQueuedJob, probe: { reachable: false } | { reachable: true, services: Array<{ state, status }> } }`.
Output: `{ action: 'leave' } | { action: 'set', status, lifecycleState, reason }` per FR-030.

## Boot-heal target (pure)

Input: deployment recorded `running`, not busy, and its services. Selected when any service is `unhealthy` (status text), `restarting`, or `exited` with a non-zero code.

## Retention plan (pure)

Input: per deployment `{ id, activeReleaseId, rollbackTargetId, releases: [{ id, deployedAt|createdAt, images[] }] }`, `keep N (>= 2)`.
Output: per deployment `{ keep: string[], remove: string[] }`; an image is removable only if no kept release of any deployment references it.

## SnapshotMeta

Unchanged. Files: `snapshots/<id>/` mode 0700, `data.tar.gz` mode 0600.
