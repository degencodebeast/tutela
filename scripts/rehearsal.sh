#!/usr/bin/env bash
# The end-to-end rehearsal: one command, on a local Anvil fork of Base, through the real guard, the shared config, the Go server,
# the page and the keeper binary. No stub stands in for any of them (the perp price stub only feeds the weekend line, as in the
# page path). Exit 0 only when every check below holds:
#   - the deployed guard code equals the Foundry build (scripts/check-deployed-code.sh);
#   - a direct call to the Go API without the shared secret fails with 401;
#   - the page walk passes (web/rehearsal/rehearsal.spec.ts): health page to loan page, consent box, setup with the estimate sentence,
#     a staged fall and a time jump past the TWAP window, the real keeper protects the page-created rule, the loan page shows that
#     transaction hash, the Builder Code ends the calldata (keeper and page), a stranger earns the tip, a tiny loan is rescued with
#     zero tip, a trigger above the health factor shows the warning and protect follows, revoke and a further fall give no protect,
#     repay and withdraw to zero debt, the borrow screen into guard setup, the weekend and gap panels on the health page;
#   - the US case of the region block passes on the same build;
#   - the recorded drill (logs/drill.json) equals the chain: the Receipt event of the keeper's protect, field by field;
#   - the keeper's transaction hash equals the hash in the drill and the page's receipt;
#   - the main loan ends with zero debt.
# Usage: scripts/rehearsal.sh
#   FORK_PORT            8622 by default (web 3022, API 8102, perp stub 8722); any port the fork rule allows.
#   REHEARSAL_UNPINNED=1 fork from the latest block instead of the pinned one (mainnet reads only through the fork); label the run so.
#   REHEARSAL_RECORD=1   after a green pinned run, save the checked drill as docs/drill/drill.json.
#   REHEARSAL_DEMO=1     run the demo staging walk (web/rehearsal/demo.spec.ts) instead of the rehearsal walk, and skip the drill checks; set by
#                        scripts/demo-stage.sh, which is the command to use.
#   REHEARSAL_OWNER      the name written in REHEARSAL.lock (default rehearsal-<pid>).
# Needs BASE_RPC_URL in the environment (the fork source; never printed). Takes REHEARSAL.lock, and releases it on every exit path.
set -uo pipefail
set -m
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
export TUTELA_ROOT="$ROOT"
export FORK_PORT="${FORK_PORT-8622}"
OWNER="${REHEARSAL_OWNER:-rehearsal-$$}"
UNPINNED="${REHEARSAL_UNPINNED:-}"
LOCKED=0 FORKED=0 FAILED=0 SERVER_PID="" STUB_PID="" KEEPER_KEY_FILE=""

step() { printf '%-40s' "$1"; }
green() { echo "green"; }
red() { echo "RED  ($1)"; FAILED=1; }

