// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console2} from "forge-std/console2.sol";
import {PoolFork, ICLPool} from "./PoolFork.sol";

/// R48: replays each stock's pool price around its worst 5-minute oracle fall (Aave feed rounds, Sep 1 to
/// Dec 1 2026) from the pool's own history, read at a block 1,200 s after the fall started. For each TWAP window
/// it reports the largest lag of the TWAP above the pool price, and how long a sale at the 2% band ceiling would
/// be blocked once the pool fee is counted. The fee uses the fee module settings at the pinned block.
/// Not counted here: the oracle term of the floor and the sale's own price impact.
/// No stock moves, so nothing here depends on the stand-in token.
contract TwapReplayForkTest is PoolFork {
    struct Fall {
        uint256 stock;
        uint256 start; // first oracle round of the worst 5-minute fall (unix time)
        uint256 oracleFallBps;
        uint256 forkBlock; // first block at start + AFTER
    }

    uint256 internal constant BEFORE = 600;
    uint256 internal constant AFTER = 1_200;
    uint256 internal constant FEE_WINDOW = 120; // the fee module's secondsAgo, checked in ChargedFee.t.sol
    uint256 internal constant SPAN = BEFORE + AFTER + FEE_WINDOW;
    uint256 internal constant CEILING_PPM = 20_000;

    struct FeeRule {
        uint256 baseFee;
        uint256 feeCap;
        uint256 scalingFactor;
        uint256 precision;
    }

    uint256[5] internal windows = [uint256(15), 30, 60, 90, 120];

    function _falls() internal pure returns (Fall[11] memory f) {
        f[0] = Fall(2, 1793217665, 809, 53214759); // GOOGLc 2026-10-28 20:01:05 UTC
        f[1] = Fall(1, 1793304087, 600, 53257970); // AMZNc  2026-10-29 20:01:27 UTC
        f[2] = Fall(7, 1792540857, 467, 52876355); // SPCXc  2026-10-20 00:00:57 UTC
        f[3] = Fall(0, 1793658405, 470, 53435129); // AAPLc  2026-11-02 22:26:45 UTC
        f[4] = Fall(5, 1795444136, 446, 61274802); // NVDAc  2026-11-23 14:28:56 UTC
        f[5] = Fall(6, 1790343033, 376, 51777443); // TSLAc  2026-09-25 13:30:33 UTC
        f[6] = Fall(4, 1793217829, 244, 53214841); // MSFTc  2026-10-28 20:03:49 UTC
        f[7] = Fall(3, 1790602249, 226, 51907051); // METAc  2026-09-28 13:30:49 UTC
        // The SPCXc, TSLAc and METAc pools start 2026-10-21 05:26 UTC, after their worst falls above. These are
        // each stock's worst 5-minute oracle fall from one hour after its pool started.
        f[8] = Fall(7, 1792564305, 303, 52888079); // SPCXc  2026-10-21 06:31:45 UTC
        f[9] = Fall(6, 1792618517, 282, 52915185); // TSLAc  2026-10-21 21:35:17 UTC
        f[10] = Fall(3, 1792675605, 221, 52943729); // METAc 2026-10-22 13:26:45 UTC
    }

    function test_twapReplay_worstFalls_reportsLagAndBlockedTimePerWindow() public {
        Fall[11] memory falls = _falls();
        for (uint256 i; i < falls.length; ++i) {
            _replay(falls[i]);
        }
    }

    function _replay(Fall memory f) internal {
        (string memory name,) = _stock(f.stock);
        ICLPool pool = _pool(f.stock);
        (uint24 baseFee, uint24 feeCap, uint64 scalingFactor) = FEE_MODULE.dynamicFeeConfig(address(pool));
        FeeRule memory rule = FeeRule(baseFee, feeCap, scalingFactor, FEE_MODULE.SCALING_PRECISION());

        vm.createSelectFork("fork", f.forkBlock);
        assertEq(block.timestamp, f.start + AFTER, name);
        if (address(pool).code.length == 0) {
            console2.log(string.concat(name, " pool did not exist yet at this fall: no pool history"));
            vm.createSelectFork("fork", forkBlock);
            return;
        }

        // spot[k] and the cumulative tick at time t0 + k, one point per second.
        uint32[] memory agos = new uint32[](SPAN + 1);
        for (uint256 k; k <= SPAN; ++k) {
            agos[k] = uint32(SPAN - k);
        }
        int56[] memory c;
        try pool.observe(agos) returns (int56[] memory cumulatives, uint160[] memory) {
            c = cumulatives;
        } catch {
            console2.log(string.concat(name, " pool history is shorter than this replay: no lag measured"));
            vm.createSelectFork("fork", forkBlock);
            return;
        }

        console2.log(string.concat(name, " oracle fall bps / pool fall bps in 5 min"), f.oracleFallBps, _poolFallBps(c));

        uint256 maxFee;
        for (uint256 w; w < windows.length; ++w) {
            (uint256 lagBps, uint256 blocked, uint256 longest, uint256 feeSeen) =
                _scan(c, windows[w], rule);
            if (feeSeen > maxFee) maxFee = feeSeen;
            console2.log(string.concat("  window s ", vm.toString(windows[w]), ": max lag bps / blocked s / longest blocked s"));
            console2.log("   ", lagBps, blocked, longest);
        }
        console2.log("  max fee ppm on this path", maxFee);
        if (_poolFallBps(c) == 0) console2.log("  the pool price did not move in this replay: no lag measured");

        vm.createSelectFork("fork", forkBlock);
    }

    /// Evaluates every second from BEFORE seconds before the fall start to the fork block.
    function _scan(int56[] memory c, uint256 window, FeeRule memory rule)
        internal
        pure
        returns (uint256 lagBps, uint256 blocked, uint256 longest, uint256 maxFee)
    {
        int256 maxLagTicks;
        uint256 run;
        for (uint256 k = FEE_WINDOW; k <= SPAN; ++k) {
            int256 spot = int256(c[k] - c[k - 1]);
            int256 twap = _meanTick(c[k] - c[k - window], uint32(window));
            uint256 fee = _feeAt(c, k, rule);
            if (fee > maxFee) maxFee = fee;
            if (spot - twap > maxLagTicks) maxLagTicks = spot - twap;

            // Positive ticks mean the stock is cheaper. Blocked when spot x (1 - fee) < TWAP x (1 - ceiling).
            bool isBlocked =
                _tickPriceWad(spot - twap) * (1e6 - CEILING_PPM) > (1e6 - fee) * 1e18;
            if (isBlocked) {
                ++blocked;
                if (++run > longest) longest = run;
            } else {
                run = 0;
            }
        }
        lagBps = (_tickPriceWad(maxLagTicks) - 1e18) / 1e14;
    }

    /// The fee module's rule at second k: base fee plus the tick's distance from its 120 s mean, capped.
    function _feeAt(int56[] memory c, uint256 k, FeeRule memory rule) internal pure returns (uint256 fee) {
        int256 spot = int256(c[k] - c[k - 1]);
        int256 mean = _meanTick(c[k] - c[k - FEE_WINDOW], uint32(FEE_WINDOW));
        uint256 dev = spot > mean ? uint256(spot - mean) : uint256(mean - spot);
        fee = rule.baseFee + dev * rule.scalingFactor / rule.precision;
        if (fee > rule.feeCap) fee = rule.feeCap;
    }

    /// Largest fall of the pool price inside any 300 s span of the replay, in basis points.
    function _poolFallBps(int56[] memory c) internal pure returns (uint256) {
        int256 worst;
        for (uint256 k = FEE_WINDOW + 300; k <= SPAN; ++k) {
            int256 rise = int256(c[k] - c[k - 1]) - int256(c[k - 300] - c[k - 301]);
            if (rise > worst) worst = rise;
        }
        return (_tickPriceWad(worst) - 1e18) * 1e4 / _tickPriceWad(worst);
    }
}
