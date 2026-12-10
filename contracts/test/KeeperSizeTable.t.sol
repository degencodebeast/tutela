// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test, console} from "forge-std/Test.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {KeeperSizeMirror} from "./pools/KeeperSizeMirror.sol";

/// The forge mirror of the keeper's size search runs the shared table (backend/internal/keeper/testdata/size-table.json,
/// made by scripts/gen-size-table.py) that the Go keeper's own test runs too; each row's simulated results come from the
/// table, so no chain is needed. scripts/keeper-mirror.test.sh compares the "size-table" lines of both sides.
contract KeeperSizeTableTest is Test, KeeperSizeMirror {
    string internal constant TABLE = "backend/internal/keeper/testdata/size-table.json";

    /// One simulated result that the row names for one size. Field names are in the order the JSON decoder sorts them.
    struct Step {
        string result;
        uint256 size;
    }

    /// One row of the table (fields sorted by name, as the JSON decoder wants them).
    struct Row {
        Step[] at;
        uint256 budgetLeft;
        uint256 minRepay;
        string name;
        string over;
        uint256 passMax;
        uint256 repay;
        uint256 send;
    }

    // The row being run, as the simulated call reads it.
    uint256 internal passMax;
    bytes4 internal overSelector;
    uint256[] internal atSize;
    bytes4[] internal atSelector;
    bool[] internal atPasses;

    function test_mirrorSendsWhatTheSharedTableSays() public {
        vm.pauseGasMetering(); // the table has many rows; the check is of sizes, not of gas
        Row[] memory rows = abi.decode(vm.parseJson(vm.readFile(TABLE), ".rows"), (Row[]));
        assertGt(rows.length, 0, "the size table has rows");
        for (uint256 i; i < rows.length; ++i) {
            Row memory r = rows[i];
            passMax = r.passMax;
            overSelector = _selector(r.over);
            delete atSize;
            delete atSelector;
            delete atPasses;
            for (uint256 j; j < r.at.length; ++j) {
                atSize.push(r.at[j].size);
                atPasses.push(_is(r.at[j].result, "pass"));
                atSelector.push(atPasses[j] ? bytes4(0) : _selector(r.at[j].result));
            }
            (uint256 send,,) = _keeperSizeWith(r.budgetLeft, r.repay, r.minRepay, _tableTry);
            console.log(string.concat("size-table ", r.name, " ", send == 0 ? "none" : vm.toString(send)));
            assertEq(send, r.send, r.name);
        }
    }

    /// The row's simulated result for one size: its entry in `at`, else `over` above passMax, else a pass.
    function _tableTry(uint256 size) internal view returns (bool ok, bytes4 refusal) {
        ok = size <= passMax;
        refusal = ok ? bytes4(0) : overSelector;
        for (uint256 j; j < atSize.length; ++j) {
            if (atSize[j] == size) {
                ok = atPasses[j];
                refusal = atSelector[j];
            }
        }
    }

    /// Every error of the guard by name; "empty" for a revert with no data (no selector); "Error" for Error(string) (a
    /// revert string, or any Panic but code 1: keeper.go names both "Error"); "assert" for Panic(0x01); "unknown" for a
    /// selector that is in no ABI (a made-up one).
    function _selector(string memory name) internal pure returns (bytes4) {
        if (_is(name, "empty")) return bytes4(0);
        if (_is(name, "Error")) return 0x08c379a0;
        if (_is(name, "assert")) return 0x4e487b71;
        if (_is(name, "unknown")) return 0xfeedbeef;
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
