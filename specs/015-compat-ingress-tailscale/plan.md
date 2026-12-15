# Implementation Plan: Version compatibility, named installs, scoped large uploads and Tailscale validation

**Branch**: `015-compat-ingress-tailscale` | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/015-compat-ingress-tailscale/spec.md`

## Summary

Four readiness tasks (12, 14, 20, 25), two repositories (try-hola/hola, try-hola/apps), no new dependencies.

1. **Platform floor (task 12).** The bundle manifest gains `minHolaVersion`.
   - One pure check lives in `@hola/shared` (`checkPlatformCompat`).
   - One server module, `services/core/platform-compat.ts`, resolves the running version and provides `assertPlatformCompat`, which throws a typed `ValidationError`.
   - `catalog.ts` reads the floor from the bundle manifest (authoritative) and from the catalog index (advisory, used to select `latest` before a pull).
   - The floor is carried draft → finalized manifest. It is enforced at preflight, finalize, `createFromDraft` and `promote`, through one-line calls.
   - Old hosts are protected by the index layout. The apps `build-catalog.sh` puts floor-declaring versions in a per-app `gatedVersions[]`, which pre-enforcement servers never read. `versions[]` keeps the newest floor-free release.
2. **Named installs (task 20).**
   - The draft stops resolving `${HOLA_APP_HOST}`: one function in `draft.ts`. Materialization's existing `rule.host` substitution then decides it.
   - The wizard previews the token using the live subdomain-availability host; the CLI prints the host.
   - Preflight accepts `{ name?, allowMultiple? }`, so the routing check and a new `instance` check judge the intended install. Touched: `validation.ts`, `draft.ts`, the route in `server.ts`, the SDK, the CLI `deploy-flow.ts` and the web hook.
   - apps: webtop declares `multiInstance`.
3. **Scoped large uploads (task 25).**
   - `ingress.largeUploads: true` is carried as a release flag (`release.metadata.largeUploads`) and lands on the routing rule.
   - The lane exists only when the stack advertises it: `HOLA_INGRESS_UPLOAD_LANE=on`, set in the same compose file that defines the entrypoint.
   - With the lane advertised, `renderDynamicConfig` also puts that host's routers on the `uploads` entrypoint.
   - It emits a TLS-passthrough TCP router `HostSNI(host)` on `websecure`, pointing at the loopback-only `uploads` entrypoint. That entrypoint uses PROXY protocol v2 and a readTimeout fixed at 3600s.
   - The public entrypoint is untouched.
   - apps: Immich and Paperless-ngx declare the flag.
4. **Tailscale (task 14).** No code redesign.
   - `validation.md` is rebuilt with Environment, Date, Result and Steps for every case; all are NOT RUN.
   - The Experimental label goes on `TailscaleIngressCard`, the CLI `tailscale` help and `docs/TAILSCALE_INGRESS.md`, plus the README and ARCHITECTURE mentions.
   - Hermetic tests re-assert fail-closed behaviour and auth-mode refusal.
5. **Ledger and docs.**
   - Ledger tasks 12/14/20/25 get evidence and blockers.
   - Catalog-author docs gain the required-vs-optional table.
   - CLAUDE.md gets a short architecture note and the SPECKIT pointer.

## Technical Context

**Language/Version**: TypeScript on Bun 1.3.14 for server, shared, sdk, cli and release. React + Vite for web. Node ≥ 18 ESM scripts and Bash for the apps repo's `bin/`.

**Primary Dependencies**: None new. Uses `compareVersions` (`@hola/shared`), `yaml` (already used by the routing render) and `ajv-cli` (already used via `npx` in apps CI).

**Storage**: Existing JSON records.
- The finalized draft manifest gains `minHolaVersion?` and `largeUploads?`.
- The release record gains `metadata.largeUploads?`.
- The catalog index gains `apps[].gatedVersions[]` and `versions[].minHolaVersion?`.

**Testing**:
- `bun:test` for server, shared (via server tests), cli and release; vitest for web.
- The apps repo has no test runner. Its validator and builder are exercised by running them against fixtures.
- A new `bin/build-catalog.selftest.sh` uses `CATALOG_PRERELEASES=skip` and a temp tree.

**Target Platform**: A Linux host running the compose stack (Traefik v3.5); the developer devcontainer for tests.

**Project Type**: Monorepo web service + SPA + CLI; catalog repo.

**Performance Goals**: No new per-request work.
- The compatibility check is one string compare per enforcement point.
- The routing render cost is unchanged apart from one more router per declaring app.

**Constraints**:
- Fail closed on a malformed floor or an unknown running version.
- Never touch the public entrypoint's limits.
- Smallest edits in shared hot files (`deployment.ts`, manifest schema, `CLAUDE.md`, `ledger.json`).
- No Docker, VM or tailnet here: real-host cases are blockers.

**Scale/Scope**: Single host, single operator; ~22 catalog apps.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Assessment |
|---|---|
| I. Traefik default ingress; second path platform-owned | PASS. The upload lane is still Traefik: a TCP router on `websecure` hands TLS to a second entrypoint *inside the same Traefik*. That entrypoint is bound to `127.0.0.1` and never published. No host port, no app-declared path, no bypass of Traefik. Held (tailscale-only) hosts get nothing. Tailscale itself is unchanged. |
| II. Remote catalog as single source; per-app metadata from the bundle manifest | PASS, with a note. The **authoritative** floor is the bundle manifest's. The index copy (`gatedVersions[].minHolaVersion`) is advisory: it decides only which version is *offered* and auto-selected, never whether one may activate. `build-catalog.sh` generates it from the same manifest, so the two cannot drift. `MockCatalogService` stays empty. |
| III. Async deploy lifecycle | PASS. Every new refusal happens synchronously in a request handler *before* a job is enqueued. Nothing moves into the job. |
| IV. Real/Mock pairs | PASS. No new service. The new server module is a pure helper plus a running-version resolver with an injectable override. `MockDraftService.preflightCheck` accepts the optional argument. |
| V. Generic cross-app primitives | PASS. `largeUploads` and `minHolaVersion` are generic manifest declarations; there is no per-app logic. |
| VI. Auth platform-agnostic, default-on | PASS. Lane routers carry the identical middleware chain: identity strip, forward-auth, identity secret, bypass routers. |
| VII. Quality gates | PASS. hola runs lint, typecheck, test and build. The apps validators run against every manifest. The ledger is re-rendered. |

Post-design re-check: unchanged (PASS).

## Project Structure

### Documentation (this feature)

```text
specs/015-compat-ingress-tailscale/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── manifest-fields.md      # minHolaVersion, ingress.largeUploads, feature classes
│   ├── catalog-index.md        # gatedVersions[] layout and reader rules
│   ├── api.md                  # preflight body, error codes, version-detail fields
│   └── traefik-upload-lane.md  # static + dynamic config shape
└── tasks.md
```

### Source Code (repository root)

```text
try-hola/hola
packages/shared/src/index.ts                         # checkPlatformCompat, isValidHolaVersion, types
packages/server/src/services/core/platform-compat.ts # NEW: runningHolaVersion(), assertPlatformCompat(), compatibleOnly()
packages/server/src/services/core/catalog.ts         # read floor + largeUploads from manifest; merge gatedVersions; latest = newest compatible
packages/server/src/services/core/draft.ts           # stop resolving APP_HOST at seed; carry minHolaVersion/largeUploads; finalize gate; preflight(intended)
packages/server/src/services/core/validation.ts      # preflight: platform-compat, intended-name routing, instance check
packages/server/src/services/core/deployment.ts      # narrow edits: create/promote gate, release flag, routing-rule flag, update filter, preflight instance hook
packages/server/src/services/core/routing.ts         # upload lane render (entryPoints + tcp passthrough), lane env
packages/server/src/server.ts                        # preflight route reads optional JSON body
packages/sdk/src/                                     # drafts.preflight(draftId, body?)
packages/cli/src/lib/deploy-flow.ts                  # pass name/allowMultiple to preflight; print host
packages/cli/src/commands/install/install.ts         # print "Requires Hola ≥ X" for an incompatible resolved version
packages/cli/src/commands/deployments/tailscale.ts   # Experimental in help
packages/web/src/hooks/useDraftValidation.ts         # preflight(draftId, intended)
packages/web/src/utils/sdk-adapter.ts, api.ts        # pass-through
packages/web/src/pages/InstallWizard.tsx             # pass intended name/override; host preview; floor notice
packages/web/src/components/ui/fields/ParamField.tsx # optional `preview` line
packages/web/src/components/TailscaleIngressCard.tsx # Experimental badge + pending-validation line
packages/compose/docker-compose.yml, docker-compose.dns01.yml # uploads entrypoint flags + server env
docs/TAILSCALE_INGRESS.md, docs/ARCHITECTURE.md, README.md, catalog-author doc
specs/010-tailscale-ingress/validation.md            # rebuilt record
docs/release/ledger.json + LEDGER.md                 # tasks 12/14/20/25
CLAUDE.md                                            # SPECKIT pointer + one architecture bullet

