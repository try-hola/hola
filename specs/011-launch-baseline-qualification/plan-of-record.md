# Plan of Record (verbatim extract) — inputs for the ledger catalogue

Source: Notion "Hola — Before We Announce: Vision & Release Readiness"
(https://app.notion.com/p/434acfdc54e8816a8922ea9da6d28a1c), reviewed 2026-12-12, copied 2026-12-14.
`packages/release/src/ledger/types.ts` `CATALOGUE` is built from this file. Titles are verbatim.
Anchors are written `hola#N` / `apps#N`.

## Tasks

### Security and trust (P0) — group `security-trust`
- 01 — Isolate app networks and platform services; direct app-to-app and auth database access denied unless explicitly authorized; preserve ingress, scoped provider APIs and migration safety. [hola#480]
- 02 — Replace privileged-container warning with declared, narrowly scoped operator consent; Gitea runner and Running Man need explicit policy or safe alternatives. [hola#522]
- 03 — Review, grant and revoke provider privileges at install/upgrade/runtime; no silent Backrest loss or privilege gain; reconcile legacy grants. [hola#531, hola#500]
- 04 — Close secret exposure through app-visible .hola/env.json, backups, logs, non-admin API and admin-key cookies; opaque revocable server sessions; redaction. [hola#478, hola#525, hola#438]
- 05 — Sign CLI, Compose archives, platform images and official catalog OCI bundles; publish checksums, SBOMs, provenance, image scans and visible verification verdicts; define custom vs official trust. [hola#527, hola#528, hola#552, hola#551]
- 06 — Revalidate all 16 September findings against release candidate; real-host negative tests, no unresolved high-impact risks. []

### Reliability and release (P0) — group `reliability-release`
- 07 — Refuse unavailable versions before activation; qualify migration waypoints, required snapshots and data-aware rollback. [hola#562, hola#284, apps#45]
- 08 — Coordinate backup prepare/finalize with lifecycle locks; immutable release targets; atomic provider restore with original retained on failure. [hola#539, hola#540, hola#538]
- 09 — Reconcile interrupted deployment state with Docker at startup; actionable retry/recovery, host reboot behavior. [hola#542, apps#134]
- 10 — Handle full disk, pull hangs, bounded cancellation, queue recovery, storage preflight and safe retention. [hola#573, hola#413]
- 11 — Demonstrate full replacement-host recovery of app data, state, secrets and authentication; solve/document backup provider bootstrap. [hola#499]
- 12 — Enforce per-bundle version platform compatibility via minHolaVersion; unknown required capabilities fail closed, optional extras documented. [hola#417]
- 13 — Gate release on real-Docker, browser, bootstrap, update and recovery tests; eliminate flakes. [hola#244, hola#543, hola#532]
- 14 — Validate real-tailnet V1–V10 plus SC-001/009, or explicitly mark experimental and exclude from supported claims. [hola#593]
- 15 — Select and qualify a stable-channel public beta release; pin documented installs to tested artifacts and publish notes, rollback instructions and known limits. []

### First-time user experience (P1) — group `first-time-ux`
- 16 — Guided first install with up-front Docker, DNS/TLS, resource and port checks. []
- 17 — Validate LAN-only installation with trusted TLS and SSO, no public IP/port-forward requirement. [hola#452]
- 18 — CLI usability sweep: stale catalog, refresh, credentials hangs, missing logs and job error, noninteractive uninstall, correct credentials hints. [hola#614, hola#615, hola#616, hola#617, hola#618, hola#619, hola#620]
- 19 — Dashboard navigation, states, accessibility, mobile, job progress, destructive confirmations. []
- 20 — Correct named instance/hostname resolution and schema/CLI multi-instance consistency. [hola#624, hola#453, apps#148]
- 21 — Hola-branded Authentik sign-in, understandable SSO modes and recovery. [hola#408]
- 22 — Add doctor/diagnostic export with secrets removed, actionable errors. []
- 23 — Consolidated operational visibility: failed jobs, app health, backup coverage, certificates and updates. []
- 24 — Traefik dashboard opt-in, base-domain landing, resource defaults. [hola#546, hola#603]
- 25 — Qualify large uploads and safe scoped timeout/body settings. [hola#623]

### Catalog (P1) — group `catalog`
- 26 — Qualify each of the 22 official catalog entries: anonymous pulls, install, ingress, auth, persistence, updates, backup/restore, privileges, resources, architecture and docs; record not applicable and not tested explicitly. []
- 27 — Define qualification status Verified / Community / Experimental independent of stable/RC/beta version channels; never label untested apps verified. []
- 28 — Flagship deep qualification: Gitea, Immich, Paperless-ngx, Mealie, Backrest, Homepage, Dozzle, Omnigraph; keep Omnigraph private-ingress demo contingent on real-tailnet validation. []
- 29 — Harden publishing: protected main with catalog regeneration exception, SHA-pinned actions, immutable release versions, public GHCR visibility, signed bundles; Renovate notify-only. []
- 30 — Reconcile stale app requests and build contributor packaging tutorial, manifest/schema reference, update and review checklist. [apps#25, apps#27, apps#28, apps#33, apps#34]

### Documentation and governance (P1) — group `docs-governance`
- 31 — Reconcile README, operations, architecture, PRD, ADR statuses and Notion against actual release; distinguish manual platform backup from provider restore, native/forward-auth/LDAP coverage and experimental features. []
- 32 — Tested public quickstart independent of maintainer knowledge. []
- 33 — Supported host OS, CPU architecture, Docker/Compose, RAM, disk, DNS/TLS matrix; distinguish tested from theoretical. []
- 34 — Operator handbook: install, update, backup, restore, migrate, credential rotation, troubleshoot, uninstall. []
- 35 — Security model: trusted operator, Docker socket, app isolation, grants, trust policy, exposure and authentication limits. []
- 36 — Extension docs: OCI bundles, manifests, capability contracts, custom catalogs, CLI/SDK/API, only existing MCP capabilities. []
- 37 — Release, support, security maintenance, changelog, prerelease and breaking-change policies. []
- 38 — Run Hangar governance checks across both repos; verify protected main, code review, dependency/secret scanning, private disclosure, CODEOWNERS, community policies. [hola#375]
- 39 — Public content audit incl. history, logs, images and examples; redact secrets/private infrastructure details, rotate any confirmed exposed credentials, escalate destructive history rewrite for approval. []

### Marketing and community (P1) — group `marketing-community`
- 40 — Refresh positioning around consolidated and integrated home lab rather than a Compose wrapper; update September announcement. []
- 41 — Finish minimal public website with release-specific install CTA, features, documentation, GitHub links and catalog preview generated from official catalog. []
- 42 — Create sanitized current screenshots, architecture diagram, short install GIF, 2–3 minute workflow demo, social assets and announcement copy. []
- 43 — Prepare article series: introduction, one front door, capability contracts, upgrade safety, agents/private MCP (conditional), app contribution. []
- 44 — Establish GitHub Discussions or a documented community channel, support and moderation workflow; defer Discord until demand. []
- 45 — Invitation-only preview with about 5–10 users across hardware/experience; observe unaided installation, collect feedback, fix blockers, requalify before announcing. []

## Gates (title verbatim) and contributing tasks
The plan of record does not map tasks to gates. This mapping is spec 011's initial proposal. It is recorded in the ledger, and the owner may revise it.

| Gate | Title | Tasks |
|---|---|---|
| G01 | An unfamiliar user installs Hola from public instructions and opens their first app without help. | 16, 17, 32, 45 |
| G02 | Designated release passes real-host Docker, browser, bootstrap/update and recovery qualification; exact build pinned. | 13, 15 |
| G03 | No unresolved critical/high-impact security or data-loss issues in supported configurations. | 01, 02, 03, 04, 06, 07, 08, 10 |
| G04 | App/control-plane boundaries and privilege grants validated with positive and negative tests. | 01, 02, 03 |
| G05 | Official release artifacts and bundles have verifiable provenance; tampering refused according to documented policy. | 05, 29 |
| G06 | Replacement-host disaster recovery demonstrated, including backup provider and SSO/secret handling. | 11 |
| G07 | Each advertised catalog entry meets published qualification status with dated evidence. | 26, 27, 28 |
| G08 | Authentication, upgrades, rollback and uninstall work as documented, including interruption/failure. | 07, 09, 12, 21 |
| G09 | Experimental/unsupported features and known limitations are clearly identified. | 14, 27, 31, 33 |
| G10 | External preview users have successfully installed and operated Hola; critical feedback resolved and retested. | 45 |
| G11 | Website, release, README, catalog and announcement describe the same qualified product. | 31, 40, 41, 42 |
| G12 | Support, contribution and private vulnerability reporting are ready. | 30, 34, 35, 36, 37, 38, 39, 44 |

Tasks not listed under any gate above (18, 19, 20, 22, 23, 24, 25, 43) carry `gates: []`. They are P1 polish that the plan of record does not tie to a gate.

## Dependency-ordered delivery (batch table, verbatim)

| Batch | Workstream | Task IDs | Dependencies |
|---|---|---|---|
| 1 | Launch baseline and qualification harness | 13, 15 planning, 38 verification | None |
| 2 | Network and privilege boundaries | 01–04 | 1 |
| 3 | Artifact trust and publishing | 05, 29, 38 | 1; align with 2 for trust policy |
| 4 | Safe lifecycle and host recovery | 07–11 | 1; coordinate interface changes with 2 |
| 5 | Compatibility and ingress qualification | 12, 14, 20, 25 | 1; final isolation tests after 2 |
| 6 | First-run and operational UX | 16–19, 21–24 | 1; final integration after 2, 4, 5 |
| 7 | Catalog qualification and contribution | 26–28, 30 | 1; execute final matrix after 2–5 |
| 8 | Docs, governance and final security regression | 06, 31–39 | Start after 1; sign-off after 2–7 |
| 9 | Site, announcement and community | 40–44 | Start after 1; finalize claims after 7–8 |
| 10 | Preview, release and go/no-go | 15, 45, all gates | 2–9; owner authorization to publish |

Ownership rule (data-model.md §1): the first listed batch owns a task, and later listings are contributors. Task 15 is owned by 01 with contributor 10. Task 38 is owned by 01 with contributors 03 and 08. Task 06 is owned by 08. Batch 10's "all gates" makes prompt 10 a contributor on no task. It owns the gate sign-off, which is recorded as a ledger note, not as `owningPrompt`.
