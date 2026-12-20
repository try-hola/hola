# Contracts — Aggregated MCP Endpoint

> *(2026-12-17, slice 02:* `mcp-contract.md`, `mcp-manifest-block.md` and `attachment-row.md` now
> record what slice 02 implements — **implemented on its branch, not yet released**; each file's
> banner says which half. `auth-adapter-extauthz.md` and `gateway-config.md` stay PROPOSED for
> slices 03/04, and the paragraph below now applies to those two only.)*
>
> *(2026-12-17, slices 03/04 design pass:* `auth-adapter-extauthz.md` and `gateway-config.md` are now
> **AGREED** between slices 03 and 04 (interfaces 1–3 of plan.md), and two new AGREED contracts
> fix what both slices build against: `adapter-store.md` (the adapter's files and their exact
> types) and `mcp-access-service.md` (profiles, grants, bindings, tokens). AGREED means the two
> slices will build to it; it is still **not implemented and not supported**. The paragraph below
> now applies to nothing in this directory except as history.)*
>
> *(2026-12-18, slice 05 design pass:* two new PROPOSED contracts, `mcp-control-api.md` and
> `mcp-cli.md`, owned by slice 05 *(2026-12-19: both implemented and AGREED, with dated amendments)*; `mcp-contract.md` and `mcp-access-service.md` gain dated slice 05
> notes. MCP aggregation is still **not shipped**.)*
>
> **PROPOSED, NOT YET SUPPORTED.** Nothing in this directory is implemented, accepted by the Hola
> server, accepted by try-hola/apps CI, or part of any released contract. These are the interface
> sketches MCP Gateway 01 hands to slices 02–04 so they can agree before merging. Field names,
> paths and shapes may change in the slice that implements them; when one does, it updates the
> file here in the same change. Do not copy any snippet into a bundle, a config or documentation
> as if it were supported.

| File | Interface | Agreed between | Source of evidence |
|---|---|---|---|
| [mcp-contract.md](./mcp-contract.md) | `mcp@1` entry in the contract table; enablement and consent semantics | 02 (owner), 05 | ADR 0004 §14 (ratified 2026-12-17); `packages/shared/src/contracts.ts` |
| [mcp-manifest-block.md](./mcp-manifest-block.md) | Plural `mcp` manifest block: JSON-schema sketch and validation rules | 02, 06 (try-hola/apps) | spec § Manifest Contract |
| [auth-adapter-extauthz.md](./auth-adapter-extauthz.md) | Gateway ↔ auth adapter ext_authz request/response; adapter decision table; adapter store | 03, 04 | `poc/auth/fixtures/adapter/adapter.mjs`; CB2, RV3, RV4, FL1; *(2026-12-17)* `poc/combined/adapter/adapter.mjs`, TOK-*, OUT-* |
| [gateway-config.md](./gateway-config.md) | Generated agentgateway config template; apply protocol; secret-file layout | 03, 04 | `poc/gateway/configs/hardened.yaml`, `poc/auth/config/agentgateway/config.tmpl.yaml`; *(2026-12-17)* validated whole: `poc/combined/evidence/gateway.config.validated.yaml`, SEC-* |
| [adapter-store.md](./adapter-store.md) | *(AGREED 2026-12-17)* Adapter `store.json` / `config.json` / `introspection.secret` / `usage.json`: paths, TypeScript types, writer protocol, barrier, re-read rules | 03 (barrier), 04 (owner) | `poc/combined/adapter/adapter.mjs`; TOK-REVOKE, TOK-STORE-DOWN |
| [mcp-access-service.md](./mcp-access-service.md) | *(AGREED 2026-12-17)* `McpAccessService`: profiles, grants, OAuth subject bindings, MCP tokens; canonical store; proposed HTTP routes | 04 (owner), 03 (`renderProfiles`), 05 (HTTP/SDK/CLI/web) | spec FR-024, FR-036, FR-049, FR-057 |
| [mcp-control-api.md](./mcp-control-api.md) | *(PROPOSED 2026-12-18, slice 05)* MCP control-plane HTTP routes, shared types, error codes, redaction; supersedes the proposed route table of `mcp-access-service.md` without widening it | 05 (owner), 04 (service), 03 (status, reconcile) | spec § Control-Plane API and Operator Visibility; Clarifications, Session 2026-12-18 (slice 05) |
| [mcp-cli.md](./mcp-cli.md) | *(PROPOSED 2026-12-18, slice 05)* `hola mcp …` commands, one-time token output, non-interactive consent flags | 05 | spec 016 `cli-commands.md`; plan.md D05-14 |
| [pilot-bundles.md](./pilot-bundles.md) | *(PROPOSED 2026-12-20, slice 06)* The Omnigraph and Hindsight catalog bundles' MCP settings, `mcp` blocks, compose changes, direct-route modes, versions and floors; OPEN-1/OPEN-2 marked | 06 (apps) | research.md § Slice 06 research; plan.md D06-1…D06-16 |
| [attachment-row.md](./attachment-row.md) | `mcp` row in `desiredAttachments`; upstream host naming | 02, 03 | ADR 0008 (`mcp` row, ratified 2026-12-17); ISO-1..6; *(2026-12-17)* `poc/combined` HOST-* |

Spec requirements referenced: FR-044–FR-061 ([spec.md](../spec.md#added-2026-12-16-mcp-gateway-01)).
