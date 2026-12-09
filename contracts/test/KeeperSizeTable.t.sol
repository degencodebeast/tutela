// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test, console} from "forge-std/Test.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {KeeperSizeMirror} from "./pools/KeeperSizeMirror.sol";

/// The forge mirror of the keeper's size search runs the shared table (backend/internal/keeper/testdata/size-table.json)
/// that the Go keeper's own test runs too; each row's simulated results come from the table, so no chain is needed.
/// scripts/keeper-mirror.test.sh compares the "size-table" lines of both sides.
contract KeeperSizeTableTest is Test, KeeperSizeMirror {
    string internal constant TABLE = "backend/internal/keeper/testdata/size-table.json";

    string internal json;
    string internal row;

    function test_mirrorSendsWhatTheSharedTableSays() public {
        json = vm.readFile(TABLE);
        uint256 rows;
        for (; vm.keyExistsJson(json, _row(rows)); ++rows) {
            row = _row(rows);
            string memory name = vm.parseJsonString(json, string.concat(row, ".name"));
            uint256 repay = vm.parseJsonUint(json, string.concat(row, ".repay"));
            uint256 minRepay = vm.parseJsonUint(json, string.concat(row, ".minRepay"));
            uint256 want = vm.parseJsonUint(json, string.concat(row, ".send"));
            (uint256 send,,) = _keeperSizeWith(repay, minRepay, _tableTry);
            console.log(string.concat("size-table ", name, " ", send == 0 ? "none" : vm.toString(send)));
            assertEq(send, want, name);
        }
        assertGt(rows, 0, "the size table has rows");
    }

    function _row(uint256 i) internal pure returns (string memory) {
        return string.concat(".rows[", vm.toString(i), "]");
    }

    /// The row's simulated result for one size: its entry in `at`, else `over` above passMax, else a pass.
    function _tableTry(uint256 size) internal view returns (bool ok, bytes4 refusal) {
        string memory result = "pass";
        if (size > vm.parseJsonUint(json, string.concat(row, ".passMax"))) {
            result = vm.parseJsonString(json, string.concat(row, ".over"));
        }
        for (uint256 j; vm.keyExistsJson(json, string.concat(row, ".at[", vm.toString(j), "]")); ++j) {
            string memory at = string.concat(row, ".at[", vm.toString(j), "]");
            if (vm.parseJsonUint(json, string.concat(at, ".size")) == size) {
                result = vm.parseJsonString(json, string.concat(at, ".result"));
            }
        }
        if (_is(result, "pass")) return (true, bytes4(0));
        return (false, _selector(result));
    }

    function _selector(string memory name) internal pure returns (bytes4) {
        if (_is(name, "Oversell")) return TutelaGuard.Oversell.selector;
        if (_is(name, "SaleShort")) return TutelaGuard.SaleShort.selector;
        if (_is(name, "FeeAtCeiling")) return TutelaGuard.FeeAtCeiling.selector;
        if (_is(name, "HealthNotRaised")) return TutelaGuard.HealthNotRaised.selector;
        if (_is(name, "WindowBudgetUsed")) return TutelaGuard.WindowBudgetUsed.selector;
        revert(string.concat("the size table names an unknown result: ", name));
    }

    function _is(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
