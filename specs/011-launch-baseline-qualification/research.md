# Research: 011 Launch Baseline, Evidence Ledger and Qualification Harness

All anchors below were verified against `ebe5cfb` on 2026-12-14. Each entry records the decision, the rationale, and the alternatives that were considered.

## R1 — Where the tooling lives

- **Decision**: A new private workspace package, `packages/release` (`@hola/release`, version `0.0.0`). It is written in TypeScript on Bun and has the same `typecheck`/`lint` scripts as `packages/shared`, plus `test`.
- **Rationale**: The root `lint`, `typecheck` and `build` scripts run `bun run --filter './packages/*' <script>`, so a package is covered by them with no workflow edit. That preserves FR-024. The root `test` script lists its suites explicitly (`test:server && test:web && test:cli`), so it gains `&& bun run test:release`. This is the only change to the gate, and it only adds a check. The `0.0.0` version follows `web`'s precedent for packages that are never published (constitution VII).
- **Alternatives**:
  - Root `scripts/` folder. Rejected because lint and typecheck do not reach it.
  - Extending `packages/cli`. Rejected because release tooling would ship inside the operator binary.
  - A Bash plus `jq` checker. Rejected because schema validation and Markdown rendering are fragile in Bash, and the rest of the workspace's tested tooling is TypeScript.

## R2 — Ledger format and the source of truth

- **Decision**: `docs/release/ledger.json` is the source of truth. `LEDGER.md` is rendered from it deterministically: stable key order, tasks sorted by ID, a fixed table layout. A test fails when the committed `LEDGER.md` differs from `render(ledger.json)`. Contributors edit the JSON and run `bun run --cwd packages/release ledger render`.
- **Rationale**: FR-009 and FR-014. A generated view cannot drift, and the staleness test makes drift a red gate rather than a review comment. JSON keeps the checker dependency-free.
- **Alternatives**:
  - YAML. Rejected because it adds a parser dependency to the package; `yaml` is in `shared` but is not needed here.
  - Markdown as the source with frontmatter. Rejected because it is hard to validate.
  - Notion as the source. Rejected because it is not versioned and the gate cannot see it. The Notion plan page remains a hand-updated mirror.

## R3 — Ledger validation rules

- **Decision**: `validate(ledger)` returns `Violation[]` with `{ path, rule, message }`. The rules are:
  - **exact-ids**: the task IDs are exactly `01`–`45` and the gate IDs exactly `G01`–`G12`, with no duplicates or extras.
  - **status-vocab**: a status is one of the five values in the vocabulary.
  - **verified-evidence**: a `Verified` entry has at least one evidence item with `ref`, `command`, `environment`, `result` and `date`.
  - **verified-unblocked**: a `Verified` entry has no open blocker.
  - **deferred-approval**: a `Deferred` entry has a non-empty `deferral.reason` and `deferral.approvedBy` + `deferral.approvedOn`.
  - **owning-prompt**: the `owningPrompt` is in 01–10, and the `contributingPrompts` do not include it.
  - **gate-refs**: every task referenced by a gate exists, and every task's `gates[]` names an existing gate. The two sides must agree in both directions.
  - **priority-group**: priority and group match the fixed catalogue in `types.ts` (P0 for 01–15, P1 for 16–45, with the six groups).
  - **result-shape**: an evidence `result` is `pass|fail|skip|blocked`, with optional counts.
  - **anchors**: anchors match `^(hola|apps)#\d+$`.
- **Rationale**: Each rule maps one-to-one to FR-010 to FR-015, and SC-001 needs at least six broken variants that fail. Every rule above has its own fixture.
- **Alternatives**: JSON Schema validation via a library. The schema in `contracts/` documents the shape, but the cross-reference rules (gate↔task agreement, the conditional requirements on `Verified` and `Deferred`) need code anyway, and the package has no dependencies.

## R4 — Baseline: how feature presence is determined

- **Decision**: Two methods.
  - **Spec presence**: `git cat-file -e <ref>:specs/<NNN-slug>` determines whether a spec is in a given ref.
  - **Named fixes** (F02–F16 and the issue numbers called out in CLAUDE.md): `features.ts` holds a curated table. Each entry is `{ id, title, probe }`, where `probe` is either `{ kind: 'commit', sha }` (the fix commit, tested with `git merge-base --is-ancestor <sha> <ref>`) or `{ kind: 'path', path, grep }`, a symbol that must exist in the tree at that ref (`git grep -q <grep> <ref> -- <path>`).

  The generator records which method answered each cell. When it cannot find a commit SHA for a fix, it uses a path/grep probe that names a symbol the fix introduced. For example, F05 checks `bundle-signature.ts`, F07 checks `traefikDashboardStatus`, and F11 checks `markCompleted`.
