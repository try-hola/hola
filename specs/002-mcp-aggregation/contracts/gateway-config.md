# Generated agentgateway configuration (AGREED 2026-12-17)

> **AGREED between slices 03 and 04 on 2026-12-17 (design pass): interfaces 2 (config generation)
> and 3 (secret file layout) of [plan.md](../plan.md#interfaces-slices-03-and-04-must-agree-before-either-merges).
> NOT YET IMPLEMENTED.** What is agreed: the renderer input type and module path (§ Renderer input),
> the rendering rules that refine the validated template (§ Rendering rules), the apply protocol as
> refined below, and the secret file layout with its volumes, owners, modes and gids. The PoC
> evidence below still governs every key; anything the PoC did not exercise is marked NOT RUN and
> is a gate in tasks-slice03.md, never a claim.

> *(Earlier banner, kept for history.)* **PROPOSED, NOT YET SUPPORTED — VALIDATED AS A WHOLE 2026-12-17.** This is the template slice 03's
> renderer is expected to produce for agentgateway v1.8.1. The combined PoC
> ([`poc/combined/`](../poc/combined/README.md)) rendered exactly this shape, passed it through the
> pinned image's `--validate-only` with the secret files mounted as uid 65532 (CFG-VALIDATE), ran
> it, and gated every setting on the running gateway (55 gates, `evidence/results.json`). The
> rendered file is [`poc/combined/evidence/gateway.config.validated.yaml`](../poc/combined/evidence/gateway.config.validated.yaml);
> its source template is [`poc/combined/configs/gateway.binds.tmpl.yaml`](../poc/combined/configs/gateway.binds.tmpl.yaml).
> It is still an interface proposal: names, paths and values may change in slice 03, which must
> keep every gate green. Owner: slice 03 (renderer), slice 04 (adapter route and secrets).
>
> *(History: the 2026-12-16 version of this file was assembled from two PoC configs and flagged
> "not validated as a whole"; it put the front-CIDR rule in route `authorization`, stripped only
> `cookie`/`authorization`/`x-api-key` on the route, forwarded `mcp-session-id` to the adapter and
> had no `dns` section. Each of those changed for a measured reason, cited inline below.)*

## Renderer input (AGREED 2026-12-17)

The renderer is a pure function in the shared foundation's sibling module, owned by slice 03:
`renderGatewayConfig(input: McpRenderInput): string` in
`packages/server/src/services/core/mcp/render.ts`. Its input type is foundation-owned
(`packages/server/src/services/core/mcp/types.ts`, tasks-slice03.md T101), so slice 04 builds the
profile half against the same type before slice 03's renderer exists.

```ts
export const MCP_GATEWAY_PORT = 3000;
export const MCP_ADAPTER_PORT = 9001;

export interface McpRenderInput {
  /** Monotonic; rendered as the `mcp` route's name `hola-mcp-g<generation>` (the confirmation marker). */
  generation: number;
  /** IPv4 subnets of the `hola` network, read from Docker at render time; empty → no render. */
  frontCidrs: string[];
  /** The adapter's IPv4 address on `hola`, read at render time (FR-059); never a name. */
  adapter: { ip: string; port: typeof MCP_ADAPTER_PORT };
  /** RFC 9728 document; absent (HOLA_AUTH_MODE=none, or OAuth not provisioned) → no PRM route. */
  prm?: { resource: string; authorizationServers: string[]; scopesSupported: ['hola:mcp'] };
  limits: { rateLimitPerMinute: number; responseIdleTimeoutSeconds: number };
  /** Desired targets whose address (and, for bearer, credential file) is in hand this pass. */
  targets: McpRenderTarget[];
  /** From McpProfileSource (slice 04). Grants naming a target absent from `targets` are not rendered. */
  profiles: McpRenderProfile[];
}

export interface McpRenderTarget {
  targetId: string;            // [a-z2-7]{10,12}; rendered as the target name and the tool prefix
  ip: string;                  // IPv4 read from the service's own endpoint this pass (D02-7, FR-059)
  port: number;
  path: string;                // concrete path from the consented snapshot
  auth: 'none' | 'bearer';     // bearer → backendAuth.key.file /run/secrets/hola-mcp/<targetId>.token
  deploymentId: string;        // status/audit only; never rendered
  endpointId: string;          // status/audit only; never rendered
}

export type McpRenderToolScope = { kind: 'all' } | { kind: 'tools'; names: string[] };
export interface McpRenderProfile { id: string; grants: { targetId: string; tools: McpRenderToolScope }[] }
```

Determinism: targets sorted by `targetId`, profiles by `id`, tool names sorted; identical input →
byte-identical output (golden test). The renderer asserts every `targetId`, profile id, tool name,
IP and CIDR against its grammar and throws on a violation, so no input can inject policy text.

## Rendering rules (AGREED 2026-12-17)

These refine the validated template below; each is a gate in tasks-slice03.md.

1. **Form.** Render `gateways: { default: { port: 3000 } }` + top-level `routes:` (the
   `toRoutesForm` shape, CFG-ROUTESFORM-VALIDATE, ROUTESFORM-RUN), not the deprecated `binds`.
2. **Generation marker.** The `/mcp` route is named `hola-mcp-g<generation>`; confirmation looks
   for that string in `/config_dump` (the PoC's marker method, `poc/combined/scripts/checks.mjs:150-158`).
3. **Adapter address.** `extAuthz.host` is `<adapter.ip>:9001`. `includeRequestHeaders` is exactly
   `[authorization, x-api-key, origin]` (`mcp-session-id` is dropped: stateless, STATELESS).
   *(2026-12-29, plan R15: `origin` added, so the adapter can refuse a browser origin with 403;
   [auth-adapter-extauthz.md](./auth-adapter-extauthz.md) row 0.)*
4. **Target scoping.** Every rendered target carries
   `condition: 'extauthz.profile in ["<p1>", "<p2>"]'` listing the profiles that hold a current grant
   on it (possibly `[]`). COND-1 proved target exclusion before contact with `apiKey.profile`; with
   `extauthz.profile` it is NOT RUN (gate COND-EXTAUTHZ, joint suite).
5. **Tool scoping.** One `mcpAuthorization` rule per (profile, grant):
   `extauthz.profile == "<p>" && mcp.tool.target == "<targetId>"` for `all`, plus
   `&& mcp.tool.name in ["<a>", "<b>"]` for `tools` (names unprefixed, AUTHZ-DENY). The
   `mcp.tool.target` variable is NOT RUN on v1.8.1 (gate CEL-TARGET, slice 03 real-gateway suite);
   if it does not exist, `tools` scopes cannot be rendered and slice 04 refuses them at grant time
   until it is resolved — a BLOCKER for slice 04's narrow-grant acceptance, never a silent widening.
6. **Method scope.** No rule grants anything but tools; resources, prompts, tasks, sampling,
   elicitation and extension methods must be refused (gate DENY-METHODS, NOT RUN).
7. **PRM.** The `mcp-prm` route is rendered only when `prm` is present.
8. **Limits.** `localRateLimit` from `limits.rateLimitPerMinute` (`fillInterval: 60s`),
   `timeout.responseIdleTimeout` from `limits.responseIdleTimeoutSeconds`. No `retry` policy is
   ever rendered. Over the rate limit the gateway answers with an MCP error, not HTTP 429
   (agentgateway v1.8.1 `crates/agentgateway/src/mcp/mod.rs:299-355` `jsonrpc_error_body`,
   `:410-485` `maybe_convert_mcp_error`): a JSON-RPC request with an id gets HTTP 200 with
   error `-32003` "rate limit exceeded" and `data: { limit, remaining, retryAfterSeconds }`;
   `tools/call` instead gets HTTP 200 with an `isError` result whose text reads "rate limit
   exceeded (retry after Ns; limit L, remaining R)", the form of the MCP specification's own
   rate-limit example; only a message without an id (a notification, a batch) gets HTTP 429 with
   `Retry-After`. Every answer carries `x-ratelimit-limit`, `x-ratelimit-remaining` and
   `x-ratelimit-reset`. A refused request never reaches an upstream. The owner kept this answer
   on 2026-12-29 (option A). The in-flight cap (`maxInFlightRequests`) is a Traefik middleware
   and still refuses with HTTP 429. No `maxBufferSize` is rendered, so an upstream's JSON answer is
   read up to `DEFAULT_BUFFER_LIMIT`, 2,097,152 bytes (`crates/http/src/lib.rs:56`, `:92-98`;
   `mcp/upstream/streamablehttp.rs:140-151`). Up to and including that size it is delivered; one
   byte more is HTTP 500 with JSON-RPC `-32603` "failed to send message" (`mcp/session.rs:478`,
   `mcp/mod.rs:288`, `:378-379`, `proxy/mod.rs:641`). An SSE answer is not bounded
   (`streamablehttp.rs:132-139`). In a `tools/list` fan-out (`failureMode: failOpen`) a target whose
   answer is over the bound is skipped and the list answers 200 without it. The owner kept this
   bound, documented, on 2026-12-30 (#816, option 1); pinned by `mcp-gateway-bounds.it.ts` and
   `mcp-gateway.it.ts`.
9. **Front rule.** `frontendPolicies.networkAuthorization` allows `cidr(...)` for each of
   `frontCidrs`, joined with `||`.

`renderBootstrapConfig()` (same module) returns the generation-0 document: the same `config:`
section, a front rule that allows nothing (`false`), and a `/mcp` route answering `directResponse`
503 with no backend. The stack's `mcp-init` one-shot writes it inline (the bundle ships nothing
beside the compose file, as `contracts` already does) only when no `config.yaml` exists, so the
gateway can start before Hola's first render; a hermetic test asserts the inline text equals
`renderBootstrapConfig()` byte for byte (gate BOOTSTRAP-VALIDATE runs it through `--validate-only`).

Sources: `poc/combined/` (the validated whole), `poc/gateway/configs/hardened.yaml` and
`main.yaml`, `poc/auth/config/agentgateway/config.tmpl.yaml`, `poc/gateway/README.md` § Spec
revision recommendations 4–13. Source locations below are in agentgateway `v1.8.1`
(`b22a72a0…`), paths under `crates/agentgateway/src/`.

## Template

`${…}` placeholders are filled by Hola from its own state. No placeholder ever carries a secret
value: upstream credentials are referenced by file path, client credentials never appear (the
adapter holds verifiers).

```yaml
# AGREED 2026-12-17 (validated shape; rendered in the routes form, rule 1) — generated by Hola; do not hand-edit. agentgateway v1.8.1 (pinned by index digest).
config:                                               # read at startup only (types/local.rs:362-368)
  enableIpv6: false                                   # README rec. 13; IPv6-less hosts
  adminAddr: unix:/run/agentgateway/admin.sock        # ADMIN-2: off every Docker network
  statsAddr: unix:/run/agentgateway/stats.sock        # ISO-3b: metrics carry tool names
  readinessAddr: unix:/run/agentgateway/ready.sock
  storage: { mode: readOnly }                         # POST /api/config → 403 (SOCKETS)
  dns: { maxTtl: 5s }                                 # Docker DNS TTL is 600 s (DNS-NO-MAXTTL)
frontendPolicies:
  networkAuthorization:                               # connection level, before any route policy
    rules:
    - allow: 'cidr("${FRONT_CIDR}").containsIP(source.address)'   # CIDR-NETAUTHZ
binds:                                                # v1.8.1: "Deprecated; use gateways + routes"
- port: 3000
  listeners:
  - routes:
    # RFC 9728 protected-resource metadata, served by the gateway itself (no Authentik call).
    - name: mcp-prm
      matches:
      - path: { exact: /.well-known/oauth-protected-resource/mcp }
      policies:
        directResponse:
          status: 200
          body: '${PRM_JSON}'           # {resource, authorization_servers, scopes_supported, bearer_methods_supported}
    - name: mcp
      matches:
      - path: { exact: /mcp }
      policies:
        extAuthz:                        # the ONLY allow/deny path (no jwtAuth/mcpAuthentication/apiKey)
          host: ${ADAPTER_HOST}:9001     # AGREED: the adapter's IP on `hola`, read at render time (rule 3, FR-059)
          protocol:
            http:
              path: '"/check"'
              metadata:
                profile: 'json(response.body).profile'
                principal: 'json(response.body).principal'
          includeRequestHeaders: [authorization, x-api-key, origin]
          failureMode: { denyWithStatus: 503 }   # adapter unreachable or starting => 503
        mcpAuthorization:
          rules: ${PROFILE_RULES}        # generated, default-deny; CEL on extauthz.profile and the
                                         # UNPREFIXED mcp.tool.name (AUTHZ-DENY, TOK-PRESENT)
        localRateLimit:
        - { maxTokens: ${RL_TOKENS}, tokensPerFill: ${RL_TOKENS}, fillInterval: ${RL_INTERVAL}, type: requests }
        timeout: { responseIdleTimeout: ${IDLE_TIMEOUT} }   # TIME-2: the only bound on a streamed call
        requestHeaderModifier:
          remove: [authorization, ${STRIP_HEADERS}]        # route list: client credential + identity
      backends:
      - mcp:
          statefulMode: stateless        # Decision 6; SESS-6; STATELESS
          prefixMode: always             # AGG-3; PREFIX-SINGLE (one target still prefixed)
          failureMode: failOpen          # FAILC-1; FAILOPEN
          targets: ${TARGETS}            # one entry per active, consented endpoint (below)
```

The `gateways:` + `routes:` form of the same document validated and served identically
(CFG-ROUTESFORM-VALIDATE, ROUTESFORM-RUN); because v1.8.1 documents `binds` as deprecated
(`types/local.rs:373`), slice 03 SHOULD render that form. The PoC's mechanical transform is
`toRoutesForm` in `poc/combined/scripts/checks.mjs`.

### Where each key lives (v1.8.1 source)

| Key | Source |
|---|---|
| `config.enableIpv6` / `adminAddr` / `statsAddr` / `readinessAddr` | `lib.rs:166`, `:215`, `:219`, `:225` |
| `config.storage.mode` | `lib.rs:180`, `RawStorageConfig` `:562-565`, `ReadOnly` `:576` |
| `config.dns.maxTtl` | `lib.rs:154-158`; cache cap applied `client/dns.rs:96` |
| `frontendPolicies.networkAuthorization` | `types/local.rs:3145`; `types/frontend.rs:287`; enforced `proxy/gateway.rs:930-931` |
| `binds[].listeners[].routes[]` | `types/local.rs:369-374`, `:1296`, `:1392` |
| `gateways:` / `routes:` | `types/local.rs:417`, `:420` |
| route `directResponse`, `mcpAuthorization`, `authorization`, `localRateLimit`, `extAuthz`, `timeout`, `requestHeaderModifier` | `FilterOrPolicy`, `types/local.rs:3193`, `:3202`, `:3208`, `:3230`, `:3248`, `:3279`, `:3173` |
| `extAuthz.failureMode`, `includeRequestHeaders` | `http/ext_authz.rs:95-103`, `:186-199` |
| `mcp.statefulMode` / `prefixMode` / `failureMode` | `types/local.rs:2022`, `:2025`, `:2029` (`McpPrefixMode` `types/agent.rs:1949`) |
| `targets[].policies.backendAuth` / `.requestHeaderModifier` | `types/local.rs:2063` → `SimpleLocalBackendPolicies` `:2887`, `:2875` |
| `requestHeaderModifier.remove` semantics | `http/filters.rs:51` (`Vec<HeaderName>`), applied `:73-74`, `:96-97` (exact `headers.remove`) |

Evaluation order (source, confirmed by gates): `networkAuthorization` (connection) → route
`extAuthz` (`proxy/httpproxy.rs:284`) → route `authorization` (`:289`) → … → route
`requestHeaderModifier` (`:373`) → per target `backendAuth` (`:471-472`) → per target
`requestHeaderModifier` (`:478`).

Never generated (each is a defect if it appears):

- `jwtAuth`, `mcpAuthentication` or `apiKey` on the `/mcp` route, or any JWKS URL. With the adapter
  there is no in-gateway token validation and no startup dependency on Authentik (CFG-NO-JWKS,
  OUT-A1, OUT-A2). `jwtAuth` beside `mcpAuthentication` silently replaces it (GW9).
- `mcpAuthentication.provider: authentik` (D4, E2E4: rewrites metadata and opens a registration
  endpoint).
- Any TCP `adminAddr`, `statsAddr` or `readinessAddr`.
- The front-CIDR rule as route `authorization`: it runs after `extAuthz`, so an app on an attached
  network learns whether a credential is valid (403) or not (401) (CIDR-ROUTE).
- A `config` section without `dns.maxTtl` (DNS-NO-MAXTTL: 503 for ≥ 90 s, up to 600 s, after the
  adapter returned on a new IP; 2.8 s with the cap, OUT-C2).
- A wildcard in any `remove` list (HDR-WILDCARD: accepted, removes nothing).
- `authorization` in the `remove` list of a target that has `backendAuth` (HDR-TARGET-AUTHZ).
- A target without a `requestHeaderModifier` (UPAUTH-2a).
- A `condition` on a target derived from manifest data.

### Target entry

```yaml
# AGREED 2026-12-17 — one per desired endpoint whose address (and bearer credential) is in hand.
- name: ${TARGET_ID}                   # [a-z2-7]{10,12}, derived and persisted (FR-055); re-minted on a service change
  condition: 'extauthz.profile in [${GRANTING_PROFILES}]'   # rule 4; Hola-generated, never manifest data
  mcp: { host: "http://${TARGET_HOST}:${PORT}${PATH}" }   # TARGET_HOST: the endpoint IP the reconciler read, or a verified-unique `mcp-<deploymentId>` (FR-059); attachment-row.md; never from the manifest
  policies:
    backendAuth: { key: { file: /run/secrets/hola-mcp/${TARGET_ID}.token } }   # only when auth.mode = bearer
    requestHeaderModifier:
      set: { host: "${TARGET_IP}:${PORT}" }   # amendment 2026-12-20 (slice 06): the target's own authority, never the client's
      remove: ${TARGET_STRIP_HEADERS}  # STRIP_HEADERS, plus `authorization` ONLY when there is no backendAuth
```

### Strip lists

Exact names only; `remove` is a list of literal header names and a `*` entry is a legal (useless)
name (HDR-WILDCARD). The lists the combined PoC proved (HDR-EXACT: none of these reached either
upstream with a Bearer or an X-API-Key presentation; upstream `Authorization` was the gateway's
file bearer only):

- `STRIP_HEADERS` (26): `proxy-authorization`, `cookie`, `x-api-key`, `x-hola-identity-secret`,
  `x-authentik-username`, `x-authentik-groups`, `x-authentik-entitlements`, `x-authentik-email`,
  `x-authentik-name`, `x-authentik-uid`, `x-authentik-jwt`, `x-authentik-meta-jwks`,
  `x-authentik-meta-outpost`, `x-authentik-meta-provider`, `x-authentik-meta-app`,
  `x-authentik-meta-version`, `x-forwarded-for`, `x-forwarded-host`, `x-forwarded-port`,
  `x-forwarded-proto`, `x-forwarded-server`, `x-forwarded-prefix`, `x-forwarded-uri`,
  `x-forwarded-method`, `x-real-ip`, `forwarded`.
- Route list: `authorization` + `STRIP_HEADERS` (27). It alone already cleans the MCP fan-out
  requests (HDR-ROUTE-ONLY), and so do per-target lists alone (HDR-TARGET-ONLY); both are emitted.
- Per-target list: `STRIP_HEADERS`, plus `authorization` only for a target without `backendAuth`.
  `backendAuth` is applied **before** the target's header modifier, so stripping `authorization`
  there deletes the gateway's own credential (HDR-TARGET-AUTHZ: upstream 401).

A contract test renders every target and asserts its list, and a second test compares
`STRIP_HEADERS` with the headers Hola's Traefik middleware and Authentik's outpost actually set
(the `x-authentik-*` set grows with Authentik versions; a new one would otherwise pass silently).

## Apply protocol (FR-052)

*(AGREED 2026-12-17: steps 3, 5 and 6 refined as marked; implemented by slice 03's
`RealMcpGatewayService.apply` in `packages/server/src/services/core/mcp/gateway.ts`.)*

1. Render the candidate to a temp file in the config directory.
2. Run the **same pinned image** with `--validate-only` against it, **as the gateway's own uid and
   groups**, with the real secret files and session environment mounted (CFG-VALIDATE: validation reads key files and fails on a
   missing one). Non-zero exit → keep the current file, report, stop. When that candidate narrows
   a profile (step 3's `narrowedProfiles`), the kept file is wider than what is wanted, so those
   profiles are barred at the candidate's generation first (lowered by a later confirmed
   generation); if the bar cannot be written either, the gateway is stopped as in step 8.
3. Before a **narrowing** change (target removed, consent withdrawn, profile narrowed, token
   revoked in a way only config can express): raise the withdrawal barrier (adapter/route deny for
   the affected scope) first. *(AGREED: the barrier is `McpAdapterStoreWriter.raiseBarrier(affected,
   generation)` — [adapter-store.md](./adapter-store.md); "affected" = every profile whose rendered
   reach in the candidate is not a superset of its reach in the last confirmed generation, computed
   by the pure `narrowedProfiles(applied, candidate)`; unknown applied state (first apply of a
   server lifetime) bars every profile.)*
4. Rename the candidate into place (atomic).
5. Poll `configReload` over `unix:/run/agentgateway/admin.sock` until
   `synchronized == true && lastError == null`, bounded. Optionally compare `/config_dump`
   targets and policies with the intended set (agentgateway exposes no generation counter).
   (Measured: confirmation 0.4–0.6 s after the rename in every variant gate of the combined PoC.)
6. Not confirmed within the bound → MCP status `degraded`, barrier stays up, readiness of the
   MCP feature fails closed (the process readiness endpoint stays 200 on a rejected config, so it
   is never the signal; RELOAD-2).
7. *(AGREED.)* Confirmed → `lowerBarrier(generation)`, then delete the credential files of targets
   no longer rendered, then persist `applied = {generation, sha256}` in `config/mcp/gateway-state.json`.
   The confirmation bound is 5 s; retries back off 1 s → 60 s; every lifecycle-triggered request
   coalesces into the running apply.
8. *(AGREED.)* If step 3 failed (the store could not be written) and step 5 does not confirm within
   the bound, Hola stops the gateway container (`stopped-fail-closed`) and starts it again only
   after a later candidate has passed step 2 and been written.
   *(2026-12-18, owner decision on #745: the stop is remembered. Before the stop is attempted, Hola
   writes `stoppedForSafety: { at, generation }` into `config/mcp/gateway-state.json` (atomically; a
   record that cannot be written does not keep the gateway running). After a Hola restart that
   finds the record, boot keeps `barAll` in force and the first apply renders the current desired
   configuration, validates and writes it, starts the container, and confirms it as in steps 2–7;
   the record is removed only by that confirmation. A start that cannot be confirmed stops the
   container again and keeps the record, and the status reads `stopped-fail-closed`. The same path
   serves a later candidate within one process lifetime. A stopped container with no record was
   stopped by someone else: Hola never starts it, and the status reads `gateway-stopped`. So a
   fail-closed stop finds a container already stopped with no record of Hola's, it makes no stop
   and writes no record (the container serves nothing, and a record would have Hola start it); a
   pass with nothing to apply reports a container stopped since as `gateway-stopped` too. A record
   write that fails (before the stop, or the one that removes it) is tried again by every later
   pass, and a record that is not `{ at: <ISO time>, generation: <integer ≥ 0> }` is ignored.)*

## Secret file layout

AGREED 2026-12-17 (Decision 4, FR-053, layout B). New owner-only paths, separate from the release
manifests and from the existing per-app env files. Paths are relative to Hola's data directory
(`/data` in the stack). **Each consumer directory is the mount point of its own named volume**, so
neither the gateway nor the adapter ever mounts `hola-data` (which holds the admin key and every
app's environment); the server mounts all five under `/data/runtime/mcp/`.

| Volume (`name:` fixed) | Server mount | Consumer mount | Directory owner / mode | Files |
|---|---|---|---|---|
| `hola-mcp-gateway` | `/data/runtime/mcp/gateway` (rw) | gateway `/etc/agentgateway` (ro) | `root:root 0755` | `config.yaml` `0644`; `.candidate-<gen>.yaml` while validating |
| `hola-mcp-secrets` | `/data/runtime/mcp/secrets` (rw) | gateway `/run/secrets/hola-mcp` (ro) | `root:64990 2750` | `<targetId>.token` `0440 root:64990` |
| `hola-mcp-adapter` | `/data/runtime/mcp/adapter` (rw) | adapter `/etc/hola-mcp-auth` (ro) | `root:64991 2750` | `store.json`, `config.json`, `introspection.secret`, each `0440 root:64991` |
| `hola-mcp-usage` | `/data/runtime/mcp/usage` (ro) | adapter `/var/lib/hola-mcp-auth` (rw) | `65533:65533 0700` | `usage.json` `0600` (token ids and minutes only) |
| `hola-mcp-sockets` | `/data/runtime/mcp/sockets` (rw) | gateway `/run/agentgateway` (rw) | `65532:65532 0700` | `admin.sock`, `stats.sock`, `ready.sock` |

Identities (constants in `packages/server/src/services/core/mcp/types.ts`): gateway uid/gid
`65532`, supplementary group `hola-mcp-gw` = **64990**; adapter uid/gid `65533`, supplementary
group `hola-mcp-auth` = **64991**. The PoC used 1600/1601 for the two groups; only distinctness and
membership matter, and the high values keep clear of the host's and the images' system groups.
Owners and modes are set once per boot by the `mcp-init` one-shot service (root, the
`traefik:v3.5.6` image already used by `traefik-init`, so no extra pull) and re-asserted by Hola
on every write (`McpFileStore`, foundation T104). Volumes are declared in
`packages/compose/docker-compose.yml` with explicit `name:` so the server can pass them to the
`--validate-only` run by name.

**Decided 2026-12-17 (owner decision): layout B, per-consumer group.** Credential files are mode
`0440` in directories of mode `2750` (setgid), owned `root:<per-consumer group>`; the gateway
container joins that group via `--group-add`. Files are written atomically — temp file in the same
directory, owner and mode applied to the temp file, then `rename` — so hot reload never sees a
partially written or wrongly-moded file.

**Measured 2026-12-17 (combined PoC, gap 4).** Decision 4's literal wording — `0600` files and
`0700` directories owned by Hola — is **unreadable by the gateway** (uid 65532): `--validate-only`
fails with `failed to read from file …: Permission denied (os error 13)` (SEC-LITERAL). The table
below is the layout that was measured to work (layout B: SEC-LAYOUT, SEC-B, SEC-B-CONTROL,
SEC-B-CROSS, SEC-B-GW-NOREAD-STORE, SEC-ROTATE), with owner `root`.
*(The table below is the PoC-measured layout this agreement implements; 2026-12-17 deltas: the
adapter file `tokens.json` is now `store.json` ([adapter-store.md](./adapter-store.md)), the
adapter also gets `config.json` and a separate writable usage volume, and the gids are 64990/64991.)*

| Path | Owner:group / mode | Mounted into | Contents |
|---|---|---|---|
| `runtime/mcp/` | root:root `0700` | — | root of all MCP runtime material |
| `runtime/mcp/gateway/` | root:root `0755` (config only) | gateway at `/etc/agentgateway`, read-only | `config.yaml` (no secret values) |
| `runtime/mcp/gateway/config.yaml` | root `0644` | (via directory) | rendered config; written temp + rename |
| `runtime/mcp/secrets/` | root:`hola-mcp-gw` `2750` (setgid) | gateway at `/run/secrets/hola-mcp/`, read-only | — |
| `runtime/mcp/secrets/<target-id>.token` | root:`hola-mcp-gw` `0440` | (via directory) | the upstream bearer for one endpoint; rotated by atomic rename (SEC-ROTATE: recovered 336 ms after the rename, no restart) |
| `runtime/mcp/adapter/` | root:`hola-mcp-auth` `2750` | adapter, read-only | — |
| `runtime/mcp/adapter/store.json` (formerly `tokens.json`) | root:`hola-mcp-auth` `0440` | (via directory) | projection of the access store: token verifiers, subject references, profile ids, the barrier ([adapter-store.md](./adapter-store.md)) |
| `runtime/mcp/adapter/config.json` | root:`hola-mcp-auth` `0440` | (via directory) | issuer, audience, URLs, client id, cache bounds; no secret ([adapter-store.md](./adapter-store.md)) |
| `runtime/mcp/adapter/introspection.secret` | root:`hola-mcp-auth` `0440` | (via directory) | the secret of the client the adapter introspects as (Decision 11): the confidential `hola-mcp-introspection` provider from Authentik 2025.12, the public MCP provider's own before |
| `runtime/mcp/usage/` (named volume `hola-mcp-usage`) | 65533 `0700` | adapter at `/var/lib/hola-mcp-auth/`, read-write; Hola server read-only | `usage.json` (token id → last-used minute; no secret) |
| `runtime/mcp/sockets/` (named volume `hola-mcp-sockets`) | 65532 `0700` | gateway at `/run/agentgateway/`; Hola server | `admin.sock`, `stats.sock`, `ready.sock` (created `srwxr-xr-x 65532`) |

Runtime identities: gateway uid 65532 with `--group-add <hola-mcp-gw>`; adapter its own uid with
`--group-add <hola-mcp-auth>`. Measured cross-reads (SEC-B-CROSS): the gateway reads both target
tokens and cannot list or read the adapter directory; the adapter reads its two files and cannot
read the gateway's; an app uid reads nothing. A gateway config that points at the adapter's store
fails validation (SEC-B-GW-NOREAD-STORE). Without the `--group-add` the gateway cannot read its
own files (SEC-B-CONTROL).

**Rejected alternative (layout C, SEC-C):** each consumer's files `chown`ed to its uid, `0400`, in a
`0700` directory owned by that uid. It needs no shared gid but needs a **root** writer (a non-root
Hola cannot `chown`: SEC-ROOTCHOWN), so it would stop working if Hola drops root. Not chosen
(research.md Decision 4).

The admin socket is usable by root or uid 65532 only (ADMIN-SOCK-NONROOT): fine for today's root
Hola server; a non-root Hola needs the gateway to share a gid on the socket directory.

Rules:

- The config lives in its own directory, and the **directory** is bind-mounted read-only (as the
  PoC did: `poc/gateway/run.sh:67`). A single-file bind mount pins the original inode, so an
  atomic rename would never be seen by the gateway. The spec's original `runtime/mcp/config.yaml`
  moves to `runtime/mcp/gateway/config.yaml` for this reason.
- Hola writes every file via temp + rename; it never writes a secret into `config.yaml`, a compose
  file, a release manifest, a log line, an event, a status payload or an API response.
- The canonical MCP token record (hash, prefix, profile, expiry, revoked, last used) is Hola
  state; `store.json` (formerly `tokens.json`) is a projection for the adapter, rebuilt from state
  on start ([adapter-store.md](./adapter-store.md)).
- *(Decided 2026-12-17, owner decision; Owner Decisions Pending 9 closed.)* Uid/gid alignment
  between Hola (writer) and the gateway (uid 65532, reader) was open; the earlier PoC ran with
  `0755`/`0444`. The combined PoC measured it (above): `0600` Hola-owned fails; the per-consumer
  group layout works and is the layout. Slice 03 keeps SEC-LITERAL/SEC-B/SEC-B-CROSS as gates, plus
  a test that a reload never observes a partially written or wrongly-moded file.
- No `SESSION_KEY` is needed in stateless mode. If a stateful mode is ever enabled, the key comes
  from an owner-only env file (`runtime/mcp/gateway/session.env`, `0600`) and is visible in
  `docker inspect` (SESS-1).
- Removing a target deletes its `.token` file after the config without it is confirmed.

## Name resolution (FR-059–FR-061)

*(Added 2026-12-17, owner decision.)* The gateway is attached to many app networks, and Docker's
embedded DNS answers a name present on several of them from the network that sorts first; a
container's `hostname:` is also a DNS name on every network it joins (observed on Docker Engine
29.9.3), and dotted names can match `<name>.<network>` qualified forms (HOST-ALIAS-SPOOF). So:

- The rendered config never addresses an upstream target, the auth adapter, hola-api or Authentik
  by a bare or network-qualified name an app could also register. `${TARGET_HOST}` and
  `${ADAPTER_HOST}` are the endpoint IP the reconciler read from that container's own network
  endpoint, or a reserved name the reconciler verified unique among all endpoints' DNSNames on
  every network the gateway is attached to.
- The reconciler re-reads the address whenever the container is recreated and re-renders through
  the normal validate → atomic write → confirm protocol; a target whose address cannot be read, or
  whose reserved name is not verified unique, is not rendered (status `host-ambiguous`).
- Inspection of DNSNames, and the attach/detach refusal, are specified in
  [attachment-row.md](./attachment-row.md#upstream-host-naming-iso-4).

## Amendments from the slice 03 implementation (2026-12-17)

Measured on the pinned agentgateway v1.8.1 in `integration/mcp-gateway.it.ts` and by
`--validate-only`. Each is a change to what an earlier section of this contract says, recorded here
instead of drifting silently.

1. **Method allowlist (DENY-METHODS).** Tool rules alone do not stop other methods: with only
   `mcpAuthorization`, `resources/list`, `prompts/list`, `resources/templates/list`,
   `logging/setLevel` and `ping` fanned out to every upstream. The route carries an `mcpGuardrails`
   expression processor (`!(mcp.methodName in [allowlist])`, reject `method-not-supported`);
   measured zero upstream contact for a method outside the list. The list is
   `MCP_ALLOWED_METHODS` in `render.ts`.
2. **One target has no `condition`.** The gateway refuses a target `condition` unless at least two
   targets are configured ("mcp target condition requires at least two configured targets"). The
   renderer emits `condition` only from two targets up. Every render now also carries a route-level
   `authorization` rule (`extauthz.profile in [profiles holding any grant]`, or `false` when none
   does), which runs before any MCP processing: a profile with no grant gets `403` and zero upstream
   requests, with one target or many. COND-EXTAUTHZ and CEL-TARGET are unchanged for two or more.
3. **Handshake contact on a denied call.** A denied `tools/call` never reaches the upstream's
   `tools/call`, but `initialize` is sent to the targets the profile may see. Contact for a profile
   that holds no grant on a target is prevented by the condition (two or more targets) or the
   route-level rule.
4. **Response headers (UPSTREAM-401, NO-REDIRECT).** The route's `responseHeaderModifier` removes
   `www-authenticate` and `location`. Measured: both headers are gone and a redirect is not
   followed, but the upstream's status code and body still reach the client. This is a partial
   mitigation; see the follow-up issues of slice 03.
5. **Apply writes.** The foundation file store has no rename primitive, so the candidate
   (`.candidate-<gen>.yaml`) and `config.yaml` are each written atomically (temp, fsync, rename) and
   the candidate is removed afterwards. An unconfirmed apply retries with the same generation. The
   barrier is raised before the rename only when the candidate narrows some profile's reach. The
   gateway directory is `root:root 0755` with `config.yaml` `0644` (table above); the secrets and
   adapter directories are `root:<group> 2750` with `0440` files.
6. **Status while retrying.** An unconfirmed apply stays `degraded` (`apply-unconfirmed`) for the
   whole of every retry pass until a confirmation, never `healthy`.
7. **Owner bits.** The file store passes the current uid to `chown` explicitly: Bun 1.3.14 turns a
   uid of `-1` ("leave unchanged") into `4294967294`, which made every written file and directory
   show a nonsense owner. *(Superseded by the Bun 1.4.5 bump, hola#748: 1.4.5 honors `-1` and keeps
   setgid on `chmod`, so the store now calls `chown(-1, gid)` and `chmod(dir, 0o2750)` directly;
   `files-owner.test.ts` pins both runtime behaviors.)*

## Amendments from the joint acceptance (2026-12-18)

1. **PRM wiring.** The renderer's `prm` input is supplied by the access service
   (`protectedResourceMetadata()`): present only under `HOLA_AUTH_MODE=authentik` once the MCP OAuth
   resource is provisioned and its issuer is an `https` URL (the renderer refuses anything else, so
   with an http issuer no `mcp-prm` route is rendered). Provisioning requests an apply so the route
   appears without waiting for the next reconcile. The joint suite's Authentik issuer is http, so
   the PRM route end to end over https is NOT RUN.
2. **Upstream status and body.** Confirmed against the real gateway: an upstream's 401 status and
   body, and a redirect's status, reach the client; only headers are stripped. Tracked as a failing
   `test.failing` row in the joint suite (T307) until the gateway can replace a failed response.

## Amendment from slice 06 (2026-12-20): the Host an upstream sees

Owner decision on Pending 11, option (a). The pinned gateway passes the **client's** `Host` to a target
addressed by IP (research GW-HOST-1), so a client-controlled value reached every upstream's Host check.
Every rendered target now carries `requestHeaderModifier.set: { host: "<ip>:<port>" }` — the target's own
authority, what any direct HTTP client sends it (GW-HOST-3: the field validates and is applied). The
`remove` list is unchanged. The route-level modifier sets no Host. The renderer's address grammar admits
only an IPv4 literal, so the value is derived from already-validated fields, never from manifest data.
Covered by `render.test.ts` (goldens regenerated) and `mcp-gateway.it.ts` (the upstream records the Host
it receives for a request sent with a foreign Host).

## Amendment (2026-12-22, #744): an upstream's auth response or redirect is replaced

Supersedes amendment 4 of slice 03 and amendment 2 of the joint acceptance. The `/mcp` route carries a
response transformation (`transformations.response`, agentgateway v1.8.1 `http/transformation_cel.rs`):

```yaml
    transformations:
      response:
        metadata:
          holaUpstreamRefused: 'response.code == 401 || response.code == 403 || response.code == 407 || (response.code >= 300 && response.code <= 399)'
        replace: 'metadata.holaUpstreamRefused ? {"content-type": "application/json"} : null'
        set:
          ':status': 'metadata.holaUpstreamRefused ? 502 : null'
        body: 'metadata.holaUpstreamRefused ? {"error": "mcp-upstream-error"} : null'
```

- **Scope.** The gateway registers a route transformation only after `extAuthz`, the route
  `authorization` rule and `localRateLimit` have passed (`proxy/httpproxy.rs`, request-policy order), so
  the adapter's 401 challenge, the 403 for a profile without grants, the rate-limit refusal and the 503 on
  adapter failure never reach it. The rate-limit refusal is HTTP 200 with a JSON-RPC error or an `isError`
  result for a request with an id, and HTTP 429 only for a message without one (rule 8;
  `mcp/mod.rs:410-485`). Inside the MCP handler the gateway's own refusals are 400 or a JSON-RPC error with 200.
  What remains with those statuses is an upstream's answer (`mcp::Error::UpstreamError`, relayed verbatim).
- **Order.** `metadata` is evaluated first, on the upstream's status; `replace`, `set` and `body` read that
  verdict, because `set` changes the status before `body` runs. For any other response each step is a
  no-op: a non-map `replace` leaves headers untouched, a null `:status` is ignored, a null `body` keeps the
  body, and nothing reads `response.body`, so streams are not buffered. A `set` on an ordinary header is
  never used: a null there removes the header.
- **Why not Traefik.** Traefik's `errors` middleware forces one status per matched code and drops the
  matched response's headers, so it cannot tell the adapter's 401 (which must keep its challenge for
  OAuth discovery) from an upstream's.
- The header strip (`responseHeaderModifier`) stays. Proven by `mcp-gateway.it.ts` (UPSTREAM-401,
  NO-REDIRECT) and by the joint row J7 in `mcp-gateway-auth.it.ts`, now a plain `test`.
