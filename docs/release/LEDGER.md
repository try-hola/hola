# Release readiness ledger

> Generated from `docs/release/ledger.json` - do not edit. Regenerate with `bun run --cwd packages/release ledger render`.

Plan of record: https://app.notion.com/p/434acfdc54e8816a8922ea9da6d28a1c (reviewed 2026-12-12).

## Summary

| Status | Tasks | Gates |
| --- | --- | --- |
| Not started | 2 | 10 |
| In progress | 22 | 2 |
| In review | 21 | 0 |
| Verified | 0 | 0 |
| Deferred | 0 | 0 |

## P0 tasks

### Security and trust

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | Isolate app networks and platform services; direct app-to-app and auth database access denied unless explicitly authorized; preserve ingress, scoped provider APIs and migration safety. | TBD | In review | 02 | G03, G04 | [hola#480](https://github.com/try-hola/hola/issues/480) | 2 | 4 |
| 02 | Replace privileged-container warning with declared, narrowly scoped operator consent; Gitea runner and Running Man need explicit policy or safe alternatives. | TBD | In review | 02 | G03, G04 | [hola#522](https://github.com/try-hola/hola/issues/522) | 1 | 3 |
| 03 | Review, grant and revoke provider privileges at install/upgrade/runtime; no silent Backrest loss or privilege gain; reconcile legacy grants. | TBD | In review | 02 | G03, G04 | [hola#531](https://github.com/try-hola/hola/issues/531), [hola#500](https://github.com/try-hola/hola/issues/500) | 1 | 2 |
| 04 | Close secret exposure through app-visible .hola/env.json, backups, logs, non-admin API and admin-key cookies; opaque revocable server sessions; redaction. | TBD | In review | 02 | G03 | [hola#478](https://github.com/try-hola/hola/issues/478), [hola#525](https://github.com/try-hola/hola/issues/525), [hola#438](https://github.com/try-hola/hola/issues/438) | 1 | 5 |
| 05 | Sign CLI, Compose archives, platform images and official catalog OCI bundles; publish checksums, SBOMs, provenance, image scans and visible verification verdicts; define custom vs official trust. | TBD | In progress | 03 | G05 | [hola#527](https://github.com/try-hola/hola/issues/527), [hola#528](https://github.com/try-hola/hola/issues/528), [hola#552](https://github.com/try-hola/hola/issues/552), [hola#551](https://github.com/try-hola/hola/issues/551) | 5 | 4 |
| 06 | Revalidate all 16 September findings against release candidate; real-host negative tests, no unresolved high-impact risks. | TBD | In review | 08 | G03 | [hola#691](https://github.com/try-hola/hola/issues/691), [hola#536](https://github.com/try-hola/hola/issues/536), [hola#549](https://github.com/try-hola/hola/issues/549), [hola#551](https://github.com/try-hola/hola/issues/551), [hola#552](https://github.com/try-hola/hola/issues/552), [hola#534](https://github.com/try-hola/hola/issues/534), [hola#535](https://github.com/try-hola/hola/issues/535) | 1 | 2 |

### Reliability and release

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 07 | Refuse unavailable versions before activation; qualify migration waypoints, required snapshots and data-aware rollback. | TBD | In progress | 04 | G03, G08 | [hola#562](https://github.com/try-hola/hola/issues/562), [hola#284](https://github.com/try-hola/hola/issues/284), [apps#45](https://github.com/try-hola/apps/issues/45) | 2 | 3 |
| 08 | Coordinate backup prepare/finalize with lifecycle locks; immutable release targets; atomic provider restore with original retained on failure. | TBD | In progress | 04 | G03 | [hola#539](https://github.com/try-hola/hola/issues/539), [hola#540](https://github.com/try-hola/hola/issues/540), [hola#538](https://github.com/try-hola/hola/issues/538) | 2 | 3 |
| 09 | Reconcile interrupted deployment state with Docker at startup; actionable retry/recovery, host reboot behavior. | TBD | In progress | 04 | G08 | [hola#542](https://github.com/try-hola/hola/issues/542), [apps#134](https://github.com/try-hola/apps/issues/134) | 2 | 2 |
| 10 | Handle full disk, pull hangs, bounded cancellation, queue recovery, storage preflight and safe retention. | TBD | In progress | 04 | G03 | [hola#573](https://github.com/try-hola/hola/issues/573), [hola#413](https://github.com/try-hola/hola/issues/413) | 2 | 3 |
| 11 | Demonstrate full replacement-host recovery of app data, state, secrets and authentication; solve/document backup provider bootstrap. | TBD | In progress | 04 | G06 | [hola#499](https://github.com/try-hola/hola/issues/499) | 1 | 3 |
| 12 | Enforce per-bundle version platform compatibility via minHolaVersion; unknown required capabilities fail closed, optional extras documented. | TBD | In progress | 05 | G08 | [hola#417](https://github.com/try-hola/hola/issues/417) | 3 | 3 |
| 13 | Gate release on real-Docker, browser, bootstrap, update and recovery tests; eliminate flakes. | TBD | In progress | 01 | G02 | [hola#244](https://github.com/try-hola/hola/issues/244), [hola#543](https://github.com/try-hola/hola/issues/543), [hola#532](https://github.com/try-hola/hola/issues/532), [hola#634](https://github.com/try-hola/hola/issues/634), [hola#635](https://github.com/try-hola/hola/issues/635) | 4 | 4 |
| 14 | Validate real-tailnet V1–V10 plus SC-001/009, or explicitly mark experimental and exclude from supported claims. | TBD | In progress | 05 | G09 | [hola#593](https://github.com/try-hola/hola/issues/593) | 1 | 1 |
| 15 | Select and qualify a stable-channel public beta release; pin documented installs to tested artifacts and publish notes, rollback instructions and known limits. | TBD | In progress | 01 | G02 | - | 1 | 1 |

## P1 tasks

### First-time user experience

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 16 | Guided first install with up-front Docker, DNS/TLS, resource and port checks. | TBD | In review | 06 | G01 | [hola#681](https://github.com/try-hola/hola/issues/681), [hola#684](https://github.com/try-hola/hola/issues/684) | 3 | 2 |
| 17 | Validate LAN-only installation with trusted TLS and SSO, no public IP/port-forward requirement. | TBD | In review | 06 | G01 | [hola#452](https://github.com/try-hola/hola/issues/452), [hola#681](https://github.com/try-hola/hola/issues/681) | 3 | 1 |
| 18 | CLI usability sweep: stale catalog, refresh, credentials hangs, missing logs and job error, noninteractive uninstall, correct credentials hints. | TBD | In review | 06 | - | [hola#614](https://github.com/try-hola/hola/issues/614), [hola#615](https://github.com/try-hola/hola/issues/615), [hola#616](https://github.com/try-hola/hola/issues/616), [hola#617](https://github.com/try-hola/hola/issues/617), [hola#618](https://github.com/try-hola/hola/issues/618), [hola#619](https://github.com/try-hola/hola/issues/619), [hola#620](https://github.com/try-hola/hola/issues/620), [hola#681](https://github.com/try-hola/hola/issues/681) | 2 | 1 |
| 19 | Dashboard navigation, states, accessibility, mobile, job progress, destructive confirmations. | TBD | In progress | 06 | - | [hola#682](https://github.com/try-hola/hola/issues/682), [hola#673](https://github.com/try-hola/hola/issues/673), [hola#681](https://github.com/try-hola/hola/issues/681) | 3 | 2 |
| 20 | Correct named instance/hostname resolution and schema/CLI multi-instance consistency. | TBD | In progress | 05 | - | [hola#624](https://github.com/try-hola/hola/issues/624), [hola#453](https://github.com/try-hola/hola/issues/453), [apps#148](https://github.com/try-hola/apps/issues/148) | 2 | 1 |
| 21 | Hola-branded Authentik sign-in, understandable SSO modes and recovery. | TBD | In progress | 06 | G08 | [hola#408](https://github.com/try-hola/hola/issues/408) | 2 | 1 |
| 22 | Add doctor/diagnostic export with secrets removed, actionable errors. | TBD | In review | 06 | - | [hola#681](https://github.com/try-hola/hola/issues/681) | 3 | 1 |
| 23 | Consolidated operational visibility: failed jobs, app health, backup coverage, certificates and updates. | TBD | In progress | 06 | - | [hola#683](https://github.com/try-hola/hola/issues/683), [hola#681](https://github.com/try-hola/hola/issues/681) | 2 | 2 |
| 24 | Traefik dashboard opt-in, base-domain landing, resource defaults. | TBD | In review | 06 | - | [hola#546](https://github.com/try-hola/hola/issues/546), [hola#603](https://github.com/try-hola/hola/issues/603), [hola#681](https://github.com/try-hola/hola/issues/681) | 3 | 1 |
| 25 | Qualify large uploads and safe scoped timeout/body settings. | TBD | In progress | 05 | - | [hola#623](https://github.com/try-hola/hola/issues/623) | 1 | 2 |

### Catalog

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 26 | Qualify each of the 22 official catalog entries: anonymous pulls, install, ingress, auth, persistence, updates, backup/restore, privileges, resources, architecture and docs; record not applicable and not tested explicitly. | TBD | In progress | 07 | G07 | - | 3 | 4 |
| 27 | Define qualification status Verified / Community / Experimental independent of stable/RC/beta version channels; never label untested apps verified. | TBD | In progress | 07 | G07, G09 | - | 2 | 2 |
| 28 | Flagship deep qualification: Gitea, Immich, Paperless-ngx, Mealie, Backrest, Homepage, Dozzle, Omnigraph; keep Omnigraph private-ingress demo contingent on real-tailnet validation. | TBD | In progress | 07 | G07 | - | 1 | 3 |
| 29 | Harden publishing: protected main with catalog regeneration exception, SHA-pinned actions, immutable release versions, public GHCR visibility, signed bundles; Renovate notify-only. | TBD | In progress | 03 | G05 | - | 4 | 3 |
| 30 | Reconcile stale app requests and build contributor packaging tutorial, manifest/schema reference, update and review checklist. | TBD | In progress | 07 | G12 | [apps#25](https://github.com/try-hola/apps/issues/25), [apps#27](https://github.com/try-hola/apps/issues/27), [apps#28](https://github.com/try-hola/apps/issues/28), [apps#33](https://github.com/try-hola/apps/issues/33), [apps#34](https://github.com/try-hola/apps/issues/34) | 2 | 2 |

### Documentation and governance

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 31 | Reconcile README, operations, architecture, PRD, ADR statuses and Notion against actual release; distinguish manual platform backup from provider restore, native/forward-auth/LDAP coverage and experimental features. | TBD | In review | 08 | G09, G11 | - | 1 | 2 |
| 32 | Tested public quickstart independent of maintainer knowledge. | TBD | In review | 08 | G01 | [hola#692](https://github.com/try-hola/hola/issues/692), [hola#695](https://github.com/try-hola/hola/issues/695) | 1 | 2 |
| 33 | Supported host OS, CPU architecture, Docker/Compose, RAM, disk, DNS/TLS matrix; distinguish tested from theoretical. | TBD | In review | 08 | G09 | - | 1 | 1 |
| 34 | Operator handbook: install, update, backup, restore, migrate, credential rotation, troubleshoot, uninstall. | TBD | In review | 08 | G12 | [hola#693](https://github.com/try-hola/hola/issues/693) | 1 | 2 |
| 35 | Security model: trusted operator, Docker socket, app isolation, grants, trust policy, exposure and authentication limits. | TBD | In review | 08 | G12 | - | 1 | 2 |
| 36 | Extension docs: OCI bundles, manifests, capability contracts, custom catalogs, CLI/SDK/API, only existing MCP capabilities. | TBD | In review | 08 | G12 | - | 1 | 1 |
| 37 | Release, support, security maintenance, changelog, prerelease and breaking-change policies. | TBD | In review | 08 | G12 | - | 1 | 2 |
| 38 | Run Hangar governance checks across both repos; verify protected main, code review, dependency/secret scanning, private disclosure, CODEOWNERS, community policies. | TBD | In progress | 01 | G12 | [hola#375](https://github.com/try-hola/hola/issues/375) | 3 | 24 |
| 39 | Public content audit incl. history, logs, images and examples; redact secrets/private infrastructure details, rotate any confirmed exposed credentials, escalate destructive history rewrite for approval. | TBD | In review | 08 | G12 | [hola#694](https://github.com/try-hola/hola/issues/694) | 1 | 2 |

### Marketing and community

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 40 | Refresh positioning around consolidated and integrated home lab rather than a Compose wrapper; update September announcement. | TBD | In review | 09 | G11 | - | 2 | 2 |
| 41 | Finish minimal public website with release-specific install CTA, features, documentation, GitHub links and catalog preview generated from official catalog. | TBD | Not started | 09 | G11 | - | 0 | 0 |
| 42 | Create sanitized current screenshots, architecture diagram, short install GIF, 2–3 minute workflow demo, social assets and announcement copy. | TBD | In progress | 09 | G11 | [hola#698](https://github.com/try-hola/hola/issues/698) | 4 | 3 |
| 43 | Prepare article series: introduction, one front door, capability contracts, upgrade safety, agents/private MCP (conditional), app contribution. | TBD | In review | 09 | - | [hola#593](https://github.com/try-hola/hola/issues/593) | 1 | 2 |
| 44 | Establish GitHub Discussions or a documented community channel, support and moderation workflow; defer Discord until demand. | TBD | In review | 09 | G12 | [hola#375](https://github.com/try-hola/hola/issues/375), [hola#699](https://github.com/try-hola/hola/issues/699) | 2 | 2 |
| 45 | Invitation-only preview with about 5–10 users across hardware/experience; observe unaided installation, collect feedback, fix blockers, requalify before announcing. | TBD | Not started | 10 | G01, G10 | - | 0 | 0 |

## Gates

| Gate | Title | Status | Tasks | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- |
| G01 | An unfamiliar user installs Hola from public instructions and opens their first app without help. | Not started | 16, 17, 32, 45 | 0 | 0 |
| G02 | Designated release passes real-host Docker, browser, bootstrap/update and recovery qualification; exact build pinned. | In progress | 13, 15 | 1 | 5 |
| G03 | No unresolved critical/high-impact security or data-loss issues in supported configurations. | Not started | 01, 02, 03, 04, 06, 07, 08, 10 | 0 | 0 |
| G04 | App/control-plane boundaries and privilege grants validated with positive and negative tests. | Not started | 01, 02, 03 | 0 | 0 |
| G05 | Official release artifacts and bundles have verifiable provenance; tampering refused according to documented policy. | Not started | 05, 29 | 0 | 0 |
| G06 | Replacement-host disaster recovery demonstrated, including backup provider and SSO/secret handling. | Not started | 11 | 0 | 0 |
| G07 | Each advertised catalog entry meets published qualification status with dated evidence. | Not started | 26, 27, 28 | 0 | 0 |
| G08 | Authentication, upgrades, rollback and uninstall work as documented, including interruption/failure. | Not started | 07, 09, 12, 21 | 0 | 0 |
| G09 | Experimental/unsupported features and known limitations are clearly identified. | Not started | 14, 27, 31, 33 | 0 | 0 |
| G10 | External preview users have successfully installed and operated Hola; critical feedback resolved and retested. | Not started | 45 | 0 | 0 |
| G11 | Website, release, README, catalog and announcement describe the same qualified product. | Not started | 31, 40, 41, 42 | 0 | 0 |
| G12 | Support, contribution and private vulnerability reporting are ready. | In progress | 30, 34, 35, 36, 37, 38, 39, 44 | 1 | 19 |

## Evidence and blockers

#### Task 01: Isolate app networks and platform services; direct app-to-app and auth database access denied unless explicitly authorized; preserve ingress, scoped provider APIs and migration safety.

- Notes: Spec 012 US1. PR stacked on 011. Per-app networks, Traefik/hola-server/Authentik attached per app, identity DB on internal network, HOLA_APP_NETWORK_ISOLATION=legacy rollback.
- Evidence `pass` (pass 2995, fail 0, skip 6) at `04519ed` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green on branch 012-app-isolation-grants: server 2093 pass / 0 fail, web 430 passed, cli 420 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities. Task tests: compose-network/platform-attachment/compose-validate unit tests, isolation migration tests (packages/server/src/__tests__)
- Evidence `blocked` at `04519ed` on 2026-12-15: `bun --cwd packages/server test src/__tests__/integration/app-network-isolation.it.ts` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - NOT RUN: Docker-gated real-network test (cross-app denial, identity-DB denial, ingress, contract channel, re-attach, detach); no Docker daemon here.
- Blocker (open) since 2026-12-15: Docker-gated app-network-isolation.it.ts (8 cases) not run: no Docker daemon in the implementing environment Removable by: A CI or host run with Docker executing the integration suite
- Blocker (open) since 2026-12-15: Real-host migration enforce <-> legacy and rollback not exercised Removable by: bin/vm-qualify run on a Proxmox host against a candidate built from this branch
- Blocker (open) since 2026-12-15: ADR 0008 is Proposed and the Principle I constitution amendment is drafted, not applied Removable by: Owner ratification of ADR 0008 and specs/012-app-isolation-grants/constitution-amendment.md
- Blocker (open) since 2026-12-15: Deferred hardening: path-scoped contract channel (hola#660); spec 002 MCP must use a declared attachment (hola#661) Removable by: Those issues closed or explicitly deferred by the owner

#### Task 02: Replace privileged-container warning with declared, narrowly scoped operator consent; Gitea runner and Running Man need explicit policy or safe alternatives.

- Notes: Spec 012 US2. privileged is a declared, consented per-service grant; undeclared refused, unconsented refused, missing grant at materialize composes down.
- Evidence `pass` (pass 2995, fail 0, skip 6) at `04519ed` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green on branch 012-app-isolation-grants: server 2093 pass / 0 fail, web 430 passed, cli 420 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities. Task tests: deployments/grant-model.test.ts (14), compose-validate privileged cases, InstallWizard.elevated.test.tsx
- Blocker (open) since 2026-12-15: Catalog manifests declaring privileged services (gitea 3.0.1, running-man 0.1.5) not yet published Removable by: Merge of the try-hola/apps 012-app-isolation-grants PR and the catalog publish workflow
- Blocker (open) since 2026-12-15: Real-host migration enforce <-> legacy and rollback not exercised Removable by: bin/vm-qualify run on a Proxmox host against a candidate built from this branch
- Blocker (open) since 2026-12-15: Gitea runner and Running Man still need privileged (consented, not removed): hola#657 Removable by: Safer runtime found or documented per hola#657

#### Task 03: Review, grant and revoke provider privileges at install/upgrade/runtime; no silent Backrest loss or privilege gain; reconcile legacy grants.

- Notes: Spec 012 US3. Upgrade grant delta with 409 GRANT_CONSENT_REQUIRED, grant/revoke endpoints with restart, append-only grantHistory, legacy grants decay on release change.
- Evidence `pass` (pass 2995, fail 0, skip 6) at `04519ed` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green on branch 012-app-isolation-grants: server 2093 pass / 0 fail, web 430 passed, cli 420 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities. Task tests: deployments/grant-lifecycle.test.ts (9), auth/credential-boundaries.test.ts grant-capability cases, cli grants.test.ts (6), DeploymentDetail upgrade-grants test
- Blocker (open) since 2026-12-15: Real-host migration enforce <-> legacy and rollback not exercised Removable by: bin/vm-qualify run on a Proxmox host against a candidate built from this branch
- Blocker (open) since 2026-12-15: Dashboard grants panel (revoke / grant / history) deferred: hola#662; API, SDK and CLI ship it Removable by: hola#662 closed

#### Task 04: Close secret exposure through app-visible .hola/env.json, backups, logs, non-admin API and admin-key cookies; opaque revocable server sessions; redaction.

- Notes: Spec 012 US4. Opaque revocable sessions (existing sessions logged out once on upgrade), login throttle, log redaction by value, non-admin authz sweep, #438 discovery documented, #648 draft PATCH allowlist.
- Evidence `pass` (pass 2995, fail 0, skip 6) at `04519ed` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green on branch 012-app-isolation-grants: server 2093 pass / 0 fail, web 430 passed, cli 420 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities. Task tests: auth sessions/login-limit/redaction tests, auth/credential-boundaries.test.ts (21), drafts/read-only-fields.test.ts (3)
- Blocker (open) since 2026-12-15: env.json is plaintext at rest (location and 0600 documented): hola#656 needs spec 014 key custody Removable by: hola#656 closed
- Blocker (open) since 2026-12-15: Snapshot archives embedding env.json not yet 0600: hola#659 (spec 014 owns snapshot-fs.ts) Removable by: hola#659 closed by spec 014
- Blocker (open) since 2026-12-15: #478 item 3 (identity record describes attempted release, omits grants): hola#658 Removable by: hola#658 closed
- Blocker (open) since 2026-12-15: No generic response-body secret sweep over every GET: hola#663 Removable by: hola#663 closed
- Blocker (open) since 2026-12-15: Real-host migration enforce <-> legacy and rollback not exercised Removable by: bin/vm-qualify run on a Proxmox host against a candidate built from this branch

#### Task 05: Sign CLI, Compose archives, platform images and official catalog OCI bundles; publish checksums, SBOMs, provenance, image scans and visible verification verdicts; define custom vs official trust.

- Evidence `pass` (pass 463, skip 6) at `ae1a57e` on 2026-12-15: `cd packages/cli && npx vitest run` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, branch 013-artifact-trust-publishing]
  - CLI release verification against a real cosign v3.1.6 Sigstore bundle and a committed trusted root: genuine verifies; tampered list, wrong identity and wrong issuer fail (never overridable); legacy/unsigned and unverifiable refuse without --allow-unverified; self-update verifies before rename; bootstrap/update verify SHA256SUMS locally and the host checks the archive sha256 before tar x (exit 44/45).
  - packages/cli/src/__tests__/release-verify.test.ts
  - packages/cli/src/__tests__/self-update.test.ts
  - packages/cli/src/__tests__/bundle-fetch.test.ts
- Evidence `pass` (pass 4) at `ae1a57e` on 2026-12-15: `bash packages/cli/scripts/verify-compiled.sh` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, branch 013-artifact-trust-publishing]
  - The same verification inside a `bun build --compile` binary (91 MB): genuine verified; +1 byte, unexpected identity and unexpected issuer all failed.
  - specs/013-artifact-trust-publishing/evidence/compiled-verify.md
- Evidence `pass` (pass 2016) at `ae1a57e` on 2026-12-15: `bun --cwd packages/server test` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, branch 013-artifact-trust-publishing]
  - Server: official catalog source carries a built-in trust root (exact main identity for stable, anchored PR pattern only for a pre-release tag); custom sources and install-by-ref get operator trust or none; the verdict (status, trust source, fromCache, policy) is recorded on the release and served on detail/list with trustChanged, including cache hits and trust changes; draft PATCH cannot forge it.
  - packages/server/src/__tests__/bundles/signature-trust-sources.test.ts
  - packages/server/src/__tests__/deployments/deployment-signature.test.ts
- Evidence `pass` at `ae1a57e` on 2026-12-15: `bash packages/server/scripts/runtime-closure-check.sh` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, branch 013-artifact-trust-publishing]
  - Reduced server runtime closure reproduced without Docker: production-only node_modules (2.0 MB: jose, yaml, @hola/shared link) vs 321 MB before, no devDependency or other workspace present, boots to /healthz 200.
  - specs/013-artifact-trust-publishing/evidence/runtime-closure.md
- Evidence `blocked` at `ae1a57e` on 2026-12-15: `bun run --cwd packages/release artifacts check --catalog <apps>/catalog.json` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, branch 013-artifact-trust-publishing]
  - Anonymous read-only GHCR check: 26/26 references (every catalog ref + server/web :latest) pullable without credentials; 0/26 signed (no .sig tag, no referrer, no fallback tag). Expected before the first signed release and the apps backfill; recorded as a blocker, not a pass.
  - docs/release/artifact-trust.json
  - specs/013-artifact-trust-publishing/evidence/ghcr-anonymous.md
- Blocker (open) since 2026-12-15: No artifact has been keyless-signed yet: the first signed cli-v* release and real verification of its SHA256SUMS, image digests and attestations (cosign verify-blob / cosign verify / gh attestation verify) against the produced artifacts are owed. Removable by: Owner cuts the first release containing spec 013 and runs the commands in docs/release/ARTIFACT_TRUST.md "Verify by hand" (hola#652).
- Blocker (open) since 2026-12-15: Official catalog bundles are unsigned until the apps hardening PR merges and the signing backfill (workflow_dispatch on main, empty package) runs; artifacts check reads 0/26 signed. Removable by: Owner merges the try-hola/apps PR, runs the backfill, re-runs artifacts check and commits docs/release/artifact-trust.json (hola#652).
- Blocker (open) since 2026-12-15: Reduced server image not built for real: docker build (amd64+arm64), HEALTHCHECK, final size, the Trivy scan result on the built images and a bin/vm-qualify pass need a Docker daemon and the Proxmox lane. Removable by: Owner runs image-scan.yml / the release scan job and bin/vm-qualify with the new image (hola#652, hola#551, hola#552).
- Blocker (open) since 2026-12-15: Server verification against the real signed catalog (official stable + pre-release verified, custom source unverifiable, warm-cache fromCache) has not run on a VM. Removable by: Owner installs on a qualification VM after the backfill and records the verdicts (hola#652).

#### Task 06: Revalidate all 16 September findings against release candidate; real-host negative tests, no unresolved high-impact risks.

- Evidence `pass` at `f9f5217` on 2026-12-15: `bun test <F01-F12,F15 regression files> (packages/server); bunx vitest run <3 page suites> (packages/web); bunx vitest run src/__tests__/deployment-actions.test.ts (packages/cli); bun run typecheck (packages/web); bun audit; bun test src/__tests__/september-findings.test.ts (packages/release)` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Hermetic regression of all 16 September findings on the candidate: server 347 pass (F01 17, F02 41, F03 39, F04 28, F05 43, F06 9, F07 28, F08 37, F09/F10 68, F11 6, F12 6, F15 25), web 96, CLI 28, web typecheck exit 0, bun audit no vulnerabilities, 5 new F13/F14/F16 invariant tests; 0 fail, 0 skip. Real-host re-verification NOT RUN for any finding.
  - docs/security/september-findings.md
  - packages/release/src/__tests__/september-findings.test.ts
- Blocker (open) since 2026-12-15: Real-host regression of the 13 host-dependent September findings (F01-F12, F15) has not been run against the release candidate; hermetic evidence only. Removable by: A real-host run per hola#691 (Docker host, browser, signed registry, host restart with a backup provider), recorded here with the candidate SHA.
- Blocker (open) since 2026-12-15: Open residual issues from the September findings: #536 (F13 residue), #549 (F15 non-GNU tar); #551 and #552 were addressed by spec 013 but remain open. Removable by: Owner closes or re-scopes #536/#549 and confirms #551/#552 are resolved by spec 013.

#### Task 07: Refuse unavailable versions before activation; qualify migration waypoints, required snapshots and data-aware rollback.

- Evidence `pass` (pass 2956, fail 0, skip 6) at `a1d79e9` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green: server 2062 pass / 0 fail (spec 011 baseline 1976), web 428 passed, cli 414 passed + 6 skipped, release 52 pass / 0 fail; bun audit: no vulnerabilities.
- Evidence `pass` at `a1d79e9` on 2026-12-15: `bun --cwd packages/server test src/__tests__/lifecycle/version-refusal.test.ts src/__tests__/shared/upgrade-path.test.ts` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Hermetic fault injection: unlisted version refused at draft creation (install and upgrade); compose-less release refused (RELEASE_INCOMPLETE) by promote and createFromDraft with pointer, version, releases and jobs unchanged; checkUpgradePath fails closed on unorderable constrained versions; rollback after migration refused without restoreData/imageOnly; data-aware rollback with no snapshot fails its job.
  - specs/014-safe-lifecycle-recovery/spec.md
- Blocker (open) since 2026-12-15: No Docker daemon in the authoring environment: the Docker-gated `bun run test:integration` (including the new `pull-bounded.it.ts`) was not run here. Removable by: A green CI integration run (integration.yml) on the PR for branch 014-safe-lifecycle-recovery.
- Blocker (open) since 2026-12-15: No real-host evidence: an upgrade across a declared waypoint and a data-aware rollback have not been run against a real app on a VM. Removable by: A bin/vm-qualify (or VM drill) run on a candidate built from this branch, recorded here.
- Blocker (open) since 2026-12-15: apps#45 (per-app upgrade-safety metadata) is catalog work in try-hola/apps; the platform now fails closed, but which apps declare waypoints/required snapshots is not populated here. Removable by: apps#45 closed with the catalog metadata audit.

#### Task 08: Coordinate backup prepare/finalize with lifecycle locks; immutable release targets; atomic provider restore with original retained on failure.

- Evidence `pass` (pass 2956, fail 0, skip 6) at `a1d79e9` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green: server 2062 pass / 0 fail (spec 011 baseline 1976), web 428 passed, cli 414 passed + 6 skipped, release 52 pass / 0 fail; bun audit: no vulnerabilities.
- Evidence `pass` at `a1d79e9` on 2026-12-15: `bun --cwd packages/server test src/__tests__/lifecycle/broker-locks.test.ts src/__tests__/lifecycle/broker-ownership.test.ts src/__tests__/lifecycle/pointer-lock.test.ts src/__tests__/lifecycle/locks.test.ts src/__tests__/lifecycle/snapshot-fs-faults.test.ts` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Hermetic fault injection: backup during upgrade (busy app skipped, never dumped, reported); uninstall during backup refused then reported removed; failed dump cleans up started participations only; disturbed and busy finalize results; single finalize/expiry owner and crash-safe openSince (hola#637); pointer moves under the deployment lock; failed extract/rename/copy and cross-filesystem landings leave the original intact; snapshot archives 0600.
  - specs/014-safe-lifecycle-recovery/spec.md
- Blocker (open) since 2026-12-15: No Docker daemon in the authoring environment: the Docker-gated `bun run test:integration` (including the new `pull-bounded.it.ts`) was not run here. Removable by: A green CI integration run (integration.yml) on the PR for branch 014-safe-lifecycle-recovery.
- Blocker (open) since 2026-12-15: hola#538 is only partly addressed: pointer moves are serialized with jobs, but the target release is not yet threaded through materializeCompose/provisionAuth/writeInstanceMarkers (shared with spec 012). Removable by: The #538 follow-up lands (parameter threading) after spec 012's compose/env changes.
- Blocker (open) since 2026-12-15: No real provider restore over a cross-filesystem staging root has been run against a real Backrest on a VM. Removable by: A VM run of restore-on-install from a provider capture with HOLA_RESTORE_STAGING_ROOT on a different filesystem, recorded here.

#### Task 09: Reconcile interrupted deployment state with Docker at startup; actionable retry/recovery, host reboot behavior.

- Evidence `pass` (pass 2956, fail 0, skip 6) at `a1d79e9` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green: server 2062 pass / 0 fail (spec 011 baseline 1976), web 428 passed, cli 414 passed + 6 skipped, release 52 pass / 0 fail; bun audit: no vulnerabilities.
- Evidence `pass` at `a1d79e9` on 2026-12-15: `bun --cwd packages/server test src/__tests__/lifecycle/startup-reconcile.test.ts` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Hermetic fault injection (killed server, host reboot): a record left installing/updating is reconciled from Docker (running/stopped/error, Docker unreachable -> error with retry), persisted and logged; a queued job is left to settle it; the boot health pass restarts an unhealthy app exactly once, leaves healthy ones alone, and is disabled by HOLA_BOOT_HEAL=off.
  - specs/014-safe-lifecycle-recovery/spec.md
- Blocker (open) since 2026-12-15: No Docker daemon in the authoring environment: the Docker-gated `bun run test:integration` (including the new `pull-bounded.it.ts`) was not run here. Removable by: A green CI integration run (integration.yml) on the PR for branch 014-safe-lifecycle-recovery.
- Blocker (open) since 2026-12-15: Real host reboot NOT RUN: apps#134 (Postiz backend dies on boot) is addressed by a generic post-boot health pass, but no reboot of a real host running Postiz has been observed. Removable by: A VM reboot with Postiz installed shows the app healthy within the boot heal delay; evidence recorded here and on apps#134.

#### Task 10: Handle full disk, pull hangs, bounded cancellation, queue recovery, storage preflight and safe retention.

- Evidence `pass` (pass 2956, fail 0, skip 6) at `a1d79e9` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green: server 2062 pass / 0 fail (spec 011 baseline 1976), web 428 passed, cli 414 passed + 6 skipped, release 52 pass / 0 fail; bun audit: no vulnerabilities.
- Evidence `pass` at `a1d79e9` on 2026-12-15: `bun --cwd packages/server test src/__tests__/lifecycle/bounded-process.test.ts src/__tests__/lifecycle/job-deadline.test.ts src/__tests__/lifecycle/disk-preflight.test.ts src/__tests__/lifecycle/image-retention.test.ts` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Hermetic fault injection: a process that exits while a grandchild holds its pipes settles (the execFile hang was reproduced); timeout escalates TERM -> KILL; a never-settling job is failed and frees its slot while its deployment stays serialized; full disk refuses the pull and the snapshot before anything is written; a failed pull restores the previous release as active; image retention never removes active, rollback or shared images.
  - specs/014-safe-lifecycle-recovery/spec.md
- Blocker (open) since 2026-12-15: No Docker daemon in the authoring environment: the Docker-gated `bun run test:integration` (including the new `pull-bounded.it.ts`) was not run here. Removable by: A green CI integration run (integration.yml) on the PR for branch 014-safe-lifecycle-recovery.
- Blocker (open) since 2026-12-15: Real-Docker full-disk pull NOT RUN: the hola#573 root cause is not reproduced against a real daemon on a deliberately small filesystem; the fix removes the identified mechanism and bounds any other. Removable by: A VM run with the Docker data root on a small filesystem shows the pull failing promptly with INSUFFICIENT_DISK or a bounded failure; evidence recorded here and on hola#573.
- Blocker (open) since 2026-12-15: hola#413 is partly addressed: keep-N image retention is opt-in (HOLA_IMAGE_KEEP_RELEASES); orphaned containerd snapshot GC is not implemented. Removable by: The remaining #413 scope is implemented or explicitly deferred by the owner.

#### Task 11: Demonstrate full replacement-host recovery of app data, state, secrets and authentication; solve/document backup provider bootstrap.

- Evidence `pass` at `a1d79e9` on 2026-12-15: `docs/DISASTER_RECOVERY.md (review)` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Replacement-host runbook written: inventory of control-plane state, .env, ACME, Authentik and app data/env records (env record path owned by spec 012), protection of the off-host copies, provider-first recovery with a restic CLI alternate path, platform and SSO restore or re-provisioning, unavailable data, RPO/RTO table and limitations. Documentation only: no drill has been run.
  - specs/014-safe-lifecycle-recovery/spec.md
- Blocker (open) since 2026-12-15: Replacement-host DR drill NOT RUN: no Proxmox endpoint here, so no app/database and platform has been restored onto a fresh VM; RPO/RTO are unmeasured. Removable by: The drill in docs/DISASTER_RECOVERY.md section 8 is run on disposable VMs and its report (sentinels, RPO/RTO, limitations) is recorded here.
- Blocker (open) since 2026-12-15: Env record location is owned by spec 012; the runbook assumes <HOLA_APPS_BIND_ROOT>/.hola/<id>/env.json. Removable by: Spec 012 merges; the runbook is re-checked against its final env record path.
- Blocker (open) since 2026-12-15: Restoring the backup provider from its own captures stays circular (hola#499); the runbook documents fresh-install + repository password and a restic CLI path instead. Removable by: Owner accepts the documented provider-first procedure, or a provider bootstrap path is built.

#### Task 12: Enforce per-bundle version platform compatibility via minHolaVersion; unknown required capabilities fail closed, optional extras documented.

- Evidence `pass` (pass 2945, fail 0, skip 6) at `08c7f6c` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Full gate green: server 2040 pass / 0 fail, web 432 passed, cli 421 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `08c7f6c` on 2026-12-15: `bun --cwd packages/server test src/__tests__/shared/platform-compat.test.ts src/__tests__/catalog/gated-versions.test.ts src/__tests__/deployments/platform-compat-enforcement.test.ts src/__tests__/deployments/update-info.test.ts` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Hermetic: checkPlatformCompat (semver incl. prerelease ordering, malformed floor and unknown running version fail closed); refusal at finalize, create (no deployment left behind) and promote, restart never refused; an old reader of versions[] never sees a floored version; latest/listing/update offers skip incompatible versions.
  - specs/015-compat-ingress-tailscale/spec.md
  - docs/ARCHITECTURE.md
- Evidence `pass` at `try-hola/apps branch 015-compat-ingress-tailscale` on 2026-12-15: `node bin/validate-manifest.mjs; node bin/validate-catalog.mjs; bash bin/build-catalog.selftest.sh; bash bin/validators.selftest.sh` [devcontainer (Linux), Node, apps worktree off main 8e8a129]
  - apps schema + validators accept minHolaVersion / gatedVersions and reject malformed floors; build-catalog moves floored versions into gatedVersions[] and carries the previous floor-free stable forward in versions[]; generated stable entries identical to the committed catalog.json.
- Blocker (open) since 2026-12-15: try-hola/apps#84 (switch Vaultwarden/Actual Budget defaults to ${HOLA_APP_HOST}, the first real minHolaVersion consumer) stays blocked until a Hola release containing spec 015 ships. Removable by: A tagged Hola release containing 08c7f6c, then apps#84 merged with minHolaVersion set to that release.
- Blocker (open) since 2026-12-15: No real old-host/new-host pair has been run: that a pre-enforcement Hola keeps installing the carried-forward version and an enforcing Hola refuses an incompatible one is proven only hermetically. Removable by: A VM qualification run with one pre-015 and one 015+ host against a catalog containing gatedVersions[], recorded here.
- Blocker (open) since 2026-12-15: Cross-repo manifest-field agreement between hola and try-hola/apps is not automated (try-hola/hola#642). Removable by: hola#642 resolved.

#### Task 13: Gate release on real-Docker, browser, bootstrap, update and recovery tests; eliminate flakes.

- Evidence `pass` (pass 2862, fail 0, skip 6) at `d9d22ad` on 2026-12-14: `bun run lint && bun run typecheck && bun run test && bun run build` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - Full gate green: server 1976 pass / 0 fail, web 428 passed, cli 414 passed + 6 skipped, release 44 pass / 0 fail (main baseline: 1975 / 428 / 414+6).
- Evidence `pass` at `d9d22ad` on 2026-12-14: `bun run test (x5); InstallWizard vitest (x5); contract-broker test (x5)` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - Five consecutive full-suite runs and five targeted runs of each flaky area, all green (hola#532 broker expiry, hola#543 wizard clickNext).
  - specs/011-launch-baseline-qualification/evidence/flake-runs.md
- Evidence `pass` at `d9d22ad` on 2026-12-14: `revert finalizeContractBackup ordering; bun --cwd packages/server test src/__tests__/deployments/contract-broker.test.ts` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - The new "expiry firing while finalize runs the postHooks runs them exactly once (#532)" test fails on the old ordering (Received length: 2) and passes on the fix: the flake was a product ordering bug, now fixed, not a test timing problem.
  - specs/011-launch-baseline-qualification/evidence/flake-runs.md
- Evidence `pass` (pass 10, fail 0) at `d9d22ad` on 2026-12-14: `for t in $(find bin -name "*.selftest.sh"); do bash "$t"; done; bin/vm-qualify --candidate cli-v0.11.0-rc.18 --dry-run` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - 10 harness selftests pass (incl. vm-qualify 72 checks, qualify-report 33 checks, untrusted-golden byte-identical). Dry run: QUALIFIED, exit 0, 27 cases (16 fresh + 11 update). A dry run exercises the harness only and is NOT qualification evidence.
- Blocker (open) since 2026-12-14: No Docker daemon in the authoring environment: `bun run test:integration` was not run here. Integration remains unverified until CI runs it. Removable by: The first CI run of integration.yml on the PR for this branch (green, with a Docker daemon).
- Blocker (open) since 2026-12-14: No Proxmox endpoint or self-hosted runner: no real `bin/vm-qualify` run exists, so there is no real-host bootstrap, update or recovery evidence. Removable by: Owner provides the infrastructure listed in docs/release/README.md (Proxmox token, template VM, `hola-qualify` runner, test CA) and a real run is committed.
- Blocker (open) since 2026-12-14: The default suite is not hermetic: catalog-oci.test.ts fetches httpbin.org and its catch-all tests cannot fail (try-hola/hola#634). Removable by: hola#634 resolved.
- Blocker (open) since 2026-12-14: `integration` is not a required check until it has 10 consecutive green runs on main (try-hola/hola#635, owner action). Removable by: Owner marks the check required after 10 green runs.

#### Task 14: Validate real-tailnet V1–V10 plus SC-001/009, or explicitly mark experimental and exclude from supported claims.

- Evidence `pass` at `08c7f6c` on 2026-12-15: `bun run test (TailscaleIngressCard experimental badge in DeploymentDetail.test.tsx; cli tailscale.test.ts; existing FR-A1/FR-A3 routing and refusal tests)` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Tailscale private ingress is labelled Experimental in the web card, CLI help/output and docs; no supported claim is made. validation.md rebuilt: V1-V10, SC-001, SC-009, #596-A/B and P1-P9 each carry environment and exact steps, all NOT RUN.
  - specs/010-tailscale-ingress/validation.md
  - docs/TAILSCALE_INGRESS.md
- Blocker (open) since 2026-12-15: No authorized disposable tailnet: every real-tailnet case in specs/010-tailscale-ingress/validation.md is NOT RUN. The feature stays Experimental and is excluded from supported claims. Removable by: Owner provides an authorized disposable tailnet (never the production tailnet) and a disposable host; each validation.md row is run and recorded with environment, date and result.

#### Task 15: Select and qualify a stable-channel public beta release; pin documented installs to tested artifacts and publish notes, rollback instructions and known limits.

- Notes: Candidate proposal awaits an owner decision; nothing here tags, publishes or changes release settings.
- Evidence `pass` at `ebe5cfb` on 2026-12-14: `bun run --cwd packages/release baseline generate` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - Baseline generated against main ebe5cfb (cli 0.11.0-rc.18) from full git data; SC-002 spot-check of sampled cells against git all matched.
  - docs/release/baseline.json
  - docs/release/BASELINE.md
  - specs/011-launch-baseline-qualification/evidence/sc-002-spot-check.md
- Blocker (open) since 2026-12-14: Planning only: no stable-channel candidate is designated. The proposal (cli-v0.11.0-rc.18 as candidate; the plan of record calls cli-v0.10.0 the baseline, which is 106 commits behind main) awaits an owner decision. Removable by: Owner designates the candidate; a real `bin/vm-qualify` report for it is committed.

#### Task 16: Guided first install with up-front Docker, DNS/TLS, resource and port checks.

- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `cd packages/cli && npx vitest run src/__tests__/host-preflight.test.ts src/__tests__/bootstrap.test.ts src/__tests__/checks.test.ts src/__tests__/docs-commands.test.ts` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Bootstrap probes RAM, disk, CPU architecture and ports 80/443 before changing the host and aborts with an action (low-RAM abort makes exactly one SSH call); wizard DNS/catalog/DNS-provider warnings carry actions; every `hola <command>` in docs/GETTING_STARTED.md and docs/OPERATIONS.md is a registered command. Requirements (RAM 3/6 GiB with SSO, disk 10/20 GiB, supported OS/arch) documented in docs/GETTING_STARTED.md.
- Evidence `blocked` at `5bf13c6` on 2026-12-15: `Follow docs/GETTING_STARTED.md on a clean Ubuntu 24.04 amd64 VM; install a first app; restart; check persistence` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - NOT RUN: no VM or Docker daemon in the implementing environment (hola#681).
- Blocker (open) since 2026-12-15: Clean supported host installed by following only the documented prompts; first app reachable and persists (NOT RUN) Removable by: A run of hola#681 item 1 on a clean VM
- Blocker (open) since 2026-12-15: Wizard does not yet warn when a domain resolves to an address other than the host's Removable by: hola#684

#### Task 17: Validate LAN-only installation with trusted TLS and SSO, no public IP/port-forward requirement.

- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `bun --cwd packages/server test src/__tests__/auth/ ; cd packages/web && npx vitest run src/__tests__/pages/Login-storm.test.tsx src/__tests__/pages/Login.test.tsx` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Server fetches OIDC discovery/JWKS for the self-provisioned issuer over Authentik's internal URL while still validating the public issuer string (no untrusted public certificate on the key path); discovery failures warn at most once a minute. SPA: a 401 within 60 s of a fresh sign-in is recorded as a rejection, the stored user is dropped, and /login explains instead of redirecting; any automatic redirect is limited to one per 30 s (simulated loop: 1 redirect for 6 visits). LAN-only DNS-01 path documented.
- Evidence `blocked` at `5bf13c6` on 2026-12-15: `LAN-only install with DNS-01 wildcard certificate on private A records; sign in from a LAN browser; then the broken sslip/self-signed case` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - NOT RUN: no host, DNS provider or browser in the implementing environment (hola#681 item 2).
- Blocker (open) since 2026-12-15: LAN-only SSO validated in a browser, and the authorize storm confirmed absent against a real Authentik (NOT RUN) Removable by: A run of hola#681 item 2

#### Task 18: CLI usability sweep: stale catalog, refresh, credentials hangs, missing logs and job error, noninteractive uninstall, correct credentials hints.

- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `cd packages/cli && npx vitest run ; bun --cwd packages/server test src/__tests__/drafts/draft-fresh.test.ts src/__tests__/docker/compose-logs-missing-dir.test.ts src/__tests__/deployments/deployment-logs-fallback.test.ts src/__tests__/deployments/auth-provisioning.test.ts` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - #614 install refreshes a stale catalog once before VERSION_NOT_FOUND/APP_NOT_FOUND (and --refresh); #615 `hola refresh [--source]` exists; #616 uninstall/teardown/rollback --restore-data/grants revoke refuse non-interactively without --yes and exit 1 on decline; #617 credentials prints each step, bounds every SSH step and the link wait, says how to resume; #618 logs reads items, explains 'no containers yet' with the last failed job, no spawn in a missing runtime dir, provisioning refusal logged as a deployment event; #619 every job-watching command prints job id, error and next step; #620 a single saved credentials file is used automatically and the hint names saved files, never the token. Redaction fixture (13 planted forms): none survive.
- Blocker (open) since 2026-12-15: CLI fixes not exercised against a real host (credentials wait, logs of a running deployment) (NOT RUN) Removable by: A run of hola#681 item 1

#### Task 19: Dashboard navigation, states, accessibility, mobile, job progress, destructive confirmations.

- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `cd packages/web && npx vitest run src/__tests__/components/OperationsOverview.test.tsx src/__tests__/pages/Login-storm.test.tsx` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Partial: the new Operations checks section and the login rejection screen are keyboard-operable with text status labels and explicit not-checked/error states; CLI destructive confirmations unified (task 18). Accessible tabs, dialog focus management, shared page states, live-status freshness, small-screen navigation and the web destructive-action audit are NOT implemented (hola#682).
- Evidence `blocked` at `5bf13c6` on 2026-12-15: `Keyboard and 375 px smoke in a real browser` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - NOT RUN: no browser against a real host (hola#681 item 4).
- Blocker (open) since 2026-12-15: Dashboard navigation/states/accessibility/mobile/destructive-confirmation work not implemented Removable by: hola#682
- Blocker (open) since 2026-12-15: Keyboard and mobile smoke in a real browser (NOT RUN) Removable by: A run of hola#681 item 4

#### Task 20: Correct named instance/hostname resolution and schema/CLI multi-instance consistency.

- Evidence `pass` (pass 2945, fail 0, skip 6) at `08c7f6c` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Full gate green: server 2040 pass / 0 fail, web 432 passed, cli 421 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `08c7f6c` on 2026-12-15: `bun --cwd packages/server test src/__tests__/drafts/token-prefill.test.ts src/__tests__/deployments/named-install-host.test.ts src/__tests__/drafts/preflight-intended.test.ts; cd packages/web && npx vitest run src/__tests__/pages/InstallWizard.compat.test.tsx` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Hermetic: ${HOLA_APP_HOST} stays literal in the draft and resolves to the renamed/second instance host (budget.<base>, vault-family.<base>) in compose, .env and OIDC redirect URIs; preflight with {name, allowMultiple} checks the derived subdomain and the single-instance guard; wizard preview and CLI Host: line.
- Blocker (open) since 2026-12-15: Renamed and second installs of Actual Budget and Vaultwarden, including the OIDC callback round-trip, are verified only hermetically; no real Docker/VM run exists. Removable by: A VM run installing both apps under a custom name and as a second instance, logging in through SSO, recorded here.

#### Task 21: Hola-branded Authentik sign-in, understandable SSO modes and recovery.

- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `docs/OPERATIONS.md#single-sign-on-sso review` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Partial: SSO coverage (native-oidc, forward-auth, native-ldap, none) and access recovery documented; diagnostics report an auth-branding check when a branding status is supplied. Authentik login branding itself (ensureBrand) NOT implemented.
- Blocker (open) since 2026-12-15: Hola-branded Authentik sign-in pages not implemented; needs a running Authentik 2025.10 to build against Removable by: hola#408

#### Task 22: Add doctor/diagnostic export with secrets removed, actionable errors.

- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `cd packages/cli && npx vitest run src/__tests__/doctor.test.ts src/__tests__/redact.test.ts ; bun --cwd packages/server test src/__tests__/system/diagnostics.test.ts src/__tests__/system/diagnostics-route.test.ts src/__tests__/system/cert-probe.test.ts` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - `hola doctor [--host] [--json] [--export]` and admin-only GET /api/system/diagnostics: deliberate broken DNS (A-record action), untrusted TLS (LAN guide), disk thresholds, Authentik down, OIDC key discovery failure, expired/18-day/unreadable/default/staging certificates, failing catalog source, failed jobs, unhealthy deployments, SSH unreachable, stopped containers; unknown never reported as pass; /api/system/health never consulted. Support bundle: shown for review, refused non-interactively without --yes, declined → nothing written, no overwrite without --force, mode 0600, redaction fixture leaves 0 planted secrets.
- Evidence `blocked` at `5bf13c6` on 2026-12-15: `hola doctor against a deliberately broken real host; hand inspection of an exported bundle` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - NOT RUN: no host or Docker daemon (hola#681 item 3).
- Blocker (open) since 2026-12-15: Doctor output on a deliberately broken real host (NOT RUN) Removable by: A run of hola#681 item 3

#### Task 23: Consolidated operational visibility: failed jobs, app health, backup coverage, certificates and updates.

- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `cd packages/web && npx vitest run src/__tests__/components/OperationsOverview.test.tsx` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Partial: Dashboard 'Operations checks' consolidates failed jobs (24 h), deployments in error, certificate expiry, auth and catalog from measured diagnostics; never fetched automatically; Unknown when not measurable. Backup coverage and update availability are NOT yet in it (hola#683).
- Blocker (open) since 2026-12-15: Backup coverage and updates not consolidated in the overview Removable by: hola#683
- Blocker (open) since 2026-12-15: Overview not observed against a real host (NOT RUN) Removable by: A run of hola#681 item 4

#### Task 24: Traefik dashboard opt-in, base-domain landing, resource defaults.

- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `bun --cwd packages/server test src/__tests__/routing/ ; cd packages/cli && npx vitest run src/__tests__/install-schema.test.ts` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - #546 TRAEFIK_DASHBOARD_DOMAIN optional (isDomainOrEmpty), default blank in the wizard and .env.example; dashboard still only emitted behind Basic auth (existing F07 tests). #603 bare base domain gets a 302 redirect to https://HOLA_DOMAIN preserving path and query, absent when equal or HOLA_ROOT_REDIRECT=off, base name reserved. RAM/disk defaults documented in docs/GETTING_STARTED.md.
- Evidence `blocked` at `5bf13c6` on 2026-12-15: `Real Traefik: redirect, opt-out, blank dashboard, 401 without credentials` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - NOT RUN: no Docker daemon (hola#681 item 5).
- Blocker (open) since 2026-12-15: Redirect and dashboard behavior on a real Traefik (NOT RUN) Removable by: A run of hola#681 item 5

#### Task 25: Qualify large uploads and safe scoped timeout/body settings.

- Evidence `pass` at `08c7f6c` on 2026-12-15: `bun --cwd packages/server test src/__tests__/routing/upload-lane.test.ts src/__tests__/routing/upload-lane-compose.test.ts` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Hermetic: a largeUploads host gets a TLS-passthrough TCP router (HostSNI, PROXY v2) to the loopback uploads entrypoint and HTTP routers on websecure+uploads; held hosts and lane-off servers get nothing; both compose files bind uploads to 127.0.0.1:8443 with readTimeout 3600s and leave the public entrypoints' timeouts unchanged.
- Blocker (open) since 2026-12-15: No real large upload has been run: Immich and Paperless uploads over the upload lane are unverified (try-hola/hola#643). Removable by: hola#643 resolved with a recorded VM run.
- Blocker (open) since 2026-12-15: The upload-lane window is fixed at 3600s with no bounded operator override (try-hola/hola#641). Removable by: hola#641 resolved.

#### Task 26: Qualify each of the 22 official catalog entries: anonymous pulls, install, ingress, auth, persistence, updates, backup/restore, privileges, resources, architecture and docs; record not applicable and not tested explicitly.

- Notes: Spec 017 US2/US3. 22 dated qualification records in try-hola/apps qualification/, schema + validator in CI, registry check for anonymous pull / pins / architecture, harness rows via vm-catalog-test --qualification-out. 0 Verified: every host case is not-run with its reason.
- Evidence `pass` (pass 11, fail 0, skip 0) at `dca5b63` on 2026-12-15: `node bin/validate-qualification.mjs && bash bin/validate-qualification.selftest.sh && node --test bin/check-registry.test.mjs bin/check-docs.test.mjs && bash bin/build-catalog.selftest.sh && node bin/validate-manifest.mjs && node bin/check-docs.mjs (try-hola/apps)` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, Node for try-hola/apps validators]
  - try-hola/apps branch 017-catalog-qualification (commits dca5b63, 58d07d6): 22 qualification records validate (0 verified, 21 community, 1 experimental); validator selftest rejects 32 perturbations; check-registry 7/7 and check-docs 4/4 node tests; build-catalog selftest ok and a temp-generated catalog with qualification summaries validates against the catalog schema; all 22 manifests and the hello-hola sample validate. Static checks only: they prove the records are well-formed and honest, not that any app works.
  - https://github.com/try-hola/apps/commit/dca5b63
  - https://github.com/try-hola/apps/commit/58d07d6
- Evidence `blocked` (pass 16, fail 0, skip 6) at `dca5b63` on 2026-12-15: `node bin/check-registry.mjs --record 2026-12-15 (try-hola/apps)` [devcontainer (Linux), no Docker daemon, no VM/Proxmox, no tailnet; anonymous registry API over the session egress proxy]
  - Registry API measurement for 3 of 15 cases across 22 apps: image-pins 22/22 pass; anonymous-pull 16 pass, 6 blocked (lscr.io unreachable: calibre-web, webtop; bundle versions not yet published on integration: gitea 3.0.1, immich 2.1.4, paperless-ngx 3.0.4, running-man 0.1.5, webtop 1.1.5 — webtop is blocked for both reasons); architecture 20 pass, 2 blocked; omnigraph and running-man are amd64-only. The other 12 cases are recorded not-run (or not-applicable with a reason) per app. Counts are anonymous-pull per app (skip = blocked).
  - https://github.com/try-hola/apps/commit/dca5b63
  - https://github.com/try-hola/hola/blob/017-catalog-qualification/specs/017-catalog-qualification/evidence/registry-check-2026-12-15.md
- Evidence `pass` (pass 3307, fail 0, skip 6) at `c313599` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bash bin/**/*.selftest.sh; bun audit` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, Node for try-hola/apps validators]
  - Hola gate green on branch 017-catalog-qualification: server 2306 pass / 0 fail, web 447 passed, cli 484 passed + 6 skipped, release 70 pass / 0 fail; build ok; 13 bin selftests ok (incl. bin/lib/qualification-row.selftest.sh); bun audit: no vulnerabilities. Spec 017 tests: catalog-qualification.test.ts (11), CLI qualification suffix (2), QualificationBadge (5) + Catalog page qualification (1).
  - https://github.com/try-hola/hola/commit/71c6070
  - https://github.com/try-hola/hola/commit/caa177e
  - https://github.com/try-hola/hola/commit/c313599
- Blocker (open) since 2026-12-15: No real per-app qualification run: install, ingress, auth, initialization, persistence-restart, upgrade, uninstall-reinstall, backup, restore, privileges, resources and documentation are not-run for all 22 apps (no Docker daemon, VM, Proxmox or tailnet in the implementing environment) Removable by: A bin/vm-catalog-test --lifecycle --qualification-out sweep on a disposable Proxmox VM, recorded in try-hola/apps qualification/ (apps#254)
- Blocker (open) since 2026-12-15: vm-catalog-test rows carry bundleDigest null, so no harness run can qualify an app as Verified Removable by: Harness records the installed bundle digest (hola#679)
- Blocker (open) since 2026-12-15: anonymous-pull/architecture blocked for 7 apps: lscr.io unreachable from the implementing environment; 5 bundle versions on integration/specs-012-015 not yet published Removable by: Re-run node bin/check-registry.mjs --record from a host that reaches lscr.io after the apps integration branch merges to main and CI publishes the bundles
- Blocker (open) since 2026-12-15: try-hola/apps and try-hola/hola 017-catalog-qualification PRs unmerged; catalog.json is regenerated with qualification summaries only by CI on merge Removable by: Review and merge both PRs (hola first, then apps)

#### Task 27: Define qualification status Verified / Community / Experimental independent of stable/RC/beta version channels; never label untested apps verified.

- Notes: Spec 017 US1. Levels Verified/Community/Experimental are separate from release channels, defined in apps docs/qualification.md and enforced by validate-qualification (Verified needs a qualifying VM run with every case pass or not-applicable). Shown in API/CLI/catalog page for the official source only, lowered for another Hola release; display-only.
- Evidence `pass` (pass 3307, fail 0, skip 6) at `c313599` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bash bin/**/*.selftest.sh; bun audit` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, Node for try-hola/apps validators]
  - Hola gate green on branch 017-catalog-qualification: server 2306 pass / 0 fail, web 447 passed, cli 484 passed + 6 skipped, release 70 pass / 0 fail; build ok; 13 bin selftests ok (incl. bin/lib/qualification-row.selftest.sh); bun audit: no vulnerabilities. Spec 017 tests: catalog-qualification.test.ts (11), CLI qualification suffix (2), QualificationBadge (5) + Catalog page qualification (1).
  - https://github.com/try-hola/hola/commit/71c6070
  - https://github.com/try-hola/hola/commit/caa177e
  - https://github.com/try-hola/hola/commit/c313599
- Evidence `pass` (pass 11, fail 0, skip 0) at `dca5b63` on 2026-12-15: `node bin/validate-qualification.mjs && bash bin/validate-qualification.selftest.sh && node --test bin/check-registry.test.mjs bin/check-docs.test.mjs && bash bin/build-catalog.selftest.sh && node bin/validate-manifest.mjs && node bin/check-docs.mjs (try-hola/apps)` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, Node for try-hola/apps validators]
  - try-hola/apps branch 017-catalog-qualification (commits dca5b63, 58d07d6): 22 qualification records validate (0 verified, 21 community, 1 experimental); validator selftest rejects 32 perturbations; check-registry 7/7 and check-docs 4/4 node tests; build-catalog selftest ok and a temp-generated catalog with qualification summaries validates against the catalog schema; all 22 manifests and the hello-hola sample validate. Static checks only: they prove the records are well-formed and honest, not that any app works.
  - https://github.com/try-hola/apps/commit/dca5b63
  - https://github.com/try-hola/apps/commit/58d07d6
- Blocker (open) since 2026-12-15: try-hola/apps and try-hola/hola 017-catalog-qualification PRs unmerged; catalog.json is regenerated with qualification summaries only by CI on merge Removable by: Review and merge both PRs (hola first, then apps)
- Blocker (open) since 2026-12-15: No app has reached Verified yet, so the Verified path is exercised only by validator selftest and unit tests, not by a real record Removable by: First real qualifying run (apps#254, hola#679)

#### Task 28: Flagship deep qualification: Gitea, Immich, Paperless-ngx, Mealie, Backrest, Homepage, Dozzle, Omnigraph; keep Omnigraph private-ingress demo contingent on real-tailnet validation.

- Notes: Spec 017 US4. The 8 flagship records carry persistence, backup-restore, auth and upgrade scenarios (plus provider / private-ingress). All not-run except immich postgres-lockstep (static pin check vs upstream v3.4.1 compose, pass). Omnigraph private-ingress blocked on task 14.
- Evidence `pass` (pass 11, fail 0, skip 0) at `dca5b63` on 2026-12-15: `node bin/validate-qualification.mjs && bash bin/validate-qualification.selftest.sh && node --test bin/check-registry.test.mjs bin/check-docs.test.mjs && bash bin/build-catalog.selftest.sh && node bin/validate-manifest.mjs && node bin/check-docs.mjs (try-hola/apps)` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, Node for try-hola/apps validators]
  - try-hola/apps branch 017-catalog-qualification (commits dca5b63, 58d07d6): 22 qualification records validate (0 verified, 21 community, 1 experimental); validator selftest rejects 32 perturbations; check-registry 7/7 and check-docs 4/4 node tests; build-catalog selftest ok and a temp-generated catalog with qualification summaries validates against the catalog schema; all 22 manifests and the hello-hola sample validate. Static checks only: they prove the records are well-formed and honest, not that any app works.
  - https://github.com/try-hola/apps/commit/dca5b63
  - https://github.com/try-hola/apps/commit/58d07d6
- Blocker (open) since 2026-12-15: Flagship scenarios not run: no VM, Docker daemon or tailnet in the implementing environment Removable by: Run each scenario on a disposable VM and record it (apps#255)
- Blocker (open) since 2026-12-15: Omnigraph private-ingress demo depends on real-tailnet validation Removable by: Task 14 evidence on a real tailnet
- Blocker (open) since 2026-12-15: try-hola/apps and try-hola/hola 017-catalog-qualification PRs unmerged; catalog.json is regenerated with qualification summaries only by CI on merge Removable by: Review and merge both PRs (hola first, then apps)

#### Task 29: Harden publishing: protected main with catalog regeneration exception, SHA-pinned actions, immutable release versions, public GHCR visibility, signed bundles; Renovate notify-only.

- Evidence `pass` (pass 68) at `ae1a57e` on 2026-12-15: `bun run --cwd packages/release test` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, branch 013-artifact-trust-publishing]
  - Workflow hardening is a hermetic test on every PR: every hola workflow SHA-pinned with a top-level read-only or empty permissions block, id-token only in cli-release jobs, no untrusted input in run:, cli-release never uses --clobber and moves :latest only for a stable version; governance controls actions-pinned and default-token-read-only unit-tested.
  - packages/release/src/__tests__/workflow-hardening.test.ts
  - packages/release/src/__tests__/governance.test.ts
- Evidence `pass` at `ae1a57e` on 2026-12-15: `bun run --cwd packages/release workflows <apps>/.github/workflows --id-token build-and-publish.yml` [devcontainer, Bun 1.3.14, try-hola/apps worktree branch 013-artifact-trust-publishing]
  - try-hola/apps workflows on branch 013-artifact-trust-publishing: 28 findings before (tag-pinned actions, missing/writable top-level permissions, two script injections) and 0 after: SHA pins, permissions {}, inputs via env with a name grammar, fork PRs never publish, manual runs publish only from main, keyless sign + provenance per digest.
  - specs/013-artifact-trust-publishing/evidence/ghcr-anonymous.md
- Evidence `pass` (pass 8) at `ae1a57e` on 2026-12-15: `bash bin/push-oci-package.selftest.sh (try-hola/apps)` [devcontainer, try-hola/apps worktree branch 013-artifact-trust-publishing]
  - Immutable publish script against a stub registry: absent -> published; identical digest or identical files -> no push, published digest reported for signing; different bytes -> IMMUTABLE_VERSION exit 3; registry error -> exit 4; pre-release never moves :latest; never a direct registry push.
- Evidence `blocked` at `ae1a57e` on 2026-12-15: `bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, branch 013-artifact-trust-publishing]
  - actions-pinned present for try-hola/hola main and absent for try-hola/apps main (fixed by the apps PR, not yet merged); default-token-read-only unverifiable for both (HTTP 403, needs admin).
  - docs/release/governance.json
- Blocker (open) since 2026-12-15: try-hola/apps hardening (SHA pins, least privilege, immutable push script, fork guard, signing, Renovate notify-only) is in an open PR, not on main. Removable by: Maintainer reviews and merges the try-hola/apps PR for spec 013.
- Blocker (open) since 2026-12-15: Settings-only items unverified: immutable releases on try-hola/hola; default workflow token read-only on both repos; an apps ruleset requiring review with a bypass for the catalog-regeneration bot; apps required reviews, secret scanning and push protection; GHCR package visibility public. Removable by: Maintainer verifies each in repository/org settings (checklist in docs/release/ARTIFACT_TRUST.md and the hola#375 comment).
- Blocker (open) since 2026-12-15: RC and stable publication, immutable re-runs and catalog regeneration have not been exercised in a disposable non-production namespace. Removable by: Owner authorises and runs the disposable fork test described in hola#652 step 2.

#### Task 30: Reconcile stale app requests and build contributor packaging tutorial, manifest/schema reference, update and review checklist.

- Notes: Spec 017 US5/US6. Contributor quickstart, manifest reference, review checklist, release policy and hello-hola sample in try-hola/apps, kept in step by bin/check-docs.mjs in CI. Anchors apps#25/27/28/33/34 reconciled: shipped in apps PR #35 but kept open pending per-app evidence; no issue closed.
- Evidence `pass` (pass 11, fail 0, skip 0) at `dca5b63` on 2026-12-15: `node bin/validate-qualification.mjs && bash bin/validate-qualification.selftest.sh && node --test bin/check-registry.test.mjs bin/check-docs.test.mjs && bash bin/build-catalog.selftest.sh && node bin/validate-manifest.mjs && node bin/check-docs.mjs (try-hola/apps)` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, Node for try-hola/apps validators]
  - try-hola/apps branch 017-catalog-qualification (commits dca5b63, 58d07d6): 22 qualification records validate (0 verified, 21 community, 1 experimental); validator selftest rejects 32 perturbations; check-registry 7/7 and check-docs 4/4 node tests; build-catalog selftest ok and a temp-generated catalog with qualification summaries validates against the catalog schema; all 22 manifests and the hello-hola sample validate. Static checks only: they prove the records are well-formed and honest, not that any app works.
  - https://github.com/try-hola/apps/commit/dca5b63
  - https://github.com/try-hola/apps/commit/58d07d6
- Evidence `pass` (pass 12, fail 0, skip 0) at `c313599` on 2026-12-15: `gh api repos/try-hola/{apps,hola}/issues/<n> and /comments (read-only) for the 12 spec 017 anchors` [devcontainer (Linux), no Docker daemon, no VM/Proxmox, no tailnet; anonymous registry API over the session egress proxy]
  - Reconciliation of apps#25 #27 #28 #33 #34 #45 #84 #134 #148 #161 and hola#466 #547: 9 keep open, 2 blocked (apps#84 on a Hola release, apps#161 on hola#547), 1 proposed for closure (apps#148 once integration/specs-012-015 reaches main). No issue closed.
  - https://github.com/try-hola/hola/blob/017-catalog-qualification/specs/017-catalog-qualification/evidence/reconciliation.md
- Blocker (open) since 2026-12-15: try-hola/apps and try-hola/hola 017-catalog-qualification PRs unmerged; catalog.json is regenerated with qualification summaries only by CI on merge Removable by: Review and merge both PRs (hola first, then apps)
- Blocker (open) since 2026-12-15: Stale app requests apps#25/27/28/33/34 cannot be closed on evidence yet: per-app qualification runs pending Removable by: Real runs (apps#254) and maintainer decision

#### Task 31: Reconcile README, operations, architecture, PRD, ADR statuses and Notion against actual release; distinguish manual platform backup from provider restore, native/forward-auth/LDAP coverage and experimental features.

- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Stale public claims corrected in place (README roadmap/SSO/backup/install path/CLI entry link; ARCHITECTURE SSO and session cookie; OPERATIONS three-way backup distinction and from-source install note); dated status notes on the PRD and ADRs 0001, 0002, 0005, 0007, 0008 without rewriting history; all eight ADR statuses reviewed. Docs check: 22 documents, 0 issues.
  - README.md
  - docs/ARCHITECTURE.md
  - docs/OPERATIONS.md
  - docs/HOLA_PRD.md
  - docs/adr/0001-authentication.md
  - docs/adr/0005-release-channels.md
  - docs/adr/0008-app-network-isolation.md
- Blocker (open) since 2026-12-15: ADR 0005 (release channels) is implemented but still Proposed, and ADR 0008 (app network isolation) awaits ratification; the docs note this but cannot resolve it. Removable by: Owner ratifies (or records why not) ADRs 0005 and 0008.
- Blocker (open) since 2026-12-15: Proposed Notion edits (tracker log entry, project status, backup and MCP wording) are not applied; only the queue row was edited. Removable by: Owner applies or rejects specs/018-release-docs-governance/notion-updates.md.

#### Task 32: Tested public quickstart independent of maintainer knowledge.

- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - docs/quickstart.md (91 lines) is linked from the top of the README and defers to docs/GETTING_STARTED.md for requirement numbers; every hola command it names is registered in the CLI and every link resolves. Written from code and docs, not from a fresh-user run.
  - docs/quickstart.md
  - README.md
- Blocker (open) since 2026-12-15: The quickstart has not been followed by anyone independent of the maintainers. Removable by: An independent fresh-user run per hola#692, attached here.
- Blocker (open) since 2026-12-15: The documented installer refuses every published release: none carries SHA256SUMS, so a fresh user must set HOLA_ALLOW_UNSIGNED=1; hola doctor is not in the latest stable CLI. Removable by: The first signed release containing spec 013 (hola#652), or the callout in README/GETTING_STARTED per hola#695.

#### Task 33: Supported host OS, CPU architecture, Docker/Compose, RAM, disk, DNS/TLS matrix; distinguish tested from theoretical.

- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Host matrix separates tested (Ubuntu 24.04 amd64 disposable Proxmox VM, private test CA, pre-batch) from expected-untested (other distributions, arm64 hosts, Let's Encrypt HTTP-01/DNS-01) and not supported; memory/disk/port figures are linked to spec 016's GETTING_STARTED requirements, not restated.
  - docs/host-support.md
  - docs/GETTING_STARTED.md
- Blocker (open) since 2026-12-15: No host shape has been run against this release candidate; every 'tested' row is pre-batch evidence, and arm64 hosts and real Let's Encrypt issuance have no recorded run. Removable by: Run the candidate on the listed host shapes (see hola#681 for the clean-host install) and record each here.

#### Task 34: Operator handbook: install, update, backup, restore, migrate, credential rotation, troubleshoot, uninstall.

- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Operator handbook covers install, update, backup (three-way distinction), restore, migrate, credential rotation, uninstall and troubleshoot, linking the authoritative OPERATIONS/DISASTER_RECOVERY sections and marking each unverified procedure.
  - docs/operator-handbook.md
- Blocker (open) since 2026-12-15: Admin API key, DNS-01 credential and Authentik secret rotation have no documented, tested procedure. Removable by: Procedures exercised on a disposable host or a command, per hola#693.
- Blocker (open) since 2026-12-15: Restore, migrate and disaster-recovery procedures have not been run end to end against this candidate. Removable by: The replacement-host drill (hola#646) recorded on the candidate.

#### Task 35: Security model: trusted operator, Docker socket, app isolation, grants, trust policy, exposure and authentication limits.

- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Security model: trusted operator and host, Docker socket as root, app isolation, consented grants, contracts, signature trust policy, release verification, session and CSRF controls, each cited to code or tests, with ten residual risks.
  - docs/security/threat-model.md
  - SECURITY.md
- Blocker (open) since 2026-12-15: Every control in the security model is backed by hermetic tests only; none is re-verified on a real host for this candidate. Removable by: Real-host runs per hola#691.
- Blocker (open) since 2026-12-15: SECURITY.md's private reporting channel does not work: private vulnerability reporting is disabled on both repositories. Removable by: Owner enables private vulnerability reporting (docs/release/GOVERNANCE.md owner checklist #1).

#### Task 36: Extension docs: OCI bundles, manifests, capability contracts, custom catalogs, CLI/SDK/API, only existing MCP capabilities.

- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Extension guide: OCI bundles and manifests (pointing at the apps contributor docs), custom catalog sources and registry allowlists, signature trust for custom sources, server-defined capability contracts, CLI/API/SDK (SDK is a private workspace package), and only the per-app MCP endpoints that exist; platform MCP aggregation stated as a draft with no implementation.
  - docs/extending.md
- Blocker (open) since 2026-12-15: No interface (CLI, API, manifest, contracts) has an approved compatibility promise; the proposed breaking-change policy awaits the owner. Removable by: Owner approves or amends docs/release/POLICY.md.

#### Task 37: Release, support, security maintenance, changelog, prerelease and breaking-change policies.

- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Release, prerelease, support window, security maintenance and breaking-change policy written with current practice separated from proposed defaults (latest stable + latest prerelease supported, security fixes on latest stable, 90-day disclosure); CHANGELOG.md with an Unreleased section for specs 011-018, the 0.11.0 prereleases and 0.10.0.
  - docs/release/POLICY.md
  - CHANGELOG.md
  - SUPPORT.md
- Blocker (open) since 2026-12-15: The release and support policy is proposed, not approved. Removable by: Owner approves or amends docs/release/POLICY.md.
- Blocker (open) since 2026-12-15: The security-maintenance policy depends on a private reporting channel that is disabled. Removable by: Owner enables private vulnerability reporting on both repositories.

#### Task 38: Run Hangar governance checks across both repos; verify protected main, code review, dependency/secret scanning, private disclosure, CODEOWNERS, community policies.

- Evidence `blocked` at `d9d22ad` on 2026-12-14: `bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - Read-only GET measurement of both repositories; absent and unverifiable controls are listed as blockers below. The Hangar governance run was not performed.
  - docs/release/governance.json
- Evidence `blocked` at `ae1a57e` on 2026-12-15: `bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, branch 013-artifact-trust-publishing]
  - Contributor evidence (prompt 03): governance gains two supply-chain controls, actions-pinned (present for try-hola/hola, absent for try-hola/apps until its PR merges) and default-token-read-only (unverifiable for both without admin). The Hangar run itself is unchanged and still not performed by this tool.
  - docs/release/governance.json
  - packages/release/src/governance/controls.ts
- Evidence `blocked` at `0d84dbd` on 2026-12-15: `bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Contributor evidence (prompt 08): three new controls (issue-templates, org-2fa, support-policy), the Hangar 32-check mapping and an owner settings checklist (also posted on #375). try-hola/apps actions-pinned now reads present (apps#253), so that open blocker can be closed by the task owner. Spec 018 adds hola CODE_OF_CONDUCT/SUPPORT and apps SECURITY/CoC/SUPPORT/CODEOWNERS/templates in its PRs; they read absent until merged. Hangar run still not performed.
  - docs/release/governance.json
  - docs/release/GOVERNANCE.md
  - hola#375
- Blocker (open) since 2026-12-14: try-hola/hola: required-reviews is absent (required_approving_review_count: 0). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/hola: dependabot-alerts is unverifiable (HTTP 403 (needs admin access)). Removable by: Owner verifies manually in repository settings (repos/try-hola/hola/vulnerability-alerts) with a token that can read it.
- Blocker (open) since 2026-12-14: try-hola/hola: private-vuln-reporting is absent (enabled: false). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/private-vulnerability-reporting).
- Blocker (open) since 2026-12-14: try-hola/hola: code-of-conduct is absent (files.code_of_conduct is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/community/profile).
- Blocker (open) since 2026-12-14: try-hola/hola: hangar-run is unverifiable (not performed by this check). Removable by: Owner verifies manually in repository settings (n/a (manual)) with a token that can read it.
- Blocker (open) since 2026-12-14: try-hola/apps: branch-protection is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: required-checks is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: required-reviews is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: force-push-blocked is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: secret-scanning is absent (disabled). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps .security_and_analysis.secret_scanning.status).
- Blocker (open) since 2026-12-14: try-hola/apps: push-protection is absent (disabled). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps .security_and_analysis.secret_scanning_push_protection.status).
- Blocker (open) since 2026-12-14: try-hola/apps: dependabot-alerts is unverifiable (HTTP 403 (needs admin access)). Removable by: Owner verifies manually in repository settings (repos/try-hola/apps/vulnerability-alerts) with a token that can read it.
- Blocker (open) since 2026-12-14: try-hola/apps: private-vuln-reporting is absent (enabled: false). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/private-vulnerability-reporting).
- Blocker (open) since 2026-12-14: try-hola/apps: codeowners is absent (no CODEOWNERS file). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/contents/.github/CODEOWNERS | repos/try-hola/apps/contents/CODEOWNERS | repos/try-hola/apps/contents/docs/CODEOWNERS).
- Blocker (open) since 2026-12-14: try-hola/apps: security-policy is absent (no SECURITY.md). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/contents/SECURITY.md | repos/try-hola/apps/contents/.github/SECURITY.md | repos/try-hola/apps/contents/docs/SECURITY.md).
- Blocker (open) since 2026-12-14: try-hola/apps: contributing is absent (files.contributing is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/community/profile).
- Blocker (open) since 2026-12-14: try-hola/apps: code-of-conduct is absent (files.code_of_conduct is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/community/profile).
- Blocker (open) since 2026-12-14: try-hola/apps: hangar-run is unverifiable (not performed by this check). Removable by: Owner verifies manually in repository settings (n/a (manual)) with a token that can read it.
- Blocker (open) since 2026-12-14: Hangar governance run not performed: the Hangar tooling is not available to this environment. Removable by: Owner runs the Hangar governance checks across both repositories and records the result.
- Blocker (open) since 2026-12-15: try-hola/apps: actions-pinned is absent on main (14 tag-pinned uses across 3 workflows). Removable by: Maintainer merges the try-hola/apps PR for spec 013, then re-run governance check.
- Blocker (open) since 2026-12-15: try-hola/hola and try-hola/apps: default-token-read-only is unverifiable (HTTP 403 (needs admin access)). Removable by: Owner verifies Settings -> Actions -> Workflow permissions = read, or re-runs governance check with an admin token.
- Blocker (open) since 2026-12-15: try-hola/hola and try-hola/apps: support-policy is absent (no SUPPORT.md). Removable by: Merge the spec 018 PRs that add SUPPORT.md, then re-run governance check.
- Blocker (open) since 2026-12-15: try-hola/apps: issue-templates is absent (no .github/ISSUE_TEMPLATE, no pull-request template). Removable by: Merge the spec 018 apps PR, then re-run governance check.
- Blocker (open) since 2026-12-15: Organization try-hola: org-2fa is unverifiable (HTTP 403, needs organization owner); #375 records it as enabled by the owner, unconfirmed by the checker. Removable by: Organization owner confirms Settings → Authentication security → Require two-factor authentication, or re-runs the checker with an owner token.

#### Task 39: Public content audit incl. history, logs, images and examples; redact secrets/private infrastructure details, rotate any confirmed exposed credentials, escalate destructive history rewrite for approval.

- Evidence `blocked` at `f9f5217` on 2026-12-15: `scripted secret and private-infrastructure pattern scan over tracked files and full git history of try-hola/hola and try-hola/apps, plus image metadata, examples and committed evidence JSON` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Public-content audit run on 2026-12-15: 4 findings, reported privately to the owner (details are deliberately not recorded in the repository). Nothing was rotated, redacted from history or deleted.
  - hola#694
- Blocker (open) since 2026-12-15: 4 public-content audit findings await owner triage (any rotation or redaction is the owner's decision; no history rewrite without approval). Removable by: Owner triages the private findings referenced by hola#694.
- Blocker (open) since 2026-12-15: Issue and pull-request comments, Actions logs and published image layers were not covered by the audit. Removable by: A follow-up audit of those surfaces by someone with access.

#### Task 40: Refresh positioning around consolidated and integrated home lab rather than a Compose wrapper; update September announcement.

- Evidence `pass` at `31dbfe4` on 2026-12-15: `bun run --cwd packages/release launch claims check` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Launch claims registry (docs/launch/claims.json, rendered as docs/launch/CLAIMS.md, spec 019): 49 claims and 9 cut claims, every source path, heading and URL resolves, every capability and process claim rests on a ledger entry that is not Not started or Deferred. Positions Hola as a single-host integrated platform in public beta with its limits stated, not a Compose wrapper.
- Evidence `pass` at `31dbfe4` on 2026-12-15: `bun run --cwd packages/release launch drafts <private drafts directory>` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - The announcement and the introduction (private drafts, not in the repository) cite only registered claims, quote current ledger statuses and pass the sanitization rules. The September announcement is superseded by them.
- Blocker (open) since 2026-12-15: No release has passed qualification, so the announcement cannot yet describe a qualified product (gate G11). Removable by: A QUALIFIED report is committed for the release the announcement names (gate G02).
- Blocker (open) since 2026-12-15: The owner has not reviewed or approved the announcement and introduction drafts. Removable by: Owner review of the private drafts; re-run the drafts validation on the day they are published.

#### Task 41: Finish minimal public website with release-specific install CTA, features, documentation, GitHub links and catalog preview generated from official catalog.

- Notes: Split to prompt 09 (website). Prompt 09a (spec 019) covers tasks 40, 42, 43 and 44 and writes no site code. Launch material refers to the landing page only through the HOLA_LANDING_URL placeholder, defined once in docs/launch/claims.json with no value until this task decides the site and its host.

#### Task 42: Create sanitized current screenshots, architecture diagram, short install GIF, 2–3 minute workflow demo, social assets and announcement copy.

- Evidence `pass` at `31dbfe4` on 2026-12-15: `bash bin/vm-capture.selftest.sh` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Capture tooling bin/vm-capture + bin/lib/capture.mjs (spec 019) verified offline: every refusal path (inexact tag, tag not on origin, no committed QUALIFIED report, no test CA, missing Proxmox variables, missing tools) exits 3 before any VM; a dry run writes every output and runs the real sanitization; a failing scan exits 1 and marks the output UNSANITIZED; the known-secrets file stays outside the output and is removed. Tooling only: no capture.
- Evidence `pass` at `31dbfe4` on 2026-12-15: `bin/vm-capture --release cli-v0.11.0-rc.18 --dry-run` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Dry run: harness rehearsal with faked VM, CLI, browser and ffmpeg steps; launch sanitize PASS over its output. A dry run is never evidence of a capture.
- Evidence `blocked` at `31dbfe4` on 2026-12-15: `bin/vm-capture --release <qualified tag>` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - The real capture (screenshots, install GIF, 2-3 minute demo) did not run: no release is qualified, there is no Proxmox host or test CA in this environment, and the CLI refuses unsigned releases (hola#652, hola#695).
  - hola#698
- Evidence `pass` at `31dbfe4` on 2026-12-15: `packages/release/src/__tests__/launch-diagram.test.ts (bun run test)` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Text architecture diagram docs/architecture-diagram.md: every node has a legend row whose term appears in docs/ARCHITECTURE.md, and ARCHITECTURE.md links it.
- Blocker (open) since 2026-12-15: No capture has run: no release is qualified (gate G02), and no release is signed (hola#652). Removable by: A committed QUALIFIED report for a signed release, then bin/vm-capture --release <that tag> exits 0 with SANITIZE.txt PASS (hola#698).
- Blocker (open) since 2026-12-15: Proxmox infrastructure and a test CA are not available to the authoring environment. Removable by: Owner-provided infrastructure (docs/release/README.md, Owner-provided infrastructure).
- Blocker (open) since 2026-12-15: Frame review and social assets are not done; the scan cannot read text drawn inside images. Removable by: A person reviews every captured frame and makes the social assets from reviewed media (hola#698).

#### Task 43: Prepare article series: introduction, one front door, capability contracts, upgrade safety, agents/private MCP (conditional), app contribution.

- Evidence `pass` at `31dbfe4` on 2026-12-15: `bun run --cwd packages/release launch drafts <private drafts directory>` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Six article drafts (introduction, one front door, capability contracts, upgrades, agents and private MCP, packaging) and a six-part series plan, kept private: every claim identifier is registered and not cut, each claims table matches its text and the current ledger, no unlisted hosts, no sanitization findings. The agents and private MCP part is marked contingent on the real-tailnet validation.
  - hola#593
- Blocker (open) since 2026-12-15: The agents and private MCP article is contingent: private Tailscale ingress has never been verified on a real tailnet. Removable by: The real-tailnet validation passes (hola#593); until then the series runs with five parts.
- Blocker (open) since 2026-12-15: The series depends on a qualified, signed release and on owner review of the drafts. Removable by: Gate G02 passes, hola#652 ships a signed release, and the owner approves each draft after re-running the drafts validation.

#### Task 44: Establish GitHub Discussions or a documented community channel, support and moderation workflow; defer Discord until demand.

- Evidence `pass` at `31dbfe4` on 2026-12-15: `bun run --cwd packages/release test (launch-community.test.ts) and docs check` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Community entry point (spec 019): GitHub Discussions categories help, requests, showcase and announcements with one form each in .github/DISCUSSION_TEMPLATE/, docs/community/discussions.md (category plan, owner steps) and docs/community/guidelines.md (help, requests, showcase, contributing, moderation including vulnerabilities posted in public). Security stays private through SECURITY.md; no Discord or other chat prerequisite (Discord deferred). SUPPORT.md, CONTRIBUTING.md and the issue chooser point to it.
- Evidence `pass` at `31dbfe4` on 2026-12-15: `gh api repos/try-hola/hola --jq .has_discussions` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Discussions is enabled on try-hola/hola. The categories themselves could not be listed or created (no GraphQL access and no settings access from this environment).
  - hola#699
- Blocker (open) since 2026-12-15: The four Discussions categories with the committed slugs do not exist yet, so the forms do not apply. Removable by: Owner creates the categories (docs/community/discussions.md, owner steps) and checks each form (hola#699).
- Blocker (open) since 2026-12-15: Private vulnerability reporting is disabled, so the documented private route is the "Security contact request" fallback. Removable by: Owner enables private vulnerability reporting (hola#375, ledger task 38).

#### Gate G02

- Evidence `blocked` at `d9d22ad` on 2026-12-14: `see ledger task(s) 13, 15` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - Not verified. Mirrors the open blockers of task(s) 13, 15.
- Blocker (open) since 2026-12-14: No Docker daemon in the authoring environment: `bun run test:integration` was not run here. Integration remains unverified until CI runs it. Removable by: The first CI run of integration.yml on the PR for this branch (green, with a Docker daemon).
- Blocker (open) since 2026-12-14: No Proxmox endpoint or self-hosted runner: no real `bin/vm-qualify` run exists, so there is no real-host bootstrap, update or recovery evidence. Removable by: Owner provides the infrastructure listed in docs/release/README.md (Proxmox token, template VM, `hola-qualify` runner, test CA) and a real run is committed.
- Blocker (open) since 2026-12-14: The default suite is not hermetic: catalog-oci.test.ts fetches httpbin.org and its catch-all tests cannot fail (try-hola/hola#634). Removable by: hola#634 resolved.
- Blocker (open) since 2026-12-14: `integration` is not a required check until it has 10 consecutive green runs on main (try-hola/hola#635, owner action). Removable by: Owner marks the check required after 10 green runs.
- Blocker (open) since 2026-12-14: Planning only: no stable-channel candidate is designated. The proposal (cli-v0.11.0-rc.18 as candidate; the plan of record calls cli-v0.10.0 the baseline, which is 106 commits behind main) awaits an owner decision. Removable by: Owner designates the candidate; a real `bin/vm-qualify` report for it is committed.

#### Gate G12

- Evidence `blocked` at `d9d22ad` on 2026-12-14: `see ledger task(s) 38` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - Not verified. Mirrors the open blockers of task(s) 38.
- Blocker (open) since 2026-12-14: try-hola/hola: required-reviews is absent (required_approving_review_count: 0). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/hola: dependabot-alerts is unverifiable (HTTP 403 (needs admin access)). Removable by: Owner verifies manually in repository settings (repos/try-hola/hola/vulnerability-alerts) with a token that can read it.
- Blocker (open) since 2026-12-14: try-hola/hola: private-vuln-reporting is absent (enabled: false). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/private-vulnerability-reporting).
- Blocker (open) since 2026-12-14: try-hola/hola: code-of-conduct is absent (files.code_of_conduct is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/community/profile).
- Blocker (open) since 2026-12-14: try-hola/hola: hangar-run is unverifiable (not performed by this check). Removable by: Owner verifies manually in repository settings (n/a (manual)) with a token that can read it.
- Blocker (open) since 2026-12-14: try-hola/apps: branch-protection is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: required-checks is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: required-reviews is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: force-push-blocked is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: secret-scanning is absent (disabled). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps .security_and_analysis.secret_scanning.status).
- Blocker (open) since 2026-12-14: try-hola/apps: push-protection is absent (disabled). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps .security_and_analysis.secret_scanning_push_protection.status).
- Blocker (open) since 2026-12-14: try-hola/apps: dependabot-alerts is unverifiable (HTTP 403 (needs admin access)). Removable by: Owner verifies manually in repository settings (repos/try-hola/apps/vulnerability-alerts) with a token that can read it.
- Blocker (open) since 2026-12-14: try-hola/apps: private-vuln-reporting is absent (enabled: false). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/private-vulnerability-reporting).
- Blocker (open) since 2026-12-14: try-hola/apps: codeowners is absent (no CODEOWNERS file). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/contents/.github/CODEOWNERS | repos/try-hola/apps/contents/CODEOWNERS | repos/try-hola/apps/contents/docs/CODEOWNERS).
- Blocker (open) since 2026-12-14: try-hola/apps: security-policy is absent (no SECURITY.md). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/contents/SECURITY.md | repos/try-hola/apps/contents/.github/SECURITY.md | repos/try-hola/apps/contents/docs/SECURITY.md).
- Blocker (open) since 2026-12-14: try-hola/apps: contributing is absent (files.contributing is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/community/profile).
- Blocker (open) since 2026-12-14: try-hola/apps: code-of-conduct is absent (files.code_of_conduct is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/community/profile).
- Blocker (open) since 2026-12-14: try-hola/apps: hangar-run is unverifiable (not performed by this check). Removable by: Owner verifies manually in repository settings (n/a (manual)) with a token that can read it.
- Blocker (open) since 2026-12-14: Hangar governance run not performed: the Hangar tooling is not available to this environment. Removable by: Owner runs the Hangar governance checks across both repositories and records the result.

## Prompt matrix

Each task has exactly one owning prompt. Contributions and gate coverage are derived from the ledger.

| Prompt | Workstream | Owns tasks | Contributes to | Gates touched | Depends on | Shared contracts |
| --- | --- | --- | --- | --- | --- | --- |
| 01 | Launch baseline and qualification harness | 13, 15, 38 | - | G02, G12 | - | - |
| 02 | Network and privilege boundaries | 01, 02, 03, 04 | - | G03, G04 | 01 | deployment, manifest and grant contracts |
| 03 | Artifact trust and publishing | 05, 29 | 38 | G05, G12 | 01, 02 | trust policy (aligns with 02) |
| 04 | Safe lifecycle and host recovery | 07, 08, 09, 10, 11 | - | G03, G06, G08 | 01, 02 | deployment, manifest and grant contracts (interface changes coordinated with 02) |
| 05 | Compatibility and ingress qualification | 12, 14, 20, 25 | - | G08, G09 | 01, 02 | deployment, manifest and grant contracts (final isolation tests after 02) |
| 06 | First-run and operational UX | 16, 17, 18, 19, 21, 22, 23, 24 | - | G01, G08 | 01, 02, 04, 05 | - |
| 07 | Catalog qualification and contribution | 26, 27, 28, 30 | - | G07, G09, G12 | 01, 02, 03, 04, 05 | - |
| 08 | Docs, governance and final security regression | 06, 31, 32, 33, 34, 35, 36, 37, 39 | 38 | G01, G03, G09, G11, G12 | 01, 02, 03, 04, 05, 06, 07 | - |
| 09 | Site, announcement and community | 40, 41, 42, 43, 44 | - | G11, G12 | 01, 07, 08 | - |
| 10 | Preview, release and go/no-go | 45 | 15 | all (go/no-go sign-off) | 02, 03, 04, 05, 06, 07, 08, 09 | - |
