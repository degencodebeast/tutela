#!/usr/bin/env bash
# Test for scripts/check-guard.sh: the code check with the immutables masked, then every constructor value through its
# getter. No network: cast is a fake on PATH that answers the code and each getter from files.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
fail=0
trap 'rm -rf "$tmp"' EXIT
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }

mkdir -p "$tmp/scripts/fixtures" "$tmp/fakebin" "$tmp/out/TutelaGuard.sol" "$tmp/answers"
cp "$here/check-guard.sh" "$tmp/scripts/"
cp "$here/fixtures/guard-intended-fork.json" "$tmp/intended.json"
printf '{"deployedBytecode":{"object":"0xaabbccdd00000000eeff1122","immutableReferences":{"7":[{"start":4,"length":4}]}}}\n' \
  > "$tmp/out/TutelaGuard.sol/TutelaGuard.json"
cat > "$tmp/fakebin/cast" <<'FAKE'
#!/bin/sh
echo "cast $*" >> "$FAKE_LOG"
case "$1" in
  keccak) shasum -a 256 | cut -d" " -f1 ;;
  code) cat "$FAKE_DIR/code" ;;
  call) # cast call --rpc-url URL GUARD SIG [ARG]: the answer file is named after the signature and the argument.
    key="$(printf '%s' "$5" | cut -d'(' -f1)${6:+_$6}"
    cat "$FAKE_DIR/answers/$key" ;;
esac
FAKE
chmod +x "$tmp/fakebin/cast"
export FAKE_LOG="$tmp/calls.log" FAKE_DIR="$tmp"

# The chain answers exactly the intended values (cast prints uint256 with a "[1e11]" tail, which is cut).
answer_intended() {
  rm -f "$tmp/answers/"*
  for n in spoke giver taker morpho usdc feeRecipient owner; do jq -r ".$n" "$tmp/intended.json" > "$tmp/answers/$n"; done
  echo 0x0000000000000000000000000000000000000000 > "$tmp/answers/pendingOwner"
  for r in 0 1 2 3 4 5 6 7 8; do
    jq -r ".pools[$r]" "$tmp/intended.json" | tr '[:upper:]' '[:lower:]' > "$tmp/answers/pool_$r"
    echo "$(jq -r ".sliceCaps[$r]" "$tmp/intended.json") [1e11]" > "$tmp/answers/sliceCap_$r"
  done
  echo 10 > "$tmp/answers/feeBps"
  echo "100000 [1e5]" > "$tmp/answers/minTip"
  echo 0xaabbccdd11223344eeff1122 > "$tmp/code"
}
GUARD=0x00000000000000000000000000000000000000aa
run() { out="$(cd "$tmp" && GUARD_RPC_URL=http://node.invalid PATH="$tmp/fakebin:$PATH" ./scripts/check-guard.sh "$@" 2>&1)"; rc=$?; }

answer_intended; run "$GUARD" intended.json
[ "$rc" = 0 ] && echo "$out" | grep -q 'every intended value' && ok "intended values pass (addresses compared without case)" || bad "intended values refused (rc $rc): $out"
echo "$out" | grep -q 'node.invalid' && bad "the node address was printed" || ok "the node address is not printed"
[ "$(echo "$out" | grep -c "^ok ")" = 29 ] && ok "29 checks: code, 7 addresses, pendingOwner, 9 pools, 9 caps, fee, tip" || bad "check count $(echo "$out" | grep -c '^ok '): $out"

# Each wrong constructor or storage value fails on its own, with the code still equal under the mask.
for case in "feeRecipient:0x00000000000000000000000000000000000000bb" "spoke:0x00000000000000000000000000000000000000bb" \
  "giver:0x00000000000000000000000000000000000000bb" "taker:0x00000000000000000000000000000000000000bb" \
  "morpho:0x00000000000000000000000000000000000000bb" "usdc:0x00000000000000000000000000000000000000bb" \
  "owner:0x00000000000000000000000000000000000000bb" "pendingOwner:0x00000000000000000000000000000000000000bb" \
  "pool_5:0x00000000000000000000000000000000000000bb" "sliceCap_4:160766000000" "feeBps:9" "minTip:100001"; do
  answer_intended; echo "${case#*:}" > "$tmp/answers/${case%%:*}"; run "$GUARD" intended.json
  [ "$rc" = 1 ] && echo "$out" | grep -q "^WRONG" && ok "wrong ${case%%:*} fails" || bad "wrong ${case%%:*} passed (rc $rc)"
