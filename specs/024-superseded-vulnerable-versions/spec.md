# Feature Specification: Superseded Vulnerable Versions — Warn, Refuse and Notify Once a Fixed Catalog Version Exists

**Feature Branch**: `024-superseded-vulnerable-versions`

**Created**: 2026-12-23

**Status**: Draft

**Input**: Spec prompt "Hola — Superseded vulnerable versions — warn, refuse and notify once a fixed catalog version exists" (Notion, Status Ready, owner decisions 2026-12-23; read 2026-12-23, authoritative). Recorded verbatim in [`prompt.md`](./prompt.md). Gates: **G03** (no unresolved critical/high security), **G07** (catalog qualification), **G08** (upgrade/rollback including interruption), **G11** (claims agree). Repositories: `try-hola/hola` (primary: install, rollback and update surfaces, CLI, API, dashboard) and `try-hola/apps` (secondary: the signed scan summary gains the data Hola needs).

## Scope statement *(read first)*

Spec 023 lets an official catalog bundle ship while one of its pinned images has a fixable CRITICAL finding, under a reviewed, expiring **waiver**. Every bundle carries a **scan summary** signed by the catalog's publishing identity, and Hola verifies it at install time. Once a later catalog version clears a waived finding, the earlier version stays installable (by registry address, or by an explicit older version when the catalog lists several), and an operator running it gets no signal that an update fixes it.

This feature adds graded behavior, applied only when a **fixed version** of the same app is in the catalog:

