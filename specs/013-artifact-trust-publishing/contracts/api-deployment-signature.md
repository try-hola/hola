# Contract: verdict on the deployment API (read-only)

`GET /api/deployments` items and `GET /api/deployments/:id` gain an optional `signature`. Its value is one of:

```jsonc
{ "status": "verified" | "unsigned" | "unverifiable",
  "reason": "…",                // absent when verified
  "digest": "sha256:…",
  "trustSource": "official" | "operator" | "none",
  "trustDescription": "identity https://github.com/… issued by https://token.actions.githubusercontent.com",
  "policy": "required",          // the effective policy for this bundle
  "policySource": "default",     // "default" (HOLA_SIGNATURE_POLICY unset) | "operator"; absent on older records
  "fromCache": false,
  "checkedAt": "2026-12-15T…Z",
  "trustChanged": false }
```

```jsonc
{ "status": "not-recorded" }   // release created before spec 013
```

- `trustFingerprint` is NOT exposed; it is internal. That holds for every response, not only this one: the catalog version detail, a draft (read and PATCH echo) and the finalize echo serve their `bundleSignature` without it (hola#665). The stored records keep it — it is what `trustChanged` compares.
- The verdict always describes the active release (`currentReleaseId`). After a rollback it describes the target release's recorded verdict. It is never re-verified on read.
- The verdict has no write path. `PATCH /api/deployments/:id` ignores the field.

Catalog sources: `GET /api/catalog-sources` items (and `GET /api/catalog-sources/:id`) gain `signatureTrust: { source: 'official' | 'operator' | 'none', description: string, policy?, policySource? }` (`policy`/`policySource` added 2026-12-20: the effective policy for that source's bundles). The existing `trust: 'verified' | 'custom'` wire value is unchanged.

## UI vocabulary (web + CLI)

| status | badge text | tone |
|---|---|---|
| verified | "Signature verified" (+ "official" / "operator key/identity") | positive |
| unsigned | "Not signed by a trusted identity" | warning |
| unverifiable | "Signature not checked" + reason | neutral, never error-red |
| not-recorded | "Not recorded (installed before signature tracking)" | neutral |
| trustChanged | additional "Trust configuration changed since install" | warning |

No surface uses the word "verified" for any status other than `verified`.
