---
description: "Task list for 011 — launch baseline, evidence ledger and release qualification harness"
---

# Tasks: Launch Baseline, Evidence Ledger and Release Qualification Harness

**Input**: Design documents from `/specs/011-launch-baseline-qualification/`

**Prerequisites**: plan.md, spec.md, research.md (R1–R13), data-model.md, contracts/, quickstart.md

**Tests**: Required. The spec's FRs (FR-014, FR-023, FR-029–FR-032, FR-033) and success criteria (SC-001–SC-004, SC-006) demand test-backed verification.

**Organization**: Grouped by user story (spec.md US1–US7).

**Repo rules for every task** (from CLAUDE.md and the constitution):
- Use Bun 1.3.14. Never npm for installs.
- Use `bun audit`, not `npm audit`.
- After lint fixes, re-run typecheck.
- Run the harness selftests after any `bin/` change.
- Never weaken an existing assertion, validator, workflow or required check.
- Deferred work becomes a GitHub issue, never an inline TODO.
- Commit trailer: `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Setup

**Purpose**: Scaffold the `@hola/release` package and the `docs/release/` folder (research R1).

- [X] T001 Create `packages/release/package.json`:
  - `name: "@hola/release"`, `version: "0.0.0"`, `private: true`, `type: "module"`.
  - scripts: `typecheck` (`tsc --noEmit`), `lint` (`bunx --bun eslint .`), `test` (`bun test src`), `ledger` (`bun src/ledger/cli.ts`), `baseline` (`bun src/baseline/cli.ts`), `governance` (`bun src/governance/cli.ts`).
  - devDependencies at the same versions as `packages/shared/package.json`.
- [X] T002 [P] Create `packages/release/tsconfig.json`, mirroring `packages/shared/tsconfig.json` (`types: ["bun"]`, `rootDir: src`, `include: ["src"]`), and `packages/release/README.md` pointing to `docs/release/README.md`.
- [X] T003 Run `bun install` to register the workspace in `bun.lock`. Verify that `bun install --frozen-lockfile` then succeeds, and that `bun run lint`, `bun run typecheck` and `bun run build` include `@hola/release` and pass.
- [X] T004 Add `"test:release": "bun --cwd packages/release test"` to the root `package.json`, and append `&& bun run test:release` to the root `test` script. Change no other script.
- [X] T005 [P] Create `docs/release/README.md` with section stubs for: regenerate the baseline, update and check the ledger, run governance, run qualification locally and in CI, and owner-provided infrastructure. These are filled in by T047.

---

## Phase 2: Foundational

**Purpose**: Ledger types and the fixed task/gate catalogue. Every story's evidence lands here.

- [X] T006 Create `packages/release/src/ledger/types.ts` with the `Ledger`, `Task`, `Gate`, `EvidenceItem`, `Blocker`, `Deferral` and `Status` types, per data-model.md §1 (`Ledger.*`, `Task.*`, `Gate.*`, `EvidenceItem.*`, `Blocker.*`). Add a frozen `CATALOGUE` constant holding the 45 tasks and 12 gates from the plan of record. For each task it records `id`, `title`, `group`, `priority` (data-model.md `Task.group` / `Task.priority`: P0 for 01–15, P1 for 16–45), `owningPrompt` and `contributingPrompts` (data-model.md `Task.owningPrompt` / `Task.contributingPrompts`, using the batch-table rule including the 15 and 38 exceptions), the anchors, and the gate membership. Copy titles, anchors, gate titles, the task→gate mapping and the batch table verbatim from `specs/011-launch-baseline-qualification/plan-of-record.md` (data-model.md `Task.id` two-digit `01`–`45`, `Gate.id` `G01`–`G12`, `Task.anchors` as `hola#N`/`apps#N`); do not consult Notion. Also add a `PROMPT_BATCHES` table (prompts 01–10 → task IDs and dependencies) for US7.

**Checkpoint**: types compile (`bun run --cwd packages/release typecheck`).

---

## Phase 3: User Story 2 — Evidence ledger (P1) 🎯 MVP

**Goal**: One checked home for the status and evidence of all 45 tasks and 12 gates.

**Independent Test**: `ledger check` passes on the committed ledger and fails on ≥6 broken variants (SC-001).

### Tests

