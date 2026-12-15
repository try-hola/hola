# Feature Specification: Application Isolation, Privilege Grants and Credential Boundaries

**Feature Branch**: `012-app-isolation-grants`

**Created**: 2026-12-15

**Status**: Draft

**Input**: Spec prompt "Hola — Before We Announce 02 — Application isolation, privilege grants and credential boundaries" (Notion, https://app.notion.com/p/434acfdc54e88167ac57d97d9e91b992). Plan of record: `specs/011-launch-baseline-qualification/plan-of-record.md`, batch 2, readiness tasks **01–04**, gates **G03** and **G04**. Primary repository `try-hola/hola`; `try-hola/apps` for the two catalog manifests that need a privilege declaration. Anchors: hola#480, #522, #531, #500, #478, #525, #438 (open); #622 (closed — a name-resolution mitigation, not isolation).

## Scope statement *(read first)*

Hola runs every installed app, the platform's API, its web dashboard, its reverse proxy and its identity provider (including the identity provider's database) on one shared private network. On that network, membership *is* reachability: any installed app can open a connection to any other app, to the platform API and to the identity database, without passing through the reverse proxy and therefore without passing through single sign-on. Separately, two kinds of privilege reach containers without an operator decision the server can see (a privileged container mode is only a warning; a privilege-escalation grant is "consented" only in the browser), consent to provider privileges can only be given once at install and never reviewed, revoked or carried across an upgrade, and the browser login cookie *is* the host's admin key.

This feature closes those four gaps, one user story each. It does **not** turn Hola into a hostile multi-tenant platform: the operator is trusted, the platform server controls the host's container engine, and an app granted a privileged container is host-equivalent. Those residual limits are documented, not claimed away (FR-060).

It changes a written rule. Constitution Principle I describes app reachability as "joining the app's ingress service to the external `hola` network", and ADR 0004 §5 says no app gets ambient reach into another app — which is false today. The new routing design MUST be recorded as a new ADR and a **proposed** constitution amendment marked as awaiting owner ratification (FR-062); this feature does not ratify it.

## Clarifications

### Session 2026-12-15

Run unattended; each answer is the recommended option, accepted by the pipeline. Design rationale and rejected alternatives are in [research.md](./research.md).

