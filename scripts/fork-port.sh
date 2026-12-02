# Shared fork port rule. Source this file, then call fork_port_check. Used by every fork script and test runner.
#
# FORK_PORT unset means 8545 (the main checkout and the rehearsal). Set but empty is refused (Q44c). Any other value must be 8545 or 8600 to 8699
# (a ticket forks on 8600 plus its number). The value is matched against the pattern before any other use, never in
# arithmetic first, so a value such as a[$(cmd)] is only ever text. The caller builds the address itself, with the
# host 127.0.0.1 written in its own file. No RPC variable is read here.
fork_port_check() {
  if [ "${FORK_PORT+x}" != x ]; then
    FORK_PORT=8545   # not set at all: the main checkout and the rehearsal
  elif [ -z "$FORK_PORT" ]; then
    echo "FORK_PORT is set but empty; unset it to use 8545." >&2
    return 1
  fi
  if ! [[ "$FORK_PORT" =~ ^(8545|86[0-9][0-9])$ ]]; then
    echo "FORK_PORT must be unset, 8545, or a number from 8600 to 8699." >&2
    return 1
  fi
  export FORK_PORT
}

# Page and API ports for one fork port: web 3000 + N, API 8080 + N, with N = FORK_PORT - 8600; the 8545 fork keeps 3000
# and 8080. Sets and exports TUTELA_WEB_PORT and TUTELA_API_PORT. The check runs first; N is computed only after it
# passes, so arithmetic never sees an unchecked value.
fork_page_ports() {
  fork_port_check || return 1
  local n=0
  if [ "$FORK_PORT" != 8545 ]; then n=$((10#$FORK_PORT - 8600)); fi
  TUTELA_WEB_PORT=$((3000 + n))
  TUTELA_API_PORT=$((8080 + n))
  export TUTELA_WEB_PORT TUTELA_API_PORT
}
