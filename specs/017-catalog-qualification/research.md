# Research: Official Catalog Qualification

## R1 — Where the level is stored

- **Decision**: `qualification/<app>.json` in try-hola/apps, summarised into the generated `catalog.json` under each app as `qualification`.
- **Rationale**: A level inside `manifest.json` lives in the bundle, so recording a result would change the bundle digest the result is about (circular), would force a bundle version bump and republish per test run, and would widen the manifest contract guarded by the cross-repo agreement check (hola#642, in #677). The index already carries publisher-side, display-only attributes (`channel`, advisory `minHolaVersion`). Constitution II's "per-app metadata from the manifest" concerns deploy metadata; qualification is never read by deploy (FR-012).
- **Alternatives**: manifest field (rejected above); a hola-side table (rejected: constitution II, and it would go stale per catalog commit); GitHub labels (not machine-checkable, not versioned with bundles).

## R2 — Case list and status vocabulary

- **Decision**: 15 cases (spec FR-004) and 6 statuses (`pass`, `fail`, `skipped`, `not-applicable`, `not-run`, `blocked`). `skipped` = the harness chose not to run it in a run that ran others (e.g. a SKIP from `app-test.sh` "needs config"); `not-run` = nothing attempted it; `blocked` = attempted or wanted but a named prerequisite is missing (no VM, host not allowed).
- **Rationale**: Mirrors the prompt's list one-to-one (anonymous pulls, image pins, ingress/auth, initialization, persistence across restart, upgrade/uninstall/reinstall, backup declarations and per-database hooks/restore, privileges, resources, documentation, architecture). Separating `not-run` from `blocked` keeps the ledger's blocker list honest.

## R3 — Level criteria and invalidation

- **Decision**: as in spec Clarifications. Generator lowers `verified` → `community` when the verified run's bundle version ≠ current stable `package.json` version. Server lowers when the running major.minor ≠ the summary's platform major.minor, or running is `unknown`, or evidence fields are missing. Only the official `hola` source's qualification is shown.
- **Rationale**: each check runs where its input is known; lowering-only makes both safe to apply twice.
- **Digest**: the index does not carry bundle digests today and the generator does not contact the registry for stable versions, so digest equality is recorded in the run (for audit) and enforced at validation time (`verified` requires one), not re-checked by the generator. Bundle immutability (spec 013: a published version is never overwritten, `IMMUTABLE_VERSION`) makes version equality imply digest equality.

## R4 — What can be measured here

- **Decision**: `bin/check-registry.mjs` resolves, anonymously over the registry HTTP API (Docker Registry v2 token flow), each app's bundle `ghcr.io/try-hola/<app>:<version>` and every compose image by digest, recording media type and platforms. Run 2026-12-15 from the devcontainer: `ghcr.io` and Docker Hub reachable; `lscr.io` refused by the environment's proxy (403) → `blocked`.
- **Rationale**: This is real evidence for "anonymous pulls" at manifest level, "image pins" and "architecture", produced without a daemon. It never stands in for install.
- **Alternatives**: `docker manifest inspect` (needs a daemon CLI), `oras` (not installed; would add a tool).

## R5 — Harness row emission

- **Decision**: `bin/vm-catalog-test --qualification-out DIR` calls `qr_write_row` (new `bin/lib/qualification-row.sh`, jq) after each app with its result, failing stage and lifecycle flags. Mapping (contract: `contracts/qualification-record.md` § Harness rows): `install` ← the install stage; `ingress` ← the verify stage (converges to running and the front door answers); `persistence-restart` ← `skipped` ("restarted, data not checked by app-test.sh") when `--restart` ran and passed, `fail` when the restart stage failed, else `not-run`; `uninstall-reinstall` ← `skipped` ("uninstalled; reinstall not exercised") when uninstall passed, `fail` when it failed; cases after the failing stage → `not-run` ("earlier stage failed"); everything else → `not-run` ("not covered by vm-catalog-test"). An app SKIP (needs config) → `install` `skipped` with the harness reason.
- **Rationale**: no over-claiming; rows are honest drafts the maintainer completes.

## R6 — Sample bundle location

- **Decision**: `examples/hello-hola/` (package.json, src/compose.yaml, src/manifest.json, qualification.json, README.md) using a pinned `traefik/whoami` image.
- **Rationale**: outside `src/` ⇒ build-catalog and default discovery never publish it; CI validates it explicitly with the same commands the quickstart prints.

## R7 — hola#466 and hola#547

- **Decision**: not decided here (ADR 0004 territory). Recorded as limitations/notes; issues stay open and referenced. The `auth` case is judged by the declared `auth` block whatever #466 decides.

## R8 — apps#84

- **Decision**: stays blocked by its own gating rule (needs a *released* Hola resolving `${HOLA_APP_HOST}` in `defaultEnv`; spec 015 implements it but no release contains it). Vaultwarden/Actual Budget records carry an `informational` limitation: "DOMAIN/URL must be set manually in the install wizard".

## R9 — Postiz level

- **Decision**: Experimental. apps#134 (backend dies after host reboot) is mitigated by hola spec 014 FR-033 boot-heal (one restart after a 180 s grace), which has no real-host evidence; the backend still crashes rather than retries on a cold start race. Limitation severity `blocking` until a reboot scenario passes on a VM.
