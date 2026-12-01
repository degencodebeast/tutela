# Shared fork port rule. Source this file, then call fork_port_check. Used by every fork script and test runner.
#
# FORK_PORT unset or empty means 8545 (the main checkout and the rehearsal). Any other value must be 8600 to 8699
# (a ticket forks on 8600 plus its number). The value is matched against the pattern before any other use, never in
# arithmetic first, so a value such as a[$(cmd)] is only ever text. The caller builds the address itself, with the
# host 127.0.0.1 written in its own file. No RPC variable is read here.
fork_port_check() {
  FORK_PORT="${FORK_PORT:-8545}"
  if ! [[ "$FORK_PORT" =~ ^(8545|86[0-9][0-9])$ ]]; then
    echo "FORK_PORT must be unset, 8545, or a number from 8600 to 8699." >&2
    return 1
  fi
  export FORK_PORT
}
