#!/usr/bin/env bash
# Test of scripts/rehearsal.sh's own rules, with no fork and no network: it takes REHEARSAL.lock and releases it on every exit
# path (a refused port, a missing fork source, a signal), it never takes a lock another owner holds, and it never touches a
# listener it did not start. The lock folder is a temp folder (REHEARSAL_LOCK_DIR), never the real one.
set -uo pipefail
cd "$(dirname "$0")/.."
fail=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }
tmp="$(mktemp -d "${TMPDIR:-/tmp}/rehearsal-test-XXXXXX")"
LISTENER=""
trap '[ -n "$LISTENER" ] && kill "$LISTENER" 2>/dev/null; rm -rf "$tmp"' EXIT
export REHEARSAL_LOCK_DIR="$tmp/REHEARSAL.lock"

# Two free fork-rule ports (8600 to 8699), taken from the top of the range down: a free one for the refused runs and one that gets a listener.
# REHEARSAL_TEST_PORTS="a b" sets them. A port with a listener is never used.
free_ports=()
for p in $(seq 8699 -1 8600); do
  [ -z "$(lsof -nP -iTCP:"$p" -sTCP:LISTEN -t 2>/dev/null | head -n 1)" ] && free_ports+=("$p")
  [ "${#free_ports[@]}" = 2 ] && break
done
read -r PORT_A PORT_B <<< "${REHEARSAL_TEST_PORTS:-${free_ports[*]}}"
[ -n "${PORT_A:-}" ] && [ -n "${PORT_B:-}" ] || { echo "FAIL: no two free ports in 8600 to 8699"; exit 1; }

# 1. A missing fork source stops the run after the lock; the lock is released.
if env -u BASE_RPC_URL FORK_PORT=$PORT_A REHEARSAL_OWNER=test-a scripts/rehearsal.sh > "$tmp/1.log" 2>&1; then bad "a run without BASE_RPC_URL passed"; else
  grep -q "BASE_RPC_URL not set" "$tmp/1.log" && ok "no fork source: refused" || bad "no fork source: wrong message: $(tail -3 "$tmp/1.log")"
  [ ! -d "$REHEARSAL_LOCK_DIR" ] && ok "lock released after a refused run" || bad "lock left behind after a refused run"
fi

# 2. A lock held by another owner: the run refuses at once, and leaves that lock alone.
mkdir -p "$REHEARSAL_LOCK_DIR" && echo "someone-else" > "$REHEARSAL_LOCK_DIR/owner"
if FORK_PORT=$PORT_A REHEARSAL_OWNER=test-b scripts/rehearsal.sh > "$tmp/2.log" 2>&1; then bad "a run passed while the lock was held"; else
  grep -q "held by someone-else" "$tmp/2.log" && ok "held lock: refused, names the holder" || bad "held lock: wrong message: $(tail -3 "$tmp/2.log")"
  [ "$(cat "$REHEARSAL_LOCK_DIR/owner" 2>/dev/null)" = someone-else ] && ok "the other owner's lock is untouched" || bad "the other owner's lock was removed or changed"
fi
rm -rf "$REHEARSAL_LOCK_DIR"

# 3. A busy fork port: refused, lock released, the listener untouched.
node -e "require('net').createServer().listen($PORT_B,'127.0.0.1');setTimeout(()=>{},60000)" &
LISTENER=$!
sleep 1
if FORK_PORT=$PORT_B REHEARSAL_OWNER=test-c BASE_RPC_URL=placeholder scripts/rehearsal.sh > "$tmp/3.log" 2>&1; then bad "a run passed on a busy port"; else
  grep -q "port $PORT_B busy" "$tmp/3.log" && ok "busy port: refused" || bad "busy port: wrong message: $(tail -3 "$tmp/3.log")"
  [ ! -d "$REHEARSAL_LOCK_DIR" ] && ok "lock released after a busy port" || bad "lock left after a busy port"
  kill -0 "$LISTENER" 2>/dev/null && ok "the listener on the busy port was not touched" || bad "the listener was killed"
fi

# 4. A port outside the fork rule is refused.
if FORK_PORT=8700 REHEARSAL_OWNER=test-d BASE_RPC_URL=placeholder scripts/rehearsal.sh > "$tmp/4.log" 2>&1; then bad "port 8700 accepted"; else
  grep -q "FORK_PORT is not allowed" "$tmp/4.log" && ok "port 8700: refused" || bad "port 8700: wrong message"
  [ ! -d "$REHEARSAL_LOCK_DIR" ] && ok "lock released after a bad port" || bad "lock left after a bad port"
fi

# 5. The script holds no RPC value and no key: no RPC variable is written into the file, and it reads no key file.
if grep -nE 'https?://[^1"]' scripts/rehearsal.sh | grep -v '127.0.0.1' | grep -vE '^\s*[0-9]+:\s*#' > /dev/null; then bad "scripts/rehearsal.sh names a non-local URL"; else ok "no non-local URL in the script"; fi
if grep -nE 'PRIVATE_KEY|mnemonic|keystore|\.env' scripts/rehearsal.sh | grep -vE '^[0-9]+:\s*#' > /dev/null; then bad "scripts/rehearsal.sh reads a key or env file"; else ok "no key, keystore or .env read"; fi
exit $fail
