#!/usr/bin/env bash
# Verify the page path end to end on a local Anvil fork of Base mainnet at the pinned block.
# Takes the heavy-job lock, starts the fork, deploys, drives the page, scans this skill, tears down.
# Exit 0 = every step green. Evidence stays in logs/verify/ after teardown.
# Needs BASE_RPC_URL in the environment (the fork source; never printed).
set -uo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
EVD="logs/verify"
LOCK="${VERIFY_LOCK_DIR:-$(git rev-parse --git-common-dir)/../.worktrees/HEAVY.lock}"
rm -rf "$EVD"
mkdir -p "$EVD"
LOCKED=0 FORKED=0 FAILED=0

step() { printf '%-34s' "$1"; }
green() { echo "green"; }
red() { echo "RED  ($1)"; FAILED=1; }

cleanup() {
  [ "$FORKED" = 1 ] && ./scripts/stop-fork.sh >/dev/null 2>&1
  [ "$LOCKED" = 1 ] && rm -rf "$LOCK"
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
finish() { echo "---"; [ "$FAILED" = 0 ] && echo "verify: PASS" || echo "verify: FAIL (logs in $EVD/)"; exit "$FAILED"; }

step "heavy-job lock"
tries="${VERIFY_LOCK_TRIES:-10}"
mkdir -p "$(dirname "$LOCK")" 2>/dev/null
for i in $(seq 1 "$tries"); do
  if mkdir "$LOCK" 2>/dev/null; then LOCKED=1; break; fi
  # No lock folder and mkdir still failed: waiting cannot help.
  [ -d "$LOCK" ] || { red "cannot create the lock folder"; finish; }
  [ "$i" -lt "$tries" ] && sleep "${VERIFY_LOCK_SLEEP:-60}"
done
if [ "$LOCKED" = 1 ]; then echo "verify $(date -u +%FT%TZ)" > "$LOCK/owner"; green; else red "lock busy"; finish; fi

step "fork source set"
if [ -n "${BASE_RPC_URL:-}" ]; then green; else red "BASE_RPC_URL not set"; finish; fi

step "fork start (pinned block)"
FORKED=1   # start-fork.sh writes its pid file before it waits, so stop is needed even if the start fails
./scripts/start-fork.sh > "$EVD/fork.log" 2>&1 &
wait $!
if [ $? -eq 0 ]; then green; sed 's/^/  /' "$EVD/fork.log"; else red "$(cat "$EVD/fork.log")"; finish; fi

step "guard deploy on the fork"
if ./scripts/deploy-fork.sh > "$EVD/deploy.log" 2>&1; then green; tail -1 "$EVD/deploy.log" | sed 's/^/  /'; else red "see $EVD/deploy.log"; finish; fi

rm -f logs/walking-path.png "$EVD/page-path.png"
step "page path (stage, protect, page)"
if ./scripts/page-path.sh > "$EVD/page-path.log" 2>&1; then
  green; grep -E "Staged loan|passed" "$EVD/page-path.log" | sed 's/^/  /'
else red "see $EVD/page-path.log"; tail -15 "$EVD/page-path.log"; fi

step "screenshot saved"
if [ -s logs/walking-path.png ]; then cp logs/walking-path.png "$EVD/page-path.png"; green; echo "  $EVD/page-path.png"; else red "no screenshot"; fi

step "skill scan (no secrets or names)"
if ./.claude/skills/verify/scripts/scan.sh > "$EVD/scan.log" 2>&1; then green; tail -1 "$EVD/scan.log" | sed 's/^/  /'; else red "hits"; cat "$EVD/scan.log"; fi

finish
