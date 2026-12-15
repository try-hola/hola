# Research: 016 onboarding, CLI polish, diagnostics and dashboard operations

Each decision was made against the code on `integration/specs-012-015` (0cacbfb), read in this session.

## R1 — Why `hola logs` printed "No logs." for a running deployment (#618)

- **Finding**: the server answers `GET /api/deployments/:id/logs` with `GetLogsResponse = { items: LogEntry[] }` (`packages/shared/src/index.ts`), but `runDeploymentLogs` (`packages/cli/src/commands/deployments/deployments.ts`) reads `res.entries`, which is always undefined → "No logs." regardless of output. This is the root cause of the running-deployment half.
- **Decision**: read `items` (tolerating `entries` from older servers); add optional `containers: 'none' | 'present'` and `lastJobError: { jobId, error }` to `GetLogsResponse` so the "never started" case is explicit. The server fills `lastJobError` from the newest failed job for the deployment (job records are persisted; the lifecycle event ring buffer in `logging.ts` is in-memory and lost on restart, which is why the reporter's fallback was empty).
- **Also**: `DockerService.composeLogs` spawns with `cwd: runtimeDir`; when the directory does not exist the spawn fails with ENOENT naming `docker`. Check `existsSync(runtimeDir)` first and return the empty snapshot without logging an error.
- **Alternatives**: persisting the event ring buffer (out of scope; larger change).

## R2 — Install refresh before "version not found" (#614)

- **Finding**: draft creation (`server.ts` POST `/api/drafts` → `drafts.createDraft`) throws `BundleUnavailableError('VERSION_NOT_FOUND')` (catalog.ts) or `Error('APP_NOT_FOUND')` from the cached index. Upgrade already does refresh-once in `upgrade-target.ts::resolveUpgradeTargetFresh`.
- **Decision**: new `draft-fresh.ts::createDraftFresh(services, request)`: on `VERSION_NOT_FOUND` or `APP_NOT_FOUND`, `catalog.refresh(true)` once and retry; if still missing, rethrow with `details.catalogRefreshed: true|false` (and the refresh failure message when it failed). The route calls it instead of `createDraft` (one-line call-site change). "Latest" resolution: a plain install uses the cache; `hola install --refresh` forces a refresh first (documented), because refreshing on every install would put a network round-trip on the hot path for the common case.
- **Alternatives**: always refresh on install (rejected: latency, rate limits on the catalog host).

## R3 — `hola refresh` (#615)

- **Decision**: add the command (preferred by the issue; one SDK call `catalog.refresh(true)`). The server refreshes all sources; `--source <id>` filters the report and exit status to that source, and errors when the id is unknown. Keep `hola catalog --refresh`.

## R4 — Destructive confirmation (#616)

- **Finding**: `uninstall` and `teardown` have `--yes`; `rollback --restore-data` and `grants revoke` do not confirm at all; a declined/unanswerable prompt exits 0.
- **Decision**: `lib/confirm.ts::requireConfirmation({ yes, isTTY, action, message, prompter })` → resolves `true` to proceed; throws `ConfirmationRefused` (non-TTY without `--yes`: "refusing to <action> non-interactively; pass --yes") or `ConfirmationDeclined` ("Aborted."); both set exit code 1. Applied to uninstall, teardown, rollback with `--restore-data`, grants revoke, doctor export. `isTTY` = `process.stdin.isTTY && process.stdout.isTTY` (injectable).

## R5 — Bounded, narrated credential fetch (#617)

- **Finding**: `runCredentials` reads the host `.env` over SSH without printing a step; `runner.ssh` has `ConnectTimeout=10` but no overall timeout and no `BatchMode`, so a host-key or password prompt with piped stdin can block indefinitely; `pollRecoveryLink` defaults to `Infinity` attempts.
- **Decision**: print `==> Read install config` before the first SSH; add `RunOptions.timeoutMs` (kills the child, returns code 124 + `timedOut: true`) used for every credentials SSH step (60 s); default link wait 10 min, `--wait <minutes>` overrides (0 = don't wait); timeout exits 1 with "Timed out after Xm waiting for the SSO password-setup link. Resume with: hola credentials --host …". Add `-o BatchMode=yes` when stdin is not a TTY so SSH fails instead of prompting invisibly.

## R6 — Job failure detail (#619)

- **Decision**: `lib/job-failure.ts::describeJobFailure(sdk, jobId)` → `{ jobId, status, error }` from `GET /api/jobs/:id`; `watchJob` keeps its `Promise<string>` signature for compatibility; each job-watching command, on a non-`completed` terminal status, calls `reportJobFailure` which prints `Job <id> failed: <error>` (redacted) plus `See: hola logs <deploymentId>` and sets exit 1; JSON output adds `jobId` and `error`.

## R7 — Saved credentials (#620)

- **Finding**: credentials are written to `process.cwd()` (bootstrap and credentials), not `~/.config/hola` as the issue assumed; nothing reads them.
- **Decision**: write new files to `${XDG_CONFIG_HOME:-$HOME/.config}/hola/hola-<host>.env` (0700 dir, 0600 file) and print that path; at CLI start (before any SDK use), if neither `HOLA_API_URL` nor `HOLA_TOKEN` is set, discover `hola-*.env` in the config dir (and the cwd, legacy — auto-loaded only when owned by the user and mode 0600-like, so a planted file in a cloned directory cannot redirect the CLI; otherwise only listed in the hint). Exactly one → parse `export KEY=VALUE` lines for those two keys only and set `process.env`. Zero or several → do nothing; the connection-failure hint lists them with `source <path>` and mentions `HOLA_API_URL`/`HOLA_TOKEN`. Never echoes a token. `bootstrap`/`init` are excluded (they don't talk to the API).
- **Alternatives**: `hola use <host>` with persisted selection (rejected for now: new state; tracked as possible follow-up only if asked).

## R8 — Install preflight (#16, FR-003/004)

- **Decision**: extend bootstrap's single remote probe with `mem_kb` (`/proc/meminfo` MemTotal), `disk_kb` (`df -Pk` of the install dir's nearest existing parent), `arch` (`uname -m`), `os` (`/etc/os-release` ID+VERSION_ID), `port80`/`port443` (`ss -Hltn 'sport = :80'` → `busy`/`free`/`unknown`), `ip` (`hostname -I` first). Pure `evaluateHostPreflight(probe, config)` returns `CheckResult[]` with `action`; `fail` stops bootstrap before any change. Thresholds (documented in GETTING_STARTED): RAM fail < 2 GiB (no SSO) / < 3 GiB (SSO), warn < 4 GiB / < 6 GiB; disk fail < 10 GiB free, warn < 20 GiB; ports fail when busy on a fresh install (not checked on `update`). The wizard's `runChecks` gains an `action` field; DNS check compares the resolved address with the host IP when known and warns on mismatch (private address accepted when a DNS-01 provider is configured).
- **Tested vs theoretical**: the requirements page says which combinations were run (per baseline evidence) and labels the rest untested.

## R9 — Doctor architecture (FR-017..021)

- **Decision**: CLI `hola doctor` = client checks (config source, API reachability, DNS for HOLA_DOMAIN/auth/base, TLS of the dashboard URL as seen from the client: trust, hostname, expiry) + server checks from `GET /api/system/diagnostics` (admin-only, `manage:system`) + optional host checks over SSH (`--host`, reuses the extended bootstrap probe and evaluator). Server checks: docker reachable, disk free (from `SystemStatus`), auth (Authentik reachable, OIDC discovery via internal URL, branding status), TLS (cert probe of platform hosts via `traefik:443` with SNI), catalog (force refresh with 15 s bound; per-source ok/error), health (failed jobs in last 24 h, deployments in error/stopped-unexpectedly), version and network isolation mode. `/api/system/health` (hard-coded healthy) is never used.
- **Real/Mock**: `RealDiagnosticsService(deps)` with injected probes; `MockDiagnosticsService` returns every check `unknown` with reason "mock".

## R10 — Redaction (FR-021)

- **Decision**: `lib/redact.ts` with three rule families: (a) key-name — `/(TOKEN|SECRET|PASSWORD|PASS|KEY|CREDENTIAL|COOKIE|AUTH|PRIVATE|SESSION)/i` on config keys (values replaced with `[REDACTED:key]`); (b) known values — every value of a secret-named key in the exported config with length ≥ 8 is replaced anywhere in the bundle (`[REDACTED:value]`); (c) format — `Bearer <token>`, `-----BEGIN … PRIVATE KEY-----…END`, `scheme://user:pass@` userinfo, `Cookie:`/`Set-Cookie:` header values, JWT-shaped `xxx.yyy.zzz` base64url triples, AWS access-key ids `AKIA[0-9A-Z]{16}`, `flow_token=` query values. Each replacement counted per rule in the bundle's `redactions` summary. The fixture plants ≥ 10 forms.

## R11 — OIDC on an untrusted certificate (#452)

- **Finding**: `OidcAuthProvider.discoverJwksUri` fetches `${issuer}.well-known/openid-configuration` over the public URL; on a self-signed stack Bun rejects the certificate, every token fails. `HOLA_AUTHENTIK_URL` is the internal `http://authentik-server:9000`.
- **Decision**: when the issuer is self-provisioned (no `HOLA_OIDC_ISSUER` override) and `authentikUrl` (internal) is set and its origin differs from the issuer's origin, fetch discovery from `<internal origin><issuer path>.well-known/openid-configuration` and rewrite a `jwks_uri` whose origin is the public issuer origin to the internal origin. `jwtVerify` still requires `issuer === cfg.issuer` (public string). An explicit external `HOLA_OIDC_ISSUER` keeps today's behavior (operator may set `NODE_EXTRA_CA_CERTS`, documented).
- **Web**: `applyOidcUser` records `hola.sso.loginAt` (sessionStorage) on a fresh callback; the unauthorized handler, when a 401 arrives within 30 s of that, sets `hola.sso.rejected` (timestamp + reason). `Login` reads it: no auto-redirect while `rejected` is younger than 30 s back-off (manual "Try again" button + explanation + link to doctor/LAN guide). Polling and the event stream already stop because `RequireAuth` unmounts the shell when unauthenticated (verified in `App.tsx`); a test pins that.

## R12 — Branding (#408)

- **Decision**: `authentik-branding.ts::ensureHolaBrand({ authentikUrl, token, fetchImpl, assetBase })`: `GET /api/v3/core/brands/?default=true` → pick the default brand → compute desired `{ branding_title: 'Hola', branding_logo: '<assetBase>/branding/hola-logo.svg', branding_favicon: '<assetBase>/branding/favicon.svg', branding_custom_css: HOLA_BRAND_CSS }` (PatternFly `--pf-global--primary-color--100/200` set to Hola's primary) → `PATCH` only the differing fields; returns `{ state: 'applied' | 'unchanged' | 'failed' | 'skipped', reason? }`, stored in a module-level status read by diagnostics. `assetBase = https://${HOLA_DOMAIN}` (Option A). Called after the LDAP block in `server.ts`, separately guarded, using `authentikBootstrapToken`; `skipped` when there is no bootstrap token.

## R13 — Traefik dashboard opt-in (#546) and base-domain redirect (#603)

- **Dashboard**: `INSTALL_SCHEMA` entry gets `default: ''` and `validate: isDomainOrEmpty` (new validator); help text says blank = not published. `.env.example` value becomes blank. Server/F07 logic unchanged (`unconfigured` state).
- **Redirect**: `HOLA_ROOT_REDIRECT` (`on` default when unset/blank, `off` to opt out). `coreRoutesFromEnv` emits `{ name: 'hola-root-redirect', host: base, redirectTo: 'https://<HOLA_DOMAIN>' }` when base ≠ HOLA_DOMAIN and enabled; `renderCoreConfig` renders it with `service: noop@internal` and a `redirectRegex` middleware (`^https?://<escaped base>(.*)$` → `https://<HOLA_DOMAIN>${1}`, `permanent: false`). `reservedCoreHosts` adds the base domain. Doctor flags an existing deployment route on the bare base (legacy) as a conflict.

## R14 — Dashboard polish (Task 19) and overview (Task 23)

- **Tabs**: WAI-ARIA tabs pattern component (`role=tablist/tab/tabpanel`, `aria-selected`, roving `tabIndex`, Arrow/Home/End). DeploymentDetail switches to it (the Permissions tab from #677 follows automatically once merged since it is in the same `tabs` array).
- **ConfirmDialog**: initial focus on Cancel, Tab/Shift-Tab trapped, Escape cancels (unless busy), focus restored to the opener.
- **Live status**: `useGlobalQueryEvents` returns `{ connectionState, lastEventAt, since }`; AppShell passes it to `LiveStatus` in the Topbar: "Live" / "Reconnecting — data may be stale since HH:MM".
- **Small screens**: below `md`, the sidebar becomes an off-canvas drawer opened by a Topbar menu button (`aria-expanded`, Escape closes); main padding `px-4` on small screens.
- **PageState**: `<PageState kind="loading|empty|error" … />` with retry; used by Dashboard and pages lacking one (audit in tasks).
- **Overview**: Dashboard page renders `OperationsOverview` sections from `useDiagnosticsApi` (health/tls/auth/catalog checks), recent failed jobs (summary `recentJobs` filtered to failed), backup coverage via existing `BackupCoverage` data hook, updates from `useUpdateCheck` + deployments with `latestVersion` newer. Every section maps a missing/failed source to "unknown".

## R15 — Docs-to-CLI command test (SC-001)

- **Decision**: a CLI test extracts `hola <word>` invocations from fenced code blocks and inline code in `docs/GETTING_STARTED.md` and `docs/OPERATIONS.md`, and asserts each first word is a registered command in `packages/cli/src/index.ts` (parsed from `.command('…')`). Catches #615-class drift.

## Deferred (become issues, ledger blockers)

- Real-host clean install by an unfamiliar user, LAN-only SSO in a browser, keyboard/mobile smoke against a real host, doctor against deliberately broken real DNS/TLS/disk/auth/catalog (no VM/Docker/browser here).
- Host/container log collection in the support export.
- Branded emails and per-flow layout (#408 scope options 3–4).
- Wiring the shared confirmation/tabs into the #677 GrantsPanel and Sessions page if #677 has not merged when this lands.
