/**
 * Draft creation that refreshes a stale catalog once before reporting that an
 * app or version does not exist (spec 016, #614).
 *
 * The catalog index is cached (24 h by default). Publishing a version and
 * installing it straight away — the normal shape of catalog work — used to
 * fail with VERSION_NOT_FOUND until the cache expired, with nothing in the
 * error saying a refresh would fix it. Upgrades already refresh once on the
 * same grounds (`resolveUpgradeTargetFresh`, #464); this is the install side.
 *
 * Exactly one refresh, only on the not-found path, so an install that resolves
 * pays nothing. When the retry still fails, the error says whether the catalog
 * was refreshed (`details.catalogRefreshed`) and, when the refresh itself
 * failed, why (`details.refreshError`) — so the operator can tell "it really
 * isn't published" from "the catalog could not be reached".
 */
import type { CreateDraftRequest, CreateDraftResponse } from '@hola/shared';

import { BundleUnavailableError, type ApiError } from '../../middleware/error-mapping';
import type { CatalogService } from './catalog';
import type { DraftService } from './draft';

export interface CatalogRefreshDetails {
  catalogRefreshed: boolean;
  refreshError?: string;
}

/** A catalog lookup miss, carrying whether a refresh was tried. */
export class CatalogMissError extends Error implements ApiError {
  code: string;
  status = 404;
  details: CatalogRefreshDetails & Record<string, unknown>;

  constructor(code: string, message: string, details: CatalogRefreshDetails & Record<string, unknown>) {
    super(message);
    this.name = 'CatalogMissError';
    this.code = code;
    this.details = details;
  }
}

/** VERSION_NOT_FOUND / APP_NOT_FOUND, or null for any other failure. */
export function catalogMissCode(error: unknown): 'VERSION_NOT_FOUND' | 'APP_NOT_FOUND' | null {
  if (error instanceof BundleUnavailableError && error.code === 'VERSION_NOT_FOUND') return 'VERSION_NOT_FOUND';
  if (error instanceof Error && (error.message === 'APP_NOT_FOUND' || (error as ApiError).code === 'APP_NOT_FOUND')) {
    return 'APP_NOT_FOUND';
  }
  return null;
}

function missMessage(code: 'VERSION_NOT_FOUND' | 'APP_NOT_FOUND', req: CreateDraftRequest, error: unknown): string {
  if (code === 'APP_NOT_FOUND') {
    return `App '${req.appId}' is not in the catalog${req.source ? ` source '${req.source}'` : ''}`;
  }
  return error instanceof Error ? error.message : `VERSION_NOT_FOUND: ${req.appId}@${req.version}`;
}

export async function createDraftFresh(
  services: { drafts: Pick<DraftService, 'createDraft'>; catalog: Pick<CatalogService, 'refresh'> },
  req: CreateDraftRequest,
  onRefresh?: (reason: string) => void,
): Promise<CreateDraftResponse> {
  try {
    return await services.drafts.createDraft(req);
  } catch (first) {
    // Install-from-ref has no catalog entry to refresh.
    const code = req.ociRef ? null : catalogMissCode(first);
    if (!code) throw first;

    onRefresh?.(code);
    let refreshError: string | undefined;
    try {
      const results = await services.catalog.refresh(true);
      const failed = (results ?? []).filter((r) => !r.ok);
      if (failed.length) refreshError = failed.map((r) => `${r.id}: ${r.error ?? 'failed'}`).join('; ');
    } catch (e) {
      const details: CatalogRefreshDetails = {
        catalogRefreshed: false,
        refreshError: e instanceof Error ? e.message : String(e),
      };
      throw new CatalogMissError(code, missMessage(code, req, first), { ...details });
    }

    try {
      return await services.drafts.createDraft(req);
    } catch (second) {
      const again = catalogMissCode(second);
      if (!again) throw second;
      throw new CatalogMissError(again, missMessage(again, req, second), {
        catalogRefreshed: true,
        ...(refreshError ? { refreshError } : {}),
      });
    }
  }
}
