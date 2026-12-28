# Extending Hola

This guide covers the ways to extend Hola: add your own catalog, package your own app,
integrate apps through capability contracts, and drive Hola from scripts through the CLI,
SDK or HTTP API. It describes the code on `main` as of 2026-12-15. That code is merged but
not tagged; the latest tagged stable release is `cli-v0.10.0`.

**Stability:** Hola is in public beta. None of the interfaces below has a compatibility
promise yet. The proposed policy is in [release/POLICY.md](release/POLICY.md#breaking-changes);
the owner has not yet approved it.

## Apps are OCI bundles described by a manifest

A catalog app is a **bundle**: a Docker Compose file plus a `manifest.json`, published as an
OCI artifact in a container registry. The manifest declares the app's parameters, its
routing, its single sign-on integration (`auth`), the capability contracts it provides or
accepts, any elevated grants it needs, and the oldest Hola version it runs on
(`minHolaVersion`).

- **Manifest reference and the authoring guide** live in the catalog repository:
  [manifest reference](https://github.com/try-hola/apps/blob/main/docs/contributing/manifest-reference.md),
  [contributor quickstart](https://github.com/try-hola/apps/blob/main/docs/contributing/quickstart.md),
  [review checklist](https://github.com/try-hola/apps/blob/main/docs/contributing/review-checklist.md).
- **Compose rules.** Hola validates every Compose file against a policy, and checks it again
  at deploy time. It refuses host ports, host namespaces, host devices, added capabilities,
  `env_file`/`extends`/`volumes_from`/`use_api_socket`, and a top-level `include`. Service
  names, `container_name`s and network aliases must be literal ASCII labels. Image tags must be pinned. Bind mounts must be
  literal paths under `${HOLA_APP_DATA}`. A `privileged` service must be declared as an
  elevated grant that the operator consents to
  ([ARCHITECTURE.md](ARCHITECTURE.md#deployment-lifecycle), [security model](security/threat-model.md)).
- **Version floors.** See [ARCHITECTURE.md → Platform compatibility](ARCHITECTURE.md#platform-compatibility-minholaversion).
- **Optional services.** A manifest's `profiles` declare Compose profiles the operator turns on
  at install and can change later on the installed app (`hola profiles`). Every compose call
  gets `HOLA_PROFILE_<KEY>=true|false` for each declared profile, so an always-on service can
  read `${HOLA_PROFILE_OLLAMA:-false}`
  ([ARCHITECTURE.md → Optional Compose profiles](ARCHITECTURE.md#optional-compose-profiles)).
- **Admin role claim.** A `native-oidc` app can declare `auth.oidc.roleClaim`
  (`claim`, plus optional `adminGroup`, `adminValue`, `memberValue`, `scope` and `shape`).
  Hola then adds an Authentik scope mapping that emits `claim` as `adminValue` (default
  `admin`) for members of `adminGroup` (default the platform admin group) and `memberValue`
  (default `user`) for everyone else. `shape` is `string` (the default) or `array`; `array`
  emits a one-element list (`["admin"]` or `["user"]`) for an app that reads roles from a
  groups-style list claim. Any other `shape` value drops the whole `roleClaim`, so no
  mapping is created. Pick a claim name that no other scope mapping emits (for example, not
  `groups`, which Authentik's `profile` mapping already sets).
- **Backup exclusions.** An app that accepts `backup@1` can list `backupExclude`: up to 32
  paths relative to its data root (`${HOLA_APP_DATA}`) that hold only re-creatable data,
  such as a cache or downloadable models. Each entry is a literal path, not a pattern:
  segments of letters, digits and `._@+-` joined by single `/`, never absolute, never `.`
  or `..`, never inside `.hola` (the install markers), and with no whitespace or glob
  characters. An entry that breaks a rule is dropped with a warning and captured as usual,
  and so is one that a symlink resolves outside the data root. The backup provider
  receives the resolved absolute paths in the broker's prepare answer (`exclude`), and
  must match them literally and never resolve symlinks in them. Exclusions only shrink
  new captures: a restore restores whatever the capture holds, so an older capture that
  includes an excluded path restores it. To delete a path on restore, declare it in
  `restore[].discard`. Do not exclude
  anything a restore needs, such as a dump a `preHook` writes or a file a restore `hook`
  reads ([OPERATIONS.md → App backups and coverage](OPERATIONS.md#app-backups-and-coverage)).

## Install from your own catalog, or by reference

```bash
# Add a catalog source (its catalog.json uses the same shape as the official one)
hola source add myorg --url https://example.com/hola-apps/catalog.json --allow-registry 'ghcr.io/myorg/*'
hola source list
hola catalog

# Or install one bundle directly by its OCI reference
hola install ghcr.io/myorg/hola-apps/myapp:1.0.0
```

Each source has an allowlist of the registries its bundles may come from. A source added
without `--allow-registry` refuses every install
([OPERATIONS.md](OPERATIONS.md#fixing-ref_not_allowed-after-the-fact)). Private registries
need a stored credential (`hola registry-cred add`, then `--registry` and `--cred` on
`source add`).

**Signatures.** Hola's own catalog has a built-in trust root. **A custom source has none**:
its bundles are `unverifiable` until you configure `HOLA_SIGNATURE_TRUST_*`
([OPERATIONS.md → Bundle signature verification](OPERATIONS.md#bundle-signature-verification)).
With `HOLA_SIGNATURE_POLICY` unset, a custom source's policy is `optional`: unverified
bundles still install, with a warning. (Hola's own catalog is `required` by default.)

## Capability contracts: how apps integrate

Apps integrate with each other only through **capability contracts** that the server
defines: `auth@1`, `backup@1`, `restore@1`, `push@1` and `container-logs@1`. An app declares
that it **provides** a contract or **accepts** one. The operator consents at install time to
any privilege a provider role brings.

- Design and rules: [ADR 0004](adr/0004-capability-contracts.md), plus
  [ADR 0006](adr/0006-restore-staging-grant.md) for `restore@1`.
- Contracts are **server-defined, not open**
  ([ADR 0004 §3](adr/0004-capability-contracts.md#3-the-server-owns-a-contract-registry-contracts-are-server-defined-not-open)).
  A new contract needs a change to the Hola server; a manifest cannot invent one.
- The registry feed that dashboards use: [ADR 0002](adr/0002-cross-app-integration.md).

## Drive Hola from scripts

**CLI.** `hola --help` lists every command. Add `--help` to any command to see its options.
Many commands accept `--json` for machine-readable output. The CLI reads `HOLA_API_URL` and
`HOLA_TOKEN`, or the file `hola credentials` saved.

**HTTP API.** The server publishes an OpenAPI description at `/api/openapi.json` on your
dashboard origin. Its interactive `/docs` and `/redoc` pages are served by the server
container but are not reachable through the dashboard origin, which forwards only `/api/`
to the server (`packages/web/nginx.conf`). Authenticate with
`Authorization: Bearer <admin key>` or `X-API-Key: <admin key>`. Always send the key as a
header: a cookie-authenticated mutation from outside the dashboard is refused
([OPERATIONS.md → Dashboard session security](OPERATIONS.md#dashboard-session-security)).

**TypeScript SDK.** `@hola/sdk` ([packages/sdk](../packages/sdk/README.md)) is a typed
client that shares its types with the server. It is a **workspace package, not published to
npm** (`"private": true`). Use it from a checkout of this repository.

**Pushing data into an app.** `hola app data push` copies a local directory into a data
directory that an app declares as pushable
([OPERATIONS.md → Pushing bulk data into an app](OPERATIONS.md#pushing-bulk-data-into-an-app)).

## MCP: what exists and what does not

- **What exists:** some catalog apps run their own MCP server. Hola routes it like any other
  app endpoint, except that a fresh install of Omnigraph 0.2.0 or Hindsight 0.3.2 closes it by
  default (their MCP access setting reopens it; an upgraded install keeps it open). Two examples
  are Hindsight (`/mcp/<bank>/` on the app's address) and Omnigraph. See their manifests in the catalog repository, and the worked example in
  [TAILSCALE_INGRESS.md](TAILSCALE_INGRESS.md#worked-example-an-agent-calling-omnigraphs-mcp-endpoint)
  (Tailscale is **experimental**). This is a *direct app endpoint*: it is the app's own address,
  path and credential, and Hola does not narrow it.
- **What is experimental:** a platform-level MCP endpoint that aggregates apps' tools (spec 002).
  Its code and operator surfaces are in the server behind switches that are off by default
  ([mcp-clients.md](mcp-clients.md)). It has not passed release qualification and is not shipped
  as a supported feature.
- **Declaring an endpoint for the platform endpoint (`mcp@1`, not shipped).** A bundle that wants
  to take part in the unshipped platform endpoint lists `"mcp@1"` in `accepts` and adds an `mcp`
  array (1 to 8 entries) to its manifest, with a `minHolaVersion` floor. Declaring exposes
  nothing: the operator must enable MCP, consent per endpoint and grant tools through a profile.
  Each entry has:
  - `id` (`[a-z0-9]{1,16}`, unique in the block), `transport` (`streamable-http`), `service` (a
    single-replica compose service on the default network), `port` and `path`. The path is a
    fixed grammar of literal segments and `{name}` placeholders (at most two); no scheme, host,
    query or fragment can be written.
  - `params`: for each placeholder, `{ "env": "<KEY>" }` naming a non-secret `defaultEnv` entry
    whose value fills it. A value that does not match the segment grammar makes the endpoint
    unconsentable.
  - `auth`: `{ "mode": "none" }`, or `{ "mode": "bearer", "secretEnv": "<KEY>" }` naming a
    `defaultEnv` entry with `isSecret: true` and a non-empty value. For `bearer`, every call
    through any granted profile uses that credential, and Hola cannot narrow what it can do, so
    give it the least privilege the app can.
  An entry with any other key is dropped. This is experimental and not shipped as a supported
  feature; the full shape is `specs/002-mcp-aggregation/contracts/mcp-manifest-block.md`, and the
  apps catalog schema accepts the block.
- `docs/MCP_VM_TESTING.md` is about the maintainers' own test tooling (an MCP server for
  driving Proxmox VMs). It is not a Hola feature.
