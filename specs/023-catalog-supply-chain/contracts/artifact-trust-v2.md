# Contract: artifacts check v2 and the grandfather command (`packages/release`)

## `bun run --cwd packages/release artifacts check --catalog <apps>/catalog.json`

Anonymous, read-only (GET/HEAD), as today (`packages/release/src/artifacts/check.ts:1-9`). Per reference, in addition to v1 fields:

```json
{
  "ref": "ghcr.io/try-hola/<app>:<version>",
  "manifestStatus": 200,
  "digest": "sha256:…",
  "signature": { "sigTag": 404, "referrers": 404, "referrerSignatures": 0, "fallbackTag": 200 },
  "signed": true,
  "attestations": { "sbom": 2, "scan": 1, "provenance": 1 },
  "attestationsReadable": true,
  "grandfathered": false
}
```

`attestations.*` counts referrer manifests by annotation `dev.sigstore.bundle.predicateType` — `https://spdx.dev/Document`, `https://cosign.sigstore.dev/attestation/vuln/v1`, `https://slsa.dev/provenance/v1` — read from the referrers API when it answers 200, else from the fallback-tag index `sha256-<hex>` (the path GHCR serves today; observed 2026-12-22). `attestationsReadable` is false when a fallback-tag index exists (HEAD 200) but could not be read, so the zero counts mean "not read", not "absent". `grandfathered` = `(ref, digest)` is in `GRANDFATHERED_OFFICIAL_BUNDLES`.

Summary:

```json
"summary": {
  "refs": 36, "anonymousPullable": 36, "signed": 32,
  "sbomAttested": 0, "scanAttested": 0, "grandfathered": 0,
  "coverage": { "eligible": 0, "sbom": "n/a", "scan": "n/a" },
  "grandfatheredRefs": ["ghcr.io/try-hola/…"]
}
```

`coverage.eligible` = references not grandfathered; `sbom`/`scan` = percentage of eligible references with ≥ 1 attestation of that type (`"n/a"` when none are eligible). `schemaVersion: 2`. Wording in the rendered evidence: **present**, never "verified".

## `bun run --cwd packages/release supply-chain grandfather --catalog <apps>/catalog.json`

Runs the same anonymous check and prints a TypeScript module body for `packages/shared/src/supply-chain-grandfathered.ts`: every catalog reference whose digest has no SBOM **or** no scan attestation (a reference whose referrers or attestation index cannot be read fails the command instead), as `{ ref, version, digest }`, sorted by `ref`, plus the generation date and the apps commit it was run against in the header. Run once, at release-order step 2 (plan.md). Afterwards the list is frozen by `supply-chain-grandfathered.test.ts` (pinned SHA-256 of the serialized list; namespace, shape and uniqueness checks).
