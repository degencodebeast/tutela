#!/usr/bin/env bash
# Verify the page path end to end on a local Anvil fork of Base mainnet at the pinned block.
# Waits for the memory guard, starts the fork on FORK_PORT (8545 when unset, else 8600 to 8699), deploys, drives the page,
# drives the region block as a US visitor on the same build, scans this skill, tears down. A busy fork port is refused and left alone.
# Exit 0 = every step green. Evidence stays in logs/verify/ after teardown.
# Needs BASE_RPC_URL in the environment (the fork source; never printed).
set -uo pipefail
set -m   # each background step gets its own process group, so cleanup can stop its children too
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
EVD="logs/verify"
. scripts/fork-port.sh
. scripts/mem-floor.sh
FORKED=0 FAILED=0 CHILD=""

step() { printf '%-34s' "$1"; }
green() { echo "green"; }
red() { echo "RED  ($1)"; FAILED=1; }

# Run a command in the background and wait, so a signal is handled at once and cleanup can stop the command.
run() { # logfile command...
  local log="$1"; shift
  "$@" > "$log" 2>&1 &
  CHILD=$!
  wait "$CHILD"
  local rc=$?
  CHILD=""
  return "$rc"
}

cleanup() {
  trap '' INT TERM   # a second signal must not interrupt the teardown
  if [ -n "$CHILD" ]; then kill -TERM -- "-$CHILD" 2>/dev/null; wait "$CHILD" 2>/dev/null; fi
  if [ "$FORKED" = 1 ]; then
    ./scripts/stop-fork.sh >/dev/null 2>&1
    # Anvil takes a moment to close its port; give it up to 10 s so a following run finds the port free.
    for _ in $(seq 1 50); do
      [ -z "$(lsof -nP -iTCP:"$FORK_PORT" -sTCP:LISTEN -t 2>/dev/null | head -n 1)" ] && break
      sleep 0.2
    done
  fi
}
trap 'rc=$?; cleanup; exit $rc' EXIT   # cleanup must not change the exit code
trap 'exit 143' TERM
trap 'exit 130' INT
finish() { echo "---"; [ "$FAILED" = 0 ] && echo "verify: PASS" || echo "verify: FAIL (logs in $EVD/)"; exit "$FAILED"; }

rm -rf "$EVD"   # this run owns the evidence folder from the start
mkdir -p "$EVD"

step "fork port"
if fork_port_check; then green; echo "  port $FORK_PORT"; else red "FORK_PORT is not allowed"; finish; fi

step "memory guard"
if wait_for_memory; then green; else red "memory guard check failed"; finish; fi

step "fork source set"
if [ -n "${BASE_RPC_URL:-}" ]; then green; else red "BASE_RPC_URL not set"; finish; fi

step "fork start (pinned block)"
# Refuse a fork this run did not start: a live pid in the pid file or an answer on the port is someone else's.
if { [ -f logs/anvil.pid ] && kill -0 "$(cat logs/anvil.pid)" 2>/dev/null; } \
   || [ -n "$(lsof -nP -iTCP:"$FORK_PORT" -sTCP:LISTEN -t 2>/dev/null | head -n 1)" ]; then
  red "port $FORK_PORT is busy or a fork this run did not start is running"; finish
fi
FORKED=1   # start-fork.sh writes its pid file before it waits, so stop is needed even if the start fails
if run "$EVD/fork.log" ./scripts/start-fork.sh; then green; sed 's/^/  /' "$EVD/fork.log"; else red "$(cat "$EVD/fork.log")"; finish; fi

step "guard deploy on the fork"
if run "$EVD/deploy.log" ./scripts/deploy-fork.sh; then green; tail -1 "$EVD/deploy.log" | sed 's/^/  /'; else red "see $EVD/deploy.log"; finish; fi

rm -f logs/walking-path.png logs/health-page.png logs/weekend-page.png logs/weekend-live-page.png logs/weekend-warning.png logs/weekend-warning-confirmed.png logs/weekend-warning-none.png logs/gap-page.png logs/loan-guard.png logs/borrow.png logs/borrow-guard.png logs/region-page.png logs/terms-page.png logs/judge-page.png logs/waitlist-light.png logs/waitlist-dark.png "$EVD/page-path.png" "$EVD/health-page.png" "$EVD/weekend-page.png" "$EVD/weekend-live-page.png" "$EVD/weekend-warning.png" "$EVD/weekend-warning-confirmed.png" "$EVD/weekend-warning-none.png" "$EVD/gap-page.png" "$EVD/loan-guard.png" "$EVD/borrow.png" "$EVD/borrow-guard.png" "$EVD/region-page.png" "$EVD/terms-page.png" "$EVD/judge-page.png"
step "page path (stage, protect, page)"
if run "$EVD/page-path.log" ./scripts/page-path.sh; then
  green; grep -E "Staged loan|passed" "$EVD/page-path.log" | sed 's/^/  /'
else red "see $EVD/page-path.log"; tail -15 "$EVD/page-path.log"; fi

