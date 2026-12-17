# MCP Gateway 01 — combined proof of concept

**Date**: 2026-12-17 (UTC; started 2026-12-16) | **Branch**: `002-mcp-gateway-poc` | **Status**: evidence, not product code

This PoC closes the evidence gaps that [`research.md` §9](../../research.md#9-notes-on-the-evidence-itself)
recorded after the two earlier PoCs ([`poc/gateway/`](../gateway/README.md),
[`poc/auth/`](../auth/README.md)). It runs **one** agentgateway v1.8.1 configuration that combines
the adapter route, the whole hardening set and the stateless/failOpen/prefix settings, against
real containers: Authentik 2025.10 behind Traefik v3.5.6 (from the auth PoC's scripts), two
"deployments" of the same app on their own app networks, a Hola stand-in writer that runs as a
non-root uid, and a revised Hola auth adapter.

**Verdict.** 55 gates: **45 PASS, 7 FAIL, 3 INFO**, 0 NOT RUN inside the harness. Every FAIL is
a recorded finding (`KNOWN_FINDINGS`, `scripts/checks.mjs:48`); `run.sh` exits 0 on the last run
and exits 1 on any other FAIL. The combined configuration validates and runs as specified; four
findings change *how* the documents must say things (below), and one is a blocker for the
owner (§ Blocker).

Raw records: [`evidence/results.json`](./evidence/results.json) (expected/observed per gate),
[`evidence/results.md`](./evidence/results.md) (generated table),
[`evidence/gateway.config.validated.yaml`](./evidence/gateway.config.validated.yaml) (the exact
rendered file that passed `--validate-only` and served the run).

## Versions

Same pins as research.md §1: agentgateway
`ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695`
(source read at tag `v1.8.1` = `b22a72a024a29699b559ea8df2deb32c7bcb4ccf`), Authentik
`2025.10@sha256:4b4f9ae1…` (2025.10.4), Traefik `v3.5.6@sha256:16acb89c…`, `postgres:16-alpine@sha256:32d89e53…`,
fixtures on `mirror.gcr.io/library/node:22-alpine@sha256:83d923b3…`, `curlimages/curl:8.11.1`,
`busybox:1.37`, Playwright 1.63.0 headless Chromium (from `NODE_PATH`). Docker 29.9.3, amd64, no IPv6.

## How to run

```bash
cd specs/002-mcp-aggregation/poc/combined
./run.sh                                  # ~13 min: build, provision Authentik, every gate, evidence, tear down
KEEP=1 WORK=/some/dir ./run.sh            # leave the stack and WORK for inspection
REUSE=1 WORK=/some/dir ./run.sh           # rerun only the checks against a KEEP=1 stack
```

Needs root (the script `chown`s the Hola stand-in's data dir to uid 1500), Docker with Compose v2,
Node ≥ 20 + npm, openssl, curl, jq, and Playwright resolvable via `NODE_PATH`. A default
(`mktemp`) `WORK` is deleted on teardown; a `WORK` you pass is kept, and only the files the script
created in it are removed. Everything it creates is named `mcp01-cmb-*` (containers, networks, volumes, the
fixture image) and removed on exit; publishes no host port. Reuses, unchanged in behaviour,
`poc/auth/scripts/gen-runtime.sh` (throwaway CA + Authentik secrets),
`poc/auth/scripts/bootstrap-authentik.mjs` (Authentik objects), `poc/auth/client/lib/*.mjs`
(PKCE/browser mint, Traefik resolution) and the `poc/gateway/fixtures/` MCP upstream. The only
edits to those PoCs are environment overrides with the old values as defaults
(`MCP01_RUN_DIR`, `MCP01_TRAEFIK`, `MCP01_NET` in `poc/auth/client/lib/net.mjs` and
`poc/auth/scripts/gen-runtime.sh`).

Topology: `mcp01-cmb-front` (Traefik, Authentik, gateway, adapter — the stand-in for `hola`);
`mcp01-cmb-app-<deploymentId>` ×2 (each app's default network, Hola's `app-<id>` rename); the
gateway is connected to both app networks, the adapter to none. Each app project
`mcp01-cmb-hola-<deploymentId>` runs `mcp` (the MCP fixture, requiring a per-deployment upstream
bearer), `db` and `mcp-streamable-http-server` (a long service name). The Hola stand-in
`mcp01-cmb-hola` runs as uid 1500 (groups 1600, 1601) on a read-only rootfs and is the only
writer of the secret tree. Gateway: uid 65532, `--group-add 1600`, read-only rootfs, cap-drop ALL,
no-new-privileges, no published port. Adapter: uid 65533, `--group-add 1601`, same posture.

## Results

Gap numbers are the coordinator's: 1 combined config, 2 Hola tokens, 3 Authentik outage, 4
owner-only secrets, 5 header stripping, 6 unique upstream host names. "Finding" = a FAIL that is
the measured answer to the question asked.

| Gate | Gap | Result | What it shows (values from `results.json`) |
|---|---|---|---|
| SEC-LAYOUT | 4 | PASS | Non-root uid 1500 builds the layout below itself: `/state 1500:1500 0700`, `mcp/gateway 1500:1600 2750`, `mcp/adapter 1500:1601 2750`, every file `0440` written temp+rename with the mode applied before the rename |
| SEC-ROOTCHOWN | 4 | INFO | Layout C (files owned by 65532) needs root: uid 1500 `chown` → `Operation not permitted` |
| SEC-LITERAL | 4 | **FAIL (finding)** | Decision 4 as written (dir `0700`, files `0600`, owned by Hola's uid) mounted into the gateway: `--validate-only` rc 1, `failed to read from file /run/secrets/hola-mcp/7c1e5a90.token: Permission denied (os error 13)`. **Blocker, see below** |
| SEC-B | 4 | PASS | Layout B: gateway (uid 65532 + gid 1600) validates with its files: `Configuration is valid!` |
| SEC-B-CONTROL | 4 | PASS | Same gateway without `--group-add 1600`: permission denied — the group is what grants access |
| SEC-B-CROSS | 4 | PASS | Gateway identity reads both target tokens, cannot list or read the adapter dir; adapter identity reads `tokens.json` + `introspection.secret`, cannot read the gateway dir; an app uid (1000) reads nothing |
| SEC-B-GW-NOREAD-STORE | 4 | PASS | A gateway config that points `backendAuth` at the adapter's `tokens.json` fails validation with `Permission denied` |
| SEC-C | 4 | PASS | Layout C (root writes, `chown 65532`, files `0400`, dir `0700`) also works; another uid is denied |
| CFG-VALIDATE | 1 | PASS | The combined `binds` config: `--validate-only` → `Configuration is valid!` (secret files mounted, uid 65532) |
| CFG-ROUTESFORM-VALIDATE | 1 | PASS | The same config rewritten to `gateways:` + `routes:` validates too |
| CFG-NO-JWKS | 1, 3 | PASS | Rendered config has no `jwks*` key or JWKS URL, no `jwtAuth`, `mcpAuthentication`, `apiKey`, no raw secret |
| GW-START | 1 | PASS | Gateway serving 88 ms after start; `configReload {synchronized: true, lastError: null}` over the admin socket |
| AGG-ALWAYS | 1 | PASS | `tools/list` → 16 tools, every name `<targetId>_<tool>`; 2 names > 64 chars (the fixture's long tool; the FR-055 warning case) |
| CALL-THROUGH | 1 | PASS | `tools/call` on each target lands on its own deployment |
| STATELESS | 1 | PASS | No `Mcp-Session-Id` to the client; one call = initialize / initialized / call / DELETE upstream |
| AUTHZ-DENY | 1 | PASS | Denied tools (`admin_secret` for everyone; non-`search` for `readonly`) → `-32602`, **0 upstream `tools/call`** |
| PRM-CHALLENGE | 1 | PASS | No credential → 401 `WWW-Authenticate: Bearer resource_metadata=…`; PRM served by the gateway itself |
| TIMEOUT | 1 | PASS | `responseIdleTimeout: 10s` cuts a silent streamed call at 10.0 s (502) |
| FAILOPEN | 1 | PASS | One upstream stopped: `tools/list` still 200 with the other target's 8 tools; back to 16 after restart |
| CIDR-NETAUTHZ | 1 | PASS | `frontendPolicies.networkAuthorization`: an app container with a **valid** token gets the connection closed (`UND_ERR_SOCKET`); the adapter is never called for it |
| SOCKETS | 1 | PASS | TCP 15000/15020/15021 refused from app and front networks; socket API works; `POST /api/config` → 403 (`readOnly`); `/config_dump` holds no raw secret |
| ADMIN-SOCK-NONROOT | 4 | INFO | Sockets are `srwxr-xr-x 65532:65532` in a `0700` volume: root can use the admin socket, a non-root Hola uid cannot (rc 7) |
| POSTURE | 1 | PASS | uid 65532, groups 1600 65532, read-only rootfs, cap-drop ALL, no-new-privileges, no ports, config and secrets mounted read-only |
| TOK-PRESENT | 2 | PASS | `Authorization: Bearer hola_mcp_…` → 200 (also lowercase `bearer`); `X-API-Key` → 200; `readonly` token sees only `*_search` |
| TOK-REJECT | 2 | PASS | wrong secret / unknown id / malformed (Bearer and X-API-Key), garbage bearer, both headers, expired record, `revoked: true` record → all 401, 0 upstream requests; reason codes `token-unknown`, `token-malformed`, `jwt-invalid:ERR_JWS_INVALID` (only the non-`hola_mcp_` value reaches the JWT path), `ambiguous-credentials`, `token-expired`, `token-revoked` |
| TOK-STORE-DOWN | 2 | PASS | Store file missing → 503 `token-store-unavailable:ENOENT`; restored → 200, no restart |
| TOK-REVOKE | 2 | PASS | Record removed by uid 1500 (temp+rename) while an SDK client is connected: first denial **14 ms** after the write, 0 successful calls after it |
| JWT-OK | 2 | PASS | Authentik access token (code + S256, headless Chromium): admin lists 16 and calls; reader sees 2 `search` tools; ID token → 401 `not-an-access-token-or-missing-scope` |
| OUT-PREP | 3 | PASS | Fresh 5-min access token minted, then Authentik server + worker stopped |
| OUT-C1 | 3 | PASS | **(c)** OAuth during the outage, adapter warm: **503** `introspection-unavailable`, no upstream contact |
| OUT-B1 | 3 | PASS | **(b)** Hola tokens during the outage: Bearer call 200, X-API-Key list 200 |
| OUT-A1 | 3 | PASS | **(a)** Gateway *restarted* during the outage: serving 631 ms later; no JWKS error in its log |
| OUT-A2 | 3 | PASS | **(a)** Gateway *created and started from nothing* during the outage: serving 866 ms later, 0 restarts |
| OUT-C2 | 3 | PASS | **(c)** Adapter restarted during the outage **on a new IP** (squatter holds the old one): every request 503 while it starts; Hola tokens 200 again 2.8 s later (within `dns.maxTtl: 5s`); OAuth **503** `jwks-unavailable` (cold JWKS cache) |
| OUT-D | 3 | PASS | **(d)** Authentik started again: OAuth 200 6.6 s after `docker start`, no action on gateway or adapter (gateway restart count 0); same pre-outage token reused |
| HDR-EXACT | 5 | PASS | Route list + per-target lists (exact names): none of 26 hostile/identity headers (`x-authentik-*` ×12, `x-forwarded-*` ×8, `x-real-ip`, `forwarded`, `cookie`, `proxy-authorization`, `x-api-key`, `x-hola-identity-secret`) reaches either upstream, with Bearer and with X-API-Key; upstream `Authorization` = `Bearer <gateway file token>` only |
| HDR-WILDCARD | 5 | **FAIL (finding)** | `remove: [x-authentik-*, x-forwarded-*]` is **accepted** by `--validate-only` and hot reload, and **does nothing**: all 12 `x-authentik-*` and 5 `x-forwarded-*` headers reach both upstreams |
| HDR-ROUTE-ONLY | 5 | PASS | Route-level exact list alone also cleans the MCP fan-out requests |
| HDR-TARGET-ONLY | 5 | PASS | Per-target lists alone (no route list) also clean |
| HDR-TARGET-AUTHZ | 5 | **FAIL (finding)** | Adding `authorization` to a `backendAuth` target's own `remove` list deletes the gateway's credential: upstream sees no `Authorization`, 401 |
| PREFIX-SINGLE | 1 | PASS | `prefixMode: always` with one target: 8 tools, all `7c1e5a90_*` |
| RATE | 1 | PASS | `localRateLimit` 3/60 s: calls 4–6 rejected (`isError`), exactly 3 upstream `tools/call` |
| CIDR-ROUTE | 1 | INFO | Contrast: the CIDR rule as *route* `authorization` (the earlier template) runs after `extAuthz`: from an app network a valid token → 403, an invalid one → 401, adapter called twice — an app can test credentials |
| ROUTESFORM-RUN | 1 | PASS | The `gateways:` + `routes:` form, applied by hot reload, serves the same 16 tools and calls |
| HOST-DNS | 6 | PASS | From a container on both app networks (500 lookups/name): `mcp-<deploymentId>` and `<project>-mcp-1` each always resolve to their own deployment; bare `mcp` always to deployment 1; the 80-char container name → `ENOTFOUND` |
| HOST-GW-VALIDATE | 6 | PASS | Six-target variant (2 aliases, 2 container names, 1 >63-char name, bare name) validates and applies; the long-name target contributes 0 tools (failOpen) |
| HOST-ALIAS | 6 | PASS | Hola-injected alias `mcp-<deploymentId>` (40 chars): **100/100 per deployment** |
| HOST-CNAME | 6 | PASS | Compose container name `<project>-mcp-1` (57 chars here): **100/100 per deployment** |
| HOST-CNAME-LONG | 6 | **FAIL (finding)** | An 80-char container name is not resolvable (one DNS label ≤ 63): 100/100 `failed to send message`. Hola's `hola-<uuid>-<service>-1` is 44 + len(service) chars → services named > 19 chars cannot be addressed this way |
| HOST-BARE | 6 | **FAIL (finding)** | Bare `mcp` (ISO-4): 100/100 to deployment 1; deployment 2 is unaddressable — resolution follows network order, silently |
| HOST-ALIAS-SPOOF | 6 | **FAIL (finding)** | Deployment 1's `db` adds alias `mcp-<deployment 2>` on its own network: **100/100 of deployment 2's calls land on deployment 1's `db`** (with the gateway's own upstream bearer). The reverse direction (spoofer on the lexically later network) is harmless, 100/100 correct |
| HOST-RECREATE | 6 | PASS | Deployment 1's `mcp` recreated on a new IP: 2 errors, then correct within 613 ms; never deployment 2; 20/20 afterwards for both naming schemes |
| DNS-NO-MAXTTL | 1, 3 | **FAIL (finding)** | Same config without `config.dns.maxTtl`: Docker DNS TTL is **600 s** and the gateway honours it; after the adapter comes back on a new IP every request is 503 for the whole 90 s observed (356/356) — would last up to 10 min |
| RESTORE | 1 | PASS | Main config re-applied via validate → atomic write → confirm (487 ms) |
| SEC-ROTATE | 4 | PASS | uid 1500 rotates deployment 1's credential under layout B: 401 until the gateway file is renamed in, then recovered 336 ms later, no restart |

Not run here: real MCP clients, arm64, IPv6 hosts, Podman, a Hola server that runs non-root
(simulated by the uid-1500 writer), and the production `hola` network/Traefik config (stand-ins).

## Where each setting lives (v1.8.1, `binds` form)

All paths are under `crates/agentgateway/src/` at tag `v1.8.1`. Lines in the right column are in
[`evidence/gateway.config.validated.yaml`](./evidence/gateway.config.validated.yaml).

| Setting | YAML location | Source | Config line |
|---|---|---|---|
| `enableIpv6: false` | `config.enableIpv6` | `lib.rs:166` (`RawConfig`) | 15 |
| admin / stats / readiness on unix sockets | `config.adminAddr`, `config.statsAddr`, `config.readinessAddr` (`unix:/…`) | `lib.rs:215`, `:219`, `:225` | 16–18 |
| storage read-only | `config.storage.mode: readOnly` | `lib.rs:180` → `RawStorageConfig` `:562-565`, `ConfigStoreMode::ReadOnly` `:576` | 19 |
| DNS re-resolution bound (new, see findings) | `config.dns.maxTtl` | `lib.rs:154-158` (`RawDnsConfig.max_ttl`), applied `client/dns.rs:96` | 20 |
| front-CIDR rule (connection level) | `frontendPolicies.networkAuthorization.rules[].allow` (CEL on `source.address`) | `types/local.rs:3133,3145`; `types/frontend.rs:287`; enforced `proxy/gateway.rs:930-931`, before any route policy | 23–28 |
| listener / route list | `binds[].listeners[].routes[]` — documented "Deprecated; usage of `gateways` and `routes` is recommended" | `types/local.rs:369-374`, `LocalBind` `:1296`, listener `routes` `:1392` | 29–32 |
| same, recommended form | top-level `gateways:` + `routes:` (validated and served: CFG-ROUTESFORM-VALIDATE, ROUTESFORM-RUN) | `types/local.rs:417`, `:420` | — |
| PRM document | route `policies.directResponse` | `types/local.rs:3193` | 37–40 |
| adapter = only allow/deny path | route `policies.extAuthz` (`host`, `protocol.http.path`, `metadata`, `includeRequestHeaders`, `failureMode`) | `types/local.rs:3248`; `http/ext_authz.rs:186-199`, `FailureMode` `:95-103` | 47–56 |
| per-profile tool authorization | route `policies.mcpAuthorization.rules` on `extauthz.profile`, `mcp.tool.name` (unprefixed) | `types/local.rs:3202` | 59–62 |
| rate limit | route `policies.localRateLimit[]` | `types/local.rs:3230` | 64–65 |
| idle timeout | route `policies.timeout.responseIdleTimeout` | `types/local.rs:3279`; `http/timeout.rs:46` | 67 |
| route header strip | route `policies.requestHeaderModifier.remove` | `types/local.rs:3173`; `http/filters.rs:51` | 69–70 |
| stateless | backend `mcp.statefulMode: stateless` | `types/local.rs:2022` (`McpStatefulMode` `:2010`) | 74 |
| prefix always | backend `mcp.prefixMode: always` | `types/local.rs:2025`; `types/agent.rs:1949` | 75 |
| fail open | backend `mcp.failureMode: failOpen` | `types/local.rs:2029` | 76 |
| short target ids | `mcp.targets[].name` | `types/local.rs:2052-2055` | 79, 89 |
| upstream bearer from a file | `targets[].policies.backendAuth.key.file` | `types/local.rs:2063` → `SimpleLocalBackendPolicies.backend_auth` `:2887` | 82, 92 |
| per-target header strip | `targets[].policies.requestHeaderModifier.remove` | `types/local.rs:2875` | 87–88, 93–94 |

Order that matters, from source and confirmed by the gates: connection-level
`networkAuthorization` (`proxy/gateway.rs:930`) → route `extAuthz` (`proxy/httpproxy.rs:284`) →
route `authorization` (`:289`) → … → route `requestHeaderModifier` (`:373`) → per backend:
`backendAuth` (`:471-472`) **then** the backend `requestHeaderModifier` (`:478`).
`HeaderModifier.remove` is a `Vec<HeaderName>` applied with `headers.remove(k)` per entry
(`http/filters.rs:51`, `:73-74`, `:96-97`): exact names only; `x-authentik-*` is a legal header
name, so validation cannot flag it.

Nothing in the gap list was inexpressible. The one setting the earlier template had in the wrong
place is the front-CIDR rule (route `authorization` → `frontendPolicies.networkAuthorization`).

## Findings

1. **Header wildcards are silently ignored** (HDR-WILDCARD). Emit exact names; the validated list
   is in `configs/gateway.binds.tmpl.yaml` (27 names on the route, 26 per target). A contract test
   must compare the rendered list with Traefik's and Authentik's actual header set; a new
   `x-authentik-*` header from an Authentik upgrade would pass silently otherwise.
2. **Never put `authorization` in a `backendAuth` target's `remove` list** (HDR-TARGET-AUTHZ):
   `backendAuth` runs first and the strip deletes the gateway's own credential. The client's
   `Authorization` is removed by the route list (HDR-ROUTE-ONLY) and overwritten by `backendAuth`.
   For a target *without* `backendAuth`, `authorization` stays in its list.
3. **The front-CIDR rule belongs in `frontendPolicies.networkAuthorization`**, not route
   `authorization` (CIDR-NETAUTHZ vs CIDR-ROUTE). As a route rule it runs after `extAuthz`, so an
   app on an attached network can tell a valid credential (403) from an invalid one (401).
4. **`config.dns.maxTtl` is required** (DNS-NO-MAXTTL, OUT-C2, HOST-RECREATE). Docker's embedded
   DNS answers with TTL 600 s and agentgateway caches for the TTL. Without a cap, an adapter or
   upstream that comes back on a different IP is unreachable for up to ten minutes; with
   `maxTtl: 5s` it recovered in 2.8 s (adapter) and 0.6 s (upstream). `config` is read at startup
   only, so this setting needs a gateway restart to change.
5. **The `binds` form is deprecated in v1.8.1** (`types/local.rs:373`). Both forms validate and
   serve the same; slice 03 should render `gateways:` + `routes:`.
6. **The admin socket is usable only by root or uid 65532** (ADMIN-SOCK-NONROOT). Today's Hola
   server runs as root (`packages/server/Dockerfile` has no `USER`), so this is not blocking; a
   non-root Hola server would need the gateway to run with Hola's gid or a socket-proxy.
7. **Upstream host names** (gap 6): the bare service name is ambiguous (HOST-BARE, ISO-4 again);
   both the container name and the Hola-injected alias route correctly 100/100 and survive a
   recreate on a new IP; the container name breaks for service names over 19 characters
   (HOST-CNAME-LONG); **both** can be captured by an app that declares the same string as an alias
   on a network that sorts earlier (HOST-ALIAS-SPOOF shows it for the alias; a container name is
   just as much a DNS name).

## Recommendations

**Upstream host (gap 6): the Hola-injected per-deployment alias `mcp-<deploymentId>`**, added by
Hola to the declared service on the app's default network exactly as `attachRoutingAlias` adds
Traefik's routing alias today (`compose-network.ts`; the alias is fixed-length — 40 characters —
whatever the service is called). Two conditions, both mandatory because HOST-ALIAS-SPOOF shows the
capture is real:

- Hola refuses (at compose validation and in the reconciler's refusal pass) any app-declared
  `aliases`, `hostname`, `container_name` or service name matching `mcp-<uuid>` or any other
  reserved platform name — the same rule `refusalReason` already applies to platform container
  names.
- Before rendering, Hola resolves the planned host against every network the gateway is attached
  to and refuses to render a target whose name exists on more than one (status
  `host-ambiguous`), as attachment-row.md proposed.

The container name `hola-<deploymentId>-<service>-1` is the second choice: it needs no compose
injection but fails for service names over 19 characters and needs the same two guards.

**Owner-only secret files (gap 4)** — least privilege that a non-root Hola can build and
maintain alone (layout B, measured):

| Path (under Hola's data dir) | Owner:group | Mode | Mounted into |
|---|---|---|---|
| `…/mcp/` | hola:hola | `0700` | — |
| `…/mcp/gateway/` | hola:`hola-mcp-gw` | `2750` (setgid) | gateway, read-only, at `/run/secrets/hola-mcp` |
| `…/mcp/gateway/<targetId>.token` | hola:`hola-mcp-gw` | `0440` | via the directory |
| `…/mcp/adapter/` | hola:`hola-mcp-auth` | `2750` | adapter, read-only |
| `…/mcp/adapter/tokens.json`, `introspection.secret` | hola:`hola-mcp-auth` | `0440` | via the directory |

The gateway runs as uid 65532 with `--group-add <hola-mcp-gw gid>`; the adapter as its own uid
with `--group-add <hola-mcp-auth gid>`. Each consumer reads exactly its own files and nothing else
(SEC-B-CROSS, SEC-B-GW-NOREAD-STORE); app uids read nothing. Because today's Hola server runs as
root, layout C (each consumer's files `chown`ed to its uid, `0400`, directory `0700`) also works
(SEC-C) and needs no shared gid; it stops working the day Hola drops root (SEC-ROOTCHOWN). B is
recommended because it holds in both cases. Neither is the literal Decision 4 wording.

## Blocker for the owner

> **Resolved 2026-12-17.** The owner chose arrangement B (a per-consumer group: `0440` files in
> `2750` setgid directories, `--group-add` on the consumer). It is recorded in
> [spec.md](../../spec.md) FR-053 and [gateway-config.md](../../contracts/gateway-config.md). The
> measurements below are kept as the evidence for that decision.

**Decision 4 says "`0600` files, `0700` directories, readable by Hola … mounted read-only into the
gateway".** Measured (SEC-LITERAL): a file that is `0600` and owned by Hola's uid cannot be read by
the gateway's uid 65532; `--validate-only` refuses the config and the gateway would not start.
The decision cannot be implemented as worded. Two arrangements work (above); both keep the files
unreadable to apps and to each other, but neither is literally `0600`/`0700` owned by Hola
(B: `0440`/`2750` with a per-consumer group; C: `0400`/`0700` owned by the consumer, needs a root
writer). This PoC does not choose between them for the owner; the documents record B as the
measured recommendation and mark the wording as pending the owner's confirmation.

## Files

- `run.sh` — setup, evidence collection, secret-hygiene grep, teardown.
- `scripts/checks.mjs` — every gate; writes `evidence/results.{json,md}` and the validated config.
- `configs/gateway.binds.tmpl.yaml` — the one gateway config under test (`__X__` placeholders,
  `# begin:/# end:` blocks are what variant gates replace).
- `configs/platform.compose.yaml`, `configs/traefik-dynamic.yml` — Postgres, Authentik, Traefik.
- `apps/app.compose.yaml` — one deployment of the app (run twice).
- `adapter/adapter.mjs` — the revised Hola auth adapter (derived from `poc/auth/fixtures/adapter/`):
  `Bearer hola_mcp_…` and `X-API-Key`, verifier = `sha256(<secret>)` looked up by `<id>`,
  constant-time compare, `expiresAt`, `revoked`, store re-read on inode/mtime/size change, 503 when
  the store is unreadable; JWT path unchanged (JWKS + introspection with a 2 s cache).
- `evidence/` — `results.json`, `results.md`, `gateway.config.validated.yaml`,
  `adapter.jsonl` (last 300 decisions; no token material), `gateway-log-excerpt.txt`
  (warnings/errors, addresses and tokens redacted), `log-counts.txt`.
