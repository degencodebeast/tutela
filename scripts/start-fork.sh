#!/usr/bin/env bash
# Start a local Anvil copy of Base mainnet at the pinned block, on http://127.0.0.1:8545 (FORK_PORT overrides the port for tests).
#
# The fork source is read from $BASE_RPC_URL. This script never prints it: Anvil runs with
# --quiet and all of its output goes to /dev/null, because its banner and errors can name the URL.
# Anvil gets the alias "fork_source" from foundry.toml ([rpc_endpoints] fork_source = "${BASE_RPC_URL}"), so the URL
# is read from the environment by Anvil itself and is not in its command-line arguments.
set -euo pipefail
cd "$(dirname "$0")/.."

FORK_PORT="${FORK_PORT:-8545}"   # tests use another local port
FORK_RPC="http://127.0.0.1:$FORK_PORT"
FORK_BLOCK="$(jq -r '.fork.blockNumber' config/tutela.json)"
PID_FILE="logs/anvil.pid"
mkdir -p logs

if [ -z "${BASE_RPC_URL:-}" ]; then
  echo "BASE_RPC_URL is not set (the fork source)." >&2
  exit 1
fi
if cast block-number --rpc-url "$FORK_RPC" >/dev/null 2>&1; then
  echo "Something already answers on $FORK_RPC. Stop it first (scripts/stop-fork.sh)." >&2
  exit 1
fi

nohup anvil --quiet --host 127.0.0.1 --port "$FORK_PORT" \
  --fork-url fork_source --fork-block-number "$FORK_BLOCK" >/dev/null 2>&1 &
echo $! > "$PID_FILE"

for _ in $(seq 1 60); do
  if head="$(cast block-number --rpc-url "$FORK_RPC" 2>/dev/null)"; then
    echo "Fork ready on $FORK_RPC at block $head (pinned $FORK_BLOCK)."
    exit 0
  fi
  if ! kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
    echo "Anvil exited during startup." >&2
    exit 1
  fi
  sleep 1
done
echo "Fork did not answer within 60 s." >&2
exit 1
