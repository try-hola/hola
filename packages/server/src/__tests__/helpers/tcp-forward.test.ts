/**
 * The forwarder the Authentik upgrade suite reaches Authentik through (`tcp-forward.ts`).
 * Hermetic: two local HTTP servers stand in for a container before and after it is recreated
 * on a new address.
 */
import { describe, test, expect } from 'bun:test';

import { forwardTcp } from './tcp-forward';

describe('forwardTcp', () => {
  test('forwards each new connection to the upstream of that moment, with the Host the client sent', async () => {
    const serve = (name: string) =>
      Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: (req) => new Response(`${name} ${req.headers.get('host')} ${'x'.repeat(200_000)}`),
      });
    const first = serve('first');
    const second = serve('second');
    let target: number | undefined = first.port;
    const fwd = await forwardTcp(async () => (target ? { host: '127.0.0.1', port: target } : undefined));
    const get = async () => {
      const res = await fetch(`http://127.0.0.1:${fwd.port}/`, { keepalive: false });
      return (await res.text()).split(' ').slice(0, 2).join(' ');
    };
    try {
      expect(await get()).toBe(`first 127.0.0.1:${fwd.port}`);
      target = second.port;
      expect(await get()).toBe(`second 127.0.0.1:${fwd.port}`);
      // A large body arrives whole.
      const res = await fetch(`http://127.0.0.1:${fwd.port}/`, { keepalive: false });
      expect((await res.text()).length).toBeGreaterThan(200_000);
      target = undefined;
      await expect(fetch(`http://127.0.0.1:${fwd.port}/`, { keepalive: false })).rejects.toThrow();
    } finally {
      await fwd.close();
      await first.stop(true);
      await second.stop(true);
    }
  });
});
