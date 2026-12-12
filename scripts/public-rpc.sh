# Sourced by the claim scripts: one JSON-RPC call to Base mainnet, read only.
#
# The node is BASE_RPC_URL when set, else the free public Base node. The address is never printed: it goes to curl on
# stdin (curl -K -), so it is not in the process arguments, and curl's own error text is not shown.
#
# rpc_call BODY_FILE OUT_FILE prints the HTTP status (000 when the request did not complete) and writes the answer to
# OUT_FILE. The caller decides what a status means.

RPC_PUBLIC_DEFAULT="https://base-rpc.publicnode.com"

rpc_call() {
  local body="$1" out="$2" url="${BASE_RPC_URL:-$RPC_PUBLIC_DEFAULT}"
  printf 'url = "%s"\n' "$url" | curl -s -K - -o "$out" -w '%{http_code}' --max-time 30 \
    -H 'Content-Type: application/json' --data-binary "@$body" 2>/dev/null || true
}
