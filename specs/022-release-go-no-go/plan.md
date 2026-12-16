# Implementation Plan: External preview, release candidate freeze and go/no-go

**Branch**: `022-release-go-no-go` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)
**Input**: Feature specification from `specs/022-release-go-no-go/spec.md`

## Summary

Turn "can we publish the public beta?" into a computed, reviewable answer, without publishing
anything. Extend `packages/release` (no second ledger or framework) with: (1) a **candidate
freeze record** (`docs/release/candidate.json`, schema-validated, content-fingerprinted) and a
maintainer-only read-only `candidate verify` that records per-ref existence results; (2)
ledger extensions, an optional `risk` on tasks and gates that makes `Deferred` illegal for
critical/high security or data-loss items, and an optional `candidate` fingerprint on
evidence; (3) a **preview outcome record** (`docs/release/preview/outcomes.json`) plus the
preview kit documents; (4) a pure, deterministic **decision function** that renders
`docs/release/go-no-go.json` and `GO_NO_GO.md`, checked for staleness inside `bun run test`,
and an owner `approval.json` bound to the report's input fingerprint; (5) draft public-beta
documents (notes, verify-and-install, rollback and recovery, release order) whose
candidate-specific values live only in a generated block; (6) a reconciliation of all 45
tasks and 12 gates against current `main` with exact refs, every unavailable test recorded as
`blocked` / `NOT RUN:`; (7) deferred follow-ups filed as issues after a duplicate search, and
private Notion staging pages. The committed outcome today is **NO-GO**: no candidate version,
no real-host qualification (no Proxmox/VM/tailnet here), Docker Hub 429, GHCR blob downloads
blocked, no preview authorization, prompt 09 (website) deferred so G11 is blocked, no owner
approval. No product behaviour changes; nothing is tagged, published or announced.

## Technical Context

**Language/Version**: TypeScript 6 on Bun 1.3.14 (`.bun-version`; ES modules, `bun test`); Markdown and JSON documents
**Primary Dependencies**: none new. `node:fs`, `node:path`, `node:crypto` (sha256) in `packages/release`; read-only `git ls-remote` and `gh api` through an injectable command runner, used only by `candidate verify`
**Storage**: committed files under `docs/release/`: `candidate.json`, `candidate.schema.json`, `approval.json`, `go-no-go.json`, `GO_NO_GO.md`, `preview/outcomes.json`, `public-beta/*.md`, plus the existing `ledger.json`/`LEDGER.md`
**Testing**: `bun test src` in `packages/release` (inside `bun run test` as `test:release`, already run by `.github/workflows/ci-bun.yml`); hermetic, no network, no wall clock; existing `docs check` and `launch sanitize` gates
**Target Platform**: repository release tooling, run by maintainers and CI on Linux
**Project Type**: Bun monorepo; one tooling package (`packages/release`) plus documents
**Performance Goals**: all new checks and the decision render < 2 s offline
**Constraints**: deterministic output (no clock, sorted lists); no network in tests or CI; never tag, push, publish, promote, announce or change settings (FR-014); no personal data, hostnames, tokens in committed records (FR-016, FR-025); no inline TODO/FIXME; no model identifiers in repo files; existing checks and their tests untouched except additive ledger rules
**Scale/Scope**: 45 tasks, 12 gates, 32 catalog apps (bundles), 7 candidate artifacts; 3 new modules (`candidate/`, `preview/`, `decision/`) + ledger extensions, ~5 new test files, 4 public-beta docs, 4 preview-kit docs, 3 new CLI entry points

## Constitution Check

Source: `.specify/memory/constitution.md` (principles I–VII, architecture constraints, workflow).