- Q: Which routing design isolates apps — one private network per app joined by the reverse proxy, or a platform-owned forwarding proxy per app on a shared edge network? → A: **One network per app, with the reverse proxy as the only platform member that is attached to every app.** It adds no container and no new code in the request path, reuses the per-app networks the platform already creates (#622), and leaves the reverse proxy as the single crossing point. Scoped per-app proxies were rejected: one extra container per app, a new forwarding component in every request, and the proxies themselves would still share a network.
- Q: How do contract providers (backup/restore) and directory-auth apps keep reaching the platform once the shared network is gone? → A: Through **declared channels**: the platform attaches exactly the one platform service a deployment is entitled to — the platform API for a consented brokered-contract provider, the directory (LDAP) service for an app whose auth mode is directory login, the identity provider's internal address for an OIDC app only when no public identity-provider address is configured — to that deployment's network, and to no other. Ordinary apps get no platform service besides the reverse proxy.
- Q: Do existing installs migrate automatically when the platform is updated? → A: **Yes.** At start-up the platform re-applies the configuration of every app still on the shared network as an ordinary queued restart, one app at a time per app, with the reason in the job log. Routes, data and settings are untouched. An operator who needs to step back can set an explicit host setting that restores the shared-network attachment on the next restart; it is reported loudly while active.
- Q: Should a privileged container be merely declared by the app, or consented by the operator? → A: **Both.** The app must declare it per service with a reason (undeclared = refused), and the operator must consent to each declared grant, recorded by the server, before it is applied — the same rule now applies to the existing privilege-escalation grant, whose consent is today only a browser checkbox.
- Q: When an upgrade adds a privilege, what happens if the operator does not respond to the consent prompt? → A: The upgrade is **refused**, naming the added grants, until the operator either consents or explicitly declines each one. Declining is recorded and the upgrade proceeds without that privilege. Nothing is silently gained or lost.
- Q: How long do browser sessions last? → A: **12 hours idle, 30 days absolute**, both server-enforced; the existing cookie lifetime (30 days) is unchanged.
- Q: Which principals may see raw (unredacted) app and job logs? → A: Only principals that may read secrets (the admin key, an OIDC administrator). Everyone else sees logs with the deployment's known secret values replaced.
- Q: Who may grant, revoke or decline privileges, and list or revoke browser sessions? → A: Only administrators (the admin key or an OIDC administrator). A new dedicated capability is held only by administrators; read-only SSO users can view grants and consent history but never change them.
- Q: Does log redaction also apply to live (streamed) app and job logs, not just fetched ones? → A: Yes — every log surface returned to a principal that may not read secrets, fetched or streamed, is redacted line by line.
- Q: Can the shared-network rollback be applied to a single app rather than the whole host? → A: No — it is host-wide only. A per-app exception would be a way to re-open lateral reach for one app without the review a host setting gets; a host-wide switch is also what an emergency rollback needs.
- Q: What about the environment record (`env.json`) that holds each app's generated secrets? → A: Keep its current location (outside every app's own data mount since #479), prove app-facing surfaces cannot reach it, document the one remaining reader (a consented backup provider, operator-only), and defer encryption at rest to a design shared with spec 014, which owns disaster recovery.

## User Scenarios & Testing *(mandatory)*

The **operator** administers one Hola host. An **ordinary app** is any installed catalog app that holds no provider grant. A **provider** is an app the operator consented to as a contract provider (for example Backrest for backup and restore). A **non-admin user** signs in to the dashboard through SSO without being in the administrators group.

### User Story 1 — An app can reach only what it is entitled to (Priority: P1)

The operator installs several apps. Each app's containers can reach their own siblings, the reverse proxy and — only if the app is entitled to it — one named platform service. An app cannot open a connection to another app's containers, to the platform API, to the dashboard backend, to the identity provider or to its database. Visitors still reach every app through its normal address, single sign-on still protects the apps that use it, and backup/restore providers and directory-login apps still work. On an existing host, updating the platform moves every installed app onto this layout without losing a route or any data, and the operator can step back if something goes wrong.

**Why this priority**: This is readiness task 01 and the largest single exposure: today any compromised or malicious app can bypass single sign-on for every other app and talk directly to the identity database. Gates G03 and G04 require it.

**Independent Test**: On a host with an ordinary app, a forward-auth app, a provider and the identity provider, run probes from inside the ordinary app's container: connections to the other apps, the platform API, the dashboard backend, the identity provider and its database all fail; the same apps still answer through the reverse proxy, the forward-auth app still demands a sign-in, and the provider still completes its contract calls.

**Acceptance Scenarios**:

1. **Given** two installed apps A and B, **When** a container of A connects directly to B's ingress service by name, by deployment id or by address, **Then** the connection fails, and B is still reachable from A only through the reverse proxy at B's public address (where B's single-sign-on gate applies).
2. **Given** an ordinary app, **When** one of its containers tries the platform API, the dashboard backend, the identity provider or the identity database, **Then** every attempt fails to connect (not merely "is refused credentials").
3. **Given** a consented backup provider, **When** it calls its contract endpoints with its contract credential, **Then** the calls succeed exactly as before; **and** its credential still opens nothing outside the contract endpoints.
4. **Given** an app whose auth mode is directory (LDAP) login, **When** it binds to the directory, **Then** the bind succeeds; an app with any other auth mode cannot reach the directory service.
5. **Given** a host upgraded from a release where apps sat on the shared network, **When** the platform starts, **Then** each affected app is restarted once onto its own network, its address and data are unchanged, and the job log names the reason; an app whose restart fails is reported failed with a cause and can be retried.
6. **Given** the reverse proxy was recreated (for example by a platform configuration change), **When** the platform notices, **Then** it re-attaches the proxy to every app network within a bounded time without the operator acting, and routes resume.
7. **Given** the operator sets the shared-network rollback setting, **When** an app next restarts, **Then** it is reachable on the shared network again, the status surfaces say isolation is off and why, and removing the setting restores isolation on the next restart.
8. **Given** an app package that declares an external network, names a network explicitly, or asks for the container engine's default bridge, **When** it is validated, **Then** it is refused with a message naming the network.
9. **Given** an app package whose service or alias names another installed deployment or a platform service, **When** it is installed, **Then** the install is refused before anything is created, so the reverse proxy can never resolve a platform or app address to the wrong container.

---

### User Story 2 — A privileged container needs a declared reason and an operator's consent (Priority: P1)

An app that needs a container with host-level privileges — today the Gitea Actions runner and the Running Man container-in-container sidecar — declares it per service, with a reason. Before installing, the operator sees each privileged service, the reason, and a plain warning of what it means for the host, and consents (or does not install). The server records the consent and applies the privilege only to the named service. A package that runs a privileged service it did not declare is refused; a declared one without consent never starts. Existing installs of those two apps keep working, flagged as legacy grants that were never consented, until their next upgrade asks.

**Why this priority**: Readiness task 02 (#522). A privileged container bypasses every other container rule the platform enforces; today it is only a warning, and the one existing elevated grant is "consented" only in the browser, so command-line installs receive it silently.

**Independent Test**: Validate and install a package with an undeclared privileged service (refused), the same package with the declaration but without consent (refused with the missing grant named), and with consent (installs, only the named service is privileged, the consent is visible on the deployment). Restarting with the consent removed from the record fails visibly before any container is created.

**Acceptance Scenarios**:

1. **Given** a package whose service runs privileged without a matching declaration, **When** it is validated or installed, **Then** it is refused with an error naming the service.
2. **Given** a package declaring a privileged service with a reason, **When** the operator opens the install flow (browser or command line), **Then** they see the service, the reason and the host-impact warning, and the install is refused unless they consent to that exact grant.
3. **Given** a consented install, **When** it is deployed, **Then** only the declared services run privileged; any other service asking for it is refused at deployment time, before any container starts.
4. **Given** the existing privilege-escalation grant, **When** an app is installed from the command line, **Then** it requires the same explicit, recorded consent as in the browser.
5. **Given** a host with Gitea or Running Man installed before this feature, **When** the platform upgrades, **Then** those installs keep running, their privileged services are shown as **legacy grants** (never consented), and the next upgrade of the app asks for consent.
6. **Given** the catalog's Gitea and Running Man packages, **When** they are validated against the updated manifest schema, **Then** they declare their privileged services with reasons and pass.

---

### User Story 3 — Grants are reviewed at upgrade, revocable at any time, and audited (Priority: P1)

When the operator upgrades an app, they see how its privileges change: grants carried over unchanged, grants the new version adds, and grants it drops. Added grants require consent or an explicit decline; the upgrade is refused until each is answered. On a running app, the operator can revoke any grant (the app is re-applied without it) and later grant it again. Every consent, decline, revocation, carry-over, drop and legacy migration is recorded with who, when and for which release, and the record survives revocation. A backup app upgraded from the old self-declared data access to the consented backup role neither silently loses its data access nor silently keeps it.

**Why this priority**: Readiness task 03 (#531, #500). Today an upgrade can silently lose a backup app's access to the data it protects — a failure that stays invisible until a restore — and a consent, once given, can never be withdrawn short of uninstalling.

**Independent Test**: Upgrade a provider across a version that adds a role (refused, then accepted with consent), across one that removes a role (dropped and audited), and a legacy self-declared backup app to the consented role (refused until consent or decline). Revoke and re-grant a grant on a running app and confirm the re-applied configuration and the audit trail after each step.

**Acceptance Scenarios**:

1. **Given** an install whose target version adds a provider role or a privileged service, **When** the operator upgrades without answering it, **Then** the upgrade is refused before anything changes, and the refusal lists each added grant and its host impact.
2. **Given** the same upgrade with consent, **When** it completes, **Then** the new grant is held, recorded with the consenting principal, and applied.
3. **Given** the same upgrade with an explicit decline, **When** it completes, **Then** the grant is not held, the decline is recorded, and the app's detail shows the role as declared-but-not-granted.
4. **Given** a version that no longer declares a grant the install held, **When** the operator upgrades, **Then** the grant is dropped and the drop is recorded; carried-over grants need no new prompt.
5. **Given** a backup app holding the legacy self-declared data access, **When** it is upgraded to a version that declares the consented backup role, **Then** the upgrade is refused until the operator consents (keeping access, now under consent) or declines (losing it, recorded) — never silently.
6. **Given** a running app holding a grant, **When** the operator revokes it, **Then** a restart re-applies the app without the privilege (mounts removed, contract credential narrowed, platform channel detached), and the revocation is recorded; **When** they grant it again, **Then** it is re-applied and recorded.
7. **Given** any of the above, **When** the operator views the app, **Then** they see the current grants, the legacy grants, and the full consent history; the same is available from the command line and the API.

---

### User Story 4 — Credentials stay where they belong (Priority: P1)

Signing in to the dashboard with the admin key creates a server-side session that can be listed, expires on its own and can be revoked; the browser never holds the admin key itself. Non-admin users can read what they need to operate apps but never a secret: not in configuration, not in app or job logs, not in status or diagnostic output. App-facing surfaces (an app's own data folder, anything it exports, syncs or serves to its end users) never contain platform-stored secrets.

**Why this priority**: Readiness task 04 (#525, #478, #438). The cookie is today the reusable admin key, with no revocation; logs are unredacted for every signed-in user.

**Independent Test**: Sign in with the admin key; confirm the cookie value is not the key, the session appears in the session list, a sign-out (or a sign-out-everywhere, or an admin-key rotation) makes the cookie useless, and a cross-origin mutation with the cookie is refused. As a non-admin user, read every readable endpoint for an app whose configuration and logs contain known secret values and confirm none appear.

**Acceptance Scenarios**:

1. **Given** the operator signs in with the admin key, **When** the session cookie is inspected, **Then** it contains an opaque random value, not the key, and the server's record holds only a one-way digest of it.
2. **Given** an active session, **When** the operator signs out, signs out everywhere, the session idles past its limit, or the admin key is rotated, **Then** the cookie is rejected on its next use.
3. **Given** a browser still holding a cookie from before this feature (the raw key), **When** it calls the API, **Then** it is rejected and asked to sign in again; the key in it is never accepted from a cookie.
4. **Given** the login endpoint, **When** it is called with anything other than the admin key (a contract credential, an OIDC token, a guess), **Then** it is refused, and repeated failures from one source are rate-limited.
5. **Given** a cookie-authenticated state-changing request from a sibling app's origin, **When** it reaches the API, **Then** it is refused (the existing same-origin rule still applies to the new sessions).
6. **Given** a non-admin user, **When** they read app logs, job logs, configuration, status, metrics or any other readable endpoint of an app whose environment and provisioned credentials contain known secrets, **Then** no secret value appears in any response.
7. **Given** command-line and SDK callers (header credentials) and OIDC dashboard users, **When** they use the platform after this feature, **Then** their behaviour is unchanged.
8. **Given** an app that exports, syncs or serves its own data folder, **When** its end users browse it, **Then** no platform-stored secret is present (the environment record lives outside every app's own data mount).

### Edge Cases

- **Reverse proxy recreated or restarted** — its attachments are lost; the reconciler restores them at start-up, after every app deployment and periodically (bounded, default 60 s). Until then the app's route returns a gateway error; nothing else is affected.
- **App network removal blocked by an attached platform service** — every platform attachment to an app network is detached before the app is stopped for removal or uninstalled, so the network can be removed.
- **An app's deployment fails mid-migration** — the job fails visibly with the cause; the app is left on whichever layout the container engine reached and can be retried; the rollback setting gives the operator an escape hatch.
- **Host with many apps** — attachments scale with installed apps (one per app for the reverse proxy, plus at most one per declared channel); the per-app network count does not grow (the app's existing network is reused).
- **An app with no reverse-proxy route** (private-ingress-only) — the reverse proxy is not attached to its network.
- **A package declares a network that Hola does not rename** (fixed subnet) — still isolated: it is the app's own network and only the app's services are on it; the reverse proxy attaches to the app's default network only.
- **Legacy name collisions on existing installs** — reported in the job log and on the app, never fail a running app's restart; new installs are refused.
- **The provider grant is revoked while a backup/restore request is in flight** — the broker treats the provider as non-consented from that moment (existing live re-derivation); the in-flight request fails visibly.
- **The privilege-escalation or privileged grant is revoked on a running app** — the restart re-applies the hardened configuration; if the app cannot run without it, the app fails visibly rather than running with a privilege nobody holds.
- **Session store unavailable** — cookie authentication fails closed (401) and the dashboard shows the sign-in screen; header and OIDC authentication are unaffected.
- **Clock skew / server restart** — sessions survive a server restart (persisted); expiry is evaluated on the server clock only.
- **Secret value too short or too common to redact safely** (for example a 1-character value) — values shorter than a minimum length are not used as redaction keys, and the minimum is documented, so redaction cannot corrupt ordinary log text.

## Requirements *(mandatory)*

### Functional Requirements

#### Network isolation (User Story 1, task 01)

- **FR-001**: App containers MUST NOT be attached to the platform's shared network. Each app's services run only on that app's own network(s).
- **FR-002**: The reverse proxy MUST be attached to the default network of every app that has a reverse-proxy route, under the app's routing name, and to no app network otherwise. It is the only platform service attached to every such app.
- **FR-003**: The platform MUST attach a platform service to an app's network only through a declared channel the deployment is entitled to: (a) the platform API for a deployment holding a consented brokered-contract provider grant; (b) the directory service for a deployment whose active release uses directory (LDAP) login; (c) the identity provider for a deployment whose active release uses OIDC login, only when no public identity-provider address is configured. No other platform service is ever attached to an app network.
- **FR-004**: Attachments MUST be reconciled: after every successful app deployment, at platform start-up, and periodically (default every 60 seconds); a missing attachment is added, and an attachment the deployment is no longer entitled to is removed.
- **FR-005**: Before an app is stopped for removal, uninstalled or force-removed, every platform attachment to its networks MUST be detached so its networks can be removed.
- **FR-006**: The identity provider's database MUST be reachable only by the identity provider's own services, on a network no app and no other platform service joins.
- **FR-007**: The validator MUST refuse a package network declared external, a package network given an explicit name, and a service using the container engine's default bridge network mode. Platform names (service names, container names, aliases, the shared network name) remain reserved.
- **FR-008**: An install MUST be refused before anything is created when any of the package's service names or aliases equals another installed deployment's routing name or a platform service name; restarts, upgrades and rollbacks of existing installs MUST only report such a collision.
- **FR-009**: At start-up, the platform MUST enqueue one restart per deployment whose containers are still attached to the shared network, recording the migration reason in the job log; the existing per-deployment job serialization applies.
- **FR-010**: A host-wide setting (never per app) MUST restore the pre-feature shared-network attachment on each app's next restart (rollback). While set, the system status, the deployment detail and the command line MUST say that isolation is off; it MUST be logged as a warning at start-up.
- **FR-011**: Downgrading the platform to the previous release MUST leave every app reachable after its next restart (the reverse proxy stays on the shared network, so the previous release's attachment still resolves).
- **FR-012**: Migration MUST NOT change any app's public address, routing rule, data or stored configuration.
- **FR-013**: A failure to attach the reverse proxy after a deployment MUST be reported on the deployment's job and status (the route is named as unreachable), not swallowed.
- **FR-014**: The reconciler MUST refuse to attach a platform service to an app network on which a container answers to a platform service name, and report it, so the attached service can never resolve a platform name to an app's container.

#### Privileged-service grants (User Story 2, task 02)

- **FR-020**: The manifest MUST be able to declare a `privileged` elevated permission naming one or more services and a reason; the existing privilege-escalation permission MUST accept an optional list of services (default: the ingress service). A declaration without a reason or naming a service the package does not have is invalid.
- **FR-021**: A service that runs privileged without a matching declaration MUST be a validation error (no longer a warning).
- **FR-022**: Install (create) and upgrade (promote) requests MUST carry the operator's explicit consents to elevated permissions, per type and service; a missing consent for a declared elevated permission MUST refuse the request with an error listing each missing grant.
- **FR-023**: The server MUST record each granted elevated permission on the deployment (type, service, reason shown, consenting principal, time, release).
- **FR-024**: At deployment time, the platform MUST refuse — before any container is created — a configuration in which any service runs privileged or with privilege escalation that the deployment does not hold a grant (or a legacy grant for the active release) for.
- **FR-025**: Each elevated permission type MUST have a host-impact warning, defined once and shown identically by the API's draft response, the browser install flow and the command line before consent.
- **FR-026**: A one-time, fenced migration MUST record existing deployments whose active release runs privileged services, or declares privilege escalation, as **legacy elevated grants** tied to that release; legacy grants MUST be shown separately from consented grants and MUST stop applying when the deployment moves to another release.
- **FR-027**: The catalog's Gitea and Running Man packages MUST declare their privileged services with reasons, and the catalog manifest schema MUST accept the new declaration; these catalog changes MUST be published before the platform release that enforces FR-021 (release order recorded in the PR).

#### Grant lifecycle (User Story 3, task 03)

- **FR-030**: Upgrading MUST compute a grant delta between the active and target releases for provider grants and elevated permissions: carried, added, removed.
- **FR-031**: An upgrade with added grants MUST be refused until every added grant is either consented or explicitly declined in the request; the refusal MUST carry the delta (each added grant with its host impact) in a structured form clients render.
- **FR-032**: Carried grants MUST need no prompt; removed grants MUST be dropped; both MUST be recorded.
- **FR-033**: An upgrade from a release holding a legacy self-declared data-access grant to one declaring the consented backup role MUST be treated as an added grant (FR-031): consent converts it into a consented grant, decline removes it; it is never silently kept or lost.
- **FR-034**: The operator MUST be able to revoke any held grant (provider or elevated, consented or legacy) on a running deployment, and to grant any provider or elevated permission the active release declares but the deployment does not hold; each change MUST re-apply the deployment through a queued restart.
- **FR-035**: Every grant change MUST append to an append-only per-deployment consent history: action (consented, declined, revoked, carried, dropped, legacy-migrated), grant, privilege kind, principal, release, time. History MUST survive revocation and upgrade, and MUST be returned on the deployment detail.
- **FR-036**: A deployment that declares a provider role or elevated permission it does not hold MUST show that state (declared, not granted) and the way to grant it, on the deployment detail and in the command line, instead of failing silently.
- **FR-037**: The API, SDK, command line and browser MUST all expose upgrade consent, decline, revoke, grant and history.
- **FR-038**: Granting, revoking and declining grants MUST require an administrator-only capability; non-admin principals MAY read held grants, legacy grants and consent history.

#### Credential boundaries (User Story 4, task 04)

- **FR-040**: Admin-key browser sign-in MUST create a server-side session identified by a random opaque value of at least 256 bits; the server MUST store only a one-way digest of it with its principal, creation time, last use and client description.
- **FR-041**: The session cookie MUST carry only the opaque value and keep the existing attributes (host-only prefix, HttpOnly, Secure, SameSite=Strict, path `/`).
- **FR-042**: Sessions MUST expire after 12 hours idle and 30 days absolute; sign-out MUST delete the session; an administrator (only) MUST be able to list sessions and revoke one or all; rotating the admin key MUST revoke all sessions.
- **FR-043**: A cookie that does not name a live session (including a pre-feature cookie holding the raw key) MUST be rejected; a cookie MUST never be interpreted as a key.
- **FR-044**: Sign-in MUST accept only the admin API key and MUST be rate-limited per client (default 10 failures per 5 minutes, then refused with a retry-after).
- **FR-045**: The existing same-origin rule for cookie-authenticated mutations MUST keep applying unchanged to session cookies; header-credential (CLI/SDK/contract) and OIDC bearer behaviour MUST be unchanged.
- **FR-046**: App logs and job logs returned to a principal that may not read secrets MUST have every known secret value of that deployment (secret app settings, provisioned auth credentials, the contract credential) replaced by a fixed placeholder; values shorter than 8 characters are not used as redaction keys. This applies to fetched and streamed logs alike.
- **FR-047**: Unauthenticated endpoints (health, readiness, metrics, system status, auth configuration) and job error messages MUST contain no secret value; this MUST be proven by tests with fixture secrets.
- **FR-048**: A test MUST sweep every read endpoint as a non-admin principal against fixture deployments carrying known secrets and fail if any secret appears; a new read endpoint MUST be covered by the sweep (the sweep enumerates routes rather than listing them by hand).
- **FR-049**: The environment record holding each app's resolved settings MUST stay outside every app's own data mount; a test MUST prove no app data root contains it after install, upgrade, restore and rollback.
- **FR-050**: The container-logs proxy's existing full allowlist redaction of container list, inspect and event output MUST be kept; collectors MUST be documented to discover containers by identity through the proxy (address-based discovery is not supported).

#### Documentation and governance

- **FR-060**: The documentation MUST state the residual trust model: a single trusted operator; the platform server controls the host's container engine; a privileged or container-in-container grant is host-equivalent; a consented backup provider can read every app's data and environment record; isolation is network isolation on one host and Hola makes no hostile multi-tenancy claim.
- **FR-061**: Product documents claiming apps already run on isolated networks, and the spec 011 baseline label calling #622 "per-app network isolation", MUST be corrected.
- **FR-062**: The routing decision MUST be recorded as a new ADR and a proposed amendment to Constitution Principle I (and a note on ADR 0004 §5), marked awaiting owner ratification.
- **FR-063**: The readiness ledger entries for tasks 01–04 MUST record the evidence produced and every verification that could not run here (real Docker, real host) as a blocker; none may be marked Verified without real-host evidence.

### Key Entities

- **App network**: the private network(s) an app's services share; the default one is the attachment point for platform channels.
- **Platform attachment**: a platform service connected to one app's default network, with the reason (routing, contract channel, directory channel, identity channel). Desired attachments are derived from deployments; actual ones are observed.
- **Isolation mode**: host-wide `enforce` (default) or `legacy` (rollback).
- **Elevated grant**: type (`privileged`, `allow-privilege-escalation`), service, reason, consenting principal, time, release. A **legacy elevated grant** additionally names the release it was migrated for.
- **Grant delta**: for an upgrade — carried, added, removed grants, each with its host impact.
- **Consent history entry**: action, grant reference, privilege kind, principal, release, time. Append-only.
- **Browser session**: digest of the opaque value, principal, created, last used, client description, idle and absolute expiry.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: From an ordinary app's container, 100% of direct connection attempts to other apps' services, the platform API, the dashboard backend, the identity provider and its database fail, while 100% of those apps remain reachable through their public addresses (Docker-gated test; recorded as a blocker until it runs on a real host).
- **SC-002**: A forward-auth app reached by a sibling app still demands sign-in in 100% of attempts; there is no path from one app to another that skips the reverse proxy.
- **SC-003**: On an upgraded host with N installed apps, after migration 100% of apps answer at their previous address with their previous data, and 0 apps remain attached to the shared network (unless the rollback setting is on).
- **SC-004**: A recreated reverse proxy has every route restored within 60 seconds without operator action.
- **SC-005**: 0 privileged or privilege-escalated services start without a declaration and a recorded consent or legacy grant.
- **SC-006**: 0 upgrades change a deployment's privileges without a recorded consent, decline, carry-over or drop; every grant change on every deployment is present in its consent history.
- **SC-007**: 0 secret values are returned to a non-admin principal across the full read-endpoint sweep, the log reads and the unauthenticated endpoints.
- **SC-008**: A revoked, signed-out, expired or pre-feature cookie is rejected on 100% of subsequent requests; the admin key never appears in a cookie.
- **SC-009**: Command-line and SDK callers using header credentials, and SSO dashboard users, need no change in behaviour or configuration.

## Assumptions

- Single host, single trusted operator, beta scope (plan of record). No hostile multi-tenancy.
- The reverse proxy keeps its fixed container name; the platform can attach and detach containers to networks through the container engine it already controls.
- The platform's shared network keeps its name and keeps the platform services on it, so a platform downgrade remains a working rollback.
- Contract credentials stay scoped to contract endpoints (existing behaviour) — the contract channel exposes the platform API host to a provider, not new authority.
- The OIDC dashboard flow (bearer tokens in the browser) is unchanged; moving its token storage is out of scope.
- Sessions are stored in the platform's own configuration state on its data volume (owner-only file permissions), which survives restarts; an unreadable store fails closed.
- Docker, a disposable VM and a tailnet are unavailable in the authoring environment; real-host tests are written and gated, and recorded as blockers.

## Dependencies

- **Spec 011** (base branch): readiness ledger and gates.
- **Spec 013** (artifact trust): none required; the privilege declaration is a manifest field that 013's signing covers unchanged.
- **Spec 014** (safe lifecycle and recovery) — interfaces this spec needs from 014, relayed by the parent session:
  1. Pre-upgrade snapshot archives are written world-readable under the process umask (`snapshot-fs.ts`); 014 should create them `0600`. This spec does not edit that file.
  2. Encryption at rest of the environment record (`env.json`) needs 014's replacement-host recovery design (where the key lives and how it is restored); deferred until then.
  3. The grant-change restart (FR-034) and migration restart (FR-009) are ordinary queued jobs and use 014's job locks unchanged.
- **Interfaces this spec provides**: a stable accessor for the environment record's path (014 keeps the current path); the deployment's held grants, legacy grants and consent history on the deployment record (014's restore/DR must carry them); the platform-attachment reconciler entry point for any future platform service that needs app reach.
- **Spec 015**: none; the manifest privilege fields are additive and independent of `minHolaVersion`.
- **Spec 002 (MCP, draft)** plans a shared MCP network across apps, which conflicts with FR-001; it must use a declared channel instead. Recorded, not resolved here.
- **try-hola/apps**: manifest schema + Gitea and Running Man declarations (FR-027) ship first.

## Deferred (tracked, not in this feature)

- Encryption at rest of the environment record, designed with spec 014's disaster recovery.
- Safer alternatives to privileged container-in-container (rootless or sandboxed runtimes) for Gitea's runner and Running Man.
- #478 item 3: identity records describe the attempted (not running) release and omit provides/grants.
- Snapshot archive permissions (`0600`) — spec 014's file.
- Path-scoped contract channel (only contract endpoints reachable by providers at the network level) — today the channel reaches the API host and the contract credential is what limits it.
