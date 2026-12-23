# Spec prompt (verbatim)

Source: Notion "Spec Prompts" row "Hola — Superseded vulnerable versions — warn, refuse and notify once a fixed catalog version exists", Status Ready, read 2026-12-23. Recorded here so the spec's input survives outside Notion.

---

**Status:** Ready (owner approved 2026-12-23, with the owner decisions below). Nothing is built.

**Target spec dir:** next free `NNN-superseded-vulnerable-versions` in try-hola/hola (secondary changes in try-hola/apps)

**Repo(s):** try-hola/apps (scan-summary / catalog metadata: which version fixes which waived finding, exploited flag) + try-hola/hola (install, rollback and update surfaces, CLI/API)

**Dependency:** spec 023 catalog supply chain (signed scan-summary attestation, `security/waivers.json`, weekly rescan); the waiver-reason display work (hola `feat/waiver-reasons`, apps `feat/waiver-reason-in-summary`) if merged first; spec 013 artifact trust; spec 017 catalog qualification.

**Acceptance gate coverage:** G03 (no unresolved critical/high security), G07 (catalog qualification), G08 (upgrade/rollback incl. interruption), G11 (claims agree).

## Why

Spec 023 lets a bundle ship with a fixable CRITICAL finding under a reviewed, expiring waiver. Once a later catalog version clears that finding, the older version is still installable: catalog.json lists one stable version per app (so a normal install already gets the newest), but older versions stay reachable by OCI reference, and some apps list several versions at once (on 2026-12-23 hangar lists 1.4.11 stable plus 2.0.0-rc.2 and 2.0.0-rc.1). An operator on an affected version gets no signal that an update fixes a waived vulnerability. The owner asked whether superseded waived versions should become impossible to install. A full block is wrong for two reasons: rollback to a previous version must keep working (it is the recovery path for a bad update), and many waived findings cannot affect the app as packaged (kernel packages in an image, Windows-only bugs, unused code paths). So this brief proposes graded behavior instead.

## Proposed rules (apply once a fixed version of the same app is in the catalog)

1. **Direct install of a superseded version** (by registry address or an explicit older version): warn that a fixed version exists, name the finding(s) it fixes, show the waiver reason, and require explicit confirmation (UI confirm; CLI flag such as `--allow-superseded`; API field). No confirmation → refused with a clear operator message.
2. **Known-exploited finding** (e.g. listed in CISA's Known Exploited Vulnerabilities catalog, as the Brotli CVE-2026-111497 was on 2026-10-27): refuse *new* installs of the superseded version unless an explicit override is given; **rollback to that version stays allowed** (warned, not refused).
3. **Already-installed affected versions:** the deployment view, `hola show`/`hola ls` and the update check say that an update fixes a waived vulnerability (and whether it is known-exploited). Informational only; nothing is updated automatically.

## Owner decisions (2026-12-23)

1. **Release candidates:** a release candidate does not count as the fixed version for a stable install. Only a stable release does.
2. **Findings that cannot affect the app:** when the waiver reason says so (e.g. a kernel package or a Windows-only bug), Hola does not warn about that finding. The spec decides how Hola tells these waivers apart.
3. **Override for known-exploited findings (rule 2):** an override exists, only the server's operator may use it, and its use is logged.

## Spec Kit implementation brief

1. **Data: "fixed by" mapping.** Decide where the link between a waived finding and the version that clears it comes from, and how Hola gets it trustworthily. Candidates: (a) derived in Hola by comparing signed scan summaries of two catalog versions (finding present in N, absent in N+1); (b) published by apps CI in catalog.json or a signed catalog-level attestation; (c) recorded on the waiver when it is removed. It must be signed or derived from signed data — an unsigned hint must not be able to downgrade a refusal into a warning or vice versa.
2. **Data: exploited flag.** Decide the source for "known exploited": apps CI checks the CISA KEV feed (pinned retrieval, recorded snapshot date, like the Trivy DB digest) and records it per finding in the signed scan summary / rescan output, vs Hola fetching a feed at runtime (not preferred: offline hosts, new network dependency). Record the choice.
3. **Offline / stale data.** Define behavior when the server cannot refresh the catalog or the data is older than N days: rules 1–2 apply on the last verified catalog; never fail open silently; say how stale the information is.
4. **Install, rollback and update paths.** Apply rule 1/2 at install (UI wizard, CLI, API, catalog and direct OCI-reference installs); exempt rollback from refusal; surface rule 3 on installed deployments and in the update check. Reuse the existing typed APIs and verdict model; no new parallel policy engine.
5. **Custom catalogs.** Rules apply only where the data exists (official catalog by default); custom catalogs keep their own policy, matching spec 023.
6. **Out of scope:** unpublishing or yanking versions from the registry (spec 023 put this out of scope); automatic updates; changing waiver expiry policy.

## Open questions for clarify

- Where does Hola get the exploited list and the "fixed by" information, and how is each authenticated? (brief items 1–2)
- What happens on a server that is offline or whose catalog is stale? (item 3)
- Does rollback onto a known-exploited version need a stronger warning, and is it logged?

## Acceptance criteria

- Installing a superseded waived version without confirmation is refused with a message naming the fixed version and finding; with confirmation it installs and the warning is recorded. Tests across UI, CLI and API.
- Known-exploited: new install refused without override; rollback to it succeeds with a warning. Tests cover both.
- An installed affected deployment shows "an update fixes a waived vulnerability" in UI, CLI and the update check.
- Fixed-by and exploited data are verified from signed data; a tampered or missing mapping fails closed per the documented rule, never silently allows. Offline/stale behavior is tested.
- Docs explain the rules, the data sources, rollback's exemption and what is not covered. No claim beyond what is verified.

## Shared execution rules

Read current CLAUDE.md/AGENTS.md/constitution in both repos, spec 023 and the live implementation first; reuse the signing identity, verdict model, scan summaries and qualification records. Never weaken existing signature/provenance/scan checks. No publishing, workflow dispatch, tagging or registry writes without owner approval; merging to apps main publishes bundles. Deferred work becomes issues after a duplicate search. Both repos are public: neutral security wording, no exploit narratives, no secrets.
