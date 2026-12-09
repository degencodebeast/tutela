// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice The Aave V4 reads and writes the Aave facts tests use, written from Aave's published
/// interfaces (aave/aave-v4: ISpoke, IGiverPositionManager, ITakerPositionManager). Test-only.
interface IAaveSpoke {
    struct Reserve {
        address underlying;
        address hub;
        uint16 assetId;
        uint8 decimals;
        uint24 collateralRisk;
        uint8 flags;
        uint32 dynamicConfigKey;
    }

    struct ReserveConfig {
        uint24 collateralRisk;
        bool paused;
        bool frozen;
        bool borrowable;
        bool receiveSharesEnabled;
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

    error HealthFactorBelowThreshold();
    error Unauthorized();

    function ORACLE() external view returns (address);
    function authority() external view returns (address);
    function getLiquidationLogic() external view returns (address);
    function getReserveCount() external view returns (uint256);
    function getReserve(uint256 reserveId) external view returns (Reserve memory);
    function getReserveConfig(uint256 reserveId) external view returns (ReserveConfig memory);
    function getDynamicReserveConfig(uint256 reserveId, uint32 key) external view returns (DynamicReserveConfig memory);
    function addDynamicReserveConfig(uint256 reserveId, DynamicReserveConfig calldata config) external returns (uint32);
    function updateReserveConfig(uint256 reserveId, ReserveConfig calldata config) external;
    function getUserPosition(uint256 reserveId, address user) external view returns (UserPosition memory);
    function getUserReserveStatus(uint256 reserveId, address user) external view returns (bool, bool);
    function getUserSuppliedAssets(uint256 reserveId, address user) external view returns (uint256);
    function getUserDebt(uint256 reserveId, address user) external view returns (uint256, uint256);
    function getUserTotalDebt(uint256 reserveId, address user) external view returns (uint256);
    function getUserPremiumDebtRay(uint256 reserveId, address user) external view returns (uint256);
    function getUserAccountData(address user) external view returns (UserAccountData memory);

    function supply(uint256 reserveId, uint256 amount, address onBehalfOf) external returns (uint256, uint256);
    function borrow(uint256 reserveId, uint256 amount, address onBehalfOf) external returns (uint256, uint256);
    function setUsingAsCollateral(uint256 reserveId, bool usingAsCollateral, address onBehalfOf) external;
    function setUserPositionManager(address positionManager, bool approve) external;
}

interface IAaveHub {
    function getAssetDrawnIndex(uint256 assetId) external view returns (uint256);
}

interface IAaveOracle {
    function getReservePrice(uint256 reserveId) external view returns (uint256);
}

interface IAaveLiquidationLogic {
    function DUST_LIQUIDATION_THRESHOLD() external view returns (uint256);
    function HEALTH_FACTOR_LIQUIDATION_THRESHOLD() external view returns (uint64);
}

interface IAccessManagerCanCall {
    function canCall(address caller, address target, bytes4 selector) external view returns (bool, uint32);
}

interface IGiverPositionManager {
    function supplyOnBehalfOf(address spoke, uint256 reserveId, uint256 amount, address onBehalfOf)
        external
        returns (uint256, uint256);
    function repayOnBehalfOf(address spoke, uint256 reserveId, uint256 amount, address onBehalfOf)
        external
        returns (uint256, uint256);
}

interface ITakerPositionManager {
    function approveWithdraw(address spoke, uint256 reserveId, address spender, uint256 amount) external;
    function withdrawOnBehalfOf(address spoke, uint256 reserveId, uint256 amount, address onBehalfOf)
        external
        returns (uint256, uint256);
}
