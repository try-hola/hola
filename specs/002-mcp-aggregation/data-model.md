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
| unused *(added 2026-12-20, #767)* | `{ status: 'unused'; setting: string }` — an optional (non-secret, not `required: true`) setting a `params` entry binds is exactly empty and nothing else is wrong; `setting` is the env key. Not a fault; never consentable |

`McpInvalidReason`: `service-missing` · `multi-replica` (`deploy.replicas` or `scale` > 1) ·
`network-mode` (`network_mode` set) · `not-on-default-network` · `secret-not-declared` (no
`isSecret` entry) · `secret-empty` · `param-not-declared` (missing or secret entry) ·
`param-value-invalid` (outside `^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}$`; since 2026-12-20, #767,
an empty value counts here only when its setting is `required: true` — an empty optional one is
`unused`).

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
| `unused` *(added 2026-12-20, #767)* | `mcpResolution` unused: an optional bound setting is empty. Neutral: not offered for consent, not a problem; takes precedence over every state below |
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

## Slices 03 and 04

*(Added 2026-12-17 by the joint slice 03/04 design pass.)* Exact TypeScript types are in the
contracts named per entity; this section says what each entity is, where it lives, who owns it
and how it changes. Nothing here holds a secret value except the two runtime files marked
**secret**, which live only in their group-owned volume and are never read back into an API.

### 10. Target-id ledger (slice 03) — `config/mcp/target-ledger.json`, `0600`

| Field | Rule |
|---|---|
| `version` | `1` |
| `current[targetId]` | `{ deploymentId, endpointId, service, state: 'consented' \| 'reserved' }` — `reserved` after a revoke, so re-consenting the same service restores the same id |
| `retired[targetId]` | `{ retiredAt, reason: 'service-changed' \| 'endpoint-dropped' \| 'deployment-deleted' }`; never reissued |

Derivation (D03-8): SHA-256 over `deploymentId \0 endpointId`, then `… \0 service`, then
`… \0 service \0 n`, base32 `[a-z2-7]`, 10 characters then 12; the first candidate neither current
for another pair nor retired. Seeded from slice 02 consents on first start. Unreadable → new
consents refused (`MCP_TARGET_LEDGER_UNAVAILABLE`); existing targets keep rendering.

### 11. Gateway state (slice 03) — `config/mcp/gateway-state.json`, `0600`

`{ version: 1, desiredGeneration, applied: { generation, sha256, at } | null, lastGood: { generation,
at } | null, lastError: string | null, stoppedFailClosed: boolean }`. *(2026-12-18, owner decision on
#745: the persisted shape is `{ version: 1, desiredGeneration, appliedGeneration, appliedHash,
stoppedForSafety?: { at, generation } }`; `stoppedForSafety` is written before Hola attempts to stop
the gateway container for safety (so it is also present when that stop fails) and removed only by a
confirmed apply, and is what lets a restarted Hola tell its own stop from an operator's.)* `generation` increments per
rendered candidate whose sha256 differs from `applied.sha256`. Generated runtime files
(`config.yaml`, candidates) are derived and may be deleted; the same state re-renders them
byte-identically (SC-007).

### 12. Render input (foundation type, slice 03 renders) — [gateway-config.md § Renderer input](./contracts/gateway-config.md#renderer-input-agreed-2026-12-17)

Built per apply, never stored: targets from `mcpDesiredTargets()` (address read now), profiles
from `McpProfileSource.renderProfiles()`, front CIDRs and adapter IP read now, limits from settings.

### 13. Gateway and target status (foundation types in `packages/shared/src/index.ts`)

| Entity | Fields |
|---|---|
| `McpGatewayStatus` | `state: 'disabled' \| 'starting' \| 'healthy' \| 'degraded'`, `reason?`, `desiredGeneration`, `appliedGeneration`, `lastGood?`, `lastError?` (sanitized), `barrier: { profiles: number; since?: string }`, `route: 'emitted' \| 'withheld'`, `routeReason?`, `limits` (`rateLimitPerMinute`, `responseIdleTimeoutSeconds`, `maxInFlightRequests`), `concurrencyBound: 'none' \| 'ingress'` (slice 07: `ingress`), `toolNames: 'not-observed'`, `targets: McpTargetStatus[]` |
| `McpTargetStatus` | `targetId`, `deploymentId`, `endpointId`, `state: 'active' \| 'pending' \| 'degraded' \| 'withdrawn'`, `reason?: 'not-running' \| 'multi-replica' \| 'unreadable' \| 'credential-unavailable' \| 'attachment-refused' \| 'apply-unconfirmed' \| 'excluded'` |

### 14. Access store (slice 04) — `config/mcp/access.json`, `0600`, read fails closed — [mcp-access-service.md](./contracts/mcp-access-service.md)

| Entity | Key | Notes |
|---|---|---|
| Profile | `id` (`^[a-z][a-z0-9-]{0,31}$`; `none`, `hola-*` reserved) | `name`, `grants[]`, timestamps; default deny |
| Profile grant | `(deploymentId, endpointId, targetId)` | `tools: { kind: 'all', acknowledgedAt } \| { kind: 'tools', names[] }`; `state` computed: `current` when `targetId` is the endpoint's current id, else `stale` |
| OAuth binding | `subject` = `sha256(user UUID)` | `userUuid`, `username?`, `profile`; at most one per subject |
| MCP token | `id` (`[a-z2-7]{12}`) | `verifier: sha256:…`, `profile`, `name`, `createdAt`, `expiresAt` (≤ 365 days), `revokedAt?`, `revokedReason?`, `lastUsedAt?` |
| File header | — | `epoch` (32 hex, re-minted by a quarantine), `revision` (monotonic per write); compared with `store.json` `source` at start-up to detect a restore ([§ Restore detection](./contracts/mcp-access-service.md#restore-detection)) |

### 15. Adapter files (foundation writer; slice 04 reads) — [adapter-store.md](./contracts/adapter-store.md)

`store.json` (projection: tokens without names, subjects, profile ids, `barred`, and `source`
= the `epoch`/`revision` of the `access.json` it came from), `config.json`
(issuer, audience, URLs, client id, cache bounds; no secret), `introspection.secret` (**secret**),
`usage.json` (adapter-written: token id → minute). Upstream credential files
`secrets/<targetId>.token` (**secret**, slice 04 writer, slice 03 caller).

### State transitions

**Gateway apply** (one at a time): `idle → rendering → validating → (barrier raised) → written →
confirming → confirmed (bars lowered, stale files deleted) → idle`; `validating ✗ → degraded
(validate-failed), file untouched`; `confirming ✗ → degraded (apply-unconfirmed), bars kept,
retry with backoff`; `barrier ✗ and confirming ✗ → stopped-fail-closed → (next valid candidate
written) → starting → confirming`. *(2026-12-18, #745: `stopped-fail-closed` survives a Hola restart
through the persisted `stoppedForSafety` record; a start that cannot be confirmed returns to
`stopped-fail-closed`. A container stopped with no record reads `gateway-stopped` and is not started;
a fail-closed stop that finds it already stopped leaves it so and writes no record.)*

**Target**: `pending (address not-running) ⇄ active (rendered + confirmed)`; `active → degraded`
(multi-replica, unreadable, credential-unavailable, apply-unconfirmed); `* → withdrawn`
(excluded for teardown, consent revoked, deployment disabled) — withdrawal confirmed or barred
before detach; a new target id replaces a withdrawn one when the service changes.

**Access store** (start-up): `access.json` older than the last projection, from another epoch, or
without a projection → `quarantined` (every token `revoked: restore`, every binding dropped, new
epoch) → projected; otherwise projected as is.

**Token**: `active → revoked` (operator, rotated, profile-deleted, restore) · `active → expired`
(time) — both terminal; rotation creates a new `active` token in the same write.

**Grant**: `current → stale` when its target id is retired or re-minted (never back); `stale` is
inert and reported until an operator removes or replaces it.

**OAuth binding**: `absent → bound → absent`; unbinding removes the projection entry first, then
the Authentik group membership and the user's MCP access tokens (FR-057).

**Barrier** (per profile): `clear → barred(g)` before a narrowing write of generation `g` →
`clear` when a generation ≥ `g` is confirmed; boot bars every profile until the first confirmation.

## Slice 05

*(Added 2026-12-18, slice 05 design; PROPOSED, not implemented.)* Design:
[plan.md § Slice 05 detailed design](./plan.md#slice-05-detailed-design-mcp-gateway-05). Wire types:
[contracts/mcp-control-api.md](./contracts/mcp-control-api.md). Every file is `0600`, written through
`McpFileStore.writePrivateFile` (temp + rename), parsed exhaustively (unknown keys refused), and
travels in `hola-data` backups.

### 16. Operator switch — `config/mcp/provider.json`

`{ version: 1, enabled: boolean, exposure?: 'private' | 'public', publicAcknowledgedAt?,
publicAcknowledgedBy?, changedAt, changedBy?, reason: 'operator' | 'restore' }`. Absent: the host
gate decides alone. Unreadable: effective off (`operator-switch-unreadable`), never on. Effective
on = `HOLA_MCP_ENABLED` is `true` (read at boot) AND `enabled !== false`. `exposure` absent: the
environment seed `HOLA_MCP_EXPOSURE`, else `private`.

### 17. Tool observations — `config/mcp/tool-observations.json`

`{ version: 1, targets: { [targetId]: { names: string[] (upstream names, in listing order, ≤ 2,000),
observedAt, profile?, generation } }, reviews: { [profile]: { [targetId]: { names: string[],
acknowledgedAt, acknowledgedBy? } } } }`. Written only by an operator listing and by the
acknowledgement of an all-tools grant; never a credential. A listing replaces a target's names only
when it is a full view (the listing profile holds all tools on that target and the listing was not
truncated); a narrower listing adds the names it saw and removes only the names its profile holds
by exact grant on that target and did not see (the app no longer offers them; a truncated listing
removes nothing), so an exact-tools listing never hides a tool from the all-tools review (#763). A review is dropped when its all-tools grant is
removed or narrowed, or its profile is deleted; an all-tools grant sent back unchanged keeps its
review. A retired target id's entry is dropped when the ledger retires it, and only while the
ledger is readable.

### 18. Audit log — `config/mcp/audit.jsonl`

One `McpAuditEvent` per line, newest last, at most 2,000 lines (the oldest dropped on rewrite);
closed fields only. The adapter-decision view is not stored: it is read from the adapter container's
log on request.

### State transitions (slice 05)

**Operator switch**: `absent → on | off` (operator) · `on ⇄ off` (operator) · `* → off (restore)`
(the access quarantine). Disable: write → bar all → withhold route → stop the loop → reconcile
detaches. Enable: write → boot order → bars lowered after a confirmed apply. `absent → on` while the
host gate is on changes nothing effective (absent already reads on): enable writes the file and
nothing else (#820).

**Exposure**: `private → public` only with an acknowledgement, Authentik mode and
`HOLA_MCP_DOMAIN` set; `public → private` always.

**Target observation**: `not-observed → listed (generation g)`; a later generation makes it
`stale` until listed again (status reads `listed: false`).

## Slice 06

*(Added 2026-12-20, design.)* No new Hola entity. The pilot adds bundle settings (release env rows,
like any `defaultEnv` key) defined in [contracts/pilot-bundles.md](./contracts/pilot-bundles.md):

| Bundle | Key | Kind | Default | Read by |
|---|---|---|---|---|
| omnigraph | `OMNIGRAPH_MCP_TOKEN` | secret, generated, required | 32-byte hex | the endpoint's `secretEnv` (gateway credential file); the server's actor map as `hola-mcp` |
| omnigraph | `OMNIGRAPH_MCP_DIRECT_ROUTE` | enum `gateway-only` \| `direct`, advanced | `gateway-only` for a fresh install; `upgradeValue: "direct"` on upgrade (OPEN-2 (A), decided 2026-12-20) | the start-up wrapper (Host allow-list) |
| hindsight | `HINDSIGHT_MCP_TOKEN` | secret, generated, required | 32-byte hex | the endpoints' `secretEnv`; `HINDSIGHT_API_MCP_AUTH_TOKEN` in `gateway-only` |
| hindsight | `HINDSIGHT_MCP_DIRECT_ROUTE` | enum as above | as above | the API wrapper and nginx `location /mcp` |
| hindsight | `HINDSIGHT_MCP_BANK_1` | string, required, parameter grammar | `default` | endpoint `bank1` `params.bank` |
| hindsight | `HINDSIGHT_MCP_BANK_2`, `_3` | string, optional, advanced | empty (endpoint ~~`invalid`~~ `unused` until set; *amended 2026-12-27, #767*) | endpoints `bank2`, `bank3` |

**Mode transitions**: `gateway-only ↔ direct` by an operator settings change and redeploy. A value
other than exactly `direct` reads as `gateway-only` (fail closed).

**App-held state the pilot relies on, never written by Hola**: Omnigraph graph policies naming
`hola-mcp` (operator-applied, part of graph data); Hindsight banks (created on first write).

OPEN-2 (A) was chosen (owner, 2026-12-20): `AppEnvVar` gains one optional field, `upgradeValue` (final name): the value
an upgrade assigns a key the running release did not declare, validated as a value of that key.
*Amended 2026-12-20 (#770):* a value remembered from an earlier release of the same deployment comes
first. `EnhancedDeploymentDetail.retainedAppEnv` (optional, internal, never in an API response) maps
each key the active release does not declare, but an earlier one did, to the id of the release whose
`0600` manifest holds its last effective value. Written when an activation (rollback or upgrade)
drops the key, deleted when an activation declares it; values are never copied into the record. On
upgrade, a remembered value that is a valid value of the new version's key wins over `upgradeValue`
and the default. A restore without carry-forward keeps the fresh-install default.

## Slice 07

*(Added 2026-12-27, design.)* Slice 07 adds no product state, unless the owner takes Pending 8 (B),
which adds one setting. It adds three evidence artifacts under `specs/002-mcp-aggregation/qualification/`,
none of which the release decision engine reads (spec Q1).

**`freeze.json`** (written by T801, checked by T802 and re-resolved by T840):

| Field | Type | Meaning |
|---|---|---|
| `frozenAt` | ISO date | when the refs were resolved |
| `candidate` | `{ tag: "cli-v<semver>", commit: <40 hex> }` | the hola release under test |
| `platformImages` | `{ server, web, agentgateway, authentik, authentikWorker?, traefik }` | each `name@sha256:<64 hex>` or `{ unresolved: <reason> }` |
| `bundles` | `[{ app, version, oci: "name@sha256:…", upstreamImages: [...] }]` | the pilot bundles from the official catalog and the two VM fixtures |
| `clients` | `[{ name, version }]` | filled as each client row runs; harness clients marked `harness: true` |
| `appsCommit` | 40 hex | try-hola/apps `main` at freeze |

A ref that differs at T840 stops the run; the difference is recorded, never re-pinned silently.

**`runs/<YYYY-MM-DD>-<candidate>-mcp-<verdict>.json`**: the `bin/vm-qualify` report (schema
`specs/011-launch-baseline-qualification/contracts/qualification-report.schema.json`, phase name
`mcp`), scrubbed, with per-case `detail` (timings for revocation, counters for passthrough and
exactly-once, observed source addresses for exposure). **`runs/<YYYY-MM-DD>-docker-<commit>.md`**:
the Docker lane summary (T820).

**`mcp-qualification.md`** (T880): header (commits, candidate, freeze), the R1–R28 table (result
PASS / FAIL / NOT RUN, lane, evidence link, blocker), M01–M10 status, the FR-001–FR-061 and
SC-001–SC-018 trace, the client matrix (client × auth form × exposure × version × callback × result),
the exposure matrix (private, public, Tailscale: NOT RUN / unsupported), known limits, the owner
brief (T866) and the evidence drafts for issues (T883).

**Conditional, Pending 8 (B) only**: `HOLA_MCP_MAX_IN_FLIGHT` (positive integer; blank means the
default), reported in status; `McpGatewayStatus.concurrencyBound` widens from `'none'` to
`'none' | 'ingress'` with the configured value beside it.
