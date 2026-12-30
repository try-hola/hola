# Feature Specification: Aggregated MCP Endpoint

**Feature Branch**: `002-mcp-aggregation`

**Created**: 2026-07-11

**Status**: ~~Draft — ready for planning~~ **Revised in place 2026-12-16** (MCP Gateway 01:
reconciliation with shipped specs 003–022 and the agentgateway/Authentik proofs of concept).
Planned in [plan.md](./plan.md) as slices 02–07; PoC report in [research.md](./research.md);
proposed contracts in [contracts/](./contracts/README.md). ~~Not implemented.~~ *(2026-12-27:
slices 02–06 are implemented and merged, in releases `cli-v0.11.0-rc.19` and later, off by default
and not a supported feature; slice 07 qualifies it and the owner decides its release, Pending 15.)*

**Revised**: 2026-12-16 — see [Clarifications](#clarifications). Superseded text is kept and
struck through; an amendment note that follows a clause takes precedence over it. Requirements no
amendment touches keep their full force. Tracking: try-hola/hola#145 (feature), #661 (declared
attachment, not a shared network).

**Input**: User description: "Add platform-level MCP support to Hola. Applications declare
their MCP endpoint in their bundle manifest. Hola aggregates the tools from every installed,
running MCP-capable application behind one stable endpoint routed by the existing Traefik and
Authentik infrastructure. Installing, upgrading, rolling back, stopping, or deleting an app
updates the aggregate. The proxy owns any credentials needed to call application MCP endpoints.
Use agentgateway for the data plane. For MVP client authentication, support Authentik OAuth with
pre-registered clients and a separately issued MCP API-token fallback."

## Executive Summary

