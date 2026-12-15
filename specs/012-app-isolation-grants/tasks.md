# Tasks: Application Isolation, Privilege Grants and Credential Boundaries

**Input**: `specs/012-app-isolation-grants/` (plan.md, spec.md, research.md, data-model.md, contracts/)
**Tests**: included (spec requires negative tests; Docker-gated `*.it.ts` are written but cannot run here).

Format: `- [ ] T### [P?] [US?] description (file)`. `[P]` = parallelizable (different files, no dependency).

## Phase 1: Setup

- [ ] T001 Confirm baseline: `bun install --frozen-lockfile`, then `bun --cwd packages/server test` and record the pre-change pass/fail counts in the PR (packages/server) — **Not done as written**: pre-change counts were not captured before work began; the PR reports post-change counts only.

## Phase 2: Foundational (blocking)

- [x] T002 [P] Shared types: `ElevatedPermissionType` += `'privileged'`; `ElevatedPermission.services?`; `ElevatedGrantRecord`, `GrantHistoryEntry`, `GrantDelta`, `GrantRef`; `ELEVATED_IMPACT`; `elevatedGrantId()`; `CAPABILITIES.MANAGE_GRANTS = 'manage:grants'`; request fields (`elevatedConsents`, `grants`, `declinedGrants`, `declinedElevated`) on create/promote request types; deployment detail fields (`grantedElevated`, `legacyElevated`, `grantHistory`, `contracts.elevated/history/declaredNotGranted`, `networkIsolation`); `SystemStatus.networkIsolation`; session list types (packages/shared/src/index.ts)
- [x] T003 [P] DockerService: `connectNetwork(network, container)`, `disconnectNetwork(network, container)`, `containerNetworks(container)` on the interface, `RealDockerService` (argv `execFile`, "already exists"/"is not connected" idempotent) and `MockDockerService` (recorded calls + attachment map + failure switch) (packages/server/src/services/core/docker.ts)

## Phase 3: User Story 1 — network isolation (P1) 🎯

Goal: app containers never on `hola`; Traefik + declared channels attached per app; identity DB internal; migration + rollback.
Independent test: T004–T008 unit tests green; T015 gated it test written.

- [x] T004 [P] [US1] Tests for compose rewrites: `attachRoutingAlias` puts the alias on the ingress service's `default` network and never declares `hola`; `ensureServicesOnDefault` skips `hola-docker-proxy`; `defaultNetworkName` returns `app-<id>` or the unrenamed name (packages/server/src/__tests__/routing/compose-network-isolation.test.ts)
- [x] T005 [P] [US1] Tests for `resolveIsolationMode` (enforce default, legacy, unknown→enforce) and `desiredAttachments` (routing, contract, ldap, oidc-internal-only, tailscale-only has no Traefik) and the reconciler (connect missing, disconnect stale, detachAll, refuse foreign container on app network, Docker failure reported not thrown) (packages/server/src/__tests__/deployments/platform-attachments.test.ts)
- [x] T006 [P] [US1] Validator tests: external network, network `name:`, `network_mode: bridge` refused; existing tests unchanged (packages/server/src/__tests__/validation/compose-network-policy.test.ts)
- [x] T007 [US1] Implement `attachRoutingAlias`, `ensureServicesOnDefault`, `defaultNetworkName` (packages/server/src/services/core/compose-network.ts)
- [x] T008 [US1] Implement `platform-attachments.ts`: `resolveIsolationMode`, platform container names from env, `desiredAttachments`, `PlatformAttachmentReconciler` (`reconcileDeployment`, `detachAll`, `reconcileAll`, `start/stop` periodic timer, `HOLA_PLATFORM_ATTACH_INTERVAL_MS`) (packages/server/src/services/core/platform-attachments.ts)
- [x] T009 [US1] Validator refusals `NETWORK_EXTERNAL_NOT_ALLOWED`, `NETWORK_NAME_NOT_ALLOWED`, `NETWORK_MODE_NOT_ALLOWED` (bridge) (packages/shared/src/compose-validate.ts)
- [x] T010 [US1] `materializeCompose` call sites: in `enforce` mode use `attachRoutingAlias` (Traefik-routed only) and `ensureServicesOnDefault` for contract providers; `legacy` keeps the pre-feature calls (packages/server/src/services/core/deployment.ts)
- [x] T011 [US1] `runLifecycleJob`/teardown call sites: reconcile after each successful `composeUp`; `detachAll` before every `composeDown` (stop/delete/data-aware rollback/teardown); attach failure logged to the job and deployment (packages/server/src/services/core/deployment.ts)
- [x] T012 [US1] Start-up: construct the reconciler, `reconcileAll` + start timer after rehydration; in `enforce` mode enqueue one restart per active deployment with a container on `hola` (reason in job log); Docker unavailable → warn, enqueue nothing (packages/server/src/services/core/deployment.ts)
- [x] T013 [US1] Deployment-service tests with Mock Docker: materialized compose has no `hola` in enforce mode and does in legacy; restart job calls connect for Traefik; stop/delete detach first; start-up migration enqueues restarts only for containers on `hola` (packages/server/src/__tests__/deployments/network-isolation-lifecycle.test.ts)
- [x] T014 [US1] Production compose: `hola-identity` (`internal: true`) network; `authentik-postgres` only on it; `authentik-server`/`authentik-worker` on default + identity; comment the topology (packages/compose/docker-compose.yml)
- [x] T015 [P] [US1] Docker-gated negative/positive test: ordinary app cannot reach other app ingress, hola-server, hola-web, authentik-server, authentik-postgres; reaches peer via Traefik; provider reaches hola-server; reconciler re-attaches a recreated Traefik (packages/server/src/__tests__/integration/app-network-isolation.it.ts)
- [x] T016 [US1] Surface isolation mode: `SystemStatus.networkIsolation`, detail `networkIsolation`, start-up warning in legacy mode (packages/server/src/services/core/system-monitoring.ts, deployment.ts) — Done for `GET /api/system/status` and the start-up warning; not added to the deployment detail (the mode is host-wide).

