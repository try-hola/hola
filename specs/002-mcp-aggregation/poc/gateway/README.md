# MCP Gateway 01 — gateway half: qualifying standalone agentgateway

This proof of concept checks whether standalone **agentgateway v1.8.1** can be the MCP aggregation
data plane for spec 002. It ran against real Docker containers on 2026-12-16. The Authentik/OAuth
half is in `../auth/` and is not covered here.

**Verdict: keep agentgateway.** It meets the core of spec 002: aggregation, prefixing, schema
preservation, credentials read from files, CEL authorization that never contacts the upstream on
a deny, hot reload in about 0.3 s, and it runs non-root with a read-only filesystem. We found **no
blocker**. Eight gates fail (the eight FAIL records in `evidence/results.json`, all listed in
`KNOWN_FINDINGS`, `run.sh:30`). Seven of those failures are default behaviours that a native setting
fixes, or contracts that Hola has to enforce (UPAUTH-2a, TIME-1, MULTI-1, SESS-5, ISO-2b, ISO-3a,
ISO-4). The eighth (INV-SBOM) is missing SBOM metadata, which affects supply-chain records only.
*(Corrected 2026-12-16: this sentence previously said "Eleven gates fail … the eleventh"; the
results, the table below and `KNOWN_FINDINGS` always showed eight. No verdict changed.)* Several findings change spec 002 decisions; see the "Findings" section.

## Versions under test

| Item | Value |
|---|---|
| agentgateway release | `v1.8.1`, git revision `b22a72a024a29699b559ea8df2deb32c7bcb4ccf`, rust 1.100.0, aws-lc-rs, non-FIPS |
| Image (OCI index) | `ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695` (`:latest` resolved to this same **index** digest on 2026-12-16) |
| linux/amd64 manifest | `sha256:dccec864e142adac5e17f88097954cea130028382f4bc937a8b2aacf60d0c7cb` |
| linux/arm64 manifest | `sha256:a857f1a68f0207964a14146992f5b26b8133bcee082dfce71f5ccd880eb975b7` |
| Base / user | Chainguard `glibc-dynamic` (wolfi), `USER 65532`, entrypoint `/app/agentgateway`, no shell |
| Config schema | agentgateway standalone config at tag v1.8.1 (`schema/config.md`); the configs here use the `gateways:` + `mcp:` form |
| MCP SDKs (fixtures and clients) | `@modelcontextprotocol/sdk` **1.32.2** (v1 line: LATEST `2025-11-25`; supports 2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05, 2024-10-07; no 2026-07-28). `@modelcontextprotocol/client` / `@modelcontextprotocol/server` **2.5.0** (v2 line: legacy `initialize` versions up to `2025-11-25`, plus modern `2026-07-28` via `server/discover`). |
| Fixture base | `node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400` (node v22.24.0; pulled through `mirror.gcr.io` because Docker Hub returned 429; the digest is the same) |
| Scanner | trivy `0.77.0` (GitHub release asset, sha256 `c9504e6f…cd9a6`; vulnerability DB from ghcr.io) |
| Host | Docker 29.9.3, linux/amd64, no IPv6 |

## Results

Result meanings: PASS = the requirement is met. FAIL = the requirement is not met; every FAIL
below is a recorded finding with a mitigation. INFO = measured behaviour, recorded for the
record. NOT RUN = could not be run here (the reason is given). Every gate prints the exact
observation in `evidence/results.json`; that file is the evidence pointer for each row.

