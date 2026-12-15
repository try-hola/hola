# Tasks: Version compatibility, named installs, scoped large uploads and Tailscale validation

**Input**: Design documents from `/specs/015-compat-ingress-tailscale/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: Requested. Each story lists its tests first.

Paths are relative to the hola worktree (`/home/user/hola-wt/015`), except tasks prefixed `apps:`, which are relative to `/home/user/apps-wt/015`.

## Phase 1: Setup

- [x] T001 Confirm the toolchain (Bun 1.3.14 on PATH, `bun install --frozen-lockfile`) and that the baseline `bun --cwd packages/server test src/__tests__/drafts/token-prefill.test.ts` passes before changes.

## Phase 2: Foundational (blocks US1, US2)

- [x] T002 Add `isValidHolaVersion`, `PlatformCompatResult` and `checkPlatformCompat(running, floor)` beside `checkUpgradePath` in packages/shared/src/index.ts (data-model.md `Compatibility verdict`; grammar per data-model.md `Bundle manifest additions.minHolaVersion`).
- [x] T003 Add the shared type fields:
  - `minHolaVersion?`, `platformCompat?`, `largeUploads?` on `GetCatalogAppVersionDetailResponse`;
  - `minHolaVersion?`, `compatible?` on `CatalogAppVersion`;
  - `minHolaVersion?`, `largeUploads?` on `Draft`;
  - `largeUploads?` on `TraefikRoutingRule`;
  - `PreflightDraftRequest`, and `'platform'` added to `PreflightCheckType`.

  All in packages/shared/src/index.ts (data-model.md `Server-side carried fields`, `Preflight request`).
- [x] T004 Create packages/server/src/services/core/platform-compat.ts with:
  - `runningHolaVersion()` (research R2: valid `HOLA_VERSION` → valid package.json version → `unknown`), plus a test override setter;
  - `assertPlatformCompat(floor, running?)`, which throws `ValidationError` with `details {code, required, running, newestCompatible?}` (data-model.md error mapping);
  - `platformCompatFor(floor)`.
- [x] T005 [P] Unit tests in packages/server/src/__tests__/shared/platform-compat.test.ts. Cover:
  - no floor;
  - equal, older and newer versions;
  - a prerelease below its release;
  - `rc.10 > rc.9`;
  - a leading `v`;
  - a malformed floor → refused;
  - an `unknown` running version → refused;
  - `HOLA_VERSION=latest` falling back to package.json;
  - `assertPlatformCompat` error codes.

## Phase 3: User Story 1 — incompatible versions cannot activate (P1)

**Goal**: refuse below-floor installs and upgrades at preflight, finalize, create and promote; `latest` picks the newest compatible version.
**Independent test**: packages/server/src/__tests__/deployments/platform-compat-enforcement.test.ts and catalog tests pass.

- [x] T006 [P] [US1] Test in packages/server/src/__tests__/catalog/manifest-min-hola-version.test.ts. `getVersionDetail` reads `minHolaVersion` and `ingress.largeUploads` from the bundle manifest. `platformCompat` is set only when a floor exists. A non-string floor is kept as-is so enforcement refuses it as malformed.
- [x] T007 [P] [US1] Test in packages/server/src/__tests__/deployments/platform-compat-enforcement.test.ts:
  - `createFromDraft` with a finalized manifest whose floor is above the running version is refused with `HOLA_VERSION_TOO_OLD`, and no deployment record, release or job exists afterwards;
  - a malformed floor gives `MIN_HOLA_VERSION_MALFORMED`;
  - no floor creates normally;
  - `promote` to a below-floor target is refused before any capture;
  - (FR-004) `start`/`restart` of an existing deployment whose active release declares an above-running floor are NOT refused.
- [x] T008 [P] [US1] Test in packages/server/src/__tests__/drafts/finalize-platform-compat.test.ts. `finalizeDraft` refuses a draft carrying an incompatible floor and writes no finalized artifacts.
- [x] T009 [US1] In packages/server/src/services/core/catalog.ts, coerce `manifest.minHolaVersion` (string kept verbatim; any non-string present value becomes `String(value)` so it is judged malformed) and `manifest.ingress.largeUploads === true`. Return `minHolaVersion`, `platformCompat` and `largeUploads` from the version detail (data-model.md `Server-side carried fields`).
- [x] T010 [US1] In packages/server/src/services/core/draft.ts, carry `minHolaVersion` and `largeUploads` from the version detail into the draft at all three seeding sites (createDraft, createDraftFromRef, getDraftDefaults). Include them in `canonicalSpec`/`FinalizedManifest` in `finalizeDraft`, and call `assertPlatformCompat(draft.minHolaVersion)` before writing artifacts.
- [x] T011 [US1] In packages/server/src/services/core/deployment.ts:
  - `createFromDraft`: add `assertPlatformCompat(artifacts?.manifest.minHolaVersion)` beside `assertAuthProvisionable`, before any state is created;
  - promote: add the same call against the target's finalized manifest, before snapshot or pointer moves.

  One line each, plus an import.
- [x] T012 [US1] Add a `platform-compat` preflight check (fail/pass) from `draft.minHolaVersion` in packages/server/src/services/core/validation.ts.
- [x] T013 [P] [US1] CLI: in packages/cli/src/commands/install/install.ts (or deploy-flow), surface a refusal's `details.code`/`required`/`running` as "Requires Hola ≥ X (this host runs Y)". Test in packages/cli/src/__tests__/platform-compat.test.ts.
- [x] T014 [P] [US1] Web: in packages/web/src/pages/InstallWizard.tsx, show a blocking notice "Requires Hola ≥ X (this host runs Y)" when the draft defaults or version detail carry `platformCompat.ok === false`. Test in packages/web/src/__tests__/pages/InstallWizard.platformCompat.test.tsx.

## Phase 4: User Story 2 — old hosts never offered gated versions (P1)

**Goal**: the index layout plus the reader rules (contracts/catalog-index.md).
**Independent test**: the server catalog test plus apps `bin/build-catalog.selftest.sh`.

- [x] T015 [P] [US2] Test in packages/server/src/__tests__/catalog/gated-versions.test.ts. Cover:
  - the reader merges `versions[]` then `gatedVersions[]`, de-duplicating with the first occurrence winning;
  - a gated entry with a missing or invalid floor is dropped;
  - `getVersions` marks `compatible`;
  - `latest` picks the newest compatible version;
  - with only incompatible versions, `latest` throws `HOLA_VERSION_TOO_OLD` naming the lowest floor;
  - a `latest` resolution that skipped an incompatible newer version still succeeds, and the skipped version stays listed as incompatible (FR-010: resolution-time refusals carry `newestCompatible`);
  - the listing `version` is the newest compatible stable;
  - an "old reader" simulation (`versions` only) sees no gated entry.
- [x] T016 [US2] Implement in packages/server/src/services/core/catalog.ts: `RemoteCatalog` type gains `gatedVersions`; `wellFormedVersions` merges the two arrays and computes `compatible`; `getVersions` exposes `minHolaVersion`/`compatible`; the `latest` resolution and `mapAppFromVersions` filter to compatible entries (data-model.md `Catalog index entry`).
- [x] T017 [US2] In packages/server/src/services/core/deployment.ts `enrichUpdateInfo`, filter catalog entries with `compatible === false` out before `newestEligibleVersion`. One-line edit, so no update is offered that the host cannot install.
- [x] T018 [P] [US2] apps: add `minHolaVersion` (pattern) at the root of schemas/manifest.schema.json, localized. Also add `ingress.largeUploads` (boolean) there.
- [x] T019 [P] [US2] apps: in schemas/catalog.schema.json, add `gatedVersions` (array of version entries with `minHolaVersion` required) and optional `minHolaVersion` on version entries, and relax `versions.minItems` to 0.
- [x] T020 [US2] apps: add `checkMinHolaVersion` to bin/validate-manifest.mjs. It applies the same regex as `isValidHolaVersion` and uses a required-class `since` table (empty today, documented). It errors on a malformed floor.
- [x] T021 [US2] apps: in bin/build-catalog.sh, emit floor-declaring package versions into `gatedVersions[]` and carry forward the newest floor-free `versions[]` entry from the existing catalog.json (contracts/catalog-index.md). Also update bin/validate-catalog.mjs if it checks keys.
- [x] T022 [US2] apps: add bin/build-catalog.selftest.sh, an offline temp-tree selftest covering floor-free, gated-with-carry-forward and gated-new-app cases.
- [x] T023 [P] [US2] Docs. Write the feature-class table and the old-host policy into:
  - apps: README.md (manifest table + new section) and .claude/skills/create-app/SKILL.md;
  - hola: a new short catalog-author section in docs/ARCHITECTURE.md.

## Phase 5: User Story 3 — renamed/second installs get their own URL (P1)

**Independent test**: token-prefill tests (draft + deployment) and a provisioner redirect test.

- [x] T024 [US3] Update packages/server/src/__tests__/drafts/token-prefill.test.ts to the new contract: the draft keeps `${HOLA_APP_HOST}` literal while `${HOLA_BASE_DOMAIN}` still resolves. This is a deliberate contract change per FR-011; it replaces an assertion of the old behaviour, it does not weaken one. Add a test that an operator-typed literal survives.
- [x] T025 [P] [US3] Test in packages/server/src/__tests__/deployments/named-install-host.test.ts:
  - a deployment created with name `budget` (and a second `vault-family` instance) materializes `.env` and compose with `https://budget.<base>` / `vault-family.<base>`;
  - zero occurrences of the app-id host;
  - provisioner `buildRedirectUris` for an actual-budget-shaped `redirectPath` yields `https://budget.<base>/openid/callback`.