## Phase 4: User Story 2 — privileged grants (P1)

Goal: `privileged` declared per service, consented, enforced at deploy; legacy stamped.
Independent test: T017–T019 green.

- [x] T017 [P] [US2] Tests: `coerceManifestSecurity` accepts privileged+services, drops privileged without services; escalation defaults (packages/server/src/__tests__/provisioner/manifest-security.test.ts — add cases, do not weaken existing)
- [x] T018 [P] [US2] Tests: validator `PRIVILEGED_UNDECLARED` error vs declared pass; existing `PRIVILEGED_SERVICE` expectations updated only where the warning became an error (packages/server/src/__tests__/validation/compose-policy-f02.test.ts) — Implemented in `__tests__/deployments/grant-model.test.ts`; the existing F02 assertions are unchanged (the warning stays when no declaration is passed).
- [x] T019 [P] [US2] Tests for `elevated-grants.ts`: missing consents, held set (consented ∪ legacy-for-current-release), `assertElevatedGranted` refuses undeclared privileged / unheld escalation, legacy decays on release change; deployment tests: create refuses without consent (`ELEVATED_CONSENT_REQUIRED`), records `grantedElevated` + history; materialize fails before pull when grant missing; legacy migration fenced and stamps once (packages/server/src/__tests__/deployments/elevated-grants.test.ts) — Implemented in `grant-model.test.ts` (pure) and `grant-lifecycle.test.ts` (service).
- [x] T020 [US2] `manifest-security.ts`: coerce `privileged` (services required) and escalation services (packages/server/src/services/core/manifest-security.ts)
- [x] T021 [US2] Validator: `declaredPrivilegedServices` option, `PRIVILEGED_UNDECLARED` error; thread the manifest declaration from every bundle-validating caller (packages/shared/src/compose-validate.ts, packages/server/src/services/core/validation.ts / draft.ts)
- [x] T022 [US2] Implement `elevated-grants.ts` (packages/server/src/services/core/elevated-grants.ts)
- [x] T023 [US2] Wire: create-from-draft consent check + record; materialize uses held escalation services and `assertElevatedGranted`; `migrateLegacyElevatedGrants` (fence first) at rehydration; draft response adds `impact` (packages/server/src/services/core/deployment.ts, draft.ts) — `impact` is not attached to the draft response: `declaredElevatedGrants` moved to `@hola/shared` and carries `ELEVATED_IMPACT`, so every client computes the same ids and text; the draft response carries `ingressService`.
- [x] T024 [P] [US2] CLI `install --accept-elevated <type:service>` (repeatable/comma), prints impact on `ELEVATED_CONSENT_REQUIRED` (packages/cli/src/index.ts, packages/cli/src/commands/install/install.ts)
- [x] T025 [P] [US2] Web wizard: render `privileged` rows with service + impact; send `elevatedConsents` for acknowledged rows (packages/web/src/pages/InstallWizard.tsx)
- [x] T026 [P] [US2] try-hola/apps: schema accepts `privileged` + `services`; gitea and running-man declare their privileged services with reasons; patch version bumps per apps conventions; validate (apps-wt: schemas/manifest.schema.json, src/gitea, src/running-man)

