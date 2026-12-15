# Feature Specification: Official Catalog Qualification, Maturity and Contributor Experience

**Feature Branch**: `017-catalog-qualification`

**Created**: 2026-12-15

**Status**: Draft

**Input**: Spec prompt "Hola — Before We Announce 07 — Official catalog qualification, maturity and contributor experience" (Notion, https://app.notion.com/p/434acfdc54e88194a3f9c96d3f9410c4), grounded in the plan of record "Hola — Before We Announce: Vision & Release Readiness" (https://app.notion.com/p/434acfdc54e8816a8922ea9da6d28a1c) and `specs/011-launch-baseline-qualification/`. Readiness tasks covered: **26** (qualify each official catalog entry), **27** (qualification levels independent of channels), **28** (flagship deep qualification), **30** (reconcile stale app requests; contributor docs). Anchors: try-hola/apps #45, #148, #134, #161, #84, #25, #27, #28, #33, #34; try-hola/hola #466, #547.

## Scope statement *(read first)*

This feature makes the official catalog **honest about how well each app is known to work**, and makes it possible for an outsider to add one. It produces:

1. A **qualification matrix**: one dated, machine-checked record per official catalog app, keyed by bundle version (and digest when known), platform release, OS/architecture and test date, with an explicit status for every case, including *not applicable*, *skipped*, *failed*, *not run* and *blocked*.
2. **Qualification levels** — **Verified**, **Community**, **Experimental** — with exact criteria, independent of the stable/RC/beta release channels, invalidated automatically when the bundle or platform they were judged against changes.
3. **Display** of the level, its date, evidence and limitations through the CLI, the API/SDK and one self-contained dashboard component.
4. **Flagship scenarios** for Gitea, Immich, Paperless-ngx, Mealie, Backrest, Homepage, Dozzle and Omnigraph, recorded as data so they can be run and their results committed.
5. **Contributor documentation**: quickstart, manifest/schema reference, review checklist, release and upstream-update policy, and a sample bundle that validates using public docs alone.
6. **Reconciliation** of stale app-request and anchor issues, with closure *proposed* (never performed) only where original acceptance evidence exists.

**What this feature cannot do in its authoring environment, and therefore records as blocked rather than claims:** real per-app qualification runs (`bin/vm-catalog-test` on a disposable VM, real image pulls on a host, backup and restore, SSO logins) need Proxmox, a Docker daemon and a tailnet, none of which exist where this is written. Every such case is recorded `not-run` or `blocked` with a date and the missing prerequisite. **No app is marked Verified on the strength of manifest CI.** At the end of this feature, zero apps are Verified, and that is the correct outcome.

It does not tag, publish, release, change repository settings or visibility, merge, close issues or announce anything.

### Which repository each part lands in

| Part | Repository | Why there |
|---|---|---|
| Spec, plan, tasks, evidence notes; readiness ledger tasks 26/27/28/30 | try-hola/hola (`specs/017-catalog-qualification/`, `docs/release/ledger.json`) | The ledger and the Spec Kit history live here (spec 011). |
| Qualification records (one per app), their schema, their validator and its selftest, the registry-reachability check, the catalog-index field and its generation, contributor docs, the sample bundle, README corrections | try-hola/apps | The catalog is the single source of truth (constitution II); qualification is a property of the catalog's publisher, versioned with the bundles it judges. |
| Shared type + pure level/invalidation function, server read path, CLI display, one web component and its catalog call site | try-hola/hola | These are the platform surfaces that read the catalog index. |
| `bin/vm-catalog-test` emitting a qualification row | try-hola/hola | The VM harness lives here (spec 011 FR-016). |

**Cross-repo merge order.** (1) try-hola/hola PR first: it only *reads* an optional field, so a server that has it works with today's catalog (no qualification → "Not assessed") and a server without it ignores the new field (the server ignores unknown catalog keys). (2) try-hola/apps PR second: it adds the records, the validator and the `qualification` field to the generated index. Either order is safe on its own; this order means the field is never published to hosts before a platform release can show it, and the hola-side fixtures are the contract the apps generator is tested against.

## Background (measured 2026-12-15)

- **The catalog index lists 22 apps** (`catalog.json` on apps `integration/specs-012-015`, ef7e22e): actual-budget, backrest, calibre-web, craft-apps, dozzle, gitea, guacamole, hangar, hindsight, homepage, immich, mealie, n8n, omnigraph, paperless-ngx, postiz, remo, running-man, tuxee, uptime-kuma, vaultwarden, webtop. Each has a stable version. The README's "Available apps" table lists 19 (craft-apps, remo, running-man are missing).
- **Every compose image is pinned `tag@sha256`.** Datastores bundled: Postgres in guacamole, hindsight, immich (VectorChord image, lockstep with immich-server), mealie, paperless-ngx, postiz (two); Redis/Valkey in immich, paperless-ngx, postiz; SQLite or flat files elsewhere.
- **Nothing records how well an app works.** The only signal today is "CI validated the manifest" and "it is in the catalog". `bin/vm-catalog-test` installs every app on one Authentik VM and prints PASS/FAIL/SKIP lines, but the result is not kept, is not tied to a bundle version or platform release, and covers install/reach/restart/stop/uninstall only.
- **Anchor status** (read 2026-12-15, all open):
  - apps#148 (schema rejects `multiInstance`) — the schema now declares `multiInstance`, and calibre-web and webtop set it; the fix landed without closing the issue.
  - apps#134 (Postiz backend dies on host boot) — hola spec 014 FR-033 adds a once-per-boot restart of unhealthy services; it has no real-host evidence yet.
  - apps#161 / hola#547 (Dozzle stats denied by `container-logs@1`) — still denied by design; the decision is open.
  - apps#84 (Vaultwarden/Actual Budget URL defaults via `${HOLA_APP_HOST}`) — gated on a *released* Hola that resolves the token; spec 015 resolves it at materialize, but no release contains it.
  - apps#45 (upgrade-safety audit) — most bundles now carry an `upgrade` block; no per-app hazard audit is recorded.
  - apps#25, #27, #28, #33, #34 (requests for Immich, Paperless-ngx, Mealie, Guacamole, Ubuntu desktop) — all five shipped in apps PR #35 (2026-06-22); none of the PRs records the issue's acceptance test (SSO login, persistence across restart, OCR, remote session) as run.
  - hola#466 (`auth@1`/`push@1` acceptance implied by the catalog, required by the server) — an open architectural choice between two documented options.

## Clarifications

### Session 2026-12-15

Run unattended; each answer is the recommended option, accepted by the pipeline.

- Q: Where does the qualification level live — in each bundle's `manifest.json`, or in the catalog? → A: **In the catalog repository, outside the bundle**: one record per app under `qualification/`, summarised into the generated catalog index. A level stored inside the bundle would change the very digest it attests to (a circular claim), would force a bundle version bump to record a test result, and would widen the manifest contract that the cross-repo manifest-agreement check (hola#642, depends on #677) guards. The catalog index already carries publisher-side, display-only attributes (channel, advisory floor).
- Q: Exact level criteria? → A: **Verified** = a recorded run on a real disposable host, against the app's *current* stable bundle version (digest recorded) and a named platform release, in which every case is `pass` or `not-applicable` with a reason, every flagship scenario (flagship apps only) passes, and no open limitation is `blocking`. **Experimental** = the app has at least one limitation that is `blocking`, or a case that `fail`ed in its latest run, or it depends on a platform feature labelled experimental for its main purpose. **Community** = everything else that is in the official catalog and passes catalog CI. A level is the *weakest* that applies: an app cannot be Verified while blocked, and a blocking limitation always means Experimental.
- Q: What invalidates Verified? → A: (a) the current stable bundle version differs from the verified run's version — the generator then publishes **Community** with an `invalidated` reason naming both versions; (b) the host's platform release line (major.minor) differs from the run's platform release — the server then shows **Community** with an `invalidated` reason naming both, without changing the catalog; (c) incomplete evidence fields. Invalidation only ever lowers a level; nothing raises one.
- Q: Does a custom (non-official) catalog's claimed level display? → A: **No.** Qualification is shown only for apps from the official, first-party source. A custom source's claim was never checked against these criteria, and the official source is the only one whose criteria are published here. Custom-source apps show no qualification (rendered as "Not assessed" where a place for it exists).
- Q: Are automated checks this environment *can* run allowed to record `pass`? → A: **Yes, for the cases they actually establish, with their environment named**: anonymous registry resolution of the bundle and every image manifest, image-pin form, and published architectures are measured against the real registries and recorded as `pass`/`fail`/`blocked` with environment `registry-api`. They never satisfy a case that needs a running host (install, ingress, auth, persistence, backup, restore …), and a `registry-api` run can never make an app Verified.
- Q: How are hola#466 (implied `auth@1`/`push@1` acceptance) and hola#547 (Dozzle stats) handled? → A: **Recorded, not decided.** Both are open architectural choices about the capability-contract model, owned by the contracts ADR, not by catalog qualification. This feature documents today's behaviour as limitations (Dozzle shows no CPU/memory graphs and logs a denial per container every 30 s; contract rollups count `auth`-block apps as unaffiliated) and states that qualification judges an app's `auth` case by its declared `auth` block regardless of how #466 is resolved. Both stay open, referenced.
- Q: Are earlier runs kept when a newer run is recorded, or replaced? → A: **Kept, append-only.** A record's runs are history: a newer run is added, never substituted, and the summary is computed from them (latest run by date for "failed in its latest run"; the qualifying run at the current version for Verified). Rewriting a run is allowed only to correct a transcription error, in a commit that says so. This preserves the evidence trail the ledger cites and makes regressions visible in a diff.
- Q: Which summary fields does an operator see when the latest run is a `registry-api` or `dry-run` run rather than a host run? → A: The summary reports the **latest run of any kind** as `assessedAt`/`assessedVersion` plus its environment kind, so the operator sees "assessed 2026-12-15 by registry check" rather than a date that implies a host test. The environment kind is part of the summary and the badge detail.
- Q: Should this feature change any bundle (version bumps, `${HOLA_APP_HOST}` defaults, upgrade metadata)? → A: **No.** Changing a bundle changes what is being qualified and publishes on merge. apps#84 stays blocked on a released Hola (its own gating rule); hazards the audit finds missing are filed as issues against the specific bundle. The only bundle added is the **sample bundle**, which lives in `examples/` (outside `src/`) and is therefore never published to the catalog.

## User Scenarios & Testing *(mandatory)*

Actors: the **operator** choosing apps to install; the **release owner** deciding what is in supported launch scope; the **catalog maintainer** recording results; a **new contributor** packaging an app.

### User Story 1 — The operator can see, before installing, how well an app is known to work (Priority: P1)

Browsing the catalog in the dashboard or the CLI, the operator sees each official app's qualification level — Verified, Community or Experimental — next to it, and can open the detail: the bundle version and platform release it was judged against, the date, the known limitations with their issue links, and a link to the full evidence. An app with no assessment says so. Nothing says "Verified" unless the criteria were met for this version on this platform line.

**Why this priority**: Gate G07 ("each advertised catalog entry meets published qualification status with dated evidence") and G09 ("experimental features and known limitations clearly identified"). Today an operator cannot tell a deeply tested app from one that has never been installed outside its author's machine.

**Independent Test**: Serve a catalog fixture with one app at each level plus one without a record, through the server, the CLI list and the dashboard catalog page. Each shows the right label, date and limitations; the unrecorded app reads "Not assessed"; a Verified record judged on a different platform line reads Community with the invalidation reason.

**Acceptance Scenarios**:

1. **Given** an official app whose record is Experimental with a blocking limitation linked to an issue, **When** the operator views the catalog, **Then** the app is labelled Experimental and the limitation text and issue link are reachable from the label.
2. **Given** an official app whose record says Verified against platform 0.12 and the host runs 0.13, **When** the operator views it, **Then** it is labelled Community and the reason names both release lines.
3. **Given** an app from a custom catalog source whose index claims Verified, **When** the operator views it, **Then** no qualification level is shown for it.
4. **Given** an index entry with an unknown level or malformed qualification, **When** the server reads it, **Then** the qualification is dropped (shown "Not assessed") and the rest of the app entry is unaffected.
5. **Given** the CLI catalog list, **When** it prints apps, **Then** each official app shows its level, and `--json` includes the full qualification object.

---

### User Story 2 — Every advertised app has a dated, truthful qualification record, checked in CI (Priority: P1)

The catalog maintainer opens `qualification/<app>.json` for any of the 22 apps and finds: the level and why, the limitations, the upgrade-hazard audit and backup coverage, and one or more dated runs, each naming the bundle version, digest (or why unknown), platform release, OS, architecture and environment, and giving every case a status from the fixed vocabulary with a reason for anything other than pass. CI refuses a record that claims more than its evidence: Verified without a qualifying real-host run, a non-pass case without a reason, a failed case without a limitation or issue, an Experimental level without a stated reason, a missing record for an advertised app, or a record for an app the catalog does not advertise.

**Why this priority**: Task 26 and its acceptance criterion: "every advertised catalog entry has a dated truthful qualification row, including not applicable, skipped and failed tests".

**Independent Test**: Run the qualification validator against the committed records (passes, 22 records, 0 Verified) and against deliberately broken copies, one per rule; each fails naming the app, run and case.

**Acceptance Scenarios**:

1. **Given** the committed records, **When** the validator runs, **Then** it confirms one record per catalog app, every case of every run has a status, every non-pass status has a reason, and every date is a real calendar date not in the future.
2. **Given** a record set to Verified whose only runs are `registry-api` or have a `not-run` case, **When** the validator runs, **Then** it fails.
3. **Given** a record with a `fail` case and no limitation or issue reference for it, **When** the validator runs, **Then** it fails.
4. **Given** a bundle whose `package.json` version moved past its last verified run, **When** the catalog index is generated, **Then** the app is published as Community with an `invalidated` reason, and the validator warns.
5. **Given** the generated index, **When** it is checked against the catalog schema, **Then** every app carries a `qualification` summary whose level obeys the criteria.

---

### User Story 3 — A qualification run on a real host produces a record that can be committed (Priority: P1)

The maintainer runs `bin/vm-catalog-test` on a disposable VM with a flag asking for qualification output. For every app it tests, it writes one run row in the record format: the cases it exercised (install, ingress, restart persistence, stop, uninstall) with PASS/FAIL/SKIP mapped to the vocabulary, and every case it does not cover marked `not-run` with "not covered by vm-catalog-test". A dry run writes rows whose every case is `not-run` and whose environment says `dry-run`, which can never qualify. The maintainer copies the row into the app's record.

**Why this priority**: The prompt names `bin/vm-catalog-test` as the qualification engine; without a machine-readable row, results are retyped by hand and drift.

**Independent Test**: The harness selftest stubs a sweep (one PASS, one FAIL at verify, one SKIP) and checks the emitted rows validate against the apps schema and carry the right statuses; a dry-run row has no `pass`.

**Acceptance Scenarios**:

1. **Given** an app that passed install, verify and the lifecycle steps, **When** rows are emitted, **Then** install and ingress are `pass`; persistence-restart is `skipped` ("restarted, data not checked") and uninstall-reinstall is `skipped` ("uninstalled; reinstall not exercised"), because the harness does not assert either fully; backup, restore, auth, upgrade, resources and the rest are `not-run` with the reason.
2. **Given** an app that failed at the verify stage, **When** rows are emitted, **Then** install is `pass`, ingress is `fail` with the stage named, and later lifecycle cases are `not-run` ("earlier case failed").
3. **Given** `--dry-run`, **Then** every case is `not-run` and the environment kind is `dry-run`.

---

### User Story 4 — Flagship apps carry deep scenarios with honest results (Priority: P1)

For Gitea, Immich, Paperless-ngx, Mealie, Backrest, Homepage, Dozzle and Omnigraph, the record lists named scenarios beyond the generic matrix — e.g. Immich: upload persists across restart, ML search, the VectorChord Postgres image matches the upstream pin for the same immich-server release, database dump hook runs and restore returns the library; Paperless-ngx: a document dropped in `consume/` is OCR'd and searchable; Backrest: back up another app and restore it; Omnigraph: the private-ingress demo, explicitly conditional on real-tailnet validation (prompt 05). Each scenario has a status, a date and, when not run, the blocker. The Immich lockstep pin is checked mechanically in CI against a pin table that the maintainer updates from upstream's compose for each immich-server release.

**Why this priority**: Task 28. These eight apps are what the launch narrative leans on; "flagship workflows actually pass including stateful backup/restore and consented providers" is the acceptance bar and must not be asserted without runs.

**Independent Test**: Validator checks every flagship record has ≥1 scenario per required area (data persistence, backup/restore, auth or its documented absence, upgrade), and that the Immich lockstep check fails when the compose Postgres image is changed without the pin table.

**Acceptance Scenarios**:

1. **Given** the eight flagship records, **Then** each has scenarios covering persistence, backup and restore, authentication (or why not applicable), and upgrade, each with a status and date.
2. **Given** the Omnigraph private-ingress scenario, **Then** its status is `blocked` naming real-tailnet validation (readiness task 14), and it never counts towards Verified until that is resolved.
3. **Given** Immich's compose Postgres image differs from the pin recorded for its immich-server version, **When** the validator runs, **Then** it fails naming both images.

---

### User Story 5 — A new contributor packages and validates an app from public docs alone (Priority: P2)

A contributor who has never seen the repo follows the contributor quickstart: scaffolds a bundle, reads the manifest/schema reference for each field, runs the validators locally, writes a qualification record at Community level, and works through the review checklist and the upstream-update policy before opening a PR. A sample bundle in the repo shows a complete, valid minimal app; it validates in CI but is never published to the catalog.

**Why this priority**: Task 30 and gate G12. "New contributor can package and validate a sample app using public docs alone."

**Independent Test**: Following only the quickstart's commands from a clean checkout, the sample bundle and its record pass every validator; a CI step runs exactly those commands.

**Acceptance Scenarios**:

1. **Given** a clean checkout, **When** the quickstart commands are run in order, **Then** the sample bundle passes manifest validation and its qualification record passes the qualification validator.
2. **Given** the catalog generator, **When** it runs, **Then** the sample bundle is not in the generated index.
3. **Given** the schema reference, **Then** every top-level manifest property in the schema is documented, checked mechanically so the reference cannot drift.
4. **Given** the review checklist, **Then** it covers image pins, no host ports, data under the app data root, auth mode, backup declaration and per-database hooks, upgrade metadata and the one-way-migration major-bump rule, privileges, multi-instance, platform floor, docs and a qualification record.

---

### User Story 6 — Stale requests and anchor issues are reconciled without losing history (Priority: P2)

The release owner reads one reconciliation table: for each anchor issue, its current state, what in the repos satisfies or does not satisfy it, the original acceptance criteria, the evidence that exists for each criterion, and a proposed disposition (propose close / keep open / blocked on X). No issue is closed or edited by this feature; dispositions are proposals for the owner.

**Why this priority**: Task 30's "reconcile stale app requests" and the prompt's "propose closure only with original acceptance evidence; preserve existing issue history".

**Independent Test**: Every anchor issue appears in the table, and every "propose close" row cites evidence for each of the issue's own acceptance bullets.

**Acceptance Scenarios**:

1. **Given** apps#148, **Then** the table cites the schema property and the two manifests that set it and proposes closure.
2. **Given** apps#25/#27/#28/#33/#34, **Then** each row lists the issue's acceptance bullets and marks which are evidenced; where SSO login or persistence across restart was never recorded, the disposition is "keep open until the qualification run".
3. **Given** the run, **Then** no GitHub issue was closed, relabelled or edited.

### Edge Cases

- **An app is added to the catalog without a record** → validator fails naming it. **A record exists for an app no longer in the catalog** → validator fails (stale record).
- **Registry unreachable during the reachability check** → affected images are `blocked` with the host and error, never `pass` or `fail`.
- **An image host blocked by the environment's network policy** (e.g. `lscr.io` here) → `blocked`, naming the host.
- **A case genuinely does not apply** (auth for an app declaring no auth block; privileges for an app declaring none; upgrade for an app's first version) → `not-applicable` with a reason; never a silent omission.
- **Dates** — a run dated in the future, or not a real date, fails validation.
- **Multiple runs** — runs are append-only history; the latest run by date decides "failed in its latest run"; Verified needs a qualifying run at the current version, wherever it sits.
- **Platform release unknown on the host** (`unknown` running version) → Verified is shown as Community with "platform release unknown".
- **Pre-release channels** — qualification is about the stable version; an RC listed alongside does not inherit it, and the summary names the version it was judged at.
- **A custom catalog that copies the official `qualification` field** → ignored (US1 AS3).

## Requirements *(mandatory)*

### Functional Requirements

**Qualification record and matrix (apps)**

- **FR-001**: The catalog repository MUST hold exactly one qualification record per app listed in the catalog index, and none for any other app (the sample bundle is excluded from both sides).
- **FR-002**: A record MUST carry: app id, criteria version, declared level and its reason, flagship flag, limitations (each with id, summary, severity `blocking` | `degraded` | `informational`, and issue references), an upgrade-hazard audit (datastores bundled, hazards from the H1–H8 taxonomy of hola#284, whether manifest `upgrade` metadata covers them, issues for gaps), backup coverage (database services, which have hooks, gaps), and one or more runs.
- **FR-003**: A run MUST carry: date, bundle version, bundle digest or the reason it is unknown, platform release (or null with reason), OS, architecture, environment kind (`vm` | `local-docker` | `registry-api` | `dry-run` | `desk-review`) with description, the command and harness ref that produced it, and a status for **every** matrix case.
- **FR-004**: The matrix cases MUST be: `anonymous-pull`, `image-pins`, `install`, `ingress`, `auth`, `initialization`, `persistence-restart`, `upgrade`, `uninstall-reinstall`, `backup`, `restore`, `privileges`, `resources`, `architecture`, `documentation`. Statuses MUST be one of `pass`, `fail`, `skipped`, `not-applicable`, `not-run`, `blocked`. Every status other than `pass` MUST have a reason; `fail` MUST name a limitation or an issue.
- **FR-005**: Flagship records (the eight named apps) MUST list scenarios, each with id, title, area (`persistence` | `backup-restore` | `auth` | `upgrade` | `provider` | `ingress` | `other`), status, date and reason when not `pass`; every flagship record MUST cover at least persistence, backup-restore, auth and upgrade. A scenario MAY declare a `dependsOn` readiness task; it MUST stay non-`pass`-countable until that dependency is evidenced.
- **FR-006**: A record MAY declare lockstep pins: for a given primary image tag, the exact companion image that must accompany it. CI MUST fail when the compose file's companion image differs from the pin recorded for its primary image, or when the primary image has no pin recorded.

**Levels and invalidation**

- **FR-007**: Levels MUST be `verified`, `community`, `experimental`, defined as in Clarifications, and MUST be independent of release channels: no level is inferred from a channel and no channel from a level.
- **FR-008**: CI MUST reject: `verified` without a qualifying run (environment `vm`, bundle digest present, platform release, OS and architecture present, every case `pass`/`not-applicable`, every flagship scenario `pass`); `verified` when the latest run has a `fail`; `verified` or `community` with a `blocking` limitation; `experimental` with no limitation and no failed case to justify it; a `fail` case or scenario not reflected in a limitation or issue.
- **FR-009**: The generated catalog index MUST carry, per app, a `qualification` summary: level, criteria version, assessed bundle version, assessed date and the environment kind of the latest run, platform release, limitations (summary, severity, issue URLs), evidence URL, and `invalidated` when a declared level was lowered. The generator MUST publish `community` with an `invalidated` reason when a declared `verified` was judged at a version other than the current stable version.
- **FR-010**: The platform MUST lower a displayed `verified` to `community`, with a reason, when the summary's platform release line (major.minor) differs from the running host's, when the host's version is unknown, or when the summary lacks its date, version or platform. It MUST never raise a level.
- **FR-011**: The platform MUST show qualification only for apps from the official first-party catalog source; for other sources it MUST omit it.
- **FR-012**: Qualification MUST be display-only: no install, update, promote or other lifecycle decision may read it.

**Automated evidence this environment can produce (apps)**

- **FR-013**: A registry-reachability check MUST resolve, anonymously, the bundle reference and every compose image manifest of every app, record the published architectures, and verify image pin form (`tag@sha256:<64 hex>`). It MUST report `blocked` (never `pass`/`fail`) for a registry it cannot reach, naming the host. Its results MUST be recordable as a `registry-api` run.

**VM harness (hola)**

- **FR-014**: `bin/vm-catalog-test` MUST accept an option to write one qualification run row per tested app in the record format, mapping exercised stages to cases and marking every unexercised case `not-run` with the reason. In dry-run mode every case MUST be `not-run` with environment `dry-run`. The harness selftests MUST cover the mapping.

**Surfaces (hola)**

- **FR-015**: The shared types MUST define the qualification summary and a pure function that coerces a raw index value (dropping unknown or malformed input) and computes the displayed level for a running platform version.
- **FR-016**: The catalog API and SDK MUST carry the coerced qualification on catalog apps; the CLI catalog list MUST show each official app's level and `--json` MUST include the object; the dashboard MUST show it through exactly one self-contained component with a single call site on the catalog page, accessible by keyboard, that reveals date, assessed version, platform, limitations with links, and evidence link. "Verified" MUST NOT appear for any other level.

**Contributor experience (apps)**

- **FR-017**: The catalog repository MUST provide a contributor quickstart, a manifest/schema reference covering every top-level schema property (mechanically checked), a review checklist, a release and upstream-update policy (bundle versioning, Renovate notify-only, one-way migrations as bundle majors, lockstep pins, invalidation of qualification on bump), the qualification criteria, and a sample bundle that validates and is excluded from the published index.
- **FR-018**: CI MUST run the qualification validator, its selftest, and the sample-bundle validation on every PR, and MUST check that the upstream-update policy's Renovate settings are notify-only (dashboard approval on, no automerge).
- **FR-019**: The README's app table MUST list every app in the catalog index (checked mechanically).

**Reconciliation and ledger**

- **FR-020**: A reconciliation record MUST cover every anchor issue with state, acceptance criteria, evidence per criterion, and proposed disposition. No issue may be closed, edited or relabelled.
- **FR-021**: Readiness ledger tasks 26, 27, 28 and 30 MUST carry this feature's evidence and every blocker (no VM, no Docker daemon, no tailnet, registry hosts blocked, apps PR unmerged). None may be `Verified`.
- **FR-022**: Deferred work (bundle changes the audit finds, the #466 and #547 decisions, real runs) MUST become GitHub issues after a duplicate search, never inline TODOs.

### Key Entities

- **Qualification record** — per app; declared level, limitations, upgrade audit, backup coverage, scenarios (flagship), lockstep pins, runs.
- **Run** — one dated execution or review against one bundle version/platform/OS/arch in one environment; a status per case.
- **Case** — one of the fifteen matrix columns; status + reason + evidence links.
- **Limitation** — a known defect or gap, severity-graded, linked to issues; drives Experimental.
- **Qualification summary** — the per-app projection published in the catalog index and served by the platform; what operators see.
- **Reconciliation entry** — one per anchor issue; proposal only.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 22 of 22 advertised official apps have a qualification record with at least one dated run in which all 15 cases carry a status; 0 cases are blank.
- **SC-002**: 0 apps are Verified at the end of this feature, and every one of the deliberately broken records in the validator selftest (at least one per FR-008 rule) is rejected.
- **SC-003**: An operator can tell an app's level and its known limitations from the catalog list in one step (CLI list line, dashboard card) and reach its evidence in two.
- **SC-004**: Following only the contributor quickstart, the sample bundle validates on the first attempt in CI.
- **SC-005**: 12 of 12 anchor issues appear in the reconciliation record with a proposed disposition; 0 issues are closed by this feature.
- **SC-006**: Every case that needs real infrastructure is recorded `not-run` or `blocked` with a date and a named prerequisite; ledger tasks 26/27/28/30 each list the blocker.

## Dependencies

- **hola #677 (issue sweep, stacked, not in base)** — the manifest-agreement check (#642) guards the manifest schema; this feature deliberately adds nothing to the manifest so it does not interact. The deployment Permissions tab (#662) is where "consented providers" scenarios (Backrest, Dozzle) are observed during a real run.
- **Readiness tasks 01–05 (specs 012–015)** — the final matrix must be executed on a candidate containing them; Omnigraph's private-ingress scenario depends on task 14 (real tailnet).
- **Prompt 06 (spec 016, in parallel)** — owns dashboard navigation, states and layout. Interface provided to 06: `QualificationBadge` (props: the served `CatalogApp.qualification`, optional `compact`), and the `CatalogApp.qualification` field on the API/SDK. 06 renders qualification nowhere except through this component. 017 changes the catalog page only at one call site.
- **spec 011** — ledger format, harness, evidence conventions.

## Assumptions

- The official catalog source is the one whose trust label is first-party (`trust: 'verified'` on the wire — a provenance label, not a qualification).
- Real qualification runs will be performed later by the owner on disposable infrastructure; this feature provides the format, the tooling and the honest initial state.
- The fifteen cases and the three levels are versioned by `criteriaVersion: 1`; changing them later bumps the version and re-opens every record.
- Network access in the authoring environment reaches `ghcr.io` and Docker Hub but not `lscr.io`; images on blocked hosts are recorded `blocked`.
