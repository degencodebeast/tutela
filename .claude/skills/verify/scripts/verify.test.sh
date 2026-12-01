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

# 7. A fork this run did not start is refused and left alone.
r="$(new_repo foreign 'echo "Something already answers" >&2; exit 1')"
sleep 400 >/dev/null 2>&1 &
fpid=$!; echo "$fpid" > "$r/logs-pid.tmp"; mkdir -p "$r/logs"; mv "$r/logs-pid.tmp" "$r/logs/anvil.pid"
fakebin="$tmp/fakebin"; mkdir -p "$fakebin"; printf '#!/bin/sh\necho 1\n' > "$fakebin/cast"; chmod +x "$fakebin/cast"
out="$(cd "$r" && PATH="$fakebin:$PATH" BASE_RPC_URL=x VERIFY_LOCK_TRIES=1 ./.claude/skills/verify/scripts/verify.sh 2>&1)"; rc=$?
if [ "$rc" -ne 0 ] && alive "$fpid"; then ok "foreign fork refused and left running"; else bad "foreign fork killed or run passed"; fi
kill "$fpid" 2>/dev/null

# 8. A signal before the start writes its pid file leaves no later fork.
r="$(new_repo earlysig 'sleep 2; touch logs/spawned')"
(cd "$r" && exec env BASE_RPC_URL=x VERIFY_LOCK_TRIES=1 ./.claude/skills/verify/scripts/verify.sh >/dev/null 2>&1) &
vpid=$!
sleep 1; kill -TERM "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null
sleep 4
[ -e "$r/logs/spawned" ] && bad "start went on after the signal" || ok "start stopped by the signal"

# 9. A second signal during cleanup leaves no lock.
r="$(new_repo twosig 'echo $$ > logs/anvil.pid; exit 0')"
printf '#!/usr/bin/env bash\nsleep 30\n' > "$r/scripts/deploy-fork.sh"
printf '#!/usr/bin/env bash\nsleep 3\nrm -f "$(dirname "$0")/../logs/anvil.pid"\n' > "$r/scripts/stop-fork.sh"
(cd "$r" && exec env BASE_RPC_URL=x VERIFY_LOCK_TRIES=1 ./.claude/skills/verify/scripts/verify.sh >/dev/null 2>&1) &
vpid=$!
sleep 2; kill -TERM "$vpid" 2>/dev/null; sleep 1; kill -TERM "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null
sleep 3
[ -d "$r/.worktrees/HEAVY.lock" ] && bad "lock left after two signals" || ok "lock removed after two signals"

# 10. A signal during the page step stops the whole step: its server, its foreground child, nothing left.
page_stub='#!/usr/bin/env bash
cd "$(dirname "$0")/.."
bash -c '"'"'echo $$ > logs/srv.pid; exec sleep 501'"'"' &
bash -c '"'"'echo $$ > logs/fg.pid; exec sleep 502'"'"'
'
for sig in TERM INT; do
  r="$(new_repo "sig$sig" 'echo $$ > logs/anvil.pid; exit 0')"
  printf '%s' "$page_stub" > "$r/scripts/page-path.sh"
  # A background job starts with INT ignored; restore the default so the test can send INT.
  (cd "$r" && exec env BASE_RPC_URL=x VERIFY_LOCK_TRIES=1 python3 -c 'import signal,os; signal.signal(signal.SIGINT, signal.SIG_DFL); os.execv("./.claude/skills/verify/scripts/verify.sh", ["verify.sh"])' >/dev/null 2>&1) &
  vpid=$!
  sleep 3; kill -"$sig" "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null; rc=$?
  sleep 1
  left=0
  for f in srv fg; do pid="$(cat "$r/logs/$f.pid" 2>/dev/null || true)"; if [ -n "$pid" ] && alive "$pid"; then left=$((left+1)); kill "$pid" 2>/dev/null; fi; done
  want=143; [ "$sig" = INT ] && want=130
  [ "$left" = 0 ] && ok "$sig leaves no page-step process" || bad "$sig left $left page-step process(es)"
  [ "$rc" = "$want" ] && ok "$sig exit code $want" || bad "$sig exit code $rc, wanted $want"
  [ -d "$r/.worktrees/HEAVY.lock" ] && bad "lock left after $sig" || ok "lock removed after $sig"
done

# 11. A normal run goes through every step to PASS.
r="$(new_repo full 'echo $$ > logs/anvil.pid; exit 0')"
printf '#!/usr/bin/env bash\ncd "$(dirname "$0")/.."\necho "Staged loan: x"; echo "  2 passed"; echo png > logs/walking-path.png\n' > "$r/scripts/page-path.sh"
cp "$here/scan.sh" "$r/.claude/skills/verify/scripts/"
printf "PATTERN='zzmadeupname'\n" > "$r/pattern.sh"
out="$(cd "$r" && SCAN_PATTERN_FILE="$r/pattern.sh" BASE_RPC_URL=x VERIFY_LOCK_TRIES=1 ./.claude/skills/verify/scripts/verify.sh 2>&1)"; rc=$?
if [ "$rc" = 0 ] && echo "$out" | grep -q "verify: PASS" && [ -s "$r/logs/verify/page-path.png" ]; then ok "full run passes with evidence"; else bad "full run did not pass (rc $rc)"; fi
exit $fail
