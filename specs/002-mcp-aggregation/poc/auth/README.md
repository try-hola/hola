# MCP Gateway 01 — AUTH proof of concept

Test harness only. This is not Hola product code. It qualifies Hola's pinned **Authentik 2025.10**
behind **Traefik v3.5.6** as the OAuth authorization server for an MCP resource server fronted by
standalone **agentgateway v1.8.1**. It covers the auth-related spec 002 PoC gates (7, 8, 9 and 11),
plus the OAuth / revocation / failure requirements in *Authentication and authorization*.

The aggregation, policy and isolation half lives in `../gateway/` and is not covered here.

**Bottom line**

- **Native agentgateway + Authentik works** for the MVP OAuth path, under four conditions:
  - a scope mapping sets `aud` to the canonical resource (Authentik ignores RFC 8707 `resource`);
  - an expression policy makes PKCE S256 mandatory (Authentik defaults to optional and `plain`);
  - a route rule rejects ID tokens;
  - the pre-registered public client uses a strict redirect URI.
- Native **cannot** revoke an OAuth token per request. Its startup also fails when the JWKS endpoint
  is unreachable.
- A small **Hola-private ext_authz adapter** closes both gaps. It also gives OAuth and named tokens
  one default-deny decision point. It has been validated here (CB2, RV3, RV4, FL1).
- None of Authentik 2025.10.4, agentgateway's real behaviour, or the SDK supports DCR or CIMD
  against Authentik. Pre-registration is the only standards-compliant registration path.

## Results

All gates are automated by `run.sh` → `client/checks.mjs`.

**Last full run:** 2026-12-16, from a clean stack (fresh CA, fresh Authentik database), amd64.
**37/37 PASS**, `run.sh` exit 0, teardown verified (no `mcp01-auth-*` containers, network or volume
left).

- **PASS on a `gate`**: the requirement holds.
- **PASS on a `finding`**: the harness reproduced and recorded the documented behaviour (often a
  gap). Read its note.
- Expected and observed values for every row are in [`evidence/results.json`](evidence/results.json).
- [`evidence/results.md`](evidence/results.md) is regenerated on every run.

