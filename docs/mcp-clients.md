# Connecting an MCP client (not shipped)

> **MCP aggregation is not shipped.** `HOLA_MCP_ENABLED` defaults to off, no release contains the
> platform MCP endpoint as a supported feature, and nothing here is a promise that a client works.
> This page describes the operator surfaces and the two request forms that the project's own test
> harness has run, so that a maintainer or an early tester can set a client up by hand. Spec:
> `specs/002-mcp-aggregation/` (a draft).

## What the platform endpoint is

The platform MCP endpoint is one address, `https://<HOLA_MCP_DOMAIN>/mcp`, behind which an
operator-chosen set of apps' tools is offered to a client. It is not the same thing as an app's own
MCP endpoint:

| | Platform endpoint | An app's own endpoint |
|---|---|---|
| Address | `https://<HOLA_MCP_DOMAIN>/mcp` | the app's own address and path (for example `/mcp/<bank>/`) |
| Credential | a Hola MCP token (`hola_mcp_…`) or an Authentik OAuth access token | whatever the app asks for |
| Who decides what a client may call | the operator: a connection profile with an exact tool list | the app |
| Tool names | prefixed with a target id, so two apps cannot collide | the app's own |
| Off by default | yes (the host gate) | no, it is an ordinary app route |

An app's own endpoint keeps working whether or not the platform endpoint exists.

## Before a client can connect

All of these are separate acts; none implies another. Step 2 is needed only to turn MCP off or to make it public.

