# Implementation Plan: Catalog Supply Chain — SBOM Attestations and Vulnerability Scanning

**Branch**: `023-catalog-supply-chain` (both repos) | **Date**: 2026-12-22 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/023-catalog-supply-chain/spec.md`

## Summary

In try-hola/apps, the publish workflow enumerates every image a bundle pins from the rendered compose, generates an SPDX JSON SBOM and a Trivy scan per image and platform with a checksummed Trivy 0.70.0 and a digest-pinned vulnerability DB, gates on fixable CRITICAL findings minus reviewed, expiring waivers, and — after the bundle digest is published and signed as today — attests the SBOMs (`spdxjson`) and a typed scan summary (`vuln` predicate) against that digest with the same keyless identity, self-verifying each with the identity Hola pins. The summary lands in `qualification/<app>.json`; a weekly rescan reports into one tracking issue per app. In try-hola/hola, `RealBundleService` verifies the two attestation types with the trust root it already resolves for the signature, checks they cover every image the compose pins, and applies the existing per-source policy: an official bundle not on a frozen grandfather list is refused under `required` and warned under `optional`. The verified evidence travels the same typed path as the signature verdict (pull → draft → release → detail) to one dashboard panel, `hola show`, `hola app inspect`, SBOM download, and the release artifacts check and ledger.

## Technical Context

**Language/Version**: TypeScript on Bun 1.3.14 (try-hola/hola: `server`, `shared`, `sdk`, `cli`, `web`, `release`). Node ESM scripts (Node 26 in CI, `build-and-publish.yml:396-398`) + bash/jq in try-hola/apps, matching `bin/validate-*.mjs`, `bin/check-registry.mjs`, `bin/build-catalog.sh`.

**Primary Dependencies**: Existing only in code. Tools in CI: Trivy **v0.70.0** (tarball, SHA-256 `8b4376d5…a5aa9` amd64 / `2f6bb988…c8fd1e` arm64; research R1), cosign **v3.1.6** (already pinned: apps `build-and-publish.yml:195-198`, hola `packages/server/Dockerfile:60-62`), ORAS 1.2.3 (`build-and-publish.yml:190-193`), Docker Compose (runner-provided, for rendering). No new npm/bun packages; YAML parsing in the server reuses the `yaml` package the shared compose validator already depends on.

**Storage**: apps — `security/waivers.json`, `src/<app>/supply-chain.json` (optional), `qualification/<app>.json#security`. hola — `.supply-chain-verdict.json` in the bundle cache dir; verified documents under `<HOLA_DATA_DIR>/supply-chain/<digest hex>/`; `supplyChain` on the release record; the frozen grandfather list in `packages/shared`.

**Testing**: hola — `bun:test` (server: pure module + `RealBundleService` with a stubbed `CommandRunner` and fixture DSSE envelopes, the F05/spec 013 pattern in `__tests__/bundles/signature-*.test.ts`; release: artifacts check with stubbed fetch, grandfather freeze), vitest (web `SupplyChainPanel`, CLI text/JSON), one Docker-gated `*.it.ts` against a real attested bundle (needs Sigstore: NOT RUN here). apps — `node --test` units for `bundle-images`, `scan-gate`, `validate-waivers`, `scan-summary`, `rescan-report`; bash selftests in the existing style; a live CI perturbation job.

**Target Platform**: GitHub Actions (`ubuntu-latest`) for apps; the Hola server image (Linux, amd64/arm64), dashboard and CLI.

**Project Type**: Cross-repo: catalog CI and data (apps); web service + SPA + CLI + release tooling (hola).

**Performance Goals**: Install-time verification adds two `cosign verify-attestation` calls per fresh pull (the signature already costs one); a verified result is reused from the marker on cache hits. Publish adds ≈10 s per image-platform with a warm DB (measured) plus one DB download per job (147 MiB).

**Constraints**: Never weaken an existing signature/provenance check (FR-031). No live scanning on operator hosts (FR-022). Sigstore unreachable here: everything needing it is NOT RUN locally. No publish, dispatch, tag or registry write without owner approval. Public repos: neutral wording.

**Scale/Scope**: 32 apps, 33 catalog versions, 36 references in `artifact-trust.json`, 73 services / 52 distinct images, × up to 2 platforms.

