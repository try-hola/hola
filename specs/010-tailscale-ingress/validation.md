# Real-tailnet validation record (FR-039)

These checks need a live tailnet and cannot run in CI. The feature is not complete until every row has a result. See research.md for what each one decides.

**Status: every row is NOT RUN.** Until real-tailnet evidence is recorded here, private Tailscale ingress is labelled **Experimental** in the dashboard card, in `hola tailscale` help and output, and in `docs/TAILSCALE_INGRESS.md` (spec 015, readiness ledger task 14). No surface may call it supported.

## Rules for running these checks

- Use an **authorized, disposable tailnet** created for this validation (a fresh tailnet under a test identity). **Never** run any of these steps against the owner's production tailnet, and never edit that tailnet's policy file, keys, devices or Services.
- Use a disposable Hola host (a throwaway VM, see CLAUDE.md "Disposable-VM testing"), never a production host.
- Generate auth keys in the disposable tailnet only. Pass them with `--auth-key-file` or `--auth-key-stdin`, and delete each key and the test devices when done (P6).
- Fill the **Environment** column (template below) and the **Date** in UTC. **Result** is `PASS`, `FAIL` or `NOT RUN`, never blank.
- A row that cannot be run is a blocker, not a pass.

Environment template: `hola <version>@<sha>; <host os>; docker <ver>; tailscale/tailscale:<tag>; tailnet <disposable-name>; client <device/os>`

## Shared setup (used by the steps below)

1. On the disposable host, install Hola from a release bundle (`packages/compose/scripts/install.sh`) with a test base domain and Let's Encrypt staging (`ACME_CA_SERVER=https://acme-staging-v02.api.letsencrypt.org/directory`).
2. Install two plain HTTP apps from the catalog: `hola install uptime-kuma --name app-a` and `hola install mealie --name app-b`.
3. In the disposable tailnet's admin console: define the Service `svc:app-a` on port 443, create tag `tag:hola-ingress` owned by the test admin, and write a policy that grants test user `alice@` access to `svc:app-a` only. Generate a **tagged** auth key for `tag:hola-ingress` and save it to `./ts.key`.
4. Enable: `hola tailscale enable <app-a-id> --service svc:app-a --tag tag:hola-ingress --auth-key-file ./ts.key --yes`, then run `hola tailscale <app-a-id> --refresh` until it shows `State: connected` (approve the host for the Service in the admin console when it reports `waiting-for-approval`).

## Spec 010 checks

| # | Check | Result | Date | Environment | Steps | Notes |
|---|---|---|---|---|---|---|
| V1 | Bare `tailscaled` resumes sign-in, serve config and advertisement after a container restart | NOT RUN | | | Shared setup; `docker restart <companion container>`; repeat `hola tailscale <id> --refresh` until connected; from alice's client `curl -sS https://app-a.<tailnet>.ts.net/`. Record whether re-login or re-serve was needed. | |
| V2 | `serve --service … http://hola-ts-backend:PORT` accepted in the userspace container | NOT RUN | | | Shared setup; `docker exec <companion> tailscale serve status --json`; confirm the Service entry targets `http://hola-ts-backend:<port>`. | |
| V3 | Behaviour when the Service is not defined | NOT RUN | | | Enable with `--service svc:undefined-x` (not defined in the admin console); record the state and message from `hola tailscale <id> --refresh`. Expected: a non-connected state that names the missing Service. | |
| V4 | `CapMap["service-host"]` shape, unapproved and approved | NOT RUN | | | Before approval: `docker exec <companion> tailscale status --json \| jq '.Self.CapMap["service-host"]'`; approve; repeat. Record both shapes. | |
| V5 | A client granted only the Service cannot reach the companion device's own address | NOT RUN | | | From alice: `curl -m5 http://<companion 100.x address>/` and `tailscale ping <companion>`. Expected: no response. | |
| V6 | Service certificate issues; when | NOT RUN | | | With `--mode https`, from alice: `curl -v https://app-a.<tailnet>.ts.net/ 2>&1 \| grep -iE 'issuer\|expire'`. Record the time from approval to a valid certificate. | |
| V7 | WebSocket, SSE and a 10-minute request survive | NOT RUN | | | Install an echo app with WebSocket and SSE endpoints; from alice run `websocat wss://…/ws`, `curl -N https://…/sse` and a 600 s slow request. Record which survive. | |
| V8 | `cap_drop: ALL`, read-only root, tmpfs `/tmp` work with a signed-in device | NOT RUN | | | `docker inspect <companion> --format '{{.HostConfig.CapDrop}} {{.HostConfig.ReadonlyRootfs}} {{.HostConfig.Tmpfs}}'`; confirm it stays connected and has 0 restarts after 10 minutes. | Unauthenticated half observed in the T019 integration test (starts and stays up, no restarts, `NeedsLogin` readable); the signed-in half is NOT RUN. |
| V9 | `logout` leaves an expired, named device record | NOT RUN | | | `hola tailscale disable <id> --yes`; record the device entry (name, expiry) in the admin console. | |
| V10 | Host-header and address substitution land on the backend only (Story 2, SC-002) | NOT RUN | | | From alice: `curl -H 'Host: app-b.<base>' https://app-a.<tailnet>.ts.net/` and `curl --resolve app-b.<base>:443:<service ip> https://app-b.<base>/`. Expected: always app-a's backend (the Uptime Kuma page, never Mealie's). | |
| SC-001 | Off to connected in under 10 minutes using Hola's guidance only | NOT RUN | | | A tester who has not seen the feature uses only the card's or `hola tailscale`'s guidance to go from off to connected; time it. | |
| SC-009 | Omnigraph: an identity limited to the Service calls `/mcp`; cannot reach a second app | NOT RUN | | | Install omnigraph and enable it as `svc:omnigraph`, granting alice only that Service. From alice, call `/mcp` (expect 200) and try app-b through the tailnet (expect no access). | |
| #596-A | Tailscale-only: from a client with no tailnet access, `<app>.<base-domain>` serves nothing for the app (no route) while the Service still answers a granted client | NOT RUN | | | Once connected: `hola tailscale enable <id> --service svc:app-a --tag tag:hola-ingress --exposure tailscale-only --ack-tailscale-only --yes`. From the public internet, `curl -sk https://app-a.<base>/` (expect Traefik's 404); from alice, `curl https://app-a.<tailnet>.ts.net/` (expect 200). | Hermetic: `packages/server/src/__tests__/deployments/tailscale-only.test.ts` ("tailscale-only: no router for the app"). |
| #596-B | Tailscale-only: Host-header and address substitution still land on the backend only (V10 re-run with exposure `tailscale-only`) | NOT RUN | | | Re-run V10's steps with the exposure set to `tailscale-only`. | |

