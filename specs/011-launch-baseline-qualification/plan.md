# Implementation Plan: Launch Baseline, Evidence Ledger and Release Qualification Harness

**Branch**: `011-launch-baseline-qualification` | **Date**: 2026-12-14 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/011-launch-baseline-qualification/spec.md`

## Summary

This feature builds the release-readiness substrate that every later "Before We Announce" prompt writes into, and fixes the two known flake families. The work has five parts:

1. **A new private workspace package, `packages/release`.** It holds three Bun/TypeScript tools:
   - a **baseline generator**: git + catalog + issue state → `docs/release/baseline.json` + `BASELINE.md`;
   - an **evidence-ledger checker and renderer**: `docs/release/ledger.json` → `LEDGER.md`, validated in the default `bun run test` gate;
   - a **read-only governance check**: `gh api` GETs → `docs/release/governance.json`.

   Unit tests use fixtures and stubs and never touch the network.
2. **A qualification script, `bin/vm-qualify`.** It reuses the existing harness libraries (`_common.sh`, `lib/app-test.sh`, `lib/trusted-tls.sh`, `lib/vm-settle.sh`, `vm-web-check`). It runs in Authentik mode, in two phases, each on its own clean VM:
   - **fresh**: bootstrap the candidate, then exercise login, catalog, install, lifecycle, stack restart and uninstall;
   - **update**: bootstrap `cli-v0.10.0`, seed sentinels, run `hola update` to the candidate, and assert preservation.

   It emits one JSON report with PASS/FAIL/SKIP per case. The verdict is `NOT QUALIFIED` if any critical case did not pass. An offline selftest proves the verdict logic.
3. **Two new workflows.**
   - **`integration.yml`** runs the `*.it.ts` suites against the hosted runner's Docker. It is not a required check. It fails if Docker is absent, rather than letting the suites skip silently.
   - **`qualify.yml`** runs `bin/vm-qualify` on `workflow_dispatch`, on a self-hosted runner. Without its secrets it ends `blocked`: failed, with the missing prerequisite named.

   `ci-bun.yml` is not touched.
4. **Flake fixes.**
   - **#532**: disarm the prepare-expiry timer *before* `finalizeContractBackup` runs post-hooks, which closes a real product race. The test drives the expiry through a test seam instead of a 40 ms wall-clock race.
   - **#543**: the wizard `clickNext()` helpers wait on the next step's rendered heading, then assert the unchanged call-count condition.
5. **The initial ledger content.** All 45 tasks and 12 gates with owner `TBD`, owning prompts from the plan of record's batch table, and evidence for tasks 13, 15 and 38 from this work. Blockers are recorded where this environment cannot run a tier.

## Technical Context

**Language/Version**: TypeScript on Bun 1.3.14 (pinned by `.bun-version`); Bash for the harness (`bin/`)

**Primary Dependencies**: Existing ones only:
- Bun's built-in `bun:test` and `Bun.$` / `Bun.spawn`;
- `git`, `gh` and `jq` on the runner;
- the existing harness libraries;
- Playwright, via `bin/lib/web-check.mjs`.

No new npm dependency.

**Storage**:
- Committed JSON, plus Markdown generated from it, under `docs/release/`.
- Qualification reports go to `docs/release/qualification/` only when the ledger cites them.
- Full logs go to the gitignored `logs/vm-qualify/` or to CI artifacts.

**Testing**:
- `bun test` in `packages/release`, with fixtures and stubs;
- `bun:test` for the #532 server test;
- vitest for the #543 web tests;
- `bin/**/*.selftest.sh` for the harness.

**Target Platform**:
- the developer devcontainer;
- GitHub-hosted `ubuntu-latest` (lint, test, integration);
- a self-hosted runner with Proxmox reach (qualification).

**Project Type**: Monorepo tooling, test harness and CI. There is no operator-visible product surface.

**Performance Goals**: The ledger check takes under 2 s, so it adds almost nothing to the gate. Baseline generation takes under 60 s with full history.

**Constraints**:
- The default gate must stay hermetic. The ledger checker reads only committed files. Baseline and governance generation need the network and are never run by `bun run test`.
- `ci-bun.yml` must not change (FR-024).
- The `untrusted-golden` selftest must stay green. That means the existing suites' env rendering and command arguments stay untouched.

**Scale/Scope**: 45 tasks, 12 gates, 2 repositories, about 16 qualification cases.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Applies? | Assessment |
|---|---|---|
| I. Traefik is the default ingress | Indirectly | Qualification asserts reachability *through* Traefik at `<app>.<base>`. It adds no host ports. ✅ |
| II. Remote catalog as single source of truth | Yes | The baseline reads the remote `catalog.json` at a recorded commit. Tests use fixtures. Nothing is vendored. ✅ |
| III. Async deploy lifecycle | Yes (#532 fix) | The fix reorders work *inside* the existing finalize path. Nothing moves to create time. ✅ |
| IV. Real/Mock service pairs | Yes (#532 seam) | The expiry seam is a public, overridable field on `RealDeploymentService`, following the existing "overridable in tests" fields `tsPollIntervalMs` and `authSetupIntervalMs` (`deployment.ts:2703-2721`). No new service. ✅ |
| V. Generic cross-app primitives | No | — |
| VI. Auth platform-agnostic, default-on | Yes | Qualification runs with `HOLA_AUTH_MODE=authentik`, the installed default (Clarification Q1). ✅ |
| VII. Quality gates before merge | Yes | Typecheck, lint, test and build cover the new package. Integration tests stay out of the default suite and Docker-gated, and get a separate workflow. `@hola/release` is private and unpublished, versioned `0.0.0` like `web`. ✅ |

There are no violations, so Complexity Tracking is empty.

**Post-design re-check (after Phase 1)**: still passes. The contracts add no API route, setting or operator-visible behaviour. The only product-code change is the #532 reordering inside `finalizeContractBackup`. It narrows a race and changes no observable contract: post-hooks still run once per finalize.

## Project Structure

### Documentation (this feature)

```text
specs/011-launch-baseline-qualification/
├── plan.md              # This file
├── research.md          # Phase 0 — decisions R1–R12
├── data-model.md        # Phase 1 — ledger, baseline, governance, qualification report
├── quickstart.md        # Phase 1 — how to validate each part
├── contracts/
│   ├── ledger.schema.json
│   ├── qualification-report.schema.json
│   ├── governance.schema.json
│   └── commands.md      # script / CLI interface contracts
├── checklists/requirements.md
└── tasks.md             # Phase 2 (/speckit-tasks)
```

### Source Code (repository root)

```text
packages/release/                     # NEW private workspace package (@hola/release, 0.0.0)
├── package.json                      # scripts: typecheck, lint, test, baseline, ledger, governance
├── tsconfig.json
├── README.md
└── src/
    ├── ledger/{types,validate,render,cli}.ts
    ├── baseline/{git,features,catalog,issues,render,cli}.ts
    ├── governance/{controls,cli}.ts
    └── __tests__/                    # hermetic: fixtures, temp git repos, stubbed gh
        ├── ledger.test.ts            # committed ledger passes; ≥6 broken variants fail
        ├── ledger-render.test.ts     # committed LEDGER.md == render(ledger.json)
        ├── baseline.test.ts          # temp git repo → expected refs/presence; shallow refusal
        ├── governance.test.ts        # stubbed gh → present/absent/unverifiable; GET-only
        └── fixtures/