- [X] T007 [P] [US2] Write `packages/release/src/__tests__/ledger.test.ts`.
  - The committed `docs/release/ledger.json` validates with zero violations.
  - One failing fixture per rule in research R3, each asserting the violation's `rule` and `path`. Build them by mutating a valid in-memory ledger:
    - missing task 07;
    - extra task 46;
    - duplicate gate;
    - status `Done`;
    - `Verified` with no evidence;
    - `Verified` with an evidence item missing `command`;
    - `Verified` with an open blocker;
    - `Deferred` without `approvedBy`;
    - owningPrompt `11`;
    - contributingPrompts containing the owningPrompt;
    - gate referencing task `99`;
    - task.gates/gate.tasks disagreement;
    - priority P1 on task 03;
    - bad anchor `foo#1`.

  That is at least 14 variants, which exceeds SC-001's 6.
- [X] T008 [P] [US2] Write `packages/release/src/__tests__/ledger-render.test.ts`:
  - `render(ledger)` is deterministic: two calls return identical strings.
  - The committed `docs/release/LEDGER.md` equals `render(committed ledger.json)` byte for byte. The failure message tells the reader to run `bun run --cwd packages/release ledger render`.
  - The output groups tasks by priority and group, and has a gate table and a prompt matrix section.

### Implementation

- [X] T009 [US2] Implement `packages/release/src/ledger/validate.ts`: `validate(ledger): Violation[]`, covering every rule in research R3. Enforce data-model.md `Task.status` / `Gate.status` against `Ledger.statusVocabulary`. Apply the requirements of data-model.md `EvidenceItem.ref` / `.command` / `.environment` / `.result` / `.date`, `Blocker.open` and `Deferral.reason` / `.approvedBy` / `.approvedOn`. `In review` without evidence is a warning, not an error. data-model.md `Task.id`, `Gate.id`, `Task.priority`, `Task.group` and `Task.anchors` are checked against `CATALOGUE` (an unknown or missing id is an error).
- [X] T010 [US2] Implement `packages/release/src/ledger/render.ts`: deterministic Markdown with a header that says "generated from ledger.json — do not edit". Sections:
  - a summary of counts by status;
  - P0 and P1 tables, grouped (ID, title, owner, status, owning prompt, gates, anchors as links, evidence count, open blockers);
  - a gates table;
  - per-entry evidence and blocker detail;
  - the prompt matrix (US7, from `owningPrompt` / `contributingPrompts`).
- [X] T011 [US2] Implement `packages/release/src/ledger/cli.ts`:
  - `check` exits 0, or exits 1 and prints `path: rule: message` lines. It also fails when `LEDGER.md` is stale.
  - `render` refuses an invalid ledger.
  - `HOLA_LEDGER_PATH` / `HOLA_LEDGER_MD` override the paths so negative variants can be checked by hand.
  - Exit codes per `contracts/commands.md`.
- [X] T012 [US2] Author `docs/release/ledger.json` from `CATALOGUE`:
  - every task and gate starts `Not started` with owner `TBD`, `evidence: []` and `blockers: []`;
  - `planOfRecord.url` is the Notion plan page and `reviewed` is `2026-12-12`.

  Generate `docs/release/LEDGER.md` with `ledger render`. Evidence for tasks 13, 15 and 38 is added in Phase 10 (T050–T052).

**Checkpoint**: `bun run --cwd packages/release test` is green, and `bun run test` includes it.

---

## Phase 4: User Story 1 — Release baseline (P1)

**Goal**: Measured refs, versions and per-ref feature presence. Discrepancies with the plan of record are made explicit.

**Independent Test**: Run the generator against a temp git fixture repo, and check refs and presence against expected values. A shallow clone is refused with exit 3.

### Tests

- [X] T013 [P] [US1] Write `packages/release/src/__tests__/baseline.test.ts`.
  - Build a temp git repo in `beforeAll` (`git init`, scripted commits that add `specs/001-a`, tag `cli-v0.1.0`, add `specs/002-b` plus a file containing a probe symbol, tag `cli-v0.2.0-rc.1`, one more commit on `main`, a `release/x` branch), with `packages/cli/package.json` versions per commit.
  - Assert refs (data-model.md `RefRow.kind` / `.version` / `.aheadOfMain` / `.behindMain`), spec presence per ref (method `tree`), symbol-probe presence (method `symbol`), and ancestry presence (method `ancestry`).
  - Assert that a `--depth 1` clone of the fixture makes `generateBaseline` throw the shallow error, which maps to exit 3.
  - Assert that the catalog and issue sources are injected stubs: a fixture `catalog.json` with mixed channels gives the correct `CatalogBaseline.stableChannelEntries`, and a stub failure gives an `Unverified` section.
  - Assert that a plan-of-record claim that mismatches produces a `discrepancies[]` row.

