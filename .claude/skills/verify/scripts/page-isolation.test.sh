#!/usr/bin/env bash
# Test: two page-path runs at once, in two checkouts on two fork ports, each page reaches only its own API.
# Heavy: two mainnet forks (needs BASE_RPC_URL; the fork source is never printed), two builds, two page runs. Not part of
# the quick set. It copies the committed and edited tracked files of this checkout; run it after you commit or stage.
# Proof: every API request is logged by the API server it reached (method, route pattern, status; no address, no header, no query). The two
# runs use different shared secrets, so a request that reached the other run's API would be refused with 401 and logged
# there. The test asserts, for each run: its server log names its own API port, holds loan requests, and every request
# line is a 200; and that both API ports listened at the same time.
# A failing run keeps the logs of both runs in logs/ of this checkout and prints the path. PAGE_ISOLATION_KEEP=1 keeps them on a pass too
# (to count what a FORK_LOG run wrote).
# Test-only switch: PAGE_ISOLATION_FORCE_FAIL=1 makes the test send one request with a wrong secret to run B's API once it listens,
# so the keep-logs path can be shown for real. It is off unless set; the default behaviour does not change.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
[ -n "${BASE_RPC_URL:-}" ] || { echo "BASE_RPC_URL is not set: page-isolation test not run"; exit 1; }
# The two fork ports: arguments or PAGE_ISOLATION_PORT_A and PAGE_ISOLATION_PORT_B, default 8670 and 8671. A fork port N gives web port
# 3000+(N-8600) and API port 8080+(N-8600). The ports are checked against the fork port rule before any use.
A="${1:-${PAGE_ISOLATION_PORT_A:-8670}}" B="${2:-${PAGE_ISOLATION_PORT_B:-8671}}"
for p in "$A" "$B"; do
  [[ "$p" =~ ^86[0-9][0-9]$ ]] || { echo "fork port $p must be a number from 8600 to 8699"; exit 1; }