## Grounding: anchors in the code (read 2026-12-22)

**try-hola/hola @ e623696**

| Concern | Anchor |
|---|---|
| Three-state verdict, trust resolution, effective policy | `packages/server/src/services/core/bundle-signature.ts:54` (`SignatureStatus`), `:231` (`buildCosignVerifyCommand`), `:260` (`classifyCosignFailure`), `:315` (`resolveBundleTrust`), `:353` (`resolveEffectiveSignaturePolicy`), `:366` (`describePolicyOrigin`) |
| Identity pin (official root) | `packages/server/src/config/official-trust.ts:15-35` |
| Policy gate on fresh pull and cache hit | `packages/server/src/services/core/bundles.ts:223` (`ensurePulled`), `:272` (cache-hit gate), `:353` (fresh gate), `:454` (`verifySignature`), `:530` (`enforceSignaturePolicy`), `:670-700` (verdict marker), `:36-48` (`BundleInfo.signature`) |
| Shared types | `packages/shared/src/index.ts:1526` (`TrustSource`), `:1532` (`BundleSignatureStatus`), `:1538` (`BundleSignatureRecord`), `:1572` (`DeploymentSignature`), `:2073` (`GetCatalogAppVersionDetailResponse`, `bundleSignature` at `:2081`), `:2727` (`DeploymentDetail`, `signature` field) |
| Verdict surface | `packages/server/src/services/core/signature-surface.ts:105` (`withServedBundleSignature`), `:111` (`toDeploymentSignature`); `server.ts:825-838` (catalog version detail route, regex `/versions/(.+)$`) |
| Draft and release record | `packages/server/src/services/core/draft.ts:94`, `:1060`, `:1155` (client patch strips `bundleSignature`), `:1583`; `deployment.ts:3628` (`attachSignatures`), `:12680` (release `signature`) |
| Catalog index model | `packages/server/src/services/core/catalog.ts:188-219` (raw `versions[]`/`gatedVersions[]`), `:640-670` (`resolveVersionEntry`), `:680-740` (`wellFormedVersions`) |
| Web | `packages/web/src/pages/DeploymentDetail.tsx:776` (`SignatureBadge`); `InstallWizard.tsx:70` (summary step), `:2296` (review copy); `components/ui/signature-labels.ts`; routes `App.tsx:41-46` |
| CLI / SDK | `packages/cli/src/index.ts:281` (`show`), `:608` (`app data push` — the `app` group); `commands/deployments/show.ts:53` (`signatureLines`); `lib/signature-text.ts`; `packages/sdk/src/index.ts:171` (`catalog.versionDetail`), `:249` (`deployments.byId`) |
| Release evidence | `packages/release/src/artifacts/check.ts:13-20` (`RefEvidence`), `:30` (`SIG_TYPES`), `:53-59` (referrers + fallback tag), `:70-75` (`catalogRefs`), `:79-97`; `docs/release/artifact-trust.json` (schemaVersion 1, 36 refs); `docs/release/ledger.json` tasks `05` (G05), `26` (G07); `packages/release/src/workflows/lint.ts` (workflow hardening rules) |
| Platform's own scan policy | `.github/workflows/cli-release.yml:146-210`, `.github/workflows/image-scan.yml`, `.github/trivy-exceptions.yaml`, `docs/DEPENDENCY_AUDIT.md` |
| Docs | `docs/release/ARTIFACT_TRUST.md` (sections Mechanism, Policies, Official versus custom catalogs, Verify by hand) |
| Prior specs | `specs/013-artifact-trust-publishing/` (FR-011–FR-022, clarification 2026-12-20), `specs/017-catalog-qualification/` (FR-001–FR-013) |

**try-hola/apps @ 0e47b17**

