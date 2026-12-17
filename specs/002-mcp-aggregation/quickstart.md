# Quickstart — validating slice 02 (contract, schema, consent, channel)

How to run the checks that prove slice 02. MCP aggregation is **not shipped**: this slice adds
the contract, the consent record and the network channel only; there is no gateway, route or
listener yet. Shapes: [data-model.md](./data-model.md); rules:
[contracts/mcp-manifest-block.md](./contracts/mcp-manifest-block.md),
[contracts/mcp-contract.md](./contracts/mcp-contract.md),
[contracts/attachment-row.md](./contracts/attachment-row.md).

## Prerequisites

- Bun 1.3.14 (`.bun-version`), `bun install` at the repo root.
- For the Docker-gated proof: a Docker Engine ≥ 25 daemon (endpoint `DNSNames`), images
  `alpine:3.20` and `traefik/whoami:v1.11.0` (pulled on first use). Never run it against a
  production host.
- For the cross-repo check: a checkout of try-hola/apps at the slice 02 apps PR head.

## 1. Hermetic suites (every PR)

```bash
bun run --cwd packages/server test   # shared-package tests live in packages/server/src/__tests__/shared
```

Expected: green. The slice 02 tests (names in [tasks.md](./tasks.md)) cover the reader and coercer
tables, finalize resolution, propagation, the grant delta/apply/revert, the create/promote/grant
refusals, the attachment row table, the reconciler refusal for impersonated gateway names, target
identity, byte-identical compose, rollup states and secret redaction.

## 2. Manifest agreement with try-hola/apps

```bash
# hermetic copy (part of the server test suite)
bun test packages/server/src/__tests__/catalog/manifest-agreement.test.ts
# against the apps PR (exit 0 agreement, 1 mismatch, 2 unreadable)
bun run --cwd packages/server manifest-agreement --schema ../apps/schemas/manifest.schema.json
bun run --cwd packages/server manifest-agreement --apps-ref <apps PR head sha>
```

Expected: no findings for `mcp` (plural accepted; singular object, unknown key, bad id/path/port/
transport/auth, duplicate id rejected on both sides) and the contract-ref enum check passes
(`mcp@1` acceptable, not app-provided). Against apps `main` before the apps PR merges, `mcp` is
reported `missing-in-schema`; that is the expected pre-merge state (plan D02-13), not agreement.

In try-hola/apps:

```bash
bash bin/validators.selftest.sh     # mcp cases: valid plural, singular, undeclared accepts, provides mcp@1,
                                    # bad service/path/secret/param, replicas > 1, missing floor
bash bin/build-catalog.selftest.sh  # a floored mcp bundle lands in gatedVersions
node bin/validate-manifest.mjs       # every src/*/src/manifest.json still valid
```

## 3. Docker-gated negative reach (M03, slice 02 half)

```bash
cd packages/server
bun test ./src/__tests__/integration/mcp-channel-isolation.it.ts
```

Skips visibly when no daemon answers. Expected on a daemon: every assertion of plan.md § Test
strategy passes — two enabled apps (same MCP service name) and one disabled app; the stand-in
gateway joins only the enabled apps' default networks, reaches each declared service at the
address the reader returns, and never the disabled app; no app reaches another app, the stand-in
gateway's admin listener or another platform stand-in; no host port; no shared network;
disable, revoke, `legacy`, uninstall and a failed install leave no gateway endpoint; an app
aliasing `hola-mcp-gateway` (mixed case, trailing dot) is refused and the gateway detached.
Record the daemon version and the output in the PR. If no daemon was available, the PR says
**NOT RUN**; the hermetic suites are not evidence for it.

Also re-run the existing isolation regressions on the same daemon:

```bash
bun test ./src/__tests__/integration/app-network-isolation.it.ts \
         ./src/__tests__/integration/platform-dns-names.it.ts \
         ./src/__tests__/integration/hola-network-aliases.it.ts
```

## 4. Repository gates

```bash
bun run typecheck && bun run lint && bun run typecheck && bun run test && bun run build
bun run --cwd packages/release docs check
```

## What this slice does not prove

The front-CIDR rule on a real gateway (SC-012 c), gateway-side calls reaching only rendered
targets with a real agentgateway (SC-018 call half), authentication, and anything on a real host
(slices 03, 04, 07).
