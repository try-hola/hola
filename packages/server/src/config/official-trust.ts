/**
 * Built-in signature trust root of the OFFICIAL catalog (spec 013, research R2/R3).
 *
 * Official bundles are signed keylessly by the try-hola/apps publishing
 * workflow. A stable version is accepted only from the workflow on `main`
 * (exact identity). A pre-release version is published from same-repo pull
 * requests too, so it is accepted from `main` or a PR merge ref — an anchored
 * pattern that is NEVER used for a stable version.
 *
 * This root applies only to the built-in `hola` source AND only to refs under
 * the official namespace; custom sources and install-by-ref never receive it.
 * docs/release/ARTIFACT_TRUST.md quotes these strings verbatim.
 */

export const OFFICIAL_SOURCE_ID = 'hola';
export const OFFICIAL_NAMESPACE = 'ghcr.io/try-hola/';
export const OFFICIAL_ISSUER = 'https://token.actions.githubusercontent.com';
export const OFFICIAL_STABLE_IDENTITY =
  'https://github.com/try-hola/apps/.github/workflows/build-and-publish.yml@refs/heads/main';
export const OFFICIAL_PRERELEASE_IDENTITY_REGEXP =
  '^https://github\\.com/try-hola/apps/\\.github/workflows/build-and-publish\\.yml@refs/(heads/main|pull/[1-9][0-9]*/merge)$';

export interface OfficialTrust {
  stableIdentity: string;
  prereleaseIdentityRegexp: string;
  issuer: string;
  namespace: string;
}

export const OFFICIAL_TRUST: OfficialTrust = {
  stableIdentity: OFFICIAL_STABLE_IDENTITY,
  prereleaseIdentityRegexp: OFFICIAL_PRERELEASE_IDENTITY_REGEXP,
  issuer: OFFICIAL_ISSUER,
  namespace: OFFICIAL_NAMESPACE,
};
