# Tasks: Application Isolation, Privilege Grants and Credential Boundaries

**Input**: `specs/012-app-isolation-grants/` (plan.md, spec.md, research.md, data-model.md, contracts/)
**Tests**: included (spec requires negative tests; Docker-gated `*.it.ts` are written but cannot run here).

Format: `- [ ] T### [P?] [US?] description (file)`. `[P]` = parallelizable (different files, no dependency).

## Phase 1: Setup

- [ ] T001 Confirm baseline: `bun install --frozen-lockfile`, then `bun --cwd packages/server test` and record the pre-change pass/fail counts in the PR (packages/server)

## Phase 2: Foundational (blocking)

- [ ] T002 [P] Shared types: `ElevatedPermissionType` += `'privileged'`; `ElevatedPermission.services?`; `ElevatedGrantRecord`, `GrantHistoryEntry`, `GrantDelta`, `GrantRef`; `ELEVATED_IMPACT`; `elevatedGrantId()`; `CAPABILITIES.MANAGE_GRANTS = 'manage:grants'`; request fields (`elevatedConsents`, `grants`, `declinedGrants`, `declinedElevated`) on create/promote request types; deployment detail fields (`grantedElevated`, `legacyElevated`, `grantHistory`, `contracts.elevated/history/declaredNotGranted`, `networkIsolation`); `SystemStatus.networkIsolation`; session list types (packages/shared/src/index.ts)
- [ ] T003 [P] DockerService: `connectNetwork(network, container)`, `disconnectNetwork(network, container)`, `containerNetworks(container)` on the interface, `RealDockerService` (argv `execFile`, "already exists"/"is not connected" idempotent) and `MockDockerService` (recorded calls + attachment map + failure switch) (packages/server/src/services/core/docker.ts)

## Phase 3: User Story 1 — network isolation (P1) 🎯

Goal: app containers never on `hola`; Traefik + declared channels attached per app; identity DB internal; migration + rollback.
Independent test: T004–T008 unit tests green; T015 gated it test written.

- [ ] T004 [P] [US1] Tests for compose rewrites: `attachRoutingAlias` puts the alias on the ingress service's `default` network and never declares `hola`; `ensureServicesOnDefault` skips `hola-docker-proxy`; `defaultNetworkName` returns `app-<id>` or the unrenamed name (packages/server/src/__tests__/routing/compose-network-isolation.test.ts)
- [ ] T005 [P] [US1] Tests for `resolveIsolationMode` (enforce default, legacy, unknown→enforce) and `desiredAttachments` (routing, contract, ldap, oidc-internal-only, tailscale-only has no Traefik) and the reconciler (connect missing, disconnect stale, detachAll, refuse foreign container on app network, Docker failure reported not thrown) (packages/server/src/__tests__/deployments/platform-attachments.test.ts)
- [ ] T006 [P] [US1] Validator tests: external network, network `name:`, `network_mode: bridge` refused; existing tests unchanged (packages/server/src/__tests__/validation/compose-network-policy.test.ts)
- [ ] T007 [US1] Implement `attachRoutingAlias`, `ensureServicesOnDefault`, `defaultNetworkName` (packages/server/src/services/core/compose-network.ts)
- [ ] T008 [US1] Implement `platform-attachments.ts`: `resolveIsolationMode`, platform container names from env, `desiredAttachments`, `PlatformAttachmentReconciler` (`reconcileDeployment`, `detachAll`, `reconcileAll`, `start/stop` periodic timer, `HOLA_PLATFORM_ATTACH_INTERVAL_MS`) (packages/server/src/services/core/platform-attachments.ts)
- [ ] T009 [US1] Validator refusals `NETWORK_EXTERNAL_NOT_ALLOWED`, `NETWORK_NAME_NOT_ALLOWED`, `NETWORK_MODE_NOT_ALLOWED` (bridge) (packages/shared/src/compose-validate.ts)
- [ ] T010 [US1] `materializeCompose` call sites: in `enforce` mode use `attachRoutingAlias` (Traefik-routed only) and `ensureServicesOnDefault` for contract providers; `legacy` keeps the pre-feature calls (packages/server/src/services/core/deployment.ts)
- [ ] T011 [US1] `runLifecycleJob`/teardown call sites: reconcile after each successful `composeUp`; `detachAll` before every `composeDown` (stop/delete/data-aware rollback/teardown); attach failure logged to the job and deployment (packages/server/src/services/core/deployment.ts)
- [ ] T012 [US1] Start-up: construct the reconciler, `reconcileAll` + start timer after rehydration; in `enforce` mode enqueue one restart per active deployment with a container on `hola` (reason in job log); Docker unavailable → warn, enqueue nothing (packages/server/src/services/core/deployment.ts)
- [ ] T013 [US1] Deployment-service tests with Mock Docker: materialized compose has no `hola` in enforce mode and does in legacy; restart job calls connect for Traefik; stop/delete detach first; start-up migration enqueues restarts only for containers on `hola` (packages/server/src/__tests__/deployments/network-isolation-lifecycle.test.ts)
- [ ] T014 [US1] Production compose: `hola-identity` (`internal: true`) network; `authentik-postgres` only on it; `authentik-server`/`authentik-worker` on default + identity; comment the topology (packages/compose/docker-compose.yml)
- [ ] T015 [P] [US1] Docker-gated negative/positive test: ordinary app cannot reach other app ingress, hola-server, hola-web, authentik-server, authentik-postgres; reaches peer via Traefik; provider reaches hola-server; reconciler re-attaches a recreated Traefik (packages/server/src/__tests__/integration/app-network-isolation.it.ts)
- [ ] T016 [US1] Surface isolation mode: `SystemStatus.networkIsolation`, detail `networkIsolation`, start-up warning in legacy mode (packages/server/src/services/core/system-monitoring.ts, deployment.ts)

