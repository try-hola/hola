# Contract: scan-summary.v1 amendment A2 — "not affected" waivers and the KEV record

Extends [spec 023's scan-summary contract](../../023-catalog-supply-chain/contracts/scan-summary.md) (A1 unchanged). The schema id stays `scan-summary.v1`.

## Applied waiver: `notAffected` (optional)

```json
"waivers": [{ "id": "CVE-…", "repository": "docker.io/…", "expires": "2027-01-21",
              "reason": "…", "issue": "https://github.com/try-hola/apps/issues/281",
              "notAffected": "vulnerable_code_not_in_execute_path" }]
```

Exactly one of `component_not_present`, `vulnerable_code_not_present`, `vulnerable_code_not_in_execute_path`, `vulnerable_code_cannot_be_controlled_by_adversary`, `inline_mitigations_already_exist` (the VEX justification vocabulary). Copied from the same key in `security/waivers.json`.

## Top level: `kev` (optional)

```json
"kev": { "catalogVersion": "2026.12.22", "dateReleased": "2026-12-22T17:01:55.6349Z",
         "sha256": "<64 hex>", "exploited": ["CVE-2026-111497"] }
```

| Key | Rule (Hola's coercer and the apps schema agree) |
|---|---|
| `catalogVersion` | string, 1–32 chars, `^[0-9A-Za-z._-]+$` |
| `dateReleased` | string, 10–64 chars, starts `YYYY-MM-DD` |
| `sha256` | `^[0-9a-f]{64}$` (digest of the KEV feed bytes the snapshot came from) |
| `exploited` | array (≤ 10000) of advisory ids, unique; may be empty |

`exploited` = the snapshot's ids ∩ (this summary's fixable CRITICAL/HIGH ids ∪ its applied waiver ids ∪ the fixable and waived ids of the app's previously recorded summary in `qualification/<app>.json#security`). An empty list means "none of those ids is listed in this snapshot"; an absent `kev` means "not recorded".

## Rules

- Both optional and independent; summaries without them verify exactly as before.
- **Present and malformed drops the whole summary** (verdict `unsigned`, "malformed scan summary"), as for every other field.
- No advisory descriptions or exploit details are added — ids, a snapshot version, a date and a digest only.
- **Rollout**: the apps builder emits both only with `finalize --supersession-data on` (workflow `SUPERSESSION_DATA: 'off'` by default). Turn it on only after a Hola release that accepts A2 is the oldest release the official catalog supports; earlier releases would drop such a summary and refuse the bundle under `required`.
