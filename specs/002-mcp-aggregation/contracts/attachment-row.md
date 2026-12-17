# `mcp` platform attachment row

> **Status: IMPLEMENTED by slice 02 (2026-12-17); not yet released.** `AttachmentReason` includes
> `'mcp'`, and `PlatformContainers.mcp` (`HOLA_MCP_GATEWAY_CONTAINER`), `AttachmentInput.mcpServices`,
> `DesiredAttachment.whenServicesRunning`, the address reader (`mcp-identity.ts`) and the reserved
> names are in the server as written below, proven against a real daemon with a stand-in gateway
> (`mcp-channel-isolation.it.ts`). Slice 02 ships no gateway container: on a host without one the
> row is reported (`denied: attachment-refused`), never attached. ADR 0008's `mcp` row was
> ratified by the owner 2026-12-17. Owners: slice 02 (row, input, address reader, reserved names,
> negative reach with a stand-in gateway), slice 03 (the gateway container itself and rendering
> targets from the address reader). Decisions D02-n:
> [plan.md § Slice 02 detailed design](../plan.md#slice-02-detailed-design-mcp-gateway-02).

## Decision being encoded

Owner decision 2 (research.md Decision 2): "match Authentik's approach". The gateway joins an app's
**default network** through the existing `PlatformAttachmentReconciler`, exactly as Traefik
(`routing`), the contract gateway (`contract`), the LDAP outpost (`directory`) and the identity
provider (`identity`) do, and only while that deployment's MCP participation is operator-enabled.
There is never a shared MCP network. Not chosen: Compose-injected per-app MCP networks, and
runtime per-service connects.

Honest consequence, stated wherever this row is documented: **while attached, the gateway can
reach every service on that app's default network**, not only the declared MCP service.
Confinement to the declared service comes from the Hola-generated config (the only targets are
the ones Hola renders, from Hola-built hosts), and the negative reach tests below are mandatory.

## Code shape (slice 02)

```ts
// packages/server/src/services/core/platform-attachments.ts
export type AttachmentReason = 'routing' | 'contract' | 'directory' | 'identity' | 'mcp';

export interface PlatformContainers {
  // …existing fields…
  /** The MCP gateway (spec 002). HOLA_MCP_GATEWAY_CONTAINER, default 'hola-mcp-gateway'. */
  mcp: string;
}

export interface AttachmentInput {
  // …existing fields…
  /**
   * Compose services of this deployment's consented, valid MCP endpoints. Empty unless the MCP
   * provider is enabled (HOLA_MCP_ENABLED), isolation is `enforce`, and the operator enabled the
   * deployment. Derived by the server from operator state only; nothing in a manifest sets it.
   */
  mcpServices: string[];
}

export interface DesiredAttachment {
  // …existing fields…
  /** Keep this row only while one of these services has a running endpoint on the network. */
  whenServicesRunning?: string[];
}

// in desiredAttachments():
if (input.mcpServices.length > 0) {
  out.push({ container: containers.mcp, network: input.network, reason: 'mcp', whenServicesRunning: input.mcpServices });
}   // no aliases: the gateway is a client on app networks
```

`managed()` gains `containers.mcp`, so every existing behaviour applies to it unchanged: refusal on
a suspicious network detaches it with the others, `detachAll` removes it before every
`compose down`, `reconcileAll` detaches it from unclaimed app networks (orphans), and the periodic
pass heals a recreated gateway container. `reconcileDeployment` already lists the network's
endpoints for the refusal pass; it drops a row whose `whenServicesRunning` has no running member.

`hola-mcp-gateway` and `hola-mcp-auth` join `PLATFORM_HOLA_ALIASES` (compose validation already
refuses the `hola-` prefix since #732; the explicit entries are what the reconciler's runtime
refusal set reads), so an app container answering to either, in any letter case or with a trailing
dot, makes the reconciler refuse the network and detach every platform container.

## Row semantics

| Condition | Row present? | Status reason when absent |
|---|---|---|
| provider on, MCP enabled, ≥1 consented valid endpoint whose service is running, isolation `enforce` | yes | — |
| as above, but no consented service has a running container | no | `not-running` |
| MCP enabled, no consented endpoint (all `pending-consent`) | no | `pending-consent` |
| MCP disabled for the deployment | no | `declared` |
| MCP provider off (`HOLA_MCP_ENABLED` unset/false, the default) | no | `provider-disabled` |
| `HOLA_APP_NETWORK_ISOLATION=legacy` | no, never | `legacy-isolation`: MCP cannot be enabled; status says why (owner decision 3) |
| Reconciler refused the network (foreign container, impersonation) | no (reconciler detaches all) | `attachment-refused: <reason>` |
| App network is a platform network (`hola`, `hola-identity`, …) | no | `attachment-refused` |

Ordering:

- **Attach** happens before the target is rendered; a target whose deployment is not attached is
  never rendered.
- **Detach** happens after the narrowing config without that deployment's targets is confirmed
  (gateway-config.md apply protocol), or immediately when isolation or refusal requires it (the
  withdrawal barrier is raised first, so a still-rendered target is denied, not reached).
- `down`, uninstall and rollback follow the reconciler's existing `detachAll` path.

## Upstream host naming (ISO-4)

> **Decided 2026-12-17 (slice 02, D02-7): addressing by endpoint IP.** The target's host is the
> IPv4 address of the one container of the deployment's compose project and declared service
> (labels `com.docker.compose.project`, `com.docker.compose.service`, `sh.hola.deployment`) on the
> deployment's default network, read by `readMcpEndpointAddress` and re-read on every reconcile
> pass (zero containers → `not-running`, more than one → `multi-replica`). This is FR-059's first
> form; no alias is injected into compose, so materialized compose is byte-identical for every app
> and there is no MCP name an app could capture. The alias recommendation and the two guards below
> are kept as the measured record; the guards still protect every platform name the gateway
> resolves (slice 03 addresses platform services the same way, FR-059).


The gateway is attached to several app networks at once, and Docker DNS from a multi-homed
container resolves a name that exists on two of them to one, silently (ISO-4 FAIL). So the target
host can never be a bare Compose service name.

**Recommendation (measured 2026-12-17, [`poc/combined/`](../poc/combined/README.md) gap 6): the host
is a Hola-injected per-deployment alias, `mcp-<deploymentId>`,** that Hola adds to the declared
service on the app's default network during Compose materialization — the same mechanism
`attachRoutingAlias` uses for Traefik's routing alias today (`compose-network.ts`). It is 40
characters whatever the service is called, so it is always one valid DNS label.

Measured on two deployments of the same app (service `mcp` in both), each on its own app network,
with the gateway attached to both:

| Gate | Host form | Result |
|---|---|---|
| HOST-DNS | all forms, 500 lookups each from a container on both networks | alias and container name always resolve to their own deployment; bare `mcp` always to deployment 1 (network order); an 80-char container name → `ENOTFOUND` |
| HOST-ALIAS | `mcp-<deploymentId>` | 100/100 calls per deployment land on that deployment |
| HOST-CNAME | Compose container name `<project>-mcp-1` | 100/100 per deployment |
| HOST-CNAME-LONG | container name > 63 characters | unresolvable, 100/100 errors. Hola's `hola-<uuid>-<service>-1` is 44 + len(service): any service name over 19 characters breaks this form |
| HOST-BARE | bare service name | 100/100 to deployment 1; deployment 2 unaddressable, silently (ISO-4 again) |
| HOST-RECREATE | alias and container name, service recreated on a new IP | correct again within 613 ms (`dns.maxTtl: 5s`), never the other deployment |
| HOST-ALIAS-SPOOF | another deployment's service declares `mcp-<victim deploymentId>` as an alias on its own network | when the spoofer's network sorts first: **100/100 of the victim's calls land on the spoofer** (carrying the gateway's upstream bearer for the victim); the reverse direction is harmless. Docker answers a multi-homed container from the first network in lexical order |

