# Tasks: Safe lifecycle, backup concurrency and replacement-host disaster recovery

**Input**: Design documents from `specs/014-safe-lifecycle-recovery/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: Requested (spec FR-060, SC-001). Within each story, tests come first and must fail before the change.

Test commands: `bun --cwd packages/server test <files>`; full gate `bun run lint && bun run typecheck && bun run test && bun run build`.

## Phase 1: Setup

- [x] T001 Create the test directory `packages/server/src/__tests__/lifecycle/` with a shared fixture helper `packages/server/src/__tests__/lifecycle/harness.ts` (temp storage dir, `RealJobService` over the in-memory test database used by existing job tests, `MockDockerService` subclass with controllable `composeExec`/`composePs`/`composeHealth`, a stub draft service, a `RealDeploymentService` factory, and a manual scheduler for timers)

## Phase 2: Foundational (blocking)

- [x] T002 Add `tryRunExclusive<T>(deploymentId, waitMs, fn): Promise<{ ran: true; value: T } | { ran: false }>` to `JobService`; implement in `DeploymentLocks` (timed `acquire` that removes its waiter on timeout) and `RealJobService` (calls `tick()` after release), and in `MockJobService` (always runs) in `packages/server/src/services/core/jobs.ts`
- [x] T003 [P] Unit tests for T002 in `packages/server/src/__tests__/lifecycle/locks.test.ts`: free key runs; held key with `waitMs=0` returns `{ran:false}` without running; held key released within the wait runs after the holder; timed-out waiter does not later acquire (no leaked hand-off); a different key is unaffected
- [x] T004 Add to `DockerService` (Real + Mock) in `packages/server/src/services/core/docker.ts`: `composeHealth(projectPath, projectName)` returning `{ services: Array<{ name; state; status; exitCode? }> }` from `ps -a --format json` and THROWING when Docker cannot be asked (unknown is not absent), and `removeImage(ref)` (`docker image rm`, never `-f`). Mock: configurable result arrays; also add the methods to every test-local `DockerService` fake that implements the interface directly (constitution IV; typecheck)

## Phase 3: User Story 1 - Refuse missing versions; keep the active release (P1) 🎯 MVP

**Goal**: No release is cut or activated for a version the catalog does not list or for compose-less artifacts; upgrade paths fail closed.
**Independent Test**: `bun --cwd packages/server test src/__tests__/lifecycle/version-refusal.test.ts src/__tests__/shared/upgrade-path.test.ts`

- [x] T005 [P] [US1] Test: `RealDraftService.createDraft` with a catalog stub whose `getVersionDetail` throws `BundleUnavailableError('VERSION_NOT_FOUND')` rejects with code `VERSION_NOT_FOUND` for install and for an upgrade draft; `NO_OCI_REF` still falls back, in `packages/server/src/__tests__/lifecycle/version-refusal.test.ts`
- [x] T006 [P] [US1] Test: promote with an unlisted version (draft creation refused) and promote of a finalized draft with empty `composeOverride` (`RELEASE_INCOMPLETE`) leave `currentReleaseId`, `version`, the release map and the job list unchanged; same for `createFromDraft`, in `packages/server/src/__tests__/lifecycle/version-refusal.test.ts`
- [x] T007 [P] [US1] Test: `checkUpgradePath` refuses `upgrade-path-unverifiable` when meta declares `minFromVersion`/`waypoints` and from/to/waypoint is missing or unorderable; unconstrained metas still pass, in `packages/server/src/__tests__/shared/upgrade-path.test.ts`
- [x] T008 [US1] Rethrow `VERSION_NOT_FOUND` in `getDraftDefaults` (keep `NO_OCI_REF` fallback; update the comment) in `packages/server/src/services/core/draft.ts`; switch `MockCatalogService.getVersionDetail`/`getVersionDetailByRef` to `NO_OCI_REF` in `packages/server/src/services/core/catalog.ts`; update the `unavailable` stub in `packages/server/src/__tests__/deployments/persistence.test.ts` to `NO_OCI_REF` (same subject: the placeholder path)
- [x] T009 [US1] Add a `RELEASE_INCOMPLETE` refusal (ValidationError 400, `details.code`) for non-null artifacts without a non-empty `composeOverride` at the top of `promote` and `createFromDraft` (before any staging) in `packages/server/src/services/core/deployment.ts`
- [x] T010 [US1] Fail closed in `checkUpgradePath` (`code: 'upgrade-path-unverifiable'`, widen `UpgradePathResult.code`) in `packages/shared/src/index.ts`
- [x] T011 [US1] Regression test "rollback after migration": rollback across a `preUpgradeBackup: required` boundary without `restoreData`/`imageOnly` is refused and nothing moves; data-aware rollback with no snapshot fails the job (confirm existing coverage, add if missing) in `packages/server/src/__tests__/lifecycle/version-refusal.test.ts`

## Phase 4: User Story 2 - Backups never capture an app mid-upgrade (P1)

**Goal**: Broker hooks run under per-participant locks; skips are reported; finalize/expiry own cleanup exactly once and crash-safely; promote/rollback move pointers under the lock.
**Independent Test**: `bun --cwd packages/server test src/__tests__/lifecycle/broker-locks.test.ts src/__tests__/lifecycle/broker-ownership.test.ts src/__tests__/lifecycle/pointer-lock.test.ts`

- [x] T012 [P] [US2] Test (backup during upgrade): with participant A's lock held, prepare runs B's preHook only, A is never exec'd, job log names A skipped (busy); finalize returns `ok:false` with A `reason: skipped-at-prepare`, in `packages/server/src/__tests__/lifecycle/broker-locks.test.ts`
- [x] T013 [P] [US2] Test (uninstall during backup): while a prepare is executing A's preHook (exec stub awaits a gate), `deleteDeployment(A)` rejects `DEPLOYMENT_BUSY`; after the hook, delete succeeds and finalize reports A `removed`, in `packages/server/src/__tests__/lifecycle/broker-locks.test.ts`
- [x] T014 [P] [US2] Test (failed dump): 3 participations, 2nd preHook fails → job fails, postHooks run for the 1st and 2nd only, 3rd never starts, broker record not open; and a prepare cancelled after its 1st participation runs the 1st postHook only (FR-018), in `packages/server/src/__tests__/lifecycle/broker-locks.test.ts`
- [x] T015 [P] [US2] Test (disturbed): a lifecycle job created for B after the prepare opened → finalize reports B `disturbed`, `ok:false`; and finalize with a participant lock not obtainable within `HOLA_BACKUP_HOOK_LOCK_WAIT_MS` reports `busy`, in `packages/server/src/__tests__/lifecycle/broker-locks.test.ts`
- [x] T016 [P] [US2] Test (hola#637) using `prepareExpiryScheduler`: (a) finalize starts, expiry fires mid-hooks → post-hooks ran once; (b) expiry starts, finalize arrives → post-hooks ran once and finalize returns expiry's results; (c) crash mid-finalize (a new service instance over the same storage while `openSince` is still persisted) → startup re-arms expiry and cleanup runs; `openSince` is cleared only after hooks, in `packages/server/src/__tests__/lifecycle/broker-ownership.test.ts`
- [x] T017 [P] [US2] Test (#538): a promote/rollback issued while a job for the deployment is running cannot move `currentReleaseId` until that job settles (pointer observed constant across the job), in `packages/server/src/__tests__/lifecycle/pointer-lock.test.ts`
- [x] T018 [US2] Extend `BackupBrokerState` with `ran?`/`skipped?` (data-model.md `BackupBrokerState.ran`, `BackupBrokerState.skipped`) in `packages/server/src/services/core/backup-broker-state.ts`; add optional `reason` to the finalize result entry (data-model.md `ContractBackupFinalizeResponse.results[].reason`) in `packages/shared/src/index.ts`
- [x] T019 [US2] Rework `runContractBackupPrepare` to run each preHook via `tryRunExclusive(id, 0)`, skip busy/removed participations with job-log lines, keep FR-006/FR-007 fail-closed cleanup under locks, and pass `ran`/`skipped` to `openPrepare` in `packages/server/src/services/core/deployment.ts`
- [x] T020 [US2] Implement single-owner finalize/expiry (`prepareOwner`), post-hooks under `tryRunExclusive(id, HOLA_BACKUP_HOOK_LOCK_WAIT_MS)`, `removed`/`busy`/`disturbed`/`skipped-at-prepare` reasons, clear `openSince` only after hooks, and `rearmOpenPrepare()` called from `loadFromStorage` in `packages/server/src/services/core/deployment.ts`
- [x] T021 [US2] Wrap promote's capture + build/stage + `promoteRelease` + `createJob`, and rollback's `promoteRelease` + display sync + `createJob`, in `jobService.runExclusive(deploymentId, …)`; keep the runtime target guard, in `packages/server/src/services/core/deployment.ts`

## Phase 5: User Story 3 - Restores never destroy before landing (P1)

**Goal**: Staged `landDirInto`; durable cross-filesystem moves; snapshot permissions.
**Independent Test**: `bun --cwd packages/server test src/__tests__/lifecycle/snapshot-fs-faults.test.ts`

- [x] T022 [P] [US3] Tests via an injected `FsOps` seam in `packages/server/src/__tests__/lifecycle/snapshot-fs-faults.test.ts`: `landDirInto` into a non-empty dest with failing rename / failing cp / failing verify leaves dest byte-identical and src present; EXDEV path copies to a partial sibling, verifies, renames, then removes src; partial copy failure leaves no partial; `restoreTarGzInto` with a corrupt archive and with an EXDEV staging failure leaves dest identical; `tarGzipDir` output is mode 0600
- [x] T023 [US3] Implement `FsOps`, `moveDirDurable`, `verifyTreeCopy`, `flushDir`, staged `landDirInto(src, dest, stagingParent?, ops?)`, use `moveDirDurable` in `restoreTarGzInto`, and 0600 archives in `tarGzipDir`, in `packages/server/src/services/core/snapshot-fs.ts`
- [x] T024 [US3] Update the `landDirInto` call site to pass the platform staging parent, chmod the snapshot directory 0700 in `writeSnapshotMeta`, and tighten surviving snapshot dirs/archives (0700/0600, best effort) in `pruneSnapshots`, in `packages/server/src/services/core/deployment.ts`

## Phase 6: User Story 4 - Truthful state after crash or reboot (P2)

**Goal**: Rehydration reconciles transient statuses; one restart for unhealthy apps after boot.
**Independent Test**: `bun --cwd packages/server test src/__tests__/lifecycle/startup-reconcile.test.ts`

- [x] T025 [P] [US4] Tests (killed server, host reboot) in `packages/server/src/__tests__/lifecycle/startup-reconcile.test.ts`: pure `decideReconciledStatus` table (running/stopped/none/unreachable/queued) per data-model.md "Reconciliation decision"; seeded `installing` record on disk + Mock Docker → reconciled and persisted with a deployment-log line (fails if the reconcile is removed); pure `selectBootHealTargets`; `bootHealthPass` enqueues exactly one restart for an unhealthy running deployment, none for healthy/stopped/error/busy, none when `HOLA_BOOT_HEAL=off`
- [x] T026 [US4] Implement `decideReconciledStatus` and `selectBootHealTargets` in `packages/server/src/services/core/startup-reconcile.ts`
- [x] T027 [US4] Call reconciliation from `loadFromStorage` (after rehydration, before routing reconcile), schedule `bootHealthPass` once per process via an injectable scheduler, in `packages/server/src/services/core/deployment.ts`

## Phase 7: User Story 5 - Full disk and wedged work fail instead of freezing (P2)

**Goal**: Job deadline frees slots; bounded pull; disk preflight; opt-in image retention.
**Independent Test**: `bun --cwd packages/server test src/__tests__/lifecycle/job-deadline.test.ts src/__tests__/lifecycle/bounded-process.test.ts src/__tests__/lifecycle/disk-preflight.test.ts src/__tests__/lifecycle/image-retention.test.ts`

- [x] T028 [P] [US5] Test (unbounded slot occupation) in `packages/server/src/__tests__/lifecycle/job-deadline.test.ts`: never-settling executor → failed with deadline reason; another deployment's job runs; same deployment's next job waits until the stuck executor settles; late success does not overwrite `failed`
- [x] T029 [P] [US5] Test (pull hang) in `packages/server/src/__tests__/lifecycle/bounded-process.test.ts`: `runBounded` on a shell that exits 1 while a background grandchild holds stdout settles within the drain bound with `code: 1`; a sleeping process past `timeoutMs` is killed (TERM then KILL) and settles as timed out
- [x] T030 [P] [US5] Test (full disk) in `packages/server/src/__tests__/lifecycle/disk-preflight.test.ts`: `checkFreeSpace` with injected `statfs` below/above minimum; unreadable path → `unverifiable`; deploy job with low space fails with `INSUFFICIENT_DISK` before `composePull` is called; promote with low space refuses before capture and nothing moves; pull failure fails the job and the active release pointer is unchanged
- [x] T031 [P] [US5] Test in `packages/server/src/__tests__/lifecycle/image-retention.test.ts`: planner never removes active/rollback/other-deployment images, honours N (min 2), parses `image:` keys; disabled when env unset
- [x] T032 [US5] Implement the per-job deadline (injectable timer, `HOLA_JOB_DEADLINE_MS`) in `RealJobService.runJob` in `packages/server/src/services/core/jobs.ts`
- [x] T033 [US5] Implement `runBounded` and use it in `RealDockerService.composePull` in `packages/server/src/services/core/docker.ts`
- [x] T034 [US5] Implement `checkFreeSpace` in `packages/server/src/services/core/disk-preflight.ts`; call it in `runLifecycleJob` before `composePull` and in `promote` before capture (paths: Hola data dir, apps bind root) in `packages/server/src/services/core/deployment.ts`
- [x] T035 [US5] Implement `planImageRetention` + compose image parsing in `packages/server/src/services/core/image-retention.ts`; run it after a successful deploy when `HOLA_IMAGE_KEEP_RELEASES` is set, in `packages/server/src/services/core/deployment.ts`

## Phase 8: User Story 6 - Replacement-host recovery (P2)

**Goal**: Runbook and drill definition; drill recorded as a blocker.
**Independent Test**: Reviewer walk-through of `docs/DISASTER_RECOVERY.md`; drill NOT RUN here.

- [x] T036 [US6] Write `docs/DISASTER_RECOVERY.md` per spec FR-050/FR-051 (inventory, protection, provider-first and restic alternate path, platform, env records at the current spec-012-owned path, apps via restore-on-install, SSO restore or reprovisioning, unavailable data, RPO/RTO table with `NOT RUN`, limitations incl. #499, VM drill steps with `bin/vm-*`)
- [x] T037 [US6] Link the runbook from `docs/OPERATIONS.md`'s "Restoring onto a fresh host" section (one line) and state the provider-self-restore limitation there

## Phase 9: Polish, issues, ledger

- [x] T038 Add one architecture note for this spec to `CLAUDE.md` (lock discipline of the broker, finalize ownership, startup reconciliation, job deadline, bounded pull, durable moves) — concise, appended after the F11 note
- [x] T039 Docker-gated integration test `packages/server/src/__tests__/integration/pull-bounded.it.ts` (beside the other `*.it.ts`, registered in `test:integration`; skipIf no Docker): pull of a nonexistent image settles failed within the timeout, and `composeHealth` reports a crashed service's exit code
- [x] T040 Duplicate-search then file deferred issues with `gh api` (search `repo:try-hola/hola` first): (a) #538 full parameter threading through `materializeCompose`/`provisionAuth`/`writeInstanceMarkers` (blocked on spec 012 ownership); (b) real-Docker full-disk pull reproduction on a VM (#573 root-cause confirmation); (c) the DR drill on disposable VMs (task 11); (d) apps#45 per-app upgrade metadata population if not addressed in apps. Bodies end with the Claude Code footer
- [x] T041 Update `docs/release/ledger.json` tasks 07–11: status `In progress`, evidence items (hermetic test runs with sha, command, environment, date, result `pass`), blockers (VM drill NOT RUN; real-Docker full-disk NOT RUN; host reboot on real host NOT RUN), then `bun run --cwd packages/release ledger render` and `ledger check`
- [x] T042 Run the full gate and `bun audit`; fix every failure

## Fault matrix (SC-001)

| Fault | Test |
|---|---|
| missing version | T005, T006 |
| pull failure / full disk | T029, T030, T039 |
| killed server | T025, T016(c) |
| host reboot | T025 (boot heal) |
| backup during upgrade | T012, T017 |
| failed dump | T014 |
| failed extract / rename / copy | T022 |
| rollback after migration | T011 |
| uninstall | T013 |

## Dependencies & Execution Order

- Phase 1 → Phase 2 → stories. US1, US3 depend only on Phase 1. US2 depends on T002. US4 depends on T004. US5 depends on T002 (none) and T004 (retention uses `removeImage`). US6 independent.
- Within a story: tests first (fail), then implementation.
- Phase 9 last.

## Parallel Example

```text
T005, T006, T007 (US1 tests) in parallel; T012–T017 (US2 tests) in parallel; T022 (US3), T025 (US4), T028–T031 (US5) are independent files.
```

## Implementation Strategy

MVP = US1 (refusal before activation). Then US2 and US3 (data safety, P1), then US4/US5 (operational recovery), then US6 (docs) and Phase 9.

## Execution notes

- T040: filed #646 (DR drill on VMs) and #647 (reverted promote leaves `previousReleaseId` naming the failed release); #538 and #573 stay open with a comment naming what remains (no duplicate issue filed); apps#45 already tracks the metadata population.
