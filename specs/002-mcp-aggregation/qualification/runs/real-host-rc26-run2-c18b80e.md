# Real-host lane, candidate rc.26, harness c18b80e: NOT QUALIFIED

This is the ninth bench run of the `mcp` phase and the second on rc.26. The owner reported it on 2026-12-31.
The scrubbed report is committed next to this record, byte for byte as received:
[2026-12-31-cli-v0.11.0-rc.26-mcp-run2-NOT-QUALIFIED.json](./2026-12-31-cli-v0.11.0-rc.26-mcp-run2-NOT-QUALIFIED.json)
(sha256 `7746de3d…843ff`, 9,960 bytes). The bench produced it from the original report.json
(sha256 `c054acc52caad5b1c3a1f2346e52d40f8fc0523e850749c454da7d42bd423146`). It changes no values, and it
replaces the VM's address and the container addresses with `<vm-ip>` and `<container-ip>`.

- **Phase**: `mcp` only, on `cli-v0.11.0-rc.26`. The report says `"trustedTls": true` and
  `"authMode": "authentik"`.
- **Candidate**: `cli-v0.11.0-rc.26` (commit `14d97c3`), as frozen in [freeze.json](../freeze.json) (#859).
- **Harness**: hola at `c18b80e`, clean tree (`"dirty": false`). It includes #861: the round trip waits
  for the fixtures' recovery to settle. At `c18b80e` the self-test is 204/0.
- **Times**: 2026-12-31 20:17:20Z to 21:06:46Z.
- **Verdict**: **NOT QUALIFIED**: 28 PASS, 1 FAIL and 0 SKIP, out of 29 cases.

| Case | Result | Reason in the report |
|---|---|---|
| `mcp-pilot-scope` | FAIL (304 s) | "a fresh install's direct /mcp answered HTTP 502, want closed; the Omnigraph target lists no tool" |
| the other 28 cases | PASS | |

The two failures of the first rc.26 run ([real-host-rc26-d21ba17.md](./real-host-rc26-d21ba17.md)) pass
here: `mcp-isolation-roundtrip` waited for both fixtures to settle and probed, and `mcp-consent-upgrade`
ran.

## The FAIL: `mcp-pilot-scope`

The case first opens each pilot app's own route with `initialize` and the app's REST key, and wants it
closed (401, 403 or 404). Omnigraph's direct path is `/mcp`; Hindsight's is `/mcp/bank1/`. So the 502 is
Omnigraph's, on the fresh install `omnigraph-6176c2cb` from `mcp-install-pilot`. The case then lists
the tools a new token sees through the gateway, and the Omnigraph target listed none. The detail is
`{"omnigraphTools": 0}`.

A 502 from the route, and no tool through the gateway, are both what an Omnigraph that is not running
gives. The gateway joins an app's network only while one of the app's MCP services runs, and Traefik
answers 502 when the service behind a route does not answer. The same case passed in the first rc.26
run, with 24 tools.

**Timeline** (UTC). The first two rows come from the test bench, the round-trip rows from the report and
the bench, and the last from the report:

| Time | What |
|---|---|
| 20:38:43 | Before the round trip: `sweep-status` lists 6 targets active, Omnigraph's included; `doctor` shows no failed job and no deployment in error |
| 20:41:15 | `./scripts/up.sh` with `HOLA_APP_NETWORK_ISOLATION=legacy` (the round trip's first switch) |
| 20:41:22–20:41:35 | fixture-b's restart to rejoin `hola`, completed |
| 20:41:38 | `./scripts/up.sh` with `enforce`, 23 s after the first switch |
| 20:41:44–20:42:07 | fixture-a's start, completed |
| 20:41:56–20:42:13 | fixture-b's start, completed |
| after 20:42:13 | The round trip's end snapshot: the gateway is on `app-fixture-a-…` (both installs), `app-fixture-b-…`, `app-hindsight-…` and `hola`, but not on `app-omnigraph-6176c2cb`. In the first rc.26 run it was on Omnigraph's network at that point |
| 20:59–21:01 | `mcp-pilot-scope`: the 502 and the empty listing |

Between the round trip and the pilot checks, `mcp-restore-nonresurrection`, `mcp-reload-failure` and
`mcp-dependency-faults` restart the server again. Every other case in between passed.

## What is known and what is not

Known:

- The failure is Omnigraph's fresh install, and nothing else in the pilot case failed.
- After the round trip, the gateway was not on Omnigraph's network, while it was on every other app's.
- The fixtures recovered from both switches, and none of their jobs was interrupted this time.

Not known, because the run did not record it:

- Omnigraph's container states, its jobs, its recorded status and the server's log lines about it. The
  round trip's snapshot at `c18b80e` covers the two fixtures only, and the VM was destroyed.
- Whether Omnigraph was down from the round trip on, or went down later.

**Likely cause, not proved on the bench.** The two switches restart the server 23 s apart. Each restart
queues one restart per app to move it across the isolation mode, and the second switch cuts short the
restarts still running. Omnigraph is the app most likely to be caught: its server drains for up to
25 s before it exits (`stop_grace_period: 40s`), and its one-shot init runs before it starts again. The
fixtures stop at once. A recreate cut short leaves the old container exited and no replacement running.
The next server then reads the app as failed: nobody stopped it (#849). Nothing starts it again. The
next boot's migration pass moves only an app it finds on the wrong side of the mode, and boot heal
restarts only apps recorded `running`. So the app stays down through every later restart.

A product test reproduces this against a real Docker daemon: an isolation-migration recreate cut short
under `legacy`, then a boot under `enforce` that sees the stop. On rc.26's code, no job brings the app
back.

The cut-short job would read `failed` ("Interrupted by server restart"). The bench's `doctor` read of
no failed job came before the round trip, so it does not rule this out.

## Cases that pass

**Round trip** (`mcp-isolation-roundtrip`, 110 s): both fixtures settled after the switch back, and all
12 probes from fixture-a's network were blocked. The caller with a valid credential had its connection
reset. Compose inside `hola-server` is 5.8.1, and the host's is `unknown`.

**Reach negatives** (`mcp-reach-negatives`): all 13 probes were blocked:

- the token adapter and the control plane, by name and by address on another network;
- the gateway's admin port, by name, by 5 addresses on other networks and by its address on the app's
  network;
- fixture-b, by name and by address.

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
| token | 147 ms |
| grant | 1786 ms |
| profile delete | 158 ms |
| unbind | 2832 ms |

**Credential scan**: 4,468 files scanned for the 5 secret values checked. None was found.

**Cleanup**: `mcp-teardown` passed, and VM 101 was destroyed.

## What this run means for the tasks

T842 and T864 stay unticked, waiting for a QUALIFIED run. This record ticks no task.

## Harness change

After each restart of the server in `mcp-isolation-roundtrip`, the settle wait now covers every
deployment the phase installed: both fixtures, fixture-a's second install, both pilot apps, and later
installs (the ordinary app, and the pilot apps' old-version installs while they exist). It waits after
the switch to `legacy` as well as after the switch back. The wait is bounded by `MCP_SETTLE_SECS`, now
300 s. Settled means, for every deployment:

- no queued or running job;
- its recorded status is `running`;
- every container runs, except a one-shot (restart policy `no`, as Omnigraph's init declares) that
  exited 0; at least one container runs.

A job that fails during the wait fails the case at once, naming the app and its scrubbed error. At the
limit, the case fails naming what is pending: jobs, a status other than `running` with the last failed
job, an app with no running container, and each container that is down.

`mcp-pilot-scope` waits for the same before it starts. Otherwise it fails with "precondition, before
the pilot checks" and names what is pending.

The round trip's snapshot, and a new one attached to any `mcp-pilot-scope` failure (taken at the first
failing step), record every deployment:

- each container's name, status, exit code, start time and restart policy;
- each deployment's recorded status;
- the five newest jobs, with errors scrubbed;
- the gateway's networks;
- the last 40 lines of the server's log naming the deployment, scrubbed as the job errors are (no
  address, no host name).

The self-test is 225/0 with the change. With the old harness and the new self-test, it is 214/11. The
eleven failures are:

- a pilot app left down by the round trip passing the case, and the reason not naming it;
- the round trip's detail lacking every deployment's status, log lines and containers, on a failure
  and on a pass;
- a pilot app down before the pilot checks not named as a precondition, and the failure carrying no
  snapshot;
- a pilot app that recovers late failing the pilot checks instead of passing;
- any other pilot failure carrying no snapshot.

## Rerun

The harness change waits for every app to settle after the switch to `legacy`, so the second switch
no longer cuts short a restart. That hides the likely cause on this host rather than fixing it. A rerun
on rc.26 tests the harness. A QUALIFIED verdict should come from a candidate that carries the product
fix (an isolation-migration restart cut short by a server restart is queued again), with this harness:

```
bin/vm-qualify --candidate <next candidate> --phase mcp
```
