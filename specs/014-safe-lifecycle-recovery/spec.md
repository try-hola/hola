# Feature Specification: Safe lifecycle, backup concurrency and replacement-host disaster recovery

**Feature Branch**: `014-safe-lifecycle-recovery`

**Created**: 2026-12-15

**Status**: Draft

**Input**: Notion prompt "Hola — Before We Announce 04 — Safe lifecycle, backup concurrency and replacement-host disaster recovery" (readiness tasks 07–11; plan of record `specs/011-launch-baseline-qualification/plan-of-record.md`). Anchors: hola#562, #284, #539, #540, #538, #542, #573, #413, #499, #637; apps#45, apps#134.

## Context

Hola is a single-host, single-operator platform. Every operation an operator runs against an installed app — install, upgrade (promote), rollback, start/stop/restart, uninstall — and every operation a backup provider runs through the contract broker (`backup@1` prepare/finalize, `restore@1` delivery) changes the same small set of things: the active release pointer, the app's containers, and the app's data root. Earlier work (F09, F10, F11, F15, #524, #584, spec 011's #532 fix) made individual destructive steps prove their preconditions and serialized lifecycle jobs per deployment. The remaining gaps, found on real VMs and in review, are where an operator can still lose data, be told something succeeded when it did not, or be left with a host that cannot make progress:

- an upgrade or install naming a version the catalog does not list cuts and activates a release with no compose file (#562);
- the brokered backup prepare/finalize runs hooks in an app's containers without that app's lifecycle lock, so it can dump a database mid-upgrade and report success (#539); finalize's post-hook ownership is not crash-safe and an expiry can still run post-hooks twice (#637);
- a provider restore wipes its destination before the new tree has landed (#540); a cross-filesystem move deletes its source before the copy is proven;
- a job's target release is asserted, not guaranteed, for the whole job (#538);
- a server crash mid-job leaves the deployment showing `installing` forever (#542); after a host reboot a multi-service app can stay broken because container start order is not honoured (apps#134);
- a full disk makes an image pull hang forever while holding one of only two job slots (#573); superseded images accumulate without bound (#413);
- replacement-host recovery has never been demonstrated end to end, and restoring the backup provider itself is circular (#499).

## Clarifications

### Session 2026-12-15

- Q: When every backup participant is busy, should prepare fail or complete with all participants skipped? → A: Complete with all participants skipped; the job log names each, and finalize returns `ok: false`.
- Q: Which service states should the post-boot health check treat as needing a restart? → A: `unhealthy`, `restarting`, and exited with a non-zero code; a clean `Exited (0)` is a finished one-shot and is left alone.
- Q: Which lifecycle jobs mark a participant "disturbed" during an open prepare? → A: Any lifecycle job for that deployment that started after the prepare opened.
- Q: What is the minimum retained-release count when image retention is enabled? → A: 2 (the active release and the rollback target); smaller values are raised to 2.
- Q: Which filesystems does disk preflight check? → A: The Hola data directory and the apps bind root (the two Hola can see and write).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - An upgrade or install to a version that does not exist is refused and changes nothing (Priority: P1)

An operator runs `hola upgrade wiki --app-version 1.4.0-rc.2` (a typo, or a version published minutes ago that this host's catalog cache does not list yet). Today a release with no compose file is cut, activated, and the job fails; the deployment record points at the broken release while the old containers keep running. The operator must instead get an immediate, actionable refusal, and the deployment must stay exactly as it was.

**Why this priority**: This is an observed, reproducible data-integrity defect on the most common lifecycle operation; it corrupts the active-release record.

**Independent Test**: Drive draft creation and promote with a catalog that lists the app but not the requested version; assert a `VERSION_NOT_FOUND` refusal, no new release, unchanged active release pointer and version, and no job.

**Acceptance Scenarios**:

1. **Given** an installed app at 1.3.4 whose catalog lists 1.3.4 and 1.4.0-rc.1, **When** the operator upgrades to 1.4.0-rc.2, **Then** the request is refused with `VERSION_NOT_FOUND` naming the app and version, no release is created, the active release and recorded version are unchanged, and no job is enqueued.
2. **Given** no installation, **When** the operator installs an app at a version the catalog does not list, **Then** the request is refused with `VERSION_NOT_FOUND` and no deployment record is created.
3. **Given** a catalog entry that exists but carries no bundle reference, **When** the operator installs it, **Then** the existing "operator supplies their own compose" path is still offered (the only legitimate generic-defaults fallback).
4. **Given** a finalized draft whose artifacts carry no compose file (from any cause), **When** it is installed or promoted, **Then** it is refused with `RELEASE_INCOMPLETE` before any release is staged or any pointer moves.
5. **Given** an upgrade whose target declares `minFromVersion` or `waypoints`, **When** the current, target or a declared waypoint version cannot be ordered, **Then** the upgrade is refused with `upgrade-path-unverifiable` rather than allowed by default.

---

### User Story 2 - A backup never silently captures an app that was mid-upgrade or mid-uninstall (Priority: P1)

A backup provider (Backrest) calls prepare while an operator is upgrading `wiki`. The broker must not exec `wiki`'s `pg_dump` into containers being recreated, must not block the whole host's backup window behind one upgrading app, and must tell the provider and the operator exactly which apps were not quiesced and why. Uninstalling an app while a prepare is running its hook must be refused or wait, never run concurrently. Finalize must release every dump exactly once, even across a crash and when it races the prepare expiry.

**Why this priority**: A smeared dump recorded as a successful capture is silent data loss discovered only at restore time.

**Independent Test**: With the real job service and a mock Docker service, hold one participant's lifecycle lock (a running upgrade job), call prepare and finalize, and assert the held participant's hooks were never executed, it is reported as skipped with reason `busy`, finalize reports `ok: false`, and the unlocked participants ran normally.

**Acceptance Scenarios**:

1. **Given** apps A and B accept `backup@1` and A has a lifecycle job in flight, **When** the provider runs prepare, **Then** B's pre-hook runs, A's never runs, the prepare job log names A as skipped (busy), and finalize returns `ok: false` with A reported as skipped.
2. **Given** a prepare job is executing A's pre-hook, **When** the operator uninstalls A, **Then** the uninstall is refused with `DEPLOYMENT_BUSY`; once the hook has finished it may proceed. The two never run concurrently.
3. **Given** a prepare whose second of three pre-hooks fails, **When** the job ends, **Then** it fails, the first two participations' post-hooks run (cleanup of started work only), the third never starts, and no prepare is recorded as open.
4. **Given** an open prepare, **When** the server crashes during finalize's post-hooks and restarts, **Then** the prepare is still recorded open and the next expiry check (armed again at startup) runs cleanup; nothing is recorded closed until its post-hooks completed.
5. **Given** an expiry has begun running post-hooks, **When** the provider's finalize arrives, **Then** the post-hooks are not run a second time and finalize returns the expiry's results; and when finalize has begun, a firing expiry does nothing.
6. **Given** an open prepare, **When** a lifecycle job starts on a participant before finalize, **Then** finalize reports that participant as disturbed (`ok: false`), because its captured files may span a container recreate.
7. **Given** a participant whose lock cannot be obtained within the finalize wait bound, **When** finalize runs, **Then** it reports that participant as not reached (`ok: false`) rather than hanging or claiming success.

---

### User Story 3 - A restore never destroys the data it is replacing before the replacement has landed (Priority: P1)

Whether restoring a pre-upgrade snapshot during a data-aware rollback, or landing a provider-delivered tree during restore-on-install, the original data root must survive any failure — a corrupt archive, a failed extract, a failed rename, a failed or partial cross-filesystem copy — exactly as it was.

**Why this priority**: These are the operations whose failure mode is total loss of an operator's data.

**Independent Test**: Through an injectable filesystem-operations seam, fail each step (extract, rename, copy, verify) of a landing into a non-empty destination and assert the destination's file tree is byte-identical afterwards and no source data was deleted.

**Acceptance Scenarios**:

1. **Given** a non-empty destination and a source that cannot be landed, **When** `landDirInto` runs, **Then** the destination is left exactly as it was.
2. **Given** a move across filesystems where the copy fails partway, **When** the move runs, **Then** the source is untouched, the destination is untouched, and no partial tree is left at the destination path.
3. **Given** a cross-filesystem copy that completes, **When** the move runs, **Then** the copy is verified (same relative paths and sizes) and flushed before the source is removed.
4. **Given** a pre-upgrade snapshot is written, **Then** its archive is readable only by the server's user (0600) inside a directory only the server's user can enter (0700).

---

### User Story 4 - A crashed or rebooted host comes back truthful and making progress (Priority: P2)

After the server is killed mid-install, or the host reboots, every deployment must show a status that matches reality (derived from Docker, not guessed), every interrupted job must be visibly failed with a reason, open broker work must resume its timeouts, and multi-service apps whose containers started in the wrong order must be brought back to health without the operator noticing.

**Why this priority**: `installing` forever and a dead Postiz backend after reboot are both observed; neither loses data, but both strand the operator.

**Independent Test**: Seed a persisted `installing` deployment with no queued job, rehydrate with a mock Docker service reporting (a) running containers, (b) only stopped containers, (c) none, (d) an unreachable daemon, and assert `running`, `stopped`, `error` (interrupted) and `error` (retry advice) respectively.

**Acceptance Scenarios**:

1. **Given** a deployment persisted as `installing` with no queued job, **When** the server rehydrates, **Then** its status is reconciled from Docker and a deployment-log entry records what was observed and the resulting status.
2. **Given** a deployment persisted as `installing` with a queued job, **When** the server rehydrates, **Then** it is left for that job to settle.
3. **Given** Docker is unreachable at startup, **When** rehydration reconciles, **Then** the deployment rests at `error` with a message telling the operator to retry once Docker is available — never `running` by assumption.
4. **Given** a host reboot after which an app recorded `running` has an unhealthy or exited service, **When** the post-boot health check runs (once, after a grace delay), **Then** exactly one restart job is enqueued for that deployment; a deployment that is healthy, stopped by the operator, or already busy is left alone.

---

### User Story 5 - A full disk or a wedged pull fails a job instead of freezing the host (Priority: P2)

An image pull that fills the disk must fail the job with the real cause, promptly; a job stuck in any await must not hold a concurrency slot forever; and the operator should be told before a pull or snapshot starts that the disk is too full. Optionally, the operator can bound image growth without losing rollback targets.

**Why this priority**: Two stuck jobs block every lifecycle operation on the host; recovery today needs a server restart.

**Independent Test**: With an injectable job deadline and clock, run an executor that never settles; assert the job is failed with a deadline reason, a different deployment's job then runs, and the stuck deployment's own next job does not run until the stuck executor settles.

**Acceptance Scenarios**:

1. **Given** a job whose executor never settles, **When** the per-job deadline elapses, **Then** the job is marked failed (`exceeded its deadline`), its concurrency slot is freed, and its deployment's lock stays held until the executor actually settles.
2. **Given** a pull child process that exits non-zero while a grandchild keeps its output pipe open, **When** the pull runs, **Then** the pull settles with `success: false` and the child's output, within a bounded grace after exit.
3. **Given** a pull exceeding its timeout, **When** the timeout fires, **Then** the process is sent SIGTERM, then SIGKILL after a grace period, and the pull settles as failed regardless of the process's stdio.
4. **Given** the data filesystem has less free space than the configured minimum, **When** a deploy reaches its pull, or a promote reaches its pre-upgrade snapshot, **Then** it fails early with `INSUFFICIENT_DISK` naming the path, free and required space, and nothing has been changed.
5. **Given** image retention is enabled with N retained releases, **When** a deploy succeeds, **Then** only images used solely by this deployment's releases older than the retained window are removed; the active release's images, the rollback target's images, and any image referenced by another deployment's retained releases are never removed; removal never forces.

---

### User Story 6 - An operator can rebuild everything on a replacement host from backups (Priority: P2)

When the original host is lost, the operator follows one runbook to bring a fresh host to the same apps, data, credentials and sign-in, starting with the backup provider itself (which cannot restore itself), with secrets kept out of insecure places and with an explicit path for data that cannot be recovered.

**Why this priority**: G06 requires demonstrated replacement-host recovery before announcement; nothing in this container can perform it, so the deliverable here is the runbook and the drill definition, with the demonstration recorded as a blocker.

**Independent Test**: A reviewer can follow `docs/DISASTER_RECOVERY.md` on a disposable VM; in this environment the drill is recorded `NOT RUN` with its exact steps.

**Acceptance Scenarios**:

1. **Given** off-host encrypted copies of the control-plane state, app data, environment records and host secrets, **When** the operator follows the runbook on a fresh VM, **Then** the provider is recovered first (fresh install + re-entered repository password) or via the documented alternate path (restic CLI on the host), followed by the platform, then apps through restore-on-install, then SSO reprovisioning.
2. **Given** a capture that is unavailable or unreadable for one app, **When** the operator follows the runbook, **Then** the runbook says how to install that app fresh and record the loss rather than stop the whole recovery.
3. **Given** the runbook, **Then** it states the RPO/RTO observed on the drill (or `NOT RUN` with the blocker), the known limitations, and never instructs placing secrets in the repository, a job payload, a chat log or an unencrypted off-host copy.

---

### Edge Cases

- A promote arrives while a start job is queued (not yet running): the pointer move and job creation happen under the deployment lock, so the start job runs either entirely before or entirely after the switch.
- Prepare is called while the previous prepare is still open: the stale one is expired first (existing behaviour), now under the same single-owner rule as finalize.
- A participant is uninstalled between prepare and finalize: finalize reports it as removed (no hook run, not counted as a failure of cleanup the app no longer needs).
- The broker state file is unwritable: bookkeeping loss never fails a backup (existing policy) but a skipped participant is still reported in the job log and the finalize response.
- The job deadline fires for a job whose executor later succeeds: the job stays `failed`; its late completion is logged, not recorded over the failure.
- Startup reconciliation runs while Docker is still starting: the deployment rests at `error` with retry advice; the post-boot health check, which runs later, does not restart a deployment in `error`.
- Disk preflight cannot read free space (the path is missing or the call fails): the preflight reports `unverifiable` in the job log and does not block (it is a guard against a known failure, not a new hard dependency) — the bounded pull still fails the job if the disk is genuinely full.
- Image retention cannot determine an image's references (a manifest is unreadable): that deployment is skipped for this pass.
- A snapshot archive exists from before this change with 0644 permissions: the next capture's retention pass tightens every surviving snapshot directory to 0700 and archive to 0600 (best effort, logged on failure).

## Requirements *(mandatory)*

### Functional Requirements

**Version refusal and upgrade safety (task 07)**

- **FR-001**: Draft creation MUST refuse a request whose pinned version the catalog does not list (`VERSION_NOT_FOUND`, 404) for both install and upgrade, with the same disposition as `NO_VERSION_ON_CHANNEL`. Only a catalog entry with no bundle reference (`NO_OCI_REF`) may fall back to generic defaults.
- **FR-002**: Install and promote MUST refuse finalized artifacts that carry no compose file (`RELEASE_INCOMPLETE`, 400 `ValidationError`) before any release is staged, persisted or activated.
- **FR-003**: On any refused upgrade or install request, the active release pointer, recorded version, release list and containers MUST be unchanged.
- **FR-004**: The upgrade-path check MUST refuse (`upgrade-path-unverifiable`) when the target declares `minFromVersion` or `waypoints` and any of the current version, the target version or a declared constraint version cannot be ordered. Existing refusals (`min-from-version`, `waypoint-required`) are unchanged.
- **FR-005**: A required pre-upgrade backup (`preUpgradeBackup: required`) or an operator-requested snapshot MUST remain fail-closed (existing #524 behaviour), and a data-aware rollback with no snapshot MUST remain a failed job; regression tests MUST cover "rollback after migration" (one-way boundary refused without `restoreData`/`imageOnly`).

**Locks, immutable targets, broker concurrency and atomic restore (task 08)**

- **FR-010**: The brokered backup prepare MUST run each participant's pre-hook only while holding that participant's deployment lifecycle lock, acquired without waiting; a participant whose lock is held MUST be skipped and reported (reason `busy`), never waited on.
- **FR-011**: The broker MUST never hold more than one deployment lock at a time (deadlock freedom by construction).
- **FR-012**: Finalize and prepare-expiry MUST run each participant's post-hook while holding its lock, waiting at most a bounded time (default 60 s, configurable); a participant not reached within the bound MUST be reported (`ok: false`, reason `busy`).
- **FR-013**: Finalize MUST return `ok: false` whenever any participation was skipped at prepare, not reached at finalize, removed, disturbed, or its post-hook failed; each such participation MUST carry its reason.
- **FR-014**: The broker MUST record, for an open prepare, the participations that ran and those skipped, and finalize MUST report as `disturbed` any participant on which any lifecycle job started after the prepare opened. A prepare whose participants are all busy completes (no pre-hook ran) and its finalize reports `ok: false`.
- **FR-015**: Exactly one of finalize or expiry MUST own the post-hooks of an open prepare (claimed in-process before any asynchronous step); the other MUST NOT run them. A finalize arriving while expiry owns the run MUST return the expiry's results.
- **FR-016**: The persisted open-prepare marker MUST be cleared only after the owner's post-hooks have completed, so a crash mid-cleanup leaves the prepare open for the next expiry check.
- **FR-017**: On startup, an open prepare MUST have its expiry re-armed for the remaining time (immediately if already past).
- **FR-018**: A failed or cancelled prepare MUST run post-hooks only for participations whose pre-hook started (existing FR-007 of spec 004), under their locks.
- **FR-019**: Promote and rollback MUST move the active release pointer and enqueue their job while holding the deployment's lifecycle lock (promote's pre-upgrade capture included), so no job for that deployment can observe the pointer change mid-run. The lifecycle job MUST continue to refuse a target release that is not the active one (defense in depth).
- **FR-020**: `landDirInto` MUST move an existing destination aside, land the source, verify it, and only then discard the aside copy; any failure MUST restore the original destination and leave the source in place.
- **FR-021**: Every cross-filesystem move used by restore (`restoreTarGzInto`, `landDirInto`) MUST copy into a temporary sibling of the destination, verify the copy (relative paths, types and file sizes match), flush it to storage, rename it into place, and only then remove the source. A failed copy or verification MUST remove the temporary copy and leave source and destination untouched.
- **FR-022**: Pre-upgrade snapshot archives MUST be created with mode 0600 in a snapshot directory with mode 0700.

**Startup reconciliation and host reboot (task 09)**

- **FR-030**: At rehydration, a deployment persisted with a transient status (`installing`, `updating`) and no queued job MUST be reconciled from Docker: any container of the project running → `running`/`active`; containers present but none running → `stopped`/`stopped`; no containers → `error`/`failed` with reason "interrupted by a server restart"; Docker unreachable → `error`/`failed` with reason telling the operator to retry once Docker is available. *Refined (#655):* a promote or rollback moves the active-release pointer before its job reaches `up`, so the same reconciliation also covers a deployment whose pointer-moving job the restart interrupted, whatever its status, and first compares the containers' `sh.hola.release` label with the active release: containers all from ONE other release of the deployment → the pointer goes back to that release (a promote's job also restores its rollback pointer and grants) and the status follows the containers as above; from a release the deployment does not have, or from several → `error`/`failed`; a container from the active release, or no release labels at all (containers created before the label) → the rule above unchanged.
- **FR-031**: Each reconciliation MUST be written to the deployment log naming the observed state and the resulting status.
- **FR-032**: A deployment with a queued job for it at rehydration MUST NOT be reconciled (the job settles it).
- **FR-033**: After startup, once per process and after a configurable grace delay (default 180 s), the server MUST check each deployment recorded `running` and enqueue at most one `restart` job for any whose project has an unhealthy, exited or restarting non-one-shot service; deployments that are busy, stopped or in error MUST be skipped. "Needs restart" means a service reported `unhealthy`, `restarting`, or exited with a non-zero code; a service that exited 0 is a finished one-shot and does not count. The check MUST be disable-able (`HOLA_BOOT_HEAL=off`).

**Full disk, bounded processes, queue recovery, retention (task 10)**

- **FR-040**: The job queue MUST enforce a per-job wall-clock deadline (default 2 h, `HOLA_JOB_DEADLINE_MS`): on expiry the job is marked failed with a deadline reason and its concurrency slot is released; its deployment lock is released only when the executor settles; a late settle MUST NOT overwrite the failure.
- **FR-041**: The image pull MUST settle on child process exit (draining output for a bounded grace), not on stdio close, and on timeout MUST escalate SIGTERM → SIGKILL and settle as failed with the captured output.
- **FR-042**: Before an image pull and before a pre-upgrade snapshot, the server MUST check free space on the filesystems holding the Hola data directory and the apps bind root against a configurable minimum (default 2048 MB, `HOLA_MIN_FREE_DISK_MB`, `0` disables) and refuse with `INSUFFICIENT_DISK` (a failed job before the pull; a 400 `ValidationError` refusal at promote, before anything moves); an unreadable measurement MUST be logged as unverifiable and not block.
- **FR-043**: Image retention MUST be opt-in (`HOLA_IMAGE_KEEP_RELEASES`, unset = disabled). When enabled, after a successful deploy it MUST remove only images referenced solely by this deployment's releases older than the newest N (N below 2 is raised to 2), never images of the active release, the rollback target, or any other deployment's retained releases, and never with force.

**Replacement-host disaster recovery (task 11)**

- **FR-050**: The repository MUST ship `docs/DISASTER_RECOVERY.md` covering: what to copy off-host (control-plane state volume, environment records at `<HOLA_APPS_BIND_ROOT>/.hola/<id>/env.json`, `.env`, ACME store, Authentik database/media, app data roots) and how to protect it (encrypted, never in the repository); the recovery order (provider first via fresh install + re-entered repository password, or the documented restic CLI alternate path; then platform; then apps via restore-on-install; then SSO reprovisioning); unavailable-data handling; RPO/RTO measurement; limitations including the provider's circularity (#499).
- **FR-051**: The disposable-VM drill (restore a representative app with a database and the platform to a fresh VM, verify data and sign-in) MUST be written as runnable steps and recorded in the readiness ledger as a blocker until run; it MUST never target the owner's production host.

**Cross-cutting**

- **FR-060**: Every behaviour change MUST be covered by deterministic, hermetic tests through Real/Mock seams; Docker- and VM-dependent cases MUST be Docker-gated integration tests or VM steps and recorded `NOT RUN` here.
- **FR-061**: New error codes MUST be surfaced through the existing error envelope (`details.code`) so CLI, SDK and web render them without new client logic.
- **FR-062**: The readiness ledger entries 07–11 MUST be updated with evidence and blockers; nothing is marked `Verified` without real-host evidence.

### Key Entities

- **Broker run record** (`backup@1`): open-since time, job id, participations that ran, participations skipped with reason; cleared only after post-hooks complete.
- **Finalize result entry**: deployment id, participation id, ok, output, and (new, optional) a reason when not ok: `busy`, `removed`, `disturbed`, `skipped-at-prepare`, `hook-failed`.
- **Reconciliation record**: a deployment-log entry stating observed Docker state and resulting status.
- **Retention plan**: per deployment, the set of image references to keep and to remove, with the reason each is kept.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of the acceptance fault cases (missing version, pull failure/full disk, killed server, host reboot, backup during upgrade, failed dump, failed extract/rename/copy, rollback after migration, uninstall during backup) are exercised by automated tests that fail if the protection is removed.
- **SC-002**: In every fault case, the active release, the recorded version, and the app's data root are unchanged unless the operation completed successfully.
- **SC-003**: No backup run that skipped, failed or was disturbed for any participant reports overall success.
- **SC-004**: After a simulated crash, zero deployments remain in a transient status once rehydration completes.
- **SC-005**: A job that never settles frees its slot within its deadline, and unrelated deployments' jobs proceed.
- **SC-006**: The disaster-recovery runbook exists, names every artifact class an operator must copy off-host, and the VM drill is recorded in the ledger (run with RPO/RTO, or `NOT RUN` as a blocker).

## Dependencies

- **Spec 011** (readiness ledger, `prepareExpiryScheduler` seam, `bin/vm-qualify`): this spec stacks on it.
- **Spec 012** owns the environment-record (`.hola/env.json`) location and protection. This spec assumes the current path `<HOLA_APPS_BIND_ROOT>/.hola/<id>/env.json` (0600 in a 0700 directory, inside the backup provider's `apps-data` grant) in the DR runbook. **Interface needed from 012**: if the path moves, a single exported resolver (e.g. `envRecordPathFor(deploymentId)`) and a note in its spec so the runbook's off-host copy list can be updated.
- **Spec 015** owns `minHolaVersion`; no overlap with upgrade-path checks here beyond sharing the version comparator.
- **apps repo**: upgrade-safety metadata population (apps#45) consumes FR-004's fail-closed rule; postiz restart ordering (apps#134) is fixed at the platform level by FR-033.

## Assumptions

- Single host, single server process: in-process locks and ownership are sufficient; there is no multi-node coordination.
- The backup provider is Backrest/restic (the shipped `backup@1`/`restore@1` provider); the alternate recovery path uses the restic CLI.
- Docker's container health state is reported through `compose ps` status text (`(healthy)`/`(unhealthy)`).
- Free-space checks measure the filesystems Hola can see from inside its container (data and apps roots); Docker's own root may be on a different filesystem and is protected by the bounded pull rather than the preflight.
- The 2 h job deadline exceeds the longest legitimate job (30 min pull + up to 15 min up + restore) with margin.
- `materializeCompose` parameter threading (#538's full refactor) is out of scope because that function is shared with spec 012; the lock-based guarantee (FR-019) provides the property.
