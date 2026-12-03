# Memory guard for a heavy job (a fork session, a fuzz or invariant run, a full build or the verify skill).
# Source this file and call wait_for_memory before the job starts. It waits on memory only, never on another job.
#
# HEAVY_MEM_FREE_PCT is the one setting; the controller raises it here (or in the environment). The job starts only when
# `memory_pressure` reports "System-wide memory free percentage" at this value or more. macOS adds and removes swap on
# demand, so swap is not a usable trigger; it is only logged
# (used and total, or unknown) when the job starts. If the output cannot be read, the guard fails closed: it waits and says why.
HEAVY_MEM_FREE_PCT="${HEAVY_MEM_FREE_PCT:-30}"

# Prints the free percentage as a whole number, or nothing when it cannot be read.
mem_free_pct() {
  memory_pressure 2>/dev/null | sed -n 's/^System-wide memory free percentage: *\([0-9][0-9]*\)%.*/\1/p' | head -n 1
}

# Prints "<used> of <total>" from `sysctl vm.swapusage`, or "unknown" when it cannot be read. Logged only, never a trigger.
mem_swap() {
  local line used total
  line="$(sysctl vm.swapusage 2>/dev/null)"
  total="$(printf '%s\n' "$line" | sed -n 's/.*total = *\([0-9.][0-9.]*[KMGT]\).*/\1/p')"
  used="$(printf '%s\n' "$line" | sed -n 's/.*used = *\([0-9.][0-9.]*[KMGT]\).*/\1/p')"
  if [ -n "$used" ] && [ -n "$total" ]; then echo "$used of $total"; else echo unknown; fi
}

wait_for_memory() {
  if ! [[ "$HEAVY_MEM_FREE_PCT" =~ ^[0-9]+$ ]]; then
    echo "HEAVY_MEM_FREE_PCT must be a whole number (percent)." >&2
    return 1
  fi
  local pct
  while :; do
    pct="$(mem_free_pct)"
    if [ -z "$pct" ]; then
      echo "memory: cannot read the free percentage from memory_pressure; waiting ${HEAVY_MEM_POLL_SECS:-60} s and checking again" >&2
    elif [ "$pct" -ge "$HEAVY_MEM_FREE_PCT" ]; then
      echo "memory: ${pct}% free, swap used $(mem_swap); the job starts" >&2
      return 0
    else
      echo "memory: ${pct}% free, the job needs ${HEAVY_MEM_FREE_PCT}%; checking again in ${HEAVY_MEM_POLL_SECS:-60} s" >&2
    fi
    sleep "${HEAVY_MEM_POLL_SECS:-60}"
  done
}
