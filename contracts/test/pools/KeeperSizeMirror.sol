// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {TutelaGuard} from "../../src/TutelaGuard.sol";

/// The keeper's size search (backend/internal/keeper/keeper.go, size) for forge tests, step by step with the same
/// sizes: the call at the budget left (`left`); on a size cause (Oversell, SaleShort) the largest passing size among
/// half, a quarter, ... of `uncut`, the plan's repay, none under the minimum repay, and a refusal that is not a size cause ends the search; then 75%, 70%, 80% of that
/// size (those not under the minimum repay; the largest size itself when none is), the first that passes.
/// `tryAt` is the simulated call: a protect on a copy of the fork state (DeployCaps.t.sol), or a row of the shared table
/// (KeeperSizeTable.t.sol). scripts/keeper-mirror.test.sh runs this and keeper.go on that table and fails when they
/// send different sizes: a change of one needs the same change in the other and in the table.
abstract contract KeeperSizeMirror {
    /// The keeper's cut shares (keeper.go DefaultSettings, CutPercents), in the order it tries them.
    uint256[3] internal KEEPER_CUT_PERCENTS = [uint256(75), 70, 80];

    /// Returns the size the keeper sends (0: none), the largest passing halving size (0: none) and the simulated tries.
    function _keeperSizeWith(
        uint256 left,
        uint256 uncut,
        uint256 minRepay,
        function(uint256) internal returns (bool, bytes4) tryAt
    )
        internal
        returns (uint256 send, uint256 largest, uint256 tries)
    {
        (bool ok, bytes4 refusal) = tryAt(left);
        tries = 1;
        if (ok) return (left, 0, tries);
        if (!_isSizeCause(refusal)) return (0, 0, tries);
        for (uint256 size = uncut / 2; size >= minRepay; size /= 2) {
            (bool passes, bytes4 why) = tryAt(size);
            ++tries;
            if (passes) {
                largest = size;
                break;
            }
            if (!_isSizeCause(why)) return (0, 0, tries);
        }
        if (largest == 0) return (0, 0, tries);
        uint256[] memory cands = new uint256[](KEEPER_CUT_PERCENTS.length + 1);
        uint256 n;
        for (uint256 i; i < KEEPER_CUT_PERCENTS.length; ++i) {
            uint256 c = largest * KEEPER_CUT_PERCENTS[i] / 100;
            if (c >= minRepay) cands[n++] = c;
        }
        if (n == 0) cands[n++] = largest;
        for (uint256 i; i < n; ++i) {
            (bool passes,) = tryAt(cands[i]);
            ++tries;
            if (passes) return (cands[i], largest, tries);
        }
        return (0, largest, tries);
    }

    /// The keeper's size causes (keeper.go, sizeCauses): the refusals that send it to a smaller size.
    function _isSizeCause(bytes4 refusal) internal pure returns (bool) {
        return refusal == TutelaGuard.Oversell.selector || refusal == TutelaGuard.SaleShort.selector;
    }
}
