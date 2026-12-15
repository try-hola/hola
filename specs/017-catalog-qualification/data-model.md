# Data Model: Official Catalog Qualification

All entities below are files in try-hola/apps except **CatalogQualification**, which is the projection the platform serves. Field-level formats are in `contracts/`.

## QualificationRecord (`qualification/<app>.json`, one per catalog app)

| Field | Type | Rules |
|---|---|---|
| `app` | string | equals the file name and a `catalog.json` app id |
| `criteriaVersion` | integer | `1` |
| `level` | `verified` \| `community` \| `experimental` | declared; see Level rules |
| `levelReason` | string | required, non-empty |
| `flagship` | boolean | true exactly for gitea, immich, paperless-ngx, mealie, backrest, homepage, dozzle, omnigraph |
| `limitations[]` | Limitation | ids unique |
| `upgradeAudit` | UpgradeAudit | required |
| `backupCoverage` | BackupCoverage | required; cross-checked against manifest + compose |
| `lockstep[]` | LockstepPin | optional |
| `scenarios[]` | Scenario | required (≥1 per area persistence, backup-restore, auth, upgrade) when `flagship` |
| `runs[]` | Run | ≥ 1; append-only history |

**Limitation**: `id` (kebab), `summary`, `severity` (`blocking` \| `degraded` \| `informational`), `issues[]` (GitHub issue URLs), optional `mitigation`.

**UpgradeAudit**: `datastores[]` (`<engine>:<service>`), `hazards[]` (subset of `H1`…`H8`, hola#284 taxonomy), `metadata` (`complete` \| `partial` \| `none-needed` \| `missing`), `notes`, `issues[]`. `partial`/`missing` require `issues[]` or `notes` explaining.

**BackupCoverage**: `accepts` (boolean — manifest `accepts` contains `backup@1`), `databaseServices[]` (compose services whose image is a database server), `hookedServices[]` (services named by a manifest backup `preHook`), `gaps[]` (strings). Validator: `hookedServices` = manifest truth; every database service not hooked must appear in a gap.

**LockstepPin**: `primary` (`repo:tag`, no digest), `companion` (full `repo:tag@sha256:…`), `source` (URL of the upstream file that pins it). Validator: if the compose has `primary`, the compose's image for the companion repository must equal `companion`; if the compose's primary tag has no pin, fail.

**Scenario**: `id`, `title`, `area` (`persistence` \| `backup-restore` \| `auth` \| `upgrade` \| `provider` \| `ingress` \| `other`), `status` (case vocabulary), `date`, `reason` (required unless `pass`), optional `dependsOn` (readiness task id) — a `pass` with `dependsOn` requires `dependencyEvidence` (URL).

**Run**: `id` (unique per record), `date` (YYYY-MM-DD, not in the future), `bundleVersion`, `bundleDigest` (`sha256:<64 hex>` or null + `bundleDigestReason`), `platform` (`{release, reason?}`; release null needs reason), `os`, `arch` (null allowed with environment `registry-api`/`desk-review`/`dry-run`), `environment` (`{kind, description}`; kind ∈ `vm`, `local-docker`, `registry-api`, `dry-run`, `desk-review`), `command`, `harnessRef`, `cases` (all 15 keys).

**CaseResult**: `status` ∈ `pass` \| `fail` \| `skipped` \| `not-applicable` \| `not-run` \| `blocked`; `reason` (required unless `pass`); `evidence[]` (strings: URLs or repo paths); `limitation` (id) or `issues[]` required on `fail`.

### Level rules (validator)

1. `verified` ⇒ a **qualifying run** exists: kind `vm`, digest present, platform release present, `os`/`arch` present, every case `pass` or `not-applicable`; every scenario `pass`; no `blocking` limitation; the latest run has no `fail`.
2. Any `blocking` limitation ⇒ `experimental`.
3. `experimental` ⇒ ≥ 1 limitation, or the latest run has a `fail`.
4. Latest run (by date, ties → later in array) has a `fail` ⇒ `experimental` (neither `verified` nor `community`: the level is the weakest that applies).
5. A `verified` whose qualifying run's `bundleVersion` ≠ current `package.json` version ⇒ warning (the generator publishes `community`, see CatalogQualification).
6. A `registry-api` or `desk-review` run may `pass` only `anonymous-pull`, `image-pins`, `architecture` and `documentation`; a `dry-run` passes nothing. A qualifying run's `platform.release` names a Hola release (`0.12.0`, `v0.12.0`, `cli-v0.12.0-rc.1`).
7. A `fail` scenario names a `limitation` or `issues`, like a `fail` case.

### State transitions

`community` ⇄ `experimental` by editing limitations/runs; `community|experimental` → `verified` only by adding a qualifying run; `verified` → (published) `community` automatically on bundle bump or (displayed) on platform-line mismatch. Nothing raises a level automatically.

## CatalogQualification (catalog.json `apps[].qualification`; served on `CatalogApp.qualification`)

| Field | Type | Notes |
|---|---|---|
| `level` | QualificationLevel | effective (after generator/server lowering) |
| `declaredLevel` | QualificationLevel | present only when lowered |
| `criteriaVersion` | number | |
| `assessedVersion` | string | bundle version of the qualifying (verified) or latest run |
| `assessedAt` | string | YYYY-MM-DD |
| `assessedBy` | environment kind | |
| `platform` | string \| null | platform release of that run |
| `limitations[]` | `{summary, severity, issues[]}` | issues are https URLs |
| `evidenceUrl` | string | https URL of the record |
| `invalidated` | string | present only when lowered; names both sides |

## HarnessRow (emitted by hola `bin/vm-catalog-test --qualification-out`)

A `Run` object (above) written to `<dir>/<app>.json`, with `environment.kind` `vm` (or `dry-run`), `platform.release` the CLI ref or `local`, `bundleVersion`/`bundleDigest` from the install result when present (else null + reason), and the case mapping in research R5.

## ReconciliationEntry (hola `evidence/reconciliation.md`)

`issue`, `state` (as read, date), `acceptance` (the issue's own bullets), `evidence` per bullet, `disposition` (`propose-close` \| `keep-open` \| `blocked:<what>`), `notes`.
