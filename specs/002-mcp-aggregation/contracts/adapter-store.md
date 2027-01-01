# Auth adapter store and configuration files (AGREED 2026-12-17)

> **AGREED between slices 03 and 04 on 2026-12-17 (design pass), NOT YET IMPLEMENTED.** This file
> fixes the files the Hola server writes for the auth adapter and the one file the adapter writes
> back, down to their TypeScript types and paths, so slices 03 and 04 can be built in parallel.
> The types live in the shared foundation (`packages/server/src/services/core/mcp/types.ts`,
> tasks-slice03.md T101); the writer is the foundation's `McpAdapterStoreWriter` (T105). Slice 04
> owns the adapter that reads them and the token/profile/binding sections; slice 03 owns the
> `barred` section (the withdrawal barrier, FR-052). A change to any shape here is a change to
> this contract, made in the same commit as the code.

Related: [auth-adapter-extauthz.md](./auth-adapter-extauthz.md) (how the adapter decides),
[gateway-config.md § Secret file layout](./gateway-config.md#secret-file-layout) (owners, modes,
mounts), [mcp-access-service.md](./mcp-access-service.md) (the canonical records these files
project).

## Files

Paths are as the Hola server sees them (under `HOLA_DATA_DIR`, `/data` in the stack). Each
directory is the mount point of its own named volume (gateway-config.md § Secret file layout), so
the adapter never mounts `hola-data`.

| Server path | Adapter path | Written by | Read by | Mode | Content |
|---|---|---|---|---|---|
| `runtime/mcp/adapter/store.json` | `/etc/hola-mcp-auth/store.json` | Hola (foundation writer) | adapter | `0440 root:64991` | `McpAdapterStoreV1` |
| `runtime/mcp/adapter/config.json` | `/etc/hola-mcp-auth/config.json` | Hola (slice 04) | adapter | `0440 root:64991` | `McpAdapterConfigV1` (no secret) |
| `runtime/mcp/adapter/introspection.secret` | `/etc/hola-mcp-auth/introspection.secret` | Hola (slice 04) | adapter | `0440 root:64991` | the introspection client's secret (the `hola-mcp-introspection` provider from Authentik 2025.12, the MCP provider's own before), one line, no trailing data |
| `runtime/mcp/usage/usage.json` | `/var/lib/hola-mcp-auth/usage.json` | adapter | Hola (slice 04) | `0600 65533:65533` (dir `0700`) | `McpAdapterUsageV1` (token ids and minutes only) |

*(Renamed 2026-12-17: the earlier proposal's `tokens.json` is `store.json`, because the file now
also carries OAuth subject bindings, the profile list and the barrier.)*

Every Hola-written file is written temp-in-the-same-directory → `fchown`/`fchmod` on the temp file
→ `rename`, by `McpFileStore.writeGroupFile` (foundation, T104), so the adapter never observes a
partial or wrongly-moded file. The adapter writes `usage.json` the same way (temp + rename in its
own directory).

## Types

```ts
// packages/server/src/services/core/mcp/types.ts (shared foundation)

/** `sha256:` + 64 lowercase hex. */
export type Sha256Ref = `sha256:${string}`;

export interface McpAdapterStoreV1 {
  version: 1;
  /** Monotonic per write; the adapter logs it with each decision. */
  revision: number;
  /**
   * The canonical store this projection was made from: `access.json`'s `epoch` and `revision`.
   * Ignored by the adapter; read by Hola at start-up to detect a restored `access.json`
   * ([mcp-access-service.md § Restore detection](./mcp-access-service.md#restore-detection)).
   */
  source: { epoch: string; revision: number };
  tokens: McpStoreToken[];       // sorted by id
  subjects: McpStoreSubject[];   // sorted by subject
  /** Every existing profile id, sorted. A token or subject naming another id resolves to `none`. */
  profiles: string[];
  /** The withdrawal barrier (FR-052): sorted by profile, at most one entry per profile. */
  barred: McpStoreBar[];
}

export interface McpStoreToken {
  id: string;                    // ^[a-z2-7]{12}$
  verifier: Sha256Ref;           // sha256 of the <secret> part as presented (43 ASCII chars), never of the id
  profile: string;               // ^[a-z][a-z0-9-]{0,31}$
  expiresAt: string;             // RFC 3339 UTC, always present
  revoked: boolean;
}

export interface McpStoreSubject {
  subject: Sha256Ref;            // sha256 of the OAuth `sub` (the Authentik user UUID)
  profile: string;
}

export interface McpStoreBar {
  profile: string;
  /** The candidate generation whose confirmation lifts this bar. */
  generation: number;
  since: string;                 // RFC 3339 UTC
}

export interface McpAdapterConfigV1 {
  version: 1;
  /** `https://<HOLA_MCP_DOMAIN>/.well-known/oauth-protected-resource/mcp`; absent → no `resource_metadata` in challenges. */
  resourceMetadataUrl?: string;
  /** Absent under `HOLA_AUTH_MODE=none` or before provisioning: every JWT gets `401 oauth-unavailable`. */
  oauth?: {
    issuer: string;              // exact `iss` (per-provider issuer)
    audience: string;            // `https://<HOLA_MCP_DOMAIN>/mcp`
    scope: 'hola:mcp';
    /** Built from Authentik's IP on `hola`, read by Hola (FR-059 applied to the adapter too). */
    jwksUrl: string;
    introspectionUrl: string;
    clientId: string;            // the public MCP client id
    /** The client introspection authenticates as; absent → `clientId`. Authentik 2025.12+ answers a public client's introspection with `active: false`, so Hola names the confidential `hola-mcp-introspection` provider the MCP provider federates with. */
    introspectionClientId?: string;
    introspectionCacheMs: number; // 0–2000
    introspectionTimeoutMs: number; // 500–3000
  };
}

