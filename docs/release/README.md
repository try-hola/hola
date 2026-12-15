# Release readiness

This directory is the launch record: what is true of `main` today (the baseline), what
is still owed and who owns it (the evidence ledger), what the repositories' settings
actually enforce (governance), and whether a candidate build survives real VMs
(qualification). Everything is generated or checked by `packages/release`
(`@hola/release`, private, never published) and `bin/vm-qualify`.

One rule runs through all of it: **unresolved access or verification is a blocker,
never a pass.** A tool that cannot see something says so; nothing here turns "could
not check" into "fine".

All commands run from the repository root with Bun 1.3.14 (`.bun-version`).

## Regenerate the baseline

```bash
bun run --cwd packages/release baseline generate               # writes docs/release/baseline.json + BASELINE.md
bun run --cwd packages/release baseline generate --out /tmp/b  # elsewhere (a directory)
```

The baseline compares the plan-of-record's claims with real git data: the release tags
(`cli-v*`), the shipped feature set per tag, the catalog (read with `git ls-remote`), the
architectures and the dependency audit. It needs **full git history and the `cli-v*`
tags**: it refuses a shallow clone rather than report from partial data
(`git fetch --tags --unshallow origin`). The issue lookups use `gh api`; if any anchor
cannot be read the whole issues section is reported `unverified`, never partially
claimed. Hand-reviewed inputs are
`packages/release/src/baseline/plan-of-record.json` (the claims),
`packages/release/src/baseline/features.ts` (the probe for each feature) and
`docs/release/known-gaps.json` (gaps and the issue tracking each). Commit the
regenerated pair; the diff is the review.

## Update and check the ledger

```bash
bun run --cwd packages/release ledger check    # exit 0 = valid and LEDGER.md is current
bun run --cwd packages/release ledger render   # rewrite docs/release/LEDGER.md
```

`docs/release/ledger.json` is the one source of truth: 45 tasks and 12 gates from the
plan of record, each with an owner, a status, evidence and blockers. `LEDGER.md` is
rendered from it and must never be edited by hand. A task is only `Verified` when it has
passing evidence (an item whose result is `pass`, with a sha or tag of at least seven
characters, a command, an environment and a date) and no open blocker; `fail`, `skip` and
`blocked` evidence never verifies an entry. The release package's tests validate the committed ledger and fail when
`LEDGER.md` is stale, and they run inside `bun run test` (`test:release`), so CI enforces
this on every pull request. The rendered file also carries the prompt matrix: which prompt
owns each task and gate.

When you finish work on a task: add an evidence item, remove only the blockers that
evidence actually resolves, move the status, run `ledger render`, commit both files.

## Run governance

```bash
bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps
bun run --cwd packages/release governance check --repo try-hola/hola --out docs/release/governance.json
```

A read-only measurement (every GitHub call is a GET) of branch protection, required
checks and reviews, force-push protection, secret scanning, push protection, Dependabot
alerts, private vulnerability reporting, and the community files (CODEOWNERS,
SECURITY.md, CONTRIBUTING.md, code of conduct, dependency-update config), plus two
supply-chain controls from spec 013: every workflow action pinned to a commit SHA
(`actions-pinned`) and a read-only default workflow token (`default-token-read-only`). Spec 018
added three more: issue and pull-request templates (`issue-templates`), the organization's
two-factor requirement (`org-2fa`) and a support statement (`support-policy`). Each control
comes back `present`, `absent` or `unverifiable` (for example, a 403 the token cannot
see through). It changes nothing in either repository. It needs `gh` authenticated with
read access to the repository settings; with less, controls come back `unverifiable`,
and each one is a blocker on ledger task 38. The Hangar-side governance run is not
performed by this tool and is recorded as its own blocker.

## Check the public documentation

```bash
bun run --cwd packages/release docs check          # exit 0 = no issues; 1 = issues; 2 = usage
bun run --cwd packages/release docs check --json
```

