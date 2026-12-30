# Command Contracts — 011

Every command is run from the repository root. Exit codes are part of the contract.

## `packages/release` (`bun run --cwd packages/release <script>`)

| Script | Purpose | Network | Writes | Exit codes |
|---|---|---|---|---|
| `ledger check` | Validates `docs/release/ledger.json` (research R3) and that `LEDGER.md` matches `render(ledger.json)` | none | nothing | 0 ok · 1 violations, one per line: `path: rule: message` |
| `ledger render` | Regenerates `docs/release/LEDGER.md` | none | `LEDGER.md` | 0 · 1 if the ledger is invalid (it refuses to render an invalid ledger) |
| `baseline generate [--out docs/release]` | Builds `baseline.json` + `BASELINE.md` | git, `gh` (optional), raw.githubusercontent.com (optional) | both files | 0 · 3 shallow or missing refs (message names the `git fetch`) · 1 other error. Unreachable optional sources become `unverified` sections, not failures |
| `governance check --repo <owner/name>… [--out docs/release/governance.json]` | Read-only control probe (research R7); branch protection is read from classic protection **and** the branch's active rulesets (`repos/{r}/rules/branches/{b}`) | `gh api -X GET` only | `governance.json` | 0 · 1 if `gh` is not authenticated (message says so; writes nothing) |
| `test` | `bun test src` — hermetic | none | nothing | bun test |

Root `package.json` gains `"test:release": "bun --cwd packages/release test"`, and `test` becomes `… && bun run test:cli && bun run test:release`.

## `bin/vm-qualify`

```
bin/vm-qualify --candidate <cli-vX.Y.Z[-rc.N]> [--from <cli-vX.Y.Z>] [--phase fresh|update|recovery|catalog|all|full]
               [--provider-app <id>] [--bundles <app[@ver][=sha256:..],..>] [--probe-image <ref>]
               [--also-from-prerelease] [--app <id>] [--keep-on-fail] [--report <path>]
               [--dry-run] [-h]
```

- Requires the same `.devcontainer/mcp.env` / environment variables as `vm-catalog-test` (`load_env`, `require_vars`).
- Runs with `HOLA_AUTH_MODE=authentik`. Trusted TLS is used when the test CA exists (`tt_enabled`). Setting `VM_TRUSTED_TLS=1` (environment or `mcp.env`) **requests** it: without the test CA the run is blocked (exit 3) before any VM is created. Unset keeps the default described here; `VM_TRUSTED_TLS=0` forces untrusted. The `fresh`, `update` and `catalog` phases each have a critical `trusted-tls` case: `PASS` only when `tt_enabled` and `auth.<base>` verifies against the test CA, `FAIL` when enabled but unverified, `SKIP` (reason `test CA not configured`) otherwise — so a run without the test CA is always NOT QUALIFIED. `browser-login` still runs without it (the report sets `trustedTls:false`), so the remaining cases produce evidence. The `recovery` and `mcp` phases record no `trusted-tls` case; they run the same check after the stack and authentik are ready, only to set `trustedTls`, which is `true` only when the auth host verified against the test CA in some phase of the run.
- Writes the report to `--report`, default `logs/vm-qualify/report.json`. Scrubbed logs go to `logs/vm-qualify/<phase>/`.
- Exit codes: **0** `QUALIFIED` · **1** `NOT QUALIFIED` · **3** blocked before any VM is created (missing var; CA requested with `VM_TRUSTED_TLS=1` but absent; candidate tag not on `origin`, or `origin` unreachable). The tag is checked with `git ls-remote --tags --exit-code origin refs/tags/<candidate>`, so a clone without local tags is not blocked. With exit 3, the report is still written with `blockedReason`. `--dry-run` skips these checks.
- `env-preserved` (FR-017a): a blank `.env` value filled by the update is allowed only for the keys `packages/compose/scripts/install.sh` fills via `ensure_secret`, derived from that file at the candidate tag when the clone has it, else from the working tree (the case's PASS reason names which). Any other blank→filled key fails the case.
- `--dry-run` runs every step with fake values (like `vm-e2e-suite`) and produces a report whose verdict is computed normally. Selftests use this mode together with stubs.

## `bin/lib/qualify-report.sh` (sourced)

| Function | Contract |
|---|---|
| `qr_init <report-path> <candidate> [from]` | Creates the working files; idempotent per run |
| `qr_phase <name> <vmid>` | Starts a phase |
| `qr_case <id> <critical 0/1> <PASS/FAIL/SKIP> <reason> <secs>` | Appends one case (built with `jq --arg`, never string-built) |
| `qr_not_reached <case-id>…` | Records each listed critical case as `SKIP` with reason `not reached: <id>` |
| `qr_teardown <action> <detail>` | Records the teardown for the current phase (not a case) |
| `qr_finish` | Assembles the report and prints the verdict line `VERDICT: QUALIFIED` or `VERDICT: NOT QUALIFIED` |
| `qr_verdict <report>` | Pure function: prints the verdict computed from the cases |
| `qr_scrub <file>…` | In-place redaction of known secret values (research R9) |

## Workflows

| Workflow | Trigger | Required? | Must never |
|---|---|---|---|
| `ci-bun.yml` | unchanged | yes (`build`) | change |
| `integration.yml` | PR/push to `main`, dispatch | **no** | pass when Docker is absent |
| `qualify.yml` | `workflow_dispatch` (`candidate`, `phase`) | no | report success without its secrets: the preflight fails with `blocked: missing …` |
| `harness-selftest.yml` | unchanged | no | — (picks up `vm-qualify.selftest.sh` automatically) |
