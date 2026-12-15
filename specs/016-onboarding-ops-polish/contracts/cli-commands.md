# Contract: CLI commands and behaviors

Exit status: 0 success; 1 any failure, refusal or decline. Errors to stderr. `--json` prints one JSON document on stdout.

## `hola refresh [--source <id>] [--json]` (new, #615)
- Calls `POST /api/catalog/refresh?force=true`.
- Text: one line per source `✔ <id> (<name>)` or `✖ <id> (<name>): <error>`.
- Exit 1 if any reported source failed; with `--source`, only that source counts; unknown id → exit 1, "Unknown catalog source '<id>'. Known: a, b".

## `hola install <app> [--refresh] …` (#614, #619)
- `--refresh`: run the refresh above first.
- Server refreshes once on `VERSION_NOT_FOUND`/`APP_NOT_FOUND`; CLI prints the server message plus "(the catalog was refreshed)" or "(catalog refresh failed: …; used the cached catalog)" from `details`.
- On a failed job: `Job <jobId> failed: <error>` and `Next: hola logs <deploymentId>`; exit 1. JSON includes `jobId`, `error`.

## Job-watching commands (#619)
`install`, `upgrade`, `restart`, `stop`, `rollback`, `grants grant|revoke`, `config`, `channel`, `tailscale enable|disable|login`, `app data push`: same failure report and exit 1.

## Destructive confirmations (#616)
| Command | Trigger | Non-TTY without `--yes` |
|---|---|---|
| `uninstall <id>` | always | `refusing to uninstall <id> non-interactively; pass --yes` |
| `teardown --host` | always | `refusing to tear down <host> non-interactively; pass --yes` |
| `rollback <id> --restore-data` | with `--restore-data` | `refusing to restore data for <id> non-interactively; pass --yes` |
| `grants revoke <id> …` | always | `refusing to revoke grants on <id> non-interactively; pass --yes` |
| `doctor --export <file>` | always | `refusing to write a support bundle non-interactively; pass --yes` |
Interactive decline → "Aborted.", exit 1. `rollback` and `grants` gain `--yes, -y`.

## `hola credentials --host <h> [--wait <minutes>]` (#617)
- Prints `==> <step>` before every SSH step; each SSH step bounded to 60 s (`timed out after 60s: <step>` → exit 1 with resume hint).
- Link wait bounded by `--wait` (default 10; 0 = do not wait); timeout → exit 1, "Timed out after 10m waiting for the SSO password-setup link. Resume with: hola credentials --host <h>".
- Credentials file written to `${XDG_CONFIG_HOME:-~/.config}/hola/hola-<slug>.env` (dir 0700, file 0600). Never prints the API key.

## `hola logs <id>` (#618)
- Prints container lines from `items`.
- If `containers === 'none'` (or no items) and `lastJobError`: "No containers exist for <id> yet." + "Last job <jobId> (<type>) failed: <error>". If neither: "No containers exist for <id> yet and no failed job is recorded." Exit 0 (it is a read).

## Connection hint (#620)
When the API is unreachable: `Unable to reach the Hola API at <url>.` then, if saved files exist: `Saved credentials: <path> [, …] — select one with: source <path>`; else `Set HOLA_API_URL and HOLA_TOKEN, or run: hola credentials --host <user@host>`. Tokens never printed.

## `hola doctor [--host <ssh>] [--dir <path>] [--json] [--export <file> [--yes] [--force]]` (new)
- Text: grouped by area; each line `PASS|WARN|FAIL|UNKNOWN <summary>` + indented `evidence` and `→ action`.
- Exit 0 when no check is `fail`; exit 1 when any check fails.
- `--export`: builds the bundle, prints it (pretty JSON) for review, then confirms; refuses existing file without `--force`; writes 0600.