1. **Host gate.** The operator sets `HOLA_MCP_ENABLED=true`, adds `mcp` to `COMPOSE_PROFILES` and
   `HOLA_MCP_DOMAIN` to `.env`, then runs `hola update`. See
   [OPERATIONS.md](OPERATIONS.md#mcp-gateway-settings-not-shipped).
2. **Operator switch (optional).** With the host gate on and no operator switch recorded, MCP is
   already on. `hola mcp disable` (or the web Settings → MCP page) turns it off; `hola mcp enable`
   turns it back on, or records the choice when it is already on. Exposure is **private**
   by default. `hola mcp exposure public --accept-public-exposure` is an explicit opt-in, and it is
   refused when `HOLA_AUTH_MODE=none`.
3. **Per-deployment consent.** `hola mcp target enable <deploymentId> <endpointId>` for each app
   endpoint that should take part.
4. **A connection profile** with an exact tool list: `hola mcp profile create` then
   `hola mcp profile grant <id> <deploymentId>/<endpointId> --tools a,b`. An all-tools grant is a
   separate, acknowledged choice (`--all-tools --accept-all-tools-risk`); it includes tools an app
   adds later, and a review lists those.
5. **A credential.** `hola mcp token create <name> --profile <id>`. The token is shown once.
   Use `--token-file <path>` to write it to a new owner-only file instead of the terminal.

`hola mcp client-setup` prints the forms below with the endpoint filled in from `HOLA_MCP_DOMAIN`
(`https://<HOLA_MCP_DOMAIN>/mcp` literally when it is unset).

## The two forms that have been run

Each cites harness row **J1** of the joint suite
(`packages/server/src/__tests__/integration/mcp-gateway-auth.it.ts`), which lists and calls tools
through the real gateway with that header. A form with no passing row is not offered.

Streamable HTTP with `Authorization: Bearer`:

```sh
curl -sS -X POST https://<HOLA_MCP_DOMAIN>/mcp \
  -H "Authorization: Bearer <HOLA_MCP_TOKEN>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2025-06-18" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Streamable HTTP with `X-API-Key`: the same request with
`-H "X-API-Key: <HOLA_MCP_TOKEN>"` in place of the `Authorization` header. Use this form for a
client that cannot set an `Authorization` header.

Replace `<HOLA_MCP_TOKEN>` with the token you created; Hola never writes a token, or any
configuration, into an external client.

The endpoint serves no browser origin: a request that carries an `Origin` header is refused with
`403` before its credential is read, whatever that credential is. Command-line tools, SDKs and
desktop clients send no `Origin` and are not affected. A web page cannot call the endpoint, even
with a valid token.

### OAuth

Under `HOLA_AUTH_MODE=authentik`, once the MCP OAuth resource is provisioned, a client may use
OAuth (authorization code with PKCE S256) instead of a token. `hola mcp client-setup` then shows the
issuer and the public client id. The registered callback URIs are exactly:

- `http://127.0.0.1:33418/callback`
- `http://localhost:33418/callback`

A user's access is decided by a binding to a profile, per user only (`hola mcp binding add
<userUuid> --profile <id>`); a binding to a whole group is not supported. Under `none` mode only
Hola tokens are offered.

## Client and exposure matrix

The platform endpoint is not shipped. A row says "tested" only with a passing run recorded in
`specs/002-mcp-aggregation/qualification/mcp-qualification.md`, with the client's version and date.
None has one yet.

| Client | Private exposure | Public exposure |
|---|---|---|
| Claude Code (OAuth) | not tested | not tested |
| Claude Code (header token) | not tested | not tested |
| Claude Desktop / claude.ai connector | not tested | not tested |
| Claude API MCP connector | not tested | not tested |
| ChatGPT connector | not tested | not tested |
| Cursor | not tested | not tested |
| VS Code | not tested | not tested |

Tailscale ingress is experimental, and exposing the MCP route through it is not supported. A client that speaks Streamable HTTP and can send one of the two
headers above may work; that is untested.

## Protocol versions and list refresh

The gateway is stateless: it keeps no session for a client. Measured against the pinned gateway, a
client asking for `2025-03-26`, `2025-06-18` or `2025-11-25` gets that version and can list tools.
A `2026-07-28` request was refused (`initialize` answered "method not found" and `tools/list` asked
for request metadata) with upstreams that do not implement that revision; serving it with upstreams
that do has not been run. The setup forms send `MCP-Protocol-Version: 2025-06-18`. A changed tool list is seen only when the client lists tools
again, so a client must refresh (or reconnect) after an operator changes a grant or an app adds a
tool. A revoked or rotated token stops working on the next request. A token's "last used" time is
updated about every two minutes, not on every request.

## What a client may see: handshake fan-out

`initialize` is sent to every target a profile may see, including a target whose tools a later rule
denies for a given call. A client's handshake therefore reaches each such app once. The tool
list and every call are narrowed to the profile's grants; the handshake is not. This is documented
rather than gated; a per-target gate is tracked as a follow-up.

## How the gateway reaches an app: channel width

The gateway reaches an app's endpoint through a declared attachment to that app's network, never
through a network shared by apps. The attachment is to the app's whole network, not to the one
service that serves the endpoint, so the gateway's network identity can reach the other services on
that network. Only the gateway's configuration confines it to the consented endpoint. Apps still
cannot reach each other or the gateway's admin port. The attachment exists only while app network
isolation is `enforce`; under `legacy` MCP cannot be enabled. Narrowing the channel to the
endpoint's service alone is tracked in [#740](https://github.com/try-hola/hola/issues/740); see
also [#661](https://github.com/try-hola/hola/issues/661) and the
[threat model](security/threat-model.md).

## Result size

An app's JSON answer is relayed up to 2,097,152 bytes (2 MiB). A larger one reaches the client as
HTTP 500 with JSON-RPC error `-32603` "failed to send message"; a streamed (SSE) answer is not
bounded. A `tools/list` leaves out, without notice, an app whose answer is over the bound (#816).

## Not supported

- **Tailscale.** Tailscale ingress is experimental ([TAILSCALE_INGRESS.md](TAILSCALE_INGRESS.md))
  and exposing the MCP route through it is not supported. The route is reachable on the private
  source ranges or, by explicit opt-in, publicly.
- **Group-level OAuth bindings.** Per user only.
- **MCP administration through MCP.** The control plane (`/api/mcp/*`, `hola mcp …`, the web page)
  cannot be reached with an MCP credential, and no MCP tool changes Hola's settings.
- **Editing a client's configuration.** Hola prints a snippet and stops.
