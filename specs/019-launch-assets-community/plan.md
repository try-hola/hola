# Implementation Plan: Announcement, launch assets and community entry point (no site)

**Branch**: `019-launch-assets-community` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)
**Input**: Feature specification from `specs/019-launch-assets-community/spec.md`

## Summary

Make every launch statement traceable and every launch asset reproducible and clean, without
publishing anything. Deliverables: (1) a claims registry (`docs/launch/claims.json`, rendered
to `docs/launch/CLAIMS.md`) whose check runs in the default test suite, plus a local
`launch drafts <dir>` command that validates the private drafts against it; (2) a
sanitization check (`launch sanitize`) for personal data, real hostnames/addresses, keys and
tokens over text and media metadata, with visible-text records required for every media file;
(3) `bin/vm-capture`, a capture command built on the existing `bin/vm-*` harness and trusted
test TLS that refuses anything but an exact, origin-present, `QUALIFIED` tag, masks the VM's
address, records visible text, and gates its own output through the sanitization check, with
an offline selftest; (4) a Mermaid architecture diagram matching `docs/ARCHITECTURE.md` with a
hermetic agreement test; (5) the community entry point: guidelines, a Discussions setup guide
with owner steps, four category forms, and localized links from SUPPORT, CONTRIBUTING and the
issue chooser; (6) seven private drafts and a series plan in the scratchpad; (7) ledger
evidence and blockers for tasks 40, 42, 43, 44 and a split note on 41. No product behaviour
changes.

## Technical Context