### Implementation

- [X] T014 [P] [US1] Implement `packages/release/src/baseline/git.ts`:
  - shallow and missing-ref refusal, with an error that names the `git fetch` command;
  - ref discovery: `main`, the latest stable `cli-v*` (no `-`), the latest prerelease, and `release/*` remote branches;
  - per ref: sha, `packages/cli/package.json` version, commit date, and ahead/behind via `git rev-list --left-right --count`.

  Shapes per data-model.md `RefRow.*`. Use `Bun.spawn` with argv arrays and no shell strings.
- [X] T015 [P] [US1] Implement `packages/release/src/baseline/features.ts`.
  - The curated table covers specs 001–010 (`tree` probe on `specs/<dir>`) and the CLAUDE.md-named fixes F02–F16, plus #496, #524, #584, #596 and #622 (`symbol` probes: path + grep of a symbol each fix introduced; research R4). No skip-if-shallow test: unit tests use a fixture git repo built in a temp dir, and `baseline generate` itself exits non-zero naming the probe when any probe in the table is absent on `main` (a dead probe is a table bug, not a feature absence).
  - Output follows data-model.md `FeatureRow.presence[*].{present,method,detail}`.
- [X] T016 [P] [US1] Implement `packages/release/src/baseline/catalog.ts` (catalog via `git ls-remote` + raw.githubusercontent.com fetch, injectable fetcher) and `packages/release/src/baseline/issues.ts` (anchors from the ledger via `gh api` GET, injectable runner). On any failure, return data-model.md `Unverified`.
- [X] T017 [US1] Implement the architecture and dependency inventory in `packages/release/src/baseline/inventory.ts`:
  - parse `.github/workflows/cli-release.yml` for the CLI `for t in …` targets and the image `platforms:` (data-model.md `ArchRow.*`, with `tested: false` unless a cited qualification report names the architecture);
  - read the `.bun-version` and `packageManager` pins and the workspace package versions;
  - record the Docker and Compose minimums by citing `docs/OPERATIONS.md` (path:line);
  - run `bun audit` and record its exit code and summary.
- [X] T018 [US1] Implement `packages/release/src/baseline/render.ts` and `packages/release/src/baseline/cli.ts` (`generate [--out]`), plus the plan-of-record claims input `packages/release/src/baseline/plan-of-record.json` with the claims "main ebe5cfb is the 0.10.0 baseline", "22 stable-channel app entries" and "release listing includes cli-v0.11.0-rc.18". `candidate` is filled as a proposal per spec Assumptions (0.11 line, specs 003–010 in scope, Tailscale experimental), with data-model.md `Baseline.candidate.status` = `"proposal — awaiting owner decision"`.
- [X] T019 [US1] Generate `docs/release/baseline.json` and `docs/release/BASELINE.md` against the real repository: fetch tags and enough history first, and never shallow. Spot-check every ref, version and spec-presence cell against `git` by hand (SC-002), and record the spot-check in the task 15 evidence (T051). Add the known gaps:
  - non-hermetic `catalog-oci.test.ts`;
  - no update or login case in the existing suites;
  - no CI for `*.it.ts`;
  - no `CODE_OF_CONDUCT`;
  - `required_approving_review_count: 0`;
  - plus any other measured gaps.

**Checkpoint**: baseline tests are green, and the committed baseline reflects `main` at its generation SHA.

---

## Phase 5: User Story 4 — Deterministic tests (P1)

**Goal**: The #532 and #543 flakes are gone, assertions are unchanged, and regression tests are in place.

**Independent Test**: `bun run test` passes 5 of 5 times in a row (SC-003), and the #532 regression fails deterministically against the old ordering.

### Tests

- [X] T020 [US4] In `packages/server/src/__tests__/deployments/contract-broker.test.ts`:
  - Rewrite "finalize closes it, so nothing expires afterwards" (`:509-527`) to capture the expiry callback via the new `prepareExpiryScheduler` seam (T022) instead of a 40 ms timer, per research R11. Keep every original `expect(docker.execsFor('post')).toHaveLength(1)` assertion verbatim. Set `process.env.HOLA_BACKUP_PREPARE_TIMEOUT_MS = '1'` before `prepare()` (restore it in `afterEach`); the stubbed scheduler only captures the callback and never auto-fires. After `finalize`, wait ≥5 ms (`await Bun.sleep(5)`) so `isPrepareExpired` would be true, fire the captured callback, and assert the count is still 1.
  - Add the regression test "an expiry firing while finalize runs post-hooks runs them exactly once". Use the same env + captured scheduler + ≥5 ms wait. Gate the docker double's `post` exec on a deferred, start `finalize`, fire the captured expiry inside the window, release, and assert `execsFor('post')` has length 1. Verify the new test FAILS with 2 against the pre-fix ordering by temporarily reverting T021 locally, and record that in the task 13 evidence summary.
