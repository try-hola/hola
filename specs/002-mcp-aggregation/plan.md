# Implementation Plan: Aggregated MCP Endpoint (multi-slice)

**Branch**: `002-mcp-aggregation` (MCP Gateway 01 on `002-mcp-gateway-poc`) | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification `specs/002-mcp-aggregation/spec.md`, revised in place 2026-12-16;
PoC report and decisions in [research.md](./research.md); PROPOSED contracts in
[contracts/](./contracts/README.md).

**Note**: This is a multi-slice plan, not a single-PR plan. MCP Gateway 01 (this change) is
research and specification only. Slices 02–07 each plan their own tasks against this file and
the spec, in this directory; none creates a competing spec. Nothing here is implemented.

## Summary

Hola gains one authenticated MCP endpoint, `https://<HOLA_MCP_DOMAIN>/mcp`, served by a
digest-pinned standalone agentgateway (v1.8.1) behind Traefik. Apps participate through a new
platform-provided, provisioned capability contract `mcp@1` with a plural `mcp` block; declaring it
grants nothing until the operator enables the deployment's participation and consents per endpoint.
While enabled, the existing declared-attachment reconciler connects the gateway to that
deployment's default network (row reason `mcp`), exactly as it connects Traefik and Authentik;
there is no shared MCP network. Every request on the MCP route is decided by a Hola-private ext_authz
auth adapter that validates Authentik OAuth access tokens (locally, then by introspection) and
Hola-issued `hola_mcp_` tokens (by hash) and returns a connection profile; the gateway enforces the
profile at discovery and invocation, strips client credentials, and calls upstreams with
per-target credentials read from owner-only files. Hola renders the gateway configuration
deterministically, validates it with the pinned image before an atomic write, and confirms the
reload over a unix-socket admin listener. MCP is disabled by default and private unless the
operator opts in to public exposure.

## Technical Context

**Language/Version**: TypeScript 5.x on Bun 1.3.14 (server, cli, sdk, shared, release); React + Vite
(web). The auth adapter is a small Hola-owned service in the same toolchain (language and image
base fixed by slice 04).

**Primary Dependencies**: agentgateway `v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695`
(new platform image); Authentik `2025.10` (pinned, qualified as 2025.10.4); Traefik `v3.5.6`;
`jose`-class JWT validation in the adapter (exact library fixed by slice 04); Docker CLI via
`RealDockerService` (`connect`/`disconnect`/`inspect` already exist, spec 012).

**Storage**: deployment record `deployments/<id>/metadata.json` (enablement, consents, grant
history); platform JSON stores under `config/` (profiles, MCP token verifiers, target-id mapping)
in the `json-record-store.ts` / `contract-tokens.ts` pattern; generated runtime under
`runtime/mcp/` (config, sockets) and owner-only secret files (layout:
[contracts/gateway-config.md](./contracts/gateway-config.md)).

**Testing**: `bun --cwd packages/server test` (unit, Mock services); Docker-gated `*.it.ts` under
`packages/server/src/__tests__/integration/` (gateway, attachment, negative reach; Authentik);
`packages/web` vitest; disposable-VM e2e (`docs/MCP_VM_TESTING.md`); the two PoC harnesses
(`poc/gateway/run.sh`, `poc/auth/run.sh`) as the gateway/Authentik qualification on every pin bump.
*(Added 2026-12-17: and `poc/combined/run.sh`, which runs the one combined configuration, the
revised adapter, the outage sequence, the secret layout and the host-name gates — [poc/combined](./poc/combined/README.md).)*

**Target Platform**: single Linux Docker host (Hola production Compose stack), amd64 and arm64.

**Project Type**: Bun monorepo (server API + web SPA + CLI + SDK + shared) plus try-hola/apps.

**Performance Goals**: config reload ≈0.3 s (RELOAD-1); credential revocation ≤ 10 s (PoC: OAuth
≈2.1 s, Hola token 3–4 ms); new targets visible in the next discovery request ≤ 10 s after reconcile.

**Constraints**: no Docker socket, data-root mount or control-plane credential in the gateway or
adapter; no host ports; no shared app network; `enforce` isolation only; shared hot files
(`deployment.ts`, `shared/src/index.ts`, `platform-attachments.ts`, `compose-validate.ts`,
`middleware/auth.ts`) get localized edits only.

**Scale/Scope**: tens of apps per host; one gateway, one adapter; one `mcp` attachment per enabled
deployment; tool lists in the low hundreds.

## Constitution Check

| Principle | Status | Notes |
|---|---|---|
| I. Traefik is the default ingress; second path platform-owned and opt-in | **Pass** | Client traffic enters only through Traefik (core route, file provider, no host port). The gateway joins app networks by declared attachment, which matches shipped code, ADR 0008 (Accepted 2026-12-17) and constitution 2.2.0 (ratified and applied 2026-12-17; owner decision 3). |
| II. Remote catalog SSOT | Pass | `mcp` declarations ship in try-hola/apps bundles (slice 06); the server holds no app-specific MCP logic. |
| III. Async deploy lifecycle | Pass | Attach/detach, config apply and target removal run inside lifecycle jobs or the reconciler; create/promote only record consent. |
| IV. Real/Mock pairs | Pass | `McpAggregationService`, the adapter-store writer and the Authentik MCP provisioning each get Real + Mock; `DockerService` already has Mock connect/disconnect. |
| V. Generic cross-app primitives / least privilege | Pass | `mcp@1` is a generic contract; per-endpoint consent; profiles default deny. Proposed ADR 0004 §14 in this change. |
| VI. Auth platform-agnostic, default-on | Pass, watch item | The MCP provider is provisioned through `ProvisionerService` with a platform-agnostic method; Authentik-specific objects (scope mapping, expression policy) stay inside the Authentik implementation. `HOLA_AUTH_MODE=none` keeps MCP unavailable unless explicit dev/test auth is configured (US3 AS5). |
| VII. Quality gates | Pass | typecheck, lint, test, build per slice; integration tests Docker-gated. |
| Constraint: cross-app capability needs an ADR first | **Pass** | ADR 0004 §14 and the ADR 0008 `mcp` row were ratified 2026-12-17 (owner decision 3); slice 02 aligned the row with D02-7/D02-8 before ratification. |

## Architecture

