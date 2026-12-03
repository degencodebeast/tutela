#!/usr/bin/env bash
# Helpers for page-isolation.test.sh: the per-run request check and the keep-on-failure copy.
# Sourced; it expects ok() and bad() from the caller.

# non_200_requests <server.log>: one line per API request that was not a 200 and not a 499, as "METHOD PATH STATUS".
# A 499 is a request the page cancelled itself (the server saw its context cancelled); client_closed_requests lists those.
non_200_requests() {
  grep ' api ' "$1" 2>/dev/null | grep -v ' 200$' | grep -v ' 499$' | sed -E 's/^.* api ([A-Z]+) (.*) ([0-9]+)$/\1 \2 \3/'
}
# long_client_closed <server.log> <limit ms>: the "client closed request after Nms" lines of reads that ran at least the limit. The server ends a read
# itself at 25 s (502), so a 499 that long means the deadline did not cover that path.
long_client_closed() {
  sed -nE 's/^.*client closed request after ([0-9]+)ms$/\1/p' "$1" 2>/dev/null | awk -v lim="$2" '$1 >= lim { print $1 }'
}
client_closed_requests() {
  grep ' api ' "$1" 2>/dev/null | grep ' 499$' | sed -E 's/^.* api ([A-Z]+) (.*) ([0-9]+)$/\1 \2 \3/'
}

# check_run_requests <run name> <run dir>: every API request of the run is a 200; the failure names each one that is not.
# The list is also written to <run dir>/logs/non-200-requests.txt (the run's own request list). A 499 (a read the page cancelled itself) is listed with its
# count in client-closed-requests.txt and does not fail the run; any other status, any 5xx included, does.
check_run_requests() {
  local d="$1" dir="$2" list n c long
  list="$(non_200_requests "$dir/logs/server.log")"
  printf '%s\n' "$list" | sed '/^$/d' > "$dir/logs/non-200-requests.txt"
  n="$(sed -n '$=' "$dir/logs/non-200-requests.txt")"; n="${n:-0}"
  client_closed_requests "$dir/logs/server.log" > "$dir/logs/client-closed-requests.txt"
  c="$(sed -n '$=' "$dir/logs/client-closed-requests.txt")"; c="${c:-0}"
  long="$(long_client_closed "$dir/logs/server.log" 25000 | head -n 1)"
  if [ -n "$long" ]; then
    bad "run $d: a read closed after ${long}ms, over the 25 s server deadline: the deadline does not cover that path"
  elif [ "$n" = 0 ] && [ "$c" = 0 ]; then
    ok "run $d: every API request is a 200 (none refused for a wrong secret)"
  elif [ "$n" = 0 ]; then
    ok "run $d: every API request is a 200 or a 499 ($c closed by the page, listed in client-closed-requests.txt, not failures)"
  else
    bad "run $d: $n API request(s) not 200: $(sed "s/^/run $d /" "$dir/logs/non-200-requests.txt" | tr '\n' ';')"
  fi
}

# keep_failed_logs <tmp dir> <kept parent dir>: copy the logs of both runs to a new folder and print its path.
keep_failed_logs() {
  local tmp="$1" parent="$2" dest d
  dest="$parent/page-isolation-$(date -u +%Y%m%dT%H%M%SZ)-$$"
  mkdir -p "$dest" || return 1
  for d in A B; do
    [ -d "$tmp/$d/logs" ] && cp -R "$tmp/$d/logs" "$dest/$d"
  done
  echo "page-isolation: logs of both runs kept in $dest"
}