- [X] T021 [US4] Fix the product ordering in `packages/server/src/services/core/deployment.ts` `finalizeContractBackup` (`:5399-5423`). `clearTimeout(this.prepareExpiryTimer)` and persist the cleared `openSince` **before** `runPostHooks`, so the prepare is owned exactly once (research R11 step 1). Keep the failure reporting of post-hooks unchanged. Update the CLAUDE.md architecture note only if an existing note describes this ordering; otherwise none is needed.
- [X] T022 [US4] Add `public prepareExpiryScheduler = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(fn, ms);` beside `tsPollIntervalMs` in `packages/server/src/services/core/deployment.ts` (`~:2703-2721`), with an "overridable in tests" comment, and use it in `openPrepare` (`:5336-5357`) in place of the direct `setTimeout`. Keep `.unref?.()`.
- [X] T023 [P] [US4] Create `packages/web/src/__tests__/helpers/wizard.ts` with `clickNext({ expectStep })`. It clicks Next, awaits `screen.findByRole('heading', { name: expectStep })`, then asserts `draftsApi.update.mock.calls.length` is greater than `before` (the original assertion, unchanged; research R12). Take `draftsApi` as a parameter so each test file passes its own mock.
- [X] T024 [US4] Switch `packages/web/src/__tests__/pages/InstallWizard.channels.test.tsx` (`clickNext` `:135-139`, `walkToSummary` `:142-149`, `renderWizard` `:120-133`) to the shared helper. Give each step its expected heading. Give `renderWizard`'s initial wait and the "#493 regression" `findBy`/`waitFor` (`:420-427`) an explicit `{ timeout: 5000 }` render budget, with a comment citing hola#543 and research R12. Keep both named tests' assertions (`toHaveBeenCalledTimes(2)`, `allowMultiple === true`, and the two `queryByText(...).not.toBeInTheDocument()` checks) unchanged.
- [X] T025 [P] [US4] Apply the same helper to `packages/web/src/__tests__/pages/InstallWizard.grants.test.tsx` (`:85`), `InstallWizard.restore.test.tsx` (`:107`, `:115`) and `InstallWizard.profiles.test.tsx` (`:90`). Assertions stay unchanged.
- [X] T026 [US4] Prove determinism and record counts for the task 13 evidence:
  - run `bun run test` 5 consecutive times, which must give 5 of 5 green (SC-003);
  - run `cd packages/web && npx vitest run src/__tests__/pages/InstallWizard` 5 times;
  - run `bun --cwd packages/server test src/__tests__/deployments/contract-broker.test.ts` 5 times.

  Save the per-run pass/fail/skip counts to `specs/011-launch-baseline-qualification/evidence/flake-runs.md`.

**Checkpoint**: green 5 of 5, with the original assertion text intact (`git diff` shows no removed or relaxed `expect` in these files).

---

## Phase 6: User Story 3 — Qualification harness (P1)

**Goal**: `bin/vm-qualify` runs two phases with a machine-readable report, and a skipped critical case can never pass.

**Independent Test**: The offline selftest drives the verdict through critical FAIL, critical SKIP and abort, and each must give `NOT QUALIFIED` with exit 1 (SC-004). A `--dry-run` produces a schema-shaped report.

### Tests

- [X] T027 [P] [US3] Write `bin/lib/qualify-report.selftest.sh`, following the style of `bin/lib/app-test.selftest.sh` (an ok/bad counter, a final `PASS|FAILED` line). Source `bin/lib/qualify-report.sh` in a temp dir and assert:
  - all critical PASS gives `QUALIFIED`;
  - one critical FAIL gives `NOT QUALIFIED`;
  - one critical SKIP gives `NOT QUALIFIED`;
  - a non-critical FAIL with all criticals PASS gives `QUALIFIED`;
  - zero critical cases gives `NOT QUALIFIED`;
  - `qr_not_reached` writes SKIPs with reason `not reached: <id>`;
  - a teardown failure does not change the verdict;
  - the report validates against `contracts/qualification-report.schema.json`. Check required keys and enums with `jq`, since no schema validator dependency is added;
  - `qr_scrub` replaces seeded secret values (a fake `HOLA_API_KEY`, `PROXMOX_TOKEN_SECRET`, `AUTHENTIK_SECRET_KEY` and `TRAEFIK_DASHBOARD_PASSWORD`) in both a report and a log file;
  - reasons containing quotes and newlines produce valid JSON.
