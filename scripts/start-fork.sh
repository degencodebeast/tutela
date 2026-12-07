#!/usr/bin/env bash
# Start a local Anvil copy of Base mainnet at the pinned block, on http://127.0.0.1:$FORK_PORT (8545 when FORK_PORT is unset;
# otherwise 8600 to 8699, see scripts/fork-port.sh). A busy port is refused and nothing is started.
#
# The fork source is read from $BASE_RPC_URL. This script never prints it: Anvil runs with
# --quiet and all of its output goes to /dev/null, because its banner and errors can name the URL. With FORK_LOG set, its
# output goes through scripts/fork-log-filter.sh into logs/anvil.log instead (see below).
# Anvil gets the alias "fork_source" from foundry.toml ([rpc_endpoints] fork_source = "${BASE_RPC_URL}"), so the URL
# is read from the environment by Anvil itself and is not in its command-line arguments.
set -euo pipefail
cd "$(dirname "$0")/.."

. scripts/fork-port.sh
fork_port_check || exit 1
FORK_RPC="http://127.0.0.1:${FORK_PORT}"
FORK_BLOCK="$(jq -r '.fork.blockNumber' config/tutela.json)"
PID_FILE="logs/anvil.pid"
# Upstream request settings (one block). FORK_CUPS is a rate cap, off unless set (a cap below anvil's 330 slows cold runs). Each can be set from the environment. Anvil's own rpc cache stays on.
FORK_CUPS="${FORK_CUPS:-}"                              # assumed compute units per second; empty = no flag, anvil default 330
FORK_RETRIES="${FORK_RETRIES:-3}"                       # retries of a timed-out upstream request (anvil default 5)
FORK_TIMEOUT_MS="${FORK_TIMEOUT_MS:-30000}"             # timeout of one upstream request (anvil default 45000)
FORK_RETRY_BACKOFF_MS="${FORK_RETRY_BACKOFF_MS:-1000}"  # first retry backoff
for v in ${FORK_CUPS:+"$FORK_CUPS"} "$FORK_RETRIES" "$FORK_TIMEOUT_MS" "$FORK_RETRY_BACKOFF_MS"; do
  [[ "$v" =~ ^[0-9]+$ ]] || { echo "The fork upstream settings must be whole numbers." >&2; exit 1; }
done
mkdir -p logs

if [ -z "${BASE_RPC_URL:-}" ]; then
  echo "BASE_RPC_URL is not set (the fork source)." >&2
  exit 1
fi
# Never overwrite a pid file whose process is alive: that fork is this checkout's, and stop-fork.sh must stop it first.
if [ -f "$PID_FILE" ] && [[ "$(cat "$PID_FILE")" =~ ^[0-9]+$ ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "$PID_FILE names a live process ($(cat "$PID_FILE")); run scripts/stop-fork.sh first." >&2
  exit 1
fi
busy_pid="$(lsof -nP -iTCP:"$FORK_PORT" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true)"
if [ -n "$busy_pid" ]; then
  echo "port $FORK_PORT busy: pid $busy_pid" >&2
  exit 1
fi

# FORK_LOG=1 (off by default): anvil logs its requests to logs/anvil.log. Its output goes through a named pipe into
# scripts/fork-log-filter.sh, which replaces every URL that is not 127.0.0.1 before a byte is written; the unredacted text
# never touches the disk. Only the output destination and --quiet change; host, port, block and source stay as they are.
quiet=--quiet fork_out=/dev/null
if [ -n "${FORK_LOG:-}" ]; then
  quiet="" fork_out=logs/anvil.fifo
  rm -f "$fork_out"; mkfifo "$fork_out"
  FORK_LOG_TS=1 nohup scripts/fork-log-filter.sh < "$fork_out" >> logs/anvil.log 2>&1 &
fi
# --block-time 1 --mixed-mining: a transaction is still mined at once, and an empty block is also mined every second. Without it an idle
# fork never makes a new block, and a wait that needs a new block after a slow answer (viem's waitForTransactionReceipt) never ends.
# FORK_LATEST=1 (the unpinned rehearsal run only): no block number, so the fork starts at the latest block. Reads still go only through the fork.
fork_block_args=(--fork-block-number "$FORK_BLOCK")
if [ "${FORK_LATEST:-}" = 1 ]; then fork_block_args=(); fi
nohup anvil $quiet --host 127.0.0.1 --port "$FORK_PORT" --block-time 1 --mixed-mining \
  --fork-url fork_source ${fork_block_args[@]+"${fork_block_args[@]}"} \
  ${FORK_CUPS:+--compute-units-per-second "$FORK_CUPS"} --retries "$FORK_RETRIES" --timeout "$FORK_TIMEOUT_MS" \
  --fork-retry-backoff "$FORK_RETRY_BACKOFF_MS" > "$fork_out" 2>&1 &
anvil_pid=$!
echo "$anvil_pid" > "$PID_FILE"

# A failed or interrupted start must not leave its own anvil behind. Success clears the trap: the fork outlives this script.
abort_start() {
  kill "$anvil_pid" 2>/dev/null || true
  rm -f "$PID_FILE"
}
trap abort_start EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for _ in $(seq 1 "${FORK_START_TIMEOUT:-60}"); do
  if head="$(cast block-number --rpc-url "$FORK_RPC" 2>/dev/null)"; then
    trap - EXIT INT TERM
    if [ "${FORK_LATEST:-}" = 1 ]; then echo "Fork ready on $FORK_RPC at block $head (latest, NOT pinned)."; else echo "Fork ready on $FORK_RPC at block $head (pinned $FORK_BLOCK)."; fi
    exit 0
  fi
  if ! kill -0 "$anvil_pid" 2>/dev/null; then
    echo "Anvil exited during startup." >&2
    exit 1
  fi
  sleep 1
done
echo "Fork did not answer in time; not retrying (the upstream may be throttling). The fork was stopped." >&2
exit 1
