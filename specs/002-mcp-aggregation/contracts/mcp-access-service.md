# MCP access service: profiles, grants, bindings and tokens (AGREED 2026-12-17)

> **AGREED between slices 03, 04 and 05 on 2026-12-17 (design pass), NOT YET IMPLEMENTED.** Slice
> 04 implements `McpAccessService` (Real + Mock) and its canonical store; slice 03 consumes only
> `renderProfiles()` through the foundation's `McpProfileSource`; slice 05 exposes the operator
> methods over HTTP, SDK, CLI and web using the route table at the end, which is a proposal slice
> 05 may rename but not widen. No method here ever returns a stored raw token, a verifier, an
> upstream secret or an Authentik credential.

Spec: FR-024, FR-036, FR-049, FR-050, FR-057 and Clarifications, Session 2026-12-17 (slice 04).
Projection to the adapter: [adapter-store.md](./adapter-store.md).

## Canonical store

`config/mcp/access.json` under the server's data directory, `0600 root`, written temp + rename by
`McpFileStore.writePrivateFile` (foundation). **Read fails closed**: unlike
`contract-tokens.ts`, whose unreadable store reads as empty, an unreadable or unparseable
`access.json` makes the access service `unavailable` — no projection is rewritten from it, every
mutating call fails with `MCP_ACCESS_STORE_UNAVAILABLE`, and the adapter keeps answering from the
last projection it read, whose `barred`/`revoked` entries therefore still stand.

```ts
// packages/server/src/services/core/mcp/access-store.ts (slice 04)
interface McpAccessFileV1 {
  version: 1;
  /** 32 lowercase hex chars from crypto.randomBytes(16); minted when the file is created and re-minted by a quarantine. */
  epoch: string;
  /** Monotonic, bumped by every write of this file. */
  revision: number;
  profiles: McpProfileRecord[];
  bindings: McpBindingRecord[];   // OAuth subject → profile, at most one per subject
  tokens: McpTokenRecord[];
}
interface McpProfileRecord {
  id: string;                     // MCP_PROFILE_ID; immutable
  name: string;                   // display, ≤ 64 chars
  grants: McpProfileGrant[];
  createdAt: string; createdBy?: string; updatedAt: string;
}
interface McpBindingRecord {
  subject: Sha256Ref;             // sha256(user UUID) — what the adapter matches
  userUuid: string;               // kept to manage group membership and FR-057 deletion
  username?: string;              // display only
  profile: string;
  boundAt: string; boundBy?: string;
}
interface McpTokenRecord {
  id: string; verifier: Sha256Ref; profile: string; name: string;
  createdAt: string; createdBy?: string; expiresAt: string;
  revokedAt?: string; revokedReason?: 'operator' | 'rotated' | 'profile-deleted' | 'restore';
  lastUsedAt?: string;            // folded from the adapter's usage file
}
```

API-facing types (shared foundation, `packages/shared/src/index.ts`):

```ts
export type McpToolScope = { kind: 'all'; acknowledgedAt: string; acknowledgedBy?: string } | { kind: 'tools'; names: string[] };
export interface McpProfileGrant {
  deploymentId: string;
  endpointId: string;
  /** The target id the grant was made for; a re-minted id leaves the grant `stale` (#737 item 3). */
  targetId: string;
  tools: McpToolScope;
}
export interface McpProfile { id: string; name: string; grants: (McpProfileGrant & { state: 'current' | 'stale' })[]; tokenCount: number; bindingCount: number }
export interface McpTokenMetadata { id: string; name: string; profile: string; createdAt: string; expiresAt: string; lastUsedAt?: string; state: 'active' | 'expired' | 'revoked'; revokedReason?: string }
export interface McpTokenCreated extends McpTokenMetadata { /** Returned once, by create and rotate only. */ token: string }
export interface McpSubjectBinding { userUuid: string; username?: string; profile: string; boundAt: string }
```

Tool names in a `tools` scope must match `^[A-Za-z0-9_.-]{1,128}$` (the MCP tool-name grammar), are
unique and sorted; the renderer embeds them in CEL string literals, so this grammar is what keeps
policy text injection-free. Profile ids are `MCP_PROFILE_ID`. Both are validated here **and**
asserted again by the renderer (a violation there fails the apply closed).

## Service interface

