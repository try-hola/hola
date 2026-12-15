# Validation quickstart: 019

```bash
cd "$(git rev-parse --show-toplevel)"
export DRAFTS_DIR=<private drafts directory, outside the repository>
bun run --cwd packages/release test                                   # launch-*, docs-check, ledger …
bun run --cwd packages/release launch claims check                    # registry, CLAIMS.md current, placeholder once
bun run --cwd packages/release launch sanitize docs/launch docs/community .github/DISCUSSION_TEMPLATE
bun run --cwd packages/release launch drafts $DRAFTS_DIR
bun run --cwd packages/release docs check
bun run --cwd packages/release ledger check
bash bin/vm-capture.selftest.sh
bin/vm-capture --release cli-v0.11.0-rc.18        # expect exit 3: no QUALIFIED report for the tag
bun run lint && bun run typecheck && bun run test && bun run build
```

Perturbations (each must fail, then pass after restoring): a claim pointing at a missing file;
a fake `ghp_` token in a community doc; an `*.sslip.io` host in a draft; an unregistered
`HC-999` in a draft; a stale ledger cell in a draft.

Manual (blockers, not runnable here): `bin/vm-capture --release <qualified tag>` on the Proxmox
harness with the test CA; human review of every frame; owner creates the four Discussions
categories and enables private vulnerability reporting; owner approves the drafts.
