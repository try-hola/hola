---

description: "Task list for slice 04 (MCP Gateway 04): auth adapter, Authentik, profiles, tokens, upstream credentials; and the joint slice 03 + 04 acceptance"
---

# Tasks: MCP Aggregation — Slice 04 (MCP Gateway 04): auth adapter, Authentik, profiles, tokens, upstream credentials

**Input**: Design documents from `specs/002-mcp-aggregation/` — [plan.md § Slice 04 detailed design](./plan.md#slice-04-detailed-design-mcp-gateway-04),
[plan.md § Shared foundation](./plan.md#shared-foundation-for-slices-03-and-04), [plan.md § File ownership](./plan.md#file-ownership-slices-03-and-04),
[plan.md § Joint acceptance](./plan.md#joint-acceptance-slices-03--04), [spec.md](./spec.md) (§ Clarifications, Session
2026-12-17 (slice 04)), [data-model.md § Slices 03 and 04](./data-model.md#slices-03-and-04),
[contracts/auth-adapter-extauthz.md](./contracts/auth-adapter-extauthz.md), [contracts/adapter-store.md](./contracts/adapter-store.md),
[contracts/mcp-access-service.md](./contracts/mcp-access-service.md), [contracts/gateway-config.md](./contracts/gateway-config.md),
[research.md § Slices 03 and 04 research](./research.md#slices-03-and-04-research-mcp-gateway-0304-design-2026-12-17),
[quickstart.md § Slices 03 and 04](./quickstart.md#slices-03-and-04). Foundation and slice 03:
[tasks-slice03.md](./tasks-slice03.md).

**Scope**: slice 04 only, built on the merged shared foundation (tasks-slice03.md T100–T117) and in
parallel with slice 03: the auth adapter program and its compose service; the canonical access
store and `McpAccessService` (profiles, grants, OAuth bindings, tokens, last-used, restore
detection) and its adapter projection; Authentik provisioning and drift check (FR-056) and token
deletion (FR-057); the adapter's `config.json` and introspection secret; upstream credential files;
`HOLA_AUTH_MODE=none`; audit and redaction; the Docker-gated adapter suite and the Authentik-gated
OAuth suite. Also here: the **joint acceptance** (T300–T312) and T246, executed by whichever of
slices 03 and 04 lands second. Out: HTTP routes, SDK, CLI, web and docs claims (slice 05, using the
proposed route table of [contracts/mcp-access-service.md](./contracts/mcp-access-service.md));
rendering, applying and the barrier mechanics (slice 03); bundle identities (slice 06, Owner
Decisions Pending 4).

**Tests**: required. Slice 04's exit gates (plan.md § Slices → Slice 04: M05, M06 platform half,
M07 withdrawal half; SC-004, SC-005, SC-009 (harness), SC-010, SC-013, SC-014; FR-020–FR-028,
FR-030, FR-031, FR-038, FR-040, FR-049, FR-050, FR-053, FR-056, FR-057, plus FR-058's auth half)
each map to at least one task in [§ Requirement map](#requirement-map). Write each outcome's tests
first and see them fail. Docker- and Authentik-gated rows are reported NOT RUN when not run, never
passed from a mock run; the TS SDK harness client is not a real MCP client (SC-009 real clients
stay slice 07).

**Organization**:

| Phase | Outcome (what an operator or client can observe) | Spec story |
|---|---|---|
| 3 | Every request is decided by the private adapter, and it fails closed | US3 |
| 4 | Operators create profiles and grants; nothing is granted until granted | US3 |
| 5 | Named MCP tokens: shown once, hashed at rest, expiring, rotatable, revocable | US3 |
| 6 | OAuth through Authentik, bound per user, revoked on unbinding | US3 |
| 7 | Upstream credentials stay inside Hola, one file per target | US4 |
| 8 | A restore never resurrects access; `HOLA_AUTH_MODE=none` still requires a token | US6, US3 |
| 9 | The real adapter and real Authentik prove the above | US3, US4, US6 |
| Joint (T300–T312) | Joint acceptance with slice 03 on the real gateway | US1, US3, US4, US6 |

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: the spec user story the task serves (table above); Setup, Polish and merge-gate
  tasks carry none
- Paths are repo-relative to `try-hola/hola`
- Hot files take only the hunks [plan.md § File ownership](./plan.md#file-ownership-slices-03-and-04)
  gives this slice (`server.ts:2765-2782`, `provisioner.ts`, the `mcp-auth` compose block,
  `runtime-access.ts`); slice 04 never edits `deployment.ts`, `simple-factory.ts`,
  `packages/shared/src/index.ts`, `middleware/auth.ts`, `compose-validate.ts` or `grant-lifecycle.ts`
- No inline deferral markers in code or docs; anything deferred becomes an item of T251

---

## Phase 1: Setup

- [X] T200 Record slice 04's baseline on the foundation merge commit (`bun run typecheck`, `bun run lint`, `bun run test`, `bun run build`, the four `packages/release` checks) and re-verify the slice 04 anchors (`provisioner.ts:126-160`, `:921`, `:1660`, `:1888`, `:2018`; `server.ts:2720`, `:2765-2782`; `simple-factory.ts:233-241`; `deployment.ts:5056`; `docker-compose.yml:409`); update `specs/002-mcp-aggregation/plan.md` if `main` moved
- [X] T201 [P] Confirm the gated prerequisites: a reachable Docker daemon for `mcp-adapter.it.ts`; the environment `authentik-provision.it.ts` uses, with Authentik `ghcr.io/goauthentik/server:2025.10@sha256:4b4f9ae106dbda902b836aa7a79d2f456b8302f090b862f7ad1bf268402730b2`, for `mcp-oauth.it.ts`; record "available" or NOT RUN with the cause for T240

---

## Phase 2: Foundational (slice 04) — the canonical access store

**Purpose**: the fail-closed store every outcome writes through.

- [X] T202 [P] Write `packages/server/src/__tests__/mcp/access-store.test.ts` (first, failing): absent `config/mcp/access.json` → a new file with a fresh `epoch` and `revision` 0; unreadable or unparseable → `unavailable` (never empty), every mutation `MCP_ACCESS_STORE_UNAVAILABLE`, no projection rewritten; exhaustive parser rejects unknown keys, a duplicate subject binding, a token without `expiresAt`, a malformed verifier; writes are `0600` through `McpFileStore.writePrivateFile` and bump `revision`; serialization is deterministic
- [X] T203 Create `packages/server/src/services/core/mcp/access-store.ts` (`McpAccessFileV1` with `epoch` and `revision`, `McpProfileRecord`, `McpBindingRecord`, `McpTokenRecord` per [contracts/mcp-access-service.md § Canonical store](./contracts/mcp-access-service.md#canonical-store)); make T202 pass

**Checkpoint**: the store fails closed; nothing reads it yet.

---

## Phase 3: Outcome A — every request is decided by the private adapter, and it fails closed (Priority: P1) — US3

**Goal**: the adapter program implements the AGREED decision table (rows 1–14 with 6a, 8a, 14a, the
store and config rows), re-reads its files on change, validates JWTs and introspects, records
last-used, and imports nothing it should not (FR-020, FR-022, FR-023, FR-024 presentation, FR-026
adapter half, FR-038 adapter half, FR-050, D04-1–D04-4).

**Independent test**: run `decide()` over a fixture store and config for each row → the expected
status, `WWW-Authenticate` challenge, `error`, `error_description` and reason code; corrupt
`store.json` → 503 on both credential paths.

### Tests for Outcome A (write first, see them fail)

- [X] T204 [P] [US3] Write `packages/server/src/__tests__/mcp-auth/decide.test.ts`: every row of [contracts/auth-adapter-extauthz.md](./contracts/auth-adapter-extauthz.md) in order (1–14, 6a, 8a, 14a, the store and config rows) with status, challenge header (resource-metadata URL only when `config.json` names one), `error`, `error_description` and reason; the `<id>` lookup and constant-time verifier compare; the principal never taken from a header; a token or subject naming a profile not in `profiles` resolves to `none`; `none` is never barred and grants nothing
- [X] T205 [P] [US3] Write `packages/server/src/__tests__/mcp-auth/store-reader.test.ts`: `store.json` and `config.json` re-read when inode, mtime or size changes (a same-size rewrite through rename is seen); a missing or invalid `store.json` → 503 on both paths with no last-good reuse; a missing or invalid `config.json` → 503 on the OAuth path only; a valid file after a failure is served without restart
- [X] T206 [P] [US3] Write `packages/server/src/__tests__/mcp-auth/jwt.test.ts`: RS256 only (`none` and HS256 refused); exact issuer; exact audience; zero leeway on `exp` and `nbf`; `exp`, `iat`, `sub` required; `scope` must contain `hola:mcp` (an ID token is refused); JWKS from `config.oauth.jwksUrl` only; JWKS unreachable → 503
- [X] T207 [P] [US3] Write `packages/server/src/__tests__/mcp-auth/introspection.test.ts`: POST with client id and `introspection.secret`; cache keyed by `sha256(token)` and bounded by `introspectionCacheMs` ≤ 2000; timeout ≤ 3000 ms → 503; non-2xx → 503; `active: false` → 401; the token is never logged
- [X] T208 [P] [US3] Write `packages/server/src/__tests__/mcp-auth/usage.test.ts`: at most one write per token per 60 s, minute resolution, temp + rename in `/var/lib/hola-mcp-auth/`, unknown ids ignored by the reader
- [X] T209 [P] [US3] Write `packages/server/src/__tests__/mcp-auth/import-boundary.test.ts`: every module under `packages/server/src/mcp-auth/` imports only `node:*`, `jose`, `services/core/mcp/types.ts`, `services/core/mcp/adapter-codec.ts` and its own siblings (transitively)
- [X] T210 [P] [US3] Write `packages/server/src/__tests__/mcp/compose-adapter.test.ts`: `mcp-auth` has profile `mcp`, container name `hola-mcp-auth`, the server image, command `bun src/mcp-auth/main.ts`, `user: "65533:65533"`, `group_add: ["64991"]`, `read_only`, tmpfs `/tmp`, `cap_drop: [ALL]`, `no-new-privileges`, network `hola` only, no `ports:`, no Docker socket, no `hola-data`, mounts `hola-mcp-adapter` ro at `/etc/hola-mcp-auth` and `hola-mcp-usage` rw at `/var/lib/hola-mcp-auth`, a `/healthz` healthcheck

### Implementation for Outcome A

- [X] T211 [US3] Create `packages/server/src/mcp-auth/decide.ts` (pure `decide(input, store, config, now)`); make T204 pass
- [X] T212 [US3] Create `packages/server/src/mcp-auth/store-reader.ts` and `config-reader.ts` (re-read rules, `adapter-codec.ts` parse); make T205 pass
- [X] T213 [US3] Create `packages/server/src/mcp-auth/jwt.ts` and `introspection.ts`; make T206 and T207 pass
- [X] T214 [US3] Create `packages/server/src/mcp-auth/usage.ts` and `log.ts` (one decision line per request: time, correlation id, reason, profile, principal reference, store revision; never a token, verifier, header value or `sub` in clear); make T208 pass
- [X] T215 [US3] Create `packages/server/src/mcp-auth/main.ts` (HTTP on 9001: `POST /check`, `GET /healthz`; all I/O here); make T209 pass
- [X] T216 [US3] Add the `mcp-auth` service block after `authentik-ldap` (`packages/compose/docker-compose.yml:409`); make T210 pass

**Checkpoint**: the adapter decides correctly against fixture files.

---

## Phase 4: Outcome B — operators create profiles and grants; nothing is granted until granted (Priority: P1) — US3

**Goal**: `McpAccessService` profiles and grants with default deny, grant validation, the `all`
acknowledgement, the projection to the adapter store, and `renderProfiles()` for slice 03
(FR-010 profile half, FR-049, D04-5).

**Independent test**: create a profile → it has no grants and the projection lists it with no
token; grant a target of a fixture consent → `renderProfiles()` names it; grant an unknown target →
`MCP_GRANT_TARGET_UNKNOWN`.

### Tests for Outcome B (write first, see them fail)

- [X] T217 [P] [US3] Write `packages/server/src/__tests__/mcp/access.test.ts`: default deny; reserved ids (`none`, `hola-*`) refused; grant validation against current consents (`MCP_GRANT_TARGET_UNKNOWN`); `all` requires `acknowledgedAt`; tool names match `^[A-Za-z0-9_.-]{1,128}$`; a `tools` scope is never widened automatically; a grant of a retired or re-minted id reads `stale` and is not rendered; profile deletion revokes its tokens (`profile-deleted`) and drops its bindings; every mutation writes `access.json`, then `setAccess` (with `source`), then `requestApply('access')`, in that order; one audit event per mutation with no token, verifier or user-to-subject pair; the projection bytes for a fixture state; a fail-closed store refuses every mutation

### Implementation for Outcome B

- [X] T218 [US3] Create `packages/server/src/services/core/mcp/access.ts`: `McpAccessService`, `RealMcpAccessService` and `MockMcpAccessService` — profiles, grants, `renderProfiles()` (`McpProfileSource`), the projection through `McpAdapterStoreWriter.setAccess`, `McpApplyTrigger.requestApply('access')`, audit events; consents read only through public `DeploymentService` methods; make T217 pass
- [X] T219 [US3] Fill the slice 04 wiring hook `packages/server/src/services/core/mcp/runtime-access.ts` (`wireAccessParts` constructs `RealMcpAccessService` and sets the `access` slot); add `McpAccessService` Real/Mock to `packages/server/src/__tests__/contract/real-services-contract.test.ts`; extend `packages/server/src/__tests__/mcp/runtime.test.ts` for a built access slot

---

## Phase 5: Outcome C — named MCP tokens: shown once, hashed at rest, expiring, rotatable, revocable (Priority: P1) — US3

**Goal**: tokens per [contracts/mcp-access-service.md](./contracts/mcp-access-service.md) and spec
Clarifications (slice 04) Q2; never a control-plane credential (FR-024, FR-025, FR-026, SC-010,
D04-6, D04-13).

**Independent test**: create a token → the full value appears once in the result, `listTokens`
shows metadata only; revoke → the projection marks it revoked; present it to the control-plane API
→ 401.

### Tests for Outcome C (write first, see them fail)

- [X] T220 [P] [US3] Write `packages/server/src/__tests__/mcp/access-tokens.test.ts`: `<id>` `[a-z2-7]{12}` and `<secret>` 32 bytes base64url (43 characters) from `crypto.randomBytes`; verifier `sha256:` of the secret text; the full token appears only in `McpTokenCreated`; `listTokens` never returns a verifier or secret; expiry mandatory, default 90 days, 1–365; rotation creates the new token and revokes the old (`rotated`) in one `access.json` write and one projection; revoke; expired tokens report `expired`; `lastUsedAt` folded from `usage.json` by the 60 s timer and by `listTokens`
- [X] T221 [P] [US3] Write `packages/server/src/__tests__/auth/mcp-token-not-control-plane.test.ts`: a valid `hola_mcp_…` token presented as `Authorization: Bearer` and as `X-API-Key` to the control-plane API is refused 401; no provider for `hola_mcp_` is registered in `AuthService` (`simple-factory.ts:233-241`)

### Implementation for Outcome C

- [X] T222 [US3] Add the token methods (`createToken`, `rotateToken`, `revokeToken`, `listTokens`) to `packages/server/src/services/core/mcp/access.ts`; make T220 pass
- [X] T223 [US3] Add the 60 s usage fold to `packages/server/src/services/core/mcp/access.ts` (reads `hola-mcp-usage` read-only through the server mount) and confirm T221 passes with no change outside slice 04's files; a T221 failure means a control-plane provider accepts the token and is a BLOCKER to report, not something to patch in `middleware/auth.ts` from this slice

---

## Phase 6: Outcome D — OAuth through Authentik, bound per user, revoked on unbinding (Priority: P1) — US3

**Goal**: Hola provisions and drift-checks the FR-056 objects, writes the adapter's `config.json`
and introspection secret, and binds OAuth principals per user; unbinding deletes the user's MCP
access tokens (FR-021, FR-022, FR-023, FR-056, FR-057, SC-009 harness, SC-014, D04-7, D04-8).

**Independent test**: with the recorded Authentik API fake, `ensureOAuth()` creates exactly the
FR-056 objects and a second run changes nothing; bind a user → projection entry and group
membership; unbind → projection entry gone first, then membership, then the token deletion call.

### Tests for Outcome D (write first, see them fail)

- [X] T224 [P] [US3] Write `packages/server/src/__tests__/provisioner/mcp-oauth.test.ts` against a recorded Authentik API fake: `ensureMcpResource` creates the public OAuth2 provider and application `hola-mcp` (`per_provider` issuer, `sub_mode: user_uuid`, 5-minute access tokens, strict redirect URIs, scope mapping `hola-mcp-audience` on `hola:mcp` setting `aud`, the PKCE S256 expression policy, the `hola-mcp-users` group policy, no registration capability), looks objects up by name and never by `?managed=` (`provisioner.ts:1660`, hola#730), is idempotent, and corrects drift with a log line; `setMcpAccess` adds and removes group membership; `deleteMcpAccessTokens` calls `/api/v3/oauth2/access_tokens/` for that user only; Mock records calls; None answers "OAuth unavailable"
- [X] T225 [P] [US3] Write `packages/server/src/__tests__/mcp/access-bindings.test.ts`: bind is one profile per user, subject `sha256(user UUID)`; unbind order projection → group → token deletion; an Authentik failure after the projection is reported and retried while the projection already denies; binding is refused when OAuth is unavailable; `ensureOAuth` writes `config.json` (Authentik's IP from `readPlatformAddress`, cache and timeout bounds) and `introspection.secret` through `writeGroupFile` gid 64991, and never logs the secret

### Implementation for Outcome D

- [X] T226 [US3] Add `ensureMcpResource`, `setMcpAccess` and `deleteMcpAccessTokens` to `ProvisionerService` (`packages/server/src/services/core/provisioner.ts:126-160`), the Real implementation after `:921`, the Mock (`:1888+`) and None (`:2018+`); make T224 pass
- [X] T227 [US3] Add `bind`, `unbind`, `listBindings` and `ensureOAuth` to `packages/server/src/services/core/mcp/access.ts`; make T225 pass
- [X] T228 [US3] In `packages/server/src/server.ts:2765-2782` (`initializePlatformAuth`): a separately guarded block beside the LDAP outpost block calling `mcpRuntime.access?.ensureOAuth()` only when the provider is enabled and `HOLA_AUTH_MODE=authentik`; a failure is logged and leaves the OAuth path at 503, never failing startup

---

## Phase 7: Outcome E — upstream credentials stay inside Hola, one file per target (Priority: P1) — US4

**Goal**: `McpUpstreamCredentials` writes `secrets/<targetId>.token` `0440 root:64990` atomically
when the value changes, reports `credential-unavailable` for an empty value, and deletes others
only when slice 03 calls `retain` after confirmation; no value reaches any record, log or payload
(FR-027 secret half, FR-028, FR-030, FR-031, FR-053, FR-029, FR-040 sweep, SC-005 hermetic, D04-9,
D04-12).

**Independent test**: `prepare('t1', 'v1')` → one file, mode `0440`, gid 64990; `prepare('t1', 'v1')`
again → no write; `prepare('t2', undefined)` → `credential-unavailable`; `retain(['t1'])` → others
deleted.

### Tests for Outcome E (write first, see them fail)

- [X] T229 [P] [US4] Write `packages/server/src/__tests__/mcp/upstream-credentials.test.ts`: write only when the bytes differ; temp + `fchown`/`fchmod` + rename (Mock file store order); `undefined` or empty → `credential-unavailable` and no file; `retain(ids)` deletes every other `*.token`; a rollback's `prepare` writes that release's value; the value never appears in a return value, error or log line
- [X] T230 [P] [US4] Write `packages/server/src/__tests__/auth/mcp-secret-sweep.test.ts`: plant synthetic tokens, verifiers' inputs, an introspection secret and upstream secrets; drive create, rotate, revoke, bind, a render (through a Mock gateway), status, export, a backup copy of `hola-data` and every log line; assert none of the planted values appears anywhere except the one owner-only file meant to hold it

### Implementation for Outcome E

- [X] T231 [US4] Create `packages/server/src/services/core/mcp/upstream-credentials.ts` (`RealMcpUpstreamCredentials`, `MockMcpUpstreamCredentials` implementing `McpUpstreamCredentialWriter`: `prepare(targetId, value | undefined)`, `retain(ids)`); make T229 pass
- [X] T232 [US4] Set the `upstreamCredentials` slot in `packages/server/src/services/core/mcp/runtime-access.ts`; make T230 pass

---

## Phase 8: Outcome F — a restore never resurrects access; `HOLA_AUTH_MODE=none` still requires a token (Priority: P2) — US6, US3

**Goal**: start-up restore detection and quarantine per
[contracts/mcp-access-service.md § Restore detection](./contracts/mcp-access-service.md#restore-detection)
(FR-014 restore amendment, D04-10); `none` mode: Hola tokens only, JWT `401 oauth-unavailable`, no
PRM, no binding (FR-058 auth half, D04-11).

### Tests for Outcome F (write first, see them fail)

- [X] T233 [P] [US6] Write `packages/server/src/__tests__/mcp/access-restore.test.ts`: every row of the restore-detection table (absent `access.json`; projection absent or unreadable; other epoch; projection newer; projection older or equal) with the expected action; a quarantine revokes every token (`restore`), drops every binding, keeps profiles and grants, re-mints `epoch`, writes `access.json` before projecting; quarantine runs before the first projection and after the gateway's `barAll`
- [X] T234 [P] [US3] Write `packages/server/src/__tests__/mcp/access-none-mode.test.ts`: under `HOLA_AUTH_MODE=none` `config.json` has no `oauth` block and no resource-metadata URL, `ensureOAuth` is not called, `bind` is refused, tokens work; the adapter answers a JWT `401 oauth-unavailable` (shared fixture with T204)

### Implementation for Outcome F

- [X] T235 [US6] Implement `start(loaded)` and `quarantineAfterRestore()` in `packages/server/src/services/core/mcp/access.ts` (restore detection against `loaded.source`, quarantine, fold usage, project, write `config.json`); make T233 pass
- [X] T236 [US3] Implement the `none` mode branches in `packages/server/src/services/core/mcp/access.ts`; make T234 pass

---

## Phase 9: Docker- and Authentik-gated suites — US3, US4, US6

- [X] T237 [P] Write `packages/server/src/__tests__/integration/mcp-adapter.it.ts` (skips visibly without a daemon): the real adapter process in a container as uid 65533 with group 64991 against real files with real owners; rows 1–8a and the store and config rows against the process; SEC-B-CROSS for the adapter directory (the gateway's uid and group cannot read it; the adapter cannot read `hola-mcp-secrets`); store removed → 503, restored → served without restart; a revocation, an unbinding and a raised bar applied on the next request (TOK-REVOKE shape); `usage.json` written and folded; real owners `root:64991`, `0440`/`2750` (SEC-ROOT-CHOWN-VOLUME)
- [X] T238 [P] Write `packages/server/src/__tests__/integration/mcp-oauth.it.ts` (Authentik-gated with the `authentik-provision.it.ts` pattern): provisioning creates exactly the FR-056 objects and is idempotent; a PKCE S256 login with the TS SDK harness client (SC-009 harness); wrong issuer, wrong audience, ID token, expired and no token refused (SC-004 OAuth rows); introspection revocation ≤ 10 s (SC-013 OAuth); FR-057 deletion; Authentik stopped → OAuth 503, Hola tokens 200 (SC-014); `sub` is the user UUID and the binding matches it (AUTH-SUB-UUID)
- [X] T239 Add `./src/__tests__/integration/mcp-adapter.it.ts` and `./src/__tests__/integration/mcp-oauth.it.ts` to `test:integration` in `packages/server/package.json`
- [X] T240 Run both suites (from `packages/server`) and record daemon version, image digests, command and pass/fail/skip per row; rows not run are NOT RUN with the cause; if AUTH-SUB-UUID fails, record a BLOCKER for OAuth bindings (bindings refused, Hola tokens unaffected) and update spec Clarifications (slice 04) Q1

---

## Phase 10: Polish & cross-cutting concerns

- [X] T241 [P] Update the slice 04 rows of `specs/002-mcp-aggregation/spec.md` § Requirement Traceability with the tests that now cover them (planned rows: [§ Requirement map](#requirement-map))
- [X] T242 [P] Add an Unreleased entry to `CHANGELOG.md` describing the adapter, profiles, tokens and OAuth groundwork, stating MCP aggregation is not shipped (passes the `mcp-shipped` docs rule)
- [X] T243 [P] Record in `specs/002-mcp-aggregation/research.md` § Slices 03 and 04 research the measured results of COND-EXTAUTHZ, CEL-TARGET, DENY-METHODS, AUTH-SUB-UUID, UPSTREAM-401 / NO-REDIRECT and SEC-ROOT-CHOWN-VOLUME from T165, T240 and the joint suite, each as PASS, FAIL or NOT RUN
- [X] T244 Run the slice 04 commands of `specs/002-mcp-aggregation/quickstart.md` § Slices 03 and 04 and record pass/fail/NOT RUN per command
- [X] T245 [P] Re-read [contracts/auth-adapter-extauthz.md](./contracts/auth-adapter-extauthz.md), [contracts/adapter-store.md](./contracts/adapter-store.md) and [contracts/mcp-access-service.md](./contracts/mcp-access-service.md) against the implementation and record any deviation as a contract amendment in the same PR
- [X] T246 (second-landing slice only) Make both `McpRuntime` slots required: remove the optional slots and the `not-built` reason from `packages/server/src/services/core/mcp/runtime.ts`, `packages/server/src/services/core/mcp/types.ts` and `packages/shared/src/index.ts` (the foundation's hunk), and remove the `not-built` withheld reason from the route rule (`routing.ts`, slice 03's hunk) and its tests; executed by whichever of slices 03 and 04 lands second, in the same PR as T300–T312

---

## Merge gates (slice 04) — all must hold before the slice 04 PR merges

- [X] T247 Foundation (tasks-slice03.md T117) merged; full CI green on the slice 04 PR: `bun run typecheck`, `bun run lint`, `bun run test`, `bun run build`, `bun run --cwd packages/release docs check`, `launch claims check`, `ledger check`, `decision check`
- [X] T248 `mcp-adapter.it.ts` and `mcp-oauth.it.ts` run with output recorded in the PR (T240); every row not run is NOT RUN, never passed
- [ ] T249 (open only for T307's BLOCKER; every other row passed 2026-12-18) If slice 04 lands second: T300–T312 and T246 are done in this PR and pass
- [X] T250 No route is emitted before both slots are built and the joint suite has passed (tasks-slice03.md T174); docs keep the "not shipped" claim
- [X] T251 File follow-up issues (not filed by the design pass) for: a separate adapter image if the server image's surface is judged too wide (D04-1); group-level OAuth bindings (only per-user in this feature); real MCP clients and the SC-009 real-client rows (slice 07); the HTTP, SDK, CLI and web surfaces of the access service (slice 05, proposed route table); pilot least-privilege upstream identities (Owner Decisions Pending 4, slice 06); existing public `/mcp` routes (Pending 6) and the UI tool-surface default (Pending 7); encryption at rest of MCP secret files (FR-031, platform-wide); any deferral found while implementing

---

## Joint acceptance (slices 03 + 04, T300–T312)

**Owner**: whichever of slices 03 and 04 lands **second**, in its own PR (tasks-slice03.md T173
points here). **Suite**: `packages/server/src/__tests__/integration/mcp-gateway-auth.it.ts`: Hola's
real gateway service, renderer, adapter and access service, two deterministic fixture MCP servers
(tasks-slice03.md T162), behind Traefik with a throwaway TLS certificate, on a Docker daemon. It is
the gate before any external route; no doc or claim changes before slice 07's verdict. Rows
J1–J12 are [plan.md § Joint acceptance](./plan.md#joint-acceptance-slices-03--04). All tasks share
one file, so none is [P]; write each failing first.

- [X] T300 Create the suite's harness in `packages/server/src/__tests__/integration/mcp-gateway-auth.it.ts` (skips visibly without a daemon; real `RealMcpGatewayService`, `RealMcpAccessService`, adapter container, Traefik with an `openssl` throwaway certificate, two fixture upstreams with request counters) and add it to `test:integration` in `packages/server/package.json`
- [X] T301 [US1] J1: one TLS URL lists and calls tools of both fixtures through a profile granting both (SC-001 harness, M04)
- [X] T302 [US3] J2: two profiles see and call disjoint targets; a guessed or stale tool name never reaches an upstream, by fixture counters (FR-049, SC-004, COND-EXTAUTHZ, CEL-TARGET)
- [X] T303 [US3] J3: no credential, an invalid, an ambiguous and a wrong-profile credential → zero tools and zero upstream requests (SC-004)
- [X] T304 [US3] J4: a Hola token revoked, a profile narrowed and an enablement withdrawn on a connected client holding a cached list → denied within 10 s with zero upstream calls after the denial; repeated with a forced rejected reload, where the barrier alone denies (SC-013, SC-015 second half, FR-026, FR-052)
- [X] T305 [US4] J5: the client's `Authorization`, `X-API-Key` and identity headers never reach an upstream; each upstream secret reaches only its own target (FR-027, SC-005)
- [X] T306 [US3] J6: resources, prompts, tasks, sampling, elicitation and an unknown method are refused with zero upstream contact (DENY-METHODS)
- [ ] T307 (PARTIAL, 2026-12-18: the challenge and location headers are stripped and the redirect is never followed, proven; the upstream's HTTP status and body still reach the client, a BLOCKER recorded as a `test.failing` row because the pinned gateway cannot replace a failed response) [US4] J7: an upstream answering `401` with a challenge, and one answering a redirect, neither leaks to the client nor is followed (UPSTREAM-401 / NO-REDIRECT)
- [X] T308 [US3] J8: tool descriptions and results carrying instructions pass through as data, and no MCP request changes any Hola state (records, grants, profiles, tokens compared before and after)
- [X] T309 [US3] J9: under `HOLA_AUTH_MODE=none` a Hola token works, a JWT gets `401 oauth-unavailable` and public exposure is refused (FR-058)
- [X] T310 [US3] J10: adapter stopped → 503 for every request; restarted → served (FR-050, FL1 and OUT-C2 shape)
- [X] T311 [US6] J11: delete generated state and restart Hola → identical configuration, ids and projection; tokens still valid; the boot bars lifted after confirmation (SC-007)
- [X] T312 [US4] J12: synthetic secrets absent from logs, configuration, exports and status after the whole suite (SC-005, FR-029); then run the suite and record daemon version, image digests, command and pass/fail/skip per row; rows not run are NOT RUN with the cause

---

## Requirement map

Planned, not covered: a row moves to spec.md § Requirement Traceability only when its test exists
and passes. "S03" = tasks-slice03.md.

| Requirement | Tasks |
|---|---|
| M05 | T204, T206, T207, T217, T220, T224, T238, T302, T304 |
| M06 (platform half) | T229, T230, T231, T305, T312 |
| M07 (withdrawal half) | T204 (row 6a/14a), T237, T304 |
| FR-020 authentication before revealing anything | T204, T303 |
| FR-021 protected-resource discovery, Authentik | T204 (challenge), T224, T238 |
| FR-022 issuer, signature, time, MCP claims | T206, T238 |
| FR-023 dashboard / other-app / ID tokens refused | T206, T238 |
| FR-024 named, revocable, profile-bound tokens | T220, T222, T204 |
| FR-025 not a control-plane credential | T221 |
| FR-026 revoked/expired ≤ 10 s, before upstream | T204, T205, T237, T238, T304 |
| FR-027 no client credential forwarded | T305 (with S03 T122 strip lists) |
| FR-028 the active release's upstream credential | T229, T231, S03 T137 |
| FR-029 no secret in logs, events, metadata | T214, T230, T312 |
| FR-030 owner-only, atomic, removed | T229, T231, T237 |
| FR-031 approved secret design (owner-only files) | T229, T237, T251 (encryption at rest) |
| FR-038 audit | T214, T217 |
| FR-040 gated suites; no secret in records | T230, T237, T238, T239 |
| FR-049 profiles, default deny | T217, T218, T302 |
| FR-050 auth adapter, fail closed | T204, T205, T237, T310 |
| FR-053 secret layout B | T225, T229, T237 |
| FR-056 Authentik provisioning, drift check | T224, T226, T238 |
| FR-057 token deletion on access removal | T224, T225, T238 |
| FR-058 (auth half) `none` mode | T234, T236, T309 |
| FR-014 (restore amendment) | T233, T235 |
| SC-004 | T204, T206, T238, T302, T303 |
| SC-005 | T230, T305, T312 |
| SC-009 (harness) | T238 |
| SC-010 | T220, T221, T237 |
| SC-013 | T237, T238, T304 |
| SC-014 | T238 |
| Joint J1–J12 | T300–T312 |

---

## Dependencies & execution order

### Phase dependencies

- **Foundation** (tasks-slice03.md T100–T117) merged first.
- **Setup (1)** → **Foundational (2)**.
- **Outcome A (3)** needs only the foundation's `types.ts` and `adapter-codec.ts`; it can run
  alongside Phase 2.
- **Outcome B (4)** needs Phase 2. **C (5)** needs B (same service file). **D (6)** needs B.
  **E (7)** needs the foundation only (T231) and B for wiring (T232). **F (8)** needs B, C and D.
- **Gated suites (9)** need A–F. **Polish (10)** after 9. **Joint (T300–T312)** needs both slices.
- **Merge gates** last.

### Within each outcome

Tests first and failing → pure modules → service methods → wiring. `access.ts` tasks (T218, T222,
T223, T227, T235, T236) are sequential; `runtime-access.ts` tasks (T219, T232) are sequential.

### Parallel opportunities

- Outcome A tests T204–T210 together, and A's implementation files are independent of each other.
- T224 and T225 together; T229 and T230 together; T233 and T234 together; T237 and T238 together.
- The whole slice runs in parallel with slice 03 after the foundation.

## Parallel example: Outcome A

```bash
# Tests first, in parallel (different files):
Task: "T204 decision table in packages/server/src/__tests__/mcp-auth/decide.test.ts"
Task: "T205 re-read rules in packages/server/src/__tests__/mcp-auth/store-reader.test.ts"
Task: "T206 JWT rules in packages/server/src/__tests__/mcp-auth/jwt.test.ts"
Task: "T207 introspection in packages/server/src/__tests__/mcp-auth/introspection.test.ts"
Task: "T208 usage file in packages/server/src/__tests__/mcp-auth/usage.test.ts"
Task: "T209 import boundary in packages/server/src/__tests__/mcp-auth/import-boundary.test.ts"
Task: "T210 adapter posture in packages/server/src/__tests__/mcp/compose-adapter.test.ts"
```

## Implementation strategy

### MVP first

Phases 1–5 (store, adapter, profiles, tokens): Hola tokens decide access end to end against the
adapter. It is safe to stop there: no route exists until slice 03 is built and the joint suite
passes.

### Incremental delivery

Store → adapter → profiles → tokens → OAuth → upstream credentials → restore and `none` mode →
gated suites → joint acceptance (if second). The route stays withheld throughout.

### Notes

- The parent session owns git; slice 04 is its own PR after the foundation PR.
- Never claim a Docker- or Authentik-gated result from a mock run; report NOT RUN.
- No secret value in any record, payload, log line or public document; synthetic secrets only in tests.
