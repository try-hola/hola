---

description: "Task list for slice 02 (MCP Gateway 02): contract, schema, consent, channel"
---

# Tasks: MCP Aggregation — Slice 02 (MCP Gateway 02): contract, schema, consent, channel

**Input**: Design documents from `specs/002-mcp-aggregation/` — [plan.md § Slice 02 detailed design](./plan.md#slice-02-detailed-design-mcp-gateway-02),
[spec.md](./spec.md) (§ Clarifications, Session 2026-12-17 (slice 02)), [data-model.md](./data-model.md),
[contracts/mcp-contract.md](./contracts/mcp-contract.md), [contracts/mcp-manifest-block.md](./contracts/mcp-manifest-block.md),
[contracts/attachment-row.md](./contracts/attachment-row.md), [research.md § Slice 02 research](./research.md), [quickstart.md](./quickstart.md).

**Scope**: slice 02 only. Slices 03–07 (gateway container, renderer, auth adapter, tokens, operator
UI, catalog pilot, qualification) are out of scope and get no tasks here. Slice 02 starts no
data-plane listener, adds no route, and publishes nothing; no bundle declares `mcp` in this slice.
Slices 03 and 04, and their shared foundation, are tracked in [tasks-slice03.md](./tasks-slice03.md) (T100–T175) and [tasks-slice04.md](./tasks-slice04.md) (T200–T251, joint T300–T312).

**Tests**: required. The spec's Test Requirements and the slice 02 exit gates (M02; SC-012 (a)/(d)/(e)
with a stand-in gateway; SC-016; FR-001–004, FR-032, FR-040, FR-044, FR-046, FR-048, FR-054) demand
hermetic tests for every rule plus one Docker-gated negative-reach suite. Write each story's tests
first and see them fail.

**Organization**: phases are user-visible outcomes of this slice. Story labels map each outcome to
the spec user story it serves, so one spec story can own more than one phase:

| Phase | Outcome (what an operator or bundle author can observe) | Spec story |
|---|---|---|
| 3 | A bundle's `mcp` block is accepted, checked and carried with its release; nothing else changes | US2 |
| 4 | The operator opts in per deployment and per endpoint; nothing is granted until granted | US2 |
| 5 | A consented, running endpoint gets an isolated channel; nothing else is reachable | US2 |
| 6 | The operator sees the provider state and why each endpoint is (not) participating | US5 |
| 7 | Rollback, revert and restart converge to exactly the consented state | US6 |
| 8 | try-hola/apps accepts and checks the block (separate PR, held) | US2 |

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: the spec user story the task serves (table above)
- Paths are repo-relative to `try-hola/hola` unless a task says `try-hola/apps` (local checkout
  `/home/user/apps`, which is a separate repository and a separate PR)
- Hot files (`packages/shared/src/index.ts`, `packages/server/src/services/core/deployment.ts`,
  `platform-attachments.ts`, `compose-validate.ts`) take localized edits only; two tasks touching
  the same hot file are never marked [P] against each other
- No inline deferral markers in code or docs; anything deferred becomes an item of T072

---

## Phase 1: Setup

**Purpose**: a known-good baseline before any change.

- [X] T001 Record the baseline on the branch base (`71eed4b`): run `bun run typecheck`, `bun run lint`, `bun run test` and `bun run --cwd packages/release docs check` from the repo root; record any pre-existing failure with its output in the PR description draft so it is never attributed to slice 02 — baseline at 71eed4b: typecheck pass, lint pass (0 errors, 1 pre-existing web warning), server tests 2651 pass; docs check 0 issues (re-run 2026-12-17: 37 documents, 0 issues)
- [X] T002 [P] Confirm the Docker-gated prerequisites for the stand-in suite: a reachable daemon and pullable `alpine:3.20` and `traefik/whoami:v1.11.0`; record "available" or NOT RUN with the cause (never a mock substitute) for use by T040 and T071 — available 2026-12-17: Docker 29.9.3 daemon; `alpine:3.20` and `traefik/whoami:v1.11.0` tagged from `mirror.gcr.io` copies (Docker Hub returned 429)
- [X] T003 [P] Read the existing seams the slice edits and confirm the anchors listed in plan.md § Files (anchors verified at `71eed4b`) still hold after rebasing; update the anchors in `specs/002-mcp-aggregation/plan.md` if `main` moved — anchors re-read on the branch base `71eed4b` (the worktree has not been rebased); no anchor moved

---

## Phase 2: Foundational (blocking prerequisites)

**Purpose**: shared types, the contract entry, the provider switch, the service seam and the
Docker endpoint fields every outcome builds on.

**⚠️ CRITICAL**: no outcome phase starts before this phase is complete.

