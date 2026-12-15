# Proposed Notion updates (spec 018)

Spec 018 edited only its own queue row in Notion: Status → Submitted, Spec → the branch tree
URL. Every other change to Notion is proposed here for the owner to apply or reject. None of
these has been applied.

## 1. "Security & Code Quality Review — Remediation Tracker (2026-09-21)"

Page id `3e2acfdc54e8818194f0db73767a37ed`. Add this to the dated log, **without** changing
any finding's status:

> 2026-12-15 — **F01–F16 regression re-run (spec 018).** At `f9f5217` (`main` `0abcc02`
> plus spec 018), hermetic only: Linux dev container, Bun 1.3.14, no Docker. Every
> regression test passed, with 0 failures and 0 skips. New invariant tests cover F13, F14 and
> F16 (`packages/release/src/__tests__/september-findings.test.ts`). `bun audit`: no
> vulnerabilities. **Real-host re-verification on this candidate: NOT RUN for all 16.** The
> run each one needs is listed in `docs/security/september-findings.md`. Residual issues
> still open: #536, #549, #551, #552 (#551 and #552 were addressed by spec 013 and await the
> owner's confirmation), and the structural items #534 and #535. #539 and #540 are closed.

## 2. Hola project page (status)

Page id `3c7acfdc54e881058aebcdc063b2855a`. If the page has a status or "where we are"
block, replace it with:

> Public beta, single host and single operator. Latest stable `cli-v0.10.0`; latest
> pre-release `cli-v0.11.0-rc.18`. Specs 011–017 are merged to `main` but **untagged and
> unreleased**. Spec 018 (release docs and governance) is in review. Shipped: SSO through
> Authentik by default (native OIDC, forward-auth, LDAP); app backup through a provider app
> with restore-on-install; release channels; release signing on `main` (no signed release
> published yet, #652). **Not shipped:** scheduled
> platform backups, restoring the platform from the dashboard, notifications, and platform
> MCP aggregation (spec 002 is a draft). Tailscale ingress is **experimental**.

## 3. Any Notion page that describes backup or restore

Use the same three-way distinction as `docs/operator-handbook.md#backup`:

1. App data through a backup provider (Backrest): shipped.
2. Backup of the platform itself: manual, plus the pre-upgrade snapshot `hola update` takes.
3. Scheduled platform backups and restoring the platform from the dashboard: not shipped.

## 4. Any Notion page that mentions MCP

State that only the catalog apps' own MCP endpoints exist (Hindsight, Omnigraph). Platform
aggregation is spec 002, a draft with no implementation. Do not describe it as shipped.

## 5. Owner settings tasks

The governance owner checklist in `docs/release/GOVERNANCE.md` (10 items) could also be
mirrored as a Notion checklist, if the owner tracks settings work there.
