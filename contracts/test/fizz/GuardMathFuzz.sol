// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// Medusa target, mock-only: no fork and no RPC. The guard's pure policy math, copied from the private functions of
/// contracts/src/TutelaGuard.sol (_tip, _cutTip, _isCut, _checkBudget, _repaidInWindow, _countRepay, _repayLimit,
/// _withdrawFor) and the budget part of _plan. A copy, so it can drift: keep it in step with the guard.
///
/// The fuzzer calls `protect` with any own repay (the guard's computed repay after the cap, allowance, balance and
/// dust), any caller amount and any time gap, and the owner's lower-only powers. Properties are asserted inline
/// (assertion mode) and as property_ views.
contract GuardMathFuzz {
    uint256 constant BPS = 10_000;
    uint256 constant FEE_BPS = 10;
    uint256 constant TIP_MAX_BPS = 200;
    uint256 constant TIP_SHARE_BPS = 10;
    uint256 constant MIN_TIP = 0.1e6;
    uint256 constant MIN_TIP_LOW = 0.05e6;
    uint256 constant MIN_TIP_HIGH = 1e6;
    uint256 constant TIP_CEILING = 25e6;
    uint256 constant MIN_REPAY = 5e6;
    uint256 constant BUDGET_WINDOW = 2 minutes;
    uint256 constant START_CAP = 250_000e6;

    struct Budget {
        uint256 windowStart;
        uint256 repaidInWindow;
    }

    uint256 public minTip = MIN_TIP;
    uint256 public feeBps = FEE_BPS;
    uint256 public cap = START_CAP;
    Budget public budget;

    // Ghosts, kept apart from the copied math.
    uint256 public ghostWindowStart;
    uint256 public ghostRepaidInWindow;
    uint256 public ghostCapAtLastProtect = START_CAP;
    uint256 public protects;

    // ------------------------------------------------------------------ owner powers (lower-only, bounded)

    function ownerSetsMinTip(uint256 value) external {
        if (value < MIN_TIP_LOW || value > MIN_TIP_HIGH) return; // the guard reverts MinTipOutOfBounds
        minTip = value;
    }

    function ownerLowersCap(uint256 value) external {
        if (value > cap) return; // the guard reverts SliceCapNotLowered
        cap = value;
    }

    function ownerLowersFee(uint256 value) external {
        if (value > feeBps) return; // the guard reverts FeeNotLowered
        feeBps = value;
    }

    // ------------------------------------------------------------------ protect: the budget part of _plan

    /// `ownRepay` is the guard's computed repay (after the slice cap, allowance, balance and dust rule); `liveDebt`
    /// is at least it. Returns early where the guard reverts.
    function protect(uint256 ownRepay, uint256 maxRepay, uint256 liveDebt, bool zeroTip) external {
        // A real chain's time is far past one window; the empty budget's windowStart of 0 relies on it.
        if (block.timestamp < BUDGET_WINDOW) return;
        if (cap == 0) return; // StockOff
        ownRepay = ownRepay % (cap + 1); // the computed repay never passes the cap
        if (liveDebt < ownRepay) liveDebt = ownRepay;
        uint256 used = _repaidInWindow();
        uint256 left = cap > used ? cap - used : 0;

        bool cut = _isCut(ownRepay, maxRepay);
        uint256 repay = Math.min(ownRepay, maxRepay);
        uint256 minimumRepay = Math.min(MIN_REPAY, liveDebt);
        // toTarget is not modelled: the exception is the full debt only.
        if (repay == 0 || (repay < minimumRepay && repay != liveDebt)) return; // RepayBelowMinimum
        if (used + repay > cap) return; // WindowBudgetUsed (_checkBudget)

        uint256 tip = zeroTip ? 0 : cut ? _cutTip(repay) : _tip(repay);

        // Tip bounds.
        assert(tip <= TIP_CEILING);
        assert(tip <= repay * TIP_MAX_BPS / BPS);
        if (cut) assert(tip <= repay * TIP_SHARE_BPS / BPS);
        if (!zeroTip && !cut) assert(tip >= Math.min(Math.min(minTip, TIP_CEILING), repay * TIP_MAX_BPS / BPS));
        // The cut rule: uncut exactly when the amount reaches min(own repay, budget left).
        assert(cut == (maxRepay < Math.min(ownRepay, left)));
        // An uncut call under its own repay is the budget-left call: it empties the window.
        bool budgetLeftCall = !cut && maxRepay < ownRepay;
        // The need for the slice never passes the X% sizing the limits used.
        uint256 need = repay + repay * feeBps / BPS + tip;
        assert(need <= repay * (BPS + feeBps + TIP_MAX_BPS) / BPS + 1);

        _countRepay(repay);
        protects++;
        if (block.timestamp >= ghostWindowStart + BUDGET_WINDOW || protects == 1) {
            ghostWindowStart = block.timestamp;
            ghostRepaidInWindow = 0;
        }
        ghostRepaidInWindow += repay;
        ghostCapAtLastProtect = cap;
        assert(ghostRepaidInWindow <= cap);
        if (budgetLeftCall) assert(_repaidInWindow() == cap);
    }

    // ------------------------------------------------------------------ the repay limit fits the slice

    /// For any stock limit and prices, the slice for the largest repay `_repayLimit` allows (its need at the X% sizing,
    /// any fee up to FEE_BPS) never passes the stock limit.
    function repayLimitFits(uint256 stockLimit, uint256 floorPrice, uint256 feeSeed, uint8 stockDecimals)
        external
        pure
    {
        stockLimit = stockLimit % 1e30;
        floorPrice = 1e12 + floorPrice % 1e24; // 1e-6 to 1e6 USD per stock unit, 18 decimals
        uint256 fee = feeSeed % (FEE_BPS + 1);
        uint256 stockUnit = 10 ** (6 + stockDecimals % 13);
        uint256 usdcUnit = 1e6;
        uint256 needPerRepayBps = BPS + fee + TIP_MAX_BPS;
        uint256 repay = _repayLimit(stockLimit, floorPrice, stockUnit, usdcUnit, needPerRepayBps);
        uint256 need = repay + repay * fee / BPS + repay * TIP_MAX_BPS / BPS;
        assert(_withdrawFor(need, floorPrice, stockUnit, usdcUnit) <= stockLimit);
    }

    // ------------------------------------------------------------------ property views

    function property_storedWindowMatchesTheGhost() external view returns (bool) {
        if (protects == 0) return true;
        return budget.windowStart == ghostWindowStart && budget.repaidInWindow == ghostRepaidInWindow;
    }

    function property_ownerPowersInBounds() external view returns (bool) {
        return minTip >= MIN_TIP_LOW && minTip <= MIN_TIP_HIGH && feeBps <= FEE_BPS && cap <= START_CAP;
    }

    function property_shareNeverAboveX() external pure returns (bool) {
        return TIP_SHARE_BPS <= TIP_MAX_BPS;
    }

    // ------------------------------------------------------------------ copies of the guard's private math

    function _tip(uint256 repay) internal view returns (uint256) {
        uint256 tip = Math.max(repay * TIP_SHARE_BPS / BPS, minTip);
        return Math.min(Math.min(tip, TIP_CEILING), repay * TIP_MAX_BPS / BPS);
    }

    function _cutTip(uint256 repay) internal pure returns (uint256) {
        return Math.min(repay * TIP_SHARE_BPS / BPS, TIP_CEILING);
    }

    function _isCut(uint256 repay, uint256 maxRepay) internal view returns (bool) {
        uint256 used = _repaidInWindow();
        uint256 left = cap > used ? cap - used : 0;
        return maxRepay < Math.min(repay, left);
    }

    function _repaidInWindow() internal view returns (uint256) {
        return block.timestamp < budget.windowStart + BUDGET_WINDOW ? budget.repaidInWindow : 0;
    }

    function _countRepay(uint256 repay) internal {
        if (block.timestamp >= budget.windowStart + BUDGET_WINDOW) {
            budget.windowStart = block.timestamp;
            budget.repaidInWindow = 0;
        }
        budget.repaidInWindow += repay;
    }

    function _repayLimit(
        uint256 stockLimit,
        uint256 floorPrice,
        uint256 stockUnit,
        uint256 usdcUnit,
        uint256 needPerRepayBps
    ) internal pure returns (uint256) {
        uint256 needLimit = Math.mulDiv(stockLimit, floorPrice * usdcUnit, stockUnit * 1e18);
        return needLimit * BPS / needPerRepayBps;
    }

    function _withdrawFor(uint256 need, uint256 floorPrice, uint256 stockUnit, uint256 usdcUnit)
        internal
        pure
        returns (uint256)
    {
        return Math.mulDiv(need, stockUnit * 1e18, floorPrice * usdcUnit, Math.Rounding.Ceil);
    }
}
