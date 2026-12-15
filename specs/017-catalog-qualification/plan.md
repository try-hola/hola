# Implementation Plan: Official Catalog Qualification, Maturity and Contributor Experience

**Branch**: `017-catalog-qualification` (both repos) | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/017-catalog-qualification/spec.md`

## Summary

Record, per official catalog app, a dated qualification matrix in try-hola/apps (`qualification/<app>.json`, schema-checked and rule-checked in CI), publish a per-app summary in the generated `catalog.json`, and surface it read-only through `@hola/shared` → server catalog API → SDK/CLI → one dashboard component. Levels (Verified / Community / Experimental) are computed from evidence and only ever lowered by invalidation (bundle version in the generator, platform release line in the server). The authoring environment can measure registry facts (anonymous resolution, pin form, architectures) for real; every host-dependent case is recorded `not-run`/`blocked`. Contributor docs, a sample bundle outside `src/`, and mechanical doc-drift checks complete task 30. The VM harness gains a row emitter so later real runs land in the same format.

## Technical Context

**Language/Version**: TypeScript (Bun 1.3.14 pinned) in try-hola/hola; Node ≥ 22 ESM scripts + bash/jq in try-hola/apps (matching the existing `bin/validate-*.mjs` and `bin/build-catalog.sh`).

**Primary Dependencies**: Existing only. hola: React/Vite/vitest (web), bun:test (server), vitest (cli). apps: `ajv-cli` via `npx` (already how manifests and the catalog are validated), `jq`. No new dependencies in either repo.

**Storage**: Files. apps `qualification/<app>.json` (source of truth), `catalog.json` (generated). hola: none new (qualification is read from the fetched index on every listing; nothing persisted).

**Testing**: apps — `bin/validate-qualification.selftest.sh` (one broken copy per rule), extended `bin/build-catalog.selftest.sh`, `node --test bin/check-registry.test.mjs` (stubbed fetch). hola — `bun:test` for the shared coercer and the server mapping, vitest for the CLI line and the web component, `bin/lib/qualification-row.selftest.sh` for the harness emitter.

**Target Platform**: The Hola server and dashboard; the apps repo's GitHub Actions `validate-catalog` job.

**Project Type**: Cross-repo: catalog data + tooling (apps), web service + SPA + CLI (hola).

**Performance Goals**: Coercion is O(limitations) per app per listing; no extra network calls on the server.

**Constraints**: No manifest schema change (keeps the hola#642 manifest-agreement check, depends on #677, untouched). Display-only: no lifecycle path may read qualification (FR-012). Shared hot files get one-line edits (`packages/shared/src/index.ts` export + one optional field; `catalog.ts` one field on the raw type + one spread in the mapper; `Catalog.tsx` one import + one element).

**Scale/Scope**: 22 records, 15 cases, 8 flagship apps, 12 anchor issues.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Check | Result |
|---|---|---|
| I. Traefik default ingress | Nothing touches routing. | Pass |
| II. Remote catalog is the single source of truth; per-app metadata from the bundle manifest, not `catalog.json` | Qualification lives in try-hola/apps and arrives via `catalog.json`. It is **not deploy metadata**: nothing in the deploy path reads it (FR-012), exactly like the index's `channel`/advisory floor. Storing it in the bundle would invalidate the digest it attests to. No bundled catalog, no fallback: absent → "Not assessed". `MockCatalogService` unchanged. | Pass (justified, research R1) |
| III. Async lifecycle | No lifecycle change. | Pass |
| IV. Real/Mock pairs | No new service with side effects; a pure shared function + a field on the existing catalog mapping. | Pass |
| V. Generic primitives | No per-app logic in hola; level computation is generic over the record. | Pass |
| VI. Auth default-on | `auth` case judged per declared mode; no auth change. | Pass |
| VII. Gates | Full gate + selftests (`bin/` changes) before PR; versions unchanged; web stays 0.0.0. | Pass (run at ship) |
| Architecture: new cross-app capabilities need an ADR | None introduced. hola#466 and hola#547 (contract-model decisions) are explicitly NOT decided here. | Pass |

Post-design re-check (after Phase 1): unchanged — the contracts add one optional read-only field and no capability.

## Project Structure

### Documentation (this feature)

```text
specs/017-catalog-qualification/
├── plan.md, research.md, data-model.md, quickstart.md
├── contracts/
│   ├── qualification-record.md         # apps qualification/<app>.json format + rules
│   ├── catalog-index-qualification.md  # the catalog.json `qualification` field
│   └── platform-surfaces.md            # shared type/function, API/SDK, CLI line, QualificationBadge
├── evidence/
│   ├── registry-check-2026-12-15.md    # what the registry check measured, and what was blocked
│   └── reconciliation.md               # one row per anchor issue (proposals only)
├── checklists/requirements.md
└── tasks.md
```

### Source Code

```text
try-hola/apps (worktree /home/user/apps-wt/017)
├── qualification/<app>.json × 22          # NEW records
├── schemas/qualification.schema.json      # NEW
├── schemas/catalog.schema.json            # + optional `qualification` per app
├── bin/validate-qualification.mjs         # NEW (ajv + rules + lockstep + renovate policy)
├── bin/validate-qualification.selftest.sh # NEW
├── bin/check-registry.mjs (+ .test.mjs)   # NEW registry-api evidence
├── bin/check-docs.mjs                     # NEW README table + schema-reference drift
├── bin/build-catalog.sh (+ selftest)      # + qualification summary per app
├── examples/hello-hola/                   # NEW sample bundle (outside src/ ⇒ never published)
├── docs/qualification.md                  # NEW criteria
├── docs/contributing/{quickstart,manifest-reference,review-checklist,release-policy}.md  # NEW
├── README.md                              # app table complete; links
└── .github/workflows/build-and-publish.yml # validate-catalog job: new steps

