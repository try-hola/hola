#!/usr/bin/env bash
# Self-test for the upload-lane readTimeout bound (spec 015, hola#641):
# scripts/_common.sh `upload_lane_read_timeout_error` accepts 60s..6h as a whole
# number with an optional s/m/h unit, defaults to 3600s, reads .env when the
# shell does not set it (the shell wins, as for compose), and refuses anything
# else; scripts/up.sh refuses to start the stack on a refused value. No Docker:
# `docker` is stubbed and must never be reached on a refusal.
# Run: bash packages/compose/scripts/upload-lane.selftest.sh   (exit 0 = pass)
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fails=0
ok()  { echo "  ok   $1"; }
bad() { echo "  FAIL $1"; fails=$((fails+1)); }

mkdir -p "$T/stack/scripts" "$T/bin"
cp "$HERE/_common.sh" "$HERE/up.sh" "$T/stack/scripts/"
# A docker stub that records it was called: a refused value must never reach it.
cat > "$T/bin/docker" <<STUB
#!/usr/bin/env bash
echo "\$*" >> "$T/docker.calls"
STUB
chmod +x "$T/bin/docker"

judge() { # judge <env-file-value|-> [env...] -> exit status of the validator
  rm -f "$T/stack/.env"
  [[ "$1" == - ]] || printf 'HOLA_UPLOAD_LANE_READ_TIMEOUT=%s\n' "$1" > "$T/stack/.env"
  env -i PATH="$PATH" HOME="$T" "${@:2}" bash -c "source '$T/stack/scripts/_common.sh' >/dev/null 2>&1 && upload_lane_read_timeout_error >/dev/null"
}

for v in 60s 60 1m 3600s 90m 2h 6h 21600 21600s 360m; do
  judge - HOLA_UPLOAD_LANE_READ_TIMEOUT="$v" && ok "accepts $v" || bad "should accept $v"
done
for v in 59s 59 0 0s 1s 6h1s 21601 7h 361m 1d 1h30m 3600ms -60s 1.5h abc 3600S "60 s" 0060s 99999999; do
  judge - HOLA_UPLOAD_LANE_READ_TIMEOUT="$v" && bad "should refuse '$v'" || ok "refuses '$v'"
done
judge - && ok "unset: defaults to 3600s" || bad "unset default"
judge - HOLA_UPLOAD_LANE_READ_TIMEOUT= && ok "blank: defaults to 3600s" || bad "blank default"
judge 10s && bad ".env value is ignored" || ok "reads an out-of-bounds value from .env"
judge 2h && ok "reads an in-bounds value from .env" || bad ".env in-bounds"
judge 10s HOLA_UPLOAD_LANE_READ_TIMEOUT=2h && ok "the shell environment wins over .env" || bad "shell precedence"

# The message names the variable and the bound.
msg=$(env -i PATH="$PATH" HOME="$T" HOLA_UPLOAD_LANE_READ_TIMEOUT=7h bash -c "source '$T/stack/scripts/_common.sh' >/dev/null 2>&1; upload_lane_read_timeout_error" || true)
[[ "$msg" == *HOLA_UPLOAD_LANE_READ_TIMEOUT* && "$msg" == *"between 60s and 6h"* ]] && ok "refusal names the variable and the bound" || bad "refusal message: $msg"

# up.sh refuses before any docker call, and starts with a valid value.
rm -f "$T/stack/.env" "$T/docker.calls"
if env -i PATH="$T/bin:$PATH" HOME="$T" HOLA_UPLOAD_LANE_READ_TIMEOUT=7h bash "$T/stack/scripts/up.sh" >/dev/null 2>"$T/up.err"; then
  bad "up.sh started with an out-of-bounds timeout"
else
  [[ ! -f "$T/docker.calls" ]] && grep -q "refusing to start" "$T/up.err" && ok "up.sh refuses before calling docker" || bad "up.sh refusal: $(cat "$T/up.err")"
fi
rm -f "$T/docker.calls"
env -i PATH="$T/bin:$PATH" HOME="$T" HOLA_UPLOAD_LANE_READ_TIMEOUT=2h bash "$T/stack/scripts/up.sh" >/dev/null 2>&1 \
  && grep -q "up -d" "$T/docker.calls" && ok "up.sh starts the stack with an in-bounds timeout" || bad "up.sh with a valid timeout"

if (( fails > 0 )); then echo "$fails failure(s)"; exit 1; fi
echo "all upload-lane checks passed"
