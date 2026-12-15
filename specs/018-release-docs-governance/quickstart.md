# Validation quickstart: 018

```bash
cd /home/user/hola-wt/018
export PATH=/tmp/claude-0/s/319889414945/scratchpad/bun1314/node_modules/.bin:$PATH
bun run --cwd packages/release test                       # governance, docs-check, september-findings, ledger
bun run --cwd packages/release docs check                 # 0 issues
bun run --cwd packages/release governance check --repo try-hola/hola --repo try-hola/apps
bun run --cwd packages/release ledger check
bun --cwd packages/server test src/__tests__/docker/compose-env.test.ts …   # F-regression set (see docs/security/september-findings.md)
bun audit
bun run lint && bun run typecheck && bun run test && bun run build
```

Manual (blockers, not runnable here): follow `docs/quickstart.md` on a fresh VM as a new user;
real-host negative tests per finding; re-run governance with an unproxied admin token; Hangar run.
