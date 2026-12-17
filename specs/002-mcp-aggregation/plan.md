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
| I. Traefik is the default ingress; second path platform-owned and opt-in | **Pass, with a pending amendment** | Client traffic enters only through Traefik (core route, file provider, no host port). The gateway joins app networks by declared attachment, which matches shipped code and ADR 0008 (Proposed) but not the current Principle I text ("joining the app's ingress service to the external `hola` network"); constitution 2.2.0 (spec 012) is drafted, not applied — owner decision pending 3. |
| II. Remote catalog SSOT | Pass | `mcp` declarations ship in try-hola/apps bundles (slice 06); the server holds no app-specific MCP logic. |
| III. Async deploy lifecycle | Pass | Attach/detach, config apply and target removal run inside lifecycle jobs or the reconciler; create/promote only record consent. |
| IV. Real/Mock pairs | Pass | `McpAggregationService`, the adapter-store writer and the Authentik MCP provisioning each get Real + Mock; `DockerService` already has Mock connect/disconnect. |
| V. Generic cross-app primitives / least privilege | Pass | `mcp@1` is a generic contract; per-endpoint consent; profiles default deny. Proposed ADR 0004 §14 in this change. |
| VI. Auth platform-agnostic, default-on | Pass, watch item | The MCP provider is provisioned through `ProvisionerService` with a platform-agnostic method; Authentik-specific objects (scope mapping, expression policy) stay inside the Authentik implementation. `HOLA_AUTH_MODE=none` keeps MCP unavailable unless explicit dev/test auth is configured (US3 AS5). |
| VII. Quality gates | Pass | typecheck, lint, test, build per slice; integration tests Docker-gated. |
| Constraint: cross-app capability needs an ADR first | **Pending** | ADR 0004 §14 and ADR 0008 `mcp` row appended as PROPOSED in this change; ratify before slice 02 code merges (owner decision pending 3). |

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
| ADR 0008 / constitution 2.2.0 unratified | MCP isolation rests on a Proposed model | Owner decision pending 3; slice 02 carries its own Docker-gated proof |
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
