// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ISpokeLoan} from "./AaveV4Money.sol";

/// @notice The checks protect runs on the whole loan before it sizes anything (spec 4.4 preconditions, 4.5
/// freshness): no collateral reserve of the loan is paused, and every collateral stock's Aave feed was updated
/// within the last 25 hours. Every collateral counts, not only the guarded stock, so a paused or stale other
/// stock cannot cause a wrong sale. The guarded stock is checked even when it is not marked as collateral.
///
/// The 24/5 stock feeds update on a 0.5% move or every 24 hours and send nothing from the Friday close to the
/// Sunday reopen, so the oldest feed passes 25 hours, usually on Saturday, and protect stops until the reopen.
/// Aave's health factor uses the same frozen prices, so no liquidation can happen in that time either.
library CollateralChecks {
    /// A feed updated longer ago than this refuses protect. At exactly 25 hours it still passes.
    uint256 internal constant MAX_FEED_AGE = 25 hours;
    /// The USDC reserve on the Coinbase Stocks spoke. Its Aave source is a capped price adapter with no update
    /// time; it is checked for a pause, not for freshness.
    uint256 internal constant USDC_RESERVE = 7;

    error ReservePaused(uint256 reserveId);
    error FeedTooOld(uint256 reserveId, uint256 updatedAt);

    /// Reverts unless every collateral reserve of `borrower`'s loan is unpaused and every collateral stock's
    /// feed is fresh. Reads the spoke config and the oracle's feed live; nothing is cached.
    function check(ISpokeLoan spoke, address borrower, uint256 guardedStock) internal view {
        IAaveOracleSources oracle = IAaveOracleSources(spoke.ORACLE());
        uint256 count = spoke.getReserveCount();
        for (uint256 r; r < count; r++) {
            (bool collateral,) = spoke.getUserReserveStatus(r, borrower);
            if (!collateral && r != guardedStock) continue;
            if (ISpokeReserveConfig(address(spoke)).getReserveConfig(r).paused) revert ReservePaused(r);
            if (r == USDC_RESERVE) continue;
            (,,, uint256 updatedAt,) = IFeed(oracle.getReserveSource(r)).latestRoundData();
            if (updatedAt + MAX_FEED_AGE < block.timestamp) revert FeedTooOld(r, updatedAt);
        }
    }
}

/// The spoke's reserve config (Aave V4 ISpoke).
interface ISpokeReserveConfig {
    struct ReserveConfig {
        uint24 collateralRisk;
        bool paused;
        bool frozen;
        bool borrowable;
        bool receiveSharesEnabled;
    }

    function getReserveConfig(uint256 reserveId) external view returns (ReserveConfig memory);
}

/// The spoke oracle's feed per reserve (Aave V4 IAaveOracle).
interface IAaveOracleSources {
    function getReserveSource(uint256 reserveId) external view returns (address);
}

/// A Chainlink price feed.
interface IFeed {
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}
