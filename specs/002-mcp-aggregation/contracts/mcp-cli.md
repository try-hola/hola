# Contract: `hola mcp` CLI (slice 05)

> **AGREED and implemented in slice 05 (2026-12-19), with the amendments at the end of this file.**
> Proposed 2026-12-18. The commands below call the routes
> of [mcp-control-api.md](./mcp-control-api.md) through `@hola/sdk`, one command per operation.
> They follow spec 016's CLI contract
> ([cli-commands.md](../../016-onboarding-ops-polish/contracts/cli-commands.md)) and add only what
> MCP needs. MCP aggregation stays **not shipped** until slice 07. Decision: plan.md D05-14.

## Conventions (spec 016, restated where MCP depends on them)

- **Exit status**: 0 success; 1 any failure, refusal or decline (usage errors included). The
  meaning lives in the error `code`, which is stable: the server's code (`MCP_NOT_INSTALLED`, …)
  or a CLI code (`USAGE`, `CONFIRMATION_REQUIRED`, `ABORTED`, `TOKEN_FILE_EXISTS`,
  `CREDENTIAL_MISSING`).
- **Streams**: results on stdout; errors, warnings and progress on stderr. `--json` prints exactly
  one JSON document on stdout (a result, or `{ "error": { code, message, action? } }` through
  `printJsonError`); a confirmation error under `--json` follows `reportConfirmationError`.
- **Non-interactive consent**: destructive actions ask on a terminal and need `--yes, -y`
  without one (`requireConfirmation`). Widening actions never accept `--yes` as consent; each
  needs its own named flag (below), on a terminal too.
- **No secret echo**: no command prints a token, a credential or a verifier except the one
  deliberate output of `token create` and `token rotate`. A credential is read from a file or
  standard input, never from a flag value (it would land in shell history and `ps`).
- **Naming**: `hola mcp profile` is a *connection profile*. `hola profiles <deploymentId>`
  (Compose profiles of an app) is unchanged; both help texts say which is which.

## Commands

| Command | Route(s) | Capability | Notes |
|---|---|---|---|
| `hola mcp status [--json]` | 1 | authenticated | text: effective, host gate, switch, exposure (+source), route, gateway state/reason, generations, auth modes, counts, tool coverage; exit 0 even when degraded (a read) |
| `hola mcp enable [--json]` | 3 `{ enabled: true }` | `manage:system` | `MCP_NOT_INSTALLED` prints the host step; the sentence follows `changed`/`recorded` (amendment 6) |
| `hola mcp disable [--yes] [--json]` | 3 `{ enabled: false }` | `manage:system` | destructive: confirmation |
| `hola mcp exposure private\|public [--accept-public-exposure] [--json]` | 3 `{ exposure }` | `manage:system` | `public` without the flag → exit 1, `MCP_PUBLIC_UNACKNOWLEDGED`, no request sent |
| `hola mcp reconcile [--json]` | 4 | `manage:system` | prints the generation it will apply |
| `hola mcp target list [--json]` | 2 | authenticated | app state and target state in separate columns |
| `hola mcp target enable <deploymentId> (<endpointId>… \| --all-declared) [--no-stream] [--json]` | `POST /api/deployments/:id/grants { mcpConsents }` | `manage:grants` | naming the endpoints is the consent; `--all-declared` names every consentable endpoint explicitly in the request; a bearer endpoint prints the upstream-credential disclosure to stderr |
| `hola mcp target disable <deploymentId> [<endpointId>…] [--yes] [--no-stream] [--json]` | `DELETE …/grants/mcp:<id>` or `mcp:*` | `manage:grants` | destructive: confirmation |
| `hola mcp profile list [--json]` | 5 | `manage:grants` | |
| `hola mcp profile create <id> --name <name> [--json]` | 6 | `manage:grants` | |
| `hola mcp profile rename <id> --name <name> [--json]` | 7 | `manage:grants` | |
| `hola mcp profile grant <id> <deploymentId>/<endpointId> (--tools <a,b,…> \| --all-tools --accept-all-tools-risk) [--json]` | 5 then 8 | `manage:grants` | read-modify-write of the grant list; `--all-tools` without `--accept-all-tools-risk` → exit 1, no request; `--tools` names are checked against the tool-name grammar before sending; neither flag → `USAGE` (there is no implicit default) |
| `hola mcp profile revoke <id> <deploymentId>/<endpointId> [--json]` | 5 then 8 | `manage:grants` | narrowing: no confirmation |
| `hola mcp profile delete <id> [--yes] [--json]` | 9 | `manage:grants` | destructive; says its tokens are revoked and bindings dropped |
| `hola mcp token list [--json]` | 13 | `manage:grants` | metadata only; `lastUsedAt` labelled "about every two minutes" |
| `hola mcp token create <name> --profile <id> [--expires-in-days N] [--token-file <path>] [--json]` | 14 | `manage:grants` | the one-time output, below |
| `hola mcp token rotate <id> [--token-file <path>] [--json]` | 15 | `manage:grants` | the one-time output; the old token stops working at once |
| `hola mcp token revoke <id> [--yes] [--json]` | 16 | `manage:grants` | destructive; idempotent |
| `hola mcp binding list [--json]` | 10 | `manage:users` | |
| `hola mcp binding add <userUuid> --profile <id> [--json]` | 11 | `manage:users` | |
| `hola mcp binding remove <userUuid> [--yes] [--json]` | 12 | `manage:users` | destructive |
| `hola mcp tools list (--token-file <path> \| --token-file -) [--json]` | 17 | `manage:grants` | reads the MCP credential from the file or stdin; refuses a file readable by group or others (`CREDENTIAL_FILE_MODE`); never echoes it |
| `hola mcp tools show [--json]` | 18 | `manage:grants` | the stored observations and pending reviews |
| `hola mcp audit [--source control\|decisions] [--limit N] [--json]` | 19 | `manage:grants` | |
| `hola mcp client-setup [--json]` | 20 | `manage:grants` | prints snippets with `<HOLA_MCP_TOKEN>`; never writes a client's configuration |

