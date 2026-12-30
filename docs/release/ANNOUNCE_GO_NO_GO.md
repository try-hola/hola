# Announcement go/no-go report

> Generated from the committed release records by `bun run --cwd packages/release decision render`; do not edit. The decision is computed, never chosen: this report grants nothing and nothing here tags, publishes or announces.

## Decision: NO-GO

**Approval request:** Not ready for approval: 24 unmet condition(s); approval cannot be requested until they clear.

Approval on record: absent. Input fingerprint: `23f80c16d17482aa1210f56ef215822d481ae3190d80e8bcbf4bd1f695db13cf`.

**Announcement decision:** Can the public announcement go out for the build being announced, with MCP a supported feature?

It needs gates G01, G02, G03, G04, G05, G06, G07, G08, G09, G10, G11, G12 and requirements R01, a frozen candidate and a valid ledger and decision split (`docs/release/decisions.json`). It includes everything the release decision needs (G02, G03, G04, G05, G06, G07, G08, G09, G12).
The release decision is reported in [GO_NO_GO.md](GO_NO_GO.md).

## Why

| Gate | Rule | Reason |
| --- | --- | --- |
| - | approval-absent | the owner has not recorded an approval in announce-approval.json |
| - | candidate-not-frozen | the candidate is not frozen: 8 problem(s), see candidate.problems |
| - | no-qualified-report | no committed report is a QUALIFIED real-host run of this candidate tag and commit |
| - | preview-not-authorized | the owner has not authorized an external preview |
| G01 | gate-not-verified | G01 is In progress with 2 open blocker(s) |
| G02 | gate-missing-candidate-evidence | G02 has no passing evidence carrying the current candidate fingerprint |
| G02 | gate-not-verified | G02 is In progress with 4 open blocker(s) |
| G03 | gate-not-verified | G03 is In progress with 1 open blocker(s) |
| G04 | gate-missing-candidate-evidence | G04 has no passing evidence carrying the current candidate fingerprint |
| G04 | gate-not-verified | G04 is In progress with 1 open blocker(s) |
| G05 | gate-missing-candidate-evidence | G05 has no passing evidence carrying the current candidate fingerprint |
| G05 | gate-not-verified | G05 is In progress with 1 open blocker(s) |
| G06 | gate-missing-candidate-evidence | G06 has no passing evidence carrying the current candidate fingerprint |
| G06 | gate-not-verified | G06 is In progress with 1 open blocker(s) |
| G07 | gate-missing-candidate-evidence | G07 has no passing evidence carrying the current candidate fingerprint |
| G07 | gate-not-verified | G07 is In progress with 1 open blocker(s) |
| G08 | gate-missing-candidate-evidence | G08 has no passing evidence carrying the current candidate fingerprint |
| G08 | gate-not-verified | G08 is In progress with 1 open blocker(s) |
| G09 | gate-not-verified | G09 is In progress with 1 open blocker(s) |
| G10 | gate-missing-candidate-evidence | G10 has no passing evidence carrying the current candidate fingerprint |
| G10 | gate-not-verified | G10 is In progress with 1 open blocker(s) |
| G11 | gate-not-verified | G11 is In progress with 2 open blocker(s) |
| G12 | gate-not-verified | G12 is In progress with 17 open blocker(s) |
| R01 | requirement-missing-candidate-evidence | R01 has no passing evidence carrying the current candidate fingerprint |
| R01 | requirement-not-met | R01 is In progress with 2 open blocker(s) |

## Candidate

| Field | Value |
| --- | --- |
| Version | not chosen |
| Tag to be created | none |
| Platform commit | `3fddb4eae17da7987ba62e069b62c9d3de0b6e21` |
| Catalog commit | `08949990ea68e16e620d9189185183aff62ad862` |
| Fingerprint | `9e4dc47341e6f23c510e7638916ddeaf2f25a5036553f5892a1208804b0031a0` |
| Frozen | no |

Not frozen because:

- tagToBe is null: candidate version not chosen by the owner
- 7 artifact(s) notBuilt: no release has been built from this commit

## Gates

