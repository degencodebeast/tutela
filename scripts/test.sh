#!/usr/bin/env bash
# Run the contract and server tests on the local fork, and type-check the page.
# Needs scripts/start-fork.sh and scripts/deploy-fork.sh first, on the same FORK_PORT (8545 when unset; see
# scripts/fork-port.sh). The forge fork tests read FORK_PORT through contracts/test/fork/ForkPort.sol (which checks it itself); it is also
# checked and exported here first. A test that fails by timeout runs once more, alone (scripts/run-test.sh); both runs are logged.
# The page path is scripts/page-path.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/forge-jobs.test.sh
. scripts/fork-port.sh
fork_port_check || exit 1
echo "== contract tests (seam 1, fork) on port $FORK_PORT"
# -j 1: after deploy-fork.sh the reads are historical, and Anvil 1.7.1 deadlocks on parallel uncached ones.
forge_status=0
forge test -j 1 || forge_status=$?
if ! cast block-number --rpc-timeout 5 --rpc-url "http://127.0.0.1:${FORK_PORT}" >/dev/null 2>&1; then
  echo "fork deadlocked: run forge with -j 1 after deploy-fork" >&2
  exit 1
fi
[ "$forge_status" = 0 ] || exit "$forge_status"
echo "== server and keeper tests (seam 2, fork)"
# The keeper package alone takes about 17 minutes on a fork (12 scenarios, each with cold swaps), above go test's default
# 10 minute limit, so the limit is 35 minutes: about twice the measured time, never unlimited. The time of each package
# is printed below, so growth shows. If the keeper package passes 20 minutes, report it before raising the limit.
go_status=0
scripts/run-test.sh go-test bash -c 'cd backend && go vet ./... && go test -count=1 -p 1 -timeout 35m ./...' || go_status=$?
echo "== time of each package"
grep -hE '^(ok|FAIL)[[:space:]]' logs/go-test.2.log logs/go-test.1.log 2>/dev/null | awk '!seen[$2]++' || true
[ "$go_status" = 0 ] || exit "$go_status"
echo "== page type check and unit tests"
scripts/run-test.sh web-test bash -c 'cd web && npm run --silent typecheck && npm run --silent test'
