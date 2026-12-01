# Memory floor for a heavy job (a fork session, a fuzz or invariant run, a full build or the verify skill).
# Source this file and call wait_for_memory before the job starts. It waits on memory only, never on another job.
#
# HEAVY_MEM_FLOOR_MB is the one setting for the floor; the controller raises it here (or in the environment).
# Available memory is free pages plus inactive pages from vm_stat. Free pages alone read low on macOS, because the
# system keeps memory in use as cache on purpose; inactive pages hold cache that the system gives back without swapping.
HEAVY_MEM_FLOOR_MB="${HEAVY_MEM_FLOOR_MB:-2048}"

mem_available_mb() {
  vm_stat | awk '
    /page size of/ { for (i = 1; i <= NF; i++) if ($i == "of") size = $(i + 1) }
    /^Pages free:/ { gsub(/\./, "", $3); free = $3 }
    /^Pages inactive:/ { gsub(/\./, "", $3); inactive = $3 }
    END { printf "%d\n", (free + inactive) * size / 1048576 }'
}

wait_for_memory() {
  if ! [[ "$HEAVY_MEM_FLOOR_MB" =~ ^[0-9]+$ ]]; then
    echo "HEAVY_MEM_FLOOR_MB must be a whole number of megabytes." >&2
    return 1
  fi
  if ! command -v vm_stat >/dev/null 2>&1; then
    echo "vm_stat not found: memory floor not checked." >&2
    return 0
  fi
  local avail
  while :; do
    avail="$(mem_available_mb)"
    [ "$avail" -ge "$HEAVY_MEM_FLOOR_MB" ] && return 0
    echo "memory: ${avail} MB free or inactive, floor ${HEAVY_MEM_FLOOR_MB} MB; checking again in ${HEAVY_MEM_POLL_SECS:-60} s" >&2
    sleep "${HEAVY_MEM_POLL_SECS:-60}"
  done
}
