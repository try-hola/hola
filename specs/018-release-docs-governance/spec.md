# Feature Specification: Release documentation, repository governance and security regression

**Feature Branch**: `018-release-docs-governance`

**Created**: 2026-12-15

**Status**: Draft

**Input**: Hola "Before We Announce" prompt 08 (readiness tasks 06, 31–39; anchors hola#375, #534, #535, #536, #549, #551, #552). Reconcile public docs against the qualified release; produce quickstart, host-support matrix, operator handbook, security/threat model, extension guide and release/support/security policy; run Hangar-mapped governance checks on try-hola/hola and try-hola/apps; audit public content privately; revalidate the sixteen September findings (F01–F16).

## Context

Hola is heading to a single-host, single-operator public beta. Specs 011–015 (launch baseline and ledger, app isolation and grants, signed artifacts, safe lifecycle and recovery, platform floors/upload lane/experimental Tailscale) are merged into `integration/specs-012-015` but not yet into `main`. Specs 016 (first-run golden path, requirements page, doctor) and 017 (catalog qualification levels, contributor docs) are being built in parallel. The latest **stable** tag is `cli-v0.10.0`; the latest **prerelease** is `cli-v0.11.0-rc.18`. **No release candidate for this batch has been cut.**

Public documentation lags the code in both directions: the README still lists SSO as roadmap while Authentik SSO is the installed default, and it lists "scheduled backups and UI-driven restores" without distinguishing the provider-backed `backup@1`/`restore@1` contracts (restore-on-install, spec 007/008) from a full-platform backup (a manual procedure today) and from scheduled UI restore (not built). Meanwhile some older documents and the Notion introduction describe things as shipped that are experimental (Tailscale ingress) or not shipped at all (aggregated MCP).

### Readiness tasks covered

| Task | Outcome this spec delivers | What it cannot prove here (becomes a blocker) |
|---|---|---|
| 06 | A per-finding regression record for F01–F16: the named hermetic regression tests re-run at this base, each with result, commit, command and environment; residual issues linked | Real-host negative tests on the release candidate (needs Docker, a disposable VM and the exact release artifacts) |
| 31 | README, architecture, operations, PRD status and ADR statuses reconciled with the code at this base; proposed Notion edits written down | Agreement with an actual release tag (none cut yet) |
| 32 | A brief external quickstart whose every command exists at this base | A fresh user following it unaided on a clean host |
| 33 | A host-support matrix that separates tested from theoretical configurations | Any new tested row (needs real hosts) |
| 34 | An operator handbook: install, update, backup, restore, migrate, credential rotation, troubleshoot, uninstall | Each procedure exercised on a real host |
| 35 | A security model / threat model with stated limits | — (documentation; claims are checked against code and tests) |
| 36 | An extension guide: custom catalogs, OCI bundles, manifests, capability contracts, CLI/SDK/API, only existing MCP capabilities | — |
| 37 | Changelog and release, support, security-maintenance, prerelease and breaking-change policies | Owner approval of the commitments |
| 38 (contributing; owned by prompt 01) | The governance check extended to the Hangar items the prompt names; results for both repos with explicit unknowns; manual settings tasks | Every admin-only or org-level setting the token cannot read; the Hangar run itself |
| 39 | A public-content audit of source, history, docs, images, examples and logs, with findings reported privately | Rotation and any history rewrite (owner-only actions) |

## Clarifications

### Session 2026-12-15

Unattended run; each answer is the recommended option, auto-accepted.

- Q: Where should the F01–F16 regression record live so that each finding has a linkable current result? → A: A committed document `docs/security/september-findings.md` (one section per finding, with the re-run command, result, base commit, date and environment) plus one ledger evidence item on task 06 pointing at it; real-host rows are blockers in both.
- Q: Which ledger status should a documentation task take when its document exists and passes the automated docs check but its real-host or owner-approval acceptance is unmet? → A: `In review`, with an open blocker for each unmet acceptance; never `Verified`.
- Q: Which documents does the automated documentation check cover? → A: The documents this work owns or edits (README, the new quickstart/host-support/handbook/threat-model/extending/policy/findings/governance documents, and the edited architecture/operations sections); historical documents (PRD, review, UX spec, findings-*, ADR bodies) are exempt from the claims rules but their relative links are still checked when this work edits them.
- Q: Should the release and support policy state concrete windows, or only principles? → A: Concrete proposed defaults (support the latest stable and the latest prerelease; security fixes on the latest stable line; coordinated disclosure target 90 days), each marked "proposed — awaiting owner approval".
- Q: What severity scale does the private audit use? → A: Critical (live credential granting access), High (credential of unknown liveness or private infrastructure address that enables targeting), Medium (personal or internal detail without direct access), Low (hygiene), False positive (placeholder, fixture or documentation example), each with an owner action.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A newcomer can tell what Hola is today and get it running (Priority: P1)

A person who has never used Hola lands on the README, reads what the product does **today** (not what it once planned), sees which features are experimental and which are not shipped, checks whether their host is supported, and follows a short quickstart from installing the CLI to opening their first app.

**Why this priority**: Gate G01 (an unfamiliar user installs from public instructions) and G11 (README, release and announcement describe the same product) both depend on this; it is the first thing any beta user reads.

**Independent Test**: Read the README, quickstart and host-support matrix; for every capability claim, find the cited code, test or spec at this base; for every command in the quickstart, confirm the CLI command exists; confirm the experimental and not-shipped lists match the code.

**Acceptance Scenarios**:

1. **Given** the README at this base, **When** a reader looks for what is implemented, **Then** SSO (Authentik, native OIDC / forward-auth / LDAP), capability contracts, release channels, provider backup and restore-on-install, signed artifacts and app isolation are listed as implemented with a link to their reference, and nothing implemented is listed as roadmap.
2. **Given** the README, quickstart or any new document, **When** it mentions Tailscale private ingress, **Then** it is labelled experimental (unverified on a real tailnet); **When** it mentions MCP, **Then** it describes only the existing MCP capability and never presents aggregated MCP as shipped.
3. **Given** the quickstart, **When** each `hola …` command in it is checked against the CLI, **Then** every command exists; each step that depends on unmerged sibling work (spec 016) is marked as pending re-verification.
4. **Given** the host-support matrix, **When** a reader checks their configuration, **Then** each row says whether it is **tested** (with the evidence) or **theoretical**, and RAM/disk figures defer to the requirements page owned by spec 016 rather than stating competing numbers.

---

### User Story 2 - An operator can run, recover and remove Hola from one handbook (Priority: P1)

An operator who has Hola installed needs to update it, back it up, restore an app or the whole host, migrate to a replacement host, rotate credentials, troubleshoot, and uninstall, from one task-oriented handbook that tells the truth about what each backup path covers.

**Why this priority**: Gates G06 (replacement-host recovery) and G08 (upgrades, rollback, uninstall work as documented) depend on these procedures being documented exactly as they work.

**Independent Test**: For every procedure, confirm each command and screen named exists at this base and each claim cites its source; confirm the three backup notions (provider backup / restore-on-install, full-platform backup, scheduled UI restore) are described distinctly and correctly.

**Acceptance Scenarios**:

1. **Given** the handbook's backup section, **When** an operator reads it, **Then** it states that provider-backed app backup and restore-on-install exist through a backup provider app, that a full-platform backup is a documented manual procedure, and that scheduled backups and UI-driven point-in-time restore of the platform are not shipped.
2. **Given** the credential-rotation section, **When** an operator follows it, **Then** it covers the admin API key, the Authentik bootstrap token and scoped provisioner token, browser sessions, registry credentials and per-app secrets, each with the command or file and the consequence, or says plainly that a credential has no supported rotation path yet.
3. **Given** the troubleshooting section, **When** an operator meets a known failure, **Then** they find the symptom, the check and the action, with diagnostics owned by spec 016 linked as pending until it merges.

---

### User Story 3 - A maintainer can see the security model and every September finding's current state (Priority: P1)

A maintainer (and a security-minded beta user) reads a threat model that names the trust boundaries — trusted operator, Docker socket, app-to-app and app-to-platform isolation, grants, artifact trust policy, exposure and authentication limits — and a per-finding record for F01–F16 that shows the current regression result and what is still unproven.

**Why this priority**: Task 06 is P0 and gate G03 (no unresolved critical/high-impact security issue in supported configurations) cannot be assessed without it.

**Independent Test**: Re-run each finding's named regression tests at this base; confirm the record has, for each of F01–F16, a result with commit, command, environment and date, plus a real-host blocker; confirm every security statement in the threat model cites code, a test or a spec and none promises protection the code does not provide.

**Acceptance Scenarios**:

1. **Given** the regression record, **When** a maintainer looks up any F01–F16, **Then** they see the fixing change, the hermetic regression command and its current result at this base, the residual issues, and a real-host blocker that is not marked passed.
2. **Given** the threat model, **When** it describes container isolation, **Then** it states that the operator is trusted, that whoever controls Docker controls the host, and that app isolation is not hostile multi-tenant isolation.
3. **Given** a privileged-container warning or another known residual risk, **When** the threat model lists limitations, **Then** the residual is named with its tracking issue.

---

### User Story 4 - The owner gets a governance result for both repositories with nothing assumed (Priority: P2)

The owner runs one read-only command that measures both repositories against the governance items the plan requires (branch protection, required review, secret scanning and push protection, dependency alerts and update automation, CODEOWNERS, CONTRIBUTING, code of conduct, issue templates, private vulnerability reporting, organization two-factor requirement, support statement), sees each as present, absent or unknown with evidence, and receives a list of manual settings tasks for what only an administrator can change or see.

**Why this priority**: Gate G12 (support, contribution and private vulnerability reporting are ready) depends on it; it is P2 because file-level gaps can be fixed here but settings cannot.

**Independent Test**: Run the governance check with a stubbed GitHub responder for each outcome and confirm present/absent/unknown are reported correctly and no non-GET request is ever made; run it against both real repositories and confirm every control has an outcome and evidence.

**Acceptance Scenarios**:

1. **Given** a control the token cannot read (for example an organization-level setting), **When** the check runs, **Then** it reports unknown with the exact manual check to perform, never present.
2. **Given** the community files this work adds to the catalog repository (security policy, code of conduct, CODEOWNERS, issue and pull-request templates, support statement, contributing pointer), **When** that change merges, **Then** the corresponding controls read present; until then they remain absent in the recorded result.
3. **Given** the Hangar policy checks, **When** the governance document is read, **Then** every Hangar check is mapped to a governance control or listed as not measured, and the Hangar run itself is recorded as a blocker.

---

### User Story 5 - Extension authors and contributors can build on Hola without reading the source (Priority: P2)

A person who wants to run a custom catalog, package an app as an OCI bundle, declare a capability contract, or automate Hola through the CLI, SDK or API reads one extension guide and the release/support policies, and knows which surfaces are stable, which are prerelease, and how breaking changes and security fixes are announced.

**Why this priority**: Gate G12 and the extension story the product is built around; lower than P1 because beta users can operate without it.

**Independent Test**: Confirm every manifest field, contract name, CLI command and API path named in the guide exists at this base; confirm the policies name the channels, the support window and the private reporting route consistently with the security policy.

**Acceptance Scenarios**:

1. **Given** the extension guide, **When** it describes a custom catalog, **Then** it states the trust policy that applies to unofficial bundles (signature verdict, not official) as implemented.
2. **Given** the release policy, **When** a reader looks for supported versions, **Then** it names the stable and prerelease channels, what "supported" means for a single-maintainer beta, and that commitments await owner approval.

---

### User Story 6 - Sensitive findings never leak through the audit itself (Priority: P1)

The owner receives a private report of any credential, token, private hostname/IP or personal infrastructure detail found in public source, history, docs, images, examples or logs, with values redacted, and nothing about the findings appears in any public artifact.

**Why this priority**: Task 39; a careless audit is itself an exposure.

**Independent Test**: Confirm the audit covered each content class with the stated method, the findings file lives outside the repository, and no commit, PR, issue or document in this work contains a finding's value or location.

**Acceptance Scenarios**:

1. **Given** a finding, **When** it is recorded, **Then** it goes only to the private report with the value redacted (first four characters and length), and no rotation or history rewrite is performed.
2. **Given** the public ledger entry for task 39, **When** a reader reads it, **Then** it says only how many findings were reported privately and that rotation/history decisions are owner actions.

### Edge Cases

- A claim depends on unmerged work (#677 sweep, spec 016, spec 017, #678 into `main`): the document states it as pending with the dependency named, and a re-verification task exists; it is never asserted as shipped.
- A document links to a file a sibling spec will create (for example spec 016's requirements page): the link is written so the link check does not fail at this base, and re-pointing it is a tracked follow-up.
- An older document (PRD, review, UX spec, ADR) records a decision later superseded: the history stays; a dated status note is added saying what is true now and where.
- A regression test that names an F-finding no longer exists or was renamed: the record names its successor test or records the gap as a blocker.
- The governance check sees HTTP 403/404 where only an administrator can see the truth: unknown, with the manual check, never absent or present by guess.
- The proxy or token cannot read an organization endpoint: organization two-factor is unknown, with the manual check.
- A secret-looking string is a documented placeholder or test fixture: recorded as a false positive in the private report with the reason, not as a finding.
- The real-Docker integration lane is failing on the integration branch: cited as failing, with its count, wherever CI status is mentioned.

## Requirements *(mandatory)*

### Documentation reconciliation (task 31)

- **FR-001**: The README's implemented / experimental / not-shipped lists MUST match the code at this base; each implemented capability MUST link to its reference document; nothing implemented may appear under roadmap, and nothing unshipped under implemented.
- **FR-002**: Every public document touched by this work MUST distinguish three things: provider-backed app backup and restore-on-install (via a backup provider and the `backup@1`/`restore@1` contracts), full-platform backup (a manual procedure), and scheduled backups / UI-driven restore (not shipped).
- **FR-003**: Every mention of Tailscale private ingress MUST carry an experimental label stating it is unverified on a real tailnet; no document may present aggregated MCP as shipped.
- **FR-004**: The architecture and operations documents MUST be corrected only where they contradict the code, with localized edits that do not restructure sections owned by spec 016.
- **FR-005**: The PRD and each ADR MUST keep their historical text; a dated status note MUST record the current state (implemented, partially implemented, superseded, proposed) with a link to the evidence.
- **FR-006**: Proposed edits to Notion documents (capability matrix, plan of record, September introduction, security tracker) MUST be written to a file in the spec directory with page, section, current text, proposed text and evidence; Notion pages other than this prompt's queue row MUST NOT be edited by this work.

### New public documents (tasks 32–37)

- **FR-007**: A brief quickstart MUST take a newcomer from CLI install to opening a first app using only commands that exist at this base, linking to the full install and requirements material rather than duplicating it.
- **FR-008**: A host-support matrix MUST cover host OS, CPU architecture, Docker and Compose versions, RAM, disk, DNS and TLS options, and mark each row tested (with evidence reference) or theoretical; RAM/disk figures MUST defer to spec 016's requirements page.
- **FR-009**: An operator handbook MUST cover install, update, backup, restore, migrate (replacement host), credential rotation, troubleshoot and uninstall, each with the commands or files involved and their limits, linking to the detailed operations guide.
- **FR-010**: A security model / threat model MUST state assets, actors, trust boundaries and controls for: trusted operator, Docker socket, app network isolation and its legacy mode, privilege grants and consent, secrets handling, artifact trust policy (official vs custom), exposure (Traefik, Tailscale experimental, Traefik dashboard), authentication (admin key, browser sessions, SSO modes) and their limits, and list known residual risks with their issues.
- **FR-011**: An extension guide MUST cover custom catalogs, OCI bundles, manifests, capability contracts (existing contracts only), the CLI, SDK and HTTP API, and the existing MCP capability only.
- **FR-012**: Release documentation MUST include a changelog covering the stable tag and the unreleased batch, and policies for releases, prereleases, support window, security maintenance and breaking changes, each marked as awaiting owner approval where it sets a commitment. Proposed defaults: the latest stable and latest prerelease are supported; security fixes land on the latest stable line; coordinated-disclosure target 90 days.
- **FR-013**: Every capability or security claim in the new and edited documents MUST cite the code, test, spec or ADR it rests on.

### Verification of the documents

- **FR-014**: A documentation check MUST verify, for the documents this work owns or edits (historical documents are exempt from the claims rules, not from link checks where edited), that every relative link and heading anchor resolves, that every `hola <command>` mentioned exists in the CLI, that no Tailscale mention lacks an experimental label, and that no sentence presents aggregated MCP as shipped; it MUST run in the default test suite.
- **FR-015**: The documentation check MUST be part of the existing release tooling, not a separate tool.

### Governance (task 38, contributing)

- **FR-016**: The existing read-only governance check MUST be extended with controls for issue templates, organization two-factor requirement and a support statement, keeping its guarantee that every request is a read.
- **FR-017**: Each control MUST report present, absent or unknown with the observed evidence and the probe used; an unreadable control MUST be unknown with the exact manual setting to verify.
- **FR-018**: The governance results for both repositories MUST be regenerated and committed, and a governance document MUST map every Hangar policy check to a control (or "not measured") and list the manual settings tasks for the owner.
- **FR-019**: The catalog repository MUST gain a security policy, code of conduct, CODEOWNERS, issue and pull-request templates, a support statement and a short contributing pointer that defers to spec 017's contributor docs; nothing else in the catalog repository is changed by this work.
- **FR-020**: No repository or organization setting may be changed by this work.

### Public-content audit (task 39)

- **FR-021**: The audit MUST cover tracked source, full git history of both repositories, documentation, images/screenshots (by metadata and visible text where tooling allows), examples, and committed logs or reports, using stated methods.
- **FR-022**: Findings MUST be written only to a private file outside both repositories, values redacted to the first four characters plus length; public artifacts may state only the count.
- **FR-023**: This work MUST NOT rotate credentials or rewrite history; each confirmed exposure MUST be recorded as an owner action.

### Security regression (task 06)

- **FR-024**: For each F01–F16, a regression record in `docs/security/september-findings.md` MUST name the fixing change, the regression test(s), the command, the result at this base, the date and the environment, the residual issues, and a real-host blocker; no real-host result may be recorded as pass.
- **FR-025**: Where a finding's regression test is missing at this base, the record MUST say so and either add a hermetic regression test (if small and within this scope) or record a blocker.

### Ledger and follow-ups

- **FR-026**: The ledger MUST be updated only for tasks 06, 31, 32, 33, 34, 35, 36, 37, 39 (status, evidence, blockers) and, for task 38, by adding evidence and blockers without changing its owner or owning prompt; no task may become Verified without passing real-host evidence; a documentation task whose document exists and passes the documentation check but has an unmet real-host or owner-approval acceptance takes `In review` with an open blocker per unmet acceptance; the rendered ledger MUST be regenerated.
- **FR-027**: Every requirement not completed and verified here (real-host regressions, fresh-user quickstart, release-tag agreement, admin-only settings, Hangar run, owner policy approval, sibling re-verification) MUST be recorded as a ledger blocker and, where no issue exists after a duplicate search, a GitHub issue that contains no audit detail.

### Key Entities

- **Capability claim**: a statement in public docs that Hola does something; has a status (implemented, experimental, pending, not shipped) and an evidence reference.
- **Host configuration row**: OS, architecture, Docker/Compose version, RAM/disk class, DNS/TLS option; tested or theoretical; evidence.
- **Governance control**: id, title, outcome (present/absent/unknown), observed, probe, note; per repository; mapped to zero or more Hangar checks.
- **Finding regression record**: finding id, priority, fixing change, regression tests, command, result, date, environment, residual issues, real-host blocker.
- **Audit finding (private)**: class, repository, redacted value, severity (Critical / High / Medium / Low / False positive), owner action.
- **Ledger entry**: task id, status, evidence items, blockers.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 0 capabilities that are implemented at this base appear as roadmap in the README, and 0 experimental or unshipped capabilities appear as implemented.
- **SC-002**: 100% of Tailscale mentions in owned documents carry the experimental label, and 0 sentences present aggregated MCP as shipped (checked automatically).
- **SC-003**: 100% of relative links and anchors in owned documents resolve, and 100% of `hola` commands named in them exist (checked automatically on every pull request).
- **SC-004**: 16 of 16 September findings have a regression record with a current hermetic result and a real-host blocker; 0 real-host results recorded as pass.
- **SC-005**: Every governance item the prompt names has an outcome for both repositories, and every unknown carries a manual check; 0 settings changed.
- **SC-006**: The audit report covers all six content classes for both repositories; 0 finding values or locations appear in any public artifact produced by this work.
- **SC-007**: The ledger shows evidence for each owned task, at least one blocker for each owned task with an unmet real-host or owner-approval acceptance, and 0 owned tasks Verified.
- **SC-008**: A newcomer can reach the quickstart from the README in one click and the quickstart is short enough to read in under five minutes (≤ 120 lines).

## Dependencies

> **Update 2026-12-15:** #678 merged into `main` at `2ecb3d8` (specs 011–017; the
> real-Docker lane is green there), and #677 merged at `0abcc02`. This branch merged both, and
> its PR targets `main`. Specs 016 and 017 are merged but untagged and unreleased. The
> "pending" items below therefore resolved to direct links. The list is kept as written at
> clarify time.

- **Base**: `integration/specs-012-015` @12ff052 (specs 011–015).
- **#677 issue sweep** (apps #252), not in base: dashboard signature summary, Permissions tab, browser Sessions page, login throttle on TCP peer, contracts gateway, upload-lane timeout, CLI host preview + wizard preflight, manifest agreement check. Documentation describing these is marked pending on #677.
- **#678** (integration into `main`): the real-Docker integration lane currently fails 7 of 49; cited as failing wherever CI status is mentioned.
- **Spec 016**: owns the requirements page (`docs/GETTING_STARTED.md`) with RAM/disk figures, the golden path, doctor and support export, CLI polish, SSO-mode docs and Traefik-dashboard docs in the operations guide. Interface needed: the requirements page path and its section anchors (to link once merged). Interface provided: the host-support matrix and operator handbook link to 016's page and do not restate its numbers.
- **Spec 017**: owns qualification levels/matrix and the apps contributor docs (`docs/contributing/…`). Interface needed: those paths (to link once merged). Interface provided: the apps governance files and a contributing pointer that defers to them.
- **Owner**: cuts and qualifies the release candidate; changes settings; approves policies; decides rotation and history rewrite.

## Assumptions

- "The actual release tag" is not yet cut; documents describe the integration base and say so, with a re-verification task against the candidate tag.
- The Hangar policy is the public `get2knowio/hangar` check set; the Hangar service itself is not run here.
- Organization-level endpoints are not reachable from this environment; organization two-factor is therefore unknown.
- No Docker daemon, VM or tailnet exists here; all real-host acceptance is a blocker.
- Documentation stays in English and in the repositories; no website changes (prompt 09).
- Policies are drafted as proposals for a single-maintainer beta and marked as awaiting owner approval.