```text
 MCP client ──TLS──▶ Traefik (core route Host(HOLA_MCP_DOMAIN) && Path(/mcp | PRM path), no forward-auth)
                         │  network: hola
                         ▼
                 hola-mcp-gateway (agentgateway v1.8.1, stateless, uid 65532, ro rootfs, no socket)
                  │  data plane :3000 — authorization: source ∈ hola subnet only (ISO-3b)
                  │  admin / stats / readiness: unix sockets in runtime/mcp/sockets (Hola server only)
                  │  config: runtime/mcp/gateway/config.yaml (ro dir mount, rendered by Hola)
                  │
                  ├── extAuthz (HTTP, failure ⇒ deny 503) ──▶ hola-mcp-auth (auth adapter)
                  │                                            │ network: hola only
                  │                                            ├─ JWKS + RFC 7662 introspection ─▶ authentik-server
                  │                                            └─ reads token-verifier store + introspection
                  │                                               credential (owner-only files, ro)
                  │   returns {principal, profile} ─▶ mcpAuthorization / target conditions (CEL)
                  │
                  ├── docker network connect (row `mcp`) ─▶ app-<A> default network ─▶ <unique host A>:port/path
                  │        strip client credential headers; Authorization ← /run/secrets/hola-mcp/<targetA>.token
                  └── docker network connect (row `mcp`) ─▶ app-<B> default network ─▶ <unique host B>:port/path

 Hola server (control plane): deployment + MCP platform state ─▶ desired set ─▶ render ─▶
   `--validate-only` (pinned image) ─▶ atomic write ─▶ confirm configReload over admin socket
   ─▶ status; PlatformAttachmentReconciler applies the `mcp` rows; adapter store written atomically.
```

Trust boundaries, as decided (owner decision 2): the gateway can reach every service on an enabled
app's default network; only Hola-rendered config decides which host/port/path it calls. An app can
reach the gateway's data plane port but is refused by the CIDR rule; it cannot reach the admin,
stats or readiness listeners (no TCP), the adapter (never attached to app networks) or another app.

## Component ownership

| Component | Owner slice | Notes |
|---|---|---|
| `mcp@1` contract entry, plural block reader/coercer, manifest agreement | 02 | `packages/shared/src/contracts.ts`, new `manifest-mcp.ts` sibling |
| Enablement + per-endpoint consent, grant history, delta, revert | 02 | grant machinery (fold in as a new `GrantRef.kind` vs a sibling store — slice 02 decides) |
| `mcp` attachment row, legacy refusal, deployment-unique upstream host | 02 (row + host), 03 (gateway container in `managed()`) | `platform-attachments.ts`, `deployment.ts:3513-3590` |
| Gateway platform service, pin file, compose entry, sockets volume | 03 | `packages/compose/docker-compose.yml`, `platform-images.ts` pattern, `.github/dependabot.yml` |
| Config renderer, validate-only, atomic apply, confirm, generation, status source | 03 | new `services/core/mcp/` module (name fixed by 03) |
| Lifecycle hooks (install/stop/delete/startup), serialized reconcile | 03 | `deployment.ts:8887,9021,9160,9188,3074,9238-9321` |
| Core route + host reservation | 03 | `routing.ts:53-75,166-173,185-206,612-662` |
| Auth adapter service + image | 04 | new package or `packages/server/platform-images/mcp-auth/` (fixed by 04) |
| Adapter store writer, profiles, MCP tokens, token-on-access-removal deletion | 04 | `services/auth/` precedents (`contract-tokens.ts`, `session-store.ts`) |
| Authentik MCP provider/app, scope mapping, S256 policy, group policy, drift check | 04 | `provisioner.ts:126-176,571-641` |
| Upstream credential files | 04 (writer), 03 (mount + reference in config) | owner-only secret tree |
| Operator API/SDK/CLI/web, status rollup, audit views, docs and claims | 05 | `server.ts`, `packages/sdk`, `packages/cli`, `packages/web`, `docs/`, `packages/release/src/docs/check.ts` |
| Catalog pilot: Omnigraph, Hindsight; apps schema + validator | 06 | try-hola/apps |
| VM qualification, client matrix, release decision | 07 | `docs/MCP_VM_TESTING.md` flow |

## Slices

Dependencies: **02 → (03 ∥ 04) → 05 → 06 → 07**. 03 and 04 run in parallel after 02 merges, but
agree the four interfaces below before either merges; neither may publish an external route until
both pass (owner brief, MCP-04 row).

### Slice 02 — Contract, schema, consent, channel

- **Scope**: `mcp@1` table entry; plural block type, shared pure reader, publish-time coercer;
  manifest-agreement registration (extend the checker for arrays of objects); propagation through
  catalog → draft → finalize → release; enablement + per-endpoint consent with history, delta and
  revert; the `mcp` row in `desiredAttachments` (input: enabled + consented + running + `enforce`);
  legacy refusal; deployment-unique upstream host name; byte-identical render when not enabled;
  Docker-gated negative reach proof with a stand-in gateway container.
- **Files** (from the reconciliation seams): `packages/shared/src/contracts.ts:71-242`;
  `packages/server/src/services/core/contracts.ts:25-108`; `catalog.ts:787-850`;
  `packages/shared/src/index.ts:1551,1886-1926,1949,2909-2957,3120`; `draft.ts:65-148,956,1439`;
  `manifest-contract.ts:89`, `docs/MANIFEST_AGREEMENT.md`,
  `packages/server/src/__tests__/fixtures/apps-manifest.schema.json`; `grant-lifecycle.ts:58,142,217,366`;
  `deployment.ts:1267,2104-2130,2560-2717,3513-3591`; `platform-attachments.ts:57-148,199-205`;
  `compose-validate.ts:81-131` (reserve gateway/adapter names); `app-network-isolation.it.ts`.
- **Exit gates**: M02; SC-012 (e) and (a)/(d) with a stand-in gateway; SC-016; FR-001–004, FR-044,
  FR-046, FR-048, FR-054. *(2026-12-17, traceability fix: plus FR-032 — the deployment-unique host
  and its reserved-name refusal, which this slice's scope already names — and FR-040 for its
  Docker-gated proof.)*

### Slice 03 — Gateway service, reconciliation, lifecycle

- **Scope**: `hola-mcp-gateway` compose service and pin; `McpAggregationService` Real/Mock; desired
  set; target-id mapping; renderer with every FR-051 setting; validate-only + atomic write +
  `configReload` confirmation + generation; withdrawal barrier; lifecycle hooks (after `compose up`
  and attachment, before teardown beside `tsOffboard`, stop branch, startup after
  `startNetworkIsolation`); core route with path restriction and host reservation; status source;
  failure isolation.