- [x] T026 [US3] In packages/server/src/services/core/draft.ts `resolvePlatformTokens`, resolve only `BASE_DOMAIN_TOKEN` and update the doc comment.
- [x] T027 [US3] Web: give packages/web/src/components/ui/fields/ParamField.tsx an optional `preview` prop. In InstallWizard.tsx, pass a preview when the value contains `${HOLA_APP_HOST}`: `value.replaceAll(token, availability.host)`, shown only when the host is known. Test in packages/web/src/__tests__/pages/InstallWizard.hostPreview.test.tsx.
- [x] T028 [US3] CLI: in packages/cli/src/lib/deploy-flow.ts, print `Host: <host>` before create, using `sdk.deployments.subdomainAvailable(slug)` (best-effort; skipped if the call fails). Covered by the T031 test.

## Phase 6: User Story 4 — preflight judges the intended install (P2)

**Independent test**: packages/server/src/__tests__/drafts/preflight-intended.test.ts.

- [x] T029 [P] [US4] Test in packages/server/src/__tests__/drafts/preflight-intended.test.ts, using `RealValidationService` with a routing mock holding `remo.<base>`:
  - name `remo-beta` → routing passes for `remo-beta.<base>`;
  - no name → routing fails as today;
  - the instance hook reports fail without the override and pass with it, or when `multiInstance`.
