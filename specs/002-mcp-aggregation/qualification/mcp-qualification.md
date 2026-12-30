# MCP gateway qualification record (spec 002, slice 07)

**State on 2026-12-30**: the slice 07 real-host qualification is **QUALIFIED** on `cli-v0.11.0-rc.23`
(harness `d9170eb`): 29 of 29 cases passed
([runs/real-host-rc23-d9170eb.md](./runs/real-host-rc23-d9170eb.md)). Real clients, public exposure
and arm64 are **NOT RUN**. MCP stays experimental and off by default; shipping it is a separate owner
decision. The dated paragraphs below are the history.

**State on 2026-12-27**: the here lanes (hermetic and Docker) pass. The real-host lane and the
real-client rows are **NOT RUN**. MCP stays experimental and off by default (Pending 15, option B).

**2026-12-29**: the real-host lane ran three times, on rc.22, and is **NOT QUALIFIED** each time.
The first run (harness `cf7656c`) stopped after 6 of 29 cases on two harness faults
([runs/real-host-rc22-cf7656c.md](./runs/real-host-rc22-cf7656c.md)); the second (harness `f2d35db`)
stopped at `mcp-install-fixtures`, which installed the fixtures without naming their catalog source
([runs/real-host-rc22-f2d35db.md](./runs/real-host-rc22-f2d35db.md)). The third (harness `71570a2`)
reached every case: 13 passed, 16 failed
([runs/real-host-rc22-71570a2.md](./runs/real-host-rc22-71570a2.md)). Two failures are product
faults, fixed separately: the browser `Origin` check and the apply after a restart. Fourteen are
harness faults or a harness assertion that did not match the design, all fixed. A rerun is needed
once a candidate carries the product fixes. The real-client rows are still **NOT RUN**.

**2026-12-29, rc.23**: the fourth real-host run (candidate rc.23, harness `0c7bac5`) is **NOT
QUALIFIED**: 26 passed, 3 failed ([runs/real-host-rc23-0c7bac5.md](./runs/real-host-rc23-0c7bac5.md)).
Two failures are harness faults, fixed (`mcp-isolation-roundtrip` read the API before it answered;
`mcp-dependency-faults` could not start the upstream it had stopped). The third, `mcp-bounds`:
over the rate limit the gateway answers HTTP 200 with a JSON-RPC error or an `isError` result,
where the case and the contract expected HTTP 429. **Owner decision, 2026-12-29: keep the
MCP-level answer (option A).** The harness assertion and `contracts/gateway-config.md` are now
corrected: the case checks the exact count and the MCP refusal of each request over the limit, and
HTTP 429 only for a notification. Option B (a two-hop route that answers HTTP 429 for every request)
is possible but was not taken: it doubles the adapter decisions, widens the front rule and needs a
render and contract rewrite, and the released SDK clients do not act on a 429. A rerun on the
corrected harness is needed.

