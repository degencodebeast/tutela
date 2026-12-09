#!/usr/bin/env bash
# Read-only check of the built guard with the real stock token, on a node that runs it (Base mainnet), by eth_simulateV1:
# nothing is sent or signed. One simulation per borrower, three blocks:
#   1. a test deployer deploys the Foundry build (real pools, a test fee recipient and owner, high caps); the borrower
#      approves the Giver and the Taker (spoke.setUserPositionManager) and gives the guard a Taker allowance of 1 NVDAc;
#   2. a rule written into the guard's storage (slot 21; a real borrower's setup signature cannot be made), then
#      protect(borrower, false, 5 USDC) from a separate caller, with reads around it;
#   3. the no-site guard-off call approveWithdraw(spoke, 5, guard, 0) from the borrower, then protect again.
# Pass for a borrower: every call of blocks 1 and 2 succeeds, the USDC debt falls by 5 USDC (within Aave's 2-unit
# rounding), the protect moves NVDAc
# (transfer logs), the guard holds no USDC and no NVDAc after, PolicyRegistry isAuthorized(5, guard) is true, and in
# block 3 the allowance reads 0 and protect reverts RepayBelowMinimum(0, 5000000).
#
# Usage: GUARD_RPC_URL=<Base node> scripts/check-real-token.sh <borrower>...
#   Each borrower: a plain wallet (no code) with NVDAc collateral and at least 5 USDC of debt. Run forge build first.
# The node address is read from GUARD_RPC_URL and never printed. Results: logs/real-token-<borrower>.json. Exit 0 only
# when every borrower passes.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "$#" -lt 1 ] || [ -z "${GUARD_RPC_URL:-}" ]; then
  echo "usage: GUARD_RPC_URL=<Base node> scripts/check-real-token.sh <borrower>..." >&2
  exit 2
fi
for B in "$@"; do
  if ! [[ "$B" =~ ^0x[0-9a-fA-F]{40}$ ]]; then echo "not an address: $B" >&2; exit 2; fi
done
R="$GUARD_RPC_URL"
SPOKE=0x17905Db0e4A3514467539956c084180616AE7B8D
GIVER=0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08
TAKER=0x8481204E528735aF2F3391AD98f36E757A56D695
MORPHO=0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb
USDC=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913
NVDAC=0xb20000000000000000000078ee7ce2fE4908108C
REGISTRY=0x8453000000000000000000000000000000000002
DEPLOYER=0x00000000000000000000000000000000d0d0d0d0
CALLER=0x00000000000000000000000000000000c0c0c0c0
POOLS="[0xF5FCB9CDAFcE67d50AfEf298F88E709d2B946BA6,0x532e0F46d1e528507FC9454d5847C231f23bDDf6,0x16c70F04C3080a127486Cdf5a4C33c066bBF47C3,0xd072410fa13D242e1d53721Bcf7AF02e3455DC96,0x2740C0faAb738F6e346e545fDE02aEF9B1A01ee7,0xF668e21993f0ACd7ab00BB1cFbAeD0df28A3C8EC,0x7A33000372f3F028f074182CCb9d16cBEEfBF920,0x0000000000000000000000000000000000000000,0x880dB7Dda4407D99508574E680d067D1164B3cFE]"
CAPS="[1000000000000,1000000000000,1000000000000,1000000000000,1000000000000,1000000000000,1000000000000,0,1000000000000]"
ARTIFACT="out/TutelaGuard.sol/TutelaGuard.json"
REPAY=5000000
mkdir -p logs

guard="$(cast compute-address "$DEPLOYER" --nonce 0 | awk '{print $NF}')"
args="$(cast abi-encode 'c(address,address,address,address,address[9],uint256[9],address,address)' \
  "$SPOKE" "$GIVER" "$TAKER" "$MORPHO" "$POOLS" "$CAPS" 0x000000000000000000000000000000000000bEEF 0x000000000000000000000000000000000000cAFE)"
deploy="$(jq -r '.bytecode.object' "$ARTIFACT")${args#0x}"
echo "runtime code keccak of the build: $(jq -r '.deployedBytecode.object' "$ARTIFACT" | cast keccak)"
echo "guard in the simulation: $guard; latest block $(cast block-number --rpc-url "$R")"

word() { printf '%s' "$1" | cut -c3- | cut -c$(( $2 * 64 + 1 ))-$(( $2 * 64 + 64 )); }
dec() { cast to-dec "0x$1"; }
transfer_topic="$(cast keccak 'Transfer(address,address,uint256)')"
below_min="$(cast calldata 'RepayBelowMinimum(uint256,uint256)' 0 "$REPAY")"

