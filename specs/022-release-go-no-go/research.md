# Research: External preview, release candidate freeze and go/no-go

All facts below were re-measured on 2026-12-15 against `try-hola/hola` `main` `3fddb4e` and
`try-hola/apps` `main` `0894999`. Anchors are `path:line` on that commit.

## R1. Extend `packages/release`, do not build a second ledger

- **Decision**: Add three modules to `packages/release/src` — `candidate/` (freeze record),
  `preview/` (outcome record) and `decision/` (go/no-go report) — and extend `ledger/` in place.
  `docs/release/ledger.json` stays the single status source.
- **Rationale**: The package is already linted, typechecked and tested inside `bun run test`
  (`package.json:13`, `test:release` at `package.json:17`), and its pattern (JSON source of
  truth + deterministic render + staleness test) is exactly what FR-009–FR-013 need:
  `ledger/cli.ts:31` `check()` compares the committed Markdown to `render(ledger)`;
  `__tests__/ledger-render.test.ts` fails the suite when `LEDGER.md` is stale.
- **Alternatives**: a new package (duplicates lint/test wiring); a spreadsheet or Notion
  database as the ledger (not reviewable in PRs, contradicts `docs/release/README.md`
  "one source of truth").

## R2. Risk classification and the no-deferral rule (Clarification 1)

- **Decision**: Add `Risk { class: 'security' | 'data-loss'; severity: 'critical' | 'high' |
  'medium' | 'low'; issues: string[] }` as optional `risk` on `Task` (`ledger/types.ts:48`) and
  `Gate` (`ledger/types.ts:65`). New validator rules in `ledger/validate.ts`:
  `risk-shape` (vocabulary, anchors match the existing `ANCHOR_RE`), `risk-required` (tasks
  01–14 must carry `risk`), and `no-high-risk-deferral` (next to the existing `Deferred` rule at
  `validate.ts:95`: `Deferred` with `risk.severity` in {critical, high} is an error).
  `schemaVersion` stays `1` because the fields are optional and additive.
- **Initial classification** (from the plan of record and the anchors' current titles; each
  is re-read with `gh api` during implementation; a severity is raised to `critical` only when
  an open anchor or a `docs/security/september-findings.md` row says critical): security/high — 01, 02, 03, 04, 05, 06; data-loss/high — 07, 08, 09, 10, 11;
  security/medium — 12, 13 (release gate integrity), 14 (experimental, excluded from supported
  claims, still security-relevant because it exposes apps on a tailnet).
- **Rationale**: The prompt forbids waiving critical/high security or data-loss items for
  schedule; the ledger already forbids `Deferred` without approval but cannot tell a P1 polish
  task from a P0 data-loss one.
- **Alternatives**: forbid deferral of every P0 (too coarse: the plan of record allows a P0's
  scope to be "explicitly narrowed"); a separate risk register (a second ledger).

## R3. Binding evidence to the candidate (Clarification 3)

- **Decision**: Optional `candidate` (64 lowercase hex) on `EvidenceItem`
  (`ledger/types.ts:24`), validated by a new `candidate-shape` rule. The fingerprint is
  `sha256(canonicalJson(identity))`, where `identity` is the freeze record without its
  `fingerprint` and `verification` blocks, reusing `canonicalJson` from
  `trusted-root/compare.ts:72`. Re-verifying refs therefore never changes the fingerprint;
  changing any ref does.
- Gates whose passing evidence must carry the current fingerprint: G02, G04, G05, G06, G07,
  G08, G10 (the ones that test a build). G01, G03, G09, G11, G12 are about documents,
  policy and process; their evidence is bound by commit `ref` as today.
- A real-host qualification report (`docs/release/qualification/*.json`, schema
  `specs/011-launch-baseline-qualification/contracts/qualification-report.schema.json`) is
  matched to the candidate by `candidate.ref === freeze.tagToBe` and
  `candidate.sha === freeze.platform.commit`; a report whose `host.templateId` is `dry-run`
  never counts (`docs/release/README.md`, "Run qualification").
- NOT RUN uses the existing `blocked` result (`ledger/types.ts:22`) with a summary starting
  `NOT RUN:`; `validate.ts` already refuses `Verified` on anything but `pass`.

## R4. Ref existence without network in CI (Clarification 4)

