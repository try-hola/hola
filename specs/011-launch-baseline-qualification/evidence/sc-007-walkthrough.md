# SC-007 walkthrough (T054)

Fresh `git clone --no-local` of the repository into a scratch directory (tags present, not shallow), with the uncommitted working tree overlaid, then following only `docs/release/README.md`:

| Step | Command | Result |
|---|---|---|
| install | `bun install --frozen-lockfile` | OK (cached) |
| ledger | `bun run --cwd packages/release ledger check` | `ledger ok`, exit 0 |
| baseline | `bun run --cwd packages/release baseline generate --out /tmp/b` | written, exit 0 |
| qualification dry run | `bin/vm-qualify --candidate cli-v0.11.0-rc.18 --dry-run` | `VERDICT: QUALIFIED`, exit 0 |

Elapsed: about 20 seconds end to end (clone, overlay, install, three commands), well under the 15-minute budget.

Steps the README did not explain: none were needed to get the three commands to run. Two things a newcomer would still have to know that the README states only indirectly: the baseline needs `gh` for the issue section (it reports `unverified` rather than failing without it), and `--dry-run` output is harness evidence only (stated explicitly in the README).

Not exercised here: the shallow-clone refusal (covered by `packages/release/src/__tests__/baseline.test.ts`); a real `bin/vm-qualify` run (no Proxmox in this environment, recorded as a ledger blocker on task 13).
