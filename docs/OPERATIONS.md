# Hola Operations Guide

How to install, operate, and recover a single-host Hola deployment. For the
system design see [ARCHITECTURE.md](ARCHITECTURE.md); for authentication see
[adr/0001-authentication.md](adr/0001-authentication.md).

> Status legend: **Implemented** · **Optional** · **Roadmap**.

## Install

New to Hola? Follow [Getting started](GETTING_STARTED.md) — requirements (RAM,
disk, ports), install, DNS/TLS including LAN-only hosts, first app.

Prerequisites: a host with **Docker** and the **Docker Compose v2** plugin, with
DNS pointing your domains at the host, and the RAM and disk listed in
[Getting started → Requirements](GETTING_STARTED.md#1-requirements). The
one-line installer below also needs **git**; `hola bootstrap` does not (it
downloads a release bundle with `curl` and `tar`).

### One-line install (recommended)

```bash
curl -fsSL https://raw.githubusercontent.com/try-hola/hola/main/install.sh | sh
```

> This is the **from-source** path: it builds the `main` branch on the host, and no signed
> release artifact covers it. For a verified, version-pinned install, use `hola bootstrap`
> ([Getting started](GETTING_STARTED.md)). *(Note added 2026-12-15, spec 018.)*

This clones Hola (to `$HOLA_HOME`, default `/opt/hola` — created with `sudo` +
`chown` to your user when needed), prompts for the domain settings (or reads
`HOLA_DOMAIN` / `HOLA_BASE_DOMAIN` / `LETSENCRYPT_EMAIL` from the environment),
builds and starts the production stack, and prints the admin API key. Re-running
upgrades an existing install.

### Manual install

The production stack lives in `packages/compose`; its
[README](../packages/compose/README.md) is the authoritative, step-by-step
reference (prerequisites, TLS, upgrade, troubleshooting).

```bash
cd packages/compose
cp .env.example .env          # set HOLA_DOMAIN, HOLA_BASE_DOMAIN, LETSENCRYPT_EMAIL, ...
./scripts/install.sh          # builds + runs the production stack
```

Or use the guided CLI, which validates the config up front and (optionally) installs on a
remote host over SSH — `hola init` to generate a `.env`, or `hola bootstrap --host user@vm`
for the full remote install. See the [compose README](../packages/compose/README.md#guided-recommended--the-hola-cli).

### Authenticate

Auth is **on by default in production**. If you did not set `HOLA_API_KEY` in
`.env`, the server generates one on first boot and writes it into the data
volume:

```bash
docker compose exec server cat /data/config/admin-api-key
```

Send it as `Authorization: Bearer <key>` (or `X-API-Key: <key>`); for the CLI/SDK
set `HOLA_TOKEN`. Development and test run with auth disabled. See ADR 0001.

#### Dashboard sign-in

The web dashboard reads `GET /api/auth/config` (unauthenticated) at load to pick a
login flow:

- **SSO (default).** With `HOLA_AUTH_MODE=authentik` (what `hola init` always sets),
  the server self-provisions
  a public OIDC client for the dashboard at startup (registered at
  `https://<HOLA_DOMAIN>/auth/callback`) and the login screen shows **Sign in with
  SSO** — an Authorization Code + PKCE flow against Authentik. The browser sends the
  resulting access-token JWT as a Bearer header; the server validates it against
  Authentik's JWKS. Set `HOLA_OIDC_ISSUER` + `HOLA_OIDC_CLIENT_ID` to point at an
  external IdP instead, and `HOLA_OIDC_ADMIN_GROUP` to restrict write access to a
  group.
- **Admin-key fallback.** Without OIDC, the login screen accepts the admin API key;
  the server validates it and sets an `HttpOnly`, `Secure`, `__Host-`-prefixed
  session cookie, so the key is never stored in the browser.

When `HOLA_USE_AUTH=false` (dev/test) the dashboard loads with no login.

Only an answer from the server picks the login flow. If the browser can't read
`/api/auth/config`, the login screen shows a retry state with a **Retry now** button
instead of either form: **Can't reach Hola, retrying…** for no connection, a timeout
or a `5xx`, and **Hola sent an unexpected response, retrying…** for any other answer
that isn't the server's config, such as a proxy error page. It retries on its own,
starting after one second and doubling up to every 30 seconds, and continues to sign
in once the server answers. It never falls back to the admin-key form.

#### Dashboard session security

Hola puts every installed app on a subdomain of one domain — the dashboard at
`HOLA_DOMAIN`, apps at `<app>.<HOLA_BASE_DOMAIN>`. Those are *same-site* even
when they are different origins, so `SameSite=Strict` on its own would let a page
served by an installed app send the operator's session cookie to the API. Two
rules close that (F04), and both are on unconditionally:

- **A cookie-authenticated request that changes state must come from the
  dashboard.** Its `Origin` must name a trusted dashboard host and its
  `Sec-Fetch-Site`, when the browser sends one, must say `same-origin`. A
  mutation carrying the session cookie with no `Origin` at all is refused
  (`403 MISSING_ORIGIN`), and one from another origin is refused
  (`403 CROSS_ORIGIN_MUTATION`). Its `Content-Type` must be `application/json`
  (or `multipart/form-data` for a draft file upload), else `415`.
- **The session cookie belongs to the dashboard host alone.** The `__Host-`
  prefix means a browser accepts it only for exactly that host, so a compromised
  app on a sibling subdomain cannot set or replace it.

**Nothing to configure for the normal install.** The origin a browser request was
addressed to is always trusted, so the rule works with no settings; `HOLA_DOMAIN`
pins it to a named host as well. Set `HOLA_TRUSTED_ORIGINS` (comma-separated
origins or bare hosts) only if you open the dashboard at an additional name, or
front it with a proxy that rewrites the `Host` header.

**This never applies to the CLI, the SDK, or a catalog app's contract calls.**
They authenticate with `Authorization: Bearer <key>` or `X-API-Key: <key>`, which
a web page cannot attach to a cross-origin request, so they are not forgeable and
send no `Origin`. If you script the API yourself, send the key as a header — a
copied browser cookie jar is not a supported way to drive mutations and will be
refused.

Upgrading to a build with this change **logs existing cookie sessions out once**
(the cookie's name changed); sign in again with the admin key.

**Admin-key sign-in is throttled per client:** ten failures within five minutes
answer `429` with a `Retry-After` until the window slides. The client is the
address Traefik accepted the connection from — never a value the browser writes.
The server reads `X-Forwarded-For` only when the request reached it through a
platform proxy (`hola-web`, `hola-web-dev` or `traefik`, re-resolved through
Docker DNS), and then from the right, skipping those proxies; anything that calls
`hola-server:3001` directly is counted as itself. `HOLA_TRUSTED_PROXIES`
(hostnames or IPs, comma-separated) replaces that list; it is only needed if you
put the dashboard behind a differently named proxy inside the stack.

### What a non-admin dashboard user can see

A user who authenticates through SSO but is **not** in `HOLA_OIDC_ADMIN_GROUP`
gets a read-only capability set (`read:system`, `read:deployments`, `read:logs`,
`read:backups`, `read:catalog`). They can browse every installed app, its
configuration and its logs, but they cannot install, change or remove anything.

**Secret values are withheld from them.** Reading an app's configuration and
reading its credentials are separate grants: the second is `read:secrets`, which
only an admin (`*`) holds. So a read-only user sees *which* variables an app is
configured with — key, label, type, and that the variable is a secret — while
each secret's value comes back empty and flagged as hidden. The dashboard
renders those as `•••••••• hidden` with no reveal control, and `hola config`
shows `***`. The same policy covers drafts (reads, and the responses to
creating, editing and finalizing one) and the host-wide `systemEnv` in Settings.

An admin's own reads are unchanged, and nothing about editing changes: a form
saved with a hidden value still in place keeps the stored secret rather than
blanking it, so an operator never has to re-enter a password to change something
next to it.

Note that `HOLA_OIDC_ADMIN_GROUP` is fail-closed — with no admin group
configured, **every** authenticated user is read-only. Set it to `*` to make
every authenticated user an admin, which makes your IdP's application-access
policy the only gate.

## Deploy an app

The web dashboard browses a remote **catalog** of installable apps, set via
`HOLA_CATALOG_URL` in `.env` (a fresh install defaults to the official
`try-hola/apps` catalog; blank it to disable, or point it at your own
`catalog.json`). With it set, `GET /api/catalog/apps` lists the apps and the web
catalog renders them. See the catalog notes in the compose
[README](../packages/compose/README.md#app-catalog).

#### Pulling bundles from a non-default registry

Each version in a catalog points at an OCI package (the loose-layer
`compose.yaml` + `manifest.json` bundle) in a registry. The server only pulls
from a registry the operator has consented to, matching against the
`HOLA_REGISTRY_ALLOWLIST` baseline (default `ghcr.io/try-hola/*`). This is a
typo-squat guard, not auth — a `ghcr.io.evil.com` ref can't slip past a
`ghcr.io/*` consent (glob-prefix anchored, not substring).

For a **private** package in another namespace, register a credential (the
credential's registry extends the allowlist automatically):

```bash
hola registry-cred add --registry ghcr.io/myorg --username <user> --token <PAT> --id myorg-ghcr
hola install <appId> --registry-cred myorg-ghcr
```

##### A private runtime image in a catalog app

The bundle (`compose.yaml` + `manifest.json`) and the container images it names
are separate pulls, and can live in different namespaces or have different
visibility — e.g. a public bundle in `ghcr.io/myorg/hola-*` whose compose
references a private image in `ghcr.io/otherorg/*`. The bundle is pulled with the
catalog source's own `auth` (if any); the **image** is pulled with the credential
named at install:

```bash
hola registry-cred add --registry ghcr.io/myorg --username <user> --token <PAT> --id myorg-ghcr
hola install <appId> --source myorg --registry-cred myorg-ghcr
```

The dashboard equivalent is `?cred=<id>` on the install wizard URL
(`/install/<appId>?source=myorg&cred=myorg-ghcr`). The credential is validated
when the draft is created, so an unknown id fails immediately
(`Unknown registry credential: <id>`) rather than at the image pull, and it is
recorded on the release: **an upgrade carries it forward** onto the new release,
and a rollback re-uses the one the target release recorded.

The registry credential authenticates by registry **host** (`ghcr.io`), not by
path, so one credential covers every namespace on that host the token can read.
Use a classic PAT with only `read:packages` — GHCR does not accept fine-grained
tokens — and, if the organization enforces SAML SSO, authorize the token for it.

For a **public** package in a first-party namespace (no token needed), either
extend the baseline allowlist in the host `.env`:

```bash
HOLA_REGISTRY_ALLOWLIST=ghcr.io/try-hola/*,ghcr.io/myorg/*
```

or declare the consent per catalog source at `source add` time (the source's
`allowRegistries` is honored on every pull sourced from it):

```bash
hola source add myorg --url https://raw.githubusercontent.com/myorg/hola-apps/main/catalog.json \
  --allow-registry ghcr.io/myorg/*
hola refresh    # web UI refresh button hits the same force-refresh endpoint
hola install <appId>
```

#### Bundle signature verification

**Where things stand.** Since spec 013 the official `try-hola/apps` catalog signs every
bundle it publishes (keyless Sigstore, from its `build-and-publish` workflow), and the
server carries the **official trust root built in** for Hola's own catalog source. Until
the catalog's first signed publish and backfill (see
[`docs/release/ARTIFACT_TRUST.md`](release/ARTIFACT_TRUST.md#release-order-first-signed-catalog-and-compatible-server)),
existing bundles carry no signature and report **`unsigned`** — honestly, and without
blocking under the default policy. What the allowlist above gives you on its own is a
typo-squat guard plus registry TLS and GHCR's own integrity, not publisher
authentication. (The catalog-source badge in Settings reads **first-party** for Hola's own
catalog: the underlying value is the word `verified`, but it is a provenance label with no
bearing on signatures. The source's Settings entry states its signature trust root
separately.)

**Which trust root applies** depends on where the bundle came from, and the verdict
records it (`official`, `operator` or `none`):

| Source | Trust root |
| --- | --- |
| Hola's own catalog (`hola`, refs under `ghcr.io/try-hola/`) | **Built in** (`official`): a stable version must be signed by `https://github.com/try-hola/apps/.github/workflows/build-and-publish.yml@refs/heads/main`; a pre-release version may also come from a same-repo pull request (an anchored pattern, never accepted for a stable version). Issuer `https://token.actions.githubusercontent.com`. Operator settings cannot replace or weaken it. |
| A custom catalog source, or `hola install <ociRef>` | Only what you configure with `HOLA_SIGNATURE_TRUST_*` (`operator`). Without it: **no** trust root (`none`), so the verdict is `unverifiable`. |

`HOLA_SIGNATURE_POLICY` decides what the host does with the verdict. Each value means:

| Value | What happens | Blocks an install? |
| --- | --- | --- |
| `none` | No verification is attempted and nothing is claimed. | No |
| `optional` | Verification is attempted; the verdict is logged, with a **warning** whenever a bundle is not verified. | No |
| `required` | Only a `verified` verdict may install. `unsigned` and `unverifiable` both fail the pull — on a warm cache as well as a fresh one. | Yes |

**The policy is resolved per source.** Left unset (the default, and what a new
install writes), it is `required` for Hola's own catalog and `optional` for
everything else. Set it, and the value you set applies to **every** source:

| `HOLA_SIGNATURE_POLICY` | Hola's own catalog (`hola`, refs under `ghcr.io/try-hola/`) | Custom source or `hola install <ociRef>` |
| --- | --- | --- |
| unset or blank *(default)* | `required` | `optional` |
| `none` / `optional` / `required` | that value | that value |
| anything else (a typo) | `required` | `required` |

The official default is `required` because the official catalog is signed (the
apps signing backfill is observed: `docs/release/artifact-trust.json`) and its
trust root is built in, so the whole check works with no configuration. Custom
sources stay `optional` because they have no trust root until you configure one.
Be clear-eyed about `optional`: over bundles that carry no signature it **gates
exactly like `none`**. The only difference is that you are told.

Every verdict records the **effective** policy and whether it came from the
default or from your setting (`policySource: default | operator`), and the
dashboard, `hola show` and the Settings → Catalog Sources entry say which.

**Overriding the official default.** A host that cannot reach Sigstore (keyless
verification needs its TUF and Rekor services) reads every official bundle as
`unverifiable`, and the default refuses them. To install anyway, set
`HOLA_SIGNATURE_POLICY=optional` in the stack's `.env` and run
`docker compose up -d server` in the install directory (a plain `docker restart`
does not re-read `.env`). That is a host-wide choice: it applies to every
source. The refusal message names this override.

**Upgrading.** Before this default, the Compose stack did not pass
`HOLA_SIGNATURE_POLICY` to the server at all, so every existing install ran as
`optional`, whatever its `.env` said. An upgraded host therefore starts
requiring a verified signature for official-catalog bundles with no change to
its `.env`. An official version that carries no signature (on 2026-12-20:
`remo` `0.11.0-beta.1` and `0.11.0-beta.2`) is refused from then on;
already-installed apps keep running. To keep the old behaviour, set
`HOLA_SIGNATURE_POLICY=optional`.

A verdict is one of three things, because a boolean cannot say "nothing was
checked" — and that conflation was the bug:

- **`verified`** — a signature over *this manifest digest* matched the trust
  root you configured. Verification is always pinned to `<repo>@sha256:...`,
  never to a tag; a mutable tag is not a verifiable identity.
- **`unsigned`** — a determinate negative: the registry holds no signature over
  this digest that your trust root accepts. (Both "no signature at all" and "a
  signature we do not trust" land here; the log message distinguishes them.)
- **`unverifiable`** — unknown: no trust root configured, no digest resolvable,
  cosign missing, registry unreachable. Never treated as success.

**Configuring a trust root for custom sources.** There is deliberately no default for
anything but Hola's own catalog: a built-in key or identity for an arbitrary publisher
would look like verification while proving nothing about who signed. Set **either**
key-based **or** keyless trust, never both:

```bash
# key-based
HOLA_SIGNATURE_TRUST_KEY=/etc/hola/cosign.pub

# keyless (Sigstore); an identity with no issuer is not a trust root, so both
# are required. Use the exact identity...
HOLA_SIGNATURE_TRUST_IDENTITY=https://github.com/acme/catalog/.github/workflows/publish.yml@refs/heads/main
HOLA_SIGNATURE_TRUST_ISSUER=https://token.actions.githubusercontent.com
# ...or, instead of the exact identity, an ANCHORED pattern (must start with ^ and end
# with $, with any | inside a group, since ^a|b$ anchors each side at one end only;
# setting both IDENTITY and IDENTITY_REGEXP is a configuration error):
# HOLA_SIGNATURE_TRUST_IDENTITY_REGEXP=^https://github\.com/acme/catalog/\.github/workflows/publish\.yml@refs/heads/main$
```

**Seeing the verdict.** The verdict is recorded on the release when an app is installed or
updated, so it follows rollbacks: the deployment detail API (`signature`), the dashboard's
deployment page (a badge: **Signature verified**, **Not signed by a trusted identity**, or
**Signature not checked** for `unverifiable`, shown neutrally because it means "unknown",
never "tampered"), and the CLI (`hola show <id>`, and the TRUST column of
`hola deployments`: `verified` / `unsigned` / `unchecked`, with `*` for a trust change). Each records which trust
root produced it, whether it came from the cached verdict, and is marked **trust changed
since recorded** when the trust root in force now differs from the one that produced it.
Releases installed before this version read `not-recorded` (**Signature not recorded**).

A bundle is pulled by digest: the server resolves the catalog's tag once, pulls
`<repository>@sha256:…`, and verifies that same digest. Verification provenance is
kept in a server-owned store in the bundle cache (`cache/bundles/@verification/`),
outside every bundle directory: the digest each cached bundle was pulled at, and
the verified signature and attestation results keyed by digest and trust
fingerprint. Only a `verified` decision is ever persisted, and it is reused only
while **both** the bundle's digest and the trust material's fingerprint are
unchanged — so re-pointing `HOLA_SIGNATURE_TRUST_*`, rotating the key file in
place, or a same-tag republish all force re-evaluation. A negative verdict is
never persisted, so it can never go stale into a false refusal. Earlier versions
kept these records as dot-files inside each bundle directory; they are ignored
and removed, so a cached bundle from an earlier version is pulled and verified
again the first time the registry answers. A bundle that itself contains one of
those file names (`.oras-digest`, `.signature-verdict.json`,
`.supply-chain-verdict.json`) is refused with `INVALID_BUNDLE_LAYOUT`.

**SBOM and scan attestations.** The same policy covers the attestations official bundles
carry about their images: under `required`, an official bundle published after attestations
began must have both verified, or the install fails with
`SUPPLY_CHAIN_VERIFICATION_FAILED`. Older official bundles (a fixed, shipped list) and
custom sources are not refused for lacking them. `hola app inspect <appId>` shows a catalog
version's verdicts, images and attested advisory counts before installing; `hola show <id>`
shows the installed release's; `hola app sbom <deploymentId> --image <ref> --platform
linux/amd64` writes a verified SBOM. See
[Catalog supply-chain attestations](release/ARTIFACT_TRUST.md#catalog-supply-chain-attestations).

**What `required` costs you.** It needs a signed bundle, a trust root that covers the
bundle's source, and cosign — which the server image now ships (v3.1.6, the version CI
signs with, checksum-verified at build time). For Hola's own catalog all three are in
place, which is why it is the default there; for a custom source you also configure the
trust root. Without them `required` stops new installs with an error naming the missing piece;
already-installed apps keep running and stay manageable. That is the intended fail-closed
behaviour, not a bug. The server does **not** refuse to start on it: the setting only
affects bundle pulls, and taking the host down would also remove
start/stop/logs/backup for apps you already run. An unsatisfiable configuration is instead
logged at `error` on startup, reported by the bundle service's health check, and repeated
in every install it blocks. Keyless verification needs to reach Sigstore (TUF and Rekor);
offline, the verdict is `unverifiable`.

An unrecognised `HOLA_SIGNATURE_POLICY` value (a typo like `requird`) resolves
to **`required` for every source**, not to the default — it used to be cast blindly and behave as
`optional`, so a typo silently downgraded the host. Refusing installs is
recoverable; quietly not verifying is not.

You don't have to know the glob up front. Adding a source in the dashboard reads
the catalog first and lists the registries its apps actually publish from, with
a tick box per registry — grant them there and the source works from its first
install. `hola source add` without `--allow-registry` prints the same finding as
a note, including the `source update` line that grants it.

The install-by-ref escape hatch (`hola install <ociRef>`) has no source, so it
still needs either `--registry-cred` or the baseline allowlist to cover the ref.

##### Fixing `REF_NOT_ALLOWED` after the fact

A source added *without* `allowRegistries` fails every install from it with a 403:

```
REF_NOT_ALLOWED: ghcr.io/myorg/hola-cms:0.1.13 is not covered by the registry
allowlist (ghcr.io/try-hola/*).
```

The source doesn't need recreating — patch it in place:

```bash
hola source update myorg --allow-registry ghcr.io/myorg/*
```

`source update` is a patch: an omitted flag leaves that field alone,
`--allow-registry` replaces the stored glob list, and `--clear-allow-registry`
empties it back to the baseline. In the dashboard the same fix is offered on the
failure itself ("Allow `ghcr.io/myorg/*` for …", which grants it and retries the
install), or by editing the source under **Settings → Catalog Sources**.

Prefer the narrowest glob that covers the package — `ghcr.io/myorg/*`, not
`ghcr.io/*` — so consenting to one publisher doesn't consent to every other
namespace on that registry.

Through the web dashboard (or the SDK/CLI against the API), an app moves through:

```
catalog → draft → configure → validate → preflight → finalize →
deployment create → job (Compose up) → running → routed via Traefik
```

The deployment becomes reachable at `<app>.<HOLA_BASE_DOMAIN>` once its Traefik
router is emitted. Lifecycle actions — **start / stop / restart / delete** and
**rollback** — run as jobs; their state is reflected consistently across the
deployment's list, detail, and history views. See the
[deployment lifecycle](ARCHITECTURE.md#deployment-lifecycle) for the full path.

### One operation at a time, per app

Lifecycle work for a single deployment is **serialized**: only one job for a
given app runs at a time, and work for other apps continues in parallel. Two
consequences you will see:

- **`start`, `stop` and `restart` queue.** Asking for a stop while an upgrade is
  still running is accepted; it runs when the upgrade finishes.
- **Upgrade, rollback and uninstall are refused while something is running**,
  with `409 DEPLOYMENT_BUSY`. Each of those is a decision made about a specific
  release or a specific set of data, and the job in flight is about to change
  both — so they tell you rather than silently re-aim themselves. Wait for the
  running job (the detail page's history shows it), or cancel it, then retry.

### Uninstall can now refuse — and how to force it

Uninstall **stops the app first and checks that the stop succeeded**. If Docker
cannot stop the containers, nothing is removed: not the data root, not the
record, not the auth objects. Previously the failure was logged and the removal
continued, which could delete a running database's files out from under it.

You will see a message naming the cause and the deployment survives, so you can
fix the container and retry. When a container is genuinely wedged and cannot be
stopped at all, use the explicit force path:

```bash
hola uninstall <deployment-id> --force
```

(Dashboard: the removal dialog offers **Force remove** after a stop failure. API:
`DELETE /api/deployments/:id?force=true`.)

Forcing removes the data, auth and record **regardless**, and can leave
containers running that Hola no longer knows about — check `docker ps` afterwards
and clean up by hand. It is not a retry of a normal uninstall; use it only when
you have seen the refusal and understand why.

### Single sign-on (SSO)

SSO is the default. `HOLA_AUTH_MODE=authentik` deploys **Authentik** (2026.11.1:
the server, its worker and the LDAP outpost, one of the two release lines upstream
supports with security fixes) alongside the stack and has Hola auto-provision each catalog app's auth on install (OIDC today);
`hola init` always sets it and `install.sh` generates the bootstrap secrets and
activates the `authentik` compose profile. Authentik needs ~2 GB RAM + Postgres,
which is why a host with SSO needs at least 3 GiB of RAM (6 GiB recommended).
Setting `HOLA_AUTH_MODE=none` by hand opts out (apps deploy without auth wiring) —
an advanced/dev escape hatch, not offered by the installer. See the SSO notes in the
compose [README](../packages/compose/README.md#authentication--sso).

#### What SSO covers

Hola wires each catalog app into Authentik according to what the app supports
(its manifest's `auth` block). Users sign in once, at Authentik:

| App integration | How sign-in works | Notes |
| --- | --- | --- |
| `native-oidc` | The app is an OIDC client of Authentik; Hola provisions the client on install | Users and groups come from Authentik; the app keeps its own per-user data |
| `forward-auth` | Traefik asks Authentik before every request reaches the app | For apps without SSO of their own; `allowedGroups` restricts who gets in |
| `native-ldap` | The app binds to Authentik's LDAP outpost (`authentik-ldap:3389`, internal only) | Same usernames and passwords as the dashboard |
| `none` | The app is published with its own login only | Hola shows this on the app's page |

The Hola dashboard itself is an OIDC client of the same Authentik.

#### Recovering access

- **Lost the admin password / never set it:** run `hola credentials --host
  <user@host>` again; it prints a fresh one-time password-setup link (it waits up
  to `--wait` minutes for the server to mint one and says how to resume if it
  times out).
- **Sign-in loops back to the login screen or says the server did not accept
  it:** the server cannot verify Authentik's tokens — usually an untrusted
  certificate on a LAN-only host. Run `hola doctor`; the `auth-oidc-discovery`
  check names the URL that failed. See
  [LAN-only TLS](GETTING_STARTED.md#lan-only-without-a-public-ip-or-port-forwarding).
- **Authentik is down:** the CLI keeps working with the admin API key (`hola
  credentials` saves it under `~/.config/hola/`), so you can still inspect and
  manage apps; `hola doctor` reports Authentik's health and the containers to
  look at.

#### When Authentik is slow or restarting

An upgrade restarts Authentik next to the server, and the server queues work at
start (the network-isolation restarts, restarts of unhealthy apps, jobs a restart
interrupted). Two settings decide how that work treats an Authentik that is not
answering yet:

| Setting | Default | What it bounds |
| --- | --- | --- |
| `HOLA_AUTHENTIK_READY_TIMEOUT_MS` | `300000` (5 minutes) | How long a start, restart or deploy of an app with SSO waits for Authentik to answer before it runs. |
| `HOLA_AUTHENTIK_FETCH_TIMEOUT_MS` | `5000` | One attempt of one Authentik API call. |
| `HOLA_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS` | `60000` | One attempt of a permission write: the call that assigns permissions to one of Hola's roles. |

- **Waiting for Authentik.** Before it touches anything, a lifecycle job of an app
  with SSO waits for Authentik's readiness check to answer. The app's log says
  `Waiting for SSO (Authentik) to answer…`, and the deployment carries a
  `waitingOn` entry that says why. Apps without SSO, and `HOLA_AUTH_MODE=none`,
  never wait.
- **Where you see it.** While the entry is set, the dashboard shows an amber
  **Waiting for SSO** badge next to the app's status on the Deployments list and on
  its tile on the Apps page (hover it for Hola's message and when the wait began),
  and the deployment's page shows a notice with the message and how long it has
  been waiting. `hola deployments` prints a `waiting for SSO since …: <message>`
  line under the app's row, and `hola show <deploymentId>` prints a `Waiting:`
  line; with `--json`, both pass the `waitingOn` field through. It is a pause, not
  a failure: the status usually stays `installing`, and the indicator goes away
  when the job runs or ends.
- **Past the bound.** A restart Hola queued for a running app (and a profile change)
  stays queued and is retried every minute, and the app keeps running its current
  containers. Any other action, such as an operator's start, fails with an error
  that names Authentik and `HOLA_AUTHENTIK_READY_TIMEOUT_MS`, and changes no
  container. Start it again once Authentik is up.
- **Slow answers.** An Authentik call that only reads, or only sets a value, is
  retried up to three more times with backoff (1, 2, then 4 seconds) when it times
  out or Authentik answers 429, 502, 503 or 504. A call that creates something is
  never repeated, because a create that timed out may still have been applied. An
  error after the last attempt names the call and `HOLA_AUTHENTIK_FETCH_TIMEOUT_MS`.
- **Permission writes.** Authentik applies a permission assignment one permission at a
  time, so it can take several seconds; it has its own bound,
  `HOLA_AUTHENTIK_PERMISSION_WRITE_TIMEOUT_MS`. Hola reads what the role already holds and
  writes only what is missing, so a start after the first makes no such write. A write
  that runs past its bound is not repeated, because Authentik is likely still applying it;
  the error names the call and the setting. A 429, 502, 503 or 504 answer is retried as
  above.
  Several forward-auth apps starting at once no longer overwrite each other's entry
  on Authentik's embedded outpost.

Set any of these in `.env` and run `docker compose up -d server` to apply it.

#### Upgrade note: Hola may add permissions to its own Authentik provisioner account

**Behaviour change.** Installing a forward-auth app whose manifest sets
`forwardAuth.allowedGroups` needs the provisioner's Authentik account to hold
`authentik_policies.view_policybinding`, `add_policybinding` and `delete_policybinding`.
Earlier releases did not grant them, so such installs failed with `failed to apply
forward-auth group restriction` (a 403 from Authentik); apps without `allowedGroups`
were never affected. From this release, **on start Hola may give its permission set
(now including those three) to Hola's own `hola-provisioner` account** when a
`HOLA_AUTHENTIK_BOOTSTRAP_TOKEN` is present. It **never changes any other account**
unless you opt in with `HOLA_AUTHENTIK_RECONCILE_PINNED=1`, and it never removes a
permission.

**How the permissions are held.** Hola grants them through a role, not to the account
directly: the role `hola-provisioner` holds the set, the group `hola-provisioner` carries
the role, and the account is a member of the group. Authentik 2025.12 removed direct
grants to users; a role reached through a group works on 2025.10 and on later releases.
On every start Hola, with the bootstrap token, finds or creates the role and the group,
reads the role's permissions and assigns only the ones it lacks (none, once it holds the
set), and adds the account to the group if it is not a member. The account itself can no longer grant any permission.

LDAP bind accounts search the directory the same way: the group `hola-ldap-bind`
carries the role `hola-ldap-search`, which holds
`authentik_providers_ldap.search_full_directory`. Hola ensures both at start and adds
every new bind account to the group. If a bind account cannot be added, the app's
deploy fails with an error that names the group. Earlier releases only logged a warning
and left the account without search.

On an install made by an earlier release, the accounts also keep the permissions that
release assigned to them directly. After the upgrade to Authentik 2025.12, Authentik
holds those in a role named `ak-migrated-role--user-<pk>`. Hola leaves those alone;
deleting them once the accounts are in the groups above is safe but not needed.

| Setup | What you do |
| --- | --- |
| Default (no `HOLA_AUTHENTIK_API_TOKEN`) | Nothing. Hola keeps `hola-provisioner` in the `hola-provisioner` group on every start. |
| Pinned token owned by `hola-provisioner`, bootstrap token set (the compose stack passes both) | Nothing. Hola finds the token's account and adds it to the group. |
| Pinned token owned by a superuser | Nothing. A superuser already holds every permission. |
| Pinned token owned by any other account, bootstrap token set | Grant the three permissions by hand (below), **or** set `HOLA_AUTHENTIK_RECONCILE_PINNED=1` and restart to let Hola add that account to the `hola-provisioner` group, which gives it the whole permission set. That set includes `change_user`, `reset_user_password` and `add_user_to_group`, and Hola does not take the account out of the group. |
| Pinned token, no bootstrap token | Grant the permissions by hand. Hola cannot grant anything to itself. This also applies to the LDAP search group: create `hola-ldap-bind` carrying a role that holds `authentik_providers_ldap.search_full_directory`, or LDAP apps fail to deploy. |

By hand: in Authentik, give the account a role that holds the permissions. Under
Directory > Roles, open or create a role and assign it the global permissions for the model
"policy binding": view, add, delete. Then, under Directory > Groups, add the token's account
to a group that carries that role (Hola's own is `hola-provisioner`). Until then, an install with
`allowedGroups` fails with an error naming the endpoint, the account and the missing
permissions, and which of the options above applies to your configuration. The server log
records an info line when Hola makes a grant, and a warning if a grant fails.

### Routing generation

When an app is deployed, the server writes a Traefik router/service for it into
`/data/runtime/traefik/dynamic.yml` (and records canonical state in
`routing-map.json`). Traefik watches that file and picks up the route
automatically. For Traefik to reach the app, the server attaches Traefik to the
app's own network (`app-<deploymentId>`), where the ingress service answers to the
deployment id; apps never join the shared `hola` network (spec 012, see
[App network isolation](#app-network-isolation-spec-012) below). Traefik is the
default ingress — apps do not publish host ports; the only other path is the
opt-in private Tailscale address below (experimental).

An app can also be given an opt-in, per-app *private* address on your Tailscale network,
beside its normal one; see [Private Tailscale ingress](TAILSCALE_INGRESS.md). **Experimental:**
the real-tailnet validation in `specs/010-tailscale-ingress/validation.md` has not been run, so
Hola makes no claim that it works on your tailnet; do not make it the only way into an app you
depend on.

### App network isolation (spec 012)

Each app runs on its own Docker network. An app cannot reach another app, the Hola
API, the dashboard or Authentik's database directly — only through its public URL,
where single sign-on applies. The server connects platform containers to an app's
network only when the app needs them: Traefik for routing, the contract gateway
`hola-contracts` for a consented backup/restore provider (it forwards only
`/api/contracts/` to the API, so the provider cannot reach any other API path), `authentik-ldap`/`authentik-server` for LDAP or
OIDC sign-in. Authentik's Postgres sits on the internal `hola-identity` network.

- **Upgrading.** On the first start of this version every running app that is still
  on the shared `hola` network gets a restart job (`Moving <id> off the shared
  network`). Data and routes are untouched; each app is briefly restarted.
- **Apps that are not running** (#848). Every start checks each app with a
  container on `hola`, whatever its recorded status. An exited container exposes
  nothing and is left alone.
  - An app in `error` whose containers are still running there is restarted like
    a running one.
  - A failed isolation restart is retried twice, 60 s and then 120 s later, while
    the server runs. A slow Authentik timing out on an SSO permission assignment
    is the usual cause. After the third failure Hola stops retrying, and says so.
  - A **stopped** app is never started for this. If a container of it is still
    running on `hola`, Hola reports it: stop that container, or start the app.
    The same goes for an app in `error` because its stop failed: it is
    reported, not restarted. Stop it again, or start it.
  - Until the app is off `hola`, `hola show <deploymentId>` prints `Isolation: NOT
    in force for this app: …`, with the reason, and the app's log has a warning.
    `GET /api/deployments/<id>` carries the same thing in
    `networkIsolation.notInForce`. The notice is cleared when a job takes the app
    off `hola`, and it is re-computed at every start.
- **Rolling back.** Set `HOLA_APP_NETWORK_ISOLATION=legacy` in `.env` and run
  `docker compose up -d`; each app returns to the shared network on its next restart.
  Any other value than `enforce`/`legacy` is treated as `enforce`, with a warning.
  `GET /api/system/status` reports the mode in effect (`networkIsolation.mode`).
- **Re-attachment.** Attachments are re-checked every 60 s
  (`HOLA_PLATFORM_ATTACH_INTERVAL_MS`; `0` disables the periodic pass), so a recreated
  Traefik is re-attached without restarting apps. A refused attachment (another
  project's container on the app's network, or a container there that answers to a
  platform name, a dotted name or another deployment's routing name) is logged on the
  deployment, and the app is not routed until it is resolved. A pass that cannot
  read the names on the network refuses too.
- **Package authors.** A compose may not declare an `external` network, a network
  `name:`, or a `network_mode` other than `none` or `service:<sibling>` (a bare
  network name — `hola`, `hola-identity`, another app's `app-<id>`, `bridge` —
  would join that network directly).
### MCP gateway settings (not shipped)

MCP aggregation (spec 002) is **not shipped**. Every setting below is off or blank by default, and
nothing is exposed on a stock install. Client setup is in [mcp-clients.md](mcp-clients.md).

**The host gate turns MCP on; the operator switch can turn it off.** The *host gate* is
`HOLA_MCP_ENABLED` (read once at boot; `true` switches the provider on, unset, blank or `false` is
off, and any other value is off with a warning). It also decides whether the gateway and adapter
containers exist: they run only under the `mcp` Compose profile, so set `HOLA_MCP_ENABLED=true`,
add `mcp` to `COMPOSE_PROFILES` and run `hola update`. With the host gate on and no operator switch
recorded, MCP is on: no second step is needed. The *operator switch* is `hola mcp enable` /
`hola mcp disable` (or the web Settings → MCP page); it is stored in `config/mcp/provider.json`.
`hola mcp disable` turns MCP off on a host whose gate is on; `hola mcp enable` turns it back on, or,
when MCP is already on and no switch is recorded, records that choice without restarting anything
(`hola mcp status` then reads `Operator switch: on (operator, …)`). The operator switch can never
turn MCP on when the gate is off: that is refused with `MCP_NOT_INSTALLED`, which names these steps.
So MCP is on when the host gate is on, the switch does not say off, and the switch file is readable
(an unreadable one holds MCP off). The
exposure the operator sets through the API, CLI or web page wins over `HOLA_MCP_EXPOSURE`, which is
only a seed. A restore leaves the operator switch off, so a restored host starts with MCP off even
when the host gate is on; enable it again deliberately.

**Every key.** A blank value (the Compose file passes unset keys through as blank) means the
default, the same as an unset key. An invalid value is reported by name in `hola mcp status` and
never echoed back.

| Key | Default | Meaning |
|---|---|---|
| `HOLA_MCP_ENABLED` | `false` | The host gate. |
| `HOLA_MCP_DOMAIN` | none | The host name of the MCP route. With none, no route is written. The name is reserved, so no deployed app can take it. |
| `HOLA_MCP_EXPOSURE` | `private` | `private` limits the route to `HOLA_MCP_PRIVATE_SOURCES`; `public` removes that limit; any other value withholds the route. `public` is an explicit opt-in and is refused under `HOLA_AUTH_MODE=none`. Tailscale exposure of the route is not supported. |
| `HOLA_MCP_PRIVATE_SOURCES` | loopback, RFC 1918 and the IPv6 local ranges | Comma-separated CIDR ranges allowed to reach a `private` route. |
| `HOLA_MCP_RATE_LIMIT_PER_MINUTE` | `600` | Requests per minute per route, 1 to 6000. Every request counts, across all clients. One over gets an MCP error rather than `429`: a JSON-RPC error `-32003` with `retryAfterSeconds`, or for a tool call an error result saying "rate limit exceeded". A notification over the limit gets `429` with a `Retry-After`. |
| `HOLA_MCP_RESPONSE_IDLE_TIMEOUT_SECONDS` | `120` | How long a silent upstream response is held, 10 to 3600. |
| `HOLA_MCP_MAX_IN_FLIGHT` | `64` | Requests in progress at once on the route, 1 to 1000. One over is refused with `429` by Traefik. |
| `HOLA_MCP_GATEWAY_CONTAINER` | `hola-mcp-gateway` | The gateway container's name, for a stack that renames it. |
| `HOLA_MCP_AUTH_CONTAINER` | `hola-mcp-auth` | The auth adapter container's name. |
| `HOLA_MCP_GATEWAY_IMAGE` | the pinned gateway image | An override of the gateway image. Leave it blank unless you are testing a different build. |

The names `hola-mcp-gateway` and `hola-mcp-auth` are reserved: a compose that answers to either, in
any case or with a trailing dot, is refused like any other platform name. Under
`HOLA_APP_NETWORK_ISOLATION=legacy` MCP cannot be enabled.

**Limits and behavior.** These are what an early tester should know before turning the switch on.

- *Concurrency.* The cap counts requests in progress across the whole route, not per credential or
  client, so one client can use all of it. With 200 concurrent slow calls at the default, 64 were served and 136
  refused; the gateway used about 25 MiB (about 54 MiB with no cap). `hola mcp status` shows the value.
  Each response is also held in memory while it is relayed.
- *Result size* (#816). The gateway reads an app's JSON answer only up to 2,097,152 bytes (2 MiB).
  Answers up to and including 2,097,152 bytes are delivered. A larger answer is answered with
  HTTP 500 and JSON-RPC error `-32603` "failed to send message", which does not say why; the gateway
  keeps serving. A streamed (SSE) answer is not bounded by this limit. In a `tools/list`, an app
  whose answer is over the bound is left out without notice and the list still answers 200.
- *Upgrade, rollback and restore.* An upgrade or rollback that changes what an endpoint declares
  withdraws it until it is consented again. A restore leaves MCP off, revokes every Hola token and
  drops every OAuth binding.
- *Deleting a user's OAuth tokens* (on unbind) calls Authentik's
  `DELETE /api/v3/oauth2/access_tokens/{id}/` and `…/refresh_tokens/{id}/` with
  `HOLA_AUTHENTIK_BOOTSTRAP_TOKEN`, an administrator credential, because Authentik lets only a
  token's owner or a superuser delete it. Without that token the deletion is deferred; the user is
  refused regardless. Narrowing this credential is tracked in
  [#747](https://github.com/try-hola/hola/issues/747).
- *Network reach.* The gateway joins an app's network to reach its endpoint, so its network identity
  can reach other services on that network; its configuration confines it to the consented endpoint
  ([#661](https://github.com/try-hola/hola/issues/661), [#740](https://github.com/try-hola/hola/issues/740)).
- *Not available.* Group bindings ([#760](https://github.com/try-hola/hola/issues/760)), a per-tool-call
  audit ([#762](https://github.com/try-hola/hola/issues/762)) and Tailscale exposure. The handshake
  reaches every target a profile may see. The gateway has been run on amd64 only, and Omnigraph's
  image is amd64-only. Hindsight has one MCP token for all its memory banks.

**Volumes.** The runtime uses five named volumes, each mounted only by the containers that need
it: `hola-mcp-gateway`, `hola-mcp-secrets`, `hola-mcp-adapter`, `hola-mcp-usage` and
`hola-mcp-sockets`. Unlike the stack's other volumes they have fixed names, with no `hola_` project
prefix, so in any `docker run -v` command use these names as written: a `hola_`-prefixed name makes
Docker create a new, empty volume.

**Operating it.** `hola mcp status` shows the effective state and why. `hola mcp reconcile` asks
for a gateway pass. `hola mcp audit` shows the control events (and, with `--source decisions`, the
adapter's allow and refuse decisions). `hola doctor` includes an `mcp` area, and a support bundle
has an `mcp` section that holds states and counts only. There is no tool-call view: the gateway's
own log carries no caller identity.

### The Traefik dashboard requires a credential

Traefik's own dashboard (`api@internal`) lists every route, service, middleware
and TLS setting on the host — including the hostname of every installed app —
and **Hola's API authentication is not on that request path**. Setting
`TRAEFIK_DASHBOARD_DOMAIN` therefore no longer publishes it on its own:

- `install.sh` generates `TRAEFIK_DASHBOARD_PASSWORD` into `.env` whenever a
  dashboard domain is set. Sign in as `TRAEFIK_DASHBOARD_USER` (default `admin`)
  with that password; the route carries a Traefik `basicAuth` middleware, so an
  unauthenticated request gets a 401 and can inspect nothing.
- With **no** password, **no route is emitted** and the server logs a warning at
  startup naming the key to set. The hostname stays reserved regardless, so no
  deployed app can take it while you sort the credential out.
- `hola update` re-runs the installer, so a host that configured a dashboard
  before this change keeps it across the upgrade — now authenticated.
- To turn the dashboard off entirely, leave `TRAEFIK_DASHBOARD_DOMAIN` blank.
  That is the default for new installs: `hola init`/`hola bootstrap` offer the
  domain as optional and leave it blank unless you type one (hola#546).

Rotate the credential by editing `TRAEFIK_DASHBOARD_PASSWORD` in `.env` and
running `docker compose up -d server` in the install directory (`/opt/hola` by
default); a plain `docker restart` does not re-read `.env`. The server hashes the
password and re-emits `core.yml` at startup. The plaintext never reaches the file
Traefik reads.

### Base-domain redirect

Browsing to the bare base domain (`HOLA_BASE_DOMAIN`, e.g. `example.com` when
the dashboard is `apps.example.com`) redirects to the dashboard with a
**temporary** (302) redirect that keeps the path and query string. Details:

- It is on by default whenever the base domain and `HOLA_DOMAIN` differ. Set
  `HOLA_ROOT_REDIRECT=off` in `.env` and restart the `server` container to emit
  no route for it.
- The bare base domain is reserved for the platform either way, so no app can
  claim it.
- For the redirect to have a trusted certificate, the bare name needs its own
  DNS A record pointing at the host (a wildcard `*.example.com` record does not
  cover `example.com`). With DNS-01 the wildcard certificate already includes it.
- `hola doctor` reports the redirect's certificate and any route conflict.

### HTTP Strict Transport Security (HSTS)

Every app route and every platform route Hola emits (the dashboard, the Traefik
dashboard, Authentik and the base-domain redirect) sends a
`Strict-Transport-Security` header, so a browser that has visited a host once
keeps using HTTPS for it even when someone types or follows a plain `http://`
link. The policy is deliberately conservative:

- `max-age` is 180 days (15552000 seconds), the minimum Nextcloud's own security
  scan accepts. A host you later take off HTTPS stops being pinned within months.
- `preload` is never sent. Submitting a domain to the browsers' preload list is
  your decision and is not reversible quickly.
- `includeSubDomains` is off by default: it would pin every name under each
  host, including ones Hola does not serve. Set `HOLA_HSTS=include-subdomains`
  only if you own and serve the whole domain over HTTPS.
- The header goes only on HTTPS routes, and Traefik sends it only on requests
  that arrived over TLS. The development overlay, which serves plain HTTP, never
  sends it. The MCP route has no browser client and does not send it.
- `HOLA_HSTS=off` removes the header from every route. A browser that already
  received it keeps it until its `max-age` runs out.

Set `HOLA_HSTS` (blank or `on`, `include-subdomains`, `off`) in `.env` and run
`docker compose up -d server` in the install directory to apply it. A value Hola
does not recognise keeps the default and is logged as a warning.

## Data layout

Everything durable lives under `HOLA_DATA_DIR` — the `hola-data` named volume
mounted at `/data` in the stack:

```
/data/
├── config/
│   └── admin-api-key            # generated admin key (first-boot bootstrap)
├── data/
│   └── hola.db                  # SQLite: jobs, durable records
├── drafts/<draftId>/
│   ├── draft.json               # mutable draft record
│   ├── files/                   # uploaded blobs (compose override, extra files)
│   └── finalized/manifest.json  # immutable finalized spec
├── deployments/<deploymentId>/
│   ├── deployment.json          # deployment record
│   ├── releases/<releaseId>/    # per-release manifest + rendered compose
│   └── runtime/docker-compose.yml  # materialized active project
├── runtime/traefik/
│   ├── routing-map.json         # canonical routing state
│   └── dynamic.yml              # Traefik file-provider config
├── logs/                        # server logs
└── cache/bundles/               # pulled OCI catalog bundles
```

This tree is the single thing to back up.

App data itself lives outside it, under `HOLA_APPS_BIND_ROOT`
(default `/srv/hola/apps/<deploymentId>/`) — see below for the supported way to
get bulk data into it.

## Pushing bulk data into an app

Some apps need data that's too big or too structured to go through their own web
upload: a Calibre library, a media tree, a document archive to seed Paperless.
Apps declare which of their directories accept that in their bundle manifest's
`push` block, and the CLI pushes to them:

```bash
hola app data push calibre-web-ab12cd34 --list          # what does this app accept?
hola app data push calibre-web-ab12cd34 library ~/Calibre\ Library --host me@server
```

What the command does, in order: resolve the named target to an absolute path
inside the deployment's data root (server-side — the client never has to know
Hola's on-disk layout), read the target directory's current ownership, stop the
app if the target declares `quiesce: stop`, rsync, restore ownership, run the
app's declared post-push hook, and start the app again.

Things worth knowing before you run it:

- **It's rsync, so re-pushing is cheap.** Fix some metadata locally, push again,
  and only the changed files cross the wire. This is the intended workflow, not
  a one-time seed.
- **It is one-way.** Your machine is the source of truth and the app's data root
  is a replica. Nothing is merged back, and changes made *in the app* to a
  pushed directory are not protected.
- **`mode: mirror` deletes.** A mirror target (rsync `--delete`) makes the server
  copy match yours exactly — files only on the server are removed. The CLI
  confirms before doing it unless you pass `--yes`. Mode is a property of the
  target, declared by the app, not a flag you choose.
- **`additive` is not add-only.** It doesn't delete, but a local file overwrites
  a same-named server file.
- **Passwordless sudo is required.** App data is written by containers as root,
  so the SSH user needs `sudo -n` on the server (both for the ownership fix and
  for the receiving rsync). The command probes for this and fails before moving
  any bytes if it's missing.
- **The target directory must already exist** — install the app first. The
  command will not create it, because the ownership it copies is the ownership
  the server established.

`--dry-run` prints the exact commands without connecting.

## Restart recovery

Hola is stateless in memory: all deployment, release, routing, and job state is
persisted under `/data` and **rehydrated on startup**. Restarting the server (or
the whole stack) restores deployments, their releases, the active-release
pointer, and Traefik routing from disk — running apps keep running, and the
dashboard reflects their true state after the restart.

```bash
cd packages/compose
docker compose -f docker-compose.yml restart server   # or: down && up
```

Recovery is verified end-to-end by the smoke and integration tests
(`__tests__/smoke`, `__tests__/integration/smoke-workflow.it.ts`), which recreate
the services over the same data dir and assert the deployment, release, and
routing survive.

An app the server was installing or upgrading when it stopped is **reconciled
from Docker** at startup instead of staying `installing`: containers running →
`running`; present but stopped → `stopped`; none, or Docker unreachable →
`error` with the reason in the app's log. Two exceptions (#849):

- **A stop is still in progress.** Docker finishes a `docker stop` even after the
  server that asked for it is gone. It waits out the container's grace period,
  10 s unless the compose sets `stop_grace_period`, and then kills the container.
  If the server stopped in the middle of a restart, start or upgrade and Docker
  is still stopping one of the app's containers, the app keeps its status until
  that stop has finished, at most the grace period plus 5 s. Only then is it
  reconciled. The app's log says so. Any job for the app waits for this too.
- **A start that left nothing running.** If the interrupted job was meant to
  bring the app up (a restart, start, deploy, rollback or profile change) and no
  container of it runs, the app is `error`, not `stopped`: nobody stopped it.
  Start it again.

Every restart, start, deploy and rollback also checks that the app's containers
run once Compose has returned. A restart checks every service that ran before it.
Compose can return success with nothing started: after an interrupted recreate,
the first `up` can remove the old container and leave its replacement created
but not started (Docker Compose v5.7.1 does this). So when the check finds an app
down after a successful `up`, Hola runs the same `up` exactly once more and checks
again (#854). It checks right after `up`, before the app's auth setup and private
ingress are wired, so they are wired to the started app, and once more at the end
of the job. The app's log has a warning that says so, naming what was not
running. If the app runs then, the job
is completed. This includes the isolation migration's restart at startup, so an
app an interrupted restart left down comes back, off `hola`, without an operator.
Only if it still does not run does the job fail, naming the services and their
state, and it is not reported as completed: check the app's logs, then start it
again. A failed `up` is never run again, the second `up` runs at most once per job,
and never in a job cancelled meanwhile (a force-delete cancels it).
An upgrade the server stopped in the
middle of is undone rather than finished: its deploy job fails at startup, the
previous release stays (or becomes again) the active one, and nothing is
pulled or started. Run the upgrade again. After a host reboot, one health pass
(`HOLA_BOOT_HEAL_DELAY_MS`, default 3 minutes; `HOLA_BOOT_HEAL=off` disables)
restarts, once, any app that came back unhealthy or crashed.

Related knobs (spec 014): `HOLA_JOB_DEADLINE_MS` (default 2 h; a job past it is
failed and its slot freed, and an app it was installing is marked `error`; the
app's own later operations wait until the stuck step ends or the server is
restarted), `HOLA_MIN_FREE_DISK_MB` (default 2048; pulls and
pre-upgrade snapshots are refused below it), `HOLA_IMAGE_KEEP_RELEASES`
(unset = off; keeps the images of the newest N releases, never the active or
rollback release's, nor any image another app uses).

## Logs

- **An app's logs:** `hola logs <deploymentId>`. For a deployment whose
  containers do not exist yet it says so and shows the last failed job's error
  instead of an empty result.
- **Server / stack logs:** `./scripts/logs.sh` or
  `docker compose logs -f traefik server web`.
- **Per-deployment job logs** stream through the API/dashboard (SSE) and are
  also written under `/data`.

## Backup & restore

Everything durable is in the `hola-data` volume (plus keep a copy of `.env` and
`traefik/acme/acme.json`). See the
[compose README](../packages/compose/README.md#backup--restore) for the exact
`tar` commands.

```bash
# The volume's real name is hola_hola-data (the stack's Compose project is `hola`).
# `-v hola-data:...` with the bare name creates a NEW, EMPTY volume: the backup
# would succeed and contain nothing. Check with `docker volume ls`.
# Backup
docker run --rm -v hola_hola-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/hola-data-$(date +%F).tgz -C /data .
```

> **Three different things are called "backup" (corrected 2026-12-15, spec 018).**
> (1) **The platform itself**, meaning the `hola-data` volume, `.env` and certificates, is
> backed up by the **manual** snapshot above, plus the automatic pre-upgrade snapshot
> `hola update` takes. (2) **App data** is backed up through a backup provider app
> (Backrest), and apps are restored with restore-on-install. Both are **implemented**; see
> [App backups and coverage](#app-backups-and-coverage) and
> [Restore-on-install](#restore-on-install) below. (3) **Scheduled platform backups, and
> restoring the platform from the dashboard**, are **roadmap**: not implemented. The
> [operator handbook](operator-handbook.md#backup) summarises all three.

### Pre-upgrade snapshots and data-aware rollback

Upgrading an app can capture a **pre-upgrade snapshot** of its data root, keyed
by the release being replaced, so a later rollback can put the data back as well
as the containers. It happens when the app's package declares
`preUpgradeBackup: required`, or when you ask for one (`snapshot: true` /
`hola upgrade --snapshot`).

Three behaviours changed here, all because the old ones could report success
having done nothing:

- **A capture now proves it produced an archive.** `tar` is allowed to report a
  soft error while archiving a live data root — a file the app rewrites between
  `tar`'s stat and its read is expected, and the archive it writes is still
  complete — but that tolerance used to be applied to the exit code alone, so a
  `tar` that errored *and wrote nothing* was recorded as a snapshot. The archive
  is now checked after every capture: it must exist, be non-empty, and read back
  as a gzip tar holding files. A capture that fails this fails the operation that
  asked for it and records no snapshot, instead of leaving one that turns out to
  be missing when you roll back. The check re-reads the archive just written, so
  a capture costs roughly 20% longer on a large data root.
- **A requested snapshot that cannot be taken now fails the upgrade.** It used
  to warn and upgrade anyway unless the package said `required`. `required` is
  the app packager's default for everyone; asking for a snapshot is *your*
  instruction for *this* upgrade, and an instruction that can be silently
  declined is not one. If you would rather upgrade without protection, re-run
  without the snapshot — that is now a decision you make, not one made for you.
- **A data-aware rollback with no snapshot to restore now fails.** It used to
  log and report the job `completed`, leaving you believing the data had been
  rolled back when only the containers had. Roll back without data restore if
  the containers are what you want moved.

An app that had written no data when the snapshot was taken records an empty
snapshot rather than nothing at all, so rolling back to it correctly does
nothing to your data instead of refusing.

**Asking for a data-aware rollback.** `hola rollback <id> --restore-data` (SDK:
`rollback(id, { restoreData: true })`; dashboard: the Rollback dialog's "Also
restore the pre-upgrade data snapshot") restores the snapshot taken when the
target release was last active, then brings that release up.

**A rollback across a one-way upgrade is refused unless you choose how.** If
any release this deployment ran between the target and the current one declares
`preUpgradeBackup: required` or `breaking: true` — and the target release does
not already carry that same declaration — its upgrade migrated the data, and the
older image cannot start against it (Gitea, for example, crash-loops on
"your database is for a newer Gitea"). A plain rollback across that boundary is
refused before anything changes (409, `details.code:
ROLLBACK_REQUIRES_DATA_RESTORE`, saying whether a snapshot exists). Choose
`--restore-data` to put the data back too, or `--image-only` if you know the
older release can read the migrated data. The dashboard pre-ticks the restore
option in exactly this case when a snapshot exists. A deployment whose release
versions cannot be read (a record that predates staged manifests) is never
refused — the check needs evidence, so it keeps the earlier behaviour. A patch
rollback within a major (say uptime-kuma 2.0.3 → 2.0.2, where both carry the
same upgrade notice copied from 2.0.0) crosses no migration and runs as a plain
rollback.

Restores are **staged**: the archive is extracted and checked in a scratch
directory, and only then swapped into place, with the original preserved until
the swap succeeds. A corrupt or truncated archive fails with your data
untouched. The cost is transient disk — during a restore the host holds the
archive plus a second copy of the data root — so size the filesystem holding the
apps root accordingly.

### App backups and coverage

Hola takes no app backups of its own. A **provider** app from the catalog does
(Backrest today), and Hola brokers it: before the provider captures, the server
runs the pre-backup hook of every **participation** an accepting app declares —
a `pg_dump` for a database-backed app — and the post-backup hook after (ADR
0004). An app with two databases (its own, plus a workflow engine's) declares
two participations, one per database; both dumps run, in order, before the
capture.

The **Backups** page is the view over that, and renders one of four states per
installed app:

- **Quiesced** — every recognised database service the app runs has a
  pre-backup hook; the capture is transaction-consistent.
- **Partially covered** — the app runs at least one recognised database with
  *no* hook (e.g. one participation covers its own database but not a second
  one). Shown with the count, "1 of 2 databases quiesced," and **not** counted
  as fully covered in the page's summary — the whole point of this state is to
  stop a two-database app from reading as safe when it isn't. Fixed by adding
  the missing participation in the catalog.
- **Covered as-is** — the app accepts the contract, runs no recognised
  database, and needs no hook (SQLite, flat files); already safe to copy
  exactly as it sits.
- **Not covered** — the app does not accept `backup@1` at all. Still captured
  as raw files with everything else, but nothing quiesces it first.

Each app's own detail page shows the same judgement under its **Backups** tab,
naming which database is missing a hook when the state is partial.

**Excluded paths.** An accepting app's manifest can list `backupExclude`:
paths under its data root that hold only re-creatable content (a transcode cache,
downloadable models, a metadata cache). Before each capture the broker's prepare
answer gives the provider these as absolute paths, and a provider that honours
them leaves them out. **Exclusions only shrink new captures**: a restore
restores whatever the capture holds, so a capture taken before the path was
excluded, or by a provider that ignored the list, restores it as captured. An
author who needs a path deleted on restore declares it in `restore[].discard`.
Bundle authors must not exclude a path a `preHook` dump writes or a restore hook
reads. A provider that does not read the list captures everything, as
before. The pre-upgrade snapshot is not affected and still captures the whole
data root.

**It is a view, not a control panel.** Hola offers no "take a backup now" and no
"delete this backup": it brokers captures, it does not perform them, and the
provider app runs on its own schedule. Both actions previously existed in the API
and reported success without doing anything — no capture was taken, no archive
was deleted — so they were removed rather than left to mislead. `POST
/api/backups` and `DELETE /api/backups/:id` now return **404**; if you have a
script calling either, it was never doing what it appeared to. Take or remove a
capture in the provider app's own UI. Surfacing the provider's snapshots here,
with actions that work, is
[#160](https://github.com/try-hola/hola/issues/160).

**One provider per host.** A contract has at most one provider; installing a
second app that also provides `backup@1` is refused at install, naming the
existing provider and telling you to uninstall it first. A pair recorded
before this rule existed (rare) is flagged as a warning on the Backups page
rather than silently resolved — uninstall one of them.

#### Legacy grants (upgrading from a pre-contract backup app)

Before the contract model, a backup app asked for its read-only view of every
app's data with a manifest line (`consumes: apps-data`) that you were never
shown — no consent step, no record on the install. That route is closed:
installing an app whose bundle still declares it is now **refused**, naming
`backup@1` as what the bundle should declare instead.

An app that already held that access when you upgrade Hola **keeps it**, so a
working backup does not silently stop covering things. The upgrade records it
once, on that install, and the app's detail page now shows a **Legacy grants**
row — "Read the data of every installed app — never consented to". That row is
the first time this privilege has ever been visible; if you do not recognise
the app holding it, uninstall it. To put it under normal consent instead,
upgrade the app to a release that declares `provides: ["backup@1"]` and
re-install it, approving the grant when the wizard asks. The legacy grant stops
applying the moment the app is running a release that no longer declares the
old line, so it cannot outlive the declaration that earned it.

The one-time upgrade leaves `config/legacy-apps-data-migration.json` in Hola's
data directory, listing what it migrated. Do not delete it — it is what stops
the migration running a second time.

### Restore-on-install

During an **install**, you can pick an existing deployment of the same app on
this host as a restore source. The server quiesces it with the same pre/post
hooks App backups already use, captures its data root, and lays that data down
into the new install after images are pulled and before any container starts —
the one moment an app's life when the data root is empty and no process holds
it open. It closes [#429](https://github.com/try-hola/hola/issues/429): the
fastest way to get a second, independently-addressable copy of a running app
holding its data.

**Where it lives.** The install wizard's first step, before Configuration — a
restore choice determines what configuration gets pre-filled, so it has to
come first. From the CLI: `hola install <app> --restore-from <id|latest>`
(`--restore-list` to see candidates first, with no draft created).

**It is a second copy, and you have to say so.** The source keeps running — a
restore never replaces or stops it — so for a single-instance app (most of
them, including every database-backed app that most needs restore) the
restoring install trips the single-instance guard and is refused as
already-installed. That pairing is the normal path here, not an edge case:
add `--allow-multiple` (and a `--name` that differs from the source's), or
in the wizard use the conflict panel's "Install another copy (operator
override)". Choosing a restore source deliberately does **not** imply the
override: the restored copy comes up live, holding the source's credentials,
so two live copies of the same app is a thing to confirm rather than infer.
The refusal itself says a restore was in play, so the CLI hint and the wizard
panel name the restore rather than talking only about installing.

**What it carries.** Files, always. Configuration — including secrets — only
when you ask for it (on by default when the candidate has one recorded); an
app that generates its own secrets on first boot will mint fresh ones for data
that was encrypted under the originals unless you carry the recorded values
forward too. The confirmation step names this explicitly: a restore carries
**data and credentials**, and any jobs, webhooks or integrations the app runs
may fire the moment it starts holding that data.

**Why it refuses.** A restore fails the whole install rather than starting an
app on empty or partial data — there is no partial-success state. Common
reasons: the candidate was captured on a newer version than you're installing;
the app's own upgrade rules block the version hop; the candidate no longer
exists or isn't in a settled (running/stopped) state by the time the install
actually runs; or a restore hook failed (a database load with `ON_ERROR_STOP`
enabled reports the load failure, not the app's later confusion about missing
tables). Every refusal is a specific answer, not a generic install failure — a
new deployment left in `error` with its data root intact, so you can inspect it
before deciding to retry.

**What an app has to declare.** Nothing, for the common case: most catalog
apps (anything SQLite or flat-file) restore correctly with a plain file copy,
and need no manifest changes at all. A database-backed app declares a small
`restore` block in its manifest naming which paths to discard after the files
land (a live database's file-level copy is a smear across the capture window,
not a snapshot) and the `psql`-style command that reloads the dump — the same
hook shape the backup declaration already uses.

### Restoring onto a fresh host (disaster recovery)

The restore-on-install feature above picks from **live deployments on this
host**. It cannot bring back an app that no longer exists here — which is the
only case that matters after a host is lost. A **restore provider** (Backrest,
once its catalog bundle gains the role) closes that gap: it holds captures
taken elsewhere and can serve them back into a fresh install.

**Recovering onto a fresh host plainly requires two things, neither of which
Hola can supply for you**: installing the provider app itself, and supplying
the repository password that makes its existing captures readable. Hola never
holds that password — it is the provider's own secret, entered when you
install it, not something the platform stores or can recover on your behalf.
Nothing in the install wizard or the CLI implies recovery can happen without
these two steps.

Once the provider is installed and pointed at your existing repository,
installing an app offers its held captures alongside any live siblings on the
candidate list — picked the same way, subject to the same version-skew and
acknowledgement rules as a local restore. The provider writes the capture into
a directory Hola nominates; Hola alone decides when the data is ready to move
into the new install's data root. No captured byte passes through Hola's own
API at any point — the provider's write and Hola's move are both local
filesystem operations.

**The provider's own privilege.** Serving restores requires a second consent,
separate from the read-only access a backup provider already holds: a writable
mount of one platform-owned scratch directory (`HOLA_RESTORE_STAGING_ROOT`,
default `/srv/hola/restore`), and nothing else — not any app's data, not the
apps directory itself. See [ADR 0006](adr/0006-restore-staging-grant.md) for
why this is a new, explicit grant rather than an extension of the existing
read-only one.

**The staging root itself.** Like the apps root, it is created by the Docker
daemon when the stack's identity bind mount is first established, is owned by
whatever the daemon creates it as (`root`), and is expected to exist before a
provider can serve a restore — the server never `mkdir`s it at runtime. It
must be a **sibling** of `HOLA_APPS_BIND_ROOT`, never the same directory, not
inside it, and not containing it: it is mounted *writable* into a consented
provider, so an overlap would silently turn one scratch directory into write
access to every app's data. Hola refuses rather than accepts that — a
provider install configured with an overlapping staging root fails its deploy
job with a message naming both paths, instead of coming up with a wider grant
than the operator consented to. Both paths are set together in the stack's
`docker-compose.yml`; changing one means changing the other.

**Restoring the provider itself is out of scope**, and deliberately so: the
provider's own configuration holds the credentials that make its captures
readable, so restoring it from one of its own captures is circular.

The full replacement-host procedure — platform state, `.env`, ACME, SSO, the
provider first, then the apps — is in [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md).

### Container logs

`container-logs@1` is a **provisioned** contract: a log collector app from the
catalog (Dozzle today) can read every container's logs and enumerate
containers on the host — nothing else. The install wizard's consent step
spells out what that means before you approve it: the collector can read
whatever every installed app writes to its logs (which routinely includes
tokens and personal data) and can see what containers exist and how they're
labelled; it cannot start, stop, exec into, or read the environment of any
container. Access is revoked the moment the collector is uninstalled.

Every app container carries three labels a collector reads to group logs by
app with no per-app configuration: `sh.hola.app` (the app id), `sh.hola.deployment`
(the deployment id) and `sh.hola.name` (the deployment's display name). A fourth,
`sh.hola.release`, names the release the container was created from; Hola reads
it at startup to tell which release is really running after a crash mid-upgrade.
Because it changes with every release, an upgrade or rollback recreates every
service of the app, not only the ones whose image changed.

The collector never touches the Docker socket. It talks to a redacting proxy
(`hola-docker-proxy`) that allows only reads, and **rebuilds every response it
allows from an explicit field allowlist** — the container list, a container's
inspect, and `/info` — while filtering the `/events` stream payload by payload.
What that withholds, on every one of those surfaces: environment variables,
command lines and entrypoints (where a password passed as an argument shows up),
bind-mount sources and host paths, host port bindings, and network topology.
Labels are kept, because they are what makes grouping work without per-app
configuration — except the two Compose writes absolute host paths into
(`com.docker.compose.project.working_dir` and `.config_files`), which would
otherwise walk straight past the emptied mount fields.

Container **stats** (`/containers/{id}/stats`, CPU and memory) are not in the
`container-logs@1` envelope today: the proxy answers `403 not permitted by the
container-logs grant`. Dozzle therefore shows no CPU or memory graphs, and its own
log repeats a "container stats stream ended, retrying" warning per container every
30 seconds; logs, grouping and streaming are unaffected. Whether stats belong in the
envelope is undecided (hola#547, try-hola/apps#161), and the official catalog records it
as a `degraded` limitation on Dozzle's qualification badge.

## Upgrade

The supported upgrade path is `hola update` — it brings an existing install up to
the invoking CLI's version **without** re-running the setup wizard and **without**
touching your `.env` or the ACME cert store:

```bash
hola update --host user@vm          # upgrade to this CLI's version
hola update --host user@vm --check  # just report CLI / installed / latest versions
```

It preflights the host, takes a **pre-upgrade snapshot** (see below), downloads the
version-pinned compose bundle (pinning the new `ghcr.io/try-hola` image tags),
extracts it over the install dir, and re-runs the idempotent installer — which
pulls the new images, backfills any newly-required `.env` keys, and recreates only
the changed services. Use the same `--ref`, `--tarball-url`, `--dir`, and
`--dry-run` overrides as `hola bootstrap`.

**Pre-upgrade snapshot.** Before any change, `update` archives a timestamped
snapshot of the platform-tier rollback surface — `.env`, the `traefik/acme` cert
store, and the `hola-data` volume (drafts/deployments/platform state) — to
`<dir>/backups/pre-update-<version>-<timestamp>.tar.gz` on the host. It's a
synchronous local archive with no external dependency (it does **not** rely on the
Backrest app), and it's fail-closed: if the snapshot can't be written the upgrade
halts. App data lives under app-owned bind mounts and is **not** captured by default
(it's large and `update` doesn't recreate app stacks); pass `--backup-app-data` to
include the app-data bind root, or `--no-backup` to skip the snapshot entirely.

**The snapshot is a secrets file.** It holds `.env` (DNS-provider keys, the
Authentik database password) and the whole `hola-data` volume — the admin API
key, every app's `runtime/.env`, and any stored registry credentials (tokens kept
only base64-encoded). `update` therefore creates `<dir>/backups` as `0700` and each
archive as `0600`, and **re-tightens** the snapshots an older version left
world-readable the next time you run it (only `pre-update-*.tar.gz` — other files
in that directory are not touched). If a directory or archive is owned by another
user (for example left behind by a `sudo` run) it cannot be changed and `update`
warns instead of stopping; fix the ownership with `chown`. Treat the archives like
the `.env` they contain: revoking a token upstream does not remove it from an
older snapshot, so delete snapshots you no longer need, and do not copy them
somewhere less protected than the host.

**The outgoing compose bundle is saved too.** Before downloading the new bundle,
`update` archives the old one's Compose files, `VERSION`, `IMAGES` and `scripts/`
to `<dir>/backups/pre-update-<version>-<timestamp>-compose.tar.gz` (`0600`, no
secrets). It is taken on every update, `--no-backup` included, because it is
what a rollback of the platform's own definition needs (see "Upgrading
Authentik" below); if it cannot be written, the update halts before anything
changes.

Keep the **same install dir** (`--dir`) across upgrades. The Let's Encrypt cert
store is a dir-relative bind mount (`traefik/acme/acme.json`), so relocating the
dir starts with an empty store and re-issues every cert.

**Pre-0.6.23 hosts (no SSO).** Authentik became the default in 0.6.23. A host with
an unset `HOLA_AUTH_MODE` is reconciled automatically (the installer enables
Authentik and generates its secrets). A host pinned to an explicit
`HOLA_AUTH_MODE=none` is left as-is and `update` asks you to choose — pass
`--enable-sso` to turn SSO on (derives `auth.<base>` and pulls in ~2 GB of
Authentik services) or `--keep-auth-mode` to keep it off.

To upgrade on the host directly instead of over SSH:

```bash
cd /opt/hola               # the install dir
curl -fsSL <bundle-url> | tar xz -C .   # extract the new bundle over the dir
HOLA_BOOTSTRAP=1 ./scripts/install.sh   # idempotent: pulls images, recreates changed services
```

State in the `hola-data` volume is preserved across upgrades. The web dashboard
shows an "update available" banner, and the CLI appends a one-line notice to any
command that talks to the server (both read one cached server-side check against
the newest published release). Run `hola update --check` for the discrete report,
or set `HOLA_NO_UPDATE_NOTICE=1` to silence the per-command notice.

### Upgrading Authentik (release-line stepping)

This release runs **Authentik 2026.11.1**. Releases up to 0.11.0-rc.28 ran
2025.10, which upstream no longer supports, so the first `hola update` to this
release steps every existing install through five release lines (below). Plan for it:

- **Downloads:** one server image per step, about 345 MB (2025.12) to 414 MB
  (2026.11) compressed, about 2 GB in all, plus the LDAP outpost image. Each
  step's image is removed once the next one has run, so the host needs room for
  the database backup and one image (about 1.5 GB) at a time; the script checks
  before it stops anything.
- **Downtime:** single sign-on, the dashboard and every app behind SSO are
  unavailable while the steps run, roughly 2–5 minutes per step on a small host
  (10–25 minutes in all), plus the download time of each image. Apps that do not
  use SSO keep serving.
- **What changes in the stack:** the `authentik-media` volume is now mounted at
  `/data/media` (Authentik 2025.12 moved local file storage under `/data`; the
  volume keeps its name and its contents, so backups and the disaster-recovery
  commands are unchanged), the server and worker get `shm_size: 512mb` (upstream's
  Compose file), and `AUTHENTIK_WEB__BASE_URL` is set from
  `HOLA_AUTHENTIK_PUBLIC_URL` (below).

Authentik does not support skipping a release line (`2025.10` → `2025.12` →
`2026.2` …): every line between the one its database is on and the one a Hola
release pins has to run, in order, at its latest patch, and from 2026.8 Authentik
refuses to migrate a database that skipped one. So `install.sh` runs
`scripts/authentik-upgrade.sh` before it starts the stack. When a release moves
the Authentik pin forward by more than a patch, that script walks an existing
database through each line in between; otherwise it does nothing.

**What `hola update` shows.** After it downloads the new bundle and before it
runs `install.sh`, `update` asks the bundle's script for its plan (`--plan`,
which changes nothing) and prints it, for example:

```
Authentik 2025.10.4 → 2026.11.1 in 6 steps: 2025.10.4 → 2025.12.6 → 2026.2.7 → 2026.5.10 → 2026.8.7 → 2026.11.1.
```

At a terminal it then asks before going on; answering no puts the previous
compose bundle back and restarts nothing. Stepping is automatic without a
terminal (and with `--json`), and `--yes` skips the question. A database the
release cannot bring forward (on a line older than the path starts from, on a
line the path does not list, or newer than the release pins) is refused at this
point, with the reason, and the previous bundle is put back. `--dry-run` lists
the plan step without connecting.

**What the script does**, all decided from the database
(`authentik_version_history`), never from a marker file:

1. Starts only `authentik-postgres` and reads the database version. Nothing to
   do for a new database, for one already on the pinned line (a patch move,
   which `up.sh` does as before), and for `HOLA_AUTH_MODE=none`.
2. Preflight, before anything stops: no two groups share a name (Authentik
   2025.12 refuses them; rename the listed ones in the Authentik admin UI), no
   leftover tenant schemas (2026.11), enough free disk for the backup and one
   Authentik image, and the first step's image pulls.
3. **Backup, always**, `--no-backup` included: a `pg_dump -Fc` of the Authentik
   database and archives of the `authentik-media`, `authentik-templates` and
   `authentik-certs` volumes, in `<dir>/backups/pre-authentik-<version>-<timestamp>/`
   (`0700`, files `0600`). The dump holds password hashes and client secrets.
4. Stops `authentik-ldap`, `authentik-server`, `authentik-worker` and
   `hola-server`. Traefik, the web container and the apps keep running, but
   **single sign-on and the dashboard are unavailable until the last step finishes**:
   plan on a maintenance window of roughly 2–5 minutes per step, plus the
   downloads (each Authentik image is about 350–420 MB compressed).
5. For each step, starts the server and worker on that step's image (a
   throwaway Compose override, so every other setting is the real service
   definition), waits until the database records the step's version and both
   containers report healthy, then stops them. An intermediate image is removed
   once the next step has run. The first step is always the database's own
   line, at the path's patch, even when the database already reports that
   version: Authentik records the version before it runs the migrations, so a
   step that failed part-way reads as finished, and running it again completes
   it (on a database it finished, it is a restart with nothing to migrate).
6. Exits, and `install.sh` starts the stack on the new pins as usual: the
   database is already on the target line, hola-server starts and re-provisions,
   and the LDAP outpost starts last on the matching version.

The Compose file describes the pinned release, so a step on an older release gets
back what a later one changed: a step on a release before 2025.12 also mounts
`authentik-media` at `/media`, where those releases keep their files. Nothing
else needs undoing: releases before 2026.8 ignore `AUTHENTIK_WEB__BASE_URL`, and
a larger `/dev/shm` changes nothing for them.

A failed step stops with a message that names the step, the version the
database reports and the backup, stops the failed step's server and worker, and
leaves the stopped services stopped. Fix the
cause and run `hola update` again to resume from where it stopped, or roll back:
[DISASTER_RECOVERY.md § Rolling back a failed Authentik
upgrade](DISASTER_RECOVERY.md#rolling-back-a-failed-authentik-upgrade).

Tunables, set in the environment of `install.sh` (in seconds unless noted):
`HOLA_AUTHENTIK_UPGRADE_STEP_TIMEOUT` (per step, default `1200`),
`HOLA_AUTHENTIK_UPGRADE_DB_TIMEOUT` (default `120`),
`HOLA_AUTHENTIK_UPGRADE_POLL_INTERVAL` (default `5`),
`HOLA_AUTHENTIK_UPGRADE_IMAGE_SPACE_MB` (default `1536`),
`HOLA_AUTHENTIK_UPGRADE_MIN_FREE_MB` (margin, default `512`) and
`HOLA_AUTHENTIK_BACKUP_DIR` (default `<dir>/backups`).

**The upgrade path file.** `authentik-upgrade-path.json` in the compose bundle
lists the steps, oldest first:

```json
{
  "format": 1,
  "steps": [
    {"line": "2025.10", "version": "2025.10.4", "server": "ghcr.io/goauthentik/server:2025.10.4@sha256:…", "ldap": "ghcr.io/goauthentik/ldap:2025.10.4@sha256:…"},
    {"line": "2025.12", "version": "2025.12.6", "server": "ghcr.io/goauthentik/server:2025.12.6@sha256:…", "ldap": "ghcr.io/goauthentik/ldap:2025.12.6@sha256:…"},
    …
    {"line": "2026.11", "version": "2026.11.1", "server": "ghcr.io/goauthentik/server:2026.11.1@sha256:…", "ldap": "ghcr.io/goauthentik/ldap:2026.11.1@sha256:…"}
  ]
}
```

- `line` is an upstream release line (`YYYY.M`); the lines are consecutive
  upstream lines, with none left out.
- `version` is the latest patch of that line, the one a database on the line is
  brought to before it moves on.
- `server` and `ldap` are that version's images, as `tag@sha256:<index digest>`,
  with the tag equal to `version`.
- The **last** step is the release's own pin: `authentik-server`,
  `authentik-worker` and `authentik-ldap` in `docker-compose.yml` name exactly its
  images (the full patch tag and the digest).
- Each step sits on **one line** with its keys in this order: the script reads
  the file without `jq` or Python on the host.

A test (`packages/server/src/__tests__/routing/authentik-upgrade-path.test.ts`)
fails when the Compose pins and the last step differ, when the server and the
LDAP outpost name different versions, or when the file leaves this form. So a
bump of the Authentik pin is: append one step per new line to the path, then
move the Compose pins to the last one. The real-Authentik integration tests read
the pin from `docker-compose.yml`, so they run the new release; Dependabot
proposes the server and the LDAP outpost together, in its `authentik` group.

**Settings that come with 2026.11.**

- **Base URL.** Authentik 2026.11 does not start until its Base URL system setting
  (System > Settings) is set. Compose passes `AUTHENTIK_WEB__BASE_URL` from
  `HOLA_AUTHENTIK_PUBLIC_URL`, which `install.sh` writes as
  `https://<HOLA_AUTHENTIK_DOMAIN>`. Authentik copies it into the setting only
  while the setting is empty and never overwrites it. So if you later change
  `HOLA_AUTHENTIK_DOMAIN`, also change **Base URL** in the Authentik admin
  interface.
- **Trusted proxies.** From 2026.8 Authentik believes `X-Forwarded-Proto` and the
  other forwarded headers only from `AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS`,
  which by default covers the RFC 1918 private ranges, loopback and link-local.
  Docker's default address pools fall inside it, so Traefik's requests are
  trusted. On a host whose Docker daemon hands out networks outside those ranges
  (`default-address-pools` in `daemon.json`), Authentik sees HTTPS requests as
  HTTP, and sign-in fails or the OIDC issuer starts with `http://`. Check with
  `curl -s https://<HOLA_AUTHENTIK_DOMAIN>/application/o/hola-dashboard/.well-known/openid-configuration`
  (the `issuer` must start with `https://`); if it does not, add the `hola`
  network's subnet (`docker network inspect hola`) to
  `AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS` for both services in a Compose overlay.
- **Listen address.** From 2026.5 Authentik listens on `[::]` instead of
  `0.0.0.0`. A host that boots with IPv6 disabled in the kernel
  (`ipv6.disable=1`) can fail to bind; set `AUTHENTIK_LISTEN__HTTP=0.0.0.0:9000`
  for both services in a Compose overlay there. Hola's other services reach it
  by name on the `hola` network either way.
- **Bootstrap values.** From 2026.5 the bootstrap blueprint runs only until the
  instance is set up, and an upgraded instance counts as set up. Changing
  `AUTHENTIK_BOOTSTRAP_PASSWORD` or `AUTHENTIK_BOOTSTRAP_TOKEN` in `.env` no longer
  changes anything in Authentik; change the password in the Authentik admin
  interface instead. Hola never rotates them.
- **OAuth2 grant types.** From 2026.5 each OAuth2 provider lists the grant types
  it accepts, and one created through the API without the list accepts none.
  Hola creates its providers with the authorization-code and refresh-token
  grants and adds them to an existing provider that lacks them. Providers that
  existed before the upgrade keep every grant type, which is what Authentik's
  own migration gives them.

### Upgrade note: each app's Docker network is renamed (issue #622, fixed in #626)

Compose's default network for an app is `hola-<deploymentId>_default`, which
sorts after the shared `hola` network, so Docker could answer an app's lookup of
its own internal service (`db`, `api`) with another app's container of the same
name. From this version Hola names the networks it creates for an app
`app-<deploymentId>` (and `app-<deploymentId>_<name>` for networks the package
declares), which sort before `hola`.

**What happens when you upgrade Hola**

- **Nothing at boot.** Running apps keep running on their old network. There is
  no mass recreate, and until an app moves it is as exposed as it was before.
- **An app moves on its next `up`:** a restart, start, upgrade or rollback. That
  one `up` recreates every container of the app (a normal recreate, no other
  downtime; volumes and bind mounts are kept) and the job log says "Moving this
  app to renamed networks". Afterwards Hola removes the app's old
  `hola-<deploymentId>_*` network.
- **"Once" means: until no container of a service `up` starts (in the current
  release, with the profiles the app selects) is on the old network.** A leftover
  container of a service the release no longer has (Hola never passes
  `--remove-orphans`), of a service whose profile is not enabled, or a container
  started outside Hola,
  can keep the old network alive. That does not make later `up`s recreate
  everything. The job log then says "The old network ... was kept" and names the
  containers; remove them (`docker rm -f <names>`; add `-v` only if their
  anonymous volumes are not needed) and the next restart removes the network.
  Hola does not remove them itself.
- **If Docker cannot be asked** whether the app is still on its old network, the
  `up` recreates everything to be safe and removes nothing.
- **One-shot services** (`restart: "no"` init or migrate containers that the app
  waits on with `service_completed_successfully`). A plain `up -d` already runs
  such a service again on every `up`; this change adds no new re-run. What it
  adds is that on the moving `up` they are recreated too: Compose alone would
  restart them in place on the old network, where a migrate that needs the
  database fails.
- **Left under their own names** (so not covered, and still guarded only by the
  install-time check): networks a package marks `external`, names with `name:`,
  or pins with an `ipam` `subnet`.

**Moving a host with many apps, deliberately.** Do not leave the move to happen
whenever an app next restarts.

1. *Before upgrading,* list each app's containers
   (`docker ps -a --filter label=com.docker.compose.project=hola-<deploymentId>`)
   and remove the leftovers, **stopped or running**: containers of services the
   app's current release no longer has, and containers of services in profiles
   the app no longer selects (`up` never moves those, so they would keep the old
   network).
2. Upgrade Hola.
3. *After upgrading,* restart the apps one at a time, at a quiet moment, starting
   with the apps that have one-shot services (they are the ones that fail if
   something is wrong, so you learn early).
4. For each, check the job log shows "Moving this app to renamed networks" once
   and no "was kept" line, and that `docker network ls --filter name=hola-<deploymentId>`
   shows the old network gone.

**Do not downgrade Hola after apps have moved.** The older version does not know
the new names. For an app already on `app-<deploymentId>`, its exited one-shot
containers are restarted in place there, a migrate service that needs the
database fails, and the app stays down; retrying fails the same way. If you must
downgrade, stop then start each affected app: that brings it up on the old
network name again, but it also recreates the containers, and **data kept only
in anonymous volumes is lost** (named volumes and bind mounts are kept). Then
remove the leftover `app-<deploymentId>*` networks that no container uses
(`docker ps -a --filter network=<name>` is empty). Upgrading again repeats the
move.

### Trying pre-release versions of apps

Per-app releases (distinct from the *platform* upgrade above) can follow a
release **channel** other than the default `stable` — e.g. `rc` for a
pre-release build the catalog publishes alongside its stable release. See
[ADR 0005](adr/0005-release-channels.md) for the mechanism and §7 for the
operator model below.

**Enable discovery.** Non-stable channels are hidden from the catalog card,
the install wizard, and the deployments-list filter until you enrol — a
host-level setting, off by default, that only gates what the dashboard shows;
it never changes what channel an already-installed copy follows.

```bash
hola settings prerelease on    # Settings → Pre-release apps → toggle, in the dashboard
```

Once enrolled, an app that publishes a non-stable channel shows a pill on its
catalog card (`Also published on rc`), and the install wizard offers a channel
choice (`Stable (recommended)` / `rc — pre-release`).

**What the pill means.** A pill on a catalog card or a deployments-list row
names a *channel*, but which one depends on context: on the catalog it is
every channel the app publishes; on a deployment row it is whichever is
non-stable — the channel the copy **follows** (its track) if the **running
build**'s own channel is unknown or stable, or the running build's channel
when that's the more informative fact (e.g. a copy that joined `rc`, then left
it, still running an `rc` build). The deployment's Overview page always shows
both explicitly: "Follows: `<channel>`" and "Running `<version>`, a
`<channel>` build."

**Join or leave a channel from an installed copy's Overview tab** — the
Channel block there has one button per published channel not currently
followed (**Join**, shown only while enrolled) and, when the copy follows a
non-stable channel, **Leave** (always available, so you can step back to
`stable` even with discovery off). Leaving is honest about what it does and
doesn't do: the copy keeps running its current build — "Stays on `<version>`
until a stable release at or above it is published" — it does not roll back.
Equivalently from the CLI:

```bash
hola channel <deploymentId>          # show: Follows: rc / Running: 0.11.0-rc.1 (rc build)
hola channel <deploymentId> stable   # leave rc; prints the stays-on note if applicable
hola channel <deploymentId> rc       # join rc (server-side; the wizard/CLI don't gate on enrolment)
```

`hola channel` and the direct API PATCH are metadata-only changes — neither
touches the running version nor enqueues a job:

```bash
curl -X PATCH $HOLA_API_URL/api/deployments/<id> \
  -H "Authorization: Bearer $HOLA_TOKEN" -H 'content-type: application/json' \
  -d '{"channel":"rc"}'
```

The next update check is computed against the new channel immediately; the
currently running version is unaffected until you explicitly upgrade. Once
installed, `hola upgrade <deploymentId>` (no explicit `--app-version`) always
offers the newest version eligible on the deployment's own channel — its own
channel or `stable`, never an unrelated channel. The channel is **sticky**:
promoting or rolling back never changes it, even when an rc deployment takes a
stable release.

**Rehearsing a pre-release in a separate copy.** From an installed copy's
Overview tab, enrolled operators see "Try `<channel>` in a separate copy →"
for each published channel the copy doesn't already follow — it opens the
install wizard pre-selecting that channel. Equivalently:

```bash
hola install hangar --channel rc --as hangar-beta   # a new, channel-differentiated copy
hola install hangar@2.0.0-rc.2 --name hangar-beta  # channel implied by the pinned version
```

For a single-instance app, a **published** channel that no existing copy of that
app follows is a permitted second install without `--allow-multiple` (it still
needs a distinct `--name`/`--as`, since every copy needs its own subdomain).
"Published" means the catalog lists at least one version of that app on the
channel — `hola catalog` shows those as `(channels: rc)`. Any other well-formed
channel name is still installable and followable (it simply tracks the stable
releases), but it does **not** buy a second copy of a single-instance app: that
install is rejected saying the channel has no versions published for the app,
and `--allow-multiple` is what forces it. The same applies whenever the channel's
published-ness can't be established at install time (the catalog was unreachable,
or the app was installed by OCI reference) — the platform fails closed. Every
installed copy's Overview tab lists the app's other copies ("`gitea-rc` (`rc`)
is also installed"), with a muted note when a copy was permitted only by
`--allow-multiple` ("installed with operator override") rather than by
following a distinct published channel; `hola deployments` tags the row with
its channel (`gitea-rc [rc]`).

**What a channel copy tests — and doesn't.** A channel deployment installed
from the catalog starts with **empty data**. It proves the new version boots,
routes, and authenticates — it does **not** prove it migrates your existing
data, because there is none to migrate. Rehearsing an actual data migration on
a real volume needs the deployment seeded from an existing one's snapshot,
which is tracked as a follow-up
([try-hola/hola#429](https://github.com/try-hola/hola/issues/429)) and not
built yet.

**When install hits a conflict.** Installing on a channel an existing
single-instance copy already occupies (or on an unpublished channel, without
`--allow-multiple`) is refused with a message naming the existing copy — the
wizard shows a panel with three choices (switch the existing copy to the new
channel, open it as-is, or install a separate copy on another published
channel); the CLI prints the same server message plus a hint:

```
Failed: 'gitea' is already installed as 'gitea' and follows 'stable'. This app is single-instance.
Hint: 'gitea' (dep_1) already follows stable. Switch it with 'hola channel dep_1 <channel>',
      install a separate copy on another published channel with '--channel <name>',
      or force a second copy with '--allow-multiple --name gitea-2'.
```

An install that was **restoring** gets a restore-specific hint instead (the
channel advice is no route to a restore), because the refusal carries the
restore choice — see
[Restore-on-install](#restore-on-install) above:

```
Failed: 'mealie' is already installed as 'recipes' and follows 'stable'. This app is single-instance.
Hint: restoring from 'mealie-7f61df68' leaves that copy running, so this install is a SECOND live
      copy of the app alongside it — which this app is not marked for. Confirm it deliberately:
      re-run with '--allow-multiple' and a '--name' that differs from the source's.
```

## Troubleshooting

The [compose README](../packages/compose/README.md#troubleshooting) has the full
list. Start with:

```bash
hola doctor                         # this machine, the server, certificates, auth, catalog, failed jobs
hola doctor --host user@your-host   # plus memory, disk, ports and container states on the host
hola doctor --export hola-support.json   # a redacted bundle you review before sharing
```

Every warning or failure comes with what to do next. The support bundle never
contains passwords, tokens, keys or cookies, is shown to you before it is
written, and is never uploaded anywhere.

Common cases:

- **502 from the UI** — the `server` container isn't healthy yet;
  `docker compose logs server`.
- **No TLS cert** — with the default HTTP-01 the host must be internet-reachable on
  port 80. For private/homelab hosts use DNS-01 instead (set `ACME_DNS_PROVIDER` +
  provider credentials in `.env` for a wildcard cert — see the
  [compose README](../packages/compose/README.md#private--homelab-tls-dns-01)).
- **Deployed app not routable** — confirm Traefik is attached to the app's network
  (`docker network inspect app-<deploymentId>` lists `traefik`; the deployment log
  names any refused attachment) and that `/data/runtime/traefik/dynamic.yml`
  contains its router. In `legacy` mode, confirm the app joined the `hola` network.
- **Validate config** — `docker compose config` validates the merged `.env`.

## Security note

The server mounts `/var/run/docker.sock` to run `docker compose` for
deployments. **This grants control of the host's Docker engine (effectively root
on the host).** Run Hola only on a host you trust, keep the admin API key secret,
and never expose the API without auth. The full security model, including what Hola trusts
and its known limits, is in [security/threat-model.md](security/threat-model.md).
