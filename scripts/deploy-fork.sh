#!/usr/bin/env bash
# Deploy the guard stub and the guard with setup, top-up and revoke to the local Anvil fork, and refresh the
# shared config.
#
# The host of the RPC address is written in this file (127.0.0.1) and no RPC variable is read, so this command can
# never reach Base mainnet. The port is FORK_PORT, checked first by scripts/fork-port.sh (8545, or 8600 to 8699).
# It is the project's only --broadcast. The sender is Anvil's first dev account, which Anvil
# holds unlocked: no key is read.
set -euo pipefail
cd "$(dirname "$0")/.."

. scripts/fork-port.sh
fork_port_check || exit 1
FORK_RPC="http://127.0.0.1:${FORK_PORT}"
DEPLOYER="0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"

client="$(cast rpc --rpc-url "$FORK_RPC" web3_clientVersion 2>/dev/null || true)"
# Two checks: the client name says anvil, and an Anvil-only method answers (a mainnet node has no anvil_nodeInfo).
is_anvil=0
case "$client" in
  *anvil*) cast rpc --rpc-url "$FORK_RPC" anvil_nodeInfo >/dev/null 2>&1 && is_anvil=1 ;;
esac
if [ "$is_anvil" != 1 ]; then
  echo "No Anvil fork answers on $FORK_RPC (start it with scripts/start-fork.sh)." >&2
  exit 1
fi

# The receipt wait has a timeout (seconds, forge's broadcast timeout): a fork that stops answering fails this step once,
# with a message that names it, instead of hanging the run.
RECEIPT_TIMEOUT=120
if ! forge script contracts/script/DeployFork.s.sol:DeployFork \
  --rpc-url "$FORK_RPC" --broadcast --unlocked --sender "$DEPLOYER" --timeout "$RECEIPT_TIMEOUT" > logs/deploy-fork.log 2>&1; then
  if grep -qiE 'timed out|timeout' logs/deploy-fork.log; then
    echo "Deploy step 'forge script' (waiting for a transaction receipt) failed by timeout after ${RECEIPT_TIMEOUT} s: the fork stopped answering. Not retrying." >&2
  fi
  tail -20 logs/deploy-fork.log >&2
  exit 1
fi
jq '.abi' out/GuardStub.sol/GuardStub.json > config/abi/GuardStub.json
jq '.abi' out/TutelaGuard.sol/TutelaGuard.json > config/abi/TutelaGuard.json
echo "Guard deployed to the fork: $(jq -r '.guard' config/deployments/fork.json) (block $(jq -r '.deployBlock' config/deployments/fork.json))."
echo "Guard with setup, top-up and revoke: $(jq -r '.guardSetup' config/deployments/fork.json)."
