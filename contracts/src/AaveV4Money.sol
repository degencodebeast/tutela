// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice The Aave V4 reads and money calls that protect uses on the Coinbase Stocks spoke, written from
/// Aave's published interfaces (aave/aave-v4: ISpoke, IHub, IAaveOracle, IGiverPositionManager,
/// ITakerPositionManager). Which reads give the health factor: FORK_FACTS.md, Aave section.
interface ISpokeLoan {
    struct Reserve {
        address underlying;
        address hub;
        uint16 assetId;
        uint8 decimals;
        uint24 collateralRisk;
        uint8 flags;
        /// The reserve's latest dynamic config key. A withdraw moves the user to it.
        uint32 dynamicConfigKey;
    }

    struct DynamicReserveConfig {
        uint16 collateralFactor;
        uint32 maxLiquidationBonus;
        uint16 liquidationFee;
    }

    struct UserPosition {
        uint120 drawnShares;
        uint120 premiumShares;
        int200 premiumOffsetRay;
        uint120 suppliedShares;
        uint32 dynamicConfigKey;
    }

    struct UserAccountData {
        uint256 riskPremium;
        uint256 avgCollateralFactor;
        uint256 healthFactor;
        uint256 totalCollateralValue;
        uint256 totalDebtValueRay;
        uint256 activeCollateralCount;
        uint256 borrowCount;
    }

    function ORACLE() external view returns (address);
    function getReserveCount() external view returns (uint256);
    function getReserve(uint256 reserveId) external view returns (Reserve memory);
    function getDynamicReserveConfig(uint256 reserveId, uint32 key) external view returns (DynamicReserveConfig memory);
    function getUserPosition(uint256 reserveId, address user) external view returns (UserPosition memory);
    function getUserReserveStatus(uint256 reserveId, address user) external view returns (bool, bool);
    function getUserSuppliedAssets(uint256 reserveId, address user) external view returns (uint256);
    function getUserTotalDebt(uint256 reserveId, address user) external view returns (uint256);
    function getUserPremiumDebtRay(uint256 reserveId, address user) external view returns (uint256);
    function getUserAccountData(address user) external view returns (UserAccountData memory);
}

interface IHubDrawnIndex {
    function getAssetDrawnIndex(uint256 assetId) external view returns (uint256);
}

/// Prices in USD with 8 decimals.
interface ISpokeOracle {
    function getReservePrice(uint256 reserveId) external view returns (uint256);
}

interface IGiver {
    /// Supplies the caller's tokens to `onBehalfOf`'s position; the Giver must be their position manager.
    function supplyOnBehalfOf(address spoke, uint256 reserveId, uint256 amount, address onBehalfOf)
        external
        returns (uint256, uint256);
    function repayOnBehalfOf(address spoke, uint256 reserveId, uint256 amount, address onBehalfOf)
        external
        returns (uint256, uint256);
}

interface ITakerWithdraw {
    /// Sends the withdrawn stock to the caller, within the caller's withdraw allowance.
    function withdrawOnBehalfOf(address spoke, uint256 reserveId, uint256 amount, address onBehalfOf)
        external
        returns (uint256, uint256);
}

/// Morpho Blue flash loan: no fee. Morpho calls `onMorphoFlashLoan` on the caller, then takes `assets` back.
interface IMorphoFlashLoan {
    function flashLoan(address token, uint256 assets, bytes calldata data) external;
}
