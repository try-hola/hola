# Research: 019 announcement, launch assets and community entry point

Read at `main` 31dbfe4 (branch `019-launch-assets-community`), 2026-12-15. Sources: the
Notion prompt "Before We Announce 09a", the plan of record, the September draft "Introducing
Hola", the archived wireframes (inspiration only), spec 018's documents, the ledger and the
harness. No subagent was used for this research.

## R1 — What the launch may claim today

The authority is spec 018's reconciled documents plus the ledger. Every claim in the registry
cites one of these; nothing is taken from the September draft or the wireframes without a
current source.

| Area | Current truth | Source | Ledger |
|---|---|---|---|
| Lifecycle loop catalog → draft → validate → finalize → deploy → manage | Implemented | `README.md#what-hola-does`, `docs/ARCHITECTURE.md#deployment-lifecycle` | task 13 In progress (real-Docker gate open) |
| One front door: Traefik, no per-app host ports, `<app>.<base>` | Implemented | `docs/ARCHITECTURE.md#request-topology-production-stack` | task 01 In review |
| Per-app networks (`enforce` default) | Implemented; ADR 0008 Proposed | `docs/adr/0008-app-network-isolation.md` | task 01 In review |
| SSO via bundled Authentik, default; native OIDC / forward-auth / LDAP per app | Implemented; "where the app supports it" | `README.md#what-hola-does`, `docs/ARCHITECTURE.md#authentication` | task 21 In progress |
| Capability contracts `auth@1`, `backup@1`, `restore@1`, `push@1`, `container-logs@1` | Implemented | `docs/extending.md`, `docs/adr/0004-capability-contracts.md` | task 03 In review |
| Provider backup (Backrest), coverage, restore-on-install | Implemented | `docs/operator-handbook.md#backup` | task 08 In progress |
| Pre-upgrade snapshots, data-aware rollback, refusal across one-way upgrades | Implemented | `docs/operator-handbook.md` update/restore sections | task 07 In progress |
| Release channels | Implemented; ADR 0005 Proposed | `docs/adr/0005-release-channels.md` | task 15 In progress |
| Signed releases / verified install | On `main`, **no release signed yet** | `README.md#install-the-cli`, hola#652, hola#695 | task 05 In progress |
| `hola doctor` | On `main`, not in any release | `SUPPORT.md` | task 22 In review |
| Catalog: 22 entries, qualification levels | 22 entries, all assessed `community` at try-hola/apps `2c055b9` | `https://github.com/try-hola/apps/blob/main/catalog.json` | task 26 In progress |
| Tailscale private ingress | **Experimental**, no real-tailnet evidence | `docs/TAILSCALE_INGRESS.md` | task 14 In progress (blocker open) |
| Platform MCP aggregation | **Not shipped** (spec 002 draft) | `README.md#what-hola-does` | — (stated as a limit) |
| Per-app MCP endpoints (Hindsight, Omnigraph) | Exist in catalog apps | `docs/extending.md` | task 36 In review |
| Notifications, scheduled platform backups, UI platform restore | Not shipped | `README.md#what-hola-does` | stated as limits |
| Qualified release | **None** (`docs/release/qualification/` empty) | `docs/release/README.md` | task 15, G02 |
| Private vulnerability reporting | **Disabled** on both repos | `SECURITY.md`, `docs/release/GOVERNANCE.md` | task 38 |
| Trusted operator; Docker control = host control; not multi-tenant isolation | Stated model | `docs/security/threat-model.md` | task 35 In review |

**Decision**: claims are typed `capability` (true and shipped on `main` with a qualifier when
unreleased), `limit` (a stated limitation or not-shipped item), `process` (how the project
works: policies, support, contribution) or `cut` (registered so a draft cannot reintroduce it).

