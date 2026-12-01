// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script} from "forge-std/Script.sol";
import {GuardStub} from "../src/GuardStub.sol";
import {ISpoke} from "../src/ISpoke.sol";

/// Deploys the current guard to the local copy of Base and records its address for the server, page and keeper.
/// Run it only through scripts/deploy-fork.sh.
contract DeployFork is Script {
    function run() external {
        string memory config = vm.readFile("config/tutela.json");
        require(keccak256(bytes(vm.parseJsonString(config, ".mode"))) == keccak256("fork"), "config mode is not fork");
        ISpoke spoke = ISpoke(vm.parseJsonAddress(config, ".aave.spoke"));

        vm.startBroadcast();
        GuardStub guard = new GuardStub(spoke);
        vm.stopBroadcast();

        string memory out = "deployment";
        vm.serializeString(out, "contract", "GuardStub");
        vm.serializeUint(out, "deployBlock", block.number);
        string memory json = vm.serializeAddress(out, "guard", address(guard));
        vm.writeJson(json, "config/deployments/fork.json");
    }
}