**Language/Version**: TypeScript 6 on Bun 1.3.14 (`.bun-version`); Bash (harness); ES modules for the Playwright script; Markdown/YAML documents
**Primary Dependencies**: none new. `packages/release` uses `node:fs`/`node:path`/`node:zlib`; the capture script uses the root `playwright` devDependency the harness already uses; GIF conversion uses the system `ffmpeg` (checked up front, blocked exit when absent)
**Storage**: committed files (`docs/launch/claims.json`, `CLAIMS.md`, `docs/release/ledger.json`, `LEDGER.md`); capture output under the ignored `logs/capture/<tag>/`
**Testing**: `bun test` in `packages/release` (inside `bun run test` as `test:release`); `bin/vm-capture.selftest.sh` (picked up by `harness-selftest.yml`'s `find`)
**Target Platform**: repository documentation, release tooling CLI, the maintainer's devcontainer for captures
**Project Type**: Bun monorepo (docs + one tooling package + harness)
**Performance Goals**: claims/sanitize/drafts checks < 2 s offline; capture selftest < 60 s
**Constraints**: no network in checks; drafts and media never committed; no settings changes; no Notion edits; no inline TODO/FIXME; existing checks untouched
**Scale/Scope**: ~45 claims, 7 drafts, 4 forms, 5 new TS modules + 4 test files, 1 harness command + selftest + 1 Playwright script, ~6 new docs, ~8 localized edits

## Constitution Check

| Principle | Impact | Status |
|---|---|---|
| I Traefik default ingress | Diagram and drafts state Traefik as the only default entry point; Tailscale drawn and described as the opt-in experimental second path | Pass |
| II Remote catalog | Drafts and diagram cite the remote `try-hola/apps` catalog; no bundled catalog described | Pass |
| III Async lifecycle | Not touched | Pass |
| IV Real/Mock pairs | No service added; the capture command's VM, CLI and browser are stubbed only in its selftest, never in a real run (a missing prerequisite is a blocked exit, not a fake) | Pass |
| V Generic primitives | The contracts article describes only the existing contracts | Pass |
| VI Auth default-on | Demo signs in through the default Authentik SSO; drafts say "where an app supports it" | Pass |
| VII Quality gates | lint/typecheck/test/build; new checks join `test:release`; selftest joins the harness workflow by discovery | Pass |

No violations; Complexity Tracking empty. Re-checked after Phase 1 design: unchanged.

## Project Structure

### Documentation (this feature)

```text
specs/019-launch-assets-community/
├── spec.md, plan.md, research.md, data-model.md, quickstart.md, tasks.md
├── contracts/launch-cli.md        # `launch claims|sanitize|drafts` commands, rules, exit codes
├── contracts/vm-capture.md        # bin/vm-capture usage, refusals, outputs, exit codes
├── contracts/discussion-forms.md  # category plan + form schema the test enforces
└── checklists/requirements.md
```

### Source Code (repository root)

```text
docs/
├── launch/
│   ├── README.md            # NEW placement policy, registry, drafts validation, capture, owner steps
│   ├── claims.json          # NEW claims registry + the one {{HOLA_LANDING_URL}} definition
│   └── CLAIMS.md            # NEW rendered from claims.json (never hand-edited)
├── architecture-diagram.md  # NEW Mermaid topology
├── community/
│   ├── guidelines.md        # NEW help, requests, showcase, announcements, moderation, contribution
│   └── discussions.md       # NEW category plan, forms, owner steps, Discord deferral
├── ARCHITECTURE.md          # localized: link to the diagram
└── release/{ledger.json,LEDGER.md,README.md}   # tasks 40–44; README gains a launch section
.github/
├── DISCUSSION_TEMPLATE/{help,requests,showcase,announcements}.yml   # NEW
└── ISSUE_TEMPLATE/config.yml        # localized: help / requests links
SUPPORT.md, CONTRIBUTING.md          # localized: community links
bin/
├── vm-capture                       # NEW capture command (sources _common.sh, app-test.sh, trusted-tls.sh, vm-settle.sh)
├── vm-capture.selftest.sh           # NEW offline selftest
└── lib/capture.mjs                  # NEW Playwright scenes (reuses authentik-login.mjs)
packages/release/
├── package.json                     # + "launch" script
└── src/
    ├── launch/{claims.ts,sanitize.ts,drafts.ts,diagram.ts,cli.ts}   # NEW
    ├── docs/check.ts                # OWNED_DOCS += the new public docs
    └── __tests__/{launch-claims,launch-sanitize,launch-drafts,launch-community,launch-diagram,launch-capture}.test.ts  # NEW
CLAUDE.md                            # SPECKIT pointer + one "Where to read more" line

$DRAFTS_DIR   # PRIVATE, never committed
├── 00-announcement.md, 01-introduction.md … 06-packaging.md
└── series-plan.md
```

**Structure Decision**: extend `packages/release` (already linted, typechecked and tested in CI)
with one `launch` module rather than a new package; extend the `bin/` harness with one command
rather than a second framework.

## Phases

1. **Checks first**: claims registry types/validate/render + tests; sanitize rules + tests;
   drafts validation + tests; diagram agreement + community form tests; `launch` CLI.
2. **Repository content**: claims registry (every claim against current sources), diagram,
   community docs + forms + localized links, docs/launch/README, docs-check owned list.
3. **Capture tooling**: `bin/lib/capture.mjs`, `bin/vm-capture`, selftest.
4. **Drafts** (private): announcement, six articles, series plan; validate with `launch drafts`.
5. **Records**: duplicate search then issues; ledger 40–44; render; CLAUDE.md; full gate;
   perturbation of each new checker.

## Interfaces

- **Provided**: `launch claims check|render`, `launch sanitize`, `launch drafts` (prompt 09 can
  validate its site copy against the same registry and placeholder); `bin/vm-capture` (prompt
  10 runs it once a release is qualified).
- **Needed**: a committed `docs/release/qualification/*-<tag>-QUALIFIED.json` (prompt 01/10);
  task 14 evidence (prompt 05); the landing URL value (prompt 09).

## Risks

- `ledger.json` concurrent edits → only tasks 40–44 change.
- Sanitization false positives on random bytes in media → metadata is parsed per format (PNG
  chunks, GIF comments); other binaries scan only container header/trailer windows.
- Masking hides an address the page draws in a canvas → human frame review is a documented
  pre-publication step and a ledger blocker.

## Complexity Tracking

None.
