# Validation quickstart: 022

All commands run from the repository root with the pinned Bun (`.bun-version`, 1.3.14).
Nothing here tags, publishes, announces or contacts anyone.

```bash
cd "$(git rev-parse --show-toplevel)"
bun run --cwd packages/release test                      # ledger-risk, candidate, preview, decision, release-docs, existing suites
bun run --cwd packages/release ledger check              # valid, LEDGER.md current, risk rules satisfied
bun run --cwd packages/release candidate check           # schema + fingerprint; exit 1 today (see below)
bun run --cwd packages/release preview check             # exit 0: authorization null, no participants
bun run --cwd packages/release decision render           # rewrites go-no-go.json, GO_NO_GO.md, candidate blocks
bun run --cwd packages/release decision check            # exit 0: committed report is current (and says NO-GO)
bun run --cwd packages/release docs check                # zero issues over the new public-beta and preview pages
bun run --cwd packages/release launch sanitize docs/release/preview docs/release/public-beta
for t in $(find bin packages -name '*.selftest.sh' -not -path '*/node_modules/*'); do bash "$t"; done
bun run lint && bun run typecheck && bun run test && bun run build
```

## Expected outcomes today (the committed NO-GO)

| Command | Expected |
|---|---|
| `candidate check` | exit 1: `tagToBe` is null ("candidate version not chosen by the owner"), every artifact `notBuilt`, bundle digests unresolved or unverified, `verification` never run or not all `present`. Schema and fingerprint rules pass; only the not-frozen reasons print |
| `decision check` | exit 0; `GO_NO_GO.md` opens with `NO-GO`, lists all 12 gates not passed, each with its open blockers and `removableBy`, 45 tasks, residual risks, preview "none yet", owner actions, approval `absent` |
| `ledger check` | exit 0; tasks 15 and 45 and G01–G12 `In progress`, none newly `Verified`, tasks 01–14 carry `risk`, no `Deferred` critical/high |
| `preview check` | exit 0 |

The `candidate check` non-zero exit is the recorded state, not a test failure: the unit tests
assert the check's findings for the committed record, they do not require exit 0.

## Scenarios (each is also a unit test)

1. **GO fixture**: `fixtures/decision/go/` (all gates `Verified` with current-fingerprint
   evidence, frozen candidate with every ref `present`, `QUALIFIED` report, five-participant
   preview with retests, matching approval) renders `GO`. Removing any single condition (one
   per reason id in `contracts/commands.md`) renders `NO-GO` naming that reason.
2. **Determinism**: render twice, and render from a shuffled structural clone: byte-identical.
3. **Deferral refusal**: set a task with `risk` `security/critical` (and `data-loss/high`) to
   `Deferred` with a complete deferral: `ledger check` fails `no-high-risk-deferral`; the same on
   a `medium` risk passes.
4. **Stale evidence**: evidence with an old `candidate` fingerprint on G02 does not count; G02 is
   `gate-missing-candidate-evidence`.
5. **Dry-run report**: a report with `host.templateId` `dry-run` is listed `counted: false`.
6. **Freeze perturbations**: nonexistent-looking sha (malformed), malformed digest, null digest
   without `digestReason`, wrong fingerprint, `tagToBe` set with version null, a verification
   ref not in the record: each fails with the rule id and field path.
7. **Verify with a fake runner**: runner returning missing / error / ok gives `missing` /
   `unverified` / `present`; re-verifying a pinned record leaves the fingerprint unchanged,
   pinning an unresolved digest changes it, and a pinned digest whose tag moved is `missing`.
8. **Preview**: critical issue without passing current-fingerprint retest: `NO-GO`
   `preview-critical-unretested`; an email or home path in any string fails `preview check`.
9. **Release documents**: change the version in `RELEASE_NOTES.md` outside the generated block or
   remove the draft banner: `decision check` fails; restore: passes.
10. **Staleness**: edit any ledger blocker without `decision render`: `decision check` fails with
    the render hint.

## Manual and NOT RUN (blockers, not runnable here)

- `bin/vm-qualify` against a real candidate (needs the Proxmox endpoint, template, test CA and a
  chosen version): **NOT RUN** here. Missing prerequisites, exactly: no Proxmox/disposable VM, no
  tailnet; Docker Hub returns 429; GHCR blob downloads are blocked by the agent proxy.
- External preview, reviewer sign-off, owner approval: NOT RUN until authorized.
- Private Notion drafts (announcement, preview invitation, community post): created as private
  pages; the owner reviews them. They are never repository files.
