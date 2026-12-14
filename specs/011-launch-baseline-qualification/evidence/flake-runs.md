# Flake determinism runs (T026, SC-003)

Environment: devcontainer, bun 1.3.14, no Docker daemon. Branch `011-launch-baseline-qualification`, 2026-12-14.
Baseline on unmodified main: server 1975 pass / 0 fail, web 428 passed, cli 414 passed + 6 skipped.

## `bun run test` x5 (server + web + cli + release)

| Run | Exit | Server (bun) | Web (vitest) | CLI (vitest) | Release (bun) |
|---|---|---|---|---|---|
| 1 | 0 | 1976 pass / 0 fail | 428 passed | 414 passed, 6 skipped | 44 pass / 0 fail |
| 2 | 0 | 1976 pass / 0 fail | 428 passed | 414 passed, 6 skipped | 44 pass / 0 fail |
| 3 | 0 | 1976 pass / 0 fail | 428 passed | 414 passed, 6 skipped | 44 pass / 0 fail |
| 4 | 0 | 1976 pass / 0 fail | 428 passed | 414 passed, 6 skipped | 44 pass / 0 fail |
| 5 | 0 | 1976 pass / 0 fail | 428 passed | 414 passed, 6 skipped | 44 pass / 0 fail |

Server is 1976 = baseline 1975 + the new #532 regression test. During these runs the agent proxy
logged 10 blocked outbound requests to `httpbin.org:443` (from `catalog-oci.test.ts`, which is how
the non-hermetic default suite showed itself; tracked by hola#634).

## `cd packages/web && npx vitest run src/__tests__/pages/InstallWizard` x5

- web wizard run 1: Tests  42 passed (42)
- web wizard run 2: Tests  42 passed (42)
- web wizard run 3: Tests  42 passed (42)
- web wizard run 4: Tests  42 passed (42)
- web wizard run 5: Tests  42 passed (42)

## `bun --cwd packages/server test src/__tests__/deployments/contract-broker.test.ts` x5

- server contract-broker run 1:  20 pass 0 fail 
- server contract-broker run 2:  20 pass 0 fail 
- server contract-broker run 3:  20 pass 0 fail 
- server contract-broker run 4:  20 pass 0 fail 
- server contract-broker run 5:  20 pass 0 fail 

## #532 regression test against the old ordering (T020)

With the `finalizeContractBackup` ordering temporarily reverted (postHooks first, close the prepare
afterwards), the new test "an expiry firing while finalize runs the postHooks runs them exactly once
(#532)" fails deterministically:

```
Expected length: 1
Received length: 2
(fail) ... an expiry firing while finalize runs the postHooks runs them exactly once (#532)
 19 pass / 1 fail
```

With the fix restored: 20 pass / 0 fail, five runs in a row. The original assertions of
"finalize closes it, so nothing expires afterwards" are kept (`toHaveLength(1)` x3); only the 120 ms
wall-clock sleep was replaced by firing the captured expiry callback after the timeout has elapsed.
