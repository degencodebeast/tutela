#!/usr/bin/env bash
# Behavior check of the keeper's size search against its forge mirror. One shared input table,
# backend/internal/keeper/testdata/size-table.json, runs on both sides: keeper.go size() through the Go test
# TestSizeTable_keeperSendsWhatTheSharedTableSays (a fake chain answers each simulation from the row), and the forge
# mirror (contracts/test/pools/KeeperSizeMirror.sol, used by DeployCaps.t.sol on the fork) through
# contracts/test/KeeperSizeTable.t.sol. Each side prints one "size-table <row> <size|none>" line per row and checks the
# row's expected size. This check fails when either side fails or when the two sides' lines differ.
# Then it proves itself: each known drift (an edit of one side, in a copy outside the repository) must fail the check.
# The table is made by scripts/gen-size-table.py (a grid of refusal kinds x places in the search x two scales, with
# the expected size of each row from the generator's own model); the first step of this check is that the committed
# table equals the generator's output (scripts/gen-size-table.test.sh). No chain and no network. KEEPER_GO and MIRROR_SOL may name another file to check in place of that side.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/.." && pwd)"
keeper_rel="internal/keeper/keeper.go"
mirror_rel="contracts/test/pools/KeeperSizeMirror.sol"
table="$repo/backend/internal/keeper/testdata/size-table.json"
"$here/gen-size-table.test.sh" || exit 1
rows="$(jq '.rows | length' "$table")"
fail=0
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# Copies outside the repository, so an edit never touches a tracked file. The forge copy keeps the build cache.
mkdir -p "$tmp/go" "$tmp/sol/backend/internal/keeper"
cp -R "$repo/backend" "$tmp/go/backend"
cp "$repo/foundry.toml" "$tmp/sol/"
cp -R "$repo/contracts" "$tmp/sol/contracts"
cp -R "$repo/backend/internal/keeper/testdata" "$tmp/sol/backend/internal/keeper/testdata"
ln -s "$repo/lib" "$tmp/sol/lib"
[ -d "$repo/out" ] && cp -R "$repo/out" "$tmp/sol/out"
[ -d "$repo/cache" ] && cp -R "$repo/cache" "$tmp/sol/cache"
cp "$tmp/go/backend/$keeper_rel" "$tmp/keeper.go.orig"
cp "$tmp/sol/$mirror_rel" "$tmp/mirror.sol.orig"

# go_side <out>: runs the Go table test in the copy; writes its size-table lines to <out>; returns its rc.
go_side() {
  go -C "$tmp/go/backend" test -count=1 -v -run '^TestSizeTable_' ./internal/keeper/ > "$1.log" 2>&1
  local rc=$?
  sed -n 's/.*size-table //p' "$1.log" > "$1"
  return "$rc"
}
# sol_side <out>: the same for the forge table test.
sol_side() {
  forge test --root "$tmp/sol" --match-path contracts/test/KeeperSizeTable.t.sol -vv > "$1.log" 2>&1
  local rc=$?
  sed -n 's/^ *size-table //p' "$1.log" > "$1"
  return "$rc"
}
# compare <go out> <go rc> <sol out> <sol rc>: 0 only when both sides pass, give every row, and agree.
compare() {
  [ "$2" = 0 ] && [ "$4" = 0 ] && [ "$(wc -l < "$1" | tr -d ' ')" = "$rows" ] && cmp -s "$1" "$3"
}

# 1. The two sources.
[ -n "${KEEPER_GO:-}" ] && cp "$KEEPER_GO" "$tmp/go/backend/$keeper_rel"
[ -n "${MIRROR_SOL:-}" ] && cp "$MIRROR_SOL" "$tmp/sol/$mirror_rel"
go_side "$tmp/go.out"; go_rc=$?
sol_side "$tmp/sol.out"; sol_rc=$?
if compare "$tmp/go.out" "$go_rc" "$tmp/sol.out" "$sol_rc"; then
  echo "ok: keeper.go and the mirror send the same size on all $rows rows of the shared table"
else
  echo "FAIL: keeper.go (rc $go_rc) and the mirror (rc $sol_rc) differ on the shared table:"
  diff "$tmp/go.out" "$tmp/sol.out" | sed 's/^/  /'
  fail=1
