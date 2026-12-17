#!/usr/bin/env bash
# Generate per-run throwaway material under .run/ (gitignored): a private test CA and one
# leaf for the deterministic *.mcp01.test names (spec 009 trusted-test-TLS pattern, local
# variant), plus random Authentik secrets. Nothing here is ever committed or printed.
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
RUN="${MCP01_RUN_DIR:-$HERE/.run}"   # poc/combined points this at its own work dir
mkdir -p "$RUN"/{tls,agw,adapter,logs}
chmod 700 "$RUN"
cd "$RUN/tls"
if [[ ! -s ca.pem ]] || ! openssl x509 -checkend 3600 -noout -in leaf.pem >/dev/null 2>&1; then
  openssl req -x509 -newkey rsa:3072 -nodes -keyout ca.key -out ca.pem -days 2 \
    -subj "/CN=mcp01-auth throwaway test CA" >/dev/null 2>&1
  openssl req -newkey rsa:2048 -nodes -keyout leaf.key -out leaf.csr \
    -subj "/CN=mcp01.test" >/dev/null 2>&1
  printf 'subjectAltName=DNS:auth.mcp01.test,DNS:mcp.mcp01.test\nextendedKeyUsage=serverAuth\n' > ext.cnf
  openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out leaf.pem \
    -days 2 -extfile ext.cnf >/dev/null 2>&1
  chmod 600 ca.key leaf.key; chmod 644 leaf.key  # leaf.key must be readable by the traefik container user
fi
if [[ ! -s "$RUN/env" ]]; then
  {
    echo "AUTHENTIK_SECRET_KEY=$(openssl rand -hex 40)"
    echo "AK_PG_PASS=$(openssl rand -hex 16)"
    echo "AK_BOOTSTRAP_PASSWORD=$(openssl rand -hex 16)"
    echo "AK_BOOTSTRAP_TOKEN=$(openssl rand -hex 32)"
    echo "MCP_USER_PASSWORD=$(openssl rand -hex 12)"
    echo "OTHER_USER_PASSWORD=$(openssl rand -hex 12)"
    echo "AGW_SESSION_KEY=$(openssl rand -hex 32)"
  } > "$RUN/env"
  chmod 600 "$RUN/env"
fi
