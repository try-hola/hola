---
description: "Task list for spec 024 — superseded vulnerable versions"
---

# Tasks: Superseded Vulnerable Versions — Warn, Refuse and Notify

**Input**: Design documents from `specs/024-superseded-vulnerable-versions/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: Required by the spec's acceptance criteria (UI, CLI, API; tamper and offline cases). Test tasks precede or accompany their implementation.

**Organization**: by user story. `[hola]` = try-hola/hola (`/home/user/hola-wt/024`), `[apps]` = try-hola/apps (`/home/user/apps-wt/024`).

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Setup

- [x] T001 [hola] Record the run's judgment calls in the scratchpad assumptions file and keep `specs/024-superseded-vulnerable-versions/` artifacts in sync with the code as it lands

---

## Phase 2: Foundational (blocks every story)

- [x] T002 [hola] Amendment A2 in the strict reader: optional `notAffected` (VEX enum) on applied waivers and optional top-level `kev` (`catalogVersion`, `dateReleased`, `sha256`, `exploited`) in `packages/shared/src/supply-chain.ts`; types `NotAffectedJustification`, `KevRecord`, `ScanWaiver.notAffected`, `ScanSummaryView.kev`
- [x] T003 [P] [hola] Tests for T002 in `packages/shared/src/__tests__/supply-chain.test.ts` (or the existing coercer test file): accepted with and without each field; malformed `notAffected`, malformed `kev` (bad digest, bad id, non-array, extra key, duplicate id) drop the whole summary
- [x] T004 [hola] Verified-summary store round trip keeps `kev` and `notAffected` (`packages/server/src/services/core/supply-chain-store.ts` `readSummary`); test in the store's test file
- [x] T005 [hola] New pure module `packages/shared/src/supersession.ts`: types (data-model.md), `assessSupersession`, `requiredAcknowledgement`, `KEV_STALE_AFTER_DAYS`, `bundleRepository(ref)`, text helpers `supersessionHeadline`, `supersessionFindingLines`, `supersessionRemedy`; export from `packages/shared/src/index.ts`
- [x] T006 [P] [hola] Tests for T005 in `packages/shared/src/__tests__/supersession.test.ts`: fixed/not fixed (fixable or waived in newer), notAffected excluded, exploited from candidate or fixed KEV, null when no KEV, unverified, staleness at 30 days, no assessment cases, acknowledgement mapping, texts never say "not exploited" without a KEV record
- [x] T007 [hola] Shared/API types: `Draft.supersession`, `CreateDraftResponse.supersession`, `CreateDeploymentFromDraftRequest.{allowSuperseded,allowExploited,supersessionActor}`, `PromoteDeploymentRequest` flags, `Release.supersession`, `DeploymentListItem`/`DeploymentDetail.updateFixNotice`, `GetDeploymentUpdateCheckResponse.fixesWaivedFindings`, `RollbackResponse.supersession`, `RollbackTarget.supersession` in `packages/shared/src/index.ts`

---

## Phase 3: User Story 1 — superseded install warned and confirmed (P1)

- [x] T008 [US1] [hola] Server helper `packages/server/src/services/core/supersession.ts`: `assessCandidate(catalog, { appId, source, version, channel, supplyChain, ociRef? })` (official source or official by-ref only; newest eligible compatible version on the candidate's channel; fixed detail via `getVersionDetail`; failures → `unverified`), and `enforceSupersession(assessment, { allowSuperseded, allowExploited, actor }, logger)` returning the acknowledgement or throwing `ConflictError` 409 with `SUPERSEDED_VERSION`/`SUPERSEDED_EXPLOITED`
- [x] T009 [P] [US1] [hola] Tests for T008 in `packages/server/src/__tests__/supersession/assess-candidate.test.ts`: stub catalog; custom source skipped; by-ref official matched by repository, by-ref custom skipped; RC newer than stable ignored for a stable candidate; incompatible newer ignored; fixed detail throws / no verified summary → unverified; tampered index (extra newer version without a verified summary) never yields a refusal; enforcement table (contracts/hola-api.md)
- [x] T010 [US1] [hola] Draft service: compute on `createDraft` and `createDraftFromRef`, store `draft.supersession`, return it on the create response, strip it from client patches, carry it into the finalized manifest (`packages/server/src/services/core/draft.ts`)
- [x] T011 [US1] [hola] Enforce in `DeploymentService.createFromDraft` (after `assertPlatformCompat`) and record `release.supersession` (`packages/server/src/services/core/deployment.ts`)
- [x] T012 [US1] [hola] Route: `POST /api/deployments` passes `allowSuperseded`/`allowExploited` and the actor; `allowExploited` requires `manage:system` (403, warn log) in `packages/server/src/server.ts`
- [x] T013 [P] [US1] [hola] Tests: draft carries the assessment and patches cannot set it; `createFromDraft` 409 without confirmation, success with it and release record; no assessment → flags ignored (`packages/server/src/__tests__/supersession/install-enforcement.test.ts`)
- [x] T014 [US1] [hola] CLI install: `--allow-superseded`, `--allow-exploited`; print the assessment before finalizing; stop with exit 1 and the flag name when missing; forward flags to install (`packages/cli/src/index.ts`, `packages/cli/src/commands/install/install.ts`, new `packages/cli/src/lib/supersession-text.ts`)
- [x] T015 [P] [US1] [hola] CLI tests: text rendering, missing flag stops before install, flags forwarded, JSON carries the assessment (`packages/cli/src/__tests__/supersession-text.test.ts`, install test)
- [x] T016 [US1] [hola] Web: `packages/web/src/components/SupersessionNotice.tsx` (assessment block; confirm checkbox; override checkbox) and InstallWizard review step wiring: install disabled until the needed box is ticked; flags sent with the install request (`packages/web/src/pages/InstallWizard.tsx`)
- [x] T017 [P] [US1] [hola] Web tests: component renders findings, reason, issue link (safe attributes), exploited, stale and unverified wording; wizard blocks install until confirmed (`packages/web/src/__tests__/components/SupersessionNotice.test.tsx`)

---

## Phase 4: User Story 2 — known-exploited refused; rollback warned (P1)

- [x] T018 [US2] [hola] Override path: `enforceSupersession` exploited branch, warn log naming app, version, fixed version, advisory ids and actor; 403 path logs the refused attempt (server.ts + helper)
- [x] T019 [US2] [hola] Promote enforcement: `promote` applies `enforceSupersession` to the target draft's manifest and records the acknowledgement; promote route forwards flags with the same 403 rule (`deployment.ts`, `server.ts`)
- [x] T020 [US2] [hola] Rollback: protected `assessReleaseSupersession(deployment, releaseId, { allowPull })` (base undefined; real catalog-backed, reusing stored release summaries first); rollback attaches the warning to response and job payload and logs it; failures logged and ignored; detail `rollbackTarget.supersession` with `allowPull: false`
- [x] T021 [P] [US2] [hola] Tests: exploited refused without override; non-operator override 403 at the route; operator override installs and records `exploited-override`; promote enforcement; rollback succeeds with warning; rollback assessment failure does not block (`packages/server/src/__tests__/supersession/exploited-and-rollback.test.ts`, route test)
- [x] T022 [US2] [hola] CLI `upgrade` flags; `rollback` prints the warning; web rollback dialog shows `rollbackTarget.supersession` and the post-rollback warning (`index.ts`, `commands/deployments/actions.ts`, `DeploymentDetail.tsx`)
- [x] T023 [P] [US2] [hola] Tests for T022 (CLI rollback warning output; web dialog shows the notice)

---

## Phase 5: User Story 3 — installed deployments notified (P2)

- [x] T024 [US3] [hola] Real update check computes `fixesWaivedFindings` (installed release summary vs target verified summary; target failure → unverified), persists `deployment.updateFixNotice`, clears it when no update; `enrichUpdateInfo` projects it while versions match (`deployment.ts`)
- [x] T025 [P] [US3] [hola] Tests: update check notice; list/detail projection; stale versions hide it; target unverifiable → unverified; custom source → none (`packages/server/src/__tests__/supersession/update-notice.test.ts`)
- [x] T026 [US3] [hola] CLI `show` runs the update check and prints the notice (JSON adds `updateCheck`); `deployments` marks rows (`commands/deployments/show.ts`, `deployments.ts`)
- [x] T027 [US3] [hola] Web deployment detail shows the update notice from the update check (`DeploymentDetail.tsx`)
- [x] T028 [P] [US3] [hola] Tests for T026–T027

---

## Phase 6: User Story 4 — catalog data, rolled out safely (P2)

- [x] T029 [US4] [apps] `notAffected` in `schemas/waivers.schema.json` and `bin/validate-waivers.mjs`; carried through `bin/scan-gate.mjs` applied entries
- [x] T030 [P] [US4] [apps] Tests in `bin/validate-waivers.test.mjs` and `bin/scan-gate.test.mjs`
- [x] T031 [US4] [apps] KEV snapshot: `schemas/kev-snapshot.schema.json`, `bin/kev-snapshot.mjs` (`refresh <out>` from the published feed URL, recording sha256 of the bytes; `check <file>`), fixture `bin/fixtures/kev/`
- [x] T032 [P] [US4] [apps] Tests `bin/kev-snapshot.test.mjs` (derive from fixture feed bytes; check rejects unsorted, duplicate, count mismatch, `idsSha256` mismatch, bad digest shape)
- [x] T033 [US4] [apps] `finalize --supersession-data on|off --kev-snapshot <file> --previous-record <file>`: copy `notAffected`, compute `kev`; fail when on and the snapshot is missing or invalid; off is byte-identical (`bin/supply-chain-scan.mjs`)
- [x] T034 [P] [US4] [apps] Tests in `bin/scan-summary.test.mjs`: off byte-identical; on fields; exploited covers previous record ids; schema accepts; missing snapshot fails
- [x] T035 [US4] [apps] Schemas: `scan-summary.schema.json` (`appliedWaiver.notAffected`, `kev`), `qualification.schema.json` (`summary.kev`); validators pass
- [x] T036 [US4] [apps] Workflow: `SUPERSESSION_DATA: 'off'` and pass `--kev-snapshot`/`--previous-record` in the attest step (`.github/workflows/build-and-publish.yml`); `bin/kev-snapshot.mjs check` in PR validation when the snapshot exists
- [x] T037 [US4] [apps] Docs: `docs/publishing-trust.md` sections "Not-affected waivers", "Known-exploited snapshot", "Supersession data in the scan summary" (switch, rollout order)

---

## Phase 7: User Story 5 — docs and evidence (P3)

- [x] T038 [US5] [hola] `docs/release/ARTIFACT_TRUST.md` section "Superseded vulnerable versions" (rules, confirmations, override, data sources, staleness, rollback exemption, custom catalogs, not covered); pointer in `specs/023-catalog-supply-chain/contracts/scan-summary.md` to A2; CHANGELOG bullet under Unreleased
- [x] T039 [US5] [hola] SDK request types, CLI reference/docs check (`bun run --cwd packages/release docs check`), claims check and ledger check pass

---

## Phase 8: Polish & gates

- [x] T040 [hola] `bun run lint`, `bun run typecheck`, `FORMAT_BASE=$(git merge-base HEAD origin/main) bun run format` then `format:check`, full `bun run test`, `docs check`, `launch claims check`, `ledger check`; Docker integration suites recorded NOT RUN
- [x] T041 [apps] `npm run format:check`, `node --test bin/*.test.mjs bin/lib/*.test.mjs`, selftests, validators
- [x] T042 [hola] Walk `quickstart.md`; record outcomes (passed / NOT RUN with blocker) in `specs/024-superseded-vulnerable-versions/evidence/quickstart-run.md`

---

## Phase 9: Deferred work → GitHub issues (after a duplicate search)

Search first with `gh api -X GET search/issues -f q='repo:try-hola/<repo> is:issue <keywords>'`; link an existing issue instead of filing. Record searches and outcomes in `specs/024-superseded-vulnerable-versions/evidence/deferred-issues.md`. Bodies end with the Claude Code footer.

- [x] T043 File or link (try-hola/apps): "Record known-exploited listings that appear after a version is published" (signed rescan output or re-attestation; owner decision; R2 limit) → try-hola/apps#320
- [x] T044 File or link (try-hola/apps): "Automate the KEV snapshot refresh as a reviewed pull request" → try-hola/apps#319
- [x] T045 File or link (try-hola/apps): "Turn on supersession data in the scan summary once the oldest supported Hola accepts amendment A2" (owner action) → try-hola/apps#318
- [x] T046 File or link any blocker still open at the end (NOT RUN items) so none survives only as prose → try-hola/apps#317 (first reviewed KEV snapshot; feed unreachable here)

---

## Implementation notes (as landed)

- Shared-module tests live under `packages/server/src/__tests__/shared/` (where spec 023's coercer tests are), not `packages/shared/src/__tests__/`.
- Server tests: `packages/server/src/__tests__/supersession/{supersession-service,override-route,store-roundtrip}.test.ts` (one service file covers T009/T013/T021/T025); CLI tests in `packages/cli/src/__tests__/supersession.test.ts`; KEV fixture at `bin/fixtures/supply-chain/kev-feed.json` (apps).
- The stored rule 3 result is `EnhancedDeploymentDetail.updateFixCheck`; the projected field is `updateFixNotice`.
- No real KEV snapshot is committed (feed unreachable here): try-hola/apps#317.

## Dependencies & execution order

- Phase 2 blocks all hola stories; T002 blocks T004/T005; T005 blocks T008+; T007 blocks T010+.
- US1 → US2 (shares the helper and wizard component) → US3. US4 (apps) is independent of hola code.
- Release order (plan.md): hola merges first; apps merges with the switch off.

## Parallel examples

- T003, T006 alongside T007; T009/T013 alongside T014–T017; apps T029–T037 alongside all hola work.

## Implementation strategy

MVP = Phase 2 + US1 + US2 (enforcement). Then US3 (notices), US4 (data), US5 (docs).