So the alias is only deployment-unique if Hola makes it so. Two guards are mandatory, whichever
name form is used (a container name is just as capturable — it is also only a DNS name):

1. **Reserved-name refusal** *(extended 2026-12-17, owner decision; FR-061)*. At compose validation
   — on install **and** on upgrade and rollback — and in the reconciler's refusal pass, Hola
   refuses any app-declared `networks.*.aliases`, `hostname`, `container_name` or service name that
   matches `mcp-<uuid>`, `hola-<uuid>-*`, or any other reserved platform name, **case-insensitively**
   (a trailing dot is ignored) — the rule `refusalReason` already applies to `managed()` container
   names, extended to these patterns. Further, Hola refuses `hostname:` unless it equals the
   service key (Docker registers a container's `hostname:` as a DNS name on every network it joins;
   observed on Docker Engine 29.9.3), refuses `domainname:`, and refuses **dots** in service keys,
   `container_name`, aliases and `hostname`, so no app name can imitate a `<name>.<network>`
   qualified form.
2. **Pre-render ambiguity check and runtime DNSNames inspection** *(extended 2026-12-17; FR-059,
   FR-060)*. Before attaching the gateway to an app network, and on every reconcile pass, the
   reconciler reads every endpoint's DNSNames and aliases on that network (Docker network/container
   inspect) and refuses the attachment, or detaches the gateway, when any name — compared
   case-insensitively, trailing dot ignored — equals a platform or reserved name or another
   deployment's routing or target name, or contains a dot. If the inspection fails, it fails closed
   (no attachment; an existing one is detached) and status says why. Before rendering a target,
   Hola also checks the planned host against every network the gateway is attached to; a name
   present on more than one is not rendered and status reports `host-ambiguous`.

