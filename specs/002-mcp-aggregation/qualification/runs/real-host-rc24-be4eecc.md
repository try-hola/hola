# Real-host lane, candidate rc.24, harness be4eecc: NOT QUALIFIED

The sixth bench run of the `mcp` phase, and the first on rc.24. Reported by the owner on 2026-12-30.
The scrubbed report is committed next to this record:
[2026-12-30-cli-v0.11.0-rc.24-mcp-NOT-QUALIFIED.json](./2026-12-30-cli-v0.11.0-rc.24-mcp-NOT-QUALIFIED.json).

- **Command**: `bin/vm-qualify --candidate cli-v0.11.0-rc.24 --phase mcp`. The report's teardown row
  says the VM was kept and snapshotted (`--keep-on-fail`).
- **Candidate**: `cli-v0.11.0-rc.24` (commit `8f3cc8d`), as frozen in [freeze.json](../freeze.json) (#847).
- **Harness**: hola at `be4eecc`, clean tree.
- **Times**: 2026-12-30 20:20:10Z to 21:03:17Z.
- **Phase**: `mcp` only. The report says `"trustedTls": true`.
- **Verdict**: **NOT QUALIFIED**. 28 PASS, 1 FAIL, 0 SKIP (29 cases).

| Case | Result | Reason in the report |
|---|---|---|
| `mcp-isolation-roundtrip` | FAIL | "calls are not served again; negatives after the round trip: the gateway has no address on the app network" |
| the other 28 cases | PASS | |

## The FAIL: `mcp-isolation-roundtrip`

The case switched `HOLA_APP_NETWORK_ISOLATION` to `legacy` and back to `enforce`. After the switch back,
fixture-a's tool call was not served again within 120 s, and the reach negatives could not run: the
harness found no gateway address on fixture-a's network. The harness gave that message also when
fixture-a had no running container (see [Harness change](#harness-change)). The report has no detail
for the case: the harness recorded none on a failure.

The bench's evidence, gathered on the kept VM afterwards:

- The legacy server began an isolation restart of both fixture-a installs. The switch to `enforce`
  restarted the server and interrupted both restarts.
- The enforce server ran both restarts again and marked them completed within about 15 s.
- One fixture container was later `Exited (137)`. It was the container created at install.
- The other fixture container's state was not captured. A later rollback recreated it.

**Likely cause (not proved)**: filed as #849. The evidence above and the replays below point at the
restarts the switch interrupted.

**Replays**: 8 `legacy` → `enforce` replays did not reproduce the failure. They showed two things:

- A replacement server does not cancel a `docker stop` that is still in progress.
- At startup the server logged "Reconciled an interrupted deployment at startup … status running"
  for a container that was still being stopped.

## Second finding: apps in `error` stay on the shared network

Under `enforce`, apps whose SSO permission assignment had timed out were left in `error` and on the
shared `hola` network. Filed as #848.

## Cases that pass

**Reach negatives** (`mcp-reach-negatives`): all 13 probes blocked, from fixture-a's network:

| Target | Probes |
|---|---|
| Token adapter (`hola-mcp-auth:9001`) | by name; address 1 (another network) |
| Control plane (`hola-server:3001`) | by name; address 1 (another network) |
| Gateway admin port (`hola-mcp-gateway:15000`) | by name; addresses 1–5 (other networks); its address on the app's network |
| Another app (fixture-b, port 8080) | by name; address 1 |

The caller on the app's network with a valid credential had its connection reset.

**Bounds** (`mcp-bounds`):

- A result at the bound was served (HTTP 200). One byte over answered HTTP 500 with -32603 "failed to
  send message".
- 20 calls with the cap set to 8: 8 accepted, 12 answered HTTP 429.
- With the default cap: 10 calls, 10 accepted and 0 refused; 50 calls, 50 and 0; 200 calls, 64 and 136.
- Rate limit: over the limit, `tools/list` answered JSON-RPC -32003, `tools/call` an `isError` result,
  and the notification HTTP 429. Each gave a retry after 58 s.

**Revocation** (`mcp-revocation-10s`, bound 10 s): token 166 ms, grant 1783 ms, profile delete 157 ms,
unbind 1693 ms.

**Credential scan**: 4,468 log files checked for the 5 known values; none found.

**Cleanup**: done, as the bench reports.

## What this run means for the tasks

T842's reach-by-address evidence is now present for `mcp-reach-negatives`: the adapter, the control
plane and the gateway's admin port were probed by address on the other networks, and fixture-b by
name, all blocked. But the run is NOT QUALIFIED, and `mcp-isolation-roundtrip` has no probe detail.
So T842 and T864 stay unticked until a QUALIFIED run. No task is ticked by this record.

## Harness change

On branch `fix/mcp-roundtrip-detail-rc24-record`, `mcp-isolation-roundtrip` records detail on a pass
and a failure:

- the state of each fixture's containers (name, status, exit code, start time), taken at the first
  failing step, or at the end on a pass;
- the gateway's network names;
- the fixtures' five newest jobs (kind, status, error);
- the reach negatives' per-probe rows, when that step probed.

Addresses are kept out, as in `mcp-reach-negatives`. A job's error has its addresses and the host's
domain replaced. `mcp-reach-negatives` now says when fixture-a has no running container, instead of
reporting that the gateway has no address on its network.

## Rerun

A rerun on the harness with this change is needed. Whether it runs on rc.24 or on a candidate with a
fix for #849 is open. On rc.24 and the same freeze it is:

```
bin/vm-qualify --candidate cli-v0.11.0-rc.24 --phase mcp
```
