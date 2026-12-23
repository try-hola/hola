# Research: Superseded Vulnerable Versions

Decisions taken for spec 024 (2026-12-23). Each: decision, rationale, alternatives rejected.

## R1 — "Fixed by" is derived from two verified summaries

**Decision**: `assessSupersession` compares the candidate's verified `ScanSummaryView` with the fixed version's. Waived advisory X (an applied waiver without `notAffected`) is fixed when X is absent from every `fixableIds.critical`/`fixableIds.high` list and from `waivers[].id` in the fixed version's summary.

**Rationale**: Uses data both versions already carry, signed by the identity Hola pins per version (spec 013/023). Every applied waiver is for a fixable CRITICAL finding, so if X were still present in the newer version it would appear either as fixable (and be blocked or waived there) or waived. No new published artifact, no new trust path.

**Rejected**: (b) a `fixedBy` field in `catalog.json` — the index is unsigned, so it could downgrade a refusal; a signed catalog-level attestation would be a new artifact and trust path for the same fact. (c) recording on waiver removal — a second source of truth that drifts from the scan.

## R2 — "Known exploited" from a committed KEV snapshot, recorded in the signed summary

**Decision**: try-hola/apps commits `security/kev-snapshot.json` (source URL, `catalogVersion`, `dateReleased`, `sha256` of the feed bytes it was derived from, `retrievedAt`, `idsSha256`, sorted CVE ids), produced by `bin/kev-snapshot.mjs refresh` and checked by `bin/kev-snapshot.mjs check` (shape, sort order, `idsSha256` recomputed). With `--supersession-data on`, `finalize` writes `kev: { catalogVersion, dateReleased, sha256, exploited }`, where `exploited` = snapshot ids ∩ (this summary's fixable CRITICAL/HIGH ids ∪ applied waiver ids ∪ the fixable and waived ids of `qualification/<app>.json#security.summary`, the previously recorded version).

**Rationale**: Reproducible (same inputs → same summary), reviewable (snapshot updates are diffs in a PR), no network at publish time, and the fixing version's summary can mark a finding it cleared as exploited. Hola never fetches anything (offline hosts, no new dependency) — the brief's preference.

**Rejected**: Hola fetching the feed at runtime (offline hosts, new dependency, unsigned input). CI fetching the live feed at publish time (non-reproducible, network in the publish job; can be added later by changing only the refresh step).

**Limit (documented, deferred as an issue)**: a KEV listing after both versions were published is not reflected until a later signed summary records it; spec 023's rescan never re-attests.

## R3 — "Not affected" is a structured waiver field

**Decision**: Optional waiver key `notAffected` whose value is one of the VEX justifications: `component_not_present`, `vulnerable_code_not_present`, `vulnerable_code_not_in_execute_path`, `vulnerable_code_cannot_be_controlled_by_adversary`, `inline_mitigations_already_exist`. Copied into the summary's applied waiver with the switch on. Hola excludes such findings from rules 1 and 2 (owner decision 2, applied literally).

**Rationale**: Reviewed, machine-readable, standard vocabulary; reason text stays free prose for people.

**Rejected**: keyword matching on `reason` (fragile, unreviewable, a wording change flips behavior).

## R4 — The fixed version is the newest eligible on the candidate's channel

**Decision**: `newestEligibleVersion(versions.filter(v => v.compatible !== false), candidateChannel)` from the source's version list (the same rule `enrichUpdateInfo` uses). Superseded only if it is newer than the candidate (`isNewerVersion`).

**Rationale**: Owner decision 1 falls out: a stable candidate's channel is `stable`, whose eligible set is stable-only. Reuses the platform-floor rule so a version this Hola cannot run is never the fix.

## R5 — Failure to verify the fixed version is `unverified`, enforced at the rule 1 level

**Decision**: When the fixed version's detail cannot be resolved, or its scan verdict is not `verified` (so no summary), the assessment is `unverified` with the reason; `requiredAcknowledgement` returns `confirm`.

**Rationale**: Never silent; never escalated on an unsigned listing (the index could list a fake newer version — an unsigned escalation to refusal would be a denial-of-install lever, which the brief forbids "or vice versa").

## R6 — Where the assessment runs and is enforced

**Decision**: Computed in `DraftService.createDraft`/`createDraftFromRef` via `assessCandidate(catalog, …)` (server `supersession.ts`), stored as `draft.supersession`, copied into the finalized manifest, enforced by `enforceSupersession` in `DeploymentService.createFromDraft` and `promote`, recorded as `release.supersession`.

**Rationale**: Every install path (dashboard, CLI, API; catalog and by-reference) goes through a draft and `createFromDraft`; promote rebuilds a draft. The signature and supply-chain verdicts already travel this exact path.

**Rejected**: Re-assessing at `createFromDraft` (needs a catalog in the base service, races with nothing new; the draft is minutes old at most).

## R7 — Operator override capability

**Decision**: `allowExploited: true` requires `manage:system` (checked in `server.ts` like `requireGrantCapability`, fail-closed on a missing principal). Use logged at `warn` (`Known-exploited superseded version installed by operator override`) with app, version, fixed version, advisory ids, principal. A refused attempt is logged at `warn` and returns 403.

**Rationale**: `manage:system` is held by `*`/admin principals and not by the read-only OIDC set; it is the closest existing meaning of "the server's operator".

## R8 — By-reference installs

**Decision**: Assessed only when the bundle's supply-chain record has `trustSource === 'official'` and a verified summary; the official (`hola`) source's app is found by the ref's app id **and** confirmed by matching the bundle repository (`<registry>/<path>` without tag/digest) of at least one catalog entry's `refs.oci`.

## R9 — Rollback

**Decision**: A protected hook `assessReleaseSupersession(deployment, releaseId, { allowPull })` (base: `undefined`; real: catalog-backed). Rollback calls it with `allowPull: true` inside try/catch before enqueuing; result goes on `RollbackResponse.supersession`, into the job payload as `supersession`, and into a `warn` log. The detail's `rollbackTarget.supersession` is computed with `allowPull: false`: it uses only summaries already stored on this deployment's releases (the version being rolled back from is usually the fixed version), so the detail read never pulls.

## R10 — Rule 3 notice persistence

**Decision**: `buildUpdateCheck` (real) computes the notice (installed release summary vs. target `bundleSupplyChain.summary`; on target failure → `unverified`), stores `deployment.updateFixNotice = { installedVersion, latestVersion, assessment }` (persisted), and returns it as `fixesWaivedFindings`. `enrichUpdateInfo` projects `updateFixNotice` onto list/detail items only while `installedVersion === item.version` and `latestVersion === item.latestVersion`. Cleared when no update is available.

## R11 — Staleness

**Decision**: `KEV_STALE_AFTER_DAYS = 30`; `assessment.kev.stale` true when the newest `dateReleased` used is older at assessment time. Text: "Known-exploited information as of <date> (more than 30 days old)". No rule changes with age.

## R12 — Rollout (amendment A2)

**Decision**: Hola's `coerceScanSummary` accepts optional `kev` (top level) and optional `notAffected` (applied waiver); present-and-malformed drops the summary. apps emits them only with `finalize --supersession-data on`; workflow `SUPERSESSION_DATA: 'off'`. Owner turns it on after the oldest supported Hola release accepts A2. The stored-summary round trip (`supply-chain-store.ts`, bundle marker) carries the fields unchanged.