**Wireframe/September items that are cut** (registered as `cut`): OrbStack-only install,
`get.hola.sh` one-liner, backups UI with schedules, notifications centre, "one-click install",
SSO as "next act" (now outdated the other way: SSO ships), ADR 0004/0005 "Proposed,
design-only" (contracts are implemented).

## R2 — Claim identifiers and the drafts validation

- **Decision**: `HC-NNN` (clarification 1). Body references `[HC-014]`; the claims table is a
  Markdown table under a `## Claims` heading with columns `ID | Claim | Source | Ledger`.
  The ledger cell is `task NN: <Status>` or `gate GNN: <Status>` or `limit` for limits
  with no ledger anchor; the check recomputes it from `ledger.json` and fails on mismatch.
- **Rationale**: a recomputed status cell makes a draft go stale visibly when the ledger moves
  (the prompt's "final claims after 7 and 8").
- **Alternatives**: generating the tables automatically (rejected: the drafts are private and
  hand-edited; a check is enough); free-text footnotes (rejected: not checkable).

## R3 — Sanitization

- **Decision**: one rule table in `packages/release/src/launch/sanitize.ts`; text files are
  scanned line by line; PNG `tEXt`/`zTXt`/`iTXt`/`eXIf` chunks are parsed (zTXt/iTXt inflated);
  GIF comment and application extensions parsed; other binaries (WebM/MP4) scanned for
  printable runs in the first and last 64 KiB (container metadata) only. Every media file
  must have a `<file>.visible.txt` record, which is scanned as text.
- **Known secrets** (`--secrets-file`, one per line, written 0600 by the capture run) and the
  **private deny list** (`--deny-file`, or `HOLA_SANITIZE_DENY_FILE`; one term per line, kept
  outside the repository) are matched case-insensitively as substrings; the report shows only
  the rule and a hint (`known-secret #3`, `deny-list term #2`), never the value.
- **Rationale**: real hostnames and names are personal data; listing them in the repo would
  itself be the leak, so the owner supplies them privately.
- **Allow**: documentation IPv4 ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24),
  loopback, `0.0.0.0`; documentation domains (clarification 4); placeholder values
  (`<…>`, `${…}`, `{{…}}`, `***`, `changeme`, `example`, `xxxx`, `REDACTED`).
- **Alternatives**: OCR of images (rejected: no new heavy dependency; covered by the visible-
  text record plus a human frame review).

## R4 — Capture tooling on the existing harness

- **Decision**: `bin/vm-capture --release <tag>` reuses `bin/vm-create`, `bin/vm-wait-ssh`,
  `vm_wait_settled`, `tt_install_runtime`/`tt_install_traefik_cert` (trusted TLS, spec 009),
  `hola bootstrap --ref <tag>`, `at_install` (shared per-app steps; `_at_install_exec` is
  overridden locally to pass `--grant backup@1` / `--grant container-logs@1`, the hook the
  library documents for overriding), `bin/vm-destroy`, and `authentikFlow` from
  `bin/lib/authentik-login.mjs`. The env file is rendered exactly as `vm-qualify` renders it.
- **Refusals before any VM** (exit 3, blocked): tag not `^cli-v\d+\.\d+\.\d+(-rc\.\d+)?$`;
  tag absent on origin (`git ls-remote`); no `docs/release/qualification/*-<tag>-QUALIFIED.json`;
  no test CA; missing Proxmox variables; missing `ffmpeg` or Playwright.
- **Masking**: the VM's IP → `192.0.2.10`; `<ip>.sslip.io` → `hola.example`; VM alias →
  `hola-host`. Applied with `sed` to the install transcript and with a page init script
  (MutationObserver over text nodes, `title` and `value` attributes) in the browser, so both
  screenshots and the recorded video show masked text.
- **Install GIF**: the bootstrap stdout is captured with per-line elapsed time, masked, then
  replayed in a terminal-styled page recorded by Playwright (`recordVideo`) and converted
  with `ffmpeg` (palette two-pass) to a GIF capped at 30 s.
