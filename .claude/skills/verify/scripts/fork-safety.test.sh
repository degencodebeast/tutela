#!/usr/bin/env bash
# Test: the memory guard waits on memory only (fake memory_pressure on PATH), REHEARSAL.lock has one owner, a timeout failure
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

# --- memory guard. Fake memory_pressure on PATH: the percentage comes from a file, so a test can change it.
mkdir -p "$tmp/fakebin"
cat > "$tmp/fakebin/memory_pressure" <<'FAKE'
#!/bin/sh
cat "$MP_OUT"
FAKE
chmod +x "$tmp/fakebin/memory_pressure"
export MP_OUT="$tmp/mp"
mp() { printf 'The system has 17179869184 (1048576 pages with a page size of 16384).\nSystem-wide memory free percentage: %s%%\n' "$1" > "$MP_OUT"; }
guard() { PATH="$tmp/fakebin:$PATH" HEAVY_MEM_POLL_SECS=1 "$@" bash -c '. "$1/scripts/mem-floor.sh"; wait_for_memory' _ "$repo"; }
mp 42; (PATH="$tmp/fakebin:$PATH"; . "$repo/scripts/mem-floor.sh"; mem_free_pct) > "$tmp/pct"
check "free percentage read from memory_pressure" "$(cat "$tmp/pct")" 42
# 30% starts at once
mp 30; s=$SECONDS; guard >/dev/null 2>&1; rc=$?
check "30% starts" "$rc" 0
[ $((SECONDS - s)) -lt 3 ] && ok "30%: no wait" || bad "30%: waited"
# 29% waits (and says so); it starts when the memory frees
mp 29; ( sleep 2; mp 35 ) & mpid=$!
s=$SECONDS; out="$(guard 2>&1)"; rc=$?
check "29% waits, then continues when memory frees" "$rc" 0
wait "$mpid"
echo "$out" | grep -q "29% free, the job needs 30%" && ok "wait line names both numbers" || bad "wait line missing: $out"
[ $((SECONDS - s)) -ge 2 ] && ok "it did wait" || bad "it did not wait"
mp 29; timeout 3 env PATH="$tmp/fakebin:$PATH" HEAVY_MEM_POLL_SECS=1 bash -c '. "$1/scripts/mem-floor.sh"; wait_for_memory' _ "$repo" >/dev/null 2>&1
check "29% keeps waiting while memory stays low" "$?" 124
# unreadable output fails closed, with a clear message
echo "garbage" > "$MP_OUT"
out="$(timeout 3 env PATH="$tmp/fakebin:$PATH" HEAVY_MEM_POLL_SECS=1 bash -c '. "$1/scripts/mem-floor.sh"; wait_for_memory' _ "$repo" 2>&1)"; rc=$?
check "unreadable output waits (fail closed)" "$rc" 124
echo "$out" | grep -q "cannot read the free percentage" && ok "clear message for unreadable output" || bad "unreadable message missing: $out"
printf '#!/bin/sh\nexit 1\n' > "$tmp/fakebin/memory_pressure"
timeout 3 env PATH="$tmp/fakebin:$PATH" HEAVY_MEM_POLL_SECS=1 bash -c '. "$1/scripts/mem-floor.sh"; wait_for_memory' _ "$repo" >/dev/null 2>&1
check "failing memory_pressure waits (fail closed)" "$?" 124
# swap is logged when the job starts, never a trigger. Fake sysctl on PATH.
printf '#!/bin/sh\ncat "$MP_OUT"\n' > "$tmp/fakebin/memory_pressure"
printf '#!/bin/sh\ncat "$SW_OUT"\n' > "$tmp/fakebin/sysctl"; chmod +x "$tmp/fakebin/sysctl"
export SW_OUT="$tmp/sw"
mp 42; echo "vm.swapusage: total = 18432.00M  used = 17692.69M  free = 739.31M  (encrypted)" > "$SW_OUT"
out="$(guard 2>&1)"; rc=$?
check "swap readable: the job starts" "$rc" 0
echo "$out" | grep -q "memory: 42% free, swap used 17692.69M of 18432.00M; the job starts" && ok "start line has the free percentage and swap used of total" || bad "start line missing: $out"
echo "no swap line here" > "$SW_OUT"
out="$(guard 2>&1)"; rc=$?
check "swap unreadable: the job still starts" "$rc" 0
echo "$out" | grep -q "memory: 42% free, swap used unknown; the job starts" && ok "unreadable swap is logged as unknown" || bad "unknown line missing: $out"
printf '#!/bin/sh\nexit 1\n' > "$tmp/fakebin/sysctl"
out="$(guard 2>&1)"; rc=$?
check "failing sysctl: the job still starts" "$rc" 0
echo "$out" | grep -q "swap used unknown" && ok "failing sysctl is logged as unknown" || bad "unknown line missing: $out"
echo "vm.swapusage: total = 18432.00M  used = 18400.00M  free = 32.00M  (encrypted)" > "$SW_OUT"; printf '#!/bin/sh\ncat "$SW_OUT"\n' > "$tmp/fakebin/sysctl"
mp 29; timeout 3 env PATH="$tmp/fakebin:$PATH" HEAVY_MEM_POLL_SECS=1 bash -c '. "$1/scripts/mem-floor.sh"; wait_for_memory' _ "$repo" >/dev/null 2>&1
check "high swap with 29% free still waits (swap is no trigger)" "$?" 124
# FORK_LOG filter: a fork source URL in anvil output is redacted in the stream; a local URL stays.
out="$(printf 'Fork url: https://example-secret.invalid/abc\nws: wss://other.invalid/k?x=1,\nlisten http://127.0.0.1:8638/x\n' | "$repo/scripts/fork-log-filter.sh")"
echo "$out" | grep -q "example-secret\|abc\|other.invalid" && bad "fork log filter leaked: $out" || ok "fork log filter redacts non-local URLs"
echo "$out" | grep -q "^Fork url: <redacted>$" && ok "fork log filter keeps the rest of the line" || bad "fork log filter line: $out"
echo "$out" | grep -q "http://127.0.0.1:8638/x" && ok "fork log filter keeps a local URL" || bad "local URL lost: $out"
fake_rpc="https://rpc.example.invalid/v2/abcd1234secret"
# The RPC variable's value, its scheme-less form and anything after its host are redacted too (fake value, never a real one).
out="$(printf 'url rpc.example.invalid/v2/abcd1234secret end\nexact https://rpc.example.invalid/v2/abcd1234secret end\nother path rpc.example.invalid:443/v3/zzz9secret?k=1 end\nplain line 127.0.0.1\n' | BASE_RPC_URL="$fake_rpc" "$repo/scripts/fork-log-filter.sh")"
echo "$out" | grep -q "example\|abcd1234\|zzz9\|secret" && bad "fork log filter leaked the RPC value: $out" || ok "fork log filter redacts the RPC value, its scheme-less form and its host paths"
echo "$out" | grep -q "^plain line 127.0.0.1$" && ok "fork log filter keeps unrelated lines" || bad "unrelated line changed: $out"
out="$(printf 'rpc.example.invalid/v2/abcd1234secret\n' | env -u BASE_RPC_URL "$repo/scripts/fork-log-filter.sh")"
[ "$out" = "rpc.example.invalid/v2/abcd1234secret" ] && ok "fork log filter with no RPC variable only matches URLs" || bad "unset variable case: $out"
# A key before the host (userinfo) and an upper-case host: the value and the host are matched as written and in any case.
fake_user="https://KEYSECRET9@rpc.example.invalid/v2/x"
out="$(printf 'src KEYSECRET9@rpc.example.invalid/v2/x end\nhost RPC.Example.INVALID:443/v9/y end\n' | BASE_RPC_URL="$fake_user" "$repo/scripts/fork-log-filter.sh")"
echo "$out" | grep -qi "KEYSECRET9\|example\|invalid" && bad "fork log filter leaked a userinfo or upper-case host: $out" || ok "fork log filter redacts a userinfo key and an upper-case host"
out="$(printf 'lone key abcd1234secret here\n' | BASE_RPC_URL="$fake_rpc" "$repo/scripts/fork-log-filter.sh")"
echo "$out" | grep -qi "abcd1234secret" && bad "fork log filter leaked a key on its own: $out" || ok "fork log filter redacts a key that appears alone"
out="$(printf 'a line\n' | FORK_LOG_TS=1 "$repo/scripts/fork-log-filter.sh")"
echo "$out" | grep -Eq "^[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6} a line$" && ok "fork log filter stamps each line when FORK_LOG_TS is set" || bad "stamp missing: $out"
grep -q "fork-log-filter.sh" "$repo/scripts/start-fork.sh" && ok "start-fork.sh sends FORK_LOG output through the filter" || bad "start-fork.sh does not use the filter"
# the setting is one named value, and a bad value is refused
printf '#!/bin/sh\ncat "$MP_OUT"\n' > "$tmp/fakebin/memory_pressure"; mp 50
HEAVY_MEM_FREE_PCT=60 timeout 3 env PATH="$tmp/fakebin:$PATH" HEAVY_MEM_POLL_SECS=1 bash -c '. "$1/scripts/mem-floor.sh"; wait_for_memory' _ "$repo" >/dev/null 2>&1
check "raised setting (60%) keeps waiting at 50%" "$?" 124
HEAVY_MEM_FREE_PCT=abc PATH="$tmp/fakebin:$PATH" bash -c '. "$1/scripts/mem-floor.sh"; wait_for_memory' _ "$repo" >/dev/null 2>&1
check "setting that is not a number is refused" "$?" 1
grep -q 'HEAVY_MEM_FREE_PCT' "$repo/scripts/with-fork.sh" "$repo/.claude/skills/verify/scripts/verify.sh" && bad "setting repeated outside mem-floor.sh" || ok "setting is named only in mem-floor.sh"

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
[ "$n" = 1 ] && { echo "panic: test timed out after 10s"; echo "running tests:"; echo "	TestSlowThing (10s)"; exit 2; }
echo "PASS"; exit 0
FAKE
chmod +x "$tmp/flaky.sh"
export COUNT="$tmp/count"; rm -f "$COUNT"
(cd "$r" && ./scripts/run-test.sh flaky "$tmp/flaky.sh" >/dev/null 2>&1); check "timeout failure reruns and the pass counts" "$?" 0
check "test ran twice" "$(cat "$COUNT")" 2
[ -s "$r/logs/flaky.1.log" ] && [ -s "$r/logs/flaky.2.log" ] && ok "both runs logged" || bad "a run log is missing"
grep -q "TestSlowThing" "$r/logs/flaky.timeouts.log" && ok "the rerun logs which test timed out" || bad "timeouts log lacks the test name"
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
out="$(FORK_PORT= bash -c '. "$1/scripts/fork-port.sh"; fork_port_check' _ "$repo" 2>&1)"; rc=$?
check "set but empty is refused" "$rc" 1
check "set but empty: clear message" "$out" "FORK_PORT is set but empty; unset it to use 8545."
check "8629 accepted" "$(port_rc 8629)" 8629
check "8700 refused" "$(port_rc 8700)" ""
check "8590 refused (test ports live in 8680 to 8689)" "$(port_rc 8590)" ""

