#!/usr/bin/env bash
# Test: two page-path runs at once, in two checkouts on two fork ports, each page reaches only its own API.
# Heavy: two mainnet forks (needs BASE_RPC_URL; the fork source is never printed), two builds, two page runs. Not part of
# the quick set. It copies the committed and edited tracked files of this checkout; run it after you commit or stage.
# Proof: every API request is logged by the API server it reached (method, route pattern, status; no address, no header, no query). The two
# runs use different shared secrets, so a request that reached the other run's API would be refused with 401 and logged
# there. The test asserts, for each run: its server log names its own API port, holds loan requests, and every request
# line is a 200; and that both API ports listened at the same time.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
[ -n "${BASE_RPC_URL:-}" ] || { echo "BASE_RPC_URL is not set: page-isolation test not run"; exit 1; }
A=8670 B=8671   # web ports 3070 and 3071, API ports 8150 and 8151
tmp="$(mktemp -d)"
cleanup() { trap '' INT TERM; rm -rf "$tmp"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
fail=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
for p in $A $B 3070 3071 8150 8151; do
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
both=0
while kill -0 $pa 2>/dev/null || kill -0 $pb 2>/dev/null; do
  if [ -n "$(lsof -nP -iTCP:8150 -sTCP:LISTEN -t 2>/dev/null)" ] && [ -n "$(lsof -nP -iTCP:8151 -sTCP:LISTEN -t 2>/dev/null)" ]; then both=1; fi
  sleep 0.3
done
wait $pa $pb 2>/dev/null
[ "$both" = 1 ] && ok "both API ports listened at the same time" || bad "the API servers did not overlap"
for d in A B; do
  api=8150; [ "$d" = B ] && api=8151
  other=8151; [ "$d" = B ] && other=8150
  [ "$(cat "$tmp/$d/logs/rc" 2>/dev/null)" = 0 ] && ok "run $d passed" || bad "run $d failed (see its log: $(tail -5 "$tmp/$d/logs/run.log" | tr '\n' ' '))"
  grep -q ":$api," "$tmp/$d/logs/server.log" && ok "run $d server is on its own API port $api" || bad "run $d server port line missing"
  grep -q ":$other" "$tmp/$d/logs/server.log" && bad "run $d log names the other API port" || ok "run $d log never names the other API port"
  n="$(grep -c ' api GET /api/loan/:address ' "$tmp/$d/logs/server.log")"
  [ "$n" -ge 2 ] && ok "run $d API served $n loan requests" || bad "run $d API served $n loan requests, wanted at least 2"
  if grep " api " "$tmp/$d/logs/server.log" | grep -q "0x"; then bad "run $d: an API log line carries an address"; else ok "run $d: no API log line carries an address"; fi
  nonok="$(grep ' api ' "$tmp/$d/logs/server.log" | grep -vc ' 200$')"
  [ "$nonok" = 0 ] && ok "run $d: every API request is a 200 (none refused for a wrong secret)" || bad "run $d: $nonok API request(s) not 200"
done
# the access log is a test-run flag: only page-path.sh sets it, and it never prints an address
grep -rl 'TUTELA_ACCESS_LOG' "$repo/scripts" "$repo/backend" "$repo/web" --include='*' -I 2>/dev/null | grep -v node_modules | sort | tr '\n' ' ' > "$tmp/flag.txt"
for f in scripts/page-path.sh backend/cmd/server/main.go; do grep -q "$repo/$f" "$tmp/flag.txt" || bad "$f does not mention TUTELA_ACCESS_LOG"; done
[ "$(wc -w < "$tmp/flag.txt" | tr -d ' ')" = 2 ] && ok "TUTELA_ACCESS_LOG appears only in page-path.sh and the server main" || bad "TUTELA_ACCESS_LOG appears in: $(cat "$tmp/flag.txt")"
exit $fail
