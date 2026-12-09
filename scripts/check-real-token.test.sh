#!/usr/bin/env bash
# Test for scripts/check-real-token.sh: its argument checks. No network: cast is a fake on PATH that logs every call, and
# each bad input must be refused (exit 2) before any cast call.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
fail=0
trap 'rm -rf "$tmp"' EXIT
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
mkdir -p "$tmp/scripts" "$tmp/fakebin"
cp "$here/check-real-token.sh" "$tmp/scripts/"
printf '#!/bin/sh\necho "cast $*" >> "$FAKE_LOG"\nexit 1\n' > "$tmp/fakebin/cast"
chmod +x "$tmp/fakebin/cast"
export FAKE_LOG="$tmp/calls.log"
A=0x00000000000000000000000000000000000000aa

refused() { # name, env setting, args...
  local name="$1" rpc="$2"; shift 2
  : > "$FAKE_LOG"
  out="$(cd "$tmp" && env ${rpc:+GUARD_RPC_URL=$rpc} PATH="$tmp/fakebin:$PATH" ./scripts/check-real-token.sh "$@" 2>&1)"; rc=$?
  if [ "$rc" = 2 ] && [ ! -s "$FAKE_LOG" ]; then ok "$name refused before any call"; else bad "$name: rc $rc, calls $(wc -l < "$FAKE_LOG")"; fi
}
refused "no borrower" http://node.invalid
refused "no node" "" "$A"
refused "a short address" http://node.invalid 0x1234
refused "a second bad address" http://node.invalid "$A" "0x$(printf 'g%.0s' $(seq 40))"
refused "an address with a tail" http://node.invalid "${A}00"
out="$(cd "$tmp" && GUARD_RPC_URL=http://node.invalid PATH="$tmp/fakebin:$PATH" ./scripts/check-real-token.sh 0x1234 2>&1)"
echo "$out" | grep -q node.invalid && bad "the node address was printed" || ok "the node address is not printed"
grep -nE 'privateKey|PRIVATE_KEY|mnemonic|keystore|--private-key|cast send|eth_sendRawTransaction|eth_sendTransaction' "$here/check-real-token.sh" \
  && bad "the script can send or reads a key" || ok "no send and no key read"
grep -q 'eth_simulateV1' "$here/check-real-token.sh" && ok "reads by eth_simulateV1" || bad "no eth_simulateV1"
exit $fail
