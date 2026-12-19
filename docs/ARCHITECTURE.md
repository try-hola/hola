# Hola Architecture

This document describes how Hola is built and how a request flows through the
system as it is implemented today. For day-2 operations (install, backup,
restart recovery, troubleshooting) see [OPERATIONS.md](OPERATIONS.md). For the
authentication decision record see
[adr/0001-authentication.md](adr/0001-authentication.md).
For a one-picture summary of this document, see the
[architecture diagram](architecture-diagram.md).

> Status legend used throughout Hola docs:
> **Implemented** — works today · **Optional** — supported integration, off by
> default · **Roadmap** — planned, not built yet.

## Components

Hola is a Bun monorepo. Each package has a single responsibility and shares one
typed API contract.

| Package | Role |
| --- | --- |
| `@hola/web` | React + Vite SPA dashboard: catalog, install wizard, deployments, jobs/logs, settings. |
| `@hola/server` | Bun HTTP API. Owns deployment state and orchestrates Docker Compose + Traefik routing. |
| `@hola/shared` | Single source of truth for API route constants and TypeScript models; also the reusable Compose validator (`@hola/shared/compose-validate`). |
| `@hola/sdk` | Typed client for the API (scripts/integrations). |
| `@hola/cli` | React + Ink CLI over the SDK for common workflows. |
| `@hola/compose` | The production single-host Docker Compose stack (Traefik + web + server). Not a code library. |

The web, SDK, and CLI never talk to Docker or storage directly — they call the
server's HTTP API and consume the shared response types, so all three see the
same behavior and the same structured errors.

## Request topology (production stack)

```
browser ──TLS──▶ Traefik ──▶ web (nginx: SPA + /api proxy) ──▶ server ──┬─▶ Docker engine (deploys apps)
                    │                                                     └─▶ /data/runtime/traefik/*.yml
                    └────────────────── routes deployed apps ◀────────────────────┘ (file provider)
```

- **Single origin.** The `web` container serves the SPA and reverse-proxies
  `/api` (including SSE log streams) to the server, so the browser talks to one
  origin — no CORS, one `HOLA_DOMAIN` to configure.
- **Traefik** terminates TLS and routes everything from the server-emitted file
  provider at `/data/runtime/traefik`: the platform's own routes (`core.yml` — the
  UI at `HOLA_DOMAIN`, the dashboard, the Authentik UI) and each deployed app at
  `<app>.<HOLA_BASE_DOMAIN>` (`dynamic.yml`). Traefik runs **no Docker provider and
  mounts no Docker socket** — only the server holds the socket.
- **Ingress is Traefik by default.** (The one exception is the opt-in, platform-injected
  private Tailscale companion; see ADR 0007. It is **experimental** until the real-tailnet
  validation in `specs/010-tailscale-ingress/validation.md` runs; see
  [TAILSCALE_INGRESS.md](TAILSCALE_INGRESS.md).) Apps are reachable through Traefik routing, not
  by publishing host ports. There is no host-port registry; the Compose
  validator rejects `ports:` exposure (use `expose:` for container-internal
  ports). The server gives one **ingress service** the routing alias
  `<deploymentId>` on the app's own default network, attaches Traefik to that network,
  and injects auth env into it; it uses the bundle manifest's `ingress.service`, else
  the service named after the app id, else the first service. So a multi-service
  app whose web service is neither named after the app id nor listed first is
  routed correctly as long as its manifest declares `ingress.service`.
