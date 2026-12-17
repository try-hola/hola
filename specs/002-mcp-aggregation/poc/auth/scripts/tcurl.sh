#!/usr/bin/env bash
# curl against the PoC's test names: resolve *.mcp01.test to the Traefik container on the
# mcp01-auth-net bridge, verify TLS with the throwaway CA, never use the egress proxy.
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
IP=$(docker inspect -f '{{(index .NetworkSettings.Networks "mcp01-auth-net").IPAddress}}' mcp01-auth-traefik)
exec curl -sS --noproxy '*' --cacert "$HERE/.run/tls/ca.pem" \
  --resolve "auth.mcp01.test:443:$IP" --resolve "mcp.mcp01.test:443:$IP" "$@"
