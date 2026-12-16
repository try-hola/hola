# Feature Specification: External preview, release candidate freeze and go/no-go

**Feature Branch**: `022-release-go-no-go`

**Created**: 2026-12-15

**Status**: Draft

**Input**: Hola "Before We Announce" prompt 10 (readiness task 15 execution, task 45, every launch gate G01–G12). Freeze a designated candidate and its exact platform and catalog artifacts; re-run all qualification against those artifacts (anonymous install, stable/RC behaviour, real Docker/browser/SSH, host restart, negative isolation/consent/auth, signed supply chain, upgrade, complete replacement-host recovery, catalog evidence and documentation); record gate evidence for G01–G12 and, for each of the 45 readiness tasks, verified/deferred/blocker with the exact issue, PR or test; allow no waiver of a critical/high security or data-loss issue for schedule; prepare an owner-approved external preview of about 5–10 users without contacting anyone or distributing credentials; prepare stable-channel public-beta release notes, signed-artifact verification and install instructions, the supported matrix, known limitations, a rollback/recovery runbook and the cross-repository release order; stage the website, announcement and community; present an explicit go/no-go with exact refs, residual risks, evidence, preview outcomes and an owner approval request. Never tag, promote, publish or announce without that approval. An unavailable test, reviewer, preview user or credential is NOT RUN and no-go for the affected mandatory gate, never simulated success.

## Context