| Gate | Kind | What is proven | Result |
|---|---|---|---|
| D1 | gate | No credential → `401` + `WWW-Authenticate: Bearer resource_metadata="https://mcp.mcp01.test/.well-known/oauth-protected-resource/mcp"`; upstream untouched | PASS |
| D2 | gate | RFC 9728 PRM: `resource` = `https://mcp.mcp01.test/mcp`, `authorization_servers` = the Authentik provider issuer, `scopes_supported` includes `hola:mcp`. agentgateway adds a hard-coded `mcp_protocol_version: "2025-06-18"` (`types/agent.rs:3092`) | PASS |
| D3 | gate | AS discovery from the PRM issuer (see D3 note below), issuer matches. Metadata: `code_challenge_methods_supported` `["plain","S256"]`; no `registration_endpoint`; no `client_id_metadata_document_supported` | PASS |
| D4 | finding | agentgateway `provider: authentik` mode (D4 detail below) | PASS (reproduced) |
| AS1 | finding | RFC 8707: `resource=https://elsewhere.example/mcp` is silently ignored (no `invalid_target`); `aud` = `client_id` | PASS (reproduced) |
| AS2 | gate | **Audience binding**: the scope mapping `return {"aud": "https://mcp.mcp01.test/mcp"}` on scope `hola:mcp` gives access token `aud` = canonical resource. The ID token gets it too (`id_token.py:138-147`) | PASS |
| AS3 | finding | Without a policy, PKCE is optional and `plain` is accepted; a challenge with no method defaults to `plain` (`authorize.py:141`, `token.py:221-237`) | PASS (reproduced) |
| AS4 | gate | **PKCE S256 required** via expression policy on `request.context["oauth_code_challenge_method"]`: no-PKCE and `plain` are denied at authorize; S256 → token; wrong verifier → `400 invalid_grant` | PASS |
| AS5 | gate | **Exact redirect URI**: other port, trailing slash, other path, `localhost` instead of `127.0.0.1`, extra query are all rejected before any redirect | PASS |
| AS6 | gate | A user outside `hola-admins` / `hola-mcp-readonly` is refused at authorize (no code) | PASS |
| AS7 | gate | RS256, `kid` in JWKS. Access and ID token share `iss`/`aud`/`kid`/`typ: JWT`; only `scope`, `azp`, `uid` differ (no RFC 9068 `at+jwt`) | PASS |
| AS8 | gate | Profile/group claims in the access token for CEL: `hola_mcp_profile` (`admin`/`readonly`) and `groups` (duplicated entries, harmless) | PASS |
| AS9 | gate | **No DCR, no CIMD** in Authentik 2025.10.4: candidate registration paths give 403 (Django CSRF page) / 405; a URL `client_id` → 400 | PASS |
| GW1 | gate | Valid access token: initialize, `tools/list`, `tools/call` through agentgateway | PASS |
| GW2 | gate | **ID token as bearer rejected** (403) before upstream contact. This needs the route rule `has(jwt.scope) && …hola:mcp` | PASS |
| GW2b | finding | With `mcpAuthentication` alone, the ID token opens a session and calls an admin tool (upstream contacted) | PASS (reproduced) |
| GW3 | gate | **Tokens for other Hola apps rejected**: dashboard, a confidential native-OIDC app, and the plain MCP provider (aud = client_id) all get 401 `invalid_token`; no upstream contact | PASS |
| GW4 | gate | **Wrong audience, same issuer** (global-issuer pair) → 401; right audience → 200 | PASS |
| GW5 | gate | **Signature/alg attacks** all get 401 on native and adapter, with no upstream contact: `alg=none`; HS256 keyed with the RSA public key; foreign RSA key (same `kid` / new `kid`); tampered payload | PASS |
| GW6 | gate | No client credential (Authorization, X-API-Key, Cookie) ever reaches the upstream | PASS |
| GW7 | gate | Default-deny per profile on the OAuth `hola_mcp_profile` claim: reader sees only `whoami`; `admin_echo` → JSON-RPC `-32602 unknown resource` | PASS |
| GW9 | finding | **Footgun**: a route-level `jwtAuth` next to `mcpAuthentication` silently replaces it; anonymous `initialize` is forwarded upstream (`types/local.rs:5999-6006, 6037-6043`) | PASS (reproduced) |
| CB1 | gate | **Native combined auth on one `/mcp`**: an `X-API-Key` route (`apiKey` + `keyHash`) and an OAuth route split by header match. Invalid key → 401 with no OAuth fall-through; key + bearer → 403; per-profile default deny on `apiKey.profile` | PASS |
| CB2 | gate | **Adapter combined auth** (ext_authz): OAuth + X-API-Key on one route; ambiguous credentials → 401; ID token → 401; per-profile default deny on `extauthz.profile` | PASS |
| E2E1 | gate | **MCP TS SDK 1.32.2 end to end**: 401 → PRM → AS metadata → pre-registered public client → auth code + PKCE S256 (+ `resource`) in Chromium → token → `tools/list` + `tools/call` via agentgateway `/mcp` | PASS |
| E2E2 | gate | Same through the ext_authz adapter route `/mcp-a` (reader → `whoami` only) | PASS |
| E2E3 | finding | SDK with no `client_id` (DCR) or a CIMD URL stops: `Incompatible auth server: does not support dynamic client registration` | PASS (reproduced) |
| E2E4 | finding | SDK with no client config against `/mcp-ak` completes via the gateway's mock DCR (static `client_id`), see D4 | PASS (reproduced) |
| GW8 | gate | **Expiry**: native accepts at `exp+5s` (jsonwebtoken default 60 s leeway, not configurable) and rejects at `exp+63s`; the adapter rejects at `exp` | PASS |
| RV1 | gate | **Native X-API-Key revocation** on a live session with cached tools: config re-render + hot reload → next call 401 after ≈0.26 s; 0 upstream calls after denial | PASS |
| RV2 | finding | **Native OAuth cannot revoke**: after deleting the token in Authentik it is still accepted 15 s later (bounded only by `access_token_validity`, 5 min here) | PASS (reproduced) |
| RV3 | gate | **Adapter OAuth revocation**: Authentik token deletion → introspection inactive → next call on the existing session 401 after ≈2.1 s (2 s cache); 0 upstream calls | PASS |
| RV4 | gate | **Adapter X-API-Key revocation** on an existing session: next call 401 within a few ms (3–4 ms measured); 0 upstream calls | PASS |
| RV5 | finding | Group removal and user deactivation (RV5 detail below) | PASS (recorded) |
| FL1 | gate | **Authentik down** (detail below) | PASS |
| FL2 | gate | **Gateway (re)start while JWKS is unreachable** (detail below) | PASS |
| FL3 | gate | Recovery: Authentik back → gateway (restart policy) and adapter both serve again 3–5 s later, with no operator action | PASS |

Detail for the longer rows:

- **D3 — discovery probes.** RFC 8414 path-insert works only *with* a trailing slash. The SDK's
  third candidate (OIDC append) is the one that hits.
- **D4 — `provider: authentik` mode.** The gateway:
  - advertises **itself** as the AS;
  - injects a `registration_endpoint`;
  - its mock DCR returns the static `client_id` for *any* `redirect_uris`, including
    `https://attacker.example/cb` (`mcp/auth.rs:509-523, 563-570, 811-844`).

  This conflicts with spec 002's "MUST NOT advertise a registration capability that does not exist".
