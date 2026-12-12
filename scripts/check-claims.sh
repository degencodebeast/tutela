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