| Gate | Title | Status | Passed | Candidate-bound | Counting evidence | Open blockers | Open tasks |
| --- | --- | --- | --- | --- | --- | --- | --- |
| G01 | An unfamiliar user installs Hola from public instructions and opens their first app without help. | In progress | no | no | 0/1 | 2 | 16, 17, 32, 45 |
| G02 | Designated release passes real-host Docker, browser, bootstrap/update and recovery qualification; exact build pinned. | In progress | no | yes | 0/4 | 4 | 13, 15 |
| G03 | No unresolved critical/high-impact security or data-loss issues in supported configurations. | In progress | no | no | 0/1 | 1 | 01, 02, 03, 04, 06, 07, 08, 10 |
| G04 | App/control-plane boundaries and privilege grants validated with positive and negative tests. | In progress | no | yes | 0/1 | 1 | 01, 02, 03 |
| G05 | Official release artifacts and bundles have verifiable provenance; tampering refused according to documented policy. | In progress | no | yes | 0/2 | 1 | 05, 29 |
| G06 | Replacement-host disaster recovery demonstrated, including backup provider and SSO/secret handling. | In progress | no | yes | 0/1 | 1 | 11 |
| G07 | Each advertised catalog entry meets published qualification status with dated evidence. | In progress | no | yes | 0/1 | 1 | 26, 27, 28 |
| G08 | Authentication, upgrades, rollback and uninstall work as documented, including interruption/failure. | In progress | no | yes | 0/1 | 1 | 07, 09, 12, 21 |
| G09 | Experimental/unsupported features and known limitations are clearly identified. | In progress | no | no | 1/1 | 1 | 14, 27, 31, 33 |
| G10 | External preview users have successfully installed and operated Hola; critical feedback resolved and retested. | In progress | no | yes | 0/1 | 1 | 45 |
| G11 | Website, release, README, catalog and announcement describe the same qualified product. | In progress | no | no | 0/1 | 2 | 31, 40, 41, 42 |
| G12 | Support, contribution and private vulnerability reporting are ready. | In progress | no | no | 1/3 | 17 | 30, 34, 35, 36, 37, 38, 39 |

### G01 open blockers

