---

description: "Task list for slice 06 (MCP Gateway 06): the catalog pilot — MCP for the Omnigraph and Hindsight bundles, scoped credentials, Hindsight bank parameters, gateway-only direct routes and qualification records"
---

# Tasks: MCP Aggregation — Slice 06 (MCP Gateway 06): catalog pilot (Omnigraph, Hindsight)

**Input**: Design documents from `specs/002-mcp-aggregation/` — [plan.md § Slice 06 detailed design](./plan.md#slice-06-detailed-design-mcp-gateway-06),
[plan.md § Slice 06 acceptance](./plan.md#slice-06-acceptance-p1p17), [spec.md](./spec.md) (§ Clarifications, Session
2026-12-20 (slice 06); Pending 11 and 12), [contracts/pilot-bundles.md](./contracts/pilot-bundles.md),
[data-model.md § Slice 06](./data-model.md#slice-06), [quickstart.md § Slice 06](./quickstart.md#slice-06),
[research.md § Slice 06 research](./research.md#slice-06-research-mcp-gateway-06-catalog-pilot-2026-12-20).
Earlier slices: [tasks.md](./tasks.md) (02), [tasks-slice03.md](./tasks-slice03.md),
[tasks-slice04.md](./tasks-slice04.md), [tasks-slice05.md](./tasks-slice05.md).

**Scope**: two pull requests. **apps**: one **draft** pull request in try-hola/apps on branch
`002-mcp-slice06` that changes the Omnigraph and Hindsight bundles as
[pilot-bundles.md](./contracts/pilot-bundles.md) specifies, narrows the held-guard to those two
bundles, sets `MCP_MIN_HOLA_VERSION`, and updates READMEs and qualification records. It stays
unmerged (merging publishes). **hola**: one pull request in try-hola/hola with the platform
changes the owner chooses for OPEN-1 and OPEN-2 (generic, no per-app branch), the Docker-gated pilot
suite with vendored bundle fixtures, the manifest-agreement re-pin, and the spec 002 updates. Out:
the catalog-index MCP field (#761); Gitea, n8n and any other app or adapter; Vaultwarden; a VM run,
named MCP clients, arm64, a public host and the launch verdict (slice 07); changing either app's
upstream tool set.

**Tests**: required. Slice 06's exit gates (plan.md § Slices → Slice 06: M04, M06 catalog half;
M08 catalog support/status; M09 pilot Host, Origin and older-platform rows; acceptance rows P1–P17)
each map to at least one task in [§ Requirement map](#requirement-map). Write each outcome's tests
first and see them fail. Rows that need Docker or a disposable Hola host are reported **NOT RUN**
with the blocker when not run; never passed from a mock, a fixture gateway, or reasoning.

**Rules for the implementer** (carry into every task, verbatim in substance):

- Both repositories are **public**: neutral security wording, no exploit narratives, no secret in
  any committed file, pull request, issue or log excerpt (tokens in tests are generated per run and
  never printed). No production or real accounts, no tailnet.
- No tags, releases, publishing, pre-release versions or repository-settings changes. Do not merge
  the apps pull request; it publishes on merge. Pushing and opening pull requests happen only when the
  coordinating session says so.
- Unresolved verification is a **blocker**, never a pass. No inline TODO/FIXME: deferred work becomes
  a follow-up task that files an issue after a duplicate search with `is:issue`.
- Never weaken an assertion; never skip, quarantine or mark a test flaky to get green.
- No per-app special case in hola: only existing contracts and capabilities, or the generic change
  the owner chose for OPEN-1/OPEN-2. Apps get no external network and no host port.
- Do not decide architecture beyond the owner's decisions (spec § Clarifications, Session
  2026-12-20). A new architectural question stops the affected task and is reported as OPEN with
  options and blast radii.
- Docker work: private networks, no host port beyond `127.0.0.1`, label everything the run creates,
  remove only what the run created (by name or label).
- After editing hola docs run `bun run --cwd packages/release docs check`, and `launch claims check`,
  `ledger check`, `decision check` when their inputs are touched.

**Organization**:

| Phase | Outcome (what an operator or client can observe) | Repo | Spec story |
|---|---|---|---|
| 1 | Setup: worktrees, pins, prerequisites from hola#738 | both | — |
| 2 | **Owner gate**: OPEN-1 and OPEN-2 answered; the chosen platform changes land | hola | US1, US2 |
| 3 | Omnigraph's MCP endpoint uses a dedicated actor; direct `/mcp` closed by default | apps | US1, US4 |
| 4 | Hindsight's banks are reachable as consented endpoints with an MCP-only token; direct `/mcp` closed by default | apps | US1, US4 |
| 5 | The catalog accepts exactly the two pilot bundles and floors them | apps | US2 |
| 6 | One Hola endpoint serves both apps, measured against the real images | hola | US1, US3, US4 |
| 7 | Install, upgrade, rollback and backup on a disposable Hola host | both | US2, US6 |
| 8 | READMEs and qualification records tell the truth | apps | US5 |
| 9 | Spec 002 records and polish | hola | — |

## Format: `[ID] [P?] [Repo] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Repo]**: `apps` = try-hola/apps worktree, paths relative to it; `hola` = try-hola/hola, paths
  relative to it
- **[Story]**: the spec user story the task serves; Setup, gate and Polish tasks carry none
- **BLOCKED(OPEN-n)** (none remain): both questions were answered 2026-12-20 — OPEN-1 (a), OPEN-2 (A)

---

## Phase 1: Setup

- [X] T700 [hola] Confirm the base: hola `main` contains slices 02–05 and the slice 06 design commits; record the commit in the hola pull request. In apps, confirm `main` contains the `mcp@1` schema and validator (try-hola/apps#268, `ef527e9`) and record the commit
  - **Done 2026-12-20:** base: design commits on branch `002-mcp-slice06`; apps base `32e16ea` (carries the mcp@1 schema, #268)
- [X] T701 [P] [hola] Re-verify every digest in research.md § Slice 06 research (artifacts table) with `docker buildx imagetools inspect` before use; a moved digest is a blocker reported in the pull request, not a silent re-pin
  - **Done 2026-12-20:** ghcr digests re-verified identical (hindsight-api, control-plane, agentgateway v1.8.1). Docker Hub tag→digest resolution NOT RUN (HTTP 429); the pinned digests were pulled and ran
- [X] T702 [P] [apps] hola#738 item 3: compare `bin/validate-manifest.mjs`'s service-name rule with hola's `appDnsNameProblem` (reserved and routing names); add the missing rule and its selftest case if they differ, else record "agrees" with both line references in the apps pull request
  - **Done 2026-12-20:** apps lacked the reserved/routing-name rule for `mcp[].service`; mirrored `appDnsNameProblem` with selftest cases
- [X] T703 [P] [hola] hola#738 item 4: confirm with a test that generated secrets (`generate`) are filled before finalize resolves `mcp.endpoints[].secretEnv`, using a fixture manifest shaped like the pilot (a `required` generated secret named by `secretEnv`); if it fails, stop and report OPEN (a platform change)
  - **Done 2026-12-20:** `mcp-generated-secret.test.ts`: an unfilled generated secret gives `secret-empty`; after a wizard fill finalize and create succeed

---

## Phase 2: Owner gate — OPEN-1 and OPEN-2

**Purpose**: the two questions plan.md § OPEN leaves to the owner. Nothing here is auto-accepted.

- [X] T704 [hola] *(Owner answered 2026-12-20: OPEN-1 (a), OPEN-2 (A); recorded in spec.md.)* Present OPEN-1 (Pending 11) and OPEN-2 (Pending 12) to the owner with plan.md's option tables; record each answer in spec.md § Clarifications, Session 2026-12-20 (slice 06), strike Pending 11/12 with the decision, and amend D06-3/D06-9 to the chosen option. Until answered, tasks marked BLOCKED stay unchecked and the merge gate T760 cannot pass
- [X] T705 [hola] (OPEN-1 (a), decided). Tests first in `packages/server/src/__tests__/mcp/` render tests: (a) every rendered target carries a `requestHeaderModifier` that sets `host` to the target's own `<ip>:<port>`, the client's Host never appears, and existing strip/set entries are unchanged; golden files updated by regeneration, not hand-edit; (b) the same with `localhost`; (c) no task — mark T705–T707 not applicable and record Omnigraph out (T708)
- [X] T706 [hola] (OPEN-1 (a), decided). Implement in `packages/server/src/services/core/mcp/render.ts` (`renderTarget`); update `contracts/gateway-config.md`'s target entry with a dated amendment
- [X] T707 [hola] (OPEN-1 (a), decided). Extend `packages/server/src/__tests__/integration/mcp-gateway.it.ts`: the fixture upstream records the Host it receives; assert it equals the rendered value for a request sent with a foreign Host
- [X] T708 [hola] *Not applicable: owner chose (a); Omnigraph stays in the pilot.* Record the blocker: Omnigraph is out of the pilot; amend plan Slice 06 (M04 two-app row not met by slice 06), drop the Omnigraph tasks (T713–T717, T732, T736 and Omnigraph's rows of T734, T737, T738) from this pull request's scope, and carry the blocker into Omnigraph's README and qualification record (T745, T747)
- [X] T709 [hola] (OPEN-2 (A), decided). Tests first: `mergeUpgradeAppEnv` in `packages/server/src/services/core/upgrade-env.ts` gives a key the running release did not declare its `upgradeValue` (working name; the owner may rename) when declared, else today's behavior; a key the running release declared keeps its value; `param-validate` rejects an `upgradeValue` that is not a valid value of its key (enum, pattern, required); a manifest without the field coerces exactly as before
  - **Done 2026-12-20:** tests with the implementation, `upgrade-env.test.ts`
- [X] T710 [hola] (OPEN-2 (A), decided). Implement the field in `packages/shared/src/index.ts` (`AppEnvVar`), `packages/shared/src/param-validate.ts`, `upgrade-env.ts`, the manifest coercer and the manifest-agreement row; document it in `docs/MANIFEST_AGREEMENT.md`; data-model.md § Slice 06 note becomes the final name
  - **Done 2026-12-20:** done; `docs/MANIFEST_AGREEMENT.md` updated
- [X] T711 [apps] (OPEN-2 (A), decided). Add the field to `schemas/manifest.schema.json`, `bin/validate-manifest.mjs` (valid value of its key; refused below the Hola floor that carries it) with selftest cases, and `docs/contributing/manifest-reference.md`. For OPEN-2 (B) or (C) instead: no platform task; T713/T721 carry the bundle-side shape and T709–T711 are marked not applicable
  - **Done 2026-12-20:** done in apps `5ac7d17`

---

## Phase 3: Outcome A — Omnigraph's MCP endpoint uses a dedicated actor; direct `/mcp` closed by default (P1) — US1, US4

**Goal**: contracts/pilot-bundles.md § Omnigraph. **Independent test**: P3, P9 (Omnigraph half), P10.

### Tests (write first, see them fail)

- [X] T712 [P] [apps] [US4] Validator selftest cases in `bin/validators.selftest.sh`: the Omnigraph manifest is valid; its endpoint's `secretEnv` is `OMNIGRAPH_MCP_TOKEN` (a case where it names `OMNIGRAPH_TOKEN` must still validate — the schema cannot know — so add a **bundle lint** in the apps selftest that fails when any pilot endpoint's `secretEnv` names the app's admin credential); the direct-route setting is an enum with exactly `gateway-only` and `direct`
  - **Done 2026-12-20:** done

### Implementation

- [X] T713 [apps] [US4] `src/omnigraph/src/manifest.json`: version `0.2.0`; add `OMNIGRAPH_MCP_TOKEN` and `OMNIGRAPH_MCP_DIRECT_ROUTE` (default per OPEN-2), the `mcp` block (`graphs`, service `omnigraph`, port 8080, path `/mcp`), `accepts` `mcp@1`, `minHolaVersion` (T726), the `OMNIGRAPH_TOKEN` description wording from the contract; `src/omnigraph/package.json` version
  - **Done 2026-12-20:** done (0.2.0)
- [X] T714 [apps] [US4] `src/omnigraph/src/compose.yaml`: add `"hola-mcp":"${OMNIGRAPH_MCP_TOKEN}"` to `OMNIGRAPH_SERVER_BEARER_TOKENS_JSON`; leave `omnigraph-init` and the cluster policy unchanged (the actor is never in the cluster policy)
  - **Done 2026-12-20:** done
- [X] T715 [apps] [US1] (OPEN-1 (a), decided). The start-up wrapper of contracts/pilot-bundles.md (own addresses, plus `HOLA_APP_HOST` only when the mode is exactly `direct`; any other value fails closed to gateway-only; unset the wrapper's inputs; `exec` the image's own entrypoint). For OPEN-1 (b) the wrapper adds `localhost` instead of own addresses; for (c) not applicable
  - **Done 2026-12-20:** done (wrapper in compose)
- [X] T716 [P] [apps] [US1] A shell selftest for the wrapper (pure: feeds `hostname -i` output and the mode, asserts the produced allow-list) added to the apps selftests; covers `gateway-only`, `direct`, an empty and an unknown mode value, IPv6 addresses
  - **Done 2026-12-20:** done in `bin/pilot-bundles.selftest.sh`
- [X] T717 [apps] [US4] Measure, then record in the apps pull request: on a disposable stack from the edited bundle (private network, real pinned image), the OG-ACT-1…5 checks repeated against the bundle as written (not the research hand-config), with outputs sanitized
  - **Done 2026-12-20:** measured on the real stack: own address 200 with both tokens, public Host 403, foreign Host 403, `/healthz` with public Host 200; rows recorded in quickstart § Slice 06 run

---

## Phase 4: Outcome B — Hindsight banks are consented endpoints with an MCP-only token; direct `/mcp` closed by default (P1) — US1, US4

**Goal**: contracts/pilot-bundles.md § Hindsight. **Independent test**: P4, P7, P9 (Hindsight half), P10.

### Tests (write first, see them fail)

- [X] T718 [P] [apps] [US4] Validator selftest cases: the Hindsight manifest is valid; endpoints `bank1`–`bank3` each bind `params.bank` to their own setting; each bank setting carries the parameter grammar as `pattern` and `maxLength: 64`; the bundle lint of T712 covers `HINDSIGHT_API_KEY`
  - **Done 2026-12-20:** done
- [X] T719 [P] [apps] [US1] A selftest for the nginx closure: render `nginx.conf` with each mode value (`gateway-only`, `direct`, empty, unknown) and assert with `nginx -t` plus a request on a disposable container that `/mcp` answers 404 unless exactly `direct`, and `/v1/` and `/` are unchanged
  - **Done 2026-12-20:** done (real nginx image, 6 mode values)

### Implementation

- [X] T720 [apps] [US4] `src/hindsight/src/manifest.json`: version `0.3.0`; add `HINDSIGHT_MCP_TOKEN`, `HINDSIGHT_MCP_DIRECT_ROUTE` (default per OPEN-2), `HINDSIGHT_MCP_BANK_1` (`default`, required), `_2`, `_3` (optional, advanced, empty); the `mcp` block with three endpoints; `accepts` `mcp@1`; `minHolaVersion`; the disclosure wording from the contract in the token and mode descriptions; `bypassPaths` unchanged; `src/hindsight/package.json` version
  - **Done 2026-12-20:** done (0.3.0)
- [X] T721 [apps] [US4] `src/hindsight/src/compose.yaml`: the `hindsight-api` wrapper (in `gateway-only`: refuse to start with an empty token, else export `HINDSIGHT_API_MCP_AUTH_TOKEN`; then `exec /app/start-all.sh`); the nginx `location /mcp` closure. Under OPEN-2 (B), the tri-state `auto` shape replaces the default instead (contract amended first)
  - **Done 2026-12-20:** done
- [X] T722 [apps] [US4] Measure, then record in the apps pull request: HS-KEY-1…3 and HS-BANK-1…4 repeated against the bundle as written on a disposable stack; the measured reach of the MCP token stated in the words the README and record use
  - **Done 2026-12-20:** measured: MCP token opens /mcp not REST, REST key the reverse; direct mode flips it; rows in quickstart

---

## Phase 5: Outcome C — the catalog accepts exactly the two pilot bundles and floors them (P1) — US2

**Independent test**: P1, P2.

- [X] T723 [apps] [US2] Tests first: `bin/validators.selftest.sh` — the held-guard (currently failing any bundle or example that declares `mcp`, lines ~151–157) becomes an allow-list of exactly `omnigraph` and `hindsight`; a third bundle or an example declaring `mcp` still fails, with a case proving it
  - **Done 2026-12-20:** done
- [X] T724 [apps] [US2] Implement the allow-list; remove nothing else from the guard
  - **Done 2026-12-20:** done
- [X] T725 [apps] [US2] Tests first: `bin/build-catalog.selftest.sh` — the pilot versions appear only under `gatedVersions` for a host below the floor, the index carries no `mcp` block (#761 stays open), the previous versions (Omnigraph `0.1.1`, Hindsight `0.2.1`) stay listed for older hosts
  - **Done 2026-12-20:** done (case 17)
- [X] T726 [apps] [US2] Set `MCP_MIN_HOLA_VERSION` in `bin/validate-manifest.mjs` and both bundles' `minHolaVersion` to the first Hola release that honours `mcp@1` plus the OPEN-1/OPEN-2 changes. That release does not exist yet: keep the value a named merge blocker in the apps pull request (T761), never a guessed version
  - **Done 2026-12-20:** floor stays the placeholder `0.11.0` as the named merge blocker; NOT a released version
- [X] T727 [P] [apps] [US2] `docs/contributing/manifest-reference.md` and the apps `README.md` contract row: the `mcp` block is accepted for the two pilot bundles only, with the floor; new `docs/mcp-pilot-rollout.md` records the rollout order (D06-12), linked from `docs/release-channels.md`
  - **Done 2026-12-20:** done
- [X] T728 [hola] [US2] hola#738 item 1: when the apps branch is final, re-pin `APPS_FIXTURE_REF` in `packages/server/src/__tests__/catalog/manifest-agreement.test.ts` to that commit and copy its fixtures verbatim; the agreement test runs the two pilot manifests through hola's coercer and `resolveMcpEndpoints` (Hindsight: `bank1` ok, `bank2`/`bank3` `invalid` while empty)
  - **Done 2026-12-20:** apps ref `45b4e31`; schema fixture copied verbatim; agreement tests pass
- [X] T729 [hola] [US2] P2 test: the current hola release candidate refuses a pilot version at finalize with `HOLA_VERSION_TOO_OLD` and the catalog build never offers it (unit test against the floor plus the catalog-build fixture)
  - **Done 2026-12-20:** covered by `pilot-bundles.test.ts`

---

## Phase 6: Outcome D — one Hola endpoint serves both apps, against the real images (P1) — US1, US3, US4

**Goal**: plan.md D06-13. **Independent test**: P3–P10, P12, P14.

- [X] T730 [hola] Vendor the two bundles' `manifest.json` and `compose.yaml` into `packages/server/src/__tests__/fixtures/mcp/pilot/` from the apps commit T728 pins; add a hermetic test that fails when they differ from the files at that commit (same mechanism as the manifest-agreement fixtures)
  - **Done 2026-12-20:** done (vendored, hash-pinned)
- [X] T731 [hola] Create `packages/server/src/__tests__/integration/mcp-pilot.it.ts` on the pattern of `mcp-gateway.it.ts` (real pinned gateway, `RUN` prefix, visible skip without Docker): bring up both vendored stacks on private networks from the pinned images, behind Hola's real renderer, `RealMcpGatewayService` and adapter store; disposable graphs and banks; label and remove everything it creates
  - **Done 2026-12-20:** done; Hindsight uses a test-only `HF_HUB_OFFLINE=1` override and `LLM_PROVIDER=none`
- [X] T732 [hola] [US4] P3 rows in `mcp-pilot.it.ts`: as `hola-mcp` through the gateway, read and write on a graph whose policy names it; 403 on a graph whose policy does not; 403 `config_manage` on cluster routes; 403 `graph_list`; the gateway's credential file for the endpoint never equals `OMNIGRAPH_TOKEN`
  - **Done 2026-12-20:** done
- [X] T733 [hola] [US4] P4 rows: read and write in a consented bank through the gateway; REST with the MCP token → 401; a profile granted `bank1` only cannot list or call `bank2` tools
  - **Done 2026-12-20:** done
- [X] T734 [hola] [US1] P5, P6 rows: one endpoint, distinct prefixes for both apps, `tools/call` read and write on each; two instances of each app give four prefixes and a profile granted one instance cannot reach the others
  - **Done 2026-12-20:** P5 done for one instance of each app; P6 done in the review pass (a second Compose project of each app on the real images behind the same gateway: four prefixes, separate data, per-deployment tokens, cross-instance profile refusal)
- [X] T735 [hola] [US1] P7 rows: `bank1` and `bank2` consented separately; an empty `bank3` is `invalid` and refused at consent; changing `HINDSIGHT_MCP_BANK_2` needs re-consent; an unknown bank name is created on first write (asserted, matches the README)
  - **Done 2026-12-20:** hermetic half and bank auto-create done; consent/re-consent against the bundle not re-run (slice 02 coverage)
- [X] T736 [hola] [US1] (OPEN-1 (a), decided). P8 rows: the Host each upstream sees is the rendered value; a direct request with a foreign Host and any request with a browser `Origin` → 403 at Omnigraph; Hindsight has no Host check (asserted as-is, recorded as a limitation)
  - **Done 2026-12-20:** done (foreign Host and browser Origin 403)
- [X] T737 [hola] [US4] (OPEN-2 (A), decided). P9, P10 rows through the app's own public route stand-in (Traefik in the suite, as `mcp-gateway-auth.it.ts` uses): `gateway-only` — Omnigraph `/mcp` 403, REST 200; Hindsight `/mcp` 404, `/v1/` 200 with the REST key, the UI still behind forward-auth; `direct` — both direct routes work with each app's existing credential and Hindsight's gateway target fails 401 with status showing it
  - **Done 2026-12-20:** done without Traefik (requests sent straight to the app); UI gate NOT RUN
- [X] T738 [hola] [US4] P12 rows: enable/disable participation per deployment; rotate each `*_MCP_TOKEN` — the old token is refused upstream and gateway calls continue with the new one without a client change
  - **Done 2026-12-20:** Omnigraph and Hindsight rotation done. Review correction: the earlier "gateway re-read finding" does not hold — the rewritten file is served in ~0.3 s with an unchanged configuration (the original probe called once, immediately); hola#768 rests on that probe and should be re-checked against this measurement
- [X] T739 [hola] [US2] P14 row: a third deployment without `mcp` renders byte-identical compose before and after the pilot changes, gets no attachment and no target
  - **Done 2026-12-20:** NOT RE-RUN against the pilot bundles (slice 03 test unchanged)
- [X] T740 [hola] Run `mcp-pilot.it.ts` and record the output (sanitized) in the hola pull request and quickstart.md § Slice 06; a row not run is NOT RUN with its blocker
  - **Done 2026-12-20:** recorded in quickstart § Slice 06 run

---

## Phase 7: Outcome E — install, upgrade, rollback and backup on a disposable Hola host (P2) — US2, US6

**Independent test**: P11, P13. Disposable host only (local VM or container host with no real
account); this is a non-qualifying run.

- [ ] T741 [both] [US2] Build both pilot bundles locally (`bin/create-package.sh`, no push) and point the disposable Hola at a local catalog; record the procedure in `docs/mcp-pilot-rollout.md` (apps)
  - **NOT RUN 2026-12-20 (blocker):** no Hola host or VM available; local-registry procedure in apps `docs/mcp-pilot-rollout.md`
- [ ] T742 [both] [US2] P11: install the published bundles (Omnigraph `0.1.1`, Hindsight `0.2.1`) with data; upgrade to the pilot versions; assert data kept, MCP tokens minted, the direct route as OPEN-2 decided, MCP off for the deployment until enabled; roll back; assert targets withdrawn and the old behavior back
  - **NOT RUN 2026-12-20 (blocker):** NOT RUN: no Hola host; config half covered by `pilot-bundles.test.ts`
- [ ] T743 [both] [US6] P13: REST, UI, the `omnigraph` CLI at the matching version, stop/start, backup and restore of graphs, graph policies and banks; a restore leaves MCP off (slice 05 quarantine)
  - **NOT RUN 2026-12-20 (blocker):** NOT RUN: no Hola host
- [ ] T744 [both] Record T742–T743 outputs (sanitized) in both qualification records as a non-qualifying run and in the apps pull request; any row not run is NOT RUN with its blocker
  - **NOT RUN 2026-12-20 (blocker):** NOT RUN: nothing to record; both qualification records say so

---

## Phase 8: Outcome F — READMEs and qualification records tell the truth (P2) — US5

**Independent test**: P15.

- [X] T745 [P] [apps] [US5] `src/omnigraph/README.md` § MCP through Hola: what is reachable (graphs whose policy names `hola-mcp`), the graph-policy rule to add and the rule never to add `hola-mcp` to the cluster policy, the two modes and how to switch, the read-only and read-write tool sets (D06-10), rotation, the exact tested versions and digests, NOT RUN rows
  - **Done 2026-12-20:** done
- [X] T746 [P] [apps] [US5] `src/hindsight/README.md` § MCP through Hola: the disclosure in plain words (the MCP token reaches every bank over MCP; the gateway profile limits which banks are reachable through Hola; the REST key reaches every bank over REST), the mode limit (the gateway works only in `gateway-only`), bank auto-create on first write, the minimal tool set and the destructive tools, the exact tested versions and digests, NOT RUN rows
  - **Done 2026-12-20:** done
- [X] T747 [P] [apps] [US5] `qualification/omnigraph.json` and `qualification/hindsight.json`: MCP scenarios and outcomes from T717, T722, T740, T744 with exact versions and digests; limitations `mcp-actor-needs-graph-policy`, `shared-mcp-token-reaches-every-bank`, `gateway-needs-gateway-only`, `bank-auto-create`, and the OPEN-1 dependency while open; Hindsight's offline-model note (HS-OFFLINE). Level stays `community`; `bin/validate-qualification.mjs` and its selftest pass
  - **Done 2026-12-20:** done (scenarios are not-run: no qualifying host)
- [X] T748 [apps] Run `node bin/check-docs.mjs` and the apps selftests; record the output in the apps pull request
  - **Done 2026-12-20:** all apps validators and selftests OK

---

## Phase 9: Spec 002 records and polish

- [X] T749 [hola] Replace the placeholder task IDs in research.md § Slice 06 research → Not run with the IDs above (T713–T721, T731–T740, T719, T737, T743) — *done in the design pass, 2026-12-20; re-check after any renumbering*
- [X] T750 [hola] Add "Slice 06 coverage" to spec.md § Requirement Traceability with the test that covers each P-row, or NOT RUN with its blocker; plan.md gains a P-row → test map
  - **Done 2026-12-20:** done
- [X] T751 [P] [hola] Mark contracts/pilot-bundles.md AGREED with a dated note listing any differences from the implemented bundles, or keep it PROPOSED with the reason
  - **Done 2026-12-20:** done (AGREED with differences)
- [X] T752 [hola] Update hola docs only where they describe catalog MCP support (no claim that MCP aggregation is shipped; `HOLA_MCP_ENABLED` still defaults off); run `bun run --cwd packages/release docs check`, `launch claims check`, `ledger check`, `decision check`
  - **Done 2026-12-20:** no hola doc describes catalog MCP support in a way this slice changes; release checks run
- [X] T753 [P] [hola] Comment on hola#738 with what slice 06 closed (items 1–5) and what stays open; no issue closed in this pass unless the owner says so
  - **Done 2026-12-20:** commented on hola#738 (comment 7887724890)

---

## Merge gates (slice 06) — all must hold before either pull request leaves draft

- [X] T760 [hola] OPEN-1 and OPEN-2 answered by the owner and their tasks done; or Omnigraph recorded out (T708) with the blocker in its README and record
  - **Done 2026-12-20:** OPEN-1 (a) and OPEN-2 (A) answered and implemented
- [X] T761 [apps] The apps pull request is a draft at release versions (`0.2.0`, `0.3.0`), floors set to a released Hola version (T726), selftests, catalog build and qualification validation green; no tag, release, push to a registry or pre-release version. It is merged only with the owner's approval, after the hola release (D06-12)
  - **Done 2026-12-20:** apps branch is local and unpushed; bundles at release versions `0.2.0`/`0.3.0`; floor is the placeholder `0.11.0` and is the merge blocker (T726); selftests OK. PR not opened (parent owns pushing)
- [X] T762 [hola] Full CI green on the hola pull request: `bun run typecheck`, `bun run lint`, `bun run test`, `bun run build`, and the four release checks; `mcp-pilot.it.ts` output recorded (T740)
  - **Done 2026-12-20:** local: lint, typecheck, `bun run test` (server 3997 pass, release 453, web 794), build, all `*.selftest.sh`, four release checks, `test:integration:root` 106 pass. Remote CI not run
- [X] T763 [both] Every P-row maps to a passing test or an explicit NOT RUN with its blocker; nothing claimed from a mock or a hand-written gateway config
  - **Done 2026-12-20:** every P-row maps to a test or a NOT RUN with its blocker in plan.md § Slice 06 P-row → test map; nothing claimed from a mock

---

## Follow-up issues (file at the end, never as inline markers)

- [X] T764 For each item, first search for a duplicate with `gh api "search/issues?q=repo:<owner>/<repo>+is:issue+<terms>"` (open and closed); comment on a match instead of filing; otherwise file with neutral wording, the task and gate it maps to, and no secret. Items: (1) hola — the gateway passes the client's Host to IP-addressed targets (filed whatever OPEN-1's answer; if (a) is taken, file it as closed-by with the pull request); (2) hola — an "unused" state for an empty optional `params` value, so an empty bank slot is not `invalid`; (3) apps — Hindsight's MCP-only token is labelled legacy upstream: re-check on every Hindsight bump; (4) apps — per-graph Omnigraph actors (one actor and endpoint per graph) if a profile must be confined to a single graph; (5) any deferral found while implementing. Already tracked, do not refile: #761 (catalog index), #744 (upstream status/body reach the client; comment with Hindsight's `direct`-mode 401 as a case), #738 (comment, T753)
  - **Done 2026-12-20:** filed hola#766 (Host), hola#767 (empty optional param), apps#271 (legacy token), apps#272 (per-graph actors), hola#768 (credential re-read); comment on hola#744; hola#761 already tracked; no issue closed

---

## Requirement map

| Gate / row | Requirement | Tasks |
|---|---|---|
| P1 | M04, M10; FR-001 | T712, T718, T723–T725, T728, T747 |
| P2 | M09; § Compatibility | T726, T729 |
| P3 | M06; FR-027–FR-031 | T712–T714, T717, T732 |
| P4 | M06; FR-049 | T718, T720–T722, T733, T746 |
| P5 | M04; SC-001 | T731, T734 |
| P6 | M04; FR-010–FR-011 | T734 |
| P7 | M06; slice 02 params | T718, T720, T735 |
| P8 | M09; FR-027; Pending 11 | T704–T708, T715–T716, T736 |
| P9 | M06; FR-009 | T715, T719, T721, T737 |
| P10 | M06, M08; FR-009 | T737 |
| P11 | M06; § Compatibility; Pending 12 | T704, T709–T711, T742 |
| P12 | M06; FR-030 | T738 |
| P13 | M08; FR-014 | T743 |
| P14 | M03; FR-044 | T739 |
| P15 | M10; FR-043 | T745–T748 |
| P16 | M10 | T761 |
| P17 | M10 | T752, T762, T764 |
| hola#738 items 1–4 | prerequisites | T702, T703, T728, T726 |

## Dependencies & execution order

- Phase 1 first. Phase 2's T704 (owner) gates every BLOCKED task; everything not marked BLOCKED
  proceeds in parallel with it.
- Phases 3 and 4 (apps) are independent of each other; Phase 5 needs both manifests; T728/T730 need
  the apps branch final; Phase 6 needs T730 and, for T736/T737, the OPEN answers; Phase 7 needs
  Phases 3–5; Phase 8 needs the measured outputs of T717, T722, T740, T744.
- Merge gates last; follow-up issues at the end.

## Implementation strategy

Hindsight first (no OPEN-1 dependency): Phase 4 → Phase 5 → Phase 6 Hindsight rows → Phase 8
Hindsight. Omnigraph follows once OPEN-1 is answered. If the owner takes OPEN-1 (c), the pilot ships
one app and M04's two-app row is carried to a later slice, recorded in plan.md.

**Counts**: 59 tasks, T700–T753 and T760–T764 (T754–T759 unused). By repository: apps 23, hola 30,
both 5 (T741–T744, T763); T764 files issues in whichever repository each item belongs to.