- **Decision**: `candidate verify` (maintainer command, read-only) resolves and records per-ref
  results into `candidate.json` `verification`: platform commit and tag through `git ls-remote
  https://github.com/try-hola/hola` (+ `gh api repos/try-hola/hola/commits/<sha>` for a commit
  not at a ref tip), catalog commit through `gh api repos/try-hola/apps/commits/<sha>`, bundle
  and image digests through the existing anonymous GHCR probe `checkRef`
  (`artifacts/check.ts:38`). Each result is `present`, `missing` or `unverified` (with the error),
  and the block carries the date. `candidate check` (hermetic, in `bun run test`) validates the
  schema, recomputes the fingerprint and reports any ref that is not `present`.
- **Measured here**: an anonymous GHCR manifest `HEAD` works from this environment
  (`ghcr.io/try-hola/backrest:2.2.3` → `sha256:659f4c17…`, matching
  `docs/release/artifact-trust.json`); blob downloads and Docker Hub do not. So bundle digests
  are resolvable now; container pulls on a host are not.
- **Alternatives**: network lookups inside `bun test` (flaky, violates hermetic tests);
  trusting the record without lookups (FR-002 forbids).

## R5. The freeze record's sources

- **Decision**: `candidate freeze` builds `docs/release/candidate.json` from: the platform commit
  (`git rev-parse HEAD` or `--commit`), `--version` (the owner's choice; `none` → `tagToBe:
  null` with reason "candidate version not chosen by the owner"), the catalog (`--catalog
  <path>` or `remoteCatalogSource` at `baseline/catalog.ts:10`, which records the apps sha),
  `catalogRefs()` (`artifacts/check.ts:70`) for the bundle list plus each entry's
  `qualification` block from `catalog.json`, and the CLI/compose/image artifacts as
  `notBuilt` with reason "no release built from this commit" until a tag's workflow has run
  (`cli-release.yml` builds and signs them, `docs/release/POLICY.md` "Releases and tags").
- **Catalog facts**: 32 apps, every one with a stable version, channels `stable` and `beta`;
  `catalog.json` carries tags, never digests. The apps qualification records
  (`qualification/*.json`) total 382 `not-run`, 89 `pass`, 30 `not-applicable`, 19 `blocked`
  across checks and scenarios; host scenarios are `not-run` except one `pass` (immich) and
  one `blocked` (omnigraph); every level is `community` except `postiz` (`experimental`); no
  run has a host (`environment.kind: registry-api`).

## R6. Decision rule (FR-009–FR-012)

- **Decision**: `decide(inputs)` is a pure function returning `{ decision, reasons[] }`.
  NO-GO when any of:
  1. a gate is not `Verified`, or a `Verified` gate has a linked task (gate `tasks` in
     `CATALOGUE`, `ledger/types.ts:107`) that is neither `Verified` nor validly `Deferred`;
  2. a candidate-bound gate (R3) has no passing evidence with the current fingerprint;
  3. the freeze record is invalid, its fingerprint mismatches, `tagToBe` is null, any artifact
     is `notBuilt`, any bundle digest is unresolved, or any ref's verification is not `present`;
  4. no `QUALIFIED` real-host report matches the candidate;
  5. the preview record has no authorized run, fewer participants than the approved minimum
     (5; a participant counts with consent in force and an install attempted), outcomes recorded
     against a fingerprint other than the current one, or any critical issue without a passing
     retest on the current fingerprint;
  6. the ledger has validation errors (including `no-high-risk-deferral`);
  7. the owner approval is absent, not `GO`, or its `inputFingerprint` differs from the
     report's.
  GO only when none applies. Reasons are sorted by gate id then rule id.
- **Input fingerprint**: `sha256(canonicalJson({ ledger, candidate, preview, qualification }))`
  where `qualification` is the sorted list of committed report files and their content hashes.
  The approval file is excluded (otherwise approving would change what was approved).
- **Determinism**: no clock reads; all lists sorted; dates appear only when they come from
  inputs. Tested by rendering twice and by rendering from a shuffled clone.

## R7. Report placement and CI (FR-013, FR-023)

- **Decision**: `decision render` writes `docs/release/go-no-go.json` and
  `docs/release/GO_NO_GO.md`; `decision check` fails when either differs from a fresh render.
  A new `__tests__/decision.test.ts` runs that check over the committed files, so `ci-bun.yml`
  (`bun run test`, `.github/workflows/ci-bun.yml`) enforces staleness on every PR without new
  workflow. The committed decision is NO-GO and that is *not* a test failure: the tests assert
  the report is current and correct, never that it says GO. No merge gate depends on VMs,
  previews or approvals (FR-023). `qualify.yml` and `integration.yml` stay advisory.

## R8. Release documents reuse existing pages (FR-018–FR-020)

- **Decision**: New documents link to, rather than copy, `docs/release/ARTIFACT_TRUST.md`
  ("Verify by hand", "Release order"), `docs/host-support.md` (the matrix),
  `docs/DISASTER_RECOVERY.md`, `docs/operator-handbook.md` (Update, Restore, Troubleshoot) and
  `docs/release/POLICY.md`. New: `docs/release/public-beta/RELEASE_NOTES.md` (draft notes +
  known limitations), `VERIFY_AND_INSTALL.md`, `ROLLBACK_AND_RECOVERY.md`, `RELEASE_ORDER.md`.
- Candidate values appear only inside a generated block delimited by
  `<!-- candidate:begin -->` / `<!-- candidate:end -->`, rendered from `candidate.json` by
  `decision render` and checked by `decision check` (FR-019). Each page opens with a "Draft —
  awaiting owner approval; not a published release" banner (FR-020).
- All four pages join `OWNED_DOCS` (`docs/check.ts:30`) so the documentation check (links,
  registered `hola` commands, experimental Tailscale, MCP) covers them.
- **Finding to record, not fix here**: the README installs from `main`'s `cli-install.sh`
  (`README.md:37`), not a pinned tag, and `cli-install.sh` refuses every published release until
  the first signed one (hola#695). Pinning the documented install to the qualified tag is a
  release-order step after approval (task 15), and G01 is blocked by hola#695 meanwhile.
- **Platform rollback**: `hola update --ref <previous tag>` (`packages/cli/src/index.ts:60`) and
  app rollback `hola rollback <deploymentId> --restore-data` (`docs/operator-handbook.md:58`);
  replacement-host recovery per `docs/DISASTER_RECOVERY.md` (its VM drill is NOT RUN, §8).

## R9. Preview kit and record (task 45, FR-015–FR-017)

- **Decision**: `docs/release/preview/` with `README.md` (process, owner-approved recruitment,
  roles, stop conditions), `CONSENT.md` (consent text and data handling: what is collected,
  where, 90-day retention, deletion on request), `OBSERVATION.md` (unaided-install script from
  public docs only; observer does not help; timing and stuck points), `FEEDBACK.md` (template),
  and `outcomes.json` validated by `preview/validate.ts`. Diagnostics use the existing redacted
  bundle `hola doctor --export <file>` (`packages/cli/src/index.ts:146`), reviewed by the
  participant before sharing, then scanned with `launch sanitize` (`launch/sanitize.ts:354`).
- `outcomes.json` holds `authorization: null` until the owner approves recruitment; participant
  ids are `P01`…; categories only (hardware class, experience level, OS); no free-text names,
  emails or handles — the validator runs the sanitize text scanner (`scanText`,
  `launch/sanitize.ts:161`) over every string.
- Recruitment target 5–10, at least one per experience level (new/intermediate/experienced) and
  at least two hardware classes (x86_64 mini PC/server, arm64 SBC, VM).

## R10. Staging stays private (FR-021, FR-022)

- **Decision**: Announcement, preview invitation and community launch post drafts are created as
  private Notion draft pages; their existence is recorded in the ledger as an evidence link
  (Notion URL only, no copy). `docs/launch/claims.json` already governs claim text (spec 019).
  G11 gets the blocker "public website deferred by the owner to the get2know.io redesign
  (prompt 09); website, release, README, catalog and announcement cannot be compared until it
  exists", removable by the owner.

## R11. Follow-up issues (FR-024)

- **Decision**: Before filing, `gh api 'search/issues?q=repo:try-hola/hola+is:issue+<terms>'`
  (and `repo:try-hola/apps`) for each follow-up; reuse an existing match. Candidates: (a)
  qualification harness lacks host-reboot, negative-isolation, replacement-host recovery and
  catalog cases (`bin/vm-qualify` case list: bootstrap…uninstall, update phase; none of those
  four); (b) documented install not pinned to a tag; (c) run the external preview once
  authorized; (d) G11 website dependency. Existing anchors to reuse rather than duplicate:
  hola#652, #695, #699, #635, #667, #593, #499.

## R12. Owner decisions required before or during implementation

Candidate version; authorization to recruit preview users and the approved channel; approval of
`POLICY.md`, ADR 0005 and ADR 0008; enabling private vulnerability reporting and the Discussions
categories (hola#699); the first signed release and `SHA256SUMS` publication (hola#652, #695);
making `integration` required (hola#635); hola#667 residuals; Proxmox/VM/test-CA infrastructure;
review of the private Notion drafts; the final go/no-go approval.