cleanup() {
  trap '' INT TERM
  [ -n "$SERVER_PID" ] && { kill -TERM -- "-$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; }
  [ -n "$STUB_PID" ] && { kill -TERM -- "-$STUB_PID" 2>/dev/null; wait "$STUB_PID" 2>/dev/null; }
  # The keeper's key file is deleted by Go code on every exit path (it is already gone after a normal run).
  if [ -n "$KEEPER_KEY_FILE" ] && [ -e "$KEEPER_KEY_FILE" ]; then backend/bin/stage -remove-keeper-key "$KEEPER_KEY_FILE" >&2 || true; fi
  if [ "$FORKED" = 1 ]; then
    ./scripts/stop-fork.sh >/dev/null 2>&1
    for _ in $(seq 1 50); do
      [ -z "$(lsof -nP -iTCP:"$FORK_PORT" -sTCP:LISTEN -t 2>/dev/null | head -n 1)" ] && break
      sleep 0.2
    done
  fi
  if [ -d logs ] && ! scripts/capture-finish.sh "$ROOT/logs" "$ROOT/web/test-results" "$ROOT/web/playwright-report" >&2; then FAILED=1; fi
  if [ "$LOCKED" = 1 ]; then ./scripts/rehearsal-lock.sh release "$OWNER" >&2 || FAILED=1; fi
}
trap 'rc=$?; cleanup; [ "$rc" = 0 ] && [ "$FAILED" != 0 ] && rc=1; exit $rc' EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
finish() {
  echo "---"
  if [ "$FAILED" = 0 ]; then echo "rehearsal: PASS${UNPINNED:+ (UNPINNED run at the latest block)}"; else echo "rehearsal: FAIL (logs in logs/)"; fi
  [ "$FAILED" = 0 ] || exit 1
  exit 0
}

mkdir -p logs
. scripts/fork-port.sh
. scripts/mem-floor.sh

step "rehearsal lock"
if ./scripts/rehearsal-lock.sh acquire "$OWNER" > logs/rehearsal-lock.log 2>&1; then LOCKED=1; green; else red "$(cat logs/rehearsal-lock.log)"; exit 1; fi

step "ports"
if ! fork_page_ports; then red "FORK_PORT is not allowed"; finish; fi
# The perp stub (weekend line) takes 8700 + N, N = FORK_PORT - 8600: the API port plus 620, as in scripts/page-path.sh.
STUB_PORT=$((TUTELA_API_PORT + 620))
for p in "$FORK_PORT" "$TUTELA_WEB_PORT" "$TUTELA_API_PORT" "$STUB_PORT"; do
  busy="$(lsof -nP -iTCP:"$p" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true)"
  if [ -n "$busy" ]; then red "port $p busy: pid $busy"; finish; fi
done
green; echo "  fork $FORK_PORT, web $TUTELA_WEB_PORT, API $TUTELA_API_PORT, stub $STUB_PORT"

step "fork source set"
if [ -n "${BASE_RPC_URL:-}" ]; then green; else red "BASE_RPC_URL not set"; finish; fi
step "memory guard"
if wait_for_memory 2> logs/rehearsal-memory.log; then green; tail -1 logs/rehearsal-memory.log | sed 's/^/  /'; else red "memory guard check failed"; finish; fi

step "fork start${UNPINNED:+ (latest block, UNPINNED)}"
FORKED=1
if [ -n "$UNPINNED" ]; then export FORK_LATEST=1; fi
if ./scripts/start-fork.sh < /dev/null > logs/rehearsal-fork.log 2>&1; then green; sed 's/^/  /' logs/rehearsal-fork.log; else red "$(cat logs/rehearsal-fork.log)"; finish; fi

step "guard deploy (FORK_FACTS values)"
if ./scripts/deploy-fork.sh > logs/rehearsal-deploy.log 2>&1; then green; tail -1 logs/rehearsal-deploy.log | sed 's/^/  /'; else red "see logs/rehearsal-deploy.log"; finish; fi

step "deployed code equals the Foundry build"
if ./scripts/check-deployed-code.sh > logs/rehearsal-code.log 2>&1; then green; sed 's/^/  /' logs/rehearsal-code.log; else red "see logs/rehearsal-code.log"; cat logs/rehearsal-code.log; finish; fi

export TUTELA_RPC_URL="http://127.0.0.1:${FORK_PORT}"
export TUTELA_SERVER_RPC_URL="$TUTELA_RPC_URL"
export TUTELA_KEEPER_RPC_URL="$TUTELA_RPC_URL"
TUTELA_API_TOKEN="$(openssl rand -hex 16)"   # a local throwaway; the real value is set on the hosts
export TUTELA_API_TOKEN
export TUTELA_DEV_COUNTRY="DE"
export TUTELA_SERVER_ADDR="127.0.0.1:${TUTELA_API_PORT}"
export TUTELA_API_URL="http://127.0.0.1:${TUTELA_API_PORT}"

step "build binaries"
wait_for_memory 2>/dev/null
if (cd backend && go build -o bin/ ./cmd/...) > logs/rehearsal-build.log 2>&1; then green; else red "see logs/rehearsal-build.log"; cat logs/rehearsal-build.log; finish; fi

step "keeper key (fresh, 0400, funded)"
KEEPER_KEY_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tutela-keeper-key-XXXXXX")"
KEEPER_KEY_FILE="$KEEPER_KEY_DIR/keeper.key"
export KEEPER_KEY_FILE
if backend/bin/stage -keeper-key-file "$KEEPER_KEY_FILE" > /dev/null 2> logs/rehearsal-key.log; then green; else red "see logs/rehearsal-key.log"; finish; fi

step "perp stub and server"
backend/bin/perpstub -fixture backend/internal/weekend/testdata/metaAndAssetCtxs.json -port "$STUB_PORT" -omit NVDA > logs/rehearsal-perpstub.log 2>&1 &
STUB_PID=$!
for _ in $(seq 1 30); do
  kill -0 "$STUB_PID" 2>/dev/null || break
  grep -q "perpstub on" logs/rehearsal-perpstub.log && break
  sleep 0.2
done
if ! grep -q "perpstub on" logs/rehearsal-perpstub.log; then red "perp stub did not start"; finish; fi
export TUTELA_PERP_API_URL="http://127.0.0.1:${STUB_PORT}"
# The weekend line needs a clock the feeds are paused on, and the pinned block's feeds are old at any real date; a latest-block run uses the real clock.
if [ -z "$UNPINNED" ]; then export TUTELA_NOW="${TUTELA_VERIFY_NOW:-2026-11-26T17:00:00Z}"; fi
# A local Anvil fork has no provider rate limit: the server's outgoing pace (default 8 a second per node, for paid nodes) only slows
# the fork's pages here. This sets the pace for this fork run, not any test time limit.
export TUTELA_SERVER_RPC_MAX_RPS=1000
backend/bin/server > logs/rehearsal-server.log 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 30); do
  kill -0 "$SERVER_PID" 2>/dev/null || { red "server exited at start (see logs/rehearsal-server.log)"; finish; }
  curl -sf -o /dev/null -H "Authorization: Bearer $TUTELA_API_TOKEN" "$TUTELA_API_URL/api/health/0x000000000000000000000000000000000000dEaD" --max-time 5 && break
  sleep 1
