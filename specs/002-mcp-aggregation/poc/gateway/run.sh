#!/usr/bin/env bash
# MCP Gateway 01 PoC — gateway half. Rebuilds the fixtures and reruns every automated gate.
#
#   ./run.sh                 run everything, clean up all mcp01-gw-* resources, exit non-zero on
#                            any FAIL that is not a recorded finding (see KNOWN_FINDINGS)
#   KEEP=1 ./run.sh          leave the topology running for inspection
#   SKIP_SCAN=1 ./run.sh     skip the trivy download/scan (offline re-runs)
#   WORK=/path ./run.sh      runtime dir (configs, throwaway secrets, raw logs); default mktemp
#
# Requirements: docker (buildx), node+npm (only to stage pure-JS fixture deps), jq, curl,
# python3, sha256sum. Every container/network/volume is prefixed mcp01-gw-. No host ports are
# published; the driver runs in a container on the front network. No real secrets: every key
# and token is generated here at run time and lives only under $WORK.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
AGW_REF=ghcr.io/agentgateway/agentgateway:v1.8.1
AGW_INDEX=sha256:d6298255637ec9712b02287d7eb097dc419dd2093b0946567714b51838b9b695
AGW_AMD64=sha256:dccec864e142adac5e17f88097954cea130028382f4bc937a8b2aacf60d0c7cb
AGW_ARM64=sha256:a857f1a68f0207964a14146992f5b26b8133bcee082dfce71f5ccd880eb975b7
AGW_REV=b22a72a024a29699b559ea8df2deb32c7bcb4ccf
AGW_IMAGE=$AGW_REF@$AGW_INDEX
FIX_IMAGE=mcp01-gw-fixture:poc
CURL_IMAGE=${CURL_IMAGE:-curlimages/curl:8.11.1}
TRIVY_VERSION=0.77.0
TRIVY_SHA256=c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6
P=mcp01-gw
NETS=(front app-a app-b app-d app-e app-f)
# FAILs that are characterized findings (documented in README), not harness regressions.
KNOWN_FINDINGS=" INV-SBOM UPAUTH-2a TIME-1 MULTI-1 SESS-5 ISO-2b ISO-3a ISO-4 "

