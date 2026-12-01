#!/usr/bin/env bash
# Deploy the guard stub and the guard with setup, top-up and revoke to the local Anvil fork, and refresh the
# shared config.
#
# The RPC address is written in this file and no RPC variable is read, so this command can never reach
# Base mainnet. It is the project's only --broadcast. The sender is Anvil's first dev account, which Anvil
# holds unlocked: no key is read.
set -euo pipefail
cd "$(dirname "$0")/.."

FORK_RPC="http://127.0.0.1:8545"
DEPLOYER="0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"

client="$(cast rpc --rpc-url "$FORK_RPC" web3_clientVersion 2>/dev/null || true)"
case "$client" in
  *anvil*) ;;
  *) echo "No Anvil fork answers on $FORK_RPC (start it with scripts/start-fork.sh)." >&2; exit 1 ;;
esac

forge script contracts/script/DeployFork.s.sol:DeployFork \
  --rpc-url "$FORK_RPC" --broadcast --unlocked --sender "$DEPLOYER" > logs/deploy-fork.log 2>&1 \
  || { tail -20 logs/deploy-fork.log >&2; exit 1; }
jq '.abi' out/GuardStub.sol/GuardStub.json > config/abi/GuardStub.json
jq '.abi' out/TutelaGuard.sol/TutelaGuard.json > config/abi/TutelaGuard.json
echo "Guard deployed to the fork: $(jq -r '.guard' config/deployments/fork.json) (block $(jq -r '.deployBlock' config/deployments/fork.json))."
echo "Guard with setup, top-up and revoke: $(jq -r '.guardSetup' config/deployments/fork.json)."