This checks the public documents listed in `packages/release/src/docs/check.ts`. It looks
at four things:

- **Links and anchors:** every relative link and `#anchor` must resolve, using GitHub's
  heading-slug rules.
- **Commands:** every `hola <command>` in inline code or a shell block must be a command
  registered in `packages/cli/src/index.ts`.
- **Tailscale:** every mention of Tailscale must say "experimental" in the same paragraph,
  list item or table row.
- **MCP:** no sentence may claim platform MCP aggregation is shipped unless it also says it
  is not.

Historical documents (`docs/ARCHITECTURE.md`, `docs/OPERATIONS.md`, the PRD, the ADRs) and
`docs/GETTING_STARTED.md` are checked for links only. External `https://` links are listed but never fetched, so the
check stays hermetic. `packages/release/src/__tests__/docs-check.test.ts` runs the check over
the committed documents, so it runs in `bun run test`. The governance results and the owner
checklist are in [GOVERNANCE.md](GOVERNANCE.md), and the September findings record is in
[`docs/security/september-findings.md`](../security/september-findings.md).

## Launch assets

```bash
bun run --cwd packages/release launch claims check       # the claims registry and its rendered view
bun run --cwd packages/release launch claims render      # rewrites docs/launch/CLAIMS.md
bun run --cwd packages/release launch sanitize <paths>   # personal data, hostnames, keys, tokens
bun run --cwd packages/release launch drafts <dir>       # private drafts, outside the repository
```

Every factual statement in the announcement, the articles and the media is a claim in
`docs/launch/claims.json`, with a source and the ledger row behind it. Drafts and media
are never committed. Captures run only on a `QUALIFIED` release pinned by its exact tag
(`bin/vm-capture`), and nothing leaves the capture directory until the sanitization check
passes. How it all fits together, and what the owner still has to do, is in
[`docs/launch/README.md`](../launch/README.md); the community entry point is
[`docs/community/discussions.md`](../community/discussions.md).

## Artifact trust (signing, verification, GHCR)

[`ARTIFACT_TRUST.md`](ARTIFACT_TRUST.md) is the reference for what each release and catalog
artifact is signed with, by which identity, how the CLI, the installer and the server
check it, and the maintainer settings it depends on. Two read-only checks back it:

```bash
bun run --cwd packages/release artifacts check --catalog /path/to/apps/catalog.json   # writes docs/release/artifact-trust.json
bun run --cwd packages/release workflows .github/workflows --id-token cli-release.yml
```

`artifacts check` asks GHCR, anonymously, whether every catalog bundle and the
server/web `:latest` images can be pulled without credentials and whether each digest
carries a cosign signature (the `.sig` tag, the referrers API or the referrers fallback
tag). `workflows` lints a workflow directory for unpinned actions, a missing or writable
default token, `id-token: write` outside the signing workflow, and untrusted input
interpolated into a shell step; the same rules run on every pull request
(`packages/release/src/__tests__/workflow-hardening.test.ts`).

## Run qualification locally and in CI

CI stages and what each one reports:

