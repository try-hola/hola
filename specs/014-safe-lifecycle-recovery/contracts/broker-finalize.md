# Contract: `backup@1` prepare/finalize (changes only)

Endpoints unchanged: `POST /api/contracts/backup/prepare`, `POST /api/contracts/backup/finalize` (provider token).

## Prepare

Response shape unchanged (`jobId?`, `apps`, `participations`). Behaviour:

- The job runs each participation's `preHook` only while holding that deployment's lifecycle lock, taken without waiting.
- A participation whose deployment is busy (a lifecycle job queued or running, an uninstall, a pre-upgrade capture) is **skipped**: never executed, logged in the job log as `backup preHook skipped (busy): <deploymentId>/<participationId>`, and recorded on the open broker record.
- A participation whose deployment was removed after the request is skipped with `removed`.
- Fail-closed on hook failure is unchanged (spec 004 FR-006/FR-007): cleanup runs for started participations only, under their locks.
- A prepare in which every participation was skipped completes (nothing to clean up) and opens the record, so finalize can report the skips.

## Finalize

```json
{
  "ok": false,
  "results": [
    { "deploymentId": "wiki-1a2b", "participationId": "default", "ok": true },
    { "deploymentId": "immich-9f8e", "participationId": "db", "ok": false, "reason": "skipped-at-prepare", "output": "busy: a lifecycle operation held this app during prepare" },
    { "deploymentId": "gitea-77aa", "participationId": "default", "ok": false, "reason": "disturbed", "output": "a lifecycle job started on this app after the prepare opened; its capture may span a container recreate" }
  ]
}
```

- `reason` is optional and additive (older clients ignore it).
- `ok` is `false` whenever any entry is not ok.
- Exactly one of finalize or the server's expiry runs the post-hooks for an open prepare; a finalize that arrives while the expiry is running returns the expiry's results.
- Each post-hook runs under its deployment's lock, waiting at most `HOLA_BACKUP_HOOK_LOCK_WAIT_MS` (default 60 000); not reached → `reason: "busy"`.