**2026-12-30, rc.23**: the fifth real-host run (same candidate and freeze, harness `d9170eb`, with
the #833 fixes) is **QUALIFIED**: 29 passed, 0 failed, 0 skipped
([runs/real-host-rc23-d9170eb.md](./runs/real-host-rc23-d9170eb.md)). Its report says
`trustedTls: false` although the run used the test CA; the run record explains the reporting fault.

## Header

- hola branch `002-mcp-slice07`, on `main` at `28cc9c6` or later (slices 02–06 merged).
- try-hola/apps at `11514a8a8edbefc496345308fd3e902c0238206b` (pilot bundles).
- Candidate: `cli-v0.11.0-rc.21`, commit `d3e0255073b3c3a4341e05033ab08baecad0401d`; refs in
  [freeze.json](./freeze.json).
- **The candidate does not contain the in-flight cap** (Pending 8 (B)). The bench run needs a release
  candidate built from a commit that does, and `freeze.json` re-resolved for it; `mcp-bounds`
  requires `concurrencyBound: 'ingress'` and fails against rc.21.
- *(2026-12-30)* The qualified run used `cli-v0.11.0-rc.23` (commit `a1cb3fe`), which has the cap;
  [freeze.json](./freeze.json) now names it.

## Lane summaries

| Lane | Command | Environment | Result |
|---|---|---|---|
| Hermetic, candidate | `bun run lint`, `typecheck`, `test`, `build` | container, Bun 1.4.5 | all exit 0; test: server 4683, web 607, cli 867 (+6 skipped), release 463; 0 failed |
| apps validators | `format:check`, the three validators, `node --test`, every selftest | apps at `11514a8` | all pass; 106 node tests, 7 selftests |
| Manifest agreement | `catalog/manifest-agreement.test.ts` | apps schema | agrees at `11514a8` |
| Docker | [runs/2026-12-27-docker-d3e0255.md](./runs/2026-12-27-docker-d3e0255.md) | Docker 29.9.3 amd64 | 0 failures; supply-chain 4 skipped (NOT RUN) |
| Harness, offline | `bin/lib/mcp-qualify.selftest.sh`, `bin/vm-qualify.selftest.sh` | fake host stubs | pass; each case can fail |
| Real host | `bin/vm-qualify --phase mcp` ([quickstart](../quickstart.md#slice-07) step 5) | test bench | rc.22, harness `cf7656c`: **NOT QUALIFIED** on two harness faults (4 passed, 2 failed, 23 not reached). [runs/real-host-rc22-cf7656c.md](./runs/real-host-rc22-cf7656c.md). Rerun, harness `f2d35db`: **NOT QUALIFIED** on a harness fault (5 passed, 1 failed, 23 not reached). [runs/real-host-rc22-f2d35db.md](./runs/real-host-rc22-f2d35db.md). Third run, harness `71570a2`: **NOT QUALIFIED** (13 passed, 16 failed: 2 product faults, 14 harness faults or assertions); rerun needed. [runs/real-host-rc22-71570a2.md](./runs/real-host-rc22-71570a2.md). rc.23, harness `0c7bac5`: **NOT QUALIFIED** (26 passed, 3 failed). [runs/real-host-rc23-0c7bac5.md](./runs/real-host-rc23-0c7bac5.md). rc.23, harness `d9170eb` (2026-12-30): **QUALIFIED** (29 of 29). [runs/real-host-rc23-d9170eb.md](./runs/real-host-rc23-d9170eb.md), [report](./runs/2026-12-30-cli-v0.11.0-rc.23-mcp-QUALIFIED.json) |
| Real clients, public, arm64 | quickstart step 6 | owner's accounts and hardware | **NOT RUN** |

## Acceptance rows R1–R28

A row is PASS only when the lane it names has run. "Here half" results are not real-host evidence.

| Row | Result | Evidence | Blocker |
|---|---|---|---|
| R1 | PASS | `freeze.json`, `mcp/qualification-freeze.test.ts`; `mcp-freeze-check`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R2 | PASS | lane summaries | the pilot fixture re-sync (T803) is on the branch, not in the candidate commit |
| R3 | PASS | `mcp/service-contracts.test.ts`, `contract/real-services-contract.test.ts` | |
| R4 | FAIL at the candidate, PASS on the branch | Docker run record | every suite passed at the candidate, but the MCP suites left anonymous volumes there (the row requires none); the teardown fix is on the branch, where the MCP suites assert it |
| R5 | PASS | `mcp-prm-https`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R6 | PASS | `mcp-stack-up`, `mcp-switch-on`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R7 | PASS | `mcp-install-fixtures`, `mcp-install-pilot`, `mcp-two-installs`, `mcp-namespacing`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R8 | PASS | `mcp-token-flow`, `mcp-oauth-pkce` (harness client), [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R9 | NOT RUN | | owner: client accounts, public HTTPS |
| R10 | PASS | `mcp-protocol-versions`, [rc.23 run](./runs/real-host-rc23-d9170eb.md); `2026-07-28` answers 400 | |
| R11 | PASS | `mcp-unauth-401`, `mcp-auth-negatives`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R12 | PASS | `mcp-revocation-10s`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R13 | PASS | `mcp-no-passthrough`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R14 | PASS | `mcp-redaction`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R15 | PASS | `mcp-malicious-input`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R16 | PASS | `mcp-reach-negatives`, `mcp-isolation-roundtrip`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R17 | PASS | `mcp-consent-upgrade`, `mcp-restore-nonresurrection`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R18 | PASS | `mcp-lifecycle`, `mcp-reload-failure`, [rc.23 run](./runs/real-host-rc23-d9170eb.md); an invalid generation is the Docker lane's | |
| R19 | PASS | `mcp-dependency-faults`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R20 | PASS | `mcp-bounds`, [rc.23 run](./runs/real-host-rc23-d9170eb.md); adapter latency measured in Docker only | |
| R21 | PASS | `mcp-ordinary-apps`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R22 | NOT RUN (public half) | private half passes: `mcp-private-exposure`, [rc.23 run](./runs/real-host-rc23-d9170eb.md); Tailscale: unsupported, no test | owner: public exposure |
| R23 | PASS | `mcp-pilot-scope`, [rc.23 run](./runs/real-host-rc23-d9170eb.md) | |
| R24 | NOT RUN | Omnigraph's image is amd64 only | owner: arm64 host |
| R25 | PASS | docs check, claims check, `McpSettings.test.tsx` | client matrix holds only "not tested" |
| R26 | PASS | this record | |
| R27 | PASS | spec.md § Session 2026-12-27 (owner decisions); staged drafts kept outside the repository | |
| R28 | PASS | drafts below; nothing posted | |

## Gates M01–M10

| Gate | Status |
|---|---|
| M01 | Partially met, unchanged: real clients and arm64 NOT RUN |
| M02 | Hermetic and real host met (R17, 2026-12-30) |
| M03 | Docker and real host met (R16, R21, 2026-12-30) |
| M04 | Docker and real host met (R6, R7, 2026-12-30) |
| M05 | Harness met in Docker and on a real host (R8, R12); real client NOT RUN (R9) |
| M06 | Docker and real host met (R23, 2026-12-30); per-tool-call audit not built (#762) |
| M07 | Docker and real host met (R18, R19, 2026-12-30) |
| M08 | Met in slice 05 |
| M09 | **Partially met** (2026-12-30): the `mcp` phase is QUALIFIED; real clients, public exposure and arm64 NOT RUN |
| M10 | Docs and claims accurate, owner decisions recorded, nothing published; not a release |

## Measurements (Docker lane, one host, fixtures; not real-host evidence)

*(2026-12-30: the real-host figures are in the [rc.23 run record](./runs/real-host-rc23-d9170eb.md).)*

**Protocol versions** through the pinned gateway: `2025-03-26`, `2025-06-18`, `2025-11-25`:
`initialize` 200 with that version and `tools/list` 200 (3 tools). `2026-07-28`: `initialize` 404
"method not found: initialize", `tools/list` 400 (`_meta.protocolVersion` required).

**Pending 8** (T858, here half): slow calls (4 s upstream) from one credential, defaults.

| Path | Open calls | Accepted | 429 | Peak open upstream | Gateway memory | Slowest |
|---|---|---|---|---|---|---|
| through the ingress cap (B) | 10 | 10 | 0 | 10 | 14.96 MiB | 4026 ms |
| through the ingress cap (B) | 50 | 50 | 0 | 50 | 22.38 MiB | 4155 ms |
| through the ingress cap (B) | 200 | 64 | 136 | 64 | 24.69 MiB | 4099 ms |
| gateway alone (what (A) allows) | 10 | 10 | 0 | 10 | 24.89 MiB | 4011 ms |
| gateway alone (what (A) allows) | 50 | 50 | 0 | 50 | 28.11 MiB | 4053 ms |
| gateway alone (what (A) allows) | 200 | 200 | 0 | 200 | 53.67 MiB | 5019 ms |

The bench numbers (T845) are in the [rc.23 run record](./runs/real-host-rc23-d9170eb.md).

**Adapter** (#751 item 3): idle, 50 requests, p50 0.6 ms, p95 1.1 ms, max 3.8 ms; 200 at once, p50
60.4 ms, p95 83.2 ms, max 84.7 ms; memory 12.89 → 16.39 MiB. An earlier run on the same host gave
p50 99 ms and p95 108.5 ms at 200, so these vary with load.

**Duplicate calls**: exactly one upstream invocation under client abort, client timeout, an upstream
slower than a 10 s idle timeout (500 after 10.0 s) and a gateway reload mid-call. A deliberately
retrying stand-in shows two, so the check can fail.

**Cancel**: the gateway closes the upstream request. **Bad upstream message**: invalid JSON answers
500 and the next call is served; a JSON result of 2,097,152 bytes is delivered, 2,097,153 bytes answer 500 with -32603, an 8 MiB SSE result is delivered (#816; 4 MB and 32 MB JSON answered 500, gateway
memory 59.87 MiB) and the gateway keeps serving.

Sample of the suite's sanitized output:

```
[qualification] cancel {"upstreamClosed":true}
[qualification] invalid-upstream {"status":500,"error":"failed to send message"}
```

## Token deletion today (FR-057, T861)

Removing a user's access deletes that user's Authentik access and refresh tokens with
`HOLA_AUTHENTIK_BOOTSTRAP_TOKEN` (the operation is `deleteMcpAccessTokens` in the provisioner).
Authorization does not depend on the deletion: the adapter refuses the removed binding at once. A
failed deletion is persisted in a cleanup queue and retried. On a host the tokens were gone after
the unbind (rc.23 run, 2026-12-30); the deletion time was not recorded (T844).

## Client and exposure matrix

| Client | Auth form | Exposure | Version | Callback | Result |
|---|---|---|---|---|---|
| Claude Code | OAuth | private | | | NOT RUN (owner) |
| Claude Code | header token | private | | | NOT RUN (owner) |
| Claude Desktop / claude.ai | OAuth | public | | | NOT RUN (owner) |
| Claude API MCP connector | both | public | | | NOT RUN (owner) |
| ChatGPT | OAuth | public | | | NOT RUN (owner) |
| Cursor | OAuth or header | private | | | NOT RUN (owner) |
| VS Code | OAuth or header | private | | | NOT RUN (owner) |
| SDK v1 `1.32.2`, v2 `2.5.0` (harness) | header token | private | | | PASS on a host with the harness only (`mcp-token-flow`, 2026-12-30) |

Exposure: private PASS (bench, 2026-12-30); public NOT RUN (owner); Tailscale unsupported, NOT RUN.

## Known limits

Per-user bindings only (#760); no per-tool-call audit (#762); `initialize` reaches every target a
profile may see; Tailscale unsupported; arm64 untested and the Omnigraph pilot amd64 only; a
Hindsight MCP-only token reaches every bank; token deletion uses the bootstrap token (#747); the
in-flight cap is one bucket for the whole route, so one client can use all of it; upstream results of
over 2,097,152 bytes (JSON; SSE is not bounded) answer 500 with -32603, and a `tools/list` silently omits such a target (#816); the gateway's network identity can reach other services on an attached app's
network, and only its configuration confines it to the consented endpoint (#661, #740).

## Owner brief (T866)

| Pending | Options | Decided (2026-12-27) | Evidence | Left |
|---|---|---|---|---|
| 8 concurrency | (A) state the limit; (B) cap at the ingress; (C) block the release | **(B)** | table above | none (bench numbers in the rc.23 run record) |
| 13 token deletion privilege | (a) not blocking; (b) block; (c) skip without the token | **(a)** | section above | #747 stays open |
| 14 network path | (a) accept after real-host checks; (b) per-deployment network or sidecar, at least one slice | **(a)** | Docker isolation suites | **acceptance is conditional on R16**, which passed 2026-12-30 (T864) |
| 15 release | (A) optional beta; (B) experimental, off; (C) unsupported | **(B)** | M09 not met | |
| 16 private-source address | raised only if R22 is positive | not raised | R22 NOT RUN | |

Not applicable (owner's choice): T863 (13 (b)/(c)), T865 (14 (b)), T886 and T887 (15 (A)).

**Release decision (T888)**: (B). Docs keep saying the endpoint is not shipped; this record is kept
for a later promotion. No tag, publish or announcement.

## Requirement trace (FR-001–FR-061, SC-001–SC-018)

Named hermetic tests passed in `bun run test`; `.it.ts` suites passed in the branch Docker run.

*(2026-12-30)* The third column was written before any real-host run. Where it says `NOT RUN (bench)`,
the [rc.23 run](./runs/real-host-rc23-d9170eb.md) has since run the phase, and covers the requirement
only as far as the R-row table above and that record say. Owner-gated entries are still NOT RUN.

| Requirement | Evidence here | NOT RUN / gap |
|---|---|---|
| FR-001 | `shared/mcp-endpoints.test.ts`, `bundles/contracts.test.ts`, `catalog/manifest-agreement.test.ts` | - |
| FR-002 | `drafts/mcp-resolution.test.ts`, `deployments/mcp-consent.test.ts` | consent on a host: NOT RUN (bench) |
| FR-003 | `drafts/mcp-resolution.test.ts`, `services/mcp-aggregation.test.ts` | - |
| FR-004 | `deployments/mcp-compose-unchanged.test.ts` | upgrade on a host: NOT RUN (bench) |
| FR-005 | `services/mcp-gateway-pin.test.ts`, `mcp/compose-gateway.test.ts` | real stack: NOT RUN (bench) |
| FR-006 | `routing/mcp-route.test.ts`, `mcp-route-isolation.it.ts` | real Traefik route: NOT RUN (bench) |
| FR-007 | `routing/mcp-route.test.ts`, `mcp-route-isolation.it.ts` | NOT RUN (bench) |
| FR-008 | superseded by FR-044 | - |
| FR-009 | `routing/mcp-route.test.ts`, `mcp-pilot.it.ts` | direct-endpoint behavior on a host: NOT RUN (bench) |
| FR-010 | `mcp/render.test.ts`, `mcp-gateway.it.ts` | two apps on a host: NOT RUN (bench) |
| FR-011 | `mcp/render.test.ts`, `mcp-gateway.it.ts` | NOT RUN (bench) |
| FR-012 | `deployments/mcp-gateway-lifecycle.test.ts`, `mcp-gateway.it.ts` | NOT RUN (bench) |
| FR-013 | `deployments/mcp-gateway-lifecycle.test.ts`, `mcp-gateway.it.ts` | NOT RUN (bench) |
| FR-014 | `mcp/restart-reproducible.test.ts`, `mcp/access-restore.test.ts`, `mcp-adapter.it.ts` | restore on a host: NOT RUN (bench) |
| FR-015 | `mcp/gateway-apply.test.ts`, `mcp-gateway.it.ts` | - |
| FR-016 | `mcp/gateway-status.test.ts`, `mcp-gateway-auth.it.ts` | fault cases on a host: NOT RUN (bench) |
| FR-017 | `mcp-gateway.it.ts`, `mcp-gateway-auth.it.ts` | NOT RUN (bench) |
| FR-018 | `mcp-gateway.it.ts` | NOT RUN (bench) |
| FR-019 | superseded by FR-047 | - |
| FR-020 | `mcp-auth/decide.test.ts`, `mcp-adapter.it.ts` | NOT RUN (bench) |
| FR-021 | `provisioner/mcp-oauth.test.ts`, `mcp-oauth.it.ts` | NOT RUN (bench) |
| FR-022 | `mcp-auth/jwt.test.ts`, `mcp-oauth.it.ts` | - |
| FR-023 | `mcp-auth/jwt.test.ts`, `mcp-oauth.it.ts` | - |
| FR-024 | `mcp/access-tokens.test.ts`, `mcp-adapter.it.ts` | CLI/SDK token flow on a host: NOT RUN (bench) |
| FR-025 | `auth/mcp-token-not-control-plane.test.ts` | - |
| FR-026 | `mcp-adapter.it.ts`, `mcp-oauth.it.ts` | timings on a host: NOT RUN (bench) |
| FR-027 | `mcp/render.test.ts`, `mcp-auth/decide.test.ts`, `mcp-gateway-auth.it.ts` | NOT RUN (bench) |
| FR-028 | `mcp/upstream-credentials.test.ts`, `mcp-gateway-auth.it.ts`, `mcp-pilot.it.ts` | NOT RUN (bench) |
| FR-029 | `auth/mcp-secret-sweep.test.ts`, `mcp-adapter.it.ts` | sweep of a host: NOT RUN (bench) |
| FR-030 | `mcp/upstream-credentials.test.ts`, `mcp/files-owner.test.ts`, `mcp-init-volumes.it.ts` | - |
| FR-031 | `mcp/upstream-credentials.test.ts`, `mcp-adapter.it.ts` (owner-only files) | encryption at rest is platform-wide and open (#751 item 2) |
| FR-032 | `services/mcp-identity.test.ts`, `mcp-channel-isolation.it.ts` | NOT RUN (bench) |
| FR-033 | `mcp-gateway-bounds.it.ts`, `mcp-route-isolation.it.ts` (in-flight cap) | bounds on a host: NOT RUN (bench) |
| FR-034 | `mcp/control-routes-status.test.ts`, `mcp/gateway-status.test.ts` | - |
| FR-035 | `auth/mcp-control-capabilities.test.ts` | - |
| FR-036 | `mcp/control-routes-access.test.ts`, web `McpSettings.test.tsx` | - |
| FR-037 | `system/diagnostics-mcp.test.ts`, `mcp-gateway.it.ts` | ordinary apps on a host: NOT RUN (bench) |
| FR-038 | `mcp/audit-log.test.ts`, `mcp/audit-access-events.test.ts` | **not covered** for tool calls (#762); control events only |
| FR-039 | `mcp/service-contracts.test.ts`, `contract/real-services-contract.test.ts`; `bun run test` | - |
| FR-040 | `deployments/mcp-no-secret-leak.test.ts`; Docker and Authentik suites are separately gated | - |
| FR-041 | lint, typecheck, test and build (final gates below) | - |
| FR-042 | harness built and selftested (`bin/lib/mcp-qualify.selftest.sh`) | **NOT RUN**: the disposable-VM run (test bench) |
| FR-043 | ADR 0004 §14 and ADR 0008, Accepted 2026-12-17 | - |
| FR-044 | `deployments/platform-attachments.test.ts`, `mcp-channel-isolation.it.ts` | NOT RUN (bench) |
| FR-045 | `mcp/compose-gateway.test.ts`, `mcp-gateway.it.ts`, `mcp-route-isolation.it.ts` | NOT RUN (bench) |
| FR-046 | `deployments/mcp-consent.test.ts`, `mcp-channel-isolation.it.ts` | round trip on a host: NOT RUN (bench, #739) |
| FR-047 | `mcp/render.test.ts`, `mcp-gateway.it.ts`, `mcp-gateway-bounds.it.ts` | NOT RUN (bench) |
| FR-048 | `deployments/mcp-consent.test.ts`, `deployments/mcp-rollback.test.ts` | upgrade re-consent on a host: NOT RUN (bench) |
| FR-049 | `mcp/access.test.ts`, `mcp/control-routes-access.test.ts` | - |
| FR-050 | `mcp-auth/store-reader.test.ts`, `mcp-adapter.it.ts` | - |
| FR-051 | `mcp/render.test.ts`, `mcp-gateway.it.ts` | - |
| FR-052 | `mcp/gateway-apply.test.ts`, `mcp-gateway.it.ts` | invalid generation on a host: not injectable; Docker lane only |
| FR-053 | `mcp/files-owner.test.ts`, `mcp-adapter.it.ts`, `mcp-gateway-auth.it.ts` | - |
| FR-054 | `drafts/mcp-resolution.test.ts`, `deployments/platform-attachments.test.ts` | - |
| FR-055 | `mcp/target-ledger.test.ts`, `mcp-gateway.it.ts` | NOT RUN (bench) |
| FR-056 | `provisioner/mcp-oauth.test.ts`, `mcp-oauth.it.ts`, `mcp-gateway-bounds.it.ts` (stand-in issuer) | **NOT RUN**: metadata over https with real Authentik (bench) |
| FR-057 | `mcp/access-bindings.test.ts`, `mcp-oauth.it.ts` | deletion timing on a host: NOT RUN (bench) |
| FR-058 | `mcp/provider-switch.test.ts`, `mcp/exposure.test.ts`, `mcp/settings-blank.test.ts` | public exposure: NOT RUN (owner) |
| FR-059 | `mcp/render.test.ts`, `mcp-gateway.it.ts` | NOT RUN (bench) |
| FR-060 | `services/mcp-endpoint-address.test.ts`, `mcp-channel-isolation.it.ts` | NOT RUN (bench) |
| FR-061 | `services/mcp-identity.test.ts` | - |
| SC-001 | `mcp-gateway-auth.it.ts` (fixtures through one profile) | two apps over TLS on a host: NOT RUN (bench) |
| SC-002 | `mcp-gateway.it.ts`, `mcp/tool-listing.test.ts` | NOT RUN (bench) |
| SC-003 | `mcp-gateway.it.ts` | NOT RUN (bench) |
| SC-004 | `mcp-adapter.it.ts`, `mcp-oauth.it.ts` | NOT RUN (bench) |
| SC-005 | `mcp-gateway-auth.it.ts`, `mcp-pilot.it.ts` | NOT RUN (bench) |
| SC-006 | `mcp-gateway.it.ts` | NOT RUN (bench) |
| SC-007 | `mcp-gateway.it.ts`, `mcp/restart-reproducible.test.ts` | NOT RUN (bench) |
| SC-008 | `mcp/compose-gateway.test.ts`, `mcp-channel-isolation.it.ts` | NOT RUN (bench) |
| SC-009 | none with a named client | **NOT RUN**: harness sign-in (bench), real clients (owner) |
| SC-010 | `auth/mcp-token-not-control-plane.test.ts`, `mcp-adapter.it.ts` | one-time display end to end on a host: NOT RUN (bench) |
| SC-011 | hermetic and Docker suites pass (final gates below) | **NOT RUN**: disposable-VM scenarios (bench) |
| SC-012 | `mcp-channel-isolation.it.ts`, `mcp-gateway.it.ts` | real host: NOT RUN (bench) |
| SC-013 | `mcp-adapter.it.ts`, `mcp-oauth.it.ts` | timings on a host: NOT RUN (bench) |
| SC-014 | `mcp-oauth.it.ts`, `mcp-gateway-auth.it.ts` | NOT RUN (bench) |
| SC-015 | `mcp-gateway.it.ts` | Docker lane only |
| SC-016 | `deployments/mcp-consent.test.ts`, `services/mcp-aggregation.test.ts` | NOT RUN (bench) |
| SC-017 | `mcp-gateway.it.ts` | NOT RUN (bench) |
| SC-018 | `mcp-gateway.it.ts`, `services/mcp-endpoint-address.test.ts` | NOT RUN (bench) |

## Evidence drafts for issues (T883): not posted, nothing closed

**#145** — Slices 02–06 are merged and slice 07's hermetic and Docker qualification passes. The
real-host and real-client qualification has not run. Decision: MCP stays experimental and off by
default.

**#661** — *Post only if `mcp-reach-negatives` and `mcp-isolation-roundtrip` pass on the bench.*
"The declared `mcp` attachment passed its reach negatives and the `enforce` → `legacy` → `enforce`
round trip on a real host (run: <report>). The gateway's network identity can reach other services on
an attached app's network; its configuration confines it to the consented endpoint, and this is
documented. Closing as accepted; #740 stays open with its reopen trigger." Not to be closed before
that. Proposed edit to core ledger task 01's blocker, for the owner to approve: "#661: accepted
(Pending 14 (a)), real-host isolation checks passed <date>".

**#739** — Round trip: PASS on a real host, with the reach negatives re-run (`mcp-isolation-roundtrip`,
rc.23 run, 2026-12-30).

**#747** — Item 1 (persisted cleanup queue) has shipped. Item 2 (narrowing the deletion privilege) is
open by decision: not ship-blocking, documented as a known limit.

**#750** — 1: harness case ready, not run (a stand-in issuer passes in Docker). 2: harness ready, not
run. 3: owner-gated. 4: measured in Docker (table above), cap built. 5: bench. 6, 7: done. 8: done for
MCP suites; `authentik-provision.it.ts` still leaves one anonymous volume. 9: done
(`mcp-init-volumes.it.ts`).

**#751** — 1, 2, 5: open. 3: measured (adapter figures above). The comment items are done.

**#763** — Shipped in `28eef05`. Recommendation: close.

## Follow-ups (T884): not filed

Duplicate search on 2026-12-27 (open and closed issues).

| Item | Existing | Draft |
|---|---|---|
| `authentik-provision.it.ts` leaves an anonymous postgres volume | #750 (item 8) | Comment on #750: "Item 8 is done for the MCP suites; `authentik-provision.it.ts` still leaves one anonymous postgres volume. Its teardown should remove the volumes of its own containers." |
| Upstream results of 4 MB or more answer 500 (bound measured as 2,097,152 bytes of JSON; documented and pinned, #816) | #816 | New issue: "MCP gateway: large upstream results answer 500". "A tool result of 4 MB or more is answered with HTTP 500 by the pinned gateway. Decide whether to document the bound or raise it." |
| Cap is one bucket per route | none found | No issue proposed; documented limit |

Bench FAILs (T848): the fifth run (2026-12-30) has no FAIL or SKIP. Earlier runs' failures are in their
run records.

## Pull request description draft (T890): not opened

Spec 002 slice 07: qualification of the MCP gateway, and a cap on MCP requests in progress.

- `HOLA_MCP_MAX_IN_FLIGHT` (Pending 8 (B)): Traefik `inFlightReq` on the MCP route, shown in status.
- New Docker suites (protocol versions, duplicate calls, cancel, bounds, volume ownership) and
  Real/Mock contracts.
- `bin/vm-qualify --phase mcp` with an offline selftest. Not run on a real host.
- Docs and claims: experimental and off by default; #812's note.

Merge gates (plan.md § Merge gates (slice 07)):

- [x] 1. Every R-row is PASS with output, FAIL with the reason, or NOT RUN with its blocker (R4 failed
  its volume clause at the candidate and passes on the branch).
- [x] 2. Gates and release checks exit 0 (below); the decision report is unchanged by this branch
  (NO-GO, 23 reasons, no decision file edited).
- [x] 3. Pending 8, 13, 14, 15 recorded; non-chosen conditional tasks marked not applicable. T864
  waits for the bench (T842/T843).
- [x] 4. No issue closed, nothing tagged, published or announced.

## Final gates (T889), 2026-12-27, branch head

| Gate | Result |
|---|---|
| `bun run lint` | 0 errors, 1 web warning (present before this branch) |
| `bun run typecheck`, `bun run build` | exit 0 |
| `bun run test` | server 4733, web 608, cli 868 (+6 skipped), release 464; 0 failed |
| `format:check` | clean |
| `bin/**/*.selftest.sh` | all 16 pass (mcp-qualify 105, vm-qualify 284) |
| `docs check`, `launch claims check`, `ledger check`, `decision check` | exit 0 |