`hola grants add <deploymentId> mcp:<endpointId>` keeps working: `grantRequestFor`
(`packages/cli/src/commands/deployments/grants.ts:17`) sends an `mcp:` id as `mcpConsents`
(today it sends it as `elevatedConsents`, which the server refuses).

## The one-time token output

| Mode | stdout | stderr | File |
|---|---|---|---|
| text, no `--token-file` | the token alone, one line | name, profile, id, expiry, and "Shown once. Store it now; it cannot be shown again." | — |
| `--json`, no `--token-file` | one document: `McpTokenCreated` (with `token`) | — | — |
| `--token-file <path>` (text or `--json`) | metadata (`McpTokenMetadata`, no `token`) | the path written | opened with `O_CREAT \| O_EXCL`, mode `0600`, **before** the request; an existing path → `TOKEN_FILE_EXISTS`, exit 1, no request sent; if the request fails the empty file is removed |

A failure after the server created the token but before it was shown (stdout closed, a write
error) also revokes it and exits 1. No other command, flag or log level prints a token.

## Negative tests the CLI owes

- Each `manage:*` command against a read-only principal → exit 1 with the server's `403` code; no
  retry, no partial output on stdout.
- `exposure public` without `--accept-public-exposure`, `profile grant --all-tools` without
  `--accept-all-tools-risk`, and `profile grant` with neither `--tools` nor `--all-tools` → exit 1
  and no HTTP request.
- `--yes` never satisfies a widening flag.
- Without a terminal and without `--yes`, `disable`, `target disable`, `profile delete`,
  `token revoke`, `binding remove` → exit 1 `CONFIRMATION_REQUIRED`, no request.
- A token never appears on stderr, in `--json` output of any command but create/rotate, or in the
  text of any error.

## Amendments from the slice 05 implementation (2026-12-19)

Slice 05 built to this file. The commands, flags, exit codes and one-time output above were checked
against `packages/cli/src/commands/mcp/` and the CLI tests (`mcp-status`, `mcp-access`,
`mcp-targets-tools`, `mcp-negative`, `grants`, `redact`, `doctor`, `sdk-mcp`) and the O1 parity test,
and passed (2026-12-19). MCP aggregation stays **not shipped**.

1. **`--token-file -` is for `tools list` only.** `hola mcp tools list --token-file -` reads the
   credential from standard input. `token create` and `token rotate` refuse `-` (usage error, no request):
   their `--token-file` names a file the CLI creates, and standard input cannot be one.
2. **`profile grant` and `profile revoke` send only current grants.** The read-modify-write drops
   grants whose target no longer exists (state `stale`), says so on stderr, and sends the rest
   (`PUT …/grants`); a stale grant is not carried forward silently.
3. **`target disable --json` prints `{ deploymentId, results[] }`.** Each result is
   `{ grant, jobId?, status?, error? }`, one per revoked id (`mcp:<endpointId>` or `mcp:*`).
4. **The tool-name grammar is duplicated.** The CLI checks `--tools` names with its own copy of
   `MCP_TOOL_NAME` (`/^[A-Za-z0-9_.-]{1,128}$/`) so a bad name never leaves the machine; the server's
   check is unchanged and remains the authority. The two must be changed together.
5. **Server codes seen by the CLI.** `MCP_ACCESS_STORE_UNAVAILABLE` is `503`; `MCP_NOT_INSTALLED` is
   `409` ([mcp-control-api.md § Amendments](./mcp-control-api.md#amendments-from-the-slice-05-implementation-2026-12-19)).
   Neither changes a command's exit status (1).
6. **Enable is idempotent** (control-API amendment 4): `hola mcp enable` on an enabled platform exits 0.
   *(Amended 2026-12-29, #820.)* Its first line says what happened: `MCP aggregation is on.` when it
   changed the state; `MCP was already on (host gate on); recorded your choice as the operator
   switch.` when the host gate had MCP on and no switch was recorded (under legacy app network
   isolation that recording is `MCP_LEGACY_ISOLATION`, exit 1, like any enable); `MCP aggregation
   was already on. Nothing changed.` when the switch already said on. `hola mcp disable` prints
   `MCP aggregation is off.` or `MCP aggregation was already off. Nothing changed.`. `--json` is the
   route's answer, with `changed` and `recorded`.