# A default (mktemp) WORK holds throwaway keys and raw logs and is removed on exit unless KEEP=1;
# a WORK you pass in is left in place (that is how to keep it).
WORK_AUTO=0
if [[ -z ${WORK:-} ]]; then WORK=$(mktemp -d -t mcp01-gw.XXXXXX); WORK_AUTO=1; fi
chmod 0700 "$WORK"
EV=$WORK/evidence
mkdir -p "$EV" "$WORK/cfg" "$WORK/cfg2" "$WORK/cfg3" "$WORK/gw-secrets" "$WORK/app-a-secrets" "$WORK/client-keys"
chmod 0777 "$EV" "$WORK/cfg" "$WORK/cfg2"
chmod 0755 "$WORK/cfg3" "$WORK/gw-secrets" "$WORK/app-a-secrets" "$WORK/client-keys"
rm -f "$EV"/results-*.jsonl "$EV"/*-request "$EV"/*-done "$EV"/pre-restart-session

log() { printf '\n=== %s\n' "$*" >&2; }
# rec <gate> <PASS|FAIL|INFO|NOT RUN> <description> <expected> <observed-json-or-string>
rec() {
    local obs=$5
    jq -e . >/dev/null 2>&1 <<<"$obs" || obs=$(jq -Rn --arg s "$5" '$s')
    jq -cn --arg g "$1" --arg r "$2" --arg d "$3" --arg e "$4" --argjson o "$obs" \
        '{gate:$g, phase:"shell", desc:$d, result:$r, expected:$e, observed:$o, ts:(now|todate)}' >>"$EV/results-shell.jsonl"
    printf '%-7s %s — %s\n        observed: %s\n' "$2" "$1" "$3" "$(jq -c . <<<"$obs" | cut -c1-400)"
}
cleanup() {
    docker ps -aq --filter "name=^${P}-" | xargs -r docker rm -f >/dev/null 2>&1 || true
    for n in "${NETS[@]}" shared dualhome; do docker network rm "$P-$n" >/dev/null 2>&1 || true; done
    docker volume rm "$P-logs" "$P-agwsock" >/dev/null 2>&1 || true
}
finish() {
    local rc=$?
    [[ -n ${SERVICER_PID:-} ]] && kill "$SERVICER_PID" 2>/dev/null || true
    if [[ ${KEEP:-0} != 1 ]]; then
        cleanup
        docker image rm "$FIX_IMAGE" >/dev/null 2>&1 || true
        if [[ $WORK_AUTO == 1 ]]; then rm -rf "$WORK"; fi
    fi
    exit $rc
}
trap finish EXIT
newsecret() { python3 -c 'import secrets,sys; print(sys.argv[1] + secrets.token_urlsafe(32))' "$1"; }
khash() { printf 'sha256:%s' "$(printf '%s' "$(cat "$WORK/client-keys/client-$1.key")" | sha256sum | cut -d' ' -f1)"; }
gw_run() { # gw_run <name> <cfgdir> [extra docker args...] — the hardened runtime posture used everywhere
    local name=$1 cfg=$2; shift 2
    docker create --name "$P-$name" --network "$P-front" --read-only --cap-drop ALL \
        --security-opt no-new-privileges --pids-limit 512 --memory 512m \
        -v "$cfg:/etc/agentgateway:ro" -v "$WORK/gw-secrets:/run/secrets/hola-mcp:ro" "$@" \
        "$AGW_IMAGE" -f /etc/agentgateway/config.yaml >/dev/null
}
fx_exec() { docker exec "$1" node -e "$2"; }
# probe <container> <url> -> prints status code or error code (from inside an app container)
probe() {
    fx_exec "$1" "fetch('$2',{signal:AbortSignal.timeout(3000),method:'${3:-GET}',headers:{'content-type':'application/json','accept':'application/json, text/event-stream'},body:${4:-undefined}}).then(r=>console.log(r.status),e=>console.log(e.cause?.code??e.name))"
}

cleanup

# =============================================================================== inventory
log "inventory: release, license, platforms, attestations"
raw=$(docker buildx imagetools inspect --raw "$AGW_IMAGE")
media=$(jq -r .mediaType <<<"$raw")
plats=$(jq -c '[.manifests[] | select(.platform.os != "unknown") | {p:(.platform.os+"/"+.platform.architecture), d:.digest}]' <<<"$raw")
ok=FAIL; [[ $media == *index* && $(jq -r '.[]|select(.p=="linux/amd64").d' <<<"$plats") == "$AGW_AMD64" && $(jq -r '.[]|select(.p=="linux/arm64").d' <<<"$plats") == "$AGW_ARM64" ]] && ok=PASS
rec INV-DIGEST "$ok" "Pinned tag resolves to the recorded OCI index; per-arch manifests match" "index $AGW_INDEX, amd64 $AGW_AMD64, arm64 $AGW_ARM64" "$(jq -cn --arg m "$media" --argjson p "$plats" '{mediaType:$m, platforms:$p}')"
docker pull -q "$AGW_IMAGE" >/dev/null
ver=$(docker run --rm --name "$P-version" "$AGW_IMAGE" --version)
ok=FAIL; [[ $(jq -r .version <<<"$ver") == 1.8.1 && $(jq -r .git_revision <<<"$ver") == "$AGW_REV" ]] && ok=PASS
rec INV-VERSION "$ok" "Binary reports release v1.8.1 at the tagged revision" "1.8.1 / $AGW_REV" "$ver"
curl -sSfL -o "$WORK/LICENSE" "https://raw.githubusercontent.com/agentgateway/agentgateway/v1.8.1/LICENSE"
lic=$(sed -n 1,3p "$WORK/LICENSE" | tr -s ' \n' ' ')
label=$(docker image inspect "$AGW_IMAGE" --format '{{index .Config.Labels "org.opencontainers.image.licenses"}}')
ok=FAIL; [[ $lic == *"Apache License"*"Version 2.0"* && $label == Apache-2.0 ]] && ok=PASS
rec INV-LICENSE "$ok" "LICENSE at tag v1.8.1 is Apache-2.0 and matches the OCI license label" "Apache-2.0" "$(jq -cn --arg l "$lic" --arg b "$label" '{licenseHead:$l, ociLabel:$b}')"
amd=$(docker run --rm --name "$P-amd64" --platform linux/amd64 "$AGW_REF@$AGW_AMD64" -V 2>&1 || true)
docker pull -q --platform linux/arm64 "$AGW_REF@$AGW_ARM64" >/dev/null 2>&1 || true
docker create --platform linux/arm64 --name "$P-arm64" "$AGW_REF@$AGW_ARM64" >/dev/null
docker cp "$P-arm64:/app/agentgateway" "$WORK/agentgateway-arm64" >/dev/null && docker rm "$P-arm64" >/dev/null
elf=$(od -A n -t x1 -j 18 -N 2 "$WORK/agentgateway-arm64" | tr -d ' ')   # e_machine: b700 = EM_AARCH64
armrun=$(docker run --rm --name "$P-arm64run" --platform linux/arm64 "$AGW_REF@$AGW_ARM64" -V 2>&1 || true)
ok=FAIL; [[ $amd == 1.8.1 && $elf == b700 ]] && ok=PASS
rec INV-ARCH "$ok" "linux/amd64 runs here; linux/arm64 manifest pulls and carries an AArch64 ELF (runtime on arm64 NOT RUN: no arm64 host/binfmt here)" "amd64 runs; arm64 e_machine=0xb7" "$(jq -cn --arg a "$amd" --arg e "$elf" --arg r "$armrun" '{amd64:$a, arm64ElfMachine:$e, arm64RunHere:$r}')"
prov=$(docker buildx imagetools inspect "$AGW_IMAGE" --format '{{json .Provenance}}')
pv=$(jq -c '[to_entries[] | {platform:.key, builder:.value.SLSA.runDetails.builder.id, source:.value.SLSA.buildDefinition.externalParameters.configSource.uri, version:.value.SLSA.buildDefinition.externalParameters.request.args["build-arg:VERSION"]}]' <<<"$prov")
ok=FAIL; [[ $(jq 'length' <<<"$pv") == 2 && $(jq -r '.[0].source' <<<"$pv") == *"$AGW_REV" ]] && ok=PASS
rec INV-PROVENANCE "$ok" "BuildKit SLSA provenance attestation present for both platforms, built by the project's GitHub Actions from the tagged commit" "provenance for amd64+arm64 naming $AGW_REV" "$pv"
sbom=$(docker buildx imagetools inspect "$AGW_IMAGE" --format '{{json .SBOM}}')
ok=FAIL; [[ $(jq 'length' <<<"$sbom") -gt 0 ]] && ok=PASS
rec INV-SBOM "$ok" "SBOM attestation attached to the image" "SPDX SBOM per platform" "$(jq -cn --argjson s "$sbom" '{sbomAttestation:$s}')"
sig=$(docker buildx imagetools inspect --raw "$AGW_REF-sig-probe" 2>/dev/null || true)
sigref="ghcr.io/agentgateway/agentgateway:sha256-${AGW_INDEX#sha256:}.sig"
if docker buildx imagetools inspect --raw "$sigref" >"$WORK/sig.json" 2>/dev/null; then
    jq -r '.layers[0].annotations["dev.sigstore.cosign/certificate"]' "$WORK/sig.json" >"$WORK/sig.pem"
    ident=$(openssl x509 -in "$WORK/sig.pem" -noout -ext subjectAltName 2>/dev/null | grep -o 'URI:[^,]*' | head -1)
    issuer=$(openssl x509 -in "$WORK/sig.pem" -noout -issuer 2>/dev/null)
    rec INV-SIGNATURE "INFO" "Cosign keyless signature exists for the index digest (identity read from the cert; cryptographic verify NOT RUN: Sigstore TUF/Rekor hosts are not reachable here)" "release.yml@refs/tags/v1.8.1 identity" "$(jq -cn --arg i "$ident" --arg s "$issuer" '{certIdentity:$i, certIssuer:$s}')"
else
    rec INV-SIGNATURE "NOT RUN" "Cosign signature lookup" "signature present" "no .sig tag found"
fi
unset sig

if [[ ${SKIP_SCAN:-0} != 1 ]]; then
    log "vulnerability scan: trivy $TRIVY_VERSION (GitHub release asset, sha256-pinned; DB from ghcr.io)"
    TDIR=$WORK/trivy; mkdir -p "$TDIR"
    if [[ ! -x $TDIR/trivy ]]; then
        curl -sSfL -o "$TDIR/trivy.tgz" "https://github.com/aquasecurity/trivy/releases/download/v$TRIVY_VERSION/trivy_${TRIVY_VERSION}_Linux-64bit.tar.gz"
        echo "$TRIVY_SHA256  $TDIR/trivy.tgz" | sha256sum -c - >/dev/null
        tar -xzf "$TDIR/trivy.tgz" -C "$TDIR" trivy
    fi
    export TRIVY_CACHE_DIR=$TDIR/cache
    "$TDIR/trivy" image --quiet --skip-version-check --scanners vuln --format json -o "$TDIR/image.json" "$AGW_IMAGE"
    img=$(jq -c '{os:.Metadata.OS, targets:[.Results[]|{t:.Type, n:(.Vulnerabilities//[]|length)}], bySeverity:([.Results[]?|.Vulnerabilities[]?|.Severity]|group_by(.)|map({(.[0]):length})|add // {})}' "$TDIR/image.json")
    mkdir -p "$TDIR/lock"
    curl -sSfL -o "$TDIR/lock/Cargo.lock" "https://raw.githubusercontent.com/agentgateway/agentgateway/$AGW_REV/Cargo.lock"
    "$TDIR/trivy" fs --quiet --skip-version-check --scanners vuln --format json -o "$TDIR/lock.json" "$TDIR/lock"
    lk=$(jq -c '{bySeverity:([.Results[]?|.Vulnerabilities[]?|.Severity]|group_by(.)|map({(.[0]):length})|add // {}), findings:[.Results[]?|.Vulnerabilities[]?|"\(.Severity) \(.PkgName)@\(.InstalledVersion) \(.VulnerabilityID)"]}' "$TDIR/lock.json")
    dev=$(curl -sSfL "https://raw.githubusercontent.com/agentgateway/agentgateway/$AGW_REV/crates/agentgateway/Cargo.toml" | grep -c '^legacy-rmcp = { package = "rmcp", version = "0.10.0"' || true)
    rec INV-VULN "INFO" "trivy $TRIVY_VERSION: image (wolfi OS pkgs; the Rust binary carries no cargo-auditable data) + Cargo.lock at the tag. All lockfile hits are rmcp 0.10.0, a dev-dependency (legacy-rmcp, test-only SSE client) — not in the shipped binary" "0 OS vulns; lockfile hits only in dev-deps" "$(jq -cn --argjson i "$img" --argjson l "$lk" --arg d "$dev" '{image:$i, cargoLock:$l, rmcp0_10_isDevDependency:($d=="1")}')"
    cp "$TDIR/image.json" "$EV/trivy-image.json"; cp "$TDIR/lock.json" "$EV/trivy-cargo-lock.json"
else
    rec INV-VULN "NOT RUN" "trivy scan" "" "SKIP_SCAN=1"
fi

# =============================================================================== config validation
log "config validation (--validate-only)"
D=$(printf x | sha256sum | cut -d' ' -f1)
VD=$WORK/validate; mkdir -p "$VD/s"; echo placeholder >"$VD/s/a.token"; chmod -R a+rX "$VD"
base=$(sed "s/__KH_[A-Z]*__/sha256:$D/" "$HERE/configs/main.yaml")
printf '%s\n' "$base" >"$VD/good.yaml"
printf '%s\n' "$base" | sed 's/failureMode: failOpen/failureMode: failOpen\n  bogus: [/' >"$VD/bad-yaml.yaml"
printf '%s\n' "$base" | sed 's/failureMode: failOpen/failureMode: failOpen\n  bogusField: 1/' >"$VD/unknown-field.yaml"
printf '%s\n' "$base" | sed 's/- name: b  /- name: b_x/' >"$VD/underscore-target.yaml"
printf '%s\n' "$base" | sed 's/- name: b  /- name: B  /' >"$VD/uppercase-target.yaml"
printf '%s\n' "$base" | sed "s/condition: 'apiKey.profile == \"full\"'/condition: 'apiKey.profile == '/" >"$VD/bad-cel-condition.yaml"
printf '%s\n' "$base" | sed "s/mcp.tool.name == \"search\"'/mcp.tool.name == '/" >"$VD/bad-cel-authz.yaml"
printf '%s\n' "$base" | sed 's#/run/secrets/hola-mcp/a.token#/run/secrets/hola-mcp/missing.token#' >"$VD/missing-secret.yaml"
printf '%s\n' "$base" | sed 's/- name: d  /- name: a  /' >"$VD/duplicate-target.yaml"
vres='{}'
for f in good bad-yaml unknown-field underscore-target uppercase-target bad-cel-condition bad-cel-authz missing-secret duplicate-target; do
    set +e
    out=$(docker run --rm --name "$P-val-$f" -v "$VD:/c:ro" -v "$VD/s:/run/secrets/hola-mcp:ro" "$AGW_IMAGE" -f "/c/$f.yaml" --validate-only 2>&1)
    rc=$?
    set -e
    vres=$(jq -c --arg f "$f" --argjson rc "$rc" --arg o "$(tail -c 300 <<<"$out" | tr '\n' ' ')" '. + {($f): {rc:$rc, msg:$o}}' <<<"$vres")
done
ok=PASS
[[ $(jq '.good.rc' <<<"$vres") == 0 ]] || ok=FAIL
for f in bad-yaml unknown-field underscore-target uppercase-target bad-cel-condition bad-cel-authz; do [[ $(jq ".\"$f\".rc" <<<"$vres") != 0 ]] || ok=FAIL; done
rec CFG-VALIDATE "$ok" "agentgateway --validate-only (same pinned image, no network) rejects malformed YAML, unknown fields, illegal target names and invalid CEL with a non-zero exit; missing secret file / duplicate target behaviour recorded" "good=0; malformed/unknown/illegal/CEL != 0" "$vres"

# =============================================================================== fixtures
log "build fixtures (pure-JS deps staged outside the repo with npm ci; image build needs no network)"
STAGE=$WORK/fixture-build; rm -rf "$STAGE"; mkdir -p "$STAGE"
cp "$HERE"/fixtures/{package.json,package-lock.json,Dockerfile,*.mjs} "$STAGE"/
(cd "$STAGE" && npm ci --ignore-scripts --omit=dev --no-audit --no-fund >/dev/null)
docker build -q -t "$FIX_IMAGE" "$STAGE" >/dev/null

# =============================================================================== topology
log "topology: per-app networks, fixtures, gateways"
for n in "${NETS[@]}"; do docker network create "$P-$n" >/dev/null; done
docker volume create "$P-logs" >/dev/null
docker run --rm --name "$P-logs-init" -v "$P-logs:/logs" "$FIX_IMAGE" sh -c 'rm -f /logs/*.jsonl' >/dev/null
newsecret "" >"$WORK/gw-secrets/a.token"; cp "$WORK/gw-secrets/a.token" "$WORK/app-a-secrets/a.token"
for k in full limited noprof; do newsecret hmcp_ >"$WORK/client-keys/client-$k.key"; done
chmod 0444 "$WORK"/gw-secrets/* "$WORK"/app-a-secrets/* "$WORK"/client-keys/*
FX=(--read-only --cap-drop ALL --security-opt no-new-privileges -v "$P-logs:/logs")
docker run -d --name "$P-upa" --network "$P-app-a" --network-alias mcp -e NAME=a -e AUTH_TOKEN_FILE=/run/secrets/a.token -v "$WORK/app-a-secrets:/run/secrets:ro" "${FX[@]}" "$FIX_IMAGE" >/dev/null
docker run -d --name "$P-upa-db" --network "$P-app-a" "${FX[@]}" -e NAME=a-db "$FIX_IMAGE" >/dev/null   # a second service of app A
docker run -d --name "$P-upb" --network "$P-app-b" --network-alias mcp -e NAME=b "${FX[@]}" "$FIX_IMAGE" >/dev/null
docker run -d --name "$P-upd" --network "$P-app-d" -e NAME=d -e DELAY_MS=3000 "${FX[@]}" "$FIX_IMAGE" >/dev/null
for i in 1 2; do docker run -d --name "$P-upe$i" --network "$P-app-e" --network-alias "$P-upe" -e NAME=e$i "${FX[@]}" "$FIX_IMAGE" >/dev/null; done
docker run -d --name "$P-upf" --network "$P-app-f" -e NAME=f "${FX[@]}" "$FIX_IMAGE" >/dev/null
for m in m m2; do docker run -d --name "$P-up$m" --network "$P-app-f" -e NAME=$m "${FX[@]}" "$FIX_IMAGE" node /app/upstream-v2.mjs >/dev/null; done

# gw1 (main) and gw2 (modern) start from a config rendered with the real key hashes.
render() { sed -e "s/__KH_FULL__/$(khash full)/" -e "s/__KH_LIMITED__/$(khash limited)/" -e "s/__KH_NOPROF__/$(khash noprof)/" "$HERE/configs/$1"; }
render main.yaml >"$WORK/cfg/config.yaml"; render modern.yaml >"$WORK/cfg2/config.yaml"; chmod 0666 "$WORK/cfg/config.yaml" "$WORK/cfg2/config.yaml"
gw_run gw "$WORK/cfg"
for n in app-a app-b app-d app-e app-f; do docker network connect "$P-$n" "$P-gw"; done
gw_run gw2 "$WORK/cfg2"; docker network connect "$P-app-f" "$P-gw2"
docker start "$P-gw" "$P-gw2" >/dev/null
sleep 3

DRIVER=(--network "$P-front" -v "$P-logs:/logs:ro" -v "$WORK/client-keys:/sec:ro"
    -v "$WORK/gw-secrets:/upstream-secrets:ro" -v "$HERE/configs:/templates:ro" -v "$WORK/cfg:/cfg"
    -v "$WORK/cfg2:/cfg2" -v "$EV:/evidence" "$FIX_IMAGE" node /app/checks.mjs)
driver() { docker run --rm --name "$P-driver-$1" "${DRIVER[@]}" "$@"; }

# Servicer: performs docker-side actions the driver requests through files in $EV.
(
    while :; do
        if [[ -f $EV/toggle-request ]]; then rm -f "$EV/toggle-request"; probe "$P-upb" http://127.0.0.1:8080/control/toggle POST >/dev/null 2>&1 || true; fi
        if [[ -f $EV/rotate-request ]]; then
            rm -f "$EV/rotate-request"
            newsecret "" >"$WORK/rot.tmp"; chmod 0444 "$WORK/rot.tmp"
            cp "$WORK/rot.tmp" "$WORK/app-a-secrets/.a.tmp" && mv -f "$WORK/app-a-secrets/.a.tmp" "$WORK/app-a-secrets/a.token"   # app first: old gateway token now fails
            sleep 1
            cp "$WORK/rot.tmp" "$WORK/gw-secrets/.a.tmp" && mv -f "$WORK/gw-secrets/.a.tmp" "$WORK/gw-secrets/a.token"          # then the gateway's scoped file (atomic rename)
            date +%s%3N >"$EV/rotate-done"
        fi
        sleep 0.2
    done
) &
SERVICER_PID=$!

# =============================================================================== driver phases
log "driver: main phase (gw1, 2025-era upstreams)"
driver main || true
log "driver: restart without SESSION_KEY"
driver restart-before no-session-key || true
docker restart -t 5 "$P-gw" >/dev/null; sleep 3
driver restart-after no-session-key || true
log "driver: restart with SESSION_KEY (AES-256-GCM session tokens)"
docker rm -f "$P-gw" >/dev/null
SK=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
gw_run gw "$WORK/cfg" -e "SESSION_KEY=$SK"
for n in app-a app-b app-d app-e app-f; do docker network connect "$P-$n" "$P-gw"; done
docker start "$P-gw" >/dev/null; sleep 3
driver restart-before with-session-key || true
docker restart -t 5 "$P-gw" >/dev/null; sleep 3
driver restart-after with-session-key || true
sess=$(cat "$EV/pre-restart-session")
enc=PASS; python3 -c 'import base64,json,sys; s=sys.argv[1]; json.loads(base64.urlsafe_b64decode(s+"="*(-len(s)%4)))' "$sess" 2>/dev/null && enc=FAIL
rec SESS-KEY "$enc" "With SESSION_KEY set, Mcp-Session-Id is opaque (not decodable JSON exposing upstream session IDs)" "opaque" "$(jq -cn --arg p "${sess:0:24}" '{sessionIdPrefix:$p}')"
log "driver: modern phase (gw2, dual-era upstreams)"
driver modern || true

# =============================================================================== isolation
log "isolation"
ipb=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$P-app-b\").IPAddress}}" "$P-upb")
a2b_dns=$(probe "$P-upa" "http://$P-upb:8080/healthz"); a2b_ip=$(probe "$P-upa" "http://$ipb:8080/healthz")
a2a=$(probe "$P-upa" "http://$P-upa-db:8080/healthz")
ok=FAIL; [[ $a2b_dns != 200 && $a2b_ip != 200 && $a2a == 200 ]] && ok=PASS
rec ISO-1 "$ok" "Per-app networks: app A cannot reach app B by name or IP (while the gateway is attached to both); A's own services still reach each other" "A->B fails; A->A-db 200" "$(jq -cn --arg d "$a2b_dns" --arg i "$a2b_ip" --arg s "$a2a" '{aToB_byName:$d, aToB_byIp:$i, aToOwnDb:$s}')"
gwa=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$P-app-a\").IPAddress}}" "$P-gw")
adm=$(probe "$P-upa" "http://$gwa:15000/"); st=$(probe "$P-upa" "http://$gwa:15020/metrics"); rd=$(probe "$P-upa" "http://$gwa:15021/healthz/ready")
dp=$(probe "$P-upa" "http://$gwa:3000/mcp" POST "'{}'")
leak=$(fx_exec "$P-upa" "fetch('http://$gwa:15020/metrics').then(r=>r.text()).then(t=>console.log(JSON.stringify({toolNamesInMetrics:/resource=\"[a-z_]+\"/.test(t), targets:[...new Set([...t.matchAll(/server=\"([^\"]+)\"/g)].map(m=>m[1]))].slice(0,8)})))" 2>/dev/null || echo '{}')
rec ISO-2a "$([[ $adm != 200 ]] && echo PASS || echo FAIL)" "Admin API (config write, config_dump, quitquitquit) is loopback-only by default; unreachable from an app network" "refused" "$(jq -cn --arg a "$adm" '{admin15000:$a}')"
rec ISO-2b "$([[ $st != 200 && $rd != 200 ]] && echo PASS || echo FAIL)" "DEFAULT stats (15020) and readiness (15021) bind 0.0.0.0 and are reachable from every app network; metrics disclose target and tool names" "unreachable" "$(jq -cn --arg s "$st" --arg r "$rd" --argjson l "$leak" '{stats15020:$s, readiness15021:$r, metricsLeak:$l}')"
rec ISO-3a "$([[ $dp == 000 || $dp == ECONNREFUSED ]] && echo PASS || echo FAIL)" "DEFAULT data-plane listener (3000) binds all interfaces: apps can reach the aggregate endpoint from their own network (still needs a valid key)" "not reachable from app networks" "$(jq -cn --arg d "$dp" '{dataPlaneFromAppA:$d}')"

# DNS: same alias `mcp` on two app networks; a container on both (the gateway's view) gets ambiguous answers.
docker run -d --name "$P-dualhome" --network "$P-app-a" "${FX[@]}" -e NAME=dualhome "$FIX_IMAGE" >/dev/null
docker network connect "$P-app-b" "$P-dualhome"; sleep 1
ipa=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$P-app-a\").IPAddress}}" "$P-upa")
dns=$(fx_exec "$P-dualhome" "const d=require('dns').promises;(async()=>{const all=new Set();for(let i=0;i<20;i++){const r=await d.lookup('mcp',{all:true});all.add(r.map(x=>x.address).sort().join(','))}const u=await d.lookup('$P-upb',{all:true});console.log(JSON.stringify({mcpAnswers:[...all],uniqueAliasForB:u.map(x=>x.address)}))})()")
dns=$(jq -c --arg a "$ipa" --arg b "$ipb" '. + {ipA:$a, ipB:$b, mcpResolvesTo:(if (.mcpAnswers==[$a]) then "app A only" elif (.mcpAnswers==[$b]) then "app B only" else "mixed" end)}' <<<"$dns")
ok=FAIL; [[ $(jq -r '.mcpAnswers==[.ipB] and .uniqueAliasForB==[.ipB]' <<<"$dns") == true ]] && ok=PASS
rec ISO-4 "$ok" "Name uniqueness: app B's MCP service and app A's both use alias \`mcp\` on their own networks. From the gateway's (dual-homed) position \`mcp\` must reach B; deployment-scoped unique aliases must resolve uniquely" "mcp -> B only; unique alias -> B" "$dns"
docker rm -f "$P-dualhome" >/dev/null

# Shared single network (spec's hola-mcp shape) for contrast
docker network create "$P-shared" >/dev/null; docker network connect "$P-shared" "$P-upa"; docker network connect "$P-shared" "$P-upb"; sleep 1
sh=$(probe "$P-upa" "http://$P-upb:8080/healthz")
rec ISO-6 "INFO" "Contrast: on ONE shared MCP network (spec FR: hola-mcp) app A reaches app B's MCP service directly (lateral movement, bypassing gateway auth); per-app networks prevent it" "documented" "$(jq -cn --arg s "$sh" '{aToB_onSharedNetwork:$s}')"
docker network disconnect "$P-shared" "$P-upa"; docker network disconnect "$P-shared" "$P-upb"; docker network rm "$P-shared" >/dev/null

post=$(docker inspect "$P-gw" | jq -c '.[0] | {user:.Config.User, readOnlyRootfs:.HostConfig.ReadonlyRootfs, capDrop:.HostConfig.CapDrop, capAdd:.HostConfig.CapAdd, securityOpt:.HostConfig.SecurityOpt, privileged:.HostConfig.Privileged, portBindings:.HostConfig.PortBindings, publishAll:.HostConfig.PublishAllPorts, mounts:[.Mounts[]|{dst:.Destination, rw:.RW}], dockerSock:([.Mounts[]|select(.Source|test("docker.sock"))]|length), networks:(.NetworkSettings.Networks|keys)}')
gpid=$(docker inspect -f '{{.State.Pid}}' "$P-gw")
uid=$(awk '/^Uid:/{print $2}' "/proc/$gpid/status" 2>/dev/null || echo unknown)
ok=FAIL; [[ $(jq -r .user <<<"$post") == 65532 && $(jq .readOnlyRootfs <<<"$post") == true && $(jq .dockerSock <<<"$post") == 0 && $(jq '.portBindings|length' <<<"$post") == 0 && $uid == 65532 ]] && ok=PASS
rec ISO-5 "$ok" "Gateway runs non-root (uid 65532), read-only rootfs, --cap-drop ALL, no-new-privileges, no Docker socket, no published host ports — and serves all gates above" "all true" "$(jq -c --arg u "$uid" '. + {processUid:$u}' <<<"$post")"

# =============================================================================== hardened listeners (gw3)
log "hardened listeners: admin/stats/readiness on unix sockets; source-CIDR rule on the data plane"
FRONT_CIDR=$(docker network inspect "$P-front" -f '{{(index .IPAM.Config 0).Subnet}}')
render hardened.yaml | sed "s#__FRONT_CIDR__#$FRONT_CIDR#" >"$WORK/cfg3/config.yaml"; chmod 0644 "$WORK/cfg3/config.yaml"
docker volume create "$P-agwsock" >/dev/null
docker run --rm --name "$P-sockinit" -v "$P-agwsock:/s" "$FIX_IMAGE" true >/dev/null 2>&1 || true
docker run --rm --name "$P-sockperm" --user 0 -v "$P-agwsock:/s" "$FIX_IMAGE" sh -c 'chown 65532:65532 /s && chmod 0700 /s'
gw_run gw3 "$WORK/cfg3" -v "$P-agwsock:/run/agentgateway"
docker network connect "$P-app-b" "$P-gw3"; docker start "$P-gw3" >/dev/null; sleep 3
driver admin || true
gw3b=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$P-app-b\").IPAddress}}" "$P-gw3")
keyfull=$(cat "$WORK/client-keys/client-full.key")
fromapp=$(fx_exec "$P-upb" "fetch('http://$gw3b:3000/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream','x-api-key':'$keyfull'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'app',version:'0'}}})}).then(r=>console.log(r.status),e=>console.log(e.cause?.code))")
fromfront=$(docker run --rm --name "$P-front-probe" --network "$P-front" "$FIX_IMAGE" node -e "fetch('http://$P-gw3:3000/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream','x-api-key':'$keyfull'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'front',version:'0'}}})}).then(r=>console.log(r.status),e=>console.log(e.cause?.code))")
ok=FAIL; [[ $fromapp == 403 && $fromfront == 200 ]] && ok=PASS
rec ISO-3b "$ok" "MITIGATION: authorization rule cidr(<front subnet>).containsIP(source.address) refuses data-plane requests arriving on app networks even with a VALID key" "app net 403, front 200" "$(jq -cn --arg a "$fromapp" --arg f "$fromfront" '{fromAppNetworkWithValidKey:$a, fromFront:$f}')"
SOCK=(docker run --rm --name "$P-sockq" --user 65532 -v "$P-agwsock:/run/agentgateway:ro" "$CURL_IMAGE" -s --max-time 5 --unix-socket)
rt=$("${SOCK[@]}" /run/agentgateway/admin.sock http://localhost/api/runtime || echo '{}')
ready=$("${SOCK[@]}" /run/agentgateway/ready.sock -o /dev/null -w '%{http_code}' http://localhost/healthz/ready || true)
sync=$("${SOCK[@]}" /run/agentgateway/stats.sock http://localhost/metrics | grep '^agentgateway_config_synchronized' || true)
cp "$WORK/cfg3/config.yaml" "$WORK/cfg3/good.yaml"
printf '%s\n  bogus: [\n' "$(cat "$WORK/cfg3/good.yaml")" >"$WORK/cfg3/.bad" && chmod 0644 "$WORK/cfg3/.bad" && mv -f "$WORK/cfg3/.bad" "$WORK/cfg3/config.yaml"; sleep 3
rt_bad=$("${SOCK[@]}" /run/agentgateway/admin.sock http://localhost/api/runtime || echo '{}')
ready_bad=$("${SOCK[@]}" /run/agentgateway/ready.sock -o /dev/null -w '%{http_code}' http://localhost/healthz/ready || true)
sync_bad=$("${SOCK[@]}" /run/agentgateway/stats.sock http://localhost/metrics | grep '^agentgateway_config_synchronized' || true)
dump=$("${SOCK[@]}" /run/agentgateway/admin.sock http://localhost/config_dump || true)
cfgpost=$("${SOCK[@]}" /run/agentgateway/admin.sock -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' --data '{}' http://localhost/api/config || true)
cp "$WORK/cfg3/good.yaml" "$WORK/cfg3/.g" && mv -f "$WORK/cfg3/.g" "$WORK/cfg3/config.yaml"
dumpLeak=$(grep -c -F "$keyfull" <<<"$dump" || true)
obs=$(jq -cn --argjson rt "$(jq -c '{reload:(.configReload // .config_reload), mode:.ui, keys:(keys)}' <<<"$rt" 2>/dev/null || echo null)" --argjson rb "$(jq -c '{reload:(.configReload // .config_reload)}' <<<"$rt_bad" 2>/dev/null || echo null)" \
    --arg r "$ready" --arg rb2 "$ready_bad" --arg s "$sync" --arg sb "$sync_bad" --arg d "$dumpLeak" --arg p "$cfgpost" \
    '{runtimeGood:$rt, runtimeAfterBadConfig:$rb, readyGood:$r, readyAfterBadConfig:$rb2, metricGood:$s, metricAfterBadConfig:$sb, rawClientKeyInConfigDump:($d|tonumber), configWriteViaAdminWithStorageReadOnly:$p}')
ok=FAIL; [[ $(jq -r '.runtimeGood.reload.synchronized' <<<"$obs") == true && $(jq -r '.runtimeAfterBadConfig.reload.synchronized' <<<"$obs") == false ]] && ok=PASS
rec ADMIN-1 "$ok" "Admin API over a unix socket (shared volume, uid-restricted) exposes reload status: /api/runtime config_reload.synchronized + last_error, stats metric agentgateway_config_synchronized; readiness does NOT flip on a rejected reload" "synchronized=true, then false with last_error after a bad write" "$obs"

# =============================================================================== evidence
log "collect evidence"
docker logs "$P-gw" >"$WORK/gw.log" 2>&1 || true
for k in "$WORK"/client-keys/* "$WORK"/gw-secrets/a.token "$WORK"/app-a-secrets/a.token; do
    v=$(cat "$k"); if grep -rqF "$v" "$WORK/gw.log" "$EV"/results-*.jsonl; then rec EVIDENCE-HYGIENE FAIL "Raw secret found in kept evidence" "none" "$(basename "$k")"; fi
done
grep -E 'reload|Failed|error|warn|session key' "$WORK/gw.log" | sed -E 's/hmcp_[A-Za-z0-9_-]+/hmcp_<redacted>/g' | tail -n 40 >"$EV/gateway-log-excerpt.txt" || true
docker run --rm --name "$P-logs-export" -v "$P-logs:/logs:ro" "$FIX_IMAGE" sh -c 'for f in /logs/*.jsonl; do echo "$(basename $f) $(wc -l <$f)"; done' >"$EV/fixture-log-counts.txt"
docker run --rm --name "$P-logs-tail" -v "$P-logs:/logs:ro" "$FIX_IMAGE" sh -c 'tail -n 3 /logs/a.jsonl /logs/b.jsonl /logs/f.jsonl' | cut -c1-900 >"$EV/fixture-log-sample.txt"
cat "$EV"/results-*.jsonl | jq -s 'sort_by(.gate)' >"$EV/results.json"
mkdir -p "$HERE/evidence"
cp "$EV/results.json" "$EV/gateway-log-excerpt.txt" "$EV/fixture-log-counts.txt" "$EV/fixture-log-sample.txt" "$HERE/evidence/"
[[ -f $EV/trivy-image.json ]] && jq '{SchemaVersion, ArtifactName, Metadata:{OS:.Metadata.OS, ImageID:.Metadata.ImageID, RepoDigests:.Metadata.RepoDigests}, Results:[.Results[]|{Target,Class,Type,Vulnerabilities:(.Vulnerabilities//[]|length)}]}' "$EV/trivy-image.json" >"$HERE/evidence/trivy-image-summary.json"
[[ -f $EV/trivy-cargo-lock.json ]] && jq '[.Results[]?|.Vulnerabilities[]?|{VulnerabilityID,PkgName,InstalledVersion,FixedVersion,Severity,Title}]' "$EV/trivy-cargo-lock.json" >"$HERE/evidence/trivy-cargo-lock-findings.json"

log "summary"
jq -r '.[] | "\(.result)\t\(.gate)\t\(.desc[0:110])"' "$EV/results.json" | sort -t $'\t' -k2 | awk -F'\t' '{printf "%-8s %-28s %s\n", $1, $2, $3}'
unexpected=0
while read -r g; do
    if [[ $KNOWN_FINDINGS != *" $g "* ]]; then echo "UNEXPECTED FAIL: $g"; unexpected=$((unexpected + 1)); fi
done < <(jq -r '.[] | select(.result=="FAIL") | .gate' "$EV/results.json")
for g in $KNOWN_FINDINGS; do
    r=$(jq -r --arg g "$g" '[.[]|select(.gate==$g)][0].result // "MISSING"' "$EV/results.json")
    [[ $r == FAIL ]] || echo "NOTE: known finding $g is now $r — re-check README"
done
echo "results: $EV/results.json  (copied to $HERE/evidence/)"
exit $((unexpected > 0))
