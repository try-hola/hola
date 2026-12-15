/**
 * Release-artifact trust identities (spec 013, research R2).
 *
 * Every `cli-v<version>` release signs its `SHA256SUMS` keylessly from the
 * release workflow, running on that exact tag. The certificate's subject
 * alternative name is therefore fixed per version; nothing else is accepted.
 * docs/release/ARTIFACT_TRUST.md quotes these strings verbatim.
 */

/** OIDC issuer of every GitHub Actions keyless certificate. */
export const RELEASE_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';

/** Workflow that signs hola releases. */
export const RELEASE_WORKFLOW = 'https://github.com/try-hola/hola/.github/workflows/cli-release.yml';

/** Exact certificate identity a `cli-v<version>` release must carry. */
export function releaseIdentity(version: string): string {
  return `${RELEASE_WORKFLOW}@refs/tags/cli-v${version}`;
}

/** Name of the signed checksum list and its Sigstore bundle in every release. */
export const CHECKSUMS_ASSET = 'SHA256SUMS';
export const CHECKSUMS_BUNDLE_ASSET = 'SHA256SUMS.sigstore.json';