- **RV5 — group removal vs deactivation.**
  - **Group removal**: the issued token is still accepted on native **and** adapter until `exp`; a
    new authorize is refused.
  - **Deactivation**: the adapter denies, because Authentik deletes the user's tokens
    (`signals.py:136-143`); native still accepts.
- **FL1 — Authentik down.** The adapter fails closed (503) with no upstream contact. Native keeps
  accepting with the cached JWKS (TTL 15 min, last good set kept). Anonymous requests still get 401.
- **FL2 — gateway (re)start while JWKS is unreachable.** agentgateway **exits**:
  `Error: failed to load JWKS` (`http/jwt.rs:354-358`). Every route, including static-token routes,
  is down (Traefik 502) and it crash-loops. Fail-closed, with no upstream contact.

**Desk-only rows.** These are not executed. They cite pinned sources; see
[Client compatibility](#client-compatibility-desk-only).

| Gate | What | Result |
|---|---|---|
| DK1 | Claude Code remote MCP client: registration methods, static headers, fixed callback port | DESK-ONLY |
| DK2 | claude.ai / Claude Desktop custom connectors: registration, static headers, reachability | DESK-ONLY (primary docs unreachable) |
| DK3 | Claude API MCP connector (`mcp_servers`): static bearer only | DESK-ONLY |
| DK4 | ChatGPT (Apps SDK / connectors): registration, reachability | DESK-ONLY (primary docs unreachable) |

**NOT RUN.** The owner must run these from a real computer or account; see
[Owner tests](#tests-the-owner-must-run). They need one or more of:

- a publicly reachable HTTPS URL;
- a real Claude or ChatGPT account;
- a browser on the owner's machine;
- hosts outside this sandbox's allowlist (`docs.goauthentik.io`, `modelcontextprotocol.io`,
  `support.claude.com`, `developers.openai.com`).

### Mapping to spec 002 PoC gates

| Spec 002 gate | Verdict | Evidence |
|---|---|---|
| 7: PRM for the public URI; validate generic Authentik issuer/JWKS/audience | **Met** natively | D1, D2, GW1–GW5 |
| 8: Authentik 2025.10 issues a resource/audience-bound token acceptable to agentgateway for a pre-registered public PKCE client | **Met with configuration, not natively**. Audience comes from a scope mapping, not RFC 8707; S256 from a policy. No audience weakening | AS1–AS4, GW3, GW4, E2E1 |
| 9: one client with a pre-registered client ID; one using the X-API-Key fallback | **Met in harness** (MCP TS SDK; curl/SDK with X-API-Key). Real clients are owner tests (Claude Code is the likely candidate, DK1) | E2E1, CB1, CB2 |
| 11: OAuth JWTs and opaque tokens coexist on one `/mcp` with no fall-through | **Met** natively (route split) and via the adapter | CB1, CB2 |
| Revocation ≤ 10 s, existing sessions rejected on next request | **Met for tokens** natively and via the adapter. **Not met for OAuth natively** (RV2); met via the adapter (RV3) | RV1–RV4 |

## Versions and digests (pinned, resolved 2026-12-16)

**Authentik**

- Tag: `ghcr.io/goauthentik/server:2025.10` (Hola's pin), reporting `version_current` **2025.10.4**.
- Source: tag `version/2025.10.4` = `7b0f19465b64905b49357e10dc15abffec3737d0`.

| Digest | Value |
|---|---|
| Index | `sha256:4b4f9ae106dbda902b836aa7a79d2f456b8302f090b862f7ad1bf268402730b2` |
| amd64 | `sha256:cf2fe750fe901eb1f30fb9e7f9e3a416712980283c74016b529c676c832c9e51` |
| arm64 | `sha256:aab33388efeffeb974ed39d8349e0e75e52713405c78daab57ce670475918be7` |

**agentgateway**

- `ghcr.io/agentgateway/agentgateway:v1.8.1`.
- Label revision: `b22a72a024a29699b559ea8df2deb32c7bcb4ccf`.

| Digest | Value |
|---|---|
| Index | `sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695` |
| amd64 | `sha256:dccec864e142adac5e17f88097954cea130028382f4bc937a8b2aacf60d0c7cb` |
| arm64 | `sha256:a857f1a68f0207964a14146992f5b26b8133bcee082dfce71f5ccd880eb975b7` |

**Traefik**

- `traefik:v3.5.6`.

| Digest | Value |
|---|---|
| Index | `sha256:16acb89c6db341182970d6fdafece31303b0a380a8ed7aa51682e225229bf1d2` |
| amd64 | `sha256:e157892efcf505bb9b3e5c79011ebf398e5f583acd240572e1a47f0b2044c74a` |
| arm64 | `sha256:a69af86fc1ea6c8470acb020f9df6cfe45d3f3cc56445a654b296d8dd0484a6c` |

**Other images**

| Image | Index digest |
|---|---|
| `postgres:16-alpine` | `sha256:32d89e53fae4fdd5b1dfc4d5b3bab30ddc63bc11828467ac89f80e4fcb9ae585` |
| `mirror.gcr.io/library/node:22-alpine` (fixtures; Docker Hub rate-limited this host) | `sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400` |

**Client side**

- `@modelcontextprotocol/sdk` **1.32.2**
- `undici` 7.30.5
- `jose` 6.3.1 (exact pins, `client/package-lock.json`)
- Playwright 1.63.0 with headless Chromium (preinstalled)
- Node 22

**Desk sources** (shallow clones, read only, never built)

| Repo | Commit | Date |
|---|---|---|
| `modelcontextprotocol/modelcontextprotocol` | `f6120005eec1d8ed89f09d343434b6073564286b` | 2026-12-16 |
| `anthropics/claude-code` | `ead3b679b2f31d4f5387f7fb054571ed2e4c9d66` | 2026-12-16 |
| `anthropics/anthropic-sdk-typescript` | `968a282bc3cf1cdc41495018d23da23d6445b1f0` | 2026-12-16 |
| `openai/openai-apps-sdk-examples` | `18cc38e78a968712c357bacdc3c79fead5bfc6b4` | 2026-04-15 |
| `agentgateway/agentgateway` | v1.8.1 = `b22a72a` | |

## How to reproduce

```bash
cd specs/002-mcp-aggregation/poc/auth
./run.sh                 # up → provision → checks → evidence → tear down; exit 1 on any FAIL
KEEP=1 ./run.sh          # leave the stack and .run/ for inspection
ONLY=gateway,RV3 ./run.sh   # subset by area (discovery, authentik, gateway, combined, e2e, revocation, failure) or gate id
```

**Requirements:** Docker with Compose v2, Node ≥ 20, npm, openssl, curl, and Playwright resolvable
via `NODE_PATH` (with its Chromium). `run.sh` runs `npm ci` in `client/` when needed.

**Runtime:** about 10–15 minutes: Authentik's first boot takes 2–3 minutes and the checks about
7.5 minutes (dozens of headless browser logins, plus outage and expiry waits).

**What `run.sh` does:**

1. `scripts/gen-runtime.sh` writes `.run/` (gitignored, mode 700). It holds:
   - a throwaway CA and a leaf for `auth.mcp01.test` / `mcp.mcp01.test` (2-day validity,
     regenerated near expiry);
   - random Authentik / Postgres / bootstrap secrets and user passwords.
2. Starts `pg`, `ak-server`, `ak-worker`, `traefik` and `upstream`, then waits for Authentik to
   report healthy.
3. `scripts/bootstrap-authentik.mjs` provisions Authentik through the API with the bootstrap token,
   following Hola's provisioner shape (`provisioner.ts`). It is idempotent and creates:
   - groups `hola-admins` and `hola-mcp-readonly`;
   - users `mcp-admin`, `mcp-reader`, `outsider`;
   - scope mappings (profile claim, aud override);
   - expression policies (group access, PKCE S256);
   - seven OAuth2 providers/applications with **strict** redirect URIs, `hashed_user_id`
     subjects, and 5-minute access tokens.
4. `scripts/render-config.mjs` renders `config/agentgateway/config.tmpl.yaml` and the adapter store:
   - fills `${…}` placeholders from `.run/state.json`;
   - generates named static tokens (`hola_mcp_` + 256-bit base64url) whose **raw values exist only
     in `.run/secrets.json`**; configs hold SHA-256 verifiers only.
5. Starts `agw` and `adapter`, then waits for the PRM.
6. Runs `node client/checks.mjs`. It drives Chromium headlessly with:
   - a host-resolver rule and SPKI pin for the throwaway CA (no system trust changes);
   - a real loopback listener on `127.0.0.1:33418` for the redirect URI.
7. Copies small sanitized logs to `evidence/`:
   - upstream and adapter logs are JSON lines with booleans and decisions only;
   - the agentgateway log is reduced to errors/warnings/JWKS lines, with subject, session id and
     address masked.
8. On exit (unless `KEEP=1`): `docker compose -p mcp01-auth down -v --remove-orphans` and
   `rm -rf .run`.

Only `mcp01-auth-*` containers, network `mcp01-auth-net` and volume `mcp01-auth-pgdata` are ever
touched.

**Topology.** No host ports are published. The harness reaches Traefik's bridge IP, and the names
resolve via Docker network aliases inside the network.

```
 SDK / Chromium / curl (host) ──TLS──▶ mcp01-auth-traefik  (aliases auth.mcp01.test, mcp.mcp01.test)
                                         ├─ auth.mcp01.test ─▶ mcp01-auth-ak-server:9000 ◀─ ak-worker, pg
                                         └─ mcp.mcp01.test  ─▶ mcp01-auth-agw:3000
                                                               ├─ extAuthz ─▶ mcp01-auth-adapter:9001 ─▶ ak-server (JWKS, introspection)
                                                               ├─ JWKS (internal http) ─▶ ak-server
                                                               └─ MCP ─▶ mcp01-auth-upstream:8080/mcp (logs every request)
```

## Configuration files

All of these are committed with placeholders only. Rendered copies live in `.run/`.

| File | Purpose |
|---|---|
| `compose.yaml` | Stack. Images pinned by digest; secrets only as `${VAR:?run via run.sh}` from `.run/env` |
| `config/traefik/dynamic.yml` | TLS (throwaway leaf) + two host routers, no middleware |
| `config/agentgateway/config.tmpl.yaml` | Every route variant (see below); **read the comments**, they carry the findings |
| `scripts/bootstrap-authentik.mjs` | Authentik objects (the policy and mapping expressions are the recommended production ones) |
| `scripts/render-config.mjs` | Placeholder rendering, named-token generation, `--revoke <name>` |
| `fixtures/upstream/server.mjs` | Stateless SDK MCP server (`whoami`, `admin_echo`); logs method, path, rpc method, and booleans for credential headers |
| `fixtures/adapter/adapter.mjs` | Candidate ext_authz adapter (design probe, not product code) |
| `client/checks.mjs`, `client/lib/*.mjs` | Gates; SDK OAuth provider; headless Authentik login |

### agentgateway routes

| Path | Route | Mode | Purpose |
|---|---|---|---|
| `/mcp` with `x-api-key` | `mcp-apikey` | native | `apiKey` (`keyHash: sha256:…`, metadata `profile`), `authorization` forbids an Authorization header, `mcpAuthorization` on `apiKey.profile` |
| `/mcp` (+ PRM path) | `mcp-oauth` | native | `mcpAuthentication` strict, `audiences: [canonical resource]`, internal JWKS; `authorization` requires `jwt.scope` ∋ `hola:mcp` (rejects ID tokens); `mcpAuthorization` on `jwt.hola_mcp_profile` |
| `/mcp-naive` | `mcp-naive` | native, negative control | `mcpAuthentication` only (GW2b) |
| `/mcp-shadow` | `mcp-shadow` | native, negative control | `mcpAuthentication` + `jwtAuth` optional (GW9) |
| `/mcp-g` | `mcp-global` | native | Global-issuer pair, audience isolation (GW4) |
| `/mcp-ak` | `mcp-ak-provider` | native | `provider: authentik` + `clientId` (D4/E2E4) |
| `/mcp-a` (+ PRM via `directResponse`) | `mcp-adapter` | adapter | `extAuthz` (HTTP, `failureMode: denyWithStatus 503`, includes `authorization`, `x-api-key`, `mcp-session-id`), metadata `profile`/`principal`, `mcpAuthorization` on `extauthz.profile` |

Every route strips `cookie`, `authorization` and `x-api-key` before the upstream.

### Authentik objects that matter

**Access-token audience mapping** (scope mapping on scope `hola:mcp`):

```python
return {"aud": "https://mcp.mcp01.test/mcp"}
```

**Profile claim mapping** (scope `hola:mcp`) returns `hola_mcp_profile` (`admin` / `readonly` /
`none`) and `groups` for gateway CEL.

**PKCE S256 policy** (expression, bound to the MCP application, engine mode `all`):

```python
ctx = request.context
if ctx.get("oauth_grant_type") != "authorization_code":
    ak_message("MCP clients must use the authorization code grant")
    return False
if not ctx.get("oauth_code_challenge") or ctx.get("oauth_code_challenge_method") != "S256":
    ak_message("PKCE with S256 is required")
    return False
return True
```

**Group access policy**: members of `hola-admins` or `hola-mcp-readonly`.

**Provider**:

- public client; `redirect_uris: [{matching_mode: strict, url: http://127.0.0.1:33418/callback}]`;
- `sub_mode: hashed_user_id`; `access_token_validity: minutes=5`;
- `issuer_mode: per_provider` (see finding F9 on global mode).

## Findings that change spec 002 decisions

**F1 — Authentik has no RFC 8707.**

- `resource` is accepted and ignored (AS1), and `aud` defaults to the `client_id`.
- Resource binding is achievable only with a provider-specific scope mapping that sets `aud` to the
  canonical resource (AS2).
- Consequences:
  - the binding is per provider, not per request;
  - a client that does not request scope `hola:mcp` gets `aud = client_id` and is (correctly)
    rejected;
  - the mapping also stamps the **ID token** with the MCP audience (see F3).
- Spec 002 should say *"audience = canonical resource URI via an Authentik scope mapping"*, not
  *"resource-bound"*.

**F2 — PKCE S256 is not enforced natively.**

- Authentik 2025.10.4 accepts no-PKCE and `plain` (AS3).
- Spec 002's "PKCE S256 is mandatory" requires a Hola-provisioned expression policy (AS4). Hola's
  provisioner must create and bind it, and drift detection must cover it.
- Metadata still advertises `plain`; clients are expected to choose S256 (MCP spec 2025-11-25
  `authorization.mdx:601`).

**F3 — An ID token is indistinguishable by `iss`/`aud`/`alg`/`typ`.**

- `mcpAuthentication` alone accepts it (GW2b).
- The native mitigation is a route `authorization` rule requiring the access-token-only `scope`
  claim containing `hola:mcp` (GW2). This rule must be part of the production config and its tests.

**F4 — Native OAuth revocation is impossible.**

- agentgateway validates self-contained JWTs locally. Deleting or revoking the token in Authentik
  has no effect until `exp` (RV2).
- Group removal never revokes issued tokens (RV5).
- Spec 002's "revocation within 10 seconds" therefore holds natively only for named tokens (RV1).
  For OAuth it requires either:
  - per-request introspection (adapter, RV3: about 2.1 s); or
  - accepting `access_token_validity` (5 min here) as the OAuth revocation bound.
- Either way, Hola must delete the user's MCP access tokens (`/api/v3/oauth2/access_tokens/`) when
  it removes MCP access. Deactivation already does this (`signals.py:136-143`); group removal does
  not.

**F5 — `jwtAuth` silently replaces `mcpAuthentication` on the same route** (GW9).

- With `jwtAuth` `optional`, `/mcp` became anonymous and the upstream saw `initialize`. There is no
  warning at config load.
- Hola's config renderer must never emit both and should lint for it.

**F6 — agentgateway refuses to start if any route's JWKS URL is unreachable** (FL2).

- A gateway restart during an Authentik outage takes down **every** MCP route, including the
  named-token fallback, until Authentik returns.
- Spec 002's "gateway restart: reload the last valid desired config" does not hold for
  `jwks: {url}`.
- Mitigations:
  - Hola writes the JWKS to a file (`jwks: {file}`) and refreshes it on key rotation; or
  - JWT validation lives only in the adapter, which caches JWKS and answers 503 per request.
- A running gateway keeps its cached JWKS through an outage (FL1).

**F7 — `provider: authentik` mode is unusable for spec 002** (D4/E2E4).

- It advertises the gateway as the AS and serves a mock DCR endpoint that hands the static client
  ID to anyone and echoes arbitrary `redirect_uris`.
- Authentik's strict redirect list still protects the code, but this violates "MUST NOT advertise a
  registration capability that does not exist" and misleads clients.
- Use plain `mcpAuthentication` with `resourceMetadata.authorizationServers` = the Authentik
  provider issuer.

**F8 — Strict redirect URIs vs RFC 8252 random loopback ports.**

- Strict matching rejects any other port (AS5).
- Every pre-registered client needs a fixed callback port (Claude Code: `--callback-port`, DK1) or
  one registered URI per port.
- Authentik's `regex` matching mode would allow `http://127.0.0.1:\d+/callback`, but spec 002
  forbids wildcards. This is an owner decision.

**F9 — Global issuer mode is not discoverable.**

- Global mode issues `iss = https://auth.<domain>/` but serves no metadata there (404 on both
  well-known forms) (GW4 note).
- MCP clients cannot discover the AS. Keep `per_provider`: each provider's issuer is
  `…/application/o/<slug>/`, which also gives a second, independent rejection of other apps' tokens
  (GW3).

**F10 — Expiry leeway is 60 s natively and not configurable** (GW8).

- Effective token lifetime is validity + 60 s. The adapter (jose) has zero leeway.

**F11 — Metadata path quirks.**

- Authentik serves RFC 8414 path-insert metadata only with a trailing slash.
- The SDK (and any client that strips trailing slashes) falls through to the OIDC-append form, which
  works (D3, E2E1).
- `token_endpoint_auth_methods_supported` omits `none` although public clients work. Strict clients
  could refuse; worth an owner test with each real client.

**F12 — Denied `tools/call` returns JSON-RPC `-32602 "unknown resource"`** (GW7/CB1).

- This is indistinguishable from a missing tool. Spec 002's "auth failures distinguish …" applies to
  401s, not to per-tool authorization.

**F13 — Named-token presentation.**

- The Claude API MCP connector can send only `authorization_token` (sent as a bearer; DK3).
- claude.ai custom connectors likely cannot set custom headers (DK2, unverified).
- So `X-API-Key` alone does not cover the "client cannot do OAuth" case for Anthropic's hosted
  clients.
- Spec 002 already allows `Authorization: Bearer` for **prefixed** opaque tokens. The adapter can
  disambiguate a `hola_mcp_` prefix from a JWT deterministically. Natively this needs a third route
  (header-regex match on `^Bearer hola_mcp_`), which was **not** tested here.

**Side finding (Hola bug, outside this PoC).** `GET /api/v3/propertymappings/all/?managed=<value>`
returns **400** in Authentik 2025.10.4 when no mapping with that `managed` value exists yet
(reproduced with `goauthentik.io/hola/hola-immich-abc-roleclaim`).

- Hola's provisioner `ensureRoleClaimMapping` uses that query.
- It probably catches the error, warns and returns `undefined`, so a role-claim mapping would never
  be created.
- The bootstrap here looks mappings up by name instead. Needs a Hola issue.

## Recommendation

**Registration.**

- **Pre-registration only** for the MVP. Use one dedicated public Authentik OAuth2 provider per
  Hola instance for MCP (`per_provider` issuer, strict redirect URIs, 5-minute access tokens, no
  refresh-token reliance beyond Authentik defaults).
- Hola publishes the client ID and the exact allowed callback URIs in its UI.
- **Do not** use agentgateway `provider: authentik` (F7).
- DCR and CIMD wait for an Authentik version that implements them (`goauthentik/authentik#8751`).
  Nothing in this design blocks adding them later without changing the resource URI.

**Architecture.** Two acceptable shapes.

**1. Adapter (recommended).** Hola-private ext_authz service, as `fixtures/adapter/adapter.mjs`
demonstrates.

- It owns the one decision per request:
  - ambiguous credentials → 401;
  - prefixed named token → hash lookup;
  - JWT → RS256 + exact `iss` + `aud` = canonical resource + `scope` ∋ `hola:mcp` + `exp`, then
    introspection with a short cache;
  - otherwise 401 with the RFC 9728 challenge.
- It returns `{profile, principal}` for `mcpAuthorization` default-deny.
- This gives:
  - OAuth revocation in about 2 s (RV3) and named-token revocation in milliseconds (RV4);
  - ID-token rejection and fail-closed 503 per request (FL1);
  - gateway startup with no JWKS dependency (F6);
  - one place for F13's bearer-prefixed tokens.
- Costs: one more small container, an introspection secret, and an Authentik call per request
  (cacheable).
- agentgateway serves the PRM with `directResponse`.

**2. Native only** (acceptable if the owner accepts F4/F6):

- `mcp-apikey` + `mcp-oauth` route split exactly as in `config.tmpl.yaml`;
- the `scope` rule (F3);
- `jwks: {file}` managed by Hola (F6);
- OAuth revocation bounded by `access_token_validity` (keep it at 5 min or less) plus token
  deletion on access removal.

**Both shapes need:**

- the aud mapping (F1), the S256 policy (F2) and the group access policy, provisioned and
  drift-checked by Hola;
- client credentials stripped before the upstream (GW6);
- never `jwtAuth` alongside `mcpAuthentication` (F5).

## Client compatibility (desk only)

**DK1 — Claude Code.** `anthropics/claude-code` `CHANGELOG.md` @ `ead3b67`.

- Pre-configured OAuth client for servers without DCR: `claude mcp add --client-id
  [--client-secret]` (`CHANGELOG.md:12166`, 2.1.30).
- CIMD (SEP-991) when the AS has no DCR (`:11335`, 2.1.81).
- Redirect-URI mismatch fix for pre-registered clients (`:8295`, 2.1.231).
- Fixed callback port via `--callback-port` "if your provider accepts only one port" (`:567`,
  2.1.341). This matches F8.
- Requests the scope the server names (`:37`).
- Static headers and `headersHelper` are supported: `:7795`, `:9172`, `:8098`; headers are sent
  during OAuth too (`:4887`).
- A managed `oauth.omitResource` setting exists (`:3563`).

**Expectation:** Claude Code is the best first real client for both the pre-registered OAuth path
and the `X-API-Key` header fallback. The public URL is not required, since the CLI runs on the
owner's machine.

**DK2 — claude.ai / Claude Desktop custom connectors.**

- The MCP docs (`docs/docs/2026-07-28/develop/connect-remote-servers.mdx:27-77`) describe adding a
  custom connector by URL and "follow the authentication prompts". The client matrix lists Claude
  (web/Desktop) (`docs/extensions/client-matrix.mdx:45-46`).
- The primary source (support.claude.com) is **not reachable** here. Owner to verify:
  - connections originate from Anthropic's cloud, so the MCP URL **and** Authentik must be publicly
    reachable over HTTPS;
  - whether an OAuth client ID/secret can be entered manually (pre-registration) or only DCR is
    supported;
  - that custom static headers are not configurable;
  - the exact callback URL to pre-register.

**DK3 — Claude API MCP connector.**

- `BetaRequestMCPServerURLDefinition` = `{type: 'url', url, name, authorization_token?,
  tool_configuration?}`, with no headers (`anthropic-sdk-typescript`
  `src/resources/beta/messages/messages.ts:6706-6717`).
- Only a pre-obtained bearer token can be passed, which means F13, and the server must be publicly
  reachable.

**DK4 — ChatGPT.** The OpenAI Apps SDK authenticated example:

- relies on RFC 9728 PRM + `WWW-Authenticate` (`authenticated_server_python/README.md:15`);
- tells operators to **enable DCR** on the AS (`README.md:34-36`);
- needs a **publicly reachable** URL (ngrok, `README.md:85-93`);
- declares per-tool `securitySchemes` (`main.py:186-191`).

`developers.openai.com` is not reachable here. Owner to verify whether ChatGPT accepts a
pre-registered client ID (no DCR) and static headers. **Expectation:** without DCR, ChatGPT
cannot use Authentik-backed OAuth in the MVP.

**MCP spec context** (2025-11-25, `basic/authorization.mdx`):

- clients MUST send `resource` (`:567`);
- servers MUST validate the audience (`:471`, `:690`);
- clients MUST use S256 and refuse when `code_challenge_methods_supported` is absent (`:598-609`).

The 2026-07-28 revision orders registration as pre-registered → CIMD → DCR → prompt the user
(`basic/authorization/client-registration.mdx:14-18`). Item 4, "prompt the user to enter the client
information", is the pre-registration path for clients that have no built-in entry for Hola.

## Owner decisions needed

1. **Adapter vs native-only** (see Recommendation). The trade-off is F4 + F6 against one extra
   Hola-owned container. Recommendation: adapter.
2. **OAuth revocation bound** if native-only: accept `access_token_validity` (5 min?) + 60 s leeway
   as the OAuth revocation window, or require the adapter.
3. **Loopback redirect policy** (F8): a fixed port per client (e.g. `http://127.0.0.1:<port>/callback`
   per documented client), or allow Authentik `regex` for `127.0.0.1` ports only (contradicts
   "no wildcard").
4. **Named-token presentation** (F13): add `Authorization: Bearer hola_mcp_…` beside `X-API-Key` so
   Anthropic's API connector (and possibly claude.ai) can use the fallback?
5. **Which group(s)** grant MCP access and which profile names (`admin`, `readonly`, …) map to tool
   allowlists. The PoC used `hola-admins` + `hola-mcp-readonly`.
6. **Public exposure**: claude.ai, ChatGPT and the API connector need the MCP endpoint **and**
   Authentik on the public internet (DK2–DK4). Is that acceptable for the MVP, or is the MVP limited
   to local clients (Claude Code, SDK)?
7. File the side-finding Hola bug (`?managed=` → 400 in `ensureRoleClaimMapping`).

## Tests the owner must run

These are NOT RUN here, each for the reason given.

1. **Claude Code, pre-registered OAuth.** Needs a real Claude account and a browser on the owner's
   machine. Run against a Hola test instance with this design:
   ```
   claude mcp add --transport http hola https://mcp.<domain>/mcp --client-id <id> --callback-port <port>
   ```
   Then `/mcp` → authenticate → list and call a tool. Pre-register exactly
   `http://localhost:<port>/callback` and/or `http://127.0.0.1:<port>/callback`; check which host
   Claude Code uses, because strict mode treats them differently (AS5).
2. **Claude Code, header fallback.** `--header "X-API-Key: <token>"`; then revoke the token in Hola
   and confirm the next call fails within 10 s.
3. **claude.ai custom connector.** Needs a public HTTPS URL for the MCP endpoint and Authentik, plus
   a Claude account. Check whether it can use a pre-registered client ID (advanced settings) or fails
   for lack of DCR, and record the callback URL it uses.
4. **ChatGPT connector / Apps SDK developer mode.** Needs a public URL and a ChatGPT account. Same
   questions; expected to fail without DCR.
5. **Claude API MCP connector** with `authorization_token` set to (a) an Authentik access token and
   (b) a prefixed named token (only if decision 4 is yes). Needs an API key and a public URL.
6. **Real browser + MFA.** Repeat E2E1 with an Authentik MFA stage enabled, on the owner's Authentik
   (the PoC flow had password only).
7. **arm64.** Run `./run.sh` on an arm64 host. Images are multi-arch and digests are listed above,
   but only amd64 was executed here.
8. Read `docs.goauthentik.io` for any 2025.10.x note on RFC 8707 / DCR / PKCE enforcement settings
   that the source review could have missed (the docs host was blocked here; the source at
   `version/2025.10.4` was used instead).
