/**
 * `POST /api/drafts/:id/finalize` keeps a platform-floor refusal structured
 * (spec 015, FR-003).
 *
 * `finalizeDraft` raises a 400 `ValidationError` whose `details` carry
 * `{ code, required, running }` — the fields the CLI and SDK key on. The
 * route used to collapse every non-404/409 failure into a bare 500
 * `DRAFT_FINALIZATION_FAILED`, which discarded all of it. Driven through
 * `route()` with the service's refusal injected, so the test pins the HTTP
 * mapping itself (the refusal's own rules are covered in
 * deployments/platform-compat-enforcement.test.ts).
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';

import { setupTestServer, teardownTestServer, TEST_BASE_URL } from '../utils/server';
import { route } from '../../server';
import { getServices } from '../../services/simple-factory';
import { ValidationError } from '../../middleware/error-mapping';

async function finalize(draftId: string): Promise<Response> {
  const req = new Request(`${TEST_BASE_URL}/api/drafts/${draftId}/finalize`, { method: 'POST' });
  return route(new URL(req.url), req);
}

describe('finalize route: platform-floor refusal (spec 015)', () => {
  beforeAll(async () => {
    await setupTestServer();
  });

  afterAll(async () => {
    await teardownTestServer();
  });

  test('a HOLA_VERSION_TOO_OLD refusal is a 400 that keeps its details', async () => {
    const drafts = getServices().drafts;
    const original = drafts.finalizeDraft.bind(drafts);
    drafts.finalizeDraft = async () => {
      throw new ValidationError("'demo' 2.0.0: This app version requires Hola 0.12.0 or newer; this host runs 0.11.0.", {
        code: 'HOLA_VERSION_TOO_OLD',
        required: '0.12.0',
        running: '0.11.0',
      });
    };
    try {
      const res = await finalize('d-floor');
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string; message: string; details?: Record<string, unknown> } };
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.details).toMatchObject({ code: 'HOLA_VERSION_TOO_OLD', required: '0.12.0', running: '0.11.0' });
      expect(body.error.message).toContain('requires Hola 0.12.0');
    } finally {
      drafts.finalizeDraft = original;
    }
  });

  test('an untyped failure is still the generic 500 it was', async () => {
    // MockDraftService throws a plain Error for an unknown draft.
    const res = await finalize('no-such-draft');
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('DRAFT_FINALIZATION_FAILED');
  });
});
