#!/usr/bin/env bash
# The demo staging command: beats 1 to 6 of the demo on a local Anvil fork of Base, through the real guard, server, page and keeper.
# It is the rehearsal's own start (scripts/rehearsal.sh: fork, deploy, build, server, REHEARSAL.lock taken at the start and released on
# every exit path) with the demo walk (web/rehearsal/demo.spec.ts) in place of the rehearsal walk. Beats 3 and 4 are one loan and one
# fall: a fork snapshot before the guard is set up lets beat 4 replay the same loan and the same fall with no guard, ending in a real
# liquidation call on the fork. Every screen carries "Replay on a copy of Base", checked on each one.
# Usage: scripts/demo-stage.sh
#   FORK_PORT            8624 by default (web 3024, API 8104, stub 8724); any port the fork rule allows.
#   REHEARSAL_UNPINNED=1 fork from the latest block (label the run so).
# Prints the narration lines (receipt values, health factors, transaction hashes) after the run, written the way the page writes them,
# and the run record (run id, block, date, the raw value of every figure). Record the voice from the lines your own staging run prints.
#   DEMO_RUN_ID          the run id (default stage-<date>-<HHMM> in UTC). Needs BASE_RPC_URL (never printed).
set -uo pipefail
cd "$(dirname "$0")/.."
export FORK_PORT="${FORK_PORT-8624}"
export REHEARSAL_DEMO=1
export REHEARSAL_OWNER="${REHEARSAL_OWNER:-demo-stage-$$}"
rm -f logs/demo-narration.txt logs/demo-run.json logs/demo-*.png
./scripts/rehearsal.sh
rc=$?
if [ -s logs/demo-narration.txt ]; then
  echo "--- narration"
  cat logs/demo-narration.txt
  echo "--- screenshots in logs/demo-*.png"
fi
if [ -s logs/demo-run.json ]; then
  echo "--- run record (logs/demo-run.json): add its entry to docs/demo/runs.json under its run id"
  cat logs/demo-run.json
fi
if [ "$rc" = 0 ]; then echo "demo staging: PASS"; else echo "demo staging: FAIL (logs in logs/)"; fi
exit "$rc"