try-hola/apps
schemas/manifest.schema.json   # + minHolaVersion (root), + ingress.largeUploads
schemas/catalog.schema.json    # + gatedVersions[], versions[].minHolaVersion
bin/validate-manifest.mjs      # + checkMinHolaVersion (same rule as the server)
bin/build-catalog.sh           # gatedVersions emission + floor-free carry-forward
bin/build-catalog.selftest.sh  # NEW offline selftest
README.md, .claude/skills/create-app/SKILL.md   # feature classes + old-host policy
src/webtop (multiInstance), src/immich + src/paperless-ngx (ingress.largeUploads): patch bumps
```

**Structure Decision**: Existing monorepo layout. New logic goes in new modules (`platform-compat.ts`, lane helpers inside `routing.ts`); shared hot files get call sites only.

## Phase 0 / Phase 1 outputs

- [research.md](./research.md): decisions R1–R10.
- [data-model.md](./data-model.md): entities and validation rules.
- [contracts/](./contracts/): external contracts.
- [quickstart.md](./quickstart.md): runnable hermetic validation, plus the real-host steps.

## Dependencies on sibling prompts (interfaces)

- **Needs from 04 (spec 014, draft activation and locks):** nothing blocking. This spec adds `assertPlatformCompat(manifest.minHolaVersion)` as one call in `createFromDraft`'s guard block, and one in `promote` before any capture. If 04 restructures activation, it should keep a single "before any state" guard site and call `assertPlatformCompat` there.
- **Offered to 02/04:** `checkPlatformCompat(running, floor)` in `@hola/shared` and `assertPlatformCompat(floor, running?)` on the server. Error `details.code` is one of `HOLA_VERSION_TOO_OLD`, `MIN_HOLA_VERSION_MALFORMED`, `HOLA_VERSION_UNKNOWN`.
- **Shared with 02 (manifest schema):** this branch adds two properties (`minHolaVersion` at the root, `largeUploads` under `ingress`) and one validator function. The merge is their union.

## Complexity Tracking

| Choice | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| A second Traefik entrypoint reached by TLS passthrough | Traefik's request-read window is per-entrypoint only. This is the only way to give ONE host a longer window. | Raising the public entrypoint's `readTimeout` weakens slow-request protection for every app, the dashboard and the API (FR-021). The buffering middleware caps and spools the body; it does not lengthen the read window. |
| `gatedVersions[]` beside `versions[]` | Old hosts ignore `minHolaVersion`; only what they are *shown* can protect them. | Documentation alone leaves the newest version installable on old hosts, which is exactly the silent loss the prompt forbids. A client-side CLI compare cannot see a floor that an old server never returns. |
