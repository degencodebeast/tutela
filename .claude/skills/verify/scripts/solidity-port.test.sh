#!/usr/bin/env bash
# Test: the Solidity fork helper (contracts/test/fork/ForkPort.sol) reads FORK_PORT from the environment as the shell
# gives it (unset, empty, 8629, the shared bad values), and no fork test calls createSelectFork or createFork outside the
# helper. No fork, no network. Runs forge once per value, so it takes a few seconds each.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
cd "$repo"
fail=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }

run() { # mode expect-url ; FORK_PORT comes from the caller's environment
  EXPECT_MODE="$1" EXPECT_URL="$2" forge test -j 1 --match-path contracts/test/fork/ForkPortEnv.t.sol > logs/solidity-port.log 2>&1
}
mkdir -p logs
( unset FORK_PORT; run accept "http://127.0.0.1:8545" ) && ok "unset gives 8545" || bad "unset did not give 8545"
FORK_PORT=8629 run accept "http://127.0.0.1:8629" && ok "8629 gives its own address" || bad "8629 not accepted"
FORK_PORT= run refuse "" && ok "set but empty is refused" || bad "set but empty not refused"
while IFS= read -r v; do
  FORK_PORT="$v" run refuse "" && ok "shared bad value '$v' refused" || bad "shared bad value '$v' accepted"
done < "$repo/scripts/fork-port-bad-values.txt"

# Every createSelectFork and createFork goes through the helper: none outside contracts/test/fork/ForkPort.sol.
hits="$(grep -rnE 'createSelectFork|createFork' contracts --include='*.sol' | grep -v 'contracts/test/fork/ForkPort.sol' | grep -vE '^[^:]*:[0-9]+:\s*(///|//)' || true)"
if [ -z "$hits" ]; then ok "no createSelectFork or createFork outside the helper"; else bad "calls outside the helper:"; echo "$hits" | sed 's/^/  /'; fi
# the "fork" alias is gone from foundry.toml
if grep -qE '^fork *=' foundry.toml; then bad 'foundry.toml still has the "fork" alias'; else ok 'foundry.toml has no "fork" alias'; fi
grep -q '^fork_source = "${BASE_RPC_URL}"$' foundry.toml && ok "fork_source alias kept" || bad "fork_source alias missing"
exit $fail
