Generated 2026-12-16T22:19:35.025Z — Authentik 2025.10.4, agentgateway v1.8.1 b22a72a024a29699b559ea8df2deb32c7bcb4ccf, MCP SDK 1.32.2. Counts: {"PASS":37}.

| Gate | Kind | Description | Result | ms |
|---|---|---|---|---|
| D1 | gate | Unauthenticated MCP request: 401 + RFC 9728 resource_metadata challenge, upstream untouched | **PASS** | 38 |
| D2 | gate | Protected resource metadata names the canonical resource and the Authentik issuer | **PASS** | 10 |
| D3 | gate | Authorization-server discovery of Authentik from the PRM issuer (RFC 8414 / OIDC) | **PASS** | 640 |
| D4 | finding | agentgateway `provider: authentik` + clientId mode: what it advertises (gateway-hosted registration) | **PASS** | 288 |
| AS1 | finding | RFC 8707 `resource` is accepted but ignored; aud is the client_id by default | **PASS** | 5698 |
| AS2 | gate | Audience binding: a provider scope mapping sets aud to the exact canonical MCP resource | **PASS** | 1050 |
| AS3 | finding | Native PKCE behaviour without a policy (baseline provider): PKCE optional, `plain` accepted | **PASS** | 2833 |
| AS4 | gate | PKCE S256 required: Authentik expression policy on the MCP application | **PASS** | 63555 |
| AS5 | gate | Exact redirect URI matching (strict mode, as Hola provisions) | **PASS** | 153700 |
| AS6 | gate | Application access policy: a user outside the allowed groups is refused at authorize | **PASS** | 35178 |
| AS7 | gate | Token format: RS256 + kid present in JWKS; access vs ID token claim differences | **PASS** | 289 |
| AS8 | gate | Group / profile claims in the access token (scope mapping on hola:mcp) | **PASS** | 1057 |
| AS9 | gate | Client registration: no DCR endpoint, no CIMD (URL client_id) in Authentik 2025.10.4 | **PASS** | 353 |
| GW1 | gate | Valid access token: initialize, tools/list, tools/call through agentgateway | **PASS** | 47 |
| GW2 | gate | ID token presented as bearer is rejected before any upstream contact | **PASS** | 1 |
| GW2b | finding | Same ID token on a route with mcpAuthentication only (no access-token rule): accepted, upstream contacted | **PASS** | 10 |
| GW9 | finding | Footgun: a route-level jwtAuth next to mcpAuthentication silently replaces it (anonymous initialize reaches the upstream) | **PASS** | 3 |
| GW3 | gate | Tokens minted for other Hola surfaces are rejected (dashboard, native-oidc app, plain MCP provider) | **PASS** | 3132 |
| GW4 | gate | Same issuer, wrong audience is rejected (global-issuer pair isolates the aud check) | **PASS** | 2128 |
| GW5 | gate | Signature/alg attacks rejected: alg=none, HS256 keyed with the RSA public key, foreign RSA key (same kid / new kid), tampered payload | **PASS** | 690 |
| GW6 | gate | Client credentials never reach the upstream; cookies stripped | **PASS** | 0 |
| GW7 | gate | Default-deny per-profile authorization (OAuth profile claim) | **PASS** | 21 |
| CB1 | gate | Native: OAuth and named X-API-Key tokens on one /mcp endpoint, no fall-through, per-profile default deny | **PASS** | 49 |
| CB2 | gate | Adapter (ext_authz): OAuth + X-API-Key on one route, ambiguous credentials refused, per-profile default deny | **PASS** | 165 |
| E2E1 | gate | MCP TypeScript SDK: discover -> pre-registered public client -> auth code + PKCE S256 via Authentik -> list/call through agentgateway (/mcp) | **PASS** | 6326 |
| E2E2 | gate | MCP TypeScript SDK end-to-end through the ext_authz adapter route (/mcp-a) | **PASS** | 6243 |
| E2E3 | finding | SDK without a pre-registered client (DCR) and with a CIMD URL: both impossible against Authentik | **PASS** | 694 |
| E2E4 | finding | SDK with NO client config against agentgateway provider mode (/mcp-ak): gateway mock-DCR hands out the static client_id | **PASS** | 6209 |
| GW8 | gate | Expiry: native validation honours exp with jsonwebtoken's default 60 s leeway; adapter rejects at exp | **PASS** | 71931 |
| RV1 | gate | Native X-API-Key revocation (config re-render + hot reload) on an existing session with a cached tools list | **PASS** | 4450 |
| RV2 | finding | Native OAuth: deleting the token in Authentik has NO effect on the self-contained JWT until it expires | **PASS** | 16482 |
| RV3 | gate | Adapter OAuth: Authentik token deletion denies the next request on an existing session (introspection, 2 s cache) | **PASS** | 3480 |
| RV4 | gate | Adapter X-API-Key revocation (token store update) on an existing session | **PASS** | 4208 |
| RV5 | finding | Removing the user from the MCP group vs deactivating the user: effect on an already-issued token | **PASS** | 39857 |
| FL1 | gate | Authentik down: adapter fails closed (503), native keeps accepting with cached JWKS, no anonymous access | **PASS** | 3807 |
| FL2 | gate | Gateway (re)started while Authentik/JWKS is unreachable: fails closed by refusing to start (whole gateway down, every route) | **PASS** | 4355 |
| FL3 | gate | Recovery: Authentik back -> both paths accept again; measured time | **PASS** | 11328 |

Expected vs observed for every gate: `evidence/results.json` (search for `"id": "<gate>"`).
