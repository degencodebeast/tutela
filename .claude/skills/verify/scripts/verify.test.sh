#!/usr/bin/env bash
# Test for verify.sh in a throwaway repository with fake fork scripts. No fork, no network.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
real_stop="$(cd "$here/../../../.." && pwd)/scripts/stop-fork.sh"
tmp="$(mktemp -d)"
fail=0
trap 'rm -rf "$tmp"' EXIT

ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }

new_repo() { # name, start-fork body
  r="$tmp/$1"; mkdir -p "$r/scripts" "$r/.worktrees" "$r/.claude/skills/verify/scripts"
  git -C "$r" init -q
  cp "$here/verify.sh" "$r/.claude/skills/verify/scripts/verify.sh"
  cp "$real_stop" "$r/scripts/stop-fork.sh"
  printf '#!/usr/bin/env bash\ncd "$(dirname "$0")/.."; mkdir -p logs\n%s\n' "$2" > "$r/scripts/start-fork.sh"
  for s in deploy-fork page-path; do printf '#!/usr/bin/env bash\nexit 0\n' > "$r/scripts/$s.sh"; done
  chmod +x "$r"/scripts/*.sh
  echo "$r"
}
alive() { kill -0 "$1" 2>/dev/null; }

# 1. A start that fails after it wrote its pid file leaves no process behind.
r="$(new_repo failstart 'sleep 400 >/dev/null 2>&1 & echo $! > logs/anvil.pid; exit 1')"
(cd "$r" && BASE_RPC_URL=x VERIFY_LOCK_TRIES=1 ./.claude/skills/verify/scripts/verify.sh >/dev/null 2>&1)
pid="$(cat "$r/logs/anvil.pid" 2>/dev/null || true)"
if [ -n "$pid" ] && alive "$pid"; then bad "failed start leaves the fork process"; kill "$pid"; else ok "failed start leaves no process"; fi

# 2. An interrupted start leaves no process behind.
r="$(new_repo termstart 'sleep 401 >/dev/null 2>&1 & echo $! > logs/anvil.pid; sleep 30')"
(cd "$r" && exec env BASE_RPC_URL=x VERIFY_LOCK_TRIES=1 ./.claude/skills/verify/scripts/verify.sh >/dev/null 2>&1) &
vpid=$!
sleep 3; kill -TERM "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null
sleep 1
pid="$(cat "$r/logs/anvil.pid" 2>/dev/null || true)"
if [ -n "$pid" ] && alive "$pid"; then bad "interrupted start leaves the fork process"; kill "$pid"; else ok "interrupted start leaves no process"; fi
[ -d "$r/.worktrees/HEAVY.lock" ] && bad "lock left after interrupt" || ok "lock removed after interrupt"

# 3. A fresh clone (no .worktrees folder) still gets the lock, fast.
r="$(new_repo fresh 'exit 1')"; rmdir "$r/.worktrees"
s=$SECONDS
out="$(cd "$r" && BASE_RPC_URL=x VERIFY_LOCK_TRIES=3 VERIFY_LOCK_SLEEP=1 ./.claude/skills/verify/scripts/verify.sh 2>&1)"
if echo "$out" | grep -q "heavy-job lock *green" && [ $((SECONDS - s)) -lt 20 ]; then ok "lock taken without a .worktrees folder"; else bad "lock not taken on a fresh clone"; fi

# 4. A busy lock fails after the last try with no extra sleep.
r="$(new_repo busy 'exit 1')"; mkdir "$r/.worktrees/HEAVY.lock"
s=$SECONDS
out="$(cd "$r" && BASE_RPC_URL=x VERIFY_LOCK_TRIES=1 VERIFY_LOCK_SLEEP=30 ./.claude/skills/verify/scripts/verify.sh 2>&1)"; rc=$?
if [ "$rc" -ne 0 ] && echo "$out" | grep -q "lock busy" && [ $((SECONDS - s)) -lt 20 ]; then ok "busy lock fails at once"; else bad "busy lock wait too long or wrong result"; fi
[ -d "$r/.worktrees/HEAVY.lock" ] && ok "foreign lock kept" || bad "foreign lock removed"

# 5. Lock that cannot be created and does not exist fails at once.
r="$(new_repo nolock 'exit 1')"; rmdir "$r/.worktrees"; touch "$r/.worktrees"
s=$SECONDS
out="$(cd "$r" && BASE_RPC_URL=x VERIFY_LOCK_TRIES=5 VERIFY_LOCK_SLEEP=1 ./.claude/skills/verify/scripts/verify.sh 2>&1)"; rc=$?
if [ "$rc" -ne 0 ] && [ $((SECONDS - s)) -lt 20 ]; then ok "uncreatable lock fails at once"; else bad "uncreatable lock waits"; fi

# 6. Evidence from an earlier run does not survive an early failure.
r="$(new_repo stale 'exit 1')"; mkdir -p "$r/logs/verify"; echo old > "$r/logs/verify/page-path.png"
(cd "$r" && env -u BASE_RPC_URL VERIFY_LOCK_TRIES=1 ./.claude/skills/verify/scripts/verify.sh >/dev/null 2>&1)
[ -e "$r/logs/verify/page-path.png" ] && bad "stale screenshot kept" || ok "stale screenshot removed"
exit $fail
