# Implementation Plan: Safe lifecycle, backup concurrency and replacement-host disaster recovery

**Branch**: `014-safe-lifecycle-recovery` | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/014-safe-lifecycle-recovery/spec.md`

## Summary

Close the remaining lifecycle data-safety gaps found on VMs and in review (readiness tasks 07–11). The approach is localized hardening of existing seams, not a redesign:

- **Refusal before activation**: `VERSION_NOT_FOUND` becomes a hard draft error; install/promote refuse artifacts with no compose (`RELEASE_INCOMPLETE`); the upgrade-path check fails closed on unorderable constraint versions.
- **One lock discipline**: `JobService` gains a bounded/non-blocking `tryRunExclusive`; the `backup@1` broker runs every hook under the participant's own lock, one lock at a time (deadlock-free by construction), skipping busy apps and reporting them truthfully; finalize/expiry share a single in-process owner and clear the persisted open marker only after their hooks (hola#637); promote/rollback move the pointer and enqueue under the lock (hola#538's property).
- **Never destroy before landing**: `snapshot-fs.ts` gets one durable move (`moveDirDurable`: rename, or copy, verify, flush, rename, remove on `EXDEV`) used by both `restoreTarGzInto` and a staged `landDirInto`; snapshot archives 0600 in 0700 directories.
- **Truthful restart**: `loadFromStorage` reconciles transient statuses from Docker; the open prepare's expiry is re-armed; a once-per-boot health pass enqueues one restart for unhealthy apps (apps#134).
- **Bounded work**: a per-job deadline in the queue frees the slot (lock held until settle); `composePull` runs through a bounded spawn that settles on exit; free-space preflight; opt-in image retention with a pure planner.
- **DR**: `docs/DISASTER_RECOVERY.md` plus VM drill steps; the drill is recorded as a ledger blocker.

## Technical Context

**Language/Version**: TypeScript on Bun 1.3.14 (server); web unchanged

**Primary Dependencies**: existing only: `node:child_process`, `node:fs/promises` (`statfs`), Docker CLI via `DockerService`

**Storage**: Hola data volume (`StorageService`: deployments, releases, `config/backup-broker.json`); apps bind root (app data roots, `.hola/<id>/env.json`)

**Testing**: `bun test` (server unit tests, hermetic via Mock/Real seams); Docker-gated `*.it.ts` stay out of the default suite

**Target Platform**: Linux server container on a single Docker host

**Project Type**: Bun monorepo: server API + CLI + web + shared types

**Performance Goals**: No regression in fleet parallelism (locks stay keyed per deployment); the broker never waits on unrelated apps

**Constraints**: Minimal edits in shared hot files (`deployment.ts`, shared schema, `CLAUDE.md`, ledger); no change to compose networking or grants (spec 012); no Docker or VM in this environment

**Scale/Scope**: Single host, tens of deployments, at most 2 concurrent jobs by default

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Notes |
|---|---|---|
| I. Traefik default ingress | Pass | No ingress change |
| II. Remote catalog single source | Pass | The `VERSION_NOT_FOUND` refusal strengthens it: no placeholder release when the catalog says the version does not exist |
| III. Async deploy lifecycle | Pass | Promote and rollback still only enqueue; the lock wraps pointer move + enqueue. The pre-upgrade capture at promote is existing behaviour (#524); the disk preflight added before it is a read. Boot-heal enqueues ordinary `restart` jobs |
| IV. Real/Mock pairs | Pass | New `JobService.tryRunExclusive` and `DockerService.composeHealth`/`removeImage` get Mock implementations; no new service |
| V. Generic cross-app primitives | Pass | Broker locking is generic over participants; boot-heal is generic over deployments (no Postiz special case) |
| VI. Auth platform-agnostic | Pass | The runbook covers Authentik restore *and* reprovisioning through the existing provisioner |
| VII. Quality gates | Pass | Full gate + selftests before the PR; `*.it.ts` stay Docker-gated |

Post-design re-check: Pass (no new violations).

## Project Structure

### Documentation (this feature)

```text
specs/014-safe-lifecycle-recovery/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── broker-finalize.md
│   └── error-codes.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/shared/src/index.ts                       # checkUpgradePath fail-closed; finalize result `reason`
packages/server/src/services/core/
├── jobs.ts                                        # tryRunExclusive, per-job deadline, Mock parity
├── draft.ts                                       # VERSION_NOT_FOUND rethrow
├── catalog.ts                                     # Mock: NO_OCI_REF for "no bundle" (keeps the dev fallback)
├── snapshot-fs.ts                                 # moveDirDurable, staged landDirInto, 0600 archives
├── backup-broker-state.ts                         # ran/skipped participations on the open record
├── docker.ts                                      # bounded spawn for pull, composeHealth, removeImage
├── disk-preflight.ts            (new)             # statfs free-space check
├── image-retention.ts           (new)             # pure retention planner
├── startup-reconcile.ts         (new)             # pure status-from-Docker decision + boot-heal selection
└── deployment.ts                                  # narrow call sites only
packages/server/src/__tests__/lifecycle/ (new)     # fault-injection suites (see tasks.md)
docs/DISASTER_RECOVERY.md        (new)
docs/release/ledger.json, LEDGER.md                # tasks 07–11 evidence + blockers
CLAUDE.md                                          # SPECKIT pointer + one architecture note
```

**Structure Decision**: Existing monorepo layout. New logic goes in small new modules under `services/core/` as pure, unit-testable functions; `deployment.ts` only gains call sites.

## Complexity Tracking

No constitution violations.
