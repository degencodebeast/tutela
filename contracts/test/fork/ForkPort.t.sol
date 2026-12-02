// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ForkPort} from "./ForkPort.sol";

/// The port check of the fork helper, with no fork and no change to the environment (other test contracts read FORK_PORT in
/// the same process). The bad values come from scripts/fork-port-bad-values.txt, the list the shell and Go tests read too;
/// an empty line there is "set but empty". The environment path (url) is covered by scripts/fork-port-solidity.test.sh.
contract ForkPortTest is Test {
    string constant BAD_LIST = "scripts/fork-port-bad-values.txt";
    string constant MSG = "FORK_PORT must be unset, 8545, or a number from 8600 to 8699";

    function check(bool set, string memory port) external pure returns (string memory) {
        return ForkPort.urlFor(set, port);
    }

    function test_unsetIs8545() public view {
        assertEq(this.check(false, ""), "http://127.0.0.1:8545");
    }

    function test_8545AndOwnPortsAreAccepted() public view {
        assertEq(this.check(true, "8545"), "http://127.0.0.1:8545");
        assertEq(this.check(true, "8600"), "http://127.0.0.1:8600");
        assertEq(this.check(true, "8629"), "http://127.0.0.1:8629");
        assertEq(this.check(true, "8699"), "http://127.0.0.1:8699");
    }

    function test_setButEmptyIsRefusedWithItsOwnMessage() public {
        vm.expectRevert(bytes("FORK_PORT is set but empty; unset it to use 8545"));
        this.check(true, "");
    }

    function test_sharedBadValuesRevert() public {
        string[] memory bad = vm.split(vm.readFile(BAD_LIST), "\n");
        uint256 count = bad.length - 1; // the list ends with a newline, so the last piece is not a value
        assertGe(count, 6, "the shared list lost values");
        for (uint256 i; i < count; i++) {
            vm.expectRevert();
            this.check(true, bad[i]);
        }
    }

    function test_hostCannotChange() public {
        vm.expectRevert(bytes(MSG));
        this.check(true, "1@example.com");
    }

    function test_8700AndOtherTicketRangesRevert() public {
        vm.expectRevert(bytes(MSG));
        this.check(true, "8700");
        vm.expectRevert(bytes(MSG));
        this.check(true, "8546");
        vm.expectRevert(bytes(MSG));
        this.check(true, "08600");
        vm.expectRevert(bytes(MSG));
        this.check(true, " 8600");
    }
}