| Concern | Anchor |
|---|---|
| Publish job, identity, signing | `.github/workflows/build-and-publish.yml:155-269` (job), `:164-168` (permissions), `:202-234` (publish), `:238-261` (sign + identity self-check), `:263-269` (provenance) |
| Catalog regeneration bot | `build-and-publish.yml:290-373` (`build-catalog`, `contents: write`), `:339-340` (validate before commit) |
| PR validation | `build-and-publish.yml:386-459` (`validate-catalog`), `:437-441` (qualification), `:462-524` (`verify-packages`) |
| Publish script | `bin/push-oci-package.sh:68-69`, `:215-217` (`report` writes `digest=` to `$GITHUB_OUTPUT`) |
| Image parsing | `bin/check-registry.mjs:38` (`PIN_RE`), `:173` (`composeImages`), `:203` (`checkApp`, `image-pins` case); `bin/validate-manifest.mjs:438` (`composeServiceImages`, line-based, misses anchors by design `:428-436`) |
| Qualification | `schemas/qualification.schema.json`, `bin/validate-qualification.mjs:140` (`checkRecord`), `bin/validate-qualification.selftest.sh` |
| Catalog index | `catalog.json` (`apps[].versions[] {version, channel, refs.oci}`), `schemas/catalog.schema.json`, `bin/build-catalog.sh:296` (`oci_repo`) |
| Docs | `docs/publishing-trust.md` |

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Check | Result |
|---|---|---|
| I. Traefik default ingress; pinned images; validator not bypassed | No routing change. The apps side **adds** a digest-pin rule for catalog bundles; Hola's compose validator is untouched. | Pass |
| II. Remote catalog is the single source of truth; per-app metadata from the bundle | Evidence comes from attestations bound to the **bundle digest**, not from `catalog.json`; Hola never reads scan data from the index. The grandfather list is trust-policy data (like `OFFICIAL_TRUST`), not a catalog: it lists digests, carries no app metadata, and can only relax a refusal for bundles that existed before attestations. No fallback app data. | Pass (justified, R9) |
| III. Async deploy lifecycle | Verification runs at bundle pull (catalog version detail / draft creation / promote), where the signature already runs; nothing new runs in `createFromDraft`/`promote`/`rollback` request handling beyond what spec 013 does. A rollback does not re-verify (spec 013 rule). | Pass |
| IV. Real/Mock pairs | Verification lives in `RealBundleService`; the mock returns no record (optional field), exactly like `signature`. No new side-effecting service. | Pass |
| V. Generic primitives | No per-app logic: one pipeline over every bundle, one verifier over every official bundle. | Pass |
| VI. Auth | Not touched. SBOM endpoints use the same authorization as the deployment/catalog reads they extend. | Pass |
| VII. Quality gates | Full gate in both repos; `bin/**` selftests; versions unchanged. | Pass (run at ship) |
| Cross-app capability needs an ADR | None introduced. | Pass |

**Post-design re-check (after Phase 1)**: unchanged. The contracts add optional read-only fields, two read-only endpoints, two CLI subcommands in an existing group, and one refusal code under the existing policy.

## Key design decisions

| # | Decision | Detail |
|---|---|---|
| D1 | Tool | Trivy v0.70.0 checksummed tarball for SBOM (SPDX JSON) and scan; same version as Hola's release gate (R1). |
| D2 | DB snapshot | `mirror.gcr.io/aquasec/trivy-db@sha256:…` resolved once per run, recorded with `UpdatedAt` (R2). |
| D3 | Enumeration | Rendered compose (`docker compose --profile '*' config --no-interpolate --format json`), one module, fail on any non-digest or image-less service (R3). |
| D4 | Platforms | `linux/amd64` and `linux/arm64` where published (R4). |
| D5 | Gate | Pure `scan-gate.mjs` over Trivy JSON; fixable = `Status == "fixed"`; waivers `security/waivers.json`, ≤ 90 days, expired fails everywhere (R5). |
| D6 | Predicates | SBOM: `spdxjson` (`https://spdx.dev/Document`), one per image-platform. Scan: `vuln` (`https://cosign.sigstore.dev/attestation/vuln/v1`) with typed `scanner.result` `scan-summary.v1`, one per bundle. Subject = bundle digest. Signed by the existing `build-and-publish.yml` identity (R6). |
| D7 | SBOM storage | Attestation only; Hola serves only verified copies (R7). |
| D8 | Hola verification | `cosign verify-attestation` with the trust resolved by `resolveBundleTrust`; DSSE subject/predicate checks; coverage vs compose (R8). |
| D9 | Grandfathering | Frozen digest list in `packages/shared`, generated after the apps merge from the artifacts check; never grows (R9). |
| D10 | Policy | Existing effective policy; enforcement only for `official` trust and non-grandfathered bundles; refusal code `SUPPLY_CHAIN_VERIFICATION_FAILED` (R11). |
| D11 | Rescan | Weekly apps workflow, pure reporter, one issue per app, no write permission beyond issues (R12). |
| D12 | Qualification | `security` block written by the existing catalog bot on `main` (R13; OPEN-3). |
| D13 | Upstream signatures | Optional `src/<app>/supply-chain.json`, verified in CI only (R14). |
| D14 | Release evidence | `artifact-trust.json` v2 with per-ref attestation presence + grandfathered flag; ledger tasks 05/26 (R15). |