## Phase 4: User Story 2 — privileged grants (P1)

Goal: `privileged` declared per service, consented, enforced at deploy; legacy stamped.
Independent test: T017–T019 green.

- [ ] T017 [P] [US2] Tests: `coerceManifestSecurity` accepts privileged+services, drops privileged without services; escalation defaults (packages/server/src/__tests__/provisioner/manifest-security.test.ts — add cases, do not weaken existing)
- [ ] T018 [P] [US2] Tests: validator `PRIVILEGED_UNDECLARED` error vs declared pass; existing `PRIVILEGED_SERVICE` expectations updated only where the warning became an error (packages/server/src/__tests__/validation/compose-policy-f02.test.ts)
- [ ] T019 [P] [US2] Tests for `elevated-grants.ts`: missing consents, held set (consented ∪ legacy-for-current-release), `assertElevatedGranted` refuses undeclared privileged / unheld escalation, legacy decays on release change; deployment tests: create refuses without consent (`ELEVATED_CONSENT_REQUIRED`), records `grantedElevated` + history; materialize fails before pull when grant missing; legacy migration fenced and stamps once (packages/server/src/__tests__/deployments/elevated-grants.test.ts)
- [ ] T020 [US2] `manifest-security.ts`: coerce `privileged` (services required) and escalation services (packages/server/src/services/core/manifest-security.ts)
- [ ] T021 [US2] Validator: `declaredPrivilegedServices` option, `PRIVILEGED_UNDECLARED` error; thread the manifest declaration from every bundle-validating caller (packages/shared/src/compose-validate.ts, packages/server/src/services/core/validation.ts / draft.ts)
- [ ] T022 [US2] Implement `elevated-grants.ts` (packages/server/src/services/core/elevated-grants.ts)
- [ ] T023 [US2] Wire: create-from-draft consent check + record; materialize uses held escalation services and `assertElevatedGranted`; `migrateLegacyElevatedGrants` (fence first) at rehydration; draft response adds `impact` (packages/server/src/services/core/deployment.ts, draft.ts)
- [ ] T024 [P] [US2] CLI `install --accept-elevated <type:service>` (repeatable/comma), prints impact on `ELEVATED_CONSENT_REQUIRED` (packages/cli/src/index.ts, packages/cli/src/commands/install/install.ts)
- [ ] T025 [P] [US2] Web wizard: render `privileged` rows with service + impact; send `elevatedConsents` for acknowledged rows (packages/web/src/pages/InstallWizard.tsx)
- [ ] T026 [P] [US2] try-hola/apps: schema accepts `privileged` + `services`; gitea and running-man declare their privileged services with reasons; patch version bumps per apps conventions; validate (apps-wt: schemas/manifest.schema.json, src/gitea, src/running-man)

## Phase 5: User Story 3 — grant lifecycle (P1)

Goal: upgrade delta review, revoke, re-grant, history; legacy Backrest never silent.
Independent test: T027–T028 green.

- [ ] T027 [P] [US3] Tests for `computeGrantDelta` (carried/added/removed; legacy apps-data → backup@1 is added; elevated ids) (packages/server/src/__tests__/deployments/grant-lifecycle.test.ts)
- [ ] T028 [P] [US3] Deployment tests: promote refuses unanswered added grant (nothing staged), accepts consent/decline, drops removed, records history; legacy Backrest upgrade refused then consent converts; revoke/grant mutate record, append history, enqueue restart; non-declared grant refused; `manage:grants` capability on routes (packages/server/src/__tests__/deployments/grant-lifecycle-service.test.ts)
- [ ] T029 [US3] Implement `grant-lifecycle.ts` (packages/server/src/services/core/grant-lifecycle.ts)
- [ ] T030 [US3] Promote: delta check before `buildReleaseFromDraft`, apply on success before `promoteRelease`; `PromoteRequest` fields; server route passes body fields (packages/server/src/services/core/deployment.ts, server.ts)
- [ ] T031 [US3] `revokeGrant` / `addGrants` service methods + routes `POST/DELETE /api/deployments/:id/grants[/:grantId]`; `manage:grants` capability rule; detail `contracts.elevated/history/declaredNotGranted` (deployment.ts, server.ts, middleware/auth.ts)
- [ ] T032 [P] [US3] SDK: `deployments.grants.add/revoke`, promote fields (packages/sdk/src/index.ts)
- [ ] T033 [P] [US3] CLI: `upgrade --grant/--decline-grant/--accept-elevated/--decline-elevated` rendering the delta on refusal; `hola grants <id> [grant|revoke] [ids…]` listing current/legacy/history (packages/cli/src/index.ts, packages/cli/src/commands/deployments/grants.ts, actions.ts)
- [ ] T034 [P] [US3] Web: detail page grants panel shows elevated + history, Revoke per held grant, Grant for declared-not-granted; upgrade dialog renders delta consent rows from `GRANT_CONSENT_REQUIRED` and resubmits (packages/web/src/pages/DeploymentDetail.tsx and the upgrade dialog component)

