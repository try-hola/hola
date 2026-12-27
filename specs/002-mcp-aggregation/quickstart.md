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
bun run typecheck && bun run lint && bun run test && bun run build
bun run --cwd packages/release docs check
```

## What this slice does not prove

The front-CIDR rule on a real gateway (SC-012 c), gateway-side calls reaching only rendered
targets with a real agentgateway (SC-018 call half), authentication, and anything on a real host
(slices 03, 04, 07).

## Slices 03 and 04

*(Added 2026-12-17 by the joint slice 03/04 design pass. Nothing below exists yet; this is how
the implementers and reviewers validate it once it does. Task ids: [tasks-slice03.md](./tasks-slice03.md),
[tasks-slice04.md](./tasks-slice04.md).)*

### Prerequisites (in addition to slice 02's)

- Images `ghcr.io/agentgateway/agentgateway:v1.8.1@sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695`,
  `traefik:v3.5.6`, `oven/bun:1.3.14` (the adapter runs from the server image, or from the Bun
  image with `packages/server` mounted in the Docker-gated suites).
- For the Authentik-gated suite: the same environment `authentik-provision.it.ts` uses
  (Authentik `ghcr.io/goauthentik/server:2025.10@sha256:4b4f9ae106dbda902b836aa7a79d2f456b8302f090b862f7ad1bf268402730b2`).
- `openssl` on the host for the joint suite's throwaway TLS certificate.

### 1. Hermetic (every PR)

```bash
bun run --cwd packages/server test
```

Foundation: codec, file store, adapter-store writer, platform address, runtime `not-built`,
compose structure. Slice 03: renderer goldens and never-generated list, strip lists, bootstrap,
`narrowedProfiles`, apply protocol on Mocks, desired-set mapping, ledger, periodic ordering,
lifecycle ordering, route file, pin. Slice 04: decision table, re-read rules, JWT, introspection,
usage, import boundary, access service, restore quarantine, upstream credentials, provisioner,
`hola_mcp_` refused by the control plane, secret sweep.

### 2. Docker-gated

```bash
cd packages/server
bun test ./src/__tests__/integration/mcp-gateway.it.ts      # slice 03: real agentgateway, fixture ext_authz
bun test ./src/__tests__/integration/mcp-adapter.it.ts      # slice 04: real adapter process and file owners
bun test ./src/__tests__/integration/mcp-oauth.it.ts        # slice 04: Authentik-gated
bun test ./src/__tests__/integration/mcp-gateway-auth.it.ts # joint: real gateway + real adapter + real Authentik
```

Each skips visibly without its dependency. A skipped or unrun suite is reported **NOT RUN** with
the reason; hermetic results are never evidence for a Docker-gated row, and `mcp-gateway.it.ts`
(fixture ext_authz) is never evidence for an authentication claim. Record for each run: daemon
version, image digests, command, pass/fail/skip per row, sanitized output.

Expected highlights: a rejected candidate never reaches `config.yaml`; a forced rejected reload
leaves MCP `degraded` and the barred profile denied within 10 s with zero upstream calls (joint
J4); a spoofed alias on an earlier-sorting network never receives a call; an app container is
refused by the data plane with a valid credential; deleting `runtime/mcp/gateway/` and
`config/mcp/gateway-state.json` and restarting reproduces identical bytes and ids.

### Slice 04 run record (2026-12-17)

| Command | Result |
|---|---|
| `bun run --cwd packages/server test` | PASS: 3346 pass, 0 fail (baseline before slice 04: 3087) |
| `bun test ./src/__tests__/integration/mcp-adapter.it.ts` | PASS: 14 pass, 0 fail (Docker 29.9.3; Bun `mirror.gcr.io/oven/bun:1.3.14-slim@sha256:d56a2534ffd262e92c12fd3249d3924d296d97086da773f821d7d0477435ea04`) |
| `bun test ./src/__tests__/integration/mcp-oauth.it.ts` | PASS: 11 pass, 0 fail (Authentik `2025.10@sha256:4b4f9ae1…2730b2`, `postgres:16-alpine@sha256:32d89e53…ae585`) |
| `mcp-gateway.it.ts`, `mcp-gateway-auth.it.ts` | NOT RUN at that time (slice 03 / joint suite); see the joint run record below |
| Server image build | NOT RUN (Docker Hub rate limit, HTTP 429); the adapter suites use a small image over the pinned Bun slim base |

### Joint run record (2026-12-18)

Daemon: Docker 29.9.3. Gateway: the pinned `agentgateway` v1.8.1 index digest. Authentik
`2025.10`, `postgres:16-alpine`, Traefik v3.5.6 (throwaway self-signed certificate), Bun 1.3.14 slim
base for the adapter. Run in the background with output to a log (the tool's foreground limit is 10
minutes); the same command in a foreground shell is `cd packages/server && bun test
./src/__tests__/integration/mcp-gateway-auth.it.ts --timeout 1200000`.

| Command | Result |
|---|---|
| `mcp-gateway-auth.it.ts` | PASS: 28 pass, 0 fail, 602 expects, 101 s (includes one `test.failing` row, the J7 BLOCKER) |
| `mcp-gateway.it.ts` | PASS: 24 pass, 0 fail |
| `mcp-adapter.it.ts` | PASS: 14 pass, 0 fail |
| `mcp-oauth.it.ts` | PASS: 11 pass, 0 fail |
| `mcp-channel-isolation.it.ts` | PASS: 13 pass, 0 fail |
| `app-network-isolation.it.ts` | PASS: 9 pass, 0 fail |
| `bun run --cwd packages/server test` | PASS: 3616 pass, 0 fail |

Measured in the joint suite: rotated upstream secret visible after ~0.4 s; a revoked Hola token denied
after ~6 ms; a narrowed profile denied after ~330 ms; a withdrawn enablement returned after ~610 ms;
under a forced rejected reload the adapter's barrier alone denied after ~3 ms; a revoked OAuth session
denied after 6 ms (1.7 s counted from before the unbind). NOT RUN: real MCP clients; the
protected-resource metadata route end to end over https (the suite's Authentik issuer is http); the
real `DeploymentService` and full compose stack (the joint suite uses a fake deployment source and
the real access, gateway and routing services); the full server image build. BLOCKER: an upstream's
HTTP status and body (and a redirect's status) reach the client on a failed call; only headers are
stripped (T307).

### 3. Repository gates

```bash
bun run typecheck && bun run lint && bun run test && bun run build
bun run --cwd packages/release docs check
bun run --cwd packages/release launch claims check
bun run --cwd packages/release ledger check
bun run --cwd packages/release decision check
```

### What slices 03 and 04 do not prove

Real MCP clients (owner tests, research.md §7), arm64, a real host and real exposure modes, public
reachability (slice 07); SC-002's warning half and the all-tools new-tool review (slice 05, owner decision
2026-12-17); the launch acceptability of the concurrency bound (pending 8).

## Slice 05

*(Added 2026-12-18, slice 05 design. Commands for the implementation PR; none has been run by the
design pass.)*

### 1. Hermetic (every PR)

```bash
(cd packages/server && bun test src/__tests__/mcp/ src/__tests__/auth/credential-boundaries.test.ts src/__tests__/auth/mcp-token-not-control-plane.test.ts src/__tests__/system/)
(cd packages/cli && bun x vitest run src/__tests__/mcp- src/__tests__/grants.test.ts src/__tests__/redact.test.ts src/__tests__/doctor.test.ts)
(cd packages/web && bun x vitest run src/__tests__/pages/McpSettings src/__tests__/pages/DeploymentDetail src/__tests__/pages/InstallWizard.mcp)
```

### 2. Gated

```bash
# Docker: the tool listing through the real gateway and adapter (O11)
cd packages/server && bun test ./src/__tests__/integration/mcp-operator.it.ts
# Authentik: binding through the API, then OAuth access and unbinding (O12), with the mcp-oauth.it.ts gate
cd packages/server && bun test ./src/__tests__/integration/mcp-oauth.it.ts
```

Rows not run are recorded NOT RUN with the cause.

#### Slice 05 gated run record (T589, 2026-12-19)

Host: root, Docker daemon 29.9.3, Bun 1.3.14. Command, from `packages/server`, in the foreground
under `timeout 580`: `bun run test:integration:root` (the five Docker-gated suites). Result:
**93 pass, 0 fail, 0 skip, 5 files, 396 s, exit 0.**

| Row | Suite or probe | Result |
|---|---|---|
| O11 | `mcp-operator.it.ts` (T587, T588: listing, disable/enable on a real gateway and adapter) | 8 pass, 0 fail, 0 skip |
| O12 | `mcp-oauth.it.ts` (bind and unbind through the route, with Authentik) | 14 pass, 0 fail, 0 skip (153.6 s when run alone) |
| — | `mcp-gateway.it.ts`, `mcp-adapter.it.ts`, `mcp-gateway-auth.it.ts` (earlier slices, re-run) | 71 pass together, 0 fail, 0 skip (the run does not print per-file totals for these three) |
| T548 | gateway log content on a `tools/call` | Measured 2026-12-19, recorded in `research.md`; the throwaway probe was not kept and was not re-run in this pass |
| — | Named clients (Claude Code, Claude Desktop, Cursor, VS Code) | NOT RUN: no client is available in this environment (slice 07) |
| — | Hermetic CLI and web rows in § 1 | Run on the merged branch; see the hermetic run record below |

Images (digest as pulled): `ghcr.io/agentgateway/agentgateway:v1.8.1`
`sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695`;
`ghcr.io/goauthentik/server:2025.10`
`sha256:4b4f9ae106dbda902b836aa7a79d2f456b8302f090b862f7ad1bf268402730b2`;
`mirror.gcr.io/oven/bun:1.3.14-slim`
`sha256:d56a2534ffd262e92c12fd3249d3924d296d97086da773f821d7d0477435ea04` (adapter image base);
`mirror.gcr.io/library/node:22-alpine`
`sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400` (fixtures);
`postgres:16-alpine` `sha256:32d89e53fae4fdd5b1dfc4d5b3bab30ddc63bc11828467ac89f80e4fcb9ae585`.
Resources the suites create are removed by the suites; nothing was pruned, and anonymous volumes from
images that declare `VOLUME` remain (#750 item 8).

#### Slice 05 hermetic run record (T596, 2026-12-19)

Host: root, Bun 1.3.14, no daemon needed. Each command ran in the foreground from the repository root (the
vitest commands via `bun x vitest run`, as the package scripts do).

| § | Command | Result |
|---|---|---|
| 1 | server: `bun test src/__tests__/mcp/ src/__tests__/auth/credential-boundaries.test.ts src/__tests__/auth/mcp-token-not-control-plane.test.ts src/__tests__/system/` | **PASS**: 717 pass, 0 fail, 55 files |
| 1 | cli: `bun x vitest run src/__tests__/mcp- src/__tests__/grants.test.ts src/__tests__/redact.test.ts src/__tests__/doctor.test.ts` | **PASS**: 189 pass, 7 files |
| 1 | web: `bun x vitest run src/__tests__/pages/McpSettings src/__tests__/pages/DeploymentDetail src/__tests__/pages/InstallWizard.mcp` | **PASS**: 150 pass, 7 files (includes `McpSettings.flow.test.tsx`, O1 through the page) |
| 2 | `bun test ./src/__tests__/integration/mcp-operator.it.ts` (O11) | **NOT RUN** in this pass (needs Docker); the recorded run above stands: 8 pass |
| 2 | `bun test ./src/__tests__/integration/mcp-oauth.it.ts` (O12) | **NOT RUN** in this pass (needs Docker and Authentik); the recorded run above stands: 14 pass |
| 3 | `bun run lint` | **PASS**: 0 errors; 1 warning in `ChannelPill.tsx`, not touched by this slice |
| 3 | `bun run typecheck` | **PASS** |
| 3 | `bun run test` | **PASS**: server 3950 pass; web 564 pass; cli 793 pass, 6 skipped (in `credentials.test.ts` and `update-install-access.test.ts`, not MCP); release 453 pass |
| 3 | `bun run build` | **PASS** |
| 3 | `bun run --cwd packages/release docs check` | **PASS**: 38 documents, 0 issues |
| 3 | `… launch claims check` | **PASS**: 58 claims, 0 issues |
| 3 | `… ledger check` | **PASS** |
| 3 | `… decision check` | **PASS**: NO-GO verdict unchanged, outputs current |
| 3 | every `*.selftest.sh` under `bin` and `packages` | **PASS**: none failed |
| — | named clients, public reachability, real host | **NOT RUN** (slice 07) |

### 3. Repository gates

As slices 03 and 04, plus `bun run --cwd packages/release docs check` after the docs set lands.

### What slice 05 does not prove

Named MCP clients, a real host, public reachability and the launch verdict (slice 07); the
pilot apps' identities (slice 06); group-level OAuth bindings (OPEN for the owner).

## Slice 06

*(Added 2026-12-20, design; nothing below has run as a slice 06 check yet.)* The pilot's checks, in
the order the tasks run them:

1. **apps (every pull request)**, in the try-hola/apps worktree:
   `node bin/validate-manifest.mjs src/omnigraph/src/manifest.json`, the same for Hindsight,
   `bash bin/validators.selftest.sh`, `bash bin/build-catalog.selftest.sh`,
   `node bin/validate-qualification.mjs`.
2. **hola hermetic**: `bun run test` (includes the pilot fixture-sync check and, once decided, the
   OPEN-1/OPEN-2 unit tests).
3. **hola Docker-gated pilot suite**: `bun test packages/server/src/__tests__/integration/mcp-pilot.it.ts`.
   It pulls the pinned images named in [research.md § Slice 06 research](./research.md#slice-06-research-mcp-gateway-06-catalog-pilot-2026-12-20),
   runs them on a private network, and removes what it created. Without Docker it reports skipped,
   which is NOT RUN, never a pass.
4. **Disposable Hola host** (P11, P13): install the published bundles, upgrade to the locally built
   pilot bundles, roll back, back up and restore; record the run in both qualification records as
   non-qualifying.
5. **Repository gates**: `bun run --cwd packages/release docs check`, `launch claims check`,
   `ledger check`, `decision check`.

### Slice 06 run (2026-12-20, local Docker, root)

Run on the slice branch with Docker 29.9.3, as root, in the foreground. Tokens are generated per run and
never recorded.

| Check | Result |
|---|---|
| `bun test ./src/__tests__/integration/mcp-pilot.it.ts` | 12 pass, 0 fail (about 85 s): Omnigraph P3, P8, P9, P10, P12; Hindsight HS-KEY, P4 (x2), P10. Review pass: 15 pass, 0 fail (about 147 s), adding Hindsight P12 and P6 (x2) |
| `bun test ./src/__tests__/integration/mcp-gateway.it.ts` | 28 pass, 0 fail (includes the per-target Host row) |
| `bun test src/__tests__/catalog` | 131 pass (pilot fixture sync, manifest agreement with the `upgradeValue` schema) |
| apps validators and selftests (`validate-manifest`, `validate-catalog`, `validate-qualification` + selftest, `check-docs`, validators, build-catalog, pilot-bundles, push-oci-package selftests) | all OK |

Measured on the real images, not a mock: the gateway's credential file for Omnigraph is the MCP token and never the
admin token; `graph_list` and a graph whose policy omits `hola-mcp` answer `forbidden`; Omnigraph answers 403 for a foreign
Host and for a browser Origin; Hindsight's MCP token opens `/mcp` and not REST, and its REST key the reverse; in `direct`
mode Hindsight's gateway target is refused (401). A rotated token reaches the gateway without a restart: after Hola rewrites
the credential file, both apps were served with the new token in about 0.3 s, with an unchanged configuration and the same
app address (review pass; an earlier note that a new configuration generation was needed came from calling once,
immediately).

Review pass (same day): P6 (a second Compose project of each app behind the same gateway) and Hindsight rotation (P12)
added to `mcp-pilot.it.ts`.

NOT RUN: install, upgrade, rollback, backup and restore on a disposable Hola host (P11, P13); the Traefik route and the UI
gate; retention with a real LLM provider.

Hindsight ran with `LLM_PROVIDER=none` and a test-only `HF_HUB_OFFLINE=1` override (the models ship in the image).


## Slice 07

*(Added 2026-12-27, design; nothing below has run as a slice 07 check yet.)* The qualification run,
in the order tasks-slice07.md runs it. Every step that cannot run is recorded NOT RUN with its
blocker in `qualification/mcp-qualification.md`; nothing is passed from a mock or another lane.

1. **Freeze** (here, T801–T802): name the candidate tag, then resolve digests, for example
   `docker buildx imagetools inspect ghcr.io/goauthentik/server:2025.10` and the same for
   `traefik:v3.5.6`, `ghcr.io/try-hola/omnigraph:0.2.0`, `ghcr.io/try-hola/hindsight:0.3.2` and the
   release's server and web images; write `qualification/freeze.json`.
2. **Hermetic and cross-repository** (here, T810–T815): `bun install --frozen-lockfile`,
   `bun run lint && bun run typecheck && bun run test && bun run build`,
   `FORMAT_BASE=$(git merge-base HEAD origin/main) bun run format:check`; in the apps worktree
   `npm ci && npm run format:check && node bin/validate-catalog.mjs && node bin/validate-qualification.mjs && node --test bin/*.test.mjs`
   and every `bash bin/*.selftest.sh`.
3. **Docker lane** (here, T820–T827, needs a daemon and root for the MCP suites):
   `bun run test:integration` then `sudo -E env "PATH=$PATH" bun run test:integration:root`.
4. **Harness** (here, T830–T839): `bash bin/vm-qualify.selftest.sh`,
   `bash bin/lib/qualify-report.selftest.sh`,
   `bin/vm-qualify --candidate <tag> --phase mcp --dry-run`.
5. **Real host** (owner's test bench, T840–T848). Prerequisites, as for any `bin/vm-qualify` run
   ([docs/release/README.md](../../docs/release/README.md)): `.devcontainer/mcp.env` with
   `PROXMOX_API_URL`, `PROXMOX_NODE`, `PROXMOX_TOKEN_ID`, `PROXMOX_TOKEN_SECRET` and
   `VM_TEMPLATE_ID`; the test CA (`bin/vm-test-ca status` prints `trusted`; else `bin/vm-test-ca init`);
   the probe image pullable from the VM; on the machine running the harness, `bun install` and
   `bunx playwright install --with-deps chromium` (the OAuth case signs in with a headless browser).
   The frozen candidate must carry the in-flight cap (`freeze.json`'s tag predating it fails
   `mcp-bounds`): re-freeze on such a candidate first. Then, from a checkout of this branch:

   ```bash
   bin/mcp-setup --check
   bin/vm-test-ca status
   bin/vm-qualify --candidate <frozen tag> --phase mcp --dry-run
   bin/vm-qualify --candidate <frozen tag> --phase mcp --keep-on-fail
   # exit 0 QUALIFIED, 1 NOT QUALIFIED, 3 blocked (blockedReason in the report)
   jq '.verdict, [.phases[].cases[] | select(.result != "PASS") | {id, result, reason}]' \
     logs/vm-qualify-mcp/report.json
   ```

   `bin/vm-qualify --phase mcp` runs only when named (`all` and `full` leave it out). Its cases
   are those of plan.md § "The `mcp` phase case list"; logs go to `logs/vm-qualify-mcp/`. It can be
   added to `--keep` instead of `--keep-on-fail` to leave the VM up for step 6.

   Commit the scrubbed report as `specs/002-mcp-aggregation/qualification/runs/<YYYY-MM-DD>-<tag>-mcp-<verdict>.json`
   (T841), never under `docs/release/qualification/`.
6. **Owner-gated** (T850–T857). With a VM left running by `bin/vm-qualify --candidate <frozen tag> --phase mcp --keep`
   (private exposure, test CA; destroy it afterwards with `bin/vm-destroy`): export
   `NODE_EXTRA_CA_CERTS` to the CA bundle `bin/vm-test-ca issue --ip <vm ip>` prints, then
   `claude mcp add --transport http hola https://<mcp-domain>/mcp --client-id <client id> --callback-port 33418`
   (OAuth) and
   `claude mcp add --transport http hola-token https://<mcp-domain>/mcp --header "X-API-Key: <token>"`
   (fallback; the token from `hola mcp token create <name> --profile <id> --token-file <file>`).
   Record `claude --version` and the callback host used. Hosted clients (Claude Desktop/claude.ai,
   Claude API connector, ChatGPT) need public HTTPS for both MCP and Authentik in an isolated,
   authorized environment (`hola mcp exposure public --accept-public-exposure`, reverted after) and
   real accounts; Cursor and VS Code need the owner's machine. arm64: `specs/002-mcp-aggregation/poc/gateway/run.sh`
   on an arm64 host. Tailscale: not supported; recorded NOT RUN.
7. **Docs and record** (here, T870–T890): `bun run --cwd packages/release docs check`,
   `launch claims check`, `ledger check`, `decision check`,
   `launch drafts ../../specs/002-mcp-aggregation/qualification/staged`.
