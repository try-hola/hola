# Data Model: Catalog Supply Chain

**Feature**: `023-catalog-supply-chain` | **Date**: 2026-12-22

Field names are the wire/JSON names. "apps" = try-hola/apps, "hola" = try-hola/hola. Exact JSON shapes and validation rules are in [contracts/](./contracts/).

## apps-side entities

### PinnedImage (derived, never stored on its own)

Produced by `bin/lib/bundle-images.mjs` from the rendered compose.

| Field | Type | Rule |
|---|---|---|
| `app` | string | package directory name (`^[a-z0-9][a-z0-9-]*$`) |
| `service` | string | compose service name; every service is listed, profile-gated ones included |
| `ref` | string | `repo:tag@sha256:<64 hex>`; anything else fails enumeration |
| `repository` | string | `ref` without tag and digest, registry host normalised (`docker.io/library/…` for bare names) |
| `digest` | string | the pinned (index or manifest) digest |
| `platforms` | string[] | subset of `linux/amd64`, `linux/arm64` the digest publishes; ≥ 1 or enumeration fails |

Identity: `(app, service)`. The same `ref` in two services is scanned once per bundle.

### Waiver (`security/waivers.json`, reviewed)

| Field | Type | Rule |
|---|---|---|
| `id` | string | `^(CVE-\d{4}-\d{4,}|GHSA(-[23456789cfghjmpqrvwx]{4}){3})$`; no wildcard |
| `repository` | string | an image repository as in PinnedImage; no tag, digest or wildcard |
| `reason` | string | ≥ 20 characters, neutral wording |
| `owner` | string | GitHub handle `@…` |
| `created` | date | `YYYY-MM-DD`, not in the future |
| `expires` | date | `YYYY-MM-DD`, `created` < `expires` ≤ `created` + 90 days |
| `issue` | string? | `https://github.com/try-hola/…` |

Identity: `(id, repository)`, unique. **State**: valid while today (UTC) ≤ `expires`; expired afterwards → every CI run that reads the file fails (FR-008). A waiver is "applied" when a fixable CRITICAL finding with that `(id, repository)` is present.

### ScanSummary (`scan-summary.v1`; the `scanner.result` of the vuln attestation)