- [X] T028 [P] [US3] Write `bin/vm-qualify.selftest.sh` using the PATH-stub plus sourced-script pattern of `bin/lib/untrusted-golden.selftest.sh`. Use `vm-qualify`'s `return 0`-when-sourced guard, and stub `bun`, `curl`, `vm-ssh`, `vm-create`, `vm-destroy` and `vm-web-check`. Assert:
  - a full stubbed run of both phases gives `QUALIFIED`, exit 0, and every case id from data-model.md §4 (`Case.id` catalogue) present with the right `critical` flag;
  - a stubbed `browser-login` failure gives `NOT QUALIFIED`, exit 1;
  - with `tt_enabled` false (no test CA), `trusted-tls` is a critical `SKIP` in both phases and the verdict is `NOT QUALIFIED`, exit 1, even when every other case passes (spec US3 AS-3);
  - a stubbed `bootstrap` abort gives the remaining fresh-phase criticals as `not reached` SKIPs, `NOT QUALIFIED`, exit 1;
  - a missing `PROXMOX_*` variable gives exit 3, with `blockedReason` in the report;
  - in the update phase, a stubbed `.env` map where `COMPOSE_FILE` changed to its installer value passes `env-preserved`, while a changed `HOLA_API_KEY` fails it (FR-017a);
  - an `acme.json` checksum mismatch fails `acme-preserved`;
  - `untrusted-golden.selftest.sh` still passes, so the existing suites are untouched.

### Implementation

- [X] T029 [US3] Implement `bin/lib/qualify-report.sh` per `contracts/commands.md` (`qr_init`, `qr_phase`, `qr_case`, `qr_not_reached`, `qr_teardown`, `qr_finish`, `qr_verdict`, `qr_scrub`). Build all JSON with `jq -n --arg/--argjson`. Fields follow data-model.md `QualificationReport.*`, `Case.*` and `Teardown.*`.
- [X] T030 [US3] Implement `bin/vm-qualify`. Header comment in the house style of `vm-e2e-suite`. It sources `_common.sh`, `lib/trusted-tls.sh`, `lib/vm-settle.sh`, `lib/app-test.sh` and `lib/qualify-report.sh`.
  - Flags per `contracts/commands.md`. Add `is_dry`, and a `[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0` guard.
  - Env rendering is the same as `vm-catalog-test`'s `setup_render_env` (`HOLA_AUTH_MODE=authentik`, `HOLA_AUTHENTIK_DOMAIN`), but written to `.devcontainer/hola-qualify.env` (gitignored by `hola-*.env`).
  - Fresh phase steps per research R8: reuse `at_install`, `at_verify_up`, `at_stop`, `at_restart` and `at_uninstall` with `AT_*` globals, and `bin/vm-web-check --url "$DASHBOARD_URL" --key "$API_KEY" --vmid "$VMID" --out logs/vm-qualify/fresh/web` for `browser-login` (`--vmid` is required for the OIDC path to read the Authentik password). Add a critical `trusted-tls` case in each phase, run after the trusted Traefik cert step: `PASS` only if `tt_enabled` and `tt_wait_trusted` verifies `auth.<base>` against the test CA, `FAIL` if enabled but unverified, `SKIP` (reason `test CA not configured`) if not enabled. Add a new `start` step (`hola start` → wait for `running`) and a `stack-restart` step (`vm-ssh -- 'cd /opt/hola && docker compose restart'`, then stack health and app reach).
  - Every step maps to `qr_case` with its critical flag from data-model.md §4. On abort, call `qr_not_reached` for the remaining critical ids.
  - Teardown uses a `trap` like `vm-e2e-suite` `cleanup` and calls `qr_teardown`. A teardown failure is recorded and never changes the verdict.
  - At the end, scrub the report and logs (`qr_scrub`), print the verdict, and exit 0, 1 or 3.
