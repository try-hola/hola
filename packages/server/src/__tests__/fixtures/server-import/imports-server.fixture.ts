/**
 * Run as a child `bun test` by `server-import-opens-no-port.test.ts`. Not a
 * suite of its own (the name matches no test pattern): it imports `server.ts`
 * STATICALLY, the way the route-level suites do, so the import is evaluated
 * before this file's body can set anything.
 */
import { test, expect } from 'bun:test';

import { route } from '../../../server';

test('server.ts loaded', () => {
  expect(typeof route).toBe('function');
});
