#!/usr/bin/env bash
# Test: the memory floor waits on memory only (fake vm_stat on PATH), REHEARSAL.lock has one owner, a timeout failure
# reruns once before it counts, and the shared port rule. No fork, no network.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
tmp="$(mktemp -d)"
fail=0
trap 'rm -rf "$tmp"' EXIT
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
check() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got '$2', wanted '$3')"; fi; }

# --- memory floor. Fake vm_stat: page size 16384 bytes; free + inactive pages come from a file, so a test can change them.
mkdir -p "$tmp/fakebin"
cat > "$tmp/fakebin/vm_stat" <<'FAKE'
#!/bin/sh
read free inactive < "$VM_PAGES"
echo "Mach Virtual Memory Statistics: (page size of 16384 bytes)"
echo "Pages free:                               $free."
echo "Pages active:                             999999."
echo "Pages inactive:                           $inactive."
FAKE
chmod +x "$tmp/fakebin/vm_stat"
export VM_PAGES="$tmp/pages"
# 16384-byte pages: 64 pages = 1 MB. 60000 free + 60000 inactive = 120000 pages = 1875 MB (below 2048).
echo "60000 60000" > "$VM_PAGES"
(PATH="$tmp/fakebin:$PATH"; . "$repo/scripts/mem-floor.sh"; mem_available_mb) > "$tmp/mb"
check "free plus inactive pages counted, active ignored" "$(cat "$tmp/mb")" 1875
# default floor is 2048: below it the wait loop reports and sleeps; raise the memory during the wait and it returns.
echo "60000 60000" > "$VM_PAGES"
( sleep 2; echo "70000 70000" > "$VM_PAGES" ) &
s=$SECONDS
out="$(PATH="$tmp/fakebin:$PATH" HEAVY_MEM_POLL_SECS=1 bash -c '. "$1/scripts/mem-floor.sh"; wait_for_memory' _ "$repo" 2>&1)"; rc=$?
check "below the floor: waits, then continues when memory frees" "$rc" 0
echo "$out" | grep -q "floor 2048 MB" && ok "wait line names the floor" || bad "wait line missing: $out"
[ $((SECONDS - s)) -ge 2 ] && ok "it did wait" || bad "it did not wait"
# above the floor: no wait at once
s=$SECONDS
PATH="$tmp/fakebin:$PATH" HEAVY_MEM_POLL_SECS=30 bash -c '. "$1/scripts/mem-floor.sh"; wait_for_memory' _ "$repo" >/dev/null 2>&1
[ $((SECONDS - s)) -lt 5 ] && ok "above the floor: no wait" || bad "waited above the floor"
# the floor is one named setting
PATH="$tmp/fakebin:$PATH" HEAVY_MEM_FLOOR_MB=4096 HEAVY_MEM_POLL_SECS=1 timeout 4 bash -c '. "$1/scripts/mem-floor.sh"; wait_for_memory' _ "$repo" >/dev/null 2>&1; rc=$?
check "raised floor (4096 MB) keeps waiting" "$rc" 124
PATH="$tmp/fakebin:$PATH" HEAVY_MEM_FLOOR_MB=abc bash -c '. "$1/scripts/mem-floor.sh"; wait_for_memory' _ "$repo" >/dev/null 2>&1; rc=$?
check "floor that is not a number is refused" "$rc" 1
grep -q 'HEAVY_MEM_FLOOR_MB' "$repo/scripts/with-fork.sh" "$repo/.claude/skills/verify/scripts/verify.sh" && bad "floor value repeated outside mem-floor.sh" || ok "floor is named only in mem-floor.sh"