1. **Rule 1 — superseded install**: a new install of a version whose waived finding a newer catalog version fixes is warned and needs explicit confirmation; without it, it is refused with a message naming the fixed version and the finding.
2. **Rule 2 — known-exploited**: if such a finding is recorded as known to be exploited, a new install is refused unless the server's operator gives an explicit, logged override. **Rollback to that version is never refused**; it is warned and logged.
3. **Rule 3 — installed versions**: the deployment view, the CLI single-deployment view (`hola show`) and list view (`hola deployments`, the brief's `hola ls`) and the update check say that an update fixes a waived vulnerability, and whether it is known-exploited. Informational only; nothing updates automatically.

Every input that can move a decision between "no warning", "warning with confirmation" and "refusal" comes from data signed by the publishing identity Hola already pins, or is derived only from such data.

**Out of scope**: unpublishing or yanking versions from the registry; automatic updates; changing the waiver expiry policy; Hola fetching any vulnerability feed at runtime; custom catalog sources' policy.

## Background (measured 2026-12-23, read-only)

- The official catalog index lists one stable version per app and, for some apps, pre-release versions on other channels (hangar: `1.4.11` stable, `2.0.0-rc.2` and `2.0.0-rc.1`). Older versions remain pullable by registry address.
- The signed scan summary (scan-summary.v1, spec 023) records per image and platform the fixable CRITICAL and HIGH advisory ids, and the waivers applied (advisory id, image repository, expiry; and, since contract amendment A1, the reviewed reason and tracking issue when the catalog emits them).
- Hola reads the summary strictly: any field it does not recognise drops the whole summary. New optional fields therefore roll out in two steps — Hola learns to accept them first, the catalog emits them later behind a default-off switch (the A1 pattern).
- Of the 18 waivers in the catalog on 2026-12-23, one already explains in its reason that the flaw is limited to an operating system the image never runs on; nothing in the waiver structure says so.

## Clarifications

### Session 2026-12-23

Unattended run (the owner asked for reasonable, reversible assumptions to be made and recorded instead of stopping). Each question below was answered with the recommended option; judgment calls the owner may want to revisit are also listed in the run's assumptions record.

- Q: Where does the "fixed by" link come from, and how is it authenticated? → A: **Derived by Hola from two verified scan summaries** (brief option a): a waived finding of version N is fixed by version M when M's verified summary lists that advisory id neither among its fixable findings nor among its waivers. Both summaries are attested by the publishing identity and verified with the per-version identity rule Hola already uses. Nothing new is published for it, so no unsigned input can mark a finding fixed or unfixed. Options b (catalog index field, unsigned) and c (recorded on waiver removal, a second source of truth) were rejected.
- Q: Where does "known exploited" come from? → A: **Recorded by catalog CI in the signed scan summary** from a **pinned, committed snapshot** of CISA's Known Exploited Vulnerabilities (KEV) catalog: the snapshot's catalog version, release date and content digest, and the advisory ids it lists among those the scan considered — its own fixable findings, its applied waivers, and the waived findings of the app's previously published version. Hola never fetches a feed. An id counts as known-exploited if any verified summary Hola uses for the decision marks it. A summary without the record says nothing either way; surfaces then say "known-exploited status not recorded", never "not exploited".
- Q: How does Hola tell apart waivers for findings that cannot affect the app (owner decision 2)? → A: **A structured, reviewed field on the waiver**, not text matching on the reason: an optional "not affected" justification from the fixed VEX vocabulary (component not present, vulnerable code not present, vulnerable code not in the execute path, vulnerable code cannot be controlled by an adversary, inline mitigations already exist), copied into the signed summary. Hola does not warn about a finding whose applied waiver carries it — under rule 1 or rule 2, following the owner's decision literally.
- Q: Does a release candidate count as the fixed version? → A: Not for a stable install (owner decision 1). The fixed version is the newest version eligible on the **candidate's own channel** by the existing channel rule: a stable candidate is compared only with stable versions; a pre-release candidate with its channel or stable. Versions the running Hola cannot run are never treated as the fixed version.
- Q: Who may override a rule 2 refusal, and how is it recorded (owner decision 3)? → A: Only a principal holding the server's system-management capability (administrators and the admin key; the same class of grant that already gates privileged consent). Using it is logged at warning level with who, when, the app, version and advisory ids, and recorded on the release, which every surface can show. Anyone else attempting it is refused, and the attempt is logged.
- Q: What happens when Hola cannot verify the newer version's summary (offline registry, verification unavailable, newer version unsigned)? → A: **Fail closed to the rule 1 level, never silently**: if the candidate has applicable waived findings and the catalog lists a newer eligible version whose summary cannot be verified, the install needs the same explicit confirmation as rule 1, and the message says the fix status could not be checked and why. It is never escalated to a rule 2 refusal on unverified grounds (an unsigned catalog listing must not turn a warning into a refusal), and never downgraded to silence.
- Q: What about a stale catalog or old exploited data? → A: Rules 1–2 always apply on the last catalog index and bundles Hola holds (cached data are used offline). Every assessment states the date of the KEV snapshot it used; when that snapshot is older than **30 days**, surfaces add that the known-exploited information may be out of date. The rules themselves do not change with age.
- Q: Does rollback onto a known-exploited version need a stronger warning, and is it logged? → A: Rollback is **never refused** by this feature. A rollback onto a version the assessment finds superseded returns a warning (known-exploited wording when it applies) in the rollback response and in the job's record, and is logged at warning level with the advisory ids. The dashboard's rollback dialog shows the same warning before the operator confirms. A failure to assess never blocks or delays a rollback.
- Q: How does the list view (`hola deployments`, the brief's `hola ls`) learn about rule 3 without pulling bundles for every deployment? → A: The update check computes the notice (it already resolves the target version's bundle) and stores it on the deployment with the installed and target versions; the list and the single-deployment view show the stored notice while both versions still match. A deployment whose update check has not run since the catalog moved shows no notice in the list; the single-deployment view and the dashboard run the check.
- Q: Does the known-exploited override also count as the rule 1 confirmation, and what are the operator-facing names? → A: Yes — the override implies the confirmation (one decision, not two). Names: API fields `allowSuperseded` and `allowExploited`; CLI flags `--allow-superseded` and `--allow-exploited` on `hola install` (and on `hola upgrade --app-version` for an explicit older version); a confirm checkbox in the dashboard's install review, and a second, separately labelled checkbox for the override shown only to a principal who may use it.
- Q: How is a refusal reported to API and CLI clients? → A: As a conflict (HTTP 409) with a stable error code — `SUPERSEDED_VERSION` (rule 1 or unverified) or `SUPERSEDED_EXPLOITED` (rule 2) — and the assessment in the error details; a disallowed override is 403. The CLI prints the message and exits non-zero (its existing error path); with `--json` the error document carries the code.
- Q: May the assessment slow an install down, and is a new timeout added? → A: It runs only when the candidate has applicable waived findings and a newer eligible version exists, reuses the existing catalog-detail pull (and its cache and timeouts), and adds no new timeout or network dependency. An install of the newest version does no extra work.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — A new install of a superseded version is warned and needs confirmation (Priority: P1)

An operator installs an official app at an explicit older version (or by its registry address). Its signed scan summary shows a waived fixable CRITICAL finding, and a newer stable catalog version's signed summary no longer lists it. Before anything is installed, Hola warns that a fixed version exists, names the version, the finding and the waiver reason, and asks for confirmation. Without confirmation the install is refused with a message saying how to proceed; with it the install goes ahead and the release records the warning and the confirmation.

**Why this priority**: The core of the brief: an operator choosing an older version must know a fix exists.

**Independent Test**: With stubbed verified summaries for a candidate and a newer version, create a draft from the catalog and by registry address, and install it through the API (with and without the confirmation field), the CLI (with and without `--allow-superseded`) and the dashboard wizard (with and without the confirm box).

**Acceptance Scenarios**:

1. **Given** version N whose verified summary lists waived finding X, and stable version M > N whose verified summary does not list X, **When** an operator creates an install of N, **Then** the install review shows a warning naming M, X, X's image repository and the waiver reason (and its tracking issue when present).
2. **Given** that draft, **When** it is installed without confirmation, **Then** it is refused before any job starts, with a message naming N, M and X and the confirmation that would allow it (dashboard confirm, CLI `--allow-superseded`, API field).
3. **Given** that draft, **When** it is installed with confirmation, **Then** it installs, and the release records that it was installed superseded, with the findings and who confirmed it.
4. **Given** N's only waived finding has a "not affected" justification, **When** N is installed, **Then** no warning is shown and no confirmation is needed.
5. **Given** M's verified summary still lists X (fixable or waived), **When** N is installed, **Then** N is not superseded for X.
6. **Given** the newest stable version is N itself, or a newer version exists only on a pre-release channel, **When** stable N is installed, **Then** no warning is shown (owner decision 1).
7. **Given** the same app from a custom catalog source, **When** it is installed, **Then** the rules do not apply.

---

### User Story 2 — A known-exploited superseded version is refused for new installs, but rollback works (Priority: P1)

The finding a newer version fixes is recorded in signed data as known to be exploited. A new install of the old version is refused; only the server's operator can override it, and the override is logged. Rolling an existing deployment back to that version still works, with a warning.

**Why this priority**: The strongest signal the brief names; rollback must stay the recovery path.

**Independent Test**: With stubbed verified summaries where the candidate's or the fixed version's KEV record lists X, install as a principal with and without the system-management capability, with and without the override, and roll a deployment back onto that version.

**Acceptance Scenarios**:

1. **Given** N superseded for X and X recorded as known-exploited, **When** N is installed with or without the rule 1 confirmation, **Then** it is refused, naming N, M, X and that X is recorded as known-exploited, and the snapshot date.
2. **Given** the same, **When** an operator holding system management installs with the override, **Then** it installs; the release records the override, who used it and when; a warning-level log line names the app, version, advisory ids and principal.
3. **Given** the same, **When** a principal without system management sends the override, **Then** it is refused as forbidden and the attempt is logged.
4. **Given** a deployment that was upgraded from N to M, **When** it is rolled back to N, **Then** the rollback runs; its response and job record carry the known-exploited warning; a warning-level log line names the deployment, version and advisory ids.
5. **Given** the rollback dialog in the dashboard, **When** the default rollback target is superseded, **Then** the dialog shows the warning before the operator confirms.
6. **Given** the assessment of a rollback target fails (catalog or registry unreachable), **When** the rollback runs, **Then** it proceeds unchanged; the failure is logged.

---

### User Story 3 — Installed affected deployments say that an update fixes a waived vulnerability (Priority: P2)

An operator running version N opens the deployment, runs `hola show` or `hola deployments`, or runs the update check. Each says that the available update fixes a waived vulnerability, names the findings, and says whether any is known-exploited.

**Why this priority**: Rule 3; informational.

**Independent Test**: With stubbed verified summaries for the installed release and the update target, read the update check (API, CLI), the deployment detail (API, dashboard), `hola show` (text and JSON) and `hola deployments` after the check has run.

**Acceptance Scenarios**:

1. **Given** an installed release whose verified summary lists waived finding X and an update target whose verified summary does not, **When** the update check runs, **Then** it reports that the update fixes a waived vulnerability, with the findings, the exploited flag and the KEV snapshot date.
2. **Given** the check has run, **When** the deployment list or detail is read, **Then** it carries the same notice while the installed and target versions are unchanged.
3. **Given** the installed version or the catalog's target changes, **When** the list is read, **Then** the stale notice is not shown.
4. **Given** the target's summary cannot be verified, **When** the update check runs, **Then** it says the fix status could not be checked, never that the update fixes nothing.
5. **Given** any notice, **Then** nothing is updated automatically.

---

### User Story 4 — The catalog records the data Hola needs, rolled out safely (Priority: P2)

A catalog maintainer can mark a waiver as "not affected" with a justification, and keep a reviewed snapshot of the KEV catalog in the repository. With a default-off switch turned on, the publish job copies the justification and the KEV record into the signed scan summary. Hola releases that do not know the new fields are never handed them while the switch is off.

**Why this priority**: Without the signed data, rules 2 and owner decision 2 cannot apply; the rollout must not break deployed Hola servers.

**Independent Test**: Hermetic: validate waiver files with and without the justification (valid, unknown value, malformed); build summaries from fixture scan results with the switch off (byte-identical to today) and on (fields present); compute the KEV record from a fixture snapshot and a previous record.

**Acceptance Scenarios**:

1. **Given** a waiver with a "not affected" justification from the fixed vocabulary, **When** the waiver file is validated, **Then** it passes; with any other value it fails, naming the waiver.
2. **Given** the switch off, **When** a summary is finalized, **Then** it carries neither field and is identical to today's output.
3. **Given** the switch on, **When** a summary is finalized, **Then** each applied waiver carries its justification (when it has one) and the summary carries the KEV record: snapshot version, release date, content digest and the listed advisory ids among the scan's fixable ids, applied waivers and the previous version's waived ids.
4. **Given** the switch on and no KEV snapshot, or a snapshot whose content digest does not match its recorded digest, **When** the summary is finalized, **Then** the job fails; it never attests a summary without the record it was asked to carry.
5. **Given** a Hola release with this feature, **When** it reads a summary with or without the new fields, **Then** it accepts both; a present-but-malformed field drops the whole summary, as today.

---

### User Story 5 — Docs and evidence say exactly what is covered (Priority: P3)

Operators and maintainers read the rules, the data sources, rollback's exemption, the offline behavior and what is not covered, in both repositories.

**Acceptance Scenarios**:

1. **Given** the docs, **Then** they state the three rules, the two owner-gated confirmations, where "fixed by" and "known exploited" come from, the 30-day staleness note, the rollback exemption, the custom-catalog exclusion, and the limits listed under Edge Cases.
2. **Given** any document, **Then** no claim exceeds what the implementation verifies.

### Edge Cases

- **Candidate without a verified summary** (grandfathered, attestation not verified under `optional`, policy `none`): there is no signed record of waived findings, so the rules do not apply; the existing supply-chain panel already says the scan is not verified.
- **Fixed version cannot be verified**: confirmation needed (rule 1 level), message says why; never refusal, never silence.
- **Several newer versions**: only the newest eligible version is compared; a finding still present in it is not fixed even if an intermediate version cleared it.
- **Finding moved to another image** in the newer version: still listed there, so not fixed.
- **KEV listing after both versions were published**: not reflected until a later signed summary records it (no runtime feed). Documented as not covered.
- **Exploited mark in the candidate's own summary but the finding is not fixed by the newer version**: not superseded; no rule applies (the existing waiver display already shows it).
- **Install by registry address of an official bundle**: compared with the official catalog's versions of the same app (matched by bundle repository); a by-address install of a custom bundle is not checked.
- **Promote with an explicit older version**: treated as a new install of that version (rule 1/2 apply); promote to the newest version is never superseded.
- **Catalog index unreachable**: the last fetched index is used; with none at all, the install itself fails as today.
- **Version the running Hola cannot run**: never the fixed version.
- **Override or confirmation sent when nothing needs it**: ignored and nothing recorded — except that the override from a principal without system management is always refused (403), whatever the draft, so the capability check never depends on catalog data.

## Requirements *(mandatory)*

### Functional Requirements

**Assessment (try-hola/hola)**

- **FR-001**: Hola MUST assess a candidate version of an official-catalog app as **superseded** when its verified scan summary lists an applied waiver for advisory X without a "not affected" justification, and the newest version eligible on the candidate's channel that the running Hola can run (the **fixed version**) is newer than the candidate and its verified summary lists X neither among fixable ids nor among applied waivers.
- **FR-002**: A superseded finding MUST be **known-exploited** when any verified summary used in the assessment carries a KEV record listing X. When none carries a KEV record the status MUST be "not recorded".
- **FR-003**: When the candidate has applicable waived findings, a newer eligible version exists, and its summary is not verified (not attested, not verified, or not retrievable), the assessment MUST be **unverified**, naming the reason.
- **FR-004**: Only verified scan summaries MAY feed the assessment. The catalog index MAY only name which versions exist and their channels; it MUST NOT mark a finding fixed, unfixed or exploited.
- **FR-005**: The assessment MUST carry: status, candidate and fixed versions, each finding (advisory id, image repository, waiver reason and issue when present, exploited flag), the newest KEV snapshot date used and whether it is older than 30 days, the reason for `unverified`, and the time it was made.
- **FR-006**: The assessment MUST apply to catalog installs from the built-in official source and to registry-address installs of bundles judged by the official trust root; it MUST NOT apply to custom catalog sources.

**Enforcement at install (try-hola/hola)**

- **FR-007**: Draft creation MUST compute the assessment and expose it on the draft and the install review in the API, CLI and dashboard.
- **FR-008**: Installing a draft whose assessment is `superseded` or `unverified` MUST be refused without explicit confirmation (API field, CLI `--allow-superseded`, dashboard confirmation), naming the candidate, fixed version and findings.
- **FR-009**: Installing a draft whose assessment is known-exploited MUST be refused unless an explicit override is given by a principal holding system management; a principal without it MUST be refused as forbidden. Each use and each refused attempt MUST be logged at warning level.
- **FR-009a**: The override MUST imply the rule 1 confirmation. Refusals MUST be HTTP 409 with code `SUPERSEDED_VERSION` or `SUPERSEDED_EXPLOITED` and the assessment in the details; a disallowed override MUST be HTTP 403. The CLI MUST exit non-zero on a refusal.
- **FR-009b**: The assessment MUST run only when the candidate has applicable waived findings and a newer eligible version exists, and MUST reuse the existing catalog version-detail pull with its cache and timeouts; it MUST NOT add a network dependency.
- **FR-010**: A confirmed or overridden install MUST record on the release: the assessment, which confirmation was given, by whom and when.
- **FR-011**: The same enforcement MUST apply to a promote whose explicit target version is superseded.

**Rollback (try-hola/hola)**

- **FR-012**: Rollback MUST NOT be refused or delayed by this feature. When its target is superseded, the response and job record MUST carry a warning (known-exploited wording where it applies) and a warning-level log line MUST name the deployment, version and advisory ids. An assessment failure MUST be logged and ignored.
- **FR-013**: The dashboard rollback dialog MUST show the warning for the default target before confirmation.

**Installed deployments and update check (try-hola/hola)**

- **FR-014**: The update check MUST report, when the update target fixes a waived finding of the installed release, the findings, exploited flags and KEV snapshot date; when the target's summary cannot be verified, it MUST say the fix status could not be checked.
- **FR-015**: The update check's notice MUST be stored with the installed and target versions, and the deployment list and detail MUST show it only while both still match.
- **FR-016**: `hola show` (text and JSON), `hola deployments` (the brief's `hola ls`) and the dashboard deployment detail MUST show the notice. Nothing MUST be updated automatically.

**Catalog data (try-hola/apps)**

- **FR-017**: The waiver schema and validator MUST accept an optional "not affected" justification from the fixed VEX vocabulary and reject any other value.
- **FR-018**: The repository MUST hold a reviewed, committed KEV snapshot (source, catalog version, release date, the digest of the feed bytes it was derived from, a digest of its own id list, listed advisory ids) and a tool that refreshes it from the published feed and validates it; the validator MUST check the shape, ordering and the id-list digest.
- **FR-019**: Behind a default-off switch, finalizing a scan summary MUST copy each applied waiver's justification and add the KEV record (snapshot version, release date, content digest, and the listed ids among the scan's fixable ids, applied waiver ids and the waived ids of the app's previously recorded version). With the switch on and the snapshot missing or invalid, the job MUST fail.
- **FR-020**: With the switch off, the summary MUST be byte-identical to the current output.

**Shared contract (both)**

- **FR-021**: Hola MUST accept summaries with and without the new fields, and MUST drop a whole summary in which a new field is present and malformed.
- **FR-022**: The shared types, SDK and contract document MUST describe the assessment, the notice, the confirmation fields and the new summary fields.

**Docs and process (both)**

- **FR-023**: Documentation in both repositories MUST state the rules, the confirmations and who may override, the data sources, staleness, rollback's exemption, the custom-catalog exclusion, the rollout switch and what is not covered; no claim beyond what is verified.
- **FR-024**: No existing signature, provenance or scan check may be weakened. Deferred work MUST become issues after a duplicate search.

### Key Entities

- **Supersession assessment**: status (`superseded`, `superseded-exploited`, `unverified`), candidate version, fixed version and channel, findings, KEV snapshot date and staleness, reason, assessed-at.
- **Superseded finding**: advisory id, image repository, waiver reason, waiver issue, exploited (`true`, `false`, not recorded).
- **Supersession acknowledgement** (on a release): assessment, kind (`confirmed`, `exploited-override`), principal, time.
- **Update fix notice** (on a deployment): installed version, target version, notice (as the assessment), checked-at.
- **Not-affected justification** (on a waiver): one VEX justification value.
- **KEV record** (in a scan summary): snapshot catalog version, release date, content digest, listed advisory ids.
- **KEV snapshot** (in try-hola/apps): source URL, catalog version, release date, content digest, retrieved-at, advisory ids.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of install attempts of a superseded version without confirmation are refused before any job starts, through the API, CLI and dashboard; 100% with confirmation install and record it.
- **SC-002**: 100% of new installs of a known-exploited superseded version are refused without the operator override, 100% of override attempts by other principals are refused, and 100% of rollbacks to such a version succeed with a warning.
- **SC-003**: 0 assessments are altered by changing unsigned data: tests that tamper with the catalog index, drop a summary or corrupt a new field never turn a refusal into a warning or silence, nor a warning into a refusal.
- **SC-004**: The update check, the deployment detail, `hola show` and `hola deployments` show the same notice for the same deployment in 100% of tested cases.
- **SC-005**: With the catalog switch off, 100% of finalized summaries are byte-identical to the pre-feature output.
- **SC-006**: The default test gates of both repositories stay hermetic and pass; every step needing a publish, Sigstore or the live KEV feed is recorded NOT RUN.

## Assumptions

- **A1**: The publishing identity, per-version identity rule and verification of scan attestations are spec 023's, unchanged.
- **A2**: The fixed version is chosen by the existing channel-eligibility and platform-floor rules, so stable and pre-release behave as they already do for "newest version".
- **A3**: Verifying the fixed version's summary uses the same bundle pull and attestation verification as any catalog version detail (cached bundles are reused offline).
- **A4**: The system-management capability (held by administrators and the admin key) is "the server's operator" in owner decision 3.
- **A5**: The KEV snapshot is refreshed by a maintainer pull request; automating the refresh is follow-up work.
- **A6**: No existing waiver is edited by this feature; adding a "not affected" justification to a waiver is a reviewer's decision.

## Dependencies

- **Spec 023**: signed scan summaries, waivers, the strict reader and its rollout pattern (amendment A1).
- **Spec 013**: the trust root and verdict vocabulary.
- **Spec 017**: qualification records (the previous version's waived ids come from `qualification/<app>.json#security`).
- **Release order**: (1) the hola change merges and ships in a release (accepts the new fields); (2) the apps change merges with the switch off; (3) once the oldest supported Hola release accepts the fields, the owner turns the switch on.
