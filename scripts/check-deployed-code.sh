#!/usr/bin/env bash
# Check that the guard on the local fork runs the code of the Foundry build. The deployed code holds the constructor's
# immutable values where the build holds zeros, so those byte ranges (immutableReferences in the build artifact) are set
# to zero in the deployed code before the two are compared. Prints both hashes. Then scripts/check-guard.sh reads every
# constructor value through its getter. Exit 0 only when the code is equal and every value is the intended one.
#
# The host of the RPC address is written in this file (127.0.0.1) and no RPC variable is read. The port is FORK_PORT,
# checked first by scripts/fork-port.sh. Run it after scripts/deploy-fork.sh, which wrote config/deployments/fork.json.
set -euo pipefail
cd "$(dirname "$0")/.."

. scripts/fork-port.sh
fork_port_check || exit 1
FORK_RPC="http://127.0.0.1:${FORK_PORT}"
ARTIFACT="out/TutelaGuard.sol/TutelaGuard.json"
DEPLOYMENT="config/deployments/fork.json"

guard="$(jq -r '.guard' "$DEPLOYMENT")"
deployed="$(cast code --rpc-url "$FORK_RPC" "$guard")"
built="$(jq -r '.deployedBytecode.object' "$ARTIFACT")"
deployed="${deployed#0x}"
built="${built#0x}"
if [ -z "$deployed" ]; then
  echo "No code at the guard address $guard on the fork." >&2
  exit 1
fi

# Zero the immutable ranges of the deployed code (offsets and lengths are in bytes, two hex digits each).
while read -r start length; do
  [ -n "$start" ] || continue
  zeros="$(printf '%*s' $((length * 2)) '' | tr ' ' 0)"
  deployed="${deployed:0:$((start * 2))}${zeros}${deployed:$(((start + length) * 2))}"
done < <(jq -r '[.deployedBytecode.immutableReferences[][]] | .[] | "\(.start) \(.length)"' "$ARTIFACT")

deployed_hash="$(printf '%s' "0x$deployed" | cast keccak)"
built_hash="$(printf '%s' "0x$built" | cast keccak)"
echo "built code hash:    $built_hash"
echo "deployed code hash: $deployed_hash (immutable values masked)"
if [ "$deployed_hash" != "$built_hash" ]; then
  echo "The code on the fork differs from the Foundry build." >&2
  exit 1
fi
echo "The deployed guard code is equal to the Foundry build."

# The mask above also hides the constructor's values, so a wrong one would pass. Read each through its getter and compare
# it with the values deploy-fork.sh gives the fork guard.
GUARD_RPC_URL="$FORK_RPC" scripts/check-guard.sh "$guard" scripts/fixtures/guard-intended-fork.json