# --- REHEARSAL.lock: single owner, no waiting
r="$tmp/repo"; mkdir -p "$r/scripts"; git -C "$r" init -q
cp "$repo/scripts/rehearsal-lock.sh" "$r/scripts/"
export REHEARSAL_LOCK_DIR="$tmp/REHEARSAL.lock"
lock() { (cd "$r" && ./scripts/rehearsal-lock.sh "$@" 2>&1); }
lock acquire gate-run >/dev/null; check "first owner takes the lock" "$?" 0
s=$SECONDS; out="$(lock acquire rehearsal-22)"; rc=$?
check "second owner refused" "$rc" 1
echo "$out" | grep -q "held by gate-run" && ok "refusal names the owner" || bad "refusal text: $out"
[ $((SECONDS - s)) -lt 3 ] && ok "refusal is at once (no wait)" || bad "acquire waited"
lock release rehearsal-22 >/dev/null; check "non-owner cannot release" "$?" 1
[ -d "$REHEARSAL_LOCK_DIR" ] && ok "lock still held after a foreign release" || bad "foreign release removed the lock"
lock release gate-run >/dev/null; check "owner releases" "$?" 0
[ -d "$REHEARSAL_LOCK_DIR" ] && bad "lock left after release" || ok "lock gone after release"
lock acquire rehearsal-22 >/dev/null; check "new owner takes it after release" "$?" 0
lock bogus x >/dev/null; check "bad command refused" "$?" 2

# --- timeout rerun
mkdir -p "$r/logs"; cp "$repo/scripts/run-test.sh" "$r/scripts/"
cat > "$tmp/flaky.sh" <<'FAKE'
#!/bin/sh
# first run: fails with timeout text; second run: passes. Counts runs in a file.
n=$(cat "$COUNT" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$COUNT"
[ "$n" = 1 ] && { echo "panic: test timed out after 10s"; exit 2; }
echo "PASS"; exit 0
FAKE
chmod +x "$tmp/flaky.sh"
export COUNT="$tmp/count"; rm -f "$COUNT"
(cd "$r" && ./scripts/run-test.sh flaky "$tmp/flaky.sh" >/dev/null 2>&1); check "timeout failure reruns and the pass counts" "$?" 0
check "test ran twice" "$(cat "$COUNT")" 2
[ -s "$r/logs/flaky.1.log" ] && [ -s "$r/logs/flaky.2.log" ] && ok "both runs logged" || bad "a run log is missing"
grep -q "timed out" "$r/logs/flaky.1.log" && grep -q PASS "$r/logs/flaky.2.log" && ok "logs hold the right runs" || bad "log content wrong"
cat > "$tmp/slow.sh" <<'FAKE'
#!/bin/sh
n=$(cat "$COUNT" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$COUNT"
echo "Timeout of 5000ms exceeded"; exit 3
FAKE
chmod +x "$tmp/slow.sh"; rm -f "$COUNT"
(cd "$r" && ./scripts/run-test.sh slow "$tmp/slow.sh" >/dev/null 2>&1); check "a second timeout fails with its code" "$?" 3
check "rerun happens once only" "$(cat "$COUNT")" 2
printf '#!/bin/sh\nn=$(cat "$COUNT" 2>/dev/null || echo 0); echo $((n+1)) > "$COUNT"; echo "assertion failed"; exit 4\n' > "$tmp/real.sh"; chmod +x "$tmp/real.sh"; rm -f "$COUNT"
(cd "$r" && ./scripts/run-test.sh real "$tmp/real.sh" >/dev/null 2>&1); check "a real failure counts at once" "$?" 4
check "a real failure is not rerun" "$(cat "$COUNT")" 1

# --- port rule, shared function
port_rc() { env -u FORK_PORT ${1+FORK_PORT="$1"} bash -c '. "$1/scripts/fork-port.sh"; fork_port_check && echo "$FORK_PORT"' _ "$repo" 2>/dev/null; }
check "unset = 8545" "$(port_rc)" 8545
check "8629 accepted" "$(port_rc 8629)" 8629
check "8700 refused" "$(port_rc 8700)" ""
check "8590 refused (test ports live in 8680 to 8689)" "$(port_rc 8590)" ""
exit $fail