docs/release/                         # NEW
├── README.md                         # regenerate / update / check / qualify (FR-036)
├── ledger.json   + LEDGER.md
├── baseline.json + BASELINE.md
├── governance.json
├── pending-issues.md                 # deferred work to file as issues
└── qualification/                    # cited sanitized reports only

bin/
├── vm-qualify                        # NEW — two-phase qualification, JSON report, verdict
├── vm-qualify.selftest.sh            # NEW — stubbed verdict logic, report shape, scrubbing
└── lib/
    ├── qualify-report.sh             # NEW — case recording, JSON emit, scrub
    └── app-test.sh                   # header comment corrected (not sourced by vm-e2e-suite)

.github/workflows/
├── integration.yml                   # NEW — real Docker, non-required, fails without Docker
├── qualify.yml                       # NEW — workflow_dispatch, self-hosted, blocked w/o secrets
└── ci-bun.yml                        # UNCHANGED (FR-024)

packages/server/src/services/core/deployment.ts                     # #532 ordering + expiry seam
packages/server/src/__tests__/deployments/contract-broker.test.ts   # #532 deterministic + regression
packages/web/src/__tests__/pages/InstallWizard.{channels,grants,restore,profiles}.test.tsx  # #543
package.json                          # root `test` gains `&& bun run test:release`
docs/MCP_VM_TESTING.md                # vm-qualify section
CONTRIBUTING.md                       # integration now also runs in CI (non-required)
```

**Structure Decision**: The tooling is a workspace package, so the existing `--filter './packages/*'` lint, typecheck and build cover it without any workflow edit. Only the root `test` script, which lists its suites explicitly, gains one entry. Qualification stays in `bin/`, next to the harness it reuses (FR-016), as a new sibling script rather than an edit to `vm-e2e-suite` or `vm-catalog-test`. That keeps the `untrusted-golden` selftest byte-stable.

## Complexity Tracking

No constitution violations.
