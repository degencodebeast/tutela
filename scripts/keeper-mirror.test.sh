#!/usr/bin/env bash
# Drift guard for the keeper's size path copied into contracts/test/pools/DeployCaps.t.sol (_keeperSize and
# _isSizeCause, used by test_keeperCutPath_* and the fee case). That forge code repeats keeper.size() step by step; this
# test reads both sources (no chain, no build) and fails when they no longer agree. A change of size() must change both
# sides together.
# Then it proves itself: each known drift (an edited copy of one side, in a temporary folder) must fail the check.
# KEEPER_GO and MIRROR_SOL may point at other files.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/.." && pwd)"
realchain="$repo/backend/internal/keeper/realchain.go"
fail=0

# check <keeper.go> <mirror.sol>: prints one line per fact; returns 1 when any fact differs.
check() {
  local keeper="$1" mirror="$2" bad=0
  ok() { echo "  ok: $1"; }
  no() { echo "  FAIL: $1"; bad=1; }

  local keeper_cuts mirror_cuts
  keeper_cuts="$(sed -nE 's/.*CutPercents: \[\]int64\{([0-9, ]+)\}.*/\1/p' "$keeper" | tr -d ' ')"
  mirror_cuts="$(sed -nE 's/.*KEEPER_CUT_PERCENTS = \[uint256\(([0-9]+)\),([0-9, ]+)\];.*/\1,\2/p' "$mirror" | tr -d ' ')"
  if [[ -n "$keeper_cuts" && "$keeper_cuts" == "$mirror_cuts" ]]; then ok "cut shares agree ($keeper_cuts)"; else no "cut shares: keeper.go '$keeper_cuts', mirror '$mirror_cuts'"; fi

  local size_body
  size_body="$(awk '/^func \(k \*Keeper\) size\(/{on=1} on && /^func / && !/\) size\(/{on=0} on' "$keeper")"
  if grep -qF 'for size := new(big.Int).Rsh(plan.Repay, 1); size.Cmp(p.MinRepay) >= 0; size = new(big.Int).Rsh(size, 1) {' <<<"$size_body" \
    && grep -qF 'for (uint256 size = uncut / 2; size >= guard.MIN_REPAY(); size /= 2) {' "$mirror"; then
    ok "halving rule"
  else
    no "halving rule"
  fi

  if grep -qF 'c.guardUint(ctx, "MIN_REPAY")' "$realchain" && grep -qF 'guard.MIN_REPAY()' "$mirror"; then
    ok "both read the minimum repay from the guard"
  else
    no "the minimum repay is no longer read from the guard on both sides"
  fi

  if [[ -n "$size_body" ]] && ! grep -qE 'k\.chain\.(Send|Replace|Cancel)\(' <<<"$size_body" && grep -qF 'k.chain.Simulate(' <<<"$size_body"; then
    ok "size() searches by Preview and Simulate only, never a sent transaction"
  else
    no "size() no longer searches by simulation only"
  fi
  return "$bad"
}

keeper_go="${KEEPER_GO:-$repo/backend/internal/keeper/keeper.go}"
mirror_sol="${MIRROR_SOL:-$repo/contracts/test/pools/DeployCaps.t.sol}"
echo "the two sources:"
if check "$keeper_go" "$mirror_sol"; then echo "ok: the mirror matches keeper.go"; else echo "FAIL: the mirror does not match keeper.go"; fail=1; fi

# Known drifts, one edit each. Each must fail the check.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
real_go="$repo/backend/internal/keeper/keeper.go"
real_sol="$repo/contracts/test/pools/DeployCaps.t.sol"
mutant() { # name side sed-program
  local name="$1" side="$2" prog="$3" go="$real_go" sol="$real_sol"
  if [ "$side" = go ]; then go="$tmp/$name.go"; sed -E "$prog" "$real_go" > "$go"; else sol="$tmp/$name.sol"; sed -E "$prog" "$real_sol" > "$sol"; fi
  if cmp -s "$go" "$real_go" && cmp -s "$sol" "$real_sol"; then echo "FAIL: drift $name: the edit changed nothing"; fail=1; return; fi
  if check "$go" "$sol" > "$tmp/$name.out"; then echo "FAIL: drift $name is not caught"; fail=1; else echo "ok: drift $name is caught"; fi
}
mutant size-causes-widened   go  's/var sizeCauses = map\[string\]bool\{"Oversell": true, "SaleShort": true\}/var sizeCauses = map[string]bool{"Oversell": true, "SaleShort": true, "FeeAtCeiling": true, "HealthNotRaised": true}/'
mutant cut-divisor-101       go  's/Mul\(largest, big\.NewInt\(pc\)\), big\.NewInt\(100\)\)/Mul(largest, big.NewInt(pc)), big.NewInt(101))/'
mutant cut-minimum-strict    go  's/if c\.Cmp\(p\.MinRepay\) >= 0 \{/if c.Cmp(p.MinRepay) > 0 {/'
mutant no-fallback           go  's/if len\(cands\) == 0 \{/if false {/'
mutant size-causes-narrowed  go  's/var sizeCauses = map\[string\]bool\{"Oversell": true, "SaleShort": true\}/var sizeCauses = map[string]bool{"Oversell": true}/'
mutant cut-base-uncut        go  's/Mul\(largest, big\.NewInt\(pc\)\)/Mul(plan.Repay, big.NewInt(pc))/'
mutant no-first-pass-break   go  '/^[[:space:]]+largest = size$/{n;/^[[:space:]]+break$/d;}'
mutant mirror-causes-widened sol 's/refusal == TutelaGuard\.SaleShort\.selector;/refusal == TutelaGuard.SaleShort.selector || refusal == TutelaGuard.FeeAtCeiling.selector;/'
mutant mirror-no-cut         sol 's/uint256 c = largest \* KEEPER_CUT_PERCENTS\[i\] \/ 100;/uint256 c = largest;/'

exit "$fail"