fi
cp "$tmp/keeper.go.orig" "$tmp/go/backend/$keeper_rel"
cp "$tmp/mirror.sol.orig" "$tmp/sol/$mirror_rel"
[ -n "${KEEPER_GO:-}${MIRROR_SOL:-}" ] && exit "$fail"
cp "$tmp/go.out" "$tmp/go.real"
cp "$tmp/sol.out" "$tmp/sol.real"

# 2. Known drifts, one edit each (perl, whole file). Each must build and must fail the check.
drift() { # name side perl-program
  local name="$1" side="$2" prog="$3" file orig rc
  if [ "$side" = go ]; then file="$tmp/go/backend/$keeper_rel" orig="$tmp/keeper.go.orig"; else file="$tmp/sol/$mirror_rel" orig="$tmp/mirror.sol.orig"; fi
  perl -0pe "$prog" "$orig" > "$file"
  if cmp -s "$file" "$orig"; then echo "FAIL: drift $name: the edit changed nothing"; fail=1; return; fi
  if [ "$side" = go ]; then
    if ! go -C "$tmp/go/backend" build ./internal/keeper/ > "$tmp/$name.build" 2>&1; then echo "FAIL: drift $name does not build"; fail=1; cp "$orig" "$file"; return; fi
    go_side "$tmp/$name.out"; rc=$?
    compare "$tmp/$name.out" "$rc" "$tmp/sol.real" 0
  else
    if ! forge build --root "$tmp/sol" > "$tmp/$name.build" 2>&1; then echo "FAIL: drift $name does not build"; fail=1; cp "$orig" "$file"; return; fi
    sol_side "$tmp/$name.out"; rc=$?
    compare "$tmp/go.real" 0 "$tmp/$name.out" "$rc"
  fi
  if [ $? = 0 ]; then echo "FAIL: drift $name is not caught"; fail=1; else echo "ok: drift $name is caught"; fi
  cp "$orig" "$file"
}

