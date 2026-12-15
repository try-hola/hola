# Quickstart: validating 016

Prereqs: `export PATH=/tmp/claude-0/s/319889414945/scratchpad/bun1314/node_modules/.bin:$PATH` (Bun 1.3.14), `bun install --frozen-lockfile`.

## Hermetic (this environment)

```bash
bun --cwd packages/cli test                         # refresh, confirm, credentials, logs, job-failure, saved-credentials, doctor, redact, preflight, docs-commands
bun --cwd packages/server test src/__tests__/diagnostics src/__tests__/routing src/__tests__/auth   # diagnostics, root redirect, OIDC internal discovery, branding, draft-fresh
cd packages/web && npx vitest run src/__tests__/components src/__tests__/pages src/__tests__/hooks   # tabs, confirm, live status, login guard, dashboard overview
bun run --cwd packages/release ledger check
bun run lint && bun run typecheck && bun run test && bun run build
```

Expected: all pass; redaction fixture shows 0 planted secrets in output; every documented `hola` command resolves.

## Real host (NOT RUN here — ledger blockers)

1. Fresh VM: follow `docs/GETTING_STARTED.md` only; confirm preflight failures on a 1 GiB VM and with port 80 held by `python3 -m http.server 80`.
2. LAN-only: private IP, real domain, DNS-01 (Cloudflare); sign in through SSO in a browser; confirm branded page; confirm no authorize loop when the server is given an untrusted CA.
3. `hola doctor --host user@vm` on deliberately broken DNS record, expired/staging cert, filled disk (`fallocate`), stopped Authentik, bad catalog URL.
4. Browser keyboard-only and 375 px smoke through install → open app → uninstall.
5. `curl -I https://<base>/x?y=1` → 307 to `https://<HOLA_DOMAIN>/x?y=1`.