export interface McpAdapterUsageV1 {
  version: 1;
  /** token id → last use, truncated to the minute (RFC 3339 UTC). */
  lastUsed: Record<string, string>;
}

export const MCP_RESERVED_PROFILE_NONE = 'none';
export const MCP_PROFILE_ID = /^[a-z][a-z0-9-]{0,31}$/;     // `none` and `hola-*` reserved
export const MCP_TOKEN_ID = /^[a-z2-7]{12}$/;
export const MCP_TOKEN = /^hola_mcp_([a-z2-7]{12})_([A-Za-z0-9_-]{43})$/;
```

Serialization is canonical: keys in the order above, arrays sorted as stated, `JSON.stringify(v,
null, 2)` plus one newline, so two writes of the same state are byte-identical (a test asserts it).

## Writer protocol (`McpAdapterStoreWriter`, foundation)

```ts
export interface McpAdapterStoreWriter {
  /**
   * Read the `store.json` already on disk once, at start-up, before any write: seeds `revision`
   * (so it stays monotonic across restarts) and returns the document, or `undefined` when it is
   * absent or unreadable (slice 04's restore detection reads `source` from it).
   */
  load(): Promise<McpAdapterStoreV1 | undefined>;
  /** Replace the sections slice 04 owns, and `source`; the barrier is kept as is. */
  setAccess(access: { tokens: McpStoreToken[]; subjects: McpStoreSubject[]; profiles: string[]; source: { epoch: string; revision: number } }): Promise<void>;
  /** Add bars (slice 03). Resolves only after the file carrying them is renamed into place. */
  raiseBarrier(profiles: string[], generation: number): Promise<void>;
  /** Remove every bar whose generation is ≤ `confirmed` (slice 03). */
  lowerBarrier(confirmed: number): Promise<void>;
  /** Bar every profile until `generation` confirms (start-up, see below). */
  barAll(generation: number): Promise<void>;
  current(): McpAdapterStoreV1;
}
```

- One write at a time (an in-process mutex); each write re-serializes the whole document from the
  in-memory state and bumps `revision`.
- A failed write throws to the caller and leaves the in-memory state unchanged; the caller decides
  (slice 03: FR-052's last resort; slice 04: the operation fails and is reported).
- **Start-up:** before the gateway's first apply of a server lifetime, Hola writes the store with
  every profile barred for that generation (`barAll`), because the running gateway may hold a
  configuration older than the persisted state. The bars lift when the first generation is
  confirmed (measured confirmation 0.4–0.6 s; FR-052). While a `barAll(g)` is outstanding,
  `setAccess` bars every profile it introduces at `g` too. Boot order (foundation `McpRuntime.start()`):
  `load()` → `gateway?.beginBoot()` (`barAll` at the next generation) → `access?.start(loaded)`
  (restore detection, projection) → `gateway?.start()` (first apply, which lowers the bars).
- The writer never logs a verifier; it logs `revision`, counts and barred profile ids.

## Adapter read rules (slice 04)

- `store.json` and `config.json` are re-read when inode, mtime or size changes (checked on every
  request; the combined PoC's rule, TOK-REVOKE), so a revocation, an unbinding or a bar applies to
  the next request.
- Missing, unreadable, unparseable, or `version` ≠ 1 → every request gets `503
  token-store-unavailable:<code>` (both credential kinds: OAuth profiles come from the store too).
  The last good copy is never used after a failed re-read.
- `config.json` missing or invalid → OAuth path `503 adapter-config-unavailable`; the Hola-token
  path still decides.
- `usage.json`: the adapter keeps last-used minutes in memory and rewrites the file at most once
  per 60 s, only when a minute changed; a write failure is logged and never affects a decision.

## Evidence and gates

| Property | Evidence | Status |
|---|---|---|
| Re-read on inode/mtime/size; revocation on the next request | TOK-REVOKE (14 ms), combined PoC | PoC PASS; Hola adapter NOT RUN |
| Store unreadable → 503 | TOK-STORE-DOWN | PoC PASS (Hola-token path); OAuth path NOT RUN |
| Barred profile → 503 before upstream contact | — | NOT RUN (joint real-gateway suite, tasks-slice04.md) |
| Subject binding → profile; unbinding effective ≤ 10 s | — | NOT RUN (Authentik-gated, tasks-slice04.md) |
| Atomic group-owned write never observed partial | SEC-B, SEC-ROTATE | PoC PASS for upstream credential files; store NOT RUN |
