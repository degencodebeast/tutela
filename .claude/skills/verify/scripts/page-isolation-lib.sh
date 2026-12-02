#!/usr/bin/env bash
# Helpers for page-isolation.test.sh: the per-run request check and the keep-on-failure copy.
# Sourced; it expects ok() and bad() from the caller.

# non_200_requests <server.log>: one line per API request that was not a 200, as "METHOD PATH STATUS".
non_200_requests() {
  grep ' api ' "$1" 2>/dev/null | grep -v ' 200$' | sed -E 's/^.* api ([A-Z]+) (.*) ([0-9]+)$/\1 \2 \3/'
}

# check_run_requests <run name> <run dir>: every API request of the run is a 200; the failure names each one that is not.
# The list is also written to <run dir>/logs/non-200-requests.txt (the run's own request list).
check_run_requests() {
  local d="$1" dir="$2" list n
  list="$(non_200_requests "$dir/logs/server.log")"
  printf '%s\n' "$list" | sed '/^$/d' > "$dir/logs/non-200-requests.txt"
  n="$(sed -n '$=' "$dir/logs/non-200-requests.txt")"; n="${n:-0}"
  if [ "$n" = 0 ]; then
    ok "run $d: every API request is a 200 (none refused for a wrong secret)"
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
  echo "page-isolation: failing run's logs kept in $dest"
}
