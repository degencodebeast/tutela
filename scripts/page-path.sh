#!/usr/bin/env bash
# Walking path through the page on the local fork: stage loans, turn the real guard on for one of them and let the
# real keeper protect it once, start the API server, then drive the page with Playwright. Needs scripts/start-fork.sh and
# scripts/deploy-fork.sh first.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
export TUTELA_ROOT="$ROOT"
SERVER_PID= STUB_PID=
KEEPER_KEY_FILE=
# On every exit path (also a failed or killed run): stop the servers, then scrub the run's output folders of the fork source and count what
# is left. A hit fails the run (exit 3). The e2e output is redacted as it is written, and it is the only output of this script that can carry the fork source.
finish() {
  local rc=$?
  trap - EXIT
  kill ${SERVER_PID:-} ${STUB_PID:-} 2>/dev/null || true
  wait ${SERVER_PID:-} ${STUB_PID:-} 2>/dev/null || true
  # The keeper's key file is deleted by Go code on every exit path (it is already gone after a normal run).
  if [ -n "${KEEPER_KEY_FILE:-}" ] && [ -e "$KEEPER_KEY_FILE" ]; then backend/bin/stage -remove-keeper-key "$KEEPER_KEY_FILE" >&2 || true; fi
  if ! scripts/capture-finish.sh "$ROOT/logs" "$ROOT/web/test-results" "$ROOT/web/playwright-report" >&2; then [ "$rc" = 0 ] && rc=3; fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
. scripts/fork-port.sh
fork_page_ports || exit 1   # FORK_PORT checked first; then TUTELA_WEB_PORT (3000 + N) and TUTELA_API_PORT (8080 + N)
# Every server start fails loudly on a bound port: refuse to run when either port has a listener (a listener there is
# another run's, and the page would talk to the wrong API).
# The perp price stub (weekend line) takes 8700 + N on 127.0.0.1, N = FORK_PORT - 8600: the API port plus 620. The range
# collides with no fork (86NN), web (30NN) or API (80NN, 81NN) port.
TUTELA_PERP_STUB_PORT=$((TUTELA_API_PORT + 620))
for p in "$TUTELA_WEB_PORT" "$TUTELA_API_PORT" "$TUTELA_PERP_STUB_PORT"; do
  busy="$(lsof -nP -iTCP:"$p" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true)"
  if [ -n "$busy" ]; then echo "port $p busy: pid $busy" >&2; exit 1; fi
done
export TUTELA_RPC_URL="http://127.0.0.1:${FORK_PORT}"
export TUTELA_SERVER_RPC_URL="$TUTELA_RPC_URL"
export TUTELA_KEEPER_RPC_URL="$TUTELA_RPC_URL"
# Local-only throwaway bearer token; the real value is set on the hosts.
TUTELA_API_TOKEN="$(openssl rand -hex 16)"
export TUTELA_API_TOKEN
# Local run: no Vercel, so the page server takes its country from this server-only value.
export TUTELA_DEV_COUNTRY="DE"
# Test runs only: the API server logs method, route pattern and status per request (no address, no header, no query).
export TUTELA_ACCESS_LOG=1
export TUTELA_SERVER_ADDR="127.0.0.1:${TUTELA_API_PORT}"
export TUTELA_API_URL="http://127.0.0.1:${TUTELA_API_PORT}"

(cd backend && go build -o bin/ ./cmd/...)
STAGED_BORROWER="$(backend/bin/stage)"
export STAGED_BORROWER
echo "Staged loan: $STAGED_BORROWER"
# A second loan, on Anvil dev account 3, for the loan page controls: that spec changes its loan, so it must not use the first.
STAGED_GUARD_BORROWER="$(backend/bin/stage -borrower 0x90F79bf6EB2c4f870365E785982E1f101E93b906)"
export STAGED_GUARD_BORROWER
echo "Staged loan for the loan page controls: $STAGED_GUARD_BORROWER"
# A new borrower for the borrow screen, on Anvil dev account 4: stand-in NVDAc in its wallet, no deposit, no debt.
STAGED_BORROW_ACCOUNT="$(backend/bin/stage -borrower 0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65 -wallet-stock 1000000000)"
export STAGED_BORROW_ACCOUNT
echo "Staged wallet for the borrow screen: $STAGED_BORROW_ACCOUNT"
# The loan the keeper protects, on Anvil dev account 5: armed with the real guard (the page's default rule and the three
# approvals, with no signature), then protected once. A separate loan, because a real protect raises the health factor and
# the other page tests read STAGED_BORROWER at its staged value.
STAGED_PROTECTED="$(backend/bin/stage -arm -borrower 0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc)"
export STAGED_PROTECTED
echo "Staged loan with the guard on: $STAGED_PROTECTED"
# The real keeper, one cycle. Its key is a fresh random key made for this run in a 0400 file (no key in any source file) and
# its account is funded on the fork. The keeper finds the armed loan from the guard's RuleSet event.
KEEPER_KEY_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tutela-keeper-key-XXXXXX")"
KEEPER_KEY_FILE="$KEEPER_KEY_DIR/keeper.key"
export KEEPER_KEY_FILE
backend/bin/stage -keeper-key-file "$KEEPER_KEY_FILE" > /dev/null
KEEPER_OUT="$(backend/bin/keeper -once)"
backend/bin/stage -remove-keeper-key "$KEEPER_KEY_FILE"   # the key file is deleted by Go code
KEEPER_KEY_FILE=
echo "$KEEPER_OUT"
echo "$KEEPER_OUT" | grep -qi "$STAGED_PROTECTED: protected" || { echo "the keeper did not protect the staged loan" >&2; exit 1; }

# The weekend line fetches perp prices on the server side. No run calls the real API: a local stub serves the recorded
# answer on 127.0.0.1, and the server, in fork mode only, takes its address and a fixed paused-feed clock (the feeds are
# closed on any day the run happens). The stub refuses a busy port itself.
backend/bin/perpstub -fixture backend/internal/weekend/testdata/metaAndAssetCtxs.json -port "$TUTELA_PERP_STUB_PORT" -omit NVDA > logs/perpstub.log 2>&1 &
STUB_PID=$!
for _ in $(seq 1 30); do
  kill -0 "$STUB_PID" 2>/dev/null || { echo "perp stub exited at start (see logs/perpstub.log)" >&2; exit 1; }
  grep -q "perpstub on" logs/perpstub.log && break
  sleep 0.2
done
grep -q "perpstub on" logs/perpstub.log || { echo "perp stub did not start" >&2; kill "$STUB_PID" 2>/dev/null || true; exit 1; }
export TUTELA_PERP_API_URL="http://127.0.0.1:${TUTELA_PERP_STUB_PORT}"
# Thanksgiving 2026, noon in New York: the feeds are paused and the Chainlink feeds (last update at the pinned block) are
# about 17.5 h old, inside the feed age limit, so the Chainlink fallback shows live. The stub leaves NVDA out, so the
# staged loan's NVDAc takes the Chainlink price and the other 7 stocks take the perp price.
# TUTELA_VERIFY_NOW picks another fixed clock for one run (fork only; the server ignores TUTELA_NOW on mainnet).
export TUTELA_NOW="${TUTELA_VERIFY_NOW:-2026-11-26T17:00:00Z}"

# A local Anvil fork has no provider rate limit: the server's outgoing pace (default 8 a second per node, for paid nodes) only slows
# the fork's pages here. This sets the pace for this fork run, not any test time limit.
export TUTELA_SERVER_RPC_MAX_RPS=1000
backend/bin/server > logs/server.log 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 30); do
  # The server must be our own process: if it exited (for example on a bound port), stop here, loudly.
  kill -0 "$SERVER_PID" 2>/dev/null || { echo "server exited at start (see logs/server.log)" >&2; exit 1; }
  curl -sf -o /dev/null -H "Authorization: Bearer $TUTELA_API_TOKEN" "$TUTELA_API_URL/api/loan/$STAGED_BORROWER" && break
  sleep 1
done

# The first guard read of a loan is a cold fork read: the fork fetches the contract state from its upstream. It took 7 s alone
# and passes the page's 10 s call limit when two forks warm up at once, so the page call was cut and the server logged a 502.
# Ask for each staged loan's guard read once here, with a long limit, before the browser starts.
warm_start=$SECONDS
for who in "$STAGED_BORROWER" "$STAGED_PROTECTED" "$STAGED_GUARD_BORROWER" "$STAGED_BORROW_ACCOUNT"; do
  curl -sf -o /dev/null --max-time 120 -H "Authorization: Bearer $TUTELA_API_TOKEN" "$TUTELA_API_URL/api/guard/$who" || { echo "guard warm-up read failed" >&2; exit 1; }
done
echo "Guard reads warmed for 4 loans in $((SECONDS - warm_start)) s"

. scripts/mem-floor.sh
wait_for_memory   # the production build in the next step is a heavy job
scripts/run-e2e.sh
