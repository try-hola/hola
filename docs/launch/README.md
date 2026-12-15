# Launch material: claims, captures and checks

This directory holds what the public launch may say about Hola, and the tools that keep
launch material honest. The material itself (the announcement, the articles, the series
plan, screenshots, the install GIF and the demo) is **not** in this repository: drafts and
media stay private until the owner publishes them. Readiness tasks 40, 42, 43 and 44 in the
[ledger](../release/LEDGER.md) track it; the public website is task 41 and is out of scope
here.

All commands run from the repository root with Bun 1.3.14.

## The claims registry

[`claims.json`](claims.json) is the only source of what launch material may state. Each claim
has an identifier (`HC-NNN`), its exact wording, a kind, its sources (a file in this
repository, optionally a heading in it, or a page under `github.com/try-hola/`), and the
ledger task or gate it rests on. [`CLAIMS.md`](CLAIMS.md) is rendered from it; do not edit it
by hand.

| Kind | Meaning |
|---|---|
| `capability` | True on `main` (each carries a qualifier when it is not in a release yet) |
| `limit` | A stated limitation or something not shipped. Say it; never imply the opposite |
| `process` | How the project works: support, security reporting, contributing |
| `cut` | Registered so that it can never be claimed: wireframe or historical claims that never shipped |

```bash
bun run --cwd packages/release launch claims check    # sources resolve, ledger refs exist, CLAIMS.md current
bun run --cwd packages/release launch claims render   # after editing claims.json
```

The check fails when a source file or heading is missing, a URL is outside the allowed
prefixes, a ledger reference does not exist, a `capability` or `process` claim rests on a
ledger entry that is `Not started` or `Deferred` (it must be a `limit`, or cut), or the
rendered view is stale. It runs in the default test suite, so CI enforces it.

## The landing page placeholder

The public website and its address are undecided (readiness task 41, prompt 09). Launch
material refers to the landing page only as `{{HOLA_LANDING_URL}}`, which is defined once, in
`claims.json` under `placeholders`, with no value. No other file in this repository may contain
it outside this directory and `specs/`, and no candidate site host is written down anywhere.
When the site exists, set the value there and substitute it at publication time.

## Drafts

Every factual sentence in a draft cites a claim, `[HC-NNN]`. Every draft except the series
plan ends with a claims table:

```markdown
## Claims

| ID | Claim | Source | Ledger |
|---|---|---|---|
| HC-003 | One front door … | `docs/ARCHITECTURE.md#request-topology-production-stack` | task 01: In review |
```

The ledger cell quotes the ledger as it is now (`task NN: <status>`, `gate GNN: <status>`, or
`limit` for a claim with no ledger entry), so a draft fails validation the moment the ledger
moves under it and must be re-read before it is published.

```bash
bun run --cwd packages/release launch drafts /path/to/private/drafts [--deny-file F]
```

The drafts directory must be outside the repository. The validation fails on an unregistered
or malformed identifier, a cut claim (or one of its forbidden phrases), a missing or
mismatched claims table, a stale ledger cell, an undefined placeholder, an announcement
(`00-*.md`) without `{{HOLA_LANDING_URL}}`, a host name that is not `github.com`,
`raw.githubusercontent.com`, `ghcr.io` or a documentation name, a GitHub or GHCR account other
than `try-hola`, and every sanitization finding below. Forbidden phrases are matched on
normalized text, so a dash variant, Markdown emphasis or a line wrap does not hide one, and a
claims-table source cell must name a registered source exactly.

## Sanitization

```bash
bun run --cwd packages/release launch sanitize <path>... [--secrets-file F] [--deny-file F] [--json]
```

It fails on e-mail addresses (internationalized ones too), IPv4 and IPv6 addresses,
IP-embedding host names (`*.sslip.io`, `*.nip.io`), tailnet names (`*.ts.net`), private-zone
names (`.lan`, `.local`, `.home`, `.internal`, `.home.arpa`), private keys (PEM, OpenSSH, PGP,
PuTTY), API tokens (GitHub classic and fine-grained, AWS, Slack tokens and webhooks, npm,
Stripe, `tskey-` keys, GitLab, Google, `sk-` keys, JWTs, bearer credentials in any case),
credential assignments, passwords in URLs, personal home directories, and metadata in images
and video, including bytes appended after the end of a PNG or GIF. Documentation names and
addresses (`hola.example`, `example.com`, `192.0.2.0/24`, `2001:db8::/32`) pass. Every image or video needs a `<file>.visible.txt` record of
the text that was on screen, which is scanned too; a person still reviews every frame for
text inside images.

Two inputs are private and must live **outside** the repository (the command refuses them
otherwise, because a list of the owner's real names and domains in the repository would be the
leak): the capture run's known-secrets file, and the operator's deny list of real domains,
names and hosts (`--deny-file`, or `HOLA_SANITIZE_DENY_FILE`). Findings never print a matched
secret or deny-list value.

## Captures: screenshots, install GIF, demo

```bash
bin/vm-capture --release cli-vX.Y.Z[-rc.N]           # real run (Proxmox, test CA, qualified release)
bin/vm-capture --release cli-vX.Y.Z --dry-run        # rehearsal: fakes every VM, CLI, browser and ffmpeg step
bash bin/vm-capture.selftest.sh                       # offline selftest
```

`bin/vm-capture` reuses the qualification harness (`bin/vm-create`, `bin/vm-wait-ssh`, the
trusted test TLS of `bin/vm-test-ca` and `bin/lib/trusted-tls.sh`, and the app helpers in
`bin/lib/app-test.sh`); it adds no second framework. It refuses to start (exit 3) unless the
tag is exact, exists on `origin`, and has a committed `QUALIFIED` report under
[`docs/release/qualification/`](../release/README.md#run-qualification-locally-and-in-ci):
tracked by git, unmodified, not a dry run, and qualified by the harness's own verdict over its
cases, not only by its `verdict` field. As in `bin/vm-qualify`, the server is the published
release and the CLI that prints the transcript is the one in this working tree; the manifest
records the harness commit.
It bootstraps that exact tag on a disposable VM with a timed transcript, installs Homepage,
Dozzle (`--grant container-logs@1`) and Backrest (`--grant backup@1`), and records:

| Output (under `logs/capture/<tag>/`, never committed) | What |
|---|---|
| `screens/*.png` | Sign-in, apps, catalog, Homepage, Dozzle, Backrest |
| `install.gif` | The bootstrap transcript replayed, at most 30 seconds |
| `demo.webm` | 2–3 minutes: install → sign in → Homepage → Dozzle → Backrest |
| `*.visible.txt` | The text on screen for each image and video |
| `SANITIZE.txt` | The sanitization result; anything but `PASS` means the run's media are unusable |
| `UNSANITIZED` | Written when the output directory is created and removed only when the run passes, so a failed, killed or crashed run is always marked |

The host's address and generated names are masked in the page before each capture
(`hola.example`, `192.0.2.10`). The admin key and the sign-in password exist only in the
process environment and a private working directory (the known-secrets file, the generated
`.env` and the raw transcript) outside the output directory, removed when the run exits.

**Status:** no capture has run. No release is qualified yet, and this environment has no
Proxmox host. The capture run is a blocker on readiness task 42, never a pass. A `--dry-run`
is never evidence of a capture.

## The architecture diagram

[`docs/architecture-diagram.md`](../architecture-diagram.md) is the text diagram for launch
material. It uses only the components and names in [ARCHITECTURE.md](../ARCHITECTURE.md),
which a test enforces.
