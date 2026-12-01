// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {TutelaGuard} from "../src/TutelaGuard.sol";

/// @notice Test only. A fork stand-in stock token with the same storage layout as StandInStockToken that tries
/// to call protect again whenever the guard moves it, as a hostile token could. Etched at the stock's address.
contract ReentrantStockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint8 public constant decimals = 8;

    TutelaGuard public immutable guard;
    address public immutable victim;

    constructor(TutelaGuard guard_, address victim_) {
        guard = guard_;
        victim = victim_;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (msg.sender == address(guard)) guard.protect(victim, false);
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