# keeper.go
drift go-causes-widened         go  's/\{"Oversell": true, "SaleShort": true\}/{"Oversell": true, "SaleShort": true, "FeeAtCeiling": true, "HealthNotRaised": true}/'
drift go-causes-narrowed        go  's/\{"Oversell": true, "SaleShort": true\}/{"Oversell": true}/'
drift go-cause-added-by-init    go  's/\z/\nfunc init() { sizeCauses["FeeAtCeiling"] = true }\n/'
drift go-uncut-cause-ignored    go  's/\tif !sizeCauses\[sim\.Name\] \{\n\t\treturn k\.refused\(s, head, b, br, p, left, windowEnd, sim\), nil\n\t\}\n//'
drift go-cause-added-in-loop    go  's/(\t\tif )!sizeCauses\[r\.Name\] \{/$1!sizeCauses[r.Name] && r.Name != "FeeAtCeiling" {/'
drift go-no-refusal-stop        go  's/\t\tif !sizeCauses\[r\.Name\] \{\n\t\t\treturn k\.refused\(s, head, b, br, p, left, windowEnd, r\), nil\n\t\t\}\n//'
drift go-cut-divisor-101        go  's/big\.NewInt\(pc\)\), big\.NewInt\(100\)\)/big.NewInt(pc)), big.NewInt(101))/'
drift go-cut-base-uncut         go  's/Mul\(largest, big\.NewInt\(pc\)\)/Mul(plan.Repay, big.NewInt(pc))/'
drift go-cut-minimum-strict     go  's/if c\.Cmp\(p\.MinRepay\) >= 0 \{/if c.Cmp(p.MinRepay) > 0 {/'
drift go-cut-share-76           go  's/CutPercents: \[\]int64\{75, 70, 80\}/CutPercents: []int64{76, 70, 80}/'
drift go-no-fallback            go  's/if len\(cands\) == 0 \{/if false {/'
drift go-only-first-cut         go  's/for _, c := range cands \{/for _, c := range cands[:1] {/'
drift go-cuts-reversed          go  's/for _, c := range cands \{/for i := range cands {\n\t\tc := cands[len(cands)-1-i]/'
drift go-cut-sends-largest      go  's/return &sendPlan\{b, zero, c, nil, plan\.RestToWallet\}, nil/return &sendPlan{b, zero, largest, nil, plan.RestToWallet}, nil/'
drift go-cut-floor-first        go  's/new\(big\.Int\)\.Div\(new\(big\.Int\)\.Mul\(largest, big\.NewInt\(pc\)\), big\.NewInt\(100\)\)/new(big.Int).Mul(new(big.Int).Div(largest, big.NewInt(100)), big.NewInt(pc))/'
drift go-empty-is-a-cause       go  's/(\t\tif )!sizeCauses\[r\.Name\] \{/$1!sizeCauses[r.Name] \&\& r.Name != "" {/'
drift go-incooldown-is-a-cause  go  's/\{"Oversell": true, "SaleShort": true\}/{"Oversell": true, "SaleShort": true, "InCooldown": true}/'
drift go-cut-minimum-minus-1    go  's/if c\.Cmp\(p\.MinRepay\) >= 0 \{/if new(big.Int).Add(c, big.NewInt(1)).Cmp(p.MinRepay) >= 0 {/'
drift go-search-from-left       go  's/Set\(plan\.Repay\), new\(big\.Int\)/Set(left), new(big.Int)/'
drift go-largest-nil-ignored    go  's/if passAt\.Sign\(\) == 0 \{/if false {/'
drift go-max-tries-21           go  's/MaxSizeTries = 20/MaxSizeTries = 21/'
drift go-max-tries-19           go  's/MaxSizeTries = 20/MaxSizeTries = 19/'
drift go-resolution-strict      go  's/(Sub\(refusedAt, passAt\)\.Cmp\(p\.MinRepay\)) <= 0/$1 < 0/'
drift go-resolution-loose       go  's/(Sub\(refusedAt, passAt\)\.Cmp\(p\.MinRepay\)) <= 0/$1 <= 1000000/'
drift go-mid-rounds-up          go  's/Rsh\(new\(big\.Int\)\.Add\(refusedAt, passAt\), 1\)/Rsh(new(big.Int).Add(new(big.Int).Add(refusedAt, passAt), big.NewInt(1)), 1)/'
drift go-no-minimum-clamp       go  's/if mid\.Cmp\(p\.MinRepay\) < 0 \{/if false {/'
drift go-clamp-minus-1          go  's/mid\.Set\(p\.MinRepay\)/mid.Sub(p.MinRepay, big.NewInt(1))/'
drift go-search-from-pass-side  go  's/\t\t\tpassAt = mid\n\t\t\tcontinue/\t\t\trefusedAt = mid\n\t\t\tcontinue/'
drift go-search-minimum-minus-1 go  's/(\t\tmid := new\(big\.Int\)\.Rsh[^\n]*\n)/$1\t\tmid.Sub(mid, big.NewInt(1))\n/'
drift go-cut-loop-stops-on-refusal go 's/(\t\tlast = r\n)/$1\t\tif !sizeCauses[r.Name] {\n\t\t\treturn k.refused(s, head, b, br, p, left, windowEnd, r), nil\n\t\t}\n/'
drift go-search-goes-on-after-a-non-guard-revert go 's/(\t\tif )!sizeCauses\[r\.Name\] \{\n(\t\t\treturn k\.refused)/$1!sizeCauses[r.Name] \&\& (guardError(r.Name) || r.Empty) {\n$2/'
drift go-unknown-is-a-cause     go  's/\{"Oversell": true, "SaleShort": true\}/{"Oversell": true, "SaleShort": true, "unknown": true}/'
drift go-70pc-cut-only-stops    go  's/(\t\tlast = r\n)/$1\t\tif len(cands) > 1 \&\& c == cands[1] \&\& !sizeCauses[r.Name] {\n\t\t\treturn k.refused(s, head, b, br, p, left, windowEnd, r), nil\n\t\t}\n/'
drift go-first-step-only-stops  go  's/(\t\tif )!sizeCauses\[r\.Name\] \{\n(\t\t\treturn k\.refused)/$1!sizeCauses[r.Name] \&\& tries > 0 {\n$2/'
drift go-probe-below-a-pass-stops go 's/\t\t\tpassAt = mid\n\t\t\tcontinue\n/\t\t\tpassAt = mid\n\t\t\tif r2, err2 := k.chain.Simulate(ctx, b, zero, new(big.Int).Rsh(mid, 1)); err2 == nil \&\& !r2.OK \&\& !sizeCauses[r2.Name] {\n\t\t\t\treturn k.refused(s, head, b, br, p, left, windowEnd, r2), nil\n\t\t\t}\n\t\t\tcontinue\n/'
drift go-after-saleshort-a-non-cause-goes-on go 's/(\ttries, started := 0, time\.Now\(\)\n)/$1\tprev := sim.Name\n/; s/\t\tif !sizeCauses\[r\.Name\] \{\n(\t\t\treturn k\.refused\(s, head, b, br, p, left, windowEnd, r\), nil\n\t\t\}\n)(\t\trefusedAt, last = mid, r\n)/\t\tif !sizeCauses[r.Name] \&\& prev != "SaleShort" {\n$1\t\tprev = r.Name\n$2/'
drift go-two-non-cause-cuts-stop go 's/(\tfor _, c := range cands \{\n)/\todd := 0\n$1/; s/(\t\tlast = r\n)/$1\t\tif !sizeCauses[r.Name] {\n\t\t\todd++\n\t\t\tif odd == 2 {\n\t\t\t\treturn k.refused(s, head, b, br, p, left, windowEnd, r), nil\n\t\t\t}\n\t\t}\n/'
# Not in the table: a row cannot carry time or other loans, so this script does not see a drift in the wall-time budget of
# keeper.go (SearchBudget) or in the one-search-per-cycle order of Tick. Unit tests cover them (TestCutPath_timeBudget*,
# TestCycle_*) and each fails on its own drift.
# the forge mirror
drift sol-causes-widened        sol 's/refusal == TutelaGuard\.SaleShort\.selector;/refusal == TutelaGuard.SaleShort.selector || refusal == TutelaGuard.FeeAtCeiling.selector;/'
drift sol-cause-by-bytes        sol 's/refusal == TutelaGuard\.SaleShort\.selector;/refusal == TutelaGuard.SaleShort.selector || refusal == bytes4(keccak256("FeeAtCeiling(uint256,uint256)"));/'
drift sol-uncut-cause-ignored   sol 's/\s*if \(!_isSizeCause\(refusal\)\) return \(0, 0, tries\);//'
drift sol-no-refusal-stop       sol 's/\s*if \(!_isSizeCause\(why\)\) return \(0, 0, tries\);//'
drift sol-no-cut                sol 's/uint256 c = largest \* KEEPER_CUT_PERCENTS\[i\] \/ 100;/uint256 c = largest;/'
drift sol-first-cut-is-largest  sol 's/(uint256 c = largest \* KEEPER_CUT_PERCENTS\[i\] \/ 100;)/$1\n            if (i == 0) c = largest;/'
drift sol-cut-minimum-strict    sol 's/if \(c >= minRepay\)/if (c > minRepay)/'
drift sol-cut-share-76          sol 's/\[uint256\(75\), 70, 80\]/[uint256(76), 70, 80]/'
drift sol-no-fallback           sol 's/\s*if \(n == 0\) cands\[n\+\+\] = largest;//'
drift sol-sends-last-passing-cut sol 's/if \(passes\) return \(cands\[i\], largest, tries\);/if (passes) send = cands[i];/; s/return \(0, largest, tries\);/return (send, largest, tries);/'
drift sol-tries-largest-after-cuts sol 's/return \(0, largest, tries\);/(bool p2,) = tryAt(largest);\n        if (p2) return (largest, largest, tries);\n        return (0, largest, tries);/'
drift sol-cut-floor-first       sol 's/largest \* KEEPER_CUT_PERCENTS\[i\] \/ 100/largest \/ 100 * KEEPER_CUT_PERCENTS[i]/'
drift sol-repaybelowmin-cause   sol 's/refusal == TutelaGuard\.SaleShort\.selector;/refusal == TutelaGuard.SaleShort.selector || refusal == TutelaGuard.RepayBelowMinimum.selector;/'
drift sol-empty-is-a-cause      sol 's/refusal == TutelaGuard\.SaleShort\.selector;/refusal == TutelaGuard.SaleShort.selector || refusal == bytes4(0);/'
drift sol-cut-minimum-minus-1   sol 's/if \(c >= minRepay\)/if (c + 1 >= minRepay)/'
drift sol-first-call-at-uncut   sol 's/tryAt\(left\);/tryAt(uncut);/'
drift sol-search-from-left      sol 's/uint256 refusedAt = uncut;/uint256 refusedAt = left;/'
drift sol-max-tries-21          sol 's/MAX_SIZE_TRIES = 20/MAX_SIZE_TRIES = 21/'
drift sol-max-tries-19          sol 's/MAX_SIZE_TRIES = 20/MAX_SIZE_TRIES = 19/'
drift sol-resolution-strict     sol 's/refusedAt - largest <= minRepay/refusedAt - largest < minRepay/'
drift sol-resolution-loose      sol 's/refusedAt - largest <= minRepay/refusedAt - largest <= 1000000/'
drift sol-mid-rounds-up         sol 's/\(refusedAt \+ largest\) \/ 2/(refusedAt + largest + 1) \/ 2/'
drift sol-no-minimum-clamp      sol 's/if \(mid < minRepay\) mid = minRepay;//'
drift sol-clamp-minus-1         sol 's/if \(mid < minRepay\) mid = minRepay;/if (mid < minRepay) mid = minRepay - 1;/'
drift sol-search-minimum-minus-1 sol 's/(uint256 mid = \(refusedAt \+ largest\) \/ 2;)/$1 mid -= 1;/'
drift sol-pass-moves-refused    sol 's/largest = mid;\s*continue;/refusedAt = mid;\n                continue;/'
drift sol-halves-by-three-above-3e9 sol 's/uint256 refusedAt = uncut;/uint256 refusedAt = uncut > 3e9 ? uncut \/ 3 * 2 : uncut;/'
drift sol-cut-loop-stops-on-refusal sol 's/\(bool passes,\) = tryAt\(cands\[i\]\);/(bool passes, bytes4 cwhy) = tryAt(cands[i]);\n            if (!passes \&\& !_isSizeCause(cwhy)) return (0, largest, tries);/'
drift sol-70pc-cut-only-stops   sol 's/\(bool passes,\) = tryAt\(cands\[i\]\);/(bool passes, bytes4 cwhy) = tryAt(cands[i]);\n            if (i == 1 \&\& !passes \&\& !_isSizeCause(cwhy)) return (0, largest, tries);/'
drift sol-first-step-only-stops sol 's/if \(!_isSizeCause\(why\)\) return \(0, 0, tries\);/if (!_isSizeCause(why) \&\& t > 0) return (0, 0, tries);/'
drift sol-unknown-is-a-cause    sol 's/refusal == TutelaGuard\.SaleShort\.selector;/refusal == TutelaGuard.SaleShort.selector || refusal == bytes4(0xfeedbeef);/'
drift sol-probe-below-a-pass-stops sol 's/(largest = mid;)/$1\n                (bool p2, bytes4 w2) = tryAt(mid \/ 2);\n                if (!p2 \&\& !_isSizeCause(w2)) return (0, 0, tries);/'
drift sol-after-saleshort-a-non-cause-goes-on sol 's/(uint256 refusedAt = uncut;)/$1\n        bytes4 prev = refusal;/; s/if \(!_isSizeCause\(why\)\) return \(0, 0, tries\);/if (!_isSizeCause(why) \&\& prev != TutelaGuard.SaleShort.selector) return (0, 0, tries);\n            prev = why;/'
drift sol-two-non-cause-cuts-stop sol 's/uint256 n;\n/uint256 n;\n        uint256 odd;\n/; s/\(bool passes,\) = tryAt\(cands\[i\]\);/(bool passes, bytes4 cwhy) = tryAt(cands[i]);\n            if (!passes \&\& !_isSizeCause(cwhy) \&\& ++odd == 2) return (0, largest, tries);/'

exit "$fail"
