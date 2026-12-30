---

description: "Task list for slice 07 (MCP Gateway 07): end-to-end gateway qualification, security regression and the release decision"
---

# Tasks: MCP Aggregation — Slice 07 (MCP Gateway 07): qualification, security regression, release decision

**Input**: Design documents from `specs/002-mcp-aggregation/` — [plan.md § Slice 07 detailed design](./plan.md#slice-07-detailed-design-mcp-gateway-07),
[plan.md § Slice 07 acceptance](./plan.md#slice-07-acceptance-r1r28), [spec.md](./spec.md) (§ Clarifications, Session
2026-12-27 (slice 07); § Owner Decisions Pending 8 and 13–16), [data-model.md § Slice 07](./data-model.md#slice-07),
[quickstart.md § Slice 07](./quickstart.md#slice-07),
[research.md § Slice 07 reconciliation](./research.md#slice-07-reconciliation-mcp-gateway-07-2026-12-27).
Earlier slices: [tasks.md](./tasks.md) (02), [tasks-slice03.md](./tasks-slice03.md),
[tasks-slice04.md](./tasks-slice04.md), [tasks-slice05.md](./tasks-slice05.md), [tasks-slice06.md](./tasks-slice06.md).

**Scope**: one hola pull request on branch `002-mcp-slice07` (harness phase, tests, docs, claims
accuracy, the qualification record, and the conditional changes the owner chooses), plus at most one
apps change (Hindsight's record and README wording, T805). The real-host run happens on the owner's
test bench; real clients, public exposure and arm64 are the owner's. Out: plan.md § Slice 07 → Scope.

**Tests**: required. Every acceptance row R1–R28 maps to at least one task in
[§ Requirement map](#requirement-map). Write each new test first and see it fail. A row that needs a
VM, an account, public HTTPS, an arm64 host or a tailnet is **NOT RUN** with its blocker when not
run; never passed from a mock, a stand-in, a different lane or reasoning.

**Rules for the implementer** (carry into every task, verbatim in substance):

- Both repositories are **public**: neutral security wording, no exploit narratives, no hostnames,
  addresses or personal details, no secret in any committed file, pull request, issue, log excerpt or
  Notion page. Tokens in tests are generated per run and never printed; scrub reports before commit.
- No tags, releases, publishing, workflow dispatch, issue creation or closure, Notion status edits,
  merges, or production/real-account/tailnet operations. Commit locally; push and open pull requests
  only when the coordinating session says so.
- Do not decide an OPEN owner decision. A task labelled **CONDITIONAL** runs only for the option it
  names, after the owner's answer is recorded in spec.md; the others are marked "not applicable
  (owner chose …)". A new architecture-level question stops the affected task and is reported as
  OPEN with options and blast radii.
- MCP evidence never goes into `docs/release/qualification/` and never changes the 45-task core
  gate, its blockers or the release date (spec Q1).
- Never weaken an assertion; never skip, quarantine or mark a test flaky to get green. No inline
  TODO/FIXME: deferred work becomes a follow-up item for T884.
- Docker work: private networks, no host port beyond `127.0.0.1`, prefix or label everything the run
  creates, remove only what the run created.
- After editing hola docs run `bun run --cwd packages/release docs check`, and `launch claims
  check`, `ledger check`, `decision check` when their inputs are touched; `FORMAT_BASE=$(git
  merge-base HEAD origin/main) bun run format:check` on every commit.

**Lanes**: **[here]** runs in the implementing environment (hermetic, and Docker-gated where a
daemon answers); **[bench]** runs on the owner's test bench through `bin/vm-qualify --phase mcp`
(Proxmox credentials in `.devcontainer/mcp.env`, a VM template, the test CA); **[owner]** needs the
owner's accounts, machine, public HTTPS or hardware.

**Organization**:

| Phase | Outcome | Lane | Rows |
|---|---|---|---|
| 1 | Setup, candidate freeze, reconciliation fixes | here | R1, R2 |
| 2 | Hermetic and cross-repository suites green at the candidate | here | R2, R3, R11, R14, R15 |
| 3 | Every Docker-gated MCP suite green; new Docker rows for protocol versions, retries and bounds | here | R4, R10, R13, R18–R20 |
| 4 | `bin/vm-qualify --phase mcp` exists, is self-tested and dry-runs | here | R5–R23 (harness) |
| 5 | The real-host run on the frozen candidate | bench | R1, R5–R8, R10–R23 |
| 6 | Real clients, public exposure, arm64 | owner | R9, R22, R24 |
| 7 | Owner decisions recorded; conditional work done | here (after owner) | R20, R27 |
| 8 | Docs, claims and the client/exposure matrix tell the truth | here | R25 |
| 9 | Qualification record, traceability, staged release material, gates | here | R26–R28 |

## Format: `[ID] [P?] [Repo] [Lane] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Repo]**: `hola` = try-hola/hola worktree; `apps` = try-hola/apps worktree; paths relative to it
- **[Lane]**: `here`, `bench` or `owner`, as above

---

## Phase 1: Setup, freeze, reconciliation fixes

- [X] T800 [hola] [here] Confirm the base: the branch descends from hola `main` at `28cc9c6` or later (slices 02–06 merged: #736, #743, #764, #769; sweeps #771, #785, #791, #794) and apps `main` at `11514a8` or later (pilot bundles, apps#273). Record both commits in the qualification record header
- [X] T801 [hola] [here] Write `specs/002-mcp-aggregation/qualification/freeze.json` (data-model.md § Slice 07): candidate tag (ask the coordinator which tag the owner names; default the latest `cli-v*` release candidate, `cli-v0.11.0-rc.21` today) and its commit; server and web image digests from that release; the agentgateway pin; `ghcr.io/goauthentik/server:2025.10` and `traefik:v3.5.6` resolved with `docker buildx imagetools inspect`; `ghcr.io/try-hola/omnigraph:0.2.0` and `ghcr.io/try-hola/hindsight:0.3.2` digests and the upstream images their compose files pin; the fixture image digests. A registry the proxy refuses is recorded as unresolved (blocker for T840), never guessed
- [X] T802 [P] [hola] [here] Tests first: a hermetic check that `freeze.json` validates against its shape (every ref is `name@sha256:<64 hex>` or explicitly `unresolved` with a reason) and that the candidate tag matches `cli-v<semver>`
- [X] T803 [P] [hola] [here] Re-sync the vendored pilot fixtures `packages/server/src/__tests__/fixtures/mcp/pilot/{omnigraph,hindsight}` to the published bundles (Hindsight 0.3.0 → 0.3.2, both `minHolaVersion` `0.11.0` → `0.11.0-rc.20`) from apps `main`; update `catalog/pilot-bundles.test.ts` expectations by re-deriving them, not hand-editing; the fixture-sync check must fail before the copy and pass after
- [X] T804 [P] [hola] [here] Compare `APPS_FIXTURE_REF` (`633eb88…`) in `catalog/manifest-agreement.test.ts` with apps `main`'s `schemas/manifest.schema.json`; if the schema changed, re-pin to the apps commit and refresh the vendored copy; record "agrees at <commit>" either way
- [X] T805 [P] [apps] [here] Hindsight's qualification record and README still say an empty bank slot is shown as invalid; since hola#767 it reads `unused` ("Not in use") and is not offered for consent. Correct both on a local apps branch `002-mcp-slice07`, and note in the apps change whether the record's `assessedVersion` (0.3.0) must follow the bundle (0.3.2) under apps' qualification rules (record the rule; do not invent an assessment); run `node bin/validate-qualification.mjs`, `bash bin/validators.selftest.sh`, `npm run format:check`. Do not bump the bundle version, push or merge (merging publishes)

---

## Phase 2: Hermetic and cross-repository suites (R2, R3, R11, R14, R15)

- [X] T810 [hola] [here] At the candidate commit (or `main` if the candidate is `main`'s release), run `bun run lint && bun run typecheck && bun run test && bun run build`; record pass/fail/skip counts per package in the record. A failure is fixed or recorded as a blocker with its cause
- [X] T811 [P] [apps] [here] In apps at `11514a8`+: `npm ci`, `npm run format:check`, `node bin/validate-manifest.mjs` over every bundle, `node bin/validate-catalog.mjs`, `node bin/validate-qualification.mjs`, `node --test bin/*.test.mjs`, every `bash bin/*.selftest.sh` (including `pilot-bundles.selftest.sh`); record results
- [X] T812 [P] [hola] [here] Real/Mock contract coverage (R3): list every MCP service pair (aggregation, gateway, access, tool listing, provider switch) and the suite that runs the same contract against both; run them. A pair without a shared contract suite gets one (tests first), asserting the observable contract in `contracts/mcp-access-service.md` and `contracts/gateway-config.md`
- [X] T813 [P] [hola] [here] R15 hermetic half: confirm coercion refuses `mcp` entries with `..`, `%2e%2e`, `%2f`, a scheme, a query, a fragment, a host-shaped `service`, a non-integer port and an unknown key; and that profile ids, tool names and endpoint ids containing CEL metacharacters (`"`, `'`, `\`, `(`, `)`, `&&`, `||`, newline) are refused by the shared grammar before rendering, and render tests prove no input reaches a CEL expression unescaped. Add only missing cases, tests first
- [X] T814 [P] [hola] [here] R14 hermetic half: extend `auth/mcp-secret-sweep.test.ts` (or add) so the redacted support bundle (`hola doctor --export`), the backup manifest and a deployment export are swept for every MCP secret kind (token plaintext, verifier, upstream credential, Authentik client secret); tests first
- [X] T815 [P] [hola] [here] R11 hermetic half: the adapter decision table covers forged client headers (`x-hola-*`, ext_authz response headers sent by a client, `x-forwarded-for`, `x-forwarded-host`) as inert; add missing rows to `mcp-auth/decide.test.ts`, tests first

---

## Phase 3: Docker lane (R4, R10, R13, R18–R20)

Docker 29.9.3 answers in the design environment; if it does not where this phase runs, every task here is NOT RUN with that blocker.

- [X] T820 [hola] [here] At the candidate commit run `bun run test:integration` and `sudo -E env "PATH=$PATH" bun run test:integration:root`; write `qualification/runs/<date>-docker-<commit>.md` with per-suite pass/fail/skip, Docker and Bun versions, and pulled digests compared with `freeze.json`. A skip is NOT RUN, never PASS
- [X] T821 [P] [hola] [here] #750 item 8 remainder: MCP suites leave anonymous volumes from images that declare `VOLUME`. Tests first: each suite's teardown asserts no volume it created remains (record volume ids from `docker inspect` of its own containers); then remove with `docker rm -v` / `compose down -v` scoped to the suite's prefix
- [X] T822 [P] [hola] [here] #750 item 9: a committed Docker-gated proof of `mcp-init` ownership on real named volumes: run the stack's `mcp-init` against fresh named volumes and assert owner, group and modes (`2750` directories, `0440` files, per-consumer group, Pending 9 layout B); first confirm no existing suite already asserts exactly this, and if one does, record it and close the item instead
- [X] T823 [P] [hola] [here] R10 Docker half: through the real gateway and a fixture upstream, send `initialize` and `tools/list` with `MCP-Protocol-Version` `2025-03-26`, `2025-06-18`, `2025-11-25` and `2026-07-28`; record each answer (status, negotiated version, body shape) in the test output and the record; assert only the documented behavior (FR-047) and that no answer leaks a tool to an unauthorized profile
- [X] T824 [P] [hola] [here] R20/D07-7: the fixture upstream counts invocations per JSON-RPC id; assert exactly one upstream invocation for a `tools/call` under client abort, client timeout, an upstream slower than the idle timeout, and a gateway reload mid-call; tests first (they must fail against a deliberately retrying stub before passing against the real gateway)
- [X] T825 [P] [hola] [here] R20 measurement for Pending 8 and #751 item 3: with default settings (600/min, 120 s idle), open N concurrent slow calls (N = 10, 50, 200) from one credential; record accepted/refused counts, peak open requests at the gateway, gateway and adapter RSS, upstream saturation, and adapter per-request latency at idle and under load. Assert only "no crash; every call ends by the idle timeout"; write the numbers to the record for T858
- [X] T826 [P] [hola] [here] R20 remainder: confirm existing coverage for an oversized upstream message and an invalid upstream message; add a client-cancel row (request aborted mid-call: the gateway closes upstream, no response delivered later). Tests first for any missing case
- [ ] T827 [P] [hola] [here] R5 Docker attempt: run the protected-resource metadata route with an https issuer (Traefik with the test CA in front of Authentik, `mcp-gateway-auth.it.ts` pattern); if the suite needs infrastructure this environment lacks, record NOT RUN here with the reason (R5 then rests on the bench case) *(Open, 2026-12-27: Attempted with a stand-in issuer only; real Authentik over https: NOT RUN here, rests on `mcp-prm-https`.)*

---

## Phase 4: The `mcp` phase of `bin/vm-qualify` (harness for R5–R23)

- [X] T830 [hola] [here] Tests first in `bin/vm-qualify.selftest.sh`: `--phase mcp` is accepted; `all` and `full` do not include it; `--dry-run --phase mcp` lists exactly the case ids in plan.md § The `mcp` phase case list; a missing `PROXMOX_*` or `VM_TEMPLATE_ID` exits 3 with `blockedReason`; a case the run cannot perform is a critical SKIP and the verdict is NOT QUALIFIED; `--keep` leaves the VM running and records teardown `kept`
- [X] T831 [hola] [here] Add `mcp` to `phases[].name` in `specs/011-launch-baseline-qualification/contracts/qualification-report.schema.json`; `bash bin/lib/qualify-report.selftest.sh` validates an `mcp`-phase report
- [X] T832 [hola] [here] Tests first: the harness refuses to write an `mcp`-phase report under `docs/release/qualification/` (default output `logs/vm-qualify-mcp/`), and `bun run --cwd packages/release decision check` reports a problem for any committed report there that carries an `mcp` phase (defense in depth; no other change to the decision engine)
- [X] T833 [hola] [here] Fixture bundles for the VM: `bin/lib/mcp-fixtures/{fixture-a,fixture-b}` (manifest with `accepts: ["mcp@1"]` and one `mcp` entry each; fixture A no auth with tool names colliding with B's; fixture B bearer with a generated `secretEnv`), built from `packages/server/src/__tests__/fixtures/mcp/upstream/server.mjs` on a digest-pinned Node image; a helper that starts a throwaway TLS `registry:2` on the VM, pushes them with `oras`, and points a custom catalog source at it (policy `optional`, docs/extending.md § Signatures). Selftest with a stubbed `ssh`
- [X] T834 [hola] [here] Client runner for the VM: `bin/lib/mcp-client.mjs` (raw JSON-RPC over Streamable HTTP with both header forms and an OAuth harness reusing `specs/002-mcp-aggregation/poc/auth/client`), plus SDK v1 and v2 runs installed at the PoC's pinned versions in a temp directory on the VM; never prints a credential (reads from a `0600` file)
- [X] T835 [hola] [here] Implement the stack and data-plane cases in `bin/vm-qualify` (`run_mcp_phase`) with helpers in `bin/lib/mcp-qualify.sh`: `mcp-freeze-check`, `mcp-stack-up`, `mcp-switch-on`, `mcp-prm-https`, `mcp-unauth-401`, `mcp-install-fixtures`, `mcp-install-pilot`, `mcp-two-installs`, `mcp-token-flow`, `mcp-oauth-pkce`, `mcp-namespacing`, `mcp-protocol-versions`
- [X] T836 [hola] [here] Implement the security cases: `mcp-auth-negatives`, `mcp-revocation-10s` (timed on an open connection with a cached list; per-kind timings in `detail`), `mcp-no-passthrough` (upstream header and request counters), `mcp-redaction` (known values from the run's own secrets, grep over logs of server, gateway, adapter and Traefik, the rendered config, `hola doctor --export`, an export and a backup archive), `mcp-malicious-input` (fixture bundles with bad `mcp` blocks on the throwaway source; upstream redirect; foreign Host; browser Origin; a DNS-rebinding Host; CEL metacharacters)
- [X] T837 [hola] [here] Implement the isolation, lifecycle and fault cases: `mcp-reach-negatives` (probe container in the app's network namespace, by name and by address, as `isolation-peer` does), `mcp-isolation-roundtrip`, `mcp-consent-upgrade`, `mcp-restore-nonresurrection`, `mcp-lifecycle`, `mcp-reload-failure`, `mcp-dependency-faults`, `mcp-bounds`, `mcp-ordinary-apps`, `mcp-private-exposure` (records the source address Traefik and the gateway see), `mcp-pilot-scope`, `mcp-teardown`
- [X] T838 [hola] [here] `bash bin/vm-qualify.selftest.sh`, `bash bin/lib/qualify-report.selftest.sh`, `shellcheck` on changed scripts, and `bin/vm-qualify --candidate <tag> --phase mcp --dry-run` pass here; record output
- [X] T839 [P] [hola] [here] Document the phase in `docs/MCP_VM_TESTING.md` § Release qualification (selection, prerequisites, case list, output location, why its report is never committed under `docs/release/qualification/`) and in `docs/release/README.md`'s harness table; `docs check` exits 0

---

## Phase 5: Real-host run on the test bench (R1, R5–R8, R10–R23)

Exact commands: [quickstart.md § Slice 07](./quickstart.md#slice-07) step 5. A missing prerequisite exits 3 (blocked) and every row stays NOT RUN.

- [X] T840 [hola] [bench] On the owner's test bench, at this branch: re-resolve every digest in `freeze.json` (a moved digest stops the run and is reported), then `bin/vm-qualify --candidate <frozen tag> --phase mcp --keep-on-fail`; keep `logs/vm-qualify-mcp/` *(2026-12-30: passed. rc.23, harness `d9170eb`: QUALIFIED, 29 of 29; `mcp-freeze-check` confirmed the running platform images are the frozen ones. [Run record](./qualification/runs/real-host-rc23-d9170eb.md).)*
- [X] T841 [hola] [bench] Scrub and commit the report as `specs/002-mcp-aggregation/qualification/runs/<YYYY-MM-DD>-<candidate>-mcp-<verdict>.json` with the per-case logs summarized (no raw logs with addresses or hostnames); confirm `decision check` output is unchanged by the commit *(2026-12-30: done. [Report](./qualification/runs/2026-12-30-cli-v0.11.0-rc.23-mcp-QUALIFIED.json) and [run record](./qualification/runs/real-host-rc23-d9170eb.md).)*
- [ ] T842 [hola] [bench] R16: record `mcp-reach-negatives` per probe (name and address) as Pending 14's evidence; any reach that should be refused is a blocker and returns Pending 14 to the owner with the case *(Open, 2026-12-30: written up per probe in the record's [Pending 14 evidence](./qualification/mcp-qualification.md#pending-14-evidence-t842-t843-t864); no reach that should be refused. Not met: the rc.23 run probed the adapter and the control plane by name only and fixture-b by address only, and the report keeps no per-probe output. Needs the address probes added to `mcp-reach-negatives` and one more bench run of `--phase mcp`.)*
- [X] T843 [hola] [bench] R16 / #739: record `mcp-isolation-roundtrip` (refused in `legacy`, restored in `enforce`, negatives re-run) and draft the #739 evidence comment for T883 *(2026-12-30: done. rc.23 run, `mcp-isolation-roundtrip` PASS; per step in the record's [Pending 14 evidence](./qualification/mcp-qualification.md#pending-14-evidence-t842-t843-t864), and the #739 draft rewritten. The negatives re-run carries T842's probe set.)*
- [ ] T844 [P] [hola] [bench] R12: a table of revocation timings per kind (token revoke, rotate, grant revoke, unbind, profile delete, Authentik token deletion) against the 10 s bound *(Open, 2026-12-30: token revoke, grant revoke, profile delete and unbind timings are in the run record, all under 10 s; rotate and the Authentik deletion time were not recorded.)*
- [ ] T845 [P] [hola] [bench] R20: the bench numbers for Pending 8 (same shape as T825) and the exactly-once result *(Open, 2026-12-30: the Pending 8 numbers are in the run record; `mcp-bounds` passed its single-invocation checks.)*
- [ ] T846 [P] [hola] [bench] R23: the pilot rows on a real host (Omnigraph actor confinement, Hindsight bank scope, fresh-install direct `/mcp` closed, upgraded install from Omnigraph 0.1.1 / Hindsight 0.2.1 keeps direct; slice 06 P9–P11, P13) — the rows slice 06 left NOT RUN *(Open, 2026-12-30: `mcp-pilot-scope` passed; slice 06's rows are not yet marked from it.)*
- [ ] T847 [P] [hola] [bench] R22: record the source address seen for a private-source client and for a client routed through Docker's userland proxy (#750 item 5). If a public client can appear private on a supported layout, raise Pending 16 to the owner with the case and stop any claim about private exposure *(Open, 2026-12-30: the private-source half passed; the committed report redacts the source address and no userland-proxy client was tried.)*
- [X] T848 [hola] [bench] Triage every FAIL and critical SKIP into the record as a blocker with the case, the observed result and the suspected component; each becomes a follow-up item for T884 (no fix in this task) *(2026-12-30: the qualified run has no FAIL or SKIP to triage.)*

---

## Phase 6: Owner-gated rows (R9, R22 public half, R24)

Each row is RUN with the client's version and the observed result, or NOT RUN with its blocker. Steps: [quickstart.md § Slice 07](./quickstart.md#slice-07) step 6.

- [ ] T850 [hola] [owner] Claude Code, pre-registered OAuth, private exposure, test CA trusted (`NODE_EXTRA_CA_CERTS`): `claude mcp add --transport http hola https://<mcp-domain>/mcp --client-id <client id> --callback-port 33418`; list and call one tool per app; record `claude --version`, the callback host it used (`127.0.0.1` or `localhost`), and, if the owner enables an Authentik MFA stage for the test user, the same with MFA
- [ ] T851 [hola] [owner] Claude Code, header fallback: `claude mcp add --transport http hola-token https://<mcp-domain>/mcp --header "X-API-Key: <token>"` (token from `hola mcp token create … --token-file`); list, call; `hola mcp token revoke`; the next call fails within 10 s
- [ ] T852 [hola] [owner] Claude Desktop / claude.ai custom connector (needs public HTTPS for MCP and Authentik in an isolated, authorized environment, and an account): whether a client id can be entered, the callback used, header support; result or NOT RUN
- [ ] T853 [hola] [owner] Claude API MCP connector with `authorization_token` = (a) an Authentik access token, (b) a `hola_mcp_` token; result or NOT RUN
- [ ] T854 [hola] [owner] ChatGPT connector / developer mode (public HTTPS, account); expected to fail without DCR; record the observed result or NOT RUN
- [ ] T855 [P] [hola] [owner] Cursor and VS Code (OAuth where offered, else header token), private exposure; version and result per client or NOT RUN
- [ ] T856 [hola] [owner] Public exposure in an isolated, authorized environment: `hola mcp exposure public --accept-public-exposure`; `/mcp` 401 without credential from a public source, PRM correct, a token client works, then back to `private`; result or NOT RUN. Tailscale: recorded NOT RUN and unsupported (no test)
- [ ] T857 [hola] [owner] R24 arm64: on an arm64 host run `specs/002-mcp-aggregation/poc/gateway/run.sh` and, if Docker is available there, `bun run test:integration:root -- mcp-gateway`; record, or NOT RUN. Omnigraph's amd64-only image is recorded as a limit either way

---

## Phase 7: Owner decisions and conditional work (R20, R27)

- [ ] T858 [hola] [here] Pending 8 evidence: combine T825 and T845 into one table in the record (what option (A) allows in practice) for the owner *(Open, 2026-12-27: The T825 half is in the record; T845 has not run.)*
- [X] T859 [hola] [here] **CONDITIONAL: Pending 8 (B).** Tests first: route emission adds a Traefik `inFlightReq` middleware to the MCP route sized by `HOLA_MCP_MAX_IN_FLIGHT` (validated like the other MCP settings; blank means default); status reports the bound (`concurrencyBound` gains a value, shared type, API, SDK, CLI `hola mcp status`, web Settings → MCP); a Docker-gated row in `mcp-route-isolation.it.ts` shows request N+1 refused while N are open. Implement in `routing.ts`, `mcp/settings.ts`, `packages/compose/docker-compose.yml`, `packages/shared/src/index.ts`, `mcp/gateway.ts` status
- [X] T860 [hola] [here] Docs for Pending 8's outcome: (A) the bound and its measured consequence as a stated limit; (B) the new setting; (C) the release block recorded in the record and in Pending 15's input
- [ ] T861 [hola] [here] Record today's FR-057 behavior (bootstrap token for one operation; authorization independent of deletion; cleanup queue persisted) in the record, with T844's deletion timing *(Open, 2026-12-27: Behavior is in the record; T844 timing has not run.)*
- [X] T862 [hola] [here] **CONDITIONAL: Pending 13 (a).** Name the operation and the credential it uses in `docs/security/threat-model.md` and `docs/OPERATIONS.md` § MCP gateway settings; #747 evidence draft for T883 (item 1 shipped; item 2 open by decision)
- [ ] T863 [hola] [here] **CONDITIONAL: Pending 13 (b) or (c).** (b): record the release block and draft the FR-057 amendment the owner asked for; no code. (c): tests first, then without a bootstrap token Hola skips deletion and status names the reason (`mcp/oauth-cleanup.ts`, `provisioner.ts`, status), docs updated *(Not applicable: the owner chose Pending 13 (a).)*
- [ ] T864 [hola] [here] **CONDITIONAL: Pending 14 (a), and only after T842/T843 pass.** State the channel width in `docs/security/threat-model.md` and `docs/mcp-clients.md` (the gateway's network identity can reach co-resident services on the app's network; configuration confines it to the consented endpoint); draft the #661 closure evidence and the proposed edit to core ledger task 01's blocker for the owner (no ledger edit without approval); #740 keeps its reopen trigger *(Open, 2026-12-30: blocked on T842 (the address probes); T843 is met. Done pending that: the width is stated in both docs (`mcp-clients.md` gains a section; the threat model says which real-host checks ran), the #661 draft and the proposed ledger edit cite the rc.23 run, and #740's reopen trigger is in the record. Tick after T842 passes and the #661 draft names that run.)*
- [ ] T865 [hola] [here] **CONDITIONAL: Pending 14 (b).** Stop: record in plan.md that the MCP release moves by at least one slice and draft the ADR 0008 change proposal (per-deployment network or sidecar) with its blast radius; Pending 15 can then only be (B) or (C) *(Not applicable: the owner chose Pending 14 (a).)*
- [X] T866 [hola] [here] Prepare the owner brief (one page, in the record): Pending 8, 13, 14, 15 (and 16 if raised) with options, blast radii, the measured evidence and the recommendation; hand it to the coordinating session (no Notion edits). When answered, record each answer in spec.md § Clarifications (a new dated session), strike the Pending entry with the decision, and mark the non-chosen CONDITIONAL tasks not applicable

---

## Phase 8: Docs, claims, matrix (R25)

- [X] T870 [hola] [here] Correct launch claims now (wrong today, D07-8): HC-027 ("a draft with no implementation" → implemented, off by default, not a supported feature) and HC-026 (an app's own `/mcp` is routed like any other endpoint, except that a fresh install of Omnigraph 0.2.0 or Hindsight 0.3.2 closes it by default); edit `docs/launch/claims.json` and the cited source sections (`README.md` § What Hola does, `docs/extending.md` § MCP: what exists and what does not), regenerate `docs/launch/CLAIMS.md`; `launch claims check` exits 0
- [X] T871 [P] [hola] [here] #812: tests first in `packages/web/src/__tests__/pages/McpSettings.test.tsx`; add one note near the Targets card: some apps turn MCP on with their own setting, found on the app's Configuration tab, with a link to the installed apps list. No server change. Reference #812 in the commit, do not close it
- [X] T872 [hola] [here] Docs set review against the shipped behavior (keep "not shipped" headings until T886): `docs/mcp-clients.md`, `docs/OPERATIONS.md` § MCP, `docs/operator-handbook.md` § MCP, `docs/security/threat-model.md`, `docs/extending.md`. Each covers install (host gate) / enable / disable, profiles, credential issue / revoke / rotate, supported protocol versions as measured (T823), upgrade / rollback / restore semantics, and the limits: per-user bindings only (#760), no per-tool-call audit (#762), handshake fan-out, Tailscale unsupported, arm64 and Omnigraph amd64-only, Hindsight token reach, the token-deletion credential, the concurrency bound, the channel width
- [X] T873 [hola] [here] The supported-client and exposure matrix in `docs/mcp-clients.md`, generated from the record: a client or exposure is "tested" only with a PASS row (version and date); every other row says "not tested"; no row claims hosted clients without T852–T856 PASS
- [X] T874 [P] [hola] [here] `docs/MCP_VM_TESTING.md` and `docs/release/README.md` cross-check with T839; `bun run --cwd packages/release docs check` exits 0
- [X] T875 [hola] [here] CHANGELOG: one entry for this slice's user-visible changes (harness phase, claims wording, the #812 note, and any conditional change), in the repository's changelog style

---

## Phase 9: Record, traceability, release material, gates (R26–R28)

- [X] T880 [hola] [here] Write `specs/002-mcp-aggregation/qualification/mcp-qualification.md` (data-model.md § Slice 07): header (commits, candidate, freeze), per-lane run summaries with commands and environments, the R1–R28 table with result and evidence link, M01–M10 status, the FR-001–FR-061 / SC-001–SC-018 trace (each row: evidence or NOT RUN with blocker), the client and exposure matrices, known limits, sanitized log excerpts, and every NOT RUN row with its blocker
- [X] T881 [hola] [here] spec.md § Requirement Traceability: "Slice 07 coverage" table (only rows whose named test or case passed); plan.md "Slice 07 R-row → test map"; mark this file's tasks; update plan.md § Gates M01–M10 statuses from the record
- [X] T882 [P] [hola] [here] ADR status check: ADR 0004 §14 and ADR 0008's `mcp` row are Accepted (2026-12-17); add a dated note only if the record changes what they state (for example Pending 14 (b)); any status change is proposed to the owner, not made
- [X] T883 [hola] [here] Evidence drafts in the record (not posted unless the coordinating session says so; nothing closed): #145 (feature status and the release decision), #661 (acceptance met or not, with T842/T843), #739 (round trip), #747 (item 1 shipped, item 2 per Pending 13), #750 (per item: done, run, or open), #751 (items 1, 2, 5 open; item 3 measured; comment items done), #763 (shipped in `28eef05`; closure recommendation)
- [X] T884 [hola] [here] Follow-up items: for each deferral or FAIL from T848, a duplicate search with `gh api "search/issues?q=repo:try-hola/hola+is:issue+<terms>"` (open and closed) and a drafted issue or comment with neutral wording and its row; filed only if the coordinating session says so. Already tracked, do not refile: #760, #761, #762, #812, #813, #740, #635
- [ ] T885 [hola] [here] Staged release material, private and conditional, in `specs/002-mcp-aggregation/qualification/staged/`: release-note lines for each Pending 15 outcome, a demo script (private exposure, two pilot apps, one real client that passed), and the "agents and MCP" article section; every claim registered; `bun run --cwd packages/release launch drafts ../../specs/002-mcp-aggregation/qualification/staged` exits 0. Nothing published *(Open, 2026-12-27: Drafts for the chosen outcome (B) only, kept outside the repository: `launch drafts` refuses a directory inside it. No client has passed, so the demo script is not performable.)*
- [ ] T886 [hola] [here] **CONDITIONAL: Pending 15 (A).** Flip docs and claims to "optional beta" for exactly the qualified scope: headings, HC-027 → a beta capability plus limit claims, HC-097's cut narrowed to what stays unqualified, `docs/release/public-beta/RELEASE_NOTES.md` MCP line (released after the core release, separate notes), and the docs-check MCP rule (`packages/release` docs check, tests first) changed from "never shipped" to "beta, scoped"; `docs check`, `launch claims check` exit 0 *(Not applicable: the owner chose Pending 15 (B).)*
- [ ] T887 [hola] [here] **CONDITIONAL: Pending 15 (A).** #813's panel: replace the host-gate line on Settings → MCP with an "Enable MCP on this host" panel showing the exact commands with the real install directory and a copy button (edit `.env`: `HOLA_MCP_ENABLED=true`, `mcp` added to `COMPOSE_PROFILES`; `hola update`; `hola mcp enable`), a status refresh, and a sentence on what the beta covers; no server-side change to its own stack; tests first. The one-step CLI stays on #813 *(Not applicable: the owner chose Pending 15 (B).)*
- [X] T888 [hola] [here] Record the release decision in the record and spec.md: (A) release ordering (core release first; MCP notes after; no change to the core gate or date); (B) docs keep accurate "not shipped" wording and the record is kept for a later promotion; (C) docs state the code exists and is unsupported. No tag, publish or announcement under any outcome
- [X] T889 [hola] [here] Final gates: `bun run lint`, `bun run typecheck`, `bun run test`, `FORMAT_BASE=$(git merge-base HEAD origin/main) bun run format:check`; `docs check`, `launch claims check`, `ledger check`, `decision check` exit 0; the decision report's unmet conditions are identical to `main`'s (MCP work changed no core gate)
- [X] T890 [hola] [here] Merge-gate checklist (plan.md § Merge gates (slice 07)) recorded in the pull request description draft; push and open the pull request only when the coordinating session says so

---

## Requirement map

| Row | Requirement | Tasks |
|---|---|---|
| R1 | M01, M10 | T800–T802, T840 |
| R2 | SC-011; FR-001–004 | T803, T804, T805, T810, T811 |
| R3 | Fixed decision 12 | T812 |
| R4 | M03, M05, M07; SC-012–SC-018 | T820–T822 |
| R5 | FR-056; PoC gate 7 | T827, T835, T840 |
| R6 | M04; SC-001 | T835, T840 |
| R7 | M04; SC-001, SC-002; FR-010–011, FR-055 | T833, T835, T840 |
| R8 | M05; SC-009 (harness), SC-010 | T834, T835, T840 |
| R9 | M05, M09; SC-009 | T850–T855 |
| R10 | FR-047; SC-017 | T823, T835, T840 |
| R11 | M05; SC-004, SC-014 | T815, T836, T840 |
| R12 | M05; SC-013; FR-057 | T836, T844 |
| R13 | M06; SC-005; FR-027, FR-053 | T820, T836, T840 |
| R14 | M06; FR-029, FR-031, FR-038 | T814, T836, T840 |
| R15 | M09; FR-002–004, FR-027 | T813, T836, T840 |
| R16 | M03; SC-012, SC-016, SC-018; FR-044–046, FR-059–061 | T837, T842, T843 |
| R17 | M02, M08; FR-014, FR-048 | T837, T840 |
| R18 | M07; SC-003, SC-006, SC-007, SC-015 | T820, T837, T840 |
| R19 | M07; SC-014; FR-032, FR-037 | T820, T837, T840 |
| R20 | M09; Pending 8; #751 item 3 | T824–T826, T837, T845, T858–T860 |
| R21 | M03; SC-008; FR-044 | T837, T840 |
| R22 | M09; #750 item 5 | T837, T847, T856 |
| R23 | M06; FR-009, FR-027 | T837, T846 |
| R24 | M01; PoC gate 1 | T857 |
| R25 | M10; FR-043 | T839, T870–T875, T886, T887 |
| R26 | M10 | T841, T848, T880, T881 |
| R27 | M10; Pending 8, 13–16 | T858–T866, T885, T888 |
| R28 | M10 | T882–T884, T889, T890 |
| Harness for R5–R23 (bench lane) | spec Q1, Q2; D07-1, D07-2 | T830–T839 |
| hola#750 items 1–9 | slice 07 inputs | 1: T827/T835; 2: T835; 3: T850; 4: T858; 5: T847; 6–8: done (recorded by T883), 8 remainder T821; 9: T822 |
| hola#739 | real-host round trip | T843 |
| hola#747 | Pending 13 | T861–T863 |
| hola#661, #740 | Pending 14 | T842, T864, T865 |
| hola#762, #760, #761 | stated limits | T872 |
| hola#812, #813 | Settings → MCP | T871; T887 (conditional) |

## Dependencies & execution order

- Phase 1 first (T801 needs the owner's candidate tag; until named, use the latest release candidate
  and re-freeze if the owner names another).
- Phases 2, 3 and 4 run in parallel after Phase 1. Phase 5 needs Phase 4 complete and T801.
- Phase 6 is independent of Phases 2–5 except T850–T851 (need a running VM with private exposure:
  a `bin/vm-qualify --phase mcp --keep` run) and T873 (needs Phase 6).
- Phase 7's T858, T861 run when their inputs exist; T866 goes to the owner when Phases 3 and 5 have
  results; the CONDITIONAL tasks wait for the answers.
- Phase 8's T870, T871, T872 can start at once; T873 needs Phase 6. Phase 9's T880 needs Phases 2–6;
  T886–T888 need Pending 15; T889–T890 last.

## Implementation strategy

Hermetic and Docker first (Phases 1–3), because they are fast and already catch most regressions;
then the harness (Phase 4) so the owner's bench run is one command; then the owner's runs (Phases
5–6) and the decision brief (T866). If the bench is unavailable, the record says so: M09 stays NOT
RUN, and Pending 15 can only be (B) or (C).

**Counts**: 73 tasks, T800–T805, T810–T815, T820–T827, T830–T839, T840–T848, T850–T866, T870–T875,
T880–T890 (T806–T809, T816–T819, T828–T829, T849, T867–T869, T876–T879 unused). By lane: here 56,
bench 9, owner 8. CONDITIONAL: 7 (T859, T862, T863, T864, T865, T886, T887). By repository: hola 71,
apps 2 (T805, T811).