- [X] T031 [US3] Implement the update phase in `bin/vm-qualify` (research R8):
  - before scripting the `from` bootstrap, read the 0.10.0 CLI's flags with `git show cli-v0.10.0:packages/cli/src/commands/bootstrap.ts` and use only flags that version accepts; record the exact argv in a comment;
  - download the `--from` CLI binary (`hola-linux-x64` or `hola-linux-arm64` matching the devcontainer, from the GitHub release) into `logs/vm-qualify/bin/`;
  - `bootstrap --ref <from>` with it, then install the app;
  - seed the sentinels: a data-root file sha256 over `vm-ssh`, plus a vaultwarden account registration through `/identity/accounts/register` (random nonproduction email + master-password hash);
  - capture the `.env` key→value map, the `acme.json` sha256 and mode, and the deployment id;
  - `hola update --ref <candidate> --no-self-update --keep-auth-mode` with the working-tree CLI;
  - post-update health, reach, the sentinel checks, and the `.env` map diff with the installer-managed allowlist (`COMPOSE_FILE`, `COMPOSE_PROFILES`, `HOLA_AUTHENTIK_PUBLIC_URL`, and blank→filled `ensure_secret` keys);
  - the `acme.json` checksum and `0600` mode, and the deployment id with status `running`;
  - the vaultwarden half of `data-preserved`: re-POST the same registration and require the "already exists" refusal (a fresh database would accept it). Do NOT use `prelogin` — it returns default KDF params for any email and cannot distinguish preserved from lost data.

  `from-bootstrap` failures are recorded distinctly from `update` failures. `--also-from-prerelease` adds the non-critical `update-from-prerelease` case.
- [X] T032 [P] [US3] Correct the header of `bin/lib/app-test.sh` (`:6`). It is sourced by `vm-catalog-test` and `vm-qualify`, not by `vm-e2e-suite`. This is a comment-only change.
- [X] T033 [US3] Run every `bin/**/*.selftest.sh`, and run `bin/vm-qualify --candidate cli-v0.11.0-rc.18 --dry-run --report /tmp/q.json`. Expect exit 0, and expect the report to contain the full case catalogue. Record the results for the task 13 evidence.

**Checkpoint**: all selftests pass and `untrusted-golden.txt` is unchanged.

---

## Phase 7: User Story 5 — CI stages (P2)

**Goal**: Each tier runs where it can and reports honestly where it cannot. `ci-bun.yml` is untouched.

**Independent Test**: The workflows parse. `ci-bun.yml` has no diff. The integration and preflight guards fail when their prerequisite is absent. This is shown with `act` where available, or by inspecting the guard scripts in isolation.

- [X] T034 [P] [US5] Create `.github/workflows/integration.yml` per research R10:
  - triggers: PR/push on `main`, plus `workflow_dispatch`;
  - `permissions: contents: read`; actions SHA-pinned to the same SHAs `ci-bun.yml` uses; `bun-version-file: .bun-version`;
  - steps: `bun install --frozen-lockfile`, then a Docker guard step (`docker version --format '{{.Server.Version}}'`, which fails the job with "integration requires a Docker daemon; refusing to report a skip as a pass"), then `bun run test:integration`;
  - write the pass/fail/skip counts to `$GITHUB_STEP_SUMMARY`;
  - a header comment explaining that the job is NOT required and why (Clarification Q4).
- [X] T035 [P] [US5] Create `.github/workflows/qualify.yml` per research R10:
  - `workflow_dispatch` inputs `candidate` (required) and `phase` (`all|fresh|update`);
  - a `preflight` job on `ubuntu-latest` that checks the `PROXMOX_API_URL`, `PROXMOX_TOKEN_ID`, `PROXMOX_TOKEN_SECRET` and `PROXMOX_NODE` secrets and the `VM_TEMPLATE_ID` var for non-empty values, and fails with `blocked: missing <names>` in the step summary;
  - a `qualify` job (`needs: preflight`, `runs-on: [self-hosted, hola-qualify]`) that writes `.devcontainer/mcp.env` from secrets with `umask 077`, runs `bin/vm-qualify`, and uploads the report and logs as artifacts (retention 30 days);
  - the schedule is commented out, with a note;
  - SHA-pinned actions and minimal permissions.
- [X] T036 [US5] Validate the workflow YAML: parse each file with `bun -e` and the `yaml` package from `shared`, or with `python3 -c 'import yaml'` if available. Confirm with `git diff --exit-code .github/workflows/ci-bun.yml .github/workflows/harness-selftest.yml .github/workflows/audit.yml` that existing workflows are unchanged (FR-024, FR-027, FR-028). If `act` is installed, dry-run integration (`act -W .github/workflows/integration.yml -n`).
- [X] T037 [P] [US5] Update `CONTRIBUTING.md` (`:75-80`). Integration now also runs in CI as a non-required check, and the manual gate before tagging still applies. Also update the release section's pointer to `docs/release/README.md`.

