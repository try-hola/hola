#!/usr/bin/env bash
# Self-test for bin/vm-capture (spec 019): every refusal path (exit 3, in the documented
# order, before any VM exists), the usage errors (exit 2), a full dry run, the
# sanitization gate (a failing scan exits 1 and marks the output UNSANITIZED), and the
# known-secrets file (outside the output directory, never printed, removed at exit).
# git, bun, ffmpeg and bin/vm-create are stubbed; the real vm-capture + _common.sh + lib run
# from a scratch copy of bin/ with a minimal PATH. No VM, no browser, no network, seconds.
# Run: bash bin/vm-capture.selftest.sh   (exit 0 = pass)
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/root/docs/release/qualification" "$T/root/packages/release/src/launch" "$T/stubs" "$T/sys" "$T/ff" "$T/ca" "$T/noca" "$T/tmp"
cp -R "$HERE" "$T/root/bin"
exec < /dev/null

TAG=cli-v0.12.0-rc.1
QDIR="$T/root/docs/release/qualification"

# A minimal PATH: only the system tools the harness needs, so ffmpeg can be absent or present.
for c in bash env cat sed awk grep jq date mktemp rm mkdir chmod cp mv ls find sort tr cut tail head base64 timeout openssl dirname basename pwd touch wc stat uname; do
  # Prefer the system copy: a wrapper earlier in the caller's PATH may not work under env -i.
  if [[ -x "/usr/bin/$c" ]]; then p="/usr/bin/$c"; elif [[ -x "/bin/$c" ]]; then p="/bin/$c"
  else p=$(type -P "$c" 2>/dev/null) || continue; fi
  ln -sf "$p" "$T/sys/$c"
done
# git: answer `ls-remote` per $GIT_MODE (has | missing | down); whether a report is tracked
# per $GIT_TRACKED (yes | no) and unmodified per $GIT_CLEAN (yes | no).
cat > "$T/stubs/git" <<'S'
#!/usr/bin/env bash
echo "git $*" >> "$STUB_LOG"
case "$*" in
  *ls-remote*)
    case "${GIT_MODE:-has}" in
      has) printf 'abc123\t%s\n' "${@: -1}"; exit 0 ;;
      missing) exit 2 ;;
      *) exit 128 ;;
    esac ;;
  *ls-files*) [[ "${GIT_TRACKED:-yes}" == yes ]] && exit 0 || exit 1 ;;
  *"diff --quiet"*) [[ "${GIT_CLEAN:-yes}" == yes ]] && exit 0 || exit 1 ;;
  *rev-parse*) echo 0123456789abcdef; exit 0 ;;
esac
exit 0
S
# bun: the sanitize call. Record argv, whether the secrets file exists, is 0600 and lies
# outside the output dir, and whether it holds the dry-run secret; answer per $SANITIZE.
cat > "$T/stubs/bun" <<'S'
#!/usr/bin/env bash
echo "bun $*" >> "$STUB_LOG"
out=""; sec=""
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  [[ "${args[$i]}" == sanitize ]] && out=${args[$((i + 1))]}
  [[ "${args[$i]}" == --secrets-file ]] && sec=${args[$((i + 1))]}
