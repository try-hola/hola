# Implementation Plan: First-run onboarding, CLI operational polish, diagnostics and dashboard operations

**Branch**: `016-onboarding-ops-polish` | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/016-onboarding-ops-polish/spec.md`

## Summary

Make Hola's first run and day-two operation honest and self-explanatory for an operator who has never seen it. MVP first: (1) a requirements page + golden-path guide and an install preflight that measures memory, disk, ports, Docker/Compose and DNS before touching the host; (2) the seven CLI defects hola#614–#620 (stale catalog, `hola refresh`, non-interactive destructive refusal, bounded credential fetch, logs, job errors, saved-credential fallback); (3) `hola doctor` backed by one admin-only server diagnostics endpoint, with a redacting, operator-reviewed support export. Then (4) LAN-only TLS: the server verifies tokens via the identity provider's internal address and the dashboard refuses to loop after a post-login 401 (hola#452); (5) Authentik branding at startup (hola#408) and SSO modes/recovery docs; (6) Traefik dashboard opt-in (hola#546) and a platform-managed bare-base-domain redirect (hola#603). Last: (7) accessible tabs, focus-trapped confirmations, live/stale indicator, small-screen navigation and shared page states; (8) the Dashboard page becomes the operations overview fed by the diagnostics endpoint and existing jobs/deployments/backups data, with "unknown" wherever nothing is measured.

## Technical Context

**Language/Version**: TypeScript 5 on Bun 1.3.14 (server, CLI, release), React 18 + Vite (web)

**Primary Dependencies**: existing only — `sade` + `@clack/prompts` (CLI), `jose` (OIDC verify), `oidc-client-ts` (web), React Query (web state), `yaml` (Traefik config). No new dependencies (keeps `bun audit` at 0).

**Storage**: no new persisted server state (branding status is in-memory, recomputed each boot); CLI saved credentials under `${XDG_CONFIG_HOME:-~/.config}/hola/` (0600), legacy `./hola-<host>.env` in the current directory still read

**Testing**: `bun test` (server, CLI, release), Vitest + Testing Library (web); no `*.it.ts` added (all new behavior is unit-testable with injected deps)

**Target Platform**: Linux single host (Docker + Compose v2), CLI on Linux/macOS

**Project Type**: Bun monorepo — `server`, `web`, `shared`, `sdk`, `cli`, `compose`, `release`

**Performance Goals**: doctor completes in < 30 s on a healthy host (each probe bounded: DNS 5 s, TLS 5 s, catalog refresh 15 s); the diagnostics endpoint never blocks other requests

**Constraints**: no secrets in any output; every check honest (pass only from a measuring source); shared hot files touched with the smallest localized edits; no qualification display (spec 017 owns it); no notification engine

**Scale/Scope**: 8 readiness tasks; ~30 source modules touched or added; docs: 1 new guide + OPERATIONS.md sections

## Constitution Check

| Principle | Status | Notes |
|---|---|---|
| I. Traefik default ingress | PASS | The base-domain redirect is a platform core route in `core.yml` (like the dashboard/Authentik routes); no host ports; the Traefik dashboard keeps the F07 Basic-auth precondition. |
| II. Remote catalog SSOT | PASS | Install-time refresh re-reads the same remote catalog; no bundled fallback. |
| III. Async lifecycle | PASS | No lifecycle work moves to create time; job failures are read from job records. |
| IV. Real/Mock pairs | PASS | New `DiagnosticsService` is a Real/Mock pair registered in `simple-factory.ts`; branding and probes take injected `fetch`/`connect`. |
| V. Generic primitives | PASS | Nothing per-app. |
| VI. Auth platform-agnostic, least privilege | PASS (justified) | Branding uses the admin bootstrap token **once at startup**, the established shape of `ensureLdapOutpost`; it is not ongoing provisioning and the scoped provisioning token is not widened (hola#408 rationale). It lives in its own Authentik-named module, called only when `HOLA_AUTH_MODE=authentik`. |
| VII. Quality gates | PASS | Full gate before PR; versions unchanged; web stays 0.0.0. |

Post-design re-check: PASS (no new violations).

## Project Structure

### Documentation (this feature)

```text
specs/016-onboarding-ops-polish/
├── plan.md, research.md, data-model.md, quickstart.md
├── contracts/
│   ├── api-system-diagnostics.md
│   ├── cli-commands.md
│   ├── redaction.md
│   └── web-ui-states.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
docs/
├── GETTING_STARTED.md                  # NEW: requirements + golden path + LAN-only path (FR-001/002/007)
└── OPERATIONS.md                       # sections: refresh, doctor, SSO modes/recovery, dashboard opt-in, base redirect
docs/release/ledger.json, LEDGER.md     # tasks 16,17,18,19,21,22,23,24 only

