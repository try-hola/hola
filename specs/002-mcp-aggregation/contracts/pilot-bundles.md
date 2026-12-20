# Contract: the slice 06 pilot bundles (Omnigraph, Hindsight)

> **DESIGN TEXT 2026-12-20 (now AGREED, see the note below). Not shipped, not published.** This is what the try-hola/apps
> pilot pull request builds. The two platform questions (spec § Owner Decisions Pending 11 and 12;
> plan.md § Slice 06, OPEN-1 and OPEN-2) were **decided by the owner 2026-12-20**: OPEN-1 option (a)
> (the gateway sends each target's own `<ip>:<port>` as Host) and OPEN-2 option (A) (a generic
> `upgradeValue` field). Rows marked **[OPEN-1]** or **[OPEN-2]** follow those options. Do not
> copy a snippet into a published bundle or user documentation as if it were supported.

> **AGREED 2026-12-20 (slice 06 implemented, not published).** The bundles are built in try-hola/apps
> at commit `5cc197a` on branch `002-mcp-slice06` and exercised by `mcp-pilot.it.ts`. Differences from the
> text below: the Omnigraph start-up wrapper keeps IPv4 addresses only (an IPv6 entry is dropped, and no
> address at all stops the container); `HINDSIGHT_API_KEY`'s description now says it no longer opens `/mcp`
> in `gateway-only` mode; `minHolaVersion` is the placeholder `0.11.0` (above the newest release candidate)
> until the release that carries the platform changes is known, and is the named merge blocker; the
> `upgradeValue` field is part of the apps schema and hola's `AppEnvVar`. Measured: a credential file that is
> rewritten is not re-read by the gateway until the next configuration generation.

