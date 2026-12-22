# Contract: `security/waivers.json` (try-hola/apps)

Schema: `schemas/waivers.schema.json`. Validator: `bin/validate-waivers.mjs` (exit 0 valid, 1 invalid, naming each entry). Read by: the PR `supply-chain-check` and `validate-catalog` jobs, the publish job, the rescan.

```json
{
  "waivers": [
    {
      "id": "CVE-2026-00000",
      "repository": "ghcr.io/example/app",
      "reason": "The affected component is not reachable in this configuration; upstream fix pending in the next minor release.",
      "owner": "@maintainer",
      "created": "2026-12-22",
      "expires": "2027-03-01",
      "issue": "https://github.com/try-hola/apps/issues/000"
    }
  ]
}
```

Rules (each one has a failing fixture in the selftest):

1. `id` is one exact CVE or GHSA id — no `*`, ranges or prefixes.
2. `repository` is one image repository (registry host + path), no tag, digest or wildcard; bare Docker Hub names are written in full (`docker.io/library/postgres`).
3. `reason` ≥ 20 characters; `owner` is a GitHub handle.
4. `created` ≤ today (UTC); `created` < `expires` ≤ `created` + 90 days.
5. **Expired** (`expires` < today, UTC) → the validator fails, naming the entry, whether or not the advisory is still reported.
6. `(id, repository)` unique.
7. There is no app-wide, severity-wide, "unfixed" or global switch; the file has no other top-level key.

Gate semantics (`bin/scan-gate.mjs`): a fixable CRITICAL finding `(id, repository)` is waived iff a valid entry matches both exactly. A waiver never affects HIGH reporting (HIGH never blocks) and never hides a finding from the scan summary: waived findings still count; they are listed under `waivers` instead of `gate.blocking`.

Review: entries arrive only through a pull request; `CODEOWNERS`/review settings are a maintainer setting (recorded as a blocker, never changed here).
