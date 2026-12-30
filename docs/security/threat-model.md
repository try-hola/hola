# Hola security model and threat model

This page explains what Hola protects, who it trusts, and where the limits are. It covers the
code on `main` as of 2026-12-15. That code is merged but untagged: the latest tagged stable
release is `cli-v0.10.0`. Every claim here cites the code, test or document that backs it. A
claim with no such evidence is marked **not verified**.

To report a vulnerability, see [SECURITY.md](../../SECURITY.md). The September 2026 review
findings, and whether they still hold, are in [september-findings.md](september-findings.md).

## Scope and assumptions

- **Deployment model:** one host, one operator, self-hosted. It is not multi-tenant
  ([HOLA_PRD.md](../HOLA_PRD.md) non-goals). Every person who has the admin key, or who is in
  the admin group, is fully trusted.
- **The host is trusted.** Hola runs as Docker containers on a host you control. Anyone with
  root on that host, or with access to its Docker daemon, controls Hola and every app on it.
- **Catalog apps are semi-trusted.** An app runs code you chose to install. Hola limits what
  an app can reach (see below), but an app with a consented elevated grant is as powerful as
  the grant says.

## Assets

| Asset | Where it lives | Why it matters |
|---|---|---|
| Docker engine control | `/var/run/docker.sock`, mounted into the `server` container (`packages/compose/docker-compose.yml`) | Control of the Docker engine is effectively **root on the host** ([OPERATIONS.md](../OPERATIONS.md#security-note)). |
| Admin API key | `HOLA_API_KEY` in `.env`, or generated into `/data/config/admin-api-key` (mode 0600) (`packages/server/src/services/auth/api-key-config.ts`) | Full control-plane access. |
| Browser sessions | `/data/config/sessions.json`, which stores SHA-256 hashes only (`packages/server/src/services/auth/session-store.ts`) | A session gives dashboard access until it expires or is revoked. |
| SSO (Authentik) secrets | `.env` (bootstrap token, Postgres password), Authentik's database | Identity for the dashboard and for every app that uses SSO. |
| App secrets and data | Per-app environment records and Docker volumes under the data root ([OPERATIONS.md](../OPERATIONS.md#data-layout)) | User data. |
| TLS keys | `traefik/acme/acme.json` | Impersonation of your domains. |
| DNS provider credentials (DNS-01) | `.env` | Can change your DNS records. |
| Registry and Tailscale credentials | Stored by the server (`hola registry-cred`, `hola tailscale login`) | Image pulls; tailnet access (Tailscale is **experimental**). |

## Trust boundaries and controls

| Boundary | Threat | Control | Evidence |
|---|---|---|---|
| Internet → Traefik | Unauthenticated access to the control plane | Admin key or SSO required in production. Public without a credential: health, readiness and metrics, `GET /api/system/health` and `/api/system/status`, and the sign-in endpoints (`/api/auth/config`, `login`, `logout`) | `isPublicEndpoint` in `packages/server/src/middleware/auth.ts`; [ARCHITECTURE.md](../ARCHITECTURE.md#authentication), [ADR 0001](../adr/0001-authentication.md) |
| Internet → Traefik dashboard | Disclosure of the routing configuration (F07) | Basic-auth credential (`TRAEFIK_DASHBOARD_PASSWORD`) | `packages/server/src/__tests__/routing/routing-service.test.ts`; [OPERATIONS.md](../OPERATIONS.md#the-traefik-dashboard-requires-a-credential) |
| App subdomain → dashboard (same site) | Cross-site request forgery using the operator's cookie (F04) | Cookie-authenticated mutations need a trusted `Origin`, `Sec-Fetch-Site` and `Content-Type`; the `__Host-` cookie is bound to the dashboard host | `packages/server/src/__tests__/auth/csrf-origin-guard.test.ts`; [OPERATIONS.md](../OPERATIONS.md#dashboard-session-security) |
| Browser → server | Stolen session cookie | The cookie holds an opaque random token, not the key. Idle expiry 12 h, absolute 30 days. Revocable from the dashboard's Sessions page. Ends when the admin key changes. Failed logins are throttled to 10 per client per 5 minutes, where the client is the connecting address and is never a header the browser writes | `packages/server/src/services/auth/session-store.ts`; [OPERATIONS.md](../OPERATIONS.md#dashboard-session-security) |
| Non-admin user → app secrets | Secret disclosure to read-only users (F03) | Secret values are withheld from non-admin principals | `packages/server/src/__tests__/auth/secret-read-authorization.test.ts` |
| App Compose → orchestrator | Reading platform credentials through Compose interpolation (F01) | Every app-directed `docker compose` call gets an allowlisted environment | `packages/server/src/__tests__/docker/compose-env.test.ts` |
| App Compose → host | Host mounts, privileged mode, host networking (F02) | Compose policy runs on the rendered configuration. `privileged` and other elevated settings are declared grants that need operator consent | `packages/server/src/__tests__/validation/compose-policy-f02.test.ts`; `packages/server/src/services/core/elevated-grants.ts` |
| App → other apps | Lateral movement over a shared network | Each app gets its own network; the reverse proxy is the only shared member (`HOLA_APP_NETWORK_ISOLATION=enforce` by default, `legacy` to roll back) | [ADR 0008](../adr/0008-app-network-isolation.md) (Accepted 2026-12-17); `packages/server/src/services/core/platform-attachments.ts` |
| App → another app's data | Cross-app data access (F06) | Only through capability contracts (`auth@1`, `backup@1`, `restore@1`, `push@1`, `container-logs@1`) with operator consent | [ADR 0004](../adr/0004-capability-contracts.md); `packages/server/src/__tests__/deployments/legacy-apps-data-grant.test.ts` |
| Log collector → Docker | Leaking host paths and environment through the Docker API (F08) | A read-only Docker proxy with an allowlist of fields | `packages/server/src/__tests__/lib/docker-proxy.test.ts` |
| Catalog → server | Tampered or substituted bundle (F05) | Registry allowlist per source. Signature verdict `verified`, `unsigned` or `unverifiable`. `required` blocks anything not verified. With `HOLA_SIGNATURE_POLICY` unset, official-catalog bundles are `required` and other sources `optional` (warn only); an explicit value applies to every source | `packages/server/src/__tests__/bundles/signature-verification.test.ts`; [OPERATIONS.md](../OPERATIONS.md#bundle-signature-verification) |
| Release → operator | Tampered CLI binary or compose bundle | `cli-install.sh` and `hola bootstrap` check `SHA256SUMS`, which has a keyless Sigstore signature. **No published release carries `SHA256SUMS` yet** ([#652](https://github.com/try-hola/hola/issues/652)): until one does, the installer refuses unless `HOLA_ALLOW_UNSIGNED=1`, and an install made that way is unverified. The from-source `install.sh` uses no signed artifact | [ARTIFACT_TRUST.md](../release/ARTIFACT_TRUST.md); `cli-install.sh` header; `install.sh` header |
| Laptop → host (SSH) | Secrets on the command line | `hola bootstrap` writes `.env` over stdin | [GETTING_STARTED.md](../GETTING_STARTED.md#2-install-the-cli-and-bootstrap-the-host) |
| MCP client → platform MCP endpoint (MCP aggregation is **not shipped**; off by default) | A client reaching tools it was not granted | Opt-in at three separate levels: the host gate and operator switch, a per-deployment consent, and a connection profile with an exact tool list. A hermetic adapter decides every request; the gateway only enforces its answer. Private exposure by default; public is an explicit, acknowledged opt-in that is refused in `none` auth mode | `packages/server/src/__tests__/mcp/`; [mcp-clients.md](../mcp-clients.md) |
| MCP data plane → control plane (not shipped) | A client using an MCP credential to change Hola's settings | The control plane (`/api/mcp/*`, `hola mcp …`, the web page) refuses data-plane credentials, and no MCP tool administers Hola, so the data plane cannot reach the control plane | `packages/server/src/__tests__/auth/mcp-token-not-control-plane.test.ts` (a `hola_mcp_` token as Bearer and as `X-API-Key`, and an MCP-provider JWT, are `401` on every `/api/mcp/*` route) |
| MCP token → logs and support bundles (not shipped) | Disclosure of an MCP token | A token is shown once, stored only as a verifier, and redacted by the `mcp-token` rule; the audit log and the support bundle's `mcp` section use closed field sets | `packages/server/src/__tests__/auth/mcp-secret-sweep.test.ts` |
| Server → data | Lying about backups and snapshots (F12, F15) | Unimplemented backup mutations are deleted. Snapshots prove their archive exists | `packages/server/src/__tests__/system/backup-mutation-routes.test.ts`; `packages/server/src/__tests__/deployments/snapshot-capture.test.ts` |

## Known residual risks

1. **The Docker socket is root.** A server compromise is a host compromise. This is by
   design and is not mitigated ([OPERATIONS.md](../OPERATIONS.md#security-note)).
2. **Signatures are not enforced by default.** `optional` gates exactly like `none` while
   bundles are unsigned. Catalog signing is tracked in [#527](https://github.com/try-hola/hola/issues/527).
3. **Consented privilege is real privilege.** A `privileged` app, or one with a host-mount
   grant, can take over the host once you consent.
4. **Same-origin script defeats the CSRF guard.** An XSS on the dashboard origin is not
   mitigated by origin checks.
5. **Shared credentials.** The Traefik dashboard password and the admin API key are single,
   shared credentials. They are not per-person identities.
6. **Network isolation has not been validated on a real host.** ADR 0008 was ratified on
   2026-12-17; its Docker-backed tests have run on a developer host, and a real-host run
   is outstanding.
7. **Tailscale ingress is experimental.** It has not been verified on a real tailnet
   ([TAILSCALE_INGRESS.md](../TAILSCALE_INGRESS.md), [ADR 0007](../adr/0007-private-tailscale-ingress.md)).
8. **Real-host verification is missing for this candidate.** Every control above is backed
   by hermetic tests. None has been re-run on a real host against the current code; see
   [september-findings.md](september-findings.md).
9. **No signed release exists yet.** The verification above applies from the first release
   that contains spec 013 ([#652](https://github.com/try-hola/hola/issues/652)). Every release published so far is unsigned.
10. **MCP aggregation is not shipped, and its model has limits.** The following describe the
   unshipped design so an early tester knows what they would be accepting.
   - *Consent, grant and switch are three different acts.* The host gate turns the endpoint on
     (the operator switch can turn it off again, and with none recorded it stays on); a
     per-deployment consent lets an app's endpoint take part; a profile grant decides which tools a
     credential may call. Each is needed and none implies another.
   - *Hola cannot narrow an app's own credential.* For an endpoint that authenticates with a
     bearer secret, every call through any granted profile uses that app's credential, so what the
     app lets that credential do is outside Hola's control. The consent dialog says so.
   - *Tool-name narrowing is Hola's; the app's behaviour is not.* A profile's exact tool list is
     enforced by Hola, but a tool an app offers is as safe as the app makes it.
   - *An upstream's `401` status and body can reach the client* ([#744](https://github.com/try-hola/hola/issues/744)).
     The route strips the `www-authenticate` and `location` headers and does not follow redirects,
     but the pinned gateway relays the status and body of a failed upstream response.
   - *The handshake reaches every target a profile may see*, including targets whose tools a
     later rule denies ([mcp-clients.md](../mcp-clients.md#what-a-client-may-see-handshake-fan-out)).
   - *Tailscale exposure of the MCP route is not supported.* Tailscale ingress is experimental.
   - *The network path is wider than the endpoint.* The gateway joins an app's network, so its
     network identity can reach other services there; only its configuration confines it to the
     consented endpoint ([#661](https://github.com/try-hola/hola/issues/661),
     [#740](https://github.com/try-hola/hola/issues/740)). Apps still cannot reach each other or the
     gateway's admin port. On a real host (2026-12-30), the checks from an app's network passed: the
     gateway's admin port, the token adapter, the control plane and another app were unreachable,
     and a caller on the app's network was refused even with a valid credential. Those checks
     probed the token adapter and the control plane by name only; probing them by address is still
     to run.
   - *Token deletion uses an administrator credential.* Deleting a user's OAuth access and refresh
     tokens (`/api/v3/oauth2/access_tokens/`, `…/refresh_tokens/`) uses
     `HOLA_AUTHENTIK_BOOTSTRAP_TOKEN` ([#747](https://github.com/try-hola/hola/issues/747)).
     Authorization does not depend on the deletion.
   - *Concurrency is bounded per route, not per caller.* `HOLA_MCP_MAX_IN_FLIGHT` (default 64) caps
     requests in progress, so one credential can use the whole allowance.
   - *An all-tools grant includes tools an app adds later.* It is an explicit, acknowledged choice
     with a risk notice, and a review lists the added tools.

## Out of scope

Multi-tenant isolation; hostile host administrators; physical access to the host; the
security of the apps themselves (each app's own code and upstream images); denial of service
against a single home host.
