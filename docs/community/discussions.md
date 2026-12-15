# Where to talk about Hola

Hola's community lives in **[GitHub Discussions](https://github.com/try-hola/hola/discussions)**
on this repository. A GitHub account is all you need: there is no Discord, Slack, Matrix or
mailing list to join first, and nothing is announced only in a chat room.

Hola is a public beta run by a small team, with no support contract and no guaranteed
response times ([SUPPORT.md](../../SUPPORT.md)).

## Categories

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
| A question, or something that might be a bug but you are not sure | **Help** |
| A reproducible bug in Hola | [Open an issue](https://github.com/try-hola/hola/issues/new/choose), with the redacted support bundle from `hola doctor --export` |
| A problem with one catalog app | The [catalog repository](https://github.com/try-hola/apps/issues) |
| An idea or an app request | **Requests**. A maintainer turns an accepted request into an issue and links it |
| A security vulnerability | **Never a discussion or a public issue.** Follow [SECURITY.md](../../SECURITY.md) |
| A conduct problem | Not in public. See [CODE_OF_CONDUCT.md](../../CODE_OF_CONDUCT.md#reporting) |

## Security stays private

Discussions, issues and pull requests are public. A vulnerability report in any of them
discloses it to everyone before a fix exists. Use the private route in
[SECURITY.md](../../SECURITY.md). Private vulnerability reporting is **not enabled yet**;
until it is, SECURITY.md tells you to open an issue titled "Security contact request" that
contains no details, and a maintainer arranges a private channel. Moderators delete or hide a
discussion that contains vulnerability details, and contact the author privately.

## How the categories are set up

The forms in [`.github/DISCUSSION_TEMPLATE/`](../../.github/DISCUSSION_TEMPLATE/) take effect
only when a category with the same slug (`help`, `requests`, `showcase`, `announcements`)
exists. Creating the categories and enabling private vulnerability reporting are
repository-settings changes that only the owner can make. They are tracked in the readiness
ledger (task 44 and task 38) and are not done yet.

Owner steps:

1. Discussions is already enabled (**Settings → General → Features → Discussions**).
2. In the **Discussions** tab, open **Categories** (the pencil next to "Categories") and create
   or rename one category per row of the table above, with exactly that slug and format:
   `help` (Question and answer), `requests` (Open-ended discussion), `showcase` (Open-ended
   discussion), `announcements` (Announcement). Delete or archive the default categories that
   are not in the table, so every new discussion gets a form.
3. Open one discussion in each category and check that its form appears.
4. Enable private vulnerability reporting: **Settings → Advanced Security** (named
   **Code security** on some accounts) **→ Private vulnerability reporting → Enable**. Then
   remove the "Not available yet" note from [SECURITY.md](../../SECURITY.md) and the
   matching sentences here and in the [community guidelines](guidelines.md).

The rules for taking part are in the [community guidelines](guidelines.md).
