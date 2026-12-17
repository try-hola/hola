# Auth adapter ext_authz contract (PROPOSED)

> **PROPOSED, NOT YET SUPPORTED.** The adapter does not exist in Hola. The PoC adapter
> (`poc/auth/fixtures/adapter/adapter.mjs`) is a design probe; this contract generalises what it
> proved (CB2, RV3, RV4, FL1) and adds what it did not implement (`Bearer hola_mcp_…`, expiry,
> last-used tracking). Owners: slice 04 (adapter, token store), slice 03 (gateway route).
>
> *(2026-12-17: the combined PoC's revised adapter, [`poc/combined/adapter/adapter.mjs`](../poc/combined/adapter/adapter.mjs),
> implements rows 1–14 below including `Bearer hola_mcp_…`, lookup by `<id>` with a constant-time
> verifier compare, `expiresAt` and `revoked`, and was gated against the combined gateway config
> (TOK-PRESENT, TOK-REJECT, TOK-STORE-DOWN, TOK-REVOKE, JWT-OK, OUT-*; [README](../poc/combined/README.md)).
> Last-used tracking is still not implemented anywhere.)*

Owner decision 1 (research.md Decision 1): a Hola-private ext_authz adapter beside the gateway
makes every allow/deny decision. OAuth access tokens are checked through Authentik introspection;
Hola-issued MCP tokens are checked by the adapter against Hola's store. The gateway does no token
validation of its own and has no startup dependency on Authentik's JWKS.

## Deployment

- Container `hola-mcp-auth`, on the platform `hola` network only (never attached to an app
  network). Reached by the gateway at `hola-mcp-auth:9001`; the gateway is on `hola` for this
  purpose and for nothing else. Non-root, read-only root filesystem, no Docker socket.
