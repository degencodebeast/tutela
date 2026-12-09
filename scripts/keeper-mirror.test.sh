#!/usr/bin/env bash
# Drift guard for the keeper's size path copied into contracts/test/pools/DeployCaps.t.sol (test_keeperCutPath_*).
# That forge test repeats keeper.size() step by step; this test reads both sources (no chain, no build) and fails when
# they no longer agree:
#   - the cut shares: DefaultSettings().CutPercents in keeper.go equal KEEPER_CUT_PERCENTS in the test, same order;
#   - the halving rule: keeper.go starts at half the uncut repay and halves while the size is not under the minimum
#     repay; the test does the same;
#   - the minimum repay: both read it from the guard (MIN_REPAY), so neither holds its own copy;
#   - the search uses no sent transaction: size() calls only Preview and Simulate (eth_call), never Send.
# KEEPER_GO and MIRROR_SOL may point at other files (the drift proof of this test uses edited copies).
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/.." && pwd)"
keeper="${KEEPER_GO:-$repo/backend/internal/keeper/keeper.go}"
realchain="$repo/backend/internal/keeper/realchain.go"
mirror="${MIRROR_SOL:-$repo/contracts/test/pools/DeployCaps.t.sol}"
fail=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }

keeper_cuts="$(sed -nE 's/.*CutPercents: \[\]int64\{([0-9, ]+)\}.*/\1/p' "$keeper" | tr -d ' ')"
mirror_cuts="$(sed -nE 's/.*KEEPER_CUT_PERCENTS = \[uint256\(([0-9]+)\),([0-9, ]+)\];.*/\1,\2/p' "$mirror" | tr -d ' ')"
if [[ -n "$keeper_cuts" && "$keeper_cuts" == "$mirror_cuts" ]]; then
  ok "cut shares agree ($keeper_cuts)"
else
  bad "cut shares: keeper.go '$keeper_cuts', mirror '$mirror_cuts'"
fi

# The body of size(): from its signature to the next top-level func.
size_body="$(awk '/^func \(k \*Keeper\) size\(/{on=1} on && /^func / && !/\) size\(/{on=0} on' "$keeper")"
if grep -qF 'for size := new(big.Int).Rsh(plan.Repay, 1); size.Cmp(p.MinRepay) >= 0; size = new(big.Int).Rsh(size, 1) {' <<<"$size_body"; then
  ok "keeper.go halving rule as copied"
else
  bad "keeper.go halving rule changed"
fi
if grep -qF 'for (uint256 size = uncut / 2; size >= guard.MIN_REPAY(); size /= 2) {' "$mirror"; then
  ok "mirror halving rule"
else
  bad "mirror halving rule changed"
fi

if grep -qF 'c.guardUint(ctx, "MIN_REPAY")' "$realchain" && grep -qF 'guard.MIN_REPAY()' "$mirror"; then
  ok "both read the minimum repay from the guard"
else
  bad "the minimum repay is no longer read from the guard on both sides"
fi

if [[ -n "$size_body" ]] && ! grep -qE 'k\.chain\.(Send|Replace|Cancel)\(' <<<"$size_body" \
  && grep -qF 'k.chain.Simulate(' <<<"$size_body"; then
  ok "size() searches by Preview and Simulate only, never a sent transaction"
else
  bad "size() no longer searches by simulation only"
fi

exit "$fail"
