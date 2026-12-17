# `mcp@1` capability contract (PROPOSED)

> **PROPOSED, NOT YET SUPPORTED.** No server release honours `mcp@1`; an `accepts: ["mcp@1"]`
> today is dropped as an unknown ref with a warning. Owner: slice 02. ADR: ADR 0004 §14
> (appended as PROPOSED, pending owner ratification).

## Table entry

Proposed addition to `CONTRACTS` in `packages/shared/src/contracts.ts` (modelled on `auth@1`,
`contracts.ts:147-155`):

```ts
// PROPOSED — not in the table yet.
{
  id: 'mcp',
  version: 1,
  shape: 'provisioned',
  providerKind: 'platform',
  participation: 'declared',
  acceptorBlock: 'mcp',
  summary: 'Aggregate application MCP tools behind one authenticated endpoint.',
}
```

- **No `providerGrant`.** The privilege is on the acceptor side (exposing an app's tools), so it is
  answered by MCP enablement and per-endpoint consent, not by a provider grant kind.
- **`providerKind: 'platform'`.** The provider is the platform's gateway; `coerceRefs` already drops a
  catalog `provides` naming a platform contract (`packages/server/src/services/core/contracts.ts:46-49`).
- **`provisioned`.** The server wires a channel (the `mcp` attachment) and a per-endpoint upstream
  credential and steps out of the data path; it mints no contract token, and `platformTarget` /
  `mintContractEnv` (brokered-only) are unaffected.
- **Plural participation** (ADR 0004 §9). `auth@1` stays the only singular acceptor block.
- **Rollup.** `/api/contracts` enumerates `CONTRACTS`, so `mcp@1` appears automatically; its provider
  row reports the platform gateway as enabled / disabled / degraded, never as an app instance.

## Participation states (per deployment, per endpoint)

| State | Meaning | Reachable? |
|---|---|---|
| `declared` | release declares the endpoint and `accepts: ["mcp@1"]` | No |
| `pending-consent` | operator enabled MCP, endpoint new or widened since last consent | No |
| `consented` | consent recorded for this release's snapshot | Yes, once running and attached |
| `active` | target loaded and confirmed (`configReload` synchronized) | Yes |
| `degraded` | consented, but endpoint unreachable / init failing | Not advertised |
| `unavailable` | blocked by a platform condition; reason required (`legacy-isolation`, `provider-disabled`, `attachment-refused`, `secret-unresolved`) | No |

## Consent record (sketch)

```ts
// PROPOSED — field names fixed by slice 02.
interface McpEndpointConsent {
  endpointId: string;          // manifest mcp[i].id
  releaseId: string;           // the release this answers
  snapshot: {                  // what was consented; enforced as an intersection
    service: string;
    port: number;
    path: string;
    authMode: 'none' | 'bearer';
    secretEnv?: string;        // name only, never the value
  };
  consentedAt: string;
  consentedBy: string;         // principal id
}

interface McpEnablement {
  enabled: boolean;
  consents: McpEndpointConsent[];
}
```

## Delta rules on promote / rollback (FR-048)

| Change between consented snapshot and new release | Classification | Effect |
|---|---|---|
| Endpoint removed | narrowing | withdrawn automatically (barrier, then target removal) |
| New endpoint id | widening | `pending-consent`; not activated |
| `service`, `port`, `path`, `authMode` or `secretEnv` changed | widening | `pending-consent`; previous target withdrawn |
| Secret **value** changed, same `secretEnv` | neither | credential file rotated (SECRET-1) |
| Promote reverted before `up` | — | consent state reverts with the other grant fields (spec 014) |

Whether this lives as a new `GrantRef.kind` in the existing grant machinery or as a sibling
store is slice 02's call; either way it appears in `grantHistory`.