done
green

# A direct call to the Go API without the shared secret header must fail. The same route with the secret works (and warms the
# fork's guard reads: a cold fork read takes seconds, longer than the page's call limit).
step "API without the secret fails"
NOLOAN=0x000000000000000000000000000000000000dEaD
q42_ok=1 q42_codes=""
for route in "api/loan/$NOLOAN" "api/guard/$NOLOAN" "api/health/$NOLOAN"; do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$TUTELA_API_URL/$route")"
  q42_codes="$q42_codes $code"
  [ "$code" = 401 ] || q42_ok=0
done
with="$(curl -s -o /dev/null -w '%{http_code}' --max-time 120 -H "Authorization: Bearer $TUTELA_API_TOKEN" "$TUTELA_API_URL/api/loan/$NOLOAN")"
curl -s -o /dev/null --max-time 120 -H "Authorization: Bearer $TUTELA_API_TOKEN" "$TUTELA_API_URL/api/guard/$NOLOAN" || true
if [ "$q42_ok" = 1 ] && [ "$with" = 200 ]; then green; echo "  without the secret:${q42_codes} (want 401 each); with it: $with"; else red "without:${q42_codes}, with: $with"; fi

# The dev accounts the page wallet signs for (Anvil dev accounts 6, 7 and 8; public test keys held by Anvil, no key is read here).
export REHEARSAL_ACCOUNT_MAIN=0x976EA74026E726554dB657fA54763abd0C3a0aa9
export REHEARSAL_ACCOUNT_SECOND=0x14dC79964da2C08b23698B3D3cc7Ca32193d9955
export REHEARSAL_ACCOUNT_BORROW=0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f
export REHEARSAL_BIN="$ROOT/backend/bin"
export REHEARSAL_DRILL_OUT="$ROOT/logs/drill.json"
export REHEARSAL_UNPINNED="$UNPINNED"
rm -f logs/drill.json logs/keeper-*.log logs/rehearsal-*.png

# Warm the fork's reads behind the health page (health, weekend, gap) for the walk's address: a cold fork read costs seconds that a
# real node does not. Each route is called until it answers 200 (at most 3 tries); the time of each is logged. No test limit changes.
step "fork warm-up (health page routes)"
warm_ok=1 warm_times=""
for route in "api/health/$REHEARSAL_ACCOUNT_MAIN" "api/weekend/$REHEARSAL_ACCOUNT_MAIN" "api/gap"; do
  code=000
  for _ in 1 2 3; do
    t0=$SECONDS
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 120 -H "Authorization: Bearer $TUTELA_API_TOKEN" "$TUTELA_API_URL/$route")"
    warm_times="$warm_times  $route: $code in $((SECONDS - t0)) s\n"
    [ "$code" = 200 ] && break
  done
  [ "$code" = 200 ] || warm_ok=0
