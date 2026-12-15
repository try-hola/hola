/**
 * Refusals that must happen BEFORE a release is staged or activated (spec 014).
 */
import { ValidationError } from '../../middleware/error-mapping';
import type { FinalizedArtifacts } from './draft';

/**
 * Refuse finalized artifacts that carry no compose file (spec 014 FR-002, #562).
 *
 * Such a release can only fail later, in the deploy job, as "Active release has
 * no compose file" — after the pointer has already moved off a working release.
 * `null` artifacts (the in-memory service has no draft store) are not refused:
 * there is nothing to stage and nothing is ever run.
 */
export function assertReleaseComplete(artifacts: FinalizedArtifacts | null): void {
  if (artifacts && !artifacts.composeOverride?.trim()) {
    throw new ValidationError(
      `The finalized draft for ${artifacts.manifest.appId}@${artifacts.manifest.version} carries no compose file, so no release was created. Add a compose file to the draft and finalize it again.`,
      { code: 'RELEASE_INCOMPLETE', appId: artifacts.manifest.appId, version: artifacts.manifest.version },
    );
  }
}
