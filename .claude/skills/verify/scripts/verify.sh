#!/usr/bin/env bash
# Verify the page path end to end on a local Anvil fork of Base mainnet at the pinned block.
# Waits for the memory guard, starts the fork on FORK_PORT (8545 when unset, else 8600 to 8699), deploys, drives the page,
# scans this skill, tears down. A busy fork port is refused and left alone.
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

rm -f logs/walking-path.png logs/health-page.png logs/loan-guard.png logs/borrow.png logs/borrow-guard.png "$EVD/page-path.png" "$EVD/health-page.png" "$EVD/loan-guard.png" "$EVD/borrow.png" "$EVD/borrow-guard.png"
step "page path (stage, protect, page)"
if run "$EVD/page-path.log" ./scripts/page-path.sh; then
  green; grep -E "Staged loan|passed" "$EVD/page-path.log" | sed 's/^/  /'
else red "see $EVD/page-path.log"; tail -15 "$EVD/page-path.log"; fi

step "screenshot saved"
if [ -s logs/walking-path.png ]; then cp logs/walking-path.png "$EVD/page-path.png"; green; echo "  $EVD/page-path.png"; else red "no screenshot"; fi
if [ -s logs/health-page.png ]; then cp logs/health-page.png "$EVD/health-page.png"; echo "  $EVD/health-page.png"; fi
if [ -s logs/loan-guard.png ]; then cp logs/loan-guard.png "$EVD/loan-guard.png"; echo "  $EVD/loan-guard.png"; fi
if [ -s logs/borrow.png ]; then cp logs/borrow.png "$EVD/borrow.png"; echo "  $EVD/borrow.png"; fi
if [ -s logs/borrow-guard.png ]; then cp logs/borrow-guard.png "$EVD/borrow-guard.png"; echo "  $EVD/borrow-guard.png"; fi

step "skill scan (no secrets or names)"
if ./.claude/skills/verify/scripts/scan.sh > "$EVD/scan.log" 2>&1; then green; tail -1 "$EVD/scan.log" | sed 's/^/  /'; else red "hits"; cat "$EVD/scan.log"; fi

finish
