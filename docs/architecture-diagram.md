# Hola at a glance: architecture diagram

A one-picture view of a production Hola host, for the README, articles and talks. It is a
summary of [ARCHITECTURE.md](ARCHITECTURE.md), which is the authority: every box below is a
component that document names, and the legend gives the exact term. A test
(`packages/release/src/__tests__/launch-diagram.test.ts`) fails if a box has no legend row or
a legend term is missing from ARCHITECTURE.md.

It shows the code on `main`. App network isolation is ADR 0008, **Accepted** 2026-12-17 (its real-host validation is outstanding); private
Tailscale ingress is **experimental** and not shown as a way in.

```mermaid
flowchart LR
  browser([Browser])
  cli([hola CLI / SDK])

  subgraph host["One host you control: Docker engine"]
    traefik["Traefik<br/>TLS, one front door"]
    web["web (nginx)<br/>dashboard + /api proxy"]
    server["server<br/>state, jobs, routing"]
    data[("HOLA_DATA_DIR<br/>hola-data volume")]
    routes["/data/runtime/traefik<br/>core.yml + dynamic.yml"]
    docker[["Docker engine"]]
    authentik["authentik-server<br/>single sign-on"]
    ldap["authentik-ldap"]
    contracts["hola-contracts<br/>contract gateway"]
    proxy["hola-docker-proxy<br/>redacting, read-only"]

    subgraph appnet["app-#lt;deploymentId#gt; (one network per app)"]
      app["App containers<br/>e.g. Homepage, Backrest"]
    end
    subgraph lognet["app-#lt;deploymentId#gt;"]
      collector["container-logs@1 collector<br/>e.g. Dozzle"]
    end
  end

  browser -- HTTPS --> traefik
  cli -- "HTTPS, admin API key" --> traefik
  traefik --> web
  web -- "/api" --> server
  traefik -- "#lt;app#gt;.#lt;base domain#gt;" --> app
  traefik --> authentik
  server --> docker
  server --> data
  server -- writes --> routes
  routes -. file provider .-> traefik
  docker -. runs .-> app
  app -- "OIDC / forward-auth" --> authentik
  app -- "native-ldap" --> ldap
  app -- "brokered contracts" --> contracts
  contracts -- "/api/contracts/" --> server
  collector -- "list, inspect, logs" --> proxy
  proxy --> docker
```

## Legend

| Node | Term in ARCHITECTURE.md | What it is |
|---|---|---|
| `browser` | `browser` | Any browser on your network: the dashboard and every app |
| `cli` | `@hola/cli` | The `hola` command and the typed SDK; they call the server's HTTP API, never Docker |
| `traefik` | `Traefik` | Terminates TLS and routes the platform and every app. No Docker provider, no Docker socket |
| `web` | `web (nginx` | Serves the dashboard and forwards `/api` to the server: one origin |
| `server` | `@hola/server` | Owns deployment state, runs jobs, validates Compose, writes routing |
| `data` | `HOLA_DATA_DIR` | All durable state (the `hola-data` volume) |
| `routes` | `/data/runtime/traefik` | `core.yml` (platform routes) and `dynamic.yml` (app routes), read by Traefik's file provider |
| `docker` | `Docker engine` | The host's Docker; only the server holds its socket |
| `authentik` | `authentik-server` | The bundled Authentik: single sign-on, on by default |
| `ldap` | `authentik-ldap` | LDAP outpost for apps that sign in through `native-ldap` |
| `contracts` | `hola-contracts` | The contract gateway: forwards only `/api/contracts/` to the server |
| `proxy` | `hola-docker-proxy` | The redacting, read-only Docker proxy that `container-logs@1` collectors use |
| `app` | `app-<deploymentId>` | Each app's own network; with `HOLA_APP_NETWORK_ISOLATION=enforce` (the default) no app joins the platform network |
| `collector` | `container-logs@1` | A log collector app such as Dozzle, holding the `container-logs@1` grant |

Not shown: the platform's Postgres for Authentik (only on the internal `hola-identity`
network), the large-upload entrypoint, and private Tailscale ingress (**experimental**, an
opt-in companion beside an app's normal address; see [TAILSCALE_INGRESS.md](TAILSCALE_INGRESS.md)).
Hola does not ship a platform-wide MCP endpoint (MCP aggregation is not shipped; see
[mcp-clients.md](mcp-clients.md)); some catalog apps serve their own.
