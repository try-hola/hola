# September 2026 security review: regression record (F01–F16)

The September 2026 security and code-quality review found 16 issues (F01–F16) at commit
`03290b8`. Each was fixed and marked Verified on **hermetic** evidence in September 2026.
This page records whether those fixes still hold on the release candidate, and what has not
been tested on a real host.

- **Re-run:** 2026-12-15, at `f9f5217`. That is branch `018-release-docs-governance` with
  `main` at `0abcc02` merged in, so it includes specs 011–017 and the issue sweep [#677](https://github.com/try-hola/hola/issues/677). No
  release tag exists for this code yet: it is merged to `main`, but untagged and unreleased.
- **Environment:** Linux x86_64 dev container, Bun 1.3.14, **no Docker daemon, no browser, no
  real host**.
- **Result:** every regression test below passed: 0 failures, 0 skips. The three findings
  with no runtime test (F13, F14, F16) are guarded by
  `packages/release/src/__tests__/september-findings.test.ts`, which `bun run test` runs.
- **What this does not show:** any finding's behaviour on a real Docker host, in a real
  browser, or against a real signed registry. Each section's **Real host** line names the run
  that is still needed. None of them has been run for this candidate, so none is recorded
  as passed. Some findings also have **historical** real-host evidence from September 2026,
  taken on builds from before this batch. That evidence is listed in the section, but it
  does not count for this candidate.

| Finding | Hermetic regression (2026-12-15) | Real host |
|---|---|---|
| F01 | pass (17) | NOT RUN (historical gated render, Sept) |
| F02 | pass (41) | NOT RUN |
| F03 | pass (39 server + web) | NOT RUN |
| F04 | pass (28) | NOT RUN (historical VM evidence, Sept) |
| F05 | pass (43 server + web) | NOT RUN |
| F06 | pass (9) | NOT RUN |
| F07 | pass (28) | NOT RUN (historical real Traefik + VM evidence, Sept) |
| F08 | pass (37) | NOT RUN (historical live-daemon evidence, Sept) |
| F09 | pass (68 server, with F10; 28 CLI) | NOT RUN |
| F10 | pass (68, with F09) | NOT RUN |
| F11 | pass (6) | NOT RUN |
| F12 | pass (6 server + web) | NOT RUN |
| F13 | pass (invariant + `web typecheck` exit 0) | NOT RUN (not host-dependent) |
| F14 | pass (invariant) | NOT RUN (not host-dependent) |
| F15 | pass (25) | NOT RUN |
| F16 | pass (invariant + `bun audit`: no vulnerabilities) | NOT RUN (not host-dependent) |

The three web page suites (96 tests in total) were run together:
`packages/web/src/__tests__/pages/DeploymentDetail.test.tsx`,
`packages/web/src/__tests__/pages/Settings.catalogSources.test.tsx` and
`packages/web/src/__tests__/pages/Backups.noMutations.test.tsx`.

To re-run a server row: `bun test <files>` in `packages/server`. To re-run the web or CLI
rows: `bunx vitest run <files>` in `packages/web` or `packages/cli`.

## F01

**App Compose could read the orchestrator's environment, including platform credentials (P1).**
Fixed by [#508](https://github.com/try-hola/hola/issues/508) (`b98e999`). Every app-directed `docker compose` call now gets an explicit
environment allowlist.

- **Tests:** `packages/server/src/__tests__/docker/compose-env.test.ts`,
  `packages/server/src/__tests__/deployments/compose-env-isolation.test.ts`
- **Hermetic:** pass (17).
- **Historical:** in September 2026, a gated real `docker compose config` render ran
  alongside the fix (pre-batch).
- **Real host:** NOT RUN. Needs a real Docker host: install an app whose Compose references a
  platform variable, then confirm the value is absent from `docker inspect` of the app
  container.
- **Residual:** `oras pull` and `tar` still inherit the server environment. Neither feeds
  an app-controlled sink today.

## F02

**Compose policy did not constrain the configuration Docker finally ran (P1).** Fixed by
[#512](https://github.com/try-hola/hola/issues/512) (`20cf425`). The policy now checks the rendered configuration.

- **Tests:** `packages/server/src/__tests__/validation/compose-policy-f02.test.ts`
- **Hermetic:** pass (41).
- **Real host:** NOT RUN. Needs a real Docker host: run `docker compose config` on a
  hostile override and deploy it.
- **Residual:** a `privileged` service is now a declared grant that the operator must consent
  to (spec 012, `docs/OPERATIONS.md` "App network isolation"). It is not refused, and it
  still means host-level access.

## F03

**Read-only dashboard users could retrieve application secrets (P1).** Fixed by [#523](https://github.com/try-hola/hola/issues/523)
(`d06d8a8`).

- **Tests:** `packages/server/src/__tests__/auth/secret-read-authorization.test.ts`,
  `packages/server/src/__tests__/deployments/merge-app-env.test.ts`,
  `packages/web/src/__tests__/pages/DeploymentDetail.test.tsx`
- **Hermetic:** pass (39 server; web suite passed).
- **Real host:** NOT RUN. Needs a real install with a non-admin SSO user, who opens an app's
  configuration in a browser.

## F04

**Cookie-authenticated mutations accepted requests from sibling app origins (P1).** Fixed by
[#526](https://github.com/try-hola/hola/issues/526) (`5a99217`). A mutation carrying the session cookie must come from the dashboard origin.

- **Tests:** `packages/server/src/__tests__/auth/csrf-origin-guard.test.ts`
- **Hermetic:** pass (28).
- **Historical:** on 2026-09-23, on a disposable Proxmox VM (pre-batch builds), the
  sibling-origin mutation was accepted on rc.8 and refused with 403 after the upgrade to
  rc.9. The cross-origin attack itself was not shown in a browser.
- **Real host:** NOT RUN. Needs a real browser: a page on an app subdomain tries a
  cross-origin `POST` using the operator's cookie.
- **Residual:** script that runs on the dashboard origin itself (XSS) defeats any origin check.

## F05

**"Required" bundle signature verification did not verify a signature (P1).** Fixed by [#529](https://github.com/try-hola/hola/issues/529)
(`e8cdb85`). Unsigned and unverifiable bundles now fail under `required`.

- **Tests:** `packages/server/src/__tests__/bundles/signature-verification.test.ts`,
  `packages/server/src/__tests__/bundles/signature-trust-sources.test.ts`,
  `packages/web/src/__tests__/pages/Settings.catalogSources.test.tsx`
- **Hermetic:** pass (43 server; web suite passed).
- **Real host:** NOT RUN. Needs a real signed bundle in a real registry, verified by the
  server. The only proof that "trusted digest verification succeeds" uses a stubbed command
  runner. Catalog signing is tracked in [#527](https://github.com/try-hola/hola/issues/527) (open).

## F06

**The legacy apps-data branch bypassed explicit cross-app data consent (P1).** Fixed by [#533](https://github.com/try-hola/hola/issues/533)
(`d18666c`).

- **Tests:** `packages/server/src/__tests__/deployments/legacy-apps-data-grant.test.ts`
- **Hermetic:** pass (9).
- **Real host:** NOT RUN. Needs a real Docker host that is upgraded from a pre-contract
  install with a legacy grant.
- **Residual:** a migrated install keeps its earlier privilege, which nobody consented to.
  The only ways to remove it are to uninstall the app, or to upgrade it and reinstall.

## F07

**The Traefik administration API and dashboard were exposed without authentication (P2).**
Fixed by [#548](https://github.com/try-hola/hola/issues/548) (`200c0e2`). They now need a credential (`docs/OPERATIONS.md` "The Traefik
dashboard requires a credential").

- **Tests:** `packages/server/src/__tests__/routing/routing-service.test.ts`
- **Hermetic:** pass (28).
- **Historical:** on 2026-09-22, real Traefik v3.5 was used, and on 2026-09-23 a VM upgrade
  rehearsal from rc.8 to rc.9 checked the dashboard: 401 without the credential, 200 with
  it (pre-batch).
- **Real host:** NOT RUN. Needs the real stack: request the Traefik dashboard with and
  without the credential.
- **Residual:** the credential is one shared basic-auth password, rotated by editing `.env`.

## F08

**The Docker log proxy redacted inspect responses but leaked the same fields through
container listing (P2).** Fixed by [#548](https://github.com/try-hola/hola/issues/548) (`200c0e2`).

- **Tests:** `packages/server/src/__tests__/lib/docker-proxy.test.ts`
- **Hermetic:** pass (37).
- **Historical:** on 2026-09-22, the fix was checked against a live Docker daemon (pre-batch).
- **Real host:** NOT RUN. Needs a real Docker host: a log collector, granted access through
  the proxy, lists the containers.
- **Residual:** labels that an app writes itself still pass through to a collector the
  operator consented to.

## F09

**Destructive data operations went ahead without proving that teardown and restore were safe
(P1).** Fixed by [#541](https://github.com/try-hola/hola/issues/541) (`5181947`).

- **Tests:** `packages/server/src/__tests__/deployments/lifecycle-safety.test.ts`,
  `packages/server/src/__tests__/deployments/management.test.ts`,
  `packages/cli/src/__tests__/deployment-actions.test.ts`
- **Hermetic:** pass (68 server, shared with F10; 28 CLI).
- **Real host:** NOT RUN. Needs a real Docker host: roll back with `--restore-data` and
  uninstall, while a container is still holding the volume.
- **Residual:** [#540](https://github.com/try-hola/hola/issues/540) (provider restore wiped its destination first) is closed.

## F10

**Lifecycle jobs for one deployment could run at the same time (P1).** Fixed by [#541](https://github.com/try-hola/hola/issues/541)
(`5181947`). Jobs are now serialized per deployment.

- **Tests:** `packages/server/src/__tests__/deployments/lifecycle-safety.test.ts`,
  `packages/server/src/__tests__/deployments/persistence.test.ts`
- **Hermetic:** pass (68, shared with F09).
- **Real host:** NOT RUN. Needs a real Docker host: send concurrent restart and upgrade
  requests for one deployment.
- **Residual:** [#539](https://github.com/try-hola/hola/issues/539) (the backup-prepare job was not serialized) is closed.

## F11

**Startup recovery marked newly resumed jobs as interrupted (P2).** Fixed by [#544](https://github.com/try-hola/hola/issues/544) (`f2bdb6e`).

- **Tests:** `packages/server/src/__tests__/jobs/startup-recovery.test.ts`
- **Hermetic:** pass (6).
- **Real host:** NOT RUN. Needs a real host: restart the server container while a deploy job
  is running.
- **Residual:** two server instances sharing one database would still interfere with each
  other. Production runs only one.

## F12

**Backup and restore endpoints reported success that never happened (P1).** Fixed by [#504](https://github.com/try-hola/hola/issues/504) and
[#545](https://github.com/try-hola/hola/issues/545) (`e5a64dd`). The fabricated mutations were deleted.

- **Tests:** `packages/server/src/__tests__/system/backup-mutation-routes.test.ts`,
  `packages/web/src/__tests__/pages/Backups.noMutations.test.tsx`
- **Hermetic:** pass (6 server; web suite passed).
- **Real host:** NOT RUN. Needs a real host with a backup provider (Backrest) installed:
  check the Backups page against what the provider really did.

## F13

**The web typecheck command did nothing (P1).** Fixed by [#537](https://github.com/try-hola/hola/issues/537) (`fc6f9ec`). It now checks the
app, node and test TypeScript projects.

- **Tests:** `packages/release/src/__tests__/september-findings.test.ts` (asserts that all
  three projects are named), plus `bun run typecheck` in `packages/web` (exit 0).
- **Hermetic:** pass.
- **Real host:** NOT RUN (not host-dependent).
- **Residual:** [#536](https://github.com/try-hola/hola/issues/536) (open). `skipLibCheck` is still on, and the check still has blind spots.

## F14

**CI left out the CLI test suite (P2).** Verified on 2026-09-22 with [#505](https://github.com/try-hola/hola/issues/505). The root `test`
script runs `test:cli`, and CI runs `bun run test`.

- **Tests:** `packages/release/src/__tests__/september-findings.test.ts`
- **Hermetic:** pass.
- **Real host:** NOT RUN (not host-dependent).
- **Residual:** CLI tests run on Linux only. There is no macOS or other terminal matrix.

## F15

**Snapshot creation could report success without producing an archive (P2).** Fixed by [#550](https://github.com/try-hola/hola/issues/550)
(`d2f76fa`). The archive is now checked after it is written.

- **Tests:** `packages/server/src/__tests__/deployments/snapshot-capture.test.ts`,
  `packages/server/src/__tests__/deployments/snapshot.test.ts`
- **Hermetic:** pass (25).
- **Real host:** NOT RUN. Needs a real Docker host: take a pre-upgrade snapshot of a real
  volume, then restore it.
- **Residual:** [#549](https://github.com/try-hola/hola/issues/549) (open). CI only exercises GNU tar.

## F16

**The lockfile had known dependency advisories that needed triage (P2).** Fixed by [#553](https://github.com/try-hola/hola/issues/553)
(`fc128bd`). CI runs `bun audit` (`.github/workflows/audit.yml`).

- **Tests:** `packages/release/src/__tests__/september-findings.test.ts`. A live `bun audit`
  on 2026-12-15 found no vulnerabilities.
- **Hermetic:** pass.
- **Real host:** NOT RUN (not host-dependent).
- **Residual:** `bun audit` sees npm advisories only. The image scan (`image-scan.yml`) and
  the reduced server image both landed in spec 013, but their issues, [#552](https://github.com/try-hola/hola/issues/552) and [#551](https://github.com/try-hola/hola/issues/551), are
  still open until the owner confirms them.

## Structural follow-ups (not security findings)

[#534](https://github.com/try-hola/hola/issues/534) (two HTTP clients in the web app) and [#535](https://github.com/try-hola/hola/issues/535) (server-side docs tooling in the browser
bundle) are still open. They are maintenance items, not open security findings.