pp() { env -u FORK_PORT ${1+FORK_PORT="$1"} bash -c '. "$1/scripts/fork-port.sh"; fork_page_ports && echo "$TUTELA_WEB_PORT $TUTELA_API_PORT"' _ "$repo" 2>/dev/null; }
# shared bad-value list (scripts/fork-port-bad-values.txt): the Solidity fork helper test reads the same file. An empty line is the
# "set but empty" value: refused, while an unset FORK_PORT means 8545.
while IFS= read -r v; do
  check "shared bad value '$v' refused by fork_port_check" "$(port_rc "$v")" ""
  check "shared bad value '$v' gives no page ports" "$(pp "$v")" ""
done < "$repo/scripts/fork-port-bad-values.txt"

# --- page and API ports from the fork port: web 3000 + N, API 8080 + N, N = FORK_PORT - 8600; 8545 keeps 3000 and 8080
check "page ports for unset (8545)" "$(pp)" "3000 8080"
check "page ports for 8545" "$(pp 8545)" "3000 8080"
check "page ports for 8600" "$(pp 8600)" "3000 8080"
check "page ports for 8629" "$(pp 8629)" "3029 8109"
check "page ports for 8699" "$(pp 8699)" "3099 8179"
check "page ports for a bad value: none" "$(pp 8700)" ""
check "page ports for 1@example.com: none" "$(pp 1@example.com)" ""
# page-path.sh refuses to run when its web or API port has a listener (another run's), before it builds anything
mkdir -p "$tmp/pp/scripts"; cp "$repo/scripts/page-path.sh" "$repo/scripts/fork-port.sh" "$tmp/pp/scripts/"
python3 -c 'import socket,time; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1",3029)); s.listen(); time.sleep(20)' &
lpid=$!
sleep 1
out="$(cd "$tmp/pp" && FORK_PORT=8629 ./scripts/page-path.sh 2>&1)"; rc=$?
kill "$lpid" 2>/dev/null; wait "$lpid" 2>/dev/null
check "page-path refuses a bound web port" "$rc" 1
echo "$out" | grep -q "port 3029 busy: pid $lpid" && ok "refusal names the port and the pid" || bad "refusal text: $out"
out="$(cd "$tmp/pp" && FORK_PORT=8700 ./scripts/page-path.sh 2>&1)"; rc=$?
check "page-path refuses a bad fork port" "$rc" 1

exit $fail
