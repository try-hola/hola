#!/usr/bin/env bash
# Self-test for bin/lib/qualification-row.sh (spec 017): the vm-catalog-test → qualification
# run mapping, hermetic (no VM). Locks in that the harness never claims more than it proved:
#   * every row has all fifteen cases, and every non-pass a reason;
#   * a dry run passes nothing and is kind dry-run;
#   * restart → persistence-restart `skipped` (data not checked), never `pass`;
#   * uninstall → uninstall-reinstall `skipped` (reinstall not exercised), never `pass`;
#   * a case after the first failing stage is `not-run`;
#   * the digest is null with a reason, so no row can qualify on its own.
# Run: bash bin/lib/qualification-row.selftest.sh   (exit 0 = pass)
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=/dev/null
source "$HERE/qualification-row.sh"
OUT=$(mktemp -d); trap 'rm -rf "$OUT"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
status() { jq -r --arg c "$2" '.cases[$c].status' "$OUT/$1.run.json"; }
reason() { jq -r --arg c "$2" '.cases[$c].reason // ""' "$OUT/$1.run.json"; }
expect() { local got; got=$(status "$1" "$2"); [[ "$got" == "$3" ]] || fail "$1/$2: expected $3, got $got ($(reason "$1" "$2"))"; }

export CQ_DATE=2026-12-15 CQ_BUNDLE_VERSION=1.2.3 CQ_PLATFORM=cli-v0.12.0 CQ_OS=debian-13 CQ_ARCH=amd64 VMID=901

# A full --lifecycle pass.
AT_TEST_RESTART=1 AT_TEST_STOP=1 cq_write_row "$OUT" good PASS - - 72
expect good install pass; expect good ingress pass
expect good persistence-restart skipped; expect good uninstall-reinstall skipped
expect good auth not-run; expect good backup not-run; expect good upgrade not-run
[[ "$(jq -r '.environment.kind' "$OUT/good.run.json")" == vm ]] || fail "kind not vm"
[[ "$(jq -r '.bundleDigest' "$OUT/good.run.json")" == null ]] || fail "digest invented"
[[ -n "$(jq -r '.bundleDigestReason' "$OUT/good.run.json")" ]] || fail "null digest without reason"
[[ "$(jq -r '.platform.release' "$OUT/good.run.json")" == cli-v0.12.0 ]] || fail "platform not recorded"
[[ "$(jq -r '.id' "$OUT/good.run.json")" == 2026-12-15-vm-901-good ]] || fail "run id"

# Without --restart the persistence case is not covered.
AT_TEST_RESTART=0 cq_write_row "$OUT" norestart PASS - - 40
expect norestart persistence-restart not-run
[[ "$(reason norestart persistence-restart)" == *"--restart"* ]] || fail "norestart reason"

# FAIL at verify: ingress fails, later stages decided nothing.
AT_TEST_RESTART=1 cq_write_row "$OUT" badverify FAIL verify - 90
expect badverify install pass; expect badverify ingress fail
expect badverify persistence-restart not-run; expect badverify uninstall-reinstall not-run
[[ "$(reason badverify uninstall-reinstall)" == *"earlier stage (verify) failed"* ]] || fail "later-stage reason"
grep -q 'needs a limitation or an issue' "$OUT/badverify.run.json" || fail "fail row does not warn"

# FAIL at install / restart / uninstall / sso-trust.
cq_write_row "$OUT" badinstall FAIL install - 10
expect badinstall install fail; expect badinstall ingress not-run
AT_TEST_RESTART=1 cq_write_row "$OUT" badrestart FAIL restart - 10
expect badrestart ingress pass; expect badrestart persistence-restart fail; expect badrestart uninstall-reinstall not-run
cq_write_row "$OUT" baduninstall FAIL uninstall - 10
expect baduninstall ingress pass; expect baduninstall uninstall-reinstall fail
cq_write_row "$OUT" badsso FAIL sso-trust - 10
expect badsso auth fail; expect badsso ingress pass

# FAIL at a stage the mapping does not know (AT_LAST_STAGE unset → "?"): nothing passes.
AT_TEST_RESTART=1 cq_write_row "$OUT" badunknown FAIL '?' - 10
for c in "${CQ_CASES[@]}"; do expect badunknown "$c" not-run; done
[[ "$(reason badunknown install)" == *"unrecorded stage"* ]] || fail "unknown-stage reason"

# SKIP (needs manual config).
cq_write_row "$OUT" cfg SKIP skip "requires manual config: SOME_DOMAIN" 5
expect cfg install skipped
[[ "$(reason cfg install)" == *SOME_DOMAIN* ]] || fail "skip reason lost"

# Dry run: nothing passes, kind dry-run; no platform → null with a reason.
CQ_PLATFORM='' VMID='' cq_write_row "$OUT" dry DRY - - 0
[[ "$(jq -r '.environment.kind' "$OUT/dry.run.json")" == dry-run ]] || fail "dry kind"
[[ "$(jq -r '.platform.release' "$OUT/dry.run.json")" == null && -n "$(jq -r '.platform.reason' "$OUT/dry.run.json")" ]] || fail "dry platform"

# Every row: all fifteen cases, a reason on every non-pass, no pass in a dry run, a known arch.
for f in "$OUT"/*.run.json; do
  [[ "$(jq '.cases | length' "$f")" == 15 ]] || fail "$f: not 15 cases"
  for c in "${CQ_CASES[@]}"; do jq -e --arg c "$c" '.cases | has($c)' "$f" >/dev/null || fail "$f: missing $c"; done
  jq -e '[.cases[] | select(.status != "pass" and ((.reason // "") == ""))] | length == 0' "$f" >/dev/null || fail "$f: a non-pass without a reason"
  jq -e 'if .environment.kind == "dry-run" then ([.cases[] | select(.status == "pass")] | length == 0) else true end' "$f" >/dev/null || fail "$f: a dry run passed a case"
  jq -e '[.cases[] | select(.status == "pass")] | all(.evidence | length > 0)' "$f" >/dev/null || fail "$f: a pass without evidence"
done
jq -e '.arch == "amd64"' "$OUT/good.run.json" >/dev/null || fail "arch"
CQ_ARCH=x86_64 cq_write_row "$OUT" oddarch PASS - - 1
jq -e '.arch == null' "$OUT/oddarch.run.json" >/dev/null || fail "an unknown arch must be null, not invented"

echo "qualification-row selftest: OK"
