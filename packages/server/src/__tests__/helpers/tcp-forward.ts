/**
 * A TCP forwarder on 127.0.0.1 whose upstream is looked up for every new connection. The
 * Authentik upgrade suite runs the shipped Compose file, which publishes no port for
 * Authentik (Traefik routes to it), and recreates the Authentik containers at every upgrade
 * step, so their bridge addresses change. Forwarding one fixed local port to wherever the
 * container is now gives the suite one origin for the whole run, the origin it also hands
 * Authentik as its Base URL. Bytes are forwarded unchanged, so the Host header is the one
 * the client sent. Test-only; never imported by production code.
 */
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

export interface TcpForward {
  /** The local port, on 127.0.0.1. */
  port: number;
  close(): Promise<void>;
}

/**
 * Listen on 127.0.0.1 (an ephemeral port) and pipe each connection to the address
 * `upstream()` returns at that moment. A connection whose upstream is unknown or refuses
 * is closed, which a client sees as a failed request and retries like any other.
 */
export async function forwardTcp(
  upstream: () => Promise<{ host: string; port: number } | undefined>,
): Promise<TcpForward> {
  const open = new Set<Socket>();
  const server = createServer((client) => {
    open.add(client);
    client.on('close', () => open.delete(client));
    client.on('error', () => client.destroy());
    client.pause();
    upstream().then(
      (target) => {
        if (!target || client.destroyed) {
          client.destroy();
          return;
        }
        const up = connect({ host: target.host, port: target.port });
        open.add(up);
        up.on('close', () => {
          open.delete(up);
          client.destroy();
        });
        up.on('error', () => up.destroy());
        client.on('close', () => up.destroy());
        up.on('connect', () => {
          client.pipe(up);
          up.pipe(client);
          client.resume();
        });
      },
      () => client.destroy(),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of open) s.destroy();
        server.close(() => resolve());
      }),
  };
}
