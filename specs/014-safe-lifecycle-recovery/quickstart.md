# Quickstart: validating spec 014

Prerequisites: Bun 1.3.14 (`.bun-version`), `bun install --frozen-lockfile`.

## Hermetic (runs anywhere)

```bash
bun --cwd packages/server test src/__tests__/lifecycle      # fault-injection suites added by this spec
bun --cwd packages/server test src/__tests__/drafts src/__tests__/deployments src/__tests__/shared
bun run lint && bun run typecheck && bun run test && bun run build
bun run --cwd packages/release ledger check
```

Expected: every suite passes. Each fault case in spec SC-001 maps to a named test (see tasks.md "Fault matrix").

## Docker-gated (needs a Docker daemon; NOT RUN in the authoring container)

```bash
bun run test:integration   # includes lifecycle-pull-bounded.it.ts
```

Expected: a pull against an unreachable image fails the job within the timeout, and the bounded runner reports the exit.

## Disposable VM (needs Proxmox; NOT RUN in the authoring container)

Follow `docs/DISASTER_RECOVERY.md` § "Drill on disposable VMs":

1. `bin/vm-create` two VMs (origin, replacement), `bin/vm-wait-ssh`.
2. On origin: bootstrap Hola (Authentik mode), install Backrest (consent `backup@1`/`restore@1`) and a database app (e.g. gitea), write data, run a backup to an off-host restic repository.
3. Copy the control-plane bundle off-host (encrypted) as the runbook describes; destroy origin.
4. On replacement: recover the provider first, then the platform, then the app with `hola install gitea --restore-from <candidate>`; verify the data and an SSO sign-in.
5. Record RPO (last backup → loss) and RTO (start → verified), then `bin/vm-destroy`.

Never run against the owner's production host.
