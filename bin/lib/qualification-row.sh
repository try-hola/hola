#!/usr/bin/env bash
# bin/lib/qualification-row.sh — write one catalog qualification run per app from a
# bin/vm-catalog-test result (spec 017). SOURCE it; do not execute it.
#
# The output is a Run object in the format of try-hola/apps
# schemas/qualification.schema.json (all fifteen cases), written to
# <out-dir>/<app>.run.json, ready to append to that repo's qualification/<app>.json
# in a pull request. The mapping is deliberately conservative (research R5): the
# harness proves less than the cases ask, so it never claims more.
#
#   install              ← the install stage
#   ingress              ← the verify stage (converged, containers up, front door answers)
#   persistence-restart  ← restart (--restart/--lifecycle): `skipped`, because the data
#                          is not checked after it; `fail` if the restart failed
#   uninstall-reinstall  ← uninstall: `skipped`, because reinstall is not exercised;
#                          `fail` if the uninstall failed
#   auth                 ← `fail` only when the sso-trust probe failed; a full SSO login
#                          is bin/vm-sso-check, so otherwise `not-run`
#   everything else      ← `not-run` ("not covered by vm-catalog-test")
# A case after the first failing stage is `not-run` ("earlier stage … failed"); a
# failure at a stage the mapping does not know leaves every case `not-run`. A
# dry run passes nothing. No `pass` is ever written for a case the harness skipped.
#
# The bundle digest is not known to the harness: `bundleDigest` is null with a
# reason, so the run cannot qualify until a person adds it from the deployment's
# signature verdict (spec 013). A failed case must also be given a limitation or
# an issue before the record validates — by a person, on purpose.
#
# Public function:
#   cq_write_row <out-dir> <app> <PASS|FAIL|SKIP|DRY> <first-failed-stage|-> <note> <seconds>
# Reads: AT_TEST_RESTART, AT_TEST_STOP, CQ_BUNDLE_VERSION, CQ_PLATFORM, CQ_PLATFORM_REASON,
#        CQ_OS, CQ_ARCH, CQ_ENV_DESC, CQ_COMMAND, CQ_HARNESS_REF, CQ_DATE (default: today, UTC).

CQ_CASES=(anonymous-pull image-pins install ingress auth initialization persistence-restart upgrade
  uninstall-reinstall backup restore privileges resources architecture documentation)

# Stage order in at_run_app; a stage after the first failing one did not decide anything.
_cq_stage_rank() {
  case "$1" in
    install) echo 1 ;; verify) echo 2 ;; sso-trust) echo 3 ;; restart) echo 4 ;;
    stop) echo 5 ;; uninstall) echo 6 ;; *) echo 0 ;;
  esac
}

