# Contract: Bundle attestations (SBOM and scan)

Producer: try-hola/apps `.github/workflows/build-and-publish.yml`, job `build-and-publish`. Consumer: try-hola/hola `RealBundleService` (and anyone verifying by hand).

## Subject

Always the **bundle** manifest digest that `bin/push-oci-package.sh` reported (`steps.publish.outputs.digest`, `push-oci-package.sh:215-217`), i.e. the digest the bundle signature covers. Never a tag. Never a third-party image digest.

## Identity and issuer

Exactly the bundle signature's (spec 013, `packages/server/src/config/official-trust.ts:15-35`):

| Version | Identity |
|---|---|
| release (`1.2.3`) | `https://github.com/try-hola/apps/.github/workflows/build-and-publish.yml@refs/heads/main` (exact) |
| pre-release (`1.3.0-rc.1`) | `^https://github\.com/try-hola/apps/\.github/workflows/build-and-publish\.yml@refs/(heads/main|pull/[1-9][0-9]*/merge)$` |

Issuer: `https://token.actions.githubusercontent.com`. The pre-release pattern is never applied to a stable version (same rule as `resolveBundleTrust`, `bundle-signature.ts:315-338`).

## Attestations per published bundle digest

| Kind | cosign `--type` | predicateType | Count | Predicate |
|---|---|---|---|---|
| SBOM | `spdxjson` | `https://spdx.dev/Document` | one per `(image, platform)` | The SPDX 2.3 JSON document produced by `trivy image --format spdx-json --platform <p> <ref>`, unmodified. `name` = `<ref>`; the package with `primaryPackagePurpose: CONTAINER` has a purl whose `arch` qualifier names the platform. |
| Scan | `vuln` | `https://cosign.sigstore.dev/attestation/vuln/v1` | one | `scanner.uri` = `https://github.com/aquasecurity/trivy`, `scanner.version` = `0.70.0`, `scanner.db.uri` = `<db repo>@sha256:…`, `scanner.db.version` = DB `UpdatedAt`, `scanner.result` = a `scan-summary.v1` object ([scan-summary.md](./scan-summary.md)); `metadata.scanStartedOn` / `scanFinishedOn`. |

Existing attestations are unchanged: the cosign signature (`https://sigstore.dev/cosign/sign/v1`) and build provenance (`https://slsa.dev/provenance/v1`). A re-run adds further entries; consumers accept any one that verifies.

## Publish job steps (order is the contract)

1. Enumerate → SBOM + scan each `(image, platform)` → gate. **A gate failure stops the job before `push-oci-package.sh`.**
2. `push-oci-package.sh` (unchanged) → `cosign sign` + identity self-check (unchanged).
3. For each SBOM: `cosign attest --yes --type spdxjson --predicate <file> <repo>@<digest>`.
4. `cosign attest --yes --type vuln --predicate <vuln.json> <repo>@<digest>`.
5. Self-check: `cosign verify-attestation --type spdxjson|vuln --certificate-oidc-issuer https://token.actions.githubusercontent.com --certificate-identity <exact> | --certificate-identity-regexp <pattern> <repo>@<digest>`; the job asserts the number of verified SBOM envelopes equals the number of `(image, platform)` pairs and that a vuln envelope's `bundle.digest` equals the subject. Any failure fails the job.
6. Provenance (unchanged). Upload `scan-summary-<app>.json` as a job artifact.

An identical re-publish or backfill (no push) still runs 1–6 against the existing digest; a gate failure in step 1 stops it there too, so an attestation never records a failing gate.

## Hola verification (consumer contract)

For an official bundle with effective policy ≠ `none`:

```text
cosign verify-attestation --type spdxjson|vuln \
  --certificate-identity <exact> | --certificate-identity-regexp <pattern> \
  --certificate-oidc-issuer <issuer> <repo>@<digest>  > <private tmp>/<kind>.jsonl
```

(The final cosign v3.1.6 flag set for bundle-format attestations is confirmed in CI — research R8; hermetic tests use recorded envelopes.) Each line is a DSSE envelope; the payload (base64) is an in-toto Statement. Accepted only if: `_type` is an in-toto statement, `predicateType` matches the kind, and some `subject[].digest.sha256` equals the bundle digest hex. Outcome mapping:

| Situation | Verdict |
|---|---|
| ≥ 1 envelope passes and, for SBOM, every `(image, platform)` of the compose is covered; for scan, `scanner.result` parses as `scan-summary.v1`, its `bundle.digest` equals the subject and its `images` cover the compose | `verified` |
| cosign reports no attestation matching the trust root (missing, or signed by another identity/issuer) | `unsigned` |
| verified envelopes exist but an image/platform is not covered, or the scan summary names another digest | `unsigned`, reason names the gap |
| cosign missing, registry/transparency log unreachable, unparseable output, no trust root (`none`) | `unverifiable` |

## Hand verification (documented in both repos)

```bash
REF=ghcr.io/try-hola/<app>@sha256:<bundle digest>
ID=https://github.com/try-hola/apps/.github/workflows/build-and-publish.yml@refs/heads/main
ISS=https://token.actions.githubusercontent.com
cosign verify-attestation --type spdxjson --certificate-identity "$ID" --certificate-oidc-issuer "$ISS" "$REF" \
  | jq -r '.payload' | base64 -d | jq '{subject, name: .predicate.name}'
cosign verify-attestation --type vuln --certificate-identity "$ID" --certificate-oidc-issuer "$ISS" "$REF" \
  | jq -r '.payload' | base64 -d | jq '.predicate.scanner.result'
```

What is **not** attested: the third-party images themselves (no signature or attestation is written to their registries); the absence of vulnerabilities (a scan reports known advisories in one DB snapshot at one time); anything about bundles on the grandfather list unless backfilled.
