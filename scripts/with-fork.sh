#!/usr/bin/env bash
# Run a command against a fresh local fork, then stop the fork whatever happens.
# Usage: scripts/with-fork.sh <command...>
# Starts the fork (scripts/start-fork.sh), runs the command, and on exit, INT or TERM runs scripts/stop-fork.sh for this
# checkout and checks that the port has no listener. Exit code: the command's, or 1 if a listener remains on the port.
# It never prints a process command line, because the fork's holds the fork source.
set -uo pipefail
cd "$(dirname "$0")/.."

if [ "$#" -eq 0 ]; then
  echo "usage: scripts/with-fork.sh <command...>" >&2
  exit 2
fi
FORK_PORT="${FORK_PORT:-8545}"

# If the start fails or the port is busy, start-fork.sh cleans up its own anvil and this script has started nothing to stop.
./scripts/start-fork.sh || exit $?

cmd_pid=""
code=0
cleaned=0
cleanup() {
  [ "$cleaned" = 1 ] && return
  cleaned=1
  trap - EXIT INT TERM
  if [ -n "$cmd_pid" ] && kill -0 "$cmd_pid" 2>/dev/null; then
    kill -TERM "$cmd_pid" 2>/dev/null
    wait "$cmd_pid" 2>/dev/null
  fi
  ./scripts/stop-fork.sh >/dev/null 2>&1
  left=""
  for _ in $(seq 1 50); do
    left="$(lsof -nP -iTCP:"$FORK_PORT" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true)"
    [ -z "$left" ] && break
    sleep 0.2
  done
  if [ -n "$left" ]; then
    echo "port $FORK_PORT still busy: pid $left" >&2
    [ "$code" = 0 ] && code=1
  fi
  exit "$code"
}
trap 'code=$?; cleanup' EXIT
trap 'code=130; cleanup' INT
trap 'code=143; cleanup' TERM

"$@" &
cmd_pid=$!
wait "$cmd_pid"
code=$?
cmd_pid=""
exit "$code"
