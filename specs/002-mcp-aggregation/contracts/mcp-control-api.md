# Contract: MCP control-plane API (slice 05)

> **AGREED and implemented in slice 05 (2026-12-19), with the amendments at the end of this file.**
> Proposed 2026-12-18; slice 05 built to it and amends it in the same change where building found a
> reason. It replaces, without widening, the
> "Proposed HTTP surface" table of [mcp-access-service.md](./mcp-access-service.md): every access
> route keeps its path and capability. MCP aggregation stays **not shipped** until slice 07.
> Decisions: [plan.md § Slice 05 detailed design](../plan.md#slice-05-detailed-design-mcp-gateway-05)
> (D05-n); answers: [spec.md § Clarifications, Session 2026-12-18 (slice 05)](../spec.md#session-2026-12-18-slice-05).

## Rules for every route

1. **Authentication.** Every `/api/mcp/*` route needs a control-plane principal (session cookie,
   API key or a contract token that the route's capability admits; contract tokens stay closed by
   default). A Hola MCP token (`hola_mcp_…`) or an access token of the MCP OAuth provider is not a
   control-plane credential: `401` on every route (FR-025; no provider for either is registered in
   `AuthService`).
2. **Authorization** (`getRequiredCapability`, `packages/server/src/middleware/auth.ts:215-315`):
   reads default to "no capability" there, so every admin-only `GET` below gets an explicit row,
   and the non-admin sweep (`__tests__/auth/credential-boundaries.test.ts:318-360`) lists it in
   `ADMIN_READS`.
3. **Cross-site requests.** A cookie-authenticated mutation passes the existing origin guard (spec
   012 F04). No CSRF token is added.
4. **One-time secrets.** Only `POST /api/mcp/tokens` and `POST /api/mcp/tokens/:id/rotate` return a
   token, as `token` in the body; both set `cache-control: no-store`. `POST /api/mcp/tool-listings`
   takes a credential in the body and also answers `no-store`. A credential or token never
   appears in a path, a query string, a response other than those two, a log line, an event, an
   audit line, a diagnostic or the support bundle.
5. **Errors.** `{ error: { code, message, action?, reason?, requestId } }` through
   `mapErrorToResponse` (`middleware/error-mapping.ts:248`). `message` and `action` are fixed
   strings or built from ids, never from upstream text; `reason` is a closed code (an adapter
   reason, a provider reason, a settings problem). Nothing sent by the client is echoed back.
6. **Ids in paths** are decoded with `decodePathSegment` and checked against their grammar
   (`MCP_PROFILE_ID`, the token id `[a-z2-7]{12}`, a UUID for `userUuid`) before any lookup.
7. **Events.** A state change publishes `mcp_update` on `/api/events` (below); mutations do not
   publish their payloads.

## Routes

| # | Method | Path | Capability | Request | Response | Errors |
|---|---|---|---|---|---|---|
| 1 | GET | `/api/mcp/status` | authenticated | — | `McpStatusResponse` | — (an unreadable part reads `unknown` with a reason, never healthy) |
| 2 | GET | `/api/mcp/targets` | authenticated | — | `McpTargetRow[]` | — |
| 3 | PUT | `/api/mcp/provider` | `manage:system` | `McpProviderUpdate` | `McpProviderUpdateResponse` (amendment 4) | `MCP_NOT_INSTALLED` 409, `MCP_LEGACY_ISOLATION` 409, `MCP_PUBLIC_UNACKNOWLEDGED` 400, `MCP_PUBLIC_REFUSED` 409, `MCP_DOMAIN_UNSET` 409, `MCP_OPERATOR_SWITCH_UNAVAILABLE` 503, `VALIDATION_ERROR` 400 |
| 4 | POST | `/api/mcp/reconcile` | `manage:system` | — | 202 `{ requestedAt, desiredGeneration }` | `MCP_DISABLED` 409 |
| 5 | GET | `/api/mcp/profiles` | `manage:grants` | — | `McpProfile[]` | `MCP_ACCESS_STORE_UNAVAILABLE` 503 |
| 6 | POST | `/api/mcp/profiles` | `manage:grants` | `{ id, name }` | 201 `McpProfile` | `MCP_PROFILE_EXISTS` 409, `MCP_PROFILE_RESERVED` 400, `MCP_ACCESS_STORE_UNAVAILABLE` 503, `MCP_PROJECTION_FAILED` 503, `VALIDATION_ERROR` 400 |
| 7 | PATCH | `/api/mcp/profiles/:id` | `manage:grants` | `{ name }` | `McpProfile` | `MCP_PROFILE_NOT_FOUND` 404, 503s, `VALIDATION_ERROR` |
| 8 | PUT | `/api/mcp/profiles/:id/grants` | `manage:grants` | `{ grants: McpProfileGrant[] }` | `McpProfile` | `MCP_GRANT_TARGET_UNKNOWN` 400, `MCP_ALL_TOOLS_UNACKNOWLEDGED` 400, `MCP_PROFILE_NOT_FOUND` 404, 503s, `VALIDATION_ERROR` |
| 9 | DELETE | `/api/mcp/profiles/:id` | `manage:grants` | — | 204 | `MCP_PROFILE_NOT_FOUND` 404, 503s |
| 10 | GET | `/api/mcp/bindings` | `manage:users` | — | `McpSubjectBinding[]` | 503 |
| 11 | PUT | `/api/mcp/bindings/:userUuid` | `manage:users` | `{ profile }` | `McpSubjectBinding` | `MCP_OAUTH_UNAVAILABLE` 409, `MCP_PROFILE_NOT_FOUND` 404, 503s, `VALIDATION_ERROR` |
| 12 | DELETE | `/api/mcp/bindings/:userUuid` | `manage:users` | — | 204 | `MCP_BINDING_NOT_FOUND` 404, 503s |
| 13 | GET | `/api/mcp/tokens` | `manage:grants` | — | `McpTokenMetadata[]` | 503 |
| 14 | POST | `/api/mcp/tokens` | `manage:grants` | `{ name, profile, expiresInDays? }` (1–365, default 90) | 201 `McpTokenCreated`, `no-store` | `MCP_TOKEN_LIMIT` 409, `MCP_PROFILE_NOT_FOUND` 404, 503s, `VALIDATION_ERROR` |
| 15 | POST | `/api/mcp/tokens/:id/rotate` | `manage:grants` | — | 201 `McpTokenCreated`, `no-store` | `MCP_TOKEN_NOT_FOUND` 404, `MCP_TOKEN_REVOKED` 409, 503s |
| 16 | DELETE | `/api/mcp/tokens/:id` | `manage:grants` | — | 204; idempotent for a revoked token | `MCP_TOKEN_NOT_FOUND` 404, 503s |
| 17 | POST | `/api/mcp/tool-listings` | `manage:grants` | `{ credential }` | `McpToolListing`, `no-store` | `MCP_DISABLED` 409, `MCP_LISTING_UNAUTHORIZED` 422 (+ adapter `reason`), `MCP_LISTING_UNAVAILABLE` 503 (+ `reason`), `MCP_LISTING_TOO_LARGE` 502, `VALIDATION_ERROR` 400 |
| 18 | GET | `/api/mcp/tool-listings` | `manage:grants` | — | `McpToolObservations` | — |
| 19 | GET | `/api/mcp/audit` | `manage:grants` | `?source=control\|decisions` (default `control`), `&limit=1..500` (default 100), `&before=<RFC 3339>` | `McpAuditPage` | `MCP_AUDIT_UNAVAILABLE` 503, `VALIDATION_ERROR` |
| 20 | GET | `/api/mcp/client-setup` | `manage:grants` | — | `McpClientSetup` | `MCP_DISABLED` 409 |

Existing routes slice 05 uses, unchanged in shape:

| Method | Path | Capability | MCP use |
|---|---|---|---|
| POST | `/api/deployments/:id/grants` | `manage:grants` | `{ mcpConsents: ["<endpointId>", …] }` enables the deployment's participation and consents ([mcp-contract.md](./mcp-contract.md)) |
| DELETE | `/api/deployments/:id/grants/mcp:<endpointId>` | `manage:grants` | revoke one endpoint's consent |
| DELETE | `/api/deployments/:id/grants/mcp:*` | `manage:grants` | disable the deployment's MCP participation |
| PATCH | `/api/deployments/:id/config` | `write:deployments` | a key bound by an endpoint's `params` is re-resolved (D05-8); new error `MCP_PARAM_VALUE_INVALID` 400; `warnings[]` gains `{ code: 'MCP_RECONSENT_REQUIRED', endpointId }` |
| GET | `/api/system/diagnostics` | `manage:system` | gains the `mcp` area (D05-12) |
| GET | `/api/contracts` | authenticated | `mcp@1` rollup unchanged; `platformProvider` gains the reasons below |

## Types (`packages/shared/src/index.ts`, after the MCP block)

```ts
export type McpExposure = 'private' | 'public';

/** `McpProviderState.reason` gains two members (additive). */
//   | 'not-installed'        host gate off: HOLA_MCP_ENABLED is not true
//   | 'operator-disabled'    host gate on, operator switch off
//   | 'operator-switch-unreadable'

export interface McpProviderUpdate {
  enabled?: boolean;
  exposure?: McpExposure;
  /** Required, and must be true, when `exposure` becomes 'public'. */
  acknowledgePublicExposure?: boolean;
}

export interface McpStatusResponse {
  hostGate: { enabled: boolean; warning?: string };          // warning: a value that is not true/false/blank
  operatorSwitch:
    | { state: 'absent' }                                     // no file: the host gate decides
    | { state: 'on' | 'off'; reason: 'operator' | 'restore'; changedAt: string; changedBy?: string }
    | { state: 'unreadable' };
  effective: 'on' | 'off';
  provider: McpProviderState;
  exposure: { mode: McpExposure; source: 'operator' | 'environment' | 'default'; publicAcknowledgedAt?: string };
  endpoint: { url?: string; route: 'emitted' | 'withheld'; routeReason?: string };
  settingsProblems: string[];                                 // names from resolveMcpSettings, never values
  auth: {
    holaTokens: boolean;
    oauth: { state: 'ready' | 'unavailable' | 'not-offered'; issuer?: string; clientId?: string };
  };
  gateway?: McpGatewayStatus;                                 // absent while the host gate is off
  access?: { state: 'starting' | 'ready' | 'unavailable'; reason?: string };
  counts: {
    targets: { active: number; pending: number; degraded: number; withdrawn: number };
    pendingConsent: number;                                   // endpoints declared/changed and not consented
    profiles: number; activeTokens: number; bindings: number;
  };
  tools: {
    observed: 'not-observed' | 'partial' | 'complete';
    lastListingAt?: string;
    longNames: number;                                        // > 64 characters (FR-055)
    reviewsPending: number;                                   // all-tools targets with new names
  };
  checkedAt: string;
}

/** `McpGatewayStatus.toolNames` widens from 'not-observed' to the coverage above (same values). */

export interface McpTargetRow {
  deploymentId: string;
  deploymentName?: string;
  app: string;
  endpointId: string;
  targetId?: string;                                          // once consented
  participation: McpParticipationState;                       // `unused` (added 2026-12-20, #767) is neutral
  target?: McpTargetStatus;                                   // from the gateway, when built
  appState: DeploymentStatus;                                // the app's own status, kept separate
  tools?: { count: number; longNames: number; listed: boolean; observedAt: string };
  grantedProfiles: number;                                    // a count; ids are admin-only
}

export interface McpToolListing {
  listedAt: string;
  profile?: string;                                           // resolved label; absent when unknown
  generation: number;
  protocolVersion: string;
  targets: { targetId: string; deploymentId: string; endpointId: string; tools: { name: string; publicName: string; long: boolean }[] }[];
  unmatched: number;                                          // names with no known target prefix (counted only)
  notCovered: string[];                                       // active target ids this listing did not see
  truncated: boolean;                                         // a bound was reached
  reviews: { profile: string; targetId: string; added: string[] }[];
}

export interface McpToolObservations {
  targets: { targetId: string; names: string[]; observedAt: string; profile?: string; generation: number }[];
  reviews: { profile: string; targetId: string; acknowledgedAt: string; acknowledgedBy?: string; added: string[] }[];
}

export type McpAuditAction =
  | 'provider.enable' | 'provider.disable' | 'exposure.set' | 'reconcile.request' | 'gateway.apply'
  | 'profile.create' | 'profile.rename' | 'profile.grants' | 'profile.delete'
  | 'binding.create' | 'binding.delete'
  | 'token.create' | 'token.rotate' | 'token.revoke'
  | 'restore.quarantine'
  | 'grant.mcp-consent' | 'grant.mcp-revoke' | 'grant.mcp-disable'
  | 'params.reconsent' | 'tools.list';

export interface McpAuditEvent {
  at: string;
  action: McpAuditAction;
  by?: string;
  target?: string;                     // profile id, token id, `oauth:<12 hex>`, `<deploymentId>/<endpointId>`
  outcome?: 'ok' | 'refused' | 'failed' | 'confirmed' | 'validate-failed' | 'apply-unconfirmed' | 'stopped-fail-closed';
  reason?: string;                     // a closed code
  generation?: number;
  counts?: { targets?: number; tools?: number };
}

export interface McpDecisionEntry {    // the adapter's whitelisted fields only (mcp-auth/log.ts)
  time: string; correlationId: string; status: number; reason?: string;
  profile?: string; principal?: string; tokenId?: string; via?: string; revision?: number; latencyMs: number;
}

export type McpAuditPage =
  | { source: 'control'; events: McpAuditEvent[]; truncated: boolean }
  | { source: 'decisions'; entries: McpDecisionEntry[]; truncated: boolean; adapter: 'read' | 'absent' | 'unreadable' };

export interface McpClientSetup {
  endpoint: string;                    // https://<HOLA_MCP_DOMAIN>/mcp
  exposure: McpExposure;
  configurations: {
    id: 'streamable-http-bearer' | 'streamable-http-x-api-key' | 'typescript-sdk-token';
    label: string;
    proof: 'harness';                  // what proved it (cites a passing joint or O11 row); named clients are never 'harness'
    proofRow: string;                  // the row that ran it, e.g. 'J1' (#763)
    snippet: string;                   // contains the literal placeholder <HOLA_MCP_TOKEN>, never a token
  }[];
  oauth?: { issuer: string; clientId: string; redirectUris: string[]; scope: 'hola:mcp'; proof: 'harness' };
  namedClients: { name: string; status: 'NOT RUN'; note: string }[];   // qualified in slice 07
  notes: string[];                     // fixed strings: list refresh, protocol versions, last-used lag
}

export type SSEMcpUpdateEvent = {
  type: 'mcp_update';
  data: { effective: 'on' | 'off'; gatewayState?: McpGatewayStatus['state']; reason?: string;
          desiredGeneration?: number; appliedGeneration?: number; at: string };
};
```

`API.mcp` constants (`packages/shared/src/index.ts:12`) name every path above; every route is an
`API_ENDPOINTS` entry (`packages/shared/src/docs/api-explorer.ts:156`) with its capability, so
`/api/openapi.json` lists it.

## Error codes added by slice 05

| Code | HTTP | When | `action` |
|---|---|---|---|
| `MCP_NOT_INSTALLED` | 409 | enable while `HOLA_MCP_ENABLED` is not `true` | Set `HOLA_MCP_ENABLED=true`, add `mcp` to `COMPOSE_PROFILES`, run `hola update` |
| `MCP_PUBLIC_UNACKNOWLEDGED` | 400 | `exposure: 'public'` without `acknowledgePublicExposure: true` | Confirm public exposure explicitly |
| `MCP_PUBLIC_REFUSED` | 409 | `public` under `HOLA_AUTH_MODE=none` | Public exposure needs Authentik |
| `MCP_DOMAIN_UNSET` | 409 | `public` while `HOLA_MCP_DOMAIN` is unset | Set `HOLA_MCP_DOMAIN` and run `hola update` |
| `MCP_OPERATOR_SWITCH_UNAVAILABLE` | 503 | `provider.json` cannot be written | (diagnostics `mcp-provider`) |
| `MCP_DISABLED` | 409 | reconcile, listing or client setup while effective is off | Enable MCP first |
| `MCP_LISTING_UNAUTHORIZED` | 422 | the gateway refused the credential (`reason` = adapter reason) | Use a current token of a profile that holds the targets |
| `MCP_LISTING_UNAVAILABLE` | 503 | gateway or adapter unreachable, starting, or barred (`reason`) | See `hola mcp status` |
| `MCP_LISTING_TOO_LARGE` | 502 | a bound was exceeded before the first page completed | — |
| `MCP_AUDIT_UNAVAILABLE` | 503 | `audit.jsonl` unreadable | (diagnostics `mcp-provider`) |
| `MCP_PARAM_VALUE_INVALID` | 400 | a config PATCH gives a `params`-bound key a value the placeholder grammar refuses | Use a value matching `^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}$` ([mcp-manifest-block.md](./mcp-manifest-block.md), the finalize rule) |

The access codes of [mcp-access-service.md § Amendments 2](./mcp-access-service.md#amendments-from-the-slice-04-implementation-2026-12-17)
keep their statuses. The grant codes of [mcp-contract.md](./mcp-contract.md) are unchanged.

## Redaction

| Surface | Rule |
|---|---|
| status, targets, diagnostics, events | built from closed fields: states, counts, ids, closed reason codes; no tool names in status or events; `lastError` is slice 03's sanitized string |
| audit (control) | closed `McpAuditEvent` fields; `by` is the control-plane principal's name as grant history records it |
| audit (decisions) | only the `McpDecisionEntry` fields, re-run through `redactDeep`; lines that do not parse are dropped and counted |
| tool listing | the credential is used in memory and dropped; the audit records profile and counts |
| errors | rule 5 above |
| CLI | the token is printed once (see [mcp-cli.md](./mcp-cli.md)); everything else goes through the same types |
| support bundle | the `mcp` section is `McpStatusResponse` run through `redactDeep`; no listing names, token names, usernames or subject hashes |
| shared rule | `mcp-token`: `hola_mcp_[A-Za-z0-9_-]+` → `[REDACTED:mcp-token]` (`@hola/shared` `redact.ts`, spec 016 `redaction.md`) |

## Amendments from the slice 05 implementation (2026-12-19)

Slice 05 built to this file. Each item below is where the implementation differs from, or settles
something the text above left open; the implementation is the reference for them. Routes 1–20, their
capabilities and error codes were checked against `control-routes.ts`, the route tests
(`mcp/control-routes-*.test.ts`), `auth/mcp-control-capabilities.test.ts` and
`auth/mcp-openapi.test.ts`, and passed (2026-12-19). MCP aggregation stays **not shipped**.

1. **Client setup: the row citation is `proofRow`.** `proof` stays `'harness'`, and each configuration
   carries the row that ran it in `proofRow` (e.g. `J1`); the label names the form only. A configuration
   appears only when its row passed. (Until #763 the citation was text in the label.)
2. **`mcpWarnings` sits beside `warnings`.** The `PATCH /api/deployments/:id/config` response gains
   `mcpWarnings?: { code: 'MCP_RECONSENT_REQUIRED'; endpointId: string }[]` (`packages/shared/src/index.ts`);
   the existing `warnings[]` is unchanged.
3. **`not-installed` is a status reason only; the routes answer `MCP_NOT_INSTALLED`.** While the host gate
   is off, status reports the provider as `available` with reason `not-installed`; it is never an operator
   switch state. Enabling, and the routes that cannot work without the gateway or the access store,
   answer `MCP_NOT_INSTALLED` `409` with the host step in `action`.
4. **`setEnabled` is idempotent.** Enabling when MCP is already effectively on, or disabling when it is
   already off, returns without error and without re-running the boot order or the stop sequence
   (`runtime.ts`); the route answers with the current status. *(Amended 2026-12-29, #820.)* With the
   host gate on and no operator switch recorded, MCP is already on, and enabling records the choice:
   it writes `{ enabled: true, reason: 'operator' }` to `provider.json` and records one
   `provider.enable`, and still runs no boot order (the gateway is not restarted); under legacy app
   network isolation it is refused with `MCP_LEGACY_ISOLATION`, like any enable. Enabling what the
   switch already says is on, or disabling what is already off, writes and audits nothing. The answer
   is `McpProviderUpdateResponse`: `McpStatusResponse` plus, when the request carried `enabled`,
   `changed` (the effective state changed) and `recorded` (the switch was written and audited).
   Disabling with no switch recorded writes the switch off, `changed: true, recorded: true`.
5. **Decision audit pages carry `dropped`.** `McpAuditPage` for `source: 'decisions'` gains
   `dropped: number`: the count of lines that did not parse and were left out (rule in § Redaction).
6. **Install consent is audited as `grant.mcp-consent`.** A consent given with the install request is
   recorded with the same action as one given on `POST /api/deployments/:id/grants`, with `by` the
   installing principal.
7. **`MCP_ACCESS_STORE_UNAVAILABLE` is `503`.** The "503s" in routes 5–16 are this one code, on every
   access route that reads or writes the store.
8. **`x-hola-capability` in OpenAPI.** Every MCP operation in `/api/openapi.json` carries the extension
   `x-hola-capability`: the capability the guard requires, or `authenticated` where it requires none
   (status and targets). `auth/mcp-openapi.test.ts` asserts it equals `getRequiredCapability`.
9. **UI placement.** The MCP support line appears in the install wizard header, not on catalog cards,
   because the catalog index has no `mcp` field yet (a try-hola/apps follow-up, T602 item 3). The wizard
   reads `mcp` from the create-draft response, which carries the bundle's block (#763; before that it read
   the stored draft a second time).

Not proven by this amendment: any named client, a real host, public reachability (slice 07); the
tool-call half of FR-038 (no usable gateway log, research.md § Slice 05 results).

## Amendment: the `unused` participation state (2026-12-20, #767)

An endpoint whose optional `params`-bound setting is empty no longer reads `invalid:
param-value-invalid` (spec.md § Session 2026-12-20, #767; data-model.md §3 and §7).

1. **Types.** `McpEndpointResolution` gains `{ status: 'unused'; setting: string }` (`setting` is the
   env key, never a value). `McpParticipationState.state` gains `'unused'`, with no `reason`.
2. **Status and targets (routes 1 and 2).** A `McpTargetRow` may carry `participation.state: 'unused'`.
   It is not a problem: `counts.pendingConsent` and every other count leave it out, and no
   `settingsProblems` entry names it.
3. **Consent.** `POST /api/deployments/:id/grants` (and install and promote `mcpConsents`) refuse an
   unused endpoint with `MCP_ENDPOINT_UNUSED` `400` naming the empty setting; an id that is also
   `invalid` answers `MCP_ENDPOINT_INVALID` first. `PATCH /api/deployments/:id/config` accepts an empty
   value for an optional bound setting (only a required one, or a malformed value, is
   `MCP_PARAM_VALUE_INVALID`).
4. **Surfaces.** The CLI prints the state as `unused` and `hola mcp target enable --all-declared` skips
   it; the web shows "Not in use" in a neutral pill with the empty setting named, offers no consent
   button, and the install wizard shows the endpoint's box disabled and never sends it.
