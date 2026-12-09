#!/usr/bin/env bash
# Pre-sign check: on a local copy of Base at the latest block, the keeper's size path still lands a protect for each
# named stock with its pool pushed 1% under the oracle price (contracts/test/pools/DeployCaps.t.sol,
# test_keeperCutPath_*). Read only on Base: the copy is a local fork; every try is a simulation on it.
# Usage: FORK_PORT=<port> scripts/check-cut-path.sh [STOCK...]     (default: MSFTc TSLAc)
# Stocks: AAPLc AMZNc GOOGLc METAc MSFTc NVDAc TSLAc SPCXc. Prints PASS or FAIL per stock and the size the keeper would
# send. Exit 0 when every stock passes; 1 when one fails (stop and report; do not change the caps); 2 on a bad argument.
# The fork's block is written into config/tutela.json for the run only; the file is put back on every exit.
set -uo pipefail
cd "$(dirname "$0")/.."

stock_test() {
  case "$1" in
    AAPLc) echo aaplc ;; AMZNc) echo amznc ;; GOOGLc) echo googlc ;; METAc) echo metac ;;
    MSFTc) echo msftc ;; NVDAc) echo nvdac ;; TSLAc) echo tslac ;; SPCXc) echo spcxc ;;
    *) return 1 ;;
  esac
}

inside=0
if [ "${1:-}" = "--inside" ]; then
  inside=1
  shift
fi
[ "$#" -eq 0 ] && set -- MSFTc TSLAc
names=()
for s in "$@"; do
  if ! t="$(stock_test "$s")"; then
    echo "unknown stock: $s (use AAPLc AMZNc GOOGLc METAc MSFTc NVDAc TSLAc SPCXc)" >&2
    exit 2
  fi
  names+=("$t")
done
case "${FORK_PORT:-}" in
  '' | *[!0-9]*)
    echo "FORK_PORT must be set to a port number" >&2
    exit 2
    ;;
esac

if [ "$inside" = 0 ]; then
  FORK_LATEST=1 exec scripts/with-fork.sh scripts/check-cut-path.sh --inside "$@"
fi

rpc="http://127.0.0.1:${FORK_PORT}"
saved="$(mktemp)"
cp config/tutela.json "$saved"
trap 'cp "$saved" config/tutela.json; rm -f "$saved"' EXIT
head="$(cast block-number --rpc-url "$rpc")" || exit 1
echo "fork of the latest block: $head"
jq --argjson n "$head" '.fork.blockNumber = $n' "$saved" > config/tutela.json || exit 1

mkdir -p logs
log="logs/check-cut-path.log"
pattern="test_keeperCutPath_($(IFS='|'; echo "${names[*]}"))\\(\\)"
forge test -j 1 --match-path contracts/test/pools/DeployCaps.t.sol --match-test "$pattern" -vv > "$log" 2>&1
code=$?

fail=0
for t in "${names[@]}"; do
  line="$(grep -E "^\[(PASS|FAIL)[^]]*\] test_keeperCutPath_${t}\(\)" "$log" | head -1)"
  size="$(awk -v t="test_keeperCutPath_${t}()" '$0 ~ t {on=1} on && /size the keeper sends/ {print $NF; exit}' "$log")"
  case "$line" in
    "[PASS]"*) echo "PASS $t: the keeper sends ${size} USDC units" ;;
    *) echo "FAIL $t: no filling slice found (see $log)"; fail=1 ;;
  esac
done
[ "$code" -ne 0 ] && fail=1
exit "$fail"