- **Rationale**: FR-002 requires the method behind every claim to be recorded. Ancestry is exact. A symbol probe is an honest fallback, because the column says "symbol present", not "fix verified".
- **Alternatives**: Parsing commit messages for "F0N". Rejected because the commits are not consistently tagged that way.

## R5 — Baseline: history depth and refs

- **Decision**:
  - **Shallow clones**: the generator refuses with exit 3 when `git rev-parse --is-shallow-repository` is `true`, or when a ref is missing locally. The message names the exact `git fetch` that fixes it.
  - **Refs recorded**: `main`, the latest stable `cli-v*` tag (no `-` in the version), the latest prerelease tag, and every `release/*` branch. Each gets its SHA, `packages/cli/package.json` version, commit date, and ahead/behind counts relative to `main` (`git rev-list --left-right --count`).
  - **Discrepancies with the plan of record**: these are written in by hand under `discrepancies[]`. The plan of record's claims are an input file (`baseline/plan-of-record.json`), and the generator compares them against what it measured.
- **Rationale**: FR-001, FR-007 and the spec's Edge Cases. For example, the plan of record says main is the 0.10.0 baseline, but main measures 0.11.0-rc.18+2.
- **Alternatives**: Auto-deepening the clone. Rejected because the CLAUDE.md git guidance warns about unbounded fetches.

## R6 — Baseline: catalog, issues, architectures, dependencies

- **Decisions**:
  - **Catalog**: fetch `https://raw.githubusercontent.com/try-hola/apps/<sha>/catalog.json`, where `<sha>` comes from `git ls-remote https://github.com/try-hola/apps HEAD`. Count entries, and count entries whose `versions[]` contains a stable-channel version (an entry with `channel` absent or `stable`, per ADR 0005). If the fetch fails, the section is `{ status: 'unverified', error }`.
  - **Issues**: run `gh api repos/try-hola/<repo>/issues/<n>` for every anchor in the ledger, and record the state, title and read date. If the call fails, the section is `unverified`.
  - **Architectures**: parsed from `cli-release.yml`. CLI targets come from the `for t in …` list, and image platforms from `platforms:`. Every one is recorded with `tested: false` until a qualification report names that architecture.
  - **Dependencies**:
    - the Bun pin (`.bun-version`, and `packageManager` in the root `package.json`);
    - Node, where `test:web` and `test:cli` use `npx vitest`;
    - the Docker and Compose minimums as documented in `docs/OPERATIONS.md` (recorded by citation);
    - the workspace packages and their versions;
    - the `bun audit` exit code and a summary from a run at generation time.
- **Rationale**: FR-003, FR-004 and FR-005. The "built vs tested" distinction is explicit.
- **Alternatives**: Reading the architectures from release assets via the API. That is complementary, but the workflow is what produces them, so it is the authority.

## R7 — Governance check

- **Decision**: `governance check --repo try-hola/hola --repo try-hola/apps` probes each control with GET only. Every network call goes through `gh api --method GET` (`-X GET` is passed explicitly). The module exports no other verb, and a test asserts that every recorded stub call is a GET.

  | Control | Endpoint / probe | `present` when |
  |---|---|---|
  | Branch protection on the default branch | `repos/{r}/branches/{default}/protection`, and `repos/{r}/rules/branches/{default}` (active rulesets) | 200, or at least one active rule |
  | Required status checks | same endpoints, `.required_status_checks.contexts` / `required_status_checks` rule | non-empty in either; the names are recorded |
  | Required reviews | same endpoints, `.required_pull_request_reviews.required_approving_review_count` / `pull_request` rule | ≥1 in either. A value of 0 is recorded as observed 0 → `absent` |
  | Force-push and deletion blocked | same endpoints, `enabled:false` / `non_fast_forward` and `deletion` rules | each blocked by either source |
  | Secret scanning | `repos/{r}` `.security_and_analysis.secret_scanning.status` | `enabled` |
  | Push protection | `repos/{r}` `.security_and_analysis.secret_scanning_push_protection.status` | `enabled` |
  | Dependabot alerts / dependency graph | `repos/{r}/vulnerability-alerts` | 204 |
  | Private vulnerability reporting | `repos/{r}/private-vulnerability-reporting` | `.enabled == true` |
  | CODEOWNERS | `repos/{r}/contents/.github/CODEOWNERS`, else `CODEOWNERS` or `docs/CODEOWNERS` | 200 |
  | SECURITY.md, CONTRIBUTING.md, CODE_OF_CONDUCT.md | `repos/{r}/community/profile` `.files.*` | non-null |
  | Dependency updates | contents `.github/dependabot.yml` or `renovate.json` / `.github/renovate.json` | 200 |

  A 403 or 404 on a settings endpoint that needs admin means `unverifiable`. A 404 on a file probe means `absent`. A 404 on branch protection is ambiguous: it can mean "not protected" or "no access". It is `absent` only if the repository's `permissions.admin` is true, and otherwise `unverifiable`. Branch protection can also come from rulesets, so the family reads both sources: a control is `present` when either shows it, `absent` only when both were read and neither does, and `unverifiable` otherwise (an unreadable rules endpoint never yields `absent`). With no active rules, the output is the classic-only result.
