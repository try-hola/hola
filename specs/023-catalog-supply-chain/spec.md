# Feature Specification: Catalog Supply Chain — SBOM Attestations and Vulnerability Scanning for Catalog App Images

**Feature Branch**: `023-catalog-supply-chain`

**Created**: 2026-12-22

**Status**: Draft

**Input**: Spec prompt "Hola — Catalog supply chain — SBOM attestations and vulnerability scanning for catalog app images" (Notion, read 2026-12-22, authoritative). The prompt is recorded verbatim in [`prompt.md`](./prompt.md) and is the feature description. Gates: **G05** (artifact provenance and tamper refusal), **G07** (each catalog entry meets published qualification), **G03** (no unresolved critical/high security), **G11** (claims agree). Anchors: spec 013, spec 017, hola#652, try-hola/apps `.github/workflows/build-and-publish.yml`, `docs/release/artifact-trust.json`, `packages/release` artifacts check. Repositories: `try-hola/apps` (CI, bundle metadata, qualification records, waivers, rescan) and `try-hola/hola` (install-time verification, surfacing, release evidence).

## Scope statement *(read first)*

Today every official catalog bundle (the OCI artifact that holds an app's compose file and manifest) is signed and provenance-attested by the catalog's publishing workflow (spec 013), and from 2026-12-20 an unsigned official bundle is refused by default. What a bundle **runs** — the third-party container images it pins by digest — carries no inventory (SBOM) and no vulnerability evidence. This feature closes both gaps in one pipeline:

1. **Enumerate** every image each bundle pins (all services, sidecars and helpers included) and reject any image that is not pinned by digest.
2. **Inventory** each pinned image with an SBOM, and **scan** it for known vulnerabilities with a pinned scanner and a recorded vulnerability-database snapshot.
3. **Gate** publication on the scan result under a written waiver policy.
4. **Attest** the SBOMs and the scan summary against the **bundle digest**, signed by the same publishing identity Hola already trusts for the bundle.
5. **Verify** those attestations at install time in Hola under the existing signature policy, with grandfathering for bundles published before this feature.
6. **Surface** the evidence to operators (dashboard, CLI, API) for catalog and installed apps, with SBOM download.
7. **Rescan** shipped bundles weekly and report new findings without unpublishing anything.
8. Record **release evidence** (coverage per catalog reference) and the readiness-ledger mapping.

Optional: verify upstream publishers' own image signatures where a publisher documents one.

**Out of scope**: live scanning on an operator's host; attesting or re-signing third-party images in registries the project does not own; Hola's own server/web images (already covered by spec 013); unpublishing or yanking versions; changing the bundle signature model.

**What this feature cannot prove in the authoring environment** (recorded as NOT RUN, never as passes): anything that needs Sigstore (keyless signing, attestation, verification against the public transparency log), and any publish, workflow dispatch, tag or registry write (owner approval required; merging to apps `main` publishes bundles).

## Background (measured 2026-12-22, read-only)

- The official catalog index lists 32 apps and 33 version entries; `docs/release/artifact-trust.json` (2026-12-20) records 36 references, all anonymously pullable, 32 signed.
- Every compose file in `try-hola/apps` pins its images by `tag@sha256:<digest>`: 73 image lines, 52 distinct references, no variable interpolation in image fields, no `build:` services. Registries in use include `ghcr.io`, Docker Hub and `lscr.io`.
- Bundle signatures and provenance attestations are stored as OCI referrers; GHCR serves them through the referrers fallback tag (`sha256-<hex>`), each entry annotated with its predicate type (observed: `https://sigstore.dev/cosign/sign/v1` and `https://slsa.dev/provenance/v1` on `actual-budget:1.3.4`).
- The platform's own release workflow already scans its images with the same scanner and gates on fixable CRITICAL findings minus reviewed, expiring exceptions (spec 013 FR-031); its release SBOMs are SPDX JSON.

## Clarifications

### Session 2026-12-22

Unattended run. The first two bullets are the owner's stated defaults from the brief, recorded as decided (not asked). The remaining five were asked by the clarify pass and answered with the recommended option.

- Q: Which SBOM format? → A: **SPDX JSON** (owner default). It matches Hola's own release SBOMs, so one format is documented, downloaded and verified across the project. CycloneDX is not produced.
- Q: What does the scan gate block, and how are exceptions handled? → A: (owner default) The publish of a bundle **fails** when any pinned image has a **fixable CRITICAL** finding with no valid waiver. **HIGH** findings warn (job summary and record) and never block. Unfixable findings never block and are recorded. Waivers live in **one reviewed file in try-hola/apps**, one entry per advisory id per image repository, each with **reason, owner and expiry**. An **expired** waiver fails CI wherever the waiver file is checked, whether or not the advisory is still present. **No blanket ignores**: no wildcard ids, no app-wide or severity-wide entries.
- Q: How does Hola decide whether an official bundle was published after this feature landed, and so must carry attestations under `required`? → A: **A frozen grandfather list shipped with Hola**, keyed by official bundle reference, version and digest, generated once from the catalog as published at the cutoff. Every official bundle **not** on the list must carry verifiable attestations under `required`. The list never grows. A field in the unsigned catalog index was rejected: anyone able to alter the index could mark a new bundle as grandfathered. A marker inside the bundle manifest was rejected: it would need a manifest schema change and a version bump of every bundle to express a property of the publishing pipeline, not of the app.
- Q: Should a custom catalog source or an install-by-reference be refused when its attestations are missing? → A: **No.** Only bundles judged by the built-in official trust root are subject to the requirement. Custom sources keep their own policy: when an operator trust root is configured their attestations are verified and reported, and their absence is reported, never refused.
- Q: What should the weekly rescan do when it finds a new problem in a bundle that is already published? → A: It **reports**: one tracking issue per app, created or updated in place, closed when the app has no unwaived fixable CRITICAL or HIGH finding. It never unpublishes, re-tags, re-attests or fails the catalog. Shipped attestations stay what they were at publish time; the rescan result is newer evidence, shown as such.
- Q: Which platforms of a multi-platform image are inventoried and scanned? → A: Every platform among `linux/amd64` and `linux/arm64` (the architectures Hola supports) that the pinned image publishes. A single-platform image is covered on its one platform. The gate applies to every covered platform.
- Q: Should the SBOM also be published as a separate downloadable artifact, besides the attestation? → A: **No.** The attestation is the only copy. Hola serves an SBOM for download only from a verified attestation, so a downloaded SBOM is always one whose origin was checked. A separate, unsigned copy would give a second, unverified answer.
- Q: Should the catalog bot commit the scan summary to `qualification/<app>.json` (widening its branch-protection exception beyond `catalog.json`)? → A: Yes (owner, 2026-12-22). The bot commits `qualification/*.json#security`; the owner widens the exception (plan OPEN-3, resolved).
- Q: How are fixable CRITICAL findings already present in pinned images when the gate lands handled? → A: Time-boxed waivers, then image bumps (owner, 2026-12-22). The first scan's findings each get a waiver (30 days, reason and owner) and one tracking issue per app; the images are bumped within the window. Nothing is blocked on day one (plan OPEN-4, resolved).

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Every published bundle carries an inventory and a scan of what it runs, and a fixable critical finding stops publication (Priority: P1)

A catalog maintainer merges a bundle change. Before the bundle is published, CI enumerates every image the bundle pins, produces an SBOM and a vulnerability scan for each, and refuses to publish if any image has a fixable CRITICAL finding without a valid waiver. After publication, the SBOMs and the scan summary are attested against the bundle digest by the same identity that signs the bundle, and the app's qualification record gains the scan summary.

**Why this priority**: Without this evidence nothing downstream can be verified or shown; it is also the gate that keeps a known, fixable critical issue out of the catalog.

**Independent Test**: Run the enumeration, gate and summary steps against committed fixtures: a compose with an unpinned image (rejected), a scan report with a fixable CRITICAL finding (fails), the same with a valid waiver (passes with the waiver listed), with an expired waiver (fails), with only HIGH findings (passes with a warning). In CI, scan a fixture compose that pins a deliberately outdated image by digest and confirm the gate fails (perturbation).

**Acceptance Scenarios**:

1. **Given** a bundle whose compose names an image without a digest, **When** the validators run, **Then** CI fails naming the service and the image.
2. **Given** a bundle whose pinned images have no fixable CRITICAL finding, **When** it is published, **Then** one SBOM per image and platform and one scan summary are attested against the published bundle digest by the publishing identity, and the job verifies each attestation with the identity Hola pins before it reports success.
3. **Given** a pinned image with a fixable CRITICAL finding and no waiver, **When** the publish job runs, **Then** it fails before anything is pushed, naming the app, image, platform and advisory id.
4. **Given** a waiver for that advisory and image repository whose expiry is in the future, **When** the publish job runs, **Then** it passes, and the scan summary lists the waiver in effect.
5. **Given** a waiver whose expiry has passed, **When** any CI run checks the waiver file, **Then** it fails naming the waiver, even if the advisory no longer appears.
6. **Given** HIGH findings only, **When** the publish job runs, **Then** it passes and reports the HIGH counts in the job summary and the record.
7. **Given** a published bundle, **When** its qualification record is read, **Then** it shows the scan date, scanner and database snapshot, per-image counts by severity, the fixable subset and the waivers in effect, for the bundle version and digest that were published.

---

### User Story 2 — Hola verifies the attestations at install time under the existing policy (Priority: P1)

An operator installs an official catalog app. Alongside the bundle signature, Hola verifies the SBOM and scan attestations against the same official trust root. Under the default (`required` for official bundles) an official bundle published after this feature without verifiable attestations is refused with a message that names what is missing and how the operator can override the policy. Under `optional` it installs with a visible warning. A bundle published before this feature is grandfathered and says so.

**Why this priority**: Evidence that is never checked is decoration; the acceptance criteria demand refusal of missing or forged attestations under `required`.

**Independent Test**: With stubbed verifier outcomes, install official bundles that are (a) attested correctly, (b) missing each attestation type, (c) carrying an attestation from another identity, (d) unverifiable because the verifier cannot reach what it needs, (e) attested but not covering one of the compose's images, and (f) on the grandfather list without attestations — under `required`, `optional` and `none`. Repeat with a custom source and with install-by-reference.

**Acceptance Scenarios**:

1. **Given** an official bundle not on the grandfather list whose SBOM and scan attestations verify against the official trust root and cover every pinned image, **When** it is installed, **Then** it installs, and the release records both attestation verdicts as `verified`.
2. **Given** the same bundle with the SBOM attestation missing, **When** it is installed under `required`, **Then** it is refused; the message names the bundle, the missing attestation type and how to override the policy. **Under `optional`**, it installs and every surface warns that the SBOM is not verified.
3. **Given** a scan attestation signed by any identity other than the official trust root for that version, **When** it is installed under `required`, **Then** it is refused as not verified, exactly like a missing attestation.
4. **Given** a verifier that cannot reach what it needs, **When** it is installed, **Then** the attestation verdict is `unverifiable`: refused under `required`, warned under `optional`, never shown as verified.
5. **Given** attestations that verify but do not cover an image the bundle's compose pins, **When** it is installed under `required`, **Then** it is refused, naming the uncovered image.
6. **Given** an official bundle on the grandfather list with no attestations, **When** it is installed under any policy, **Then** it installs, and every surface says it was published before attestations were required.
7. **Given** a custom-source bundle, **When** it is installed, **Then** the absence of attestations never refuses it; with an operator trust root configured its attestations are verified and reported, without one they are reported as `unverifiable`.
8. **Given** a cache hit for a bundle whose attestations were verified earlier against the same digest and trust root, **When** it is installed again, **Then** the policy is still evaluated and the record shows the verdict came from a persisted verification.
9. **Given** policy `none`, **When** any bundle is installed, **Then** nothing is checked and every surface says so.

---

### User Story 3 — Operators can see what an app runs and what was found, before and after install (Priority: P2)

Before installing (catalog app detail and install review) and after (deployment detail), an operator sees the image list with digests and platforms, whether an SBOM is available (with download), the scan date, scanner and database snapshot, severity counts with the fixable subset, the waivers in effect, and the attestation verdicts. The CLI and the API expose the same facts with the same vocabulary. Nothing scans on the operator's host.

**Why this priority**: The operator-facing half of the brief; it depends on US1 and US2.

**Independent Test**: With a stubbed verified attestation set, read a catalog version detail, a draft from the catalog and a deployment through the API, the CLI (text and JSON) and the dashboard; each shows the same counts, dates, digests and waivers, and the SBOM download returns the verified document. With unverified and grandfathered fixtures, no surface shows verified numbers as verified.

**Acceptance Scenarios**:

1. **Given** a catalog app version with verified attestations, **When** the operator reads its catalog version detail (API, CLI inspection) or opens its install review (dashboard), **Then** it lists each pinned image with digest and platforms, SBOM availability, scan date, counts by severity with the fixable subset, waivers in effect, and the attestation verdicts.
2. **Given** an installed app, **When** the operator opens its deployment detail or runs the CLI single-deployment view, **Then** the same facts appear for the active release, and the SBOM for any covered image can be downloaded.
3. **Given** an attestation that is not `verified`, **When** it is shown anywhere, **Then** no counts or SBOM from it are presented as verified evidence, and `unverifiable` is not rendered as an error.
4. **Given** a grandfathered bundle, **When** it is shown, **Then** it says "published before supply-chain attestations" instead of showing empty or zero counts.
5. **Given** a deployment whose compose was edited by the operator to run an image the attestations do not cover, **When** it is shown, **Then** that image is marked "not covered by the bundle's attestations".
6. **Given** the scan is older than the latest rescan report, **When** shown, **Then** the surface states the attested scan date and does not imply the counts are current.

---

### User Story 4 — Shipped bundles are rescanned weekly and new findings are reported, never unpublished (Priority: P2)

Every week CI rescans the images pinned by every bundle in the catalog index against the current vulnerability database. For each app with unwaived fixable CRITICAL or HIGH findings it creates or updates one tracking issue; it closes the issue when the app is clean. It never unpublishes, re-tags or re-attests anything.

**Why this priority**: New advisories appear after publication; the catalog must surface them without breaking installs.

**Independent Test**: Run the rescan reporter against fixture scan reports and a stubbed issue list: a new finding opens one issue, a second run updates the same issue, a clean run closes it, and an app with only waived findings opens nothing. Statically confirm the rescan workflow has no publish or registry-write permission.

**Acceptance Scenarios**:

1. **Given** a published bundle whose image gained a fixable CRITICAL advisory since publication, **When** the weekly rescan runs, **Then** one tracking issue for that app is created naming the version, digest, image, platform and advisory ids, in neutral wording.
2. **Given** that issue exists, **When** the next rescan runs, **Then** the same issue is updated in place; no duplicate is opened.
3. **Given** the app is clean on a later run, **When** the rescan runs, **Then** the issue is updated and closed.
4. **Given** any rescan result, **Then** no bundle is unpublished, re-tagged or re-attested, and the catalog is not modified.
5. **Given** an expired waiver, **When** the rescan runs, **Then** the run fails visibly and names it.

---

### User Story 5 — Release evidence reports coverage per reference and maps to the readiness ledger (Priority: P2)

A maintainer runs the existing read-only artifacts check. For every catalog reference it reports, besides pull access and signature presence, whether SBOM and scan attestations are present, and whether the reference is grandfathered. The summary reports coverage for non-grandfathered references and lists grandfathered ones explicitly. The readiness ledger records this evidence under tasks 05 (G05) and 26 (G07) with blockers for what could not run.

**Why this priority**: The acceptance criteria require 100% coverage reported for post-cutoff references; G05/G07 need the evidence.

**Independent Test**: Run the artifacts check against a stubbed registry whose referrers carry signature, provenance, SBOM and scan predicate types in each combination, and against a grandfather list; confirm per-reference fields and the coverage summary.

**Acceptance Scenarios**:

1. **Given** a catalog in which every post-cutoff reference has both attestations, **When** the check runs, **Then** it reports 100% SBOM and scan coverage for those references and lists every grandfathered reference by name.
2. **Given** a post-cutoff reference missing an attestation, **When** the check runs, **Then** it reports less than 100% and names the reference and the missing type.
3. **Given** the check's output, **Then** it says "present", never "verified": presence is read anonymously from the registry; verification is the server's and CI's job.
4. **Given** the ledger, **When** rendered, **Then** tasks 05 and 26 cite the evidence produced and list as blockers every step that needs Sigstore, a publish or a registry write.

---

### User Story 6 — Upstream image signatures are verified where publishers provide them (Priority: P3)

Where an image publisher signs its images with a documented keyless identity, the catalog records that expected identity, and CI verifies it for the pinned digest. The scan summary records the result per image. Publishers that do not sign are recorded as not declared.

**Why this priority**: Optional in the brief; adds origin evidence for some images without becoming a requirement.

**Independent Test**: With a stubbed verifier, an image with a declared identity that verifies records `verified`; one whose signature has another identity fails CI; an image with no declaration records `not-declared` and passes.

**Acceptance Scenarios**:

1. **Given** a declared upstream identity that matches the pinned digest's signature, **When** CI runs, **Then** the scan summary records `verified` for that image.
2. **Given** a declared identity that does not match, **When** CI runs, **Then** it fails naming the image and both identities.
3. **Given** no declaration, **When** CI runs, **Then** the image is recorded `not-declared`, and no surface claims it is signed.

### Edge Cases

- **Multi-platform images**: an index digest is covered per platform (`linux/amd64`, `linux/arm64`) it publishes; a platform Hola does not support is not scanned; a single-platform image is covered on its one platform and the coverage says which.
- **Registry unreachable during the scan in CI**: the job fails (cannot tell) — never publishes unscanned, never records a pass.
- **Vulnerability database unreachable or stale**: the job fails; the database snapshot (digest and build time) used is always recorded so a result can be reproduced.
- **Same image in several bundles**: scanned per bundle; results are attested per bundle digest.
- **Identical re-publish** (same bundle bytes, including a backfill): the existing digest is re-scanned and re-attested; a repeated attestation is harmless, and Hola accepts any verifying one. The gate applies here too: if a pinned image now has an unwaived fixable CRITICAL finding, the run fails and attests nothing; the remedy is a waiver or a new bundle version, never an attestation recording a failing gate.
- **Pre-release published from a pull request**: attested with the pull-request identity that already signs it; Hola applies the same pre-release identity rule as for the signature.
- **Large SBOMs**: an image whose SBOM exceeds what the transparency log or registry accepts fails the publish loudly; it is never silently skipped.
- **Operator-edited compose** (draft override): coverage is computed against the compose actually deployed; images the attestations do not cover are marked, and this never refuses an operator's own edit.
- **Image not pinned by digest in a post-cutoff official bundle**: cannot be covered; treated as not covered.
- **Grandfathered bundle later backfilled**: its attestations are verified and shown; grandfathering only waives the refusal, it never hides evidence.
- **Trust change after install**: the attestation verdicts follow the bundle signature's trust-changed rule.
- **Waiver for an advisory that is no longer reported**: still fails CI once expired, so stale waivers are removed.
- **Rescan finds a CRITICAL issue with no fix**: reported in the issue as unfixable; it does not fail anything.

## Requirements *(mandatory)*

### Functional Requirements

**Enumeration and pinning (try-hola/apps)**

- **FR-001**: CI MUST enumerate every image referenced by every service of every bundle's compose file (including sidecars and helper services) and MUST reject any image that is not pinned by digest, naming the app, service and image.
- **FR-002**: The enumeration MUST be the single source of the image list used by the SBOM step, the scan step, the gate and the scan summary.

**SBOM and scan (try-hola/apps)**

- **FR-003**: For each pinned image and each supported platform it publishes, CI MUST produce an SPDX JSON SBOM with a generator pinned by version and checksum.
- **FR-004**: For each pinned image and platform, CI MUST scan for known vulnerabilities with a scanner pinned by version and checksum, against a vulnerability database snapshot whose reference and build time are recorded.
- **FR-005**: The scan summary MUST record, per image and platform: reference, digest, counts by severity (CRITICAL, HIGH, MEDIUM, LOW, UNKNOWN), the fixable subset of CRITICAL and HIGH, the advisory ids of fixable CRITICAL and HIGH findings, and the waivers applied; plus the scanner version, database snapshot, scan time, bundle version and bundle digest.

**Gate and waivers (try-hola/apps)**

- **FR-006**: A bundle publish MUST fail before anything is pushed when any image has a fixable CRITICAL finding not covered by a valid waiver. HIGH findings MUST be reported and MUST NOT block. Unfixable findings MUST NOT block.
- **FR-007**: Waivers MUST live in one reviewed file in try-hola/apps. Each entry MUST name one advisory id, one image repository, a reason, an owner and an expiry date no more than 90 days after the entry's creation date. Wildcards, app-wide, severity-wide or repository-less entries MUST be rejected.
- **FR-008**: Every CI run that reads the waiver file (pull request, publish, rescan) MUST fail when any waiver is expired or malformed, naming it, whether or not its advisory is still reported.
- **FR-009**: The gate MUST be perturbation-tested: hermetically with fixture scan reports, and in CI with a fixture compose that pins a deliberately outdated image by digest, asserting the gate fails.

**Attestation (try-hola/apps)**

- **FR-010**: After a bundle digest is published (or found already published with identical bytes), the publish job MUST attest every SBOM and the scan summary against that bundle digest, keylessly, from the same workflow identity that signs the bundle. Third-party image digests MUST NOT be attested or signed.
- **FR-011**: The publish job MUST verify every attestation it made with the exact identity Hola pins for that version before reporting success, and MUST fail otherwise.
- **FR-012**: The scan summary MUST be written into the app's qualification record for the published version and digest, and the record schema and validator MUST check it.

**Rescan (try-hola/apps)**

- **FR-013**: A scheduled workflow MUST rescan weekly the images pinned by every bundle reference in the catalog index, enumerated from the published bundles.
- **FR-014**: The rescan MUST create or update exactly one tracking issue per app with unwaived fixable CRITICAL or HIGH findings, and close it when the app has none. Issue text MUST be neutral (counts, advisory ids, versions, digests).
- **FR-015**: The rescan MUST NOT publish, re-tag, re-attest, unpublish or modify the catalog, and MUST hold no package-write or signing permission.

**Install-time verification (try-hola/hola)**

- **FR-016**: When an official bundle is pulled (fresh or from cache), the server MUST verify its SBOM and scan attestations against the same trust root that judges its signature (identity, pattern and issuer resolved per version exactly as for the signature) and MUST record one verdict per attestation type from the existing vocabulary: `verified`, `unsigned`, `unverifiable`.
- **FR-017**: A verified attestation set MUST cover every image pinned by the bundle's compose on every platform it lists; any uncovered image MUST make the affected attestation type `unsigned` with a reason naming the image.
- **FR-018**: Under the effective policy `required`, an official bundle that is not on the grandfather list and whose SBOM or scan verdict is not `verified` MUST be refused with a message naming the bundle, each failing attestation type, its reason and the policy override. Under `optional` it MUST install with a warning recorded and shown. Under `none` nothing MUST be checked, and the record MUST say so.
- **FR-019**: The grandfather list MUST be frozen data shipped with Hola, keyed by official reference, version and digest, generated once from the catalog at the cutoff (A4). From the first Hola release that ships it, a test MUST fail on any change to it, so no entry can ever be added. A grandfathered bundle MUST never be refused for missing attestations, and MUST be recorded and shown as grandfathered; its attestations, if present, MUST still be verified and shown.
- **FR-020**: Custom catalog sources and install-by-reference MUST NOT be refused for missing or unverified attestations. With an operator trust root configured their attestations MUST be verified against it and reported; otherwise they MUST be reported `unverifiable`.
- **FR-021**: Only a `verified` attestation verdict MAY be persisted and reused, keyed by bundle digest and trust fingerprint; anything else MUST be re-evaluated on every pull, mirroring the signature verdict.
- **FR-022**: The SBOM documents and scan summary served by Hola MUST come only from attestations that verified. No live scanning MUST run on the operator's host.

**Surfacing (try-hola/hola)**

- **FR-023**: The bundle pull result, the catalog version detail, the draft created from the catalog and the deployment's release record MUST carry the supply-chain record: per-type verdicts, grandfathered flag, images (reference, digest, platforms, coverage), scan summary (date, scanner, database snapshot, counts, fixable subset, waivers), policy, policy source, from-cache and checked-at. Shared and SDK types MUST describe it.
- **FR-024**: The dashboard MUST show the supply-chain record on the install review (the dashboard's pre-install surface for a catalog version) and on the deployment detail, with SBOM download per covered image. It MUST NOT present counts or an SBOM from a non-`verified` attestation as verified, MUST NOT render `unverifiable` as an error, and MUST say "published before supply-chain attestations" for grandfathered bundles.
- **FR-025**: The CLI single-deployment view and a catalog inspection command MUST show the same facts in text and JSON, and the CLI MUST be able to download an SBOM from a verified attestation.
- **FR-026**: The deployment surface MUST mark images in the deployed compose that the active release's attestations do not cover.

**Upstream image signatures (try-hola/apps, optional)**

- **FR-027**: The catalog MAY record, per image repository, a publisher's expected keyless signing identity and issuer. When recorded, CI MUST verify it for the pinned digest and MUST fail on mismatch. The scan summary MUST record `verified`, `not-declared` or `failed` per image. Undeclared images MUST NOT be described as signed.

**Release evidence and documentation (both repositories)**

- **FR-028**: The read-only artifacts check MUST report, per catalog reference, the presence of SBOM and scan attestations (by predicate type) and whether the reference is grandfathered, and MUST summarise presence coverage over non-grandfathered references and list grandfathered references. It MUST describe presence, never verification.
- **FR-029**: The readiness ledger MUST record this feature's evidence under tasks 05 (G05) and 26 (G07) and list as blockers every step that needs Sigstore, a publish, a workflow dispatch or a registry write.
- **FR-030**: Documentation in both repositories MUST state what is and is not attested, how to verify an attestation by hand with the exact identity, the waiver policy, the rescan cadence and the grandfathering rule. No document may claim more than is verified.
- **FR-031**: Every new tool MUST be pinned by version and checksum; every new action by full commit SHA; every new job MUST declare least-privilege permissions; no existing signature or provenance check may be weakened.
- **FR-032**: Deferred work MUST become GitHub issues after a duplicate search, never inline TODOs.

### Key Entities

- **Pinned image**: app, bundle version, service, reference, index digest, platforms covered.
- **Image SBOM**: SPDX JSON document for one image digest and platform; named deterministically by image reference, digest and platform.
- **Scan summary**: scanner and version, database snapshot reference and build time, scan time, bundle reference/version/digest, per-image-and-platform counts by severity, fixable CRITICAL/HIGH subset with advisory ids, waivers applied, upstream signature result per image.
- **Waiver**: advisory id, image repository, reason, owner, created date, expiry date, optional issue link.
- **Attestation verdict** (per type: `sbom`, `scan`): status (`verified` / `unsigned` / `unverifiable`), reason, trust source, predicate type.
- **Supply-chain record** (per release, beside the signature verdict): the two attestation verdicts, grandfathered flag, images with coverage, scan summary, policy, policy source, from-cache, checked-at.
- **Grandfather entry**: official reference, version, digest.
- **Rescan report**: app, references, findings delta, tracking issue reference.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of stable-channel bundle references published after the cutoff carry an SBOM attestation per pinned image and platform and one scan attestation, bound to their digest; the artifacts check reports 100% presence for them and lists every grandfathered reference by name.
- **SC-002**: 100% of gate fixtures behave as specified: fixable CRITICAL without waiver fails, valid waiver passes, expired waiver fails, HIGH-only passes with a warning, unpinned image fails; the live perturbation fixture fails the gate in CI.
- **SC-003**: For each attestation type, the server test suite covers `verified`, `unsigned` (missing and foreign identity) and `unverifiable` outcomes under `required`, `optional` and `none`, for official, grandfathered and custom-source bundles; 100% of non-verified official, non-grandfathered cases are refused under `required` and installed with a warning under `optional`.
- **SC-004**: 0 surfaces present counts or SBOMs from a non-verified attestation as verified; 100% of surfaces (API, CLI text and JSON, dashboard) show the same counts and dates for the same release.
- **SC-005**: A weekly rescan produces at most one open tracking issue per app, and 0 bundles are unpublished, re-tagged or re-attested by it.
- **SC-006**: Every step that needs Sigstore, a publish or a registry write is recorded NOT RUN with the command that removes the blocker; 0 such steps are reported as passes.
- **SC-007**: The default test gates of both repositories stay hermetic; the full gates pass.

## Assumptions

- **A1**: The publishing identity, issuer and per-version identity rule are exactly spec 013's (`packages/server/src/config/official-trust.ts`); attestations reuse them, so no trust root is added.
- **A2**: The signature policy and its per-source default (spec 013 clarification 2026-12-20) govern attestations too; no new policy variable is introduced.
- **A3**: The scanner is the one Hola's own release workflow already uses; one tool produces both the SBOM and the scan to keep one pin and identical package sets.
- **A4**: The grandfather cutoff is the catalog state after the apps change merges: the list holds every official catalog reference (with its digest) that lacks an SBOM or scan attestation at that point. It is frozen from the first Hola release that ships it.
- **A5**: Docker, `ghcr.io` and `mirror.gcr.io` are reachable in the authoring environment; Sigstore and some image registries (e.g. `lscr.io`) are not. Anything needing them is NOT RUN locally and proven in CI or by fixtures.
- **A6**: Spec 017's qualification records are the home for per-app evidence; the scan summary extends them rather than creating a parallel record.
- **A7**: Upstream publishers' image signatures are optional evidence (brief item 7). Where a publisher documents a keyless signing identity, the expected identity is recorded in catalog metadata and verified in CI; a mismatch fails CI for that image. Publishers that do not sign are recorded as "not declared", never as verified.
- **A8**: How the scan summary reaches the qualification record on `main` (the catalog bot commits it, widening its branch-protection exception) was confirmed by the owner on 2026-12-22: the catalog bot commits it (plan.md OPEN-3, resolved); FR-012 states the outcome, not the mechanism.

## Dependencies

- **Spec 013**: the trust root, verdict vocabulary, per-source policy, verdict persistence and the deployment signature surface. This feature extends them; it does not fork them.
- **Spec 017**: qualification records, schema and validator in try-hola/apps; this feature adds a scan-summary section.
- **Spec 018**: the docs check (every `hola <command>` a document names must be registered).
- **Release order** (plan.md; owner confirmation pending as OPEN-1): (1) the try-hola/apps PR merges first — new publishes are scanned, gated and attested, and Hola servers that predate this feature ignore attestations, so nothing breaks; (2) the grandfather list is generated against the catalog as it stands after (1) and committed in the hola PR; (3) the hola PR merges and the first Hola release containing the verifier ships; (4) an optional, owner-approved backfill attests the grandfathered references.
