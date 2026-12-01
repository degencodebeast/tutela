#!/usr/bin/env bash
# Test for scan.sh: each dirty sample must be found, the clean sample must pass.
# Private names come from a temporary pattern file with a made-up name.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0
printf "PATTERN='zzmadeupname|zzotherfolder'\n" > "$tmp/patterns.sh"
export SCAN_PATTERN_FILE="$tmp/patterns.sh"

expect_hit() { # name, content
  d="$tmp/$1"; mkdir -p "$d"; printf '%s\n' "$2" > "$d/f.md"
  if "$here/scan.sh" "$d" >/dev/null 2>&1; then echo "FAIL: $1 not found"; fail=1; else echo "ok: $1 found"; fi
}
d="$tmp/clean"; mkdir -p "$d"
printf 'Fork at http://127.0.0.1:8545, set the RPC variable in your shell.\n' > "$d/f.md"
if "$here/scan.sh" "$d" >/dev/null 2>&1; then echo "ok: clean passes"; else echo "FAIL: clean flagged"; fail=1; fi

expect_hit key "key 0x$(printf 'ab%.0s' $(seq 1 32))"
expect_hit rpc "fork from https://base-mainnet.example.quik""node.pro/abc"
expect_hit rpc2 "url https://eth-mainnet.g.alch""emy.com/v2/abc"
expect_hit path "see /Us""ers/someone/work/x"
expect_hit private1 "the zzmadeupname folder"
expect_hit private2 "see zzotherfolder/notes"
expect_hit env "BASE_RPC_URL=""https://x.example"

expect_hit bare64 "key $(printf 'cd%.0s' $(seq 1 32))"
expect_hit wss "wss://eth-mainnet.g.alch""emy.com/v2/abc"
expect_hit coinbase "https://api.developer.coin""base.com/rpc/v1/base/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"
expect_hit tenderly "https://base.gateway.tender""ly.co/AbCdEfGhIjKlMnOpQrStUv123"
n="BASE_RPC_UR"
expect_hit jsonenv "\"${n}L\": \"https://x.example/k\""
expect_hit envspace "BASE_RPC_UR""L= https://x.example"
expect_hit tilde "open ~""/work/notes"
expect_hit privtmp "saved in /pri""vate/tmp/x"
if "$here/scan.sh" "$tmp/no-such-folder" >/dev/null 2>&1; then echo "FAIL: missing folder passes"; fail=1; else echo "ok: missing folder fails"; fi
expect_hit capital "the ZZMadeUpName folder"
d="$tmp/lockfile"; mkdir -p "$d"
printf '    "resolved": "https://registry.npmjs.org/@next/swc-darwin-arm64/-/swc-darwin-arm64-16.4.6.tgz",\n' > "$d/package-lock.json"
printf '\turl = https://github.com/OpenZeppelin/openzeppelin-contracts\n' > "$d/.gitmodules"
if "$here/scan.sh" "$d" >/dev/null 2>&1; then echo "ok: lockfile and gitmodules URLs pass"; else echo "FAIL: lockfile or gitmodules flagged"; fail=1; fi
d="$tmp/mixed"; mkdir -p "$d"
tok="AbCdEfGhIj""KlMnOp1234"
printf 'see https://registry.npmjs.org/x/-/x-1.tgz and https://rpc.example.org/v2/%s\n' "$tok" > "$d/f.md"
if "$here/scan.sh" "$d" >/dev/null 2>&1; then echo "FAIL: token URL beside an allowed URL passes"; fail=1; else echo "ok: token URL beside an allowed URL found"; fi
out="$("$here/scan.sh" "$tmp/key" 2>&1)"
if echo "$out" | grep -q "HIT pattern #[0-9]"; then echo "ok: hit lines show the pattern number"; else echo "FAIL: hit lines lack the pattern number"; fail=1; fi
if echo "$out" | grep -q "0x\[0-9a-fA-F\]"; then echo "FAIL: hit lines show pattern text"; fail=1; fi
d="$tmp/query"; mkdir -p "$d"
tok2="AbCdEfGhIj""KlMnOpQr12"
printf 'https://github.com/x/y?u=https://rpc.example/%s\n' "$tok2" > "$d/f.md"
if "$here/scan.sh" "$d" >/dev/null 2>&1; then echo "FAIL: token in an allowed URL query passes"; fail=1; else echo "ok: token in an allowed URL query found"; fi
if SCAN_PATTERN_FILE="$tmp/missing.sh" "$here/scan.sh" "$d" >/dev/null 2>&1; then echo "FAIL: missing pattern file passes"; fail=1; else echo "ok: missing pattern file fails"; fi
exit $fail
