# Research: Catalog Supply Chain — SBOM Attestations and Vulnerability Scanning

**Feature**: `023-catalog-supply-chain` | **Date**: 2026-12-22 | **Spec**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

Every decision below was taken against the code at try-hola/hola `e623696` and try-hola/apps `0e47b17`. "Measured" means it was run in the authoring container on 2026-12-22. "NOT RUN" means it needs Sigstore (`tuf-repo-cdn.sigstore.dev`, Fulcio, Rekor) or a registry write, which this container blocks or the brief forbids; those are proven in CI or by fixtures, never claimed here.

## Measurements (2026-12-22)

| What | Result |
|---|---|
| Compose enumeration | `docker compose --profile '*' -f src/<app>/src/compose.yaml config --no-interpolate --format json` renders all 32 bundles; 73 services, every one with an `image`, all `tag@sha256:<64 hex>`; 52 distinct references; no `build:`; no interpolation in an `image` field. |
| Existing referrers on a bundle | `ghcr.io/try-hola/actual-budget@sha256:482de9e0…` referrers fallback tag `sha256-482de9e0…` (anonymous): four `application/vnd.dev.sigstore.bundle.v0.3+json` manifests annotated `dev.sigstore.bundle.predicateType` = `https://sigstore.dev/cosign/sign/v1` (×2) and `https://slsa.dev/provenance/v1` (×2). Re-signs add entries; they do not replace. GHCR's referrers API answers 404 (`docs/release/artifact-trust.json`), so the fallback tag is the read path. |
| SBOM generation | `trivy 0.70.0` (`mirror.gcr.io/aquasec/trivy@sha256:be1190af…`) `image --platform linux/arm64 --format spdx-json` on a catalog image (`ghcr.io/amir20/dozzle:v11.4.3@sha256:244f218c…`): SPDX-2.3, 104 packages, 188 KB. Document `name` = the exact `repo:tag@sha256:<index digest>` scanned; the `CONTAINER` package carries purl `pkg:oci/<name>@sha256:<index digest>?arch=arm64&repository_url=…`. |
| Vulnerability scan | Same image, `--platform linux/amd64 --format json`: `SchemaVersion 2`, `Trivy.Version 0.70.0`; findings carry `Severity`, `Status` (`fixed` / `affected` / …) and `FixedVersion`. About 10 s with a warm DB. |
| DB snapshot pin | `--db-repository mirror.gcr.io/aquasec/trivy-db@sha256:73b54578…` with `--download-db-only` works (147 MiB); `db/metadata.json` gives `UpdatedAt` 2026-12-22T19:13:42Z. `ghcr.io/aquasecurity/trivy-db:2` also resolves anonymously (`sha256:b99196f2…`, different build). |
| Perturbation candidate | `docker.io/library/alpine:3.10.0@sha256:ca1c944a4f8486a153024d9965aafbe24f5723c1d5c02f4964c045a16d19dc54` (an end-of-life base image, pulled through `mirror.gcr.io`), `linux/amd64`, same DB snapshot: 3 CRITICAL, 9 HIGH, 14 MEDIUM, 4 LOW findings, all `Status: fixed`. A gate over it must fail. |
| Tool pins | Hola's release scan uses `aquasecurity/trivy-action@ed142fd0…` (v0.36.0), whose `action.yaml` defaults Trivy to `v0.70.0`. `trivy_0.70.0_checksums.txt` (GitHub release, read over HTTPS): `Linux-64bit.tar.gz` `8b4376d5d6befe5c24d503f10ff136d9e0c49f9127a4279fd110b727929a5aa9`, `Linux-ARM64.tar.gz` `2f6bb988b553a1bbac6bdd1ce890f5e412439564e17522b88a4541b4f364fc8d`. The checksum file's own Sigstore signature was **NOT RUN** here. |
| Blocked here | Sigstore (any `cosign sign/attest/verify*`), `check.trivy.dev` (Trivy's version check; use `--skip-version-check`), `lscr.io`. |

## R1 — One pinned tool produces both the SBOM and the scan

- **Decision**: Trivy **v0.70.0**, installed as a release tarball verified against the checksums above (not through `trivy-action`), on both GitHub runners and the local dev path. `trivy image --format spdx-json` produces the SBOM; `trivy image --format json` produces the scan, against the same image digest, platform, Trivy version and DB snapshot, in the same job. The checksum file's Sigstore signature is verified once in CI with `cosign verify-blob` before the value is relied on (task in tasks.md).
- **Rationale**: One pin instead of two. It is the version Hola's own release gate already runs (spec 013 FR-031), so "fixable" means the same thing in both repositories. Two runs over the same digest give the same package set, because both read the same layers through the same analyzers.
- **Alternatives**: Syft (SBOM) + Grype or Trivy (scan): a second tool to pin and a second package model. `trivy sbom` over the generated SBOM: loses detail the image analyzers have (layer attribution, some language ecosystems). `trivy-action`: a composite action that installs Trivy through a further action and a tag; a checksummed binary is narrower and identical on every runner.

## R2 — Vulnerability database snapshot

- **Decision**: Each run resolves `mirror.gcr.io/aquasec/trivy-db:2` to a digest once, downloads it with `--db-repository mirror.gcr.io/aquasec/trivy-db@sha256:<digest> --download-db-only`, and runs every scan with `--skip-db-update --skip-version-check` against that cache. The scan summary records `db.uri` = the digest reference and `db.version` = `UpdatedAt` from `db/metadata.json`. A run that cannot resolve or download the DB fails.
- **Rationale**: Measured to work. A digest makes the result reproducible: anyone can re-run the scan against the same snapshot. One resolution per run means every image in a run was judged by the same snapshot. `mirror.gcr.io` is Trivy's own default first repository and avoids GHCR's pull throttling of the DB.
- **Alternatives**: Floating `:2` tag per scan (non-reproducible, images in one run could see different snapshots). Committing a DB digest to the repo (stale within a day; the gate would miss new fixes).

## R3 — Enumerating the pinned images

- **Decision**: The authoritative list comes from the **rendered** compose: `docker compose --profile '*' -f <compose> config --no-interpolate --format json`, every service, profile-gated ones included. A service without `image`, an image without `@sha256:<64 hex>`, or a `build:` key fails the run, naming app, service and image. One module, `bin/lib/bundle-images.mjs`, owns this and is used by the PR validator, the publish job, the rescan and the gate (FR-002). The existing line-based parsers (`bin/check-registry.mjs:173` `composeImages`, `bin/validate-manifest.mjs:438` `composeServiceImages`) stay for their current checks; a selftest asserts that the rendered list and `composeImages` agree for every bundle, so a compose shape the line parser cannot see fails loudly instead of leaving an image unscanned.
- **Rationale**: The line parser documents that an image set through an anchor "simply doesn't appear" (`validate-manifest.mjs:428-436`); for a security inventory that silent miss is the failure mode to rule out. Measured: rendering works for all 32 bundles and yields exactly the 73 services.
- **Alternatives**: A YAML dependency in the apps tooling (the repo has none besides prettier). The line parser alone (silent misses).

## R4 — Platforms

- **Decision**: For each pinned digest, read its manifest. An index is covered for each of `linux/amd64` and `linux/arm64` it lists; a single-platform manifest is covered on its own platform. Each `(image, platform)` gets one SBOM and one scan (`--platform`). Other platforms are not scanned. The gate applies to every covered platform.
- **Rationale**: Hola supports both architectures (spec 017 `architecture` case); an arm64 operator must not be shown amd64 evidence. Measured: `--platform linux/arm64` yields an SBOM whose container purl says `arch=arm64`.

## R5 — Gate and waivers

- **Decision**: Waivers live in `security/waivers.json` (try-hola/apps), schema `schemas/waivers.schema.json`. Entry: `id` (`CVE-…` or `GHSA-…`, exact), `repository` (image repository, no tag, no wildcard), `reason`, `owner` (GitHub handle), `created` and `expires` (`YYYY-MM-DD`, `expires` ≤ `created` + 90 days), optional `issue` URL. `bin/validate-waivers.mjs` rejects wildcards, duplicates, an expiry past the limit, and any entry with `expires` earlier than today (UTC); it runs in every workflow that reads the file. `bin/scan-gate.mjs` is a pure function over Trivy JSON reports plus the waivers: a finding is **fixable** when `Status == "fixed"` (Trivy's own field, as `--ignore-unfixed` uses it); the gate fails on any fixable CRITICAL whose `(id, repository)` has no valid waiver, and warns on HIGH.
- **Rationale**: Owner defaults. Computing the gate ourselves, instead of handing Trivy an ignore file, makes "expired waiver fails CI even when the advisory is gone" true (Trivy just stops honouring an expired entry) and makes the gate testable hermetically against fixture reports. The 90-day limit and the reason/owner/expiry fields mirror Hola's own `.github/trivy-exceptions.yaml` (`docs/DEPENDENCY_AUDIT.md`, "Container images").
- **Alternatives**: `.trivyignore.yaml` (expiry semantics are Trivy's, cannot fail on a stale entry). Per-app waiver files (more places to review; a repository-scoped entry already confines a waiver to one image).

## R6 — Predicate types and attestation granularity

- **Decision**:
  - **SBOM**: `cosign attest --type spdxjson` → predicate type `https://spdx.dev/Document`, one attestation per `(image, platform)`, subject = the **bundle** digest. The SPDX document is attested unmodified; Hola identifies its image by the document `name` (`repo:tag@sha256:<index digest>`) and its platform by the `CONTAINER` package purl `arch` qualifier (both measured).
  - **Scan**: `cosign attest --type vuln` → predicate type `https://cosign.sigstore.dev/attestation/vuln/v1`, one per bundle digest. The standard fields carry the scanner (`scanner.uri` = Trivy's repository URL, `scanner.version` = `0.70.0`), the DB (`scanner.db.uri` = the digest reference, `scanner.db.version` = `UpdatedAt`) and `metadata.scanStartedOn/FinishedOn`. `scanner.result` holds a typed summary, schema id `https://github.com/try-hola/apps/schemas/scan-summary.v1.json` ([contracts/scan-summary.md](./contracts/scan-summary.md)).
- **Rationale**: Both are predicate types cosign knows by name, so `verify-attestation --type` filters for them and hand verification is one command. The vuln predicate already has slots for exactly the evidence the brief asks for (scanner version, DB snapshot, scan time); the typed `result` keeps the payload small (counts and fixable ids, not every finding) and versioned. Attesting against the bundle digest is what the brief requires (no attestation on registries we do not own) and is what binds the evidence to the thing Hola verifies.
- **Alternatives**: One SPDX document for the whole bundle (no standard way to merge image SBOMs faithfully). Trivy `--format cosign-vuln` (the full findings list as the predicate: large, untyped for our purposes). A custom predicate URI (cosign supports it, but no tool recognises it and hand verification needs the URI spelled out).

## R7 — Where the SBOM lives

- **Decision**: Only in its attestation (an OCI referrer of the bundle digest, written by cosign v3's bundle format and listed in GHCR's fallback tag, as measured for signatures and provenance). No separate SBOM artifact.
- **Rationale**: Clarification 2026-12-22. One copy, always origin-checked when served by Hola. `cosign download attestation` or `verify-attestation` retrieves it by hand.

## R8 — How Hola fetches and verifies attestations

- **Decision**: In `RealBundleService`, after the signature verdict, run per type `cosign verify-attestation --type <spdxjson|vuln> --certificate-identity <exact> | --certificate-identity-regexp <pattern> --certificate-oidc-issuer <issuer> <repo>@<digest> > <private tmp>/out.jsonl`, with the **same** resolved trust (`resolveBundleTrust`, `bundle-signature.ts:315`) and the same `DOCKER_CONFIG` credential handling as `buildCosignVerifyCommand` (`bundle-signature.ts:231`). Parse each line (a DSSE envelope; base64 payload = in-toto Statement), require `subject[].digest.sha256` = the bundle digest and the expected `predicateType`, then read the predicate. Failures are classified by `classifyCosignFailure` (`bundle-signature.ts:260`), extended to recognise cosign's "no matching attestations" family as `unsigned`. Coverage (FR-017) compares the verified set with the images in the pulled `compose.yaml` (YAML parse in the server, `--profile`-independent: every service).
- **Open implementation check (CI, NOT RUN here)**: the exact cosign v3.1.6 `verify-attestation` flags for bundle-format attestations, and its "no attestation" error text, are confirmed by the apps publish self-check and a Docker-gated Hola integration test against a real attested bundle; the hermetic tests use fixture envelopes. If v3.1.6 needs an extra flag for the bundle format, it is added in `buildCosignVerifyAttestationCommand` only.
- **Rationale**: Reuses the verifier already in the server image (`packages/server/Dockerfile:60-62`, cosign 3.1.6, checksummed), the trust resolution and the classification. Output goes to a file because SBOM payloads are large (188 KB measured for a small image) and the command runner buffers stdout.

## R9 — Grandfathering: which official bundles must be attested

- **Decision**: A frozen list `GRANDFATHERED_OFFICIAL_BUNDLES` in `packages/shared/src/supply-chain-grandfathered.ts`, entries `{ ref, version, digest }`. It is generated once by a new `packages/release` command from the artifacts check (every catalog reference **lacking** an SBOM or scan attestation at generation time), committed in the hola PR, and frozen: a test pins the list's SHA-256 and fails on any change, and the module header and `ARTIFACT_TRUST.md` state that it never grows. Matching is on the resolved digest (and reference), so a different digest under a grandfathered tag is not grandfathered.
- **Release order that makes this exact**: (1) the apps PR merges first — from then on every publish is scanned, gated and attested; servers that predate this feature ignore attestations, so nothing breaks; (2) the grandfather list is generated against the catalog after that merge and lands in the hola PR; (3) the first Hola release carrying the verifier ships. A bundle published between (1) and (2) is attested and so is not on the list.
- **Rationale**: Fails closed (absence from the list means "must be attested"), cannot be widened by anyone who controls the unsigned catalog index, needs no change to any bundle, and is reviewable data.
- **Alternatives**: A per-version field in `catalog.json` (unsigned: an attacker controlling the index could grandfather a new bundle). A manifest marker (schema change plus a version bump of every bundle). A date cutoff on the OCI `created` annotation (that annotation is the commit time of the bundle files, `push-oci-package.sh:112-117`, not the publish time, and is set by the publisher).

## R10 — Persistence, release record and serving

- **Decision**: Mirror the signature verdict. A verified result is persisted as `.supply-chain-verdict.json` in the bundle cache directory, keyed by bundle digest and trust fingerprint (`bundles.ts:670-700` pattern); anything else is re-evaluated on every pull (FR-021). Verified SBOM documents and the scan summary are written content-addressed under `<HOLA_DATA_DIR>/supply-chain/<bundle digest hex>/` (`config/paths.ts:6`), only after verification, read-only to the API. The release record gains `supplyChain` beside `signature` (`deployment.ts:12680`); the draft carries `bundleSupplyChain` beside `bundleSignature` (`draft.ts:94`, `:1060`, `:1583`) and strips it from client patches exactly as it strips `bundleSignature` (`draft.ts:1155`).
- **Rationale**: The bundle cache can be evicted (`config/catalog.ts:136` soft cap), but an installed app's SBOM must stay downloadable; the data dir survives eviction. Content addressing by bundle digest means two releases of the same bundle share one copy.

## R11 — Policy

- **Decision**: No new variable. The effective policy per bundle is `resolveEffectiveSignaturePolicy` (`bundle-signature.ts:353`). Attestations are **enforced** only when the trust source is `official` and the bundle is not grandfathered; for `operator` trust they are verified and reported; for `none` they are reported `unverifiable`. Refusal reuses `BundleError` with a new code `SUPPLY_CHAIN_VERIFICATION_FAILED` and the existing `describePolicyOrigin` text (`bundle-signature.ts:366`).
- **Rationale**: Clarification 2026-12-22 (custom sources keep their own policy) and A2. One switch governs signatures and attestations, so an operator who sets `optional` on a host that cannot reach Sigstore gets one consistent behaviour.

## R12 — Rescan

- **Decision**: New workflow `.github/workflows/supply-chain-rescan.yml` in try-hola/apps: weekly (`37 3 * * 1`, Mondays 03:37 UTC, off the hour) and `workflow_dispatch` on `main`. Job `rescan` (`contents: read`, `packages: read`) reads every reference in `catalog.json`, pulls each bundle anonymously (`oras pull`, pinned 1.2.3 as in `build-and-publish.yml:190-193`), enumerates (R3), scans (R1/R2) and uploads reports. Job `report` (`issues: write` only) runs `bin/rescan-report.mjs`, a pure function from reports + waivers + current issues to a list of create/update/close actions, then applies them with `gh api`. One issue per app, found by label `supply-chain-rescan` and the exact title `Supply-chain rescan: <app>`; it is closed when the app has no unwaived fixable CRITICAL or HIGH finding. The workflow holds no `packages: write`, `id-token` or `attestations` permission.
- **Rationale**: Report, never unpublish (clarification). The pure reporter is unit-tested with fixtures; only the thin `gh api` layer touches GitHub.

## R13 — Scan summary in the qualification record

- **Decision**: `schemas/qualification.schema.json` gains an optional `security` object (shape: [data-model.md](./data-model.md)). It is written by the `build-catalog` job on `main` (which already commits `catalog.json`) from the scan-summary artifacts the publish matrix uploads, validated with `bin/validate-qualification.mjs` before the commit. The validator checks that the block names the package's current version and a digest, that its image list equals the rendered compose's, and that every waiver it lists exists; a block for an older version is a warning (stale), not an error. The weekly rescan does not rewrite records.
- **Rationale**: The brief places the counts in `qualification/<app>.json` (spec 017's per-app evidence home). Counts change with the DB daily, so asking contributors to commit them would make PR CI flaky; the bot writes what was attested at publish. **See OPEN-3 in plan.md**: this widens the regeneration bot's commit exception from `catalog.json` to `qualification/*.json`.

## R14 — Upstream image signatures (optional)

- **Decision**: `src/<app>/supply-chain.json` (package metadata next to `package.json`, outside the published `src/<app>/src/` layers, so it never changes a bundle digest and does not trigger a publish, `build-and-publish.yml:124-126`) may declare `upstreamSignatures: [{ repository, identity | identityRegexp, issuer }]`. CI runs `cosign verify` for the pinned digest of a declared repository and fails on mismatch; the scan summary records `verified`, `not-declared` or `failed` per image. **NOT RUN here** (Sigstore). No identity is declared by this feature unless a publisher documents one and CI can verify it; the initial file set may be empty.
- **Rationale**: Brief item 7: record and verify where offered, never require, never claim for publishers that do not sign.

## R15 — Release evidence

- **Decision**: `packages/release/src/artifacts/check.ts` gains, per reference, `attestations: { sbom, scan, provenance }` counted from the referrers response or, when GHCR answers 404, the fallback-tag index (`check.ts:53-59` already fetches both; today it only counts signature types, `:30`), by `dev.sigstore.bundle.predicateType`, plus `grandfathered` from the shared list. The summary adds `sbomAttested`, `scanAttested`, `grandfathered` and `coverage` over non-grandfathered references. The schema version of `artifact-trust.json` moves to 2. The report says "present", never "verified". Ledger: evidence on tasks **05** (G05) and **26** (G07).
- **Rationale**: The check is anonymous and read-only by design; verification belongs to the server and to CI.

## R16 — Surfaces

- **Decision**: Shared types in `packages/shared/src/supply-chain.ts` (re-exported from `index.ts`); catalog version detail adds `bundleSupplyChain`; `DeploymentDetail` adds `supplyChain` (served form, fingerprint stripped, `trustChanged` computed as for the signature, `signature-surface.ts:111`); SBOM download endpoints for a catalog version and a deployment. Web: one component, `SupplyChainPanel`, used on `DeploymentDetail.tsx` (beside `SignatureBadge`, `:776`) and in the install wizard's Summary step (`InstallWizard.tsx`, step `summary`, `:70` and `:2296`), with labels from a shared label module like `components/ui/signature-labels.ts`. There is no separate catalog app detail page (routes: `App.tsx:41-44`); the install review is the pre-install surface. CLI: `hola show <deploymentId>` gains a supply-chain section (`commands/deployments/show.ts:53`, after `signatureLines`); new `hola app inspect <appId> [--version] [--source] [--channel] [--json]` and `hola app sbom <deploymentId> --image <ref@digest> --platform <os/arch> [-o file]`, in the existing `app` command group (`cli/src/index.ts:608`). SDK: `catalog.versionSbom`, `deployments.sbom`.
- **Rationale**: Reuses the typed API path the signature verdict already travels (pull → draft → release → detail) and the existing CLI groups; spec 018's docs check requires every documented `hola` command to be registered.

## R17 — Environment limits and how each claim is proven

| Claim | Proven by |
|---|---|
| Enumeration, pin rule, gate, waiver expiry, rescan reporting | Hermetic selftests with fixtures (both runnable here) |
| SBOM/scan generation with the pinned tool and DB snapshot | Measured here; CI runs it for real |
| Live perturbation (deliberately outdated pinned image fails the gate) | CI job with network (runnable here too, since `ghcr.io`/`mirror.gcr.io` work) |
| Attestation creation and self-verification with the pinned identity | **NOT RUN** here; publish job self-check in CI |
| Hola verified / unsigned / unverifiable per type, policy matrix | Hermetic server tests with fixture envelopes through the stubbed command runner (the F05/spec 013 pattern) |
| Hola against a real attested bundle | Docker-gated `*.it.ts` needing Sigstore network: **NOT RUN** here; CI |
| Coverage in artifacts check | Hermetic stubbed-fetch test; live run anonymous (runnable here, presence only) |
