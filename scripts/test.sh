#!/usr/bin/env bash
# Run the contract and server tests on the local fork, and type-check the page.
# Needs scripts/start-fork.sh and scripts/deploy-fork.sh first. The page path is scripts/page-path.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/forge-jobs.test.sh
echo "== contract tests (seam 1, fork)"
# -j 1: after deploy-fork.sh the reads are historical, and Anvil 1.7.1 deadlocks on parallel uncached ones.
forge_status=0
forge test -j 1 || forge_status=$?
if ! cast block-number --rpc-timeout 5 --rpc-url http://127.0.0.1:8545 >/dev/null 2>&1; then
  echo "fork deadlocked: run forge with -j 1 after deploy-fork" >&2
  exit 1
fi
[ "$forge_status" = 0 ] || exit "$forge_status"
echo "== server and keeper tests (seam 2, fork)"
(cd backend && go vet ./... && go test -count=1 -p 1 ./...)
echo "== page type check and unit tests"
(cd web && npm run --silent typecheck && npm run --silent test)
