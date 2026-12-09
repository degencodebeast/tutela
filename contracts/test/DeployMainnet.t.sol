// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {DeployMainnet} from "../script/DeployMainnet.s.sol";

/// The mainnet deploy script's refusals (no PLACEHOLDER_ value and no zero address may reach mainnet). No fork:
/// check() reads nothing from the chain, and checkChain() refuses another chain before any read.
contract DeployMainnetTest is Test {
    DeployMainnet script;
    address feeRecipient = makeAddr("fee recipient");
    address owner = makeAddr("owner");
    address constant FORK_PLACEHOLDER = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;

    function setUp() public {
        script = new DeployMainnet();
    }

    function test_check_acceptsTheNamedValuesWithARealFeeRecipientAndOwner() public view {
        DeployMainnet.Values memory v = script.values(feeRecipient, owner);
        script.check(v);
        assertEq(v.feeRecipient, feeRecipient, "fee recipient from the input");
        assertEq(v.owner, owner, "owner from the input");
        for (uint256 r; r < 9; r++) {
            if (r == 7) assertEq(v.sliceCaps[r], 0, "no cap on USDC");
            else assertGt(v.sliceCaps[r], 0, "every stock has a measured cap");
        }
    }

    function test_check_refusesAZeroFeeRecipient() public {
        DeployMainnet.Values memory v = _values(address(0), owner);
        vm.expectRevert(abi.encodeWithSelector(DeployMainnet.ZeroAddress.selector, "feeRecipient"));
        script.check(v);
    }

    function test_check_refusesAZeroOwner() public {
        DeployMainnet.Values memory v = _values(feeRecipient, address(0));
        vm.expectRevert(abi.encodeWithSelector(DeployMainnet.ZeroAddress.selector, "owner"));
        script.check(v);
    }

    function test_check_refusesTheForkPlaceholderAsFeeRecipient() public {
        DeployMainnet.Values memory v = _values(FORK_PLACEHOLDER, owner);
        vm.expectRevert(abi.encodeWithSelector(DeployMainnet.PlaceholderValue.selector, "feeRecipient", FORK_PLACEHOLDER));
        script.check(v);
    }

    function test_check_refusesTheForkPlaceholderAsOwner() public {
        DeployMainnet.Values memory v = _values(feeRecipient, FORK_PLACEHOLDER);
        vm.expectRevert(abi.encodeWithSelector(DeployMainnet.PlaceholderValue.selector, "owner", FORK_PLACEHOLDER));
        script.check(v);
    }

    function test_check_refusesAZeroContractAddress() public {
        DeployMainnet.Values memory v = _values(feeRecipient, owner);
        v.morpho = address(0);
        vm.expectRevert(abi.encodeWithSelector(DeployMainnet.ZeroAddress.selector, "morpho"));
        script.check(v);
    }

    function test_check_refusesAStockWithoutItsPool() public {
        DeployMainnet.Values memory v = _values(feeRecipient, owner);
        v.pools[4] = address(0);
        vm.expectRevert(abi.encodeWithSelector(DeployMainnet.ZeroAddress.selector, "pool 4"));
        script.check(v);
    }

    function test_check_refusesAZeroCap() public {
        DeployMainnet.Values memory v = _values(feeRecipient, owner);
        v.sliceCaps[8] = 0;
        vm.expectRevert(abi.encodeWithSelector(DeployMainnet.ZeroCap.selector, 8));
        script.check(v);
    }

    function test_check_refusesACapOnTheUsdcReserve() public {
        DeployMainnet.Values memory v = _values(feeRecipient, owner);
        v.sliceCaps[7] = 1;
        vm.expectRevert(abi.encodeWithSelector(DeployMainnet.CapOnTheUsdcReserve.selector, 1));
        script.check(v);
    }

    function test_checkChain_refusesAChainOtherThanBase() public {
        vm.chainId(1);
        vm.expectRevert(abi.encodeWithSelector(DeployMainnet.NotBase.selector, 1));
        script.checkChain();
    }

    /// Named values with every stock cap set, so each test changes one field only.
    function _values(address fee, address own) internal view returns (DeployMainnet.Values memory v) {
        v = script.values(fee, own);
        for (uint256 r; r < 9; r++) {
            if (r != 7 && v.sliceCaps[r] == 0) v.sliceCaps[r] = 1_000e6 * (r + 1);
        }
    }
}
