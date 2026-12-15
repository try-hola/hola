# Research: spec 015

Each decision gives what was chosen, why, and what was rejected. Source anchors were verified at hola `8cdfa7e` and apps `8e8a129`.

## R1 — The floor's shape and semantics

- **Decision**: `minHolaVersion`, one string, `MAJOR.MINOR.PATCH[-PRERELEASE]` with an optional leading `v`.
  - Ordering is the existing `compareVersions` (`packages/shared/src/index.ts:188`), so `0.11.0-rc.18 < 0.11.0` and `rc.10 > rc.9`.
  - Validity is `isValidHolaVersion(v)`: `/^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/`. The apps validator implements the same regex.
  - The verdict comes from `checkPlatformCompat(running, floor)`, beside `checkUpgradePath`, with the same typed result style.
- **Rationale**: hola#417 (single floor, no range parser). Fail closed on a malformed floor: the author declared a requirement this host cannot read, and treating it as absent is the very fail-open behaviour being fixed.
- **Alternatives**: npm ranges (no parser in the tree, not needed); capability strings `requires: []` (#417 non-goal until a second auth backend exists, #88).

## R2 — What "the running version" is

- **Decision**: `runningHolaVersion()` in the new `platform-compat.ts`:
  1. `HOLA_VERSION` if it is a valid version;
  2. otherwise the server's `package.json` version if valid;
  3. otherwise `unknown`.

  Tests inject an override.
- **Rationale**: `HOLA_VERSION` is the image tag, and `_common.sh` defaults it to `latest` when no VERSION file exists (`packages/compose/scripts/_common.sh:22`). A `latest` tag is not a version: comparing it would read as `0.0.0` and refuse every floored bundle. The image's own `package.json` version is the build's real version. `getHolaVersion()` itself is left unchanged (other callers display it).
- **Alternatives**: always fail closed on a non-semver `HOLA_VERSION` (punishes an unpinned-but-current host for a labelling issue); always use `package.json` (ignores the deploy scripts' explicit override in dev).

## R3 — Enforcement points

- **Decision**: refusals happen at four points, all before anything is enqueued or written.
  - **Preflight**: a `platform-compat` check (fail).
  - **`finalizeDraft`**: throws before writing artifacts.
  - **`createFromDraft`**: after `buildReleaseFromDraft` (which writes nothing), beside `assertAuthProvisionable` and before the restore, instance and provider guards.
  - **`promote`**: on the target's finalized manifest, before the snapshot/capture.

  Start, stop, restart and rollback are not checked (FR-004): no new release activates, and refusing would strand a running app after a host downgrade.
- **Rationale**: the prompt asks for "runtime enforcement before draft activation". `createFromDraft` is authoritative; the others fail early with the same message.

## R4 — Old hosts: constrain what is advertised (`gatedVersions[]`)

- **Decision**: every version whose manifest declares any floor goes in `apps[].gatedVersions[]` (each entry carries `minHolaVersion`) and never in `versions[]`. `versions[]` keeps the newest floor-free stable entry, carried forward from the previous `catalog.json` when the current `package.json` version is gated. Enforcement-capable readers merge `versions[]` then `gatedVersions[]`; first occurrence wins on a duplicate version string.
- **Rationale**: old servers read `app.versions ?? []` (`catalog.ts:560`) and ignore unknown keys, so a gated version is invisible to them. They keep installing the last version they can run. This is the one lever that protects hosts already in the field (hola#417's "this is not retroactive" caveat).
- **Cost, accepted**: old hosts stop receiving updates of a gated app until Hola is upgraded. That is the correct outcome: those updates need the newer platform.
- **Alternatives**:
  - CLI client-side compare (#417's suggestion). Rejected: an old server never returns the floor in version detail, so the CLI has nothing to compare against.
  - Channel tricks (publishing gated versions on a non-stable channel). Rejected: it breaks channel semantics for new hosts too.
  - A second catalog URL. Rejected: it changes the default `HOLA_CATALOG_URL`.

## R5 — Required vs optional feature classes

- **Decision**: the documented table, mirrored as a `since` table in the apps validator:

  | Block | Class | Why |
  |---|---|---|
  | `auth` (modes) | required | an unknown mode → no SSO wiring, app broken |
  | `consumes` | required | a missing capability → app silently does nothing (#417's backrest case) |
  | `provides` / `accepts` | required | contract roles drive grants/broker |
  | `security` | required | a dropped relaxation → app broken |
  | `restore`, `backup` | required | a silent no-op is data loss at restore time |
  | `push` | optional | bulk push does nothing; add data by hand |
  | `profiles` | optional | an optional service is not offered |
  | `multiInstance` | optional | the operator needs `--allow-multiple` |
  | `ingress.largeUploads` | optional | slow uploads > 60 s fail as today |
  | `upgrade` | optional | skip-guard advisory missing |
  | `minHolaVersion` | n/a (self) | first enforced in the release that ships it |

  Rule: declare a floor only for a required-class feature introduced at or after the enforcement release. The validator's since-table starts empty for required-class blocks, because every listed block predates enforcement. It is the place to add the next one.
- **Rationale**: #417's non-goal: never block an install for a degradable feature.

## R6 — `${HOLA_APP_HOST}` resolution

- **Decision**:
  - `resolvePlatformTokens` (`draft.ts:493`) stops substituting `APP_HOST_TOKEN` and keeps `BASE_DOMAIN_TOKEN` (host-independent).
  - Materialization already substitutes the token in compose (`deployment.ts:2938`) and in `.env` values (`:3137`) with `rule.host`. `rule.host` comes from the stored subdomain.
  - The OIDC redirect URIs use `input.host` (`provisioner.ts:480`), so redirects already follow the deployment host.
  - The wizard shows a preview built from `availability.host` (the existing debounced `subdomainAvailable` call); the CLI prints `Host: <subdomain>.<base>` from the same endpoint before create.
- **Rationale**: preserve literal intent until the final name (prompt). `validateParamValue` already accepts `https://${HOLA_APP_HOST}` for `type: url` (verified by running it), so keeping the token does not trip validation.
- **Alternatives**: re-resolve on rename (two sources of truth, and an operator-edited value is hard to tell from a resolved one); resolve in `createFromDraft` (it already happens at materialize, so doing it here too is redundant).

## R7 — Preflight judges the intended install

- **Decision**:
  - `POST /api/drafts/:id/preflight` accepts an optional JSON body `{ name?: string; allowMultiple?: boolean }`; an empty or absent body means today's behaviour.
  - `ValidationService.preflightCheck(draft, files, intended?)` derives the host via `deriveSubdomain(name, appId)`, the function create uses.
  - An `instance` check calls an optional `instanceCheck(appId, multiInstance, allowMultiple)` hook that the deployment service exposes. It wraps the existing `assertInstanceAllowed` and reports pass or fail, with the `ALREADY_INSTALLED` message.
  - The new `platform-compat` check reads the draft's `minHolaVersion`.
- **Rationale**: hola#453.

## R8 — Large uploads: scoping a Traefik read window to one host

- **Facts**: Traefik v3.5 `entryPoints.<n>.transport.respondingTimeouts.readTimeout` defaults to 60s and covers the whole request, body included; there is no per-router equivalent. TCP routers with `HostSNI` and `tls.passthrough` take precedence over HTTP routers on the same entrypoint. A TCP service can send PROXY protocol, and an entrypoint can trust it from given IPs.
- **Decision**: the static config gains these flags.

  ```
  --entrypoints.uploads.address=127.0.0.1:8443
  --entrypoints.uploads.transport.respondingTimeouts.readTimeout=3600s
  --entrypoints.uploads.proxyProtocol.trustedIPs=127.0.0.1/32
  --entrypoints.uploads.http.tls.certresolver=le
  ```

  The server env gains `HOLA_INGRESS_UPLOAD_LANE=on` in the same compose service definitions.
  - The dynamic config, for a non-held rule with `largeUploads` while the lane is on:
    - every router of that host gets `entryPoints: ['websecure', 'uploads']`;
    - add `tcp.routers.<svc>-upload-lane: { rule: HostSNI(host), entryPoints: [websecure], service: hola-upload-lane, tls: { passthrough: true } }`;
    - add one shared `tcp.services.hola-upload-lane.loadBalancer: { proxyProtocol: { version: 2 }, servers: [{ address: 127.0.0.1:8443 }] }`.
  - Lane off with a declaring app: one warning per render (deduplicated per process), and normal routing.
  - The fixed 3600s window follows clarification 3.
- **Rationale**: version skew is safe because the server emits the lane only when the same compose file that defines the entrypoint tells it to. Without that gate, a TCP router pointing at a non-existent entrypoint would black-hole the app.
- **Open verification (blocker, VM)**:
  - Traefik v3.5 accepting `loadBalancer.proxyProtocol` on a TCP service. It is deprecated in later v3 releases in favour of `serversTransport`; if v3.5 rejects it, switch to `tcp.serversTransports`.
  - Real 1–4 GB Immich and Paperless uploads over a throttled link.
- **Alternatives**: a global raise (rejected by FR-021); buffering middleware (spools to disk, does not lengthen the window); a dedicated published port (violates "no host ports").

## R9 — Tailscale: label, don't redesign

- **Decision**:
  - The card gets an `Experimental` badge and the line "Not yet validated on a real tailnet; see the validation record."
  - The CLI `tailscale` command description is prefixed `[Experimental]`.
  - `docs/TAILSCALE_INGRESS.md` gets a top banner, and the README/ARCHITECTURE mentions say "experimental".
  - `validation.md` is rebuilt with columns `# | Check | Environment | Date | Result | Steps | Notes`, carrying the V1–V10, SC-001, SC-009 and #596-A/B rows plus the new P1–P9 rows the prompt names.
  - Hermetic tests asserting FR-A1/FR-A3 already exist. This spec adds one routing test proving a held host gets no lane or TCP router either.
- **Rationale**: no authorized disposable tailnet in this environment; the prompt mandates the label.

## R10 — apps repo verification without a test runner

- **Decision**:
  - `bin/build-catalog.selftest.sh` builds a temp `src/` tree, covering a floor-free package, a gated package with a previous `catalog.json` entry to carry forward, and a gated new app. It runs `build-catalog.sh` with `CATALOG_PRERELEASES=skip` and asserts the JSON with `node -e`.
  - `validate-manifest.mjs` is run against every manifest plus a malformed-floor fixture in the temp dir.
- **Rationale**: matches the hola harness-selftest pattern; offline.
