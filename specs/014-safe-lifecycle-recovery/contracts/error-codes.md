# Contract: new and changed error codes

All use the existing error envelope `{ error: { code, message, details } }` with `details.code` where the class carries one, so CLI/SDK/web render them without new client code.

| Code | HTTP | Raised by | Meaning / remedy |
|---|---|---|---|
| `VERSION_NOT_FOUND` | 404 | draft creation (install, upgrade) | The catalog lists the app but not this version. Check the version or refresh the catalog (`POST /api/catalog/refresh?force=true`). Previously silently fell back to placeholders. |
| `RELEASE_INCOMPLETE` | 400 (`ValidationError`, `details.code`) | `createFromDraft`, `promote` | The finalized draft carries no compose file; nothing was staged or activated. |
| `upgrade-path-unverifiable` | 400 (`ValidationError`, `details.code`, as the existing skip-guard codes) | `promote` | The target declares `minFromVersion`/`waypoints` and a version involved cannot be ordered, so the path cannot be proven safe. |
| `INSUFFICIENT_DISK` | job failure text / 400 at promote (`ValidationError`, `details.code`) | deploy job (before pull), `promote` (before snapshot) | Free space below `HOLA_MIN_FREE_DISK_MB` on a named path; message gives free and required MB. |
| job failure: deadline | n/a (job `error`) | job queue | `Job exceeded its deadline of N minutes; its slot was released`. |

Environment variables introduced (all optional):

| Variable | Default | Effect |
|---|---|---|
| `HOLA_JOB_DEADLINE_MS` | 7200000 | per-job wall-clock deadline (`0` disables) |
| `HOLA_MIN_FREE_DISK_MB` | 2048 | disk preflight minimum (`0` disables) |
| `HOLA_BACKUP_HOOK_LOCK_WAIT_MS` | 60000 | finalize/expiry wait for a participant's lock |
| `HOLA_BOOT_HEAL` | on | `off` disables the post-boot health pass |
| `HOLA_BOOT_HEAL_DELAY_MS` | 180000 | delay before the post-boot health pass |
| `HOLA_IMAGE_KEEP_RELEASES` | unset (disabled) | image retention window per deployment (minimum 2) |