- **Files**: `packages/compose/docker-compose.yml`; `platform-images.ts:23-45` + new pin dir;
  `.github/dependabot.yml`; `platform-attachments.ts:199-205,310-337` (gateway in `managed()`);
  `deployment.ts:3060-3165,8887-9188,9238-9356`; `routing.ts`; `simple-factory.ts:88,227-260`;
  `server.ts:150`.
- **Exit gates**: M03 (with 02), M07; SC-002, SC-003, SC-006, SC-007, SC-015, SC-017; FR-005–007,
  FR-010–019, FR-033, FR-037, FR-045, FR-047, FR-051, FR-052, FR-055, FR-058. *(2026-12-17,
  traceability fix: plus FR-030 for the gateway credential files it mounts and removes, FR-032's
  pre-render ambiguity check, and FR-040.)*

### Slice 04 — Auth adapter, Authentik, profiles, tokens, upstream secrets

- **Scope**: the adapter service (decision table, introspection cache ≤ 2 s, `hola_mcp_` bearer
  disambiguation, fail-closed 503, store re-read on change); its image and pin; the adapter-store
  writer; connection profiles; MCP tokens (create/list/revoke, one-time reveal, expiry, last-used);
  Authentik provisioning per FR-056 (without the `?managed=` lookup, hola#730); FR-057 token
  deletion; upstream credential files; audit events.
- **Files**: `provisioner.ts:126-176,204-239,571-658`; `server.ts:2710-2750`;
  `packages/server/src/config/oidc.ts:98`; `services/auth/*` (new MCP token store, never registered in
  `AuthService`, `simple-factory.ts:227-235`); `secret-redaction.ts:23-90`; `storage.ts:187-239`;
  `authentik-provision.it.ts`.
- **Exit gates**: M05, M06 (platform half); SC-004, SC-005, SC-009 (harness), SC-010, SC-013,
  SC-014; FR-020–028, FR-030, FR-031, FR-038, FR-040, FR-049, FR-050, FR-053, FR-056, FR-057
  *(FR-030 and FR-040 added 2026-12-17, traceability fix)*. Owner-decision
  dependency: default group → profile mapping (pending 2) for defaults only.

### Slice 05 — Operator experience

- **Scope**: API routes + SDK types (status, reconcile, enable/consent, profiles, tokens); CLI
  (`hola mcp status|enable|disable|reconcile`, `target`, `profile`, `token` — names fit existing
  conventions); web (system MCP card, deployment MCP section, install/upgrade consent step,
  profiles and tokens with safe one-time display, client setup instructions with the client id
  and exact callback URIs); `/api/contracts` rollup; capability rows in `getRequiredCapability`;
  docs and claims (`mcp-shipped` rule stays until slice 07's verdict).
- **Files**: `server.ts:1797-1824,2108`; `middleware/auth.ts:215-280`; `packages/sdk/src/index.ts`;
  `packages/cli/src/commands/`; `packages/web/src/`; `docs/extending.md:96-103`,
  `docs/quickstart.md:91`, `docs/architecture-diagram.md:78`, `README.md:98-99`,
  `docs/launch/CLAIMS.md`, `packages/release/src/docs/check.ts:257-262,334-335`.
- **Exit gates**: M08; FR-029, FR-034–036, FR-058 surfaces.

### Slice 06 — Catalog pilot (try-hola/apps)

- **Scope**: apps `schemas/manifest.schema.json` + `bin/validate-manifest.mjs` learn `mcp@1`
  (service exists, `secretEnv` is an `isSecret` `defaultEnv`, single replica); Omnigraph and
  Hindsight bundles with `accepts: ["mcp@1"]`, `minHolaVersion`, least-privilege upstream
  identities or a disclosed exception (pending 4), internal Host allow-list (Omnigraph's
  `OMNIGRAPH_MCP_ALLOWED_HOSTS`), bank paths (pending 5), and a decision on their existing public
  `/mcp` routes (pending 6).
- **Exit gates**: M04, M06 (catalog half); FR-009, FR-054 in practice.

### Slice 07 — Qualification and release decision

- **Scope**: disposable-VM end to end (spec § Disposable-VM, amended steps 1–13); real-client owner
  tests (research.md §7); arm64; failure injection; malicious input/SSRF/headers/Origin; public vs
  private exposure; docs/claims flip only on a shipped verdict.
- **Exit gates**: M09, M10; SC-001, SC-008, SC-011, SC-012 on a real host; FR-042 *(added
  2026-12-17, traceability fix)*.

## Interfaces slices 03 and 04 must agree before either merges

1. **Auth adapter API** — the ext_authz HTTP contract (request headers forwarded, response codes,
   body fields mapped to CEL metadata, failure mode). PROPOSED:
   [contracts/auth-adapter-extauthz.md](./contracts/auth-adapter-extauthz.md). Open: whether the
   adapter returns only `profile` (gateway CEL carries the profile → target/tool map, reload
   dependent) or also the granted target set (reload independent) — the latter is untested in the
   PoC.
2. **Gateway config generation** — the renderer's input type (desired targets, profiles, front
   CIDR, socket paths) and the template. PROPOSED:
   [contracts/gateway-config.md](./contracts/gateway-config.md), derived from
   `poc/gateway/configs/hardened.yaml` and the `mcp-adapter` route of
   `poc/auth/config/agentgateway/config.tmpl.yaml`. *(2026-12-17: the template is now the file that
   passed `--validate-only` and served the combined PoC, with each key's v1.8.1 source location;
   still PROPOSED as an interface.)*
3. **Secret file layout** — paths, owners, modes, mounts for upstream credentials, adapter store and
   introspection credential. PROPOSED: [contracts/gateway-config.md § Secret files](./contracts/gateway-config.md#secret-file-layout).
   *(2026-12-17: measured — Decision 4's literal `0600`/`0700` Hola-owned modes are unreadable by
   the gateway; the owner decided on 2026-12-17 for the measured per-consumer-group layout B —
   `0440` files, `2750` directories, `root:<per-consumer group>`, `--group-add`, atomic writes — recorded in the contract
   (spec Owner Decisions Pending 9, closed).)*
4. **Attachment row** — the `AttachmentInput` fields and the `mcp` row's network/alias semantics,
   shared with slice 02. PROPOSED: [contracts/attachment-row.md](./contracts/attachment-row.md).

## Parallelization

- 02 is the critical path; 03 and 04 can each start design (not merge) against the PROPOSED
  contracts while 02 is in review.
- Expect merge conflicts in `deployment.ts` (02, 03, 04), `packages/shared/src/index.ts` (02, 04,
  05), `platform-attachments.ts` (02, 03), `compose-validate.ts` (02, 03), `middleware/auth.ts`
  (04, 05). Land 02's type additions first; 03/04 rebase onto them.
- 06's apps-side schema work can be drafted in parallel with 03/04 but must not merge before the
  hola server that honours `mcp@1` is released (cross-repo ordering; spec § Compatibility).

## Risks

| Risk | Effect | Mitigation |
|---|---|---|
| Gateway reaches every service on an enabled app's network (owner decision 2) | A gateway compromise or config bug reaches app databases | Config apps cannot influence; header strip; ISO-5 posture; negative reach gates; disclosed in ADR 0008 amendment |
| A rejected reload keeps a more permissive config (RELOAD-2) | Withdrawal silently not applied | validate-only before write; confirm `configReload`; barrier (FR-052) |
| Adapter on the request path | Availability coupling to Authentik for OAuth | Fail closed by design; Hola tokens verified locally; introspection cache ≤ 2 s |
| `Bearer hola_mcp_…` unproven | Hosted clients may have no fallback | Slice 04 gate; desk evidence only (F-A13). *(2026-12-17: the presentation is proven in the harness — TOK-PRESENT, TOK-REJECT, TOK-REVOKE in [poc/combined](./poc/combined/README.md); whether hosted clients can send it stays NOT RUN.)* |
| No real client proven | Claims cannot be made | Owner tests; docs say "not shipped" until 07 |
| Public exposure undecided | Hosted clients unusable | Owner decision pending 1; default private |
| ~~ADR 0008 / constitution 2.2.0 unratified~~ *(Closed 2026-12-17: ratified)* | MCP isolation rested on a Proposed model | Ratified (owner decision 3); the real-host validation of ADR 0008 is still outstanding; slice 02 carries its own Docker-gated proof |
| No native concurrency cap (CONC-1); crude streamed-call timeout (TIME-1/2) | One app can tie up the gateway | `localRateLimit`, `responseIdleTimeout`; owner decision pending 8 |
| Multi-replica stateful upstreams break (MULTI-1) | Intermittent failures | FR-054 contract rule |
| Default `prefixMode` renames tools; 64-char limits | Client breakage | `always`, short ids, warning (FR-055) |
| Address-pool or alias collisions | Silent misrouting (ISO-4) | Deployment-unique host, contract test. *(2026-12-17: an app-declared alias on an earlier-sorting network captured another deployment's target 100/100 — HOST-ALIAS-SPOOF; add reserved-name refusal and a pre-render ambiguity check; recommended host `mcp-<deploymentId>`. Owner decision 2026-12-17: address targets and platform services by endpoint IP or a verified-unique reserved name, inspect every endpoint's DNSNames, refuse `hostname:`/dotted/reserved names — FR-059–FR-061, SC-018, gate 12.)* |
| *(Added 2026-12-17)* Docker DNS TTL is 600 s and the gateway honours it | An adapter or upstream recreated on a new IP is unreachable for up to 10 min (DNS-NO-MAXTTL) | `config.dns.maxTtl` in the template (recovery 0.6–2.8 s measured) |
| *(Added 2026-12-17)* Header wildcards accepted by validation but ignored; `authorization` stripped on a `backendAuth` target deletes the gateway's credential | Identity headers leak, or upstream 401 | Exact-name lists; renderer rule; contract test against Traefik's/Authentik's actual header set (HDR-*) |
| Missing SBOM / unverified signature for the gateway image | Supply-chain record gap | Recorded; verify cosign where Sigstore is reachable (owner test 10) |

## Gates M01–M10

| Gate (owner brief) | Spec requirements | Owning slice | Status 2026-12-16 |
|---|---|---|---|
| M01 Pinned gateway + Authentik qualify the agreed client/protocol matrix; spec 002 revised | PoC gates 1–11; Clarifications | 01 | Partially met: infrastructure qualified (amd64, TS SDKs); real clients and arm64 NOT RUN (research.md §3.4) |
| M02 `mcp@1`, plural schema, upgrade compatibility, opt-in consent, no widening | FR-001–004, FR-048, SC-016 | 02 | Not started |
| M03 Real Docker: gateway reaches only declared endpoints; apps isolated from each other and from gateway admin; no host ports or shared network; app unaffected with gateway off; *(2026-12-17)* name-resolution hardening, spoofed `hostname:` refused and 100% of calls reach the genuine upstream | FR-044–046, FR-059–061, FR-032, SC-008, SC-012, SC-018 | 02 + 03 | PoC evidence only (ISO-1..6, ADMIN-2); not on Hola's reconciler. *(2026-12-17: plus combined PoC CIDR-NETAUTHZ, SOCKETS, HOST-* — two app networks, same service name; still not on Hola's reconciler)* |
| M04 One stable endpoint, two native apps, namespaced tools, duplicates and multiple installs safe | FR-010–011, FR-055, SC-001, SC-002 | 03 + 06 | PoC (AGG-1) with fixtures only |
| M05 OAuth real client PKCE + resource binding, named scoped token, revocation/expiry ≤ 10 s, deny guessed tool before upstream, no leaks | FR-020–027, FR-049, FR-050, FR-056, FR-057, SC-004, SC-009, SC-010, SC-013 | 04 | Harness PASS (E2E1/2, RV3/4, AUTHZ-1, GW6); real client NOT RUN. *(2026-12-17: plus combined PoC TOK-*, JWT-OK, OUT-* — `Bearer hola_mcp_…`, Authentik outage)* |
| M06 Least-privilege upstream identities or disclosed exceptions; bank/graph isolation; rotation; no passthrough; redacted audit | FR-027–031, FR-038, FR-053 | 04 + 06 | PoC (UPAUTH-1/2b, SECRET-1); pilot identities open (pending 4) |
| M07 Lifecycle incl. reload failure and stale clients; removal fail closed; healthy targets continue | FR-012–019, FR-047, FR-052, SC-003, SC-006, SC-007, SC-015, SC-017 | 03 | PoC (RELOAD-1/2, SESS-*, ERA-*, FAIL-1) |
| M08 UI/CLI/SDK/API parity, safe defaults, catalog support/status, diagnostics, backup/restore/revocation semantics | FR-034–036, FR-058 | 05 | Not started |
| M09 VM qualification incl. client interoperability, malicious input/SSRF/headers/Origin, resource bounds, failure injection, exposure modes | FR-042, SC-011 | 07 | Not started |
| M10 Docs, security model, launch claims accurate; owner decision; no publication until authorized | FR-043, docs claims | 05 + 07 | ADR amendments proposed in this change; claims unchanged ("not shipped") |

## Planning-handoff checklist (spec § Planning Handoff Notes)

| Spec handoff item | Where satisfied |
|---|---|
| Start with the PoC gates | research.md §3 (all run; open rows owned above) |
| Draft the ADR and schedule acceptance before implementation | ADR 0004 §14 and ADR 0008 `mcp` row (PROPOSED, this change); ratification before slice 02 merges |
| Constitution Check | above |
| Separate hola work from try-hola/apps work | slice 06 |
| Exact agentgateway version/digest; Authentik compatibility | research.md §1, Decisions 5 and 9 |
| Client compatibility matrix and pre-registration workflow | research.md §6–§7; operator workflow is slice 05 |
| MCP-token verifier integration without raw tokens in gateway config | Decision 1 (adapter); FR-050, FR-053 |
| Map every requirement and SC to tasks and tests | spec § Requirement Traceability; each slice's tasks |
| Call out spec amendments | spec § Clarifications |

## Project Structure

### Documentation (this feature)

```text
specs/002-mcp-aggregation/
├── spec.md                       # revised in place 2026-12-16
├── research.md                   # MCP Gateway 01 PoC report + decisions
├── plan.md                       # this file
├── contracts/                    # PROPOSED, not yet supported
│   ├── README.md
│   ├── mcp-contract.md
│   ├── mcp-manifest-block.md
│   ├── auth-adapter-extauthz.md
│   ├── gateway-config.md
│   └── attachment-row.md
├── checklists/requirements.md
└── poc/                          # PoC harnesses and evidence (gateway/, auth/)
```

Slice-owned artifacts (`data-model.md`, `quickstart.md`, `tasks.md`) are added by the slice that
plans them.

---

## Slice 02 detailed design (MCP Gateway 02)

**Branch**: `002-mcp-slice02-contract-consent` (off `main` `71eed4b`, after #731 and #732) |
**Date**: 2026-12-17 | **Gates**: M02, M03 (slice 02 half) | **Tasks**: [tasks.md](./tasks.md) |
**Artifacts**: [data-model.md](./data-model.md), [quickstart.md](./quickstart.md),
[contracts/mcp-contract.md](./contracts/mcp-contract.md),
[contracts/mcp-manifest-block.md](./contracts/mcp-manifest-block.md),
[contracts/attachment-row.md](./contracts/attachment-row.md) (each now records the slice 02 shape;
`gateway-config.md` and `auth-adapter-extauthz.md` stay PROPOSED for slices 03/04).

This section plans slice 02 only. It adds to the multi-slice plan above and changes none of it.
Spec answers taken for this slice: spec § Clarifications, Session 2026-12-17 (slice 02).

### Scope

**In**: the `mcp@1` table entry and its closed vocabulary; the plural block's shared reader,
publish-time coercer and finalize-time resolver; manifest agreement for an array of objects;
propagation catalog detail → draft → finalized manifest → release → deployment detail → promote /
rollback / revert; per-deployment enablement and per-endpoint consent as grant kind `mcp`
(history, delta, revert, locks); deterministic target identity; the endpoint address reader; the
`mcp` attachment row with legacy refusal and the provider switch; reserved gateway/adapter names;
the contract-rollup provider state and per-endpoint participation state; the
`McpAggregationService` interface with the slice 02 methods, Real and Mock; the Docker-gated
negative reach proof with a stand-in gateway; the try-hola/apps schema, validator, fixtures and
catalog-index checks as a separate PR.

**Out** (owned elsewhere, unchanged): the agentgateway container, pin, compose service,
renderer, `--validate-only`, reload confirmation and generation (03); target rendering from the
address reader (03); the auth adapter, profiles, MCP tokens, Authentik provisioning and upstream
credential files (04); new API routes, SDK/CLI/web surfaces including the wizard step (05); any
bundle declaring `mcp` (06). Slice 02 never starts a data-plane listener and publishes nothing.

### Technical context (slice 02 deltas)

| Item | Value |
|---|---|
| Language | TypeScript on Bun 1.3.14 (`packages/shared`, `packages/server`); try-hola/apps: Node ESM + ajv-cli (`bin/validate-manifest.mjs`), bash selftests |
| New dependencies | none |
| Storage | deployment record `deployments/<id>/metadata.json` gains `mcpEnabled`, `mcpConsents` (grant-state fields); finalized manifest and release gain `mcp` (+ resolved `mcpResolution`); no new store, no secret material anywhere |
| Settings | `HOLA_MCP_ENABLED` (provider switch, default off; env-only like `HOLA_APP_NETWORK_ISOLATION`), `HOLA_MCP_GATEWAY_CONTAINER` (default `hola-mcp-gateway`) |
| Testing | `bun --cwd packages/server test` (hermetic, Mock services; shared-package tests live under `packages/server/src/__tests__/shared`); `bun run --cwd packages/server manifest-agreement --schema <apps PR schema>`; Docker-gated `mcp-channel-isolation.it.ts` (stand-in gateway, `alpine:3.20`, `traefik/whoami:v1.11.0`); try-hola/apps `bin/validators.selftest.sh`, `bin/build-catalog.selftest.sh` |
| Constraints | localized edits in hot files (`deployment.ts`, `shared/src/index.ts`, `platform-attachments.ts`, `compose-validate.ts`); byte-identical compose for every app; no attach before consent; fail closed on every unreadable input |

### Constitution Check (slice 02, before and after design)

| Principle | Before | After design | Notes |
|---|---|---|---|
| I. Traefik default ingress | Pass, pending amendment | Pass, pending amendment | No route, no host port, no listener in this slice. The `mcp` row is a declared attachment like `routing`/`contract`; Principle I's "joins `hola`" text is the pending 2.2.0 amendment (owner decision pending 3) — **merge gate**, not a planning blocker |
| II. Remote catalog SSOT | Pass | Pass | `mcp` read only from the bundle manifest; catalog index carries no block; no built-in MCP app |
| III. Async lifecycle | Pass | Pass | create/promote/rollback/grants only record consent; attach/detach run in the reconciler and the lifecycle job |
| IV. Real/Mock | Pass | Pass | `McpAggregationService` Real + Mock in `simple-factory.ts`; `DockerService` Mock already models networks; Mock gains endpoint IPs |
| V. Generic primitives | Pass | Pass | one generic contract; no per-app branch; `consumes: mcp` and `provides: mcp@1` grant nothing |
| VI. Auth | Pass | Pass | untouched in this slice |
| VII. Quality gates | Pass | Pass | typecheck/lint/test/build; `*.it.ts` excluded from the default suite and Docker-gated |
| Constraint: ADR before cross-app capability | Pass | Pass | ADR 0004 §14 + ADR 0008 `mcp` row ratified 2026-12-17 (T068) |

No violation needs justification. Post-design re-check: unchanged.

### Decisions (research for this slice)

Each: decision · rationale · alternatives.

- **D02-1 Plural only; no singular normalization.** Evidence: try-hola/apps `origin/main`
  (`5048b18`): 33 bundle manifests and `catalog.json` carry no `mcp` key; the schema root is closed
  and has no `mcp`. · Nothing to stay compatible with; one shape halves the agreement surface. ·
  Normalize like `backup` (rejected: invents a second accepted shape nobody published).
- **D02-2 Invalid entries.** Shape faults dropped at coercion with a warning; resolution faults
  mark the endpoint `invalid` at finalize; consenting to an invalid endpoint is refused
  (`MCP_ENDPOINT_INVALID`). · Keeps the agreement's fail-open contract and FR-004 (an optional,
  default-off capability never blocks an ordinary install) while an explicit opt-in still fails
  clearly. · Fail finalize on any MCP fault (rejected: blocks installs for a feature the operator
  never asked for).
- **D02-3 Consent store: new `GrantRef.kind: 'mcp'` in the existing grant machinery, not a
  sibling store.** Fields `mcpEnabled` and `mcpConsents` join `GrantState`/`GRANT_STATE_FIELDS`,
  so `captureGrantState`, `parseGrantState` (exhaustive), `planGrantRevert`, `grantHistory`, the
  grant lock and the lifecycle lock cover them with no new plumbing. · FR-048 demands grant
  history and revert-with-other-grants; a sibling store would need a second history, a second
  revert path and a second lock discipline that could drift. · Sibling store (rejected for those
  reasons). Differences, all fail-closed: MCP `added` grants are not counted by
  `unansweredAdded`; any snapshot change is a widening; an MCP-only change re-applies by
  `reconcilePlatformAttachments`, never `queueAction(restart)`; disabling revokes all consents.
- **D02-4 Rollback prunes, never adds.** Rollback does not touch grants today; for MCP, under the
  grant lock inside rollback's lifecycle lock, consents whose endpoint the rollback target no
  longer declares with an equal snapshot are removed and recorded `dropped`. Enforcement is in
  any case a read-time intersection (consents ∩ active declaration), so a missed prune still fails
  closed. · "narrow/removal revoke" (brief) and no dormant consent revived by a later promote. ·
  Pin consent to `releaseId` equality (rejected: every rollback would silently disable MCP).
- **D02-5 Install-time path parameters (pending 5, bounded form).** `{name}` whole-segment
  placeholders (≤ 2) bound via `params` to a non-secret `defaultEnv` key, value grammar
  `^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}$`, resolved at finalize; consent snapshots the concrete
  path. · The brief directs "concrete install-time path segment parameters, allowlisted bounded
  encoded values"; unreserved-only values need no escaping. · One endpoint per bank (left to
  slice 06 as an alternative a bundle may still choose); free substitution (rejected).
