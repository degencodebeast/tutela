#!/usr/bin/env bash
# The end of every e2e run, on every exit path: rewrite the run's output folders with the fork source removed, then count what is left.
# Usage: scripts/capture-finish.sh <folder>...   Exit 0 = clean, 1 = a scrub error, 3 = a hit or an unreadable file (the count prints
# paths and numbers only). TUTELA_CAPTURE_SCRUB=off skips the scrub (test only: it proves the count fails without it).
cd "$(dirname "$0")/.." || exit 1
export NODE_NO_WARNINGS=1
rc=0
if [ "${TUTELA_CAPTURE_SCRUB:-on}" != off ]; then node scripts/capture-scrub.mjs scrub "$@" || rc=1; fi
node scripts/capture-scrub.mjs count "$@" || rc=3
exit "$rc"
