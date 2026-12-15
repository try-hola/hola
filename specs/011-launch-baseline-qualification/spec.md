# Feature Specification: Launch Baseline, Evidence Ledger and Release Qualification Harness

**Feature Branch**: `011-launch-baseline-qualification`

**Created**: 2026-12-14

**Status**: Draft

**Input**: Spec prompt "Hola — Before We Announce 01 — Launch baseline, evidence ledger and release qualification harness" (Notion, https://app.notion.com/p/434acfdc54e881bb8d01f08e9b00d734), grounded in the plan of record "Hola — Before We Announce: Vision & Release Readiness" (https://app.notion.com/p/434acfdc54e8816a8922ea9da6d28a1c). Readiness tasks covered: **13** (release gated on real-host tests, flakes eliminated), **15** (candidate selection — *planning only*), **38** (governance baseline verification). Issue anchors: hola#244, hola#543, hola#532, hola#375. Neither this spec nor its implementation closes those issues; it supplies evidence against them.

## Scope statement *(read first)*

This is the **first** of ten "Before We Announce" prompts, and the only one with no dependencies. Every later prompt (02–10) writes its evidence into what this one builds. It produces:

1. A **baseline**: what each release ref actually contains, measured rather than assumed.
2. An **evidence ledger**: all 45 readiness tasks and gates G01–G12, each with owner, status and evidence, in a machine-checked form and a human-readable form.
3. A **qualification harness**: the existing disposable-VM harness, extended so it covers the release-critical flows and produces a verdict that a skipped critical case cannot pass.
4. **CI stages** that run each tier where it can run and report honestly where it cannot.
5. **Deterministic tests** in place of the two known flake families, with regression tests that keep the original assertions.

It adds **no operator-visible product behaviour**. It does not tag, publish, promote a release, change repository settings or visibility, or create or close GitHub issues. Selecting the release candidate is recorded as a *proposal* for the owner (task 15 planning); promotion is prompt 10's.

## Background

The plan of record (reviewed 2026-12-12) describes the platform baseline as "main ebe5cfb (0.10.0 baseline)". Measured 2026-12-14, that description is inaccurate in a way that matters to everything downstream:

- `main` (`ebe5cfb`) carries package version **0.11.0-rc.18** in every published package, and sits **2 commits** after tag `cli-v0.11.0-rc.18` (`9339ef6`, 2026-11-29).
- The only **stable** release is `cli-v0.10.0` (`d2f28d7`, 2026-08-15), **106 commits** behind `main`. Its tree contains specs **001–002 only**. Specs 003–010 (release channels, contract cardinality, beta-channel UX, install identity, restore-on-install, restore provider, trusted test TLS, Tailscale ingress) and the F02–F16 hardening exist **only on the 0.11 RC line**.
- Every GitHub release since 0.10.0 is a prerelease (`cli-v0.11.0-rc.1` … `rc.18`, all `target=main`). Remote branches include `release/0.11.0-rc.13`, three `fix/*` branches and a `wip/pre-nvme-migration-2026-08-15` branch.

So a claim that a feature is "on main" says nothing about whether it is in a **stable** artifact, and the prompt's warning ("do not equate 0.11 RC work with 0.10 main") actually has to run the other way round: what is on main is not in 0.10. The baseline must make this distinction explicit, per feature.

What exists to build on, not replace:

- **CI**: `ci-bun.yml` runs `bun install --frozen-lockfile`, then lint, typecheck, test and build, as one `build` job on PRs and pushes to `main`. `build` is the required status check on `main`. `harness-selftest.yml` runs `bin/**/*.selftest.sh` on PRs touching `bin/**` (deliberately not required). `audit.yml` runs `bun audit` on manifest PRs and weekly. `cli-release.yml` runs on `cli-v*` tags.
- **Integration tests**: `*.it.ts`, gated on a reachable Docker daemon (`describe.skipIf(!dockerOk)`), run by `bun run test:integration`. No CI job runs them.
- **VM harness**: `bin/vm-e2e-suite` (bootstrap, stack verify, catalog, install, reach, stop/restart, uninstall, all under `HOLA_AUTH_MODE=none`), `bin/vm-catalog-test` (every catalog app on an Authentik VM through `bin/lib/app-test.sh`), `bin/vm-web-check` (headless Chromium), spec 009's harness-owned test CA (`bin/vm-test-ca`), and the `vm-e2e` skill. There is **no** in-place update case, no browser **login** case in the suite, and no machine-readable verdict.
- **Governance** (read 2026-12-14 via API): `main` has branch protection requiring the `build` check, with 0 required approvals, `enforce_admins` off, force-push and deletion blocked. hola#375 tracks the remaining settings.

## Clarifications

### Session 2026-12-14

Run unattended. Each answer is the recommended option, accepted by the pipeline.

- Q: Which authentication mode does the release qualification run use? → A: The **installed default, `HOLA_AUTH_MODE=authentik`**. The existing `mode=none` suite stays as a fast, non-qualifying smoke run. Constitution VI makes Authentik the install-time default and calls `none` internal dev/test only, so qualifying under `none` would qualify a configuration no operator gets. The browser-login case logs in through Authentik.
- Q: Which qualification cases are critical (a FAIL or SKIP blocks the verdict)? → A: **Critical**: bootstrap, stack health, browser login, catalog browse, install, reach-at-subdomain, stop, start, restart, in-place update from the latest stable, post-update reach and data check, stack restart, and uninstall. **Non-critical**: the extra update from the latest prerelease, trusted-TLS discovery checks for apps outside the expectation table, and teardown, which is reported separately per FR-021. Every case a real operator's first day touches is critical, and teardown is harness hygiene, not product behaviour.
- Q: What does "preserved" mean for the in-place update case? *(amended during planning: `.env` compared as a map, installer-managed keys excepted; see FR-017a)* → A: **App data**: a sentinel written through the app before the update, plus a checksum of a sentinel file in the app's data root, are unchanged afterwards. **Host configuration**: `.env`, compared as a key→value map (not bytes, because `install.sh` rewrites by move), keeps every pre-existing key and value. The exceptions are keys `install.sh` manages on every run (`COMPOSE_FILE`, `COMPOSE_PROFILES`, `HOLA_AUTHENTIK_PUBLIC_URL`, plus blank-only `ensure_secret` fills), which may change only to their installer-computed value. New keys are allowed only if listed in the update's release notes. **ACME store**: `acme.json` has an unchanged checksum and mode `0600`. **Deployment record**: same deployment id and status `running`. Checksums make the case binary rather than a judgement, and the `.env` rule matches `hola update`'s documented config-preserving contract (#149).
- Q: Should the new real-Docker integration CI stage be a required status check? → A: **No, not now.** It runs on every PR to `main` and every push to `main`. Making it required is a branch-protection change this feature may not make (FR-028, FR-034), so the ledger records a recommendation on task 13 for the owner to make it required once it has been green on `main` for 10 consecutive runs. Changing required checks is a settings write, and adding a check before it is proven stable converts a flake into a merge blocker.
- Q: Where is qualification evidence kept? → A: The **sanitized machine-readable report of any run the ledger cites is committed** next to the ledger, named by date, build and verdict. Full logs stay as CI artifacts, or under gitignored `logs/` locally, and are referenced by link. Committing the small report makes evidence survive CI artifact expiry and reviewable in a diff. Committing logs would bloat the repo and widen the secret-scrubbing surface.

## User Scenarios & Testing *(mandatory)*

The actors are the **release owner** (decides scope, approves deferrals, authorizes publication), **contributors and agents** working prompts 02–10 (write evidence into the ledger), and the **test runner** (a developer, an agent, or CI driving the harness).

### User Story 1 — The release owner can see what each release ref actually contains (Priority: P1)

The release owner opens the baseline and sees, for `main`, the latest stable tag and the latest prerelease tag: the exact commit, the package version, the date, and which specs and named hardening fixes are present in each. Each claim cites how it was determined. The baseline also records the proposed candidate scope, supported CPU architectures, the dependency inventory, known gaps, and the current state of every anchor issue.

**Why this priority**: Every later decision (what to qualify, what to promote, what the website may claim) depends on knowing what is in which artifact. The plan of record already gets this wrong once.

**Independent Test**: Regenerate the baseline at a known commit and compare it to `git` directly. Every ref, version, and spec presence claim must match, and no feature is attributed to the stable ref unless its spec directory or fix commit is reachable from that tag.

**Acceptance Scenarios**:

1. **Given** the repository at a given commit, **When** the baseline is regenerated, **Then** it lists `main`, every `cli-v*` stable tag's latest, and the latest prerelease, each with full commit SHA, package version, commit date and ahead/behind counts relative to `main`.
2. **Given** specs 001–010 and the F-numbered hardening fixes named in CLAUDE.md, **When** the baseline is generated, **Then** each is marked present or absent per ref, determined by ancestry or tree contents, not by prose.
3. **Given** the plan of record's baseline statement, **When** it disagrees with the measured refs, **Then** the baseline records the discrepancy explicitly rather than silently adopting either.
4. **Given** the catalog repository, **When** the baseline is generated, **Then** it records the catalog commit, the number of entries and the number of stable-channel entries, measured from `catalog.json`.

---

### User Story 2 — Every readiness task and gate has one place where its status and evidence live (Priority: P1)

A contributor finishing work under prompt 04 opens the ledger, finds task 08, sets its status, attaches evidence (commit, command, environment, result, links) and maps it to gate G08. The ledger refuses an entry marked **Verified** with no evidence, and an entry marked **Deferred** without a reason and owner approval. The owner reads the same ledger as a document, grouped by priority and gate.

**Why this priority**: The plan of record says "keep a task-to-evidence matrix" and "a mock is not proof". Without a checked ledger, status drifts into prose and "green mocked suite" becomes "verified".

**Independent Test**: Run the ledger check against the committed ledger (passes), then against deliberately broken copies: a missing task ID, a Verified entry with no evidence, an unknown status, a gate referencing a non-existent task. Each must fail with a message naming the entry.

**Acceptance Scenarios**:

1. **Given** the committed ledger, **When** the check runs, **Then** it confirms exactly 45 tasks (01–45) and 12 gates (G01–G12), each with priority, group, owner (initially `TBD`), status, the owning prompt, anchor issues, and an evidence list.
2. **Given** an entry with status `Verified`, **When** it has no evidence item naming commit or tag, command, environment and result, **Then** the check fails.
3. **Given** an entry with status `Deferred`, **When** it lacks a reason or an owner-approval record, **Then** the check fails.
4. **Given** the machine-readable ledger, **When** the human-readable view is regenerated, **Then** the two agree exactly, and a stale human-readable view fails the check.
5. **Given** this spec's own work, **When** it completes, **Then** tasks 13, 15 and 38 carry the evidence this spec produced, and every **blocked** item names its blocker, which does not count as verification.

---

### User Story 3 — A release candidate is qualified on a clean disposable host, and a skip cannot pass (Priority: P1)

The test runner points the qualification run at a pinned build. On a fresh disposable host it bootstraps Hola with the installed-default Authentik SSO, logs in through the browser, browses the catalog, installs an app, reaches it at its subdomain, exercises stop/start/restart, performs an **in-place update** from the previous stable release that preserves app data, configuration and the ACME store, restarts the host's stack, uninstalls, and tears down. It emits one machine-readable report with PASS, FAIL or SKIP for each case and an overall verdict. Any critical case that fails **or is skipped** makes the verdict **NOT QUALIFIED**.

**Why this priority**: Gate G02 and task 13. hola#244 asked for exactly this; today the suite has no update case, no login case and no verdict a script can read.

**Independent Test**: Rehearse the run with the harness's existing dry-run mode and its offline selftests. The report must list every case, and a stubbed failure or skip of any critical case must produce NOT QUALIFIED with a non-zero exit. On real infrastructure, one run on a clean host produces a QUALIFIED report naming the exact build.

**Acceptance Scenarios**:

1. **Given** a clean disposable host and a pinned build, **When** the qualification run completes, **Then** the report records the build's commit or tag, the host image, the harness commit, the start and end time, and PASS, FAIL or SKIP with a reason for each case.
2. **Given** an install on the previous stable release with an app holding data, **When** the host is updated in place to the candidate, **Then** the app's data, the host configuration and the ACME store are preserved by the checks in FR-017a, and the app is reachable afterwards.
3. **Given** trusted test TLS (spec 009) is available, **When** the run executes, **Then** HTTPS checks verify certificates rather than skipping verification. **Given** it is not available, **Then** the trusted-TLS-dependent cases are reported SKIP, which blocks qualification.
4. **Given** any critical case fails or is skipped, **When** the report is produced, **Then** the verdict is NOT QUALIFIED and the exit code is non-zero.
5. **Given** the run ends (pass, fail or abort), **Then** the disposable host is destroyed, or snapshotted and kept when keep-on-fail was requested, and no test credential survives in committed files or in logs.

---

### User Story 4 — Flaky tests become deterministic without weakening what they assert (Priority: P1)

A contributor runs the full suite repeatedly under load and gets the same result every time. The two known flake families, hola#532 (a server test that races its own 40 ms expiry) and hola#543 (web wizard tests whose shared `clickNext()` helper races a call-count assertion under load), are fixed by controlling time and waiting on the real condition, not by loosening assertions or raising timeouts blindly. Each fix ships with a regression test that reproduces the original race deterministically.

**Why this priority**: Task 13 says "eliminate flakes". A qualification verdict means nothing if the default gate is non-deterministic, and a flake trains people to re-run instead of read.

**Independent Test**: Run the affected suites under the conditions that reproduced the flakes (the full combined suite, repeated runs) and confirm zero failures across repetitions. Confirm by inspection that every original assertion still exists with the same expected value.

**Acceptance Scenarios**:

1. **Given** the contract-broker "finalize closes it" test, **When** the prepare step takes longer than the configured expiry, **Then** the test still asserts post-hooks ran exactly once, because the expiry no longer races a step the test awaits.
2. **Given** the two `InstallWizard.channels.test.tsx` tests named in hola#543 ("Install a separate copy re-finalizes…" and "#493 regression…") and the shared `clickNext()` call-count helper they and the grants/restore/profiles wizard tests use, **When** they run inside the combined suite under load, **Then** they wait on the observable condition, and the original call-count and absence assertions are unchanged.
3. **Given** each fix, **When** its regression test reintroduces the original timing, **Then** the old form of the test would fail deterministically, demonstrated in the test or its record.
4. **Given** the full default suite, **When** it runs 5 consecutive times, **Then** it passes 5 times, with counts recorded in the ledger.

---

### User Story 5 — CI runs each tier where it can, and says plainly where it cannot (Priority: P2)

A maintainer looks at CI and sees distinct stages: the frozen-lockfile static gate (lint, typecheck, test, build), real-Docker integration, harness selftests, and disposable-host qualification. Each stage either runs, or reports that it did not run and why. A stage that cannot run (no Proxmox credentials on a public runner) is never reported as a pass. No existing required check or protection is removed or weakened.

**Why this priority**: Task 13's gate has to be enforced somewhere, but the qualification tier needs owner-provided infrastructure, so the structure and the honest skip reporting come first.

**Independent Test**: Read the workflow definitions and run them locally where a local runner is available. Confirm the required `build` check is unchanged, integration runs against a real daemon on the standard runner, and the qualification stage refuses to report success when its infrastructure secrets are absent.

**Acceptance Scenarios**:

1. **Given** a PR to `main`, **When** CI runs, **Then** the existing `build` job runs unchanged, and the real-Docker integration stage runs and reports per-test pass, fail or skip as a non-required check.
2. **Given** a manual or scheduled qualification trigger without infrastructure credentials, **When** the stage runs, **Then** it fails or reports `blocked` with the missing prerequisite named. It never reports green.
3. **Given** harness selftests, **When** a PR touches `bin/**`, **Then** they run as today. Their path filter and non-required status are preserved.

---

### User Story 6 — Repository governance is checked, not assumed (Priority: P2)

The owner runs a read-only governance check across both repositories. It reports each expected control (branch protection, required checks, review requirement, secret scanning and push protection, dependency graph and alerts, private vulnerability reporting, CODEOWNERS, security policy, contributing guide, code of conduct) as **present**, **absent** or **unverifiable with current access**. Unverifiable controls become explicit manual checks in the ledger under task 38.

**Why this priority**: Task 38 and G12. hola#375 records settings as done by checkbox. The release gate needs them measured at release time, not remembered.

**Independent Test**: Run the check with the current credentials. Every control in the list appears with one of the three outcomes, and nothing is written to either repository's settings.

**Acceptance Scenarios**:

1. **Given** read access to a repository, **When** the check runs, **Then** each readable control is reported with the observed value, e.g. "required approving reviews: 0".
2. **Given** a control the credentials cannot read, **When** the check runs, **Then** it is reported `unverifiable` and recorded as a manual check. It never counts as present.
3. **Given** any run, **Then** the check makes no write calls.

---

### User Story 7 — Later prompts know which tasks, gates and evidence they own (Priority: P3)

A contributor starting prompt 05 reads the coordination matrix and sees the task IDs, gates and shared files that prompt owns, which other prompts touch the same contracts, and where its evidence goes. Matrix ownership is a field in the ledger, not a separate document.

**Why this priority**: The plan of record parallelizes prompts 2–5 and asks that ownership of shared contracts be agreed before edits. A wrong matrix causes merge conflicts, not data loss, so it ranks below the gates.

**Independent Test**: Every task ID 01–45 maps to exactly one owning prompt (01–10), and the mapping matches the plan of record's batch table.

**Acceptance Scenarios**:

1. **Given** the ledger, **When** the matrix view is generated, **Then** it lists prompts 01–10 with their task IDs, gate contributions and declared dependencies, matching the plan of record's table.
2. **Given** a task listed under two batches in the plan of record (task 15 under 1 and 10, task 38 under 1, 3 and 8), **Then** the ledger names one owner and records the others as contributors.

### Edge Cases

- **A tag points at a commit not on `main`** (e.g. a release branch). The baseline reports it with its own ancestry rather than assuming linear history.
- **Shallow clone.** Baseline generation detects insufficient history and refuses with an instruction to deepen, rather than reporting wrong ahead/behind counts.
- **Catalog unreachable** during baseline generation. The catalog section is marked `unverified (unreachable)` with the error. It is never left empty or reused stale without a date.
- **Ledger edited by hand** with a status outside the vocabulary or a duplicated ID. The check fails, naming the entry.
- **A qualification case cannot run** because a prerequisite is missing (no trusted CA, no Authentik profile, no previous stable artifact for the update case). The case is SKIP with the reason, and a SKIP of a critical case is NOT QUALIFIED.
- **Host destroy fails** at the end of a run. Reported separately, never masking the test verdict. The VM identifier is recorded for the reaper (`bin/vm-reap`).
- **Credentials in logs.** Report and log output are scrubbed of the per-run admin key, Proxmox token, and any `.env` secret before being kept as evidence.
- **Previous stable release cannot bootstrap** on today's base image (e.g. 0.10.0 vs a newer host OS). The update case reports the bootstrap failure of the *from* version distinctly from a failure of the update itself.
- **The governance API is rate-limited or forbidden.** The affected controls are `unverifiable`, not absent.

## Requirements *(mandatory)*

### Functional Requirements

**Baseline**

- **FR-001**: The baseline MUST record, for `main`, the latest stable tag and the latest prerelease tag of the platform: full commit SHA, package versions, commit date, and commits ahead/behind `main`, determined from repository history.
- **FR-002**: The baseline MUST record, per ref, the presence or absence of each spec 001–010 and each named hardening fix in CLAUDE.md (F02–F16 and the numbered issue fixes it names), each with the method that determined it.
- **FR-003**: The baseline MUST record the catalog repository commit, total entries and stable-channel entries, measured from the catalog index, and the anchor-issue states (open or closed, title) as read at generation time, with the read date.
- **FR-004**: The baseline MUST record supported CPU architectures for each released artifact (CLI binaries, platform images), as evidenced by the release workflows and published assets, distinguishing *built* from *tested*.
- **FR-005**: The baseline MUST record a dependency inventory: runtime and build toolchain pins (Bun version, Node where used, Docker and Compose minimums as documented), workspace packages and versions, and the current `bun audit` result.
- **FR-006**: The baseline MUST record known gaps: every discrepancy between the plan of record and measured fact, every readiness task with no current owner or evidence, and every harness capability the qualification requires but does not yet have.
- **FR-007**: The baseline MUST be regenerable by a single documented command and MUST refuse to run on insufficient history rather than emit wrong counts.
- **FR-008**: The baseline MUST propose a candidate scope for the public beta (task 15 planning): which ref line is the candidate and which features are in or out of supported scope. It is marked as a proposal awaiting owner decision and MUST NOT create tags or releases.

**Evidence ledger**

- **FR-009**: The ledger MUST exist in a machine-readable form, the source of truth, and a human-readable form generated from it.
- **FR-010**: The ledger MUST contain exactly the 45 readiness tasks (01–45) and 12 gates (G01–G12) of the plan of record. Each task carries title, group, priority (P0 or P1), owner (default `TBD`), status, owning prompt, contributing prompts, anchor issues, gates it contributes to, evidence list, blockers and notes.
- **FR-011**: Status MUST be one of `Not started`, `In progress`, `In review`, `Verified`, `Deferred`. `Verified` MUST require at least one evidence item. `Deferred` MUST require a reason and an owner-approval record (who, when).
- **FR-012**: An evidence item MUST record the commit or tag, the command, the environment, the result (pass, fail or skip with counts where applicable), the date, and links (issue, PR, run, artifact). Sanitized logs are referenced, not inlined.
- **FR-013**: A blocker MUST be recordable on any entry, and a blocked entry MUST NOT be `Verified`.
- **FR-014**: A ledger check MUST validate FR-010–FR-013 and the agreement of the human-readable view, and MUST run in the default CI gate.
- **FR-015**: Gates MUST list their contributing tasks, and the check MUST reject a gate whose referenced task does not exist.

**Qualification harness**

- **FR-016**: Qualification MUST reuse the existing disposable-VM harness (`bin/` scripts, `bin/lib/` shared helpers, the `vm-e2e` skill, spec 009's test CA). It MUST NOT introduce a second VM, browser or orchestration framework.
- **FR-017**: Qualification MUST run under the installed-default authentication mode (`HOLA_AUTH_MODE=authentik`) and MUST cover, against a clean disposable host and a pinned build: bootstrap over SSH, stack health, browser login to the dashboard, catalog browse, install, reach at `<app>.<base>`, stop, start, restart, an in-place update from the previous stable release preserving app data, configuration and the ACME store, a stack restart, uninstall, and teardown.
- **FR-017a**: The in-place update case MUST judge preservation by: an app-written sentinel and a sentinel file checksum in the app data root unchanged; every pre-existing `.env` key and value unchanged when compared as a key→value map, except installer-managed keys (`COMPOSE_FILE`, `COMPOSE_PROFILES`, `HOLA_AUTHENTIK_PUBLIC_URL`, blank-only secret fills) which may change only to their installer-computed value, with new keys allowed only if named in the release notes; `acme.json` checksum unchanged and mode `0600`; the same deployment id in status `running`.
- **FR-018**: Each case MUST be classified critical or non-critical, per the Clarifications session 2026-12-14: bootstrap, stack health, browser login, catalog browse, install, reach, stop, start, restart, in-place update from the latest stable, post-update reach and data check, stack restart and uninstall are critical; the prerelease-origin update, out-of-table trusted-TLS checks and teardown are non-critical. The run MUST emit a machine-readable report with PASS, FAIL or SKIP and a reason per case, the build identity, harness commit, host image and timings, and an overall verdict.
- **FR-019**: The overall verdict MUST be `QUALIFIED` only if every critical case PASSed. Any critical FAIL or SKIP MUST yield `NOT QUALIFIED` and a non-zero exit.
- **FR-020**: Qualification MUST use the harness's trusted test TLS where available (spec 009), deterministic DNS (`<ip>.sslip.io` or an equivalent that needs no external DNS changes), and nonproduction, per-run credentials, never production secrets.
- **FR-021**: Every run MUST tear down or, on explicit keep-on-fail, snapshot its host. A teardown failure MUST be reported separately with the host identifier.
- **FR-022**: Evidence kept from a run (report, logs) MUST be scrubbed of the per-run admin key, infrastructure tokens and `.env` secrets.
- **FR-022a**: The sanitized machine-readable report of every run the ledger cites MUST be committed beside the ledger, named by date, build and verdict. Full logs MUST stay out of the repository (CI artifacts or gitignored `logs/`) and be referenced by link.
- **FR-023**: The harness's dry-run mode and offline selftests MUST cover the new cases and the verdict logic, so they are verifiable with no infrastructure.

**CI**

- **FR-024**: The existing frozen-lockfile `build` job (lint, typecheck, test, build) and its required-check status MUST be preserved unchanged in name and strictness.
- **FR-025**: A CI stage MUST run the real-Docker integration tests on every PR to `main` and every push to `main`, on a runner with a Docker daemon, and report per-test results. It MUST NOT be made a required check by this feature; the ledger records the recommendation to require it after 10 consecutive green runs on `main`. Tests that skip because their prerequisite is absent MUST be visible as skips.
- **FR-026**: A CI stage for disposable-host qualification MUST exist, triggered manually and optionally on a schedule. Without its infrastructure secrets it MUST end `blocked` or failed, naming the missing prerequisite, never success.
- **FR-027**: The harness-selftest workflow's trigger and non-required status MUST be preserved. The ledger check MUST run in the default gate.
- **FR-028**: No change in this feature may disable, weaken or remove an existing workflow, required check, branch-protection setting, validator or test assertion.

**Flakes**

- **FR-029**: The hola#532 test MUST become deterministic by controlling when the expiry fires, not by lengthening the expiry. Its assertion that post-hooks ran exactly once MUST remain. The product's finalize path MUST disarm the expiry **before** running post-hooks: today it runs them first (`finalizeContractBackup`), so an expiry that fires during finalize double-runs them in production too, and a regression test MUST fire the expiry inside that window.
- **FR-030**: The hola#543 tests, and every wizard test file sharing the `clickNext()` call-count helper pattern, MUST become deterministic by waiting on the observable condition. Their call-count and absence assertions MUST remain with the same expected values.
- **FR-031**: Each flake fix MUST include a regression test or recorded demonstration that the original timing reproduces the failure under the old form.
- **FR-032**: The full default suite MUST pass on 5 consecutive runs, recorded as evidence on task 13.

**Governance**

- **FR-033**: A read-only governance check MUST report, for both repositories, each control listed in User Story 6 as `present`, `absent` or `unverifiable`, with the observed value. It MUST make no write calls.
- **FR-034**: `unverifiable` and `absent` controls MUST be recorded on task 38 as manual checks or gaps. This feature MUST NOT change any setting.

**Coordination and documentation**

- **FR-035**: The ledger MUST assign each task exactly one owning prompt (01–10) consistent with the plan of record's batch table, with other batches recorded as contributors.
- **FR-036**: Documentation MUST describe how to regenerate the baseline, update and check the ledger, run qualification locally and in CI, and exactly which parts need owner-provided infrastructure (Proxmox endpoint and token, a self-hosted or credentialed runner, a template image) and what each costs if absent.

### Key Entities

- **Release ref**: a named point in history (branch or tag) with its commit, version, date and its relation to `main`.
- **Feature presence**: one spec or named fix, per release ref, marked present or absent with the method of determination.
- **Readiness task**: one of the 45 plan-of-record items, with group, priority, owner, status, owning and contributing prompts, anchors, gates, evidence and blockers.
- **Gate**: one of G01–G12, with its contributing tasks, status and evidence.
- **Evidence item**: one observation, with commit or tag, command, environment, result, date and links.
- **Blocker**: what prevents verification, who can remove it, and since when.
- **Qualification run**: one execution against one pinned build on one clean host, holding cases, each with criticality, result and reason, and an overall verdict.
- **Governance control**: one repository setting or file, with its expected value, its observed value and the outcome (`present`, `absent` or `unverifiable`).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of the 45 tasks and 12 gates appear in the ledger, and the ledger check passes on the committed ledger and fails on each of at least 6 distinct deliberately broken variants.
- **SC-002**: Every ref, version and per-ref feature-presence claim in the baseline matches the repository history when spot-checked, with 0 mismatches across all 10 specs and both release lines.
- **SC-003**: The default test suite passes on 5 of 5 consecutive full runs after the flake fixes, and the hola#532 and hola#543 tests have 0 failures across those runs.
- **SC-004**: A stubbed critical FAIL and a stubbed critical SKIP each produce `NOT QUALIFIED` with a non-zero exit in the harness selftests: 2 of 2.
- **SC-005**: One qualification run on a clean disposable host completes all critical cases with a `QUALIFIED` verdict naming the exact build, **or** the run is recorded as `blocked` with the missing infrastructure named. "Not run" is never recorded as verified.
- **SC-006**: Every governance control in User Story 6 has a recorded outcome for both repositories, with 0 write calls made.
- **SC-007**: A contributor unfamiliar with the harness can regenerate the baseline and run the ledger check from the documentation alone, in under 10 minutes, without asking for help.

## Assumptions

- **Single-host, single-operator public beta.** No multi-host, HA or multi-tenant qualification.
- **Candidate line.** The proposed candidate is the 0.11 line as it stands on `main`, because 0.10.0 lacks specs 003–010 and the F02–F16 hardening the plan of record treats as P0. This is a proposal for the owner (FR-008), not a decision.
- **The update case starts from the latest stable release** (`cli-v0.10.0`) to the candidate, because that is the path a real 0.10 operator takes. A second update case from the latest prerelease is non-critical.
- **Ledger format**: JSON is the machine-readable form, committed in this repository, with Markdown generated from it. The Notion plan page is a mirror updated by hand, not a source of truth. The catalog repository's evidence is recorded in this ledger, not in a second one.
- **Owners stay `TBD`** until the release owner assigns them. This spec assigns owning *prompts*, not people.
- **Integration CI uses the standard hosted runner's Docker daemon.** The Authentik-booting integration tests are slow and may run in a separate, non-required job.

### Constraints of this authoring environment *(recorded 2026-12-14)*

- **No Docker daemon** is reachable from the environment this spec is being implemented in, so `bun run test:integration` cannot run here. Integration results are recorded as blocked in the ledger until a run elsewhere supplies them.
- **No Proxmox access**, so no disposable-host qualification run can happen here. SC-005 resolves to `blocked` from this environment, which is a blocker on G02 and task 13, not a pass.
- **GitHub access** was initially read-only for this session and was granted during specification (2026-12-14): the session now holds push and admin on both repositories. The governance check stays **read-only** regardless (FR-033). Admin access lets it read settings that need admin, such as security-and-analysis and vulnerability reporting. Settings changes remain owner decisions recorded as manual checks.
- The environment's default Bun is 1.4.4 while `.bun-version` pins 1.3.14. Runs here use 1.3.14 to match CI and record the version used.
- **The default suite is not fully hermetic**: `packages/server/src/__tests__/bundles/catalog-oci.test.ts:52` fetches `https://httpbin.org/json`, and several tests in that file turn any error into a pass (`catch { expect(true).toBe(true) }`). This is recorded as a known gap (FR-006), tracked as an issue, and not fixed in this spec.

## Dependencies

- **Spec 009** (trusted test TLS): reused for verified HTTPS in qualification.
- **Spec 003 / ADR 0005** (release channels): defines stable vs prerelease vocabulary used by the baseline.
- **Existing harness**: `bin/vm-e2e-suite`, `bin/vm-catalog-test`, `bin/lib/app-test.sh`, `bin/vm-web-check`, `bin/vm-test-ca`, `bin/vm-reap`, `.claude/skills/vm-e2e/`, `docs/MCP_VM_TESTING.md`.
- **Downstream**: prompts 02–10 consume the ledger and the qualification harness. Prompt 10 owns final promotion.
