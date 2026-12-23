# Implementation Plan: Superseded Vulnerable Versions — Warn, Refuse and Notify

**Branch**: `024-superseded-vulnerable-versions` (both repos) | **Date**: 2026-12-23 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/024-superseded-vulnerable-versions/spec.md`

## Summary

Hola gains one pure assessment, `assessSupersession` (`packages/shared/src/supersession.ts`), that compares two **verified** scan summaries — the candidate version's and the newest eligible catalog version's — and answers: no assessment, `superseded`, `superseded-exploited`, or `unverified`. The server calls it at draft creation (catalog and official by-reference installs), stores the result on the draft and finalized manifest, and enforces it in `createFromDraft` and `promote`: 409 `SUPERSEDED_VERSION` without `allowSuperseded`, 409 `SUPERSEDED_EXPLOITED` without `allowExploited`, and 403 when `allowExploited` comes from a principal without `manage:system`. The acknowledgement lands on the release. Rollback computes the same assessment best-effort and only warns and logs. The update check computes the notice from the installed release's stored summary and the update target's verified summary, persists it on the deployment, and the list/detail project it while the versions still match. The CLI (`install`, `upgrade`, `rollback`, `show`, `deployments`) and the dashboard (install review, deployment detail, rollback dialog) render one shared text vocabulary.

In try-hola/apps, waivers may carry a `notAffected` VEX justification; a committed, reviewed KEV snapshot (`security/kev-snapshot.json`, with `bin/kev-snapshot.mjs refresh|check`) feeds an optional `kev` block; both are copied into the signed scan summary only with `finalize --supersession-data on` (default off in the workflow), mirroring amendment A1's `--waiver-details`. Hola accepts the new optional fields first (contract amendment A2).

## Technical Context

**Language/Version**: TypeScript on Bun 1.3.14 (try-hola/hola: `shared`, `server`, `sdk`, `cli`, `web`, `release`); Node ESM scripts + bash in try-hola/apps (`node --test`).

**Primary Dependencies**: Existing only. No new packages, no new network calls in Hola.

**Storage**: hola — `supersession` on the draft, the finalized manifest and the `Release` record; `updateFixNotice` on the deployment record (`EnhancedDeploymentDetail`, persisted by `persistDeployment`). apps — `security/kev-snapshot.json` (committed), `security/waivers.json` (`notAffected` optional).

**Testing**: hola — `bun:test` for the pure module (shared), the server assessment helper with a stubbed catalog, `createFromDraft`/`promote`/`rollback` enforcement, server route capability (403) and status codes, the update check/list projection with a stub catalog; vitest for the web component and wizard/detail wiring; CLI unit tests for flags, text and JSON. apps — `node --test` for the waivers validator, summary builder (switch off byte-identity, switch on fields), KEV snapshot tool, schema checks.

**Target Platform**: Hola server (Linux), dashboard, CLI; GitHub Actions for apps.

**Project Type**: Cross-repo: web service + SPA + CLI (hola); catalog CI data (apps).

**Performance Goals**: An install of the newest version adds zero work. An install of an older version with applicable waivers adds one catalog version-detail resolution of the newest eligible version (a bundle pull + attestation verification, cached thereafter). The list view adds no pulls.

**Constraints**: Never weaken signature/provenance/scan checks; never fail open silently; unsigned data must never move a decision; no runtime feed; neutral wording; Docker integration suites NOT RUN in this session (another session holds Docker).

**Scale/Scope**: ~32 apps; 18 waivers today; summaries ≤ 64 KiB.

## Grounding: anchors in the code (read 2026-12-23)

**try-hola/hola @ fe6f0a2**

| Concern | Anchor |
|---|---|
| Strict summary reader, waiver A1 fields | `packages/shared/src/supply-chain.ts` (`coerceScanSummary`, `appliedWaiver`, `ScanWaiver`, `ScanSummaryView`) |
| Verified-summary round trip through the store | `packages/server/src/services/core/supply-chain-store.ts` (`readSummary` re-coerces) and `bundles.ts` (`readSupplyChainMarker`, `persistSupplyChain`) |
| Version detail resolution (pull + verify) | `catalog.ts` `getVersionDetail`, `resolveVersionEntry`, `pullValidateBuild`, `getVersions`, `parseOciRef` |
| Channel / newest rules | `packages/shared/src/index.ts` `isNewerVersion`, `isEligibleOnChannel`, `newestEligibleVersion` |
| Draft creation | `draft.ts` `createDraft`, `createDraftFromRef`, `finalizeDraft`, `FinalizedManifest` |
| Install enforcement | `deployment.ts` `createFromDraft` (after `assertPlatformCompat`), `promote`, `buildReleaseFromDraft` (`supplyChain: manifest?.bundleSupplyChain`) |
| Rollback | `deployment.ts` `rollback`, `assessRollback`, `getDeployment` (`rollbackTarget`) |
| Update check | `deployment.ts` `RealDeploymentService.enrichUpdateInfo`, `buildUpdateCheck` |
| Capability gate pattern | `server.ts` `requireGrantCapability`, `principalHasCapability`, `CAPABILITIES.MANAGE_SYSTEM` |
| Routes | `server.ts` `POST /api/deployments`, `/promote`, `/rollback`, `/update-check`, drafts create, install-from-ref |
| Web | `InstallWizard.tsx` (review step with `SupplyChainPanel`, `finalizeDraft`), `DeploymentDetail.tsx` (rollback dialog, update check), `hooks/useDeploymentDetailApi.ts` |
| CLI | `index.ts` (`install`, `upgrade`, `rollback`, `show`, `deployments`), `commands/install/install.ts` (`finalizeAndDeploy`), `commands/deployments/{show,deployments,actions}.ts`, `lib/supply-chain-text.ts` |
| SDK | `packages/sdk/src/index.ts` |
| Docs | `docs/release/ARTIFACT_TRUST.md` ("Catalog supply-chain attestations"), `specs/023-catalog-supply-chain/contracts/scan-summary.md` (amendment A1) |

**try-hola/apps @ f1c86a8**

| Concern | Anchor |
|---|---|
| Waivers | `schemas/waivers.schema.json`, `bin/validate-waivers.mjs`, `security/waivers.json` |
| Gate → applied waivers | `bin/scan-gate.mjs` (`applied` entries copy `reason`, `issue`) |
| Summary builder and switch | `bin/supply-chain-scan.mjs` (`summaryWaiver`, `waiverDetailsFlag`, `finalize`, CLI `finalize`) |
| Schemas | `schemas/scan-summary.schema.json` (`appliedWaiver`), `schemas/qualification.schema.json` (`$defs.security.summary`, additionalProperties false) |
| Previous version's summary | `qualification/<app>.json#security.summary` (`bin/write-security-summary.mjs`) |
| Workflow | `.github/workflows/build-and-publish.yml` "Attest the SBOMs and the scan summary" (`WAIVER_DETAILS: 'off'`) |
| Docs | `docs/publishing-trust.md` ("Waiver details in the scan summary") |

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Assessment |
|---|---|
| I. Ingress | Not touched. PASS |
| II. Remote catalog as single source of truth | The catalog index still decides which versions exist; the fix and exploited facts come from signed summaries of catalog bundles. No local catalog copy. PASS |
| III. Async deploy lifecycle | Refusals happen at request time before any job is created; rollback adds no blocking step (best-effort, logged). PASS |
| IV. Real/Mock service pairs | The pure assessment lives in `shared`; the in-memory `DeploymentService` enforces from the manifest; catalog-dependent parts sit in `RealDeploymentService`/draft service with a stubbable catalog. A mock catalog yields no assessment. PASS |
| V. Generic cross-app primitives | No app-specific logic. PASS |
| VI. Auth default-on | The override is gated on an existing capability (`manage:system`) with fail-closed principal resolution. PASS |
| VII. Quality gates | lint, typecheck, format, full test, docs/claims/ledger checks; apps format + node tests + selftests. PASS |

