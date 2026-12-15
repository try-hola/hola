# Contract: try-hola/apps `bin/push-oci-package.sh` (immutable)

Usage is unchanged: `push-oci-package.sh <package> <registry-path> [repository] [latest|none]`.

| Remote `:<version>` | Local digest | Result | Exit |
|---|---|---|---|
| absent (registry says not found) | D | push D, then `:latest` rule | 0 |
| D | D | no push (`identical bytes already published`) | 0 |
| E ≠ D | D | `IMMUTABLE_VERSION: <ref> is already published at E; this content is D. Bump the version.` | 3 |
| resolve error other than not-found | — | `cannot determine whether <ref> exists: …` | 4 |

- On success it prints `DIGEST=<D>` on stdout and appends `digest=<D>` to `$GITHUB_OUTPUT` when that is set.
- It never pushes `:latest` for a version containing `-`.
- The selftest (`bin/push-oci-package.selftest.sh`) covers every row plus the pre-release rule, using a stub `oras`.
