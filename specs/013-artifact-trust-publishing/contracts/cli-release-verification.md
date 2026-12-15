# Contract: CLI release verification

## Inputs
- `HOLA_SIGSTORE_TRUSTED_ROOT` (optional): a path to a Sigstore `trusted_root.json`. When it is unset, the snapshot embedded at build time is used.
- `--allow-unverified` on `hola bootstrap`, `hola update` (it covers self-update too) and `hola init` if it downloads. It applies per invocation only, and nothing reads it from the environment.

## Algorithm (`verifyReleaseChecksums(version, fetch)`)
1. Fetch `…/releases/download/cli-v<v>/SHA256SUMS`.
   - HTTP 404 → `unsigned`.
   - Any other failure → `unverifiable`.
2. Fetch `SHA256SUMS.sigstore.json`.
   - 404 or a parse error → `unverifiable` ("checksum list present but its signature bundle is missing or unreadable").
3. Verify the bundle over the exact `SHA256SUMS` bytes with policy:
   - SAN = `https://github.com/try-hola/hola/.github/workflows/cli-release.yml@refs/tags/cli-v<v>`;
   - issuer = `https://token.actions.githubusercontent.com`.

   Map the outcome:
   - `SIGNATURE_ERROR` / `UNTRUSTED_SIGNER_ERROR` → `failed`;
   - trust-material errors → `unverifiable`.
4. Parse `SHA256SUMS`: each line is `<64 hex>  <name>`. A malformed line → `failed`.
5. `verifyAsset(name, bytes)`: if the name is missing from the list → `failed`. If the sha256 differs → `failed`. Otherwise → `verified`.

## Consumers
- **Self-update**:
  - Download the binary to memory, then call `verifyAsset`. Only then write and rename it over the old binary.
  - `failed` → throw `RELEASE_VERIFICATION_FAILED`; the old binary is untouched.
  - `unsigned`/`unverifiable` without the opt-in → throw `RELEASE_UNVERIFIED`, naming `--allow-unverified`.
- **Bootstrap/update**:
  - Verify locally, then take the archive's expected sha256 and call `buildFetchBundleCommand(url, dir, expectedSha256?)`. That command runs, on the host:
    1. download to tmp;
    2. compute the sha256 with `sha256sum` or `shasum -a 256` (neither present → exit 45 `nohash`);
    3. compare (mismatch → exit 44 `checksum`) before `tar x`.
  - When the archive is unverified and the opt-in was given, no expected hash is passed, the step is skipped, and the CLI prints a warning.

## Exit codes (remote fetch)
| code | kind |
|---|---|
| 41 | tmpfile (existing) |
| 42 | download (existing) |
| 43 | extract (existing) |
| 44 | checksum (**new**) — archive did not match the verified list; nothing extracted |
| 45 | nohash (**new**) — host has neither sha256sum nor shasum |

## Messages
Every refusal names the version and the asset, the expected identity, and the opt-in when one exists. A pass with the opt-in prints `WARNING: <asset> for <version> was NOT verified: <reason>`.
