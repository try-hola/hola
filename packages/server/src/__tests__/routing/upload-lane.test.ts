/**
 * Large-upload lane (spec 015, hola#623).
 *
 * Proves the lane is scoped: only a host whose active release declared
 * `ingress.largeUploads` is handed to the `uploads` entrypoint, only when the
 * stack advertises the lane, never for a held (tailscale-only) host, and the
 * output for every other stack is byte-identical to the pre-lane renderer.
 */

import { describe, test, expect, beforeEach } from 'bun:test';
import { parse as parseYAML } from 'yaml';

import {
  RealRoutingService,
  UPLOAD_LANE_ADDRESS,
  UPLOAD_LANE_ENTRYPOINT,
  UPLOAD_LANE_SERVICE,
  parseUploadLaneReadTimeout,
  uploadLaneEnabled,
} from '../../services/core/routing';
import { MockStorageService } from '../../services/core/storage';

const DYNAMIC = 'runtime/traefik/dynamic.yml';

describe('upload lane', () => {
  let storage: MockStorageService;

  beforeEach(() => {
    storage = new MockStorageService();
  });

  function service(uploadLane: boolean): RealRoutingService {
    return new RealRoutingService(storage, { baseDomain: 'local.hola', uploadLane });
  }

  test('lane on: a declaring host is served on the lane alone and gets an SNI passthrough', async () => {
    const routing = service(true);
    const immich = {
      ...routing.generateRule({ deploymentId: 'immich-a', appName: 'immich', port: 2283 }),
      largeUploads: true,
    };
    const gitea = routing.generateRule({ deploymentId: 'gitea-a', appName: 'gitea', port: 3000 });
    await routing.activateRoute(immich);
    await routing.activateRoute(gitea);

    const dynamic = parseYAML(await storage.readFileAsString(DYNAMIC));
    // On the lane ONLY: Traefik matches an HTTPS router's Host on its SNI
    // before a TCP passthrough router, so a router left on `websecure` would
    // take every connection and the lane would carry nothing.
    expect(dynamic.http.routers['immich-a'].entryPoints).toEqual([UPLOAD_LANE_ENTRYPOINT]);
    // The same gate as on the platform entrypoint.
    expect(dynamic.http.routers['immich-a'].middlewares).toEqual(['hola-hsts', 'hola-strip-identity']);
    // An app that did not declare stays on the platform entrypoint alone.
    expect(dynamic.http.routers['gitea-a'].entryPoints).toEqual(['websecure']);

    expect(Object.keys(dynamic.tcp.routers)).toEqual(['immich-a-upload-lane']);
    expect(dynamic.tcp.routers['immich-a-upload-lane']).toEqual({
      rule: 'HostSNI(`immich.local.hola`)',
      entryPoints: ['websecure'],
      service: UPLOAD_LANE_SERVICE,
      tls: { passthrough: true },
    });
    // PROXY protocol v2 rides a TCP serversTransport, not the deprecated
    // service-level `loadBalancer.proxyProtocol` (#649).
    expect(dynamic.tcp.services[UPLOAD_LANE_SERVICE]).toEqual({
      loadBalancer: { serversTransport: UPLOAD_LANE_SERVICE, servers: [{ address: UPLOAD_LANE_ADDRESS }] },
    });
    expect(dynamic.tcp.services[UPLOAD_LANE_SERVICE].loadBalancer.proxyProtocol).toBeUndefined();
    expect(dynamic.tcp.serversTransports).toEqual({ [UPLOAD_LANE_SERVICE]: { proxyProtocol: { version: 2 } } });
  });

  test('lane on: every router of a gated declaring host moves together (outpost and bypasses)', async () => {
    const routing = service(true);
    const rule = {
      ...routing.generateRule({ deploymentId: 'paperless-a', appName: 'paperless', port: 8000 }),
      largeUploads: true,
      forwardAuth: { name: 'ak-paperless-a', outpostUrl: 'http://authentik-server:9000', bypassPaths: ['/api/'] },
    };
    await routing.activateRoute(rule);

    const dynamic = parseYAML(await storage.readFileAsString(DYNAMIC));
    for (const name of ['paperless-a', 'paperless-a-ak-outpost', 'paperless-a-bypass-0']) {
      expect(dynamic.http.routers[name].entryPoints).toEqual([UPLOAD_LANE_ENTRYPOINT]);
    }
    // No HTTPS router for the host is left on `websecure`, where it would win
    // the SNI match over the passthrough.
    for (const router of Object.values(dynamic.http.routers) as Array<{ rule: string; entryPoints: string[] }>) {
      if (router.rule.includes('paperless.local.hola')) expect(router.entryPoints).not.toContain('websecure');
    }
    expect(dynamic.http.routers['paperless-a'].middlewares).toEqual([
      'hola-hsts',
      'hola-strip-identity',
      'ak-paperless-a',
    ]);
  });

  test('lane on: a held (tailscale-only) host gets nothing, lane included', async () => {
    const routing = service(true);
    const rule = {
      ...routing.generateRule({ deploymentId: 'immich-a', appName: 'immich' }),
      largeUploads: true,
      held: true,
    };
    await routing.activateRoute(rule);

    const dynamic = parseYAML(await storage.readFileAsString(DYNAMIC));
    expect(dynamic.tcp).toBeUndefined();
    expect(dynamic.http.routers).toEqual({});
  });

  test('lane off: the declaration is ignored and the output matches a stack without the lane', async () => {
    const off = service(false);
    await off.activateRoute({
      ...off.generateRule({ deploymentId: 'immich-a', appName: 'immich', port: 2283 }),
      largeUploads: true,
    });
    const withFlag = await storage.readFileAsString(DYNAMIC);

    const baseline = new MockStorageService();
    const plain = new RealRoutingService(baseline, { baseDomain: 'local.hola', uploadLane: false });
    await plain.activateRoute(plain.generateRule({ deploymentId: 'immich-a', appName: 'immich', port: 2283 }));
    const without = await baseline.readFileAsString(DYNAMIC);

    // Only the rule's own `largeUploads` key differs in the persisted map; the
    // emitted Traefik config is identical.
    expect(withFlag).toBe(without);
    expect(parseYAML(withFlag).tcp).toBeUndefined();
  });

  test('lane on in wildcard (DNS-01) mode: not used, byte-identical to lane off', async () => {
    // One `*.<base>` certificate lets browsers coalesce connections across app
    // hosts, so an SNI-routed lane would 404 other hosts' coalesced requests.
    const wildcard = new RealRoutingService(storage, {
      baseDomain: 'local.hola',
      certResolver: 'le',
      uploadLane: true,
    });
    await wildcard.activateRoute({
      ...wildcard.generateRule({ deploymentId: 'immich-a', appName: 'immich', port: 2283 }),
      largeUploads: true,
    });
    const laneOn = await storage.readFileAsString(DYNAMIC);

    const other = new MockStorageService();
    const off = new RealRoutingService(other, { baseDomain: 'local.hola', certResolver: 'le', uploadLane: false });
    await off.activateRoute({
      ...off.generateRule({ deploymentId: 'immich-a', appName: 'immich', port: 2283 }),
      largeUploads: true,
    });
    expect(laneOn).toBe(await other.readFileAsString(DYNAMIC));
    const dynamic = parseYAML(laneOn);
    expect(dynamic.tcp).toBeUndefined();
    expect(dynamic.http.routers['immich-a'].entryPoints).toEqual(['websecure']);
  });

  test('lane on with no declaring host: byte-identical to lane off', async () => {
    const on = service(true);
    await on.activateRoute(on.generateRule({ deploymentId: 'gitea-a', appName: 'gitea', port: 3000 }));
    const laneOn = await storage.readFileAsString(DYNAMIC);

    const other = new MockStorageService();
    const off = new RealRoutingService(other, { baseDomain: 'local.hola', uploadLane: false });
    await off.activateRoute(off.generateRule({ deploymentId: 'gitea-a', appName: 'gitea', port: 3000 }));
    expect(laneOn).toBe(await other.readFileAsString(DYNAMIC));
  });

  test('an out-of-bounds readTimeout refuses the lane: byte-identical to lane off (hola#641)', async () => {
    const refused = new RealRoutingService(storage, {
      baseDomain: 'local.hola',
      uploadLane: true,
      uploadLaneReadTimeout: '7h',
    });
    await refused.activateRoute({
      ...refused.generateRule({ deploymentId: 'immich-a', appName: 'immich', port: 2283 }),
      largeUploads: true,
    });
    const laneRefused = await storage.readFileAsString(DYNAMIC);

    const other = new MockStorageService();
    const off = new RealRoutingService(other, { baseDomain: 'local.hola', uploadLane: false });
    await off.activateRoute({
      ...off.generateRule({ deploymentId: 'immich-a', appName: 'immich', port: 2283 }),
      largeUploads: true,
    });
    expect(laneRefused).toBe(await other.readFileAsString(DYNAMIC));
    expect(parseYAML(laneRefused).tcp).toBeUndefined();
  });

  test('an in-bounds readTimeout keeps the lane', async () => {
    const routing = new RealRoutingService(storage, {
      baseDomain: 'local.hola',
      uploadLane: true,
      uploadLaneReadTimeout: '2h',
    });
    await routing.activateRoute({
      ...routing.generateRule({ deploymentId: 'immich-a', appName: 'immich', port: 2283 }),
      largeUploads: true,
    });
    expect(parseYAML(await storage.readFileAsString(DYNAMIC)).tcp.routers['immich-a-upload-lane']).toBeDefined();
  });

  test('parseUploadLaneReadTimeout: 60s..6h, whole number with an optional s/m/h unit', () => {
    for (const [value, seconds] of [
      ['60s', 60],
      ['60', 60],
      ['1m', 60],
      ['3600s', 3600],
      [' 90m ', 5400],
      ['6h', 21600],
      ['21600', 21600],
    ] as const) {
      expect(parseUploadLaneReadTimeout(value)).toEqual({ ok: true, seconds });
    }
    expect(parseUploadLaneReadTimeout(undefined)).toEqual({ ok: true, seconds: 3600 });
    expect(parseUploadLaneReadTimeout('')).toEqual({ ok: true, seconds: 3600 });
    for (const value of [
      '59s',
      '0',
      '6h1s',
      '21601',
      '7h',
      '361m',
      '1d',
      '1h30m',
      '3600ms',
      '-60s',
      '1.5h',
      'abc',
      '3600S',
      '0060s',
      '99999999',
    ]) {
      const verdict = parseUploadLaneReadTimeout(value);
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) expect(verdict.message).toContain('between 60s and 6h');
    }
  });

  test('uploadLaneEnabled reads only an explicit "on"', () => {
    expect(uploadLaneEnabled({ HOLA_INGRESS_UPLOAD_LANE: 'on' })).toBe(true);
    expect(uploadLaneEnabled({ HOLA_INGRESS_UPLOAD_LANE: ' ON ' })).toBe(true);
    expect(uploadLaneEnabled({ HOLA_INGRESS_UPLOAD_LANE: 'true' })).toBe(false);
    expect(uploadLaneEnabled({ HOLA_INGRESS_UPLOAD_LANE: '' })).toBe(false);
    expect(uploadLaneEnabled({})).toBe(false);
  });
});
