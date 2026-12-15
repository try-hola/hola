/**
 * The scalar bundle-manifest fields the server reads directly (not through a
 * block coercer like `coerceManifestAuth`): `multiInstance`, `ingress.service`,
 * `ingress.largeUploads` and the platform floor `minHolaVersion`.
 *
 * Kept in one pure function so the cross-repo agreement check
 * (`manifest-contract.ts`, hola#642) exercises exactly what `CatalogService`
 * runs against try-hola/apps' `schemas/manifest.schema.json`. A field added here
 * must be added to `MANIFEST_FIELD_CONTRACT` too.
 */
export interface ManifestPlatformFields {
  /** #246: only a literal `true` opts out of the singleton guard; absent otherwise. */
  multiInstance?: true;
  /** The compose service Traefik routes to: a non-empty string, trimmed. */
  ingressService?: string;
  /** spec 015 / hola#623: only a literal `true` asks for the large-upload lane. */
  largeUploads?: true;
  /**
   * spec 015 / hola#417: the AUTHORITATIVE platform floor (the catalog index's
   * is advisory). Kept verbatim, even when malformed, so every enforcement point
   * refuses it as unreadable rather than treating it as absent: a floor the
   * author declared but this host cannot read is a requirement, not noise. Any
   * present non-string value is stringified for the same reason.
   */
  minHolaVersion?: string;
}

export function coerceManifestPlatformFields(manifest: { multiInstance?: unknown; ingress?: unknown; minHolaVersion?: unknown }): ManifestPlatformFields {
  const ingress = manifest.ingress && typeof manifest.ingress === 'object' && !Array.isArray(manifest.ingress) ? (manifest.ingress as { service?: unknown; largeUploads?: unknown }) : undefined;
  const out: ManifestPlatformFields = {};
  if (manifest.multiInstance === true) out.multiInstance = true;
  if (typeof ingress?.service === 'string' && ingress.service.trim()) out.ingressService = ingress.service.trim();
  if (ingress?.largeUploads === true) out.largeUploads = true;
  const rawFloor = manifest.minHolaVersion;
  if (rawFloor !== undefined && rawFloor !== null) out.minHolaVersion = String(rawFloor);
  return out;
}
