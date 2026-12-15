# Feature Specification: First-run onboarding, CLI operational polish, diagnostics and dashboard operations

**Feature Branch**: `016-onboarding-ops-polish`

**Created**: 2026-12-15

**Status**: Draft

**Input**: Notion spec prompt "Hola — Before We Announce 06 — External-user onboarding, dashboard and CLI operational polish" (readiness ledger tasks 16, 17, 18, 19, 21, 22, 23, 24; gates G01, G08; plan of record `specs/011-launch-baseline-qualification/plan-of-record.md`; anchors hola#452, hola#614, hola#615, hola#616, hola#617, hola#618, hola#619, hola#620, hola#408, hola#546, hola#603; related sweep follow-ups hola#673, hola#670, hola#674). Repository: try-hola/hola only.

## Scope statement *(read first)*

Eight readiness tasks, one spec, one repository. Single-host, single-operator public-beta scope. No unrelated features, no notification engine, no new identity provider, no multi-host.

| Task | What "done" means here | What this environment cannot prove |
|---|---|---|
| 16 | A documented requirements page (OS, CPU, RAM, disk, Docker/Compose, ports, DNS/TLS choice) and an install path whose every prerequisite failure names the fix before anything is changed on the host | A clean supported host installed by an unfamiliar person following only the docs (needs a disposable VM) |
| 17 | A documented LAN-only path with a publicly trusted certificate and SSO that needs no public IP and no port-forward; the server verifies sign-in tokens without trusting the browser-facing certificate; the dashboard cannot start an authorization storm | The LAN-only install and browser sign-in on a real host (needs a VM, a real domain and DNS-provider credentials, and a browser) |
| 18 | Every CLI defect in hola#614–#620 fixed: stale catalog refreshed once before "version not found", a `hola refresh` command, a non-interactive uninstall that refuses rather than pretends, a bounded and narrated credential fetch, real logs or an explicit "no containers yet" with the failure reason, job errors printed, and a connection hint that uses the credentials the CLI already saved | The same commands against a real host (needs Docker + a VM) |
| 19 | Dashboard navigation, loading/empty/error states, live-update freshness, keyboard operation (including accessible tabs, hola#673's tab part), small screens, and confirmations on every destructive action | Keyboard and mobile smoke on a real browser against a real host |
| 21 | The Authentik sign-in pages say "Hola" and use Hola's accent; operators can read which SSO mode each app uses and how to recover a locked-out admin | The branded page in a real browser against real Authentik |
| 22 | `hola doctor` checks host, disk, Docker, DNS/TLS, auth, catalog and health with an action per failure; a sanitized support export that the operator reviews before it is written | Doctor against a real host with deliberately broken DNS/TLS/disk/auth/catalog (needs a VM) |
| 23 | One operations view of failed jobs, app health, backup coverage, certificate expiry and available updates, each from a real capability or shown as "unknown" | Real certificates and a real backup provider |
| 24 | The Traefik dashboard is opt-in (blank by default) and only ever served with authentication; the bare base domain redirects predictably to the dashboard and cannot be claimed by an app; resource defaults documented | Real Traefik on a host (needs Docker) |

Everything in the right-hand column is recorded in the release ledger as a **blocker / NOT RUN**, never as Verified.

## Background

- **Authorization storm (hola#452).** On a self-signed or otherwise untrusted-certificate stack the server cannot fetch the identity provider's discovery document and keys over the public URL, so it rejects every browser token; the dashboard reacts to each 401 by restarting sign-in, and keeps polling update checks and the live event stream while unauthenticated. In one 15-minute window this produced thousands of rejected calls and exhausted the identity provider's database connections.
- **Stale catalog (hola#614).** Installing a version published after the server last cached the catalog fails with "version not found". Upgrades already refresh once before deciding (#464); installs do not.
- **Documented command that does not exist (hola#615).** The operations guide tells operators to run `hola refresh`; the CLI has no such command (`hola catalog --refresh` exists, and the SDK exposes the refresh call).
- **Non-interactive uninstall (hola#616).** `hola uninstall` has `--yes` today, but without it on a non-interactive input it prompts, defaults to No, prints "Aborted." and exits successfully — indistinguishable from success in a script or an agent.
- **Silent credential fetch (hola#617).** `hola credentials --host` can print nothing and wait without bound for the SSO password-setup link.
- **Logs (hola#618).** `hola logs` printed "No logs." for a running deployment with output. For a deployment whose containers never started, the server logged a misleading "no such file" (the working directory of the log command did not exist), and a provisioning failure before containers were created recorded no event, so the fallback had nothing to show.
- **Job failures without the reason (hola#619).** The job record carries the failure reason; `install` and every other job-watching command print only "job status: failed".
- **Connection hint ignores saved credentials (hola#620).** `hola bootstrap` / `hola credentials` save `~/.config/hola/hola-<host>.env`, but the CLI never reads it and its hint only says "set HOLA_API_URL".
- **Unbranded sign-in (hola#408).** Every SSO page says "authentik", with its logo and purple accent, which reads as an unrelated product or phishing on first run.
- **Traefik dashboard prompt (hola#546).** The installer requires a domain for the Traefik dashboard, publishing a name, DNS record and certificate for a diagnostic UI most operators never open. F07 already guarantees it is never published without Basic auth.
- **Bare base domain (hola#603).** Browsing to the base domain returns a 404; operators expect to land on Hola.
- **Invented health.** One existing system endpoint reports every internal service as healthy unconditionally. It is not evidence of anything and must not feed any diagnostic or overview built here.

## Clarifications

### Session 2026-12-15

_(Unattended run: each answer is the recommended option, auto-accepted.)_

- Q: Who may read the server-side diagnostics that `hola doctor` and the dashboard use? → A: Only an authenticated principal holding the system-management capability (the administrator); the endpoint is never in the public-path list, and it returns no secret values, only key names and measured facts.
- Q: Should the support export include the server's own container log lines? → A: No, not in this iteration. The export contains only what the authenticated API returns (doctor report, versions, sanitized configuration key list, recent failed-job summaries with sanitized errors). The guide tells the operator how to add `docker logs` output themselves after reviewing it; collecting host logs is a tracked follow-up.
- Q: At what remaining lifetime should a platform certificate warn or fail in doctor and the overview? → A: Warn below 21 days (automatic renewal starts at 30 days, so 21 means renewal has been failing for over a week), fail when expired or below 7 days, unknown when the certificate cannot be read.
- Q: When the CLI silently uses the single saved credentials file, should it announce that? → A: No line on success (keeps scripted output clean); `hola doctor` reports which credential source is in use (environment or the named saved file), and the unreachable-server hint names it.
- Q: Where does the consolidated operations overview live in the dashboard? → A: On the existing Dashboard page (replacing its "add system status back" gap), reachable from the existing navigation; no new navigation item and no second overview page.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - An unfamiliar operator reaches their first running app (Priority: P1)

A person who has never used Hola reads the requirements page, runs the documented install command, answers the prompts, signs in as the administrator, installs an app from the catalog and opens it in the browser. When anything required is missing (Docker, enough memory or disk, free ports 80/443, DNS for the chosen domains, a certificate challenge that can work for this host), the installer stops **before** changing the host and says exactly what is wrong and what to do.

**Why this priority**: G01 ("an unfamiliar user installs Hola from public instructions and opens their first app without help") is a release gate. Every later story assumes the operator got this far.

**Independent Test**: Run the installer's preflight against fixtures for each missing prerequisite and confirm each produces a failing check with an action, and that nothing is written to the host; read the golden-path document end to end and confirm every command and step it names exists.

**Acceptance Scenarios**:

1. **Given** a host without Docker, **When** the operator runs the documented install, **Then** it stops before any change with "Docker is not installed or not running" and the documented command or link to fix it.
2. **Given** a host with less memory or free disk than the documented minimum, **When** preflight runs, **Then** the check fails (or warns, for the recommended-but-not-required amount) and names the measured value, the required value and the consequence.
3. **Given** ports 80 or 443 are already in use, **When** preflight runs, **Then** it fails naming the port and, where it can tell, the process holding it.
4. **Given** the dashboard domain does not resolve, or resolves to an address that is not this host, **When** preflight runs, **Then** it fails (or warns for a private-address mismatch it cannot prove) naming the domain, what it resolved to and what it should resolve to.
5. **Given** a host with no public reachability on port 80 and the HTTP-01 challenge selected, **When** preflight runs, **Then** it warns that certificate issuance will fail and points to the DNS-01 / LAN-only instructions.
6. **Given** a completed install, **When** the operator follows the documented next steps, **Then** they sign in as the administrator, install an app, see the job finish, open the app at its documented address, and after a host restart the app and its data are still there.

---

### User Story 2 - CLI failures end with a specific next action, never a silent success (Priority: P1)

An operator (or an agent driving the CLI) runs everyday commands. Each command either succeeds, or ends non-zero with the reason and what to do next; credentials never appear in output; every command the documentation names exists.

**Why this priority**: hola#614–#620 are each real failures seen on release candidates, and the CLI is the only artifact released as a binary.

**Independent Test**: Exercise each command against a stubbed server/SDK and a stubbed SSH runner and assert output, exit status and absence of secrets.

**Acceptance Scenarios**:

1. **Given** the server's cached catalog does not yet list a requested app (or app version), **When** the operator installs it, **Then** the server refreshes the catalog once and retries before answering; only an app/version still missing after the refresh is reported as not found, and the message says whether the catalog was refreshed. **Given** the operator wants the newest version published after the last cache, **When** they run `hola install <app> --refresh`, **Then** the catalog is refreshed before "latest" is resolved.
2. **Given** the docs say `hola refresh`, **When** the operator runs `hola refresh` (optionally `--source <id>`), **Then** the catalog sources are force-refreshed and the command reports what was refreshed (and which sources failed, non-zero if any did).
3. **Given** input is not an interactive terminal and `--yes` was not passed, **When** the operator runs `hola uninstall <id>` (or another destructive command), **Then** it changes nothing, prints "refusing to uninstall non-interactively; pass --yes" (wording per command) and exits non-zero.
4. **Given** an interactive terminal, **When** the operator declines the confirmation, **Then** nothing changes and the command says "Aborted." and exits non-zero.
5. **Given** `hola credentials --host`, **When** it runs, **Then** each step is printed as it starts, any wait is bounded and says what it is waiting for, and on timeout it exits non-zero naming the command that resumes the wait; the saved API key and any password are never printed unless the operator explicitly asked to reveal one.
6. **Given** a running deployment with container output, **When** the operator runs `hola logs <id>`, **Then** the recent output is shown.
7. **Given** a deployment whose containers were never created, **When** the operator runs `hola logs <id>`, **Then** the CLI says no containers exist yet and shows the last lifecycle job's failure reason; the server logs no spurious error.
8. **Given** a deployment that failed during provisioning before any container existed, **When** the operator views its logs or events, **Then** the provisioning failure reason is there.
9. **Given** a job fails, **When** any job-watching command (install, upgrade, restart, stop, rollback, grant changes, channel/config changes that run a job) ends, **Then** it prints the job id and the job's error and exits non-zero.
10. **Given** no API URL/token in the environment and exactly one saved credentials file, **When** the operator runs a server command, **Then** the CLI uses the saved file; **Given** several saved files or none, **When** the connection fails, **Then** the hint names the saved file(s) and how to select one, and never prints a token.

---

### User Story 3 - `hola doctor` and a sanitized support export (Priority: P1)

Something is wrong. The operator runs `hola doctor` and gets a list of checks — host, disk, Docker, DNS, TLS, authentication, catalog, platform and app health — each with a status (pass / warn / fail / unknown), the evidence, and for every non-pass a concrete action. When they need help, `hola doctor --export <file>` assembles a support bundle with all secrets removed, shows the operator exactly what will be written, and writes it only after they confirm.

**Why this priority**: Task 22. Without it, every support conversation starts with "paste your .env", which leaks secrets.

**Independent Test**: Run doctor against fixtures that each break one area (DNS not resolving, expired/untrusted certificate, disk nearly full, identity provider unreachable, catalog source failing) and assert the failing check and its action; run the export against a fixture full of known secrets and assert none survive.

**Acceptance Scenarios**:

1. **Given** a healthy host, **When** the operator runs `hola doctor`, **Then** every check passes or is reported "unknown" with the reason it could not be measured, and the command exits zero.
2. **Given** a broken DNS record, an untrusted or expiring certificate, a nearly full disk, an unreachable identity provider, or a failing catalog source, **When** doctor runs, **Then** that check fails (or warns) with the measured evidence and an action, and the command exits non-zero.
3. **Given** the server cannot be reached at all, **When** doctor runs, **Then** the client-side checks still run, server-side checks are "unknown (server unreachable)", and the output says how to reach the host's own diagnostics.
4. **Given** `--json`, **When** doctor runs, **Then** the same results are printed as one machine-readable document.
5. **Given** `hola doctor --export <file>`, **When** the bundle is assembled, **Then** the operator is shown its full contents (or a reviewable summary plus the path to a preview) and must confirm before it is written; without an interactive terminal it requires `--yes`; nothing is uploaded anywhere.
6. **Given** a redaction fixture containing API keys, tokens, passwords, private keys, cookies, bearer headers, DNS-provider credentials and URLs with embedded credentials, **When** the export is produced, **Then** none of those values appear in it, and each redaction is marked so a reader knows something was removed.

---

### User Story 4 - LAN-only install with trusted TLS and SSO, and no authorization storm (Priority: P2)

An operator with no public IP and no port-forward installs Hola on a home network using a real domain whose records point at the host's private address, with a publicly trusted certificate issued through a DNS challenge, and signs in through SSO. If anything about the certificate or identity provider is wrong, sign-in fails once with an explanation instead of looping.

**Why this priority**: Task 17 and hola#452. Most home labs have no public ingress; a sign-in loop that takes down the identity provider is worse than a sign-in error.

**Independent Test**: Unit-test that the server verifies tokens using the identity provider reached over the platform's internal network while still requiring the public issuer; unit-test the dashboard's behavior after a 401 following a fresh sign-in (back-off, no tight loop, polling stopped while signed out).

**Acceptance Scenarios**:

1. **Given** a stack whose browser-facing certificate the server itself does not trust, **When** a user signs in, **Then** the server still verifies the token (discovery and keys fetched without depending on that certificate) and rejects a token whose issuer is not the configured public issuer.
2. **Given** the server rejects the token immediately after a fresh sign-in, **When** the dashboard receives the 401, **Then** it does not restart sign-in automatically more than once within a back-off window, shows a sign-in error page with the reason and a manual retry, and stops all polling and live streams until the user is signed in again.
3. **Given** the documented LAN-only path, **When** an operator follows it, **Then** they choose a DNS-challenge certificate, point the records at the private address, and the preflight accepts a private address for those names.

---

### User Story 5 - A recognizable sign-in and understandable SSO (Priority: P2)

A user bounced to the sign-in page sees "Hola" (title, logo, favicon, accent colour), not a stock third-party product. An operator can read, per installed app, whether it uses native OIDC, forward-auth or LDAP, what each mode covers, and how to recover an administrator who is locked out.

**Why this priority**: Task 21 / G08. A stock third-party page on first run reads as broken or phishing.

**Independent Test**: Unit-test the branding step against a stubbed identity provider API (applied when different, idempotent when equal, never uses the narrow provisioning credential, failure logged and non-fatal); review the SSO modes and recovery documentation against the code.

**Acceptance Scenarios**:

1. **Given** SSO is enabled, **When** the server starts, **Then** the identity provider's default brand is set to Hola's title, accent styling, logo and favicon; a second start changes nothing; a failure to brand never blocks startup and is reported in doctor.
2. **Given** the branding assets are served by the dashboard container, **When** that container is down, **Then** sign-in still works (only the logo is missing).
3. **Given** the operations guide, **When** an operator reads the SSO section, **Then** it explains the three modes and what each protects, which apps use which (as reported by the deployment detail), and step-by-step recovery for a lost administrator password or locked-out SSO.

---

### User Story 6 - Safe, predictable front door (Priority: P2)

The installer no longer requires a domain for the Traefik dashboard; leaving it blank publishes nothing. If set, it is only ever served behind authentication. Browsing to the bare base domain redirects to the Hola dashboard, preserving path and query, and no app can claim that name.

**Why this priority**: Task 24 / hola#546 / hola#603. Fewer published names, no surprise 404 at the obvious URL, and no unauthenticated diagnostic UI.

**Independent Test**: Unit-test the installer schema (blank accepted, malformed rejected), route rendering (redirect router present, absent when the dashboard domain equals the base domain, absent when opted out), the reserved-host refusal, and that no dashboard route is ever rendered without authentication.

**Acceptance Scenarios**:

1. **Given** `hola init` / `hola bootstrap`, **When** the operator leaves the Traefik dashboard domain blank, **Then** the install proceeds and no dashboard route, DNS name or certificate is requested.
2. **Given** a dashboard domain is set without its password, **When** routes are rendered, **Then** no dashboard route is emitted (existing F07 behavior is preserved).
3. **Given** the base domain differs from the dashboard domain, **When** routes are rendered, **Then** a temporary redirect from the base domain to the dashboard domain (path and query preserved) is emitted; **Given** they are equal or the operator opted out, **Then** none is.
4. **Given** an app install that would claim the bare base domain, **When** it is created, **Then** it is refused as a reserved platform host.

---

### User Story 7 - A dashboard that is navigable, honest and operable by keyboard and on a phone (Priority: P3)

Every dashboard page shows a loading state, an empty state that says what to do next, and an error state with the reason and a retry; live data shows when it was last updated and whether the live connection is up; tabs, menus and dialogs work by keyboard with correct roles; the layout works on a narrow screen; every destructive action (uninstall, rollback with data restore, revoke grants, sign out other sessions, remove catalog source) asks for an explicit confirmation naming what will be destroyed.

**Why this priority**: Task 19. Important for the preview, but the golden path, CLI and diagnostics come first.

**Independent Test**: Component tests per state; keyboard tests (arrow keys between tabs, Enter/Space activation, focus visible, dialogs trap and return focus); a narrow-viewport render test; a test per destructive action that it does nothing until confirmed.

**Acceptance Scenarios**:

1. **Given** the deployment detail page, **When** a keyboard user tabs to the tab bar, **Then** the tabs have tablist/tab/tabpanel roles, arrow keys move between them and the selected tab is announced.
2. **Given** the live event stream disconnects, **When** the user looks at a live page, **Then** a visible indicator says the data may be stale and since when, and it clears on reconnect.
3. **Given** a page whose request failed, **When** it renders, **Then** it shows the error's message (from the shared error contract) and a retry, never a blank page or an indefinite spinner.
4. **Given** a 375-pixel-wide viewport, **When** the user opens the dashboard, **Then** navigation is reachable (collapsed menu) and no page requires horizontal scrolling to reach its primary action.
5. **Given** any destructive action, **When** the user activates it, **Then** a confirmation names the target and the consequence, defaults to cancel, and nothing happens until confirmed.

---

### User Story 8 - One place to see what needs attention (Priority: P3)

The operator opens the dashboard overview and sees, from real data: failed jobs (most recent first, with reason and a link), app health (deployments not running or unhealthy), backup coverage (which apps are and are not covered by a backup provider), certificate expiry for the platform's own names, and available updates (platform and apps). Anything Hola cannot actually measure on this host is shown as "unknown" with why, never as green.

**Why this priority**: Task 23. Valuable, but it consolidates information that already exists elsewhere.

**Independent Test**: Render the overview against fixtures for each state, including every "unknown" path, and assert no item is shown healthy without a measured source.

**Acceptance Scenarios**:

1. **Given** a failed job in the recent window, **When** the overview loads, **Then** it is listed with its reason and a link to the deployment's job log.
2. **Given** no backup provider installed, **When** the overview loads, **Then** backup coverage says "no backup provider installed" (not "0 of N covered" in green).
3. **Given** the certificate expiry cannot be read, **When** the overview loads, **Then** that row is "unknown" with the reason.
4. **Given** the update check failed, **When** the overview loads, **Then** updates show "could not check" rather than "up to date".

---

### Edge Cases

- The catalog refresh before "version not found" itself fails (network down): the original not-found is still returned, with a note that the refresh failed and the cached catalog was used. At most one refresh per request.
- `hola refresh` with a `--source` id that does not exist: non-zero with the list of known source ids.
- Destructive command run with `--json` and no `--yes` on a non-TTY: same refusal, as a JSON error object on stderr, non-zero.
- `--yes` passed on an interactive terminal: proceeds without prompting (existing behavior).
- Credential fetch where the host has no SSO (auth mode none): no recovery-link wait at all; the bounded wait applies only where a link is expected.
- Multiple saved credentials files and an explicit `HOLA_API_URL`: the environment always wins; saved files are only a fallback.
- Saved credentials file is world-readable: the CLI warns (without printing contents) and still uses it.
- Doctor run on a host where Docker is reachable but the server is not running: host and Docker checks run over SSH (`--host`) or report "unknown" without it.
- Doctor export target file already exists: refused unless `--force`.
- Redaction of a value that also appears as a substring of non-secret text (e.g. a short password): redaction is by key name and by known-secret value; values shorter than a minimum length are redacted by key only, to avoid shredding the bundle.
- Base-domain redirect when the base domain has an explicit app or route claimed before this change: the existing claim is reported by doctor as a conflict; new claims are refused.
- Traefik dashboard domain set but the password missing on an existing install (upgrade path): unchanged F07 behavior — no route, and doctor reports why.
- Branding API version differences (fields unknown to the identity provider version): only known fields are sent; an error is non-fatal and reported.
- The dashboard is signed out while a long job is being watched: the job keeps running server-side; on re-sign-in the dashboard resumes showing it.
- Small screen with a long deployment name or log line: text wraps or truncates with the full value available, never overflows the viewport.

## Requirements *(mandatory)*

### Functional Requirements

**First-run golden path (Task 16)**

- **FR-001**: The project MUST publish a requirements page stating supported host OS and CPU architectures, Docker and Compose minimums, minimum and recommended RAM and free disk (with and without SSO), required ports, and the DNS/TLS options (public HTTP challenge, DNS challenge for private/LAN hosts), distinguishing tested from untested combinations.
- **FR-002**: The project MUST publish one golden-path guide (requirements → install → DNS/TLS → administrator sign-in → catalog → install an app → open it) in which every command and screen named exists in this release.
- **FR-003**: Install preflight (the existing wizard checks and the remote preflight, extended — not a second implementation) MUST check, before changing the host: Docker present and running, Compose present, memory, free disk, ports 80/443 free, dashboard and auth domain resolution, and certificate-challenge feasibility; each non-pass result MUST carry the measured value, the expected value and a concrete action.
- **FR-004**: A failing (not warning) preflight check MUST stop the install before any change to the host; warnings MUST be shown and MUST NOT stop it unless the operator asked for strict mode.

**LAN-only TLS and SSO (Task 17)**

- **FR-005**: The server MUST be able to verify browser tokens without trusting the browser-facing certificate, by reaching the identity provider over the platform's internal network for discovery and keys, while still requiring the token's issuer to equal the configured public issuer.
- **FR-006**: After a 401 that follows a fresh sign-in, the dashboard MUST NOT automatically restart sign-in more than once per back-off window, MUST show a sign-in error with the reason and a manual retry, and MUST stop polling and live streams while it is not authenticated.
- **FR-007**: The project MUST document a LAN-only installation (private address, real domain, DNS challenge, no public IP, no port-forward) including SSO, and preflight MUST accept private addresses for those names when a DNS challenge is configured.

**CLI usability (Task 18)**

- **FR-008**: Draft creation for an install MUST, when the requested app or version is not in the cached catalog, force-refresh the catalog once and retry before returning "not found"; the response MUST say whether a refresh happened and whether it succeeded. "Latest" is resolved from the cache unless the operator passes `hola install --refresh` (a refresh on every install would put a network round-trip on the common path).
- **FR-009**: The CLI MUST provide `hola refresh [--source <id>] [--json]` that force-refreshes catalog sources and reports per-source results, exiting non-zero if any requested source failed; the operations guide MUST match.
- **FR-010**: Every destructive CLI command (at least: `uninstall`, `teardown`, `rollback --restore-data`, `grants revoke`, the support export) MUST, without `--yes` and without an interactive terminal, change nothing and exit non-zero with "refusing to <action> non-interactively; pass --yes"; a declined interactive confirmation MUST exit non-zero.
- **FR-011**: `hola credentials --host` MUST print each step as it starts, bound every wait (documented default, overridable), state what it is waiting for, and on timeout exit non-zero naming the command that resumes; it MUST NOT print secrets unless explicitly asked.
- **FR-012**: `hola logs` MUST show container output for a running deployment; for a deployment with no containers it MUST say so and show the last lifecycle job's failure reason; the server MUST NOT attempt to read container logs from a runtime directory that does not exist, and MUST NOT log an error for that case.
- **FR-013**: A provisioning failure that happens before containers are created MUST be visible where the operator looks: recorded as a deployment lifecycle event carrying the reason when the server is running, and — because that event log does not survive a server restart — the deployment logs response MUST also carry the newest failed job's error for the deployment.
- **FR-014**: Every CLI command that watches a job MUST, when the job fails, print the job id and the job's error and exit non-zero; `--json` output MUST include them.
- **FR-015**: When neither API URL nor token is set in the environment, the CLI MUST use the saved credentials file if exactly one exists, without printing anything on success (doctor reports the source in use); when the server is unreachable, the hint MUST name the saved file(s) and how to select one (and the environment variables), and MUST NOT print any token.
- **FR-016**: No CLI output, in any mode, may contain an API key, token, password or private key except where the operator explicitly requested reveal of that specific value.

**Doctor and support export (Task 22)**

- **FR-017**: The CLI MUST provide `hola doctor [--host <ssh>] [--json]` running checks in these areas: CLI configuration and connectivity, host (memory, OS, architecture), disk, Docker, DNS (dashboard, auth and base/wildcard names), TLS (trust, hostname match, expiry for the platform's names), authentication (identity provider reachable, token verification path, branding applied), catalog (each source reachable and last refresh time), and platform/app health (server version, failed jobs, unhealthy deployments).
- **FR-018**: Each check MUST report one of pass / warn / fail / unknown, the evidence it used, and for each non-pass an action; "unknown" MUST say why. No check may report pass from a source that does not measure the thing (the unconditional health endpoint is excluded).
- **FR-019**: The server MUST expose the server-side checks through one typed API, readable only by a principal with the system-management capability and never public, returning measured facts and key names but no secret values; the SDK and CLI use it and the dashboard MAY render the same results.
- **FR-020**: `hola doctor --export <file>` MUST produce a local support bundle (doctor results, versions, sanitized configuration key list, recent failed-job summaries with sanitized errors — no host or container log lines in this iteration), show the operator its contents before writing, require confirmation (or `--yes` without a terminal), refuse to overwrite without `--force`, and never upload anything.
- **FR-021**: The export MUST remove secrets by key name (keys matching secret patterns), by known secret values (from the configuration being exported), and by format (bearer tokens, private-key blocks, credentials embedded in URLs, cookies), marking each removal; a redaction test fixture MUST prove none of its planted secrets survive.

**Dashboard (Task 19)**

- **FR-022**: Every dashboard page MUST have a loading state, an empty state with the next action, and an error state that shows the shared error contract's message and a retry.
- **FR-023**: Pages fed by the live event stream MUST show live/stale status and the time of the last update, and MUST refresh their data on reconnect.
- **FR-024**: Tab sets MUST implement the tabs keyboard pattern (roles, arrow keys, Home/End, focus management); dialogs MUST trap focus and restore it on close; every interactive element MUST be reachable and operable by keyboard with visible focus.
- **FR-025**: The dashboard MUST be usable at 375 px width: collapsible navigation, no horizontal scrolling to reach a page's primary action.
- **FR-026**: Every destructive dashboard action MUST require an explicit confirmation naming the target and consequence, defaulting to cancel, using one shared confirmation component.

**SSO branding and modes (Task 21)**

- **FR-027**: With SSO enabled, the server MUST idempotently apply Hola branding (title, accent styling, logo and favicon by URL served from the dashboard origin) to the identity provider's default brand at startup using the administrator bootstrap credential, never widening the narrow provisioning credential; failure MUST be non-fatal, logged, and visible in doctor.
- **FR-028**: The operations guide MUST explain native OIDC, forward-auth and LDAP coverage, how to see which mode an app uses, and administrator recovery steps.

**Operations overview (Task 23)**

- **FR-029**: The existing Dashboard page (no new navigation item) MUST show failed jobs, app health, backup coverage, certificate expiry for the platform's names, and available updates, each from a real source; anything not measurable MUST be shown as unknown with the reason. No notification engine is added.

**Front door (Task 24)**

- **FR-030**: The Traefik dashboard domain MUST be optional in `hola init` / `hola bootstrap` (blank by default, validated as a domain when set); a blank value publishes no route; a set value without its password publishes no route (F07 preserved).
- **FR-031**: When the base domain differs from the dashboard domain, the platform MUST render a temporary redirect from the bare base domain to the dashboard origin preserving path and query, unless the operator opted out; the bare base domain MUST be a reserved platform host that no app can claim.
- **FR-032**: Example configuration and the operations guide MUST document both settings and the resource defaults from FR-001.

**Ledger and evidence**

- **FR-033**: The release ledger entries for tasks 16, 17, 18, 19, 21, 22, 23, 24 (and only those) MUST be updated with the evidence produced here and a blocker for every acceptance that needs a real host, real browser, real DNS/TLS or real identity provider; none may be marked Verified without passing real-host evidence.
- **FR-034**: Anything in this spec not implemented and verified in this iteration MUST be tracked as a GitHub issue (after a duplicate search) and referenced from the ledger blockers.

### Key Entities

- **Preflight check result**: name, status (pass/warn/fail), measured value, expected value, action. Shared by install preflight and doctor.
- **Doctor check**: area (cli, host, disk, docker, dns, tls, auth, catalog, health), id, status (pass/warn/fail/unknown), summary, evidence, action. A doctor report is an ordered list plus overall status and generation time and versions.
- **Support bundle**: doctor report, versions, sanitized configuration (keys and non-secret values), recent failed jobs (id, type, deployment, sanitized error), redaction summary (count per rule). Local file only; no host or container logs.
- **Saved credentials profile**: host slug, file path, API URL; token never displayed.
- **Operations overview item**: kind (failed-job, app-health, backup-coverage, certificate, update), status (ok/attention/unknown), reason, link.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of the commands and screens named in the golden-path guide and the operations guide exist in this release (checked by an automated docs-to-CLI command test).
- **SC-002**: Each of the seven missing-prerequisite fixtures (no Docker, no Compose, low memory, low disk, busy port, unresolvable domain, infeasible certificate challenge) produces a failing or warning check with an action, and none of them changes the host.
- **SC-003**: Each of hola#614–#620 has at least one automated test reproducing the reported failure that fails before and passes after the change.
- **SC-004**: The redaction fixture plants at least 10 distinct secret forms; 0 survive in the support export or in doctor output.
- **SC-005**: Doctor reports a non-pass result with an action for each of the five deliberately broken areas (DNS, TLS, disk, auth, catalog) in automated fixtures.
- **SC-006**: After a 401 following a fresh sign-in, the dashboard initiates at most one automatic sign-in redirect per back-off window (≥ 30 s) and zero polling requests while signed out, in automated tests.
- **SC-007**: Every destructive action in the CLI and dashboard has a test proving it does nothing without explicit confirmation.
- **SC-008**: Every tab set and dialog in the dashboard passes keyboard-navigation tests; the small-screen navigation (drawer, menu button, Escape) passes component tests; actual layout overflow at 375 px is measured only in a real browser and is recorded as a ledger blocker until run.
- **SC-009**: No overview or doctor item renders as healthy in a test fixture where its source is missing or failed.
- **SC-010**: The ledger shows evidence for every owned task and an explicit NOT RUN blocker for each real-host, browser, LAN-only SSO and clean-install acceptance; zero owned tasks are Verified without real-host evidence.

## Dependencies

- **Base**: `integration/specs-012-015` (specs 011–015 merged).
- **Depends on #677** (stacked sweep, not in base) for: the deployment Permissions tab and browser Sessions page (#662) — the destructive confirmations and accessible tabs here apply to them once #677 lands, so the shared confirmation and tab components are built here and the call sites in those two pages are wired after #677 merges (tracked as a follow-up if #677 has not merged when this lands); the CLI host preview and wizard final-name preflight (#649) — reused, not re-implemented.
- **Prompt 07 / spec 017 (catalog qualification)**: 017 owns qualification levels, evidence and the single qualification display component and its call site in catalog pages. This spec displays nothing about qualification and does not change catalog qualification display. Interface needed from 017: none for this spec's MVP. Interface provided to 017: the shared loading/empty/error state components and the confirmation dialog, which 017's component MAY use; and the dashboard layout, which 017 MUST NOT restructure.
- **Identity provider**: Authentik 2025.10 brand API (fields title, logo, favicon, custom CSS).

## Assumptions

- The LAN-only trusted-TLS path is the existing DNS-01 challenge (Route 53 or Cloudflare) with records pointing at a private address; no new certificate mechanism (private CA, mkcert) is added in this iteration.
- The base-domain redirect is **on by default** (opt-out), because a 404 at the obvious URL is the worse default (hola#603's own recommendation).
- The Traefik dashboard domain defaults to **blank** (off) for new installs; existing installs keep their configured value.
- Saved credentials are auto-used only when exactly one file exists; selection among several is by environment variable or by naming the file (no new `hola use` state is introduced).
- Branding uses Option A from hola#408 (assets served by the dashboard container by URL); branded emails and per-flow layouts are out of scope.
- Certificate thresholds: warn below 21 days remaining, fail when expired or below 7 days, unknown when unreadable.
- Certificate expiry is measured by the server probing the TLS endpoints of its own platform names over the internal network; where that is impossible the row is "unknown".
- Doctor's host-level checks run over SSH with `--host` (reusing the bootstrap SSH runner); without it they are reported "unknown".
- Default credential-wait bound is 10 minutes, overridable by a flag.
- hola#670 (malformed path segments) and hola#674 (auth test port binding) are not part of this spec's task coverage; they are left to their own issues unless a change here touches the same lines.
