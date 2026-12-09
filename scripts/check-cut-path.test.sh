#!/usr/bin/env bash
# Test for scripts/check-cut-path.sh: its argument checks, which run before any fork or network call. A fake anvil,
# cast and forge on PATH fail the test if the script reaches one of them.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
script="$here/check-cut-path.sh"
fail=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }

fake="$(mktemp -d)"
trap 'rm -rf "$fake"' EXIT
for tool in anvil cast forge; do
  printf '#!/bin/sh\necho "reached %s" >&2\nexit 99\n' "$tool" > "$fake/$tool"
  chmod +x "$fake/$tool"
done

run() { # expected-code description env-and-args...
  local want="$1" what="$2"
  shift 2
  local out code
  out="$(env PATH="$fake:$PATH" "$@" 2>&1)"
  code=$?
  if [ "$code" -eq "$want" ] && ! grep -q "^reached" <<<"$out"; then
    ok "$what (exit $code)"
  else
    bad "$what: exit $code, output: $out"
  fi
}

run 2 "an unknown stock is refused" FORK_PORT=8600 "$script" MSFTc NOPEc
run 2 "a lower-case stock name is refused" FORK_PORT=8600 "$script" msftc
run 2 "the USDC reserve is not a stock" FORK_PORT=8600 "$script" USDC
run 2 "a missing FORK_PORT is refused" FORK_PORT= "$script" MSFTc
run 2 "a FORK_PORT that is not a number is refused" FORK_PORT=86a0 "$script"
run 2 "an unknown stock is refused inside the fork too" FORK_PORT=8600 "$script" --inside TSLAc XYZc

if grep -qE 'https?://[^1]' "$script" || grep -qiE 'PRIVATE_KEY|mnemonic|keystore|--broadcast' "$script"; then
  bad "the script names a remote node, a key or a broadcast"
else
  ok "the script names only the local fork, reads no key and sends nothing"
fi

exit "$fail"
