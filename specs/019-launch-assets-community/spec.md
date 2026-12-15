# Feature Specification: Announcement, launch assets and community entry point (no site)

**Feature Branch**: `019-launch-assets-community`

**Created**: 2026-12-15

**Status**: Draft

**Input**: Hola "Before We Announce" prompt 09a (readiness tasks 40, 42, 43, 44; task 41, the public website, is split to prompt 09). Refresh positioning around a single-host integrated platform; produce a text architecture diagram, reproducible and sanitized capture tooling for screenshots, an install GIF and a 2–3 minute demo on a qualified release pinned by exact tag, the announcement and six article drafts with a six-part series plan (each with a claims table), and a GitHub Discussions community entry point with guidelines and forms. Drafts and captured media stay out of the public repository. The landing page is referenced only through one placeholder, `{{HOLA_LANDING_URL}}`, defined in one place.

## Context

Hola is heading to a single-host, single-operator public beta. Spec 018 reconciled the public documentation (README, quickstart, host-support matrix, operator handbook, threat model, extension guide, release policy, SUPPORT/CONTRIBUTING/SECURITY) and added a documentation check. The latest stable tag is `cli-v0.10.0` and the latest prerelease is `cli-v0.11.0-rc.18`. **No release has been qualified** (`docs/release/qualification/` holds no report) and **no release is signed yet** (hola#652, hola#695). Private vulnerability reporting is disabled on both repositories. GitHub Discussions is enabled on try-hola/hola, but its categories have not been configured.

The September draft "Introducing Hola: A Home Lab That Doesn't Fight You" and the archived marketing and dashboard wireframes are inspiration only. The wireframes describe things that never shipped (an OrbStack-only install, a `get.hola.sh` installer, a backups UI with schedules, a notifications centre); none of those may become a claim.

### Readiness tasks covered

| Task | Outcome this spec delivers | What it cannot prove here (becomes a blocker) |
|---|---|---|
| 40 | Positioning refreshed (single-host integrated platform, public beta with explicit limits) in the announcement and the introduction draft; a machine-checked claims registry every draft must cite | Owner approval of the positioning and publication |
| 41 | Nothing: recorded as split to prompt 09 | The website itself (prompt 09) |
| 42 | Architecture diagram in the repository; capture tooling for screenshots, install GIF and demo, verified offline; a sanitization check; announcement copy | The captures themselves: they need a qualified release and disposable VMs, neither of which exists. Social assets are derived from the captures, so they wait too |
| 43 | Six article drafts and a six-part series plan, each draft with a claims table; the agents/private MCP article drafted as contingent | Tailscale real-tailnet evidence (task 14); publication |
| 44 | Community entry point: Discussions category plan, category forms, moderation, help, requests, showcase and contribution guidelines; private security channel kept separate; Discord deferred | Creating the categories and enabling private vulnerability reporting (repository settings the session cannot change) |

## Clarifications

### Session 2026-12-15

Unattended run; each answer is the recommended option, auto-accepted.

- Q: What form does a claim identifier take in a draft, so that a checker can find every claim and flag unregistered ones? → A: `HC-` followed by three digits (for example `HC-014`), written in square brackets after the sentence it supports (`[HC-014]`); any `HC-<digits>` token anywhere in a draft is treated as a claim reference and must be registered.
- Q: Which ledger status should tasks 40, 42, 43 and 44 take when their artifacts exist and pass the checks but real captures, settings or owner approval are outstanding? → A: 40, 43 and 44 `In review` (their documents and drafts exist and validate; owner approval, publication or settings remain as open blockers); 42 `In progress` (the diagram and tooling exist but the captures themselves, the GIF, demo and social assets, have not been produced); none `Verified`.
- Q: Which public URLs may a claim cite as its source? → A: Only `https` URLs on GitHub under the `try-hola` organization (`github.com/try-hola/…` and `raw.githubusercontent.com/try-hola/…`): release documents, the catalog, issues, releases and Discussions. Anything else must be cited through a repository file.
- Q: Which host names count as "real hostnames" that the sanitization check must reject, given that drafts legitimately link to GitHub? → A: IP-embedding names (`sslip.io`, `nip.io`, `xip.io`), tailnet names (`*.ts.net`), private zones (`.local`, `.lan`, `.home`, `.internal`, `.corp`, `.localdomain`, `.home.arpa`) and every term in the operator's private deny list (where the owner lists their real domains and names, outside the repository). Documentation names (`example.com`/`.org`/`.net`, `*.example`, `*.test`, `*.invalid`, `localhost`) are always allowed.
- Q: Which Discussions format should each of the four categories use? → A: Help as question-and-answer (an answer can be marked), Requests and Showcase as open discussion, Announcements as announcement (only maintainers can start a discussion; anyone can reply).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The owner can approve an announcement whose every statement is true and traceable (Priority: P1)

The owner reads the announcement and six article drafts. Each draft ends with a claims table, and every factual statement in the draft carries a claim identifier that resolves to a repository source (a file, a heading in a file, or a public URL) and to the current readiness-ledger status of the task behind it. Anything the ledger records as not started or deferred is either stated as a limit or left out.

**Why this priority**: Gate G11 (website, release, README, catalog and announcement describe the same qualified product) and the plan's "no unsupported claims" rule both depend on it. An untrue launch post is the most visible failure this work could produce.

**Independent Test**: Run the drafts validation command against the private drafts directory and the registry check against the repository; both pass. Change one draft to cite an unknown claim, or a registry entry to point at a missing file, and the matching check fails.

**Acceptance Scenarios**:

1. **Given** a draft, **When** the drafts validation runs, **Then** every claim identifier in the draft exists in the registry, the draft has a claims table, every claim identifier in the body appears in the table and vice versa, and each table row's ledger status equals the current ledger status of the claim's task.
2. **Given** a registry claim whose task is `Not started` or `Deferred` in the ledger, **When** the registry check runs, **Then** the claim must be marked as a stated limit or as cut; a cut claim referenced by any draft fails the drafts validation.
3. **Given** a registry claim, **When** the registry check runs, **Then** each of its sources resolves: a repository path exists (and its heading anchor, if any, exists), or a URL is an `https` URL on an allowed host.
4. **Given** any draft, **When** it refers to the landing page, **Then** it does so only through `{{HOLA_LANDING_URL}}`, which is defined once in the registry; any other `{{…}}` placeholder or a literal candidate site address fails.

---

### User Story 2 - A maintainer can produce the launch media reproducibly, and nothing personal leaks (Priority: P1)

Once a release is qualified, a maintainer runs one command with the exact release tag. It builds a disposable VM through the existing harness with trusted test TLS, installs that release, signs in, installs Homepage, Dozzle and Backrest with test data and non-production credentials, and writes sanitized screenshots, a short install GIF and a 2–3 minute demo video (install → login → Homepage → Dozzle → Backrest) to a local, ignored directory. A sanitization check runs over the output and fails on personal data, real hostnames or addresses, keys or tokens. Until a qualified release exists the command refuses to run and says why.

**Why this priority**: Task 42; the captures are the evidence readers will judge the product by, and a leaked address, key or name in a launch video cannot be withdrawn.

**Independent Test**: Run the capture command's offline selftest (stubbed VM, CLI and browser): it refuses an inexact or unqualified tag, refuses without the test CA, runs the full flow in dry-run, masks the VM address, and fails when the sanitization check fails. Run the sanitization check's tests: each rule fails on a planted value and passes on the documented placeholders.

**Acceptance Scenarios**:

1. **Given** a tag that is not an exact `cli-vX.Y.Z[-rc.N]` tag, or a tag with no committed `QUALIFIED` report, **When** the capture command runs, **Then** it exits as blocked before any VM exists and names the missing prerequisite.
2. **Given** no test CA, **When** the capture command runs, **Then** it exits as blocked (captures are only taken over trusted TLS).
3. **Given** a capture run, **When** a screenshot or video scene is taken, **Then** the visible text of the page at that moment is recorded beside it with the VM's address and host masked to documentation values, and the sanitization check over the output directory fails if any media file lacks that record or any record or text artifact contains a finding.
4. **Given** a text file or image metadata containing an e-mail address, a non-documentation IPv4 address, an IP-embedding or private-zone hostname, a private-key header, a recognisable token, a credential assignment, a home-directory path with a real user name, a value from the run's known-secrets file, or a term from the operator's private deny list, **When** the sanitization check runs, **Then** it fails and reports the file, line and rule, never the secret value itself.

---

### User Story 3 - A newcomer finds help, and a reporter finds the private security route, without joining a chat server (Priority: P1)

A person who wants help, has an idea, wants to show their setup, or wants to follow announcements finds a Discussions category for each, a short form that asks for what maintainers need, and guidelines that say what happens next. A person with a vulnerability is pointed away from public channels to the private route. No step requires Discord.

**Why this priority**: Task 44 and gate G12 (support, contribution and private vulnerability reporting are ready).

**Independent Test**: Validate the category form files (structure, required fields, a security warning on every form); confirm SUPPORT.md, CONTRIBUTING.md and the issue chooser point at the new guidelines and categories and at SECURITY.md for vulnerabilities; confirm the docs check passes over the new documents and no document makes Discord a prerequisite.

**Acceptance Scenarios**:

1. **Given** the repository, **When** a reader opens the community guidelines, **Then** they find one section each for help, requests, showcase and announcements (purpose, what to include, what maintainers do, when it moves to an issue), plus moderation and contribution guidance.
2. **Given** each Discussions category form, **When** it is validated, **Then** it is a well-formed form with a title, a body containing at least one required field, and a notice that vulnerabilities go to SECURITY.md, not Discussions.
3. **Given** the community documents, **When** a reader looks for chat, **Then** Discord is described as deferred until demand, never required.
4. **Given** settings this session cannot change (creating categories, enabling private vulnerability reporting), **When** the work is recorded, **Then** each is listed as a manual owner step with the exact setting, and as a ledger blocker, never as done.

---

### User Story 4 - A reader can see how Hola fits together in one picture that matches the docs (Priority: P2)

A reader of the README, the architecture document or an article sees a diagram that renders on GitHub and shows the same components, boundaries and request path the architecture document describes, including what is optional and what is experimental.

**Why this priority**: Task 42's diagram; lower than P1 because the architecture document already explains the system in prose.

**Independent Test**: Render the diagram on GitHub; a hermetic test confirms each component the diagram names is a component the architecture document names, and that the experimental path is labelled experimental.

**Acceptance Scenarios**:

1. **Given** the diagram, **When** it is compared with the architecture document, **Then** every node corresponds to a component, network or store the document names, Traefik is the only default entry point, the server alone holds the Docker socket, and Tailscale ingress is labelled experimental.
2. **Given** the architecture document, **When** a reader looks for the diagram, **Then** it is linked from there.

---

### User Story 5 - The owner can see, in the ledger, exactly what this work proved and what it could not (Priority: P2)

The owner opens the readiness ledger and sees tasks 40, 42, 43 and 44 moved from `Not started` with evidence (commit, command, environment, result, date), open blockers for everything that needs a qualified release, real infrastructure, Tailscale evidence, repository settings or owner approval, and task 41 recorded as split to prompt 09.

**Why this priority**: The plan's evidence discipline; nothing is marked done that was not done.

**Independent Test**: `ledger check` passes; no task among 40–44 is `Verified`; each has at least one open blocker naming who can remove it.

**Acceptance Scenarios**:

1. **Given** the capture run could not happen, **When** the ledger is read, **Then** task 42 carries an open blocker naming the missing qualified release and infrastructure, and its capture evidence is `blocked`, never `pass`.
2. **Given** task 41, **When** the ledger is read, **Then** it stays `Not started` with a note that the website is prompt 09's and the site-host decision is open.

### Edge Cases

- A draft paraphrases a claim in words the registry does not use: allowed, as long as the sentence carries the claim identifier; the registry statement is the authority the claim is checked against.
- A claim is true on `main` but in no release yet (for example release signing, `hola doctor`): it must say "on `main`, not yet released" or be cut; the registry records that qualifier.
- A ledger status changes after a draft was written: the drafts validation fails on the stale row until the draft's table is refreshed, so a stale draft cannot be published unnoticed.
- The landing page is not decided: `{{HOLA_LANDING_URL}}` has no value; the registry records that the value is owned by prompt 09.
- A screenshot shows the VM's real address in a place the page renders it (an app URL, a breadcrumb): the address is masked before capture; if any unmasked value remains in the recorded visible text, the check fails the run.
- An app renders text inside a canvas or image that the visible-text record cannot read: the check cannot see it; the capture guide requires a human review of every frame before release, recorded as part of the launch decision.
- Discussions categories already exist with other names: the guide maps the four planned categories onto them; the owner decides; nothing is created by this work.
- A user posts a vulnerability in Discussions: the moderation guideline says to hide it, move the reporter to the private route, and never quote the details.
- Tailscale evidence arrives later: the agents/private MCP article becomes publishable only after task 14's real-tailnet rows pass; until then it carries a contingency banner and its claims are limits.

## Requirements *(mandatory)*

### Positioning and drafts (tasks 40, 43)

- **FR-001**: The announcement and an introduction article MUST position Hola as a single-host integrated platform (one front door, consistent sign-in where an app supports it, lifecycle, capability contracts and data protection) in public beta with explicit limits, not as a Compose wrapper.
- **FR-002**: Six article drafts MUST exist: introduction, one front door, capability contracts, upgrades, agents and private MCP, and app packaging; plus a six-part series plan naming each part's thesis, claims it rests on, dependencies and publication preconditions.
- **FR-003**: The agents/private MCP draft MUST be marked contingent on Tailscale real-tailnet evidence in its first lines and in the series plan, and MUST NOT present Tailscale as supported or platform MCP aggregation as shipped.
- **FR-004**: Drafts and series plan MUST NOT be committed to the public repository; they are written to a private location for the owner to place in the private workspace.
- **FR-005**: Every factual statement in a draft MUST carry a claim identifier of the form `[HC-NNN]` (three digits), and every draft MUST end with a claims table listing each identifier with its source and ledger status. Any `HC-<digits>` token in a draft is a claim reference.
- **FR-006**: No draft may reuse a wireframe or historical claim for a thing that never shipped (OrbStack-only install, `get.hola.sh`, backups UI with schedules, notifications centre, platform MCP aggregation as shipped).

### Claims registry and checks (tasks 40, 42, 43)

- **FR-007**: A machine-readable claims registry MUST live in the repository, with a rendered human-readable view generated from it, following the existing ledger pattern (source of truth plus a rendered file that the check proves current).
- **FR-008**: Each registry claim MUST carry an identifier, a statement, a kind (`capability`, `limit`, `process` or `cut`), one or more sources (repository path with optional heading anchor, or an `https` URL under `github.com/try-hola/` or `raw.githubusercontent.com/try-hola/`) and the ledger task (or gate) it rests on; only `limit` and `cut` claims may have no ledger reference.
- **FR-009**: The registry check MUST fail when a source path or anchor does not resolve, a URL is not `https` or not on an allowed host, a ledger reference does not exist, a claim whose ledger entry is `Not started` or `Deferred` is a `capability` or `process` claim, identifiers repeat, or the rendered view is stale.
- **FR-010**: The registry MUST define the landing-page placeholder `{{HOLA_LANDING_URL}}` exactly once, with no value and its owning prompt; no tracked file outside `docs/launch/` and `specs/` may contain it.
- **FR-011**: A local drafts validation command MUST check a drafts directory: every claim identifier referenced is registered and not cut; body and claims table agree; each table row's ledger status matches the ledger; no identifier-shaped token is unregistered; only defined placeholders are used and the announcement uses the landing placeholder; and the sanitization rules pass over every draft.
- **FR-012**: The registry check MUST run in the default test suite so CI enforces it on every pull request without weakening or disabling any existing check.

### Capture tooling and sanitization (task 42)

- **FR-013**: A capture command MUST reuse the existing disposable-VM harness (VM creation, SSH, settle, trusted test TLS, the shared app-install steps and the browser sign-in) and add no second test framework.
- **FR-014**: The capture command MUST refuse, before creating any VM, a release tag that is not exact, a tag that is not on the origin, a tag without a committed `QUALIFIED` qualification report, and a run without the test CA; each refusal is a distinct "blocked" exit with the reason.
- **FR-015**: The capture command MUST produce: sanitized screenshots of the sign-in, dashboard, catalog, Homepage, Dozzle and Backrest; a short install GIF (at most 30 seconds) from the recorded install; and a demo video of 120–180 seconds covering install → login → Homepage → Dozzle → Backrest, using generated non-production credentials and test data only.
- **FR-016**: The capture command MUST mask the VM's address and IP-embedding host names in everything it records (page text, transcripts) with documentation values, record the visible text of every screenshot and video scene beside it, and register every credential it generated as a known secret for the sanitization check.
- **FR-017**: A sanitization check MUST fail on: e-mail addresses outside documentation domains; IPv4 addresses outside the documentation ranges and loopback; IP-embedding host names (`sslip.io`, `nip.io`, `xip.io`), tailnet names (`*.ts.net`) and private-zone names (`.local`, `.lan`, `.home`, `.internal`, `.corp`, `.localdomain`, `.home.arpa`), while always allowing documentation names (`example.com`/`.org`/`.net`, `*.example`, `*.test`, `*.invalid`, `localhost`); private-key headers; recognisable tokens (GitHub, AWS, Slack, Tailscale, JWT, bearer and similar); credential assignments with non-placeholder values; home-directory paths with non-generic user names; values listed in a known-secrets file; and terms in an operator-supplied private deny list kept outside the repository. It MUST inspect text files and image/video metadata, require a visible-text record for every media file, report file, line and rule, and never print a matched secret value.
- **FR-018**: The capture command MUST run the sanitization check over its output and fail the run when it fails; output goes to an ignored local directory and is never committed.
- **FR-019**: The capture command MUST have an offline selftest (stubbed VM, CLI, browser and media tools) discovered by the existing harness-selftest workflow.

### Architecture diagram (task 42)

- **FR-020**: A text-based diagram that renders on GitHub MUST show the production topology described by the architecture document (Traefik, web, server, Docker engine, the routing files, deployed apps on their own networks, Authentik and its identity network, the contract gateway, the redacting Docker proxy for log collectors, the optional upload lane, and the experimental Tailscale companion), and MUST be linked from the architecture document.
- **FR-021**: A hermetic test MUST confirm that every component the diagram names is named in the architecture document and that the Tailscale path is labelled experimental.

### Community entry point (task 44)

- **FR-022**: Community guidelines MUST cover help, requests, showcase and announcements (purpose, what to include, maintainer response, when a discussion becomes an issue), moderation (code of conduct enforcement, what gets hidden, locked or removed, how a vulnerability posted publicly is handled), and contribution (pointing at CONTRIBUTING.md and the catalog's contributor docs).
- **FR-023**: A Discussions category form MUST exist for each of help (question-and-answer format), requests and showcase (open discussion format), and announcements (announcement format: maintainers start, anyone replies), each carrying a notice that vulnerabilities go through SECURITY.md.
- **FR-024**: SUPPORT.md, CONTRIBUTING.md and the issue chooser MUST point at the guidelines and the categories; SECURITY.md stays the only vulnerability route and no community document may route a vulnerability to Discussions.
- **FR-025**: No community document may make Discord (or any chat server) a prerequisite; it is recorded as deferred until demand.
- **FR-026**: Creating the categories, choosing their formats, and enabling private vulnerability reporting MUST be recorded as manual owner steps with the exact setting path; this work MUST NOT change any repository or organization setting.
- **FR-027**: The new community documents MUST be added to the documentation check's owned set so their links, anchors, commands and claim rules are enforced.

### Ledger and follow-ups

- **FR-028**: The ledger MUST be updated for tasks 40, 42, 43 and 44 (status, evidence, blockers): 40, 43 and 44 move to `In review` and 42 to `In progress`, each with open blockers for what remains, and task 41 MUST be annotated as split to prompt 09 without changing its owner, owning prompt or status; no task may become `Verified`; the rendered ledger MUST be regenerated.
- **FR-029**: Every deferred requirement (captures on a qualified release, Tailscale evidence for the contingent article, category creation, private vulnerability reporting, owner approval and publication) MUST be a ledger blocker. Engineering and settings work MUST also have a GitHub issue, reusing an existing one where the duplicate search finds it (for example the Tailscale validation issue and the governance settings issue); owner decisions (approval, publication) stay ledger blockers only.
- **FR-030**: No inline TODO or FIXME markers may be added; deferred work becomes an issue.

### Key Entities

- **Claim**: identifier (`HC-NNN`, unique), statement, kind (capability / limit / process / cut), sources, ledger reference, qualifier (for example "on `main`, not yet released").
- **Placeholder**: name, value (none yet), owning prompt.
- **Draft**: a private markdown document with claim references in its body and a claims table.
- **Capture run**: release tag, qualification report, VM, masks, known secrets, output files, visible-text records, sanitization result.
- **Sanitization finding**: file, line, rule, a redacted hint (never the value).
- **Discussion category plan**: name, purpose, format (question-and-answer, open, announcement), form file, who may post.
- **Ledger entry**: task, status, evidence, blockers (existing).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 7 of 7 drafts (announcement plus six articles) and the series plan exist privately; 100% of the drafts pass the drafts validation; 0 drafts or media files are committed.
- **SC-002**: 100% of registry claims resolve to an existing source and a ledger entry; 0 claims resting on a `Not started` or `Deferred` entry are presented as capabilities.
- **SC-003**: The landing page placeholder is defined in exactly 1 place, and 0 literal candidate site addresses appear in drafts or repository documents.
- **SC-004**: Each sanitization rule fails on at least one planted example and passes on its documented placeholders; each new checker fails when perturbed (bad claim, fake token, real-looking hostname) and passes when restored.
- **SC-005**: The capture selftest passes offline in under one minute and covers every refusal path plus a full dry run; the real capture run is recorded as a blocker, never a pass.
- **SC-006**: 4 Discussions category forms exist and validate; 0 community documents make Discord a prerequisite or route vulnerabilities to a public channel.
- **SC-007**: Ledger tasks 40, 42, 43 and 44 each carry evidence and at least one open blocker; 0 of them are `Verified`; task 41 is annotated as split.
- **SC-008**: The full repository gate (lint, typecheck, test, build, harness selftests, ledger check, docs check) passes.

## Dependencies

- **Prompt 01 / task 15**: a designated, qualified release. The captures and the final claims depend on it.
- **Prompts 07 and 08**: final claims after catalog qualification and documentation reconciliation; spec 018's documents are the sources claims cite today.
- **Task 14 (prompt 05)**: real-tailnet evidence; the agents/private MCP article is contingent on it.
- **Prompt 09**: the website and the value of `{{HOLA_LANDING_URL}}`.
- **Prompt 10**: owner go/no-go and authorization to publish anything produced here.
- **Owner**: Discussions categories, private vulnerability reporting, approval of positioning and drafts.

## Assumptions

- No Docker daemon, Proxmox endpoint, test CA, tailnet or qualified release exists in this environment; every real run is a blocker.
- The drafts are delivered as markdown files in a private scratch location; the parent session places them as private pages in the owner's workspace.
- Discussion category forms are written to the repository's `.github/DISCUSSION_TEMPLATE/` location, keyed by the category slugs the guide proposes; they take effect when the owner creates categories with those slugs.
- Media conversion (video to GIF) uses a widely available command-line tool that the capture command checks for up front; its absence is a blocked exit, not a silent skip.
- Visible-text records cannot see text drawn inside images or canvases; a human frame review before publication covers that residual.
- Social assets (cards, thumbnails) are cut from the captures and therefore wait for them; they are a blocker on task 42, not a separate deliverable here.
