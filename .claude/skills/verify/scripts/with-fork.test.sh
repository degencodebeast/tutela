#!/usr/bin/env bash
# Test: scripts/with-fork.sh stops its fork and frees the port when the command passes, fails, gets TERM or gets INT,
# also when the signal comes during the start, and exits with the command's code. scripts/start-fork.sh refuses a busy
# port and leaves no anvil after a failed start. scripts/stop-fork.sh is safe when no fork started.
# Ports 8680 to 8684 are local anvil ports (the fork port rule allows only 8545 and 8600 to 8699). No network.
# Prints no process arguments and no URL. Runs in the foreground or as a background job.
set -uo pipefail
export HEAVY_MEM_FREE_PCT=0   # the memory guard is tested in fork-safety.test.sh
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
tmp="$(mktemp -d)"
UP=8680 FK=8681 BUSY=8682 SLOW=8683 EARLY=8684
up_url="http://127.0.0.1:$UP"
up_pid="" busy_pid="" wpid="" fail=0
cleanup() {
  trap '' INT TERM
  # A with-fork still running stops its own fork on TERM; wait for it before the pid file is looked at.
  [ -n "$wpid" ] && kill -TERM "$wpid" 2>/dev/null && wait "$wpid" 2>/dev/null
  [ -f "$tmp/logs/anvil.pid" ] && kill "$(cat "$tmp/logs/anvil.pid")" 2>/dev/null
  [ -n "$up_pid" ] && kill "$up_pid" 2>/dev/null
  [ -n "$busy_pid" ] && kill "$busy_pid" 2>/dev/null
  [ -f "$tmp/fake.pid" ] && kill "$(cat "$tmp/fake.pid")" 2>/dev/null
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
listener() { lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | head -n 1; }
check() { if [ "$2" = "$3" ]; then echo "ok: $1"; else echo "FAIL: $1 (got '$2', wanted '$3')"; fail=1; fi; }
for p in $UP $FK $BUSY $SLOW $EARLY; do
  if [ -n "$(listener $p)" ]; then echo "port $p is busy, test not run"; exit 1; fi
done

mkdir -p "$tmp/scripts" "$tmp/config" "$tmp/logs" "$tmp/fakebin"
cp "$repo"/scripts/{start-fork,stop-fork,with-fork,fork-port,mem-floor}.sh "$tmp/scripts/"
cp "$repo/foundry.toml" "$tmp/"
echo '{"fork":{"blockNumber":2}}' > "$tmp/config/tutela.json"

anvil --quiet --port $UP --chain-id 8453 >/dev/null 2>&1 &
up_pid=$!
for _ in $(seq 1 20); do cast block-number --rpc-url "$up_url" >/dev/null 2>&1 && break; sleep 0.5; done
cast rpc --rpc-url "$up_url" anvil_mine 5 >/dev/null

wf() { (cd "$tmp" && BASE_RPC_URL="$up_url" FORK_PORT=$FK ./scripts/with-fork.sh "$@" >"$tmp/out.log" 2>&1); }
# Start with-fork as a background job with the default INT action (a background job of a non-interactive shell starts
# with INT ignored, and bash cannot trap a signal that was ignored on entry; python restores the default first).
# Sets wpid to the with-fork pid. Arguments: port, then the command.
launch() {
  local port="$1"; shift
  (cd "$tmp" && exec env BASE_RPC_URL="$up_url" FORK_PORT="$port" python3 -c \
    'import signal,os,sys; signal.signal(signal.SIGINT, signal.SIG_DFL); os.execv("./scripts/with-fork.sh", ["with-fork.sh"]+sys.argv[1:])' \
    "$@" >"$tmp/out.log" 2>&1) &
  wpid=$!
}

# 1. command passes
wf true; check "pass: exit code 0" "$?" 0
check "pass: port free" "$(listener $FK)" ""
# 2. command fails
wf sh -c 'exit 7'; check "fail: exit code 7" "$?" 7
check "fail: port free" "$(listener $FK)" ""
# 3 and 4. signals while the command runs
for sig in TERM INT; do
  launch $FK sleep 60
  for _ in $(seq 1 60); do [ -n "$(listener $FK)" ] && break; sleep 0.5; done
  check "$sig: fork was up" "$([ -n "$(listener $FK)" ] && echo up)" up
  sleep 1
  kill -$sig "$wpid"
  wait "$wpid"; rc=$?
  wpid=""
  [ "$rc" != 0 ] && echo "ok: $sig: exit code not 0 ($rc)" || { echo "FAIL: $sig: exit code 0"; fail=1; }
  check "$sig: port free" "$(listener $FK)" ""
  check "$sig: no pid file" "$([ -e "$tmp/logs/anvil.pid" ] && echo yes || echo no)" no
done
# the command exit code is returned as is when the port is clean
wf sh -c 'exit 3'; check "exit code 3 kept" "$?" 3

# 5. signals during the start (before the port listens): a slow-start anvil waits 3 s, then becomes the real anvil
printf '#!/bin/sh\necho $$ > "%s/fake.pid"\nsleep 3\nexec "%s" "$@"\n' "$tmp" "$(command -v anvil)" > "$tmp/fakebin/anvil"
chmod +x "$tmp/fakebin/anvil"
for sig in TERM INT; do
  rm -f "$tmp/fake.pid"
  (cd "$tmp" && exec env PATH="$tmp/fakebin:$PATH" BASE_RPC_URL="$up_url" FORK_PORT=$EARLY python3 -c \
    'import signal,os,sys; signal.signal(signal.SIGINT, signal.SIG_DFL); os.execv("./scripts/with-fork.sh", ["with-fork.sh"]+sys.argv[1:])' \
    sleep 60 >"$tmp/out.log" 2>&1) &
  wpid=$!
  for _ in $(seq 1 20); do [ -f "$tmp/fake.pid" ] && break; sleep 0.2; done
  check "start $sig: start was running, not yet listening" "$([ -f "$tmp/fake.pid" ] && [ -z "$(listener $EARLY)" ] && echo yes)" yes
  kill -$sig "$wpid"
  wait "$wpid"; rc=$?
  wpid=""
  [ "$rc" != 0 ] && echo "ok: start $sig: exit code not 0 ($rc)" || { echo "FAIL: start $sig: exit code 0"; fail=1; }
  sleep 5   # longer than the 3 s the slow start needs: a leftover anvil would be listening by now
  check "start $sig: port free" "$(listener $EARLY)" ""
  check "start $sig: no pid file" "$([ -e "$tmp/logs/anvil.pid" ] && echo yes || echo no)" no
  check "start $sig: fake anvil gone" "$(kill -0 "$(cat "$tmp/fake.pid")" 2>/dev/null && echo alive || echo gone)" gone
done
rm -f "$tmp/fakebin/anvil" "$tmp/fake.pid"

# 6. busy port: refusal, no anvil started, exit 1
anvil --quiet --port $BUSY >/dev/null 2>&1 &
busy_pid=$!
for _ in $(seq 1 20); do [ -n "$(listener $BUSY)" ] && break; sleep 0.5; done
rm -f "$tmp/logs/anvil.pid"
out="$(cd "$tmp" && BASE_RPC_URL="$up_url" FORK_PORT=$BUSY ./scripts/start-fork.sh 2>&1)"; rc=$?
check "busy: exit 1" "$rc" 1
check "busy: message" "$out" "port $BUSY busy: pid $busy_pid"
check "busy: no pid file" "$([ -e "$tmp/logs/anvil.pid" ] && echo yes || echo no)" no
check "busy: foreign anvil still alive" "$(kill -0 $busy_pid 2>/dev/null && echo alive)" alive
out="$(cd "$tmp" && BASE_RPC_URL="$up_url" FORK_PORT=$BUSY ./scripts/with-fork.sh true 2>&1)"; rc=$?
check "busy with-fork: exit 1" "$rc" 1
check "busy with-fork: foreign anvil still alive" "$(kill -0 $busy_pid 2>/dev/null && echo alive)" alive

# 7. failed startup leaves no anvil child (fake anvil that never listens)
printf '#!/bin/sh\necho $$ > "%s/fake.pid"\nexec sleep 300\n' "$tmp" > "$tmp/fakebin/anvil"
chmod +x "$tmp/fakebin/anvil"
(cd "$tmp" && PATH="$tmp/fakebin:$PATH" BASE_RPC_URL="$up_url" FORK_PORT=$SLOW FORK_START_TIMEOUT=2 ./scripts/start-fork.sh >/dev/null 2>&1); rc=$?
check "failed start: exit 1" "$rc" 1
sleep 0.5
check "failed start: fake anvil gone" "$(kill -0 "$(cat "$tmp/fake.pid")" 2>/dev/null && echo alive || echo gone)" gone
check "failed start: no pid file" "$([ -e "$tmp/logs/anvil.pid" ] && echo yes || echo no)" no

# 8. stop-fork.sh with no fork started touches nothing and exits 0
rm -rf "$tmp/logs"; mkdir "$tmp/logs"
out="$(cd "$tmp" && ./scripts/stop-fork.sh 2>&1)"; rc=$?
check "stop with no fork: exit 0" "$rc" 0
check "stop with no fork: logs folder still empty" "$(ls -A "$tmp/logs" | wc -l | tr -d ' ')" 0

# 9. a port outside the rule is refused by every script, nothing started
for p in 8546 8700 "8600 " 08600; do
  (cd "$tmp" && BASE_RPC_URL="$up_url" FORK_PORT="$p" ./scripts/with-fork.sh true >/dev/null 2>&1); rc=$?
  check "port '$p' refused by with-fork" "$rc" 1
done
check "refused ports: no pid file" "$([ -e "$tmp/logs/anvil.pid" ] && echo yes || echo no)" no

# 10. no output line names an RPC URL
if grep -q "127.0.0.1:$UP" "$tmp/out.log" 2>/dev/null; then echo "FAIL: output holds the fork source"; fail=1; else echo "ok: output holds no fork source"; fi
exit $fail
