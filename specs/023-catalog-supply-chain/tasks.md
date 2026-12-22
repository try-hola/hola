# Tasks: Catalog Supply Chain — SBOM Attestations and Vulnerability Scanning

**Input**: `specs/023-catalog-supply-chain/` (plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md)

**Tests**: requested (spec FR-009, SC-002, SC-003 and the brief's acceptance criteria: perturbation tests, and verified / unsigned / unverifiable per attestation type). Test tasks precede implementation in each story.

**Repositories**: tasks tagged **[apps]** change try-hola/apps (worktree `/home/user/apps-wt/023`, paths prefixed `apps:`); tasks tagged **[hola]** change try-hola/hola (worktree `/home/user/hola-wt/023`, unprefixed paths). **NOT RUN** marks a step that needs Sigstore, a publish, a workflow dispatch or a registry write: it is proven in CI or recorded as a blocker, never claimed.

## Format: `[ID] [P?] [Story] [repo] Description`

---

## Phase 1: Setup

- [ ] T001 [hola] [apps] Record a green baseline in both worktrees (hola: `bun install --frozen-lockfile && bun run typecheck && bun run lint && bun run test`; apps: `node bin/validate-manifest.mjs && node bin/validate-catalog.mjs && node bin/validate-qualification.mjs`) and the measurements of research.md (compose rendering, referrer annotations, Trivy SBOM/scan, DB digest, perturbation candidate) in `specs/023-catalog-supply-chain/evidence/measurements-2026-12-22.md`

---

## Phase 2: Foundational (blocking)

- [x] T002 [P] [apps] Write `apps:bin/lib/bundle-images.test.mjs` (`node --test`): rendered-compose JSON fixtures for a two-service bundle, a profile-gated service, a service with an unpinned image, a service with `build:`, a service without `image`, a bare Docker Hub name (normalised to `docker.io/library/…`); each failure names app, service and image (data-model.md PinnedImage.ref, PinnedImage.repository, PinnedImage.platforms)
- [x] T003 [apps] Implement `apps:bin/lib/bundle-images.mjs` per research R3: `docker compose --profile '*' -f <compose> config --no-interpolate --format json`, every service, digest rule `PIN_RE` (same as `apps:bin/check-registry.mjs:38`), platform discovery from the digest's manifest (`linux/amd64`, `linux/arm64`; anonymous registry v2 reads reusing `resolveRef` from `apps:bin/check-registry.mjs:112`), exported pure functions for the test and a CLI (`--app <name> | --compose <file>`, `--json`) (data-model.md PinnedImage.app, PinnedImage.service, PinnedImage.digest, PinnedImage.platforms)
- [x] T004 [P] [apps] Write `apps:bin/lib/trivy.sh` (`install` downloads `trivy_0.70.0_Linux-{64bit,ARM64}.tar.gz` and checks SHA-256 `8b4376d5d6befe5c24d503f10ff136d9e0c49f9127a4279fd110b727929a5aa9` / `2f6bb988b553a1bbac6bdd1ce890f5e412439564e17522b88a4541b4f364fc8d`, fails on mismatch; `db` resolves `mirror.gcr.io/aquasec/trivy-db:2` to a digest once, runs `--download-db-only --db-repository <repo>@<digest>`, prints `{ref, updatedAt}` from `db/metadata.json`; every invocation passes `--skip-version-check`) and `apps:bin/lib/trivy.selftest.sh` (stubbed `curl`/`trivy`: checksum mismatch fails; DB digest resolution failure fails)
- [x] T005 [P] [apps] Write `apps:schemas/scan-summary.schema.json` per `contracts/scan-summary.md` (data-model.md ScanSummary.schema, ScanSummary.bundle, ScanSummary.db, ScanSummary.images, ImageResult.counts, ImageResult.fixable, ImageResult.fixableIds, ImageResult.upstreamSignature, ScanSummary.gate) and `apps:schemas/waivers.schema.json` per `contracts/waivers.md` (data-model.md Waiver.id, Waiver.repository, Waiver.reason, Waiver.owner, Waiver.created, Waiver.expires, Waiver.issue)
- [x] T006 [P] [hola] Create `packages/shared/src/supply-chain.ts` with the types of `contracts/hola-surfaces.md` (data-model.md AttestationVerdict.status reusing `BundleSignatureStatus`, AttestationVerdict.kind, AttestationVerdict.predicateType, SupplyChainImage.coverage, BundleSupplyChainRecord.grandfathered, BundleSupplyChainRecord.required, BundleSupplyChainRecord.summary, DeploymentSupplyChain) and a stub `coerceScanSummary`; add `export * from './supply-chain';` in `packages/shared/src/index.ts` and the optional carrier fields `bundleSupplyChain` on `GetCatalogAppVersionDetailResponse` (`index.ts:2073`) and `supplyChain` on `DeploymentDetail` (`index.ts:2727`)
- [x] T007 [P] [hola] Add the shared constants to `packages/shared/src/supply-chain.ts` — predicate types and their cosign `--type` names (`https://spdx.dev/Document` ↔ `spdxjson`, `https://cosign.sigstore.dev/attestation/vuln/v1` ↔ `vuln`), the scan-summary schema id, and the supported platforms (`linux/amd64`, `linux/arm64`) — so server, release tooling and tests share one spelling (data-model.md AttestationVerdict.predicateType, SupplyChainImage.platforms)

**Checkpoint**: enumeration, tool install, schemas and shared types exist; every story can start.

---

## Phase 3: User Story 1 — Inventory, scan and gate every published bundle (P1) 🎯 MVP (apps)

**Goal**: every publish is enumerated, scanned, gated, attested and recorded. **Independent test**: quickstart A1–A4, A6, B1–B2; C1–C3 in CI.

### Tests

- [x] T008 [P] [US1] [apps] Write `apps:bin/validate-waivers.test.mjs`: one failing fixture per rule of `contracts/waivers.md` (wildcard id, prefix id, tagged repository, wildcard repository, short reason, missing owner, `created` in the future, `expires` > `created` + 90 days, **expired entry**, duplicate `(id, repository)`, extra top-level key) and a passing set; today injected (data-model.md Waiver.expires, Waiver.created)
- [x] T009 [P] [US1] [apps] Write `apps:bin/scan-gate.test.mjs` over Trivy JSON fixtures in `apps:bin/fixtures/supply-chain/reports/`: fixable CRITICAL without waiver → fail naming app/image/platform/id; same with valid waiver → pass with waiver listed; expired waiver → fail; waiver for another repository → fail; HIGH only → pass with warning count; unfixed CRITICAL (`Status: affected`) → pass; findings de-duplicated across result targets
- [x] T010 [P] [US1] [apps] Write `apps:bin/scan-summary.test.mjs`: building a summary from fixture reports yields a document valid against `apps:schemas/scan-summary.schema.json`, one image entry per `(service, platform)`, `fixable ≤ counts`, ids sorted and unique, no advisory text beyond ids (data-model.md ImageResult.counts, ImageResult.fixable, ImageResult.fixableIds)
- [x] T011 [P] [US1] [apps] Write `apps:bin/supply-chain.selftest.sh`: for every `apps:src/*/src/compose.yaml`, the rendered image list (T003) equals `composeImages` (`apps:bin/check-registry.mjs:173`) and every image is digest-pinned; a copied bundle with an anchor-set image fails the agreement check by name
- [x] T012 [P] [US1] [apps] Add the perturbation fixture `apps:bin/fixtures/supply-chain/perturbation/compose.yaml` pinning `docker.io/library/alpine:3.10.0@sha256:ca1c944a4f8486a153024d9965aafbe24f5723c1d5c02f4964c045a16d19dc54` (measured: 3 fixable CRITICAL) and an expired-waiver fixture `apps:bin/fixtures/supply-chain/waivers-expired.json`
- [x] T013 [P] [US1] [apps] Extend `apps:bin/validate-qualification.selftest.sh` with `security`-block cases: valid block passes; image set differing from the rendered compose fails; listed waiver missing from `security/waivers.json` fails; `bundleVersion` behind the package version warns (data-model.md Qualification security block)

### Implementation

- [x] T014 [US1] [apps] Implement `apps:bin/validate-waivers.mjs` (schema via the ajv spawn pattern of `apps:bin/validate-manifest.mjs`, then the rules of `contracts/waivers.md`; UTC today; `--file`, `--today` for tests) and create `apps:security/waivers.json` as `{ "waivers": [] }`
- [x] T015 [US1] [apps] Implement `apps:bin/scan-gate.mjs` (pure `gate(reports, waivers, today)` → `{ result, blocking, warnings, applied }`; fixable = Trivy `Status == "fixed"`; exit 1 on fail with a neutral table) per research R5
- [x] T016 [US1] [apps] Implement `apps:bin/supply-chain-scan.mjs`: for `--app <name>` or `--compose <file>`, enumerate (T003), and per `(image, platform)` run `trivy image --skip-db-update --skip-version-check --platform <p>` twice (`--format spdx-json`, `--format json`), write files under `--out`, run the gate (T015) after `validate-waivers` (T014), and write `scan-summary.json` (schema T005; data-model.md ImageResult.sbomName equals the scanned `ref`, ScanSummary.scanner, ScanSummary.scannedAt) plus the `vuln` predicate file (`scanner.uri/version`, `scanner.db.uri/version`, `scanner.result`, `metadata.scanStartedOn/FinishedOn`) per `contracts/attestations.md`; exit non-zero on gate failure before anything else happens (data-model.md ScanSummary.bundle, ScanSummary.db, ScanSummary.waivers, ScanSummary.gate)
- [x] T017 [US1] [apps] Run `node bin/supply-chain-scan.mjs --app dozzle` and `--compose bin/fixtures/supply-chain/perturbation/compose.yaml` live here (Trivy via `mirror.gcr.io/aquasec/trivy:0.70.0` with the proxy CA, DB from `mirror.gcr.io`); record both results (pass with HIGH warning; gate failure naming CRITICAL ids) in `specs/023-catalog-supply-chain/evidence/scan-runs-2026-12-22.md`
- [x] T018 [US1] [apps] Add jobs `supply-chain-check` (PR, changed packages, `contents: read`) and `supply-chain-perturbation` (PR on `bin/**`, `security/**`, `schemas/**`, the workflow; asserts T012 fails the gate and the expired waiver fails `validate-waivers`) to `apps:.github/workflows/build-and-publish.yml` per `contracts/ci-workflows.md`; add `security/**` to both path filters; job summary table severity × total × fixable
- [x] T019 [US1] [apps] Extend the `validate-catalog` job in `apps:.github/workflows/build-and-publish.yml` with `node bin/validate-waivers.mjs`, `node --test bin/lib/bundle-images.test.mjs bin/validate-waivers.test.mjs bin/scan-gate.test.mjs bin/scan-summary.test.mjs`, `bash bin/supply-chain.selftest.sh`, `bash bin/lib/trivy.selftest.sh`
- [x] T020 [US1] [apps] In the `build-and-publish` job of `apps:.github/workflows/build-and-publish.yml`: before `Publish loose-layer package` (`:202`) add Trivy install + DB snapshot + `supply-chain-scan.mjs` (gate failure ⇒ job fails, nothing pushed); after `Sign the bundle digest` (`:238-261`) add `cosign attest --type spdxjson` per SBOM and `cosign attest --type vuln`, then a `cosign verify-attestation` self-check with the exact identity / pre-release pattern already computed in the sign step, asserting the envelope count and subject digest (`contracts/attestations.md` steps 3–5); run the same scan/gate/attest steps on the identical-bytes path (`push-oci-package.sh` reports the existing digest), keep the existing sign, self-check and provenance steps byte-for-byte unchanged, and upload `scan-summary-<package>` with `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2` (the pin Hola already uses); permissions unchanged. **NOT RUN** here (Sigstore)
- [x] T021 [US1] [apps] Add a CI-only step (in `build-and-publish`, before relying on the Trivy pin) that verifies `trivy_0.70.0_checksums.txt` with `cosign verify-blob` against its published Sigstore bundle and the release workflow identity, and that the pinned SHA-256 values appear in it. **NOT RUN** here
- [x] T022 [US1] [apps] Extend `apps:schemas/qualification.schema.json` with the optional `security` block and `apps:bin/validate-qualification.mjs` (`checkRecord`, `:140`) with the three checks of `contracts/scan-summary.md` § Qualification record (data-model.md Qualification security block)
- [x] T023 [US1] [apps] In the `build-catalog` job of `apps:.github/workflows/build-and-publish.yml` (`:290-373`): download `scan-summary-*` artifacts (`actions/download-artifact` pinned by full SHA, version in a comment), write `qualification/<app>.json#security` with a new `apps:bin/write-security-summary.mjs` (pure merge + atomic write; `--dry-run` for the selftest), run `node bin/validate-qualification.mjs` before the commit, and stage `qualification/*.json` alongside `catalog.json` in the existing retry loop (OPEN-3 resolved 2026-12-22: the bot commits the full `security` block)
- [x] T070 [US1] [apps] Day-one findings (OPEN-4, owner decision 2026-12-22): run the pinned scan over every current bundle's images; for each fixable CRITICAL found, add a `security/waivers.json` entry (reason, owner `pofallon`, `created` today, `expires` = created + 30 days, `issue` link) and record the list per app in the PR body, so the gate passes on day one. Filing one tracking issue per affected app (duplicate search first) is done by the parent after the PR is reviewed.
- [x] T024 [US1] [apps] Update `apps:docs/publishing-trust.md`: new sections "SBOM and scan attestations" (what is and is not attested, predicate types, identity), "Verify an attestation by hand" (commands from `contracts/attestations.md`), "Vulnerability gate and waivers" (`contracts/waivers.md`), "Weekly rescan"; keep `apps:bin/check-docs.mjs` green

**Checkpoint**: a PR shows the scan and gate; a publish (CI) attests and records.

---

## Phase 4: User Story 2 — Hola verifies attestations at install (P1) (hola)

**Goal**: verified / unsigned / unverifiable per type, refused under `required` for non-grandfathered official bundles. **Independent test**: quickstart D1–D2; E1 in CI.

### Tests

- [x] T025 [P] [US2] [hola] Record fixture DSSE envelopes in `packages/server/src/__tests__/bundles/fixtures/supply-chain/`: a valid SPDX statement per `(image, platform)` of a two-service compose, a valid vuln statement with a `scan-summary.v1` result, a statement for another subject digest, a wrong predicate type, a malformed summary, and cosign stderr samples for "no matching attestations", registry trouble and command-not-found (synthetic payloads; no real signatures are needed because cosign's own verification is stubbed at the runner)
- [x] T026 [P] [US2] [hola] Write `packages/server/src/__tests__/bundles/supply-chain-pure.test.ts` for `bundle-supply-chain.ts`: command building per kind with exact identity and pre-release pattern (shell-escaped, `DOCKER_CONFIG` prefix, output redirected to the given file); envelope parsing (subject digest match, predicate type, base64 payload); SBOM matching by document `name` + CONTAINER purl `arch`; coverage gap → `unsigned` naming the image; scan summary digest mismatch → `unsigned`; malformed summary → `unsigned`; `classifyCosignFailure` maps the no-attestation text to `unsigned` and keeps registry/command-missing as `unverifiable` (data-model.md AttestationVerdict.status, SupplyChainImage.coverage)
- [x] T027 [P] [US2] [hola] Write `packages/server/src/__tests__/bundles/supply-chain-policy.test.ts` with a stubbed `CommandRunner` (pattern of `signature-policy-default.test.ts` / `signature-trust-sources.test.ts`): for each kind (`sbom`, `scan`) × outcome (`verified`, `unsigned`-missing, `unsigned`-foreign-identity, `unsigned`-coverage-gap, `unverifiable`) × policy (`required`, `optional`, `none`, and unset-default) × source (official, official-grandfathered, custom with operator trust, custom without trust, install-by-ref): `required`+official+not-grandfathered+not-verified throws `SUPPLY_CHAIN_VERIFICATION_FAILED` with both kinds' status and the policy-origin text; `optional` installs with the record non-verified; grandfathered installs with `grandfathered: true` and still shows verified attestations when present; custom/by-ref never refused; `none` checks nothing (data-model.md BundleSupplyChainRecord.required, BundleSupplyChainRecord.grandfathered)
- [x] T028 [P] [US2] [hola] Write `packages/server/src/__tests__/bundles/supply-chain-cache.test.ts`: verified result reused on a cache hit only with the same digest and trust fingerprint (`fromCache: true`); a changed fingerprint or digest re-verifies; a non-verified result is never persisted; the policy is still evaluated on the cache hit (`bundles.ts:272`); verified documents land under `<HOLA_DATA_DIR>/supply-chain/<hex>/` atomically and survive bundle-cache eviction (data-model.md VerdictMarker, VerifiedDocumentStore)
- [x] T029 [P] [US2] [hola] Write `packages/server/src/__tests__/shared/supply-chain-grandfathered.test.ts` (shared code is tested from the server suite, which the default gate runs; there is no shared test runner): every entry in `OFFICIAL_NAMESPACE`, digest-shaped, unique by `ref`; the SHA-256 of the serialized list equals the pinned value (the list never changes after it is first committed) (data-model.md GrandfatherEntry)
- [x] T030 [P] [US2] [hola] Extend the existing guards to the new record: the forged-patch case in `packages/server/src/__tests__/deployments/deployment-signature.test.ts:185` (a client patch carrying `bundleSupplyChain` is stripped like `bundleSignature`, `draft.ts:1155`); `packages/server/src/__tests__/deployments/trust-fingerprint-exposure.test.ts` and `packages/server/src/__tests__/auth/secret-read-sweep.test.ts` (no served surface carries `supplyChain.trustFingerprint`)

### Implementation

- [x] T031 [US2] [hola] Implement `packages/server/src/services/core/bundle-supply-chain.ts` (pure): `buildCosignVerifyAttestationCommand(pinnedRef, trust, kind, outFile, {dockerConfigDir})` mirroring `buildCosignVerifyCommand` (`bundle-signature.ts:231`); `parseAttestationEnvelopes(text, digest, predicateType)`; `composeImages(yamlText)` over every service with the `yaml` package; `matchSboms`, `evaluateCoverage`, `buildSupplyChainRecord` (data-model.md BundleSupplyChainRecord.images, SupplyChainImage.sbomAvailable); `describeSupplyChainRefusal`; extend `classifyCosignFailure` (`bundle-signature.ts:250`, `NO_TRUSTED_SIGNATURE`) with cosign's no-matching-attestation messages (data-model.md AttestationVerdict.reason, SupplyChainImage.platforms)
- [x] T032 [US2] [hola] Implement `coerceScanSummary` in `packages/shared/src/supply-chain.ts` (narrow coercer: drops the whole summary on any violation of `contracts/scan-summary.md`; house style of `coerceCatalogQualification`) with cases in `packages/server/src/__tests__/shared/supply-chain-coerce.test.ts` (valid summary kept; each violation — fixable > count, missing image field, wrong schema id, extra advisory text — drops it)
- [x] T033 [US2] [hola] In `packages/server/src/services/core/bundles.ts`: add `supplyChain?: BundleSupplyChainRecord` to `BundleInfo` (`:36-48`); add `verifySupplyChain(req)` (runs both kinds with the trust from `resolveTrust`, `:660`, output to a private temp dir removed in `finally`, credentials via `DOCKER_CONFIG` as in `verifySignature`, `:454`) and `enforceSupplyChainPolicy(args)` called after `enforceSignaturePolicy` on BOTH the cache-hit (`:272`) and fresh (`:353`) paths, using `resolveEffectiveSignaturePolicy` (`bundle-signature.ts:353`), the grandfather list and `describePolicyOrigin` (`:366`); throw `BundleError('SUPPLY_CHAIN_VERIFICATION_FAILED', …)` per `contracts/hola-surfaces.md` § Refusal and remove the pulled dir as the signature refusal does; warn under `optional`; `.supply-chain-verdict.json` marker read/write/clear mirroring `:670-700`; write verified documents to the `VerifiedDocumentStore` under `getHolaDataDir()` (`config/paths.ts:6`); the existing `signature-*.test.ts` and `deployment-signature.test.ts` suites stay unchanged and green (FR-031: no weakening of the signature gate); only `verified` results populate BundleSupplyChainRecord.summary and the store (data-model.md BundleSupplyChainRecord.sbom, BundleSupplyChainRecord.scan, BundleSupplyChainRecord.policySource, BundleSupplyChainRecord.summary, BundleSupplyChainRecord.trustSource, BundleSupplyChainRecord.digest, BundleSupplyChainRecord.checkedAt) (data-model.md BundleSupplyChainRecord.policy, BundleSupplyChainRecord.fromCache, VerdictMarker)
- [x] T034 [US2] [hola] Make `SUPPLY_CHAIN_VERIFICATION_FAILED` reach the operator exactly as `SIGNATURE_VERIFICATION_FAILED` does (both are `BundleError` codes raised in `bundles.ts`; no other mapping exists today): extend `packages/server/src/__tests__/drafts/bundle-failure-surfaces.test.ts` so the refusal message and details surface through draft creation and the catalog version detail route, and the web install wizard shows the server's message
- [x] T035 [US2] [hola] Implement `packages/release/src/supply-chain/grandfather.ts` and `packages/release/src/supply-chain/cli.ts` (`supply-chain grandfather --catalog <file>`), add the `"supply-chain": "bun src/supply-chain/cli.ts"` script to `packages/release/package.json` beside `artifacts` (per `contracts/artifact-trust-v2.md`); unit-test the selection with a stubbed fetch in `packages/release/src/__tests__/supply-chain-grandfather.test.ts`
- [ ] T036 [US2] [hola] Generate and commit `packages/shared/src/supply-chain-grandfathered.ts` and pin its hash in T029 — **only after the apps PR is merged (release order step 2, OPEN-1)**; until then the hola branch carries the generator output against the current catalog as a provisional list, and the hola PR is not merged before it is regenerated after the apps merge and its pinned hash (T029) updated in the same commit; the freeze applies from the first Hola release that ships it. The pending regeneration is a ledger blocker (T056)
- [x] T037 [US2] [hola] Write the Docker-gated `packages/server/src/__tests__/integration/supply-chain.it.ts` (`describe.skipIf(!dockerOk)`): real cosign 3.1.6 in the server image verifies both kinds for a real attested pre-release bundle; a wrong identity yields `unsigned`; confirm the final `verify-attestation` flag set (research R8). **NOT RUN** here (Sigstore); record as a blocker until CI runs it

**Checkpoint**: an official bundle without verifiable attestations is refused under `required`, warned under `optional`; grandfathered and custom sources behave per spec.

---

## Phase 5: User Story 3 — Operators see the evidence (P2) (hola)

**Goal**: one vocabulary across API, CLI and dashboard; SBOM download from verified attestations only. **Independent test**: quickstart D4, F.

### Tests

- [x] T038 [P] [US3] [hola] Write `packages/server/src/__tests__/deployments/deployment-supply-chain.test.ts`: the record travels pull → draft (`draft.ts:1060`, `:1583`) → release (`deployment.ts:12680`) → `DeploymentDetail.supplyChain`; rollback shows the target release's record; pre-feature releases serve `not-recorded`; `trustFingerprint` never served; `trustChanged` computed like the signature; `uncoveredImages` lists an image introduced by a compose override (data-model.md DeploymentSupplyChain)
- [x] T039 [P] [US3] [hola] Write `packages/server/src/__tests__/supply-chain-sbom-route.test.ts`: catalog and deployment SBOM endpoints return `application/spdx+json` bytes from the store for a verified, covered image/platform; 404 `SBOM_NOT_AVAILABLE` for non-verified, uncovered or grandfathered-without-attestation; the catalog SBOM route is matched before `/versions/(.+)$` (`server.ts:825`); deployment SBOM read uses the deployment-detail authorization
- [x] T040 [P] [US3] [hola] Write `packages/cli/src/__tests__/supply-chain.test.ts`: `hola show` text block for verified / not verified / could not be checked / grandfathered / not recorded / uncovered image; `--json` carries `supplyChain`; `hola app inspect` text and `--json`; `hola app sbom` writes the served bytes and exits 1 with the server reason; the word "verified" appears only for verified verdicts
- [x] T041 [P] [US3] [hola] Write `packages/web/src/__tests__/components/SupplyChainPanel.test.tsx`: every state of `contracts/hola-surfaces.md` § Dashboard; counts only when `summary` is present; `unverifiable` not styled as an error; download links only for covered images; keyboard disclosure

### Implementation

- [x] T042 [US3] [hola] Carry the record: `packages/server/src/services/core/catalog.ts:811-813` adds `bundleSupplyChain` beside `bundleSignature`; `draft.ts:94`, `:919`, `:1060`, `:1155` (strip), `:1465`, `:1546`, `:1583`; `deployment.ts:12680` (`supplyChain` on the release record) and the detail projection beside `attachSignatures` (`:3628`)
- [x] T043 [US3] [hola] Add `withServedBundleSupplyChain` and `toDeploymentSupplyChain` (data-model.md BundleSupplyChainRecord.trustFingerprint never served, SupplyChainImage.sbomAvailable only for verified covered images; fingerprint stripped, `trustChanged`, `uncoveredImages` from the deployed compose) to `packages/server/src/services/core/signature-surface.ts`; apply in `server.ts:838` and the deployment detail handler
- [x] T044 [US3] [hola] Add the two SBOM endpoints to `packages/server/src/server.ts` per `contracts/hola-surfaces.md` § API (catalog route registered before `:825`), reading only from the `VerifiedDocumentStore`
- [x] T045 [P] [US3] [hola] Add `catalog.versionSbom` and `deployments.sbom` to `packages/sdk/src/index.ts` (`:171`, `:249`) and the API path helpers they use
- [x] T046 [US3] [hola] Add `packages/cli/src/lib/supply-chain-text.ts` (one label module, shared wording with the web labels), the supply-chain block in `packages/cli/src/commands/deployments/show.ts` after `signatureLines` (`:53`), and the new `packages/cli/src/commands/app/inspect.ts` and `packages/cli/src/commands/app/sbom.ts`, registered in the `app` group of `packages/cli/src/index.ts` (`:608`) with examples
- [x] T047 [US3] [hola] Add `packages/web/src/components/ui/supply-chain-labels.ts` and `packages/web/src/components/SupplyChainPanel.tsx`; render it next to `SignatureBadge` in `packages/web/src/pages/DeploymentDetail.tsx` (`:776`) and in the Summary step of `packages/web/src/pages/InstallWizard.tsx` (`:70`, `:2296`) from the draft's `bundleSupplyChain`; no new route
- [ ] T048 [US3] [hola] Capture screenshots (verified, not verified, grandfathered; install review and deployment detail) with a stubbed bundle service for the PR description; store under `specs/023-catalog-supply-chain/evidence/screenshots/`

**Checkpoint**: API, CLI and dashboard agree for the same release.

---

## Phase 6: User Story 4 — Weekly rescan reports, never unpublishes (P2) (apps)

**Goal**: one tracking issue per app, kept current. **Independent test**: quickstart A5; static permission check.

- [x] T049 [P] [US4] [apps] Write `apps:bin/rescan-report.test.mjs`: fixture reports + waivers + issue lists → `create` (new unwaived fixable CRITICAL/HIGH), `update` (existing open issue, body replaced), `close` (clean), `reopen` (closed issue, finding returns), no action (waived-only or unfixed-only); title/label exact; body neutral (counts, ids, versions, digests, DB snapshot; fixed footer sentence) (data-model.md RescanReport)
- [x] T050 [US4] [apps] Implement `apps:bin/rescan-report.mjs` (pure planner + `--apply` mode that only prints `gh api` invocations for the workflow to run)
- [x] T051 [US4] [apps] Add `apps:.github/workflows/supply-chain-rescan.yml` per `contracts/ci-workflows.md` (`permissions: {}`; `rescan`: `contents: read`, `packages: read`, catalog refs from `versions[]` + `gatedVersions[]`, anonymous `oras pull`, enumerate, scan with one DB snapshot, `validate-waivers`; `report`: `issues: write` only); pinned actions only; cron `37 3 * * 1`. Dispatching it is **NOT RUN** (owner approval)
- [x] T052 [US4] [apps] Add `node --test bin/rescan-report.test.mjs` to `validate-catalog` and a static check (in `apps:bin/supply-chain.selftest.sh`) that `supply-chain-rescan.yml` grants no `packages: write`, `id-token`, `attestations` or `contents: write`

---

## Phase 7: User Story 5 — Release evidence and ledger (P2) (hola)

**Goal**: coverage per reference, grandfathered listed, G05/G07 mapped. **Independent test**: quickstart D3, E2.

- [x] T053 [P] [US5] [hola] Extend `packages/release/src/__tests__/artifacts.test.ts`: referrers 200 and fallback-tag paths; each predicate-type combination counted; `grandfathered` from the shared list; summary `coverage` math including `"n/a"`; schemaVersion 2; output never contains "verified" (data-model.md ArtifactTrust v2)
- [x] T054 [US5] [hola] Implement v2 in `packages/release/src/artifacts/check.ts` (`RefEvidence` `:13-20`, predicate counting beside `SIG_TYPES` `:30`, read the fallback-tag index body already fetched at `:59`, summary `:94`) and `packages/release/src/artifacts/cli.ts`
- [x] T055 [US5] [hola] Run the artifacts check live and anonymously here (`bun run --cwd packages/release artifacts check --catalog /home/user/apps-wt/023/catalog.json`), commit `docs/release/artifact-trust.json` v2 (expected now: 0 SBOM/scan attestations, every reference grandfathered-candidate); rerun after the apps merge (**blocked** until then)
- [x] T056 [US5] [hola] Add evidence entries and blockers to tasks `05` (G05) and `26` (G07) in `docs/release/ledger.json` (hermetic gates, live scan runs, artifacts check; blockers: attestation in CI, verify-attestation against Sigstore, the hola integration test, apps merge, grandfather regeneration, optional backfill, rescan dispatch, branch-protection change for OPEN-3) and re-render with `bun run --cwd packages/release ledger render`; `bun run --cwd packages/release ledger check` passes
- [x] T057 [US5] [hola] Update `docs/release/ARTIFACT_TRUST.md`: new section "Catalog supply-chain attestations" (what is attested, predicate types, identity, grandfathering rule and list location, policy behaviour per source, hand verification, what is not attested), and the table of signed artifacts; mention `hola app inspect`/`hola app sbom` in `docs/OPERATIONS.md`; `bun run --cwd packages/release docs check` passes (every documented `hola` command registered)
- [x] T058 [US5] [hola] If `docs/launch/claims.json` (spec 019) gains any statement about SBOMs or scanning, back it with ledger task 05/26 and re-render `docs/launch/CLAIMS.md`; otherwise record "no launch claim added" in the evidence file (G11)

---

## Phase 8: User Story 6 — Upstream image signatures, optional (P3) (apps)

- [x] T059 [P] [US6] [apps] Write `apps:schemas/supply-chain.schema.json` (data-model.md UpstreamSignatureDeclaration: exactly one of identity / identityRegexp; anchored regexp, no top-level `|`; issuer required) and validator cases in `apps:bin/supply-chain.selftest.sh` (declared repository not pinned by the bundle fails; unanchored pattern fails)
- [x] T060 [US6] [apps] In `apps:bin/supply-chain-scan.mjs`, when `src/<app>/supply-chain.json` declares a repository, run `cosign verify` for the pinned digest with that identity/issuer (stubbable command), record `verified` / `failed` (fail the run) / `not-declared` in `ImageResult.upstreamSignature`; unit cases with a stubbed runner in `apps:bin/scan-summary.test.mjs`. Live verification **NOT RUN** here (Sigstore). Declare no publisher identity in this feature unless CI proves it

---

## Phase 9: Polish & cross-cutting

- [x] T061 [P] [hola] Run Hola's workflow lint against the changed apps workflows (`bun run --cwd packages/release workflows /home/user/apps-wt/023/.github/workflows --id-token build-and-publish.yml`; `packages/release/src/workflows/cli.ts`) and fix every finding (pins, permissions, no `${{ }}` in `run:`, `id-token` only in the publish workflow)
- [x] T062 [apps] Run every apps harness: `for t in bin/*.selftest.sh bin/lib/*.selftest.sh; do bash "$t" || echo "FAIL $t"; done`, `node --test bin/*.test.mjs bin/lib/*.test.mjs`, `npm run format:check`, all validators
- [x] T063 [hola] Full gate: `bun run typecheck && bun run lint && bun run typecheck && bun run test && bun run build && bun audit` (typecheck re-run after lint auto-fix, constitution VII); `for t in $(find bin -name '*.selftest.sh'); do bash "$t" || echo "FAIL $t"; done`
- [x] T064 [hola] Walk `specs/023-catalog-supply-chain/quickstart.md` A–F; record each step as passed, NOT RUN (with the blocker) or failed in `specs/023-catalog-supply-chain/evidence/quickstart-run.md`

---

## Phase 10: Deferred work → GitHub issues (after a duplicate search)

Each item below is filed only after `gh api 'search/issues?q=repo:try-hola/<repo>+<keywords>+in:title,body'` finds no open or closed duplicate; an existing issue is linked instead of a new one. Wording neutral; no secrets. Record every search and outcome in `specs/023-catalog-supply-chain/evidence/deferred-issues.md`.

- [x] T065 [hola] File or link: "Backfill SBOM and scan attestations for grandfathered catalog bundles" (try-hola/apps; OPEN-2; needs owner-approved dispatch)
- [x] T066 [hola] File or link: "Host-wide supply-chain summary on the dashboard" (try-hola/hola; mirrors spec 013's deferred host summary)
- [x] T067 [hola] File or link: "Declare and verify upstream signing identities for publishers that sign their images" (try-hola/apps; US6 follow-up per publisher, only where documented)
- [x] T068 [hola] File or link: "Measure SBOM attestation size limits on the largest bundles (transparency log / registry)" (try-hola/apps; research R8 and the spec's "Large SBOMs" edge case) — only if CI shows a limit is approached
- [x] T069 [hola] File or link any blocker that remains open at PR time (Sigstore-dependent tests, grandfather regeneration after the apps merge, OPEN-3 branch-protection change) so none survives only as prose

---

## Dependencies & execution order

- Phase 2 blocks everything. T003 blocks T011, T016, T051; T005 blocks T010, T016, T022; T006 blocks every hola story.
- **US1 (apps)** and **US2 (hola)** can run in parallel after Phase 2. US2's T036 waits for the apps merge (release order step 2). US2's T037 waits for a real attested bundle (US1 in CI).
- **US3** depends on US2 (the record must exist). **US4** depends on T003/T014/T016 only. **US5** depends on T035 (shared list) and, for the final evidence, the apps merge. **US6** depends on T016.
- Release order (plan.md): apps PR (US1, US4, US6) merges first → T036, T055 rerun → hola PR (US2, US3, US5) merges.

## Parallel examples

- After Phase 2: T008, T009, T010, T011, T012, T013 (apps tests) alongside T025–T030 (hola tests).
- US3: T038, T039, T040, T041 together; then T045 alongside T042–T044.

## Implementation strategy

MVP = US1 + US2 (evidence produced and enforced). Then US3 (visible), US4 (rescan), US5 (evidence), US6 (optional). Every NOT RUN item stays a ledger blocker until CI proves it.

## Task count

69 tasks: **hola 41** (T001 shared, T006, T007, T025–T048, T053–T058, T061, T063–T069), **apps 29** (T001 shared, T002–T005, T008–T024, T049–T052, T059, T060, T062). T001 touches both.