## Phase 5: User Story 3 — grant lifecycle (P1)

Goal: upgrade delta review, revoke, re-grant, history; legacy Backrest never silent.
Independent test: T027–T028 green.

- [x] T027 [P] [US3] Tests for `computeGrantDelta` (carried/added/removed; legacy apps-data → backup@1 is added; elevated ids) (packages/server/src/__tests__/deployments/grant-lifecycle.test.ts) — In `grant-model.test.ts`.
- [x] T028 [P] [US3] Deployment tests: promote refuses unanswered added grant (nothing staged), accepts consent/decline, drops removed, records history; legacy Backrest upgrade refused then consent converts; revoke/grant mutate record, append history, enqueue restart; non-declared grant refused; `manage:grants` capability on routes (packages/server/src/__tests__/deployments/grant-lifecycle-service.test.ts) — In `grant-lifecycle.test.ts`; route capability checks in `auth/credential-boundaries.test.ts`.
- [x] T029 [US3] Implement `grant-lifecycle.ts` (packages/server/src/services/core/grant-lifecycle.ts)
- [x] T030 [US3] Promote: delta check before `buildReleaseFromDraft`, apply on success before `promoteRelease`; `PromoteRequest` fields; server route passes body fields (packages/server/src/services/core/deployment.ts, server.ts)
- [x] T031 [US3] `revokeGrant` / `addGrants` service methods + routes `POST/DELETE /api/deployments/:id/grants[/:grantId]`; `manage:grants` capability rule; detail `contracts.elevated/history/declaredNotGranted` (deployment.ts, server.ts, middleware/auth.ts)
- [x] T032 [P] [US3] SDK: `deployments.grants.add/revoke`, promote fields (packages/sdk/src/index.ts)
- [x] T033 [P] [US3] CLI: `upgrade --grant/--decline-grant/--accept-elevated/--decline-elevated` rendering the delta on refusal; `hola grants <id> [grant|revoke] [ids…]` listing current/legacy/history (packages/cli/src/index.ts, packages/cli/src/commands/deployments/grants.ts, actions.ts)
- [ ] T034 [P] [US3] Web: detail page grants panel shows elevated + history, Revoke per held grant, Grant for declared-not-granted; upgrade dialog renders delta consent rows from `GRANT_CONSENT_REQUIRED` and resubmits (packages/web/src/pages/DeploymentDetail.tsx and the upgrade dialog component) — **Partly done**: upgrade dialog answers `GRANT_CONSENT_REQUIRED`. The grants panel (revoke/grant/history on the detail page) is deferred — T055.

## Phase 6: User Story 4 — credential boundaries (P1)

Goal: opaque revocable sessions, redacted logs, read sweep.
Independent test: T035–T037 green.

