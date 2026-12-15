# Quickstart: verifying spec 012

## Hermetic (this container)
```bash
export PATH=/tmp/claude-0/s/319889414945/scratchpad/bun1314/node_modules/.bin:$PATH
bun --cwd packages/server test src/__tests__/routing/compose-network-isolation.test.ts \
  src/__tests__/deployments/platform-attachments.test.ts src/__tests__/deployments/elevated-grants.test.ts \
  src/__tests__/deployments/grant-lifecycle.test.ts src/__tests__/auth/sessions.test.ts \
  src/__tests__/auth/log-redaction.test.ts src/__tests__/auth/secret-read-sweep.test.ts
bun run lint && bun run typecheck && bun run test && bun run build
```

## Real Docker (blocked here — run on a disposable host)
```bash
bun run test:integration -- src/__tests__/integration/app-network-isolation.it.ts
```
Expected: from an ordinary app container, TCP connects to another app's ingress, `hola-server:3001`, `hola-web:80`, `authentik-server:9000` and `authentik-postgres:5432` fail; the same app is reachable through Traefik; a provider reaches `hola-server:3001/api/contracts/...` with its token; a recreated Traefik is re-attached within 60 s.

## Real host upgrade (blocked here)
1. Install an older release with gitea + backrest + an ordinary app.
2. `hola update` to the candidate; watch one restart job per app named "network isolation".
3. Every app answers at its old address; `docker network inspect hola` lists no app container.
4. `HOLA_APP_NETWORK_ISOLATION=legacy` + restart one app → it rejoins `hola`; unset → isolated again.