## Workflow shape (try-hola/apps)

```text
pull_request ──► detect-changes ──► supply-chain-check (per changed package; contents: read)
                                      enumerate → SBOM+scan per image/platform → gate → step summary
              ──► validate-catalog (+ validate-waivers, unit tests, bundle-images agreement selftest)
              ──► supply-chain-perturbation (fixture compose pinning a deliberately outdated image; expects gate FAIL)

push main / dispatch ──► build-and-publish (per package; existing permissions)
                           enumerate → SBOM+scan → gate (fail ⇒ nothing pushed)
                           → push-oci-package.sh (unchanged) → cosign sign (unchanged)
                           → cosign attest --type spdxjson (each image/platform) → cosign attest --type vuln
                           → cosign verify-attestation (exact identity Hola pins) → provenance (unchanged)
                           → upload scan-summary artifact
                     ──► build-catalog (contents: write): download summaries → write qualification/<app>.json#security
                           → validate-qualification + validate-catalog → commit (existing retry loop)

schedule weekly ──► supply-chain-rescan: rescan (read) ──► report (issues: write only)
```

## Release order (both repositories)

1. **try-hola/apps PR merged** (owner approval; merging to `main` runs the workflow). New publishes are scanned, gated and attested. Hola servers that predate this feature ignore attestations, so nothing breaks.
2. **Grandfather list generated** after (1), against the then-current catalog (`bun run --cwd packages/release supply-chain grandfather --catalog <apps>/catalog.json`), committed in the hola PR with the artifacts-check evidence (`artifact-trust.json` v2).
3. **try-hola/hola PR merged**, then the first Hola release containing the verifier. From that release, an official bundle published after (1) without verifiable attestations is refused under the default policy.
4. **Optional backfill** (owner approval, registry writes): a `workflow_dispatch` that scans and attests the grandfathered references' existing digests. Grandfathering only waives the refusal; attested evidence is shown either way.

If (3) were merged before (1), every reference would be grandfathered (the list would be generated from a catalog with no attestations) — safe, but it would grandfather bundles published during the gap. The order above avoids that.

## Questions that need the owner (OPEN — not guessed)

- **OPEN-1 — Release order and approval**: the plan merges the apps change **first** (step 1), unlike spec 017 (hola first). It is safe for older servers, but merging the apps change is itself an owner-approved publish-path change. Confirm the order.
- **OPEN-2 — Backfill**: should the grandfathered references be backfilled with attestations (step 4, registry writes via dispatch), or stay grandfathered until each app's next version? The plan ships without backfill and records it as a blocker/deferred issue.
- **OPEN-3 — Bot commits to `qualification/`** — **RESOLVED 2026-12-22: owner chose the bot commits them; the owner widens the branch-protection exception.** R13 has the catalog regeneration bot commit `qualification/<app>.json#security` on `main`, widening the existing branch-protection exception (spec 013 task 29: "protected main with catalog regeneration exception") from `catalog.json` to `qualification/*.json`. Alternative if declined: keep the per-publish summary only in the attestation and the job artifact, and have the qualification record reference it by bundle digest (no counts in the repo). Needs an owner decision because it changes what the bot may write to a protected branch.
- **OPEN-4 — Existing findings at merge** — **RESOLVED 2026-12-22: owner chose time-boxed waivers (30 days, reason + owner, one tracking issue per app) for every fixable CRITICAL the first scan finds, then image bumps within the window.** the gate applies to the next publish of every app. Some currently pinned images may already carry fixable CRITICAL findings (one sample image measured here had fixable HIGH only); the first PR touching such an app will fail until the image is bumped or waived. Confirm that this is the intended day-one behaviour rather than a one-time grace window.

## Project Structure

### Documentation (this feature)