- **Demo**: one recorded browser context: install replay (≈30 s) → dashboard sign-in through
  Authentik (≈25 s) → apps list/catalog (≈20 s) → Homepage (≈25 s) → Dozzle live logs
  (≈25 s) → Backrest backup plan (≈25 s); scene holds are fixed so the total lands in
  120–180 s; the run fails if the measured length is outside that window.
- **Output**: `logs/capture/<tag>/` (ignored). The run ends with `launch sanitize` over that
  directory with the known-secrets file; a failure exits 1 and the output is kept for
  inspection but marked `UNSANITIZED`.
- **Rationale**: the prompt forbids a second framework; every piece above already exists in
  `bin/` except the scene script.

## R5 — Architecture diagram

- **Decision**: Mermaid `flowchart` in `docs/architecture-diagram.md` (GitHub renders Mermaid),
  linked from `docs/ARCHITECTURE.md`. Nodes: browser, Traefik, web, server, Docker engine,
  routing files, apps (own networks), Authentik (+ Postgres on `hola-identity`), contract
  gateway `hola-contracts`, `hola-docker-proxy`, `uploads` entrypoint, Tailscale companion
  (dashed, "experimental"), remote catalog / GHCR, `HOLA_DATA_DIR`.
- **Test**: each node label carries a backticked or named term; the test extracts node labels
  and requires each listed term to appear in `docs/ARCHITECTURE.md`, and requires the
  Tailscale node to contain "experimental".

## R6 — Community entry point

- **Decision**: Discussions categories Help (Q&A), Requests (open), Showcase (open),
  Announcements (announcement) (clarification 5). Category forms at
  `.github/DISCUSSION_TEMPLATE/<slug>.yml` with slugs `help`, `requests`, `showcase`,
  `announcements`. GitHub category forms support `title`, `labels` and `body` (the issue-form
  element types except that `name`/`description` top-level keys are not used); the form only
  applies once a category with that slug exists, which is an owner step.
- **Security**: every form begins with a markdown notice pointing vulnerabilities at
  SECURITY.md; the moderation guideline covers a vulnerability posted publicly.
- **Discord**: deferred until demand (plan of record task 44), stated in the guidelines.
- **Settings this session cannot change**: category creation/format, private vulnerability
  reporting → owner steps in `docs/community/discussions.md` and ledger blockers.

## R7 — Drafts placement and the landing placeholder

- **Decision**: drafts are Markdown files in the private scratchpad
  (`$DRAFTS_DIR`); the parent session turns them into
  private Notion pages. `{{HOLA_LANDING_URL}}` is defined once, in `docs/launch/claims.json`
  `placeholders`, with `value: null` and `owner: "prompt 09"`. The registry check fails if
  any other tracked file defines the placeholder (contains the literal outside `docs/launch/`).
- **Rationale**: the prompt keeps drafts and media out of public repositories, and the
  site-host decision (a page on the owner's existing site vs a separate host; the candidate
  project domain does not resolve yet) is prompt 09's. No candidate host is written down
  anywhere in the repository or the drafts.

## R8 — Ledger moves

| Task | From | To | Evidence | Open blockers |
|---|---|---|---|---|
| 40 | Not started | In review | registry check + drafts validation pass | owner approval of positioning and drafts; publication waits for prompt 10 |
| 41 | Not started | Not started (note) | — | — (note: split to prompt 09; site-host decision open) |
| 42 | Not started | In progress | diagram test, sanitize tests, capture selftest, capture run `blocked` | no qualified release; no Proxmox/test CA here; captures, GIF, demo, social assets not produced; human frame review |
| 43 | Not started | In review | drafts validation | Tailscale evidence for part 5 (task 14); owner approval |
| 44 | Not started | In review | community docs + forms tests + docs check | owner creates the four categories; private vulnerability reporting disabled |

Gates G11 and G12 are not touched (their tasks are not complete).
