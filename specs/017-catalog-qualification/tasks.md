# Tasks: Official Catalog Qualification, Maturity and Contributor Experience

**Input**: `specs/017-catalog-qualification/` (plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md)

**Tests**: requested (spec FR-008/FR-014/FR-016 and the brief). Test tasks precede implementation in each story.

**Paths**: `apps:` = try-hola/apps worktree `/home/user/apps-wt/017`; unprefixed = try-hola/hola worktree `/home/user/hola-wt/017`.

## Phase 1: Setup

- [ ] T001 Confirm both worktrees are on `017-catalog-qualification`, `bun install --frozen-lockfile` done in hola, and the apps validators run (`node apps:bin/validate-manifest.mjs`, `node apps:bin/validate-catalog.mjs`) as a green baseline; record counts in `specs/017-catalog-qualification/evidence/registry-check-2026-12-15.md` header

## Phase 2: Foundational (blocking)

- [ ] T002 Write `apps:schemas/qualification.schema.json` (JSON Schema 2020-12) for `data-model.md` QualificationRecord, Limitation, UpgradeAudit, BackupCoverage, LockstepPin, Scenario, Run and CaseResult — `QualificationRecord.level`, `Limitation.severity`, `Run.environment.kind`, `CaseResult.status`, `Scenario.area` enums; `Run.cases` requires all 15 case keys; `Run.bundleDigest` pattern `^sha256:[0-9a-f]{64}$` or null; dates `^\d{4}-\d{2}-\d{2}$`
- [ ] T003 [P] Add optional `qualification` to the `app` definition of `apps:schemas/catalog.schema.json` per `contracts/catalog-index-qualification.md` (data-model.md CatalogQualification.level / .limitations[].severity enums; `evidenceUrl` and issue URLs `^https://`)
- [ ] T004 [P] Create `packages/shared/src/catalog-qualification.ts` with the types of `contracts/platform-surfaces.md` (data-model.md CatalogQualification fields) and stub functions; add `export * from './catalog-qualification';` and `qualification?: CatalogQualification` on `CatalogApp` in `packages/shared/src/index.ts` (two localized edits only)

## Phase 3: User Story 2 — Every advertised app has a dated, truthful record, checked in CI (P1)

**Goal**: 22 records + validator. **Independent test**: `node bin/validate-qualification.mjs` passes; every broken copy in the selftest fails.

