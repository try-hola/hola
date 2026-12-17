# Implementation Plan: Application Isolation, Privilege Grants and Credential Boundaries

**Branch**: `012-app-isolation-grants` | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/012-app-isolation-grants/spec.md`

## Summary

Separate apps from each other and from the platform by giving up the shared `hola` network for app containers: each app stays on its own `app-<id>` network, Traefik is attached to every routed app's default network by a server-side reconciler, and the platform API, the LDAP outpost and the internal OIDC endpoint are attached only through declared channels derived from consent or auth mode. The identity database moves to an internal network. Privileged containers become per-service declared grants that the server records consent for and enforces at deploy time; grants gain an upgrade delta review, revocation, re-consent and an append-only history. The admin-key browser login becomes an opaque, revocable server-side session; app and job logs are redacted for principals without `read:secrets`; a sweep proves no read endpoint leaks a secret. Design choices and rejected alternatives: [research.md](./research.md).

## Technical Context

**Language/Version**: TypeScript 5.x on Bun 1.3.14 (server, cli, sdk, shared); React + Vite (web)

**Primary Dependencies**: `yaml` (compose rewriting), Docker CLI via `execFile` (`RealDockerService`), existing `bun:test` / vitest

**Storage**: per-deployment `deployments/<id>/metadata.json` (grants, history, legacy stamps); `config/sessions.json` (0600) for sessions; fence `config/legacy-elevated-migration.json`

**Testing**: `bun --cwd packages/server test` (unit, Mock services), `packages/web` vitest, `packages/cli` bun test; Docker-gated `*.it.ts` under `packages/server/src/__tests__/integration/` (excluded from the default suite)

**Target Platform**: single Linux Docker host (Hola production Compose stack)

**Project Type**: Bun monorepo (server API + web SPA + CLI + SDK + shared)

**Performance Goals**: reconciler pass = 1 `docker inspect` per platform container + one `connect`/`disconnect` per difference; a recreated Traefik is re-attached within 60 s (SC-004)

**Constraints**: no Docker daemon in the authoring container — real-Docker acceptance is written as gated `*.it.ts` and recorded as a ledger blocker; shared hot files (`deployment.ts`, validator, `shared/index.ts`, `CLAUDE.md`, ledger) get localized edits only

**Scale/Scope**: tens of apps per host; one extra endpoint per routed app (Traefik), at most one more per declared channel

## Constitution Check

| Principle | Status | Notes |
|---|---|---|
| I. Traefik is the default ingress | **Amendment proposed** | Text says the ingress joins the external `hola` network. Ingress stays Traefik-only (no host ports, file provider) but reachability moves to per-app networks joined by Traefik. Proposed text: [constitution-amendment.md](./constitution-amendment.md) + ADR 0008, both "awaiting owner ratification"; `.specify/memory/constitution.md` is NOT edited. *(2026-12-17: ratified by the owner and applied; constitution 2.2.0.)* |
| II. Remote catalog SSOT | Pass | Privileged declarations ship in try-hola/apps bundles first. |
| III. Async deploy lifecycle | Pass | Attach/detach, migration restarts and grant changes run inside `runLifecycleJob` or as queued jobs; create/promote only record consent. |
| IV. Real/Mock pairs | Pass | `SessionService` Real/Mock; `DockerService` gains connect/disconnect/inspect on Real and Mock; the reconciler is pure + service-injected. |
| V. Generic cross-app primitives / least privilege | Pass (strengthened) | Channels are generic (derived from consent/auth mode), no per-app code; privileged becomes least-privilege by consent. |
| VI. Auth platform-agnostic, default-on | Pass | Authentik/OIDC flows unchanged; channel container names are configurable. |
| VII. Quality gates | Pass | lint + typecheck + test + build. |
| Constraint: cross-app capability needs an ADR first | Pass | ADR 0008 in this change, status Proposed. |

Post-design re-check: unchanged.

## Project Structure

### Documentation (this feature)

```text
specs/012-app-isolation-grants/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── constitution-amendment.md   # proposed, awaiting ratification
├── contracts/
│   ├── http-api.md
│   └── manifest-security.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/shared/src/
├── index.ts                       # ElevatedPermission(+privileged, services), ElevatedGrantRecord, GrantHistoryEntry,
│                                  #   GrantDelta, request fields, ELEVATED_IMPACT, manage:grants
└── compose-validate.ts            # PRIVILEGED_UNDECLARED; NETWORK_EXTERNAL/NAME/MODE refusals

packages/server/src/
├── services/core/
│   ├── compose-network.ts         # attachRoutingAlias, ensureServicesOnDefault, defaultNetworkName
│   ├── platform-attachments.ts    # NEW: isolation mode, desiredAttachments(), PlatformAttachmentReconciler
│   ├── elevated-grants.ts         # NEW: consents, held set, assertElevatedGranted, legacy stamp
│   ├── grant-lifecycle.ts         # NEW: computeGrantDelta, history helpers
│   ├── manifest-security.ts       # coerce privileged + services
│   ├── docker.ts                  # connectNetwork/disconnectNetwork/containerNetworks (Real + Mock)
│   └── deployment.ts              # narrow call sites
├── services/auth/session-store.ts # NEW: SessionService Real/Mock + login rate limiter
├── lib/secret-redaction.ts        # NEW
├── middleware/auth.ts             # cookie → session; manage:grants rule
└── server.ts                      # login/logout/sessions, grants routes, log redaction, promote passthrough

packages/compose/docker-compose.yml  # hola-identity internal network
packages/sdk/src/index.ts            # grants + sessions methods
packages/cli/src/                    # install --accept-elevated; upgrade grant flags; `grants` command
packages/web/src/                    # wizard elevated consents; detail grants/history/revoke; upgrade consent
docs/adr/0008-app-network-isolation.md, docs/ARCHITECTURE.md, docs/HOLA_PRD.md, docs/release/ledger.json
try-hola/apps: schemas/manifest.schema.json, src/gitea, src/running-man
```

**Structure Decision**: new logic lives in new modules; `deployment.ts`, `server.ts`, `compose-validate.ts`, `shared/index.ts` get call-site edits only, keeping sibling-spec merge conflicts small.

## Cross-spec interfaces

- **Needs from 014**: snapshot archives `0600` (`snapshot-fs.ts`); env.json at-rest encryption design (DR key custody); job locks unchanged.
- **Provides to 014**: `envRecordPathFor(deploymentId)`; `grantedElevated`/`legacyElevated`/`grantHistory` on `metadata.json` (DR must carry them); `detachPlatform(deploymentId)` must run before any new `composeDown` 014 adds.
- **013/015**: none required; manifest `security.elevated` gains additive fields.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| Constitution Principle I text | isolation is impossible while the principle mandates joining `hola` | keeping the shared network keeps lateral reach + forward-auth bypass, which acceptance requires denied |
| Runtime `docker network connect` outside Compose | Traefik's own compose cannot be regenerated per app | a Docker provider in Traefik would need the Docker socket in Traefik (worse) |
