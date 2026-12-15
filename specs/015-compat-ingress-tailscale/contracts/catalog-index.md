# Contract: catalog index `gatedVersions[]`

- Producer: `bin/build-catalog.sh` (try-hola/apps).
  - A version whose `manifest.json` declares `minHolaVersion` is emitted to `apps[i].gatedVersions[]`, each entry carrying `minHolaVersion`, and is NOT emitted to `versions[]`.
  - When the app's current (package.json) version is gated, the newest entry of that app's `versions[]` in the previous `catalog.json` (the file being regenerated) is carried forward unchanged into `versions[]`.
  - If no previous floor-free entry exists, `versions[]` is `[]`.
  - Registry pre-releases are judged by the same rule. Their manifests are not available to the builder offline, so the builder classifies only the package.json version. A gated pre-release published from a PR is listed by the builder in `versions[]` only if its tag carries no floor. Publishing a floored pre-release is out of scope; this is documented.
- Schema: `schemas/catalog.schema.json` makes `gatedVersions` an optional array of `version` entries with `minHolaVersion` required. The `versions[]` `minItems: 1` is relaxed to `0` so a fully gated app is representable.
- Consumers:
  - Hola ≥ the enforcement release reads both arrays.
  - Older Hola reads `versions[]` only (verified: `catalog.ts` `app.versions ?? []`; unknown keys ignored).