| Field | Type | Rule |
|---|---|---|
| `schema` | const | `https://github.com/try-hola/apps/schemas/scan-summary.v1.json` |
| `bundle` | object | `{ ref, version, digest }`; `digest` equals the attestation subject |
| `scanner` | object | `{ name: "trivy", version: "0.70.0" }` (mirrors the predicate's `scanner.version`) |
| `db` | object | `{ ref: "<repo>@sha256:…", updatedAt: <RFC 3339> }` |
| `scannedAt` | RFC 3339 | scan start |
| `images[]` | ImageResult | one per `(ref, platform)`, ordered by service then platform |
| `waivers[]` | `{ id, repository, expires, reason?, issue? }` | waivers applied in this run; `reason`/`issue` optional, copied from `security/waivers.json` ([scan-summary.md](./contracts/scan-summary.md) amendment A1) |
| `gate` | object | `{ result: "pass" \| "fail", blocking: Finding[] }` — published bundles always carry `pass` (a `fail` is never attested) |

**ImageResult**: `service`, `ref`, `digest`, `platform`, `sbomName` (the SPDX document `name` of the SBOM attested for this image-platform — equal to `ref`; with `platform` it is how an SBOM attestation is matched to its image), `counts` (`{ critical, high, medium, low, unknown }`, integers ≥ 0), `fixable` (`{ critical, high }`, each ≤ the matching count), `fixableIds` (`{ critical: string[], high: string[] }`, advisory ids, sorted, de-duplicated), `upstreamSignature` (`"verified" | "not-declared" | "failed"`; a published bundle never carries `failed`).

### Qualification `security` block (`qualification/<app>.json#security`, optional)

`{ bundleVersion, bundleDigest, attestedAt, summary: ScanSummary-without-schema-and-gate }`. Written only by the catalog bot on `main` (R13, OPEN-3). Validation: `bundleVersion` = the package's version or the validator warns "stale"; `summary.images[].ref` set = the rendered compose's set; every `summary.waivers[]` entry exists in `security/waivers.json` (an expired one fails through the waiver validator anyway).

### UpstreamSignatureDeclaration (`src/<app>/supply-chain.json`, optional)

`{ upstreamSignatures: [{ repository, identity? , identityRegexp?, issuer }] }` — exactly one of `identity` / `identityRegexp` (anchored, no top-level `|`, same rule as `evaluateSignatureConfig`, `bundle-signature.ts:169-178`); `repository` must be pinned by some service of the bundle.

### RescanReport (job artifact) and tracking issue

Per app: `{ app, refs: [{ ref, version, digest }], findings: { fixableCritical: Finding[], fixableHigh: Finding[] }, waived: Finding[], db, scannedAt }`. Issue key: label `supply-chain-rescan` + title `Supply-chain rescan: <app>`. **State transitions**: none → open (first unwaived fixable CRITICAL/HIGH); open → open (body replaced each run); open → closed (no unwaived fixable CRITICAL/HIGH); closed → reopened (finding returns; the same issue is reopened, never duplicated).

## hola-side entities

### AttestationVerdict (new, `packages/shared/src/supply-chain.ts`)

| Field | Type | Rule |
|---|---|---|
| `kind` | `'sbom' \| 'scan'` | |
| `status` | `BundleSignatureStatus` (`verified` / `unsigned` / `unverifiable`) | reused, `index.ts:1532` |
| `reason` | string | always set; never claims more than `status` |
| `predicateType` | string | `https://spdx.dev/Document` or `https://cosign.sigstore.dev/attestation/vuln/v1` |

### SupplyChainImage

`{ service, ref, digest, platforms: string[], coverage: { sbom: string[] (platforms with a verified SBOM), scan: boolean }, sbomAvailable: boolean }`.

### BundleSupplyChainRecord (new; beside `BundleSignatureRecord`, `index.ts:1538`)

| Field | Type | Rule |
|---|---|---|
| `sbom` | AttestationVerdict | |
| `scan` | AttestationVerdict | |
| `grandfathered` | boolean | true iff `(ref, digest)` is in `GRANDFATHERED_OFFICIAL_BUNDLES` and trust source is `official` |
| `required` | boolean | true iff trust source `official`, not grandfathered, effective policy `required` |
| `digest` | string? | bundle digest |
| `trustSource` | `TrustSource` | same as the signature's |
| `trustFingerprint` | string? | server-internal, never served |
| `images` | SupplyChainImage[] | from the pulled compose; empty when not computed (policy `none`) |
| `summary` | `ScanSummaryView?` | present only when `scan.status === 'verified'` (counts, fixable, ids, db, scanner, scannedAt, waivers, upstream signature per image) |
| `policy`, `policySource` | as `BundleSignatureRecord` | the effective policy used |
| `fromCache` | boolean | verified result reused from the marker |
| `checkedAt` | RFC 3339 | |

**Invariants**: (1) `summary` and any SBOM download exist only when the matching verdict is `verified`. (2) A coverage gap makes the affected verdict `unsigned` with a reason naming the image (FR-017). (3) `required && (sbom.status !== 'verified' || scan.status !== 'verified')` ⇒ the pull throws `SUPPLY_CHAIN_VERIFICATION_FAILED` and no record is returned. (4) Policy `none` ⇒ both verdicts `unverifiable` with the "not checked" reason, `images` empty.

**State/lifecycle**: computed on every pull (fresh or cache hit) → copied to the draft (`bundleSupplyChain`) → snapshotted on the release record at install/promote (`supplyChain`) → served on the deployment for the **active** release; a rollback shows the target release's record (no re-verification). Releases created before this feature serve `{ status: 'not-recorded' }`.

### DeploymentSupplyChain (served form)

`(Omit<BundleSupplyChainRecord, 'trustFingerprint'> & { trustChanged: boolean; uncoveredImages: string[] }) | { status: 'not-recorded' }` — `trustChanged` computed exactly as for the signature (`signature-surface.ts:111`); `uncoveredImages` = images in the deployed compose (including operator overrides) absent from `images` (FR-026).

### VerifiedDocumentStore (files)

`<HOLA_DATA_DIR>/supply-chain/<bundle digest hex>/scan-summary.json` and `…/sbom/<sha256 of "<ref>#<platform>">.spdx.json`. Written only after verification, atomically (temp file + rename), never overwritten with different bytes for the same name; read-only to the API.

### VerdictMarker

`<bundle cache>/@verification/supply-chain/<digest hex>/<trust hex>.json` (server-owned, outside every bundle directory): `{ digest, trust, sbom: 'verified', scan: 'verified', images, summaryPath }`. Accepted only when `digest` and `trust` fingerprint match and both are `verified`; otherwise deleted and re-evaluated (mirrors the signature verdict record).

### GrandfatherEntry (`packages/shared/src/supply-chain-grandfathered.ts`)

`{ ref: string /* ghcr.io/try-hola/<app>:<version> */, version: string, digest: string /* sha256:… */ }`. Frozen from the first Hola release that ships it: a test pins the SHA-256 of the serialized list; entries must be in `OFFICIAL_NAMESPACE`, unique by `ref`, digest-shaped.

### ArtifactTrust v2 (`docs/release/artifact-trust.json`)

`RefEvidence` (`check.ts:13`) gains `attestations: { sbom: number, scan: number, provenance: number }` and `grandfathered: boolean`; summary gains `sbomAttested`, `scanAttested`, `grandfathered`, `coverage: { eligible, sbom, scan }`. `schemaVersion: 2`.