Hola is heading to a single-host, single-operator public beta. Prompts 01–08 (specs 011–018) and 09a (spec 019) are merged on `main` (`3fddb4e`, 2026-12-15): the evidence ledger (`docs/release/ledger.json` and the rendered `LEDGER.md`), the baseline, governance and documentation checks, the release-qualification harness `bin/vm-qualify` and its manual `qualify.yml` workflow, release signing (spec 013), and the launch claims registry and community entry point (spec 019). Since spec 019 the catalog grew to 32 apps (try-hola/apps#259), installed apps gained Compose profile changes (hola#709, hola#715) and Open WebUI shipped 0.1.2 (apps#266). The catalog `main` is `0894999`.

What is **not** true today, and what this spec must therefore report honestly rather than paper over:

- **No candidate exists.** The latest stable tag is `cli-v0.10.0` (2026-08-16); the latest pre-release is `cli-v0.11.0-rc.18` (2026-11-30). Specs 011–021 are not in any tag. No published release is signed (hola#652), and the installer refuses every published release until the first signed one (hola#695), so an anonymous install from public instructions cannot currently succeed.
- **No qualification has run on a real host.** `docs/release/qualification/` holds no report. This environment has no Proxmox, no disposable VM, no tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the network proxy.
- **The catalog is unqualified on hosts.** All 32 catalog qualification records are level `community` (one `experimental`); their host scenarios are `not-run` apart from one `pass` and one `blocked`; no disposable-host run is recorded. The catalog index carries version tags, not digests.
- **Prompt 09 (the public website) is deferred by the owner** pending a redesign of get2know.io, under which the site will live. The prompt's dependency "2–9 complete" is therefore not met for 09, and gate G11 (website, release, README, catalog and announcement agree) cannot pass.
- **No authorization exists** to contact preview users, distribute credentials, tag, promote, publish, announce or change repository settings. Launch and announcement drafts belong in private Notion pages only, never in a public repository.
- **Owner-only actions remain open** from earlier specs: enabling GitHub Discussions categories (hola#699), private vulnerability reporting, review of the private Notion launch drafts, approval of `docs/release/POLICY.md` and ADRs 0005 and 0008, hola#667, making `integration` a required check (hola#635), choosing the candidate version, and publishing signed `SHA256SUMS` (hola#652, hola#695).

The expected and correct outcome of this spec today is therefore a well-evidenced **NO-GO** with an exact list of what each gate still needs and who can provide it, plus all the release-decision machinery and documents ready so that, once the owner supplies infrastructure, a candidate and approvals, re-running the decision is mechanical.

### Readiness tasks and gates covered

| Item | Outcome this spec delivers | What it cannot prove here (becomes a blocker) |
|---|---|---|
| Task 15 (execution) | A schema-checked candidate freeze record naming the exact platform commit/tag-to-be, CLI and image digests (or "not built"), catalog commit and per-bundle digests (or the reason each is unresolved); a check that every named ref exists; draft stable public-beta release notes, verification/install instructions, supported matrix, known limitations, rollback/recovery runbook and cross-repo release order | Choosing the version, building, signing and tagging the candidate, and qualifying it on real hosts (owner infrastructure and approval) |
| Task 45 | An owner-approved preview program kit: recruitment process for owner approval, consent and data handling, observation script, feedback template, sanitized-diagnostics instructions using the existing redacted support bundle, and a preview outcome record format | Recruiting, contacting, observing and debriefing real users (requires owner authorization and a qualified candidate) |
| G01–G12 | Each gate carries a status, evidence links and every open blocker with who can remove it, computed into one go/no-go decision | Real-host, preview, reviewer and owner evidence that does not exist |
| Tasks 01–44 | Each task carries Verified / Deferred / blocker status with exact issue, PR or test references, reconciled against current `main` | Anything requiring real infrastructure or owner decisions |

## Clarifications

### Session 2026-12-15

Unattended run; each answer is the recommended option, auto-accepted.

- Q: How does the ledger know which items are critical or high-severity security or data-loss risks, so that deferring one can be refused? → A: An optional `risk` object on a ledger task or gate (`class`: `security` or `data-loss`; `severity`: `critical`, `high`, `medium` or `low`; `issues`: the tracking issues). It is set on every P0 task in the security-trust and reliability-release groups (tasks 01–14) with the severity of its worst open anchor, and on any item an open finding marks critical or high. The ledger check refuses `Deferred` on any item whose risk is `security` or `data-loss` at `critical` or `high`.
- Q: Which gates are mandatory for a GO, and can a gate be deferred? → A: All twelve gates G01–G12 are mandatory. A gate passes only when it is `Verified`; a `Deferred` gate, like any other non-`Verified` gate, counts as not passed and makes the decision NO-GO. Only P1 tasks without a critical/high security or data-loss risk may be deferred, with an owner-approved reason.
- Q: How is a piece of evidence tied to the frozen candidate, and how is a test that could not run recorded? → A: Evidence items gain an optional `candidate` field holding the freeze record's fingerprint. Gates G02, G04, G05, G06, G07, G08 and G10 need evidence carrying the current fingerprint to count. A test that could not run is recorded with the existing result `blocked` and a summary beginning `NOT RUN:` that names the missing prerequisite, plus an open blocker naming who can remove it; it never verifies anything.
- Q: Does checking that every candidate ref exists need the network in CI? → A: No. The existence check is a separate maintainer command that performs read-only remote lookups and writes its dated per-ref results into the freeze record; CI and the unit tests validate the schema, the fingerprint and those recorded results hermetically. A ref recorded as unverified or missing, or never checked, makes the decision NO-GO.
- Q: What statuses should tasks 15 and 45 and the twelve gates take when this work is done but no real-host, preview or owner evidence exists? → A: Tasks 15 and 45 `In progress` (freeze record, release documents and preview kit exist; qualification, the preview and approval do not); every gate `In progress` with its evidence links and at least one open blocker naming who can remove it; none `Verified`; the committed decision is NO-GO.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The owner can see one explicit go/no-go decision, computed from evidence (Priority: P1)

The owner asks "can we publish the public beta?" and gets a single report: GO or NO-GO, the exact candidate refs it applies to, each of the twelve gates with its status, evidence and open blockers, the status of all 45 tasks, the residual risks, the preview outcomes, the list of owner actions still pending, and an explicit approval request. The decision is computed from the ledger, the candidate freeze record and the qualification and preview records, not written by hand, so nobody can talk it into GO.

**Why this priority**: This is the deliverable the plan of record ends with. Without it every other artifact is just a document.

**Independent Test**: Generate the report from the committed records and confirm it says NO-GO and lists every gate lacking real evidence; then, with fixture records in which every mandatory gate has passing evidence and the owner approval is recorded, confirm it says GO; and confirm generating twice from the same inputs yields byte-identical output.

**Acceptance Scenarios**:

1. **Given** the committed ledger, freeze record and qualification records, **When** the report is generated, **Then** it says NO-GO and names, for every gate not passed, the blockers and who can remove them.
2. **Given** a gate whose only evidence is `blocked`, `skip`, `fail` or a dry-run, **When** the report is generated, **Then** that gate counts as not passed.
3. **Given** a critical or high-severity security or data-loss item marked Deferred, **When** the records are checked, **Then** the check fails: such an item cannot be deferred.
4. **Given** fixture records where every mandatory gate has passing evidence, the candidate refs all exist and the owner approval is recorded, **When** the report is generated, **Then** it says GO.
5. **Given** the same inputs, **When** the report is generated twice, **Then** both outputs are identical.

---

### User Story 2 - A maintainer can freeze a candidate and prove every named artifact exists (Priority: P1)

A maintainer records the designated candidate: the platform commit and the tag it will carry, the CLI build and the server and web image digests (or the explicit statement that they are not built yet), the catalog commit and each official bundle's digest (or why it is unresolved). A check confirms every ref named exists and the record is well formed. Qualification, preview and the go/no-go all point at this one record, so nothing is qualified against a moving target; if the candidate changes, the record changes and everything that depended on it is marked stale.

**Why this priority**: Qualification evidence is only meaningful against an exact build. The plan of record forbids promotion on draft docs or a mocked suite.

**Independent Test**: Validate the committed freeze record; perturb it (a commit that does not exist, a malformed digest, a missing reason for an unresolved bundle) and confirm each perturbation fails with a specific message.

**Acceptance Scenarios**:

1. **Given** a freeze record naming a platform commit that is not in the repository, **When** it is checked, **Then** the check fails naming that ref.
2. **Given** a bundle whose digest cannot be resolved (registry unreachable), **When** the record is written, **Then** the bundle carries `unresolved` with the reason, and the go/no-go counts the catalog as not frozen.
3. **Given** evidence recorded against a different candidate than the frozen one, **When** the report is generated, **Then** that evidence does not count for the current candidate.

---

### User Story 3 - Every gate and task records real evidence or an honest NOT RUN (Priority: P1)

A maintainer re-runs the qualification suite against the frozen candidate. Where infrastructure exists, results are recorded with exact commit/tag, command, environment, pass/fail/skip counts and date. Where it does not (no VM, no tailnet, no registry access, no reviewer, no preview user, no credential), the run is recorded as NOT RUN with the exact reason and the gate stays blocked. Each of the 45 tasks is reconciled against current `main` with its exact issue, PR or test.

**Why this priority**: The decision is only as good as the evidence beneath it, and the repository's own rule is that unresolved access or verification is a blocker, never a pass.

**Independent Test**: After the reconciliation, the ledger validates, every gate has either passing evidence or at least one open blocker, every task with an anchor issue cites it, and no item is `Verified` without passing evidence.

**Acceptance Scenarios**:

1. **Given** no disposable-VM access, **When** the qualification step runs, **Then** the result recorded is `blocked` with the missing infrastructure named, and G02, G04, G06 and G08 stay not passed.
2. **Given** a task whose remaining work is out of the beta's supported scope, **When** it is deferred, **Then** the deferral names a reason, an approver and a date, and the task is not critical/high security or data-loss.
3. **Given** a follow-up that needs a new issue, **When** it is filed, **Then** a duplicate search was performed first and an existing issue is reused if found.

---

### User Story 4 - The owner can run an external preview without improvising process (Priority: P2)

The owner has a ready preview kit: how participants are recruited and approved (owner-approved, about 5–10 people across hardware and experience levels), what they consent to, how their data is handled and deleted, an observation script for unaided installation using only public instructions, a feedback template, how to produce a sanitized diagnostic bundle with the existing redacted export, and how outcomes are recorded and fed into the go/no-go. Nothing in the kit contacts anyone or carries a credential.

**Why this priority**: G10 cannot pass without a preview, but the preview cannot begin without owner authorization and a qualified candidate; the kit removes all other delay.

**Independent Test**: Read the kit and confirm each required part exists; run the documentation check over it; confirm the preview outcome record format validates and that zero outcomes keeps G10 not passed.

**Acceptance Scenarios**:

1. **Given** no preview has been run, **When** the report is generated, **Then** the preview outcome section says "none yet" and G10 is not passed.
2. **Given** a preview outcome that reports a critical failure without a recorded retest, **When** the report is generated, **Then** it is NO-GO and names that failure.
3. **Given** the kit, **When** the documentation check runs, **Then** it has zero issues and contains no participant names, contact details or credentials.

---

### User Story 5 - A public-beta user can install, verify, roll back and recover from release documents that match the candidate (Priority: P2)

At publication, a user finds release notes for the stable public beta, instructions to verify the signed artifacts before installing, the supported host matrix, known limitations (including experimental Tailscale and catalog qualification levels), and a rollback and recovery runbook. A maintainer finds the cross-repository release order (platform, images, catalog bundles, installer, docs, site, announcement). Each document references the candidate only through the freeze record's values, so they cannot drift from what was qualified.

**Why this priority**: Required for task 15 and gates G09 and G11, but useful only once a candidate exists.

**Independent Test**: The documentation check passes over the new documents; every version, tag or digest they print is checked against the freeze record; a stale value fails the check.

**Acceptance Scenarios**:

1. **Given** the draft release notes, **When** the candidate version in the freeze record differs from the one in the notes, **Then** the check fails.
2. **Given** the rollback runbook, **When** a reader follows it, **Then** every command it names is a registered `hola` command or a documented shell step, and every link resolves.
3. **Given** the release order, **When** it is read, **Then** each step names the repository, the artifact, the precondition and the owner approval it needs, and no step is performed by this work.

---

### User Story 6 - Launch staging stays private and owner-gated (Priority: P3)

The announcement, preview invitation copy and community launch posts are staged as private Notion pages for the owner's review, never committed to a public repository. The website is recorded as deferred to the get2know.io redesign, and G11 is a recorded blocker.

**Why this priority**: Staging matters only after a GO; but it must exist so publication is not improvised.

**Independent Test**: The repository contains no announcement copy; the go/no-go report lists the private staging pages as owner-review items and G11 as blocked by the website deferral.

**Acceptance Scenarios**:

1. **Given** the repository, **When** it is searched for announcement drafts, **Then** none is found outside the claims registry already committed by spec 019.
2. **Given** the website deferral, **When** the report is generated, **Then** G11 is not passed and the blocker names the get2know.io redesign and prompt 09.

---

### Edge Cases

- The owner has not chosen a candidate version: the freeze record names the platform commit and `tagToBe: null` with the reason; the report is NO-GO with "choose the candidate version" as an owner action.
- A ref exists locally but not on the remote (or vice versa): the existence check uses the remote as authority and reports the mismatch.
- The registry is rate-limited or blocked: every unresolved bundle digest is listed with the reason; the catalog is not frozen; nothing is guessed.
- The candidate changes after qualification evidence was recorded: evidence tied to the old candidate is shown as stale and does not count.
- A deferred task is P0 or tagged critical/high security or data-loss: the check refuses the deferral.
- A gate has passing evidence but also an open blocker: it is not passed.
- A preview participant withdraws consent: their feedback and diagnostics are deleted and the outcome record keeps only an anonymous count.
- A dry-run qualification report is presented as evidence: it never counts (its host template is `dry-run`).
- The owner approves a GO but a later record change reopens a blocker: the approval is tied to the report's input fingerprint and is void when the inputs change.

## Requirements *(mandatory)*

### Candidate freeze (task 15)

- **FR-001**: The project MUST keep one machine-readable candidate freeze record naming: the candidate version and tag-to-be (or null with a reason), the platform commit, the CLI binaries' and the compose bundle's checksums and the server and web image digests (each or "not built" with a reason), the catalog repository commit, and for each official catalog bundle its version and digest (or "unresolved" with a reason).
- **FR-002**: The freeze record MUST be validated against a published schema. A separate maintainer command MUST confirm, by read-only lookups, that every named commit and tag exists on the authoritative remote and every digest resolves, and record the dated per-ref result in the freeze record. A ref that cannot be checked (no access) MUST be recorded as unverified, never as present. CI and tests validate the schema, the fingerprint and the recorded results without network access.
- **FR-003**: The freeze record MUST carry a fingerprint of its content; qualification and preview evidence MUST name the fingerprint they were produced against, and evidence for any other fingerprint MUST NOT count toward the current decision.

### Gate and task evidence (all gates, all tasks)

- **FR-004**: Each of the twelve gates and each of the 45 tasks MUST carry a status from the existing ledger vocabulary, evidence items (exact ref, command, environment, result, date, links) and open blockers with who can remove them, extending the existing ledger rather than creating a second record.
- **FR-005**: All twelve gates are mandatory. A gate MUST count as passed only when it is `Verified` under the existing ledger rules (passing, complete evidence and no open blocker); for G02, G04, G05, G06, G07, G08 and G10 that passing evidence MUST also carry the current candidate fingerprint. A `Deferred` gate counts as not passed.
- **FR-006**: An item classified as a critical or high-severity security or data-loss risk in supported scope (its ledger `risk` has `class` `security` or `data-loss` and `severity` `critical` or `high`) MUST NOT be `Deferred`; the ledger check MUST fail if one is. Every P0 task in the security-trust and reliability-release groups (01–14) MUST carry a `risk` classification.
- **FR-007**: Every task MUST be reconciled against current `main`: its anchor issues' states are re-read, merged PRs and tests are cited, and its status reflects that; no task becomes `Verified` without passing evidence.
- **FR-008**: The reconciliation MUST re-run, or record as NOT RUN with the exact reason, each qualification area the prompt lists: anonymous install, stable and pre-release channel behaviour, real Docker, browser and SSH, host restart, negative isolation, consent and authentication, signed supply chain, upgrade, replacement-host recovery, catalog evidence and documentation.
- **FR-008a**: A test, review or preview that could not run MUST be recorded with result `blocked`, a summary beginning `NOT RUN:` naming the missing prerequisite, and an open blocker naming who can remove it.

### Go/no-go decision

- **FR-009**: A report generator MUST compute, from the ledger, the freeze record and the qualification and preview records, a decision of GO or NO-GO, and write it as both machine-readable and human-readable output.
- **FR-010**: The decision MUST be NO-GO when any mandatory gate is not passed, when the freeze record has an unverified, missing or never-checked ref, when any critical feedback from the preview lacks a recorded retest, or when the owner approval is absent or tied to a different input fingerprint.
- **FR-011**: The report MUST list exact candidate refs, each gate's status, evidence and blockers, each task's status, residual risks, preview outcomes (stating "none yet" when there are none), owner actions pending, and an explicit owner approval request.
- **FR-012**: The report MUST be deterministic: identical inputs MUST produce identical output, with no wall-clock time or environment-specific value in it beyond what the inputs carry.
- **FR-013**: The committed report MUST be checked for staleness the same way the rendered ledger is, so a change to its inputs without regenerating it fails the repository's test gate.
- **FR-014**: The decision tooling MUST never tag, push, publish, promote, announce or change repository settings; it reads local files and, for the existence check, performs read-only lookups.

### External preview (task 45)

- **FR-015**: The project MUST provide a preview kit covering: an owner-approved recruitment process for about 5–10 participants across hardware and experience levels; consent and data handling (what is collected, where it is kept, retention, deletion on request); an observation script for unaided installation from public instructions only; a feedback template; and instructions to produce a sanitized diagnostic bundle using the existing redacted support export.
- **FR-016**: The preview outcome record MUST store only anonymous participant identifiers, hardware/experience category, outcome per step, issues found with links, and retest status; it MUST NOT store names, contact details or credentials.
- **FR-017**: This work MUST NOT contact any person, send invitations or distribute credentials; the preview stays NOT RUN until the owner authorizes it.

### Public-beta release documents (task 15, G09, G11)

- **FR-018**: The project MUST provide draft stable-channel public-beta release notes, signed-artifact verification and install instructions, the supported matrix, known limitations, a rollback and recovery runbook, and the cross-repository release order, reusing and linking the existing artifact-trust, host-support, disaster-recovery and operator-handbook documents rather than duplicating them.
- **FR-019**: Every candidate-specific value printed in those documents (version, tag, digest) MUST be checked against the freeze record, and the documents MUST pass the existing documentation check (links, commands, experimental-Tailscale and MCP rules).
- **FR-020**: Draft release documents MUST be clearly marked as drafts pending owner approval and MUST NOT be presented as a published release.

### Staging, CI and follow-ups

- **FR-021**: Announcement, preview invitation and community launch copy MUST be staged only on private Notion pages; the repository MUST NOT gain announcement copy.
- **FR-022**: The website MUST be recorded as deferred to the owner's get2know.io redesign (prompt 09) and G11 MUST carry that as an open blocker.
- **FR-023**: Continuous integration MUST check the freeze record schema, the ledger rules and the report's staleness on every pull request, and MUST NOT make merging depend on gates that need owner infrastructure (real hosts, preview users, approvals).
- **FR-024**: Deferred follow-up work MUST become GitHub issues filed only after a duplicate search; existing issues MUST be reused; no issue is closed by this work and no inline TODO markers are added.
- **FR-025**: Private audit findings, personal data and private infrastructure details MUST stay out of the repository; committed documents MUST pass the existing launch sanitization check.

### Key Entities

- **Candidate freeze record**: the designated candidate: version, tag-to-be, platform commit, artifact checksums/digests or not-built reasons, catalog commit, per-bundle version and digest or unresolved reason, a content fingerprint, and the date frozen.
- **Ledger entry (task or gate)**: the existing ledger row, extended with an optional `risk` (`class` security/data-loss, `severity` critical/high/medium/low, `issues`) used to forbid deferral of critical/high items, and evidence items extended with an optional `candidate` fingerprint.
- **Qualification record**: a sanitized real-host qualification report, or a NOT RUN record with the exact missing prerequisite, tied to a freeze fingerprint.
- **Preview outcome record**: anonymous per-participant results, issues and retest state, tied to a freeze fingerprint.
- **Owner approval record**: who approved, when, and the report input fingerprint the approval applies to; absent until the owner provides it.
- **Go/no-go report**: the computed decision with refs, gates, tasks, risks, preview outcomes, owner actions and the approval request.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 12 of 12 gates and 45 of 45 tasks show a status with evidence links or at least one named open blocker; zero items are `Verified` without passing evidence; after this work tasks 15 and 45 and all twelve gates are `In progress` with at least one open blocker each.
- **SC-002**: The decision report generated from the committed records today says NO-GO and lists every open blocker on every not-passed gate; generating it twice gives identical output.
- **SC-003**: With fixture records in which every gate is passed, refs exist and the owner approval matches, the report says GO; removing any single one of those conditions turns it into NO-GO (each condition covered by a test).
- **SC-004**: Each invalid freeze record perturbation (missing ref, malformed digest, unresolved bundle without a reason, wrong fingerprint) fails the check with a message naming the field.
- **SC-005**: Zero critical/high security or data-loss items are Deferred, and an attempt to defer one fails the check.
- **SC-006**: The preview kit's five parts exist, pass the documentation and sanitization checks, and contain no names, contact details or credentials; zero people were contacted.
- **SC-007**: The public-beta release documents pass the documentation check with zero issues and every candidate-specific value matches the freeze record.
- **SC-008**: The repository's full gate (lint, typecheck, test, build), the harness selftests and the documentation check all pass, and no merge-blocking check depends on owner infrastructure.
- **SC-009**: No tag, release, promotion, publication, announcement or repository-settings change is made by this work.

## Dependencies

- Specs 011–019 on `main` (ledger, baseline, governance, docs check, qualification harness, artifact trust, claims registry, community docs) and the merged sweeps since (#709, #715; apps#259, apps#266).
- Owner-provided infrastructure listed in `docs/release/README.md` (Proxmox endpoint and token, template VM, self-hosted runner, test CA) for any real-host result.
- Owner decisions: candidate version, approvals of `POLICY.md`, ADRs 0005 and 0008, preview authorization, Discussions categories (hola#699), private vulnerability reporting, signed release publication (hola#652, hola#695), required `integration` check (hola#635), hola#667, and the final go/no-go.
- Prompt 09 (website) is deferred by the owner to the get2know.io redesign; this dependency is not met and blocks G11.

## Assumptions

- The single source of truth for status stays `docs/release/ledger.json`; new records are siblings under `docs/release/` and are cross-checked, not duplicated.
- "Mandatory gate" means all twelve gates G01–G12; none may be waived for schedule (see Clarifications). A P1 task may be Deferred with an owner-approved reason unless it is a critical/high security or data-loss item.
- Real-host qualification, preview and owner approval cannot be produced in this environment; their absence is recorded as NOT RUN / blocked, and the correct current outcome is NO-GO.
- Catalog bundle digests are resolved anonymously from the registry; when the registry is unreachable, they are recorded unresolved with the reason.
- Release documents for the public beta are drafts in this work; they become final only after owner approval and the release order is followed by the owner.
