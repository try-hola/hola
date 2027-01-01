# CLAUDE.md

Guidance for working in this repository.

## What Hola is

Hola is a self-hosted app-deployment platform: a browsable **catalog** of apps that
install as **Docker Compose** stacks, orchestrated by a server and routed by
**Traefik**. Apps become reachable at `<app>.<HOLA_BASE_DOMAIN>`. Optional **SSO**
(Authentik) auto-provisions per-app auth on install.

## Monorepo layout (Bun workspaces, `packages/*`)

- **`server`** — the orchestrator API (Bun). Owns the deploy lifecycle, catalog,
  drafts, Traefik routing, and the auth provisioner. Most logic lives here.
- **`web`** — the SPA dashboard (Vite/React). Single origin: nginx serves it and
  proxies `/api` to the server.
- **`shared`** — types + the compose validator (`@hola/shared/compose-validate`)
  shared across packages.
- **`sdk`** / **`cli`** — typed client and CLI against the server API. The CLI is
  the only thing released as a binary (`cli-release.yml`, on `cli-v*` tags).
- **`compose`** — the production Docker Compose stack (Traefik + web + server,
  plus an optional Authentik profile) and `scripts/install.sh`.

## Commands

- `bun run typecheck` · `bun run lint` · `bun run build` — across all packages.
  Web's `typecheck` invokes **all three** of its TS projects explicitly
  (`tsconfig.app.json`, `tsconfig.node.json`, `tsconfig.test.json`); a bare
  `tsc --noEmit` there checks **nothing** (see F13 below).
- `bun run test` — server, web AND cli suites (`test:server` / `test:web` /
  `test:cli` run one each). The CLI was missing from this gate until #505: it is
  the only package released as a binary, so it was the one with no CI coverage.
- **Integration tests** (`*.it.ts`) are **excluded** from the default suite and
  **gated on a reachable Docker daemon** (`describe.skipIf(!dockerOk)`). Run via
  `bun run test:integration`. Some boot real Authentik (slow: image pull +
  migrations). The MCP gateway/adapter/Authentik suites need root and run via
  `bun run test:integration:root` (CI runs it under sudo).
- **Harness selftests**: `bin/**/*.selftest.sh`. These are offline, stubbed, and take seconds. CI runs them on PRs that touch `bin/**`, in `harness-selftest.yml`. Run them yourself after changing any `bin/` script: `for t in $(find bin -name '*.selftest.sh'); do bash "$t" || echo "FAIL $t"; done`.
- Always run typecheck + lint + test + build before opening a PR. Note: CI's
  typecheck has caught issues the local run missed after a lint auto-fix — re-run
  typecheck after lint fixes.
- `bun audit` — the dependency advisory check. **Not `npm audit`**, which fails
  `ENOLOCK` here: this is a Bun workspace with no npm lockfile. The rule is a
  hard **zero advisories on `main`**; CI enforces it in a separate workflow
  (`audit.yml`) that runs on dependency-manifest PRs and weekly, deliberately
  **not** on every PR. Policy, how to fix one, and the exception procedure:
  `docs/DEPENDENCY_AUDIT.md`.

## Architecture notes that matter

- **Traefik is the default ingress.** Apps have **no host ports**; the server emits Traefik
  file-provider config (`/data/runtime/traefik/dynamic.yml`) and attaches Traefik to
  each routed app's own default network (spec 012; `legacy` isolation mode joins the
  ingress service to `hola` instead). The compose **validator rejects
  host ports** and requires pinned image tags. The one exception is the opt-in,
  platform-injected private Tailscale companion (spec 010, below).
- **Compose policy is enforced twice (F02).** The validator refuses
  privilege-bearing service keys (host/foreign namespaces, `devices`, `cap_add`,
  `group_add`, widening `security_opt`, `env_file`, `extends`, `volumes_from`,
  `userns_mode`, `sysctls`, `cgroup_parent`, `runtime`, `use_api_socket`,
  file-backed top-level `secrets`/`configs`, top-level `include`) and requires bind sources to be **literal** paths under
  `${HOLA_APP_DATA}` — containment is proved against literal segments, so an
  interpolated suffix is unprovable and refused. No bind source may sit inside
  another, in one service or across services (`NESTED_BIND_SOURCE`; identical
  sources are allowed), because Docker re-resolves sources on restarts it
  performs itself, with no server check in between. `privileged` only WARNS: two
  shipped catalog apps (gitea, running-man) run dind sidecars. Then
  `materializeCompose` → `assertResolvedMountsContained` re-checks the
  configuration Compose actually resolved (`composeConfig`) against the app's
  data root plus the platform's own granted mounts, before `composePull`, and
  fails the deploy rather than creating containers. The platform's own
  injections (`hola-docker-proxy`, apps-data, restore-staging) are added
  **after** validation, so validator rules never apply to them — the
  deploy-time gate allows them only when the matching grant was consented to.