| Principle | Impact | Status |
|---|---|---|
| I Traefik default ingress | Release documents repeat only the existing ingress claims; Tailscale stays "experimental" (docs check enforces) | Pass |
| II Remote catalog | The freeze record names the remote `try-hola/apps` commit and OCI bundles; no bundled catalog is described or vendored | Pass |
| III Async lifecycle | Not touched | Pass |
| IV Real/Mock pairs | No service added. The command runner behind `candidate verify` is injectable for tests only; a missing prerequisite yields `unverified`/blocked, never a faked result | Pass |
| V Generic primitives | No cross-app capability introduced; no ADR needed | Pass |
| VI Auth default-on | Install and verify documents do not weaken auth statements; preview kit forbids credentials | Pass |
| VII Quality gates | lint, typecheck, test, build; new checks join `test:release`; no new workflow gates merging on owner infrastructure (FR-023) | Pass |
| Workflow: trailer, no model name | No model identifier in any committed file | Pass |
| Architecture: monorepo boundaries | Tooling stays in `packages/release`, private, never published | Pass |

No violations; Complexity Tracking empty. Re-checked after Phase 1 design: unchanged.

## Grounding (paths verified on `main` 3fddb4e)

| Plan names | Verified at |
|---|---|
| `Task`, `Gate`, `EvidenceItem`, `Blocker`, `Deferral`, `CATALOGUE` (gate `tasks`) | `packages/release/src/ledger/types.ts` |
| `Deferred` rule, `ANCHOR_RE`, `DATE_RE`, `checkEntry`, `validate`, `errorsOf` | `packages/release/src/ledger/validate.ts` (`checkEntry` around line 64, `Deferred` rule near 95) |
| `check(ledger, md)`, `loadLedger`, `HOLA_LEDGER_PATH` override | `packages/release/src/ledger/cli.ts` |
| `canonicalJson` (exported) | `packages/release/src/trusted-root/compare.ts:72` |
| `checkRef`, `catalogRefs`, `PLATFORM_REFS`, `Fetch` | `packages/release/src/artifacts/check.ts` |
| `remoteCatalogSource` (apps sha via `git ls-remote`) | `packages/release/src/baseline/catalog.ts` |
| `scanText`, `sanitizePaths` | `packages/release/src/launch/sanitize.ts` |
| `OWNED_DOCS` | `packages/release/src/docs/check.ts:30` |
| `hola update --ref`, `hola doctor --export`, `hola rollback --restore-data` | `packages/cli/src/index.ts` (lines 60, 146, 308) |
| Real-host harness cases (fresh + update; no reboot/negative/replacement-host cases) | `bin/vm-qualify` (`FRESH_CASES`, `UPDATE_CASES`) |
| Qualification report schema | `specs/011-launch-baseline-qualification/contracts/qualification-report.schema.json` |
| Reused documents | `docs/release/ARTIFACT_TRUST.md` ("Release order", "Verify by hand"), `docs/host-support.md`, `docs/DISASTER_RECOVERY.md` (§8 NOT RUN), `docs/operator-handbook.md`, `docs/release/POLICY.md` |
| Existing records | `docs/release/{ledger.json,LEDGER.md,baseline.json,governance.json,artifact-trust.json,known-gaps.json}`; `docs/release/qualification/` does not exist (no report) |
| CI | `.github/workflows/ci-bun.yml` (lint, typecheck, test, build); `qualify.yml` manual and advisory |

## Project Structure

### Documentation (this feature)

```text
specs/022-release-go-no-go/
├── spec.md, plan.md, research.md, data-model.md, quickstart.md, tasks.md
├── contracts/
│   ├── commands.md                     # candidate / preview / decision CLI contracts, exit codes
│   ├── ledger-extensions.md            # risk + candidate fields and the three new ledger rules
│   ├── candidate.schema.json           # freeze record
│   ├── preview-outcomes.schema.json    # preview outcome record
│   ├── approval.schema.json            # owner approval record
│   └── go-no-go.schema.json            # computed report
└── checklists/requirements.md
```

### Source Code (repository root)

