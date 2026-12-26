# Getting help with Hola

Hola is a **public beta**, maintained by a small team with no support contract and no
guaranteed response times.

| You want to... | Go to |
|---|---|
| Install Hola for the first time | [Quickstart](docs/quickstart.md), then [Getting started](docs/GETTING_STARTED.md) |
| Update, back up, restore, uninstall | [Operator handbook](docs/operator-handbook.md) |
| Request a feature or an app, or ask a question the docs above do not answer | [Open an issue](https://github.com/try-hola/hola/issues/new/choose). The community channel is on hold: there are no Discussions categories yet, and a channel such as Discord may come later ([details](docs/community/discussions.md)) |
| Report a bug | [Open an issue](https://github.com/try-hola/hola/issues/new/choose) |
| Report a problem with a catalog app | The [catalog repository](https://github.com/try-hola/apps/issues) |
| Report a security vulnerability | **Not a public issue.** See [SECURITY.md](SECURITY.md) |

## Before you ask

Run the built-in diagnostics. They name a fix for each problem they find. (`hola doctor` is on
`main`; no published release has it yet, see [CHANGELOG.md](CHANGELOG.md).)

```bash
hola doctor --host user@your-host
```

When you report a bug, attach a support bundle. It is redacted (no tokens, passwords, keys
or cookies), and it is shown to you in full before it is written. Check it before you share
it:

```bash
hola doctor --export hola-support.json
```

No Discord or other chat account is needed: everything happens on GitHub. The rules for
taking part, and how moderation works, are in the
[community guidelines](docs/community/guidelines.md).

## Which versions are supported

Only the latest release, and `main`. See the [release and support policy](docs/release/POLICY.md)
(proposed) and [SECURITY.md](SECURITY.md).