## Phase 6: User Story 4 — credential boundaries (P1)

Goal: opaque revocable sessions, redacted logs, read sweep.
Independent test: T035–T037 green.

- [ ] T035 [P] [US4] Session tests: opaque id ≠ key, digest at rest, idle/absolute expiry, key rotation invalidates, logout deletes, revoke-all, corrupt store fails closed, raw-key cookie rejected, login refuses non-admin-key credentials, rate limit 429, origin guard still applies (packages/server/src/__tests__/auth/sessions.test.ts)
- [ ] T036 [P] [US4] Redaction tests: `redactKnownSecrets` (min length, overlapping values); deployment + job logs (fetch and stream) redacted for read-only principal, raw for admin (packages/server/src/__tests__/auth/log-redaction.test.ts)
- [ ] T037 [P] [US4] Read sweep over every GET in `API_ENDPOINTS` as a read-only principal with marker secrets; public endpoints carry no marker (packages/server/src/__tests__/auth/secret-read-sweep.test.ts)
- [ ] T038 [US4] `session-store.ts`: `SessionService` interface, `RealSessionService` (0600 atomic JSON, fail-closed), `MockSessionService`, `LoginRateLimiter`; register in `simple-factory.ts` (packages/server/src/services/auth/session-store.ts, services/simple-factory.ts)
- [ ] T039 [US4] Auth middleware: cookie credential resolved through `SessionService` (never `authenticate`); login/logout/sessions routes; `sessionCookieHeader(opaque)` (packages/server/src/middleware/auth.ts, server.ts)
- [ ] T040 [US4] `secret-redaction.ts` + `knownSecretValues(deploymentId)` + apply in the four log routes (packages/server/src/lib/secret-redaction.ts, deployment.ts, server.ts)
- [ ] T041 [P] [US4] env.json containment regression across install/upgrade/rollback paths + `envRecordPathFor` accessor (packages/server/src/__tests__/deployments/install-markers.test.ts — add cases; deployment.ts)

## Phase 7: Polish, docs, governance

- [ ] T042 [P] ADR 0008 "App network isolation" (Status: Proposed — awaiting owner ratification); ADR 0004 §5 dated note + container-logs discovery note (#438) (docs/adr/)
- [ ] T043 [P] Residual trust model + isolation topology + rollback setting + collector discovery (docs/ARCHITECTURE.md, docs/OPERATIONS.md); correct isolation claims (docs/HOLA_PRD.md); `.env.example`/compose env passthrough for `HOLA_APP_NETWORK_ISOLATION`
- [ ] T044 [P] Correct the #622 baseline label (packages/release/src/baseline/features.ts) and its test if any
- [ ] T045 CLAUDE.md: one architecture bullet each for isolation/grants/sessions (localized)
- [ ] T046 Ledger: tasks 01–04 evidence (test names, commit) + blockers (real-Docker it test NOT RUN, real-host migration NOT RUN, catalog publish pending); `ledger render` (docs/release/ledger.json, LEDGER.md)
- [ ] T047 Gate: `bun run lint && bun run typecheck && bun run test && bun run build`; `bun audit`; apps repo validation
- [ ] T048 Deferred issues (duplicate search first): D1–D6 from research.md; any review findings not fixed

## Deferred Work

- [ ] T049 [Deferral] env.json encryption at rest — research.md D1. Acceptance: record encrypted with a key whose custody spec 014's DR runbook covers; restore proven on a replacement host.
- [ ] T050 [Deferral] Safer runtimes for gitea runner / running-man — research.md D2. Acceptance: both apps run without `privileged` or document why not.
- [ ] T051 [Deferral] #478 item 3 — research.md D3. Acceptance: identity record written for the running release and names held grants.
- [ ] T052 [Deferral] Snapshot archives 0600 — research.md D4 (spec 014 owns `snapshot-fs.ts`).
- [ ] T053 [Deferral] Path-scoped contract channel — research.md D5. Acceptance: provider cannot reach non-contract API paths at the network level.
- [ ] T054 [Deferral] Spec 002 MCP network as a declared channel — research.md D6.

## Dependencies

- T002, T003 block everything in their packages. US1 (T004–T016) and US4 (T035–T041) are independent; US3 depends on US2's `elevated-grants.ts` (T022) for elevated deltas. Phase 7 last.