| Gate | Description | Result | Key observation |
|---|---|---|---|
| INV-DIGEST | Tag → recorded index; per-arch digests | PASS | index + amd64 + arm64 digests above |
| INV-VERSION | Binary is v1.8.1 at the tagged revision | PASS | `--version` JSON |
| INV-LICENSE | LICENSE at the tag and the OCI label | PASS | Apache-2.0, both |
| INV-ARCH | amd64 runs; arm64 manifest present | PASS (arm64 runtime NOT RUN) | arm64 binary is an AArch64 ELF (`e_machine=0xb7`); this host has no arm64 emulation, so it was not executed |
| INV-PROVENANCE | SLSA provenance attestation | PASS | BuildKit SLSA for both platforms; builder is the project's GitHub Actions run; source is the tagged commit |
| INV-SBOM | SBOM attestation | **FAIL** | `{{json .SBOM}}` is empty: no SBOM is attached |
| INV-SIGNATURE | Cosign signature | INFO (verify NOT RUN) | A `.sig` exists for the index. The certificate identity is `…/.github/workflows/release.yml@refs/tags/v1.8.1`. Cryptographic verification needs the Sigstore TUF/Rekor hosts, which are not reachable here |
| INV-VULN | Vulnerability scan | INFO | Image: **0** vulnerabilities (wolfi OS packages). The Rust binary has no cargo-auditable data, so trivy cannot see its dependencies. Scanning `Cargo.lock` at the tag finds HIGH 3 and MEDIUM 2, all in `rmcp 0.10.0`, which is a **dev-dependency** (`legacy-rmcp`, test-only) and is not in the shipped binary |
| CFG-VALIDATE | `--validate-only` | PASS | rc=1 with a precise message for: malformed YAML, unknown field, `_` or uppercase in a target name, bad CEL (condition and authz), duplicate target, **missing secret file**. A good config gives rc=0 |
| AGG-1 | Aggregation, duplicate names prefixed, routing, stable order | PASS | `a_search`→A, `b_search`→B, identical order across sessions |
| AGG-2 | Prefix charset and length | INFO | `<target>_<tool>`, never truncated or hashed. The longest name was **169 chars** (6 names over 128 and over 64). A UUID-style deployment prefix costs 41 chars. Charset stays within MCP's `[A-Za-z0-9_.-]` |
| AGG-3 | Default `prefixMode: conditional` | INFO | With **one** target, names are unprefixed (`search`), so they change when a second app arrives |
| PRES-1 | Schema / annotations / `_meta` on tools/list | PASS | inputSchema (`$defs`/`$ref`/`oneOf`/`format`/patterns/null types) byte-identical; key order kept; outputSchema, title, annotations and tool `_meta` verbatim |
| PRES-2 | structuredContent / isError / content annotations / result `_meta` | PASS | all preserved; isError travels as HTTP 200 with `result.isError` |
| UPAUTH-1 | Per-target bearer from a scoped **file** | PASS | Upstream saw exactly `Bearer <file>`; the token is absent from the config |
| UPAUTH-2a | **Default**: client credential headers stripped? | **FAIL** | Target with no header policy received the client's `Authorization`, `Cookie`, `X-Authentik-Username` and `X-Forwarded-For` |
| UPAUTH-2b | Mitigation: `requestHeaderModifier.remove` per target | PASS | Nothing leaked; `x-api-key` is consumed by the apiKey policy |
| HOST-1 | Host header toward the upstream | INFO | Rewritten to the target host **without the port** (`mcp01-gw-upb`); the client Host is not forwarded |
| PROF-1 | Named static keys, per-profile default-deny | PASS | No key, a wrong key, and a key sent as `Bearer` all get 401 before any MCP data. Keys are stored only as `sha256:` keyHash. Profile `none` sees 0 tools, `limited` sees only `*_search` (5), `full` sees 48 (no `admin_secret`) |
| AUTHZ-1 | Guessed tool on tools/call denied, upstream never contacted | PASS | 400 `unknown resource` (`-32602`); fixture logs show **0** tools/call at a, b and f |
| COND-1 | CEL target `condition` excludes the target **before** contact | PASS | 0 requests at f for the limited/none profiles; 3 for full |
| FAIL-1 | `failOpen`: dead + slow targets | PASS | Dead target c (NXDOMAIN) omitted. **tools/list waits for the slowest target** (3009 ms with a 3 s target) |
| FAILC-1 | Default `failClosed` with one dead target | INFO | initialize returns **500 for every client**: one dead app takes down the aggregate |
| TIME-1 | Per-target `policies.http.requestTimeout: 5s` | **FAIL** | A 9 s streamed (SSE) call finished after 9013 ms. The timeout covers only time-to-headers. A parallel call on the same session was not blocked (5 ms) |
| TIME-2 | Route `timeout.responseIdleTimeout: 4s` | PASS (crude) | The call ended at 4009 ms by **dropping the HTTP stream** (no JSON-RPC error), and the upstream handler ran to completion |
| CANCEL-1 | Cancellation | PASS | SDK `notifications/cancelled` is forwarded and the upstream handler aborts. A raw client disconnect does **not** cancel the upstream |
| CONC-1 | Concurrency | INFO | 20 parallel 1.5 s calls finished in 1541 ms. There is **no native concurrency cap** |
| RATE-1 | `localRateLimit` (route) | PASS | 10/60 s: 5 calls ok, then rejected as an `isError` tool **result** (HTTP 200); rejected calls never reach the upstream; tools/list gets `-32003`; initialize is not counted |
| MULTI-1 | One target, two endpoints (shared DNS alias) | **FAIL** | Requests are balanced per request (20/20); the stateful upstream saw 16 unknown-session requests and 8 calls failed |
| SESS-1 | Legacy initialize + `Mcp-Session-Id` (SDK 1.32.2) | PASS | negotiated `2025-11-25`. **Without SESSION_KEY the id is plaintext base64 JSON** listing every target and every upstream session id |
| SESS-KEY | `SESSION_KEY` set | PASS | The id becomes opaque (AES-256-GCM) |
| SESS-2 | Upstream `tools/list_changed` → existing session | PASS | Delivered in 402 ms over the GET SSE stream |
| RELOAD-1 | Remove a target via atomic config rename (file watch) | PASS | New sessions could no longer route to it after **256 ms**; the list was gone by 3.3 s (the list itself takes 3 s because of slow target d) |
| SESS-3 | Stale session → removed target | PASS | 404 `session not found`; 0 calls at f |
| SESS-4 | Target-set change → existing sessions | PASS | **Invalidated** (404) rather than notified (no `list_changed`). Reloads that keep the target set leave sessions intact (checked manually; see Findings) |
| SESS-5 | SDK client recovers after the 404 | **FAIL** | TS SDK v1.32.2 **and** v2.5.0 (legacy mode) throw `session not found` on every later call; neither re-initializes |
| SESS-6 | Mitigation: `mcp.statefulMode: stateless` | PASS | No session id; a v1 SDK client survives a target-set change (50→42 tools). Cost: each call becomes initialize + initialized + call + DELETE upstream. It does **not** fix MULTI-1 |
| REVOKE-1 | Permission-withdrawal latency on an **existing** session | PASS | Key removal: 277/279/279/276/276 ms. Per-tool rule removal: 275/281/278/274/268 ms. Target ≤10 s |
| RELOAD-2 | Invalid config on reload | INFO | **Keeps the previous config**: a revocation carried by a bad file does **not** apply. `agentgateway_config_synchronized` goes 1→0→1 |
| SECRET-1 | Rotate the backend credential file | PASS | Picked up by the file watcher with no restart; calls recovered 447 ms after the atomic rename |
| RESTART-1 | Gateway restart, with and without SESSION_KEY | PASS | Config re-applied from the file. A pre-restart session id **still works** (state lives in the id) |
| ERA-1 | v2 client (`auto`) vs a gateway whose upstreams all speak 2026 | PASS | Negotiated **2026-07-28**, stateless, no session id. The aggregate list carries `ttlMs: 0, cacheScope: private` (upstream said 60000) |
| ERA-2 | v1 client vs the same gateway | PASS | Legacy `initialize` still served (`2025-11-25`) |
| ERA-3 | Revocation in the modern era | PASS | Modern client denied 298 ms after the write; legacy session also denied; nothing cached client-side |
| ERA-4 | v2 `auto` client vs a gateway with 2025-only upstreams | INFO | `server/discover` is fanned out to upstreams that cannot answer it, so the client falls back to `2025-11-25`. A forced 2026 request is passed through unchanged and fails upstream (`no session`) |
| ERA-5 | Target-set change with a modern client | PASS | The modern client's next list shows the new set with no reconnect; a legacy session on the same gateway gets 404 |
| ISO-1 | Per-app networks | PASS | A→B by name: ENOTFOUND; by IP: timeout; A→its own db: 200 |
| ISO-2a | Admin (15000) from an app network | PASS | ECONNREFUSED (loopback by default) |
| ISO-2b | **Default** stats (15020) and readiness (15021) | **FAIL** | Both bind `0.0.0.0` and answer 200 from app networks; metrics disclose target and tool names |
| ISO-3a | **Default** data plane from an app network | **FAIL** | Reachable (401 without a key); an app holding a key could call the aggregate |
| ISO-3b | Mitigation: `authorization` rule `cidr(<front>).containsIP(source.address)` | PASS | App network with a **valid** key: 403; front network: 200 |
| ISO-4 | Same alias (`mcp`) on two app networks, seen from the gateway | **FAIL** | `mcp` silently resolves to **app A only**; a target meant for B would hit A. A unique alias resolves correctly |
| ISO-5 | Runtime posture | PASS | uid 65532, read-only rootfs, `--cap-drop ALL`, no-new-privileges, pids/memory limits, no Docker socket, no published ports, 6 networks |
| ISO-6 | Contrast: one shared MCP network (spec's `hola-mcp`) | INFO | A reaches B's MCP service directly (200), bypassing the gateway |
| ADMIN-1 | Admin over a unix socket: reload status | PASS | `/api/runtime` reports `configReload.synchronized` + `lastError`; `/config_dump` contains no raw key; with `storage.mode: readOnly`, `POST /api/config` gets 403. **Readiness stays 200 after a rejected reload** |
| ADMIN-2 | Admin, stats and readiness all on unix sockets | PASS | 15000/15020/15021 all ECONNREFUSED from every network; the data plane still serves |
| Authentik OAuth / PRM / JWT | — | NOT RUN here | Covered by `../auth/` |
| Traefik in front | — | NOT RUN | No Traefik in this topology. ISO-3b assumes Traefik's address is in the front subnet |
| Real third-party clients (Claude, Cursor, …) | — | NOT RUN | Only the official TS SDKs were exercised; SESS-5 needs re-checking against real clients |

`run.sh` exits 0 when every FAIL is in the documented `KNOWN_FINDINGS` list: `INV-SBOM UPAUTH-2a
TIME-1 MULTI-1 SESS-5 ISO-2b ISO-3a ISO-4`. Any other FAIL is a regression. The last run on
2026-12-16 exited **0**.

## Findings that change spec 002 decisions

1. **Target-set changes invalidate every legacy session (SESS-4/5), and the official SDK clients
   do not recover.** Spec requirement 5 for the PoC ("active clients receive list-changed or
   reliably reconnect") is met only by invalidation; reconnecting is up to the client. Every app
   install, uninstall or rollback would break every connected 2025-era client.
   **Proposed decision:** set `mcp.statefulMode: stateless` (SESS-6). Nothing is left to
   invalidate, revocation still applies per request, and modern clients behave the same. The
   cost is per-call upstream initialize/DELETE overhead and no server→client push
   (`list_changed`, sampling, elicitation) for legacy clients. If push matters more, keep stateful
   mode and add a compatibility-matrix row per client for "re-initializes after 404". Either
   way, drop the "MUST receive list_changed" alternative for config-driven changes: the gateway
   never sends it (SESS-4).
2. **Upstream (app) MCP services must be single-instance or truly stateless (MULTI-1).** There is
   no endpoint affinity; stateless gateway mode does not help, because each per-request
   initialize/call/DELETE can land on a different replica. Add to the manifest contract: one
   replica behind the `mcp.service` alias, or the upstream must not require `Mcp-Session-Id`.
3. **Use per-app MCP networks, not one shared `hola-mcp` network (ISO-1, ISO-6).** On a single
   shared network, app A can call app B's MCP endpoint directly and bypass gateway authz and the
   upstream credential. Per-app networks (`hola-mcp-<deploymentId>`, gateway attached to each)
   prevent this. Each network is a bridge plus a subnet: allocate small subnets (/28) from a
   dedicated pool so the default ~30-network address pool is not exhausted. Joining or leaving
   a network is a live `docker network connect`; no gateway restart is needed.
4. **Aliases must be deployment-scoped (ISO-4).** With identical service names on two app
   networks, Docker DNS from the dual-homed gateway resolves to one of them **silently**. The
   spec already says Hola builds hosts from deployment-scoped aliases; make it a MUST with a
   contract test.
5. **Client credentials pass through by default (UPAUTH-2a).** Every rendered target MUST carry
   `policies.requestHeaderModifier.remove: [authorization, cookie, x-authentik-*, x-forwarded-*,
   …]`. A target with `backendAuth` overwrites `Authorization` but still forwards cookies and
   identity headers. Add a contract test that renders each target and asserts the policy is
   present.
   *(Superseded 2026-12-17 by the combined PoC — do not render this list as written: wildcard
   entries validate and remove nothing (HDR-WILDCARD), and `authorization` on a `backendAuth`
   target deletes the gateway's own credential (HDR-TARGET-AUTHZ). Use the exact-name lists in
   [`contracts/gateway-config.md` § Strip lists](../../contracts/gateway-config.md#strip-lists).)*
6. **Bad config fails open for revocations (RELOAD-2).** agentgateway keeps the last good config,
   so Hola must validate before it writes. Run the same pinned image with `--validate-only`
   against the candidate file, with the real secret files mounted, because validation reads
   them (CFG-VALIDATE `missing-secret`). Write atomically (temp + rename). After every write,
   confirm `configReload.synchronized == true && lastError == null` over the admin unix socket.
   If it is false, MCP readiness fails closed in Hola: readiness stays 200, so it cannot be the
   signal. agentgateway exposes no applied-generation counter. Hola can compare `/config_dump`
   (targets/policies) with what it wanted.
7. **Pin `prefixMode: always` and keep target ids short (AGG-2, AGG-3).** Conditional prefixing
   renames every tool when the second app appears. Names are never shortened, and many clients
   cap tool names at 64 characters (some also reject `.`). A full deployment UUID uses 41 of
   those 64. Recommended: a deterministic 8–12-character `[a-z0-9]` target id derived from the
   deployment id (no `.` or `_`, both rejected or ambiguous), with the mapping persisted, plus a
   status warning for tools whose public name exceeds 64 characters.
8. **Set `failureMode: failOpen` (FAILC-1).** The default `failClosed` lets one dead app return
   500 on initialize for everyone, which contradicts spec decision 11 (failure isolation).
   Separately, a slow app delays every aggregate `tools/list` (FAIL-1). Bound it with
   `responseIdleTimeout` and track per-target latency in status.
9. **Timeouts.** Per-target `http.requestTimeout` does not bound streamed tool calls (TIME-1).
   The only working bound is route-level `timeout.responseIdleTimeout` (TIME-2): it drops the
   stream without a JSON-RPC error, does not cancel the upstream, and also applies to long-lived
   GET SSE streams (set `mcp.sseKeepAlive` below it). Spec FR "bounded … timeout limits" is
   achievable only in this crude form. There is no concurrency cap (CONC-1); `localRateLimit`
   works (RATE-1).
10. **Session ids leak upstream topology unless SESSION_KEY is set (SESS-1).** Without a key, the
    gateway tries to **write a generated key back into its config file**, and logs a warning if
    the file is read-only. The key can come only from the `SESSION_KEY` env var or inline
    `config.session.key`; there is no file option. Recommendation: config mounted read-only,
    plus `SESSION_KEY` from an owner-only env file. Note that the key is then visible in
    `docker inspect`.
11. **2026-07-28 is end-to-end only if every upstream supports it (ERA-1/4).** The gateway
    negotiates 2026-07-28 only when every upstream answers `server/discover`. With any 2025-era
    upstream, modern clients fall back to legacy sessions, and so get finding 1's behaviour. The
    spec targets `2025-11-25`; record that the aggregate's era is the minimum across apps.
12. **Listener hardening is native (ISO-2b/3a → ADMIN-2/ISO-3b).** Put admin, stats and
    readiness on unix sockets in a volume shared only with the Hola server (uid 65532, 0700),
    set `config.storage.mode: readOnly`, and add the front-subnet CIDR authorization rule. The
    defaults expose metrics (with tool names) and readiness to every app network.
13. **Startup on IPv6-less hosts:** with the default `enableIpv6: true`, the readiness listener
    fails to bind `[::]` and the process exits ("Address family not supported"). Set
    `config.enableIpv6: false`, or put readiness on a unix socket.

Confirmed as working with no spec change needed: file-sourced backend credentials with hot
rotation (UPAUTH-1, SECRET-1); hashed static keys plus CEL profiles with default deny, and
upstream never contacted on deny (PROF-1, AUTHZ-1, COND-1); full schema/`_meta`/annotation
preservation (PRES-1/2); revocation in about 0.3 s, including on existing sessions (REVOKE-1,
ERA-3); restart safety (RESTART-1); non-root, read-only, no-socket runtime (ISO-5).

### Gaps against "profiles"

Static keys (`apiKey.keys[].keyHash` + `metadata`) cover named, revocable tokens. They support
default-deny per-profile rules in `mcpAuthorization` and per-profile target `condition`s. What
is missing natively:

- last-used time and expiry (`metadata` can carry an expiry that a CEL rule compares against,
  but nothing records usage);
- per-key audit beyond access logs;
- loading keys from a separate file: keys live inline in the config, as hashes.

The spec's `X-API-Key` presentation works (`location.header.name: x-api-key`). Coexistence with
OAuth `Authorization: Bearer` belongs to `../auth/`.

## Desk comparison (only against requirements agentgateway fails)

This comparison uses READMEs on GitHub `main` branches only (2026-12-16); none of these
alternatives was run. None removes a finding above without adding a larger one, so the
recommendation stays agentgateway.

| Requirement agentgateway fails | IBM ContextForge (Apache-2.0) | Docker MCP Gateway (MIT) | Microsoft MCP Gateway (MIT) |
|---|---|---|---|
| Sessions survive target changes / stateless routing (finding 1) | Python service with Redis-backed federation; does not solve legacy session reconnect | — | **Stateless only: requires 2026-07-28 clients**, so 2025-era clients are unsupported (worse) |
| Multi-replica stateful upstreams (finding 2) | — | Runs each server in its own container that it launches itself | Kubernetes-native with StatefulSets |
| SBOM | not checked | not checked | not checked |
| Deployment fit for Hola | Needs Python, a DB and Redis, plus required JWT/encryption secrets; much larger surface | Docker CLI plugin that launches containers itself (needs the Docker socket / Desktop), which conflicts with "no Docker socket" | Kubernetes-only (Redis/Cosmos), which conflicts with single-host Compose |

**Per-app networks vs a constrained forwarding sidecar:** per-app networks (tested, ISO-1) use
only Docker and agentgateway, and the gateway is the sole cross-app hop. A per-app forwarding
sidecar (gateway on one network, a sidecar on each app network) gives similar isolation. It adds
one container per app plus a custom proxy to secure and maintain, which the brief rules out.
Prefer per-app networks with deployment-scoped aliases and small subnets.

## Reproduction

```bash
cd specs/002-mcp-aggregation/poc/gateway
./run.sh                 # rebuilds the fixtures and reruns every gate; cleans up all mcp01-gw-* resources
KEEP=1 ./run.sh          # leave the topology up
SKIP_SCAN=1 ./run.sh     # skip trivy (no download)
WORK=/tmp/x ./run.sh     # keep the runtime dir (rendered configs, throwaway keys, raw logs);
                         # the default mktemp dir is deleted on exit unless KEEP=1
```

The script is idempotent: it removes all `mcp01-gw-*` resources before starting and on exit. A
full run takes about 7 minutes. It needs docker (with buildx), node and npm (only to `npm ci` the
pure-JS fixture dependencies into a staging dir outside the repo), jq, curl, python3, sha256sum
and openssl.

**Topology.** Networks: `mcp01-gw-front` (stands in for Traefik's `hola` network; the driver runs
here) and `mcp01-gw-app-{a,b,d,e,f}` (one per app). Containers:

- gateways: `gw` (main), `gw2` (all-modern upstreams), `gw3` (hardened listeners);
- upstreams: `upa` (bearer required) plus `upa-db` (a second service of app A), `upb` (no auth),
  `upd` (3 s delay), `upe1`/`upe2` (one target, two endpoints), `upf` (default headers + CEL
  condition), `upm`/`upm2` (2026 dual-era).

Target `c` points at a name that does not resolve. No host ports are published, and no container
gets the Docker socket.

**Fixtures** (`fixtures/`):

- `upstream.mjs`: SDK v1 low-level server. Exposes the same tool names on every upstream, a rich
  JSON Schema, outputSchema/structuredContent, isError, annotations, tool/content/result `_meta`,
  a slow tool that honours cancellation, a header echo, `admin_secret`, dotted and 128-char
  names, and a `list_changed` toggle. It logs **every** HTTP request to
  `/logs/<name>.jsonl` before auth, with credentials recorded only as `sha256:` prefixes.
- `upstream-v2.mjs`: dual-era SDK v2 server with cache hints.
- `checks.mjs`: the driver. It plays both the client and Hola's control plane, rendering
  `configs/*.yaml` and writing them atomically.
- `lib.mjs`: raw JSON-RPC/SSE helpers.

**Configs** (`configs/`): `main.yaml` (gw1), `modern.yaml` (gw2) and `hardened.yaml` (gw3, the
recommended listener posture). `__KH_*__` and `__FRONT_CIDR__` are filled in at run time. No
config contains a credential: upstream tokens are referenced by file path, client keys appear
only as sha256 hashes.

**Evidence** (`evidence/`):

- `results.json`: every gate with expected/observed values;
- `gateway-log-excerpt.txt`;
- `fixture-log-counts.txt`, `fixture-log-sample.txt`: sanitized;
- `trivy-image-summary.json`, `trivy-cargo-lock-findings.json`.

After each run, `run.sh` greps the kept evidence and the gateway log for every generated raw
secret. The last run found none.