fail=0
for B in "$@"; do
  base="$(cast index address "$B" 21)"
  slot() { cast to-uint256 "$(echo "$(cast to-dec "$base") + $1" | BC_LINE_LENGTH=0 bc)"; }
  rule="$(jq -n --arg s0 "$(slot 0)" --arg s1 "$(slot 1)" --arg s2 "$(slot 2)" --arg s3 "$(slot 3)" \
    --arg v0 "$(cast to-uint256 10000000000000000000)" --arg v1 "$(cast to-uint256 20000000000000000000)" \
    --arg v2 "$(cast to-uint256 5)" --arg v3 "$(cast to-uint256 1)" '{($s0):$v0,($s1):$v1,($s2):$v2,($s3):$v3}')"
  c() { jq -n --arg f "$1" --arg t "$2" --arg d "$3" '{from:$f,data:$d,gas:"0x1c9c380"} + (if $t == "" then {} else {to:$t} end)'; }
  b1="$(jq -n --argjson calls "[$(c "$DEPLOYER" "" "$deploy"),
      $(c "$B" "$SPOKE" "$(cast calldata 'setUserPositionManager(address,bool)' "$GIVER" true)"),
      $(c "$B" "$SPOKE" "$(cast calldata 'setUserPositionManager(address,bool)' "$TAKER" true)"),
      $(c "$B" "$TAKER" "$(cast calldata 'approveWithdraw(address,uint256,address,uint256)' "$SPOKE" 5 "$guard" 100000000)")]" \
    --arg d "$DEPLOYER" --arg k "$CALLER" --arg b "$B" \
    '{blockOverrides:{baseFeePerGas:"0x0"},stateOverrides:{($d):{balance:"0xde0b6b3a7640000"},($k):{balance:"0xde0b6b3a7640000"},($b):{balance:"0xde0b6b3a7640000"}},calls:$calls}')"
  debt="$(cast calldata 'getUserTotalDebt(uint256,address)' 7 "$B")"
  b2="$(jq -n --argjson rule "$rule" --arg g "$guard" --argjson calls "[$(c "$B" "$SPOKE" "$debt"),
      $(c "$CALLER" "$guard" "$(cast calldata 'protect(address,bool,uint256)' "$B" false "$REPAY")"),
      $(c "$B" "$SPOKE" "$debt"),
      $(c "$CALLER" "$USDC" "$(cast calldata 'balanceOf(address)' "$guard")"),
      $(c "$CALLER" "$NVDAC" "$(cast calldata 'balanceOf(address)' "$guard")"),
      $(c "$CALLER" "$REGISTRY" "$(cast calldata 'isAuthorized(uint64,address)' 5 "$guard")")]" \
    '{blockOverrides:{baseFeePerGas:"0x0"},stateOverrides:{($g):{stateDiff:$rule}},calls:$calls}')"
  b3="$(jq -n --argjson calls "[$(c "$B" "$TAKER" "$(cast calldata 'approveWithdraw(address,uint256,address,uint256)' "$SPOKE" 5 "$guard" 0)"),
      $(c "$CALLER" "$TAKER" "$(cast calldata 'withdrawAllowance(address,uint256,address,address)' "$SPOKE" 5 "$B" "$guard")"),
      $(c "$CALLER" "$guard" "$(cast calldata 'protect(address,bool,uint256)' "$B" false "$REPAY")")]" \
    '{blockOverrides:{baseFeePerGas:"0x0"},calls:$calls}')"
  params="$(jq -n --argjson b1 "$b1" --argjson b2 "$b2" --argjson b3 "$b3" '[{blockStateCalls:[$b1,$b2,$b3],validation:false,traceTransfers:true},"latest"]')"
  out="logs/real-token-$B.json"
  cast rpc --rpc-url "$R" --raw eth_simulateV1 "$params" > "$out"

  ok=1
  st() { jq -r ".[$1].calls[$2].status" "$out"; }
  rd() { jq -r ".[$1].calls[$2].returnData" "$out"; }
  for i in 0 1 2 3; do [ "$(st 0 $i)" = 0x1 ] || { echo "  block 1 call $i failed"; ok=0; }; done
  for i in 0 1 2 3 4 5; do [ "$(st 1 $i)" = 0x1 ] || { echo "  block 2 call $i failed: $(jq -c ".[1].calls[$i].error" "$out")"; ok=0; }; done
  before="$(dec "$(word "$(rd 1 0)" 0)")" after="$(dec "$(word "$(rd 1 2)" 0)")"
  moved="$(jq -r --arg t "$transfer_topic" --arg n "$(printf '%s' "$NVDAC" | tr '[:upper:]' '[:lower:]')" \
    '[.[1].calls[1].logs[] | select(.topics[0] == $t and .address == $n)] | length' "$out")"
  g_usdc="$(dec "$(word "$(rd 1 3)" 0)")" g_nvdac="$(dec "$(word "$(rd 1 4)" 0)")" auth="$(dec "$(word "$(rd 1 5)" 0)")"
  left="$(dec "$(word "$(rd 2 1)" 0)")" off="$(jq -r '.[2].calls[2].error.data // ""' "$out")"
  # Aave burns whole drawn shares on a repay and reads debt rounded up, so the debt may fall by up to 2 units less
  # (FORK_FACTS.md, A loan under 1: the repay rounding).
  fell=$((before - after))
  [ "$fell" -le "$REPAY" ] && [ "$fell" -ge $((REPAY - 2)) ] || { echo "  debt fell by $fell, not $REPAY (within 2 units)"; ok=0; }
  [ "$moved" -ge 1 ] || { echo "  no NVDAc transfer log"; ok=0; }
  [ "$g_usdc" = 0 ] && [ "$g_nvdac" = 0 ] || { echo "  guard holds USDC $g_usdc, NVDAc $g_nvdac"; ok=0; }
  [ "$auth" = 1 ] || { echo "  PolicyRegistry does not authorize the guard"; ok=0; }
  [ "$(st 2 0)" = 0x1 ] && [ "$left" = 0 ] && [ "$(st 2 2)" = 0x0 ] && [ "$off" = "$below_min" ] \
    || { echo "  guard off: allowance $left, protect status $(st 2 2), error $off"; ok=0; }
  echo "borrower $B: debt $before -> $after, NVDAc transfer logs $moved, guard after USDC $g_usdc NVDAc $g_nvdac, policy 5 authorizes the guard $auth, after guard off: allowance $left and protect refused $([ "$off" = "$below_min" ] && echo RepayBelowMinimum || echo "$off")"
  if [ "$ok" = 1 ]; then echo "  PASS"; else echo "  FAIL"; fail=1; fi
done
exit $fail
