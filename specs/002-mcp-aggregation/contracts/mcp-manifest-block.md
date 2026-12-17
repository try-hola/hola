# Plural `mcp` manifest block (PROPOSED)

> **PROPOSED, NOT YET SUPPORTED.** Not in try-hola/apps `schemas/manifest.schema.json` (whose root
> is `additionalProperties: false`, so a bundle carrying `mcp` fails apps CI today), not in Hola's
> manifest agreement, not read by any server. Owners: slice 02 (hola), slice 06 (try-hola/apps).

## Example

```jsonc
// PROPOSED shape — illustrative only.
{
  "minHolaVersion": "<first server release that honours mcp@1>",
  "accepts": ["mcp@1"],
  "mcp": [
    {
      "id": "default",
      "transport": "streamable-http",
      "service": "api",
      "port": 3000,
      "path": "/mcp",
      "auth": { "mode": "bearer", "secretEnv": "APP_MCP_TOKEN" }
    }
  ]
}
```

## JSON-schema sketch

```json
{
  "$comment": "PROPOSED for try-hola/apps schemas/manifest.schema.json — not yet supported",
  "mcp": {
    "type": "array",
    "minItems": 1,
    "maxItems": 8,
    "items": {
      "type": "object",
      "additionalProperties": false,
      "required": ["id", "transport", "service", "port", "path", "auth"],
      "properties": {
        "id": { "type": "string", "pattern": "^[a-z0-9]{1,16}$" },
        "transport": { "const": "streamable-http" },
        "service": { "type": "string", "pattern": "^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$" },
        "port": { "type": "integer", "minimum": 1, "maximum": 65535 },
        "path": {
          "type": "string",
          "maxLength": 256,
          "pattern": "^/[A-Za-z0-9._~!$&'()*+,;=:@/-]*$"
        },
        "auth": {
          "type": "object",
          "additionalProperties": false,
          "required": ["mode"],
          "properties": {
            "mode": { "enum": ["none", "bearer"] },
            "secretEnv": { "type": "string", "pattern": "^[A-Z_][A-Z0-9_]{0,127}$" }
          },
          "if": { "properties": { "mode": { "const": "bearer" } } },
          "then": { "required": ["secretEnv"] },
          "else": { "not": { "required": ["secretEnv"] } }
        }
      }
    },
    "uniqueItemsBy": "id"
  }
}
```

`uniqueItemsBy` is not a JSON-schema keyword; uniqueness of `id` is a validator rule (below). The
`maxItems` bound is a proposal for slice 02.

## Validation rules (beyond the schema)

| Rule | Where it can be checked | Failure |
|---|---|---|
| `accepts` contains `mcp@1` iff `mcp` is present | server coercer; apps CI | reported; nothing registers |
| `provides: ["mcp@1"]` | server coercer (already drops platform `provides`) | dropped with warning |
| `id` unique within the block | server coercer; apps CI | duplicate entry dropped, reported |
| `service` exists in the resolved compose and is one replica (no `deploy.replicas > 1`, no `scale`) | apps CI (sees compose); server at materialize | endpoint never activatable; reported (FR-003, FR-054) |
| `path`: no `..` or `.` segment, no `%2e`/`%2f`/`%5c` (any case), no `?`, `#`, `\`, NUL, scheme or authority, no `${…}` templating | server coercer; apps CI | entry rejected |
| `auth.secretEnv` names a `defaultEnv` entry with `isSecret: true` | apps CI; server at finalize | entry rejected |
| resolved `secretEnv` value non-empty | server at finalize/materialize | endpoint never activatable; never an empty credential |
| no other keys anywhere in an entry (no URL, host, network, alias, headers, CEL, policy, OAuth) | schema; server coercer | entry rejected |
| `minHolaVersion` ≥ the first `mcp@1` server release | apps CI | error |

Whether an invalid entry fails finalize or is dropped with a reported warning is settled by slice
02 against the manifest agreement's fail-open coercers (spec FR-003 amendment). In both cases it
never becomes activatable.

## Known pilot gaps (slice 06)

- Hindsight serves MCP at `/mcp/<bank>/`: either one endpoint per bank with a literal path, or a
  bounded, allow-listed install-time parameter (owner decision pending 5). No arbitrary
  substitution.
- Omnigraph checks `OMNIGRAPH_MCP_ALLOWED_HOSTS` against the public app host; the gateway calls it
  by an internal name (HOST-1). Needs an internal-host platform token or bundle change.
