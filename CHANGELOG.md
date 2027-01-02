# Changelog

All notable changes to Hola are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions are the `cli-v*` release
tags ([release policy](docs/release/POLICY.md), proposed). Full notes for every tag are on
the [releases page](https://github.com/try-hola/hola/releases).

## Unreleased

### Fixed

- **A settled MCP OAuth setup no longer rewrites Authentik on every start** (MCP is not shipped
  yet). Authentik returns a provider's `property_mappings` and `jwt_federation_providers` in no
  fixed order, and Hola compared them in order, so the same mappings in another order counted
  as drift and the MCP provider was patched again. These lists are now compared as sets: an
  extra or a missing entry is still drift. Hola also read the audience mapping's scope name from
  Authentik's general mapping list, which does not include it, so the mapping was rewritten on
  every run; it now reads the mapping itself before comparing (this PR).

## 0.11.0-rc.29 (`cli-v0.11.0-rc.29`), 2027-01-01

### Added

- **`hola update` can step Authentik through each release line** (#862). Authentik cannot skip
  a release line, so `install.sh` now runs `scripts/authentik-upgrade.sh` before it starts the
  stack. When a release moves the Authentik pin forward by more than a patch, the script backs
  up the Authentik database and volumes (also with `--no-backup`), stops Authentik, its LDAP
  outpost and hola-server, and runs each release line in between until the database is on the
  pinned one. The steps come from `authentik-upgrade-path.json` in the compose bundle, and the
  plan is read from the database each time, so a re-run after a failed step resumes where it
  stopped. `hola update` shows the plan and, at a terminal, asks before going on (`--yes` skips
  the question); it also saves the outgoing compose bundle on every update, as a rollback point.
  See [OPERATIONS.md](docs/OPERATIONS.md#upgrading-authentik-release-line-stepping) and
  [DISASTER_RECOVERY.md](docs/DISASTER_RECOVERY.md#rolling-back-a-failed-authentik-upgrade)
  (#913).
- **A CI job walks a seeded Authentik through every upgrade step** (#862). The new, non-required
  `Authentik upgrade` workflow starts Authentik 2025.10.4 from the Compose file, seeds users, a
  group, an OAuth2, a forward-auth and an LDAP application, the recovery flow, the provisioner's
  role and group and an uploaded file, and runs `scripts/authentik-upgrade.sh` to 2026.11.1. It
  then checks that everything keeps its identifiers, that a user still signs in to the
  pre-existing OAuth2 provider with an authorization code and PKCE, that the provisioner's token
  and the LDAP outpost still work, and that the file is under `/data/media`. It also restores the
  pre-upgrade backup with the commands in
  [DISASTER_RECOVERY.md](docs/DISASTER_RECOVERY.md#rolling-back-a-failed-authentik-upgrade), and
  resumes a walk whose step was killed mid-migration (#917).

### Changed

- **The bundled Authentik is now 2026.11.1** (#862). Releases up to 0.11.0-rc.28 ran
  Authentik 2025.10, which upstream no longer supports. The first `hola update` to this
  release steps the Authentik database through 2025.12.6, 2026.2.7, 2026.5.10 and 2026.8.7
  to 2026.11.1, one release line at a time. That means about 2 GB of image downloads and
  roughly 10 to 25 minutes without single sign-on on a small host. The Compose file now mounts
  `authentik-media` at `/data/media`, where Authentik has kept its files since 2025.12 (the
  volume keeps its name, so backups are unchanged). It also passes `HOLA_AUTHENTIK_PUBLIC_URL`
  to Authentik as its Base URL, which 2026.11 requires, and gives the server and worker
  `shm_size: 512mb`. Hola now creates its OAuth2 providers with the authorization-code and
  refresh-token grant types, which Authentik 2026.5 and later check on every sign-in, and adds
  them to an existing Hola provider that lacks them. With MCP OAuth enabled, Hola also creates
  a confidential Authentik provider `hola-mcp-introspection`, with no application, that the MCP
  provider federates with: from 2025.12 Authentik answers token introspection from the public
  MCP client with "inactive" for every token, which would refuse every MCP access token.
  The auth adapter's `config.json` names it as `introspectionClientId`. Hola also reads every
  page of Authentik's lists where it scans them (the default page size fell from 100 to 20), so
  the OpenID scope mappings are attached to the providers it creates again, and an existing
  app's provider, outpost or group binding is still found on an install with more than 20 of
  them (the OAuth2 provider lookup also used a name filter that list does not have). It also no
  longer reports the `redirect_uri_type` Authentik 2026 adds to redirect URIs as MCP provider drift.
  Dependabot proposes the Authentik server
  and LDAP outpost together. Changing `HOLA_AUTHENTIK_DOMAIN` later also needs the Base URL
  changed in the Authentik admin interface. See
  [OPERATIONS.md](docs/OPERATIONS.md#upgrading-authentik-release-line-stepping) (#916).
- **Hola's Authentik provisioner account gets its permissions through a role** (#912). The
  role `hola-provisioner` holds the permission set, the group `hola-provisioner` carries the
  role, and the account is a member of the group. Hola sets this up on every start with the
  admin bootstrap token. Authentik 2025.12 removed the direct grants earlier releases used,
  and this works on the current Authentik 2025.10 and on later releases. The account no
  longer holds `assign_user_permissions`, a permission Authentik 2026.2 removed, so it can no
  longer grant any permission. With `HOLA_AUTHENTIK_RECONCILE_PINNED=1`, the account behind a
  pinned token is added to the group instead of being granted the set directly.
- LDAP bind accounts search the directory through the group `hola-ldap-bind`, which carries
  the role `hola-ldap-search`. If a new LDAP app's bind account cannot be added to the group,
  its deploy now fails with an error that names the group. Before, Hola only logged a warning
  and the app could bind but not search. Bind accounts made by earlier releases are added to
  the group at start.
- Existing installs keep the permissions earlier releases assigned directly (after the
  Authentik 2025.12 upgrade, the `ak-migrated-role--user-<pk>` roles); Hola leaves them in
  place. See [OPERATIONS.md](docs/OPERATIONS.md#upgrade-note-hola-may-add-permissions-to-its-own-authentik-provisioner-account).

### Fixed

- **Apps that sign in over LDAP can bind again** (#862). Hola gave its LDAP provider the
  implicit-consent authorization flow as its bind flow. The LDAP outpost runs that flow for every
  bind, without a signed-in user, and Authentik refuses an authorization flow to such a request
  ("Flow does not apply to current user."), so every bind answered "invalid credentials" (result
  code 49). The provider now binds through `default-authentication-flow`. On start-up, Hola moves
  an existing provider that still has the implicit-consent flow onto it, and leaves a bind flow an
  operator chose alone (#918).
- **An app's first start after a server restart no longer fails on a slow Authentik
  permission write.** The first Authentik call after a restart sets up the provisioner's
  token, and that set-up assigned the whole permission set again each time. Authentik applies
  such a write one permission at a time, and on a real host it ran past the 5-second bound on
  all four attempts, so the recovery start that made the call failed. Hola now reads what the
  role already holds and assigns only what is missing, so a start after the first writes
  nothing. A permission write has its own bound, `HOLA_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS`
  (default 60000), and one that runs past it is not repeated. See
  [OPERATIONS.md](docs/OPERATIONS.md#when-authentik-is-slow-or-restarting). `bin/vm-qualify
  --phase mcp` now keeps the `authentik-server`, `authentik-worker` and `hola-server` logs
  around a failed case, redacted, and lists them in the report (#919).

## 0.11.0-rc.28 (`cli-v0.11.0-rc.28`), 2027-01-01

### Changed

- **The Docker CLI, the Compose plugin and the platform images are pinned** (#891): the server
  image installs exact versions of `docker-ce-cli` (29.10.2) and `docker-compose-plugin` (5.8.1),
  the ones 0.11.0-rc.27 was built with, and the Compose stack names Traefik, Postgres and the
  Authentik server and LDAP outpost by tag and digest. A newer build under the same tag now
  arrives only with a release that updates the digest (#900).
- **The dashboard loads in smaller pieces** (#893): each page's code is now fetched when you first
  open it, and shared libraries are cached separately. The first load downloads about 449 kB of
  JavaScript instead of 832 kB (136 kB instead of 231 kB compressed). If a page can't be loaded,
  for example because Hola was updated while the tab was open, the page area offers a reload and
  the navigation stays usable. The web build now fails if the JavaScript outgrows a size budget
  (#897).
- Browser sessions are read from memory (#894): the server reads `config/sessions.json` once and
  no longer reads it on every request that carries a session cookie. Each change is still written
  to the file atomically, so sessions, revocations and expiry behave as before across restarts. The
  bundle cache can now be walked, cleaned and touched without blocking the server (#903).
- Fewer repeated reads behind the dashboard (#895): the summary and the jobs list look deployment
  names up directly instead of building the full deployment list with update checks. A
  deployment's detail read asks Docker for its containers' state at most once every 2.5 seconds,
  and asks again at once after any lifecycle job on it ends (#903).
- App Compose validation now accepts only the service, lifecycle-hook and network keys Hola
  supports, instead of refusing a fixed list ([#887](https://github.com/try-hola/hola/issues/887)).
  Any other key is an error that names it, so keys added to Compose later are refused until
  they are reviewed. Lifecycle hooks may set only `command`, `working_dir` and `environment`
  (not `privileged` or `user`). Networks must use the `bridge` driver, with only the
  `enable_icc`, `enable_ip_masquerade` and `mtu` driver options. Every key used by the current
  catalog apps is still accepted (#902).

- The README shows the Hola logo (#907), and the API explorer's OpenAPI contact points to the
  project's issue tracker; example hosts in docs and test helpers use the `192.0.2.0/24`
  documentation range (#910).
- Two tests that raced under CI load now wait for what they assert: the credential read of the
  experimental Tailscale ingress setting (#881), and the gateway restart in SC-007 of MCP
  aggregation, which is not shipped yet (#883).

### Fixed

- **An isolation notice is no longer left on a running app** (#886): when an app still on the
  shared network is queued for the restart that moves it to its own network, the notice is
  recorded before the restart is queued, so a restart that finishes quickly clears it instead
  of the notice being written back after it.
- **HTTP metrics keep a bounded number of series** (#888): `http_requests` and
  `http_request_duration` are labelled by the matched route pattern, with one `unmatched` bucket
  for every other path, and by a known HTTP method or `OTHER`. The metric names are unchanged.
  The process-memory sampler no longer keeps the process alive and is stopped on shutdown
  (#906).
- **The server caps request bodies** (#889): 16 MiB server-wide, and 1 MiB for every route
  except draft file uploads and a restore provider's index, which keep the 16 MiB cap. A larger
  body is refused with 413 before it is read. The sign-in route checks its failed-login throttle
  before reading the request body (#906).
- **Production hardening** (#890): Bun's development mode is on only with
  `NODE_ENV=development`; `/docs/migration` escapes its `from` and `to` values; the Phase 0
  `/api/phase0/features` and `/api/phase0/services` routes are removed; `/api/me` returns the
  signed-in principal, the same as `/api/auth/me`, instead of an identity read from `x-user-*`
  headers; and with `HOLA_USE_AUTH=false` CORS allows only the dashboard's own origins
  (`HOLA_DOMAIN`, `HOLA_TRUSTED_ORIGINS` and the request's host) instead of `*` (#906).
- **System status is cheaper** (#892): the ORAS and Compose versions are read once per process,
  and disk, memory, Docker and Authentik readings are reused for 5 seconds; disk and memory are
  read without starting a process. Every subscriber to `/api/system/status/stream` shares one
  monitoring loop, which stops when the last one leaves. `GET /api/system/status` answers a caller
  that is not signed in with `{ "ok": true }` only, and runs no probe for it (#906).
- **App bind sources are checked on disk before every start**: before the server starts or
  restarts an app's containers (install, start, restart, boot heal, restore, update and
  rollback), each bind source inside the app's data root is resolved on the filesystem, and the
  start is refused with a clear error if any part of the path is a symbolic link or the real path
  leaves the data root. Sources that don't exist yet and the platform's granted mounts are
  unaffected. The server's own writes into an app's data root (`.hola/instance.json` and the
  OIDC credentials file) no longer follow a symbolic link there (#901).
- **Bundles are pulled by the digest that gets verified**: the server resolves a bundle's tag
  once, pulls `<repository>@sha256:…`, and checks the signature and attestations of that same
  digest. Verification records now live in a server-owned store in the bundle cache
  (`cache/bundles/@verification/`) instead of inside each bundle directory; records an earlier
  version left there are ignored, so cached bundles are pulled and verified again once the
  registry is reachable. A bundle that contains one of the old record file names is refused with
  `INVALID_BUNDLE_LAYOUT` (#898).
- App bundles must use published images; a Compose `build:` in an app is refused (#896). The
  compose validator reports `BUILD_NOT_ALLOWED` on any app service that sets `build`, the deploy
  refuses a resolved configuration that still has one, and every app `compose up` runs with
  `--no-build`.
- An app's bind sources may not be nested: the compose validator reports `NESTED_BIND_SOURCE`
  when one bind source lies inside another, in the same service or across the
  app's services, naming both mounts. Sources are compared after normalisation, so
  `${HOLA_APP_DATA}/data/a` and `${HOLA_APP_DATA}/data/ab` are siblings; two mounts of the same
  source stay allowed. This is a containment hardening for restarts that Docker performs on its
  own, which the server's on-disk check does not see. The `app-registry` feed is now also written
  to `${HOLA_APP_DATA}/app-registry/registry.json`, so a bundle can mount the feed without its
  whole data root. Homepage 1.4.5 and Immich 2.1.7 in the catalog no longer nest (#908).

## 0.11.0-rc.27 (`cli-v0.11.0-rc.27`), 2026-12-31

### Added

- **The ¡Hola! logo and brand palette in the dashboard** (#877, #878): the wordmark is in the
  sidebar and above the sign-in card, with a real favicon and home-screen icon. Both themes use
  the brand palette: espresso and parchment surfaces, butter yellow for primary actions, and
  turquoise, ochre and brick red for status. Text meets WCAG AA contrast in both themes. The
  error page now follows the theme too.

### Changed

- The public-beta release notes list a known limitation (#864): sign-in is not restricted by
  group yet, so don't create Authentik accounts for anyone you don't want to have operator
  access ([#156](https://github.com/try-hola/hola/issues/156)).
- Maintainers only (#863): Dependabot now watches the platform's Compose images, and the release
  ledger records the Authentik upgrade ([#862](https://github.com/try-hola/hola/issues/862)) as
  an open blocker for 0.11.0.
- Maintainer qualification harness only, nothing changes for users (#859, #860, #861, #880): the
  MCP qualification was re-frozen on rc.26; `mcp-isolation-roundtrip` records hola-server's Docker
  Compose version; and after each server restart the harness now waits for every installed app,
  not only its fixtures, to settle. Its failure snapshots record every app's containers, jobs,
  status and scrubbed log lines. The two rc.26 real-host runs are recorded (both NOT QUALIFIED).

### Fixed

- **An app whose isolation-migration restart was cut short now comes back** (#879): switching
  `HOLA_NETWORK_ISOLATION` restarts the server, which then restarts each app on the wrong side
  of the mode. Switching twice within seconds could interrupt the slowest app's restart, which
  left it recorded `error` and down until an operator started it. Hola now queues that restart
  again, once, and says so in the app's log. If it cannot be queued, the log names
  `hola start <id>`. A restart the operator started is still left to the operator.

## 0.11.0-rc.26 (`cli-v0.11.0-rc.26`), 2026-12-31

### Changed

- Maintainer qualification harness only, nothing changes for users (#856): the MCP
  qualification is re-frozen on rc.25, the first build with the #848 and #849 fixes, for the
  next real-host run.

### Fixed

- **An app an interrupted recreate left down now comes back on the first start** (#857,
  [#854](https://github.com/try-hola/hola/issues/854)): after a restart cut short by a server
  switch, the first `compose up` can exit 0 with nothing running (Docker Compose v5.7.1 does).
  The restart, start, deploy or rollback then failed, and so did the isolation migration's
  restart under `enforce` (the rc.25 qualification run), so the app stayed down until an
  operator started it again.
  - When a job's `up` succeeds but the app's containers do not run, or a restart's
    services that ran before it do not, Hola now runs the same `up` once more and checks
    again. It checks right after the `up`, so the app's auth setup and private ingress are
    wired to the started app. The app's log has a warning naming the reason.
  - The job fails, with the same message as before, only if the app still does not run. A
    failed `up` is not run again, the second `up` runs at most once per job, and a job
    cancelled meanwhile (a force-delete cancels it) does not run it. See
    [OPERATIONS.md](docs/OPERATIONS.md#restart-recovery).
- Maintainer qualification harness only (#857,
  [#854](https://github.com/try-hola/hola/issues/854)): `mcp-isolation-roundtrip` records the
  host's Docker Compose version (`composeVersion`) in its detail, whether it passes or fails.

## 0.11.0-rc.25 (`cli-v0.11.0-rc.25`), 2026-12-30

### Changed

- **Release tooling, maintainers only** (#843): `candidate freeze --build-tag cli-vX.Y.Z-rc.N`
  freezes a candidate on a published pre-release of the chosen version, so the decision can
  reach GO before the stable tag, which publishes the release, is pushed. `candidate verify`
  then checks that the pre-release tag names the frozen commit and that its image tags resolve
  to the pinned digests, and a qualification report counts when it names that tag and the
  frozen commit. The committed decision is unchanged: NO-GO.
- Maintainer qualification harness only, nothing changes for users (#847, #850): the rc.24 MCP
  freeze and its NOT QUALIFIED real-host record (28 pass, 1 fail in `mcp-isolation-roundtrip`,
  which led to the two fixes below), and `bin/vm-qualify --phase mcp` now keeps the fixtures'
  containers, networks and recent jobs as evidence when that case fails.
- Development dependencies only (#846): the root `minimatch` override is raised to `^11.0.25`
  (GHSA-p9q2-3w37-w9wr). minimatch comes in only through eslint and typescript-eslint.

### Fixed

- **Network isolation now covers apps that are not running** (#851,
  [#848](https://github.com/try-hola/hola/issues/848)): under `enforce`, the start-up
  migration skipped every app that was not recorded `running`. So an app whose isolation
  restart had failed, for example on a slow Authentik, kept serving on the shared `hola`
  network, and nothing said so.
  - An app in `error` with containers running on `hola` is now restarted too, and a failed
    isolation restart is retried twice (60 s, then 120 s).
  - A stopped app is never started, but a container of it still running on `hola` is
    reported. Nor is an app whose stop failed: it is reported, not restarted.
  - Until the app is off `hola`, `hola show` prints `Isolation: NOT in force for this app`
    with the reason. The deployment carries `networkIsolation.notInForce`, and the app's log
    has a warning.
  - `legacy` mode is unchanged. See
    [OPERATIONS.md](docs/OPERATIONS.md#app-network-isolation-spec-012).
- **A restart cut short by a server switch is no longer reported completed while the app is
  down** (#851, [#849](https://github.com/try-hola/hola/issues/849)):
  - At start-up, the server waits for any stop Docker is still carrying out on an
    interrupted app before reconciling it. It waits at most the container's grace period
    plus 5 s, and the app's jobs wait too.
  - An interrupted restart, start, deploy, rollback or profile change that left nothing
    running reads `error`, not `stopped`.
  - A restart, start, deploy or rollback is completed only if the app's containers run
    afterwards. Compose can exit 0 with nothing running after an interrupted recreate.

## 0.11.0-rc.24 (`cli-v0.11.0-rc.24`), 2026-12-30

### Changed

- MCP (experimental): documented and pinned with tests the gateway's 2 MiB (2,097,152-byte)
  bound on an app's JSON answer. Larger answers get HTTP 500 with JSON-RPC -32603, streamed
  answers aren't bounded, and `tools/list` leaves out an app whose answer is over the bound
  (#844, [#816](https://github.com/try-hola/hola/issues/816)).
- **Disaster recovery runbook corrections** (#842,
  [#646](https://github.com/try-hola/hola/issues/646)): [DISASTER_RECOVERY.md](docs/DISASTER_RECOVERY.md)
  now gives one recovery order (restore `hola-data` before installing Backrest, which that
  restore would otherwise wipe), says to uninstall the stale Backrest record first, gives the
  commands for taking the copies, and fixes several commands (`hola bootstrap --host`, `sudo` to
  restore `acme.json`, the fixed `hola-mcp-*` volume names, `--ack restore-env-not-carried`).
  Restored apps come back under new deployment ids, and `vm-sso-check` proves only the admin's
  sign-in, so the runbook adds a manual sign-in as the seeded user. The drill itself has not
  been run.
- **MCP documentation** (#833, #836; MCP not shipped): docs/OPERATIONS.md says how the MCP rate
  limit refuses a request (a JSON-RPC error `-32003` with `retryAfterSeconds`, or an error result
  for a tool call; only a notification gets `429`), and docs/mcp-clients.md explains that the
  gateway joins an app's whole network, so only its configuration confines it to the consented
  endpoint.
- Maintainer qualification harness only, nothing changes for users (#832, #833, #834, #835,
  #840, #842): the rc.23 MCP freeze and its QUALIFIED real-host record, fixes to the MCP and
  recovery phases of `bin/vm-qualify`, and the recovery drill procedure.

### Fixed

- Dashboard: if the browser can't reach the server's sign-in settings, the login page now
  shows "Can't reach Hola, retrying…" with a Retry button, instead of switching to the admin-key
  form on OIDC installs (#837, [#814](https://github.com/try-hola/hola/issues/814)).

## 0.11.0-rc.23 (`cli-v0.11.0-rc.23`), 2026-12-29

### Added

- **Dashboard on phones** (#823): below 768 px the sidebar becomes a navigation drawer, pages
  fit a 390 px screen without sideways scrolling, wide tables scroll inside their cards, and
  content stays clear of the iOS home bar. Below 1024 px the Deployments table becomes stacked
  rows. The desktop layout is unchanged. Checked in browser emulation, not on a real iPhone.

### Fixed

- **MCP refuses browser requests** (#830): MCP aggregation is experimental, off by default and
  not shipped as supported. The platform MCP route now answers `403` to any request that
  carries an `Origin` header, before it looks at the credential. Requests without one (the CLI,
  SDK and desktop clients) are decided as before, so browser-based clients are refused.
- **The MCP gateway catches up after a lifecycle job** (#830, MCP not shipped): when an app
  with consented MCP endpoints ends a job running (an update or upgrade, start, rollback,
  restart or profile change), the gateway is re-attached to it and its configuration
  re-applied. Before, a step that cycled the app's containers could leave the gateway detached
  until the next consent change, while the target still read `active`.
- **`hola mcp enable` records your choice** (#827,
  [#820](https://github.com/try-hola/hola/issues/820); MCP not shipped): on a host whose host
  gate already has MCP on, it now records the operator switch and its audit entry instead of
  doing nothing. The CLI and Settings → MCP say whether anything changed. Settings → MCP shows
  the operator switch and has an admin-only **Record as on** button, and `hola mcp status`
  words an unset switch as `not set (on by the host gate; hola mcp enable records it)`.
- **`hola install --json` says why preflight failed** (#829): the error carries
  `PREFLIGHT_FAILED`, a message naming each blocking check and its detail, and the checks in
  `details.checks`, instead of only "Preflight failed.". Text mode prints the same message.

## 0.11.0-rc.22 (`cli-v0.11.0-rc.22`), 2026-12-28

### Added

- **A cap on MCP requests in progress** (#815): MCP aggregation stays experimental, off by
  default and not shipped. `HOLA_MCP_MAX_IN_FLIGHT` (default 64, 1 to 1000) limits the requests
  held open at once on the MCP route, across all clients. Traefik enforces it and answers `429`
  to one over; a value outside the range withholds the route. The gateway status now reports
  `concurrencyBound: "ingress"` (it was `"none"`) and `limits.maxInFlightRequests`, and
  `hola mcp status` and Settings → MCP show the cap.
- **`bin/vm-qualify --phase mcp`**: the maintainers' real-host checks of the MCP gateway (not shipped). It runs
  only when named and its report is not release evidence (#815).
- Settings → MCP says that some apps turn MCP on with their own setting, on the app's
  Configuration tab (#815, [#812](https://github.com/try-hola/hola/issues/812)).

### Changed

- **MCP wording** (#815): the README, extending guide and launch claims HC-026 and HC-027 now say the
  platform MCP endpoint is implemented but experimental, off by default and not shipped as supported, and that a fresh
  install of Omnigraph 0.2.0 or Hindsight 0.3.2 closes the app's own `/mcp` by default.
- **Security reporting commitment** (#808, [SECURITY.md](SECURITY.md#what-to-expect)): the
  maintainer acknowledges every report within 7 days; once a report is confirmed, we share a
  plan for the fix, with no promised fix date; disclosure follows a 90-day coordinated window.
  This replaces "within 5 business days". Private vulnerability reporting is now enabled on
  both repositories, so the "Security contact request" fallback is gone, and the release
  policy, community pages, threat model, launch claim HC-044 and governance record agree.
- **Community channel on hold** (#809, [docs/community/discussions.md](docs/community/discussions.md)):
  the GitHub Discussions categories are not being created for now, and a channel such as
  Discord may come later. The community pages, SUPPORT.md and CONTRIBUTING.md say so and send
  feature and app requests to issues; the discussion forms stay committed. The readiness
  ledger records task 44 as deferred with the owner's approval, and closes the
  private-reporting blockers on tasks 35, 37 and 44 now that the setting reads enabled on
  both repositories.

### Fixed

- `hola uninstall` no longer reports "Deployment not found" after a successful uninstall (#821,
  [#811](https://github.com/try-hola/hola/issues/811)). The CLI's runtime can resend the request
  when the connection drops, and the resent one finds nothing left to remove. The CLI now
  confirms the deployment is gone and reports it as already removed (`alreadyRemoved` with
  `--json`); warnings from the lost first reply are not shown. If it cannot confirm that, it
  fails with `UNINSTALL_NOT_CONFIRMED`.

## 0.11.0-rc.21 (`cli-v0.11.0-rc.21`), 2026-12-24

### Added

- **SBOM and vulnerability scan evidence for catalog apps** (spec 023, #795): the server verifies
  the SBOM and scan attestations of a catalog bundle with the same trust root and policy as
  its signature. Under `required` (the default for the official catalog), a bundle published
  after attestations began must carry both verified, or the install fails with
  `SUPPLY_CHAIN_VERIFICATION_FAILED`; bundles published before are grandfathered by a fixed
  list, and custom sources are not refused for lacking them. The dashboard (install review
  and deployment page), `hola show`, and the new `hola app inspect` and `hola app sbom`
  show the images by digest, scan date, advisory counts and waivers, and download verified
  SBOMs. `artifacts check` now reports attestation coverage (`artifact-trust.json` schema 2).
  See [docs/release/ARTIFACT_TRUST.md](docs/release/ARTIFACT_TRUST.md).
- **Waiver reasons on the supply-chain panel and in the CLI** (spec 023 amendment A1,
  #799): when a catalog bundle's scan summary lists waivers in effect and carries their
  reviewed reason and tracking issue, the install review and deployment panels, `hola show` and
  `hola app inspect` (text and `--json`) show them. Summaries without them are accepted exactly as
  before; a malformed reason or an issue link outside `https://github.com/try-hola/` is treated
  like any other malformed summary.
- **Warnings and refusals for superseded vulnerable versions** (spec 024, #802): installing an
  official catalog version whose waived vulnerability a newer version fixes now needs a
  confirmation (`hola install --allow-superseded`, the dashboard checkbox, `allowSuperseded`),
  otherwise it is refused with `SUPERSEDED_VERSION`; when the finding is recorded as known
  exploited only the server's operator can install it (`--allow-exploited`, `manage:system`,
  `SUPERSEDED_EXPLOITED`). Rollback is never refused, only warned. The update check, `hola show`,
  `hola deployments` and the dashboard say when an update fixes a waived vulnerability. Scan
  summaries may carry a `kev` record and a `notAffected` justification (amendment A2). See
  [docs/release/ARTIFACT_TRUST.md](docs/release/ARTIFACT_TRUST.md).
- **HSTS on app and dashboard routes** (#708): every HTTPS route Hola emits (apps, the
  dashboard, the Traefik dashboard, Authentik and the base-domain redirect) now sends
  `Strict-Transport-Security` with a 180-day `max-age` and never `preload`. Traefik sends it only
  on requests that arrived over TLS, so a plain-HTTP setup never gets it. `includeSubDomains` is
  off unless `HOLA_HSTS=include-subdomains` is set, which only an operator who owns and serves
  the whole domain over HTTPS should do; `HOLA_HSTS=off` removes the header. The Compose file
  passes `HOLA_HSTS` to the server. See [docs/OPERATIONS.md](docs/OPERATIONS.md).
- **Backup exclusions for re-creatable paths** (#705): an app that accepts `backup@1` can list
  `backupExclude`, literal paths relative to its data root (a cache, downloadable models). The
  backup broker's prepare answer gives the provider the resolved absolute paths in a new
  optional `exclude` field. Exclusions only shrink new captures: a restore restores whatever the
  capture holds, so an older capture that includes an excluded path restores it (declare
  `restore[].discard` to delete a path on restore). Entries that are absolute, contain `..`,
  name the data root or `.hola` (in any letter case), contain glob characters or whitespace, or
  resolve outside the data root through a symlink are dropped. Manifests without the field
  behave as before. See [docs/OPERATIONS.md](docs/OPERATIONS.md#app-backups-and-coverage).
- **Array-valued admin role claims** (#704): `auth.oidc.roleClaim` accepts an optional
  `shape`. `"array"` emits the admin or member value as a one-element list, for apps that
  read roles from a groups-style list claim; `"string"` (the default, and what a manifest
  without `shape` gets) is unchanged. A `roleClaim` with any other `shape` is ignored, so no
  mapping is created. See [docs/extending.md](docs/extending.md#apps-are-oci-bundles-described-by-a-manifest).

### Changed

- **Bun 1.4.5** (from 1.3.14): `.bun-version`, `packageManager`, `@types/bun`, CI, and the
  server, web and dev-overlay `oven/bun` images, now pinned by multi-arch digest (the web build
  and dev overlay used the floating `oven/bun:1`). 1.4.5 fixes `fs.chown(path, -1, gid)` (1.3.14
  set the owner to `4294967294`) and `fs.chmod` dropping setuid/setgid/sticky bits, so the MCP
  file store no longer works around either (#748). Also takes lucide-react 1.93.0.
- The `backup@1` prepare job now runs the server's single fail-closed pre-hook runner instead of
  its own copy of the loop (#521). Cancellation, progress and per-app locking are options of
  that runner; declaration order, stop-at-first-failure and started-only cleanup are unchanged.
- The API documentation tooling in `@hola/shared` (OpenAPI, Swagger and ReDoc generators,
  examples, type browser, changelog) moved to the `@hola/shared/docs` subpath and is no longer
  re-exported from the package root, which the dashboard imports (#535). The dashboard's build
  no longer reaches server-side code; the `/docs` routes are unchanged.
- Dependencies: the dashboard now uses React 19.3.1, TanStack Query 5.108.7 and lucide-react
  1.91.0, and the CLI undici 8.14.1, @clack/prompts 1.9.0 and eventsource-parser 4.1.3, with
  minor and patch updates to the build and test tooling, including jsdom 31 and jest-dom 8 for
  the dashboard tests (#755, #757, #758).
- **CI builds the server image on pull requests and checks routing against a real Traefik**
  (#675): a new `Server image` workflow builds `packages/server/Dockerfile` for amd64 and
  arm64 (no push) whenever the image or anything it ships changes, and smoke-tests the amd64
  build: only the server and shared sources and their production dependencies, the image's
  own health check, the MCP auth adapter, and the Docker, Compose, ORAS and cosign CLIs. A
  second job runs the pinned, checksum-verified Traefik binary (no Docker) against the
  routing file the server writes and the contract gateway's routes, and checks which entry
  point serves each host and that the gateway forwards `/api/contracts/` only. Until now the
  image was first built at release time.
- **MCP (not shipped) follow-ups** (#763): the create-draft response carries the app's declared
  MCP endpoints, so the install wizard no longer reads the draft a second time; each client-setup
  configuration names its harness row in a structured `proofRow` field instead of the label; the
  tool-name grammar is exported once from `@hola/shared` and used by the server, the CLI and the
  dashboard; and an operator listing removes from the tool picker a tool that its profile was
  granted by name and no longer sees, so the picker stops offering a tool an app has dropped.
- Release-channel examples in `hola install --help`, the CLI README and docs/OPERATIONS.md
  install `hangar` instead of `remo`, which left the catalog (#800).
- Platform images: the companion for Tailscale ingress (**experimental**) now runs
  `tailscale/tailscale` v1.106.6 (from v1.106.5).

### Fixed

- **Apps with an Authentik role claim get their admin mapping on Authentik 2025.10** (#730).
  The provisioner looked for an existing role-claim mapping with a `?managed=` filter, which
  Authentik 2025.10 answers with 400 until a mapping carries that value, so on a fresh install
  the mapping was never created and admins of an app with `oidc.roleClaim` were not promoted.
  That 400 is now read as "none yet", the mapping is also looked up by name, and every match is
  checked client-side, so it is created once and updated in place afterwards. Redeploy an
  affected app (or upgrade it) to create the missing mapping.
- **MCP access: pending Authentik cleanups survive a restart** (#747). After an OAuth binding
  is removed (unbind, profile deletion or a restore quarantine), leaving the MCP access group
  and deleting the user's MCP tokens is retried until it succeeds. That retry queue is now kept
  in `config/mcp/oauth-cleanup.json` instead of only in memory, so a restart no longer leaves
  memberships and tokens behind. Re-binding a user cancels their pending cleanup.
- **MCP gateway (not shipped): an upstream's sign-in response or redirect no longer reaches the
  client** (#744). When an app's MCP endpoint answers with 401, 403, 407 or a 3xx redirect, the
  gateway now returns `502` with `{"error":"mcp-upstream-error"}` and none of the upstream's
  headers or body. Hola's own 401 challenge (for a missing or unknown token), its 403 and its
  rate-limit responses are unchanged.
- **A setting the bundle's Compose file sets as a literal is read-only** (#788). Hola offers a
  bundle's compose `environment:` entries as settings, but a literal entry (`KEY: "25"`) wins
  over the `.env` Hola renders, so a changed value was stored and shown but never reached the
  container. Such a setting is now shown read-only with the value the app runs with, and an
  edit is refused with a message naming the key (`ENV_FIXED_BY_BUNDLE`) from `hola install
--set`, `hola config --set`, the install wizard and the Configuration tab. A value stored
  for one before this change is shown, and kept on the next write, as the literal it actually
  runs with. `hola config` lists such settings. Bundle authors make a setting editable by
  writing `KEY: ${KEY:-25}` (docs/MANIFEST_AGREEMENT.md).
- **The CLI rides out a brief loss of the API while following a job** (#790). A dropped
  connection, a timeout or a 502/503/504 while the server restarts containers is retried for
  about two minutes, and the job's real outcome is reported. If the API never answers, the
  CLI says the job's outcome is unknown and how to check it, and exits with code `3`
  (`JOB_OUTCOME_UNKNOWN` under `--json`) instead of 1.
- A deployment whose containers exited outside Hola (`docker kill`, `docker stop`) no longer
  reads as `running` (#789). The next `hola show`, dashboard detail read or reconcile pass marks
  it `stopped`, writes what exited to the deployment log, and `hola show` suggests `hola start`.
- `hola grants add|revoke` and `hola mcp target enable` no longer print `undefined` when the
  server reports a grant-change outcome this CLI does not know; they fall back to the
  deployment's status, as the dashboard does.
- **An upgrade interrupted by a server restart is undone instead of left half-applied** (#672).
  The upgrade's deploy job is now created before the active release changes, and completed
  once the upgrade is recorded. If the server stops in between, the job fails at startup
  without deploying: the previous release is active again, with its profile selection and
  grants, and the dashboard shows the version that is running. Before, the app could report the
  new version while the old one served, and no job or log said why.
- **A rollback, or an upgrade made without starting it, interrupted by a server restart is undone
  too** (#792). A rollback's job is now created before the active release changes, like an
  upgrade's, and records the MCP consents the rollback removes. If the server stops before the
  rollback is recorded, the job fails at startup without running: the release that was active,
  its rollback target, profile selection, grants and MCP consents are back, or the deployment log
  says nothing changed. An upgrade with `autoStart: false` has no job, so it writes the same
  record to the deployment's data directory, and startup settles it the same way.
- **A lifecycle job acts on the release it was created for** (#538). A deploy, rollback or
  restart resolves its target release once, when it starts, and every step (the Compose file,
  SSO provisioning, the instance record, registry credentials, image retention) reads that
  release instead of the active-release pointer at the time of the step.
- **An install whose job passes its deadline is marked `error`** (#573). When a step never
  returns (observed: an image pull on a full disk), `HOLA_JOB_DEADLINE_MS` already failed the
  job and freed its slot; the app now also stops showing `installing`, and its log says the step
  may still be running and how to clear it.

## 0.11.0-rc.20 (`cli-v0.11.0-rc.20`)

### Added

- **"Waiting for SSO" in the dashboard and the CLI** (#774): when an app's queued start,
  restart or deploy is waiting for Authentik to answer, the Deployments list and the Apps page
  show an amber **Waiting for SSO** badge beside the status, and the deployment's page shows a
  notice with Hola's message and how long it has been waiting. `hola deployments` adds a
  `waiting for SSO since …` line under the row and `hola show` a `Waiting:` line. Until now the
  `waitingOn` field was only in the API. The dashboard keeps refreshing while it is shown, so
  the indicator clears when the job runs.
- **`hola start <deploymentId>`** (#776): starts a deployment through the same lifecycle action
  the dashboard uses, with `--no-stream` and `--json` like `stop` and `restart`. Use it on an
  app left in `error` after a failed restart, instead of calling the API directly.

### Changed

- **Official catalog bundles must carry a verified signature by default** (#773). With
  `HOLA_SIGNATURE_POLICY` unset, bundles from the official catalog are installed only with a
  verified Sigstore signature; custom catalog sources and `hola install <ociRef>` stay
  `optional`. An explicit `HOLA_SIGNATURE_POLICY` applies to every source, and the Compose file
  now passes it and the `HOLA_SIGNATURE_TRUST_*` variables to the server. Signature records,
  the API, the dashboard and `hola show` report where the policy came from (`policySource`).
  A host that cannot reach Sigstore refuses official bundles until `HOLA_SIGNATURE_POLICY=optional`
  is set; see [docs/OPERATIONS.md](docs/OPERATIONS.md). Installed apps keep running.
- **`--json` on `start`, `stop`, `restart`, `upgrade` and `uninstall`** now prints exactly one JSON
  document: no progress lines before the result, and an API error is reported as JSON (with its
  hints) instead of as text on stderr, matching `rollback --json`.
- Platform images: the companion for Tailscale ingress (**experimental**) now runs
  `tailscale/tailscale` v1.106.5 (from v1.104.7), and the dashboard's `nginx` image is
  1.31.11-alpine (from 1.31.9-alpine).

### Fixed

- Work queued at start no longer fails while an upgrade is still restarting Authentik (#774).
  A start, restart or deploy of an app with SSO first waits for Authentik to answer, up to
  `HOLA_AUTHENTIK_READY_TIMEOUT_MS` (default 5 minutes). Past that bound, a restart Hola queued
  for a running app stays queued and is retried every minute, and the deployment's new
  `waitingOn` field says why. Any other action fails with an error that names Authentik and the
  setting. Apps without SSO, and `HOLA_AUTH_MODE=none`, never wait.
- Starting forward-auth apps against a slow Authentik no longer fails on the first timeout
  (#775). Authentik calls that only read or set a value are retried with backoff on a timeout or
  a 429/502/503/504. Calls that create something are never repeated. After the last attempt, the
  error names the call and `HOLA_AUTHENTIK_FETCH_TIMEOUT_MS`. Concurrent starts no longer drop
  each other's provider from Authentik's embedded outpost, and no longer create the same group
  twice. `HOLA_AUTHENTIK_FETCH_TIMEOUT_MS` and the new `HOLA_AUTHENTIK_READY_TIMEOUT_MS` are
  now passed through the Compose file.
- The MCP route no longer answers 502 under enforced app-network isolation (#779). Traefik
  addressed the gateway by its container name, which Docker resolves to the gateway's address on
  an app network the two share, and the gateway admits connections only from the `hola` network.
  The route now names the gateway's own address on `hola`, read from Docker on every reconcile
  pass and whenever the gateway's state changes, and is withheld while that address cannot be
  read. The gateway's admitted sources are unchanged, so containers on app networks are still
  refused.
- `hola mcp target enable` and `hola grants add|revoke` no longer say "the app is not running"
  for a running app (#780). A grant change now reports what it did (`outcome`: a restart was
  queued, it applied without a restart, it applies at the next start, or nothing changed), and
  `hola mcp target disable` no longer says the app is restarted.
- After an upgrade, `hola config` and the Configuration tab no longer show the previous
  release's value for a setting harvested from the app's Compose file that nobody changed
  (#781). The new release's value is stored and used. Hola now records which settings an operator
  set: a value changed or added in the install wizard, the Configuration tab or `hola config
--set` is marked as the operator's (`operatorSet` on the setting), and the mark is kept through
  upgrades, rollbacks and restore-on-install. An upgrade always keeps a marked value, even one
  that equals some release's default, and keeps the running value of a harvested setting the new
  release turns into a declared one. An unmarked harvested setting, including every setting
  stored before this release, takes the new release's value only when it still equals the value
  the running release's own Compose file sets. A setting an earlier upgrade left at an older
  release's value is therefore kept, not repaired. Bundle authors: changing a Compose literal
  that persistent state depends on now reaches existing installs; see
  [docs/MANIFEST_AGREEMENT.md](docs/MANIFEST_AGREEMENT.md).
- Restore-on-install with the source's configuration carried no longer keeps the source
  release's value for a setting harvested from the app's Compose file that nobody changed
  (#784). It follows the upgrade rule above: such a setting takes the installed release's value,
  while settings the operator set, declared settings and generated secrets are carried as before.
  A value is judged against the release the source install is running, including in an
  environment record written before Hola recorded which settings an operator set. When that
  release cannot be read, every recorded value is carried.
- The dashboard's Grants panel reports what a grant change did (#780 follow-up): a queued
  restart, applied without a restart, applies at the next start, or nothing changed. It no
  longer says a change applies at the next start for a running app. Against a server that
  reports no outcome, the deployment's status decides. `hola mcp target disable --json` now
  includes each result's `outcome` when the server sends one.

## 0.11.0-rc.19 (`cli-v0.11.0-rc.19`), 2026-12-20

### Added

- **MCP operator surfaces** (spec 002, slice 05; MCP aggregation is **not shipped** and
  `HOLA_MCP_ENABLED` still defaults to off): an HTTP control API under `/api/mcp`, an SDK `mcp`
  group, `hola mcp …` commands and a client-setup endpoint, for the operator switch and exposure
  (private by default; public is an explicit opt-in refused in `none` auth mode), targets and
  reconcile, connection profiles with an exact tool list by default (all-tools is an acknowledged
  choice that includes tools an app adds later), named tokens shown once, per-user OAuth
  bindings, an operator-requested tool listing, an audit view, an `mcp` doctor area and support
  bundle section, and the `mcp-token` redaction rule. `HOLA_MCP_GATEWAY_IMAGE` is now passed
  through the Compose file (blank means the pinned image). New docs: `docs/mcp-clients.md`.
  Known limits: Tailscale (experimental) exposure of the MCP route is not supported, there is no tool-call
  audit view, and no named client has been qualified.
- **MCP gateway and access control** (spec 002, slices 03 and 04; MCP aggregation is **not
  shipped**, the public rollout is slice 07): a renderer for the pinned agentgateway
  configuration, a gateway service that validates a candidate, applies it atomically, confirms it
  on the running gateway and keeps withdrawn access closed until it does, a persisted target-id
  ledger, and a periodic reconcile. Behind it sit the Hola-private auth adapter (`hola-mcp-auth`,
  an optional compose service that runs from the server image), the access service (profiles,
  grants, named revocable `hola_mcp_` tokens, per-user OAuth bindings, restore detection), the MCP
  OAuth resource in Authentik (one public provider with PKCE S256, a user-UUID subject and a
  5-minute token) and owner-only upstream credential files. The MCP core route is written only
  when every precondition holds (both runtime slots built, the provider enabled and ready, an
  exposure and a domain set). The stock stack does not run the gateway or the adapter, so on an
  install no route or listener exists and no app behaves differently. The joint suite
  (`mcp-gateway-auth.it.ts`) proves the real gateway, the real adapter and a real Authentik
  together on a Docker daemon; it does not use real MCP clients or a public host. Known limit: an
  upstream's HTTP status and body are relayed to the client on a failed call (headers are
  stripped); the pinned gateway has no feature to replace them. A Hola token is refused by the
  control plane. Listing each target's tools (the tool-name warning, the new-tool review of
  all-tools grants) is slice 05.
- **MCP aggregation groundwork** (spec 002, slice 02; MCP aggregation is **not shipped**): the
  `mcp@1` contract, a plural `mcp` block in the manifest, per-endpoint operator consent through
  the existing grant machinery (`mcp:<endpoint id>`, `mcp:*`), the `mcp` platform attachment
  row, and the reserved names `hola-mcp-gateway` and `hola-mcp-auth`. There is no gateway, route
  or listener yet, so nothing is exposed and no app behaves differently. ADR 0008 (including its
  MCP row), constitution 2.2.0 and ADR 0004 §14 were accepted on 2026-12-17.
- **Release evidence and qualification** (spec 011): the readiness ledger
  ([LEDGER.md](docs/release/LEDGER.md)), baseline, governance checks and qualification
  tooling in `packages/release`.
- **App isolation and consented grants** (spec 012): a network per app, with the reverse
  proxy as the only shared member (`HOLA_APP_NETWORK_ISOLATION`, ADR 0008, accepted 2026-12-17);
  `privileged` declared as an elevated grant that needs operator consent; opaque, revocable
  browser sessions with login throttling.
- **Signed artifacts** (spec 013): `SHA256SUMS` signed with keyless Sigstore;
  `hola bootstrap` and `cli-install.sh` verify it; bundle signature verdicts; an image scan
  in CI ([ARTIFACT_TRUST.md](docs/release/ARTIFACT_TRUST.md)).
- **Safe lifecycle and disaster recovery** (spec 014): backup and lifecycle work serialized
  per deployment, and a replacement-host recovery procedure
  ([DISASTER_RECOVERY.md](docs/DISASTER_RECOVERY.md); the VM drill has not been run).
- **Compatibility and ingress** (spec 015): `minHolaVersion` floors, named installs, the
  scoped large-upload lane, and Tailscale ingress validation work. Tailscale is
  **experimental**.
- **Onboarding and operations** (spec 016): [Getting started](docs/GETTING_STARTED.md),
  `hola doctor` (with a redacted support bundle), `hola refresh`, and bootstrap preflight
  checks of memory, disk and ports.
- **Catalog qualification** (spec 017): qualification levels for official catalog apps, and
  contributor documentation in the catalog repository.
- **Release documentation** (spec 018): [quickstart](docs/quickstart.md),
  [host support matrix](docs/host-support.md),
  [operator handbook](docs/operator-handbook.md),
  [security model](docs/security/threat-model.md),
  [extension guide](docs/extending.md), this changelog, and a documentation check
  (`bun run --cwd packages/release docs check`).

### Changed

- The admin-key dashboard cookie now holds an opaque session token instead of the key
  (spec 012). Existing browser sessions are signed out once.
- An MCP gateway that Hola stopped for safety now comes back after a Hola restart (#745). The
  reason for the stop is saved beside the gateway's state before the stop. On the next start, Hola
  starts the gateway again only when that record exists and the current configuration is
  confirmed on it, and keeps it stopped otherwise. A gateway stopped by an operator is never
  started, and its status reads `gateway-stopped`. MCP aggregation is still not shipped.

### Security

- The September 2026 review findings F01–F16 are fixed and covered by hermetic regression
  tests ([september-findings.md](docs/security/september-findings.md)). They have not been
  re-verified on a real host against this candidate.

## 0.11.0 pre-releases (`cli-v0.11.0-rc.1` to `cli-v0.11.0-rc.18`)

Pre-releases up to 2026-11-30. They include release channels, restore-on-install, the
restore provider, Tailscale ingress (**experimental**) and the September 2026 security
fixes. Spec 002 (MCP aggregation) is a draft with no implementation, so it is in no
release. See each tag's notes on the [releases page](https://github.com/try-hola/hola/releases).

## 0.10.0 (`cli-v0.10.0`), 2026-08-16

### Added

- `hola app data push`: push a local directory into a data directory that an app declares
  as pushable ([#410](https://github.com/try-hola/hola/issues/410)).

Earlier releases: see the [releases page](https://github.com/try-hola/hola/releases).
