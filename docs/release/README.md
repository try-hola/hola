# Release readiness

This directory is the launch record: what is true of `main` today (the baseline), what
is still owed and who owns it (the evidence ledger), what the repositories' settings
actually enforce (governance), and whether a candidate build survives real VMs
(qualification). Everything is generated or checked by `packages/release`
(`@hola/release`, private, never published) and `bin/vm-qualify`.

One rule runs through all of it: **unresolved access or verification is a blocker,
never a pass.** A tool that cannot see something says so; nothing here turns "could
not check" into "fine".

All commands run from the repository root with Bun 1.4.5 (`.bun-version`).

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
bin/vm-qualify --candidate cli-v0.11.0-rc.18 --phase recovery   # opt-in replacement-host recovery
bin/vm-qualify --candidate cli-v0.11.0-rc.18 --phase catalog --bundles vaultwarden,uptime-kuma
bin/vm-qualify --candidate <frozen tag> --phase mcp   # MCP (experimental); not release evidence, see docs/MCP_VM_TESTING.md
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
| Replacement-host recovery (opt-in) | the same address for the replacement VM (a DHCP reservation for the template MAC, or a static range), and an off-host restic repository reachable from both VMs | the `recovery` phase records a critical `skip` (address) and `backup-provider-restore` is always a critical `skip`; G06 stays blocked |
| Probe image on the VM | `--probe-image` (default `alpine:3.20`) pullable from the VM, e.g. via a mirror when Docker Hub rate-limits | `isolation-*` and `provider-gateway-scope` fail |
| `integration` required check | a repository setting, changed by the owner after 10 green runs (try-hola/hola#635) | Docker-gated tests stay advisory; the pre-tag manual gate in `CONTRIBUTING.md` still applies |

The first real run on this infrastructure is also the first time the update phase's
assumptions meet a live host (the `acme.json` path, the `HOLA_APPS_BIND_ROOT` default,
vaultwarden's registration endpoint). Treat a surprise there as a harness finding to fix,
not as a product verdict.

## Candidate, preview and go/no-go

Spec 022, split in two by the owner on 2026-12-30. There are two computed answers, and nothing
in this section tags, pushes, publishes, promotes, announces or changes a setting:

- **The release decision** (`GO_NO_GO.md`, `go-no-go.json`): can the frozen candidate be tagged
  and published as a stable release? MCP stays experimental and off by default in it.
- **The announcement decision** (`ANNOUNCE_GO_NO_GO.md`, `announce-go-no-go.json`): can the
  public announcement go out? It needs everything the release decision needs, plus its own gates
  and MCP as a supported feature (requirement R01).

Both committed answers are **NO-GO**; only the owner can change what the evidence says, and only
the owner approves.

```bash
bun run --cwd packages/release candidate check     # validate docs/release/candidate.json; prints why it is not frozen
bun run --cwd packages/release candidate freeze --version none   # rewrite the draft record (--version x.y.z once chosen)
bun run --cwd packages/release candidate freeze --version x.y.z --build-tag cli-vx.y.z-rc.N   # freeze on a published pre-release
bun run --cwd packages/release candidate verify    # maintainer only, read-only: record which refs exist
bun run --cwd packages/release preview check       # validate docs/release/preview/outcomes.json
bun run --cwd packages/release decision render     # regenerate both reports and the candidate blocks
bun run --cwd packages/release decision check      # fail when any generated output is stale
```

- **The split** (`decisions.json`) lists the gates and requirements each decision needs; the
  announcement includes the release. Moving a gate is a one-line edit there, followed by
  `decision render`. Today the release needs G02 to G09 and G12, and the announcement adds G01,
  G10, G11 and R01. G02 to G06, G08, G10 and G11 are where the owner put them; G01, G07, G09 and
  G12 are proposals, and the file gives the reason for each. A gate that carries, or links a task
  that carries, a critical or high security or data-loss risk cannot leave the release decision:
  `decision check` refuses the split. An invalid split fails closed: every gate and requirement
  applies to both decisions.
- **Requirements** (ledger `requirements`, ids `R01`...) are conditions the owner added after the
  plan of record. R01 is "MCP is a supported feature". A requirement is met like a candidate-bound
  gate: `Verified`, no open blocker, passing evidence carrying the current candidate fingerprint.
- **Proposals, not decisions:** MCP ships as a supported feature in 0.12.0, and the announcement
  is of that build; the 5 to 10 person external preview (G10, task 45) runs on that build. Both
  decisions are computed over the one current freeze record, so the announcement decision is
  always about the build frozen at the time.
- **The freeze record** (`candidate.json`, schema `candidate.schema.json`) names the platform
  commit, the tag to be created, seven artifacts, the catalog commit and one bundle per catalog
  version. Its fingerprint hashes everything except `verification`, bundle digests included
  (a bundle tag can move; the digest names the artifact), so re-verifying a pinned record never
  changes it and changing any ref always does. `candidate verify` pins a bundle digest that is
  still unresolved (a new fingerprint) and never rewrites a pinned one: a tag that now resolves
  elsewhere is recorded `missing`. Evidence in the ledger that
  carries a `candidate` fingerprint counts for a candidate-bound gate (G02, G04, G05, G06, G07,
  G08, G10) only while it equals the current one; a new fingerprint supersedes it.
- **Freezing on a pre-release** (`buildTag`). The tag to be created cannot exist before the
  release decision is GO, because pushing it is what publishes the release. A record therefore
  names the published pre-release whose build it freezes (`--build-tag cli-vx.y.z-rc.N`): its
  commit is `platform.commit`, its artifacts are the seven pinned in the record, `candidate
  verify` checks that the pre-release tag names that commit and that its image tags resolve to
  the pinned digests, and a qualification report counts only when it names that pre-release tag
  and commit (and, where it records artifact digests, the pinned ones). Without `buildTag` the
  record can only freeze a tag that already exists.
- **`candidate verify`** uses only `git ls-remote`, `gh api` GET requests and anonymous registry
  lookups. A lookup that cannot run is `unverified`, never `present`; the remote is the authority.
- **Risk.** Tasks 01 to 14 carry a `risk` in the ledger. A critical or high security or data-loss
  item cannot be `Deferred`; `ledger check` fails if one is. Both decisions need a valid ledger,
  so the rule holds on both.
- **Each decision** is a pure function of the ledger, the split, the freeze record, the committed
  qualification reports and the preview record. The release decision is NO-GO unless every gate
  it needs is `Verified` with current evidence, the candidate is frozen, a real QUALIFIED report
  matches the frozen tag and commit, and the owner's `approval.json` carries its input
  fingerprint. The announcement decision adds its gates and R01, and the preview rules (the
  preview met its authorized minimum with no unretested critical issue), and reads
  `announce-approval.json`. Each input fingerprint names its decision and covers the split, so an
  approval of one never matches the other and moving a gate makes both approvals stale. The
  approval files are outside the fingerprints, and only the owner (or someone on the owner's
  explicit instruction) writes them.
- **Staleness** is enforced by `bun run test`: any change to the ledger, the split, the record or
  the preview makes `decision check` fail until `decision render` is run and the result committed.
- **Release documents** (`public-beta/`) are drafts. Candidate values appear only in the
  generated block each page carries.
- **Preview kit** (`preview/`): process, consent, observation and feedback pages. It requires
  owner authorization and contacts no one.

### Qualification areas and where each stands

| Area | Command that proves it | Can run here | Ledger entry holding the record |
|---|---|---|---|
| Anonymous install | `bin/vm-qualify` (fresh phase) | No: no Proxmox VM; Docker Hub 429 | G01, G02, task 15 (NOT RUN) |
| Stable and pre-release channel behaviour | `bin/vm-qualify`, `bin/vm-catalog-test` | No | G02, G07, task 15 (NOT RUN) |
| Real Docker, browser and SSH | `bin/vm-qualify`, `bin/vm-web-check` | No: no Docker daemon socket, no VM | G02, task 13 (NOT RUN) |
| Host restart | none yet (hola#716) | No | G08, task 09 (NOT RUN) |
| Negative isolation, consent and authentication | none yet; real-host regression is hola#691 | No | G03, G04, tasks 01 to 04, 06 (NOT RUN) |
| Signed supply chain | `bun run --cwd packages/release artifacts check`; the CLI's `SHA256SUMS` verifier | Anonymous signature lookups (32/36 signed, 2026-12-20) and offline `SHA256SUMS` verification of `cli-v0.11.0-rc.19`; `cosign verify` and `gh attestation verify` cannot reach Sigstore here | G05, task 05 (partly NOT RUN) |
| Upgrade | `bin/vm-qualify` (update phase) | No | G08, task 07 (NOT RUN) |
| Replacement-host recovery | the VM drill in `docs/DISASTER_RECOVERY.md` | No | G06, task 11 (NOT RUN, hola#646) |
| Catalog evidence | `candidate verify`, apps qualification records | Registry level only | G07, tasks 26 to 28 (NOT RUN on hosts) |
| Documentation | `bun run --cwd packages/release docs check` | Yes | G09, G12, tasks 31 to 37 |

The hermetic checks that do run here (`ledger check`, `docs check`, `candidate check` and
`verify`, `preview check`, `decision check`, `bun run test` and the selftests) are cited only for
what they prove: consistency of the records, not behaviour on a host. A run that could not start
is never committed as a report; it is ledger evidence with result `blocked` and a summary that
starts `NOT RUN:`.
