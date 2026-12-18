---

description: "Task list for the slice 03/04 shared foundation and slice 03 (MCP Gateway 03): gateway service, reconciliation, lifecycle"
---

# Tasks: MCP Aggregation — Shared foundation (slices 03 + 04) and Slice 03 (MCP Gateway 03): gateway service, reconciliation, lifecycle

**Input**: Design documents from `specs/002-mcp-aggregation/` — [plan.md § Shared foundation](./plan.md#shared-foundation-for-slices-03-and-04),
[plan.md § File ownership](./plan.md#file-ownership-slices-03-and-04), [plan.md § Slice 03 detailed design](./plan.md#slice-03-detailed-design-mcp-gateway-03),
[plan.md § Joint acceptance](./plan.md#joint-acceptance-slices-03--04), [spec.md](./spec.md) (§ Clarifications, Session
2026-12-17 (slice 03)), [data-model.md § Slices 03 and 04](./data-model.md#slices-03-and-04),
[contracts/gateway-config.md](./contracts/gateway-config.md), [contracts/adapter-store.md](./contracts/adapter-store.md),
[contracts/auth-adapter-extauthz.md](./contracts/auth-adapter-extauthz.md), [research.md § Slices 03 and 04 research](./research.md#slices-03-and-04-research-mcp-gateway-0304-design-2026-12-17),
[quickstart.md § Slices 03 and 04](./quickstart.md#slices-03-and-04). Slice 04's tasks: [tasks-slice04.md](./tasks-slice04.md).

**Scope**: two pull requests. (1) The **shared foundation** (Phases 1–2, T100–T117): everything
slices 03 and 04 would otherwise both edit; it lands first, on its own, and is complete code with
Real and Mock and tests, not stubs. (2) **Slice 03** (Phases 3–12, T118+): the `mcp-gateway`
service and pin, the renderer, the apply protocol and barrier, the desired set and the target-id
ledger (#737 items 1 and 3), the per-deployment ordering of startup and periodic passes (#737
item 4), lifecycle hooks, the private-by-default route, status and failure isolation, and the
Docker-gated real-gateway suite. The auth adapter, profiles, tokens, OAuth and upstream credential
files are slice 04. HTTP routes, CLI, SDK, web and docs claims are slice 05; bundles 06; the
release verdict 07.

**Tests**: required. Slice 03's exit gates (plan.md § Slices → Slice 03: M03 with 02, M07; SC-002
naming half, SC-003, SC-006, SC-007, SC-012 (c), SC-015, SC-017, SC-018 gateway-call half;
FR-005–007, FR-010–018, FR-030 (gateway side), FR-032, FR-033, FR-037, FR-040, FR-045, FR-047,
FR-051, FR-052, FR-055, FR-058, FR-059, FR-060) each map to at least one task in
[§ Requirement map](#requirement-map). Write each outcome's tests first and see them fail.
Docker-gated rows are reported NOT RUN when not run on a daemon, never passed from a mock run; the
fixture ext_authz in `mcp-gateway.it.ts` is never evidence for an authentication claim.

**Organization**: phases are observable outcomes. Story labels map each to the spec user story it
serves:

| Phase | Outcome (what an operator can observe) | Spec story |
|---|---|---|
| 4 | A pinned, hardened gateway runs on `hola` with no route and a bootstrap that serves nothing | US1 |
| 5 | The target set comes only from Hola's records, with stable ids that are never reused | US2 |
| 6 | Changes apply atomically; a withdrawal is enforced before, and independently of, the reload | US2 |
| 7 | Install, stop, delete, rollback and periodic passes add and remove targets in a safe order | US2 |
| 8 | One private-by-default TLS route, withheld until authentication is built | US1 |
| 9 | The operator sees gateway, target and route state; a gateway failure breaks no app | US5 |
| 10 | Deleting derived state and restarting reproduces the same configuration and ids | US6 |
| 11 | The real gateway proves the above on a Docker daemon | US1, US2, US5, US6 |

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: the spec user story the task serves (table above); Setup, Foundation, Polish and
  merge-gate tasks carry none
- Paths are repo-relative to `try-hola/hola`
- Hot files take only the hunks [plan.md § File ownership](./plan.md#file-ownership-slices-03-and-04)
  gives this slice; two tasks touching the same hot file are never marked [P] against each other
- No inline deferral markers in code or docs; anything deferred becomes an item of T175 (slice 03)
  or T117 (foundation)

---

## Phase 1: Setup (foundation pull request)

**Purpose**: a known-good baseline before any change.

- [X] T100 Record the baseline on the branch base: run `bun run typecheck`, `bun run lint`, `bun run test`, `bun run build`, `bun run --cwd packages/release docs check`, `launch claims check`, `ledger check` and `decision check`; record pre-existing failures with output in the PR description draft; re-read every anchor in plan.md § Shared foundation → Contents (`packages/shared/src/index.ts:487-490`, `simple-factory.ts:74-75`, `:128`, `:170-171`, `:266-268`, `deployment.ts:3754-3763`, `docker-compose.yml:25-31`, `:230-234`, `:411-416`) and update `specs/002-mcp-aggregation/plan.md` if `main` moved

---

## Phase 2: Shared foundation (blocking prerequisites for slices 03 and 04)

**Purpose**: the cross-slice types, the composition point, the group-owned file writer, the
adapter-store writer, the platform address reader and the compose volumes, complete and tested.
The two wiring hooks are the only empty pieces; while they are empty the runtime reports
`not-built` and nothing is served.

**⚠️ CRITICAL**: neither slice's outcome phases start before this phase is merged.

- [X] T101 Create `packages/server/src/services/core/mcp/types.ts`: constants (uids 65532/65533, gids 64990/64991, ports 3000/9001, the five volume names, server-side paths under `/data/runtime/mcp/`, `resolveMcpAuthContainer()` from `HOLA_MCP_AUTH_CONTAINER` default `hola-mcp-auth`); `McpRenderInput`, `McpRenderTarget`, `McpRenderProfile` exactly as [contracts/gateway-config.md § Renderer input](./contracts/gateway-config.md#renderer-input-agreed-2026-12-17); `McpAdapterStoreV1` (with `source`), `McpStoreToken`, `McpStoreSubject`, `McpStoreBar`, `McpAdapterConfigV1`, `McpAdapterUsageV1`, `Sha256Ref` and the grammars `MCP_PROFILE_ID`, `MCP_TOKEN_ID`, `MCP_TOKEN`, `MCP_TOOL_NAME`, `MCP_RESERVED_PROFILE_NONE` exactly as [contracts/adapter-store.md](./contracts/adapter-store.md); interfaces `McpProfileSource`, `McpApplyTrigger`, `McpUpstreamCredentialWriter`, `McpAdapterStoreWriter` (with `load`), `McpFileStore`, `McpGatewayControl` (`beginBoot`, `start`, `stop`, `requestApply`, `withdrawDeployment`, `include`, `status`), `McpAccessControl` (`start(loaded)`, `status`, plus the `McpAccessService` surface of [contracts/mcp-access-service.md](./contracts/mcp-access-service.md)) and `McpRuntime`
- [X] T102 Add the foundation's one hunk to `packages/shared/src/index.ts` directly after `McpProviderState` (`:487-490`): the new `McpProviderState.reason` values (`not-built`, `gateway-absent`, `adapter-absent`, `validate-failed`, `apply-unconfirmed`, `stopped-fail-closed`, `access-store-unavailable`; 2026-12-18, #745: `gateway-stopped`), `McpGatewayStatus`, `McpTargetStatus` (data-model.md §13), `McpToolScope`, `McpProfileGrant`, `McpProfile`, `McpTokenMetadata`, `McpTokenCreated`, `McpSubjectBinding` ([contracts/mcp-access-service.md](./contracts/mcp-access-service.md)); no other hunk in this file in either slice
- [X] T103 [P] Write the foundation's file tests (first, failing): `packages/server/src/__tests__/mcp/adapter-codec.test.ts` (canonical serialization byte-identical across two writes of equal state; key order and sort orders as the contract states; strict parse rejects unknown `version`, unknown keys, a malformed token id, verifier, profile id, timestamp or bar; `source` round-trips), `packages/server/src/__tests__/mcp/file-store.test.ts` (`writeGroupFile` applies gid and mode to the temp file before the rename, `fsync`s, leaves no temp behind when the write, `chown` or rename fails, re-asserts mode on an existing file; `ensureGroupDir` sets `2750`; `writePrivateFile` is `0600`; run with the test process's own gid — the root-only `chown` to 64990/64991 is proven in the Docker-gated suites), `packages/server/src/__tests__/mcp/adapter-store-writer.test.ts` (one write at a time under concurrent callers; `revision` monotonic and seeded by `load()` across a restart; `setAccess` keeps bars and replaces `source`; `raiseBarrier` resolves only after the rename; `lowerBarrier(g)` removes bars ≤ g only; `barAll(g)` bars every profile and every profile a later `setAccess` introduces until `g` is lowered; a failed write throws and leaves the in-memory state unchanged; a verifier never appears in a log line)
- [X] T104 Create `packages/server/src/services/core/mcp/files.ts`: `RealMcpFileStore` (`ensureGroupDir(dir, gid, 0o2750)`, `writeGroupFile(path, bytes, gid, 0o440)` — temp in the same directory, `fchown` + `fchmod` on the open temp, `fsync`, `rename` —, `writePrivateFile(path, bytes)` `0600 root`, `remove`, `list`) and `MockMcpFileStore` (records owner, mode and the order of renames); make T103's file-store tests pass
- [X] T105 Create `packages/server/src/services/core/mcp/adapter-codec.ts` (pure canonical serialize and strict parse of `store.json`, `config.json`, `usage.json`) and `packages/server/src/services/core/mcp/adapter-store-writer.ts` (`RealMcpAdapterStoreWriter` and `MockMcpAdapterStoreWriter` per [contracts/adapter-store.md § Writer protocol](./contracts/adapter-store.md#writer-protocol-mcpadapterstorewriter-foundation): `load`, `setAccess`, `raiseBarrier`, `lowerBarrier`, `barAll`, `current`, in-process mutex, writes through `McpFileStore.writeGroupFile` with gid 64991); make T103's codec and writer tests pass
- [X] T106 [P] Write `packages/server/src/__tests__/mcp/platform-address.test.ts` (table: exactly one running endpoint with that container name, Compose project `hola` and service → `ok` with its IPv4; zero, two, stopped, wrong project, wrong service, empty IPv4 → `{ ok: false, reason }`; never a name) and `packages/server/src/__tests__/mcp/runtime.test.ts` (`createMockMcpRuntime()`: both slots absent → `status()` reports `not-built` for each, `start()` calls `writer.load()` and nothing else; with Mock slots → `load` → `gateway.beginBoot` → `access.start(loaded)` → `gateway.start` in that order, verified by a call log)
- [X] T107 Create `packages/server/src/services/core/mcp/platform-address.ts`: `readPlatformAddress(docker, { network: 'hola', container, project: 'hola', service })` over the existing `networkEndpoints` (`docker.ts:218`), failing closed on anything but one exact match; make T106's address tests pass
- [X] T108 Create `packages/server/src/services/core/mcp/runtime.ts` (`createMcpRuntime(deps)`, `createMockMcpRuntime()`; builds the file store and adapter-store writer, then calls `wireGatewayParts(rt, deps)` and `wireAccessParts(rt, deps)`; `start()` in the order of T106; `status()`), and the two wiring hooks `packages/server/src/services/core/mcp/runtime-gateway.ts` and `runtime-access.ts`, empty in the foundation (they leave their slot absent); make T106's runtime tests pass
- [X] T109 Add the foundation's hunks to `packages/server/src/services/simple-factory.ts` (`:74-75` `Services.mcpRuntime`; `:128` Mock in the test branch; `:170-171` and `:266-268` `createMcpRuntime` in the development and production branches, passed to `RealDeploymentService`), and add `McpRuntime` Real/Mock to `packages/server/src/__tests__/contract/real-services-contract.test.ts`
- [X] T110 Add the constructor hunk to `packages/server/src/services/core/deployment.ts:3754-3763`: accept and store `mcpRuntime?: McpRuntime` after `mcp`; nothing else in `deployment.ts` is the foundation's
- [X] T111 [P] Write `packages/server/src/__tests__/mcp/compose-mcp-foundation.test.ts` (first, failing): the five volumes are declared with explicit `name:` (`hola-mcp-gateway`, `hola-mcp-secrets`, `hola-mcp-adapter`, `hola-mcp-usage`, `hola-mcp-sockets`); the server mounts each under `/data/runtime/mcp/` (`hola-mcp-usage` read-only); the server passes through the eight `HOLA_MCP_*` keys of plan.md § Contents; `mcp-init` has profile `mcp`, image `traefik:v3.5.6`, runs once, sets the owners and modes of [contracts/gateway-config.md § Secret file layout](./contracts/gateway-config.md#secret-file-layout) and writes the bootstrap configuration only when `config.yaml` is absent; no MCP volume is `hola-data`; no `ports:`
- [X] T112 Add to `packages/compose/docker-compose.yml` the five volumes (`:411-416`), the server's five mounts (`:230-234`) and the server `environment:` passthrough of `HOLA_MCP_ENABLED`, `HOLA_MCP_DOMAIN`, `HOLA_MCP_EXPOSURE`, `HOLA_MCP_PRIVATE_SOURCES`, `HOLA_MCP_RATE_LIMIT_PER_MINUTE`, `HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS`, `HOLA_MCP_GATEWAY_CONTAINER`, `HOLA_MCP_AUTH_CONTAINER`
- [X] T113 Add the `mcp-init` one-shot service after `traefik-init` (`docker-compose.yml:25-31`): profile `mcp`, `traefik:v3.5.6`, root, inline script (the bundle ships nothing beside the compose file) setting directory owners and modes per the contract's volume table and writing the generation-0 bootstrap document inline when none exists; make T111 pass
- [X] T114 [P] Add the MCP keys to `packages/compose/.env.example`, commented, default off (`HOLA_MCP_ENABLED=false`) and private (`HOLA_MCP_EXPOSURE` unset), with no wording that claims MCP is shipped
- [X] T115 [P] Extend `packages/server/src/__tests__/auth/credential-boundaries.test.ts`: no MCP volume carries the admin API key, the Docker socket or `hola-data`; `mcp-init` mounts only the five MCP volumes
- [X] T116 Run the foundation's hermetic suites and the repository gates (`bun run typecheck`, `bun run lint`, `bun run test`, `bun run build`, and the four `packages/release` checks); record results in the foundation PR description
- [X] T117 Foundation merge gate: full CI green on the foundation PR; with `HOLA_MCP_ENABLED=true` and no slice built, `McpRuntime.status()` reports `not-built` for both slots, no MCP route file is written, and no MCP container other than `mcp-init` is defined; the docs `mcp-shipped` claim is unchanged; file follow-up issues (not filed by the design pass) for any foundation deferral found while implementing. Slices 03 and 04 cut their branches from this merge commit *(local gate run; CI on the foundation PR is checked by the PR owner)*

**Checkpoint**: both slices can now be built in parallel against the same types, writer and
compose volumes; each edits only its own rows of plan.md § File ownership.

---

## Phase 3: Setup (slice 03)

- [X] T118 Record slice 03's baseline on the foundation merge commit (the T100 commands) and re-verify the slice 03 anchors in plan.md § Slice 03 → Files and § File ownership (`deployment.ts:1350`, `:1403-1420`, `:2728`, `:3129`, `:3418`, `:3876`, `:3902-3921`, `:3945-3970`, `:3985-3995`, `:3997-4004`, `:9782-9798`; `platform-attachments.ts:362-372`, `:409-455`; `routing.ts:166-173`, `:665`, `:842`; `docker.ts:125-249`; `platform-images.ts:23-45`; `mcp-identity.ts:41-58`; `mcp-aggregation.ts:57-189`); update `specs/002-mcp-aggregation/plan.md` if `main` moved
- [X] T119 [P] Confirm the Docker-gated prerequisites for `mcp-gateway.it.ts`: a reachable daemon and pullable `ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695` and `traefik:v3.5.6`; record "available" or NOT RUN with the cause (never a mock substitute) for T165

---

## Phase 4: Outcome A — a pinned, hardened gateway runs with no route and a bootstrap that serves nothing (Priority: P1) — US1

**Goal**: the `mcp-gateway` service exists in the `mcp` profile with the PoC's posture, its image
is pinned in two places that a test keeps equal, and the configuration renderer produces exactly
the agreed document (FR-005, FR-007, FR-047, FR-051, D03-1, D03-2, D03-16).

**Independent test**: render a fixture input of two targets and two profiles → the output equals
the golden file; render the bootstrap → it equals the `mcp-init` inline text and names no target.

### Tests for Outcome A (write first, see them fail)

- [X] T120 [P] [US1] Write `packages/server/src/__tests__/services/mcp-gateway-pin.test.ts`: the pin file `packages/server/platform-images/agentgateway/Dockerfile` parses under the strict `platform-images.ts` rules and equals the compose `mcp-gateway` image reference; `.github/dependabot.yml` watches that directory
- [X] T121 [P] [US1] Write `packages/server/src/__tests__/mcp/compose-gateway.test.ts`: `mcp-gateway` has profile `mcp`, container name `hola-mcp-gateway`, `user: "65532:65532"`, `group_add: ["64990"]`, `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, `pids_limit: 512`, `mem_limit: 512m`, command `-f /etc/agentgateway/config.yaml`, network `hola` only, no `ports:`, no Docker socket, no `hola-data`, the three mounts of the contract (`hola-mcp-gateway` ro, `hola-mcp-secrets` ro, `hola-mcp-sockets`) and `depends_on: mcp-init`
- [X] T122 [P] [US1] Write `packages/server/src/__tests__/mcp/render.test.ts` with golden files under `packages/server/src/__tests__/fixtures/mcp/render/`: the routes form; route name `hola-mcp-g<gen>`; `config` section (unix-socket admin, stats and readiness, `storage readOnly`, `dns.maxTtl 5s`, `enableIpv6 false`); `frontendPolicies.networkAuthorization` from the front CIDRs; `extAuthz` by adapter IP with `failureMode denyWithStatus 503` and only `authorization` and `x-api-key` forwarded; the route strip list (27 names) and per-target strip list (26 names), and no `authorization` strip beside a `backendAuth` target; target `condition: 'extauthz.profile in [...]'`; `mcpAuthorization` rules on `mcp.tool.target` and the unprefixed `mcp.tool.name` for `all` and `tools` scopes; the DENY-METHODS rule set; PRM rendered only when `prm` is present; `localRateLimit` and `responseIdleTimeout`; no retry block anywhere; `statefulMode: stateless`, `prefixMode: always`; `backendAuth.key.file` `/run/secrets/hola-mcp/<targetId>.token`; the never-generated list (no LLM or A2A route, no TCP admin listener, no target named by a service name); grammar refusals for every input field (profile ids, tool names, target ids, paths, ports, IPs) including YAML and CEL injection attempts
- [X] T123 [P] [US1] Write `packages/server/src/__tests__/mcp/bootstrap.test.ts`: `renderBootstrapConfig()` equals byte for byte the inline document `mcp-init` writes in `packages/compose/docker-compose.yml`, names no target and denies `/mcp` with 503
- [X] T124 [P] [US1] Write `packages/server/src/__tests__/docker/mcp-docker-ops.test.ts`: `runEphemeral` builds exactly the argument list of D03-3 (`--rm --network none --user 65532:65532 --group-add 64990 --read-only --cap-drop ALL --security-opt no-new-privileges`, the two read-only volumes, the pinned image, `--validate-only`) and returns exit code and the last stderr line; `networkSubnets('hola')` returns only IPv4 IPAM subnets and fails on an unknown network; `stopContainer`/`startContainer` on Real and Mock

### Implementation for Outcome A

- [X] T125 [US1] Pin the image: `packages/server/platform-images/agentgateway/Dockerfile` (new), `packages/server/src/services/core/platform-images.ts:23-45`, `.github/dependabot.yml:71-80` (the Tailscale pin pattern); make T120 pass
- [X] T126 [US1] Add the `mcp-gateway` service block after `contracts` (`packages/compose/docker-compose.yml:288`) per D03-1; make T121 pass
- [X] T127 [US1] Create `packages/server/src/services/core/mcp/render.ts`: `renderGatewayConfig(input)` per rendering rules 1–9, `renderBootstrapConfig()`, the grammar assertions, `narrowedProfiles(applied, candidate)` and `longToolNames(targetId, names)` (pure); make T122 and T123 pass
- [X] T128 [US1] Add `networkSubnets`, `runEphemeral`, `stopContainer`, `startContainer` to `DockerService` (`packages/server/src/services/core/docker.ts:125-249`), the Real implementation and the Mock; make T124 pass

**Checkpoint**: a gateway can be started by hand with the bootstrap and serves 503; nothing in
Hola starts it or routes to it yet.

---

## Phase 5: Outcome B — the target set comes only from Hola's records, with stable ids never reused (Priority: P1) — US2

**Goal**: the desired set is computed from persisted deployments, consents and the active release
at render time, with addresses read fresh (#737 item 1); target ids are deterministic, re-minted on
a `service` change and never reissued (#737 item 3) (FR-010, FR-011, FR-014, FR-032, FR-055,
FR-059, FR-060, D03-5, D03-8).

**Independent test**: consent `notes` on a fixture deployment, then promote a release that points
`notes` at another service → a new target id, the old one retired, a Mock profile's grant of the
old id `stale`; recreate the container with a new IP → the next render uses the new IP.

### Tests for Outcome B (write first, see them fail)

- [X] T129 [P] [US2] Write `packages/server/src/__tests__/mcp/target-ledger.test.ts`: seed from slice 02 consents on first start; mint; a changed `service` re-mints and retires the old id (`service-changed`); a retired id is never reissued and a derivation landing on one takes the next candidate; revoke → `reserved`, and re-consenting the same service restores the id; endpoint dropped by a release → retired; deployment deleted → retired; writes are `0600` and atomic; an unreadable ledger fails closed with `MCP_TARGET_LEDGER_UNAVAILABLE` and a new consent is refused
- [X] T130 [P] [US2] Extend `packages/server/src/__tests__/services/mcp-identity.test.ts`: the candidate sequence (`deploymentId \0 endpointId`, then `\0 service`, then `\0 service \0 n`), 10 characters extended to 12, determinism, the retired set skipped, alphabet unchanged
- [X] T131 [P] [US2] Write `packages/server/src/__tests__/mcp/desired-targets.test.ts`: `mcpDesiredTargets()` maps `ok` → rendered, `not-running` → `pending`, `multi-replica` → `degraded`, `unreadable` → `degraded`, an FR-060 DNSNames ambiguity → not rendered; a bearer target whose credential writer answers `credential-unavailable` (or whose writer slot is absent) is not rendered; the address is read on each call (the Mock changes the IP between two calls and the second result carries the new IP); excluded deployments, disabled deployments, legacy isolation and unconsented endpoints are omitted; port and path come from the consent snapshot; the order is deterministic
- [X] T132 [P] [US2] Write `packages/server/src/__tests__/deployments/mcp-target-remint.test.ts`: promote with a changed `service` (the `buildMcpConsents` path) and an upgrade through `allocateMcpTargetId` both mint a new id and retire the old; the same service with a changed port or path keeps the id; a grant pinned to the old id reads `stale` through a Mock `McpProfileSource`

### Implementation for Outcome B

- [X] T133 [US2] Create `packages/server/src/services/core/mcp/target-ledger.ts` (`config/mcp/target-ledger.json`, load, seed, mint, reserve, retire; writes through `McpFileStore.writePrivateFile`; read fails closed); make T129 pass
- [X] T134 [US2] Extend `mcpTargetId(deploymentId, endpointId, taken, opts?: { service?: string; retired?: Set<string> })` in `packages/server/src/services/core/mcp-identity.ts:41-58`; make T130 pass
- [X] T135 [US2] In `packages/server/src/services/core/deployment.ts`: `:1350` `takenMcpTargets` reads the ledger; `:1403-1420` `buildMcpConsents` re-mints on a changed `service`; `:2728` `allocateMcpTargetId` re-mints on the upgrade path; make T132 pass
- [X] T136 [US2] In `packages/server/src/services/core/deployment.ts:3418` `performDelete`: retire the deployment's target ids in the ledger
- [X] T137 [US2] Add `mcpDesiredTargets()` after `packages/server/src/services/core/deployment.ts:3876`: `readMcpEndpointAddress` read now; for `bearer`, the value from `readActiveAppEnv` (`:5056`) handed straight to `McpUpstreamCredentialWriter.prepare` and never stored, logged or returned; make T131 pass

**Checkpoint**: the desired set and ids are correct on Mocks; nothing is applied yet.

---

## Phase 6: Outcome C — changes apply atomically; a withdrawal is enforced before the reload (Priority: P1) — US2

**Goal**: the apply protocol of [contracts/gateway-config.md](./contracts/gateway-config.md) steps
1–8 and the adapter barrier of interface 1: validate-only before write, barrier before a narrowing
rename, confirmation by `/api/runtime` and the generation marker, bars lowered only after
confirmation, the gateway stopped as the last resort (FR-015, FR-017, FR-052, SC-015, D03-3,
D03-4).

**Independent test**: on Mocks, narrow a profile and make the reload never confirm → the profile is
barred before the rename, stays barred, status reads `apply-unconfirmed`, retries back off; make
the barrier write fail too → the gateway is stopped and status reads `stopped-fail-closed`.

### Tests for Outcome C (write first, see them fail)

- [X] T138 [P] [US2] Write `packages/server/src/__tests__/mcp/narrowed-profiles.test.ts`: the table of `narrowedProfiles` (target withdrawn, grant removed, `all` → `tools`, tool removed, profile deleted → affected; widening, equal, a new profile → not affected)
- [X] T139 [P] [US2] Write `packages/server/src/__tests__/mcp/gateway-apply.test.ts` on Mocks: validate failure leaves `config.yaml` untouched and status `validate-failed` with the sanitized last line; the barrier is raised before the rename only when `narrowedProfiles` is non-empty; confirmation lowers the bars and only then calls `retain` on the credential writer; an unconfirmed apply keeps the bars and retries with backoff 1 s → 60 s; barrier failure plus no confirmation within 5 s stops the gateway, and the next validating candidate is written, the gateway started and confirmed; `requestApply` calls during a run coalesce into one more run; an identical render (same sha256 as applied) is not re-applied; `gateway-state.json` persists desired and applied generation and hash only *(2026-12-18, owner decision on #745: plus `stoppedForSafety: { at, generation }` while the gateway is stopped for safety, written before the stop; covered by `gateway-failclosed-restart.test.ts` and the restart rows of `mcp-gateway.it.ts`)*; `beginBoot` calls `barAll` at the next generation
- [X] T140 [P] [US2] Write `packages/server/src/__tests__/mcp/admin-client.test.ts` against a unix-socket fixture server: `runtime()` parses `configReload.synchronized` and `lastError`; `configDump()` detects the `hola-mcp-g<gen>` marker; timeouts and non-200 answers are failures, never confirmation

### Implementation for Outcome C

- [X] T141 [US2] Create `packages/server/src/services/core/mcp/admin-client.ts` (Bun `fetch({ unix })` on the admin socket in `hola-mcp-sockets`); make T140 pass
- [X] T142 [US2] Create `packages/server/src/services/core/mcp/gateway.ts`: `McpGatewayService`, `RealMcpGatewayService` and `MockMcpGatewayService` (`beginBoot`, `start`, `stop`, `requestApply`, `withdrawDeployment`, `include`, `status`), the single-flight loop, candidate `.candidate-<gen>.yaml`, validate via `runEphemeral`, barrier, rename, confirm, lower, `retain`, `config/mcp/gateway-state.json`, backoff, stop and start as the last resort; build `McpRenderInput` from `mcpDesiredTargets()`, `McpProfileSource.renderProfiles()` (absent slot → no profiles, so every target condition is empty), `networkSubnets('hola')` and `readPlatformAddress` for the adapter; make T138 and T139 pass
- [X] T143 [US2] Fill the slice 03 wiring hook `packages/server/src/services/core/mcp/runtime-gateway.ts` (`wireGatewayParts` constructs `RealMcpGatewayService` and sets the `gateway` slot); extend `packages/server/src/__tests__/mcp/runtime.test.ts` for a built gateway slot

**Checkpoint**: the protocol is proven on Mocks; the lifecycle does not call it yet.

---

## Phase 7: Outcome D — lifecycle and periodic passes add and remove targets in a safe order (Priority: P1) — US2

**Goal**: targets are added after `compose up` and attachment, withdrawn before every `compose
down`, and startup and periodic passes run through the per-deployment chain so a revoke during a
pass ends detached (#737 item 4) (FR-012, FR-013, FR-016, FR-018, FR-037, D03-6, D03-7).

**Independent test**: with a controllable Mock, start a periodic pass, revoke the consent while the
pass is between snapshot and attach → the deployment ends detached and withdrawn.

### Tests for Outcome D (write first, see them fail)

- [X] T144 [P] [US2] Write `packages/server/src/__tests__/deployments/mcp-gateway-lifecycle.test.ts`: on stop, delete, rollback, teardown and removal (`:9389`, `:9505`, `:4158`, `:10493`) `withdrawDeployment` runs before the detach, which runs before `compose down`, also when `compose down` then fails; a withdrawal that does not confirm in 10 s does not block or fail the job; deploy, start, restart and rollback (`:9465`, `:9604`) include the deployment and call `requestApply('attachment')` after the attachment; a grant change reaches `requestApply` through the chained pass; `mcpRuntime.start()` runs after the first chained startup pass
- [X] T145 [P] [US2] Write `packages/server/src/__tests__/deployments/platform-attachments-periodic.test.ts`: the #737 item 4 race reproduced (a revoke landing mid-pass ends detached); each deployment's target is computed when its chained pass starts; `detachUnclaimed` reads claims after those passes; whole passes stay serialized (`this.running`)

### Implementation for Outcome D

- [X] T146 [US2] In `packages/server/src/services/core/platform-attachments.ts:409-455`: replace `reconcileAll` with `detachUnclaimed(claimedNetworks)` and make `start(interval, fn)` take the pass function
- [X] T147 [US2] In `packages/server/src/services/core/deployment.ts`: `:3997-4004` replace `allPlatformTargets` with `reconcileEveryDeployment()` (each id through `reconcilePlatformAttachments`, then `detachUnclaimed`); `:9782-9798` `startNetworkIsolation` uses it at startup and on the interval, then calls `mcpRuntime.start()`; make T145 pass
- [X] T148 [US2] In `packages/server/src/services/core/deployment.ts`: `:3902-3921` `scheduleMcpReconcile` and `:3945-3970` `reconcilePlatformAttachmentsNow` include the deployment and call `requestApply('attachment')` after every pass
- [X] T149 [US2] In `packages/server/src/services/core/deployment.ts:3985-3995`: `detachPlatformAttachments` calls `withdrawDeployment(id)` first, bounded to 10 s, never throwing into the job; make T144 pass

**Checkpoint**: every lifecycle path keeps the gateway's view in order on Mocks.

---

## Phase 8: Outcome E — one private-by-default TLS route, withheld until authentication is built (Priority: P1) — US1

**Goal**: the MCP route is a separate file-provider core route with path restriction and
`ipAllowList` by default; public only by `HOLA_MCP_EXPOSURE=public`, refused under
`HOLA_AUTH_MODE=none`; emitted only when enabled, the domain is set, both containers exist and
both runtime slots are built (FR-006, FR-007, FR-033, FR-058, D03-9, D03-11, D03-14).

**Independent test**: enable MCP with a domain and only the gateway slot built → no route file and
status `route-withheld: not-built`; build both → the route file names exactly the two paths and the
private ranges.

### Tests for Outcome E (write first, see them fail)

- [X] T150 [P] [US1] Write `packages/server/src/__tests__/routing/mcp-route.test.ts`: `runtime/traefik/mcp.yml` holds router `Host(<domain>) && (Path(\`/mcp\`) || Path(\`/.well-known/oauth-protected-resource/mcp\`))`, `websecure`, the existing TLS block, service `http://hola-mcp-gateway:3000`, no forward-auth and no basicAuth; private adds `ipAllowList.sourceRange` of loopback, RFC 1918 and IPv6 unique-local ranges or `HOLA_MCP_PRIVATE_SOURCES`; public omits it; public under `HOLA_AUTH_MODE=none` is refused; withheld (file removed, reason reported) when the provider is off, the domain is unset, either container is absent, either slot is not built or a setting is invalid; `HOLA_MCP_DOMAIN` is in `reservedCoreHosts`; the per-app and core writers never touch `mcp.yml`
- [X] T151 [P] [US1] Write `packages/server/src/__tests__/mcp/settings.test.ts`: `HOLA_MCP_RATE_LIMIT_PER_MINUTE` default 600, accepted 1–6000; `HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS` default 120, accepted 10–3600; `HOLA_MCP_EXPOSURE` `private` (default) or `public`, anything else (Tailscale included) → route withheld `exposure-unsupported`; `HOLA_MCP_PRIVATE_SOURCES` CIDR grammar; an out-of-range value withholds the route with a named reason, never a silent default

### Implementation for Outcome E

- [X] T152 [US1] Create `packages/server/src/services/core/mcp/settings.ts`; make T151 pass
- [X] T153 [US1] In `packages/server/src/services/core/routing.ts`: `:166-173` reserve `HOLA_MCP_DOMAIN`; new `mcpRouteFromEnv`, `renderMcpRouteConfig` and `RoutingService.emitMcpRoute(route | undefined)` (Real `:665+`, Mock `:842+`); the gateway service calls it after every apply with the withheld reason or the route; make T150 pass

**Checkpoint**: the route exists only when both slots are built; until then nothing is reachable.

---

## Phase 9: Outcome F — the operator sees gateway state; a gateway failure breaks no app (Priority: P2) — US5

**Goal**: `McpGatewayStatus` drives the provider and participation states; failures are
sanitized and isolated; nothing reads them on `/readyz` (FR-016, FR-034/FR-035 source, FR-037,
FR-038 gateway half, SC-006, D03-12, D03-13, D03-15).

**Independent test**: stop the Mock gateway container → provider `degraded: gateway-absent`, one
log line, app install and start succeed, `/readyz` 200.

### Tests for Outcome F (write first, see them fail)

- [X] T154 [P] [US5] Extend `packages/server/src/__tests__/services/mcp-aggregation.test.ts`: provider and participation derive from `McpGatewayStatus` for `not-built`, `gateway-absent`, `adapter-absent`, `validate-failed`, `apply-unconfirmed`, `stopped-fail-closed`, `access-store-unavailable` and healthy; `/readyz` never reads it
- [X] T155 [P] [US5] Write `packages/server/src/__tests__/mcp/gateway-status.test.ts`: last error ≤ 500 characters and run through `redactKnownSecrets` with a planted synthetic upstream secret; `toolNames: 'not-observed'`; `concurrencyBound: 'none'`; barrier count and since; route state and reason; per-target state; one structured audit line per apply (generation, hash prefix, counts, outcome, duration) carrying no secret, token or header value
- [X] T156 [P] [US5] Extend `packages/server/src/__tests__/auth/credential-boundaries.test.ts`: the gateway container never receives the Docker socket, `hola-data`, the admin API key or a host port

### Implementation for Outcome F

- [X] T157 [US5] In `packages/server/src/services/core/mcp-aggregation.ts:57-189`: provider and participation from `McpGatewayStatus`; make T154 pass
- [X] T158 [US5] In `packages/server/src/services/core/deployment.ts:3129` (rollup provider state) and `packages/server/src/services/core/platform-attachments.ts:362-372` (an absent gateway is reported once per state change and the `mcp` row skipped without an error line per pass)
- [X] T159 [US5] Add the status fields and the apply audit line to `packages/server/src/services/core/mcp/gateway.ts`; make T155 pass

---

## Phase 10: Outcome G — deleting derived state and restarting reproduces the same generation (Priority: P2) — US6

**Goal**: the configuration is a pure function of persisted Hola state; derived files are
disposable (FR-014, SC-007, D03-8).

### Tests for Outcome G (write first, see them fail)

- [X] T160 [P] [US6] Write `packages/server/src/__tests__/mcp/restart-reproducible.test.ts`: delete `runtime/mcp/gateway/` and `config/mcp/gateway-state.json`, restart the Mocks → identical config bytes (apart from the generation marker) and identical target ids; a crash between rename and confirmation restarts into `beginBoot` and confirms; the ledger is never derived from the gateway files

### Implementation for Outcome G

- [X] T161 [US6] Make `RealMcpGatewayService.start()` reconstruct only from deployments, the ledger and `McpProfileSource` (never from rendered bytes); make T160 pass

---

## Phase 11: Real-gateway suite (Docker-gated) — US1, US2, US5, US6

**Purpose**: prove slice 03 on the pinned agentgateway with Hola's real reconciler and gateway
service. Authentication is a test-only fixture ext_authz that maps a header to a profile: **no
authentication claim is made from this suite** (joint acceptance T300–T312 makes those).

- [X] T162 [P] Create the fixtures under `packages/server/src/__tests__/fixtures/mcp/`: `upstream/` (a deterministic MCP fixture server: fixed tools, colliding tool names across two instances, per-tool request counters readable by the test, a failure mode, a `401` challenge mode and a redirect mode) and `extauthz/` (test-only ext_authz mapping a header to a profile, never imported by production code — asserted by an import-boundary check in the same test file)
- [X] T163 Write `packages/server/src/__tests__/integration/mcp-gateway.it.ts` (skips visibly without a daemon), one test per row of plan.md § Slice 03 → Test strategy → Docker-gated: validate-only refusal before write (SC-015 first half); forced rejected reload detected, status degraded (RELOAD-2); confirmation by marker; add and remove visible within 10 s on the next discovery request (SC-003); two installs of one fixture app with colliding tool names and distinct prefixes (SC-002 naming half); one failing upstream while healthy calls continue (SC-006); a data-plane call from an app container refused with a valid fixture credential (SC-012 (c)); admin and stats sockets not reachable from an app network (SC-012 (b)); a spoofed alias on an earlier-sorting network while 100% of calls reach the genuine upstream (SC-018 gateway half, FR-059, FR-060); the address re-read after a recreate; exact-name header strip; COND-EXTAUTHZ and CEL-TARGET probes; the bootstrap validates (BOOTSTRAP-VALIDATE); gateway stopped → apps deploy and serve (SC-012 (f), FR-037); delete generated state and restart → identical config bytes and ids (SC-007); stateless serving of current and legacy protocol eras (SC-017); no host ports; real file owners `root:64990` and modes `0440`/`2750` in the named volumes (SEC-ROOT-CHOWN-VOLUME)
- [X] T164 Add `./src/__tests__/integration/mcp-gateway.it.ts` to `test:integration` in `packages/server/package.json`
- [X] T165 Run `bun test ./src/__tests__/integration/mcp-gateway.it.ts` (from `packages/server`) on a Docker daemon and record daemon version, image digests, command and pass/fail/skip per row; rows not run are NOT RUN with the cause. If CEL-TARGET fails, record it as a BLOCKER for `tools` scopes (grants of named tools are then refused at grant time, never widened) and update [contracts/gateway-config.md](./contracts/gateway-config.md) rule 5; if COND-EXTAUTHZ fails, record a BLOCKER for FR-049 and stop before merge

---

## Phase 12: Polish & cross-cutting concerns

- [X] T166 [P] Update the slice 03 rows of `specs/002-mcp-aggregation/spec.md` § Requirement Traceability with the tests that now cover them (planned rows: [§ Requirement map](#requirement-map)); keep SC-002's warning half open (slice 05, owner decision 2026-12-17)
- [X] T167 [P] Add an Unreleased entry to `CHANGELOG.md` describing the gateway service, renderer and lifecycle, stating MCP aggregation is not shipped (passes the `mcp-shipped` docs rule)
- [X] T168 [P] Document `HOLA_MCP_DOMAIN`, `HOLA_MCP_EXPOSURE`, `HOLA_MCP_PRIVATE_SOURCES`, `HOLA_MCP_RATE_LIMIT_PER_MINUTE` and `HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS` in `docs/OPERATIONS.md` as not shipped, worded so `bun run --cwd packages/release docs check` and `launch claims check` pass
- [X] T169 Run the slice 03 commands of `specs/002-mcp-aggregation/quickstart.md` § Slices 03 and 04 and record pass/fail/NOT RUN per command
- [X] T170 [P] Re-read [contracts/gateway-config.md](./contracts/gateway-config.md) against the implementation and record any deviation as a contract amendment in the same PR (never a silent drift); confirm ADR 0008's `mcp` row still describes the attachment

---

## Merge gates (slice 03) — all must hold before the slice 03 PR merges

- [ ] T171 Foundation (T117) merged; full CI green on the slice 03 PR: `bun run typecheck`, `bun run lint`, `bun run test`, `bun run build`, `bun run --cwd packages/release docs check`, `launch claims check`, `ledger check`, `decision check`
- [ ] T172 `mcp-gateway.it.ts` run on a Docker daemon with its output recorded in the PR (T165); every row not run is reported NOT RUN, never passed
- [ ] T173 (open only for T307's BLOCKER, see tasks-slice04.md; T246 and every other joint row done 2026-12-18) If slice 03 lands second: the joint suite [tasks-slice04.md T300–T312](./tasks-slice04.md#joint-acceptance-slices-03--04-t300t312) and T246 (runtime slots required, `not-built` removed) are done in this PR and pass
- [X] T174 No external route: with the access slot not built, a full boot writes no `runtime/traefik/mcp.yml` (asserted by T150), and docs keep the "not shipped" claim (`mcp-shipped`)
- [X] T175 File follow-up issues (not filed by the design pass) for: the tool inventory principal and SC-002's warning half (Owner Decisions Pending 10, decided 2026-12-17: slice 05); the launch decision on the concurrency bound (Pending 8, slice 07); Tailscale exposure of the MCP route (not supported); addressing all core routes by IP (#734 item 1); apps joining `hola` through their own compose sitting inside the front CIDR (#667); a public client appearing private behind a userland proxy (PRIVATE-SOURCES, slice 07); the stack-volume list in `packages/release/src/docs/check.ts:80` if slice 05 documents the MCP volumes; any deferral found while implementing

---

## Joint acceptance (pointer)

The auth-gated real-gateway suite `packages/server/src/__tests__/integration/mcp-gateway-auth.it.ts`
and its `test:integration` entry are tasks **T300–T312** in
[tasks-slice04.md § Joint acceptance](./tasks-slice04.md#joint-acceptance-slices-03--04-t300t312),
together with **T246**. Whichever slice lands **second** executes them in its own PR; if that is
slice 03, they are done here before T173 is checked.

---

## Requirement map

Planned, not covered: a row moves to spec.md § Requirement Traceability only when its test exists
and passes. "F" = foundation task.

| Requirement | Tasks |
|---|---|
| M03 (slice 03 half) | T121, T156, T163 (SC-012 (b)/(c)/(f), SC-018 gateway half), T165 |
| M04 (fixtures half; catalog half is slice 06) | T163 (two installs, colliding names), T301 |
| M07 | T139, T144, T145, T163, T304 |
| FR-005 pinned standalone service, posture | T120, T121, T125, T126, F: T111–T113 |
| FR-006 one TLS hostname, path-restricted core route | T150, T153 |
| FR-007 no browser forward-auth on the route | T150 |
| FR-010 exactly the desired eligible set | T131, T137, T142, T163 |
| FR-011 deterministic, deployment-scoped, collision-safe names | T122, T130, T134, T163 |
| FR-012 add after the release is active | T144, T148 |
| FR-013 remove before teardown | T144, T149 |
| FR-014 startup reconstruction | T129, T160, T161, T163 |
| FR-015 idempotent, serialized, atomic | T139, T142, T145, T147 |
| FR-016 a degraded target fails no app | T154, T158, T163 |
| FR-017 removed targets fail closed for stale sessions | T139, T163, T304 |
| FR-018 visible within 10 s | T163 |
| FR-019 (superseded by FR-047) | T122, T163 |
| FR-030 (gateway side) credential files removed when no longer desired | T139 (`retain` after confirm), T163 |
| FR-032 platform-built target URLs, ambiguity check | T122, T131 |
| FR-033 bounds (pending 8 recorded) | T122, T151, T155 |
| FR-037 gateway failure blocks nothing | T144, T154, T158, T163 |
| FR-040 Docker suites separately gated | T163, T164 |
| FR-045 config confinement, listener isolation | T121, T122 (front CIDR, unix sockets), T163 |
| FR-047 stateless, era-aware | T122, T163 |
| FR-051 configuration hardening | T122 |
| FR-052 validate, confirm, barrier | T139, T140, T142, T163, T304 |
| FR-055 short target id; re-mint; 64-char warning | T129, T130, T155 (warning: slice 05 (owner decision 2026-12-17)) |
| FR-058 default disabled, private by default | T150, T151, F: T114 |
| FR-059 address-based rendering, no bare names | T122, T131, T163 |
| FR-060 DNSNames check, fail closed | T131, T163 |
| FR-061 (gateway half) reserved names hold on the real gateway | T163 (spoofed alias row) |
| SC-002 naming half (warning half: slice 05 (owner decision 2026-12-17)) | T163 |
| SC-003 change visible ≤ 10 s | T163 |
| SC-006 one failing upstream | T163 |
| SC-007 reproducible after deleting derived state | T160, T163, T311 |
| SC-012 (c) data plane refuses app containers | T163 |
| SC-015 config rejection | T139, T163, T304 |
| SC-017 stateless / era | T163 |
| SC-018 gateway-call half | T163 |
| #737 item 1 (fresh address at render) | T131, T137, T163 |
| #737 item 3 (re-mint, no reuse) | T129, T132, T135 |
| #737 item 4 (periodic pass ordering) | T145, T146, T147 |
| Interface 1 (barrier) | F: T103, T105; T138, T139, T142, T304 |

---

## Dependencies & execution order

### Phase dependencies

- **Foundation (1–2)** lands as its own PR before anything else. Inside it: T101 → T102; T103 →
  T104 → T105; T106 → T107, T108; T108 → T109 → T110; T111 → T112 → T113; T114, T115 any time
  after T112; T116 → T117.
- **Slice 03 Setup (3)** after T117.
- **Outcome A (4)** first; **B (5)** needs T128 (Docker) only for its address reads and can
  otherwise start with A; **C (6)** needs A and B; **D (7)** needs C; **E (8)** needs C (the
  gateway calls `emitMcpRoute`); **F (9)** needs C; **G (10)** needs C and B.
- **Real-gateway suite (11)** needs A–E; T162 can start with A.
- **Polish (12)** after 11; **merge gates** last.
- **Joint acceptance (T300–T312)** needs both slices; it belongs to whichever lands second.

### Within each outcome

Tests first and failing → pure helpers → services → `deployment.ts` hunks. `deployment.ts` tasks
(T135, T136, T137, T147, T148, T149, T158) are sequential; `platform-attachments.ts` tasks (T146,
T158) are sequential.

### Parallel opportunities

- Foundation: T103, T106, T111 together; T114, T115 together.
- Outcome A tests T120–T124 together; T125, T126, T127, T128 touch different files.
- Outcome B tests T129–T132 together; T133 and T134 together.
- Outcome C tests T138–T140 together.
- Slice 04 runs entirely in parallel with Phases 3–12 once T117 is merged.

## Parallel example: Outcome A

```bash
# Tests first, in parallel (different files):
Task: "T120 pin equality in packages/server/src/__tests__/services/mcp-gateway-pin.test.ts"
Task: "T121 gateway posture in packages/server/src/__tests__/mcp/compose-gateway.test.ts"
Task: "T122 renderer goldens in packages/server/src/__tests__/mcp/render.test.ts"
Task: "T123 bootstrap equality in packages/server/src/__tests__/mcp/bootstrap.test.ts"
Task: "T124 Docker additions in packages/server/src/__tests__/docker/mcp-docker-ops.test.ts"
```

## Implementation strategy

### Foundation first

Land T100–T117 alone. It changes no behaviour: with MCP enabled it reports `not-built` and serves
nothing, so it is safe to merge before either slice and removes every shared-file conflict.

### MVP for slice 03

Phases 3–6 (A–C): a pinned gateway, a correct desired set and a fail-closed apply protocol on
Mocks. It is safe to stop there: nothing calls the protocol and no route exists.

### Incremental delivery

A (gateway) → B (desired set) → C (apply + barrier) → D (lifecycle) → E (route, still withheld)
→ F (status) → G (restart) → the real-gateway suite. Every step keeps the route withheld until
both slots are built.

### Notes

- The parent session owns git; slices 03 and 04 are separate PRs after the foundation PR.
- Never claim a Docker-gated result from a mock run; report NOT RUN.
- No secret value in any record, payload, log line or public document; synthetic secrets only in tests.

### Run record (2026-12-17)

- **Baseline (T118)**: `bun run test:server` on the foundation commit: 3087 pass, 0 fail, 213 files.
  After slice 03: 3355 pass, 0 fail, 230 files. Web 490, cli 627 (6 skipped, not slice 03), release 452.
- **Docker prerequisites (T119)**: daemon 29.9.3; `ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695`,
  `traefik:v3.5.6` and `mirror.gcr.io/library/node:22-alpine` (fixture runtime) present: available.
- **`mcp-gateway.it.ts` (T165)**: `cd packages/server && bun test ./src/__tests__/integration/mcp-gateway.it.ts`,
  two consecutive runs, 24 pass, 0 fail, 0 skip each. Every container, network and volume it created
  carried the prefix `s03` and was removed. The ext_authz responder is a test-only STUB, not the adapter.
- **Also run**: `mcp-channel-isolation.it.ts` 13 pass; `app-network-isolation.it.ts` 9 pass.
- **T169 (quickstart, slices 03 and 04)**: hermetic suite pass; `mcp-gateway.it.ts` pass; `mcp-adapter.it.ts`,
  `mcp-oauth.it.ts` and `mcp-gateway-auth.it.ts` are slice 04 / joint: NOT RUN here (they do not exist yet);
  repository gates (typecheck, lint, test, build, docs check, launch claims check, ledger check,
  decision check) pass.
- **Left open on purpose**: T171 (CI on the PR), T172 (the run above is to be attached to the PR) and
  T173 (joint suite, only if slice 03 lands second).