done
# A changed byte outside the immutables fails.
answer_intended; echo 0xaabbccdd11223344eeff1123 > "$tmp/code"; run "$GUARD" intended.json
[ "$rc" = 1 ] && echo "$out" | grep -q '^WRONG code' && ok "changed code fails" || bad "changed code passed (rc $rc)"
# No code fails.
answer_intended; echo 0x > "$tmp/code"; run "$GUARD" intended.json
[ "$rc" = 1 ] && ok "no code fails" || bad "no code passed (rc $rc)"
# One immutable with two references: the getter reads one; the other must hold the same bytes.
cp "$tmp/out/TutelaGuard.sol/TutelaGuard.json" "$tmp/one-ref.json"
printf '{"deployedBytecode":{"object":"0xaabbccdd00000000eeff112200000000","immutableReferences":{"7":[{"start":4,"length":4},{"start":12,"length":4}]}}}\n' \
  > "$tmp/out/TutelaGuard.sol/TutelaGuard.json"
answer_intended; echo 0xaabbccdd11223344eeff112211223344 > "$tmp/code"; run "$GUARD" intended.json
[ "$rc" = 0 ] && ok "two equal references of one immutable pass" || bad "two equal references refused (rc $rc): $out"
answer_intended; echo 0xaabbccdd11223344eeff112255667788 > "$tmp/code"; run "$GUARD" intended.json
[ "$rc" = 1 ] && echo "$out" | grep -q '^WRONG code' && ok "a second reference with other bytes fails" || bad "a second reference with other bytes passed (rc $rc)"
cp "$tmp/one-ref.json" "$tmp/out/TutelaGuard.sol/TutelaGuard.json"
# Metadata tail: a build in another folder differs only in the CBOR tail (last 2 bytes = its length 3, so 5 bytes).
printf '{"deployedBytecode":{"object":"0xaabbccdd00000000eeffa1a2a30003","immutableReferences":{"7":[{"start":4,"length":4}]}}}\n' \
  > "$tmp/out/TutelaGuard.sol/TutelaGuard.json"
runs() { out="$(cd "$tmp" && GUARD_STRIP_METADATA=1 GUARD_RPC_URL=http://node.invalid PATH="$tmp/fakebin:$PATH" ./scripts/check-guard.sh "$@" 2>&1)"; rc=$?; }
answer_intended; echo 0xaabbccdd11223344eeffb1b2b30003 > "$tmp/code"; run "$GUARD" intended.json
[ "$rc" = 1 ] && echo "$out" | grep -q '^WRONG code' && ok "a different tail fails without the strip flag" || bad "a different tail passed without the flag (rc $rc)"
runs "$GUARD" intended.json
[ "$rc" = 0 ] && echo "$out" | grep -q 'metadata tail stripped' && ok "a different tail passes with the strip flag" || bad "a different tail refused with the flag (rc $rc): $out"
answer_intended; echo 0xaabbccdd11223344eefeb1b2b30003 > "$tmp/code"; runs "$GUARD" intended.json
[ "$rc" = 1 ] && echo "$out" | grep -q '^WRONG code' && ok "a changed executable byte fails with the strip flag" || bad "a changed code byte passed with the flag (rc $rc)"
cp "$tmp/one-ref.json" "$tmp/out/TutelaGuard.sol/TutelaGuard.json"
# Bad input is refused before any chain read.
answer_intended; : > "$FAKE_LOG"
run 0x1234 intended.json; r1=$rc
jq '.pools |= .[0:8]' "$tmp/intended.json" > "$tmp/short.json"; run "$GUARD" short.json; r2=$rc
out="$(cd "$tmp" && PATH="$tmp/fakebin:$PATH" env -u GUARD_RPC_URL ./scripts/check-guard.sh "$GUARD" intended.json 2>&1)"; r3=$?
[ "$r1" = 2 ] && [ "$r2" = 2 ] && [ "$r3" = 2 ] && [ ! -s "$FAKE_LOG" ] && ok "bad address, 8 pools and no node refused with no read" \
  || bad "bad input not refused ($r1 $r2 $r3, calls: $(wc -l < "$FAKE_LOG"))"
exit $fail
