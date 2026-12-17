# Contracts — Aggregated MCP Endpoint

> *(2026-12-17, slice 02:* `mcp-contract.md`, `mcp-manifest-block.md` and `attachment-row.md` now
> record what slice 02 implements — **implemented on its branch, not yet released**; each file's
> banner says which half. `auth-adapter-extauthz.md` and `gateway-config.md` stay PROPOSED for
> slices 03/04, and the paragraph below now applies to those two only.)*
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
| [attachment-row.md](./attachment-row.md) | `mcp` row in `desiredAttachments`; upstream host naming | 02, 03 | ADR 0008 (`mcp` row, ratified 2026-12-17); ISO-1..6; *(2026-12-17)* `poc/combined` HOST-* |

Spec requirements referenced: FR-044–FR-061 ([spec.md](../spec.md#added-2026-12-16-mcp-gateway-01)).
