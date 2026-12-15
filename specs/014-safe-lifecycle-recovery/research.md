# Research: Safe lifecycle, backup concurrency and replacement-host recovery

Each entry: Decision / Rationale / Alternatives. Anchors were read in the current tree (`8cdfa7e`).

## R1 — Which catalog errors may fall back to generic defaults (#562)

- **Decision**: Only `NO_OCI_REF` (a catalog entry with no bundle reference: "the operator supplies compose") keeps the fallback. `VERSION_NOT_FOUND` is rethrown like `NO_VERSION_ON_CHANNEL` (404, `details.code` preserved by `BundleUnavailableError`). `MockCatalogService` now throws `NO_OCI_REF` for its "no bundle anywhere" answer, keeping dev/test installs working without changing what they assert.
- **Rationale**: `createDraft` already calls `catalogService.getApp` first and propagates `APP_NOT_FOUND`, so in the real catalog `VERSION_NOT_FOUND` can only mean "the app exists, this version doesn't" — exactly the defect.
- **Alternatives**: Narrowing by message text (fragile); keeping the fallback but refusing at promote (the draft would still mislead the wizard).

## R2 — Defense in depth against a compose-less release (#562)

- **Decision**: `promote` refuses artifacts whose `composeOverride` is empty (`RELEASE_INCOMPLETE`, 400 `ValidationError`) before `buildReleaseFromDraft`. `createFromDraft` applies the same refusal. The base (mock) service returns `null` artifacts and is unaffected.
- **Rationale**: "Active release has no compose file" is only ever discovered in the job, after the pointer moved. Refusing at request time preserves the prior active version.
- **Alternatives**: Checking in `promoteRelease` (too late: release already staged and persisted).

## R3 — Lock design for the backup broker (#539)

- **Decision**: Per-participant, one-at-a-time. Prepare uses `tryRunExclusive(id, 0)` (no wait): busy → skipped (`busy`). Finalize/expiry use `tryRunExclusive(id, HOLA_BACKUP_HOOK_LOCK_WAIT_MS default 60 000)`; not reached → `busy`. A participant removed meanwhile → `removed`.
- **Rationale**: Holding at most one lock at a time makes a wait-for cycle impossible (a cycle needs some party holding one lock while waiting for another), so no global lock order is needed. Never waiting at prepare means one upgrading app cannot stall the host's backup window (issue's preferred option), and partial coverage is reported honestly.
- **Alternatives**: Ordered multi-acquire (blocks N apps for the slowest dump); reject the whole prepare (one upgrade blocks every backup).
- **Uninstall interaction**: `deleteDeployment` calls `assertNotBusy` (409 `DEPLOYMENT_BUSY`) and then `runExclusive`, so while the prepare holds that app's lock the uninstall is refused; once released it proceeds, and finalize reports the app `removed`.
- **restore@1 provider claim/complete**: not locked. They transition request records only; the delivery lands in the staging root, and the move into the app's data root happens inside the install job, which holds the target's lock. Recorded here as reviewed, no change.

## R4 — Disturbed participants (#539 truthful results)

- **Decision**: The open record stores `ran` participations; at finalize, `jobService.listJobs({ deploymentId })` reveals any job whose `startedAt` is after `openSince` → `disturbed`.
- **Rationale**: Reads existing data; no coupling from `runLifecycleJob` into the broker.

## R5 — Finalize/expiry ownership (#637)

