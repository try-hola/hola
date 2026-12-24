# Manifest field agreement with try-hola/apps

A bundle's `manifest.json` is defined twice:

- in **try-hola/apps**: `schemas/manifest.schema.json` (validated in apps CI) and the
  cross-checks in `bin/validate-manifest.mjs`;
- in **this repository**: the server's coercers (scalar fields in
  `packages/server/src/services/core/manifest-platform-fields.ts`, blocks in the
  `manifest-*.ts` modules beside it) and `isValidHolaVersion` / `checkPlatformCompat` in
  `packages/shared`.

Every server coercer fails open: a value it cannot read is dropped, not rejected. So a
drift between the two is silent: a field apps CI accepts is lost on the host, or the server
honours something apps can never publish. `manifest-agreement` (hola#642) makes it loud.

## What is checked

`packages/server/src/services/core/manifest-contract.ts` lists, per field, what the server
reads (`MANIFEST_FIELD_CONTRACT`): today `minHolaVersion`, `multiInstance`,
`ingress.service` and `ingress.largeUploads`, plus the plural `mcp` block (spec 002, slice 02)
and the `profiles` block (hola#162, checked since hola#703), both arrays of objects, the
`backupExclude` list (hola#705) and `auth.oidc.roleClaim.shape` (hola#704). Against the apps
schema it checks:

1. **Keywords.** The field exists at the same path with the same JSON type; a
   pattern-validated string (`minHolaVersion`) carries exactly the server's pattern
   (`HOLA_VERSION_PATTERN.source`).
2. **Behaviour.** Probe values (one of every JSON type plus field-specific ones) run through
   both the schema rule and the server's real coercer. A value the schema accepts must be
   honoured with the meaning it has in the schema (`schema-accepts-server-drops` otherwise);
   a value the schema rejects must be ignored or refused, never honoured
   (`schema-rejects-server-honours`).

For `mcp` the evaluator also understands `items`, `minItems`, `maxItems`, `properties`,
`required`, `additionalProperties`, `patternProperties`, `maxProperties`, `minimum`,
`maximum`, `oneOf` and `$ref` (within the document), and for `backupExclude` `uniqueItems`. Its probes include the path attack
corpus, the 256-character length edge and one entry per omitted required key, and the nested
patterns (`id`, `service`, `path`, both env-key grammars, and the placeholder-name grammar as
the `params.patternProperties` key) must match the server's regex `source` verbatim. Rules the schema cannot express (unique `id`,
`secretEnv` names an `isSecret` entry, each param env is non-secret, placeholders equal
`params`) are mirrored by `appsValidatorRules`, the twin of `bin/validate-manifest.mjs`
in try-hola/apps, and a probe the apps validator rejects counts as rejected. A separate
check (`checkContractRefAgreement`) asserts `mcp@1` is in the apps `contractRef` and
`acceptableContractRef` enums and NOT in `appProvidedContractRef`. Against apps `main` the
scheduled run reports `mcp missing-in-schema` until the apps change merges (expected and
non-required); the apps change is held until the hola release that honours `mcp@1`.

Probes are canonical values: the server trims surrounding whitespace, which the schema does
not model, so padded values are not probed. A schema keyword the check cannot evaluate
(`format`, `anyOf`, ...) is reported as `unsupported-schema`, never skipped.

## `profiles` (hola#703)

The contract carries the profile `key` pattern verbatim (`PROFILE_KEY_RE` in
`manifest-profiles.ts`, at `items.properties.key`) and probes the key grammar, blank and
mistyped `label`/`description`, non-boolean `default` and unknown entry fields.
`coerceManifestProfiles` keeps an entry only when the schema would: an entry with a field the
schema rejects is dropped whole, never kept with that field discarded. The label falls back to the
key and `default` is kept only when `true`, which is what a schema-valid entry means.

Two rules sit outside the schema and are not probed. A duplicate `key` is rejected by the apps
validator and collapsed to its first occurrence by the server, the outcome the validator's message
describes. Two different keys naming the same `HOLA_PROFILE_<KEY>` variable (`gpu.cuda` and
`gpu-cuda`) make the server refuse the manifest (hola#702); the apps validator does not reject that
yet, so such a bundle passes apps CI and is refused on the host. The apps-side twin of that rule
is a follow-up in try-hola/apps.

## `backupExclude` (hola#705)

The contract carries the entry pattern verbatim (`BACKUP_EXCLUDE_PATH_PATTERN` in
`packages/shared/src/contracts.ts`, at `items`) and probes the path attack corpus (absolute,
`.`/`..` segments, empty segments, `.hola` in any letter case, globs, whitespace, non-ASCII) one
entry at a time, the 256-character length edge, 32 entries, and an empty list, which excludes
nothing and so reads as absent.

Three cases are not probed, because the server reads the list entry by entry where the schema
judges it whole: a duplicate entry, a 33rd entry and a list mixing valid and invalid entries. The
schema rejects each (`uniqueItems`, `maxItems`, `items`), so apps never publishes one; the server
keeps the valid, first-seen, first 32 entries and drops the rest with a warning. Both readings fail
safe, since a dropped entry is captured as if it were never listed. The apps validator also requires
`backup@1` in `accepts` (the server keeps the list and warns); that is a manifest-level rule and is
not probed either.

## `auth.oidc.roleClaim.shape` (hola#704)

`"string"` (also the reading when `shape` is absent) and `"array"` are honoured; any other value
drops the whole `roleClaim`, so no admin mapping is created, which the check counts as a refusal.
The probes run inside a fixed `native-oidc` block so only `shape` varies. The apps validator refuses
`"array"` below a `minHolaVersion` floor (`ROLE_CLAIM_ARRAY_MIN_HOLA_VERSION` in
`bin/validate-manifest.mjs`, `null` until the first Hola release that honours it is tagged); that
floor is manifest-level and is not probed.

## `defaultEnv[].upgradeValue` (slice 06)

A `defaultEnv` row may carry `upgradeValue`: the value an **upgrade** gives the key when the
running release did not declare it (`mergeUpgradeAppEnv`); a fresh install still gets `value`, and a
key the running release declared keeps its own value. It exists so a bundle can add a setting
whose new-install default would change what an existing install does (the MCP pilot bundles'
direct-route setting). The apps schema declares it as a string on `appEnvVar`; the server keeps it
only when it is a valid value of its own key (enum option, pattern, length, required) and the row
is not a secret, and drops it with a warning otherwise, so an upgrade can never assign a value
finalize would refuse. `validateParamSpec` reports the same conditions for authoring tools.

"Did not declare" is judged against what the install last held, not only the running release
(hola#770). When a rollback or an upgrade moves an install to a release that does not declare a key
an earlier release did, the server remembers which release holds the key's last value; the next
upgrade that declares the key again gives it that value back, ahead of `upgradeValue` and `value`,
if it is still a valid value of the key. So an operator who set the MCP direct-route setting to
`gateway-only`, rolled back to a release without it and upgraded again keeps `gateway-only`. A
restore without carry-forward is a fresh install as far as settings go and gets `value` (for that
setting, `gateway-only`, which fails closed).

**Compose literals reach existing installs (hola#781).** A setting the server harvested from the
bundle's compose `environment:` block, rather than declared in `defaultEnv`, is not carried by an
upgrade while it is untouched (not set by the operator and still at the value the running release's
bundle harvested): the key takes the new bundle's value. A restore with carry-forward follows the
same rule (hola#784). So changing such a literal changes it on every existing install, and if
persistent state depends on it (a database password baked into a volume at first start), the app
breaks. Leave such a literal unchanged, or declare the key in `defaultEnv` in the release that
changes it: an upgrade to a release that declares a key the running release only harvested keeps
the running value when it is valid for the new declaration (`mergeUpgradeAppEnv` case 1'), so only
fresh installs get the new default.

**A literal compose setting is read-only (hola#788).** When the compose `environment:` entry is a
literal (`KEY: "25"`) and the compose never interpolates `KEY`, the literal wins over the `.env`
Hola renders, so no value an operator sets could reach the container. The server shows such a
harvested setting read-only with the literal value and refuses an edit of it (`ENV_FIXED_BY_BUNDLE`,
from `hola install --set`, `hola config --set`, the install wizard and the Configuration tab). To
make a setting editable, write it as `KEY: ${KEY:-25}`.

## `defaultEnv[].generate.kind` (hola#707)

The server keeps a `generate` recipe only when its `kind` is in `GENERATE_KINDS`
(`packages/shared/src/param-validate.ts`); an unknown kind drops the recipe, so the secret must
then be typed in. The kinds are `hex`, `base64` (urlsafe base64 without padding, unchanged so the
secrets existing bundles mint keep their alphabet), `base64-standard` (standard base64 with `=`
padding, for a Laravel `APP_KEY=base64:…`) and `fernet`. `generate` is not yet in
`MANIFEST_FIELD_CONTRACT`. The apps schema's `paramGenerate.kind` enum must list
`base64-standard` before a bundle can use it, and such a bundle needs a `minHolaVersion` at or
above the release that ships the kind: an older server drops the recipe.

## Where it runs

| Where | Against | Fails on mismatch |
|---|---|---|
| `bun run test` (every PR, hermetic) | `packages/server/src/__tests__/fixtures/apps-manifest.schema.json`, a verbatim copy of the apps schema at the commit recorded in `manifest-agreement.test.ts` | yes |
| `.github/workflows/manifest-agreement.yml` | apps `main` (weekly, and on PRs that touch the server side), or any ref on dispatch | yes |
| locally | any ref or file | exit 1 |

```bash
bun run --cwd packages/server manifest-agreement                          # apps main
bun run --cwd packages/server manifest-agreement --apps-ref <branch|tag|sha>
bun run --cwd packages/server manifest-agreement --schema ../apps/schemas/manifest.schema.json
```

Exit 0 agreement, 1 mismatch, 2 the schema could not be read (never reported as agreement).

The check lives here rather than in try-hola/apps because the server side is executable
TypeScript, while the apps side is one JSON document any job can fetch.

## Adding or changing a field the server reads

1. **apps**: declare the field in `schemas/manifest.schema.json` (plus any cross-check in
   `bin/validate-manifest.mjs`). Prefer a rule the server applies verbatim: a `type`, and for
   strings a `pattern` that is exactly the server's.
2. **hola**: read it in a coercer. A scalar goes in `coerceManifestPlatformFields`; a block
   gets its own `coerceManifest*` module.
3. **hola**: add an entry to `buildContract` in `manifest-contract.ts`: its path and type,
   probes covering valid and invalid values, `effective` (what the coercer yields),
   `canonical` (what a correct reading of a schema-valid value is) and, where the server
   keeps a value it will not act on, `refused` / `ignored`.
4. **hola**: copy the apps schema from the apps commit that declares the field over
   `packages/server/src/__tests__/fixtures/apps-manifest.schema.json` and update
   `APPS_FIXTURE_REF` in `manifest-agreement.test.ts`.
5. Run `bun run --cwd packages/server manifest-agreement --apps-ref <that apps commit>` and
   the targeted test. Merge the apps change first (or together): until apps `main` declares
   the field, the scheduled run reports it `missing-in-schema`.

Changing a pattern or type is the same procedure on the side that changes. A mismatch is
fixed by making the two agree, never by removing a probe or the field's contract entry.