done
[ "$A" != "$B" ] || { echo "the two fork ports must differ"; exit 1; }
WA=$((3000 + 10#$A - 8600)) WB=$((3000 + 10#$B - 8600)) IA=$((8080 + 10#$A - 8600)) IB=$((8080 + 10#$B - 8600))
tmp="$(mktemp -d)"
fail=0
. "$here/page-isolation-lib.sh"
# A failing or interrupted run keeps the logs of both runs in logs/ of this checkout (never deleted); a pass cleans up.
cleanup() {
  local rc=$?
  trap '' INT TERM
  if { [ "$fail" != 0 ] || [ "$rc" != 0 ] || [ -n "${PAGE_ISOLATION_KEEP:-}" ]; } && { [ -f "$tmp/A/logs/run.log" ] || [ -f "$tmp/B/logs/run.log" ]; }; then
    mkdir -p "$repo/logs" && keep_failed_logs "$tmp" "$repo/logs"
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
for p in $A $B $WA $WB $IA $IB $((IA + 620)) $((IB + 620)); do
  [ -z "$(lsof -nP -iTCP:$p -sTCP:LISTEN -t 2>/dev/null | head -n 1)" ] || { echo "port $p is busy, test not run"; exit 1; }
done

mkdir -p "$tmp/A" "$tmp/B"
for d in A B; do
  (cd "$repo" && git ls-files -z | tar --null -T - -cf -) | tar -x -C "$tmp/$d"
  mkdir -p "$tmp/$d/lib" "$tmp/$d/logs"; cp -R "$repo/lib/." "$tmp/$d/lib/"
  ln -s "$(cd "$repo/web" && pwd -P)/node_modules" "$tmp/$d/web/node_modules"
done
export HEAVY_MEM_FREE_PCT="${HEAVY_MEM_FREE_PCT:-30}"
(cd "$tmp/A" && FORK_PORT=$A ./scripts/with-fork.sh bash -c './scripts/deploy-fork.sh && ./scripts/page-path.sh' > logs/run.log 2>&1; echo $? > logs/rc) &
pa=$!
(cd "$tmp/B" && FORK_PORT=$B ./scripts/with-fork.sh bash -c './scripts/deploy-fork.sh && ./scripts/page-path.sh' > logs/run.log 2>&1; echo $? > logs/rc) &
pb=$!
both=0 forced=0
while kill -0 $pa 2>/dev/null || kill -0 $pb 2>/dev/null; do
  if [ -n "$(lsof -nP -iTCP:$IA -sTCP:LISTEN -t 2>/dev/null)" ] && [ -n "$(lsof -nP -iTCP:$IB -sTCP:LISTEN -t 2>/dev/null)" ]; then both=1; fi
  if [ "${PAGE_ISOLATION_FORCE_FAIL:-}" = 1 ] && [ "$forced" = 0 ] && [ -n "$(lsof -nP -iTCP:$IB -sTCP:LISTEN -t 2>/dev/null)" ]; then
    forced=1; curl -s -o /dev/null -H 'Authorization: Bearer wrong' "http://127.0.0.1:$IB/api/loan/forced"
  fi
  sleep 0.3
done
wait $pa $pb 2>/dev/null
[ "$both" = 1 ] && ok "both API ports listened at the same time" || bad "the API servers did not overlap"
for d in A B; do
  api=$IA; [ "$d" = B ] && api=$IB
  other=$IB; [ "$d" = B ] && other=$IA
  [ "$(cat "$tmp/$d/logs/rc" 2>/dev/null)" = 0 ] && ok "run $d passed" || bad "run $d failed (see its log: $(tail -5 "$tmp/$d/logs/run.log" | tr '\n' ' '))"
  grep -q ":$api," "$tmp/$d/logs/server.log" && ok "run $d server is on its own API port $api" || bad "run $d server port line missing"
  grep -q ":$other" "$tmp/$d/logs/server.log" && bad "run $d log names the other API port" || ok "run $d log never names the other API port"
  n="$(grep -c ' api GET /api/loan/:address ' "$tmp/$d/logs/server.log")"
  [ "$n" -ge 2 ] && ok "run $d API served $n loan requests" || bad "run $d API served $n loan requests, wanted at least 2"
  w="$(grep -c ' api GET /api/weekend/:address ' "$tmp/$d/logs/server.log")"
  [ "$w" -ge 1 ] && ok "run $d API served $w weekend request(s)" || bad "run $d API served no weekend request"
  if grep " api " "$tmp/$d/logs/server.log" | grep -q "0x"; then bad "run $d: an API log line carries an address"; else ok "run $d: no API log line carries an address"; fi
  check_run_requests "$d" "$tmp/$d"
done
# each run has its own perp stub on 127.0.0.1, on 8700 + N (the API port plus 620), and it logged that address
for d in A B; do
  api=$IA; [ "$d" = B ] && api=$IB
  stub=$((api + 620))
  grep -q "perpstub on 127.0.0.1:$stub\$" "$tmp/$d/logs/perpstub.log" && ok "run $d perp stub is on 127.0.0.1:$stub" || bad "run $d perp stub line missing for port $stub"
  grep -q "^Guard reads warmed for 4 loans in " "$tmp/$d/logs/run.log" && ok "run $d warmed the guard read of each staged loan before the browser" || bad "run $d did not warm the guard reads (the first cold read can pass the page call limit)"
done
# the access log is a test-run flag: only page-path.sh sets it, and it never prints an address
grep -rl 'TUTELA_ACCESS_LOG' "$repo/scripts" "$repo/backend" "$repo/web" --include='*' -I 2>/dev/null | grep -v node_modules | sort | tr '\n' ' ' > "$tmp/flag.txt"
for f in scripts/page-path.sh backend/cmd/server/main.go; do grep -q "$repo/$f" "$tmp/flag.txt" || bad "$f does not mention TUTELA_ACCESS_LOG"; done
[ "$(wc -w < "$tmp/flag.txt" | tr -d ' ')" = 2 ] && ok "TUTELA_ACCESS_LOG appears only in page-path.sh and the server main" || bad "TUTELA_ACCESS_LOG appears in: $(cat "$tmp/flag.txt")"
exit $fail
