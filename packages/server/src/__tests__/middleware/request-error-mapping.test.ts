/**
 * An error thrown out of `route()` — outside a handler's own try — reaches the
 * request middleware's catch. A typed error there kept only a generic 500
 * (#670); it now goes through the shared error mapping, so it answers with the
 * same status and code a handler catching it would have.
 */

import { describe, test, expect } from 'bun:test';

import { createRequestMiddleware } from '../../middleware/request';
import { ConflictError, ForbiddenError, ValidationError } from '../../middleware/error-mapping';

const middleware = createRequestMiddleware();

async function throwing(
  err: unknown,
): Promise<{ res: Response; body: { error: { code: string; message: string; requestId?: string } } }> {
  const req = new Request('http://hola.test/api/anything', { headers: { 'x-request-id': 'req-670' } });
  const res = await middleware(req, async () => {
    throw err;
  });
  return { res, body: (await res.json()) as { error: { code: string; message: string; requestId?: string } } };
}

describe('request middleware: errors thrown from the router', () => {
  for (const [name, err, status, code] of [
    ['ValidationError', new ValidationError('bad input'), 400, 'VALIDATION_ERROR'],
    ['ForbiddenError', new ForbiddenError('not yours'), 403, 'FORBIDDEN'],
    ['ConflictError', new ConflictError('already there'), 409, 'CONFLICT'],
  ] as const) {
    test(`a ${name} keeps its mapped status and code`, async () => {
      const { res, body } = await throwing(err);
      expect(res.status).toBe(status);
      expect(body.error.code).toBe(code);
      expect(body.error.message).toBe(err.message);
      expect(body.error.requestId).toBe('req-670');
      expect(res.headers.get('x-request-id')).toBe('req-670');
    });
  }

  test('an untyped error is a generic 500 that does not echo its message', async () => {
    const { res, body } = await throwing(new Error('secret internals at /var/lib/x'));
    expect(res.status).toBe(500);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).not.toContain('secret internals');
    expect(body.error.requestId).toBe('req-670');
  });
});
