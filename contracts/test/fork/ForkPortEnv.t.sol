// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ForkPort} from "./ForkPort.sol";

/// The environment path of the fork helper: url() reads FORK_PORT as the shell gave it. Run by
/// .claude/skills/verify/scripts/solidity-port.test.sh, once per value, with EXPECT_URL set to the address the value must
/// give, or left unset when the value must be refused. Skipped when the shell test does not set EXPECT_MODE.
contract ForkPortEnvTest is Test {
    function url() external view returns (string memory) {
        return ForkPort.url();
    }

    function test_urlFromEnvironment() public {
        string memory mode = vm.envOr("EXPECT_MODE", string(""));
        if (bytes(mode).length == 0) return;
        if (keccak256(bytes(mode)) == keccak256("refuse")) {
            vm.expectRevert();
            this.url();
        } else {
            assertEq(this.url(), vm.envString("EXPECT_URL"));
        }
    }
}