Evidence for every rule: [research.md § Slice 06 research](../research.md#slice-06-research-mcp-gateway-06-catalog-pilot-2026-12-20).
Block grammar: [mcp-manifest-block.md](./mcp-manifest-block.md) (slice 02, unchanged).

## Common rules

- Bundles change **minimally**: new `defaultEnv` rows, the `mcp` block, `accepts += "mcp@1"`, a
  `minHolaVersion` floor, and the compose lines named below. No new service, network, port, label,
  alias or host-published port; no platform name hard-coded in a bundle.
- Versions: **release** versions (Omnigraph `0.1.1 → 0.2.0`, Hindsight `0.2.1 → 0.3.0`; minor, because
  each adds settings and changes the direct `/mcp` default). A pre-release version would publish from
  the pull request (`build-and-publish.yml`), so none is used.
- `minHolaVersion` (both) and apps `MCP_MIN_HOLA_VERSION`: the first Hola **release** that honours
  `mcp@1` and carries the platform changes OPEN-1 (a) and OPEN-2 (A) need. Unknown today
  (`0.11.0-rc.19`); the pull request stays a draft until it exists.
- Direct-route setting values: `gateway-only` (label "Hola MCP gateway only") and `direct` (label
  "Direct /mcp open as well"). **Any value other than the exact string `direct` behaves as
  `gateway-only`** in every script and config that reads it (fail closed). Default `gateway-only`
  with `upgradeValue: "direct"` (**[OPEN-2] (A)**: fresh installs closed, upgraded installs keep direct `/mcp`).
  *(2026-12-20, #770)* An operator's value survives a rollback to a release without the setting: the next
  upgrade gives it back instead of `upgradeValue`. A restore without carry-forward gets `gateway-only`.
- Start-up wrappers are `/bin/sh` scripts inline in `compose.yaml` (`$$` escapes), end in `exec` of the
  image's own entrypoint or command, and exit non-zero when a required input is missing, so a
  misconfiguration stops the container instead of widening access.

## Omnigraph (`src/omnigraph`)

### `defaultEnv` additions

| Key | Spec | Notes |
|---|---|---|
| `OMNIGRAPH_MCP_TOKEN` | `isSecret: true`, `required: true`, `generate: { kind: "hex", length: 32 }`, label "MCP Gateway Token" | Token of the actor `hola-mcp`. Description: used only by Hola's MCP gateway; reaches only the graphs whose graph policy names `hola-mcp`; has no cluster rights. Minted on install and on upgrade (`mergeUpgradeAppEnv` case 2) |
| `OMNIGRAPH_MCP_DIRECT_ROUTE` | `type: "enum"`, options `gateway-only`, `direct`; `advanced: true`; default **[OPEN-2]** | Description: whether MCP clients may also reach this app's own `/mcp` at its public host with the admin token. REST, CLI, SDK and Studio are not affected |

`OMNIGRAPH_TOKEN` keeps its spec; its description changes to "…used by the omnigraph CLI, SDKs and
Studio, and by MCP clients only while the direct /mcp route is open" (a description cannot vary with
the mode, so it names the condition).

### `mcp` block

```json
"accepts": ["backup@1", "restore@1", "mcp@1"],
"mcp": [
  {
    "id": "graphs",
    "transport": "streamable-http",
    "service": "omnigraph",
    "port": 8080,
    "path": "/mcp",
    "auth": { "mode": "bearer", "secretEnv": "OMNIGRAPH_MCP_TOKEN" }
  }
]
```

### `compose.yaml` changes (service `omnigraph` only)

- `OMNIGRAPH_SERVER_BEARER_TOKENS_JSON: '{"hola-admin":"${OMNIGRAPH_TOKEN}","hola-mcp":"${OMNIGRAPH_MCP_TOKEN}"}'`
  (both hex, JSON-safe).
- `OMNIGRAPH_MCP_ALLOWED_HOSTS` is no longer a static value. Two inputs are passed instead:
  `PILOT_PUBLIC_HOST: "${HOLA_APP_HOST}"` and `PILOT_MCP_DIRECT_ROUTE: "${OMNIGRAPH_MCP_DIRECT_ROUTE}"`.
- **[OPEN-1]** `entrypoint: ["/bin/sh", "-c"]` with a wrapper that: reads the container's own
  addresses (`hostname -i`), exits 1 if there are none; sets `OMNIGRAPH_MCP_ALLOWED_HOSTS` to those
  addresses (portless entries, which match any port, OG-HOST-2), plus `PILOT_PUBLIC_HOST` only
  when `PILOT_MCP_DIRECT_ROUTE` is exactly `direct`; unsets the two `PILOT_*` inputs; and
  `exec /usr/local/bin/omnigraph-entrypoint`. It never adds a wildcard and never disables the check.
  Valid because the gateway sends the target's own `<ip>:<port>` (OPEN-1 option (a), decided).
- `omnigraph-init` is unchanged: the initial cluster policy still names only `hola-admin`, so
  `hola-mcp` starts with no rights anywhere (OG-ACT-7).

### What the operator does to give `hola-mcp` a graph (README)

Name `hola-mcp` in that graph's policy, with only the actions the agents need (`read` for read-only;
`read` and `change` for read-write), and run `omnigraph cluster apply` as `hola-admin`. Never add
`hola-mcp` to the cluster policy. Granting `graph_list` is optional and reveals every graph's id and
name.

## Hindsight (`src/hindsight`)

### `defaultEnv` additions and changes

