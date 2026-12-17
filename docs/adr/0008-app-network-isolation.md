# ADR 0008: App network isolation — the reverse proxy is the only shared member

- **Status:** **Proposed — awaiting owner ratification** (December 2026, spec 012). The code
  ships with `HOLA_APP_NETWORK_ISOLATION=enforce` as the default and `legacy` as the
  rollback; the matching constitution amendment (2.2.0) is drafted in
  `specs/012-app-isolation-grants/constitution-amendment.md` and has **not** been applied.
  Docker-backed verification (`app-network-isolation.it.ts`) and a real-host run are still
  outstanding; see "Open validation".
- **Note (2026-12-15, spec 018):** the code is merged to `main` (untagged, unreleased). The
  status is still Proposed, ratification is still pending, and the real-host validation
  has still not been run.
- **Context:** hola#480. Every installed app, the platform API, the dashboard, Traefik and
  Authentik (including its Postgres) shared the `hola` bridge network. Membership is
  reachability: any app could open a connection to any other app, to the API and to the
  identity database without passing through Traefik, so without passing through forward-auth.
  #622 namespaced app networks (`app-<id>`) so service names stop colliding, but every routed
  app still joined `hola`.

## Decision

### 1. Per-app networks; Traefik is attached to each app, not each app to Traefik

App containers never join `hola`. The ingress service carries the routing alias
`<deploymentId>` on its app's **default** network, and the server attaches Traefik to that
network with `docker network connect`. Traefik's dynamic config is unchanged
(`http://<deploymentId>:<port>`): Traefik resolves the alias on the app network it now sits on.
A sibling that wants another app must go through `https://<app>.<domain>`, where
`strip-identity` and forward-auth apply.

### 2. Platform reach is a declared channel, never ambient

A pure table (`desiredAttachments`, `platform-attachments.ts`) decides which platform
containers join an app's default network, each derived from a decision the operator already
made:

| Platform container | Joins when | Channel |
|---|---|---|
| `traefik` | the deployment has a Traefik route | ingress |
| `hola-contracts` (the contract gateway, alias `hola-server`) | the release holds a brokered-contract grant (a contract token is minted) | contract broker (ADR 0004 §6), `/api/contracts/` only |
| `authentik-ldap` | `auth.mode: native-ldap` with SSO on | directory |
| `authentik-server` | `auth.mode: native-oidc` and `HOLA_AUTHENTIK_PUBLIC_URL` unset | OIDC back-channel |

A reconciler applies the table after every `compose up`, at start-up and every 60 s
(`HOLA_PLATFORM_ATTACH_INTERVAL_MS`, `0` disables), and detaches everything before every
`compose down` (Docker will not remove a network with live endpoints). It **refuses** to attach
a platform container to a network that carries a container of another compose project, or one
whose name equals a platform name (Docker answers a name from the first network in lexical
order, and every `app-*` network sorts before `hola`).

### 3. The identity database is on an internal network

`authentik-postgres` sits only on `hola-identity` (`internal: true`); `authentik-server` and
`authentik-worker` join both. Nothing an app can reach can reach the database.

### 4. The validator closes the escape hatches

