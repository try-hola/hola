# Real-host lane, candidate rc.26, harness d21ba17: NOT QUALIFIED

This is the eighth bench run of the `mcp` phase and the first on rc.26. The owner reported it on 2026-12-31.
The scrubbed report is committed next to this record, byte for byte as received:
[2026-12-31-cli-v0.11.0-rc.26-mcp-NOT-QUALIFIED.json](./2026-12-31-cli-v0.11.0-rc.26-mcp-NOT-QUALIFIED.json)
(sha256 `fad2ce78…0f892`, 9,063 bytes). The VM's address and the container addresses appear in it as
`<vm-ip>` and `<container-ip>`.

- **Phase**: `mcp` only, on `cli-v0.11.0-rc.26`. The report says `"trustedTls": true` and
  `"authMode": "authentik"`.
- **Candidate**: `cli-v0.11.0-rc.26` (commit `14d97c3`), as frozen in [freeze.json](../freeze.json) (#859).
  This is the first candidate with #857: when a job's `up` leaves the app not running, the job runs the
  same `up` once more.
- **Harness**: hola at `d21ba17`, clean tree (`"dirty": false`). At `d21ba17` the self-test is 189/0.
- **Times**: 2026-12-31 16:02:03Z to 16:46:16Z.
- **Verdict**: **NOT QUALIFIED**: 27 PASS, 2 FAIL and 0 SKIP, out of 29 cases.

| Case | Result | Reason in the report |
|---|---|---|
| `mcp-isolation-roundtrip` | FAIL | "negatives after the round trip: fixture-b has no running container to probe" |
| `mcp-consent-upgrade` | FAIL | "upgrade to 1.1.0 failed" |
| the other 27 cases | PASS | |

## The FAIL: `mcp-isolation-roundtrip`

The case switches `HOLA_APP_NETWORK_ISOLATION` to `legacy` and then back to `enforce`. After `enforce`
is applied, the harness at `d21ba17` waits for three things only: fixture-a's target is active, the
gateway is healthy, and a call to fixture-a is served. Then it runs the reach negatives. All three
waits passed, and the case failed 36 s after it started, at the negatives' first look at fixture-b.

**Timeline** (UTC, from the jobs and containers in the detail):

| Time | What |
|---|---|
| 16:10:38–16:10:42 | fixture-a's install start; its container starts at 16:10:41 |
| 16:10:43–16:10:44 | fixture-b's install start; its container starts at 16:10:44 |
| 16:29:56 | fixture-b's `start` begins; it is later marked failed: "Interrupted by server restart" (the switch) |
| 16:30:06 | fixture-a's recovery `start` begins; still `running` when the case failed |
| 16:30:15 | fixture-b's recovery `start` is queued; still `queued` when the case failed |
| 16:30:21 | the harness probes and finds no running fixture-b container; the case fails |

**Containers** at the failure:

- fixture-a: `hola-fixture-a-b7d71d6a-upstream-1`, `running`, the container started at install.
- fixture-b: `hola-fixture-b-ceaf13a8-upstream-1`, `exited`, exit code 137, the container started at
  install; and `9fff5514a734_hola-fixture-b-ceaf13a8-upstream-1`, `created`, never started.

The pair on fixture-b is the shape of an interrupted recreate: the old container killed, and its
replacement created under a prefixed name and not started.

**Gateway networks**: `app-fixture-a-b7d71d6a`, `app-fixture-a-fd7e8d2f` (the second install),
`app-hindsight-…`, `app-omnigraph-…` and `hola`. fixture-b's network is not among them.

**Compose**: `composeVersion` (inside `hola-server`) is **5.8.1**. `hostComposeVersion` is `unknown`:
the harness could not read a version from `docker compose version --short` on the VM host. The likely
cause is that the host has no Compose plugin. Hola runs every `up` with the Compose inside
`hola-server`, so the unknown host version does not bear on the verdict.

**Negatives**: not probed.

## The FAIL: `mcp-consent-upgrade`

The next case failed in 2 s with "upgrade to 1.1.0 failed". The bench's `upgrade.log` said: "Another
operation is already running for this deployment; promote was not started." The server runs one
operation per deployment at a time, and fixture-a's recovery start was still `running` when the case
before ended. The refusal is consistent with that start, though the log does not name the operation.

## What the run means

The harness moved on before the recovery had settled. fixture-b's recovery start was still queued
when the case judged it, and fixture-a's was still running when the next case tried to upgrade it.
Neither failure is a product verdict:

- The run neither proves nor disproves #857. The recovery start that #857 changes had not run for
  fixture-b when the case failed, so the run shows neither whether it brings the app back nor whether
  it fails.
- `mcp-consent-upgrade` did not reach its consent check.

`mcp-lifecycle` passed later, so fixture-b was listed again by then. The restore in
`mcp-restore-nonresurrection` recreated the stack in between, so this does not show which start
brought fixture-b back.

## Cases that pass

**Reach negatives** (`mcp-reach-negatives`): all 13 probes from fixture-a's network were blocked:

- the token adapter and the control plane, by name and by address on another network;
- the gateway's admin port, by name, by 5 addresses on other networks and by its address on the app's
  network;
- fixture-b, by name and by address.

The caller with a valid credential on the app's network had its connection reset.

**Bounds** (`mcp-bounds`):

- A result at the bound was served (HTTP 200, 2,097,175 bytes). One over answered HTTP 500 with
  -32603.
- 20 calls with the cap set to 8: 8 were accepted and 12 answered HTTP 429.
- With the default cap:
  - 10 calls: 10 accepted;
  - 50 calls: 50 accepted;
  - 200 calls: 64 accepted, 136 refused.
- Rate limit: over the limit, `tools/list` answered -32003, `tools/call` returned an `isError` result,
  and the notification answered HTTP 429, each with a retry after 58 s. The upstream saw 2 calls.

**Revocation** (`mcp-revocation-10s`, bound 10 s):

| Step | Time |
|---|---|
| token | 151 ms |
| grant | 1761 ms |
| profile delete | 174 ms |
| unbind | 2031 ms |

**Lifecycle** (`mcp-lifecycle`): PASS. fixture-b's tools went away within the bound on stop and
delete, and came back after start, upgrade and rollback.

**Credential scan**: 4,467 files scanned for the 5 secret values. None was found.

**Cleanup**: `mcp-teardown` passed, and VM 101 was destroyed.

## What this run means for the tasks

T842 and T864 stay unticked, waiting for a QUALIFIED run. This record ticks no task.

## Harness change

`mcp-isolation-roundtrip` now waits for the fixtures' recovery to settle after `enforce` is applied
and before the negatives. Its existing waits and assertions are unchanged. The wait is bounded by
`MCP_SETTLE_SECS` (240 s). Settled means two things:

- neither fixture has a queued or running job (the same job query the round trip's detail uses);
- each fixture has a running container.

The wait can end three ways:

- **Settled**: the negatives run as before.
- **A job fails during the wait**: the case fails at once, naming the app and the job's error,
  scrubbed as the detail scrubs it. A job that had already failed when the wait began, such as the
  start the switch interrupted, is history and does not count.
- **The limit passes**: the case fails, naming the jobs still pending, the fixtures with no running
  container, and every container's state.

Either failure skips the negatives. The detail snapshot is taken at that step, as before.

The same wait is a precondition of two later cases: `mcp-consent-upgrade` (fixture-a) and
`mcp-lifecycle` (both fixtures). Each first waits until no operation of its fixtures is in progress.
Otherwise it fails with "precondition, before …" and names what is still running. `mcp-lifecycle`
follows the restore, which recreates the stack.

The self-test is 204/0 with the change. With the old harness and the new self-test, it is 195/9. The
nine failures are:

- the rc.26 shape (recovery queued, then done) failing instead of passing, and the negatives not
  probed;
- a failed recovery and a recovery that never settles not named in the reason, and the failed
  recovery's snapshot taken at the negatives instead;
- an operation in progress refusing the upgrade and the lifecycle operations, and the stuck operation
  not named.

## Rerun

On rc.26 (frozen by #859) and a harness with this change:

```
bin/vm-qualify --candidate cli-v0.11.0-rc.26 --phase mcp
```