done
if [ "$warm_ok" = 1 ]; then green; else red "a health page route did not answer 200"; fi
printf "%b" "$warm_times"

WALK_SPEC="rehearsal.spec"
[ -n "${REHEARSAL_DEMO:-}" ] && WALK_SPEC="demo.spec"
step "page walk (Playwright, real keeper)"
wait_for_memory 2>/dev/null   # the production build is a heavy job
walk_start=$SECONDS
( cd web && npx playwright test -c playwright.rehearsal.config.ts "$WALK_SPEC" --reporter=line 2>&1 | ../scripts/fork-log-filter.sh > ../logs/rehearsal-playwright.log; exit "${PIPESTATUS[0]}" )
walk_rc=$?
if [ "$walk_rc" = 0 ] && grep -qE '[0-9]+ passed' logs/rehearsal-playwright.log && ! grep -qE '[0-9]+ (failed|skipped)' logs/rehearsal-playwright.log; then
  green; grep -E "passed|warm-up|drill:|narration:" logs/rehearsal-playwright.log | sed 's/^/  /'; echo "  took $((SECONDS - walk_start)) s"
else
  red "see logs/rehearsal-playwright.log"; tail -30 logs/rehearsal-playwright.log
fi

step "region block (US, same build)"
if [ ! -s web/.next/BUILD_ID ]; then
  red "no build from the page walk"
elif ( cd web && TUTELA_START_ONLY=1 TUTELA_DEV_COUNTRY=US VERCEL= npx playwright test e2e/site-block.spec.ts --grep "a US visitor" --reporter=line 2>&1 | ../scripts/fork-log-filter.sh > ../logs/rehearsal-region.log; exit "${PIPESTATUS[0]}" ); then
  if grep -q "skipped" logs/rehearsal-region.log || ! grep -q "passed" logs/rehearsal-region.log; then red "a US case skipped or none ran"; else green; grep -E "passed" logs/rehearsal-region.log | sed 's/^/  /'; fi
else
  red "see logs/rehearsal-region.log"; tail -15 logs/rehearsal-region.log
fi

if [ -n "${REHEARSAL_DEMO:-}" ]; then
  : # the demo walk records no drill and needs no drill check
else
step "recorded drill equals the chain"
if [ ! -s logs/drill.json ]; then
  red "the walk wrote no drill"
elif backend/bin/rehearse check-drill -file logs/drill.json > logs/rehearsal-drill-check.log 2>&1; then
  green; sed 's/^/  /' logs/rehearsal-drill-check.log
else
  red "see logs/rehearsal-drill-check.log"; cat logs/rehearsal-drill-check.log
fi

step "keeper hash = drill = receipt shown"
if [ -s logs/drill.json ]; then
  drill_hash="$(jq -r '.protect.txHash' logs/drill.json)"
  drill_borrower="$(jq -r '.borrower' logs/drill.json)"
  keeper_hash="$(grep -i "loan $drill_borrower: protect mined" logs/keeper-l1-protect.log | head -n 1 | sed -n 's/.*(\(0x[0-9a-fA-F]*\)).*/\1/p')"
  if [ -n "$keeper_hash" ] && [ "$(echo "$keeper_hash" | tr A-F a-f)" = "$(echo "$drill_hash" | tr A-F a-f)" ]; then
    green; echo "  keeper protect $keeper_hash; the page showed the same hash (asserted in the walk)"
  else red "keeper '$keeper_hash' drill '$drill_hash'"; fi
  step "main loan ends with zero debt"
  count="$(backend/bin/rehearse account -borrower "$REHEARSAL_ACCOUNT_MAIN" 2>/dev/null | jq -r '.borrowCount')"
  if [ "$count" = 0 ]; then green; else red "borrow count $count"; fi
else
  red "no drill"
fi
fi

if [ "$FAILED" = 0 ] && [ "${REHEARSAL_RECORD:-}" = 1 ]; then
  if [ -n "$UNPINNED" ]; then echo "drill not saved: an unpinned run is not the recording"; else
    mkdir -p docs/drill && cp logs/drill.json docs/drill/drill.json && echo "drill saved: docs/drill/drill.json"
  fi
fi

finish
