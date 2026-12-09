// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ForkPort} from "./ForkPort.sol";
import {DeployMainnet} from "../../script/DeployMainnet.s.sol";
import {TutelaGuard} from "../../src/TutelaGuard.sol";

/// The mainnet deploy script's dry run on a local fork of Base (never mainnet): the guard it deploys holds the builder's
/// fee recipient as its immutable feeRecipient, and the owner from the environment. Nothing is broadcast: inside a
/// test, vm.startBroadcast only records.
contract DeployMainnetDryRunForkTest is Test {
    address constant FEE_RECIPIENT = 0xEc65A0d179538B1BB534a977293a02fB990cfE29;

    function setUp() public {
        ForkPort.select(vm.parseJsonUint(vm.readFile("config/tutela.json"), ".fork.blockNumber"));
    }

    function test_dryRun_deploysTheGuardWithTheBuildersFeeRecipient() public {
        address owner = makeAddr("owner");
        vm.setEnv("TUTELA_OWNER", vm.toString(owner));
        DeployMainnet script = new DeployMainnet();
        TutelaGuard guard = script.run();
        assertEq(guard.feeRecipient(), FEE_RECIPIENT, "feeRecipient() is the builder's wallet");
        assertEq(guard.owner(), owner, "owner from the environment");
    }
}
