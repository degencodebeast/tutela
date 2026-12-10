#!/usr/bin/env bash
# Check a deployed guard against what was meant to be deployed: its code against the Foundry build (immutable byte
# ranges masked), then every value the constructor set, read through its getter: spoke, giver, taker, morpho, usdc,
# feeRecipient, owner, pendingOwner (must be zero), the pool and the slice cap of each of the 9 reserve ids, feeBps and
# minTip. The masked code check alone passes a wrong constructor value; the getter reads catch it.
#
# Usage: GUARD_RPC_URL=<node> scripts/check-guard.sh <guard address> <intended values JSON>
#   The intended values JSON: {"spoke","giver","taker","morpho","usdc","feeRecipient","owner": address,
#   "pools": [9 addresses], "sliceCaps": [9 whole numbers as strings], "feeBps", "minTip": whole numbers as strings}.
#   On the fork, scripts/check-deployed-code.sh calls this with scripts/fixtures/guard-intended-fork.json. For a mainnet
#   guard, the intended values are the ones the deploy script's dry run printed (docs/deploy-mainnet.md).
# The node address is read from GUARD_RPC_URL and never printed. Exit 0 only when the code and every value are equal.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "$#" -ne 2 ]; then
  echo "usage: GUARD_RPC_URL=<node> scripts/check-guard.sh <guard address> <intended values JSON>" >&2
  exit 2
fi
guard="$1" intended="$2"
if [ -z "${GUARD_RPC_URL:-}" ]; then
  echo "GUARD_RPC_URL is not set (the node to read the guard from)." >&2
  exit 2
fi
if ! [[ "$guard" =~ ^0x[0-9a-fA-F]{40}$ ]]; then
  echo "The guard address must be 0x and 40 hex digits." >&2
  exit 2
fi
if ! jq -e '(.pools | length == 9) and (.sliceCaps | length == 9)' "$intended" >/dev/null 2>&1; then
  echo "$intended must hold 9 pools and 9 slice caps." >&2
  exit 2
fi
ARTIFACT="out/TutelaGuard.sol/TutelaGuard.json"
read_call() { cast call --rpc-url "$GUARD_RPC_URL" "$guard" "$@"; }
lower() { tr '[:upper:]' '[:lower:]'; }

fail=0
# 1. Code: the deployed code with its immutable ranges zeroed equals the build.
deployed="$(cast code --rpc-url "$GUARD_RPC_URL" "$guard")"
deployed="${deployed#0x}"
built="$(jq -r '.deployedBytecode.object' "$ARTIFACT")"
built="${built#0x}"
if [ -z "$deployed" ]; then
  echo "No code at the guard address $guard." >&2
  exit 1
fi
# Every reference of one immutable must hold the same bytes: the getter reads only one of them, and the mask hides all.
split_refs=""
while read -r id start length; do
  [ -n "$id" ] || continue
  bytes="${deployed:$((start * 2)):$((length * 2))}"
  first="$(printf '%s\n' "$split_refs" | sed -n "s/^$id //p" | head -1)"
  if [ -z "$first" ]; then split_refs="$split_refs"$'\n'"$id $bytes"
  elif [ "$first" != "$bytes" ]; then echo "WRONG code: immutable $id holds different bytes at its references"; fail=1; fi
done < <(jq -r '.deployedBytecode.immutableReferences | to_entries[] | .key as $id | .value[] | "\($id) \(.start) \(.length)"' "$ARTIFACT")
while read -r start length; do
  [ -n "$start" ] || continue
  zeros="$(printf '%*s' $((length * 2)) '' | tr ' ' 0)"
  deployed="${deployed:0:$((start * 2))}${zeros}${deployed:$(((start + length) * 2))}"
done < <(jq -r '[.deployedBytecode.immutableReferences[][]] | .[] | "\(.start) \(.length)"' "$ARTIFACT")
# GUARD_STRIP_METADATA=1 is the fallback for a build made in another folder: its CBOR metadata tail (a hash of the build
# location) differs while every executable byte is equal. The tail length is the last 2 bytes of the code, plus those 2
# bytes. Both codes lose their tail after the mask; the values below are still read through the getters.
code_label="code equals the build (immutables masked)"
if [ "${GUARD_STRIP_METADATA:-}" = 1 ]; then
  strip_tail() { local c="$1" n; n=$(( 16#${c: -4} + 2 )); printf '%s' "${c:0:$((${#c} - n * 2))}"; }
  built="$(strip_tail "$built")"
  deployed="$(strip_tail "$deployed")"
  code_label="executable code equals the build (immutables masked, metadata tail stripped)"
fi
built_hash="$(printf '%s' "0x$built" | cast keccak)"
deployed_hash="$(printf '%s' "0x$deployed" | cast keccak)"
if [ "$built_hash" = "$deployed_hash" ]; then
  echo "ok    $code_label: $built_hash"
else
  echo "WRONG code: build $built_hash, deployed $deployed_hash (immutables masked)"
  fail=1
fi

# 2. Every constructor value through its getter.
check() { # name, got, want
  if [ "$(printf '%s' "$2" | lower)" = "$(printf '%s' "$3" | lower)" ]; then
    echo "ok    $1 = $2"
  else
    echo "WRONG $1 = $2, intended $3"
    fail=1
  fi
}
for name in spoke giver taker morpho usdc feeRecipient owner; do
  check "$name" "$(read_call "$name()(address)")" "$(jq -r ".$name" "$intended")"
done
check pendingOwner "$(read_call 'pendingOwner()(address)')" 0x0000000000000000000000000000000000000000
for r in 0 1 2 3 4 5 6 7 8; do
  check "pool($r)" "$(read_call 'pool(uint256)(address)' "$r")" "$(jq -r ".pools[$r]" "$intended")"
  check "sliceCap($r)" "$(read_call 'sliceCap(uint256)(uint256)' "$r" | cut -d' ' -f1)" "$(jq -r ".sliceCaps[$r]" "$intended")"
done
check feeBps "$(read_call 'feeBps()(uint256)' | cut -d' ' -f1)" "$(jq -r '.feeBps' "$intended")"
check minTip "$(read_call 'minTip()(uint256)' | cut -d' ' -f1)" "$(jq -r '.minTip' "$intended")"

if [ "$fail" != 0 ]; then
  echo "The guard at $guard differs from the intended values." >&2
  exit 1
fi
echo "The guard at $guard runs the build's code with every intended value."