Hola will add a platform-owned `hola-mcp-gateway` service based on the standalone
[agentgateway](https://agentgateway.dev/) container. The service exposes one remote MCP
Streamable HTTP endpoint:

```text
https://<HOLA_MCP_DOMAIN>/mcp
```

Traefik remains the only ingress and terminates TLS. Unlike browser-oriented forward-auth apps,
the MCP route will not use Authentik's Traefik forward-auth middleware. The MCP endpoint itself
acts as an OAuth resource server: unauthenticated clients receive the MCP-standard `401` and
protected-resource metadata, authenticate through Authentik using Authorization Code + PKCE,
and retry with a bearer access token. Because the Authentik version currently pinned by Hola
does not support Dynamic Client Registration, MVP OAuth clients are pre-registered. Named,
revocable Hola MCP access tokens provide a compatibility fallback for clients that cannot use a
pre-registered OAuth client.

> **Amended 2026-12-16.** Every allow/deny decision on the MCP route is made by a Hola-private
> ext_authz **auth adapter** beside the gateway: it validates Authentik OAuth access tokens
> (locally, then by introspection) and Hola-issued MCP tokens (by hash), returns the principal
> and its **connection profile**, and fails closed when Authentik is unavailable. Access is
> default-deny per profile, enforced at discovery and at invocation. MCP is **disabled by
> default** and private unless the operator opts in to public exposure.

~~An app opts in with a top-level `mcp` block in its OCI bundle's `manifest.json`. Hola validates
that declaration, connects only the declared Compose service to a dedicated `hola-mcp` network,
and reconciles an agentgateway target after the deployment reaches its active/running state.~~
**Superseded 2026-12-16 →** An app declares support with `accepts: ["mcp@1"]` and a **plural**
`mcp` block (one entry per internal endpoint, each with a stable `id`). Declaration is support,
not privilege: nothing is reachable until the operator enables the deployment's MCP
participation and consents to its endpoints. While it is enabled, the platform attaches the
gateway to that deployment's default network through the existing declared-attachment reconciler
(as it does Traefik and Authentik; ADR 0008), and reconciles an agentgateway target after the
deployment reaches its active/running state. There is no shared MCP network.
Targets and tools are namespaced by deployment ID, so independently developed apps cannot
collide. When an app leaves the active set, its target is removed before its containers are
stopped whenever possible.

The Hola deployment database and finalized manifests remain the sole source of truth. Generated
agentgateway configuration is derived runtime state, just like generated Traefik configuration.
**Amended 2026-12-16:** "the deployment database" includes the persisted MCP platform state —
enablement, endpoint consents, connection profiles, MCP token verifiers and the target-id
mapping (FR-048, FR-049).

## Clarifications

### Session 2026-12-16 (reconciliation with shipped work + MCP Gateway 01 PoC)

This spec was drafted 2026-07-11 and never planned. Since then specs 003–022 shipped the
substrate it builds on, and MCP Gateway 01 ran two proofs of concept against real containers
([research.md](./research.md); evidence under [poc/](./poc/gateway/README.md)). *(2026-12-17: and a
third, combined one — [poc/combined](./poc/combined/README.md), research.md §3.5.)* This session
records what shipped, the owner's decisions, and the editorial rulings taken from evidence.

**What shipped underneath (condensed; file:line at `da8517b`).**

| Shipped (spec / issue) | Where | Effect on this spec |
|---|---|---|
| Capability contracts: closed table, `provides`/`accepts`, `provisioned` shape, `providerKind: 'platform'`, `acceptorBlock` (ADR 0004, spec 004) | `packages/shared/src/contracts.ts:71-217`; coercion `packages/server/src/services/core/contracts.ts:25-61` | `mcp` becomes the acceptor block of a platform-provided provisioned contract `mcp@1`, modelled on `auth@1` (`contracts.ts:147-155`); a catalog `provides: ["mcp@1"]` is already dropped |
| Plural acceptor participation (ADR 0004 §9, spec 004) | `contracts.ts:410-441` (`backupParticipations`) | Singular `mcp` object → plural `mcp: [...]` with stable `id` |
| Consent freezes the privilege (#496) | `contracts.ts:310-370` | MCP consent snapshots endpoint + credential scope at consent time |
| Per-app networks; platform reach only through a declared-attachment table (spec 012, ADR 0008 **Accepted 2026-12-17**) | `packages/server/src/services/core/platform-attachments.ts:112-148,189-354`; `deployment.ts:3513-3590` | Fixed decision 9 / FR-008 (shared `hola-mcp`) superseded (#661) |
| Contract gateway `hola-contracts` attached under an alias, path-scoped (hola#660) | `packages/compose/docker-compose.yml:267-288` | Precedent for a platform proxy on `hola` plus N app networks |
| Grant lifecycle: add/revoke, `grantHistory`, upgrade delta, revert on unstarted promote (spec 012, spec 014) | `grant-lifecycle.ts:58-100,217-247,366`; `deployment.ts:2560-2717` | Home for MCP enablement/consent; acceptor-side consent does not exist yet (slice 02) |
| Hashed, prefixed, one-time-reveal tokens; opaque sessions (#471, #525) | `services/auth/contract-tokens.ts:46-167`; `session-store.ts:66-72` | Precedent for MCP tokens; MCP tokens must never be registered in the control-plane `AuthService` (`simple-factory.ts:227-235`) |
| Secret redaction (spec 012) | `secret-redaction.ts:23-90` | Reused by MCP status/config surfaces |
| Platform image digest pin (spec 010/013) | `platform-images.ts:23-45` | agentgateway pinned the same way |
| Core-route machinery, host reservation (F07) | `routing.ts:53-75,166-173,185-206,612-662` | MCP route seam; `CoreRoute` is `Host()`-only today |
| Dashboard OIDC: public PKCE, strict redirect, per-app issuer (spec 006) | `provisioner.ts:571-641` | Template for the MCP Authentik provider |
| Manifest field agreement with try-hola/apps (spec 015) | `manifest-contract.ts:1-89`; `docs/MANIFEST_AGREEMENT.md` | `mcp` must be registered in both repos; checker is scalar-only today |
| No secret store; app secrets in release `manifest.json` | `deployment.ts:10129-10133` | Owner decision 4 below |
| Docs claim governance: MCP never presented as shipped | `packages/release/src/docs/check.ts:257-262,334-335` | Slices 05/07 flip claims only on a shipped verdict |
| No MCP code exists | `grep -ri mcp packages/` finds only the docs claim checker and launch-claims tests | Everything below is design, not behaviour |

**Owner decisions (2026-12-16).**

- Q: How should Hola's MCP gateway check the credentials agents present (Authentik OAuth tokens
  and Hola-issued MCP tokens)? → A: **A Hola-private ext_authz auth adapter beside the gateway
  makes every allow/deny decision.** OAuth access tokens are validated locally and by Authentik
  introspection; Hola MCP tokens by hash; both `X-API-Key: hola_mcp_…` and
  `Authorization: Bearer hola_mcp_…` are accepted; ambiguous credentials are refused; the adapter
  fails closed if Authentik is down; the gateway no longer needs a reachable JWKS to start.
  Native-only was rejected. Revocation targets from the PoC: OAuth ≈2 s (RV3), Hola tokens
  milliseconds (RV4); the ≤ 10 s requirement is kept. (research.md Decision 1; FR-050.)
- Q: How should the gateway reach only the service an app declares, and not the app's other
  services? → A: **Match Authentik's approach.** The gateway is a platform container attached by a
  new declared-attachment row (reason `mcp`) in the existing `PlatformAttachmentReconciler`
  (`desiredAttachments`, `platform-attachments.ts:138`): `docker network connect` to the app's
  default network only while that deployment's MCP participation is operator-enabled; never a
  shared network. **Consequence:** like Authentik and Traefik, the gateway can reach every service
  on that app's network; confinement to the declared service/port/path is enforced by Hola-generated
  gateway configuration that apps cannot influence, and negative reach tests are mandatory gates
  (other apps unreachable; gateway admin/stats/readiness unreachable from app networks via unix
  sockets and the front-CIDR rule; deployment-unique upstream host names). Compose-injected
  per-app MCP networks and runtime per-service connects were considered and not chosen.
  (Decision 2; FR-044, FR-045.)
- Q: If a host still runs `HOLA_APP_NETWORK_ISOLATION=legacy`, may MCP be enabled? → A: **No.**
  MCP cannot be enabled until the host is isolated; status says why. (Decision 3; FR-046.)
- Q: Where are MCP secrets stored (upstream credentials, hashed MCP tokens)? → A: **New
  owner-only secret files** (`0600` files, `0700` directories, readable by Hola), separate from
  release manifests; one upstream credential file per target, mounted read-only into the gateway;
  MCP token verifiers in Hola state. Migrating other app secrets out of release manifests is a
  later follow-up, out of scope here. (Decision 4; FR-053.) *(File modes decided 2026-12-17: layout
  B, see Session 2026-12-17 below; the `0600`/`0700` wording above is superseded by it.)*
  *(PoC note 2026-12-17 — not a new decision: the combined PoC measured that a `0600` file owned
  by Hola's uid is **not readable** by the gateway's uid 65532 (SEC-LITERAL: `--validate-only`
  fails with `Permission denied`), so the mode wording cannot be implemented as written. Two
  owner-only arrangements were measured to work; the owner chose layout B on 2026-12-17 (see
  Session 2026-12-17 below; ~~Owner Decisions Pending 9~~). [poc/combined](./poc/combined/README.md).)*

### Session 2026-12-17 (owner decisions)

- Q: Who can reach the MCP endpoint once it is enabled? → A: **Private by default, public as an
  explicit opt-in.** MCP stays disabled until the operator enables it. When enabled it is reachable
  on the LAN/tailnet only, which serves Claude Code and other local clients. Public exposure of the
  MCP endpoint (and of the Authentik routes it needs) is a separate, explicit switch with a
  warning. Authentication is always required, whatever the exposure. Hosted clients (claude.ai,
  ChatGPT, the Claude API connector) need the public opt-in. (Resolves Owner Decisions Pending 1;
  FR-006, FR-044; slice 05 exposure surface.)
- Q: What may someone who signs in through Authentik do by default? → A: **Nothing until
  granted.** A sign-in grants no tools, and that includes admins. The operator creates connection
  profiles and assigns each to an Authentik group (for example `hola-mcp-<profile>`); only members
  of an assigned group get that profile's tools. No group, `hola-admins` included, maps to a
  profile implicitly. (Resolves Owner Decisions Pending 2; slice 04 provisioning defaults.)
- Q: What file layout holds MCP credential files so the gateway can read them and nothing else
  can? → A: **Option B, per-consumer group.** Credential files are mode `0440` in directories of
  mode `2750`, owned `root:<per-consumer group>`; the gateway container joins that group via
  `--group-add` (the adapter likewise for its own group). Files are written atomically (temp +
  rename, owner and mode applied to the temp file before the rename), so hot reload never sees a
  partially written or wrongly-moded file. The alternative of `chown`ing files to each consumer's
  uid (`0400`/`0700`) is not chosen (research.md Decision 4). (Resolves Owner Decisions Pending 9;
  FR-053; slice 03 mount, slice 04 writer.)
- Q: Is the isolation model MCP builds on accepted? → A: **Yes, ratified.** ADR 0008 (including its
  MCP amendment and the `mcp` attachment row), constitution 2.2.0 (Principle I: apps never join
  the shared `hola` network) and ADR 0004 §14 (`mcp@1`) are accepted as of 2026-12-17. The
  constitution amendment is applied to `.specify/memory/constitution.md`. The real-host
  validation of ADR 0008 is a separate open item and is not claimed. (Resolves Owner Decisions
  Pending 3; FR-043.)

**Editorial rulings from evidence (2026-12-16).** Each is recorded as decided, with its evidence
in [research.md](./research.md) §4–§5.

| Ruling | Evidence |
|---|---|
| Pin `ghcr.io/agentgateway/agentgateway:v1.8.1` by index digest `sha256:d6298255…b695`; Authentik stays on `2025.10` (qualified as 2025.10.4, index `sha256:4b4f9ae1…30b2`); Traefik `v3.5.6` | INV-*, ISO-5; auth §Versions |
| `mcp.statefulMode: stateless`; drop "send `list_changed` on config change"; protocol requirements are version-aware: aggregate era = lowest common revision across upstreams; 2026-07-28 end to end only when every upstream supports it | SESS-4, SESS-5, SESS-6, ERA-1, ERA-4 |
| Mandatory hardening: client credential headers stripped on every target (contract-tested); admin/stats/readiness on unix sockets; `storage.mode: readOnly`; read-only config mount; `failureMode: failOpen`; `prefixMode: always` with short `[a-z0-9]` target ids and a status warning for tool names over 64 characters; `responseIdleTimeout` + `localRateLimit`; `enableIpv6: false` where the host has no IPv6 | UPAUTH-2a/2b, ISO-2b, ADMIN-1/2, FAILC-1, AGG-2/3, TIME-1/2, RATE-1 |
| Pre-validate the generated config with the pinned image `--validate-only` (secret files mounted) before an atomic write; then gate MCP readiness on the admin `configReload` status. There is no native generation acknowledgement; a rejected config keeps the old one, so revocation must not depend on a reload that might be rejected — the adapter makes per-request authorization independent of reloads, and grant withdrawals that need a reload apply a fail-closed barrier until confirmed | CFG-VALIDATE, RELOAD-2, ADMIN-1, RV3, RV4 |
| Registration: one pre-registered public Authentik client per instance; no DCR/CIMD in Authentik 2025.10 (`goauthentik/authentik#8751`); never agentgateway `provider: authentik` (mock DCR); audience via a per-provider scope mapping to the canonical MCP URI (Authentik ignores RFC 8707 `resource`); S256 enforced by a provisioned expression policy; `scope` claim mandatory to reject ID tokens; `per_provider` issuer; strict redirect URIs with a fixed callback port per client (no regex); 5-minute access tokens | AS1–AS9, D3, D4, E2E3, E2E4, GW2, GW2b, GW4 |
| MCP services must be single-replica or session-free (no endpoint affinity) | MULTI-1, SESS-6 |
| Never combine `jwtAuth` and `mcpAuthentication` on one route | GW9 |
| Deployment-unique upstream host names (same alias on two networks silently resolves to one) | ISO-4 |
| *(Added 2026-12-17, combined PoC)* Upstream host recommendation: the Hola-injected alias `mcp-<deploymentId>` on the declared service, plus refusal of app-declared aliases/hostnames/container names that match a reserved platform name, plus a pre-render ambiguity check — an app alias on an earlier-sorting network captured another deployment's target 100/100 | HOST-ALIAS, HOST-CNAME, HOST-CNAME-LONG, HOST-BARE, HOST-ALIAS-SPOOF ([poc/combined](./poc/combined/README.md)) |
| *(Added 2026-12-17, owner decision)* Name-resolution hardening: the gateway reaches upstream targets and platform services by an address read from the target's own endpoint (or a reserved name verified unique among all endpoints' DNSNames), never by a bare or network-qualified name an app could also register; the reconciler inspects every endpoint's DNSNames on each attached network before attaching and on every pass; compose validation refuses `hostname:` unless it equals the service key, refuses `domainname:` and dots in names, case-insensitively, on install, upgrade and rollback | HOST-ALIAS-SPOOF (FR-059–FR-061, SC-018, gate 12) |
| *(Added 2026-12-17)* `config.dns.maxTtl` (5 s in the PoC) is mandatory: Docker DNS answers TTL 600 s and the gateway honours it, so an adapter or upstream back on a new IP is unreachable for up to 10 min | DNS-NO-MAXTTL, OUT-C2, HOST-RECREATE |
| *(Added 2026-12-17)* Header strip: exact names only (`x-authentik-*` is accepted by validation and ignored); never `authorization` on a `backendAuth` target (it deletes the gateway's own credential); the route-level list covers the MCP fan-out | HDR-EXACT, HDR-WILDCARD, HDR-TARGET-AUTHZ, HDR-ROUTE-ONLY |
| *(Added 2026-12-17)* The front-CIDR rule lives in `frontendPolicies.networkAuthorization` (connection level); as a route `authorization` rule it runs after `extAuthz` and lets an app test credentials (403 vs 401) | CIDR-NETAUTHZ, CIDR-ROUTE |
| Default disabled and private; public exposure is an explicit opt-in | owner brief; DK2–DK4 |

**Owner decisions pending** are listed in [§ Owner Decisions Pending](#owner-decisions-pending);
none of them blocks slice 02.

### Session 2026-12-17 (slice 02)

Taken unattended while planning MCP Gateway 02 (contract, schema, consent, channel); each answer
is the documented recommendation, applied in the sections named. Evidence for Q1: every
`src/*/src/manifest.json` and `examples/*/src/manifest.json` in try-hola/apps `origin/main`
(`5048b18`, 33 manifests) and the generated `catalog.json` carry no `mcp` key in either shape
(only Hindsight's and Omnigraph's descriptions and tags mention MCP), and the apps manifest schema
root is `additionalProperties: false` with no `mcp` property, so no published bundle can carry one.

- Q: Should a singular `mcp` object (the 2026-07 draft shape) be normalized into a one-entry
  plural list, as `backup` is? → A: **No. Plural only.** No published manifest has ever carried a
  singular block, so there is nothing to stay compatible with. The server's reader returns no
  endpoints for a non-array `mcp` and the publish-time coercer reports it once; the apps schema
  declares `mcp` as `type: array`, so it rejects the object; the manifest agreement probes the
  singular object on both sides (schema rejects, server ignores). Applied: § Manifest Contract
  (Contract rules), § Compatibility and Migration, FR-001.
- Q: When a declared MCP endpoint is invalid, does draft finalization fail, or is the endpoint
  dropped and reported? → A: **Split by when the fault is knowable; install is never blocked by a
  passive declaration.** A shape fault (schema-level: unknown key, bad id, path, port, transport,
  auth) drops that entry at publish-time coercion with one warning, as every manifest coercer
  fails open. A resolution fault (service absent from the finalized compose, scaled beyond one
  replica, not on the app's default network or using `network_mode`; `secretEnv` not an
  `isSecret` entry or resolving empty; a path parameter value outside its grammar) is recorded
  at finalize on the endpoint as `invalid` with a reason, shown in preflight and status, and the
  endpoint can never be consented or activated. The install proceeds — unless the operator's
  create, promote or grant request consents to an invalid endpoint, which is refused before
  anything is staged with `MCP_ENDPOINT_INVALID`. Applied: § Manifest Contract (preamble), FR-003,
  § Failure Semantics.
- Q: Where is MCP enablement and per-endpoint consent recorded — as a new grant kind in the
  existing grant machinery, or in a sibling store? → A: **A new grant kind in the existing
  machinery.** `GrantRef.kind` gains `mcp`, the grant id is `mcp:<endpointId>`, and the deployment
  record carries `mcpEnabled` and `mcpConsents` as grant-state fields, so the spec 012 history
  (`consented`/`revoked`/`carried`/`dropped`/`declined`), the upgrade delta, the spec 014
  revert-on-unstarted-promote snapshot and both locks (the grant lock and the deployment
  lifecycle lock) apply unchanged. Three differences from provider grants, all fail-closed: an
  added MCP grant never blocks an upgrade (unanswered stays `pending-consent`); any change to a
  consented snapshot field (service, port, concrete path, auth mode, `secretEnv`) counts as
  widening and needs re-consent, and an endpoint the target release no longer declares is
  `dropped`; an MCP-only grant change re-applies by reconciling platform attachments, never by
  restarting the app. Disabling a deployment's participation revokes every endpoint consent.
  Applied: FR-048, § Service and State Model (Key entities), § Desired-State Reconciliation
  (Lifecycle ordering).
- Q: How may an endpoint path carry an install-time value such as Hindsight's memory bank
  (Owner Decisions Pending 5)? → A: **Bounded, whole-segment parameters bound to an install-time
  setting.** A path segment may be a placeholder `{name}` (`^[a-z][a-z0-9]{0,15}$`, at most two
  per path), and the entry's `params` map binds each placeholder to a non-secret `defaultEnv`
  key. At finalize the value is read from the resolved environment and must match
  `^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}$` (unreserved characters only, so it needs no escaping and
  cannot be a dot segment); the concrete path is what consent snapshots, so changing the value
  later needs re-consent. No other substitution exists. Whether a bundle uses it stays slice 06's
  call. Applied: § Manifest Contract (Field semantics), § Owner Decisions Pending 5, § Edge Cases.
- Q: How does the gateway address a consented endpoint on an app network? → A: **By the IP the
  reconciler reads from the declared service's own endpoint on the deployment's default network
  (FR-059's first form), not by any name.** The reader requires exactly one container of the
  deployment's compose project and declared service (labels `com.docker.compose.project`,
  `com.docker.compose.service`, `sh.hola.deployment`) with an IPv4 address on that network, and
  re-reads it on every reconcile pass. No alias is injected into compose (so every app's rendered
  compose is byte-identical whether or not it declares MCP), and the gateway and auth-adapter
  container names join the reserved platform names. Applied: § Network and Container Contract,
  FR-032, FR-045.

### Session 2026-12-17 (slice 03)

Auto-accepted by the MCP Gateway 03/04 design pass (the owner decisions of the session above are
inputs, not reopened). Inputs: issue #737 (slice 03 inputs), the combined PoC, the shipped slice 02
code at `fa7edcd`. Design detail: [plan.md § Slice 03 detailed design](./plan.md#slice-03-detailed-design-mcp-gateway-03).

- Q: An upgrade can keep an endpoint `id` while pointing it at a different Compose service, and
  `buildMcpConsents` then keeps the old target id (#737 item 3). Does the re-consented endpoint
  keep it? → A: **No. A new target id is minted whenever the consented snapshot's `service`
  changes.** The new id is derived like the first one but over `deploymentId \0 endpointId \0
  service` (same alphabet, 10 characters, extended to 12 on collision); a change of port, path or
  auth mode on the same service keeps the id, because the upstream is the same program. Profile
  grants are pinned to the target id they were made for, so a re-minted id leaves every grant of
  the old id `stale` — not rendered, reported — until an operator grants the new one. Every id
  that stops being current (re-minted, endpoint dropped by a release, deployment deleted) is
  retired in the persisted target-id ledger and never issued again; a derivation that lands on a
  retired id takes the next candidate. A consent that is merely revoked keeps its id reserved to
  its (deployment, endpoint, service), so re-consenting the same service restores the same id.
  Applied: FR-011, FR-049, FR-055, § Edge Cases.
- Q: The periodic attachment pass snapshots every deployment's target before it starts and
  reconciles them outside the per-deployment chain, so a revoke that lands mid-pass can be
  re-attached until the next pass, up to 60 s (#737 item 4). Close the window or show the barrier
  covers it? → A: **Close it, and keep configuration confinement as the second line.** Startup and
  periodic passes run every deployment through the same per-deployment chain lifecycle jobs and
  scheduled MCP passes use, and compute that deployment's target when its chained pass starts,
  never earlier; the unclaimed-network sweep reads the claims after those passes. A revoke during
  a pass is therefore ordered after it and detached by the pass it schedules. Independently, a
  client reaches only what the rendered configuration names, and every narrowing change is
  covered by the barrier below, so an attachment that outlives its consent for one pass reaches
  nothing. Applied: FR-015, FR-044, § Edge Cases.
- Q: What does the auth adapter return to the gateway, and how is a withdrawal enforced without
  depending on a reload (interface 1; FR-026, FR-052)? → A: **`{profile, principal}` only — the
  shape the PoC proved — with the profile → target/tool policy rendered into the gateway
  configuration, and every withdrawal guarded by an adapter-side profile barrier.** Targets are
  scoped by a Hola-generated target `condition` on `extauthz.profile` (COND-1 proved the mechanism
  with `apiKey.profile`; slice 03's real-gateway suite must prove it with `extauthz.profile`), tools
  by `mcpAuthorization` rules (AUTHZ-DENY). Before Hola writes a candidate that narrows any
  profile's reach (a target withdrawn, a grant removed or narrowed, a profile deleted), it marks
  each affected profile `barred` in the adapter store; the adapter answers `503
  withdrawal-pending` for any credential resolving to a barred profile, on the same re-read path
  that applied a token revocation 14 ms after the write (TOK-REVOKE). The bar lifts only after the
  generation carrying the narrowing is confirmed. If the bar cannot be raised, the candidate is
  still applied and, unless confirmed within the bound, the gateway container is stopped.
  Returning the granted target set from the adapter was rejected: it is untested in the PoC, it
  would split one policy across two components, and the barrier already makes withdrawal
  reload-independent. Applied: FR-026, FR-050, FR-052, [contracts/auth-adapter-extauthz.md](./contracts/auth-adapter-extauthz.md), [contracts/adapter-store.md](./contracts/adapter-store.md).
- Q: How is the MCP route exposed, given "private by default, public only by explicit opt-in"
  (owner decision 1)? → A: **One file-provider core route, source-restricted by default.** Router
  `Host(HOLA_MCP_DOMAIN) && (Path(/mcp) || Path(/.well-known/oauth-protected-resource/mcp))` to the
  gateway's data-plane listener, no forward-auth. Private (the default) adds a Traefik
  `ipAllowList` of loopback, RFC 1918 and IPv6 unique-local ranges (operator override
  `HOLA_MCP_PRIVATE_SOURCES`); `HOLA_MCP_EXPOSURE=public` omits it. Authentication is mandatory in
  both. The route is emitted only while the provider is enabled, `HOLA_MCP_DOMAIN` is set and the
  gateway and adapter containers both exist; otherwise status says why (`route-withheld`). Private
  Tailscale exposure is not supported in this feature: no platform-service tailnet path has been
  qualified. Applied: FR-006, FR-058, § Public Endpoint and Routing Contract.
- Q: Owner decision 8 (concurrency bound) is pending; what does slice 03 ship? → A: **The
  measured native bounds, configurable and reported; the launch decision stays open.** The route
  renders `localRateLimit` (default 600 requests per 60 s, `HOLA_MCP_RATE_LIMIT_PER_MINUTE`,
  1–6000) and `timeout.responseIdleTimeout` (default 120 s, `HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS`,
  10–3600); no retry policy is ever rendered, so a side-effecting call is never retried blindly;
  status reports `concurrencyBound: none`. Whether that suffices for launch remains Owner
  Decisions Pending 8, for slice 07. Applied: FR-033, § Owner Decisions Pending 8.

### Session 2026-12-17 (slice 04)

Auto-accepted by the same design pass. Inputs: the MCP Gateway 04 brief, owner decisions 1, 2 and
9 above, the combined PoC adapter. Design detail: [plan.md § Slice 04 detailed design](./plan.md#slice-04-detailed-design-mcp-gateway-04).

- Q: Who reads each target's tool list (Owner Decisions Pending 10)? → A: **An operator, on explicit request, with that operator's own bound profile** (owner decision, 2026-12-17). No Hola-internal data-plane principal exists. The 64-character warning (FR-055, SC-002), the all-tools new-tool review and per-target health beyond "configured" (FR-034) cover what that profile sees, and are built in slice 05; slice 03 ships the pure check and `toolNames: not-observed`.
- Q: With no implicit group → profile mapping (owner decision 2), how does an OAuth principal get
  a profile? → A: **By an explicit per-user binding held in Hola state.** An operator binds one
  Authentik user to exactly one profile. Hola records the binding against the user's subject (the
  MCP provider issues `sub` as the user's UUID) and projects `sha256(sub)` → profile into the
  adapter store; the adapter takes the profile from there, never from a token claim. Binding also
  adds the user to the Hola-managed group the MCP application's access policy names; unbinding
  removes the projection entry (enforced on the adapter's next re-read), the group membership and
  the user's MCP access tokens in Authentik (FR-057). An unbound subject resolves to the reserved
  profile `none`, which no rule grants. Group bindings are not part of slice 04. Applied: FR-049,
  FR-050, FR-056, FR-057, [contracts/auth-adapter-extauthz.md](./contracts/auth-adapter-extauthz.md).
- Q: What are the exact token format, expiry, rotation and last-used rules? → A: Format
  `hola_mcp_<id>_<secret>`, `<id>` 12 characters of `[a-z2-7]`, `<secret>` exactly 32 CSPRNG bytes
  in base64url (43 characters); any other shape is `token-malformed`. Every token expires: default
  90 days, at most 365, never unbounded. Stored as a `sha256:` verifier of the secret and compared
  in constant time; the raw token is returned once, at creation. Rotation mints a new token with
  the same profile and name and revokes the old one in the same store write (no overlap window).
  Last-used: the adapter records token id → minute-resolution time, at most once per token per
  60 s, in a usage file on its own writable volume; Hola folds it into the canonical record; the
  adapter never writes the store. Applied: FR-024, FR-036, [contracts/mcp-access-service.md](./contracts/mcp-access-service.md).
- Q: Where does an upstream credential come from, and when is its file written, rotated and
  removed? → A: From the active release's resolved environment, by the consented snapshot's
  `secretEnv`, read at every render and never cached. It is written to
  `secrets/<targetId>.token` (`0440 root:hola-mcp-gw`, atomic) before the candidate is validated;
  a changed value is rotated by atomic rename in the same apply; a target's file is deleted after
  the generation without it is confirmed; a rollback uses the rolled-back-to release's value; a
  missing or empty value leaves the target unrendered with status `credential-unavailable`, never
  an empty credential. Applied: FR-028, FR-030, FR-053.
- Q: What do backup and restore do with MCP access state, so that nothing revoked comes back?
  → A: **Profiles and the target-id ledger are restored; tokens and OAuth bindings never come back
  live.** A restore marks every restored token `revoked` with reason `restore` and drops every
  OAuth binding; with the provider starting disabled on a restored host (D02-15), the operator
  re-issues access deliberately. Nothing secret is in a backup: tokens are verifiers, upstream
  files are regenerated from release environments, and the introspection secret is re-read from
  Authentik. Applied: FR-014, FR-036, § Edge Cases.
- Q: How does MCP behave under `HOLA_AUTH_MODE=none`, and which MCP methods are allowed through?
  → A: **No anonymous MCP and no public listener.** The adapter still decides every request; only
  Hola MCP tokens can succeed (a JWT gets `401 oauth-unavailable`), the protected-resource metadata
  route is not rendered, and `HOLA_MCP_EXPOSURE=public` is refused (`route-withheld:
  auth-none-public`). Methods: the rendered policy grants tools only; resources, prompts, tasks,
  sampling, elicitation and extension methods are allowed by no rule, and slice 04's real-gateway
  suite must show each refused with zero upstream contact before anything claims it (DENY-METHODS,
  NOT RUN). Applied: FR-020, FR-049, FR-058.

### Session 2026-12-18 (slice 05)

Auto-accepted by the slice 05 design pass: the owner was unavailable, so each answer below is the
recommended option, except the first, which the owner decided. Inputs: the MCP Gateway 05 brief,
#749 (inputs from slices 03 and 04), #750 items 6 and 7, #751, #744. Design detail:
[plan.md § Slice 05 detailed design](./plan.md#slice-05-detailed-design-mcp-gateway-05); contracts:
[mcp-control-api.md](./contracts/mcp-control-api.md), [mcp-cli.md](./contracts/mcp-cli.md).

- Q (Owner Decisions Pending 7, **decided by the owner 2026-12-18**, relayed by the coordinator):
  when an operator grants a connection profile a target, what does the UI pre-select? → A: **An
  exact tool list.** The UI pre-selects nothing and offers the tools an operator-requested listing
  (next answers, Q3) returned, or names typed by hand and checked against the tool-name grammar;
  the grant holds exactly the ticked names. All-tools is a separate, explicit choice behind a risk
  notice that says the target's future tools become callable without another consent; the API
  refuses it without `acknowledgedAt` (`MCP_ALL_TOOLS_UNACKNOWLEDGED`), the CLI without
  `--all-tools --accept-all-tools-risk`. A tool an app adds never joins an exact grant, and no
  surface turns an exact grant into all-tools or adds a target to a profile by itself. Applied:
  FR-049, § Control-Plane API and Operator Visibility.
- Q1: who switches the MCP provider on and off and chooses its exposure: the host's `.env`, or the
  operator surfaces? → A: **Two keys. The host gate installs; the operator switch enables.**
  `HOLA_MCP_ENABLED=true` with the Compose profile `mcp` stays the host-level install gate: it
  decides whether the gateway and adapter containers exist, and only a host step changes it. A
  persisted operator switch, `config/mcp/provider.json` (`enabled`, `exposure`, who and when), is
  changed through the API, SDK, CLI and web with one meaning. MCP is on only when the host gate is
  on and the operator switch is not off; with no file the host gate decides alone, so slices 03 and
  04 behave as before. Enabling while the host gate is off is `409 MCP_NOT_INSTALLED`, naming the
  host step. Disabling fails closed at once: the switch is written first, every profile is barred
  (the adapter answers 503), the route is withheld (`provider-disabled`), the next reconcile
  detaches every MCP attachment and the gateway loop idles; enabling runs the boot order again.
  Exposure: the persisted value wins over `HOLA_MCP_EXPOSURE`, which only seeds it; `public` needs
  an explicit acknowledgement on every surface and is refused under `HOLA_AUTH_MODE=none`; the host
  name stays `HOLA_MCP_DOMAIN`, because DNS and TLS are host concerns. A restore sets the switch to
  off (reason `restore`), in the same quarantine that revokes tokens and drops bindings. Applied:
  FR-058, FR-034, FR-035, FR-014 (restore amendment), § Control-Plane API and Operator Visibility.
- Q2: who may read and change what? → A: **Status is readable by any signed-in control-plane
  principal; everything else is admin-only, reads included; no new capability.** `GET
  /api/mcp/status` and `GET /api/mcp/targets` need only authentication (§ Authorization) and carry
  states, counts and sanitized reasons, never a tool name, username or token name. Profiles,
  grants, tokens, tool listings, the audit view and client setup need `manage:grants`; OAuth
  bindings need `manage:users`; the provider switch, exposure and reconcile need `manage:system`;
  per-deployment enablement and consent stay on the grant routes (`manage:grants`). An MCP
  data-plane credential (a `hola_mcp_` token or an access token of the MCP provider) presented to
  any control route is refused `401`. A cookie-authenticated mutation passes the existing origin
  guard (spec 012 F04); no CSRF token is added. Every admin-only read is in the non-admin
  authorization sweep. Applied: FR-025, FR-035, FR-036, § Authorization.
- Q3: how does an operator-requested tool listing work (Pending 10, answer (c))? → A: **The
  operator presents an MCP credential they hold, once; the server lists through the gateway with
  it.** `POST /api/mcp/tool-listings` takes a Hola MCP token or an MCP-provider access token in the
  request body (a password field in the web, `--token-file` or standard input in the CLI), never in
  a URL or a flag value. The server holds it in memory for one bounded `initialize` and paginated
  `tools/list` against the gateway on the platform network (10 s, at most 20 pages, 2,000 tools,
  4 MiB), never stores or logs it, and answers `cache-control: no-store`. The result (tool names
  per target, split on the target prefix, the profile that saw them, the gateway generation) is
  kept in `config/mcp/tool-observations.json` and feeds the 64-character warning (FR-055, SC-002),
  the all-tools new-tool review, per-target `listed`/`not-listed` health beyond "configured"
  (FR-034) and the exact-tool picker. Coverage is what that credential's profile sees; status names
  every active target no listing has covered. To see a target's tools before granting them, an
  operator lists with a profile of their own that already holds the target (all-tools with its
  notice, or names typed by hand). Applied: FR-055, SC-002, FR-034, FR-049.
- Q4: are group-level OAuth bindings part of slice 05 (#749 item 5)? → A: **No. Per-user bindings
  only; the gap is filed as an issue.** *(Confirmed by the owner 2026-12-18: per-user only for now.)* A group binding needs Hola to
  follow Authentik group membership and project one entry per member, or the adapter to trust a
  groups claim or introspection field; the second changes the AGREED adapter contract, where the
  profile comes from the store and never from a token claim. Slice 05 ships the per-user binding
  surfaces (`manage:users`). Applied: § Future Work.
- Q5: which MCP client configurations do the surfaces offer to copy, and how are they labelled?
  → A: **Only configurations a harness in this repository runs, labelled with what proved them; no
  named client is labelled supported before slice 07.** Copy is offered for the generic
  Streamable HTTP form with a Hola token (`Authorization: Bearer` or `X-API-Key`) and the
  TypeScript SDK harness form, each with the placeholder `<HOLA_MCP_TOKEN>`, never a token. The
  OAuth section shows the endpoint, the issuer, the public client id and the two exact callback
  URIs, labelled harness-proven (PKCE with the TypeScript SDK harness). Named clients are listed
  as NOT RUN until slice 07 qualifies each one. Hola never edits a client's configuration.
  Applied: § Control-Plane API and Operator Visibility (UI/CLI scope), FR-042.
- Q (owner, 2026-12-18): should an operator be able to bind a whole Authentik group to a
  connection profile in slice 05? → A: **Per-user only for now.** Group bindings are a follow-up
  issue. Confirms Q4.
- Q (owner, 2026-12-18): when an operator picks all-tools for a target, do tools the app adds
  later become callable? → A: **Yes, with review.** All-tools keeps FR-049's meaning (current and
  future tools); the all-tools review lists new tools for the operator. "New tools never join a
  grant automatically" governs the exact-list default. No render contract change.

### Session 2026-12-20 (slice 06)

Design pass for MCP Gateway 06 (the catalog pilot in try-hola/apps: Omnigraph and Hindsight). The
first three answers are **owner decisions made 2026-12-20**, relayed by the coordinator; the rest
were auto-accepted as the recommended option, except Q3 and the upgrade question, which the owner
decided the same day (Q3: option (a); Pending 12: option (A)). Evidence: [research.md § Slice 06 research](./research.md#slice-06-research-mcp-gateway-06-catalog-pilot-2026-12-20)
(measured on the pinned images). Design: [plan.md § Slice 06 detailed design](./plan.md#slice-06-detailed-design-mcp-gateway-06);
contract: [contracts/pilot-bundles.md](./contracts/pilot-bundles.md); tasks: [tasks-slice06.md](./tasks-slice06.md).

- Q (Owner Decisions Pending 4, **decided by the owner 2026-12-20**): which Omnigraph identity does
  the gateway use? → A: **A dedicated MCP actor.** The bundle generates a second token,
  `OMNIGRAPH_MCP_TOKEN`, for a new actor `hola-mcp`, separate from `OMNIGRAPH_TOKEN` (actor
  `hola-admin`, which keeps cluster configuration and stays the key for the CLI, SDK and Studio).
  `hola-mcp` holds no cluster right (`config_manage`, `graph_list`) and reaches only the graphs whose
  graph policy names it; the operator grants those with `cluster apply`, as today. The admin token is
  never the gateway's credential: if real testing had shown Omnigraph could not enforce this, the
  answer was a recorded blocker and Omnigraph out of the pilot. Measured: it can (research OG-ACT-1 …
  OG-ACT-10: a graph without `hola-mcp` in its policy → 403; cluster plan/deployments → 403
  `config_manage`; graph listing → 403). Applied: § Manifest Contract (pilot note), FR-027 amendment,
  § Owner Decisions Pending 4.
- Q (Owner Decisions Pending 6, **decided by the owner 2026-12-20**): what happens to the apps' own
  direct `/mcp` routes once the gateway exists? → A: **Gateway-only by default.** A new install closes
  the app's direct `/mcp` (no forward-auth bypass that reaches MCP, no direct ingress to it); an
  existing install keeps its direct route until the operator changes an explicit, verified setting.
  Non-MCP surfaces keep working as today: Hindsight's REST `/v1/` and UI, Omnigraph's REST API, CLI,
  SDK and Studio. Hola never claims the gateway protects a direct endpoint that is still open, and no
  new bypass is introduced. What "closed" means per app, from the evidence: **Omnigraph** serves REST
  and MCP on one port, so its direct `/mcp` is closed by leaving the public host out of
  `OMNIGRAPH_MCP_ALLOWED_HOSTS` (a request through the public route → 403 on `/mcp` only, REST
  unaffected; OG-HOST-5). **Hindsight**'s nginx answers 404 on `/mcp` and the API takes the MCP-only
  token (HS-KEY-2), while `/v1/` keeps its bypass and key. How an upgraded install is told apart
  from a fresh one was the open question (Owner Decisions Pending 12, **decided by the owner
  2026-12-20**: option (A), a generic `defaultEnv` field `upgradeValue`; see Q3b below): Hola gives a
  setting a new version adds the new default on upgrade (`upgrade-env.ts`), so "the default applies
  only to fresh installs" could not be expressed without it. Applied: FR-009 amendment, § Owner Decisions Pending 6 and 12.
- Q (Hindsight, **decided by the owner 2026-12-20**): if one key reaches every bank, is Hindsight in
  the pilot? → A: **Yes, with disclosure.** Measured: 1.2.1 has no per-bank key (HS-KEY-1). The
  least-privileged credential it has is the MCP-only `HINDSIGHT_API_MCP_AUTH_TOKEN` (cannot use REST,
  HS-KEY-2), so the gateway uses that, generated as `HINDSIGHT_MCP_TOKEN`. The README, the
  qualification record and the setting's description state plainly that the gateway profile limits
  which bank(s) are reachable **through Hola's MCP endpoint**, while the token itself can reach every
  bank over MCP; the profile is not upstream bank isolation. Applied: FR-027 amendment, § Edge Cases.
- Q1: how does Hindsight declare banks (Pending 5's remainder)? → A: **One endpoint per bank, in
  three fixed slots.** Endpoints `bank1`, `bank2`, `bank3`, each `path: "/mcp/{bank}/"` bound to its
  own non-secret setting (`HINDSIGHT_MCP_BANK_1` default `default`, `HINDSIGHT_MCP_BANK_2` and
  `_3` empty), each a string with the slice 02 grammar as its `pattern` and `maxLength: 64`, so the
  wizard checks it before finalize and the value needs no encoding (HS-BANK-4). A profile grants
  banks by granting targets. ~~An empty slot is `invalid: param-value-invalid` and is never
  consentable (slice 02 rule; a follow-up issue asks for "unused" instead).~~ **Amended
  2026-12-20 (#767):** an empty slot is `unused` (see Session 2026-12-20, #767) and is never
  consentable. A mistyped bank name
  creates a new empty bank on first write (HS-BANK-2); the description says so. Applied: § Manifest
  Contract (Field semantics note).
- Q2: may Hindsight's gateway endpoint run while its direct route is open? → A: **No; gateway
  participation needs gateway-only mode.** Hindsight accepts one MCP credential at a time
  (HS-KEY-2): while direct `/mcp` stays open for existing clients holding the shared key, the
  MCP-only token is not configured, so a consented Hindsight target answers 401 and status shows it
  failing. The setting's description, the consent text and the README say so. The alternative —
  the gateway holding the shared REST key in direct mode — would need the endpoint's `secretEnv` to
  change with a setting, which the contract does not allow, and would give the gateway more than it
  needs. Omnigraph has no such limit (both hosts can be allowed). Applied: § Edge Cases.
- Q3 (Owner Decisions Pending 11, **decided by the owner 2026-12-20**): which `Host` does the gateway
  send an upstream? → A: **Option (a): the renderer sets each target's `Host` to the target's own
  `<ip>:<port>`** (`requestHeaderModifier.set.host`, what any direct HTTP client sends). Measured: for
  a target addressed by IP (Hola's form) the pinned gateway passes the **client's** Host through
  (GW-HOST-1), so Omnigraph would see `HOLA_MCP_DOMAIN` from clients and another value from the
  operator listing, neither of which a bundle can name. A target policy can set it (GW-HOST-3). The
  change is generic (`render.ts` `renderTarget`, no manifest change); no client-controlled Host reaches
  an upstream any more. Omnigraph stays in the pilot with the own-addresses start-up wrapper (D06-3).
  Applied: § Owner Decisions Pending 11, plan.md D06-3, `contracts/gateway-config.md` amendment.
- Q3b (Owner Decisions Pending 12, **decided by the owner 2026-12-20**): how does an upgraded install
  keep its direct `/mcp`? → A: **Option (A): a generic `defaultEnv` field `upgradeValue`** (name kept),
  applied by `mergeUpgradeAppEnv` only to a key the running release did not declare and that declares
  the field. Both bundles' `*_MCP_DIRECT_ROUTE` default to `gateway-only` with `upgradeValue: "direct"`:
  fresh installs are closed, upgraded installs keep direct `/mcp`, visibly in the configuration view.
  `param-validate` rejects an `upgradeValue` that is not a valid value of its key. Applied: § Owner
  Decisions Pending 12, plan.md D06-9, data-model.md § Slice 06.
- Q4: what does the pilot publish? → A: **Nothing in this slice.** The pilot is an apps pull request
  that stays a draft and unmerged: bundles at **release** versions (a pre-release version publishes
  from its pull request), the held-guard narrowed to exactly the two pilot bundles, and
  `MCP_MIN_HOLA_VERSION` and each `minHolaVersion` set to the first Hola release that honours `mcp@1`
  with the platform changes Pending 11 and 12 need. No such release exists
  (`0.11.0-rc.19`), and MCP stays not shipped until slice 07. Rollout order: Hola release first,
  then the apps merge with the owner's approval, then catalog regeneration. Applied: § Compatibility
  and Migration.
- Q5: what does an older Hola do with a pilot bundle? → A: **It is never offered it and cannot
  install it.** A floored version is listed only under `gatedVersions`, and finalize refuses it with
  `HOLA_VERSION_TOO_OLD` (`draft.ts:1184`). The pilot tests both against the current release
  candidate. Applied: § Compatibility and Migration.
- Q6: does the pilot narrow either app's tools upstream? → A: **No.** Hindsight's
  `HINDSIGHT_API_MCP_ENABLED_TOOLS` and Omnigraph's policy apply to every client, direct ones
  included, so changing them would change the apps' existing behavior. Narrowing is the operator's
  exact-tool grant (slice 05). The README names a read-only and a read-write tool set for each app.
- Q7: is the catalog-index MCP field (#761) part of the pilot? → A: **No.** It stays filed; the
  pilot changes only the two bundles, their records and the validator.

### Session 2026-12-20 (#767, unused endpoint state)

- Q: how is an endpoint whose optional `params`-bound setting is left empty (Hindsight's
  `bank2`/`bank3`) reported? → A: **As `unused`, a neutral state distinct from `invalid`.** The
  resolution is `{ status: 'unused', setting: '<ENV_KEY>' }` and the participation state is
  `unused`. It is decided only when the setting is non-secret, not `required: true` (the
  param-validate rule), its value is exactly empty, and nothing else about the endpoint is wrong
  (any `invalid` reason, including a malformed value in another param, wins). It is never offered
  for consent (the install wizard shows it disabled and sends nothing for it; a consent request
  for it is refused with `MCP_ENDPOINT_UNUSED`, 400, naming the setting), is not counted or shown
  as a problem, and API, CLI and web show it neutrally ("Not in use"). Clearing an optional bound
  setting on a running deployment is accepted (not `MCP_PARAM_VALUE_INVALID`); the endpoint then
  reads `unused` and is not served, and a held consent comes back into force when the setting is
  set to the consented value again. A required setting left empty, and any non-empty value outside
  the grammar, stay `invalid: param-value-invalid`. Resolutions stored by an earlier finalize keep
  their earlier judgement until the release is re-judged (a bound-setting edit or a new release).

### Session 2026-12-20 (#770, `upgradeValue` after a rollback or a restore)

Raised by the slice 06 adversarial review of hola#769. Decided 2026-12-20 on the owner's behalf by
the coordinator; both paths follow from Q3b (Pending 12, option (A)) as first built.

- Q (case 1): an operator on the pilot release sets `*_MCP_DIRECT_ROUTE=gateway-only`, rolls back to
  the pre-pilot release (which does not declare the key) and upgrades again. The key is undeclared
  by the running release again, so it got `upgradeValue` (`direct`) and the operator's closed route
  opened. Keep, or preserve the operator's value? → A: **Preserve it (a defect, fixed).** When a
  rollback or an upgrade activates a release that does not declare a key the release being left
  declared, the deployment record (`retainedAppEnv`) remembers which release holds the key's last
  effective value; activating a release that declares the key forgets it. The next upgrade gives a
  key the new version declares that remembered value, ahead of `upgradeValue` and the fresh-install
  default, provided it is still a valid value of the new version's spec of the key
  (`validateParamValue`); otherwise the earlier rule applies. The record is a pointer to a release,
  never a value: values, secrets included, stay in the `0600` release manifest, and a remembered
  value is never rendered into the env of a release that does not declare its key. It is not part
  of any API response. Applied: `upgrade-env.ts` (`mergeUpgradeAppEnv` case 1a),
  `deployment.ts` (`trackRetainedAppEnv`, `getActiveConfig().retainedAppEnv`), plan.md D06-9,
  data-model.md § Slice 06, `contracts/pilot-bundles.md`, `docs/MANIFEST_AGREEMENT.md`,
  `docs/operator-handbook.md`.
- Q (case 2): restoring an old install without carry-forward gives the key the fresh-install
  default (`gateway-only`), so a restored pre-pilot install has its direct `/mcp` closed. Keep? →
  A: **Keep, as designed.** A restore without carry-forward is a fresh install with the old data;
  nothing tells it what the operator chose, and the default fails closed. The operator reopens the
  route with the setting if they want it. A restore WITH carry-forward merges the source install's
  environment record as before (a pre-pilot record does not declare the key, so it gets
  `upgradeValue`). Applied: the same documents.

### Session 2026-12-27 (slice 07)

Design pass for MCP Gateway 07 (end-to-end qualification, security regression and the release
decision). Reconciled against hola `main` at `28cc9c6` (slices 02–06 merged: #736, #743, #764, #769,
and the follow-up sweeps #771, #785, #791, #794) and try-hola/apps `main` (the pilot bundles,
apps#273, merged 2026-12-22 with the owner's rollout approval). Every answer below was auto-accepted
as the defensible option for an editorial or technical question, except those marked **OPEN**, which
are the owner's and are listed in [§ Owner Decisions Pending](#owner-decisions-pending) 8 and 13–16.
Design: [plan.md § Slice 07 detailed design](./plan.md#slice-07-detailed-design-mcp-gateway-07);
evidence: [research.md § Slice 07 reconciliation](./research.md#slice-07-reconciliation-mcp-gateway-07-2026-12-27);
tasks: [tasks-slice07.md](./tasks-slice07.md).

**Reconciliation (what shipped, what the spec said).**

- Slice 06's "nothing is published" is superseded by events: the owner approved the rollout on
  2026-12-22 and apps#273 merged. Omnigraph 0.2.0 and Hindsight 0.3.2 are in the public catalog as
  `gatedVersions` floored at `0.11.0-rc.20`, so every rc.20 or later host is offered them. The
  platform code ships in `cli-v0.11.0-rc.19` through `rc.21` behind `HOLA_MCP_ENABLED` (default off).
  MCP aggregation is still **not a supported feature**: no claim says otherwise and slice 07 is
  what decides whether one may. Applied: Compatibility and Migration is unchanged in substance; the
  qualification target is the published digests, not the local builds slice 06 measured.
- Inputs that have since shipped: #747 item 1 (the Authentik cleanup queue persists,
  `config/mcp/oauth-cleanup.json`, `4c30b80`); #763 items 1–6 (`28eef05`); #744 (an upstream's
  auth response or redirect is replaced by a neutral gateway error, `031bd0f`); #766, #767, #768,
  #770, #779, #780 (closed); #750 item 6 (handshake fan-out documented in
  `docs/mcp-clients.md`), item 7 (Tailscale exposure documented as unsupported) and item 8 (the
  `Integration` workflow runs `test:integration:root`, which includes every MCP suite); #751's two
  plan-text gaps (corrected in plan.md). Their issues are still open; slice 07 prepares closure
  evidence and never closes one without the owner's approval.
- Stale statements found and corrected by slice 07 tasks: launch claim HC-027 says spec 002 is "a
  draft with no implementation" (it is implemented and off by default); HC-026 says Hindsight's and
  Omnigraph's own `/mcp` is routed like any other endpoint (a fresh install of the pilot versions
  closes it by default, owner decision on Pending 6); Hindsight's qualification record says an empty
  bank slot is shown as invalid (it reads `unused` since #767); plan.md § Gates M01–M10 still says
  "Not started" for M02 and M08.

**Questions and answers.**

- Q1: where does slice 07's evidence live, given that the core release decision reads every report
  in `docs/release/qualification/`? → A: **In this feature directory, never there.** The MCP
  qualification record is `specs/002-mcp-aggregation/qualification/mcp-qualification.md` (the
  M01–M10 and FR/SC trace, the client and exposure matrices, exact refs, NOT RUN rows) with each raw
  harness report beside it. A report with only an MCP phase must not count toward, or against, the
  core candidate's qualification, and the 45-task ledger gains no task and no gate. The core ledger
  is touched only where an existing row already names MCP (task 01's #661 blocker, tasks 36 and 43's
  MCP wording), and only with the owner's decision.
- Q2: how does the real-host run happen without changing the core harness's verdict? → A: **A new
  opt-in `mcp` phase of `bin/vm-qualify`**, selected only by `--phase mcp` (never by `all` or
  `full`), with its own case list, its report written to `logs/vm-qualify-mcp/`, and the report
  schema's phase enum extended by `mcp`. The verdict rule is unchanged (critical SKIP is NOT
  QUALIFIED). It runs on the owner's test bench, the machine that holds the Proxmox credentials in
  `.devcontainer/mcp.env`; here only `--dry-run` and the selftest run.
- Q3: what is frozen? → A: **One candidate tag and everything it pulls**: the hola `cli-v*` tag the
  owner names (the latest release candidate when the run starts; `cli-v0.11.0-rc.21` today), its
  server and web image digests, the agentgateway pin (v1.8.1, digest in the pin file), the Authentik
  and Traefik images resolved to digests at run time (the compose file pins tags, `2025.10` and
  `v3.5.6`, so the digest the host actually pulled is recorded, not re-pinned in this slice), the
  pilot bundles' published OCI digests, the fixture bundles' digests, and each client's version. A
  digest that moves between the freeze and the run is a blocker, not a re-pin.
- Q4: which clients count, and how? → A: **Each client row is RUN with its version, or NOT RUN with
  its blocker; nothing is mocked as real.** Harness clients (MCP TypeScript SDK v1 and v2) run here
  in Docker and on the VM. Claude Code (OAuth with the pre-registered client, and the header token
  fallback) runs from the owner's machine against private exposure with the test CA trusted.
  Claude Desktop and claude.ai custom connectors, the Claude API MCP connector and ChatGPT need
  public HTTPS for both MCP and Authentik and real accounts, so they are owner-gated; Cursor and VS
  Code are owner-gated by account and machine. The callback each client uses (`127.0.0.1:33418` or
  `localhost:33418`) is recorded from the run, not assumed (#750 item 3).
- Q5: which protocol versions? → A: **Measure what the pinned gateway answers** for
  `MCP-Protocol-Version` `2025-03-26`, `2025-06-18`, `2025-11-25` and `2026-07-28`, with one SDK
  line per era where one exists; claim only the measured result (FR-047). The setup forms keep
  `2025-06-18`.
- Q6: which exposure modes? → A: **Private (default) on the VM; public only in an isolated,
  authorized environment (owner-gated); Tailscale NOT RUN and unsupported.** Tailscale exposure of
  the MCP route is documented as unsupported (#750 item 7) and stays excluded from every claim; no
  build in this slice. Whether a public client can look private behind Docker's userland proxy
  (#750 item 5) is measured on the VM; a positive result is **OPEN** (Pending 16), not fixed here.
- Q7 (**OPEN**, Pending 8): the launch concurrency bound. Slice 07 measures the bound either way.
- Q8 (**OPEN**, Pending 13): whether narrowing the FR-057 token-deletion privilege is ship-blocking
  (#747 item 2). Item 1 has shipped.
- Q9 (**OPEN**, Pending 14): whether the network path as shipped (declared attachment to the app's
  whole default network, confined by gateway configuration; #661, #740) is acceptable for launch.
- Q10 (**OPEN**, Pending 15): the release decision itself.
- Q11: does slice 07 build the per-tool-call audit (#762)? → A: **No.** It needs a gateway-config
  contract amendment (a correlation header the gateway logs) or upstream gateway support. The gap
  (FR-038's tool-call half) is a stated limit in the docs and an input to Pending 15.
- Q12: group bindings (#760) and the catalog-index MCP field (#761)? → A: **Out**, as decided
  (owner 2026-12-18; slice 06 Q7). Per-user bindings only is a stated limit.
- Q13: #751 items 1 (separate adapter image), 2 (encryption at rest, platform-wide), 3
  (synchronous file calls in the adapter's request path) and 5 (a rename primitive)? → A: **Item 3
  is measured** inside the resource-bounds row (adapter latency and throughput under load); items
  1, 2 and 5 stay follow-ups and are stated limits where they affect a claim.
- Q14: Settings → MCP guidance (#812, #813)? → A: **#812's note belongs in slice 07** (an operator
  finds the wrong switch, which is a docs-accuracy defect under M10): one sentence near the
  Targets card pointing to an app's own MCP setting on its Configuration tab. **#813's panel**
  (exact commands with the install directory filled in and a copy button, no server-side change to
  its own stack) is a slice 07 task **conditional on Pending 15** choosing the optional beta; under
  any other outcome the existing line stays, kept accurate. #813's proposed one-step CLI
  (`hola mcp install`, which edits the host's `.env`) is not in slice 07 and stays on #813.
- Q15: issue updates? → A: **Drafted, not posted, unless the coordinating session says so.**
  Evidence and closure recommendations for #145, #661, #739, #747, #750, #751 and #763 are
  written into the qualification record; nothing is closed and no duplicate is filed.
- Q16: release material? → A: **Staged privately and conditional**: release-note lines, a demo
  script and the "agents" article section are drafted against the launch claims registry with the
  claims that Pending 15's outcome permits, and nothing is published, tagged or announced. MCP stays
  an optional enhancement: no change to the 45-task core gate or the release date.
- Q17: arm64? → A: **Owner-gated** (needs an arm64 host): the gateway's arm64 runtime row stays NOT
  RUN otherwise. Omnigraph's upstream image is amd64 only, so the pilot is unsupported on arm64 hosts
  whatever the gateway does; recorded as a limit.
- Q18: fixture apps on a real host? → A: **Two fixture bundles served from a throwaway registry
  on the VM** through Hola's custom-catalog path, the same way the apps#273 disposable-host run
  served its local builds. If the custom-source trust rules cannot admit them without weakening a
  trust check, the fixture rows stay on the Docker lane (where they already pass) and the real-host
  two-app row uses the two pilot apps; the record says which.

### Session 2026-12-27 (slice 07 owner decisions)

The owner answered the four open decisions of the slice 07 design pass. Pending 16 stays
conditional: it is raised only if R22's measurement is positive.

- Q: Pending 8, the concurrency bound? → A: **(B)**, a generic cap on in-flight MCP requests at the
  ingress (Traefik `inFlightReq` on the MCP route), sized by `HOLA_MCP_MAX_IN_FLIGHT` and reported in
  status. Tasks T859 and T860 apply.
- Q: Pending 13, the privilege used to delete Authentik tokens (#747 item 2)? → A: **(a)**, not
  ship-blocking. It is documented as a known limit and #747 stays open. T862 applies; T863 does not.
- Q: Pending 14, the network path as shipped (#661, #740)? → A: **(a)**, acceptable once the
  real-host isolation checks (R16) pass on the test bench. Nothing is closed by this decision: #661's
  closure comment is drafted, conditional on the bench result, and #740 stays open with its reopen
  trigger. T864 applies after T842 and T843; T865 does not.
- Q: Pending 15, the release decision? → A: **(B)**, MCP stays experimental and disabled by default.
  Docs and claims say so (HC-026 and HC-027 are corrected for accuracy, not promoted). #812's note on
  Settings → MCP is in; #813's enablement panel is not part of this slice. No release notes promote
  MCP. T888 (B) applies; T886 and T887 do not.

## Fixed Decisions for Planning

The implementation plan MUST treat these decisions as settled unless implementation research
proves one technically impossible. Any proposed deviation must be called out explicitly as a
spec change rather than silently substituted during planning.

1. **Gateway framework**: standalone agentgateway in a separately version-pinned container.
   *Kept 2026-12-16; pin recorded:* `ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695`
   (research.md Decision 5).
2. **Public transport**: MCP Streamable HTTP at `/mcp`; legacy SSE and public stdio are excluded.
   **Amended 2026-12-16:** the gateway runs `statefulMode: stateless`; protocol handling is
   version-aware — the aggregate's era is the lowest common revision across its upstreams, and
   2026-07-28 is served end to end only when every upstream supports it (FR-047).
3. **Ingress**: Traefik-only, with a platform/core route and no host-published gateway port.
4. **Client OAuth**: native MCP OAuth resource-server behavior backed by Authentik; never
   browser-cookie forward-auth on the MCP data-plane route.
   **Amended 2026-12-16:** the resource-server decision (token validation, introspection,
   profile resolution) is made per request by the Hola-private auth adapter (FR-050); the
   gateway serves the protected-resource metadata and enforces the adapter's answer.
5. **MVP OAuth onboarding**: pre-registered public OAuth client(s), Authorization Code + PKCE.
   **Amended 2026-12-16:** one pre-registered public client per Hola instance; audience via a
   per-provider scope mapping; S256 enforced by a provisioned policy; strict redirect URIs with a
   fixed callback port per documented client; no DCR/CIMD on Authentik 2025.10 (FR-056).
6. **Compatibility auth**: separately issued, named, revocable MCP access tokens. The Hola
   control-plane admin key MUST NOT double as an MCP token.
   **Amended 2026-12-16:** tokens are bound to one connection profile, hashed at rest, accepted as
   `X-API-Key` or `Authorization: Bearer hola_mcp_…`, verified only by the adapter, and are never
   control-plane credentials (FR-024, FR-025, FR-050).
7. **Upstream app auth**: the gateway, not the MCP client, supplies the app's internal bearer
   credential. Client credentials MUST never be passed through to an app.
   **Amended 2026-12-16:** per endpoint, from an owner-only file; the gateway passes client
   credential headers through by default (UPAUTH-2a), so a header-strip policy on every target is
   mandatory and contract-tested (FR-027, FR-053).
8. **Discovery/lifecycle source of truth**: active Hola deployments and their finalized
   manifests. There is no operator-managed parallel target registry in agentgateway.
   **Amended 2026-12-16:** plus the persisted MCP platform state (enablement, endpoint consents,
   connection profiles, token verifiers, target-id mapping). Gateway config stays derived.
9. ~~**Network isolation**: a dedicated external Docker network named `hola-mcp` joins the gateway
   only to manifest-declared MCP services.~~ **Superseded 2026-12-16 (#661) →** the gateway reaches
   an app only through a declared attachment to that deployment's default network while its MCP
   participation is operator-enabled; there is no shared MCP network; confinement to the declared
   service is enforced by generated config and proven by negative reach tests (FR-044, FR-045).
10. **Naming**: deployment-scoped target/tool prefixes are mandatory.
    **Amended 2026-12-16:** `prefixMode: always`; the prefix is a short deterministic `[a-z0-9]`
    target id derived from deployment id + endpoint id, with the mapping persisted (FR-055).
11. **Failure isolation**: a broken MCP integration degrades MCP availability for that app but
    does not turn an otherwise healthy app deployment into a failed deployment.
    *Kept; mechanism:* `failureMode: failOpen` (the default `failClosed` violates it, FAILC-1).
12. **Service convention**: MCP orchestration follows Hola's Real/Mock service-pair convention.

## Goals

- Give an MCP client one stable URL for the tools exposed by all currently active MCP-capable
  apps installed on a Hola host.
  *(Amended 2026-12-16: …that the operator enabled and the client's connection profile grants.)*
- Make the aggregate converge automatically when apps are installed, promoted, rolled back,
  restarted, stopped, or deleted.
- Preserve Hola's Traefik-only ingress and default Authentik identity model.
- Keep every app's internal MCP endpoint and credential off the public network and out of client
  configuration.
- Keep the server generic: app-specific endpoint details are declared in the bundle manifest;
  the server contains no Gitea-, Immich-, or other app-specific MCP logic.
- Produce deterministic, restart-recoverable derived gateway configuration.
- Give operators enough status and diagnostics to distinguish a healthy app from a degraded MCP
  integration.

## Non-Goals for MVP

- Supporting stdio-only MCP servers or allowing manifests to execute arbitrary gateway commands.
- Supporting legacy public SSE endpoints.
- Registering arbitrary internet-hosted MCP servers that are not part of an installed Hola app.
- Passing the end user's Authentik token through to an application MCP endpoint.
- Per-user delegated OAuth to each upstream app.
- Arbitrary upstream authentication schemes. MVP upstream auth is `none` or a static bearer
  secret referenced from the app's declared environment.
- Multiple public MCP endpoints, user-defined namespaces, ~~profiles, or per-client tool subsets~~.
  **Superseded in part 2026-12-16 →** operator-created, least-privilege **connection profiles**
  (default deny, per deployment endpoint, optional exact tool allowlist) are in scope (FR-049).
  Multiple public endpoints and user-defined namespaces remain non-goals.
- Per-tool approval prompts, argument policies, content inspection, quotas, or fine-grained RBAC.
  *(Amended 2026-12-16: profile-level target and exact-tool allowlists are not "fine-grained
  RBAC" in this sense; per-tool approval, argument policies and quotas remain non-goals.)*
- Automatic semantic tool selection or mitigation of tool-list/context growth.
- Making agentgateway's admin UI or configuration API public.
- Treating prompts and resources as MVP acceptance requirements. They may pass through if
  agentgateway supports them without additional scope; tools are the required capability.
- Dynamic Client Registration while Hola remains on an Authentik version without it.
- *(Added 2026-12-16)* OAuth Client ID Metadata Documents while Authentik lacks them (AS9).
- *(Added 2026-12-16)* Multi-replica stateful MCP upstreams (no endpoint affinity, MULTI-1).
- *(Added 2026-12-16)* MCP under `HOLA_APP_NETWORK_ISOLATION=legacy` (FR-046).
- Replacing Hola's existing dashboard/control-plane authentication.

## Terminology

- **Aggregate endpoint**: the single public MCP Streamable HTTP endpoint exposed by Hola.
- **MCP-capable app**: a deployed app whose finalized bundle manifest contains a valid `mcp`
  declaration.
- **MCP target**: one internal app MCP endpoint configured as an agentgateway backend target.
- **Desired target set**: targets derived from Hola deployments that are active, running, and
  have valid MCP metadata. *(Amended 2026-12-16: and are operator-enabled, consented, on an
  isolated host, with resolved upstream credentials — FR-010.)*
- **Observed target state**: whether the generated target is loaded, reachable, and able to
  complete MCP initialization/tool discovery.
- **Upstream credential**: a secret used by agentgateway when calling an app's internal MCP
  endpoint. It is distinct from the credential presented by an external MCP client.
- **MCP access token**: a Hola-issued compatibility credential accepted by the aggregate
  endpoint. It is not the Hola control-plane admin key and not an Authentik access token.
- *(Added 2026-12-16)* **`mcp@1`**: the platform-provided, provisioned capability contract an app
  accepts to participate (ADR 0004 §14, accepted 2026-12-17).
- *(Added 2026-12-16)* **MCP endpoint (participation)**: one entry of an app's plural `mcp` block,
  identified by a stable `id` unique within the manifest.
- *(Added 2026-12-16)* **MCP enablement / endpoint consent**: the operator's persisted decision to
  let a deployment's declared endpoints participate, pinned to the release it answers.
- *(Added 2026-12-16)* **Connection profile**: an operator-created, default-deny grant naming which
  deployment endpoints (and optionally which exact tools) a principal may see and call.
- *(Added 2026-12-16)* **Auth adapter**: the Hola-private ext_authz service that decides every MCP
  request and returns its principal and profile.
- *(Added 2026-12-16)* **Declared attachment (`mcp` row)**: the reconciler row that connects the
  gateway to an enabled deployment's default network (ADR 0008 §2, accepted row).
- *(Added 2026-12-16)* **Target id**: the short deterministic `[a-z0-9]` prefix derived from
  deployment id + endpoint id.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Connect once and use tools from multiple apps (Priority: P1)

A user configures an MCP client with the Hola aggregate endpoint. After authenticating, the
client discovers tools from every installed, running MCP-capable application and can invoke them
without knowing app-local URLs or API keys.

**Why this priority**: This is the product outcome. Without one authenticated endpoint that can
list and call tools across apps, the feature provides no value.

**Independent Test**: Run Hola with two deterministic MCP fixture apps. Connect one standards-
compliant Streamable HTTP client, authenticate, list tools, and successfully invoke one tool from
each fixture through the same public endpoint.

**Acceptance Scenarios**:

1. **Given** two running apps declare MCP tools, **When** an authenticated client calls
   `tools/list`, **Then** the response contains the tools from both apps under collision-safe
   deployment prefixes. *(Amended 2026-12-16: both apps are MCP-enabled and the client's
   connection profile grants both; a profile that grants one app sees only that app's tools.)*
2. **Given** tools from two apps originally share the name `search`, **When** the aggregate lists
   them, **Then** both remain available under distinct names and route to the correct app.
3. **Given** an authenticated client invokes a prefixed tool, **When** the app returns a valid MCP
   response, **Then** the gateway returns that response while preserving MCP content, structured
   content, errors, annotations, and `_meta` fields supported by agentgateway.
4. **Given** an unauthenticated client, **When** it initializes against `/mcp`, **Then** it receives
   `401 Unauthorized` and MCP/OAuth protected-resource discovery information, and no tool names or
   schemas are disclosed.
5. **Given** a client using a valid, non-revoked Hola MCP access token, **When** it initializes and
   calls a tool, **Then** it can use the same endpoint without an Authentik browser flow.
   *(Amended 2026-12-16: presented as `X-API-Key` or `Authorization: Bearer hola_mcp_…`; it sees
   only what its profile grants.)*
6. *(Added 2026-12-16)* **Given** a valid credential whose profile does not grant a target,
   **When** the client lists tools or calls a guessed tool name of that target, **Then** the target
   is not disclosed, the call is denied, and the upstream is never contacted (AUTHZ-1, COND-1, GW7).

---

### User Story 2 - Installed apps appear and disappear automatically (Priority: P1)

An operator installs, updates, rolls back, stops, or deletes apps through normal Hola workflows.
The MCP aggregate converges to the active app set without separately configuring the gateway.

**Why this priority**: Automatic lifecycle aggregation is the core distinction from manually
maintaining a generic MCP proxy.

**Independent Test**: Keep a client connected while installing an MCP fixture app, verify its
tools become discoverable, then remove the app and verify those tools can no longer be listed or
invoked.

**Acceptance Scenarios**:

1. **Given** an app without MCP metadata is installed, **When** it reaches `running`, **Then** no
   MCP target is created and its deployment behavior is unchanged.
2. **Given** an app with valid MCP metadata reaches `running`, **When** reconciliation completes,
   **Then** its tools are present in a newly initialized aggregate session within 10 seconds.
   *(Amended 2026-12-16: "in the next discovery request" — the gateway is stateless (FR-047); and
   only once the operator has enabled the deployment's MCP participation.)*
3. **Given** an MCP-capable app is deleted, **When** deletion begins, **Then** its target is removed
   from desired gateway state before Compose teardown whenever possible, and calls to its old tool
   names fail closed.
4. **Given** an app is stopped and Hola represents it as not active/running, **When** reconciliation
   completes, **Then** the target is disabled or removed until the app returns to the active set.
5. **Given** an app is promoted or rolled back to a release with different MCP metadata, **When**
   the new release becomes active, **Then** the target switches atomically to the new release's
   service, port, path, and credential reference.
6. ~~**Given** connected sessions have a stale tool list after an app-set change, **When** the
   gateway cannot emit `notifications/tools/list_changed`, **Then** Hola/agentgateway closes or
   invalidates those sessions so clients can reconnect; silently retaining callable removed tools
   is prohibited.~~ **Superseded 2026-12-16 →** **Given** a client holds a stale tool list after an
   app-set change, **When** it calls a removed or no-longer-granted tool, **Then** the call fails
   closed per request with no upstream contact, and its next discovery request shows the current
   set without reconnecting (stateless mode; SESS-6, ERA-5, REVOKE-1). Silently retaining callable
   removed tools remains prohibited.
7. *(Added 2026-12-16)* **Given** an app declares `mcp@1` but the operator has not enabled it,
   **When** it is installed or upgraded, **Then** no target exists, the gateway is not attached to
   its network, and its compose renders as if MCP did not exist.

---

### User Story 3 - Authenticate through Authentik (Priority: P1)

A user of a compatible MCP client starts an OAuth connection. The client is directed to the
existing Authentik deployment, signs in using the same identity and policies used by Hola, and
returns to the client with a short-lived access token valid only for the aggregate MCP resource.
*(Amended 2026-12-16: "valid only for" = `aud` is the canonical resource URI through an Authentik
scope mapping, because Authentik 2025.10 ignores RFC 8707 `resource` — AS1, AS2.)*

**Why this priority**: The desired endpoint is an externally reachable tool-execution surface.
Correct resource-bound authentication is mandatory for MVP, not a later hardening task.

**Independent Test**: With a pre-registered public OAuth client and exact callback URI, connect a
real MCP client, complete Authorization Code + PKCE through Authentik, and prove that a token with
the correct issuer/audience succeeds while a token for another Hola application fails.

**Acceptance Scenarios**:

1. **Given** an unauthenticated OAuth-capable client, **When** it follows resource and authorization
   server discovery, **Then** it reaches Authentik without an Authentik forward-auth HTML/cookie
   interposition on `/mcp`.
2. **Given** a user allowed to access the MCP Authentik application, **When** they complete login
   and PKCE verification, **Then** the client receives a short-lived token accepted by the gateway.
3. **Given** a correctly signed Authentik token issued for the Hola dashboard or another app,
   **When** it is presented to `/mcp`, **Then** it is rejected because its audience/resource does
   not match the canonical aggregate endpoint.
4. **Given** an expired, revoked, malformed, or incorrectly issued token, **When** it is presented,
   **Then** the request returns `401` without contacting an upstream app.
   *(Amended 2026-12-16: "revoked" includes an OAuth token deleted in Authentik — denied on the
   next request within ≤ 10 s through adapter introspection, RV3; an ID token presented as a bearer
   is "incorrectly issued", GW2.)*
6. *(Added 2026-12-16)* **Given** Authentik is unreachable, **When** any OAuth-authenticated request
   arrives, **Then** it fails closed (503/401) without upstream contact, and a gateway restart does
   not depend on Authentik being reachable (FL1, FL2; FR-050).
5. **Given** `HOLA_AUTH_MODE=none` in a dev/test environment, **When** MCP is enabled, **Then** OAuth
   is unavailable and the environment must use explicit dev/test authentication configuration;
   production MUST never silently expose an unauthenticated MCP endpoint.

---

### User Story 4 - Keep upstream app credentials inside Hola (Priority: P1)

An MCP-capable app requires a bearer token on its internal endpoint. The bundle declares the
environment variable containing that secret. Hola resolves it during deployment, supplies it to
the app, and configures the gateway to use it without returning or requiring it from the external
client.

**Why this priority**: Credential brokerage is an explicit product requirement and a critical
trust boundary.

**Independent Test**: Deploy an MCP fixture requiring a generated bearer secret. Invoke it through
the aggregate using only the client-side OAuth/MCP token, then inspect public APIs, logs, generated
non-secret config, exports, and tool metadata to prove the upstream secret is absent.

**Acceptance Scenarios**:

1. **Given** `mcp.auth.mode=bearer`, **When** a deployment is finalized, **Then** the referenced env
   parameter exists, is secret, and has a non-empty resolved value or finalization fails clearly.
   *(Amended 2026-12-16: per endpoint, `mcp[i].auth.mode`. Whether a bad reference fails
   finalization or leaves that endpoint non-activatable with a reported reason is settled by
   slice 02 under FR-003; either way an empty credential is never configured.)*
2. **Given** a valid upstream bearer secret, **When** a tool is invoked, **Then** agentgateway sends
   it only to the selected internal target and does not forward the external client's bearer token.
   *(Amended 2026-12-16: nor its `X-API-Key`, cookies, `X-Authentik-*` or `X-Forwarded-*` headers —
   all pass through by default, UPAUTH-2a.)*
3. **Given** an upstream secret changes during update/rollback, **When** the active release changes,
   **Then** the gateway uses only the new release's secret after the target switch.
4. **Given** a deployment is removed, **When** reconciliation completes, **Then** its runtime secret
   material is deleted even if Compose teardown fails.
5. **Given** an operator reads MCP status or target APIs, **When** records are serialized, **Then**
   secret values and reusable authorization headers are never included.

---

### User Story 5 - Diagnose degraded MCP integrations without breaking apps (Priority: P2)

An operator can see whether the core gateway and each declared app target are healthy. A malformed
or unreachable app MCP endpoint is reported as degraded while the app itself remains running and
usable through its normal web route.

**Why this priority**: MCP is an optional app capability. Its failure must be observable but must
not unnecessarily take down the primary app.

**Independent Test**: Deploy a healthy web app whose declared MCP endpoint refuses connections.
Verify the deployment remains running, the target shows a sanitized degraded status, and other
apps' MCP tools continue to function.

**Acceptance Scenarios**:

1. **Given** an app is healthy but its MCP endpoint is unreachable, **When** reconciliation retries
   fail, **Then** its MCP state becomes `degraded`, its tools are not advertised, and the app
   deployment remains `running`.
2. **Given** one degraded target, **When** a client lists or invokes tools belonging to other
   targets, **Then** those operations remain available.
3. **Given** agentgateway is unavailable, **When** Hola starts or deploys an app, **Then** normal
   control-plane and app deployment functions continue while system MCP health is degraded.
4. **Given** a target later recovers, **When** a retry or reconciliation succeeds, **Then** it
   becomes active without requiring the app to be reinstalled.

---

### User Story 6 - Recover deterministically after restart (Priority: P2)

After the Hola server, gateway, or host restarts, the aggregate endpoint is rebuilt from persisted
deployment state and converges without an operator rebuilding a second registry.

**Why this priority**: Self-hosted systems restart routinely. Derived configuration cannot become
an independent source of truth.

**Independent Test**: Install two fixture apps, delete the generated gateway config/state, restart
Hola, and verify the same target/tool set and public endpoint are restored from deployment data.

**Acceptance Scenarios**:

1. **Given** persisted active deployments, **When** the Hola server starts, **Then** it reconstructs
   the desired target set and atomically emits deterministic gateway configuration.
2. **Given** stale target/secret files for a deleted deployment, **When** startup reconciliation
   runs, **Then** stale state is removed before being considered active.
3. **Given** agentgateway starts before a valid config exists, **When** the init dependency runs,
   **Then** the required runtime directory and safe empty configuration exist and the container
   does not boot with an open/unconfigured listener.

### Edge Cases

- Two installations of the same catalog app are active simultaneously.
- Two apps expose tools with identical names.
- An upstream tool name already begins with another deployment's prefix.
- An app declares MCP on a Compose service different from its web ingress service.
- The declared service is absent from Compose, or the port/path is invalid.
- The endpoint accepts TCP connections but fails MCP initialization or returns an incompatible
  protocol version.
- The upstream lists no tools.
- The upstream changes its tool list without an app lifecycle event.
- App installation succeeds while agentgateway is down.
- Agentgateway reload rejects a newly generated configuration.
- A target is removed while a tool invocation is in flight.
- A release changes only its upstream credential, not its endpoint.
- A client holds an old MCP session across install/delete/restart.
- Authentik is reachable internally but its public issuer URL is unavailable to the client.
- Authentik rotates signing keys while clients have active tokens.
- A token is validly signed but has the wrong issuer, audience, resource, or required scope.
- An OAuth callback URI is not an exact member of the configured allowlist.
- A Hola MCP access token is revoked while a session is active.
- Runtime secret cleanup runs after a partial or failed app deletion.
- The configured MCP hostname conflicts with an app hostname.
- `HOLA_MCP_DOMAIN` is unset, malformed, not covered by TLS, or not publicly resolvable.
- The manifest attempts to place a scheme, hostname, query, fragment, traversal, or encoded
  traversal into the path.
- A malicious or compromised upstream returns oversized schemas, names, descriptions, results,
  logs, or protocol frames.
- *(Added 2026-12-16)* Two deployments' MCP services use the same Compose service name, so the same
  short alias exists on two networks the gateway is attached to (ISO-4).
- *(Added 2026-12-16)* An app on an MCP-enabled network calls the gateway's data plane, admin, stats
  or readiness listener directly, with or without a stolen valid credential (ISO-2b, ISO-3a/3b).
- *(Added 2026-12-16)* The host runs `HOLA_APP_NETWORK_ISOLATION=legacy`, or rolls back to it while
  MCP is enabled (FR-046).
- *(Added 2026-12-16)* The declared MCP service is scaled to more than one replica (MULTI-1).
- *(Added 2026-12-16)* One upstream speaks only 2025-era MCP while others speak 2026-07-28 (ERA-4).
- *(Added 2026-12-16)* A public tool name exceeds 64 characters after prefixing (AGG-2).
- *(Added 2026-12-16)* The gateway restarts while Authentik is down (FL2).
- *(Added 2026-12-16)* A user is removed from the MCP group but holds an unexpired access token
  (RV5).
- *(Added 2026-12-16)* A generated config that withdraws a grant is rejected by the gateway, which
  keeps the previous, more permissive config (RELOAD-2).
- *(Added 2026-12-16)* An upstream enforces a Host allow-list that names the public app host, not
  the internal name the gateway uses (HOST-1; Omnigraph's `OMNIGRAPH_MCP_ALLOWED_HOSTS`).
- *(Added 2026-12-16)* An endpoint path needs an install-time parameter (Hindsight's per-bank
  `/mcp/<bank>/`). *(2026-12-17: bounded `{name}` placeholder bound to a non-secret setting; a
  value outside the grammar makes the endpoint `invalid`; a changed value needs re-consent.)*
- *(Added 2026-12-17, slice 03 design)* An upgrade keeps an endpoint `id` but points it at a
  different service: re-consent mints a new target id and every profile grant of the old id turns
  `stale` (#737 item 3).
- *(Added 2026-12-17, slice 03 design)* A revoke lands while a periodic attachment pass is
  running: the pass it schedules runs after it in the deployment's chain and detaches (#737 item 4).
- *(Added 2026-12-17, slice 03 design)* The adapter store cannot be written while a narrowing
  generation is pending: the candidate is still applied; unconfirmed in time, the gateway stops.
- *(Added 2026-12-17, slice 04 design)* A host is restored from a backup taken before a token was
  revoked: every restored token is `revoked` (reason `restore`), no OAuth binding survives.
- *(Added 2026-12-17, slice 04 design)* An upstream's declared secret is emptied by an upgrade:
  the target is not rendered (`credential-unavailable`) and its file is deleted after confirmation.
- *(Added 2026-12-20, slice 06)* An IP-addressed target receives the client's `Host` (GW-HOST-1), so an
  upstream with a Host allow-list refuses every gateway call and, under `failOpen`, its tools simply
  vanish from `tools/list` (GW-FAILOPEN). Decided 2026-12-20 (Pending 11, option (a)): the renderer sets each target's `Host` to its own `<ip>:<port>`.
- *(Added 2026-12-20, slice 06)* A Hindsight bank setting names a bank that does not exist: reads say
  "not found", the first write creates it (HS-BANK-2). An unused bank slot is `invalid` and never
  consentable.
- *(Added 2026-12-20, slice 06)* Hindsight's direct `/mcp` is left open (`direct`): the MCP-only token is
  not configured, so a consented Hindsight target fails with 401 until the operator chooses
  gateway-only (Clarifications, slice 06 Q2).
- *(Added 2026-12-20, slice 06)* One upstream credential serves every profile granted its target: a
  profile limited to one Hindsight bank target cannot reach another bank through Hola, but the token
  the gateway holds can; Omnigraph graphs are limited only by the `hola-mcp` actor's graph policies,
  never per profile.

## Manifest Contract

An invalid `mcp` declaration is a pre-deployment configuration error, not a runtime degradation.
Draft finalization/install MUST fail with a clear validation error when a manifest explicitly
declares MCP but violates this contract. *(Amended 2026-12-16: the shipped manifest agreement says
every server coercer fails open for forward compatibility (`docs/MANIFEST_AGREEMENT.md`). Slice 02
reconciles the two: an invalid entry MUST never become activatable — whether it fails finalize or
is dropped with a reported warning, and apps CI rejects it at publish. A block without
`accepts: ["mcp@1"]`, or `accepts` without a valid block, registers nothing and is reported.)*
*(Settled 2026-12-17, slice 02: shape faults drop the entry at publish-time coercion with a
warning; resolution faults mark the endpoint `invalid` at finalize, so it can never be consented
or activated, and the install proceeds unless the request consents to an invalid endpoint, which
is refused with `MCP_ENDPOINT_INVALID` — Clarifications, Session 2026-12-17 (slice 02).)* The failure-isolation rule applies after a valid app has
been deployed: endpoint discovery and invocation failures degrade MCP without failing the app.

### Shape

> **Superseded 2026-12-16 (shape) →** the block is **plural** and is the acceptor block of
> `mcp@1`. The singular examples below are kept for history; the current shape is:
>
> ```jsonc
> {
>   "accepts": ["mcp@1"],
>   "mcp": [
>     {
>       "id": "default",
>       "transport": "streamable-http",
>       "service": "api",
>       "port": 3000,
>       "path": "/mcp",
>       "auth": { "mode": "bearer", "secretEnv": "APP_MCP_TOKEN" }
>     }
>   ]
> }
> ```
>
> The JSON-schema sketch and validation rules are in
> [contracts/mcp-manifest-block.md](./contracts/mcp-manifest-block.md) (PROPOSED, not yet
> accepted by any server or catalog). Field rules below still apply to each entry.

~~MVP adds an optional top-level `mcp` object to the bundle `manifest.json`:~~

```jsonc
{
  "mcp": {
    "transport": "streamable-http",
    "service": "api",
    "port": 3000,
    "path": "/mcp",
    "auth": {
      "mode": "bearer",
      "secretEnv": "APP_MCP_TOKEN"
    }
  }
}
```

Unauthenticated internal endpoint example:

```jsonc
{
  "mcp": {
    "transport": "streamable-http",
    "service": "app",
    "port": 8080,
    "path": "/mcp",
    "auth": { "mode": "none" }
  }
}
```

### Field semantics

| Field | Required | MVP rules |
|---|---:|---|
| `transport` | yes | Literal `streamable-http`. Unknown transports are rejected. |
| `service` | yes | Exact Compose service key. Must exist in the materialized app Compose model. |
| `port` | yes | Integer `1..65535`; internal container port only. It is never published on the host. |
| `path` | yes | Absolute HTTP path beginning with `/`; no scheme, authority, query, fragment, backslash, NUL, or dot-segment traversal. Length is bounded. |
| `auth.mode` | yes | `none` or `bearer`. Unknown modes are rejected. |
| `auth.secretEnv` | for bearer | Name of a manifest-declared secret environment parameter. Its resolved value is write-only. |
| `id` *(added 2026-12-16)* | yes | Stable endpoint id, `^[a-z0-9]{1,16}$`, unique within the block. Part of the target-id basis; renaming it is a new endpoint (re-consent). |

*Amended 2026-12-16:* every rule applies per entry; `service` must also resolve to a single
replica or an upstream that does not require `Mcp-Session-Id` (FR-054); `path` stays a literal
(install-time path parameters such as Hindsight's bank are a slice 06 design question, never
arbitrary substitution).
*Amended 2026-12-17 (slice 02):* `path` is canonical by grammar: `/`, or one or more segments
each `[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}` or a placeholder `{name}`, with an optional trailing
`/`, at most 256 characters. No `%`, so no encoded traversal or ambiguous escaping; no `.`/`..`
or empty segment; no `?`, `#`, `\`, `:`, `@`, whitespace or control character, so no query,
fragment, scheme, authority, userinfo or header injection. A placeholder is bound through the
entry's `params` (`{"<name>": {"env": "<non-secret defaultEnv key>"}}`, at most two) and resolved
at finalize to a value matching `^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,63}$`; the concrete path is what
consent snapshots. `id` follows `^[a-z0-9]{1,16}$`; an entry has no other keys.
*Pilot note 2026-12-20 (slice 06):* Hindsight uses one placeholder per endpoint and three endpoints
(`bank1`–`bank3`), each bound to its own bank setting; Omnigraph declares one endpoint, `bearer` with
the dedicated `OMNIGRAPH_MCP_TOKEN`. The exact blocks are [contracts/pilot-bundles.md](./contracts/pilot-bundles.md).

### Contract rules

- Unknown fields in `mcp` MUST be rejected or deliberately stripped by one shared coercion/
  validation function; they MUST NOT be silently interpreted differently across catalog, draft,
  deployment, and runtime paths.
- `mcp` metadata MUST flow from bundle detail to draft, finalized manifest, immutable release
  metadata, deployment metadata/status, and update/rollback paths without user editing.
- `auth.secretEnv` MUST reference a `defaultEnv` entry marked `isSecret: true`.
- The referenced parameter may use the existing manifest secret-generation recipe. The `mcp`
  block does not introduce a second secret generator.
- An empty bearer value is not permitted, even if the underlying parameter is otherwise optional.
- The manifest cannot specify an arbitrary URL, hostname, Docker network, TLS behavior, headers,
  gateway command, or public route. *(Amended 2026-12-16: nor CEL, policy, aliases, network labels,
  OAuth client settings or anything else that reaches generated gateway configuration.)*
- *(Added 2026-12-16)* `mcp` requires `accepts: ["mcp@1"]`; `provides: ["mcp@1"]` is dropped with a
  warning (platform-provided contract). Bundles adding `mcp` set a `minHolaVersion` floor so an
  older server that drops the unknown contract does not install them believing MCP works.
- *(Added 2026-12-17, slice 02)* Plural only: a singular `mcp` object is never normalized. No
  published manifest carries one (try-hola/apps `origin/main`, every bundle manifest and
  `catalog.json`); the reader returns no endpoints for it, the coercer reports it, and apps CI
  rejects it (`type: array`).
- *(Added 2026-12-16)* The block is registered in the manifest agreement
  (`manifest-contract.ts`, `docs/MANIFEST_AGREEMENT.md`) and in try-hola/apps
  `schemas/manifest.schema.json` before any bundle ships it.
- Apps requiring a non-bearer upstream scheme must provide bundle-level glue that exposes a
  bearer-compatible internal MCP endpoint. This keeps the server generic.
- The app bundle remains responsible for translating app-specific configuration formats. Hola
  owns only the generic endpoint, network, and secret-reference contract.

## Public Endpoint and Routing Contract

- New setting: `HOLA_MCP_ENABLED` ~~(new production installs default to enabled; explicit disable is
  permitted for development, repair, and staged upgrades)~~. **Superseded 2026-12-16 →** defaults to
  **disabled** on new installs and upgrades; MCP is an optional platform capability the operator
  turns on (research.md Decision 12).
- *(Added 2026-12-16)* Exposure: when enabled, the MCP route is private (reachable only where the
  operator's Hola is reachable today) unless the operator explicitly opts in to public exposure.
  Whether public exposure is offered for the MVP at all is an owner decision pending; hosted
  clients (claude.ai, ChatGPT, the Claude API connector) need it for the MCP route **and**
  Authentik (research.md §6). Authentication is mandatory in every exposure mode, including LAN
  and `HOLA_AUTH_MODE=none` dev hosts.
  *(Decided 2026-12-17, slice 03 design: private = Traefik `ipAllowList` of loopback, RFC 1918 and
  IPv6 unique-local ranges, overridable by `HOLA_MCP_PRIVATE_SOURCES`; public =
  `HOLA_MCP_EXPOSURE=public`, refused under `HOLA_AUTH_MODE=none`; Tailscale exposure not supported.)*
- New setting: `HOLA_MCP_DOMAIN`.
- Turnkey install default: `mcp.${HOLA_BASE_DOMAIN}`.
- Canonical MCP resource URI: `https://${HOLA_MCP_DOMAIN}/mcp`.
- `HOLA_MCP_DOMAIN` is reserved by the platform. Deployment host validation MUST reject an app
  that would claim the same hostname.
- The Hola server emits a platform/core Traefik route from `HOLA_MCP_DOMAIN` to the gateway's
  internal data-plane listener.
- The route covers `/mcp` and the well-known protected-resource metadata paths required by the
  selected MCP authorization specification. *(Amended 2026-12-16: the gateway serves the RFC 9728
  document for `/.well-known/oauth-protected-resource/mcp` naming the Authentik provider issuer
  (D1, D2); `CoreRoute` is `Host()`-only today, so the route gains a path restriction. Note that
  agentgateway's native PRM adds a hard-coded `mcp_protocol_version: "2025-06-18"`, D2.)*
- Traefik terminates TLS using the existing certificate-resolver behavior.
- The route MUST NOT attach the Authentik forward-auth middleware.
- The route and gateway MUST NOT publish a host port or enable Traefik's Docker provider.
- The gateway's admin/diagnostic listener MUST remain internal, disabled, or loopback-bound. It
  MUST NOT share the public MCP router. *(Amended 2026-12-16: admin, stats **and readiness** listen
  on unix sockets in a volume shared only with the Hola server; the defaults expose stats and
  readiness on `0.0.0.0` to every app network the gateway joins, ISO-2b, ADMIN-2.)*
- The endpoint MUST implement the MCP protocol version selected and verified during planning;
  ~~planning should target the current `2025-11-25` specification where agentgateway supports it.~~
  **Superseded 2026-12-16 →** version-aware: legacy `initialize` up to `2025-11-25` is always served
  (ERA-2); `2026-07-28` is negotiated only when every upstream supports it (ERA-1, ERA-4); the
  gateway is stateless (FR-047).
- Enabling MCP in production requires a configured ~~public~~ domain plus at least one working
  authentication path *(amended 2026-12-16: "public" only when the operator opted in to public
  exposure)*. If prerequisites cannot be provisioned, MCP readiness fails closed while
  the rest of Hola remains available.

## Network and Container Contract

- Add one platform service named `hola-mcp-gateway` using a pinned agentgateway image tag (and
  preferably pinned digest). Floating `latest`/development tags are prohibited.
  *(Amended 2026-12-16: pinned by index digest through a platform pin file; start-up refuses
  anything else. Runtime posture of ISO-5: uid 65532, read-only rootfs, `cap-drop ALL`,
  `no-new-privileges`, no Docker socket, no data-root mount, no control-plane API credential, no
  published port; config mounted read-only.)*
- *(Added 2026-12-16)* Add one platform service for the **auth adapter** (owner decision 1): on the
  platform side only, never attached to an app network; reaches Authentik for JWKS and
  introspection; reads the Hola token-verifier store and its introspection credential from
  owner-only files mounted read-only. Exact placement is a slice 03/04 interface (plan.md).
- ~~Add a platform-created external network named `hola-mcp`.~~ **Superseded 2026-12-16 → no
  shared MCP network exists** (#661).
- `hola-mcp-gateway` joins:
  - the existing platform `hola` network so Traefik can reach it; and
  - ~~`hola-mcp` so it can reach declared app MCP services.~~ **Superseded 2026-12-16 →** the
    default network of each deployment whose MCP participation is operator-enabled, through the
    declared-attachment reconciler (row reason `mcp`), and no other app network (FR-044).
- ~~During Compose materialization, Hola injects `hola-mcp` only into the service named by a valid
  active `mcp.service` declaration. It does not attach every app service.~~ **Superseded
  2026-12-16 →** Compose materialization adds no MCP network. Because the gateway then shares
  the app's whole default network (as Traefik and Authentik already do), confinement to the
  declared service, port and path is enforced by Hola-generated gateway configuration that apps
  cannot influence, and by the negative reach gates of SC-012 (FR-045).
- Existing web ingress networking remains unchanged. ~~If the MCP and ingress service are the same,
  that service belongs to both required networks without duplicate/invalid Compose output.~~
  *(Struck 2026-12-16: there is no second network.)*
- The app MCP service receives no host port and no public Traefik route.
- Internal target hosts are constructed by Hola from deployment-scoped Docker DNS names/aliases;
  the manifest never controls the host component. **Amended 2026-12-16:** MUST be
  deployment-unique on every network the gateway joins and resolve only to the declared service;
  a contract test proves it (ISO-4: an identical alias on two networks silently resolves to one).
  *(Amended 2026-12-17, combined PoC: recommended host = the Hola-injected alias `mcp-<deploymentId>`
  on the declared service's default-network attachment (the `attachRoutingAlias` pattern; 40
  characters whatever the service is called). The Compose container name also routes correctly
  but is unresolvable for service names over 19 characters (one DNS label ≤ 63). Either name can
  be captured by an app declaring it as an alias on a network that sorts earlier
  (HOST-ALIAS-SPOOF), so Hola MUST refuse app-declared aliases, hostnames and container names
  matching reserved platform names and MUST NOT render a target whose host resolves on more than
  one attached network. [poc/combined](./poc/combined/README.md).)*
  *(Amended 2026-12-17, owner decision: the host is not resolved by name when avoidable — Hola
  addresses a target by the IP it reads from the target's own network endpoint, re-read when the
  container is recreated, or by a reserved name it has verified unique among every endpoint's
  DNSNames on every network the gateway is attached to; FR-059–FR-061.)*
  *(Decided 2026-12-17, slice 02: the address form. The reconciler reads the IP of the one
  container of the deployment's project and declared service on its default network and
  re-reads it every pass; no alias is injected, so compose output is unchanged for every app;
  `hola-mcp-gateway` and `hola-mcp-auth` are reserved platform names — Clarifications, Session
  2026-12-17 (slice 02).)*
- Network and service-name injection MUST remain deterministic across restart, upgrade, rollback,
  and multiple installations of the same app.
- *(Added 2026-12-16)* Under `HOLA_APP_NETWORK_ISOLATION=legacy` no `mcp` attachment is made and MCP
  cannot be enabled (FR-046).
- *(Added 2026-12-16)* The data plane authorizes only requests whose source address is in the
  Traefik-facing (`hola`) subnet; a request from an app network is refused even with a valid
  credential (ISO-3b).
  *(Amended 2026-12-17: the rule is `frontendPolicies.networkAuthorization`, evaluated per
  connection before any route policy (CIDR-NETAUTHZ: the adapter is never called). As a route
  `authorization` rule it runs after the adapter, so an app can tell a valid credential (403) from
  an invalid one (401) — CIDR-ROUTE.)*

## Tool Naming and Protocol Behavior

- Every target uses a deterministic identifier derived from the stable deployment ID.
  **Amended 2026-12-16:** derived from deployment ID **and endpoint `id`**, rendered as a short
  (8–12 character) `[a-z0-9]` target id — no `_` (agentgateway rejects it in target names,
  CFG-VALIDATE) and no `.` (some clients reject it) — with the mapping persisted (FR-055).
- Public tool names use agentgateway's target prefixing and MUST be globally unique. The expected
  shape is `<target>_<upstreamToolName>`; exact legal-character normalization is fixed during
  planning and covered by contract tests. *(Amended 2026-12-16: confirmed shape, never truncated
  or hashed by the gateway, AGG-1/AGG-2; `prefixMode: always` so names do not change when a
  second app arrives, AGG-3; status warns about public names over 64 characters.)*
- Prefixing MUST use deployment identity, not only catalog app slug, because multiple instances of
  one app are legal.
- Hola MUST persist or deterministically reproduce the mapping from public target prefix to
  deployment ID for status and diagnostics.
- The gateway MUST route `tools/call` using the advertised public name and MUST NOT allow a client
  to bypass namespacing to address an internal target directly.
- Upstream tool schemas and annotations are preserved unless agentgateway requires standards-
  compliant normalization. Any lossy normalization discovered in the proof of concept must be
  documented in the plan. *(2026-12-16: none found — inputSchema byte-identical; outputSchema,
  annotations, `_meta`, structuredContent and isError preserved, PRES-1/PRES-2.)*
- After a desired target-set change, new sessions MUST see the new tool set within 10 seconds.
  *(Amended 2026-12-16: "the next discovery request", stateless mode.)*
- ~~Active sessions MUST either receive the appropriate list-changed notification or be invalidated
  so removed tools do not remain apparently callable.~~ **Superseded 2026-12-16 →** the gateway runs
  stateless; there are no gateway sessions to invalidate, and configuration-driven changes are not
  notified (the gateway never sends `list_changed` for them, SESS-4). Removed or ungranted tools
  fail closed per request (FR-017, FR-047). Upstream-originated `list_changed` is forwarded to
  stateful legacy sessions only (SESS-2) and is not relied on.
- Tool calls to a target that is no longer desired fail closed, even if an old session or cached
  tool name exists.
- MVP MUST enforce bounded request, schema, result, and timeout limits using agentgateway/Hola
  controls so one app cannot exhaust the aggregate endpoint. *(Amended 2026-12-16: the bounds
  available natively are route `timeout.responseIdleTimeout` (drops the stream without a JSON-RPC
  error and does not cancel the upstream, TIME-2) and `localRateLimit` (RATE-1); per-target
  `requestTimeout` does not bound streamed calls (TIME-1) and there is no concurrency cap (CONC-1) —
  recorded as gaps for slice 03.)*
- *(Added 2026-12-16)* Discovery waits for the slowest target (FAIL-1); per-target latency is
  reported in status and bounded by `responseIdleTimeout`.

## Client Authentication Contract

### OAuth path (preferred)

1. Client sends an MCP request without credentials.
2. Gateway returns `401` with a standards-compliant `WWW-Authenticate` challenge and protected-
   resource metadata URL. *(Amended 2026-12-16: the challenge comes from the auth adapter's
   decision; D1, CB2.)*
3. Protected-resource metadata identifies the canonical resource URI and the existing Authentik
   authorization server.
4. Client uses a pre-registered public client ID and an exact pre-approved redirect URI.
5. Client performs Authorization Code + PKCE (`S256`) in the user's browser.
6. Authentik applies normal authentication, MFA, and application access policies.
7. Authentik issues a short-lived access token bound to the MCP resource/audience.
   *(Amended 2026-12-16: `aud` = canonical resource URI set by a per-provider scope mapping on
   scope `hola:mcp`; Authentik ignores the RFC 8707 `resource` parameter, AS1/AS2.)*
8. Client retries with `Authorization: Bearer <access-token>`.
9. ~~Agentgateway validates signature, issuer, audience/resource, expiry/not-before, and required
   scope before processing MCP data.~~ **Superseded 2026-12-16 →** the auth adapter validates
   signature (RS256 only), exact issuer, `aud` = canonical resource, `exp`/`nbf` (zero leeway),
   `scope` ∋ `hola:mcp` (which rejects ID tokens, F-A3), then asks Authentik introspection
   (short cache, ≤ 2 s in the PoC) before the gateway processes any MCP data (FR-050).

OAuth requirements:

- Hola provisions or reconciles a dedicated Authentik MCP application/provider using the existing
  platform-agnostic provisioner boundary where feasible. *(Amended 2026-12-16: one per Hola
  instance, `per_provider` issuer, the audience scope mapping, the S256 policy and the group access
  policy, all drift-checked; must not rely on the `?managed=` lookup broken on 2025.10.4, hola#730;
  FR-056.)*
- The OAuth client is public; no reusable client secret is distributed to desktop/CLI clients.
- PKCE `S256` is mandatory. *(Amended 2026-12-16: Authentik 2025.10 makes PKCE optional and
  accepts `plain` (AS3); a provisioned expression policy enforces S256 (AS4).)*
- Redirect URIs are exact allowlist entries. A wildcard such as `.+` is prohibited.
  *(Amended 2026-12-16: strict matching; one fixed loopback callback port per documented client,
  `localhost` and `127.0.0.1` registered separately where a client needs both, AS5; Authentik's
  `regex` mode is not used.)*
- The default access policy is the platform administrator group unless an explicit operator-
  controlled allowed-group setting is introduced in the plan. *(Amended 2026-12-16: which
  Authentik groups map to which connection profiles by default is an **owner decision pending**;
  whatever is chosen, a principal with no profile sees nothing — default deny, FR-049.)*
- The issued access token MUST be distinguishable from dashboard and other app tokens by audience
  or equivalent resource binding.
- The gateway MUST NOT accept a token solely because it is signed by Authentik.
- The gateway MUST NOT pass the client token to an upstream application.
- OAuth discovery metadata and the unauthenticated 401 response may be public; tool enumeration,
  schemas, prompts, resources, invocation, and gateway diagnostics are authenticated.
- Authentik 2025.10's lack of DCR is an explicit MVP limitation. The endpoint MUST NOT advertise a
  registration capability that does not exist.
- The plan MUST include a compatibility matrix proving at least one real client works with a
  supplied/pre-registered client ID. Clients that require DCR use MCP access tokens in MVP.
  *(2026-12-16: the matrix is in research.md §6. Only the official TS SDK is proven; every real
  client is NOT RUN and no compatibility is claimed until the owner tests in research.md §7 pass.)*
- *(Added 2026-12-16)* Never use agentgateway's `provider: authentik` mode: it advertises the
  gateway as the authorization server and a mock DCR that hands the static client id to any
  redirect URI (D4, E2E4). Never place `jwtAuth` and `mcpAuthentication` on one route (GW9).
- *(Added 2026-12-16)* Removing a principal's MCP access in Hola also deletes that user's MCP
  access tokens in Authentik; group removal alone does not revoke issued tokens (RV5, FR-057).

### Hola MCP access-token path (compatibility fallback)

- MCP access tokens are a distinct credential class used only for the aggregate endpoint.
- Tokens are named, generated from cryptographically secure randomness, displayed only once,
  listable only as redacted metadata, and individually revocable.
- Token records include stable ID, display name, created time, optional expiration, last-used time,
  revocation state, and a non-reversible verifier/hash.
- The raw token MUST NOT be stored in normal deployment metadata, API responses after creation,
  logs, metrics, events, exports, or browser local storage.
- The Hola control-plane admin API key MUST never be accepted as an MCP token merely because both
  are bearer strings.
- The required MVP presentation is `X-API-Key: <hola-mcp-token>` to keep opaque fallback tokens
  distinct from OAuth bearer JWTs. Query-string tokens are prohibited. The plan MAY additionally
  support `Authorization: Bearer` for prefixed opaque MCP tokens only if coexistence with OAuth JWT
  validation is unambiguous and covered by security tests. **Amended 2026-12-16 (owner decision 1):**
  both `X-API-Key: hola_mcp_…` and `Authorization: Bearer hola_mcp_…` are accepted; the adapter
  disambiguates by the `hola_mcp_` prefix, refuses a request carrying more than one credential,
  and never falls through from one validator to the other. The bearer form is **not yet proven**
  by any PoC and is a slice 04 gate. *(2026-12-17: exercised in the combined PoC harness with the
  revised stand-in adapter — TOK-PRESENT, TOK-REJECT, TOK-REVOKE PASS; it stays a slice 04 gate for
  Hola's own adapter and for real clients.)*
- Token validation occurs before any MCP initialization result or tool metadata is returned.
- Revocation MUST prevent new requests within 10 seconds. Existing sessions must be terminated or
  rejected on their next authenticated request.
- ~~MVP tokens grant access to the whole aggregate endpoint. Fine-grained per-target/per-tool scopes
  are future work and MUST NOT be implied in the UI/API.~~ **Superseded 2026-12-16 →** every token is
  bound to exactly one connection profile and sees only what that profile grants (FR-049).
  Expiry and last-used are tracked by Hola (agentgateway has neither natively, gateway README
  "Gaps against profiles").
- Production startup with neither working OAuth nor at least one deliberate token-auth mechanism
  MUST fail the MCP readiness check rather than expose anonymous access.

## Upstream Authentication and Secret Handling

- `auth.mode=none` means the internal app endpoint itself has no credential. It is still reachable
  only through the dedicated Docker network and the externally authenticated gateway.
  *(Amended 2026-12-16: "dedicated network" → the app's own default network, which the app's other
  services always shared; from outside the app, only through the authenticated gateway.)*
- `auth.mode=bearer` means Hola resolves `auth.secretEnv` from the active release and supplies that
  credential to agentgateway for the selected target.
- The external client's `Authorization`, cookies, and Authentik identity headers are removed before
  upstream dispatch unless a future explicit identity-propagation feature is designed.
- Runtime secret files live under a dedicated data-root directory with owner-only permissions and
  deterministic deployment-scoped names that reveal no secret value.
- Generated non-secret gateway config references secret files; it SHOULD NOT embed raw upstream
  credentials. *(Amended 2026-12-16: MUST NOT — file-sourced credentials work with hot rotation,
  UPAUTH-1, SECRET-1.)*
- If the selected agentgateway version cannot consume a bearer credential from a file, the plan
  must design an equivalently protected mechanism and explicitly document the exposure tradeoff.
  *(2026-12-16: it can; condition not triggered.)*
- ~~Durable upstream secret storage must follow a single Hola secret-store abstraction. Base64 alone
  is not encryption. Planning must either use an existing resolved deployment secret without
  creating a second durable copy or introduce authenticated encryption under a platform master
  key.~~ **Superseded 2026-12-16 (owner decision 4) →** MCP secrets live in new owner-only secret
  files (`0600` files, `0700` directories, readable by the Hola server), separate from release
  manifests: one upstream credential file per target, mounted read-only into the gateway; the
  adapter's introspection credential likewise into the adapter; MCP token verifiers (hashes) in
  Hola state. Base64 is still not encryption. Moving other app secrets out of release manifests is
  a recorded follow-up (FR-053).
  *(PoC note 2026-12-17: the `0600`/`0700` Hola-owned wording is not readable by the gateway's
  uid 65532; superseded by the layout decided 2026-12-17 — see FR-053.)*
- Runtime config/secret writes are atomic. Permissions are applied at creation, not repaired later.
- Secrets are redacted from structured logs and error messages, including upstream response
  headers/bodies that might echo authorization material.
- Secret deletion occurs on target removal and is reconciled on startup.

## Desired-State Reconciliation and Lifecycle

### Source of truth

The desired target set is computed from Hola deployment/release records. A deployment contributes
one target only when all of the following are true:

- it has an active release;
- its lifecycle/status is eligible for traffic (`running`/active, as finalized in planning);
- the active finalized manifest has a valid `mcp` block;
- the referenced service exists in the materialized Compose model; and
- required upstream secret material resolves successfully.

**Amended 2026-12-16:** one target **per consented endpoint** (not per deployment), and only when,
in addition: the manifest also declares `accepts: ["mcp@1"]`; the operator has enabled the
deployment's MCP participation and consented to that endpoint for the active release; the host's
isolation mode is `enforce` (FR-046); the `mcp` platform attachment is in place; and the MCP
provider (gateway) is enabled. Which principals may then use the target is a separate question
answered by connection profiles (FR-049).

Agentgateway configuration, discovery cache, and status files are derived state. Operators cannot
manually add persistent targets through agentgateway and expect Hola to preserve them.

### Lifecycle ordering

| Event | Required MCP ordering |
|---|---|
| First install | Validate declaration during draft/finalize; inject network/secret during lifecycle materialization; start app; verify eligible endpoint; add target only after deployment becomes active. *(Amended 2026-12-16: no network is injected; record the operator's opt-in/consent (create-time consent or later enable); write the upstream credential file; attach the gateway (`mcp` row) after `compose up`; validate, write and confirm the gateway config; then add the target.)* |
| Restart | Keep stable target identity; mark temporarily unavailable if needed; reconcile after app returns. |
| Stop | Remove/disable target before or as the app stops so tools are not advertised against an intentionally stopped endpoint. *(Amended 2026-12-16: and detach the gateway before `compose down`, as every attachment is.)* |
| Promote/update | Build new release; after new release is active, atomically replace target metadata/secret and refresh discovery. *(Amended 2026-12-16: effective set = current grants ∩ the new release's declared endpoints; a widened endpoint needs re-consent before it activates; a narrowed one is removed automatically; a promote reverted before `up` reverts MCP consent with the other grants, spec 014.)* |
| Rollback | Same atomic switch semantics as promote, using rollback release metadata. |
| Delete | Remove/disable target and runtime secret before Compose teardown whenever possible; deletion proceeds even if gateway reconciliation fails, with startup cleanup guaranteed. *(Amended 2026-12-16: the removal step sits beside the private-ingress offboard, before teardown — `onDeploymentRemoved` runs too late; profile grants naming the deployment are withdrawn in the same step.)* |
| Hola startup | Rehydrate deployments, compute complete desired set, remove stale files, emit full deterministic config, then verify observed state. |
| Gateway restart | Reload the last valid desired config, then accept a full reconcile from Hola; no manual registration. *(Amended 2026-12-16: holds only because the gateway config carries no JWKS URL — with one, the gateway refuses to start while Authentik is unreachable, FL2; the adapter owns JWT validation. Config is re-applied from the read-only file, RESTART-1.)* |
| *(Added 2026-12-16)* Enable / consent / disable on a running deployment | Enable: record consent (grant kind `mcp`, under the grant lock; 2026-12-17), attach, add target, no app restart. Disable or revoke: apply the withdrawal barrier (adapter denial / detach) first, then remove the target; confirmed within 10 s. |
| *(Added 2026-12-16)* Host switches to `legacy` isolation | Every MCP target is withdrawn and the `mcp` attachments removed; status names the reason (FR-046). |

### Reconciliation properties

- Idempotent: reconciling the same desired set produces byte-identical non-secret config and no
  duplicate targets.
- Full-set: startup and repair can replace the entire target set, not only replay incremental events.
- Atomic: clients see either the previous valid config or the next valid config, never a partial
  file.
- Serialized: concurrent deployment completions cannot overwrite each other's targets.
- Retryable: transient gateway/endpoint failures use bounded exponential backoff with jitter.
- Last-known-good: an invalid newly generated/reloaded config does not destroy the prior valid
  configuration for unrelated targets.
  *(Amended 2026-12-16: agentgateway already keeps the previous config when a reload is rejected,
  RELOAD-2 — which also means a withdrawal carried by a rejected file does not apply. Hola runs the
  pinned image's `--validate-only` against the candidate with the real secret files mounted
  before an atomic write, then confirms `configReload.synchronized && lastError == null` on the
  admin unix socket; readiness is not a signal, ADMIN-1. FR-052.)*
- Fail-closed removal: once a target is no longer desired, calls cannot continue merely because
  agentgateway reload failed.
  *(Amended 2026-12-16: mechanism — credential revocation is decided per request by the adapter and
  never needs a reload; grant/enablement withdrawal applies a barrier (adapter denial for the
  affected profiles, gateway detach from the app network, or gateway stop) until the new config is
  confirmed.)*
- *(Added 2026-12-16)* Generation-tagged: each rendered config carries a Hola generation id in a
  comment or metadata so status can report desired vs observed generation; there is no native
  applied-generation counter, so observation compares `/config_dump` with the rendered intent.
- Observable: desired, loading, active, degraded, and removing states are distinguishable without
  exposing credentials.

## Service and State Model

### Service boundary

Introduce an `McpAggregationService` interface with Real and Mock implementations registered in
the standard service factory. The exact method names are planning details, but the boundary must
cover:

- manifest/deployment eligibility validation;
- full desired-set reconciliation;
- target removal/disable before teardown;
- gateway and target health/status;
- client token lifecycle or integration with the component that owns it; and
- restart recovery.

*Amended 2026-12-16:* the boundary also covers enablement/consent state (slice 02), connection
profiles and the adapter's store (slice 04), and the platform attachment input (slice 02/03). The
auth adapter is a separate Hola-owned component with its own Real/Mock boundary on the server side
(the store writer and the Authentik provisioning), so default tests stay hermetic.

Deployment orchestration depends on the interface, never directly on agentgateway APIs/config
format. Agentgateway-specific rendering and health behavior live behind the Real implementation.

### Key entities

- **AppMcpConfig**: immutable, finalized manifest metadata: transport, service, port, path, and
  upstream auth declaration.
- **McpTargetDesiredState**: derived target identity, deployment/release IDs, internal endpoint,
  auth secret reference, enabled state, and deterministic public prefix.
- **McpTargetStatus**: redacted observed state: target/deployment IDs, desired state, observed
  status, discovered tool count, last successful sync, retry time, and sanitized last error.
- **McpGatewayStatus**: enabled state, public URL, authentication modes, readiness, loaded target
  count, active/degraded counts, agentgateway version, and last reconciliation time.
- **McpAccessToken**: named fallback token metadata and verifier; raw token exists only at creation.
- **ProvisionedMcpAuthRef**: opaque Authentik provider/application/client identifiers needed for
  idempotent reuse and deprovisioning. No client/user token is persisted here.
- *(Added 2026-12-16)* **McpEndpointDeclaration**: one entry of the plural block (`id`, service,
  port, path, transport, auth) — replaces the singular **AppMcpConfig** shape.
- *(Added 2026-12-16)* **McpEnablement / McpEndpointConsent**: per deployment: enabled flag, and per
  endpoint the consented snapshot (service, port, path, auth mode, secret reference) pinned to the
  release it answers, appended to the deployment's grant history, revocable.
  *(Amended 2026-12-17, slice 02: stored on the deployment record as grant-state fields
  `mcpEnabled` and `mcpConsents` — each consent `{endpointId, releaseId, targetId, snapshot,
  consentedAt, consentedBy?}` — under grant kind `mcp`; see [data-model.md](./data-model.md).)*
- *(Added 2026-12-16)* **McpConnectionProfile**: id, name, default-deny grants
  `{deploymentId, endpointId, tools?: string[]}`, which Authentik groups map to it (if any).
- *(Added 2026-12-16)* **McpAccessToken** *(amended)*: bound to one profile; prefix `hola_mcp_`;
  SHA-256 verifier; expiry; last-used.
- *(Added 2026-12-16)* **McpTargetId mapping**: deployment id + endpoint id → short target id,
  persisted so names never change.
- *(Added 2026-12-16)* **McpGeneration**: monotonically increasing id of the rendered config, with
  desired vs confirmed state.

Data shapes are sketched in [contracts/](./contracts/README.md) and finalised by the owning slice.

### Runtime artifacts

Planning may refine names, but all artifacts belong under the Hola data root and are treated as
generated state:

```text
runtime/mcp/
  config.yaml              # last desired, non-secret agentgateway config
  config.last-good.yaml    # optional rollback copy
  status.json              # redacted desired/observed reconciliation state
  secrets/
    <deployment-id>.token  # upstream bearer material, mode 0600
```

*Amended 2026-12-16:* per-**target** credential files (`<target-id>.token`, so one per endpoint),
directories `0700`; the adapter store and introspection credential sit in a sibling owner-only
tree; the admin/stats/readiness sockets live in a runtime volume shared only by the gateway and
the Hola server. Proposed layout: [contracts/gateway-config.md](./contracts/gateway-config.md).

No runtime artifact is committed or included in ordinary support bundles without redaction.

## Control-Plane API and Operator Visibility

The plan MUST define shared SDK types and authenticated API routes that provide at least these
behaviors. Exact route grouping may follow existing conventions.

### Status

- Read aggregate gateway status, public endpoint URL, advertised auth methods, OAuth issuer/client
  metadata safe to disclose to an authenticated operator, and target counts.
- Read per-target redacted status keyed by deployment ID. *(Amended 2026-12-16: keyed by
  deployment ID + endpoint ID, with the target id, the long-name warning and per-target latency.)*
- Surface an app's MCP capability and status in deployment detail responses. *(Amended
  2026-12-16: distinguish declared / enabled / consented / pending consent / active / degraded /
  unavailable-with-reason (e.g. legacy isolation); extend `DeploymentContracts` and the
  `/api/contracts` rollup, which enumerates `CONTRACTS` so `mcp@1` appears automatically.)*
- Provide a manual reconcile/refresh action for administrators only. It recomputes desired state;
  it does not create arbitrary targets.
- *(Added 2026-12-18, slice 05 Q1–Q3.)* Read and change the operator switch and exposure
  (`manage:system`); the status names the host gate, the operator switch, the effective state, the
  exposure and its source, the route state and reason, the desired and applied generations, the
  auth modes on offer, pending consents and per-target tool counts with the 64-character warning
  and the targets no listing has covered. Route table:
  [contracts/mcp-control-api.md](./contracts/mcp-control-api.md).
- *(Added 2026-12-18, slice 05.)* A change to a setting an endpoint's `params` binds re-resolves
  that endpoint; an invalid value is refused before anything is written, and a changed path is a
  widening that waits for re-consent (FR-048), named in the response.

### MCP access tokens

- Create a named token with optional expiration; return raw token once. *(Amended 2026-12-16:
  bound to one connection profile.)*
- *(Added 2026-12-16)* Create, list, update and delete connection profiles; enable/disable a
  deployment's MCP participation and answer endpoint consent (re-using the grant routes and the
  `manage:grants` capability where the slice 02 design folds MCP into the grant machinery).
- List redacted token metadata.
- Revoke/delete a token idempotently.
- Never provide a "show token again" endpoint.
- *(Added 2026-12-18, slice 05.)* Rotate a token (a new one-time value; the old token is revoked in
  the same write). Bind and unbind an OAuth user to a profile. Request a tool listing with an MCP
  credential the operator holds (Q3). Read a bounded audit view of control-plane MCP changes and
  of the adapter's recent decisions. Copy client setup for harness-tested configurations only
  (Q5).

### Authorization

- Status reads require authenticated control-plane access.
- Reconcile and token mutations require administrator/manage capability.
- MCP data-plane credentials do not grant control-plane API access.
- Control-plane credentials do not automatically grant MCP data-plane access.
- *(Added 2026-12-18, slice 05 Q2.)* Status reads: any signed-in principal. Profiles, grants,
  tokens, listings, audit, client setup: `manage:grants`. OAuth bindings: `manage:users`. Provider
  switch, exposure, reconcile: `manage:system`. A data-plane credential on a control route: `401`.

### UI/CLI scope

- A dedicated MCP management console is not required for MVP.
- Existing system/deployment views SHOULD surface a concise enabled/active/degraded status and the
  aggregate URL.
- Token management must be available through at least one supported operator surface (API plus
  web or CLI). The implementation plan must name that surface and include safe one-time display.
  - **Amended 2026-12-18 (slice 05):** all four surfaces (API, SDK, CLI `hola mcp …`, and a web
    Settings → MCP page with a deployment MCP section and an install/upgrade consent step) carry
    the same operations with one persisted meaning; that page is not a dedicated console. The
    one-time value is shown once with a copy control and is never retrievable again; the CLI
    prints it once on standard output, or writes it to a new `0600` file with `--token-file`.

## Functional Requirements *(mandatory)*

### Platform and manifest

- **FR-001**: The system MUST accept an optional, validated top-level `mcp` manifest block matching
  the contract in this specification.
  - **Amended 2026-12-16:** plural `mcp: [...]` with stable endpoint `id`s, the acceptor block of
    the platform-provided provisioned contract `mcp@1`; requires `accepts: ["mcp@1"]`; parsed by one
    shared pure reader (pattern `backupParticipations`). Declaration is support, not privilege
    (FR-048). [contracts/mcp-contract.md](./contracts/mcp-contract.md)
  - **Amended 2026-12-17 (slice 02):** plural only; a singular object yields no endpoints and is
    reported (no published manifest carries one).
- **FR-002**: The system MUST preserve `mcp` metadata unchanged through catalog detail, draft,
  finalize, release, deployment, promote, rollback, and restart rehydration paths.
- **FR-003**: The system MUST reject invalid service, port, path, transport, auth mode, or bearer
  secret references before activating an MCP target.
  - **Amended 2026-12-16:** per entry; an entry that fails validation, or whose service is absent
    from the resolved compose, or whose `secretEnv` resolves empty, MUST never become activatable;
    slice 02 settles fail-finalize vs drop-with-report against the manifest agreement's fail-open
    coercers.
  - **Settled 2026-12-17 (slice 02):** shape faults are dropped with a warning at publish-time
    coercion; resolution faults (service absent, more than one replica, not on the default network
    or `network_mode` set, `secretEnv` not an `isSecret` entry or empty, path parameter value
    outside its grammar) mark the endpoint `invalid` at finalize with a reason; an invalid endpoint
    cannot be consented, and a request consenting to one is refused (`MCP_ENDPOINT_INVALID`).
- **FR-004**: Apps without `mcp` metadata MUST retain their current install/runtime behavior.
  - **Amended 2026-12-16:** also: an app that declares `mcp@1` but is not enabled, and every app
    while the MCP provider is disabled, renders a byte-identical compose and gets no `mcp`
    attachment.

### Gateway and networking

- **FR-005**: Production Compose MUST include a pinned standalone agentgateway service with no
  host-published data or admin ports.
  - **Amended 2026-12-16:** pinned by index digest through a platform pin file; runtime posture of
    ISO-5; no Docker socket, no data-root mount, no control-plane API credential;
    admin/stats/readiness on unix sockets (FR-045, FR-051). The auth adapter (FR-050) is a second
    platform service under the same rules.
- **FR-006**: Traefik MUST expose one stable TLS MCP hostname as a platform/core route using only
  the file provider.
  - **Amended 2026-12-17 (slice 03 design):** the router is `Host(HOLA_MCP_DOMAIN) && (Path(/mcp) ||
    Path(/.well-known/oauth-protected-resource/mcp))`, emitted only while the provider is enabled,
    the domain is set and both the gateway and the adapter containers exist (status
    `route-withheld` otherwise); private by default (FR-058).
- **FR-007**: The MCP route MUST NOT use browser-oriented Authentik forward-auth middleware.
- **FR-008**: ~~The system MUST create/use a dedicated `hola-mcp` network and attach only the
  gateway and declared MCP service for each eligible app.~~ **Superseded 2026-12-16 → FR-044.**
- **FR-009**: App MCP endpoints MUST NOT receive individual public Traefik routes or host ports.
  - **Amended 2026-12-16:** Hola MUST NOT create any MCP-specific per-app route or host port. An
    app's own pre-existing public route is outside this requirement (Hindsight and Omnigraph publish
    `/mcp` today); slice 06 decides, per bundle, whether that stays, and the aggregate MUST NOT add
    new public bypasses.
  - **Amended 2026-12-20 (slice 06, owner decision on Pending 6):** gateway-only by default — a new
    install of a pilot bundle closes its direct `/mcp`; an existing install keeps it until the operator
    changes the bundle's direct-route setting (upgrade semantics: Pending 12, decided: `upgradeValue`). Omnigraph closes it by
    the Host allow-list, Hindsight by its nginx answering 404 and its API taking the MCP-only token;
    neither adds a bypass, and the docs never say the gateway protects a direct route left open.

### Aggregation and lifecycle

- **FR-010**: The gateway MUST expose tools from all and only the desired eligible target set.
  - **Amended 2026-12-16:** "all" = all targets in the desired set (Desired-State § Source of truth,
    amended), and a request sees only the subset its connection profile grants (FR-049).
- **FR-011**: Public target/tool names MUST be deterministic, deployment-scoped, and collision-safe.
  - **Amended 2026-12-16:** basis = immutable deployment ID + endpoint `id` + upstream tool name;
    short target id (FR-055).
  - **Amended 2026-12-17 (slice 03 design):** the target id is re-minted when a re-consented snapshot names a different `service`
    (Clarifications, Session 2026-12-17 (slice 03)); ids are never reused.
- **FR-012**: The system MUST add/update a target after the corresponding release becomes active.
- **FR-013**: The system MUST remove/disable a target before app teardown whenever possible and
  MUST guarantee eventual removal after partial failure.
  - **Amended 2026-12-17 (slice 03 design):** "before teardown" means the target has left the rendered set and that generation
    is confirmed — or the profile barrier is up — before `detachPlatformAttachments` and `compose
    down`; a `compose down` that fails still leaves the target removed; start-up drops every target
    whose deployment no longer exists and deletes its credential file.
- **FR-014**: Startup MUST fully reconstruct gateway desired state from persisted Hola deployments.
  - **Amended 2026-12-16:** from persisted deployments **and** the persisted MCP platform state
    (enablement, consents, profiles, token verifiers, target-id mapping).
  - **Amended 2026-12-17 (slice 04 design):** after a restore, profiles and the target-id ledger come back, tokens come back
    `revoked` (reason `restore`) and OAuth bindings do not come back (Clarifications, Session
    2026-12-17 (slice 04)).
- **FR-015**: Reconciliation MUST be idempotent, serialized, atomic, and safe under concurrent app
  lifecycle completions.
  - **Amended 2026-12-16:** plus: generation ids; candidate validated with the pinned image's
    `--validate-only` before an atomic write; reload confirmed via `configReload` (FR-052);
    serialized like `PlatformAttachmentReconciler.reconcileAll` (a pass already running is awaited).
  - **Amended 2026-12-17 (slice 03 design):** startup and periodic attachment passes run each deployment through the
    per-deployment chain and compute its target when that pass starts (#737 item 4); the gateway
    pass keeps a persisted desired/applied generation pair and one apply runs at a time,
    coalescing requests that arrive while it runs.
- **FR-016**: A degraded MCP target MUST NOT fail an otherwise healthy app deployment or unrelated
  MCP targets.
- **FR-017**: Removed targets MUST fail closed for both new and stale sessions.
  - **Amended 2026-12-16:** evaluated per request (stateless gateway), so neither a stale client
    list nor a cached tool name can reach a removed or ungranted target (SESS-3, ERA-5, AUTHZ-1).
- **FR-018**: New sessions MUST observe an app-set change within 10 seconds of successful lifecycle
  reconciliation.
  - **Amended 2026-12-16:** "new sessions" → "the next discovery request" (stateless).
- **FR-019**: ~~Active sessions MUST be notified of tool-list changes or invalidated/reconnected;
  silent indefinite staleness is not acceptable.~~ **Superseded 2026-12-16 → FR-047.**

### Authentication and authorization

- **FR-020**: The public MCP endpoint MUST require authentication in production before revealing
  tools, schemas, prompts, resources, or invocation results.
  - **Amended 2026-12-16:** and **authorization**: discovery is filtered to the requester's profile
    and every invocation is re-checked (FR-049).
  - **Amended 2026-12-17 (slice 04 design):** under `HOLA_AUTH_MODE=none` only Hola MCP tokens can authenticate and the route
    stays private; there is no anonymous MCP.
- **FR-021**: OAuth-capable requests MUST follow MCP protected-resource discovery and use Authentik
  Authorization Code + PKCE with a pre-registered public client in MVP.
  - **Amended 2026-12-16:** one pre-registered public client per instance under FR-056; no DCR/CIMD
    on Authentik 2025.10 (AS9).
- **FR-022**: The gateway MUST validate token issuer, signature, temporal claims, and MCP-specific
  audience/resource binding.
  - **Amended 2026-12-16:** validated by the auth adapter (FR-050): RS256 only, exact `per_provider`
    issuer, `aud` = canonical resource set by a scope mapping (Authentik ignores RFC 8707),
    `exp`/`nbf` with zero leeway (native has a fixed 60 s, GW8), `scope` ∋ `hola:mcp` (rejects ID
    tokens, GW2), then introspection.
- **FR-023**: Tokens issued for the Hola dashboard or another app MUST NOT authorize MCP access.
- **FR-024**: The system MUST support separately issued named/revocable MCP access tokens as a
  compatibility path.
  - **Amended 2026-12-16:** each token is bound to one connection profile, prefixed `hola_mcp_`,
    presented as `X-API-Key` or `Authorization: Bearer`, hashed at rest, with expiry and last-used
    kept by Hola.
  - **Amended 2026-12-17 (slice 04 design):** `<id>` is 12 characters of `[a-z2-7]`, `<secret>` exactly 32 bytes base64url;
    expiry is mandatory (default 90 days, at most 365); rotation revokes the old token in the same
    store write; last-used comes from the adapter's usage file at minute resolution.
- **FR-025**: The Hola admin API key MUST NOT serve as an MCP access token.
  - **Amended 2026-12-16:** and MCP tokens are not control-plane credentials: they are never
    registered in the control-plane `AuthService` (`simple-factory.ts:227-235`); control-plane
    credentials grant no MCP access.
- **FR-026**: Revoked/expired MCP tokens MUST be rejected within 10 seconds and before upstream
  dispatch.
  - **Amended 2026-12-16:** also OAuth access tokens (adapter introspection, ≈2 s in RV3), and
    withdrawal of a profile grant or of a deployment's enablement; applies to existing connections
    and cached lists on their next request; Hola-token revocation is milliseconds (RV4).
  - **Amended 2026-12-17 (slice 03 design):** profile-grant and enablement withdrawal is enforced by the adapter's profile
    barrier before and independently of the reload (FR-052); OAuth unbinding by the adapter store
    on its next re-read. The 10 s bound therefore holds when a reload is rejected (RELOAD-2).
- **FR-027**: The gateway MUST NOT forward external client credentials to app targets.
  - **Amended 2026-12-20 (slice 06):** the client's `Host` reached an IP-addressed target unchanged
    (research GW-HOST-1); the renderer now sets each target's `Host` to its own `<ip>:<port>` (owner
    decision on Owner Decisions Pending 11, option (a)).
    Pilot identities: Omnigraph's gateway credential is the dedicated actor `hola-mcp` (graph-only
    policy, never `hola-admin`); Hindsight's is the MCP-only token, which reaches every bank over MCP
    and is disclosed as such (Clarifications, Session 2026-12-20 (slice 06)).
  - **Amended 2026-12-16:** every rendered target carries a header-strip policy removing at least
    `authorization`, `x-api-key`, `cookie`, `x-authentik-*`, `x-forwarded-*`; a contract test
    renders each target and asserts it (default passthrough, UPAUTH-2a). The `*` families are
    expanded to exact header names, since wildcard removal is unverified
    ([contracts/gateway-config.md](./contracts/gateway-config.md#target-entry)).
  - **Amended 2026-12-17 (combined PoC):** wildcard removal is **not** honoured — `x-authentik-*` and
    `x-forwarded-*` pass `--validate-only` and remove nothing (HDR-WILDCARD) — so the rendered lists
    are exact names (route: 27; per target: 26, in [poc/combined](./poc/combined/README.md)), checked by HDR-EXACT with Bearer and
    X-API-Key presentations. A target with `backendAuth` MUST NOT list `authorization`: `backendAuth`
    runs before the backend header modifier and the strip deletes the gateway's own credential
    (HDR-TARGET-AUTHZ); the client's `Authorization` is removed by the route-level list.

### Upstream credentials and security

- **FR-028**: For bearer-authenticated targets, the system MUST supply the active release's
  referenced secret without requiring it from the MCP client.
  - **Amended 2026-12-16:** per endpoint; the value is written to that target's owner-only
    credential file (FR-053) from the active release's resolved env; a missing or empty value leaves
    the endpoint non-activatable and reported — never an empty credential (contrast
    `resolveIdentitySecret`, which only warns).
  - **Amended 2026-12-17 (slice 04 design):** read from the active release's resolved environment at every render, never
    cached; a rollback uses the rolled-back-to release's value; missing or empty → the target is
    not rendered (`credential-unavailable`).
- **FR-029**: Secret values MUST be write-only and redacted from APIs, logs, metrics, events,
  exports, status, tool metadata, and non-secret gateway configuration.
- **FR-030**: Runtime secret files MUST be owner-only, atomically written, and removed when no
  longer desired.
- **FR-031**: Durable secret material MUST use an approved secret-store/encryption design; base64
  encoding alone is insufficient.
  - **Amended 2026-12-16:** the approved design is owner decision 4: owner-only secret files
    (FR-053). Encryption at rest remains future work platform-wide.
- **FR-032**: Internal target URLs MUST be constructed from validated platform-owned components to
  prevent SSRF and manifest-controlled arbitrary network access.
  - **Amended 2026-12-16:** and the host MUST be deployment-unique on every network the gateway
    joins and resolve only to the declared service (ISO-4), contract-tested.
  - **Amended 2026-12-17:** recommended host and its two mandatory guards (reserved-name refusal,
    pre-render ambiguity check): § Network and Container Contract and
    [contracts/attachment-row.md](./contracts/attachment-row.md#upstream-host-naming-iso-4).
  - **Decided 2026-12-17 (slice 02):** the target's host is the IP read from the declared
    service's endpoint on the deployment's default network (FR-059's first form); its port and
    concrete path come from the consented snapshot. No name, so no alias to spoof.
- **FR-033**: The gateway MUST enforce bounded connection, initialization, invocation, response,
  and schema limits so one target cannot exhaust the platform.
  - **Amended 2026-12-16:** natively available: route `responseIdleTimeout` (crude: drops the
    stream, TIME-2) and `localRateLimit` (RATE-1); no concurrency cap exists (CONC-1) and per-target
    `requestTimeout` does not bound streams (TIME-1). Slice 03 records the remaining gap or closes
    it.
  - **Amended 2026-12-17 (slice 03 design):** slice 03 renders `localRateLimit` (default 600 requests/60 s) and
    `responseIdleTimeout` (default 120 s), both bounded settings, never a retry policy, and reports
    `concurrencyBound: none`; the launch decision stays Owner Decisions Pending 8.
  - **Amended 2026-12-27 (slice 07, Pending 8 (B)):** the MCP route also carries a Traefik
    `inFlightReq` cap, `HOLA_MCP_MAX_IN_FLIGHT` (default 64, 1–1000; an invalid value withholds the
    route), counted as one bucket for the whole route whatever the client or Host spelling, after the
    private-source check; status reports `concurrencyBound: ingress` with the value in `limits`.

### Operations and visibility

- **FR-034**: System and deployment status APIs MUST expose redacted gateway/target health and
  sanitized errors.
  - **Amended 2026-12-18 (slice 05):** `GET /api/mcp/status` and `GET /api/mcp/targets`, the
    deployment detail's `contracts.mcp`, and a `mcp` diagnostics area. A healthy app with a degraded
    MCP target reads as such: app health and target state are separate fields. Target health
    beyond "configured" is `listed`/`not-listed` from the last operator listing (Q3), never
    inferred.
- **FR-035**: The system MUST expose an administrator-only reconcile action that recomputes desired
  state from deployments.
  - **Amended 2026-12-18 (slice 05):** `POST /api/mcp/reconcile` (`manage:system`) requests a pass
    (`reason: 'operator'`) and returns the generation it will apply; it never adds a target.
- **FR-036**: Operators MUST be able to create, list metadata for, and revoke MCP access tokens
  without ever retrieving a stored raw token.
  - **Amended 2026-12-16:** tokens are created against a profile; profiles themselves are
    created/updated/deleted by operators; surfaces are owned by slice 05.
  - **Amended 2026-12-18 (slice 05):** the surfaces are the routes of
    [contracts/mcp-control-api.md](./contracts/mcp-control-api.md), the SDK `mcp` group, `hola mcp
    profile|token|binding` ([contracts/mcp-cli.md](./contracts/mcp-cli.md)) and Settings → MCP;
    rotation and the 365-day expiry bound are on every surface.
- **FR-037**: Gateway failure MUST degrade MCP system health without blocking normal Hola API,
  dashboard, Traefik app routes, or app lifecycle completion.
- **FR-038**: Relevant gateway authentication, reconciliation, target state, and tool-call audit
  events MUST be logged without request arguments/results or secrets by default.
  - **Amended 2026-12-16:** events carry principal (hashed subject or token id), profile id, target
    id and generation id; the adapter logs decisions and reason codes, never a token.
  - **Amended 2026-12-18 (slice 05):** control-plane MCP events (provider switch, exposure,
    reconcile, profiles, grants, tokens, bindings, listings, restore quarantine) are appended to a
    bounded, `0600` audit log (`config/mcp/audit.jsonl`, newest 2,000); the audit view also reads the
    adapter's recent decision lines from its container log, re-redacted. Neither holds a token, a
    verifier, a clear `sub`, a request argument or a result.

### Quality

- **FR-039**: The feature MUST have Real and Mock service implementations and hermetic default tests.
- **FR-040**: Docker/Authentik integration tests MUST be separately gated on their dependencies.
- **FR-041**: The implementation MUST pass repository typecheck, lint, unit test, and build gates,
  with typecheck re-run after lint fixes.
- **FR-042**: The implementation MUST include a disposable-VM end-to-end validation covering TLS/
  Traefik routing, Authentik login, two app targets, install/remove convergence, and secret redaction.
  - **Amended 2026-12-16:** add: negative reach (SC-012), profile isolation, revocation ≤ 10 s for
    OAuth and Hola tokens, Authentik-down behaviour, real-client owner tests (research.md §7),
    private vs opt-in public exposure. Never record a real-host result as passed from hermetic
    evidence.
- **FR-043**: Before implementation begins, the selected architecture and cross-app capability
  contract MUST be recorded in a new accepted ADR under `docs/adr/`, as required by the Hola
  constitution.
  - **Amended 2026-12-16:** satisfied by amending ADR 0004 (new §14, `mcp@1`) and ADR 0008 (new
    `mcp` attachment row) — both appended in this change as PROPOSED, pending owner ratification —
    plus any MCP gateway/auth ADR slice 03/04 find necessary. Ratification gates merging slice 02
    code, not slice 02 planning.

### Added 2026-12-16 (MCP Gateway 01)

- **FR-044** *(supersedes FR-008)*: The gateway MUST reach an app only through a declared
  attachment: a row with reason `mcp` in the existing platform-attachment table connects the
  gateway to a deployment's **default** network only while that deployment's MCP participation is
  operator-enabled and at least one consented endpoint's service is running; the reconciler
  detaches it before every `compose down`, on disable, on revoke and when the row stops being
  desired, and applies its existing refusal rules. No shared MCP network may exist.
  - **Amended 2026-12-17 (slice 03 design):** the startup and periodic passes go through the per-deployment chain, so a revoke
    during a pass is detached by the pass it schedules (#737 item 4).
- **FR-045**: Because the attachment gives the gateway reach to every service on that network,
  confinement MUST come from configuration apps cannot influence: Hola alone renders the gateway
  config; a target's host is a Hola-built deployment-unique name, its port and path come from the
  validated, consented declaration; the manifest cannot supply CEL, headers, policies, hosts or
  networks. The gateway's admin, stats and readiness listeners MUST be unix sockets, and its data
  plane MUST refuse requests whose source is not in the Traefik-facing subnet (ISO-3b).
  - **Amended 2026-12-17:** the front-subnet rule is `frontendPolicies.networkAuthorization`
    (connection level, before the adapter; CIDR-NETAUTHZ). Hola MUST also refuse app-declared
    aliases, hostnames and container names that match a reserved platform name (including every
    `mcp-<deploymentId>` host), because an app can otherwise capture another deployment's target
    (HOST-ALIAS-SPOOF).
  - **Amended 2026-12-17 (owner decision):** the refusal set is extended and made concrete by
    FR-059–FR-061 (hostnames, case-insensitivity, dotted names, upgrade/rollback, runtime DNSNames
    inspection).
  - **Amended 2026-12-17 (slice 02):** `hola-mcp-gateway` and `hola-mcp-auth` join the reserved
    platform names (compose validation and the reconciler's refusal pass); targets are addressed
    by endpoint IP (FR-032), so no Hola-injected MCP alias exists to reserve.
- **FR-046**: While `HOLA_APP_NETWORK_ISOLATION=legacy`, MCP MUST NOT be enabled for any deployment,
  no `mcp` attachment is made, existing targets are withdrawn, and status MUST name the reason.
- **FR-047** *(supersedes FR-019)*: The gateway MUST run `statefulMode: stateless`. Configuration-
  driven changes are not notified to clients; removed or ungranted targets fail closed per request.
  The aggregate negotiates the lowest protocol revision its upstreams share; `2026-07-28` is offered
  end to end only when every upstream supports it, and legacy `initialize` up to `2025-11-25` stays
  served.
- **FR-048**: Declaring `mcp@1` MUST NOT make anything reachable. The operator enables a
  deployment's MCP participation and consents per endpoint; the consent snapshots the endpoint's
  service, port, path, auth mode and secret reference, is pinned to the release it answers, is
  appended to the deployment's grant history and is revocable. An upgrade or rollback that adds an
  endpoint or changes any snapshotted field needs re-consent before that endpoint activates; one
  that removes or narrows an endpoint withdraws it automatically; a promote reverted before `up`
  reverts MCP consent with the other grants.
  - **Amended 2026-12-17 (slice 02):** recorded as grant kind `mcp` (grant id `mcp:<endpointId>`)
    in the existing grant machinery, with `mcpEnabled`/`mcpConsents` as grant-state fields. Any
    change to a snapshotted field is a widening (re-consent); an endpoint no longer declared is
    `dropped`. An unanswered MCP grant never blocks an upgrade; it stays `pending-consent`. An
    MCP-only grant change re-applies by reconciling attachments, never by restarting the app.
    Disabling revokes every endpoint consent. Enabling is refused under `legacy` isolation
    (FR-046) and for an `invalid` endpoint. Existing installs start disabled.
- **FR-049**: Access MUST be governed by operator-created connection profiles, default deny. A
  profile grants specific `(deploymentId, endpointId)` pairs, optionally narrowed to exact tool
  names; an all-tools grant is explicit and discloses that new tools appear automatically. Every
  credential resolves to exactly one profile; a principal with no profile sees nothing.
  - **Amended 2026-12-18 (slice 05, owner decision on Pending 7):** the operator surfaces default
    to an exact tool list and pre-select nothing; all-tools is a separate acknowledged choice; a
    new tool never joins an exact grant, and no target is added to a profile by itself.
  Enforcement happens at discovery (filtered lists, target conditions evaluated before any
  upstream contact) and at invocation (guessed or stale names denied, upstream never contacted).
  - **Amended 2026-12-17 (slice 04 design):** a grant is pinned to the target id it was made for (a re-minted id leaves it
    `stale`); OAuth principals get a profile only through an explicit per-user binding; the reserved
    profile `none` is granted nothing; only tools are grantable — resources, prompts, tasks,
    sampling, elicitation and extensions are allowed by no rule (DENY-METHODS, NOT RUN).
- **FR-050**: Every request on the MCP route MUST be decided by a Hola-private ext_authz auth
  adapter. It accepts exactly one credential: an Authentik OAuth access token (validated per
  FR-022 and by introspection with a cache of at most 2 s), or a Hola MCP token as
  `X-API-Key: hola_mcp_…` or `Authorization: Bearer hola_mcp_…` (hash lookup); a request with more
  than one credential, or with an unrecognised one, gets `401` with the RFC 9728 challenge. It
  returns principal and profile to the gateway. It fails closed (`503`, no upstream contact) when
  Authentik or its store is unavailable. The gateway configuration MUST NOT reference a JWKS URL,
  so the gateway starts regardless of Authentik.
  - **Evidence 2026-12-17 (combined PoC, [poc/combined](./poc/combined/README.md)):** `Authorization: Bearer hola_mcp_…` and
    `X-API-Key` accepted, both together 401, wrong/unknown/malformed/expired/revoked 401 without
    upstream contact, a `hola_mcp_` value never reaches the JWT path (TOK-*); revocation by store
    rewrite denied the next request 14 ms later on a connected client (TOK-REVOKE); store
    unreadable → 503 (TOK-STORE-DOWN). With Authentik stopped: the gateway starts and serves
    (OUT-A1/A2), Hola tokens work (OUT-B1), OAuth fails closed with **503** (introspection or JWKS
    unavailable; OUT-C1/C2), and OAuth recovers when Authentik returns with no operator action
    (OUT-D). While the adapter itself restarts, every request is 503 (denyWithStatus).
  - **Amended 2026-12-17 (slice 03 design):** the 200 body stays `{profile, principal}` (interface 1, AGREED 2026-12-17); the
    adapter also answers `503 withdrawal-pending` for a barred profile, takes OAuth profiles from
    the store's subject bindings, and is addressed by the gateway at the IP Hola reads from its
    `hola` endpoint (FR-059). Under `HOLA_AUTH_MODE=none` a JWT gets `401 oauth-unavailable`.
- **FR-051**: The generated gateway configuration MUST include the hardening of research.md
  Decision 7: per-target header strip (FR-027); unix-socket admin/stats/readiness;
  `storage.mode: readOnly` and a read-only config mount; `failureMode: failOpen`;
  `prefixMode: always`; route `responseIdleTimeout` and `localRateLimit`; `enableIpv6: false`
  where the host has no IPv6; the front-CIDR authorization rule. It MUST NOT emit
  `provider: authentik` or `jwtAuth` beside `mcpAuthentication`. If a stateful mode is ever
  enabled, `SESSION_KEY` MUST come from an owner-only env file.
  - **Amended 2026-12-17:** the combined configuration was validated and run as one file
    ([poc/combined](./poc/combined/README.md); `prefixMode: always` exercised, PREFIX-SINGLE). Add `config.dns.maxTtl` (DNS-NO-MAXTTL)
    and place the front-CIDR rule in `frontendPolicies.networkAuthorization`. v1.8.1 documents
    `binds` as deprecated; the renderer SHOULD emit `gateways:` + `routes:`, which validates and
    serves identically (CFG-ROUTESFORM-VALIDATE, ROUTESFORM-RUN).
- **FR-052**: Before writing a candidate configuration, Hola MUST validate it with the pinned
  image's `--validate-only` (secret files mounted); it MUST write atomically and then confirm
  `configReload.synchronized == true && lastError == null` over the admin socket before reporting
  the generation applied. Failure to confirm makes MCP readiness fail closed. A withdrawal MUST
  NOT depend on a reload alone: until confirmation, Hola applies a fail-closed barrier (adapter
  denial for the affected profiles, gateway detach, or gateway stop).
  - **Amended 2026-12-17 (slice 03 design):** the barrier is the adapter store's `barred` profile list, raised before a narrowing
    candidate is written and lowered only after that generation is confirmed; confirmation is
    `configReload` plus the generation marker in `/config_dump`; if the bar cannot be raised and the
    generation is not confirmed in time, the gateway container is stopped.
- **FR-053**: MCP secrets MUST live in owner-only secret files separate from release manifests
  (`0600` files, `0700` directories, Hola-readable): one upstream credential file per target,
  mounted read-only into the gateway; the adapter's introspection credential mounted read-only
  into the adapter; MCP token verifiers in Hola state; written atomically with the mode applied at
  creation; deleted when no longer desired and reconciled at start-up.
  - **Layout decided 2026-12-17 (owner decision; supersedes the `0600`/`0700` wording above):**
    layout B. Credential files MUST be mode `0440` in directories of mode `2750` (setgid), owned
    `root:<per-consumer group>`; the gateway container MUST join its group via `--group-add` (the
    adapter likewise for its own group), and each consumer MUST be unable to read the other's
    files. Files MUST be written atomically — temp file in the same directory, owner and mode
    applied to the temp file, then `rename` — so hot reload never sees a partially written or
    wrongly-moded file. (The literal `0600`/`0700` Hola-owned wording is unreadable by the gateway's
    uid 65532: SEC-LITERAL. The `chown`-to-consumer-uid alternative is not chosen; research.md
    Decision 4.)
  - **Amended 2026-12-17 (slice 03 design):** each consumer directory is its own named volume mounted under the server's
    `/data/runtime/mcp/` (the gateway and adapter never mount `hola-data`); fixed gids
    `hola-mcp-gw` 64990 and `hola-mcp-auth` 64991; the adapter also gets a writable usage volume it
    alone writes ([contracts/gateway-config.md](./contracts/gateway-config.md#secret-file-layout)).
- **FR-054**: A declared MCP service MUST be single-replica behind its host, or an upstream that does
  not require `Mcp-Session-Id`; the validator and documentation state it (MULTI-1).
- **FR-055**: Each target's prefix MUST be a deterministic 8–12 character `[a-z0-9]` id derived from
  deployment ID + endpoint `id`, with the mapping persisted; status MUST warn for any public tool
  name longer than 64 characters.
  - **Amended 2026-12-17 (slice 03 design):** a new id is minted when the consented `service` changes, and retired ids are never
    reissued. The 64-character warning needs the upstream tool names, which Hola cannot observe
    without a listing principal; the decision (Pending 10, 2026-12-17) is an operator-requested listing with the operator's own profile,
    built in slice 05. Until then the warning half of SC-002 is not passed, never reported as passed.
  - **Amended 2026-12-18 (slice 05 Q3):** the warning is computed from the last listing that
    covered the target; a target no listing has covered reads `not-observed`, never "no long
    names".
- **FR-056**: Hola MUST provision, and drift-check, one public Authentik OAuth2 provider/application
  per instance for MCP: `per_provider` issuer; strict redirect URIs with a fixed callback port per
  documented client (no regex); 5-minute access tokens; a scope mapping on `hola:mcp` that sets
  `aud` to the canonical MCP URI; an expression policy requiring Authorization Code with PKCE S256;
  the group access policy. It MUST NOT advertise a registration capability, and MUST NOT depend on
  the `?managed=` property-mapping lookup (hola#730).
- **FR-057**: Removing a principal's MCP access in Hola MUST also delete that user's MCP access
  tokens in Authentik (`/api/v3/oauth2/access_tokens/`); group removal alone leaves issued tokens
  valid until `exp` (RV5).
  - **Amended 2026-12-17 (slice 04 design):** triggered by unbinding the principal from its profile, which also removes the
    projection entry and the group membership.
- **FR-058**: MCP MUST default to disabled. When enabled, the route is private unless the operator
  explicitly opts in to public exposure; authentication stays mandatory in every exposure mode.
  - **Amended 2026-12-17 (slice 03 design):** private = a Traefik `ipAllowList` of loopback, RFC 1918 and IPv6 unique-local
    ranges (`HOLA_MCP_PRIVATE_SOURCES` overrides); public = `HOLA_MCP_EXPOSURE=public`; refused
    under `HOLA_AUTH_MODE=none`. Tailscale exposure is not supported in this feature.
  - **Amended 2026-12-18 (slice 05 Q1):** "enabled" means the host gate (`HOLA_MCP_ENABLED=true`
    and the `mcp` Compose profile) and the operator switch (`config/mcp/provider.json`) are both on;
    the persisted exposure overrides the environment seed and `public` needs an explicit
    acknowledgement on every surface. Every `HOLA_MCP_*` setting treats an empty value as unset.
  - **Amended 2026-12-29 (#820, owner decision):** the slice 05 amendment above is corrected to
    match slice 05 Q1 itself: MCP is on when the host gate is on and the operator switch is not off.
    With no switch recorded, the host gate decides alone and MCP is on; "both are on" read as if a
    recorded switch were required, which neither Q1 nor the code ever did. `hola mcp disable` turns
    it off, and `hola mcp enable` records the operator's choice. Defaulting to disabled is the host
    gate's job: `HOLA_MCP_ENABLED` is unset by default.

#### Added 2026-12-17 (owner decision: name-resolution hardening)

The gateway is attached to many app networks. Docker's embedded DNS resolves a name that exists on
several attached networks to whichever network sorts first; a container's `hostname:` is also
registered as a DNS name on every network the container joins (observed on Docker Engine 29.9.3);
and `<name>.<network>` qualified names can be matched by dotted names. Evidence:
[HOST-ALIAS-SPOOF](./poc/combined/README.md) (research.md §3.5 gap 6).

- **FR-059**: The gateway MUST NOT reach an upstream MCP target, or any platform service (the auth
  adapter, hola-api, Authentik), by a bare or network-qualified DNS name that an app could also
  register. Upstream targets MUST be addressed either by an address the reconciler reads from the
  target container's own network endpoint (its IP on that deployment's network), re-read whenever
  that container is recreated and the configuration re-rendered; or by a reserved name the
  reconciler has verified is unique among all endpoints' DNSNames on every network the gateway is
  attached to. Platform services MUST be addressed the same way.
- **FR-060**: Before attaching the gateway to an app network, and on every reconcile pass, the
  reconciler MUST read every endpoint's DNSNames and aliases on that network and MUST refuse the
  attachment, or detach the gateway, when any name — compared case-insensitively, ignoring a
  trailing dot — equals a platform or reserved name or another deployment's routing or target
  name, or contains a dot. If the inspection fails, the reconciler MUST fail closed (no attachment,
  existing attachment detached) and status MUST say why.
- **FR-061**: App compose validation MUST refuse `hostname:` unless it equals its service key,
  MUST refuse `domainname:`, MUST refuse dots in service keys, `container_name`, network aliases
  and `hostname`, and MUST refuse reserved names case-insensitively. The checks MUST run on
  install **and** on upgrade and rollback.

## Security Invariants

These are release blockers:

1. No unauthenticated production tool discovery or invocation.
2. No public app-local MCP endpoint or host port.
3. No Authentik forward-auth cookie flow on the MCP protocol route.
4. No acceptance of any Authentik-signed token without audience/resource validation.
5. No client token passthrough to an app.
6. No upstream secret in manifest JSON, generated non-secret config, logs, events, APIs, exports,
   status payloads, or MCP metadata.
7. No arbitrary manifest-controlled URL or command execution.
8. No direct public access to agentgateway administration.
9. No reuse of the Hola admin API key as an MCP data-plane key.
10. No removed target remaining callable because of stale desired state.
11. *(Added 2026-12-16)* No shared MCP network; the gateway joins an app network only through the
    `mcp` declared attachment of an enabled deployment, and no app can reach another app through
    it (FR-044).
12. *(Added 2026-12-16)* No gateway listener other than the data plane reachable from any Docker
    network, and no data-plane request accepted from an app network (FR-045).
13. *(Added 2026-12-16)* Authorization at discovery **and** invocation; a denied or guessed tool
    never reaches its upstream (FR-049).
14. *(Added 2026-12-16)* No ID token, other-surface token, or token without `scope` ∋ `hola:mcp`
    accepted; no `provider: authentik` mode; no `jwtAuth` beside `mcpAuthentication` (FR-050,
    FR-051, FR-056).
15. *(Added 2026-12-16)* No MCP on a host in `legacy` isolation mode (FR-046).
16. *(Added 2026-12-17)* No gateway call to an upstream target or platform service by a name an app
    could also register; no attachment to a network carrying a reserved, colliding or dotted name
    (FR-059–FR-061).

## Failure Semantics

| Failure | Required behavior |
|---|---|
| Invalid manifest MCP block | Reject/coerce it consistently before target activation; catalog quality tests fail for official bundles. *(Settled 2026-12-17, slice 02: shape faults dropped with a warning; resolution faults mark the endpoint `invalid`; it is never consentable.)* |
| Missing bearer secret | Fail draft/finalize clearly before deployment; never configure an empty credential. *(Amended 2026-12-17, slice 02: the endpoint is marked `invalid` at finalize and a request consenting to it fails before anything is staged (`MCP_ENDPOINT_INVALID`); an install that does not opt in proceeds, with the endpoint unavailable.)* |
| App starts but MCP endpoint is unavailable | App remains running; target is degraded/not advertised; retry with backoff. |
| Gateway unavailable during app install | App lifecycle completes; desired MCP state persists/recomputes; system MCP health is degraded; retry later. *(Amended 2026-12-16: a failed `mcp` attachment is logged on the deployment and retried by the periodic reconcile, like every attachment.)* |
| Invalid generated gateway config | Retain last-known-good config for unrelated targets, report failure, and never partially load. *(Amended 2026-12-16: caught before write by `--validate-only`; if the gateway still rejects it, it keeps the old config (RELOAD-2), so MCP readiness fails closed and any withdrawal in that generation is enforced by the barrier of FR-052.)* |
| Gateway reload times out | Verify observed state; retry safely; do not assume success from file write alone. *(Amended 2026-12-16: observed state = `configReload` on the admin socket; readiness stays 200 after a rejected reload and is not a signal.)* |
| Target delete fails | Remove it from desired state and external authorization immediately; continue app deletion; cleanup on retry/startup. |
| Authentik unavailable | OAuth connections fail closed; valid fallback tokens may continue only if their verifier does not depend on Authentik. *(Amended 2026-12-16: the adapter answers 503 for OAuth (FL1); Hola-token verification is a local hash lookup — that it keeps serving during an outage is a slice 04 gate, not yet run.)* *(2026-12-17: run in the combined PoC harness — OUT-B1 PASS, Hola tokens 200 with Authentik stopped; OUT-C1 PASS, OAuth 503; still a slice 04 gate for Hola's own adapter.)* |
| JWKS refresh failure | Previously verified keys may be used only within a bounded cache policy; unknown signing keys fail closed. *(Amended 2026-12-16: applies to the adapter's JWKS cache; the gateway holds no JWKS — with one it refuses to start when the JWKS is unreachable, FL2.)* |
| *(Added 2026-12-16)* Auth adapter unavailable | The gateway's ext_authz failure mode denies (`503`), never allows; no upstream contact. |
| *(Added 2026-12-16)* Host in `legacy` isolation | MCP cannot be enabled; enabled targets are withdrawn; status names the reason. |
| *(Added 2026-12-16)* `mcp` attachment refused (foreign container on the network, platform-name clash) | The endpoint stays inactive and the refusal is reported; the gateway never falls back to another network. |
| Token verifier unavailable | Token-authenticated requests fail closed. |
| Tool call in flight during target removal | Existing call may complete only if safely bound to the old target; no new calls start after removal becomes effective. |
| One upstream returns invalid MCP | Isolate/degrade that target; do not crash or poison the aggregate session for other targets. *(Mechanism 2026-12-16: `failureMode: failOpen`; the default `failClosed` fails `initialize` for everyone, FAILC-1.)* |

## Observability and Audit

- Health distinguishes process liveness, gateway readiness, OAuth readiness, and per-target MCP
  readiness.
- Metrics SHOULD include target counts by state, reconciliation duration/failures, auth outcomes,
  active sessions, tool calls by target/tool/status, upstream latency, and timeouts.
- Metric labels MUST be bounded; raw arguments, results, tokens, user emails, and arbitrary error
  bodies are prohibited labels.
- Default tool-call logs include request/correlation ID, authenticated principal/token ID,
  deployment target, public tool name, outcome, and duration. Arguments and results are omitted by
  default because they can contain sensitive app data.
- Auth failures distinguish missing, malformed, expired, revoked, wrong issuer, wrong audience,
  and insufficient access without returning sensitive validation detail to the client.
  *(Amended 2026-12-16: the distinction lives in the adapter's reason codes and audit; to the
  client a per-tool denial is a JSON-RPC `-32602 "unknown resource"`, indistinguishable from a
  missing tool, GW7/F-A12. Metrics must not carry tool names to app networks — the default stats
  listener disclosed them, ISO-2b.)*
- Reconciliation logs show desired/added/updated/removed/degraded counts and sanitized target IDs.

## Compatibility and Migration

- Existing hosts upgrade with MCP disabled until the new core service/config is installed and the
  route can be made secure. Upgrade scripts MUST be idempotent.
- Existing apps without `mcp` metadata require no migration.
- Existing finalized releases remain valid; they simply contribute no target.
- A catalog app begins contributing tools only after a new bundle version containing `mcp` metadata
  is installed/promoted.
- `HOLA_MCP_DOMAIN` is added to install/init configuration and `.env.example`; upgrades choose a
  deterministic default and clearly report DNS/TLS prerequisites.
- `HOLA_MCP_ENABLED` is added to install/init/upgrade configuration. ~~New production installs enable
  it after secure prerequisites are provisioned; staged upgrades may leave it disabled until the
  operator completes DNS, TLS, and client-registration setup.~~ **Superseded 2026-12-16 →** it
  defaults to disabled everywhere; the operator enables it (FR-058).
- *(Added 2026-12-16)* An older server drops the unknown `mcp@1` ref with a warning (ADR 0003
  forward compatibility); bundles that add `mcp` set a `minHolaVersion` floor. try-hola/apps'
  closed schema (`additionalProperties: false`) and contract mirror table must learn `mcp@1`
  before any bundle ships it (slice 06), and the two repos' changes are ordered so no
  intermediate state lets a bundle install believing MCP works.
- *(Added 2026-12-16)* A host on `legacy` isolation upgrades with MCP unavailable (FR-046).
- *(Added 2026-12-20, slice 06)* The pilot bundles are floored at the first Hola release that honours
  `mcp@1` with the platform changes Pending 11 and 12 need; until that release exists they stay in an
  unmerged try-hola/apps pull request at release versions (a pre-release version would publish from
  the pull request). An older host lists them only under `gatedVersions` and refuses them at finalize
  (`HOLA_VERSION_TOO_OLD`). Upgrading an existing Omnigraph or Hindsight install mints the new MCP
  token (a `generate` recipe); its direct `/mcp` stays open through the generic `upgradeValue` field (Pending 12, option (A)).
  *(2026-12-20, #770)* An operator's value for the setting survives a rollback to a release without it
  and comes back on the next upgrade; a restore without carry-forward gets the closed default.
- *(Added 2026-12-17, slice 02)* No published bundle carries an `mcp` block in either shape, so
  there is no singular-to-plural migration; existing deployments start with MCP disabled and no
  consents, and nothing is enabled for them by a server upgrade.
- The selected agentgateway version is pinned and its config schema/version is recorded. Upgrades
  require compatibility tests and last-known-good rollback behavior. *(2026-12-16: v1.8.1 by index
  digest; a version bump re-runs `poc/gateway/run.sh` and `poc/auth/run.sh` as its qualification.)*
- Authentik DCR support is future work. When Hola upgrades to a verified DCR-capable Authentik
  version, DCR can be added without changing the public MCP resource URI or app manifest contract.
  *(2026-12-16: likewise CIMD; neither exists in 2025.10.4, AS9.)*

## Test Requirements

### Unit and contract tests

- Manifest coercion/validation for every valid and invalid field combination.
- Propagation of `mcp` through catalog, draft, finalize, release, update, and rollback types.
- ~~Compose materialization attaches only the selected service to `hola-mcp`.~~ **Superseded
  2026-12-16 →** `desiredAttachments` yields the `mcp` row only for an enabled, consented, running
  deployment on an `enforce` host; a disabled or undeclared app renders byte-identical compose.
- Deterministic target naming and config rendering, including two installs of one app.
- Atomic config/secret writes and file permissions.
- Desired-set calculation across all deployment statuses.
- Serialized/idempotent add, update, remove, and startup reconciliation.
- Secret-reference validation and comprehensive redaction.
- MCP token create/list/revoke/expiry behavior and separation from control-plane keys.
- OAuth claim validation: issuer, signature, expiry, audience/resource, and wrong-app token.
- Mock service behavior for default tests.
- *(Added 2026-12-16)* Every rendered target carries the header-strip policy; the rendered config
  never contains `provider: authentik`, `jwtAuth` beside `mcpAuthentication`, a JWKS URL, a raw
  credential, or a TCP admin/stats/readiness address; it passes the pinned `--validate-only`.
- *(Added 2026-12-16)* Target-id derivation: deterministic, `[a-z0-9]`, 8–12 chars, collision-free
  across two installs and two endpoints; long-name warning.
- *(Added 2026-12-16)* Consent delta: widened endpoint ⇒ re-consent; narrowed ⇒ removed;
  revert-on-unstarted-promote restores the prior consent.
- *(Added 2026-12-16)* Profile evaluation: default deny; exact tool allowlist; all-tools grant.
- *(Added 2026-12-16)* Adapter decision table: each credential kind, ambiguous credentials,
  `hola_mcp_` bearer vs JWT disambiguation, ID token, wrong audience/issuer, expired, revoked,
  store or Authentik unavailable ⇒ 503.

### Docker integration tests

- One no-auth upstream fixture and one bearer-auth upstream fixture.
- Duplicate upstream tool names and correct prefixed routing.
- Target discovery, tool call, target failure isolation, recovery, and removal.
- Config hot reload with new sessions.
- ~~Active-session list-change notification or forced invalidation/reconnect behavior.~~
  **Superseded 2026-12-16 →** stateless mode: a connected v1 and v2 SDK client survive a target-set
  change, and a removed target fails closed on the next call (SESS-6, ERA-5).
- *(Added 2026-12-16)* Negative reach (SC-012), extending `app-network-isolation.it.ts`.
- *(Added 2026-12-16)* Rejected config keeps the old one; readiness fails closed in Hola; barrier
  enforces a withdrawal carried by the rejected generation (RELOAD-2).
- Gateway restart and full reconstruction.
- Removal during an in-flight call.
- Oversized/invalid upstream messages and timeout enforcement.

### Authentik integration tests

- Idempotent provisioning/reuse/deprovision of the MCP OAuth artifacts.
- Protected-resource and authorization-server metadata discovery.
- Authorization Code + PKCE using an exact pre-registered callback.
- Correct MCP audience/resource token succeeds.
- Dashboard/wrong-audience token fails.
- Disallowed user/group, expired token, rotated key, and unavailable Authentik fail correctly.
- *(Added 2026-12-16)* PKCE `plain` and no-PKCE refused at authorize (S256 policy); every non-exact
  redirect URI refused; ID token refused; token deleted in Authentik refused within ≤ 10 s; user
  removed from MCP access has their tokens deleted (FR-057); gateway restart during an Authentik
  outage still serves Hola-token requests (adapter-only config).

### Disposable-VM end-to-end test

On a throwaway Authentik-enabled VM:

1. Bootstrap Hola with an MCP hostname and TLS-capable Traefik route.
2. Verify `/mcp` is publicly reachable only through Traefik and returns authenticated discovery.
3. Install two MCP fixture/catalog apps.
4. Authenticate a real Streamable HTTP client with pre-registered OAuth.
5. List and invoke a tool from each app.
6. Verify the bearer-auth app succeeds without exposing its upstream secret.
7. Delete one app and verify its tools disappear/fail closed while the other still works.
8. Restart Hola/gateway and verify reconstruction.
9. Create and revoke an MCP access token and verify enforcement.
10. Capture sanitized logs/status on failure and destroy/snapshot the VM according to repository
    VM-testing policy.
11. *(Added 2026-12-16)* Run the negative reach gates (SC-012) on the real host, including after an
    `enforce` → `legacy` → `enforce` round trip.
12. *(Added 2026-12-16)* Two connection profiles: each sees only its granted targets; revoking a
    grant and a token each take effect within 10 s.
13. *(Added 2026-12-16)* Every real-client row of research.md §6 that the owner runs is recorded
    PASS/FAIL with client version; rows not run stay NOT RUN.

## Proof-of-Concept Gates Before Full Planning Commitment

The implementation plan may begin with a bounded spike, but it must resolve all of these before
the feature is treated as implementation-ready:

1. A pinned agentgateway release runs as one standalone container on the target architectures.
   → **2026-12-16: PASS on amd64; arm64 runtime NOT RUN** (manifest and AArch64 ELF verified).
2. It multiplexes two Streamable HTTP servers and deterministically prefixes duplicate tool names.
   → **PASS** with `prefixMode: always` (AGG-1/2/3). *Amended:* prefix basis per FR-055.
3. It reloads target changes without process restart or supports a safe restart strategy.
   → **PASS** (≈0.26 s, RELOAD-1); a rejected reload keeps the old config (RELOAD-2).
   *Amended:* FR-052.
4. Removed targets cannot be invoked through stale sessions.
   → **PASS** (SESS-3, ERA-5). *Amended:* per-request under stateless mode (FR-047).
5. ~~Active clients receive list-changed notification or reliably reconnect after invalidation.~~
   → **FAIL as written** (SESS-4: never notified; SESS-5: SDK clients do not reconnect).
   **Superseded 2026-12-16 →** stateless mode (SESS-6 PASS), FR-047.
6. Per-target bearer auth can be sourced from a protected file or an equivalently safe mechanism.
   → **PASS** with hot rotation (UPAUTH-1, SECRET-1).
7. Its MCP authentication policy can publish correct protected-resource metadata for the public
   Hola URI and validate generic Authentik issuer/JWKS/audience claims. → **PASS** (D1, D2,
   GW1–GW5).
8. Authentik 2025.10 can issue a resource/audience-bound token acceptable to agentgateway for a
   pre-registered public PKCE client. If not, the plan must identify the smallest compliant shim or
   constrain OAuth release scope explicitly; weakening audience validation is not acceptable.
   → **PASS with configuration, not natively** (AS1–AS4, GW3, GW4, E2E1). *Amended:* FR-056.
9. At least one target MCP client can be configured with the pre-registered client ID; at least one
   client that cannot do so works with the `X-API-Key` MCP token fallback.
   → **PASS in harness only** (TS SDK, E2E1/E2E2; CB1/CB2). **Real clients NOT RUN** — owner
   tests in research.md §7; no client compatibility is claimed.
10. agentgateway administration can be disabled or kept unreachable while preserving required
    health/config reload functionality. → **PASS with hardening**; defaults FAIL (ISO-2b).
    *Amended:* unix sockets mandatory (FR-045).
11. Authentik OAuth JWTs and opaque Hola MCP access tokens can coexist securely on the same `/mcp`
    endpoint without an invalid token falling through from one validator to the other.
    → **PASS** natively and via the adapter (CB1, CB2). The `Bearer hola_mcp_…` form is NOT RUN.
    *(2026-12-17: the combined PoC ran it — TOK-PRESENT, TOK-REJECT PASS, including
    `ambiguous-credentials` when both forms are sent.)*
12. *(Added 2026-12-17.)* A target app that declares `hostname:` (or an alias or container name)
    equal to a platform or reserved name is refused at attachment, and 100% of gateway calls reach
    the genuine upstream. → **NOT RUN on Hola's reconciler** (PoC HOST-ALIAS-SPOOF: the unguarded
    alias form captured 100/100 calls); owned by slice 03 (FR-059–FR-061, SC-018).

*Status 2026-12-16:* the full per-gate report with expected/observed values, reproduction
commands and evidence links is [research.md §3](./research.md#3-gate-results). Gates that remain
open (arm64 runtime, real clients, `Bearer hola_mcp_…`, adapter-only start-up during an Authentik
outage, negative reach on Hola's real reconciler) are owned by the slices in
[plan.md](./plan.md) and do not block slice 02.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: One authenticated Streamable HTTP client lists and successfully invokes tools from
  two separately deployed apps through one stable URL.
  - **Amended 2026-12-16:** through a connection profile that grants both targets; both apps MCP-enabled.
- **SC-002**: 100% of advertised tools have deterministic deployment-scoped names, with zero
  collisions across two installations of the same app and duplicate upstream tool names.
  - **Amended 2026-12-16:** name basis = deployment ID + endpoint `id` (two endpoints of one app also
    collide-free); 100% of public names ≤ 64 characters or flagged in status.
  - **Amended 2026-12-17 (slice 03 design):** the naming half is slice 03's; the warning half is slice 05 (owner decision 2026-12-17)
    (operator-requested listing, operator's own profile).
  - **Amended 2026-12-18 (slice 05 Q3):** "flagged in status" is measured over the targets a
    listing covered; uncovered targets are reported `not-observed`, so 100% is claimed only when
    every active target has been listed.
- **SC-003**: A successfully installed active MCP app appears in new-session `tools/list` within
  10 seconds of reconciliation; a removed app disappears and becomes non-callable within 10 seconds.
  - **Amended 2026-12-16:** "new-session `tools/list`" → "the next discovery request" (stateless); the
    same 10 s bound applies to disabling an app's MCP participation.
- **SC-004**: Presenting no credential, an invalid credential, a wrong-audience Authentik token, or
  a revoked MCP token results in zero disclosed tools and zero upstream requests.
  - **Amended 2026-12-16:** also an ID token, a token deleted in Authentik, an ambiguous credential pair,
    and a valid credential whose profile lacks the target (zero disclosure of that target, zero
    upstream requests to it).
- **SC-005**: An external client invokes a bearer-protected upstream without knowing or sending the
  upstream secret, and automated secret scans find zero occurrences in prohibited surfaces.
- **SC-006**: Failure of one target causes zero failed calls to healthy unrelated targets in the
  integration scenario.
- **SC-007**: Deleting generated MCP state and restarting Hola reconstructs the exact desired target
  set from persisted deployments with no manual gateway configuration.
  - **Amended 2026-12-16:** from persisted platform state (deployments plus enablement, consents, profiles,
    token verifiers and target-id mapping); the same target ids result.
- **SC-008**: No new host-published ports or app-local public MCP routes are introduced.
  - **Amended 2026-12-16:** and no shared MCP network exists; "app-local public MCP routes" means routes
    Hola creates (FR-009). Narrowness is proven by SC-012.
- **SC-009**: OAuth login completes through Authentik using PKCE for at least one real client, and
  resource/audience validation rejects a token issued for another Hola surface.
  - **Amended 2026-12-16:** with the pre-registered per-instance client, S256 enforced and a fixed callback
    port (FR-056). The PoC passed this for the TS SDK only; a **real** client remains NOT RUN
    (research.md §6–§7).
- **SC-010**: Named fallback token creation, one-time display, use, and revocation pass end-to-end;
  revocation is enforced within 10 seconds.
  - **Amended 2026-12-16:** the token is profile-bound and works in both presentations (`X-API-Key`,
    `Authorization: Bearer hola_mcp_…`).
- **SC-011**: All unit, integration, Authentik contract, and disposable-VM acceptance scenarios pass,
  followed by repository typecheck, lint, test, and build gates.

#### Added 2026-12-16 (MCP Gateway 01)

- **SC-012**: Against a real Docker daemon with Hola's own reconciler: (a) a container on an
  MCP-enabled app's network cannot resolve or connect to another app, by name or IP, including via
  the gateway's addresses; (b) it cannot connect to the gateway's admin, stats or readiness
  listeners on any address; (c) a request from it to the data plane is refused even with a valid
  credential; (d) two deployments whose MCP services share a Compose service name each route to
  their own service; (e) a disabled or undeclared deployment gets no `mcp` attachment and renders
  byte-identical compose; (f) with the gateway stopped, every app still deploys and serves.
- **SC-013**: Revocation latency, measured on an existing connection with a cached tool list:
  Hola MCP token ≤ 10 s (PoC: 3–4 ms, RV4); OAuth token deleted in Authentik ≤ 10 s (PoC ≈2.1 s,
  RV3); profile grant or enablement withdrawal ≤ 10 s; zero upstream requests after denial in every
  case.
  - **Amended 2026-12-17 (slice 03 design):** profile and enablement withdrawal are measured with a forced rejected reload as
    well as a normal one (the barrier, not the reload, carries the bound).
- **SC-014**: With Authentik unreachable: 100% of OAuth requests fail closed with zero upstream
  requests; a gateway restart completes; Hola-token requests are served (not yet run with an
  adapter-only config). *(2026-12-17: run with the adapter-only combined config — OUT-C1, OUT-A1,
  OUT-A2, OUT-B1 PASS; [poc/combined](./poc/combined/README.md).)*
- **SC-015**: An injected invalid configuration is caught by `--validate-only` before write in
  100% of cases; when a rejected reload is forced, MCP readiness reports not-ready and a withdrawal
  carried by that generation is still enforced within 10 s.
- **SC-016**: With MCP enabled on a host in `legacy` isolation mode, enabling is refused 100% of
  the time with the reason shown, and no `mcp` attachment exists.
- **SC-017**: Across a target-set change, a connected client built on each supported SDK line keeps
  working without reconnecting (stateless; PoC SESS-6, ERA-5), and the negotiated protocol
  revision equals the lowest revision the upstreams share.
- **SC-018** *(added 2026-12-17)*: With two or more app networks attached, a target app that
  declares `hostname:`, a network alias or a `container_name` equal to a platform name, a reserved
  name or another deployment's routing/target name (in any letter case, with or without a trailing
  dot), or a dotted name, is refused at install, upgrade, rollback and attachment, and 100% of
  gateway calls to every target and platform service reach the genuine upstream (gate 12,
  FR-059–FR-061); a failed DNSNames inspection leaves no gateway attachment.

## Requirement Traceability (2026-12-16)

Disposition: **K** kept as written · **A** amended (original text stands, amendment note governs) ·
**S** superseded (struck; replacement named) · **N** new. Slices: 02 contract, schema, consent,
channel · 03 gateway service, reconciliation, lifecycle · 04 auth adapter, Authentik, profiles,
tokens, upstream secrets · 05 operator API/CLI/SDK/web, status, docs · 06 catalog pilot (Omnigraph,
Hindsight; try-hola/apps) · 07 end-to-end qualification and release decision. Issues: #145 (the
feature), #661 (declared attachment, not a shared network), #730 (Authentik `?managed=` lookup,
side finding). Owner-brief gates M01–M10 are mapped in [plan.md](./plan.md#gates-m01m10).

### Slice 02 coverage (added 2026-12-17)

Tests live under `packages/server/src/__tests__/`; Docker-gated proof is
`integration/mcp-channel-isolation.it.ts`. A claim here is hermetic unless it names the IT.

| Requirement | Covered by |
|---|---|
| FR-001 (plural `mcp` block, `mcp@1`) | `shared/mcp-endpoints.test.ts`, `bundles/contracts.test.ts`, `catalog/manifest-mcp.test.ts`, `catalog/manifest-agreement.test.ts` |
| FR-002, FR-003 (declared, never activatable by declaring) | `drafts/mcp-resolution.test.ts`, `deployments/mcp-consent.test.ts`, `services/mcp-aggregation.test.ts` |
| FR-004 (byte-identical when not enabled) | `deployments/mcp-compose-unchanged.test.ts` |
| FR-032 (deployment-unique address) | `services/mcp-identity.test.ts`, `services/mcp-endpoint-address.test.ts`, `docker/network-endpoint.test.ts`; IT (d) |
| FR-040 (no secret in any record, payload or log) | `deployments/mcp-no-secret-leak.test.ts`, `deployments/mcp-backup-restore.test.ts` |
| FR-044 (declared `mcp` attachment) | `deployments/platform-attachments.test.ts`, `deployments/mcp-attachment-lifecycle.test.ts`, `deployments/network-isolation-lifecycle.test.ts`; IT |
| FR-046 (legacy refusal) | `deployments/mcp-consent.test.ts`, `services/mcp-aggregation.test.ts`; IT (switch to legacy) |
| FR-048 (enablement and per-endpoint consent) | `deployments/mcp-consent.test.ts`, `deployments/mcp-promote.test.ts`, `deployments/mcp-rollback.test.ts`, `deployments/mcp-grant-lifecycle.test.ts`, `auth/credential-boundaries.test.ts` |
| FR-054 (single replica) | `drafts/mcp-resolution.test.ts`, `deployments/platform-attachments.test.ts` (`multi-replica`) |
| SC-012 (a), (b), (d), (e), (f) | IT `mcp-channel-isolation.it.ts` against a stand-in gateway; hermetic halves in `deployments/platform-attachments.test.ts` |
| SC-012 (c) | Slice 03: IT `mcp-gateway.it.ts` (an app container is refused by the real data plane with a valid fixture credential; run 2026-12-17) |
| SC-016 (enable refused under `legacy`) | `deployments/mcp-consent.test.ts`, `services/mcp-aggregation.test.ts` |
| SC-018, gateway-call half | Slice 03: IT `mcp-gateway.it.ts` (20 of 20 calls reach the genuine upstream beside a spoofed alias; run 2026-12-17). The address-read half is covered by `services/mcp-endpoint-address.test.ts` and IT (d) |

### Slice 03 coverage (added 2026-12-17)

Hermetic tests are under `packages/server/src/__tests__/`; Docker-gated proof is
`integration/mcp-gateway.it.ts` against the real pinned agentgateway. Its ext_authz responder is a
test-only STUB: nothing in it is an authentication claim; the real adapter, the real gateway and a real
Authentik together are proven by the joint suite `integration/mcp-gateway-auth.it.ts` (28 tests, run
2026-12-18, pinned agentgateway v1.8.1, Docker 29.9.3). Real MCP clients and a public host are NOT RUN. SC-002's warning half is slice 05 (owner decision 2026-12-17).

| Requirement | Covered by |
|---|---|
| FR-005 (pinned image, posture) | `services/mcp-gateway-pin.test.ts`, `mcp/compose-gateway.test.ts` |
| FR-006, FR-007 (route only when every precondition holds) | `routing/mcp-route.test.ts`, `deployments/mcp-gateway-lifecycle.test.ts` |
| FR-010, FR-011 (exactly the desired set, deployment-scoped names) | `deployments/mcp-desired-targets.test.ts`, `mcp/render.test.ts`, `mcp/target-ledger.test.ts`, `deployments/mcp-target-remint.test.ts`; IT |
| FR-014 (startup reconstruction) | `mcp/restart-reproducible.test.ts`; IT (derived state deleted, identical bytes) |
| FR-015, FR-052 (validate, confirm, barrier) | `mcp/gateway-apply.test.ts`, `mcp/narrowed-profiles.test.ts`, `mcp/admin-client.test.ts`; IT (validate-only refusal, forced rejected reload, marker, barrier order) |
| FR-016, FR-037 (a degraded target or gateway fails no app) | `mcp/gateway-status.test.ts`, `deployments/platform-attachments.test.ts`; IT (one failing upstream, gateway stopped) |
| FR-017, FR-018 (stale sessions closed, change visible within 10 s) | `deployments/mcp-gateway-lifecycle.test.ts`; IT (add and remove within 10 s, withdrawal ordering) |
| FR-027 (strip lists) | `mcp/render.test.ts`; IT (exact header names removed at the upstream) |
| FR-045 (config confinement, no host port) | `mcp/compose-gateway.test.ts`; IT (no published port, file owners and modes) |
| FR-047 (stateless, era-aware) | `mcp/render.test.ts`; IT (both protocol eras, no session id) |
| FR-059, FR-060, FR-061 (address-based rendering) | `mcp/render.test.ts`; IT (spoofed alias) |
| SC-002 (naming half) | IT (two instances, colliding tool names, distinct prefixes) |
| SC-003, SC-006, SC-007, SC-015, SC-017 | IT, rows named in the test titles |
| DENY-METHODS, COND-EXTAUTHZ, CEL-TARGET | IT (real gateway; see contracts/gateway-config.md amendments); joint J2 (CEL-TARGET on a shared URL), J6 (13 methods, zero upstream requests) |
| FR-006, FR-007, joint (route emitted when every precondition holds; both slots required, no `not-built`) | `routing/mcp-route.test.ts`, `mcp/runtime.test.ts`; joint IT (route emitted through `mcpRouteDecision` and served behind TLS; withheld in none mode with public exposure) |
| FR-017, FR-018, joint (the real adapter's barrier during a real reload) | joint IT J4: a Hola token revoked (denied after ~6 ms), a profile narrowed (~330 ms), an enablement withdrawn (~610 ms), and a forced rejected reload where the barrier alone denies (~3 ms); zero upstream calls after each denial |
| FR-027, joint (no client credential reaches an upstream; each secret reaches only its own target) | joint IT J5 (every name in the strip list sent as a hostile header), J7 (an upstream's redirect is not followed) |
| FR-053, joint (credential rotation and rollback) | joint IT: rotated value visible after ~0.4 s with no restart, an unreadable value fails that target closed, the old value returns |
| FR-014, joint (derived state deleted) | joint IT J11 (gateway state, ledger and config reset; Hola restarted; same configuration, ids and projection; tokens stay valid) |
| FR-016, FR-037, joint (dependency failure fails closed) | joint IT J10 (adapter stopped → 503 for every request, zero upstream contact), Authentik stopped → JWT 503 |
| SC-006, SC-007, SC-015, SC-017 and the injected-content rule (J8) | joint IT J8 (hostile descriptions and results are data; a snapshot of Hola state is unchanged by any MCP request) |
| Upstream HTTP status and body relayed on a failed call | **BLOCKER, FAILS by design** (`test.failing` in joint IT J7): the pinned gateway relays an upstream's 401 status and body; only headers are stripped |

### Slices 03 and 04 planned coverage (added 2026-12-17, design)

Each slice's requirement → task map is in its task file:
[tasks-slice03.md § Requirement map](./tasks-slice03.md#requirement-map) and
[tasks-slice04.md § Requirement map](./tasks-slice04.md#requirement-map). Rows there are
planned, not covered; a requirement moves into a coverage table like the one above only when the
named test exists and passes. Real-gateway rows (SC-012 (c), the SC-018 gateway-call half,
SC-013, SC-014, DENY-METHODS, the `extauthz.profile` target condition) are Docker-gated and stay
NOT RUN until run on a daemon with the output recorded.

### Slice 05 planned coverage (added 2026-12-18, design)

Slice 05's requirement → task map is [tasks-slice05.md § Requirement map](./tasks-slice05.md#requirement-map),
with acceptance rows O1–O14 in [plan.md § Slice 05 acceptance](./plan.md#slice-05-acceptance-o1o14).
Rows there are planned; the coverage table below records what passed. Rows that need a real gateway or a real Authentik
(O11, O12) are Docker- or Authentik-gated and stay NOT RUN until run with the output recorded;
named-client rows stay slice 07.

### Slice 06 planned coverage (added 2026-12-20, design)

Slice 06's requirement → task map is [tasks-slice06.md § Requirement map](./tasks-slice06.md#requirement-map),
with acceptance rows P1–P17 in [plan.md § Slice 06 acceptance](./plan.md#slice-06-acceptance-p1p17).
All rows are planned; none has passed. Rows that need the real pinned images (P3–P10, P12, P14) are
Docker-gated; rows that need Hola's lifecycle (P11, P13) run on a disposable Hola host. Rows that
depend on Pending 11 (OPEN-1) or Pending 12 (OPEN-2) were blocked until the owner answered on 2026-12-20 (options (a) and (A)).

### Slice 07 planned coverage (added 2026-12-27, design)

Slice 07's requirement → task map is [tasks-slice07.md § Requirement map](./tasks-slice07.md#requirement-map),
with acceptance rows R1–R28 in [plan.md § Slice 07 acceptance](./plan.md#slice-07-acceptance-r1r28). All rows are
planned; none has passed. The full M01–M10 and FR-001–FR-061 / SC-001–SC-018 trace, with every row's evidence or
NOT RUN blocker, is the qualification record `qualification/mcp-qualification.md` that T880 writes. Rows that need
a disposable VM run on the owner's test bench through `bin/vm-qualify --phase mcp`; rows that need real client
accounts, public HTTPS, an arm64 host or a tailnet are owner-gated and stay NOT RUN when unavailable.

### Slice 07 coverage (added 2026-12-27)

Only rows whose named test passed. The full trace, with each NOT RUN row, is
[qualification/mcp-qualification.md](./qualification/mcp-qualification.md). No real-client row has run. *(2026-12-30)*
The real-host lane is QUALIFIED on `cli-v0.11.0-rc.23`
([run record](./qualification/runs/real-host-rc23-d9170eb.md)).

| Requirement | Covered by |
|---|---|
| FR-039, Real/Mock parity | server `mcp/service-contracts.test.ts`, `contract/real-services-contract.test.ts` |
| FR-002–004, FR-027 (hostile manifest text, forged headers) | server `shared/mcp-endpoints.test.ts`, `mcp/render.test.ts`, `mcp-auth/decide.test.ts` |
| FR-029 (backup holds no MCP secret) | server `auth/mcp-secret-sweep.test.ts` |
| FR-033 (in-flight cap, Pending 8 (B)) | server `routing/mcp-route.test.ts`, `mcp/settings.test.ts`; IT `mcp-route-isolation.it.ts` (request N+1 refused) |
| FR-047, SC-017 (protocol versions, as measured) | IT `mcp-gateway-bounds.it.ts` |
| FR-030 (volume ownership on real volumes) | IT `mcp-init-volumes.it.ts` |

### Slice 05 coverage (added 2026-12-19)

Tests are under `packages/<package>/src/__tests__/`; every hermetic row passed in the full `bun run test` of
2026-12-19 on the slice 05 branch. The two gated rows are the recorded run in
[quickstart.md § Slice 05](./quickstart.md#2-gated) (not re-run when this table was written). The O-row map is
[plan.md § O-row → test map](./plan.md#o-row--test-map-2026-12-19-t601).

| Requirement | Covered by |
|---|---|
| M08 parity (O1) | server `mcp/operator-parity.test.ts` (raw HTTP, SDK, CLI: same persisted state and capabilities); web `pages/McpSettings.flow.test.tsx` (the page makes the SDK path's mutating requests, from the shared `mcp/fixtures/o1-request-sequence.json`) |
| M08 safe defaults (O5) | server `mcp/exposure.test.ts`, `mcp/control-routes-access.test.ts`, `deployments/mcp-params-edit.test.ts`; cli `grants.test.ts`, `mcp-negative.test.ts`; web `pages/McpSettings.test.tsx`, `pages/DeploymentDetail.mcp.test.tsx`, `pages/InstallWizard.mcp.test.tsx` |
| M08 diagnostics (O9) | server `system/diagnostics-mcp.test.ts`, `mcp/control-routes-status.test.ts`; cli `doctor.test.ts` |
| M08 backup/restore/revocation (O7) | server `mcp/access-restore.test.ts`; Authentik half (O12) is gated, below |
| M10, slice 05 half (O14) | server `mcp/client-setup.test.ts`; release `docs-check.test.ts`; `docs check`, `launch claims check`, `ledger check`, `decision check` exit 0 (2026-12-19) |
| FR-025 (data-plane credential on a control route, O4) | server `auth/mcp-token-not-control-plane.test.ts` (a `hola_mcp_` token as Bearer and as `X-API-Key`, and an MCP-provider JWT, on every `/api/mcp/*` route) |
| FR-029 (no secret on any surface, O2), SC-010 | server `auth/mcp-secret-sweep.test.ts`, `mcp/control-routes-access.test.ts`; cli `redact.test.ts`, `mcp-access.test.ts`; web `pages/McpSettings.test.tsx` (shown once) |
| FR-034 status and target health (O8, O9) | server `mcp/control-routes-status.test.ts`, `mcp/gateway-status.test.ts`, `mcp/actionable-errors.test.ts`; cli `mcp-status.test.ts` |
| FR-035 admin-only reconcile (O3) | server `auth/mcp-control-capabilities.test.ts`, `auth/credential-boundaries.test.ts` |
| FR-036 tokens and profiles surfaces | server `mcp/control-routes-access.test.ts`; cli `mcp-access.test.ts`; web `pages/McpSettings.test.tsx`, `hooks/useMcpApi.test.ts` |
| FR-037 MCP failure does not degrade apps (O9) | server `system/diagnostics-mcp.test.ts` |
| FR-038 audit, control half | server `mcp/audit-log.test.ts`, `mcp/audit-access-events.test.ts`, `mcp/audit-grant-events.test.ts`, `mcp/control-routes-audit.test.ts`. The tool-call half has no usable gateway log (research.md, T548); NOT covered |
| FR-048 consent surfaces | cli `grants.test.ts`; web `pages/DeploymentDetail.mcp.test.tsx`, `pages/InstallWizard.mcp.test.tsx` |
| FR-049 exact tools by default | server `mcp/control-routes-access.test.ts`; web `pages/McpSettings.test.tsx` |
| FR-055 / SC-002, warning half (O10) | server `mcp/tool-listing.test.ts`, `mcp/tool-observations.test.ts`, `mcp/control-routes-listing.test.ts` |
| FR-058 switch, exposure, blank means unset (O6, O13) | server `mcp/provider-switch.test.ts`, `mcp/provider-switch-runtime.test.ts`, `mcp/exposure.test.ts`, `mcp/settings-blank.test.ts` |
| OpenAPI lists every MCP route with its capability | server `auth/mcp-openapi.test.ts` |
| O11 (tool listing through the real gateway and adapter) | Docker-gated `integration/mcp-operator.it.ts`: 8 pass in the recorded run (2026-12-19); **NOT RUN** in the hermetic suite |
| O12, FR-057 (bind through the API, OAuth access, unbind) | Authentik-gated `integration/mcp-oauth.it.ts`: 14 pass in the recorded run (2026-12-19); **NOT RUN** in the hermetic suite |
| Named clients (Claude Code, Claude Desktop, Cursor, VS Code) | **NOT RUN** (slice 07) |

### Slice 06 coverage (added 2026-12-20)

The pilot bundles are covered by `packages/server/src/__tests__/catalog/pilot-bundles.test.ts` (hermetic) and
`packages/server/src/__tests__/integration/mcp-pilot.it.ts` (Docker-gated, root; real pinned Omnigraph, Hindsight and
agentgateway images). The full row-by-row map, with each NOT RUN row and its blocker, is
[plan.md § Slice 06 P-row → test map](./plan.md#slice-06-p-row--test-map-2026-12-20). Rows not run on a disposable Hola
host (P11 install/upgrade/rollback, P13, the Traefik route and UI gate, two instances per app) are NOT RUN, not passed.

### Slice 04 coverage (added 2026-12-17)

Tests live under `packages/server/src/__tests__/`. Docker-gated proof is
`integration/mcp-adapter.it.ts` (the real adapter process in a container, real files and owners) and
`integration/mcp-oauth.it.ts` (a real Authentik, a real PKCE login, the real adapter). A claim is
hermetic unless it names an IT. The rows that need the real gateway are proven by the joint suite
`integration/mcp-gateway-auth.it.ts` (real gateway, real adapter, real Authentik, run 2026-12-18).

| Requirement | Covered by |
|---|---|
| FR-020 (authenticate before revealing anything) | `mcp-auth/decide.test.ts` (rows 1–14); IT `mcp-adapter.it.ts` over HTTP |
| FR-021 (discovery, Authentik) | `mcp-auth/decide.test.ts` (challenge); `provisioner/mcp-oauth.test.ts`; IT `mcp-oauth.it.ts` (resource, audience mapping, policies) |
| FR-022 (issuer, signature, time, MCP claims) | `mcp-auth/jwt.test.ts` (RS256 only, zero leeway); IT `mcp-oauth.it.ts` (expired token) |
| FR-023 (ID tokens and other apps' tokens refused) | `mcp-auth/jwt.test.ts`; IT `mcp-oauth.it.ts` (ID token, another provider's token) |
| FR-024 (named, revocable, profile-bound tokens) | `mcp/access-tokens.test.ts`, `mcp/access-store.test.ts`; IT `mcp-adapter.it.ts` |
| FR-025 (not a control-plane credential) | `auth/mcp-token-not-control-plane.test.ts` |
| FR-026 (revoked or expired before upstream, ≤ 10 s) | IT `mcp-adapter.it.ts` (next request); IT `mcp-oauth.it.ts` (introspection, measured 2.3 s and 1.9 s) |
| FR-029 (no secret in logs, events, metadata) | `auth/mcp-secret-sweep.test.ts`; `mcp-auth/log.test.ts`; IT `mcp-adapter.it.ts` (adapter log) |
| FR-030, FR-053 (owner-only, atomic, removed; layout B) | `mcp/upstream-credentials.test.ts`, `mcp/files-owner.test.ts`; IT `mcp-adapter.it.ts` (real owners and groups) |
| FR-038 (audit) | `mcp/access.test.ts` (one event per mutation, no secret) |
| FR-049 (profiles, default deny) | `mcp/access.test.ts`, `mcp/access-store.test.ts` |
| FR-050 (adapter, fail closed) | `mcp-auth/store-reader.test.ts`, `mcp-auth/decide.test.ts`; IT `mcp-adapter.it.ts` (store removed or torn → 503 on both credential paths) |
| FR-056 (provisioning, drift) | `provisioner/mcp-oauth.test.ts`; IT `mcp-oauth.it.ts` (scoped token, drift correction, idempotence) |
| FR-057 (token deletion on access removal) | `mcp/access-bindings.test.ts`, `provisioner/mcp-oauth.test.ts`; IT `mcp-oauth.it.ts` |
| FR-058, auth half (`none` mode) | `mcp/access-none-mode.test.ts`; IT `mcp-adapter.it.ts` (`oauth-unavailable`) |
| FR-014, restore amendment | `mcp/access-restore.test.ts`; IT `mcp-adapter.it.ts` (restored `access.json`, lost `access.json`) |
| M07 (withdrawal half: a raised bar) | `mcp-auth/decide.test.ts` (rows 6a, 14a); IT `mcp-adapter.it.ts` (raised and lowered bar) |
| SC-004 (OAuth rows) | IT `mcp-oauth.it.ts` |
| SC-010 | `auth/mcp-token-not-control-plane.test.ts`, `mcp/access-tokens.test.ts` |
| SC-013 (OAuth half), SC-014 | IT `mcp-oauth.it.ts` (introspection revocation; Authentik stopped → 503, Hola token 200) |
| FR-020 to FR-026, FR-050, joint (OAuth and Hola tokens through the real gateway) | joint IT: a real PKCE login then list and call through TLS; denied with zero upstream contact: no token, the ID token, another issuer's token, a tampered signature, an expired token (zero leeway); a revoked OAuth session denied within 10 s (measured 6 ms after the unbind completed, 1.7 s from before it); an unbound user is profile none; Authentik stopped → 503 |
| FR-058, joint (`none` mode) | joint IT J9: a Hola token works, a JWT gets 401 `oauth-unavailable`, public exposure withheld |
| FR-014, restore, joint | joint IT: an `access.json` restored from before a revocation quarantines every token; a lost `store.json` quarantines too |
| FR-029, FR-040, joint (secrets absent) | joint IT J12 (logs of every container and of the suite, configuration, `/config_dump`, status, store files, listings, the route file) |
| FR-056, protected-resource metadata | `mcp/access-prm.test.ts`, `mcp/gateway-apply.test.ts` (the route is rendered when the issuer is https); end to end over https **NOT RUN** (the joint Authentik issuer is http) |
| SC-009 (harness) | **NOT RUN** with the TS SDK harness client; the PKCE login in `mcp-oauth.it.ts` is the suite's own authorization-code client |

### Fixed decisions

| Item | Disp. | Now | Slice | Issue |
|---|---|---|---|---|
| FD1 agentgateway, pinned | K | v1.8.1 index digest recorded | 03 | #145 |
| FD2 Streamable HTTP `/mcp` | A | stateless, version-aware → FR-047 | 03 | #145 |
| FD3 Traefik-only ingress | K | — | 03 | #145 |
| FD4 native resource server, no forward-auth | A | auth adapter decides → FR-050 | 04 | #145 |
| FD5 pre-registered public client + PKCE | A | → FR-056 | 04 | #145 |
| FD6 named revocable tokens | A | profile-bound, two presentations → FR-024, FR-050 | 04 | #145 |
| FD7 gateway supplies upstream credential | A | per endpoint, file, header strip → FR-027, FR-053 | 04 | #145 |
| FD8 source of truth | A | + MCP platform state | 02/03 | #145 |
| FD9 shared `hola-mcp` network | S | → FR-044, FR-045 | 02 | #661 |
| FD10 deployment-scoped prefixes | A | → FR-055 | 03 | #145 |
| FD11 failure isolation | K | mechanism `failOpen` | 03 | #145 |
| FD12 Real/Mock | K | — | all | #145 |

### Functional requirements

| FR | Disp. | Now / replacement | Slice | Issue |
|---|---|---|---|---|
| FR-001 | A | plural block, `mcp@1` | 02 | #145 |
| FR-002 | K | — | 02 | #145 |
| FR-003 | A | per entry; never activatable | 02 | #145 |
| FR-004 | A | byte-identical when not enabled | 02/03 | #145, #661 |
| FR-005 | A | digest pin, posture; adapter service | 03 | #145 |
| FR-006 | K | path-restricted core route | 03 | #145 |
| FR-007 | K | — | 03 | #145 |
| FR-008 | S | → FR-044 | 02 | #661 |
| FR-009 | A | Hola-created routes only | 02/06 | #145 |
| FR-010 | A | desired set ∩ profile | 03/04 | #145 |
| FR-011 | A | → FR-055 | 03 | #145 |
| FR-012 | K | — | 03 | #145 |
| FR-013 | K | — | 03 | #145 |
| FR-014 | A | + platform state | 03 | #145 |
| FR-015 | A | + validate/confirm/generation | 03 | #145 |
| FR-016 | K | — | 03 | #145 |
| FR-017 | A | per request | 03/04 | #145 |
| FR-018 | A | next discovery request | 03 | #145 |
| FR-019 | S | → FR-047 | 03 | #145 |
| FR-020 | A | + authorization | 04 | #145 |
| FR-021 | A | → FR-056 | 04 | #145 |
| FR-022 | A | adapter validation | 04 | #145 |
| FR-023 | K | — | 04 | #145 |
| FR-024 | A | profile-bound | 04 | #145 |
| FR-025 | A | not control-plane credentials | 04 | #145 |
| FR-026 | A | + OAuth, grants, enablement | 03/04 | #145 |
| FR-027 | A | strip contract-tested | 03/04 | #145 |
| FR-028 | A | per endpoint, owner-only file | 04 | #145 |
| FR-029 | K | — | 04/05 | #145 |
| FR-030 | K | — | 03/04 | #145 |
| FR-031 | A | → FR-053 | 04 | #145 |
| FR-032 | A | deployment-unique host | 02/03 | #145, #661 |
| FR-033 | A | native bounds; concurrency gap | 03 | #145 |
| FR-034 | K | — | 05 (source 03) | #145 |
| FR-035 | K | — | 05 (service 03) | #145 |
| FR-036 | A | profile-scoped | 04/05 | #145 |
| FR-037 | K | — | 03 | #145 |
| FR-038 | A | + principal/profile/target/generation | 04 | #145 |
| FR-039 | K | — | all | #145 |
| FR-040 | K | — | 03/04 | #145 |
| FR-041 | K | — | all | #145 |
| FR-042 | A | + negative reach, profiles, revocation, clients | 07 (rehearsed 06) | #145, #661 |
| FR-043 | A | ADR 0004 §14 + ADR 0008 row, ratified 2026-12-17 | 01 (drafted) → 02 (aligned, ratified) | #145, #661 |
| FR-044 | N | declared `mcp` attachment | 02 | #661 |
| FR-045 | N | config confinement, listener isolation | 03 (02 for the host name) | #661 |
| FR-046 | N | legacy refusal | 02 | #661 |
| FR-047 | N | stateless, version-aware | 03 | #145 |
| FR-048 | N | enablement + per-endpoint consent | 02 | #145 |
| FR-049 | N | connection profiles | 04 | #145 |
| FR-050 | N | auth adapter | 04 | #145 |
| FR-051 | N | config hardening | 03 | #145 |
| FR-052 | N | validate, confirm, barrier | 03 | #145 |
| FR-053 | N | owner-only secret files | 04 | #145 |
| FR-054 | N | single-replica or session-free | 02/06 | #145 |
| FR-055 | N | short target id | 03 | #145 |
| FR-056 | N | Authentik provisioning | 04 | #145, #730 |
| FR-057 | N | delete tokens on access removal | 04 | #145 |
| FR-058 | N | default disabled, private | 03/05 | #145 |
| FR-059 | N | address/verified-unique name; no bare names | 03 | #145 |
| FR-060 | N | DNSNames inspection, fail closed | 03 | #145 |
| FR-061 | N | compose hostname/dot/reserved refusal | 02/03 | #145 |

### Success criteria

| SC | Disp. | Now | Slice | Issue |
|---|---|---|---|---|
| SC-001 | A | profile granting both | 07 (built 03/04) | #145 |
| SC-002 | A | + endpoint id, 64-char | 03 | #145 |
| SC-003 | A | next discovery request | 03/07 | #145 |
| SC-004 | A | + ID token, deleted token, profile | 04/07 | #145 |
| SC-005 | K | — | 04/07 | #145 |
| SC-006 | K | — | 03 | #145 |
| SC-007 | A | + platform state | 03 | #145 |
| SC-008 | A | + no shared network | 02/07 | #145, #661 |
| SC-009 | A | real client still NOT RUN | 04/07 | #145 |
| SC-010 | A | profile-bound, two forms | 04/07 | #145 |
| SC-011 | K | — | 07 | #145 |
| SC-012 | N | negative reach | 02 (proof) / 07 (real host) | #661 |
| SC-013 | N | revocation latency | 04 | #145 |
| SC-014 | N | Authentik down | 04 | #145 |
| SC-015 | N | config rejection | 03 | #145 |
| SC-016 | N | legacy refusal | 02 | #661 |
| SC-017 | N | stateless/era | 03 | #145 |
| SC-018 | N | name-resolution hardening | 03 | #145 |

### Proof-of-concept gates (spec 002 §Proof-of-Concept Gates)

| Gate | Disp. | Verdict 2026-12-16 | Remaining owner | Issue |
|---|---|---|---|---|
| 1 | K | PASS amd64; arm64 runtime NOT RUN | 07 | #145 |
| 2 | A | PASS (`prefixMode: always`) | 03 | #145 |
| 3 | A | PASS; rejected reload keeps old config | 03 | #145 |
| 4 | A | PASS | 03 | #145 |
| 5 | S | FAIL as written → stateless (FR-047) | 03 | #145 |
| 6 | K | PASS | 04 | #145 |
| 7 | K | PASS | 04 | #145 |
| 8 | A | PASS with configuration | 04 | #145 |
| 9 | A | PASS in harness; real clients NOT RUN | 04/07 | #145 |
| 10 | A | PASS with hardening | 03 | #145 |
| 11 | K | PASS; `Bearer hola_mcp_…` NOT RUN *(2026-12-17: PASS in the combined harness, TOK-PRESENT/TOK-REJECT)* | 04 | #145 |
| 12 | N | NOT RUN on the reconciler (PoC HOST-ALIAS-SPOOF finding) | 03 | #145 |

### Totals

| Set | K | A | S | N |
|---|---:|---:|---:|---:|
| Fixed decisions (12) | 4 | 7 | 1 | — |
| FR-001–FR-043 (43) | 15 | 26 | 2 | — |
| SC-001–SC-011 (11) | 3 | 8 | 0 | — |
| PoC gates 1–11 (11) | 4 | 6 | 1 | — |
| New | — | — | — | 18 FR (FR-044–FR-061), 7 SC (SC-012–SC-018), 6 security invariants (11–16), 1 PoC gate (12) |

## Owner Decisions Pending

Recorded, not decided. None blocks slice 02 unless stated.

1. ~~**Public exposure.**~~ *(Decided 2026-12-17: private by default, public as an explicit opt-in; see Clarifications, Session 2026-12-17.)* Whether the MCP endpoint and Authentik may be exposed publicly for the MVP
   (needed by claude.ai, ChatGPT and the Claude API connector; research.md §6). Default stays
   disabled and private; public is an explicit opt-in if offered. Gates the hosted-client rows of
   M05/M09 and the slice 05 exposure surface.
2. ~~**Default group → profile mapping.**~~ *(Decided 2026-12-17: nothing until granted; no implicit mapping, admins included; see Clarifications, Session 2026-12-17.)* Which Authentik groups grant which connection profiles by
   default (the PoC used `hola-admins` → `admin`, `hola-mcp-readonly` → `readonly`). Default deny
   either way. Gates slice 04's provisioning defaults.
3. ~~**Ratification of ADR 0008 and constitution 2.2.0** (spec 012). The isolation model MCP builds on
   is shipped in code but still "Proposed"; Principle I still says apps join `hola`. Ratify before
   slice 02 code merges, alongside the proposed ADR 0004 §14 and ADR 0008 `mcp` row appended in
   this change. Does not block slice 02 planning.~~
   *(Decided 2026-12-17: ratified, relayed by the coordinator as the owner's decision; see
   Clarifications, Session 2026-12-17 (owner decisions).)*
4. ~~**Upstream least privilege for the pilot.**~~ *(Decided 2026-12-20 by the owner: a dedicated
   Omnigraph MCP actor `hola-mcp` with its own generated token and graph-only policy, never the admin
   token; measured to work. Hindsight is included with disclosure, using its MCP-only token, which
   still reaches every bank; see Clarifications, Session 2026-12-20 (slice 06).)* ~~Omnigraph's only
   token is an admin actor; using it is an explicit, disclosed exception or the pilot waits for a
   scoped identity (slice 06).~~
5. ~~**Install-time path parameters** (Hindsight's `/mcp/<bank>/`) — bounded, allow-listed
   parameters or one endpoint per bank (slice 06; schema impact on slice 02 if allowed).~~
   *(Schema decided 2026-12-17 in slice 02, per the MCP Gateway 02 brief: bounded whole-segment
   placeholders bound to a non-secret setting; see Clarifications, Session 2026-12-17 (slice 02).
   Whether Hindsight uses one placeholder or one endpoint per bank stays slice 06's call.)*
6. ~~**Existing public `/mcp` routes of catalog apps**~~ *(Decided 2026-12-20 by the owner:
   gateway-only by default; new installs close the direct `/mcp`, existing installs keep it until the
   operator changes an explicit setting; REST, UI, CLI and SDK surfaces unchanged. How an upgrade is
   told apart from a fresh install is Pending 12, decided 2026-12-20 (`upgradeValue`); see Clarifications, Session 2026-12-20 (slice 06).)*
   ~~(Hindsight, Omnigraph forward-auth bypasses): keep, restrict or remove once the aggregate exists
   (slice 06).~~
7. ~~**Tool-surface default for a target grant**~~ *(Decided 2026-12-18 by the owner: an exact
   tool list by default, pre-selecting only the tools the operator ticks from an operator-requested
   listing; all-tools is an explicit choice with a risk notice; new tools never join a grant
   automatically; see Clarifications, Session 2026-12-18 (slice 05).)* ~~exact tool allowlist by
   default vs explicit all-tools with disclosure (FR-049 allows both; the UI default is a slice 05
   decision the owner may want to make).~~
8. *(**Decided 2026-12-27 by the owner: option (B)** — a generic in-flight cap at the ingress, with a setting and a status field; see Clarifications, Session 2026-12-27 (slice 07 owner decisions).)* **Concurrency bound**: accept `localRateLimit` + `responseIdleTimeout` as the MVP resource bound,
   or require a concurrency cap the gateway lacks (CONC-1) before launch (slice 03/07).
   *(2026-12-17, slice 03 design: slice 03 ships `localRateLimit` + `responseIdleTimeout` as the
   MVP bound, configurable and reported as `concurrencyBound: none` in status; the launch decision
   is still open and belongs to slice 07.)*
   Options and blast radii as put to the owner (2026-12-27, slice 07 design):
   **(A) Accept the rate limit and idle timeout as the bound** (today: 600 requests a minute and a
   120 s response idle timeout, both configurable), measured by R20 and stated as a limit; status keeps
   `concurrencyBound: none`. Blast radius: none in code; a burst of slow calls can hold up to roughly
   rate × idle-timeout requests open, so an upstream app or the host can be saturated by one
   credential.
   **(B) Add a generic in-flight cap at the ingress** (a Traefik `inFlightReq` middleware on the MCP
   route Hola already emits, sized by a new `HOLA_MCP_MAX_IN_FLIGHT` setting) and report it in status
   (`concurrencyBound` gains a value). Blast radius: `routing.ts` route emission, `settings.ts`, the
   shared status type and its API/SDK/CLI/web display, docs; no gateway change; caps the whole route,
   not each target.
   **(C) Block launch until the gateway has a per-target cap** (CONC-1). Blast radius: the MCP release
   waits on upstream agentgateway; no Hola work.
   **Recommendation:** (A) while MCP stays experimental (Pending 15 (B)); **(B) if the owner takes the
   optional beta**, because it is a small generic change and the measurement in R20 tells the owner
   what (A) actually allows. Tasks T858 (measure, always), T859 (B) plug in.
9. ~~*(Added 2026-12-17, from the combined PoC — blocker for slice 03/04 secret handling.)*
   **Owner-only file modes (Decision 4 wording).**~~ *(Decided 2026-12-17: layout B, per-consumer group — `0440` files in `2750` directories owned `root:<per-consumer group>`, gateway joins via `--group-add`, atomic writes; see Clarifications, Session 2026-12-17.)* ~~Decision 4 says `0600` files and `0700`
   directories readable by Hola, mounted read-only into the gateway; measured, the gateway (uid
   65532) cannot read such files (SEC-LITERAL). Options measured to work: **B** — per-consumer
   group (`2750` directories, `0440` files, gateway/adapter run with `--group-add`), recommended
   because it also holds for a non-root Hola; **C** — files `chown`ed to each consumer's uid
   (`0400`/`0700`), needs Hola to keep running as root. The intent of the decision (owner-only,
   separate from manifests, one file per target, read-only mounts) is unaffected; only the mode
   wording needs the owner's confirmation. Gates slice 03's mount and slice 04's writer.~~
10. ~~**Tool inventory principal**~~ *(added 2026-12-17 by the slice 03/04 design pass; decided 2026-12-17 by the owner: **(c)** — listing only on an operator's explicit request, made with that operator's own bound profile; no Hola-internal data-plane principal. Slice 03 ships the pure check and `toolNames: not-observed`; the operator-triggered listing, the 64-character warning it feeds and the all-tools new-tool review are built in slice 05, scoped to what the requesting operator's profile sees.)* Three
   requirements need the list of tools each target offers, which only the gateway's data plane can
   give: the 64-character warning (FR-055, SC-002), the review an all-tools grant owes when a target
   gains a tool (MCP Gateway 04 brief), and per-target upstream health beyond "configured"
   (FR-034). Reading it means Hola itself calling the data plane with a credential. Options:
   **(a)** a Hola-internal principal bound to a reserved profile, its token held only in server
   memory and rotated, confined to listing if v1.8.1's policy language can express "list, never
   call" (unverified) and otherwise able to call every target; **(b)** no inventory — the warning,
   the review and target health stay unimplemented and the claims say so; **(c)** listing only on
   an operator's explicit request, with that operator's own bound profile. Blast radius: a new
   data-plane credential held by the control plane (a), or three requirements left unmet (b), or
   coverage limited to what an operator's profile sees (c). Designed around: slice 03 ships the pure
   check and a status field reporting `toolNames: not-observed`; SC-002's warning half and the
   new-tool review are slice 05 (owner decision 2026-12-17). Not a blocker for building slices 03 or 04.
11. ~~**Host header toward upstreams**~~ *(added 2026-12-20 by the slice 06 design pass; **decided
   2026-12-20 by the owner: option (a)** — the renderer sets each target's `Host` to the target's own
   `<ip>:<port>`; generic, no manifest change; Omnigraph stays in the pilot).* For an IP-addressed
   target the pinned gateway passed the client's `Host` through (research GW-HOST-1). Options and blast
   radii: plan.md § Slice 06, OPEN-1.
12. ~~**How an upgraded install keeps its direct `/mcp`**~~ *(added 2026-12-20 by the slice 06 design
   pass; **decided 2026-12-20 by the owner: option (A)** — a generic `defaultEnv` field `upgradeValue`,
   applied by `mergeUpgradeAppEnv` only to keys the running release did not declare and that declare it;
   both pilot bundles default `gateway-only` with `upgradeValue: "direct"`).* Hola gave a setting a new
   bundle version adds the new version's default on upgrade (`upgrade-env.ts`), so a gateway-only default
   would also have closed the route of every upgraded install. Options: plan.md § Slice 06, OPEN-2.

13. **Decided 2026-12-27 by the owner: option (a)** (not ship-blocking; documented as a known limit, #747 stays open). **FR-057 token-deletion privilege (#747 item 2)** *(added 2026-12-27 by the slice 07
   design pass).* When an OAuth binding is removed, Hola deletes the user's MCP access and refresh
   tokens in Authentik with the **admin bootstrap token**, because Authentik 2025.10 lets only a
   token's owner or a superuser list and delete it (`provisioner.ts` `deleteMcpAccessTokens`). The
   cleanup queue itself now persists (item 1, `4c30b80`). Question: is narrowing this privilege
   ship-blocking for an MCP release? Options and blast radii:
   **(a) Not blocking; document it.** The threat model and operations guide name the operation and
   the token it uses. Authorization does not depend on the deletion: the adapter denies a user as
   soon as the binding is gone (slice 04 projection), so the deletion is clean-up, measured within
   10 s by R12. The server already holds and uses the bootstrap token for one other operation (the
   LDAP outpost). #747 stays open for a narrower Authentik mechanism. Blast radius: none in code;
   one more documented use of an admin credential.
   **(b) Blocking until narrowed.** Find or wait for an Authentik role or API that can delete
   another user's provider tokens without superuser rights, or drop FR-057's deletion and rely on
   token expiry alone. Blast radius: the release waits on Authentik (no such mechanism is known in
   2025.10), or FR-057 is amended and revoked users keep a valid-but-denied token until expiry.
   **(c) Make deletion optional.** Without a bootstrap token, Hola skips deletion and says so in
   status. Blast radius: a settings and status change; operators who remove the bootstrap token lose
   clean-up silently unless status is watched.
   **Recommendation: (a).** Slice 07 tasks T862 (a) or T863 (b, c) plug in.
14. **Decided 2026-12-27 by the owner: option (a)** (acceptable once the real-host isolation checks of R16 pass; #661 is not closed by this decision, #740 stays open). **The network path as shipped (#661, #740)** *(added 2026-12-27).* The gateway reaches an
   app through a declared attachment to that deployment's **whole default network** while its MCP
   participation is enabled, and is confined to the consented endpoint by generated configuration
   (owner decision 2, 2026-12-16; ADR 0008 `mcp` row), not by a per-service network. Measured so far:
   cross-app denial, gateway-admin denial, spoofed-name refusal and the front-CIDR rule on a real
   Docker daemon (#739 comment; `mcp-channel-isolation.it.ts`, `mcp-gateway.it.ts`,
   `mcp-route-isolation.it.ts`). Not yet measured: the same on a real host and the `enforce` →
   `legacy` → `enforce` round trip (#739). Question: is this acceptable for launch? Options:
   **(a) Acceptable, conditional on R16 passing on the VM.** #661's acceptance (declared attachment;
   apps cannot reach each other) is then met: the owner may close it, which also removes the open
   blocker on core ledger task 01 that names it. #740 stays open with its reopen trigger (a
   configuration-level escape found in qualification). Blast radius: none in code; the docs state
   that a co-resident service on the app's network can be reached by the gateway's network identity
   and is excluded only by configuration.
   **(b) Blocking until the channel is narrowed** to the selected Compose service (a Hola-injected
   per-deployment network or a sidecar). Blast radius: an ADR 0008 change touching Compose
   materialization, `hola-network-names.ts`, the byte-identical render guarantee and every MCP app;
   the MCP release moves by at least one slice.
   **(c) Acceptable for an experimental feature only.** Keep it disabled by default and unclaimed
   until (b). Blast radius: Pending 15 cannot be "optional beta".
   **Recommendation: (a)**, decided after R16's result; if R16 fails, the result is a blocker and this
   question returns to the owner with the failing case.
15. **Decided 2026-12-27 by the owner: option (B)** (MCP stays experimental and off by default; docs and claims say so; #812's Settings → MCP note ships, #813's panel does not; no release notes promoting MCP). **The release decision** *(added 2026-12-27; the brief requires an explicit owner go/no-go).*
   Today the platform code is in `cli-v0.11.0-rc.19` through `rc.21`, off by default, documented as
   not shipped; the pilot bundles are offered as gated versions to rc.20+ hosts. Options:
   **(A) Qualified optional beta.** Documented as a supported, optional beta for exactly the
   qualified scope (private exposure; the clients and protocol versions that passed; the two pilot
   apps; the stated limits: per-user bindings only, no per-tool-call audit (#762), handshake fan-out,
   no Tailscale, no hosted clients unless the public-exposure rows passed). Requires: every mandatory
   safety row (R4, R11–R16, R18–R21) PASS on the frozen candidate, at least one real client PASS,
   Pending 8, 13 and 14 decided, and claims HC-026/HC-027/HC-097 rewritten. Released after the core
   release (separate notes, no change to the core gate or date). Blast radius: support load, a public
   promise about security behavior, the claims registry and docs flip.
   **(B) Keep experimental, disabled by default (today's state).** Docs keep "not shipped" with
   accurate wording; no launch claim; the qualification record is kept for a later promotion. Blast
   radius: none; early testers keep using it unsupported, as #812/#813's reporter did.
   **(C) Defer.** Treat MCP as absent from the beta: docs say only that the code exists and is
   unsupported; the pilot bundles' gated versions stay offered (withdrawing them would need an apps
   change and the owner's approval). Blast radius: as (B), plus the qualification work is parked.
   **Recommendation: (B) now, promoted to (A) only when the evidence exists.** If the bench run (R5–R24)
   is QUALIFIED on the frozen candidate and at least Claude Code passes on private exposure before the
   core release is cut, the owner can take (A) for an MCP-specific release after the core one; with
   any mandatory row FAIL or NOT RUN, (B) stands and nothing is announced.
16. **CONDITIONAL — private sources behind a userland proxy (#750 item 5)** *(added 2026-12-27;
   raised only if R22's measurement is positive).* If a public client can appear to come from a
   private source address on a supported host layout (for example through Docker's userland proxy),
   private exposure does not mean what the docs say. Options then: (a) refuse to enable private
   exposure on such a layout and say why in status; (b) require public-mode authentication rules
   everywhere and drop "private" as a security property; (c) document the layout as unsupported.
   Blast radius: settings, status and docs; possibly the exposure model. No recommendation until
   measured; T847 records the result.

Follow-ups recorded (out of scope here): migrate other app secrets out of release manifests
(owner decision 4); hola#730 fix in the provisioner; SBOM for the pinned gateway image
(INV-SBOM).

## Assumptions

- Authentik remains Hola's default installed identity provider; `none` remains dev/test-only.
- MCP-capable upstreams can expose Streamable HTTP on an internal container port.
- Official catalog bundles can add small bearer-translation glue when an upstream uses a
  non-bearer API-key format.
- Hola continues to allow multiple installations of the same app, so deployment identity is the
  correct namespace key.
- ~~Tool aggregation is instance-wide in MVP. Every authenticated MCP principal sees the same target/
  tool set; Authentik controls who may enter, not which individual tools they see.~~
  **Superseded 2026-12-16 →** connection profiles decide what each principal sees and calls
  (FR-049).
- The platform remains single-host/single-gateway for MVP; horizontal agentgateway scaling and
  distributed sessions are excluded. *(2026-12-16: and upstream MCP services are single-replica or
  session-free, FR-054.)*
- Agentgateway is a replaceable data plane behind `McpAggregationService`; its configuration is
  not exposed as a public Hola contract.
- Ten seconds is an acceptable MVP convergence/revocation window; planning may tighten it.
- Upstream tool execution can mutate application state. Therefore MCP access defaults to the Hola
  administrator group until a later authorization design broadens it deliberately.
  *(Amended 2026-12-16: the authorization design is connection profiles, default deny; the default
  group → profile mapping is an owner decision pending.)*
- *(Added 2026-12-16)* The host runs `HOLA_APP_NETWORK_ISOLATION=enforce` (FR-046).
- *(Added 2026-12-16)* The pinned agentgateway behaves as qualified in research.md; any version
  change re-runs both PoC harnesses.

## Dependencies

- A pinned agentgateway standalone image and supported configuration schema.
- Existing Traefik file-provider/core-route machinery.
- Existing deployment lifecycle, finalized manifest propagation, Compose materialization, and
  storage abstractions.
- Existing Authentik provisioner and least-privilege bootstrap/scoped-token flow.
- Existing typed shared/SDK/API conventions and Real/Mock service factory.
- Disposable-VM and Authentik integration-test infrastructure.
- Catalog changes in `try-hola/apps` for real MCP-capable apps or dedicated fixtures.
- *(Added 2026-12-16)* The shipped capability-contract registry and coercion (ADR 0004, spec 004),
  grant lifecycle and revert (specs 012, 014), declared-attachment reconciler and per-app networks
  (spec 012, ADR 0008 — Accepted 2026-12-17), hashed-token and redaction precedents, platform image pin file,
  and manifest agreement checker (spec 015, scalar-only today — must learn an array of objects).
- *(Added 2026-12-16)* A Hola-owned auth adapter image, built and pinned like other platform images.
- *(Added 2026-12-16)* try-hola/apps `schemas/manifest.schema.json` and `bin/validate-manifest.mjs`
  learning `mcp@1` (slice 06; root schema is closed to unknown keys today).

## Future Work

- Authentik Dynamic Client Registration once a DCR-capable version is adopted and verified.
- OAuth Client ID Metadata Documents if supported by Authentik and target clients.
- ~~Per-user/per-group target and tool authorization using Authentik claims and agentgateway MCP
  authorization policies.~~ *(Moved into scope 2026-12-16 as connection profiles, FR-049.)*
- Multiple named MCP ~~profiles/~~endpoints to control tool-list size and risk. *(Profiles moved
  into scope 2026-12-16; multiple public endpoints stay future work.)*
- Per-tool approval, read-only/write classification, quotas, audit detail, and argument policies.
- Delegated per-user upstream OAuth and standards-based token exchange.
- Additional upstream auth modes after a generic secret-provider design.
- Prompt/resource aggregation as a first-class tested contract.
- Upstream-originated dynamic list-change propagation without app lifecycle changes.
- Operator UI for target inspection, client setup instructions, and token management.
  *(2026-12-16: the minimum operator surfaces are slice 05; a dedicated console stays future work.)*
  *(2026-12-18: designed in slice 05 as Settings → MCP; see plan.md § Slice 05 detailed design.)*
- *(Added 2026-12-18, slice 05 Q4)* Group-level OAuth bindings (an Authentik group → one profile);
  per-user bindings only; the owner chose per-user for now on 2026-12-18 and a group design waits for a follow-up issue (plan.md § Slice 05, owner decision 1).
- *(Added 2026-12-18, slice 05)* An MCP-support field in the catalog index, so the catalog list can
  badge MCP apps without fetching each version (try-hola/apps; slice 06).
- Tool search/semantic routing for large installations.
- *(Added 2026-12-16)* Moving every app secret out of release manifests into owner-only files or an
  encrypted store (owner decision 4 follow-up).
- *(Added 2026-12-16)* Private (Tailscale) exposure of the MCP route, only after real tailnet
  qualification.
- *(Added 2026-12-16)* A concurrency cap per target if agentgateway gains one (CONC-1).

## Planning Handoff Notes

> **Status 2026-12-27 (slice 07 design):** slice 07 is planned in
> [plan.md § Slice 07 detailed design](./plan.md#slice-07-detailed-design-mcp-gateway-07) and
> [tasks-slice07.md](./tasks-slice07.md) (T800–); answers in Clarifications, Session 2026-12-27
> (slice 07). Owner Decisions Pending 8 and 13–15 were decided by the owner on 2026-12-27 (8: (B); 13: (a);
> 14: (a), conditional on R16; 15: (B)); 16 is raised only if a measurement calls for it. MCP
> aggregation stays experimental, off by default and not a supported feature.
>
> **Status 2026-12-20 (slice 06 design):** slice 06 is planned in
> [plan.md § Slice 06 detailed design](./plan.md#slice-06-detailed-design-mcp-gateway-06),
> [tasks-slice06.md](./tasks-slice06.md) (T700–) and [contracts/pilot-bundles.md](./contracts/pilot-bundles.md);
> answers in Clarifications, Session 2026-12-20 (slice 06). Owner Decisions Pending 4 and 6 are
> decided, as are 11 (gateway Host: option (a)) and 12 (upgrade keeps the direct route: option (A)); 8 stays for
> slice 07. Nothing is published; MCP aggregation stays not shipped until slice 07's verdict.
>
> **Status 2026-12-18 (slice 05 design):** slice 05 is planned in
> [plan.md § Slice 05 detailed design](./plan.md#slice-05-detailed-design-mcp-gateway-05),
> [tasks-slice05.md](./tasks-slice05.md) (T500–T602),
> [contracts/mcp-control-api.md](./contracts/mcp-control-api.md) and
> [contracts/mcp-cli.md](./contracts/mcp-cli.md); answers in Clarifications, Session 2026-12-18
> (slice 05). Owner Decisions Pending 7 is decided; 4, 6 and 8 stay open for slices 06 and 07.
> MCP aggregation stays not shipped until slice 07's verdict.
>
> **Status 2026-12-16:** MCP Gateway 01 produced [research.md](./research.md) (PoC report and
> decisions), [plan.md](./plan.md) (architecture and slices 02–07) and PROPOSED
> [contracts/](./contracts/README.md). Each slice produces its own `data-model.md`, `quickstart.md`
> and `tasks.md` section under this directory when it is planned; the items below are satisfied
> as noted in plan.md § Planning-handoff checklist.

The next agent should produce `research.md`, `data-model.md`, explicit contracts, `plan.md`,
`quickstart.md`, and `tasks.md` under this feature directory. Planning must:

- start with the proof-of-concept gates above;
- draft the required MCP aggregation/authentication ADR and schedule its acceptance before
  implementation tasks;
- include a Constitution Check for Traefik-only ingress, async lifecycle placement, Real/Mock
  services, generic capability-driven integration, default-on platform-agnostic auth, and all
  quality gates;
- separate work in this repository from catalog-bundle work in `try-hola/apps`;
- identify the exact pinned agentgateway version/digest and Authentik compatibility result;
- define the client compatibility matrix and exact pre-registration operator workflow;
- define the MCP-token verifier integration without putting reusable raw tokens into normal
  agentgateway config/status surfaces;
- map every requirement and success criterion to implementation tasks and tests; and
- call out any spec amendment needed before implementation rather than burying unresolved security
  or protocol gaps in tasks.

## Research References

- [MCP Authorization specification (2025-11-25)](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- [agentgateway virtual MCP federation](https://agentgateway.dev/docs/standalone/latest/mcp/connect/virtual/)
- [agentgateway MCP authentication](https://agentgateway.dev/docs/standalone/latest/mcp/mcp-authn/)
- [agentgateway per-target policies](https://agentgateway.dev/docs/standalone/main/mcp/mcp-target-policies/)
- [agentgateway backend authentication](https://agentgateway.dev/docs/standalone/latest/configuration/security/backend-authn/)
- [agentgateway Docker deployment](https://agentgateway.dev/docs/standalone/latest/integrations/platforms/docker/)
- [Authentik OAuth2/OIDC provider](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/)
- [Authentik forward-auth](https://docs.goauthentik.io/add-secure-apps/providers/proxy/forward_auth)
- [Authentik DCR tracking issue](https://github.com/goauthentik/authentik/issues/8751)
- [Hola ADR 0001: Authentication](../../docs/adr/0001-authentication.md)
- [Hola ADR 0002: Cross-app integration](../../docs/adr/0002-cross-app-integration.md)
- [Hola architecture](../../docs/ARCHITECTURE.md)
- [Hola disposable-VM testing](../../docs/MCP_VM_TESTING.md)
- *(Added 2026-12-16)* [Hola ADR 0004: Capability contracts](../../docs/adr/0004-capability-contracts.md)
  (proposed §14 `mcp@1`)
- *(Added 2026-12-16)* [Hola ADR 0008: App network isolation](../../docs/adr/0008-app-network-isolation.md)
  (proposed `mcp` row)
- *(Added 2026-12-16)* [Spec 012: App isolation and grants](../../specs/012-app-isolation-grants/spec.md)
- *(Added 2026-12-16)* [MCP 2026-07-28 release](https://blog.modelcontextprotocol.io/posts/2026-07-28/)
- *(Added 2026-12-16)* [agentgateway v1.8.1 release](https://github.com/agentgateway/agentgateway/releases/tag/v1.8.1)
- *(Added 2026-12-16)* PoC evidence: [gateway](./poc/gateway/README.md), [auth](./poc/auth/README.md)
