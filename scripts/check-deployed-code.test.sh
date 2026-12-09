#!/usr/bin/env bash
# Test for scripts/check-deployed-code.sh: the deployed guard code must equal the Foundry build, with the immutable
# values masked. No network: cast is a fake on PATH that answers the code of the guard from a file.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/.." && pwd)"
tmp="$(mktemp -d)"
fail=0
trap 'rm -rf "$tmp"' EXIT
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }

mkdir -p "$tmp/scripts" "$tmp/fakebin" "$tmp/out/TutelaGuard.sol" "$tmp/config/deployments"
cp "$here/check-deployed-code.sh" "$here/fork-port.sh" "$tmp/scripts/"
# The getter check (scripts/check-guard.sh, tested in check-guard.test.sh) is a stub here: it logs its call and exits STUB_RC.
cat > "$tmp/scripts/check-guard.sh" <<'STUB'
#!/bin/sh
echo "check-guard $* rpc=$GUARD_RPC_URL" >> "$FAKE_LOG"
exit "${STUB_RC:-0}"
STUB
chmod +x "$tmp/scripts/check-guard.sh"
# The build: 12 bytes of code, one immutable of 4 bytes at offset 4 (the build holds zeros there), then a 2-byte tail.
printf '{"deployedBytecode":{"object":"0xaabbccdd00000000eeff1122","immutableReferences":{"7":[{"start":4,"length":4}]}}}\n' \
  > "$tmp/out/TutelaGuard.sol/TutelaGuard.json"
printf '{"guard":"0x00000000000000000000000000000000000000aa","deployBlock":1}\n' > "$tmp/config/deployments/fork.json"
cat > "$tmp/fakebin/cast" <<'FAKE'
#!/bin/sh
echo "cast $*" >> "$FAKE_LOG"
case "$*" in
  *web3_clientVersion*) echo '"anvil/v1"' ;;
  *anvil_nodeInfo*) echo '{}' ;;
  *keccak*) shasum -a 256 | cut -d" " -f1 ;;
  *code*) cat "$FAKE_CODE" ;;
esac
FAKE
chmod +x "$tmp/fakebin/cast"
export FAKE_LOG="$tmp/calls.log"
export FAKE_CODE="$tmp/code.txt"

run() { out="$(cd "$tmp" && STUB_RC="${STUB_RC:-0}" FORK_PORT=8600 PATH="$tmp/fakebin:$PATH" ./scripts/check-deployed-code.sh 2>&1)"; rc=$?; }

# The chain code has real immutable values (11223344) where the build has zeros: equal after the mask.
echo 0xaabbccdd11223344eeff1122 > "$FAKE_CODE"; run
[ "$rc" = 0 ] && echo "$out" | grep -q 'equal' && ok "immutable values are masked" || bad "same code with other immutables refused (rc $rc): $out"
grep -q 'check-guard 0x00000000000000000000000000000000000000aa scripts/fixtures/guard-intended-fork.json rpc=http://127.0.0.1:8600' "$FAKE_LOG" \
  && ok "the getter check runs on the fork guard with the fork's intended values" || bad "getter check not called as expected: $(grep check-guard "$FAKE_LOG")"
# Equal code but a wrong constructor value (the getter check fails) fails.
STUB_RC=1 run
[ "$rc" = 1 ] && ok "a wrong constructor value fails although the masked code is equal" || bad "a getter failure passed (rc $rc)"
# One changed byte outside the immutable fails.
echo 0xaabbccdd11223344eeff1123 > "$FAKE_CODE"; run
[ "$rc" = 1 ] && ok "a changed byte outside the immutables fails" || bad "a changed byte passed (rc $rc)"
# Other length fails.
echo 0xaabbccdd11223344eeff11 > "$FAKE_CODE"; run
[ "$rc" = 1 ] && ok "a shorter code fails" || bad "a shorter code passed (rc $rc)"
# No code at the address fails.
echo 0x > "$FAKE_CODE"; run
[ "$rc" = 1 ] && ok "no code fails" || bad "no code passed (rc $rc)"
# A bad port is refused before any call.
: > "$FAKE_LOG"
out="$(cd "$tmp" && FORK_PORT=8700 PATH="$tmp/fakebin:$PATH" ./scripts/check-deployed-code.sh 2>&1)"; rc=$?
[ "$rc" = 1 ] && [ ! -s "$FAKE_LOG" ] && ok "bad port refused with no call" || bad "bad port not refused (rc $rc)"
# The host is written in the script and no RPC variable is read.
grep -q 'http://127.0.0.1:\${FORK_PORT}' "$here/check-deployed-code.sh" && ok "host literal" || bad "host literal missing"
grep -q 'BASE_RPC_URL\|TUTELA_.*RPC_URL' "$here/check-deployed-code.sh" && bad "an RPC variable name appears" || ok "no RPC variable"
exit $fail
