# Repository governance: what is configured, and what the owner must check

This page records the governance state of the two public repositories, `try-hola/hola` and
`try-hola/apps`. It covers what this project's own checker read, what it could not read, and
the settings that only the owner can verify or change. The checker is **read-only**: it
never changes a setting, and neither did spec 018.

- **Checker:** `bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps`
  (`packages/release/src/governance/controls.ts`). Every call is a `GET`.
- **Results file:** [governance.json](governance.json), last run at 2026-12-24T15:26:28Z.
- **Hangar:** the policy checks from `get2knowio/hangar` (at `5ebdb64`) are mapped below. No
  Hangar run has been made against these repositories (`hangar-run` is UNKNOWN), and that
  is a blocker on ledger task 38.

## Read this before you rely on an "absent"

The token used for this run reports `permissions.admin: true` on both repositories. Even so,
the session proxy refused several admin-only endpoints with HTTP 403. Those rows are
recorded as **UNKNOWN**, never as present or absent. A 404 from a branch-protection endpoint
was recorded as **absent**: with admin permission, a 404 means "not configured". **The
owner should re-run the checker with an unproxied admin token** before acting on any absent
setting.

## Results (2026-12-24)

| Control | What | try-hola/hola | try-hola/apps |
|---|---|---|---|
| `branch-protection` | Branch protection on main | present (protected: main) | **absent** (HTTP 404 (not configured)) |
| `required-checks` | Required status checks | present (build) | **absent** (HTTP 404 (not configured)) |
| `required-reviews` | Required approving reviews | **absent** (required_approving_review_count: 0) | **absent** (HTTP 404 (not configured)) |
| `force-push-blocked` | Force-push and deletion blocked | present (allow_force_pushes: false, allow_deletions: false) | **absent** (HTTP 404 (not configured)) |
| `secret-scanning` | Secret scanning | present (enabled) | present (enabled) |
| `push-protection` | Push protection | present (enabled) | present (enabled) |
| `dependabot-alerts` | Dependabot alerts | UNKNOWN (HTTP 403 (needs admin access)) | UNKNOWN (HTTP 403 (needs admin access)) |
| `private-vuln-reporting` | Private vulnerability reporting | present (enabled: true) | present (enabled: true) |
| `codeowners` | CODEOWNERS | present (.github/CODEOWNERS) | present (.github/CODEOWNERS) |
| `security-policy` | Security policy | present (SECURITY.md) | present (SECURITY.md) |
| `contributing` | CONTRIBUTING | present (present in community profile) | present (present in community profile) |
| `code-of-conduct` | Code of conduct | present (present in community profile) | present (present in community profile) |
| `dependency-updates` | Dependency update automation | present (.github/dependabot.yml) | present (renovate.json) |
| `actions-pinned` | Third-party actions pinned to commit SHAs | present (12 workflow(s), every uses: pinned) | present (4 workflow(s), every uses: pinned) |
| `default-token-read-only` | Default workflow token is read-only | UNKNOWN (HTTP 403 (needs admin access)) | UNKNOWN (HTTP 403 (needs admin access)) |
| `issue-templates` | Issue and pull-request templates | present (bug_report.yml, feature_request.yml; pull-request template: .github/PULL_REQUEST_TEMPLATE.md) | present (app_request.yml, bug_report.yml; pull-request template: .github/PULL_REQUEST_TEMPLATE.md) |
| `org-2fa` | Organization requires two-factor authentication | UNKNOWN (HTTP 403 (needs organization owner access)) | UNKNOWN (HTTP 403 (needs organization owner access)) |
| `support-policy` | Support statement | present (SUPPORT.md) | present (SUPPORT.md) |
| `hangar-run` | Hangar governance run | UNKNOWN (not performed by this check) | UNKNOWN (not performed by this check) |

### Files added by spec 018

The checker reads each repository's default branch. These files showed as absent in the
2026-12-15 run because their pull requests had not merged; the 2026-12-24 run reads them as
present:

- **hola:** `CODE_OF_CONDUCT.md`, `SUPPORT.md`, `CHANGELOG.md`. `SECURITY.md` and
  `.github/ISSUE_TEMPLATE/config.yml` were also corrected, because both pointed at a private
  reporting form that was disabled at the time.
- **apps:** `SECURITY.md`, `CODE_OF_CONDUCT.md`, `SUPPORT.md`, a `CONTRIBUTING.md` pointer,
  `.github/CODEOWNERS`, issue templates, `.github/ISSUE_TEMPLATE/config.yml` and
  `.github/PULL_REQUEST_TEMPLATE.md`.

## Owner checklist: settings only the owner can verify or change

