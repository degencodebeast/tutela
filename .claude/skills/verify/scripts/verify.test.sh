#!/usr/bin/env bash
# Test for verify.sh in a throwaway repository with fake fork scripts. No fork, no network.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
real_stop="$repo/scripts/stop-fork.sh"
export HEAVY_MEM_FREE_PCT=0   # the memory guard has its own test below
export FORK_PORT=8688         # a spare port: another job may hold 8545
tmp="$(mktemp -d)"
fail=0
trap 'rm -rf "$tmp"' EXIT

ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }

new_repo() { # name, start-fork body
  r="$tmp/$1"; mkdir -p "$r/scripts" "$r/.claude/skills/verify/scripts"
  git -C "$r" init -q
  cp "$here/verify.sh" "$r/.claude/skills/verify/scripts/verify.sh"
  cp "$real_stop" "$r/scripts/stop-fork.sh"
  cp "$repo/scripts/fork-port.sh" "$repo/scripts/mem-floor.sh" "$r/scripts/"
  printf '#!/usr/bin/env bash\ncd "$(dirname "$0")/.."; mkdir -p logs\n%s\n' "$2" > "$r/scripts/start-fork.sh"
  for s in deploy-fork page-path; do printf '#!/usr/bin/env bash\nexit 0\n' > "$r/scripts/$s.sh"; done
  chmod +x "$r"/scripts/*.sh
  echo "$r"
}
alive() { kill -0 "$1" 2>/dev/null; }

# 1. A start that fails after it wrote its pid file leaves no process behind.
r="$(new_repo failstart 'sleep 400 >/dev/null 2>&1 & echo $! > logs/anvil.pid; exit 1')"
(cd "$r" && BASE_RPC_URL=x ./.claude/skills/verify/scripts/verify.sh >/dev/null 2>&1)
pid="$(cat "$r/logs/anvil.pid" 2>/dev/null || true)"
if [ -n "$pid" ] && alive "$pid"; then bad "failed start leaves the fork process"; kill "$pid"; else ok "failed start leaves no process"; fi

# 2. An interrupted start leaves no process behind.
r="$(new_repo termstart 'sleep 401 >/dev/null 2>&1 & echo $! > logs/anvil.pid; sleep 30')"
(cd "$r" && exec env BASE_RPC_URL=x ./.claude/skills/verify/scripts/verify.sh >/dev/null 2>&1) &
vpid=$!
sleep 3; kill -TERM "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null
sleep 1
pid="$(cat "$r/logs/anvil.pid" 2>/dev/null || true)"
if [ -n "$pid" ] && alive "$pid"; then bad "interrupted start leaves the fork process"; kill "$pid"; else ok "interrupted start leaves no process"; fi

# 6. Evidence from an earlier run does not survive an early failure.
r="$(new_repo stale 'exit 1')"; mkdir -p "$r/logs/verify"; echo old > "$r/logs/verify/page-path.png"
(cd "$r" && env -u BASE_RPC_URL ./.claude/skills/verify/scripts/verify.sh >/dev/null 2>&1)
[ -e "$r/logs/verify/page-path.png" ] && bad "stale screenshot kept" || ok "stale screenshot removed"

# 7. A fork this run did not start is refused and left alone.
r="$(new_repo foreign 'echo "Something already answers" >&2; exit 1')"
sleep 400 >/dev/null 2>&1 &
fpid=$!; echo "$fpid" > "$r/logs-pid.tmp"; mkdir -p "$r/logs"; mv "$r/logs-pid.tmp" "$r/logs/anvil.pid"
out="$(cd "$r" && BASE_RPC_URL=x ./.claude/skills/verify/scripts/verify.sh 2>&1)"; rc=$?
if [ "$rc" -ne 0 ] && alive "$fpid"; then ok "foreign fork refused and left running"; else bad "foreign fork killed or run passed"; fi
kill "$fpid" 2>/dev/null

# 8. A signal before the start writes its pid file leaves no later fork.
r="$(new_repo earlysig 'sleep 2; touch logs/spawned')"
(cd "$r" && exec env BASE_RPC_URL=x ./.claude/skills/verify/scripts/verify.sh >/dev/null 2>&1) &
vpid=$!
sleep 1; kill -TERM "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null
sleep 4
[ -e "$r/logs/spawned" ] && bad "start went on after the signal" || ok "start stopped by the signal"

# 9. A second signal during cleanup leaves no lock.
r="$(new_repo twosig 'echo $$ > logs/anvil.pid; exit 0')"
printf '#!/usr/bin/env bash\nsleep 30\n' > "$r/scripts/deploy-fork.sh"
printf '#!/usr/bin/env bash\nsleep 3\nrm -f "$(dirname "$0")/../logs/anvil.pid"\n' > "$r/scripts/stop-fork.sh"
(cd "$r" && exec env BASE_RPC_URL=x ./.claude/skills/verify/scripts/verify.sh >/dev/null 2>&1) &
vpid=$!
sleep 2; kill -TERM "$vpid" 2>/dev/null; sleep 1; kill -TERM "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null
sleep 3
[ -e "$r/logs/anvil.pid" ] && bad "teardown cut short by the second signal" || ok "teardown finished after two signals"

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
  (cd "$r" && exec env BASE_RPC_URL=x python3 -c 'import signal,os; signal.signal(signal.SIGINT, signal.SIG_DFL); os.execv("./.claude/skills/verify/scripts/verify.sh", ["verify.sh"])' >/dev/null 2>&1) &
  vpid=$!
  sleep 3; kill -"$sig" "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null; rc=$?
  sleep 1
  left=0
  for f in srv fg; do pid="$(cat "$r/logs/$f.pid" 2>/dev/null || true)"; if [ -n "$pid" ] && alive "$pid"; then left=$((left+1)); kill "$pid" 2>/dev/null; fi; done
  want=143; [ "$sig" = INT ] && want=130
  [ "$left" = 0 ] && ok "$sig leaves no page-step process" || bad "$sig left $left page-step process(es)"
  [ "$rc" = "$want" ] && ok "$sig exit code $want" || bad "$sig exit code $rc, wanted $want"
  done

# 11. A normal run goes through every step to PASS, including the region step with a US visitor on the same build.
mkdir -p "$tmp/fakenpx"
cat > "$tmp/fakenpx/npx" <<'FAKE'
#!/bin/sh
# Stands in for Playwright: records the environment it got and what it was asked to run.
echo "START_ONLY=$TUTELA_START_ONLY COUNTRY=$TUTELA_DEV_COUNTRY ARGS=$*" >> "$(pwd)/../logs/npx.calls"
mkdir -p ../logs; echo png > ../logs/region-page.png; echo png > ../logs/terms-page.png
echo "${FAKE_NPX_LINE:-  5 passed (1s)}"
FAKE
chmod +x "$tmp/fakenpx/npx"
# verify.sh also parses the gap history file with `cd backend && go test ...`: the stand-in repo gets an empty backend/ and a go that passes.
printf '#!/bin/sh\nexit 0\n' > "$tmp/fakenpx/go"; chmod +x "$tmp/fakenpx/go"
page_ok='#!/usr/bin/env bash
cd "$(dirname "$0")/.."
echo "Staged loan: x"; echo "  2 passed"; echo png > logs/walking-path.png
mkdir -p web/.next; echo id > web/.next/BUILD_ID
'
r="$(new_repo full 'echo $$ > logs/anvil.pid; exit 0')"
printf '%s' "$page_ok" > "$r/scripts/page-path.sh"; mkdir -p "$r/backend"
cp "$here/scan.sh" "$r/.claude/skills/verify/scripts/"
printf "PATTERN='zzmadeupname'\n" > "$r/pattern.sh"
out="$(cd "$r" && PATH="$tmp/fakenpx:$PATH" SCAN_PATTERN_FILE="$r/pattern.sh" BASE_RPC_URL=x ./.claude/skills/verify/scripts/verify.sh 2>&1)"; rc=$?
if [ "$rc" = 0 ] && echo "$out" | grep -q "verify: PASS" && [ -s "$r/logs/verify/page-path.png" ]; then ok "full run passes with evidence"; else bad "full run did not pass (rc $rc)"; fi
if [ -s "$r/logs/verify/region-page.png" ] && [ -s "$r/logs/verify/terms-page.png" ]; then ok "region and Terms screenshots kept in the evidence folder"; else bad "region evidence missing"; fi
if grep -q "START_ONLY=1 COUNTRY=US ARGS=playwright test e2e/site-block.spec.ts" "$r/logs/npx.calls"; then ok "region step runs site-block with a US visitor and no second build"; else bad "region step call wrong: $(cat "$r/logs/npx.calls" 2>/dev/null)"; fi

# 11b. A skipped US case, or a page path with no build, turns the run red.
r="$(new_repo skipped 'echo $$ > logs/anvil.pid; exit 0')"
printf '%s' "$page_ok" > "$r/scripts/page-path.sh"
cp "$here/scan.sh" "$r/.claude/skills/verify/scripts/"
printf "PATTERN='zzmadeupname'\n" > "$r/pattern.sh"
out="$(cd "$r" && FAKE_NPX_LINE='  4 passed, 1 skipped' PATH="$tmp/fakenpx:$PATH" SCAN_PATTERN_FILE="$r/pattern.sh" BASE_RPC_URL=x ./.claude/skills/verify/scripts/verify.sh 2>&1)"; rc=$?
if [ "$rc" -ne 0 ] && echo "$out" | grep -q "a US case skipped"; then ok "a skipped US case fails the run"; else bad "a skipped US case did not fail the run (rc $rc)"; fi
r="$(new_repo nobuild 'echo $$ > logs/anvil.pid; exit 0')"
cp "$here/scan.sh" "$r/.claude/skills/verify/scripts/"
printf "PATTERN='zzmadeupname'\n" > "$r/pattern.sh"
out="$(cd "$r" && PATH="$tmp/fakenpx:$PATH" SCAN_PATTERN_FILE="$r/pattern.sh" BASE_RPC_URL=x ./.claude/skills/verify/scripts/verify.sh 2>&1)"; rc=$?
if [ "$rc" -ne 0 ] && echo "$out" | grep -q "no build from the page path"; then ok "no build fails the region step"; else bad "no build did not fail the region step (rc $rc)"; fi

# 12. A busy fork port is refused and the listener is left alone.
anvil --quiet --port 8687 >/dev/null 2>&1 &
bpid=$!
for _ in $(seq 1 20); do [ -n "$(lsof -nP -iTCP:8687 -sTCP:LISTEN -t 2>/dev/null)" ] && break; sleep 0.5; done
r="$(new_repo busyport 'touch logs/started; exit 0')"
out="$(cd "$r" && FORK_PORT=8687 BASE_RPC_URL=x ./.claude/skills/verify/scripts/verify.sh 2>&1)"; rc=$?
if [ "$rc" -ne 0 ] && echo "$out" | grep -q "port 8687 is busy" && [ ! -e "$r/logs/started" ] && alive "$bpid"; then ok "busy port refused, nothing started, listener alive"; else bad "busy port not refused (rc $rc)"; fi
kill "$bpid" 2>/dev/null

# 13. A port outside the rule is refused before anything runs.
for p in 8546 8700 08600; do
  r="$(new_repo "badport$p" 'touch logs/started; exit 0')"
  out="$(cd "$r" && FORK_PORT=$p BASE_RPC_URL=x ./.claude/skills/verify/scripts/verify.sh 2>&1)"; rc=$?
  if [ "$rc" -ne 0 ] && echo "$out" | grep -q "FORK_PORT is not allowed" && [ ! -e "$r/logs/started" ]; then ok "port $p refused"; else bad "port $p not refused"; fi
done

# 14. Below the memory floor the run waits (and says so), and a signal during the wait leaves nothing behind.
mkdir -p "$tmp/lowmem"
printf '#!/bin/sh\necho "System-wide memory free percentage: 5%%"\n' > "$tmp/lowmem/memory_pressure"; chmod +x "$tmp/lowmem/memory_pressure"
r="$(new_repo lowmem 'touch logs/started; exit 0')"
(cd "$r" && exec env PATH="$tmp/lowmem:$PATH" HEAVY_MEM_FREE_PCT=30 HEAVY_MEM_POLL_SECS=1 BASE_RPC_URL=x ./.claude/skills/verify/scripts/verify.sh >"$tmp/low.out" 2>&1) &
vpid=$!
sleep 3; kill -TERM "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null; rc=$?
if grep -q "5% free, the job needs 30%" "$tmp/low.out" && [ ! -e "$r/logs/started" ] && [ "$rc" = 143 ]; then ok "low memory: waits, starts nothing, stops on TERM"; else bad "low memory run wrong (rc $rc)"; fi

# 15. No script in the repository takes HEAVY.lock any more.
if grep -rIl 'HEAVY\.lock\|VERIFY_LOCK' "$repo/scripts" "$here" 2>/dev/null | grep -v 'verify.test.sh' | grep -q .; then bad "HEAVY.lock still named in a script"; else ok "HEAVY.lock gone from the scripts"; fi
exit $fail