---

## Phase 8: User Story 6 — Governance check (P2)

**Goal**: Measured governance across both repositories, read-only.

**Independent Test**: Stubbed `gh` produces present, absent and unverifiable outcomes, and every call is a GET (SC-006).

### Tests

- [X] T038 [P] [US6] Write `packages/release/src/__tests__/governance.test.ts` with an injected runner that records argv and returns canned `{status, body}`. Assert:
  - the outcome for each control id in data-model.md §3 (`Control.id`, `Control.outcome`), including `required-reviews` with an observed count of 0 resolving to `absent`, plus its observed string;
  - a 404 on branch protection with `adminAccess:false` resolving to `unverifiable`, and with `adminAccess:true` resolving to `absent`;
  - a 403 on `private-vulnerability-reporting` resolving to `unverifiable`;
  - `hangar-run` always `unverifiable`;
  - every recorded call including `-X GET` and none including `POST`, `PUT`, `PATCH` or `DELETE`;
  - an unauthenticated `gh` making the CLI exit 1 and write nothing.

### Implementation

- [X] T039 [US6] Implement `packages/release/src/governance/controls.ts`, using the control table and outcome rules from research R7. The runner is injectable (default `gh api -X GET <path> --include`, parsing the status line), and no exported path can issue a non-GET.
- [X] T040 [US6] Implement `packages/release/src/governance/cli.ts`: `check --repo … [--out]`, writing data-model.md `Governance.*` with fixed key order.
- [X] T041 [US6] Run `governance check --repo try-hola/hola --repo try-hola/apps` for real, and commit `docs/release/governance.json`. Every `absent` or `unverifiable` control becomes a manual-check blocker or gap on ledger task 38 (T052). Change no setting.

---

## Phase 9: User Story 7 — Coordination matrix (P3)

**Goal**: Each later prompt knows the tasks, gates and contracts it owns.

**Independent Test**: Every task has exactly one owning prompt, consistent with `PROMPT_BATCHES` and the plan of record's batch table.

- [X] T042 [P] [US7] Add to `packages/release/src/__tests__/ledger.test.ts` assertions that every task's `owningPrompt` matches `PROMPT_BATCHES`, that task 15 is owned by 01 with contributor 10, and that task 38 is owned by 01 with contributors 03 and 08 (data-model.md `Task.owningPrompt` / `Task.contributingPrompts`).
- [X] T043 [US7] Extend `render.ts` with the prompt-matrix section: prompts 01–10 with their task IDs, gate contributions, declared dependencies, and the shared contracts each must coordinate on. The shared contracts are taken from the plan of record's note: deployment, manifest and grant contracts for prompts 02/04/05. Regenerate `LEDGER.md`.

---

## Phase 10: Polish, evidence and follow-ups

- [X] T044 [P] Add a "Release qualification (`bin/vm-qualify`)" section to `docs/MCP_VM_TESTING.md`: purpose, phases, flags, report and verdict semantics, where reports go, and what needs owner infrastructure.
- [X] T045 [P] Add a one-line pointer in `CLAUDE.md` under "Disposable-VM testing" to `bin/vm-qualify` and `docs/release/`. The SPECKIT block was already updated by plan.
- [X] T046 Run the full gate with the pinned Bun: `bun run lint && bun run typecheck && bun run test && bun run build`. Re-run typecheck after any lint fix. Also run `bun audit`, because `bun.lock` changed, and run every `bin/**/*.selftest.sh`. Record the commands and counts.
- [X] T047 Fill `docs/release/README.md` (FR-036): the baseline, ledger, governance and qualification commands; the CI stages and what each reports; and owner-provided infrastructure (Proxmox endpoint + least-privilege token, template VM, the self-hosted runner labelled `hola-qualify`, optional test CA) with what each costs if it is absent. Document the committed-report convention (FR-022a): sanitized reports cited by the ledger live at `docs/release/qualification/<YYYY-MM-DD>-<candidate>-<verdict>.json`; logs are never committed.
- [X] T048 Search for duplicates (`gh api -X GET search/issues -f q='repo:try-hola/hola is:issue httpbin OR "catalog-oci"'`), then file **one** issue in `try-hola/hola`: "Default test suite is not hermetic: catalog-oci.test.ts fetches httpbin.org and its catch-all tests cannot fail". Cite `packages/server/src/__tests__/bundles/catalog-oci.test.ts:52` and the `expect(true).toBe(true)` catch blocks, and link task 13 / spec 011. End the body with the Claude Code footer. Record the issue number in the ledger task 13 anchors and in `docs/release/BASELINE` known gaps (`trackedBy`). If filing fails, add the issue to `docs/release/pending-issues.md` instead.
  Filed as try-hola/hola#634.
