#!/usr/bin/env bash
# Build the contracts, the Go server and keeper, and the page. Long output goes to logs/.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p logs
forge build > logs/forge-build.log 2>&1 || { tail -20 logs/forge-build.log >&2; exit 1; }
echo "contracts: built"
(cd backend && go build -o bin/ ./cmd/...) > logs/go-build.log 2>&1 || { tail -20 logs/go-build.log >&2; exit 1; }
echo "backend: built (backend/bin/server, keeper, stage)"
(cd web && npm run --silent build) > logs/web-build.log 2>&1 || { tail -30 logs/web-build.log >&2; exit 1; }
echo "web: built"