# The page path serves the app as a visitor in DE. The region block needs a US visitor: serve the same build again with
# `next start` only (TUTELA_START_ONLY=1, no second build) and run the US cases of site-block.spec. Terms is opened by the
# same spec (200, no script, then in a browser). It never starts the fork or the API server: a blocked visitor reaches neither.
step "region block (US, same build)"
if [ ! -s web/.next/BUILD_ID ]; then
  red "no build from the page path"
else
  fork_page_ports   # FORK_PORT was checked above; sets TUTELA_WEB_PORT
  if run "$EVD/region.log" env TUTELA_START_ONLY=1 TUTELA_DEV_COUNTRY=US VERCEL= \
       bash -c 'cd web && npx playwright test e2e/site-block.spec.ts --grep "a US visitor" --reporter=line'; then
    if grep -q "skipped" "$EVD/region.log" || ! grep -q "passed" "$EVD/region.log"; then red "a US case skipped or none ran (see $EVD/region.log)"
    else green; grep -E "passed" "$EVD/region.log" | sed 's/^/  /'; fi
  else red "see $EVD/region.log"; tail -15 "$EVD/region.log"; fi
fi

# The gap history mainnet read (eth_getLogs and eth_call on Base, no write, no key, about 11 min) runs only when
# GAP_MAINNET_CHECK=1: it rebuilds the history over the pinned window and compares the bytes with the committed result.
# Without it this step only checks that the embedded file parses and holds 8 stocks (no network).
if [ "${GAP_MAINNET_CHECK:-}" = 1 ]; then
  step "gap history bytes (mainnet read)"
  if run "$EVD/gaphistory.log" env TUTELA_ROOT="$PWD" bash -c 'cd backend && go run ./cmd/gaphistory -range-size "${GAP_RANGE_SIZE:-5000}" -check internal/gap/gap-history.json'; then
    green; grep -E "^(largest|SAME)" "$EVD/gaphistory.log" | sed 's/^/  /'
  else red "see $EVD/gaphistory.log"; tail -5 "$EVD/gaphistory.log"; fi
else
  echo "gap history bytes: skipped (set GAP_MAINNET_CHECK=1 for the mainnet read)"
  step "gap history file parses"
  if run "$EVD/gaphistory.log" bash -c 'cd backend && go test -count=1 ./internal/gap -run TestEmbeddedResultHasAllEightStocksAndAFall'; then green; else red "see $EVD/gaphistory.log"; tail -5 "$EVD/gaphistory.log"; fi
fi

step "screenshot saved"
if [ -s logs/walking-path.png ]; then cp logs/walking-path.png "$EVD/page-path.png"; green; echo "  $EVD/page-path.png"; else red "no screenshot"; fi
if [ -s logs/health-page.png ]; then cp logs/health-page.png "$EVD/health-page.png"; echo "  $EVD/health-page.png"; fi
if [ -s logs/weekend-page.png ]; then cp logs/weekend-page.png "$EVD/weekend-page.png"; echo "  $EVD/weekend-page.png"; fi
if [ -s logs/weekend-live-page.png ]; then cp logs/weekend-live-page.png "$EVD/weekend-live-page.png"; echo "  $EVD/weekend-live-page.png"; fi
if [ -s logs/gap-page.png ]; then cp logs/gap-page.png "$EVD/gap-page.png"; echo "  $EVD/gap-page.png"; fi
for shot in weekend-warning weekend-warning-confirmed weekend-warning-none; do
  if [ -s "logs/$shot.png" ]; then cp "logs/$shot.png" "$EVD/$shot.png"; echo "  $EVD/$shot.png"; fi
done
if [ -s logs/judge-page.png ]; then cp logs/judge-page.png "$EVD/judge-page.png"; echo "  $EVD/judge-page.png"; fi
if [ -s logs/loan-guard.png ]; then cp logs/loan-guard.png "$EVD/loan-guard.png"; echo "  $EVD/loan-guard.png"; fi
if [ -s logs/borrow.png ]; then cp logs/borrow.png "$EVD/borrow.png"; echo "  $EVD/borrow.png"; fi
if [ -s logs/borrow-guard.png ]; then cp logs/borrow-guard.png "$EVD/borrow-guard.png"; echo "  $EVD/borrow-guard.png"; fi
if [ -s logs/waitlist-light.png ]; then cp logs/waitlist-light.png "$EVD/waitlist-light.png"; echo "  $EVD/waitlist-light.png"; fi
if [ -s logs/waitlist-dark.png ]; then cp logs/waitlist-dark.png "$EVD/waitlist-dark.png"; echo "  $EVD/waitlist-dark.png"; fi
if [ -s logs/region-page.png ]; then cp logs/region-page.png "$EVD/region-page.png"; echo "  $EVD/region-page.png"; else red "no region screenshot"; fi
if [ -s logs/terms-page.png ]; then cp logs/terms-page.png "$EVD/terms-page.png"; echo "  $EVD/terms-page.png"; else red "no terms screenshot"; fi

step "skill scan (no secrets or names)"
if ./.claude/skills/verify/scripts/scan.sh > "$EVD/scan.log" 2>&1; then green; tail -1 "$EVD/scan.log" | sed 's/^/  /'; else red "hits"; cat "$EVD/scan.log"; fi

finish
