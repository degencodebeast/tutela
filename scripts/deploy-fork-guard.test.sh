#!/usr/bin/env bash
# Guard test for scripts/deploy-fork.sh: the port rule and the no-RPC-variable rule.
# Changing this file needs the builder's yes. No network: cast and forge are fakes on PATH that log the address they get.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/.." && pwd)"
tmp="$(mktemp -d)"
fail=0
trap 'rm -rf "$tmp"' EXIT
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }

mkdir -p "$tmp/scripts" "$tmp/fakebin" "$tmp/logs" "$tmp/out/GuardStub.sol" "$tmp/out/TutelaGuard.sol" "$tmp/config/abi" "$tmp/config/deployments"
cp "$repo/scripts/deploy-fork.sh" "$repo/scripts/fork-port.sh" "$tmp/scripts/"
# cast: web3_clientVersion answers anvil; anvil_nodeInfo answers unless NODEINFO_FAILS is set. Every call is logged.
cat > "$tmp/fakebin/cast" <<'FAKE'
#!/bin/sh
echo "cast $*" >> "$FAKE_LOG"
case "$*" in
  *anvil_nodeInfo*) [ -n "${NODEINFO_FAILS:-}" ] && exit 1; echo '{}' ;;
  *web3_clientVersion*) echo "${CLIENT_VERSION:-\"anvil/v1\"}" ;;
esac
FAKE
printf '#!/bin/sh\necho "forge $*" >> "$FAKE_LOG"\nexit 1\n' > "$tmp/fakebin/forge"
chmod +x "$tmp/fakebin/cast" "$tmp/fakebin/forge"
export FAKE_LOG="$tmp/calls.log"

run() { # value-or-UNSET -> sets rc, out, and log
  : > "$FAKE_LOG"
  if [ "$1" = UNSET ]; then
    out="$(cd "$tmp" && env -u FORK_PORT PATH="$tmp/fakebin:$PATH" ./scripts/deploy-fork.sh 2>&1)"; rc=$?
  else
    out="$(cd "$tmp" && FORK_PORT="$1" PATH="$tmp/fakebin:$PATH" ./scripts/deploy-fork.sh 2>&1)"; rc=$?
  fi
}

# unset means 8545 (Q44c: set but empty is refused, below); 8600 is accepted. The fake forge fails on purpose, after the checks pass.
run UNSET; if grep -q 'forge script.*127.0.0.1:8545' "$FAKE_LOG"; then ok "unset = 8545"; else bad "unset is not 8545"; fi
run 8600; if grep -q 'forge script.*127.0.0.1:8600' "$FAKE_LOG"; then ok "8600 accepted"; else bad "8600 not accepted"; fi
run 8699; if grep -q 'forge script.*127.0.0.1:8699' "$FAKE_LOG"; then ok "8699 accepted"; else bad "8699 not accepted"; fi

# Rejected values: exit 1, and no call at all (no cast, no forge).
reject() { # label value
  run "$2"
  if [ "$rc" = 1 ] && [ ! -s "$FAKE_LOG" ]; then ok "$1 rejected"; else bad "$1 not rejected (rc $rc, calls: $(wc -l < "$FAKE_LOG"))"; fi
}
reject "set but empty" ""
run ""; echo "$out" | grep -q "FORK_PORT is set but empty; unset it to use 8545" && ok "empty gives the clear message" || bad "empty message wrong: $out"
reject "08600" "08600"
reject "leading space" " 8600"
reject "trailing space" "8600 "
reject "8546" "8546"
reject "8700" "8700"
reject "plus sign" "+8600"
reject "hex" "0x2198"
reject "8600 with newline" $'8600\n'
reject "8545 with a host suffix" "8545@example.invalid"
rm -f /tmp/pwn
reject 'command substitution' 'a[$(touch /tmp/pwn)]'
[ -e /tmp/pwn ] && { bad "command substitution ran: /tmp/pwn exists"; rm -f /tmp/pwn; } || ok "no /tmp/pwn created"

# Anvil checks: the name alone is not enough, and a non-anvil name is refused.
: > "$FAKE_LOG"
out="$(cd "$tmp" && NODEINFO_FAILS=1 FORK_PORT=8600 PATH="$tmp/fakebin:$PATH" ./scripts/deploy-fork.sh 2>&1)"; rc=$?
if [ "$rc" = 1 ] && ! grep -q '^forge' "$FAKE_LOG"; then ok "anvil name without anvil_nodeInfo refused"; else bad "node with no anvil_nodeInfo accepted"; fi
: > "$FAKE_LOG"
out="$(cd "$tmp" && CLIENT_VERSION='"Geth/v1"' FORK_PORT=8600 PATH="$tmp/fakebin:$PATH" ./scripts/deploy-fork.sh 2>&1)"; rc=$?
if [ "$rc" = 1 ] && ! grep -q '^forge' "$FAKE_LOG"; then ok "non-anvil client refused"; else bad "non-anvil client accepted"; fi

# No RPC variable is read in the deploy script, and the host is a literal in it.
if grep -nE '\$\{?[A-Za-z_]*(RPC|rpc)[A-Za-z_]*(URL|Url|url)\b' "$repo/scripts/deploy-fork.sh" | grep -v 'FORK_RPC' >/dev/null; then bad "deploy-fork.sh reads an RPC variable"; else ok "deploy-fork.sh reads no RPC variable"; fi
if grep -q 'BASE_RPC_URL\|TUTELA_.*RPC_URL' "$repo/scripts/deploy-fork.sh" "$repo/scripts/fork-port.sh"; then bad "an RPC variable name appears"; else ok "no RPC variable name in the deploy path"; fi
if grep -q 'FORK_RPC="http://127.0.0.1:\${FORK_PORT}"' "$repo/scripts/deploy-fork.sh"; then ok "host 127.0.0.1 is a literal in deploy-fork.sh"; else bad "host literal missing"; fi
exit $fail