cq_write_row() {
  local out=$1 app=$2 result=$3 stage=$4 note=$5 secs=$6
  local date="${CQ_DATE:-$(date -u +%F)}"
  local not_covered='not covered by vm-catalog-test'
  local failed_rank=99
  [[ "$result" == FAIL ]] && failed_rank=$(_cq_stage_rank "$stage")
  local -A st=() rs=()
  local c
  for c in "${CQ_CASES[@]}"; do st[$c]=not-run; rs[$c]=$not_covered; done

  # after <stage>: a stage after the first failure, which therefore decided nothing.
  after() { (( $(_cq_stage_rank "$1") > failed_rank )); }
  local earlier="earlier stage ($stage) failed"

  case "$result" in
    DRY)
      for c in "${CQ_CASES[@]}"; do rs[$c]='dry run: nothing was exercised'; done ;;
    SKIP)
      st[install]=skipped; rs[install]="not installed: ${note:-needs manual config}"
      for c in ingress persistence-restart uninstall-reinstall; do rs[$c]='install skipped'; done ;;
    PASS|FAIL)
      if [[ "$result" == FAIL && "$stage" == install ]]; then
        st[install]=fail; rs[install]='install did not complete (see the per-app logs)'
      elif [[ "$result" == FAIL ]] && (( failed_rank == 0 )); then
        # A failure at a stage this mapping does not know decided nothing it can name.
        rs[install]="failed at an unrecorded stage ($stage); see the per-app logs"
      else
        st[install]=pass; rs[install]=''
      fi
      # ingress ← verify
      if after verify; then rs[ingress]=$earlier
      elif [[ "$result" == FAIL && "$stage" == verify ]]; then st[ingress]=fail; rs[ingress]='did not converge to running with its front door answering'
      else st[ingress]=pass; rs[ingress]=''; fi
      # auth ← sso-trust only fails it
      if [[ "$result" == FAIL && "$stage" == sso-trust ]]; then st[auth]=fail; rs[auth]="the app's container does not trust the test CA, so native OIDC cannot reach the identity provider"
      else rs[auth]='a full SSO login is bin/vm-sso-check, not this harness'; fi
      # persistence-restart ← restart
      if [[ "${AT_TEST_RESTART:-0}" != 1 ]]; then rs[persistence-restart]="$not_covered without --restart or --lifecycle"
      elif after restart; then rs[persistence-restart]=$earlier
      elif [[ "$result" == FAIL && "$stage" == restart ]]; then st[persistence-restart]=fail; rs[persistence-restart]='the restart failed'
      else st[persistence-restart]=skipped; rs[persistence-restart]='restarted and came back up; data not checked'; fi
      # uninstall-reinstall ← uninstall (always attempted, but only its first failure is known)
      if after uninstall; then rs[uninstall-reinstall]="$earlier; the uninstall outcome is not recorded"
      elif [[ "$result" == FAIL && "$stage" == uninstall ]]; then st[uninstall-reinstall]=fail; rs[uninstall-reinstall]='the uninstall failed or left containers behind'
      else st[uninstall-reinstall]=skipped; rs[uninstall-reinstall]='uninstalled cleanly; reinstall not exercised'; fi
      ;;
    *) echo "cq_write_row: unknown result '$result'" >&2; return 2 ;;
  esac
  unset -f after

  local cases='{}' reason
  for c in "${CQ_CASES[@]}"; do
    reason=${rs[$c]}
    if [[ "${st[$c]}" == pass ]]; then
      cases=$(jq -c --arg c "$c" --arg ev "logs/vm-catalog-test/$app/" '. + {($c): {status: "pass", evidence: [$ev]}}' <<<"$cases")
    else
      cases=$(jq -c --arg c "$c" --arg s "${st[$c]}" --arg r "$reason" '. + {($c): {status: $s, reason: $r}}' <<<"$cases")
    fi
  done

  local kind=vm
  [[ "$result" == DRY ]] && kind=dry-run
  local notes="vm-catalog-test result: $result in ${secs}s."
  [[ "$result" == FAIL ]] && notes="vm-catalog-test result: FAIL at $stage in ${secs}s."
  [[ "${AT_TEST_STOP:-0}" == 1 ]] && notes+=' Stop was exercised (no case maps to it).'
  [[ "$result" == FAIL ]] && notes+=' A failed case needs a limitation or an issue before this run can be committed.'
  [[ -n "$note" && "$result" == PASS && "$note" != - ]] && notes+=" Note: $note."

  mkdir -p "$out"
  jq -n \
    --arg id "$date-vm-${VMID:-dry}-$app" --arg date "$date" \
    --arg version "${CQ_BUNDLE_VERSION:-0.0.0}" \
    --arg platform "${CQ_PLATFORM:-}" --arg platformReason "${CQ_PLATFORM_REASON:-the Hola release was not recorded (pass --ref)}" \
    --arg os "${CQ_OS:-}" --arg arch "${CQ_ARCH:-}" \
    --arg kind "$kind" --arg desc "${CQ_ENV_DESC:-disposable VM (bin/vm-catalog-test)}" \
    --arg command "${CQ_COMMAND:-bin/vm-catalog-test}" --arg harness "${CQ_HARNESS_REF:-try-hola/hola}" \
    --arg notes "$notes" --argjson cases "$cases" '
    {
      id: $id, date: $date, bundleVersion: $version,
      bundleDigest: null,
      bundleDigestReason: "vm-catalog-test does not record the bundle digest; add it from the deployment signature verdict before this run can qualify",
      platform: (if $platform == "" then {release: null, reason: $platformReason} else {release: $platform} end),
      os: (if $os == "" then null else $os end),
      arch: (if ($arch == "amd64" or $arch == "arm64") then $arch else null end),
      environment: {kind: $kind, description: $desc},
      command: $command, harnessRef: $harness, notes: $notes,
      cases: $cases
    }' > "$out/$app.run.json"
}
