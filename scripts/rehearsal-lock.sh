#!/usr/bin/env bash
# The one narrow lock: rehearsal 22 and the final gate run share deploy addresses and config, so only one owner at a time.
# Usage: scripts/rehearsal-lock.sh acquire <owner> | release <owner>
# acquire refuses at once when the lock exists (it never waits). release removes the lock only for the owner that took it.
set -uo pipefail
cd "$(dirname "$0")/.."
LOCK="${REHEARSAL_LOCK_DIR:-$(git rev-parse --git-common-dir)/../.worktrees/REHEARSAL.lock}"
cmd="${1:-}" owner="${2:-}"
if [ -z "$owner" ] || ! [[ "$cmd" =~ ^(acquire|release)$ ]]; then
  echo "usage: scripts/rehearsal-lock.sh acquire|release <owner>" >&2
  exit 2
fi
case "$cmd" in
  acquire)
    mkdir -p "$(dirname "$LOCK")"
    if mkdir "$LOCK" 2>/dev/null; then
      printf '%s\n' "$owner" > "$LOCK/owner"
      echo "REHEARSAL.lock taken by $owner."
    else
      echo "REHEARSAL.lock held by $(cat "$LOCK/owner" 2>/dev/null || echo unknown)." >&2
      exit 1
    fi ;;
  release)
    if [ ! -d "$LOCK" ]; then echo "REHEARSAL.lock is not held." >&2; exit 1; fi
    if [ "$(cat "$LOCK/owner" 2>/dev/null)" != "$owner" ]; then
      echo "REHEARSAL.lock is held by $(cat "$LOCK/owner" 2>/dev/null || echo unknown), not $owner; left alone." >&2
      exit 1
    fi
    rm -rf "$LOCK"
    echo "REHEARSAL.lock released by $owner." ;;
esac
