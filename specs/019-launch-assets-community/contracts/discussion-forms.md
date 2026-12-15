# Contract: Discussions category forms

One file per category slug in `.github/DISCUSSION_TEMPLATE/`: `help.yml`, `requests.yml`,
`showcase.yml`, `announcements.yml`. The community test enforces, for each file:

- valid YAML mapping with a `body` list (and optional `title`, `labels`);
- no top-level `name` or `description` (issue-form keys GitHub ignores for discussions);
- every body element has a `type` in `markdown | textarea | input | dropdown | checkboxes`;
  non-markdown elements have a unique `id` and `attributes.label`;
- at least one element with `validations.required: true`;
- the first element is `markdown` and mentions `SECURITY.md`;
- the slug set equals the category plan in `docs/community/discussions.md`.

The forms take effect only when the owner creates categories with these slugs (owner step).
