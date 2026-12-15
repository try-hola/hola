# Implementation Plan: Release documentation, repository governance and security regression

**Branch**: `018-release-docs-governance` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)
**Input**: Feature specification from `specs/018-release-docs-governance/spec.md`

## Summary

Make every public statement about Hola match the code at `integration/specs-012-015`, say
plainly what is experimental, pending or unshipped, and prove it mechanically. Deliverables:
(1) localized corrections to README, ARCHITECTURE, OPERATIONS, the PRD status header and
ADR status notes; (2) new documents — quickstart, host-support matrix, operator handbook,
threat model, extension guide, release/support policy + CHANGELOG, September findings
record — plus a governance results document; (3) two extensions of the spec 011 release
tooling: three new read-only governance controls (`issue-templates`, `org-2fa`,
`support-policy`) and a `docs check` (links, anchors, CLI commands, Tailscale-experimental
and MCP-not-shipped rules) that runs in the default test suite; (4) governance files for
try-hola/apps and the missing ones for try-hola/hola; (5) a private public-content audit;
(6) ledger evidence and blockers for tasks 06, 31–37, 39 and contributing evidence on 38.
No product behaviour changes.

## Technical Context

**Language/Version**: TypeScript 6 on Bun 1.3.14 (`.bun-version`); Markdown documents
**Primary Dependencies**: none new; `packages/release` uses only `node:fs`/`node:path` and `gh` (GET only)
**Storage**: committed files (`docs/release/governance.json`, `ledger.json`, `LEDGER.md`)
**Testing**: `bun test` in `packages/release` (runs inside `bun run test` as `test:release`); server `bun test`, web `vitest` for the F-regression re-runs
**Target Platform**: repository documentation + the release tooling CLI
**Project Type**: Bun monorepo (docs + one tooling package)
**Performance Goals**: docs check < 2 s over the owned set; no network
**Constraints**: read-only GitHub access; no settings change; no Notion edits other than the queue row; audit findings private; localized edits in shared hot files (`CLAUDE.md`, `docs/release/ledger.json`, `docs/OPERATIONS.md`)
**Scale/Scope**: ~11 new documents, ~10 edited documents, 2 tooling modules, 2 new test files, 8 apps governance files

## Constitution Check

| Principle | Impact | Status |
|---|---|---|
| I Traefik default ingress | Docs restate it; Tailscale documented as the opt-in, experimental second path | Pass |
| II Remote catalog | Extension guide documents custom catalogs as additional remote sources; no bundled catalog | Pass |
| III Async lifecycle | Not touched | Pass |
| IV Real/Mock pairs | No new service; the governance runner is already injectable (`GhRunner`) and the docs check is pure file IO | Pass |
| V Generic primitives | Extension guide documents only existing contracts | Pass |
| VI Auth default-on | Docs correct SSO from "roadmap" to "default" | Pass |
| VII Quality gates | lint/typecheck/test/build; the docs check joins `test:release` | Pass |

No violations; Complexity Tracking empty.

## Project Structure

### Documentation (this feature)

```text
specs/018-release-docs-governance/
├── spec.md, plan.md, research.md, data-model.md, quickstart.md, tasks.md
├── contracts/docs-check.md          # CLI + rules of `release docs check`
├── contracts/governance-controls.md # the three new controls
├── notion-updates.md                # proposed Notion edits (not applied)
└── checklists/requirements.md
```

### Source Code (repository root)

```text
README.md                         # localized: implemented/experimental/not-shipped lists, docs index, install pointer
CHANGELOG.md                      # NEW
CODE_OF_CONDUCT.md                # NEW (hola)
SUPPORT.md                        # NEW (hola)
SECURITY.md                       # localized: PVR-not-enabled fallback, link to policy
docs/
├── quickstart.md                 # NEW (≤120 lines)
├── host-support.md               # NEW tested vs theoretical
├── operator-handbook.md          # NEW task index over OPERATIONS/DISASTER_RECOVERY
├── extending.md                  # NEW
├── security/
│   ├── threat-model.md           # NEW
│   └── september-findings.md     # NEW F01–F16 record
├── release/
│   ├── POLICY.md                 # NEW release/prerelease/support/security/breaking-change
│   ├── GOVERNANCE.md             # NEW results + Hangar map + manual tasks
│   ├── governance.json           # regenerated
│   ├── ledger.json, LEDGER.md    # tasks 06, 31–37, 39 (+38 evidence/blockers)
│   └── README.md                 # localized: docs check section
├── ARCHITECTURE.md               # localized: Authentication paragraph
├── OPERATIONS.md                 # localized: "Backup & restore" note, "Security note" link
├── HOLA_PRD.md                   # dated status note on top
└── adr/000{1,2,5,7,8}-*.md       # dated status notes (history kept); 0003/0004/0006 reviewed
packages/release/
├── package.json                  # + "docs" script
└── src/
    ├── docs/check.ts, docs/cli.ts               # NEW
    ├── governance/controls.ts                   # + issue-templates, org-2fa, support-policy
    └── __tests__/docs-check.test.ts, september-findings.test.ts (NEW), governance.test.ts (+cases)
CLAUDE.md                         # SPECKIT pointer + one "Where to read more" line

try-hola/apps (worktree /home/user/apps-wt/018):
SECURITY.md, CODE_OF_CONDUCT.md, SUPPORT.md, CONTRIBUTING.md (pointer),
.github/CODEOWNERS, .github/ISSUE_TEMPLATE/{bug_report.yml,app_request.yml,config.yml},
.github/PULL_REQUEST_TEMPLATE.md
```

**Structure Decision**: new documents rather than rewrites of shared ones; tooling extends
`packages/release` (spec 011) instead of adding a package.

## Phases

1. **Tooling first** (so every later document is checked as it is written): governance
   controls + tests; docs check + tests + CLI; September-findings invariant tests.
2. **Evidence runs**: re-run the F-regression tests; `bun audit`; governance check on both
   repositories (writes `governance.json`); private audit (scratchpad only).
3. **Documents**: findings record, threat model, host-support, quickstart, handbook,
   extending, policy, CHANGELOG, GOVERNANCE.md; then the localized edits (README,
   ARCHITECTURE, OPERATIONS, PRD, ADRs, SECURITY.md) and governance files (hola + apps).
4. **Records**: notion-updates.md; ledger; render; issues for deferred work after a
   duplicate search; `docs check` green; full gate.

## Interfaces

> **Update 2026-12-15:** 016, 017 and #677 merged to `main` during the run, so the docs link
> them directly and the "pending" fallback below was not used.

- **Needed from 016**: final path/anchors of `docs/GETTING_STARTED.md` (§1 Requirements) and
  the `hola doctor`/`hola refresh` commands. Until 016 merges, owned docs name them in plain
  text as "pending spec 016"; the docs check's command rule therefore only sees commands
  that exist at this base. Follow-up: re-point links after 016 merges.
- **Needed from 017**: apps `docs/contributing/*` paths and qualification levels; referenced
  in plain text as pending.
- **Provided**: `release docs check` (016/017 may add their documents to the owned list);
  three governance controls; the host-support matrix and handbook as link targets.

## Risks

- Merge conflicts with 016 in `docs/OPERATIONS.md` (016 touches Logs, Troubleshooting, SSO,
  Install intro) → this work edits only the "Backup & restore" roadmap note and the
  "Security note" paragraph.
- `ledger.json` concurrent edits → only the owned task objects change.
- Governance `absent` readings under a proxied token (R3 caveat) → stated in GOVERNANCE.md.

## Complexity Tracking

None.