| Workflow | Runs | Required? | Reports |
|---|---|---|---|
| `ci-bun.yml` (`build`) | lint, typecheck, `bun run test` (server, web, cli and the release package), build | yes | the merge gate |
| `harness-selftest.yml` | every `bin/**/*.selftest.sh` (offline, seconds), on PRs touching `bin/` | no | harness regressions |
| `audit.yml` | `bun audit`, on PRs touching the lockfile | no | dependency advisories |
| `manifest-agreement.yml` | weekly + PRs touching the server's manifest coercers: the fields the server reads against try-hola/apps' `schemas/manifest.schema.json` at `main` ([`docs/MANIFEST_AGREEMENT.md`](../MANIFEST_AGREEMENT.md)) | no | fails on a mismatch; the hermetic copy runs in `bun run test` |
| `sigstore-trusted-root.yml` | weekly: the CLI's embedded Sigstore trusted root against `sigstore/root-signing` (`bun run --cwd packages/release trusted-root`) | no | report-only: opens or updates one tracking issue on drift, never commits |
| `integration.yml` | `bun run test:integration` (Docker-gated `*.it.ts`) | **no** | fails if there is no Docker daemon; never reports a skip as a pass. Make it required after 10 consecutive green runs on `main` (try-hola/hola#635) |
| `qualify.yml` | `bin/vm-qualify` on a self-hosted runner, manual dispatch only | no | the qualification report as an artifact; its `preflight` job fails with `blocked: missing <names>` when the infrastructure below is absent |

Locally:

```bash
bin/vm-qualify --candidate cli-v0.11.0-rc.18 --dry-run    # no VM: harness check, full case catalogue
bin/vm-qualify --candidate cli-v0.11.0-rc.18              # fresh + update phases on real VMs
bin/vm-qualify --candidate cli-v0.11.0-rc.18 --phase update --also-from-prerelease
for t in $(find bin -name '*.selftest.sh'); do bash "$t" || echo "FAIL $t"; done
```

`--dry-run` proves the harness, not the candidate: its report says `host.templateId`
`dry-run` and must never be cited as qualification evidence. A real run exits 0
(`QUALIFIED`), 1 (`NOT QUALIFIED`) or 3 (blocked: a Proxmox variable is missing, and
`blockedReason` in the report says which). `QUALIFIED` requires at least one critical case
and every critical case `PASS`; a skipped critical case, including `trusted-tls` when no
test CA exists, is `NOT QUALIFIED`. Details: `docs/MCP_VM_TESTING.md`, "Release
qualification".

**Committed reports.** Only sanitized reports that the ledger cites are committed, as
`docs/release/qualification/<YYYY-MM-DD>-<candidate>-<VERDICT>.json` (for example
`2026-12-20-cli-v0.11.0-rc.19-QUALIFIED.json`, or `…-NOT-QUALIFIED.json`). `vm-qualify`
has already scrubbed known secret values from the report; read it before you commit it.
**Logs are never committed** (`logs/` is ignored).

## Owner-provided infrastructure

None of this exists in the authoring environment; each missing item is a blocker on the
ledger, and the cost of its absence is stated so the choice is informed.

| Needed | What | If absent |
|---|---|---|
| Proxmox endpoint + token | `PROXMOX_API_URL`, `PROXMOX_NODE`, `PROXMOX_TOKEN_ID`, `PROXMOX_TOKEN_SECRET`: a token limited to creating, starting, snapshotting and destroying VMs in one pool (least privilege, no datacenter-wide role). Locally these go in `.devcontainer/mcp.env`; in CI they are repository secrets | `bin/vm-qualify` exits 3 (`blocked`); no candidate can be qualified |
| Template VM | `VM_TEMPLATE_ID` (a repository variable in CI): the cloud-init template `bin/vm-create` clones, with SSH, Docker prerequisites and a guest agent | same: exit 3 |
| Self-hosted runner | a runner labelled `hola-qualify` that can reach the Proxmox host and the VMs' network | `qualify.yml` cannot run in CI; qualification stays a manual local run |
| Test CA (needed to qualify) | `bin/vm-test-ca init`, plus `VM_TEST_CA_DIR` on the runner | `trusted-tls` is a critical `SKIP` in both phases, so the verdict can never be `QUALIFIED` |
| `integration` required check | a repository setting, changed by the owner after 10 green runs (try-hola/hola#635) | Docker-gated tests stay advisory; the pre-tag manual gate in `CONTRIBUTING.md` still applies |

The first real run on this infrastructure is also the first time the update phase's
assumptions meet a live host (the `acme.json` path, the `HOLA_APPS_BIND_ROOT` default,
vaultwarden's registration endpoint). Treat a surprise there as a harness finding to fix,
not as a product verdict.
