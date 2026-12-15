# Release readiness ledger

> Generated from `docs/release/ledger.json` - do not edit. Regenerate with `bun run --cwd packages/release ledger render`.

Plan of record: https://app.notion.com/p/434acfdc54e8816a8922ea9da6d28a1c (reviewed 2026-12-12).

## Summary

| Status | Tasks | Gates |
| --- | --- | --- |
| Not started | 40 | 10 |
| In progress | 5 | 2 |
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
| 05 | Sign CLI, Compose archives, platform images and official catalog OCI bundles; publish checksums, SBOMs, provenance, image scans and visible verification verdicts; define custom vs official trust. | TBD | In progress | 03 | G05 | [hola#527](https://github.com/try-hola/hola/issues/527), [hola#528](https://github.com/try-hola/hola/issues/528), [hola#552](https://github.com/try-hola/hola/issues/552), [hola#551](https://github.com/try-hola/hola/issues/551) | 5 | 4 |
| 06 | Revalidate all 16 September findings against release candidate; real-host negative tests, no unresolved high-impact risks. | TBD | Not started | 08 | G03 | - | 0 | 0 |

### Reliability and release

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 07 | Refuse unavailable versions before activation; qualify migration waypoints, required snapshots and data-aware rollback. | TBD | Not started | 04 | G03, G08 | [hola#562](https://github.com/try-hola/hola/issues/562), [hola#284](https://github.com/try-hola/hola/issues/284), [apps#45](https://github.com/try-hola/apps/issues/45) | 0 | 0 |
| 08 | Coordinate backup prepare/finalize with lifecycle locks; immutable release targets; atomic provider restore with original retained on failure. | TBD | Not started | 04 | G03 | [hola#539](https://github.com/try-hola/hola/issues/539), [hola#540](https://github.com/try-hola/hola/issues/540), [hola#538](https://github.com/try-hola/hola/issues/538) | 0 | 0 |
| 09 | Reconcile interrupted deployment state with Docker at startup; actionable retry/recovery, host reboot behavior. | TBD | Not started | 04 | G08 | [hola#542](https://github.com/try-hola/hola/issues/542), [apps#134](https://github.com/try-hola/apps/issues/134) | 0 | 0 |
| 10 | Handle full disk, pull hangs, bounded cancellation, queue recovery, storage preflight and safe retention. | TBD | Not started | 04 | G03 | [hola#573](https://github.com/try-hola/hola/issues/573), [hola#413](https://github.com/try-hola/hola/issues/413) | 0 | 0 |
| 11 | Demonstrate full replacement-host recovery of app data, state, secrets and authentication; solve/document backup provider bootstrap. | TBD | Not started | 04 | G06 | [hola#499](https://github.com/try-hola/hola/issues/499) | 0 | 0 |
| 12 | Enforce per-bundle version platform compatibility via minHolaVersion; unknown required capabilities fail closed, optional extras documented. | TBD | Not started | 05 | G08 | [hola#417](https://github.com/try-hola/hola/issues/417) | 0 | 0 |
| 13 | Gate release on real-Docker, browser, bootstrap, update and recovery tests; eliminate flakes. | TBD | In progress | 01 | G02 | [hola#244](https://github.com/try-hola/hola/issues/244), [hola#543](https://github.com/try-hola/hola/issues/543), [hola#532](https://github.com/try-hola/hola/issues/532), [hola#634](https://github.com/try-hola/hola/issues/634), [hola#635](https://github.com/try-hola/hola/issues/635) | 4 | 4 |
| 14 | Validate real-tailnet V1–V10 plus SC-001/009, or explicitly mark experimental and exclude from supported claims. | TBD | Not started | 05 | G09 | [hola#593](https://github.com/try-hola/hola/issues/593) | 0 | 0 |
| 15 | Select and qualify a stable-channel public beta release; pin documented installs to tested artifacts and publish notes, rollback instructions and known limits. | TBD | In progress | 01 | G02 | - | 1 | 1 |

## P1 tasks

### First-time user experience

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 16 | Guided first install with up-front Docker, DNS/TLS, resource and port checks. | TBD | Not started | 06 | G01 | - | 0 | 0 |
| 17 | Validate LAN-only installation with trusted TLS and SSO, no public IP/port-forward requirement. | TBD | Not started | 06 | G01 | [hola#452](https://github.com/try-hola/hola/issues/452) | 0 | 0 |
| 18 | CLI usability sweep: stale catalog, refresh, credentials hangs, missing logs and job error, noninteractive uninstall, correct credentials hints. | TBD | Not started | 06 | - | [hola#614](https://github.com/try-hola/hola/issues/614), [hola#615](https://github.com/try-hola/hola/issues/615), [hola#616](https://github.com/try-hola/hola/issues/616), [hola#617](https://github.com/try-hola/hola/issues/617), [hola#618](https://github.com/try-hola/hola/issues/618), [hola#619](https://github.com/try-hola/hola/issues/619), [hola#620](https://github.com/try-hola/hola/issues/620) | 0 | 0 |
| 19 | Dashboard navigation, states, accessibility, mobile, job progress, destructive confirmations. | TBD | Not started | 06 | - | - | 0 | 0 |
| 20 | Correct named instance/hostname resolution and schema/CLI multi-instance consistency. | TBD | Not started | 05 | - | [hola#624](https://github.com/try-hola/hola/issues/624), [hola#453](https://github.com/try-hola/hola/issues/453), [apps#148](https://github.com/try-hola/apps/issues/148) | 0 | 0 |
| 21 | Hola-branded Authentik sign-in, understandable SSO modes and recovery. | TBD | Not started | 06 | G08 | [hola#408](https://github.com/try-hola/hola/issues/408) | 0 | 0 |
| 22 | Add doctor/diagnostic export with secrets removed, actionable errors. | TBD | Not started | 06 | - | - | 0 | 0 |
| 23 | Consolidated operational visibility: failed jobs, app health, backup coverage, certificates and updates. | TBD | Not started | 06 | - | - | 0 | 0 |
| 24 | Traefik dashboard opt-in, base-domain landing, resource defaults. | TBD | Not started | 06 | - | [hola#546](https://github.com/try-hola/hola/issues/546), [hola#603](https://github.com/try-hola/hola/issues/603) | 0 | 0 |
| 25 | Qualify large uploads and safe scoped timeout/body settings. | TBD | Not started | 05 | - | [hola#623](https://github.com/try-hola/hola/issues/623) | 0 | 0 |

### Catalog

| ID | Title | Owner | Status | Prompt | Gates | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 26 | Qualify each of the 22 official catalog entries: anonymous pulls, install, ingress, auth, persistence, updates, backup/restore, privileges, resources, architecture and docs; record not applicable and not tested explicitly. | TBD | Not started | 07 | G07 | - | 0 | 0 |
| 27 | Define qualification status Verified / Community / Experimental independent of stable/RC/beta version channels; never label untested apps verified. | TBD | Not started | 07 | G07, G09 | - | 0 | 0 |
| 28 | Flagship deep qualification: Gitea, Immich, Paperless-ngx, Mealie, Backrest, Homepage, Dozzle, Omnigraph; keep Omnigraph private-ingress demo contingent on real-tailnet validation. | TBD | Not started | 07 | G07 | - | 0 | 0 |
| 29 | Harden publishing: protected main with catalog regeneration exception, SHA-pinned actions, immutable release versions, public GHCR visibility, signed bundles; Renovate notify-only. | TBD | In progress | 03 | G05 | - | 4 | 3 |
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
| 38 | Run Hangar governance checks across both repos; verify protected main, code review, dependency/secret scanning, private disclosure, CODEOWNERS, community policies. | TBD | In progress | 01 | G12 | [hola#375](https://github.com/try-hola/hola/issues/375) | 2 | 21 |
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

#### Task 15: Select and qualify a stable-channel public beta release; pin documented installs to tested artifacts and publish notes, rollback instructions and known limits.

- Notes: Candidate proposal awaits an owner decision; nothing here tags, publishes or changes release settings.
- Evidence `pass` at `ebe5cfb` on 2026-12-14: `bun run --cwd packages/release baseline generate` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - Baseline generated against main ebe5cfb (cli 0.11.0-rc.18) from full git data; SC-002 spot-check of sampled cells against git all matched.
  - docs/release/baseline.json
  - docs/release/BASELINE.md
  - specs/011-launch-baseline-qualification/evidence/sc-002-spot-check.md
- Blocker (open) since 2026-12-14: Planning only: no stable-channel candidate is designated. The proposal (cli-v0.11.0-rc.18 as candidate; the plan of record calls cli-v0.10.0 the baseline, which is 106 commits behind main) awaits an owner decision. Removable by: Owner designates the candidate; a real `bin/vm-qualify` report for it is committed.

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

#### Task 38: Run Hangar governance checks across both repos; verify protected main, code review, dependency/secret scanning, private disclosure, CODEOWNERS, community policies.

- Evidence `blocked` at `d9d22ad` on 2026-12-14: `bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, uncommitted working tree on top of d9d22ad]
  - Read-only GET measurement of both repositories; absent and unverifiable controls are listed as blockers below. The Hangar governance run was not performed.
  - docs/release/governance.json
- Evidence `blocked` at `ae1a57e` on 2026-12-15: `bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps` [devcontainer (Linux, no Docker daemon, no Proxmox), Bun 1.3.14, branch 013-artifact-trust-publishing]
  - Contributor evidence (prompt 03): governance gains two supply-chain controls, actions-pinned (present for try-hola/hola, absent for try-hola/apps until its PR merges) and default-token-read-only (unverifiable for both without admin). The Hangar run itself is unchanged and still not performed by this tool.
  - docs/release/governance.json
  - packages/release/src/governance/controls.ts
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
