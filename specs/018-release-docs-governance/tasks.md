---
description: "Tasks for 018 — release documentation, repository governance and security regression"
---

# Tasks: Release documentation, repository governance and security regression

**Input**: `specs/018-release-docs-governance/` (spec.md, plan.md, research.md, data-model.md, contracts/)
**Tests**: requested (FR-014, FR-016, FR-025): governance control tests, docs-check tests, September-findings invariant tests.

Paths are relative to the hola worktree `/home/user/hola-wt/018` unless prefixed `apps:` (`/home/user/apps-wt/018`).

## Phase 1: Setup

- [x] T001 Confirm Bun 1.3.14 on PATH and `bun install --frozen-lockfile` done; record `git rev-parse HEAD` of the base for evidence (no file change)

## Phase 2: Foundational (tooling every story's documents are checked by)

- [x] T002 [P] Write failing tests for the docs check in `packages/release/src/__tests__/docs-check.test.ts`: link to missing file, bad anchor, duplicate-heading slug suffix, link inside fenced block ignored, unknown `hola foo` command, known `hola install` accepted, Tailscale paragraph without "experimental", MCP aggregation paragraph without a not-shipped qualifier, external links collected not fetched; plus a test that runs the check over the committed owned documents and expects 0 issues (per contracts/docs-check.md; data-model.md DocsIssue.rule)
- [x] T003 Implement `packages/release/src/docs/check.ts` (GitHub heading slugs, relative link/anchor resolution, CLI command set parsed from `packages/cli/src/index.ts` `.command('…')`, the two claims rules, `OWNED_DOCS` and `LINK_CHECKED_DOCS` lists) and `packages/release/src/docs/cli.ts` (`docs check [--json]`, exit 0/1/2); add `"docs": "bun src/docs/cli.ts"` to `packages/release/package.json`
- [x] T004 [P] Write tests in `packages/release/src/__tests__/governance.test.ts` for `issue-templates`, `org-2fa`, `support-policy` (present/absent/unverifiable each, user-owned repo → unverifiable, every call is `-X GET`, `CONTROL_IDS` order with `hangar-run` last) per contracts/governance-controls.md (data-model.md Governance control.id, .outcome)
- [x] T005 Implement the three controls in `packages/release/src/governance/controls.ts` (add ids to `CONTROL_IDS` before `hangar-run`; probes through `ghGet` only)
- [x] T006 [P] Write `packages/release/src/__tests__/september-findings.test.ts`: F13 — `packages/web/package.json` `typecheck` names `tsconfig.app.json`, `tsconfig.node.json`, `tsconfig.test.json`; F14 — root `package.json` `test` runs `test:cli` and `.github/workflows/ci-bun.yml` runs `bun run test`; F16 — `.github/workflows/audit.yml` runs `bun audit`; and every test path cited in `docs/security/september-findings.md` exists

**Checkpoint**: `bun run --cwd packages/release test` green except the owned-documents docs test, which goes green as documents land.

## Phase 3: User Story 3 — security model and September findings (P1, task 06/35)

**Independent test**: re-run each finding's tests; the record has 16 sections each with result + real-host blocker; threat-model claims cite sources.

