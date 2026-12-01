// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ISpoke} from "../../src/ISpoke.sol";
import {StandInStockToken} from "../../src/fork/StandInStockToken.sol";
import {PoolFork, ICLPool} from "./PoolFork.sol";

interface ISpokeRepayWithdraw {
    function repay(uint256 reserveId, uint256 amount, address onBehalfOf) external returns (uint256, uint256);
    function withdraw(uint256 reserveId, uint256 amount, address onBehalfOf) external returns (uint256, uint256);
}

interface IMorphoFlashLoan {
    function flashLoan(address token, uint256 assets, bytes calldata data) external;
}

/// Test-only loan holder that runs the steps of one protect on its own loan: Morpho flash loan, repay, withdraw
/// a slice, exact-output sale on the stock's pool, supply the unsold stock back, pay Morpho back. It skips the
/// guard's position-manager calls, rule checks, fee and tip transfers and receipt, so the guard costs more.
contract ProtectShape {
    ISpoke internal immutable spoke;
    IMorphoFlashLoan internal immutable morpho;
    IERC20 internal immutable usdc;
    StandInStockToken internal immutable stock;
    ICLPool internal immutable pool;
    uint256 internal immutable stockReserve;
    uint256 internal immutable usdcReserve;

    constructor(
        ISpoke spoke_,
        IMorphoFlashLoan morpho_,
        IERC20 usdc_,
        StandInStockToken stock_,
        ICLPool pool_,
        uint256 stockReserve_,
        uint256 usdcReserve_
    ) {
        (spoke, morpho, usdc, stock, pool) = (spoke_, morpho_, usdc_, stock_, pool_);
        (stockReserve, usdcReserve) = (stockReserve_, usdcReserve_);
        stock_.approve(address(spoke_), type(uint256).max);
        usdc_.approve(address(spoke_), type(uint256).max);
        usdc_.approve(address(morpho_), type(uint256).max);
    }

    function openLoan(uint256 collateral, uint256 debt) external {
        spoke.supply(stockReserve, collateral, address(this));
        spoke.setUsingAsCollateral(stockReserve, true, address(this));
        spoke.borrow(usdcReserve, debt, address(this));
    }

    function protect(uint256 repay, uint256 slice) external {
        morpho.flashLoan(address(usdc), repay, abi.encode(slice));
    }

    function onMorphoFlashLoan(uint256 repay, bytes calldata data) external {
        uint256 slice = abi.decode(data, (uint256));
        ISpokeRepayWithdraw(address(spoke)).repay(usdcReserve, repay, address(this));
        ISpokeRepayWithdraw(address(spoke)).withdraw(stockReserve, slice, address(this));
        pool.swap(address(this), false, -int256(repay), 1461446703485210103287273052203988822378723970342 - 1, "");
        spoke.supply(stockReserve, stock.balanceOf(address(this)), address(this));
    }

    function uniswapV3SwapCallback(int256, int256 amount1Delta, bytes calldata) external {
        require(msg.sender == address(pool), "not the pool");
        stock.transfer(msg.sender, uint256(amount1Delta));
    }
}

/// Gas of one protect-shaped call: on NVDAc for 1,000 USDC, and on AAPLc at its slice cap (the largest cap). Uses the stand-in stock token (see
/// PoolFork), so the stock transfers cost what the stand-in costs, not what the native token costs.
contract ProtectShapeGasForkTest is PoolFork {
    ISpoke internal constant SPOKE = ISpoke(0x17905Db0e4A3514467539956c084180616AE7B8D);
    IMorphoFlashLoan internal constant MORPHO = IMorphoFlashLoan(0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb);
    address internal constant HUB = 0xa4d5947Eb727A052bae69C593FfC84247EC9864E;
    uint256 internal constant NVDAC = 5;
    uint256 internal constant NVDAC_RESERVE = 5;
    uint256 internal constant USDC_RESERVE = 7;

    uint256 internal constant AAPLC = 0;
    uint256 internal constant AAPLC_RESERVE = 0;

    uint256 internal constant REPAY = 1_000e6;

    ProtectShape internal shape;
    StandInStockToken internal nvdac;
    uint256 internal slice;
    uint256 internal hfBefore;

    ProtectShape internal capShape;
    uint256 internal capRepay;
    uint256 internal capSlice;
    uint256 internal capHfBefore;

    function setUp() public override {
        super.setUp();
        _etchStandIns();
        (, address token) = _stock(NVDAC);
        nvdac = StandInStockToken(token);
        // The hub checks its token balance against its own books, which the stand-in starts without.
        nvdac.mint(HUB, 1e18);
        shape = new ProtectShape(SPOKE, MORPHO, IERC20(USDC), nvdac, _pool(NVDAC), NVDAC_RESERVE, USDC_RESERVE);
        nvdac.mint(address(shape), 100e8);
        shape.openLoan(100e8, 6_000e6);
        // Read here, not in the test, so the measured call is the first touch of pool, spoke and hub state.
        slice = _maxStockIn(REPAY, _twapTick(_pool(NVDAC), TWAP_WINDOW), BAND_CEILING_PPM);
        hfBefore = SPOKE.getUserAccountData(address(shape)).healthFactor;

        // AAPLc loan large enough for a repay at the slice cap: 2,000 AAPLc collateral, 350,000 USDC debt.
        (, address aaplToken) = _stock(AAPLC);
        StandInStockToken aaplc = StandInStockToken(aaplToken);
        aaplc.mint(HUB, 1e18);
        capShape = new ProtectShape(SPOKE, MORPHO, IERC20(USDC), aaplc, _pool(AAPLC), AAPLC_RESERVE, USDC_RESERVE);
        aaplc.mint(address(capShape), 2_000e8);
        capShape.openLoan(2_000e8, 350_000e6);
        capRepay = _sliceCapUsdc(AAPLC) * 1e6;
        capSlice = _maxStockIn(capRepay, _twapTick(_pool(AAPLC), TWAP_WINDOW), BAND_CEILING_PPM);
        capHfBefore = SPOKE.getUserAccountData(address(capShape)).healthFactor;
    }

    function test_protectShapedCall_nvdac_gas() public {
        uint256 gasBefore = gasleft();
        shape.protect(REPAY, slice);
        uint256 gasUsed = gasBefore - gasleft();

        assertGt(SPOKE.getUserAccountData(address(shape)).healthFactor, hfBefore);
        assertEq(nvdac.balanceOf(address(shape)), 0);
        console2.log("protect-shaped call gas for 1,000 USDC, cold (execution, no 21,000 base)", gasUsed);
    }

    function test_protectShapedCall_aaplcAtSliceCap_gas() public {
        uint256 gasBefore = gasleft();
        capShape.protect(capRepay, capSlice);
        uint256 gasUsed = gasBefore - gasleft();

        assertGt(SPOKE.getUserAccountData(address(capShape)).healthFactor, capHfBefore);
        console2.log("AAPLc protect-shaped call gas at the slice cap, cold; repay USDC", gasUsed, capRepay / 1e6);
    }
}
