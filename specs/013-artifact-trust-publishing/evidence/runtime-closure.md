# Evidence: reduced server runtime closure (T046, hola#551)

- **Date**: 2026-12-15
- **Environment**: this dev container, Bun 1.3.14, **no Docker daemon** (so no `docker build`).
- **Command**: `bash packages/server/scripts/runtime-closure-check.sh`
- **Result**: passed (exit 0)

```
== deps: production install for @hola/server
== runtime: copy the COPY set
== closure: no devDependencies
node_modules entries: 3  (top-level, incl. scopes)
runtime tree size:   4.1M
node_modules size:   2.0M
== boot: /healthz
healthz: 200
PASS: runtime closure boots
```

What the script does, mirroring `packages/server/Dockerfile`:

1. `deps` stage: the root `package.json` + `bun.lock` and every workspace `package.json`, then
   `bun install --frozen-lockfile --production --filter @hola/server`.
2. runtime stage: that `node_modules` plus `packages/server` and `packages/shared` with tests,
   `scripts/` and `test-docker-compose.yml` excluded (the same set
   `packages/server/Dockerfile.dockerignore` keeps out of the context).
3. Fails if any devDependency of any workspace (or the root) is under `node_modules`, if any
   other workspace's sources are present, or if any test file is present.
4. Boots `bun run start` from `packages/server` with `NODE_ENV=production` and a temp
   `HOLA_DATA_DIR` and waits for `/healthz` → 200.

`node_modules` top level: `@hola/server`, `@hola/shared` (workspace links), `jose`, `yaml`.

**Before**: the old image ran a full workspace install — 321 MB of `node_modules` in this
checkout (197 top-level entries, including `vitest`, `eslint`, `playwright`, `vite` and
`typescript`) plus every workspace's sources and tests.

**Not verified here (blocker)**: a real `docker build` of both architectures, the image
`HEALTHCHECK`, the final image size, the Trivy result on the built image, and a VM pass
(`bin/vm-qualify`). They need a Docker daemon and the Proxmox qualification lane.