**Addressing (FR-059).** The gateway does not rely on a bare or network-qualified name an app could
also register — not for upstream targets, and not for platform services (auth adapter, hola-api,
Authentik). A target is addressed by the IP the reconciler reads from the target container's own
network endpoint on that deployment's default network, re-read (and the config re-rendered) whenever
the container is recreated; or by a reserved name (`mcp-<deploymentId>`) the reconciler has verified
unique among all endpoints' DNSNames on every network the gateway is attached to. The guards above
are what keep the second form honest; the first form does not depend on DNS at all.

The container name is the second choice: no compose injection, but it fails for service names over
19 characters and needs the same two guards. A contract test attaches the gateway to two app
networks whose services share a name and asserts each target reaches its own deployment (the
combined PoC's HOST-* gates are that test's prototype), and another asserts the spoof is refused.
*(2026-12-17, gate 12 / SC-018.)* A further test has a target app declare `hostname:` equal to a
platform name, in mixed case and with a trailing dot, and as a dotted name; each is refused at
install, upgrade, rollback and attachment, and 100% of gateway calls to every target and platform
service reach the genuine upstream.

*(History: the 2026-12-16 version of this section proposed the container name and noted it was
not exercised — the PoC had proved only that a unique alias resolves correctly. Both forms are now
measured; the alias is recommended for its fixed length.)*

## Mandatory negative reach tests (M03)

Run on real Docker with two MCP-enabled apps and one MCP-disabled app. *(Slice 02 runs 2–7 and the
listener half of 1 with a stand-in gateway in `mcp-channel-isolation.it.ts`; the front-CIDR half of
1 and test 8 need the real gateway and are slice 03's.)*

1. From each app container: the gateway's data-plane port answers 403/refused (front-CIDR rule),
   and admin/stats/readiness are unreachable (unix sockets; ISO-3b, ADMIN-2).
2. From the gateway: a service on an enabled app's network that is **not** the declared MCP
   service is not a target and cannot be reached through any public MCP route.
3. From the gateway: nothing on the MCP-disabled app's network resolves or connects.
4. App A cannot reach app B through the gateway's attachment (Docker does not route between
   networks through a multi-homed container; re-asserted here).
5. Disabling MCP for a deployment removes the row; its network then shows no gateway endpoint.
6. Switching to `legacy` isolation removes every `mcp` row and reports `legacy-isolation`.
7. *(Added 2026-12-17.)* An app that declares another deployment's MCP host as an alias, hostname
   or container name is refused, and no target ever resolves on two attached networks
   (HOST-ALIAS-SPOOF). *(Extended 2026-12-17, owner decision: the refusal is case-insensitive,
   covers `hostname:` not equal to the service key, `domainname:` and dotted names, holds on
   upgrade and rollback, and the reconciler's DNSNames inspection refuses or detaches; a failed
   inspection fails closed — FR-059–FR-061, SC-018.)*
8. *(Added 2026-12-17.)* From an app container, a request with a **valid** credential to the
   gateway's data-plane port is refused at connection level and the adapter is not called
   (CIDR-NETAUTHZ; `frontendPolicies.networkAuthorization`).
