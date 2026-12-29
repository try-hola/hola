# Real-host lane, candidate rc.22, harness f2d35db: NOT QUALIFIED

The second bench run of the `mcp` phase, the rerun that
[real-host-rc22-cf7656c.md](./real-host-rc22-cf7656c.md) asked for. Reported by the owner on
2026-12-29. The run's report JSON stays with the owner and is not committed: it names a private
address.

- **Command**: `bin/vm-qualify --candidate cli-v0.11.0-rc.22 --phase mcp`
- **Candidate**: `cli-v0.11.0-rc.22` (commit `c6a230f`), as frozen in [freeze.json](../freeze.json).
- **Harness**: hola at `f2d35db`, which has the fixes for the first run's two faults.
- **Verdict**: **NOT QUALIFIED** (harness fault). 5 passed, 1 failed, 23 not reached (29 cases).

The failure is a fault in the harness, not a finding about the candidate. It says nothing for or
against the gateway. The 23 cases that were not reached have no result.

| Case | Result | Cause |
|---|---|---|
| `mcp-freeze-check` | PASS | |
| `mcp-stack-up` | PASS | |
| `mcp-switch-on` | PASS | |
| `mcp-prm-https` | PASS | |
| `mcp-unauth-401` | PASS | |
| `mcp-install-fixtures` | FAIL (harness) | All three install tries answered `404 APP_NOT_FOUND` for `fixture-a`. The harness added the catalog source `mcpq` but installed without `--source mcpq`, and the server looks an app up only in the source an install names, the built-in `hola` when it names none. The `mcpq` catalog listed `fixture-a` 1.0.0, and the server logged no fetch error. The case is fatal, so the phase stopped here. |
| the other 23 cases | NOT REACHED | `mcp-install-fixtures` is fatal: every later case depends on it. |

## Cause, in the code

- `CatalogService.locateApp` (`packages/server/src/services/core/catalog.ts`) searches only the
  source it is given and throws `APP_NOT_FOUND` when that source does not list the app. A draft's
  source is `request.source ?? 'hola'` (`packages/server/src/services/core/draft.ts`). Both are the
  same at `cli-v0.11.0-rc.22`.
- `hola install` has `--source <id>` (`packages/cli/src/index.ts`) and sends it as the draft's
  `source`, on main and at `cli-v0.11.0-rc.22`. The harness's `at_cli` and `at_install` run the
  harness checkout's own CLI (`bun packages/cli/src/index.ts`) against the candidate's server, so
  the flag needs both sides, and both have it.
- An upgrade looks its target up in the source the deployment was installed from (#340), so the
  fixture upgrades need no flag of their own once the install names the source.

## Harness fixes

On branch `fix/mcp-qualify-fixture-source`:

- Every fixture install goes through `mq_install_fixture`, which passes `--source mcpq`:
  `fixture-a` and `fixture-b` in `mcp-install-fixtures`, the second `fixture-a` in
  `mcp-two-installs`, the six `fixture-bad` manifests in `mcp-malicious-input`, and the reinstall
  of `fixture-b` in `mcp-lifecycle`. The pilot apps (omnigraph, hindsight, both the frozen and the
  previous versions) and uptime-kuma still install from the built-in catalog.
- `mcp-protocol-versions` withdrew a target with `hola mcp target disable` and no `--yes`. Without
  a terminal the CLI refuses that, so the case would have failed on a real host once reached. It
  now passes `--yes`.
- The selftest's fake host now models the server's catalog: an install finds an app only in the
  source it names, a custom source's index is read on first use and on `refresh`, the version must
  be listed, its registry allowed by the source, and its bundle pushed, and an upgrade uses the
  deployment's own source. It also refuses what the CLI refuses: a destructive command without
  `--yes`, a consent with nothing waiting for it, a grant on a target that is not consented, a token
  or binding for a profile that does not exist, and any command on a deployment that does not exist.
  On the harness before these fixes the selftest fails `mcp-install-fixtures` with `APP_NOT_FOUND`,
  as the bench did.

## Rerun

A rerun is needed. Run it with the same candidate and freeze, on the harness that has the fixes:

```
bin/vm-qualify --candidate cli-v0.11.0-rc.22 --phase mcp
```
