#!/usr/bin/env bash
# The deploy load check, local only (no network, no real node): the server's own RPC wiring and API handler against two stub nodes that answer 429 above a rate.
# Usage: scripts/load-check.sh <variant name> [limit requests per second per node, default 25]
# Other settings by environment: TUTELA_LOADCHECK_LATENCY (for example 50-100, in ms) and TUTELA_LOADCHECK_NODES (1 or 2).
# It writes logs/loadcheck/loadcheck-<variant>.json and runs about two and a half minutes. It starts no server process and leaves nothing running.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
variant="${1:-run}"
export TUTELA_LOADCHECK=1 TUTELA_LOADCHECK_VARIANT="$variant" TUTELA_LOADCHECK_LIMIT="${2:-25}" TUTELA_LOADCHECK_OUT="$root/logs/loadcheck"
go -C "$root/backend" test ./cmd/server -run TestLoadCheck -count=1 -timeout 10m -v