- [x] T007 [US3] Re-run the F-regression tests listed in research.md R5 at this base (`bun --cwd packages/server test <files>`, `cd packages/web && npx vitest run <files>`, `bun --cwd packages/cli test <file>`), `bun audit`, `bun run --cwd packages/web typecheck`; save sanitized outputs to the scratchpad and note pass/fail counts per finding
- [x] T008 [US3] Write `docs/security/september-findings.md`: one section per F01–F16 (priority, title, fix PR/commit, regression tests, command, result at base with counts, date, environment, residual issues with current GitHub state — #534 #535 #536 #549 #551 #552 —, real-host blocker `NOT RUN — needs …`) per data-model.md "Finding regression record"
- [x] T009 [US3] Write `docs/security/threat-model.md`: assets, actors, trust boundaries and controls (trusted operator; Docker socket = host root; app network isolation enforce/legacy; elevated and contract grants with consent; secret-read authorization, redaction, opaque sessions; artifact trust official vs custom; exposure: Traefik, Traefik dashboard, Tailscale experimental, upload lane; authentication: admin key, sessions, SSO modes), explicit non-goals (not hostile multi-tenant isolation), residual risks with issues; every claim cites code/test/spec/ADR

## Phase 4: User Story 1 — newcomer docs (P1, tasks 31/32/33)

**Independent test**: docs check passes on README, quickstart, host-support; capability lists match research.md R1.

- [x] T010 [P] [US1] Write `docs/host-support.md`: OS, CPU (host + CLI), Docker/Compose, RAM/disk (defer to spec 016 requirements page, pending), DNS, TLS (HTTP-01, DNS-01 route53/cloudflare, test CA for qualification only), network/ports; each row tested (with evidence) or theoretical per research.md R2; "this batch's candidate: not yet run" banner
- [x] T011 [P] [US1] Write `docs/quickstart.md` (≤120 lines): CLI install (pinned tag recommended), `hola bootstrap --host`, DNS/TLS choice, `hola credentials`, sign in, `hola catalog`, `hola install`, open the app; "pending re-verification" notes for 016/#677-dependent steps; links to host-support, handbook, operations
- [x] T012 [US1] Edit `README.md` (localized): a one-click link to `docs/quickstart.md` in the opening section (SC-008); "What Hola Does" → Implemented / Experimental / Pending / Not shipped lists with links; Available-documentation list adds the new docs; "Install (production, single host)" gains a one-paragraph pointer that `hola bootstrap` is the verified, version-pinned path and `install.sh` is from-source

## Phase 5: User Story 2 — operator handbook (P1, task 34)

**Independent test**: every command named exists; the three backup notions are distinct.

- [x] T013 [US2] Write `docs/operator-handbook.md`: install, update (`hola update`, `--check`, pre-upgrade snapshot), backup (provider backup vs full-platform manual vs not-shipped scheduled/UI restore), restore (restore-on-install, data-aware rollback, platform volume restore), migrate (replacement host → DISASTER_RECOVERY.md), credential rotation (admin API key, sessions, Authentik bootstrap/provisioner token, Traefik dashboard password, registry credentials `hola registry-cred`, per-app secrets, signature trust config) stating where no supported path exists, troubleshoot (current commands; `hola doctor` pending spec 016), uninstall (`hola uninstall`, `hola teardown` and its flags)
- [x] T014 [US2] Edit `docs/OPERATIONS.md` "Backup & restore" roadmap note (localized) to distinguish the three backup notions and link the handbook; edit "Security note" to link the threat model; touch nothing else

## Phase 6: User Story 6 — private public-content audit (P1, task 39)

**Independent test**: findings file exists only in the scratchpad; no public artifact contains a finding.

- [x] T015 [US6] Fetch full history of both repositories into the scratchpad (never into the worktrees), run the R6 patterns over HEAD and history, list and inspect images (metadata/text chunks; view doc screenshots), scan `examples/`, committed reports/JSON; write `/tmp/claude-0/s/319889414945/scratchpad/018-private-audit.md` with method, coverage per content class, findings (redacted first 4 chars + length, severity per spec clarification, owner action) and false positives
- [x] T016 [US6] Verify no finding value or location appears in the diff of either worktree (grep the redaction prefixes and paths against `git diff`)

## Phase 7: User Story 4 — governance (P2, task 38 contributing)

**Independent test**: governance.json has an outcome for every control for both repos; 0 non-GET calls.

- [x] T017 [US4] Run `bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps` (writes `docs/release/governance.json`)
- [x] T018 [US4] Write `docs/release/GOVERNANCE.md`: results table per repo (control → outcome → observed → probe), Hangar check map (32 ids → control or "not measured"), the proxied-token caveat, and the manual settings task list for the owner (exact Settings path each)
- [x] T019 [P] [US4] Add `CODE_OF_CONDUCT.md` and `SUPPORT.md` (hola) and edit `SECURITY.md` and `.github/ISSUE_TEMPLATE/config.yml` (localized: private vulnerability reporting must be enabled by the owner; interim route; link to `docs/release/POLICY.md`)
- [x] T020 [P] [US4] In apps: add `apps:SECURITY.md`, `apps:CODE_OF_CONDUCT.md`, `apps:SUPPORT.md`, `apps:CONTRIBUTING.md` (pointer to README conventions; spec 017 guides named as pending), `apps:.github/CODEOWNERS`, `apps:.github/ISSUE_TEMPLATE/{bug_report.yml,app_request.yml,config.yml}`, `apps:.github/PULL_REQUEST_TEMPLATE.md`

## Phase 8: User Story 5 — extension guide and policies (P2, tasks 36/37)

**Independent test**: every manifest field, contract, command and API path named exists at this base.

- [x] T021 [P] [US5] Write `docs/extending.md`: custom catalog sources (`hola source`), OCI bundles and signature verdicts/trust config, manifests (link spec 015 manifest-fields contract and apps schema), capability contracts (existing five only), CLI/SDK/HTTP API (`/docs`, `/redoc`, SDK package), MCP: only per-app MCP endpoints; platform aggregation not shipped (spec 002 draft)
- [x] T022 [P] [US5] Write `docs/release/POLICY.md` (release tags and channels, prerelease meaning, support window, security maintenance, disclosure target, breaking-change and deprecation policy; "proposed — awaiting owner approval") and `CHANGELOG.md` (cli-v0.10.0 from its GitHub release; Unreleased 0.11.0 candidate from specs 011–015, pending items labelled)

## Phase 9: User Story 1 (cont.) — reconciliation of existing docs (task 31)

- [x] T023 [US1] Edit `docs/ARCHITECTURE.md` "Authentication" (localized): SSO implemented (link ADR 0001 status note, OPERATIONS SSO), cookie holds an opaque session token (spec 012)
- [x] T024 [US1] Add a dated status note on top of `docs/HOLA_PRD.md` (keep the June note) summarising what shipped since, what is experimental and not shipped, linking README and the ledger
- [x] T025 [US1] Review all eight ADRs; add dated status notes to `docs/adr/0002-cross-app-integration.md` (self-service `apps-data` superseded by `backup@1` + F06 refusal),  `docs/adr/0001-authentication.md` (pt.2 SSO implemented; sessions opaque), `docs/adr/0005-release-channels.md` (implemented; status change to Accepted is an owner decision), `docs/adr/0007-private-tailscale-ingress.md` (experimental until real-tailnet validation), `docs/adr/0008-app-network-isolation.md` (unchanged Proposed; validation outstanding) without changing decision text
- [x] T026 [US1] Write `specs/018-release-docs-governance/notion-updates.md`: proposed edits for the plan of record (tasks 06, 31–39 status), the September introduction (SSO/contracts/channels now implemented, Tailscale experimental, MCP aggregation not shipped, backup distinctions), the capability matrix (tech stack and features page), and the September tracker (current regression result per finding), each with page, section, current text, proposed text, evidence

## Phase 10: Polish, records and follow-ups

- [x] T027 Add `docs check` usage to `docs/release/README.md` and a "Where to read more" line for the new docs in `CLAUDE.md` (localized)
- [x] T028 Run `bun run --cwd packages/release docs check` until 0 issues; fix documents, never weaken rules
- [x] T029 Search for duplicates (`gh api -X GET search/issues -f q='repo:try-hola/hola …'`) then file issues only where none exist for: fresh-user quickstart run on the candidate; real-host F01–F16 negative regression on the candidate; re-point 016/017 pending links after merge; credential rotation gaps (Authentik bootstrap/provisioner token); owner settings tasks posted as ONE comment on #375 (REST `issues/375/comments`), not a new issue; public-content audit count only if findings exist ("N findings reported privately to the owner", no details). Every body ends with the Claude Code footer
- [x] T030 Update `docs/release/ledger.json` for tasks 06, 31, 32, 33, 34, 35, 36, 37, 39 (status `In review` where the document exists and passes the docs check; evidence items with sha, command, environment, result, date, links; open blockers for real-host, fresh-user, release tag, owner approval, sibling re-verification, linking the issues from T029) and add evidence + blockers to task 38 without changing owner/owningPrompt; run `bun run --cwd packages/release ledger render` and `ledger check`
- [x] T031 Claims review: read every owned/edited document against research.md R1 and the cited sources; fix any claim without a citation or contradicting code (FR-013); adversarial pass for unsupported security promises
- [x] T032 Full gate: `bun run lint && bun run typecheck && bun run test && bun run build`, `bun audit`; selftests only if `bin/` changed; apps: `node bin/validate-manifest.mjs` style checks only if apps sources changed (they do not)

## Dependencies

- T002–T006 before documents (the docs check validates them); T007 before T008; T017 before T018 and T030; T015 before T016 and T029; T029 before T030; T028 after all document tasks; T031 then T032 last.
- User stories are otherwise independent: US3, US1, US2, US6 (P1) then US4, US5 (P2).

## Parallel examples

- T002, T004, T006 (three test files) together; T010, T011 together; T019, T020, T021, T022 together.

## Implementation strategy

MVP = Phase 2 tooling + US3 (findings record) + US1 (README/quickstart/host-support), because task 06 is P0 and G01/G11 hinge on the newcomer path. Then US2, US6, US4, US5, reconciliation, records.

## Execution notes (2026-12-15)

- **Base moved during the run.** #678 merged into `main` at `2ecb3d8`, bringing specs 011–017,
  and #677 merged at `0abcc02`. Both were merged into this branch. Specs 016 and 017 are merged
  to `main` but untagged and unreleased, so the docs link `docs/GETTING_STARTED.md` and the
  apps `docs/contributing/*` directly. The "pending" wording and the re-point issue (T029)
  were not needed.
- **No subagents were available** in this session. Implement (T002–T030) and the
  adversarial claims review (T031) were done in the main session, not by separate sonnet
  and opus agents.
- **T011:** the quickstart recommends the default installer rather than a pinned tag. It
  states that no published release carries `SHA256SUMS` yet, a fact found during T031 and
  filed as #695.
- **T029:** filed #691 (F01–F16 real-host regression), #692 (fresh-user quickstart run),
  #693 (credential rotation gaps), #694 (audit count only) and #695 (installer versus
  unsigned releases). Owner settings were posted as one comment on #375.
- **T015/T016:** the audit findings are in the private scratchpad file only. The staged diffs
  were scanned for private addresses, e-mail addresses, tokens and keys, and nothing leaked.