## Spec 015 additions (readiness task 14)

| # | Check | Result | Date | Environment | Steps | Notes |
|---|---|---|---|---|---|---|
| P1 | Positive policy: a granted identity reaches the app | NOT RUN | | | Shared setup; from alice `curl -sS https://app-a.<tailnet>.ts.net/` returns 200 with app-a's response. | |
| P2 | Negative policy: an ungranted identity is refused; removing a grant revokes access | NOT RUN | | | From test user `bob@` (no grant) the same curl gets no connection. Remove alice's grant from the policy, wait 60 s, repeat alice's curl: no connection. Restore the grant. | |
| P3 | Companion restart and re-approval | NOT RUN | | | `hola restart <id>`, and separately `docker restart <companion>`; record whether the host stays approved. Then revoke the host's Service approval in the admin console: `hola tailscale <id> --refresh` must report `waiting-for-approval`. Re-approve; it returns to connected. | |
| P4 | HTTPS: a valid tailnet certificate for the Service name | NOT RUN | | | V6's steps, plus `openssl s_client -connect app-a.<tailnet>.ts.net:443 -servername app-a.<tailnet>.ts.net </dev/null \| openssl x509 -noout -subject -issuer`; record the subject and issuer. | |
| P5 | Private-only fails closed: in tailscale-only, a broken companion never re-exposes the app publicly | NOT RUN | | | In tailscale-only, stop the companion (`docker stop <companion>`), and separately delete the Service in the admin console. Each time, `curl -sk https://app-a.<base>/` from the public internet must still return Traefik's 404, and `hola tailscale <id>` must report a non-connected state. | Hermetic: `tailscale-only.test.ts` ("companion not renderable … stays private: no route"). |
| P6 | Cleanup: disable and uninstall leave nothing behind | NOT RUN | | | `hola tailscale disable <id> --yes`, then `hola uninstall <id> --yes`. Check `docker ps -a`, `docker volume ls \| grep hola-ts-state` (none), and the admin console (device logged out or expired, no orphan Service host). Delete the test auth keys. | |
| P7 | No access to other apps through the companion | NOT RUN | | | From alice, try app-b by tailnet address, by Host header and by the companion's own 100.x address (V5, V10); all must fail. | |
| P8 | Tagged identity: an untagged auth key plus `--advertise-tags` | NOT RUN | | | Generate an **untagged** reusable key for the test admin; enable with it and `--tag tag:hola-ingress`. Record the device's tags and owner in the admin console, and whether Service hosting works (only tagged devices may host Services). Expected: the device is tagged, or Hola reports why it is not. | |
| P9 | Auth-mode limits: tailscale-only refused for apps whose sign-in is tied to the public hostname | NOT RUN | | | Install a `native-oidc` app (e.g. gitea) and a `forward-auth` app. `hola tailscale enable … --exposure tailscale-only --ack-tailscale-only --yes` must be refused with `TAILSCALE_ONLY_UNSUPPORTED_AUTH`; `--exposure both` on the forward-auth app must require `--ack-forward-auth`. | Hermetic: `packages/server/src/__tests__/shared/tailscale-ingress.test.ts` (`TAILSCALE_ONLY_UNSUPPORTED_AUTH`, `TAILSCALE_FORWARD_AUTH_ACK_REQUIRED`) and `tailscale-only.test.ts`. |

## Hermetic coverage (not a substitute for the rows above)

These run on every `bun run test`, with no tailnet:

- FR-A1: tailscale-only emits no Traefik router, and a held host gets no upload-lane route either (`packages/server/src/__tests__/deployments/tailscale-only.test.ts`, `packages/server/src/__tests__/routing/upload-lane.test.ts`).
- FR-A3: tailscale-only is refused for `native-oidc`/`forward-auth` (`TAILSCALE_ONLY_UNSUPPORTED_AUTH`).
- FR-036: enabling on a forward-auth app needs an explicit acknowledgement (`TAILSCALE_FORWARD_AUTH_ACK_REQUIRED`).
- Experimental labelling: `packages/web/src/__tests__/pages/DeploymentDetail.test.tsx` ("is labelled experimental") and `packages/cli/src/__tests__/tailscale.test.ts` ("says the feature is experimental").
