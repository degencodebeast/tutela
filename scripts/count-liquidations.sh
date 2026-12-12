#!/usr/bin/env bash
# Re-count the liquidations behind the README's headline numbers, from Base mainnet logs. Read only.
#
# Method:
# - eth_getLogs on the Aave Coinbase Stocks spoke 0x17905Db0e4A3514467539956c084180616AE7B8D for its LiquidationCall
#   event, topic0 0x2a1f12d996f530f89d8038aa293f9fde81cac44b6dfd6225e3358d09b78a4a37 =
#   keccak256("LiquidationCall(uint256,uint256,address,address,bool,uint256,uint256,(int256,int256,uint256),uint256,uint256,uint256)"),
#   the signature backend/internal/loan/liquidation.go decodes. Indexed: collateral reserve (topic 1), debt reserve
#   (topic 2), borrower (topic 3).
# - Blocks 51,478,830 (the spoke's deploy) to 61,764,831 (the last block read on 2026-11-24), in ranges of 10,000 blocks.
# - Counts the events and the distinct borrowers (topic 3), and gives the UTC dates of the first and the last event's
#   block (eth_getBlockByNumber).
#
# Prints one summary line, for example "47 LiquidationCall events, 40 borrowers, 2026-09-25..2026-11-20". It never
# prints a transaction hash or an address of any event.
#
# Node: BASE_RPC_URL when set, else the free public Base node (scripts/public-rpc.sh); the address is never printed.
# One request at a time with a short pause. On HTTP 413 or 429, or an answer that says the range is too large, the range
# is halved and the count goes on. On HTTP 403 it stops with an error and does not retry.
#
# Exit 0 when the count is 47 events and 40 borrowers, else exit 1.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/public-rpc.sh

SPOKE="0x17905Db0e4A3514467539956c084180616AE7B8D"
TOPIC0="0x2a1f12d996f530f89d8038aa293f9fde81cac44b6dfd6225e3358d09b78a4a37"
FROM_BLOCK=51478830
TO_BLOCK=61764831
STEP=10000
PAUSE=0.2
WANT_EVENTS=47
WANT_BORROWERS=40

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
: >"$work/blocks"
: >"$work/borrowers"

fail() {
  echo "count-liquidations: $*" >&2
  exit 1
}

# The answer says the block range is too large (the wording differs between nodes).
range_too_large() {
  jq -e '.error and ((.error.message // "") | test("range|too large|too many|exceed|limit"; "i"))' "$1" >/dev/null 2>&1
}

step=$STEP
from=$FROM_BLOCK
while [ "$from" -le "$TO_BLOCK" ]; do
  to=$((from + step - 1))
  [ "$to" -le "$TO_BLOCK" ] || to=$TO_BLOCK
  jq -nc --arg a "$SPOKE" --arg t "$TOPIC0" --arg f "$(printf '0x%x' "$from")" --arg e "$(printf '0x%x' "$to")" \
    '{jsonrpc:"2.0",id:1,method:"eth_getLogs",params:[{address:$a,topics:[$t],fromBlock:$f,toBlock:$e}]}' >"$work/body"
  status="$(rpc_call "$work/body" "$work/out")"
  sleep "$PAUSE"
  case "$status" in
    403) fail "the node refused the request (HTTP 403); stopped, no retry" ;;
    413 | 429) halve=1 ;;
    200)
      if jq -e '.result | type == "array"' "$work/out" >/dev/null 2>&1; then
        halve=0
      elif range_too_large "$work/out"; then
        halve=1
      else
        fail "eth_getLogs failed for blocks $from to $to: $(jq -r '.error.message // "no result"' "$work/out" 2>/dev/null | head -c 200)"
      fi
      ;;
    *) fail "eth_getLogs for blocks $from to $to: HTTP $status" ;;
  esac
  if [ "$halve" = 1 ]; then
    [ "$step" -gt 1 ] || fail "the node refuses even a one-block range at block $from"
    step=$((step / 2))
    continue
  fi
  jq -r '.result[] | .blockNumber' "$work/out" >>"$work/blocks"
  jq -r '.result[] | .topics[3] | ascii_downcase' "$work/out" >>"$work/borrowers"
  from=$((to + 1))
  if [ "$step" -lt "$STEP" ]; then step=$((step * 2)); [ "$step" -le "$STEP" ] || step=$STEP; fi
done

events="$(wc -l <"$work/blocks" | tr -d ' ')"
borrowers="$(sort -u "$work/borrowers" | wc -l | tr -d ' ')"

# The UTC date of a block, from its timestamp.
block_date() {
  jq -nc --arg b "$1" '{jsonrpc:"2.0",id:1,method:"eth_getBlockByNumber",params:[$b,false]}' >"$work/body"
  local status
  status="$(rpc_call "$work/body" "$work/out")"
  sleep "$PAUSE"
  [ "$status" = 200 ] || fail "eth_getBlockByNumber: HTTP $status"
  jq -er '.result.timestamp | ltrimstr("0x") | ascii_downcase | explode
    | reduce .[] as $c (0; . * 16 + (if $c >= 97 then $c - 87 else $c - 48 end)) | todate | .[0:10]' "$work/out" ||
    fail "eth_getBlockByNumber gave no timestamp"
}

range="none"
if [ "$events" -gt 0 ]; then
  first="$(sort -u "$work/blocks" | while read -r b; do printf '%d %s\n' "$b" "$b"; done | sort -n | head -1 | cut -d' ' -f2)"
  last="$(sort -u "$work/blocks" | while read -r b; do printf '%d %s\n' "$b" "$b"; done | sort -n | tail -1 | cut -d' ' -f2)"
  range="$(block_date "$first")..$(block_date "$last")"
fi

echo "$events LiquidationCall events, $borrowers borrowers, $range"
if [ "$events" -ne "$WANT_EVENTS" ] || [ "$borrowers" -ne "$WANT_BORROWERS" ]; then
  echo "count-liquidations: expected $WANT_EVENTS events and $WANT_BORROWERS borrowers, got $events and $borrowers" >&2
  exit 1
fi
