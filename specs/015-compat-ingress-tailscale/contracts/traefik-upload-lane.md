# Contract: Traefik upload lane

## Static (packages/compose/docker-compose.yml and the dns01 overlay)

```
--entrypoints.uploads.address=127.0.0.1:8443
--entrypoints.uploads.transport.respondingTimeouts.readTimeout=3600s
--entrypoints.uploads.proxyProtocol.trustedIPs=127.0.0.1/32
--entrypoints.uploads.http.tls.certresolver=le
```

Server env: `HOLA_INGRESS_UPLOAD_LANE=on`. Not published on any host port. The `websecure`/`web` flags are unchanged.

## Dynamic (`dynamic.yml`), per non-held rule with `largeUploads` while the lane is on

```yaml
http:
  routers:
    <svc>:            { entryPoints: [websecure, uploads], ... unchanged ... }
    <svc>-ak-outpost: { entryPoints: [websecure, uploads], ... }   # if forward-auth
    <svc>-bypass-*:   { entryPoints: [websecure, uploads], ... }   # if any
tcp:
  routers:
    <svc>-upload-lane: { rule: "HostSNI(`<host>`)", entryPoints: [websecure], service: hola-upload-lane, tls: { passthrough: true } }
  services:
    hola-upload-lane: { loadBalancer: { proxyProtocol: { version: 2 }, servers: [ { address: "127.0.0.1:8443" } ] } }
```

- When no rule qualifies, no `tcp` key is emitted, so the output is byte-identical to today.
- Lane off: no `uploads` entrypoint and no `tcp` key; one warning names the declaring deployments.
- Wildcard (DNS-01) mode (`HOLA_TLS_CERT_RESOLVER` set): treated as lane off even when advertised. One `*.<base>` certificate lets browsers coalesce HTTP/2 connections across app hosts, so a coalesced request for another host on a lane connection would find no router (404). Per-host HTTP-01 certificates cannot be coalesced.