- [ ] T005 [US2] Write `apps:bin/validate-qualification.selftest.sh`: copies a real record and applies one perturbation per rule (verified with only registry-api run; verified with a not-run case; non-pass without reason; fail without limitation/issue; blocking limitation on community; experimental with no reason; future date; invalid date; missing case key; record for unknown app; missing record for a catalog app; hookedServices disagreeing with the manifest; un-hooked database not in gaps; lockstep companion drift; lockstep primary with no pin; renovate automerge true; dependsOn scenario marked pass without dependencyEvidence; flagship flag on a non-flagship app; flagship missing an area) and asserts exit 1 with the app named; asserts the committed set exits 0
- [ ] T006 [US2] Implement `apps:bin/validate-qualification.mjs`: ajv-cli schema pass (same spawn pattern as `validate-manifest.mjs`), then the data-model.md "Level rules" 1–5, CaseResult reason/fail rules, date sanity (UTC, ≤ today+1), record⇔catalog.json/src set equality, BackupCoverage cross-check (manifest `accepts`, preHook services; database detection by image regex postgres|pgautoupgrade|pgvector|mysql|mariadb|redis|valkey|mongo), LockstepPin check against `src/<app>/src/compose.yaml`, flagship set and scenario-area coverage, Renovate notify-only policy (`renovate.json`: `dependencyDashboardApproval: true`, no `automerge: true`, every lockstep companion repository disabled), `--record <file> --bundle <dir>` single mode; warnings for verified-not-current
- [ ] T007 [P] [US2] Write `apps:bin/check-registry.test.mjs` (`node --test`): stubbed fetch for the Docker Registry v2 token flow (ghcr.io, registry-1.docker.io), an OCI index with amd64+arm64, a single-arch manifest, a 404, a network error → `blocked`, an unpinned image → `image-pins` fail, host-alias mapping (`docker.io/x` and bare `redis:7` → registry-1.docker.io/library)
- [ ] T008 [US2] Implement `apps:bin/check-registry.mjs`: parse every `src/*/src/compose.yaml` image + bundle `ghcr.io/try-hola/<app>:<version>`, resolve anonymously (honouring `HTTPS_PROXY` via `NODE_USE_ENV_PROXY` note), report per app `{anonymousPull, imagePins, architecture, bundleDigest, platforms}`; `--json`; `--record <date>` appends a `registry-api` Run (data-model.md Run.*) to each record with the three measured cases and every other case `not-run` / `not-applicable` per the record's static facts; exported pure functions for the test
- [ ] T009 [US2] Generate the 22 records `apps:qualification/<app>.json`: levels (postiz experimental per research R9; others community), limitations (dozzle stats apps#161/hola#547 degraded; vaultwarden/actual-budget apps#84 informational; postiz boot race apps#134 blocking; gitea/running-man privileged dind sidecar informational; webtop root-capable desktop informational; omnigraph private ingress conditional on task 14 informational; contract rollup hola#466 informational where an `auth` block exists), upgradeAudit per apps#45 taxonomy (data-model.md UpgradeAudit.*), backupCoverage (data-model.md BackupCoverage.*), immich lockstep pin from upstream v3.4.1 compose (data-model.md LockstepPin.*)
- [ ] T010 [US2] Run `node bin/check-registry.mjs --record 2026-12-15` live; commit the appended runs; write what was measured and what was blocked (lscr.io) to `specs/017-catalog-qualification/evidence/registry-check-2026-12-15.md`
- [ ] T011 [US2] Extend `apps:bin/build-catalog.sh` to emit `qualification` per `contracts/catalog-index-qualification.md` (verified-at-current-version check, latest-run selection, `CATALOG_EVIDENCE_BASE`) and add cases to `apps:bin/build-catalog.selftest.sh` (summary present; verified at old version published as community with `invalidated`; no record → no key); do NOT hand-edit or locally regenerate `apps:catalog.json` (it holds 2 registry-discovered pre-release entries and no `oras` is available here; CI's `build-catalog` job regenerates it on merge with `CATALOG_PRERELEASES=require`) — instead generate to a temp path and validate it against the catalog schema as evidence
- [ ] T012 [US2] Add `validate-qualification`, its selftest, `node --test bin/check-registry.test.mjs` steps to the `validate-catalog` job in `apps:.github/workflows/build-and-publish.yml` (existing pinned actions only; no new permissions); include `qualification/**` and `examples/**` in the workflow's path filters

## Phase 4: User Story 1 — The operator sees how well an app is known to work (P1)

**Goal**: level + detail in API/SDK, CLI, dashboard. **Independent test**: fixture catalog through server, CLI and web shows correct labels; custom source shows none.

- [ ] T013 [P] [US1] Write `packages/server/src/__tests__/catalog/catalog-qualification.test.ts`: coercer (unknown level dropped, bad severity → informational, non-https URLs dropped, caps), `displayedQualification` (same line keeps verified; other line/unknown/incomplete → community + declaredLevel + invalidated; never raises), and `RealCatalogService.listApps`/`getApp` with an injected source stub: official app carries it, custom source omits it, malformed qualification leaves the rest of the app intact
- [ ] T014 [US1] Implement `coerceCatalogQualification` and `displayedQualification` in `packages/shared/src/catalog-qualification.ts` (data-model.md CatalogQualification.*)
- [ ] T015 [US1] In `packages/server/src/services/core/catalog.ts` add `qualification?: unknown` to `RemoteCatalog.apps[]` and one spread in `mapAppFromVersions` gated on `source.id === 'hola'` using `runningHolaVersion()`; no draft, deployment or lifecycle code may read it (FR-012) — T013 asserts a created draft/deployment record carries no `qualification`
- [ ] T016 [P] [US1] Add CLI tests to `packages/cli/src/__tests__/catalog.test.ts` (suffix per level, limitation count, "(was Verified)", `[Not assessed]` for official without data, nothing for custom source, `--json` carries the object) and implement the suffix in `packages/cli/src/commands/catalog/catalog.ts`
- [ ] T017 [P] [US1] Write `packages/web/src/__tests__/components/QualificationBadge.test.tsx` (each label; only verified says "Verified"; details lists version/date/platform/limitations/evidence links; invalidation reason shown; keyboard toggle; click does not bubble) and implement `packages/web/src/components/ui/QualificationBadge.tsx` + `qualification-labels.ts`
- [ ] T018 [US1] Add the single call site in `packages/web/src/pages/Catalog.tsx` card meta row; extend an existing Catalog page test only if one renders cards (no layout change)

## Phase 5: User Story 3 — Harness rows (P1)

- [ ] T019 [P] [US3] Write `bin/lib/qualification-row.selftest.sh`: PASS app with `--lifecycle` flags, FAIL at verify, SKIP needs-config, dry-run — assert statuses per research R5 and that every row has all 15 cases and no `pass` in dry-run
- [ ] T020 [US3] Implement `bin/lib/qualification-row.sh` (`qr_write_row`), wire `--qualification-out DIR` into `bin/vm-catalog-test` (arg parse, help text, per-app call in both dry-run and real branches), document in `docs/MCP_VM_TESTING.md`

## Phase 6: User Story 4 — Flagship scenarios (P1)

- [ ] T021 [US4] Add `scenarios[]` to the eight flagship records in `apps:qualification/` (persistence, backup-restore, auth, upgrade, plus provider for backrest/dozzle/homepage, ingress-tailscale for omnigraph with `dependsOn: "14"`), every one `not-run`/`blocked` dated 2026-12-15 with the prerequisite; validator selftest from T005 covers area coverage and dependsOn

## Phase 7: User Story 5 — Contributor experience (P2)

- [ ] T022 [P] [US5] Create sample bundle `apps:examples/hello-hola/` (package.json, src/compose.yaml pinned `traefik/whoami` by digest, src/manifest.json with ingress, `accepts: ["backup@1"]`, qualification.json at community with a `desk-review` run, README.md)
- [ ] T023 [P] [US5] Write `apps:docs/qualification.md` (cases, statuses, levels, invalidation, how to record a run), `apps:docs/contributing/quickstart.md`, `apps:docs/contributing/manifest-reference.md` (every top-level schema property), `apps:docs/contributing/review-checklist.md`, `apps:docs/contributing/release-policy.md`
- [ ] T024 [US5] Implement `apps:bin/check-docs.mjs` (README app table ⇔ catalog.json ids; manifest-reference headings ⇔ manifest.schema.json top-level properties) and fix `apps:README.md` (add craft-apps, remo, running-man rows; Qualification + Contributing sections); add check-docs and sample validation steps to the `validate-catalog` job

## Phase 8: User Story 6 — Reconciliation (P2)

- [ ] T025 [US6] Write `specs/017-catalog-qualification/evidence/reconciliation.md` (data-model.md ReconciliationEntry.*) for all 12 anchors, reading each issue and comments via `gh api`; no write calls to GitHub

## Phase 9: Polish, ledger, deferred issues

- [ ] T026 [P] Add one paragraph to `docs/OPERATIONS.md` "Container logs" stating stats are not in `container-logs@1` today and Dozzle shows no CPU/memory graphs (hola#547 undecided); add one CLAUDE.md architecture bullet on catalog qualification
- [ ] T027 Run apps checks (quickstart.md apps block) and hola gate `bun run lint && bun run typecheck && bun run test && bun run build` + all `bin/**/*.selftest.sh`; `bun audit` = 0
- [ ] T028 Search for duplicates (`gh api -X GET search/issues -f q='repo:try-hola/<repo> …'`) then file deferred issues: real VM qualification sweep for all 22 apps (blocked: Proxmox), flagship scenario runs (blocked: VM/tailnet), upgrade-metadata gaps the audit found per bundle (apps), postiz Redis not hooked/backup gap if confirmed; reference hola#466/#547 instead of duplicating; record numbers in tasks.md notes
- [ ] T029 Update `docs/release/ledger.json` tasks 26, 27, 28, 30 → `In progress` with evidence (commands, counts, date, refs) and blockers (no VM/Docker/tailnet; lscr.io blocked; apps PR unmerged; real runs pending); run `bun run --cwd packages/release ledger render` and `ledger check`

## Dependencies

Phase 2 → all stories. US2 (T005–T012) before US4 (T021, edits the same records) and US5's validator use. US1 depends only on T004. US3 independent. US6 independent. Phase 9 last.

## Parallel examples

- T003, T004 together after T002.
- T007 with T005; T013, T016, T017, T019, T022, T023 in parallel (different files, different repos).

## Implementation strategy

MVP = Phase 2 + US2 + US1 (records exist, CI checks them, operators see them). Then US3/US4 (future real runs land in format), then US5/US6, then ledger/issues.
