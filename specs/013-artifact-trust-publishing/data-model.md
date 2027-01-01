# Data Model: 013 Artifact Trust

## 1. `SignatureTrust` (server, `config/catalog.ts`) — extended

| Field | Type | Notes |
|---|---|---|
| `keyPath?` | string | existing (F05) |
| `identity?` | string | existing, exact SAN |
| `identityRegexp?` | string | **new**; anchored (`^…$`); emitted as `--certificate-identity-regexp`. `evaluateSignatureConfig` rejects one that is not anchored at both ends, or that is set together with `identity` |
| `issuer?` | string | existing, exact |

## 2. `TrustSource` (shared) — new

`'official' | 'operator' | 'none'`

| Value | When |
|---|---|
| `official` | source passed explicitly as `hola` AND ref under `ghcr.io/try-hola/` AND `SignatureSettings.official` injected (research R3); wins over operator env trust |
| `operator` | any other source where env trust is configured |
| `none` | otherwise |

## 3. `BundleSignatureRecord` (shared) — new; the F05 verdict plus provenance

| Field | Type | Notes |
|---|---|---|
| `status` | `'verified' \| 'unsigned' \| 'unverifiable'` | unchanged vocabulary |
| `reason?` | string | always set unless `verified`; at most 300 characters of tool output |
| `digest?` | `sha256:…` | the digest verification was pinned to |
| `trustSource` | `TrustSource` | |
| `trustFingerprint?` | `sha256:…` | `trustFingerprint(trust)` of the root used; absent for `none` |
| `trustDescription` | string | `describeTrust`; no secret material |
| `policy` | `'none' \| 'optional' \| 'required'` | the EFFECTIVE policy this bundle was judged under (per source since 2026-12-20) |
| `policySource?` | `'default' \| 'operator'` | `default` when `HOLA_SIGNATURE_POLICY` is unset, `operator` when set; absent on records written before 2026-12-20 |
| `fromCache` | boolean | true when reused from the server-owned verification store |
| `checkedAt` | ISO string | when evaluated (or when cached `verifiedAt`, if `fromCache`) |

Carried, in order, on: `BundleInfo.signature`; `GetCatalogAppVersionDetailResponse.bundleSignature`; `Draft.bundleSignature`; the finalized manifest `bundleSignature`; `Release.signature`. All are optional, and absent means "not recorded" (pre-013 records).

## 4. `DeploymentSignature` (shared, API read model) — new

`BundleSignatureRecord | { status: 'not-recorded' }`, plus:

| Field | Type | Notes |
|---|---|---|
| `trustChanged` | boolean | present only for a recorded verdict. True when `trustFingerprintFor(currentTrustSource(deployment))` ≠ the recorded fingerprint, or when the trust source for this deployment's source now resolves differently |

On `DeploymentListItem.signature?` and `DeploymentDetail.signature?`. It always describes the release named by `currentReleaseId`.

## 5. `ReleaseVerification` (CLI, `lib/release-verify.ts`) — new

| Field | Type |
|---|---|
| `status` | `'verified' \| 'unsigned' \| 'unverifiable' \| 'failed'` |
| `asset` | string (file name) |
| `version` | string |
| `expectedIdentity` | string |
| `observedIdentity?` | string (SAN from the certificate when parsable) |
| `sha256?` | string (expected, from `SHA256SUMS`) |
| `reason` | string |

Transitions: `failed` is terminal (no override). `unsigned` and `unverifiable` → proceed only with `--allow-unverified`, which prints `reason`. `verified` → proceed.

## 6. Release asset set (per `cli-v<version>`)

`hola-{linux,darwin}-{x64,arm64}`, `hola-compose-<v>.tar.gz` (contains `VERSION` and `IMAGES`), `hola-<v>.spdx.json`, `image-scan-{server,web}-<v>.json`, `SHA256SUMS`, `SHA256SUMS.sigstore.json`. `SHA256SUMS` lists every file except itself and its bundle. Provenance lives in GitHub attestations, keyed by each file's sha256.

## 7. Governance controls (packages/release) — extended `CONTROL_IDS`

`actions-pinned`, `default-token-read-only` (outcome `present` / `absent` / `unverifiable`, as for existing controls).

## 8. `artifact-trust.json` (docs/release) — new

```json
{
  "schemaVersion": 1,
  "checkedAt": "…",
  "checker": { "command": "…" },
  "artifacts": [
    {
      "ref": "ghcr.io/try-hola/gitea:3.0.0",
      "kind": "bundle|image",
      "anonymousPull": "ok|denied|error",
      "status": 200,
      "digest": "sha256:…",
      "signature": "present|absent|unverifiable",
      "signatureProbe": "tag|referrers"
    }
  ],
  "summary": { "total": 26, "anonymousOk": 26, "signed": 0 }
}
```