- **Rationale**: FR-033, FR-034 and SC-006. With the access this session now has, most controls become readable. The tri-state result keeps the check honest for anyone running it without admin.
- **Alternatives**: The Hangar policy tool referenced in hola#375. It was not available here, and the plan of record calls for "Hangar governance checks". The control list above mirrors what hola#375 enumerates, and the ledger records that the Hangar run itself is still a manual check.

## R8 — Qualification harness shape

- **Decision**: A new script, `bin/vm-qualify`, with two phases, each on its own fresh VM:
  - **fresh**: create → wait-ssh+settle → render env (authentik) → trusted-TLS runtime → `hola bootstrap --ref <candidate>` → trusted Traefik cert → `trusted-tls` case (critical; SKIP when no test CA) → stack health → wait for Authentik → browser login (`bin/vm-web-check --url --key`, OIDC path) → catalog browse → install `vaultwarden` (`auth.mode: none`, light) via `at_install` → reach (`at_verify_up`) → stop (`at_stop`) → start (new step: `hola start` then wait for `running`) → restart (`at_restart`) → stack restart (`docker compose restart` over `vm-ssh` in `/opt/hola`, then health and app reach again) → uninstall (`at_uninstall`) → teardown.
  - **update**: create → … → `hola bootstrap --ref cli-v0.10.0` using the **0.10.0 CLI binary**, downloaded from the release, because bootstrap's fresh-install guard and flags are version-specific → install `vaultwarden` → seed the sentinels → snapshot the `.env` map and the `acme.json` sha256 and mode → `hola update --ref <candidate> --no-self-update --keep-auth-mode` with the **candidate** CLI → post-update stack health → app reach → sentinel checks → `.env` map diff (with the installer-managed allowlist) → `acme.json` checksum and mode → deployment id unchanged and status `running` → teardown.

  `--phase fresh|update|all` selects the phases (default `all`). `--candidate <cli-vX.Y.Z>` is required. `--from <tag>` defaults to the latest stable tag.

  **Sentinels**: an app-written sentinel is written through the app's own API where one exists. Because generic per-app writes do not exist, the case writes a file into the app's data root over `vm-ssh` (`/opt/hola/data/apps/<id>/.hola-qualify-sentinel`, random content) and records its sha256. For vaultwarden it also creates an account through its public `/identity/accounts/register` API, then, after the update, re-POSTs the identical registration and requires the "already exists" refusal. (Not `prelogin`: Vaultwarden returns default KDF parameters for unknown emails, so a prelogin succeeds even if the database was lost.) That makes the "app-written" half real for the default app.
- **Rationale**: FR-016, FR-017 and FR-017a.
  - Separate VMs keep each phase "clean", and the phases are independent, so `--phase` allows a cheaper partial rerun.
  - Adding a sibling script rather than editing `vm-e2e-suite` keeps `untrusted-golden.txt` byte-identical, so FR-028 is not weakened.
  - `vaultwarden` is `auth.mode: none`, so it deploys under Authentik mode without a provisioning dependency. Its absence of SSO is fine because the **dashboard** login covers SSO.
- **Alternatives**:
  - Extending `vm-e2e-suite`. Rejected because it runs in mode none and is golden-pinned.
  - A single VM running update then fresh. Rejected because it is not a "clean host" for the fresh phase.
  - A Playwright-only harness. Rejected because that would be a second framework.

## R9 — Report, verdict and scrubbing

