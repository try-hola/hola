# Real-host lane, candidate rc.23, harness 0c7bac5: NOT QUALIFIED

The fourth bench run of the `mcp` phase, and the first on rc.23, the candidate with the product fixes
that [real-host-rc22-71570a2.md](./real-host-rc22-71570a2.md) asked for. Reported by the owner on
2026-12-29. The bench reproduced each failure afterwards. The run's report JSON stays with the owner
and is not committed: it names a private address.

- **Command**: `bin/vm-qualify --candidate cli-v0.11.0-rc.23 --phase mcp`
- **Candidate**: `cli-v0.11.0-rc.23` (commit `a1cb3fe`), as frozen in [freeze.json](../freeze.json).
- **Harness**: hola at `0c7bac5`.
- **Verdict**: **NOT QUALIFIED**. 26 passed, 3 failed (29 cases).

Two failures are faults in the harness and say nothing for or against the candidate. The third is
an open question about which answer the rate limit should give, pending an owner decision.

| Case | Result | Cause |
|---|---|---|
| `mcp-isolation-roundtrip` | FAIL (harness) | Race: the case read `hola mcp status` once, straight after `scripts/up.sh` brought the stack to legacy isolation. `q_verify_stack` checks the containers and the dashboard URL, not the API. In the replay the first read named no provider; the next eight, within about a second, all said `denied` / `legacy-isolation`. |
| `mcp-dependency-faults` | FAIL (harness) | "upstream down": the fixture's container was named by a `docker ps -q` substitution that the VM evaluated again for the start. `docker ps -q` lists only running containers, so after the stop it named nothing, and `docker start` ran with no argument. A plain `docker start` also left the target pending for 36–46 s before calls were served, and Hola's own recovery started the stopped app by itself about 20 s later in one replay (not within about 50 s in another). |
| `mcp-bounds` | FAIL (open) | Over the rate limit (`maxTokens: 5`), `tools/list` answered HTTP 200 with JSON-RPC error -32003 "rate limit exceeded" and `retryAfterSeconds`, and `tools/call` answered HTTP 200 with `isError: true`. The case, and `contracts/gateway-config.md`, expect HTTP 429. That is how agentgateway v1.8.1 answers a rate-limited JSON-RPC request on an MCP route (`crates/agentgateway/src/mcp/mod.rs`, `maybe_convert_mcp_error`); whether to accept it or render a limit that answers 429 is an owner decision. The harness assertion and the contract are unchanged until then. |
| the other 26 cases | PASS | |

## Harness fixes

On branch `fix/mcp-qualify-rc23-faults`:

- A shared wait, `mq_api_ready`, polls `hola mcp status` until it names a provider state (every answer
  from a running server does) for up to `MCP_WAIT_SECS`. It runs after every restart of the server:
  `mq_apply_env` (every setting change, `mcp-isolation-roundtrip`, `mcp-bounds`,
  `mcp-private-exposure`), `mcp-stack-up` after `hola update`, both halves of the `hola-data`
  archive and restore (`mcp-restore-nonresurrection` revoked a token straight after the server
  restarted), and the server restart in `mcp-reload-failure`. `mcp-isolation-roundtrip` then asserts
  `denied` as before; any other provider state, or no answer in time, still fails.
- `mcp-dependency-faults` resolves the upstream's container id once, while it runs, and stops and
  starts that id. Each down check counts only a call made while the container was stopped both
  before and after it (same running flag and start time); if Hola restarted it in between, the case
  stops it again, at most three times, and fails if it never holds still for one call. After the
  start it waits up to `MCP_RECOVER_SECS` (120 s) for fixture-a's target to be active, then for calls
  to be served; it fails if either never happens. The gateway and adapter faults name their
  containers, so they were not affected, but use the same checks.
- The selftest's fake host evaluates `docker ps -q` the way the VM does (running containers only),
  answers the first status read after a server restart with no provider, keeps a started app's target
  pending for two reads, and can restart a stopped app by itself.

## Rerun

A rerun is needed once the rate-limit status code is decided. Run it with the same candidate and
freeze, on the harness that has the fixes:

```
bin/vm-qualify --candidate cli-v0.11.0-rc.23 --phase mcp
```
