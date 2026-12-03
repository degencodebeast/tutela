#!/usr/bin/env bash
# Test: scripts/qid-scan.sh refuses a question id and lets the fixed-point format, a quarter name and a hex hash through.
# The ids in this file are built at run time (id letter, digits), so this file passes its own scan.
# It also runs the commit hook's two checks (staged added lines, commit message) in a scratch repository.
set -uo pipefail
q() { printf 'Q%s' "$1"; }   # q 67c prints the id
here="$(cd "$(dirname "$0")" && pwd)"
scan="$here/qid-scan.sh"
fail=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
refused() { printf '%s\n' "$2" | "$scan" >/dev/null 2>&1 && bad "$1 was allowed" || ok "$1 is refused"; }
allowed() { printf '%s\n' "$2" | "$scan" >/dev/null 2>&1 && ok "$1 is allowed" || bad "$1 was refused"; }
refused "a three-part id" "set but empty is refused ($(q 67c))"
refused "a two-digit id" "see $(q 44) for the rule"
refused "an id with a dash" "// $(q 59)-1: a held stock"
refused "the allowed format next to an id" "sqrt price in $(q 96) and $(q 28)"
allowed "the fixed-point format" "Moves the pool to sqrtPriceX96 (token1 per token0, $(q 96))"
allowed "a quarter name" "the $(q 4) 2026 plan"
allowed "a hex hash" "commit 9ce136ab5f0cq3f7e2d1c0a98b7d6e5f4a3b2c1d and 0x7679D40aA37eB000AAbAED470DB7ba59334Fd594"
allowed "plain text" "Questions are answered in words."
allowed "three digits" "$(q 123) is not an id"
# Scratch repository: the hook's two checks, as the commit-msg and pre-commit hooks run them.
t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
git -C "$t" init -q; git -C "$t" config user.email t@example.invalid; git -C "$t" config user.name t
printf 'a\n' > "$t/f.txt"; git -C "$t" add f.txt
git -C "$t" diff --cached -U0 | grep '^+' | "$scan" >/dev/null 2>&1 && ok "staged clean text passes" || bad "staged clean text refused"
printf '// %s\n' "$(q 67c)" >> "$t/f.txt"; git -C "$t" add f.txt
git -C "$t" diff --cached -U0 | grep '^+' | "$scan" >/dev/null 2>&1 && bad "a staged id was allowed" || ok "a staged id is refused"
printf 'Fix the gate (%s)\n' "$(q 43)" > "$t/msg.txt"
"$scan" < "$t/msg.txt" >/dev/null 2>&1 && bad "a commit message id was allowed" || ok "a commit message with an id is refused"
exit $fail
