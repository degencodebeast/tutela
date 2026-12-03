#!/usr/bin/env bash
# Test: a fork error answer that names the fork source, sent to the page, is gone from every output folder after a failed run.
# No fork, no server: Playwright answers the page's request itself (web/e2e-probe). The fork source is a fake value set for this
# process tree only. Run 1 turns the scrub off (TUTELA_CAPTURE_SCRUB=off): the count must find the fake source (the red case).
# Run 2 is the normal run: the count must find nothing. Both runs must fail the probe test itself (exit 1 from Playwright).
set -uo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo" || exit 1
fail=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
fake="https://rpc.example.invalid/v2/FAKEKEY9probe1234"
export BASE_RPC_URL="$fake" TUTELA_RPC_URL="http://127.0.0.1:8649" NODE_NO_WARNINGS=1
run() { # <scrub on|off> <log name>; prints the exit code of the run and the count step
  mkdir -p logs
  local rc=0
  (cd web && npx playwright test --config e2e-probe/playwright.config.ts --reporter=line) 2>&1 | scripts/fork-log-filter.sh > "logs/$2.log"
  rc=${PIPESTATUS[0]}
  TUTELA_CAPTURE_SCRUB="$1" scripts/capture-finish.sh "$repo/logs" "$repo/web/test-results" "$repo/web/playwright-report" > "logs/$2.count" 2>&1
  echo "$rc $?"
}
read -r pw count <<< "$(run off probe-off)"
[ "$pw" = 1 ] && ok "scrub off: the probe test failed on purpose" || bad "scrub off: Playwright exit $pw, wanted 1"
[ "$count" = 3 ] && grep -q "hits" logs/probe-off.count && ok "scrub off: the count finds the fake source (red case)" || bad "scrub off: the count exit was $count, wanted 3"
grep -q "FAKEKEY9" logs/probe-off.count && bad "the count printed the matched text" || ok "the count prints paths and numbers only"
read -r pw count <<< "$(run on probe-on)"
[ "$pw" = 1 ] && ok "scrub on: the probe test failed on purpose" || bad "scrub on: Playwright exit $pw, wanted 1"
[ "$count" = 0 ] && ok "scrub on: the count finds nothing in the test results, the report folder and the logs" || bad "scrub on: the count exit was $count: $(cat logs/probe-on.count)"
grep -q "capture-count: 0 hits, 0 error" logs/probe-on.count && ok "the count reports 0 hits, 0 errors" || bad "count line missing"
[ -s web/../logs/test-results/*/trace.zip ] 2>/dev/null && ok "the trace is still kept" || { ls logs/test-results/*/trace.zip >/dev/null 2>&1 && ok "the trace is still kept" || bad "no trace.zip kept"; }
exit $fail