- **Decision**: An in-memory `prepareOwner?: { kind: 'finalize' | 'expiry'; done: Promise<Results> }` is claimed synchronously at entry, before any `await`. Whoever does not own it returns early (expiry) or awaits `done` (finalize, which then returns the expiry's results with `lastFinalizeWasExpiry: true`). The persisted `openSince` is cleared after the post-hooks complete. Startup re-arms expiry for an open record (remaining time, or `0`).
- **Rationale**: Fixes both orderings in issue #637 and restores crash-safety without giving up exactly-once in-process.
- **Alternatives**: Persisted ownership token (would need a lease and clock; overkill for one process).

## R6 — Immutable job target (#538)

- **Decision**: Promote: preflight + capture + `buildRelease`/stage + `promoteRelease` + `createJob` run inside one `runExclusive(deploymentId)`. Rollback: `promoteRelease` + `createJob` inside `runExclusive`. A job cannot be dispatched for that deployment while the lock is held, and a running job holds it, so the pointer cannot move during a job. Keep the existing runtime guard.
- **Rationale**: Gives #538's property without rewriting `materializeCompose` (shared with spec 012). Full parameter threading is filed as a follow-up.

## R7 — Durable cross-filesystem move (#540)

- **Decision**: `moveDirDurable(from, to, ops)`: `rename`; on `EXDEV` → `cp` into `<to>.partial-<stamp>`, `verifyTreeCopy` (relative paths, entry types, file sizes, symlink targets), `flush` (`sync -f <dir>`; absent → logged), `rename` partial → `to`, then remove `from`. Any failure removes the partial and rethrows; neither `from` nor an existing `to` is touched. `landDirInto(src, dest, stagingParent, ops)` stages: move existing dest aside (durably), land source, verify non-empty, drop aside; on failure move aside back. `ops` is an injectable `FsOps` seam (default real) for deterministic fault injection.

## R8 — Snapshot permissions (cross-spec finding from 012, confirmed)

- **Decision**: `tarGzipDir` runs `tar` under `umask 077` (so the archive is 0600 from its first byte) and chmods it 0600 afterwards; `writeSnapshotMeta` and the capture-staging directory are created 0700; `pruneSnapshots` tightens surviving snapshots. (Implementation note: pre-creating a 0600 placeholder was tried first and rejected — it made "tar wrote no archive" indistinguishable from "tar wrote an empty archive", which the F15 post-condition tells apart.) Confirmed: no chmod existed, archives are written under the process umask and include app data-root secrets (DB files, app config).

## R9 — Startup reconciliation (#542)

- **Decision**: Pure `decideReconciledStatus(observation)` in `startup-reconcile.ts`; `loadFromStorage` collects transient deployments, asks `jobService.listJobs({ status: 'queued' })` for deployments with queued work, probes `dockerService.composeHealth` (strict: throws when Docker cannot be asked), and persists the decision with a deployment-log line. Mid-install with no containers → `error` (an install that did not finish); mid-start/stop with containers → derived from reality.
- **Ordering**: listing jobs triggers job recovery (F11), which fails orphaned `running` jobs and resumes pending ones; resumed executors await `ensureLoaded` and so run after reconciliation. No deadlock (recovery does not await executors).

## R10 — Host reboot ordering (apps#134)

- **Decision**: Platform-level, generic: once per process, after `HOLA_BOOT_HEAL_DELAY_MS` (default 180 000), `RealDeploymentService.bootHealthPass()` checks deployments recorded `running`, selects those with an `unhealthy`/`restarting`/non-zero-exited service (`selectBootHealTargets`, pure), skips busy ones, and enqueues one `restart` job each. `HOLA_BOOT_HEAL=off` disables. Scheduler injectable for tests.
- **Rationale**: The issue's root cause is that dockerd ignores `depends_on`; a compose-driven restart re-applies it. Hola's `restart` path already restarts untouched running services. No per-app logic (constitution V).
- **Alternatives**: autoheal sidecar per app (per-app privilege, docker socket); `restart: "no"` + compose up on boot (changes every package).

## R11 — Pull hang and slot occupation (#573)

- **Decision**: (a) `runBounded(cmd, args, { timeoutMs, killGraceMs, drainMs })` in `docker.ts` settles on `exit` and destroys stdio after `drainMs` (a grandchild holding the pipe can no longer keep it open; `execFile` settles on `close`, which is the plausible root cause observed: no child, idle event loop). Timeout → SIGTERM → SIGKILL after grace → settle failed. `composePull` uses it. (b) `RealJobService` deadline: `HOLA_JOB_DEADLINE_MS` (default 7 200 000); on expiry mark failed (`Job exceeded its deadline of N min; its slot was released`), `running--`, `tick()`; keep the deployment lock until the executor settles; ignore the executor's late outcome. Timer injectable. (c) Disk preflight `checkFreeSpace(paths, minMb)` using `statfs`; injectable `statfs`.
- **Rationale**: Root cause is not reproduced here (no Docker); (a) removes the identified mechanism, (b) bounds any remaining one.
- **Addendum (implementation)**: a promote's deploy job that fails BEFORE `compose up` (disk preflight, pull) restores the previous release as active (`revertUnstartedPromote`: pointer, display fields, re-rendered runtime compose, status from `composeHealth`), so the record matches the containers still running (FR-003/SC-002). A failure after `up` began is not reverted: containers were touched, and the record says `error`. Limitation: `previousReleaseId` then names the failed release, so a rollback retries the upgrade.

## R12 — Image retention (#413)

- **Decision**: Opt-in; pure `planImageRetention({ deployments })` over release image lists parsed from each release's `compose-override.yml` (`image:` keys). Keep: active, rollback target, newest N (min 2), every image of any other deployment's kept releases. Remove the rest with `docker image rm <ref>` (no `-f`); a failure ("image is being used") is logged and skipped.

## R13 — Upgrade path fail-closed (#284)

- **Decision**: In `checkUpgradePath`, when `meta.minFromVersion` or `meta.waypoints` is present, refuse with `upgrade-path-unverifiable` if `fromVersion`/`toVersion` is missing or either they or any constraint version is not an ordered (semver-shaped) version. The existing test "passes through when either version is unknown" covered a meta with no path constraints only for the undefined meta; for the meta-with-waypoints case the expectation changes deliberately (fail closed) — recorded here as an intentional behaviour change, not a weakened assertion.

## R14 — Disaster recovery (#499, task 11)

- **Decision**: `docs/DISASTER_RECOVERY.md`: inventory, protection, order (provider first: fresh Backrest install + re-entered repository password; alternate: restic CLI on the new host), platform (`.env`, `hola-data` volume, ACME), env records at `<HOLA_APPS_BIND_ROOT>/.hola/<id>/env.json` (dependency on spec 012), apps via `hola install --restore-from`, SSO (restore Authentik DB or reprovision: reinstall triggers the provisioner), unavailable data, RPO/RTO, limitations. VM drill steps reuse `bin/vm-create`/`vm-wait-ssh`/`vm-ssh`/`vm-destroy`; recorded `NOT RUN` in the ledger (blocker: no Proxmox/Docker here).
