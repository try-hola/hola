# Where to talk about Hola

> **The community channel is on hold.** The Discussions categories on this page have not been
> created, so their forms do not appear yet, and a different channel (Discord, for example) may
> come later instead. Until then, report a bug or ask for a feature or an app with an
> [issue](https://github.com/try-hola/hola/issues/new/choose), and follow [SUPPORT.md](../../SUPPORT.md)
> for everything else. Security reports always go through [SECURITY.md](../../SECURITY.md).

This page is the plan for a community space in
**[GitHub Discussions](https://github.com/try-hola/hola/discussions)** on this repository. Today
a GitHub account is all you need: there is no Discord, Slack, Matrix or mailing list to join
first, and nothing is announced only in a chat room.

Hola is a public beta run by a small team, with no support contract and no guaranteed
response times ([SUPPORT.md](../../SUPPORT.md)).

## Categories

The planned categories, for when the channel opens. None of them exists yet.

| Category | Use it for | Format | Who can start one | Form |
|---|---|---|---|---|
| **Help** | "How do I…?", install and upgrade trouble, "is this expected?" | Question and answer: mark the reply that solved it | anyone | [help.yml](../../.github/DISCUSSION_TEMPLATE/help.yml) |
| **Requests** | Ideas for Hola itself, or an app you would like in the catalog | Open-ended discussion | anyone | [requests.yml](../../.github/DISCUSSION_TEMPLATE/requests.yml) |
| **Showcase** | Your setup, a screenshot, an app you packaged, a write-up | Open-ended discussion | anyone | [showcase.yml](../../.github/DISCUSSION_TEMPLATE/showcase.yml) |
| **Announcements** | Releases, breaking changes, security advisories once published | Announcement | maintainers only | [announcements.yml](../../.github/DISCUSSION_TEMPLATE/announcements.yml) |

Each form asks for what a helper needs (your Hola version, your host, what you tried), so a
question can be answered without a round of follow-ups.

## Which place for what

| You have... | Go to |
|---|---|
| A question, or something that might be a bug but you are not sure | **Help** (on hold: see [SUPPORT.md](../../SUPPORT.md) for now) |
| A reproducible bug in Hola | [Open an issue](https://github.com/try-hola/hola/issues/new/choose), with the redacted support bundle from `hola doctor --export` |
| A problem with one catalog app | The [catalog repository](https://github.com/try-hola/apps/issues) |
| An idea or an app request | **Requests** (on hold: [open an issue](https://github.com/try-hola/hola/issues/new/choose) for now). A maintainer turns an accepted request into an issue and links it |
| A security vulnerability | **Never a discussion or a public issue.** Follow [SECURITY.md](../../SECURITY.md) |
| A conduct problem | Not in public. See [CODE_OF_CONDUCT.md](../../CODE_OF_CONDUCT.md#reporting) |

## Security stays private

Discussions, issues and pull requests are public. A vulnerability report in any of them
discloses it to everyone before a fix exists. Use the private route in
[SECURITY.md](../../SECURITY.md): GitHub private vulnerability reporting, which is enabled
on this repository. Moderators delete or hide a
discussion that contains vulnerability details, and contact the author privately.

## How the categories are set up

The forms in [`.github/DISCUSSION_TEMPLATE/`](../../.github/DISCUSSION_TEMPLATE/) take effect
only when a category with the same slug (`help`, `requests`, `showcase`, `announcements`)
exists. Creating the categories is a repository-settings change that only the owner can make.
The owner has put the community channel on hold, so the categories are not being created for now;
the readiness ledger records task 44 as deferred. Private vulnerability
reporting, the other owner setting, was enabled on both repositories (checked 2026-12-24).

Owner steps, for when the channel is resumed with GitHub Discussions:

1. Discussions is already enabled (**Settings → General → Features → Discussions**).
2. In the **Discussions** tab, open **Categories** (the pencil next to "Categories") and create
   or rename one category per row of the table above, with exactly that slug and format:
   `help` (Question and answer), `requests` (Open-ended discussion), `showcase` (Open-ended
   discussion), `announcements` (Announcement). Delete or archive the default categories that
   are not in the table, so every new discussion gets a form.
3. Open one discussion in each category and check that its form appears.
4. Done (checked 2026-12-24): private vulnerability reporting is enabled (**Settings →
   Advanced Security**, named **Code security** on some accounts, **→ Private vulnerability
   reporting**), and the "Not available yet" notes are gone from
   [SECURITY.md](../../SECURITY.md), this page and the [community guidelines](guidelines.md).

The rules for taking part are in the [community guidelines](guidelines.md).
