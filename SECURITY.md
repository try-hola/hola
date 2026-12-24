# Security Policy

## Supported versions

Hola is under active development and does not yet maintain long-term support
branches. Security fixes are applied to the latest release and to `main`. Please
run a recent release before reporting an issue.

What Hola protects, what it trusts, and its known limits are in the
[security model](docs/security/threat-model.md). The proposed support window and
disclosure timeline are in the [release policy](docs/release/POLICY.md).

## Dependency advisories

Advisories against Hola's own dependency tree do not need a private report — they
are already public. `bun audit` must report **zero** on `main`, enforced by
[`.github/workflows/audit.yml`](.github/workflows/audit.yml). The policy, how a
finding is fixed, and the procedure for the rare advisory that cannot be fixed
are in [`docs/DEPENDENCY_AUDIT.md`](docs/DEPENDENCY_AUDIT.md).

## Reporting a vulnerability

**Please do not open a public issue for security vulnerabilities.**

Report privately through GitHub's
[private vulnerability reporting](https://github.com/try-hola/hola/security/advisories/new)
(Security → Advisories → *Report a vulnerability*). This opens a confidential
advisory visible only to the maintainers.

Private vulnerability reporting is enabled on this repository (checked 2026-12-24).
It is the only route for a report: please do not use public issues, discussions or
pull requests.

Please include:

- a description of the vulnerability and its impact,
- the affected component (`server`, `web`, `cli`, `compose`, or another package),
- reproduction steps or a proof of concept,
- any known mitigations.

## What to expect

The maintainer, [@pofallon](https://github.com/pofallon), acknowledges every report within 7 days. Once a report is confirmed, we share a plan for the fix; we do not promise a fix date. We follow a 90-day coordinated-disclosure window.

- We will keep you informed as we investigate and work on a fix.
- Once a fix is released, we are happy to credit you in the advisory unless you
  prefer to remain anonymous.

Thank you for helping keep Hola and its users safe.
