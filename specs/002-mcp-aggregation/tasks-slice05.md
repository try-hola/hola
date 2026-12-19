---

description: "Task list for slice 05 (MCP Gateway 05): operator experience — control API, SDK, CLI, web, status, tool listing, audit, diagnostics and documentation"
---

# Tasks: MCP Aggregation — Slice 05 (MCP Gateway 05): operator experience, CLI/SDK/API, status, audit and documentation

**Input**: Design documents from `specs/002-mcp-aggregation/` — [plan.md § Slice 05 detailed design](./plan.md#slice-05-detailed-design-mcp-gateway-05),
[plan.md § Slice 05 acceptance](./plan.md#slice-05-acceptance-o1o14), [spec.md](./spec.md) (§ Clarifications, Session
2026-12-18 (slice 05)), [data-model.md § Slice 05](./data-model.md#slice-05),
[contracts/mcp-control-api.md](./contracts/mcp-control-api.md), [contracts/mcp-cli.md](./contracts/mcp-cli.md),
[contracts/mcp-access-service.md](./contracts/mcp-access-service.md), [contracts/mcp-contract.md](./contracts/mcp-contract.md),
[quickstart.md § Slice 05](./quickstart.md#slice-05). Earlier slices: [tasks.md](./tasks.md) (02),
[tasks-slice03.md](./tasks-slice03.md), [tasks-slice04.md](./tasks-slice04.md).

**Scope**: one pull request on top of `main` at or after `3f7d982` (slices 02–04 merged). The
control-plane HTTP routes and their capability rows; the operator switch and exposure; status,
targets, reconcile and the `mcp_update` event; the access routes (profiles, exact-tool grants,
tokens with one-time reveal and rotation, OAuth bindings); the operator-requested tool listing and
what it feeds; per-deployment consent surfaces and `params` re-resolution; the audit log and view;
the `mcp` diagnostics area and support-bundle section; the SDK `mcp` group; `hola mcp …`; the web
Settings → MCP page, deployment MCP section, install and upgrade consent step and catalog support
line; client setup; the docs set; blank-means-unset tests; the two #751 fixes. Out: named MCP
clients, a real host, public reachability, the launch verdict (07); the pilot and the catalog-index
field (06); group-level OAuth bindings (owner chose per-user only for now, 2026-12-18; follow-up issue); any claim that MCP aggregation is
shipped.

**Tests**: required. Slice 05's exit gates (plan.md § Slices → Slice 05: M08, M10 slice 05 half;
FR-014 restore surface, FR-025, FR-029, FR-034–036, FR-038, FR-049 surfaces, FR-055 and SC-002
warning half, FR-058, SC-010 surfaces; acceptance rows O1–O14) each map to at least one task in
[§ Requirement map](#requirement-map). Write each outcome's tests first and see them fail. Docker-
and Authentik-gated rows are reported NOT RUN when not run, never passed from a mock run; no named
MCP client is exercised here.

**Organization**:

| Phase | Outcome (what an operator or client can observe) | Spec story |
|---|---|---|
| 2 | Foundations: shared types, the switch, the audit log, capability rows, the redaction rule | — |
| 3 | The operator switches MCP on and off and chooses exposure; off fails closed; a restore leaves it off | US3, US6 |
| 4 | Status, targets and reconcile tell the truth, and update live | US5 |
| 5 | Profiles with exact tools, one-time tokens, OAuth bindings over HTTP | US3 |
| 6 | An operator lists tools with their own credential; warnings, coverage and reviews follow | US5, US3 |
| 7 | Per-deployment enablement, consent and parameters stay explicit | US2, US4 |
| 8 | Audit view, diagnostics and the support bundle are actionable and redacted | US5 |
| 9 | SDK parity | all |
| 10 | `hola mcp …` | all |
| 11 | Web: Settings → MCP, deployment section, install and upgrade consent, catalog line | all |
| 12 | Client setup and the docs set (M10, slice 05 half) | US1 |
| 13 | Gated suites (O11, O12) | US3, US5 |
| 14 | End-to-end parity and secret sweep (O1, O2, O8) | all |
| 15 | Polish | — |

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: the spec user story the task serves (table above); Setup, Foundational, Polish and
  merge-gate tasks carry none
- Paths are repo-relative to `try-hola/hola`
- Hot files are edited only in the hunks plan.md § Slice 05 → Ownership names (`server.ts` MCP
  route block after `:1831` and `initializeMcpAccess` `:2728-2740`; `middleware/auth.ts:215-315`;
  `deployment.ts` `updateDeployment` override `:5501` and the grant audit hook; `mcp-aggregation.ts`
  `conditions()` `:157-164`; `routing.ts` effective exposure)
- No inline deferral markers in code or docs; anything deferred becomes an item of T602

---

## Phase 1: Setup

- [X] T500 Record slice 05's baseline on the branch's base commit (`bun run typecheck`, `bun run lint`, `bun run test`, `bun run build`, and `bun run --cwd packages/release docs check`, `launch claims check`, `ledger check`, `decision check`) and re-verify the anchors plan.md § Slice 05 cites (`server.ts:1801-1831`, `:2113`, `:2427`, `:2503`, `:2728-2740`; `middleware/auth.ts:215-315`; `deployment.ts:5501`; `draft.ts:1202`; `mcp-aggregation.ts:157-164`; `mcp/runtime.ts:94`; `mcp/runtime-gateway.ts:24`; `routing.ts:170`; `shared/src/redact.ts:140`; `shared/src/diagnostics.ts:9`; `shared/src/docs/api-explorer.ts:156`; `credential-boundaries.test.ts:318-360`; `cli/src/commands/deployments/grants.ts:17`; `release/src/docs/check.ts:80`); update `specs/002-mcp-aggregation/plan.md` if `main` moved
- [X] T501 [P] Confirm the gated prerequisites: a reachable Docker daemon for `mcp-operator.it.ts` (O11) and the `mcp-oauth.it.ts` environment (O12); record "available" or NOT RUN with the cause for T589

---

## Phase 2: Foundational — shared types, the switch, the audit log, capability rows, the redaction rule

**Purpose**: what every outcome below builds on. No outcome starts before this phase is done.

### Tests (write first, see them fail)

- [X] T502 [P] Extend `packages/cli/src/__tests__/redact.test.ts`: a well-formed `hola_mcp_<12>_<43>` token, a truncated `hola_mcp_` run, the token inside `X-API-Key: …`, inside JSON and percent-encoded → `[REDACTED:mcp-token]`; counts reported under `mcp-token`
- [X] T503 [P] Write `packages/server/src/__tests__/mcp/provider-switch.test.ts`: absent `config/mcp/provider.json` → `operatorSwitch: absent`, effective follows the host gate; `{ enabled: false }` → effective off even with `HOLA_MCP_ENABLED=true`; unreadable or unknown keys → effective off with `operator-switch-unreadable`, never on; written `0600` through the Mock file store with temp + rename; exposure source `operator` / `environment` / `default`; `reason: 'restore'` round-trips
- [X] T504 [P] Write `packages/server/src/__tests__/mcp/audit-log.test.ts`: append keeps the newest 2,000 lines; only `McpAuditEvent` fields are written (an extra key passed by a caller is dropped); concurrent appends are serialized; unreadable file → `MCP_AUDIT_UNAVAILABLE` on read and the append is reported, never thrown into the caller's mutation; `0600`
- [X] T505 [P] Write `packages/server/src/__tests__/auth/mcp-control-capabilities.test.ts`: `getRequiredCapability` returns the capability of every row of [contracts/mcp-control-api.md § Routes](./contracts/mcp-control-api.md#routes) (status and targets `null`, admin-only reads explicit); and extend `packages/server/src/__tests__/auth/credential-boundaries.test.ts` (`:318-360`): every admin-only MCP `GET` is in `ADMIN_READS`, every MCP mutation is refused to a read-only principal (O3)
- [X] T506 [P] Extend `packages/server/src/__tests__/auth/mcp-token-not-control-plane.test.ts`: for every `/api/mcp/*` path and method, a valid `hola_mcp_…` token as `Authorization: Bearer` and as `X-API-Key`, and a JWT signed for the MCP provider's issuer, are refused `401` (O4)

### Implementation

- [X] T507 Add the slice 05 types of [contracts/mcp-control-api.md § Types](./contracts/mcp-control-api.md#types-packagessharedsrcindexts-after-the-mcp-block) to `packages/shared/src/index.ts` (after the MCP block `:414-580`): `McpExposure`, `McpProviderUpdate`, `McpStatusResponse`, `McpTargetRow`, `McpToolListing`, `McpToolObservations`, `McpAuditAction`, `McpAuditEvent`, `McpDecisionEntry`, `McpAuditPage`, `McpClientSetup`, `SSEMcpUpdateEvent` (and add it to `SSEEvent`); the three new `McpProviderState` reasons; `API.mcp` path constants (`:12`); add `'mcp'` to `DiagnosticArea` in `packages/shared/src/diagnostics.ts:9`
- [X] T508 Add the `mcp-token` rule to `FORMAT_RULES` in `packages/shared/src/redact.ts` (beside `vendor-token`, `:140`) and its row to `specs/016-onboarding-ops-polish/contracts/redaction.md`; make T502 pass
- [X] T509 Create `packages/server/src/services/core/mcp/provider-switch.ts` (`McpProviderSwitch` interface in `services/core/mcp/types.ts`; `RealMcpProviderSwitch` over `McpFileStore`, `MockMcpProviderSwitch`; `effective()`, `exposure()`, `set(update, by)`, `quarantine()`); add `providerSwitch` to `mcpPaths`; make T503 pass
- [X] T510 Create `packages/server/src/services/core/mcp/audit-log.ts` (`McpAuditLog`, `RealMcpAuditLog`, `MockMcpAuditLog`: `append`, `page({ before, limit })`); add `audit` to `mcpPaths`; make T504 pass
- [X] T511 Add the capability rows to `getRequiredCapability` (`packages/server/src/middleware/auth.ts:215-315`) and one `API_ENDPOINTS` entry per route to `packages/shared/src/docs/api-explorer.ts` (`:156`); make T505 and T506 pass (T506 failing means a control-plane provider accepts a data-plane credential: a BLOCKER to report, not to patch around)
- [X] T512 Wire the new parts into the runtime: `McpRuntime` gains `providerSwitch` and `audit` (`services/core/mcp/types.ts`, `runtime.ts`, `createMockMcpRuntime`); `runtime-access.ts` passes `audit` as the access service's `deps.audit` hook; add the `McpProviderSwitch` and `McpAuditLog` Real/Mock pairs to `packages/server/src/__tests__/contract/real-services-contract.test.ts`

**Checkpoint**: shared types compile everywhere; the switch and the log exist; every route has its capability before it has a handler.

---

## Phase 3: Outcome A — the operator switches MCP on and off and chooses exposure; off fails closed; a restore leaves it off (Priority: P1) — US3, US6

**Goal**: D05-1–D05-4 (spec Q1; FR-058, FR-014 restore surface, FR-037).

**Independent test**: with the host gate on, `PUT /api/mcp/provider { enabled: false }` → the adapter store is barred before the route is withheld, the loop stops, participation reads `denied: provider-disabled`; `{ enabled: true }` → the boot order runs and the bars lower only after a confirmed apply.

### Tests for Outcome A (write first, see them fail)

- [X] T513 [P] [US3] Write `packages/server/src/__tests__/mcp/provider-switch-runtime.test.ts` (Mock gateway, Mock adapter store, recorded call order): disable → `barAll` → `setRoute(withheld, provider-disabled)` → `stop` → reconcile requested; enable → `load` → `beginBoot` → `access.start` → `gateway.start`, bars lowered only after confirmation; `RealMcpGatewayService.start()` after `stop()` resumes the loop; host gate off → `MCP_NOT_INSTALLED` with the host step in `action`; `legacy` isolation → `MCP_LEGACY_ISOLATION`; `RealMcpAggregationService` participation reads `denied: provider-disabled` while the switch is off (O6)
- [X] T514 [P] [US3] Write `packages/server/src/__tests__/mcp/exposure.test.ts`: `public` without `acknowledgePublicExposure` → `MCP_PUBLIC_UNACKNOWLEDGED`; under `HOLA_AUTH_MODE=none` → `MCP_PUBLIC_REFUSED`; with `HOLA_MCP_DOMAIN` unset → `MCP_DOMAIN_UNSET`; the persisted value wins over `HOLA_MCP_EXPOSURE`; `public → private` needs no acknowledgement; the MCP core route rule renders the `ipAllowList` from the effective exposure (O5)
- [X] T515 [P] [US6] Extend `packages/server/src/__tests__/mcp/access-restore.test.ts`: a quarantine also writes the switch off with `reason: 'restore'`; status then reads `available` / `operator-disabled` with the restore reason; enabling afterwards is an explicit operator act (O7)

### Implementation for Outcome A

- [X] T516 [US3] Route every "is MCP on" read through `McpProviderSwitch.effective()`: `RealMcpAggregationService.conditions()` (`packages/server/src/services/core/mcp-aggregation.ts:157-164`), `buildGatewayParts` (`services/core/mcp/runtime-gateway.ts:24`) and the boot in `services/core/mcp/runtime.ts:94` (the host gate stays the boot-time `resolveMcpProvider` read); add `operator-disabled`, `not-installed`, `operator-switch-unreadable` to `computeProviderState`
- [X] T517 [US3] Let `RealMcpGatewayService.start()` resume after `stop()` (`services/core/mcp/gateway.ts:216-230`) and add the disable and enable sequences to `services/core/mcp/runtime.ts` (`setEnabled(on, by)`); make T513 pass
- [X] T518 [US3] Read the effective exposure in the MCP core route rule (`packages/server/src/services/core/routing.ts`, slice 03's hunk) and add the `provider-disabled` withheld reason; make T514 pass
- [X] T519 [US6] Call `providerSwitch.quarantine()` from `quarantineAfterRestore` in `services/core/mcp/access.ts`; make T515 pass
- [X] T520 [US3] Add `PUT /api/mcp/provider` to the MCP route block of `packages/server/src/server.ts` (after `:1831`): validate the body, call `runtime.setEnabled` / `providerSwitch.set`, append `provider.enable` / `provider.disable` / `exposure.set`, answer `McpStatusResponse`

**Checkpoint**: the switch works end to end through the API; off is fail closed.

---

## Phase 4: Outcome B — status, targets and reconcile tell the truth, and update live (Priority: P1) — US5

**Goal**: FR-034, FR-035, FR-037; D05-16, D05-18 (#751).

**Independent test**: `GET /api/mcp/status` as a read-only principal → states, counts and reasons, no tool names; a target `degraded` next to an app `running` reads as both; `POST /api/mcp/reconcile` as admin → `202` with the generation.

### Tests for Outcome B (write first, see them fail)

- [X] T521 [P] [US5] Write `packages/server/src/__tests__/mcp/control-routes-status.test.ts` (route-level, Mock runtime): `McpStatusResponse` for host gate off, switch off, starting, healthy, degraded (each provider reason), access unavailable, OAuth unavailable and `none` mode; an unreadable part is `unknown` with a reason, never healthy; no tool name, token name, username or subject hash anywhere in the body; `GET /api/mcp/targets` rows carry `appState` and `target.state` separately (O9); `POST /api/mcp/reconcile` → `202 { desiredGeneration }`, `MCP_DISABLED` when off, `403` for a read-only principal
- [X] T522 [P] [US5] Extend `packages/server/src/__tests__/mcp/gateway-status.test.ts`: an unconfirmed apply whose container `containerRunState` is `absent` reports `gateway-absent`, not `apply-unconfirmed` (#751 comment)
- [X] T523 [P] [US5] Write `packages/server/src/__tests__/mcp/mcp-events.test.ts`: `mcp_update` is published on a change of `effective`, gateway state, reason or applied generation only, with exactly the `SSEMcpUpdateEvent` fields

### Implementation for Outcome B

- [X] T524 [US5] Create `packages/server/src/services/core/mcp/status.ts`: a pure `composeMcpStatus(...)` and `composeMcpTargets(...)` from the runtime status, the switch, `resolveMcpSettings` problems, the aggregation service and the deployment list (participation via the existing `contracts.mcp` reader); no names
- [X] T525 [US5] In `services/core/mcp/gateway.ts` (the unconfirmed path, `:486-493`) report `gateway-absent` when the container is `absent`; make T522 pass
- [X] T526 [US5] Add `GET /api/mcp/status`, `GET /api/mcp/targets` and `POST /api/mcp/reconcile` to the MCP route block of `packages/server/src/server.ts`; add `'operator'` to `McpApplyReason` (`services/core/mcp/types.ts`); append `reconcile.request`; make T521 pass
- [X] T527 [US5] Publish `mcp_update` through `services.eventBus` on the transitions of T523 (from the runtime's state change, not per request) and append `gateway.apply` audit events on apply-state changes; make T523 pass

**Checkpoint**: status is readable by everyone signed in, honest when parts are unknown, and live.

---

## Phase 5: Outcome C — profiles with exact tools, one-time tokens, OAuth bindings over HTTP (Priority: P1) — US3

**Goal**: FR-036, FR-049 (owner decision on Pending 7), SC-010 surfaces, D05-5.

**Independent test**: create a profile → grant one target with two exact tool names → create a token → the `201` body has `token` and `cache-control: no-store`; `GET /api/mcp/tokens` has no `token`; rotate → new value, old revoked; revoke twice → `204` both times.

### Tests for Outcome C (write first, see them fail)

- [X] T528 [P] [US3] Write `packages/server/src/__tests__/mcp/control-routes-access.test.ts` (route-level, Mock access service): every access row of the route table with its status codes and error codes; `no-store` exactly on token create and rotate; `token` present only in those two bodies; `DELETE /api/mcp/tokens/:id` idempotent; a grant with `{ kind: 'all' }` and no `acknowledgedAt` → `MCP_ALL_TOOLS_UNACKNOWLEDGED`; a `tools` grant with a name outside the grammar → `VALIDATION_ERROR` naming the field, not echoing the value; path ids grammar-checked before any lookup; bindings need `manage:users` and `manage:grants` alone is refused; `MCP_OAUTH_UNAVAILABLE` in `none` mode (O2, O3, O5)
- [X] T529 [P] [US3] Write `packages/server/src/__tests__/mcp/audit-access-events.test.ts`: each access mutation through the routes appends exactly one closed `McpAuditEvent` (`profile.*`, `token.*`, `binding.*`) with `by` = the control-plane principal; no token, verifier or clear `sub`

### Implementation for Outcome C

- [X] T530 [US3] Add the profile routes (`GET`/`POST /api/mcp/profiles`, `PATCH`/`DELETE /api/mcp/profiles/:id`, `PUT /api/mcp/profiles/:id/grants`) to the MCP route block of `packages/server/src/server.ts`, passing `grantActor(req)` as `by`
- [X] T531 [US3] Add the token routes (`GET`/`POST /api/mcp/tokens`, `POST /api/mcp/tokens/:id/rotate`, `DELETE /api/mcp/tokens/:id`) with `cache-control: no-store` on the two that return `token`
- [X] T532 [US3] Add the binding routes (`GET /api/mcp/bindings`, `PUT`/`DELETE /api/mcp/bindings/:userUuid`); make T528 and T529 pass

**Checkpoint**: the access service is fully reachable over HTTP with the AGREED semantics.

---

## Phase 6: Outcome D — an operator lists tools with their own credential; warnings, coverage and reviews follow (Priority: P1) — US5, US3

**Goal**: spec Q3; FR-055 and SC-002 warning half, FR-034 target health, the all-tools review; D05-6, D05-7 (#749 item 1, #737 item 2).

**Independent test**: against a fake gateway answering two pages of `tools/list` for two targets, `POST /api/mcp/tool-listings { credential }` → names split per target, a 70-character name flagged, `config/mcp/tool-observations.json` written, the credential absent from every log line, error and audit event.

### Tests for Outcome D (write first, see them fail)

- [X] T533 [P] [US5] Write `packages/server/src/__tests__/mcp/tool-listing.test.ts` (a local fake gateway): `initialize` then paginated `tools/list` with the credential as `Authorization: Bearer`; bounds (10 s, 20 pages, 2,000 tools, 4 MiB) → `truncated` or `MCP_LISTING_TOO_LARGE`; names split on the known target-id prefix, unknown prefixes counted in `unmatched` and not stored; gateway `401`/`403` → `MCP_LISTING_UNAUTHORIZED` with the adapter's reason code, `503`/unreachable → `MCP_LISTING_UNAVAILABLE`; a credential that is neither a Hola token nor JWT-shaped → `VALIDATION_ERROR` without a request; the credential (and any `hola_mcp_` text) appears in no log line, error body, audit event or event (captured logger); the profile label resolved from the token id or the bound subject hash
- [X] T534 [P] [US5] Write `packages/server/src/__tests__/mcp/tool-observations.test.ts`: the latest listing wins per target; `observed` is `not-observed` / `partial` / `complete` over active targets; `longNames` counts names whose public form exceeds 64 characters (FR-055); `listed` is false after a newer generation until listed again; a retired target id's entry is dropped; an all-tools grant's review lists names added since its acknowledgement; re-acknowledging snapshots the current names; an exact grant is never changed by an observation (O10)
- [X] T535 [P] [US5] Write `packages/server/src/__tests__/mcp/control-routes-listing.test.ts`: `POST`/`GET /api/mcp/tool-listings` need `manage:grants`; `no-store`; `MCP_DISABLED` when off; the request body is never echoed

### Implementation for Outcome D

- [X] T536 [US5] Create `packages/server/src/services/core/mcp/tool-listing.ts` (`McpToolListing`, `RealMcpToolListing` reading the gateway's address with `readPlatformAddress`, `MockMcpToolListing`); add the Real/Mock pair to `real-services-contract.test.ts` and the `toolListing` slot to `McpRuntime`; make T533 pass
- [X] T537 [US5] Create `packages/server/src/services/core/mcp/tool-observations.ts` (store under `config/mcp/tool-observations.json`, coverage, long names, reviews; drop on ledger retire); make T534 pass
- [X] T538 [US5] Widen `McpGatewayStatus.toolNames` and fill `McpTargetRow.tools` and `McpStatusResponse.tools` from the observations (`packages/shared/src/index.ts`, `services/core/mcp/status.ts`, `services/core/mcp/gateway.ts` status)
- [X] T539 [US3] Snapshot the observed names into the review when `PUT /api/mcp/profiles/:id/grants` (re)acknowledges an all-tools grant
- [X] T540 [US5] Add `POST` and `GET /api/mcp/tool-listings` to the MCP route block of `packages/server/src/server.ts` and append `tools.list`; make T535 pass

**Checkpoint**: SC-002's warning half and the all-tools review can be measured over what a listing covered.

---

## Phase 7: Outcome E — per-deployment enablement, consent and parameters stay explicit (Priority: P1) — US2, US4

**Goal**: FR-048 surfaces; D05-8, D05-9, D05-10; the CLI `mcp:` bug.

**Independent test**: `hola grants add <id> mcp:main` sends `{ mcpConsents: ['main'] }`; a config PATCH changing a `params`-bound key to an invalid value is `400` with nothing written; a valid change of the concrete path leaves the endpoint `pending-consent` and the response names it.

### Tests for Outcome E (write first, see them fail)

- [X] T541 [P] [US2] Extend `packages/cli/src/__tests__/grants.test.ts`: `grantRequestFor('mcp:main')` → `{ mcpConsents: ['main'] }`; `mcp:*` is refused for `add` with a usage message and allowed for `revoke`; provider refs and elevated ids are unchanged
- [X] T542 [P] [US2] Write `packages/server/src/__tests__/deployments/mcp-params-edit.test.ts`: a config PATCH of a key an endpoint's `params` binds re-resolves `mcpResolution` on the active manifest; a value failing `^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}$` → `MCP_PARAM_VALUE_INVALID` and no manifest, record or job change; a changed concrete path → the consent's snapshot no longer matches, participation `pending-consent`, `warnings` has `MCP_RECONSENT_REQUIRED` with the endpoint id, the gateway's desired set drops the target; an unrelated key → no MCP change (O5)
- [X] T543 [P] [US2] Write `packages/server/src/__tests__/mcp/audit-grant-events.test.ts`: MCP consent, revoke and disable through the grant routes, and a re-consent caused by `params`, append `grant.mcp-consent` / `grant.mcp-revoke` / `grant.mcp-disable` / `params.reconsent` with `<deploymentId>/<endpointId>`; `grantHistory` is unchanged in shape

### Implementation for Outcome E

- [X] T544 [US2] Fix `grantRequestFor` in `packages/cli/src/commands/deployments/grants.ts:17`; make T541 pass
- [X] T545 [US2] Extract the finalize resolver behind `draft.ts:1202` into a pure function (`packages/server/src/services/core/manifest-mcp.ts`) and call it from the `updateDeployment` override (`packages/server/src/services/core/deployment.ts:5501`) before any write; make T542 pass
- [X] T546 [US2] Append the grant audit events from the deployment service's MCP grant paths (`addGrants` with `mcpConsents`, `revokeGrant` for `mcp:` ids, `disableMcp`) through an injected `McpAuditLog`; make T543 pass

**Checkpoint**: consent, profile grants and the provider switch stay three separate acts, and no edit widens an endpoint silently.

---

## Phase 8: Outcome F — audit view, diagnostics and the support bundle are actionable and redacted (Priority: P2) — US5

**Goal**: FR-038, FR-034, FR-037, FR-029; D05-11, D05-12, D05-13.

**Independent test**: with a Mock Docker returning a mix of adapter decision lines, other JSON and garbage, `GET /api/mcp/audit?source=decisions` returns only the whitelisted fields of the decision lines; `GET /api/system/diagnostics` has `mcp-*` checks with an `action` on every non-pass.

### Tests for Outcome F (write first, see them fail)

- [X] T547 [P] [US5] Write `packages/server/src/__tests__/mcp/control-routes-audit.test.ts`: `source=control` pages `McpAuditEvent`s newest first with `limit` and `before`; `source=decisions` keeps only `event: 'decision'` lines with the `McpDecisionEntry` fields, drops and counts lines that do not parse, re-runs `redactDeep` (a planted `hola_mcp_` value in a non-whitelisted field never appears), reports `adapter: 'absent'` without the container; `manage:grants` only
- [X] T548 [P] [US5] (Docker-gated measurement) Run the pinned agentgateway with two fixture targets (the slice 03 fixtures) and record in `specs/002-mcp-aggregation/research.md` what it logs for one `tools/call` (fields present, whether arguments or results appear, whether the client credential appears); if it names the target and tool without arguments, design a whitelisted reader in a contract amendment; otherwise record the gap as an item of T602 (FR-038 tool-call half). NOT RUN without a daemon
- [X] T549 [P] [US5] Write `packages/server/src/__tests__/system/diagnostics-mcp.test.ts`: with MCP off one `mcp-provider` check; with it on, `mcp-provider`, `mcp-settings`, `mcp-gateway`, `mcp-adapter`, `mcp-route`, `mcp-oauth`, `mcp-targets`, `mcp-tools` with the statuses of each runtime state; every non-pass check has an `action`; a degraded target leaves the app's own health check `pass` (O9); no check says `pass` for a part that was not read
- [X] T550 [P] [US5] Extend `packages/cli/src/__tests__/doctor.test.ts`: `buildSupportBundle` with an MCP status adds an `mcp` section of states, counts and reasons; planted token, tool-name, username and subject-hash values do not appear; `schemaVersion` stays 1

### Implementation for Outcome F

- [X] T551 [US5] Add `GET /api/mcp/audit` to the MCP route block of `packages/server/src/server.ts`, with the decisions reader in `packages/server/src/services/core/mcp/audit-log.ts` (`DockerService.getContainerLogs(resolveMcpAuthContainer(), undefined, 500)`); make T547 pass
- [X] T552 [US5] Add the `mcp` checks to `RealDiagnosticsService.run()` (`packages/server/src/services/core/diagnostics.ts:177`) and the Mock; make T549 pass
- [X] T553 [US5] Add the optional `mcp` section to `SupportBundle` (`packages/cli/src/commands/doctor/export.ts:23`), fetched with `sdk.mcp.status()` when signed in; make T550 pass

**Checkpoint**: an operator can tell a healthy app from a degraded MCP target and knows what to do next.

---

## Phase 9: SDK parity — all stories

- [X] T554 [P] Write `packages/cli/src/__tests__/sdk-mcp.test.ts` (fake fetch): each `sdk.mcp.*` method calls exactly its route with its method and body; `HolaApiError` carries `code`, `status` and the request id; a parity check enumerates the MCP entries of `API_ENDPOINTS` and asserts one SDK method each, and one `hola mcp` command each (by a table in the test)
- [X] T555 Add the `mcp` group to `HolaSdk` (`packages/sdk/src/index.ts`) and document it in `packages/sdk/README.md`; make T554's SDK half pass

---

## Phase 10: `hola mcp …` — all stories

**Contract**: [contracts/mcp-cli.md](./contracts/mcp-cli.md).

### Tests (write first, see them fail)

- [X] T556 [P] Write `packages/cli/src/__tests__/mcp-status.test.ts`: `status`, `enable`, `disable`, `exposure`, `reconcile` in text and `--json` (one document on stdout, nothing else); `MCP_NOT_INSTALLED` prints the host step on stderr, exit 1; `disable` without a terminal and without `--yes` → `CONFIRMATION_REQUIRED`, no request; `exposure public` without `--accept-public-exposure` → exit 1, no request
- [X] T557 [P] Write `packages/cli/src/__tests__/mcp-access.test.ts`: `profile list|create|rename|delete|grant|revoke`; `grant` with neither `--tools` nor `--all-tools` → `USAGE`; `--all-tools` without `--accept-all-tools-risk` → exit 1, no request; `--yes` never satisfies a widening flag; `token create|rotate` one-time output in the three modes of the contract (token alone on stdout; inside the JSON document; `--token-file` opened `O_EXCL` `0600` before the request, existing path → `TOKEN_FILE_EXISTS` and no request); the token never on stderr; `token list` shows no token; `binding list|add|remove`
- [X] T558 [P] Write `packages/cli/src/__tests__/mcp-targets-tools.test.ts`: `target list` shows app state and target state separately; `target enable` → `POST …/grants { mcpConsents }` with the named endpoints or every consentable one for `--all-declared`; the bearer disclosure on stderr; `target disable` → `mcp:<id>` or `mcp:*` with confirmation; `tools list` reads the credential from `--token-file <f>` or `-` (stdin), refuses a group- or world-readable file, never prints it; `tools show`, `audit`, `client-setup` (placeholder only)
- [X] T559 [P] Write `packages/cli/src/__tests__/mcp-negative.test.ts`: every `manage:*` command against a `403` → exit 1 with the server code, nothing on stdout in text mode; every widening command's refusal sends no request

### Implementation

- [X] T560 Create `packages/cli/src/commands/mcp/status.ts` and `provider.ts` (status, enable, disable, exposure, reconcile) and `targets.ts`; make T556 and the target half of T558 pass
- [X] T561 Create `packages/cli/src/commands/mcp/profiles.ts`, `tokens.ts` (one-time output, `--token-file`) and `bindings.ts`; make T557 pass
- [X] T562 Create `packages/cli/src/commands/mcp/tools.ts`, `audit.ts` and `client-setup.ts`; make the rest of T558 and T559 pass
- [X] T563 Register `mcp <group> [action] [args…]` in `packages/cli/src/index.ts` (lazy `load(import(…))`, `streamOpts`), with help text distinguishing connection profiles from `hola profiles`; finish T554's CLI half

---

## Phase 11: Web — Settings → MCP, deployment section, install and upgrade consent, catalog line — all stories

### Tests (write first, see them fail)

- [X] T564 [P] Write `packages/web/src/__tests__/pages/McpSettings.test.tsx`: provider card (switch, exposure with a typed-confirmation public dialog; no request without it); targets table with app state and target state apart, and two deployments of one app told apart by deployment name and id, endpoint id and target id; profile grant editor pre-selects no tool, offers observed names, accepts typed names checked against the grammar, opens a risk dialog for all-tools and sends `acknowledgedAt` only after confirming; token creation shows the value once with a copy control, and it is gone after closing, navigating or reloading (no storage write, no second request returns it); rotate and revoke; "last used" labelled with its two-minute lag; listing credential field cleared after the request; audit tabs; client setup shows `<HOLA_MCP_TOKEN>`; bindings hidden without `manage:users`; every admin control hidden for a read-only principal while status still renders; a `403` from the server on any action is shown as needing an administrator and changes no local state; "last checked" time shown and no healthy badge without status saying so
- [X] T565 [P] Write `packages/web/src/__tests__/pages/DeploymentDetail.mcp.test.tsx`: the MCP section lists endpoints with participation and reason; enable/consent sends `mcpConsents`; revoke and disable-all confirm first; a `params` change shows the re-consent warning from the response
- [X] T566 [P] Write `packages/web/src/__tests__/pages/InstallWizard.mcp.test.tsx`: the optional MCP block is unticked; only ticked endpoint ids are sent as `mcpConsents`; a bearer endpoint shows the upstream-credential disclosure; the upgrade dialog lists added or changed endpoints unticked; nothing is sent for an app without `mcp@1`
- [X] T567 [P] Write `packages/web/src/__tests__/hooks/useMcpApi.test.ts`: each call hits its route; an `mcp_update` event refetches status; a failed fetch keeps the last status marked stale, never healthy
- [X] T568 [P] Extend `packages/web/src/__tests__/pages/Catalog.test.tsx` (or the app-detail test that renders the version's manifest): an app version declaring `mcp@1` shows "MCP: N endpoints (off until enabled)" regardless of provider state; none for an app without it

### Implementation

- [X] T569 Create `packages/web/src/hooks/useMcpApi.ts` (SDK-backed, `mcp_update` subscription via `useGlobalEvents`); make T567 pass
- [X] T570 Create `packages/web/src/pages/McpSettings.tsx` and `packages/web/src/components/mcp/` (`ProviderCard`, `TargetsTable`, `ProfileGrantEditor`, `TokenReveal`, `BindingsPanel`, `ToolListingForm`, `AuditTabs`, `ClientSetup`); make T564 pass
- [X] T571 Route `/settings/mcp` in `packages/web/src/App.tsx` (beside `/settings/sessions`, `:48-49`) and a "Platform capabilities" card in `packages/web/src/pages/Settings.tsx` (the `:1094` link pattern)
- [X] T572 Create `packages/web/src/components/mcp/DeploymentMcpSection.tsx` and render it in `packages/web/src/pages/DeploymentDetail.tsx` beside `GrantsPanel` (`:1217`); make T565 pass
- [X] T573 Add the optional MCP block to `packages/web/src/pages/InstallWizard.tsx` (after the provider grants, `:1506-1546`; send `mcpConsents` with the create request) and to the upgrade dialog; make T566 pass
- [X] T574 Add the MCP support line to the catalog app detail, separate from and never changing the qualification badge (spec 017: qualification is display-only); make T568 pass

---

## Phase 12: Client setup and the docs set (M10, slice 05 half) — US1

**Goal**: spec Q5; D05-17; #749 items 3 and 4; #750 items 6 and 7 (documented); #744 (documented); #751 item 4 (documented).

### Tests (write first, see them fail)

- [X] T575 [P] [US1] Write `packages/server/src/__tests__/mcp/client-setup.test.ts`: `GET /api/mcp/client-setup` returns only the harness-tested configurations with `proof: 'harness'` (each one's proof cites the passing joint or O11 row that ran it; a form with no passing row is not offered), each snippet containing `<HOLA_MCP_TOKEN>` and no `hola_mcp_` value; `oauth` present only in Authentik mode with OAuth ready, with exactly the two callback URIs of `mcp-access-service.md` and the public client id; every named client `NOT RUN`; `MCP_DISABLED` when off; `manage:grants` only
- [X] T576 [P] Write `packages/server/src/__tests__/mcp/settings-blank.test.ts`: `''` and `'  '` give the default for `resolveMcpProvider`, each of the five `resolveMcpSettings` keys, `resolveMcpGatewayContainer`, `resolveMcpAuthContainer`, `HOLA_MCP_GATEWAY_IMAGE` in `buildGatewayParts`, the access domain (`services/core/mcp/access.ts:146`), `services/core/provisioner.ts:193`, `reservedCoreHosts` (`services/core/routing.ts:170`) and `services/core/platform-attachments.ts:72,117` (O13)
- [X] T577 [P] Extend `packages/release/src/__tests__/docs-check.test.ts`: `STACK_VOLUMES` contains the five `hola-mcp-*` volumes, and a bare `-v hola-mcp-secrets:` in an owned doc is reported

### Implementation

- [X] T578 [US1] Create `packages/server/src/services/core/mcp/client-setup.ts` (fixed snippets; endpoint from `HOLA_MCP_DOMAIN`; OAuth block from the access service) and add `GET /api/mcp/client-setup` to the MCP route block of `packages/server/src/server.ts`; make T575 pass; fix any reader T576 shows treating blank as a value
- [X] T579 [P] Add the five MCP volumes to `STACK_VOLUMES` (`packages/release/src/docs/check.ts:80`); make T577 pass
- [X] T580 [P] [US1] Create `docs/mcp-clients.md` (MCP aggregation is not shipped; exact setup for each harness-tested form; NOT RUN named clients; the two callback URIs; protocol versions and list refresh under the stateless gateway; handshake fan-out (#750 item 6); Tailscale is experimental and MCP exposure through it is not supported (#750 item 7); how the platform endpoint differs from an app's own endpoint) and add it to `OWNED_DOCS` in `packages/release/src/docs/check.ts`
- [X] T581 [P] Add an "MCP (not shipped)" section to `docs/operator-handbook.md`: host gate vs operator switch, private vs public reach, profiles and exact tools, tokens (one-time, rotation, expiry, last-used lag, #751 item 4), bindings, listing, audit, doctor, restore behaviour, and the `hola mcp …` commands (after T563 registers them)
- [X] T582 [P] Extend `docs/extending.md` § MCP (`:97-107`): `mcp@1` manifest authoring (block, `params`, `auth`), what a direct app endpoint is versus the platform endpoint; "not shipped" kept
- [X] T583 [P] Extend `docs/security/threat-model.md`: the MCP opt-in model and trust boundaries (adapter decides; the data plane cannot reach the control plane; no generalized MCP admin tools), upstream service-identity limits (Hola cannot narrow an app's token), #744 (an upstream's `401` status and body reach the client), consent vs grant vs switch
- [X] T584 [P] Update `docs/OPERATIONS.md` (`:527-555`): every `HOLA_MCP_*` key including `HOLA_MCP_AUTH_CONTAINER` and `HOLA_MCP_GATEWAY_IMAGE`, blank means the default, the operator switch and its precedence, the five volumes; correct "the stock stack does not build it"; and add the control-plane vs data-plane paragraph to `docs/ARCHITECTURE.md`
- [X] T585 [P] Link `docs/mcp-clients.md` from `README.md:98-99`, `docs/quickstart.md:91` and `docs/architecture-diagram.md:78`, keeping each "not shipped"; update `packages/compose/.env.example:194-208` comments to match
- [X] T586 Re-read HC-026, HC-027 and HC-097 in `docs/launch/claims.json` against the docs: keep every meaning ("not shipped"; no capability claim); reword HC-027's "a draft with no implementation" only if `launch claims check` fails or the owner asks, then `launch claims render`; add an Unreleased `CHANGELOG.md` entry that says MCP aggregation is not shipped

---

## Phase 13: Gated suites — US3, US5

- [X] T587 [P] Write `packages/server/src/__tests__/integration/mcp-operator.it.ts` (skips visibly without a daemon; the slice 03/04 joint harness's gateway, adapter and fixtures): a token of a profile granted one exact tool of fixture A lists exactly that tool; an all-tools profile lists all of A and B, and a long fixture name is flagged; a revoked token's listing fails `MCP_LISTING_UNAUTHORIZED` with reason `token-revoked`; disabling through `PUT /api/mcp/provider` makes the next data-plane request `503` before the route is withheld (O11, O6 on a real gateway); add it to `test:integration` in `packages/server/package.json`
- [X] T588 [P] Extend `packages/server/src/__tests__/integration/mcp-oauth.it.ts`: bind through `PUT /api/mcp/bindings/:userUuid` → the user's OAuth access is allowed; unbind through the route → denied within 10 s (O12)
- [X] T589 Run T548, T587 and T588 (from `packages/server`) and record daemon version, image digests, command and pass/fail/skip per row in `specs/002-mcp-aggregation/quickstart.md` § Slice 05; rows not run are NOT RUN with the cause

---

## Phase 14: End-to-end parity and secret sweep (O1, O2, O8) — all stories

All four tasks share fixtures; run them after Phases 3–12.

- [X] T590 Write `packages/server/src/__tests__/mcp/operator-parity.test.ts` (O1): the acceptance scenario (enable the provider; enable and consent one target; create two profiles with exact tools; create two tokens; read client setup; read status; revoke a token; disable) once through raw HTTP to `route()`, once through `HolaSdk`, once through the CLI command modules with an injected SDK, each on a fresh Mock runtime; assert the persisted `access.json` (ignoring ids, times and verifiers), `provider.json` and deployment records are equal across the three, and that authorization outcomes are equal for an admin and a read-only principal
- [X] T591 Write `packages/web/src/__tests__/pages/McpSettings.flow.test.tsx` (O1, web): the same scenario through the page against a fake API recording requests; the request sequence equals the SDK path's
- [X] T592 Extend `packages/server/src/__tests__/auth/mcp-secret-sweep.test.ts` (O2): plant synthetic tokens and a listing credential; drive every slice 05 route, the audit view, diagnostics, `mcp_update` events and the support bundle; assert no planted value appears anywhere except the one create/rotate response
- [X] T593 Write `packages/server/src/__tests__/mcp/actionable-errors.test.ts` (O8): a failed grant policy, a failed gateway reload (`validate-failed`), a credential failure (listing `401`), a network failure (gateway unreachable) and a store failure each answer with a stable `code`, a fixed `message`, an `action` where the operator can act and no secret or upstream text

---

## Phase 15: Polish & cross-cutting concerns

- [X] T594 [P] Add a "Slice 05 coverage" table to `specs/002-mcp-aggregation/spec.md` § Requirement Traceability with the tests that now pass (planned rows: [§ Requirement map](#requirement-map))
- [X] T595 [P] Record in `specs/002-mcp-aggregation/research.md` a "Slice 05 results" section: T548's measurement, T587/T588 outcomes, each PASS, FAIL or NOT RUN
- [X] T596 Run the slice 05 commands of `specs/002-mcp-aggregation/quickstart.md` § Slice 05 and record pass/fail/NOT RUN per command
- [X] T597 [P] Re-read [contracts/mcp-control-api.md](./contracts/mcp-control-api.md) and [contracts/mcp-cli.md](./contracts/mcp-cli.md) against the implementation and record any deviation as a dated amendment in the same PR; mark both AGREED/implemented only for what passed
- [X] T598 [P] Confirm `/api/openapi.json` lists every MCP route with its capability (`packages/server/src/__tests__/` OpenAPI test, or extend the existing one)

---

## Merge gates (slice 05) — all must hold before the slice 05 PR merges

- [ ] T599 Full CI green on the slice 05 PR: `bun run typecheck` (re-run after lint fixes), `bun run lint`, `bun run test`, `bun run build`, `bun run --cwd packages/release docs check`, `launch claims check`, `ledger check`, `decision check`
- [X] T600 `mcp-operator.it.ts` and the O12 rows run with output recorded in the PR (T589); every row not run is NOT RUN, never passed
- [X] T601 No doc, claim, changelog entry or UI string says MCP aggregation is shipped; `HOLA_MCP_ENABLED` still defaults off; every O-row maps to a passing test or an explicit NOT RUN

---

## Follow-up issues (file at the end of the PR, never as inline markers)

- [X] T602 For each item below, first search for a duplicate with `gh api "search/issues?q=repo:try-hola/hola+is:issue+<terms>"` (open and closed); comment on a match instead of filing; otherwise `gh issue create -R try-hola/hola --title … --body …` with neutral wording, the task and gate it maps to, and no secret. Items: (1) group-level OAuth bindings — the owner chose per-user only for now (2026-12-18); file the follow-up recording options (a) and (b) from plan.md § Slice 05 owner decision 1 (#749 item 5); (2) none — the owner chose (a) for all-tools (2026-12-18), so nothing is filed; (3) an MCP-support field in the catalog index so the catalog list can badge MCP apps (try-hola/apps, slice 06; file in try-hola/apps only with the owner's go-ahead, else in hola referencing it); (4) the FR-038 tool-call half if T548 finds no usable gateway log; (5) any deferral found while implementing. Already tracked, do not refile: #744, #746, #747, #748, #750, #751 (comment on #749 and #751 with what slice 05 closed) — *Filed 2026-12-19 after a duplicate search: #760 (group bindings), #761 (catalog index MCP field), #762 (FR-038 tool-call audit), #763 (smaller slice 05 follow-ups, including the review residuals); #749 is closed by the slice 05 PR.*

---

## Requirement map

Planned, not covered: a row moves to spec.md § Requirement Traceability only when its test exists
and passes.

| Requirement | Tasks |
|---|---|
| M08 UI/CLI/SDK/API parity | T554, T590, T591 (and every surface phase) |
| M08 safe defaults | T513, T514, T528, T557, T564, T566 |
| M08 catalog support/status | T521, T568, T574 |
| M08 diagnostics | T549, T550, T552, T553 |
| M08 backup/restore/revocation semantics | T515, T519, T528, T588 |
| M10 (slice 05 half) docs, security model, claims | T580–T586, T599, T601 |
| FR-014 (restore surface) | T515, T519 |
| FR-025 data-plane credential refused on control routes | T506, T511 |
| FR-029 no secret in any surface | T502, T508, T528, T533, T547, T550, T592 |
| FR-034 status, target health | T521, T524, T534, T549 |
| FR-035 admin-only reconcile | T505, T521, T526 |
| FR-036 tokens and profiles surfaces | T528, T531, T557, T564 |
| FR-037 MCP failure does not degrade apps | T521, T549 |
| FR-038 audit | T504, T529, T543, T547, T548 |
| FR-048 consent surfaces, no silent widening | T541, T542, T565, T566 |
| FR-049 exact tools by default (Pending 7) | T528, T534, T557, T564 |
| FR-055 / SC-002 warning half | T534, T538, T587 |
| FR-057 unbind via the API | T588 |
| FR-058 switch, exposure, blank means unset | T503, T513, T514, T576 |
| SC-010 surfaces (one-time display, rotation, revocation) | T528, T557, T564, T592 |
| O1 | T590, T591 |
| O2 | T528, T557, T564, T592 |
| O3 | T505, T528, T559 |
| O4 | T506 |
| O5 | T514, T528, T542, T556, T557, T564, T566 |
| O6 | T513, T587 |
| O7 | T515 |
| O8 | T593 |
| O9 | T521, T549 |
| O10 | T533, T534 |
| O11 | T587, T589 |
| O12 | T588, T589 |
| O13 | T576 |
| O14 | T575, T580–T586, T599 |

---

## Dependencies & execution order

### Phase dependencies

- **Setup (1)** → **Foundational (2)** → every other phase.
- **Server outcomes**: A (3) → B (4) (status reads the switch); C (5) after 2; D (6) after B and C
  (status fields, the grant hook); E (7) after 2; F (8) after B.
- **SDK (9)** after the routes it covers (3–8, 12's client setup). **CLI (10)** and **web (11)**
  after 9, in parallel with each other.
- **Docs (12)**: T575–T579 after 2; T581 after T563 (the docs check refuses unregistered
  commands); T580–T586 otherwise any time after the design is stable.
- **Gated (13)** after 3, 5, 6. **Parity (14)** after 3–12. **Polish (15)** after 13–14.
  **Merge gates** last; **T602** at the end of the PR.

### Within each outcome

Tests first and failing → pure modules → services → routes in `server.ts` (one contiguous MCP
block; route tasks T520, T526, T530–T532, T540, T551, T578 are sequential) → surfaces.

### Parallel opportunities

- Phase 2 tests T502–T506 together; T509 and T510 together.
- Outcome tests across phases 3–8 are in different files and can be written together once Phase 2
  is done.
- CLI (T556–T563) and web (T564–T574) proceed in parallel after the SDK.
- Docs tasks T580–T585 are independent files.

## Parallel example: Phase 2 tests

```bash
Task: "T502 mcp-token redaction in packages/cli/src/__tests__/redact.test.ts"
Task: "T503 operator switch in packages/server/src/__tests__/mcp/provider-switch.test.ts"
Task: "T504 audit log in packages/server/src/__tests__/mcp/audit-log.test.ts"
Task: "T505 capability rows in packages/server/src/__tests__/auth/mcp-control-capabilities.test.ts"
Task: "T506 data-plane credentials refused in packages/server/src/__tests__/auth/mcp-token-not-control-plane.test.ts"
```

## Implementation strategy

### MVP first

Phases 1–5 and 9–10 (switch, status, access routes, SDK, CLI): an operator can run the whole O1
scenario from the CLI. It is safe to stop there: nothing is exposed that slices 03 and 04 did not
already gate, and the docs still say not shipped.

### Incremental delivery

Switch → status → access routes → listing → consent and parameters → audit and diagnostics → SDK
→ CLI and web → client setup and docs → gated suites → parity → polish.

### Notes

- The parent session owns git; slice 05 is one PR after slices 02–04.
- Never claim a Docker- or Authentik-gated result from a mock run; report NOT RUN.
- No secret value in any record, payload, log line or public document; synthetic secrets only in
  tests. No model identifier in any file.
