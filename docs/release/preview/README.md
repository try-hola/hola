# External preview kit

Requires owner authorization. **Nothing in this kit contacts anyone.** The preview stays NOT RUN
until the owner authorizes recruitment and the channel it happens in; this directory only holds
the process, so that no one improvises it. It supports readiness task 45 and gate G10 in the
[ledger](../LEDGER.md).

## Purpose

Find out whether a person who did not build Hola can install it from the public instructions and
reach their first app without help, on a candidate the project can name exactly. The outcome is
recorded in [`outcomes.json`](outcomes.json), which holds categories and counts only, never names
or contact details, and is checked by `bun run --cwd packages/release preview check`.

## Who and how many

About five to ten people, chosen by the owner and invited by the owner. Aim for at least one
person at each experience level (new, intermediate, experienced) and at least two hardware
classes (an x86_64 mini PC or server, an arm64 single-board computer, a virtual machine). The
record refuses an authorization below five or above ten.

## Roles

- **Owner:** authorizes the preview and its channel, invites participants, holds the only list
  linking a participant to a person, and decides when the preview stops.
- **Observer:** watches one participant at a time, takes notes using [OBSERVATION.md](OBSERVATION.md)
  and does not help.
- **Participant:** reads [CONSENT.md](CONSENT.md), agrees or declines, then installs from the
  public documentation alone.

## Before a session

1. The owner has written an authorization into `outcomes.json` (who approved it, the date, the
   channel, the minimum and maximum number of people).
2. The candidate is frozen and its fingerprint is written into `outcomes.json`, so the results
   are tied to one exact build. A different build means a new preview run.
3. The participant has seen [CONSENT.md](CONSENT.md) and given consent.

## During a session

Follow [OBSERVATION.md](OBSERVATION.md). The four steps recorded per participant are install,
first app, update and backup, each as pass, fail, assisted or not attempted. Feedback goes into
[FEEDBACK.md](FEEDBACK.md) as one item per issue.

## Sanitized diagnostics

If something fails, ask the participant to run `hola doctor --export hola-support.json` on their
own machine. The command shows what it would write and asks before writing a bundle with secrets
removed. The participant reads the bundle first and shares it only if they are comfortable. Then
the owner scans it before it goes anywhere near the repository:

```bash
bun run --cwd packages/release launch sanitize <path to the bundle>
```

A bundle with any finding is not shared further. Diagnostics are never committed.

## Stop conditions

Stop the preview, and tell the owner, when a participant loses data, when a credential or a
private address appears in anything shared, when a participant withdraws, or when two
participants hit the same critical failure.

## After the sessions

Each critical issue gets a tracked issue, a fix and a retest on the current candidate. The record
counts a critical issue as closed only when the retest passed on the same fingerprint. The
announcement decision report ([ANNOUNCE_GO_NO_GO.md](../ANNOUNCE_GO_NO_GO.md)) lists the open ones.
