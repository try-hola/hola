# Release readiness ledger

> Generated from `docs/release/ledger.json` - do not edit. Regenerate with `bun run --cwd packages/release ledger render`.

Plan of record: https://app.notion.com/p/434acfdc54e8816a8922ea9da6d28a1c (reviewed 2026-12-12).

## Summary

| Status | Tasks | Gates |
| --- | --- | --- |
| Not started | 1 | 0 |
| In progress | 23 | 12 |
| In review | 20 | 0 |
| Verified | 0 | 0 |
| Deferred | 1 | 0 |

## P0 tasks

### Security and trust

| ID | Title | Owner | Status | Risk | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | Isolate app networks and platform services; direct app-to-app and auth database access denied unless explicitly authorized; preserve ingress, scoped provider APIs and migration safety. | TBD | In review | security/high | 02 | G03, G04 | [hola#480](https://github.com/try-hola/hola/issues/480) | 4 | 4 |
| 02 | Replace privileged-container warning with declared, narrowly scoped operator consent; Gitea runner and Running Man need explicit policy or safe alternatives. | TBD | In review | security/high | 02 | G03, G04 | [hola#522](https://github.com/try-hola/hola/issues/522) | 3 | 4 |
| 03 | Review, grant and revoke provider privileges at install/upgrade/runtime; no silent Backrest loss or privilege gain; reconcile legacy grants. | TBD | In review | security/high | 02 | G03, G04 | [hola#531](https://github.com/try-hola/hola/issues/531), [hola#500](https://github.com/try-hola/hola/issues/500) | 3 | 3 |
| 04 | Close secret exposure through app-visible .hola/env.json, backups, logs, non-admin API and admin-key cookies; opaque revocable server sessions; redaction. | TBD | In review | security/high | 02 | G03 | [hola#478](https://github.com/try-hola/hola/issues/478), [hola#525](https://github.com/try-hola/hola/issues/525), [hola#438](https://github.com/try-hola/hola/issues/438) | 3 | 6 |
| 05 | Sign CLI, Compose archives, platform images and official catalog OCI bundles; publish checksums, SBOMs, provenance, image scans and visible verification verdicts; define custom vs official trust. | TBD | In progress | security/high | 03 | G05 | [hola#527](https://github.com/try-hola/hola/issues/527), [hola#528](https://github.com/try-hola/hola/issues/528), [hola#552](https://github.com/try-hola/hola/issues/552), [hola#551](https://github.com/try-hola/hola/issues/551) | 12 | 6 |
| 06 | Revalidate all 16 September findings against release candidate; real-host negative tests, no unresolved high-impact risks. | TBD | In review | security/high | 08 | G03 | [hola#691](https://github.com/try-hola/hola/issues/691), [hola#536](https://github.com/try-hola/hola/issues/536), [hola#549](https://github.com/try-hola/hola/issues/549), [hola#551](https://github.com/try-hola/hola/issues/551), [hola#552](https://github.com/try-hola/hola/issues/552), [hola#534](https://github.com/try-hola/hola/issues/534), [hola#535](https://github.com/try-hola/hola/issues/535) | 3 | 3 |

### Reliability and release

| ID | Title | Owner | Status | Risk | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 07 | Refuse unavailable versions before activation; qualify migration waypoints, required snapshots and data-aware rollback. | TBD | In progress | data-loss/high | 04 | G03, G08 | [hola#562](https://github.com/try-hola/hola/issues/562), [hola#284](https://github.com/try-hola/hola/issues/284), [apps#45](https://github.com/try-hola/apps/issues/45) | 4 | 4 |
| 08 | Coordinate backup prepare/finalize with lifecycle locks; immutable release targets; atomic provider restore with original retained on failure. | TBD | In progress | data-loss/high | 04 | G03 | [hola#539](https://github.com/try-hola/hola/issues/539), [hola#540](https://github.com/try-hola/hola/issues/540), [hola#538](https://github.com/try-hola/hola/issues/538) | 4 | 4 |
| 09 | Reconcile interrupted deployment state with Docker at startup; actionable retry/recovery, host reboot behavior. | TBD | In progress | data-loss/high | 04 | G08 | [hola#542](https://github.com/try-hola/hola/issues/542), [apps#134](https://github.com/try-hola/apps/issues/134) | 4 | 3 |
| 10 | Handle full disk, pull hangs, bounded cancellation, queue recovery, storage preflight and safe retention. | TBD | In progress | data-loss/high | 04 | G03 | [hola#573](https://github.com/try-hola/hola/issues/573), [hola#413](https://github.com/try-hola/hola/issues/413) | 4 | 4 |
| 11 | Demonstrate full replacement-host recovery of app data, state, secrets and authentication; solve/document backup provider bootstrap. | TBD | In progress | data-loss/high | 04 | G06 | [hola#499](https://github.com/try-hola/hola/issues/499) | 3 | 4 |
| 12 | Enforce per-bundle version platform compatibility via minHolaVersion; unknown required capabilities fail closed, optional extras documented. | TBD | In progress | security/medium | 05 | G08 | [hola#417](https://github.com/try-hola/hola/issues/417) | 4 | 3 |
| 13 | Gate release on real-Docker, browser, bootstrap, update and recovery tests; eliminate flakes. | TBD | In progress | security/medium | 01 | G02 | [hola#244](https://github.com/try-hola/hola/issues/244), [hola#543](https://github.com/try-hola/hola/issues/543), [hola#532](https://github.com/try-hola/hola/issues/532), [hola#634](https://github.com/try-hola/hola/issues/634), [hola#635](https://github.com/try-hola/hola/issues/635) | 8 | 3 |
| 14 | Validate real-tailnet V1–V10 plus SC-001/009, or explicitly mark experimental and exclude from supported claims. | TBD | In progress | security/medium | 05 | G09 | [hola#593](https://github.com/try-hola/hola/issues/593) | 3 | 2 |
| 15 | Select and qualify a stable-channel public beta release; pin documented installs to tested artifacts and publish notes, rollback instructions and known limits. | TBD | In progress | - | 01 | G02 | - | 4 | 3 |

## P1 tasks

### First-time user experience

| ID | Title | Owner | Status | Risk | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 16 | Guided first install with up-front Docker, DNS/TLS, resource and port checks. | TBD | In review | - | 06 | G01 | [hola#681](https://github.com/try-hola/hola/issues/681), [hola#684](https://github.com/try-hola/hola/issues/684) | 5 | 3 |
| 17 | Validate LAN-only installation with trusted TLS and SSO, no public IP/port-forward requirement. | TBD | In review | - | 06 | G01 | [hola#452](https://github.com/try-hola/hola/issues/452), [hola#681](https://github.com/try-hola/hola/issues/681) | 5 | 2 |
| 18 | CLI usability sweep: stale catalog, refresh, credentials hangs, missing logs and job error, noninteractive uninstall, correct credentials hints. | TBD | In review | - | 06 | - | [hola#614](https://github.com/try-hola/hola/issues/614), [hola#615](https://github.com/try-hola/hola/issues/615), [hola#616](https://github.com/try-hola/hola/issues/616), [hola#617](https://github.com/try-hola/hola/issues/617), [hola#618](https://github.com/try-hola/hola/issues/618), [hola#619](https://github.com/try-hola/hola/issues/619), [hola#620](https://github.com/try-hola/hola/issues/620), [hola#681](https://github.com/try-hola/hola/issues/681) | 3 | 1 |
| 19 | Dashboard navigation, states, accessibility, mobile, job progress, destructive confirmations. | TBD | In progress | - | 06 | - | [hola#682](https://github.com/try-hola/hola/issues/682), [hola#673](https://github.com/try-hola/hola/issues/673), [hola#681](https://github.com/try-hola/hola/issues/681) | 4 | 2 |
| 20 | Correct named instance/hostname resolution and schema/CLI multi-instance consistency. | TBD | In progress | - | 05 | - | [hola#624](https://github.com/try-hola/hola/issues/624), [hola#453](https://github.com/try-hola/hola/issues/453), [apps#148](https://github.com/try-hola/apps/issues/148) | 3 | 1 |
| 21 | Hola-branded Authentik sign-in, understandable SSO modes and recovery. | TBD | In progress | - | 06 | G08 | [hola#408](https://github.com/try-hola/hola/issues/408) | 3 | 1 |
| 22 | Add doctor/diagnostic export with secrets removed, actionable errors. | TBD | In review | - | 06 | - | [hola#681](https://github.com/try-hola/hola/issues/681) | 5 | 2 |
| 23 | Consolidated operational visibility: failed jobs, app health, backup coverage, certificates and updates. | TBD | In progress | - | 06 | - | [hola#683](https://github.com/try-hola/hola/issues/683), [hola#681](https://github.com/try-hola/hola/issues/681) | 3 | 2 |
| 24 | Traefik dashboard opt-in, base-domain landing, resource defaults. | TBD | In review | - | 06 | - | [hola#546](https://github.com/try-hola/hola/issues/546), [hola#603](https://github.com/try-hola/hola/issues/603), [hola#681](https://github.com/try-hola/hola/issues/681) | 5 | 2 |
| 25 | Qualify large uploads and safe scoped timeout/body settings. | TBD | In progress | - | 05 | - | [hola#623](https://github.com/try-hola/hola/issues/623) | 2 | 2 |

### Catalog

| ID | Title | Owner | Status | Risk | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 26 | Qualify each of the 22 official catalog entries: anonymous pulls, install, ingress, auth, persistence, updates, backup/restore, privileges, resources, architecture and docs; record not applicable and not tested explicitly. | TBD | In progress | - | 07 | G07 | - | 5 | 6 |
| 27 | Define qualification status Verified / Community / Experimental independent of stable/RC/beta version channels; never label untested apps verified. | TBD | In progress | - | 07 | G07, G09 | - | 3 | 3 |
| 28 | Flagship deep qualification: Gitea, Immich, Paperless-ngx, Mealie, Backrest, Homepage, Dozzle, Omnigraph; keep Omnigraph private-ingress demo contingent on real-tailnet validation. | TBD | In progress | - | 07 | G07 | - | 2 | 4 |
| 29 | Harden publishing: protected main with catalog regeneration exception, SHA-pinned actions, immutable release versions, public GHCR visibility, signed bundles; Renovate notify-only. | TBD | In progress | - | 03 | G05 | - | 5 | 3 |
| 30 | Reconcile stale app requests and build contributor packaging tutorial, manifest/schema reference, update and review checklist. | TBD | In progress | - | 07 | G12 | [apps#25](https://github.com/try-hola/apps/issues/25), [apps#27](https://github.com/try-hola/apps/issues/27), [apps#28](https://github.com/try-hola/apps/issues/28), [apps#33](https://github.com/try-hola/apps/issues/33), [apps#34](https://github.com/try-hola/apps/issues/34) | 2 | 2 |

### Documentation and governance

| ID | Title | Owner | Status | Risk | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 31 | Reconcile README, operations, architecture, PRD, ADR statuses and Notion against actual release; distinguish manual platform backup from provider restore, native/forward-auth/LDAP coverage and experimental features. | TBD | In review | - | 08 | G09, G11 | - | 2 | 2 |
| 32 | Tested public quickstart independent of maintainer knowledge. | TBD | In review | - | 08 | G01 | [hola#692](https://github.com/try-hola/hola/issues/692), [hola#695](https://github.com/try-hola/hola/issues/695) | 2 | 2 |
| 33 | Supported host OS, CPU architecture, Docker/Compose, RAM, disk, DNS/TLS matrix; distinguish tested from theoretical. | TBD | In review | - | 08 | G09 | - | 2 | 1 |
| 34 | Operator handbook: install, update, backup, restore, migrate, credential rotation, troubleshoot, uninstall. | TBD | In review | - | 08 | G12 | [hola#693](https://github.com/try-hola/hola/issues/693) | 2 | 2 |
| 35 | Security model: trusted operator, Docker socket, app isolation, grants, trust policy, exposure and authentication limits. | TBD | In review | - | 08 | G12 | - | 3 | 1 |
| 36 | Extension docs: OCI bundles, manifests, capability contracts, custom catalogs, CLI/SDK/API, only existing MCP capabilities. | TBD | In review | - | 08 | G12 | - | 2 | 1 |
| 37 | Release, support, security maintenance, changelog, prerelease and breaking-change policies. | TBD | In review | - | 08 | G12 | - | 3 | 1 |
| 38 | Run Hangar governance checks across both repos; verify protected main, code review, dependency/secret scanning, private disclosure, CODEOWNERS, community policies. | TBD | In progress | - | 01 | G12 | [hola#375](https://github.com/try-hola/hola/issues/375) | 5 | 22 |
| 39 | Public content audit incl. history, logs, images and examples; redact secrets/private infrastructure details, rotate any confirmed exposed credentials, escalate destructive history rewrite for approval. | TBD | In review | - | 08 | G12 | [hola#694](https://github.com/try-hola/hola/issues/694) | 2 | 2 |

### Marketing and community

| ID | Title | Owner | Status | Risk | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 40 | Refresh positioning around consolidated and integrated home lab rather than a Compose wrapper; update September announcement. | TBD | In review | - | 09 | G11 | - | 4 | 3 |
| 41 | Finish minimal public website with release-specific install CTA, features, documentation, GitHub links and catalog preview generated from official catalog. | TBD | Not started | - | 09 | G11 | - | 0 | 1 |
| 42 | Create sanitized current screenshots, architecture diagram, short install GIF, 2–3 minute workflow demo, social assets and announcement copy. | TBD | In progress | - | 09 | G11 | [hola#698](https://github.com/try-hola/hola/issues/698) | 5 | 3 |
| 43 | Prepare article series: introduction, one front door, capability contracts, upgrade safety, agents/private MCP (conditional), app contribution. | TBD | In review | - | 09 | - | [hola#593](https://github.com/try-hola/hola/issues/593) | 3 | 3 |
| 44 | Establish GitHub Discussions or a documented community channel, support and moderation workflow; defer Discord until demand. | TBD | Deferred | - | 09 | G12 | [hola#375](https://github.com/try-hola/hola/issues/375), [hola#699](https://github.com/try-hola/hola/issues/699) | 4 | 0 |
| 45 | Invitation-only preview with about 5–10 users across hardware/experience; observe unaided installation, collect feedback, fix blockers, requalify before announcing. | TBD | In progress | - | 10 | G01, G10 | - | 3 | 3 |

## Gates

| Gate | Title | Status | Tasks | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- |
| G01 | An unfamiliar user installs Hola from public instructions and opens their first app without help. | In progress | 16, 17, 32, 45 | 1 | 2 |
| G02 | Designated release passes real-host Docker, browser, bootstrap/update and recovery qualification; exact build pinned. | In progress | 13, 15 | 4 | 4 |
| G03 | No unresolved critical/high-impact security or data-loss issues in supported configurations. | In progress | 01, 02, 03, 04, 06, 07, 08, 10 | 1 | 1 |
| G04 | App/control-plane boundaries and privilege grants validated with positive and negative tests. | In progress | 01, 02, 03 | 1 | 1 |
| G05 | Official release artifacts and bundles have verifiable provenance; tampering refused according to documented policy. | In progress | 05, 29 | 2 | 1 |
| G06 | Replacement-host disaster recovery demonstrated, including backup provider and SSO/secret handling. | In progress | 11 | 1 | 1 |
| G07 | Each advertised catalog entry meets published qualification status with dated evidence. | In progress | 26, 27, 28 | 1 | 1 |
| G08 | Authentication, upgrades, rollback and uninstall work as documented, including interruption/failure. | In progress | 07, 09, 12, 21 | 1 | 1 |
| G09 | Experimental/unsupported features and known limitations are clearly identified. | In progress | 14, 27, 31, 33 | 1 | 1 |
| G10 | External preview users have successfully installed and operated Hola; critical feedback resolved and retested. | In progress | 45 | 1 | 1 |
| G11 | Website, release, README, catalog and announcement describe the same qualified product. | In progress | 31, 40, 41, 42 | 1 | 2 |
| G12 | Support, contribution and private vulnerability reporting are ready. | In progress | 30, 34, 35, 36, 37, 38, 39, 44 | 3 | 17 |

## Requirements

Added by the owner after the plan of record. `docs/release/decisions.json` says which decision needs each one.

| Requirement | Title | Owner | Status | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- |
| R01 | MCP (the AI tools) is a supported feature, no longer experimental and off by default, in the build being announced. | TBD | In progress | 0 | 2 |

## Evidence and blockers

#### Task 01: Isolate app networks and platform services; direct app-to-app and auth database access denied unless explicitly authorized; preserve ingress, scoped provider APIs and migration safety.

- Notes: Spec 012 US1. PR stacked on 011. Per-app networks, Traefik/hola-server/Authentik attached per app, identity DB on internal network, HOLA_APP_NETWORK_ISOLATION=legacy rollback. Anchors re-read with gh api on 2026-12-15: hola#480 closed.
- Evidence `pass` (pass 2995, fail 0, skip 6) at `04519ed` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green on branch 012-app-isolation-grants: server 2093 pass / 0 fail, web 430 passed, cli 420 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities. Task tests: compose-network/platform-attachment/compose-validate unit tests, isolation migration tests (packages/server/src/__tests__)
- Evidence `blocked` at `04519ed` on 2026-12-15: `bun --cwd packages/server test src/__tests__/integration/app-network-isolation.it.ts` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - NOT RUN: Docker-gated real-network test (cross-app denial, identity-DB denial, ingress, contract channel, re-attach, detach); no Docker daemon here.
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#480 closed. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: real-host negative isolation (an app container cannot reach the platform API or Authentik database). This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: Docker-gated app-network-isolation.it.ts (8 cases) not run: no Docker daemon in the implementing environment Removable by: A CI or host run with Docker executing the integration suite
- Blocker (open) since 2026-12-15: Real-host migration enforce <-> legacy and rollback not exercised Removable by: bin/vm-qualify run on a Proxmox host against a candidate built from this branch
- Blocker (closed) since 2026-12-15: ADR 0008 is Proposed and the Principle I constitution amendment is drafted, not applied. Closed: owner ratified 2026-12-17 (ADR 0008 Accepted; constitution 2.2.0 applied to .specify/memory/constitution.md in spec 002 slice 02). The real-host validation stays open below. Removable by: Owner ratification of ADR 0008 and specs/012-app-isolation-grants/constitution-amendment.md
- Blocker (open) since 2026-12-15: Deferred hardening: path-scoped contract channel (hola#660); spec 002 MCP must use a declared attachment (hola#661) Removable by: Those issues closed or explicitly deferred by the owner
- Blocker (open) since 2026-12-15: No real-host evidence: real-host negative isolation (an app container cannot reach the platform API or Authentik database). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed. The missing harness cases are tracked in hola#716.

#### Task 02: Replace privileged-container warning with declared, narrowly scoped operator consent; Gitea runner and Running Man need explicit policy or safe alternatives.

- Notes: Spec 012 US2. privileged is a declared, consented per-service grant; undeclared refused, unconsented refused, missing grant at materialize composes down. Anchors re-read with gh api on 2026-12-15: hola#522 closed.
- Evidence `pass` (pass 2995, fail 0, skip 6) at `04519ed` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green on branch 012-app-isolation-grants: server 2093 pass / 0 fail, web 430 passed, cli 420 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities. Task tests: deployments/grant-model.test.ts (14), compose-validate privileged cases, InstallWizard.elevated.test.tsx
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#522 closed. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: real-host check that a privileged service needs and receives explicit operator consent. This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: Catalog manifests declaring privileged services (gitea 3.0.1, running-man 0.1.5) not yet published Removable by: Merge of the try-hola/apps 012-app-isolation-grants PR and the catalog publish workflow
- Blocker (open) since 2026-12-15: Real-host migration enforce <-> legacy and rollback not exercised Removable by: bin/vm-qualify run on a Proxmox host against a candidate built from this branch
- Blocker (open) since 2026-12-15: Gitea runner and Running Man still need privileged (consented, not removed): hola#657 Removable by: Safer runtime found or documented per hola#657
- Blocker (open) since 2026-12-15: No real-host evidence: real-host check that a privileged service needs and receives explicit operator consent. Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed. The missing harness cases are tracked in hola#716.

#### Task 03: Review, grant and revoke provider privileges at install/upgrade/runtime; no silent Backrest loss or privilege gain; reconcile legacy grants.

- Notes: Spec 012 US3. Upgrade grant delta with 409 GRANT_CONSENT_REQUIRED, grant/revoke endpoints with restart, append-only grantHistory, legacy grants decay on release change. Anchors re-read with gh api on 2026-12-15: hola#531 closed; hola#500 closed.
- Evidence `pass` (pass 2995, fail 0, skip 6) at `04519ed` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green on branch 012-app-isolation-grants: server 2093 pass / 0 fail, web 430 passed, cli 420 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities. Task tests: deployments/grant-lifecycle.test.ts (9), auth/credential-boundaries.test.ts grant-capability cases, cli grants.test.ts (6), DeploymentDetail upgrade-grants test
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#531 closed; hola#500 closed. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: real-host grant review, grant and revoke at install, upgrade and runtime. This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: Real-host migration enforce <-> legacy and rollback not exercised Removable by: bin/vm-qualify run on a Proxmox host against a candidate built from this branch
- Blocker (open) since 2026-12-15: Dashboard grants panel (revoke / grant / history) deferred: hola#662; API, SDK and CLI ship it Removable by: hola#662 closed
- Blocker (open) since 2026-12-15: No real-host evidence: real-host grant review, grant and revoke at install, upgrade and runtime. Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed. The missing harness cases are tracked in hola#716.

#### Task 04: Close secret exposure through app-visible .hola/env.json, backups, logs, non-admin API and admin-key cookies; opaque revocable server sessions; redaction.

- Notes: Spec 012 US4. Opaque revocable sessions (existing sessions logged out once on upgrade), login throttle, log redaction by value, non-admin authz sweep, #438 discovery documented, #648 draft PATCH allowlist. Anchors re-read with gh api on 2026-12-15: hola#478 open; hola#525 closed; hola#438 closed.
- Evidence `pass` (pass 2995, fail 0, skip 6) at `04519ed` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green on branch 012-app-isolation-grants: server 2093 pass / 0 fail, web 430 passed, cli 420 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities. Task tests: auth sessions/login-limit/redaction tests, auth/credential-boundaries.test.ts (21), drafts/read-only-fields.test.ts (3)
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#478 open; hola#525 closed; hola#438 closed. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: real-host check that no secret is visible to apps, backups, logs or non-admin API clients. This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: env.json is plaintext at rest (location and 0600 documented): hola#656 needs spec 014 key custody Removable by: hola#656 closed
- Blocker (open) since 2026-12-15: Snapshot archives embedding env.json not yet 0600: hola#659 (spec 014 owns snapshot-fs.ts) Removable by: hola#659 closed by spec 014
- Blocker (open) since 2026-12-15: #478 item 3 (identity record describes attempted release, omits grants): hola#658 Removable by: hola#658 closed
- Blocker (open) since 2026-12-15: No generic response-body secret sweep over every GET: hola#663 Removable by: hola#663 closed
- Blocker (open) since 2026-12-15: Real-host migration enforce <-> legacy and rollback not exercised Removable by: bin/vm-qualify run on a Proxmox host against a candidate built from this branch
- Blocker (open) since 2026-12-15: No real-host evidence: real-host check that no secret is visible to apps, backups, logs or non-admin API clients. Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed. The missing harness cases are tracked in hola#716.

#### Task 05: Sign CLI, Compose archives, platform images and official catalog OCI bundles; publish checksums, SBOMs, provenance, image scans and visible verification verdicts; define custom vs official trust.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#527 open; hola#528 closed; hola#552 open; hola#551 open.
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
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#527 open; hola#528 closed; hola#552 open; hola#551 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release artifacts check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: signed supply chain: no signed release exists (hola#652, hola#695), so signature and provenance verification against produced artifacts cannot run. This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Evidence `blocked` at `df85383` on 2026-12-20: `bun run --cwd packages/release artifacts check --catalog <apps>/catalog.json (try-hola/apps origin/main 8889119)` [devcontainer (Linux, no Docker daemon, no cosign, Sigstore TUF hosts blocked by the session proxy), Bun 1.3.14]
  - hola#652 step 1 (apps signing + backfill) observed: anonymous read-only GHCR check finds 36/36 references pullable and 32/36 carrying a cosign signature artifact (34 catalog refs + server/web :latest). Unsigned: ghcr.io/try-hola/remo 0.11.0-beta.1 and 0.11.0-beta.2, and server:latest / web:latest (:latest moves only on a stable release, so it still names a pre-signing digest). Presence of a signature artifact only; cosign verify against the official identity is NOT RUN here (no cosign, Sigstore TUF hosts blocked). Not a pass: 4 refs remain unsigned.
  - docs/release/artifact-trust.json
- Evidence `blocked` at `4d22d97` on 2026-12-23: `bun run --cwd packages/release artifacts check --catalog <apps>/catalog.json (try-hola/apps origin/main f1c86a8)` [Claude Code cloud container (Linux, no cosign, Sigstore TUF hosts blocked by the session proxy), Bun 1.3.14]
  - After remo's removal from the catalog (try-hola/apps#315): 37 references (35 catalog refs for 31 apps + server/web :latest), 37 anonymously pullable, 35 carrying a cosign signature artifact; unsigned only server:latest and web:latest. SBOM and scan attestations present on 32; the 6 bundles published since spec 023 that are not grandfathered are 100% covered; 29 grandfathered. No remo reference remains. Presence of signature and attestation artifacts only; cosign verify against the official identity is NOT RUN here.
  - docs/release/artifact-trust.json
- Evidence `pass` at `df85383` on 2026-12-20: `verifyChecksumsBundle (packages/cli/src/lib/release-verify.ts, embedded trusted root, offline) over SHA256SUMS + SHA256SUMS.sigstore.json of cli-v0.11.0-rc.19; sha256sum -c --ignore-missing SHA256SUMS` [devcontainer (Linux, no Docker daemon, no cosign, Sigstore TUF hosts blocked by the session proxy), Bun 1.3.14; release assets read with gh api (read-only)]
  - hola#652 step 3 partly observed: cli-v0.11.0-rc.19 (pre-release, published 2026-12-20) ships SHA256SUMS, SHA256SUMS.sigstore.json, two SPDX SBOMs, the Compose archive and four CLI binaries. The CLI's own in-process verifier reports SHA256SUMS verified, signed by https://github.com/try-hola/hola/.github/workflows/cli-release.yml@refs/tags/cli-v0.11.0-rc.19; hola-compose-0.11.0-rc.19.tar.gz and hola-linux-x64 match their SHA256SUMS lines. The release notes name the server and web image digests; an anonymous probe finds a cosign signature artifact for both. NOT RUN: cosign verify of the two image digests (no cosign here) and gh attestation verify (fails: tuf-repo.github.com and tuf-repo-cdn.sigstore.dev blocked by the session proxy).
  - docs/release/ARTIFACT_TRUST.md
- Evidence `pass` (pass 6462, fail 0, skip 6) at `e623696` on 2026-12-22: `bun run test` [devcontainer (Linux, Docker daemon, no cosign; Sigstore TUF and Rekor hosts blocked by the session proxy), Bun 1.3.14, branch 023-catalog-supply-chain on e623696 before commit]
  - Spec 023, hermetic: cosign stubbed at the command runner. Server verifies SBOM and scan attestations with the bundle signature's trust root; under required an official, non-grandfathered bundle without both verified is refused (SUPPLY_CHAIN_VERIFICATION_FAILED), optional warns, custom sources are never refused for them; grandfather list frozen by hash; API, CLI and dashboard surfaces. Server 4553 pass, web 598 pass, cli 849 pass (6 skipped), release 462 pass. Proves nothing about Sigstore or any published bundle.
  - packages/server/src/__tests__/bundles/supply-chain-policy.test.ts
  - packages/server/src/__tests__/supply-chain-sbom-route.test.ts
  - packages/release/src/__tests__/supply-chain-grandfather.test.ts
- Evidence `blocked` at `e623696` on 2026-12-22: `bun run --cwd packages/release artifacts check --catalog <apps>/catalog.json` [devcontainer (Linux, Docker daemon, no cosign; Sigstore TUF and Rekor hosts blocked by the session proxy), Bun 1.3.14, branch 023-catalog-supply-chain on e623696 before commit]
  - Anonymous read-only GHCR check (schema 2): 37/37 references pullable, 35 signed, 0 SBOM and 0 scan attestations; 35 catalog references are on the provisional grandfather list. Presence only; no attestation exists yet because the attesting publish workflow is not merged.
  - docs/release/artifact-trust.json
- Blocker (closed) since 2026-12-15: No artifact has been keyless-signed yet: the first signed cli-v* release and real verification of its SHA256SUMS, image digests and attestations (cosign verify-blob / cosign verify / gh attestation verify) against the produced artifacts are owed. Closed 2026-12-20: cli-v0.11.0-rc.19 is keyless-signed and its SHA256SUMS verifies; the image and attestation verification still owed is the blocker below. Removable by: Owner cuts the first release containing spec 013 and runs the commands in docs/release/ARTIFACT_TRUST.md "Verify by hand" (hola#652).
- Blocker (closed) since 2026-12-15: Official catalog bundles are unsigned until the apps hardening PR merges and the signing backfill (workflow_dispatch on main, empty package) runs; artifacts check reads 0/26 signed. Closed 2026-12-20: the backfill is observed, artifacts check reads 32/36 signed; the remainder is the blocker below. Removable by: Owner merges the try-hola/apps PR, runs the backfill, re-runs artifacts check and commits docs/release/artifact-trust.json (hola#652).
- Blocker (open) since 2026-12-15: Reduced server image not built for real: docker build (amd64+arm64), HEALTHCHECK, final size, the Trivy scan result on the built images and a bin/vm-qualify pass need a Docker daemon and the Proxmox lane. Removable by: Owner runs image-scan.yml / the release scan job and bin/vm-qualify with the new image (hola#652, hola#551, hola#552).
- Blocker (open) since 2026-12-15: Server verification against the real signed catalog (official stable + pre-release verified, custom source unverifiable, warm-cache fromCache) has not run on a VM. Removable by: Owner installs on a qualification VM after the backfill and records the verdicts (hola#652).
- Blocker (closed) since 2026-12-15: No real-host evidence: signed supply chain: no signed release exists (hola#652, hola#695), so signature and provenance verification against produced artifacts cannot run. Closed 2026-12-20: a signed release now exists (cli-v0.11.0-rc.19); what is still unverified is tracked by the blockers below. Removable by: The owner publishes the first signed release and the apps signing backfill (hola#652).
- Blocker (open) since 2026-12-20: Real verification of the signed images and attestations is owed: cosign verify of the cli-v0.11.0-rc.19 server and web image digests against the cli-release identity, and gh attestation verify of the release assets and images. Not runnable here (no cosign; Sigstore TUF hosts blocked). Removable by: Owner runs the image and attestation commands in docs/release/ARTIFACT_TRUST.md "Verify by hand" against cli-v0.11.0-rc.19 or later and records the result (hola#652).
- Blocker (closed) since 2026-12-20: 4/36 references read unsigned on 2026-12-20: ghcr.io/try-hola/remo 0.11.0-beta.1 and 0.11.0-beta.2, and server:latest / web:latest. With HOLA_SIGNATURE_POLICY unset, a server that includes the official-catalog required default refuses those two remo versions from the official source. Removable by: Owner signs or withdraws the two remo pre-releases, and the first stable signed release moves :latest; then re-run artifacts check (hola#652).
- Blocker (open) since 2026-12-23: 2/37 references read unsigned on 2026-12-23 (artifacts check against try-hola/apps main f1c86a8): server:latest and web:latest. :latest moves only on a stable release, so it still names a pre-signing digest. Every catalog bundle reference carries a signature artifact. Removable by: The first stable signed release moves :latest; then re-run artifacts check (hola#652).
- Blocker (open) since 2026-12-22: No bundle carries SBOM or scan attestations, and none has been verified against Sigstore: cosign attest in CI, the server's verify-attestation flags and packages/server/src/__tests__/integration/supply-chain.it.ts are all NOT RUN. Removable by: Owner approves and merges the try-hola/apps spec 023 change, then runs the integration test with HOLA_IT_ATTESTED_BUNDLE naming an attested pre-release.
- Blocker (closed) since 2026-12-22: The grandfather list is provisional (generated against the catalog before the apps merge). Removable by: After the apps merge and before the hola merge, rerun packages/release supply-chain grandfather and update the pinned hash in the same commit. Done 2026-12-23 against try-hola/apps 611cd06 (the merge of try-hola/apps#280): same 35 references and digests, pinned hash unchanged.
- Blocker (open) since 2026-12-22: Grandfathered bundles have no attestations (optional backfill, try-hola/apps#306) and the scheduled rescan has not run yet. (No bot exception is needed: try-hola/apps main has no branch protection, checked 2026-12-23.) Removable by: Owner approves the backfill dispatch; the weekly rescan runs on its schedule or by owner-approved dispatch.

#### Task 06: Revalidate all 16 September findings against release candidate; real-host negative tests, no unresolved high-impact risks.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#691 open; hola#536 open; hola#549 open; hola#551 open; hola#552 open; hola#534 open; hola#535 open.
- Evidence `pass` at `f9f5217` on 2026-12-15: `bun test <F01-F12,F15 regression files> (packages/server); bunx vitest run <3 page suites> (packages/web); bunx vitest run src/__tests__/deployment-actions.test.ts (packages/cli); bun run typecheck (packages/web); bun audit; bun test src/__tests__/september-findings.test.ts (packages/release)` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Hermetic regression of all 16 September findings on the candidate: server 347 pass (F01 17, F02 41, F03 39, F04 28, F05 43, F06 9, F07 28, F08 37, F09/F10 68, F11 6, F12 6, F15 25), web 96, CLI 28, web typecheck exit 0, bun audit no vulnerabilities, 5 new F13/F14/F16 invariant tests; 0 fail, 0 skip. Real-host re-verification NOT RUN for any finding.
  - docs/security/september-findings.md
  - packages/release/src/__tests__/september-findings.test.ts
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#691 open; hola#536 open; hola#549 open; hola#551 open; hola#552 open; hola#534 open; hola#535 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: real-host regression of the September findings F01-F16 on the candidate (hola#691). This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: Real-host regression of the 13 host-dependent September findings (F01-F12, F15) has not been run against the release candidate; hermetic evidence only. Removable by: A real-host run per hola#691 (Docker host, browser, signed registry, host restart with a backup provider), recorded here with the candidate SHA.
- Blocker (open) since 2026-12-15: Open residual issues from the September findings: #536 (F13 residue), #549 (F15 non-GNU tar); #551 and #552 were addressed by spec 013 but remain open. Removable by: Owner closes or re-scopes #536/#549 and confirms #551/#552 are resolved by spec 013.
- Blocker (open) since 2026-12-15: No real-host evidence: real-host regression of the September findings F01-F16 on the candidate (hola#691). Removable by: Owner provides the infrastructure above; hola#691 tracks the run.

#### Task 07: Refuse unavailable versions before activation; qualify migration waypoints, required snapshots and data-aware rollback.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#562 closed; hola#284 open; apps#45 open.
- Evidence `pass` (pass 2956, fail 0, skip 6) at `a1d79e9` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green: server 2062 pass / 0 fail (spec 011 baseline 1976), web 428 passed, cli 414 passed + 6 skipped, release 52 pass / 0 fail; bun audit: no vulnerabilities.
- Evidence `pass` at `a1d79e9` on 2026-12-15: `bun --cwd packages/server test src/__tests__/lifecycle/version-refusal.test.ts src/__tests__/shared/upgrade-path.test.ts` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Hermetic fault injection: unlisted version refused at draft creation (install and upgrade); compose-less release refused (RELEASE_INCOMPLETE) by promote and createFromDraft with pointer, version, releases and jobs unchanged; checkUpgradePath fails closed on unorderable constrained versions; rollback after migration refused without restoreData/imageOnly; data-aware rollback with no snapshot fails its job.
  - specs/014-safe-lifecycle-recovery/spec.md
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#562 closed; hola#284 open; apps#45 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: real-host upgrade, refusal of an unavailable version and data-aware rollback, including interruption. This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: No Docker daemon in the authoring environment: the Docker-gated `bun run test:integration` (including the new `pull-bounded.it.ts`) was not run here. Removable by: A green CI integration run (integration.yml) on the PR for branch 014-safe-lifecycle-recovery.
- Blocker (open) since 2026-12-15: No real-host evidence: an upgrade across a declared waypoint and a data-aware rollback have not been run against a real app on a VM. Removable by: A bin/vm-qualify (or VM drill) run on a candidate built from this branch, recorded here.
- Blocker (open) since 2026-12-15: apps#45 (per-app upgrade-safety metadata) is catalog work in try-hola/apps; the platform now fails closed, but which apps declare waypoints/required snapshots is not populated here. Removable by: apps#45 closed with the catalog metadata audit.
- Blocker (open) since 2026-12-15: No real-host evidence: real-host upgrade, refusal of an unavailable version and data-aware rollback, including interruption. Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed. The missing harness cases are tracked in hola#716.

#### Task 08: Coordinate backup prepare/finalize with lifecycle locks; immutable release targets; atomic provider restore with original retained on failure.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#539 closed; hola#540 closed; hola#538 open.
- Evidence `pass` (pass 2956, fail 0, skip 6) at `a1d79e9` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green: server 2062 pass / 0 fail (spec 011 baseline 1976), web 428 passed, cli 414 passed + 6 skipped, release 52 pass / 0 fail; bun audit: no vulnerabilities.
- Evidence `pass` at `a1d79e9` on 2026-12-15: `bun --cwd packages/server test src/__tests__/lifecycle/broker-locks.test.ts src/__tests__/lifecycle/broker-ownership.test.ts src/__tests__/lifecycle/pointer-lock.test.ts src/__tests__/lifecycle/locks.test.ts src/__tests__/lifecycle/snapshot-fs-faults.test.ts` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Hermetic fault injection: backup during upgrade (busy app skipped, never dumped, reported); uninstall during backup refused then reported removed; failed dump cleans up started participations only; disturbed and busy finalize results; single finalize/expiry owner and crash-safe openSince (hola#637); pointer moves under the deployment lock; failed extract/rename/copy and cross-filesystem landings leave the original intact; snapshot archives 0600.
  - specs/014-safe-lifecycle-recovery/spec.md
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#539 closed; hola#540 closed; hola#538 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: real-host backup and provider restore under concurrent lifecycle work. This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: No Docker daemon in the authoring environment: the Docker-gated `bun run test:integration` (including the new `pull-bounded.it.ts`) was not run here. Removable by: A green CI integration run (integration.yml) on the PR for branch 014-safe-lifecycle-recovery.
- Blocker (open) since 2026-12-15: hola#538 is only partly addressed: pointer moves are serialized with jobs, but the target release is not yet threaded through materializeCompose/provisionAuth/writeInstanceMarkers (shared with spec 012). Removable by: The #538 follow-up lands (parameter threading) after spec 012's compose/env changes.
- Blocker (open) since 2026-12-15: No real provider restore over a cross-filesystem staging root has been run against a real Backrest on a VM. Removable by: A VM run of restore-on-install from a provider capture with HOLA_RESTORE_STAGING_ROOT on a different filesystem, recorded here.
- Blocker (open) since 2026-12-15: No real-host evidence: real-host backup and provider restore under concurrent lifecycle work. Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed. The missing harness cases are tracked in hola#716.

#### Task 09: Reconcile interrupted deployment state with Docker at startup; actionable retry/recovery, host reboot behavior.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#542 closed; apps#134 open.
- Evidence `pass` (pass 2956, fail 0, skip 6) at `a1d79e9` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green: server 2062 pass / 0 fail (spec 011 baseline 1976), web 428 passed, cli 414 passed + 6 skipped, release 52 pass / 0 fail; bun audit: no vulnerabilities.
- Evidence `pass` at `a1d79e9` on 2026-12-15: `bun --cwd packages/server test src/__tests__/lifecycle/startup-reconcile.test.ts` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Hermetic fault injection (killed server, host reboot): a record left installing/updating is reconciled from Docker (running/stopped/error, Docker unreachable -> error with retry), persisted and logged; a queued job is left to settle it; the boot health pass restarts an unhealthy app exactly once, leaves healthy ones alone, and is disabled by HOLA_BOOT_HEAL=off.
  - specs/014-safe-lifecycle-recovery/spec.md
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#542 closed; apps#134 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: host restart: the harness restarts the stack, not the host, so reboot behaviour is unproven (hola#716; apps#134). This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: No Docker daemon in the authoring environment: the Docker-gated `bun run test:integration` (including the new `pull-bounded.it.ts`) was not run here. Removable by: A green CI integration run (integration.yml) on the PR for branch 014-safe-lifecycle-recovery.
- Blocker (open) since 2026-12-15: Real host reboot NOT RUN: apps#134 (Postiz backend dies on boot) is addressed by a generic post-boot health pass, but no reboot of a real host running Postiz has been observed. Removable by: A VM reboot with Postiz installed shows the app healthy within the boot heal delay; evidence recorded here and on apps#134.
- Blocker (open) since 2026-12-15: No real-host evidence: host restart: the harness restarts the stack, not the host, so reboot behaviour is unproven (hola#716; apps#134). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed. The missing harness cases are tracked in hola#716.

#### Task 10: Handle full disk, pull hangs, bounded cancellation, queue recovery, storage preflight and safe retention.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#573 open; hola#413 open.
- Evidence `pass` (pass 2956, fail 0, skip 6) at `a1d79e9` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Full gate green: server 2062 pass / 0 fail (spec 011 baseline 1976), web 428 passed, cli 414 passed + 6 skipped, release 52 pass / 0 fail; bun audit: no vulnerabilities.
- Evidence `pass` at `a1d79e9` on 2026-12-15: `bun --cwd packages/server test src/__tests__/lifecycle/bounded-process.test.ts src/__tests__/lifecycle/job-deadline.test.ts src/__tests__/lifecycle/disk-preflight.test.ts src/__tests__/lifecycle/image-retention.test.ts` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Hermetic fault injection: a process that exits while a grandchild holds its pipes settles (the execFile hang was reproduced); timeout escalates TERM -> KILL; a never-settling job is failed and frees its slot while its deployment stays serialized; full disk refuses the pull and the snapshot before anything is written; a failed pull restores the previous release as active; image retention never removes active, rollback or shared images.
  - specs/014-safe-lifecycle-recovery/spec.md
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#573 open; hola#413 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: real-host full-disk, pull-hang and cancellation behaviour (hola#573). This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: No Docker daemon in the authoring environment: the Docker-gated `bun run test:integration` (including the new `pull-bounded.it.ts`) was not run here. Removable by: A green CI integration run (integration.yml) on the PR for branch 014-safe-lifecycle-recovery.
- Blocker (open) since 2026-12-15: Real-Docker full-disk pull NOT RUN: the hola#573 root cause is not reproduced against a real daemon on a deliberately small filesystem; the fix removes the identified mechanism and bounds any other. Removable by: A VM run with the Docker data root on a small filesystem shows the pull failing promptly with INSUFFICIENT_DISK or a bounded failure; evidence recorded here and on hola#573.
- Blocker (open) since 2026-12-15: hola#413 is partly addressed: keep-N image retention is opt-in (HOLA_IMAGE_KEEP_RELEASES); orphaned containerd snapshot GC is not implemented. Removable by: The remaining #413 scope is implemented or explicitly deferred by the owner.
- Blocker (open) since 2026-12-15: No real-host evidence: real-host full-disk, pull-hang and cancellation behaviour (hola#573). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed. The missing harness cases are tracked in hola#716.

#### Task 11: Demonstrate full replacement-host recovery of app data, state, secrets and authentication; solve/document backup provider bootstrap.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#499 open.
- Evidence `pass` at `a1d79e9` on 2026-12-15: `docs/DISASTER_RECOVERY.md (review)` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14]
  - Replacement-host runbook written: inventory of control-plane state, .env, ACME, Authentik and app data/env records (env record path owned by spec 012), protection of the off-host copies, provider-first recovery with a restic CLI alternate path, platform and SSO restore or re-provisioning, unavailable data, RPO/RTO table and limitations. Documentation only: no drill has been run.
  - specs/014-safe-lifecycle-recovery/spec.md
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#499 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: replacement-host recovery of app data, state, secrets and authentication (hola#646). This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: Replacement-host DR drill NOT RUN: no Proxmox endpoint here, so no app/database and platform has been restored onto a fresh VM; RPO/RTO are unmeasured. Removable by: The drill in docs/DISASTER_RECOVERY.md section 8 is run on disposable VMs and its report (sentinels, RPO/RTO, limitations) is recorded here.
- Blocker (open) since 2026-12-15: Env record location is owned by spec 012; the runbook assumes <HOLA_APPS_BIND_ROOT>/.hola/<id>/env.json. Removable by: Spec 012 merges; the runbook is re-checked against its final env record path.
- Blocker (open) since 2026-12-15: Restoring the backup provider from its own captures stays circular (hola#499); the runbook documents fresh-install + repository password and a restic CLI path instead. Removable by: Owner accepts the documented provider-first procedure, or a provider bootstrap path is built.
- Blocker (open) since 2026-12-15: No real-host evidence: replacement-host recovery of app data, state, secrets and authentication (hola#646). Removable by: Owner provides disposable VMs; hola#646 tracks the drill.

#### Task 12: Enforce per-bundle version platform compatibility via minHolaVersion; unknown required capabilities fail closed, optional extras documented.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#417 closed.
- Evidence `pass` (pass 2945, fail 0, skip 6) at `08c7f6c` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Full gate green: server 2040 pass / 0 fail, web 432 passed, cli 421 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `08c7f6c` on 2026-12-15: `bun --cwd packages/server test src/__tests__/shared/platform-compat.test.ts src/__tests__/catalog/gated-versions.test.ts src/__tests__/deployments/platform-compat-enforcement.test.ts src/__tests__/deployments/update-info.test.ts` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Hermetic: checkPlatformCompat (semver incl. prerelease ordering, malformed floor and unknown running version fail closed); refusal at finalize, create (no deployment left behind) and promote, restart never refused; an old reader of versions[] never sees a floored version; latest/listing/update offers skip incompatible versions.
  - specs/015-compat-ingress-tailscale/spec.md
  - docs/ARCHITECTURE.md
- Evidence `pass` at `try-hola/apps branch 015-compat-ingress-tailscale` on 2026-12-15: `node bin/validate-manifest.mjs; node bin/validate-catalog.mjs; bash bin/build-catalog.selftest.sh; bash bin/validators.selftest.sh` [devcontainer (Linux), Node, apps worktree off main 8e8a129]
  - apps schema + validators accept minHolaVersion / gatedVersions and reject malformed floors; build-catalog moves floored versions into gatedVersions[] and carries the previous floor-free stable forward in versions[]; generated stable entries identical to the committed catalog.json.
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#417 closed. Hermetic only: it proves nothing about a real host.
- Blocker (open) since 2026-12-15: try-hola/apps#84 (switch Vaultwarden/Actual Budget defaults to ${HOLA_APP_HOST}, the first real minHolaVersion consumer) stays blocked until a Hola release containing spec 015 ships. Removable by: A tagged Hola release containing 08c7f6c, then apps#84 merged with minHolaVersion set to that release.
- Blocker (open) since 2026-12-15: No real old-host/new-host pair has been run: that a pre-enforcement Hola keeps installing the carried-forward version and an enforcing Hola refuses an incompatible one is proven only hermetically. Removable by: A VM qualification run with one pre-015 and one 015+ host against a catalog containing gatedVersions[], recorded here.
- Blocker (open) since 2026-12-15: Cross-repo manifest-field agreement between hola and try-hola/apps is not automated (try-hola/hola#642). Removable by: hola#642 resolved.

#### Task 13: Gate release on real-Docker, browser, bootstrap, update and recovery tests; eliminate flakes.

- Notes: Anchors re-read with gh api on 2026-12-29: hola#244 open; hola#543 closed; hola#532 closed; hola#634 closed; hola#635 open.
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
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#244 open; hola#543 closed; hola#532 closed; hola#634 closed; hola#635 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: real-Docker, browser, bootstrap, update and recovery lane. No Docker daemon socket exists here; bin/vm-qualify exits 3 (blocked) naming PROXMOX_API_URL, PROXMOX_NODE, PROXMOX_TOKEN_ID, PROXMOX_TOKEN_SECRET and VM_TEMPLATE_ID. This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Evidence `pass` (pass 41, fail 0, skip 0) at `c6a230f` on 2026-12-28: `VM_TRUSTED_TLS=1 VM_MEMORY=4096 bin/vm-qualify --candidate cli-v0.11.0-rc.22 --from cli-v0.10.0 --phase all --report logs/vm-qualify/report.json` [owner's test bench, disposable Proxmox VMs, authentik, trusted test TLS; harness c6a230f, clean, the same commit as the candidate]
  - Real-Docker, browser, bootstrap and update lane on real hosts. cli-v0.11.0-rc.22 (c6a230f) QUALIFIED on real hosts: 41 of 41 cases PASS, 40 critical and 1 non-critical (provider-remove), across the fresh phase (30 cases) and the update phase from cli-v0.10.0 (11 cases), 2026-12-28 23:24:07 to 23:50:18 UTC. Both VMs were destroyed. Covered: bootstrap, authentik browser login, trusted TLS, catalog install and reach, API authentication and cross-origin refusal, consent and grants, negative isolation, stop/start/restart, stack restart, host reboot with data and login, uninstall, and an update that preserved data, .env, acme and deployments. Not covered: the opt-in recovery phase. An earlier real-host run, of cli-v0.11.0-rc.21 on 2026-12-26, was NOT QUALIFIED (uninstall answered 404, hola#811, fixed by hola#821); its report is not committed.
  - docs/release/qualification/2026-12-28-cli-v0.11.0-rc.22-QUALIFIED.json
- Evidence `pass` at `c6a230f` on 2026-12-29: `gh api 'repos/try-hola/hola/actions/workflows/integration.yml/runs?head_sha=c6a230f910044b1bf01c143c122ebc23589c683f'` [GitHub Actions, integration.yml on push to main (Docker daemon), read with gh api]
  - integration.yml run 52349426200 on main at c6a230f (the cli-v0.11.0-rc.22 commit), 2026-12-28: success. `bun run test:integration` has run green with a Docker daemon. It is still not a required check (hola#635, open).
- Blocker (closed) since 2026-12-14: No Docker daemon in the authoring environment: `bun run test:integration` was not run here. Integration remains unverified until CI runs it. Closed 2026-12-29: integration.yml ran green with a Docker daemon on main at c6a230f (run 52349426200, 2026-12-28; evidence above). Removable by: The first CI run of integration.yml on the PR for this branch (green, with a Docker daemon).
- Blocker (closed) since 2026-12-14: No Proxmox endpoint or self-hosted runner: no real `bin/vm-qualify` run exists, so there is no real-host bootstrap, update or recovery evidence. Closed 2026-12-28: a real bin/vm-qualify run exists and its report is committed (docs/release/qualification/2026-12-28-cli-v0.11.0-rc.22-QUALIFIED.json): fresh and update phases on disposable Proxmox VMs, QUALIFIED. It ran by hand on the owner's test bench, not through qualify.yml. Recovery did not run; that is the blocker below. Removable by: Owner provides the infrastructure listed in docs/release/README.md (Proxmox token, template VM, `hola-qualify` runner, test CA) and a real run is committed.
- Blocker (open) since 2026-12-28: No real-host replacement-host recovery evidence: the opt-in `recovery` phase of bin/vm-qualify has not run (the 2026-12-28 run used --phase all, which is fresh and update only; G06, task 11, hola#646). Removable by: Owner runs bin/vm-qualify --phase recovery with the replacement-VM address and off-host restic repository listed in docs/release/README.md, and the report is committed (hola#646).
- Blocker (closed) since 2026-12-14: The default suite is not hermetic: catalog-oci.test.ts fetches httpbin.org and its catch-all tests cannot fail (try-hola/hola#634). Closed 2026-12-29: hola#634 reads closed (gh api, closed 2026-12-15); catalog-oci.test.ts no longer fetches httpbin.org. Removable by: hola#634 resolved.
- Blocker (open) since 2026-12-14: `integration` is not a required check until it has 10 consecutive green runs on main (try-hola/hola#635, owner action). Removable by: Owner marks the check required after 10 green runs.
- Blocker (closed) since 2026-12-15: No real-host evidence: real-Docker, browser, bootstrap, update and recovery lane. No Docker daemon socket exists here; bin/vm-qualify exits 3 (blocked) naming PROXMOX_API_URL, PROXMOX_NODE, PROXMOX_TOKEN_ID, PROXMOX_TOKEN_SECRET and VM_TEMPLATE_ID. Closed 2026-12-28: real-Docker, browser, bootstrap and update now have real-host evidence (the cli-v0.11.0-rc.22 report above) and hola#716 is closed. Still owed: recovery and a run of the owner-designated candidate: the recovery blocker above and the last blocker below. Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed. The missing harness cases are tracked in hola#716.
- Blocker (open) since 2026-12-28: No real-host run of an owner-designated candidate: the 2026-12-28 QUALIFIED run is of cli-v0.11.0-rc.22, which the owner has not designated, and the freeze record names no tag. Removable by: Owner designates the candidate; a real `bin/vm-qualify` report for it is committed.

#### Task 14: Validate real-tailnet V1–V10 plus SC-001/009, or explicitly mark experimental and exclude from supported claims.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#593 open.
- Evidence `pass` at `08c7f6c` on 2026-12-15: `bun run test (TailscaleIngressCard experimental badge in DeploymentDetail.test.tsx; cli tailscale.test.ts; existing FR-A1/FR-A3 routing and refusal tests)` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Tailscale private ingress is labelled Experimental in the web card, CLI help/output and docs; no supported claim is made. validation.md rebuilt: V1-V10, SC-001, SC-009, #596-A/B and P1-P9 each carry environment and exact steps, all NOT RUN.
  - specs/010-tailscale-ingress/validation.md
  - docs/TAILSCALE_INGRESS.md
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#593 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: real-tailnet validation V1-V10 (hola#593); the feature stays experimental and outside supported claims. This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: No authorized disposable tailnet: every real-tailnet case in specs/010-tailscale-ingress/validation.md is NOT RUN. The feature stays Experimental and is excluded from supported claims. Removable by: Owner provides an authorized disposable tailnet (never the production tailnet) and a disposable host; each validation.md row is run and recorded with environment, date and result.
- Blocker (open) since 2026-12-15: No real-host evidence: real-tailnet validation V1-V10 (hola#593); the feature stays experimental and outside supported claims. Removable by: Owner provides a tailnet and runs hola#593.

#### Task 15: Select and qualify a stable-channel public beta release; pin documented installs to tested artifacts and publish notes, rollback instructions and known limits.

- Notes: Candidate proposal awaits an owner decision; nothing here tags, publishes or changes release settings. Spec 022 adds the candidate freeze record, release documents and go/no-go report; nothing tags, publishes or announces.
- Evidence `pass` at `ebe5cfb` on 2026-12-14: `bun run --cwd packages/release baseline generate` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - Baseline generated against main ebe5cfb (cli 0.11.0-rc.18) from full git data; SC-002 spot-check of sampled cells against git all matched.
  - docs/release/baseline.json
  - docs/release/BASELINE.md
  - specs/011-launch-baseline-qualification/evidence/sc-002-spot-check.md
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: no anchor issue. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release candidate check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN as qualification: the freeze record docs/release/candidate.json exists and verifies (36 of 36 refs present on 2026-12-15, 34 of 34 catalog digests resolved anonymously) but is NOT frozen: no version chosen, no tag, 7 of 7 artifacts notBuilt. `candidate check` exits 1 with only those reasons.
  - docs/release/candidate.json
  - docs/release/public-beta/RELEASE_NOTES.md
  - docs/release/GO_NO_GO.md
- Evidence `pass` (pass 41, fail 0, skip 0) at `c6a230f` on 2026-12-28: `VM_TRUSTED_TLS=1 VM_MEMORY=4096 bin/vm-qualify --candidate cli-v0.11.0-rc.22 --from cli-v0.10.0 --phase all --report logs/vm-qualify/report.json` [owner's test bench, disposable Proxmox VMs, authentik, trusted test TLS; harness c6a230f, clean, the same commit as the candidate]
  - cli-v0.11.0-rc.22 (c6a230f) QUALIFIED on real hosts: 41 of 41 cases PASS, 40 critical and 1 non-critical (provider-remove), across the fresh phase (30 cases) and the update phase from cli-v0.10.0 (11 cases), 2026-12-28 23:24:07 to 23:50:18 UTC. Both VMs were destroyed. cli-v0.11.0-rc.22 is a published pre-release (release run 52358093283 succeeded) but the owner has not designated it as the stable-channel candidate. The item carries no candidate fingerprint: docs/release/candidate.json names no version or tag and pins 3fddb4e, so the decision does not count this run for the candidate-bound gate. An earlier real-host run, of cli-v0.11.0-rc.21 on 2026-12-26, was NOT QUALIFIED (uninstall answered 404, hola#811, fixed by hola#821); its report is not committed.
  - docs/release/qualification/2026-12-28-cli-v0.11.0-rc.22-QUALIFIED.json
- Blocker (open) since 2026-12-14: Planning only: no stable-channel candidate is designated. The proposal (cli-v0.11.0-rc.18 as candidate; the plan of record calls cli-v0.10.0 the baseline, which is 106 commits behind main) awaits an owner decision. Removable by: Owner designates the candidate; a real `bin/vm-qualify` report for it is committed.
- Blocker (open) since 2026-12-15: No candidate version is chosen, so no tag, build or artifact exists to qualify (candidate record: tagToBe null, 7 notBuilt artifacts). Removable by: Owner chooses the candidate version; the release workflow then builds the artifacts and `candidate freeze --version <x.y.z>` records them.
- Blocker (closed) since 2026-12-15: No QUALIFIED real-host report exists for any candidate: bin/vm-qualify exits 3 (blocked) because the Proxmox variables and template VM are missing. Closed 2026-12-28: the infrastructure exists and a QUALIFIED real-host report is committed for cli-v0.11.0-rc.22 (docs/release/qualification/2026-12-28-cli-v0.11.0-rc.22-QUALIFIED.json). A report for the owner-designated candidate is still owed; the first blocker (no candidate designated) carries it. Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.
- Blocker (open) since 2026-12-15: No preview authorization exists, so the preview-backed part of the release decision cannot start (task 45). Removable by: Owner authorizes the external preview and its channel.

#### Task 16: Guided first install with up-front Docker, DNS/TLS, resource and port checks.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#681 open; hola#684 open.
- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `cd packages/cli && npx vitest run src/__tests__/host-preflight.test.ts src/__tests__/bootstrap.test.ts src/__tests__/checks.test.ts src/__tests__/docs-commands.test.ts` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Bootstrap probes RAM, disk, CPU architecture and ports 80/443 before changing the host and aborts with an action (low-RAM abort makes exactly one SSH call); wizard DNS/catalog/DNS-provider warnings carry actions; every `hola <command>` in docs/GETTING_STARTED.md and docs/OPERATIONS.md is a registered command. Requirements (RAM 3/6 GiB with SSO, disk 10/20 GiB, supported OS/arch) documented in docs/GETTING_STARTED.md.
- Evidence `blocked` at `5bf13c6` on 2026-12-15: `Follow docs/GETTING_STARTED.md on a clean Ubuntu 24.04 amd64 VM; install a first app; restart; check persistence` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - NOT RUN: no VM or Docker daemon in the implementing environment (hola#681).
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#681 open; hola#684 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: live checks owed by spec 016 (clean-host install, LAN-only SSO in a browser, doctor on a broken host, dashboard smoke; hola#681). This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: Clean supported host installed by following only the documented prompts; first app reachable and persists (NOT RUN) Removable by: A run of hola#681 item 1 on a clean VM
- Blocker (open) since 2026-12-15: Wizard does not yet warn when a domain resolves to an address other than the host's Removable by: hola#684
- Blocker (open) since 2026-12-15: No real-host evidence for the live checks owed by spec 016 (hola#681). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.

#### Task 17: Validate LAN-only installation with trusted TLS and SSO, no public IP/port-forward requirement.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#452 open; hola#681 open.
- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `bun --cwd packages/server test src/__tests__/auth/ ; cd packages/web && npx vitest run src/__tests__/pages/Login-storm.test.tsx src/__tests__/pages/Login.test.tsx` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Server fetches OIDC discovery/JWKS for the self-provisioned issuer over Authentik's internal URL while still validating the public issuer string (no untrusted public certificate on the key path); discovery failures warn at most once a minute. SPA: a 401 within 60 s of a fresh sign-in is recorded as a rejection, the stored user is dropped, and /login explains instead of redirecting; any automatic redirect is limited to one per 30 s (simulated loop: 1 redirect for 6 visits). LAN-only DNS-01 path documented.
- Evidence `blocked` at `5bf13c6` on 2026-12-15: `LAN-only install with DNS-01 wildcard certificate on private A records; sign in from a LAN browser; then the broken sslip/self-signed case` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - NOT RUN: no host, DNS provider or browser in the implementing environment (hola#681 item 2).
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#452 open; hola#681 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: live checks owed by spec 016 (clean-host install, LAN-only SSO in a browser, doctor on a broken host, dashboard smoke; hola#681). This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: LAN-only SSO validated in a browser, and the authorize storm confirmed absent against a real Authentik (NOT RUN) Removable by: A run of hola#681 item 2
- Blocker (open) since 2026-12-15: No real-host evidence for the live checks owed by spec 016 (hola#681). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.

#### Task 18: CLI usability sweep: stale catalog, refresh, credentials hangs, missing logs and job error, noninteractive uninstall, correct credentials hints.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#614 closed; hola#615 closed; hola#616 closed; hola#617 closed; hola#618 closed; hola#619 closed; hola#620 closed; hola#681 open.
- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `cd packages/cli && npx vitest run ; bun --cwd packages/server test src/__tests__/drafts/draft-fresh.test.ts src/__tests__/docker/compose-logs-missing-dir.test.ts src/__tests__/deployments/deployment-logs-fallback.test.ts src/__tests__/deployments/auth-provisioning.test.ts` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - #614 install refreshes a stale catalog once before VERSION_NOT_FOUND/APP_NOT_FOUND (and --refresh); #615 `hola refresh [--source]` exists; #616 uninstall/teardown/rollback --restore-data/grants revoke refuse non-interactively without --yes and exit 1 on decline; #617 credentials prints each step, bounds every SSH step and the link wait, says how to resume; #618 logs reads items, explains 'no containers yet' with the last failed job, no spawn in a missing runtime dir, provisioning refusal logged as a deployment event; #619 every job-watching command prints job id, error and next step; #620 a single saved credentials file is used automatically and the hint names saved files, never the token. Redaction fixture (13 planted forms): none survive.
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#614 closed; hola#615 closed; hola#616 closed; hola#617 closed; hola#618 closed; hola#619 closed; hola#620 closed; hola#681 open. Hermetic only: it proves nothing about a real host.
- Blocker (open) since 2026-12-15: CLI fixes not exercised against a real host (credentials wait, logs of a running deployment) (NOT RUN) Removable by: A run of hola#681 item 1

#### Task 19: Dashboard navigation, states, accessibility, mobile, job progress, destructive confirmations.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#682 open; hola#673 open; hola#681 open.
- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `cd packages/web && npx vitest run src/__tests__/components/OperationsOverview.test.tsx src/__tests__/pages/Login-storm.test.tsx` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Partial: the new Operations checks section and the login rejection screen are keyboard-operable with text status labels and explicit not-checked/error states; CLI destructive confirmations unified (task 18). Accessible tabs, dialog focus management, shared page states, live-status freshness, small-screen navigation and the web destructive-action audit are NOT implemented (hola#682).
- Evidence `blocked` at `5bf13c6` on 2026-12-15: `Keyboard and 375 px smoke in a real browser` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - NOT RUN: no browser against a real host (hola#681 item 4).
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#682 open; hola#673 open; hola#681 open. Hermetic only: it proves nothing about a real host.
- Blocker (open) since 2026-12-15: Dashboard navigation/states/accessibility/mobile/destructive-confirmation work not implemented Removable by: hola#682
- Blocker (open) since 2026-12-15: Keyboard and mobile smoke in a real browser (NOT RUN) Removable by: A run of hola#681 item 4

#### Task 20: Correct named instance/hostname resolution and schema/CLI multi-instance consistency.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#624 closed; hola#453 closed; apps#148 closed.
- Evidence `pass` (pass 2945, fail 0, skip 6) at `08c7f6c` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Full gate green: server 2040 pass / 0 fail, web 432 passed, cli 421 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `08c7f6c` on 2026-12-15: `bun --cwd packages/server test src/__tests__/drafts/token-prefill.test.ts src/__tests__/deployments/named-install-host.test.ts src/__tests__/drafts/preflight-intended.test.ts; cd packages/web && npx vitest run src/__tests__/pages/InstallWizard.compat.test.tsx` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Hermetic: ${HOLA_APP_HOST} stays literal in the draft and resolves to the renamed/second instance host (budget.<base>, vault-family.<base>) in compose, .env and OIDC redirect URIs; preflight with {name, allowMultiple} checks the derived subdomain and the single-instance guard; wizard preview and CLI Host: line.
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#624 closed; hola#453 closed; apps#148 closed. Hermetic only: it proves nothing about a real host.
- Blocker (open) since 2026-12-15: Renamed and second installs of Actual Budget and Vaultwarden, including the OIDC callback round-trip, are verified only hermetically; no real Docker/VM run exists. Removable by: A VM run installing both apps under a custom name and as a second instance, logging in through SSO, recorded here.

#### Task 21: Hola-branded Authentik sign-in, understandable SSO modes and recovery.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#408 open.
- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `docs/OPERATIONS.md#single-sign-on-sso review` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Partial: SSO coverage (native-oidc, forward-auth, native-ldap, none) and access recovery documented; diagnostics report an auth-branding check when a branding status is supplied. Authentik login branding itself (ensureBrand) NOT implemented.
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#408 open. Hermetic only: it proves nothing about a real host.
- Blocker (open) since 2026-12-15: Hola-branded Authentik sign-in pages not implemented; needs a running Authentik 2025.10 to build against Removable by: hola#408

#### Task 22: Add doctor/diagnostic export with secrets removed, actionable errors.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#681 open.
- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `cd packages/cli && npx vitest run src/__tests__/doctor.test.ts src/__tests__/redact.test.ts ; bun --cwd packages/server test src/__tests__/system/diagnostics.test.ts src/__tests__/system/diagnostics-route.test.ts src/__tests__/system/cert-probe.test.ts` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - `hola doctor [--host] [--json] [--export]` and admin-only GET /api/system/diagnostics: deliberate broken DNS (A-record action), untrusted TLS (LAN guide), disk thresholds, Authentik down, OIDC key discovery failure, expired/18-day/unreadable/default/staging certificates, failing catalog source, failed jobs, unhealthy deployments, SSH unreachable, stopped containers; unknown never reported as pass; /api/system/health never consulted. Support bundle: shown for review, refused non-interactively without --yes, declined → nothing written, no overwrite without --force, mode 0600, redaction fixture leaves 0 planted secrets.
- Evidence `blocked` at `5bf13c6` on 2026-12-15: `hola doctor against a deliberately broken real host; hand inspection of an exported bundle` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - NOT RUN: no host or Docker daemon (hola#681 item 3).
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#681 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: live checks owed by spec 016 (clean-host install, LAN-only SSO in a browser, doctor on a broken host, dashboard smoke; hola#681). This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: Doctor output on a deliberately broken real host (NOT RUN) Removable by: A run of hola#681 item 3
- Blocker (open) since 2026-12-15: No real-host evidence for the live checks owed by spec 016 (hola#681). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.

#### Task 23: Consolidated operational visibility: failed jobs, app health, backup coverage, certificates and updates.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#683 open; hola#681 open.
- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `cd packages/web && npx vitest run src/__tests__/components/OperationsOverview.test.tsx` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Partial: Dashboard 'Operations checks' consolidates failed jobs (24 h), deployments in error, certificate expiry, auth and catalog from measured diagnostics; never fetched automatically; Unknown when not measurable. Backup coverage and update availability are NOT yet in it (hola#683).
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#683 open; hola#681 open. Hermetic only: it proves nothing about a real host.
- Blocker (open) since 2026-12-15: Backup coverage and updates not consolidated in the overview Removable by: hola#683
- Blocker (open) since 2026-12-15: Overview not observed against a real host (NOT RUN) Removable by: A run of hola#681 item 4

#### Task 24: Traefik dashboard opt-in, base-domain landing, resource defaults.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#546 closed; hola#603 closed; hola#681 open.
- Evidence `pass` (pass 3449, fail 0, skip 6) at `5bf13c6` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - Full gate green on branch 016-onboarding-ops-polish: server 2351 pass / 0 fail, web 448 passed, cli 580 passed + 6 skipped, release 70 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `5bf13c6` on 2026-12-15: `bun --cwd packages/server test src/__tests__/routing/ ; cd packages/cli && npx vitest run src/__tests__/install-schema.test.ts` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - #546 TRAEFIK_DASHBOARD_DOMAIN optional (isDomainOrEmpty), default blank in the wizard and .env.example; dashboard still only emitted behind Basic auth (existing F07 tests). #603 bare base domain gets a 302 redirect to https://HOLA_DOMAIN preserving path and query, absent when equal or HOLA_ROOT_REDIRECT=off, base name reserved. RAM/disk defaults documented in docs/GETTING_STARTED.md.
- Evidence `blocked` at `5bf13c6` on 2026-12-15: `Real Traefik: redirect, opt-out, blank dashboard, 401 without credentials` [devcontainer (Linux, no Docker daemon, no VM/Proxmox, no tailnet, no browser against a real host), Bun 1.3.14]
  - NOT RUN: no Docker daemon (hola#681 item 5).
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#546 closed; hola#603 closed; hola#681 open. Hermetic only: it proves nothing about a real host.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: live checks owed by spec 016 (clean-host install, LAN-only SSO in a browser, doctor on a broken host, dashboard smoke; hola#681). This environment has no Proxmox, VM or tailnet; Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy.
- Blocker (open) since 2026-12-15: Redirect and dashboard behavior on a real Traefik (NOT RUN) Removable by: A run of hola#681 item 5
- Blocker (open) since 2026-12-15: No real-host evidence for the live checks owed by spec 016 (hola#681). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.

#### Task 25: Qualify large uploads and safe scoped timeout/body settings.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#623 open.
- Evidence `pass` at `08c7f6c` on 2026-12-15: `bun --cwd packages/server test src/__tests__/routing/upload-lane.test.ts src/__tests__/routing/upload-lane-compose.test.ts` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Hermetic: a largeUploads host gets a TLS-passthrough TCP router (HostSNI, PROXY v2) to the loopback uploads entrypoint and HTTP routers on websecure+uploads; held hosts and lane-off servers get nothing; both compose files bind uploads to 127.0.0.1:8443 with readTimeout 3600s and leave the public entrypoints' timeouts unchanged.
- Evidence `pass` (pass 3664, fail 0, skip 6) at `3fddb4e` on 2026-12-15: `bun run test` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Hermetic re-run on main 3fddb4e: server 2549 pass, web 489 pass, cli 626 pass (6 skipped); release package run separately. Anchors re-read with gh api on 2026-12-15: hola#623 open. Hermetic only: it proves nothing about a real host.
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
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release candidate verify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: catalog qualification on a disposable host. 34 catalog bundles for 32 apps in the freeze record (33 community, 1 experimental); every bundle digest resolved anonymously on 2026-12-15; recorded host scenarios are not-run except one pass and one blocked, and no run had a disposable host (environment registry-api). Qualification sweeps are tracked in apps#254 and apps#255.
- Evidence `blocked` at `e623696` on 2026-12-22: `bun run --cwd packages/release artifacts check --catalog <apps>/catalog.json` [devcontainer (Linux, Docker daemon, no cosign; Sigstore TUF and Rekor hosts blocked by the session proxy), Bun 1.3.14, branch 023-catalog-supply-chain on e623696 before commit]
  - Spec 023: per-reference SBOM and scan attestation coverage is now measured; it reads 0 for every catalog reference until the attesting workflow publishes.
  - docs/release/artifact-trust.json
- Blocker (open) since 2026-12-15: No real per-app qualification run: install, ingress, auth, initialization, persistence-restart, upgrade, uninstall-reinstall, backup, restore, privileges, resources and documentation are not-run for all 22 apps (no Docker daemon, VM, Proxmox or tailnet in the implementing environment) Removable by: A bin/vm-catalog-test --lifecycle --qualification-out sweep on a disposable Proxmox VM, recorded in try-hola/apps qualification/ (apps#254)
- Blocker (open) since 2026-12-15: vm-catalog-test rows carry bundleDigest null, so no harness run can qualify an app as Verified Removable by: Harness records the installed bundle digest (hola#679)
- Blocker (open) since 2026-12-15: anonymous-pull/architecture blocked for 7 apps: lscr.io unreachable from the implementing environment; 5 bundle versions on integration/specs-012-015 not yet published Removable by: Re-run node bin/check-registry.mjs --record from a host that reaches lscr.io after the apps integration branch merges to main and CI publishes the bundles
- Blocker (open) since 2026-12-15: try-hola/apps and try-hola/hola 017-catalog-qualification PRs unmerged; catalog.json is regenerated with qualification summaries only by CI on merge Removable by: Review and merge both PRs (hola first, then apps)
- Blocker (open) since 2026-12-15: No catalog entry has been qualified on a disposable host; levels rest on registry checks only (apps#254, apps#255). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.
- Blocker (open) since 2026-12-22: No catalog entry has an attested scan yet, so qualification records carry no security block from a real publish. Removable by: The first publish by the try-hola/apps spec 023 workflow commits qualification/<app>.json#security.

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
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release candidate verify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: catalog qualification on a disposable host. 34 catalog bundles for 32 apps in the freeze record (33 community, 1 experimental); every bundle digest resolved anonymously on 2026-12-15; recorded host scenarios are not-run except one pass and one blocked, and no run had a disposable host (environment registry-api). Qualification sweeps are tracked in apps#254 and apps#255.
- Blocker (open) since 2026-12-15: try-hola/apps and try-hola/hola 017-catalog-qualification PRs unmerged; catalog.json is regenerated with qualification summaries only by CI on merge Removable by: Review and merge both PRs (hola first, then apps)
- Blocker (open) since 2026-12-15: No app has reached Verified yet, so the Verified path is exercised only by validator selftest and unit tests, not by a real record Removable by: First real qualifying run (apps#254, hola#679)
- Blocker (open) since 2026-12-15: No catalog entry has been qualified on a disposable host; levels rest on registry checks only (apps#254, apps#255). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.

#### Task 28: Flagship deep qualification: Gitea, Immich, Paperless-ngx, Mealie, Backrest, Homepage, Dozzle, Omnigraph; keep Omnigraph private-ingress demo contingent on real-tailnet validation.

- Notes: Spec 017 US4. The 8 flagship records carry persistence, backup-restore, auth and upgrade scenarios (plus provider / private-ingress). All not-run except immich postgres-lockstep (static pin check vs upstream v3.4.1 compose, pass). Omnigraph private-ingress blocked on task 14.
- Evidence `pass` (pass 11, fail 0, skip 0) at `dca5b63` on 2026-12-15: `node bin/validate-qualification.mjs && bash bin/validate-qualification.selftest.sh && node --test bin/check-registry.test.mjs bin/check-docs.test.mjs && bash bin/build-catalog.selftest.sh && node bin/validate-manifest.mjs && node bin/check-docs.mjs (try-hola/apps)` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, Node for try-hola/apps validators]
  - try-hola/apps branch 017-catalog-qualification (commits dca5b63, 58d07d6): 22 qualification records validate (0 verified, 21 community, 1 experimental); validator selftest rejects 32 perturbations; check-registry 7/7 and check-docs 4/4 node tests; build-catalog selftest ok and a temp-generated catalog with qualification summaries validates against the catalog schema; all 22 manifests and the hello-hola sample validate. Static checks only: they prove the records are well-formed and honest, not that any app works.
  - https://github.com/try-hola/apps/commit/dca5b63
  - https://github.com/try-hola/apps/commit/58d07d6
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release candidate verify` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: catalog qualification on a disposable host. 34 catalog bundles for 32 apps in the freeze record (33 community, 1 experimental); every bundle digest resolved anonymously on 2026-12-15; recorded host scenarios are not-run except one pass and one blocked, and no run had a disposable host (environment registry-api). Qualification sweeps are tracked in apps#254 and apps#255.
- Blocker (open) since 2026-12-15: Flagship scenarios not run: no VM, Docker daemon or tailnet in the implementing environment Removable by: Run each scenario on a disposable VM and record it (apps#255)
- Blocker (open) since 2026-12-15: Omnigraph private-ingress demo depends on real-tailnet validation Removable by: Task 14 evidence on a real tailnet
- Blocker (open) since 2026-12-15: try-hola/apps and try-hola/hola 017-catalog-qualification PRs unmerged; catalog.json is regenerated with qualification summaries only by CI on merge Removable by: Review and merge both PRs (hola first, then apps)
- Blocker (open) since 2026-12-15: No catalog entry has been qualified on a disposable host; levels rest on registry checks only (apps#254, apps#255). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.

#### Task 29: Harden publishing: protected main with catalog regeneration exception, SHA-pinned actions, immutable release versions, public GHCR visibility, signed bundles; Renovate notify-only.

- Notes: Apps-repository governance settings are read in docs/release/governance.json; unresolved settings remain open blockers (see task 38).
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
- Evidence `blocked` at `df85383` on 2026-12-20: `bun run --cwd packages/release artifacts check --catalog <apps>/catalog.json (try-hola/apps origin/main 8889119)` [devcontainer (Linux, no Docker daemon, no cosign, Sigstore TUF hosts blocked by the session proxy), Bun 1.3.14]
  - Signed bundles: 32 of the 34 catalog bundle references on try-hola/apps main carry a cosign signature artifact (hola#652 step 1 observed); remo 0.11.0-beta.1 and 0.11.0-beta.2 do not. Signature presence only; cosign verify against the build-and-publish identity NOT RUN here.
  - docs/release/artifact-trust.json
- Blocker (open) since 2026-12-15: try-hola/apps hardening (SHA pins, least privilege, immutable push script, fork guard, signing, Renovate notify-only) is in an open PR, not on main. Removable by: Maintainer reviews and merges the try-hola/apps PR for spec 013.
- Blocker (open) since 2026-12-15: Settings-only items unverified: immutable releases on try-hola/hola; default workflow token read-only on both repos; an apps ruleset requiring review with a bypass for the catalog-regeneration bot; apps required reviews, secret scanning and push protection; GHCR package visibility public. Removable by: Maintainer verifies each in repository/org settings (checklist in docs/release/ARTIFACT_TRUST.md and the hola#375 comment).
- Blocker (open) since 2026-12-15: RC and stable publication, immutable re-runs and catalog regeneration have not been exercised in a disposable non-production namespace. Removable by: Owner authorises and runs the disposable fork test described in hola#652 step 2.

#### Task 30: Reconcile stale app requests and build contributor packaging tutorial, manifest/schema reference, update and review checklist.

- Notes: Spec 017 US5/US6. Contributor quickstart, manifest reference, review checklist, release policy and hello-hola sample in try-hola/apps, kept in step by bin/check-docs.mjs in CI. Anchors apps#25/27/28/33/34 reconciled: shipped in apps PR #35 but kept open pending per-app evidence; no issue closed. Anchors re-read with gh api on 2026-12-15: apps#25 closed; apps#27 closed; apps#28 closed; apps#33 closed; apps#34 closed.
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

- Notes: Spec 022 adds the public-beta draft documents; website, release, README, catalog and announcement cannot be compared until the website exists (task 41).
- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Stale public claims corrected in place (README roadmap/SSO/backup/install path/CLI entry link; ARCHITECTURE SSO and session cookie; OPERATIONS three-way backup distinction and from-source install note); dated status notes on the PRD and ADRs 0001, 0002, 0005, 0007, 0008 without rewriting history; all eight ADR statuses reviewed. Docs check: 22 documents, 0 issues.
  - README.md
  - docs/ARCHITECTURE.md
  - docs/OPERATIONS.md
  - docs/HOLA_PRD.md
  - docs/adr/0001-authentication.md
  - docs/adr/0005-release-channels.md
  - docs/adr/0008-app-network-isolation.md
- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - docs check over 35 documents: 0 issues (links, anchors, registered hola commands, experimental Tailscale, MCP rule). Documentation consistency only, not a tested install.
- Blocker (open) since 2026-12-15: ADR 0005 (release channels) is implemented but still Proposed; the docs note this but cannot resolve it. Removable by: Owner ratifies (or records why not) ADR 0005.
- Blocker (closed) since 2026-12-15: ADR 0008 (app network isolation) awaits ratification; the docs note this but cannot resolve it. Closed: owner ratified 2026-12-17 (ADR 0008 Accepted, status note dated in the ADR). Removable by: Owner ratifies (or records why not) ADR 0008.
- Blocker (open) since 2026-12-15: Proposed Notion edits (tracker log entry, project status, backup and MCP wording) are not applied; only the queue row was edited. Removable by: Owner applies or rejects specs/018-release-docs-governance/notion-updates.md.

#### Task 32: Tested public quickstart independent of maintainer knowledge.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#692 open; hola#695 open.
- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - docs/quickstart.md (91 lines) is linked from the top of the README and defers to docs/GETTING_STARTED.md for requirement numbers; every hola command it names is registered in the CLI and every link resolves. Written from code and docs, not from a fresh-user run.
  - docs/quickstart.md
  - README.md
- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - docs check over 35 documents: 0 issues (links, anchors, registered hola commands, experimental Tailscale, MCP rule). Documentation consistency only, not a tested install.
- Blocker (open) since 2026-12-15: The quickstart has not been followed by anyone independent of the maintainers. Removable by: An independent fresh-user run per hola#692, attached here.
- Blocker (open) since 2026-12-15: The documented installer refuses every published release: none carries SHA256SUMS, so a fresh user must set HOLA_ALLOW_UNSIGNED=1; hola doctor is not in the latest stable CLI. Removable by: The first signed release containing spec 013 (hola#652), or the callout in README/GETTING_STARTED per hola#695.

#### Task 33: Supported host OS, CPU architecture, Docker/Compose, RAM, disk, DNS/TLS matrix; distinguish tested from theoretical.

- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Host matrix separates tested (Ubuntu 24.04 amd64 disposable Proxmox VM, private test CA, pre-batch) from expected-untested (other distributions, arm64 hosts, Let's Encrypt HTTP-01/DNS-01) and not supported; memory/disk/port figures are linked to spec 016's GETTING_STARTED requirements, not restated.
  - docs/host-support.md
  - docs/GETTING_STARTED.md
- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - docs check over 35 documents: 0 issues (links, anchors, registered hola commands, experimental Tailscale, MCP rule). Documentation consistency only, not a tested install.
- Blocker (open) since 2026-12-15: No host shape has been run against this release candidate; every 'tested' row is pre-batch evidence, and arm64 hosts and real Let's Encrypt issuance have no recorded run. Removable by: Run the candidate on the listed host shapes (see hola#681 for the clean-host install) and record each here.

#### Task 34: Operator handbook: install, update, backup, restore, migrate, credential rotation, troubleshoot, uninstall.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#693 open.
- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Operator handbook covers install, update, backup (three-way distinction), restore, migrate, credential rotation, uninstall and troubleshoot, linking the authoritative OPERATIONS/DISASTER_RECOVERY sections and marking each unverified procedure.
  - docs/operator-handbook.md
- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - docs check over 35 documents: 0 issues (links, anchors, registered hola commands, experimental Tailscale, MCP rule). Documentation consistency only, not a tested install.
- Blocker (open) since 2026-12-15: Admin API key, DNS-01 credential and Authentik secret rotation have no documented, tested procedure. Removable by: Procedures exercised on a disposable host or a command, per hola#693.
- Blocker (open) since 2026-12-15: Restore, migrate and disaster-recovery procedures have not been run end to end against this candidate. Removable by: The replacement-host drill (hola#646) recorded on the candidate.

#### Task 35: Security model: trusted operator, Docker socket, app isolation, grants, trust policy, exposure and authentication limits.

- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Security model: trusted operator and host, Docker socket as root, app isolation, consented grants, contracts, signature trust policy, release verification, session and CSRF controls, each cited to code or tests, with ten residual risks.
  - docs/security/threat-model.md
  - SECURITY.md
- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - docs check over 35 documents: 0 issues (links, anchors, registered hola commands, experimental Tailscale, MCP rule). Documentation consistency only, not a tested install.
- Evidence `pass` at `e8eb0cc` on 2026-12-25: `gh api repos/try-hola/hola/private-vulnerability-reporting && gh api repos/try-hola/apps/private-vulnerability-reporting` [Claude Code cloud session (Linux, no Docker daemon), gh CLI (REST GET only), Bun 1.4.5, main e8eb0cc]
  - Private vulnerability reporting reads {"enabled":true} on both try-hola/hola and try-hola/apps (re-read 2026-12-25). SECURITY.md names it as the only private route in both repositories (hola#808, merged as e8eb0cc; apps#327, merged as b5f8a27), and hola#808 committed a fresh governance check run in docs/release/governance.json with private-vuln-reporting present on both. Settings read only; no real-host behaviour is claimed.
  - hola#808
  - apps#327
  - SECURITY.md
  - docs/release/governance.json
- Blocker (open) since 2026-12-15: Every control in the security model is backed by hermetic tests only; none is re-verified on a real host for this candidate. Removable by: Real-host runs per hola#691.
- Blocker (closed) since 2026-12-15: SECURITY.md's private reporting channel does not work: private vulnerability reporting is disabled on both repositories. Closed 2026-12-25: private vulnerability reporting reads enabled: true on both repositories (gh api, evidence above) and SECURITY.md names it as the private route (hola#808, apps#327). Removable by: Owner enables private vulnerability reporting (docs/release/GOVERNANCE.md owner checklist #1).

#### Task 36: Extension docs: OCI bundles, manifests, capability contracts, custom catalogs, CLI/SDK/API, only existing MCP capabilities.

- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Extension guide: OCI bundles and manifests (pointing at the apps contributor docs), custom catalog sources and registry allowlists, signature trust for custom sources, server-defined capability contracts, CLI/API/SDK (SDK is a private workspace package), and only the per-app MCP endpoints that exist; platform MCP aggregation stated as a draft with no implementation.
  - docs/extending.md
- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - docs check over 35 documents: 0 issues (links, anchors, registered hola commands, experimental Tailscale, MCP rule). Documentation consistency only, not a tested install.
- Blocker (open) since 2026-12-15: No interface (CLI, API, manifest, contracts) has an approved compatibility promise; the proposed breaking-change policy awaits the owner. Removable by: Owner approves or amends docs/release/POLICY.md.

#### Task 37: Release, support, security maintenance, changelog, prerelease and breaking-change policies.

- Evidence `pass` at `f9f5217` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Release, prerelease, support window, security maintenance and breaking-change policy written with current practice separated from proposed defaults (latest stable + latest prerelease supported, security fixes on latest stable, 90-day disclosure); CHANGELOG.md with an Unreleased section for specs 011-018, the 0.11.0 prereleases and 0.10.0.
  - docs/release/POLICY.md
  - CHANGELOG.md
  - SUPPORT.md
- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - docs check over 35 documents: 0 issues (links, anchors, registered hola commands, experimental Tailscale, MCP rule). Documentation consistency only, not a tested install.
- Evidence `pass` at `e8eb0cc` on 2026-12-25: `gh api repos/try-hola/hola/private-vulnerability-reporting && gh api repos/try-hola/apps/private-vulnerability-reporting` [Claude Code cloud session (Linux, no Docker daemon), gh CLI (REST GET only), Bun 1.4.5, main e8eb0cc]
  - Private vulnerability reporting reads {"enabled":true} on both try-hola/hola and try-hola/apps (re-read 2026-12-25). SECURITY.md names it as the only private route in both repositories (hola#808, merged as e8eb0cc; apps#327, merged as b5f8a27), and hola#808 committed a fresh governance check run in docs/release/governance.json with private-vuln-reporting present on both. Settings read only; no real-host behaviour is claimed.
  - hola#808
  - apps#327
  - SECURITY.md
  - docs/release/governance.json
- Blocker (open) since 2026-12-15: The release and support policy is proposed, not approved. Removable by: Owner approves or amends docs/release/POLICY.md.
- Blocker (closed) since 2026-12-15: The security-maintenance policy depends on a private reporting channel that is disabled. Closed 2026-12-25: private vulnerability reporting reads enabled: true on both repositories (gh api, evidence above) and SECURITY.md names it as the private route (hola#808, apps#327). Removable by: Owner enables private vulnerability reporting on both repositories.

#### Task 38: Run Hangar governance checks across both repos; verify protected main, code review, dependency/secret scanning, private disclosure, CODEOWNERS, community policies.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#375 open.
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
- Evidence `skip` at `3fddb4e` on 2026-12-15: `(read) docs/release/governance.json` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Governance settings read from the committed docs/release/governance.json; not re-run here because the check rewrites it and needs admin access (HTTP 403 for several controls).
  - docs/release/governance.json
- Evidence `pass` at `e8eb0cc` on 2026-12-25: `gh api repos/try-hola/hola/private-vulnerability-reporting && gh api repos/try-hola/apps/private-vulnerability-reporting` [Claude Code cloud session (Linux, no Docker daemon), gh CLI (REST GET only), Bun 1.4.5, main e8eb0cc]
  - Private vulnerability reporting reads {"enabled":true} on both try-hola/hola and try-hola/apps (re-read 2026-12-25). SECURITY.md names it as the only private route in both repositories (hola#808, merged as e8eb0cc; apps#327, merged as b5f8a27), and hola#808 committed a fresh governance check run in docs/release/governance.json with private-vuln-reporting present on both. Settings read only; no real-host behaviour is claimed.
  - hola#808
  - apps#327
  - SECURITY.md
  - docs/release/governance.json
- Blocker (open) since 2026-12-14: try-hola/hola: required-reviews is absent (required_approving_review_count: 0). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/hola: dependabot-alerts is unverifiable (HTTP 403 (needs admin access)). Removable by: Owner verifies manually in repository settings (repos/try-hola/hola/vulnerability-alerts) with a token that can read it.
- Blocker (closed) since 2026-12-14: try-hola/hola: private-vuln-reporting is absent (enabled: false). Closed 2026-12-25: private vulnerability reporting reads enabled: true on both repositories (gh api, evidence above), and the governance check run committed in hola#808 records it present on both. Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/private-vulnerability-reporting).
- Blocker (open) since 2026-12-14: try-hola/hola: code-of-conduct is absent (files.code_of_conduct is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/community/profile).
- Blocker (open) since 2026-12-14: try-hola/hola: hangar-run is unverifiable (not performed by this check). Removable by: Owner verifies manually in repository settings (n/a (manual)) with a token that can read it.
- Blocker (open) since 2026-12-14: try-hola/apps: branch-protection is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: required-checks is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: required-reviews is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: force-push-blocked is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: secret-scanning is absent (disabled). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps .security_and_analysis.secret_scanning.status).
- Blocker (open) since 2026-12-14: try-hola/apps: push-protection is absent (disabled). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps .security_and_analysis.secret_scanning_push_protection.status).
- Blocker (open) since 2026-12-14: try-hola/apps: dependabot-alerts is unverifiable (HTTP 403 (needs admin access)). Removable by: Owner verifies manually in repository settings (repos/try-hola/apps/vulnerability-alerts) with a token that can read it.
- Blocker (closed) since 2026-12-14: try-hola/apps: private-vuln-reporting is absent (enabled: false). Closed 2026-12-25: private vulnerability reporting reads enabled: true on both repositories (gh api, evidence above), and the governance check run committed in hola#808 records it present on both. Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/private-vulnerability-reporting).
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

- Notes: Anchors re-read with gh api on 2026-12-15: hola#694 open.
- Evidence `blocked` at `f9f5217` on 2026-12-15: `scripted secret and private-infrastructure pattern scan over tracked files and full git history of try-hola/hola and try-hola/apps, plus image metadata, examples and committed evidence JSON` [devcontainer (Linux x86_64, no Docker daemon, no browser, no VM, no registry), Bun 1.3.14, branch 018-release-docs-governance (main 0abcc02 merged)]
  - Public-content audit run on 2026-12-15: 4 findings, reported privately to the owner (details are deliberately not recorded in the repository). Nothing was rotated, redacted from history or deleted.
  - hola#694
- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - docs check over 35 documents: 0 issues (links, anchors, registered hola commands, experimental Tailscale, MCP rule). Documentation consistency only, not a tested install.
- Blocker (open) since 2026-12-15: 4 public-content audit findings await owner triage (any rotation or redaction is the owner's decision; no history rewrite without approval). Removable by: Owner triages the private findings referenced by hola#694.
- Blocker (open) since 2026-12-15: Issue and pull-request comments, Actions logs and published image layers were not covered by the audit. Removable by: A follow-up audit of those surfaces by someone with access.

#### Task 40: Refresh positioning around consolidated and integrated home lab rather than a Compose wrapper; update September announcement.

- Evidence `pass` at `31dbfe4` on 2026-12-15: `bun run --cwd packages/release launch claims check` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Launch claims registry (docs/launch/claims.json, rendered as docs/launch/CLAIMS.md, spec 019): 49 claims and 9 cut claims, every source path, heading and URL resolves, every capability and process claim rests on a ledger entry that is not Not started or Deferred. Positions Hola as a single-host integrated platform in public beta with its limits stated, not a Compose wrapper.
- Evidence `pass` at `31dbfe4` on 2026-12-15: `bun run --cwd packages/release launch drafts <private drafts directory>` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - The announcement and the introduction (private drafts, not in the repository) cite only registered claims, quote current ledger statuses and pass the sanitization rules. The September announcement is superseded by them.
- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release launch claims check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Launch claims registry checked: 58 claims, 0 issues; `launch sanitize docs/release docs/launch docs/community`: 0 findings. Spec 019 work. No announcement copy is committed.
  - docs/launch/claims.json
- Evidence `pass` at `3fddb4e` on 2026-12-15: `notion create private draft` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Private Notion staging draft created (announcement); owner review pending; no copy is committed to the repository.
  - https://app.notion.com/p/438acfdc54e881a99948c01adb396182
- Blocker (open) since 2026-12-15: No release has passed qualification, so the announcement cannot yet describe a qualified product (gate G11). Removable by: A QUALIFIED report is committed for the release the announcement names (gate G02).
- Blocker (open) since 2026-12-15: The owner has not reviewed or approved the announcement and introduction drafts. Removable by: Owner review of the private drafts; re-run the drafts validation on the day they are published.
- Blocker (open) since 2026-12-15: Owner review of the private Notion draft (announcement) is outstanding. Removable by: Owner reviews and approves or rejects the private draft.

#### Task 41: Finish minimal public website with release-specific install CTA, features, documentation, GitHub links and catalog preview generated from official catalog.

- Notes: Split to prompt 09 (website). Prompt 09a (spec 019) covers tasks 40, 42, 43 and 44 and writes no site code. Launch material refers to the landing page only through the HOLA_LANDING_URL placeholder, defined once in docs/launch/claims.json with no value until this task decides the site and its host.
- Blocker (open) since 2026-12-15: Public website deferred by the owner to the get2know.io redesign (prompt 09); website, release, README, catalog and announcement cannot be compared until it exists (tracked in hola#719). Removable by: Owner delivers the get2know.io redesign (prompt 09) so the website exists.

#### Task 42: Create sanitized current screenshots, architecture diagram, short install GIF, 2–3 minute workflow demo, social assets and announcement copy.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#698 open.
- Evidence `pass` at `31dbfe4` on 2026-12-15: `bash bin/vm-capture.selftest.sh` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Capture tooling bin/vm-capture + bin/lib/capture.mjs (spec 019) verified offline: every refusal path (inexact tag, tag not on origin, no committed QUALIFIED report, no test CA, missing Proxmox variables, missing tools) exits 3 before any VM; a dry run writes every output and runs the real sanitization; a failing scan exits 1 and marks the output UNSANITIZED; the known-secrets file stays outside the output and is removed. Tooling only: no capture.
- Evidence `pass` at `31dbfe4` on 2026-12-15: `bin/vm-capture --release cli-v0.11.0-rc.18 --dry-run` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Dry run: harness rehearsal with faked VM, CLI, browser and ffmpeg steps; launch sanitize PASS over its output. A dry run is never evidence of a capture.
- Evidence `blocked` at `31dbfe4` on 2026-12-15: `bin/vm-capture --release <qualified tag>` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - The real capture (screenshots, install GIF, 2-3 minute demo) did not run: no release is qualified, there is no Proxmox host or test CA in this environment, and the CLI refuses unsigned releases (hola#652, hola#695).
  - hola#698
- Evidence `pass` at `31dbfe4` on 2026-12-15: `packages/release/src/__tests__/launch-diagram.test.ts (bun run test)` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Text architecture diagram docs/architecture-diagram.md: every node has a legend row whose term appears in docs/ARCHITECTURE.md, and ARCHITECTURE.md links it.
- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release launch claims check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Launch claims registry checked: 58 claims, 0 issues; `launch sanitize docs/release docs/launch docs/community`: 0 findings. Spec 019 work. No announcement copy is committed.
  - docs/launch/claims.json
- Blocker (open) since 2026-12-15: No capture has run: no release is qualified (gate G02), and no release is signed (hola#652). Removable by: A committed QUALIFIED report for a signed release, then bin/vm-capture --release <that tag> exits 0 with SANITIZE.txt PASS (hola#698).
- Blocker (open) since 2026-12-15: Proxmox infrastructure and a test CA are not available to the authoring environment. Removable by: Owner-provided infrastructure (docs/release/README.md, Owner-provided infrastructure).
- Blocker (open) since 2026-12-15: Frame review and social assets are not done; the scan cannot read text drawn inside images. Removable by: A person reviews every captured frame and makes the social assets from reviewed media (hola#698).

#### Task 43: Prepare article series: introduction, one front door, capability contracts, upgrade safety, agents/private MCP (conditional), app contribution.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#593 open.
- Evidence `pass` at `31dbfe4` on 2026-12-15: `bun run --cwd packages/release launch drafts <private drafts directory>` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Six article drafts (introduction, one front door, capability contracts, upgrades, agents and private MCP, packaging) and a six-part series plan, kept private: every claim identifier is registered and not cut, each claims table matches its text and the current ledger, no unlisted hosts, no sanitization findings. The agents and private MCP part is marked contingent on the real-tailnet validation.
  - hola#593
- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release launch claims check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Launch claims registry checked: 58 claims, 0 issues; `launch sanitize docs/release docs/launch docs/community`: 0 findings. Spec 019 work. No announcement copy is committed.
  - docs/launch/claims.json
- Evidence `pass` at `3fddb4e` on 2026-12-15: `notion create private draft` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Private Notion staging draft created (community post); owner review pending; no copy is committed to the repository.
  - https://app.notion.com/p/438acfdc54e881f68135e711eec6b6c1
- Blocker (open) since 2026-12-15: The agents and private MCP article is contingent: private Tailscale ingress has never been verified on a real tailnet. Removable by: The real-tailnet validation passes (hola#593); until then the series runs with five parts.
- Blocker (open) since 2026-12-15: The series depends on a qualified, signed release and on owner review of the drafts. Removable by: Gate G02 passes, hola#652 ships a signed release, and the owner approves each draft after re-running the drafts validation.
- Blocker (open) since 2026-12-15: Owner review of the private Notion draft (community post) is outstanding. Removable by: Owner reviews and approves or rejects the private draft.

#### Task 44: Establish GitHub Discussions or a documented community channel, support and moderation workflow; defer Discord until demand.

- Notes: Anchors re-read with gh api on 2026-12-15: hola#375 open; hola#699 open.
- Deferred: Owner decision to skip the community channel for now: "Let's skip the community channel for now - maybe that'll be discord later". No Discussions categories are created; docs/community/discussions.md and the pages that pointed to the categories say the channel is on hold. The discussion forms stay committed for a later revival. Support stays on SUPPORT.md and issues; security stays on the private route in SECURITY.md. (approved by Owner (pofallon) on 2026-12-25)
- Evidence `pass` at `31dbfe4` on 2026-12-15: `bun run --cwd packages/release test (launch-community.test.ts) and docs check` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Community entry point (spec 019): GitHub Discussions categories help, requests, showcase and announcements with one form each in .github/DISCUSSION_TEMPLATE/, docs/community/discussions.md (category plan, owner steps) and docs/community/guidelines.md (help, requests, showcase, contributing, moderation including vulnerabilities posted in public). Security stays private through SECURITY.md; no Discord or other chat prerequisite (Discord deferred). SUPPORT.md, CONTRIBUTING.md and the issue chooser point to it.
- Evidence `pass` at `31dbfe4` on 2026-12-15: `gh api repos/try-hola/hola --jq .has_discussions` [devcontainer (Linux x86_64, no Docker daemon, no Proxmox, no browser binaries), Bun 1.3.14, branch 019-launch-assets-community (uncommitted working tree on main 31dbfe4)]
  - Discussions is enabled on try-hola/hola. The categories themselves could not be listed or created (no GraphQL access and no settings access from this environment).
  - hola#699
- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release launch claims check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Launch claims registry checked: 58 claims, 0 issues; `launch sanitize docs/release docs/launch docs/community`: 0 findings. Spec 019 work. No announcement copy is committed.
  - docs/launch/claims.json
- Evidence `pass` at `e8eb0cc` on 2026-12-25: `gh api repos/try-hola/hola/private-vulnerability-reporting && gh api repos/try-hola/apps/private-vulnerability-reporting` [Claude Code cloud session (Linux, no Docker daemon), gh CLI (REST GET only), Bun 1.4.5, main e8eb0cc]
  - Private vulnerability reporting reads {"enabled":true} on both try-hola/hola and try-hola/apps (re-read 2026-12-25). SECURITY.md names it as the only private route in both repositories (hola#808, merged as e8eb0cc; apps#327, merged as b5f8a27), and hola#808 committed a fresh governance check run in docs/release/governance.json with private-vuln-reporting present on both. Settings read only; no real-host behaviour is claimed.
  - hola#808
  - apps#327
  - SECURITY.md
  - docs/release/governance.json
- Blocker (closed) since 2026-12-15: The four Discussions categories with the committed slugs do not exist yet, so the forms do not apply. Closed 2026-12-25: superseded by the owner's deferral of this task (see deferral); reopen it if the task is resumed with GitHub Discussions. Removable by: Owner creates the categories (docs/community/discussions.md, owner steps) and checks each form (hola#699).
- Blocker (closed) since 2026-12-15: Private vulnerability reporting is disabled, so the documented private route is the "Security contact request" fallback. Closed 2026-12-25: private vulnerability reporting reads enabled: true on both repositories (gh api, evidence above) and SECURITY.md names it as the private route (hola#808, apps#327). Removable by: Owner enables private vulnerability reporting (hola#375, ledger task 38).

#### Task 45: Invitation-only preview with about 5–10 users across hardware/experience; observe unaided installation, collect feedback, fix blockers, requalify before announcing.

- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release preview check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Preview kit (docs/release/preview/{README,CONSENT,OBSERVATION,FEEDBACK}.md) and the anonymous outcome record exist and validate; the record is empty. This proves the process documents, not any preview run.
  - docs/release/preview/outcomes.json
  - docs/release/preview/README.md
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release preview check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - NOT RUN: the external preview. No authorization, no participants and no frozen candidate exist, so no outcome can be recorded.
- Evidence `pass` at `3fddb4e` on 2026-12-15: `notion create private draft` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Private Notion staging draft created (invitation); owner review pending; no copy is committed to the repository.
  - https://app.notion.com/p/438acfdc54e881ab9427f64f89abcfba
- Blocker (open) since 2026-12-15: The owner has not authorized an external preview or its recruitment channel; nothing in the repository contacts anyone. Removable by: Owner authorizes recruitment of about five to ten participants and the approved channel (docs/release/preview/README.md).
- Blocker (open) since 2026-12-15: The preview needs a frozen, qualified candidate to run against, and none exists (task 15). Running the preview is tracked in hola#718. Removable by: Owner chooses the candidate and the real-host qualification report is committed.
- Blocker (open) since 2026-12-15: Owner review of the private Notion draft (invitation) is outstanding. Removable by: Owner reviews and approves or rejects the private draft.

#### Gate G01

- Evidence `blocked` at `3fddb4e` on 2026-12-15: `see ledger tasks` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Not verified. NOT RUN: no unfamiliar user has installed Hola from public instructions (task 32 independent run hola#692; preview task 45).
  - docs/quickstart.md
  - docs/release/preview/README.md
- Blocker (open) since 2026-12-15: The installer refuses every published release until the first signed release exists (hola#695), and the README installs from main rather than a pinned tag (finding recorded in spec 022 research R8; pinning is a post-approval release-order step, hola#717). Removable by: Owner publishes the first signed release (hola#652, hola#695) and approves pinning the documented install.
- Blocker (open) since 2026-12-15: No independent fresh-user run of the quickstart (hola#692) and no external preview (hola#718). Removable by: Owner authorizes an independent run and the preview.

#### Gate G02

- Evidence `blocked` at `d9d22ad` on 2026-12-14: `see ledger task(s) 13, 15` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - Not verified. Mirrors the open blockers of task(s) 13, 15.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `bin/vm-qualify --candidate cli-v0.11.0-rc.18` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Not verified. NOT RUN: no real-host qualification report; bin/vm-qualify exits 3 (blocked): PROXMOX_API_URL, PROXMOX_NODE, PROXMOX_TOKEN_ID, PROXMOX_TOKEN_SECRET and VM_TEMPLATE_ID are missing. No Docker daemon socket, Docker Hub returns 429 and GHCR blob downloads are blocked by the proxy here. No report is committed.
  - docs/release/candidate.json
- Evidence `pass` (pass 41, fail 0, skip 0) at `c6a230f` on 2026-12-28: `VM_TRUSTED_TLS=1 VM_MEMORY=4096 bin/vm-qualify --candidate cli-v0.11.0-rc.22 --from cli-v0.10.0 --phase all --report logs/vm-qualify/report.json` [owner's test bench, disposable Proxmox VMs, authentik, trusted test TLS; harness c6a230f, clean, the same commit as the candidate]
  - First real-host qualification. cli-v0.11.0-rc.22 (c6a230f) QUALIFIED on real hosts: 41 of 41 cases PASS, 40 critical and 1 non-critical (provider-remove), across the fresh phase (30 cases) and the update phase from cli-v0.10.0 (11 cases), 2026-12-28 23:24:07 to 23:50:18 UTC. Both VMs were destroyed. Release run 52358093283 (CLI Release, cli-v0.11.0-rc.22) succeeded; the bench verified the signed SHA256SUMS, the image signatures and attestations, and the multi-arch server (sha256:89f11cc26c8895661054672592c40e5e291a1da7e03b21a8ae502d702e9ddfc6) and web (sha256:4011628b0e49a0ac1ed590b353ef480668f52e4a333ed6ba0b1b53822a337a46) image digests. Not covered: the opt-in recovery and catalog phases, and the MCP phase (separate, not release evidence). The item carries no candidate fingerprint: docs/release/candidate.json names no version or tag and pins 3fddb4e, so the decision does not count this run for the candidate-bound gate. An earlier real-host run, of cli-v0.11.0-rc.21 on 2026-12-26, was NOT QUALIFIED (uninstall answered 404, hola#811, fixed by hola#821); its report is not committed.
  - docs/release/qualification/2026-12-28-cli-v0.11.0-rc.22-QUALIFIED.json
- Evidence `pass` at `c6a230f` on 2026-12-29: `gh api 'repos/try-hola/hola/actions/workflows/integration.yml/runs?head_sha=c6a230f910044b1bf01c143c122ebc23589c683f'` [GitHub Actions, integration.yml on push to main (Docker daemon), read with gh api]
  - integration.yml run 52349426200 on main at c6a230f (the cli-v0.11.0-rc.22 commit), 2026-12-28: success. `bun run test:integration` has run green with a Docker daemon. It is still not a required check (hola#635, open).
- Blocker (closed) since 2026-12-14: No Docker daemon in the authoring environment: `bun run test:integration` was not run here. Integration remains unverified until CI runs it. Closed 2026-12-29: integration.yml ran green with a Docker daemon on main at c6a230f (run 52349426200, 2026-12-28; evidence above). Removable by: The first CI run of integration.yml on the PR for this branch (green, with a Docker daemon).
- Blocker (closed) since 2026-12-14: No Proxmox endpoint or self-hosted runner: no real `bin/vm-qualify` run exists, so there is no real-host bootstrap, update or recovery evidence. Closed 2026-12-28: a real bin/vm-qualify run exists and its report is committed (docs/release/qualification/2026-12-28-cli-v0.11.0-rc.22-QUALIFIED.json): fresh and update phases on disposable Proxmox VMs, QUALIFIED. It ran by hand on the owner's test bench, not through qualify.yml. Recovery did not run; that is the blocker below. Removable by: Owner provides the infrastructure listed in docs/release/README.md (Proxmox token, template VM, `hola-qualify` runner, test CA) and a real run is committed.
- Blocker (open) since 2026-12-28: No real-host replacement-host recovery evidence: the opt-in `recovery` phase of bin/vm-qualify has not run (the 2026-12-28 run used --phase all, which is fresh and update only; G06, task 11, hola#646). Removable by: Owner runs bin/vm-qualify --phase recovery with the replacement-VM address and off-host restic repository listed in docs/release/README.md, and the report is committed (hola#646).
- Blocker (closed) since 2026-12-14: The default suite is not hermetic: catalog-oci.test.ts fetches httpbin.org and its catch-all tests cannot fail (try-hola/hola#634). Closed 2026-12-29: hola#634 reads closed (gh api, closed 2026-12-15); catalog-oci.test.ts no longer fetches httpbin.org. Removable by: hola#634 resolved.
- Blocker (open) since 2026-12-14: `integration` is not a required check until it has 10 consecutive green runs on main (try-hola/hola#635, owner action). Removable by: Owner marks the check required after 10 green runs.
- Blocker (open) since 2026-12-14: Planning only: no stable-channel candidate is designated. The proposal (cli-v0.11.0-rc.18 as candidate; the plan of record calls cli-v0.10.0 the baseline, which is 106 commits behind main) awaits an owner decision. Removable by: Owner designates the candidate; a real `bin/vm-qualify` report for it is committed.
- Blocker (open) since 2026-12-15: No candidate version, tag or built artifacts exist, so there is nothing for a real-host run to qualify (docs/release/candidate.json). Removable by: Owner chooses the candidate version.

#### Gate G03

- Evidence `blocked` at `3fddb4e` on 2026-12-15: `see ledger tasks` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Not verified. Hermetic regression of F01-F16 passes (docs/security/september-findings.md); every real-host column is NOT RUN (hola#691).
  - docs/security/september-findings.md
- Blocker (open) since 2026-12-15: Real-host regression of the September findings F01-F16 on the candidate has not run (hola#691), and open security items remain (hola#478, hola#538, hola#552, hola#551, hola#656). Removable by: Owner provides the infrastructure; the findings are re-run on the candidate.

#### Gate G04

- Evidence `blocked` at `3fddb4e` on 2026-12-15: `see ledger tasks` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Not verified. NOT RUN: positive and negative isolation and grant tests on a real host (tasks 01-03).
- Blocker (open) since 2026-12-15: Real-host positive and negative boundary tests have not run; a candidate fingerprint does not exist to bind them to. Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.

#### Gate G05

- Evidence `blocked` at `3fddb4e` on 2026-12-15: `see ledger tasks` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Not verified. NOT RUN: signature and provenance verification against produced artifacts. No signed release exists; a read-only anonymous probe finds the catalog bundles pullable but unsigned (docs/release/artifact-trust.json).
  - docs/release/artifact-trust.json
  - docs/release/ARTIFACT_TRUST.md
- Evidence `blocked` at `df85383` on 2026-12-20: `see ledger tasks 05 and 29` [devcontainer (Linux, no Docker daemon, no cosign, Sigstore TUF hosts blocked by the session proxy), Bun 1.3.14]
  - Not verified. Observed on 2026-12-20: hola#652 step 1 (apps signing + backfill), 32/36 references carry a signature; step 3, cli-v0.11.0-rc.19 SHA256SUMS verifies against the cli-release identity. Still NOT RUN: cosign verify of images and bundles, gh attestation verify, and server verification against the signed catalog on a host.
  - docs/release/artifact-trust.json
  - docs/release/ARTIFACT_TRUST.md
- Blocker (open) since 2026-12-15: First signed release (observed: cli-v0.11.0-rc.19), apps signing backfill (observed: 32/36 signed) and verification against produced artifacts: images, bundles and attestations still unverified (hola#652, hola#527). Removable by: Owner runs the image, bundle and attestation verification in docs/release/ARTIFACT_TRUST.md "Verify by hand" against a signed release and installs on a qualification VM against the signed catalog (hola#652).

#### Gate G06

- Evidence `blocked` at `3fddb4e` on 2026-12-15: `see ledger tasks` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Not verified. NOT RUN: replacement-host disaster recovery drill (docs/DISASTER_RECOVERY.md section 8; hola#646).
  - docs/DISASTER_RECOVERY.md
- Blocker (open) since 2026-12-15: The replacement-host recovery drill has not been run on disposable VMs (hola#646); restoring a restore provider from its own captures is circular (hola#499). Removable by: Owner provides disposable VMs and runs the drill.

#### Gate G07

- Evidence `blocked` at `3fddb4e` on 2026-12-15: `see ledger tasks` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Not verified. NOT RUN: 34 catalog bundles for 32 apps in the freeze record (33 community, 1 experimental); every bundle digest resolved anonymously on 2026-12-15; recorded host scenarios are not-run except one pass and one blocked, and no run had a disposable host (environment registry-api).
  - docs/release/candidate.json
- Blocker (open) since 2026-12-15: Catalog qualification evidence is registry-only; no disposable-host run exists (apps#254, apps#255, hola#679). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.

#### Gate G08

- Evidence `blocked` at `3fddb4e` on 2026-12-15: `see ledger tasks` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Not verified. NOT RUN: real-host authentication, upgrade, rollback and uninstall including interruption and host restart (tasks 07, 09, 12, 21).
- Blocker (open) since 2026-12-15: Real-host upgrade, rollback, interruption and host-restart behaviour is unproven; the harness has no reboot case (hola#716); the Authentik login branding is open (hola#408). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.

#### Gate G09

- Evidence `pass` at `3fddb4e` on 2026-12-15: `bun run --cwd packages/release docs check` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Partial. docs check over 35 documents: 0 issues; Tailscale is labelled experimental everywhere and the host matrix separates tested from expected hosts (docs/host-support.md). Real-tailnet validation is NOT RUN (hola#593).
  - docs/host-support.md
  - docs/release/public-beta/RELEASE_NOTES.md
- Blocker (open) since 2026-12-15: Real-tailnet validation is NOT RUN (hola#593) and the host matrix has no row tested on the candidate. Removable by: Owner provides a tailnet and a qualified candidate.

#### Gate G10

- Evidence `blocked` at `3fddb4e` on 2026-12-15: `see ledger tasks` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Not verified. NOT RUN: the external preview. No authorization, participants or candidate exist; the preview kit and outcome record are in place.
  - docs/release/preview/README.md
  - docs/release/preview/outcomes.json
- Blocker (open) since 2026-12-15: No preview authorization and no qualified candidate (tasks 15 and 45; hola#718). Removable by: Owner authorizes the preview and chooses the candidate.

#### Gate G11

- Evidence `blocked` at `3fddb4e` on 2026-12-15: `see ledger tasks` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Not verified. The website does not exist. Private Notion staging drafts (announcement, invitation, community post) await owner review; no announcement copy is in the repository.
  - https://app.notion.com/p/438acfdc54e881a99948c01adb396182
  - https://app.notion.com/p/438acfdc54e881ab9427f64f89abcfba
  - https://app.notion.com/p/438acfdc54e881f68135e711eec6b6c1
- Blocker (open) since 2026-12-15: Public website deferred by the owner to the get2know.io redesign (prompt 09); website, release, README, catalog and announcement cannot be compared until it exists (hola#719). Removable by: Owner delivers the get2know.io redesign (prompt 09) so the website exists.
- Blocker (open) since 2026-12-15: Owner review of the private Notion drafts (announcement, preview invitation, community post) is outstanding. Removable by: Owner reviews the private drafts.

#### Gate G12

- Evidence `blocked` at `d9d22ad` on 2026-12-14: `see ledger task(s) 38` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - Not verified. Mirrors the open blockers of task(s) 38.
- Evidence `blocked` at `3fddb4e` on 2026-12-15: `see ledger tasks` [devcontainer (Linux, no Docker daemon, no Proxmox, no tailnet), Bun 1.3.14]
  - Partial. Documents, governance read and community policies exist; settings-level items remain open blockers (private vulnerability reporting, required reviews, Discussions categories hola#699).
  - docs/release/governance.json
- Evidence `pass` at `e8eb0cc` on 2026-12-25: `gh api repos/try-hola/hola/private-vulnerability-reporting && gh api repos/try-hola/apps/private-vulnerability-reporting` [Claude Code cloud session (Linux, no Docker daemon), gh CLI (REST GET only), Bun 1.4.5, main e8eb0cc]
  - Private vulnerability reporting reads {"enabled":true} on both try-hola/hola and try-hola/apps (re-read 2026-12-25). SECURITY.md names it as the only private route in both repositories (hola#808, merged as e8eb0cc; apps#327, merged as b5f8a27), and hola#808 committed a fresh governance check run in docs/release/governance.json with private-vuln-reporting present on both. Settings read only; no real-host behaviour is claimed.
  - hola#808
  - apps#327
  - SECURITY.md
  - docs/release/governance.json
- Blocker (open) since 2026-12-14: try-hola/hola: required-reviews is absent (required_approving_review_count: 0). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/hola: dependabot-alerts is unverifiable (HTTP 403 (needs admin access)). Removable by: Owner verifies manually in repository settings (repos/try-hola/hola/vulnerability-alerts) with a token that can read it.
- Blocker (closed) since 2026-12-14: try-hola/hola: private-vuln-reporting is absent (enabled: false). Closed 2026-12-25: private vulnerability reporting reads enabled: true on both repositories (gh api, evidence above), and the governance check run committed in hola#808 records it present on both. Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/private-vulnerability-reporting).
- Blocker (open) since 2026-12-14: try-hola/hola: code-of-conduct is absent (files.code_of_conduct is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/community/profile).
- Blocker (open) since 2026-12-14: try-hola/hola: hangar-run is unverifiable (not performed by this check). Removable by: Owner verifies manually in repository settings (n/a (manual)) with a token that can read it.
- Blocker (open) since 2026-12-14: try-hola/apps: branch-protection is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: required-checks is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: required-reviews is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: force-push-blocked is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Blocker (open) since 2026-12-14: try-hola/apps: secret-scanning is absent (disabled). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps .security_and_analysis.secret_scanning.status).
- Blocker (open) since 2026-12-14: try-hola/apps: push-protection is absent (disabled). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps .security_and_analysis.secret_scanning_push_protection.status).
- Blocker (open) since 2026-12-14: try-hola/apps: dependabot-alerts is unverifiable (HTTP 403 (needs admin access)). Removable by: Owner verifies manually in repository settings (repos/try-hola/apps/vulnerability-alerts) with a token that can read it.
- Blocker (closed) since 2026-12-14: try-hola/apps: private-vuln-reporting is absent (enabled: false). Closed 2026-12-25: private vulnerability reporting reads enabled: true on both repositories (gh api, evidence above), and the governance check run committed in hola#808 records it present on both. Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/private-vulnerability-reporting).
- Blocker (open) since 2026-12-14: try-hola/apps: codeowners is absent (no CODEOWNERS file). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/contents/.github/CODEOWNERS | repos/try-hola/apps/contents/CODEOWNERS | repos/try-hola/apps/contents/docs/CODEOWNERS).
- Blocker (open) since 2026-12-14: try-hola/apps: security-policy is absent (no SECURITY.md). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/contents/SECURITY.md | repos/try-hola/apps/contents/.github/SECURITY.md | repos/try-hola/apps/contents/docs/SECURITY.md).
- Blocker (open) since 2026-12-14: try-hola/apps: contributing is absent (files.contributing is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/community/profile).
- Blocker (open) since 2026-12-14: try-hola/apps: code-of-conduct is absent (files.code_of_conduct is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/community/profile).
- Blocker (open) since 2026-12-14: try-hola/apps: hangar-run is unverifiable (not performed by this check). Removable by: Owner verifies manually in repository settings (n/a (manual)) with a token that can read it.
- Blocker (open) since 2026-12-14: Hangar governance run not performed: the Hangar tooling is not available to this environment. Removable by: Owner runs the Hangar governance checks across both repositories and records the result.

#### Requirement R01

- Notes: Added with the release/announcement split: the announcement decision needs it and the release decision does not (docs/release/decisions.json). Not a plan-of-record gate, so it is a requirement rather than a new gate id.
- Blocker (open) since 2026-12-30: MCP ships experimental and off by default in the release the release decision covers (owner decision, 2026-12-30). Which release makes it a supported feature is not decided. Proposal, not a decision: MCP ships as supported in 0.12.0, and the announcement is of that build. Removable by: Owner decides which release makes MCP a supported feature.
- Blocker (open) since 2026-12-30: No evidence that MCP is supported on a frozen candidate. MCP qualification (bin/vm-qualify --phase mcp) is not release evidence today, and the decision refuses a committed qualification report that carries an mcp phase. Removable by: A maintainer records passing MCP evidence bound to the candidate being announced, once MCP is no longer experimental.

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
