# Contract: `scan-summary.v1`

Schema id: `https://github.com/try-hola/apps/schemas/scan-summary.v1.json` (file `schemas/scan-summary.schema.json` in try-hola/apps). Carried as `scanner.result` of the `vuln` attestation ([attestations.md](./attestations.md)), uploaded as a job artifact, and copied (minus `schema` and `gate`) into `qualification/<app>.json#security.summary`. Hola parses it with a narrow coercer and drops the whole summary (verdict `unsigned`, reason "malformed scan summary") on any violation.

```json
{
  "schema": "https://github.com/try-hola/apps/schemas/scan-summary.v1.json",
  "bundle": { "ref": "ghcr.io/try-hola/<app>:<version>", "version": "<version>", "digest": "sha256:<64 hex>" },
  "scanner": { "name": "trivy", "version": "0.70.0" },
  "db": { "ref": "mirror.gcr.io/aquasec/trivy-db@sha256:<64 hex>", "updatedAt": "2026-12-22T19:13:42Z" },
  "scannedAt": "2026-12-22T20:23:06Z",
  "images": [
    {
      "service": "<compose service>",
      "ref": "<repo>:<tag>@sha256:<64 hex>",
      "digest": "sha256:<64 hex>",
      "platform": "linux/amd64",
      "sbomName": "<repo>:<tag>@sha256:<64 hex>",
      "counts": { "critical": 0, "high": 6, "medium": 3, "low": 0, "unknown": 0 },
      "fixable": { "critical": 0, "high": 6 },
      "fixableIds": { "critical": [], "high": ["CVE-…"] },
      "upstreamSignature": "not-declared"
    }
  ],
  "waivers": [{ "id": "CVE-…", "repository": "<repo>", "expires": "2027-03-01" }],
  "gate": { "result": "pass", "blocking": [] }
}
```

Rules:

- `images` has exactly one entry per `(service, platform)` the enumeration produced; `counts.*` and `fixable.*` are non-negative integers with `fixable.x ≤ counts.x`; `fixableIds.x.length ≥ 1` iff `fixable.x ≥ 1` (ids de-duplicated per image).
- Severities are Trivy's (`CRITICAL`, `HIGH`, `MEDIUM`, `LOW`, `UNKNOWN`); fixable = Trivy `Status == "fixed"`.
- `gate.result` is always `pass` in an attestation (a failing gate publishes nothing). `gate.blocking` lists `{ id, repository, platform }`.
- Only advisory ids, counts, versions and digests appear — no descriptions, exploit details or links beyond the advisory id.
- Size: counts and ids only; the summary for the largest bundle (Immich, 5 services × 2 platforms) stays well under 64 KiB.

## Qualification record `security` block

```json
"security": {
  "bundleVersion": "<version>",
  "bundleDigest": "sha256:<64 hex>",
  "attestedAt": "2026-12-22T20:30:00Z",
  "summary": { "bundle": {…}, "scanner": {…}, "db": {…}, "scannedAt": "…", "images": […], "waivers": […] }
}
```

`bin/validate-qualification.mjs` (`checkRecord`, `:140`) adds: block optional; when present it validates against the schema; `bundleVersion` ≠ the package version → **warning** "stale security summary"; image set ≠ the rendered compose's → **error**; listed waiver not in `security/waivers.json` → **error**.
