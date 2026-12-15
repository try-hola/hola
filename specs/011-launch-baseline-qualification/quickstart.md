# Quickstart / Validation Guide — 011

Run everything from the repository root using the pinned Bun (`.bun-version`, 1.3.14). Each section states the expected outcome. Interface details are in [contracts/commands.md](./contracts/commands.md), and data shapes are in [data-model.md](./data-model.md).

## 0. Prerequisites

```bash
bun install --frozen-lockfile
git rev-parse --is-shallow-repository   # must print false for baseline generation
git fetch origin --tags                 # baseline needs cli-v* tags locally
gh auth status                          # optional: issue states + governance
```

## 1. Default gate (hermetic, what CI's `build` job runs)

```bash
bun run lint && bun run typecheck && bun run test && bun run build
```

**Expected**: all four pass. `bun run test` now ends with the `@hola/release` suite, which covers the ledger check, the render staleness test, the baseline fixtures and the governance stubs. The run makes no outbound network call from the release suite.

## 2. Ledger

```bash
bun run --cwd packages/release ledger check      # exit 0
bun run --cwd packages/release ledger render     # no diff afterwards: git diff --exit-code docs/release/LEDGER.md
```

**Negative check** (SC-001): copy the ledger, then delete task `"07"`, or set a task to `Verified` with no evidence, or use the status `"Done"`. Point `HOLA_LEDGER_PATH` at the copy and run `ledger check`. **Expected**: exit 1, with each violation naming the path and the rule. The unit suite runs at least 6 such variants.

## 3. Baseline

```bash
bun run --cwd packages/release baseline generate
git diff docs/release/baseline.json docs/release/BASELINE.md
```

**Expected**:
- `main` shows version `0.11.0-rc.18` with `latestPrerelease = cli-v0.11.0-rc.18` 2 commits behind, and `latestStable = cli-v0.10.0` 106 commits behind as of `ebe5cfb`.
- Specs 003–010 are absent from `cli-v0.10.0` and present on `main`.
- `discrepancies[]` contains the plan-of-record "main = 0.10.0 baseline" claim.

**Shallow check**: in a `--depth 1` clone, the command exits 3 and names the fetch to run.

## 4. Governance (read-only)

```bash
bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps
```

**Expected**: every control in `data-model.md` §3 appears for both repositories with `present`, `absent` or `unverifiable`, and `hangar-run` is `unverifiable` (manual). With an unauthenticated `gh`, the command exits 1 and writes nothing. The unit suite asserts that only GET calls are issued.

## 5. Flakes

```bash
for i in 1 2 3 4 5; do bun run test || break; done          # SC-003: 5/5
bun --cwd packages/server test src/__tests__/deployments/contract-broker.test.ts
(cd packages/web && npx vitest run src/__tests__/pages/InstallWizard)
```

**Expected**: 5 of 5 green. The #532 regression test, "expiry firing during finalize's post-hooks runs them once", passes. Reverting the `finalizeContractBackup` ordering locally makes it fail deterministically with 2 post executions.

## 6. Harness (offline)

```bash
for t in $(find bin -name '*.selftest.sh'); do bash "$t" || echo "FAIL $t"; done
bin/vm-qualify --candidate cli-v0.11.0-rc.18 --dry-run --report /tmp/q.json; echo "exit=$?"
jq -r .verdict /tmp/q.json
```

**Expected**:
- Every selftest prints PASS, and `untrusted-golden` is unchanged.
- The dry run exits 0 with `QUALIFIED`, and every case id from `data-model.md` §4 is present.
- `vm-qualify.selftest.sh` proves two things. A stubbed critical FAIL gives `NOT QUALIFIED` with exit 1. A stubbed abort mid-phase gives `not reached` SKIPs, `NOT QUALIFIED` and exit 1 (SC-004).

## 7. Real qualification (owner infrastructure)

You need a Proxmox endpoint and token in `.devcontainer/mcp.env` (see `docs/MCP_VM_TESTING.md`), the template from `bin/proxmox-build-template`, and optionally the test CA (`bin/vm-test-ca init`).

```bash
bin/vm-qualify --candidate cli-v0.11.0-rc.18 --phase all
```

**Expected**: `VERDICT: QUALIFIED` and exit 0, or `NOT QUALIFIED` with the failing case named. Copy the sanitized report to `docs/release/qualification/` only when the ledger cites it.

In CI: run the **Qualify** workflow (`workflow_dispatch`). Without the secrets, the `preflight` job fails with `blocked: missing PROXMOX_…`.

## 8. Integration (Docker)

```bash
bun run test:integration
```

In CI, `integration.yml` does the same. Without a Docker daemon, the guard step fails the job: it does not skip, and it does not pass.
