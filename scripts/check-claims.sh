#!/usr/bin/env bash
# Check the README's headline claims against their sources. Prints PASS, FAIL or SKIP per claim, then a total.
# Exit 0 when no claim fails; a claim skipped on purpose (NO_NETWORK=1) is not a failure.
#
# Offline checks need no key and no network: the web dependencies (cd web && npm ci) and jq.
# Network checks read Base mainnet, read only, through scripts/public-rpc.sh (BASE_RPC_URL when set, else the free public
# Base node; the address is never printed). Set NO_NETWORK=1 to skip them.
set -uo pipefail
cd "$(dirname "$0")/.."
. scripts/public-rpc.sh

pass=0
fail=0
skip=0
result() {
  local verdict="$1" claim="$2"
  printf '%-4s  %s\n' "$verdict" "$claim"
  case "$verdict" in
    PASS) pass=$((pass + 1)) ;;
    FAIL) fail=$((fail + 1)) ;;
    SKIP) skip=$((skip + 1)) ;;
  esac
}
check() {
  local claim="$1"
  shift
  if "$@" >/dev/null 2>&1; then result PASS "$claim"; else result FAIL "$claim"; fi
}

readme="README.md"

# Offline.

vitest_file() { (cd web && npx --no-install vitest run "$1"); }
check "The mainnet rescue table equals docs/loan-test-proof.json (web/lib/loanTestProof.test.ts)" vitest_file lib/loanTestProof.test.ts
check "The 2026-11-20 case figures equal web/lib/realCase.ts (web/lib/realCase.test.ts)" vitest_file lib/realCase.test.ts

guard_address() {
  local guard
  guard="$(jq -er '.guard' config/deployments/mainnet.json)" || return 1
  grep -Fq "Verified mainnet guard: [\`$guard\`](https://basescan.org/address/$guard#code)" "$readme" &&
    grep -Fq "| Guard contract | [\`$guard\`](https://basescan.org/address/$guard#code) |" "$readme"
}
check "The README guard address equals config/deployments/mainnet.json" guard_address

# A health factor wad cut to two decimals, as the pages show it (web/lib/demoFigures.ts).
hf_figure() { jq -er --arg k "$1" '.sources[] | .raw[$k]? // empty | tonumber / 1e16 | floor / 100 | tostring' docs/demo/runs.json | head -1; }
fork_comparison() {
  local without with
  without="$(hf_figure noGuardHfAfterSecondFall)" || return 1
  with="$(hf_figure guardHfAfterSecondFall)" || return 1
  [ "$without" = "0.93" ] && [ "$with" = "1.06" ] &&
    grep -Fq "| Without Tutela | $without | Liquidated |" "$readme" &&
    grep -Fq "| With Tutela | $with | Still open |" "$readme" &&
    grep -Fq "| Without the guard | $without | Liquidated |" docs/technical-checks.md &&
    grep -Fq "| With the guard | $with | Not liquidated |" docs/technical-checks.md
}
check "The fork comparison 0.93 against 1.06 equals docs/demo/runs.json and docs/technical-checks.md" fork_comparison

replay_counts() {
  grep -Fq "**Could have acted, 31 of 47.**" "$readme" && grep -Fq "**Could not help, 16 of 47.**" "$readme" &&
    grep -Fq "the guard could have acted in 31 of 47 past liquidations" gitbook/limits-and-risks.md &&
    grep -Fq "In 16 it could not" gitbook/limits-and-risks.md
}
check "The replay counts 31 and 16 of 47 equal gitbook/limits-and-risks.md (replay estimate)" replay_counts

# The replay figures, computed from the per-liquidation data and compared with the numbers the README states.
replay_csv="docs/data/liquidation-replay.csv"
# The rows of a class filter ("all", "could act" or "could not"), one line each, header left out.
replay_rows() { awk -F, -v f="$1" 'NR > 1 && (f == "all" || (f == "could act") == ($10 == "could act"))' "$replay_csv"; }
median() { sort -g | awk '{ v[NR] = $1 } END { if (NR == 0) exit 1; print (NR % 2 ? v[(NR + 1) / 2] : (v[NR / 2] + v[NR / 2 + 1]) / 2) }'; }
round() { awk -v x="$1" 'BEGIN { printf "%d", x + 0.5 }'; }
# The first number a README pattern captures (sed -E with one group).
readme_number() { sed -nE "s/.*$1.*/\\1/p" "$readme" | head -1; }

replay_row_count() {
  local stated
  stated="$(readme_number 'were liquidated ([0-9]+) times')"
  [ -n "$stated" ] && [ "$(replay_rows all | wc -l | tr -d ' ')" = "$stated" ] && ! grep -q "0x" "$replay_csv"
}
check "The replay data has one row per liquidation the README counts, and no address or hash ($replay_csv)" replay_row_count