- [X] T049 Search for duplicates, then file **one** issue: "Owner action: make the `integration` check required after 10 consecutive green runs on main". Link `integration.yml` and Clarification Q4. If an existing issue covers it (e.g. hola#244), add nothing and link that issue instead.
  Filed as try-hola/hola#635.
- [X] T050 Ledger **task 13** (`docs/release/ledger.json`). Set status `In progress`, and add evidence items (data-model.md `EvidenceItem.*`) for the gate run (T046), the flake runs (T026), the #532 regression demonstration (T020), the selftests and the dry-run verdict (T033). Add open blockers (data-model.md `Blocker.*`):
  - "No Docker daemon in the authoring environment; `bun run test:integration` not run here — CI `integration.yml` will supply it", removable by: the first CI run on this branch;
  - "No Proxmox / self-hosted runner; no real `bin/vm-qualify` run", removable by: owner provides the infrastructure per `docs/release/README.md`.

  Link hola#244, hola#532, hola#543 and the T048 and T049 issues.
- [X] T051 Ledger **task 15**: status `In progress` (planning only). Add evidence: the baseline generation command, SHA and date, and the SC-002 spot-check. In notes, record that the candidate proposal awaits an owner decision.
- [X] T052 Ledger **task 38**: status `In progress`. Add the governance-run evidence (T041). Add a blocker for each `absent` or `unverifiable` control, naming the manual check, and a blocker for "Hangar governance run not performed". Link hola#375.
- [X] T053 Gates: G02 and G12 move to `In progress`, with evidence links to tasks 13 and 38 respectively and their blockers mirrored. No gate is `Verified`. Run `ledger render` and `ledger check`, which must exit 0.
- [X] T054 Final pass:
  - run the quickstart.md sections 1–6 and record the results;
  - confirm `git diff --stat` touches only the files named in plan.md;
  - confirm no `TODO`/`FIXME` was added: `git diff | grep -E '^\+.*(TODO|FIXME)'` must be empty;
  - SC-007 walkthrough: in a fresh clone (`git clone --no-local` into the scratch dir), follow only `docs/release/README.md` to run `ledger check`, `baseline generate --out /tmp/b.json` and `bin/vm-qualify --dry-run`; time it, and record the elapsed minutes and any step the README did not explain in `evidence/sc-007-walkthrough.md`.

---

## Dependencies & Execution Order

- **Setup (T001–T005)** → **Foundational (T006)** → all stories.
- **US2 ledger (T007–T012)** is the MVP and the evidence sink. US1, US4, US3 and US6 write evidence into it in Phase 10, and they can proceed in parallel with US2 apart from that final write.
- **US1** (T013–T019) depends on T006 only (it reads ledger anchors for issue state).
- **US4** (T020–T026) is independent of every other story. T022 comes before T020 (the seam), T021 comes before the final T020 assertion, and T023 comes before T024 and T025.
- **US3** (T027–T033): T029 comes before T030 and T031. Write the tests (T027, T028) first and see them fail.
- **US5** (T034–T037) depends on T004 (the `test:release` script), but is otherwise independent.
- **US6** (T038–T041) depends on T001–T003.
- **US7** (T042–T043) depends on T010.
- **Phase 10** depends on all stories. T050–T053 depend on T026, T033, T041 and T046.

## Parallel Opportunities

- T002 ∥ T005. T007 ∥ T008. T013 ∥ T014 ∥ T015 ∥ T016. T023 ∥ T025 (after T023 exists). T027 ∥ T028. T034 ∥ T035 ∥ T037. T038 ∥ T042. T044 ∥ T045.
- Across stories: US1, US4, US3 and US6 touch disjoint files and can run as four parallel workers. Only the root `package.json` (T004) and `docs/release/ledger.json` (Phase 10) are shared, and both are sequenced.

## Implementation Strategy

1. Setup + Foundational + US2 gives a checked ledger in the gate. This is the MVP: every later prompt has somewhere to write evidence.
2. US4 next, because a deterministic gate is a precondition for trusting any verdict.
3. US1 baseline and US3 harness in parallel.
4. US5 CI and US6 governance.
5. US7 matrix rendering.
6. Phase 10: evidence, issues and the final gate. Nothing is marked `Verified` without complete evidence and no open blockers. Tiers that cannot run here stay blocked, by design.
