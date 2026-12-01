#!/usr/bin/env bash
# Run a command against a fresh local fork, then stop the fork whatever happens.
# Usage: scripts/with-fork.sh <command...>
# The port is FORK_PORT (see scripts/fork-port.sh). The command runs from the repository root, with its standard input
# from /dev/null. The script waits for enough free memory (scripts/mem-floor.sh), starts the fork with
# scripts/start-fork.sh, runs the command, and on exit, INT or TERM (also during the start) runs scripts/stop-fork.sh for
# this checkout and checks that the port has no listener. Exit code: the command's, or 1 if a listener remains.
# A busy port is refused by start-fork.sh: this script then exits 1 and does nothing that could touch the other listener.
# SIGKILL cannot be trapped: a killed with-fork.sh leaves its fork, and the next start-fork.sh reports "port N busy: pid N".
# It never prints a process command line, because the fork's holds the fork source.
set -uo pipefail
cd "$(dirname "$0")/.."

if [ "$#" -eq 0 ]; then
  echo "usage: scripts/with-fork.sh <command...>" >&2
  exit 2
fi
# shellcheck source=fork-port.sh
. scripts/fork-port.sh
# shellcheck source=mem-floor.sh
. scripts/mem-floor.sh
fork_port_check || exit 1

spid="" cmd_pid="" code=0 cleaned=0 need_stop=0
cleanup() {
  [ "$cleaned" = 1 ] && return
  cleaned=1
  trap '' INT TERM   # a second signal must not cut the teardown short
  # A command or a start still running gets TERM and is reaped. A start killed here removes its own anvil.
  if [ -n "$cmd_pid" ]; then kill -TERM "$cmd_pid" 2>/dev/null; wait "$cmd_pid" 2>/dev/null; fi
  if [ -n "$spid" ]; then kill -TERM "$spid" 2>/dev/null; wait "$spid" 2>/dev/null; need_stop=1; fi
  if [ "$need_stop" = 1 ]; then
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
  fi
  exit "$code"
}
# The traps come before the start: a signal during the start is handled at once (the start runs as a child we wait on).
trap 'code=$?; cleanup' EXIT
trap 'code=130; cleanup' INT
trap 'code=143; cleanup' TERM

wait_for_memory || exit 1
./scripts/start-fork.sh < /dev/null &
spid=$!
wait "$spid"
rc=$?
spid=""
if [ "$rc" != 0 ]; then
  exit "$rc"   # a failed start cleaned up after itself; a busy port is someone else's and stays untouched
fi
need_stop=1

"$@" < /dev/null &
cmd_pid=$!
wait "$cmd_pid"
code=$?
cmd_pid=""
exit "$code"
