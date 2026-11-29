# Hola Architecture

This document describes how Hola is built and how a request flows through the
system as it is implemented today. For day-2 operations (install, backup,
restart recovery, troubleshooting) see [OPERATIONS.md](OPERATIONS.md). For the
authentication decision record see
[adr/0001-authentication.md](adr/0001-authentication.md).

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
  private Tailscale companion; see ADR 0007.) Apps are reachable through Traefik routing, not
  by publishing host ports. There is no host-port registry; the Compose
  validator rejects `ports:` exposure (use `expose:` for container-internal
  ports). The server attaches one **ingress service** to the `hola` network and
  injects auth env into it; it uses the bundle manifest's `ingress.service`, else
  the service named after the app id, else the first service. So a multi-service
  app whose web service is neither named after the app id nor listed first is
  routed correctly as long as its manifest declares `ingress.service`.
- **Service names are visible on the shared `hola` network (package authors, #622).**
  Docker Compose gives every container an alias equal to its compose **service
  name** (and its `container_name`) on every network it joins, and Hola cannot
  switch that off per network. The ingress service of every app, and every
  service of a brokered-contract provider such as a backup tool, is joined to
  `hola`, so those names are visible to every other app on the host. A
  container that sits on both its own project network and `hola` and looks up a
  sibling by service name can be answered by another app's container of the same
  name, and Docker decides which one wins by the *network name*, which the
  package author does not control. So:
  - Do not rely on a generic service name (`db`, `redis`, `api`, `web`, `app`,
    `server`) resolving to your own sibling when the container that uses it is
    on `hola`. Use names that carry the app's own name (`<app>-db`) for internal
    services, and for any service that holds credentials.
  - **At install**, Hola refuses an app (HTTP 409, `details.code`
    `HOLA_NETWORK_NAME_COLLISION`, naming both deployments and the name) when
    its ingress/provider service names collide with an *internal* service name
    of an installed app, or its internal service names collide with a name an
    installed app puts on `hola`. Two apps that merely share an ingress service
    name are allowed. The platform's own names (`hola-server`, `hola-web`,
    `traefik`, `traefik-init`, `authentik-postgres`, `authentik-server`,
    `authentik-worker`, `authentik-ldap`) are reserved; the compose validator
    rejects them too. The generic platform names `server` and `web` are also on
    `hola`: they are not refused, and an internal sibling of that name is logged.
  - **Already-installed apps are never refused** on restart, upgrade or
    rollback; a collision created later (for example by an upgrade that adds a
    service) is logged as a warning at deploy time. The complete fix is a
    network per app (#480).
- **Apps run confined, and the policy is enforced twice.** The Compose validator
  refuses privilege-bearing service keys outright — host/foreign namespaces
  (`pid`, `ipc`, `uts`, `cgroup`, `network_mode: container:…`), host devices
  (`devices`, `device_cgroup_rules`), capability and group widening (`cap_add`,
  `group_add`), a widening `security_opt`, host file reads (`env_file`, a
  file-backed top-level `secrets`/`configs`), and definition smuggling
  (`extends`, `volumes_from`, `userns_mode`, `sysctls`, `cgroup_parent`,
  `runtime`). `privileged` is reported as a warning rather than refused: two
  shipped catalog apps run Docker-in-Docker sidecars precisely because the host
  socket is forbidden them. Bind sources must be literal paths under
  `${HOLA_APP_DATA}` — no interpolation after the platform's own token, because
  containment is proved against literal segments and a variable's value arrives
  from the app's own environment. Then, at deploy time,
  `assertResolvedMountsContained` re-checks the configuration Compose actually
  resolved (`docker compose config`, under the same allowlisted environment
  `up` runs with) and refuses to create containers when a bind source landed
  outside the app's own data root or the platform's own granted mounts.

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
   written to `/data/runtime/traefik/dynamic.yml`; the app joins the external
   `hola` network so Traefik can reach it.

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
  with no per-app configuration.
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
consent is even checked.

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
`401`, insufficient capability → `403`. Application SSO via an external IdP +
Traefik forward-auth is **roadmap** (ADR 0001 pt.2).

The dashboard's admin-key login instead holds the key in a `__Host-`-prefixed
`HttpOnly` cookie. That credential — and only that one — is attached ambiently
by the browser, and Hola's apps are same-*site* with the dashboard, so a
**mutating** request authenticated by the cookie must additionally prove a
trusted `Origin`/`Sec-Fetch-Site` and an accepted `Content-Type`
(`middleware/origin-guard.ts`, F04). Header-authenticated callers — the CLI, the
SDK, a catalog app's contract calls — are unaffected; see
[OPERATIONS.md](OPERATIONS.md) "Dashboard session security".