```ts
// packages/server/src/services/core/mcp/access.ts (slice 04)
export interface McpAccessService extends HealthCheckable, McpProfileSource {
  listProfiles(): Promise<McpProfile[]>;
  createProfile(input: { id: string; name: string }, by?: string): Promise<McpProfile>;
  renameProfile(id: string, name: string, by?: string): Promise<McpProfile>;
  /** Replaces the grant list. Narrowing is legal at any time; the gateway pass bars the profile first. */
  setGrants(id: string, grants: McpProfileGrant[], by?: string): Promise<McpProfile>;
  /** Revokes its tokens (reason `profile-deleted`) and drops its bindings in the same store write. */
  deleteProfile(id: string, by?: string): Promise<void>;

  bind(userUuid: string, profile: string, by?: string): Promise<McpSubjectBinding>;
  /** Projection first, then Authentik: group membership removed, MCP access tokens deleted (FR-057). */
  unbind(userUuid: string, by?: string): Promise<void>;
  listBindings(): Promise<McpSubjectBinding[]>;

  createToken(input: { name: string; profile: string; expiresInDays?: number /* 1–365, default 90 */ }, by?: string): Promise<McpTokenCreated>;
  rotateToken(id: string, by?: string): Promise<McpTokenCreated>;
  revokeToken(id: string, by?: string): Promise<void>;
  listTokens(): Promise<McpTokenMetadata[]>;

  /** Restore hook (FR-014): revoke every token (reason `restore`), drop every binding. */
  quarantineAfterRestore(): Promise<void>;

  /** McpProfileSource (consumed by slice 03's renderer input builder). */
  renderProfiles(): Promise<McpRenderProfile[]>;
}
```

Rules:

- **Default deny.** A new profile has no grants; nothing is granted to anyone by default, admins
  included (owner decision 2). The reserved profile `none` cannot be created, granted or bound.