replay_median_bonus() {
  local stated computed
  stated="$(readme_number 'a median of about ([0-9]+)% of the debt as a bonus')"
  computed="$(replay_rows all | awk -F, '{ print $5 / $4 * 100 }' | median)" || return 1
  [ -n "$stated" ] && [ "$(round "$computed")" = "$stated" ]
}
check "The median liquidation bonus in the README is the one computed from $replay_csv (replay estimate)" replay_median_bonus

replay_class_counts() {
  local acted not_helped
  acted="$(readme_number '\*\*Could have acted, ([0-9]+) of [0-9]+\.\*\*')"
  not_helped="$(readme_number '\*\*Could not help, ([0-9]+) of [0-9]+\.\*\*')"
  [ -n "$acted" ] && [ -n "$not_helped" ] &&
    [ "$(replay_rows 'could act' | wc -l | tr -d ' ')" = "$acted" ] &&
    [ "$(replay_rows 'could not' | wc -l | tr -d ' ')" = "$not_helped" ]
}
check "The could-act and could-not counts in the README are the ones in $replay_csv (replay estimate)" replay_class_counts

replay_median_cost() {
  local stated_cost stated_bonus cost bonus
  stated_cost="$(readme_number 'cost was a median of about ([0-9]+)% of debt')"
  stated_bonus="$(readme_number 'against a median of about ([0-9]+)% of debt lost')"
  cost="$(replay_rows 'could act' | awk -F, '{ print $7 / $4 * 100 }' | median)" || return 1
  bonus="$(replay_rows 'could act' | awk -F, '{ print $5 / $4 * 100 }' | median)" || return 1
  [ -n "$stated_cost" ] && [ -n "$stated_bonus" ] &&
    [ "$(round "$cost")" = "$stated_cost" ] && [ "$(round "$bonus")" = "$stated_bonus" ]
}
check "The median guard cost against the median bonus on the could-act rows in the README are the ones computed from $replay_csv (replay estimate)" replay_median_cost

# The summary figures have no per-liquidation data here: the README must state the ones docs/data/README.md gives.
summary_figures() {
  local data="docs/data/README.md" usdc_n usdc_median hours_n hours borrowers
  usdc_n="$(readme_number 'In ([0-9]+) of the [0-9]+, the borrower.s wallet held under \$1 of USDC')"
  usdc_median="$(readme_number 'held under \$1 of USDC at the block before the liquidation\. The median was \$([0-9.]+)\.')"
  hours_n="$(readme_number 'For those ([0-9]+), the median time under 1\.10')"
  hours="$(readme_number 'the median time under 1\.10 before the liquidation was about ([0-9]+) hours')"
  borrowers="$(readme_number 'liquidated [0-9]+ times, across ([0-9]+) borrowers')"
  [ -n "$usdc_n" ] && [ -n "$usdc_median" ] && [ -n "$hours_n" ] && [ -n "$hours" ] && [ -n "$borrowers" ] &&
    grep -Fq "in $usdc_n of the 47, the borrower's wallet held under \$1 of USDC at the block before the liquidation, and the median was \$$usdc_median." "$data" &&
    grep -Fq "for those $hours_n the median time under 1.10 before the liquidation was about $hours hours" "$data" &&
    grep -Fq "the 47 liquidations hit $borrowers borrowers" "$data"
}
check "The borrower, wallet USDC and time-under-1.10 figures in the README equal docs/data/README.md (summary figures)" summary_figures

check "The docs pages pass their checks (scripts/gitbook-docs.test.sh)" scripts/gitbook-docs.test.sh

# Network.

if [ "${NO_NETWORK:-}" = 1 ]; then
  result SKIP "network: 47 liquidations and 40 borrowers, 2026-09-25..2026-11-20 (scripts/count-liquidations.sh)"
  result SKIP "network: the guard has code on Base mainnet"
else
  count_line="$(scripts/count-liquidations.sh 2>&1)"
  count_ok=$?
  if [ "$count_ok" -eq 0 ] && [ "$count_line" = "47 LiquidationCall events, 40 borrowers, 2026-09-25..2026-11-20" ]; then
    result PASS "network: 47 liquidations and 40 borrowers, 2026-09-25..2026-11-20 (scripts/count-liquidations.sh)"
  else
    result FAIL "network: 47 liquidations and 40 borrowers, 2026-09-25..2026-11-20 (scripts/count-liquidations.sh: $count_line)"
  fi

  guard_has_code() {
    local work guard status
    work="$(mktemp -d)"
    guard="$(jq -er '.guard' config/deployments/mainnet.json)" || return 1
    jq -nc --arg g "$guard" '{jsonrpc:"2.0",id:1,method:"eth_getCode",params:[$g,"latest"]}' >"$work/body"
    status="$(rpc_call "$work/body" "$work/out")"
    [ "$status" = 200 ] && jq -e '(.result | type == "string") and (.result | length > 2)' "$work/out"
    local ok=$?
    rm -rf "$work"
    return $ok
  }
  check "network: the guard has code on Base mainnet (eth_getCode)" guard_has_code
fi

echo "$pass PASS, $fail FAIL, $skip SKIP"
[ "$fail" -eq 0 ]
