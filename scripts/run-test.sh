#!/usr/bin/env bash
# Run one test command; if it fails by timeout, run it once more, alone, before the failure counts.
# Usage: scripts/run-test.sh <name> <command...>
# Both runs are logged: logs/<name>.1.log and logs/<name>.2.log. The test and its limits are not changed.
# The lines of the first log that name the timeout (for go test, the "running tests" list with the test name) go to
# logs/<name>.timeouts.log and to the screen, so the rerun says which test timed out.
# A failure with no timeout text in its log counts at once, with no second run.
set -uo pipefail
cd "$(dirname "$0")/.."
name="${1:?usage: scripts/run-test.sh <name> <command...>}"; shift
mkdir -p logs
rm -f "logs/$name.1.log" "logs/$name.2.log" "logs/$name.timeouts.log"
"$@" > "logs/$name.1.log" 2>&1 < /dev/null; rc=$?
if [ "$rc" != 0 ] && grep -qiE 'timed out|timeout' "logs/$name.1.log"; then
  grep -iE -A3 'timed out|timeout' "logs/$name.1.log" | head -n 20 > "logs/$name.timeouts.log"
  echo "$name: failed by timeout; running it once more, alone (first log: logs/$name.1.log). Timed out:" >&2
  sed 's/^/  /' "logs/$name.timeouts.log" >&2
  "$@" > "logs/$name.2.log" 2>&1 < /dev/null; rc=$?
  tail -n 15 "logs/$name.2.log"
  echo "$name: second run exit code $rc (logs/$name.2.log)." >&2
else
  tail -n 15 "logs/$name.1.log"
fi
exit "$rc"