- [x] T035 [P] [US4] Session tests: opaque id ≠ key, digest at rest, idle/absolute expiry, key rotation invalidates, logout deletes, revoke-all, corrupt store fails closed, raw-key cookie rejected, login refuses non-admin-key credentials, rate limit 429, origin guard still applies (packages/server/src/__tests__/auth/sessions.test.ts) — In `auth/session-store.test.ts` and `auth/credential-boundaries.test.ts`.
- [x] T036 [P] [US4] Redaction tests: `redactKnownSecrets` (min length, overlapping values); deployment + job logs (fetch and stream) redacted for read-only principal, raw for admin (packages/server/src/__tests__/auth/log-redaction.test.ts) — In `auth/credential-boundaries.test.ts`.
- [x] T037 [P] [US4] Read sweep over every GET in `API_ENDPOINTS` as a read-only principal with marker secrets; public endpoints carry no marker (packages/server/src/__tests__/auth/secret-read-sweep.test.ts) — the authorization sweep over every documented endpoint is in `credential-boundaries.test.ts`; the response-body marker sweep landed with T056.
- [x] T038 [US4] `session-store.ts`: `SessionService` interface, `RealSessionService` (0600 atomic JSON, fail-closed), `MockSessionService`, `LoginRateLimiter`; register in `simple-factory.ts` (packages/server/src/services/auth/session-store.ts, services/simple-factory.ts)
- [x] T039 [US4] Auth middleware: cookie credential resolved through `SessionService` (never `authenticate`); login/logout/sessions routes; `sessionCookieHeader(opaque)` (packages/server/src/middleware/auth.ts, server.ts)
- [x] T040 [US4] `secret-redaction.ts` + `knownSecretValues(deploymentId)` + apply in the four log routes (packages/server/src/lib/secret-redaction.ts, deployment.ts, server.ts) — Lives in `services/core/secret-redaction.ts`.
- [ ] T041 [P] [US4] env.json containment regression across install/upgrade/rollback paths + `envRecordPathFor` accessor (packages/server/src/__tests__/deployments/install-markers.test.ts — add cases; deployment.ts) — Containment is already pinned by `deployments/install-markers.test.ts`; the path did not move, so no new accessor was added (see research.md Decision 11).

## Phase 7: Polish, docs, governance

- [x] T042 [P] ADR 0008 "App network isolation" (Status: Proposed — awaiting owner ratification); ADR 0004 §5 dated note + container-logs discovery note (#438) (docs/adr/)
- [x] T043 [P] Residual trust model + isolation topology + rollback setting + collector discovery (docs/ARCHITECTURE.md, docs/OPERATIONS.md); correct isolation claims (docs/HOLA_PRD.md); `.env.example`/compose env passthrough for `HOLA_APP_NETWORK_ISOLATION`
- [x] T044 [P] Correct the #622 baseline label (packages/release/src/baseline/features.ts) and its test if any
- [x] T045 CLAUDE.md: one architecture bullet each for isolation/grants/sessions (localized)
- [x] T046 Ledger: tasks 01–04 evidence (test names, commit) + blockers (real-Docker it test NOT RUN, real-host migration NOT RUN, catalog publish pending); `ledger render` (docs/release/ledger.json, LEDGER.md)
- [x] T047 Gate: `bun run lint && bun run typecheck && bun run test && bun run build`; `bun audit`; apps repo validation
- [x] T048 Deferred issues (duplicate search first): D1–D8 from research.md filed as hola#656–#663; the one self-review finding (malformed consent answer skipping the capability check) fixed in 04519ed

## Deferred Work

- [ ] T049 [Deferral] (hola#656) env.json encryption at rest — research.md D1. Acceptance: record encrypted with a key whose custody spec 014's DR runbook covers; restore proven on a replacement host.
- [ ] T050 [Deferral] (hola#657) Safer runtimes for gitea runner / running-man — research.md D2. Acceptance: both apps run without `privileged` or document why not.
- [ ] T051 [Deferral] (hola#658) #478 item 3 — research.md D3. Acceptance: identity record written for the running release and names held grants.
- [ ] T052 [Deferral] (hola#659) Snapshot archives 0600 — research.md D4 (spec 014 owns `snapshot-fs.ts`).
- [ ] T053 [Deferral] (hola#660) Path-scoped contract channel — research.md D5. Acceptance: provider cannot reach non-contract API paths at the network level.
- [ ] T054 [Deferral] (hola#661) Spec 002 MCP network as a declared channel — research.md D6.

- [ ] T055 [Deferral] (hola#662) Dashboard grants panel and sessions page — research.md D7. Acceptance: deployment detail lists held / legacy / declared-not-granted grants with Revoke and Grant actions and the consent history; an administrator can list and revoke browser sessions from the dashboard.
- [x] T056 [Deferral] (hola#663) Response-body secret sweep over every GET — research.md D8. Acceptance: a read-only principal calling every documented GET with marker secrets seeded receives no marker. — `auth/secret-read-sweep.test.ts`: routes derived from `route()`'s source plus `API_ENDPOINTS`, swept through the full middleware stack; the administrator sweep is the positive control. No leak found.

## Dependencies

- T002, T003 block everything in their packages. US1 (T004–T016) and US4 (T035–T041) are independent; US3 depends on US2's `elevated-grants.ts` (T022) for elevated deltas. Phase 7 last.
