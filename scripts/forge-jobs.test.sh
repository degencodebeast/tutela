#!/usr/bin/env bash
# Test: every shell script that runs the forge test command runs it with one thread (-j 1).
# After scripts/deploy-fork.sh the fork head is past the pinned block, so the reads are historical, and
# Anvil 1.7.1 deadlocks when forge sends uncached historical reads on 2 or more threads (foundry.toml
# threads = 1 does not stop it; only the command-line flag does). Every test here forks 127.0.0.1:8545.
# Optional argument: the folder to check (default: this repository). No fork, no network.
set -uo pipefail
root="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
run='forge[[:space:]]+test'
one_thread='(-j|--jobs)[[:space:]=]?1([^0-9]|$)'
fail=0 n=0
while IFS= read -r f; do
  while IFS= read -r hit; do
    line="${hit#*:}"
    case "${line#"${line%%[![:space:]]*}"}" in '#'*) continue ;; esac
    n=$((n + 1))
    if ! printf '%s\n' "$line" | grep -Eq "$one_thread"; then
      echo "FAIL: ${f#"$root"/}:${hit%%:*} runs forge tests without -j 1"; fail=1
    fi
  done < <(grep -nE "$run" "$f")
done < <(find "$root/scripts" "$root/.claude" -name '*.sh' ! -name forge-jobs.test.sh -type f 2>/dev/null)
[ "$n" -gt 0 ] || { echo "FAIL: no script runs forge tests (wrong folder?)"; exit 1; }
[ "$fail" = 0 ] && echo "ok: $n forge test command(s) in scripts run with -j 1"
exit $fail
