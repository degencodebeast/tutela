// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script} from "forge-std/Script.sol";
import {GuardStub} from "../src/GuardStub.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ISpoke} from "../src/ISpoke.sol";

/// Deploys the guard stub (protect path) and the guard with setup, top-up and revoke to the local copy of Base,
/// and records both addresses for the server, page and keeper. Run it only through scripts/deploy-fork.sh.
contract DeployFork is Script {
    /// Aave's shared position managers on Base.
    address constant GIVER = 0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08;
    address constant TAKER = 0x8481204E528735aF2F3391AD98f36E757A56D695;

    function run() external {
        string memory config = vm.readFile("config/tutela.json");
        require(keccak256(bytes(vm.parseJsonString(config, ".mode"))) == keccak256("fork"), "config mode is not fork");
        ISpoke spoke = ISpoke(vm.parseJsonAddress(config, ".aave.spoke"));

        vm.startBroadcast();
        GuardStub guard = new GuardStub(spoke);
        TutelaGuard guardSetup = new TutelaGuard(address(spoke), GIVER, TAKER, msg.sender);
        vm.stopBroadcast();

        string memory out = "deployment";
        vm.serializeString(out, "contract", "GuardStub");
        vm.serializeUint(out, "deployBlock", block.number);
        vm.serializeAddress(out, "guardSetup", address(guardSetup));
        string memory json = vm.serializeAddress(out, "guard", address(guard));
        vm.writeJson(json, "config/deployments/fork.json");
    }
}
