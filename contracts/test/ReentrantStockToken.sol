// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {TutelaGuard} from "../src/TutelaGuard.sol";

/// @notice Test only. A fork stand-in stock token with the same storage layout as StandInStockToken that, as a
/// hostile token could, calls back into the guard whenever the guard moves it: protect again, the Morpho
/// callback, or the swap callback. Etched at the stock's address.
contract ReentrantStockToken {
    enum Reentry {
        Protect,
        MorphoCallback,
        SwapCallback
    }

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint8 public constant decimals = 8;

    TutelaGuard public immutable guard;
    address public immutable victim;
    Reentry public immutable reentry;

    constructor(TutelaGuard guard_, address victim_, Reentry reentry_) {
        guard = guard_;
        victim = victim_;
        reentry = reentry_;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (msg.sender == address(guard)) {
            if (reentry == Reentry.Protect) guard.protect(victim, false, type(uint256).max);
            else if (reentry == Reentry.MorphoCallback) guard.onMorphoFlashLoan(1e6, "");
            else guard.uniswapV3SwapCallback(0, 1, abi.encode(uint256(1)));
        }
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (allowance[from][msg.sender] != type(uint256).max) allowance[from][msg.sender] -= amount;
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) private {
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}