The same list is posted on [#375](https://github.com/try-hola/hola/issues/375), where the owner tracks settings work.

Each one names the exact setting. Rows 1 and 4 read **present** in the 2026-12-24 run; the
others are unchanged.

| # | Repo | Setting (GitHub UI path) | Current reading | Why it matters |
|---|---|---|---|---|
| 1 | hola, apps | Settings → Code security → **Private vulnerability reporting** → Enable | **done**: present on both (2026-12-24) | SECURITY.md's reporting channel does not work without it |
| 2 | apps | Settings → Branches → add a rule for `main`: require a pull request, require status checks, block force pushes and deletions | absent (404) | Nothing stops a direct push to the catalog that every install trusts |
| 3 | hola, apps | Branch rule for `main` → **Require approvals** (at least 1) | 0 on hola; no rule on apps | With one maintainer this needs a decision: a second reviewer, or recording why not |
| 4 | apps | Settings → Code security → **Secret scanning** and **Push protection** → Enable | **done**: present on apps (2026-12-24) | Catalog bundles carry configuration and credentials templates |
| 5 | hola, apps | Settings → Code security → **Dependabot alerts** | UNKNOWN (403) | Verify on |
| 6 | hola, apps | Settings → Actions → General → **Workflow permissions** = "Read repository contents" | UNKNOWN (403) | Least-privilege `GITHUB_TOKEN` |
| 7 | org `try-hola` | Organization settings → Authentication security → **Require two-factor authentication** | UNKNOWN (403, needs organization owner). The [#375](https://github.com/try-hola/hola/issues/375) checklist marks it done; that is the owner's own record, and the checker has not confirmed it. | Hangar `two_fa` |
| 8 | hola, apps | Settings → Code security → **Code scanning** (CodeQL default setup) | not measured | Hangar `code_scanning` |
| 9 | hola, apps | Run Hangar against both repositories and attach the report to ledger task 38 | not run | Hangar `hangar-run` |
| 10 | hola, apps | Settings → Code security → **Dependabot security updates** | not measured by the checker; `security_and_analysis` read by hand reports `disabled` on both | Hangar `dependabot_security_updates` |

## Hangar check mapping

Hangar's 32 checks, mapped to this project's controls. "Not measured" means the checker does
not probe it. Where a reading is given anyway, it was read by hand on 2026-12-15.

| Hangar group | Hangar check | This project's control, or a manual reading |
|---|---|---|
| governance | `branch_protection` | `branch-protection`, `required-checks`, `required-reviews`, `force-push-blocked` |
| governance | `codeowners` | `codeowners` |
| governance | `default_branch` | Not measured. Both repositories use `main`. |
| governance | `signed_commits` | Not measured |
| project_meta | `license` | Not measured. hola is AGPL-3.0; apps is MIT. |
| project_meta | `readme` | Not measured. Both have a README. |
| project_meta | `description` | Not measured. Both have a description. |
| project_meta | `templates` | `issue-templates` |
| project_meta | `contributing` | `contributing` |
| release | `release_please` | Not measured. Not used: releases are cut by hand from tags. |
| release | `conventional` | Not measured. hola checks pull request titles (`.github/workflows/pr-title.yml`). |
| release | `changelog` | Not measured. `CHANGELOG.md` is added to hola by spec 018. |
| release | `release_health` | Not measured |
| release | `ci_workflow_green` | Not measured |
| release | `ci_tests_on_pr` | Partly: `required-checks` |
| release | `signed_releases` | Not measured. The release workflow signs `SHA256SUMS` ([ARTIFACT_TRUST.md](ARTIFACT_TRUST.md)), but no published release has been built with it: none carries `SHA256SUMS` ([#652](https://github.com/try-hola/hola/issues/652)). |
| security | `security_md` | `security-policy` |
| security | `secret_scanning` | `secret-scanning`, `push-protection` |
| security | `code_scanning` | Not measured (owner checklist #8) |
| security | `two_fa` | `org-2fa` |
| security | `workflow_permissions` | `default-token-read-only` |
| security | `dangerous_workflow` | Not measured |
| supply_chain | `dependabot_alerts` | `dependabot-alerts` |
| supply_chain | `dependabot_security_updates` | Not measured (owner checklist #10). Read by hand: disabled on both. |
| supply_chain | `dependabot_updates` | `dependency-updates` |
| supply_chain | `cooldown` | Not measured |
| supply_chain | `lockfile` | Not measured. hola commits `bun.lock`. |
| supply_chain | `dep_review` | Not measured |
| supply_chain | `actions_pinned_sha` | `actions-pinned` |
| supply_chain | `sbom` | Not measured. The release workflow builds SBOMs ([ARTIFACT_TRUST.md](ARTIFACT_TRUST.md)), but no published release carries one yet. |
| supply_chain | `binary_artifacts` | Not measured |
| supply_chain | `pinned_deps` | Not measured |
