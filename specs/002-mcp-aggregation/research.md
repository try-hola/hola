# Research: Aggregated MCP Endpoint — MCP Gateway 01 proof of concept and decisions

**Feature**: [spec.md](./spec.md) (spec 002, revised in place 2026-12-16) | **Plan**: [plan.md](./plan.md)

**Date**: 2026-12-16 | **Hola base**: `main` @ `da8517b` (branch `002-mcp-gateway-poc`) | **Catalog base**: try-hola/apps `main` @ `5048b18`

This file is the MCP Gateway 01 report required by the owner brief: what was tested, against
which exact artifacts, how to reproduce it, what was expected and observed for every gate, and
the decisions taken from that evidence. It merges two proofs of concept that ran against real
Docker containers on 2026-12-16:

- **Gateway PoC** — [`poc/gateway/`](./poc/gateway/README.md): standalone agentgateway as the
  aggregation data plane (aggregation, naming, schema preservation, upstream credentials, policy,
  reload, sessions, protocol eras, network isolation, listener hardening).
- **Auth PoC** — [`poc/auth/`](./poc/auth/README.md): Authentik as Hola pins it, behind Traefik, as
  the OAuth authorization server for that data plane, plus a candidate Hola-private ext_authz
  adapter.
- *(Added 2026-12-17)* **Combined PoC** — [`poc/combined/`](./poc/combined/README.md): the one combined gateway configuration
  (adapter route + full hardening + stateless/failOpen/prefixMode), a revised adapter with
  `Bearer hola_mcp_…`, an Authentik outage sequence, owner-only secret layouts under a non-root
  writer, header-strip semantics and upstream host naming on two same-named deployments. It closes
  the gaps §9 listed (§3.5).

The PoC directories are evidence written by their own runs; this file cites them and does not
restate their raw output. Every row below points at the evidence file that carries the exact
expected and observed values. **No real third-party MCP client (Claude Code, claude.ai, ChatGPT,
the Claude API connector) was run.** Client support is recorded as desk research only and is
**NOT RUN** (§6).

---

## 1. Artifacts under test (exact versions and digests)

