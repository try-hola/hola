# Contributing to Hola

Welcome! Hola is a TypeScript monorepo managed with **Bun workspaces**. This
guide covers the development setup, commands, and conventions.

For the system design see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); for
running a deployment see [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Project structure

```
packages/
├── web/       # Vite + React SPA dashboard
├── server/    # Bun HTTP API (owns deployment state, Docker + Traefik)
├── shared/    # API route constants, shared types, Compose validator
├── cli/       # React + Ink CLI (over the SDK)
├── sdk/       # Typed API client
├── release/   # Release evidence, governance and docs checks
└── compose/   # Production single-host Docker Compose stack
```

## Setting up

Prerequisites: **Bun** matching `.bun-version` (1.4.5).

```bash
git clone https://github.com/try-hola/hola.git
cd hola
bun install
```

## Common commands

All commands run from the repo root unless noted. Root scripts fan out across
workspaces.

```bash
# Run web + server in watch mode
bun run dev
#   web:    http://localhost:5173
#   server: http://localhost:3001 (base path /api)

# Run one side
bun run dev:web
bun run dev:server

# Quality gates (run all before opening a PR)
bun run format:check  # Prettier on changed source files
bun run typecheck     # tsc --noEmit across packages
bun run lint          # eslint across packages
bun run test          # server, web, CLI and release tooling
bun run build         # build all packages
```

Run a command in a single package with `bun --cwd`:

```bash
bun --cwd packages/server test
bun --cwd packages/web run build
```

> Note: run the test suites via `bun run test` (or the per-package scripts
> below). A bare `bun test` from the repo root would try to collect the web
> package's jsdom/Vitest tests under Bun's runner and fail.

Run `bun run format` to apply Prettier to changed JavaScript, TypeScript and stylesheet
files. It uses the merge base with `origin/main` locally, and CI checks the pull request
against its base commit. To format a specific file, run `bunx prettier --write PATH`.
For documentation changes, run `bun run --cwd packages/release docs check`.

### Testing

```bash
bun run test:server                       # server suite (Bun) — hermetic, mock services
bun run test:web                          # web suite (Vitest)
bun --cwd packages/server test path/to/file.test.ts   # a single server file

# Real-Docker integration + end-to-end smoke (requires a Docker daemon)
bun --cwd packages/server run test:integration
```

**Required before a release, and for any change to network naming or the compose
lifecycle:** run `bun --cwd packages/server run test:integration` (at least
`hola-network-aliases.it.ts`) against a real Docker daemon. The `Integration`
workflow (`.github/workflows/integration.yml`) now runs `*.it.ts` on PRs and
pushes to `main`, but it is a **non-required** check (it needs a Docker daemon and
image pulls, and a registry outage must not block merges), so the manual gate
before tagging still applies. The Authentik upgrade walk (`authentik-upgrade.it.ts`,
`bun run test:integration:authentik-upgrade`, 30 to 50 minutes) is not in
`test:integration`: its own non-required `Authentik upgrade` workflow runs it when
the upgrade path, the script, the Compose file or the provisioner changes. The CLI release is a `cli-v*` tag
(`cli-release.yml`); run the gate before tagging. Release qualification on real
VMs (`bin/vm-qualify`), the evidence ledger and the launch baseline are described
in [`docs/release/README.md`](docs/release/README.md).

Tests are organized by domain under `packages/server/src/__tests__/`
(`auth/`, `deployments/`, `drafts/`, `jobs/`, `routing/`, `contract/`,
`smoke/`, `integration/`, …). Integration tests are named `*.it.ts` and are
**not** collected by the default suite — they run only via the
`test:integration` script and skip explicitly when Docker is unavailable. See
[`packages/server/README-TESTING.md`](packages/server/README-TESTING.md) for the
test tiers and the in-process server harness.

When writing real-service tests, reuse the helpers in
`packages/server/src/__tests__/helpers/` (e.g. `makeRealSystem`,
`setupTestEnvironment`) rather than standing up servers or temp dirs by hand.

## Development workflow

1. Branch: `git checkout -b feat/short-description` (or `fix/…`, `chore/…`,
   `docs/…`).
2. Make focused changes; keep related functionality together and prefer the
   shared types in `@hola/shared` so the API contract stays consistent across
   server, web, SDK, and CLI.
3. Run `bun run format:check && bun run typecheck && bun run lint && bun run test && bun run build`.
   Linting and type errors must be clean before committing — zero tolerance.
4. Commit with a descriptive, conventional-style message
   (`feat(server): …`, `fix(web): …`, `chore(tests): …`).
5. Push and open a pull request with a clear summary and any verification notes.

## Conventions

- **TypeScript everywhere**, `moduleResolution: bundler` for Vite/Bun
  compatibility.
- **Comments explain _why_**, not _what_. Match the density and style of the
  surrounding code.
- **Shared contract first** — when changing a server endpoint, update the
  `@hola/shared` types in the same change.
- The server exposes OpenAPI at `/api/openapi.json` with interactive docs at
  `/docs`; keep endpoint docs in sync when adding routes.

## Code review

Automated CodeRabbit reviews are currently **disabled** (`.coderabbit.yaml`). If
re-enabled, it auto-reviews PRs and can be summoned on demand with an
`@coderabbitai review` comment. Review configuration lives in `.coderabbit.yaml`.

## Getting help

- Check existing docs and code for patterns.
- Propose a larger change in an [issue](https://github.com/try-hola/hola/issues/new/choose)
  before you build it. The community channel is on hold: the Discussions categories are not
  set up yet, and a channel such as Discord may come later
  ([docs/community/discussions.md](docs/community/discussions.md)); how to take part:
  [docs/community/guidelines.md](docs/community/guidelines.md).
- Never report a security vulnerability in a discussion, issue or pull request: see
  [SECURITY.md](SECURITY.md).

Thank you for contributing to Hola!
