---
description: "Tasks for 019 — announcement, launch assets and community entry point (no site)"
---

# Tasks: Announcement, launch assets and community entry point (no site)

**Input**: `specs/019-launch-assets-community/` (spec.md, plan.md, research.md, data-model.md, contracts/)
**Tests**: requested (FR-009, FR-011, FR-012, FR-017, FR-019, FR-021, SC-004): claims, sanitize, drafts, diagram/community tests and the capture selftest.

Paths are relative to the repository root. `drafts:` means the private
directory `$DRAFTS_DIR` (never committed).

## Phase 1: Setup

- [X] T001 Confirm Bun 1.3.14 on PATH and `node_modules` installed; record `git rev-parse HEAD` (31dbfe4) and try-hola/apps `main` sha for evidence (no file change)

## Phase 2: Foundational (the checks every later artifact is validated by)

- [X] T002 [P] Write `packages/release/src/__tests__/launch-sanitize.test.ts`: one failing and one passing case per rule in data-model.md `Sanitization finding.rule` (email vs `@example.com`; IPv4 vs 192.0.2.x/127.0.0.1; `*.sslip.io`/`*.ts.net`/`.lan` vs `hola.example`; PEM private-key header; `ghp_`/`github_pat_`/`AKIA`/`xoxb-`/`tskey-`/JWT/`Bearer` tokens; credential assignment vs `<placeholder>`/`${VAR}`/`changeme`; `/home/<name>` vs `/home/user`; known-secret and deny-list matches whose value never appears in the report); PNG `tEXt`/`zTXt` metadata finding; GIF comment finding; media without `.visible.txt` → `media-unrecorded`; deny/secrets file inside the repo refused
- [X] T003 Implement `packages/release/src/launch/sanitize.ts` (rule table, text scan, PNG/GIF metadata parsers, binary header/trailer windows, visible-text records, known-secret and deny-list matching with positional hints) per contracts/launch-cli.md
- [X] T004 [P] Write `packages/release/src/__tests__/launch-claims.test.ts`: fixture registry + ledger for every rule in data-model.md `ClaimsRegistry`/`Claim` (Claim.id shape and uniqueness, Source.path, Source.anchor, Source.url prefix, Claim.ledger ref and null-only-for-limit/cut, `capability` on a `Not started` entry, Claim.reason for cut, placeholders exactly `HOLA_LANDING_URL`, placeholder literal in another tracked file, stale CLAIMS.md); plus a test running the check over the committed registry expecting 0 issues
- [X] T005 Implement `packages/release/src/launch/claims.ts` (load, validate reusing `anchorsOf` from `docs/check.ts`, render CLAIMS.md grouped by kind with ledger status, placeholder scan over `git ls-files`)
- [X] T006 [P] Write `packages/release/src/__tests__/launch-drafts.test.ts`: fixture drafts directory for each rule in data-model.md `Draft` (unregistered id, cut id, table missing, body/table mismatch, stale ledger cell, undefined placeholder, announcement without `{{HOLA_LANDING_URL}}`, literal landing host, a sanitize finding, series plan exempt from the table rule) and a clean draft that passes
- [X] T007 Implement `packages/release/src/launch/drafts.ts` and `packages/release/src/launch/cli.ts` (`claims check|render`, `sanitize`, `drafts`; exit 0/1/2; `--json`); add `"launch": "bun src/launch/cli.ts"` to `packages/release/package.json`

**Checkpoint**: `bun run --cwd packages/release test` green except the committed-registry test, which goes green once T008 lands.

## Phase 3: User Story 1 — traceable announcement (P1, tasks 40/43)

**Independent test**: `launch claims check` and `launch drafts drafts:` both exit 0; perturbing one claim or one draft makes the matching check fail.

