# Real-host lane, candidate rc.22, harness 71570a2: NOT QUALIFIED

The third bench run of the `mcp` phase, the rerun that
[real-host-rc22-f2d35db.md](./real-host-rc22-f2d35db.md) asked for, and the first to reach every
case. Reported by the owner on 2026-12-29. The run's report JSON stays with the owner and is not
committed: it names a private address.

- **Command**: `bin/vm-qualify --candidate cli-v0.11.0-rc.22 --phase mcp`
- **Candidate**: `cli-v0.11.0-rc.22` (commit `c6a230f`), as frozen in [freeze.json](../freeze.json).
- **Harness**: hola at `71570a2`, which has the fixes for the first two runs' faults.
- **Verdict**: **NOT QUALIFIED**. 13 passed, 16 failed (29 cases).

Two failures are product faults, fixed separately. Thirteen are harness faults and one is a harness
assertion that did not match the design; all fourteen are fixed here. A case that failed on a harness
fault says nothing for or against the gateway on that case, so this run qualifies none of them.

| Case | Result | Cause |
|---|---|---|
| `mcp-freeze-check` | PASS | |
| `mcp-stack-up` | PASS | |
| `mcp-switch-on` | PASS | |
| `mcp-prm-https` | PASS | |
| `mcp-unauth-401` | PASS | |
| `mcp-install-fixtures` | PASS | |
| `mcp-install-pilot` | FAIL (harness) | Hindsight 0.3.2 exited with "LLM API key is required". See [Hindsight's LLM key](#hindsights-llm-key). |
| `mcp-two-installs` | FAIL (harness) | Preflight refused the second `fixture-a` as a second copy of a single-instance app, so the case had no second deployment. See [The second fixture-a](#the-second-fixture-a). |
| `mcp-token-flow` | PASS | |
| `mcp-oauth-pkce` | PASS | |
| `mcp-namespacing` | FAIL (harness) | Depends on the second `fixture-a` and on Hindsight, and neither was installed. |
| `mcp-protocol-versions` | FAIL (harness) | Withdraws the second `fixture-a`'s target, which did not exist. |
| `mcp-auth-negatives` | PASS | |
| `mcp-revocation-10s` | PASS | |
| `mcp-no-passthrough` | PASS | |
| `mcp-redaction` | FAIL (harness) | The sweep matched files where Hola keeps fixture-b's own `FIXTURE_TOKEN` setting. See [Redaction](#redaction). |
| `mcp-malicious-input` | FAIL (product) | A browser `Origin` was not refused. Fixed separately; not changed here. |
| `mcp-reach-negatives` | FAIL (assertion) | The caller on the app network was refused by a closed connection, and the case wanted 403. See [The caller on the app network](#the-caller-on-the-app-network). |
| `mcp-isolation-roundtrip` | FAIL (product) | The apply after the server restart. Fixed separately; not changed here. The negatives it re-runs at its end use the `mcp-reach-negatives` probe, which is fixed here. |
| `mcp-consent-upgrade` | PASS | |
| `mcp-restore-nonresurrection` | FAIL (harness) | The restore deleted `/data` while Traefik was running. See [The restore](#the-restore). |
| `mcp-lifecycle` | FAIL (harness) | After the restore: Traefik kept stale routes. |
| `mcp-reload-failure` | FAIL (harness) | After the restore: Traefik kept stale routes. |
| `mcp-dependency-faults` | FAIL (harness) | After the restore: Traefik kept stale routes. |
| `mcp-bounds` | FAIL (harness) | After the restore: Traefik kept stale routes. |
| `mcp-ordinary-apps` | FAIL (harness) | After the restore: Traefik kept stale routes. The app answered 404, and 302 again once only Traefik was restarted. |
| `mcp-private-exposure` | FAIL (harness) | After the restore: Traefik kept stale routes. |
| `mcp-pilot-scope` | FAIL (harness) | Depends on Hindsight, which was not installed. |
| `mcp-teardown` | PASS | |

## Causes and fixes

On branch `fix/mcp-qualify-run3-faults`.

### Hindsight's LLM key

The bundle's default LLM provider is `anthropic`, and `LLM_API_KEY` is declared `isSecret: true`,
`required: false` (try-hola/apps `src/hindsight/src/manifest.json`, the same in 0.2.1 and 0.3.2). The
install does not ask for a key, and the API then refuses to start without one. On the bench, the
install succeeded with a placeholder key.

No case needs a working LLM. `mcp-namespacing` needs only an HTTP 200 from one bank1 tool, and
`mcp-pilot-scope` lists tools, has a bank2 call refused by the gateway, and opens the direct route with
`initialize`. None of these extracts, consolidates or reflects. The harness now passes
`LLM_API_KEY=hola-qualify-placeholder-not-an-llm-key` to both Hindsight installs: the frozen 0.3.2, and
the 0.2.1 that `mcp-pilot-scope` upgrades.

### The second fixture-a

The single-instance guard (`assertInstanceAllowed` in `packages/server/src/services/core/deployment.ts`,
run by preflight) admits a second copy of an app if its manifest declares `multiInstance: true`, if it
follows a different published channel, or with `--allow-multiple`. All three exist at
`cli-v0.11.0-rc.22`. The case tests two installs of one app, so `fixture-a`'s manifest now declares
`multiInstance: true`, as an app built to run twice would. The override would have tested the guard's
escape hatch instead. A server test checks the declaration.

The same guard would have refused `mcp-pilot-scope`'s second step. It installs the last
Omnigraph and Hindsight bundles from before the pilot beside the frozen ones, and neither app declares
`multiInstance`. Those two installs now pass `--allow-multiple`, the way an operator who keeps an old
install beside a new one would. The bench did not reach that step.

**Product fix.** `hola install --json` answered only `Preflight failed.` and hid the reason, because
`--json` silences the check lines that text mode prints. The error document now carries code
`PREFLIGHT_FAILED`, a message that names each blocking check and its detail, and
`details.checks`. Text mode now prints the same message on stderr. It already printed the check
lines on stdout.

### Redaction

Row R14 asks that known secret values be absent from the logs, the rendered config, `hola doctor`
output, the support bundle, an export and a backup archive. fixture-b's `FIXTURE_TOKEN` is an app
setting, and Hola stores the value the operator set in owner-only files (FR-031): the release manifest
and runtime `.env` (`deployment.ts`), and the draft and its finalized manifest (`draft.ts`). The sweep
now uses two lists:

- Hola's own credentials (the MCP tokens, the OAuth access and ID tokens, the dashboard API key) are
  searched on every surface, the app configuration store included.
- fixture-b's value is searched on every surface but those four paths, which are matched exactly:
  `deployments/<fixture-b>/releases/<release>/manifest.json`, `deployments/<fixture-b>/runtime/.env`,
  `drafts/<draft>/draft.json` and `drafts/<draft>/finalized/manifest.json`. Anywhere else in the archive
  (the server's log files under `/data/logs`, another deployment's store), and in every log, the
  rendered config, status, doctor output and the support bundle, it is still a leak.

The sweep also fails now if the archive has no `deployments` directory, so an empty archive cannot pass.

### The caller on the app network

Spec 002 places the front-subnet rule in `frontendPolicies.networkAuthorization`, rendered by
`render.ts`:

> *(Amended 2026-12-17: the rule is `frontendPolicies.networkAuthorization`, evaluated per connection
> before any route policy (CIDR-NETAUTHZ: the adapter is never called). As a route `authorization`
> rule it runs after the adapter, so an app can tell a valid credential (403) from an invalid one
> (401) — CIDR-ROUTE.)*

The plan's row for `mcp-reach-negatives` asks only that the "non-Traefik caller on the app network
[be] refused with a valid credential". A closed connection is the designed refusal. The 403 the case
wanted is what the rejected route-level form returns. The case now:

- accepts a refused or reset connection, or a 403;
- fails on any other HTTP answer, a 2xx included;
- fails on a timeout, which proves nothing;
- fails if the call reached the upstream, judged by fixture-a's tool-call counter before and after.

The probe now calls a granted tool instead of listing, so a call that got through would show in that
counter.

### The restore

`mq_data_volume restore` stopped the server and the MCP pair, emptied `hola-data` and untarred the
archive, with Traefik still running. Traefik mounts `hola-data` read-only, and its file provider
watches `/data/runtime/traefik`. Deleting that directory ends the watch for good (the compose file's
`traefik-init` comment says the provider never retries), so Traefik kept the routes it had and loaded
none after that. The restore now follows the documented platform restore:
`./scripts/down.sh`, then the volume replaced, then `./scripts/up.sh`. It then waits for the stack,
Traefik and the MCP pair, and Authentik. The untar also runs `mkdir -p /data/runtime/traefik`, as
`traefik-init` does on every start.

The later cases do not depend on what the faulty restore left behind. `mcp-restore-nonresurrection`
still issues a new `qualify` token and grant after the restore, and every later case uses that token,
fresh profiles, or the fixtures' deployments, which the restore does not touch.

**The product's restore procedure does not have this fault.** The compose README
(`packages/compose/README.md` § Backup & restore) says to restore with the stack stopped by
`./scripts/down.sh`, and `docs/DISASTER_RECOVERY.md` § 5 stops the stack before replacing the volume
and starts it with `./scripts/up.sh`. `docs/OPERATIONS.md` § Backup & restore shows only the backup
command and points to the compose README for the restore. Hola has no restore command for the
platform volume (`hola update` only takes a snapshot), and the server's restore code
(`snapshot-fs.ts`) restores app data, not `hola-data`.

## Selftest

The fake host now models each of these: Hindsight fails without the key, a second copy of a
single-instance app fails preflight with the guard's reason, a restore under a running Traefik leaves
it serving stale routes, Hola keeps fixture-b's token in its configuration store, and the front rule
answers the caller with a reset. On the harness at `71570a2` the selftest reports 127 passed, 17
failed. The healthy runs of the bench's 13 harness-fault and assertion cases fail, and three more
checks fail:

- `mcp-isolation-roundtrip`'s healthy run, through the negatives it re-runs;
- `mcp-reach-negatives` with a refused connection;
- `mcp-teardown`'s perturbation, which passes when the second `fixture-a` was never installed.

On this branch it reports 144 passed, 0 failed. New variants check that each
fixed case still fails on:

- the app's token in a log, the backup's own logs, or another deployment's store;
- a Hola token in the app's store;
- a caller that is served, answered 401, times out, or reaches the upstream;
- Traefik still stale after the restore.

## Rerun

A rerun is needed, once the two product fixes are in a candidate. A rerun on `cli-v0.11.0-rc.22`
would still fail `mcp-malicious-input` and `mcp-isolation-roundtrip`:

```
bin/vm-qualify --candidate cli-v0.11.0-rc.22 --phase mcp
```