try-hola/hola (worktree /home/user/hola-wt/017)
├── packages/shared/src/catalog-qualification.ts  # NEW types + coerce + displayed level
├── packages/shared/src/index.ts                   # +1 export line, +1 optional field on CatalogApp
├── packages/server/src/services/core/catalog.ts   # +1 raw field, +1 spread in mapAppFromVersions
├── packages/cli/src/commands/catalog/catalog.ts   # level suffix per line
├── packages/web/src/components/ui/QualificationBadge.tsx (+ qualification-labels.ts)  # NEW
├── packages/web/src/pages/Catalog.tsx             # one call site
├── bin/lib/qualification-row.sh (+ selftest)      # NEW row emitter
├── bin/vm-catalog-test                            # --qualification-out DIR
├── docs/OPERATIONS.md, docs/MCP_VM_TESTING.md     # one paragraph each
├── docs/release/ledger.json + LEDGER.md           # tasks 26/27/28/30
└── CLAUDE.md                                      # SPECKIT pointer + one architecture bullet
```

**Structure Decision**: data and its checks in the catalog repo; read-only projection in the platform. The sample bundle sits in `examples/` so that `bin/build-catalog.sh` (which walks `src/*/`) and `bin/validate-manifest.mjs`'s discovery never see it; CI validates it explicitly.

## Verified anchors (read 2026-12-15, worktrees at 0cacbfb / ef7e22e)

- `packages/shared/src/index.ts:1115` `export type CatalogApp`; `:2617-2618` `export * from './docs'` / `'./tailscale-ingress'` (export pattern to follow).
- `packages/server/src/services/core/catalog.ts:138` `type RemoteCatalog`; `:938` `mapApp`; `:948` `mapAppFromVersions` (the single place every listing and `getApp` builds a `CatalogApp`); `:41` imports `runningHolaVersion` from `platform-compat.ts:64`.
- `packages/server/src/services/core/catalog-sources.ts:80-88` `builtinHolaSource()` — id `hola`, the official source.
- `packages/cli/src/commands/catalog/catalog.ts:52-59` per-app line; `packages/cli/src/__tests__/catalog.test.ts` fixture style.
- `packages/web/src/pages/Catalog.tsx:388-398` card meta row (call site); `components/ui/SignatureBadge.tsx` + `signature-labels.ts` (component/label split to follow).
- `bin/vm-catalog-test:440-452` per-app result loop (`emit` with `AT_LAST_STAGE`, `AT_SKIP_REASON`); `bin/lib/app-test.sh:307` `at_run_app`.
- apps `bin/build-catalog.sh:254-276` per-app `app_json` assembly; `bin/validate-manifest.mjs:36-55` ajv-cli spawn pattern; `.github/workflows/build-and-publish.yml:365-398` `validate-catalog` job.
- Sweep #677 touches `catalog.ts` only around lines 35 and 795-845 (manifest coercion) — no overlap with `RemoteCatalog`/`mapAppFromVersions`.

## Cross-repo merge order

1. try-hola/hola PR (base `integration/specs-012-015`): reads an optional field; safe against today's catalog.
2. try-hola/apps PR (base apps `integration/specs-012-015`): records, validator, index field. Safe against any server (unknown index keys are ignored).

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
|---|---|---|
| Two invalidation points (generator for bundle version, server for platform line) | The generator knows the current bundle version; only the host knows its own platform release. | Doing both in the generator cannot know the host; doing both in the server needs bundle history the server does not have. |
| Registry check script | The only real (non-mocked) evidence obtainable here; makes `anonymous-pull`/`architecture`/`image-pins` honest instead of uniformly `not-run`. | Leaving them `not-run` hides facts measurable today; `docker pull` is impossible without a daemon. |