- [X] T008 [US1] Write `docs/launch/claims.json`: the `HOLA_LANDING_URL` placeholder (value null, owner prompt 09), allowed URL prefixes, and the claims from research.md R1 (capabilities with qualifiers, limits, process claims, cut claims from the wireframes/September draft with reasons), each source checked against current files; run `launch claims render` to write `docs/launch/CLAIMS.md`
- [X] T009 [US1] Write `docs/launch/README.md`: placement policy (drafts and media never committed; private workspace), the registry and how to add a claim, `launch drafts` usage, capture command summary linking `bin/vm-capture`, sanitization and the private deny list, the placeholder rule, manual owner steps (approve drafts, frame review, publication via prompt 10)
- [X] T010 [US1] Write drafts: `drafts:00-announcement.md` and `drafts:01-introduction.md` (positioning: single-host integrated platform, public beta with explicit limits; uses `{{HOLA_LANDING_URL}}`), each sentence carrying `[HC-NNN]` and ending with a `## Claims` table
- [X] T011 [P] [US1] Write `drafts:02-one-front-door.md`, `drafts:03-contracts.md`, `drafts:04-upgrades.md`, `drafts:06-packaging.md` with claims tables
- [X] T012 [P] [US1] Write `drafts:05-agents-private-mcp.md` with a contingency banner (Tailscale real-tailnet evidence, task 14), only limit claims for Tailscale and platform MCP aggregation
- [X] T013 [US1] Write `drafts:series-plan.md` (six parts: thesis, claims, dependencies, publication preconditions; part 5 contingent) and run `launch drafts drafts:` until 0 issues

## Phase 4: User Story 2 — reproducible, sanitized captures (P1, task 42)

**Independent test**: `bash bin/vm-capture.selftest.sh` passes offline; `bin/vm-capture --release cli-v0.11.0-rc.18` exits 3 naming the missing QUALIFIED report.

- [X] T014 [P] [US2] Write `bin/lib/capture.mjs`: Playwright scenes per research.md R4 (mask init script, visible-text records per screenshot and per demo scene, install replay page, recorded demo with fixed scene holds and a 120–180 s length check, sign-in via `authentikFlow`), env-only secrets, `CAPTURE_DRY_RUN` writing placeholder artifacts for the selftest
- [X] T015 [US2] Write `bin/vm-capture` per contracts/vm-capture.md (refusal order, env render like vm-qualify, trusted TLS, timed masked transcript, `at_install` with a local `_at_install_exec` override adding `--grant`, ffmpeg GIF, `launch sanitize` gate with a 0600 known-secrets file removed at exit, teardown, `--dry-run`)
- [X] T016 [US2] Write `bin/vm-capture.selftest.sh`: stubbed git/vm-*/bun/ffmpeg; cases: inexact tag → 3; tag not on origin → 3; no QUALIFIED report → 3; no test CA → 3; dry run with a fixture QUALIFIED report → 0 and the expected outputs exist; masking applied to the transcript; sanitize failure (planted secret) → 1; secrets never on argv/stdout — also `packages/release/src/__tests__/launch-capture.test.ts` (pure helpers of `bin/lib/capture.mjs` plus a real `--dry-run` through the real sanitize gate); 29 selftest checks pass

## Phase 5: User Story 3 — community entry point (P1, task 44)

**Independent test**: community test validates four forms and the plan; docs check passes over the new docs; no Discord prerequisite.

