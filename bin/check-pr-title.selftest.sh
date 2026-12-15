#!/usr/bin/env bash
# Self-test for bin/check-pr-title (#713). No network.
# Run: bash bin/check-pr-title.selftest.sh   (exit 0 = pass)
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
CHECK="$HERE/check-pr-title"

fails=0
ok()  { echo "  ok   $1"; }
bad() { echo "  FAIL $1"; fails=$((fails+1)); }

pass() { if "$CHECK" "$1" >/dev/null 2>&1; then ok "accepts: $1"; else bad "should accept: $1"; fi; }
fail() { if "$CHECK" "$1" >/dev/null 2>&1; then bad "should reject: $1"; else ok "rejects: $1"; fi; }

pass 'feat: change Compose profiles on an installed app'
pass 'fix(server): failed OIDC setup command logs the client secret'
pass 'fix(tests): give integration stand-in setup a timeout'
pass 'chore(deps)!: drop Node 18'
pass 'feat(web/ui): add a card'
pass 'revert: feat: something'
pass 'ci: replace the PR title action with a script'

fail ''
fail 'Add a thing'
fail 'feature: wrong type'
fail 'Fix: capitalised type'
fail 'fix:missing space'
fail 'fix: '
fail 'fix(): empty scope'
fail 'fix(Server): uppercase scope'
fail 'fix (server): space before scope'

# The title is untrusted: shell metacharacters must be matched, never run.
marker="$(mktemp -u)"
if "$CHECK" "fix: \$(touch $marker) \`touch $marker\`" >/dev/null 2>&1 && [[ ! -e "$marker" ]]; then
  ok "treats shell syntax in the title as text"
else
  bad "shell syntax in the title was not treated as text"
fi
rm -f "$marker"

# PR_TITLE env form, as the workflow calls it.
if PR_TITLE='docs: env form' "$CHECK" >/dev/null 2>&1; then ok "reads PR_TITLE"; else bad "reads PR_TITLE"; fi
if PR_TITLE='nope' "$CHECK" >/dev/null 2>&1; then bad "rejects bad PR_TITLE"; else ok "rejects bad PR_TITLE"; fi

# Usage error.
set +e; "$CHECK" a b >/dev/null 2>&1; rc=$?; set -e
if [[ $rc -eq 2 ]]; then ok "two arguments is a usage error"; else bad "two arguments: want exit 2, got $rc"; fi

if [[ $fails -gt 0 ]]; then echo "check-pr-title selftest: $fails failure(s)"; exit 1; fi
echo "check-pr-title selftest: all passed"