- No independent fresh-user run of the quickstart (hola#692) and no external preview (hola#718). Removable by: Owner authorizes an independent run and the preview.
- The installer refuses every published release until the first signed release exists (hola#695), and the README installs from main rather than a pinned tag (finding recorded in spec 022 research R8; pinning is a post-approval release-order step, hola#717). Removable by: Owner publishes the first signed release (hola#652, hola#695) and approves pinning the documented install.

### G02 open blockers

- No candidate version, tag or built artifacts exist, so there is nothing for a real-host run to qualify (docs/release/candidate.json). Removable by: Owner chooses the candidate version.
- Planning only: no stable-channel candidate is designated. The proposal (cli-v0.11.0-rc.18 as candidate; the plan of record calls cli-v0.10.0 the baseline, which is 106 commits behind main) awaits an owner decision. Removable by: Owner designates the candidate; a real `bin/vm-qualify` report for it is committed.
- `integration` is not a required check until it has 10 consecutive green runs on main (try-hola/hola#635, owner action). Removable by: Owner marks the check required after 10 green runs.
- No real-host replacement-host recovery evidence: the opt-in `recovery` phase of bin/vm-qualify has not run (the 2026-12-28 run used --phase all, which is fresh and update only; G06, task 11, hola#646). Removable by: Owner runs bin/vm-qualify --phase recovery with the replacement-VM address and off-host restic repository listed in docs/release/README.md, and the report is committed (hola#646).

### G03 open blockers

- Real-host regression of the September findings F01-F16 on the candidate has not run (hola#691), and open security items remain (hola#478, hola#538, hola#552, hola#551, hola#656). Removable by: Owner provides the infrastructure; the findings are re-run on the candidate.

### G04 open blockers

- Real-host positive and negative boundary tests have not run; a candidate fingerprint does not exist to bind them to. Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.

### G05 open blockers

- First signed release (observed: cli-v0.11.0-rc.19), apps signing backfill (observed: 32/36 signed) and verification against produced artifacts: images, bundles and attestations still unverified (hola#652, hola#527). Removable by: Owner runs the image, bundle and attestation verification in docs/release/ARTIFACT_TRUST.md "Verify by hand" against a signed release and installs on a qualification VM against the signed catalog (hola#652).

### G06 open blockers

- The replacement-host recovery drill has not been run on disposable VMs (hola#646); restoring a restore provider from its own captures is circular (hola#499). Removable by: Owner provides disposable VMs and runs the drill.

### G07 open blockers

- Catalog qualification evidence is registry-only; no disposable-host run exists (apps#254, apps#255, hola#679). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.

### G08 open blockers

- Real-host upgrade, rollback, interruption and host-restart behaviour is unproven; the harness has no reboot case (hola#716); the Authentik login branding is open (hola#408). Removable by: Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed.

### G09 open blockers

- Real-tailnet validation is NOT RUN (hola#593) and the host matrix has no row tested on the candidate. Removable by: Owner provides a tailnet and a qualified candidate.

### G10 open blockers

- No preview authorization and no qualified candidate (tasks 15 and 45; hola#718). Removable by: Owner authorizes the preview and chooses the candidate.

### G11 open blockers

- Public website deferred by the owner to the get2know.io redesign (prompt 09); website, release, README, catalog and announcement cannot be compared until it exists (hola#719). Removable by: Owner delivers the get2know.io redesign (prompt 09) so the website exists.
- Owner review of the private Notion drafts (announcement, preview invitation, community post) is outstanding. Removable by: Owner reviews the private drafts.

### G12 open blockers

- try-hola/apps: secret-scanning is absent (disabled). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps .security_and_analysis.secret_scanning.status).
- try-hola/apps: push-protection is absent (disabled). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps .security_and_analysis.secret_scanning_push_protection.status).
- try-hola/apps: branch-protection is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- try-hola/apps: force-push-blocked is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- try-hola/apps: required-checks is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- try-hola/apps: required-reviews is absent (HTTP 404 (not configured)). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- try-hola/apps: code-of-conduct is absent (files.code_of_conduct is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/community/profile).
- try-hola/apps: contributing is absent (files.contributing is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/community/profile).
- try-hola/apps: codeowners is absent (no CODEOWNERS file). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/contents/.github/CODEOWNERS | repos/try-hola/apps/contents/CODEOWNERS | repos/try-hola/apps/contents/docs/CODEOWNERS).
- try-hola/apps: security-policy is absent (no SECURITY.md). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/contents/SECURITY.md | repos/try-hola/apps/contents/.github/SECURITY.md | repos/try-hola/apps/contents/docs/SECURITY.md).
- try-hola/hola: required-reviews is absent (required_approving_review_count: 0). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/branches/main/protection).
- try-hola/hola: code-of-conduct is absent (files.code_of_conduct is null). Removable by: Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/community/profile).
- Hangar governance run not performed: the Hangar tooling is not available to this environment. Removable by: Owner runs the Hangar governance checks across both repositories and records the result.
- try-hola/apps: hangar-run is unverifiable (not performed by this check). Removable by: Owner verifies manually in repository settings (n/a (manual)) with a token that can read it.
- try-hola/hola: hangar-run is unverifiable (not performed by this check). Removable by: Owner verifies manually in repository settings (n/a (manual)) with a token that can read it.
- try-hola/apps: dependabot-alerts is unverifiable (HTTP 403 (needs admin access)). Removable by: Owner verifies manually in repository settings (repos/try-hola/apps/vulnerability-alerts) with a token that can read it.
- try-hola/hola: dependabot-alerts is unverifiable (HTTP 403 (needs admin access)). Removable by: Owner verifies manually in repository settings (repos/try-hola/hola/vulnerability-alerts) with a token that can read it.

## Requirements

Requirements the owner added after the plan of record. Their evidence must carry the current candidate fingerprint.

| Requirement | Title | Status | Passed | Counting evidence | Open blockers |
| --- | --- | --- | --- | --- | --- |
| R01 | MCP (the AI tools) is a supported feature, no longer experimental and off by default, in the build being announced. | In progress | no | 0/0 | 2 |

### R01 open blockers

- No evidence that MCP is supported on a frozen candidate. MCP qualification (bin/vm-qualify --phase mcp) is not release evidence today, and the decision refuses a committed qualification report that carries an mcp phase. Removable by: A maintainer records passing MCP evidence bound to the candidate being announced, once MCP is no longer experimental.
- MCP ships experimental and off by default in the release the release decision covers (owner decision, 2026-12-30). Which release makes it a supported feature is not decided. Proposal, not a decision: MCP ships as supported in 0.12.0, and the announcement is of that build. Removable by: Owner decides which release makes MCP a supported feature.

## Tasks

| Task | Priority | Status | Risk | Anchors | Evidence | Open blockers |
| --- | --- | --- | --- | --- | --- | --- |
| 01 | P0 | In review | security/high | hola#480 | 4 | 4 |
| 02 | P0 | In review | security/high | hola#522 | 3 | 4 |
| 03 | P0 | In review | security/high | hola#500, hola#531 | 3 | 3 |
| 04 | P0 | In review | security/high | hola#438, hola#478, hola#525 | 3 | 6 |
| 05 | P0 | In progress | security/high | hola#527, hola#528, hola#551, hola#552 | 12 | 6 |
| 06 | P0 | In review | security/high | hola#534, hola#535, hola#536, hola#549, hola#551, hola#552, hola#691 | 3 | 3 |
| 07 | P0 | In progress | data-loss/high | apps#45, hola#284, hola#562 | 4 | 4 |
| 08 | P0 | In progress | data-loss/high | hola#538, hola#539, hola#540 | 4 | 4 |
| 09 | P0 | In progress | data-loss/high | apps#134, hola#542 | 4 | 3 |
| 10 | P0 | In progress | data-loss/high | hola#413, hola#573 | 4 | 4 |
| 11 | P0 | In progress | data-loss/high | hola#499 | 3 | 4 |
| 12 | P0 | In progress | security/medium | hola#417 | 4 | 3 |
| 13 | P0 | In progress | security/medium | hola#244, hola#532, hola#543, hola#634, hola#635 | 8 | 3 |
| 14 | P0 | In progress | security/medium | hola#593 | 3 | 2 |
| 15 | P0 | In progress | - | - | 4 | 3 |
| 16 | P1 | In review | - | hola#681, hola#684 | 5 | 3 |
| 17 | P1 | In review | - | hola#452, hola#681 | 5 | 2 |
| 18 | P1 | In review | - | hola#614, hola#615, hola#616, hola#617, hola#618, hola#619, hola#620, hola#681 | 3 | 1 |
| 19 | P1 | In progress | - | hola#673, hola#681, hola#682 | 4 | 2 |
| 20 | P1 | In progress | - | apps#148, hola#453, hola#624 | 3 | 1 |
| 21 | P1 | In progress | - | hola#408 | 3 | 1 |
| 22 | P1 | In review | - | hola#681 | 5 | 2 |
| 23 | P1 | In progress | - | hola#681, hola#683 | 3 | 2 |
| 24 | P1 | In review | - | hola#546, hola#603, hola#681 | 5 | 2 |
| 25 | P1 | In progress | - | hola#623 | 2 | 2 |
| 26 | P1 | In progress | - | - | 5 | 6 |
| 27 | P1 | In progress | - | - | 3 | 3 |
| 28 | P1 | In progress | - | - | 2 | 4 |
| 29 | P1 | In progress | - | - | 5 | 3 |
| 30 | P1 | In progress | - | apps#25, apps#27, apps#28, apps#33, apps#34 | 2 | 2 |
| 31 | P1 | In review | - | - | 2 | 2 |
| 32 | P1 | In review | - | hola#692, hola#695 | 2 | 2 |
| 33 | P1 | In review | - | - | 2 | 1 |
| 34 | P1 | In review | - | hola#693 | 2 | 2 |
| 35 | P1 | In review | - | - | 3 | 1 |
| 36 | P1 | In review | - | - | 2 | 1 |
| 37 | P1 | In review | - | - | 3 | 1 |
| 38 | P1 | In progress | - | hola#375 | 5 | 22 |
| 39 | P1 | In review | - | hola#694 | 2 | 2 |
| 40 | P1 | In review | - | - | 4 | 3 |
| 41 | P1 | Not started | - | - | 0 | 1 |
| 42 | P1 | In progress | - | hola#698 | 5 | 3 |
| 43 | P1 | In review | - | hola#593 | 3 | 3 |
| 44 | P1 | Deferred | - | hola#375, hola#699 | 4 | 0 |
| 45 | P1 | In progress | - | - | 3 | 3 |

## Qualification reports

| File | Verdict | Counted | Why |
| --- | --- | --- | --- |
| qualification/2026-12-28-cli-v0.11.0-rc.22-QUALIFIED.json | QUALIFIED | no | no candidate tag has been chosen |

## Catalog

34 bundle(s) in the freeze record; 34 digest(s) resolved; by qualification level: community: 33, experimental: 1; assessed on a real host: 6.

## External preview

Authorized: no. Participants: 0.
Outcomes: none yet.
Open critical issues: none.

## Residual risks

| Item | Class | Severity | Status | Issues |
| --- | --- | --- | --- | --- |
| task 01 | security | high | In review | hola#480 |
| task 02 | security | high | In review | hola#522 |
| task 03 | security | high | In review | hola#500, hola#531 |
| task 04 | security | high | In review | hola#438, hola#478, hola#525 |
| task 05 | security | high | In progress | hola#527, hola#528, hola#551, hola#552 |
| task 06 | security | high | In review | hola#534, hola#535, hola#536, hola#549, hola#551, hola#552, hola#691 |
| task 07 | data-loss | high | In progress | apps#45, hola#284, hola#562 |
| task 08 | data-loss | high | In progress | hola#538, hola#539, hola#540 |
| task 09 | data-loss | high | In progress | apps#134, hola#542 |
| task 10 | data-loss | high | In progress | hola#413, hola#573 |
| task 11 | data-loss | high | In progress | hola#499 |
| task 12 | security | medium | In progress | hola#417 |
| task 13 | security | medium | In progress | hola#244, hola#532, hola#543, hola#634, hola#635 |
| task 14 | security | medium | In progress | hola#593 |
| gate G03 | security | high | In progress | apps#45, hola#284, hola#413, hola#438, hola#478, hola#480, hola#500, hola#522, hola#525, hola#531, hola#534, hola#535, hola#536, hola#538, hola#539, hola#540, hola#549, hola#551, hola#552, hola#562, hola#573, hola#691 |
| gate G04 | security | high | In progress | hola#480, hola#500, hola#522, hola#531 |
| gate G05 | security | high | In progress | hola#527, hola#528, hola#551, hola#552 |
| gate G06 | data-loss | high | In progress | hola#499 |
| gate G08 | data-loss | high | In progress | apps#134, apps#45, hola#284, hola#417, hola#542, hola#562 |

## Gate placement

Which decision holds each gate, and why. Edit `docs/release/decisions.json` to move one; a gate carrying, or linking a task carrying, a critical or high security or data-loss risk cannot leave the release decision.

| Gate | Decision | Why |
| --- | --- | --- |
| G01 | announcement | Proposal: the announcement. Its evidence is an unfamiliar user installing from public instructions, which is the external preview (task 45 links G01 and G10); kept on the release, it would bring the preview back in through the linked task. Tasks 16, 17 and 32 stay tracked in the ledger. |
| G02 | release | Owner decision: the release. Real-host qualification of the exact build that ships. |
| G03 | release | Owner decision: the release. Critical and high security or data-loss items cannot be deferred. |
| G04 | release | Owner decision: the release. Isolation and grants, high security risk. |
| G05 | release | Owner decision: the release. Signed, verifiable artifacts, high security risk. |
| G06 | release | Owner decision: the release. Replacement-host recovery, high data-loss risk. |
| G07 | release | Proposal: the release. The release ships the catalog pinned in the freeze record and shows each entry's qualification level to every user, so a wrong level is a wrong product statement whether or not anything is announced. |
| G08 | release | Owner decision: the release. Authentication, upgrade, rollback and uninstall, high data-loss risk. |
| G09 | release | Proposal: the release. The release ships MCP and Tailscale as experimental, so saying so clearly is part of the release itself; it also links task 14 (security, medium). |
| G10 | announcement | Owner decision: the announcement. The external preview runs before the announcement. |
| G11 | announcement | Owner decision: the announcement. Website, README, catalog and announcement describing the same product. |
| G12 | release | Proposal: the release. Security reports and support requests can arrive the day a stable release is public, and the governance controls protect what the release installs. The community channel (task 44) is already Deferred, so the gate holds no announcement-only work. |

## Proposals (not decisions)

- MCP ships as a supported feature in 0.12.0, and the announcement is of that build (not decided).
- The 5 to 10 person external preview (G10, task 45) runs on that build (not decided).

## Owner actions

- Choose the candidate version and tag
- Authorize external preview recruitment and the approved channel
- Approve docs/release/POLICY.md and ADR 0005 (ADR 0008 was ratified 2026-12-17)
- Enable private vulnerability reporting and create the Discussions categories (hola#699)
- Publish the first signed release and SHA256SUMS (hola#652)
- Make the integration check required after 10 consecutive green runs on main (hola#635)
- Resolve the hola#667 residuals (hola#667)
- Provide the Proxmox, template VM, runner and test CA infrastructure for bin/vm-qualify
- Review private Notion drafts: announcement, preview invitation, community post
- Website deferred to the get2know.io redesign (prompt 09)
- Record the release approval in docs/release/approval.json
- Record the announcement approval in docs/release/announce-approval.json
- Gate G02 passes, hola#652 ships a signed release, and the owner approves each draft after re-running the drafts validation. (hola#652)
- Organization owner confirms Settings → Authentication security → Require two-factor authentication, or re-runs the checker with an owner token.
- Owner accepts the documented provider-first procedure, or a provider bootstrap path is built. (hola#499)
- Owner applies or rejects specs/018-release-docs-governance/notion-updates.md.
- Owner approves and merges the try-hola/apps spec 023 change, then runs the integration test with HOLA_IT_ATTESTED_BUNDLE naming an attested pre-release.
- Owner approves or amends docs/release/POLICY.md.
- Owner approves the backfill dispatch; the weekly rescan runs on its schedule or by owner-approved dispatch. (apps#306)
- Owner authorises and runs the disposable fork test described in hola#652 step 2. (hola#652)
- Owner authorizes an independent run and the preview. (hola#692)
- Owner authorizes recruitment of about five to ten participants and the approved channel (docs/release/preview/README.md).
- Owner authorizes the external preview and its channel.
- Owner authorizes the preview and chooses the candidate. (hola#718)
- Owner chooses the candidate and the real-host qualification report is committed. (hola#718)
- Owner chooses the candidate version.
- Owner chooses the candidate version; the release workflow then builds the artifacts and `candidate freeze --version <x.y.z>` records them.
- Owner closes or re-scopes #536/#549 and confirms #551/#552 are resolved by spec 013.
- Owner decides which release makes MCP a supported feature.
- Owner delivers the get2know.io redesign (prompt 09) so the website exists. (hola#719)
- Owner designates the candidate; a real `bin/vm-qualify` report for it is committed.
- Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps .security_and_analysis.secret_scanning.status).
- Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps .security_and_analysis.secret_scanning_push_protection.status).
- Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/branches/main/protection).
- Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/community/profile).
- Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/contents/.github/CODEOWNERS | repos/try-hola/apps/contents/CODEOWNERS | repos/try-hola/apps/contents/docs/CODEOWNERS).
- Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/apps/contents/SECURITY.md | repos/try-hola/apps/contents/.github/SECURITY.md | repos/try-hola/apps/contents/docs/SECURITY.md).
- Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/branches/main/protection).
- Owner enables/adds it, then re-run governance check (manual check: repos/try-hola/hola/community/profile).
- Owner installs on a qualification VM after the backfill and records the verdicts (hola#652). (hola#652)
- Owner marks the check required after 10 green runs. (hola#635)
- Owner provides a tailnet and a qualified candidate. (hola#593)
- Owner provides a tailnet and runs hola#593. (hola#593)
- Owner provides an authorized disposable tailnet (never the production tailnet) and a disposable host; each validation.md row is run and recorded with environment, date and result.
- Owner provides disposable VMs and runs the drill. (hola#646)
- Owner provides disposable VMs; hola#646 tracks the drill. (hola#646)
- Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed. (hola#681)
- Owner provides the Proxmox endpoint and token, template VM, runner and test CA listed in docs/release/README.md, and a real bin/vm-qualify run for the chosen candidate is committed. The missing harness cases are tracked in hola#716. (hola#716)
- Owner provides the infrastructure above; hola#691 tracks the run. (hola#691)
- Owner provides the infrastructure; the findings are re-run on the candidate. (hola#691)
- Owner publishes the first signed release (hola#652, hola#695) and approves pinning the documented install. (hola#695)
- Owner ratifies (or records why not) ADR 0005.
- Owner review of the private drafts; re-run the drafts validation on the day they are published.
- Owner reviews and approves or rejects the private draft.
- Owner reviews the private drafts.
- Owner runs bin/vm-qualify --phase recovery with the replacement-VM address and off-host restic repository listed in docs/release/README.md, and the report is committed (hola#646). (hola#646)
- Owner runs image-scan.yml / the release scan job and bin/vm-qualify with the new image (hola#652, hola#551, hola#552). (hola#652)
- Owner runs the Hangar governance checks across both repositories and records the result.
- Owner runs the image and attestation commands in docs/release/ARTIFACT_TRUST.md "Verify by hand" against cli-v0.11.0-rc.19 or later and records the result (hola#652). (hola#652)
- Owner runs the image, bundle and attestation verification in docs/release/ARTIFACT_TRUST.md "Verify by hand" against a signed release and installs on a qualification VM against the signed catalog (hola#652). (hola#652)
- Owner triages the private findings referenced by hola#694. (hola#694)
- Owner verifies Settings -> Actions -> Workflow permissions = read, or re-runs governance check with an admin token.
- Owner verifies manually in repository settings (n/a (manual)) with a token that can read it.
- Owner verifies manually in repository settings (repos/try-hola/apps/vulnerability-alerts) with a token that can read it.
- Owner verifies manually in repository settings (repos/try-hola/hola/vulnerability-alerts) with a token that can read it.
- Owner-provided infrastructure (docs/release/README.md, Owner-provided infrastructure).
- The remaining #413 scope is implemented or explicitly deferred by the owner. (hola#413)
- Those issues closed or explicitly deferred by the owner (hola#660)

## Approval

State: absent.

Not ready for approval: 24 unmet condition(s); approval cannot be requested until they clear.

Only the owner, or someone on the owner's explicit instruction, writes `docs/release/announce-approval.json`.

## Candidate record

<!-- candidate:begin -->

_Generated from `docs/release/candidate.json` by `decision render`; do not edit._

| Field | Value |
| --- | --- |
| Version | not chosen |
| Tag to be created | none (candidate version not chosen by the owner) |
| Platform commit | `3fddb4eae17da7987ba62e069b62c9d3de0b6e21` |
| Catalog commit | `08949990ea68e16e620d9189185183aff62ad862` |
| Artifacts built | 0 of 7 |
| Catalog bundles | 34 (digests resolved: 34) |
| Last verified | 2026-12-15 |
| Fingerprint | `9e4dc47341e6f23c510e7638916ddeaf2f25a5036553f5892a1208804b0031a0` |
| Frozen | no |

Not frozen because:

- tagToBe is null: candidate version not chosen by the owner
- 7 artifact(s) notBuilt: no release has been built from this commit

<!-- candidate:end -->