packages/shared/src/
├── diagnostics.ts                      # NEW: DiagnosticCheck/DiagnosticsReport types + thresholds
└── index.ts                            # re-export line, API path, GetLogsResponse optional fields

packages/sdk/src/index.ts               # system.diagnostics(), jobs.list()

packages/server/src/
├── services/core/diagnostics.ts        # NEW: Real/Mock DiagnosticsService
├── services/core/cert-probe.ts         # NEW: TLS peer-cert probe via Traefik (SNI)
├── services/core/draft-fresh.ts        # NEW: createDraftFresh (refresh once on VERSION_NOT_FOUND / APP_NOT_FOUND)
├── services/auth/authentik-branding.ts # NEW: ensureHolaBrand + branding status
├── services/auth/oidc-provider.ts      # internal discovery/JWKS (public issuer still enforced)
├── services/core/routing.ts            # root redirect core route + reserved host
├── services/core/docker.ts             # composeLogs: missing runtime dir → empty, no error log
├── services/core/deployment.ts         # getDeploymentLogs: containers flag + last failed job (narrow)
├── services/simple-factory.ts          # register diagnostics pair
└── server.ts                           # narrow: diagnostics route, draft-create call site, branding call

packages/cli/src/
├── index.ts                            # register refresh, doctor; flags
├── commands/refresh/refresh.ts         # NEW (#615)
├── commands/doctor/{doctor,client-checks,export}.ts  # NEW (FR-017..021)
├── lib/redact.ts                       # NEW
├── lib/confirm.ts                      # NEW requireConfirmation (FR-010)
├── lib/saved-credentials.ts            # NEW (FR-015)
├── lib/job-failure.ts                  # NEW (FR-014)
├── lib/host-preflight.ts               # NEW (FR-003/004)
├── lib/runner.ts                       # RunOptions.timeoutMs
├── lib/deploy-flow.ts                  # watchJob reports failure; hint via saved-credentials
├── commands/deployments/*.ts, commands/install/install.ts, commands/teardown/teardown.ts
├── commands/credentials/credentials.ts, commands/bootstrap/bootstrap.ts
└── install/{schema,validate,checks}.ts
packages/compose/.env.example, docker-compose.yml   # dashboard blank; HOLA_ROOT_REDIRECT

packages/web/src/
├── hooks/useAuth.tsx, pages/Login.tsx  # post-login rejection guard (#452)
├── components/ui/{Tabs,PageState}.tsx  # NEW
├── components/ui/ConfirmDialog.tsx     # focus trap, Escape, initial focus on cancel
├── components/layout/{AppShell,Sidebar,Topbar,LiveStatus}.tsx
├── state/useGlobalQueryEvents.ts       # expose connection state + last event time
├── hooks/useDiagnosticsApi.ts          # NEW
├── pages/Dashboard.tsx                 # operations overview
└── pages/DeploymentDetail.tsx          # tab bar → Tabs (narrow)
packages/web/public/branding/           # NEW hola logo + favicon for Authentik
```

**Structure Decision**: existing monorepo layout; new behavior goes in new modules with narrow call sites in shared hot files (`server.ts`, `deployment.ts`, `shared/index.ts`), per the parallel-run brief.

## Delivery order (MVP first)

1. **US1 + US2 + US3 (P1)** — shared types/SDK → CLI libs (redact, confirm, saved-credentials, job-failure, host-preflight, runner timeout) → CLI commands (#614–#620, refresh, doctor) → server (draft-fresh, logs, diagnostics) → docs → docs-command test.
2. **US4–US6 (P2)** — OIDC internal discovery, web post-login guard, branding, dashboard opt-in, root redirect.
3. **US7–US8 (P3)** — Tabs, ConfirmDialog, PageState, live status, mobile nav, Dashboard overview.
4. **Closeout** — ledger evidence + blockers, deferred issues (duplicate-searched).

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| Bootstrap (admin) token used for branding at startup (VI) | Brand config is install-scoped and needs brand permissions | Widening the scoped provisioning token would broaden the least-privilege account for no ongoing benefit (hola#408) |
