# Data model — slice 02 (contract, schema, consent, channel)

**Scope**: the entities slice 02 adds or changes. Slices 03–05 add their own (gateway config,
generation, profiles, tokens, adapter store) to this file when they plan. Decisions referenced as
D02-n are in [plan.md § Slice 02 detailed design](./plan.md#slice-02-detailed-design-mcp-gateway-02).
Nothing here holds a secret value: every field is a name, a number or an id.

## 1. Contract table entry (`packages/shared/src/contracts.ts`)

| Field | Value |
|---|---|
| `id` / `version` | `mcp` / `1` (`MCP_CONTRACT_REF = 'mcp@1'`) |
| `shape` | `provisioned` |
| `providerKind` | `platform` (a catalog `provides: ["mcp@1"]` is dropped with a warning, existing `coerceRefs` rule) |
| `participation` | `declared` |
| `acceptorBlock` | `mcp` |
| `providerGrant` | none (no provider grant kind; `consumes: mcp` grants nothing) |

## 2. `AppMcpEndpoint` — one entry of the manifest's plural `mcp` block

Produced by `coerceManifestMcp` (publish/catalog time, warns per drop) and read by
`mcpEndpoints()` (shared, pure, warning-less, used on every stored manifest).

| Field | Type | Rule |
|---|---|---|
| `id` | string | `^[a-z0-9]{1,16}$`; unique in the block (first wins, duplicate dropped) |
| `transport` | `'streamable-http'` | literal |
| `service` | string | a plain DNS label (`appDnsNameProblem` undefined), ≤ 63 chars |
| `port` | integer | 1–65535 |
| `path` | string | canonical grammar (spec § Field semantics; regex `MCP_PATH_PATTERN`), ≤ 256 chars |
| `params` | `Record<string, { env: string }>` (optional) | keys = placeholders in `path` exactly (`^[a-z][a-z0-9]{0,15}$`, ≤ 2); `env` names a non-secret `defaultEnv` key |
| `auth` | `{ mode: 'none' }` or `{ mode: 'bearer'; secretEnv: string }` | `secretEnv` names a `defaultEnv` entry with `isSecret: true` (`^[A-Z_][A-Z0-9_]{0,127}$`) |

Block: array, 1–8 entries. A non-array (the singular 2026-07 shape included) yields `[]` (D02-1).
Any other key in an entry or in `auth` drops the entry.

## 3. `McpEndpointResolution` — finalize-time result, stored on the finalized manifest

`mcpResolution: Record<endpointId, McpEndpointResolution>` (in `canonicalSpec`, so in the checksum).

| Variant | Fields |
|---|---|
| ok | `{ status: 'ok'; path: string }` — `path` concrete (placeholders substituted) |
| invalid | `{ status: 'invalid'; reason: McpInvalidReason }` |

`McpInvalidReason`: `service-missing` · `multi-replica` (`deploy.replicas` or `scale` > 1) ·
`network-mode` (`network_mode` set) · `not-on-default-network` · `secret-not-declared` (no
`isSecret` entry) · `secret-empty` · `param-not-declared` (missing or secret entry) ·
`param-value-invalid` (outside `^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}$`).

## 4. `McpSnapshot` — what consent freezes

`{ service, port, path (concrete), authMode, secretEnv? }`. Two snapshots are equal iff every
field is equal (`sameMcpSnapshot`). Any difference is a widening (D02-3).

## 5. Deployment record grant state (`EnhancedDeploymentDetail`, persisted in `metadata.json`)

Both fields join `GrantState` / `GRANT_STATE_FIELDS`, so they are captured, validated and
restored with the other grants.

| Field | Type | Meaning |
|---|---|---|
| `mcpEnabled` | `true` (absent = disabled) | operator enabled participation for this deployment |
| `mcpConsents` | `McpEndpointConsent[]` (absent = none) | per-endpoint consents |

`McpEndpointConsent`:

| Field | Type | Note |
|---|---|---|
| `endpointId` | string | manifest `id` |
| `releaseId` | string | the release the consent (or its last `carried`) answered |
| `targetId` | string | `[a-z2-7]{10,12}`, persisted at first consent (D02-11) |
| `snapshot` | `McpSnapshot` | |
| `consentedAt` | ISO string | |
| `consentedBy` | string? | principal id |

Invariants: `mcpConsents` non-empty ⇒ `mcpEnabled === true`; `endpointId` unique; `targetId`
unique host-wide; no field holds a secret value.

## 6. Grant references and history

- `GrantRef.kind` gains `'mcp'`; the grant id is `mcp:<endpointId>`; `impact` names service, port
  and path; `privileges` lists the auth mode (`bearer` → the upstream credential).
- `GrantHistoryEntry.grant` may be `mcp:<endpointId>`, or `mcp:*` for a disable (one `revoked`
  entry per consent is also written so revert reasoning stays per id).
- History actions used: `consented`, `carried`, `dropped`, `declined`, `revoked`, `reverted`.

## 7. Participation and provider state (rollup / deployment detail)

`McpParticipationState` per endpoint (computed, never stored):

| State | When |
|---|---|
| `declared` | release declares it; deployment not enabled |
| `invalid` | `mcpResolution` invalid (reason attached) |
| `pending-consent` | enabled; no consent with an equal snapshot |
| `consented` | equal-snapshot consent; attachment conditions met (slice 03 turns it `active`/`degraded`) |
| `denied` | consented but a platform condition blocks it; reason `legacy-isolation` · `provider-disabled` · `attachment-refused` · `not-running` · `multi-replica` |

`McpProviderState` (rollup `platformProvider` for `mcp@1`): `available` (default: supported, off) ·
`enabled` · `healthy` · `degraded` · `denied` (`legacy-isolation`). Slice 02 produces `available`,
`enabled`, `denied`; `healthy`/`degraded` are produced by slice 03.

## 8. Attachment input (`platform-attachments.ts`)

| Type | Addition |
|---|---|
| `PlatformContainers` | `mcp: string` (`HOLA_MCP_GATEWAY_CONTAINER`, default `hola-mcp-gateway`) |
| `AttachmentReason` | `+ 'mcp'` |
| `AttachmentInput` | `mcpServices: string[]` — services of consented, valid endpoints; empty unless provider enabled ∧ isolation `enforce` ∧ deployment enabled ∧ `mcpEnabled`, and only for consents whose snapshot equals the active release's resolved endpoint |
| `DesiredAttachment` | `whenServicesRunning?: string[]` — the row is dropped unless one listed service has a running endpoint on the network |
| `NetworkEndpoint` | `ipv4Address: string`, `deploymentLabel: string` (`sh.hola.deployment`) |

Row: `{ container: containers.mcp, network, reason: 'mcp', whenServicesRunning: mcpServices }`, no
aliases (the gateway is a client on app networks).

## 9. Endpoint address (`readMcpEndpointAddress`, D02-7)

Input: network, compose project, deployment id, service. Output: `{ ok: true; ip }` or
`{ ok: false; reason: 'not-running' | 'multi-replica' | 'unreadable' }`. Exactly one running
container must match project + service + deployment label and carry an IPv4 address on the network.

## State transitions (per endpoint)

```text
declared ──enable+consent──▶ consented ──(03 observes)──▶ active / degraded
   ▲   │                        │  ▲
   │   └──finalize fault──▶ invalid (never consentable)
   │                            │  └── promote: equal snapshot → carried
   │                            ├── promote: changed snapshot → pending-consent (old consent dropped)
   │                            ├── promote/rollback: endpoint gone or invalid → dropped
   │                            ├── revoke mcp:<id> / disable → declared (revoked)
   │                            ├── legacy / provider off / refused / not running → denied (consent kept)
   └────────────────────────────┴── unstarted promote reverted → previous state (spec 014)
```
