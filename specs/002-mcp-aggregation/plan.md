# Implementation Plan: Aggregated MCP Endpoint (multi-slice)

**Branch**: `002-mcp-aggregation` (MCP Gateway 01 on `002-mcp-gateway-poc`) | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification `specs/002-mcp-aggregation/spec.md`, revised in place 2026-12-16;
PoC report and decisions in [research.md](./research.md); PROPOSED contracts in
[contracts/](./contracts/README.md).

**Note**: This is a multi-slice plan, not a single-PR plan. MCP Gateway 01 (this change) is
research and specification only. Slices 02–07 each plan their own tasks against this file and
the spec, in this directory; none creates a competing spec. ~~Nothing here is implemented.~~
*(2026-12-27: slices 02–06 are implemented and merged; slice 07 qualifies them.)*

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
in the `json-record-store.ts` / `contract-tokens.ts` pattern *(2026-12-17, slices 03/04 design:
the location pattern only — the MCP stores read **fail closed**, unlike those two, which fail open
by design; see D04-5)*; generated runtime under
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

*(2026-12-17, slices 03/04 design: the anchors above are from MCP Gateway 01; the verified anchors
at `fa7edcd` and the hunk-by-hunk split between the shared foundation, slice 03 and slice 04 are in
[§ File ownership](#file-ownership-slices-03-and-04). The auth adapter runs from the server image
— no new image or package — and upstream credential files are written by slice 04's
`McpUpstreamCredentials`, called from slice 03's apply.)*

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
- *(2026-12-17, design pass.)* Detailed design: [§ Slice 03 detailed design](#slice-03-detailed-design-mcp-gateway-03);
  tasks: [tasks-slice03.md](./tasks-slice03.md). Exit gates there add FR-059/FR-060 (rendering by
  address, the gateway-call half of SC-018) and SC-012 (c); SC-002's warning half is
  slice 05 (owner decision 2026-12-17): operator-requested listing with the operator's own profile.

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
- *(2026-12-17, design pass.)* Detailed design: [§ Slice 04 detailed design](#slice-04-detailed-design-mcp-gateway-04);
  tasks: [tasks-slice04.md](./tasks-slice04.md). Pending 2 is decided (nothing until granted), so
  there are no default bindings; OAuth principals get a profile only by explicit per-user binding.

### Slice 05 — Operator experience

- **Scope**: API routes + SDK types (status, reconcile, enable/consent, profiles, tokens); CLI
  (`hola mcp status|enable|disable|reconcile`, `target`, `profile`, `token` — names fit existing
  conventions); web (system MCP card, deployment MCP section, install/upgrade consent step,
  profiles and tokens with safe one-time display, client setup instructions with the client id
  and exact callback URIs); `/api/contracts` rollup; capability rows in `getRequiredCapability`;
  docs and claims (`mcp-shipped` rule stays until slice 07's verdict).
  *(2026-12-17, owner decision on Pending 10: also the operator-requested tool listing, made with
  the requesting operator's own bound profile, which feeds the FR-055 64-character warning and the
  all-tools new-tool review.)*
- **Files**: `server.ts:1797-1824,2108`; `middleware/auth.ts:215-280`; `packages/sdk/src/index.ts`;
  `packages/cli/src/commands/`; `packages/web/src/`; `docs/extending.md:96-103`,
  `docs/quickstart.md:91`, `docs/architecture-diagram.md:78`, `README.md:98-99`,
  `docs/launch/CLAIMS.md`, `packages/release/src/docs/check.ts:257-262,334-335`.
- **Exit gates**: M08; FR-029, FR-034–036, FR-058 surfaces.
- *(2026-12-18, design pass.)* Detailed design: [§ Slice 05 detailed design](#slice-05-detailed-design-mcp-gateway-05);
  tasks: [tasks-slice05.md](./tasks-slice05.md); contracts: [mcp-control-api.md](./contracts/mcp-control-api.md),
  [mcp-cli.md](./contracts/mcp-cli.md). Pending 7 decided by the owner (exact tool list by
  default). Gates: M08 and M10's slice 05 half; FR-014 (restore surface), FR-025, FR-029,
  FR-034–036, FR-038, FR-049 (surfaces), FR-055 and SC-002 (warning half), FR-058, SC-010
  (surfaces). The file anchors above were re-verified at `3f7d982`; the slice section names the
  current ones.

### Slice 06 — Catalog pilot (try-hola/apps)

- **Scope**: apps `schemas/manifest.schema.json` + `bin/validate-manifest.mjs` learn `mcp@1`
  (service exists, `secretEnv` is an `isSecret` `defaultEnv`, single replica); Omnigraph and
  Hindsight bundles with `accepts: ["mcp@1"]`, `minHolaVersion`, least-privilege upstream
  identities or a disclosed exception (pending 4), internal Host allow-list (Omnigraph's
  `OMNIGRAPH_MCP_ALLOWED_HOSTS`), bank paths (pending 5), and a decision on their existing public
  `/mcp` routes (pending 6).
- **Exit gates**: M04, M06 (catalog half); FR-009, FR-054 in practice.
- *(2026-12-20, design pass.)* Detailed design: [§ Slice 06 detailed design](#slice-06-detailed-design-mcp-gateway-06);
  tasks: [tasks-slice06.md](./tasks-slice06.md); contract: [pilot-bundles.md](./contracts/pilot-bundles.md).
  Pending 4 and 6 decided by the owner (dedicated Omnigraph actor; gateway-only by default);
  Hindsight included with disclosure. Two new open platform questions: OPEN-1 (the Host the gateway
  sends an upstream) and OPEN-2 (how an upgrade keeps the direct route). Nothing is published.

### Slice 07 — Qualification and release decision

- **Scope**: disposable-VM end to end (spec § Disposable-VM, amended steps 1–13); real-client owner
  tests (research.md §7); arm64; failure injection; malicious input/SSRF/headers/Origin; public vs
  private exposure; docs/claims flip only on a shipped verdict.
- **Exit gates**: M09, M10; SC-001, SC-008, SC-011, SC-012 on a real host; FR-042 *(added
  2026-12-17, traceability fix)*.
- *(2026-12-27, design pass.)* Detailed design: [§ Slice 07 detailed design](#slice-07-detailed-design-mcp-gateway-07);
  tasks: [tasks-slice07.md](./tasks-slice07.md); acceptance R1–R28. Real-host rows run through a new
  `bin/vm-qualify --phase mcp` on the owner's test bench; real clients, public exposure and arm64 are
  owner-gated. Four owner decisions are OPEN: Pending 8 (concurrency bound), 13 (#747), 14 (#661/#740)
  and 15 (the release decision).
- *(2026-12-30)* The real-host qualification passed: `cli-v0.11.0-rc.23`, harness `d9170eb`, 29 of 29
  ([run record](./qualification/runs/real-host-rc23-d9170eb.md)). The four decisions are recorded in the
  qualification record; real clients, public exposure and arm64 are still NOT RUN.

## Interfaces slices 03 and 04 must agree before either merges

*(AGREED 2026-12-17 by the joint slice 03/04 design pass. Each item below keeps its original
text; the dated note under it is the agreement both slices now build to. The types and file
paths are fixed in the [shared foundation](#shared-foundation-for-slices-03-and-04), which lands
first.)*

1. **Auth adapter API** — the ext_authz HTTP contract (request headers forwarded, response codes,
   body fields mapped to CEL metadata, failure mode). ~~PROPOSED~~ **AGREED 2026-12-17**:
   [contracts/auth-adapter-extauthz.md](./contracts/auth-adapter-extauthz.md). Open: whether the
   adapter returns only `profile` (gateway CEL carries the profile → target/tool map, reload
   dependent) or also the granted target set (reload independent) — the latter is untested in the
   PoC.
   - **Decided 2026-12-17: only `{profile, principal}`.** The gateway configuration carries the
     profile → target map (a Hola-generated target `condition` on `extauthz.profile`) and the tool
     map (`mcpAuthorization`). Reload independence — the reason the alternative existed — comes from
     the adapter-side **profile barrier** instead: before any narrowing candidate is written, the
     affected profiles are marked `barred` in the adapter store, and the adapter answers
     `503 withdrawal-pending` for them on its next request (same re-read path as TOK-REVOKE, 14 ms).
     Weighed against FR-026's ≤ 10 s bound: with the barrier the bound is set by the adapter's
     re-read (milliseconds, measured) and holds even when the reload is rejected (RELOAD-2, where a
     reload-dependent design fails outright); OAuth revocation is bounded by the 2 s introspection
     cache (RV3 ≈ 2.1 s). The granted-target-set alternative was rejected because it is unproven
     (the PoC never fed an ext_authz list into a target condition), it would split one policy
     across the adapter and the gateway, and it would still need the barrier for tool-level
     narrowing. Two real-gateway gates remain NOT RUN and are slice 03 tasks: the target condition
     on `extauthz.profile` (COND-EXTAUTHZ; COND-1 used `apiKey.profile`) and the `mcp.tool.target`
     CEL variable (CEL-TARGET).
2. **Gateway config generation** — the renderer's input type (desired targets, profiles, front
   CIDR, socket paths) and the template. ~~PROPOSED~~ **AGREED 2026-12-17**:
   [contracts/gateway-config.md](./contracts/gateway-config.md), derived from
   `poc/gateway/configs/hardened.yaml` and the `mcp-adapter` route of
   `poc/auth/config/agentgateway/config.tmpl.yaml`. *(2026-12-17: the template is now the file that
   passed `--validate-only` and served the combined PoC, with each key's v1.8.1 source location;
   still PROPOSED as an interface.)*
   - **Agreed 2026-12-17:** input type `McpRenderInput` in
     `packages/server/src/services/core/mcp/types.ts` (foundation T101), renderer
     `renderGatewayConfig` in `services/core/mcp/render.ts` (slice 03); rendering rules 1–9 and the
     bootstrap document in the contract; `McpRenderProfile[]` is produced by slice 04's
     `McpAccessService.renderProfiles()` through the foundation interface `McpProfileSource`.
3. **Secret file layout** — paths, owners, modes, mounts for upstream credentials, adapter store and
   introspection credential. ~~PROPOSED~~ **AGREED 2026-12-17**: [contracts/gateway-config.md § Secret files](./contracts/gateway-config.md#secret-file-layout).
   *(2026-12-17: measured — Decision 4's literal `0600`/`0700` Hola-owned modes are unreadable by
   the gateway; the owner decided on 2026-12-17 for the measured per-consumer-group layout B —
   `0440` files, `2750` directories, `root:<per-consumer group>`, `--group-add`, atomic writes — recorded in the contract
   (spec Owner Decisions Pending 9, closed).)*
   - **Agreed 2026-12-17:** five named volumes with fixed names (`hola-mcp-gateway`,
     `hola-mcp-secrets`, `hola-mcp-adapter`, `hola-mcp-usage`, `hola-mcp-sockets`) mounted by the
     server under `/data/runtime/mcp/` and by each consumer read-only at fixed paths; gids 64990
     (`hola-mcp-gw`) and 64991 (`hola-mcp-auth`); one writer primitive, `McpFileStore.writeGroupFile`
     (foundation T104); the adapter's files and types in [contracts/adapter-store.md](./contracts/adapter-store.md).
4. **Attachment row** — the `AttachmentInput` fields and the `mcp` row's network/alias semantics,
   shared with slice 02. ~~PROPOSED~~ **AGREED 2026-12-17**: [contracts/attachment-row.md](./contracts/attachment-row.md).
   - **Agreed 2026-12-17:** the row as slice 02 shipped it (#736) is unchanged; slice 03 adds only
     ordering — startup and periodic passes go through the per-deployment chain (#737 item 4) — and
     renders targets from `readMcpEndpointAddress` read fresh at each render, never from a cached
     observation or a service name (#737 item 1). Slice 04 does not touch it.

## Parallelization

- 02 is the critical path; 03 and 04 can each start design (not merge) against the PROPOSED
  contracts while 02 is in review.
- Expect merge conflicts in `deployment.ts` (02, 03, 04), `packages/shared/src/index.ts` (02, 04,
  05), `platform-attachments.ts` (02, 03), `compose-validate.ts` (02, 03), `middleware/auth.ts`
  (04, 05). Land 02's type additions first; 03/04 rebase onto them.
- *(2026-12-17, slices 03/04 design.)* The predicted conflicts are designed out: a **shared
  foundation** (tasks-slice03.md T100–T117) lands first and owns every hunk both slices would
  otherwise touch — the `packages/shared/src/index.ts` MCP types, `simple-factory.ts`, the
  `RealDeploymentService` constructor, the compose volumes/env/init service — and each remaining
  hunk in a hot file is assigned to exactly one slice
  ([§ File ownership](#file-ownership-slices-03-and-04)). `middleware/auth.ts` is touched by neither
  (slice 05 adds the routes).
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

| Gate (owner brief) | Spec requirements | Owning slice | Status (2026-12-16; a dated cell is current) |
|---|---|---|---|
| M01 Pinned gateway + Authentik qualify the agreed client/protocol matrix; spec 002 revised | PoC gates 1–11; Clarifications | 01 | Partially met: infrastructure qualified (amd64, TS SDKs); real clients and arm64 NOT RUN (research.md §3.4) |
| M02 `mcp@1`, plural schema, upgrade compatibility, opt-in consent, no widening | FR-001–004, FR-048, SC-016 | 02 | Met hermetically (slice 02); real host met (slice 07 R17). *(2026-12-30)* |
| M03 Real Docker: gateway reaches only declared endpoints; apps isolated from each other and from gateway admin; no host ports or shared network; app unaffected with gateway off; *(2026-12-17)* name-resolution hardening, spoofed `hostname:` refused and 100% of calls reach the genuine upstream | FR-044–046, FR-059–061, FR-032, SC-008, SC-012, SC-018 | 02 + 03 | Met in Docker on Hola's reconciler (slice 07); real host met (R16, R21). *(2026-12-30)* |
| M04 One stable endpoint, two native apps, namespaced tools, duplicates and multiple installs safe | FR-010–011, FR-055, SC-001, SC-002 | 03 + 06 | Met in Docker with fixtures and both pilot apps; real host met (R6, R7). *(2026-12-30)* |
| M05 OAuth real client PKCE + resource binding, named scoped token, revocation/expiry ≤ 10 s, deny guessed tool before upstream, no leaks | FR-020–027, FR-049, FR-050, FR-056, FR-057, SC-004, SC-009, SC-010, SC-013 | 04 | Met with the harness and real Authentik in Docker; harness met on a real host (R8, R12); real client NOT RUN (R9). *(2026-12-30)* |
| M06 Least-privilege upstream identities or disclosed exceptions; bank/graph isolation; rotation; no passthrough; redacted audit | FR-027–031, FR-038, FR-053 | 04 + 06 | Met in Docker; real host met (R23); tool-call audit not built (#762). *(2026-12-30)* |
| M07 Lifecycle incl. reload failure and stale clients; removal fail closed; healthy targets continue | FR-012–019, FR-047, FR-052, SC-003, SC-006, SC-007, SC-015, SC-017 | 03 | Met in Docker; real host met (R18, R19). *(2026-12-30)* |
| M08 UI/CLI/SDK/API parity, safe defaults, catalog support/status, diagnostics, backup/restore/revocation semantics | FR-034–036, FR-058 | 05 | Met (slice 05, #764). *(2026-12-27)* |
| M09 VM qualification incl. client interoperability, malicious input/SSRF/headers/Origin, resource bounds, failure injection, exposure modes | FR-042, SC-011 | 07 | Partially met: the real-host `mcp` phase is QUALIFIED on rc.23 ([run record](./qualification/runs/real-host-rc23-d9170eb.md)); real clients, public exposure and arm64 NOT RUN. *(2026-12-30)* |
| M10 Docs, security model, launch claims accurate; owner decision; no publication until authorized | FR-043, docs claims | 05 + 07 | Docs and claims accurate, owner decisions recorded (slice 07); nothing published. *(2026-12-27)* |

*Reconciled 2026-12-27 (slice 07 design; the Status column above is the 2026-12-16 snapshot and its
dated notes):* **M02** shipped in slice 02 (#736); hermetic coverage in tasks.md. **M03** Docker
evidence on a real daemon (slices 02/03, #739 comment; #779 route under enforced isolation, #785);
real host and the isolation round trip NOT RUN (R16). **M04** both pilot apps and two instances of each
behind one real gateway in Docker (slice 06 P5/P6); real host NOT RUN (R7). **M05** harness and Docker
PASS with real Authentik (slices 04/05, `mcp-oauth.it.ts`); real clients NOT RUN (R9). **M06** pilot
identities decided and measured in Docker (slice 06 P3, P4, P12); real host NOT RUN (R23). **M07**
Docker suites (slice 03, #745, #759, #794); real host NOT RUN (R18). **M08** shipped in slice 05 (#764)
and #763; the Authentik half O12 passed on the Docker lane. **M09** not started (slice 07). **M10**
docs set shipped as "not shipped"; launch claims HC-026 and HC-027 are stale (corrected by T870); the
verdict is Pending 15.

## Planning-handoff checklist (spec § Planning Handoff Notes)

| Spec handoff item | Where satisfied |
|---|---|
| Start with the PoC gates | research.md §3 (all run; open rows owned above) |
| Draft the ADR and schedule acceptance before implementation | ADR 0004 §14 and ADR 0008 `mcp` row (PROPOSED, this change); ratification before slice 02 merges |
| Constitution Check | above |
| Separate hola work from try-hola/apps work | slice 06 |
| Exact agentgateway version/digest; Authentik compatibility | research.md §1, Decisions 5 and 9 |
| Client compatibility matrix and pre-registration workflow | research.md §6–§7; operator workflow is slice 05 (*2026-12-18:* `GET /api/mcp/client-setup`, `docs/mcp-clients.md`, plan.md § Slice 05 D05-15, Q5) |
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
│   ├── gateway-config.md         # AGREED 2026-12-17 (slices 03/04)
│   ├── adapter-store.md          # new 2026-12-17, AGREED
│   ├── mcp-access-service.md     # new 2026-12-17, AGREED
│   ├── mcp-control-api.md        # new 2026-12-18, PROPOSED (slice 05)
│   ├── mcp-cli.md                # new 2026-12-18, PROPOSED (slice 05)
│   ├── pilot-bundles.md          # new 2026-12-20, PROPOSED (slice 06)
│   └── attachment-row.md
├── data-model.md, quickstart.md  # slice 02, extended 2026-12-17 for slices 03/04
├── tasks.md                      # slice 02
├── tasks-slice03.md              # 2026-12-17: shared foundation (T100–T117) + slice 03
├── tasks-slice04.md              # 2026-12-17: slice 04 + joint acceptance (T300–T312)
├── tasks-slice05.md              # 2026-12-18: slice 05 (T500+), acceptance O1–O14
├── tasks-slice06.md              # 2026-12-20: slice 06 (T700+), acceptance P1–P17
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

---

## Shared foundation for slices 03 and 04

**Branch**: `002-mcp-slice03-04-design` (design only; implementation branches are cut by the
implementers) | **Date**: 2026-12-17 | **Tasks**: [tasks-slice03.md](./tasks-slice03.md) T100–T117
(the foundation phase) | **Lands**: first, as its own pull request, before either slice's code.

Slices 03 and 04 are built in parallel. Everything both of them would otherwise edit — the cross-
slice types, the composition point, the file writer, the compose volumes — is in this foundation,
which lands first and which both slices build on. It is fully implemented code, not stubs: every
piece it ships has a Real and a Mock and its own tests. The only deliberately empty pieces are the
two **wiring hooks** (`wireGatewayParts`, `wireAccessParts`): until a slice replaces its hook, its
slot in `McpRuntime` stays absent and `McpRuntime.status()` reports `not-built` for it (slice 03's
provider rollup surfaces that as `degraded: not-built` when enabled) — nothing is served, no route
is emitted (fail closed, reported, never silent). The slice that lands
second makes both slots required and removes `not-built` (T246). *(Done 2026-12-18 with the joint suite: both slots are always built, a disabled runtime starts nothing, and the route rule no longer has `slots-not-built`.)*

### Contents (anchors verified at `fa7edcd`)

| File | Hunk / content | Used by |
|---|---|---|
| `packages/shared/src/index.ts:487-490` (one hunk, directly after `McpProviderState`) | `McpProviderState.reason` gains `'not-built' \| 'gateway-absent' \| 'adapter-absent' \| 'validate-failed' \| 'apply-unconfirmed' \| 'stopped-fail-closed' \| 'gateway-stopped' (2026-12-18, #745) \| 'access-store-unavailable'`; new `McpGatewayStatus`, `McpTargetStatus`, `McpToolScope`, `McpProfileGrant`, `McpProfile`, `McpTokenMetadata`, `McpTokenCreated`, `McpSubjectBinding` ([contracts/mcp-access-service.md](./contracts/mcp-access-service.md)) | 03, 04, 05 |
| `packages/server/src/services/core/mcp/types.ts` (new) | constants (uids 65532/65533, gids 64990/64991, ports 3000/9001, volume names, server-side paths, container-name resolvers `resolveMcpAuthContainer`); `McpRenderInput` + parts; `McpAdapterStoreV1`, `McpAdapterConfigV1`, `McpAdapterUsageV1`; grammars (`MCP_PROFILE_ID`, `MCP_TOKEN`, `MCP_TOOL_NAME`); interfaces `McpProfileSource`, `McpApplyTrigger`, `McpUpstreamCredentialWriter`, `McpAdapterStoreWriter`, `McpFileStore`, `McpGatewayControl`, `McpAccessControl`, `McpRuntime` | 03, 04 |
| `packages/server/src/services/core/mcp/adapter-codec.ts` (new, pure) | canonical serialize / strict parse of the three adapter files ([contracts/adapter-store.md](./contracts/adapter-store.md)) | 03 (writer), 04 (adapter reader) |
| `packages/server/src/services/core/mcp/files.ts` (new) | `RealMcpFileStore`: `ensureGroupDir(dir, gid, 0o2750)`, `writeGroupFile(path, bytes, gid, 0o440)` (temp in the same directory, `fchown`+`fchmod` on the open temp, `fsync`, `rename`), `writePrivateFile(path, bytes)` (`0600 root`), `read` (text, `undefined` when absent, a throw otherwise: the writer's `load()` and slice 04's fail-closed `access.json` read go through it), `remove`, `list` (a directory's special bits are set with the system `chmod`, because Bun's `fs.chmod` masks the mode to `0o777`: measured on 1.3.14); `MockMcpFileStore` (records owner, mode and the order of renames) | 03, 04 |
| `packages/server/src/services/core/mcp/adapter-store-writer.ts` (new) | `RealMcpAdapterStoreWriter` / `MockMcpAdapterStoreWriter` per the contract's writer protocol (mutex, `revision`, `setAccess`, `raiseBarrier`, `lowerBarrier`, `barAll`) | 03 (barrier), 04 (access sections) |
| `packages/server/src/services/core/mcp/platform-address.ts` (new) | `readPlatformAddress(docker, { network: 'hola', container, project: 'hola', service })` → `{ ok: true, ip } \| { ok: false, reason }`, exactly one running endpoint with that container name, Compose project and service, IPv4 present; anything else fails closed. Uses the existing `networkEndpoints` (`docker.ts:218`) | 03 (adapter IP, FR-059), 04 (Authentik IP for `config.json`) |
| `packages/server/src/services/core/mcp/runtime.ts` (new) | `createMcpRuntime(deps)` / `createMockMcpRuntime()`: builds files, adapter-store writer, calls `wireGatewayParts(rt, deps)` then `wireAccessParts(rt, deps)`; `McpRuntime.start()` runs `writer.load()` → `gateway?.beginBoot()` → `access?.start(loaded)` → `gateway?.start()` ([adapter-store.md § Writer protocol](./contracts/adapter-store.md#writer-protocol-mcpadapterstorewriter-foundation)); `status()` reports `not-built` for an absent slot; besides `gateway` and `access` the runtime carries a `credentials` slot (slice 04's `McpUpstreamCredentialWriter`, which slice 03's apply calls; absent → a bearer target is not rendered) and `bindDeployments(d)` / `deployments()` (the deployment service is built FROM the runtime, so it is bound afterwards by slice 03's `startNetworkIsolation` hunk and read by slice 04 for consents); `start()` runs once per server lifetime | 03, 04 |
| `packages/server/src/services/core/mcp/runtime-gateway.ts`, `runtime-access.ts` (new) | the two wiring hooks, empty in the foundation; **owned afterwards by slice 03 and slice 04 respectively** | 03 / 04 |
| `packages/server/src/services/simple-factory.ts:74-75`, `:128`, `:170-171`, `:266-268` | `Services.mcpRuntime`; Mock in the test branch; `createMcpRuntime` in the development and production branches, passed to `RealDeploymentService` | all |
| `packages/server/src/services/core/deployment.ts:3754-3763` (constructor) | accepts `mcpRuntime?: McpRuntime` after `mcp`; stores it; nothing else in `deployment.ts` is foundation's | 03 |
| `packages/compose/docker-compose.yml:230-234` (server `volumes:`), `:411-416` (`volumes:`), server `environment:` block, new `mcp-init` service after `traefik-init` (`:25-31`) | the five named volumes with explicit `name:`; the server's five mounts under `/data/runtime/mcp/`; env passthrough `HOLA_MCP_ENABLED`, `HOLA_MCP_DOMAIN`, `HOLA_MCP_EXPOSURE`, `HOLA_MCP_PRIVATE_SOURCES`, `HOLA_MCP_RATE_LIMIT_PER_MINUTE`, `HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS`, `HOLA_MCP_GATEWAY_CONTAINER`, `HOLA_MCP_AUTH_CONTAINER`; `mcp-init` (profile `mcp`, `traefik:v3.5.6`, root, one-shot) that sets the owners/modes of the five volumes and writes the bootstrap gateway config when none exists | 03, 04 |
| `packages/compose/.env.example` | the MCP keys, commented, default off and private | 05 documents them |

Foundation tests (hermetic): codec round-trip and byte-identical canonical output; parser
rejects unknown versions and malformed entries; `writeGroupFile` sets gid and mode on the temp
before the rename and never leaves a temp behind on failure (run on a temp dir with the test
process's own gid; root-only `chown` to 64990/64991 is proven in the Docker-gated suites);
writer serialization, `revision` monotonicity, bars kept across `setAccess`; platform-address
reader table; runtime `not-built` status; compose structure (volumes named, mounts present,
`mcp-init` profile `mcp`, the gateway and adapter volumes never mount `hola-data`).

### File ownership (slices 03 and 04)

Hot files, hunk by hunk. "F" = foundation. A slice
edits only its own rows; anything not listed below is owned by the one slice that creates it.

| File | F | Slice 03 | Slice 04 |
|---|---|---|---|
| `packages/shared/src/index.ts` | `:487-490` MCP types (only hunk) | — | — |
| `simple-factory.ts` | `:74-75`, `:128`, `:170-171`, `:266-268` (only hunks) | — | — |
| `server.ts` | — | — | `:2765-2782` `initializePlatformAuth`: a separately guarded block beside the LDAP outpost one, `mcpRuntime.access?.ensureOAuth()` |
| `deployment.ts` | `:3754-3763` constructor | `:1350` `takenMcpTargets` + ledger; `:1403-1420` `buildMcpConsents` re-mint; `:2728` `allocateMcpTargetId` re-mint; `:3129` rollup provider state; `:3418` `performDelete` retire ids; after `:3876` new `mcpDesiredTargets()`; `:3902-3921` `scheduleMcpReconcile` → `requestApply`; `:3945-3970` include + `requestApply`; `:3985-3995` `detachPlatformAttachments` withdraw first; `:3997-4004` `allPlatformTargets` → per-id chain; `:9782-9798` `startNetworkIsolation` chain + `mcpRuntime.start()` | — (reads deployments only through public `DeploymentService` methods) |
| `packages/compose/docker-compose.yml` | volumes, server mounts, server env, `mcp-init` | new `mcp-gateway` service block after `contracts` (`:288`) | new `mcp-auth` service block after `authentik-ldap` (`:409`) |
| `platform-attachments.ts` | — | `:409-445` `reconcileAll` → `detachUnclaimed`; `:362-372` absent gateway reported, not an error | — |
| `routing.ts` | — | `:166-173` `reservedCoreHosts`; new `mcpRouteFromEnv`, `renderMcpRouteConfig`, `emitMcpRoute` (Real `:665+`, Mock `:842+`) | — |
| `docker.ts` | — | `DockerService` `:125-249` + Real + Mock: `networkSubnets`, `runEphemeral`, `stopContainer`, `startContainer` | — |
| `provisioner.ts` | — | — | interface `:126-160`; Real after `:921`; Mock `:1888+`; None `:2018+` |
| `mcp-identity.ts`, `mcp-aggregation.ts` | — | re-mint salt and retired set; provider/participation from gateway status | — |
| `platform-images.ts`, `.github/dependabot.yml` | — | agentgateway pin | — |
| `packages/server/package.json` `test:integration` | — | adds `mcp-gateway.it.ts` | adds `mcp-adapter.it.ts`, `mcp-oauth.it.ts` |
| `compose-validate.ts`, `middleware/auth.ts`, `grant-lifecycle.ts` | `compose-validate.ts`: `hola-mcp-init`, `mcp-init`, `mcp-gateway`, `mcp-auth` added to `PLATFORM_HOLA_ALIASES` (the derived reserved-list test requires every compose container name and service key; the two service keys are pre-reserved so neither slice edits the list) | — | — (otherwise unchanged; reserved names shipped in slice 02; routes are slice 05) |

The joint suite `integration/mcp-gateway-auth.it.ts` and its `test:integration` entry belong to
whichever slice lands **second** (T300–T312 in tasks-slice04.md, mirrored by a pointer in
tasks-slice03.md).

---

## Slice 03 detailed design (MCP Gateway 03)

**Branch**: implementation branch cut from `main` after the foundation merges | **Date**:
2026-12-17 | **Gates**: M03 (with 02), M04 (with 06), M07 | **Tasks**:
[tasks-slice03.md](./tasks-slice03.md) | **Artifacts**: [contracts/gateway-config.md](./contracts/gateway-config.md)
(AGREED), [contracts/adapter-store.md](./contracts/adapter-store.md) (barrier half),
[data-model.md § Slices 03 and 04](./data-model.md#slices-03-and-04), [quickstart.md § Slices 03 and 04](./quickstart.md#slices-03-and-04).

Spec answers taken: spec § Clarifications, Session 2026-12-17 (slice 03).

### Scope

**In**: the `mcp-gateway` compose service, pin file and dependabot entry; the pure renderer and
bootstrap document; `RealMcpGatewayService`/`MockMcpGatewayService` (desired set, apply protocol,
barrier, generations, status, route emission); the target-id ledger and re-mint (#737 item 3); the
per-deployment ordering of startup and periodic passes (#737 item 4); rendering from fresh
addresses (#737 item 1); lifecycle hooks; the MCP core route with private-by-default exposure;
the MVP resource bound (pending 8 recorded, not decided); status and provider/participation
states; the Docker-gated real-gateway suite.

**Out**: the adapter, Authentik, profiles, tokens, bindings and upstream credential files
(slice 04 — slice 03 consumes them through `McpProfileSource`, `McpAdapterStoreWriter` and
`McpUpstreamCredentialWriter`); HTTP routes, CLI, SDK, web, docs and claims (05); bundles (06);
the VM run and release verdict (07). Tailscale exposure of the MCP route: not supported (D03-14).

### Technical context (slice 03 deltas)

| Item | Value |
|---|---|
| New dependencies | none (YAML via the existing `yaml` package; unix-socket HTTP via Bun `fetch({ unix })`) |
| New image | `ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695`, pin file `packages/server/platform-images/agentgateway/Dockerfile` |
| Storage | `config/mcp/gateway-state.json` (`0600`: desired/applied generation, applied hash; 2026-12-18, #745: `stoppedForSafety` while the gateway is stopped for safety; *corrected 2026-12-18, #751: the last error is held in memory only, not in this file*), `config/mcp/target-ledger.json` (`0600`: current and retired target ids); runtime files per contract |
| Settings | `HOLA_MCP_DOMAIN`, `HOLA_MCP_EXPOSURE` (`private` default \| `public`), `HOLA_MCP_PRIVATE_SOURCES`, `HOLA_MCP_RATE_LIMIT_PER_MINUTE` (600; 1–6000), `HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS` (120; 10–3600); existing `HOLA_MCP_ENABLED`, `HOLA_MCP_GATEWAY_CONTAINER` |
| Testing | hermetic under `packages/server/src/__tests__/mcp/`, `deployments/`, `routing/`; Docker-gated `integration/mcp-gateway.it.ts` (real agentgateway, fixture ext_authz and fixture upstreams from `__tests__/fixtures/mcp/`, real reconciler) |
| Constraints | localized hunks per § File ownership; FR-037: no gateway state ever blocks `/readyz`, an app lifecycle job or an app route |

### Constitution Check (slice 03, before and after design)

| Principle | Before | After design | Notes |
|---|---|---|---|
| I. Traefik default ingress | Pass | Pass | One file-provider core route; no host port; the gateway's other listeners are unix sockets. No new path bypasses Traefik |
| II. Remote catalog SSOT | Pass | Pass | Nothing per app; targets come from consented manifests |
| III. Async lifecycle | Pass | Pass | Applies run in the gateway service's single-flight loop, triggered by lifecycle jobs and the reconciler; request handlers never call Docker |
| IV. Real/Mock | Pass | Pass | `McpGatewayService`, `RoutingService.emitMcpRoute`, `DockerService` additions each Real + Mock |
| V. Generic primitives | Pass | Pass | No per-app branch |
| VI. Auth | Pass | Pass | Slice 03 never authenticates; every route decision is the adapter's (slice 04) |
| VII. Quality gates | Pass | Pass | `*.it.ts` Docker-gated and listed in `test:integration` |

### Decisions

- **D03-1 Gateway service.** Compose service `mcp-gateway` (container `hola-mcp-gateway`), profile
  `mcp`, pinned image, `user: "65532:65532"`, `group_add: ["64990"]`, `read_only`, `cap_drop: [ALL]`,
  `no-new-privileges`, `pids_limit: 512`, `mem_limit: 512m` (the combined PoC's posture,
  `checks.mjs:136`), command `-f /etc/agentgateway/config.yaml`, mounts per the contract, network
  `hola` only (app networks by attachment), no `ports:`, `depends_on: mcp-init`. The image ref is
  written twice (compose and pin file); a hermetic test parses the pin file with the strict
  `platform-images.ts` rules and asserts equality. · Mirrors the Tailscale pin pattern. · Image ref
  from env only (rejected: an unpinned override path).
- **D03-2 Renderer.** Pure `renderGatewayConfig(McpRenderInput)` per the contract's rules 1–9,
  emitting the routes form; grammar assertions make injection impossible; golden tests. ·
  Contract-agreed. · String templating of the PoC file (rejected: no type checks on inputs).
- **D03-3 Apply protocol.** Exactly the contract's steps 1–8: candidate `.candidate-<gen>.yaml`;
  `--validate-only` through a new `DockerService.runEphemeral` (`docker run --rm --network none
  --user 65532:65532 --group-add 64990 --read-only --cap-drop ALL --security-opt no-new-privileges
  -v hola-mcp-gateway:/etc/agentgateway:ro -v hola-mcp-secrets:/run/secrets/hola-mcp:ro <pin> -f
  … --validate-only`); barrier; rename; confirm over the admin socket (`GET /api/runtime`
  `configReload.synchronized && lastError == null`, plus `hola-mcp-g<gen>` in `GET /config_dump`)
  within 5 s; single-flight loop with coalescing (`requestApply(reason)` sets a dirty flag the
  running loop re-checks, the pattern of `scheduleMcpReconcile`, `deployment.ts:3902-3921`);
  unconfirmed → backoff 1 s → 60 s. An identical render (same sha256 as applied) is not
  re-applied. · FR-052; RELOAD-2. · Trusting readiness (rejected: stays 200 on a rejected config).
- **D03-4 Barrier.** `narrowedProfiles(appliedMap, candidateMap)` (pure) over
  profile → {targetId → tool scope}; non-empty → `raiseBarrier(affected, gen)` before the rename;
  `lowerBarrier(gen)` after confirmation. First apply of a server lifetime: `barAll(gen)`.
  Store write fails → apply anyway; unconfirmed in 5 s → `stopContainer(hola-mcp-gateway)`,
  status `stopped-fail-closed`; the next candidate that validates is written, then
  `startContainer`, then confirmed. *(2026-12-18, owner decision on #745: the stop is recorded as
  `stoppedForSafety` in `gateway-state.json` before it is attempted; a restarted Hola that finds it
  recovers by the same path and clears it on confirmation; a stop with no record is an operator's
  and is reported `gateway-stopped`, never undone.)* · Interface 1 decision. · Detach-only barrier (rejected: does
  not cover grant or tool narrowing, which change no attachment).
- **D03-5 Desired set (#737 item 1).** `RealDeploymentService.mcpDesiredTargets()` (slice 03 hunk
  after `deployment.ts:3876`) yields, per consent that `consentedMcpServices` would admit and whose
  deployment is not excluded: `readMcpEndpointAddress` **read now** (never a cached observation,
  never a service name), mapped `ok` → rendered, `not-running` → `pending`, `multi-replica` →
  `degraded`, `unreadable` → `degraded`; for `bearer`, the slice 04 credential writer's verdict
  (`credential-unavailable` → not rendered). Snapshot port/path come from the consent. · FR-032,
  FR-059. · Render from the observation map (rejected: a cache the issue forbids).
- **D03-6 Lifecycle hooks.** (a) `detachPlatformAttachments` (`deployment.ts:3985`), the one choke
  point before every `compose down` (stop/delete `:9389`, rollback `:9505`, teardown `:4158`,
  removal `:10493`), first calls `gateway.withdrawDeployment(id)`: exclude the deployment, apply,
  wait for confirmation up to 10 s; on timeout the barrier is already up and teardown proceeds (FR-037).
  (b) `reconcilePlatformAttachmentsNow` (`:3945`) re-includes the deployment and calls
  `requestApply('attachment')` after every pass, so deploy/start/restart/rollback (`:9465`,
  `:9604`) add targets after `compose up` and the attachment. (c) `scheduleMcpReconcile` grant
  changes reach the gateway through (b). (d) `performDelete` (`:3418`) retires the deployment's ids.
  (e) `startNetworkIsolation` (`:9782`) calls `mcpRuntime.start()` after the first chained pass.
  Exclusion is in memory: after a crash the deployment's containers are either down (address
  `not-running`, not rendered) or up (rendered) — both correct.
- **D03-7 Periodic and startup passes (#737 item 4).** `allPlatformTargets` + `reconcileAll` are
  replaced by `reconcileEveryDeployment()`: for each id, `reconcilePlatformAttachments(id)` (the
  chain, `:3936`), which computes the target when the chained pass starts; then
  `platformAttachments.detachUnclaimed(claimedNetworks)` with claims read after those passes.
  `start(interval, …)` takes that function. The serialization of whole passes (`this.running`) is
  kept. · Spec Clarifications Q2. · Epoch counter per deployment (rejected: the chain already
  orders every pass).
- **D03-8 Target-id ledger and re-mint (#737 item 3).** `config/mcp/target-ledger.json`
  `{version: 1, current: {targetId → {deploymentId, endpointId, service, state: 'consented' |
  'reserved'}}, retired: {targetId → {retiredAt, reason}}}`. `mcpTargetId` gains the `service`
  salt and a retired set: candidates are SHA-256 over `deploymentId \0 endpointId`, then with
  `\0 service`, then with `\0 service \0 n` (10 chars, then 12), taking the first neither current for
  another pair nor retired. Re-mint on a changed `service` in `buildMcpConsents` (`:1403-1420`) and
  in the upgrade path (`allocateMcpTargetId`, `:2728`); the old id is retired with reason
  `service-changed`. Revoke → `reserved`; endpoint dropped by a release → retired; delete →
  retired. Existing consents (slice 02) seed the ledger on first start. · Prompt 03 "no reuse of
  deleted target ID". · Keep the id (rejected: a narrow tool grant would silently follow a
  different program).
  *(Amended 2026-12-20, #746.)* "Delete → retired" means positive evidence of deletion only: the
  delete path's `retireDeployment`, or a later gateway pass that lists the `deployments` directory
  successfully and finds no entry for the deployment (which covers a delete that ran while the
  ledger was unavailable). A deployment that is merely missing from the loaded map — the directory
  listing failed, or its record did not rehydrate — keeps its ledger entries untouched
  (`McpTargetLedger.sync(consents, known, deleted)`); it is still served nothing, so this fails
  closed without permanently re-keying its targets.
- **D03-9 Core route and exposure.** Separate file `runtime/traefik/mcp.yml` written by
  `RoutingService.emitMcpRoute(route | undefined)` (absent → file removed), so the per-app and core
  writers never clobber it. Router `Host(<domain>) && (Path(\`/mcp\`) ||
  Path(\`/.well-known/oauth-protected-resource/mcp\`))`, `websecure`, existing TLS block, service
  `http://hola-mcp-gateway:3000`, middleware `ipAllowList.sourceRange` = private ranges unless
  `HOLA_MCP_EXPOSURE=public`; no forward-auth, no basicAuth. Emitted only when the provider is
  enabled, the domain is set, the gateway and adapter containers exist, and both runtime slots are
  built; public is refused under `HOLA_AUTH_MODE=none`. `reservedCoreHosts` adds `HOLA_MCP_DOMAIN`.
  Traefik reaches the gateway by its reserved container name, which the attachment refusal pass
  already refuses on every app network (D02-8, FR-060) — the same addressing as every other core
  route; addressing all core routes by IP is #734 item 1.
  *(Amended 2026-12-21, #779: the service URL is the gateway's own IPv4 on `hola`
  (`readGatewayUrl`, re-read every reconcile pass; unreadable → withheld `gateway-absent`), not the
  name. Under enforce the gateway (row `mcp`) and Traefik (row `routing`) share each consenting,
  routed app's network, Docker answers the name from that network (`app-*` sorts before `hola`),
  and the connection then leaves from Traefik's app-network address, which the D03-10 front rule
  refuses (502). The front rule is unchanged: it still admits `hola` only.)*
- **D03-10 Front CIDR and adapter address.** `frontCidrs` = the IPv4 subnets of `hola` from a new
  `DockerService.networkSubnets('hola')`; empty → no render, status `degraded: front-cidr-unreadable`.
  `adapter.ip` from the foundation's `readPlatformAddress`; failure → no render (the running config
  stays; the next pass retries). Known limit: an app that joins `hola` through its own compose
  (#667) is inside the CIDR; it still needs a credential, and the reconciler cannot attach anything
  to it.
- **D03-11 Resource bound (pending 8, not decided).** `localRateLimit` and `responseIdleTimeout`
  from bounded settings; no retry policy; status `concurrencyBound: none`.
- **D03-12 Status.** `McpGatewayStatus` (foundation type): state, reason, desired/applied
  generation, last good generation and time, sanitized last error (validator stderr's last line,
  max 500 chars, run through `redactKnownSecrets` with the current upstream secrets), barrier
  (profile count, since), route (`emitted` \| `withheld` + reason), limits, `concurrencyBound`,
  `toolNames: 'not-observed'`, per-target `McpTargetStatus`. `providerStatus()` and participation
  `active`/`degraded` derive from it; nothing reads it on `/readyz`.
- **D03-13 Failure isolation.** `failOpen` (FAILC-1); a missing gateway container is reported
  (`gateway-absent`) and the `mcp` row is skipped without an error line per pass; app attachments,
  routes and jobs are unaffected (SC-012 f, FR-037). *(2026-12-18, #751: as built, the unconfirmed
  apply path reports a missing container as `apply-unconfirmed`; slice 05 (D05-18) makes it
  `gateway-absent` as written here.)*
- **D03-14 Tailscale.** Not supported for the MCP route: no platform-service tailnet path is
  qualified (prompt 03). Status says so if `HOLA_MCP_EXPOSURE` names anything else.
- **D03-15 Tool-name warning.** Pure `longToolNames(targetId, names)` and the status field ship;
  the input is the operator-requested listing (Owner Decisions Pending 10, DECIDED 2026-12-17; built in slice 05),
  so until then the field reads `not-observed` and SC-002's warning half is not passed (slice 05).
- **D03-16 Protocol surface.** `statefulMode: stateless`, `prefixMode: always`, legacy `initialize`
  served; no notification; per-request authorization (FR-047). Method scope is slice 04's rule set,
  verified jointly (DENY-METHODS).

### Design by flow

1. **Boot** — `warmUp` → `startNetworkIsolation` → `reconcileEveryDeployment()` → `mcpRuntime.start()`
   → `writer.load()` → `gateway.beginBoot()` (ledger load/seed, `barAll(g)`) → `access?.start()`
   (restore detection, projection) → `gateway.start()`: render, validate, write, confirm, lower,
   emit or withhold the route, then the retry timer.
2. **Install / start / restart / rollback** — job: `compose up` → `reconcilePlatformAttachments`
   (attach) → include → `requestApply('attachment')` → target rendered from the address read now.
3. **Grant / revoke / disable** (slice 02 paths) — record → `scheduleMcpReconcile` → chained
   attachment pass → `requestApply` → narrowing ⇒ barrier → write → confirm → lower → detach (by the
   same pass, if the row is no longer desired).
4. **Profile / grant / token change** (slice 04) — access → store projection → `requestApply('access')`.
5. **Stop / delete / teardown** — `detachPlatformAttachments` → `withdrawDeployment` (exclude, apply,
   ≤ 10 s) → detach → `compose down`; delete retires ids and deletes credential files after confirm.
6. **Upgrade with a changed service** — re-consent mints a new id; old id retired; grants of it
   `stale`; render drops the old target (narrowing ⇒ barrier).
7. **Rejected reload** — validate passes but reload fails: unconfirmed → `degraded:
   apply-unconfirmed`, barrier stays, retries back off; a later fixing generation lowers it.
8. **Periodic** — every 60 s: `reconcileEveryDeployment()` then `requestApply('periodic')`.

### Files (anchors verified at `fa7edcd`)

| File | Change |
|---|---|
| `packages/server/src/services/core/mcp/render.ts` (new) | renderer, bootstrap, `narrowedProfiles`, `longToolNames`, grammar assertions |
| `packages/server/src/services/core/mcp/gateway.ts` (new) | `McpGatewayService` + Real + Mock: `beginBoot`, `start`, `stop`, `requestApply`, `withdrawDeployment`, `include`, `status` |
| `packages/server/src/services/core/mcp/settings.ts` (new) | bounded parsing of `HOLA_MCP_DOMAIN`, `HOLA_MCP_EXPOSURE`, `HOLA_MCP_PRIVATE_SOURCES`, `HOLA_MCP_RATE_LIMIT_PER_MINUTE`, `HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS`; an out-of-range or unknown value withholds the route with a named reason (never a silent default) |
| `packages/server/src/services/core/mcp/admin-client.ts` (new) | unix-socket client: `runtime()`, `configDump()` |
| `packages/server/src/services/core/mcp/target-ledger.ts` (new) | ledger load/seed/mint/reserve/retire (`0600`, atomic, fail closed: an unreadable ledger blocks new consents with `MCP_TARGET_LEDGER_UNAVAILABLE`) |
| `packages/server/src/services/core/mcp/runtime-gateway.ts` | `wireGatewayParts`: construct `RealMcpGatewayService` |
| `packages/server/src/services/core/mcp-identity.ts:41-58` | `mcpTargetId(deploymentId, endpointId, taken, opts?: { service?: string; retired?: Set<string> })` |
| `packages/server/src/services/core/mcp-aggregation.ts:57-189` | provider/participation from `McpGatewayStatus` |
| `packages/server/src/services/core/platform-attachments.ts:362-372`, `:409-455` | `detachUnclaimed`; absent gateway reported |
| `packages/server/src/services/core/deployment.ts` | hunks per § File ownership |
| `packages/server/src/services/core/routing.ts:166-173`, `:226`, `:665+`, `:842+` | MCP route file, reserved host, `emitMcpRoute` |
| `packages/server/src/services/core/docker.ts:125-249` (+ Real, Mock) | `networkSubnets`, `runEphemeral`, `stopContainer`, `startContainer` |
| `packages/server/src/services/core/platform-images.ts:23-45`, `packages/server/platform-images/agentgateway/Dockerfile` (new), `.github/dependabot.yml:71-80` | pin |
| `packages/compose/docker-compose.yml` after `:288` | `mcp-gateway` service |
| `packages/server/src/__tests__/integration/mcp-gateway.it.ts` (new) + `package.json` `test:integration` | real-gateway suite |

### Test strategy

Hermetic (default suite, Mock services): renderer golden files and the never-generated list; strip
lists (route 27, target 26, no `authorization` beside `backendAuth`); condition and rule text for
`all` and `tools`; grammar refusals; bootstrap equals the compose inline text; `narrowedProfiles`
table; apply protocol on Mocks (validate failure leaves the file, barrier before rename on
narrowing only, confirmation lowers, unconfirmed keeps it and backs off, store failure +
unconfirmed stops the gateway, coalescing, identical render skipped, generation persisted, boot
bars all); desired-set mapping for each address verdict and credential verdict; ledger
(re-mint on service change, retired never reissued, revoke reserves, seed from slice 02 consents,
unreadable ledger refuses); periodic ordering (a revoke during a pass ends detached); lifecycle
order (withdraw before detach before `compose down` on every path; include after up; ≤ 10 s
bound never blocks the job); route file (paths, private ranges, public opt-in, refused under
`none`, withheld reasons, reserved host); pin equality; compose posture (no `ports`, no socket,
no `hola-data`, read-only, `cap_drop`, uid).

Docker-gated (`mcp-gateway.it.ts`, real daemon, real agentgateway at the pinned digest, real
reconciler and gateway service, a test-only ext_authz fixture that maps a header to a profile —
**no auth claim is made from this file**): validate-only refusal before write (SC-015 first half);
forced rejected reload detected, status degraded (RELOAD-2); confirmation by marker; add/remove
visible ≤ 10 s on the next discovery request (SC-003); two installs of one fixture app, colliding
tool names, distinct prefixes (SC-002 naming half, M04 with fixtures); one failing upstream, healthy
calls continue (SC-006); data-plane call from an app container refused with a valid fixture
credential (SC-012 c); sockets not reachable (SC-012 b); spoofed alias on an earlier-sorting
network, 100% of calls reach the genuine upstream (SC-018 gateway half); address re-read after a
recreate; exact-name header strip; COND-EXTAUTHZ and CEL-TARGET probes; bootstrap validates;
gateway stopped → apps deploy and serve (SC-012 f); delete generated state + restart → identical
config bytes and ids (SC-007); no host ports.

### Merge gates (slice 03)

1. Foundation merged; full CI green (`typecheck`, `lint`, `test`, `build`, docs/launch/ledger/
   decision checks).
2. `mcp-gateway.it.ts` run on a Docker daemon with its output recorded; every row NOT RUN is
   reported NOT RUN (never as passed).
3. If slice 03 lands second: the joint suite (§ Joint acceptance) passes in the same pull request.
4. No external route: until both slots are built and the joint suite has passed, the route stays
   withheld by construction (D03-9) and docs keep the "not shipped" claim (`mcp-shipped`).

### OPEN for the owner (designed around, not decided here)

- **Owner Decisions Pending 8** (concurrency bound): slice 03 ships the MVP bound and reports the
  gap; launch acceptance stays with slice 07.
- **Owner Decisions Pending 10** (tool inventory principal, new): DECIDED 2026-12-17: an operator requests the listing with their own profile. SC-002's warning half and
  the new-tool review of all-tools grants are built in slice 05; nothing in slice 03 or 04 waits on it.

---

## Slice 04 detailed design (MCP Gateway 04)

**Branch**: implementation branch cut from `main` after the foundation merges | **Date**:
2026-12-17 | **Gates**: M05, M06 (platform half), M07 (withdrawal half) | **Tasks**:
[tasks-slice04.md](./tasks-slice04.md) | **Artifacts**: [contracts/auth-adapter-extauthz.md](./contracts/auth-adapter-extauthz.md),
[contracts/adapter-store.md](./contracts/adapter-store.md), [contracts/mcp-access-service.md](./contracts/mcp-access-service.md)
(all AGREED), [data-model.md § Slices 03 and 04](./data-model.md#slices-03-and-04).

Spec answers taken: spec § Clarifications, Session 2026-12-17 (slice 04).

### Scope

**In**: the auth adapter program and its compose service; the canonical access store and
`McpAccessService` (profiles, grants, OAuth bindings, tokens, last-used, restore quarantine) with
its adapter projection; Authentik provisioning and drift check for the MCP provider (FR-056) and
FR-057 deletion; the adapter's `config.json` and introspection secret; upstream credential files
(`McpUpstreamCredentials`); `HOLA_AUTH_MODE=none` behaviour; audit and redaction; the Docker-gated
adapter and Authentik suites.

**Out**: HTTP/SDK/CLI/web surfaces (05, using the proposed route table); rendering and applying
the gateway configuration and the barrier mechanics (03); bundle identities (06, pending 4).

### Technical context (slice 04 deltas)

| Item | Value |
|---|---|
| New dependencies | none (`jose` is already a server dependency) |
| Adapter runtime | the server image, `bun src/mcp-auth/main.ts`, uid 65533, group 64991, port 9001 on `hola` |
| Storage | `config/mcp/access.json` (`0600`, canonical, fail closed); adapter files per [adapter-store.md](./contracts/adapter-store.md) |
| Authentik | 2025.10 (pinned by tag in compose today; qualified 2025.10.4); provider `client_type: public`, `sub_mode: user_uuid`, `issuer_mode: per_provider` |
| Testing | hermetic under `__tests__/mcp-auth/`, `__tests__/mcp/`, `__tests__/provisioner/`, `__tests__/auth/`; Docker-gated `mcp-adapter.it.ts`; Authentik-gated `mcp-oauth.it.ts` (the `authentik-provision.it.ts` gating pattern) |

### Constitution Check (slice 04, before and after design)

| Principle | Before | After design | Notes |
|---|---|---|---|
| I. Traefik default ingress | Pass | Pass | The adapter is on `hola` only, no host port, reached only by the gateway |
| III. Async lifecycle | Pass | Pass | Access mutations write state and request a gateway pass; no Docker call in a request path |
| IV. Real/Mock | Pass | Pass | `McpAccessService`, `McpUpstreamCredentials`, the new `ProvisionerService` methods (Real, Mock, None) |
| V. Least privilege | Pass | Pass | Default deny; explicit grants; no group → profile mapping; tokens profile-bound |
| VI. Auth platform-agnostic | Pass, watch | Pass | `ProvisionerService` gains platform-agnostic `ensureMcpResource`/`setMcpAccess`/`deleteMcpAccessTokens`; Authentik objects stay in the Authentik implementation; `None` answers "OAuth unavailable" and Hola tokens still work |
| VII. Quality gates | Pass | Pass | Authentik and Docker suites separately gated |

### Decisions

- **D04-1 Adapter program.** `packages/server/src/mcp-auth/` (`main.ts`, `decide.ts`,
  `store-reader.ts`, `config-reader.ts`, `jwt.ts`, `introspection.ts`, `usage.ts`, `log.ts`), run from
  the server image like `hola-docker-proxy` (`compose-mounts.ts:129-131`). Import boundary: `node:*`,
  `jose`, `services/core/mcp/types.ts`, `services/core/mcp/adapter-codec.ts`, enforced by a test.
  · Same signed image and toolchain; no new image to pin. · Separate image (rejected for now:
  a second release artifact; recorded as a follow-up if the attack surface warrants it).
- **D04-2 Decision table** exactly as the AGREED contract (rows 1–14 with 6a, 8a, 14a, store and
  config rows); the pure `decide(input, store, config, now)` is the unit under test; I/O only in
  `main.ts`.
- **D04-3 JWT.** `jose` `jwtVerify` with a remote JWKS from `config.oauth.jwksUrl`, `algorithms:
  ['RS256']`, exact `issuer`, `audience`, `clockTolerance: 0`, `requiredClaims: ['exp','iat','sub']`,
  then `scope` must contain `hola:mcp` (rejects ID tokens, CB2), then introspection.
- **D04-4 Introspection.** POST with the client id and `introspection.secret`; cache keyed by
  `sha256(token)` for `introspectionCacheMs` ≤ 2000; timeout ≤ 3000 ms → 503.
- **D04-5 Canonical store.** `config/mcp/access.json` via `McpFileStore.writePrivateFile`; read
  fails closed (unlike `contract-tokens.ts:98-110` and `JsonRecordStore`, which fail open by design
  for bookkeeping — the wrong policy for an authorization store).
- **D04-6 Tokens.** Format, verifier, expiry, rotation, last-used per spec Clarifications
  (slice 04) Q2 and [mcp-access-service.md](./contracts/mcp-access-service.md).
- **D04-7 OAuth bindings.** Per user, by `sha256(user UUID)`; binding adds the user to the
  Hola-managed group `hola-mcp-users` that the MCP application's policy requires; unbinding:
  projection first, then group removal, then FR-057 deletion of the user's MCP access tokens.
- **D04-8 Authentik provisioning (FR-056).** `access.ensureOAuth()` (called from
  `initializePlatformAuth`, `server.ts:2765-2782`, only when the provider is enabled and
  `HOLA_AUTH_MODE=authentik`) → `ProvisionerService.ensureMcpResource({ resource, redirectUris })`:
  public OAuth2 provider + application `hola-mcp`, `per_provider` issuer, `sub_mode: user_uuid`,
  access-token validity 5 min, strict redirect URIs (the documented clients' fixed loopback
  callbacks from research.md §7 — exact list in the Real implementation, slice 05 lets operators
  add), scope mapping named `hola-mcp-audience` for `hola:mcp` that sets `aud` to the resource,
  expression policy requiring `code_challenge_method=S256`, group policy `hola-mcp-users`, no
  registration capability; looked up by name, never by `?managed=` (`provisioner.ts:1660`,
  hola#730). Returns client id, issuer and the client secret; `ensureOAuth` writes
  `introspection.secret` and `config.json` (Authentik's IP via `readPlatformAddress`). Re-run at
  every boot = the drift check (differences are corrected and logged).
- **D04-9 Upstream credentials.** `McpUpstreamCredentials` implements the foundation's
  `McpUpstreamCredentialWriter`: `prepare(targetId, value | undefined)` writes `secrets/<id>.token`
  when the bytes differ (atomic, `0440 root:64990`) or reports `credential-unavailable`;
  `retain(ids)` deletes others — slice 03 calls it only after confirmation. The value is resolved
  by slice 03's `mcpDesiredTargets()` from `readActiveAppEnv` (`deployment.ts:5056`) at each render
  and handed straight to the writer; it is never stored elsewhere, logged or returned.
- **D04-10 Restore quarantine.** A platform restore puts back `hola-data` (with `access.json`) but
  not the MCP runtime volumes. `access.json` carries an `epoch` and a `revision`; every projection
  records them in `store.json` `source`. At start-up, before the first projection, a missing
  projection, another epoch, or a projection newer than `access.json` means a restore (or a
  platform rollback), and `quarantineAfterRestore()` runs: every token `revoked` (`restore`), every
  binding dropped, a new epoch ([mcp-access-service.md § Restore detection](./contracts/mcp-access-service.md#restore-detection)).
  Losing only the runtime volume also quarantines; accepted, since the alternative can resurrect a
  revoked token. · Prompt 04 "never silently resurrects revoked tokens … or proven current epoch". ·
  A restore flag set by the operator (rejected: a forgotten flag resurrects access).
- **D04-11 `HOLA_AUTH_MODE=none`.** `config.json` without `oauth`; JWT → `401 oauth-unavailable`;
  PRM not rendered; public exposure refused (slice 03 route rule).
- **D04-12 Audit and redaction.** Adapter: one decision line per request (contract § Logging).
  Access: one event per mutation. A sweep test plants synthetic tokens and upstream secrets and
  asserts they appear in no log, event, status, export, config or API payload (FR-029, SC-005).
- **D04-13 Not a control-plane credential.** No provider for `hola_mcp_` is registered in
  `AuthService` (`simple-factory.ts:233-241`); a test presents one to the control-plane API and
  expects 401 (FR-025).

### Design by flow

1. **Boot** — `mcpRuntime.start()` → (after the gateway's `barAll`) `access.start(loaded)`: load
   `access.json` (fail closed), restore detection against the loaded projection's `source`
   (quarantine on a restore, D04-10), fold usage, write the projection (`setAccess`), write `config.json` (OAuth block only once
   provisioned); `initializePlatformAuth` later runs `ensureOAuth()` and rewrites `config.json`.
2. **Request** — gateway → `POST /check` → adapter re-reads changed files → `decide` → 200
   `{profile, principal}` / 401 / 503 → gateway policy.
3. **Create / rotate / revoke token** — `access.json` → projection → (revocation effective on the
   adapter's next re-read) → `requestApply('access')` (no config change for tokens; the pass is a
   no-op unless a profile changed).
4. **Grant change / profile delete** — `access.json` → projection → `requestApply('access')` →
   slice 03 bars narrowed profiles, writes, confirms, lowers.
5. **Bind / unbind** — projection first (unbinding effective at the adapter), then Authentik group
   membership, then FR-057 deletion; an Authentik failure is reported and retried, the projection
   already denies.
6. **Render** — slice 03 asks `renderProfiles()` and, per bearer target, `prepare(...)`.

### Files (anchors verified at `fa7edcd`)

| File | Change |
|---|---|
| `packages/server/src/mcp-auth/*.ts` (new) | the adapter |
| `packages/server/src/services/core/mcp/access.ts`, `access-store.ts` (new) | `McpAccessService` Real + Mock; canonical store |
| `packages/server/src/services/core/mcp/upstream-credentials.ts` (new) | Real + Mock |
| `packages/server/src/services/core/mcp/runtime-access.ts` | `wireAccessParts` |
| `packages/server/src/services/core/provisioner.ts:126-160`, after `:921`, `:1888+`, `:2018+` | new methods on interface, Real, Mock, None |
| `packages/server/src/server.ts:2765-2782` | `ensureOAuth()` in its own guarded block beside the LDAP outpost block |
| `packages/compose/docker-compose.yml` after `:409` | `mcp-auth` service |
| `packages/server/src/__tests__/integration/mcp-adapter.it.ts`, `mcp-oauth.it.ts` (new) + `package.json` `test:integration` | gated suites |

### Test strategy

Hermetic: every decision-table row and reason code with challenge headers; store/config re-read
on inode, mtime and size, failure → 503 with no last-good reuse; JWT (RS256 only, `none`/HS256
refused, exact issuer, audience, zero leeway on `exp`/`nbf`, scope, ID token); introspection cache
bound and timeout; usage throttling; import boundary; access service (default deny, grant
validation, `all` acknowledgement, tool-name grammar, profile delete cascade, bind/unbind order,
token bounds, one-time reveal, list never returns verifier, rotation atomicity, fail-closed store,
projection bytes); restore quarantine; upstream credentials (write only on change, atomic,
unavailable on empty, `retain`); provisioner Mock/Real against a recorded Authentik API fake (objects,
no `?managed=`, drift correction, FR-057 deletion); `hola_mcp_` refused by the control plane; secret
sweep.

Docker-gated `mcp-adapter.it.ts` (real adapter process in a container as uid 65533 with group
64991, real files with real owners): rows 1–8a and the store rows against the process; SEC-B-CROSS
for the adapter directory; store removed → 503, restored → served without restart; revocation and
unbinding applied on the next request (TOK-REVOKE shape); usage file written and folded.
Authentik-gated `mcp-oauth.it.ts`: provisioning creates exactly the FR-056 objects and is idempotent;
a PKCE S256 login with the TS SDK harness client (SC-009 harness; a real client stays slice 07);
wrong issuer, wrong audience, ID token, expired and no token refused; introspection revocation ≤ 10 s
(SC-013 OAuth); FR-057 deletion; Authentik stopped → OAuth 503, Hola tokens 200 (SC-014); binding by
`sub` UUID.

### Merge gates (slice 04)

1. Foundation merged; full CI green.
2. `mcp-adapter.it.ts` and `mcp-oauth.it.ts` run with output recorded; NOT RUN reported as such.
3. If slice 04 lands second: the joint suite passes in the same pull request.
4. No route is emitted before both slots are built and the joint suite passed (D03-9).

### OPEN for the owner

- None new from slice 04. Owner Decisions Pending 4 (pilot least privilege), 6 (existing public
  `/mcp` routes) and 7 (tool-surface default in the UI) stay open for slices 05/06; slice 04's
  `McpToolScope` supports both answers to 7.

---

## Joint acceptance (slices 03 + 04)

The auth-gated real-gateway suite `packages/server/src/__tests__/integration/mcp-gateway-auth.it.ts`
runs Hola's real gateway service, real renderer, real adapter, real access service and two
deterministic fixture MCP servers behind Traefik with a throwaway TLS certificate, on a Docker
daemon. It is written and merged by **whichever slice lands second** (tasks-slice04.md T300–T312;
tasks-slice03.md points at them). It is the gate before any external route: the route stays
withheld by construction until both runtime slots are built (D03-9), and no doc or claim changes
before slice 07's verdict.

| Row | Proves | Requirement |
|---|---|---|
| J1 | one TLS URL lists and calls tools of two fixtures through a profile granting both | SC-001 (harness), M04 |
| J2 | two profiles see and call disjoint targets; a guessed or stale tool name never reaches an upstream (fixture counters) | FR-049, SC-004, COND-EXTAUTHZ, CEL-TARGET |
| J3 | no credential, invalid, ambiguous, wrong-profile → zero tools, zero upstream requests | SC-004 |
| J4 | Hola token revoked / profile narrowed / enablement withdrawn on a connected client with a cached list → denied ≤ 10 s, zero upstream calls after denial; repeated with a forced rejected reload | SC-013, SC-015 (second half), FR-026, FR-052 |
| J5 | the client's `Authorization`/`X-API-Key`/identity headers never reach an upstream; the upstream secret reaches only its own target | FR-027, SC-005 |
| J6 | resources, prompts, tasks, sampling, elicitation and an unknown method are refused with zero upstream contact | DENY-METHODS |
| J7 | an upstream answering 401 with a challenge or a redirect does not leak to the client and is not followed | prompt 04 |
| J8 | tool descriptions and results carrying instructions pass as data; no MCP request changes any Hola state | prompt 04 |
| J9 | `HOLA_AUTH_MODE=none`: Hola token works, JWT `401 oauth-unavailable`, public exposure refused | FR-058 |
| J10 | adapter stopped → 503 for all; restarted → served (FL1, OUT-C2 shape) | FR-050 |
| J11 | delete generated state and restart Hola → identical config, ids and projection; tokens still valid, bars lifted after confirm | SC-007 |
| J12 | synthetic secrets absent from logs, config, exports, status | SC-005, FR-029 |

---

## Slice 05 detailed design (MCP Gateway 05)

**Branch**: `002-mcp-slice05` (design); implementation branch cut from `main` | **Date**:
2026-12-18 | **Gates**: M08, M10 (slice 05 half) | **Tasks**: [tasks-slice05.md](./tasks-slice05.md) |
**Artifacts**: [contracts/mcp-control-api.md](./contracts/mcp-control-api.md),
[contracts/mcp-cli.md](./contracts/mcp-cli.md) (both PROPOSED, slice 05 owns them),
[contracts/mcp-access-service.md](./contracts/mcp-access-service.md) (AGREED; its proposed route
table is replaced, not widened, by `mcp-control-api.md`), [data-model.md § Slice 05](./data-model.md#slice-05),
[quickstart.md § Slice 05](./quickstart.md#slice-05). Anchors verified at `3f7d982`.

Spec answers taken: spec § Clarifications, Session 2026-12-18 (slice 05), Q1–Q5 and the owner's
decision on Pending 7. Inputs folded in: #749 items 1–6, #750 items 6 and 7 (documented, not
fixed), #751 item 4 and its comment, #744 (documented as a known case).

### Scope

**In**: the HTTP control API for MCP (status, targets, provider switch and exposure, reconcile,
profiles and grants, OAuth bindings, tokens with one-time reveal and rotation, tool listings, the
audit view, client setup) with its capability rows, OpenAPI entries and the non-admin sweep; the SDK
`mcp` group; the `hola mcp …` CLI tree and the `hola grants` fix for `mcp:` ids; the web Settings
→ MCP page, the deployment MCP section, the install and upgrade consent step and the catalog's MCP
support line; the operator switch; the operator-requested tool listing and what it feeds (the
64-character warning, the all-tools new-tool review, `listed`/`not-listed` target health); the
persisted audit log and the adapter-decision view; the `mcp` diagnostics area, the support bundle
section and the `mcp-token` redaction rule; re-resolving `params` on a settings change; an
`mcp_update` event; blank-means-unset tests for every `HOLA_MCP_*` reader; the docs set; the two
#751 status fixes.

**Out**: real MCP clients, a real host, public reachability and the launch verdict (07); bundle
identities, the pilot apps and the catalog-index MCP field (06, try-hola/apps); group-level OAuth
bindings (per-user only; owner decision 1, below); Tailscale exposure of the MCP route (not supported); a generalized MCP
admin tool exposed through MCP itself (never: the control plane is not reachable through the data
plane); changing any doc or claim to say MCP aggregation is shipped.

### Technical context (slice 05 deltas)

| Item | Value |
|---|---|
| New dependencies | none (the listing client is a bounded `fetch` with JSON-RPC by hand) |
| Storage | `config/mcp/provider.json`, `config/mcp/tool-observations.json`, `config/mcp/audit.jsonl`, all `0600` through `McpFileStore.writePrivateFile` (temp + rename); restored with `hola-data`, see D05-3 |
| Server | `/api/mcp/*` routes in `server.ts` beside the grant routes (`server.ts:1801-1831`); capability rows in `getRequiredCapability` (`middleware/auth.ts:215-315`); `McpAccessError` already carries `status`/`code` and is mapped by `mapErrorToResponse` (`middleware/error-mapping.ts:248`) |
| New services | `McpProviderSwitch` (Real/Mock), `McpToolListing` (Real/Mock), `McpAuditLog` (Real/Mock), all built inside `McpRuntime` and registered through it (Principle IV) |
| Shared | types in `packages/shared/src/index.ts` after the MCP block (`:414-580`); `API.mcp` constants (`:12`); `API_ENDPOINTS` (`docs/api-explorer.ts:156`); `DiagnosticArea` gains `mcp` (`diagnostics.ts:9`); `redact.ts` gains `mcp-token` (beside `vendor-token`, `:140`) |
| SDK | `HolaSdk.mcp` (`packages/sdk/src/index.ts`) |
| CLI | `hola mcp …` in `packages/cli/src/index.ts`, modules under `packages/cli/src/commands/mcp/` |
| Web | `/settings/mcp` (route beside `/settings/sessions`, `App.tsx:48-49`), Settings card (`Settings.tsx:1094` pattern), `DeploymentDetail.tsx` MCP section (beside `GrantsPanel`, `:1217`), `InstallWizard.tsx` consent block (beside provider grants, `:1506-1546`) |
| Testing | hermetic `bun test` (server, shared, sdk, cli), vitest (web); Docker-gated `mcp-operator.it.ts` for the listing through the real gateway (O11); the Authentik-gated binding row (O12) reuses the `mcp-oauth.it.ts` gate |

### Constitution Check (slice 05, before and after design)

| Principle | Before | After design | Notes |
|---|---|---|---|
| I. Traefik default ingress | Pass | Pass | No new route or port; the listing calls the gateway on the platform network, not through a new ingress; exposure stays the file-provider core route |
| II. Remote catalog | Pass | Pass | MCP support is read from the bundle manifest (version detail), never from a local list; the catalog-index field is try-hola/apps work (06) |
| III. Async lifecycle | Pass | Pass | Reconcile and the switch write state and request a gateway pass; detaching is the reconciler's; no Docker call in a request handler except the bounded listing and the bounded log read |
| IV. Real/Mock | Pass | Pass | `McpProviderSwitch`, `McpToolListing`, `McpAuditLog` each Real/Mock; routes tested against Mocks |
| V. Generic primitives | Pass | Pass | No per-app branch: targets are deployment + endpoint rows from the `mcp@1` declaration |
| VI. Auth default-on, platform-agnostic | Pass | Pass | Every route authenticated; admin-only reads named; data-plane credentials refused; OAuth surfaces read `ProvisionerService` results only; `none` mode offers Hola tokens only |
| VII. Quality gates | Pass | Pass | Gated suites separate; full CI before merge |

### Decisions

- **D05-1 Operator switch (Q1).** `McpProviderSwitch` reads `config/mcp/provider.json`
  (`{ version: 1, enabled, exposure?, publicAcknowledgedAt?, publicAcknowledgedBy?, changedAt,
  changedBy?, reason: 'operator' | 'restore' }`; unknown keys refused, unreadable → effective
  off with `operator-switch-unreadable`, never on). `effective() = hostGate && file?.enabled !==
  false`. Every reader of "is MCP on" goes through it: `RealMcpAggregationService.conditions()`
  (`mcp-aggregation.ts:157-164`), `buildGatewayParts` (`mcp/runtime-gateway.ts:24`) and the runtime
  boot (`mcp/runtime.ts:94`). The host gate stays `resolveMcpProvider(HOLA_MCP_ENABLED)` read at
  boot, because the containers exist only under the `mcp` profile. · Keeps one meaning across
  four surfaces without editing `.env` from the server. · Env only (rejected: the web and API could
  not enable or disable, contrary to M08); a server-side `.env` writer (rejected: the server would
  edit host files and restart itself).
- **D05-2 Disable and enable order.** Disable: write the file → `adapterStore.barAll(next)` (503
  for every credential, reload-independent) → `setRoute({ state: 'withheld', reason:
  'provider-disabled' })` → `gateway.stop()` → request a reconcile, which detaches every `mcp`
  row because participation is `denied: provider-disabled`. Enable: write the file → the boot
  order (`load()` → `beginBoot()` → `access.start()` → `gateway.start()`), which lowers the bars
  only after a confirmed apply. `RealMcpGatewayService.start()` after `stop()` must resume the
  loop (a test, since today `stop()` is used only at shutdown). Enabling while the host gate is
  off: `409 MCP_NOT_INSTALLED`, action "set `HOLA_MCP_ENABLED=true`, add `mcp` to
  `COMPOSE_PROFILES` and run `hola update`".
- **D05-3 Restore.** The access quarantine (`quarantineAfterRestore`) also writes the switch off
  with `reason: 'restore'`, so a restored host starts with MCP off even when `HOLA_MCP_ENABLED` is
  set (D02-15's intent). Tool observations are kept (names only; marked from before the restore);
  the audit log is kept and gains a `restore.quarantine` event.
- **D05-4 Exposure.** `exposure` in the switch wins over `HOLA_MCP_EXPOSURE` (seed); status
  reports `source: operator | environment | default`. `public` needs
  `acknowledgePublicExposure: true` (API), `--accept-public-exposure` (CLI), a typed confirmation
  (web); refused `409 MCP_PUBLIC_REFUSED` under `HOLA_AUTH_MODE=none` and while
  `HOLA_MCP_DOMAIN` is unset (`409 MCP_DOMAIN_UNSET`, action names the setting). Going back to
  `private` needs no acknowledgement. The route rule (`routing.ts`, slice 03's hunk) reads the
  effective exposure from the switch.
- **D05-5 Routes (Q2).** [contracts/mcp-control-api.md](./contracts/mcp-control-api.md) is
  authoritative; summary below. The access routes keep `mcp-access-service.md`'s paths and
  capabilities ("may rename but not widen"). Admin-only GETs get explicit `getRequiredCapability`
  rows, because reads default to no capability there.
- **D05-6 Tool listing (Q3).** `RealMcpToolListing.list(credential)`: refuse a credential that is
  neither the Hola token grammar nor a JWT shape (`400 VALIDATION_ERROR`, no echo); read the
  gateway's IP on `hola` (`readPlatformAddress`); POST `initialize` (protocol `2025-11-25`, the
  newest the stateless aggregate offers every client) then `tools/list` with cursors, the
  credential as `Authorization: Bearer`; bounds 10 s overall, 20 pages, 2,000 tools, 4 MiB; split
  each name on the first `_` into a known target id (`target-ledger`) and the upstream name; names
  with no known prefix are counted, not stored. The profile is resolved for the record from the
  token id (Hola token) or the bound subject (`sha256(sub)`, the claim read unverified only as a
  label: the gateway verified the credential). A gateway `401`/`403`/`503` maps to
  `MCP_LISTING_UNAUTHORIZED` (`422`), `MCP_LISTING_UNAVAILABLE` (`503`) with the adapter's reason code; the
  credential never reaches a log, an error, an event or the audit log (the event records the
  profile and counts). · No stored principal (owner decision (c)). · A browser-side listing
  (rejected: the private route may not be reachable from the browser, and CORS on `/mcp` would be
  a new surface).
- **D05-7 Observations and review.** `config/mcp/tool-observations.json`: per target `{ names,
  observedAt, profile, generation }` (latest listing wins per target); per (profile, target)
  all-tools review `{ names, acknowledgedAt, acknowledgedBy }`, written when an all-tools grant is
  (re)acknowledged through `PUT …/grants`. Status: `tools.observed` = `not-observed | partial |
  complete` over active targets; per target `toolCount`, `longNames` (> 64 characters, FR-055),
  `listed` (`true` when the last listing at or after the target's current generation saw it);
  `reviews` = names an all-tools target gained since its acknowledgement. Nothing here changes
  what is rendered: an exact grant is never widened, and an all-tools grant keeps FR-049's
  meaning (new tools are callable; the review makes them visible). Owner decision 2 (2026-12-18).
- **D05-8 Parameter edits.** `RealDeploymentService.updateDeployment` (`deployment.ts:5501`, the
  config PATCH) re-runs the finalize resolver (`draft.ts:1202`'s `mcpResolution`) for endpoints
  whose `params` bind a changed key; an invalid value is `400 MCP_PARAM_VALUE_INVALID` before any
  write; a changed concrete path changes the snapshot, so `sameMcpSnapshot` fails and the endpoint
  reads `pending-consent` (the gateway withdraws the target on the next pass); the response's
  `warnings` names each endpoint that needs re-consent. Narrowing never needs consent; there is no
  widening without it.
- **D05-9 Consent surfaces.** Per-deployment enable, consent, revoke and disable stay on the grant
  routes (`POST /api/deployments/:id/grants {mcpConsents}`, `DELETE …/grants/mcp:<id>`, `DELETE
  …/grants/mcp:*`); the CLI's `grantRequestFor` (`commands/deployments/grants.ts:17`) sends `mcp:`
  ids as `mcpConsents` (today they go out as `elevatedConsents`, which the server refuses). The
  install wizard sends `mcpConsents` for the endpoints the operator ticks (none by default); the
  upgrade dialog lists added or changed endpoints unticked. Consent, profile grants and enabling
  the provider are three separate acts on every surface (brief: "consent stays separate").
- **D05-10 Upstream risk disclosure.** A `bearer` endpoint's consent shows "every call through any
  granted profile uses this app's credential, and Hola cannot narrow what that credential can do".
  No manifest privilege field is added (pilot least privilege is Pending 4, slice 06).
- **D05-11 Audit (FR-038).** `McpAuditLog.append(event)`: a bounded ring of the newest 2,000 JSON
  lines in `config/mcp/audit.jsonl` (`0600`, rewritten through temp + rename under one in-process
  lock); events from the access service's existing `deps.audit` hook (`mcp/runtime-access.ts`
  wires it), the switch, exposure, reconcile, listings, gateway apply outcomes (state change only)
  and MCP grant changes (`grantHistory` stays the record of truth; the audit line points to it).
  Fields are a closed set (`at, action, by, target, outcome, reason, generation`); free text never
  enters. The decisions view reads the adapter container's last 500 log lines
  (`DockerService.getContainerLogs`), keeps only `event: 'decision'` lines and only the whitelisted
  fields of `mcp-auth/log.ts`, then runs `redactDeep` again. A tool-call view from the gateway's own
  log is measured, not assumed (T548).
- **D05-12 Diagnostics and support bundle.** Area `mcp` in `RealDiagnosticsService.run()`
  (`services/core/diagnostics.ts:177`): `mcp-provider`, `mcp-settings`, `mcp-gateway`, `mcp-adapter`,
  `mcp-route`, `mcp-oauth`, `mcp-targets`, `mcp-tools`; each non-pass check has an `action`; a
  degraded target is its own check and never changes an app's health check. With MCP off there is
  one check, `mcp-provider: off`. The support bundle (`commands/doctor/export.ts`) gains an
  optional `mcp` section: the authenticated status view (states, counts, reasons; no tool names,
  token names, usernames or subject hashes), run through `redactDeep` with the new rule;
  `schemaVersion` stays 1 (an optional field).
- **D05-13 Redaction rule `mcp-token`.** `hola_mcp_[a-z2-7]{12}_[A-Za-z0-9_-]{43}` and any
  `hola_mcp_` run → `[REDACTED:mcp-token]`, added to `@hola/shared` `FORMAT_RULES` and to spec 016's
  rule table (`redaction.md`); it covers the `X-API-Key` header form the `authorization` rule does
  not.
- **D05-14 CLI (Q5, contract).** [contracts/mcp-cli.md](./contracts/mcp-cli.md). Spec 016's
  conventions: exit 0 success, 1 any failure, refusal or decline; `--json` prints one JSON
  document on stdout; errors and warnings on stderr; a stable `code` in every JSON error. The one
  deliberate secret output: `token create|rotate` prints the token alone on stdout once (text
  mode), inside the JSON document (`--json`), or writes it to a new `0600` file
  (`--token-file <path>`, refused if the file exists) and prints none. Widening needs a named flag,
  not `--yes`: `--accept-public-exposure`, `--all-tools --accept-all-tools-risk`. Destructive
  actions (`disable`, `profile delete`, `token revoke`, `binding remove`) need `--yes` without a
  terminal. A credential is read from `--token-file` or standard input, never from a flag value.
  Names: `hola mcp profile` means a connection profile; `hola profiles` (Compose profiles) is
  untouched, and the help text says which is which.
- **D05-15 Web.** `/settings/mcp`: provider and exposure card, targets table (app, deployment,
  endpoint, target id, participation, target state, app state shown separately, tools), profiles
  (grant editor with the exact-tool picker; all-tools behind a risk dialog), tokens (create →
  one-time reveal with copy, then gone; rotate; revoke; expiry; last used, "updated about every two
  minutes", #751 item 4), OAuth bindings (`manage:users` only), tool listing (password field,
  cleared after use), audit (two tabs), client setup. Settings gains a "Platform capabilities"
  card linking to it; DeploymentDetail gains an MCP section; the install wizard and upgrade
  dialog gain the consent step; the catalog detail shows "MCP: N endpoints (declared; off until
  enabled)" from the version's manifest, independent of state. Controls the principal cannot use
  are hidden; the server refuses them anyway. Status polls on the `mcp_update` event and shows
  "last checked" time; nothing is shown healthy that status did not say.
- **D05-16 Events.** SSE `mcp_update` `{ effective, gatewayState, reason?, desiredGeneration,
  appliedGeneration, at }`, published on a state change only; no names, no counts beyond the
  generation numbers.
- **D05-17 Blank means unset (#749 item 3).** One test per reader asserts that `''` and `'  '` give
  the default: `resolveMcpProvider`, `resolveMcpSettings` (five keys), `resolveMcpGatewayContainer`,
  `resolveMcpAuthContainer`, `HOLA_MCP_GATEWAY_IMAGE` in `buildGatewayParts`, the access domain
  (`mcp/access.ts:146`), `provisioner.ts:193`, `reservedCoreHosts` (`routing.ts:170`),
  `platform-attachments.ts:72,117`. Docs list every key with its default.
- **D05-18 #751 fixes.** `gateway.ts`'s unconfirmed path reports `gateway-absent` when
  `containerRunState` is `absent` (today `apply-unconfirmed`); this plan's slice 03 Storage row is
  corrected (the last error is in memory only).

### API route table (summary; [mcp-control-api.md](./contracts/mcp-control-api.md) is authoritative)

| Method | Path | Capability | Request → response | Errors |
|---|---|---|---|---|
| GET | `/api/mcp/status` | authenticated | → `McpStatusResponse` | — |
| GET | `/api/mcp/targets` | authenticated | → `McpTargetRow[]` | — |
| PUT | `/api/mcp/provider` | `manage:system` | `McpProviderUpdate` → `McpStatusResponse` | `MCP_NOT_INSTALLED` 409, `MCP_LEGACY_ISOLATION` 409, `MCP_PUBLIC_UNACKNOWLEDGED` 400, `MCP_PUBLIC_REFUSED` 409, `MCP_DOMAIN_UNSET` 409, `MCP_OPERATOR_SWITCH_UNAVAILABLE` 503, `VALIDATION_ERROR` 400 |
| POST | `/api/mcp/reconcile` | `manage:system` | → 202 `{ requestedAt, desiredGeneration }` | `MCP_DISABLED` 409 |
| GET | `/api/mcp/profiles` | `manage:grants` | → `McpProfile[]` | `MCP_ACCESS_STORE_UNAVAILABLE` 503 |
| POST | `/api/mcp/profiles` | `manage:grants` | `{ id, name }` → 201 `McpProfile` | `MCP_PROFILE_EXISTS` 409, `MCP_PROFILE_RESERVED` 400, store/projection 503, `VALIDATION_ERROR` |
| PATCH | `/api/mcp/profiles/:id` | `manage:grants` | `{ name }` → `McpProfile` | `MCP_PROFILE_NOT_FOUND` 404 |
| PUT | `/api/mcp/profiles/:id/grants` | `manage:grants` | `{ grants: McpProfileGrant[] }` → `McpProfile` | `MCP_GRANT_TARGET_UNKNOWN` 400, `MCP_ALL_TOOLS_UNACKNOWLEDGED` 400, `MCP_PROFILE_NOT_FOUND` 404 |
| DELETE | `/api/mcp/profiles/:id` | `manage:grants` | → 204 | `MCP_PROFILE_NOT_FOUND` 404 |
| GET | `/api/mcp/bindings` | `manage:users` | → `McpSubjectBinding[]` | 503 |
| PUT | `/api/mcp/bindings/:userUuid` | `manage:users` | `{ profile }` → `McpSubjectBinding` | `MCP_OAUTH_UNAVAILABLE` 409, `MCP_PROFILE_NOT_FOUND` 404 |
| DELETE | `/api/mcp/bindings/:userUuid` | `manage:users` | → 204 | `MCP_BINDING_NOT_FOUND` 404 |
| GET | `/api/mcp/tokens` | `manage:grants` | → `McpTokenMetadata[]` | 503 |
| POST | `/api/mcp/tokens` | `manage:grants` | `{ name, profile, expiresInDays? }` → 201 `McpTokenCreated`, `no-store` | `MCP_TOKEN_LIMIT` 409, `MCP_PROFILE_NOT_FOUND` 404, `VALIDATION_ERROR` |
| POST | `/api/mcp/tokens/:id/rotate` | `manage:grants` | → 201 `McpTokenCreated`, `no-store` | `MCP_TOKEN_NOT_FOUND` 404, `MCP_TOKEN_REVOKED` 409 |
| DELETE | `/api/mcp/tokens/:id` | `manage:grants` | → 204 (idempotent) | `MCP_TOKEN_NOT_FOUND` 404 |
| POST | `/api/mcp/tool-listings` | `manage:grants` | `{ credential }` → `McpToolListing`, `no-store` | `MCP_DISABLED` 409, `MCP_LISTING_UNAUTHORIZED` 422, `MCP_LISTING_UNAVAILABLE` 503, `MCP_LISTING_TOO_LARGE` 502, `VALIDATION_ERROR` |
| GET | `/api/mcp/tool-listings` | `manage:grants` | → `McpToolObservations` | — |
| GET | `/api/mcp/audit` | `manage:grants` | `?source=control\|decisions&limit=1..500` → `McpAuditPage` | `MCP_AUDIT_UNAVAILABLE` 503 |
| GET | `/api/mcp/client-setup` | `manage:grants` | → `McpClientSetup` | `MCP_DISABLED` 409 |
| POST/DELETE | `/api/deployments/:id/grants…` (existing) | `manage:grants` | `mcpConsents`, `mcp:<id>`, `mcp:*` | existing (`mcp-contract.md`) |
| PATCH | `/api/deployments/:id/config` (existing) | `write:deployments` | `params`-bound keys re-resolved | `MCP_PARAM_VALUE_INVALID` 400 |

Every `/api/mcp/*` route: a data-plane credential is `401` (no provider for `hola_mcp_` in
`AuthService`; an MCP-provider JWT has its own issuer); cookie mutations pass the origin guard;
error bodies carry `code`, a sanitized `message`, an `action` where the operator can act, and the
request id; nothing secret is echoed.

### SDK parity

`sdk.mcp.{ status, targets, setProvider, reconcile, profiles.{ list, create, rename, setGrants,
remove }, bindings.{ list, bind, unbind }, tokens.{ list, create, rotate, revoke }, tools.{ list,
observations }, audit, clientSetup }`, one method per route, typed with the shared types;
`HolaApiError` carries `code`. A parity test enumerates `API_ENDPOINTS` entries tagged MCP and
asserts each has exactly one SDK method and one CLI command (or a named web-only exception: none
planned).

### CLI tree ([mcp-cli.md](./contracts/mcp-cli.md))

```text
hola mcp status [--json]
hola mcp enable  [--json]                     hola mcp disable [--yes] [--json]
hola mcp exposure private|public [--accept-public-exposure] [--json]
hola mcp reconcile [--json]
hola mcp target list [--json]
hola mcp target enable  <deploymentId> (<endpointId>... | --all-declared) [--no-stream] [--json]
hola mcp target disable <deploymentId> [<endpointId>...] [--yes] [--no-stream] [--json]
hola mcp profile list|create <id> --name <n>|rename <id> --name <n>|delete <id> [--yes]
hola mcp profile grant <id> <deploymentId>/<endpointId> (--tools a,b | --all-tools --accept-all-tools-risk)
hola mcp profile revoke <id> <deploymentId>/<endpointId>
hola mcp token list|create <name> --profile <id> [--expires-in-days N] [--token-file F]
hola mcp token rotate <id> [--token-file F]   hola mcp token revoke <id> [--yes]
hola mcp binding list|add <userUuid> --profile <id>|remove <userUuid> [--yes]
hola mcp tools list --token-file F|-  [--json]   hola mcp tools show [--json]
hola mcp audit [--source control|decisions] [--limit N] [--json]
hola mcp client-setup [--json]
```

`target enable` maps to the grant route with `mcpConsents` (enable + consent in one explicit act,
as the install wizard does); `target disable` with no endpoint is `mcp:*`.

### Web placement

Settings → "Platform capabilities" card → `/settings/mcp` (sections above, D05-15);
DeploymentDetail → "MCP" section (participation per endpoint with reason, enable/consent,
revoke, disable all, `params` values with the re-consent warning, a link to Settings → MCP);
InstallWizard → an "MCP endpoints (optional)" block after the provider grants, unticked, with the
bearer disclosure (D05-10); upgrade dialog → the same block for added or changed endpoints;
Catalog app detail → MCP support line. Hidden for principals without the capability; status
readable by all.

### Tool-listing flow

1. Operator (`manage:grants`) opens Settings → MCP → "List tools", pastes an MCP credential they
   hold (or `hola mcp tools list --token-file -`).
2. Server: effective on? else `409 MCP_DISABLED` → shape check → gateway IP → `initialize` →
   `tools/list` pages within bounds → split by target id → resolve the profile label → write
   observations → audit `tools.list` (profile, target count, tool count; never the credential) →
   `200` with `no-store`.
3. Status and the targets table now show counts, long names, `listed`, coverage
   (`partial`/`complete`) and pending all-tools reviews; the grant editor offers the observed names.
4. Failure: the adapter's reason (`token-revoked`, `token-expired`, `profile-none`, …) is the
   error's `reason`, with an action ("create a token for a profile that holds the target").

### Audit events

| Action | Source | Fields (closed set) |
|---|---|---|
| `provider.enable`, `provider.disable`, `exposure.set` | switch | `by`, `outcome`, `reason` (`restore` for the quarantine) |
| `reconcile.request` | route | `by`, `generation` |
| `gateway.apply` | gateway, on state change | `generation`, `outcome` (`confirmed`, `validate-failed`, `apply-unconfirmed`, `stopped-fail-closed`) |
| `profile.*`, `binding.*`, `token.*`, `restore.quarantine` | access service (existing hook) | `by`, `target` (profile id, token id, or `oauth:<12 hex>`) |
| `grant.mcp-consent`, `grant.mcp-revoke`, `grant.mcp-disable` | deployment service | `by`, `target` (`<deploymentId>/<endpointId>`), pointer to `grantHistory` |
| `params.reconsent` | config PATCH | `by`, `target` |
| `tools.list` | listing | `by`, `profile`, `targets`, `tools`, `outcome`, `reason` |
| decision lines | adapter log, read-only | `time, status, reason, profile, principal, tokenId, via, revision, correlationId` |

### Doctor and support-bundle redaction

Rules applied in order: closed-field construction (nothing free-form enters status, audit or
checks) → `redactKnownSecrets` with the current upstream secrets for any gateway stderr (slice 03)
→ `@hola/shared` `redactDeep` with `mcp-token`, `bearer`, `authorization`, `jwt`, `api-key-param`
→ the support bundle keeps deployment, endpoint and target ids (they are not secrets). Forbidden in any of them:
a token, a verifier, an upstream secret, the introspection secret, a clear `sub`, a username in the
bundle, a tool name in the authenticated status, a request argument or result.

### Docs set (M10, slice 05 half)

Every sentence about the gateway keeps "not shipped" until slice 07 (`mcp-shipped` rule,
`check.ts:261-262`); every Tailscale mention says "experimental" and that MCP exposure through it
is not supported (`tailscale-experimental` rule).

| Doc | Change |
|---|---|
| `docs/extending.md` § MCP (`:97-107`) | manifest authoring for `mcp@1` (block, `params`, `auth`), what the platform endpoint adds over an app's own endpoint, still "not shipped" |
| `docs/operator-handbook.md` | new "MCP (not shipped)" section: host gate vs switch, exposure (private vs public reach), profiles and exact tools, tokens (one-time, rotation, expiry, last used lag), bindings, listing, audit, doctor, restore behaviour; `hola mcp …` lines only after the CLI registers `mcp` (the docs check's `command` rule) |
| `docs/security/threat-model.md` | the MCP opt-in model and trust boundaries: adapter decides, data plane cannot reach the control plane, upstream credential limits (Hola cannot narrow an app's token), #744 (an upstream's 401 status and body reach the client), no generalized MCP admin tools |
| `docs/OPERATIONS.md` (`:527-555`) | every `HOLA_MCP_*` key incl. `HOLA_MCP_AUTH_CONTAINER` and `HOLA_MCP_GATEWAY_IMAGE`, blank = default; the five MCP volumes; corrects "the stock stack does not build it" |
| `docs/ARCHITECTURE.md` | the MCP control plane vs data plane paragraph |
| `docs/mcp-clients.md` (new, added to `OWNED_DOCS`) | exact client setup per harness-tested form, NOT RUN named clients, the two callback URIs, protocol versions (`2025-11-25` legacy `initialize`; `2026-07-28` only end to end), list refresh (stateless: no `list_changed`; re-list after a change), handshake fan-out (#750 item 6), Tailscale not supported (#750 item 7), what a direct app endpoint is and how it differs |
| `README.md:98-99`, `docs/quickstart.md:91`, `docs/architecture-diagram.md:78` | wording kept "not shipped"; link the new doc |
| `docs/launch/claims.json` | HC-026, HC-027, HC-097 keep their meaning; HC-027's "a draft with no implementation" is reworded only if `launch claims check` or the owner requires it (no capability claim added) |
| `CHANGELOG.md` | Unreleased entry, "not shipped" |
| `packages/release/src/docs/check.ts:80` | `STACK_VOLUMES` gains the five `hola-mcp-*` volumes (#749 item 4) |

### Ownership and dependency order

1. **Shared and server foundations** (types, `API.mcp`, `DiagnosticArea`, redaction rule,
   `McpProviderSwitch`, `McpAuditLog`, `McpToolListing`, capability rows) — one PR's first commits;
   no surface depends on another surface.
2. **Server routes and service changes** (routes, param re-resolution, the #751 fixes,
   diagnostics, events). The `hola grants` fix for `mcp:` ids is CLI-only.
3. **SDK** after 2; **CLI** and **web** after the SDK, in parallel.
4. **Docs** after the CLI registers `mcp` (the docs check refuses unregistered commands).
5. **Gated rows** (O11, O12) after 2.
Hot files and their owners in this slice: `server.ts` (routes block after `:1831` and
`initializeMcpAccess` `:2728-2740`), `middleware/auth.ts` (`:215-315`), `deployment.ts`
(`updateDeployment` override only), `mcp-aggregation.ts` (`conditions()` only), `runtime.ts`,
`runtime-gateway.ts`, `runtime-access.ts`, `gateway.ts` (`start` after `stop`, `gateway-absent`),
`routing.ts` (effective exposure only).

### Test strategy

Hermetic: route tests against Mock services for every row of the table (status code, body
shape, `no-store`, capability, redaction); a non-admin sweep extension; data-plane credential
refusal on every `/api/mcp/*` path; SDK and CLI tests against an injected SDK and a fake fetch;
web vitest for the reveal-once flow, the exact-tool picker default, the all-tools dialog, the
public-exposure dialog and hidden controls; the parity test (D05 SDK parity). Docker-gated
`mcp-operator.it.ts`: the listing through the real gateway and adapter (O11). Authentik-gated:
binding through the API then OAuth access (O12). NOT RUN rows stay NOT RUN.

### Merge gates (slice 05)

1. Full CI green: `bun run typecheck`, `bun run lint`, `bun run test`, `bun run build`, and the
   `docs check`, `launch claims check`, `ledger check`, `decision check` of `packages/release`.
2. `mcp-operator.it.ts` run with output recorded, or NOT RUN with the cause; never passed from
   a mock.
3. No doc or claim says MCP aggregation is shipped.
4. Every O-row maps to a passing test or an explicit NOT RUN.

### Owner decisions (2026-12-18, formerly OPEN)

1. ~~**Group-level OAuth bindings** (#749 item 5; Q4).~~ *(Decided by the owner 2026-12-18:
   **(c) per-user only for now.** Slice 05 ships per-user bindings; group bindings are tracked in a
   follow-up issue (T602 item 1) for a later decision between (a) Hola projecting group members and
   (b) a groups claim in the adapter.)* Options considered: **(a)** Hola reads the members of a
   named Authentik group on a timer and on demand and projects one per-subject entry each (no
   adapter change; membership changes lag by the poll interval; removal must also run FR-057's
   deletion per removed member); **(b)** the adapter maps a groups claim or an introspection field
   to a profile (changes the AGREED adapter contract and trusts a token claim for authorization,
   which slice 04 rejected); **(c)** stay per-user.
2. ~~**"New tools never join a grant automatically" for all-tools grants.**~~ *(Decided by the
   owner 2026-12-18: **(a).** The rule governs the exact-list default and the UI: no tool or target
   joins a grant by itself. An acknowledged all-tools grant keeps FR-049's disclosed meaning — tools
   an app adds later are callable — and the all-tools review lists them for the operator. No render
   contract change.)* The alternative **(b)**, rendering all-tools as the names observed at
   acknowledgement, was not chosen.

---

## Slice 05 acceptance (O1–O14)

Each row is a test in [tasks-slice05.md](./tasks-slice05.md); "UI, CLI, API" means the same
scenario through each surface against the same Mock-backed server, asserting identical persisted
state (`access.json`, `provider.json`, deployment record) after each.

| Row | Proves | Requirement |
|---|---|---|
| O1 | An operator enables the provider, enables and consents one target, creates two profiles with exact tools, two tokens, copies client setup, reads status, revokes a token and disables — through UI, CLI and API with identical persisted state | M08, FR-034–036, FR-058 |
| O2 | A token's value is returned once; no route, SDK method, CLI command or page returns it again; list, audit, events, status, diagnostics and the bundle never contain it | FR-036, SC-010, FR-029 |
| O3 | Every admin-only route refuses a read-only principal (403) and an unauthenticated one (401); status is readable by both signed-in roles | FR-035, § Authorization |
| O4 | A `hola_mcp_` token and an MCP-provider JWT on every control route → 401 | FR-025 |
| O5 | Broadening refused without explicit consent: all-tools without acknowledgement, public exposure without acknowledgement or under `none`, a widened `params` path, an install with MCP unticked — on API, CLI (no named flag → exit 1) and UI (no dialog confirmation → no request) | FR-049, FR-058, FR-048 |
| O6 | Disable fails closed: barred before the route is withheld; adapter 503 for every credential; attachments detached on the next pass; enable re-runs boot order; enable with the host gate off → `MCP_NOT_INSTALLED` with the host step | FR-058, FR-037 |
| O7 | A restore leaves the switch off (`restore`), tokens revoked, bindings dropped; status says why | FR-014, M08 |
| O8 | Failed policy, reload, credential and network operations return a sanitized, actionable error with a code and an action; no secret in any of them | FR-034, FR-029 |
| O9 | A healthy app with a degraded MCP target: app health `pass`, `mcp-targets` `warn`/`fail` with the target and reason; no "healthy" without a confirmed apply | FR-034, FR-037 |
| O10 | Listing feeds the 64-character warning, `listed`, coverage and the all-tools review; uncovered targets read `not-observed`; the credential never persists | FR-055, SC-002, FR-034 |
| O11 | *(Docker-gated)* the listing through the real gateway and adapter returns exactly the profile's tools; a revoked token's listing fails with the adapter's reason | FR-055, FR-049 |
| O12 | *(Authentik-gated)* bind through the API → OAuth access works; unbind → denied ≤ 10 s | FR-057, SC-013 |
| O13 | Every `HOLA_MCP_*` reader treats blank as unset | #749 item 3, FR-058 |
| O14 | Docs and the client-setup output name exactly the harness-tested forms, the NOT RUN clients and the modes; docs check, claims check, ledger and decision checks pass; no "shipped" claim | M10, FR-042 |

### O-row → test map (2026-12-19, T601)

Paths are under `packages/<package>/src/__tests__/`. "Passes" means it passed in the full
`bun run test` of 2026-12-19 on this branch (server 3950, web 564, cli 793, release 453); the two
Docker-gated rows are the recorded run in [quickstart.md § Slice 05](./quickstart.md#2-gated), not re-run.

| Row | Passing test(s) | Status |
|---|---|---|
| O1 | server `mcp/operator-parity.test.ts` (raw HTTP, SDK and CLI: same persisted state, same capabilities, shared request sequence `mcp/fixtures/o1-request-sequence.json`); web `pages/McpSettings.flow.test.tsx` (the page makes that sequence) | PASS |
| O2 | server `auth/mcp-secret-sweep.test.ts`, `mcp/control-routes-access.test.ts`; cli `redact.test.ts`, `mcp-access.test.ts`; web `pages/McpSettings.test.tsx` | PASS |
| O3 | server `auth/mcp-control-capabilities.test.ts`, `auth/credential-boundaries.test.ts`, `mcp/control-routes-access.test.ts`; web `pages/McpSettings.test.tsx` (read-only principal) | PASS |
| O4 | server `auth/mcp-token-not-control-plane.test.ts` (every `/api/mcp/*` route) | PASS |
| O5 | server `mcp/exposure.test.ts`, `mcp/control-routes-access.test.ts`, `deployments/mcp-params-edit.test.ts`; cli `grants.test.ts`, `mcp-negative.test.ts`; web `pages/McpSettings.test.tsx`, `pages/DeploymentDetail.mcp.test.tsx`, `pages/InstallWizard.mcp.test.tsx` | PASS |
| O6 | server `mcp/provider-switch.test.ts`, `mcp/provider-switch-runtime.test.ts`; real gateway half: `integration/mcp-operator.it.ts` | PASS (hermetic); gated half PASS in the recorded run, not re-run |
| O7 | server `mcp/access-restore.test.ts` | PASS |
| O8 | server `mcp/actionable-errors.test.ts` | PASS |
| O9 | server `system/diagnostics-mcp.test.ts`, `mcp/control-routes-status.test.ts`; cli `doctor.test.ts` | PASS |
| O10 | server `mcp/tool-listing.test.ts`, `mcp/tool-observations.test.ts`, `mcp/control-routes-listing.test.ts` | PASS |
| O11 | server `integration/mcp-operator.it.ts` (Docker) | 8 pass in the recorded run (2026-12-19); NOT RUN in the full hermetic suite, not re-run in this pass |
| O12 | server `integration/mcp-oauth.it.ts` (Docker, Authentik) | 14 pass in the recorded run (2026-12-19); NOT RUN in the full hermetic suite, not re-run in this pass |
| O13 | server `mcp/settings-blank.test.ts` | PASS |
| O14 | server `mcp/client-setup.test.ts`; release `docs-check.test.ts`; `docs check`, `launch claims check`, `ledger check`, `decision check` (all exit 0, 2026-12-19) | PASS |

Not covered by any row: named MCP clients (NOT RUN, slice 07).

---

## Slice 06 detailed design (MCP Gateway 06)

**Branch**: `002-mcp-slice06` (design, hola); implementation in try-hola/apps on a branch of the same
name, plus the hola changes OPEN-1/OPEN-2 decide | **Date**: 2026-12-20 | **Gates**: M04, M06
(catalog half), M08 (catalog support and status), M09 (the pilot's Host, Origin and older-platform
rows; the VM run stays slice 07) | **Tasks**: [tasks-slice06.md](./tasks-slice06.md) (T700–) |
**Artifacts**: [contracts/pilot-bundles.md](./contracts/pilot-bundles.md) (PROPOSED),
[research.md § Slice 06 research](./research.md#slice-06-research-mcp-gateway-06-catalog-pilot-2026-12-20),
[data-model.md § Slice 06](./data-model.md#slice-06), [quickstart.md § Slice 06](./quickstart.md#slice-06).
Anchors verified at hola `aeacd4d`, try-hola/apps `32e16ea`.

Spec answers taken: Clarifications, Session 2026-12-20 (slice 06): the owner's decisions on
Pending 4 (dedicated Omnigraph actor), Pending 6 (gateway-only by default) and Hindsight (include
with disclosure), Q1–Q7, and two questions left **OPEN** for the owner (OPEN-1, OPEN-2 below).
Inputs: the MCP Gateway 06 brief; hola#738 (pilot prerequisites), #761 (index field, out), #744
(upstream 401 body reaches the client, relevant to Hindsight's `direct` mode).

### Scope

**In (try-hola/apps)**: the Omnigraph and Hindsight bundles of
[pilot-bundles.md](./contracts/pilot-bundles.md) (settings, `mcp` blocks, `accepts`, floors, the
compose lines it names); the held-guard narrowed to those two bundles; `MCP_MIN_HOLA_VERSION`; any
validator rule the pilot shows is missing (hola#738 item 3, the reserved/routing service-name
mirror); both READMEs and qualification records; the catalog rollout plan. **In (hola)**: only what
OPEN-1 and OPEN-2 decide (each a generic platform change, no per-app branch), the pilot's Docker-gated
evidence suite, spec/doc updates, and follow-up issues.

**Out**: publishing anything (no merge of the apps pull request, no pre-release version, no tag);
the catalog-index MCP field (#761); more apps or adapters (Gitea and n8n later, Vaultwarden excluded);
a real VM run, real MCP clients, arm64, a public host and the launch verdict (slice 07); changing
either app's upstream tool set (Q6).

### Technical context (slice 06 deltas)

| Item | Value |
|---|---|
| Upstreams | Omnigraph server v0.16.0, Hindsight API 1.2.1 (+ control plane 1.2.1, pgvector 0.8.7-pg18), digests in research.md; unchanged by the pilot |
| Gateway | agentgateway v1.8.1 (unchanged) |
| apps tooling | Node 26 validators (`bin/validate-manifest.mjs`, `validate-catalog.mjs`, `validate-qualification.mjs`, selftests), `bin/build-catalog.sh`; CI `build-and-publish.yml` (publishes a release version on merge, a pre-release from its PR) |
| hola tooling | Bun 1.3.14 (pinned), `bun test`; Docker-gated `*.it.ts` |
| New dependencies | none |
| Storage | none new; the pilot adds env rows to each release manifest (as every bundle setting) and a credential file per consented endpoint (slice 04) |

### Constitution Check (slice 06, before and after design)

| Principle | Before | After design | Notes |
|---|---|---|---|
| I. Traefik default ingress | Pass | Pass | No new route or port; the pilot only **closes** paths on existing routes (Host allow-list, nginx 404). No app joins a platform network |
| II. Remote catalog SSOT | Pass | Pass | Everything MCP-specific lives in the two bundles |
| III. Async lifecycle | Pass | Pass | No new lifecycle step; settings changes go through the existing config/redeploy path |
| IV. Real/Mock | Pass | Pass | No new service; OPEN-1/OPEN-2 changes are inside existing pure functions (`render.ts`, `upgrade-env.ts`) |
| V. Generic primitives | Pass | **Pass only with OPEN-1 (a)/(c) and OPEN-2 (A)/(B)/(C)** | Each option on the table is generic; a per-app Host or per-app upgrade rule in hola would fail this check and is not offered |
| VI. Auth default-on | Pass | Pass | Gateway-only by default; no new bypass; the docs never claim the gateway protects an open direct route |
| VII. Quality gates | Pass | Pass | apps validators + selftests, hola hermetic + Docker-gated pilot suite, docs/claims checks |

### Decisions

- **D06-1 Omnigraph identity (owner decision on Pending 4).** A second actor `hola-mcp` in
  `OMNIGRAPH_SERVER_BEARER_TOKENS_JSON`, token `OMNIGRAPH_MCP_TOKEN` (generated hex 32, `required`).
  The endpoint's `secretEnv` names it; `OMNIGRAPH_TOKEN` is never an MCP `secretEnv`, and a test
  asserts the gateway's credential file never equals it. · Measured to confine (OG-ACT-1…5). ·
  Rejected: the admin token as a disclosed exception (the owner chose the dedicated actor); an
  Omnigraph OIDC identity (needs an issuer and per-principal admission, out of scope).
- **D06-2 Graph access is the operator's graph policy.** The bundle does not change the cluster
  policy or add graph policies (it has no graphs at install, OG-ACT-7). The README shows the rule to
  add per graph (`read`, or `read` + `change`) and says never to add `hola-mcp` to the cluster policy;
  `graph_list` is optional with its disclosure. · No arbitrary global graph access: a graph without
  a policy naming `hola-mcp` refuses it (OG-ACT-2, OG-ACT-6). · Rejected: a bundle-shipped default
  graph policy (there are no graphs to bind; a policy cannot target "all graphs").
- **D06-3 Omnigraph Host allow-list built at start (OPEN-1 decided: option (a), 2026-12-20).** A start-up wrapper allow-lists the
  container's own addresses, plus `HOLA_APP_HOST` only in `direct` mode, then runs the image's own
  entrypoint (OG-HOST-4). Exact entries, never a wildcard, never a disabled check. Valid because the
  gateway sends the target's own `<ip>:<port>` (OPEN-1 (a), decided by the owner 2026-12-20). · Rejected: allow-listing `HOLA_MCP_DOMAIN` (not exposed
  to bundles, client-controlled, and differs from the operator listing's Host, GW-HOST-1).
- **D06-4 Omnigraph closes direct `/mcp` by Host (owner decision on Pending 6).** `gateway-only`
  leaves the public host out of the allow-list: `/mcp` through the public route → 403, REST through
  the same route → 200 (OG-HOST-5). Omnigraph's manifest has no forward-auth bypass, so none is
  touched. · Rejected: a Traefik path exclusion (the manifest's ingress has no path rules; it would be a
  per-app platform change).
- **D06-5 Hindsight credential (owner decision: include with disclosure).** The gateway uses
  Hindsight's MCP-only token: `HINDSIGHT_MCP_TOKEN` (generated) exported as
  `HINDSIGHT_API_MCP_AUTH_TOKEN` in `gateway-only` mode. It cannot use REST (HS-KEY-2) but reaches every
  bank over MCP (HS-KEY-3), and the description, README and qualification record say so in those
  words. · Rejected: the shared REST key (more privilege than needed); a bundle-shipped custom
  tenant extension enforcing banks (custom auth code in a catalog bundle, and the bank is resolved
  after authentication, so the extension could not see it).
- **D06-6 Hindsight closes direct `/mcp` at nginx.** `location /mcp` returns 404 unless the mode is
  exactly `direct`; `bypassPaths` stays `["/v1/","/mcp"]` (removing `/mcp` would break `direct`
  installs' clients) and adds nothing; `/v1/` and the UI unchanged. · Rejected: removing the bypass
  (breaks `direct`); closing in the API (it cannot tell the gateway from nginx).
- **D06-7 Hindsight banks: three fixed slots.** Endpoints `bank1`–`bank3`, `path: "/mcp/{bank}/"`, each
  bound to its own setting with the parameter grammar as `pattern` (so the wizard checks it) and
  `maxLength: 64`; slot 1 required, default `default`; 2 and 3 optional and empty. An empty slot is
  `invalid` (slice 02 rule) — a follow-up issue proposes an "unused" state. · Rejected: one endpoint
  with a list (the contract binds one segment to one value); the root `/mcp/` (multi-bank tools,
  `bank_id` as an argument: no bank confinement through the profile); eight slots (noise).
- **D06-8 Hindsight's gateway target needs `gateway-only`.** One MCP credential at a time upstream
  (HS-KEY-2), so in `direct` mode the gateway's token is not configured and the target answers 401
  (and #744 lets the upstream body reach the client). Said in the setting, the consent text and the
  README; the qualification record lists it as a limitation.
- **D06-9 Upgrade semantics (OPEN-2 decided: option (A), 2026-12-20).** A generic `defaultEnv` field
  `upgradeValue`, applied by `mergeUpgradeAppEnv` only to a key the running release did not declare
  and that declares it. Both `*_MCP_DIRECT_ROUTE` settings default `gateway-only` with
  `upgradeValue: "direct"`; the wrappers above read the setting as before. *Amended 2026-12-20
  (#770):* a key a rollback (or an upgrade) dropped from the active release is remembered as a
  pointer to the release holding its last value (`retainedAppEnv` on the deployment record), and the
  next upgrade that declares it again gives it that value ahead of `upgradeValue` and the default,
  when it still validates. A restore without carry-forward keeps the fresh-install default
  (`gateway-only`, fail closed). See spec.md § Clarifications, Session 2026-12-20 (#770).
- **D06-10 Tool guidance, no upstream narrowing (Q6).** README tables: Omnigraph read-only = its 16
  `readOnlyHint` tools; read-write adds `mutate`, `load`; the branch/commit/blob writes only if the
  graph policy allows them anyway. Hindsight minimal = `retain`, `sync_retain`, `recall`, `reflect`,
  `list_memories`, `get_memory`, `list_tags`; destructive tools (`delete_bank`, `clear_memories`,
  `delete_document`, `delete_mental_model`, `delete_page_node`, `update_bank`) called out.
- **D06-11 Versions and floors.** Omnigraph `0.2.0`, Hindsight `0.3.0` (release versions; minor bumps).
  `minHolaVersion` and `MCP_MIN_HOLA_VERSION` = the first Hola release that honours `mcp@1` and
  carries OPEN-1 (a) (and OPEN-2 (A) if chosen). Unknown today: a merge gate, never a guessed value.
  `upgrade.breaking` stays `false` unless OPEN-2 (C) is chosen, which sets it `true` with notes.
- **D06-12 Held, then ordered rollout (Q4, Q5).** The apps pull request stays a draft and unmerged.
  The held-guard becomes an allow-list of exactly `omnigraph` and `hindsight` (any other bundle or
  example declaring `mcp` still fails). Order: (1) hola release with `mcp@1` + OPEN-1/OPEN-2 changes;
  (2) set the floors to it; (3) owner approval; (4) merge, which publishes; (5) catalog regeneration
  lists them under `gatedVersions` for older hosts. Older-platform behavior is tested against the
  current release candidate (refused at finalize, offered nowhere).
- **D06-13 Evidence suite in hola.** A Docker-gated `mcp-pilot.it.ts` (pattern of `mcp-gateway.it.ts`)
  runs the **real pinned** Omnigraph and Hindsight images from fixture copies of the two pilot bundles'
  `compose.yaml` and `manifest.json` (vendored under `packages/server/src/__tests__/fixtures/mcp/pilot/`, with a hermetic check that
  they equal the apps branch at a pinned commit, as `manifest-agreement.test.ts` pins
  `APPS_FIXTURE_REF`), behind Hola's real `RealMcpGatewayService`, renderer and adapter store, with
  disposable graphs and banks. It proves P3–P10 and P12. The install/upgrade/backup rows that need
  Hola's deployment lifecycle (P11, P13) run on a disposable Hola host from the bundles built locally
  and are recorded in the qualification records as a non-qualifying run.
- **D06-14 Records and docs.** Both READMEs gain an "MCP through Hola" section (what is reachable,
  the two modes, the token's real reach, the operator steps, the tool sets, NOT RUN rows); both
  qualification records gain MCP scenarios and limitations (`shared-mcp-token-reaches-every-bank`,
  `gateway-needs-gateway-only` for Hindsight; `mcp-actor-needs-graph-policy` for Omnigraph; the
  OPEN-1 dependency while it is open) with exact versions and digests. No level changes without a
  qualifying run.
- **D06-15 Follow-up issues** (after a duplicate search with `is:issue`): the gateway passes the
  client's Host to IP-addressed targets (hola; filed whatever OPEN-1's answer, since it is a header
  passthrough today); an "unused" state for an empty optional `params` value (hola); Hindsight's
  MCP-only token is labelled legacy upstream (apps; watch on bump); per-graph identities for
  Omnigraph (several actors, one endpoint each) if a profile must be confined to a graph (apps).
- **D06-16 Nonparticipating apps.** No platform code path changes for an app without `mcp` (OPEN-1 (a)
  touches only rendered targets; OPEN-2 (A) only keys that declare the new field). The pilot suite
  asserts a third deployment without `mcp` renders byte-identical compose and gets no attachment.

### Decided by the owner 2026-12-20 (formerly OPEN-1 and OPEN-2)

**Decisions: OPEN-1 option (a); OPEN-2 option (A).** The option tables are kept as the record of what
was weighed.

**OPEN-1 — the Host the gateway sends an upstream (spec Pending 11).** Measured: v1.8.1 passes the
client's Host to an IP-addressed target (GW-HOST-1); a target policy can set it (GW-HOST-3).

| Option | What changes | Blast radius | Omnigraph |
|---|---|---|---|
| **(a) Recommended**: the renderer sets each target's `Host` to the target's own `<ip>:<port>` (`requestHeaderModifier.set.host`), what any direct HTTP client sends | `packages/server/src/services/core/mcp/render.ts` `renderTarget`; its unit and golden tests; `contracts/gateway-config.md` target entry; `mcp-gateway.it.ts` asserts the Host an upstream sees | Every rendered target; no client-controlled Host reaches an upstream any more; no manifest change; generic | Joins with the D06-3 wrapper |
| (b) The renderer sets a fixed `Host: localhost` | same files | Every target; upstreams that treat `localhost` as trusted could grant more than intended; misreports the origin | Joins without a wrapper |
| (c) No platform change | none | none | **Out of the pilot** (blocker recorded); M04's two-app row not met by slice 06 |

**OPEN-2 — how an upgraded install keeps its direct `/mcp` (spec Pending 12).** Measured by reading
`upgrade-env.ts`: a key the new version introduces gets the new default on upgrade.

| Option | What changes | Blast radius | Fits the owner's decision? |
|---|---|---|---|
| **(A) Recommended**: a generic `defaultEnv` field, e.g. `upgradeValue`: the value an upgrade gives the key when the running release did not declare it, applied in `mergeUpgradeAppEnv` before the default | hola: `AppEnvVar` type, `param-validate` spec rule (must be a valid value of the key), `upgrade-env.ts` + tests, the manifest coercer and agreement row, `docs/MANIFEST_AGREEMENT.md`; apps: schema, validator, reference doc | Only keys that declare it; bundles using it are floored anyway; older hosts never install them | Yes: fresh `gateway-only`, upgrades `direct`, visible in the config view |
| (B) Bundle only: a tri-state `auto` default; a one-shot init infers "existing" from pre-existing app data with no marker and writes the resolved mode to app data | the two bundles | None in hola; hidden per-app state the config view shows as `auto`; a restore of a pre-pilot backup re-infers | Yes, implicitly |
| (C) Upgrades close the route too: `upgrade.breaking: true` and notes telling the operator to set `direct` to keep existing clients | the two bundles | None in hola; existing direct clients stop until the operator acts, after an explicit acknowledgement | Only if the owner amends decision 2 |
| (D) `direct` by default everywhere | the two bundles | none | No (contradicts gateway-only by default) |

Both are decided (above); no task is blocked on them.

### Design by flow

1. **Fresh install, gateway-only.** Wizard shows the new settings (tokens generated, bank 1
   `default`, mode `gateway-only`) and the endpoints for consent (slice 02/05). Omnigraph boots with
   two actors and its own address allowed; Hindsight's API boots with the MCP-only token and nginx
   refuses `/mcp`. The operator enables MCP for the deployment, consents to `graphs` (Omnigraph) or
   `bank1`/`bank2` (Hindsight), grants a profile exact tools, and (Omnigraph) names `hola-mcp` in a
   graph policy.
2. **Upgrade of an existing install** — per OPEN-2. New tokens are minted (`generate`); MCP stays off
   for the deployment until the operator enables it (slice 02); the graph and bank data are kept.
3. **Switching mode** — a settings change and redeploy (existing path); Hindsight's target goes 401 in
   `direct`, Omnigraph's keeps working.
4. **Rotation** — the operator regenerates `*_MCP_TOKEN`; the app is recreated with the new value and
   the gateway's credential file follows (slice 04); the old token is refused upstream (OG-ACT-8).
5. **Rollback** to the published bundle — the old release has no `mcp` block, so its targets are
   withdrawn (slice 03) and its direct route is as before.
6. **Backup/restore** — unchanged hooks; graph policies and banks are app data; tokens are release env;
   a restore leaves MCP off (slice 05 quarantine).

### Files

| Repo | Files |
|---|---|
| try-hola/apps | `src/omnigraph/src/{manifest.json,compose.yaml}`, `src/omnigraph/{package.json,README.md}`; `src/hindsight/src/{manifest.json,compose.yaml}`, `src/hindsight/{package.json,README.md}`; `qualification/{omnigraph,hindsight}.json`; `bin/validate-manifest.mjs` (`MCP_MIN_HOLA_VERSION`, service-name mirror), `bin/validators.selftest.sh` (held-guard allow-list, pilot cases), `bin/build-catalog.selftest.sh`; `docs/contributing/manifest-reference.md`, `README.md` contract row; a rollout note `docs/mcp-pilot-rollout.md` |
| try-hola/hola | OPEN-1 (a): `packages/server/src/services/core/mcp/render.ts` + `__tests__/mcp/render*.test.ts`; OPEN-2 (A): `packages/shared/src/index.ts`, `packages/shared/src/param-validate.ts`, `packages/server/src/services/core/upgrade-env.ts`, coercer/agreement files; `packages/server/src/__tests__/integration/mcp-pilot.it.ts` + `packages/server/src/__tests__/fixtures/mcp/pilot/`; spec 002 docs; `docs/` claims stay "not shipped" |

### Test strategy

- **apps**: validator selftests gain pilot cases (each pilot manifest valid; the held-guard rejects a
  third bundle; a param-bound key without `pattern` warns; `MCP_MIN_HOLA_VERSION` floor checks);
  `bin/build-catalog.selftest.sh` asserts the pilot versions land only in `gatedVersions` and the index
  carries no `mcp` block; `validate-qualification` passes the new scenarios.
- **hola hermetic**: OPEN-1 (a) render tests (every target sets `host` to its own authority, the client
  Host never reaches it); OPEN-2 (A) unit tests of `mergeUpgradeAppEnv` and the spec rule; the
  fixture-sync check for the vendored pilot bundles; the pilot manifests through the real coercer and
  `resolveMcpEndpoints` (three Hindsight slots: one ok, two invalid when empty).
- **hola Docker-gated** `mcp-pilot.it.ts`: rows P3–P10, P12, P14 against the real images. Reported
  NOT RUN when Docker is absent, never passed from a mock.
- **Disposable Hola host**: P11, P13 (install, upgrade from the published bundles, rollback,
  backup/restore, older platform), recorded in the qualification records as a non-qualifying run.

### Merge gates (slice 06)

1. OPEN-1 and OPEN-2 decided by the owner, and their tasks done; or Omnigraph recorded out of the pilot
   under OPEN-1 (c) with the blocker in its record and README.
2. Every P-row PASS with output recorded, or NOT RUN with its blocker; none claimed from a mock.
3. apps: validators, selftests, catalog build, qualification validation green on the pull request;
   the pull request is a **draft**, at release versions, unmerged; no tag, release or publish.
4. hola: `bun run test` green; `docs check`, `launch claims check`, `ledger check`, `decision check`
   exit 0; no claim that MCP aggregation is shipped.
5. Follow-up issues filed after a duplicate search; none as inline markers.

## Slice 06 acceptance (P1–P17)

| Row | Proves | Requirement |
|---|---|---|
| P1 | Both pilot manifests pass the apps schema, `validate-manifest`, the held-guard allow-list, `build-catalog` (versions only under `gatedVersions`, no `mcp` in the index) and `validate-qualification`; a third bundle declaring `mcp` still fails | M04, M10; FR-001 |
| P2 | An older Hola (current release candidate) is never offered a pilot version and refuses one at finalize (`HOLA_VERSION_TOO_OLD`) | M09; § Compatibility |
| P3 | Through the gateway as `hola-mcp`: read and write on a graph whose policy names it; 403 on a graph whose policy does not; 403 `config_manage` on cluster routes; 403 `graph_list`; the gateway's credential file is never the admin token | M06; FR-027–FR-031 |
| P4 | Through the gateway with Hindsight's MCP-only token: read and write in a consented bank; REST with that token → 401; a profile granted `bank1` only cannot list or call `bank2`'s tools; the disclosure text is present in the setting, README and record | M06; FR-049 |
| P5 | One endpoint serves both apps: `tools/list` shows distinct prefixes; `tools/call` read and write on each with disposable data | M04; SC-001 |
| P6 | Two Omnigraph and two Hindsight deployments: four distinct target prefixes; a profile granted one instance cannot reach another | M04; FR-010–011 |
| P7 | Plural banks: `bank1` and `bank2` consented separately; an empty slot is `invalid` and refused at consent; changing a bank setting needs re-consent; an unknown bank is created on first write (documented) | M06; slice 02 params |
| P8 | Host: the upstream sees the target's own address; a foreign Host and any browser `Origin` → 403 at Omnigraph; Hindsight has no Host check (recorded) | M09; FR-027, OPEN-1 |
| P9 | `gateway-only` (fresh install): Omnigraph public `/mcp` → 403 and REST → 200; Hindsight public `/mcp` → 404, `/v1/` → 200 with the REST key, the UI still behind SSO | M06; FR-009 |
| P10 | `direct`: the direct route works with each app's existing credential; Hindsight's gateway target fails 401 and status shows it; docs make no gateway claim for it | M06, M08; FR-009 |
| P11 | Upgrade from the published bundles (Omnigraph 0.1.1, Hindsight 0.2.1): data kept, MCP tokens minted, the direct route as OPEN-2 decides; rollback withdraws the targets and restores the old behavior | M06; § Compatibility |
| P12 | Enable/disable participation; rotation of each `*_MCP_TOKEN`: old token refused upstream, gateway calls continue with the new one | M06; FR-030 |
| P13 | Ordinary lifecycle regression: REST, UI, CLI (`omnigraph` at the matching version), stop/start, backup and restore of graphs, policies and banks; restore leaves MCP off | M08; FR-014 |
| P14 | A deployment without `mcp` is unaffected: byte-identical compose render, no attachment, no target | M03; FR-044 |
| P15 | READMEs and qualification records name the exact tested versions and digests, the limits (token reach, Hindsight mode limit, bank auto-create, OPEN-1 dependency) and every NOT RUN row | M10; FR-043 |
| P16 | Nothing published: draft pull request, release versions, no tag or registry push; rollout plan written | M10 |
| P17 | hola checks green (`bun run test`, docs, claims, ledger, decision); follow-up issues filed after a duplicate search | M10 |

## Slice 06 P-row → test map (2026-12-20)

| Row | Covered by | Result |
|---|---|---|
| P1 | `packages/server/src/__tests__/catalog/pilot-bundles.test.ts` (shape through the real coercers, held guard is in the apps `validators.selftest.sh` / `build-catalog.selftest.sh`) | pass (hola hermetic); apps selftests pass |
| P2 | `packages/server/src/__tests__/catalog/pilot-bundles.test.ts` (`HOLA_VERSION_TOO_OLD`; gated version offered only as the previous one) | pass; floor value is the placeholder `0.11.0`, the named merge blocker |
| P3 | `packages/server/src/__tests__/integration/mcp-pilot.it.ts` P3 rows (Omnigraph, real image and real gateway) | pass |
| P4 | `packages/server/src/__tests__/integration/mcp-pilot.it.ts` HS-KEY and P4 rows (Hindsight, real image) | pass for token separation, bank isolation, profile scope; the setting/README/record disclosure is in the apps PR |
| P5 | `packages/server/src/__tests__/integration/mcp-pilot.it.ts` (both apps behind one gateway, distinct prefixes, tool calls on each) | pass for one instance of each app |
| P6 | `packages/server/src/__tests__/integration/mcp-pilot.it.ts` P6 rows (second Compose project of each app, real images, one gateway) | pass (2026-12-20 review): four distinct prefixes with identical per-app tool sets; per-target `host`; same graph/bank name in two deployments holds separate data; each deployment's MCP token refused by the other; a profile granted only the second deployments cannot call the first ones, and the reverse |
| P7 | `packages/server/src/__tests__/catalog/pilot-bundles.test.ts` (bank grammar, empty slot `invalid`); `mcp-generated-secret.test.ts`; `packages/server/src/__tests__/integration/mcp-pilot.it.ts` (unknown bank created on first use) | pass for the hermetic half and bank auto-create; re-consent on a bank change is slice 02 coverage, not re-run against the bundle |
| P8 | `packages/server/src/__tests__/integration/mcp-pilot.it.ts` P8 row; `render.test.ts`; `mcp-gateway.it.ts` Host row | pass (Omnigraph foreign Host 403, a browser `Origin` 403, own address 200; rendered `host`); Hindsight has no Host check (not asserted) |
| P9 | `packages/server/src/__tests__/integration/mcp-pilot.it.ts` P9 row (Omnigraph); `bin/pilot-bundles.selftest.sh` in apps (Hindsight nginx closure on the real nginx image) | pass for Omnigraph; Hindsight closure proven in apps, not through Traefik; UI behind SSO NOT RUN (no Traefik/Authentik) |
| P10 | `packages/server/src/__tests__/integration/mcp-pilot.it.ts` P10 rows (both apps) | pass: Omnigraph direct admin token 200, Hindsight REST key 200 and gateway MCP token 401 |
| P11 | `packages/server/src/__tests__/catalog/pilot-bundles.test.ts` (upgrade-default and carry-forward via `mergeUpgradeAppEnv`) | config half pass; install/upgrade/rollback on a Hola host NOT RUN (no host) |
| P12 | `packages/server/src/__tests__/integration/mcp-pilot.it.ts` P12 rows (Omnigraph and Hindsight rotation) | pass for both apps (2026-12-20 review): old token refused upstream; after Hola rewrites the credential file the gateway serves with the new token in ~0.3 s with no restart and no profile change, even when the app keeps its address across the recreate (the earlier "re-read only on a new generation" note was a timing artifact of calling immediately); enable/disable participation is slice 04/05 coverage |
| P13 | — | NOT RUN: needs a disposable Hola host |
| P14 | slice 03 `mcp-compose-unchanged.test.ts` (unchanged by this slice) | not re-run against the pilot bundles; NOT PROVEN for them |
| P15 | apps READMEs and `qualification/*.json` | pass (validators); tested versions and NOT RUN rows recorded |
| P16 | apps and hola branches are local; nothing pushed, tagged or published | pass (by construction) |
| P17 | hola gate and release checks (see quickstart § Slice 06 run) | see quickstart |

## Slice 07 detailed design (MCP Gateway 07)

**Branch**: `002-mcp-slice07` (design and implementation, hola); apps changes, if any, on a branch of
the same name | **Date**: 2026-12-27 | **Gates**: M09, M10 (verdict half), and the real-host halves of
M01, M03–M08; SC-001, SC-008, SC-009, SC-011, SC-012, SC-013, SC-014, SC-018 on a real host; FR-042,
FR-043 | **Tasks**: [tasks-slice07.md](./tasks-slice07.md) (T800–) | **Artifacts**:
[research.md § Slice 07 reconciliation](./research.md#slice-07-reconciliation-mcp-gateway-07-2026-12-27),
[data-model.md § Slice 07](./data-model.md#slice-07), [quickstart.md § Slice 07](./quickstart.md#slice-07),
the qualification record `qualification/mcp-qualification.md` (written by T880). Anchors verified at
hola `28cc9c6`, try-hola/apps `11514a8`.

Spec answers taken: Clarifications, Session 2026-12-27 (slice 07), Q1–Q18. **OPEN for the owner**:
Pending 8 (concurrency bound), 13 (#747 token-deletion privilege), 14 (#661/#740 network path), 15
(the release decision), and 16 only if R22's measurement raises it. Inputs: the MCP Gateway 07 brief;
hola#750 items 1–9, #739, #763, #751, #738, #747, #661, #740, #762, #760, #761, and #812/#813
(Settings → MCP guidance, referenced, not duplicated).

### Scope

**In**: freezing one candidate and its pins; the full hermetic suite, manifest agreement across both
repositories and the Real/Mock contract suites at the candidate; every Docker-gated MCP suite on a
real daemon; a new opt-in `mcp` phase of `bin/vm-qualify` (built and self-tested here, run on the
owner's test bench); the real-host rows below; owner-gated real-client and public-exposure rows;
the measurements three owner decisions need (concurrency, network path, private sources); the
docs set and supported-client/exposure matrix; launch-claim accuracy (HC-026, HC-027, HC-097); the
#812 note; the qualification record and traceability; staged, unpublished release material; issue
evidence drafts. **Conditional** (on an owner decision): the ingress in-flight cap (Pending 8 (B)),
the #747 alternatives (Pending 13 (b)/(c)), the #813 enablement panel and the docs/claims flip
(Pending 15 (A)).

**Out**: per-tool-call audit (#762), group bindings (#760), the catalog-index field (#761), a
separate adapter image, encryption at rest and a rename primitive (#751 items 1, 2, 5), Tailscale
exposure of the MCP route, `hola mcp install` (#813's CLI half), a per-target handshake gate (#750
item 6), narrowing the channel (#740, unless Pending 14 (b)), any change to the 45-task core gate or
the release date, and publishing, tagging, announcing or contacting anyone.

### Technical context (slice 07 deltas)

| Item | Value |
|---|---|
| Candidate | the `cli-v*` tag the owner names at freeze (latest today: `cli-v0.11.0-rc.21`); server/web digests from that release |
| Gateway | agentgateway v1.8.1, `sha256:d6298255…b695` (pin file `packages/server/platform-images/agentgateway/Dockerfile`), unchanged |
| Authentik / Traefik | `ghcr.io/goauthentik/server:2025.10`, `traefik:v3.5.6` (tags in `packages/compose/docker-compose.yml`); the pulled digests are recorded at run time |
| Pilot bundles | `ghcr.io/try-hola/omnigraph:0.2.0`, `ghcr.io/try-hola/hindsight:0.3.2` (published, gated at `0.11.0-rc.20`); digests resolved at freeze |
| Harness | `bin/vm-qualify` (spec 011) gains `--phase mcp`; report schema `specs/011-launch-baseline-qualification/contracts/qualification-report.schema.json` phase enum gains `mcp` |
| Tooling | Bun 1.4.5 (pinned), `bun test`; Docker 29.9.3 in the design environment (Docker-gated suites run here); no Proxmox, no tailnet, no public host, no client accounts here |
| New dependencies | none (the conditional Pending 8 (B) uses Traefik's built-in `inFlightReq`) |
| Storage | none new in the product; the qualification record and raw reports under `specs/002-mcp-aggregation/qualification/` |

### Constitution Check (slice 07, before and after design)

| Principle | Before | After design | Notes |
|---|---|---|---|
| I. Traefik default ingress | Pass | Pass | No new route or port; Pending 8 (B) adds a middleware to the existing MCP route only |
| II. Remote catalog SSOT | Pass | Pass | Fixture bundles for the VM come from a throwaway custom catalog source; the official catalog is not changed |
| III. Async lifecycle | Pass | Pass | No new lifecycle step; qualification drives the existing jobs |
| IV. Real/Mock | Pass | Pass | The Real/Mock contract suites are a qualification row (R3); no runtime mock enters a real-host row |
| V. Generic primitives | Pass | Pass | Every conditional change is generic (route middleware, status field, docs); no per-app branch |
| VI. Auth default-on | Pass | Pass | Auth stays mandatory in every exposure; private is not "no auth" |
| VII. Quality gates | Pass | Pass | Core gate untouched; MCP evidence lives outside `docs/release/qualification/` so it cannot change the core verdict |

### Decisions

- **D07-1 Evidence location (Q1).** `specs/002-mcp-aggregation/qualification/` holds
  `mcp-qualification.md` (the record) and `runs/<YYYY-MM-DD>-<candidate>-mcp-<verdict>.json` (raw
  `vm-qualify` reports) plus `runs/<date>-docker-<commit>.md` (Docker lane summaries). Never
  `docs/release/qualification/`: `packages/release/src/decision/inputs.ts` reads every file there.
  T832 makes the harness refuse to write an `mcp`-phase report into that directory and makes
  `decision check` report a problem for one found there (defense in depth; nothing else in the
  decision engine changes). · Rejected: a ledger task for MCP (changes the 45-task gate, which the brief forbids).
- **D07-2 Harness phase (Q2).** `bin/vm-qualify --phase mcp`: excluded from `all` and `full`; one VM;
  Authentik mode; enforced isolation; the test CA; `HOLA_MCP_ENABLED=true` with `mcp` in
  `COMPOSE_PROFILES`; a throwaway TLS `registry:2` on the VM for the two fixture bundles (Q18);
  then the case list in [§ The `mcp` phase](#the-mcp-phase-case-list). Output
  `logs/vm-qualify-mcp/report.json`; the same scrubbing; exit 0/1/3 as today. `--keep` leaves the VM
  running for the owner-gated client rows (teardown recorded as `kept`; the owner destroys it with
  `bin/vm-destroy`). A row needing what the
  run lacks is a critical SKIP with the reason, so the verdict cannot be QUALIFIED without it.
- **D07-3 Freeze (Q3).** T801 writes `qualification/freeze.json` (data-model.md § Slice 07), T802 checks its
  shape, and T840 re-resolves every digest just before the bench run; any difference stops the run.
- **D07-4 Two lanes for the same assertions.** Every security row that can run on a local daemon
  runs first in Docker here (fast, repeatable) and again on the VM (real host, real Traefik, real
  Authentik with trusted TLS). A row passes only on the lane its requirement names; a Docker PASS is
  never reported as real-host evidence.
- **D07-5 Real clients (Q4).** One matrix, one row per client × auth form × exposure, each with the
  client version and the observed callback; harness clients are labelled harness. The record keeps
  NOT RUN rows with their blocker; no claim names a client without a PASS row.
- **D07-6 Measurements for owner decisions.** R20 measures what Pending 8 (A) allows (open slow
  calls under the rate limit, gateway and adapter memory, upstream saturation; #751 item 3 adapter
  latency); R16 is Pending 14's evidence; R22 is Pending 16's trigger. Each result is written into
  the record before the owner is asked, so the decision is made on numbers.
- **D07-7 No duplicate side effects.** The gateway must not retry a `tools/call`; the fixture
  upstream counts invocations per request id, and R20 asserts exactly one under client timeout,
  client abort, upstream slowness and a gateway reload mid-call.
- **D07-8 Claims accuracy now, flip later.** HC-027's "no implementation" and HC-026's direct-route
  sentence are corrected unconditionally (they are wrong today). The supported-feature flip of
  HC-027/HC-097 and the docs headings happens only under Pending 15 (A), in T886.
- **D07-9 Settings → MCP.** #812's note is unconditional (T871). #813's panel is T887, conditional on
  Pending 15 (A); the CLI half stays on #813.

### The `mcp` phase case list

Critical unless marked (n). Cases a given run cannot perform are critical SKIPs.

| Case | Row | What it asserts |
|---|---|---|
| `mcp-freeze-check` | R1 | Pulled images and bundle digests equal `freeze.json` |
| `mcp-stack-up` | R6 | `hola update` with profile `mcp`: gateway and adapter containers healthy, from the candidate's compose bundle and server image |
| `mcp-switch-on` | R6 | `hola mcp enable`; status `on` with the operator switch recorded `on` (#820; a candidate whose enable answer has no `recorded` predates the fix and is noted, not failed), generation applied |
| `mcp-prm-https` | R5 | `/.well-known/oauth-protected-resource` over https names the public resource and the https Authentik issuer (#750 item 1) |
| `mcp-unauth-401` | R11 | No credential → 401 with `WWW-Authenticate`; body carries no tool or schema names |
| `mcp-install-fixtures` | R7 | Fixture A (no auth, colliding tool names) and fixture B (bearer) installed from the throwaway source, consented |
| `mcp-install-pilot` | R7, R23 | Omnigraph 0.2.0 and Hindsight 0.3.2 installed from the official catalog at the frozen digests, consented (bank1, bank2) |
| `mcp-two-installs` | R7 | A second install of fixture A: distinct prefixes |
| `mcp-token-flow` | R8 | `hola mcp profile create`, `grant`, `token create`; SDK v1 and v2 list and call with `X-API-Key` and `Bearer hola_mcp_…` |
| `mcp-oauth-pkce` | R8 | Harness OAuth (pre-registered client, S256, exact callback) against the real Authentik behind trusted TLS; list and call |
| `mcp-namespacing` | R7 | One endpoint lists all four apps' tools with distinct prefixes; one call per app; no collision |
| `mcp-protocol-versions` | R10 | Answer for each of the four `MCP-Protocol-Version` values recorded; a connected client survives a target-set change |
| `mcp-auth-negatives` | R11 | Wrong audience (dashboard token), ID token, expired, forged `x-hola-*`/ext_authz/forwarded headers, guessed tool: refused; upstream counters unchanged |
| `mcp-revocation-10s` | R12 | Token revoke, grant revoke, unbind, profile delete: next call on an open connection with a cached list refused within 10 s; Authentik token deletion observed |
| `mcp-no-passthrough` | R13 | Upstreams record no client credential; the denied target receives zero requests |
| `mcp-redaction` | R14 | Known secret values absent from server/gateway/adapter/Traefik logs, rendered config, `hola doctor` output, support bundle, an export and a backup archive |
| `mcp-malicious-input` | R15 | Bad `mcp` blocks (traversal, encoded traversal, scheme, query, host) refused at finalize; upstream redirect replaced; foreign Host and browser Origin refused; DNS-rebinding Host gets no route; CEL metacharacters in names refused or inert |
| `mcp-reach-negatives` | R16 | From an app's network namespace: gateway admin, adapter, other apps, control plane unreachable by name and address; non-Traefik caller on the app network refused with a valid credential: the front rule closes the connection (CIDR-NETAUTHZ; a 403 is also accepted), and the call never reaches the upstream |
| `mcp-isolation-roundtrip` | R16 | `enforce` → `legacy` (enable refused, attachments gone) → `enforce` (restored), negatives re-run (#739) |
| `mcp-consent-upgrade` | R17 | An upgrade that widens an endpoint needs re-consent; rollback withdraws; nothing widens silently |
| `mcp-restore-nonresurrection` | R17 | Backup, revoke a token, restore by the documented procedure (stack down, volume replaced, stack up): MCP off, revoked token still refused, bindings quarantined |
| `mcp-lifecycle` | R18 | Stop, start, upgrade, rollback, delete of a target app: tools appear/disappear within 10 s; healthy targets keep answering; stale client fails closed |
| `mcp-reload-failure` | R18 | Injected invalid generation refused by `--validate-only`; a withdrawal it carried stays enforced; Hola restart mid-apply reconstructs |
| `mcp-dependency-faults` | R19 | Upstream down, gateway down, adapter down, Authentik down: fail closed as specified; ordinary apps unaffected |
| `mcp-bounds` | R20 | Idle timeout, rate limit, response size, client cancel; exactly one upstream invocation per call; concurrency measurement recorded (n: measurement, not a pass/fail) |
| `mcp-ordinary-apps` | R21 | A non-MCP app installs, reaches, stops and starts with the gateway on, off and stopped; its compose render is unchanged |
| `mcp-private-exposure` | R22 | Private: a private-source client reaches `/mcp`; a public-source client does not; the source address Traefik and the gateway see is recorded (#750 item 5) |
| `mcp-pilot-scope` | R23 | Omnigraph actor confinement and Hindsight bank scope through the real route; fresh install direct `/mcp` closed, upgraded install direct kept (slice 06 P9–P11, P13) |
| `mcp-teardown` (n) | — | Targets withdrawn before containers stop; VM destroyed |

### Where each row runs

| Lane | Rows | Who runs it |
|---|---|---|
| Here (hermetic + Docker, this environment) | R1 (freeze file), R2, R3, R4, R25–R28; the hermetic or Docker halves of R10, R11, R13–R15, R18–R20; the harness build and selftest | implementing session |
| Test bench (`bin/vm-qualify --phase mcp`) | R5–R8, R10–R23 real-host halves | the owner, or a session on the owner's bench with `.devcontainer/mcp.env` |
| Owner-gated | R9 (real clients and accounts), R22 public half (public HTTPS), R24 (arm64 host), Tailscale (not supported, recorded NOT RUN) | the owner |

### Owner decisions (OPEN) and how tasks plug in

| Pending | Always runs | Plugs in when decided |
|---|---|---|
| 8 concurrency | T858 measurement | (A) T860 docs limit; (B) T859 ingress cap, T860 docs; (C) T860 records the release block |
| 13 #747 | T861 record of today's behavior | (a) T862 docs; (b)/(c) T863 |
| 14 network path | R16 cases (T842, T843) | (a) T864 docs + #661 closure draft; (b) T865 stops and records the slice move; (c) feeds 15 |
| 15 release | everything not conditional | (A) T886, T887, T888 (A); (B) T888 (B); (C) T888 (C) |
| 16 private sources | T847 measurement | raised to the owner only if positive |

### Test strategy

- **Hermetic** (`bun run test`, lint, typecheck, format): the full suite at the candidate commit;
  new tests for the harness (phase selection, refusal to write into `docs/release/qualification/`,
  schema), for the vendored pilot fixture re-sync, and for any conditional code change.
- **Cross-repository**: `manifest-agreement.test.ts` against apps `main`; apps validators and
  selftests at `11514a8` or later.
- **Docker lane** (here): `bun run test:integration` and `sudo -E bun run test:integration:root`
  at the candidate commit; new Docker-gated rows only where a VM row has no Docker equivalent yet
  (protocol versions, duplicate side effects, bounds). Dangling anonymous volumes from images
  declaring `VOLUME` are removed in teardown (#750 item 8 remainder).
- **Bench**: `bin/vm-qualify --phase mcp` on the frozen candidate; `--dry-run` and
  `bin/vm-qualify.selftest.sh` here.
- **Owner**: the client matrix and public exposure, from quickstart.md § Slice 07 step 6.

### Merge gates (slice 07)

1. Every R-row PASS with output recorded in the qualification record, or NOT RUN with its blocker;
   none claimed from a mock, a stand-in or a different lane.
2. `bun run lint`, `typecheck`, `test`, `format:check`; `docs check`, `launch claims check`,
   `ledger check`, `decision check` exit 0; the decision report's core verdict unchanged by this
   branch (same unmet conditions, same fingerprint inputs apart from the docs this branch edits).
3. Pending 8, 13, 14 and 15 answered by the owner and recorded in spec.md; the conditional tasks for
   the chosen options done, the others marked not applicable. If the answers are not yet in, the
   decision-independent work (harness, tests, claims accuracy, the #812 note, the record so far) may
   go to review as its own pull request, with the conditional tasks left open.
4. No issue closed, no tag, release, publish or announcement; issue comments only if the
   coordinating session says so.

## Slice 07 acceptance (R1–R28)

| Row | Proves | Requirement | Lane |
|---|---|---|---|
| R1 | Candidate frozen: hola tag, server/web digests, gateway, Authentik, Traefik, pilot and fixture bundle digests, client versions; re-checked before the run | M01, M10 | here + bench |
| R2 | Hermetic suite, lint, typecheck, build green at the candidate commit; manifest agreement against apps `main`; apps validators green; vendored pilot fixtures equal the published bundles | SC-011; FR-001–004 | here |
| R3 | Real/Mock contract suites for the MCP services pass for both implementations | Fixed decision 12 | here |
| R4 | Every Docker-gated MCP suite passes at the candidate (`mcp-gateway`, `mcp-adapter`, `mcp-oauth`, `mcp-gateway-auth`, `mcp-operator`, `mcp-pilot`, `mcp-route-isolation`, `mcp-channel-isolation`) with real Authentik; no leftover volumes | M03, M05, M07 (Docker halves); SC-012–SC-018 | here |
| R5 | Protected-resource metadata over https end to end (#750 item 1) | FR-056; PoC gate 7 | bench |
| R6 | The full stack on a real host: compose profile `mcp`, real `DeploymentService`, real Traefik route, adapter from the server image (#750 item 2) | M04; SC-001 | bench |
| R7 | Two fixtures and two pilot apps through one endpoint: namespaced tools, collisions, two installs, two banks | M04; SC-001, SC-002; FR-010–011, FR-055 | bench |
| R8 | OAuth PKCE with the harness client against real Authentik and trusted TLS; token flow through CLI and SDK in both header forms | M05; SC-009 (harness), SC-010 | bench |
| R9 | Real clients: Claude Code (OAuth and token, private); Claude Desktop/claude.ai, Claude API connector, ChatGPT (public); Cursor, VS Code | M05, M09; SC-009 | owner |
| R10 | Protocol versions old and new answered as measured; a connected client survives a target-set change | FR-047; SC-017 | here + bench |
| R11 | No unauthenticated tool or schema disclosure; wrong audience, ID token, expired, forged headers, guessed tool refused before upstream contact | M05; SC-004, SC-014; FR-020–026, FR-050 | here + bench |
| R12 | Revocation of token, grant, binding and profile within 10 s on an open connection with a cached list; Authentik token deletion | M05; SC-013; FR-057 | bench |
| R13 | No upstream traffic to a denied target; no client credential reaches an upstream | M06; SC-005; FR-027, FR-053 | here + bench |
| R14 | Logs, rendered config, doctor output, support bundle, exports and backups free of secrets | M06; FR-029, FR-031, FR-038 | here + bench |
| R15 | Malformed manifest, SSRF, redirect, path, Host, Origin, DNS rebinding and CEL injection refused or inert | M09; FR-002–004, FR-027 | here + bench |
| R16 | Target network and admin denial on a real host; `enforce` → `legacy` → `enforce` round trip (#739) | M03; SC-012, SC-016, SC-018; FR-044–046, FR-059–061 | bench |
| R17 | Re-consent on widening; rollback withdraws; restore leaves MCP off and does not resurrect revoked credentials | M02, M08; FR-014, FR-048 | bench |
| R18 | Lifecycle including reload failure and interrupted operations; removal fails closed; healthy targets continue | M07; SC-003, SC-006, SC-007, SC-015; FR-012–019, FR-052 | here + bench |
| R19 | Unhealthy upstream, gateway, adapter and Authentik: fail closed as specified; apps unaffected | M07; SC-014; FR-032, FR-037 | here + bench |
| R20 | Timeouts, rate limit, response size, cancel; no duplicate side effect on retry; concurrency and adapter cost measured (Pending 8, #751 item 3) | M09; Pending 8 | here + bench |
| R21 | Ordinary apps unaffected by the gateway on, off or broken | M03; SC-008; FR-044 | bench |
| R22 | Private exposure as specified; public exposure only in an authorized environment; source address behind the proxy measured (#750 item 5); Tailscale NOT RUN and unsupported | M09 | bench + owner |
| R23 | Pilot scoped credentials, graph and bank isolation, direct endpoint behavior on a real host (slice 06 P9–P11, P13) | M06; FR-009, FR-027 | bench |
| R24 | Gateway runtime on arm64 (Omnigraph amd64 only, recorded) | M01; PoC gate 1 | owner |
| R25 | Docs: install, enable/disable, profiles, credentials (issue, revoke, rotate), supported clients and protocol versions, upgrade/rollback/restore, security limits; the client and exposure matrix; HC-026/HC-027 accurate; #812 note | M10; FR-043 | here |
| R26 | M01–M10 and FR-001–FR-061 / SC-001–SC-018 traced to evidence or NOT RUN | M10 | here |
| R27 | Owner decisions 8, 13, 14, 15 recorded; conditional tasks resolved; release material staged privately, conditional | M10 | here |
| R28 | Issue evidence drafts (#145, #661, #739, #747, #750, #751, #763); nothing closed or published | M10 | here |

### Slice 07 R-row → test map (2026-12-27)

Results and blockers are in [qualification/mcp-qualification.md](./qualification/mcp-qualification.md). Bench
rows map to the cases of `bin/vm-qualify --phase mcp` (`bin/lib/mcp-qualify.sh`), which are selftested
against a fake host and have not run on a real one.

| Row | Here | Bench case or owner step |
|---|---|---|
| R1 | `mcp/qualification-freeze.test.ts` | `mcp-freeze-check` |
| R2, R3 | full gates; `catalog/manifest-agreement.test.ts`, `catalog/pilot-bundles.test.ts`, `mcp/service-contracts.test.ts`, `contract/real-services-contract.test.ts` | - |
| R4 | every `mcp-*.it.ts` | - |
| R5–R8 | `mcp-gateway-bounds.it.ts` (R5, stand-in issuer) | `mcp-prm-https`, `mcp-stack-up`, `mcp-switch-on`, `mcp-install-*`, `mcp-two-installs`, `mcp-namespacing`, `mcp-token-flow`, `mcp-oauth-pkce` |
| R9 | - | quickstart § Slice 07 step 6 |
| R10–R15 | `mcp-gateway-bounds.it.ts`, `mcp-adapter.it.ts`, `mcp-oauth.it.ts`, `auth/mcp-secret-sweep.test.ts`, `mcp-auth/decide.test.ts`, `shared/mcp-endpoints.test.ts` | `mcp-protocol-versions`, `mcp-unauth-401`, `mcp-auth-negatives`, `mcp-revocation-10s`, `mcp-no-passthrough`, `mcp-redaction`, `mcp-malicious-input` |
| R16–R21 | `mcp-channel-isolation.it.ts`, `mcp-gateway.it.ts`, `mcp-gateway-bounds.it.ts`, `mcp-route-isolation.it.ts` | `mcp-reach-negatives`, `mcp-isolation-roundtrip`, `mcp-consent-upgrade`, `mcp-restore-nonresurrection`, `mcp-lifecycle`, `mcp-reload-failure`, `mcp-dependency-faults`, `mcp-bounds`, `mcp-ordinary-apps` |
| R22, R23 | `mcp-pilot.it.ts` (R23) | `mcp-private-exposure`, `mcp-pilot-scope`; public half is owner step 6 |
| R24 | - | owner, arm64 host |
| R25–R28 | docs and claims checks, `McpSettings.test.tsx`, the record | - |