- **D02-6 Path grammar is canonical by construction** (spec § Field semantics): no `%` at all,
  so encoded traversal and ambiguous escaping cannot be expressed; no empty, `.` or `..`
  segment; no `:`/`@`/`?`/`#`/`\`/space/control. The apps schema pattern is the server's regex
  source verbatim (agreement `pattern-mismatch` otherwise).
- **D02-7 Addressing by endpoint IP.** `readMcpEndpointAddress` inspects the deployment's default
  network and requires exactly one container with the deployment's compose project, the declared
  service and `sh.hola.deployment = <id>`, reading its IPv4 address there; zero → `not-running`,
  more than one → `multi-replica` (FR-054). No alias is injected, so `materializeCompose` is
  untouched and every app's compose is byte-identical (FR-004, SC-012 e). · FR-059's preferred
  form; a name needs two guards to stay honest, an address needs none. · Hola-injected alias
  `mcp-<deploymentId>` (PoC recommendation; superseded by the 2026-12-17 owner decision's
  preference for addresses). Slice 03 renders from this reader and re-reads on recreate.
- **D02-8 Reserved names.** `hola-mcp-gateway` and `hola-mcp-auth` join `PLATFORM_HOLA_ALIASES`
  (already under the reserved `hola-` prefix for compose validation since #732; the explicit
  entries are what the reconciler's runtime refusal set reads), and `containers.mcp` joins
  `managed()`. Nothing else needs reserving because no MCP name is ever resolved on an app network.
- **D02-9 Attach only while a consented service runs.** `DesiredAttachment` gains optional
  `whenServicesRunning`; `reconcileDeployment` (which already lists the network's endpoints for
  the refusal pass) drops an `mcp` row none of whose services has a running endpoint. Input is
  `mcpServices: string[]` on `AttachmentInput`, non-empty only when the provider is enabled,
  isolation is `enforce`, the deployment is enabled, and ≥ 1 consent matches the active release.
- **D02-10 Provider switch and states.** `resolveMcpProvider()` reads `HOLA_MCP_ENABLED`
  (unset/`false` → off; unrecognised → off with a warning; fail closed like
  `resolveIsolationMode`). Provider state vocabulary (brief): `available` (supported here, provider
  not enabled — the default), `enabled` (on; slice 03 refines it to `healthy`/`degraded` from the
  gateway), `healthy`, `degraded`, `denied` (host refuses: `legacy-isolation`). Per-endpoint
  participation: `declared`, `invalid`, `pending-consent`, `consented`, `active`, `degraded`,
  `denied` (reason: `legacy-isolation`, `provider-disabled`, `attachment-refused`,
  `not-running`, `multi-replica`). `active`/`degraded` come only from slice 03's observation.
- **D02-11 Deterministic target identity.** `mcpTargetId(deploymentId, endpointId)` = first 10
  chars of lowercase base32 (RFC 4648 alphabet mapped to `[a-z2-7]`) of
  SHA-256(`deploymentId` + `\0` + `endpointId`), extended to 12 on a host-wide collision with a
  different pair; persisted on the consent so it never changes (FR-055 derivation; slice 03 owns
  rendering and the 64-char warning).
- **D02-12 Manifest agreement for an array of objects.** The evaluator learns `items`,
  `properties`, `required`, `additionalProperties: false`, `patternProperties`, `maxProperties`,
  `minItems`, `maxItems`, `minimum`, `maximum` and `oneOf` (exactly one), still reporting any other keyword as `unsupported-schema`.
  A block-level `FieldContract` for `mcp` probes whole blocks over a fixed `defaultEnv` base; rules
  JSON Schema cannot express (unique `id`, `secretEnv` → `isSecret` entry, `params` → non-secret
  entry, placeholders ↔ `params` keys) are listed once as `appsValidatorRules` the contract mirrors
  from `bin/validate-manifest.mjs`, documented in `docs/MANIFEST_AGREEMENT.md`. A second check
  asserts the apps `acceptableContractRef` enum contains `mcp@1` and `appProvidedContractRef` does
  not.
- **D02-13 Cross-repo sequencing.** The apps PR (schema, validator, selftests, docs) is opened
  with the hola PR, its head commit is the hermetic fixture (`APPS_FIXTURE_REF`), and it merges
  only after the hola release that honours `mcp@1` ships; no bundle declares `mcp` in this slice,
  and the validator refuses a bundle declaring `mcp` without `minHolaVersion` ≥ that release
  (`bin/build-catalog.sh` already moves floored versions to `gatedVersions`). Until the apps PR
  merges, the non-required `Manifest agreement` workflow against apps `main` reports
  `missing-in-schema` for `mcp`; it is run by dispatch against the apps PR ref as merge evidence.
- **D02-14 No sidecar.** The combined PoC proved confinement without one (config confinement,
  front-CIDR rule, unix-socket admin, negative reach). Slice 02 proves the network half with a
  stand-in; if slice 03's real-gateway run shows reach beyond the rendered targets, a sidecar is
  re-opened there as an ADR 0008 change.
- **D02-15 Export and backup.** Consent records hold names and numbers only (`secretEnv` is a
  key, never a value), so the deployment record keeps travelling in platform backups and restore
  unchanged; a restored deployment keeps its consents but attaches only after the reconciler
  re-reads its address (a restore onto a new host starts with the provider disabled, D02-10).

### Design by flow

1. **Catalog / publish** — `coerceManifestMcp(manifest.mcp, defaultEnv, logger, ctx)` in new
   `packages/server/src/services/core/manifest-mcp.ts` (beside `manifest-backup.ts`), called in
   `catalog.ts` after `coerceAccepts` (`catalog.ts:799-803`); returns well-formed entries or
   `undefined`, one warning per drop. If `accepts` holds `mcp@1` but no entry survives, the ref is
   kept and the deployment reports `declared` with no endpoints (reported, never repaired); a
   block without `accepts` stays reported by `findUndeclaredAcceptorBlocks` (unchanged).
2. **Draft → finalize** — `mcp` is threaded like `push`/`restore` through
   `GetCatalogAppVersionDetailResponse`, `Draft`, `getDraftDefaults`, `canonicalSpec` and
   `FinalizedManifest` (`draft.ts:64-148,713-762,902-903,1188-1212,1301-1320`, Mock
   `draft.ts:1515-1530`) and stays outside the PATCH allowlist (read-only). Finalize runs
   `resolveMcpEndpoints(endpoints, compose, appEnv)` (pure, server) and stores `mcpResolution`
   (per endpoint: `ok` + concrete path, or `invalid` + reason) on the finalized manifest; it is in
   `canonicalSpec`, so the checksum covers it.
3. **Create** — `CreateDeploymentFromDraftRequest.mcpConsents?: string[]`. With entries: refused
   under `legacy` (`MCP_LEGACY_ISOLATION`), for an undeclared id (`GRANT_NOT_DECLARED`), for an
   invalid endpoint (`MCP_ENDPOINT_INVALID`), before anything is staged; otherwise the record is
   written with `mcpEnabled: true` and one consent per id (history `consented`). Without:
   nothing, MCP stays off (existing installs never enabled).
4. **Lifecycle job** — no compose change. After `compose up`, the existing
   `reconcilePlatformAttachments` derives `mcpServices` (`platformTarget`,
   `deployment.ts:3576-3605`); `detachPlatformAttachments` before every `compose down` already
   covers every `managed()` container.
5. **Promote** — `TargetDeclaration` gains `accepts`, `mcp`, `mcpResolution`; `computeGrantDelta`
   adds MCP refs (`carried` on equal snapshot, `added` when new or changed, `removed` when gone or
   now invalid); `applyUpgradeGrants` writes them; `PromoteDeploymentRequest.mcpConsents` answers
   them optionally; `unansweredAdded` ignores `kind: 'mcp'`. Recorded in `recordUpgradeGrants`
   under the grant lock inside the lifecycle lock (`deployment.ts:2485-2545`), so the revert
   snapshot covers it.
6. **Rollback** — D02-4 prune inside `rollback` (`deployment.ts:3267`): a record change only; rollback still only enqueues its job, whose post-`up` reconcile applies the attachments.
7. **Revert of an unstarted promote** — unchanged code path; MCP fields ride `GrantState`.
8. **Grant / revoke / disable on a running deployment** — `AddDeploymentGrantsRequest.mcpConsents`
   in `addGrantsLocked`; `revokeGrantLocked` accepts `mcp:<endpointId>`; `disableMcp` (service
   method, `mcp:*` revoke) clears both fields; each commits through a new
   `commitMcpGrantChange` that persists and schedules a reconciler pass the request does not await (no restart; no Docker call in the handler, constitution III). The existing
   routes `POST /api/deployments/:id/grants` and `DELETE …/grants/:grantId` thread
   `mcpConsents`; `requireGrantCapability` gates them (admin-only, spec 012 FR-038).
9. **Legacy isolation / provider off** — `platformTarget` returns no target under `legacy`
   already; `mcpServices` is empty when the provider is off; participation status names the
   reason. Switching to `legacy` leaves consents recorded and inert.
10. **Startup / periodic** — `startNetworkIsolation` (`deployment.ts:9406-9424`) and the 60 s pass
    re-derive everything; `reconcileAll` detaches the gateway from unclaimed networks (orphans).
11. **Rollup** — `buildContractRollup` gains `platformProvider` for `mcp@1` (from
    `McpAggregationService.providerStatus()`) and per-acceptor `mcp` participation states.

### Files (anchors verified at `71eed4b`)

| File | Change |
|---|---|
| `packages/shared/src/contracts.ts:146-217` | `mcp@1` entry; `MCP_CONTRACT_REF`; `mcpEndpoints()` pure reader (after `backupParticipations`, `:410`); path/id/param regexes exported for the agreement |
| `packages/shared/src/index.ts` | `AppMcpEndpoint`, `McpEndpointResolution`, `McpEndpointConsent`, `McpParticipationState`, `McpProviderState`; `mcp`/`mcpResolution` on `GetCatalogAppVersionDetailResponse` (`:1551`), `Draft` (`:1949`); `GrantRef.kind` `+ 'mcp'` (`:1914`); `mcpEnabled`/`mcpConsents` on `EnhancedDeploymentDetail` (`:2896`); `mcpConsents` on `AddDeploymentGrantsRequest` (`:1034`), `CreateDeploymentFromDraftRequest` (`:3269`), `PromoteDeploymentRequest` (`:3333`); `platformProvider` on `ContractRollup` (`:3210`); `mcp` on `ContractParticipant` (`:3183`) |
| `packages/shared/src/compose-validate.ts:81-97` | `hola-mcp-gateway`, `hola-mcp-auth` in `PLATFORM_HOLA_ALIASES` |
| `packages/server/src/services/core/manifest-mcp.ts` (new) | `coerceManifestMcp`, `resolveMcpEndpoints`, `mcpSnapshot`, `sameMcpSnapshot` |
| `packages/server/src/services/core/mcp-identity.ts` (new) | `mcpTargetId`, `readMcpEndpointAddress` |
| `packages/server/src/services/core/mcp-aggregation.ts` (new) | `McpAggregationService` (slice 02 methods), `RealMcpAggregationService`, `MockMcpAggregationService`, `resolveMcpProvider` |
| `packages/server/src/services/core/catalog.ts:787-855` | call the coercer, return `mcp` |
| `packages/server/src/services/core/draft.ts` (`:64-148`, `:713-762`, `:902`, `:1188-1212`, `:1301-1320`, `:1515-1530`) | thread `mcp`; resolve and store `mcpResolution` at finalize |
| `packages/server/src/services/core/grant-lifecycle.ts` (`:42-100`, `:110-118`, `:142-192`, `:208-217`, `:253`, `:287-323`) | MCP in delta/apply/state/parse |
| `packages/server/src/services/core/deployment.ts` (`:1978-2165` create, `:2436-2600` promote, `:2607`/`:4573` declaration, `:2619-2760` grants, `:2764` commit, `:2897-2912` rollup, `:3267` rollback, `:3576-3660` attachments) | localized edits listed per flow above |
| `packages/server/src/services/core/platform-attachments.ts` (`:57-66`, `:100-110`, `:112`, `:114-148`, `:206-212`, `:277-321`) | `mcp` container + reason, `mcpServices` input, `whenServicesRunning`, managed set |
| `packages/server/src/services/core/docker.ts:395-430` (+ Mock `:1504`) | `ipv4Address` and `deploymentLabel` on `NetworkEndpoint` |
| `packages/server/src/services/simple-factory.ts:72,124,166` | register `mcp` Real/Mock |
| `packages/server/src/server.ts:1489-1495,1675-1780,1798-1820` | thread `mcpConsents` through existing create/promote/grant routes only |
| `packages/server/src/services/core/manifest-contract.ts:89-193`, `docs/MANIFEST_AGREEMENT.md`, `__tests__/fixtures/apps-manifest.schema.json`, `__tests__/catalog/manifest-agreement.test.ts:20` | array-of-objects support, `mcp` contract entry, contract-ref enum check, fixture refresh |
| `packages/server/src/__tests__/integration/mcp-channel-isolation.it.ts` (new) + `package.json` `test:integration` | Docker-gated negative reach with a stand-in gateway |
| `docs/adr/0008-app-network-isolation.md` (PROPOSED amendment text) | align the host bullet with addressing by IP before ratification |

Unchanged on purpose: `compose-network.ts` (no alias), `routing.ts`, `packages/compose/docker-compose.yml`, `platform-images.ts`.

### Test strategy

Hermetic (default suite, Mock services): shared reader and coercer tables (every valid/invalid
field, singular object, unknown keys, duplicate ids, path attack corpus, param grammar); finalize
resolution (service absent, `deploy.replicas`/`scale` > 1, `network_mode`, not on default network,
`secretEnv` not secret / empty, param value bad); propagation catalog → draft → finalize →
release → promote → rollback; grant delta/apply/revert/parse with MCP; create/promote/addGrants/
revoke/disable refusals (`MCP_LEGACY_ISOLATION`, `MCP_ENDPOINT_INVALID`, `GRANT_NOT_DECLARED`) and
history; `desiredAttachments` row table (provider off, legacy, disabled, pending-consent, consented,
service not running); reconciler refusal for an app naming itself `hola-mcp-gateway` in any case or
with a trailing dot; target-id determinism and collision extension; byte-identical materialized
compose with and without `mcp`; rollup states; agreement against the apps PR fixture; no secret
value in any persisted record, API payload or log line (redaction test over a known value).

Docker-gated (`mcp-channel-isolation.it.ts`, real daemon, real reconciler, stand-in gateway on a
stand-in `hola`): two enabled apps whose MCP services share the service name and one disabled app;
asserts SC-012 (a), (b) for a stand-in admin listener bound to the stand-in `hola` side only, (d)
via the address reader, (e) and (f), plus: no host ports; no shared network; the gateway endpoint
exists only on enabled networks; disable / revoke / `legacy` / uninstall / failed install leave
no gateway endpoint and no stale consent; an app aliasing `hola-mcp-gateway` is refused and the
gateway detached; app A cannot reach app B via the gateway's addresses. SC-012 (c) (front-CIDR on
a real gateway) and SC-018's gateway-call half are slice 03's, recorded NOT RUN here.

### Merge gates (slice 02)

1. Owner ratification of ADR 0008 and constitution 2.2.0 (spec 012) and of ADR 0004 §14 + the ADR
   0008 `mcp` row (owner decision pending 3). Does not block implementation.
2. Full CI green (`typecheck`, `lint`, `test`, `build`, docs check); the Docker-gated suite run on a
   daemon with its output recorded (NOT RUN is reported as NOT RUN, never as passed).
3. try-hola/apps PR opened, green, and held until the hola release that honours `mcp@1`.

### OPEN for the owner (designed around, not decided here)

- **Channel width.** The brief asks for an "isolated channel attachment for only selected Compose
  service(s)"; owner decision 2 (and ADR 0008's PROPOSED row) attaches the gateway to the whole
  default network and confines by configuration. Slice 02 follows decision 2 and proves the
  network half. Narrowing to the selected service only would need a per-deployment channel network
  Hola injects into compose (or a sidecar) — an ADR 0008 change; blast radius: compose
  materialization, `hola-network-names.ts`, byte-identical render, every app with MCP.
- **Apps-schema merge order** (D02-13). Merging the apps schema before the hola release (inert
  until a bundle declares `mcp`, which the floor rule blocks) would keep the scheduled agreement
  run green; the plan follows the stated order and accepts a red non-required scheduled run.
