/**
 * Request body size limits (#889).
 *
 * Two layers:
 *
 * - {@link MAX_REQUEST_BODY_BYTES} is passed to `Bun.serve` as
 *   `maxRequestBodySize`. Bun refuses any larger body with 413 before a handler
 *   runs, whether it declares a `Content-Length` or is sent chunked. It is sized
 *   for the largest legitimate body the API accepts.
 * - {@link requestBodyLimit} is the per-route limit. Every route gets
 *   {@link DEFAULT_BODY_LIMIT_BYTES} (1 MiB, the same as the nginx in front of
 *   the dashboard) except the two that legitimately carry more:
 *   - `POST /api/drafts/:draftId/uploads`: a file added to a draft, as
 *     multipart or as base64 inside JSON (4/3 of the file).
 *   - `POST /api/contracts/restore/index`: a restore provider's index, up to
 *     `MAX_RESTORE_INDEX_ENTRIES` (5000) entries of up to ~1.5 KB each
 *     (a location of up to `MAX_RESTORE_INDEX_STRING` bytes plus the other
 *     fields), so about 7.5 MB at the bound.
 *   {@link refuseOversizedBody} enforces it from the declared `Content-Length`
 *   before anything reads the body. A chunked body declares no length and is
 *   bounded by the server-wide cap instead.
 */

import { metricRouteFor } from '../lib/route-patterns';

const MIB = 1024 * 1024;

/** The server-wide cap, `Bun.serve`'s `maxRequestBodySize`. */
export const MAX_REQUEST_BODY_BYTES = 16 * MIB;

/** The limit for every route not listed in {@link LARGE_BODY_ROUTES}. */
export const DEFAULT_BODY_LIMIT_BYTES = 1 * MIB;

/** Routes allowed more than the default, keyed `METHOD pattern`. */
const LARGE_BODY_ROUTES: ReadonlyMap<string, number> = new Map([
  ['POST /api/drafts/:draftId/uploads', MAX_REQUEST_BODY_BYTES],
  ['POST /api/contracts/restore/index', MAX_REQUEST_BODY_BYTES],
]);

/** The largest body, in bytes, this route accepts. */
export function requestBodyLimit(method: string, pathname: string): number {
  return LARGE_BODY_ROUTES.get(`${method} ${metricRouteFor(pathname)}`) ?? DEFAULT_BODY_LIMIT_BYTES;
}

/** The 413 answer for a body over `limit` bytes. */
export function payloadTooLarge(limit: number): Response {
  return new Response(
    JSON.stringify({
      error: { code: 'PAYLOAD_TOO_LARGE', message: `Request body exceeds the ${limit}-byte limit for this route` },
    }),
    { status: 413, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } },
  );
}

/**
 * A 413 when the request declares a body larger than its route accepts, else
 * null. Reads only the `Content-Length` header, never the body.
 */
export function refuseOversizedBody(req: Request, pathname: string): Response | null {
  const declared = req.headers.get('content-length');
  if (declared === null) return null;
  const length = Number(declared);
  if (!Number.isFinite(length)) return null;
  const limit = requestBodyLimit(req.method, pathname);
  return length > limit ? payloadTooLarge(limit) : null;
}
