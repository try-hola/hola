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
- Only advisory ids, counts, versions and digests appear — no descriptions, exploit details or links beyond the advisory id. (Amendment A1 adds a waiver's reviewed reason and tracking issue.)
- Size: counts and ids only; the summary for the largest bundle (Immich, 5 services × 2 platforms) stays well under 64 KiB.

## Amendment A1 — waiver reason and tracking issue (optional)

An entry of `waivers[]` (`$defs.appliedWaiver`) MAY carry two more keys, copied by the catalog's
summary builder from the matching `security/waivers.json` entry ([waivers.md](./waivers.md)):

```json
"waivers": [{
  "id": "CVE-…", "repository": "<repo>", "expires": "2027-03-01",
  "reason": "Present in the pinned image when the publish gate was introduced; …",
  "issue": "https://github.com/try-hola/apps/issues/281"
}]
```

| Key | Rule (Hola's coercer and the apps schema agree) |
|---|---|
| `reason` | string, 20–500 characters counted in code points (the waiver schema's bounds), no C0/C1 control characters (no newlines, no terminal escapes) |
| `issue` | string, at most 200 characters, `^https://github\.com/try-hola/` followed by printable ASCII only |

- **Both optional, independently.** A summary without them — every summary attested before the
  amendment, including the 31 bundles attested on 2026-12-22 — verifies exactly as before; the
  schema id stays `scan-summary.v1`.
- **Present and malformed drops the whole summary**, the same rule as every other field: a
  wrong type, an out-of-bounds reason, a control character or an `issue` outside
  `https://github.com/try-hola/` makes the verdict `unsigned` ("malformed scan summary"), which
  refuses the bundle under the official `required` policy. Any other new key still does too.
- **Surfaces.** The dashboard panel (install review, deployment page) and the CLI (`hola show`,
  `hola app inspect`) keep the existing `Waivers in effect: …` line unchanged and add, per waiver
  that has them, the reason (as text, never markup) and the tracking issue (a link with
  `target="_blank" rel="noopener noreferrer"`, and only when it matches the rule above).
  `--json` and the API carry the keys verbatim.
- **This relaxes one rule above**: besides ids, counts, versions and digests, a summary may now
  carry a waiver's reviewed reason text and one tracking-issue link. Still no advisory
  descriptions or exploit details.
- **Rollout order.** The apps builder emits the keys only when its switch is on
  (`--waiver-details on`; off by default and in the publish workflow — try-hola/apps
  `docs/publishing-trust.md`). Turn it on only after a Hola release that accepts A1 is the oldest
  release that verifies attestations and that the official catalog supports: a Hola server without
  A1 would drop such a summary and refuse the bundle under `required`.

## Amendment A2 — "not affected" waivers and the KEV record (optional)

Spec 024 adds an optional `notAffected` VEX justification to an applied waiver and an optional
top-level `kev` record (the advisory ids a reviewed snapshot of CISA's Known Exploited
Vulnerabilities catalog lists, with the snapshot's version, date and feed digest). The same rules
hold: both optional, present-and-malformed drops the whole summary, and the apps builder emits
them only behind a default-off switch. The full contract is
[`specs/024-superseded-vulnerable-versions/contracts/scan-summary-a2.md`](../../024-superseded-vulnerable-versions/contracts/scan-summary-a2.md).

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
