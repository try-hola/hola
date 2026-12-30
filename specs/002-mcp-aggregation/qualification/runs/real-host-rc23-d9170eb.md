# Real-host lane, candidate rc.23, harness d9170eb: QUALIFIED

The fifth bench run of the `mcp` phase and the second on rc.23, after the harness fixes and the
rate-limit decision recorded in [real-host-rc23-0c7bac5.md](./real-host-rc23-0c7bac5.md). Reported by
the owner on 2026-12-30. The scrubbed report is committed next to this record:
[2026-12-30-cli-v0.11.0-rc.23-mcp-QUALIFIED.json](./2026-12-30-cli-v0.11.0-rc.23-mcp-QUALIFIED.json).

- **Command**: `bin/vm-qualify --candidate cli-v0.11.0-rc.23 --phase mcp`
- **Candidate**: `cli-v0.11.0-rc.23` (commit `a1cb3fe`), as frozen in [freeze.json](../freeze.json) (#832).
- **Harness**: hola at `d9170eb`, clean tree.
- **Times**: 2026-12-30 02:00:07Z to 02:42:37Z.
- **Verdict**: **QUALIFIED**. 29 of 29 PASS (28 critical), 0 FAIL, 0 SKIP. The harness destroyed its
  own VM.
- **Changed since the last run**: #833 (the harness waits for the API after a restart, keeps the
  upstream fault's container id, and `mcp-bounds` checks the gateway's MCP-level rate-limit answer).
  The candidate and freeze are the same.

The verdict is for the `mcp` phase on this candidate and host. It is not a release: MCP stays
experimental and off by default, and shipping it is a separate owner decision.

## Bench checks

- Harness selftest: 153 passed, 0 failed.
- `bin/mcp-setup --check`: exit 0. The test CA is trusted.
- Dry run: 29 SKIP, exit 1, as expected.
- Credential scan of the logs: none of the 5 credential values appears. The one private-key pattern
  match is library code.
- Cleanup: the VM and its disk, the container, the copied credentials and the CA are gone; the
  originals are intact.

## Known reporting fault: `trustedTls`

The report says `"trustedTls": false`, but the run used the test CA: the harness printed
"trusted TLS: on" and `VM_TRUSTED_TLS=1` was set. The cause is that `Q_TRUSTED_OK` is only set by the
fresh phase's `trusted-tls` case (`bin/vm-qualify:309-313`, mapped at `:1485`), so an MCP-only run
always reports false. A separate fix is in progress, on branch `fix/qualify-mcp-trusted-tls`. The
committed report is unedited.

## Figures

**Revocation** (`mcp-revocation-10s`, bound 10 s): token revoke 159 ms, grant revoke 1768 ms,
profile delete 147 ms, unbind 1619 ms. The case also checks that Authentik holds no MCP access token
after the unbind (polled for up to 30 s; the time is not recorded).

**Bounds** (`mcp-bounds`):

| Measurement | Accepted | HTTP 429 | Other | Slowest |
|---|---|---|---|---|
| 20 calls, cap set to 8 | 8 | 12 | 0 | 5099 ms |
| 10 calls, default cap (64) | 10 | 0 | 0 | 5076 ms |
| 50 calls, default cap | 50 | 0 | 0 | 5289 ms |
| 200 calls, default cap | 64 | 136 | 0 | 5680 ms |

The report's `memoryAfter` for 10, 50 and 200 calls holds two readings from one `docker stats` call
on the gateway and the adapter, without names: 14.18 and 11.09 MiB, 21.43 and 11.78 MiB, and 24.19
and 12.45 MiB. An 8 MB upstream result answered HTTP 500 and the next call was served.

**Rate limit** (5 a minute, twelve requests and one notification): 5 served; then each
`tools/list` HTTP 200 with JSON-RPC -32003 and `retryAfterSeconds: 58`, each `tools/call` HTTP 200
with `isError: true`; the notification HTTP 429 with `Retry-After: 58`; the upstream counted 2 tool
calls.

**Protocol versions** (`tools/list`): `2025-03-26`, `2025-06-18` and `2025-11-25` HTTP 200 with
3 tools; `2026-07-28` HTTP 400.

**Reach negatives** (`mcp-reach-negatives`, also re-run after the `legacy` → `enforce` round trip):
from an app's network the adapter, the control plane, the gateway's admin port (by name and address)
and another app (by address) were not reachable; a caller on the app network with a valid credential
had its connection closed and the upstream counted no call.

**Pilot**: the Omnigraph target listed 24 tools, none administrative by name. Fresh installs' direct
`/mcp` was closed and upgraded installs from Omnigraph 0.1.1 and Hindsight 0.2.1 kept it.

## Limits of this run

- An invalid generation cannot be rendered by the server on a host; `mcp-reload-failure` checks
  `--validate-only` and a withdrawal across a restart. The rest is the Docker lane's.
- `mcp-private-exposure` narrows the private set to put the bench client outside it; no public source
  exists on the bench. The source address is redacted in the committed report.
- Real clients, public exposure, arm64 and Tailscale were not run.