```text
specs/023-catalog-supply-chain/
├── prompt.md          # the feature prompt, verbatim
├── spec.md, plan.md, research.md, data-model.md, quickstart.md, tasks.md
├── checklists/requirements.md
└── contracts/
    ├── attestations.md        # predicate types, subjects, identities, CI commands, hand verification
    ├── scan-summary.md        # scan-summary.v1 (scanner.result of the vuln predicate) + qualification `security` block
    ├── waivers.md             # security/waivers.json format and rules
    ├── hola-surfaces.md       # shared types, API endpoints, refusal code, CLI commands, web panel
    ├── artifact-trust-v2.md   # packages/release artifacts check output and grandfather command
    └── ci-workflows.md        # apps workflow jobs, permissions, rescan issue contract
```

### Source Code

```text
try-hola/apps
├── .github/workflows/build-and-publish.yml       # + supply-chain-check, perturbation, scan/gate/attest steps, bot writes security block
├── .github/workflows/supply-chain-rescan.yml     # NEW weekly rescan + report
├── bin/lib/bundle-images.mjs                     # NEW rendered-compose enumeration (single source)
├── bin/lib/trivy.sh                              # NEW checksummed install + DB snapshot resolve/download
├── bin/supply-chain-scan.mjs                     # NEW per-bundle SBOM+scan driver → reports + scan-summary.v1
├── bin/scan-gate.mjs                             # NEW pure gate
├── bin/validate-waivers.mjs                      # NEW
├── bin/rescan-report.mjs                         # NEW pure issue planner
├── bin/write-security-summary.mjs                # NEW merge scan summary into qualification/<app>.json (OPEN-3)
├── src/<app>/supply-chain.json                   # NEW optional, per app (US6 upstream identities)
├── bin/*.test.mjs, bin/supply-chain.selftest.sh  # NEW tests + fixtures under bin/fixtures/supply-chain/
├── schemas/waivers.schema.json, schemas/scan-summary.schema.json, schemas/supply-chain.schema.json  # NEW
├── schemas/qualification.schema.json, bin/validate-qualification.mjs   # + security block
├── security/waivers.json                         # NEW (empty list)
└── docs/publishing-trust.md                      # + attestations, waivers, rescan, hand verification

try-hola/hola
├── packages/shared/src/supply-chain.ts                  # NEW types + pure helpers (served form, coverage text)
├── packages/shared/src/supply-chain-grandfathered.ts    # NEW frozen list
├── packages/server/src/services/core/bundle-supply-chain.ts   # NEW pure: command, envelope parse, coverage, record
├── packages/server/src/services/core/bundles.ts          # + verifySupplyChain / enforceSupplyChainPolicy, marker, doc store
├── packages/server/src/services/core/{catalog,draft,deployment,signature-surface}.ts, server.ts  # carry + serve + endpoints
├── packages/sdk/src/index.ts, packages/cli/src/{index.ts,commands/app/inspect.ts,commands/app/sbom.ts,lib/supply-chain-text.ts,commands/deployments/show.ts}
├── packages/web/src/components/SupplyChainPanel.tsx, components/ui/supply-chain-labels.ts, pages/{DeploymentDetail,InstallWizard}.tsx
├── packages/release/src/artifacts/{check.ts,cli.ts}, packages/release/src/supply-chain/{grandfather.ts,cli.ts}, packages/release/package.json (`supply-chain` script)
├── docs/release/ARTIFACT_TRUST.md, docs/release/artifact-trust.json, docs/release/ledger.json, docs/OPERATIONS.md
└── tests under each package's __tests__/ (shared-module tests run in packages/server/src/__tests__/shared/, as today)
```

**Structure Decision**: Two pull requests, one per repository, following the existing package boundaries; no new package. Verification sits next to the signature verifier in the bundle service; the scan pipeline sits next to the publish script in apps `bin/`.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| Grandfather list shipped as code (Principle II adjacency) | A fail-closed record of which official digests predate attestations, which no catalog edit can widen | A catalog-index field is unsigned and could grandfather new bundles; a manifest marker needs every bundle re-versioned |
| Bot commits a second path (`qualification/`) on `main` | The brief puts the counts in the qualification record; counts move with the DB so contributors cannot commit them deterministically | Contributor-committed counts make PR CI flaky; see OPEN-3 for the alternative if the owner declines |