- [X] T004 Add the slice 02 types to `packages/shared/src/index.ts`: `AppMcpEndpoint` (fields per data-model.md `AppMcpEndpoint.id`, `AppMcpEndpoint.transport`, `AppMcpEndpoint.service`, `AppMcpEndpoint.port`, `AppMcpEndpoint.path`, `AppMcpEndpoint.params`, `AppMcpEndpoint.auth`), `McpEndpointResolution` and `McpInvalidReason` (data-model.md §3 `McpEndpointResolution.status`/`.path`/`.reason`), `McpSnapshot` (data-model.md §4), `McpEndpointConsent` (data-model.md §5 `McpEndpointConsent.endpointId`, `.releaseId`, `.targetId`, `.snapshot`, `.consentedAt`, `.consentedBy`), `McpParticipationState` and `McpProviderState` (data-model.md §7); extend `GrantRef.kind` with `'mcp'` (data-model.md §6 `GrantRef.kind`)
- [X] T005 Add the `mcp@1` entry to the CONTRACTS table and export `MCP_CONTRACT_REF` in `packages/shared/src/contracts.ts` (data-model.md §1 `id`, `shape`, `providerKind`, `participation`, `acceptorBlock`, `providerGrant`); export `MCP_ID_PATTERN` (data-model.md `AppMcpEndpoint.id`), `MCP_SERVICE_PATTERN` (`AppMcpEndpoint.service`), `MCP_PATH_PATTERN` (`AppMcpEndpoint.path`; regex text identical to contracts/mcp-manifest-block.md), `MCP_PARAM_NAME_PATTERN` and `MCP_PARAM_VALUE_PATTERN` (`AppMcpEndpoint.params`) and `MCP_ENV_KEY_PATTERN` (`AppMcpEndpoint.auth` `secretEnv`, `AppMcpEndpoint.params` `env`); add the pure reader `mcpEndpoints(block)` after `backupParticipations` that returns only well-formed plural entries (a singular object yields none, D02-1)
- [X] T006 [P] Write `packages/server/src/__tests__/shared/mcp-endpoints.test.ts`: table tests for `mcpEndpoints()` and every exported pattern — each valid/invalid field of data-model.md `AppMcpEndpoint`, singular object rejected, unknown keys, ≥ 9 entries, the path attack corpus (`%2e%2e`, `%2F`, `..`, `.`, `//`, empty segment, `\`, `:`, `@`, `?`, `#`, space, control chars, non-ASCII, 257 chars), placeholder grammar and ≤ 2 placeholders
- [X] T007 [P] Extend `packages/server/src/__tests__/bundles/contracts.test.ts`: `mcp@1` is known, `provides: ["mcp@1"]` from a catalog app is dropped with a warning (existing `coerceRefs`), an `mcp` block without `accepts: ["mcp@1"]` is reported by `findUndeclaredAcceptorBlocks`, and `consumes: mcp` grants nothing
- [X] T008 Reserve `hola-mcp-gateway` and `hola-mcp-auth` in `PLATFORM_HOLA_ALIASES` in `packages/shared/src/compose-validate.ts` (D02-8); add refusal cases (exact, upper-case, trailing dot, as `hostname`, as network alias) to `packages/server/src/__tests__/validation/compose-dns-names.test.ts`, and assert the refusal fires on the install, upgrade and rollback validation call sites (FR-061)
- [X] T009 Add `ipv4Address` and `deploymentLabel` (`sh.hola.deployment`) to `NetworkEndpoint` and `endpointFromInspect` in `packages/server/src/services/core/docker.ts`, and to the Mock network model (data-model.md §8 `NetworkEndpoint.ipv4Address`, `NetworkEndpoint.deploymentLabel`); an endpoint without an IPv4 address yields an empty string, never a guessed value; cover both in `packages/server/src/__tests__/docker/network-endpoint.test.ts`
- [X] T010 Create `packages/server/src/services/core/mcp-aggregation.ts`: `resolveMcpProvider(raw = process.env.HOLA_MCP_ENABLED)` (unset/`false` → off; `true` → on; anything else → off with a warning, D02-10), `resolveMcpGatewayContainer()` (`HOLA_MCP_GATEWAY_CONTAINER`, default `hola-mcp-gateway`), the `McpAggregationService` interface with the slice 02 methods `providerStatus()` and `participation(input)`, `RealMcpAggregationService` and `MockMcpAggregationService`
- [X] T011 Register `mcp` Real/Mock in `packages/server/src/services/simple-factory.ts` and add it to `packages/server/src/__tests__/contract/real-services-contract.test.ts` (same interface shape for Real and Mock)
- [X] T012 [P] Write `packages/server/src/__tests__/services/mcp-aggregation.test.ts`: provider switch table (unset, `false`, `true`, `TRUE`, `1`, `yes`, empty string) and the warning text for an unrecognised value
- [X] T013 [P] Create `packages/server/src/services/core/mcp-identity.ts` with `mcpTargetId(deploymentId, endpointId, taken)` (D02-11: lowercase base32 of SHA-256(`deploymentId` + `\0` + `endpointId`), 10 chars, 12 on a host-wide collision with a different pair; data-model.md `McpEndpointConsent.targetId`) and test determinism, alphabet, length and collision extension in `packages/server/src/__tests__/services/mcp-identity.test.ts`

**Checkpoint**: shared vocabulary, contract entry, provider switch and endpoint fields exist; every
existing test still passes and every app's compose is untouched.

---

## Phase 3: Outcome A — a bundle's `mcp` block is accepted, checked and carried with its release (Priority: P1) — US2

**Goal**: a bundle author's plural `mcp` block survives publish-time coercion, is resolved against
the compose file and app env at finalize, and travels catalog → draft → finalized manifest →
release → deployment detail unchanged; an install that never mentions MCP behaves byte-for-byte
as before (FR-001–FR-004, FR-032, FR-054).

**Independent test**: install a fixture bundle that declares two endpoints (one valid, one with a
missing service) without consenting; the deployment detail shows both endpoints (`ok` and
`invalid: service-missing`), MCP stays disabled, and the materialized compose equals the same
bundle without the block.

### Tests for Outcome A (write first, see them fail)

- [X] T014 [P] [US2] Write `packages/server/src/__tests__/catalog/manifest-mcp.test.ts` for `coerceManifestMcp`: shape faults (each field of data-model.md `AppMcpEndpoint`, duplicate `id` first-wins, singular object, unknown keys, non-array) are dropped with exactly one warning each; `accepts: ["mcp@1"]` with no surviving entry keeps the ref and yields no endpoints
- [X] T015 [P] [US2] Write `packages/server/src/__tests__/drafts/mcp-resolution.test.ts` for `resolveMcpEndpoints`: one case per data-model.md `McpEndpointResolution.reason` (`service-missing`, `multi-replica` via `deploy.replicas` and via `scale`, `network-mode`, `not-on-default-network`, `secret-not-declared`, `secret-empty`, `param-not-declared` incl. a secret entry, `param-value-invalid`) and the `ok` case with placeholders substituted into the concrete `path`
- [X] T016 [P] [US2] Write `packages/server/src/__tests__/drafts/mcp-propagation.test.ts`: `mcp` flows catalog detail → draft → finalized manifest (with `mcpResolution` inside `canonicalSpec`, so the checksum changes when it changes) → release → `EnhancedDeploymentDetail`; and extend `packages/server/src/__tests__/drafts/read-only-fields.test.ts` so a PATCH naming `mcp` or `mcpResolution` is refused
- [X] T017 [P] [US2] Write `packages/server/src/__tests__/deployments/mcp-compose-unchanged.test.ts`: the materialized compose for a bundle with and without an `mcp` block, with MCP disabled and enabled, is byte-identical (FR-004, SC-012 (e) render half)
- [X] T018 [P] [US2] Extend `packages/server/src/__tests__/catalog/manifest-agreement.test.ts` with the array-of-objects evaluator keywords (`items`, `properties`, `required`, `additionalProperties: false`, `patternProperties`, `maxProperties`, `minItems`, `maxItems`, `minimum`, `maximum`, `oneOf` exactly-one) and with an `unsupported-schema` case for any other keyword; add the `mcp` block contract probes and the contract-ref enum check (apps `acceptableContractRef` contains `mcp@1`, `appProvidedContractRef` does not)

### Implementation for Outcome A

- [X] T019 [US2] Create `packages/server/src/services/core/manifest-mcp.ts` with `coerceManifestMcp(raw, defaultEnv, logger, ctx)` (enforces data-model.md `AppMcpEndpoint.id` uniqueness and the shape of `AppMcpEndpoint.transport`, `.service`, `.port`, `.path`, `.params`, `.auth` through the T005 patterns), `resolveMcpEndpoints(endpoints, compose, appEnv)` (pure; data-model.md `McpEndpointResolution.status`, `.path`, `.reason`), `mcpSnapshot(endpoint, resolution)` and `sameMcpSnapshot(a, b)` (data-model.md §4 `McpSnapshot.service`, `McpSnapshot.port`, `McpSnapshot.path`, `McpSnapshot.authMode`, `McpSnapshot.secretEnv`); the `secretEnv` check reads only the `isSecret` flag and emptiness, never logs or returns the value
- [X] T020 [US2] Call `coerceManifestMcp` after `coerceAccepts` in `packages/server/src/services/core/catalog.ts` (`:787-855`) and return `mcp` on the version detail
- [X] T021 [US2] Add `mcp` / `mcpResolution` to `GetCatalogAppVersionDetailResponse`, `Draft` and `EnhancedDeploymentDetail` in `packages/shared/src/index.ts` (read-only; not in any PATCH request type)
- [X] T022 [US2] Thread `mcp` through `packages/server/src/services/core/draft.ts` like `push`/`restore` (`:64-148`, `:713-762`, `:902`, `:1188-1212`, `:1301-1320`, Mock `:1515-1530`): outside the PATCH allowlist; at finalize run `resolveMcpEndpoints` and store `mcpResolution` on the finalized manifest inside `canonicalSpec`
- [X] T023 [US2] Extend the evaluator in `packages/server/src/services/core/manifest-contract.ts` (`:89-193`) with the keywords of T018 (D02-12); still report any other keyword as `unsupported-schema`
- [X] T024 [US2] Register the `mcp` block `FieldContract` (whole-block probes over a fixed `defaultEnv` base) and the `appsValidatorRules` list (unique `id`; `secretEnv` → `isSecret` entry; `params` → non-secret entry; placeholders ↔ `params` keys; `minHolaVersion` floor) in `packages/server/src/services/core/manifest-contract.ts`, plus the contract-ref enum check in `packages/server/src/check-manifest-agreement.ts`
- [X] T025 [P] [US2] Document the array-of-objects support, the `mcp` entry, `appsValidatorRules` and the contract-ref check in `docs/MANIFEST_AGREEMENT.md`

**Checkpoint**: Outcome A is demonstrable with Mock services; nothing can be enabled yet.

---

## Phase 4: Outcome B — the operator opts in per endpoint; nothing is granted until granted (Priority: P1) — US2

**Goal**: MCP is off for every deployment until an admin enables it and consents to named
endpoints, at create, at promote or later; every change is a grant with history, delta and
revert; refusals are explicit (FR-044, FR-046, FR-048, SC-016).

**Independent test**: create from a draft with `mcpConsents: ["notes"]` under `enforce` → record
has `mcpEnabled: true` and one consent with a persisted `targetId`; the same request under
`legacy` → `MCP_LEGACY_ISOLATION` and nothing staged; revoke `mcp:notes` → consent gone, history
`revoked`; a promote that changes the endpoint's path → old consent `dropped`, endpoint
`pending-consent`.

### Tests for Outcome B (write first, see them fail)

- [X] T026 [P] [US2] Extend `packages/server/src/__tests__/deployments/grant-lifecycle.test.ts`: `computeGrantDelta` yields MCP refs `carried` on an equal snapshot, `added` on a new or changed snapshot (any change is a widening), `removed` when gone or now `invalid`; `unansweredAdded` ignores `kind: 'mcp'`; `applyUpgradeGrants` writes consents; `parseGrantState` rejects malformed `mcpEnabled` / `mcpConsents` (exhaustive parser); `planGrantRevert` restores both fields
- [X] T027 [P] [US2] Write `packages/server/src/__tests__/deployments/mcp-consent.test.ts`: create / `addGrants` / revoke `mcp:<id>` / disable `mcp:*` — success paths, history actions (`consented`, `revoked`, one `revoked` per consent on disable), and refusals `MCP_LEGACY_ISOLATION`, `GRANT_NOT_DECLARED`, `MCP_ENDPOINT_INVALID`, `GRANT_NOT_HELD` with nothing staged or persisted on refusal; consent while the provider is off is recorded (participation `denied: provider-disabled`)
- [X] T028 [P] [US2] Write `packages/server/src/__tests__/deployments/mcp-promote.test.ts`: promote with and without `PromoteDeploymentRequest.mcpConsents`; MCP `added` never blocks the upgrade; carried consents keep their `targetId`; the change is recorded under the grant lock inside the lifecycle lock so the spec 014 revert snapshot covers it
- [X] T029 [P] [US2] Extend `packages/server/src/__tests__/deployments/grant-privileges.test.ts`: MCP consent, revoke and disable require the grant capability (admin-only, spec 012 FR-038) on the existing routes
- [X] T030 [P] [US2] Write `packages/server/src/__tests__/deployments/mcp-no-secret-leak.test.ts`: with a known bearer secret value in app env, the value appears in no persisted record (`metadata.json`, release, finalized manifest), no API payload and no captured log line across create, promote, grant, revoke and disable
- [X] T031 [P] [US2] Extend `packages/server/src/__tests__/contract/http-error-contract.test.ts` with the new codes `MCP_LEGACY_ISOLATION` and `MCP_ENDPOINT_INVALID` (status and body shape)

### Implementation for Outcome B

- [X] T032 [US2] Fold MCP into `packages/server/src/services/core/grant-lifecycle.ts`: `computeGrantDelta` (`:58`), `unansweredAdded` (`:110`), `applyUpgradeGrants` (`:142`), `GrantState` / `GRANT_STATE_FIELDS` (`:208-217`, adding data-model.md §5 `mcpEnabled`, `mcpConsents`), the exhaustive parsers (`:253-323`) and `planGrantRevert` (`:366`) (D02-3)
- [X] T033 [US2] Add `mcpConsents?: string[]` to `CreateDeploymentFromDraftRequest`, `PromoteDeploymentRequest` and `AddDeploymentGrantsRequest`, and `mcpEnabled` / `mcpConsents` to `EnhancedDeploymentDetail`, in `packages/shared/src/index.ts`
- [X] T034 [US2] In `createFromDraft` in `packages/server/src/services/core/deployment.ts` (`:1978-2165`) validate `mcpConsents` before anything is staged (legacy → `MCP_LEGACY_ISOLATION`; undeclared → `GRANT_NOT_DECLARED`; `invalid` resolution → `MCP_ENDPOINT_INVALID`), then write `mcpEnabled: true` and one `McpEndpointConsent` per id with `targetId` from `mcpTargetId` against the host-wide set of persisted target ids (data-model.md `McpEndpointConsent.targetId`) and history `consented`
- [X] T035 [US2] In `packages/server/src/services/core/deployment.ts` add MCP to `addGrantsLocked`, make `revokeGrantLocked` accept `mcp:<endpointId>` (`GRANT_NOT_HELD` otherwise), add `disableMcp` (`mcp:*`: clears `mcpEnabled` and `mcpConsents`, one `revoked` entry per consent), and add `commitMcpGrantChange` that persists, then schedules a `reconcilePlatformAttachments` pass for that deployment that the request does not await, and never queues a restart (D02-3; constitution III: no Docker work in the request handler; the 60 s pass is the backstop)
- [X] T036 [US2] Extend promote in `packages/server/src/services/core/deployment.ts`: `TargetDeclaration` and `readActiveDeclaration` (`:2607`, `:4573`) carry `accepts`, `mcp`, `mcpResolution`; `recordUpgradeGrants` (`~:2560-2600`) records MCP refs and answers `PromoteDeploymentRequest.mcpConsents`
- [X] T037 [US2] Thread `mcpConsents` through the existing create, promote and `POST /api/deployments/:id/grants` handlers and accept `mcp:<endpointId>` / `mcp:*` on `DELETE /api/deployments/:id/grants/:grantId` in `packages/server/src/server.ts` (`:1489-1495`, `:1675-1780`, `:1798-1820`); add no new route

**Checkpoint**: consent is recorded, refused, revoked and reverted correctly with Mock services;
nothing attaches yet.

---

## Phase 5: Outcome C — a consented, running endpoint gets an isolated channel; nothing else is reachable (Priority: P1) — US2

**Goal**: the reconciler attaches the gateway container to exactly the default networks of
enabled deployments with ≥ 1 consented, valid, running endpoint under `enforce` with the provider
on, detaches it everywhere else, refuses any app impersonating a platform name, and reads each
endpoint's address from its own network endpoint (FR-032, FR-040, FR-045, FR-054, FR-059–FR-061;
SC-008, SC-012 (a)/(b)/(d)/(e)/(f) with a stand-in, SC-016).

