#!/usr/bin/env bash
# Stop the Anvil fork started by scripts/start-fork.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/fork-port.sh
fork_port_check || exit 1
# Safe when no fork started here: with no pid file it touches nothing and exits 0.
PID_FILE="logs/anvil.pid"
if [ -f "$PID_FILE" ] && kill "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "Fork stopped."
else
  echo "No fork started by this repository is running."
fi
rm -f "$PID_FILE"