- Reads `runtime/mcp/adapter/` read-only ([gateway-config.md](./gateway-config.md#secret-file-layout)).
- Calls Authentik (JWKS, introspection) on its internal address over `hola`.
- *(Added 2026-12-17.)* The gateway resolves the adapter by name and caches the answer for the
  DNS TTL (Docker: 600 s). An adapter recreated on a different IP is therefore unreachable —
  every MCP request 503 — until the cache expires, unless the gateway config sets
  `config.dns.maxTtl` (DNS-NO-MAXTTL: ≥ 90 s of 503s without it; OUT-C2: 2.8 s with `5s`).
  While the adapter is starting, every request is 503 by `denyWithStatus` (OUT-C2), Hola tokens
  included — the adapter is on the request path for both credential kinds.
- *(Added 2026-12-17.)* Runs as its own uid with `--group-add <hola-mcp-auth gid>` to read its
  two files; it cannot read the gateway's credential files and vice versa (SEC-B-CROSS;
  [gateway-config.md § Secret file layout](./gateway-config.md#secret-file-layout)).

## Request (gateway → adapter)

`POST /check` (agentgateway HTTP ext_authz; the PoC route sets `http.path: '"/check"'`). The
adapter reads only these request headers, which are the gateway's `includeRequestHeaders`:

| Header | Use |
|---|---|
| `authorization` | `Bearer <token>`: OAuth access token or Hola MCP token |
| `x-api-key` | Hola MCP token, header form |
| `mcp-session-id` | logged as present/absent only; not an authorization input. *(2026-12-17: the combined PoC forwarded only `authorization` and `x-api-key`; with `statefulMode: stateless` the client never holds a session id (STATELESS), so this header may be dropped from `includeRequestHeaders`.)* |

The body is ignored. Nothing else from the client request is forwarded to the adapter.

## Decision table

Evaluated in order; the first matching row decides.

| # | Input | Result | Reason code |
|---|---|---|---|
| 1 | both `authorization` and `x-api-key` | 401 `invalid_request` | `ambiguous-credentials` |
| 2 | `x-api-key` present, or `Bearer` value starting `hola_mcp_`, not of the form `hola_mcp_<id>_<secret>` | 401 `invalid_token` | `token-malformed` |
| 3 | `x-api-key` or `Bearer hola_mcp_…`: no record for `<id>`, or verifier mismatch | 401 `invalid_token` | `token-unknown` |
| 4 | … record revoked | 401 `invalid_token` | `token-revoked` |
| 5 | … record expired | 401 `invalid_token` | `token-expired` |
| 6 | … valid | 200 | — |
| 7 | neither header | 401 with challenge, no `error` | `missing` |
| 8 | `authorization` not `Bearer <token68>` | 401 `invalid_token` | `malformed` |
| 9 | Bearer JWT: signature, `iss`, `aud`, `exp`, `iat`, `sub` fail locally | 401 `invalid_token` | `jwt-invalid:<code>` |
| 10 | … JWKS unreachable | 503 `temporarily_unavailable` | `jwks-unavailable` |
| 11 | … no `scope` claim or scope lacks the MCP scope (rejects ID tokens; CB2) | 401 `invalid_token` | `not-an-access-token-or-missing-scope` |
| 12 | … introspection unreachable or non-2xx | 503 `temporarily_unavailable` | `introspection-unavailable` |
| 13 | … introspection `active: false` | 401 `invalid_token` | `revoked-or-inactive` |
| 14 | … active | 200 | — |
| — | Hola token store missing or unreadable (Hola-token path only) | 503 `temporarily_unavailable` | `token-store-unavailable:<errno>` *(2026-12-17, TOK-STORE-DOWN)* |
| — | any internal error | 503 `temporarily_unavailable` | `adapter-error` |

- Rows 2–6 are the Hola-token path. The prefix `hola_mcp_` is what routes a Bearer value there; a
  Bearer value with that prefix is never tried as a JWT. Rows 2–6 never call Authentik, so Hola
  tokens keep working while Authentik is down (owner test, NOT RUN in the PoC). *(2026-12-17: RUN
  in the combined PoC — OUT-B1 with Authentik stopped; OUT-C2 after the adapter itself restarted
  during the outage.)*
- Rows 1, 3–5, 7–9, 11, 13 match the PoC adapter's behaviour (`adapter.mjs` `decide`). The PoC
  matched `x-api-key` by SHA-256 of the whole value and had no expiry or `Bearer hola_mcp_` path.
  *(2026-12-17: the combined PoC adapter implements every row; measured reason codes per case are
  in TOK-REJECT — `token-unknown` for a wrong secret and for an unknown id alike, `token-malformed`,
  `ambiguous-credentials`, `token-expired`, `token-revoked`; a garbage non-`hola_mcp_` bearer goes to
  the JWT path, `jwt-invalid:ERR_JWS_INVALID`. With Authentik down, OAuth fails closed with **503**:
  `introspection-unavailable` while the JWKS is cached (OUT-C1), `jwks-unavailable` after an adapter
  restart (OUT-C2); it recovers on its own when Authentik returns (OUT-D, 6.6 s).)*
- Introspection results may be cached, keyed by `sha256(token)`, for at most a bounded TTL. The PoC
  cached for 2 s (`ADAPTER_INTROSPECT_CACHE_MS`, default 2000, `poc/auth/scripts/render-config.mjs:76`;
  `adapter.mjs:44-55`), which is why RV3 measured revocation at ≈2.1 s. The TTL plus the
  introspection timeout must stay well inside FR-026's ≤10 s bound; the proposal keeps 2 s.
- Profile for OAuth: from the access token's profile claim set by Hola's Authentik scope mapping
  (PoC: `hola_mcp_profile`); absent → `none`. The group→profile default mapping is an owner
  decision pending.
- Profile for Hola tokens: from the token record.

## Response (adapter → gateway)

Common headers: `content-type: application/json`, `cache-control: no-store`.

**200**

```json
{ "profile": "<profile-id>", "principal": "<opaque principal>" }
```

- `principal` is `oauth:<first 12 hex of sha256(sub)>` or `token:<token id>`; never a token,
  never an email.
- The gateway route maps these to `extauthz.profile` and `extauthz.principal` with
  `json(response.body).profile|principal` and authorizes with
  `mcpAuthorization` rules on `extauthz.profile` (default deny; a profile with no rule sees nothing).

**401**

```http
WWW-Authenticate: Bearer resource_metadata="https://<mcp-host>/.well-known/oauth-protected-resource/mcp"[, error="invalid_token"|"invalid_request"]
```

```json
{ "error": "invalid_token", "error_description": "<reason code>" }
```

**503**

```json
{ "error": "temporarily_unavailable", "error_description": "<reason code>" }
```

No `WWW-Authenticate` on 503. If the adapter itself is unreachable, the gateway's
`failureMode: { denyWithStatus: 503 }` produces a 503 (FL1).

`error_description` carries the reason code only. Whether it is returned to the client or only
logged is slice 04's call; it never contains token material.

## Token format and store

### Presentation

`hola_mcp_<id>_<secret>`: `<id>` is 12 lowercase base32 characters (public, shown in UI/CLI as the
token's identity), `<secret>` ≥ 32 bytes of CSPRNG output, base64url.
*(2026-12-17: the PoC adapter's parser is `^hola_mcp_([a-z0-9]{12})_([A-Za-z0-9_-]{43})$` — exactly
32 bytes; slice 04 fixes whether longer secrets are accepted. The verifier hashes the `<secret>`
part only, never the id. The `Bearer` scheme is matched case-insensitively — `bearer` worked,
TOK-PRESENT.)* Shown once at creation.
Accepted as `X-API-Key: <token>` or `Authorization: Bearer <token>` (not both: row 1).

### Token store

Canonical record in Hola state (slice 04 fixes the table). The adapter reads a projection,
`runtime/mcp/adapter/tokens.json` (`0440`, `root:hola-mcp-auth`, layout B decided 2026-12-17), re-read when its mtime changes (as the PoC did), so a
revocation applies on the next request (RV4: milliseconds).
*(2026-12-17: mode per the decided layout B, `0440` root:`hola-mcp-auth` — see gateway-config.md;
`0600` Hola-owned is unreadable by a non-root adapter uid. Hola writes it temp + rename. The gateway
addresses the adapter by its endpoint IP or a verified-unique reserved name, never a bare name: FR-059.) The combined PoC re-reads on any change
of inode, mtime or size, so an atomic rename is always seen; a removed record was denied 14 ms
after the write on a connected SDK client, TOK-REVOKE.)*

```json
{
  "version": 1,
  "tokens": [
    {
      "id": "abcd2345efgh",
      "verifier": "sha256:<hex of sha256(secret)>",
      "profile": "readonly",
      "expiresAt": "2027-03-16T00:00:00Z",
      "revoked": false
    }
  ]
}
```

- Lookup by `id`, then constant-time comparison of `sha256(secret)` with `verifier`. A SHA-256
  verifier is sufficient because the secret is high-entropy; no password hash is needed.
- No name, owner, email or note in the projection; those stay in Hola state.
- Last-used time is recorded by the adapter as an append-only, rate-limited event to Hola (or a
  local counter file Hola folds in); the projection is never written by the adapter.
- A malformed or unreadable store fails closed for the Hola-token path (401 `token-unknown` is
  wrong here: it is 503 `adapter-error`), and is reported. *(2026-12-17: measured as 503
  `token-store-unavailable:ENOENT` with the file removed; restored file served again with no
  restart, TOK-STORE-DOWN.)*

## Logging

One structured line per decision: status, reason code, profile, principal, token id (Hola tokens
only), session-present flag, latency. Never a token, key, secret, `Authorization` value,
introspection response body or `sub` in clear.

## Introspection

`POST` to Authentik's introspection endpoint for the public MCP provider, authenticated with that
provider's client id and its Authentik-generated client secret, read from
`runtime/mcp/adapter/introspection.secret` (Decision 11). The PoC sourced the same credential at
`poc/auth/scripts/bootstrap-authentik.mjs:202` and `poc/auth/scripts/render-config.mjs:72-77`.