- **Decision**: `bin/lib/qualify-report.sh` provides:
  - `qr_case <phase> <id> <critical:0|1> <PASS|FAIL|SKIP> <reason> <secs>`, which appends a JSON object to `$QR_FILE.cases` using `jq -n --arg`, so no hand-built JSON;
  - `qr_finish`, which assembles the report described in `contracts/qualification-report.schema.json`;
  - `qr_verdict`, which is a pure function over the cases file: `QUALIFIED` iff every critical case is `PASS` and at least one critical case exists; otherwise `NOT QUALIFIED`.

  The exit code is 0 for `QUALIFIED`, 1 for `NOT QUALIFIED`, and 3 when blocked before any case runs (a missing prerequisite). When a step aborts, every critical case not yet run is recorded as `SKIP` with reason `not reached: <failed step>`, so a crash can never produce a short report that looks clean.

  `qr_scrub <file>` replaces the values of `HOLA_API_KEY`, `PROXMOX_TOKEN_SECRET`, `AUTHENTIK_*` and `TRAEFIK_DASHBOARD_PASSWORD` (read from the rendered env and from `mcp.env`) with `<redacted:NAME>`. It runs over the report and over every log before a report is copied into `docs/release/qualification/`. Teardown results are recorded under `teardown` in the report, not as a case, and never change the verdict.
- **Rationale**: FR-018, FR-019, FR-021, FR-022 and FR-022a. Explicit "not reached" SKIPs make a partial run show up as NOT QUALIFIED.
- **Alternatives**: Building the JSON in Bun. Rejected because the harness is Bash and `jq` is already required by the suites.

## R10 — CI stages

- **Decisions**:
  - **`integration.yml`**:
    - triggers: `pull_request` and `push` on `main`, plus `workflow_dispatch`;
    - job `integration` on `ubuntu-latest`, 45-minute timeout;
    - steps: `bun install --frozen-lockfile`, then a guard step `docker version --format '{{.Server.Version}}'` that fails the job if Docker is missing (FR-025: a skip must not look like a pass), then `bun run test:integration`.
    - The step summary lists the bun test pass, fail and skip counts.
    - Not required (Clarification Q4). The header comment says why, in the house style of `audit.yml` and `harness-selftest.yml`.
  - **`qualify.yml`**:
    - triggers: `workflow_dispatch` with inputs `candidate` and `phase`; the schedule is commented out until infrastructure exists;
    - `runs-on: [self-hosted, hola-qualify]`;
    - a first step checks for the `PROXMOX_API_URL`, `PROXMOX_TOKEN_ID`, `PROXMOX_TOKEN_SECRET` and `PROXMOX_NODE` secrets, plus the `VM_TEMPLATE_ID` variable. If any is missing, it writes `blocked: missing <names>` to the step summary and fails with exit 3;
    - then it runs `bin/vm-qualify --candidate … --phase …` and uploads the sanitized report and logs as artifacts;
    - **The runner label problem**: a self-hosted label that no runner carries makes the job queue forever, which is not a pass but is not an honest "blocked" either. So a preceding `ubuntu-latest` job named `preflight` checks the secrets (whose presence is visible as non-empty) and fails fast with the blocker. The self-hosted job `needs: preflight`.
  - **`harness-selftest.yml`**: unchanged. The new `bin/vm-qualify.selftest.sh` is picked up automatically by its `find`.
  - **Ledger check**: runs inside `bun run test` (the `build` job), so it is in the default gate with no workflow edit (FR-027).
- **Rationale**: FR-024 to FR-028.
- **Alternatives**: Adding integration as a step in `ci-bun.yml`. Rejected because it changes the required job (FR-024) and would make Authentik-booting tests a merge blocker.

## R11 — Flake #532 (contract-broker expiry race)

- **Facts**:
  - `openPrepare()` (`deployment.ts:5336-5357`) arms `setTimeout(expireOpenPrepareIfStale, prepareTimeoutMs())`.
  - `finalizeContractBackup` (`:5399-5423`) runs `runPostHooks` **first** (`:5406`) and only then calls `clearTimeout` (`:5412`) and clears `openSince` (`:5414-5420`).
  - So an expiry that fires while finalize's post-hooks run, or while the test awaits the prepare job, sees `openSince` still set and runs the post-hooks a second time.
  - In production the window is the post-hook duration at the 30-minute mark. That is rare, but it is real, and it is a double execution of an operator's backup post-hook.