| Key | Spec | Notes |
|---|---|---|
| `HINDSIGHT_MCP_TOKEN` | `isSecret: true`, `required: true`, `generate: { kind: "hex", length: 32 }`, label "MCP Gateway Token" | The MCP-only token (`HINDSIGHT_API_MCP_AUTH_TOKEN`) Hola's gateway uses. Description states it cannot use the REST API **and that it can reach every memory bank over MCP**; which banks are reachable through Hola is decided by the gateway profile, which is not Hindsight's own bank isolation |
| `HINDSIGHT_MCP_DIRECT_ROUTE` | as Omnigraph's; default **[OPEN-2]** | Description adds: Hola's gateway can use Hindsight only in `gateway-only` mode, because Hindsight accepts one MCP credential at a time |
| `HINDSIGHT_MCP_BANK_1` | `type: "string"`, `value: "default"`, `required: true`, `pattern: "^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}$"`, `maxLength: 64` | Bank offered as endpoint `bank1`. Description: a name that does not exist is created on the first write |
| `HINDSIGHT_MCP_BANK_2`, `HINDSIGHT_MCP_BANK_3` | as `_1` with `value: ""`, `required: false`, `advanced: true` | Empty means the slot is unused; ~~Hola lists it as `invalid` (`param-value-invalid`)~~ *(amended 2026-12-20, #767)* Hola lists it as `unused` (neutral, not a problem) and it cannot be consented |
| `HINDSIGHT_API_KEY` (changed text) | unchanged spec | "Bearer key for the REST API (`/v1/`), and for this app's own `/mcp` only while the direct route is open" |

### `mcp` block

```json
"accepts": ["backup@1", "restore@1", "auth@1", "mcp@1"],
"mcp": [
  { "id": "bank1", "transport": "streamable-http", "service": "hindsight-api", "port": 8888,
    "path": "/mcp/{bank}/", "params": { "bank": { "env": "HINDSIGHT_MCP_BANK_1" } },
    "auth": { "mode": "bearer", "secretEnv": "HINDSIGHT_MCP_TOKEN" } },
  { "id": "bank2", "…": "as bank1 with HINDSIGHT_MCP_BANK_2" },
  { "id": "bank3", "…": "as bank1 with HINDSIGHT_MCP_BANK_3" }
]
```

(`"…"` stands for the fields of `bank1`; the bundle spells each entry out in full.)

### `compose.yaml` changes

- `hindsight-api`: inputs `PILOT_MCP_TOKEN: "${HINDSIGHT_MCP_TOKEN}"` and
  `PILOT_MCP_DIRECT_ROUTE: "${HINDSIGHT_MCP_DIRECT_ROUTE}"`; `entrypoint: ["/bin/sh", "-c"]` with a
  wrapper that, unless the mode is exactly `direct`, exits 1 when the token is empty (an empty value
  would make Hindsight fall back to the REST key on MCP, HS-KEY-2) and otherwise exports
  `HINDSIGHT_API_MCP_AUTH_TOKEN` from it; unsets both inputs; then `exec /app/start-all.sh` (the
  image's `Cmd`; it has no `Entrypoint`). In `direct` mode it sets nothing, which is today's behavior.
- nginx (`hindsight` service, `configs.hindsight-nginx`), `location /mcp` only:
  `set $$hola_mcp_route "${HINDSIGHT_MCP_DIRECT_ROUTE}"; if ($$hola_mcp_route != "direct") { return 404; }`
  before `proxy_pass`. `/v1/`, `/` and `/healthz` are unchanged. The value is an enum Hola refuses
  at finalize when it is not an option (`PARAM_INVALID_ENUM_VALUE`, an error).
- The manifest's `auth.forwardAuth.bypassPaths` stays `["/v1/", "/mcp"]`: removing `/mcp` would put
  existing `direct` installs' MCP clients behind a browser login. In `gateway-only` mode the bypassed
  path ends at nginx's 404 and never reaches the API. No path is added.

## What each mode means (both apps)

| | `gateway-only` | `direct` |
|---|---|---|
| Direct `/mcp` at the app's public host | Omnigraph: 403 (Host not allowed). Hindsight: 404 from nginx | Works as before the pilot, with the app's existing credential |
| Hola gateway target | Works (after consent, with the dedicated token) | Omnigraph: works. Hindsight: 401 from upstream; status shows the target failing |
| REST, UI, CLI, SDK, Studio | Unchanged | Unchanged |
| What Hola's docs may claim | MCP for this app is reachable only through Hola's gateway | Hola's gateway does **not** protect the direct route; it is protected only by the app's own key |
