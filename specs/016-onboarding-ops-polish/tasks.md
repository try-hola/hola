---
description: "Task list for 016 onboarding, CLI operational polish, diagnostics and dashboard operations"
---

# Tasks: First-run onboarding, CLI operational polish, diagnostics and dashboard operations

**Input**: `specs/016-onboarding-ops-polish/` (plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md)

**Tests**: Requested. Each change ships with tests written alongside or before it; never weaken an existing assertion.

**Organization**: by user story, MVP first (US1–US3 = P1).

## Format: `[ID] [P?] [Story] Description`

Paths are repository-relative to `/home/user/hola-wt/016`. Run commands with Bun 1.3.14 (see quickstart.md).

---

## Phase 1: Setup

- [x] T001 Confirm branch `016-onboarding-ops-polish`, `bun install --frozen-lockfile`, and a green baseline of `bun --cwd packages/cli test` and `bun run --cwd packages/release ledger check` before any change (record counts in the final report)

## Phase 2: Foundational (blocks all stories)

- [x] T002 [P] Create `packages/shared/src/diagnostics.ts` with `DiagnosticCheck`, `DiagnosticsReport`, `DiagnosticArea`, `DiagnosticStatus`, `overallStatus()`, `CERT_WARN_DAYS`, `CERT_FAIL_DAYS`, `certificateStatus(daysLeft)` per data-model.md DiagnosticCheck.status/action, DiagnosticsReport.overall and "Certificate thresholds"; re-export from `packages/shared/src/index.ts` (one line) and add `API.system.diagnostics = '/api/system/diagnostics'`
- [x] T003 [P] Add tests `packages/server/src/__tests__/shared/diagnostics-shared.test.ts` for `overallStatus` (all-unknown → unknown, never pass) and `certificateStatus` (expired/6/7/20/21 days)
- [x] T004 Extend `GetLogsResponse` in `packages/shared/src/index.ts` with optional `containers` and `lastJobError` per data-model.md GetLogsResponse (additive only)
- [x] T005 Add `system.diagnostics()` and `jobs.list(qs)` to `packages/sdk/src/index.ts`
- [x] T006 [P] Create `packages/cli/src/lib/redact.ts` implementing contracts/redaction.md (rules, fixed order, counts, idempotent) and the fixture `packages/cli/src/__tests__/fixtures/redaction-fixture.ts` (≥ 10 planted secret forms); test `packages/cli/src/__tests__/redact.test.ts` asserts 0 survivors, preserved context, idempotence (SC-004)
- [x] T007 [P] Create `packages/cli/src/lib/confirm.ts` (`requireConfirmation`, `ConfirmationRefused`, `ConfirmationDeclined`, injectable `isTTY`) per research R4; test `packages/cli/src/__tests__/confirm.test.ts` (non-TTY refuse message, decline, `--yes`, TTY accept)
- [x] T008 [P] Create `packages/cli/src/lib/saved-credentials.ts` (`credentialsDir()`, `discoverSavedCredentials()`, `loadSavedCredentialsIntoEnv()`, `connectionHint(url)`) per research R7 and data-model.md SavedCredentialsProfile; test `packages/cli/src/__tests__/saved-credentials.test.ts` (one file → env set; env already set → untouched; zero/many → nothing; hint lists paths; token never in hint)
- [x] T009 [P] Create `packages/cli/src/lib/job-failure.ts` (`describeJobFailure`, `reportJobFailure`) per research R6 with redacted error; test `packages/cli/src/__tests__/job-failure.test.ts`
- [x] T010 Add `timeoutMs` to `RunOptions` in `packages/cli/src/lib/runner.ts` (kill child, `code: 124`, `timedOut: true`) and `BatchMode=yes` when stdin is not a TTY; test in `packages/cli/src/__tests__/runner-timeout.test.ts` using a local `sleep` command

---

## Phase 3: User Story 1 — first running app (P1) 🎯 MVP

**Goal**: documented requirements + golden path; preflight measures prerequisites and stops before changing the host.
**Independent test**: preflight fixtures for each missing prerequisite → fail/warn with action, no host change; docs commands exist.