- [X] T017 [P] [US3] Write `docs/community/guidelines.md` (help, requests, showcase, announcements, moderation incl. a vulnerability posted publicly, contribution, Discord deferred) and `docs/community/discussions.md` (category plan from data-model.md `Discussion category plan`, form files, owner steps with exact settings paths, private vulnerability reporting step)
- [X] T018 [P] [US3] Write `.github/DISCUSSION_TEMPLATE/{help,requests,showcase,announcements}.yml` per contracts/discussion-forms.md
- [X] T019 [US3] Localized edits: `SUPPORT.md` (Discussions rows → categories + guidelines), `CONTRIBUTING.md` (community section), `.github/ISSUE_TEMPLATE/config.yml` (Help and Requests contact links; security link unchanged) — deviation: `config.yml` keeps one Discussions link ("Question, request or showcase") plus a "Community guidelines" link, because per-category URLs 404 until the owner creates the categories (#699)
- [X] T020 [US3] Add `docs/community/guidelines.md`, `docs/community/discussions.md`, `docs/launch/README.md`, `docs/architecture-diagram.md` to `OWNED_DOCS` in `packages/release/src/docs/check.ts`
- [X] T021 [US3] Write `packages/release/src/__tests__/launch-community.test.ts`: forms per contracts/discussion-forms.md; slug set equals the plan; no community doc says Discord is required; SUPPORT/CONTRIBUTING/config.yml link the guidelines; sanitize passes over `docs/launch`, `docs/community`, `.github/DISCUSSION_TEMPLATE`

## Phase 6: User Story 4 — architecture diagram (P2, task 42)

- [X] T022 [P] [US4] Write `docs/architecture-diagram.md` (Mermaid flowchart per research.md R5) and link it from `docs/ARCHITECTURE.md` "Request topology" (localized one-line edit)
- [X] T023 [US4] Implement `packages/release/src/launch/diagram.ts` (extract node terms) and add the agreement test to `packages/release/src/__tests__/launch-community.test.ts` (every term named in ARCHITECTURE.md; Tailscale node labelled experimental; ARCHITECTURE.md links the diagram) — deviation: the agreement test is its own file, `packages/release/src/__tests__/launch-diagram.test.ts`; the diagram has no Tailscale node (it is opt-in and experimental, said in the prose), so the check is every node legended and every legend term named in ARCHITECTURE.md

## Phase 7: User Story 5 — ledger and follow-ups (P2, tasks 40–44)

- [X] T024 [US5] Search for duplicates (`gh api -X GET search/issues -f q='repo:try-hola/hola is:issue …'`) then file issues only where none exist for: captures on the first qualified release (+ frame review, social assets); Discussions categories + forms activation (owner settings). Reuse existing anchors where found (Tailscale real-tailnet validation, governance settings/private vulnerability reporting). Drafts approval/publication is NOT an issue (owner decision via prompt 10; ledger blocker only, FR-029). Every body ends with the Claude Code footer; record numbers here — no duplicates found; filed #698 (captures on the first qualified release, frame review, social assets) and #699 (create the four Discussions categories); reused #593 (Tailscale real-tailnet validation) and #375 / ledger task 38 (private vulnerability reporting)
- [X] T025 [US5] Update `docs/release/ledger.json` tasks 40, 42, 43, 44 per research.md R8 (evidence: sha, command, environment, result incl. a `blocked` capture item, date, links; open blockers linking T024 issues) and a note on 41 (split to prompt 09); run `ledger render` and `ledger check` — task 40 In review, 42 In progress (capture evidence `blocked`), 43 In review, 44 In review; `ledger check` ok

## Phase 8: Polish

- [X] T026 Add a "Launch assets" section to `docs/release/README.md` and a "Where to read more" line to `CLAUDE.md`
- [X] T027 Claims review: re-read every draft and registry claim against its source; remove anything a wireframe or the September draft asserted without a current source (FR-006) — every registry statement re-read against its sources; the drafts cite only registered ids and `launch drafts` checks body/table agreement and cut phrases
- [X] T028 Full gate: `bun run lint && bun run typecheck && bun run test && bun run build`; every `*.selftest.sh`; `ledger check`; `docs check`; `launch claims check`; `launch sanitize` on the new docs; `launch drafts drafts:`; `git diff` and new files contain no added `TODO`/`FIXME` (FR-030)
- [X] T029 Perturb each new checker (bad claim source, fake token, real-looking hostname, unregistered `HC-999`, stale ledger cell, unqualified tag) and confirm failure, then restore and confirm pass

## Dependencies

- T002–T007 before content (T008+ are validated by them). T008 before T010–T013. T003 before T015/T016 (the capture gate calls sanitize). T017–T018 before T021. T022 before T023. T024 before T025. T028–T029 last.
- User stories are otherwise independent: US1, US2, US3 (P1) then US4, US5 (P2).

## Parallel examples

- T002, T004, T006 (three test files) together; T011, T012 together; T014 with T017, T018, T022.

## Implementation strategy

MVP = Phase 2 checks + US1 (registry and drafts), because G11 and the "no unsupported claims"
acceptance hinge on it. Then US3 (community, G12), US2 (capture tooling, verified offline), US4,
records.