- **App network isolation (spec 012, ADR 0008 — Accepted 2026-12-17).** With
  `HOLA_APP_NETWORK_ISOLATION=enforce` (the default) no app container joins `hola`.
  Each app keeps its own `app-<deploymentId>` network(s); the server attaches
  platform containers to an app's default network only through declared channels:
  Traefik (the app is routed), the contract gateway `hola-contracts` (the app holds a
  brokered-contract grant; it answers there as `hola-server` and forwards only
  `/api/contracts/`, hola#660), `authentik-ldap` (`native-ldap`), `authentik-server` (`native-oidc` with no
  public issuer URL). A reconciler (`platform-attachments.ts`) applies that table after
  every `compose up`, at start-up and every 60 s, detaches before every `compose down`,
  and refuses to attach to a network that carries another project's container or a
  container that answers there to a platform name, a dotted name or another
  deployment's routing name (judged from the names Docker records for it on that
  network: its name, service, `hostname`, aliases and DNS names, compared
  case-insensitively without a trailing dot), or one that is not a plain ASCII label. A refusal detaches any platform
  container already on that network, and so does a pass that cannot read those
  names. Authentik's Postgres is only on the internal
  `hola-identity` network. `legacy` restores the pre-012 topology (below) on each app's
  next restart. Residual trust: Traefik itself sits on every routed app's network, and a
  contract provider reaches every `/api/contracts/` route at the network level (its token
  limits it to its own contract's routes).
- **Container-logs collectors discover by identity (#438).** A `container-logs@1`
  collector talks to the platform's redacting Docker proxy, which rebuilds container
  list, inspect and event bodies from field allowlists (no environment, mounts or
  network settings). Collectors must find containers by id and `sh.hola.*` labels and
  read logs through the proxy; address-based discovery (scraping containers by IP, e.g.
  Prometheus-style `docker_sd_configs` targets) is unsupported by design — under
  isolation the collector cannot reach those addresses anyway.
- **Service names on the shared `hola` network (package authors, #622; `legacy` mode).**
  Docker Compose gives every container an alias equal to its compose **service
  name** (and its `container_name`) on every network it joins, and Hola cannot
  switch that off per network. The ingress service of every app, and every
  service of a brokered-contract provider such as a backup tool, is joined to
  `hola`, so those names are visible to every other app on the host.
  - **How Hola keeps an app's own names its own.** Docker's embedded DNS answers
    a name from the first network, in *lexical order of the network name*, that
    has it. Compose's default network is `hola-<deploymentId>_default`, which
    sorts *after* `hola`, so an ingress container that looked up its own
    internal sibling by service name could be answered by another app's
    container of the same name on `hola`. Hola therefore names the networks it
    creates for an app `app-<deploymentId>` (the default network) and
    `app-<deploymentId>_<name>` (each network the package declares), which sort
    before `hola`. Left alone: `external` networks, a network the package named
    itself with `name:`, a network with a fixed `ipam` `subnet` (the renamed
    network would be created while the old one still holds the subnet, and `up`
    would fail with "Pool overlaps"), and the private-ingress networks (which
    hold only the app's own backend and the companion). This relies on the resolver's order,
    which Docker does not document: it was measured with Docker 29 / Compose 2.40
    and is pinned by the integration test `hola-network-aliases.it.ts`, run
    locally with `bun run test:integration`.
  - **Second layer, at install.** Because of that, Hola also checks every NEW
    install against the installed apps (HTTP 409, `details.code`
    `HOLA_NETWORK_NAME_COLLISION`, naming both deployments and the name),
    comparing names case-insensitively. A "name" is a service name, a
    `container_name`, a `hostname` or a `networks.<net>.aliases` entry. Always refused: a name
    equal to another deployment's id (the alias Traefik routes by), and a
    platform-reserved name. Refused only while the app that would be harmed is
    *exposed*, otherwise logged as a warning: its ingress/provider names equal an
    *internal* name of an installed app, the new app's internal names equal a name
    an installed app puts on `hola`, or both attach the same name and one is a
    contract provider. An app is exposed when it still has its pre-rename
    network (an installed app before its next restart or upgrade), or uses a
    network Hola does not rename (`external`, `name:`, ipam subnet). Two plain apps
    that merely share an ingress service name are allowed.
  - **Reserved.** The platform's own names (`hola-server`, `hola-server-dev`,
    `hola-web`, `hola-web-dev`, `traefik`, `traefik-init`, `authentik-postgres`,
    `authentik-server`, `authentik-worker`, `authentik-ldap`, `hola-contracts`,
    `hola-api`) may not be used as
    a service name, a `container_name` or an alias, and a package may not
    declare a network named `hola`: the compose validator rejects each, matching
    case-insensitively. (The validator checks service keys, `container_name`,
    `hostname`, aliases and the network name; the collision rules above are the install check's.) The generic platform names `server`, `web` and `contracts` are also
    on `hola`; they are not refused, and an internal sibling of that name is
    logged at install. The validator also reserves every name starting with
    `hola-` or `authentik-`, refuses a name containing a dot, refuses a name
    with the shape of a deployment id (`<name>-<8 hex digits>`, or a UUID),
    refuses a name that is not a literal ASCII label (a `${VAR}` reference,
    which Compose resolves after validation, whitespace, or a non-ASCII
    letter), allows `hostname` only when it equals the service name, and refuses
    `domainname` (`DNS_NAME_NOT_ALLOWED`, `HOSTNAME_NOT_ALLOWED`,
    `DOMAINNAME_NOT_ALLOWED`), and a top-level `include` (`INCLUDE_NOT_ALLOWED`),
    whose services it would never see. A name is compared as Docker compares
    it: lowercased one code point at a time (so U+0130 is an `i`) and without a
    trailing dot.
  - **Upgrade and rollback** refuse, at request time and before anything moves,
    a release holding a platform-reserved name or another deployment's id, or
    one breaking the validator's name rules (HTTP 409,
    `HOLA_NETWORK_NAME_COLLISION`), in both isolation modes: a rollback target
    may have been installed before a rule existed.
  - **Existing apps** are never refused on restart. Their
    networks are renamed the next time they are brought up: while a container
    of an active service (no `profiles:`, or a selected profile) is still on the old
    network, or Docker cannot be asked, that one `up` runs with
    `--force-recreate`, because Compose recreates running containers on a
    rename but restarts exited one-shot init services in place on the old
    network. A collision the check would refuse for a new install is logged and
    written to the job's log (under `enforce`, only a platform or routing name). The pre-rename `hola-<deploymentId>_*` network is
    removed after that `up` succeeds, only when no container in any state still
    references it, and on uninstall. Leftover containers (orphans of
    dropped services, services in unselected profiles, foreign containers) keep it,
    never force a recreate, and are named in the job log. See the upgrade note in `OPERATIONS.md`.
  - **Still your responsibility:** a package that joins an `external` network,
    names its own network with `name:`, or pins an `ipam` subnet is outside the
    guarantee and guarded only by the install-time check; keep the
    names of services that hold credentials specific (`<app>-db`, not `db`).
    Reaching another app by its deployment id is the broader isolation problem
    tracked in #480.
- **Apps run confined, and the policy is enforced twice.** The Compose validator
  refuses privilege-bearing service keys outright — host/foreign namespaces
  (`pid`, `ipc`, `uts`, `cgroup`, `network_mode: container:…`), host devices
  (`devices`, `device_cgroup_rules`), capability and group widening (`cap_add`,
  `group_add`), a widening `security_opt`, host file reads (`env_file`, a
  file-backed top-level `secrets`/`configs`), and definition smuggling
  (`extends`, a top-level `include`, `volumes_from`, `userns_mode`, `sysctls`,
  `cgroup_parent`, `runtime`), and the host's Docker API (`use_api_socket`).
  `privileged` is reported as a warning rather than refused: two
  shipped catalog apps run Docker-in-Docker sidecars precisely because the host
  socket is forbidden them. Bind sources must be literal paths under
  `${HOLA_APP_DATA}` — no interpolation after the platform's own token, because
  containment is proved against literal segments and a variable's value arrives
  from the app's own environment. Then, at deploy time,
  `assertResolvedMountsContained` re-checks the configuration Compose actually
  resolved (`docker compose config`, under the same allowlisted environment
  `up` runs with) and refuses to create containers when a bind source landed
  outside the app's own data root or the platform's own granted mounts, or when a
  service sets `use_api_socket`.

## Server services

The server is composed of single-responsibility services selected per
environment in `packages/server/src/services/simple-factory.ts`
(`test` → mocks, `development` → real services + mock Docker, `production` →
all real). Each has a `Real*` and `Mock*` implementation behind one interface.

| Service | Responsibility |
| --- | --- |
| Storage | File persistence rooted at `HOLA_DATA_DIR` (atomic writes). |
| Database | Bun SQLite (`hola.db`) for jobs and durable records. |
| Catalog | App catalog (OCI-backed) — list/detail/versions. |
| Draft | Draft lifecycle: create, configure, validate, preflight, finalize. |
| Validation | Strict Compose schema/semantic validation + preflight checks. |
| Deployment | Owns deployment/release state; coordinates jobs, routing, Docker. |
| Job | Bounded-concurrency job queue with an executor for real Compose work. |
| Routing | Generates Traefik rules, detects host conflicts, emits dynamic config. |
| Docker | Wraps the host `docker compose` CLI (up/down/ps/restart/logs). |
| Logging | File logger + in-process pub/sub for log streaming. |
| Auth | Control-plane API-key auth (see ADR 0001). |

## Deployment lifecycle

An app goes from catalog to running through one path, exercised end-to-end by
the smoke tests (`packages/server/src/__tests__/smoke`) and, against a real
daemon, by the integration tests (`__tests__/integration/*.it.ts`):

```
catalog ─▶ draft ─▶ configure ─▶ validate ─▶ preflight ─▶ finalize
                                                              │
                                                              ▼
                              deployment create ─▶ job (Compose up) ─▶ running
                                                              │
                                                routing activated (Traefik rule emitted)
```

1. **Draft** — created from a catalog app; the user edits env, optionally
   uploads a Compose override / extra files.
2. **Validate** — strict Compose validation (`@hola/shared/compose-validate`):
   YAML parse, service shape (name, image/build, env form), undefined
   volume/network/secret references, and host-port rejection. Issues are
   returned as structured `ValidationIssue`s (`code`, `severity`, `path`).
   Malformed YAML is rejected at ingestion with `400`; semantic issues surface
   through `/validate` for inline display.
3. **Preflight** — environment checks (Docker reachable, disk, images, routing
   conflict) returned as pass/warn/fail.
4. **Finalize** — produces an immutable spec + checksum; refuses to finalize an
   invalid draft.
5. **Deployment create** — builds a release from the finalized draft and starts
   a job that runs `docker compose up`. On success the deployment is `running`
   and lifecycle `active`; on failure it lands in a truthful `error` state
   without corrupting the record.
6. **Routing** — the deployment's release is given a Traefik router/service
   written to `/data/runtime/traefik/dynamic.yml`; the server attaches Traefik to
   the app's own network so Traefik can reach it (the app joins the external `hola`
   network only in `legacy` isolation mode; ADR 0008).

Lifecycle actions (start/stop/restart/delete) and rollback run as jobs through
the same Deployment service, so list, detail, and history always read one
consistent state source.

### Materialise-time injections

`RealDeploymentService.materializeCompose` — run inside the lifecycle job, never
at create time — rewrites the release's Compose in a fixed order after
validation: network attach, env injection, token substitution, platform
defaults, then provider grants.

- **Platform labels** (spec 004): every service of every deployment gets three
  reserved-namespace labels — `sh.hola.app`, `sh.hola.deployment`,
  `sh.hola.name` — merged into whichever label form (list or map) the app
  declared. This is what lets a `container-logs@1` collector group logs by app
  with no per-app configuration. A fourth, `sh.hola.release` (spec 014, #655),
  names the release the container was created from; startup reconciliation
  compares it with the active release.
- **Provider grants** (ADR 0004 §4/§12): a deployment's `provides`, intersected
  with the operator's consent (`grantedContracts`), decides what gets injected.
  `apps-data` adds a read-only, identity-mapped mount of the apps root to every
  service. `container-logs` adds a `hola-docker-proxy` sidecar (a redacting
  Docker API proxy run from the server's own image) and points every other
  service at it via `DOCKER_HOST`. Both are re-derived on every materialise, so
  a manifest that later drops a `provides` role loses the grant immediately.
  Cross-app privilege is created here alone — never at draft or create time —
  and only for a role the operator has explicitly consented to.

Two create-time guards (before any deployment state exists) bound what a
deploy can become: the single-instance guard (per app and channel), and the
one-provider-per-contract guard (spec 004) — a second install providing a
contract a live deployment already provides is refused before a draft's
consent is even checked. Draft preflight accepts the intended install
(`{name, allowMultiple}`) and reports the same single-instance verdict and the
host that name will claim, so preflight and create cannot disagree (spec 015).

`${HOLA_APP_HOST}` stays literal in a draft: the host is `<subdomain>.<base>`,
and the subdomain comes from the name the operator gives at create. Only
materialisation resolves it (compose text and `.env`), from the deployment's
routing rule; the wizard previews it and the CLI prints `Host:` (spec 015).

### Platform compatibility (`minHolaVersion`)

A bundle version may declare `minHolaVersion`, the oldest Hola it runs on
(spec 015). `services/core/platform-compat.ts` judges it against the running
version (`HOLA_VERSION` when it is a version, else the server's own
`package.json`); a malformed floor or an unknown running version fails closed.
Finalize and preflight report it; `createFromDraft` and `promote` refuse it
before any state changes (`400`, `details.code` `HOLA_VERSION_TOO_OLD`,
`MIN_HOLA_VERSION_MALFORMED` or `HOLA_VERSION_UNKNOWN`). An installed
deployment is never refused on start or restart.

**Old hosts.** A host that predates enforcement ignores unknown manifest keys,
so the catalog must not show it a floored version at all. The apps catalog
builder lists floored versions under a per-app `gatedVersions[]`, which older
servers never read, and keeps the newest floor-free version in `versions[]`.
An enforcing server merges both, drops what its own version cannot run, and
resolves `latest` to the newest compatible version. Old hosts keep installing
the last version they can run; they are never handed one that silently loses
a capability. Declare a floor only for a required-class feature (`auth`,
`consumes`, `provides`, `accepts`, `security`, `backup`, `restore`), never for
an optional/degradable one (`push`, `profiles`, `multiInstance`,
`ingress.largeUploads`, `upgrade`). The cross-repo contract is
`specs/015-compat-ingress-tailscale/contracts/manifest-fields.md`.

### Optional Compose profiles

A manifest may declare `profiles`: optional services, each a Compose profile
(`key`, `label`, optional `description` and `default`). The install wizard and
`hola install --profile` choose the set at install; the result is persisted as
`selectedProfiles` and every compose call carries it as `COMPOSE_PROFILES`.

**The selection can be changed on an installed app** (#702):
`PUT /api/deployments/:id/profiles` with the complete new set, `hola profiles
<deploymentId> --enable <key> --disable <key>`, or the "Optional services" card
on the deployment page. Keys are checked against the active release's manifest
(400 `UNKNOWN_PROFILE`); an unchanged set does nothing; the change is refused
with 409 `DEPLOYMENT_BUSY` while other work runs. The new set is saved, then a
lifecycle job (action `profiles`) re-materializes the compose file, pulls the
new set's images behind the disk guard, stops and removes with
`compose rm -s -f` every service that no selected profile runs and that still
has a container, and runs `compose up` with the new set. Which services go is
decided from what `docker compose config` renders (once with every profile on,
once with the new set) and the project's actual containers, never from the
YAML text, so a `profiles:` reached through a merge key, `extends:` or
`include:` is honoured. Removal comes after the pull, so a refused pull tears
nothing down. Volumes and bind-mounted data under `${HOLA_APP_DATA}` are kept,
so turning a profile back on finds its data. A pull, removal or `up` that fails
fails the job and leaves the deployment in `error` with the new set saved and
the cause in the deployment log; sending the same set again re-runs the job
(on an app in `error` an unchanged set is a retry, not a no-op). On a stopped
app the change is only saved and applies at the next start.

**An upgrade or rollback re-resolves the selection** (#711) against the
manifest of the release it makes active, at request time, right after the
release pointer moves:

- **Kept keys** stay selected, in the new release's declared order.
- **Removed keys** (selected, but no longer declared) are dropped, each with a
  deployment-log line naming the key. Nothing keeps reading
  `HOLA_PROFILE_<KEY>=true` for a profile the release does not have.
- **New profiles stay off, even with `default: true`.** `default` is an
  install-time choice; an upgrade must not pull a new optional service (a
  model server is gigabytes) onto an install that never asked for it. One
  deployment-log line names the new profiles and how to turn one on
  (`hola profiles <deploymentId> --enable <key>`).
- **Exception: what already runs keeps running.** A new profile that now gates
  a service the previous release ran (unprofiled there, or under a selected
  profile), and that no kept profile runs, is turned on, and logged. This is a
  package moving an existing service behind a new profile, or renaming a
  profile; leaving it off would stop that service on upgrade.

The deploy (or rollback) job then removes what the previous release ran that
the new selection no longer runs, after the pull and before `up`, so a refused
pull tears nothing down: services still in the new compose but behind no
selected profile go with `compose rm -s -f` (the same rendered-document check
as a profile change), and services the previous release ran for a selected
profile that the new compose no longer declares at all go with `docker rm -f`
by their Compose labels, since `compose rm` cannot name them and `up` has no
`--remove-orphans`. The previous release's services are read from its stored
compose text (merge keys resolved), because Compose no longer renders that
file. Volumes and bind-mounted data are kept. A removal that fails fails the
job. A promote whose job fails before anything is removed or `up` runs is
reverted with its selection (spec 014 FR-003). An unprofiled service a
release drops is not removed: Hola still passes no `--remove-orphans`.

**`HOLA_PROFILE_<KEY>`.** For every profile the active release declares, every
compose call (`pull`, `up`, `down`, `config`, `restart`, `exec`, `rm`) also gets
`HOLA_PROFILE_<KEY>` in its process environment: `"true"` when the profile is
selected, `"false"` otherwise. `<KEY>` is the key uppercased, with every
character outside `[A-Z0-9]` replaced by `_` (`ollama` → `HOLA_PROFILE_OLLAMA`,
`gpu-cuda.v2` → `HOLA_PROFILE_GPU_CUDA_V2`). An always-on service that adapts to
an optional one reads `${HOLA_PROFILE_OLLAMA:-false}`; the compose validator
does not warn about these tokens. Two keys that map to the same name make the
manifest unusable (`MANIFEST_UNAVAILABLE`, naming both keys). These switches
are the only `HOLA_*` names an app's compose process receives: they are derived
from the manifest and the selection, never read from the server's environment
(F01).

### MCP: control plane and data plane (not shipped)

MCP aggregation (spec 002) is **not shipped**; this describes the design that exists in the
codebase behind an off-by-default switch. It has two planes that do not touch. The *control plane*
is the Hola server: `/api/mcp/*`, the SDK's `mcp` group, `hola mcp …` and the web Settings → MCP
page. It authenticates operators, holds the operator switch, profiles, grants, tokens and bindings
(`config/mcp/`), writes the gateway's configuration and reads the adapter's decision log. The
*data plane* is the gateway container (`hola-mcp-gateway`) and the auth adapter
(`hola-mcp-auth`): a client's request reaches the gateway, the gateway asks the adapter, and the
adapter answers from files the control plane wrote. The data plane has no route to the control
plane, accepts no operator credential, and offers no MCP tool that changes Hola's configuration.
The five `hola-mcp-*` volumes carry the files between them, each owned and mounted so that a
container sees only its own, with ownership set once per boot by `mcp-init`. See [OPERATIONS.md](OPERATIONS.md#mcp-gateway-settings-not-shipped).

### Large uploads

Traefik's `readTimeout` covers a whole request body and exists per entrypoint
only, so the platform-wide `websecure` default stays unchanged. The stack
defines a second, loopback-only `uploads` entrypoint (read timeout
`HOLA_UPLOAD_LANE_READ_TIMEOUT`, default 3600s, bounded to 60s..6h: `scripts/up.sh`
refuses to start outside it and the server then refuses the lane; PROXY protocol
trusted from loopback only) and sets
`HOLA_INGRESS_UPLOAD_LANE=on` on the server. For an app whose active release
declares `ingress.largeUploads`, the server emits a TLS-passthrough TCP router
on that host's SNI to the lane, and the host's HTTP routers (same middlewares)
move there: they leave `websecure`, where Traefik would match their Host on the
SNI before the passthrough and the lane would carry nothing. Without the env var the flag is ignored with one warning.
The lane is also not used in wildcard (DNS-01) mode (`HOLA_TLS_CERT_RESOLVER`
set): one `*.<base>` certificate lets browsers coalesce HTTP/2 connections
across app hosts, and an SNI-routed lane would then 404 other hosts' requests;
those hosts keep the platform window, with the same one warning.
Hola adds no body-size cap. Real-host upload qualification is tracked as a
blocker in the readiness ledger (task 20).

## Data layout

All durable state lives under `HOLA_DATA_DIR` (the `hola-data` volume at `/data`
in the stack). See [OPERATIONS.md](OPERATIONS.md#data-layout) for the full tree.
Key locations:

- `drafts/<id>/` — draft record, uploaded files, finalized manifest.
- `deployments/<id>/` — deployment record, releases, materialized
  `runtime/docker-compose.yml`.
- `runtime/traefik/{routing-map.json,dynamic.yml}` — canonical routing state and
  the Traefik file-provider config for deployed apps.
- `runtime/traefik/core.yml` — file-provider routes for the platform's own
  services (UI, dashboard, Authentik), emitted at server startup.
- `data/hola.db` — SQLite (jobs, durable records).
- `config/admin-api-key` — generated admin key (first-boot bootstrap).
- `logs/` — server logs.

State is rehydrated from this tree on startup, which is what makes restart
recovery work: recreating the services over the same data dir restores
deployments, releases, and routing.

## Authentication

Control-plane auth is an admin API key (ADR 0001): enabled by default in
production, disabled in development/test. Clients send
`Authorization: Bearer <key>` or `X-API-Key: <key>`; the CLI/SDK read `HOLA_TOKEN`.
Public endpoints (health/readiness/metrics) are exempt; invalid credentials →
`401`, insufficient capability → `403`. Single sign-on (ADR 0001 part 2) is
**implemented** and on by default (`HOLA_AUTH_MODE=authentik`). The dashboard is an OIDC
client of a bundled Authentik, and each app is wired in as `native-oidc`, `forward-auth`
or `native-ldap`, according to its manifest ([OPERATIONS.md](OPERATIONS.md#single-sign-on-sso)).
*(Corrected 2026-12-15, spec 018: this paragraph used to call SSO and forward-auth "roadmap".)*

The dashboard's admin-key login sets a `__Host-`-prefixed `HttpOnly` cookie. Since spec 012,
that cookie holds an **opaque session token**, not the key: a random value stored server-side
only as a hash, with a 12-hour idle and 30-day absolute expiry, bound to the admin key it was
opened with, and revocable (`services/auth/session-store.ts`). That credential — and only that one — is attached ambiently
by the browser, and Hola's apps are same-*site* with the dashboard, so a
**mutating** request authenticated by the cookie must additionally prove a
trusted `Origin`/`Sec-Fetch-Site` and an accepted `Content-Type`
(`middleware/origin-guard.ts`, F04). Header-authenticated callers — the CLI, the
SDK, a catalog app's contract calls — are unaffected; see
[OPERATIONS.md](OPERATIONS.md) "Dashboard session security".