| Component | Reference | Digests (resolved 2026-12-16) | Source |
|---|---|---|---|
| agentgateway | `ghcr.io/agentgateway/agentgateway:v1.8.1`, revision `b22a72a024a29699b559ea8df2deb32c7bcb4ccf`, Apache-2.0 | index `sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695`; linux/amd64 `sha256:dccec864e142adac5e17f88097954cea130028382f4bc937a8b2aacf60d0c7cb`; linux/arm64 `sha256:a857f1a68f0207964a14146992f5b26b8133bcee082dfce71f5ccd880eb975b7` | [gateway README, "Versions under test"](./poc/gateway/README.md#versions-under-test) |
| Authentik | `ghcr.io/goauthentik/server:2025.10` (Hola's pin, `packages/compose/docker-compose.yml:332,360`), reporting `version_current` 2025.10.4, source tag `version/2025.10.4` = `7b0f19465b64905b49357e10dc15abffec3737d0` | index `sha256:4b4f9ae106dbda902b836aa7a79d2f456b8302f090b862f7ad1bf268402730b2`; amd64 `sha256:cf2fe750fe901eb1f30fb9e7f9e3a416712980283c74016b529c676c832c9e51`; arm64 `sha256:aab33388efeffeb974ed39d8349e0e75e52713405c78daab57ce670475918be7` | [auth README, "Versions and digests"](./poc/auth/README.md#versions-and-digests-pinned-resolved-2026-12-16) |
| Traefik | `traefik:v3.5.6` (Hola's pin, `docker-compose.yml:26,38,268`) | index `sha256:16acb89c6db341182970d6fdafece31303b0a380a8ed7aa51682e225229bf1d2`; amd64 `sha256:e157892efcf505bb9b3e5c79011ebf398e5f583acd240572e1a47f0b2044c74a`; arm64 `sha256:a69af86fc1ea6c8470acb020f9df6cfe45d3f3cc56445a654b296d8dd0484a6c` | auth README, same section |
| Postgres (Authentik DB, auth PoC) | `postgres:16-alpine` | index `sha256:32d89e53fae4fdd5b1dfc4d5b3bab30ddc63bc11828467ac89f80e4fcb9ae585` | auth README |
| Fixture base image | `node:22-alpine` via `mirror.gcr.io` (Docker Hub returned 429) | index `sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400` (node v22.24.0) | both READMEs |
| MCP SDKs | `@modelcontextprotocol/sdk` 1.32.2 (protocol up to `2025-11-25`); `@modelcontextprotocol/client` / `@modelcontextprotocol/server` 2.5.0 (legacy up to `2025-11-25` plus `2026-07-28` via `server/discover`) | exact pins in `poc/gateway/fixtures/package-lock.json`, `poc/auth/client/package-lock.json` | gateway README |
| Auth PoC client tooling | `undici` 7.30.5, `jose` 6.3.1, Playwright 1.63.0 headless Chromium (preinstalled), Node 22 | `poc/auth/client/package-lock.json` | auth README |
| Scanner | trivy 0.77.0 (GitHub release asset, sha256 `c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6`) | — | `poc/gateway/run.sh:25-26` |
| Host | Docker 29.9.3, linux/amd64, no IPv6 | — | gateway README |

Desk sources (shallow clones, read only, never built) are listed in the
[auth README](./poc/auth/README.md#versions-and-digests-pinned-resolved-2026-12-16):
`modelcontextprotocol/modelcontextprotocol` @ `f6120005`, `anthropics/claude-code` @ `ead3b679`,
`anthropics/anthropic-sdk-typescript` @ `968a282b`, `openai/openai-apps-sdk-examples` @ `18cc38e7`,
`agentgateway/agentgateway` @ `b22a72a`.

## 2. How to reproduce

Both harnesses are self-contained, publish no host ports, touch only resources carrying their own
prefix (`mcp01-gw-*`, `mcp01-auth-*`), and tear everything down on exit.

```bash
# Gateway half (~7 min). Exit 0 iff every FAIL is in KNOWN_FINDINGS (poc/gateway/run.sh:30).
cd specs/002-mcp-aggregation/poc/gateway
./run.sh                  # rebuild fixtures, rerun every gate, clean up
KEEP=1 ./run.sh           # leave the topology up
SKIP_SCAN=1 ./run.sh      # skip the trivy download/scan (INV-VULN becomes NOT RUN)
WORK=/tmp/x ./run.sh      # keep rendered configs, throwaway keys and raw logs

# Auth half (~10-15 min; Authentik first boot 2-3 min). Exit 1 on any FAIL.
cd specs/002-mcp-aggregation/poc/auth
./run.sh                  # up -> provision -> checks -> evidence -> tear down
KEEP=1 ./run.sh           # leave the stack and .run/ for inspection
ONLY=gateway,RV3 ./run.sh # subset by area or gate id

# Combined (added 2026-12-17; ~13 min). Exit 0 iff every FAIL is in KNOWN_FINDINGS (scripts/checks.mjs:48).
cd specs/002-mcp-aggregation/poc/combined
./run.sh                  # build, provision Authentik, every gate, evidence, tear down (prefix mcp01-cmb-*)
KEEP=1 WORK=/x ./run.sh   # leave the stack; then REUSE=1 WORK=/x ./run.sh reruns only the checks
```

**Prerequisites.**

- Gateway half: Docker with buildx, node + npm (only to `npm ci` the pure-JS fixture dependencies
  into a staging dir outside the repo), jq, curl, python3, sha256sum, openssl.
- Auth half: Docker with Compose v2, Node ≥ 20, npm, openssl, curl, and Playwright resolvable via
  `NODE_PATH` with its Chromium. `run.sh` runs `npm ci` in `client/` when needed (the resulting
  `client/node_modules/` is git-ignored by `poc/auth/.gitignore`).
- *(Added 2026-12-17)* Combined: the auth half's prerequisites plus jq, and **root** (it `chown`s
  the Hola stand-in's data dir to uid 1500). It reuses the auth half's `client/node_modules/` and
  touches only `mcp01-cmb-*` resources.
- **Network hosts the runs needed** (the sandbox allowlist must include them):
  `ghcr.io` and `pkg-containers.githubusercontent.com` (agentgateway, Authentik and the trivy DB
  live on GHCR; blobs are served from the second host); `mirror.gcr.io` (node fixture base; Docker
  Hub rate-limited the host) and Docker Hub for `traefik` / `postgres`; `registry.npmjs.org`
  (`npm ci`); `github.com` plus its release-asset CDN (trivy binary, only without `SKIP_SCAN=1`).
- **Hosts that were NOT reachable** and therefore bound some rows to NOT RUN or desk-only:
  Sigstore TUF/Rekor (cosign verification), `docs.goauthentik.io`, `modelcontextprotocol.io`,
  `support.claude.com`, `developers.openai.com`.

**Configs used.** Gateway: `poc/gateway/configs/main.yaml`, `modern.yaml`,
[`hardened.yaml`](./poc/gateway/configs/hardened.yaml) (the recommended listener posture; `__KH_*__`
and `__FRONT_CIDR__` are filled at run time). Auth:
`poc/auth/config/agentgateway/config.tmpl.yaml` (every route variant; its comments carry the
findings), `poc/auth/config/traefik/dynamic.yml`, `poc/auth/scripts/bootstrap-authentik.mjs`
(the Authentik objects, including the recommended policy and mapping expressions), and the
candidate adapter `poc/auth/fixtures/adapter/adapter.mjs`. No committed config contains a
credential: upstream tokens are file references and client keys are SHA-256 verifiers.

**Last runs.** Gateway: 2026-12-16, `run.sh` exit 0 (59 records in `results.json`: 41 PASS,
8 FAIL — all in `KNOWN_FINDINGS`, 10 INFO). Auth: 2026-12-16 from a clean stack, amd64, 37/37
PASS ([`results.md`](./poc/auth/evidence/results.md)), teardown verified. Both runs grep their
kept evidence for every generated raw secret; none was found. *(Added 2026-12-17)* Combined:
2026-12-17 from a clean stack, `run.sh` exit 0 — 55 gates, 45 PASS, 7 FAIL (all in
`KNOWN_FINDINGS`), 3 INFO; teardown verified (no `mcp01-cmb-*` container, network, volume or image
left); evidence hygiene grep clean.

## 3. Gate results

Result meanings, as the harnesses use them: **PASS** — the requirement holds (for an auth-PoC
*finding* row, PASS means the documented behaviour was reproduced; read the note). **FAIL** — the
requirement is not met by the default; each FAIL is a recorded finding with a mitigation that is
itself a gate. **INFO** — measured behaviour, recorded. **NOT RUN** — not executed here; the
reason is given. Evidence: gateway rows → [`poc/gateway/evidence/results.json`](./poc/gateway/evidence/results.json)
(search `"gate": "<id>"`); auth rows → [`poc/auth/evidence/results.json`](./poc/auth/evidence/results.json)
(search `"id": "<id>"`) and [`results.md`](./poc/auth/evidence/results.md).

### 3.1 Gateway PoC (agentgateway v1.8.1)

| Gate | What was tested | Expected | Observed | Result |
|---|---|---|---|---|
| INV-DIGEST | Tag → recorded index; per-arch digests | tag resolves to the recorded index | index + amd64 + arm64 digests as in §1; `:latest` = same index | PASS |
| INV-VERSION | Binary version | v1.8.1 at `b22a72a` | `--version` JSON matches | PASS |
| INV-LICENSE | License at tag and OCI label | Apache-2.0 | Apache-2.0, both | PASS |
| INV-ARCH | amd64 runs; arm64 present | runs on both | amd64 runs; arm64 manifest is an AArch64 ELF, **runtime NOT RUN** (no arm64 host or emulation) | PASS (arm64 runtime NOT RUN) |
| INV-PROVENANCE | SLSA provenance | attestation present | BuildKit SLSA for both platforms; builder = project's GitHub Actions; source = tagged commit | PASS |
| INV-SBOM | SBOM attestation | attached | none attached | **FAIL** (supply-chain record only) |
| INV-SIGNATURE | Cosign signature | verifiable | `.sig` exists, identity `…/release.yml@refs/tags/v1.8.1`; **verification NOT RUN** (Sigstore unreachable) | INFO |
| INV-VULN | Vulnerability scan | no HIGH/CRITICAL in shipped content | image: 0; Rust binary has no cargo-auditable data; `Cargo.lock` HIGH 3 / MEDIUM 2 all in `rmcp 0.10.0`, a test-only dev-dependency | INFO |
| CFG-VALIDATE | `--validate-only` | non-zero exit on bad config | rc=1 with precise message for bad YAML, unknown field, `_`/uppercase target name, bad CEL, duplicate target, **missing secret file**; good config rc=0 | PASS |
| AGG-1 | Aggregation, duplicate names, routing, order | prefixed, routed, stable | `a_search`→A, `b_search`→B; identical order across sessions | PASS |
| AGG-2 | Prefix charset/length | bounded | `<target>_<tool>`, never truncated; longest 169 chars; 6 names > 64; UUID prefix costs 41 chars | INFO |
| AGG-3 | Default `prefixMode: conditional` | — | one target ⇒ unprefixed names, renamed when a second app arrives | INFO |
| PRES-1 | Schema/annotations/`_meta` on `tools/list` | verbatim | byte-identical inputSchema; outputSchema, title, annotations, tool `_meta` kept | PASS |
| PRES-2 | structuredContent/isError/content annotations/result `_meta` | verbatim | all preserved | PASS |
| UPAUTH-1 | Per-target bearer from a scoped file | upstream sees file value, config has none | exactly `Bearer <file>`; token absent from config | PASS |
| UPAUTH-2a | Default stripping of client credential headers | stripped | client `Authorization`, `Cookie`, `X-Authentik-Username`, `X-Forwarded-For` **reach** the upstream | **FAIL** |
| UPAUTH-2b | Mitigation `requestHeaderModifier.remove` per target | nothing leaks | nothing leaked | PASS |
| HOST-1 | Host toward upstream | — | rewritten to target host without port; client Host not forwarded | INFO |
| PROF-1 | Named static keys + per-profile default deny | 401 before MCP data; profile filtering | no/wrong/`Bearer`-sent key → 401; `sha256:` keyHash only; profiles see 0 / 5 / 48 tools | PASS |
| AUTHZ-1 | Guessed tool on `tools/call` | denied, no upstream contact | 400 `-32602 unknown resource`; 0 upstream `tools/call` | PASS |
| COND-1 | CEL target `condition` | excluded before contact | 0 requests at the excluded target for limited/none profiles | PASS |
| FAIL-1 | `failOpen` with dead + slow targets | dead omitted | dead target omitted; **`tools/list` waits for the slowest target** (3009 ms) | PASS |
| FAILC-1 | Default `failClosed` with one dead target | — | `initialize` 500 for every client | INFO |
| TIME-1 | Per-target `requestTimeout: 5s` on a streamed call | bounded at 5 s | 9 s SSE call completed (9013 ms) | **FAIL** |
| TIME-2 | Route `responseIdleTimeout: 4s` | bounded | ended at 4009 ms by dropping the stream (no JSON-RPC error); upstream ran to completion | PASS (crude) |
| CANCEL-1 | Cancellation | forwarded | `notifications/cancelled` forwarded, upstream aborts; raw disconnect does not cancel | PASS |
| CONC-1 | Concurrency | — | 20 parallel 1.5 s calls in 1541 ms; **no native concurrency cap** | INFO |
| RATE-1 | `localRateLimit` | rejects over budget without upstream contact | 10/60 s: rejected as `isError` result; never reaches upstream | PASS |
| MULTI-1 | One target, two endpoints (shared alias) | stateful upstream works | per-request balancing; 16 unknown-session requests, 8 failed calls | **FAIL** |
| SESS-1 | Legacy initialize + `Mcp-Session-Id` | negotiates 2025-11-25 | negotiated; **without `SESSION_KEY` the id is plaintext JSON listing targets** | PASS |
| SESS-KEY | `SESSION_KEY` set | opaque id | AES-256-GCM | PASS |
| SESS-2 | Upstream `tools/list_changed` | delivered | 402 ms over GET SSE | PASS |
| RELOAD-1 | Remove target via atomic rename | new sessions cannot route | 256 ms | PASS |
| SESS-3 | Stale session → removed target | fail closed | 404 `session not found`; 0 calls | PASS |
| SESS-4 | Target-set change → existing sessions | notified or invalidated | **invalidated** (404), never notified | PASS |
| SESS-5 | SDK client recovers after the 404 | re-initializes | TS SDK 1.32.2 and 2.5.0 (legacy) throw on every later call | **FAIL** |
| SESS-6 | `mcp.statefulMode: stateless` | clients survive target changes | no session id; v1 client survives 50→42 tools; per call: initialize + initialized + call + DELETE upstream | PASS |
| REVOKE-1 | Withdrawal latency on an existing session | ≤ 10 s | key removal median 277 ms; tool-rule removal median 275 ms | PASS |
| RELOAD-2 | Invalid config on reload | — | **previous config kept; a revocation carried by the bad file does not apply**; `agentgateway_config_synchronized` 1→0→1 | INFO |
| SECRET-1 | Rotate backend credential file | picked up live | recovered 447 ms after atomic rename | PASS |
| RESTART-0 | Session before restart | — | call OK (recorded once per restart variant) | PASS |
| RESTART-1 (no / with `SESSION_KEY`) | Gateway restart | config re-applied | re-applied; pre-restart session id still works (state is in the id) | PASS |
| ERA-1 | v2 client vs all-2026 upstreams | negotiates 2026-07-28 | 2026-07-28, stateless; aggregate list `ttlMs: 0, cacheScope: private` | PASS |
| ERA-2 | v1 client vs same gateway | legacy served | `2025-11-25` | PASS |
| ERA-3 | Revocation, modern era | ≤ 10 s | 298 ms; legacy session also denied; nothing cached client-side | PASS |
| ERA-4 | v2 `auto` client vs 2025-only upstreams | — | falls back to `2025-11-25`; forced 2026 request fails upstream | INFO |
| ERA-5 | Target-set change, modern client | next list shows new set | yes, no reconnect; legacy session 404 | PASS |
| ISO-1 | Per-app networks, gateway attached to both | A ↛ B | A→B by name ENOTFOUND, by IP timeout; A→own DB 200 | PASS |
| ISO-2a | Admin (15000) from an app network | unreachable | ECONNREFUSED (loopback default) | PASS |
| ISO-2b | Default stats (15020)/readiness (15021) | unreachable | bind `0.0.0.0`, answer 200; metrics disclose target and tool names | **FAIL** |
| ISO-3a | Default data plane from an app network | unreachable | reachable (401 without a key) | **FAIL** |
| ISO-3b | Mitigation `cidr(<front>).containsIP(source.address)` | app network refused | app network with a valid key 403; front 200 | PASS |
| ISO-4 | Same alias on two app networks | resolves per network | `mcp` silently resolves to app A only; unique alias correct | **FAIL** |
| ISO-5 | Runtime posture | least privilege | uid 65532, read-only rootfs, cap-drop ALL, no-new-privileges, no socket, no ports | PASS |
| ISO-6 | Contrast: one shared MCP network | — | A reaches B's MCP service directly (200), bypassing the gateway | INFO |
| ADMIN-1 | Admin over unix socket: reload status | observable | `/api/runtime` `configReload.synchronized` + `lastError`; `/config_dump` holds no raw key; `storage.mode: readOnly` ⇒ `POST /api/config` 403; **readiness stays 200 after a rejected reload** | PASS |
| ADMIN-2 | Admin, stats, readiness on unix sockets | no TCP listener but data plane | 15000/15020/15021 ECONNREFUSED from every network; data plane serves | PASS |
| (Traefik in front of the gateway half) | — | — | not in this topology; ISO-3b assumes Traefik's address is in the front subnet | NOT RUN |
| (real third-party clients) | — | — | only the official TS SDKs | NOT RUN |

### 3.2 Auth PoC (Authentik 2025.10.4 + Traefik v3.5.6 + agentgateway v1.8.1)

| Gate | Kind | What was tested | Observed (abridged; full values in `results.json`) | Result |
|---|---|---|---|---|
| D1 | gate | No credential | 401 + `WWW-Authenticate: Bearer resource_metadata=…/.well-known/oauth-protected-resource/mcp`; upstream untouched | PASS |
| D2 | gate | RFC 9728 PRM | `resource` = canonical URI, `authorization_servers` = provider issuer, `scopes_supported` ∋ `hola:mcp`; gateway adds hard-coded `mcp_protocol_version: "2025-06-18"` | PASS |
| D3 | gate | AS discovery | issuer matches; `code_challenge_methods_supported` `["plain","S256"]`; no `registration_endpoint`; no CIMD flag; RFC 8414 path-insert works only with trailing slash | PASS |
| D4 | finding | `provider: authentik` mode | gateway advertises itself as AS and a mock DCR that returns the static client id for any `redirect_uris` | PASS (reproduced) |
| AS1 | finding | RFC 8707 `resource` | silently ignored; `aud` = `client_id` | PASS (reproduced) |
| AS2 | gate | Audience binding via scope mapping | access-token `aud` = canonical resource (ID token gets it too) | PASS |
| AS3 | finding | Native PKCE | optional; `plain` accepted; no method ⇒ `plain` | PASS (reproduced) |
| AS4 | gate | S256 via expression policy | no-PKCE and `plain` denied at authorize; wrong verifier `invalid_grant` | PASS |
| AS5 | gate | Exact redirect URI | other port / trailing slash / other path / `localhost` vs `127.0.0.1` / extra query all rejected | PASS |
| AS6 | gate | Group access policy | outsider refused at authorize | PASS |
| AS7 | gate | Token format | RS256 + `kid`; access and ID tokens share `iss`/`aud`/`kid`/`typ`; only `scope`, `azp`, `uid` differ | PASS |
| AS8 | gate | Profile/group claims | `hola_mcp_profile` + `groups` in access token | PASS |
| AS9 | gate | Registration | no DCR, no CIMD in 2025.10.4 | PASS |
| GW1 | gate | Valid access token | initialize, list, call | PASS |
| GW2 | gate | ID token as bearer | 403 before upstream, needs route rule `has(jwt.scope) && …hola:mcp` | PASS |
| GW2b | finding | `mcpAuthentication` alone | ID token opens a session and calls an admin tool | PASS (reproduced) |
| GW3 | gate | Tokens for other Hola surfaces | dashboard, confidential app, plain MCP provider: 401, no upstream | PASS |
| GW4 | gate | Same issuer, wrong audience | 401; right audience 200 | PASS |
| GW5 | gate | Signature/alg attacks | `alg=none`, HS256-with-RSA-key, foreign key, tampered payload: 401 native and adapter | PASS |
| GW6 | gate | Client credentials to upstream | never (Authorization, X-API-Key, Cookie) | PASS |
| GW7 | gate | Per-profile default deny (OAuth claim) | reader sees only `whoami`; `admin_echo` `-32602` | PASS |
| GW9 | finding | `jwtAuth` next to `mcpAuthentication` | silently replaces it; anonymous initialize reaches upstream | PASS (reproduced) |
| CB1 | gate | Native OAuth + `X-API-Key` on one `/mcp` | route split by header; invalid key 401 without fall-through; key + bearer 403 | PASS |
| CB2 | gate | Adapter OAuth + `X-API-Key` on one route | ambiguous → 401; ID token → 401; per-profile default deny on `extauthz.profile` | PASS |
| E2E1 | gate | TS SDK 1.32.2 end to end (native route) | 401 → PRM → AS metadata → pre-registered public client → code + S256 in Chromium → list + call | PASS |
| E2E2 | gate | Same through the adapter route | reader → `whoami` only | PASS |
| E2E3 | finding | SDK with no client id (DCR) or CIMD URL | stops: "does not support dynamic client registration" | PASS (reproduced) |
| E2E4 | finding | SDK with no config vs `provider: authentik` | completes through the gateway's mock DCR | PASS (reproduced) |
| GW8 | gate | Expiry | native accepts at `exp+5s` (60 s fixed leeway), rejects at `exp+63s`; adapter rejects at `exp` | PASS |
| RV1 | gate | Native `X-API-Key` revocation on a live session | 401 after ≈0.26 s; 0 upstream calls after denial | PASS |
| RV2 | finding | Native OAuth revocation | deleted token still accepted 15 s later (bounded only by 5-min validity) | PASS (reproduced) |
| RV3 | gate | Adapter OAuth revocation | introspection inactive → 401 after ≈2.1 s (2 s cache); 0 upstream calls | PASS |
| RV4 | gate | Adapter `X-API-Key` revocation | 401 within 3–4 ms; 0 upstream calls | PASS |
| RV5 | finding | Group removal vs deactivation | group removal: token accepted until `exp` (both paths); deactivation: adapter denies, native accepts | PASS (recorded) |
| FL1 | gate | Authentik down | adapter 503, no upstream contact; native keeps accepting on cached JWKS; anonymous 401 | PASS |
| FL2 | gate | Gateway (re)start while JWKS unreachable | agentgateway **exits** (`failed to load JWKS`); every route down, crash-loops; fail-closed | PASS |
| FL3 | gate | Recovery | both paths serve again 3–5 s after Authentik returns, no operator action | PASS |
| DK1–DK4 | desk | Claude Code, claude.ai/Desktop, Claude API connector, ChatGPT | see §6 | DESK-ONLY / NOT RUN |

### 3.3 Spec 002 PoC gates 1–11 (the gates the original spec required before planning)

| Spec 002 gate | Verdict 2026-12-16 | Evidence | Disposition (spec 002 traceability) |
|---|---|---|---|
| 1. Pinned release runs standalone on target arches | **PASS on amd64; arm64 runtime NOT RUN** (manifest and ELF verified) | INV-DIGEST, INV-VERSION, INV-ARCH, ISO-5 | Keep; arm64 run is an owner test (§7 item 7) and an M09 gate |
| 2. Multiplexes two servers, deterministic prefixes for duplicates | **PASS** with `prefixMode: always` (default `conditional` renames tools when a second app arrives) | AGG-1, AGG-2, AGG-3 | Amended (prefix basis, short ids, 64-char warning) |
| 3. Reloads target changes without restart | **PASS** (≈0.26 s via file watch) — **but** a rejected reload silently keeps the old config | RELOAD-1, RELOAD-2, ADMIN-1, CFG-VALIDATE | Amended (validate-only before write, confirm `configReload`) |
| 4. Removed targets not invocable via stale sessions | **PASS** (404 legacy; next-request for modern) | SESS-3, ERA-5, REVOKE-1 | Amended (stateless; per-request authz) |
| 5. `list_changed` or reliable reconnect after invalidation | **FAIL as written**: config changes are never notified (SESS-4) and SDK clients do not reconnect (SESS-5). Met by the stateless mitigation | SESS-4, SESS-5, SESS-6 | Superseded (stateless mode; FR-047) |
| 6. Per-target bearer from a protected file | **PASS**, hot rotation | UPAUTH-1, SECRET-1 | Keep |
| 7. Correct PRM; validates Authentik iss/JWKS/aud | **PASS** | D1, D2, GW1–GW5 | Keep |
| 8. Authentik 2025.10 issues an audience-bound token for a pre-registered public PKCE client | **PASS with configuration, not natively**: audience from a scope mapping (RFC 8707 ignored), S256 from a policy | AS1–AS4, GW3, GW4, E2E1 | Amended (FR-056) |
| 9. One client with pre-registered id; one with `X-API-Key` | **PASS in harness only** (TS SDK; curl/SDK). **Real clients NOT RUN** | E2E1, E2E2, CB1, CB2 | Amended (real-client rows move to M05/M09 owner tests) |
| 10. Admin unreachable while keeping health/reload | **PASS with hardening**; defaults FAIL (stats/readiness on `0.0.0.0`) | ISO-2a, ISO-2b, ADMIN-1, ADMIN-2 | Amended (unix sockets mandatory) |
| 11. OAuth JWTs and opaque tokens coexist without fall-through | **PASS** natively (route split) and via adapter | CB1, CB2 | Keep |
| Revocation ≤ 10 s (spec requirement, not a numbered gate) | **PASS for named tokens** natively and via adapter; **FAIL natively for OAuth** (RV2); PASS via adapter (RV3) | RV1–RV4, REVOKE-1, ERA-3 | Drives owner decision 1 (adapter) |

### 3.4 Owner-brief gate M01

M01 — "Exact pinned standalone agentgateway and Authentik versions qualify agreed client/protocol
matrix; revised spec 002 records decisions and unresolved limits."

| M01 part | Status | Why |
|---|---|---|
| Pinned agentgateway qualifies as data plane | **Met (amd64)** | §3.1; no blocker; 8 FAILs each have a native mitigation that passed, except INV-SBOM (record only), TIME-1 (crude bound only) and MULTI-1 (contract restriction) |
| Pinned Authentik qualifies as authorization server | **Met with configuration** | §3.2; scope mapping, S256 policy, scope rule, strict redirect, adapter |
| Protocol matrix (2025-11-25 / 2026-07-28) | **Met for the official TS SDKs** | ERA-1–ERA-5, SESS-1–SESS-6 |
| Client matrix (real clients) | **NOT RUN** | §6; owner tests §7 |
| arm64 runtime | **NOT RUN** | INV-ARCH |
| Spec 002 revised with decisions and limits | **Done** in this change | [spec.md § Clarifications](./spec.md#session-2026-12-16-reconciliation-with-shipped-work--mcp-gateway-01-poc) |

M01 is therefore **partially met**: the infrastructure half is qualified; the real-client half is
an explicit, recorded limit that M05/M09 must close before any client compatibility is claimed.

### 3.5 Combined PoC (added 2026-12-17)

Evidence: [`poc/combined/evidence/results.json`](./poc/combined/evidence/results.json) (search
`"id": "<id>"`); summary and per-gate values in the [combined README](./poc/combined/README.md#results).
Gap numbers are the ones this run was asked to close.

| Gap | Gates | Verdict | What it settles |
|---|---|---|---|
| 1. One combined config, `--validate-only` and running | CFG-VALIDATE, CFG-ROUTESFORM-VALIDATE, CFG-NO-JWKS, GW-START, AGG-ALWAYS, CALL-THROUGH, STATELESS, AUTHZ-DENY, PRM-CHALLENGE, TIMEOUT, FAILOPEN, CIDR-NETAUTHZ, SOCKETS, POSTURE, PREFIX-SINGLE, RATE, ROUTESFORM-RUN, RESTORE | **PASS** (18/18) | The whole template validates and behaves; every setting is expressible in `binds` and in `gateways`+`routes` form; `prefixMode: always` exercised (one target still prefixed). Key-by-key source locations: [contracts/gateway-config.md](./contracts/gateway-config.md#where-each-key-lives-v181-source) |
| 1. Placement findings | CIDR-ROUTE (INFO), DNS-NO-MAXTTL (finding) | recorded | Front-CIDR rule must be `frontendPolicies.networkAuthorization` (route form lets apps test credentials, 403 vs 401); `config.dns.maxTtl` required (Docker DNS TTL 600 s; ≥ 90 s of 503s without it) |
| 2. Hola tokens in the adapter | TOK-PRESENT, TOK-REJECT, TOK-STORE-DOWN, TOK-REVOKE, JWT-OK | **PASS** (5/5) | `Bearer hola_mcp_…` and `X-API-Key` accepted; ambiguous/wrong/unknown/malformed/expired/revoked → 401 with no upstream contact; revocation 14 ms on a connected client; store unreadable → 503; JWT path unchanged |
| 3. Authentik outage | OUT-PREP, OUT-A1, OUT-A2, OUT-B1, OUT-C1, OUT-C2, OUT-D | **PASS** (7/7) | (a) gateway restarts/starts and serves in < 1 s; (b) Hola tokens 200; (c) OAuth **503** (`introspection-unavailable` warm, `jwks-unavailable` after adapter restart); (d) OAuth back 6.6 s after Authentik, no operator action |
| 4. Owner-only secrets | SEC-LAYOUT, SEC-B, SEC-B-CONTROL, SEC-B-CROSS, SEC-B-GW-NOREAD-STORE, SEC-C, SEC-ROTATE PASS; SEC-LITERAL **FAIL (finding)**; SEC-ROOTCHOWN, ADMIN-SOCK-NONROOT INFO | **Decision 4's literal modes do not work**; layout B works | `0600` Hola-owned files are unreadable by uid 65532. Per-consumer group layout (`2750`/`0440`, `--group-add`) works, each consumer reads only its own files; layout C (`chown` to consumer, `0400`) needs root. **Decided 2026-12-17: layout B** (spec Clarifications, Session 2026-12-17; C rejected) |
| 5. Header stripping | HDR-EXACT, HDR-ROUTE-ONLY, HDR-TARGET-ONLY PASS; HDR-WILDCARD, HDR-TARGET-AUTHZ **FAIL (findings)** | exact names only | Wildcards validate and do nothing; exact 26/27-name lists strip everything; `authorization` must not be stripped on a `backendAuth` target |
| 6. Upstream host names | HOST-DNS, HOST-GW-VALIDATE, HOST-ALIAS, HOST-CNAME, HOST-RECREATE PASS; HOST-CNAME-LONG, HOST-BARE, HOST-ALIAS-SPOOF **FAIL (findings)** | alias recommended, with guards | Alias and container name both 100/100 and survive recreate; container name breaks past 63 chars (Hola: service names > 19 chars); bare name ambiguous (ISO-4); an app alias on an earlier-sorting network captures another deployment's target 100/100 |

## 4. Findings that change spec 002

Each finding cites the gate(s) that produced it. The spec change it drives is in
[spec.md § Clarifications](./spec.md#session-2026-12-16-reconciliation-with-shipped-work--mcp-gateway-01-poc).

| # | Finding | Evidence | Spec consequence |
|---|---|---|---|
| F-G1 | Target-set changes invalidate every legacy session and official SDK clients do not recover | SESS-4, SESS-5 | `statefulMode: stateless` (FR-047); drop "notify via `list_changed` on config change" |
| F-G2 | No endpoint affinity: a multi-replica stateful upstream breaks | MULTI-1, SESS-6 | MCP services single-replica or session-free (FR-054) |
| F-G3 | One shared MCP network lets app A call app B's MCP service directly | ISO-1, ISO-6 | Fixed decision 9 superseded; no shared network (FR-044) |
| F-G4 | Identical alias on two app networks silently resolves to one | ISO-4 | Deployment-unique upstream host name, contract-tested (FR-032 amended) |
| F-G5 | Client credentials pass through by default | UPAUTH-2a/2b, GW6 | Header strip on every target, contract-tested (FR-027 amended) |
| F-G6 | A rejected config keeps the old one, so a revocation carried by it does not apply; readiness stays 200 | RELOAD-2, ADMIN-1, CFG-VALIDATE | Validate-only before atomic write, then confirm `configReload`; MCP readiness fails closed; withdrawal barrier (FR-052) |
| F-G7 | Default conditional prefixes rename tools; names exceed 64 chars | AGG-2, AGG-3 | `prefixMode: always`, short `[a-z0-9]` target id, >64-char warning (FR-055) |
| F-G8 | Default `failClosed` lets one dead app 500 every `initialize`; slow target delays every list | FAILC-1, FAIL-1 | `failureMode: failOpen`; per-target latency in status (FR-051) |
| F-G9 | Per-target `requestTimeout` does not bound streamed calls; only route `responseIdleTimeout` does, crudely; no concurrency cap | TIME-1, TIME-2, CONC-1, RATE-1 | FR-033 amended: `responseIdleTimeout` + `localRateLimit`; concurrency cap recorded as a gap |
| F-G10 | Session ids leak upstream topology without `SESSION_KEY` | SESS-1, SESS-KEY | Moot under stateless mode; if a stateful mode is ever enabled, `SESSION_KEY` from an owner-only env file (FR-051) |
| F-G11 | 2026-07-28 end to end only if every upstream supports it | ERA-1, ERA-4 | Aggregate era = lowest common across upstreams (FR-047) |
| F-G12 | Default stats/readiness/data plane reachable from app networks | ISO-2b, ISO-3a, ISO-3b, ADMIN-2 | Unix sockets + front-CIDR authorization rule (FR-045) |
| F-G13 | Default `enableIpv6: true` exits on IPv6-less hosts | gateway README finding 13 | `enableIpv6: false` where the host has no IPv6 (FR-051) |
| F-A1 | Authentik ignores RFC 8707 `resource` | AS1, AS2 | "audience = canonical resource URI via a per-provider scope mapping" (FR-056) |
| F-A2 | PKCE S256 not enforced natively | AS3, AS4 | Provisioned S256 expression policy, drift-checked (FR-056) |
| F-A3 | ID token indistinguishable by `iss`/`aud`/`alg`/`typ` | AS7, GW2, GW2b | `scope` ∋ `hola:mcp` mandatory (adapter check) |
| F-A4 | Native OAuth revocation impossible; group removal never revokes | RV2, RV5 | Adapter with introspection (owner decision 1); Hola deletes the user's MCP tokens on access removal (FR-057) |
| F-A5 | `jwtAuth` beside `mcpAuthentication` silently disables it | GW9 | Renderer never emits it; lint (FR-056) |
| F-A6 | agentgateway refuses to start with an unreachable JWKS | FL2 | Adapter owns JWT validation; gateway config carries no JWKS URL (owner decision 1) |
| F-A7 | `provider: authentik` advertises a fake registration capability | D4, E2E4 | Never used (FR-056) |
| F-A8 | Strict redirect URIs vs random loopback ports | AS5 | Fixed callback port per client; no regex (FR-056) |
| F-A9 | Global issuer mode is not discoverable | GW4 note | `per_provider` issuer (FR-056) |
| F-A10 | Native expiry leeway 60 s, not configurable | GW8 | Adapter (zero leeway) is the validator |
| F-A11 | RFC 8414 path-insert works only with trailing slash; `none` missing from auth methods | D3 | Owner test per real client (§7) |
| F-A12 | A denied `tools/call` is indistinguishable from a missing tool (`-32602`) | GW7, CB1 | Audit distinguishes; clients cannot (recorded, no change) |
| F-A13 | Hosted Anthropic clients cannot set `X-API-Key` | DK2, DK3 (desk) | Accept `Authorization: Bearer hola_mcp_…` too (owner decision 1); **this presentation was not exercised by either PoC** *(2026-12-17: exercised by the combined PoC — TOK-PRESENT, TOK-REJECT, TOK-REVOKE; real hosted clients still NOT RUN)* |
| F-C1 *(2026-12-17)* | Decision 4's `0600`/`0700` Hola-owned files are unreadable by the gateway (uid 65532) | SEC-LITERAL, SEC-B*, SEC-C | Decided 2026-12-17: layout B ([contracts/gateway-config.md](./contracts/gateway-config.md#secret-file-layout)); spec Owner Decisions Pending 9 closed |
| F-C2 *(2026-12-17)* | `requestHeaderModifier.remove` wildcards are accepted and ignored | HDR-WILDCARD | Exact-name lists (FR-027 amended) |
| F-C3 *(2026-12-17)* | `backendAuth` runs before the target's header modifier; stripping `authorization` there deletes the gateway's credential | HDR-TARGET-AUTHZ | Renderer rule (FR-027 amended) |
| F-C4 *(2026-12-17)* | Route-level CIDR `authorization` runs after `extAuthz`: apps on attached networks can test credentials | CIDR-ROUTE, CIDR-NETAUTHZ | `frontendPolicies.networkAuthorization` (FR-045, FR-051 amended) |
| F-C5 *(2026-12-17)* | Gateway caches Docker DNS for 600 s: a recreated adapter/upstream on a new IP is unreachable for minutes | DNS-NO-MAXTTL, OUT-C2, HOST-RECREATE | `config.dns.maxTtl` (FR-051 amended) |
| F-C6 *(2026-12-17)* | Container names over 63 chars are unresolvable; an app-declared alias can capture another deployment's host | HOST-CNAME-LONG, HOST-ALIAS-SPOOF | Host = Hola-injected `mcp-<deploymentId>` alias + reserved-name refusal + ambiguity check (FR-032, FR-045 amended); *(owner decision 2026-12-17)* addressed by endpoint IP or a verified-unique reserved name, with DNSNames inspection and `hostname:` refusal (FR-059–FR-061, SC-018) |
| F-C7 *(2026-12-17)* | v1.8.1 documents `binds` as deprecated; `gateways`+`routes` validates and serves the same | CFG-ROUTESFORM-VALIDATE, ROUTESFORM-RUN | Render `gateways`+`routes` (FR-051 amended) |
| Side | `?managed=` lookup returns 400 on Authentik 2025.10.4 (Hola provisioner bug) | auth README side finding | Filed as hola#730; MCP provisioning must not depend on that lookup |

## 5. Decisions

Decisions 1–4 are **owner decisions** taken 2026-12-16. Decisions 5–12 are editorial rulings
grounded in the evidence above, recorded here so later slices do not re-litigate them.

### Decision 1 (owner) — Every allow/deny is made by a Hola-private ext_authz auth adapter

**Decision**: A small Hola-owned adapter container sits beside the gateway and answers agentgateway's
`extAuthz` call for every request on the MCP route. It accepts exactly one credential per request:
an Authentik OAuth access token (`Authorization: Bearer <JWT>`), or a Hola-issued MCP token
presented as `X-API-Key: hola_mcp_…` **or** `Authorization: Bearer hola_mcp_…`. OAuth tokens are
validated locally (RS256, exact issuer, `aud` = canonical resource, `exp`/`nbf`, `scope` ∋
`hola:mcp`) and then by Authentik introspection with a short cache; Hola tokens by hash lookup in
Hola-written state. It returns the principal and the connection profile for gateway CEL, denies
ambiguous credentials, and fails closed (503) when Authentik or its own store is unavailable. The
gateway configuration carries no JWKS URL, so a gateway restart no longer depends on Authentik.

**Rationale**: native agentgateway cannot revoke an OAuth token before `exp` (RV2) and exits on an
unreachable JWKS (FL2); the adapter revoked OAuth in ≈2.1 s (RV3) and Hola tokens in 3–4 ms (RV4),
failed closed per request (FL1), and gives OAuth and named tokens one default-deny decision point
(CB2, E2E2). The ≤ 10 s requirement is kept.

**Alternatives considered**: *native only* (auth README Recommendation 2: route split + `scope`
rule + `jwks: {file}` + revocation bounded by `access_token_validity`) — rejected by the owner;
*server-minted short-lived audience-bound credentials* — not needed once the adapter exists; *the
Hola API server as the ext_authz endpoint* — rejected: puts the control plane on the data path and
gives the gateway an API capability on `hola`.

**Not yet proven**: `Authorization: Bearer hola_mcp_…` (the PoC adapter parses every bearer as a JWT);
gateway start-up during an Authentik outage with an adapter-only config (FL2 ran with native JWKS
routes in the same file); adapter behaviour for Hola tokens while Authentik is down. These are
slice 04 gates (plan.md). *(2026-12-17: all three were then run in the combined PoC harness —
TOK-PRESENT/TOK-REJECT, OUT-A1/OUT-A2 and OUT-B1 PASS (§3.5). They stay slice 04 gates for Hola's
own adapter.)*

### Decision 2 (owner) — App channel: a declared attachment to the app's default network, as Authentik's and Traefik's are

**Decision**: The gateway is a platform container. A new row in the existing
`PlatformAttachmentReconciler` table (`desiredAttachments`, `packages/server/src/services/core/platform-attachments.ts:138`),
reason `mcp`, connects it (`docker network connect`) to a deployment's **default** network only
while that deployment's MCP participation is operator-enabled, and detaches it before every
`compose down` and on disable. There is never a shared MCP network.

**Consequence, stated plainly**: like Traefik and `authentik-server` today, the gateway can reach
every service on an enabled app's default network, not only the declared MCP service. Confinement
to the declared service, port and path is enforced by the Hola-generated gateway configuration,
which apps cannot influence (the manifest supplies only a service key, a port and a validated
path; the host is a Hola-built deployment-unique name). The following negative reach tests are
therefore **mandatory gates** (M03), not optional hardening: another app is unreachable from an
enabled app's network, including through the gateway (ISO-1 shape, plus a forwarding check);
gateway admin/stats/readiness are unreachable from app networks (unix sockets, ADMIN-2); the data
plane refuses requests from app networks even with a valid credential (front-CIDR rule, ISO-3b);
the upstream host name is deployment-unique (ISO-4).

**Rationale**: matches the shipped isolation model (ADR 0008 §2) and its reconciler, refusal rules
and periodic pass; no compose change to the app's networks; enabling or disabling is a live
connect/disconnect with no app restart.

**Alternatives considered**: *compose-injected per-deployment MCP network* joining only the declared
service(s) (the gateway PoC's recommendation 3) — narrower reach, but enabling
changes the app's compose and needs a recreate, the reconciler would need several networks per
target, and each network consumes a subnet from the address pool; *runtime `docker network connect`
of the declared service to a gateway-owned network* — no restart, but Compose does not own
the attachment, a recreate drops it until the next pass, and it is a new class of drift. Both were
considered and **not chosen**.

*(Note 2026-12-17, combined PoC; the decision is unchanged.)* The "deployment-unique upstream host
name" gate was measured (§3.5 gap 6): the recommended host is a Hola-injected alias
`mcp-<deploymentId>` on the declared service — the `attachRoutingAlias` pattern Hola already uses
for Traefik — with two guards made mandatory by HOST-ALIAS-SPOOF: refuse app-declared aliases,
hostnames and container names that match reserved platform names, and never render a host that
resolves on more than one attached network ([contracts/attachment-row.md](./contracts/attachment-row.md#upstream-host-naming-iso-4)).
The front-CIDR negative test now runs at connection level (CIDR-NETAUTHZ).

*(Owner decision 2026-12-17: name-resolution hardening, FR-059–FR-061.)* The gateway is attached to
many app networks; Docker's embedded DNS answers a name present on several of them from the network
that sorts first, a container's `hostname:` is registered as a DNS name on every network it joins
(observed on Docker Engine 29.9.3), and `<name>.<network>` qualified names can be matched by dotted
names (HOST-ALIAS-SPOOF). So the gateway addresses an upstream target, and every platform service
(auth adapter, hola-api, Authentik), by an address the reconciler reads from that container's own
network endpoint and re-reads when it is recreated, or by a reserved name verified unique among all
endpoints' DNSNames on every attached network; the reconciler inspects every endpoint's
DNSNames/aliases before attaching and on every pass (fail closed), and compose validation refuses
`hostname:` unless it equals the service key, `domainname:`, and dots, case-insensitively, on
install, upgrade and rollback. Name-based guards alone were not chosen as sufficient.

### Decision 3 (owner) — Legacy isolation mode refuses MCP

**Decision**: while `HOLA_APP_NETWORK_ISOLATION=legacy` (apps share `hola`; `platformTarget`
returns `undefined`, `deployment.ts:3514`), MCP cannot be enabled for any deployment, enabled
deployments contribute no target, and status says why.

**Rationale**: under `legacy` every app already shares a network with the gateway; allowing MCP
would re-create the #661 problem on any host that rolled back.

### Decision 4 (owner) — Secrets live in new owner-only secret files

**Decision**: MCP secret material lives in new files separate from release manifests: files mode
`0600`, directories `0700`, readable by the Hola server. Each target's upstream credential is its
own file, mounted read-only into the gateway (UPAUTH-1, SECRET-1). Hola MCP token verifiers
(hashes) live in Hola state. The adapter's introspection credential is an owner-only file mounted
read-only into the adapter. Migrating other app secrets out of release manifests is out of scope
and recorded as a follow-up.

**Rationale**: Hola has no secret store; app secrets sit in the release `manifest.json`, written
without an explicit mode (`deployment.ts:10129-10133`). Owner-only files with atomic writes
(`StorageService.writeFile(path, content, 0o600)`) are the existing safe primitive.

**Alternatives considered**: a platform master key with authenticated encryption (touches every
secret Hola holds; deferred); embedding raw secrets in generated proxy config as
`identitySecretEnv` does for Traefik (`routing.ts:468`) — rejected for MCP.

**Layout decided 2026-12-17 (owner): option B**, recorded below with the PoC measurement it rests
on. Files are `0440` in `2750` directories owned `root:<per-consumer group>`, the gateway joins its
group via `--group-add`, writes are temp + rename. Option C stays here as a **rejected
alternative**.

**PoC note 2026-12-17.** The combined PoC measured
the wording: `0600` files in a `0700` directory owned by Hola's uid are unreadable by the
gateway's uid 65532 (SEC-LITERAL: `--validate-only` → `Permission denied (os error 13)`). Two
owner-only arrangements work: **B** — per-consumer group, `2750` directories and `0440` files
owned by Hola with the consumer's gid, gateway/adapter started with `--group-add` (works with a
root or a non-root Hola; each consumer reads only its own files, SEC-B-CROSS); **C** — files
`chown`ed to the consumer uid, `0400`, `0700` directory (needs a root writer; today's Hola server
is root) — **rejected**: it ties the design to a root Hola and gives each consumer ownership of its
credential files. B is the layout in the contracts. The intent — owner-only, separate from manifests, one file per
target, read-only mounts — holds.

### Decision 5 — Pin agentgateway v1.8.1 by index digest; keep Authentik 2025.10 and Traefik v3.5.6

**Decision**: `ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695`
through a platform pin file in the `platform-images.ts` pattern (exact `tag@sha256`, start-up refuses
anything else). Authentik stays on Hola's `2025.10` pin (qualified as 2025.10.4, index
`sha256:4b4f9ae1…`); Traefik on `v3.5.6`. The missing SBOM (INV-SBOM) and unverified signature
(INV-SIGNATURE) are recorded as supply-chain limits, not blockers.

**Rationale**: no blocker in 59 gateway records; provenance present; the image has 0 OS
vulnerabilities and the Cargo.lock findings are test-only.

**Alternatives considered**: see §8.

### Decision 6 — Stateless gateway mode; version-aware protocol requirements

**Decision**: `mcp.statefulMode: stateless`. The spec's "active sessions receive `list_changed` or
are invalidated" is dropped for configuration-driven changes (the gateway never sends it, SESS-4);
removed or unauthorized targets fail closed per request. Protocol requirements are version-aware:
the aggregate's era is the lowest common revision across its upstreams; 2026-07-28 is end to end
only when every upstream supports it (ERA-1, ERA-4).

**Rationale**: SESS-5 means every install, uninstall or rollback would break every connected
2025-era SDK client; SESS-6 shows stateless mode survives target changes.

**Cost, accepted**: one upstream initialize/initialized/DELETE per call, and no server→client push
(`list_changed`, sampling, elicitation) for legacy clients.

### Decision 7 — Mandatory gateway hardening

Every generated configuration MUST carry (each setting was exercised in a PoC config except
`prefixMode: always`, see §9) (evidence in brackets): per-target
`requestHeaderModifier.remove` of client credential and identity headers, contract-tested
[UPAUTH-2a/2b, GW6]; admin, stats and readiness on unix sockets in a volume shared only with the
Hola server [ISO-2b, ADMIN-2]; `config.storage.mode: readOnly` and a read-only config mount
[ADMIN-1, ISO-5]; `failureMode: failOpen` [FAILC-1, FAIL-1]; `prefixMode: always` with short `[a-z0-9]`
target ids and a status warning for public tool names over 64 characters [AGG-2, AGG-3];
route `timeout.responseIdleTimeout` and `localRateLimit` [TIME-2, RATE-1]; `enableIpv6: false`
where the host has no IPv6 [finding 13]; the front-CIDR data-plane authorization rule [ISO-3b];
the runtime posture of ISO-5 (uid 65532, read-only rootfs, cap-drop ALL, no-new-privileges, no
Docker socket, no published ports).

*(Amended 2026-12-17, combined PoC.)* Every setting above, `prefixMode: always` included, was
validated and run together in one file (§3.5 gap 1). Three refinements from that run: the
front-CIDR rule is `frontendPolicies.networkAuthorization`, not route `authorization` (F-C4);
`config.dns.maxTtl` joins the mandatory set (F-C5); strip lists are exact names, and a
`backendAuth` target never strips `authorization` (F-C2, F-C3). The renderer should emit the
`gateways`+`routes` form (F-C7).

### Decision 8 — Config apply is validated, atomic and confirmed; per-request authz does not depend on a reload

**Decision**: Hola renders the candidate configuration, runs the pinned image with
`--validate-only` against it with the real secret files mounted (validation reads them,
CFG-VALIDATE), writes atomically (temp + rename), then reads `configReload.synchronized == true &&
lastError == null` over the admin unix socket. Readiness is not a signal (it stays 200 after a
rejected reload, ADMIN-1); there is no native applied-generation counter, so Hola may also compare
`/config_dump` with what it rendered. If confirmation fails, MCP readiness fails closed. Credential
revocation never depends on a reload, because the adapter decides every request from its own
store (Decision 1). Withdrawal of a profile grant or an enablement that does need a reload must not
rely on that reload alone: until confirmation, Hola applies a fail-closed barrier (adapter denial
for the affected profiles, gateway detach from the app network, or stopping the gateway).

### Decision 9 — Registration and Authentik provisioning

**Decision**: one pre-registered **public** Authentik OAuth2 provider/application per Hola instance
for MCP; `per_provider` issuer; strict redirect URIs with a **fixed callback port per documented
client** (no regex); 5-minute access tokens; audience = canonical MCP URI through a per-provider
scope mapping on `hola:mcp`; S256 enforced by a provisioned expression policy; group access policy;
all drift-checked by the provisioner. Never agentgateway `provider: authentik`; never
`jwtAuth` + `mcpAuthentication` on one route. No DCR or CIMD while Authentik lacks them
(`goauthentik/authentik#8751`); nothing in the design blocks adding them later without changing
the resource URI. The provisioner must not rely on the `?managed=` lookup that hola#730 reports.

**Evidence**: AS1–AS9, D3, D4, E2E1–E2E4, GW2, GW2b, GW9, F-A8, F-A9.

### Decision 10 — Upstream MCP services are single-replica or session-free

**Decision**: the manifest contract requires the declared service to be one replica behind its
host, or an upstream that does not require `Mcp-Session-Id` (MULTI-1; stateless mode does not
help, SESS-6).

### Decision 11 — Introspection credential

**Decision**: the adapter introspects with the MCP provider's own Authentik-generated client
secret (the PoC used it: `poc/auth/scripts/render-config.mjs:72-77`, sourced from the provider record,
`bootstrap-authentik.mjs:202`). It is never given to MCP clients (the client is public) and is
stored as an owner-only secret file per Decision 4. Rotation is a slice 04 task.

### Decision 12 — Default exposure is disabled and private

**Decision**: MCP is off by default (`HOLA_MCP_ENABLED` defaults to disabled, superseding the
spec's "new production installs default to enabled"); when enabled, the route is private unless the
operator explicitly opts in to public exposure. Whether public exposure is offered at all for the
MVP is an owner decision pending (spec § Owner decisions pending), because hosted clients need it
(§6).

## 6. Client support — unproven (desk only, NOT RUN)

No row below is a compatibility claim. Each needs the owner test named in §7.

| Client | What desk research says | Public reach needed | Registration fit | Fallback fit | Status |
|---|---|---|---|---|---|
| Claude Code (CLI) | `claude mcp add --client-id` for servers without DCR; CIMD when the AS has no DCR; `--callback-port`; static headers and `headersHelper` (`anthropics/claude-code` `CHANGELOG.md` @ `ead3b67`, lines cited in [auth README DK1](./poc/auth/README.md#client-compatibility-desk-only)) | No (runs on the owner's machine) | Pre-registered + fixed port fits Decision 9 | `X-API-Key` header fits | DESK-ONLY; NOT RUN |
| claude.ai / Claude Desktop custom connectors | Added by URL, "follow the authentication prompts" (MCP docs `connect-remote-servers.mdx:27-77`); primary docs unreachable | Yes: MCP URL **and** Authentik over public HTTPS (connections originate from the vendor cloud) | Unknown whether a client id can be entered manually | Likely no custom headers ⇒ needs `Bearer hola_mcp_…` | DESK-ONLY; NOT RUN |
| Claude API MCP connector | `{type:'url', url, name, authorization_token?, tool_configuration?}`, no headers (`anthropic-sdk-typescript` `messages.ts:6706-6717`) | Yes | n/a (pre-obtained token only) | Needs `Bearer hola_mcp_…` (Decision 1) | DESK-ONLY; NOT RUN |
| ChatGPT (Apps SDK / connectors) | Example relies on PRM + `WWW-Authenticate`, tells operators to enable DCR, needs a public URL (`openai-apps-sdk-examples` @ `18cc38e`) | Yes | Expected to fail without DCR | Unknown | DESK-ONLY; NOT RUN |
| MCP TS SDK 1.32.2 / 2.5.0 | Exercised end to end | n/a | Pre-registered works (E2E1/E2E2); DCR/CIMD stop (E2E3) | `X-API-Key` works (CB1/CB2) | **PASS (harness)** |

## 7. Tests the owner must run (NOT RUN here)

From the [auth README owner list](./poc/auth/README.md#tests-the-owner-must-run), extended with the
gateway half's open rows:

1. **Claude Code, pre-registered OAuth** against a Hola test instance:
   `claude mcp add --transport http hola https://mcp.<domain>/mcp --client-id <id> --callback-port <port>`;
   record whether it uses `localhost` or `127.0.0.1` (strict matching differs, AS5).
2. **Claude Code, header fallback** with `--header "X-API-Key: <token>"`; revoke the token and confirm
   the next call fails within 10 s.
3. **claude.ai custom connector** (needs public HTTPS for MCP and Authentik): pre-registered client id
   possible or not, callback URL, header support.
4. **ChatGPT connector / developer mode** (needs public URL): same questions; expected to fail
   without DCR.
5. **Claude API MCP connector** with `authorization_token` = (a) an Authentik access token,
   (b) a `hola_mcp_` token.
6. **Real browser + MFA**: repeat E2E1 with an Authentik MFA stage.
7. **arm64**: run both `run.sh` on an arm64 host.
8. **Authentik docs check** for 2025.10.x notes on RFC 8707 / DCR / PKCE settings the source
   review could have missed.
9. **SESS-5 re-check against real clients** (do they re-initialize after a 404?) — moot under
   stateless mode but needed if a stateful mode is ever reconsidered.
10. **Cosign verification** of the pinned agentgateway index where the Sigstore hosts are reachable.

## 8. Alternatives considered (desk comparison)

Compared only against the requirements agentgateway fails, from GitHub READMEs on `main`
(2026-12-16); none was run. Source: [gateway README desk comparison](./poc/gateway/README.md#desk-comparison-only-against-requirements-agentgateway-fails).

| Requirement agentgateway fails | IBM ContextForge (Apache-2.0) | Docker MCP Gateway (MIT) | Microsoft MCP Gateway (MIT) |
|---|---|---|---|
| Sessions survive target changes | Redis-backed federation; does not solve legacy reconnect | — | Stateless only; requires 2026-07-28 clients (worse) |
| Multi-replica stateful upstreams | — | Launches each server itself | Kubernetes StatefulSets |
| Deployment fit for Hola | Python + DB + Redis + required JWT/encryption secrets; larger surface | Docker CLI plugin that needs the Docker socket / Desktop — conflicts with "no Docker socket" | Kubernetes-only — conflicts with single-host Compose |

**Verdict**: none removes an agentgateway finding without adding a larger one; agentgateway stays
(Decision 5). Within the channel question, a per-app forwarding sidecar was also compared and
rejected (one container per app plus a custom proxy; ADR 0008's rejected alternative).

## 9. Notes on the evidence itself

Recorded so later slices do not inherit an error:

- The gateway README's verdict paragraph says "Eleven gates fail"; its own table, its
  `KNOWN_FINDINGS` list (`poc/gateway/run.sh:30`) and `results.json` all show **eight** FAIL records.
  This file uses eight. *(Resolved 2026-12-17: the gateway README now says eight.)*
- `results.json` (gateway) holds `RESTART-0` twice (once per restart variant). It is the same check,
  not a duplicate gate. *(Resolved 2026-12-17: the two records were checked — different timestamps,
  one before each restart variant, so not duplicates. They are relabelled
  `RESTART-0-no-session-key` / `RESTART-0-with-session-key` in `results.json`, `fixtures/checks.mjs`
  and `run.sh`; verdicts unchanged, still 59 records.)*
- Both PoCs ran on amd64 only and with the official TypeScript SDKs only.
- The auth PoC strips `cookie`, `authorization` and `x-api-key` on every route; the gateway PoC's
  recommended strip list is wider (`x-authentik-*`, `x-forwarded-*`). The spec requires the wider
  list. *(2026-12-17: the wider list, as 26/27 exact names, is proved in the combined PoC.)*
- The auth PoC's adapter is a design probe (`fixtures/adapter/adapter.mjs` says so). It does not
  implement the `Bearer hola_mcp_…` presentation, last-used tracking or expiry. *(Resolved
  2026-12-17 except last-used tracking: `poc/combined/adapter/adapter.mjs` implements the
  presentation, id lookup, expiry and a revoked flag — TOK-*.)*
- `prefixMode: always` is recommended from AGG-3 but was **not set in any PoC config** (the
  multi-target runs prefixed because more than one target existed). Its key and placement must
  pass `--validate-only` and its single-target effect must be tested in slice 03. *(Resolved
  2026-12-17: `mcp.prefixMode: always` validated and run, single-target names still prefixed —
  CFG-VALIDATE, AGG-ALWAYS, PREFIX-SINGLE.)*
- Owner-only secret modes were not exercised: the gateway PoC ran with the secret directory
  `0755` and token files `0444` (`poc/gateway/run.sh:37`, `:184`). SECRET-1 and UPAUTH-1 prove
  file-sourced credentials and hot rotation, not the `0600`/`0700` layout of Decision 4, whose
  uid alignment with the gateway's uid 65532 is a slice 03 test. *(Measured 2026-12-17 — open as
  an owner question: the literal layout fails for uid 65532; layout B works. Decision 4 note, F-C1.)*
- Every header-strip list in both PoCs names exact headers. Whether `requestHeaderModifier.remove`
  accepts a wildcard such as `x-authentik-*` is unverified; the generated config names each header
  ([contracts/gateway-config.md](./contracts/gateway-config.md)). *(Resolved 2026-12-17: it does not —
  accepted and ignored, HDR-WILDCARD; exact lists proved by HDR-EXACT.)*
- The two PoCs used different config forms (gateway: top-level `gateways:` + `mcp:`; auth:
  `binds`/`listeners`/`routes` with an `mcp` backend). No single file combining the adapter
  `extAuthz` route with the full hardening set, `statefulMode: stateless` and `failOpen` was
  validated or run. The template in [contracts/gateway-config.md](./contracts/gateway-config.md) is
  therefore PROPOSED and must pass `--validate-only` and the slice 03 gates before use. *(Resolved
  2026-12-17: the combined PoC validated and ran one such file — §3.5 gap 1; the contract template
  is that file. Still PROPOSED as an interface.)*
- *(Added 2026-12-17)* Still unproven after the combined PoC: real MCP clients (§6); arm64; IPv6
  hosts; Podman; a Hola server running as non-root (simulated by a uid-1500 writer container); the
  production `hola` network and Traefik middleware (stand-ins — the strip list must be re-checked
  against the real header set); the adapter's last-used tracking; the reload-independent
  "granted target set" adapter response (plan.md interface 1).
- *(Added 2026-12-17)* The combined PoC's harness changed two shared files only by adding
  environment overrides with the old values as defaults (`poc/auth/client/lib/net.mjs`:
  `MCP01_RUN_DIR`, `MCP01_TRAEFIK`, `MCP01_NET`; `poc/auth/scripts/gen-runtime.sh`:
  `MCP01_RUN_DIR`). The auth PoC's own runs are unaffected; they were not re-run.

## Slice 02 research (MCP Gateway 02, 2026-12-17)

Slice 02's decisions (D02-1 … D02-15: plural-only block, invalid-entry handling, consent as grant
kind `mcp`, rollback pruning, bounded path parameters, canonical path grammar, addressing by
endpoint IP, reserved names, attach-while-running, provider switch and state vocabulary, target
identity, array-of-objects manifest agreement, cross-repo sequencing, no sidecar, export) are
recorded with rationale and alternatives in
[plan.md § Slice 02 detailed design](./plan.md#slice-02-detailed-design-mcp-gateway-02); the spec
answers behind them are in spec § Clarifications, Session 2026-12-17 (slice 02).

Evidence gathered for slice 02 (read-only, no PoC run):

| Question | Evidence | Result |
|---|---|---|
| Does any published bundle carry an `mcp` block (singular or plural)? | try-hola/apps `origin/main` `5048b18`: all 33 `src/*/src/manifest.json` + `examples/*/src/manifest.json`, generated `catalog.json`, `git log -S'"mcp"'` over manifests and schemas | No. Only Hindsight's and Omnigraph's `description`/`tags` mention MCP; the schema root is closed and has no `mcp` |
| Does the catalog index need to carry the block? | `schemas/catalog.schema.json` (open to unknown keys; entries carry `id,name,description,icon,category,tags,versions,qualification`); hola reads blocks from the OCI bundle manifest (`catalog.ts:787-855`) | No; index compatibility is the existing `minHolaVersion` → `gatedVersions` rule |
| Can the agreement checker express the block today? | `manifest-contract.ts:129-193` evaluates `type/pattern/minLength/maxLength/enum/const` only | No; extend (D02-12) |
| Does the reconciler already see what the address reader needs? | `docker.ts:395-430` `NetworkEndpoint` has project/service labels, state, aliases, `DNSNames`, but no IP | Add `IPAddress` and the `sh.hola.deployment` label to the same inspect read |
| Are the gateway/adapter names already refused at compose validation? | `compose-validate.ts:113` reserves the `hola-` prefix (#732); `platform-attachments.ts:242` builds the runtime refusal set from `managed()` + `PLATFORM_HOLA_ALIASES`, not the prefix | Prefix covers validation; explicit entries needed for runtime refusal (D02-8) |

## Slices 03 and 04 research (MCP Gateway 03/04 design, 2026-12-17)

Decisions D03-1 … D03-16 and D04-1 … D04-13, each with rationale and the alternative rejected,
are in [plan.md § Slice 03 detailed design](./plan.md#slice-03-detailed-design-mcp-gateway-03) and
[§ Slice 04 detailed design](./plan.md#slice-04-detailed-design-mcp-gateway-04); the shared
foundation and the file ownership split are in [§ Shared foundation](./plan.md#shared-foundation-for-slices-03-and-04).
Spec answers: Clarifications, Sessions 2026-12-17 (slice 03) and (slice 04). No PoC was run for
this pass; every claim below is from reading code at `fa7edcd`, the PoC evidence already
recorded, or issue text.

### Interface 1 — what the adapter returns (decided: `{profile, principal}` + adapter barrier)

| Option | Withdrawal bound when the reload succeeds | … when the reload is rejected (RELOAD-2) | Evidence | Verdict |
|---|---|---|---|---|
| Profile only, policy in gateway config, no barrier | reload ≈ 0.3–0.6 s (RELOAD-1, confirmation 0.4–0.6 s) | **unbounded**: the old, wider config stays | RELOAD-2 | rejected alone |
| Profile + granted target set from the adapter | adapter re-read (ms) for targets; tools still need config | targets bounded; tool narrowing unbounded | none — untested in the PoC | rejected |
| **Profile only + adapter profile barrier** | adapter re-read (TOK-REVOKE: 14 ms) | **bounded by the same re-read**: the barred profile is denied before the gateway policy runs | TOK-REVOKE, TOK-STORE-DOWN, FL1 | **chosen** |

The barrier denies a whole profile briefly (until confirmation, measured 0.4–0.6 s), which is the
accepted cost of fail-closed withdrawal. OAuth revocation stays bounded by the 2 s introspection
cache (RV3 ≈ 2.1 s); unbinding is bounded by the store re-read.

### Code facts that shaped the design (read at `fa7edcd`)

| Question | Evidence | Result |
|---|---|---|
| Can a periodic pass re-attach after a revoke (#737 item 4)? | `deployment.ts:9795` and `:9797` pass `allPlatformTargets()` (a snapshot, `:3997-4004`) to `reconcileAll`, which calls `reconcileDeployment` directly (`platform-attachments.ts:420`), outside the per-deployment chain (`deployment.ts:3928-3946`) | Yes, until the next pass; closed by D03-7 |
| Does a re-consent keep the target id when the service changes (#737 item 3)? | `buildMcpConsents` keeps `before?.targetId` (`deployment.ts:1417`); upgrade path the same (`grant-lifecycle.ts:270`) | Yes; changed by D03-8 |
| Can the existing JSON stores hold authorization state? | `contract-tokens.ts:98-110` and `json-record-store.ts:52-63` both read **fail open** to empty (the latter by design) | No; MCP stores fail closed (D04-5) |
| Can `StorageService.writeFile` produce group-owned `0440` files atomically? | `storage.ts:187-239`: temp + rename, mode set on the temp and re-asserted after the rename, no `chown` or group | No; new `McpFileStore.writeGroupFile` (foundation) applies owner and mode to the temp before the rename |
| Is there a precedent for a sidecar from the server image? | `compose-mounts.ts:129-131` (`bun src/docker-proxy.ts`) | Yes; the adapter follows it (D04-1) |
| Can the core-route writer carry a path-restricted, source-restricted route without clobbering? | `routing.ts:612-662` renders `Host()` only; `CORE_CONFIG_PATH` is rewritten whole at startup (`routing.ts:30`, `server.ts:150`) | Separate `runtime/traefik/mcp.yml` file (D03-9) |
| Where would MCP tokens leak into the control plane? | providers registered at `simple-factory.ts:233-241` | Nothing registered for `hola_mcp_`; tested (D04-13) |
| Can the bundle ship a bootstrap gateway config file? | the stack writes inline config for `contracts` because "the bundle ships nothing beside this compose file" (`docker-compose.yml:264-266`) | Inline in `mcp-init`, asserted equal to `renderBootstrapConfig()` |

### Still unproven — new gates owned by slices 03/04 (each NOT RUN until run)

- **COND-EXTAUTHZ**: a target `condition` on `extauthz.profile` excludes the target before contact
  (COND-1 proved it with `apiKey.profile`).
- **CEL-TARGET**: `mcp.tool.target` exists in v1.8.1's `mcpAuthorization` context. If not, `tools`
  scopes are refused at grant time — a BLOCKER for narrow grants, never a widening.
- **DENY-METHODS**: resources, prompts, tasks, sampling, elicitation and unknown methods are refused
  with no rule granting them, without upstream contact.
- **BOOTSTRAP-VALIDATE**: the generation-0 document validates and serves 503 on `/mcp`.
- **AUTH-SUB-UUID**: Authentik 2025.10 issues `sub` = user UUID with `sub_mode: user_uuid`.
- **UPSTREAM-401 / NO-REDIRECT**: an upstream challenge or redirect neither reaches the client nor is
  followed.
- **SEC-ROOT-CHOWN-VOLUME**: the server (root) writes `0440 root:64990` files into a named volume the
  gateway reads as 65532 with `group_add` — SEC-B measured it with bind mounts, not named volumes.
- **PRIVATE-SOURCES**: whether `ipAllowList` sees the true client address on the host's Docker
  networking setup (a userland proxy can present every client as a private bridge address); slice
  07 must prove a public client is refused in private mode on the real host.

### Measured results, slice 04 (2026-12-17)

Daemon Docker 29.9.3. Authentik `ghcr.io/goauthentik/server:2025.10@sha256:4b4f9ae106dbda902b836aa7a79d2f456b8302f090b862f7ad1bf268402730b2`,
PostgreSQL `postgres:16-alpine@sha256:32d89e53fae4fdd5b1dfc4d5b3bab30ddc63bc11828467ac89f80e4fcb9ae585`,
Bun `mirror.gcr.io/oven/bun:1.3.14-slim@sha256:d56a2534ffd262e92c12fd3249d3924d296d97086da773f821d7d0477435ea04`.
Commands: `cd packages/server && bun test ./src/__tests__/integration/mcp-adapter.it.ts` (14 pass, 0 fail)
and `bun test ./src/__tests__/integration/mcp-oauth.it.ts` (11 pass, 0 fail).

| Gate | Result | Evidence |
|---|---|---|
| AUTH-SUB-UUID | **PASS** | A real authorization-code + PKCE (S256) login to the `hola-mcp` provider (`sub_mode user_uuid`): the access token's `sub` is the lowercase user UUID, `aud` is `https://<domain>/mcp`, scope includes `hola:mcp`, lifetime ≤ 5 min; the adapter matched the binding by `sha256(sub)` (`mcp-oauth.it.ts`) |
| SEC-ROOT-CHOWN-VOLUME | **PASS** | Files written by root through the real file store into a named volume are `0440 root:64991` (dir `2750`); `65533`+`64991` reads, `65533` alone, `65532`+`64990` and `65534` do not; the secrets volume file is `0440 root:64990`, read by `65532`+`64990` and not by `65533`+`64991` (`mcp-adapter.it.ts`). **Finding:** Bun 1.3.14 turns `chown(-1, gid)` into owner `4294967294`; the file store now passes the existing owner (`files-owner.test.ts`, red before the fix) |
| Introspection revocation ≤ 10 s | **PASS** | An unexpired access token was denied 2.3 s after the user's access was removed (binding removed, group left, tokens deleted) and 1.9 s after an Authentik-side deletion (cache 2 s) |
| Fail closed with Authentik stopped | **PASS** | JWT → 503, Hola token → 200 (`mcp-oauth.it.ts`) |
| Scoped provisioner permissions | **PASS, two corrections** | The first real run showed `add_user_to_group` / `remove_user_from_group` were missing from the provisioner's permissions (added) and that Authentik owner-filters OAuth token endpoints, so token deletion needs the bootstrap token (contract amendment 3) |
| COND-EXTAUTHZ, CEL-TARGET, DENY-METHODS, UPSTREAM-401 / NO-REDIRECT | **NOT RUN** | Slice 03 and the joint suite own them; slice 04 has no gateway |
| Real MCP clients, the TS SDK harness login (SC-009) | **NOT RUN** | The PKCE login above is the suite's own client driving Authentik's flow executor; no SDK client or vendor client was run |
| Server image build | **NOT RUN** | `packages/server/Dockerfile` needs `oven/bun:1.3.14` from Docker Hub (HTTP 429 here) plus apt and GitHub downloads; the adapter suite uses a small image over the pinned `oven/bun` slim base carrying only the adapter's files, started with the compose service's command, user, group, read-only root and capabilities |

Carried over, unchanged: real clients, arm64, IPv6, Podman, a non-root Hola (ADMIN-SOCK-NONROOT),
and the tool inventory (Owner Decisions Pending 10, DECIDED 2026-12-17: slice 05).

### Measured result, slice 05 (2026-12-19): what the gateway logs for one `tools/call` (T548)

Daemon Docker 29.9.3; the pinned agentgateway `1.8.1` (`DEFAULT_AGENTGATEWAY_IMAGE`), the slice 03 fixtures
(two instances of one upstream behind the real `RealMcpGatewayService`, the test-only ext_authz stand-in).
Method: one `tools/list` and one `tools/call` (`<targetId>_search`, with a marker string in `arguments`) as an
allowed profile, then `docker logs` of the gateway container. A throwaway probe built on `mcp-gateway.it.ts`;
nothing of it is kept.

| Question | Result |
|---|---|
| Is a `tools/call` logged? | **Yes**, one `info request …` line per HTTP request, including `tools/list` |
| Fields on the `tools/call` line | `gateway`, `listener`, `route` (`hola-mcp-g<generation>`), `src.addr`, `http.method`, `http.host`, `http.path`, `http.version`, `http.status`, `protocol=mcp`, `mcp.method.name=tools/call`, `mcp.target=<targetId>`, `mcp.resource.type=tool`, `gen_ai.tool.name=<upstream tool name>`, `duration` |
| Arguments or results in the log | **No** (the marker placed in `arguments` appears nowhere in the gateway's output) |
| Client credential in the log | **No** (neither the `x-api-key` value nor a header appears) |
| Principal or profile on the line | **No**: the gateway does not know the caller after ext_authz; `src.addr` is the client's address, not an identity |
| Other `warn` lines at start | `no session key configured; MCP session IDs are not encrypted`; three `mcpGuardrails` notices about request-phase methods the gateway does not run (`resources/subscribe`, `resources/unsubscribe`, `completion/complete`) |

Reading: the log names the target and the tool without arguments, so a whitelisted reader (`time`, `status`,
`target`, `tool`, `duration`) is possible. It cannot say WHO called, and joining it to the adapter's decision
lines would need a correlation id the gateway does not carry. The control audit view therefore ships the
adapter's decisions (who, allowed or refused, why) and NOT a tool-call view; the reader is recorded as a T602
item (FR-038 tool-call half) for a contract amendment, with the missing correlation as its blocking question.

### Slice 05 results (2026-12-19)

| Item | Result | Detail |
|---|---|---|
| T548: what the gateway logs for one `tools/call` | **PASS** (measured; outcome recorded above) | The gateway logs the target and the tool name, no arguments, results or client credential, and no caller identity. The audit view therefore ships the adapter's decisions and no tool-call view. The throwaway probe was not kept and was not re-run on 2026-12-19. The FR-038 tool-call half is not built; it is an item of T602 with the missing correlation id as its blocking question |
| T587: `mcp-operator.it.ts` (listing through the real gateway and adapter; disable and enable on a real gateway, O11, O6 gated half) | **PASS** | 8 pass, 0 fail, 0 skip; Docker 29.9.3, Bun 1.3.14, 2026-12-19, inside `bun run test:integration:root` (93 pass, 0 fail, 5 files). Not re-run when this section was written |
| T588: `mcp-oauth.it.ts` (bind and unbind through the API with a real Authentik, O12) | **PASS** | 14 pass, 0 fail, 0 skip (153.6 s alone), same run. Not re-run when this section was written |
| Earlier gated suites re-run in the same invocation (`mcp-gateway.it.ts`, `mcp-adapter.it.ts`, `mcp-gateway-auth.it.ts`) | **PASS** | 71 pass together, 0 fail; the run does not print per-file totals for these three |
| Hermetic suites (`bun run test`, 2026-12-19) | **PASS** | server 3950 pass, 0 fail; web 564 pass; cli 793 pass, 6 skipped (not MCP tests); release 453 pass, 0 fail |
| Named MCP clients (Claude Code, Claude Desktop, Cursor, VS Code) | **NOT RUN** | No client is available here; slice 07 |
| Public reachability and a real host | **NOT RUN** | Slice 07 |
| Group-level OAuth bindings | **NOT BUILT** | The owner chose per-user bindings only (2026-12-18); a follow-up issue records the options (T602) |

## Slice 06 research (MCP Gateway 06, catalog pilot, 2026-12-20)

Design pass for slice 06: Omnigraph and Hindsight declare `mcp` in try-hola/apps. Every row below
was **measured** with disposable containers on a private Docker network unless it says "read" (source
or docs at the pinned tag). Decisions built on it are D06-1 … D06-16 in
[plan.md § Slice 06 detailed design](./plan.md#slice-06-detailed-design-mcp-gateway-06); spec answers
are Clarifications, Session 2026-12-20 (slice 06).

### Artifacts under test

| Artifact | Reference (exactly as pinned) |
|---|---|
| Omnigraph server | `docker.io/modernrelay/omnigraph-server:v0.16.0@sha256:8668bbed2c267cd826143867cbfc5a01fd56e5e546ca4a8080eb840e39df2eb3` (try-hola/apps `src/omnigraph/src/compose.yaml`, bundle 0.1.1); source `ModernRelay/omnigraph` tag `v0.16.0` (`00b8cca`), `rmcp` 3.9.0 |
| Hindsight API | `ghcr.io/vectorize-io/hindsight-api:1.2.1@sha256:662109ece429871a81e036427fb93fbb09ba9dc4b01d320d356f114c0e1aedd8` (bundle 0.2.1); source `vectorize-io/hindsight` tag `v1.2.1` (`0eb02d8`) |
| Hindsight database | `docker.io/pgvector/pgvector:0.8.7-pg18@sha256:38681dc6eaf55308e2a4c6de392d131652dcfac70e1263e35cd9b5ea3fe39782` |
| Gateway | `ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695` (hola `packages/server/platform-images/agentgateway/Dockerfile`) |
| Host | Docker 29.9.3, linux/amd64; one `--internal` network created for the run (no egress, no published port), every container labelled and removed by label afterwards |
| Catalog | try-hola/apps `origin/main` `32e16ea` (read only); hola `origin/main` `aeacd4d` |

Tokens were generated per run (`openssl rand -hex 32`) and never recorded. Graphs and banks were
disposable (`pilot-rw`, `pilot-private`, `bank-a`, `bank-b`); no real data was used.

### Method (reproducible)

1. Omnigraph: run the bundle's own `omnigraph-init` script against an empty cluster root (initial
   empty cluster, cluster policy naming only `hola-admin`); start the server with
   `OMNIGRAPH_SERVER_BEARER_TOKENS_JSON='{"hola-admin":"<A>","hola-mcp":"<M>"}'`; stop it, apply a
   cluster config as `hola-admin` directly to the root (two graphs, schema `node Note { slug: String @key
   body: String }`; graph policy `mcp-graphs` on `pilot-rw` allowing group `[hola-mcp]` `read` and
   `change` with `branch_scope: any`; policy `admin-graphs` on `pilot-private` naming only
   `hola-admin`; the cluster policy unchanged), start it again. JSON-RPC by `curl` from a client
   container on the same network.
2. Hindsight: `pgvector` + `hindsight-api` with `ApiKeyTenantExtension`, `HINDSIGHT_API_LLM_PROVIDER=none`;
   a Python probe (initialize → initialized → request) from a container on the network.
3. Gateway: agentgateway with a hand-written config using the target shape Hola renders
   (`render.ts` `renderTarget`: `mcp: { host: "http://<ip>:<port><path>" }`, `backendAuth` key file,
   `requestHeaderModifier.remove`), `statefulMode: stateless`, `prefixMode: always`, `failOpen`, without
   the ext_authz front (private network, research only).

### Omnigraph: a dedicated MCP actor (Owner Decision Pending 4)

| ID | Question | Result |
|---|---|---|
| OG-ACT-1 | Does a second actor in the token map work beside `hola-admin`? | **Yes.** Both tokens authenticate; commits made with the MCP token carry `actor_id: hola-mcp` |
| OG-ACT-2 | Can policy confine `hola-mcp` to named graphs? | **Yes, by Cedar graph policy.** `hola-mcp` on `pilot-rw`: `mutate` and `query` succeed; on `pilot-private` (policy without it): `query` → 403 `policy denied action 'read'`, `mutate` → 403 `'change'`. `access` reports `graph_wide: ["read","change"]` on `pilot-rw` and `[]` on `pilot-private` |
| OG-ACT-3 | Does `hola-mcp` get any cluster configuration right? | **No.** `POST /cluster/plan` and `GET /cluster/deployments` as `hola-mcp` → 403 `policy denied action 'config_manage'`; as `hola-admin` they pass authorization (400 on the empty body, 200 on the read) |
| OG-ACT-4 | Can it list graphs? | **No** without `graph_list` in the cluster policy: the `graphs` tool → 403 `policy denied action 'graph_list'`. Every other tool works with a graph id the caller supplies |
| OG-ACT-5 | Can it act beyond its actions on an allowed graph? | **No.** `branches_create` on `pilot-rw` → 403 `policy denied action 'branch_create'` (only `read`, `change` granted) |
| OG-ACT-6 | Does a graph with no policy admit it? | **No** (read, docs `operations/server.md` "Authentication"): a graph without an applied policy refuses every action to every token unless `OMNIGRAPH_ALLOW_READS_WITHOUT_POLICY=1`, which the bundle does not set |
| OG-ACT-7 | Must the bundle change the cluster policy? | **No.** The new actor is simply absent from it, so it holds no `config_manage` and no `graph_list`. Graph access is granted by the operator naming `hola-mcp` in a graph policy and running `cluster apply` as `hola-admin`, the workflow the bundle already documents. Existing installs need no policy migration |
| OG-ACT-8 | Rotation | Tokens are read at boot. After recreating the container with a new `hola-mcp` value, the old token → 401 and the new → 200; graph data and policies survive (they live in the cluster root) |
| OG-ACT-9 | Same value for both actors | Refused at start (read: `omnigraph-server/src/settings.rs:648` `duplicate bearer token`, `auth.rs:290` test). Two generated 32-byte values cannot collide in practice |
| OG-ACT-10 | Does the MCP token reach REST? | **Yes, under the same policy** (`GET /graphs/pilot-rw/snapshot` 200). Omnigraph has no MCP-only credential; the confinement is the graph policy, which covers both surfaces |
| OG-TOOLS | Tools at v0.16.0 | 24: 16 `readOnlyHint: true` (`health`, `graphs`, `schema`, `queries`, `query`, `snapshot`, `access`, `branches_list`, `branches_diff`, `branches_merge_base`, `commits_list`, `commits_get`, `commits_changes`, `diff`, `changes_poll`, `blobs_stat`) and 8 writes (`mutate`, `load`, `blobs_clear`, `branches_create`, `branches_delete`, `branches_merge`, `commits_publish`, `commits_drop`). Schema changes and cluster deployment are not tools (docs `operations/mcp.md`) |
| OG-SESS | Session model | Stateless Streamable HTTP: `tools/list` without `initialize` → 200 (FR-054 holds) |

**Verdict: the dedicated actor works.** No blocker on the Omnigraph side for Owner Decision 4.

### Omnigraph: Host allow-list

| ID | Question | Result |
|---|---|---|
| OG-HOST-1 | Format of `OMNIGRAPH_MCP_ALLOWED_HOSTS` | Comma list; each entry a bare `host` or `host:port`, validated at boot (read: `omnigraph-mcp/src/settings.rs`). `localhost`, `127.0.0.1`, `::1` are always allowed (rmcp default) |
| OG-HOST-2 | Matching | Exact name. An entry **without** a port matches that host on any port (allowed `172.18.0.2` admitted `Host: 172.18.0.2` and `172.18.0.2:8080`); an entry **with** a port needs that exact port (upstream test `static_token_server_serves_mcp_without_oauth_discovery`: allowed `graphs.internal:8080` refuses `graphs.internal`). Anything else → 403 `Host header is not allowed`, logged as a possible DNS rebinding attempt |
| OG-HOST-3 | Ordering of checks | Bearer authentication runs first (no token → 401 whatever the Host) |
| OG-HOST-4 | Can the container learn its own address at start? | **Yes.** The image is Debian 12 with `/bin/sh`, `hostname`, `getent`; `hostname -i` printed the one default-network address. An `entrypoint` wrapper that appends it to `OMNIGRAPH_MCP_ALLOWED_HOSTS` and `exec`s the image's own `/usr/local/bin/omnigraph-entrypoint` booted normally and admitted `Host: <own ip>` |
| OG-HOST-5 | Does removing the public host close direct `/mcp` without touching REST? | **Yes.** With the public host left out of the list: `/mcp` with `Host: app.example.test` → 403; `GET /graphs/pilot-rw/snapshot` with the same Host → 200 for both actors. Omnigraph serves REST and MCP on one port and the Host check applies to `/mcp` only |

### Hindsight: key scope and banks (Owner Decision 3, Pending 5)

| ID | Question | Result |
|---|---|---|
| HS-KEY-1 | Is there a per-bank key at 1.2.1? | **No.** `ApiKeyTenantExtension` compares one `HINDSIGHT_API_TENANT_API_KEY` and returns one schema for every request (read: `extensions/builtin/tenant.py`). Measured: the same key retained into `bank-a`, `bank-b` and a third bank over MCP |
| HS-KEY-2 | Is there a narrower key? | **Yes, MCP-only, not per bank.** `HINDSIGHT_API_MCP_AUTH_TOKEN` (documented as the MCP bearer token; upstream fixed "MCP tool calls when `MCP_AUTH_TOKEN` and `TENANT_API_KEY` differ" in 0.4.20). Measured with both set to different values: MCP with the MCP token → 200; MCP with the REST key → 401 `Invalid authentication token`; REST `/v1/default/banks` with the MCP token → 401, with the REST key → 200. While it is set, the REST key no longer works on `/mcp` |
| HS-KEY-3 | Does the MCP-only token reach every bank? | **Yes.** `get_bank` on `/mcp/bank-b/` with it → 200. The root `/mcp/` (multi-bank) also lists `list_banks`, `create_bank` and takes `bank_id` |
| HS-BANK-1 | Bank path | `/mcp/<bank>/` selects single-bank mode: 36 tools, none takes `bank_id`; the root `/mcp/` has 39 (adds `list_banks`, `create_bank`, `get_bank_stats`) |
| HS-BANK-2 | Unknown bank | Reads answer `{"error":"Bank '<id>' not found"}` with `isError: false`; the first write (`sync_retain`) **creates** the bank. A mistyped bank setting therefore creates a new empty bank on first write |
| HS-BANK-3 | Isolation between banks on one key | `recall` on `bank-b` did not return the `bank-a` fact (0 matches). Through the gateway, a `recall` with an injected `bank_id: "bank-b"` argument on the `bank-a` target returned the `bank-a` memory: extra arguments are dropped (`_make_tools_tolerant`), the path decides the bank |
| HS-BANK-4 | Segment grammar | A bank id `a.b~c_d-1` (every character class of the slice 02 parameter grammar) was created and listed verbatim; the grammar needs no encoding |
| HS-HOST | Host restriction | **None.** `Host: evil.example` and an IP literal both → 200 (FastMCP app with no host check) |
| HS-SESS | Session model | Stateful by default (`HINDSIGHT_API_MCP_STATELESS` false): `tools/list` without `initialize` → 400 `Missing session ID`. Through the stateless gateway every call worked (SESS-6: per call initialize + call + DELETE upstream) |
| HS-AUTH | Wrong or missing key | 401 at `initialize` |
| HS-UI | Does the web UI use MCP? | **No** (read: no `/mcp` reference in `hindsight-control-plane/src`); it calls REST server-side with the REST key, so an MCP-only token does not affect it |
| HS-OFFLINE | Start without egress | Fails loading the local embedding model from the Hub unless `HF_HUB_OFFLINE=1`; with it the baked-in models load and `/health` → 200. Not a pilot issue (Hola hosts have egress), recorded for the qualification record |

**Verdict:** no per-bank credential exists upstream. The least-privilege credential available is the
MCP-only token (it cannot use REST), which still reaches every bank over MCP. Owner Decision 3
(include with disclosure) applies.

### The gateway's Host toward an IP-addressed upstream (new finding)

| ID | Question | Result |
|---|---|---|
| GW-HOST-1 | Which Host does agentgateway v1.8.1 send to a target addressed **by IP** (Hola's form, FR-059)? | **The client's own Host, passed through.** A client sending `Host: mcp06-gw:3000` reached Omnigraph as `Host: mcp06-gw:3000`; `Host: mcp.example.test` reached it as `mcp.example.test` (Omnigraph's DNS-rebinding log line names it). In Hola that is `HOLA_MCP_DOMAIN` for client calls and whatever address the server's operator listing uses (slice 05) |
| GW-HOST-2 | … to a target addressed **by name**? | The target name without the port (`Host: mcp06-og` for `http://mcp06-og:8080/mcp`), as HOST-1 recorded in the slice 01 PoC. HOST-1 did not cover IP targets |
| GW-HOST-3 | Can a target policy set it? | **Yes.** `requestHeaderModifier: { set: { host: "<value>" } }` on the target validates (`--validate-only`) and is applied: `set: { host: "probe-set.example:8080" }` reached Omnigraph as exactly that; `set: { host: "<ip>:8080" }` was admitted by an allow-list holding the container's own address, and `tools/list` returned 60 tools (24 Omnigraph + 36 Hindsight) |
| GW-E2E | One gateway, both apps, real calls | With GW-HOST-3: `dog_mutate` on `pilot-rw` → committed as `hola-mcp`; `dog_query` on `pilot-private` → the upstream's 403 refusal inside the tool result; `dhs_sync_retain` and `dhs_recall` on `bank-a` with the MCP-only token → 200. Distinct prefixes (`dog_`, `dhs_`) |
| GW-FAILOPEN | What a client sees when one upstream refuses the Host | The other target's tools only; the refused target's tools are silently absent (`failureMode: failOpen`, as rendered). Status must not call such a target healthy (slice 05 `listed`/`not-listed` covers it once a listing runs) |

**Consequence:** without a platform change, Omnigraph cannot take part at all: the only Host the
bundle could allow-list is `HOLA_MCP_DOMAIN`, which no app setting exposes, and it differs from what
the operator listing sends. Passing the client's Host to every upstream is also a header the client
controls reaching the upstream, which FR-053 (no passthrough) does not intend. This is **OPEN-1** in
plan.md § Slice 06 (a platform change in `render.ts`), not decided here.

### Hola facts read for the design (at `aeacd4d`)

| Question | Evidence | Result |
|---|---|---|
| What does an upgrade do with a setting the new version introduces? | `server.ts:1733-1758` → `upgrade-env.ts` `mergeUpgradeAppEnv` | A key the old release declared keeps its old value (even empty); a **new** key gets the new version's catalog default, or a generated value when it has `generate`. Nothing distinguishes an upgraded install from a fresh one for a new key. "The default applies only to fresh installs" is **not** how Hola resolves `defaultEnv` today → **OPEN-2** |
| Where is the `{name}` parameter judged? | `manifest-mcp.ts` `resolveMcpEndpoints`; `MCP_PARAM_VALUE_PATTERN`, `MCP_MAX_ENDPOINTS = 8`, `MCP_MAX_PARAMS = 2` (`packages/shared/src/contracts.ts:477-485`) | An empty value is `param-value-invalid`: the endpoint is listed `invalid` and never consentable. An unused optional bank slot would therefore show as invalid |
| Does finalize refuse a bundle above the host's version? | `draft.ts:1184` `assertPlatformCompat` (`HOLA_VERSION_TOO_OLD`) | Yes, on every host with spec 015; the catalog lists a floored version only under `gatedVersions` (apps `bin/build-catalog.selftest.sh` case 16) |
| Which platform values may a bundle's compose read? | `draft.ts:514-520`, `deployment.ts:4790-4815` | `HOLA_APP_HOST`, `HOLA_BASE_DOMAIN`, `HOLA_APP_DATA` and the app env; **not** `HOLA_MCP_DOMAIN` |
| Released Hola version | `packages/server/package.json` `0.11.0-rc.19`; newest tag `cli-v0.11.0-rc.18` | No release honours `mcp@1`, and spec 002 says MCP is not shipped until slice 07's verdict |

### try-hola/apps facts (at `32e16ea`, read only)

| Question | Evidence | Result |
|---|---|---|
| What is "held"? | commit `ef527e9`, PR #268 (merged): schema + `bin/validate-manifest.mjs` learn `mcp@1`; `bin/validators.selftest.sh:151-157` fails if any bundle or example declares `mcp` or `mcp@1`; `MCP_MIN_HOLA_VERSION = '0.11.0'` is a placeholder "set to the release that ships slice 02" | The schema is live; **declaring** is held. hola#738 lists what must happen before a bundle declares `mcp` |
| What publishes? | `.github/workflows/build-and-publish.yml` | A **release** version publishes on merge to `main`; a **pre-release** version (`x.y.z-rc.N`) publishes **from its pull request**. So a pilot PR must carry a release version and stay unmerged until approved, or it publishes |
| Floored bundles on an older platform | `bin/build-catalog.selftest.sh` case 16 | Listed only under `gatedVersions`, never `versions[]`; an older host is never offered it, and finalize refuses it (`HOLA_VERSION_TOO_OLD`) |
| Hindsight's direct routes | `src/hindsight/src/manifest.json` (`auth.forwardAuth.bypassPaths: ["/v1/","/mcp"]`), `compose.yaml` nginx `location /mcp` → `hindsight-api:8888` | `/mcp` is public, bypasses SSO, and is protected only by the app key |
| Omnigraph's direct routes | `src/omnigraph/src/compose.yaml`: no `auth` in the manifest (Hola `none`), Traefik → `omnigraph:8080`, `OMNIGRAPH_MCP_ALLOWED_HOSTS: "${HOLA_APP_HOST}"` | `/mcp` and REST are public on one port, protected only by the server's bearer tokens |
| Qualification records | `qualification/omnigraph.json`, `qualification/hindsight.json`; `docs/qualification.md` | Both `community`; a `vm` run with a Hola release is the only thing that can raise a level |

### Not run in this pass

| Item | Why |
|---|---|
| The pilot bundles through a real Hola (install, consent, profile, gateway, adapter) | The bundles are not written yet (implementation tasks T713–T721, T731–T740); the gateway rows above are a hand-written config of Hola's target shape, not Hola's renderer |
| Hindsight's nginx closing `/mcp` by setting | Design only (D06-6); measured in the implementation (T719, T737) |
| Upgrade from the published bundles on a real Hola | Needs the bundles and OPEN-2 |
| Backup and restore of either app through Hola | Implementation (T743) on a host with the bundles |
| Real MCP clients, arm64, a public host | Slice 07 |

## Slice 07 reconciliation (MCP Gateway 07, 2026-12-27)

Desk reconciliation for the slice 07 design, read from the repositories and issues; nothing below
was measured in this pass. Anchors: hola `main` `28cc9c6`, try-hola/apps `main` `11514a8`.

**Shipped since slice 06's design.**

| Item | Where | State |
|---|---|---|
| Slices 02–06 | #736, #743, #764, #769 | merged; in `cli-v0.11.0-rc.19` (2026-12-20), `rc.20` (2026-12-22), `rc.21` (2026-12-24), all pre-releases |
| Pilot bundles | apps#273, merged 2026-12-22, rollout approved by the owner | Omnigraph 0.2.0 and Hindsight 0.3.2 in `catalog.json` `gatedVersions`, `minHolaVersion` `0.11.0-rc.20`; stable versions 0.1.1 / 0.2.1 unchanged; qualification records at `community`, `local-docker`, platform rc.20 |
| `MCP_MIN_HOLA_VERSION` | apps `bin/validate-manifest.mjs` | `0.11.0-rc.19` |
| Route under enforced isolation | #779, fixed in #785 (`41f99ea`) | in rc.20 |
| Credential file re-read, Host per target, `unused` state, `upgradeValue` after rollback | #768, #766, #767, #770 | closed |
| Upstream auth response or redirect replaced by a neutral error | #744 (`031bd0f`) | closed |
| Cleanup queue persisted | #747 item 1 (`4c30b80`, `config/mcp/oauth-cleanup.json`) | shipped; #747 open for item 2 |
| Slice 05 follow-ups | #763 (`28eef05`) | shipped; issue open |
| Interrupted rollback reconciles MCP after a settle | #794 (`de3579a`) | merged |
| Docker-gated MCP suites in CI | `.github/workflows/integration.yml` step "root-only MCP suites" (`test:integration:root`: gateway, adapter, oauth, gateway-auth, operator, pilot, route-isolation; `mcp-channel-isolation` in `test:integration`) | runs on push and pull request; not a required check (#635) |

**#750 item status.** 1 PRM over https: open (no https issuer in any suite). 2 full stack: partly
(`mcp-route-isolation.it.ts` uses real Traefik with Hola's emitted route, but a stub ext_authz and a
fake deployment source; `mcp-operator.it.ts` the real adapter without Traefik or Authentik); the
compose-profile stack on a host is open. 3 real clients: open. 4 concurrency: owner decision. 5
private sources behind a userland proxy: open. 6 handshake fan-out: documented
(`docs/mcp-clients.md` § What a client may see). 7 Tailscale: documented as unsupported. 8 CI lane:
done; dangling anonymous volumes: open. 9 `mcp-init` on real named volumes: proven inside suites,
no dedicated committed proof (T822 checks).

**#751 status.** Items 1 (separate adapter image), 2 (encryption at rest), 3 (`statSync` per request
in `mcp-auth/watched.ts`, synchronous `usage.json` write in `mcp-auth/usage.ts`) and 5 (no rename
primitive) open; item 4 documented ("about every two minutes"); the two plan-text gaps corrected
(plan.md Storage row and D05-18).

**#747 item 2.** `provisioner.ts` `deleteMcpAccessTokens` uses the admin bootstrap token; the
provisioner also uses it for the LDAP outpost. Authorization does not depend on deletion.

**Concurrency today.** `mcp/settings.ts`: `MCP_DEFAULT_RATE_LIMIT_PER_MINUTE = 600`,
`MCP_DEFAULT_RESPONSE_IDLE_TIMEOUT_SECONDS = 120`; `render.ts` emits `localRateLimit` and
`responseIdleTimeout`; status reports `concurrencyBound: 'none'` (`packages/shared/src/index.ts`).
No `inFlightReq` middleware exists in the repository.

**Harness.** `bin/vm-qualify` phases `fresh|update|recovery|catalog|all|full`, Proxmox only; no MCP
case exists. `packages/release/src/decision/inputs.ts` reads every file in
`docs/release/qualification/`, so an MCP-only report there would enter the core decision.

**Pins.** Gateway: `packages/server/platform-images/agentgateway/Dockerfile`, v1.8.1 by digest.
Authentik `ghcr.io/goauthentik/server:2025.10` and Traefik `traefik:v3.5.6` are pinned by tag in
`packages/compose/docker-compose.yml` (the PoC compose pins them by digest); the run records what
the host pulled.

**Stale text found.** Launch claims HC-027 ("a draft with no implementation") and HC-026 (an app's
own `/mcp` routed like any endpoint; fresh pilot installs close it); Hindsight's qualification record
(empty slot "invalid"); the vendored pilot fixtures in
`packages/server/src/__tests__/fixtures/mcp/pilot/` (Hindsight 0.3.0, floors `0.11.0`) behind the
published bundles; data-model.md § Slice 06 (empty slot `invalid`, amended); plan.md § Gates statuses
(reconciled note added). Core ledger task 01 carries an open blocker naming #661, removable by its
closure or the owner's explicit deferral.

**Settings → MCP reports.** #812 (point to app-level MCP settings) and #813 (a guided host-gate step;
a one-step CLI) were filed from an early tester's rc.19 install, which shows testers enabling the
unsupported feature.

**Environment for this design pass.** Docker 29.9.3 answers here, so the Docker lane can run during
implementation; no Proxmox, VM template, test CA, tailnet, public host, arm64 host or client account.