- **Service names collide on the shared `hola` network (#622).** Compose adds the
  service name and `container_name` as a DNS alias on every network a container
  joins and cannot omit it per network; Docker answers a name from the first
  network, in lexical order of NETWORK name, that has it (measured with real
  Docker, not documented; `hola-network-aliases.it.ts` pins it). Compose's
  default network `hola-<id>_default` sorts AFTER `hola`, so an ingress or
  provider container's own internal sibling could resolve to another app's
  container. `materializeCompose` therefore ends with `isolateProjectNetworks`
  (`compose-network.ts`): the default network becomes `app-<id>` and each
  declared one `app-<id>_<net>`, which sort before `hola`, so an app's own
  names always win. Keep any new network Hola creates for an app under that
  prefix, and anything an app must be able to resolve ahead of `hola` too.
  Networks with `external`, `name:` or an ipam `subnet` are not renamed
  (`networkNotRenamedReason`). Existing apps move on their next `up`, which runs
  with `--force-recreate` only while a container of an ACTIVE service (no `profiles:`, or a selected one) is still on
  the old network, or Docker cannot be asked (`legacy-networks.ts`; orphans, inactive-profile and
  foreign containers never force it, they are named in the job log) (Compose recreates running containers on a network
  rename but restarts exited `restart: "no"` one-shots in place, on the old
  network); `removeLegacyProjectNetworks` then removes the old `hola-<id>_<net>`
  only when no container in any state references it. Before that `up`, Hola
  itself creates each renamed network whose old one exists
  (`prepareRenamedNetworks`, #741), with the resolved compose definition and the
  project's Compose labels: Compose v5 treats the rename as its own, removes the
  old network during `up` (under exited containers too), and fails the whole `up`
  when a container it does not manage still runs on it (Docker answers 403, which
  Compose 5.7 does not tolerate). An existing labelled network is reused by
  Compose 2.40 and 5.7 alike, leaving the old one to Hola. A definition `docker
  network create` cannot reproduce is never trimmed: that network is left to
  Compose and named in the job log. The integration file passes under both
  versions; check it against a new Compose major. The second layer is
  `hola-network-names.ts` (`holaNetworkNames`, kept in step with the attach
  helpers): `createFromDraft` refuses a NEW install for a reserved platform alias
  or another deployment's id, and for names that would take over, or be taken
  over by, an installed app's while that app is still `exposed` (legacy network,
  or a network Hola does not rename; otherwise only a warning)
  (`HOLA_NETWORK_NAME_COLLISION`, 409); promote and rollback refuse (same 409,
  at request time, both isolation modes) only a platform name, another
  deployment's id, or a name the validator's DNS rules refuse; restart only logs
  and writes to the job log, so a running app is never failed by it. The
  validator reserves the platform aliases and the `hola-`/`authentik-` prefixes
  in every DNS name a service declares (service name, `container_name`,
  `hostname`, `networks.*.aliases`), refuses dotted and deployment-id-shaped
  names and any name that is not a literal ASCII label (`${VAR}`, which Compose
  resolves after validation, or a non-ASCII letter: Docker lowercases names per
  code point, so U+0130 compares as `i`; `normalizeDnsName` folds the same way), allows `hostname` only equal to the service name, refuses
  `domainname`, and reserves the network name `hola`. `hostname` counts as an
  own name in `holaNetworkNames`. The attachment reconciler judges the names
  Docker records on the app network (`DockerService.networkEndpoints`: hostname,
  aliases, DNSNames), not the compose, and refuses (detaching) on a platform,
  dotted or non-ASCII name, another existing deployment's routing name, or when
  it cannot read them. It does not refuse the id SHAPE: that rule is the
  validator's, for new releases, so an older release named like
  `backup-20240101` is not taken off its route.
- **Deploy lifecycle is async.** `createFromDraft`/`promote`/`rollback` enqueue a
  job; the actual `docker compose up` runs later in `RealDeploymentService.runLifecycleJob`.
  Per-deploy work (auth provisioning, env injection) belongs there, not at create time.
- **Services use a Real/Mock pair** registered in `services/simple-factory.ts`
  (test/dev → Mock, production → Real). Follow that convention for new services.
- **Catalog → deploy.** The **only** catalog is the remote one at
  [`try-hola/apps`](https://github.com/try-hola/apps) (the default
  `HOLA_CATALOG_URL`). There is **no bundled/built-in catalog** in this repo —
  `RealCatalogService` fetches the remote `catalog.json`; app compose/manifest
  live in OCI bundles pulled via `oras`. Per-app metadata (incl. the `auth`
  block) comes from the bundle `manifest.json`, not `catalog.json`. The catalog
  is empty when `HOLA_CATALOG_URL` is unset/unreachable (no fake-app fallback).
  `MockCatalogService` (test env) is an empty catalog; tests inject their own
  stub when they need catalog data.
- **Cross-app integration (ADR 0002).** An app declares capabilities in its
  manifest `consumes` array and the server reconciles a generic primitive at
  deploy time — never per-app/format-specific logic. `app-registry` → the server
  writes `registry.json` (installed apps) into the app's data root, and into its
  `app-registry/` sub-directory (the one a bundle mounts), on app-set
  change (a bundle bolt-on renders it, e.g. Homepage's dashboard). `apps-data` →
  the server injects a **read-only** identity mount of the apps root
  (`materializeCompose` → `compose-mounts.ts`), granting a trusted app (e.g. the
  `backrest` backup app) read access to all app data. `apps-data` is **no longer
  requestable this way** (see F06 below) — ADR 0004 §4 made it the provider grant
  of `backup@1`, and a manifest still declaring it is refused at install;
  `app-registry`, which publishes a feed into the app's own data root and grants
  nothing cross-app, is unaffected.
- **Capability contracts (ADR 0004; cardinality + container-logs in spec 004).**
  A contract names a two-sided integration: a **provider** performs it
  (`provides`), **acceptors** opt in to being a subject (`accepts`). Acceptor
  participation is a **list** — an app with two stateful services declares two
  participations, each with its own `id` and hooks (`backupParticipations()` in
  `@hola/shared/contracts` is the one reader; a legacy singular `backup` block
  normalises to one participation named `default`). A contract has **one
  provider per host**, enforced at `createFromDraft` before any state is
  created (`assertProviderAllowed`); a second install providing an
  already-provided contract is refused (`PROVIDER_EXISTS`), and a legacy pair
  is flagged (`providerConflict`) rather than auto-resolved. Every contract
  declares a **participation mode** — `declared` (`auth@1`, `backup@1`,
  `push@1`) or `implicit` (`container-logs@1`: every non-provider install is a
  subject by virtue of running, nothing to accept). `container-logs@1` is the
  first app-provided **provisioned** contract: on consent, materialisation
  injects a redacting Docker-API proxy sidecar (`hola-docker-proxy`, run from
  the server's own image) plus `DOCKER_HOST` into the provider's compose,
  exposing container list/logs/events and a field-redacted inspect only — never
  the raw socket. Every app container also carries `sh.hola.app`,
  `sh.hola.deployment`, `sh.hola.name` labels (`applyPlatformDefaults`) so a
  collector groups logs by app with no per-app configuration. **Consent freezes
  the privilege, not just the ref (#496).** `createFromDraft` records both the
  consented refs (`grantedContracts`) and the `ProviderGrantKind`s they implied
  at consent time (`grantedPrivileges`); materialisation grants
  `resolveGrantKinds` — the live table's kind for each consented ref
  **intersected with** the recorded set — so changing a shipped contract's
  `providerGrant` cannot widen an existing install (the new kind is dropped and
  warned about, naming the deployment, the ref and both kinds). A record
  carrying refs but no privileges is pre-#496 and is backfilled once from
  today's table, then held. A privilege reaches a container by exactly two
  routes — consented (`grantedPrivileges`) or migrated-legacy
  (`legacyGrantedPrivileges`, F06); a manifest alone is never one of them.
- **The legacy apps-data declaration is not a self-service grant (F06).**
  `materializeCompose` had a compatibility branch honouring ADR 0002's
  `consumes: apps-data` straight off the active manifest, so **any** bundle —
  including one installed today — could take a read-only identity mount of the
  whole apps root from one manifest line, with nothing shown to the operator but
  a server-side `warn`. That root holds every app's data root *and* the sibling
  `.hola/<id>/` environment records, which carry secrets (#478), so this was
  cross-app credential access on self-declaration. The shim's own comment named
  the condition for its deletion ("once the catalog has shipped `provides:
  backup@1`"), which the catalog now meets — but deleting it outright would
  silently un-mount a backup app installed *before* that, and a backup that
  quietly stops covering things is the failure the contract model exists to
  prevent. So the behaviour is kept and the **self-service** removed, in three
  parts. (1) `createFromDraft` **refuses** a new install whose finalized manifest
  declares the capability (`LEGACY_CAPABILITY_REFUSED`), naming `backup@1` —
  refused rather than silently unmounted for the same reason
  `GRANT_CONSENT_REQUIRED` refuses: an app that asks for cross-app data and is
  quietly given none looks healthy and protects nothing. (2) A **one-shot
  migration** (`migrateLegacyAppsDataGrants`, shaped after #496's backfill) runs
  at the first rehydration after the upgrade — the deployments in the map at that
  instant *are* the pre-existing ones — and stamps each qualifying record with
  `legacyGrantedPrivileges: ['apps-data']`. It is fenced by a persisted marker
  (`config/legacy-apps-data-migration.json`) written **before** any record is
  touched: the fence, not the per-record condition, is what stops a `promote`
  onto a legacy-declaring release from being stamped on a later boot (`promote`
  has no consent step of its own), and marker-first is the fail-closed order — a
  crash costs an install its mount (loud, recoverable) rather than handing out
  privilege. (3) Materialisation grants the legacy route only on `stamp ∩ what
  the active release still declares`, so it **decays**: once the app runs a
  release declaring `provides` instead, consent is the only way back in. The
  privilege is surfaced for the first time as
  `DeploymentContracts.legacyGranted`, rendered as its own "Legacy grants" row on
  the detail page — deliberately never folded into "Grants", because nobody
  consented to it.
- **Auth/SSO (Authentik).** `ProvisionerService` (`services/core/provisioner.ts`)
  provisions per-app auth at deploy time for three modes declared in the app
  manifest's `auth` block: `native-oidc` (env injection and/or a post-deploy setup
  command for CLI/DB-configured apps like Gitea), `forward-auth` (Traefik gate via
  Authentik's embedded outpost), and `native-ldap` (per-app bind accounts). The
  interface is platform-agnostic (an Authelia+LLDAP backend is tracked in #88). The
  server self-bootstraps a least-privilege scoped token from an admin bootstrap
  token. Authentik is the **default** — `hola init` always sets
  `HOLA_AUTH_MODE=authentik` (a compose profile); `none` remains an internal
  dev/test mode, not an install-time choice.
- **Secret-read authorization (F03).** Every unmatched GET names no capability —
  the operator model is "if you hold a key to this host, you may read it"
  (`authorizeRequest`) — but the env-bearing reads used to carry each app's
  database password in plaintext, so the read-only set an authenticated
  non-admin OIDC user gets was in practice full credential access. Reading
  configuration and reading credentials are now separate grants: `read:secrets`
  (held by `*`/admin, absent from `READONLY_CAPABILITIES`) gates the secret
  VALUES, enforced where the response is shaped rather than as a route
  capability, so the configuration view stays readable while the credentials do
  not. Three surfaces go through it — `GET /api/deployments/:id/config`,
  the draft (`GET /api/drafts/:id` and the create, PATCH and finalize
  responses, #671), `GET /api/settings`'s `systemEnv` — via
  `canReadSecrets(req)` + `redactSecretEnvValues`, which blanks the value and
  sets `valueRedacted: true` (a genuinely empty secret is otherwise
  indistinguishable). The check is `principalHasCapability`, decided from the
  principal alone and deliberately NOT `AuthService.hasCapability`: both
  implementations blanket-allow when auth is off, which would make the rule
  unobservable in exactly the configurations a test can construct. `valueRedacted`
  is also a WRITE-side instruction — the merge reads it as "no new value
  supplied" and keeps the stored secret (`hardenAppEnv`/`mergeAppEnv`;
  `restoreWithheldEnvValues` for the full-replace `systemEnv` PATCH) — because
  the read and the write are the same rows, so redacting an editable surface
  would otherwise turn the next save into a secret-wiping write.
- **Cookie mutations prove same-origin intent (F04).** Apps live at
  `<app>.<HOLA_BASE_DOMAIN>` and the dashboard at `HOLA_DOMAIN`, which are
  **same-site, not same-origin** — so `SameSite=Strict` on the admin-key
  session cookie never stopped a compromised app page from posting to the API
  with the operator's cookie attached, and a `text/plain` POST is CORS-simple
  (no preflight, no response header that can stop the mutation executing). The
  rule keys on **how the request authenticated**, never on "is this a
  mutation": `resolveCredential` (middleware/auth.ts) is the one place the
  credential's `source` is decided — `header` (`Authorization`/`X-API-Key`),
  `cookie`, or dev-only `query` — and `createOriginGuardMiddleware`
  (middleware/origin-guard.ts, ahead of the auth middleware so it also covers
  the public `POST /api/auth/logout`) refuses a **mutating** request whose
  source is `cookie` unless `Sec-Fetch-Site` is `same-origin`/`none`, `Origin`
  is present AND names a trusted host, and the `Content-Type` is
  `application/json` or `multipart/form-data` (the draft upload route). Trusted
  = `HOLA_DOMAIN` ∪ `HOLA_TRUSTED_ORIGINS` ∪ **the request's own `Host`** — the
  last makes the rule work unconfigured without failing open, because comparing
  `Origin` to the `Host` it was addressed to *is* the same-origin check and a
  sibling app's origin never equals the dashboard's host. Header-authenticated
  callers (CLI, SDK, contract-broker `curl` from catalog containers) pass
  through untouched and are never asked for an `Origin`; reads are out of scope
  (SSE is a cookie-authenticated `GET`). The cookie is `__Host-hola_session`:
  the prefix (which requires `Secure`, `Path=/`, no `Domain`) is what stops a
  sibling subdomain *setting* it, since cookies scope by domain, not origin. The
  pre-F04 name is never read, only expired. There is deliberately **no CSRF
  token** — it would duplicate a check the browser already makes unforgeably and
  would not address the cookie's value being the reusable admin key itself
  (opaque server-side sessions, #525).
- **Bundles are not claimed verified unless they were (F05).** `verifySignature`
  used to run `cosign version` and return `{ verified: true }` — it never
  checked a signature, identity, key or digest, and its one admission was a
  **debug** line. The failure mode was **inverted**: cosign *absent* →
  `verified: false` → `required` failed closed; cosign *present* →
  `verified: true` → `required` passed having verified nothing. Installing
  cosign, exactly the remediation an operator performs when `required` starts
  failing, is what converted a safe error into a false pass, so the posture
  degraded the more diligent the operator was. A boolean also cannot express
  "nothing was checked", and that conflation *was* the bug: the outcome is now a
  three-state verdict (`bundle-signature.ts`) — `verified` (a signature over
  **this manifest digest** matched the configured trust root), `unsigned` (a
  determinate negative: no signature the trust root accepts), `unverifiable` (no
  trust root, no resolvable digest, cosign missing, registry unreachable — never
  success). Verification is pinned to `<repo>@sha256:…`, never the mutable tag.
  There is deliberately **no default trust root** (`HOLA_SIGNATURE_TRUST_KEY`, or
  `HOLA_SIGNATURE_TRUST_IDENTITY` + `_ISSUER`): a hardcoded key or identity would
  look like verification while proving nothing about who signed. The gate now
  runs on the **cache hit** as well as the fresh pull — the old placement meant
  tightening the policy on a host with a warm cache enforced nothing (the cache
  path was never "trusts file presence": it re-resolves the remote digest and
  re-pulls when stale; the gap was that policy was never *evaluated*). Provenance
  lives in the server-owned `BundleVerificationStore` (`cache/bundles/@verification/`,
  never inside a bundle directory; a fresh pull resolves once and pulls
  `<repo>@sha256:…`), **only ever a `verified` verdict**, reused only while both the bundle's
  digest and the trust material's fingerprint (the key's **content**, so an
  in-place rotation invalidates it) are unchanged; a negative is re-evaluated
  every pull and can never go stale into a false refusal. Policy meaning:
  `none` = nothing attempted, `optional` (default) = report and warn but never
  block, `required` = only `verified` installs. Said plainly: **the only catalog
  signs nothing**, so `optional` today gates exactly like `none` and `required`
  refuses every install — the honest fail-closed outcome, not a startup refusal
  (the setting only affects pulls, and taking the host down would remove
  start/stop/logs/backup for apps already installed; `required` is also
  satisfiable in principle, so refusing to boot would forbid the correct
  configuration too). The stock image still ships **without** cosign: no longer
  because it is harmful, but because there is nothing signed for it to check.
  An unrecognised `HOLA_SIGNATURE_POLICY` resolves to `required`, not the
  default — it used to be a blind cast that behaved as `optional`, so a typo
  downgraded the host silently. The one other place the product *said*
  "verified" was the catalog-source badge — `CatalogSourceTrust = 'verified' |
  'custom'` is a provenance label ("Hola's own catalog") that predates any
  signature work, so the dashboard now renders it as **first-party** (wire value
  unchanged). Catalog signing is #527; surfacing the verdict beyond the server
  log is #528. **Spec 013 supersedes two points above:** the official `hola` source
  now has a built-in trust root (`config/official-trust.ts`; custom sources still
  get none), and the server image now ships cosign v3.1.6, checksum-verified.
  **Superseded again on 2026-12-20 (spec 013 clarification):** the catalog is now
  signed, and the effective policy is resolved PER BUNDLE by
  `resolveEffectiveSignaturePolicy` (`bundle-signature.ts`): `HOLA_SIGNATURE_POLICY`
  unset → `required` for exactly the bundles the official trust root judges
  (`resolveBundleTrust(...).trustSource === 'official'`), `optional` for everything
  else; set → that value for every source; malformed → `required` for every source.
  Every `BundleSignatureRecord` carries `policySource: 'default' | 'operator'`, and a
  `SIGNATURE_VERIFICATION_FAILED` names the override. The Compose stack now passes
  `HOLA_SIGNATURE_POLICY` / `HOLA_SIGNATURE_TRUST_*` through (it did not before, so
  every existing install ran `optional`); never write an explicit default into a
  generated `.env`, or the per-source default stops applying.
- **Release and catalog artifacts are signed and verified (spec 013).** Keyless
  Sigstore, issuer `https://token.actions.githubusercontent.com`; identities are
  defined once (`packages/cli/src/lib/trust/identities.ts`,
  `packages/server/src/config/official-trust.ts`) and quoted in
  `docs/release/ARTIFACT_TRUST.md` — change them there together. The CLI verifies the
  signed `SHA256SUMS` in-process against an embedded Sigstore root before it renames,
  re-execs or extracts anything: `required` by default, `failed` (checksum, signature,
  identity) is never overridable, `--allow-unverified` is a per-invocation flag only
  (never an env var). Versions are immutable: the release workflow refuses an existing
  image tag or a release with assets (never `--clobber`), `:latest` moves only for a
  stable version, and the apps push script refuses different bytes under an existing
  version. The bundle verdict is recorded on the RELEASE (so it follows rollback) and
  served as `signature` with `trustChanged`; never render `unverifiable` as a failure
  nor say "verified" for anything but `verified`. Workflows stay SHA-pinned with a
  read-only default token (`workflow-hardening.test.ts`).
- **Destructive transitions prove they are safe, and one deployment runs one
  operation at a time (F09 + F10).** These are one fix, not two. F09's gaps were
  each a destructive step taken without the proof it needed: the data-aware
  rollback **discarded `composeDown`'s result entirely** and then wiped the data
  root (the comment directly above it asserted the invariant the code did not
  enforce); uninstall logged `compose down reported a failure … continuing with
  teardown` and went on to remove the storage tree and the app data root; and
  `restoreTarGzInto` was `rm -rf dest` → `mkdir` → `tar -xzf`, destroying the
  destination **before** anything proved the archive extracts. But a
  point-in-time check is worth nothing while a second job can act on the same
  deployment: adding the missing `composeDown().success` check only moves the
  window, because a concurrent `start` can bring the containers back up between
  the check and the wipe. So F10 is the other half. **Serialization lives in the
  job queue**, partitioned by `deploymentId` (`DeploymentLocks` in `jobs.ts`):
  `tick()` skips — rather than waits on — a job whose deployment is busy, so one
  app's work never overlaps while other apps keep running in parallel up to
  `maxConcurrency`. A global lock would pass a naive serialization test and
  destroy fleet throughput, which is why `work for a DIFFERENT deployment still
  runs in parallel` is a test on both sides of the fix. Work that **bypasses the
  queue** — `deleteDeployment`'s in-line teardown, `promote`'s pre-upgrade
  capture, which runs the app's `backup@1` preHooks in its live containers —
  takes the same lock through `jobService.runExclusive`. **Queue vs reject is
  per-action, deliberately:** `start`/`stop`/`restart` name no release and
  destroy nothing, so they queue; `promote`/`rollback`/`delete` are decided
  against a release pointer or a data set the in-flight job is about to change,
  so they refuse with `409 DEPLOYMENT_BUSY` (`details.code`, same shape as
  `PROVIDER_EXISTS`/`ALREADY_INSTALLED`) rather than silently re-aiming. Restore
  is now **staged**: extract into a platform-owned scratch dir, assert non-empty,
  rename the original aside, land the new tree, and only then drop the original —
  failure at any point leaves the data exactly as it was. That scratch dir is
  deliberately **not** `HOLA_RESTORE_STAGING_ROOT` (spec 008): that one is a
  *writable mount handed to a catalog container*, and putting the single
  surviving copy of an operator's data root inside a third-party app's mount
  mid-swap is the opposite of the isolation it exists to provide. Since
  teardown now refuses, **force removal is a separate explicit operation** —
  `DELETE /api/deployments/:id?force=true`, `hola uninstall --force`, and a
  "Force remove" the dashboard offers *only after* a stop-failure refusal — or a
  wedged container would have converted a data-loss bug into an unremovable
  deployment. Force skips the busy check and does **not** wait for the lock (a
  stuck job holds it forever, which is the situation force exists for).
- **A snapshot that was never taken is now a refusal, not a log line (#524).**
  Two *individually defensible* best-effort behaviours composed into silent data
  loss: `promote` warned-and-continued when an explicitly requested
  `snapshot: true` capture failed (fail-closed applied only to the packager's
  `preUpgradeBackup: required`), and `restoreAppDataSnapshot` then found nothing,
  restored nothing, and let the job report **`completed`**. The operator asks for
  a snapshot and silently gets none; later asks for a data-aware rollback,
  silently gets none, **and is told it succeeded.** Both halves are closed: a
  requested snapshot that fails now fails the promote (operator-visible change —
  `snapshot: true` is *this operator's* instruction for *this* upgrade, not the
  packager's default for everyone), and a rollback with no snapshot for its
  target fails the job. "No app data to capture" is a third, legitimate outcome
  and is now **recorded** (`meta.json` with `empty: true`) rather than being
  indistinguishable from "never captured" — the two have opposite correct
  behaviours at restore time. The intermittent CI failure this was diagnosed
  from had a **different** root cause in the same neighbourhood, and it is fixed
  too: `rollback()` enqueued the job **before** `promoteRelease` moved the
  pointer, and `runLifecycleJob` resolves the release to materialize from that
  pointer — a footrace the job won under CI load, re-materializing and re-marking
  the release being rolled *away from*. The promote now happens first (matching
  `createFromDraft`/`promote`), and a second, independent guard in
  `runLifecycleJob` refuses when a job's recorded target release is no longer the
  active one, so reverting the ordering yields a failed job rather than a lie.
- **A rollback across a one-way upgrade must say how it treats the data
  (#584).** Data-aware rollback (`restoreData`) existed in the server but no
  client could send it, so rolling back a migrating upgrade (Gitea 1.27 ← 28)
  was always image-only and crash-looped on the migrated database. Now
  `rollback` judges the range (target, current]: if any release this
  deployment ran in it declares `upgrade.preUpgradeBackup: "required"` or
  `breaking: true` **and that block is not the target's own** (`assessRollback`
  → `oneWayBoundaries` → `RollbackBoundary` `one-way`), a request
  with neither `restoreData` nor an explicit `imageOnly` is refused **before
  anything moves** — 409 `ROLLBACK_REQUIRES_DATA_RESTORE`, `details` carrying
  `snapshotAvailable` and `boundaryVersions` so clients can name the way
  forward. The "not the target's own" clause is load-bearing: the catalog
  copies a major's `upgrade` block onto that major's patch bumps (uptime-kuma
  2.0.2/2.0.3 both `breaking: true, required`), so counting every declaration
  refused 2.0.3 → 2.0.2 — a rollback crossing no migration — and pushed
  `--restore-data`, which discards the operator's changes. An identical block
  (normalised: `breaking`, `preUpgradeBackup`, `minFromVersion`, `waypoints`;
  absent ≡ default) **on the same major** is a migration the data had already
  crossed before the target ran; a different major with the same block is a
  new one. `unknown` (versions unreadable, a pre-manifest record) is never
  refused: a refusal needs evidence. The same assessment rides the detail read
  as `rollbackTarget`, whose default target comes from the same
  `defaultRollbackTargetId` the request uses — the newest release on a
  **different version** than the active one, not merely the newest other
  release (after upgrade → rollback → upgrade-again that was the first copy of
  the active version) — so the dashboard's restore checkbox (pre-ticked exactly
  for `one-way` + snapshot) and the server's refusal cannot disagree.
  `restoreData` with no snapshot still fails in the job (#524). Rollback also
  syncs `version`/`icon` to the target via the helper `promote` uses
  (`syncReleaseDisplayFields`, #585) — at request time with the pointer, not on
  job success, so a failed job's record names the release it now points at.
- **Catalog packaging rule: ship every new one-way data migration as a bundle
  MAJOR bump (try-hola/apps).** This follows from the "not the target's own"
  clause above. Within one major, the rollback guard reads a copied `upgrade`
  block as "no new migration". Example: the bundle is at 2.0.2 with
  `{breaking: true, preUpgradeBackup: "required"}`, and a 2.0.3 patch carries
  the same block but its upstream image migrates the database again. A plain
  rollback from 2.0.3 to 2.0.2 is then **allowed** (`boundary: none`), and the
  app crash-loops on the newer schema, which is the Gitea failure #584 fixed.
  The guard cannot tell the difference, because no manifest field says which
  origin versions a migration applies to. So when an upstream bump migrates
  data in a way the previous image cannot read (one-way DB migrations, the
  "database is for a newer version" class), bump the **bundle major** and give
  it its own `upgrade` block (`preUpgradeBackup: "required"`, plus
  `breaking: true` when it is). Hola's semver describes impact on the Hola
  user, so a one-way migration is a major even when upstream calls it a minor
  or patch. Patch bumps that change no schema may keep copying the major's
  block; that is what keeps patch rollbacks within a major from being refused.
  If a one-way migration ever has to ship inside a major, its `upgrade` block
  must differ from every earlier release of that major. Changing only
  `upgradeNotesUrl` does not count, because the comparison ignores it.
- **A capture proves it produced an archive (F15).** `tarGzipDir` treats `tar`
  exiting 1 as success **on purpose**: archiving a *live* data root races the
  app's own writes, and a file changing or vanishing between tar's stat and read
  is a soft error that still yields a complete, crash-consistent archive — the
  contract of this snapshot (#284/#121). The bug was never the tolerance, it was
  the **absent post-condition**: tolerating exit 1 meant tolerating *any*
  exit-1 outcome, including ones that wrote no file at all. The observed case is
  a non-GNU `tar` — libarchive's `bsdtar`, which macOS ships as `/usr/bin/tar` —
  refusing the GNU-only flags (`--warning=no-file-changed`,
  `--ignore-failed-read`) with "Option … is not supported", exiting **1**, and
  creating nothing; the snapshot was then recorded with `sizeBytes: 0` and the
  loss surfaced only at rollback. So the exit code no longer decides alone:
  `>= 2` is fatal as before, while 0 and 1 are **provisional** and the archive
  must then exist, be non-empty, and **list** (`tar -tzf`) with at least one
  member. Listing rather than stat'ing is what catches a *truncated* archive (a
  capture killed by ENOSPC) that a size check waves through; measured on GNU tar
  1.35, verifying a 400 MB incompressible root costs 2.3 s against 12.8 s to
  create it (+18%), and is bounded by decompression throughput, so it is never
  worse than the capture it follows. The flag set is **chosen per
  implementation** (`tar --version`, probed per call — a process-lifetime cache
  would make the answer depend on which snapshot ran first) rather than assumed:
  GNU tar needs `--ignore-failed-read` (without it a file that vanishes mid-read
  is exit **2**, fatal), bsdtar needs neither flag and already behaves the way
  those flags make GNU tar behave. Detection failing answers "not GNU", which
  selects the portable set — the post-condition backs it up either way.
  Production is Linux/GNU, so this is primarily a **developer-environment**
  concern, and the choice is deliberate: a macOS developer now takes real
  snapshots instead of merely failing loudly. `writeSnapshotMeta` deletes the
  snapshot directory when the capture throws, so a failed upgrade leaves no
  metaless debris. Not covered: a macOS CI job to exercise the other supported
  host platform (#549), and verifying the archive's *contents* rather than its
  readability.
- **Startup recovery reconciles before it resumes (F11).** `ensureStarted` did
  the two halves of crash recovery in the wrong order: it re-enqueued every
  `pending` job first — and `enqueue` calls `tick()` **synchronously**, so those
  jobs were dispatched and wrote themselves `running` on the spot — then asked
  the DB for "everything still `running`" and failed the whole set as restart
  orphans. The set it got back contained the jobs it had just resumed, so an
  install that was proceeding normally was reported `failed` with `Interrupted
  by server restart` while its executor ran, and kept that error onto the row
  when it later completed. Both snapshots are now taken **before** anything is
  scheduled, which is what makes "still `running`" mean "left running by the
  process that died"; `started` is raised in the same synchronous step as the
  first `enqueue`, so nothing dispatches into a half-reconciled table and a
  resumed executor re-entering `ensureStarted` short-circuits instead of
  deadlocking on the promise it is running inside. The boolean guard was also
  set only *after* the awaits, so every concurrent caller on a cold service ran
  recovery again — three entry points racing resumed the same job three times —
  and is now one shared in-flight promise (the `ensureLoaded`/`loadPromise`
  pattern from `deployment.ts`). That promise is **not** cached past settlement:
  only `db.initialize()` can reject it (recovery itself warns and continues, as
  before — housekeeping must not make the queue unusable for new work), and the
  next caller retries rather than inheriting a permanently rejected promise.
  Resumed jobs go through the same `enqueue(id, deploymentId)` as fresh ones, so
  F10's per-deployment partition applies unchanged. Completion now clears the
  `error` column on the same write as the status (`markCompleted`), stating the
  invariant "a completed job carries no failure reason" rather than patching the
  one case that broke it. The deployment-side half — a record left `installing`
  by the crash, which only `runLifecycleJob` ever clears — cannot live here (the
  job service sits below the deployment service and cannot reach a deployment
  record); it is the deployment service's startup reconciliation, next bullet
  (spec 014, #542).
- **Lifecycle safety (spec 014).** The deployment half of F11 lives in
  `startup-reconcile.ts` + `reconcileInterruptedDeployments`: a transient
  status with no queued/running job is decided from `composeHealth`, never
  guessed — so is one whose promote/rollback job the restart interrupted, and
  the containers' `sh.hola.release` label decides which release the pointer
  names (#655). Pointer moves (promote/rollback) run inside the same `runExclusive`
  hold as capture and job creation (#538). A promote or rollback creates its job
  BEFORE the pointer moves, marked `pointerMoveIncomplete` until
  `completePointerMoveJob` gives it its final payload; a job that starts still
  marked was left by a crash and undoes the move — pointer, rollback pointer,
  profiles, grants and the MCP consents a rollback prunes
  (`settleIncompletePointerMove`, #672/#792). A promote with `autoStart: false`
  has no job, so it writes the same payload to `pointer-move-intent.json`,
  settled at startup (`settlePointerMoveIntents`). A lifecycle job reads its release
  through `actingReleaseId` (an `AsyncLocalStorage` scope set once at dispatch),
  never `deployment.currentReleaseId`; code inside a job that re-renders ANOTHER
  release wraps it in `actingOn` (#538). The backup broker never nests
  deployment locks: prepare try-acquires each participant (busy = skipped and
  reported), finalize/expiry wait at most `HOLA_BACKUP_HOOK_LOCK_WAIT_MS`, one
  in-process owner closes an open prepare, and `openSince` is cleared only
  after post-hooks (#539/#637). Job deadlines free the SLOT, not the
  deployment lock (`slotReleased` guards the double release). Child processes
  that can outlive their pipes go through `bounded-process.ts`, which settles
  on exit, not stdio close (#573), and signals the child's whole process group
  (#655). `landDirInto`/`restoreTarGzInto` set the
  destination aside and remove it only after a verified, flushed landing (#540).
- **The backup API is reads only, because that is all this host can do (F12).**
  `POST /api/backups` answered 200 with a freshly minted `jobId`/`backupId` and
  `DELETE /api/backups/:id` with `{ ok: true }`, neither having called a
  service — no job, no archive, no deletion. The `jobId` was the sharp end: it
  named a job `GET /api/jobs/:id` has never heard of, so polling automation
  waits forever on a backup that was never started, which is strictly worse
  than an error. There was nothing to route them to and there will not be in
  this shape — Hola **brokers** backups rather than performing them, and
  `backup@1` is provider-initiated by design (ADR 0004: the server never calls
  an app), so "command a capture" is not a verb the architecture has. So both
  were **deleted**, not stubbed with a 501: a 501 promises a route that is
  coming, and pointing a documented endpoint at a refusal is how a caller ends
  up writing automation against it anyway. The route, the types
  (`CreateBackupRequest`/`CreateBackupResponse`/`DeleteBackupResponse`), the
  `API_ENDPOINTS` documentation and the client affordances went together —
  `createBackup` in `useBackupsApi` (already wired to nothing, and one import
  from being a button again) and the row's Delete control — following spec
  008's deletion of the equally fictitious backup-restore stub (#504, #484).
  The two **reads** were already honest (a genuinely empty list; an id that can
  never resolve) and are asserted on both sides of the change so the fix cannot
  take them with it. `getRequiredCapability`'s `write:backups` rows survive the
  routes on purpose: they are where this host records that a backup mutation is
  privileged, and without them the generic mutating-method default would guard
  a future real implementation with `write:deployments`. Surfacing the
  provider's own snapshots — with real verbs — is #160.
- **The Traefik dashboard is never published unauthenticated (F07).**
  `coreRoutesFromEnv` emitted an `api@internal` router the moment
  `TRAEFIK_DASHBOARD_DOMAIN` was set, and `renderCoreConfig` built every core
  router as `{ rule, service, entryPoints, tls }` — **no `middlewares` key at
  all, for any core route**. So the dashboard got TLS and nothing else, and
  anyone who could resolve that name could read every route, service, middleware
  and TLS setting on the host, the hostname of every installed app included.
  Hola's own auth is not on that request path and could not be: this is Traefik
  answering for itself, through a file-provider router, not a Hola API route.
  A credential is now a **precondition for publishing the route at all** —
  `traefikDashboardStatus` returns `unconfigured` / `blocked` / `protected`, and
  only `protected` produces a `CoreRoute`, carrying pre-hashed
  `basicAuthUsers` that `renderCoreConfig` turns into a `basicAuth` middleware.
  **Basic auth, not forward-auth**: forward-auth needs Authentik running (so it
  would fail on `HOLA_AUTH_MODE=none`) and would mean provisioning an Authentik
  proxy provider + application for a host that is not an app, a new branch
  through a `ProvisionerService` built entirely around deployments; an
  `ipAllowList` is not authorization, needs the operator to know their own CIDR,
  and is silently wrong behind a proxy or CGNAT. The hash is computed in
  `coreRoutesFromEnv` (called once at startup), **not** in `renderCoreConfig`,
  so the renderer stays a deterministic pure function of its input — bcrypt
  salts randomly, and `core.yml` re-emitting differently every call is a Traefik
  reload per write. `reservedCoreHosts` is deliberately **not** derived from the
  emitted routes: a blocked dashboard host must stay unclaimable by an app
  (#246), or a host one `.env` edit from serving the dashboard could lose the
  name meanwhile — and it is the per-request path, so it does no bcrypt work.
  The upgrade is not a silent break: `install.sh` generates
  `TRAEFIK_DASHBOARD_PASSWORD` idempotently and **outside** the authentik block
  (the gate is not an SSO concern), and `hola update` re-runs install.sh, so a
  host that predates this keeps its dashboard, now authenticated. A
  configured-but-credential-less dashboard warns loudly at startup. The dev
  overlay (`docker-compose.dev.yml`) keeps its unauthenticated HTTP dashboard
  label — opt-in, local, `/etc/hosts`-scoped — and now says so.
- **The log proxy's envelope is a property of the responses, not the route
  table (F08).** `decide` allowed `/containers/json` as `passthrough` and
  `/events` as `stream`, so both were forwarded verbatim — and Docker's *list*
  response carries, under different names and shapes, exactly the categories
  `redactInspect` was rebuilt field-by-field to withhold (`Command` where
  `Config.Cmd` was denied, `Mounts`, `NetworkSettings`, `Ports` where
  `HostConfig.PortBindings` was). The inspect allowlist bought nothing an
  attacker could not route around by asking a different way; the existing test
  *pinned* the leak, asserting byte-identical passthrough. `/containers/json` is
  now rebuilt by `redactContainerList` using inspect's vocabulary (not a second
  one) with the schema differences spelled out in a field-by-field table, and
  denied-but-structural fields are emitted **present and empty** for the same
  reason inspect does it — clients walk them without nil checks. `/events` is
  filtered payload by payload (`redactEventStream`, an NDJSON `TransformStream`
  that re-emits per complete line so the stream stays a stream and a long idle
  gap stays legal); an unparseable line is **dropped**, since a payload the
  proxy cannot parse is one it cannot redact. `/info` was already a genuine
  allowlist rebuild, not just a named `kind`. **Labels are a denylist, not an
  allowlist, and that is the deliberate asymmetry**: they are an open namespace
  whose whole purpose here is grouping — `sh.hola.*` is what lets a collector
  group logs by app with no per-app configuration — so an allowlist would break
  the capability it protects. Only the keys Compose writes absolute host paths
  into (`com.docker.compose.project.working_dir` / `.config_files`, plus
  Docker Desktop's `desktop.docker.io/binds/` prefix) are withheld, on list,
  inspect **and** events alike. The app inventory is deliberately *not*
  withheld from events: "know what exists, and read its logs" is the envelope,
  and list already discloses the same set legitimately. Verified against the
  real thing — Dozzle v11 (the shipped `container-logs@1` provider) connects,
  lists, groups by `sh.hola.*`, streams logs and drops a destroyed container
  from its list, through the changed proxy against a real daemon.
- **The web typecheck checks files now (F13).** `packages/web`'s `typecheck`
  script ran `tsc --noEmit`, which resolves `tsconfig.json` — a
  **references-only** file with `"files": []`. A bare `tsc` does **not** traverse
  project references (only `tsc -b` does), so the command loaded zero files,
  exited 0, and had done so for the whole life of the package; `vite build`
  transpiles without typechecking, so nothing else covered it. 167 diagnostics
  were standing behind the empty gate. The command is now **explicit per
  project** — `tsc --noEmit -p tsconfig.app.json && … tsconfig.node.json && …
  tsconfig.test.json` — rather than `tsc -b`, because build mode wants
  `composite: true` on every referenced project and composite has historically
  fought `noEmit`, and a second config that *looks* like it checks and does not
  is the same defect in new clothes. The **environment split** is the other half:
  tests lived under `src/__tests__`, inside `tsconfig.app.json`'s `include`, so
  they were typed as browser code with no Node or vitest globals — 63 of the 167
  were just `Cannot find name 'global'`/`'process'`. The application project now
  **excludes** test files and pins `"types": []`, so a stray `process` in a
  component is still an error (it does not exist in a browser, and `@types/node`
  hoisted into the workspace root would otherwise silently supply it); the new
  `tsconfig.test.json` extends it and adds `["node", "vitest/globals"]`.
  Application sources reach the test program only as *imports*, never as root
  files, so the strict browser-only project stays the one that judges them.
  Guarded isomorphic reads that genuinely want Node when it is there go through
  `utils/runtime-env.ts` (`globalThis.process?.env`), which puts the absence in
  the type instead of asserting it away. The app project also pulls `sdk` and
  `shared` **source** in through path mapping, so it catches cross-package type
  errors those packages' own checks cannot — `sdk`'s `me()`/`logs()` returned
  `unknown`, and `shared/src/docs` evaluated a bare `process.env.NODE_ENV` at
  module top level in a barrel the browser bundle imports. The meaningful
  measurement is that the check **fails on a deliberate error**, not that it
  passes.
- **Dependency advisories are a hard zero, and the audit is not on every PR
  (F16).** The lockfile carried 18 package/advisory entries across nine packages
  — 17 distinct advisories, 10 high — and all 17 turned out to be fixable by a
  **lockfile refresh within the existing declared semver ranges**: five direct
  floors raised (`react-router-dom` 7.17.0 → 7.18.4, `postcss`, `vitest` ×2) plus
  four root `resolutions` entries for transitives whose parents would not lift
  them (`@tailwindcss/postcss` pins `postcss` to an *exact* version, so only a
  resolution reaches it). No major bump, no `package.json` range widened, no
  exception needed; after is **zero**. Only **one** of the nine was shipped to a
  browser — `react-router-dom`, a runtime dependency of `packages/web` used in 10
  files — and of its five advisories, three are structurally unreachable here
  (the SPA mounts `BrowserRouter` under `createRoot`: no SSR, no RSC, no
  hydration) and one degrades to a DoS of the visitor's own tab. The other eight
  packages are build/test tooling; `nanoid`'s two `high` entries are the case
  worth remembering, since it is a direct dependency of nothing, imported
  nowhere, and reaches the lockfile only as PostCSS's build-time id generator —
  a raw audit count is not a risk measure. They were patched anyway, because the
  alternative is a permanent floor of 13 entries in which a real one cannot be
  seen. **The audit runs where a red result is actionable by whoever sees it**
  (`.github/workflows/audit.yml`): on PRs that change a dependency manifest, and
  weekly on `main` — never on every PR, because `bun audit` fails on *any*
  advisory at *any* severity and an overnight publication would otherwise redden
  every open PR through no fault of its author. It must not be a required status
  check: the `paths:` filter makes it report "not run" for most PRs. An advisory
  that genuinely cannot be fixed gets `--ignore=<GHSA>` **in the workflow file**,
  not in a config `bun audit` reads on its own, so an exception has to appear in
  a reviewed diff; the reachability argument, owner and review date go in
  `docs/DEPENDENCY_AUDIT.md`. Two pieces were deliberately left out: the server
  image still `COPY . .` + `bun install`s every workspace including
  devDependencies (#551), and image/OS-layer scanning needs CI to build the image
  first (#552). **Operational trap:** `bun` does not prune a nested
  `node_modules/<pkg>` left by an earlier `bun update`, and a stale nested copy
  silently shadows the hoisted one — three web tests were seen failing against a
  tree in that state and passing from a clean install of the identical lockfile.
  Wipe `node_modules` before trusting any test result during dependency work.
- **Release channels (ADR 0005).** A catalog `versions[]` entry may carry a
  `channel` (default `stable`) — a catalog-index attribute, not a manifest one.
  A version is eligible on channel `c` iff its own channel is `c` or `stable`
  (`stable` is the floor every channel includes). The channel enters at draft
  creation and rides the finalized manifest onto the deployment; the
  single-instance guard (#246) is per app **and** channel, with the permitting
  reason (`channel` vs `operator-override`) recorded and shown. **Operator
  model (spec 005, ADR 0005 §7).** Discovery of non-stable channels (catalog
  pill, wizard radio, list filter) is gated by a host setting,
  `settings.channels.showPrerelease` (default off), read through one shared
  fail-closed web hook — turning it off never changes what channel an
  installed copy follows. A copy's followed `channel` (the track) and its
  running build's `versionChannel` (derived on read, not persisted) are
  distinct facts shown together; Join/Leave are just the existing `PATCH
  { channel }` behind a confirm dialog (Join requires enrolment, Leave never
  does). A same-app conflict at install time returns a structured
  `ALREADY_INSTALLED` (`details.code`, same `CONFLICT` top-level shape as
  `PROVIDER_EXISTS`) so the wizard/CLI render a choice instead of a
  surface-neutral message the caller has to parse.
- **Restore-on-install (spec 007).** At install, an operator may name an
  existing deployment of the same app on this host as a restore source
  (`CreateDraftRequest.restoreFrom`, catalog path only — install-by-ref
  refuses it, `RESTORE_NOT_SUPPORTED`, since there's no catalog upgrade
  metadata to judge the candidate's version against). The choice is resolved
  and validated once at draft creation (seeding `appEnv` via the existing
  `mergeUpgradeAppEnv` three-case rule when configuration is carried) and
  re-validated at `createFromDraft`, because the candidate may have changed
  since. The restore itself runs inside `runLifecycleJob`, after
  `composePull` and before `composeUp` — never at create time (Constitution
  III): assert the target data root is empty, quiesce and capture the source
  with the existing `backup@1` pre/post hooks, extract into the target
  (root-relative, no intermediate copy), assert the payload landed (a
  post-condition, not a subtree search — this codebase's archives are
  root-relative on both ends), apply the app's declared `discard` paths,
  rewrite the install-identity marker, write pending OIDC credentials (moved
  here from its usual pre-restore position so extraction can't destroy it),
  start only the declared hook's service with `composeUp({ services, wait:
  true })`, and run the restore hook fail-closed. A failed restore fails the
  whole install — no partial-success start. An app declares how it wants to
  be restored per **backup participation** (`restore` block in the bundle
  manifest, reusing `AppBackupHook` verbatim — no second hook format): no
  `restore@1` in `accepts` means not offered; `accepts: ["restore@1"]` with no
  block means a plain file copy is sufficient; a block adds `discard` paths
  (a live database's file-level copy is a smear across the capture window,
  not a snapshot) and a reload hook. `hola install --restore-from <id|latest>`,
  with `--restore-list` reading the same candidates route with no draft
  created; the non-interactive default is always **no restore** — a candidate
  existing is never itself consent to use it. Spec 007 shipped `restore@1` as
  a participation marker with no provider, grant or broker endpoint
  (`CONTRACTS` unchanged) — **superseded by spec 008** below, which promotes
  it to a real, brokered contract now that a provider role and its grant
  machinery exist to act on one.
- **restore@1, the provider half (spec 008).** `restore@1` is a real,
  brokered, app-provided `CONTRACTS` entry (`providerKind: 'app'`): the
  acceptor side is unchanged from spec 007 (the `restore` block, byte-for-byte
  the same manifests), and a new provider side lets a backup provider (e.g.
  Backrest) serve captures of apps that no longer exist on this host — the
  actual disaster-recovery case a local-only restore can't cover. The
  provider consents to a **new, sibling privilege** — `restore-staging`, a
  writable mount of ONE platform-owned scratch directory
  (`HOLA_RESTORE_STAGING_ROOT`, sibling of the apps root, never a descendant)
  — deliberately a new contract ref rather than a second grant bolted onto
  `backup@1`, because a grant's *kind* resolves live from `CONTRACTS` while
  consent is recorded per *ref*: widening an existing ref's grant would
  silently re-privilege every already-consented install (ADR 0006). All
  communication is provider-initiated (the server never calls an app): the
  provider publishes a metadata-only snapshot index
  (`POST /api/contracts/restore/index`, replaced wholesale each publish,
  discarded on uninstall or consent revocation) and polls
  (`GET .../requests`) for restore requests the server queues — each with a
  server-minted destination under the staging root, claimable exactly once
  (`POST .../requests/:id/claim`) and reported complete or failed
  (`POST .../requests/:id/complete`); a claimed-but-unreported request expires
  on a persisted deadline (default 30 min), failing the install rather than
  hanging. `performRestoreOnInstall` splits into **acquisition** (steps 1-4,
  origin-specific: the local path is unchanged; the provider path creates and
  awaits the request, then must LOCATE the app root inside the delivered
  tree — a repository restore tool reproduces absolute paths, unlike this
  codebase's own root-relative archives, so a bounded search refuses
  (`RESTORE_SOURCE_UNLOCATABLE`) rather than guesses on zero or multiple
  matches — and rename-or-copy it into place) and **application** (steps
  5-10, origin-agnostic, reused verbatim from spec 007 — no second restore
  sequence). Candidates gain an origin-independent `candidateId` (a local
  deployment id, or `<providerDeploymentId>:<captureId>`), a `source`
  (`'deployment' | 'provider'`) and a `confidence` (`'marker'` from a read
  identity record, `'path'` inferred from the capture's location) — an
  inferred identity names the **installation** directory, never a catalog app
  id, requires its own acknowledgement, carries no configuration to restore,
  and is never auto-selected even as the only candidate. Restore coverage
  (`judgeRestoreCoverage`) is reported with its **own** vocabulary
  (`'undeclared' | 'copy-back' | 'incomplete' | 'restorable'`), independent of
  and never derived from backup coverage.
- **Private Tailscale ingress is a second path in, so it is injected last and
  driven by exec (spec 010, ADR 0007).** An operator can opt one deployment into
  its own Tailscale Service (`PUT /api/deployments/:id/tailscale-ingress`,
  `hola tailscale enable`), because a tailnet grant names a destination and the
  only one the host offers is the shared Traefik, which picks the app from a
  caller-controlled `Host` — a grant to it is a grant to every app. The
  `hola-tailscale` companion (`tailscale/tailscale` pinned by digest;
  `HOLA_TAILSCALE_IMAGE` overrides) is added at the **end** of
  `materializeCompose`, after every helper that fans out to all services except
  `hola-docker-proxy` (contract tokens, `DOCKER_HOST`, the restore-staging
  mount, `hola` membership); injected last it receives none of them with no skip
  list to maintain, and a test fails if a later helper starts to. It sits on an
  `internal` `hola-ts-backend` network with only the chosen backend (never
  `default` or `hola`) plus an egress bridge, with no privileges, ports or
  binds. The entrypoint is bare `tailscaled`: Hola signs in and serves by
  `compose exec`, so the credential never enters the compose, a job payload or
  the container environment — it is a 0600 file on the server volume, piped over
  stdin once, and **deleted once the companion reports a signed-in state** (never on
  `NoState` or an unreadable status, which keep it for a retry). The identity
  is a named volume (`hola-ts-state`), not under the apps root, because that
  root is snapshotted, restored and mounted into a consented `backup@1`
  provider, so a device key there would be copied; `compose down` never removes
  it, so disable, uninstall and force removal call `removeVolume`. Changes ride
  the restart job with a **before-up** hook (drain, log out, `compose rm -sf` the
  companion, since `up` has no `--remove-orphans`) and an **after-up** hook
  (sign in, re-apply the idempotent serve config on every job — research V1 is
  unverified — wait up to 60 s, delete the credential); a companion failure never
  fails the job, except failing to remove the companion on disable. The Traefik forward-auth gate does not cover this path,
  so enabling it on a forward-auth app needs an explicit acknowledgement.
  **Constitution Principle I changed** (2.0.0): Traefik is the *default* ingress
  and this companion is the one permitted, operator-enabled, platform-owned
  second path. Tailscale-side behaviour (V1–V10) is not yet verified on a real
  tailnet. Operator guide: `docs/TAILSCALE_INGRESS.md`.
  **`exposure: 'tailscale-only'` (#596)** removes the deployment's Traefik route
  entirely (`hasTraefikRoute`, one shared decision read by `routingRuleFor`,
  `materializeCompose`'s `hola` attach and the registry/detail URL; the host stays
  *held* in the routing map so no other app can claim it). Switching to it needs an
  acknowledgement and a FRESH `connected` status, so it is two steps (enable as
  `both`, then switch); it is refused for `native-oidc`/`forward-auth` releases, and
  disabling or switching back restores the route in the same job.
  It is labelled **Experimental** in the card, CLI and docs
  (`TAILSCALE_INGRESS_EXPERIMENTAL_NOTE`) until real-tailnet evidence exists (spec 015).
- **Platform floor, gated catalog, upload lane (spec 015).** `minHolaVersion` is
  judged only by `services/core/platform-compat.ts` (`assertPlatformCompat`),
  called at finalize, `createFromDraft` and `promote`, never at start/restart.
  Floored versions live in the catalog's `gatedVersions[]` (old servers never read
  it); `catalog.ts` merges them and filters by floor, so `latest` is the newest
  COMPATIBLE version. `${HOLA_APP_HOST}` stays literal in drafts and resolves only
  at materialize. `ingress.largeUploads` rides `release.metadata` into
  `routingRuleFor`; routing emits the loopback `uploads` lane only when
  `HOLA_INGRESS_UPLOAD_LANE=on` and `HOLA_UPLOAD_LANE_READ_TIMEOUT` is within 60s..6h
  (`up.sh` refuses outside it, #641). See `docs/ARCHITECTURE.md`. A manifest field the
  server reads must also have an entry in `MANIFEST_FIELD_CONTRACT`
  (`manifest-contract.ts`), which is checked against try-hola/apps' schema
  (`docs/MANIFEST_AGREEMENT.md`, hola#642).
- **App network isolation (spec 012, ADR 0008 — Accepted 2026-12-17).** No app joins `hola`
  under `HOLA_APP_NETWORK_ISOLATION=enforce` (default). `platform-attachments.ts`
  `desiredAttachments` is the ONLY place platform containers get onto an app network
  (Traefik if routed; the `/api/contracts/`-only gateway `hola-contracts`, aliased
  `hola-server`, for a brokered grant — hola#660; `authentik-ldap`/`-server` by
  auth mode); the reconciler runs after every `composeUp`, at boot and every 60 s.
  **Any new `composeDown` site must call `detachPlatformAttachments` first**, or Docker
  refuses to remove the app network. Authentik's Postgres is on internal `hola-identity`.
- **Elevated permissions are declared, consented grants (spec 012, #522).**
  `security.elevated[]` declares `privileged` (with `services`) or escalation; each
  `<type>:<service>` needs its own consent (`elevatedConsents` on create,
  `grantedElevated` on the record). `materializeCompose` → `assertElevatedGranted`
  refuses a privileged service not declared AND held. Pre-012 use was migrated once
  (`config/legacy-elevated-migration.json` fence) as `legacyElevated`, valid only for
  its release. Upgrades compute a grant delta (`grant-lifecycle.ts`); an added grant
  must be answered (`GRANT_CONSENT_REQUIRED`); legacy grants are never carried; every
  change appends to `grantHistory`. Grant/decline/revoke need `manage:grants`. A promote
  reverted before `up` (spec 014) reverts its grants too: `promote` snapshots them into the
  job payload (`revertGrants`) under the lock; `revertUnstartedPromote` restores them before
  re-rendering, never re-granting one revoked meanwhile (grant changes take no lock), and
  appends one `reverted` entry.
- **Draft PATCH is an allowlist (#648).** `operatorDraftPatch` keeps only
  `systemOverrides`/`appEnv`/`ports`/`composeOverride`; every manifest-seeded field
  (`security`, `provides`, `auth`, …) is read-only, because the consent model reads it.
- **Browser sessions are opaque (spec 012, #525).** The cookie holds a random token;
  `config/sessions.json` (0600) stores only its sha256, bound to the admin key's
  fingerprint (rotating the key ends every session). Idle 12 h / absolute 30 d; login
  is admin-key-only and throttled (10 per 5 min per client → 429). The middleware never
  passes a cookie to `authenticate()`. Logs (deployment + job, snapshot and SSE) are
  redacted by value for principals without `read:secrets` (`secret-redaction.ts`).
- **Catalog qualification is display-only (spec 017).** try-hola/apps publishes
  `apps[].qualification` (Verified/Community/Experimental, limitations, evidence) from
  `qualification/<app>.json`. `catalog.ts` attaches it ONLY for source `hola`, through
  `coerceCatalogQualification` + `displayedQualification` (`@hola/shared`), which only
  ever LOWER a level (other Hola major.minor, unknown release, missing evidence). Nothing
  that installs, upgrades or decides policy may read it. The one web render is
  `QualificationBadge` (wording in `qualification-labels.ts`); reuse it, never re-derive.
  `bin/vm-catalog-test --qualification-out` writes runs in the apps format.

## Conventions

- **Branch + PR for changes** (don't push to `main`). PRs squash-merge; CI runs on
  PRs targeting `main` only. For stacked work, rebase each branch onto `main` after
  the parent merges (the repo squashes, so stacked branches need `git rebase --onto`).
- Commit messages end with: `Co-Authored-By: Claude <noreply@anthropic.com>` (no model name)
- PR bodies end with: `🤖 Generated with [Claude Code](https://claude.com/claude-code)`
- Versions across published packages are kept in sync (`web` is intentionally
  `0.0.0`/unversioned).

## Disposable-VM testing (Proxmox)

For end-to-end testing you can drive a **throwaway Proxmox VM** from inside the
devcontainer. VM lifecycle goes through the Proxmox REST API (the `bin/vm-*`
helpers); an optional `proxmox` MCP server is wired in `.mcp.json` but the scripts
cover everything. Use them like this:

- **Lifecycle** — prefer the `bin/` helpers (they also work for CI and have a
  `--dry-run` mode): `bin/vm-create` → `bin/vm-wait-ssh` → run tests →
  `bin/vm-destroy`. `bin/vm-test` runs the whole create→test→teardown loop.
- **SSH for on-VM work** — for setup/installs/CLI bootstrap/tests use `bin/vm-ssh
  -- <cmd>` (and `bin/vm-wait-ssh`). `vm-create` injects an ephemeral per-VM key
  via cloud-init and `vm-wait-ssh` writes a `~/.ssh/config` alias.
- **UI testing is headless** — `bin/vm-web-check` drives Chromium (Playwright)
  from the container against the dashboard URL (login + render assertions +
  screenshots). No in-VM desktop or VNC.
- **Full e2e (CLI + browser)** — the **`vm-e2e` skill** (`.claude/skills/vm-e2e/`)
  runs the whole loop: create VM → `hola bootstrap --host hola-vm-<id>` (the CLI's
  own SSH installer) → verify the stack → `bin/vm-web-check` →
  snapshot-on-fail / destroy-on-pass. Prefer it over hand-stitching the steps.
- **Release qualification** — `bin/vm-qualify --candidate cli-vX.Y.Z` runs the fresh
  and update phases on disposable VMs and writes one verdict report; see
  `docs/MCP_VM_TESTING.md` ("Release qualification") and `docs/release/README.md`.
- **Deterministic regression suites** — `bin/vm-e2e-suite` asserts the whole
  single-app product flow on a `mode=none` VM. `bin/vm-catalog-test` installs
  **every** catalog app on one Authentik VM and verifies each comes up, using the
  shared per-app test in `bin/lib/app-test.sh` (the single source of truth for
  install→verify→[restart→stop]→uninstall). Both emit terse PASS/FAIL to stdout and
  capture per-app detail under `logs/` for drill-down.
- **Snapshot, don't lose a failure** — `bin/vm-snapshot` (or `bin/vm-test
  --keep-on-fail`) before destroying when a run fails and you want to inspect it.
- **Destroy is confirmed** — `bin/vm-destroy` requires interactive `yes` (or
  `--yes`/`FORCE=1`); every state change is audited to `logs/vm-actions.log`.
- **Secrets** come from `.devcontainer/mcp.env` (gitignored) or host env — never
  hard-code them; use a least-privilege Proxmox API token. Run `bin/mcp-setup`
  first to scaffold/validate the env and confirm the servers connect.

Full guide: `docs/MCP_VM_TESTING.md`.

## Where to read more

- `docs/MCP_VM_TESTING.md` — disposable-VM (Proxmox) e2e testing workflow.
- `docs/DEPENDENCY_AUDIT.md` — `bun audit` policy, how to fix an advisory, the
  exception procedure, and the F16 triage record.
- `docs/ARCHITECTURE.md` — system design and deployment lifecycle.
- `docs/OPERATIONS.md` — install, recovery, backup, SSO.
- `packages/compose/README.md` — the production stack, catalog, and Authentik setup.
- `docs/TAILSCALE_INGRESS.md` — opt-in private Tailscale ingress: prerequisites, enable/disable,
  the tailnet-side steps, status meanings (ADR 0007).
- `docs/adr/` — architecture decision records (e.g. authentication).
- Public docs (spec 018): `docs/quickstart.md`, `docs/host-support.md`,
  `docs/operator-handbook.md`, `docs/security/threat-model.md`, `docs/extending.md`,
  `docs/release/POLICY.md`, `CHANGELOG.md`. `bun run --cwd packages/release docs check`
  checks their links, anchors, `hola` commands and the Tailscale/MCP claim rules; the
  documents it checks are listed in `packages/release/src/docs/check.ts`. Never mark a
  real-host result passed from hermetic evidence (`docs/security/september-findings.md`).
- `docs/launch/README.md` — launch claims registry, private drafts check, `bin/vm-capture` and the sanitization gate (spec 019).
- `specs/022-release-go-no-go/plan.md` — candidate freeze record, preview outcomes and the computed go/no-go report (`candidate`, `preview`, `decision` in `packages/release`).

<!-- SPECKIT START -->
For additional context about technologies to be used, project structure,
shell commands, and other important information, read the current plan:
`specs/024-superseded-vulnerable-versions/plan.md`
<!-- SPECKIT END -->
