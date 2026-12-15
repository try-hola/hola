# Contract: API changes

## `POST /api/drafts/:id/preflight`

- Body (optional, JSON): `{ "name"?: string, "allowMultiple"?: boolean }`. An absent, empty or non-JSON body means today's behaviour.
- New checks:
  - `platform-compat`: fail with `detail` naming the required and running versions.
  - `instance`: fail when the single-instance guard would refuse create; `remediation` names `--allow-multiple`/"install another" and a distinct name.
- The `routing` check uses `deriveSubdomain(name, appId)`.

## Refusals (400, `ValidationError`)

| `details.code` | Where |
|---|---|
| `HOLA_VERSION_TOO_OLD` | finalize, create, promote; `latest` resolution when no compatible version exists |
| `MIN_HOLA_VERSION_MALFORMED` | finalize, create, promote |
| `HOLA_VERSION_UNKNOWN` | finalize, create, promote |

`details: { code, required, running, newestCompatible? }`.

## Read shapes

- `GET /api/catalog/apps/:id/versions` items: `minHolaVersion?`, `compatible?`.
- Version detail: `minHolaVersion?`, `platformCompat?`, `largeUploads?`.

## SDK

`drafts.preflight(draftId, body?: PreflightDraftRequest)`.
