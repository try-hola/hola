# `mcp@1` capability contract

> **Status: IMPLEMENTED by slice 02 (2026-12-17, branch `002-mcp-slice02-contract-consent`); not
> yet released.** The server now carries the `mcp@1` table entry, the plural block's reader,
> publish-time coercer and finalize-time resolver, enablement and per-endpoint consent as grant
> kind `mcp` (create, promote, add, revoke, disable, rollback prune, unstarted-promote revert), the
> `mcp` attachment row and the provider and participation states, all as written below. Slice 02
> starts no gateway and exposes nothing: `active`, `degraded` and `healthy` are slice 03's. A
> server release that predates this code drops `accepts: ["mcp@1"]` as an unknown ref with a
> warning, and the try-hola/apps schema change is held until the hola release that honours it.
> ADR: ADR 0004 §14, ratified by the owner 2026-12-17. Owner: slice 02. Decisions D02-n:
> [plan.md § Slice 02 detailed design](../plan.md#slice-02-detailed-design-mcp-gateway-02);
> entities: [data-model.md](../data-model.md). The 2026-12-16 PROPOSED sketch is superseded by this
> file; its delta table is kept below in its fixed form.

## Table entry (`packages/shared/src/contracts.ts`, `CONTRACTS`)

```ts
{
  id: 'mcp',
  version: 1,
  shape: 'provisioned',
  providerKind: 'platform',
  participation: 'declared',
  acceptorBlock: 'mcp',
  summary: 'Aggregate application MCP tools behind one authenticated endpoint.',
}
// export const MCP_CONTRACT_REF = 'mcp@1';
```

- **No `providerGrant`, no `consumes` meaning.** The privilege is on the acceptor side (exposing
  an app's tools), answered by enablement and per-endpoint consent. `consumes: mcp` and a catalog
  `provides: ["mcp@1"]` grant nothing (the latter is dropped by `coerceRefs`: `providerKind`
  `platform`). There is no catalog provider role and no provider grant kind.
- **Unknown versions fail closed.** `mcp@2` (or any unknown ref) is dropped with a warning: the
  app participates in nothing, and its ordinary install is unchanged.
- **`provisioned`, no token.** The server wires a channel (the `mcp` attachment) and, from slice 04,
  a per-endpoint upstream credential file; it mints no contract token; `platformTarget`'s brokered
  contract channel is unaffected.
- **Plural participation** (ADR 0004 §9), plural only (D02-1); `auth@1` stays the one singular block.
- **Both halves required.** `accepts: ["mcp@1"]` without a valid block registers no endpoint and is
  reported; a block without `accepts` is reported (`findUndeclaredAcceptorBlocks`) and registers
  nothing. Neither is repaired.
- **Rollup.** `/api/contracts` enumerates `CONTRACTS`, so `mcp@1` appears automatically, with
  `providers` always empty and a `platformProvider` state (below).

## Provider state (rollup `platformProvider`)

| State | Meaning | Produced by |
|---|---|---|
| `available` | supported on this host, provider off — the default (`HOLA_MCP_ENABLED` unset/false) | slice 02 |
| `enabled` | provider switched on; gateway health not yet observed | slice 02 |
| `healthy` / `degraded` | gateway observed | slice 03 |
| `denied` | host refuses MCP; reason `legacy-isolation` | slice 02 |

*(Added 2026-12-18, slice 05 design, PROPOSED; plan.md D05-1.)* "Provider switched on" becomes
two keys: the host gate (`HOLA_MCP_ENABLED=true`, the `mcp` Compose profile) and the operator
switch (`config/mcp/provider.json`, changed through `PUT /api/mcp/provider`). `available` gains
reasons: `not-installed` (host gate off), `operator-disabled` (host gate on, switch off; also after a
restore) and `operator-switch-unreadable` (fails closed: treated as off). Participation's `denied:
provider-disabled` covers all three. The rest of this table is unchanged.

## Participation states (per deployment, per endpoint)

| State | Meaning | Reachable? |
|---|---|---|
| `declared` | release declares the endpoint and `accepts: ["mcp@1"]`; deployment not enabled | No |
| `invalid` | finalize-time resolution failed (reason) — never consentable | No |
| `pending-consent` | enabled; endpoint new or changed since its last consent | No |
| `consented` | consent snapshot equals the active release's resolved endpoint; conditions met | channel attached; target rendered from slice 03 |
| `active` / `degraded` | target loaded / failing (slice 03) | Yes / not advertised |
| `denied` | consent held but blocked: `legacy-isolation`, `provider-disabled`, `attachment-refused`, `not-running`, `multi-replica` | No |

## Consent record (grant kind `mcp`, D02-3)

Stored on the deployment record as grant-state fields beside `grantedContracts` and
`grantedElevated` (`GRANT_STATE_FIELDS`), so history, delta, revert and both locks apply:

```ts
interface McpEndpointConsent {
  endpointId: string;        // manifest mcp[i].id
  releaseId: string;         // release the consent (or its last carry) answered
  targetId: string;          // [a-z2-7]{10,12}, persisted at first consent (D02-11)
  snapshot: {
    service: string;
    port: number;
    path: string;            // concrete: install-time parameters substituted
    authMode: 'none' | 'bearer';
    secretEnv?: string;      // key name only, never the value
  };
  consentedAt: string;
  consentedBy?: string;
}
// EnhancedDeploymentDetail: mcpEnabled?: true; mcpConsents?: McpEndpointConsent[]
// GrantRef.kind: 'contract' | 'elevated' | 'legacy' | 'mcp'; grant id `mcp:<endpointId>`
```

## Operations and their refusals

| Operation | Where | Effect | Refused when |
|---|---|---|---|
| Opt in at install | `CreateDeploymentFromDraftRequest.mcpConsents: string[]` | `mcpEnabled: true`, one consent per id, history `consented` | `legacy` isolation (`MCP_LEGACY_ISOLATION`), id not declared (`GRANT_NOT_DECLARED`), endpoint invalid (`MCP_ENDPOINT_INVALID`), endpoint unused (`MCP_ENDPOINT_UNUSED`, *added 2026-12-20, #767*) — before anything is staged |
| Answer an upgrade | `PromoteDeploymentRequest.mcpConsents` | consents the delta's `added` MCP refs; unanswered ones stay `pending-consent` and **do not block** the upgrade | `legacy` isolation (`MCP_LEGACY_ISOLATION`), endpoint invalid in the target (`MCP_ENDPOINT_INVALID`), endpoint unused in the target (`MCP_ENDPOINT_UNUSED`, *added 2026-12-20, #767*), any other id the upgrade does not add (`GRANT_ANSWER_UNKNOWN`, the promote convention) — before anything is staged |
| Enable / consent later | `AddDeploymentGrantsRequest.mcpConsents` (`POST /api/deployments/:id/grants`) | as install; re-applied by a reconciler pass scheduled after the record is written (not awaited by the request), **no app restart** | as above |
| Revoke one | `DELETE /api/deployments/:id/grants/mcp:<endpointId>` | consent removed, history `revoked` | not held (`GRANT_NOT_HELD`) |
| Disable | `DELETE …/grants/mcp:*` (service method `disableMcp`) | every consent revoked, `mcpEnabled` cleared | — |
| *(2026-12-18, slice 05, PROPOSED)* Change a `params`-bound setting | `PATCH /api/deployments/:id/config` | the endpoint is re-resolved; a changed concrete path is a widening: `pending-consent`, target withdrawn, response warning `MCP_RECONSENT_REQUIRED` | value fails the placeholder grammar (`MCP_PARAM_VALUE_INVALID`) — before anything is written |

All are admin-only (`requireGrantCapability`, spec 012 FR-038) and run under the deployment's
grant lock. Existing installs start disabled; a server upgrade never enables anything. The
provider switch being off does not refuse a consent (the operator may prepare); the endpoint is
`denied: provider-disabled` until it is on.

## Delta rules on promote and rollback (FR-048)

| Change between a held consent and the target release | Classification | Effect |
|---|---|---|
| Endpoint absent from the target, or `invalid` there | narrowing | `dropped` (promote: in the delta; rollback: pruned under the grant lock, D02-4) |
| New endpoint id | widening | `added`; `pending-consent` until answered |
| Any snapshot field differs (`service`, `port`, concrete `path`, `authMode`, `secretEnv`) | widening | old consent `dropped`, endpoint `added` |
| Equal snapshot | — | `carried` (`releaseId` updated) |
| Secret **value** changed, same `secretEnv` | neither | credential file rotated (slice 04) |
| Promote reverted before `up` | — | MCP fields restored with the other grant fields (spec 014, `planGrantRevert`) |

Enforcement never depends on the record being pruned: the effective set is always the held
consents intersected, by equal snapshot, with the active release's resolved endpoints.
