#!/usr/bin/env bash
# Test: a failing isolation run keeps its logs and names each non-200 request. No fork: it feeds the helpers a
# stubbed server log with one 500 and one 401, then a clean log.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
. "$here/page-isolation-lib.sh"
fail=0; out=""
ok() { out+="ok: $1"$'\n'; }
bad() { out+="FAIL: $1"$'\n'; }
t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
mkdir -p "$t/A/logs" "$t/B/logs" "$t/kept"
printf '%s\n' '2026-12-03T00:00:00Z api GET /api/loan/:address 200' \
  '2026-12-03T00:00:01Z api GET /api/weekend/:address 500' \
  '2026-12-03T00:00:02Z api POST /api/protect/:address 401' > "$t/A/logs/server.log"
printf '%s\n' '2026-12-03T00:00:00Z api GET /api/loan/:address 200' > "$t/B/logs/server.log"
echo "perp stub log" > "$t/A/logs/perpstub.log"; echo "web log" > "$t/B/logs/web.log"

check_run_requests A "$t/A"; check_run_requests B "$t/B"
printf '%s' "$out" | grep -q 'FAIL: run A: 2 API request(s) not 200: run A GET /api/weekend/:address 500;run A POST /api/protect/:address 401;' && echo "ok: failure line names method, path and status of each non-200 request" || { echo "FAIL: failure line: $out"; fail=1; }
printf '%s' "$out" | grep -q 'ok: run B: every API request is a 200' && echo "ok: a clean run passes" || { echo "FAIL: clean run: $out"; fail=1; }

# A 499 (the page cancelled its own read) is listed with a count and does not fail; a 502 beside it still fails.
mkdir -p "$t/C/logs" "$t/D/logs"
printf '%s\n' '2026-12-03T00:00:00Z api GET /api/loan/:address 200' '2026-12-03T00:00:01Z api GET /api/after/:address 499' \
  '2026-12-03T00:00:02Z api GET /api/after/:address 499' > "$t/C/logs/server.log"
printf '%s\n' '2026-12-03T00:00:01Z api GET /api/after/:address 499' '2026-12-03T00:00:02Z api GET /api/after/:address 502' > "$t/D/logs/server.log"
out=""; check_run_requests C "$t/C"; check_run_requests D "$t/D"
printf '%s' "$out" | grep -q 'ok: run C: every API request is a 200 or a 499 .*2 closed by the page' && echo "ok: a run with only 499s passes and lists the count" || { echo "FAIL: 499-only run: $out"; fail=1; }
printf '%s' "$out" | grep -q 'FAIL: run D: 1 API request(s) not 200: run D GET /api/after/:address 502;' && echo "ok: a 502 beside a 499 still fails, and the 499 is not in the failure list" || { echo "FAIL: 502 run: $out"; fail=1; }
[ "$(cat "$t/C/logs/client-closed-requests.txt")" = "$(printf 'GET /api/after/:address 499\nGET /api/after/:address 499')" ] && echo "ok: the 499 list is kept in the run folder" || { echo "FAIL: 499 list file"; fail=1; }

# A 499 whose read ran longer than the server's 25 s read deadline means the deadline did not cover that path: it fails. A short one does not.
mkdir -p "$t/E/logs" "$t/F/logs"
printf '%s\n' '2026/12/03 00:00:01.000000 client closed request after 26000ms' '2026/12/03 00:00:01.000100 api GET /api/after/:address 499' > "$t/E/logs/server.log"
printf '%s\n' '2026/12/03 00:00:01.000000 client closed request after 24999ms' '2026/12/03 00:00:01.000100 api GET /api/after/:address 499' > "$t/F/logs/server.log"
out=""; check_run_requests E "$t/E"; check_run_requests F "$t/F"
printf '%s' "$out" | grep -q 'FAIL: run E: .*closed after 26000ms' && echo "ok: a 499 that ran 26 s fails the run" || { echo "FAIL: long 499: $out"; fail=1; }
printf '%s' "$out" | grep -q 'ok: run F: every API request is a 200 or a 499' && echo "ok: a 499 that ran under 25 s passes" || { echo "FAIL: short 499: $out"; fail=1; }

msg="$(keep_failed_logs "$t" "$t/kept")"
dest="${msg##* in }"
[ -d "$dest" ] && echo "ok: kept folder exists and is printed" || { echo "FAIL: kept folder missing: $msg"; fail=1; }
for f in A/server.log A/perpstub.log A/non-200-requests.txt B/server.log B/web.log; do
  [ -s "$dest/$f" ] && echo "ok: kept $f" || { echo "FAIL: kept folder lacks $f"; fail=1; }
done
exit $fail
