# Quickstart: validating spec 015

## Hermetic (this environment)

```bash
cd /home/user/hola-wt/015
export PATH=/tmp/claude-0/s/319889414945/scratchpad/bun1314/node_modules/.bin:$PATH
bun --cwd packages/server test src/__tests__/shared/platform-compat.test.ts \
  src/__tests__/catalog/gated-versions.test.ts src/__tests__/drafts/token-prefill.test.ts \
  src/__tests__/drafts/preflight-intended.test.ts src/__tests__/deployments/platform-compat-enforcement.test.ts \
  src/__tests__/routing/upload-lane.test.ts
bun --cwd packages/cli test
(cd packages/web && npx vitest run src/__tests__/components/TailscaleIngressCard.experimental.test.tsx)
bun run lint && bun run typecheck && bun run test && bun run build

cd /home/user/apps-wt/015
node bin/validate-manifest.mjs && node bin/validate-catalog.mjs && bash bin/build-catalog.selftest.sh
```

Expected: all green. The routing test shows only the declaring host on the lane. The catalog test shows an old-shape reader seeing 0 gated versions.

## Real-host (blocked here; record results in the ledger and validation files)

1. **Named installs (VM, Authentik mode).**
   - `hola install vaultwarden`, then `hola install vaultwarden --name vault-family --allow-multiple`.
   - Open both; confirm WebAuthn and attachment links use their own host.
   - Install `actual-budget --name budget`; complete an OIDC login. The Authentik provider's redirect URI must read `https://budget.<base>/openid/callback`.
2. **Large uploads (VM).**
   - Install Immich and Paperless-ngx from a catalog carrying `ingress.largeUploads`.
   - Upload a 2 GB video over a link throttled to about 10 Mbit/s (`tc qdisc add dev eth0 root tbf rate 10mbit burst 32kbit latency 400ms` on the client). It must complete.
   - The same upload to an app without the flag must be cut at about 60 s.
   - Check `docker logs hola-traefik` for no config errors (confirms the `proxyProtocol` key).
3. **Platform floor across versions (VM pair).**
   - Publish a test bundle with `minHolaVersion` above the VM's release to a scratch catalog.
   - On the enforcement-capable host, install is refused with `HOLA_VERSION_TOO_OLD`.
   - On a `cli-v0.11.0-rc.18` host, only the floor-free version is offered.
4. **Tailscale.** See `specs/010-tailscale-ingress/validation.md`. Disposable authorized tailnet only.
