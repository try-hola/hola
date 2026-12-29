# Real-host lane, candidate rc.22, harness cf7656c: NOT QUALIFIED

The first bench run of the `mcp` phase. Reported by the owner on 2026-12-29. The run's report JSON
stays with the owner and is not committed: it names a private address.

- **Command**: `bin/vm-qualify --candidate cli-v0.11.0-rc.22 --phase mcp`
- **Candidate**: `cli-v0.11.0-rc.22` (commit `c6a230f`), as frozen in [freeze.json](../freeze.json).
- **Harness**: hola at `cf7656c`.
- **Verdict**: **NOT QUALIFIED**. 4 passed, 2 failed, 23 not reached (29 cases).

Both failures are faults in the harness, not findings about the candidate. They say nothing for or
against the gateway. The 23 cases that were not reached have no result.

| Case | Result | Cause |
|---|---|---|
| `mcp-freeze-check` | PASS | |
| `mcp-stack-up` | PASS | |
| `mcp-switch-on` | PASS | |
| `mcp-prm-https` | FAIL (harness) | Race: the case read the metadata once, after the gateway reported generation 1 healthy but before it applied generation 2, the first one with the OAuth resource (created about 2 s earlier). About a minute later the same URL named the resource and one https Authentik issuer. |
| `mcp-unauth-401` | PASS | |
| `mcp-install-fixtures` | FAIL (harness) | Permissions: the harness wrote the test CA under `/etc/docker/certs.d` as the SSH user, who is not root, and got "Permission denied". The throwaway registry was running and the fixture image was built. The case is fatal, so the phase stopped here. |
| the other 23 cases | NOT REACHED | `mcp-install-fixtures` is fatal: every later case depends on it. |

## Harness fixes

On branch `fix/mcp-qualify-rc22-faults`:

- The CA write goes through `q_ssh_root` (root, or `sudo -n`). No other step of the phase writes
  outside `/tmp/mcpq` or `/opt/hola/.env`, or runs `systemctl`.
- `mcp-prm-https` polls the metadata for up to `MCP_WAIT_SECS`, with the same assertion. Status names
  no generation for the OAuth resource, so the harness cannot wait for that generation directly.
- The same race after grants (`mcp-token-flow`, `mcp-oauth-pkce`, `mcp-namespacing`,
  `mcp-pilot-scope` and every case that uses a fresh profile), after a target is disabled
  (`mcp-protocol-versions`), and after a gateway limit changes (`mcp-bounds`, which now waits for a
  generation applied after the one it read before the change).
- The selftest's fake host is no longer root: a write under `/etc/docker` fails unless it goes
  through sudo. It also serves stale metadata after `mcp enable`, lags new grants by one read, and
  applies gateway limits one status read late.

## Rerun

A rerun is needed. Run it with the same candidate and freeze, on the harness that has the fixes:

```
bin/vm-qualify --candidate cli-v0.11.0-rc.22 --phase mcp
```