- [x] T030 [US4] Server changes:
  - `ValidationService.preflightCheck(draft, files, intended?)` uses `deriveSubdomain(intended.name, appId)` for routing and adds the `instance` check via an optional `instanceCheck` dependency (packages/server/src/services/core/validation.ts);
  - `DraftService.preflightCheck(draftId, intended?)` forwards it (Real and Mock, draft.ts);
  - the route reads an optional JSON body (packages/server/src/server.ts);
  - deployment.ts exposes `checkInstance(appId, multiInstance, allowMultiple, channel, channelPublished)`, which returns the guard verdict without throwing and wraps `assertInstanceAllowed` with the draft's channel and channelPublished, so preflight and create cannot disagree;
  - the wiring lives in services/simple-factory.ts.
- [x] T031 [US4] Pass the intended install through every client:
  - SDK: `drafts.preflight(draftId, body?)` in packages/sdk/src;
  - CLI: deploy-flow passes `{name, allowMultiple}`, and the install command passes the `--name`/`--as` value;
  - web: useDraftValidation, sdk-adapter, api.ts and InstallWizard pass `{ name: instanceName, allowMultiple }`.

  Tests: packages/cli/src/__tests__/deploy-flow-preflight.test.ts (the body is sent) and a web hook test.

## Phase 7: User Story 5 — scoped large uploads (P2)

