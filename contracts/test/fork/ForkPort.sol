// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Vm.sol";

/// The one place a fork test chooses its fork address. Reads FORK_PORT, checks it here (not in the shell), and builds the
/// URL with the host written in this file, so a value such as an at-sign in the value can never change the host.
///   unset          -> 8545 (the main checkout and the rehearsal)
///   set but empty  -> refused: "FORK_PORT is set but empty; unset it to use 8545"
///   otherwise      -> exactly 4 digits, and 8545 or 8600 to 8699 (a ticket forks on 8600 plus its number)
/// Every createSelectFork and createFork in contracts/test goes through select; .claude/skills/verify/scripts/solidity-port.test.sh fails
/// on any other call. It mirrors scripts/fork-port.sh and backend/internal/forktest; the three share one bad-value list
/// (scripts/fork-port-bad-values.txt).
library ForkPort {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// The fork address for the environment: reads FORK_PORT and checks it.
    function url() internal view returns (string memory) {
        if (!vm.envExists("FORK_PORT")) return urlFor(false, "");
        return urlFor(true, vm.envString("FORK_PORT"));
    }

    /// The check itself, with the variable passed in (set says whether FORK_PORT is set at all).
    function urlFor(bool set, string memory port) internal pure returns (string memory) {
        if (!set) return "http://127.0.0.1:8545";
        bytes memory b = bytes(port);
        require(b.length != 0, "FORK_PORT is set but empty; unset it to use 8545");
        require(b.length == 4, "FORK_PORT must be unset, 8545, or a number from 8600 to 8699");
        uint256 n;
        for (uint256 i; i < 4; i++) {
            require(b[i] >= "0" && b[i] <= "9", "FORK_PORT must be unset, 8545, or a number from 8600 to 8699");
            n = n * 10 + (uint8(b[i]) - 48);
        }
        require(n == 8545 || (n >= 8600 && n <= 8699), "FORK_PORT must be unset, 8545, or a number from 8600 to 8699");
        return string.concat("http://127.0.0.1:", port);
    }

    /// createSelectFork at the pinned block on the checked fork address.
    function select(uint256 forkBlock) internal returns (uint256) {
        return vm.createSelectFork(url(), forkBlock);
    }
}
