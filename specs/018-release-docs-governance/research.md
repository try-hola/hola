# Research: 018 release documentation, governance and security regression

All anchors below were verified by reading the files at `integration/specs-012-015` @12ff052
(branch `018-release-docs-governance`), on 2026-12-15. No subagent was available in this run,
so the anchor check was done in-session rather than by a separate Explore agent.

> **Update 2026-12-15:** #678 (`2ecb3d8`) and #677 (`0abcc02`) merged into `main`, and this
> branch merged them. The "Pending on …" rows below are now on `main`: merged, but untagged
> and unreleased. Found during T031: no published release (`cli-v0.10.0`,
> `cli-v0.11.0-rc.18`) carries `SHA256SUMS`, so `main`'s `cli-install.sh` refuses all of them
> without `HOLA_ALLOW_UNSIGNED=1` (#695).

## R1 — What is true at this base (the capability inventory)

| Capability | Status at base | Evidence |
|---|---|---|
| Catalog → draft → validate → finalize → deploy → manage, Traefik routing, no host ports | Implemented | `CLAUDE.md` "Traefik is the default ingress"; `packages/shared` compose validator; `docs/ARCHITECTURE.md` |
| SSO via Authentik (default), modes `native-oidc`, `forward-auth`, `native-ldap` | Implemented (default-on) | `packages/server/src/services/core/provisioner.ts`; constitution VI; `hola init` sets `HOLA_AUTH_MODE=authentik` |
| Capability contracts `auth@1`, `backup@1`, `push@1`, `container-logs@1`, `restore@1` | Implemented | `docs/adr/0004-capability-contracts.md`, `docs/adr/0006-restore-staging-grant.md`, `packages/server/src/services/core/contracts.ts` |
| Release channels (stable/prerelease per app), `hola channel`, `hola settings prerelease` | Implemented | `docs/adr/0005-release-channels.md` (Status: Proposed), `packages/cli/src/index.ts` `channel`, `settings prerelease` |
| Provider-backed app backup (Backrest), Backups coverage page | Implemented | `docs/OPERATIONS.md` "App backups and coverage" |
| Restore-on-install from a live sibling (spec 007) and from a restore provider (spec 008) | Implemented; provider half depends on the catalog bundle | `docs/OPERATIONS.md` "Restore-on-install", "Restoring onto a fresh host" |
| Full-platform backup | Manual procedure (`tar` of `hola-data`, `.env`, `acme.json`) | `docs/OPERATIONS.md` "Backup & restore"; `docs/DISASTER_RECOVERY.md` |
| Pre-upgrade snapshots, data-aware rollback | Implemented | `docs/OPERATIONS.md` "Pre-upgrade snapshots and data-aware rollback"; `hola rollback --restore-data` |
| Scheduled backups / UI-driven platform restore / notifications | Not shipped | `docs/OPERATIONS.md` line "Scheduled/automatic backups … are roadmap"; no code |
| App network isolation (`enforce` default, `legacy` rollback) | Implemented; ADR 0008 Proposed | `docs/adr/0008-app-network-isolation.md`; `platform-attachments.ts` |
| Declared, consented elevated grants (privileged) | Implemented | `elevated-grants.ts`, `grant-lifecycle.ts`; `CLAUDE.md` "Elevated permissions are declared, consented grants" |
| Opaque revocable browser sessions, admin-key login throttle | Implemented | `packages/server/src/services/auth/session-store.ts`; `CLAUDE.md` "Browser sessions are opaque" |
| Signed releases, verified `hola bootstrap`, bundle signature verdicts | Implemented; settings-level items open | `docs/release/ARTIFACT_TRUST.md`; `packages/cli/src/lib/release-verify.ts` |
| `minHolaVersion` platform floors | Implemented | `docs/ARCHITECTURE.md` "Platform compatibility" |
| Scoped large-upload lane | Implemented, opt-in | `docs/ARCHITECTURE.md` "Large uploads" |
| Tailscale private ingress (`hola tailscale …`) | Implemented, **experimental** (no real-tailnet evidence) | `docs/TAILSCALE_INGRESS.md`; `docs/adr/0007-private-tailscale-ingress.md`; ledger task 14 |
| MCP | Only per-app: catalog apps (Hindsight, Omnigraph) expose their own MCP endpoints through normal ingress. Platform MCP aggregation (spec 002) is a **draft spec with no implementation**; "MCP" in `docs/MCP_VM_TESTING.md` is maintainer test tooling (a Proxmox MCP server) | `specs/002-mcp-aggregation/spec.md` "Status: Draft"; `grep -ri mcp packages/server` → none; apps `src/hindsight/src/manifest.json`, `src/omnigraph/src/manifest.json` |
| Pending on #677 (not in base) | dashboard signature summary, Permissions tab, Sessions page, login throttle on TCP peer, contracts gateway, upload-lane timeout, CLI host preview + wizard preflight, manifest agreement | `git diff integration/specs-012-015..origin/issue-sweep/specs-012-015 --stat` |
| Pending on spec 016 (not in base) | `docs/GETTING_STARTED.md` (requirements incl. RAM 3/6 GiB with SSO, disk 10/20 GiB), `hola doctor`, `hola refresh`, SSO-mode docs | `origin/016-onboarding-ops-polish` |
| Pending on spec 017 (not in base) | qualification levels, `docs/contributing/*` in apps | `origin/017-catalog-qualification` |

**Stale public claims found** (each becomes a localized edit):

- `README.md` "Roadmap (not yet implemented)" lists "Application SSO via an external identity provider (Traefik forward-auth)" — implemented; "Scheduled backups and UI-driven restores" — still unshipped but must be distinguished from provider backup / restore-on-install which ship.
- `README.md` "Install (production, single host)" presents the from-source `install.sh` as the path; `install.sh` itself says the verified, version-pinned path is `hola bootstrap` (`install.sh` header, spec 013).
- `docs/ARCHITECTURE.md` "Authentication": "Application SSO via an external IdP + Traefik forward-auth is **roadmap**" — wrong; and "the dashboard's admin-key login instead holds the key in a `__Host-` cookie" — stale since spec 012 (the cookie holds an opaque session token, `session-store.ts`).
- `docs/OPERATIONS.md` "Backup & restore": "today backup/restore is the manual volume snapshot above" — wrong for apps (provider backup and restore-on-install exist further down the same section).
- `SECURITY.md` and `.github/ISSUE_TEMPLATE/config.yml` direct reporters to GitHub private vulnerability reporting, which governance reads as **disabled** on try-hola/hola. The promise is unsupported until the owner enables it → blocker on task 38/G12, and SECURITY.md gains a note naming the fallback (a public issue asking for a private contact, with no details).
- `docs/HOLA_PRD.md` status header is June 2026 ("~40% functional", "stubbed" deploys) — historical; needs a dated status note on top.

**Decision**: correct only these, in place, with localized edits; everything else in those files is left to its owners (016 edits OPERATIONS Logs/Troubleshooting/SSO sections and adds GETTING_STARTED).

## R2 — Host support facts

- CLI binaries: `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64` (`.github/workflows/cli-release.yml` "Compile binaries (cross-target)").
- Platform images: `linux/amd64,linux/arm64` (`cli-release.yml` `platforms:`).
- Compose v2 plugin required (`packages/compose/scripts/install.sh` refuses without `docker compose`). No minimum Docker Engine version is enforced in code; spec 016 adds a preflight. → theoretical.
- TLS: Let's Encrypt HTTP-01 (default; port 80 reachable) or DNS-01 with `ACME_DNS_PROVIDER=route53|cloudflare` (`packages/compose/docker-compose.dns01.yml`, `packages/cli/src/install/schema.ts`). Trusted test CA only for qualification (`bin/vm-test-ca`, spec 009).
- The only host shape ever exercised end-to-end is the disposable Proxmox VM from `bin/proxmox-build-template` (default image Ubuntu 24.04 `noble` amd64). Past VM e2e runs predate this batch; **no run against this batch's candidate** exists (ledger G02, task 15). → "tested (historically, pre-batch)" for Ubuntu 24.04 amd64; everything else theoretical; arm64 hosts theoretical (images are built multi-arch but never run on an arm64 host in evidence).
- RAM/disk: **owned by spec 016** (`docs/GETTING_STARTED.md` §1). Decision: the matrix states the class ("see the requirements page") and does not restate numbers; until 016 merges it names the pending page in plain text (not a link, so the link check does not fail at this base) and a follow-up re-points it.

## R3 — Governance: reuse spec 011's checker

- Checker: `packages/release/src/governance/controls.ts` (`ghGet` always `-X GET`), CLI `governance/cli.ts`, results `docs/release/governance.json`, tests `packages/release/src/__tests__/governance.test.ts`.
- Present controls: branch-protection, required-checks, required-reviews, force-push-blocked, secret-scanning, push-protection, dependabot-alerts, private-vuln-reporting, codeowners, security-policy, contributing, code-of-conduct, dependency-updates, actions-pinned, default-token-read-only, hangar-run.
- Missing vs the prompt: **issue templates**, **organization 2FA**, **support statement**. Decision: add three controls (`issue-templates`, `org-2fa`, `support-policy`) with the existing outcome semantics. `org-2fa` reads `orgs/{owner}` `.two_factor_requirement_enabled`; the field is returned only to organization owners, so absence of the field → unverifiable. In this environment the proxy refuses org endpoints (HTTP 403 "sessions are bound to their configured repositories") → unverifiable, which is correct.
- Hangar (get2knowio/hangar @5ebdb64, `backend/src/hangar/domain/checks/*.py`): 32 checks in 5 groups. Decision: a mapping table in a new `docs/release/GOVERNANCE.md` from each Hangar check id to a governance control or "not measured by this tool"; the Hangar run remains a blocker (`hangar-run` control).
- Current readings (2026-12-15, `gh` token reports `permissions.admin: true` but admin-only endpoints return 403 through the session proxy): hola — protection/checks/force-push/secret-scanning/push-protection/codeowners/security-policy/contributing/dependency-updates/actions-pinned present; required-reviews absent (0); private-vuln-reporting absent; code-of-conduct absent; dependabot-alerts and default-token unverifiable. apps — everything absent except dependency-updates (renovate.json); actions-pinned absent; two unverifiable.
- **Caveat**: `missing()` treats a 404 with `admin: true` as absent. The proxy answers some admin endpoints 403, so a 404 is a real "not configured" signal, but the `admin` flag is the repository permission, not proof the session can read admin endpoints. Recorded in GOVERNANCE.md so the owner re-runs with an unproxied admin token before relying on any absent.

## R4 — Documentation check: extend packages/release

- No link checker exists in the repo (searched `*.ts`, `*.yml`, `*.json`, `*.sh` for link-check tooling).
- Decision: `packages/release/src/docs/check.ts` + `docs` CLI subcommand + a test in `packages/release/src/__tests__/docs-check.test.ts` that runs the check over the committed owned-document list, so it runs in `bun run test` (`test:release`) on every PR — the same pattern as the ledger staleness test.
- Rules: (1) relative links and `#anchors` resolve (GitHub slug rules); (2) every `hola <word>` in inline code or fenced blocks names a command registered in `packages/cli/src/index.ts` (`.command('…')` first word); (3) any line mentioning Tailscale in an owned doc has "experimental" within the same paragraph; (4) no sentence matches an "MCP aggregation … shipped/available/supported" pattern unless it also says not shipped/draft/not implemented. External `https://` links are not fetched (hermetic); they are listed for a manual check.
- The owned-document list is data in the check module, so adding a doc is a one-line change.

## R5 — September findings (F01–F16)

Source: Notion "Security & Code Quality Review — Remediation Tracker (2026-09-21)", fetched 2026-12-12 (stored privately in the session scratchpad, not committed). All 16 are marked Verified on hermetic evidence; fixing PRs: F01 #508, F02 #512, F03 #523, F04 #526, F05 #529, F06 #533, F07+F08 #548, F09+F10 #541, F11 #544, F12 #504/#545, F13 #537, F14 #505, F15 #550, F16 #553.

Regression tests at this base (found by `grep -rlw F0n packages bin`):

| F | Tests |
|---|---|
| F01 | `server/__tests__/docker/compose-env.test.ts`, `deployments/compose-env-isolation.test.ts` |
| F02 | `server/__tests__/validation/compose-policy-f02.test.ts` |
| F03 | `server/__tests__/auth/secret-read-authorization.test.ts`, `deployments/merge-app-env.test.ts`, web `pages/DeploymentDetail.test.tsx` |
| F04 | `server/__tests__/auth/csrf-origin-guard.test.ts` |
| F05 | `server/__tests__/bundles/signature-verification.test.ts`, `bundles/signature-trust-sources.test.ts`, web `pages/Settings.catalogSources.test.tsx` |
| F06 | `server/__tests__/deployments/legacy-apps-data-grant.test.ts` |
| F07 | `server/__tests__/routing/routing-service.test.ts` |
| F08 | `server/__tests__/lib/docker-proxy.test.ts` |
| F09 | `server/__tests__/deployments/lifecycle-safety.test.ts`, `deployments/management.test.ts`, cli `deployment-actions.test.ts` |
| F10 | `server/__tests__/deployments/lifecycle-safety.test.ts`, `deployments/persistence.test.ts` |
| F11 | `server/__tests__/jobs/startup-recovery.test.ts` |
| F12 | `server/__tests__/system/backup-mutation-routes.test.ts`, web `pages/Backups.noMutations.test.tsx` |
| F13 | none by name → **add** a hermetic invariant test: web `typecheck` script names all three tsconfig projects |
| F14 | none by name → **add**: root `test` script runs `test:cli`, and `ci-bun.yml` runs `bun run test` |
| F15 | `server/__tests__/deployments/snapshot-capture.test.ts`, `deployments/snapshot.test.ts` |
| F16 | none by name → **add**: `audit.yml` runs `bun audit`; and record a live `bun audit` result |

Decision: the three invariant tests live in `packages/release/src/__tests__/september-findings.test.ts` (the release package already asserts repository invariants), plus a check that every test path cited in `docs/security/september-findings.md` exists. Real-host negative tests are blockers per finding (F01/F02/F06/F07/F08/F09/F10/F15 need real Docker; F04 needs a real browser; F05 needs a real signed registry; F11/F12 need a real host restart / backup provider).

Residual issues: #536 (F13 residue), #549 (F15 bsdtar), #551 (server image toolchain — check whether spec 013's "reduced scanned server image" closed it), #552 (image scanning — `image-scan.yml` exists since spec 013), #534/#535 (structural). The record cites their current state from GitHub.

## R6 — Public-content audit method

- Tracked source: `gitleaks`-style regex scan is not installed; use a scripted regex set (AWS keys, GitHub tokens, private keys, JWTs, generic `password=`/`token=` assignments, Slack/Stripe/Google keys, bearer strings, URLs with credentials) plus private-address patterns (RFC1918, Tailscale `100.64/10`, `*.ts.net`, `.local`/`.lan`/`.home.arpa`/`.internal` hostnames, e-mail addresses, Proxmox node names).
- History: `git log -p --all` of both repositories (full clone fetched into the scratchpad; the worktrees may be shallow) through the same patterns, de-duplicated against HEAD.
- Images/screenshots: list every image; read EXIF/PNG text chunks; visually inspect the few documentation screenshots.
- Examples and logs: `examples/`, `logs/` (ignored), committed qualification/evidence JSON, `docs/release/*.json`.
- Output: `/tmp/claude-0/s/319889414945/scratchpad/018-private-audit.md` only; values redacted (first 4 chars + length).

## R7 — Policies

- Existing: `SECURITY.md` (5 business days acknowledgement; "fixes on the latest release and main"); `docs/DEPENDENCY_AUDIT.md`; `docs/adr/0005` channels; release workflow on `cli-v*` tags; prerelease tags `-rc.N`.
- Decision: `docs/release/POLICY.md` (release cadence and tags, prerelease meaning, support window, security maintenance, breaking-change policy, deprecation) with proposed defaults from the spec clarification, each "proposed — awaiting owner approval"; `CHANGELOG.md` at the repo root (Keep a Changelog), entries for `cli-v0.10.0` (from its release notes) and an "Unreleased (0.11.0 candidate)" section built from specs 011–015 and labelled pending #677/#678/016/017.

## R8 — Notion

Only this prompt's queue row is edited (Status → Submitted, Spec → tree URL; done 2026-12-15). All other proposed Notion edits go to `specs/018-release-docs-governance/notion-updates.md`.