**Independent test**: packages/server/src/__tests__/routing/upload-lane.test.ts.

- [x] T032 [P] [US5] Test in packages/server/src/__tests__/routing/upload-lane.test.ts:
  - lane on + declaring rule: the router and outpost/bypass routers are on `[websecure, uploads]`; the TCP router uses `HostSNI` with passthrough; the shared TCP service carries proxyProtocol v2 and `127.0.0.1:8443`;
  - a non-declaring rule is unchanged;
  - a held declaring rule emits nothing;
  - lane off: no `tcp` key, and a warning;
  - no declaring rules: output byte-identical to before (snapshot of an existing case).
- [x] T033 [US5] Implement the lane in packages/server/src/services/core/routing.ts (contracts/traefik-upload-lane.md); read `HOLA_INGRESS_UPLOAD_LANE` once at construction.
- [x] T034 [US5] In packages/server/src/services/core/deployment.ts, `buildReleaseFromDraft` (Real) sets `metadata.largeUploads: true` from the finalized manifest, and `routingRuleFor` sets `largeUploads` on the rule from the active release metadata. Narrow edits.
- [x] T035 [US5] Add the uploads entrypoint flags and the server env `HOLA_INGRESS_UPLOAD_LANE=on` to packages/compose/docker-compose.yml and packages/compose/docker-compose.dns01.yml, with comments. Leave the dev overlay untouched.
- [x] T035a [P] [US5] Static-config test packages/server/src/__tests__/compose/upload-lane-static.test.ts: parse packages/compose/docker-compose.yml and docker-compose.dns01.yml; assert the `uploads` entrypoint binds `127.0.0.1:8443`, has readTimeout `3600s` and trusts PROXY protocol only from 127.0.0.1/32, is never in `ports:`, the server env sets `HOLA_INGRESS_UPLOAD_LANE=on`, and no `entrypoints.websecure.transport` / `entrypoints.web.transport` flag exists (public limits unchanged, FR-021, SC-005).
- [x] T036 [P] [US5] apps: add `"largeUploads": true` under `ingress` for src/immich and src/paperless-ngx with patch bumps (manifest version + package.json), and `"multiInstance": true` for src/webtop with a patch bump; update each README note if one lists manifest flags.

## Phase 8: User Story 6 — Tailscale labelled and record complete (P2)

- [x] T037 [P] [US6] Web test in packages/web/src/__tests__/components/TailscaleIngressCard.experimental.test.tsx: the card renders an "Experimental" badge and the pending-validation line.
- [x] T038 [US6] Add the Experimental badge and line in packages/web/src/components/TailscaleIngressCard.tsx.
- [x] T039 [US6] CLI: prefix the `[Experimental]` description and help in packages/cli/src/commands/deployments/tailscale.ts and its registration in packages/cli/src/index.ts; assert it in packages/cli/src/__tests__/tailscale.test.ts.
- [x] T040 [US6] Docs: add an Experimental banner to docs/TAILSCALE_INGRESS.md (no "supported" claims) and the experimental wording to its mentions in README.md and docs/ARCHITECTURE.md.
- [x] T041 [US6] Rebuild specs/010-tailscale-ingress/validation.md (data-model.md `Validation record row`):
  - all existing rows plus P1–P9 (positive policy, negative policy, companion restart, re-approval, HTTPS cert, private-only fail-closed, cleanup, no access to other apps, tagged identity incl. an untagged key + `--advertise-tags`, auth-mode limits);
  - every row NOT RUN with exact steps;
  - a preamble: authorized disposable tailnet only, never the owner's production tailnet.
