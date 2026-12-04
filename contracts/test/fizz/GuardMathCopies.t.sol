// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";

/// No fork. GuardMathFuzz.sol holds copies of the guard's private math, so it can drift from the guard. This test
/// pins a hash of each copied function's source text in contracts/src/TutelaGuard.sol, and the value of each copied
/// constant in both files. It fails when the guard's source of a copy changes: update the copy in GuardMathFuzz.sol
/// to match, then the hash here.
contract GuardMathCopiesTest is Test {
    string constant GUARD = "contracts/src/TutelaGuard.sol";
    string constant HARNESS = "contracts/test/fizz/GuardMathFuzz.sol";

    function test_theCopiedFunctionsMatchTheGuardSource() public view {
        string memory src = vm.readFile(GUARD);
        _same(src, "_tip", 0x76ad4288b26bb55e2d3914f84589e1c6185b5a3980201335298d74f40818845f);
        _same(src, "_cutTip", 0xff35007aa24afa097feae8c5a598be5daae929b7394e6b7b22dd6f0224ac16a1);
        _same(src, "_isCut", 0x507de6d0ac074492737d0e956c7adb00dd5de9b4317f8940478278fb8f2ac896);
        _same(src, "_checkBudget", 0x7e510d8f6ef02facea31dff6ed574fbb7dfddf8182745488289df2bf06260837);
        _same(src, "_repaidInWindow", 0xc02e0882b1c5a26fa33e54ba10e278f6bb5612596d485752ee36e55ec4701921);
        _same(src, "_countRepay", 0x86f79db07cd377c78bc8d5832eb68bc9af421a69703fc3faeaf086cd57d7c3a3);
        _same(src, "_repayLimit", 0x10b4983f488c6ce798b5ec014050ddcb164df39f5aa7fe7689c103f087ae8aa2);
        _same(src, "_withdrawFor", 0xd8fb21d333c002f5d58c096c78f614aaa1216fa620398868272fb318aa0e70ac);
        // The harness copies only the budget part of _plan; any change to _plan is a reason to look.
        _same(src, "_plan", 0xfadb3e9a418ed7cac7862bd76760983299357e845d22feed578f7ab5969e231e);
    }

    function test_theCopiedConstantsMatchTheGuard() public view {
        string memory src = vm.readFile(GUARD);
        string memory harness = vm.readFile(HARNESS);
        _constant(src, harness, "private", "BPS = 10_000;");
        _constant(src, harness, "public", "FEE_BPS = 10;");
        _constant(src, harness, "public", "TIP_MAX_BPS = 200;");
        _constant(src, harness, "public", "TIP_SHARE_BPS = 10;");
        _constant(src, harness, "public", "MIN_TIP = 0.1e6;");
        _constant(src, harness, "public", "MIN_TIP_LOW = 0.05e6;");
        _constant(src, harness, "public", "MIN_TIP_HIGH = 1e6;");
        _constant(src, harness, "public", "TIP_CEILING = 25e6;");
        _constant(src, harness, "public", "MIN_REPAY = 5e6;");
        _constant(src, harness, "public", "BUDGET_WINDOW = 2 minutes;");
    }

    /// The text of `function <name>(` up to its closing brace at the contract's indent, hashed.
    function _same(string memory src, string memory name, bytes32 pinned) internal pure {
        string[] memory parts = vm.split(src, string.concat("    function ", name, "("));
        assertEq(parts.length, 2, string.concat(name, ": found once in the guard"));
        string memory body = vm.split(parts[1], "\n    }\n")[0];
        assertEq(keccak256(bytes(body)), pinned, string.concat(name, " changed: update its copy, then the hash"));
    }

    function _constant(string memory src, string memory harness, string memory visibility, string memory decl)
        internal
        pure
    {
        assertTrue(vm.contains(src, string.concat("uint256 ", visibility, " constant ", decl)), decl);
        assertTrue(vm.contains(harness, string.concat("uint256 constant ", decl)), string.concat("copy: ", decl));
    }
}
