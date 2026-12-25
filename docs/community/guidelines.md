# Community guidelines

> **The community channel is on hold.** The Discussions categories named below (**Help**,
> **Requests**, **Showcase**, **Announcements**) have not been created yet, and a channel such as
> Discord may come later instead ([discussions.md](discussions.md)). Until then, use issues and
> [SUPPORT.md](../../SUPPORT.md). These rules apply to whichever channel opens.

These guidelines cover Hola's public spaces: [GitHub Discussions](https://github.com/try-hola/hola/discussions),
issues and pull requests in this repository and in the [catalog repository](https://github.com/try-hola/apps).
Where the categories are and what each is for: [discussions.md](discussions.md). Everything happens
on GitHub: there is no Discord, Slack or other chat server, and none is required. A chat
server is deferred; if one is ever added it will be optional, and nothing will be announced
only there. The
[Code of Conduct](../../CODE_OF_CONDUCT.md) applies everywhere; these guidelines say how it is
put into practice.

## Before you post

- **Search first.** Your question may already have an answer in Discussions, an issue, the
  [quickstart](../quickstart.md) or the [operator handbook](../operator-handbook.md).
- **Run the diagnostics.** `hola doctor --host user@your-host` names a fix for most problems
  it finds. (`hola doctor` is on `main` and not in a release yet; see [SUPPORT.md](../../SUPPORT.md).)
- **Remove private data from anything you paste.** Logs, screenshots and configuration can
  contain your domain, your IP addresses, your name, API keys and tokens. Replace them with
  placeholders such as `hola.example` and `192.0.2.10`. `hola doctor --export` writes a
  support bundle with tokens, passwords, keys and cookies removed, and shows it to you before
  it is written. Read it before you attach it.

## Asking for help

- Use the **Help** category and its form: your Hola version (`hola --version`), how you
  installed it, your host (OS, CPU, Docker version) and what you already tried.
- One problem per discussion. Mark the answer that solved it, so the next person finds it.
- Answers come from volunteers and a small team, with no guaranteed response time. A
  friendly nudge after a week is fine.

## Requests

- Use the **Requests** category. Say what you want to do, not only the feature: "I want my
  family to sign in once" helps more than "add SSO for X".
- Catalog app requests: name the app, link its upstream project and its container image, and
  say whether it supports OIDC, LDAP or neither. Packaging guides are in the
  [catalog repository](https://github.com/try-hola/apps/blob/main/docs/contributing/quickstart.md).
- An upvote is the way to say "me too". A maintainer turns an accepted request into an issue
  and links it from the discussion; a request that will not be done is closed with the reason.

## Showcase

- Share your setup, an app you packaged, or a write-up. Screenshots are welcome **after**
  you have removed your domain, addresses and names from them.
- Credit what you build on. Do not post content you have no right to share.

## Contributing code, docs and apps

- Code and documentation for Hola itself: [CONTRIBUTING.md](../../CONTRIBUTING.md). Run the
  full gate before you open a pull request.
- New catalog apps go to the [catalog repository](https://github.com/try-hola/apps), which
  has its own [review checklist](https://github.com/try-hola/apps/blob/main/docs/contributing/review-checklist.md).
- Discuss a large change in **Requests** first, so nobody spends a weekend on something that
  will not be merged.

## Security

**Never post a vulnerability in a discussion, an issue or a pull request**, and never post a
working exploit. Follow [SECURITY.md](../../SECURITY.md): report privately through GitHub's private
vulnerability reporting.

## Moderation

Moderators are the maintainers with write access to the repository.

| Situation | What moderators do |
|---|---|
| Vulnerability details posted in public | Hide or delete the post at once, then contact the author privately and move the report to the private route |
| Personal data, a key or a token posted by mistake | Hide the post, tell the author, and ask them to rotate the key or token (hiding does not un-leak it) |
| Off-topic, duplicate, or in the wrong category | Move it, or close it with a link to the right place |
| Spam or advertising | Delete it; repeat accounts are blocked |
| A breach of the Code of Conduct | Follow its [enforcement guidelines](../../CODE_OF_CONDUCT.md#enforcement): correction, warning, temporary or permanent ban |
| A heated thread | Lock it temporarily, with a note saying why and for how long |

Moderation decisions are explained in the thread unless that would expose someone's private
data. Report a conduct problem privately, as the [Code of Conduct](../../CODE_OF_CONDUCT.md#reporting)
describes, not in public.

## Announcements

Only maintainers post in **Announcements**: releases, breaking changes and published security
advisories. Every announcement links the release notes or the
[CHANGELOG](../../CHANGELOG.md), and never promises a feature with no release behind it.