- **Grant validation.** `(deploymentId, endpointId, targetId)` must name a current consent (the
  deployment record's `mcpConsents`, read through `DeploymentService`); otherwise
  `MCP_GRANT_TARGET_UNKNOWN`. An `all` scope requires `acknowledgedAt` (the disclosure that new tools
  appear automatically); a `tools` scope is never widened automatically.
- **Every mutation** writes `access.json`, then `McpAdapterStoreWriter.setAccess(...)`, then
  requests a gateway pass (`McpApplyTrigger.requestApply('access')`, foundation). A grant change,
  profile deletion or unbinding that narrows is barred by the gateway pass before its config is
  written; a token revocation or unbinding is enforced by the projection alone.
- **Tokens.** `<id>` and `<secret>` from `crypto.randomBytes`; the secret part is 32 bytes as
  base64url; the verifier is `sha256:` + hex of the secret text; comparison in the adapter is
  constant-time. `rotateToken` = `createToken` with the same name/profile/remaining policy, plus
  `revokedReason: 'rotated'` on the old record, in one `access.json` write and one projection.
- **Last used.** A 60 s timer (and every `listTokens`) folds `usage.json` into `lastUsedAt`;
  unknown ids in the usage file are ignored.
- **Audit.** Each mutation logs one structured event: actor, action, profile id, token id or
  hashed subject, counts — never a token, verifier, username-to-subject pair in one line, or upstream
  name of a secret.
- **Not a control-plane credential.** `hola_mcp_` tokens are never registered in `AuthService`
  (FR-025); a test asserts the control-plane auth chain rejects one.

## Restore detection

A platform restore puts back the `hola-data` volume (which holds `access.json`) but not the MCP
runtime volumes, which are separate named volumes and not part of the platform backup
(docs/OPERATIONS.md § Backup & restore). Every projection records the `epoch` and `revision` of
the `access.json` it was made from (`store.json` `source`). At start-up, before the first
projection, `access.start()` compares them:

| `access.json` | `store.json` | Meaning | Action |
|---|---|---|---|
| absent | any | first start | create with a new epoch; nothing to quarantine |
| present | absent or unreadable | new host, or the runtime volume was lost | `quarantineAfterRestore()` |
| present | `source.epoch` differs | a backup from before an earlier quarantine | `quarantineAfterRestore()` |
| present | same epoch, `source.revision` > `revision` | an older `access.json` was put back (restore or platform rollback) | `quarantineAfterRestore()` |
| present | same epoch, `source.revision` ≤ `revision` | normal start (a smaller value means a crash between the two writes) | project |

`quarantineAfterRestore()` marks every token `revoked` (`restore`), drops every binding, re-mints
`epoch`, writes `access.json`, then projects. It is deliberately conservative: losing only the
adapter volume also quarantines, and the operator re-issues tokens. That cost is accepted: the
alternative is a path by which a revoked token could come back. Profiles, grants and the
target-id ledger are kept.

## Proposed HTTP surface (slice 05 implements; admin-only)

> *(2026-12-18, slice 05 design.)* Superseded by [mcp-control-api.md](./mcp-control-api.md), which
> keeps every path and capability below (nothing renamed, nothing widened) and adds the status,
> provider, reconcile, listing, audit and client-setup routes. `DELETE /api/mcp/tokens/:id` is
> idempotent for a revoked token (204), matching `revokeToken`.

| Method | Path | Service call | Capability (proposed) |
|---|---|---|---|
| GET | `/api/mcp/profiles` | `listProfiles` | `manage:grants` |
| POST | `/api/mcp/profiles` | `createProfile` | `manage:grants` |
| PATCH | `/api/mcp/profiles/:id` | `renameProfile` | `manage:grants` |
| PUT | `/api/mcp/profiles/:id/grants` | `setGrants` | `manage:grants` |
| DELETE | `/api/mcp/profiles/:id` | `deleteProfile` | `manage:grants` |
| GET | `/api/mcp/bindings` | `listBindings` | `manage:users` |
| PUT | `/api/mcp/bindings/:userUuid` | `bind` | `manage:users` |
| DELETE | `/api/mcp/bindings/:userUuid` | `unbind` | `manage:users` |
| GET | `/api/mcp/tokens` | `listTokens` | `manage:grants` |
| POST | `/api/mcp/tokens` | `createToken` (one-time `token`) | `manage:grants` |
| POST | `/api/mcp/tokens/:id/rotate` | `rotateToken` (one-time `token`) | `manage:grants` |
| DELETE | `/api/mcp/tokens/:id` | `revokeToken` | `manage:grants` |

Responses carrying `token` set `cache-control: no-store`. A token never appears in a URL, a query
string, a log line or an event.

## Amendments from the slice 04 implementation (2026-12-17)

Each of these was found by building or running the slice; none widens access.

1. **Two more members on the runtime slot.** `McpAccessControl` (foundation `types.ts`) gains
   `attachProvisioner(provisioner: McpOAuthProvisioner)` and `ensureOAuth()`. The provisioner is
   bound after construction because the access service is built inside the runtime, before the
   service graph. `ensureOAuth()` never throws: a failure leaves `config.json` without an `oauth`
   block (every JWT is `401 oauth-unavailable`, Hola tokens unaffected) and the access service's
   own 60 s maintenance tick retries it. A restart carries the `oauth` block already on disk until
   `ensureOAuth()` refreshes it, so a restart is not an `oauth-unavailable` gap.
2. **Error codes** (all `McpAccessError`, HTTP-mappable): `MCP_ACCESS_STORE_UNAVAILABLE` (503),
   `MCP_PROJECTION_FAILED` (503, the change is saved in `access.json` and retried),
   `MCP_GRANT_TARGET_UNKNOWN`, `MCP_ALL_TOOLS_UNACKNOWLEDGED`, `MCP_PROFILE_EXISTS` (409),
   `MCP_PROFILE_RESERVED`, `MCP_PROFILE_NOT_FOUND` (404), `MCP_TOKEN_NOT_FOUND` (404),
   `MCP_TOKEN_REVOKED` (409), `MCP_TOKEN_LIMIT` (409, at most 500 active tokens),
   `MCP_OAUTH_UNAVAILABLE` (409), `MCP_BINDING_NOT_FOUND` (404), `VALIDATION_ERROR` (400).
3. **FR-057 needs the admin bootstrap token.** Authentik lets only a token's owner or a superuser
   list and delete OAuth tokens (measured against 2025.10: the scoped provisioner account sees
   none). `deleteMcpAccessTokens` therefore uses `HOLA_AUTHENTIK_BOOTSTRAP_TOKEN` for that one
   operation and refuses without it. A failure (or a missing token) never fails the unbind: the
   projection already removed the binding, so a still-valid JWT resolves to profile `none` (no
   grants), the cleanup is queued, and the maintenance tick and `ensureOAuth()` retry it. The
   queue is persisted in `config/mcp/oauth-cleanup.json` (`0600`, temp + rename;
   `{ version: 1, users: [{ userUuid, removeGroup, queuedAt }] }`, hola#747), so a restart, for
   example right after a restore quarantine, still finishes it. An entry is written BEFORE the
   binding change it follows; an entry whose user is bound (still, or again) is dropped without
   touching Authentik, and a new binding drops the user's entry. An unreadable or unparseable
   queue is logged and read as empty (only retries are lost: the projection already denies); a
   queue that cannot be written stays in memory.
4. **Group policy is an expression policy.** The `hola-mcp-users` restriction is the expression
   policy `hola-mcp-access-group` (`ak_is_group_member`), next to `hola-mcp-require-pkce-s256`,
   both bound with the application's policy engine mode `all`. Looked up by name, never `?managed=`.
5. **Registered redirect URIs.** Exactly `http://127.0.0.1:33418/callback` and
   `http://localhost:33418/callback`, strict matching (`MCP_OAUTH_REDIRECT_URIS`). The fixed
   callback port is the one the PoC measured; whether each documented client can be configured to
   use it is still the owner's NOT RUN test (research.md § 7).
6. **Usage folding** happens on every `listTokens` and on the 60 s tick; an unreadable
   `usage.json` is ignored, never an error.
