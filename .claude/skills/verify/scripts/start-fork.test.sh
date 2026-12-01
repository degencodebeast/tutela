#!/usr/bin/env bash
# Test: scripts/start-fork.sh forks through the foundry.toml alias fork_source, so the fork source never appears
# in the process arguments. Upstream and fork are plain local anvil ports (8685, 8686). No network.
# Prints only a count for the argument check, never the argument list.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
tmp="$(mktemp -d)"
UP=8685 FK=8686
up_url="http://127.0.0.1:$UP"
up_pid=""
fail=0
cleanup() {
  [ -f "$tmp/logs/anvil.pid" ] && kill "$(cat "$tmp/logs/anvil.pid")" 2>/dev/null
  [ -n "$up_pid" ] && kill "$up_pid" 2>/dev/null
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for p in $UP $FK; do
  if cast block-number --rpc-url "http://127.0.0.1:$p" >/dev/null 2>&1; then echo "port $p is busy, test not run"; exit 1; fi
done

mkdir -p "$tmp/scripts" "$tmp/config" "$tmp/logs"
cp "$repo/scripts/start-fork.sh" "$repo/scripts/fork-port.sh" "$tmp/scripts/"
cp "$repo/foundry.toml" "$tmp/"
echo '{"fork":{"blockNumber":2}}' > "$tmp/config/tutela.json"

anvil --quiet --port $UP --chain-id 8453 >/dev/null 2>&1 &
up_pid=$!
for _ in $(seq 1 20); do cast block-number --rpc-url "http://127.0.0.1:$UP" >/dev/null 2>&1 && break; sleep 0.5; done
cast rpc --rpc-url "http://127.0.0.1:$UP" anvil_mine 5 >/dev/null

if (cd "$tmp" && BASE_RPC_URL="$up_url" FORK_PORT=$FK ./scripts/start-fork.sh >/dev/null 2>&1); then echo "ok: fork starts through the alias"; else echo "FAIL: fork did not start"; fail=1; fi
up_hash="$(cast block 2 --field hash --rpc-url "http://127.0.0.1:$UP" 2>/dev/null)"
fk_hash="$(cast block 2 --field hash --rpc-url "http://127.0.0.1:$FK" 2>/dev/null)"
if [ -n "$up_hash" ] && [ "$up_hash" = "$fk_hash" ]; then echo "ok: fork block 2 hash equals the upstream block 2 hash"; else echo "FAIL: block hash differs from the upstream"; fail=1; fi
fk_head="$(cast block-number --rpc-url "http://127.0.0.1:$FK" 2>/dev/null)"
[ "$fk_head" = "2" ] && echo "ok: fork head is the pinned block" || { echo "FAIL: fork head $fk_head, wanted 2"; fail=1; }
n="$(ps -o args= -p "$(cat "$tmp/logs/anvil.pid" 2>/dev/null)" 2>/dev/null | grep -c "127.0.0.1:$UP")"
[ "$n" = "0" ] && echo "ok: fork source not in the process arguments (count $n)" || { echo "FAIL: fork source in the process arguments (count $n)"; fail=1; }
c="$(grep -c '^fork_source = "${BASE_RPC_URL}"$' "$repo/foundry.toml")"
[ "$c" = "1" ] && echo "ok: foundry.toml holds only the variable reference" || { echo "FAIL: alias line"; fail=1; }
exit $fail
