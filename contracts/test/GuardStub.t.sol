// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {GuardStub} from "../src/GuardStub.sol";
import {ISpoke} from "../src/ISpoke.sol";
import {StandInStockToken} from "../src/fork/StandInStockToken.sol";
import {ForkPort} from "./fork/ForkPort.sol";

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
contract GuardStubForkTest is Test {
    ISpoke constant SPOKE = ISpoke(0x17905Db0e4A3514467539956c084180616AE7B8D);
    StandInStockToken constant NVDAC = StandInStockToken(0xb20000000000000000000078ee7ce2fE4908108C);
    uint256 constant NVDAC_RESERVE = 5;
    uint256 constant USDC_RESERVE = 7;
    address constant HUB = 0xa4d5947Eb727A052bae69C593FfC84247EC9864E;

    GuardStub guard;
    address borrower = makeAddr("borrower");
    address keeper = makeAddr("keeper");

    event StubReceipt(address indexed borrower, address indexed caller, uint256 healthFactor);

    function setUp() public {
        uint256 forkBlock = vm.parseJsonUint(vm.readFile("config/tutela.json"), ".fork.blockNumber");
        ForkPort.select(forkBlock);
        guard = new GuardStub(SPOKE);
        vm.etch(address(NVDAC), address(new StandInStockToken()).code);
        // The hub checks its token balance against its own books, which the stand-in starts without.
        NVDAC.mint(HUB, 1e18);
    }

    /// 10 NVDAc as collateral, then a USDC loan sized to the target health factor.
    function _stageLoan(uint256 targetHf) internal {
        NVDAC.mint(borrower, 10e8);
        vm.startPrank(borrower);
        NVDAC.approve(address(SPOKE), type(uint256).max);
        SPOKE.supply(NVDAC_RESERVE, 10e8, borrower);
        SPOKE.setUsingAsCollateral(NVDAC_RESERVE, true, borrower);
        SPOKE.borrow(USDC_RESERVE, 10e6, borrower);
        // HF x debt is fixed for a given collateral, so a 10 USDC probe sizes the rest.
        uint256 k = SPOKE.getUserAccountData(borrower).healthFactor * 10e6;
        SPOKE.borrow(USDC_RESERVE, k / targetHf - 10e6, borrower);
        vm.stopPrank();
    }

    function test_protect_loanUnderTrigger_emitsStubReceiptWithSpokeHealthFactor() public {
        _stageLoan(1.10e18);
        uint256 hf = SPOKE.getUserAccountData(borrower).healthFactor;
        assertApproxEqRel(hf, 1.10e18, 0.001e18, "staged health factor");

        vm.expectEmit(address(guard));
        emit StubReceipt(borrower, keeper, hf);
        vm.prank(keeper);
        guard.protect(borrower, false);
    }

    function test_protect_loanAboveTrigger_reverts() public {
        _stageLoan(1.50e18);
        uint256 hf = SPOKE.getUserAccountData(borrower).healthFactor;

        vm.expectRevert(abi.encodeWithSelector(GuardStub.HealthAboveTrigger.selector, hf, 1.15e18));
        vm.prank(keeper);
        guard.protect(borrower, false);
    }

    function test_protect_addressWithNoLoan_reverts() public {
        address nobody = makeAddr("nobody");
        vm.expectRevert(abi.encodeWithSelector(GuardStub.NoLoan.selector, nobody));
        vm.prank(keeper);
        guard.protect(nobody, false);
    }
}
