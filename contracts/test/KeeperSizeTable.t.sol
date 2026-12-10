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
            string memory leftKey = string.concat(row, ".budgetLeft");
            uint256 left = vm.keyExistsJson(json, leftKey) ? vm.parseJsonUint(json, leftKey) : repay;
            (uint256 send,,) = _keeperSizeWith(left, repay, minRepay, _tableTry);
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

    /// Every error of the guard by name, "empty" for a revert with no data (no selector), and "Error" and "Panic" for the
    /// two reverts that are not guard errors.
    function _selector(string memory name) internal pure returns (bytes4) {
        if (_is(name, "empty")) return bytes4(0);
        if (_is(name, "Error")) return 0x08c379a0; // Error(string): a revert that is not a guard error
        if (_is(name, "Panic")) return 0x4e487b71; // Panic(uint256)
        if (_is(name, "NotYourSignature")) return TutelaGuard.NotYourSignature.selector;
        if (_is(name, "WrongPositionManagers")) return TutelaGuard.WrongPositionManagers.selector;
        if (_is(name, "WrongPermit")) return TutelaGuard.WrongPermit.selector;
        if (_is(name, "NotAStock")) return TutelaGuard.NotAStock.selector;
        if (_is(name, "BadTrigger")) return TutelaGuard.BadTrigger.selector;
        if (_is(name, "BadTarget")) return TutelaGuard.BadTarget.selector;
        if (_is(name, "RuleOn")) return TutelaGuard.RuleOn.selector;
        if (_is(name, "RuleOff")) return TutelaGuard.RuleOff.selector;
        if (_is(name, "SignatureUsed")) return TutelaGuard.SignatureUsed.selector;
        if (_is(name, "HealthAboveTrigger")) return TutelaGuard.HealthAboveTrigger.selector;
        if (_is(name, "StockOff")) return TutelaGuard.StockOff.selector;
        if (_is(name, "RepayBelowMinimum")) return TutelaGuard.RepayBelowMinimum.selector;
        if (_is(name, "HealthNotRaised")) return TutelaGuard.HealthNotRaised.selector;
        if (_is(name, "NotMorpho")) return TutelaGuard.NotMorpho.selector;
        if (_is(name, "WrongPool")) return TutelaGuard.WrongPool.selector;
        if (_is(name, "NoFeeRecipient")) return TutelaGuard.NoFeeRecipient.selector;
        if (_is(name, "FeeNotLowered")) return TutelaGuard.FeeNotLowered.selector;
        if (_is(name, "NotThePool")) return TutelaGuard.NotThePool.selector;
        if (_is(name, "Oversell")) return TutelaGuard.Oversell.selector;
        if (_is(name, "SaleShort")) return TutelaGuard.SaleShort.selector;
        if (_is(name, "FeeAtCeiling")) return TutelaGuard.FeeAtCeiling.selector;
        if (_is(name, "WindowBudgetUsed")) return TutelaGuard.WindowBudgetUsed.selector;
        if (_is(name, "SliceCapNotLowered")) return TutelaGuard.SliceCapNotLowered.selector;
        if (_is(name, "MinTipOutOfBounds")) return TutelaGuard.MinTipOutOfBounds.selector;
        if (_is(name, "InCooldown")) return TutelaGuard.InCooldown.selector;
        if (_is(name, "HealthStaysUnderOne")) return TutelaGuard.HealthStaysUnderOne.selector;
        revert(string.concat("the size table names an unknown result: ", name));
    }

    function _is(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
