#!/usr/bin/env bash
# Run the contract and server tests on the local fork, and type-check the page.
# Needs scripts/start-fork.sh and scripts/deploy-fork.sh first. The page path is scripts/page-path.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== contract tests (seam 1, fork)"
forge test
echo "== server and keeper tests (seam 2, fork)"
(cd backend && go vet ./... && go test -count=1 -p 1 ./...)
echo "== page type check and unit tests"
(cd web && npm run --silent typecheck && npm run --silent test)