- [x] T011 [P] [US1] Tests `packages/cli/src/__tests__/host-preflight.test.ts`: `evaluateHostPreflight` for no docker, no compose, low RAM (sso/none), low disk, busy 80/443, unknown values → `unknown`-safe warn, all-good pass (data-model.md HostProbe thresholds)
- [x] T012 [US1] Implement `packages/cli/src/lib/host-preflight.ts` (`HOST_PROBE_SCRIPT` extension, `parseHostProbe`, `evaluateHostPreflight`) per research R8
- [x] T013 [US1] Wire into `packages/cli/src/commands/bootstrap/bootstrap.ts`: extended probe, print every non-pass with action, abort on any `fail` before any host change (keep `assertPreflight` semantics for docker/compose/perm/curl/tar); extend `packages/cli/src/__tests__/bootstrap.test.ts` for a low-RAM abort that issues no further SSH
- [ ] T014 [P] [US1] Add `action` (data-model.md PreflightCheckResult.action) to `CheckResult` in `packages/cli/src/install/checks.ts` (DNS: action names the record to create; DNS resolving to a different address than the host warns; catalog/creds actions) and extend `packages/cli/src/__tests__/checks.test.ts`
- [x] T015 [US1] Write `docs/GETTING_STARTED.md`: requirements table (OS/arch/Docker/Compose/RAM/disk/ports/DNS-TLS options, tested vs untested), golden path (bootstrap → credentials → sign in → catalog → install → open → persistence check), LAN-only path (US4) and "when something fails: `hola doctor`"; link from `README.md` and `docs/OPERATIONS.md`
- [x] T016 [US1] Docs-command test `packages/cli/src/__tests__/docs-commands.test.ts` (research R15, SC-001) over `docs/GETTING_STARTED.md` and `docs/OPERATIONS.md`

## Phase 4: User Story 2 — CLI failures end with an action (P1)

**Goal**: hola#614–#620 fixed. **Independent test**: stubbed SDK/runner per command (SC-003).

