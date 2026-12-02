#!/usr/bin/env bash
# Test: fork hang fixes. stop-fork.sh sends TERM, waits, then KILL to its own pid, and never says "stopped" while the
# process lives; start-fork.sh never overwrites a pid file whose process is alive, passes anvil its rate cap, retry and
# timeout settings, and fails once (no retry loop) when the fork does not answer. Fake anvil on PATH; no fork, no network.
# Ports 8688 and 8689 only. Prints no process arguments (the fake anvil's argument file holds flag names and the alias only).
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
tmp="$(mktemp -d)"
fail=0
cleanup() { trap '' INT TERM; for f in "$tmp"/*.pid "$tmp/logs/anvil.pid"; do [ -f "$f" ] && kill -KILL "$(cat "$f")" 2>/dev/null; done; rm -rf "$tmp"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
check() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got '$2', wanted '$3')"; fi; }
export HEAVY_MEM_FREE_PCT=0
dead="http://127.0.0.1:1"   # an address nothing listens on, standing in for the fork source

mkdir -p "$tmp/scripts" "$tmp/config" "$tmp/logs" "$tmp/fakebin"
cp "$repo"/scripts/{start-fork,stop-fork,fork-port}.sh "$tmp/scripts/"
cp "$repo/foundry.toml" "$tmp/"
echo '{"fork":{"blockNumber":2}}' > "$tmp/config/tutela.json"
# fake anvil: writes its pid and arguments to files, ignores TERM when IGNORE_TERM is set, never listens
cat > "$tmp/fakebin/anvil" <<'FAKE'
#!/bin/sh
echo $$ > "$FAKE_DIR/fake.pid"
echo "$@" > "$FAKE_DIR/fake.args"
[ -n "$IGNORE_TERM" ] && trap '' TERM
while :; do sleep 1; done
FAKE
chmod +x "$tmp/fakebin/anvil"
export FAKE_DIR="$tmp"

alive() { kill -0 "$1" 2>/dev/null; }

# 1. stop-fork: a process that ignores TERM gets KILL after the wait, and the message says so
( trap '' TERM; while :; do sleep 1; done ) >/dev/null 2>&1 &
stubborn=$!
echo "$stubborn" > "$tmp/logs/anvil.pid"
s=$SECONDS
out="$(cd "$tmp" && STOP_FORK_WAIT_SECS=2 ./scripts/stop-fork.sh 2>&1)"; rc=$?
check "stubborn process: exit 0" "$rc" 0
sleep 0.5
alive "$stubborn" && bad "stubborn process still alive after stop-fork" || ok "stubborn process is dead"
echo "$out" | grep -q "KILL" && ok "message names KILL" || bad "message lacks KILL: $out"
[ $((SECONDS - s)) -ge 2 ] && ok "waited before KILL" || bad "KILL came before the wait"
[ -e "$tmp/logs/anvil.pid" ] && bad "pid file left" || ok "pid file removed"
# 2. stop-fork: a process that obeys TERM is stopped by TERM, with no KILL
sleep 1000 >/dev/null 2>&1 &
polite=$!
echo "$polite" > "$tmp/logs/anvil.pid"
out="$(cd "$tmp" && STOP_FORK_WAIT_SECS=2 ./scripts/stop-fork.sh 2>&1)"
sleep 0.3
alive "$polite" && bad "polite process alive" || ok "polite process stopped"
echo "$out" | grep -q "TERM" && ! echo "$out" | grep -q "KILL" && ok "message names TERM only" || bad "message wrong: $out"
# 3. stop-fork never touches a pid it does not own: no pid file, nothing happens
sleep 1000 >/dev/null 2>&1 &
other=$!
rm -f "$tmp/logs/anvil.pid"
(cd "$tmp" && ./scripts/stop-fork.sh >/dev/null 2>&1)
alive "$other" && ok "no pid file: other process untouched" || bad "other process killed"
kill "$other" 2>/dev/null

# 4. start-fork never overwrites a pid file whose process is alive
sleep 1000 >/dev/null 2>&1 &
live=$!
echo "$live" > "$tmp/logs/anvil.pid"
out="$(cd "$tmp" && PATH="$tmp/fakebin:$PATH" BASE_RPC_URL="$dead" FORK_PORT=8688 ./scripts/start-fork.sh 2>&1)"; rc=$?
check "live pid file: exit 1" "$rc" 1
check "live pid file: pid file unchanged" "$(cat "$tmp/logs/anvil.pid")" "$live"
alive "$live" && ok "live pid file: that process untouched" || bad "that process was killed"
echo "$out" | grep -q "names a live process" && ok "live pid file: message says why" || bad "message: $out"
[ -f "$tmp/fake.pid" ] && bad "an anvil was started" || ok "live pid file: no anvil started"
kill "$live" 2>/dev/null; rm -f "$tmp/logs/anvil.pid"

# 5. a stale pid file (dead process) is replaced; anvil gets the rate cap, retry and timeout settings; no URL in its arguments
rm -f "$tmp/fake.pid"
echo 999999 > "$tmp/logs/anvil.pid"
out="$(cd "$tmp" && PATH="$tmp/fakebin:$PATH" BASE_RPC_URL="$dead" FORK_PORT=8688 FORK_START_TIMEOUT=2 ./scripts/start-fork.sh 2>&1)"; rc=$?
check "never-answering fork: fails once with exit 1" "$rc" 1
echo "$out" | grep -qi "not retrying" && ok "message says it does not retry" || bad "message: $out"
args="$(cat "$tmp/fake.args" 2>/dev/null)"
for flag in --retries --timeout --fork-retry-backoff; do
  echo "$args" | grep -q -- "$flag" && ok "anvil gets $flag" || bad "anvil lacks $flag"
done
echo "$args" | grep -q -- "--compute-units-per-second" && bad "CUPS flag passed with no setting" || ok "no CUPS flag when FORK_CUPS is unset"
echo "$args" | grep -q "127.0.0.1:1" && bad "the fork source is in the anvil arguments" || ok "the fork source is not in the anvil arguments"
sleep 0.5
alive "$(cat "$tmp/fake.pid")" && bad "failed start left its anvil" || ok "failed start left no anvil"

# 6. the settings are one named block and can be raised or lowered from the environment
grep -q '^FORK_CUPS=' "$repo/scripts/start-fork.sh" && grep -q '^FORK_RETRIES=' "$repo/scripts/start-fork.sh" \
  && grep -q '^FORK_TIMEOUT_MS=' "$repo/scripts/start-fork.sh" && grep -q '^FORK_RETRY_BACKOFF_MS=' "$repo/scripts/start-fork.sh" \
  && ok "four named settings in start-fork.sh" || bad "settings block missing"
rm -f "$tmp/fake.pid" "$tmp/fake.args"
(cd "$tmp" && PATH="$tmp/fakebin:$PATH" BASE_RPC_URL="$dead" FORK_PORT=8688 FORK_START_TIMEOUT=1 FORK_CUPS=77 ./scripts/start-fork.sh >/dev/null 2>&1)
grep -q -- "--compute-units-per-second 77" "$tmp/fake.args" && ok "FORK_CUPS reaches anvil" || bad "FORK_CUPS not used: $(cat "$tmp/fake.args")"

# 7. deploy-fork.sh: the receipt wait has a timeout, and a timeout failure names the step (fake cast and forge)
d="$tmp/deploy"; mkdir -p "$d/scripts" "$d/logs" "$d/fakebin"
cp "$repo/scripts/deploy-fork.sh" "$repo/scripts/fork-port.sh" "$d/scripts/"
printf '#!/bin/sh\ncase "$*" in *anvil_nodeInfo*) echo "{}";; *web3_clientVersion*) echo "\\"anvil/v1\\"";; esac\n' > "$d/fakebin/cast"
printf '#!/bin/sh\necho "$@" > "%s/forge.args"\necho "Error: timed out waiting for receipt"\nexit 1\n' "$d" > "$d/fakebin/forge"
chmod +x "$d/fakebin/cast" "$d/fakebin/forge"
out="$(cd "$d" && FORK_PORT=8689 PATH="$d/fakebin:$PATH" ./scripts/deploy-fork.sh 2>&1)"; rc=$?
check "deploy receipt timeout: exit 1" "$rc" 1
echo "$out" | grep -q "waiting for a transaction receipt" && echo "$out" | grep -q "timeout after 120 s" && ok "deploy names the step and the timeout" || bad "deploy message: $out"
grep -q -- "--timeout 120" "$d/forge.args" && ok "forge gets --timeout 120" || bad "forge lacks the timeout: $(cat "$d/forge.args")"
exit $fail
