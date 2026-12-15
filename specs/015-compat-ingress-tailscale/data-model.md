# Data model: spec 015

## Bundle manifest additions (try-hola/apps `src/<app>/src/manifest.json`)

| Field | Type | Rule | Class |
|---|---|---|---|
| `minHolaVersion` | string | `^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`. Optional. A malformed value is refused by both the validator and the server (fail closed). | self |
| `ingress.largeUploads` | boolean | Optional; only literal `true` is honoured. | optional/degradable |
| `multiInstance` | boolean | Already accepted. Webtop gains `true`. | optional/degradable |

## Compatibility verdict (`@hola/shared`)

```ts
type PlatformCompatResult =
  | { ok: true }
  | { ok: false;
      code: 'hola-version-too-old' | 'min-hola-version-malformed' | 'hola-version-unknown';
      message: string; required: string; running: string };
```

- No floor → `{ ok: true }`.
- Malformed floor → `min-hola-version-malformed`.
- Running is `unknown` or invalid → `hola-version-unknown`.
- `compareVersions(running, floor) < 0` → `hola-version-too-old`.
- Otherwise → ok.

Server error mapping (`ValidationError`, 400, `details.code`):

| Verdict code | `details.code` |
|---|---|
| `hola-version-too-old` | `HOLA_VERSION_TOO_OLD` |
| `min-hola-version-malformed` | `MIN_HOLA_VERSION_MALFORMED` |
| `hola-version-unknown` | `HOLA_VERSION_UNKNOWN` |

`details` = `{ code, required, running, newestCompatible? }`.

## Catalog index entry (try-hola/apps `catalog.json`)

```jsonc
{ "id": "x", "name": "X",
  "versions":      [ { "version": "1.0.0", "channel": "stable", "refs": { "oci": "…:1.0.0" } } ],
  "gatedVersions": [ { "version": "1.1.0", "channel": "stable", "minHolaVersion": "0.11.0", "refs": { "oci": "…:1.1.0" } } ] }
```

Reader rules:

- **Pre-enforcement reader**: `versions[]` only.
- **Enforcement-capable reader**:
  - reads `versions[]` then `gatedVersions[]`;
  - de-duplicates by version string, first occurrence wins;
  - a gated entry without a valid `minHolaVersion` is dropped with a warning (it cannot be judged);
  - each entry gets `compatible = checkPlatformCompat(running, minHolaVersion).ok`.

## Server-side carried fields

- `GetCatalogAppVersionDetailResponse`: `+ minHolaVersion?: string`, `+ platformCompat?: PlatformCompatResult` (present when a floor is declared), `+ largeUploads?: true`.
- `CatalogAppVersion` (version list): `+ minHolaVersion?: string`, `+ compatible?: boolean` (present only for floored entries).
- `Draft` / `FinalizedManifest`: `+ minHolaVersion?: string`, `+ largeUploads?: boolean`. Absent values do not change the finalize checksum (stableStringify drops `undefined`).
- `Release.metadata.largeUploads?: true`, set by `buildReleaseFromDraft` from the finalized manifest.
- `TraefikRoutingRule`: `+ largeUploads?: boolean`, set by `routingRuleFor` from the active release's metadata.

## Preflight request

```ts
type PreflightDraftRequest = { name?: string; allowMultiple?: boolean };
```

New check rows in `EnhancedPreflightResponse.checks`:

| name | type | Status |
|---|---|---|
| `platform-compat` | `platform` | `pass` / `fail` |
| `instance` | `routing` | `pass` / `fail`; skipped when no deployment service is wired |
| `routing` (existing) | | now uses the intended host |

The `type` union gains `'platform'`.

## Validation record row (spec 010 `validation.md`)

`# | Check | Environment | Date | Result | Steps | Notes`.

- `Result` ∈ {`PASS`, `FAIL`, `NOT RUN`}.
- `Environment` names the tailnet (disposable, authorized), host OS, Hola ref and client.
- A NOT RUN row's Environment and Date read `—`, and its Notes give the reason.
