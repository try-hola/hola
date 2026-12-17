# Research: Application Isolation, Privilege Grants and Credential Boundaries

All anchors verified at `8cdfa7e` (base `011-launch-baseline-qualification`) by a read-only Explore pass and re-read while planning. Line numbers drift; symbols are authoritative.

## Decision 1 — Routing design: per-app networks, reverse proxy as the only always-attached member

**Decision**: Every app keeps the private network(s) it already gets (`app-<id>`, `app-<id>_<key>` — the #622 names from `isolateProjectNetworks`). App containers never join the shared `hola` network. The ingress service carries the routing alias `<deploymentId>` on the app's **default** network (`attachRoutingAlias`, replacing `attachToHolaNetwork` in `enforce` mode). A server-side **platform-attachment reconciler** (`platform-attachments.ts`) runs `docker network connect <app default network> traefik` for every deployment with a Traefik route, and connects other platform containers only through declared channels (Decision 2). Traefik's dynamic config is unchanged (`http://<deploymentId>:<port>`), because Traefik resolves the alias on the app network it is attached to.

**Rationale**:
- Traefik uses the file provider only (`docker-compose.yml:48-52`), so it reaches an app only through network membership; there is no label-driven discovery to change.
- No new container, no new code in the request path, no extra network per app (the default network already exists — address-pool neutral, #480 "Known blockers").
- One crossing point (Traefik) keeps forward-auth on every cross-app path: a sibling that wants another app must go through `https://<app>.<domain>`, where `strip-identity` and forward-auth apply. This closes the `X-authentik-*` spoofing bypass for all 13 forward-auth apps without per-app work.

**Alternatives considered**:
- **Scoped per-app proxy sidecars on a shared edge network** (#480 option "scoped proxies"): a platform-owned forwarder per app sits on `hola` and on the app network, forwarding only to the ingress port. Rejected: one extra container per app (pull, memory, lifecycle), a new forwarding component in every request, and the sidecars still share a network with each other and with the platform — the isolation would rest on sidecar code being correct rather than on network membership.
- **Single shared network + host firewall rules (iptables/nftables between containers)**: rejected — outside Docker's model, silently undone by Docker's own rule management, and untestable without root on the host.
- **One network per app shared by Traefik AND all platform services**: rejected — re-creates ambient reach to the API and the identity provider.
- **Traefik internal entrypoint path-scoped to `/api/contracts/*` as the contract channel** (a scoped proxy for providers only): attractive (providers could not even reach non-contract API paths), but needs a new Traefik entrypoint + compose change + core routes, and the contract token already closes every non-contract route (`authorizeRequest`). Deferred as a hardening follow-up (tracked issue).

## Decision 2 — Declared channels for platform reach

**Decision**: The reconciler's desired-attachment table (pure function `desiredAttachments`) is:

| Platform container | Attached to an app's default network when | Why |
|---|---|---|
| `traefik` | the deployment has a Traefik route (`hasTraefikRoute`) | ingress |
| `hola-server` | the active release holds a brokered-contract grant that mints a contract token (`mintContractEnv` non-empty) | contract channel (backup@1/restore@1 broker, ADR 0004 §6) |
| `authentik-ldap` | active release `auth.mode === 'native-ldap'` and SSO enabled | directory channel |
| `authentik-server` | active release `auth.mode === 'native-oidc'` and `HOLA_AUTHENTIK_PUBLIC_URL` unset (issuer falls back to the internal URL, `provisioner.ts` `issuerBase`) | OIDC back-channel |

Container names are configurable for the dev overlay (`HOLA_TRAEFIK_CONTAINER`, `HOLA_SERVER_CONTAINER`, `HOLA_AUTHENTIK_LDAP_CONTAINER`, `HOLA_AUTHENTIK_SERVER_CONTAINER`; defaults are the production `container_name`s). Attachments use the container's own name as the DNS name — no extra alias is needed (`hola-server`, `authentik-ldap`, `authentik-server` are their `container_name`s), so `HOLA_API_URL=http://hola-server:3001` and the LDAP host `authentik-ldap` keep working unchanged.

Contract providers' non-ingress services are put on the app's `default` network (`ensureServicesOnDefault`, replacing `attachContractServicesToHolaNetwork` in `enforce` mode), so every service holding the token can reach the attached server — the #509 invariant ("the set trusted with a token and the set able to use it are the same set") is kept. `hola-docker-proxy` stays skipped.

**Rationale**: Each channel is derived from something the operator already decided (consent → token; auth mode → provisioned bind account / client), so no new consent step is introduced and no app gets a channel by self-declaration.

## Decision 3 — Identity database on an internal network

**Decision**: `packages/compose/docker-compose.yml` declares `hola-identity` (`internal: true`); `authentik-postgres` is on it ONLY; `authentik-server` and `authentik-worker` are on `default` (`hola`) and `hola-identity`. Takes effect on `hola update` (install.sh re-runs `compose up`). Rollback: the previous compose puts it back on `hola`.

## Decision 4 — Validator closes the escape hatches

**Decision**: `compose-validate.ts` refuses (error) a top-level network with `external` truthy (`NETWORK_EXTERNAL_NOT_ALLOWED`), with a `name:` (`NETWORK_NAME_NOT_ALLOWED`), and `network_mode: bridge` (`NETWORK_MODE_NOT_ALLOWED`, joining the existing host/container refusal). Measured: no catalog app uses any of them (`try-hola/apps` `src/*/src/compose.yaml`; the only `name: hola` hit is inside an omnigraph heredoc). `networkNotRenamedReason` keeps its `external`/`name` branches for already-installed records.

## Decision 5 — Migration and rollback

**Decision**:
- Isolation mode `HOLA_APP_NETWORK_ISOLATION` = `enforce` (default) | `legacy`; any other value resolves to `enforce` with a warning (fail closed, like `HOLA_SIGNATURE_POLICY`).
- At the first `ensureLoaded` after start-up (after rehydration and routing reconcile), in `enforce` mode, for every deployment whose lifecycle is `active`: if `containersOnNetwork('hola')` lists a container of project `hola-<id>`, enqueue `executeAction(id, { action: 'restart' })` and log `Moving <id> off the shared network (network isolation, spec 012)`. The restart re-materializes without `hola`; Compose recreates the services whose networks changed. Per-deployment job locks (spec 014's area, unchanged) serialize it. If Docker cannot be asked, nothing is enqueued and a warning names the cause (the next restart migrates).
- The reconciler also runs: after every successful `composeUp` in `runLifecycleJob` (deploy/start/rollback/restart), at start-up (`reconcileAll`), and every 60 s (`HOLA_PLATFORM_ATTACH_INTERVAL_MS`). Before every `composeDown` (stop/delete/data-aware rollback/teardown) it detaches all platform containers from that app's networks (`detachAll`), because Docker refuses to remove a network with active endpoints.
- `legacy` mode: `materializeCompose` takes the pre-feature path (`attachToHolaNetwork` + `attachContractServicesToHolaNetwork`); the reconciler only detaches before `down`. Surfaced in `GET /api/system/status` (`networkIsolation.mode`), the deployment detail, and a start-up warning.
- Platform downgrade: the previous server re-adds `hola` on the next `up`; Traefik is still on `hola`, so routes resolve.

**Rationale**: Automatic migration is the only option that does not leave existing installs exposed indefinitely; a restart never touches data or the routing map (FR-012).

## Decision 6 — Name collisions under multi-network Traefik

**Decision**: Keep the routing alias `= deploymentId`. `assertHolaNetworkNamesAvailable` already refuses a new install whose names equal another deployment's id or a platform alias (`hola-network-names.ts`). Docker answers a name from the first network in lexical order of network name (#622, pinned by `hola-network-aliases.it.ts`); every app network sorts before `hola`, so an app container named `authentik-server` could shadow the platform one for Traefik — hence (a) the validator's `PLATFORM_HOLA_ALIASES` reservation (service names, `container_name`, aliases) stays, and (b) the reconciler refuses to attach a platform container to an app network on which a container's name equals a platform name or that carries a container from a foreign compose project (`PLATFORM_ATTACH_REFUSED`, logged to the deployment and the job), FR-014.

## Decision 7 — Privileged services as declared, consented, per-service grants

**Decision**:
- `ElevatedPermissionType` gains `'privileged'`; `ElevatedPermission` gains `services?: string[]` (required non-empty for `privileged`; defaults to `[ingressService]` for `allow-privilege-escalation`). Grant id = `<type>:<service>` (e.g. `privileged:gitea-runner`).
- `ELEVATED_IMPACT: Record<ElevatedPermissionType, string>` in `@hola/shared` is the single host-impact text (draft response, wizard, CLI).
- Validator: `validateComposeDocument(..., { declaredPrivilegedServices })`; `privileged: true` on a service not in that set → error `PRIVILEGED_UNDECLARED` (replaces the `PRIVILEGED_SERVICE` warning). Callers that validate a bundle pass the manifest's declaration; a caller with no manifest passes none (refused — fail closed).
- `CreateDeploymentFromDraftRequest.elevatedConsents?: string[]` and `PromoteDeploymentRequest.elevatedConsents/declinedElevated`. Missing consent → 409 `ELEVATED_CONSENT_REQUIRED` with `{ grants: [{ id, type, service, reason, impact }] }`. Recorded as `grantedElevated: ElevatedGrantRecord[]`.
- Deploy-time gate `assertElevatedGranted` (new `elevated-grants.ts`) runs in `materializeCompose` after `applyPlatformDefaults` and before the file is written: every service with `privileged` truthy, and every service whose `no-new-privileges` was dropped, must be in `heldElevated(deployment)` (= consented ∪ legacy-for-current-release). Otherwise `ServiceError` with `code: 'ELEVATED_GRANT_MISSING'` — the job fails before `composePull`, nothing is created. `allowPrivilegeEscalationServices` is computed from held grants, no longer from declaration alone.
- Legacy: one-shot `migrateLegacyElevatedGrants`, fenced by `config/legacy-elevated-migration.json` written FIRST (F06 order), stamps every pre-existing deployment whose active release's compose runs privileged services or whose manifest declares escalation with `legacyElevated: { releaseId, grants: [{type, service}] }`. Applies only while `currentReleaseId === legacyElevated.releaseId` (decays on promote, FR-026).
- Catalog order: `try-hola/apps` ships the schema + gitea/running-man declarations first (patch bumps); a server enforcing FR-021 refuses a NEW install of an undeclared older bundle with a message naming the fix; existing installs are legacy-stamped.

**Alternatives**: Declaration-only (#522's original sketch) — rejected: the clarification chose consent, consistent with provider grants (#496). Refusing privileged outright — rejected: makes two shipped apps uninstallable; safer runtimes (rootless dind/sysbox) are a tracked follow-up.

## Decision 8 — Grant lifecycle (delta, revoke, grant, history)

**Decision**: New pure module `grant-lifecycle.ts`:
- `computeGrantDelta({ activeDeclared, targetDeclared, held })` over a unified grant id space: contract refs (`backup@1`), elevated ids (`privileged:svc`), and the legacy id `legacy:apps-data`. `carried = targetDeclared ∩ held`; `added = (targetDeclared − activeDeclared − held)` plus, when `legacy:apps-data` is held and the target declares a contract whose kind is `apps-data`, that contract (FR-033); `removed = held − targetDeclared` (legacy ids are removed when the target no longer declares the legacy capability).
- `promote` refuses (409 `GRANT_CONSENT_REQUIRED`, details `{ code, contracts, elevated, delta }`) when any `added` id is neither in `grants`/`elevatedConsents` nor in `declinedGrants`/`declinedElevated`. On success it rewrites `grantedContracts`, `grantedPrivileges` (carried kinds kept as recorded; new ones from `grantKindsFor`), `grantedElevated`, clears converted/declined legacy stamps, and appends history — all persisted BEFORE `promoteRelease`/job enqueue.
- `revokeGrant(id, grantId)` / `addGrants(id, { grants, elevatedConsents })` mutate the record, append history, persist, then `executeAction(id, 'restart')` when the deployment is active (returns `jobId`). `addGrants` refuses ids the active release does not declare.
- History: `grantHistory: GrantHistoryEntry[]` on `metadata.json`, append-only; returned as `grantHistory` on the deployment detail (not inside `contracts`, whose shape existing clients compare exactly).
- Capability: new `manage:grants` (held by `*`/admin only) for the two mutation routes; reads stay open to read-only principals.

## Decision 9 — Sessions

**Decision**: `SessionService` Real/Mock pair (`services/auth/session-store.ts`). Real persists `config/sessions.json` (0600, atomic write) on the data volume — the same state directory as `admin-api-key` — and **fails closed**: an unreadable/corrupt file means no sessions (cookie auth 401), never "all allowed" (unlike `JsonRecordStore`, which fails open). Records: `{ idHash (sha256 hex), principalId, keyFingerprint, createdAt, lastSeenAt, userAgent }`. Id = 32 random bytes base64url (256 bits). Idle 12 h, absolute 30 d (`HOLA_SESSION_IDLE_SECONDS`, `HOLA_SESSION_MAX_SECONDS`). `keyFingerprint` = sha256 of the admin key at creation; a session whose fingerprint differs from the current admin key is invalid → rotating `HOLA_API_KEY` (or the generated key file) revokes all sessions with no endpoint needed.
- Login (`POST /api/auth/login`) compares against the admin key only (constant-time), refuses contract tokens/OIDC tokens; per-client (X-Forwarded-For first hop, else remote address) rate limit 10 failures / 5 min → 429 with `Retry-After`.
- `resolveCredential` unchanged in shape (`source: 'cookie'`), but the auth middleware resolves a cookie credential through `SessionService.resolve` instead of `auth.authenticate`. A cookie never reaches `authenticate()`, so a raw-key cookie is never accepted (FR-043).
- Logout deletes the session (by cookie). `GET /api/auth/sessions` (list, no ids), `DELETE /api/auth/sessions` (revoke all), `DELETE /api/auth/sessions/:id` (by public id = first 12 hex of idHash) — capability `manage:users`.
- **Rejected**: SQLite table — would add a migration to `RealDatabaseService` (ad-hoc migration list) and couple auth to the DB service's lifecycle; a 0600 JSON file is the established pattern for platform secrets on this host.

## Decision 10 — Log redaction and the read sweep

**Decision**: `lib/secret-redaction.ts` `redactKnownSecrets(text, values)` replaces every occurrence of each value (length ≥ 8, longest first) with `[REDACTED]`. `DeploymentService.knownSecretValues(id)` returns the secret app env values (`readActiveAppEnv` entries flagged secret), the persisted provisioned auth env values (client secret, LDAP bind password), and the current contract token if known. Applied in `server.ts` to `GET /api/deployments/:id/logs`, `/logs/stream`, `GET /api/jobs/:id/logs`, `/logs/stream` when `!canReadSecrets(req)`. Job → deployment mapping via the job's `deploymentId`.
The read sweep (`secret-read-sweep.test.ts`) enumerates every `GET` in `@hola/shared/docs` `API_ENDPOINTS`, substitutes fixture ids, calls the real request handler as a read-only principal against a deployment seeded with marker secrets, and fails if any marker appears.

## Decision 11 — `env.json` and #478/#438

**Decision**: Keep `<HOLA_APPS_BIND_ROOT>/.hola/<id>/env.json` (outside every `${HOLA_APP_DATA}` mount since #479). Add a regression test over install → upgrade → rollback → restore paths asserting no `env.json` under any app data root. The path does not move, so no new accessor is added: spec 014 keeps using the existing `ENV_RECORD_FILE` layout in `deployment.ts` and `RealDraftService`'s env-record path (amended during implementation). Encryption at rest deferred (needs 014's DR key custody). #478 item 3 deferred. #438: F08 already rebuilds `/containers/json` (`redactContainerListEntry`), inspect and events through allowlists (tests: `docker-proxy.test.ts` "redactContainerList…", "redactEventStream…"); this spec documents in ADR 0004's container-logs section and `docs/ARCHITECTURE.md` that collectors must discover by container id/labels via the proxy, and that address-based discovery (Alloy `discovery.docker` IP targets, Promtail `docker_sd_configs`) is unsupported by design → `Closes #438`.

## Decision 12 — Governance

**Decision**: ADR 0008 "App network isolation" (Status: Proposed — awaiting owner ratification; *ratified 2026-12-17*) records Decisions 1–6; `specs/012-app-isolation-grants/constitution-amendment.md` holds the proposed Principle I text (version 2.1.0 → 2.2.0 proposed), not applied to `.specify/memory/constitution.md`. ADR 0004 §5 gets a dated note pointing at ADR 0008. `docs/HOLA_PRD.md` isolation claims corrected; `packages/release/src/baseline/features.ts` #622 label corrected to "Per-app network names (no cross-app DNS alias collision)" (the committed `docs/release/baseline.json` is 011's dated measurement and is not regenerated here — it needs network access to the catalog and GitHub).

## Deferred work (each becomes a GitHub issue)

| # | Item | Why deferred |
|---|---|---|
| D1 (hola#656) | Encrypt `env.json` at rest | needs spec 014's replacement-host key custody |
| D2 (hola#657) | Safer runtimes for gitea runner / running-man (rootless dind, sysbox) | catalog + runtime research |
| D3 (hola#658) | #478 item 3 (records describe attempted release; grants absent) | identity-record format change, spec 006 area |
| D4 (hola#659) | Snapshot archives `0600` | `snapshot-fs.ts` is spec 014's file |
| D5 (hola#660) | Path-scoped contract channel via a Traefik internal entrypoint | hardening beyond the token boundary |
| D6 (hola#661) | Spec 002 MCP shared network must become a declared channel | spec 002 still draft |
| D7 (hola#662) | Dashboard grants panel (revoke / grant / history) and sessions page | API, SDK and CLI ship them; the browser surface is UI-only work, deferred to keep this PR reviewable (FR-037 browser half) |
| D8 (hola#663) | Response-body secret sweep over every GET as a read-only principal | the authorization sweep and the F03 `read:secrets` tests cover the known surfaces; a generic seeded-marker harness over every route is a test-infrastructure task |
