# Feature Specification: Version compatibility, named installs, scoped large uploads and Tailscale validation

**Feature Branch**: `015-compat-ingress-tailscale`

**Created**: 2026-12-15

**Status**: Draft

**Input**: Notion spec prompt "Hola — Before We Announce 05 — Version compatibility, named installs, ingress and Tailscale validation" (readiness ledger tasks 12, 14, 20, 25; plan of record `specs/011-launch-baseline-qualification/plan-of-record.md`; anchors hola#417, hola#593, hola#624, hola#453, hola#623, apps#148, apps#84). Cross-repo: try-hola/hola and try-hola/apps.

## Scope statement *(read first)*

Four readiness tasks, one spec, two repositories:

| Task | What "done" means here | What this environment cannot prove |
|---|---|---|
| 12 | A bundle version can declare the oldest Hola it runs on; an enforcement-capable host refuses an incompatible version before it activates; hosts that predate enforcement are protected by how the catalog advertises versions, and the policy is documented and tested | — (hermetic) |
| 20 | `${HOLA_APP_HOST}` resolves to the install's real host for renamed installs and second instances; preflight judges the name the operator asked for; multi-instance is declarable from the catalog and consistent across wizard, CLI and server | A real second Vaultwarden / Actual Budget on a VM, logging in through a real identity provider |
| 25 | An app can declare that it accepts large, slow uploads and gets a longer request window on its own host only; the platform-wide request limits are unchanged | Real Immich / Paperless uploads through a real proxy (needs Docker + a VM) |
| 14 | Spec 010's real-tailnet record lists every case with environment, date and result, or an explicit NOT RUN with the exact steps; the feature is labelled Experimental everywhere it is offered until those rows pass | Every real-tailnet case (no authorized disposable tailnet, no Docker, no VM here) |

Single-host, single-operator beta scope. No unrelated features. Private Tailscale ingress (spec 010) is **not** redesigned.

## Background

- Every manifest reader on the server keeps the keys it knows and silently drops the rest. A host handed a bundle that relies on something it has never heard of installs it and reports success (hola#417). Some losses are benign (a bulk-push target does nothing); some are not (a backup app that silently backs up nothing, an app whose hardening relaxation is dropped and comes up broken).
- A host that predates a check cannot be made to perform it. Whatever this release adds protects hosts from this release forward; hosts already in the field are only protected by what they are *shown*.
- The install wizard pre-fills `${HOLA_APP_HOST}` from the app id when the draft is created, before the operator has chosen a name, so a renamed install or a second copy is offered (and stores) another install's URL (hola#624).
- `hola install <app> --name <other>` checks the default host in preflight, never the requested one, so on a host where the first copy holds the default name the CLI can never install a second copy (hola#453).
- The catalog's manifest schema already accepts `multiInstance` (apps#148's drift was fixed on apps main; one app declares it), but the issue's audit of which apps should declare it is unfinished.
- Hola's proxy cuts off any request that takes longer than 60 seconds to arrive, for every app, and no app can say it needs more (hola#623). Photo/video and document stores routinely receive uploads that take longer.
- Spec 010 (opt-in private Tailscale ingress) was built and tested against a stubbed companion; its real-tailnet validation rows are all NOT RUN (hola#593).

## Clarifications

### Session 2026-12-15

- Q: Should the CLI refuse on its own (by comparing the host's reported version with a floor) when talking to a host too old to enforce? → A: No. The server is the only enforcement point; the CLI shows the server's verdict. Hosts too old to enforce are protected by the catalog's gated list (FR-007), which they never read, so a client-side compare would have nothing to compare against.
- Q: Which catalog versions go in the gated list — only stable ones, or every version that declares a floor? → A: Every version that declares any floor, on any channel, regardless of how low the floor is. Pre-enforcement hosts cannot tell a satisfiable floor from an unsatisfiable one, so any declared floor is gated.
- Q: Is the long-window request limit operator-configurable in this iteration? → A: No. It is a fixed, documented one hour in the stock stack; an operator override with enforced bounds is deferred to an issue. This removes an unvalidated knob from a security-relevant limit.
- Q: When preflight's instance check finds the single-instance guard would refuse, is that a failure or a warning? → A: A failure (`status: fail`), because creation would refuse it; the remediation names the override and a distinct name.
- Q: Does a host that serves both an older floor-free version and a newer gated one show the gated one at all when it is incompatible? → A: Yes. Enforcement-capable hosts list it marked "Requires Hola ≥ X" (never auto-selected), so the operator learns an upgrade of Hola would unlock it.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — An app version that needs a newer Hola cannot be installed or upgraded onto an older host (Priority: P1)

A package author ships a new version of an app that depends on a platform capability added in a specific Hola release. They declare that release as the minimum. An operator whose host is older either never sees that version offered, or is told plainly — before anything is pulled, created or changed — that it needs a newer Hola and which version, and is offered the newest version their host can run.

**Why this priority**: Silent capability loss is the failure mode the whole contract model exists to prevent; without a floor, every new required capability is a latent "installed successfully, works wrongly".

**Independent Test**: With a catalog listing a version whose minimum is above the running Hola version, request it by version and as "latest" through the API, CLI and wizard; confirm the explicit request is refused at preflight, finalize, create and upgrade with the required and running versions named, and that "latest" resolves to the newest compatible version.

**Acceptance Scenarios**:

1. **Given** a host running 0.11.0-rc.18 and a bundle version declaring minimum 0.11.0, **When** the operator runs preflight on a draft for that version, **Then** a `platform-compat` check fails naming 0.11.0 and 0.11.0-rc.18.
2. **Given** the same draft, **When** the operator creates the deployment anyway (API, CLI or wizard), **Then** the request is refused with `HOLA_VERSION_TOO_OLD` and no deployment, release, job or data directory is created.
3. **Given** an installed app, **When** the operator upgrades to a version whose minimum exceeds the host, **Then** the upgrade is refused before any snapshot, pull or pointer move.
4. **Given** an app whose newest version requires a newer Hola and whose previous version does not, **When** the operator asks for the latest version, **Then** the previous (compatible) version is selected and the newer one is shown as requiring Hola ≥ X.
5. **Given** a bundle whose declared minimum is not a readable version, **When** any enforcement point evaluates it, **Then** it is refused (`MIN_HOLA_VERSION_MALFORMED`), never treated as "no minimum".
6. **Given** a bundle that declares no minimum, **When** it is installed on any host, **Then** behaviour is exactly as today.

---

### User Story 2 — Hosts that predate enforcement are never offered a version they would silently run wrongly (Priority: P1)

An operator on an older Hola (which ignores the minimum field) keeps seeing and installing the last version of each app that their host can run correctly. A version that requires a newer platform is advertised only where enforcement-capable hosts look for it.

**Why this priority**: This is the only lever that protects hosts already in the field; the acceptance criteria require the old-host migration policy to be documented and tested.

**Independent Test**: Build a catalog index from a package that declares a minimum; read it with the pre-enforcement reading rules (versions list only) and with the new rules; confirm the old reader sees only floor-free versions and the new reader sees both and filters by floor.

**Acceptance Scenarios**:

1. **Given** a package version declaring a minimum, **When** the catalog index is generated, **Then** that version is listed only in the gated list (with its minimum), and the newest previously published floor-free version stays in the ordinary list.
2. **Given** a pre-enforcement host reading that index, **When** it lists the app's versions, **Then** it sees only floor-free versions.
3. **Given** an enforcement-capable host, **When** it lists the app's versions, **Then** it sees ordinary and gated versions, and gated ones above its own version are marked incompatible and never auto-selected.
4. **Given** the authoring guidance, **When** an author adds a feature, **Then** the guidance says whether the feature is required-class (declare a minimum) or optional/degradable (do not), with a table naming each manifest block.

---

### User Story 3 — A renamed install or second copy gets its own URL everywhere (Priority: P1)

An operator installs a second Vaultwarden named `vault-family`, or installs Actual Budget under the name `budget`. Every value that refers to the app's own public address — wizard previews, stored settings, the running container's environment, and the sign-in callback URLs registered with the identity provider — uses `vault-family.<base-domain>` / `budget.<base-domain>`, never the app id's default host.

**Why this priority**: Apps that build links, WebAuthn origins or OIDC callbacks from a wrong host fail in ways that look like app bugs; multi-instance is advertised and must be consistent.

**Independent Test**: Create drafts for an app whose settings reference the platform host token, rename them, create the deployment, and inspect the stored settings, the rendered app environment and the registered redirect URIs.

**Acceptance Scenarios**:

1. **Given** an app setting whose default is `https://${HOLA_APP_HOST}`, **When** a draft is created, **Then** the stored draft value is still the literal token (intent preserved).
2. **Given** that draft, **When** the operator enters the name `budget` in the wizard, **Then** the setting shows a preview `https://budget.<base-domain>`; changing the name updates the preview.
3. **Given** the deployment is created as `budget`, **When** it is materialized, **Then** the app's environment carries `https://budget.<base-domain>` and the identity provider's redirect URI is `https://budget.<base-domain>/openid/callback`.
4. **Given** the operator typed a literal URL into that setting, **When** the deployment is created under any name, **Then** the literal is kept verbatim.
5. **Given** a draft created by an earlier Hola that already stored a resolved host, **When** it is finalized, **Then** the stored value is left as it is (no silent rewrite).

---

### User Story 4 — Preflight judges the install the operator actually asked for (Priority: P2)

`hola install vaultwarden --name vault-family` on a host where `vaultwarden` is already installed passes preflight's host check for `vault-family.<base-domain>`, and preflight reports the single-instance rule (with how to override it) before create, instead of failing on the default host.

**Why this priority**: The CLI's own hint describes a path that does not work today; the wizard and CLI must agree.

**Independent Test**: With an app installed under its default name, run preflight for a second draft with and without a different name and with and without the override; confirm the routing and instance checks report the requested host and the guard outcome.

**Acceptance Scenarios**:

1. **Given** `remo` installed as `remo`, **When** preflight runs for a new draft with name `remo-beta`, **Then** the routing check passes for `remo-beta.<base-domain>`.
2. **Given** a single-instance app already installed, **When** preflight runs without the override, **Then** an instance check fails with the `ALREADY_INSTALLED` hint; with the override it passes.
3. **Given** a multi-instance app (manifest `multiInstance: true`) already installed, **When** preflight runs for a new name, **Then** the instance check passes without any override.
4. **Given** a preflight call with no name (older clients), **When** it runs, **Then** the checks behave as today (default host).

---

### User Story 5 — An app that receives big uploads gets a longer window, and only that app (Priority: P2)

A photo/video app or document store declares that it accepts large, slow uploads. On a host whose proxy configuration supports it, requests to that app's host may take up to a bounded, documented maximum (default one hour) to arrive. Every other app, the dashboard and the API keep the existing 60-second limit.

**Why this priority**: Real libraries are uploaded over home uplinks; uploads cut off at 60 seconds make those apps unusable for their main job. Weakening the limit for everyone would widen exposure to slow-request abuse.

**Independent Test**: Render the proxy configuration for a set of deployments where one declares large uploads; confirm only that host is routed through the long-window path with its usual protections, that held (Tailscale-only) hosts get nothing, and that the platform-wide entry's limits are unchanged.

**Acceptance Scenarios**:

1. **Given** a deployment whose active manifest declares large uploads and a host whose proxy supports the long-window path, **When** routing is rendered, **Then** that host — and only that host — is served through the long-window path, with exactly the same sign-in gate and header protections as its normal route.
2. **Given** a host whose proxy configuration does not advertise the long-window path, **When** routing is rendered, **Then** the app is routed normally and one warning names the app and why it got no long window.
3. **Given** a Tailscale-only deployment that declares large uploads, **When** routing is rendered, **Then** nothing is emitted for it (no route of any kind).
4. **Given** the platform's stock proxy configuration, **When** inspected, **Then** the public entry's request limits are unchanged and the long-window path is reachable only from inside the proxy, never published on a host port.
5. **Given** an older host that does not understand the declaration, **When** it installs such an app, **Then** the app installs and works except for slow uploads (degradable; no minimum required).

---

### User Story 6 — Private Tailscale ingress is honestly labelled and its real-tailnet record is complete (Priority: P2)

An operator looking at private ingress in the dashboard, CLI or docs is told it is Experimental, what has not been validated on a real tailnet, and where the record is. The validation record lists every required case with the environment, date and result — today, an explicit NOT RUN with exact steps — so whoever has an authorized disposable tailnet can run them without guessing.

**Why this priority**: No claim may outrun its evidence; the prompt makes the Experimental label mandatory when real-tailnet access is unavailable, and it is unavailable here.

**Independent Test**: Read the validation record; confirm every case from the prompt (V1–V10, SC-001, SC-009, positive and negative policy, companion restart/re-approval, HTTPS, private-only fail-closed, cleanup, no access to other apps, tagged identity, auth-mode limits) has a row with environment, date, result and runnable steps. Render the private-ingress card and the CLI help; confirm the Experimental label.

**Acceptance Scenarios**:

1. **Given** the validation record, **When** reviewed, **Then** every row has Environment, Date, Result (`PASS`/`FAIL`/`NOT RUN`) and the exact steps or commands; none is blank.
2. **Given** the dashboard private-ingress card, **When** rendered, **Then** it shows an Experimental label and a one-line statement that real-tailnet validation is pending.
3. **Given** a deployment set to Tailscale-only, **When** routing is rendered by any path, **Then** no public route exists for it (fail-closed), proven by hermetic tests.
4. **Given** an app whose auth mode is `native-oidc` or `forward-auth`, **When** Tailscale-only is requested, **Then** it is refused with `TAILSCALE_ONLY_UNSUPPORTED_AUTH`.

---

### Edge Cases

- Running version is `unknown` (broken install metadata): a bundle with a declared minimum is refused (`HOLA_VERSION_UNKNOWN`); bundles without one are unaffected.
- Prerelease ordering: `0.11.0-rc.18` is older than `0.11.0`; an author targeting a release candidate must name the release candidate.
- Leading `v` in a declared minimum is accepted (`v0.11.0` ≡ `0.11.0`); anything else that is not `MAJOR.MINOR.PATCH[-PRERELEASE]` is malformed.
- The catalog index's copy of the minimum disagrees with the bundle manifest: the manifest wins at every enforcement point; the index copy only steers which version is offered.
- An app whose only versions are all gated: pre-enforcement hosts see no installable version of it (correct: they cannot run it); enforcement-capable but too-old hosts see it listed as requiring a newer Hola.
- A gated version is the deployment's current version and the host is later downgraded: restart/start of an already-installed release is not refused (no new activation); a promote or a new install is.
- Restore-on-install carries the source's settings; a value already holding a concrete host is kept and the existing host-divergence warning still applies.
- A token inside a longer value (`https://${HOLA_APP_HOST}/user-settings`) resolves the same way as a whole-value token.
- A name that slugifies to an invalid or reserved label: preflight reports the same refusal create would.
- An app declares large uploads AND forward-auth: the long-window route carries the same gate, exemptions and identity-secret header as the normal route.
- An operator wants a different long-window limit: not configurable in this iteration (fixed one hour); tracked as a deferred issue.
- Tailscale credentials or a disposable tailnet become available later: rows move from NOT RUN to a result; the Experimental label is removed only when every row passes.

## Requirements *(mandatory)*

### Functional Requirements

**Platform compatibility (task 12)**

- **FR-001**: A bundle manifest MAY declare `minHolaVersion`, a single version floor (not a range) applying to that bundle version only.
- **FR-002**: One shared compatibility check MUST decide every compatibility question from the running Hola version and the declared floor, returning compatible, or incompatible with a code (`hola-version-too-old`, `min-hola-version-malformed`, `hola-version-unknown`), a human message, the required and the running version. A malformed floor and an unknown running version MUST be incompatible (fail closed). No floor MUST be compatible.
- **FR-003**: The server MUST enforce the check at draft preflight (a `platform-compat` check), at draft finalize, at deployment creation (authoritative; before any deployment, release, job, directory or provisioning state exists) and at upgrade (before any snapshot, pull or pointer move). Refusals MUST carry a stable error code (`HOLA_VERSION_TOO_OLD`, `MIN_HOLA_VERSION_MALFORMED`, `HOLA_VERSION_UNKNOWN`) and `details` with `required` and `running`.
- **FR-004**: Starting, stopping, restarting or rolling back an already-installed release MUST NOT be refused by this check.
- **FR-005**: The server is the only enforcement point; clients do not compare versions themselves. The version detail the wizard and CLI read MUST carry the declared floor and whether the running host satisfies it; the wizard's version choice and the CLI's install output MUST show "Requires Hola ≥ X" for an incompatible version and MUST NOT let the operator proceed past it.
- **FR-006**: When no version is pinned, version resolution MUST select the newest version on the requested channel that is compatible with the running host, using the floor the catalog index advertises for it; incompatible newer versions MUST be listed, marked "Requires Hola ≥ X", but never auto-selected.
- **FR-007**: The catalog index MUST carry every floor-declaring version (any channel, any floor value) only in a separate per-app gated list (with its floor), which hosts that predate enforcement do not read, and MUST keep the newest floor-free stable version of that app in the ordinary list. Enforcement-capable hosts MUST read both lists, de-duplicate by version (ordinary list wins on a duplicate) and apply the floor.
- **FR-008**: The catalog's manifest schema and validator MUST accept `minHolaVersion` with exactly the server's validity rule, and the validator MUST reject a malformed floor with an actionable message.
- **FR-009**: Authoring guidance (apps README and the create-app skill, plus Hola's catalog docs) MUST classify each manifest block as required-class or optional/degradable, state that a floor is declared only for required-class features introduced at or after the enforcement release, and describe the old-host policy of FR-007.
- **FR-010**: A refusal raised while resolving a version from the catalog MUST name the newest compatible version when one exists; refusals at finalize, create and upgrade (which do not re-read the catalog) MUST name the required and running versions.

**Named installs and multiple instances (task 20)**

- **FR-011**: A draft MUST keep `${HOLA_APP_HOST}` literal in setting values it seeds from a manifest; resolution MUST happen only when the deployment's final host is known (materialization), using the deployment's stored subdomain. Other platform tokens keep their current behaviour.
- **FR-012**: A value the operator typed MUST never be rewritten; a draft value already holding a concrete host MUST be left as it is.
- **FR-013**: The wizard MUST show, beside any setting whose value contains `${HOLA_APP_HOST}`, a preview resolved from the currently entered name, updated when the name changes. The CLI MUST print the host the install will receive before creating it.
- **FR-014**: Draft preflight MUST accept the intended install name and the multi-instance override; its routing check MUST derive the host exactly as creation does, and an instance check MUST fail (`status: fail`) exactly when creation's single-instance guard would refuse, with a remediation naming the override and a distinct name. Without a name, preflight MUST behave as today.
- **FR-015**: The CLI (`--name`/`--as`, `--allow-multiple`) and the wizard MUST pass the intended name and override to preflight; the SDK MUST expose them typed.
- **FR-016**: OIDC redirect URIs and any platform-built callback URL for a renamed or second install MUST use that install's host (verified for Actual Budget's and Vaultwarden's shapes).
- **FR-017**: The catalog MUST let an app declare `multiInstance` (already accepted by the schema), and the apps whose copies share nothing host-wide per apps#148's audit (webtop) MUST declare it.

**Scoped large uploads (task 25)**

- **FR-018**: A bundle manifest MAY declare `ingress.largeUploads: true` (only a literal `true` counts). It is optional/degradable: hosts that ignore it still run the app.
- **FR-019**: When the proxy configuration advertises the long-window path, the server MUST route a declaring deployment's host through it, carrying the same middlewares, sign-in gate, exemptions and identity protections as its normal route, and MUST NOT route any other host through it.
- **FR-020**: The long-window path MUST be internal to the proxy (never published on a host port), MUST preserve the client's address for the app, and MUST have a bounded request window: a fixed, documented one hour in the stock stack (no operator override in this iteration; deferred to an issue).
- **FR-021**: The platform-wide public entry's request limits MUST stay as they are; no request-body size cap is added or removed (the proxy imposes none today; documented).
- **FR-022**: If the proxy configuration does not advertise the path, a declaring app MUST be routed normally and one warning MUST name it; nothing may route to a path that does not exist.
- **FR-023**: A held (Tailscale-only) host MUST receive nothing on any path.
- **FR-024**: The catalog's manifest schema MUST accept `ingress.largeUploads`; Immich and Paperless-ngx MUST declare it.

**Tailscale validation and labelling (task 14)**

- **FR-025**: Spec 010's validation record MUST have one row per case: V1–V10, SC-001, SC-009, #596-A/B, plus positive and negative policy, companion restart and re-approval, HTTPS certificate, private-only fail-closed, cleanup (sign-out and leftover record), no access to other apps, tagged identity (including an untagged auth key with an advertised tag), and auth-mode limits. Each row MUST carry Environment, Date, Result and exact steps; a case not run MUST say `NOT RUN` and why.
- **FR-026**: Real-tailnet cases MUST only ever be run on an authorized, disposable tailnet, never the owner's production tailnet; the record MUST say so.
- **FR-027**: Until every row passes, private Tailscale ingress MUST be labelled Experimental in the dashboard card, CLI help and docs, and no doc may describe it as supported.
- **FR-028**: Hermetic tests MUST prove private-only never emits a public route (all rendering paths) and unsupported auth modes are refused.

**Ledger and follow-ups**

- **FR-029**: Ledger tasks 12, 14, 20 and 25 (and only these) MUST be updated with hermetic evidence and blockers for every real-host case; none may be marked Verified without real-host evidence.
- **FR-030**: Deferred work MUST become GitHub issues after a duplicate search, never inline TODOs.

### Key Entities

- **Platform floor (`minHolaVersion`)**: per bundle version; a version string; authoritative in the bundle manifest; advisory copy in the catalog index.
- **Compatibility verdict**: compatible, or incompatible with code, message, required version, running version, and (where known) the newest compatible version.
- **Gated version entry**: a catalog index version entry carrying its floor, listed separately from ordinary entries.
- **Feature class**: required-class or optional/degradable, per manifest block, documented.
- **Intended install**: the name (and so subdomain) and multi-instance override an operator intends, carried to preflight.
- **Large-upload declaration**: a per-bundle-version boolean on the ingress block.
- **Long-window path**: an internal proxy entry with a bounded request window, used only by declaring hosts.
- **Validation record row**: case id, check, environment, date, result, steps, notes.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of attempts to install or upgrade to a version whose floor exceeds the running host are refused at the first enforcement point they reach, with zero deployments, releases, jobs or data directories created (hermetic tests at each of the four points).
- **SC-002**: A pre-enforcement reader of a generated catalog index sees 0 floor-declaring versions; an enforcement-capable reader sees all of them, each marked by compatibility.
- **SC-003**: For renamed and second installs, 0 occurrences of the default (app-id) host appear in the stored settings, rendered environment or registered redirect URIs (hermetic tests for Actual Budget- and Vaultwarden-shaped manifests).
- **SC-004**: `hola install <app> --name <other>` passes preflight's host check for the requested name in 100% of cases where the name is free.
- **SC-005**: Exactly the declaring hosts, and no others, are routed through the long-window path; the public entry's limits are byte-identical before and after.
- **SC-006**: 100% of rows in the real-tailnet record carry Environment, Date, Result and steps; 0 blank results; the Experimental label appears on every surface that offers the feature.
- **SC-007**: The full repository gate (lint, typecheck, test, build) passes in both repositories' standard checks; no existing assertion weakened.
- **SC-008**: Every real-host case (VM installs, real uploads, real tailnet) is either recorded with evidence or listed as a ledger blocker — none is reported as passing without it.

## Assumptions

- The next Hola release after 0.11.0-rc.18 is the first enforcement-capable one; any floor a package author declares names that release or later.
- `getHolaVersion()` is the running version for all enforcement; the CLI is not an enforcement point (the server is), but it surfaces the verdict.
- Old hosts read only the ordinary versions list of each catalog app (verified in `catalog.ts`: `app.versions ?? []`, unknown keys ignored).
- An app id whose ordinary list becomes empty is shown on old hosts without an installable version; that is accepted (they cannot run it correctly).
- The proxy is Traefik v3.5; its per-entry request-read window is the only read window, and no per-route equivalent exists; a TLS-passthrough split by server name to a second, loopback-only entry inside the same proxy is how a window is scoped to one host.
- The stock compose stack defines both the long-window entry and the server's knowledge of it in the same file, so they move together on update.

### Constraints of this authoring environment *(recorded 2026-12-15)*

- No Docker daemon, no VM, no tailnet credentials. Every real-host case is recorded as a blocker or NOT RUN with exact steps.
- apps#84 (Vaultwarden/Actual Budget URL defaults switched to the host token) needs a Hola release containing FR-011; it stays blocked until that release exists and is then the first package to declare `minHolaVersion`.

## Dependencies

- **Spec 011** (baseline, ledger) — this branch is stacked on it.
- **Prompt 02 (spec 012)** also edits the catalog manifest schema and validator (grants fields): edits here are localized new properties and a new validator function; merge conflicts resolved by the parent.
- **Prompt 04 (spec 014)** owns draft activation, version refusal at activation, jobs and locks. This spec adds the compatibility check as one narrow call through a new module (`assertPlatformCompat(manifest)`), at the existing create/finalize/promote/preflight sites; it does not restructure activation. Interface offered: `checkPlatformCompat(running, floor)` in `@hola/shared` and `assertPlatformCompat(manifest, running?)` in a new server module, throwing a typed error with `details.code`.
- **Spec 010** (Tailscale ingress) — labelled, not redesigned.
- **try-hola/apps** — schema, validator, catalog builder, docs, and app opt-ins (webtop `multiInstance`; Immich, Paperless-ngx `ingress.largeUploads`).