**Independent test**: with the stand-in gateway, enabling app A's endpoint attaches the stand-in to
A's default network only; B (enabled, same service name) is reachable only through B's own address;
C (not enabled) has no gateway endpoint; revoke/disable/`legacy`/uninstall detach within one pass.

### Tests for Outcome C (write first, see them fail)

- [X] T038 [P] [US2] Extend `packages/server/src/__tests__/deployments/platform-attachments.test.ts`: `desiredAttachments` row table for data-model.md §8 `AttachmentInput.mcpServices` (provider off, `legacy`, deployment disabled, `mcpEnabled` absent, pending-consent only, consented, consent for an `invalid` endpoint, consent for a release that no longer declares it) and `DesiredAttachment.whenServicesRunning` (no running service → row dropped; one running → kept); an app endpoint naming itself `hola-mcp-gateway` / `HOLA-MCP-GATEWAY` / `hola-mcp-gateway.` is refused and the gateway detached; `reconcileAll` detaches the gateway from unclaimed networks; and when the network's endpoints cannot be read the `mcp` row is not attached (an existing attachment is detached) and the result names why (FR-060 fail-closed)
- [X] T039 [P] [US2] Write `packages/server/src/__tests__/services/mcp-endpoint-address.test.ts` for `readMcpEndpointAddress` on the Mock Docker model: one matching container → `{ ok: true, ip }`; none → `not-running`; two (scaled) → `multi-replica`; a container with the right service name but another compose project or another `sh.hola.deployment` label is ignored; no IPv4 → `unreadable` (data-model.md §9)
- [X] T040 [US2] Write the Docker-gated `packages/server/src/__tests__/integration/mcp-channel-isolation.it.ts` (real daemon, Hola's real `PlatformAttachmentReconciler`, stand-in gateway `alpine:3.20` named by `HOLA_MCP_GATEWAY_CONTAINER` with an admin listener bound to a stand-in `hola` network only, upstreams `traefik/whoami:v1.11.0`): two enabled apps whose MCP services share the service name plus one app not enabled; assert SC-012 (a) listener half, (b), (d) via `readMcpEndpointAddress`, (e), (f); no host ports; no network shared between apps; the stand-in has an endpoint only on enabled networks; app A cannot reach app B through any stand-in address; disable, revoke, switch to `legacy`, uninstall and a failed install each leave no stand-in endpoint and no stale consent; an app aliasing `hola-mcp-gateway` is refused and the stand-in detached; record SC-012 (c) and SC-018's gateway-call half as NOT RUN (slice 03); clean up every container and network it creates, scoped by its own name prefix
- [X] T041 [US2] Add `./src/__tests__/integration/mcp-channel-isolation.it.ts` to the `test:integration` script in `packages/server/package.json` (stays out of the default `bun test` run)

### Implementation for Outcome C

- [X] T042 [US2] Implement `readMcpEndpointAddress(docker, { network, project, deploymentId, service })` in `packages/server/src/services/core/mcp-identity.ts` (D02-7, data-model.md §9): exactly one running container matching compose project + service + `sh.hola.deployment`, IPv4 on that network; fails closed on anything unreadable
- [X] T043 [US2] Extend `packages/server/src/services/core/platform-attachments.ts`: `PlatformContainers.mcp` (`:57-66`, `:100-110`; data-model.md §8 `PlatformContainers.mcp`), `AttachmentReason` `+ 'mcp'` (`:112`; data-model.md §8 `AttachmentReason`), `AttachmentInput.mcpServices` and the `mcp` row with `whenServicesRunning` and no aliases (`:114-148`; data-model.md §8 `AttachmentInput.mcpServices`, `DesiredAttachment.whenServicesRunning`), `containers.mcp` in `managed()` (`:206-212`), and in `reconcileDeployment` (`:277-321`) drop an `mcp` row none of whose services has a running endpoint
- [X] T044 [US2] Derive `mcpServices` in `platformTarget` in `packages/server/src/services/core/deployment.ts` (`:3576-3605`): non-empty only when `resolveMcpProvider()` is on, isolation is `enforce`, the deployment is enabled, `mcpEnabled` is true, and the consent's snapshot equals the active release's resolved endpoint (read-time intersection, D02-4); `legacy` keeps returning no target
- [X] T045 [US2] Confirm `startNetworkIsolation` (`deployment.ts:9406-9424`) and the 60 s pass re-derive the `mcp` rows on startup and periodically, and that `detachPlatformAttachments` before every `compose down` covers `containers.mcp`; extend `packages/server/src/__tests__/deployments/network-isolation-lifecycle.test.ts` for uninstall and failed-install detach and for restart rehydration (a fresh service instance over the persisted records derives the same `mcp` rows with no new consent, FR-002)

**Checkpoint**: Outcome C proven hermetically and, where a daemon exists, by T040; never claimed
from a mock.

---

## Phase 6: Outcome D — the operator sees provider state and why each endpoint is (not) participating (Priority: P2) — US5

**Goal**: the contract rollup and deployment detail report the `mcp@1` provider state and a
per-endpoint participation state with its reason, computed, never stored (FR-046, SC-016).

**Independent test**: with the provider off, a consented endpoint reports `denied:
provider-disabled` and the provider reports `available`; under `legacy` the provider reports
`denied: legacy-isolation`; an endpoint whose service is stopped reports `denied: not-running`.

- [X] T046 [P] [US5] Extend `packages/server/src/__tests__/deployments/contract-rollup.test.ts`: provider states `available`, `enabled`, `denied` (`legacy-isolation`) and per-endpoint participation `declared`, `invalid`, `pending-consent`, `consented`, `denied` with each reason (`legacy-isolation`, `provider-disabled`, `attachment-refused`, `not-running`, `multi-replica`) per data-model.md §7 `McpParticipationState`; `healthy`/`degraded`/`active` never appear in slice 02
- [X] T047 [US5] Implement `providerStatus()` (data-model.md §7 `McpProviderState`) and `participation(input)` (data-model.md §7 `McpParticipationState`) in `packages/server/src/services/core/mcp-aggregation.ts` (Real reads the provider switch, isolation mode and the reconciler's last refusal/endpoint observations; Mock is settable); with the provider on but no gateway container present (always the case before slice 03), consented endpoints report `denied: attachment-refused` naming the missing container
- [X] T048 [US5] Add `platformProvider` to `ContractRollup` and `mcp` participation to `ContractParticipant` in `packages/shared/src/index.ts`, and fill them in `buildContractRollup` / `getContracts` in `packages/server/src/services/core/deployment.ts` (`:2897-2912`)
- [X] T049 [US5] Log the provider state once at startup in `startNetworkIsolation` (`packages/server/src/services/core/deployment.ts`), including the warning for an unrecognised `HOLA_MCP_ENABLED`, without logging any endpoint secret

**Checkpoint**: an operator can tell from the API why MCP is or is not participating.

---

## Phase 7: Outcome E — rollback, revert and restart converge to exactly the consented state (Priority: P2) — US6

**Goal**: rollback prunes consents the target no longer matches and never adds any; reverting an
unstarted promote restores the previous MCP state; a restart or restore re-derives attachments
from records alone (FR-048, D02-4, D02-15).

**Independent test**: promote v2 (adds endpoint `b`, consented) then roll back to v1 (no `b`) →
`b` is `dropped` in history and not re-consented by a later promote to v2; restart Hola → the same
attachments are rebuilt with no new consent.

- [X] T050 [P] [US6] Write `packages/server/src/__tests__/deployments/mcp-rollback.test.ts`: rollback removes consents whose endpoint the target does not declare with an equal snapshot (history `dropped`), keeps equal-snapshot consents and their `targetId`, never adds one; a later promote back does not revive a dropped consent
- [X] T051 [US6] Extend the "promote reverted before `up`" block of `packages/server/src/__tests__/deployments/grant-lifecycle.test.ts` (after T026, same file): `revertUnstartedPromote` restores `mcpEnabled` / `mcpConsents` exactly (spec 014 snapshot), history `reverted:*`; a consent revoked while the reverted upgrade was in flight stays revoked
- [X] T052 [P] [US6] Write `packages/server/src/__tests__/deployments/mcp-backup-restore.test.ts`: consents travel through platform backup and restore unchanged, contain names and numbers only, and a restored deployment attaches only after the reconciler re-reads its address (D02-15)
- [X] T053 [US6] Implement the D02-4 prune inside `rollback` in `packages/server/src/services/core/deployment.ts` (`:3267`), under the grant lock inside rollback's lifecycle lock, recording `dropped` per removed consent; rollback still only enqueues its job (constitution III) and the attachments follow from that job's post-`up` reconcile and the read-time intersection, with no Docker call in the request

**Checkpoint**: every lifecycle path either keeps, prunes or restores consent; none widens it.

---

## Phase 8: try-hola/apps — schema, validator and checks (separate PR, held) (Priority: P1) — US2

**Purpose**: the catalog repository accepts and checks the block so a later bundle can declare it.
**Separate repository and separate PR** (`try-hola/apps`, local checkout `/home/user/apps`). It is
opened alongside the hola PR, its head commit is the hermetic agreement fixture (T061), and it
**merges only after the hola release that honours `mcp@1` is released**. **No bundle declares
`mcp` in this slice**; this phase changes no `src/*/src/manifest.json`.

- [X] T054 [US2] Add the `mcp` property to `/home/user/apps/schemas/manifest.schema.json` exactly as in contracts/mcp-manifest-block.md (same `MCP_PATH_PATTERN` text as T005; data-model.md `AppMcpEndpoint.id`, `.service`, `.port`, `.path`, `.params`, `.auth`) and add `mcp@1` to the acceptable/consumed contract-ref enums but not to `appProvidedContractRef`
- [X] T055 [US2] Add the rules beyond the schema to `/home/user/apps/bin/validate-manifest.mjs` (contracts/mcp-manifest-block.md § Rules beyond the schema): unique `id`; `mcp` requires `accepts: ["mcp@1"]` and vice versa; `service` exists in `compose.yaml`; `auth.secretEnv` names an `isSecret` `defaultEnv` entry; each `params.<name>.env` names a non-secret entry; placeholders equal `params` keys; `deploy.replicas`/`scale` > 1 refused; `minHolaVersion` ≥ the first hola release honouring `mcp@1` as a dedicated `MCP_MIN_HOLA_VERSION` check (not a `REQUIRED_FEATURES_SINCE` row, whose comment reserves that table for required-class features)
- [X] T056 [US2] Add valid and invalid `mcp` cases to `/home/user/apps/bin/validators.selftest.sh` (perturbing the existing base manifest with `jq`): one per schema rule and one per rule of T055, including the path attack corpus of T006 and a missing floor
- [X] T057 [US2] Extend `/home/user/apps/bin/build-catalog.selftest.sh`: `catalog.json` entries carry no `mcp` block, and a floored `mcp` bundle version below the floor lands in `gatedVersions`
- [X] T058 [US2] Add a guard to `/home/user/apps/bin/validators.selftest.sh` (or the catalog selftest) asserting no `src/*/src/manifest.json` declares `mcp` while this PR is held, removed by slice 06
- [X] T059 [P] [US2] Document the block, the consent model ("declaring exposes nothing"), the single-replica rule (FR-054) and the floor in `/home/user/apps/docs/contributing/manifest-reference.md`, with the not-shipped wording until the hola release
- [X] T060 [US2] Run `bash bin/validators.selftest.sh`, `bash bin/build-catalog.selftest.sh` and `node bin/validate-manifest.mjs` in `/home/user/apps` and record the output in the apps PR description; mark the PR "do not merge before the hola release honouring `mcp@1`"

**Checkpoint**: the apps PR is green and held; its head commit is ready to pin as the fixture.

---

## Phase 9: Polish & cross-cutting concerns

- [X] T061 Refresh `packages/server/src/__tests__/fixtures/apps-manifest.schema.json` from the apps PR head commit and set `APPS_FIXTURE_REF` in `packages/server/src/__tests__/catalog/manifest-agreement.test.ts:20` to that commit (D02-13); the hermetic agreement test passes against it
- [X] T062 Run `bun run --cwd packages/server manifest-agreement --apps-ref <apps PR head sha>` (or the `Manifest agreement` workflow by dispatch against that ref) and record the result as merge evidence; the scheduled run against apps `main` reports `missing-in-schema` for `mcp` until the apps PR merges (expected, non-required)
- [X] T063 [P] Align the PROPOSED amendment text in `docs/adr/0008-app-network-isolation.md` with D02-7 (addressing by endpoint IP; no injected `mcp-<deploymentId>` alias) and D02-8 (reserved names) before it goes to the owner for ratification
- [X] T064 [P] Document `HOLA_MCP_ENABLED` and `HOLA_MCP_GATEWAY_CONTAINER` in `docs/OPERATIONS.md` as not shipped (no gateway exists until slice 03), worded so `bun run --cwd packages/release docs check` (`mcp-shipped` rule) passes
- [X] T065 [P] Add an Unreleased entry to `CHANGELOG.md` describing the slice 02 groundwork (contract, consent, channel) and stating MCP aggregation is not shipped
- [X] T066 [P] Update the slice 02 rows of spec.md § Requirement Traceability (`specs/002-mcp-aggregation/spec.md`) with the tests that now cover FR-001–004, FR-032, FR-040, FR-044, FR-046, FR-048, FR-054, SC-012 (a)/(b)/(d)/(e)/(f), SC-016, and mark SC-012 (c) / SC-018 gateway half as slice 03
- [X] T067 Run every command in `specs/002-mcp-aggregation/quickstart.md` and record pass/fail/NOT RUN per command — run 2026-12-17: §1 hermetic suites PASS (server 2978 pass / 0 fail); §2 `manifest-agreement --schema <apps worktree>` PASS ("OK"), `--apps-ref 5048b18` reports 3 expected pre-merge mismatches (mcp missing in apps main; plan D02-13), apps `validators.selftest.sh`, `build-catalog.selftest.sh`, `validate-manifest.mjs` PASS; §3 IT PASS (see T071); §4 lint/typecheck/test/build/docs check PASS

---

## Merge gates (slice 02) — all must hold before the hola PR merges

- [X] T068 Owner ratification recorded (owner decision pending 3): ADR 0008 and constitution 2.2.0 (spec 012), ADR 0004 §14 and the ADR 0008 `mcp` row — files `docs/adr/0008-app-network-isolation.md`, `docs/adr/0004-capability-contracts.md`, `.specify/memory/constitution.md`; implementation may proceed before this, merging may not — owner ratified 2026-12-17 (in chat)
- [ ] T069 Full CI green on the hola PR: `bun run typecheck`, `bun run lint`, `bun run test`, `bun run build`, `bun run --cwd packages/release docs check`
- [X] T070 try-hola/apps PR (Phase 8) green and held (try-hola/apps#268, draft); its merge is scheduled after the hola release that honours `mcp@1`, not with this PR
- [X] T071 Docker-gated suite run on a real daemon with output recorded in the PR: `bun test ./src/__tests__/integration/mcp-channel-isolation.it.ts` plus `app-network-isolation.it.ts`, `platform-dns-names.it.ts`, `hola-network-aliases.it.ts` (from `packages/server`); a run that could not happen is reported as NOT RUN with its cause, never as passed — run 2026-12-17 on a local Docker 29.9.3 (not a real host): `mcp-channel-isolation.it.ts` 13 pass / 0 fail; `app-network-isolation.it.ts` + `platform-dns-names.it.ts` 13 pass / 0 fail; `hola-network-aliases.it.ts` 11 pass / 9 fail (the same 9 fail on unmodified main under local Compose v5, pre-existing, unrelated). SC-012 (c) and the SC-018 gateway-call half are NOT RUN (slice 03).
- [X] T072 (filed: #737 slice 03 inputs, #738 slice 06 prerequisites, #739 real-gateway and real-host evidence, #740 channel width and the sidecar re-open condition, #741 hola-network-aliases under Compose v5) File follow-up issues (not filed by the design pass) for: the channel-width owner decision (whole default network vs selected service only; plan § OPEN); the apps-schema merge order (plan § OPEN); slice 03 rendering targets from `readMcpEndpointAddress` and re-reading on recreate; SC-012 (c) front-CIDR and SC-018 gateway-call half on a real gateway; the 64-char tool-name warning (FR-055 rendering); the sidecar re-open condition (D02-14); removing the T058 guard in slice 06; any deferral found while implementing

---

## Dependencies & execution order

### Phase dependencies

- **Setup (1)** → **Foundational (2)** → outcomes.
- **Outcome A (3)** depends on 2. **Outcome B (4)** depends on 3 (consent needs `mcpResolution`).
- **Outcome C (5)** depends on 4 (rows need consents) and on T009/T013.
- **Outcome D (6)** depends on 5 (reasons come from the reconciler); T046 can be written after 4.
- **Outcome E (7)** depends on 4; T053 also on 5 for the reconcile call.
- **try-hola/apps (8)** depends only on the block shape fixed in contracts/mcp-manifest-block.md and T005's pattern text; it runs in parallel with 3–7 in its own repository.
- **Polish (9)**: T061/T062 depend on 8; the rest on 3–7.
- **Merge gates** last; T068 can be obtained at any time after T063 (the owner ratifies the aligned ADR 0008 text).

### Within each outcome

Tests first and failing → shared types → pure helpers → service edits → route threading.
`deployment.ts` tasks (T034–T036, T044, T045, T048, T049, T053) are sequential.

### Parallel opportunities

- Phase 2: T006, T007, T012, T013 together after T004/T005.
- Phase 3 tests T014–T018 together; T025 alongside implementation.
- Phase 4 tests T026–T031 together (T051 later shares T026's file).
- Phase 5 tests T038, T039 together; T040 alongside implementation (needs a daemon).
- Phase 8 entirely parallel to Phases 3–7 (different repository).
- Polish T063–T066 together.

## Parallel example: Outcome A

```bash
# Tests first, in parallel (different files):
Task: "T014 coercer tests in packages/server/src/__tests__/catalog/manifest-mcp.test.ts"
Task: "T015 resolution tests in packages/server/src/__tests__/drafts/mcp-resolution.test.ts"
Task: "T016 propagation tests in packages/server/src/__tests__/drafts/mcp-propagation.test.ts"
Task: "T017 byte-identical compose test in packages/server/src/__tests__/deployments/mcp-compose-unchanged.test.ts"
Task: "T018 agreement evaluator tests in packages/server/src/__tests__/catalog/manifest-agreement.test.ts"
```

## Implementation strategy

### MVP first

Phases 1–3 (Outcome A): the block is accepted, checked and carried, with every existing install
byte-identical. It is safe to stop here: nothing can be enabled.

### Incremental delivery

1. A (declare) → 2. B (consent, still nothing attached) → 3. C (channel, the security proof) →
4. D (visibility) → 5. E (convergence). The apps PR (8) is prepared alongside and held.
Each step keeps the default-off invariant: a deployment nobody consented for never changes.

### Notes

- Slice 02 merges as one hola PR plus one held apps PR; the parent session owns git.
- Never claim a Docker-gated result from a mock run; report NOT RUN.
- No secret value in any record, payload, log line or public document.