Re-check after Phase 1: unchanged, PASS.

## Project Structure

### Documentation (this feature)

```text
specs/024-superseded-vulnerable-versions/
├── prompt.md
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── scan-summary-a2.md      # optional notAffected + kev fields (both repos)
│   ├── hola-api.md             # draft/install/promote/rollback/update-check shapes and errors
│   └── cli.md                  # flags, text and JSON
├── checklists/requirements.md
└── tasks.md
```

### Source Code

```text
try-hola/hola
packages/shared/src/supply-chain.ts        # A2 fields in the strict reader
packages/shared/src/supersession.ts        # NEW: types, assessSupersession, requiredAcknowledgement, texts
packages/shared/src/index.ts               # export; Draft/Release/request/response fields
packages/server/src/services/core/supersession.ts   # NEW: catalog-backed candidate assessment + enforcement helper
packages/server/src/services/core/draft.ts          # compute on create, carry to finalized manifest
packages/server/src/services/core/deployment.ts     # enforce (createFromDraft, promote), rollback warning, update notice
packages/server/src/server.ts                        # override capability (403), pass principal/flags
packages/sdk/src/index.ts                            # request fields (types)
packages/cli/src/{index.ts,commands/install/install.ts,commands/deployments/*.ts,lib/supersession-text.ts}
packages/web/src/components/SupersessionNotice.tsx   # NEW
packages/web/src/pages/{InstallWizard.tsx,DeploymentDetail.tsx}
docs/release/ARTIFACT_TRUST.md, CHANGELOG.md
specs/023-catalog-supply-chain/contracts/scan-summary.md  # pointer to A2

try-hola/apps
schemas/{waivers,scan-summary,qualification,kev-snapshot}.schema.json
bin/{validate-waivers,scan-gate,supply-chain-scan,kev-snapshot}.mjs (+ tests)
security/kev-snapshot.json (only when the live feed is reachable from here; otherwise NOT RUN, fixture only)
.github/workflows/build-and-publish.yml (SUPERSESSION_DATA: 'off', flags)
docs/publishing-trust.md
```

**Structure Decision**: Extend the existing shared/server/cli/web split exactly where spec 023 put the supply-chain surface; one new pure module in `shared` so the server, CLI and web agree on the rule and the words.

## Release order

1. hola merges and ships (accepts A2 fields; rules 1 and 3 apply immediately from today's summaries; exploited reads "not recorded" until step 3).
2. apps merges with `SUPERSESSION_DATA: 'off'` (summaries byte-identical).
3. Once the oldest supported Hola release accepts A2, the owner commits a reviewed KEV snapshot and turns the switch on.

## Complexity Tracking

No constitution violations.
