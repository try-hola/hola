# Contract: `release launch …`

```bash
bun run --cwd packages/release launch claims check            # registry + rendered view + placeholder; exit 0/1/2
bun run --cwd packages/release launch claims render           # rewrite docs/launch/CLAIMS.md (refuses an invalid registry)
bun run --cwd packages/release launch sanitize <path>... [--secrets-file F] [--deny-file F] [--json]
bun run --cwd packages/release launch drafts <dir> [--deny-file F] [--json]
```

- All commands are offline and read-only except `claims render`.
- Exit codes: `0` clean, `1` findings printed (`file:line: rule: message`), `2` usage or unreadable input.
- `sanitize` walks directories recursively; skips `node_modules` and `.git`; treats
  `.png .gif .webm .mp4 .jpg .jpeg` as media (metadata + required `<file>.visible.txt`),
  everything else as text (files over 5 MiB that are not media are reported, not read).
- `--deny-file` defaults to `$HOLA_SANITIZE_DENY_FILE` when set. Neither file may live inside
  the repository (refused with exit 2: a deny list in the repo would itself be the leak).
- No output ever contains a matched known-secret or deny-list value; findings name the rule
  and a positional hint.
- `drafts` applies the rules in `data-model.md` and the sanitize rules to every `*.md` in `<dir>`.

The default test suite runs `claims check` over the committed registry (so CI enforces it)
and runs `sanitize` over `docs/launch/`, `docs/community/` and `.github/DISCUSSION_TEMPLATE/`.
