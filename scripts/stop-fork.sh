#!/usr/bin/env bash
# Stop the Anvil fork started by scripts/start-fork.sh, from this checkout's own pid file only.
# TERM first; wait up to STOP_FORK_WAIT_SECS (10); if the process still lives, KILL. The message names the signal that
# worked, and "Fork stopped" is never printed while the process lives. Safe when no fork started here: with no pid file
# it touches nothing and exits 0.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/fork-port.sh
fork_port_check || exit 1
PID_FILE="logs/anvil.pid"
WAIT="${STOP_FORK_WAIT_SECS:-10}"
[[ "$WAIT" =~ ^[0-9]+$ ]] || { echo "STOP_FORK_WAIT_SECS must be a whole number of seconds." >&2; exit 1; }

# Wait up to $1 seconds for the pid $2 to end; true when it ended.
gone() {
  for _ in $(seq 1 $(($1 * 5))); do
    kill -0 "$2" 2>/dev/null || return 0
    sleep 0.2
  done
  ! kill -0 "$2" 2>/dev/null
}

pid=""
[ -f "$PID_FILE" ] && pid="$(cat "$PID_FILE")"
if ! [[ "$pid" =~ ^[0-9]+$ ]] || ! kill -0 "$pid" 2>/dev/null; then
  echo "No fork started by this repository is running."
  rm -f "$PID_FILE"
  exit 0
fi
kill -TERM "$pid" 2>/dev/null || true
if gone "$WAIT" "$pid"; then
  echo "Fork stopped (TERM)."
else
  kill -KILL "$pid" 2>/dev/null || true
  if gone 3 "$pid"; then
    echo "Fork stopped (KILL after ${WAIT} s: it ignored TERM)."
  else
    echo "Fork pid $pid is still alive after KILL; pid file kept." >&2
    exit 1
  fi
fi
rm -f "$PID_FILE"
