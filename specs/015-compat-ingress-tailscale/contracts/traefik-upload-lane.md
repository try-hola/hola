# Contract: Traefik upload lane

## Static (packages/compose/docker-compose.yml and the dns01 overlay)

```
--entrypoints.uploads.address=127.0.0.1:8443
--entrypoints.uploads.transport.respondingTimeouts.readTimeout=${HOLA_UPLOAD_LANE_READ_TIMEOUT:-3600s}
--entrypoints.uploads.proxyProtocol.trustedIPs=127.0.0.1/32
--entrypoints.uploads.http.tls.certresolver=le
```

Server env: `HOLA_INGRESS_UPLOAD_LANE=on` and `HOLA_UPLOAD_LANE_READ_TIMEOUT=${HOLA_UPLOAD_LANE_READ_TIMEOUT:-3600s}`. The timeout is bounded to 60s..6h (a whole number with an optional `s`/`m`/`h` unit): `scripts/up.sh` refuses to start outside it, and the server treats the lane as off, with an error at startup, when it sees an out-of-bounds value (hola#641). Not published on any host port. The `websecure`/`web` flags are unchanged.

## Dynamic (`dynamic.yml`), per non-held rule with `largeUploads` while the lane is on

```yaml
http:
  routers:
    <svc>:            { entryPoints: [uploads], ... unchanged ... }
    <svc>-ak-outpost: { entryPoints: [uploads], ... }   # if forward-auth
    <svc>-bypass-*:   { entryPoints: [uploads], ... }   # if any
    # NOT also on websecure: Traefik matches an HTTPS router's Host on its SNI
    # before any TCP passthrough router, so a websecure router would take the
    # connection and the lane would carry nothing (verified on Traefik v3.5.6).
tcp:
  routers:
    <svc>-upload-lane: { rule: "HostSNI(`<host>`)", entryPoints: [websecure], service: hola-upload-lane, tls: { passthrough: true } }
  services:
    hola-upload-lane: { loadBalancer: { serversTransport: hola-upload-lane, servers: [ { address: "127.0.0.1:8443" } ] } }
  serversTransports:
    hola-upload-lane: { proxyProtocol: { version: 2 } }   # Traefik >= v3.5.2; the compose stack pins traefik:v3.5.6 (#649)
```

- When no rule qualifies, no `tcp` key is emitted, so the output is byte-identical to today.
- Lane off: no `uploads` entrypoint and no `tcp` key; one warning names the declaring deployments.
- Wildcard (DNS-01) mode (`HOLA_TLS_CERT_RESOLVER` set): treated as lane off even when advertised. One `*.<base>` certificate lets browsers coalesce HTTP/2 connections across app hosts, so a coalesced request for another host on a lane connection would find no router (404). Per-host HTTP-01 certificates cannot be coalesced.
