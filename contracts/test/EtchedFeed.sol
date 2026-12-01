// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// Test-only price feed, etched over a real Aave feed address on the fork. It reports the price the real
/// feed reported and an update time the test chooses, so only the feed's age changes.
contract EtchedFeed {
    int256 private _answer;
    uint256 private _updatedAt;
    uint80 private _roundId;

    function set(uint80 roundId_, int256 answer_, uint256 updatedAt_) external {
        _roundId = roundId_;
        _answer = answer_;
        _updatedAt = updatedAt_;
    }

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function latestAnswer() external view returns (int256) {
        return _answer;
    }

    function latestTimestamp() external view returns (uint256) {
        return _updatedAt;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (_roundId, _answer, _updatedAt, _updatedAt, _roundId);
    }
}