- [x] T017 [P] [US2] Server test `packages/server/src/__tests__/drafts/draft-fresh.test.ts`: VERSION_NOT_FOUND then refresh then success; still missing → error with `details.catalogRefreshed: true`; refresh throws → original error with `catalogRefreshed: false, refreshError`; APP_NOT_FOUND same; at most one refresh (data-model.md CreateDraft error details)
- [x] T018 [US2] Implement `packages/server/src/services/core/draft-fresh.ts` and switch the POST `/api/drafts` call site in `packages/server/src/server.ts` to `createDraftFresh` (one-line change)
- [x] T019 [US2] `hola install --refresh` and refresh-note printing in `packages/cli/src/commands/install/install.ts` + `packages/cli/src/index.ts`; extend `packages/cli/src/__tests__/install.test.ts`
- [x] T020 [P] [US2] New `packages/cli/src/commands/refresh/refresh.ts` + registration in `packages/cli/src/index.ts` per contracts/cli-commands.md; test `packages/cli/src/__tests__/refresh.test.ts` (all ok, one failed → exit 1, `--source` unknown, `--json`)
- [x] T021 [US2] Fix `docs/OPERATIONS.md` refresh references to match `hola refresh` / `hola catalog --refresh`
- [x] T022 [US2] Apply `requireConfirmation` to uninstall (`packages/cli/src/commands/deployments/actions.ts`), teardown (`packages/cli/src/commands/teardown/teardown.ts`), rollback `--restore-data` (actions.ts, add `--yes` in index.ts), grants revoke (`packages/cli/src/commands/deployments/grants.ts`, add `--yes`); tests in `deployment-actions.test.ts`, `teardown.test.ts`, `grants.test.ts` assert no SDK/SSH mutation and exit 1 on non-TTY without `--yes` and on decline (SC-007)
- [x] T023 [US2] Credentials (#617) in `packages/cli/src/commands/credentials/credentials.ts`: `==> Read install config` before first SSH; 60 s `timeoutMs` per SSH step with resume hint; bounded link wait (`--wait`, default 10 min, 0 = skip) and timeout exit 1; write to `credentialsDir()`; register `--wait` in index.ts; bootstrap passes `credsDir` default too; extend `packages/cli/src/__tests__/credentials.test.ts` (step printed before SSH, timeout path, wait bound, no key in output)
- [x] T024 [P] [US2] Server: `composeLogs` in `packages/server/src/services/core/docker.ts` returns empty without error log when `projectPath` does not exist; test `packages/server/src/__tests__/docker/compose-logs-missing-dir.test.ts`
- [x] T025 [US2] Server: `RealDeploymentService.getDeploymentLogs` in `packages/server/src/services/core/deployment.ts` sets `containers` and `lastJobError` (newest failed job for the deployment) per data-model.md GetLogsResponse.containers/lastJobError; log the targetRelease refusal (thrown before the try) via `logBoth` too; test `packages/server/src/__tests__/deployments/deployment-logs-fallback.test.ts`
- [x] T026 [US2] CLI logs in `packages/cli/src/commands/deployments/deployments.ts`: read `items` (accept legacy `entries`), "no containers yet" + last job error per contracts/cli-commands.md; extend `packages/cli/src/__tests__/deployment-logs.test.ts` with the `items` regression (fails before the fix)
- [x] T027 [US2] Job errors (#619): call `reportJobFailure` on every non-completed terminal status in `install.ts`, `actions.ts` (stop/restart/rollback/upgrade), `grants.ts`, `config.ts`, `channel.ts`, `tailscale.ts`, `data-push.ts`; JSON output gains `jobId`/`error`; tests in `install.test.ts` and `deployment-actions.test.ts`
- [x] T028 [US2] Saved credentials (#620): call `loadSavedCredentialsIntoEnv()` at the top of `packages/cli/src/index.ts` (skip for init/bootstrap/update/teardown/credentials) and replace the four "set HOLA_API_URL" hints (`deploy-flow.ts`, `catalog.ts`, `show.ts`, `deployments.ts`) with `connectionHint()`; test hint output in `saved-credentials.test.ts`

## Phase 5: User Story 3 — doctor and support export (P1)

**Goal**: `hola doctor` + server diagnostics + redacted export. **Independent test**: broken-area fixtures + redaction fixture (SC-004, SC-005).

- [x] T029 [P] [US3] `packages/server/src/services/core/cert-probe.ts` (`probeCertificate({ host, connectHost, port, timeoutMs, connect })` → `{ ok, validTo, daysLeft, issuer, subjectCN, isTraefikDefault, error }`) with injected `tls.connect`; test `packages/server/src/__tests__/system/cert-probe.test.ts`
- [x] T030 [US3] Tests `packages/server/src/__tests__/system/diagnostics.test.ts` per contracts/api-system-diagnostics.md: docker down → fail; disk thresholds; authentik unreachable → fail; discovery failure → fail with LAN action; cert expired/18 d/unreadable; catalog source error; failed jobs; unhealthy deployments; bare-base route held by a deployment → `root-redirect-conflict` warn; mock → all unknown; never reads `/api/system/health`
- [x] T031 [US3] Implement `RealDiagnosticsService`/`MockDiagnosticsService` in `packages/server/src/services/core/diagnostics.ts`; register in `packages/server/src/services/simple-factory.ts`
- [x] T032 [US3] Route `GET /api/system/diagnostics` in `packages/server/src/server.ts` requiring `manage:system`; test `packages/server/src/__tests__/system/diagnostics-route.test.ts` (401/403/200, no secret values in body)
- [x] T033 [P] [US3] `packages/cli/src/commands/doctor/client-checks.ts` (credential source, API reachability, DNS for dashboard/auth/base, client TLS trust/hostname/expiry) with injected deps; test `packages/cli/src/__tests__/doctor-client-checks.test.ts` (broken DNS, untrusted/expired cert, unreachable server)
- [x] T034 [US3] `packages/cli/src/commands/doctor/doctor.ts` (merge client + server + `--host` checks via host-preflight, text/JSON rendering, exit status) and register `doctor` in `packages/cli/src/index.ts`; test `packages/cli/src/__tests__/doctor.test.ts` (server unreachable → server checks unknown, any fail → exit 1, output contains no planted secret)
- [x] T035 [US3] `packages/cli/src/commands/doctor/export.ts` (bundle per data-model.md SupportBundle, preview, `requireConfirmation`, `--force`, 0600, no network beyond the API reads) ; test `packages/cli/src/__tests__/doctor-export.test.ts` with the redaction fixture as config (0 survivors, refuse overwrite, refuse non-TTY)
- [x] T036 [US3] Document `hola doctor` and the export in `docs/OPERATIONS.md` (what it checks, what the bundle contains, how to add `docker logs` after reviewing)

---

## Phase 6: User Story 4 — LAN-only TLS, no authorization storm (P2)

- [x] T037 [P] [US4] Test `packages/server/src/__tests__/auth/oidc-internal-discovery.test.ts`: self-provisioned issuer + internal URL → discovery fetched from internal origin, jwks_uri origin rewritten, wrong-issuer token rejected; explicit `HOLA_OIDC_ISSUER` → public fetch unchanged
- [x] T038 [US4] Implement internal discovery in `packages/server/src/services/auth/oidc-provider.ts` per research R11
- [x] T039 [P] [US4] Web tests `packages/web/src/__tests__/pages/Login.rejected.test.tsx` and `packages/web/src/__tests__/hooks/useAuth.rejection.test.tsx`: 401 within 30 s of login → no auto-redirect, message + manual retry; older → existing behavior; AppShell unmounted while unauthenticated (SC-006)
- [x] T040 [US4] Implement the guard in `packages/web/src/hooks/useAuth.tsx` and `packages/web/src/pages/Login.tsx` per contracts/web-ui-states.md
- [x] T041 [US4] LAN-only section in `docs/GETTING_STARTED.md` + OIDC/CA note in `docs/OPERATIONS.md`; preflight accepts private DNS answers when `ACME_DNS_PROVIDER` is set (checks.ts, test)

## Phase 7: User Story 5 — branded sign-in, SSO modes (P2)

- [ ] T042 [P] [US5] Test `packages/server/src/__tests__/auth/authentik-branding.test.ts`: applies differing fields only, idempotent (no PATCH when equal), failure → `failed` status not thrown, no bootstrap token → `skipped`, never uses the scoped token
- [ ] T043 [US5] Implement `packages/server/src/services/auth/authentik-branding.ts` per research R12 and data-model.md BrandingStatus; call it in `packages/server/src/server.ts` after the LDAP block (separately guarded)
- [ ] T044 [P] [US5] Add `packages/web/public/branding/hola-logo.svg` and `packages/web/public/branding/favicon.svg`
- [x] T045 [US5] SSO section in `docs/OPERATIONS.md`: native-oidc / forward-auth / native-ldap coverage, where the deployment detail shows the mode, admin recovery (named admin link via `hola credentials`, akadmin fallback, `ak create_recovery_key` path)

## Phase 8: User Story 6 — safe front door (P2)

- [x] T046 [P] [US6] Tests: `packages/cli/src/__tests__/install-schema.test.ts` (blank dashboard domain accepted, malformed rejected, default blank) and `isDomainOrEmpty` in validate tests
- [x] T047 [US6] `isDomainOrEmpty` in `packages/cli/src/install/validate.ts`; schema entry in `packages/cli/src/install/schema.ts` (default '', help says blank = not published); `TRAEFIK_DASHBOARD_DOMAIN=` blank in `packages/compose/.env.example`; skip blank in checks.ts DNS list
- [x] T048 [P] [US6] Tests `packages/server/src/__tests__/routing/root-redirect.test.ts`: redirect router + middleware rendered (path/query preserved, temporary), none when equal or `off`, base in `reservedCoreHosts`, dashboard never rendered without basicAuth (existing F07 tests untouched)
- [x] T049 [US6] Implement the `redirectTo` core route (data-model.md "Root redirect": CoreRoute.redirectTo, HOLA_ROOT_REDIRECT) in `packages/server/src/services/core/routing.ts` (`coreRoutesFromEnv`, `renderCoreConfig`, `reservedCoreHosts`); pass `HOLA_ROOT_REDIRECT` in `packages/compose/docker-compose.yml`; document in `.env.example` and `docs/OPERATIONS.md`

---

## Phase 9: User Story 7 — dashboard navigable and accessible (P3)

- [ ] T050 [P] [US7] `packages/web/src/components/ui/Tabs.tsx` + test `packages/web/src/__tests__/components/Tabs.test.tsx` (roles, arrows, Home/End, roving tabindex)
- [ ] T051 [US7] Use `Tabs` in `packages/web/src/pages/DeploymentDetail.tsx` (tab bar only; panel gets `role="tabpanel"`); keep existing DeploymentDetail tests green
- [ ] T052 [P] [US7] ConfirmDialog focus trap/Escape/initial focus/restore in `packages/web/src/components/ui/ConfirmDialog.tsx`; test `packages/web/src/__tests__/components/ConfirmDialog.a11y.test.tsx`
- [ ] T053 [P] [US7] `packages/web/src/components/ui/PageState.tsx` + test `packages/web/src/__tests__/components/PageState.test.tsx`; then audit `packages/web/src/pages/*.tsx` for missing loading/empty/error states (FR-022), apply `PageState` where a page has none, and list any page left for follow-up in T060
- [ ] T054 [US7] Live status: `useGlobalQueryEvents` returns connection info (`packages/web/src/state/useGlobalQueryEvents.ts`, `packages/web/src/hooks/useGlobalEvents.ts`), `packages/web/src/components/layout/LiveStatus.tsx` (data-model.md LiveStatus) rendered in Topbar via AppShell; test `packages/web/src/__tests__/components/LiveStatus.test.tsx`
- [ ] T055 [US7] Small screens: off-canvas sidebar drawer + Topbar menu button in `AppShell.tsx`/`Sidebar.tsx`/`Topbar.tsx`, `px-4` main padding below md; test `packages/web/src/__tests__/components/AppShell.mobile.test.tsx` (menu toggles drawer, Escape closes, aria-expanded)
- [ ] T056 [US7] Destructive-action audit: every destructive web action (Deployments remove, DeploymentDetail remove/rollback-with-data, catalog source remove in Settings, session revoke) goes through `ConfirmDialog`; add tests for any found unconfirmed (SC-007)

## Phase 10: User Story 8 — operations overview (P3)

- [x] T057 [P] [US8] `packages/web/src/hooks/useDiagnosticsApi.ts` (React Query, admin-only; 403 → unknown) and the SDK adapter call if needed in `packages/web/src/utils/sdk-adapter.ts` (narrow)
- [x] T058 [US8] `packages/web/src/components/OperationsOverview.tsx` per contracts/web-ui-states.md (sections; missing/failed source → unknown) + test `packages/web/src/__tests__/components/OperationsOverview.test.tsx` (SC-009)
- [ ] T059 [US8] Render it on `packages/web/src/pages/Dashboard.tsx` (replace the "add system status back" gap) using `PageState` for loading/error; keep existing Dashboard tests green
  - Partial (review, 2026-12-15): the Operations section is rendered on the Dashboard and its tests pass, but `PageState` does not exist yet, so loading/error use ad-hoc markup. The `PageState` part is tracked in hola#682.

---

## Phase 11: Polish, evidence, deferrals

- [x] T060 Duplicate-search then file deferred issues (body ends with the Claude Code footer): real-host clean install + LAN-only SSO browser validation; real-browser keyboard/375 px smoke; doctor on a deliberately broken real host; support-export host/container logs; branded emails/flow layout (#408 options 3–4); wiring shared Tabs/ConfirmDialog into #677's GrantsPanel/Sessions if #677 is unmerged; any task above not completed. Use `gh api -X GET search/issues -f q='repo:try-hola/hola <terms>'` first; reuse an existing issue when found
- [x] T061 Update `docs/release/ledger.json` tasks 16, 17, 18, 19, 21, 22, 23, 24 only: status `In review` where implemented, evidence items (sha, command, environment, date, result `pass` for hermetic suites only), blockers naming the NOT RUN real-host/browser/LAN/VM acceptance and the issue numbers from T060; never `Verified`; run `bun run --cwd packages/release ledger render` and `ledger check`
- [x] T062 Full gate: `bun run lint && bun run typecheck && bun run test && bun run build`, re-run typecheck after any lint fix; `bun audit` = 0; selftests only if `bin/` changed

## Dependencies

- Phase 2 blocks all stories. US1 → (none). US2 → T005–T010. US3 → T002, T005, T006, T012 (host checks), T029. US4/US5/US6 independent of each other. US7 independent; US8 → T002, T005, T053.
- Shared hot files (`server.ts`, `deployment.ts`, `shared/index.ts`, `sdk-adapter.ts`, `CLAUDE.md`, `ledger.json`): edits are narrow and sequential (T002, T004, T018, T025, T032, T043, T057, T061).

## Parallel examples

- Phase 2: T002, T006, T007, T008, T009 together.
- US2: T017, T020, T024 together; then T022/T023/T026/T027 sequentially (shared CLI files).
- US3: T029 and T033 together.
- US7: T050, T052, T053 together.

## Implementation strategy

MVP = Phases 1–5 (US1–US3), each verified by its own tests before moving on; then P2 stories; then P3. Anything not finished is filed (T060) and recorded as a ledger blocker (T061) — never silently dropped, never Verified.

## Implementation status (2026-12-15)

Not implemented in this run; each is tracked and is a ledger blocker, never Verified:

- T014 (warn when DNS resolves to an address other than the host's): hola#684. Partial: the `action` fields exist on `CheckResult` and are tested; only the different-address warning is missing.
- T042–T044 (Authentik login branding, `ensureBrand`): hola#408. The SSO coverage and recovery docs (T045) were written.
- T050–T056 (accessible tabs, ConfirmDialog focus management, shared page states, live-status freshness, small screens, web destructive-action audit): hola#682 (the tabs part overlaps hola#673).
- Operations overview without backup coverage and updates (part of T057–T059): hola#683.
- Real-host, browser and LAN-only acceptance: hola#681.

Deviations: T057–T059 run the server diagnostics on demand ("Run checks") instead of on page load, because a run force-refreshes the catalog and reads every certificate. The redaction module moved from `packages/cli/src/lib/redact.ts` to `packages/shared/src/redact.ts` (the CLI re-exports it) so the server's diagnostics apply the same rules.