done
if [[ -n "$sec" && -f "$sec" ]]; then
  mode=$(stat -c %a "$sec" 2>/dev/null || stat -f %Lp "$sec")
  case "$sec" in "$out"/*) where=inside ;; *) where=outside ;; esac
  grep -q 'dry-run-password-not-real' "$sec" && holds=yes || holds=no
  echo "secrets file=$sec mode=$mode where=$where holds=$holds" >> "$STUB_LOG"
  echo "$sec" > "$SEC_PATH_LOG"
fi
if [[ "${SANITIZE:-pass}" == pass ]]; then echo "PASS: 0 finding(s)"; exit 0; fi
echo "screens/03-apps.png.visible.txt:2: hostname: IP-embedding host apps… (21 chars)"; echo "FAIL: 1 finding(s)"; exit 1
S
cat > "$T/ff/ffmpeg" <<'S'
#!/usr/bin/env bash
exit 0
S
cat > "$T/root/bin/vm-create" <<'S'
#!/usr/bin/env bash
echo "vm-create" >> "$STUB_LOG"; echo 4242
S
chmod +x "$T/stubs/"* "$T/ff/ffmpeg" "$T/root/bin/vm-create"
: > "$T/ca/ca.pem"
mkdir -p "$T/root/node_modules/playwright"

fails=0
ok()  { echo "  ok   $1"; }
bad() { echo "  FAIL $1"; fails=$((fails+1)); }

PROX=(PROXMOX_API_URL=https://pve.example:8006 PROXMOX_NODE=pve PROXMOX_TOKEN_ID=t@pve!x PROXMOX_TOKEN_SECRET=prox-secret-value-123 VM_TEMPLATE_ID=9000)
# run [env assignments...] -- [vm-capture args...]
run() {
  local -a extra=()
  while [[ $# -gt 0 && "$1" != -- ]]; do extra+=("$1"); shift; done
  [[ "${1:-}" == -- ]] && shift
  : > "$T/stub.log"; : > "$T/sec.log"
  RC=0
  env -i PATH="$T/stubs:$T/sys" HOME="$T" TMPDIR="$T/tmp" STUB_LOG="$T/stub.log" SEC_PATH_LOG="$T/sec.log" \
    MCP_ENV_FILE="$T/none.env" VM_AUDIT_LOG="$T/audit.log" VM_STATE_FILE="$T/state" VM_TEST_CA_DIR="$T/noca" \
    "${extra[@]}" bash "$T/root/bin/vm-capture" "$@" > "$T/out" 2>&1 || RC=$?
  OUT=$(cat "$T/out"); LOG=$(cat "$T/stub.log")
}
no_vm() { grep -q vm-create <<<"$LOG" && bad "$1: a VM was created" || ok "$1: no VM was created"; }
report() { # report <file-name> <verdict> <templateId> [critical case result, default PASS]
  jq -n --arg t "$TAG" --arg v "$2" --arg tpl "$3" --arg r "${4:-PASS}" \
    '{candidate: {ref: $t}, verdict: $v, host: {templateId: $tpl},
      phases: [{name: "fresh", cases: [{id: "bootstrap", critical: true, result: $r}]}]}' > "$QDIR/$1"
}

# --- usage ---------------------------------------------------------------------------
run --
[[ "$RC" == 2 ]] && grep -q -- '--release is required' <<<"$OUT" && ok "no --release: exit 2" || bad "no --release: rc=$RC $OUT"
run -- --release "$TAG" --bogus
[[ "$RC" == 2 ]] && ok "unknown argument: exit 2" || bad "unknown arg: rc=$RC"

# --- refusals, in order ----------------------------------------------------------------
for t in latest main cli-v1.2 v1.2.3 'cli-v1.2.3;rm'; do
  run -- --release "$t"
  [[ "$RC" == 3 ]] && grep -q 'BLOCKED: release must be an exact tag' <<<"$OUT" || bad "inexact tag $t: rc=$RC $OUT"
done
ok "inexact tags (latest, main, cli-v1.2, v1.2.3, injection) are refused with exit 3"
run GIT_MODE=missing "${PROX[@]}" -- --release "$TAG"
[[ "$RC" == 3 ]] && grep -q "BLOCKED: release tag $TAG does not exist on origin" <<<"$OUT" && ok "tag not on origin: exit 3" || bad "tag missing: rc=$RC $OUT"
no_vm "tag not on origin"
run GIT_MODE=down "${PROX[@]}" -- --release "$TAG"
[[ "$RC" == 3 ]] && grep -q 'could not verify release tag' <<<"$OUT" && ok "origin unreachable: exit 3, not a pass" || bad "origin down: rc=$RC $OUT"

run "${PROX[@]}" -- --release "$TAG"
[[ "$RC" == 3 ]] && grep -q "no committed QUALIFIED report for $TAG" <<<"$OUT" && ok "no qualification report: exit 3" || bad "no report: rc=$RC $OUT"
report "2026-12-20-$TAG-QUALIFIED.json" QUALIFIED dry-run
run "${PROX[@]}" -- --release "$TAG"
[[ "$RC" == 3 ]] && grep -q 'no committed QUALIFIED report' <<<"$OUT" && ok "a dry-run report does not count" || bad "dry-run report accepted: rc=$RC $OUT"
report "2026-12-20-$TAG-QUALIFIED.json" "NOT QUALIFIED" 9000
run "${PROX[@]}" -- --release "$TAG"
[[ "$RC" == 3 ]] && ok "a report whose verdict is not QUALIFIED does not count" || bad "NOT QUALIFIED accepted: rc=$RC $OUT"
rm -f "$QDIR"/*; report "2026-12-20-cli-v0.12.0-QUALIFIED.json" QUALIFIED 9000
run "${PROX[@]}" -- --release "$TAG"
[[ "$RC" == 3 ]] && ok "another tag's report does not count" || bad "other tag accepted: rc=$RC $OUT"
report "2026-12-20-$TAG-QUALIFIED.json" QUALIFIED 9000 FAIL
run "${PROX[@]}" -- --release "$TAG"
[[ "$RC" == 3 ]] && grep -q 'no committed QUALIFIED report' <<<"$OUT" && ok "a report whose cases do not qualify does not count, whatever its verdict field says" || bad "hand-edited verdict accepted: rc=$RC $OUT"
report "2026-12-20-$TAG-QUALIFIED.json" QUALIFIED 9000
run GIT_TRACKED=no "${PROX[@]}" -- --release "$TAG"
[[ "$RC" == 3 ]] && grep -q 'no committed QUALIFIED report' <<<"$OUT" && ok "an untracked report does not count" || bad "untracked report accepted: rc=$RC $OUT"
run GIT_CLEAN=no "${PROX[@]}" -- --release "$TAG"
[[ "$RC" == 3 ]] && grep -q 'no committed QUALIFIED report' <<<"$OUT" && ok "a report modified since HEAD does not count" || bad "modified report accepted: rc=$RC $OUT"

run "${PROX[@]}" -- --release "$TAG"
[[ "$RC" == 3 ]] && grep -q 'BLOCKED: no test CA' <<<"$OUT" && ok "no test CA: exit 3" || bad "no CA: rc=$RC $OUT"
run VM_TEST_CA_DIR="$T/ca" PROXMOX_NODE=pve -- --release "$TAG"
[[ "$RC" == 3 ]] && grep -q 'BLOCKED: missing PROXMOX_API_URL PROXMOX_TOKEN_ID PROXMOX_TOKEN_SECRET VM_TEMPLATE_ID' <<<"$OUT" \
  && ok "missing Proxmox variables are named: exit 3" || bad "proxmox: rc=$RC $OUT"
run VM_TEST_CA_DIR="$T/ca" "${PROX[@]}" -- --release "$TAG"
[[ "$RC" == 3 ]] && grep -q 'BLOCKED: missing tools: ffmpeg' <<<"$OUT" && ok "no ffmpeg: exit 3" || bad "tools: rc=$RC $OUT"
no_vm "every refusal"
grep -q 'prox-secret-value-123' "$T/out" && bad "the Proxmox token was printed" || ok "the Proxmox token is never printed"

# --- dry run ----------------------------------------------------------------------------
run -- --release "$TAG" --dry-run --out "$T/cap"
[[ "$RC" == 0 ]] && grep -q 'CAPTURE: PASS .* dry run, not evidence of a capture' <<<"$OUT" && ok "dry run: exit 0 and says it is not evidence" || bad "dry run: rc=$RC $OUT"
no_vm "dry run"
missing=""
for f in install.transcript.txt install.gif install.gif.visible.txt demo.webm demo.webm.visible.txt SANITIZE.txt manifest.json \
  screens/01-install.png screens/05-homepage.png screens/06-dozzle.png screens/07-backrest.png screens/07-backrest.png.visible.txt; do
  [[ -f "$T/cap/$f" ]] || missing+=" $f"
done
[[ -z "$missing" ]] && ok "dry run: every output file is written" || bad "dry run: missing$missing"
[[ ! -e "$T/cap/install.webm" ]] && ok "dry run: the intermediate install video is removed" || bad "install.webm left behind"
[[ ! -e "$T/cap/UNSANITIZED" ]] && ok "dry run: a passing run removes the UNSANITIZED marker" || bad "UNSANITIZED left on a pass"
[[ "$(jq -r '.dryRun' "$T/cap/manifest.json")" == true && "$(jq -r '.tag' "$T/cap/manifest.json")" == "$TAG" ]] \
  && ok "dry run: manifest records dryRun and the exact tag" || bad "manifest: $(cat "$T/cap/manifest.json")"
grep -q "bun $T/root/packages/release/src/launch/cli.ts sanitize $T/cap --secrets-file" <<<"$LOG" \
  && ok "dry run: the real sanitization command runs over the output" || bad "sanitize argv: $LOG"
grep -q 'mode=600 where=outside holds=yes' <<<"$LOG" && ok "known-secrets file: 0600, outside the output dir, holds the run's secret" || bad "secrets file: $LOG"
sec=$(cat "$T/sec.log")
[[ -n "$sec" && ! -e "$sec" ]] && ok "known-secrets file is removed at exit" || bad "secrets file left: $sec"
if grep -rq 'dry-run-password-not-real' "$T/out" "$T/cap" "$T/audit.log"; then bad "a secret leaked into output, files or audit"; else ok "no secret in stdout/stderr, output files or the audit log"; fi
grep -qE $'^[0-9]+\t' "$T/cap/install.transcript.txt" && grep -q 'hola.example' "$T/cap/install.transcript.txt" \
  && ok "transcript is timed and uses documentation names" || bad "transcript: $(cat "$T/cap/install.transcript.txt")"
grep -q 'hola install dozzle --grant container-logs@1' <<<"$OUT" && grep -q 'hola install backrest --grant backup@1 --grant restore@1' <<<"$OUT" \
  && ok "Dozzle and Backrest are installed with their provider grants" || bad "grants: $OUT"

# The real install path (vm-capture's own _at_install_exec), against a fake CLI that refuses,
# like the server, an install missing consent to any contract the catalog app declares
# (try-hola/apps: backrest 3.1.0 provides backup@1 and restore@1, dozzle container-logs@1).
mkdir -p "$T/fakecli" "$T/inst"
cat > "$T/fakecli/bun" <<'S'
#!/usr/bin/env bash
app=""; granted=" "; prev=""
for a in "$@"; do
  [[ "$prev" == install ]] && app=$a
  [[ "$prev" == --grant ]] && granted+="${a//,/ } "
  prev=$a
done
case "$app" in backrest) declares="backup@1 restore@1" ;; dozzle) declares="container-logs@1" ;; *) declares="" ;; esac
missing=""
for c in $declares; do [[ "$granted" == *" $c "* ]] || missing+="${missing:+, }$c"; done
if [[ -n "$missing" ]]; then
  echo "{\"error\":{\"code\":\"GRANT_CONSENT_REQUIRED\",\"message\":\"'$app' requires consent for privileged access it declares: $missing.\"}}"; exit 1
fi
echo "{\"status\":\"completed\",\"deploymentId\":\"$app-1\"}"
S
chmod +x "$T/fakecli/bun"
INST=$(env -i PATH="$T/fakecli:$T/stubs:$T/sys" HOME="$T" TMPDIR="$T/tmp" STUB_LOG="$T/stub.log" SEC_PATH_LOG="$T/sec.log" \
  MCP_ENV_FILE="$T/none.env" VM_AUDIT_LOG="$T/audit.log" VM_STATE_FILE="$T/state" VM_TEST_CA_DIR="$T/noca" \
  bash -c 'source "$1"; for app in "${CAPTURE_APPS[@]}"; do if _at_install_exec "$app" "$2/$app.err" >/dev/null; then echo "installed $app"; else echo "refused $app"; fi; done' \
  _ "$T/root/bin/vm-capture" "$T/inst" 2>&1 || true)
[[ "$INST" == $'installed homepage\ninstalled dozzle\ninstalled backrest' ]] \
  && ok "every capture app's install consents to all the contracts it declares (backrest: backup@1 and restore@1)" || bad "capture installs: $INST"

run -- --release "$TAG" --dry-run --out "$T/cap"
[[ "$RC" == 2 ]] && grep -q 'is not empty' <<<"$OUT" && ok "a non-empty output dir is refused: exit 2" || bad "non-empty out: rc=$RC $OUT"

run SANITIZE=fail -- --release "$TAG" --dry-run --out "$T/cap2"
[[ "$RC" == 1 && -f "$T/cap2/UNSANITIZED" ]] && grep -q 'CAPTURE: FAIL' <<<"$OUT" && grep -q '^FAIL' "$T/cap2/SANITIZE.txt" \
  && ok "a failing sanitization exits 1 and marks the output UNSANITIZED" || bad "sanitize fail: rc=$RC $OUT"
[[ "$(jq -r '.ok' "$T/cap2/manifest.json")" == true ]] && ok "the manifest still says the capture steps themselves passed" || bad "manifest ok"

# A run killed before it finishes leaves its output marked UNSANITIZED (the marker comes first).
mkdir -p "$T/cap4"
(
  # Source vm-capture and kill it at its first step, after the output directory is prepared.
  env -i PATH="$T/stubs:$T/sys" HOME="$T" TMPDIR="$T/tmp" STUB_LOG="$T/stub.log" SEC_PATH_LOG="$T/sec.log" \
    MCP_ENV_FILE="$T/none.env" VM_AUDIT_LOG="$T/audit.log" VM_STATE_FILE="$T/state" VM_TEST_CA_DIR="$T/noca" \
    bash -c 'source "$1"; c_create() { kill -TERM $$; }; capture_main --release "$2" --dry-run --out "$3"' _ "$T/root/bin/vm-capture" "$TAG" "$T/cap4"
  true
) > /dev/null 2>&1 || true
[[ -f "$T/cap4/UNSANITIZED" ]] && ok "a run killed mid-capture leaves its output marked UNSANITIZED" || bad "killed run left no UNSANITIZED marker"
compgen -G "$T/tmp/vm-capture.*" > /dev/null && bad "a killed run left its private directory (known secrets) behind" || ok "a killed run still removes its private directory"

(( fails == 0 )) && echo "PASS vm-capture selftest" || { echo "FAIL vm-capture selftest ($fails)"; exit 1; }