A compose may not declare an `external` network, a network `name:`, or any `network_mode` but
`none` and `service:<sibling>`: Compose passes any other value to the engine as a network NAME, so
`network_mode: hola` (or `hola-identity`, or another app's `app-<id>`, or `bridge`) would join that
network with no `networks:` entry for the other two rules to see.

### 5. Migration and rollback

On the first start in `enforce` mode, every active deployment that still has a container on
`hola` is restarted (a restart re-materializes the compose; data and routes are untouched).
`HOLA_APP_NETWORK_ISOLATION=legacy` restores the pre-012 topology on the next restart of each
app; an unknown value resolves to `enforce` with a warning. The mode is reported in
`GET /api/system/status` (`networkIsolation.mode`).

## Consequences

- An app can no longer reach another app, the API or Authentik directly. Apps that relied on
  in-network access to another app must use its public URL (and its SSO), or a contract.
- The contract channel is path-scoped at the proxy (hola#660). A provider is never attached
  to the API server: the server attaches `hola-contracts` — a second Traefik on the same
  image, file provider only, no published port — to the provider's network under the alias
  `hola-server`, so the provider's `HOLA_API_URL` reaches it unchanged. It forwards
  `/api/contracts/` to the server (by the server's `hola-api` alias on `hola`) and answers
  404 for every other path, dot-segment traversal included, so a non-contract route fails
  at the proxy before the contract token is ever checked. The server stays in the
  reconciler's managed set, so a provider network it joined before the gateway existed is
  detached on the next pass. `hola-contracts` and `hola-api` are reserved names.
- A spec 002-style MCP endpoint that expected apps on `hola` needs the same treatment: an
  attachment row, not a shared network.
  *(Note, 2026-12-16, spec 002 — PROPOSED:)* the MCP gateway's row, its trust boundary and its
  refusal rules are a PROPOSED amendment below ("Amendment (PROPOSED, 2026-12-16): the MCP
  gateway as a declared-attachment member").
- `docker network connect` is now part of the platform's control path, so a Docker daemon
  that refuses it leaves an app unrouted (logged on the deployment and retried by the periodic
  reconcile) rather than silently exposed.

## Rejected alternatives

- **Per-app proxy sidecars on a shared edge network.** One more container and one more
  forwarding hop per app, and the sidecars still share a network with each other and the
  platform; isolation would rest on sidecar code instead of network membership.
- **Host firewall rules between containers.** Outside Docker's model and undone by Docker's
  own rule management.
- **One network per app shared by Traefik and every platform service.** Re-creates ambient
  reach to the API and the identity provider.

## Amendment (PROPOSED, 2026-12-16): the MCP gateway as a declared-attachment member

> **PROPOSED, pending owner ratification**, like the rest of this ADR. Nothing here is
> implemented. Source: spec 002 revised for MCP Gateway 01, owner decision 2 ("match
> Authentik's approach"); the row is specified in
> [`specs/002-mcp-aggregation/contracts/attachment-row.md`](../../specs/002-mcp-aggregation/contracts/attachment-row.md).

The MCP gateway (`hola-mcp-gateway`) becomes a platform member of the §2 table, attached the
same way Traefik, `hola-contracts` and the Authentik containers are:

| Platform container | Joins when | Channel |
|---|---|---|
| `hola-mcp-gateway` | the operator enabled MCP for the deployment, at least one of its MCP endpoints is consented for the active release, and isolation is `enforce` | MCP data plane (reason `mcp`), to the declared endpoints only |

- **The app's default network, never a shared one.** There is no MCP network that apps join;
  per-app Compose-injected MCP networks and runtime per-service connects were considered and
  not chosen.
- **Trust boundary, stated plainly.** While attached, the gateway can reach every service on
  that app's default network, not only the declared MCP service. Confinement to the declared
  service comes from the configuration Hola generates (the gateway calls only targets Hola
  rendered, at hosts Hola built), not from the network. Apps on that network can reach the
  gateway's data-plane port; it refuses any request not arriving from the platform's ingress
  side, and its admin, stats and readiness listeners are unix sockets, not network ports.
- **Hosts are deployment-unique.** Docker DNS from a container on several app networks
  resolves a name present on two of them to one, silently; the gateway therefore never
  addresses a bare service name.
  *(2026-12-17, PROPOSED:)* an app can also capture another deployment's host by declaring it as
  an alias on a network that sorts earlier (measured, HOST-ALIAS-SPOOF), so two guards are part of
  the row: Hola refuses app-declared aliases, hostnames and container names matching reserved
  platform names (the Hola-injected `mcp-<deploymentId>` host included), and never renders a
  target whose host resolves on more than one attached network.
- **Same reconciler, same rules.** The gateway joins the reconciler's managed set: it is
  refused with the others on a network carrying a foreign or impersonating container, detached
  before every `compose down`, detached from unclaimed app networks, and healed by the periodic
  pass. Its container name becomes a reserved platform name.
- **Legacy mode.** Under `HOLA_APP_NETWORK_ISOLATION=legacy` no `mcp` row is ever made and MCP
  cannot be enabled; the deployment's MCP status says why. The gateway never relies on apps
  being on `hola`.
- **Validation owed.** Real-Docker negative reach tests are mandatory before this row ships:
  from app containers the gateway's data plane is refused and its admin/stats/readiness are
  unreachable; from the gateway, undeclared services on an enabled network are never reachable
  through a public MCP route, and nothing on a disabled app's network is reachable; disabling
  MCP or switching to `legacy` removes the row.

## Open validation

- The gateway's path scoping (hola#660) was measured against a Traefik v3.5.0 binary
  outside Docker (contract paths forwarded; `/api/deployments`, `/api/contracts`,
  `/api/contracts/../deployments` and `/api/contracts/%2e%2e/deployments` answered 404 by
  the proxy; an encoded `..%2f` is forwarded but stays under `/api/contracts/` as the
  server matches the raw path). The same Docker-gated test below runs the compose file's
  own `contracts` service against a stand-in server and has not run either.

- `packages/server/src/__tests__/integration/app-network-isolation.it.ts` (Docker-gated) has
  not run: no Docker daemon in the environment that wrote this. It proves, against a real
  daemon, that app A cannot resolve or connect to app B, the API or the identity database, and
  that Traefik still routes to both.
- A real-host upgrade from a pre-012 install (migration restart, then `legacy` rollback) has
  not been exercised.
- *(2026-12-16, PROPOSED with the MCP amendment above)* The `mcp` row's negative reach tests
  have not run anywhere. The MCP Gateway 01 PoC measured the gateway's listener exposure on
  real Docker (`specs/002-mcp-aggregation/research.md`, gates ISO-1 to ISO-6) but with a
  hand-built topology, not with this reconciler.
