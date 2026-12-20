# Plural `mcp` manifest block

> *(2026-12-17: the server half is IMPLEMENTED by slice 02 — reader, coercer, finalize resolver
> and the manifest agreement for this block — but no released server reads it yet, and the
> try-hola/apps schema and validator change below is held in its own PR until the hola release
> that honours `mcp@1`. The rest of this status describes apps `main`.)*
>
> **Status: shape FIXED by slice 02's design (2026-12-17); NOT YET SUPPORTED.** Not yet in
> try-hola/apps `schemas/manifest.schema.json` (root `additionalProperties: false`, so a bundle
> carrying `mcp` fails apps CI today), not in Hola's manifest agreement, not read by any released
> server. Owners: slice 02 (hola, and the apps schema/validator PR, which merges only after the
> hola release that honours `mcp@1`), slice 06 (the first bundles). Decisions D02-n:
> [plan.md § Slice 02 detailed design](../plan.md#slice-02-detailed-design-mcp-gateway-02).
> Evidence for "plural only": no manifest in try-hola/apps `origin/main` (`5048b18`, 33 bundle
> manifests and `catalog.json`) carries `mcp` in any shape (D02-1).

## Example

```jsonc
// Illustrative; no bundle may ship this before the hola release that honours mcp@1.
{
  "minHolaVersion": "<first hola release that honours mcp@1>",
  "accepts": ["mcp@1"],
  "defaultEnv": [
    { "key": "APP_MCP_TOKEN", "value": "", "isSecret": true, "generate": { "kind": "hex", "length": 32 } },
    { "key": "APP_BANK", "value": "default", "isSecret": false, "type": "string" }
  ],
  "mcp": [
    {
      "id": "default",
      "transport": "streamable-http",
      "service": "api",
      "port": 3000,
      "path": "/mcp/{bank}/",
      "params": { "bank": { "env": "APP_BANK" } },
      "auth": { "mode": "bearer", "secretEnv": "APP_MCP_TOKEN" }
    }
  ]
}
```

## JSON Schema (for try-hola/apps `schemas/manifest.schema.json`)

Only keywords the hola agreement evaluator understands (`type`, `pattern`, `minLength`,
`maxLength`, `enum`, `const`, `items`, `minItems`, `maxItems`, `properties`, `required`,
`additionalProperties`, `patternProperties`, `maxProperties`, `minimum`, `maximum`, `oneOf`,
`$ref`; plan D02-12). Each `pattern` is the server regex's `source`, verbatim.

```json
{
  "mcp": {
    "description": "Internal MCP endpoints this app offers to the platform's aggregate endpoint (mcp@1). Requires \"mcp@1\" in accepts[] and a minHolaVersion floor. Declaring exposes nothing: the operator enables MCP per deployment and consents per endpoint.",
    "type": "array",
    "minItems": 1,
    "maxItems": 8,
    "items": { "$ref": "#/$defs/mcpEndpoint" }
  },
  "$defs": {
    "mcpEndpoint": {
      "type": "object",
      "additionalProperties": false,
      "required": ["id", "transport", "service", "port", "path", "auth"],
      "properties": {
        "id": { "type": "string", "pattern": "^[a-z0-9]{1,16}$" },
        "transport": { "const": "streamable-http" },
        "service": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$" },
        "port": { "type": "integer", "minimum": 1, "maximum": 65535 },
        "path": {
          "type": "string",
          "maxLength": 256,
          "pattern": "^/$|^(?:/(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}|\\{[a-z][a-z0-9]{0,15}\\}))+/?$"
        },
        "params": {
          "type": "object",
          "maxProperties": 2,
          "additionalProperties": false,
          "patternProperties": {
            "^[a-z][a-z0-9]{0,15}$": {
              "type": "object",
              "additionalProperties": false,
              "required": ["env"],
              "properties": { "env": { "type": "string", "pattern": "^[A-Za-z_][A-Za-z0-9_]{0,127}$" } }
            }
          }
        },
        "auth": {
          "oneOf": [
            {
              "type": "object",
              "additionalProperties": false,
              "required": ["mode"],
              "properties": { "mode": { "const": "none" } }
            },
            {
              "type": "object",
              "additionalProperties": false,
              "required": ["mode", "secretEnv"],
              "properties": {
                "mode": { "const": "bearer" },
                "secretEnv": { "type": "string", "pattern": "^[A-Za-z_][A-Za-z0-9_]{0,127}$" }
              }
            }
          ]
        }
      }
    }
  }
}
```

`mcp@1` joins `$defs/contractRef` and `$defs/acceptableContractRef`, and NOT
`$defs/appProvidedContractRef`.

## Rules beyond the schema

Each rule lives in exactly the places named; the "twin" column is what the agreement check
mirrors (`appsValidatorRules`, D02-12).

| Rule | hola | try-hola/apps | Failure |
|---|---|---|---|
| block is an array (a singular object is not normalized) | reader returns `[]`, coercer warns | schema `type: array` | nothing registers |
| `accepts` has `mcp@1` iff `mcp` is present | `findUndeclaredAcceptorBlocks` (block without accepts); rollup `declared` with no endpoints (accepts without block) | `checkContracts` (`blockRequired: true`) | reported; nothing registers |
| `provides: ["mcp@1"]` | `coerceRefs` drops (platform contract) | schema `appProvidedContractRef` | dropped / CI error |
| `id` unique within the block | coercer drops the later entry | validator (twin) | entry dropped / CI error |
| every `{name}` in `path` has a `params` key and vice versa; ≤ 2 placeholders | coercer drops the entry | validator (twin) | entry dropped / CI error |
| `auth.secretEnv` names a `defaultEnv` entry with `isSecret: true` | coercer drops the entry | validator (twin) | entry dropped / CI error |
| `params.*.env` names a `defaultEnv` entry with `isSecret` false | coercer drops the entry | validator (twin) | entry dropped / CI error |
| `service` exists in the compose, single replica (no `deploy.replicas` / `scale` > 1), no `network_mode`, on the default network | finalize → `invalid` (`service-missing`, `multi-replica`, `network-mode`, `not-on-default-network`) | validator reads `compose.yaml` | endpoint never consentable / CI error |
| resolved `secretEnv` value non-empty | finalize → `invalid: secret-empty` | — (value is generated or operator-entered at install) | never consentable; never an empty credential |
| resolved param value matches `^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}$` | finalize → `invalid: param-value-invalid` | validator checks the entry's default `value` | never consentable / CI error |
| *(added 2026-12-20, #767)* resolved param value of an optional setting (non-secret, not `required: true`) is exactly empty | finalize → `unused` (`{ status: 'unused', setting }`), neutral, only when no other row fails | — (an empty optional slot is a valid default) | never consentable; not a problem |
| `minHolaVersion` ≥ the first hola release that honours `mcp@1` | `checkPlatformCompat` (existing) | validator `MCP_MIN_HOLA_VERSION` | CI error; `bin/build-catalog.sh` lists it under `gatedVersions` |
| no other key anywhere in an entry (URL, host, network, alias, headers, CEL, policy, OAuth, command) | coercer drops the entry | schema `additionalProperties: false` | dropped / CI error |

The path grammar is canonical by construction (no `%`, no empty/`.`/`..` segment, no `:`, `@`,
`?`, `#`, `\`, whitespace or control character), so a scheme, authority, userinfo, query,
fragment, traversal, encoded traversal, ambiguous escaping or header injection cannot be written.
The gateway's refusal to follow upstream redirects is a slice 03 rendering rule.

## Known pilot items (slice 06)

- Hindsight (`/mcp/<bank>/`): one `{bank}` placeholder bound to a bank setting, or one endpoint per
  bank with literal paths — the bundle's choice.
- Omnigraph checks `OMNIGRAPH_MCP_ALLOWED_HOSTS` against the public app host, while the gateway
  calls the upstream by address (D02-7): the Host header the gateway sends is a slice 03 rendering
  question and a slice 06 bundle question.
