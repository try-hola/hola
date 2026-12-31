# Real-host lane, candidate rc.25, harness d8b8ac2: NOT QUALIFIED

This is the seventh bench run of the `mcp` phase and the first on rc.25. The owner reported it on 2026-12-31.
The scrubbed report is committed next to this record, as received:
[2026-12-31-cli-v0.11.0-rc.25-mcp-NOT-QUALIFIED.json](./2026-12-31-cli-v0.11.0-rc.25-mcp-NOT-QUALIFIED.json)
(sha256 `bd8f2976…16d34`, 9,568 bytes). The bench produced it from the original report.json
(`f552df0a…`). It changes no values, and it replaces the VM's address and the container addresses with
`<vm-ip>` and `<container-ip>`. The earlier scrubbed file (`07a17108…`) still held a container address,
so it is not committed.

- **Command**: `bin/vm-qualify --candidate cli-v0.11.0-rc.25 --phase mcp`, without `--keep-on-fail`.
- **Candidate**: `cli-v0.11.0-rc.25` (commit `cbaab93`), as frozen in [freeze.json](../freeze.json) (#856).
  This is the first candidate with the #848/#849 fixes (#851) and the round trip's detail (#850).
- **Harness**: hola at `d8b8ac2`, clean tree. The self-test passed 186/0.
- **Times**: 2026-12-31 02:45:50Z to 03:29:20Z.
- **Phase**: `mcp` only. The report says `"trustedTls": true`.
- **Verdict**: **NOT QUALIFIED**: 27 PASS, 2 FAIL and 0 SKIP, out of 29 cases.

| Case | Result | Reason in the report |
|---|---|---|
| `mcp-isolation-roundtrip` | FAIL | "calls are not served again; negatives after the round trip: fixture-a has no running container to probe from" |
| `mcp-lifecycle` | FAIL | "fixture-b is not listed before the test" |
| the other 27 cases | PASS | |

## The FAIL: `mcp-isolation-roundtrip`

The case switches `HOLA_APP_NETWORK_ISOLATION` to `legacy` and then back to `enforce`. The new detail
(#850) recorded the state at the first failing step:

- **Containers**: both fixtures' `upstream-1` containers were `exited`, exit code 137. Each was still
  the container started at install (02:55:18Z and 02:55:21Z).
- **Gateway networks**: `app-fixture-a-…`, `app-hindsight-…`, `app-omnigraph-…`, `hola`.
- **Jobs**: newest first, for each fixture:
  - `start` failed at 03:11:04Z (fixture-a) and 03:11:09Z (fixture-b): "The restart finished, but
    none of the app's containers is running (upstream: Exited (137) …)";
  - `start` failed at 03:10:28Z: "Interrupted by server restart";
  - `start` completed at 02:55, at install.
- **Negatives**: not probed, because no fixture-a container was running.

**Cause**: from the bench's evidence and the code, and not reproduced on the host. The switch interrupted
the fixtures' restarts, and both containers were killed. The restarts that came next ran `compose up`,
which exited 0 and started nothing. This is the Docker Compose behaviour after an interrupted recreate
that #851's integration test met on v5.7.1, with the first `up` removing only the leftover container.
#851 made the jobs report the failure truthfully, as the job errors above show, but it did not bring
the apps back.

The bench reports Compose **5.8.1** inside the `hola-server` container. That is the Compose Hola runs
every `up` with. The VM host's own Compose version is unknown.

**Fix**: #857, in rc.26 (#858). When a job's `up` succeeds but the app does not run, the job runs the
same `up` once more before failing (#854, its second item). The real-Docker test
`interrupted-restart.it.ts` covers the enforce boot after an interrupted restart. The test fails without
#857.

## The FAIL: `mcp-lifecycle`

The case's precondition failed: fixture-b was not listed. No detail is recorded. This is consistent with
fixture-b having been left down by the case above, but it is not shown.

## Cases that pass

**Reach negatives** (`mcp-reach-negatives`): all 13 probes from fixture-a's network were blocked. These
are the same targets as on rc.24: the token adapter and the control plane, by name and by address on
another network; the gateway's admin port, by name, by 5 addresses on other networks and by its
address on the app's network; and fixture-b, by name and by address. The caller with a valid
credential on the app's network had its connection reset.

**Bounds** (`mcp-bounds`):

- A result at the bound was served (HTTP 200, 2,097,175 bytes). One over answered HTTP 500 with
  -32603.
- 20 calls with the cap set to 8: 8 were accepted and 12 answered HTTP 429.
- With the default cap:
  - 10 calls: 10 accepted;
  - 50 calls: 50 accepted;
  - 200 calls: 64 accepted, 136 refused.
- Rate limit: over the limit, `tools/list` answered -32003, `tools/call` returned an `isError` result,
  and the notification answered HTTP 429, each with a retry after 58 s.

**Revocation** (`mcp-revocation-10s`, bound 10 s):

| Step | Time |
|---|---|
| token | 151 ms |
| grant | 1777 ms |
| profile delete | 170 ms |
| unbind | 1522 ms |

**Credential scan**: none of the 5 secret values checked appears in the output. The one "private key"
match is source code in the jose library.

**Cleanup**: VM 101 was destroyed, and no `vm-101` disks are left. On the bench, the test container and the
credential copies were removed, and the originals are intact.

## What this run means for the tasks

T842 and T864 stay unticked, waiting for a QUALIFIED run. This record ticks no task.

## Harness change

`mcp-isolation-roundtrip` used to record the host's Compose version as `composeVersion`. Hola runs
Compose inside `hola-server`, which is 5.8.1 here, so that field named the wrong one. The case now
records both:

- `composeVersion`: the Compose inside `hola-server`;
- `hostComposeVersion`: the host's.

Each is `unknown` when it cannot be read, and the verdict does not depend on either.

## Rerun

On rc.26 (frozen by #859) and a harness with this change:

```
bin/vm-qualify --candidate cli-v0.11.0-rc.26 --phase mcp
```