- [x] T042 [P] [US6] Routing test (in the upload-lane test file): a held host gets no HTTP or TCP route even when it declares large uploads. Confirm the existing FR-A3 refusal test exists (`TAILSCALE_ONLY_UNSUPPORTED_AUTH`), and cite it in validation.md.

## Phase 9: Polish, ledger, deferred issues

- [x] T043 Add one architecture bullet to CLAUDE.md (platform floor + gated index + upload lane + preserved app-host token). The SPECKIT pointer is already updated.
- [x] T044 Run the full hola gate: `bun run lint && bun run typecheck && bun run test && bun run build`, and `bun audit`. Run the apps validators plus the selftest. Record the counts.
- [x] T045 Deferred issues. Search for duplicates first with `gh api -X GET search/issues -f q='repo:try-hola/hola <terms>'`, then file only the ones that are missing:
  - (a) an operator override for the upload-lane window with enforced bounds;
  - (b) automated cross-repo manifest-field agreement between the server coercers and the apps schema;
  - (c) VM qualification of the upload lane with real Immich/Paperless uploads (references #623);
  - (d) apps#84 is already tracked: comment nothing, and list it as blocked on the next hola release.

  Bodies end with the Claude Code footer.
- [x] T046 Ledger, docs/release/ledger.json tasks 12, 14, 20 and 25 only:
  - add hermetic `pass` evidence (sha, command, environment, date);
  - add blockers: real VM named-install/OIDC verification (20); real uploads (25); real tailnet (14); apps#84 release gating and old-host VM pair (12);
  - set status `In progress`.

  Then run `bun run --cwd packages/release ledger render` and `ledger check`.

## Dependencies

- Phase 2 → US1, US2 (shared types and helper).
- US1 → US2 (US2's catalog reader shares the `catalog.ts` edits; do them in sequence).
- US3, US4, US5 and US6 are independent of each other and of US1/US2 (US5 uses T003's rule type).
- Phase 9 last.

## Parallel examples

- After T004: T005, T006, T007, T008 and T015 (different test files).
- apps T018, T019 and T036 in parallel; then T020 → T021 → T022.
- Web T014, T027, T037 alongside server work.

## Implementation strategy

MVP = Phase 2 + US1 + US2 (task 12, the P0 safety property). Then US3 + US4 (task 20), US5 (task 25) and US6 (task 14). Each story is shippable alone; the ledger reflects whichever stories have landed.

## Implementation notes

Several planned test files were folded into neighbouring ones that already had the fixtures they needed. The coverage is the same:

| Task | Planned file | Where the tests live |
| --- | --- | --- |
| T006 | `catalog/manifest-min-hola-version.test.ts` | `catalog/gated-versions.test.ts`, under "version detail" |
| T008 | `drafts/finalize-platform-compat.test.ts` | `deployments/platform-compat-enforcement.test.ts`, the finalize cases |
| T014, T027 | `InstallWizard.platformCompat.test.tsx`, `InstallWizard.hostPreview.test.tsx` | `packages/web/src/__tests__/pages/InstallWizard.compat.test.tsx` |
| T017 | (no dedicated test planned) | `deployments/update-info.test.ts`: "a version this host cannot run is never offered as an update" |
| T035a | `compose/upload-lane-static.test.ts` | `routing/upload-lane-compose.test.ts` |
| T037 | `components/TailscaleIngressCard.experimental.test.tsx` | `pages/DeploymentDetail.test.tsx`: "is labelled experimental, off and on" |

Deferred issues filed under T045:
- try-hola/hola#641: bounded operator override for the upload-lane timeout.
- try-hola/hola#642: automated cross-repo agreement of manifest fields.
- try-hola/hola#643: real Immich and Paperless upload qualification.
- try-hola/apps#247: a floor declared only in a registry pre-release's own manifest.

try-hola/apps#84 is tracked as a ledger blocker on task 12. It needs a released Hola that contains this spec.