- **Decision**:
  1. **Product fix**: in `finalizeContractBackup`, `clearTimeout(this.prepareExpiryTimer)` and atomically take ownership of the open prepare before `runPostHooks`. Read the state; if `openSince` is set, clear it (persist) first, then run the post-hooks. `expireOpenPrepareIfStale` then finds nothing open, because ownership is a single state transition. If the post-hooks fail, finalize reports the failure as it does today; the prepare is already closed, which matches what happens today after a failed post-hook.
  2. **Test seam**: add `public prepareExpiryScheduler: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = (fn, ms) => setTimeout(fn, ms)`, used by `openPrepare`, with the "overridable in tests" comment like `tsPollIntervalMs`.
  3. **Test rewrite**: the "finalize closes it" test captures the scheduled callback instead of relying on 40 ms. After `finalize`, it invokes the captured callback manually and asserts `execsFor('post')` is still 1 (the original assertion). A second prepare then also leaves the count at 1. `HOLA_BACKUP_PREPARE_TIMEOUT_MS` stays set, so the expiry *check* still sees elapsed time. The test pins `openSince` in the past by firing after the threshold, or else uses `isPrepareExpired`'s `now` parameter through a captured clock.
  4. **Regression test**: a docker double whose `post` exec blocks on a deferred, so finalize is paused mid-post-hook. The test fires the captured expiry callback inside that window, releases the deferred, and asserts `execsFor('post')` is exactly 1. Against the old ordering this fails deterministically with 2 (FR-031).
- **Rationale**: FR-029 and FR-031. The 40 ms wall-clock race goes away without lengthening the timeout, and the product race the flake was hiding gets closed.
- **Alternatives**:
  - Raising the timeout to 500 ms. Rejected by FR-029 as blind.
  - Bun fake timers. Not used anywhere in the server suites, and they interfere with the job queue's own timers.

## R12 — Flake #543 (wizard call-count race)

- **Facts**:
  - `clickNext()` (`InstallWizard.channels.test.tsx:135-139`) records `before = draftsApi.update.mock.calls.length`, clicks Next, then `waitFor(() => expect(update.mock.calls.length).toBeGreaterThan(before))` with testing-library's default timeout of 1000 ms.
  - Under a loaded combined run, React plus the debounced draft save can take longer than that, and the assertion then fails with "expected 2 to be greater than 2".
  - The same helper is duplicated in `.grants.test.tsx:85`, `.restore.test.tsx:107,115` and `.profiles.test.tsx:90`.
  - The "#493 regression" test is not a call-count race. It fails on a slow first render, when the heading takes about 2.5 s.
- **Decision**:
  - Extract one shared helper, `src/__tests__/helpers/wizard.ts`, with `clickNext({ expectStep })`. It clicks Next, then `await screen.findByRole('heading', { name: expectStep })` (the observable condition: the step actually advanced), **then** asserts `update.mock.calls.length` is greater than `before`. That is the original assertion, unchanged, now evaluated after the event it depends on.
  - All four files use the shared helper.
  - The initial-render waits in `renderWizard` and in the #493 test use `findBy*` with an explicit `{ timeout: 5000 }`, documented as a *render* budget for a loaded machine, not as a correctness wait. That is the one place the timeout is raised. It is justified because the assertion is about presence, not timing, and 1000 ms is under the 2.5 s observed under load. This is recorded in the ledger evidence.
  - Determinism is proven by running `bun run test` five times consecutively (SC-003), plus the web suite five times under `--pool=forks` with `--maxWorkers` at the CPU count, which is the most loaded configuration available locally.
- **Rationale**: FR-030 and FR-031. Waiting on the step transition removes the race. The call-count assertion keeps its meaning.
- **Alternatives**: A global `configure({ asyncUtilTimeout: 5000 })`. Rejected because it raises every wait blindly, which FR-030 forbids.

## R13 — Deferred work and issue filing

- **Decision**: GitHub write access was granted during specification, so deferred follow-ups are filed as real issues at the end (speckit-next Step 9) and are not left as inline TODOs. `docs/release/pending-issues.md` is used only for anything that could not be filed. Known follow-ups:
  - **Non-hermetic default suite**: `catalog-oci.test.ts:52` fetches httpbin, and its `catch { expect(true).toBe(true) }` tests cannot fail. This is a gap that belongs to task 13.
  - **`app-test.sh` header**: it misdescribes `vm-e2e-suite` as a consumer. Fixed in this spec, so no issue is needed.
  - **A real qualification run** on owner infrastructure. This stays as the blocker on G02 and task 13, and is not an issue.
  - **Making `integration` a required check** after 10 green runs. This is an owner settings action, recorded on task 13.
- **Rationale**: Repository invariant: "deferred work becomes issues, never inline TODOs". It also follows the spec's rule against duplicate issues, so `search/issues` is checked first.
