# Release readiness ledger

> Generated from `docs/release/ledger.json` - do not edit. Regenerate with `bun run --cwd packages/release ledger render`.

Plan of record: https://app.notion.com/p/434acfdc54e8816a8922ea9da6d28a1c (reviewed 2026-12-12).

## Summary

| Status | Tasks | Gates |
| --- | --- | --- |
| Not started | 38 | 10 |
| In progress | 7 | 2 |
| In review | 0 | 0 |
| Verified | 0 | 0 |
| Deferred | 0 | 0 |

## P0 tasks

### Security and trust

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | Isolate app networks and platform services; direct app-to-app and auth database access denied unless explicitly authorized; preserve ingress, scoped provider APIs and migration safety. | TBD | Not started | 02 | G03, G04 | [hola#480](https://github.com/try-hola/hola/issues/480) | 0 | 0 |
| 02 | Replace privileged-container warning with declared, narrowly scoped operator consent; Gitea runner and Running Man need explicit policy or safe alternatives. | TBD | Not started | 02 | G03, G04 | [hola#522](https://github.com/try-hola/hola/issues/522) | 0 | 0 |
| 03 | Review, grant and revoke provider privileges at install/upgrade/runtime; no silent Backrest loss or privilege gain; reconcile legacy grants. | TBD | Not started | 02 | G03, G04 | [hola#531](https://github.com/try-hola/hola/issues/531), [hola#500](https://github.com/try-hola/hola/issues/500) | 0 | 0 |
| 04 | Close secret exposure through app-visible .hola/env.json, backups, logs, non-admin API and admin-key cookies; opaque revocable server sessions; redaction. | TBD | Not started | 02 | G03 | [hola#478](https://github.com/try-hola/hola/issues/478), [hola#525](https://github.com/try-hola/hola/issues/525), [hola#438](https://github.com/try-hola/hola/issues/438) | 0 | 0 |
| 05 | Sign CLI, Compose archives, platform images and official catalog OCI bundles; publish checksums, SBOMs, provenance, image scans and visible verification verdicts; define custom vs official trust. | TBD | Not started | 03 | G05 | [hola#527](https://github.com/try-hola/hola/issues/527), [hola#528](https://github.com/try-hola/hola/issues/528), [hola#552](https://github.com/try-hola/hola/issues/552), [hola#551](https://github.com/try-hola/hola/issues/551) | 0 | 0 |
| 06 | Revalidate all 16 September findings against release candidate; real-host negative tests, no unresolved high-impact risks. | TBD | Not started | 08 | G03 | - | 0 | 0 |

### Reliability and release

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 07 | Refuse unavailable versions before activation; qualify migration waypoints, required snapshots and data-aware rollback. | TBD | Not started | 04 | G03, G08 | [hola#562](https://github.com/try-hola/hola/issues/562), [hola#284](https://github.com/try-hola/hola/issues/284), [apps#45](https://github.com/try-hola/apps/issues/45) | 0 | 0 |
| 08 | Coordinate backup prepare/finalize with lifecycle locks; immutable release targets; atomic provider restore with original retained on failure. | TBD | Not started | 04 | G03 | [hola#539](https://github.com/try-hola/hola/issues/539), [hola#540](https://github.com/try-hola/hola/issues/540), [hola#538](https://github.com/try-hola/hola/issues/538) | 0 | 0 |
| 09 | Reconcile interrupted deployment state with Docker at startup; actionable retry/recovery, host reboot behavior. | TBD | Not started | 04 | G08 | [hola#542](https://github.com/try-hola/hola/issues/542), [apps#134](https://github.com/try-hola/apps/issues/134) | 0 | 0 |
| 10 | Handle full disk, pull hangs, bounded cancellation, queue recovery, storage preflight and safe retention. | TBD | Not started | 04 | G03 | [hola#573](https://github.com/try-hola/hola/issues/573), [hola#413](https://github.com/try-hola/hola/issues/413) | 0 | 0 |
| 11 | Demonstrate full replacement-host recovery of app data, state, secrets and authentication; solve/document backup provider bootstrap. | TBD | Not started | 04 | G06 | [hola#499](https://github.com/try-hola/hola/issues/499) | 0 | 0 |
| 12 | Enforce per-bundle version platform compatibility via minHolaVersion; unknown required capabilities fail closed, optional extras documented. | TBD | In progress | 05 | G08 | [hola#417](https://github.com/try-hola/hola/issues/417) | 3 | 3 |
| 13 | Gate release on real-Docker, browser, bootstrap, update and recovery tests; eliminate flakes. | TBD | In progress | 01 | G02 | [hola#244](https://github.com/try-hola/hola/issues/244), [hola#543](https://github.com/try-hola/hola/issues/543), [hola#532](https://github.com/try-hola/hola/issues/532), [hola#634](https://github.com/try-hola/hola/issues/634), [hola#635](https://github.com/try-hola/hola/issues/635) | 4 | 4 |
| 14 | Validate real-tailnet V1–V10 plus SC-001/009, or explicitly mark experimental and exclude from supported claims. | TBD | In progress | 05 | G09 | [hola#593](https://github.com/try-hola/hola/issues/593) | 1 | 1 |
| 15 | Select and qualify a stable-channel public beta release; pin documented installs to tested artifacts and publish notes, rollback instructions and known limits. | TBD | In progress | 01 | G02 | - | 1 | 1 |

## P1 tasks

### First-time user experience

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 16 | Guided first install with up-front Docker, DNS/TLS, resource and port checks. | TBD | Not started | 06 | G01 | - | 0 | 0 |
| 17 | Validate LAN-only installation with trusted TLS and SSO, no public IP/port-forward requirement. | TBD | Not started | 06 | G01 | [hola#452](https://github.com/try-hola/hola/issues/452) | 0 | 0 |
| 18 | CLI usability sweep: stale catalog, refresh, credentials hangs, missing logs and job error, noninteractive uninstall, correct credentials hints. | TBD | Not started | 06 | - | [hola#614](https://github.com/try-hola/hola/issues/614), [hola#615](https://github.com/try-hola/hola/issues/615), [hola#616](https://github.com/try-hola/hola/issues/616), [hola#617](https://github.com/try-hola/hola/issues/617), [hola#618](https://github.com/try-hola/hola/issues/618), [hola#619](https://github.com/try-hola/hola/issues/619), [hola#620](https://github.com/try-hola/hola/issues/620) | 0 | 0 |
| 19 | Dashboard navigation, states, accessibility, mobile, job progress, destructive confirmations. | TBD | Not started | 06 | - | - | 0 | 0 |
| 20 | Correct named instance/hostname resolution and schema/CLI multi-instance consistency. | TBD | In progress | 05 | - | [hola#624](https://github.com/try-hola/hola/issues/624), [hola#453](https://github.com/try-hola/hola/issues/453), [apps#148](https://github.com/try-hola/apps/issues/148) | 2 | 1 |
| 21 | Hola-branded Authentik sign-in, understandable SSO modes and recovery. | TBD | Not started | 06 | G08 | [hola#408](https://github.com/try-hola/hola/issues/408) | 0 | 0 |
| 22 | Add doctor/diagnostic export with secrets removed, actionable errors. | TBD | Not started | 06 | - | - | 0 | 0 |
| 23 | Consolidated operational visibility: failed jobs, app health, backup coverage, certificates and updates. | TBD | Not started | 06 | - | - | 0 | 0 |
| 24 | Traefik dashboard opt-in, base-domain landing, resource defaults. | TBD | Not started | 06 | - | [hola#546](https://github.com/try-hola/hola/issues/546), [hola#603](https://github.com/try-hola/hola/issues/603) | 0 | 0 |
| 25 | Qualify large uploads and safe scoped timeout/body settings. | TBD | In progress | 05 | - | [hola#623](https://github.com/try-hola/hola/issues/623) | 1 | 2 |

### Catalog

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 26 | Qualify each of the 22 official catalog entries: anonymous pulls, install, ingress, auth, persistence, updates, backup/restore, privileges, resources, architecture and docs; record not applicable and not tested explicitly. | TBD | Not started | 07 | G07 | - | 0 | 0 |
| 27 | Define qualification status Verified / Community / Experimental independent of stable/RC/beta version channels; never label untested apps verified. | TBD | Not started | 07 | G07, G09 | - | 0 | 0 |
| 28 | Flagship deep qualification: Gitea, Immich, Paperless-ngx, Mealie, Backrest, Homepage, Dozzle, Omnigraph; keep Omnigraph private-ingress demo contingent on real-tailnet validation. | TBD | Not started | 07 | G07 | - | 0 | 0 |
| 29 | Harden publishing: protected main with catalog regeneration exception, SHA-pinned actions, immutable release versions, public GHCR visibility, signed bundles; Renovate notify-only. | TBD | Not started | 03 | G05 | - | 0 | 0 |
| 30 | Reconcile stale app requests and build contributor packaging tutorial, manifest/schema reference, update and review checklist. | TBD | Not started | 07 | G12 | [apps#25](https://github.com/try-hola/apps/issues/25), [apps#27](https://github.com/try-hola/apps/issues/27), [apps#28](https://github.com/try-hola/apps/issues/28), [apps#33](https://github.com/try-hola/apps/issues/33), [apps#34](https://github.com/try-hola/apps/issues/34) | 0 | 0 |

### Documentation and governance

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 31 | Reconcile README, operations, architecture, PRD, ADR statuses and Notion against actual release; distinguish manual platform backup from provider restore, native/forward-auth/LDAP coverage and experimental features. | TBD | Not started | 08 | G09, G11 | - | 0 | 0 |
| 32 | Tested public quickstart independent of maintainer knowledge. | TBD | Not started | 08 | G01 | - | 0 | 0 |
| 33 | Supported host OS, CPU architecture, Docker/Compose, RAM, disk, DNS/TLS matrix; distinguish tested from theoretical. | TBD | Not started | 08 | G09 | - | 0 | 0 |
| 34 | Operator handbook: install, update, backup, restore, migrate, credential rotation, troubleshoot, uninstall. | TBD | Not started | 08 | G12 | - | 0 | 0 |
| 35 | Security model: trusted operator, Docker socket, app isolation, grants, trust policy, exposure and authentication limits. | TBD | Not started | 08 | G12 | - | 0 | 0 |
| 36 | Extension docs: OCI bundles, manifests, capability contracts, custom catalogs, CLI/SDK/API, only existing MCP capabilities. | TBD | Not started | 08 | G12 | - | 0 | 0 |
| 37 | Release, support, security maintenance, changelog, prerelease and breaking-change policies. | TBD | Not started | 08 | G12 | - | 0 | 0 |
| 38 | Run Hangar governance checks across both repos; verify protected main, code review, dependency/secret scanning, private disclosure, CODEOWNERS, community policies. | TBD | In progress | 01 | G12 | [hola#375](https://github.com/try-hola/hola/issues/375) | 1 | 19 |
| 39 | Public content audit incl. history, logs, images and examples; redact secrets/private infrastructure details, rotate any confirmed exposed credentials, escalate destructive history rewrite for approval. | TBD | Not started | 08 | G12 | - | 0 | 0 |

### Marketing and community

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 40 | Refresh positioning around consolidated and integrated home lab rather than a Compose wrapper; update September announcement. | TBD | Not started | 09 | G11 | - | 0 | 0 |
| 41 | Finish minimal public website with release-specific install CTA, features, documentation, GitHub links and catalog preview generated from official catalog. | TBD | Not started | 09 | G11 | - | 0 | 0 |
| 42 | Create sanitized current screenshots, architecture diagram, short install GIF, 2–3 minute workflow demo, social assets and announcement copy. | TBD | Not started | 09 | G11 | - | 0 | 0 |
| 43 | Prepare article series: introduction, one front door, capability contracts, upgrade safety, agents/private MCP (conditional), app contribution. | TBD | Not started | 09 | - | - | 0 | 0 |
| 44 | Establish GitHub Discussions or a documented community channel, support and moderation workflow; defer Discord until demand. | TBD | Not started | 09 | G12 | - | 0 | 0 |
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

#### Task 20: Correct named instance/hostname resolution and schema/CLI multi-instance consistency.

- Evidence `pass` (pass 2945, fail 0, skip 6) at `08c7f6c` on 2026-12-15: `bun run lint && bun run typecheck && bun run test && bun run build; bun audit` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Full gate green: server 2040 pass / 0 fail, web 432 passed, cli 421 passed + 6 skipped, release 52 pass / 0 fail; build ok; bun audit: no vulnerabilities.
- Evidence `pass` at `08c7f6c` on 2026-12-15: `bun --cwd packages/server test src/__tests__/drafts/token-prefill.test.ts src/__tests__/deployments/named-install-host.test.ts src/__tests__/drafts/preflight-intended.test.ts; cd packages/web && npx vitest run src/__tests__/pages/InstallWizard.compat.test.tsx` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Hermetic: ${HOLA_APP_HOST} stays literal in the draft and resolves to the renamed/second instance host (budget.<base>, vault-family.<base>) in compose, .env and OIDC redirect URIs; preflight with {name, allowMultiple} checks the derived subdomain and the single-instance guard; wizard preview and CLI Host: line.
- Blocker (open) since 2026-12-15: Renamed and second installs of Actual Budget and Vaultwarden, including the OIDC callback round-trip, are verified only hermetically; no real Docker/VM run exists. Removable by: A VM run installing both apps under a custom name and as a second instance, logging in through SSO, recorded here.

#### Task 25: Qualify large uploads and safe scoped timeout/body settings.

- Evidence `pass` at `08c7f6c` on 2026-12-15: `bun --cwd packages/server test src/__tests__/routing/upload-lane.test.ts src/__tests__/routing/upload-lane-compose.test.ts` [devcontainer (Linux, no Docker daemon, no VM, no tailnet), Bun 1.3.14, commit 08c7f6c on branch 015-compat-ingress-tailscale]
  - Hermetic: a largeUploads host gets a TLS-passthrough TCP router (HostSNI, PROXY v2) to the loopback uploads entrypoint and HTTP routers on websecure+uploads; held hosts and lane-off servers get nothing; both compose files bind uploads to 127.0.0.1:8443 with readTimeout 3600s and leave the public entrypoints' timeouts unchanged.
- Blocker (open) since 2026-12-15: No real large upload has been run: Immich and Paperless uploads over the upload lane are unverified (try-hola/hola#643). Removable by: hola#643 resolved with a recorded VM run.
- Blocker (open) since 2026-12-15: The upload-lane window is fixed at 3600s with no bounded operator override (try-hola/hola#641). Removable by: hola#641 resolved.

#### Task 38: Run Hangar governance checks across both repos; verify protected main, code review, dependency/secret scanning, private disclosure, CODEOWNERS, community policies.

- Evidence `blocked` at `d9d22ad` on 2026-12-14: `bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - Read-only GET measurement of both repositories; absent and unverifiable controls are listed as blockers below. The Hangar governance run was not performed.
  - docs/release/governance.json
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