```text
packages/release/
├── package.json                         # + scripts "candidate", "preview", "decision"
└── src/
    ├── ledger/{types.ts,validate.ts}    # + Risk, risk/candidate fields, rules risk-shape, risk-required,
    │                                    #   no-high-risk-deferral, candidate-shape
    ├── candidate/{types.ts,validate.ts,fingerprint.ts,freeze.ts,verify.ts,cli.ts}   # NEW
    ├── preview/{types.ts,validate.ts,cli.ts}                                        # NEW
    ├── decision/{inputs.ts,decide.ts,render.ts,block.ts,cli.ts}                     # NEW
    ├── docs/check.ts                    # OWNED_DOCS += public-beta and preview-kit pages
    └── __tests__/
        ├── ledger-risk.test.ts          # NEW risk/candidate rules, deferral refusal
        ├── candidate.test.ts            # NEW schema, fingerprint, perturbations, verify with fake runner
        ├── preview.test.ts              # NEW outcome rules, sanitize scan, committed record
        ├── decision.test.ts             # NEW every NO-GO rule, GO fixture, determinism, staleness of committed report
        ├── release-docs.test.ts         # NEW candidate block agreement, draft banner, sanitize over new docs
        └── fixtures/decision/           # NEW GO fixture set (ledger, candidate, preview, qualification, approval)
docs/release/
├── candidate.json, candidate.schema.json     # NEW freeze record (draft: version null) + published schema
├── approval.json                             # NEW { approval: null }
├── go-no-go.json, GO_NO_GO.md                # NEW generated, committed NO-GO
├── ledger.json, LEDGER.md                    # reconciled: risk on 01–14, tasks 15/45 and all gates In progress
├── README.md                                 # + "Candidate, preview and go/no-go" section
├── preview/{README,CONSENT,OBSERVATION,FEEDBACK}.md, outcomes.json   # NEW kit
└── public-beta/{RELEASE_NOTES,VERIFY_AND_INSTALL,ROLLBACK_AND_RECOVERY,RELEASE_ORDER}.md   # NEW drafts
CLAUDE.md                                     # SPECKIT pointer -> this plan; one "Where to read more" line
```

**Structure Decision**: extend `packages/release` (already linted, typechecked and tested in
CI) with three modules and in-place ledger rules, as research R1 decides; documents are
siblings under `docs/release/` cross-checked against the ledger, not duplicated.

## Phases

1. **Ledger extensions first** (tests, then `types.ts`/`validate.ts`): `risk`, `candidate`,
   `no-high-risk-deferral`; ledger `risk` classification for tasks 01–14.
2. **Candidate**: types, schema, fingerprint, validator, `freeze` (pure builder + CLI), `verify`
   with an injected runner, `check`; write the committed draft record.
3. **Preview**: types, validator reusing `scanText`, committed empty record, kit documents.
4. **Decision**: inputs loader, pure `decide`, deterministic renderers, candidate block
   injection, `decision check`, GO and per-rule NO-GO fixtures, committed report.
5. **Release documents**: four drafts with generated candidate blocks; `OWNED_DOCS`; README.
6. **Reconciliation**: re-read anchors with `gh api`, update all 45 tasks and 12 gates with exact
   refs, NOT RUN evidence and blockers; render the ledger; regenerate the report.
7. **Final block**: real-host harness attempt recorded NOT RUN with exact reasons; duplicate-
   searched follow-up issues; private Notion staging pages; commit a NO-GO decision (no tag, no
   push of a release, no announcement).

## Interfaces

- **Provided**: `candidate freeze|verify|check`, `preview check`, `decision render|check`;
  the report is what the owner reads and approves. Prompt 09 may validate its site against the
  same freeze record once it exists.
- **Needed from the owner**: candidate version; infrastructure for `bin/vm-qualify`; preview
  authorization; policy/ADR approvals; Discussions categories (hola#699); private vulnerability
  reporting; signed `SHA256SUMS` (hola#652, hola#695); `integration` required (hola#635);
  hola#667; the get2know.io redesign for G11; the final approval record.

## Risks

- `ledger.json` is edited by many specs → only additive rules and the targeted task/gate edits;
  `schemaVersion` stays 1.
- A committed NO-GO report makes any ledger change fail `decision check` → documented one-step
  regeneration (`decision render`), same pattern as `LEDGER.md`.
- Fingerprint churn when the candidate record is edited → by design (superseded evidence stops
  counting); the fingerprint excludes `verification` so re-verifying never invalidates evidence.
- Anonymous registry or `gh` access can fail → recorded as `unverified` with the error, never
  `present`.

## Complexity Tracking

None.
